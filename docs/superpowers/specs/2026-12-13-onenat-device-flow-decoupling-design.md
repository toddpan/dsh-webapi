# oneNat 设备码直连注册、三方解耦与 dsh-web-service 配置 UI 重构设计

- 日期：2026-12-13
- 涉及仓库：
  - `onenat`：`/Users/tsbj/feyanggit/onenat`（Go，部署于 `root@106.12.157.35`）
  - `dsh-web-service`：`/Users/tsbj/feyanggit/DHS-test/dsh-web-service`（TypeScript Cordis 插件）
  - `onenat-workbuddy-web`：`/Users/tsbj/feyanggit/DHS-test/onenat-workbuddy-web`（TypeScript Node 服务，部署于 `root@oneapi.sooncore.com`）

---

## 1. 背景与目标（Intent & Why）

### 现状痛点
目前三方存在反向强耦合：
1. `dsh-web-service` 需要用户填写 WorkBuddy 地址、账号和密码，先登录 `onenat-workbuddy-web`，再由 `onenat-workbuddy-web` 使用一套全局管理员账号代调 `onenat` 的 `/api/client/bootstrap`，随后再走 WorkBuddy 专属的安全节点配对协议（`NodeRuntime` / `wbpair1.*` / `dshnode1.*`）。
2. 这导致 `dsh-web-service` 绑死了 WorkBuddy，无法作为通用能力直接注册到 oneNat；同时 `dsh-web-service` 的设置页首屏被大块「连接到 WorkBuddy」表单占据，喧宾夺主，用户想用基础的本地/局域网 API 服务反而被推到下方。
3. 在 oneNat 侧，`/api/v1/resources` 按 API Key 所属用户严格隔离；如果节点都经由 WorkBuddy 单账号代注册，无法利用 oneNat 原生的多用户隔离能力。

### 核心目标（Goals）
1. **三方彻底解耦**：`dsh-web-service` 只对接 `onenat`，不再感知或耦合 `onenat-workbuddy-web`；`onenat` 成为唯一的设备注册与资源目录中心；`onenat-workbuddy-web` 纯粹作为 `onenat` 的资源消费方，通过 oneNat 用户 API Key 获取并直接使用 `dsh-web-service` 类型节点。
2. **`gh auth login` 式设备码快速注册**：`dsh-web-service` 端侧发起设备授权，生成短码与跳转链接 → 用户在 oneNat Web 端登录并一键确认绑定 → 端侧自动轮询换取设备专属长期凭证、完成隧道与 HTTPS 映射注册、加密托管本机 DSH `apiKey` 并拉起 `onenat-client`。
3. **免二次安全节点配对**：`onenat-workbuddy-web` 支持每个用户绑定自己的 oneNat API Key（同时保留平台级默认配置作为默认地址与团队共享池），自动发现该用户 oneNat 账号下 `dsh-web-service` 类型的节点，直接通过标准 DSH HTTP API + oneNat 映射凭证使用（浏览工作区/目录、导入/创建项目、创建智能体、派发任务、查看模型与状态），无需再进行二次安全节点配对。
4. **重构 `dsh-web-service` 配置 UI**：精简、分层——默认首屏聚焦**基础功能**（API 服务状态/端口/监听范围 + 鉴权与 API Keys），从基础功能中自然引出 **oneNat Relay** 模块，并向用户清晰介绍与引导 oneNat 项目。

### 非目标（Non-Goals）
- 不改动 oneNat 底层 ngrok v1 隧道控制/数据协议与 `onenat-client` 二进制通信协议。
- 不在 oneNat 实现完整的通用第三方 OAuth2 应用商店或任意细粒度权限体系（仅面向客户端设备注册的 Device Flow）。
- 不破坏 oneNat 既有 AI Agent 只读接口（`/api/v1/resources`、`/api/v1/apps`、`/api/v1/mappings/:id/credentials`）。
- 不删除或强制迁移 `onenat-workbuddy-web` 线上存量项目、智能体与历史已配对的 `AccessNode`。

### 反目标（Anti-Goals）
- `dsh-web-service` 任何界面、接口或文档中残留 WorkBuddy 登录表单、WorkBuddy 配对码或 WorkBuddy 品牌耦合。
- 要求用户在 `dsh-web-service` 中输入或保存 oneNat 账号密码。
- 某个已绑定设备的凭证泄露后，攻击者能借此读取、修改或删除同一 oneNat 用户下的其他隧道、应用或 API Key。
- WorkBuddy 中普通用户的个人 oneNat API Key 或个人 DSH 节点被其他用户未授权看到（项目成员协作执行按 ADR-0003 由服务端代解析，永不暴露 Key）。
- 重构后的 `dsh-web-service` 设置页再次出现信息过载或将公网中继表单压在基础 API 服务之上。

---

## 2. 总体架构与数据流

```text
┌──────────────────────┐    1. 设备码授权 (Device Flow)    ┌──────────────────────────┐
│   dsh-web-service    │ ────────────────────────────────▶ │          oneNat          │
│ (本地 DSH API 插件)   │ ◀── device_token (ond-...) ─────  │  (设备注册 + 资源目录中心)  │
│                      │    2. Bearer ond-... bootstrap    │                          │
│ - 基础功能: 本地/LAN  │ ── 建隧道/HTTPS映射 + 托管apiKey ─▶│ - 设备码 Web 确认 (/device) │
│ - 扩展功能: oneNat   │    3. TLS 控制长连接 (4443)        │ - 按用户隔离隧道/应用/Key  │
│   Relay (可选引出)    │ ◀══════ onenat-client ══════════▶ │ - app.type=dsh-web-service│
└──────────────────────┘                                   └─────────────▲────────────┘
                                                                         │
                                    4. Bearer onk-... (用户级或平台级 API Key)
                                       GET /api/v1/resources?app_type=dsh-web-service
                                       GET /api/v1/mappings/:id/credentials
                                                                         │
                                                           ┌─────────────┴────────────┐
                                                           │   onenat-workbuddy-web   │
                                                           │     (资源消费与编排端)     │
                                                           │ - 每用户可绑个人 oneNat Key│
                                                           │ - 保留平台共享池(兼容团队) │
                                                           │ - 直接调标准 DSH HTTP API │
                                                           └──────────────────────────┘
```

---

## 3. 模块一：`onenat` 改造设计

代码目录：`/Users/tsbj/feyanggit/onenat`（Go 1.24+，`GOPATH=$(pwd) GO111MODULE=off`，`go:embed` 静态资源，单 JSON 存储文件）。

### 3.1 应用类型标准化（`dsh-web-service`）
- 在 `src/ngrok/server/dashboard/apps_store.go` 的 `appValidType()` 白名单中新增 `"dsh-web-service"`（现有：`ssh`, `http-api`, `web`, `database`, `custom`）。
- 在 `client_api.go` 的 `clientBootstrapInput` 中新增可选字段 `AppType string`（`json:"app_type"`）：
  - 若为空则默认 `"dsh-web-service"`（向后兼容旧版客户端）。
  - 校验通过 `appValidType()`；允许的值用于新建/同步关联的 `App.Type`（并将 `"dsh-web-service"` 保持在 `App.Tags` 中，兼容旧版标签识别）。
  - 同时同步更新 `App.Name = in.Name`，`App.InternalURL = fmt.Sprintf("http://127.0.0.1:%d/api/v1", in.LocalPort)`。
- 在 Web 模板（`apps.html`、`app_detail.html` 等）中为 `dsh-web-service` 增加可读展示标签（如「DSH 节点」）。
- 在 `GET /api/v1/resources` 中新增可选查询参数 `?app_type=<type>`：
  - 省略时行为与现在完全一致（返回该用户全部隧道与映射）。
  - 指定时仅保留绑定应用 `app.type == app_type`（当 `app_type == "dsh-web-service"` 时同时兼容历史 `app.type == "http-api"` 且含 `dsh-web-service` tag 或 dsh skill 的映射）的映射，并过滤掉无匹配映射的隧道。

### 3.2 设备码授权协议（Device Flow，类比 `gh auth login`）

#### 存储模型（`store.go`）
在 `storeFile` 中新增持久化集合 `DeviceTokens []*DeviceToken`：
```go
type DeviceToken struct {
    ID         string     `json:"id"`          // "dev-" + 8位随机
    OwnerID    string     `json:"owner_id"`    // 归属 oneNat 用户 ID
    ClientID   string     `json:"client_id"`   // 绑定到唯一安装实例 (16-80位)
    AppType    string     `json:"app_type"`    // 如 "dsh-web-service"
    Name       string     `json:"name"`        // 设备展示名
    TokenHash  string     `json:"token_hash"`  // SHA-256(明文 ond-...)，明文不落盘
    CreatedAt  time.Time  `json:"created_at"`
    LastUsedAt *time.Time `json:"last_used_at,omitempty"`
}
```
- 明文令牌格式：`ond-<64位十六进制随机串>`（256 bit 熵）。
- **单设备最小权限约束**：每个 `DeviceToken` 只能操作 `(OwnerID, ClientID)` 这一个客户端实例对应的隧道与映射，不能读写用户的其他隧道、其他应用、用户列表或 API Keys。
- 同一 `(OwnerID, ClientID)` 重新授权时，轮换替换其旧 `DeviceToken`（避免垃圾堆积）。
- 删除对应隧道（`DeleteTunnel`）时，联动删除匹配 `(t.OwnerID, t.ClientID)` 的 `DeviceToken`；在后台手动撤销 `DeviceToken` 时，若有关联隧道在线，可选择同时 `KickClient(t.ID)` 立即断开当前连接（our call：撤销即断开连接，确保即时失效）。

#### 临时授权请求（内存态，独立文件 `device_auth.go`）
```go
type deviceAuthPending struct {
    DeviceCode   string
    UserCode     string    // 8位可读码，格式 "XXXX-XXXX"，字符集 ABCDEFGHJKLMNPQRSTUVWXYZ23456789（排除 0/O/1/I）
    ClientID     string
    ClientName   string
    AppType      string
    Status       string    // "pending" | "approved" | "denied" | "consumed"
    OwnerID      string    // approved 后写入
    OwnerName    string    // approved 后写入
    ApprovedName string    // 用户在确认页可修改设备名称
    CreatedAt    time.Time
    ExpiresAt    time.Time // 默认 10 分钟
    IntervalSec  int       // 默认 3 秒
    LastPollAt   time.Time
}
```
- 内存上限保护：最多保留 500 条活跃 pending 记录（超限时先清理已过期项，仍满则返回 503）；按来源 IP 限流（例如每 IP 每分钟最多发起 20 次 `/api/device/code`）。
- 防暴力猜码：用户提交确认页验证 `user_code` 失败时做独立限速（每用户/每 IP 10 次/分）。

#### HTTP 路由与契约
| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `POST` | `/api/device/code` | 公开（IP 限流） | 请求 `{ client_id, name, app_type? }` → 返回 `{ device_code, user_code, verification_uri, verification_uri_complete, expires_in: 600, interval: 3 }` |
| `POST` | `/api/device/token` | 公开（凭 `device_code`） | 请求 `{ device_code }`。状态：`pending` → `200 { status: "authorization_pending", interval: 3 }`；轮询过快 → `200 { status: "slow_down", interval: 5 }`；过期 → `400 { error: "expired_token" }`；拒绝 → `400 { error: "access_denied" }`；已批准 → 原子置为 `consumed`，签发并落盘 `DeviceToken`，返回 `200 { status: "approved", device_token: "ond-...", owner: "<username>", name: "<approved_name>" }` |
| `GET` | `/device` | Web 会话 | 未登录时 302 跳转 `/login?next=<encoded /device?code=...>`；已登录时渲染 `page_device` 确认页（支持 `?code=XXXX-XXXX` 自动预填并校验） |
| `POST` | `/device/approve` | Web 会话（同源） | 表单/JSON `{ user_code, name? }`，将 pending 标记为 `approved`，记录 `OwnerID`/`ApprovedName` |
| `POST` | `/device/deny` | Web 会话（同源） | 表单/JSON `{ user_code }`，将 pending 标记为 `denied` |
| `GET` | `/api/devices` | Web 会话 | 列出当前用户（admin 可见全部）的已授权 `DeviceToken` 元数据（不含 `TokenHash`） |
| `DELETE` | `/api/devices/:id` | Web 会话 | 撤销指定 `DeviceToken` 并断开对应隧道客户端 |
| `POST` | `/api/client/bootstrap` | `Bearer ond-...` 或 Web 会话 | 使用设备令牌时强制校验 `in.ClientID == dt.ClientID`；使用会话时保持原行为兼容。`ond-...` 调用不返回无关的 `read_api_key` |
| `GET` | `/api/client/status` | `Bearer ond-...` 或 Web 会话 | 使用设备令牌时默认查询 `dt.ClientID`（若传 `client_id` 必须与 `dt.ClientID` 一致） |
| `POST` | `/api/client/revoke` | `Bearer ond-...` | 客户端主动解绑时自我吊销当前 `DeviceToken` 并断开隧道 |

#### `/login` 安全回跳（`web.go` & `login.html`）
- `GET /login?next=...` 与 `POST /login`（隐藏字段 `next`）支持登录后回跳。
- 严格校验 `next`：必须以单个 `/` 开头，不能以 `//` 或 `/\` 开头，不含控制字符与方案前缀；非法一律回退 `/`。
- 导航与引导：
  - `/device` 确认成功后展示清晰结果页：显示已绑定设备名、查看隧道链接（`/tunnels`），以及一句引导提示——「如需在 WorkBuddy 等外部应用使用此设备，请前往 [API 密钥](/keys) 创建密钥并开启「允许读取凭证」」。
  - 在 `/keys` 页（或 `/tunnels` 页）增加「已授权设备」小节，可查看设备名、应用类型、最近活跃时间并一键撤销。

---

## 4. 模块二：`dsh-web-service` 改造设计

代码目录：`/Users/tsbj/feyanggit/DHS-test/dsh-web-service`（TypeScript Cordis 插件）。

### 4.1 彻底去 WorkBuddy 耦合
- 删除 `src/workbuddy-account.ts`、`src/node-onboarding.ts`、`src/node-connection-page.ts`（或替换为新的 `src/onenat-relay.ts` 与 `src/onenat-relay-page.ts`）。
- 停止在 `src/index.ts` 启动和挂载 WorkBuddy 专属的 `NodeRuntime` / `/v1/*` 安全节点配对路由与 `nodeAllowRoot` 耦合路径（`src/node-runtime.ts` 与 `vendor/security-node` 若不再被其他模块引用，评估一并清理；注意检查 `src/onenat-tunnel.ts` 中对 `vendor/security-node/android-env.mjs` 的工具函数引用，将 Android spawn 辅助函数保留或抽至 `src/android-env.ts`）。
- 移除所有 WorkBuddy 文案、WorkBuddy 登录表单、一次性连接码（`dshnode1.*` / `wbpair1.*`）与「连接到 WorkBuddy」区块。

### 4.2 新增 `OnenatRelay` 核心服务（`src/onenat-relay.ts`）
职责：管理与 oneNat 的设备码授权、设备凭证持久化、受管隧道生命周期、状态同步和自动恢复。

#### 持久化状态
文件：`<dshHome>/dsh-web-service/onenat-relay/relay.json`（目录 0700，文件 0600，原子写 tmp + rename）：
```ts
interface RelayRecord {
  serverUrl: string          // 如 https://natpass.yikaihui.com
  clientId: string           // 稳定安装 ID（首次生成并持久化，复用已有 onenat/private.json 的 clientId 便于平滑升级）
  deviceName: string         // 用户设定的设备名称（默认 hostname()）
  owner: string              // oneNat 用户名（仅展示）
  deviceTokenSealed?: string // 经 ApiKeyStore.sealCredential 加密保存（不可用时降级明文落 0600 文件并标记）
  deviceTokenPlain?: string  // 仅当 seal 不可用时的 0600 兜底
  tunnelId?: string
  mappingId?: string
  subdomain?: string
  autoStart: boolean
}
```
- **托管 DSH API Key**：开启 Relay 绑定时，自动在 `ApiKeyStore` 创建/复用一条专属托管 Key（名称 `"oneNat Relay（自动托管）"`，不设过期时间），并自动开启 `keys.setAuthEnabled(true)`，避免公网裸奔。

#### 路由与状态机（前缀 `/onenat-relay/*`，沿用本机 GUI `local-token` 或 Admin Token 鉴权）
- `GET /onenat-relay/local-token`：仅限本机主 webserver GUI 同源获取一次性会话 `X-Relay-Setup-Token`（与原 `localGui` 防护等价）。
- `GET /onenat-relay/status`：返回聚合状态：
  - `bound`: boolean（是否已绑定 oneNat）
  - `serverUrl`, `defaultServerUrl`, `owner`, `deviceName`
  - `pendingAuth?`: `{ userCode, verificationUri, verificationUriComplete, expiresAt }`（等待授权时存在）
  - `tunnel`: `OnenatTunnelState`（安装状态、进度、运行状态、`phase`、`origin` / `publicUrl`、`releaseTag`、`error`）
  - `error?`: 最近一次操作错误
- `POST /onenat-relay/device/start`：`{ serverUrl, name? }`
  1. 校验 `serverUrl`（非回环必须 HTTPS，去掉尾斜杠）。
  2. 调用 `POST <serverUrl>/api/device/code`（`{ client_id, name, app_type: "dsh-web-service" }`）。
  3. 记录内存 `pendingAuth` 并启动后台轮询循环（按 `interval` 调 `POST <serverUrl>/api/device/token`）。
  4. 立即返回 `pendingAuth` 给前端展示设备码与跳转链接。
- **后台轮询命中 `approved` 后自动执行**：
  1. 持久化 `RelayRecord`（含密封 `device_token`、`owner`、`deviceName`、`autoStart: true`）。
  2. 确保独立 API 服务运行（`options.startService()`）。
  3. 获取/创建托管 DSH `apiKey` 并强制开启鉴权。
  4. 调 `POST <serverUrl>/api/client/bootstrap`（带 `Authorization: Bearer <device_token>`，传 `client_id`, `name`, `protocol: "https"`, `local_port`, `app_type: "dsh-web-service"`, `api_key`）。
  5. 调用 `OnenatTunnel.startManaged(...)`（自动下载/校验 `onenat-client` 并启动受管进程）。
  6. 轮询 `GET <serverUrl>/api/client/status` 直到 `online && public_url`，进入 15 秒周期状态刷新。
- `POST /onenat-relay/device/cancel`：取消进行中的设备码等待与轮询。
- `POST /onenat-relay/start`：已绑定但暂停时一键重连（重新执行 bootstrap 刷新最新本地端口与 `apiKey` + 启动客户端）。
- `POST /onenat-relay/stop`：停止 `onenat-client` 进程，标记 `autoStart: false`，保留绑定关系。
- `POST /onenat-relay/unbind`：停止客户端，尽力调用 `POST <serverUrl>/api/client/revoke`，清除本地 `RelayRecord` 与受管配置。
- `GET /onenat-relay/client/update`、`POST /onenat-relay/client/install`、`POST /onenat-relay/client/upgrade`、`GET /onenat-relay/client/logs`：复用现有 `OnenatTunnel` 的客户端安装/升级/日志能力。
- **开机自恢复（`restore()`）**：若已绑定且 `autoStart: true`，启动时自动确保独立服务在线 → 用 `device_token` 重跑 bootstrap → 启动 `onenat-client`；若收到 `401`（服务端已撤销），自动停止并清除无效令牌，UI 提示重新绑定。
- **默认 oneNat 服务地址（our call）**：预填/配置项 `defaultOnenatUrl` 默认设为 `https://natpass.yikaihui.com`（支持环境变量 `DSH_ONENAT_URL` 覆盖，用户在 UI 中随时可改为自建 oneNat 地址）。

### 4.3 配置 UI 重构设计（`src/api-keys-page.ts` + `src/onenat-relay-page.ts`）

核心原则：**简洁、分层、由基础能力自然引入扩展能力**。

#### 顶部结构
- 精简页头：标题 `DSH Web Service` + 版本号徽标；右侧仅保留最常用入口（`SWAGGER`、`GitHub`、`检查更新`），减少视觉噪声。
- **双主标签切换（Segmented Tabs）**：
  1. **`基础服务`（默认激活）**
  2. **`公网中继 · oneNat`**（已在线时标签右侧带一个小绿点）

#### Tab 1：`基础服务`（正常核心功能）
仅 3 个干净区块：
1. **服务与访问卡片**（把原来的「1. 鉴权状态」+「2. API 服务」合二为一）：
   - 第一行：状态绿点 + 运行中/已停止 + 端口与监听范围摘要 + 右侧「启动/停止」按钮与「启用鉴权」开关。
   - 第二行：当前 API 地址（本机 / 局域网）+ 一键复制。
   - 可折叠「端口与监听设置」`<details>`（修改端口、自动选端口、`127.0.0.1` vs `0.0.0.0`），平时不占高度，需要改配置时展开。
   - **底部「公网访问」引导条（从基础功能自然引出 Relay）**：
     - 未启用 Relay 时：
       > 🌐 **需要从外网安全访问？** 通过开源内网穿透平台 **oneNat** 获取专属 HTTPS 入口，无需公网 IP，也可供 WorkBuddy 等云端应用自动发现。 `[开启 oneNat Relay →]`
     - 已在线时：
       > 🟢 **oneNat Relay 已在线** `https://dsh-xxxx.onenat...` `[复制]` `[管理 →]`
2. **API Keys 卡片**：
   - 标题行带「隐藏已吊销」开关与主按钮「＋ 新建 API Key」。
   - 保持现有简洁表格与新建/复制/轮换/吊销交互（保留管理令牌安全闸门）。
3. **调用示例（默认折叠 `<details>`）**：
   - 展开后显示 Base URL、`curl` 示例与「清除本机管理令牌」。

#### Tab 2：`公网中继 · oneNat`
1. **未绑定态（引导 + 一键发起）**：
   - **oneNat 项目介绍卡**：清晰介绍 oneNat（开源、私有化可部署、端到端受管隧道、单向出站无需开防火墙端口、支持多端与 AI Agent 只读接入），附外链「了解 oneNat 项目 (GitHub) ↗」与「打开 oneNat 控制台 ↗」。
   - **3 步流程条**：`1. 生成设备码` → `2. 前往 oneNat 登录确认` → `3. 自动上线公网 HTTPS`。
   - **精简启动表单**：
     - `oneNat 服务地址`（默认预填，支持自建地址）
     - `设备名称`（可选，默认本机 hostname）
     - 主按钮：**「生成设备码并连接」**
2. **等待授权态（类 `gh auth login` 体验）**：
   - 居中高亮展示 8 位等宽大号设备码（如 `K7MP-4N9X`）+「复制设备码」。
   - 主按钮：**「打开 oneNat 确认绑定 ↗」**（直达 `verification_uri_complete` 自动带码）。
   - 实时提示「等待你在 oneNat 网页确认…（剩余 X 分 Y 秒）」+「取消」。
3. **已绑定态（状态 + 极简控制）**：
   - 顶部状态行：状态点 + 在线/连接中/已暂停 + `账号: <owner>` + `设备: <deviceName>` + 客户端版本徽标。
   - 公网 HTTPS 地址卡片（一键复制）+ 转发目标 `127.0.0.1:<port>`。
   - 操作栏：**「暂停连接 / 重新连接」**、**「打开 oneNat 控制台 ↗」**、**「解除绑定」**（带二次确认）。
   - 安装进度条（仅首次下载/升级时展示）。
   - **折叠 `<details>`「客户端维护与诊断」**：安装状态、版本、检查更新/升级/重装按钮 + 最近日志。

---

## 5. 模块三：`onenat-workbuddy-web` 改造设计

代码目录：`/Users/tsbj/feyanggit/DHS-test/onenat-workbuddy-web`。

### 5.1 移除反向注册代理与二次配对前置要求
- 移除 `src/node-onboarding.ts` 中的 WorkBuddy 代调 oneNat bootstrap/bind 逻辑，并将 `/api/me/node-onboarding/*` 路由下线（返回 `410 Gone`，提示改用 `dsh-web-service` 直连 oneNat 注册）。
- 不再需要部署环境变量 `WORKBUDDY_ONENAT_USERNAME` / `WORKBUDDY_ONENAT_PASSWORD`。
- **保留向后兼容**：`AccessCenter`、`AccessNode`、`NodeBroker` 与既有项目/智能体记录保留只读与运行时兼容，确保线上存量项目与已授权团队节点无缝继续运行。

### 5.2 多来源 oneNat 资源池（`OnenatDirectoryPool`）

核心设计：将现有单一全局 `OnenatDirectory` 封装/升级为多来源池，统一向下游（`AgentResolver`、`router`、`engine`、`monitor`、`scheduler`、`tools`）暴露兼容接口，避免全仓大面积侵入式改动。

#### 存储（落在既有 0600 `securityDb`）
1. **用户个人 oneNat 绑定**：`user-onenat:<userId>`
   ```ts
   interface UserOnenatBinding {
     userId: string
     baseUrl: string     // 若用户未填，继承平台 settings.onenat.baseUrl
     apiKey: string      // onk-... 密钥，永不向前端回传明文
     updatedAt: number
   }
   ```
2. **映射归属索引**：`onenat-mapping-sources`（`Record<string, { sourceId: string; ownerUserId?: string; updatedAt: number }>`）
   - 每次任一来源刷新 `/api/v1/resources` 时更新 `mappingId -> sourceId`（`'platform'` 或 `'user:<userId>'`）。
   - 冷启动时立即恢复索引，确保项目/任务/定时任务在进程重启后能瞬间路由到正确的 `OnenatDirectory` 实例。
   - 若同一个 `mappingId` 同时出现在 `user:<id>` 和 `platform`（例如管理员把同一个 oneNat 账号的 Key 填在两处），以 `user:<id>` 或 `platform` 稳定优先级去重，不出现重复节点。

#### 应用类型识别升级（`src/onenat.ts`）
在 `classifyKind(app, local, proto)` 中：
- 优先判断：`app?.type?.toLowerCase() === 'dsh-web-service'` → 返回 `'dsh'`。
- 向下兼容：`app?.type?.toLowerCase() === 'http-api'` 且（`app.skills` 含 `/dsh/i` 或 `app.tags` 含 `/dsh-web-service/i`）→ 返回 `'dsh'`。
- 同时扩展 `OnenatDirectory` 可选读取 `/api/v1/resources`（全量缓存，以便 `listDshEndpoints()` 返回所有 DSH 节点，同时保留非 DSH 资源作为连接器能力）。

#### 多来源解析与凭证读取
- `directoryPool.forPlatform()`：原有全局平台 `OnenatDirectory`（继续受 `ONENAT_BASE_URL` / `ONENAT_API_KEY` 与管理员设置页驱动）。
- `directoryPool.forUser(userId)`：按需懒加载/缓存该用户专属的 `OnenatDirectory`（拥有独立的凭证缓存、独立落盘文件 `onenat-cred-user-<userId>.json` 与独立 5 次/分限速桶，互不挤兑预算！）。
- 统一门面方法（供 `AgentResolver` / `engine` / `router` / `monitor` 调用）：
  - `resolveMapping(mappingId)`：按 `mappingId -> sourceId` 路由到对应 `OnenatDirectory`（未命中时按需触发对应来源刷新）。
  - `fetchMappingCredentials(mappingId, opts)`：路由到归属来源，使用对应用户的 `onk-...` 调 `GET /api/v1/mappings/:id/credentials` 获取托管的 DSH `apiKey`。
  - `listDshEndpointsForUser(actor)`：
    - 返回用户自己 `forUser(actor.userId)` 下的全部 `dsh` 端点（标记 `owned: true, source: 'user-onenat'`）；
    - 若是平台管理员，合并 `forPlatform()` 下的 `dsh` 端点；
    - 合并 `AccessCenter` 中授予该用户的历史/团队节点（按 `mappingId` 去重）。

### 5.3 免二次配对的权限与业务链路打通
1. **归属判定统一（`authorization.ts`）**：
   - `nodeOwnedBy(actor, nodeRef)` 扩展为：
     - 命中 `AccessCenter` 中 `ownerUserId === actor.userId` 的历史节点，**或者**
     - `nodeRef.kind === 'mapping'` 且该 `mappingId` 存在于 `directoryPool.forUser(actor.userId)` 发现的 `dsh` 端点中。
2. **个人节点直接可用（`router.ts` & `authorized-creation.ts`）**：
   - `GET /api/me/nodes`：直接合并返回「用户个人 oneNat 发现的 `dsh-web-service` 节点（含实时 `online`、`baseUrl`、`tunnelName`、`appName`、`engine`）」与「历史/授权的 `AccessNode`」。
   - `GET /api/resources`：非管理员不再 403，返回其有权限看到的节点资源（自己的 oneNat 资源 + 获授节点）；管理员继续看到平台资源 + 自己的个人资源。
   - `GET /api/dsh-workspaces?node=<mappingId>` & `GET /api/dsh-models?node=<mappingId>`：放开给该节点的归属用户（以及管理员、已有项目成员），经 `directoryPool` 取凭证直调 DSH 标准接口 `/api/v1/workspaces`、`/api/v1/models`。
   - `GET /api/me/nodes/:id/directories`：当节点为个人 oneNat 节点（无 `AccessNode` 安全代理）时，直接通过标准 DSH `/api/v1/workspaces` 与 `/api/v1/fs/list` 列目录（不再要求 `NodeSecurityClient` `/v1/catalog/resolve` 握手！）。
   - `POST /api/projects` & `POST /api/projects/import` & `POST /api/agents`：当目标 `dshRef` 满足 `nodeOwnedBy(actor, dshRef)` 时，允许普通用户直接在其自有 oneNat `dsh-web-service` 节点上创建/导入项目和创建智能体，无需管理员审批，也无需 `AccessNode` 配对记录。
   - **项目共享协作（ADR-0003）**：用户 A 将建在自己 oneNat 节点上的项目共享给用户 B 后，用户 B 在项目内发消息/协作时，`AgentResolver.resolveRef` 经 `mappingId -> sourceId` 使用服务端托管的用户 A 的 `OnenatDirectory` 解析入口与 DSH `apiKey` 派发任务；用户 B 永远无法读取用户 A 的 `oneNat API Key` 或浏览该项目之外的节点目录。

### 5.4 WorkBuddy 用户绑定 oneNat API Key 接口与 UI
- **新增个人接口**（所有已登录用户可用）：
  - `GET /api/me/onenat`：返回个人绑定状态（`configured`, `baseUrl`, `platformBaseUrl`, `apiKeyMasked`, `dshCount`, `onlineCount`, `credWarning?`）。
  - `PUT /api/me/onenat`：提交 `{ baseUrl?, apiKey }`。保存前立即调用 `<baseUrl>/api/v1/resources` 校验连通性与 Key 有效性；若发现至少一个 `dsh` 映射，自动试探一次 `/api/v1/mappings/:id/credentials`：若返回 `403`（未开启「允许读取凭证」），仍允许保存但返回明确提示 `credWarning` 指导用户去 oneNat 后台一键开启。
  - `POST /api/me/onenat/refresh`：立即强制刷新个人资源并探测 DSH 引擎信息。
  - `DELETE /api/me/onenat`：解除个人 oneNat 绑定并清理缓存及落盘凭证。
- **UI 更新（`src/access-ui.ts` & `src/web-ui.ts`）**：
  - 在 `/access` 页的「添加节点」区域（替换原「在目标机器上登录 WorkBuddy / 粘贴连接信息」卡片）提供简洁的 **「接入我的 oneNat 节点」** 卡片：
    - 简明两步引导：① 在本机 `dsh-web-service` →「公网中继 · oneNat」用设备码绑定到 oneNat；② 打开 oneNat 控制台「API 密钥」页面创建密钥并开启「允许读取凭证」，粘贴到下方。
    - 表单：oneNat 服务地址（默认继承平台地址，可折叠/自定义）+ oneNat API Key（密码输入框）+ 「保存并同步」按钮。
    - 已绑定后展示：当前连接的 oneNat 地址、脱敏 Key、同步到的 `dsh-web-service` 节点列表（在线状态 + 引擎标识 + 「立即刷新」/「更换 Key」/「解绑」）。
    - 若检测到 `credWarning`（403），显示醒目黄色提示条附直达 `<baseUrl>/keys` 链接。
  - 在工作台主界面（`web-ui.ts`）的节点下拉/导入项目入口：未绑定节点时直接引导至「绑定 oneNat API Key」弹窗或 `/access` 页面。

---

## 6. 安全与边界清单

1. **oneNat Device Token 隔离**：`ond-...` 仅保存 SHA-256 哈希，绑定 `(OwnerID, ClientID)`，不能访问其他隧道、用户管理、API Key 管理或 `/api/v1/*`。
2. **oneNat `/login?next=` 防开放重定向**：只接受以单个 `/` 开头且非 `//` 的站内相对路径。
3. **防暴力猜码与 DoS**：`/api/device/code` IP 限流 + pending 表容量上限；`/device` 输码校验限流；`user_code` 10 分钟过期且单次消费即作废。
4. **DSH 自动开启鉴权**：`dsh-web-service` 启用 oneNat Relay 时强制开启本地 API Key 鉴权并使用 256 位随机托管 Key，防止公网端口无鉴权暴露。
5. **WorkBuddy 个人 Key 隔离与防 SSRF**：个人 `apiKey` 仅服务端持用、绝不回传浏览器；用户自定义 `baseUrl` 校验非回环必须 HTTPS（并复用现有 `ssrf-guard.ts` 拦截内网/云元数据地址，除非开启 `WORKBUDDY_ALLOW_PRIVATE_DIRECT=1`）。
6. **多用户凭证限速不互踩**：`OnenatDirectoryPool` 为每个用户维护独立的 `OnenatDirectory`、独立落盘凭证缓存和独立限速窗口，避免单用户刷爆全局 5 次/分限额。

---

## 7. 留给实施阶段决定的细节（Left to Builder）

以下实现细节可在规划与编码阶段按各仓既有规范敲定，不影响架构契约：
- Go 单元测试与 E2E 测试（扩展 `onenat` 的 `client_api_test.go` / 新增 `device_auth_test.go`、`test-dashboard-e2e.sh`）。
- TypeScript 单元测试与集成测试（`dsh-web-service` 的 Relay 状态机与 UI 渲染测试；`onenat-workbuddy-web` 的 `OnenatDirectoryPool`、多用户隔离、项目导入/创建与旧节点兼容测试）。
- `dsh-web-service` CSS 样式细节（沿用现有 `HARNESS_TOKENS_CSS` / `HARNESS_PRIMITIVES_CSS` 变量体系，兼容暗色主题与 GUI `data-embed` 侧边栏模式）。
- 两台目标服务器的具体部署与滚动升级顺序：
  1. 先升级部署 `onenat`（`root@106.12.157.35`）——向下兼容旧客户端，同时开放 Device Flow 与 `dsh-web-service` 应用类型；
  2. 再升级部署 `onenat-workbuddy-web`（`root@oneapi.sooncore.com`）——启用个人 oneNat Key 绑定与 `OnenatDirectoryPool`；
  3. 同步发布新版 `dsh-web-service`（打包 `.tgz` / 构建 `lib/`）并做端到端真机闭环验证。

> **备注（部署环境连通性）**：方案调研时 `ssh root@oneapi.sooncore.com` 正常可达（运行 `crewmate-workbuddy.service`），`ssh root@106.12.157.35` 22 端口超时（可能需走特定网络/VPN 或端口），正式部署前需确认 `106.12.157.35` 的访问方式以及线上 oneNat 默认公网域名（当前方案按 `onenat-skill.md` 暂记为 `https://natpass.yikaihui.com`）。
