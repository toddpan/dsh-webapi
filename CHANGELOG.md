# Changelog

## 0.11.2 — 2027-01-01

- **Plugin rename & neutral wording**: plugin display title is now "DSH Web Service & Relay Connection" (en + zh-CN); descriptions no longer reference the former host platform brand and instead describe the ONENAT relay tunnel and node pairing capabilities generically (remote orchestration platform / 控制面).
- **Docs & comment cleanup**: removed user-facing platform-brand wording from `src/` code comments, the model-node bridge OpenAPI description (`src/openapi.ts`), `docs/node-onboarding.zh.md`, `docs/session-system-prompt.zh.md`, and `skills/dsh-web-service-update/SKILL.md`. No runtime protocol, environment variable, or on-disk filename changed.
- **Backward compatibility kept**: `WORKBUDDY_MODEL_NODE_HOME`, `.workbuddy-model-node` home directory, `x-workbuddy-node-id` protocol header, and `node-connection/workbuddy-account.json` storage path remain unchanged so existing deployments keep working.

## 0.11.1 — 2027-01-01

- **Fix: DSH 升级不再被插件管理器拦截**：移除 `peerDependencies` 中的 `@deepseek-ai/dsh-host-webserver` 与 `@deepseek-ai/dsh-tools` 逐版本枚举区间（Cordis 运行时由 DSH 宿主提供，无需在插件侧声明 DSH 包对等版本）。DSH 插件管理器的兼容性检查（`app-boot/plugin-compatibility.ts`）仅校验 `engines.dsh`（无则逐个校验 `@deepseek-ai/dsh` / `@deepseek-ai/dsh-*` peer，`semver.satisfies(runtime, range, { includePrerelease: true })`），其余 peer 一律跳过——移除后对任意 DSH 版本（0.3.5 / 0.4.0-rc.2 / 0.4.0 / 0.5.0-rc.1 / 1.0.0 实测矩阵全 PASS）永不再触发「新版本需要更新 DSH」。保留 `@deepseek-ai/cordis` / `@deepseek-ai/schemastery` peer（不参与该检查）。

## 0.11.0 — 2026-12-16

- **File operations v2 contract extension (`src/fs-ops.ts`, `src/openapi.ts`)**: 13 new AI-agent file endpoints under `/api/v1/fs/*` — move / copy / rename (atomic, final path returned), stat (size/mtime/ctime/symlink/sha256/ETag), tree (depth/glob/type/since filters + cursor paging), edit (search+replace, UTF-8 only), patch (unified diff with atomic context validation), append (log-style writes), write (If-Match ETag optimistic concurrency), batch (move/copy/delete with per-item structured results), archive (server-side zip / tar.gz), head/tail (binary-safe slice reads). All writes support `Idempotency-Key` retry and most support `dryRun` preview. `/fs/download` now supports `?offset=&length=` and `Range` header byte-range reads (206/416). Soft-delete (recycle bin) is documented as an optional future item.
- **Tests (`scripts/test-fs-v2.mjs`, `scripts/test-openapi-fs.mjs`)**: new `npm run test:fs-v2` end-to-end suite on the real filesystem; `test:openapi-fs` extended to cover the new endpoint declarations and route/spec cross-checks.
- **Contract**: `web-service-contract` gains `fs-v2` route class + `suites/fs-v2.check.mjs` capability-probe suite (siblings may adopt incrementally); `docs/INTERFACE-CONTRACT.md` §2 + §3.8 updated.


## 0.10.4 — 2026-12-15

- **Fix: `/models` DSH `0.3.x` compatibility (`src/models.ts`, `lib/models.js`)**: when `sessionController.modelCatalog()` is unavailable on DSH 0.3.x, fall back to probing `modelController.catalog()` directly — this avoids returning provider routing names as if they were model IDs.

## 0.10.3 — 2026-12-14

- **DSH `0.3.x` compatibility**: widened `peerDependencies` for `@deepseek-ai/dsh-host-webserver` and `@deepseek-ai/dsh-tools` to include `>=0.3.0-0 <0.4.0-0` (verified live on DSH Desktop `0.3.0-rc.1`).

## 0.10.2 — 2026-12-14

Zero-friction local Settings UI, prominent Public Relay API URL display, and bilingual README rewrite:

- **Automatic local DSH GUI session (`src/api-keys.ts`, `src/onenat-relay.ts`, `src/index.ts`)**: `/api-keys*` now accepts the verified ephemeral local GUI session token (`X-Relay-Setup-Token`, strictly limited to direct loopback requests on DSH host `mainPort`, same-origin, rejecting any `X-Forwarded-For`/`X-Real-IP`/`Forwarded` proxy headers). Opening **API Service** in local DSH Desktop / Web no longer requires manually pasting `cat admin-token`, while standalone port, LAN, tunnel, and CLI administration remain protected by `admin-token`.
- **Simplified Settings UI (`src/api-keys-page.ts`, `src/onenat-relay-page.ts`)**:
  - When bound to oneNat Relay, displays the complete **Public API URL** (e.g. `https://<node>.natpass.yikaihui.com/api/v1`) directly inside **API Service & Access** with 1-click Copy and Relay shortcut.
  - Updates the collapsible `curl` quick-start example to automatically use the Public API URL when online, removes the redundant Base URL card and legacy "清除本机管理令牌" button (fixing leftover `clearNodeTicket` / `loadNodeConnection` calls), and shows a subtle remote-session logout bar only when authenticated via manual `admin-token`.
- **Documentation (`README.md`, `README.zh.md`)**: completely rewritten in English and Chinese with the 3-project ecosystem architecture (`oneNat` ↔ `dsh-web-service` ↔ `dsh-onenat`).

## 0.10.1 — 2026-12-14

Headless Linux server authorization CLI (`dsh-onenat`) & zero-downtime legacy `clientId` migration:

- **Headless CLI (`src/onenat-cli.ts`, bin `dsh-onenat`)**: brings a `gh auth login`-style terminal flow (`dsh-onenat login | status | logout | logs`) for servers without a desktop browser. Automatically uses live hot-bind against the running local DSH service (via `service-settings.json` + `admin-token`, no SSH port-forwarding or restart required), or falls back to offline pre-bind writing `onenat-relay/relay.json` when DSH is not yet running. Supports `--server`, `--name`, `--port`, `--dsh-home`, and `--json`.
- **Seamless legacy migration (`src/onenat-relay.ts`)**: on first load, automatically inherits `clientId` and cached `onenat-client` binary from legacy `~/.dsh/dsh-web-service/node-connection/onenat/`, preserving the existing oneNat tunnel/mapping ID and public HTTPS domain across `0.9.x → 0.10.1` upgrades.
- **Startup hint**: prints a single-line hint pointing headless operators to `dsh-onenat login` when oneNat relay is not yet bound.

## 0.10.0 — 2026-12-13

Direct oneNat Device Authorization Flow & refactored two-tab settings UI — `dsh-web-service` is now fully decoupled from WorkBuddy and connects directly to oneNat using a GitHub `gh auth login`-style device code workflow.

- **Direct oneNat Device Flow (`src/onenat-relay.ts`, `src/onenat-relay-page.ts`)**: generates a short-lived device code (`POST /api/device/code`), opens oneNat `/device?code=...` for browser login & one-click confirmation, polls `/api/device/token` to obtain a device-scoped long-lived token (`ond-...`), bootstraps the managed tunnel & HTTPS mapping with `app_type: "dsh-web-service"` and sealed managed DSH API key, and supports one-click unbind & token revocation (`POST /api/client/revoke`).
- **Decoupled from WorkBuddy**: removed `src/workbuddy-account.ts`, `src/node-onboarding.ts`, and `src/node-connection-page.ts` along with their compiled `lib/` artifacts. Downstream consumers (such as `onenat-workbuddy-web`) now discover `dsh-web-service` nodes directly from oneNat via user API keys (`GET /api/v1/resources?app_type=dsh-web-service`).
- **Refactored Settings UI (`src/api-keys-page.ts`)**: split into two focused tabs — **基础服务** (local/LAN fixed-port API service, auth toggle, API Key management, collapsible call examples, and a natural bridge banner introducing oneNat) and **公网中继 · oneNat** (oneNat project introduction & repository link, 3-step onboarding flow, device-code confirmation UI, live tunnel status, and collapsible client maintenance/logs).
- **Tests**: added `scripts/test-onenat-relay.mjs` covering the device flow lifecycle, bootstrap, status monitoring, and revoke/unbind; verified end-to-end against real `oneNat` + `dsh-web-service` + `onenat-workbuddy-web`.

## 0.9.4 — 2026-12-11

Source-side landing of the token-level streaming fix (PR #2) plus its verification harness — the `agent/assistant-stream` subscription that 0.2.2-rc.5 hosts need is now part of `src/`, not just the committed `lib/` artifact.

- `src/streaming.ts`: ported PR #2's fix into the TypeScript source. The PR had patched only the committed `lib/streaming.js` (the plugin manager installs the repo as-is, so the artifact is what ships), leaving the source without the subscription — any rebuild from source silently dropped the fix. Since 0.2.2-rc.5 no longer emits `assistant/chunk`, token-level deltas are only broadcast on `agent/assistant-stream` (emitted by dsh-agent-loop); without this subscription the `assistant/message` diff fallback re-sent an entire answer as a single delta. The ported block is semantically identical to the PR's hand-written lib code (whitespace-normalised comparison).
- `scripts/verify-stream-fix.mjs`: the fake plugin context gained an `effect()` implementation (cordis semantics: run immediately, collect the dispose callback). The script had been hanging ever since PR #2 landed — the hand-patched lib calls `ctx.effect` while the fixture only provided `on`/`get` (HEAD reproduces the hang on a clean tree). It now exercises the subscription path end-to-end.

Validation: `tsc` clean; `scripts/verify-stream-fix.mjs` 4/4 PASS (normal stream + heartbeat, stall watchdog, long-round completion past the old total-duration cutoff, OpenAI stream error visibility); rebuilt `lib/` byte-identical to the committed artifact except `lib/streaming.js` (+map), whose diff against the hand-written block is formatting only.

## 0.9.3 — 2026-12-11

Machine-readable OpenAPI completeness for the remote file endpoints — external agents that read `openapi.json` no longer mis-detect `/fs/*` as missing and blind-probe the node.

- `GET /api/v1/openapi.json` now declares all five remote-file endpoints with accurate methods, parameters and response schemas: `GET /fs/list` (optional `path` defaulting to the home directory, `all`/`files` toggles, 2000-entry truncation), `GET /fs/download` (required `path` plus the `inline=1` preview parameter, binary response), `POST /fs/mkdir` (JSON body `{path, name}`, 409 `ALREADY_EXISTS`), `POST /fs/upload` (query `path` + optional `filename`; both `multipart/form-data` and raw `application/octet-stream` request bodies, `-1`-suffix dedupe), and `DELETE /fs/remove` (required `path` query parameter, 403 guard for `/` and the home directory root). Spec generation is now exported (`generateOpenApiSpec`) with a slim declared type so `lib/types/openapi.d.ts` stays readable.
- Embedded security-node broker (`vendor/security-node/security-node-fs.py`, TASK-157 refresh): missing paths (ENOENT) and file-parented paths (ENOTDIR) are reported as a dedicated `NOT_FOUND` error that the platform maps to 404, instead of the generic `FS_REJECTED` that surfaced as 403 PERMISSION_DENIED to AI clients. Containment denials are unaffected — the strict path grammar raises `Denied` before existence is consulted. (Shipped to nodes on 2026-12-05, now properly landed in the package.)
- New regression suite `scripts/test-openapi-fs.mjs` (10 tests, `npm run test:openapi-fs`): boots a real HTTP server with the actual router and asserts (a) the served `openapi.json` contains the five endpoints with accurate parameters, (b) every declared operation resolves to a registered route and no fs route is undeclared (upload must be `rawBody`), and (c) end-to-end behavior per endpoint — list defaulting/`all=1`/relative-path 400, download bytes + `inline` disposition flip, mkdir 409/400, multipart multi-file + dedupe + raw stream + `X-Filename`, remove recursion + 403 guard + 404.
- TypeScript 6 compatibility for the fixture-compiling suites (`test-node-runtime`, `test-node-onboarding`): fixture tsc invocations now run from a `tsconfig`-free working directory with explicit `--typeRoots` (TS 6 rejects "tsconfig.json + files on the command line" with TS5112; TS 5 and 6 both pass).

Validation: full local suite green — `test-openapi-fs` 10/10, ONENAT-tunnel/session-model/session-system-prompt 67/67, model-config/native/user-questions-bridge/workspace-validation 30/30 (+1 environment skip), node-runtime and node-onboarding suites pass with the root-environment skips they always apply on this host.

## 0.9.2 — 2026-12-09

Android (arm64) support for the WorkBuddy **node binding** ("安全节点") — the gap left open in 0.9.1. On a DSH mobile APK the full flow now completes: account login → provision → ONENAT tunnel online → one-time pairing → `bind`, and the node answers on its public origin.

Plugin changes:

- `node-runtime` / `security-node-service` / `security-node-fs.py`: the platform gate accepts `android`. The snapshot Python is launched through `/system/bin/linker64` with only the Termux loader variables forwarded (no host credential); the Python probe drops `-I` because an explicit `linker64` launch keeps the raw argv (`argv[0]` is the linker), so CPython cannot derive its prefix and needs the explicit `PYTHONHOME`.
- Path checks use the app sandbox (`DSH_FILES_DIR`) as the trust boundary and walk only app-owned components below it: the app domain cannot open system directories such as `/data` as fds, and the legacy `/data/data/<pkg>` string form is aliased to `/data/user/0/<pkg>`. Paths outside the sandbox are rejected (`UNTRUSTED_CONFIG_PATH` / `ROOT_OUTSIDE_SANDBOX`) — external storage is not supported yet.
- `open_beneath` uses the pinned private-ancestor descriptor walk (the macOS contract) instead of `openat2`, which the kernel does not expose to the app domain.
- Identity files are created with `O_EXCL` instead of `link()`: SELinux denies hard links on app data files. A failed write removes the target it just created so a later start never adopts a truncated identity.
- `PYTHON_UNAVAILABLE` and `FS_REJECTED` keep the underlying detail (exit code / first stderr line, errno and strerror) instead of a bare code.
- `onenat-tunnel`: the client is launched through `/system/bin/linker64` with a minimal environment (`PATH`, `HOME`, `TMPDIR`, `TZ`, `LANG`) rather than the inherited host env, which carries engine tokens and the snapshot loader variables. Other platforms keep inheriting the host env.

Client and release side (`toddpan/onenat`): the android asset is now built with the NDK and cgo (`8a5d1b8`). A static build starts but can never resolve names on Android — there is no `/etc/resolv.conf`, so Go's pure resolver falls back to `[::1]:53` — and the client shifts `argv` once when loaded through `linker64` (`42c52d4`). The android assets on `r2026.11.16` were replaced accordingly, and its two android `checksums.txt` lines were restored to `<sha256>  <file>` order: they had been uploaded reversed, which `checksumFor` rejects, so a fresh Android install failed with `ONENAT checksums.txt 未包含 onenat-client_android_arm64`.

Validation: `tsc` clean; `npm run test:node-onboarding` 31 pass / 1 skip / 1 fail, the failure being the pre-existing `onenat client check-update and upgrade manage the release lifecycle` (fails identically on the clean tree: the fixture does not know the mirror-source URLs, so the surfaced error is `Unexpected release URL` instead of `SHA256`). New cases cover the Android launch path (`linker64` + minimal env, mutation-checked), the env whitelist, and the sandbox-boundary identity write. End-to-end on the Android 15 arm64 emulator with the release-built client: fresh client install from the GitHub release, tunnel `online`, settings page 「绑定成功，这台 DSH 已加入你的 WorkBuddy。」, and the public origin answering from outside the device with the node's `workbuddy.node-security/1` challenge. Not verified on a physical arm64 device; the CI NDK step has not run on a GitHub runner yet.

## 0.9.1 — 2026-12-08

Android (arm64) platform support for the ONENAT tunnel — the plugin no longer dies at load on Android, and the settings page renders.

- Fix: `onenatReleaseAsset` now maps `process.platform === 'android'` to the `onenat-client_android_arm64` release asset. Previously the os map only knew `darwin/linux/win32`, so on Android Node (`process.platform === 'android'`) the unconditional `OnenatTunnel.load()` at plugin load threw `ONENAT 不支持当前平台：android/arm64` and cordis recorded a fatal load failure — the whole plugin (all routes, the `/api/v1/settings/api-keys` settings page and the Plugins-page inventory read) stayed dead until disabled. Reproduced on a DSH mobile APK (Android 15 arm64): after the fix the plugin loads cleanly, the settings page returns 200 and renders, and the client downloads/verifies from the `toddpan/onenat` release (`checksums.txt` carries the android entries; asset published in `r2026.11.16`).
- Scope note: the WorkBuddy **node binding** ("安全节点") remains gated in `node-runtime` (`darwin/linux` only); binding a node from Android needs a separate adaptation and is intentionally out of this patch.

Validation: `tsc` build clean; `scripts/test-onenat-tunnel.mjs` 13/13 green (asset-name mapping covered by the existing platform matrix cases); end-to-end on the Android 15 arm64 emulator — install via the Plugins UI, enable, settings page reachable, ONENAT client install from the GitHub release verified (已安装 r2026.11.16).

## 0.9.0 — 2026-11-30

Session-level native systemPrompt (appendSystemPrompt) — the Phase 2 protocol base for WorkBuddy layered prompt injection.

- `POST /sessions` accepts `systemPrompt` (`appendSystemPrompt` alias; both provided with different values → 400): the prompt is appended to the preset system prompt natively in the LLM system message — it never enters user message history, survives `/compact` and process restarts, and improves instruction hierarchy and prompt-cache hits. The response reports `data.systemPromptApplied` plus `data.systemPrompt = {supported, applied, hasSystemPrompt, systemPromptLength, reason?}` so callers can degrade on older nodes (the desired text is still persisted there and applies automatically after a node upgrade).
- `PUT /sessions/{id}/system-prompt` updates or clears (empty string) the appended prompt at runtime; the next model step picks it up without recreating the session. `GET /sessions/{id}/system-prompt` reads back the full text; `GET /sessions/{id}` exposes metadata only (`supported`, `hasSystemPrompt`, `systemPromptLength`, `updatedAt`) so detail polling never carries the large text. `GET /system/status` advertises `capabilities.sessionSystemPrompt`.
- Implementation: one global dynamic section (`web-service:session-system-prompt`, ordered after `deployment:persona-suffix`) in the host `SystemPrompt` registry whose text provider reads the session's stored prompt by `assemble().agent.id` at every model step (`interpolate: false`, so `{{...}}` in user text stays literal). Sessions without a prompt render nothing — behavior is unchanged for existing clients. Storage is a plugin-owned JSON file (`~/.dsh/dsh-web-service/session-system-prompts.json`, atomic tmp+rename, write queue, corrupt-file quarantine); `DELETE /sessions/{id}` purges the entry.
- Length limit: `maxSystemPromptLength` config (default 65536 chars) with trimmed, CRLF-normalized input; oversized input → 400 `SYSTEM_PROMPT_TOO_LONG`.
- Fix: the ask_user_question answer bridge no longer hijacks desktop-GUI questions — question cards render and answer normally in the GUI while REST integrations keep working ([issue #1](https://github.com/toddpan/dsh-webapi/issues/1)). Shipped versions through 0.3.7 (bridge `als2`) attributed requests not only via the REST-entry AsyncLocalStorage but also by reverse-looking up `request.agent` against `sessionController.list()`; the official `@deepseek-ai/dsh-user-questions` always dispatches with `agent` present and GUI sessions are listed too, so a GUI question was captured into the bridge without calling `next()` and the browser answerer never saw it — no question card, tool call hung until the user pressed stop. The bridge (now tagged `v0.9.0-als4`) stays ALS-only: it captures a batch only inside the `askSessionStorage` context that the four REST prompt entries wrap around submission (ALS reaches the tool call because the REST entry synchronously starts the agent driver, and queued same-session turns inherit the same driver chain), everything else passes through with `next()`. `GET /sessions/:id/questions` now returns a `source: 'rest-bridge'` diagnostic field: `count > 0` batches are always bridge-held REST turns.
- Regression suite (`scripts/test-user-questions-bridge.mjs`) extended with the exact dispatch shape the official service uses — agent-scoped waterfall with `agent` on the request: a GUI question passes through to the browser answerer without polluting another session's pending batches (D), and a REST question preempts the chain before the browser answerer and resolves via `POST /sessions/:id/answers` (E).

Validation: new `scripts/test-session-system-prompt.mjs` (22 tests) covers normalization, store persistence/corruption, all REST paths (including backward compatibility and 501 on nodes without the feature), and — against the real `@deepseek-ai/dsh-system-prompt` registry — that POST-applied prompts appear only in the owning session's assembly, survive literal braces, update/clear on the next assembly, and stay absent from diagnostics assemblies. Existing session-model, node-runtime, ONENAT-tunnel and node-onboarding suites remain green. Bridge regression suite 22/22 checks (A: GUI passthrough, B: REST ALS attribution and answer round-trip, C: unattributed passthrough, D/E: realistic scoped+agent dispatch shapes); dispatch admission semantics verified against cordis `EventsService.dispatch` (`hook.global || !filter || filter.call(...)`) and dsh-scope `scopeTarget`, ALS propagation verified against dsh-agent-loop `followup`/`wakeDriver`/`withInitiator` in the installed 0.2.x runtime.

## 0.8.1 — 2026-11-20

Validate WorkBuddy workspace roots before persisting them.

- Saving workspace roots now validates the proposed directories before anything is persisted. Unsafe roots (symlinked, not owned by the current user, group/world-writable, or non-existent) are rejected with an actionable message, and the previously saved configuration, the node identity and the running binding stay untouched.
- Directory-existence failures now report `INVALID_WORKSPACE_ROOT` instead of an opaque failure.

Validation: TypeScript typecheck and build (compiled `lib/` reproduces byte-for-byte); node-runtime, ONENAT-tunnel and session-model regression suites green, including a new workspace-validation suite covering unsafe ancestors, symlinked roots, sensitive-directory overlap and missing roots. The node-onboarding E2E suite still cannot run locally because the sibling WorkBuddy backend checkout lacks the required fixture sources.

## 0.8.0 — 2026-11-19

Agent-team collaboration support for third-party consoles (WorkBuddy WEB / Android).

- `POST /sessions` accepts `teamMode: boolean`: after creating the session the plugin calls the host `agentTeams` service (`setEnabled`) to append the root session `team/mode` event, so the first turn already runs with agent-team guidance (DSH ≥0.2.2-rc.2). Older engines ignore the flag and return `data.teamMode.supported=false`.
- `PUT /sessions/{id}` accepts `teamMode: boolean` for runtime switching of a live root session; the response reports `{supported, applied, enabled, reason}`.
- `GET /sessions/{id}` now returns `teamMode: {supported, enabled?}` for console readback.
- `GET /models` now returns `teamModeSupported` so consoles can decide whether to show the agent-team toggle per node engine.

Validation: TypeScript typecheck and build; session-model regression suite remains green.

## 0.7.9 — 2026-11-17

- Export package metadata and locale resources so DSH can display the installed plugin's name and feature description.
- Add English and Simplified Chinese plugin titles and descriptions covering API access, streaming, API-key management, ONENAT tunnels and WorkBuddy node pairing.

## 0.7.8 — 2026-11-17

- Rebuild and republish the current Windows node implementation under a new npm version so installations can explicitly select a fresh artifact. Runtime behavior is unchanged from 0.7.7.

## 0.7.7 — 2026-11-17

Native Windows read-only security nodes and complete pairing attempts.

- Start Windows security-node identity, signed pairing and workspace discovery instead of returning transport-only success. Support directory listing and file reading through a Windows handle broker; file mutation and isolated command execution remain disabled.
- Discover bundled Python from standalone Node, desktop Electron and managed DSH runtime layouts. Protect private node storage with Windows ACLs.
- Reject traversal, reparse points, hardlinks, alternate streams, replaced workspace identities, expired leases and drive-root exports. Keep macOS/Linux broker paths unchanged.
- Enable Windows pairing controls and describe supported capabilities. Preserve binding errors across tunnel status refreshes.
- Add native Windows and credential recovery regressions. WorkBuddy servers that reject Windows roots with INVALID_DIRECTORY must also apply the separately attached backend compatibility patch; this plugin release does not deploy the server change.

## 0.7.6 — 2026-11-17

Reliable ONENAT downloads, Windows transport support and simpler connection controls.

- Add standalone client installation with a single shared download progress panel. Support mirror fallback, HTTP Range resume, response-range/length validation, connection and stall timeouts, and checksum verification before atomic installation.
- Windows can provision, start and restore the HTTPS tunnel without attempting unsupported security-node pairing. The isolated-node platform gate remains intact.
- Show saved-account reconnect controls before node binding; reuse encrypted credentials without asking for the password again. Temporary server failures no longer erase saved passwords.
- Simplify actions by connection state, hide completed progress, move reinstall/logs and account changes into disclosures, and disable conflicting operations while installing/connecting.
- Retain all 0.7.2–0.7.5 root-host, workspace replay and node-name fixes.

## 0.7.5 — 2026-11-17

Keep the login-chosen node name across rebinds.

- The rebind connection info now carries the account's node name (`account.name`) before falling back to the hostname, so work on the settings card (workspace change / reconnect) no longer renames the platform node to the machine hostname.

Validation: TypeScript typecheck and build; the full node onboarding E2E suite (29 items) remains green with a new name-retention assertion.

## 0.7.4 — 2026-11-17

Survive persisted workspaces whose directory enumeration is refused by the security policy.

- The startup replay of persisted dynamic workspaces now tolerates content-policy rejections (`UNSAFE_FILE`/`UNTRUSTED_FILE`/`FILE_TOO_LARGE`/`DIRECTORY_TOO_LARGE`), matching the 0.7.0 resolve-time fallback. Previously a fallback-registered workspace (e.g. a directory containing symlinks) poisoned every later security-node start once the registered roots were widened to include it — the node stayed down with 「安全节点运行时不可用（UNSAFE_FILE）」 while the tunnel stayed online, and rebinds never reached the platform.
- E2E regression: re-saving the same symlink-containing custom root re-runs prepare and asserts the security node starts and serves the roots.

Validation: TypeScript typecheck and build; the full node onboarding E2E suite, node runtime and oneNat tunnel unit suites remain green; live root-host deployment verified.

## 0.7.3 — 2026-11-17

Honor `nodeAllowRoot` through to the security node process itself — 0.7.2 gated the plugin-side preflight but the vendored `startSecurityNode` still rejected root, so root-host deployments could not start the node at all.

- `SecurityNodeConfig` gains `allowRoot`; `startSecurityNode` skips the root rejection only when the host opted in (`config.allowRoot === true`). The Linux isolation probe keeps degrading to file-only mode under root as before.
- `NodeRuntime` passes its `allowRoot` option into the spawned security node config.
- Vendor README documents both plugin-side deviations from the pinned source.

Validation: TypeScript typecheck and build; the full node onboarding E2E suite, node runtime and oneNat tunnel unit suites remain green; live root-host deployment verified.

## 0.7.2 — 2026-11-17

Allow the WorkBuddy node security node to run under root via an explicit opt-in, for DSH hosts that themselves run as root.

- New plugin config `nodeAllowRoot` (default `false`): the node runtime preflight rejects root (「安全节点必须以非 root 的 Unix 用户运行」) unless this is enabled. Under root the uid-ownership checks lose their isolation meaning and only the path-scoping defenses remain (pinned directories, `O_NOFOLLOW`, ancestor validation); intended for single-user machines — e.g. system-service DSH deployments — where the host itself runs as root and the node onboarding would otherwise be unavailable.
- The preflight regression suite covers the root + `nodeAllowRoot` path (the root gate is skipped and the next gate, the Python probe, is reached).

Validation: TypeScript typecheck and build; the full node onboarding E2E suite, node runtime and oneNat tunnel unit suites remain green.

## 0.7.1 — 2026-11-17

- Show ONENAT installation stages, streamed download size, percentage when available, elapsed time and retry attempts above all node-connection tabs.
- Keep polling status during login, installation and upgrade; prevent overlapping status requests and retain operation results.
- Clear download metrics before verification and installation. Unknown download sizes use an indeterminate progress indicator.
- Report temporary progress-query failures without encouraging duplicate submissions.

Validation: TypeScript compilation, 12 ONENAT tunnel tests (including blocked-download status and progress transitions), embedded page script/render checks, and live verification that the running service serves the updated UI. Full node-onboarding integration tests could not run because the local WorkBuddy backend checkout lacks the required fixture sources.

## 0.7.0 — 2026-11-17

One-login WorkBuddy node onboarding gets a tabbed management card, remembers credentials, makes workspace directories configurable and exposes the oneNat client lifecycle.

- The 「连接到 WorkBuddy」card is rebuilt as a tabbed interface — 账号登录 / 工作区目录 / oneNat 客户端 — with a top status bar (phase dot, client version, public URL). Login state, bound actions and the manual pairing flow keep their semantics.
- Remember password (opt-in): the password is stored as an AES-256-GCM seal keyed from the admin token (same scheme as managed keys, 0600 at rest) and used to re-login automatically when the WorkBuddy session expires. 「清除记住的密码」 removes the seal; an undecryptable or rejected seal is dropped instead of retrying forever.
- Workspace directories: the card shows the DSH registry defaults read-only and allows switching to a custom list picked through a server-side directory browser (`GET /node-connection/fs-dirs`, local GUI only, subdirectories only). Saving while bound re-runs the full pairing handshake and the refreshed roots are re-registered on the WorkBuddy platform.
- Node onboarding rebind now performs the same complete pair handshake as the first bind (fresh one-time code plus pinned identity checks) so changed workspace roots reach the platform registration; identity, mapping and subdomain are unchanged. Backend counterpart released to the WorkBuddy platform (release `20261117T015207Z`) and verified live.
- oneNat client management: install state, running phase, process uptime, auto-restart count and last error, a sanitized log tail (`GET /node-connection/onenat/logs`), check-update against GitHub Releases (semver and `rYYYY.MM.DD` tags) and upgrade/reinstall (`POST /node-connection/onenat/upgrade`) with checksum-verified atomic binary replacement; a failed verification keeps the previous binary and restores the running process.
- Node security protocol: `catalog/resolve` no longer lets strict directory-content enumeration block workspace registration. Roots containing symlinks or untrusted entries (common in real dev directories) register and sync to the platform; actual file listings keep the strict checks.
- New endpoints: `POST /node-connection/workspace`, `POST /node-connection/forget-password`, `GET /node-connection/fs-dirs`, `GET /node-connection/onenat/update`, `POST /node-connection/onenat/upgrade`, `GET /node-connection/onenat/logs`. Local-GUI routes keep the setup-token gate; `/connect` and `/pairing` still require the admin token.

Validation: TypeScript typecheck and build; the node onboarding E2E suite (real WorkBuddy backend, real security node, real oneNat client process) covering remember-password auto-relogin, workspace override/rebind/platform refresh incl. symlink-containing roots, `fs-dirs`, and oneNat check-update/upgrade incl. verification failure; node runtime and oneNat tunnel unit suites; headless-Chrome render checks of the tabbed card. Verified live end-to-end on a desktop DSH instance against the WorkBuddy platform.

### 安装 / 升级

```bash
# npm：将 desktop 换成实际运行 API 服务的 profile
dsh plugin --profile desktop add dsh-web-service@0.7.0

# GitHub：使用带版本号的资产，避免旧 URL 解析缓存
dsh plugin --profile desktop add \
  https://github.com/toddpan/dsh-webapi/releases/download/v0.7.0/dsh-web-service-0.7.0.tgz
```

升级后检查 `/api/v1/system/status` 返回的插件版本为 `0.7.0`。若运行进程仍加载旧版，重启该 DSH 实例后复查。设置页顶部会出现 TAB 化的「连接到 WorkBuddy」卡片；已绑定节点继续使用原有身份与公网地址，无需重新绑定。

## 0.6.2 — 2026-11-10

Fix session model readback on DSH versions exposing `agent.model.current()`.

- `GET /api/v1/sessions/:id` now reports the running agent's provider, model and reasoning effort through the modern API, with support for the legacy `sessionController.agents.selectionFor(agent).current` API when the modern API is absent. This fixes WorkBuddy rejecting a newly created chat because the remote response omitted the explicitly selected model.
- Effort-only `PUT /api/v1/sessions/:id` preserves the running provider and full model ID instead of rejecting a valid modern session with `NO_MODEL_SELECTION`.
- OpenAI non-streaming `/api/v1/chat/completions` responses prefer the same actual runtime selection over stale legacy/header configuration.
- An empty modern selection stays unknown; it never falls back to a stale legacy selection. Explicit model selection errors and strict caller verification remain intact. Session detail returns only public model fields.

Validation: TypeScript typecheck and build, 20 HTTP route regressions using the compiled plugin with in-memory DSH services, existing streaming watchdog/heartbeat regressions, and the user-question bridge regressions. Tests do not contact model providers or change running DSH nodes. The DSH peer compatibility ranges are unchanged.

### 安装 / 升级

```bash
# npm：将 desktop 换成实际运行 API 服务的 profile
dsh plugin --profile desktop add dsh-web-service@0.6.2

# GitHub：使用带版本号的资产，避免旧 URL 解析缓存
dsh plugin --profile desktop add \
  https://github.com/toddpan/dsh-webapi/releases/download/v0.6.2/dsh-web-service-0.6.2.tgz
```

升级后检查 `/api/v1/system/status` 返回的插件版本为 `0.6.2`。若运行进程仍加载旧版，重启该 DSH 实例后复查。
再检查已加载会话的 `GET /api/v1/sessions/:id` 返回实际 `data.model`，并在 WorkBuddy 中使用节点当前有效模型新建话题验证。

本版发布安装包；运行节点需安装或升级后才生效。历史任务若保存了节点已不支持的模型，需要单独重新选择有效模型，本修复不会自动改写任务配置。
