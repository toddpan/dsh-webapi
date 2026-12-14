# dsh-web-service (`dsh-webapi`)

<p align="center">
  <strong>Expose DeepSeek Harness (DSH) over HTTP (REST / SSE / OpenAI API) — with built-in oneNat public relay.</strong>
</p>

<p align="center">
  <strong>English</strong> | <a href="README.zh.md">简体中文</a>
</p>

<p align="center">
  <a href="https://dsh-plugin.org/plugins/toddpan/dsh-webapi"><img src="https://dsh-plugin.org/badges/listed.svg" alt="Listed on dsh-plugin.org"></a>
  <a href="https://github.com/toddpan/dsh-webapi/releases"><img src="https://img.shields.io/github/v/release/toddpan/dsh-webapi?color=blue&label=Release" alt="Release"></a>
  <a href="https://www.npmjs.com/package/dsh-web-service"><img src="https://img.shields.io/npm/v/dsh-web-service?color=cb3837" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-BSD--3--Clause-green" alt="License"></a>
</p>

---

**dsh-web-service** is a zero-dependency [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) plugin that turns any local or headless DSH instance into a full-featured HTTP service:

- **80+ REST & SSE endpoints** — workspaces, sessions (streaming, history, stats, todos, cancel, system prompts), models, settings, skills, plugins, and filesystem/resumable file uploads.
- **OpenAI-compatible `/chat/completions`** — drop into existing OpenAI SDKs, gateways, and automation pipelines without code changes.
- **Independent fixed-port service** — decoupled from DSH's shifting host port; start/stop and switch `127.0.0.1` (local) / `0.0.0.0` (LAN) live without restarting DSH.
- **Zero-friction Settings UI & offline Swagger** — integrated into the DSH sidebar with native theme sync, automatic local DSH GUI authentication (no manual token copy-pasting on localhost), multi-key management, and self-hosted Swagger UI (`/api/v1/docs/reference`).
- **Built-in oneNat Relay (optional)** — publish your DSH node to the internet with a `gh auth login`-style device code (in the Web UI or via the headless `dsh-onenat login` CLI), getting a stable public HTTPS API URL like `https://<node>.natpass.yikaihui.com/api/v1`.
- **Built-in AI SKILL** — ships `skills/dsh-web-service/SKILL.md` so other AI agents know how to drive the API.

---

## Ecosystem: How the 3 Projects Work Together

`dsh-web-service` is the **node / provider plugin** in a 3-project open-source ecosystem:

```text
                    ┌───────────────────────────────────────────┐
                    │                  oneNat                   │
                    │      https://github.com/toddpan/onenat    │
                    │  • Reverse TLS tunnels & HTTPS subdomains │
                    │  • Device Authorization Flow (/device)    │
                    │  • Multi-user Dashboard & Resource Dir    │
                    │  • Read-only API Keys (onk-...) & SKILLs  │
                    └─────────────▲─────────────────┬───────────┘
                                  │                 │
         1. Publish local DSH     │                 │  2. Discover & invoke
            (Device Code / CLI)   │                 │     (1-click login / onk- key)
                                  │                 ▼
     ┌────────────────────────────┴─┐    ┌────────────────────────────────┐
     │ dsh-web-service (this repo)  │    │           dsh-onenat           │
     │ github.com/toddpan/dsh-webapi│    │ github.com/toddpan/dsh-onenat  │
     │  • Runs on target machines   │◄───│  • Runs in your local DSH      │
     │  • Exposes DSH REST / SSE /  │    │  • Native @subagent & @resource│
     │    OpenAI API + Settings UI  │    │    mentions inside DSH chat    │
     │  • Built-in oneNat Relay     │    │  • Calls remote DSH & SSH      │
     └──────────────────────────────┘    └────────────────────────────────┘
```

| Project | Role | Repository |
|---|---|---|
| **oneNat** | Self-hostable reverse-tunnel server, HTTPS relay, device authorization, and resource directory | [toddpan/onenat](https://github.com/toddpan/onenat) |
| **dsh-web-service** *(you are here)* | DSH plugin that exposes a DSH instance over HTTP (REST / SSE / OpenAI API) and publishes it to oneNat | [toddpan/dsh-webapi](https://github.com/toddpan/dsh-webapi) |
| **dsh-onenat** | DSH plugin that connects to oneNat and lets you `@` remote DSH sub-agents and tunnel resources inside DSH chat | [toddpan/dsh-onenat](https://github.com/toddpan/dsh-onenat) |

> **oneNat Relay is completely optional.** You can use `dsh-web-service` purely on `127.0.0.1` or your LAN without ever connecting to oneNat.

---

## Install

Requires DSH `0.1.0`–`0.3.x`.

### Option 1: Prebuilt release tarball (recommended — zero build step)

```bash
dsh plugin --profile web add \
  https://github.com/toddpan/dsh-webapi/releases/latest/download/dsh-web-service.tgz
```

Or install from npm:

```bash
dsh plugin --profile web add dsh-web-service
```

> **DSH Desktop:** Install from **Settings → Plugins → Install Plugin** using `dsh-web-service` or the release `.tgz` URL, then restart DSH Desktop.
> **Upgrading an existing install:** Pin a versioned release tarball (e.g. `.../releases/download/v0.10.1/dsh-web-service-0.10.1.tgz`) or `dsh-web-service@latest` so package manager caches do not reuse an older tarball.

Verify the service is running:

```bash
curl -s http://127.0.0.1:3080/api/v1/system/status
```

### Option 2: Install from GitHub or build from source

```bash
# Direct from GitHub (pre-built lib/ is committed)
dsh plugin --profile web add github:toddpan/dsh-webapi

# Or build locally with a DSH checkout
git clone https://github.com/toddpan/dsh-webapi && cd dsh-webapi
DSH_CHECKOUT=/path/to/deepseek-harness bash scripts/build.sh
dsh plugin --profile web add "$PWD"
```

---

## Quick Start

### 1. Local & LAN API Service

Open **API Service** in the DSH sidebar (or visit `http://127.0.0.1:<port>/api/v1/settings/api-keys`):

1. **Instant local access** — when opened from your local DSH Desktop / DSH Web main port, the settings page authenticates automatically over a loopback same-origin ephemeral session token (no manual `cat admin-token` needed).
2. **Independent fixed port** — first install automatically allocates a stable port starting at `31800` (defaults to `127.0.0.1`, switchable to `0.0.0.0` for LAN).
3. **API Keys & Auth** — create random (256-bit `dsk_...`) or custom API keys, toggle authentication on/off, rotate or revoke keys at any time.
4. **Interactive Docs** — click **SWAGGER** in the header (or open `/api/v1/docs/reference`) to test any endpoint offline.

```bash
curl -H "Authorization: Bearer <your-api-key>" \
  http://127.0.0.1:31800/api/v1/system/status
```

---

### 2. Publish to the Internet via oneNat Relay

#### Desktop / Web UI
1. In the **API Service** settings page, switch to the **Public Relay · oneNat** tab (or click **Enable Public Relay →**).
2. Enter your [oneNat](https://github.com/toddpan/onenat) server URL (official or self-hosted HTTPS) and optional device name.
3. Click **Generate Device Code & Connect**, open the link in your browser, sign in to oneNat, and confirm the 8-character code (`XXXX-XXXX`).
4. Done! The plugin automatically enables API auth, downloads & verifies the oneNat tunnel client, brings the encrypted tunnel online, and displays your **Public API URL** (`https://<node>.<domain>/api/v1`) directly inside **API Service & Access**.

#### Headless Linux Server CLI (`dsh-onenat`)
For remote servers without a desktop browser, `dsh-web-service` ships the `dsh-onenat` CLI:

```bash
# Start device authorization (prints 8-char code + URL, polls until confirmed & online)
dsh-onenat login --name my-gpu-server

# Check DSH & oneNat relay status
dsh-onenat status

# View tunnel client logs / unbind
dsh-onenat logs
dsh-onenat logout
```

Once bound, your node is registered in oneNat as `app_type: "dsh-web-service"` and can be discovered automatically by **[dsh-onenat](https://github.com/toddpan/dsh-onenat)** or any platform holding your read-only oneNat API key (`onk-...`).

---

## Key API Endpoints (Prefix `/api/v1`)

| Area | Example Routes |
|---|---|
| System & Docs | `GET /system/status`, `GET /ping`, `GET /docs`, `GET /docs/reference`, `GET /openapi.json` |
| Workspaces | `GET/POST /workspaces`, `GET/DELETE /workspaces/:id` |
| Sessions & Streaming | `GET/POST /sessions`, `POST /sessions/:id/prompt`, `POST /sessions/:id/prompt-stream` (SSE), `POST /sessions/:id/cancel`, `GET/PUT /sessions/:id/system-prompt` |
| OpenAI Compatible | `POST /chat/completions` (streaming & non-streaming), `GET /models` |
| Files & Filesystem | `GET /fs/list`, `GET /fs/download`, `POST /fs/upload`, `POST /fs/mkdir`, `DELETE /fs/remove`, resumable `/files/resumable/*` |
| Skills & Plugins | `GET /skills`, `GET /plugins`, `GET /presets` |
| Admin (Local/Token) | `GET/POST /api-keys`, `PUT /api-keys/auth`, `GET/POST /api-keys/service/*`, `GET/POST /onenat-relay/*` |

Full interactive schema: `GET /api/v1/openapi.json` and `GET /api/v1/docs/reference`.

---

## Configuration

All fields are optional in your DSH profile patch (`cordis.patch.yml`):

| Field | Default | Description |
|---|---|---|
| `pathPrefix` | `/api/v1` | HTTP route prefix |
| `apiKey` | `''` | Legacy static key (if set, forces auth on); prefer managing keys in the Settings UI |
| `standalonePort` | `0` | Initial independent port on first install (`0` = auto-pick from `31800`) |
| `standaloneBindIp` | `127.0.0.1` | Initial bind range (`127.0.0.1` local only or `0.0.0.0` LAN) |
| `cors` | `true` | Enable CORS headers for data-plane endpoints |
| `defaultCwd` | `''` | Default working directory (`process.cwd()` when empty) |
| `maxUploadBytes` | `2 GiB` | Single-request upload cap |
| `adminRemoteAccess` | `false` | Allow non-loopback admin API access (loopback-only by default) |
| `defaultOnenatUrl` | `https://natpass.yikaihui.com` | Default oneNat server URL shown in the Relay tab |
| `maxSystemPromptLength` | `65536` | Max characters for session-level `systemPrompt` |

---

## Security Model

- **Separated Data Plane vs. Admin Plane**:
  - **Data plane** (`/sessions`, `/fs`, `/chat/completions`, …): authenticated by **API Keys** (`Authorization: Bearer <key>` or `X-API-Key: <key>`).
  - **Admin plane** (`/api-keys*`, `/onenat-relay*`, `/model-config/*`): authenticated by either:
    1. An in-memory ephemeral **local GUI session token** (strictly limited to direct loopback requests on the DSH host main port, same-origin, non-proxied — never valid on the standalone API port, LAN, or oneNat tunnel), **or**
    2. The persistent **Admin Token** at `<DSH_HOME>/dsh-web-service/admin-token` (`0600`) for CLI, standalone port, or explicitly enabled remote management.
- **Encrypted-at-rest credentials**: API keys store `sha256` hashes plus AES-256-GCM sealed ciphertexts (HKDF-derived from `admin-token`), and oneNat device tokens (`ond-...`) are likewise sealed on disk (`0600`).
- **Fail-closed key store**: Corrupted `api-keys.json` never relaxes authentication and automatically recovers from `.bak`.
- **Verified tunnel binaries**: oneNat client binaries are downloaded from GitHub Releases and verified against `checksums.txt` SHA-256 before execution.

---

## Development & Tests

```bash
DSH_CHECKOUT=/path/to/deepseek-harness bash scripts/build.sh
node --test scripts/test-onenat-relay.mjs scripts/test-onenat-tunnel.mjs scripts/test-openapi-fs.mjs scripts/test-session-model.mjs
node scripts/smoke-api-keys.mjs
node scripts/smoke-service-port.mjs
```

## License

[BSD-3-Clause](LICENSE)
