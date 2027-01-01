/**
 * dsh-web-service - oneNat Relay (direct Device Authorization Flow)
 *
 * Registers this DSH instance directly to oneNat using an RFC 8628-inspired
 * device code flow (like `gh auth login`). No host-platform dependency or coupling.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { rejectAdmin } from './api-keys.js';
import { sendJson } from './router.js';
import { OnenatTunnel } from './onenat-tunnel.js';
export const DEFAULT_ONENAT_URL = (process.env.DSH_ONENAT_URL || 'https://natpass.yikaihui.com').replace(/\/+$/, '');
export const ONENAT_PROJECT_URL = 'https://github.com/toddpan/onenat';
export function cleanOnenatServerUrl(input) {
    const raw = typeof input === 'string' ? input.trim() : '';
    if (!raw || raw.length > 2048 || /[\\\u0000-\u0020\u007f]/.test(raw)) {
        throw new Error('oneNat 服务地址无效');
    }
    let url;
    try {
        url = new URL(raw);
    }
    catch {
        throw new Error('oneNat 服务地址格式无效，请输入完整 URL');
    }
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
        throw new Error('oneNat 服务地址必须使用 HTTPS（本机测试可使用回环 HTTP）');
    }
    if (url.username || url.password || url.search || url.hash) {
        throw new Error('oneNat 服务地址不能包含账号、查询参数或片段');
    }
    return url.href.replace(/\/+$/, '');
}
async function atomicWriteJson(file, value) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = file + '.' + randomBytes(6).toString('hex') + '.tmp';
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, file);
}
export class OnenatRelay {
    config;
    keys;
    options;
    tunnel;
    defaultServerUrl;
    dir;
    recordFile;
    managedKeyFile;
    fetcher;
    setupToken = randomBytes(32).toString('hex');
    record;
    loaded = false;
    pending;
    pollTimer;
    remoteStatusTimer;
    queue = Promise.resolve();
    lastError = '';
    closed = false;
    constructor(config, keys, options, dependencies = {}) {
        this.config = config;
        this.keys = keys;
        this.options = options;
        this.dir = path.join(keys.dir, 'onenat-relay');
        this.recordFile = path.join(this.dir, 'relay.json');
        this.managedKeyFile = path.join(this.dir, 'managed-key.json');
        this.fetcher = dependencies.fetch ?? globalThis.fetch;
        this.defaultServerUrl = (config.defaultOnenatUrl || DEFAULT_ONENAT_URL).replace(/\/+$/, '');
        if (!dependencies.tunnel)
            this.adoptLegacyOnenatStateSync();
        this.tunnel = dependencies.tunnel ?? new OnenatTunnel({
            dir: path.join(this.dir, 'onenat'),
            onLocalPort: options.getLocalPort,
            fetch: this.fetcher,
        });
    }
    adoptLegacyOnenatStateSync() {
        const targetDir = path.join(this.dir, 'onenat');
        const targetPrivate = path.join(targetDir, 'private.json');
        if (existsSync(targetPrivate))
            return;
        const legacyDir = path.join(this.keys.dir, 'node-connection', 'onenat');
        const legacyPrivate = path.join(legacyDir, 'private.json');
        if (!existsSync(legacyPrivate))
            return;
        try {
            const legacy = JSON.parse(readFileSync(legacyPrivate, 'utf8'));
            const clientId = typeof legacy?.clientId === 'string' ? legacy.clientId.trim() : '';
            if (!clientId || !/^[A-Za-z0-9_-]{16,80}$/.test(clientId))
                return;
            mkdirSync(targetDir, { recursive: true, mode: 0o700 });
            writeFileSync(targetPrivate, JSON.stringify({ clientId }, null, 2) + '\n', { mode: 0o600 });
            try {
                const instFile = path.join(legacyDir, 'installed.json');
                if (existsSync(instFile)) {
                    const instRaw = readFileSync(instFile, 'utf8');
                    const inst = JSON.parse(instRaw);
                    if (inst && typeof inst.asset === 'string' && /^[A-Za-z0-9_.-]+$/.test(inst.asset)) {
                        const srcBin = path.join(legacyDir, inst.asset);
                        const dstBin = path.join(targetDir, inst.asset);
                        if (existsSync(srcBin)) {
                            copyFileSync(srcBin, dstBin);
                            try {
                                chmodSync(dstBin, 0o700);
                            }
                            catch { /* ignore */ }
                            writeFileSync(path.join(targetDir, 'installed.json'), instRaw, { mode: 0o600 });
                        }
                    }
                }
            }
            catch { /* optional binary cache copy */ }
        }
        catch { /* ignore malformed legacy state */ }
    }
    async ensureLoaded() {
        if (this.loaded)
            return;
        try {
            const raw = JSON.parse(await readFile(this.recordFile, 'utf8'));
            if (raw && typeof raw.serverUrl === 'string' && (raw.deviceTokenSealed || raw.deviceTokenPlain)) {
                this.record = {
                    serverUrl: cleanOnenatServerUrl(raw.serverUrl),
                    owner: typeof raw.owner === 'string' ? raw.owner : '',
                    deviceName: typeof raw.deviceName === 'string' && raw.deviceName.trim() ? raw.deviceName.trim() : hostname(),
                    ...(typeof raw.deviceTokenSealed === 'string' ? { deviceTokenSealed: raw.deviceTokenSealed } : {}),
                    ...(typeof raw.deviceTokenPlain === 'string' ? { deviceTokenPlain: raw.deviceTokenPlain } : {}),
                    autoStart: raw.autoStart !== false,
                    boundAt: typeof raw.boundAt === 'number' ? raw.boundAt : Date.now(),
                };
            }
        }
        catch (err) {
            if (err?.code !== 'ENOENT')
                this.lastError = 'oneNat 绑定记录已损坏，请重新绑定';
        }
        this.loaded = true;
    }
    async saveRecord(rec) {
        await atomicWriteJson(this.recordFile, rec);
        this.record = rec;
    }
    async clearRecord() {
        this.record = undefined;
        await unlink(this.recordFile).catch(() => { });
    }
    async readDeviceToken() {
        await this.ensureLoaded();
        if (!this.record)
            return undefined;
        await this.keys.ensureReady();
        if (this.record.deviceTokenSealed) {
            const opened = this.keys.openCredential(this.record.deviceTokenSealed);
            if (opened)
                return opened;
        }
        if (this.record.deviceTokenPlain)
            return this.record.deviceTokenPlain;
        return undefined;
    }
    async storeDeviceToken(input) {
        await this.keys.ensureReady();
        const sealed = this.keys.sealCredential(input.token);
        const rec = {
            serverUrl: input.serverUrl,
            owner: input.owner,
            deviceName: input.deviceName,
            ...(sealed ? { deviceTokenSealed: sealed } : { deviceTokenPlain: input.token }),
            autoStart: input.autoStart,
            boundAt: Date.now(),
        };
        await this.saveRecord(rec);
    }
    async managedKey() {
        await this.keys.ensureReady();
        let id;
        try {
            id = JSON.parse(await readFile(this.managedKeyFile, 'utf8')).id;
        }
        catch (err) {
            if (err?.code !== 'ENOENT')
                id = undefined;
        }
        if (id) {
            const known = this.keys.list().find(k => k.id === id && k.source === 'managed' && !k.custom && k.status === 'active' && !k.expiresAt);
            if (known) {
                const revealed = await this.keys.reveal(id);
                if (revealed && revealed !== 'unrecoverable' && this.keys.verifyDataToken(revealed.plaintext).ok) {
                    await this.keys.setAuthEnabled(true);
                    return { id, plaintext: revealed.plaintext };
                }
            }
        }
        const created = await this.keys.create({
            name: 'oneNat Relay（自动托管）',
            note: 'oneNat 公网中继自动托管的访问密钥，用于外部授权方调用本机 DSH API',
        });
        await atomicWriteJson(this.managedKeyFile, { id: created.view.id });
        await this.keys.setAuthEnabled(true);
        return { id: created.view.id, plaintext: created.plaintext };
    }
    async revokeManagedKey() {
        try {
            const data = JSON.parse(await readFile(this.managedKeyFile, 'utf8'));
            if (typeof data?.id === 'string' && data.id) {
                await this.keys.ensureReady();
                await this.keys.revoke(data.id).catch(() => { });
            }
        }
        catch { /* ignore */ }
        await unlink(this.managedKeyFile).catch(() => { });
    }
    serial(work) {
        const result = this.queue.then(async () => {
            if (this.closed)
                throw new Error('oneNat Relay 服务已停止');
            return work();
        });
        this.queue = result.catch(() => { });
        return result;
    }
    localGui(req) {
        const port = this.options.getMainPort();
        if (!port || req.socket.localPort !== port)
            return false;
        if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress || ''))
            return false;
        if (req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || req.headers['forwarded'])
            return false;
        try {
            const host = new URL('http://' + req.headers.host);
            if (!['127.0.0.1', 'localhost', '[::1]'].includes(host.hostname) || Number(host.port) !== port)
                return false;
            if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(String(req.headers['sec-fetch-site'])))
                return false;
            if (req.headers.origin && req.headers.origin !== host.origin)
                return false;
            return true;
        }
        catch {
            return false;
        }
    }
    localSetupToken(req) { return this.localGui(req) ? this.setupToken : undefined; }
    localSetupAuthorized(req) {
        return this.localGui(req) && req.headers['x-relay-setup-token'] === this.setupToken;
    }
    async status() {
        await this.ensureLoaded();
        const tunnel = await this.tunnel.status();
        const pending = this.pending && Date.now() < this.pending.expiresAt ? {
            serverUrl: this.pending.serverUrl,
            userCode: this.pending.userCode,
            verificationUri: this.pending.verificationUri,
            verificationUriComplete: this.pending.verificationUriComplete,
            expiresAt: this.pending.expiresAt,
            intervalSec: this.pending.intervalSec,
            deviceName: this.pending.deviceName,
        } : undefined;
        if (this.pending && Date.now() >= this.pending.expiresAt) {
            this.clearPending();
        }
        return {
            bound: !!this.record,
            serverUrl: this.record?.serverUrl || pending?.serverUrl || this.defaultServerUrl,
            defaultServerUrl: this.defaultServerUrl,
            owner: this.record?.owner || '',
            deviceName: this.record?.deviceName || hostname(),
            autoStart: this.record?.autoStart ?? true,
            ...(pending ? { pendingAuth: pending } : {}),
            tunnel,
            ...(this.lastError ? { error: this.lastError } : {}),
        };
    }
    clearPending() {
        clearTimeout(this.pollTimer);
        this.pollTimer = undefined;
        this.pending = undefined;
    }
    /** Step 1: Request a device code from oneNat and start polling in the background. */
    async startDeviceAuth(input = {}) {
        return this.serial(async () => {
            await this.ensureLoaded();
            const serverUrl = cleanOnenatServerUrl(input.serverUrl || this.record?.serverUrl || this.defaultServerUrl);
            const deviceName = (typeof input.name === 'string' ? input.name.trim() : '') || this.record?.deviceName || hostname();
            if (deviceName.length > 64)
                throw new Error('设备名称不能超过 64 字符');
            const state = await this.tunnel.status();
            const response = await this.fetcher(serverUrl + '/api/device/code', {
                method: 'POST',
                redirect: 'error',
                headers: { 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify({ client_id: state.clientId, name: deviceName, app_type: 'dsh-web-service' }),
                signal: AbortSignal.timeout(15_000),
            });
            const body = await response.json().catch(() => ({}));
            if (!response.ok) {
                throw new Error(typeof body.error === 'string' ? body.error : `获取设备码失败：HTTP ${response.status}`);
            }
            const deviceCode = String(body.device_code || '');
            const userCode = String(body.user_code || '');
            const verificationUri = String(body.verification_uri || serverUrl + '/device');
            const verificationUriComplete = String(body.verification_uri_complete || verificationUri + '?code=' + encodeURIComponent(userCode));
            const expiresIn = Math.max(60, Math.min(3600, Number(body.expires_in) || 600));
            const intervalSec = Math.max(2, Math.min(15, Number(body.interval) || 3));
            if (!deviceCode || !userCode)
                throw new Error('oneNat 返回的设备码格式无效，请检查服务端版本');
            this.clearPending();
            this.lastError = '';
            this.pending = {
                serverUrl,
                deviceCode,
                userCode,
                verificationUri,
                verificationUriComplete,
                expiresAt: Date.now() + expiresIn * 1000,
                intervalSec,
                deviceName,
            };
            this.schedulePoll(intervalSec * 1000);
            return {
                serverUrl,
                userCode,
                verificationUri,
                verificationUriComplete,
                expiresAt: this.pending.expiresAt,
                intervalSec,
                deviceName,
            };
        });
    }
    schedulePoll(delayMs) {
        clearTimeout(this.pollTimer);
        if (this.closed || !this.pending)
            return;
        this.pollTimer = setTimeout(() => { void this.pollOnce(); }, delayMs);
        this.pollTimer.unref?.();
    }
    async pollOnce() {
        const current = this.pending;
        if (!current || this.closed)
            return;
        if (Date.now() >= current.expiresAt) {
            this.clearPending();
            this.lastError = '设备码已过期，请重新生成';
            return;
        }
        try {
            const response = await this.fetcher(current.serverUrl + '/api/device/token', {
                method: 'POST',
                redirect: 'error',
                headers: { 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify({ device_code: current.deviceCode }),
                signal: AbortSignal.timeout(15_000),
            });
            const body = await response.json().catch(() => ({}));
            if (this.pending !== current || this.closed)
                return;
            if (!response.ok) {
                const code = String(body.error || '');
                if (code === 'access_denied') {
                    this.clearPending();
                    this.lastError = '用户已在 oneNat 网页端拒绝本次绑定';
                    return;
                }
                if (code === 'expired_token') {
                    this.clearPending();
                    this.lastError = '设备码已过期，请重新生成';
                    return;
                }
                // Transient server error: back off slightly and keep trying until expiry
                this.schedulePoll(Math.min(10_000, (current.intervalSec + 2) * 1000));
                return;
            }
            const status = String(body.status || '');
            if (status === 'authorization_pending') {
                this.schedulePoll(current.intervalSec * 1000);
                return;
            }
            if (status === 'slow_down') {
                current.intervalSec = Math.min(15, Number(body.interval) || current.intervalSec + 2);
                this.schedulePoll(current.intervalSec * 1000);
                return;
            }
            if (status === 'approved') {
                const token = String(body.device_token || '');
                if (!token.startsWith('ond-')) {
                    this.clearPending();
                    this.lastError = 'oneNat 未返回有效设备令牌';
                    return;
                }
                const owner = String(body.owner || '');
                const deviceName = String(body.name || current.deviceName || hostname()).trim();
                const serverUrl = current.serverUrl;
                this.clearPending();
                await this.serial(async () => {
                    await this.storeDeviceToken({ serverUrl, owner, deviceName, token, autoStart: true });
                    await this.connectInternal();
                }).catch((err) => {
                    this.lastError = err?.message || 'oneNat 隧道建立失败';
                });
                return;
            }
            this.schedulePoll(current.intervalSec * 1000);
        }
        catch {
            if (this.pending === current && !this.closed) {
                this.schedulePoll(Math.min(10_000, (current.intervalSec + 2) * 1000));
            }
        }
    }
    async cancelDeviceAuth() {
        this.clearPending();
        this.lastError = '';
        return this.status();
    }
    async onenatApi(endpoint, body) {
        const token = await this.readDeviceToken();
        if (!token || !this.record)
            throw Object.assign(new Error('尚未绑定 oneNat 设备'), { status: 400 });
        const response = await this.fetcher(this.record.serverUrl + endpoint, {
            method: body === undefined ? 'GET' : 'POST',
            redirect: 'error',
            headers: {
                accept: 'application/json',
                authorization: 'Bearer ' + token,
                ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
            signal: AbortSignal.timeout(20_000),
        });
        const data = await response.json().catch(() => ({}));
        return { status: response.status, data };
    }
    async refreshRemote() {
        const state = await this.tunnel.status();
        if (!state.running || !state.clientId || !this.record)
            return;
        const { status, data } = await this.onenatApi('/api/client/status?client_id=' + encodeURIComponent(state.clientId));
        if (status === 401) {
            clearInterval(this.remoteStatusTimer);
            await this.tunnel.stop();
            await this.clearRecord();
            this.lastError = 'oneNat 设备授权已被撤销，请重新绑定';
            return;
        }
        if (status >= 200 && status < 300) {
            await this.tunnel.updateRemoteState(data);
        }
    }
    monitorRemote() {
        clearInterval(this.remoteStatusTimer);
        let busy = false;
        let ticks = 0;
        this.remoteStatusTimer = setInterval(() => {
            if (busy || this.closed)
                return;
            ticks++;
            busy = true;
            void (async () => {
                const st = await this.tunnel.status();
                // Poll every 2s while connecting; relax to ~14s once online.
                if (st.phase === 'online' && ticks % 7 !== 0)
                    return;
                await this.refreshRemote();
            })().catch((err) => { this.lastError = err.message; }).finally(() => { busy = false; });
        }, 2_000);
        this.remoteStatusTimer.unref?.();
    }
    async connectInternal() {
        await this.ensureLoaded();
        if (!this.record)
            throw new Error('尚未绑定 oneNat，请先获取设备码完成绑定');
        const service = await this.options.startService();
        if (!service.ok)
            throw new Error(service.error);
        const { plaintext: apiKey } = await this.managedKey();
        const state = await this.tunnel.status();
        const { status, data } = await this.onenatApi('/api/client/bootstrap', {
            client_id: state.clientId,
            name: this.record.deviceName,
            protocol: 'https',
            local_port: this.options.getLocalPort(),
            app_type: 'dsh-web-service',
            api_key: apiKey,
        });
        if (status === 401) {
            await this.tunnel.stop();
            await this.clearRecord();
            throw new Error('oneNat 设备授权已失效或被撤销，请重新绑定');
        }
        if (status < 200 || status >= 300) {
            throw new Error(typeof data.error === 'string' ? data.error : `oneNat 注册失败：HTTP ${status}`);
        }
        await this.tunnel.startManaged({
            config: String(data.config || ''),
            clientId: String(data.client_id || state.clientId),
            mappingId: String(data.mapping_id || ''),
            tunnelId: String(data.tunnel_id || ''),
            serverUrl: this.record.serverUrl,
            name: String(data.name || this.record.deviceName),
            protocol: data.protocol === 'tcp' ? 'tcp' : 'https',
            subdomain: String(data.subdomain || ''),
            remotePort: Number(data.remote_port || 0),
        });
        if (!this.record.autoStart) {
            await this.saveRecord({ ...this.record, autoStart: true });
        }
        await this.refreshRemote().catch(() => { });
        this.lastError = '';
        this.monitorRemote();
        return this.status();
    }
    start() {
        return this.serial(async () => {
            try {
                return await this.connectInternal();
            }
            catch (err) {
                this.lastError = err?.message || 'oneNat 连接失败';
                throw err;
            }
        });
    }
    stop() {
        return this.serial(async () => {
            clearInterval(this.remoteStatusTimer);
            await this.ensureLoaded();
            if (this.record)
                await this.saveRecord({ ...this.record, autoStart: false });
            await this.tunnel.stop();
            this.lastError = '';
            return this.status();
        });
    }
    unbind() {
        return this.serial(async () => {
            this.clearPending();
            clearInterval(this.remoteStatusTimer);
            await this.ensureLoaded();
            if (this.record) {
                await this.onenatApi('/api/client/revoke', {}).catch(() => { });
            }
            await this.tunnel.stop();
            await this.revokeManagedKey();
            await this.clearRecord();
            this.lastError = '';
            return this.status();
        });
    }
    async restore() {
        try {
            await this.ensureLoaded();
            if (!this.record) {
                console.log('[dsh-web-service] 提示：尚未绑定 oneNat 公网中继，无桌面服务器可运行 dsh-onenat login 完成授权');
                return;
            }
            if (!this.record.autoStart)
                return;
            await this.serial(() => this.connectInternal());
        }
        catch (err) {
            this.lastError = err?.message || 'oneNat 自动重连失败';
        }
    }
    checkClientUpdate() {
        return this.tunnel.checkUpdate();
    }
    installClient(options = {}) {
        return this.serial(() => this.tunnel.installClient(options));
    }
    upgradeClient(force) {
        return this.serial(() => this.tunnel.upgrade({ force }));
    }
    async clientLogs() {
        return { lines: this.tunnel.tailLogs(80) };
    }
    async close() {
        this.closed = true;
        this.clearPending();
        clearInterval(this.remoteStatusTimer);
        await this.queue.catch(() => { });
        await this.tunnel.close();
    }
}
async function readJsonBody(req) {
    if (!req.headers['content-type'])
        return {};
    if (req.headers['content-encoding'] || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
        throw Object.assign(new Error('请使用 JSON 请求'), { status: 415 });
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
        size += chunk.length;
        if (size > 16_384)
            throw Object.assign(new Error('请求体过大'), { status: 413 });
        chunks.push(Buffer.from(chunk));
    }
    const text = Buffer.concat(chunks).toString('utf8').trim();
    if (!text)
        return {};
    try {
        const value = JSON.parse(text);
        if (!value || Array.isArray(value) || typeof value !== 'object')
            throw new Error();
        return value;
    }
    catch {
        throw Object.assign(new Error('请求 JSON 无效'), { status: 400 });
    }
}
export function registerOnenatRelayRoutes(router, config, keys, relay) {
    router.get('/onenat-relay/local-token', (req, res) => {
        res.removeHeader('Access-Control-Allow-Origin');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        const token = relay.localSetupToken(req);
        sendJson(res, token ? 200 : 403, token
            ? { ok: true, data: { token } }
            : { ok: false, error: '请在本机 DSH 界面中操作，或输入管理令牌' });
    }, { auth: 'admin' });
    const register = (method, endpoint, action) => {
        router.add(method, '/onenat-relay' + endpoint, async (req, res) => {
            if (!relay.localSetupAuthorized(req) && await rejectAdmin(req, res, keys, config))
                return;
            try {
                sendJson(res, 200, { ok: true, data: await action(req) });
            }
            catch (err) {
                sendJson(res, err?.status || 400, {
                    ok: false,
                    code: err?.code || 'ONENAT_RELAY_FAILED',
                    error: err?.message || 'oneNat Relay 操作失败',
                });
            }
        }, { auth: 'admin', deferBody: method === 'POST' });
    };
    register('GET', '', () => relay.status());
    register('POST', '/device/start', async (req) => {
        const body = await readJsonBody(req);
        return relay.startDeviceAuth({
            serverUrl: typeof body.serverUrl === 'string' ? body.serverUrl : undefined,
            name: typeof body.name === 'string' ? body.name : undefined,
        });
    });
    register('POST', '/device/cancel', () => relay.cancelDeviceAuth());
    register('POST', '/start', () => relay.start());
    register('POST', '/stop', () => relay.stop());
    register('POST', '/unbind', () => relay.unbind());
    register('GET', '/client/update', () => relay.checkClientUpdate());
    register('POST', '/client/install', async (req) => {
        const body = await readJsonBody(req);
        return relay.installClient({ force: body.force === true });
    });
    register('POST', '/client/upgrade', async (req) => {
        const body = await readJsonBody(req);
        return relay.upgradeClient(body.force === true);
    });
    register('GET', '/client/logs', () => relay.clientLogs());
}
//# sourceMappingURL=onenat-relay.js.map