/**
 * dsh-web-service - Types & Interfaces
 */
export interface ApiResponse<T = unknown> {
    ok: boolean;
    data?: T;
    error?: string;
    code?: string;
    timestamp?: number;
}
export interface WorkspaceItem {
    id: string;
    path: string;
    title: string;
    sessionIds: string[];
    createdAt: number;
    updatedAt: number;
}
export interface WorkspaceCreateInput {
    path: string;
    title?: string;
}
export interface WorkspaceUpdateInput {
    title: string;
}
export interface SessionItem {
    id: string;
    title?: string;
    createdAt?: number;
    updatedAt?: number;
    workspaceId?: string;
    status?: 'idle' | 'running' | 'error';
    lastActivityAt?: number;
    model?: {
        provider: string;
        model: string;
        reasoningEffort?: string;
    };
    /** 模式预设（建会话时的 agentPreset；宿主元数据可读则回带，否则来自本插件运行时记录） */
    agentPreset?: string;
    /** 智能体团队协作状态：supported=宿主有 agentTeams 服务；enabled=根会话 team/mode 当前选择 */
    teamMode?: {
        supported: boolean;
        enabled?: boolean;
    };
}
/** 会话级追加 systemPrompt 状态（详情接口只回元数据，不回全文） */
export interface SessionSystemPromptStatusView {
    /** 宿主具备 SystemPrompt registry 且本插件 section 注册成功 */
    supported: boolean;
    /** 该会话是否设置了追加段 */
    hasSystemPrompt: boolean;
    /** 追加段字符数（未设置为 0） */
    systemPromptLength: number;
    /** 最近一次设置时间；未设置时缺省 */
    updatedAt?: number;
}
/** GET /sessions/:id/system-prompt 的完整读回视图 */
export interface SessionSystemPromptReadbackView extends SessionSystemPromptStatusView {
    /** 当前追加段全文；未设置为 null */
    systemPrompt: string | null;
}
export interface SessionCreateInput {
    workspaceId?: string;
    cwd?: string;
    title?: string;
    provider?: string;
    model?: string;
    reasoningEffort?: string;
    agentPreset?: string;
    sessionId?: string;
    /** 运行权限 preset（danger-full-access / workspace-write …），建会话后经 permissionPresets 原生生效 */
    permission?: string;
    /** 智能体团队协作（DSH ≥0.2.2-rc.2 agentTeams）：建会话后对根会话追加 team/mode 事件；旧引擎忽略 */
    teamMode?: boolean;
    /**
     * 会话级追加 system prompt（原生注入 LLM system prompt，appendSystemPrompt 语义）：
     * 追加在预设系统提示词之后，不进入 user 消息历史；空串视为未提供。
     * `appendSystemPrompt` 为等价别名；两个字段同时提供且值不同时拒绝请求。
     */
    systemPrompt?: string;
    /** systemPrompt 的等价别名（appendSystemPrompt 语义） */
    appendSystemPrompt?: string;
}
export interface SessionUpdateInput {
    title?: string;
    provider?: string;
    model?: string;
    reasoningEffort?: string;
    /** 模式预设：宿主支持运行时应用则立即生效，否则仅记录并返回 applied:false（上层任务级持久化兜底） */
    agentPreset?: string;
    /** 智能体团队协作：运行时切换根会话 team/mode（DSH ≥0.2.2-rc.2；旧引擎返回 supported:false） */
    teamMode?: boolean;
}
export interface SessionPromptInput {
    prompt: string;
    images?: Array<{
        mimeType: string;
        data: string;
    }>;
    mode?: 'normal' | 'steer';
    /** 同步接口：停滞阈值（毫秒）——超过该时长无任何会话事件则报错；默认 180000（不再是总时长上限） */
    timeoutMs?: number;
    /** 流式接口（prompt-stream）：停滞收流阈值（毫秒）——超过该时长无任何会话事件则收流报错；默认 300000 */
    stallTimeoutMs?: number;
}
export interface SessionHistoryQuery {
    beforeSeq?: number;
    throughSeq?: number;
    maxMessages?: number;
}
export interface SessionHistoryMessage {
    seq: number;
    type: string;
    role: 'user' | 'assistant' | 'system' | 'tool';
    content: string;
    reasoning?: string;
    toolCalls?: Array<{
        id?: string;
        name: string;
        arguments: unknown;
    }>;
    time?: number;
}
export interface ModelItem {
    id: string;
    provider: string;
    name?: string;
    description?: string;
    contextLimit?: number;
    inputModalities?: string[];
    reasoning?: {
        efforts: Array<{
            id: string;
            name: string;
            description?: string;
        }>;
        defaultEffort?: string;
    };
    /** 路由型 provider：无模型目录但可直接作为 provider/model 路由使用 */
    routeOnly?: boolean;
    isDefault?: boolean;
}
export interface DefaultModelSelection {
    provider: string;
    model: string;
    reasoningEffort?: string;
}
export interface ProviderItem {
    id: string;
    displayName?: string;
    models: string[];
}
export interface OpenAiChatMessage {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string | Array<{
        type: string;
        text?: string;
        image_url?: {
            url: string;
        };
    }>;
}
export interface OpenAiChatCompletionRequest {
    model?: string;
    messages: OpenAiChatMessage[];
    stream?: boolean;
    temperature?: number;
    max_tokens?: number;
    sessionId?: string;
}
export interface WebServiceConfig {
    /** API 路由前缀，默认 '/api/v1' */
    pathPrefix?: string;
    /** 鉴权 Token，若为空则不鉴权 */
    apiKey?: string;
    /** 首次安装时的初始独立监听端口（0 = 自动分配，31800 起）；之后由设置页管理 */
    standalonePort?: number;
    /**
     * 首次安装时的初始监听范围：'127.0.0.1'（默认，仅本机可达）或 '0.0.0.0'（局域网可达）。
     * 仅接受这两个值（schemastery 配置层已强校验）；之后由设置页管理。
     */
    standaloneBindIp?: '127.0.0.1' | '0.0.0.0';
    /** 是否开启 CORS，默认 true */
    cors?: boolean;
    /** 默认工作空间目录，默认 process.cwd() */
    defaultCwd?: string;
    /** 文件上传大小上限（字节），默认 100MB */
    maxUploadBytes?: number;
    /**
     * 是否允许非回环地址访问 API Key 管理接口（/api-keys*），默认 false。
     * 默认仅允许本机（回环）管理密钥；确需远程管理时显式开启。
     */
    adminRemoteAccess?: boolean;
    /**
     * 是否允许 WorkBuddy 节点的安全节点在 root 下运行，默认 false（显式拒绝 root）。
     * 以 root 运行时 uid 归属类校验失去隔离意义（本机文件对 root 全部可达），仅保留路径
     * 范围防线（pinned 目录 + O_NOFOLLOW + 祖先目录校验）；仅适合 DSH 宿主本身即以 root
     * 运行的单用户机器（如随系统服务部署的设备）按需开启。
     */
    nodeAllowRoot?: boolean;
    /** 技能管理：额外自定义技能根目录（root=custom 时使用） */
    customSkillDirs?: string[];
    /** 技能管理：DSH 配置根（默认 $DSH_HOME 或 ~/.dsh） */
    dshHome?: string;
    /** 技能管理：共享 agent 配置根（默认 $DSH_AGENTS_HOME 或 ~/.agents） */
    agentsHome?: string;
    /** 技能管理：内置技能目录（默认 $DSH_BUNDLED_SKILL_DIR） */
    bundledSkillDir?: string;
    /** 会话级 systemPrompt 单条长度上限（字符数），默认 65536 */
    maxSystemPromptLength?: number;
}
