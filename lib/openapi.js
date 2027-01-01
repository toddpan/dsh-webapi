/**
 * dsh-web-service - OpenAPI Spec & Built-in Interactive Web Docs
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pluginVersion } from './version.js';
import { HARNESS_TOKENS_CSS, HARNESS_PRIMITIVES_CSS, HARNESS_THEME_SYNC_JS, EMBED_NAV_JS } from './page-theme.js';
/**
 * vendor/swagger-ui 下随包分发的 Swagger UI 资产。
 * 相对 lib/openapi.js 解析，因此打包/安装后无需额外构建步骤。
 */
const SWAGGER_ASSET_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'swagger-ui');
const swaggerAssetCache = new Map();
function sendSwaggerAsset(res, file, contentType) {
    try {
        let body = swaggerAssetCache.get(file);
        if (!body) {
            body = readFileSync(join(SWAGGER_ASSET_DIR, file));
            swaggerAssetCache.set(file, body);
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.end(body);
    }
    catch {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(`asset not found: ${file}`);
    }
}
export function registerOpenApiRoutes(router, config) {
    const prefix = config.pathPrefix || '/api/v1';
    // 1. OpenAPI 3.0.0 JSON 规范
    router.get('/openapi.json', (_req, res) => {
        const spec = generateOpenApiSpec(prefix);
        const jsonStr = JSON.stringify(spec, null, 2);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.end(jsonStr);
    }, { auth: 'public' });
    // 2. 内置交互式 API 文档页面 (GET /docs)
    router.get('/docs', (_req, res) => {
        const html = generateDocsHtml(prefix, config.apiKey ? true : false);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(html);
    }, { auth: 'public' });
    // 3. 在线接口文档（GET /docs/reference）：Swagger UI 渲染完整 OpenAPI，打开链接即可预览
    router.get('/docs/reference', (_req, res) => {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(generateReferenceHtml(prefix));
    }, { auth: 'public' });
    // 4. Swagger UI 静态资产（自托管，不依赖 CDN）：/docs/assets/swagger-ui.{css,js}
    router.get('/docs/assets/swagger-ui.css', (_req, res) => {
        sendSwaggerAsset(res, 'swagger-ui.css', 'text/css; charset=utf-8');
    }, { auth: 'public' });
    router.get('/docs/assets/swagger-ui-bundle.js', (_req, res) => {
        sendSwaggerAsset(res, 'swagger-ui-bundle.js', 'text/javascript; charset=utf-8');
    }, { auth: 'public' });
}
export function generateOpenApiSpec(prefix) {
    return {
        openapi: '3.0.0',
        info: {
            title: 'DeepSeek Harness (DSH) Web Service API',
            version: pluginVersion,
            description: '提供给第三方系统调用的 DSH 全功能 Web Service API，支持工作区、会话生命周期、模型配置管理、SSE流式响应及OpenAI协议兼容。',
        },
        servers: [
            {
                url: prefix,
                description: 'DSH Web Service Endpoint',
            },
        ],
        // 根级鉴权声明：Swagger UI 等调试工具据此渲染 Authorize 弹窗，鉴权后可对全部数据面接口在线试调；
        // 管理面接口各自声明的 AdminTokenAuth 会覆盖此默认值。
        security: [{ BearerAuth: [] }, { ApiKeyAuth: [] }],
        components: {
            securitySchemes: {
                BearerAuth: {
                    type: 'http',
                    scheme: 'bearer',
                    bearerFormat: 'JWT / API-Key',
                },
                ApiKeyAuth: {
                    type: 'apiKey',
                    in: 'header',
                    name: 'X-API-Key',
                },
                AdminTokenAuth: {
                    type: 'apiKey',
                    in: 'header',
                    name: 'X-Admin-Token',
                    description: '管理面令牌（也接受 Authorization: Bearer <admin-token>），适用于 API Key 管理和 model-config；与数据面 API Key 是两套凭证。',
                },
            },
        },
        paths: {
            '/workspaces': {
                get: {
                    summary: '查询工作区列表',
                    tags: ['Workspaces'],
                    responses: {
                        200: { description: '工作区列表' },
                    },
                },
                post: {
                    summary: '添加工作区',
                    tags: ['Workspaces'],
                    requestBody: {
                        required: true,
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    required: ['path'],
                                    properties: {
                                        path: { type: 'string', description: '本地目录路径' },
                                        title: { type: 'string', description: '工作区自定义标题' },
                                    },
                                },
                            },
                        },
                    },
                    responses: { 201: { description: '工作区创建成功' } },
                },
            },
            '/workspaces/{id}': {
                get: {
                    summary: '查询指定工作区详情',
                    tags: ['Workspaces'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    responses: { 200: { description: '工作区详情' }, 404: { description: '工作区不存在' } },
                },
                put: {
                    summary: '修改工作区',
                    tags: ['Workspaces'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    requestBody: {
                        required: true,
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    required: ['title'],
                                    properties: {
                                        title: { type: 'string', description: '新工作区标题' },
                                    },
                                },
                            },
                        },
                    },
                    responses: { 200: { description: '更新成功' } },
                },
                delete: {
                    summary: '删除工作区',
                    tags: ['Workspaces'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    responses: { 200: { description: '删除成功' } },
                },
            },
            '/sessions': {
                get: {
                    summary: '查询会话列表',
                    tags: ['Sessions'],
                    parameters: [
                        { name: 'search', in: 'query', schema: { type: 'string' }, description: '关键词搜索' },
                        { name: 'workspaceId', in: 'query', schema: { type: 'string' }, description: '按工作区过滤' },
                    ],
                    responses: { 200: { description: '会话列表' } },
                },
                post: {
                    summary: '添加会话',
                    tags: ['Sessions'],
                    requestBody: {
                        required: false,
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    properties: {
                                        workspaceId: { type: 'string', description: '关联的工作区ID' },
                                        title: { type: 'string', description: '会话标题' },
                                        provider: { type: 'string', description: '指定模型提供方' },
                                        model: { type: 'string', description: '指定模型ID' },
                                        reasoningEffort: { type: 'string', description: '推理强度（模型目录 reasoning.efforts 中的 id）' },
                                        agentPreset: { type: 'string', description: '模式预设（GET /presets 中的 id，默认 cordis）' },
                                        teamMode: { type: 'boolean', description: '智能体团队协作（DSH ≥0.2.2-rc.2）：建会话后对根会话追加 team/mode 事件；旧引擎返回 data.teamMode.supported=false 并忽略' },
                                        systemPrompt: { type: 'string', description: '会话级追加系统提示词（appendSystemPrompt 语义）：原生注入 LLM system prompt（追加在预设系统提示词之后），不进入 user 消息历史；空串视为不设置；appendSystemPrompt 为等价别名，两者同时提供且值不同返回 400' },
                                        appendSystemPrompt: { type: 'string', description: 'systemPrompt 的等价别名' },
                                    },
                                },
                            },
                        },
                    },
                    responses: {
                        201: { description: '会话创建成功；data.systemPrompt = { supported, applied, hasSystemPrompt, systemPromptLength, reason? }，data.systemPromptApplied = 本次请求的提示词是否原生生效（旧版节点 supported=false 供调用方降级）' },
                        400: { description: 'systemPrompt 非法（非字符串 / 超长 / 两字段冲突）' },
                    },
                },
            },
            '/sessions/{id}': {
                get: {
                    summary: '查询单个会话',
                    tags: ['Sessions'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    responses: { 200: { description: '会话详情；data.systemPrompt = { supported, hasSystemPrompt, systemPromptLength, updatedAt? }（只回元数据不回全文）' } },
                },
                put: {
                    summary: '修改会话 (标题/模型)',
                    tags: ['Sessions'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    requestBody: {
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    properties: {
                                        title: { type: 'string', description: '新标题' },
                                        provider: { type: 'string', description: '模型提供方（与 model 成对；单独调推理强度时可省略）' },
                                        model: { type: 'string', description: '模型名称（与 provider 成对）' },
                                        reasoningEffort: { type: 'string', description: '推理强度：可与 provider/model 同传，也可单独传（与会话当前模型合并）' },
                                        agentPreset: { type: 'string', description: '模式预设：宿主支持运行时应用则立即生效，否则仅记录并返回 data.preset.applied=false（上层持久化兜底）' },
                                        teamMode: { type: 'boolean', description: '智能体团队协作：运行时切换根会话 team/mode（DSH ≥0.2.2-rc.2）；旧引擎返回 data.teamMode.supported=false' },
                                    },
                                },
                            },
                        },
                    },
                    responses: { 200: { description: '更新成功' } },
                },
                delete: {
                    summary: '删除/归档会话',
                    tags: ['Sessions'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    responses: { 200: { description: '删除/归档成功' } },
                },
            },
            '/sessions/{id}/permission': {
                get: {
                    summary: '查询会话运行权限 (sandbox + approval preset)',
                    tags: ['Sessions'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    responses: { 200: { description: '{ preset, sandbox, approval, available[] }' }, 501: { description: '节点未装载 permissionPresets' } },
                },
                put: {
                    summary: '切换会话运行权限（等价 /permission 命令，原生生效）',
                    tags: ['Sessions'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    requestBody: {
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    required: ['preset'],
                                    properties: { preset: { type: 'string', description: 'danger-full-access / workspace-write（ask 为 workspace-write 别名）' } },
                                },
                            },
                        },
                    },
                    responses: { 200: { description: '切换后的权限视图' }, 400: { description: '未知 preset' } },
                },
            },
            '/sessions/{id}/system-prompt': {
                get: {
                    summary: '读回会话级追加系统提示词（含全文）',
                    tags: ['Sessions'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    responses: { 200: { description: '{ supported, hasSystemPrompt, systemPromptLength, updatedAt?, systemPrompt }（systemPrompt 为全文，未设置为 null）' }, 501: { description: '节点未启用会话级 systemPrompt' } },
                },
                put: {
                    summary: '更新/清空会话级追加系统提示词（下一次模型步生效，无需重建会话）',
                    tags: ['Sessions'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    requestBody: {
                        required: true,
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    required: ['systemPrompt'],
                                    properties: {
                                        systemPrompt: { type: 'string', description: '新的追加段全文；空串表示清空；接受 appendSystemPrompt 等价别名' },
                                    },
                                },
                            },
                        },
                    },
                    responses: {
                        200: { description: '{ supported, applied, cleared, hasSystemPrompt, systemPromptLength, updatedAt? }' },
                        400: { description: 'systemPrompt 缺失 / 非字符串 / 超长 / 两字段冲突' },
                        501: { description: '节点未启用会话级 systemPrompt' },
                    },
                },
            },
            '/sessions/{id}/goal': {
                get: {
                    summary: '读取会话当前长期目标 (等价 /goal 查看)',
                    tags: ['Sessions'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    responses: { 200: { description: '{ goal: GoalView | null }；含 id/revision/objective/phase/maxGoalRounds/roundsStarted' }, 409: { description: 'SESSION_NOT_LIVE：会话未在本进程加载' } },
                },
                post: {
                    summary: '创建并武装长期目标 (等价 /goal 设置)',
                    tags: ['Sessions'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    requestBody: {
                        required: true,
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    required: ['objective'],
                                    properties: {
                                        objective: { type: 'string', description: '完成目标描述' },
                                        maxGoalRounds: { type: 'integer', description: '自动续跑轮数上限（正整数，缺省用宿主默认）' },
                                    },
                                },
                            },
                        },
                    },
                    responses: { 201: { description: '{ goal: GoalView }' }, 400: { description: '参数缺失' }, 409: { description: '已有未完成目标或状态冲突' } },
                },
                put: {
                    summary: '目标生命周期操作',
                    tags: ['Sessions'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    requestBody: {
                        required: true,
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    required: ['action'],
                                    properties: {
                                        action: { type: 'string', description: 'edit | pause | resume | complete | blocked | clear | disarm' },
                                        objective: { type: 'string' },
                                        maxGoalRounds: { type: 'integer' },
                                        blockedReason: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' } } },
                                        ref: { type: 'object', description: '缺省取当前目标；显式传 { id, revision } 做 CAS', properties: { id: { type: 'string' }, revision: { type: 'integer' } } },
                                    },
                                },
                            },
                        },
                    },
                    responses: { 200: { description: '{ goal } 或 clear 后 { goal: null, cleared }' }, 404: { description: 'GOAL_NOT_FOUND' }, 409: { description: '状态冲突 / SESSION_NOT_LIVE' } },
                },
            },
            '/sessions/{id}/plan': {
                get: {
                    summary: '查询计划模式状态',
                    tags: ['Sessions'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    responses: { 200: { description: '{ active, pending }' }, 409: { description: 'SESSION_NOT_LIVE' } },
                },
                put: {
                    summary: '进入/退出计划模式 (等价 /plan 命令)',
                    tags: ['Sessions'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    requestBody: {
                        required: true,
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    required: ['active'],
                                    properties: { active: { type: 'boolean' } },
                                },
                            },
                        },
                    },
                    responses: { 200: { description: '{ active, pending, transition: committed|queued|cancelled|noop }；queued 表示在下个步边界生效' }, 409: { description: 'SESSION_NOT_LIVE' } },
                },
            },
            '/sessions/{id}/compact': {
                post: {
                    summary: '手动压缩会话历史 (等价 /compact 命令)',
                    description: '要求会话空闲（无进行中的回合）。成功后历史被替换为摘要节点，上下文占用显著下降。',
                    tags: ['Sessions'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    responses: {
                        200: { description: '{ compacted: true, result } 或 { compacted: false }（无可压缩历史）' },
                        409: { description: 'COMPACTION_BUSY（压缩中或回合未结束）/ COMPACTION_CHANGED / COMPACTION_SUMMARY / COMPACTION_COMMIT / COMPACTION_PERSISTENCE / SESSION_NOT_LIVE' },
                        501: { description: '节点未装载 compaction 服务' },
                    },
                },
            },
            '/sessions/{id}/history': {
                get: {
                    summary: '查询会话历史消息 (分页)',
                    tags: ['Sessions'],
                    parameters: [
                        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
                        { name: 'maxMessages', in: 'query', schema: { type: 'integer', default: 50 } },
                        { name: 'beforeSeq', in: 'query', schema: { type: 'integer' } },
                    ],
                    responses: { 200: { description: '历史消息分页列表' } },
                },
            },
            '/sessions/{id}/prompt-stream': {
                post: {
                    summary: '会话流式对话 (SSE)',
                    description: '发送提示词并通过 Server-Sent Events (SSE) 接收实时的思考链、文本增量和工具调用。',
                    tags: ['Streaming'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    requestBody: {
                        required: true,
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    required: ['prompt'],
                                    properties: {
                                        prompt: { type: 'string', description: '发送的提示词内容' },
                                        mode: { type: 'string', enum: ['normal', 'steer'], default: 'normal' },
                                    },
                                },
                            },
                        },
                    },
                    responses: {
                        200: {
                            description: 'SSE 事件流 (event: delta, reasoning, tool_call, done)',
                            content: { 'text/event-stream': {} },
                        },
                    },
                },
            },
            '/sessions/{id}/events': {
                get: {
                    summary: '会话全局事件订阅 (SSE)',
                    tags: ['Streaming'],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    responses: { 200: { description: 'SSE 会话事件流' } },
                },
            },
            '/sessions/{id}/files': {
                get: {
                    summary: '列出会话工作区目录',
                    description: '列出该会话 cwd（或 ?path= 指定的相对子目录）下的条目，目录在前、按名称排序；?path= 逐层浏览。',
                    tags: ['Sessions'],
                    parameters: [
                        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
                        { name: 'path', in: 'query', required: false, schema: { type: 'string' }, description: '相对会话工作区的子目录，默认根目录' },
                    ],
                    responses: {
                        200: {
                            description: '目录条目列表（name/type/size/mtime/path）',
                            content: { 'application/json': {} },
                        },
                        400: { description: '路径越界或指向文件' },
                        404: { description: '会话不存在或目录不存在' },
                    },
                },
                post: {
                    summary: '上传文件到会话工作区',
                    description: '支持 multipart/form-data（多文件字段）或原始字节流（文件名取 ?filename= 或 X-Filename 头）。文件写入该会话的 cwd，同名自动追加 -1/-2 后缀，永不覆盖；返回的 path 可直接告知会话 AI 用文件工具读取。',
                    tags: ['Sessions'],
                    parameters: [
                        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
                        { name: 'filename', in: 'query', required: false, schema: { type: 'string' }, description: '原始字节流上传时的文件名' },
                    ],
                    requestBody: {
                        required: true,
                        content: {
                            'multipart/form-data': {
                                schema: {
                                    type: 'object',
                                    properties: {
                                        files: { type: 'array', items: { type: 'string', format: 'binary' }, description: '一个或多个文件字段（字段名任意，带 filename 即保存）' },
                                    },
                                },
                            },
                            'application/octet-stream': {
                                schema: { type: 'string', format: 'binary', description: '原始字节流，配合 ?filename= 使用' },
                            },
                        },
                    },
                    responses: {
                        200: {
                            description: '保存结果（含落盘绝对路径）',
                            content: {
                                'application/json': {
                                    schema: {
                                        type: 'object',
                                        properties: {
                                            ok: { type: 'boolean' },
                                            data: {
                                                type: 'object',
                                                properties: {
                                                    sessionId: { type: 'string' },
                                                    cwd: { type: 'string' },
                                                    count: { type: 'integer' },
                                                    totalBytes: { type: 'integer' },
                                                    files: {
                                                        type: 'array',
                                                        items: {
                                                            type: 'object',
                                                            properties: {
                                                                name: { type: 'string' },
                                                                path: { type: 'string' },
                                                                size: { type: 'integer' },
                                                                mimeType: { type: 'string' },
                                                            },
                                                        },
                                                    },
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                        400: { description: '请求体为空或 multipart 中无文件字段' },
                        404: { description: '会话不存在或无工作目录' },
                        413: { description: '超过 maxUploadBytes 上限' },
                    },
                },
            },
            '/sessions/{id}/files/download': {
                get: {
                    summary: '下载会话工作区文件',
                    description: '按相对路径下载 cwd 内的文件；?inline=1 时以 Content-Disposition: inline 返回（配合正确 MIME 可浏览器内预览）。禁止越出会话工作区。',
                    tags: ['Sessions'],
                    parameters: [
                        { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
                        { name: 'path', in: 'query', required: true, schema: { type: 'string' }, description: '相对会话工作区的文件路径' },
                        { name: 'inline', in: 'query', required: false, schema: { type: 'string', enum: ['0', '1'] }, description: '1 = 内联预览（不触发下载）' },
                    ],
                    responses: {
                        200: { description: '文件字节流', content: { '*/*': { schema: { type: 'string', format: 'binary' } } } },
                        400: { description: '缺少 path / 路径越界 / 指向目录' },
                        404: { description: '会话或文件不存在' },
                    },
                },
            },
            '/model-config/inspect': {
                get: {
                    summary: '管理员只读模型配置 inspect（P0）',
                    tags: ['Model Configuration (Admin)'],
                    description: '必须显式 admin token（X-Admin-Token 或 Bearer），普通节点 API Key 不可用。默认仅回环访问，浏览器需同源；adminRemoteAccess 只放开远端地址，不放开 Origin 校验。只返回安全 allowlist，非 raw settings/schema/headers/credentials。P0 无写能力、无 revision/CAS fence，instanceId 仅当前进程/模块 incarnation，非稳定机器身份；activation=future-sessions。',
                    security: [{ AdminTokenAuth: [] }],
                    parameters: [{ name: 'runtime', in: 'query', required: false,
                            schema: { type: 'string', enum: ['dsh'], default: 'dsh' },
                            description: '其他 runtime 返回 501 NOT_SUPPORTED' }],
                    responses: {
                        200: { description: '管理员只读视图；Cache-Control: no-store', content: { 'application/json': { schema: {
                                        type: 'object', required: ['ok', 'data', 'timestamp'], additionalProperties: false,
                                        properties: {
                                            ok: { type: 'boolean', enum: [true] }, timestamp: { type: 'number' },
                                            data: {
                                                type: 'object', additionalProperties: false,
                                                required: ['version', 'runtime', 'instanceId', 'supported', 'source', 'capabilities', 'models', 'activation'],
                                                properties: {
                                                    version: { type: 'integer', enum: [1] }, runtime: { type: 'string', enum: ['dsh'] },
                                                    instanceId: { type: 'string', format: 'uuid', description: '模块/进程运行代次；重载或重启变化' },
                                                    supported: { type: 'boolean', enum: [true] }, source: { type: 'string', enum: ['node-manager'] },
                                                    capabilities: {
                                                        type: 'object', additionalProperties: false,
                                                        required: ['inspect', 'preview', 'apply', 'rollback', 'providers', 'secrets', 'routing', 'conditionalWrite'],
                                                        properties: {
                                                            inspect: { type: 'boolean', enum: [true] }, preview: { type: 'boolean', enum: [false] },
                                                            apply: { type: 'boolean', enum: [false] }, rollback: { type: 'boolean', enum: [false] },
                                                            providers: { type: 'boolean', enum: [false] }, secrets: { type: 'boolean', enum: [false] },
                                                            routing: { type: 'boolean', enum: [false] }, conditionalWrite: { type: 'string', enum: ['none'] },
                                                        },
                                                    },
                                                    nodeDefault: { type: 'object', additionalProperties: false, required: ['provider', 'model'], properties: {
                                                            provider: { type: 'string' }, model: { type: 'string' }, reasoningEffort: { type: 'string' },
                                                        } },
                                                    models: { type: 'array', items: {
                                                            type: 'object', additionalProperties: false, required: ['provider', 'id', 'name', 'isDefault'], properties: {
                                                                provider: { type: 'string' }, id: { type: 'string' }, name: { type: 'string' },
                                                                isDefault: { type: 'boolean' }, routeOnly: { type: 'boolean', enum: [true], description: 'provider 路由占位，非已验证模型 ID/Codex 路由能力' },
                                                            },
                                                        } },
                                                    activation: { type: 'string', enum: ['future-sessions'] },
                                                },
                                            },
                                        },
                                    } } } },
                        401: { description: 'ADMIN_UNAUTHORIZED：缺失或错误管理令牌；数据面鉴权关闭也不豁免' },
                        403: { description: 'FORBIDDEN_ORIGIN / FORBIDDEN_REMOTE' },
                        429: { description: 'RATE_LIMITED：复用管理面失败限流' },
                        501: { description: 'NOT_SUPPORTED：其他 runtime、缺失宿主方法或不兼容结构' },
                        503: { description: 'MODEL_CATALOG_UNAVAILABLE：宿主目录有失败；MODEL_CONFIG_UNAVAILABLE：读取/存储异常。均为固定脱敏消息，不转发错误正文' },
                    },
                },
            },
            '/model-config/native/inspect': {
                get: {
                    summary: '原生 settings 只读视图（observed-namespace，管理员）',
                    tags: ['Model Configuration (Admin)'],
                    description: '必须显式 admin token。target=default | provider&provider=<id>；仅观察到的命名空间（agent-default-model / llm-pi-ai providers/<id>）。返回 expectedRevision（instanceId+namespace+revision+fingerprint）作为后续 preview/apply 的 CAS fence；conditionalWrite=observed-namespace，非持久外部写入者 CAS。',
                    security: [{ AdminTokenAuth: [] }],
                    parameters: [
                        { name: 'runtime', in: 'query', required: false, schema: { type: 'string', enum: ['dsh'], default: 'dsh' } },
                        { name: 'target', in: 'query', required: true, schema: { type: 'string', enum: ['default', 'provider'] } },
                        { name: 'provider', in: 'query', required: false, schema: { type: 'string' } },
                    ],
                    responses: {
                        200: { description: 'values 仅 allowlist 字段（default: provider/model/reasoningEffort；provider: displayName/baseURL/api/timeoutMs），不含 credentials；Cache-Control: no-store' },
                        400: { description: 'BAD_REQUEST' },
                        401: { description: 'ADMIN_UNAUTHORIZED' },
                        409: { description: 'REVISION_CONFLICT' },
                        501: { description: 'NOT_SUPPORTED：宿主无 settingsController/llm seams 或非观察形状' },
                        503: { description: 'NATIVE_CONFIG_UNAVAILABLE' },
                    },
                },
            },
            '/model-config/preview': {
                post: {
                    summary: '原生 settings 变更预览（管理员）',
                    tags: ['Model Configuration (Admin)'],
                    description: '携带 expectedRevision 做 CAS 预检；patch 仅允许该 target 的 allowlist 字段（null=unset 回退继承）。requestId 幂等重放；default 目标经宿主目录完整校验（模型/推理档位必须真实存在）。只生成 plan，不写入。',
                    security: [{ AdminTokenAuth: [] }],
                    responses: {
                        200: { description: 'previewId、expectedRevision、before/after（仅 allowlist 字段）' },
                        400: { description: 'BAD_REQUEST：字段白名单/类型/目录校验失败' },
                        401: { description: 'ADMIN_UNAUTHORIZED' },
                        409: { description: 'REVISION_CONFLICT / IDEMPOTENCY_CONFLICT' },
                        503: { description: 'MODEL_CATALOG_UNAVAILABLE / CAPACITY_EXCEEDED / NATIVE_CONFIG_UNAVAILABLE' },
                    },
                },
            },
            '/model-config/apply': {
                post: {
                    summary: '应用已预览的原生 settings 变更（管理员）',
                    tags: ['Model Configuration (Admin)'],
                    description: '队列化条件写：写入前以 expectedRevision 重新校验 fence，经宿主 mutate(ns, ops, revision) 条件提交，成功后读回验证（verified）才回 200。operationId 幂等重放回执；同一 previewId 只能消费一次。persisted 与 verified 分离；activation 为宿主语义（通常 future-sessions）。',
                    security: [{ AdminTokenAuth: [] }],
                    responses: {
                        200: { description: 'operationId、persisted、verified、rollbackAvailable、revision' },
                        400: { description: 'BAD_REQUEST' },
                        401: { description: 'ADMIN_UNAUTHORIZED' },
                        409: { description: 'REVISION_CONFLICT / PREVIEW_EXPIRED / PLAN_CONSUMED / IDEMPOTENCY_CONFLICT' },
                        503: { description: 'NATIVE_WRITE_UNCONFIRMED / NATIVE_READBACK_UNVERIFIED / CAPACITY_EXCEEDED' },
                    },
                },
            },
            '/model-config/rollback': {
                post: {
                    summary: '回滚已应用的原生 settings 变更（管理员）',
                    tags: ['Model Configuration (Admin)'],
                    description: 'expectedRevision 必须是当前实际 revision（操作后可能有其他写入者）；只还原 preview 触碰过的字段，之前为继承的字段用 unset 恢复，绝不整段重写命名空间。operationId 幂等；同一操作只能回滚一次。',
                    security: [{ AdminTokenAuth: [] }],
                    responses: {
                        200: { description: 'operationId、persisted、verified、revision（回滚后的 fence）' },
                        400: { description: 'BAD_REQUEST' },
                        401: { description: 'ADMIN_UNAUTHORIZED' },
                        409: { description: 'REVISION_CONFLICT / ROLLBACK_UNAVAILABLE / IDEMPOTENCY_CONFLICT' },
                        503: { description: 'NATIVE_WRITE_UNCONFIRMED / NATIVE_READBACK_UNVERIFIED / CAPACITY_EXCEEDED' },
                    },
                },
            },
            '/model-node': {
                description: '模型节点代理桥：仅四条固定管理操作，需独立 Admin Token。凭据只读本机私有 bridge.json，请求不能携带 URL/端口/路径/方法；未安装节点代理时返回 503 MODEL_NODE_NOT_INSTALLED。写入为节点配置级（configuration-only），不声称推理已激活。',
            },
            '/model-config/node/inspect': {
                get: {
                    summary: '查看节点代理配置（管理员）',
                    tags: ['Model Configuration (Admin)'],
                    security: [{ AdminTokenAuth: [] }],
                    responses: {
                        200: { description: '节点状态、上游（令牌仅显示是否配置）、路由与能力；Cache-Control: no-store' },
                        401: { description: 'ADMIN_UNAUTHORIZED' },
                        403: { description: 'FORBIDDEN_ORIGIN / FORBIDDEN_REMOTE' },
                        502: { description: 'MODEL_NODE_UNREACHABLE / MODEL_NODE_PROTOCOL_ERROR / MODEL_NODE_REDIRECT / REVISION_CONFLICT' },
                        503: { description: 'MODEL_NODE_NOT_INSTALLED / MODEL_NODE_BRIDGE_UNSAFE / MODEL_NODE_UNAVAILABLE' },
                    },
                },
            },
            '/model-config/node/preview': {
                post: {
                    summary: '预览节点配置变更（管理员）',
                    tags: ['Model Configuration (Admin)'],
                    security: [{ AdminTokenAuth: [] }],
                    description: 'change 仅支持 provider.upsert / provider.delete / route.select / route.disable；路由仅允许原生 Responses 上游。先鉴权再读取有界请求体，解析错误不回显。',
                    responses: {
                        200: { description: 'planId、变更类型、before/after 安全投影' },
                        400: { description: 'BAD_REQUEST：字段白名单或类型不合法' },
                        401: { description: 'ADMIN_UNAUTHORIZED' },
                        409: { description: 'REVISION_CONFLICT / NODE_ID_MISMATCH：节点已变化或身份不符，需重新 inspect' },
                        502: { description: '节点不可达或协议错误' },
                        503: { description: '节点代理未安装或不安全' },
                    },
                },
            },
            '/model-config/node/apply': {
                post: {
                    summary: '应用预览过的节点配置（管理员）',
                    tags: ['Model Configuration (Admin)'],
                    security: [{ AdminTokenAuth: [] }],
                    description: '同一 planId 与 idempotencyKey 重放返回同一回执；返回 persisted/verified 分离，activation=configuration-only，不自动重启客户端。',
                    responses: {
                        200: { description: 'operationId、backupId、revision、effectiveScope=node-configuration' },
                        400: { description: 'BAD_REQUEST' },
                        401: { description: 'ADMIN_UNAUTHORIZED' },
                        409: { description: 'REVISION_CONFLICT / IDEMPOTENCY_CONFLICT / PLAN_EXPIRED' },
                        502: { description: '节点不可达或协议错误' },
                        503: { description: '节点代理未安装或不安全' },
                    },
                },
            },
            '/model-config/node/rollback': {
                post: {
                    summary: '预览回滚到指定操作前（管理员）',
                    tags: ['Model Configuration (Admin)'],
                    security: [{ AdminTokenAuth: [] }],
                    description: '只生成回滚预览；必须再调用 apply 才写入。节点在操作后若有后续变更，回滚预览返回 409。',
                    responses: {
                        200: { description: '回滚 planId 与 before/after' },
                        400: { description: 'BAD_REQUEST' },
                        401: { description: 'ADMIN_UNAUTHORIZED' },
                        409: { description: 'REVISION_CONFLICT / BACKUP_NOT_APPLIED' },
                        502: { description: '节点不可达或协议错误' },
                        503: { description: '节点代理未安装或不安全' },
                    },
                },
            },
            '/models': {
                get: {
                    summary: '查询可用模型列表',
                    tags: ['Models & Settings'],
                    responses: { 200: { description: '模型目录（含 teamModeSupported 能力位：宿主有 agentTeams 服务时为 true）' } },
                },
            },
            '/models/default': {
                get: {
                    summary: '获取全局默认模型配置',
                    tags: ['Models & Settings'],
                    responses: { 200: { description: '默认模型' } },
                },
                put: {
                    summary: '修改全局默认模型配置',
                    tags: ['Models & Settings'],
                    requestBody: {
                        required: true,
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    required: ['provider', 'model'],
                                    properties: {
                                        provider: { type: 'string' },
                                        model: { type: 'string' },
                                        reasoningEffort: { type: 'string' },
                                    },
                                },
                            },
                        },
                    },
                    responses: { 200: { description: '配置更新成功' } },
                },
            },
            '/chat/completions': {
                post: {
                    summary: 'OpenAI 兼容对话补全接口',
                    description: '支持任何标准 OpenAI 客户端库（支持 stream: true/false）。',
                    tags: ['OpenAI Compatibility'],
                    requestBody: {
                        required: true,
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    required: ['messages'],
                                    properties: {
                                        model: { type: 'string' },
                                        messages: {
                                            type: 'array',
                                            items: {
                                                type: 'object',
                                                properties: {
                                                    role: { type: 'string' },
                                                    content: { type: 'string' },
                                                },
                                            },
                                        },
                                        stream: { type: 'boolean', default: false },
                                    },
                                },
                            },
                        },
                    },
                    responses: { 200: { description: 'OpenAI 格式回复' } },
                },
            },
            '/plugins': {
                get: {
                    summary: '列出本节点已装 DSH 插件',
                    description: '数据源=profile package.json 依赖 + 兜底 node_modules 扫描；每条带 family:dsh 与 sourcePath（供控制台按家族匹配导入）。无鉴权外要求与数据面一致。',
                    tags: ['Plugins'],
                    responses: { 200: { description: '插件清单 {ok,data:{count,family,profile,plugins[]}}' } },
                },
            },
            '/skills': {
                get: {
                    summary: '查询技能列表（管理视图）',
                    description: '列出指定技能根目录下的全部技能（含 root/path/是否可模型/用户调用）。?root=user-dsh|user-agents|custom|project|bundled&cwd=&search=',
                    tags: ['Skills'],
                    parameters: [
                        { name: 'root', in: 'query', schema: { type: 'string', enum: ['user-dsh', 'user-agents', 'custom', 'project', 'bundled'] }, description: '技能根，默认 user-dsh' },
                        { name: 'cwd', in: 'query', schema: { type: 'string' }, description: 'root=project 时定位项目 .agents/.dsh/skills' },
                        { name: 'search', in: 'query', schema: { type: 'string' }, description: '按 name/description 模糊搜索' },
                    ],
                    responses: { 200: { description: '技能列表' } },
                },
                post: {
                    summary: '上传/创建技能',
                    description: 'multipart（file=技能压缩包 .zip/.tgz，字段 root、name）或 JSON（name/description/whenToUse/content）。压缩包兼容 <name>/SKILL.md 目录或单独包装目录。',
                    tags: ['Skills'],
                    parameters: [
                        { name: 'root', in: 'query', schema: { type: 'string' }, description: '技能根，默认 user-dsh' },
                        { name: 'cwd', in: 'query', schema: { type: 'string' } },
                    ],
                    requestBody: {
                        required: true,
                        content: {
                            'multipart/form-data': {
                                schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' }, root: { type: 'string' }, name: { type: 'string' } } },
                            },
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    required: ['name', 'description'],
                                    properties: {
                                        name: { type: 'string' },
                                        description: { type: 'string' },
                                        whenToUse: { type: 'string' },
                                        content: { type: 'string' },
                                        root: { type: 'string' },
                                    },
                                },
                            },
                        },
                    },
                    responses: { 200: { description: '技能落盘成功' }, 400: { description: '参数/解压失败' }, 413: { description: '超上传上限' } },
                },
            },
            '/skills/{name}': {
                get: {
                    summary: '查询单技能详情（含全文）',
                    tags: ['Skills'],
                    parameters: [
                        { name: 'name', in: 'path', required: true, schema: { type: 'string' } },
                        { name: 'root', in: 'query', schema: { type: 'string' } },
                    ],
                    responses: { 200: { description: '技能详情（content=正文，raw=全文）' } },
                },
                put: {
                    summary: '更新技能元数据/正文',
                    tags: ['Skills'],
                    parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
                    requestBody: {
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    properties: { description: { type: 'string' }, whenToUse: { type: 'string' }, content: { type: 'string' }, modelInvocable: { type: 'boolean' }, userInvocable: { type: 'boolean' } },
                                },
                            },
                        },
                    },
                    responses: { 200: { description: '更新成功' } },
                },
                delete: {
                    summary: '删除技能',
                    tags: ['Skills'],
                    parameters: [
                        { name: 'name', in: 'path', required: true, schema: { type: 'string' } },
                        { name: 'root', in: 'query', schema: { type: 'string' } },
                    ],
                    responses: { 200: { description: '删除成功' } },
                },
            },
            '/skills/{name}/body': {
                get: {
                    summary: '下载/预览 SKILL.md 全文',
                    tags: ['Skills'],
                    parameters: [
                        { name: 'name', in: 'path', required: true, schema: { type: 'string' } },
                        { name: 'root', in: 'query', schema: { type: 'string' } },
                    ],
                    responses: { 200: { description: 'text/markdown 全文' } },
                },
            },
            '/skills/{name}/archive': {
                get: {
                    summary: '下载整个技能目录归档 (.tgz)',
                    description: '含 SKILL.md 及 references/ 等资源，便于在不同 DSH 节点间迁移。',
                    tags: ['Skills'],
                    parameters: [
                        { name: 'name', in: 'path', required: true, schema: { type: 'string' } },
                        { name: 'root', in: 'query', schema: { type: 'string' } },
                    ],
                    responses: { 200: { description: 'application/gzip 归档' } },
                },
            },
            // ==================== API Key 管理（管理面，需 Admin Token） ====================
            '/api-keys': {
                get: {
                    summary: '列出 API Key（脱敏）',
                    description: '管理面接口：需携带 Admin Token（Authorization: Bearer / X-Admin-Token），默认仅允许回环地址访问。' +
                        '响应只含前缀与掩码，绝不返回明文或哈希。',
                    tags: ['API Keys'],
                    security: [{ AdminTokenAuth: [] }],
                    parameters: [
                        { name: 'includeRevoked', in: 'query', schema: { type: 'string', enum: ['true', 'false'] }, description: '是否包含已吊销记录，默认 true' },
                    ],
                    responses: {
                        200: { description: '脱敏 Key 列表' },
                        401: { description: '缺少或错误的管理令牌' },
                        403: { description: '跨源或非回环地址被拒绝' },
                    },
                },
                post: {
                    summary: '新建 API Key',
                    description: '返回的 plaintext 是完整密钥，**仅此一次**出现在响应中，之后不可再取回。',
                    tags: ['API Keys'],
                    security: [{ AdminTokenAuth: [] }],
                    requestBody: {
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    properties: {
                                        name: { type: 'string', maxLength: 64, description: '名称，仅用于识别' },
                                        note: { type: 'string', maxLength: 256, description: '备注' },
                                        expiresInDays: { type: 'number', description: '多少天后过期；不传 = 永不过期' },
                                        plaintext: {
                                            type: 'string',
                                            minLength: 16,
                                            maxLength: 256,
                                            pattern: '^[\\x21-\\x7e]+$',
                                            description: '自定义 Key 值（粘贴已有 Key）；不传则由服务端随机生成 256 位高熵 Key。' +
                                                '只允许可见 ASCII、长度 16-256。自定义值只保存哈希，且不展示任何明文片段；' +
                                                '若已有同值的**有效**记录会被拒绝（已吊销/已过期的值可重新登记）。',
                                        },
                                    },
                                },
                            },
                        },
                    },
                    responses: {
                        201: { description: '创建成功，含一次性明文 Key' },
                        400: { description: '参数非法，或该 Key 值已有一条有效记录' },
                        401: { description: '缺少或错误的管理令牌' },
                        503: { description: '存储写入失败，本次没有产生 Key' },
                    },
                },
            },
            '/api-keys/{id}': {
                patch: {
                    summary: '修改名称 / 备注 / 过期时间',
                    tags: ['API Keys'],
                    security: [{ AdminTokenAuth: [] }],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    requestBody: {
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    properties: {
                                        name: { type: 'string' },
                                        note: { type: 'string' },
                                        expiresAt: { type: 'number', nullable: true, description: 'epoch ms；传 null 清除过期时间' },
                                    },
                                },
                            },
                        },
                    },
                    responses: {
                        200: { description: '脱敏记录' },
                        404: { description: 'Key 不存在，或来自插件配置不支持修改' },
                    },
                },
                delete: {
                    summary: '删除记录（仅限已吊销的 Key）',
                    description: '从存储中永久移除一条**已吊销**的 managed Key 记录（清理审计残留）；' +
                        '有效 Key、已过期未吊销的 Key 与插件配置遗留记录不可删除。',
                    tags: ['API Keys'],
                    security: [{ AdminTokenAuth: [] }],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    responses: {
                        200: { description: '已删除' },
                        404: { description: 'Key 不存在，或不是「已吊销」状态不可删除' },
                        503: { description: '存储写入失败，记录仍保留' },
                    },
                },
            },
            '/api-keys/{id}/rotate': {
                post: {
                    summary: '轮换 Key（旧 Key 立即失效）',
                    description: '旧记录标记为 revoked/rotated；新 Key 明文仅返回一次。',
                    tags: ['API Keys'],
                    security: [{ AdminTokenAuth: [] }],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    responses: {
                        200: { description: '新 Key（含一次性明文）' },
                        404: { description: 'Key 不存在，或来自插件配置不支持轮换' },
                    },
                },
            },
            '/api-keys/{id}/revoke': {
                post: {
                    summary: '吊销 Key（幂等，不可恢复）',
                    tags: ['API Keys'],
                    security: [{ AdminTokenAuth: [] }],
                    parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                    responses: {
                        200: { description: '已吊销' },
                        404: { description: 'Key 不存在，或来自插件配置不支持吊销' },
                    },
                },
            },
            // ==================== 远端文件系统（绝对路径读写删） ====================
            '/fs/list': {
                get: {
                    summary: '列出远端目录（绝对路径）',
                    description: '列出绝对路径 target 下的条目，目录在前、按名称自然排序。缺省只返回目录（含可进入的符号链接目录）；' +
                        'all=1（或 all=true / files=1）同时返回文件。最多返回 2000 条，超出时 truncated=true。' +
                        'path 缺省为当前用户主目录。',
                    tags: ['Files'],
                    parameters: [
                        { name: 'path', in: 'query', required: false, schema: { type: 'string' }, description: '要浏览的绝对路径；缺省为用户主目录' },
                        { name: 'all', in: 'query', required: false, schema: { type: 'string', enum: ['0', '1'] }, description: '1 = 同时包含文件与子目录；缺省只返回目录' },
                        { name: 'files', in: 'query', required: false, schema: { type: 'string', enum: ['0', '1'] }, description: 'all 的等价旧别名，1 = 包含文件' },
                    ],
                    responses: {
                        200: {
                            description: '目录条目列表',
                            content: {
                                'application/json': {
                                    schema: {
                                        type: 'object',
                                        properties: {
                                            ok: { type: 'boolean' },
                                            data: {
                                                type: 'object',
                                                properties: {
                                                    path: { type: 'string', description: '实际浏览的绝对路径' },
                                                    home: { type: 'string', description: '用户主目录' },
                                                    parent: { type: 'string', nullable: true, description: '父目录路径；浏览根目录时为 null' },
                                                    truncated: { type: 'boolean', description: '条目数超过 maxEntries 被截断' },
                                                    maxEntries: { type: 'integer', description: '单次返回条目上限（2000）' },
                                                    entries: {
                                                        type: 'array',
                                                        items: {
                                                            type: 'object',
                                                            properties: {
                                                                name: { type: 'string' },
                                                                path: { type: 'string', description: '条目绝对路径' },
                                                                type: { type: 'string', enum: ['dir', 'file', 'link'] },
                                                                size: { type: 'integer', nullable: true, description: '文件字节数；目录为 null' },
                                                                mtime: { type: 'integer', nullable: true, description: '修改时间（epoch 毫秒）' },
                                                                hidden: { type: 'boolean', description: '名称以 . 开头' },
                                                            },
                                                        },
                                                    },
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                        400: { description: 'BAD_REQUEST（相对路径）/ DIRECTORY_UNREADABLE（目录不存在、不是目录或权限不足）' },
                        500: { description: 'LIST_FAILED' },
                    },
                },
            },
            '/fs/download': {
                get: {
                    summary: '下载/内联预览远端文件（绝对路径）',
                    description: '按绝对路径返回文件字节流。inline=1 时 Content-Disposition 为 inline（配合按扩展名推断的 MIME 可浏览器内预览）；' +
                        '缺省为 attachment 触发下载。路径是目录时返回 400。' +
                        '支持字节区间读：?offset=&length=（200）或 Range: bytes=a-b / bytes=a- / bytes=-N 请求头（206 + Content-Range，' +
                        '区间越界返回 416 RANGE_NOT_SATISFIABLE），二进制安全。',
                    tags: ['Files'],
                    parameters: [
                        { name: 'path', in: 'query', required: true, schema: { type: 'string' }, description: '文件的绝对路径' },
                        { name: 'inline', in: 'query', required: false, schema: { type: 'string', enum: ['0', '1'] }, description: '1 = 内联预览（不触发下载）' },
                        { name: 'offset', in: 'query', required: false, schema: { type: 'integer', minimum: 0 }, description: '起始字节（与 length 搭配做区间读）' },
                        { name: 'length', in: 'query', required: false, schema: { type: 'integer', minimum: 1 }, description: '区间字节数；缺省读到文件尾' },
                    ],
                    responses: {
                        200: { description: '文件字节流（Content-Type 按扩展名推断，缺省 application/octet-stream）', content: { '*/*': { schema: { type: 'string', format: 'binary' } } } },
                        206: { description: 'Range 区间读（附 Content-Range）' },
                        400: { description: 'path 缺失或相对路径；或指向目录' },
                        404: { description: '文件不存在' },
                        416: { description: 'RANGE_NOT_SATISFIABLE：区间越界' },
                        500: { description: 'DOWNLOAD_FAILED' },
                    },
                },
            },
            '/fs/mkdir': {
                post: {
                    summary: '新建远端目录',
                    description: '在绝对路径 path 目录下新建名为 name 的子目录（等价 mkdir -p 一层）。父目录必须已存在；同名条目返回 409。',
                    tags: ['Files'],
                    requestBody: {
                        required: true,
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    required: ['path', 'name'],
                                    properties: {
                                        path: { type: 'string', description: '父目录绝对路径（必须已存在）' },
                                        name: { type: 'string', description: '新目录名：非空、不含路径分隔符、不能是 . 或 ..' },
                                    },
                                },
                            },
                        },
                    },
                    responses: {
                        200: {
                            description: '创建成功',
                            content: {
                                'application/json': {
                                    schema: {
                                        type: 'object',
                                        properties: {
                                            ok: { type: 'boolean' },
                                            data: { type: 'object', properties: { path: { type: 'string', description: '新建目录的绝对路径' }, name: { type: 'string' } } },
                                        },
                                    },
                                },
                            },
                        },
                        400: { description: 'BAD_REQUEST（path 非绝对 / name 非法）或父目录不存在' },
                        409: { description: 'ALREADY_EXISTS：同名条目已存在' },
                        500: { description: 'MKDIR_FAILED' },
                    },
                },
            },
            '/fs/upload': {
                post: {
                    summary: '上传文件到远端目录（绝对路径）',
                    description: '把文件写入 ?path= 指定的目标目录。支持 multipart/form-data（一个或多个文件字段，字段名任意、带 filename 即保存）' +
                        '或原始字节流（文件名取 ?filename= 或 X-Filename 头，缺省自动生成）。同名自动追加 -1/-2 后缀，永不覆盖。',
                    tags: ['Files'],
                    parameters: [
                        { name: 'path', in: 'query', required: true, schema: { type: 'string' }, description: '目标目录绝对路径（必须已存在）' },
                        { name: 'filename', in: 'query', required: false, schema: { type: 'string' }, description: '原始字节流上传时的文件名' },
                    ],
                    requestBody: {
                        required: true,
                        content: {
                            'multipart/form-data': {
                                schema: {
                                    type: 'object',
                                    properties: {
                                        files: { type: 'array', items: { type: 'string', format: 'binary' }, description: '一个或多个文件字段（字段名任意，带 filename 即保存）' },
                                    },
                                },
                            },
                            'application/octet-stream': {
                                schema: { type: 'string', format: 'binary', description: '原始字节流，配合 ?filename= 或 X-Filename 头使用' },
                            },
                        },
                    },
                    responses: {
                        200: {
                            description: '保存结果（含落盘绝对路径）',
                            content: {
                                'application/json': {
                                    schema: {
                                        type: 'object',
                                        properties: {
                                            ok: { type: 'boolean' },
                                            data: {
                                                type: 'object',
                                                properties: {
                                                    count: { type: 'integer' },
                                                    files: {
                                                        type: 'array',
                                                        items: {
                                                            type: 'object',
                                                            properties: {
                                                                name: { type: 'string' },
                                                                path: { type: 'string', description: '落盘绝对路径' },
                                                                size: { type: 'integer' },
                                                                mimeType: { type: 'string' },
                                                            },
                                                        },
                                                    },
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                        400: { description: 'path 非绝对 / 目标目录不存在 / 请求体为空 / multipart 中无文件字段' },
                        413: { description: '超过 maxUploadBytes 上限' },
                        500: { description: 'UPLOAD_FAILED' },
                    },
                },
            },
            '/fs/remove': {
                delete: {
                    summary: '删除远端文件或目录',
                    description: '按绝对路径递归删除文件或目录（等价 rm -rf）。禁止删除文件系统根目录（/）与用户主目录根。',
                    tags: ['Files'],
                    parameters: [
                        { name: 'path', in: 'query', required: true, schema: { type: 'string' }, description: '要删除的文件或目录绝对路径' },
                    ],
                    responses: {
                        200: {
                            description: '删除成功',
                            content: {
                                'application/json': {
                                    schema: {
                                        type: 'object',
                                        properties: {
                                            ok: { type: 'boolean' },
                                            data: { type: 'object', properties: { path: { type: 'string' }, removed: { type: 'boolean', enum: [true] } } },
                                        },
                                    },
                                },
                            },
                        },
                        400: { description: 'path 缺失或相对路径' },
                        403: { description: 'FORBIDDEN：禁止删除根目录或用户主目录根' },
                        404: { description: '目标不存在' },
                        500: { description: 'REMOVE_FAILED' },
                    },
                },
            },
            // ==================== 文件操作 v2（fs-ops 契约扩展 0.11.0） ====================
            '/fs/move': {
                post: {
                    summary: '移动文件或目录（原子 rename，含跨目录移动/重命名）',
                    description: 'from → to 原子移动。to 已存在且是目录时自动追加 from 的 basename；否则 to 即最终路径（返回 data.path）。\n' +
                        '默认目标已存在返回 409，overwrite:true 覆盖。支持 dryRun:true 预览（只校验不落盘）与 Idempotency-Key 头幂等重试。',
                    tags: ['Files'],
                    requestBody: { required: true, content: { 'application/json': { schema: {
                                    type: 'object', required: ['from', 'to'],
                                    properties: {
                                        from: { type: 'string', description: '源绝对路径' },
                                        to: { type: 'string', description: '目标绝对路径（目录则追加 basename）' },
                                        overwrite: { type: 'boolean', description: '目标已存在时覆盖（缺省 false → 409）' },
                                        dryRun: { type: 'boolean', description: 'true = 只做校验预览，不执行' },
                                    },
                                } } } },
                    responses: {
                        200: { description: '移动成功或 dryRun 预览（data: {from, path, moved?, dryRun?}）' },
                        400: { description: 'BAD_REQUEST：路径非绝对 / 目标父目录不存在' },
                        403: { description: 'FORBIDDEN：源是根目录或用户主目录根' },
                        404: { description: 'NOT_FOUND：源不存在' },
                        409: { description: 'ALREADY_EXISTS：目标已存在且未指定 overwrite' },
                        500: { description: 'MOVE_FAILED' },
                    },
                },
            },
            '/fs/copy': {
                post: {
                    summary: '拷贝文件或目录（递归）',
                    description: '语义同 /fs/move（to 为目录时追加 basename、overwrite、dryRun、Idempotency-Key），目录递归拷贝。',
                    tags: ['Files'],
                    requestBody: { required: true, content: { 'application/json': { schema: {
                                    type: 'object', required: ['from', 'to'],
                                    properties: {
                                        from: { type: 'string' }, to: { type: 'string' },
                                        overwrite: { type: 'boolean' }, dryRun: { type: 'boolean' },
                                    },
                                } } } },
                    responses: {
                        200: { description: '拷贝成功或 dryRun 预览（data: {from, path, size?, dryRun?}）' },
                        400: { description: 'BAD_REQUEST' },
                        404: { description: 'NOT_FOUND' },
                        409: { description: 'ALREADY_EXISTS' },
                        500: { description: 'COPY_FAILED' },
                    },
                },
            },
            '/fs/rename': {
                post: {
                    summary: '同目录重命名',
                    description: '把 path 指向的文件/目录改名为 name（不含路径分隔符）。同名条目 409；支持 dryRun 与 Idempotency-Key。',
                    tags: ['Files'],
                    requestBody: { required: true, content: { 'application/json': { schema: {
                                    type: 'object', required: ['path', 'name'],
                                    properties: { path: { type: 'string' }, name: { type: 'string' }, dryRun: { type: 'boolean' } },
                                } } } },
                    responses: {
                        200: { description: '重命名成功（data: {from, path, renamed}）' },
                        400: { description: 'BAD_REQUEST：path 非绝对 / name 非法' },
                        403: { description: 'FORBIDDEN' },
                        404: { description: 'NOT_FOUND' },
                        409: { description: 'ALREADY_EXISTS' },
                        500: { description: 'RENAME_FAILED' },
                    },
                },
            },
            '/fs/stat': {
                get: {
                    summary: '单文件/目录元数据（含 sha256 与 ETag）',
                    description: '返回 size/mtime/ctime/atime/mode/type/symlink 目标；文件类型额外返回 sha256 与弱 ETag etag（格式 "hex"），' +
                        '可配合 /fs/write 的 ifMatch 条件写。',
                    tags: ['Files'],
                    parameters: [{ name: 'path', in: 'query', required: true, schema: { type: 'string' }, description: '目标绝对路径' }],
                    responses: {
                        200: { description: 'data: {path, name, type(dir|file|link), size?, mtime, ctime, atime, isSymlink, symlinkTarget?, mode, sha256?, etag?}' },
                        400: { description: 'BAD_REQUEST：path 非绝对' },
                        404: { description: 'NOT_FOUND' },
                        500: { description: 'STAT_FAILED' },
                    },
                },
            },
            '/fs/tree': {
                get: {
                    summary: '递归列目录（depth/glob/type/since 过滤 + 游标分页）',
                    description: '按 path 字典序展开目录树。depth 限制层数（0=仅本层，缺省不限）；glob 匹配文件名（* ? ** 通配，目录不过滤）；' +
                        'type ∈ dir/file/link；since 为 mtime epoch 毫秒下限（增量拉取）。limit 缺省 1000（上限 10000），' +
                        'truncated=true 时用 nextCursor 作为下次请求的 cursor 续拉。',
                    tags: ['Files'],
                    parameters: [
                        { name: 'path', in: 'query', required: true, schema: { type: 'string' }, description: '目录绝对路径' },
                        { name: 'depth', in: 'query', required: false, schema: { type: 'integer', minimum: 0, maximum: 64 }, description: '递归深度上限；缺省不限' },
                        { name: 'glob', in: 'query', required: false, schema: { type: 'string' }, description: '文件名 glob（* ? **）' },
                        { name: 'type', in: 'query', required: false, schema: { type: 'string', enum: ['dir', 'file', 'link'] } },
                        { name: 'since', in: 'query', required: false, schema: { type: 'integer', description: 'mtime ≥ since（epoch ms）' } },
                        { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 10000 }, description: '缺省 1000' },
                        { name: 'cursor', in: 'query', required: false, schema: { type: 'string' }, description: '上一页返回的 nextCursor（偏移量）' },
                    ],
                    responses: {
                        200: { description: 'data: {path, entries:[{path,name,type,size?,mtime,depth}], total, truncated, nextCursor?, limit}' },
                        400: { description: 'BAD_REQUEST / DIRECTORY_UNREADABLE' },
                        500: { description: 'TREE_FAILED' },
                    },
                },
            },
            '/fs/edit': {
                post: {
                    summary: 'search+replace 局部修改文本文件',
                    description: '仅限合法 UTF-8 文本（415 NOT_TEXT_FILE 拒绝二进制）。search 为字面量（非正则）；' +
                        'all 缺省 true 替换全部出现，false 时出现多次返回 409 AMBIGUOUS_MATCH；0 次返回 409 SEARCH_NOT_FOUND。' +
                        '支持 dryRun 与 Idempotency-Key。',
                    tags: ['Files'],
                    requestBody: { required: true, content: { 'application/json': { schema: {
                                    type: 'object', required: ['path', 'search', 'replace'],
                                    properties: {
                                        path: { type: 'string' }, search: { type: 'string', description: '字面量查找串（非空）' },
                                        replace: { type: 'string' }, all: { type: 'boolean', description: '缺省 true' },
                                        dryRun: { type: 'boolean' },
                                    },
                                } } } },
                    responses: {
                        200: { description: 'data: {path, replacements, size, dryRun?}' },
                        400: { description: 'BAD_REQUEST：path 非绝对 / search 为空' },
                        404: { description: 'NOT_FOUND' },
                        409: { description: 'SEARCH_NOT_FOUND / AMBIGUOUS_MATCH' },
                        415: { description: 'NOT_TEXT_FILE' },
                        500: { description: 'EDIT_FAILED' },
                    },
                },
            },
            '/fs/patch': {
                post: {
                    summary: '应用 unified diff 到文本文件',
                    description: 'diff 为标准 unified diff（@@ -a,b +c,d @@ hunk 头 + 空格/-/+ 行，忽略 ---/+++ 头与 \\ No newline 标记）。' +
                        '逐 hunk 上下文字面量校验，任一不匹配返回 422 PATCH_CONTEXT_MISMATCH 且不落任何改动。支持 dryRun 与 Idempotency-Key。',
                    tags: ['Files'],
                    requestBody: { required: true, content: { 'application/json': { schema: {
                                    type: 'object', required: ['path', 'diff'],
                                    properties: { path: { type: 'string' }, diff: { type: 'string' }, dryRun: { type: 'boolean' } },
                                } } } },
                    responses: {
                        200: { description: 'data: {path, hunks, size, dryRun?}' },
                        400: { description: 'BAD_REQUEST / PARSE_FAILED（无合法 hunk 头）' },
                        404: { description: 'NOT_FOUND' },
                        415: { description: 'NOT_TEXT_FILE' },
                        422: { description: 'PATCH_CONTEXT_MISMATCH' },
                        500: { description: 'PATCH_FAILED' },
                    },
                },
            },
            '/fs/append': {
                post: {
                    summary: '追加写文本（日志场景）',
                    description: '把 content 追加到 path 末尾（UTF-8，二进制请用 /fs/download 区间读 + 重新上传工作流）。' +
                        'createDirs:true 自动创建父目录（缺省要求父目录已存在）。支持 dryRun 与 Idempotency-Key。',
                    tags: ['Files'],
                    requestBody: { required: true, content: { 'application/json': { schema: {
                                    type: 'object', required: ['path', 'content'],
                                    properties: { path: { type: 'string' }, content: { type: 'string' }, createDirs: { type: 'boolean' }, dryRun: { type: 'boolean' } },
                                } } } },
                    responses: {
                        200: { description: 'data: {path, size, appended, dryRun?}' },
                        400: { description: 'BAD_REQUEST：path 非绝对 / content 空 / 父目录不存在' },
                        403: { description: 'FORBIDDEN' },
                        500: { description: 'APPEND_FAILED' },
                    },
                },
            },
            '/fs/write': {
                post: {
                    summary: '条件整文件写（If-Match ETag 防并发覆盖）',
                    description: '把 content 整体写入 path。传 ifMatch（/fs/stat 返回的 etag）时做乐观并发控制：' +
                        '当前 ETag 不匹配返回 412 PRECONDITION_FAILED（附实际 etag）；目标不存在同样 412。' +
                        'createDirs:true 自动创建父目录。支持 Idempotency-Key。',
                    tags: ['Files'],
                    requestBody: { required: true, content: { 'application/json': { schema: {
                                    type: 'object', required: ['path', 'content'],
                                    properties: {
                                        path: { type: 'string' }, content: { type: 'string' },
                                        ifMatch: { type: 'string', description: '期望的当前 ETag（"hex"）' },
                                        createDirs: { type: 'boolean' },
                                    },
                                } } } },
                    responses: {
                        200: { description: 'data: {path, size, sha256, etag}' },
                        400: { description: 'BAD_REQUEST' },
                        403: { description: 'FORBIDDEN' },
                        412: { description: 'PRECONDITION_FAILED：ifMatch 不匹配或目标不存在' },
                        500: { description: 'WRITE_FAILED' },
                    },
                },
            },
            '/fs/batch': {
                post: {
                    summary: '批量 move/copy/delete/upload（逐条结构化结果）',
                    description: 'operations 数组（≤100 条）：{op:"move"|"copy", from, to, overwrite?} / {op:"delete", path} / ' +
                        '{op:"upload", path, content?, contentBase64?, overwrite?, createDirs?, dryRun?}。' +
                        'upload：content（UTF-8 文本）与 contentBase64（合法 Base64）必须二选一；单条解码后 ≤1MiB、单批总和 ≤10MiB（超限 PAYLOAD_TOO_LARGE）；' +
                        'overwrite 缺省 false（目标已存在 ALREADY_EXISTS）；createDirs 缺省 false（父目录缺失 BAD_REQUEST）；' +
                        'dryRun 只校验不落盘；成功返回 {index, op, ok, path, size, sha256}。' +
                        '逐条独立执行并返回 results[{index, op, ok, path?/from?, size?, sha256?, dryRun?, error?, code?}]，单条失败不影响其余；' +
                        '顶层返回 total/succeeded/failed。body 级 dryRun 使全部条目只做预览。支持 Idempotency-Key。',
                    tags: ['Files'],
                    requestBody: { required: true, content: { 'application/json': { schema: {
                                    type: 'object', required: ['operations'],
                                    properties: {
                                        operations: { type: 'array', maxItems: 100, items: { type: 'object',
                                                description: 'move/copy: {op,from,to,overwrite?}；delete: {op,path}；upload: {op,path,content?/contentBase64?,overwrite?,createDirs?,dryRun?}',
                                                properties: {
                                                    op: { type: 'string', enum: ['move', 'copy', 'delete', 'upload'] },
                                                    from: { type: 'string' }, to: { type: 'string' }, path: { type: 'string' },
                                                    content: { type: 'string', description: 'upload 文本内容（与 contentBase64 二选一）' },
                                                    contentBase64: { type: 'string', description: 'upload Base64 内容（与 content 二选一）' },
                                                    overwrite: { type: 'boolean' }, createDirs: { type: 'boolean' }, dryRun: { type: 'boolean' },
                                                },
                                            } },
                                        dryRun: { type: 'boolean' },
                                    },
                                } } } },
                    responses: {
                        200: { description: 'data: {total, succeeded, failed, results[]}' },
                        400: { description: 'BAD_REQUEST：operations 空/超限；upload 条目参数不合法' },
                        500: { description: 'INTERNAL_ERROR' },
                    },
                },
            },
            '/fs/archive': {
                post: {
                    summary: '服务端打包目录为 zip / tar.gz',
                    description: '把 path 目录打包为归档文件写入其父目录（跳过符号链接），返回归档绝对路径与大小；' +
                        '用 GET /fs/download?path=<归档路径> 获取字节流。format ∈ zip（stored）/ tar.gz（ustar+gzip）。' +
                        'name 缺省自动生成；同名归档 409。支持 Idempotency-Key。',
                    tags: ['Files'],
                    requestBody: { required: true, content: { 'application/json': { schema: {
                                    type: 'object', required: ['path'],
                                    properties: {
                                        path: { type: 'string', description: '要打包的目录绝对路径' },
                                        format: { type: 'string', enum: ['zip', 'tar.gz'], description: '缺省 zip' },
                                        name: { type: 'string', description: '归档文件名（不含路径分隔符）' },
                                    },
                                } } } },
                    responses: {
                        200: { description: 'data: {path, name, format, size, entries}' },
                        400: { description: 'BAD_REQUEST：path 非绝对 / 不是目录 / format 非法' },
                        403: { description: 'FORBIDDEN' },
                        409: { description: 'ALREADY_EXISTS' },
                        500: { description: 'ARCHIVE_FAILED' },
                    },
                },
            },
            '/fs/head': {
                get: {
                    summary: '读文件前 N 字节（二进制安全）',
                    description: '返回 200 octet-stream；X-Range-Start / X-Range-End / X-Total-Size 头标注区间。bytes 缺省 8192，上限 8MiB。',
                    tags: ['Files'],
                    parameters: [
                        { name: 'path', in: 'query', required: true, schema: { type: 'string' } },
                        { name: 'bytes', in: 'query', required: false, schema: { type: 'integer', minimum: 1 }, description: '缺省 8192' },
                    ],
                    responses: {
                        200: { description: '文件前 N 字节', content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } },
                        400: { description: 'BAD_REQUEST / 不是常规文件' },
                        404: { description: 'NOT_FOUND' },
                    },
                },
            },
            '/fs/tail': {
                get: {
                    summary: '读文件后 N 字节（二进制安全）',
                    description: '语义同 /fs/head，返回文件末尾 N 字节。',
                    tags: ['Files'],
                    parameters: [
                        { name: 'path', in: 'query', required: true, schema: { type: 'string' } },
                        { name: 'bytes', in: 'query', required: false, schema: { type: 'integer', minimum: 1 }, description: '缺省 8192' },
                    ],
                    responses: {
                        200: { description: '文件后 N 字节', content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } },
                        400: { description: 'BAD_REQUEST / 不是常规文件' },
                        404: { description: 'NOT_FOUND' },
                    },
                },
            },
            '/api-keys/auth': {
                get: {
                    summary: '查询鉴权状态',
                    tags: ['API Keys'],
                    security: [{ AdminTokenAuth: [] }],
                    responses: { 200: { description: '鉴权开关、有效 Key 数、存储健康度' } },
                },
                put: {
                    summary: '开启 / 关闭鉴权',
                    description: '关闭鉴权必须传 confirm: "disable-auth"；插件配置中存在 apiKey 时鉴权被强制开启、不可关闭；' +
                        '没有任何有效 Key 时不允许开启鉴权（避免把自己锁在外面）。',
                    tags: ['API Keys'],
                    security: [{ AdminTokenAuth: [] }],
                    requestBody: {
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    required: ['enabled'],
                                    properties: {
                                        enabled: { type: 'boolean' },
                                        confirm: { type: 'string', enum: ['disable-auth'] },
                                    },
                                },
                            },
                        },
                    },
                    responses: {
                        200: { description: '已保存' },
                        400: { description: '参数非法，或当前状态不允许该操作' },
                    },
                },
            },
        },
    };
}
/** 项目主页（页头 GitHub 跳转按钮） */
const GITHUB_URL = 'https://github.com/toddpan/dsh-webapi';
/** 问题反馈（GitHub Issues） */
const ISSUES_URL = GITHUB_URL + '/issues';
/** GitHub Octicon 标志（fill=currentColor 随按钮变色） */
const GITHUB_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor" aria-hidden="true" style="flex:0 0 auto;"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>';
/** Octicon comment-16（问题反馈图标） */
const FEEDBACK_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor" aria-hidden="true" style="flex:0 0 auto;"><path d="M1 2.75C1 1.784 1.784 1 2.75 1h10.5c.966 0 1.75.784 1.75 1.75v7.5A1.75 1.75 0 0 1 13.25 12H9.06l-2.573 2.573A1.458 1.458 0 0 1 4 13.543V12H2.75A1.75 1.75 0 0 1 1 10.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h4.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"/></svg>';
/** Octicon sync-16（检查更新图标） */
const SYNC_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor" aria-hidden="true" style="flex:0 0 auto;"><path d="M1.705 8.005a.75.75 0 0 1 .834.656 5.5 5.5 0 0 0 9.592 2.97l-1.204-1.204a.25.25 0 0 1 .177-.427h3.646a.25.25 0 0 1 .25.25v3.646a.25.25 0 0 1-.427.177l-1.38-1.38A7.002 7.002 0 0 1 1.05 8.84a.75.75 0 0 1 .656-.834ZM8 2.5a5.487 5.487 0 0 0-4.131 1.869l1.204 1.204A.25.25 0 0 1 4.896 6H1.25A.25.25 0 0 1 1 5.75V2.104a.25.25 0 0 1 .427-.177l1.38 1.38A7.002 7.002 0 0 1 14.95 7.16a.75.75 0 0 1-1.49.178A5.5 5.5 0 0 0 8 2.5Z"/></svg>';
function generateDocsHtml(prefix, requireAuth) {
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>DSH Web Service API 交互式文档</title>
  <style>
    ${HARNESS_TOKENS_CSS}
    ${HARNESS_PRIMITIVES_CSS}
    body { padding: 24px; }
    header { margin-bottom: 24px; border-bottom: 1px solid var(--dsw-alias-border-l1); padding-bottom: 16px; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; flex-wrap: wrap; }
    .auth-box { background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; padding: 12px 16px; display: flex; gap: 12px; align-items: center; margin-bottom: 20px; flex-wrap: wrap; }
    .auth-box input { flex: 1; min-width: 200px; }
    .auth-box label { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); white-space: nowrap; }
    .api-card { background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; margin-bottom: 10px; overflow: hidden; transition: border-color var(--ds-transition-duration) var(--ds-ease-in-out); }
    .api-card:hover { border-color: var(--dsw-alias-border-l2); }
    .api-header { padding: 12px 16px; display: flex; align-items: center; gap: 12px; cursor: pointer; user-select: none; }
    .method { font-weight: 600; font-size: 11.5px; padding: 3px 8px; border-radius: 6px; color: #fff; min-width: 58px; text-align: center; letter-spacing: 0.02em; }
    .method.get { background: var(--dsw-alias-state-success-primary); }
    .method.post { background: var(--dsw-alias-state-business-primary); }
    .method.put { background: var(--dsw-alias-state-warn-primary); }
    .method.patch { background: var(--dsw-alias-state-warn-secondary); }
    .method.delete { background: var(--dsw-alias-state-error-primary); }
    .path { font-family: var(--ds-font-family-code); font-size: 13.5px; font-weight: 600; color: var(--dsw-alias-label-primary); }
    .desc { color: var(--dsw-alias-label-secondary); font-size: 12.5px; margin-left: auto; }
    .api-body { padding: 16px; border-top: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); display: none; }
    .api-card.open .api-body { display: block; }
    .form-group { margin-bottom: 12px; }
    .form-group label { display: block; font-size: 12px; color: var(--dsw-alias-label-secondary); margin-bottom: 4px; }
    .test-actions { display: flex; gap: 10px; margin-top: 14px; flex-wrap: wrap; }
    .response-box { margin-top: 14px; background: var(--dsw-alias-markdown-code-block); border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 12px; font-family: var(--ds-font-family-code); font-size: 12.5px; max-height: 280px; overflow-y: auto; white-space: pre-wrap; color: var(--dsw-alias-label-primary); }
    dialog .modal-body { font-size: 13.5px; line-height: 1.7; white-space: pre-wrap; }
  </style>
  <script>${HARNESS_THEME_SYNC_JS}</script>
</head>
<body>
  <div class="container">
    <header>
      <div>
        <h1>DeepSeek Harness Web Service API <span class="version-tag">v${pluginVersion}</span></h1>
        <div class="subtitle">三方调用专属接口平台 &bull; 基础前缀: <code>${prefix}</code></div>
      </div>
      <div style="display:flex; gap:10px; flex-wrap:wrap;">
        <a href="${prefix}/docs/reference" data-nav="frame" class="btn btn-ghost" style="text-decoration:none;">在线调试 (Swagger)</a>
        <a href="${GITHUB_URL}" data-nav="external" target="_blank" rel="noopener noreferrer" class="btn btn-ghost" style="text-decoration:none; display:inline-flex; align-items:center; gap:6px;">${GITHUB_ICON}<span>GitHub</span></a>
        <a href="${ISSUES_URL}" data-nav="external" target="_blank" rel="noopener noreferrer" class="btn btn-ghost" style="text-decoration:none; display:inline-flex; align-items:center; gap:6px;">${FEEDBACK_ICON}<span>问题反馈</span></a>
        <button class="btn btn-ghost" id="btnCheckUpdate" onclick="checkUpdate(this)" style="display:inline-flex; align-items:center; gap:6px;">${SYNC_ICON}<span>检查更新</span></button>
        <a href="${prefix}/settings/api-keys" class="btn" style="text-decoration:none;">管理 API Key</a>
        <a href="${prefix}/openapi.json" data-nav="frame" target="_blank" class="btn btn-ghost" style="text-decoration:none;">查看 OpenAPI JSON</a>
      </div>
    </header>

    <div class="auth-box">
      <span style="font-size: 14px; font-weight: 600;">API Key 鉴权：</span>
      <input type="password" id="apiKeyInput" placeholder="${requireAuth ? '请输入配置的 Bearer Token' : '当前未开启强制鉴权，可留空'}">
      <button class="btn" onclick="saveApiKey()">保存凭据</button>
      <span class="desc" style="margin-left:0; font-size:12px; color:var(--dsw-alias-label-secondary);">此处仅保存在浏览器本地，与服务器端的 Key 管理无关；生成 / 吊销密钥请到 <a href="${prefix}/settings/api-keys" style="color:var(--dsw-alias-link);">设置页</a></span>
    </div>

    <!-- 1. 工作区管理 -->
    <div class="section-title">&#x1F4C2; 1. 工作区管理 (Workspaces)</div>

    <div class="api-card">
      <div class="api-header" onclick="toggleCard(this)">
        <span class="method get">GET</span>
        <span class="path">${prefix}/workspaces</span>
        <span class="desc">查询所有工作区</span>
      </div>
      <div class="api-body">
        <div class="test-actions">
          <button class="btn" onclick="sendReq('${prefix}/workspaces', 'GET', null, this)">发起测试</button>
        </div>
        <div class="response-box" style="display:none;"></div>
      </div>
    </div>

    <div class="api-card">
      <div class="api-header" onclick="toggleCard(this)">
        <span class="method post">POST</span>
        <span class="path">${prefix}/workspaces</span>
        <span class="desc">添加新工作区</span>
      </div>
      <div class="api-body">
        <div class="form-group">
          <label>请求参数 (JSON)</label>
          <textarea rows="3" class="req-body">{\n  "path": "/Users/tsbj/feyanggit/DHS-test",\n  "title": "测试工作区"\n}</textarea>
        </div>
        <div class="test-actions">
          <button class="btn" onclick="sendReq('${prefix}/workspaces', 'POST', this.parentElement.previousElementSibling.querySelector('textarea').value, this)">发起测试</button>
        </div>
        <div class="response-box" style="display:none;"></div>
      </div>
    </div>

    <!-- 2. 会话管理 -->
    <div class="section-title">&#x1F4AC; 2. 会话管理 (Sessions)</div>

    <div class="api-card">
      <div class="api-header" onclick="toggleCard(this)">
        <span class="method get">GET</span>
        <span class="path">${prefix}/sessions</span>
        <span class="desc">查询会话列表</span>
      </div>
      <div class="api-body">
        <div class="test-actions">
          <button class="btn" onclick="sendReq('${prefix}/sessions', 'GET', null, this)">发起测试</button>
        </div>
        <div class="response-box" style="display:none;"></div>
      </div>
    </div>

    <div class="api-card">
      <div class="api-header" onclick="toggleCard(this)">
        <span class="method post">POST</span>
        <span class="path">${prefix}/sessions</span>
        <span class="desc">创建新会话</span>
      </div>
      <div class="api-body">
        <div class="form-group">
          <label>请求参数 (JSON)</label>
          <textarea rows="3" class="req-body">{\n  "title": "新建外部会话"\n}</textarea>
        </div>
        <div class="test-actions">
          <button class="btn" onclick="sendReq('${prefix}/sessions', 'POST', this.parentElement.previousElementSibling.querySelector('textarea').value, this)">发起测试</button>
        </div>
        <div class="response-box" style="display:none;"></div>
      </div>
    </div>

    <!-- 3. 模型与设置 -->
    <div class="section-title">&#x2699;&#xFE0F; 3. 模型与设置管理 (Models & Settings)</div>
    <p>管理员只读桥：<code>${prefix}/model-config/inspect?runtime=dsh</code> 需独立 Admin Token，不能使用本页数据面 API Key。请在 <a href="${prefix}/docs/reference">完整 OpenAPI 文档</a> 使用 X-Admin-Token；P0 无写入、revision 或 CAS 保证。</p>

    <div class="api-card">
      <div class="api-header" onclick="toggleCard(this)">
        <span class="method get">GET</span>
        <span class="path">${prefix}/models</span>
        <span class="desc">查询所有可用模型</span>
      </div>
      <div class="api-body">
        <div class="test-actions">
          <button class="btn" onclick="sendReq('${prefix}/models', 'GET', null, this)">发起测试</button>
        </div>
        <div class="response-box" style="display:none;"></div>
      </div>
    </div>

    <div class="api-card">
      <div class="api-header" onclick="toggleCard(this)">
        <span class="method get">GET</span>
        <span class="path">${prefix}/models/default</span>
        <span class="desc">查询默认模型配置</span>
      </div>
      <div class="api-body">
        <div class="test-actions">
          <button class="btn" onclick="sendReq('${prefix}/models/default', 'GET', null, this)">发起测试</button>
        </div>
        <div class="response-box" style="display:none;"></div>
      </div>
    </div>

    <!-- 4. 会话流式接口 -->
    <div class="section-title">&#x26A1; 4. 会话流式接口 (Streaming)</div>

    <div class="api-card">
      <div class="api-header" onclick="toggleCard(this)">
        <span class="method post">POST</span>
        <span class="path">${prefix}/sessions/:id/prompt-stream</span>
        <span class="desc">SSE 实时流式交互对话</span>
      </div>
      <div class="api-body">
        <div class="form-group">
          <label>会话 ID</label>
          <input type="text" class="stream-sid" placeholder="输入已有 sessionId">
        </div>
        <div class="form-group">
          <label>Prompt 内容</label>
          <textarea rows="2" class="stream-prompt">你好，请告诉我 1+1 等于几？</textarea>
        </div>
        <div class="test-actions">
          <button class="btn" onclick="testStream(this)">启动 SSE 流式测试</button>
        </div>
        <div class="response-box" style="display:none;"></div>
      </div>
    </div>

    <!-- 5. OpenAI 兼容协议 -->
    <div class="section-title">&#x1F916; 5. OpenAI 协议兼容接口 (Chat Completions)</div>

    <div class="api-card">
      <div class="api-header" onclick="toggleCard(this)">
        <span class="method post">POST</span>
        <span class="path">${prefix}/chat/completions</span>
        <span class="desc">OpenAI 协议兼容对话接口</span>
      </div>
      <div class="api-body">
        <div class="form-group">
          <label>请求体 (JSON)</label>
          <textarea rows="6" class="req-body">{\n  "messages": [\n    { "role": "user", "content": "你好，请写一首五言绝句" }\n  ],\n  "stream": false\n}</textarea>
        </div>
        <div class="test-actions">
          <button class="btn" onclick="sendReq('${prefix}/chat/completions', 'POST', this.parentElement.previousElementSibling.querySelector('textarea').value, this)">发起测试</button>
        </div>
        <div class="response-box" style="display:none;"></div>
      </div>
    </div>

  </div>

  <!-- 检查更新 -->
  <dialog id="dlgUpdate" aria-labelledby="dlgUpdateTitle">
    <div class="modal-head" id="dlgUpdateTitle">检查更新</div>
    <div class="modal-body">
      <div id="updateResult">正在检查更新…</div>
    </div>
    <div class="modal-foot">
      <a id="updateReleaseLink" href="${GITHUB_URL}/releases" data-nav="external" target="_blank" rel="noopener noreferrer" class="btn btn-ghost" style="text-decoration:none; display:none;">打开 Releases 页</a>
      <button class="btn" onclick="closeDialog()">关闭</button>
    </div>
  </dialog>

  <script>
    function closeDialog() {
      const d = document.getElementById('dlgUpdate');
      if (d && d.open) d.close();
    }

    function toggleCard(header) {
      header.parentElement.classList.toggle('open');
    }

    function saveApiKey() {
      const key = document.getElementById('apiKeyInput').value.trim();
      localStorage.setItem('dsh_api_key', key);
      alert('凭据已保存至浏览器本地缓存！');
    }

    window.onload = () => {
      const saved = localStorage.getItem('dsh_api_key');
      if (saved) document.getElementById('apiKeyInput').value = saved;
    };

    // ---------- 检查更新（公开端点 /system/updates，失败时给出 Releases 链接兜底） ----------
    async function checkUpdate(btn) {
      const dlg = document.getElementById('dlgUpdate');
      const box = document.getElementById('updateResult');
      const link = document.getElementById('updateReleaseLink');
      if (btn) btn.disabled = true;
      box.textContent = '正在检查更新…';
      link.style.display = 'none';
      dlg.showModal();
      try {
        const res = await fetch('${prefix}/system/updates', { cache: 'no-store' });
        const json = await res.json();
        const d = (json && json.data) || {};
        if (!json || json.ok !== true) throw new Error((json && json.error) || ('HTTP ' + res.status));
        const lines = ['当前版本：v' + (d.current || '?')];
        if (d.latest) lines.push('最新版本：v' + d.latest);
        if (d.updateAvailable === true) {
          lines.push('✅ 有新版本可用，请到 Releases 页下载更新。');
          if (d.releaseUrl) { link.href = d.releaseUrl; link.style.display = ''; }
        } else if (d.updateAvailable === false) {
          lines.push(d.error ? 'ℹ️ ' + d.error + '，以本地版本为准。' : '✅ 已是最新版本。');
        } else {
          lines.push('⚠️ 检查失败：' + (d.error || '网络不可达') + '。可稍后重试，或直接访问 Releases 页。');
          link.style.display = '';
        }
        box.textContent = lines.join('\\n');
      } catch (err) {
        box.textContent = '⚠️ 检查失败：' + (err.message || err) + '\\n请确认本机能否访问 GitHub，或直接访问 Releases 页。';
        link.style.display = '';
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    async function sendReq(url, method, body, btn) {
      const box = btn.parentElement.nextElementSibling;
      box.style.display = 'block';
      box.textContent = '请求中...';
      const key = document.getElementById('apiKeyInput').value.trim();
      const headers = { 'Content-Type': 'application/json' };
      if (key) headers['Authorization'] = 'Bearer ' + key;

      try {
        const res = await fetch(url, {
          method,
          headers,
          body: body ? body : undefined
        });
        const json = await res.json();
        box.textContent = JSON.stringify(json, null, 2);
      } catch (err) {
        box.textContent = '错误: ' + err.message;
      }
    }

    async function testStream(btn) {
      const card = btn.closest('.api-body');
      const sid = card.querySelector('.stream-sid').value.trim();
      const prompt = card.querySelector('.stream-prompt').value.trim();
      const box = btn.parentElement.nextElementSibling;
      if (!sid) {
        alert('请先输入会话 ID！');
        return;
      }
      box.style.display = 'block';
      box.textContent = '正在连接 SSE 流式服务...\n';

      const key = document.getElementById('apiKeyInput').value.trim();
      const headers = { 'Content-Type': 'application/json' };
      if (key) headers['Authorization'] = 'Bearer ' + key;

      try {
        const res = await fetch('${prefix}/sessions/' + sid + '/prompt-stream', {
          method: 'POST',
          headers,
          body: JSON.stringify({ prompt })
        });
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value);
          box.textContent += chunk;
          box.scrollTop = box.scrollHeight;
        }
      } catch (err) {
        box.textContent += '\\n流连接错误: ' + err.message;
      }
    }
  </script>
  <script>${EMBED_NAV_JS}</script>
</body>
</html>`;
}
/**
 * 在线接口文档与调试（GET /docs/reference）：Swagger UI 渲染 /openapi.json 全量规范，
 * 支持 Authorize 预置凭证 + 每个接口 Try it out 在线调试。
 *
 * 资产**随包自托管**（vendor/swagger-ui → /docs/assets/*），不再依赖公共 CDN，
 * 内网/离线环境同样可打开；资产缺失或脚本异常时降级为指引（openapi.json 或内置 /docs）。
 * 皮肤映射到 HARNESS 设计令牌，明暗跟随 DSH GUI。
 */
function generateReferenceHtml(prefix) {
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex, nofollow">
  <title>DSH Web Service 接口调试 · v${pluginVersion}</title>
  <link rel="stylesheet" href="${prefix}/docs/assets/swagger-ui.css">
  <script>${HARNESS_THEME_SYNC_JS}</script>
  <style>
    ${HARNESS_TOKENS_CSS}
    ${HARNESS_PRIMITIVES_CSS}
    body { padding: 0; }

    /* 顶栏：与 HARNESS 页面头部同构 */
    .topbar {
      position: sticky; top: 0; z-index: 20;
      display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
      padding: 10px 20px;
      background: var(--dsw-alias-bg-base);
      border-bottom: 1px solid var(--dsw-alias-border-l1);
    }
    .topbar .brand { font-size: 14px; font-weight: 600; }
    .topbar .spacer { margin-left: auto; }

    #fallback { display: none; max-width: 720px; margin: 56px auto; padding: 20px 24px; line-height: 1.8; }

    /* ── Swagger UI 皮肤：把 swagger 自带配色映射到 HARNESS 令牌 ── */
    .swagger-ui { font-family: var(--dsw-font-family); color: var(--dsw-alias-label-primary); }
    .swagger-ui .wrapper { padding: 0 20px; }
    .swagger-ui .info { margin: 24px 0; }
    .swagger-ui .info .title,
    .swagger-ui .info .title small,
    .swagger-ui .opblock-tag,
    .swagger-ui .model-title,
    .swagger-ui .model,
    .swagger-ui .opblock .opblock-summary-operation-id,
    .swagger-ui .opblock .opblock-summary-path,
    .swagger-ui .opblock .opblock-summary-path__deprecated,
    .swagger-ui .opblock .opblock-summary-description,
    .swagger-ui .tab li,
    .swagger-ui h1, .swagger-ui h2, .swagger-ui h3, .swagger-ui h4, .swagger-ui h5 {
      color: var(--dsw-alias-label-primary);
      font-family: var(--dsw-font-family);
    }
    .swagger-ui .info .title small { background: var(--dsw-alias-interactive-bg-hover-solid); }
    .swagger-ui .info .title small.version-stamp { background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }
    .swagger-ui .info .base-url,
    .swagger-ui .info p,
    .swagger-ui .info li,
    .swagger-ui .opblock-description-wrapper p,
    .swagger-ui .markdown p,
    .swagger-ui .renderedMarkdown p,
    .swagger-ui .parameter__name,
    .swagger-ui .parameter__type,
    .swagger-ui .parameter__in,
    .swagger-ui .response-col_status,
    .swagger-ui .response-col_description,
    .swagger-ui .responses-inner h4,
    .swagger-ui .responses-inner h5,
    .swagger-ui label,
    .swagger-ui .btn,
    .swagger-ui table thead tr th,
    .swagger-ui table thead tr td,
    .swagger-ui .opblock-tag small,
    .swagger-ui .opblock-tag-section .opblock-tag,
    .swagger-ui .model-toggle:after { color: var(--dsw-alias-label-secondary); }
    .swagger-ui .scheme-container {
      background: var(--dsw-alias-bg-layer-2); box-shadow: none;
      border-bottom: 1px solid var(--dsw-alias-border-l1); margin: 0 0 16px; padding: 16px 0;
    }
    .swagger-ui .opblock-tag { border-bottom: 1px solid var(--dsw-alias-border-l1); }
    .swagger-ui .opblock {
      border-radius: 12px; border: 1px solid var(--dsw-alias-border-l1);
      background: var(--dsw-alias-bg-layer-1); box-shadow: none; margin: 0 0 10px;
    }
    .swagger-ui .opblock .opblock-summary { border-bottom: 1px solid var(--dsw-alias-border-l1); }
    .swagger-ui .opblock.opblock-get { background: var(--dsw-alias-state-success-tertiary); border-color: var(--dsw-alias-state-success-primary); }
    .swagger-ui .opblock.opblock-post { background: var(--dsw-alias-state-business-tertiary); border-color: var(--dsw-alias-state-business-primary); }
    .swagger-ui .opblock.opblock-put { background: var(--dsw-alias-state-warn-tertiary); border-color: var(--dsw-alias-state-warn-primary); }
    .swagger-ui .opblock.opblock-patch { background: var(--dsw-alias-state-warn-tertiary); border-color: var(--dsw-alias-state-warn-secondary); }
    .swagger-ui .opblock.opblock-delete { background: var(--dsw-alias-interactive-bg-hover-danger); border-color: var(--dsw-alias-state-error-primary); }
    .swagger-ui .opblock .opblock-summary-method {
      border-radius: 8px; font-weight: 600; font-size: 12px; text-shadow: none;
      background: var(--dsw-alias-label-tertiary);
    }
    .swagger-ui .opblock.opblock-get .opblock-summary-method { background: var(--dsw-alias-state-success-primary); }
    .swagger-ui .opblock.opblock-post .opblock-summary-method { background: var(--dsw-alias-state-business-primary); }
    .swagger-ui .opblock.opblock-put .opblock-summary-method { background: var(--dsw-alias-state-warn-primary); }
    .swagger-ui .opblock.opblock-patch .opblock-summary-method { background: var(--dsw-alias-state-warn-secondary); }
    .swagger-ui .opblock.opblock-delete .opblock-summary-method { background: var(--dsw-alias-state-error-primary); }
    .swagger-ui .opblock-body, .swagger-ui .opblock .opblock-body pre.microlight { background: var(--dsw-alias-bg-layer-2); }
    .swagger-ui .opblock .opblock-body { color: var(--dsw-alias-label-primary); }
    .swagger-ui table tbody tr td { border-color: var(--dsw-alias-border-l1); color: var(--dsw-alias-label-primary); }
    .swagger-ui .responses-table .response { background: var(--dsw-alias-bg-layer-2); }
    .swagger-ui select, .swagger-ui input[type=text], .swagger-ui input[type=password],
    .swagger-ui input[type=email], .swagger-ui input[type=file], .swagger-ui textarea {
      background: var(--dsw-specific-input-major); border: 1px solid var(--dsw-alias-border-l2);
      color: var(--dsw-alias-label-primary); border-radius: 8px; box-shadow: none;
    }
    .swagger-ui .btn { border-radius: 8px; box-shadow: none; font-weight: 500; }
    .swagger-ui .btn.authorize { background: transparent; border-color: var(--dsw-alias-state-success-primary); color: var(--dsw-alias-state-success-primary); }
    .swagger-ui .btn.authorize svg { fill: var(--dsw-alias-state-success-primary); }
    .swagger-ui .btn.execute { background: var(--dsw-alias-button-primary-fill); border-color: transparent; color: var(--dsw-alias-label-primary-foreground); }
    .swagger-ui .btn.cancel { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); background: transparent; }
    .swagger-ui .btn-group .btn:first-child { border-radius: 8px 0 0 8px; }
    .swagger-ui .btn-group .btn:last-child { border-radius: 0 8px 8px 0; }
    .swagger-ui .highlight-code > .microlight,
    .swagger-ui .model-box, .swagger-ui .model-example,
    .swagger-ui .responses-inner > div, .swagger-ui .dialog-ux .modal-ux {
      background: var(--dsw-alias-markdown-code-block);
      border-radius: 8px; border-color: var(--dsw-alias-border-l1);
      color: var(--dsw-alias-label-primary);
    }
    .swagger-ui .dialog-ux .modal-ux-header, .swagger-ui .dialog-ux .modal-ux-content { color: var(--dsw-alias-label-primary); }
    .swagger-ui .dialog-ux .modal-ux-header h3 { color: var(--dsw-alias-label-primary); }
    .swagger-ui .dialog-ux .backdrop-ux { background: var(--dsw-alias-bg-mask-1); }
    .swagger-ui section.models { border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; }
    .swagger-ui section.models.is-open h4 { border-bottom: 1px solid var(--dsw-alias-border-l1); }
    .swagger-ui .markdown code, .swagger-ui .renderedMarkdown code {
      background: var(--dsw-alias-markdown-inline-code); color: var(--dsw-alias-state-error-primary);
    }
    .swagger-ui svg.arrow, .swagger-ui .expand-operation svg { fill: var(--dsw-alias-label-secondary); }
    .swagger-ui .copy-to-clipboard { background: var(--dsw-alias-bg-layer-3); }
    .swagger-ui .download-contents { background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); border-radius: 6px; }
    /* 代码 / 高亮块：swagger 默认写死深色文字，深色主题下需要显式跟随令牌 */
    .swagger-ui .microlight, .swagger-ui .microlight code, .swagger-ui .microlight span {
      color: var(--dsw-alias-label-primary);
    }
    .swagger-ui .opblock-body pre.microlight, .swagger-ui .highlight-code > .microlight {
      background: var(--dsw-alias-markdown-code-block) !important;
      border-radius: 8px;
    }
    .swagger-ui .markdown pre, .swagger-ui .renderedMarkdown pre {
      background: var(--dsw-alias-markdown-code-block); color: var(--dsw-alias-label-primary);
    }
    .swagger-ui .model-box .model, .swagger-ui .models-control, .swagger-ui .model-container {
      background: transparent; color: var(--dsw-alias-label-primary);
    }
    .swagger-ui .prop-type, .swagger-ui .prop-format { color: var(--dsw-alias-state-business-primary); }
    .swagger-ui .loading-container .loading:after { color: var(--dsw-alias-label-secondary); }
  </style>
</head>
<body>
  <div class="topbar">
    <span class="brand">DSH Web Service 接口调试</span>
    <span class="version-tag">v${pluginVersion}</span>
    <span class="spacer"></span>
    <a class="btn btn-ghost btn-sm" data-embed-only data-nav="frame" href="${prefix}/settings/api-keys?embed=1">&larr; 返回 API Key 管理</a>
    <a class="btn btn-ghost btn-sm" data-nav="frame" href="${prefix}/docs">交互式文档</a>
    <a class="btn btn-ghost btn-sm" data-nav="frame" href="${prefix}/openapi.json" target="_blank" rel="noopener noreferrer">openapi.json</a>
  </div>
  <div id="swagger-ui"></div>
  <div id="fallback" class="card">
    <strong>Swagger UI 调试脚本加载失败</strong><br>
    可以直接查看机器可读规范：<a href="${prefix}/openapi.json">openapi.json</a>；<br>
    或使用内置交互式文档：<a href="${prefix}/docs">DeepSeek Harness Web Service API</a>。
  </div>
  <script src="${prefix}/docs/assets/swagger-ui-bundle.js" onerror="document.getElementById('fallback').style.display='block'"></script>
  <script>
    if (window.SwaggerUIBundle) {
      window.SwaggerUIBundle({
        dom_id: '#swagger-ui',
        url: '${prefix}/openapi.json',
        // 在线调试：默认展开 Try it out；Authorize 后的凭证持久化到 localStorage
        tryItOutEnabled: true,
        persistAuthorization: true,
        displayRequestDuration: true,
        docExpansion: 'list',
        deepLinking: true,
        filter: true,
      });
    } else {
      document.getElementById('fallback').style.display = 'block';
    }
  </script>
  <script>${EMBED_NAV_JS}</script>
</body>
</html>`;
}
//# sourceMappingURL=openapi.js.map