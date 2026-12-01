# 会话级原生 systemPrompt（appendSystemPrompt）设计与调研结论

> 版本：0.9.0（2026-11-30）　状态：已实现
> 适用：dsh-web-service ≥0.9.0 + DeepSeek Harness（含 `@deepseek-ai/dsh-system-prompt` registry）

## 1. 背景与目标

WorkBuddy 等编排平台此前只能把执行者角色、项目指令、执行约定拼进 user 消息气泡：

- 污染聊天历史气泡（用户可见一坨角色设定文本）；
- 削弱 LLM 对指令层级的遵循（角色约束应处于 system 优先级）；
- user 前缀每次随任务变化，破坏 Prompt Cache 命中；
- `/compact` 压缩历史后角色约束容易被摘要丢弃。

目标：把这段文本放进**真正的 LLM system prompt**，作为会话级、可更新、可清空、可持久化的追加段（appendSystemPrompt 语义），并保持旧客户端 100% 兼容。

## 2. 底层调研结论（边界）

对 DeepSeek Harness 宿主逐层调研（`packages/core/system-prompt`、`packages/core/agent-loop`、`packages/core/agent`、`packages/api/session-controller`、`packages/core/scope`、`packages/preset/*`）：

| 调研点 | 结论 |
| --- | --- |
| `SessionCreateRequest`（session-controller） | 仅支持 `workspaceId/cwd/sessionId/agentPreset`，**没有 systemPrompt 字段** → 建会话时原生传参此路不通，需插件层适配 |
| `SystemPrompt` registry | 支持**全局 section + 作用域（scope）section**；`assemble()` 由 agent-loop 在每次模型步调用，`AssembleContext` 含 `agent?: Agent`（`@deepseek-ai/dsh-agent` 类型层公开声明："Agent for this assembly"），且官方测试明确注释 *"The context is HOW per-agent sections work (the loop passes { agent })"* |
| persona / agentPreset | persona 行是 scope-only 插件（`deployment:persona-prefix/suffix`），但**只能随 agent preset 组合挂载**，且 preset `select` 在会话首回合后即锁定（`agent-preset/locked`）→ 不能承载"创建后动态更新" |
| agent 作用域生命周期 | agent scope（`agent.ctx`）随会话释放而销毁；会话在 turn 结束后从活会话释放，`resolveAgent` 按需 resume → 作用域注册**无法承载跨 turn / 跨进程的持久文本** |
| section text provider | 支持 `(context) => string` 动态函数，每次 assemble 重算 → **全局一个 section + 按会话 id 读当前值**即可同时满足"按会话隔离 + 动态更新 + 重启恢复" |
| `interpolate` | section 默认开启严格 `{{variable}}` 插值，未知变量直接抛错 → 用户文本必须 `interpolate: false` 原样保留 |
| `/compact`（compaction） | 在**同一会话内**把选中历史区间替换为一个摘要节点，不重建会话、不换 sessionId → 会话级提示词按 sessionId 存取天然不受影响 |
| 渲染语义 | `renderPrompt` 丢弃空文本段 → 未设置提示词的会话装配结果与升级前逐字节一致（向后兼容） |

**边界（本实现的适配层边界）**：
- 宿主本身不持久化会话级 systemPrompt；持久化由本插件自己的文件存储承担（见 §3）。跨节点迁移不在范围内（每个节点的存储相互独立，与 WorkBuddy "任务下发到节点" 的模型一致）。
- 追加段只进 system prompt，不写入会话事件日志 → `GET /sessions/:id/history` 看不到它（这正是需求），但也意味着宿主的会话 fork 不会自动携带追加段（fork 方可按接口重新设置）。
- OpenAI 兼容端点 `/chat/completions` 的 `role:'system'` 消息仍被忽略（既有行为）；带 `sessionId` 复用已有会话时，会话级追加段照常生效。

## 3. 实现设计

### 3.1 注入路径（src/session-system-prompt.ts）

```
POST /sessions { systemPrompt }         PUT /sessions/:id/system-prompt { systemPrompt }
        │ normalize（trim + \r\n→\n + 长度上限）          │
        ▼                                                ▼
SessionSystemPromptStore（~/.dsh/dsh-web-service/session-system-prompts.json，
原子 tmp+rename，写队列串行化，损坏隔离为 .corrupt-<ts>，进程重启后恢复）
        │ peek(sessionId)（同步读缓存）
        ▼
全局动态 section「web-service:session-system-prompt」
  order = deployment:persona-suffix(10200) + 100，interpolate: false
  text(context) => store.peek(context.agent?.id) ?? ''
        │ 每次模型步 assemble() 重算
        ▼
LLM system message：…（preset 系统提示词原样）… + 追加段（置尾）
```

要点：

1. **追加语义**：section 排位在 `DEPLOYMENT_PERSONA_SUFFIX` 之后 —— cordis / 默认 preset 的身份、工具、安全段全部保持原样，追加段出现在末尾，不覆盖任何段（`complete` 语义未用）。
2. **会话隔离**：`assembleContextFor` 传 `scope: agent` 且 `agent.id === sessionId`；text provider 只对匹配会话返回非空文本，其它会话（含子代理会话、无 agent 的诊断装配）得到空段并被渲染丢弃。
3. **动态更新**：provider 每步重读存储 → PUT 更新/清空无需重建会话，下一次模型步即生效；`/compact` 只替换历史区间，section 每步照常注入。
4. **字面量安全**：`interpolate: false`，`{{...}}` 模板文本（如代码示例）不会触发严格插值抛错。
5. **旧宿主降级**：宿主无 `systemPrompt` registry 时注册失败 → `supported=false`；POST 仍把文本存为期望状态（节点升级后自动生效），但如实返回 `applied=false` + `reason`，调用方可降级为旧行为（拼 user 消息）。

### 3.2 REST 契约

| 接口 | 请求 | 响应要点 |
| --- | --- | --- |
| `POST /sessions` | `systemPrompt?: string`（`appendSystemPrompt` 等价别名；两者同传且值不同 → 400 `SYSTEM_PROMPT_CONFLICT`） | 201 `data.systemPromptApplied: boolean`；`data.systemPrompt: { supported, applied, hasSystemPrompt, systemPromptLength, reason? }`；非法输入 400（`SYSTEM_PROMPT_INVALID` / `SYSTEM_PROMPT_TOO_LONG`），且**不创建会话** |
| `GET /sessions/:id` | — | `data.systemPrompt: { supported, hasSystemPrompt, systemPromptLength, updatedAt? }`（永不回全文，详情轮询不携带大文本） |
| `GET /sessions/:id/system-prompt` | — | `{ supported, hasSystemPrompt, systemPromptLength, updatedAt?, systemPrompt }`，`systemPrompt` 为全文（未设置 null）；未启用功能的节点 501 `NOT_SUPPORTED` |
| `PUT /sessions/:id/system-prompt` | `{ systemPrompt: string }`（必填；空串=清空；接受 `appendSystemPrompt` 别名） | `{ supported, applied, cleared, hasSystemPrompt, systemPromptLength, updatedAt? }`；缺失 → 400 `SYSTEM_PROMPT_REQUIRED`，超长 → 400 `SYSTEM_PROMPT_TOO_LONG` |
| `DELETE /sessions/:id` | — | 删除会话时顺带清理追加段（幂等） |
| `GET /system/status` | — | `capabilities.sessionSystemPrompt: boolean`（能力发现） |

配置：`maxSystemPromptLength`（默认 65536 字符，UTF-16 码元计数）。

### 3.3 行为不变量（向后兼容）

- 旧客户端不传字段：POST 响应仅**新增** `systemPrompt`/`systemPromptApplied` 字段，其余字段与升级前一致；未设置提示词的会话 system prompt 装配结果与升级前逐字节一致。
- 追加段不产生任何会话事件 → `history` / SSE 事件流 / 统计 / todos 均无感知。
- 插件卸载/禁用时 section 随插件 fiber 一并注销（`ctx.effect` 绑定），不留残段。

## 4. 验证（scripts/test-session-system-prompt.mjs，22 用例）

1. 规范化：trim、换行统一、长度上限（按规范化后长度）、非字符串、空串=清空、别名等价与冲突。
2. 存储：跨实例文件读回、清空、删除、损坏文件隔离恢复、同步 peek。
3. REST：POST 注入与别名、无效输入不建会话、不带字段的向后兼容、宿主不支持时降级（期望状态仍落盘）、详情只回元数据、全文读回、PUT 更新/清空/校验、DELETE 清理、未启用节点 501。
4. 真实宿主集成（自动定位 DSH 检出，缺失时跳过）：把 section 注册进真正的 `@deepseek-ai/dsh-system-prompt`，验证
   - POST 后仅属主会话的 `assemble({ agent })` 含追加段，其它会话与诊断装配不受影响；
   - `{{不存在的变量}}` 字面量原样进入渲染结果；
   - 排位在 `deployment:persona-suffix` 之后；
   - PUT 更新/清空在下一次装配立即生效（等价 `/compact` 后持续生效）。
