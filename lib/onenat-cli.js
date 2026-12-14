#!/usr/bin/env node
/**
 * dsh-onenat — 无桌面/终端场景下的 oneNat 公网中继 CLI（类 `gh auth login` 体验）
 *
 * 用法：
 *   dsh-onenat login [--server https://natpass.yikaihui.com] [--name 设备名] [--port 31800] [--dsh-home ~/.dsh] [--json]
 *   dsh-onenat status [--port 31800] [--dsh-home ~/.dsh] [--json]
 *   dsh-onenat logout [--port 31800] [--dsh-home ~/.dsh]
 *   dsh-onenat logs   [--port 31800] [--dsh-home ~/.dsh]
 *
 * 智能双模式：
 *   1. 检测到本机 DSH 正在运行时，直连本机 127.0.0.1:<port> 管理端点（读取 admin-token），
 *      浏览器点「确认」后立即热拉起隧道上线，无需重启 DSH；
 *   2. 若 DSH 尚未启动，自动走离线预绑定模式：直连 oneNat 完成设备码授权并写入
 *      $DSH_HOME/dsh-web-service/onenat-relay/relay.json，待 DSH 启动后自动建连上线。
 */
import { access, chmod, copyFile, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { homedir, hostname } from 'node:os';
import path from 'node:path';
import { ApiKeyStore } from './api-keys-store.js';
const DEFAULT_ONENAT_URL = (process.env.DSH_ONENAT_URL || 'https://natpass.yikaihui.com').replace(/\/+$/, '');
function cleanOnenatServerUrl(input) {
    const raw = typeof input === 'string' ? input.trim() : '';
    if (!raw)
        throw new Error('请输入 oneNat 服务地址');
    let url;
    try {
        url = new URL(raw);
    }
    catch {
        throw new Error('oneNat 服务地址格式无效，例如 https://natpass.yikaihui.com');
    }
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
        throw new Error('oneNat 服务地址必须使用 HTTPS（本机测试允许 http://127.0.0.1）');
    }
    if (url.username || url.password || url.search || url.hash) {
        throw new Error('oneNat 服务地址不能包含账号、查询参数或片段');
    }
    return url.href.replace(/\/+$/, '');
}
function parseArgs(argv) {
    const args = argv.slice(2);
    let command = '';
    let server;
    let name;
    let port;
    let dshHome = process.env.DSH_HOME || path.join(homedir(), '.dsh');
    let json = false;
    let timeoutSec = 600;
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (!a.startsWith('-') && !command) {
            command = a;
            continue;
        }
        if (a === '-h' || a === '--help') {
            command = 'help';
            continue;
        }
        if (a === '--json') {
            json = true;
            continue;
        }
        if (a === '--server' || a === '-s') {
            server = args[++i];
            continue;
        }
        if (a.startsWith('--server=')) {
            server = a.slice('--server='.length);
            continue;
        }
        if (a === '--name' || a === '-n') {
            name = args[++i];
            continue;
        }
        if (a.startsWith('--name=')) {
            name = a.slice('--name='.length);
            continue;
        }
        if (a === '--port' || a === '-p') {
            port = Number(args[++i]) || undefined;
            continue;
        }
        if (a.startsWith('--port=')) {
            port = Number(a.slice('--port='.length)) || undefined;
            continue;
        }
        if (a === '--dsh-home') {
            dshHome = args[++i] || dshHome;
            continue;
        }
        if (a.startsWith('--dsh-home=')) {
            dshHome = a.slice('--dsh-home='.length) || dshHome;
            continue;
        }
        if (a === '--timeout') {
            timeoutSec = Math.max(30, Number(args[++i]) || 600);
            continue;
        }
        if (a.startsWith('--timeout=')) {
            timeoutSec = Math.max(30, Number(a.slice('--timeout='.length)) || 600);
            continue;
        }
    }
    return { command: command || 'help', server, name, port, dshHome, json, timeoutSec };
}
function printHelp() {
    console.log(`dsh-onenat — DSH 公网中继（oneNat）终端授权工具

用法:
  dsh-onenat login  [选项]    发起设备码授权（类似 gh auth login，无桌面服务器免转发直连）
  dsh-onenat status [选项]    查看当前 oneNat 绑定与隧道在线状态
  dsh-onenat logout [选项]    解绑并向 oneNat 吊销设备令牌
  dsh-onenat logs   [选项]    查看受管 onenat-client 最近日志

选项:
  -s, --server <URL>     oneNat 服务地址（默认 ${DEFAULT_ONENAT_URL}）
  -n, --name <名称>       设备显示名称（默认本机主机名 ${hostname()}）
  -p, --port <端口>       本机 dsh-web-service 端口（默认读取 service-settings.json 或 31800）
      --dsh-home <目录>   DSH 数据目录（默认 $DSH_HOME 或 ~/.dsh）
      --timeout <秒>      等待浏览器确认超时时间（默认 600）
      --json              以 JSON 格式输出，便于脚本集成
  -h, --help              显示帮助`);
}
async function sleep(ms) {
    await new Promise(resolve => setTimeout(resolve, ms));
}
async function resolveLocalDsh(flags) {
    const svcDir = path.join(flags.dshHome, 'dsh-web-service');
    let adminToken = '';
    try {
        adminToken = (await readFile(path.join(svcDir, 'admin-token'), 'utf8')).trim();
    }
    catch {
        return undefined;
    }
    if (!adminToken)
        return undefined;
    const ports = [];
    if (flags.port)
        ports.push(flags.port);
    try {
        const raw = JSON.parse(await readFile(path.join(svcDir, 'service-settings.json'), 'utf8'));
        if (raw?.port && !ports.includes(raw.port))
            ports.push(raw.port);
    }
    catch { /* fallback */ }
    for (const fallback of [31800, 31789, 3080]) {
        if (!ports.includes(fallback))
            ports.push(fallback);
    }
    for (const port of ports) {
        const baseUrl = `http://127.0.0.1:${port}/api/v1`;
        try {
            const resp = await fetch(`${baseUrl}/onenat-relay`, {
                headers: { 'X-Admin-Token': adminToken, Accept: 'application/json' },
                signal: AbortSignal.timeout(2500),
            });
            if (resp.ok)
                return { baseUrl, adminToken };
        }
        catch { /* try next port */ }
    }
    return undefined;
}
async function localApi(conn, endpoint, method = 'GET', body) {
    const resp = await fetch(`${conn.baseUrl}${endpoint}`, {
        method,
        headers: {
            'X-Admin-Token': conn.adminToken,
            Accept: 'application/json',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(20_000),
    });
    const payload = await resp.json().catch(() => ({}));
    if (!resp.ok || payload?.ok === false) {
        throw new Error(String(payload?.error || `HTTP ${resp.status}`));
    }
    return payload?.data;
}
function renderCodeBanner(userCode, verifyUrl, serverUrl, deviceName, modeLabel) {
    const line = '─'.repeat(58);
    console.log('');
    console.log(`┌${line}┐`);
    console.log(`│  oneNat 设备授权（${modeLabel}）`);
    console.log(`├${line}┤`);
    console.log(`│  服务端   : ${serverUrl}`);
    console.log(`│  设备名称 : ${deviceName}`);
    console.log(`│  设备码   : ${userCode}`);
    console.log(`│  确认链接 : ${verifyUrl}`);
    console.log(`└${line}┘`);
    console.log('');
    console.log('请在任意电脑或手机浏览器打开上方链接，登录 oneNat 并点击「确认绑定此设备」...');
}
async function ensureOfflineClientId(dshHome) {
    const svcDir = path.join(dshHome, 'dsh-web-service');
    const relayOnenatDir = path.join(svcDir, 'onenat-relay', 'onenat');
    const targetPrivate = path.join(relayOnenatDir, 'private.json');
    try {
        const p = JSON.parse(await readFile(targetPrivate, 'utf8'));
        if (p?.clientId && /^[A-Za-z0-9_-]{16,80}$/.test(p.clientId))
            return p.clientId;
    }
    catch { /* check legacy */ }
    const legacyDir = path.join(svcDir, 'node-connection', 'onenat');
    let clientId = '';
    try {
        const legacy = JSON.parse(await readFile(path.join(legacyDir, 'private.json'), 'utf8'));
        if (legacy?.clientId && /^[A-Za-z0-9_-]{16,80}$/.test(legacy.clientId)) {
            clientId = legacy.clientId;
        }
    }
    catch { /* generate new */ }
    if (!clientId)
        clientId = randomBytes(18).toString('hex');
    await mkdir(relayOnenatDir, { recursive: true, mode: 0o700 });
    const tmp = targetPrivate + '.tmp.' + randomBytes(4).toString('hex');
    await writeFile(tmp, JSON.stringify({ clientId }, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, targetPrivate);
    // Copy cached binary if migrating from legacy
    try {
        const instRaw = await readFile(path.join(legacyDir, 'installed.json'), 'utf8');
        const inst = JSON.parse(instRaw);
        if (inst?.asset && /^[A-Za-z0-9_.-]+$/.test(inst.asset)) {
            const dst = path.join(relayOnenatDir, inst.asset);
            try {
                await access(dst);
            }
            catch {
                await copyFile(path.join(legacyDir, inst.asset), dst);
                await chmod(dst, 0o700).catch(() => { });
                await writeFile(path.join(relayOnenatDir, 'installed.json'), instRaw, { mode: 0o600 });
            }
        }
    }
    catch { /* optional */ }
    return clientId;
}
async function cmdLogin(flags) {
    const deviceName = (flags.name || '').trim() || hostname();
    const conn = await resolveLocalDsh(flags);
    // Mode 1: Live DSH hot-bind
    if (conn) {
        const pending = await localApi(conn, '/onenat-relay/device/start', 'POST', {
            ...(flags.server ? { serverUrl: flags.server } : {}),
            name: deviceName,
        });
        if (flags.json) {
            console.log(JSON.stringify({
                event: 'device_code',
                mode: 'live',
                serverUrl: pending.serverUrl,
                deviceName: pending.deviceName,
                userCode: pending.userCode,
                verificationUri: pending.verificationUri,
                verificationUriComplete: pending.verificationUriComplete,
                expiresAt: pending.expiresAt,
            }));
        }
        else {
            renderCodeBanner(pending.userCode, pending.verificationUriComplete, pending.serverUrl, pending.deviceName, '热绑定 · DSH 运行中');
        }
        const deadline = Math.min(pending.expiresAt || (Date.now() + flags.timeoutSec * 1000), Date.now() + flags.timeoutSec * 1000);
        let boundNotified = false;
        while (Date.now() < deadline) {
            await sleep(2000);
            const st = await localApi(conn, '/onenat-relay', 'GET');
            if (st.bound && !st.pendingAuth) {
                if (!boundNotified && !flags.json) {
                    boundNotified = true;
                    console.log(`✓ 授权成功（账号: ${st.owner || '-'} · 设备: ${st.deviceName}），正在等待隧道上线...`);
                }
                const t = st.tunnel || {};
                if (t.phase === 'online' || t.publicUrl) {
                    if (flags.json) {
                        console.log(JSON.stringify({ event: 'online', mode: 'live', status: st }));
                    }
                    else {
                        console.log('');
                        console.log(`✓ oneNat 隧道已上线！`);
                        console.log(`  公网入口 : ${t.publicUrl || '-'}`);
                        console.log(`  映射 ID  : ${t.mappingId || '-'}`);
                        console.log(`  隧道 ID  : ${t.tunnelId || '-'}`);
                        console.log(`  本地端口 : 127.0.0.1:${t.localPort || '-'}`);
                    }
                    return;
                }
                if (t.phase === 'error' && t.error) {
                    throw new Error(`绑定成功，但隧道启动失败：${t.error}`);
                }
            }
            else if (!st.pendingAuth && st.error) {
                throw new Error(st.error);
            }
        }
        throw new Error('等待授权或隧道上线超时，请重新执行 dsh-onenat login');
    }
    // Mode 2: Offline pre-bind (DSH not running yet)
    const serverUrl = cleanOnenatServerUrl(flags.server || DEFAULT_ONENAT_URL);
    const clientId = await ensureOfflineClientId(flags.dshHome);
    const startResp = await fetch(`${serverUrl}/api/device/code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ client_id: clientId, name: deviceName, app_type: 'dsh-web-service' }),
        signal: AbortSignal.timeout(15_000),
    });
    const startData = await startResp.json().catch(() => ({}));
    if (!startResp.ok || !startData.device_code || !startData.user_code) {
        throw new Error(String(startData.error || `请求设备码失败：HTTP ${startResp.status}`));
    }
    const verifyUrl = String(startData.verification_uri_complete || `${serverUrl}/device?code=${encodeURIComponent(startData.user_code)}`);
    const expiresAt = Date.now() + Math.min(flags.timeoutSec, Number(startData.expires_in) || 600) * 1000;
    let intervalMs = Math.max(2000, (Number(startData.interval) || 3) * 1000);
    if (flags.json) {
        console.log(JSON.stringify({
            event: 'device_code',
            mode: 'offline',
            serverUrl,
            deviceName,
            userCode: startData.user_code,
            verificationUriComplete: verifyUrl,
            expiresAt,
        }));
    }
    else {
        renderCodeBanner(String(startData.user_code), verifyUrl, serverUrl, deviceName, '离线预绑定 · 未检测到运行中的 DSH');
    }
    while (Date.now() < expiresAt) {
        await sleep(intervalMs);
        const tokResp = await fetch(`${serverUrl}/api/device/token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ device_code: startData.device_code }),
            signal: AbortSignal.timeout(12_000),
        });
        const tokData = await tokResp.json().catch(() => ({}));
        if (tokData.status === 'authorization_pending' || tokData.status === 'slow_down') {
            if (typeof tokData.interval === 'number' && tokData.interval >= 2)
                intervalMs = tokData.interval * 1000;
            continue;
        }
        if (tokResp.ok && tokData.status === 'approved' && typeof tokData.device_token === 'string') {
            const keys = new ApiKeyStore('', flags.dshHome);
            await keys.ensureReady();
            const sealed = keys.sealCredential(tokData.device_token);
            const relayDir = path.join(keys.dir, 'onenat-relay');
            await mkdir(relayDir, { recursive: true, mode: 0o700 });
            const rec = {
                serverUrl,
                owner: String(tokData.owner || ''),
                deviceName: String(tokData.name || deviceName),
                ...(sealed ? { deviceTokenSealed: sealed } : { deviceTokenPlain: tokData.device_token }),
                autoStart: true,
                boundAt: Date.now(),
            };
            const recordFile = path.join(relayDir, 'relay.json');
            const tmp = recordFile + '.tmp.' + randomBytes(4).toString('hex');
            await writeFile(tmp, JSON.stringify(rec, null, 2) + '\n', { mode: 0o600 });
            await rename(tmp, recordFile);
            if (flags.json) {
                console.log(JSON.stringify({ event: 'bound_offline', mode: 'offline', serverUrl, owner: rec.owner, deviceName: rec.deviceName, clientId }));
            }
            else {
                console.log('');
                console.log(`✓ 离线预绑定完成！（账号: ${rec.owner || '-'} · 设备: ${rec.deviceName} · clientId: ${clientId}）`);
                console.log('  请启动或重启 DSH 服务（如 systemctl restart dsh），隧道将自动建立并上线。');
            }
            return;
        }
        throw new Error(String(tokData.message || tokData.error || '设备授权未通过'));
    }
    throw new Error('等待浏览器确认超时，请重新执行 dsh-onenat login');
}
async function cmdStatus(flags) {
    const conn = await resolveLocalDsh(flags);
    if (conn) {
        const st = await localApi(conn, '/onenat-relay', 'GET');
        if (flags.json) {
            console.log(JSON.stringify(st, null, 2));
            return;
        }
        const t = st.tunnel || {};
        console.log(`DSH 状态   : 运行中 (${conn.baseUrl})`);
        console.log(`绑定状态   : ${st.bound ? `已绑定 (${st.owner || '-'} @ ${st.serverUrl})` : '未绑定'}`);
        console.log(`设备名称   : ${st.deviceName || '-'}`);
        console.log(`Client ID  : ${t.clientId || '-'}`);
        console.log(`隧道状态   : ${t.phase || 'stopped'}${t.error ? ' (' + t.error + ')' : ''}`);
        console.log(`公网入口   : ${t.publicUrl || '-'}`);
        console.log(`映射 ID    : ${t.mappingId || '-'}`);
        return;
    }
    const relayFile = path.join(flags.dshHome, 'dsh-web-service', 'onenat-relay', 'relay.json');
    try {
        const rec = JSON.parse(await readFile(relayFile, 'utf8'));
        if (flags.json) {
            console.log(JSON.stringify({ running: false, bound: true, serverUrl: rec.serverUrl, owner: rec.owner, deviceName: rec.deviceName }, null, 2));
            return;
        }
        console.log('DSH 状态   : 未运行（读取离线配置）');
        console.log(`绑定状态   : 已绑定 (${rec.owner || '-'} @ ${rec.serverUrl})`);
        console.log(`设备名称   : ${rec.deviceName || '-'}`);
    }
    catch {
        if (flags.json) {
            console.log(JSON.stringify({ running: false, bound: false }, null, 2));
            return;
        }
        console.log('DSH 状态   : 未运行');
        console.log('绑定状态   : 未绑定（可运行 dsh-onenat login 完成授权）');
    }
}
async function cmdLogout(flags) {
    const conn = await resolveLocalDsh(flags);
    if (conn) {
        await localApi(conn, '/onenat-relay/unbind', 'POST', {});
        console.log('✓ 已解绑 oneNat 并吊销设备令牌。');
        return;
    }
    const relayFile = path.join(flags.dshHome, 'dsh-web-service', 'onenat-relay', 'relay.json');
    await unlink(relayFile).catch(() => { });
    console.log('✓ 已清除本地 oneNat 绑定记录（DSH 未运行）。');
}
async function cmdLogs(flags) {
    const conn = await resolveLocalDsh(flags);
    if (!conn)
        throw new Error('未检测到运行中的本机 dsh-web-service，请先启动 DSH 服务');
    const data = await localApi(conn, '/onenat-relay/client/logs', 'GET');
    const lines = Array.isArray(data?.lines) ? data.lines : [];
    if (!lines.length) {
        console.log('（暂无 onenat-client 运行日志）');
        return;
    }
    console.log(lines.join('\n'));
}
async function main() {
    const flags = parseArgs(process.argv);
    switch (flags.command) {
        case 'login':
        case 'bind':
            await cmdLogin(flags);
            break;
        case 'status':
            await cmdStatus(flags);
            break;
        case 'logout':
        case 'unbind':
            await cmdLogout(flags);
            break;
        case 'logs':
            await cmdLogs(flags);
            break;
        default:
            printHelp();
    }
}
main().catch((err) => {
    console.error('✗', err?.message || String(err));
    process.exit(1);
});
//# sourceMappingURL=onenat-cli.js.map