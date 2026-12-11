# Embedded WorkBuddy security node

This directory ships with the npm package. Runtime imports use only the installed plugin and Node builtins; no sibling checkout or compiler is needed.

Copied from the WorkBuddy working tree on 2026-11-16: scripts/security-node-service.mjs, scripts/security-node-fs.py and src/node-security.ts (preserved in source/node-security.ts).

Refreshed 2026-12-05 (TASK-157): scripts/security-node-fs.py re-copied from the WorkBuddy tree — the broker loop now reports missing paths (ENOENT) and file-parented paths (ENOTDIR) as a dedicated `NOT_FOUND` error that the platform maps to 404, instead of the generic `FS_REJECTED` (which surfaced as 403 PERMISSION_DENIED to AI clients). Containment denials are unaffected: the strict path grammar raises `Denied` before existence is consulted.

Unchanged source SHA-256:

- security-node-fs.py: e30bb62dd238ad0ee8451e4c60814015efcfa221f5e9a8c3674d8b43068a7d1c (2026-12-05 TASK-157 refresh; original: b5d76eb100f970efa6fa00681fbd80e67839e138e4fb08db5f19f5b51d332356)
- source/node-security.ts: 14701ddd94415aab530131102f599d64b19a670014a901c1d3d128c485f14834

Android (DSH mobile) delta on security-node-fs.py — current SHA-256 (base refresh + Android delta + broker NOT_FOUND reporting) 1c8eed658cd846114915fe3aeb2a4ba4a53bd84b5a9da83c404b31232ca1f007:

- `--android-files=<sandbox>` mode: register_root opens the app-sandbox boundary directory directly and walks only app-owned components below it. The app domain may resolve through system paths but opening system directories (/data) as fds is SELinux-denied, so the desktop walk from `/` cannot run; above the boundary isolation is OS-enforced.
- `--android-path-alias=<from>=<to>`: the registry may record the legacy app dir string form (/data/data/<pkg>) that aliases /data/user/0/<pkg>; the alias canonicalizes before the boundary check.
- `open_beneath` runs the pinned private-ancestor descriptor walk (same contract as darwin production) instead of the Linux openat2 syscall: the raw openat2 syscall is unavailable to the app domain (app seccomp/kernel), and file-only mode makes no execution/isolation claims.
- OSError in an op is reported as `FS_REJECTED:<type>:<errno>:<strerror>` instead of a bare FS_REJECTED (diagnosability only; policy codes unchanged).

The service changes only add broker stdio/completion handling, running state, startup cleanup, idempotent close awaiting broker exit, listener shutdown after broker exit, an explicit missing Linux rootfs diagnostic, and Android (DSH mobile snapshot) support: the platform gate accepts `android` and `android-env.mjs` forwards only the Termux loader variables (`LD_PRELOAD`, `TERMUX_EXEC__*`, `LD_LIBRARY_PATH`, `OPENSSL_CONF`) into the otherwise-minimal python spawn env so the snapshot python resolves; no credential is inherited. Path restrictions and permissions are preserved.

Android argv note: an explicit `/system/bin/linker64 <elf> <args…>` launch keeps the raw exec argv, so the target sees `argv[0] = /system/bin/linker64` and the real program at `argv[1]` (`/proc/self/cmdline` on device). CPython therefore cannot derive its prefix from `argv[0]`, which is why `androidLoaderEnv()` sets `PYTHONHOME` explicitly; a program that parses `argv` must shift it itself (the onenat client does this in `ParseArgs`). `androidExternalEnv()` is the counterpart for externally released binaries that bind the system bionic (the NDK-built onenat client): it returns only `PATH=/system/bin` plus `HOME`/`TMPDIR`/`TZ`/`LANG`, because the Termux loader variables would pull the prefix libc into a system-bionic process and the host env carries engine tokens the tunnel client has no need for.

Rebuild protocol from the plugin root:

~~~sh
node node_modules/typescript/bin/tsc vendor/security-node/source/node-security.ts --outDir vendor/security-node --target ES2023 --module NodeNext --moduleResolution NodeNext --strict --skipLibCheck --types node --declaration --sourceMap false
~~~

The lifecycle adapter is src/node-runtime.ts. Constructor accepts dir, keyStore, getRoots and getDshRef. getRoots supplies exact registry roots including default cwd fallback. getDshRef supplies baseUrl and apiKey; only the direct DSH locator enters a pairing response.

- prepare(): persistent identity and loopback port 0 startup; root reconciliation and optional locator refresh; no new pairing ticket.
- handle(req,res): boolean, forwards /v1/ with runtime.server.emit request. Call before middleware consumes the body; unavailable runtime returns 503.
- status(): synchronous public status without API keys or pairing secrets.
- createPairing(): pairingCode/expiresAt/nodeId/name; five-minute wbpair1; atomic 0600 hash-only pairing.json; regeneration invalidates the previous ticket.
- pause(): stops listener and broker, allows future prepare.
- close(): terminal shutdown, awaits broker exit.

Node state remains outside all exported roots. Root /, duplicates and broader overlapping roots are excluded. Narrower registered roots remain. Original Unix ownership, no-symlink and private-ancestor rules apply.

macOS uses original pinned-descriptor filesystem mode. Linux uses openat2. The adapter does not provision a bwrap rootfs and reports isolation.available=false; execution is rejected. Windows, root and missing /usr/bin/python3 report unavailable errors. agents/invoke remains unavailable without explicit text-only inference; host agent sessions are not substituted.

Verification:

~~~sh
node --test scripts/test-node-runtime.mjs
WORKBUDDY_SOURCE=../onenat-workbuddy-web node --test scripts/test-node-runtime.mjs
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
~~~

Tests compile an independent installed-package fixture and exercise real HTTP/Python. Optional WORKBUDDY_SOURCE compiles the original client for interoperability; it is not required at runtime. Native macOS tested, plus simulated Windows/root/missing-Python preflight; Linux isolation and native Windows not exercised.

Plugin-side change (2026-11-17, dsh-web-service): `catalog/resolve` in `security-node-service.mjs` falls back to registering a resolved workspace without directory entries when the broker refuses strict enumeration (`UNSAFE_FILE`/`UNTRUSTED_FILE`/`FILE_TOO_LARGE`/`DIRECTORY_TOO_LARGE`), so workspace registration is not blocked by directory content (symlinks in real dev directories). Actual file listings keep the strict checks; `security-node-fs.py` and `source/node-security.ts` are unchanged.

Plugin-side change (2026-11-17, continued): `startSecurityNode` accepts `config.allowRoot === true` to run under root for hosts that themselves run as root (single-user machines); the Linux `isolationProbe` keeps degrading to file-only mode under root as before.
