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
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
/** 解析 DSH 配置根：config.dshHome → $DSH_HOME → ~/.dsh（与 api-keys-store 同口径） */
export function resolveSystemPromptDshHome(dshHome) {
    return dshHome || process.env.DSH_HOME || path.join(homedir(), '.dsh');
}
/** 会话级追加 system prompt 的默认长度上限（字符数） */
export const DEFAULT_MAX_SYSTEM_PROMPT_LENGTH = 65536;
/**
 * 规范化会话级 systemPrompt 输入：
 * - 必须是 string（undefined/null 视为未提供，由调用方决定语义）；
 * - \r\n / \r 统一为 \n，去首尾空白；
 * - 规范化后为空串 = 清空追加段（合法）；
 * - 超过 maxChars 拒绝（按 UTF-16 码元计数，与 JS string.length 一致）。
 */
export function normalizeSystemPromptInput(raw, maxChars = DEFAULT_MAX_SYSTEM_PROMPT_LENGTH) {
    if (raw === undefined || raw === null)
        return { ok: false, text: '', error: 'systemPrompt is required (string; empty string clears the appended prompt)', code: 'SYSTEM_PROMPT_REQUIRED' };
    if (typeof raw !== 'string')
        return { ok: false, text: '', error: 'systemPrompt must be a string', code: 'SYSTEM_PROMPT_INVALID' };
    const text = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    if (text.length > maxChars) {
        return {
            ok: false,
            text,
            length: text.length,
            error: `systemPrompt is too long (${text.length} chars > max ${maxChars})`,
            code: 'SYSTEM_PROMPT_TOO_LONG',
        };
    }
    return { ok: true, text };
}
export class SessionSystemPromptStore {
    dir;
    file;
    maxChars;
    /** true = 宿主 SystemPrompt registry 可用且 section 注册成功 */
    supported = false;
    cache = null;
    ready = null;
    /** 进程内写队列：串行化读-改-写，避免并发 set/delete 互相覆盖 */
    queue = Promise.resolve();
    constructor(options = {}) {
        this.dir = path.join(resolveSystemPromptDshHome(options.dshHome), 'dsh-web-service');
        this.file = path.join(this.dir, 'session-system-prompts.json');
        this.maxChars = options.maxChars && options.maxChars > 0 ? options.maxChars : DEFAULT_MAX_SYSTEM_PROMPT_LENGTH;
    }
    /** 存储长度上限（供路由校验使用） */
    get maxLength() {
        return this.maxChars;
    }
    // ---------- 初始化 ----------
    /** 幂等初始化：读盘（缺失/损坏按空表处理，损坏文件改名保留现场） */
    ensureReady() {
        this.ready ??= (async () => {
            let file = null;
            try {
                const raw = await readFile(this.file, 'utf8');
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object' && parsed.prompts && typeof parsed.prompts === 'object') {
                    file = { version: 1, prompts: sanitizedPrompts(parsed.prompts) };
                }
            }
            catch (e) {
                if (e?.code === 'ENOENT') {
                    file = { version: 1, prompts: {} };
                }
                else {
                    // 损坏：保留现场（.corrupt-<ts>），按空表继续 —— fail-open 只影响追加段本身，
                    // 绝不能让会话管理接口 5xx。
                    try {
                        await rename(this.file, `${this.file}.corrupt-${Date.now()}`);
                    }
                    catch { /* 尽力而为 */ }
                    file = { version: 1, prompts: {} };
                }
            }
            this.cache = file;
        })();
        return this.ready;
    }
    // ---------- 能力标记 ----------
    /** 宿主能力标记：section 注册成功后置 true */
    markSupported(supported) {
        this.supported = supported;
    }
    get isSupported() {
        return this.supported;
    }
    // ---------- 读 ----------
    /** 读取某会话追加段全文（未设置为 null） */
    async get(sessionId) {
        await this.ensureReady();
        return this.cache.prompts[sessionId]?.text ?? null;
    }
    /**
     * 同步读缓存（SystemPrompt section 的 text provider 是同步函数，装配热路径
     * 不能 await）。存储未初始化时视为未设置 —— index.ts 会在插件激活期先
     * ensureReady()，正常流程不会走到这个窗口。
     */
    peek(sessionId) {
        return this.cache?.prompts[sessionId]?.text ?? null;
    }
    /** 详情视图：只回元数据，不回全文 */
    async status(sessionId) {
        await this.ensureReady();
        const stored = this.cache.prompts[sessionId];
        return {
            supported: this.supported,
            hasSystemPrompt: Boolean(stored?.text),
            systemPromptLength: stored?.text.length ?? 0,
            ...(stored ? { updatedAt: stored.updatedAt } : {}),
        };
    }
    /** 完整读回视图（GET /sessions/:id/system-prompt） */
    async readback(sessionId) {
        const text = await this.get(sessionId);
        const status = await this.status(sessionId);
        return { ...status, systemPrompt: text };
    }
    // ---------- 写 ----------
    /** 设置（text 为空串 = 清空），返回是否落盘成功 */
    async set(sessionId, text) {
        await this.ensureReady();
        return this.enqueue(async () => {
            const next = { version: 1, prompts: { ...this.cache.prompts } };
            if (text)
                next.prompts[sessionId] = { text, updatedAt: Date.now() };
            else
                delete next.prompts[sessionId];
            const saved = await this.persist(next);
            if (saved)
                this.cache = next;
            return saved;
        });
    }
    /** 会话删除时清理追加段（幂等、尽力而为） */
    async delete(sessionId) {
        await this.ensureReady();
        await this.enqueue(async () => {
            if (!this.cache.prompts[sessionId])
                return;
            const next = { version: 1, prompts: { ...this.cache.prompts } };
            delete next.prompts[sessionId];
            if (await this.persist(next))
                this.cache = next;
        });
    }
    /** 串行化读-改-写（与 ApiKeyStore 的写队列同型） */
    enqueue(task) {
        const run = this.queue.then(task, task);
        this.queue = run.catch(() => undefined);
        return run;
    }
    /** 原子落盘（tmp + rename）；失败返回 false，由调用方决定是否回滚内存 */
    async persist(next) {
        try {
            await mkdir(this.dir, { recursive: true });
            const tmp = `${this.file}.tmp-${process.pid}-${Date.now()}`;
            await writeFile(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
            await rename(tmp, this.file);
            return true;
        }
        catch {
            return false;
        }
    }
}
/** 丢弃非法条目（防御损坏文件；text 必须是非空 string） */
function sanitizedPrompts(raw) {
    const out = {};
    for (const [id, value] of Object.entries(raw || {})) {
        const text = value?.text;
        if (typeof id === 'string' && id && typeof text === 'string' && text) {
            out[id] = { text, updatedAt: Number(value.updatedAt) || 0 };
        }
    }
    return out;
}
// ==================== 宿主 section 注册 ====================
/** 全局动态 section 的稳定名字（不与任何 harness 内建段重名） */
export const SESSION_SYSTEM_PROMPT_SECTION = 'web-service:session-system-prompt';
/**
 * 排位在 DEPLOYMENT_PERSONA_SUFFIX（10200）之后：追加段出现在组装出的
 * system prompt 末尾，即「追加到预设系统提示词之后」。留 100 的间隔给宿主
 * 未来可能的收尾段，避免紧贴冲突。
 */
export const SESSION_SYSTEM_PROMPT_ORDER = 10300;
/**
 * 在宿主 SystemPrompt registry 注册全局动态 section（能力探测式：旧宿主
 * 没有 systemPrompt 服务时返回 supported:false，绝不阻断插件装载）。
 *
 * section 的 text provider 在**每次模型步 assemble**时按 `context.agent.id`
 * （== sessionId）读当前存储值 —— 因此 PUT 更新 / 清空后立即生效，无需重建
 * 会话；跨进程重启、/compact 后同样按会话 id 读到最新值。
 */
export function registerSessionSystemPrompt(ctx, store) {
    const registry = (() => {
        try {
            return ctx.get ? ctx.get('systemPrompt') : undefined;
        }
        catch {
            return undefined;
        }
    })();
    if (!registry || typeof registry.section !== 'function' || typeof registry.getSectionOrder !== 'function') {
        return { supported: false, reason: 'host systemPrompt registry unavailable' };
    }
    let order;
    try {
        order = typeof registry.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX') === 'number'
            ? registry.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX') + 100
            : SESSION_SYSTEM_PROMPT_ORDER;
    }
    catch {
        order = SESSION_SYSTEM_PROMPT_ORDER;
    }
    try {
        ctx.effect(() => registry.section({
            name: SESSION_SYSTEM_PROMPT_SECTION,
            order,
            interpolate: false,
            text: (context) => {
                const sessionId = context?.agent?.id;
                if (typeof sessionId !== 'string' || !sessionId)
                    return '';
                // 同步读缓存；未初始化（极端窗口）视为未设置。
                return store.peek(sessionId) ?? '';
            },
        }), 'dsh-web-service: session system-prompt section');
        store.markSupported(true);
        return { supported: true };
    }
    catch (e) {
        store.markSupported(false);
        return { supported: false, reason: e?.message || 'systemPrompt.section() failed' };
    }
}
//# sourceMappingURL=session-system-prompt.js.map