# dsh-web-service (`dsh-webapi`)

<p align="center">
  <strong>将 DeepSeek Harness (DSH) 开放为标准 HTTP（REST / SSE / OpenAI 兼容）服务，并内置 oneNat 公网中继。</strong>
</p>

<p align="center">
  <a href="README.md">English</a> | <strong>简体中文</strong>
</p>

<p align="center">
  <a href="https://dsh-plugin.org/plugins/toddpan/dsh-webapi"><img src="https://dsh-plugin.org/badges/listed.svg" alt="Listed on dsh-plugin.org"></a>
  <a href="https://github.com/toddpan/dsh-webapi/releases"><img src="https://img.shields.io/github/v/release/toddpan/dsh-webapi?color=blue&label=Release" alt="Release"></a>
  <a href="https://www.npmjs.com/package/dsh-web-service"><img src="https://img.shields.io/npm/v/dsh-web-service?color=cb3837" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-BSD--3--Clause-green" alt="License"></a>
</p>

---

**dsh-web-service** 是一款零外部依赖的 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 插件，可将任意本机或无桌面服务器上的 DSH 实例变成完整的 HTTP 服务：

- **80+ REST 与 SSE 接口**：覆盖工作区、会话（流式输出、历史、统计、待办、中止、会话级系统提示词）、模型、设置、技能、插件以及文件系统与断点续传上传。
- **OpenAI 兼容 `/chat/completions`**：现有 OpenAI SDK、网关与自动化脚本无需改动即可直连 DSH。
- **独立固定端口服务**：与 DSH 每次启动都会漂移的主端口解耦；可在设置页即时启停，并随时在 `127.0.0.1`（仅本机）与 `0.0.0.0`（局域网）之间切换，无需重启 DSH。
- **简洁零门槛配置页与离线 Swagger**：深度融入 DSH 侧边栏与亮/暗主题；本机 DSH 界面打开即自动完成安全会话认证（无需手工复制粘贴 `admin-token`），支持多 API Key 管理与内置离线 Swagger 调试（`/api/v1/docs/reference`）。
- **内置 oneNat 公网中继（可选）**：支持类 GitHub `gh auth login` 设备码一键绑定（Web 界面或无桌面终端 `dsh-onenat login`），自动获得专属公网 HTTPS API 地址（如 `https://<node>.natpass.yikaihui.com/api/v1`），并直接展示在「API 服务与访问」卡片中。
- **内置 AI SKILL**：自带 `skills/dsh-web-service/SKILL.md`，教会其他 AI Agent 直接调用本 API。

---

## 三项目生态关系（如何配合使用）

`dsh-web-service` 是三项目开源生态中的**服务端 / 节点侧插件**：

```text
                    ┌───────────────────────────────────────────┐
                    │                  oneNat                   │
                    │      https://github.com/toddpan/onenat    │
                    │  • TLS 反向隧道 & 泛域名 HTTPS 中继         │
                    │  • 设备码授权中心（/device）                │
                    │  • 多用户控制台 & 实时资源目录              │
                    │  • 只读 API Key（onk-...）& AI SKILL       │
                    └─────────────▲─────────────────┬───────────┘
                                  │                 │
         1. 发布本机 DSH 节点      │                 │  2. 发现与调用资源
            （设备码 / CLI 绑定）   │                 │     （一键登录 / onk- 密钥）
                                  │                 ▼
     ┌────────────────────────────┴─┐    ┌────────────────────────────────┐
     │ dsh-web-service （本仓库）    │    │           dsh-onenat           │
     │ github.com/toddpan/dsh-webapi│    │ github.com/toddpan/dsh-onenat  │
     │  • 安装在被控 / 服务器 DSH 上 │◄───│  • 安装在你日常使用的 DSH 上    │
     │  • 将 DSH 开放为 REST / SSE / │    │  • 对话框原生 @子智能体 / @资源 │
     │    OpenAI API + 图形配置页    │    │  • 实时解析入口，派发远程任务    │
     │  • 内置 oneNat 公网中继       │    │    与调用远程 SSH/HTTP 资源      │
     └──────────────────────────────┘    └────────────────────────────────┘
```

| 项目 | 定位与职责 | 开源仓库 |
|---|---|---|
| **oneNat** | 可自建的内网穿透服务端、公网 HTTPS 中继、设备授权中心与资源目录 | [toddpan/onenat](https://github.com/toddpan/onenat) |
| **dsh-web-service** *(当前项目)* | DSH 插件：将本机或无桌面服务器的 DSH 暴露为 REST / SSE / OpenAI 兼容 API，并一键发布到 oneNat | [toddpan/dsh-webapi](https://github.com/toddpan/dsh-webapi) |
| **dsh-onenat** | DSH 插件：连接 oneNat，在 DSH 原生聊天框中直接 `@` 远程 DSH 子智能体与内网资源 | [toddpan/dsh-onenat](https://github.com/toddpan/dsh-onenat) |

> **oneNat 公网中继完全可选。** 如果你只需要本机或局域网 HTTP API，直接停留在「基础服务」页即可，无需绑定 oneNat。

---

## 安装

兼容 DSH `0.1.0`–`0.2.x`。

### 方式一：预构建发布包（推荐，免编译）

```bash
dsh plugin --profile web add \
  https://github.com/toddpan/dsh-webapi/releases/latest/download/dsh-web-service.tgz
```

或从 npm 安装：

```bash
dsh plugin --profile web add dsh-web-service
```

> **DSH Desktop 桌面版**：请在 **设置 → 插件 → 安装插件** 中输入 `dsh-web-service` 或 Release `.tgz` 链接安装，装完重启 DSH Desktop。
> **升级已有安装**：建议指定带版本号的资产链接（例如 `.../releases/download/v0.10.1/dsh-web-service-0.10.1.tgz`）或 `dsh-web-service@latest`，避免包管理器复用旧缓存。

验证运行状态：

```bash
curl -s http://127.0.0.1:3080/api/v1/system/status
```

### 方式二：GitHub 直装或源码编译

```bash
# 从 GitHub 直接安装（仓库已提交预编译 lib/）
dsh plugin --profile web add github:toddpan/dsh-webapi

# 或本地源码构建
git clone https://github.com/toddpan/dsh-webapi && cd dsh-webapi
DSH_CHECKOUT=/path/to/deepseek-harness bash scripts/build.sh
dsh plugin --profile web add "$PWD"
```

---

## 快速上手

### 1. 本机与局域网 API 服务

在 DSH 侧边栏打开 **API 服务**（或浏览器访问 `http://127.0.0.1:<端口>/api/v1/settings/api-keys`）：

1. **本机开箱即用**：通过本机 DSH Desktop / DSH Web 主端口打开设置页时，自动使用进程内同源临时令牌鉴权，**无需手工执行 `cat admin-token`**。
2. **独立固定端口**：首次安装自动从 `31800` 起分配固定端口（默认仅本机 `127.0.0.1`，可在「端口与监听范围设置」中切换为局域网 `0.0.0.0`）。
3. **API Key 与鉴权**：支持随机生成（256 位 `dsk_...`）或自定义 Key，一键开启/关闭鉴权、复制、轮换与吊销。
4. **离线 Swagger 调试**：点击页头 **SWAGGER**（或访问 `/api/v1/docs/reference`），无需公网 CDN 即可在线调试全部接口。

```bash
curl -H "Authorization: Bearer <你的 API Key>" \
  http://127.0.0.1:31800/api/v1/system/status
```

---

### 2. 开启 oneNat 公网中继（外网访问与自动发现）

#### 桌面端 / Web 设置页
1. 在 **API 服务** 设置页切换到 **公网中继 · oneNat** 标签（或点击基础页里的 **开启公网中继 →**）。
2. 确认 [oneNat](https://github.com/toddpan/onenat) 服务地址（官方或自建 HTTPS）与可选设备名称。
3. 点击 **生成设备码并连接**，在浏览器打开授权页登录 oneNat 并确认 8 位设备码（`XXXX-XXXX`）。
4. 绑定成功后，本机自动开启 API 鉴权、下载校验 oneNat 客户端并拉起加密隧道；**基础服务页的「API 服务与访问」卡片会自动展示完整公网 API 地址**（如 `https://<node>.natpass.yikaihui.com/api/v1`），可直接一键复制或生成公网 `curl` 示例。

#### 无桌面 Linux 服务器终端 CLI（`dsh-onenat`）
对于没有桌面浏览器的远程服务器，插件内置了 `dsh-onenat` 命令行工具：

```bash
# 发起设备码授权（终端输出 8 位码和链接，手机或本机浏览器打开确认后自动上线）
dsh-onenat login --name my-gpu-server

# 查看 DSH 与 oneNat 中继状态
dsh-onenat status

# 查看隧道日志 / 解除绑定
dsh-onenat logs
dsh-onenat logout
```

绑定完成后，该节点会以 `app_type: "dsh-web-service"` 自动注册到你的 oneNat 账号下，**[dsh-onenat](https://github.com/toddpan/dsh-onenat)** 或任意持有只读 oneNat API Key（`onk-...`）的平台均可自动发现并调用。

---

## 核心 API 路由（前缀 `/api/v1`）

| 模块 | 典型接口 |
|---|---|
| 系统与文档 | `GET /system/status`、`GET /ping`、`GET /docs`、`GET /docs/reference`、`GET /openapi.json` |
| 工作区 | `GET/POST /workspaces`、`GET/DELETE /workspaces/:id` |
| 会话与流式 | `GET/POST /sessions`、`POST /sessions/:id/prompt`、`POST /sessions/:id/prompt-stream` (SSE)、`POST /sessions/:id/cancel`、`GET/PUT /sessions/:id/system-prompt` |
| OpenAI 兼容 | `POST /chat/completions`（流式/非流式）、`GET /models` |
| 文件与目录 | `GET /fs/list`、`GET /fs/download`、`POST /fs/upload`、`POST /fs/mkdir`、`DELETE /fs/remove`、分片续传 `/files/resumable/*` |
| 技能与插件 | `GET /skills`、`GET /plugins`、`GET /presets` |
| 管理面 | `GET/POST /api-keys`、`PUT /api-keys/auth`、`GET/POST /api-keys/service/*`、`GET/POST /onenat-relay/*` |

完整接口定义见实时 `/api/v1/openapi.json` 与 `/api/v1/docs/reference`。

---

## 插件配置（`cordis.patch.yml`）

所有配置项均可选：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `pathPrefix` | `/api/v1` | HTTP 路由前缀 |
| `apiKey` | `''` | 兼容旧版静态单 Key（非空时强制开启鉴权）；推荐在设置页管理多 Key |
| `standalonePort` | `0` | 首次安装初始端口（`0` 表示从 `31800` 自动分配） |
| `standaloneBindIp` | `127.0.0.1` | 首次安装监听范围（`127.0.0.1` 仅本机 / `0.0.0.0` 局域网） |
| `cors` | `true` | 数据面是否允许跨域 |
| `defaultCwd` | `''` | 默认工作目录（留空为 `process.cwd()`） |
| `maxUploadBytes` | `2 GiB` | 单请求文件上传上限 |
| `adminRemoteAccess` | `false` | 是否允许非回环地址访问管理接口（默认仅本机） |
| `defaultOnenatUrl` | `https://natpass.yikaihui.com` | 中继页默认预填的 oneNat 服务地址 |
| `maxSystemPromptLength` | `65536` | 会话级 `systemPrompt` 最大字符数 |

---

## 安全模型

- **数据面与管理面严格隔离**：
  - **数据面**（`/sessions`、`/fs`、`/chat/completions` 等）：使用 **API Key** 鉴权（`Authorization: Bearer <key>` 或 `X-API-Key: <key>`）。
  - **管理面**（`/api-keys*`、`/onenat-relay*`、`/model-config/*`）：支持两种鉴权方式：
    1. **本机 DSH GUI 临时会话令牌**（仅限本机回环直连 DSH 主端口且同源、无反代头；在独立端口、局域网或 oneNat 公网隧道上均不可用）；
    2. **持久化管理令牌**（`<DSH_HOME>/dsh-web-service/admin-token`，权限 `0600`），供终端 CLI、独立端口或显式放开的远程管理使用。
- **凭据落盘加密**：API Key 同时保存 `sha256` 哈希与 AES-256-GCM 密文（密钥由 `admin-token` 经 HKDF 派生）；oneNat 设备令牌（`ond-...`）同样加密落盘（`0600`）。
- **损坏安全降级（Fail-closed）**：`api-keys.json` 损坏时绝不放松鉴权，并自动从 `.bak` 恢复有效记录。
- **客户端二进制完整性校验**：oneNat 隧道客户端从 GitHub Release 下载后经 `checksums.txt` SHA-256 校验通过才允许落盘执行。

---

## 开发与测试

```bash
DSH_CHECKOUT=/path/to/deepseek-harness bash scripts/build.sh
node --test scripts/test-onenat-relay.mjs scripts/test-onenat-tunnel.mjs scripts/test-openapi-fs.mjs scripts/test-session-model.mjs
node scripts/smoke-api-keys.mjs
node scripts/smoke-service-port.mjs
```

## 开源许可证

[BSD-3-Clause](LICENSE)
