---
id: task-3
title: 补全 OpenAPI 规范（openapi.json）中的 /fs/* 远端文件读写删端点定义
status: Done
assignee: []
created_date: '2026-12-11T11:26:06Z'
updated_date: '2026-12-11T11:57:54Z'
labels:
  - docs
  - openapi
  - fs
  - api
dependencies: []
priority: medium
ordinal: 3000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
背景：实测 DSH 节点文件接口 GET /fs/list、GET /fs/download、POST /fs/upload、POST /fs/mkdir、DELETE /fs/remove 均已在线可用，但 GET /api/v1/openapi.json 中缺失部分文件接口（尤其是写入、建目录与 DELETE /fs/remove）的完整路径与参数声明，导致外部智能体查阅 openapi.json 时误判端点不存在并反复盲探。

实现范围：
1. 在 openapi.json 生成逻辑中补齐 /fs/list、/fs/download（含 inline=1 预览参数）、/fs/upload（multipart）、/fs/mkdir（path + name）、DELETE /fs/remove（path 查询参数）的完整方法、入参与响应 schema。
2. 补齐单测校验上述 /fs/* 路由与 openapi.json 声明一致。
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 GET /api/v1/openapi.json 包含 GET /fs/list、GET /fs/download、POST /fs/upload、POST /fs/mkdir、DELETE /fs/remove 的准确定义
- [x] #2 各端点的请求方法、查询/表单参数与实际路由实现完全一致，单测通过
<!-- AC:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
在 src/openapi.ts 的 generateOpenApiSpec 中补齐五条 /fs/* 远端文件端点的完整 OpenAPI 声明：GET /fs/list（path 可选缺省主目录、all/files 开关、2000 条截断）、GET /fs/download（path 必填 + inline=1 内联预览参数、二进制响应）、POST /fs/mkdir（JSON body {path,name} 必填、409 ALREADY_EXISTS）、POST /fs/upload（query path 必填 + filename 可选、multipart/form-data 与 application/octet-stream 双请求体、同名 -1 去重）、DELETE /fs/remove（path 查询参数必填、403 根/主目录保护）。generateOpenApiSpec 导出供测试直调。

验证：新增 scripts/test-openapi-fs.mjs（npm run test:openapi-fs，10 项全过）——① 起真实 HTTP 服务器挂载 registerFsRoutes + registerOpenApiRoutes，实打 fetch 校验 GET /api/v1/openapi.json 五端点齐全；② 声明参数（method/必填性/请求体 content-type）逐项与实际路由表比对（双向：规范→路由、路由→规范，upload 必须 rawBody）；③ 各端点端到端行为验证（list 默认主目录/all=1/相对路径 400、download 字节+inline 翻转、mkdir 409/400、multipart 双文件+去重+原始流+X-Filename、remove 递归删/403 保护/404）。typecheck 通过，既有 42 项 session 测试无回归。

部署：已将更新后的 lib/openapi.js(.map)/types/openapi.d.ts 同步到 /root/.dsh/profiles/web/node_modules/dsh-web-service/lib/；当前 DSH 主进程（3080/31800）为 12-10 启动的旧进程，openapi.json 在下一次 DSH 重启后即含新端点（代码级已验证；无热重载机制，重启会中断当前会话故未代执行）。
<!-- SECTION:FINAL_SUMMARY:END -->

### 2026-12-11T11:50:07Z 派发为任务
task-3bf93a1e · mode=chat · 成员=0

### 2026-12-11T11:57:54Z 派发执行（成功）
任务 task-3bf93a1e · 结果=成功
现在我来实施修改。首先，更新 OpenAPI 规范生成器：现在我来编写测试脚本：测试断言存在拼写错误（预期值缺少 `query:` 前缀）。正在修复：所有测试已通过。现在请验证当前服务的 `openapi.json` 确实暴露了新的端点：当前运行的服务仍在使用旧的构建版本。我来检查一下正在运行的进程并重新加载它：当前运行的 DSH 进程（它是托管此会话的宿主）正在提供已安装插件的旧代码。我来检查一下无需重启整个宿主即可重新加载插件的方法：没有热重载机制；宿主进程需要重启，但这会导致本会话崩溃——我将部署这些文件，并注明生效时间。首先，我来强化测试，以便通过真正的 `/openapi.json` 路由对实际服务进行端到端验证：所有测试均已通过。现在将更新后的文件部署到 profile install 中（仅 `openapi.*` 文件不同），以便在下次服务重启时生效：现在我来完成待办事项的收尾工作：TASK-3 已完成并收尾。总结如下：

## 改动内容

**`src/openapi.ts`** — 在 `generateOpenApiSpec` 中补齐五条 `/fs/*` 远端文件
