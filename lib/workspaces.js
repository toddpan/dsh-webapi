/**
 * dsh-web-service - Workspace Management API Handlers
 */
import { sendJson } from './router.js';
import { compareSessionsByActivityDesc } from './session-order.js';
/**
 * Resolve the display path of a workspace across DSH versions.
 *
 * DSH >= 0.4.0 (v0.4.0-alpha.1 "workspace-environment"): `Workspace.path` was
 * removed — a workspace owns a default environment whose first directory is its
 * main directory, read via `registry.environments.mainDirectory(id)`.
 * DSH <= 0.3.x: fall back to the legacy `ws.path` field.
 */
async function workspaceMainDirectory(ctx, ws) {
    try {
        const registry = ctx.get('workspaceRegistry');
        const envs = registry?.environments;
        if (envs && typeof envs.mainDirectory === 'function' && ws?.defaultEnvironmentId != null) {
            const dir = await envs.mainDirectory(ws.defaultEnvironmentId);
            if (dir != null)
                return String(dir);
        }
    }
    catch {
        // fall through to the legacy field
    }
    return ws?.path ?? '';
}
export function registerWorkspaceRoutes(ctx, router) {
    // 1. 查询所有工作区
    router.get('/workspaces', async (_req, res) => {
        try {
            const registry = ctx.get('workspaceRegistry');
            if (!registry) {
                sendJson(res, 503, { ok: false, error: 'Workspace registry is not available', code: 'SERVICE_UNAVAILABLE' });
                return;
            }
            const list = registry.list();
            const items = await Promise.all(list.map(async (ws) => ({
                id: String(ws.id),
                path: await workspaceMainDirectory(ctx, ws),
                title: ws.title,
                sessionIds: [...ws.sessionIds].map(String),
                createdAt: ws.createdAt,
                updatedAt: ws.updatedAt,
            })));
            sendJson(res, 200, { ok: true, data: items });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err.message });
        }
    });
    // 2. 查询单个工作区
    router.get('/workspaces/:id', async (_req, res, params) => {
        try {
            const registry = ctx.get('workspaceRegistry');
            if (!registry) {
                sendJson(res, 503, { ok: false, error: 'Workspace registry is not available', code: 'SERVICE_UNAVAILABLE' });
                return;
            }
            const ws = registry.get(params.id);
            if (!ws) {
                sendJson(res, 404, { ok: false, error: `Workspace '${params.id}' not found`, code: 'NOT_FOUND' });
                return;
            }
            const item = {
                id: String(ws.id),
                path: await workspaceMainDirectory(ctx, ws),
                title: ws.title,
                sessionIds: [...ws.sessionIds].map(String),
                createdAt: ws.createdAt,
                updatedAt: ws.updatedAt,
            };
            sendJson(res, 200, { ok: true, data: item });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err.message });
        }
    });
    // 3. 创建工作区 (添加)
    router.post('/workspaces', async (_req, res, _params, _query, body) => {
        try {
            const registry = ctx.get('workspaceRegistry');
            if (!registry) {
                sendJson(res, 503, { ok: false, error: 'Workspace registry is not available', code: 'SERVICE_UNAVAILABLE' });
                return;
            }
            if (!body || !body.path) {
                sendJson(res, 400, { ok: false, error: "Missing required parameter 'path'", code: 'BAD_REQUEST' });
                return;
            }
            // 如果已存在则直接返回
            let ws = await registry.resolveByPath(body.path);
            let created = false;
            if (!ws) {
                ws = await registry.create(body.path);
                created = true;
            }
            if (body.title && body.title.trim() && body.title !== ws.title) {
                await ws.setTitle(body.title.trim());
            }
            const item = {
                id: String(ws.id),
                path: await workspaceMainDirectory(ctx, ws),
                title: ws.title,
                sessionIds: [...ws.sessionIds].map(String),
                createdAt: ws.createdAt,
                updatedAt: ws.updatedAt,
            };
            sendJson(res, created ? 201 : 200, { ok: true, data: item });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err.message });
        }
    });
    // 4. 修改工作区 (修改)
    router.put('/workspaces/:id', async (_req, res, params, _query, body) => {
        try {
            const registry = ctx.get('workspaceRegistry');
            if (!registry) {
                sendJson(res, 503, { ok: false, error: 'Workspace registry is not available', code: 'SERVICE_UNAVAILABLE' });
                return;
            }
            const ws = registry.get(params.id);
            if (!ws) {
                sendJson(res, 404, { ok: false, error: `Workspace '${params.id}' not found`, code: 'NOT_FOUND' });
                return;
            }
            if (!body || typeof body.title !== 'string' || !body.title.trim()) {
                sendJson(res, 400, { ok: false, error: "Missing or invalid parameter 'title'", code: 'BAD_REQUEST' });
                return;
            }
            const newTitle = body.title.trim();
            await ws.setTitle(newTitle);
            const item = {
                id: String(ws.id),
                path: await workspaceMainDirectory(ctx, ws),
                title: ws.title,
                sessionIds: [...ws.sessionIds].map(String),
                createdAt: ws.createdAt,
                updatedAt: ws.updatedAt,
            };
            sendJson(res, 200, { ok: true, data: item });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err.message });
        }
    });
    // 5. 删除工作区 (删除)
    router.delete('/workspaces/:id', async (_req, res, params) => {
        try {
            const registry = ctx.get('workspaceRegistry');
            if (!registry) {
                sendJson(res, 503, { ok: false, error: 'Workspace registry is not available', code: 'SERVICE_UNAVAILABLE' });
                return;
            }
            const ws = registry.get(params.id);
            if (!ws) {
                sendJson(res, 404, { ok: false, error: `Workspace '${params.id}' not found`, code: 'NOT_FOUND' });
                return;
            }
            const success = await registry.delete(ws.id);
            sendJson(res, 200, { ok: true, data: { deleted: success, id: params.id } });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err.message });
        }
    });
    // 6. 查询工作区下的所有会话
    router.get('/workspaces/:id/sessions', async (_req, res, params) => {
        try {
            const registry = ctx.get('workspaceRegistry');
            if (!registry) {
                sendJson(res, 503, { ok: false, error: 'Workspace registry is not available', code: 'SERVICE_UNAVAILABLE' });
                return;
            }
            const ws = registry.get(params.id);
            if (!ws) {
                sendJson(res, 404, { ok: false, error: `Workspace '${params.id}' not found`, code: 'NOT_FOUND' });
                return;
            }
            const sessionController = ctx.get('sessionController');
            let summaries = [];
            if (sessionController && typeof sessionController.list === 'function') {
                const listVal = await sessionController.list({}, new AbortController().signal);
                summaries = listVal?.items || [];
            }
            const sessionIds = new Set([...ws.sessionIds].map(String));
            // 会话摘要主键是 sessionId（不同核心版本也可能给 id），两者取其一。
            // 过滤后按最近活动降序，保证新建/刚活跃的会话排在工作区列表最前。
            const matched = summaries
                .filter((s) => sessionIds.has(String(s.sessionId || s.id)))
                .sort(compareSessionsByActivityDesc);
            sendJson(res, 200, {
                ok: true,
                data: {
                    workspaceId: String(ws.id),
                    workspaceTitle: ws.title,
                    sessions: matched.map((s) => ({
                        id: String(s.sessionId || s.id),
                        title: s.title,
                        createdAt: s.createdAt,
                        updatedAt: s.updatedAt,
                        lastActivityAt: s.lastActivityAt,
                    })),
                },
            });
        }
        catch (err) {
            sendJson(res, 500, { ok: false, error: err.message });
        }
    });
}
//# sourceMappingURL=workspaces.js.map