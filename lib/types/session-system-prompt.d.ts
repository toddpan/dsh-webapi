/**
 * dsh-web-service - 会话级原生 systemPrompt（appendSystemPrompt）支持
 *
 * 设计要点（Phase 2 协议底座，供 WorkBuddy 等编排平台注入执行者角色 / 项目指令 / 执行约定）：
 * - 宿主 `SystemPrompt` registry（@deepseek-ai/dsh-system-prompt）按 scope 组装系统提示词，
 *   每次模型步的 assemble 都会携带 `AssembleContext.agent`（agent.id === sessionId）。
 *   本插件注册**一个全局动态 section**，text provider 按 `context.agent.id` 从会话提示词
 *   存储中读当前值：会话未设置 → 返回空串（渲染时整段丢弃，行为与升级前 100% 一致）。
 * - section 定位在 DEPLOYMENT_PERSONA_SUFFIX（10200）之后（order 10300），即「追加到预设
 *   系统提示词之后」：cordis / 默认 preset 的工具与安全基础提示词保持原样，不覆盖任何段。
 * - `interpolate: false`：用户文本原样进入 system prompt，`{{...}}` 模板语法不会被当作
 *   提示词变量解析（严格插值会因未知变量直接抛错，破坏整个会话的模型调用）。
 * - 持久化走插件自己的单文件 JSON（~/.dsh/dsh-web-service/session-system-prompts.json），
 *   原子替换（tmp + rename）+ 内存缓存 + 进程内写队列串行读-改-写。agent 作用域会随会话
 *   释放而销毁，无法承载跨 turn / 跨进程的持久文本；文件存储让「进程重启后会话恢复」、
 *   「/compact 同会话历史替换」后提示词依然生效。
 * - 该路径完全发生在 LLM system prompt 层：不写 user 消息事件、不进 /sessions/:id/history，
 *   也不进 compaction 摘要。
 */
import type { Context } from '@deepseek-ai/cordis';
/** 解析 DSH 配置根：config.dshHome → $DSH_HOME → ~/.dsh（与 api-keys-store 同口径） */
export declare function resolveSystemPromptDshHome(dshHome?: string): string;
export interface NormalizeSystemPromptResult {
    ok: boolean;
    /** 规范化后的文本（trim + 统一换行；空串 = 清空语义） */
    text: string;
    /** 超长时的字节长度（供错误提示） */
    length?: number;
    error?: string;
    code?: string;
}
/** 会话级追加 system prompt 的默认长度上限（字符数） */
export declare const DEFAULT_MAX_SYSTEM_PROMPT_LENGTH = 65536;
/**
 * 规范化会话级 systemPrompt 输入：
 * - 必须是 string（undefined/null 视为未提供，由调用方决定语义）；
 * - \r\n / \r 统一为 \n，去首尾空白；
 * - 规范化后为空串 = 清空追加段（合法）；
 * - 超过 maxChars 拒绝（按 UTF-16 码元计数，与 JS string.length 一致）。
 */
export declare function normalizeSystemPromptInput(raw: unknown, maxChars?: number): NormalizeSystemPromptResult;
/** 对外视图：绝不返回全文（详情接口避免每次拉超大文本） */
export interface SessionSystemPromptStatus {
    /** 宿主具备 SystemPrompt registry 且本插件注册成功 */
    supported: boolean;
    /** 该会话是否设置了追加段 */
    hasSystemPrompt: boolean;
    /** 追加段字符数（未设置为 0） */
    systemPromptLength: number;
    /** 最近一次设置时间；未设置为 undefined */
    updatedAt?: number;
}
/** GET /sessions/:id/system-prompt 的完整读回视图 */
export interface SessionSystemPromptReadback extends SessionSystemPromptStatus {
    /** 当前追加段全文；未设置为 null */
    systemPrompt: string | null;
}
export declare class SessionSystemPromptStore {
    private readonly dir;
    private readonly file;
    private readonly maxChars;
    /** true = 宿主 SystemPrompt registry 可用且 section 注册成功 */
    private supported;
    private cache;
    private ready;
    /** 进程内写队列：串行化读-改-写，避免并发 set/delete 互相覆盖 */
    private queue;
    constructor(options?: {
        dshHome?: string;
        maxChars?: number;
    });
    /** 存储长度上限（供路由校验使用） */
    get maxLength(): number;
    /** 幂等初始化：读盘（缺失/损坏按空表处理，损坏文件改名保留现场） */
    ensureReady(): Promise<void>;
    /** 宿主能力标记：section 注册成功后置 true */
    markSupported(supported: boolean): void;
    get isSupported(): boolean;
    /** 读取某会话追加段全文（未设置为 null） */
    get(sessionId: string): Promise<string | null>;
    /**
     * 同步读缓存（SystemPrompt section 的 text provider 是同步函数，装配热路径
     * 不能 await）。存储未初始化时视为未设置 —— index.ts 会在插件激活期先
     * ensureReady()，正常流程不会走到这个窗口。
     */
    peek(sessionId: string): string | null;
    /** 详情视图：只回元数据，不回全文 */
    status(sessionId: string): Promise<SessionSystemPromptStatus>;
    /** 完整读回视图（GET /sessions/:id/system-prompt） */
    readback(sessionId: string): Promise<SessionSystemPromptReadback>;
    /** 设置（text 为空串 = 清空），返回是否落盘成功 */
    set(sessionId: string, text: string): Promise<boolean>;
    /** 会话删除时清理追加段（幂等、尽力而为） */
    delete(sessionId: string): Promise<void>;
    /** 串行化读-改-写（与 ApiKeyStore 的写队列同型） */
    private enqueue;
    /** 原子落盘（tmp + rename）；失败返回 false，由调用方决定是否回滚内存 */
    private persist;
}
/** 全局动态 section 的稳定名字（不与任何 harness 内建段重名） */
export declare const SESSION_SYSTEM_PROMPT_SECTION = "web-service:session-system-prompt";
/**
 * 排位在 DEPLOYMENT_PERSONA_SUFFIX（10200）之后：追加段出现在组装出的
 * system prompt 末尾，即「追加到预设系统提示词之后」。留 100 的间隔给宿主
 * 未来可能的收尾段，避免紧贴冲突。
 */
export declare const SESSION_SYSTEM_PROMPT_ORDER = 10300;
export interface SessionSystemPromptRegistration {
    /** true = 已在宿主 SystemPrompt registry 注册成功 */
    supported: boolean;
    /** 不支持时的原因（宿主无 systemPrompt 服务 / 注册抛错） */
    reason?: string;
}
/**
 * 在宿主 SystemPrompt registry 注册全局动态 section（能力探测式：旧宿主
 * 没有 systemPrompt 服务时返回 supported:false，绝不阻断插件装载）。
 *
 * section 的 text provider 在**每次模型步 assemble**时按 `context.agent.id`
 * （== sessionId）读当前存储值 —— 因此 PUT 更新 / 清空后立即生效，无需重建
 * 会话；跨进程重启、/compact 后同样按会话 id 读到最新值。
 */
export declare function registerSessionSystemPrompt(ctx: Context, store: SessionSystemPromptStore): SessionSystemPromptRegistration;
