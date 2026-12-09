/** Local lifecycle adapter for the vendored WorkBuddy security node protocol. */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { constants as F } from 'node:fs';
import { chmod, link, lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { isIP } from 'node:net';
import { hostname } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
// @ts-ignore vendored Windows adapter is native ESM
import { windowsPath, protectWindowsDirectory, windowsPython } from '../vendor/security-node/windows-paths.mjs';
// @ts-ignore vendored Android loader-env helper is native ESM
import { androidLoaderEnv, androidPython, androidSpawnWrapper, androidTrustBoundary, androidCanonicalAppPath } from '../vendor/security-node/android-env.mjs';
const windows = process.platform === 'win32';
import * as protocol from '../vendor/security-node/node-security.js';
import { startSecurityNode } from '../vendor/security-node/security-node-service.mjs';
const PAIRING_TTL_MS = 5 * 60 * 1000;
const execFileAsync = promisify(execFile);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const within = (root, target) => {
    const rel = path.relative(root, target);
    return !rel || rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
};
const overlaps = (a, b) => within(a, b) || within(b, a);
const sameRoots = (a, b) => a.length === b.length && a.every((root, i) => root === b[i]);
const errorMessages = {
    NODE_PLATFORM_UNSUPPORTED: '安全节点仅支持 macOS/Linux/Android；Windows 不提供路径隔离。',
    UNPRIVILEGED_UNIX_REQUIRED: '安全节点必须以非 root 的 Unix 用户运行。',
    PYTHON_UNAVAILABLE: windows ? '未找到可运行的 DSH 内置 Python（3.8+），Windows 节点无法启动。'
        : process.platform === 'android' ? '未找到可运行的 DSH 快照 Python（3.8+），Android 节点无法启动。'
            : '安全节点需要可运行的 /usr/bin/python3（Python 3.8+）；文件隔离不可用。',
    NO_WORKSPACE_ROOTS: '没有可导出的工作目录，请配置真实的工作区目录。',
    INVALID_WORKSPACE_ROOT: '工作区必须是规范的绝对目录路径。',
    SENSITIVE_ROOT_OVERLAP: '工作区不能覆盖节点身份、状态或 API Key 存储目录。',
    UNTRUSTED_CONFIG_PATH: '安全节点目录及其祖先必须为当前用户/root 所有，不能是符号链接或允许其他用户写入。',
    PRIVATE_CONFIG_REQUIRED: '节点身份及状态必须为当前用户所有的 0600 独立普通文件。',
    NODE_IDENTITY_MISSING: '节点身份文件丢失；拒绝自动更换已有节点身份。',
    NODE_IDENTITY_INVALID: '节点身份或元数据无效；拒绝自动更换身份。',
    DSH_PUBLIC_URL_REQUIRED: '配对前需要公网 DSH API 地址。',
    DSH_MANAGED_KEY_REQUIRED: '配对前需要有效、自动生成且永不过期的 managed API Key。',
    KEY_STORE_UNAVAILABLE: 'API Key 存储不可用，安全节点不能配对。',
    NODE_RUNTIME_CLOSED: '安全节点已关闭。',
};
export class NodeRuntimeError extends Error {
    code;
    constructor(code, detail) {
        super((errorMessages[code] || '安全节点运行时不可用（' + code + '）') + (detail ? ' ' + detail : ''));
        this.code = code;
        this.name = 'NodeRuntimeError';
    }
}
function requireThat(condition, code) {
    if (!condition)
        throw new NodeRuntimeError(code);
}
function safeError(error) {
    if (error instanceof NodeRuntimeError)
        return error;
    const code = error?.code;
    const wrapped = typeof code === 'string' && /^[A-Z_]{2,80}$/.test(code) ? code : 'NODE_RUNTIME_UNAVAILABLE';
    // 保留底层消息（如 spawn 路径/errno），否则现场只剩不可诊断的（CODE）
    const detail = error instanceof Error && error.message ? error.message.split('\n').slice(0, 2).join(' | ').slice(0, 300) : undefined;
    return new NodeRuntimeError(wrapped, detail);
}
/** Keep the original runtime's private-ancestor and no-symlink contract. */
async function privateDirectory(target, own = false) {
    if (windows)
        return windowsPath(target, true);
    requireThat(path.isAbsolute(target) && path.normalize(target) === target && target !== '/', 'UNTRUSTED_CONFIG_PATH');
    // Android：应用沙箱为信任边界（同 vendor privatePath）。边界内逐级检查；边界上
    // 的 /data、/data/user/0（符号链接）与 system 属主由 OS 隔离兜底；沙箱外目标拒绝。
    const boundary = androidTrustBoundary();
    const canonical = boundary ? androidCanonicalAppPath(target) : target;
    if (boundary) {
        requireThat(canonical === boundary || canonical.startsWith(boundary + path.sep), 'UNTRUSTED_CONFIG_PATH');
    }
    let current = boundary && canonical.startsWith(boundary + path.sep) ? boundary : path.parse(canonical).root;
    for (const part of canonical.slice(current.length).split(path.sep).filter(Boolean)) {
        current = path.join(current, part);
        let st;
        try {
            st = await lstat(current);
        }
        catch (error) {
            if (error.code === 'ENOENT')
                throw new NodeRuntimeError('INVALID_WORKSPACE_ROOT', '目录不存在：' + current);
            throw error;
        }
        const reason = st.isSymbolicLink() ? '是符号链接' : !st.isDirectory() ? '不是目录'
            : ![0, process.getuid()].includes(st.uid) ? '不属于当前用户或 root'
                : st.mode & 0o022 ? '权限 ' + (st.mode & 0o777).toString(8).padStart(4, '0') + ' 允许其他用户写入；请移除组和其他用户的写权限后重试' : '';
        if (reason)
            throw new NodeRuntimeError('UNTRUSTED_CONFIG_PATH', '目录「' + current + '」' + reason + '。');
        if (current === canonical && own && st.uid !== process.getuid())
            throw new NodeRuntimeError('ROOT_OWNER_REQUIRED', '目录必须属于当前用户：' + current);
    }
}
async function readPrivate(file) {
    let st;
    try {
        st = await lstat(file);
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return undefined;
        throw error;
    }
    if (windows) {
        await windowsPath(file, false);
        requireThat(st.size <= 1_000_000, 'PRIVATE_CONFIG_REQUIRED');
        const handle = await open(file, F.O_RDONLY);
        try {
            return await handle.readFile('utf8');
        }
        finally {
            await handle.close();
        }
    }
    requireThat(st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.uid === process.getuid()
        && !(st.mode & 0o077) && st.size <= 1_000_000, 'PRIVATE_CONFIG_REQUIRED');
    const handle = await open(file, F.O_RDONLY | F.O_NOFOLLOW);
    try {
        const opened = await handle.stat();
        requireThat(opened.ino === st.ino && opened.dev === st.dev && opened.nlink === 1
            && opened.size <= 1_000_000 && !(opened.mode & 0o077), 'PRIVATE_CONFIG_REQUIRED');
        return await handle.readFile('utf8');
    }
    finally {
        await handle.close();
    }
}
/** Atomic replacement with private files, fsync and no partial plaintext on disk. */
async function writePrivate(file, content, createOnly = false) {
    await readPrivate(file);
    const temporary = path.join(path.dirname(file), '.' + path.basename(file) + '-' + randomUUID() + '.tmp');
    const handle = await open(temporary, F.O_WRONLY | F.O_CREAT | F.O_EXCL | F.O_NOFOLLOW, 0o600);
    let exists = true;
    try {
        await handle.writeFile(content, 'utf8');
        await handle.sync();
        await handle.close();
        if (createOnly) {
            if (process.platform === 'android') {
                // Android SEPolicy 拒绝 untrusted_app 对 app_data_file 的 link（硬链接攻击缓解）。
                // 改用 O_EXCL 直建目标文件达成「仅当不存在时创建」：已存在抛 EEXIST（调用方容忍），
                // 新建即独占。小文件一次 write 落盘后 fsync，进程被杀不会留下半截；写入中途失败
                // 则删掉自己刚建的目标（O_EXCL 已证明它归本次所有），避免下次启动沿用残缺身份。
                // tmp 与句柄由 finally 清理，目录项由随后的 directory.sync() 落盘。
                const direct = await open(file, F.O_WRONLY | F.O_CREAT | F.O_EXCL | F.O_NOFOLLOW, 0o600);
                try {
                    await direct.writeFile(content, 'utf8');
                    await direct.sync();
                }
                catch (error) {
                    await unlink(file).catch(() => { });
                    throw error;
                }
                finally {
                    await direct.close().catch(() => { });
                }
            }
            else
                await link(temporary, file);
        }
        else {
            await rename(temporary, file);
            exists = false;
        }
        if (!windows) {
            const directory = await open(path.dirname(file), F.O_RDONLY | F.O_DIRECTORY | F.O_NOFOLLOW);
            try {
                await directory.sync();
            }
            finally {
                await directory.close();
            }
        }
    }
    finally {
        await handle.close().catch(() => { });
        // temporary is an exclusive file in the already verified private parent.
        if (exists)
            await unlink(temporary).catch(() => { });
    }
}
/**
 * Owns identity/state and the existing security runtime, including its Python broker.
 * All public mutations serialize; close is terminal. No DSH fallback or host tools.
 */
export class NodeRuntime {
    options;
    dir;
    stateDir;
    identityFile;
    metadataFile;
    queue = Promise.resolve();
    closed = false;
    preflightDone = false;
    metadata;
    runtime;
    config;
    roots = [];
    lastError;
    responses = new Set();
    constructor(options) {
        this.options = options;
        this.dir = path.resolve(options.dir);
        this.stateDir = path.join(this.dir, 'state');
        this.identityFile = path.join(this.dir, 'identity.pem');
        this.metadataFile = path.join(this.dir, 'node.json');
    }
    serial(action) {
        const operation = this.queue.then(action).catch(error => {
            this.lastError = safeError(error);
            throw this.lastError;
        });
        this.queue = operation.then(() => { }, () => { });
        return operation;
    }
    async preflight() {
        if (windows) {
            await windowsPython();
            this.preflightDone = true;
            return;
        }
        requireThat(['darwin', 'linux', 'android'].includes(process.platform), 'NODE_PLATFORM_UNSUPPORTED');
        requireThat(typeof process.getuid === 'function' && (process.getuid() !== 0 || this.options.allowRoot === true), 'UNPRIVILEGED_UNIX_REQUIRED');
        if (this.preflightDone)
            return;
        try {
            // Android：app 域直接 exec 快照 ELF 恒 EACCES，与壳侧一致走 /system/bin/linker64
            // 加载。linker64 保留原始 exec argv（argv[0] 是 linker64 而非 python 路径），CPython
            // 无法由 argv[0] 推出前缀，而 -I 又会忽略 PYTHONHOME；故 Android 探针去掉 -I，stdlib
            // 定位交给 androidLoaderEnv 显式给出的 PYTHONHOME（最小 env、无 PYTHONPATH，隔离面不变）。
            const real = androidPython();
            const wrap = androidSpawnWrapper(real || '/usr/bin/python3');
            const probeArgs = ['-c', 'import os,sys; assert sys.version_info >= (3,8); assert os.O_NOFOLLOW and os.O_DIRECTORY; import ctypes,fcntl,resource'];
            await execFileAsync(wrap.file, real ? [...wrap.prefix, ...probeArgs] : ['-I', ...probeArgs], { env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', ...androidLoaderEnv() }, timeout: 5000, maxBuffer: 4096 });
        }
        catch (error) {
            // 保留底层原因（exit code / 首行 stderr），否则现场只剩不可诊断的 PYTHON_UNAVAILABLE
            const detail = error instanceof Error ? error.message.split('\n').slice(0, 2).join(' | ').slice(0, 300) : undefined;
            throw new NodeRuntimeError('PYTHON_UNAVAILABLE', detail);
        }
        this.preflightDone = true;
    }
    async identity() {
        if (this.metadata)
            return;
        await mkdir(this.dir, { recursive: true, mode: 0o700 });
        await privateDirectory(this.dir, true);
        if (windows)
            await protectWindowsDirectory(this.dir);
        await chmod(this.dir, 0o700);
        await mkdir(this.stateDir, { mode: 0o700, recursive: true });
        await privateDirectory(this.stateDir, true);
        await chmod(this.stateDir, 0o700);
        const stored = await readPrivate(this.metadataFile);
        let privatePem = await readPrivate(this.identityFile);
        if (!privatePem) {
            requireThat(!stored, 'NODE_IDENTITY_MISSING');
            const key = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
            try {
                await writePrivate(this.identityFile, key, true);
            }
            catch (error) {
                if (error.code !== 'EEXIST')
                    throw error;
            }
            privatePem = await readPrivate(this.identityFile);
        }
        requireThat(privatePem, 'NODE_IDENTITY_MISSING');
        let publicKey;
        try {
            const key = createPrivateKey(privatePem);
            requireThat(key.asymmetricKeyType === 'ed25519', 'NODE_IDENTITY_INVALID');
            publicKey = createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString();
        }
        catch {
            throw new NodeRuntimeError('NODE_IDENTITY_INVALID');
        }
        const nodeId = 'wb-node-' + protocol.nodeKeyId(publicKey).slice(0, 40);
        if (stored) {
            let value;
            try {
                value = JSON.parse(stored);
            }
            catch {
                throw new NodeRuntimeError('NODE_IDENTITY_INVALID');
            }
            requireThat(value?.version === 1 && value.nodeId === nodeId && value.publicKey === publicKey
                && typeof value.name === 'string' && value.name.trim() && value.name.length <= 255
                && Number.isSafeInteger(value.createdAt), 'NODE_IDENTITY_INVALID');
            this.metadata = value;
        }
        else {
            const value = { version: 1, nodeId, publicKey, name: hostname().slice(0, 255) || nodeId, createdAt: Date.now() };
            await writePrivate(this.metadataFile, JSON.stringify(value));
            this.metadata = value;
        }
    }
    /** Validate a proposed export without restarting transport or changing identity/state. */
    async validateRoots(input) {
        await this.preflight();
        requireThat(Array.isArray(input), 'INVALID_WORKSPACE_ROOT');
        const candidates = new Set();
        for (const value of input) {
            requireThat(typeof value === 'string' && path.isAbsolute(value) && !(windows ? /[\x00-\x1f\x7f]/ : /[\\\x00-\x1f\x7f]/).test(value), 'INVALID_WORKSPACE_ROOT');
            const root = path.normalize(value);
            if (root === path.parse(root).root)
                continue;
            candidates.add(root);
        }
        // When the registry includes a parent and child, keep only the narrower roots.
        const roots = [...candidates].filter(root => ![...candidates].some(other => root !== other && within(root, other))).sort();
        requireThat(roots.length > 0, 'NO_WORKSPACE_ROOTS');
        requireThat(roots.length <= 64, 'INVALID_WORKSPACES');
        for (const root of roots) {
            requireThat(![this.dir, path.resolve(this.options.keyStore.dir)].some(sensitive => overlaps(root, sensitive)), 'SENSITIVE_ROOT_OVERLAP');
            await privateDirectory(root, true);
        }
        return roots;
    }
    async stop() {
        const runtime = this.runtime;
        this.runtime = undefined;
        for (const response of this.responses)
            response.destroy();
        this.responses.clear();
        if (runtime)
            await runtime.close();
    }
    async prepareInternal(refreshReference = false) {
        requireThat(!this.closed, 'NODE_RUNTIME_CLOSED');
        try {
            await this.preflight();
            await this.options.keyStore.ensureReady();
            requireThat(!this.options.keyStore.degraded, 'KEY_STORE_UNAVAILABLE');
            await this.identity();
            const roots = await this.validateRoots(await this.options.getRoots());
            let reference = this.config?.dshRef;
            if (refreshReference) {
                // Startup may precede tunnel discovery; only pairing requires a public locator.
                try {
                    reference = await this.dshReference();
                }
                catch {
                    reference = undefined;
                }
                if (this.config)
                    this.config.dshRef = reference;
            }
            if (this.runtime?.running && sameRoots(roots, this.roots)) {
                this.lastError = undefined;
                return;
            }
            await this.stop();
            const previousRoots = await readPrivate(path.join(this.stateDir, 'roots.json'));
            if (previousRoots && !sameRoots(JSON.parse(previousRoots), roots)) {
                await writePrivate(path.join(this.stateDir, 'pairing.json'), JSON.stringify({ digest: '', expiresAt: 0 }));
            }
            const catalogFile = path.join(this.stateDir, 'catalog-workspaces.json');
            const stored = await readPrivate(catalogFile);
            if (stored) {
                const catalog = JSON.parse(stored);
                requireThat(Array.isArray(catalog), 'INVALID_WORKSPACE_CATALOG');
                const retained = catalog.filter(ws => ws && typeof ws.root === 'string' && roots.some(root => within(root, ws.root)));
                if (retained.length !== catalog.length)
                    await writePrivate(catalogFile, JSON.stringify(retained));
            }
            this.config = {
                nodeId: this.metadata.nodeId, name: this.metadata.name, privateKeyFile: this.identityFile,
                issuerKeys: {}, stateDir: this.stateDir, host: '127.0.0.1', port: 0, allowFileOnly: true,
                allowRoot: this.options.allowRoot === true,
                workspaces: roots.map(root => ({ workspaceId: 'root-' + sha256(root).slice(0, 40), root, policyVersion: 1 })),
                ...(reference ? { dshRef: reference } : {}),
            };
            this.roots = roots;
            await writePrivate(path.join(this.stateDir, 'roots.json'), JSON.stringify(roots));
            this.runtime = await startSecurityNode(this.config, protocol);
            this.lastError = undefined;
        }
        catch (error) {
            await this.stop();
            throw error;
        }
    }
    /** Idempotent startup. Reconciles exact roots and restarts if the registry changes. */
    prepare() { return this.serial(() => this.prepareInternal(true)); }
    /** Called before API-key/CORS middleware; the security runtime owns the entire /v1/ protocol. */
    handle(req, res) {
        if (!req.url?.startsWith('/v1/'))
            return false;
        if (!this.runtime?.running || this.closed || this.responses.size >= 64) {
            res.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store' });
            res.end(JSON.stringify({ ok: false, error: { code: 'NODE_RUNTIME_UNAVAILABLE' } }));
            return true;
        }
        this.responses.add(res);
        const timer = setTimeout(() => res.destroy(), 10_000);
        const done = () => { clearTimeout(timer); this.responses.delete(res); };
        res.once('finish', done);
        res.once('close', done);
        this.runtime.server.emit('request', req, res);
        return true;
    }
    status() {
        const identity = this.runtime?.identity;
        return {
            nodeId: this.metadata?.nodeId, name: this.metadata?.name || hostname(),
            running: !this.closed && this.runtime?.running === true, roots: [...this.roots],
            publicKey: this.metadata?.publicKey, keyId: identity?.keyId, instanceId: identity?.instanceId,
            isolation: identity ? structuredClone(identity.isolation) : undefined,
            platform: process.platform,
            ...(this.lastError ? { error: this.lastError.message, errorCode: this.lastError.code } : {}),
        };
    }
    async dshReference() {
        const value = await this.options.getDshRef();
        let url;
        try {
            url = new URL(value?.baseUrl);
        }
        catch {
            throw new NodeRuntimeError('DSH_PUBLIC_URL_REQUIRED');
        }
        const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
        const local = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')
            || host === '::' || host === '::1' || host.startsWith('fc') && isIP(host) === 6 || host.startsWith('fd') && isIP(host) === 6
            || host.startsWith('fe80:') || /^(0|10|127|169\.254|192\.168)\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
        requireThat(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash && !local, 'DSH_PUBLIC_URL_REQUIRED');
        requireThat(typeof value?.apiKey === 'string' && value.apiKey.length <= 8192 && !/[\r\n]/.test(value.apiKey), 'DSH_MANAGED_KEY_REQUIRED');
        const verified = this.options.keyStore.verifyDataToken(value.apiKey);
        const record = verified.ok && verified.keyId ? this.options.keyStore.get(verified.keyId) : undefined;
        requireThat(record?.source === 'managed' && record.status === 'active' && !record.custom && !record.expiresAt, 'DSH_MANAGED_KEY_REQUIRED');
        // Only a stable locator crosses the protocol boundary. The key stays in ApiKeyStore.
        // WorkBuddy resolves a mapping's one-time read credential, so the public URL may drift safely.
        if (value?.mappingId !== undefined) {
            requireThat(typeof value.mappingId === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(value.mappingId), 'DSH_MAPPING_REQUIRED');
            return { kind: 'mapping', mappingId: value.mappingId };
        }
        return { kind: 'direct', apiBaseUrl: url.href.replace(/\/$/, '') };
    }
    createPairing() {
        return this.serial(async () => {
            await this.prepareInternal();
            const dshRef = await this.dshReference();
            requireThat(this.runtime?.running && this.config && this.metadata, 'NODE_RUNTIME_UNAVAILABLE');
            // startSecurityNode closes over this exact object; never replace it here.
            this.config.dshRef = dshRef;
            const secret = randomBytes(32).toString('hex');
            const expiresAt = Date.now() + PAIRING_TTL_MS;
            await writePrivate(path.join(this.stateDir, 'pairing.json'), JSON.stringify({ digest: sha256(secret), expiresAt }));
            const pairingCode = 'wbpair1.' + Buffer.from(JSON.stringify({ nodeId: this.metadata.nodeId,
                publicKey: this.metadata.publicKey, secret, expiresAt })).toString('base64url');
            this.lastError = undefined;
            return { pairingCode, expiresAt, nodeId: this.metadata.nodeId, name: this.metadata.name };
        });
    }
    /** Stop transport/broker without discarding identity; prepare can resume it. */
    pause() {
        return this.serial(async () => {
            requireThat(!this.closed, 'NODE_RUNTIME_CLOSED');
            await this.stop();
        });
    }
    /** Destroy forwarded responses, close the loopback listener and await broker exit. */
    close() {
        this.closed = true;
        return this.serial(() => this.stop());
    }
}
//# sourceMappingURL=node-runtime.js.map