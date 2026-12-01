/**
 * dsh-web-service - Session Management API Handlers
 */
import { randomUUID } from 'node:crypto';
import { sendJson } from './router.js';
import { compareSessionsByActivityDesc } from './session-order.js';
import { discoverSkills, resolveSkillRoot } from './skill-utils.js';
import { currentAgentModel } from './session-model.js';
import { normalizeSystemPromptInput } from './session-system-prompt.js';
/**
 * 防御式快照 live session 的事件日志：不同 DSH 核心版本里 `sessions.get()`
 * 返回的记录结构不同（Session 实例的 events 是 getter；某些版本是包装记录，
 * events 可能缺失或非数组）。任何形态异常都不能让 GET /sessions/:id 500，
 * 否则调用方（如三方控制台）会误判会话丢失而重建，导致多轮上下文清零。
 */
function snapshotLiveEvents(liveSession, fallback) {
    const ev = liveSession?.events;
    if (Array.isArray(ev))
        return ev.slice();
    if (ev && typeof ev[Symbol.iterator] === 'function') {
        try {
            return [...ev];
        }
        catch { /* fallthrough */ }
    }
    return fallback;
}
/** 完整快照走历史分页接口时的消息上限（page 以消息数为分页单位）。 */
const SESSION_SNAPSHOT_MAX_MESSAGES = 1000;
/**
 * 读取会话快照（持久事件 + header + 投影值）。
 *
 * DSH 0.2.2-rc.1 移除了 `sessionController.inspect`（commit 0c23ad233d
 * "refactor(session-controller): remove unused inspection facade"）。本插件原先只走
 * inspect，失败后退回活会话内存事件；而会话在 turn/end 后已从活会话释放，于是
 * `GET /sessions/:id/history` 对所有已结束会话恒返回空历史（task-145 根因：ask
 * 答复后的续跑正文取不到，界面写成「远端续跑已结束，未返回内容」）。
 *
 * 按宿主能力依次回退：
 *  1. `sessionQuery.observeSession` —— 当前宿主（>=0.2.2-rc.1）的 cold-safe 完整观测，
 *     返回 header/events/projections，语义等价于原 inspect；
 *  2. `sessionController.events` / `page` —— 仍公开的 cold-safe 历史分页；
 *  3. `sessionController.inspect` —— 旧宿主；
 *  4. 活会话内存事件 —— 最后兜底（仅覆盖仍在内存中的会话）。
 */
async function readSessionSnapshot(ctx, sessionId, projectionMode = 'none', maxMessages = SESSION_SNAPSHOT_MAX_MESSAGES) {
    const signal = new AbortController().signal;
    const sessionQuery = ctx.get('sessionQuery');
    if (sessionQuery && typeof sessionQuery.observeSession === 'function') {
        let observation;
        try {
            observation = await sessionQuery.observeSession(sessionId, { signal, projectionMode });
            return {
                events: Array.isArray(observation?.events) ? [...observation.events] : [],
                header: observation?.header,
                values: observation?.projections?.values,
                source: 'sessionQuery',
            };
        }
        catch {
            /* 宿主未挂载 session-query / 会话尚不可观测 → 继续回退 */
        }
        finally {
            try {
                observation?.[Symbol.dispose]?.();
            }
            catch { /* 释放观测租约失败不影响已取到的快照 */ }
        }
    }
    const sessionController = ctx.get('sessionController');
    if (sessionController) {
        for (const method of ['events', 'page']) {
            if (typeof sessionController[method] !== 'function')
                continue;
            try {
                const page = await sessionController[method]({ address: { kind: 'session', sessionId }, maxMessages }, signal);
                const records = Array.isArray(page?.records) ? page.records : [];
                return {
                    events: records.map((record) => record?.event ?? record).filter(Boolean),
                    source: 'sessionController.events',
                };
            }
            catch { /* 该宿主无此入口或读取失败 → 继续回退 */ }
        }
        if (typeof sessionController.inspect === 'function') {
            try {
                const inspected = await sessionController.inspect(sessionId, signal);
                return {
                    events: inspected?.events || [],
                    header: inspected?.meta,
                    values: inspected?.projections?.values,
                    source: 'sessionController.inspect',
                };
            }
            catch { /* fallthrough */ }
        }
    }
    const sessionsService = ctx.get('sessions');
    const liveSession = sessionsService?.get ? sessionsService.get(sessionId) : undefined;
    if (liveSession) {
        return { events: snapshotLiveEvents(liveSession, []), header: liveSession.header, source: 'live' };
    }
    return { events: [], source: 'none' };
}
/** 读取会话完整持久事件日志（供统计 / 任务清单 / 技能目录等使用）。 */
async function loadSessionEvents(ctx, sessionId) {
    const snapshot = await readSessionSnapshot(ctx, sessionId);
    if (snapshot.events.length > 0)
        return snapshot.events;
    // 会话刚创建、尚未落盘时宿主可能只有内存事件：补一次活会话快照。
    const sessionsService = ctx.get('sessions');
    const liveSession = sessionsService?.get ? sessionsService.get(sessionId) : undefined;
    return liveSession ? snapshotLiveEvents(liveSession, snapshot.events) : snapshot.events;
}
/**
 * 读取一页会话历史事件：优先走宿主 cold-safe 分页（按消息数），
 * 旧宿主没有分页入口时退回完整快照由调用方本地切片。
 */
async function readSessionHistoryEvents(ctx, sessionId, maxMessages, beforeSeq) {
    const signal = new AbortController().signal;
    const sessionController = ctx.get('sessionController');
    for (const method of ['events', 'page']) {
        if (!sessionController || typeof sessionController[method] !== 'function')
            continue;
        try {
            const request = { address: { kind: 'session', sessionId }, maxMessages };
            if (beforeSeq !== undefined)
                request.beforeSeq = beforeSeq;
            const page = await sessionController[method](request, signal);
            const records = Array.isArray(page?.records) ? page.records : [];
            return {
                events: records.map((record) => record?.event ?? record).filter(Boolean),
                pageHasMore: Boolean(page?.hasMore),
            };
        }
        catch { /* 该宿主无此入口或读取失败 → 完整快照回退 */ }
    }
    const snapshot = await readSessionSnapshot(ctx, sessionId);
    let events = snapshot.events;
    if (beforeSeq !== undefined)
        events = events.filter((ev) => typeof ev?.seq !== 'number' || ev.seq < beforeSeq);
    return { events };
}
function finiteNonNegative(v) {
    return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}
/** 会话级 agentPreset 运行时记录（宿主会话元数据不可读时的 GET 回读兜底；进程内存级）。 */
const sessionPresetMemo = new Map();
/**
 * 尽力对运行中会话应用模式预设：探测宿主 sessionController / agentPresets 服务上的
 * 运行时应用能力（不同宿主版本能力不定，方法名/签名都无法从类型确认）。没有可用能力
 * 或调用失败都返回 applied:false 而不报错——preset 的持久化语义由上层（三方控制台
 * 任务级 agentPreset）兜底，下轮建会话必然生效。
 */
async function applySessionAgentPreset(ctx, sessionId, preset) {
    if (!preset)
        return { applied: false, reason: 'preset-cleared' };
    const sessionController = ctx.get('sessionController');
    for (const method of ['selectPreset', 'applyPreset', 'setPreset', 'applyAgentPreset']) {
        if (sessionController && typeof sessionController[method] === 'function') {
            try {
                await sessionController[method]({ sessionId, agentPreset: preset, preset });
                return { applied: true };
            }
            catch (e) {
                return { applied: false, reason: e?.message || `${method} failed` };
            }
        }
    }
    const presetsService = ctx.get('agentPresets');
    for (const method of ['applySession', 'applyToSession']) {
        if (presetsService && typeof presetsService[method] === 'function') {
            try {
                await presetsService[method](sessionId, preset);
                return { applied: true };
            }
            catch (e) {
                return { applied: false, reason: e?.message || `${method} failed` };
            }
        }
    }
    return { applied: false, reason: 'host-not-supported' };
}
function eventTime(ev) {
    return finiteNonNegative(ev?.time) ? ev.time : null;
}
/**
 * 读取宿主 agentTeams 服务（DSH ≥0.2.2-rc.2 随 dsh-base 内建，提供根会话
 * team/mode 事件的 setEnabled/isEnabled）。旧版 DSH / 其它引擎没有该服务 →
 * 返回 undefined，调用方按"不支持"处理，绝不影响既有请求。
 */
function resolveTeamService(ctx) {
    let teams;
    try {
        teams = ctx.get ? ctx.get('agentTeams') : ctx.agentTeams;
    }
    catch {
        teams = undefined;
    }
    return teams && typeof teams.setEnabled === 'function' && typeof teams.isEnabled === 'function'
        ? teams
        : undefined;
}
/** 会话 team/mode 状态（无 agent / 无服务时 enabled 未知，仅回 supported）。 */
function readSessionTeamMode(ctx, sessionId) {
    const teams = resolveTeamService(ctx);
    if (!teams)
        return { supported: false };
    try {
        const agentsService = ctx.get('agents');
        const agent = agentsService?.get ? agentsService.get(sessionId) : undefined;
        if (!agent)
            return { supported: true };
        return { supported: true, enabled: teams.isEnabled(agent) === true };
    }
    catch {
        return { supported: true };
    }
}
/**
 * 对运行中根会话应用智能体团队协作选择：setEnabled 幂等（同值不追加事件）并
 * flush 持久化。会话 agent 不活跃（已归档/未激活）时返回 no-agent 而非报错——
 * 上层按任务级持久化语义兜底，下轮建会话生效。
 */
async function applySessionTeamMode(ctx, sessionId, enabled) {
    const teams = resolveTeamService(ctx);
    if (!teams)
        return { supported: false, applied: false, reason: 'host-not-supported' };
    try {
        const agentsService = ctx.get('agents');
        const agent = agentsService?.get ? agentsService.get(sessionId) : undefined;
        if (!agent)
            return { supported: true, applied: false, reason: 'no-agent' };
        await teams.setEnabled(agent, enabled);
        return { supported: true, applied: true, enabled: teams.isEnabled(agent) === true };
    }
    catch (e) {
        return { supported: true, applied: false, reason: e?.message || 'setEnabled failed' };
    }
}
/**
 * 是否为携带非空首 token 的流块（对齐 harness session-stats 投影的 isTokenDelta）。
 * assistant/chunk 载荷: { turn, step, chunk: { type: 'text-delta'|'reasoning-delta', text }
 *   | { type: 'tool-call-delta', argumentsDelta?, name? } | ... }
 */
function isTokenDeltaChunk(chunk) {
    if (!chunk || typeof chunk !== 'object')
        return false;
    switch (chunk.type) {
        case 'text-delta':
        case 'reasoning-delta':
            return typeof chunk.text === 'string' && chunk.text !== '';
        case 'tool-call-delta':
            return (typeof chunk.argumentsDelta === 'string' && chunk.argumentsDelta !== '')
                || chunk.name !== undefined;
        default:
            return false;
    }
}
/**
 * 持久事件日志 → 会话级实时统计，字段语义对齐 harness 的
 * `@deepseek-ai/dsh-session-stats` 投影与 token-meter 账本：
 *  - steps 计 `step/end`（步骤生命周期权威事件，完成/失败/取消都会落一条）；
 *  - turns 为出现过分步闭合 turn 的去重数；
 *  - llmMs = step/start → assistant/message 墙钟；
 *  - 首 token = step/start 后首个非空 delta 块（assistant/chunk），跨 step 内 llm/retry 仍有效；
 *  - decode 仅统计同时带 usage.outputTokens 的步（首 token → assistant/message）；
 *  - toolMs 按 callId 配对 tool/call → tool/result；
 *  - usage 为各步 assistant/message.usage（以及独立 usage 事件）的账本总和。
 * 时间戳缺失的事件只跳过自身时间贡献，不影响其他统计。
 */
export function foldSessionStats(events) {
    const out = {
        turns: 0, steps: 0, llmMs: 0, toolMs: 0,
        ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0,
        usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
    };
    const turnsSeen = new Set();
    // 当前打开的 step 边界；message 组装后置 null，step/end 再兜底清理
    let openStep = null;
    const pendingCalls = new Map();
    // 旧版核心可能以独立 usage 事件记账；只要日志里有带 usage 的 assistant/message，
    // 就不重复计入独立 usage 事件，避免账本双算。
    const hasMessageUsage = (events || []).some((ev) => ev?.type === 'assistant/message' && ev?.data?.usage && typeof ev.data.usage === 'object');
    const closeStep = () => { openStep = null; };
    for (const ev of events || []) {
        const t = eventTime(ev);
        switch (ev?.type) {
            case 'step/start': {
                closeStep();
                openStep = { startTime: t, firstTokenTime: null };
                break;
            }
            case 'assistant/chunk': {
                if (openStep && openStep.firstTokenTime === null && t !== null
                    && isTokenDeltaChunk(ev.data?.chunk)) {
                    openStep.firstTokenTime = t;
                }
                break;
            }
            case 'assistant/message': {
                if (openStep && openStep.startTime !== null && t !== null) {
                    out.llmMs += Math.max(0, t - openStep.startTime);
                }
                // 首 token 延迟只在消息组装（步正常走完模型调用）时计入，取消步不计
                if (openStep && openStep.startTime !== null && openStep.firstTokenTime !== null && t !== null) {
                    out.ttftMs += Math.max(0, openStep.firstTokenTime - openStep.startTime);
                    out.ttftSteps += 1;
                }
                if (openStep && openStep.firstTokenTime !== null && t !== null) {
                    const usage = ev.data?.usage;
                    if (usage && typeof usage === 'object' && finiteNonNegative(usage.outputTokens)) {
                        out.decodeMs += Math.max(0, t - openStep.firstTokenTime);
                        out.decodeTokens += usage.outputTokens;
                    }
                }
                // token 账本累加（billed input = 未缓存输入 + 缓存读 + 缓存写）
                const usage = ev.data?.usage;
                if (usage && typeof usage === 'object') {
                    if (finiteNonNegative(usage.inputTokens))
                        out.usage.inputTokens += usage.inputTokens;
                    if (finiteNonNegative(usage.cacheReadTokens))
                        out.usage.cacheReadTokens += usage.cacheReadTokens;
                    if (finiteNonNegative(usage.cacheWriteTokens))
                        out.usage.cacheWriteTokens += usage.cacheWriteTokens;
                    if (finiteNonNegative(usage.outputTokens))
                        out.usage.outputTokens += usage.outputTokens;
                }
                closeStep();
                break;
            }
            case 'step/end': {
                out.steps += 1;
                if (finiteNonNegative(ev.data?.turn))
                    turnsSeen.add(ev.data.turn);
                closeStep();
                break;
            }
            case 'tool/call': {
                const callId = ev.data?.callId;
                if (typeof callId === 'string' && callId && t !== null)
                    pendingCalls.set(callId, t);
                break;
            }
            case 'tool/result': {
                const callId = ev.data?.message?.content?.find?.((c) => c?.type === 'tool-result')?.toolCallId
                    ?? ev.data?.callId;
                const start = typeof callId === 'string' ? pendingCalls.get(callId) : undefined;
                if (start !== undefined && t !== null) {
                    out.toolMs += Math.max(0, t - start);
                    pendingCalls.delete(callId);
                }
                break;
            }
            case 'usage': {
                // 旧版核心的独立 usage 记账事件（新版在 assistant/message.usage 上）
                if (!hasMessageUsage) {
                    const u = ev.data?.usage || ev.data;
                    if (u && typeof u === 'object') {
                        if (finiteNonNegative(u.inputTokens))
                            out.usage.inputTokens += u.inputTokens;
                        if (finiteNonNegative(u.cacheReadTokens))
                            out.usage.cacheReadTokens += u.cacheReadTokens;
                        if (finiteNonNegative(u.cacheWriteTokens))
                            out.usage.cacheWriteTokens += u.cacheWriteTokens;
                        if (finiteNonNegative(u.outputTokens))
                            out.usage.outputTokens += u.outputTokens;
                    }
                }
                break;
            }
            default:
                break;
        }
    }
    out.turns = turnsSeen.size;
    return out;
}
/** 规整模型写入的清单：丢弃空内容、未知状态回落 pending（对齐 harness 的闭合三态）。 */
function normalizeTodos(raw) {
    if (!Array.isArray(raw))
        return [];
    const out = [];
    for (const item of raw) {
        const content = typeof item?.content === 'string' ? item.content.trim() : '';
        if (!content)
            continue;
        const status = item?.status === 'in_progress' || item?.status === 'completed'
            ? item.status
            : 'pending';
        out.push({ content, status });
    }
    return out;
}
/**
 * 持久事件日志 → 会话任务清单与运行时长。
 *  - 清单：`todo/write` 整表替换（last-write-wins），`turn/start` 清空
 *    —— 与 harness `todos` 投影完全一致（turn/end 保留上一轮清单可见）；
 *  - 运行时长：最后一个 turn 边界决定（turn/start 未闭合 = 运行中）。
 * 时间戳缺失的事件只跳过自身时间贡献，不影响其他字段。
 */
export function foldSessionTodos(events, now = Date.now()) {
    const out = {
        todos: [], updatedAt: null, turnStartedAt: null, turnEndedAt: null,
        lastEventAt: null, running: false, elapsedMs: 0, turns: 0,
    };
    const turnsSeen = new Set();
    for (const ev of events || []) {
        const t = eventTime(ev);
        if (t !== null)
            out.lastEventAt = out.lastEventAt === null ? t : Math.max(out.lastEventAt, t);
        switch (ev?.type) {
            case 'turn/start': {
                // 新一轮开始即清空上一轮清单（与 harness 投影同语义）
                out.todos = [];
                out.updatedAt = null;
                out.turnStartedAt = t;
                out.turnEndedAt = null;
                if (finiteNonNegative(ev.data?.turn))
                    turnsSeen.add(ev.data.turn);
                break;
            }
            case 'turn/end': {
                out.turnEndedAt = t;
                if (finiteNonNegative(ev.data?.turn))
                    turnsSeen.add(ev.data.turn);
                break;
            }
            case 'todo/write': {
                out.todos = normalizeTodos(ev.data?.todos);
                out.updatedAt = t;
                break;
            }
            default:
                break;
        }
    }
    out.turns = turnsSeen.size;
    out.running = out.turnStartedAt !== null && out.turnEndedAt === null;
    if (out.running && out.turnStartedAt !== null) {
        out.elapsedMs = Math.max(0, now - out.turnStartedAt);
    }
    else if (out.turnStartedAt !== null && out.turnEndedAt !== null) {
        out.elapsedMs = Math.max(0, out.turnEndedAt - out.turnStartedAt);
    }
    return out;
}
/** live agent 运行态（权威）：返回 undefined 表示查不到（调用方回退事件推断）。 */
function liveRunningState(ctx, sessionId) {
    const agentsService = ctx.get('agents');
    const agent = agentsService?.get ? agentsService.get(sessionId) : undefined;
    if (agent && typeof agent.status === 'string')
        return agent.status === 'running';
    return undefined;
}
/**
 * 解析建会话/更新接口的会话级 systemPrompt 输入：
 * - `systemPrompt` 与 `appendSystemPrompt` 是等价别名；
 * - 两个字段同时提供且规范化后值不同 → 拒绝（避免静默取其一）；
 * - 都未提供 → { provided: false }（不改动）。
 * 注意：建会话时 `''` 与未提供都表示「不设置追加段」。
 */
export function resolveSessionSystemPromptInput(body, maxChars) {
    const hasPrimary = body.systemPrompt !== undefined;
    const hasAlias = body.appendSystemPrompt !== undefined;
    if (!hasPrimary && !hasAlias)
        return { provided: false, text: '' };
    const primary = hasPrimary ? normalizeSystemPromptInput(body.systemPrompt, maxChars) : undefined;
    const alias = hasAlias ? normalizeSystemPromptInput(body.appendSystemPrompt, maxChars) : undefined;
    if (primary && !primary.ok)
        return { error: primary.error, code: primary.code, length: primary.length };
    if (alias && !alias.ok)
        return { error: alias.error, code: alias.code, length: alias.length };
    if (primary && alias && primary.text !== alias.text) {
        return { error: 'systemPrompt and appendSystemPrompt must match when both are provided', code: 'SYSTEM_PROMPT_CONFLICT' };
    }
    return { provided: true, text: primary?.text ?? alias.text };
}
export function registerSessionRoutes(ctx, router, config, promptStore) {
    // 1. 查询会话列表
    router.get('/sessions', async (_req, res, _params, query) => {
        try {
            const sessionController = ctx.get('sessionController');
            const workspaceRegistry = ctx.get('workspaceRegistry');
            let rawList = [];
            if (sessionController && typeof sessionController.list === 'function') {
                const result = await sessionController.list({}, new AbortController().signal);
                rawList = result?.items || [];
            }
            // 如果指定了 search 关键字
            if (query.search && query.search.trim()) {
                const kw = query.search.trim().toLowerCase();
                rawList = rawList.filter((s) => (s.title && s.title.toLowerCase().includes(kw)) ||
                    String(s.sessionId || s.id).toLowerCase().includes(kw));
            }
            // 如果指定了 workspaceId 过滤
            if (query.workspaceId && workspaceRegistry) {
                const ws = workspaceRegistry.get(query.workspaceId);
                if (ws) {
                    const validIds = new Set([...ws.sessionIds].map(String));
                    rawList = rawList.filter((s) => validIds.has(String(s.sessionId || s.id)));
                }
                else {
                    rawList = [];
                }
            }
            // 防御性排序：上游列表多数版本已是最新在前，但排序契约不应依赖上游实现。
            // 最近活动降序（updatedAt > lastActivityAt > createdAt），排序键兼容 epoch 毫秒与 ISO 字符串。
            rawList = rawList.slice().sort(compareSessionsByActivityDesc);
            // 构建工作区映射
            const sessionWorkspaceMap = new Map();
            if (workspaceRegistry) {
                for (const ws of workspaceRegistry.list()) {
                    for (const sid of ws.sessionIds) {
                        sessionWorkspaceMap.set(String(sid), String(ws.id));
                    }
                }
            }
            const items = rawList.map((s) => {
                const sid = String(s.sessionId || s.id);
                return {
                    id: sid,
                    title: s.title || 'Untitled Session',
                    createdAt: s.createdAt,
                    updatedAt: s.updatedAt,
                    lastActivityAt: s.lastActivityAt,
                    workspaceId: sessionWorkspaceMap.get(sid),
                    status: s.running ? 'running' : 'idle',
                };
            });
            sendJson(res, 200, { ok: true, data: items });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err.message });
        }
    });
    // 2. 查询单个会话详情
    router.get('/sessions/:id', async (_req, res, params) => {
        try {
            const sessionController = ctx.get('sessionController');
            const workspaceRegistry = ctx.get('workspaceRegistry');
            const sessionId = params.id;
            // 会话详情需要 title 投影：优先 cold-safe 完整快照（sessionQuery 观测）。
            const snapshot = await readSessionSnapshot(ctx, sessionId, 'all');
            let meta = null;
            if (snapshot.header) {
                meta = { ...snapshot.header };
                if (snapshot.values?.title)
                    meta.title = snapshot.values.title;
            }
            let events = snapshot.events;
            // 快照不可用/为空时退回活会话内存数据（会话刚创建尚未落盘等窗口）。
            const sessionsService = ctx.get('sessions');
            const liveSession = (!meta || events.length === 0) && sessionsService?.get ? sessionsService.get(sessionId) : undefined;
            if (liveSession) {
                if (!meta)
                    meta = liveSession.header ?? null;
                if (meta && !meta.title)
                    meta.title = ctx.get('sessionTitle')?.get?.(liveSession)?.title;
                if (events.length === 0)
                    events = snapshotLiveEvents(liveSession, []);
            }
            if (!meta) {
                sendJson(res, 404, { ok: false, error: `Session '${sessionId}' not found`, code: 'NOT_FOUND' });
                return;
            }
            // 查询所属工作区
            let workspaceId;
            if (workspaceRegistry) {
                for (const ws of workspaceRegistry.list()) {
                    if ([...ws.sessionIds].map(String).includes(sessionId)) {
                        workspaceId = String(ws.id);
                        break;
                    }
                }
            }
            const agentsService = ctx.get('agents');
            const agent = agentsService?.get ? agentsService.get(sessionId) : undefined;
            const isRunning = agent?.status === 'running';
            // 获取当前运行模型；只回传公开选择字段，避免泄漏模型适配器配置。
            const selection = currentAgentModel(agent, sessionController);
            const currentModel = selection ? {
                provider: selection.provider,
                model: selection.model,
                reasoningEffort: selection.reasoningEffort,
            } : undefined;
            // 宿主 header 不含 updatedAt：用末条事件的落盘时间回退（旧 inspect meta 的等价语义）。
            const lastEventAt = events.reduce((max, ev) => (finiteNonNegative(ev?.time) && ev.time > max ? ev.time : max), 0);
            const item = {
                id: String(meta.id),
                title: meta.title || 'Untitled Session',
                createdAt: meta.createdAt,
                updatedAt: finiteNonNegative(meta.updatedAt) ? meta.updatedAt : (lastEventAt || meta.createdAt),
                workspaceId,
                status: isRunning ? 'running' : 'idle',
                model: currentModel,
                agentPreset: meta?.agentPreset || sessionPresetMemo.get(String(meta.id)),
                teamMode: readSessionTeamMode(ctx, sessionId),
            };
            // 会话级追加 systemPrompt 元数据（只回长度/标记，不回全文——详情接口避免超大响应；
            // 全文走 GET /sessions/:id/system-prompt）
            const systemPrompt = promptStore ? await promptStore.status(sessionId) : undefined;
            sendJson(res, 200, {
                ok: true,
                data: {
                    ...item,
                    eventCount: events.length,
                    cwd: meta.cwd,
                    systemPrompt,
                },
            });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err.message });
        }
    });
    // 3. 创建会话 (添加)
    router.post('/sessions', async (_req, res, _params, _query, body) => {
        try {
            const sessionController = ctx.get('sessionController');
            const workspaceRegistry = ctx.get('workspaceRegistry');
            // 会话级 systemPrompt：先校验再建会话，避免无效请求产生孤儿会话
            let promptInput = { provided: false, text: '' };
            if (promptStore && (body.systemPrompt !== undefined || body.appendSystemPrompt !== undefined)) {
                const parsed = resolveSessionSystemPromptInput(body, promptStore.maxLength);
                if ('error' in parsed) {
                    sendJson(res, 400, { ok: false, error: parsed.error, code: parsed.code });
                    return;
                }
                promptInput = parsed;
            }
            const sessionId = body.sessionId || `session-${randomUUID()}`;
            let createdSessionId = sessionId;
            if (sessionController && typeof sessionController.create === 'function') {
                const createResult = await sessionController.create({
                    sessionId,
                    workspaceId: body.workspaceId,
                    cwd: body.cwd,
                    agentPreset: body.agentPreset,
                });
                createdSessionId = String(createResult.sessionId);
            }
            else {
                // Fallback 直接使用 agents 创建
                const agentsService = ctx.get('agents');
                if (!agentsService) {
                    sendJson(res, 503, { ok: false, error: 'Agent service unavailable', code: 'SERVICE_UNAVAILABLE' });
                    return;
                }
                await agentsService.create({
                    sessionId,
                    meta: { cwd: body.cwd || process.cwd() },
                });
                if (body.workspaceId && workspaceRegistry) {
                    const ws = workspaceRegistry.get(body.workspaceId);
                    if (ws)
                        await ws.attachSession(sessionId);
                }
            }
            // 如果指定了标题
            if (body.title && body.title.trim() && sessionController?.rename) {
                try {
                    await sessionController.rename({ sessionId: createdSessionId, title: body.title.trim() });
                }
                catch {
                    // ignore rename error on create
                }
            }
            // 记录建会话时的模式预设（GET /sessions/:id 回读兜底）
            if (body.agentPreset && String(body.agentPreset).trim()) {
                sessionPresetMemo.set(createdSessionId, String(body.agentPreset).trim());
            }
            // 如果指定了特定模型
            if (body.provider && body.model && sessionController?.selectModel) {
                try {
                    // harness 的 selectModel 会无条件把选择持久化为部署全局默认；
                    // API 建会话属会话级选择，先记住原默认，设置后立即恢复，避免劫持
                    const defaultModelService = ctx.get('agentDefaultModel');
                    const previousDefault = defaultModelService && typeof defaultModelService.currentSelection === 'function'
                        ? defaultModelService.currentSelection()
                        : undefined;
                    await sessionController.selectModel({
                        sessionId: createdSessionId,
                        provider: body.provider,
                        model: body.model,
                        reasoningEffort: body.reasoningEffort,
                    });
                    if (previousDefault &&
                        defaultModelService &&
                        typeof defaultModelService.saveSelection === 'function') {
                        try {
                            await defaultModelService.saveSelection(previousDefault);
                        }
                        catch (restoreErr) {
                            console.warn('[dsh-web-service] restore previous default model failed:', restoreErr?.message);
                        }
                    }
                }
                catch (e) {
                    // 返回警告但会话仍创建成功
                }
            }
            // 建会话即设定运行权限（原生 permissionPresets；失败不影响会话创建）
            let permission;
            if (body.permission && String(body.permission).trim()) {
                try {
                    const r = await applySessionPermission(ctx, createdSessionId, String(body.permission).trim());
                    if (!('error' in r))
                        permission = r;
                }
                catch { /* ignore */ }
            }
            // 建会话即启用/停用智能体团队协作（首回合提示词评估前生效；旧引擎 supported:false 静默忽略）
            let teamMode;
            if (typeof body.teamMode === 'boolean') {
                const r = await applySessionTeamMode(ctx, createdSessionId, body.teamMode);
                teamMode = { supported: r.supported, enabled: r.enabled };
            }
            // 会话级原生 systemPrompt：落盘后由全局动态 section 在每次模型步按会话 id
            // 读取注入（appendSystemPrompt 语义）。宿主不支持时文本仍保存为期望状态
            // （节点升级后自动生效），但 applied=false 供调用方感知降级。
            let systemPrompt;
            if (promptStore) {
                if (promptInput.provided && promptInput.text) {
                    const saved = await promptStore.set(createdSessionId, promptInput.text);
                    systemPrompt = saved
                        ? {
                            supported: promptStore.isSupported,
                            applied: promptStore.isSupported,
                            hasSystemPrompt: true,
                            systemPromptLength: promptInput.text.length,
                            ...(!promptStore.isSupported ? { reason: 'host systemPrompt registry unavailable; prompt stored and will apply when the node supports it' } : {}),
                        }
                        : { supported: promptStore.isSupported, applied: false, hasSystemPrompt: false, systemPromptLength: 0, reason: 'persist system prompt failed' };
                }
                else {
                    const status = await promptStore.status(createdSessionId);
                    systemPrompt = { supported: status.supported, applied: false, hasSystemPrompt: status.hasSystemPrompt, systemPromptLength: status.systemPromptLength };
                    if (!status.supported)
                        systemPrompt.reason = 'host systemPrompt registry unavailable';
                }
            }
            sendJson(res, 201, {
                ok: true,
                data: {
                    permission,
                    sessionId: createdSessionId,
                    title: body.title || 'Untitled Session',
                    workspaceId: body.workspaceId,
                    teamMode,
                    systemPrompt,
                    systemPromptApplied: systemPrompt?.applied === true,
                },
            });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err.message });
        }
    });
    // 4. 修改会话 (修改标题 / 修改模型)
    router.put('/sessions/:id', async (_req, res, params, _query, body) => {
        try {
            const sessionController = ctx.get('sessionController');
            const sessionId = params.id;
            if (!body) {
                sendJson(res, 400, { ok: false, error: 'Empty update payload', code: 'BAD_REQUEST' });
                return;
            }
            const updates = {};
            // 修改标题
            if (body.title !== undefined) {
                const title = body.title.trim();
                if (sessionController && typeof sessionController.rename === 'function') {
                    const renameResult = await sessionController.rename({ sessionId, title });
                    updates.title = renameResult.title;
                }
            }
            // 修改模型（provider+model 成对修改；仅 reasoningEffort 时与当前 selection 合并，支持单独调推理强度）
            if ((body.provider && body.model) || body.reasoningEffort) {
                if (sessionController && typeof sessionController.selectModel === 'function') {
                    let provider = body.provider;
                    let model = body.model;
                    if ((!provider || !model) && body.reasoningEffort) {
                        // 单独调强度：读当前 selection 合并，避免把模型选择清掉
                        const agentsService = ctx.get('agents');
                        const agent = agentsService?.get ? agentsService.get(sessionId) : undefined;
                        const current = currentAgentModel(agent, sessionController);
                        if (!current?.provider || !current?.model) {
                            sendJson(res, 400, {
                                ok: false,
                                error: '会话尚无模型选择记录，无法单独修改推理强度（请连同 provider/model 一起传）',
                                code: 'NO_MODEL_SELECTION',
                            });
                            return;
                        }
                        provider = current.provider;
                        model = current.model;
                    }
                    const modelResult = await sessionController.selectModel({
                        sessionId,
                        provider: provider,
                        model: model,
                        reasoningEffort: body.reasoningEffort,
                    });
                    updates.model = modelResult;
                }
            }
            // 模式预设：宿主支持运行时应用则立即生效；否则仅记录并返回 applied:false（上层任务级持久化兜底）
            if (body.agentPreset !== undefined) {
                const preset = String(body.agentPreset || '').trim();
                if (preset)
                    sessionPresetMemo.set(sessionId, preset);
                else
                    sessionPresetMemo.delete(sessionId);
                updates.preset = { id: preset || undefined, ...(await applySessionAgentPreset(ctx, sessionId, preset)) };
            }
            // 智能体团队协作：运行时切换根会话 team/mode（不支持时 supported:false，由上层任务级持久化兜底）
            if (typeof body.teamMode === 'boolean') {
                updates.teamMode = await applySessionTeamMode(ctx, sessionId, body.teamMode);
            }
            sendJson(res, 200, {
                ok: true,
                data: {
                    sessionId,
                    ...updates,
                },
            });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err.message });
        }
    });
    // 5. 删除/归档会话 (删除)
    router.delete('/sessions/:id', async (_req, res, params) => {
        try {
            const workspaceRegistry = ctx.get('workspaceRegistry');
            const sessionId = params.id;
            if (workspaceRegistry && typeof workspaceRegistry.archiveSession === 'function') {
                try {
                    await workspaceRegistry.archiveSession(sessionId);
                }
                catch (e) {
                    // ignore if already archived or stray
                }
            }
            // 释放内存活跃的 agent
            const agentsService = ctx.get('agents');
            const agent = agentsService?.get ? agentsService.get(sessionId) : undefined;
            if (agent && typeof agent.dispose === 'function') {
                await agent.dispose();
            }
            // 清理会话级追加 systemPrompt（幂等、尽力而为；失败不影响删除语义）
            if (promptStore) {
                await promptStore.delete(sessionId).catch(() => undefined);
            }
            sendJson(res, 200, { ok: true, data: { deleted: true, sessionId } });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err.message });
        }
    });
    // 5.5 会话级原生 systemPrompt（appendSystemPrompt）：全文读回 + 动态更新/清空
    // 注入语义见 src/session-system-prompt.ts；更新/清空后下一次模型步 assemble 即生效，
    // 不需要重建会话，也不进入 user 消息历史。
    router.get('/sessions/:id/system-prompt', async (_req, res, params) => {
        try {
            if (!promptStore) {
                sendJson(res, 501, { ok: false, error: 'session system-prompt is not available on this node', code: 'NOT_SUPPORTED' });
                return;
            }
            const readback = await promptStore.readback(params.id);
            sendJson(res, 200, { ok: true, data: readback });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err?.message || String(err) });
        }
    });
    router.put('/sessions/:id/system-prompt', async (_req, res, params, _query, body) => {
        try {
            if (!promptStore) {
                sendJson(res, 501, { ok: false, error: 'session system-prompt is not available on this node', code: 'NOT_SUPPORTED' });
                return;
            }
            const parsed = resolveSessionSystemPromptInput(body ?? {}, promptStore.maxLength);
            if ('error' in parsed) {
                sendJson(res, 400, { ok: false, error: parsed.error, code: parsed.code });
                return;
            }
            // PUT 语义：systemPrompt 必填（'' = 清空追加段）；完全未提供则拒绝，避免误清空
            if (!parsed.provided) {
                sendJson(res, 400, { ok: false, error: 'systemPrompt is required (string; empty string clears the appended prompt)', code: 'SYSTEM_PROMPT_REQUIRED' });
                return;
            }
            const saved = await promptStore.set(params.id, parsed.text);
            if (!saved) {
                sendJson(res, 500, { ok: false, error: 'persist system prompt failed', code: 'PERSIST_FAILED' });
                return;
            }
            const status = await promptStore.status(params.id);
            sendJson(res, 200, {
                ok: true,
                data: {
                    ...status,
                    applied: true,
                    cleared: !parsed.text,
                },
            });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err?.message || String(err) });
        }
    });
    // 6. 获取会话历史记录 (分页)
    router.get('/sessions/:id/history', async (_req, res, params, query) => {
        try {
            const sessionId = params.id;
            const parsedMax = query.maxMessages ? parseInt(query.maxMessages, 10) : 50;
            const maxMessages = Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : 50;
            const parsedBefore = query.beforeSeq !== undefined ? parseInt(query.beforeSeq, 10) : undefined;
            const beforeSeq = Number.isFinite(parsedBefore) ? parsedBefore : undefined;
            // cold-safe 分页读取（DSH >=0.2.2-rc.1 无 inspect，必须走 events/page）
            const { events, pageHasMore } = await readSessionHistoryEvents(ctx, sessionId, maxMessages, beforeSeq);
            // 解析提取对话消息
            const allMessages = [];
            for (const ev of events) {
                if (ev.type === 'user/message') {
                    let text = '';
                    const content = ev.data?.content;
                    if (Array.isArray(content)) {
                        text = content
                            .filter((c) => c.type === 'text')
                            .map((c) => c.text)
                            .join('\n');
                    }
                    else if (typeof content === 'string') {
                        text = content;
                    }
                    allMessages.push({
                        seq: ev.seq,
                        type: ev.type,
                        role: 'user',
                        content: text,
                        time: ev.time,
                    });
                }
                else if (ev.type === 'assistant/message') {
                    let text = '';
                    const msg = ev.data?.message;
                    if (msg && Array.isArray(msg.content)) {
                        text = msg.content
                            .filter((c) => c.type === 'text')
                            .map((c) => c.text)
                            .join('\n');
                    }
                    else if (typeof ev.data?.text === 'string') {
                        text = ev.data.text;
                    }
                    allMessages.push({
                        seq: ev.seq,
                        type: ev.type,
                        role: 'assistant',
                        content: text,
                        reasoning: ev.data?.reasoning,
                        time: ev.time,
                    });
                }
            }
            const sliced = allMessages.slice(-maxMessages);
            // 分页入口的 hasMore 是宿主按完整日志判定的；完整快照回退时本地按页大小判断。
            const hasMore = pageHasMore !== undefined ? pageHasMore : allMessages.length > maxMessages;
            sendJson(res, 200, {
                ok: true,
                data: {
                    sessionId,
                    messages: sliced,
                    hasMore,
                    totalMessages: allMessages.length,
                    totalEvents: events.length,
                },
            });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err.message });
        }
    });
    // 6.5 会话实时统计（轮/步/LLM 与工具耗时/首 token/吞吐/缓存命中/token 账本）
    router.get('/sessions/:id/stats', async (_req, res, params) => {
        try {
            const sessionId = params.id;
            const events = await loadSessionEvents(ctx, sessionId);
            const stats = foldSessionStats(events);
            sendJson(res, 200, {
                ok: true,
                data: {
                    sessionId,
                    ...stats,
                    // 计费输入 = 未缓存输入 + 缓存读 + 缓存写（对齐 harness billedInputTokens）
                    billedInputTokens: stats.usage.inputTokens + stats.usage.cacheReadTokens + stats.usage.cacheWriteTokens,
                },
            });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err.message });
        }
    });
    // 6.6 会话任务清单（todo_write 投影）+ 运行时长（当前/最后一轮 turn 墙钟）
    // 供三方控制台在聊天窗口渲染「任务」面板：清单条目 + N 进行中 · M 待处理 + 运行时长。
    // 运行态以 live agent 状态为权威（事件流中断/进程重启后未闭合的 turn 不会误报运行中）。
    router.get('/sessions/:id/todos', async (_req, res, params) => {
        try {
            const sessionId = params.id;
            const events = await loadSessionEvents(ctx, sessionId);
            const now = Date.now();
            const result = foldSessionTodos(events, now);
            const liveRunning = liveRunningState(ctx, sessionId);
            const running = liveRunning === undefined ? result.running : liveRunning;
            let elapsedMs = 0;
            if (running && result.turnStartedAt !== null) {
                elapsedMs = Math.max(0, now - result.turnStartedAt);
            }
            else if (result.turnStartedAt !== null && result.turnEndedAt !== null) {
                elapsedMs = Math.max(0, result.turnEndedAt - result.turnStartedAt);
            }
            sendJson(res, 200, {
                ok: true,
                data: {
                    sessionId,
                    ...result,
                    running,
                    elapsedMs,
                    counts: {
                        completed: result.todos.filter((x) => x.status === 'completed').length,
                        inProgress: result.todos.filter((x) => x.status === 'in_progress').length,
                        pending: result.todos.filter((x) => x.status === 'pending').length,
                    },
                    serverTime: now,
                },
            });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err?.message || String(err) });
        }
    });
    // 6.5 会话作用域技能目录（对齐 harness skills/list：按会话 cwd 解析技能根，供输入框 "/" 候选）
    // 装载语义在宿主核心：用户消息中的空白符边界 /name 手势（tool-skill pre-step）会把
    // 技能正文注入模型上下文，本接口只负责给出可选清单与元数据。
    router.get('/sessions/:id/skills', async (_req, res, params, query) => {
        try {
            const sessionId = params.id;
            // 会话 cwd：cold-safe 快照 header 优先，live session header 兜底
            const snapshot = await readSessionSnapshot(ctx, sessionId);
            let cwd = snapshot.header?.cwd;
            if (!cwd) {
                const sessionsService = ctx.get('sessions');
                const liveSession = sessionsService?.get ? sessionsService.get(sessionId) : undefined;
                cwd = liveSession?.header?.cwd || liveSession?.cwd;
            }
            const resolved = resolveSkillRoot(query.root || 'user-dsh', cwd, config.customSkillDirs || [], config.dshHome, config.agentsHome, config.bundledSkillDir);
            if ('error' in resolved)
                return sendJson(res, 400, { ok: false, error: resolved.error, code: 'BAD_REQUEST' });
            const root = resolved.root;
            const skills = await discoverSkills(root.path);
            const kw = (query.search || '').trim().toLowerCase();
            const filtered = kw
                ? skills.filter((x) => x.name.toLowerCase().includes(kw) || x.description.toLowerCase().includes(kw))
                : skills;
            // userInvocable 缺省 true（skill-utils 已按 frontmatter 解析）；gesture 注入只认可用户调用的技能
            sendJson(res, 200, {
                ok: true,
                data: {
                    sessionId,
                    cwd: cwd || undefined,
                    root: { kind: root.kind, path: root.path },
                    count: filtered.length,
                    skills: filtered.map((x) => ({
                        name: x.name,
                        description: x.description,
                        whenToUse: x.whenToUse,
                        modelInvocable: x.modelInvocable,
                        userInvocable: x.userInvocable,
                    })),
                },
            });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err?.message || String(err) });
        }
    });
    // 6b. 运行权限（沙箱模式 + 审批策略）：走 harness 原生 permissionPresets 服务，
    //     与 `/permission <preset>` 命令同一写路径（session 事件 permission/preset + sandbox/mode + approval/policy），
    //     对远端执行会话真实生效，而不是靠提示词文字约定。
    router.get('/sessions/:id/permission', async (_req, res, params) => {
        try {
            const r = await readSessionPermission(ctx, params.id);
            if ('error' in r) {
                sendJson(res, r.status, { ok: false, error: r.error, code: r.code });
                return;
            }
            sendJson(res, 200, { ok: true, data: r });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err?.message || String(err) });
        }
    });
    router.put('/sessions/:id/permission', async (_req, res, params, _query, body) => {
        try {
            const preset = String(body?.preset || '').trim();
            if (!preset) {
                sendJson(res, 400, { ok: false, error: 'preset is required', code: 'BAD_REQUEST' });
                return;
            }
            const r = await applySessionPermission(ctx, params.id, preset);
            if ('error' in r) {
                sendJson(res, r.status, { ok: false, error: r.error, code: r.code });
                return;
            }
            sendJson(res, 200, { ok: true, data: r });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err?.message || String(err) });
        }
    });
    // 7. 取消当前轮次执行
    router.post('/sessions/:id/cancel', async (_req, res, params) => {
        try {
            const sessionController = ctx.get('sessionController');
            const sessionId = params.id;
            if (sessionController && typeof sessionController.cancel === 'function') {
                const cancelResult = sessionController.cancel({ sessionId });
                sendJson(res, 200, { ok: true, data: cancelResult });
                return;
            }
            const agentsService = ctx.get('agents');
            const agent = agentsService?.get ? agentsService.get(sessionId) : undefined;
            if (agent && typeof agent.cancel === 'function') {
                agent.cancel();
            }
            sendJson(res, 200, { ok: true, data: { cancelled: true, sessionId } });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err.message });
        }
    });
}
/** 常见别名 → harness preset 名（ask = 写工作区 + 需审批） */
const PRESET_ALIASES = {
    ask: 'workspace-write',
    'full-access': 'danger-full-access',
    full: 'danger-full-access',
};
async function resolvePermissionTarget(ctx, sessionId) {
    const presets = ctx.get('permissionPresets');
    if (!presets || typeof presets.apply !== 'function') {
        return { error: 'permissionPresets service unavailable on this DSH node', status: 501, code: 'NOT_SUPPORTED' };
    }
    const sessionController = ctx.get('sessionController');
    let agent;
    if (sessionController && typeof sessionController.resolveAgent === 'function') {
        const found = await sessionController.resolveAgent(sessionId);
        if (found && 'error' in found)
            return { error: String(found.error?.message || found.error), status: 404, code: 'SESSION_NOT_FOUND' };
        agent = found?.agent || found;
    }
    else {
        const agentsService = ctx.get('agents');
        agent = agentsService?.get ? agentsService.get(sessionId) : undefined;
    }
    if (!agent?.session)
        return { error: `session '${sessionId}' is not active`, status: 404, code: 'SESSION_NOT_FOUND' };
    return { agent, presets };
}
function permissionView(sessionId, agent, presets) {
    let sandbox;
    let approval;
    try {
        const st = presets.permissionState?.(agent.session);
        sandbox = st?.sandbox ?? undefined;
        approval = st?.approval ?? undefined;
    }
    catch { /* 视图字段尽力而为 */ }
    return {
        sessionId,
        preset: String(presets.current(agent.session)),
        sandbox,
        approval,
        available: Array.isArray(presets.names) ? [...presets.names] : [],
    };
}
export async function readSessionPermission(ctx, sessionId) {
    const t = await resolvePermissionTarget(ctx, sessionId);
    if ('error' in t)
        return t;
    return permissionView(sessionId, t.agent, t.presets);
}
/**
 * 切换会话运行权限：与 `/permission <preset>` 命令完全同一写路径——
 * presets.apply 记录 permission/preset 并按需写 sandbox/mode；审批策略经 approval.setPolicy
 * 切换（会向下一步注入一条「策略已变更」消息，与 GUI 切换行为一致）。
 */
export async function applySessionPermission(ctx, sessionId, rawPreset) {
    const t = await resolvePermissionTarget(ctx, sessionId);
    if ('error' in t)
        return t;
    const { agent, presets } = t;
    const name = PRESET_ALIASES[rawPreset] ?? rawPreset;
    const names = Array.isArray(presets.names) ? presets.names : [];
    if (names.length && !names.includes(name)) {
        return { error: `unknown preset "${rawPreset}" (available: ${names.join(', ')})`, status: 400, code: 'UNKNOWN_PRESET' };
    }
    const approvalService = ctx.get('approval');
    if (approvalService && typeof approvalService.setPolicy === 'function') {
        presets.apply(agent.session, name, (policy) => approvalService.setPolicy(agent, policy));
    }
    else {
        presets.set(agent.session, name);
    }
    return permissionView(sessionId, agent, presets);
}
//# sourceMappingURL=sessions.js.map