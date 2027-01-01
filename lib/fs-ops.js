/**
 * dsh-web-service - 文件操作 v2 契约端点（fs-ops，0.11.0 契约扩展参照实现）
 *
 * POST /fs/move    { from, to, overwrite?, dryRun? }        — 原子移动（跨目录移动/重命名），返回最终绝对路径
 * POST /fs/copy    { from, to, overwrite?, dryRun? }        — 拷贝文件或目录
 * POST /fs/rename  { path, name, dryRun? }                  — 同目录重命名
 * GET  /fs/stat    ?path=                                    — 单文件元数据（size/mtime/ctime/type/symlink/sha256/etag）
 * GET  /fs/tree    ?path=&depth=&glob=&type=&since=&limit=&cursor= — 递归列目录（过滤 + 增量游标 + 分页）
 * POST /fs/edit    { path, search, replace, all?, dryRun? }  — search+replace 局部修改（UTF-8 文本）
 * POST /fs/patch   { path, diff, dryRun? }                   — 应用 unified diff
 * POST /fs/append  { path, content, createDirs? }            — 追加写（日志场景）
 * POST /fs/write   { path, content, ifMatch?, createDirs? }  — 条件写（If-Match ETag 防并发覆盖）
 * POST /fs/batch   { operations: [...] }                     — 批量 move/copy/delete/upload，逐文件返回结构化结果
 * POST /fs/archive { path, format: 'zip'|'tar.gz', name? }   — 服务端打包目录，返回下载句柄（配合 /fs/download）
 * GET  /fs/head    ?path=&bytes=                             — 读前 N 字节（二进制安全）
 * GET  /fs/tail    ?path=&bytes=                             — 读后 N 字节（二进制安全）
 *
 * 通用约定：
 * - 写操作（move/copy/rename/edit/patch/append/write/batch/archive）支持 Idempotency-Key 头幂等重试；
 * - dryRun=true 只做校验与预览，不落任何盘；
 * - /fs/download 支持 ?offset=&length= 字节区间与 Range 头（206 + Content-Range）。
 * 软删除（回收站）为可选加分项，本参照实现暂未提供。
 */
import { createReadStream, createWriteStream } from 'node:fs';
import { open, readFile, writeFile, stat, lstat, mkdir, rm, rename, copyFile, readdir, appendFile, readlink } from 'node:fs/promises';
import { existsSync, statSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { sendJson } from './router.js';
function sendErr(res, status, code, message) {
    sendJson(res, status, { ok: false, error: message, code });
}
function requireAbs(raw) {
    if (!raw || !path.isAbsolute(raw))
        return null;
    return path.resolve(raw);
}
/** 禁止把根目录 / 用户主目录根作为破坏性操作目标 */
function isProtectedRoot(target) {
    return target === '/' || target === homedir();
}
/* ---------------- ETag / sha256 ---------------- */
async function sha256File(target) {
    return new Promise((resolve, reject) => {
        const hash = createHash('sha256');
        const stream = createReadStream(target);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('end', () => resolve(hash.digest('hex')));
        stream.on('error', reject);
    });
}
function etagOf(sha256hex) {
    return `"${sha256hex}"`;
}
const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
const idempotencyStore = new Map();
function idempotencyKeyOf(req) {
    const key = String(req.headers['idempotency-key'] || '').trim();
    return key || null;
}
/** 回放：命中幂等缓存则直接返回上次响应（附 Idempotent-Replayed: true 头） */
function replayIfIdempotent(req, res, scope) {
    const key = idempotencyKeyOf(req);
    if (!key)
        return false;
    const record = idempotencyStore.get(`${scope}:${key}`);
    if (!record)
        return false;
    res.statusCode = record.status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Idempotent-Replayed', 'true');
    res.end(JSON.stringify(record.payload));
    return true;
}
function finishIdempotent(req, res, scope, status, payload) {
    const key = idempotencyKeyOf(req);
    if (key) {
        const now = Date.now();
        for (const [k, v] of idempotencyStore) {
            if (v.expireAt < now)
                idempotencyStore.delete(k);
        }
        idempotencyStore.set(`${scope}:${key}`, { status, payload: { ...payload, timestamp: Date.now() }, expireAt: now + IDEMPOTENCY_TTL_MS });
    }
    sendJson(res, status, payload);
}
/* ---------------- 通用落盘目标解析 ---------------- */
/**
 * 解析目标路径：to 已存在且是目录 → 追加 from 的 basename；
 * 否则 to 就是最终路径。返回 { target, isDirDest }
 */
async function resolveDest(from, to) {
    const toStat = existsSync(to) ? await stat(to).catch(() => null) : null;
    if (toStat?.isDirectory()) {
        return { target: path.join(to, path.basename(from)), isDirDest: true };
    }
    // 目标父目录必须存在
    const parent = path.dirname(to);
    if (!existsSync(parent) || !statSync(parent).isDirectory())
        return null;
    return { target: to, isDirDest: false };
}
async function copyDeep(from, to) {
    const st = await stat(from);
    if (st.isDirectory()) {
        await mkdir(to, { recursive: true });
        for (const entry of await readdir(from)) {
            await copyDeep(path.join(from, entry), path.join(to, entry));
        }
        return;
    }
    await copyFile(from, to);
}
/* ---------------- glob → RegExp ---------------- */
function globToRegex(glob) {
    let re = '';
    for (let i = 0; i < glob.length; i++) {
        const c = glob[i];
        if (c === '*') {
            if (glob[i + 1] === '*') {
                re += '.*';
                i++;
                if (glob[i + 1] === '/')
                    i++; // '**/' 匹配零层或多层
            }
            else {
                re += '[^/]*';
            }
        }
        else if (c === '?') {
            re += '[^/]';
        }
        else {
            re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
        }
    }
    return new RegExp(`^${re}$`);
}
async function walkTree(root, opts, out, current = root, depth = 0) {
    if (depth > opts.maxDepth || out.length >= 10000)
        return;
    let dir;
    try {
        dir = await opendirSafe(current);
    }
    catch {
        return;
    }
    for (const name of dir) {
        const full = path.join(current, name);
        let st;
        try {
            st = await lstat(full);
        }
        catch {
            continue;
        }
        const isLink = st.isSymbolicLink();
        let follow = null;
        try {
            follow = await stat(full);
        }
        catch {
            /* 坏链 */
        }
        const type = isLink ? 'link' : follow?.isDirectory() ? 'dir' : 'file';
        const mtimeMs = Math.round(st.mtimeMs);
        const baseName = path.basename(full);
        // 过滤只影响是否收录本条目，目录仍必须继续下钻（否则 type=file 时整棵子树都被剪掉）
        const matches = (!opts.type || type === opts.type) &&
            !(opts.since > 0 && mtimeMs < opts.since) &&
            (!opts.globRe || type === 'dir' || opts.globRe.test(baseName));
        if (matches) {
            out.push({
                path: full,
                name: baseName,
                type,
                size: type === 'dir' ? undefined : st.size,
                mtime: mtimeMs || undefined,
                depth,
            });
        }
        if (out.length >= 10000)
            return;
        if (type === 'dir') {
            await walkTree(root, opts, out, full, depth + 1);
        }
    }
}
async function opendirSafe(dir) {
    return readdir(dir);
}
function parseUnifiedDiff(diff) {
    const hunks = [];
    let cur = null;
    for (const rawLine of diff.split('\n')) {
        const m = rawLine.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
        if (m) {
            cur = { oldStart: Number(m[1]), oldLines: m[2] === undefined ? 1 : Number(m[2]), lines: [] };
            hunks.push(cur);
            continue;
        }
        if (!cur)
            continue; // 跳过文件头（---/+++）等前置行
        if (rawLine.startsWith('---') || rawLine.startsWith('+++')) {
            cur = null;
            continue;
        }
        if (rawLine.startsWith('\\'))
            continue; // "\ No newline at end of file"
        if (rawLine.startsWith(' ') || rawLine === '')
            cur.lines.push(rawLine.slice(1));
        else if (rawLine.startsWith('-') || rawLine.startsWith('+'))
            cur.lines.push(rawLine);
        else {
            cur = null;
        } // 无法识别的行：结束当前 hunk
    }
    if (!hunks.length)
        return null;
    return { hunks };
}
/** 应用 hunks 到 lines（1-based oldStart；逐块上下文校验）。失败返回 null */
function applyHunks(lines, hunks) {
    const out = [...lines];
    // 从后往前应用，避免行号漂移
    const sorted = [...hunks].sort((a, b) => b.oldStart - a.oldStart);
    for (const hunk of sorted) {
        const idx = hunk.oldStart - 1;
        if (idx < 0 || idx > out.length)
            return null;
        const newLines = [];
        let cursor = idx;
        for (const line of hunk.lines) {
            if (line.startsWith('+')) {
                newLines.push(line.slice(1));
            }
            else if (line.startsWith('-')) {
                if (cursor >= out.length || out[cursor] !== line.slice(1))
                    return null;
                cursor++;
            }
            else {
                if (cursor >= out.length || out[cursor] !== line)
                    return null;
                newLines.push(out[cursor]);
                cursor++;
            }
        }
        out.splice(idx, cursor - idx, ...newLines);
    }
    return out;
}
/* ---------------- zip / tar.gz 打包 ---------------- */
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++)
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();
function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++)
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}
async function collectArchiveEntries(root) {
    const entries = [{ rel: '', abs: root, isDir: true }];
    async function walk(dir, rel) {
        for (const name of await readdir(dir).catch(() => [])) {
            const abs = path.join(dir, name);
            const relNext = rel ? `${rel}/${name}` : name;
            let st;
            try {
                st = await lstat(abs);
            }
            catch {
                continue;
            }
            if (st.isSymbolicLink())
                continue; // 归档跳过符号链接
            if (st.isDirectory()) {
                entries.push({ rel: `${relNext}/`, abs, isDir: true });
                await walk(abs, relNext);
            }
            else {
                entries.push({ rel: relNext, abs, isDir: false });
            }
        }
    }
    await walk(root, '');
    return entries;
}
/** 最小 zip 实现（stored 不压缩，符合 PKZIP 结构，macOS unzip / Node 解压均可读） */
function buildZip(entries) {
    const chunks = [];
    const central = [];
    let offset = 0;
    for (const e of entries) {
        const nameBuf = Buffer.from(e.rel || path.basename(e.abs), 'utf8');
        const data = e.isDir ? Buffer.alloc(0) : readFileSync(e.abs);
        const crc = crc32(data);
        const size = data.length;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4); // version
        local.writeUInt16LE(0x0800, 6); // UTF-8 flag
        local.writeUInt16LE(0, 8); // stored
        local.writeUInt16LE(0, 10); // time
        local.writeUInt16LE(0x5421, 12); // date（固定值，避免时区不稳定）
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(size, 18);
        local.writeUInt32LE(size, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        local.writeUInt16LE(0, 28);
        chunks.push(local, nameBuf, data);
        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(0x0800, 8);
        cd.writeUInt16LE(0, 10);
        cd.writeUInt16LE(0, 12);
        cd.writeUInt16LE(0x5421, 14);
        cd.writeUInt32LE(crc, 16);
        cd.writeUInt32LE(size, 20);
        cd.writeUInt32LE(size, 24);
        cd.writeUInt16LE(nameBuf.length, 28);
        cd.writeUInt16LE(0, 30); // extra
        cd.writeUInt16LE(0, 32); // comment
        cd.writeUInt16LE(0, 34); // disk
        cd.writeUInt16LE(0, 36); // internal attrs
        cd.writeUInt32LE(e.isDir ? 0x10 : 0o644 << 16, 38); // external attrs
        cd.writeUInt32LE(offset, 42);
        central.push(cd, nameBuf);
        offset += local.length + nameBuf.length + size;
    }
    const centralBuf = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(centralBuf.length, 12);
    end.writeUInt32LE(offset, 16);
    end.writeUInt16LE(0, 20);
    return Buffer.concat([...chunks, centralBuf, end]);
}
/** ustar tar + gzip */
function buildTarGz(entries) {
    const blocks = [];
    for (const e of entries) {
        const data = e.isDir ? Buffer.alloc(0) : readFileSync(e.abs);
        const header = Buffer.alloc(512);
        const name = (e.rel || path.basename(e.abs)) + (e.isDir && !e.rel.endsWith('/') ? '/' : '');
        header.write(name.slice(0, 100), 0, 'utf8');
        header.write('0000644\0', 100, 'utf8'); // mode
        header.write('0000000\0', 108, 'utf8'); // uid
        header.write('0000000\0', 116, 'utf8'); // gid
        header.write(data.length.toString(8).padStart(11, '0') + '\0', 124, 'utf8'); // size
        header.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136, 'utf8'); // mtime
        header.write('        ', 148, 'utf8'); // checksum 占位
        header.write('0', 156, 'utf8'); // type: file
        header.write('ustar\0', 257, 'utf8');
        header.write('00', 263, 'utf8');
        let sum = 0;
        for (const b of header)
            sum += b;
        header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'utf8');
        blocks.push(header, data);
        const pad = (512 - (data.length % 512)) % 512;
        if (pad)
            blocks.push(Buffer.alloc(pad));
    }
    blocks.push(Buffer.alloc(1024)); // 结束两块
    return gzipSync(Buffer.concat(blocks));
}
/* ---------------- 路由注册 ---------------- */
export function registerFsOpsRoutes(router, _config) {
    // ---- POST /fs/move ----
    router.post('/fs/move', async (req, res, _params, _query, body) => {
        if (replayIfIdempotent(req, res, 'move'))
            return;
        const from = requireAbs(String(body?.from || '').trim());
        const toRaw = requireAbs(String(body?.to || '').trim());
        if (!from || !toRaw) {
            sendErr(res, 400, 'BAD_REQUEST', 'from 与 to 必须是绝对路径');
            return;
        }
        if (isProtectedRoot(from)) {
            sendErr(res, 403, 'FORBIDDEN', '禁止移动根目录或用户主目录根');
            return;
        }
        if (!existsSync(from)) {
            sendErr(res, 404, 'NOT_FOUND', `源不存在: ${from}`);
            return;
        }
        const dest = await resolveDest(from, toRaw);
        if (!dest) {
            sendErr(res, 400, 'BAD_REQUEST', `目标父目录不存在: ${path.dirname(toRaw)}`);
            return;
        }
        const overwrite = Boolean(body?.overwrite);
        if (!overwrite && existsSync(dest.target)) {
            sendErr(res, 409, 'ALREADY_EXISTS', `目标已存在: ${dest.target}`);
            return;
        }
        if (body?.dryRun) {
            sendJson(res, 200, { ok: true, data: { dryRun: true, from, to: dest.target } });
            return;
        }
        try {
            await mkdir(path.dirname(dest.target), { recursive: true });
            await rename(from, dest.target);
            finishIdempotent(req, res, 'move', 200, { ok: true, data: { from, path: dest.target, moved: true } });
        }
        catch (err) {
            sendErr(res, 500, 'MOVE_FAILED', err?.message || String(err));
        }
    });
    // ---- POST /fs/copy ----
    router.post('/fs/copy', async (req, res, _params, _query, body) => {
        if (replayIfIdempotent(req, res, 'copy'))
            return;
        const from = requireAbs(String(body?.from || '').trim());
        const toRaw = requireAbs(String(body?.to || '').trim());
        if (!from || !toRaw) {
            sendErr(res, 400, 'BAD_REQUEST', 'from 与 to 必须是绝对路径');
            return;
        }
        if (!existsSync(from)) {
            sendErr(res, 404, 'NOT_FOUND', `源不存在: ${from}`);
            return;
        }
        const dest = await resolveDest(from, toRaw);
        if (!dest) {
            sendErr(res, 400, 'BAD_REQUEST', `目标父目录不存在: ${path.dirname(toRaw)}`);
            return;
        }
        const overwrite = Boolean(body?.overwrite);
        if (!overwrite && existsSync(dest.target)) {
            sendErr(res, 409, 'ALREADY_EXISTS', `目标已存在: ${dest.target}`);
            return;
        }
        if (body?.dryRun) {
            sendJson(res, 200, { ok: true, data: { dryRun: true, from, to: dest.target } });
            return;
        }
        try {
            await copyDeep(from, dest.target);
            const st = await stat(dest.target);
            finishIdempotent(req, res, 'copy', 200, { ok: true, data: { from, path: dest.target, size: st.isDirectory() ? undefined : st.size } });
        }
        catch (err) {
            sendErr(res, 500, 'COPY_FAILED', err?.message || String(err));
        }
    });
    // ---- POST /fs/rename ----
    router.post('/fs/rename', async (req, res, _params, _query, body) => {
        if (replayIfIdempotent(req, res, 'rename'))
            return;
        const raw = requireAbs(String(body?.path || '').trim());
        const name = String(body?.name || '').trim();
        if (!raw) {
            sendErr(res, 400, 'BAD_REQUEST', 'path 必须是绝对路径');
            return;
        }
        if (!name || name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
            sendErr(res, 400, 'BAD_REQUEST', 'name 不合法（不能为空、不含路径分隔符、不能是 . 或 ..）');
            return;
        }
        if (isProtectedRoot(raw)) {
            sendErr(res, 403, 'FORBIDDEN', '禁止重命名根目录或用户主目录根');
            return;
        }
        if (!existsSync(raw)) {
            sendErr(res, 404, 'NOT_FOUND', `目标不存在: ${raw}`);
            return;
        }
        const target = path.join(path.dirname(raw), name);
        if (existsSync(target)) {
            sendErr(res, 409, 'ALREADY_EXISTS', `同名条目已存在: ${target}`);
            return;
        }
        if (body?.dryRun) {
            sendJson(res, 200, { ok: true, data: { dryRun: true, from: raw, to: target } });
            return;
        }
        try {
            await rename(raw, target);
            finishIdempotent(req, res, 'rename', 200, { ok: true, data: { from: raw, path: target, renamed: true } });
        }
        catch (err) {
            sendErr(res, 500, 'RENAME_FAILED', err?.message || String(err));
        }
    });
    // ---- GET /fs/stat ----
    router.get('/fs/stat', async (_req, res, _params, query) => {
        const raw = requireAbs(String(query.path || '').trim());
        if (!raw) {
            sendErr(res, 400, 'BAD_REQUEST', 'path 必须是绝对路径');
            return;
        }
        if (!existsSync(raw)) {
            sendErr(res, 404, 'NOT_FOUND', `目标不存在: ${raw}`);
            return;
        }
        try {
            const lst = await lstat(raw);
            const st = await stat(raw);
            const isSymlink = lst.isSymbolicLink();
            let symlinkTarget = null;
            if (isSymlink) {
                try {
                    symlinkTarget = await readlink(raw);
                }
                catch {
                    symlinkTarget = null;
                }
            }
            const type = isSymlink ? 'link' : st.isDirectory() ? 'dir' : 'file';
            let sha256 = null;
            let etag = null;
            if (st.isFile()) {
                sha256 = await sha256File(raw);
                etag = etagOf(sha256);
            }
            sendJson(res, 200, {
                ok: true,
                data: {
                    path: raw,
                    name: path.basename(raw),
                    type,
                    size: st.isFile() ? st.size : undefined,
                    mtime: Math.round(st.mtimeMs),
                    ctime: Math.round(st.ctimeMs),
                    atime: Math.round(st.atimeMs),
                    isSymlink,
                    symlinkTarget,
                    mode: st.mode,
                    sha256,
                    etag,
                },
            });
        }
        catch (err) {
            sendErr(res, 500, 'STAT_FAILED', err?.message || String(err));
        }
    });
    // ---- GET /fs/tree ----
    router.get('/fs/tree', async (_req, res, _params, query) => {
        const raw = requireAbs(String(query.path || '').trim());
        if (!raw) {
            sendErr(res, 400, 'BAD_REQUEST', 'path 必须是绝对路径');
            return;
        }
        if (!existsSync(raw) || !statSync(raw).isDirectory()) {
            sendErr(res, 400, 'DIRECTORY_UNREADABLE', `目标不是可读目录: ${raw}`);
            return;
        }
        const maxDepth = query.depth !== undefined && query.depth !== '' ? Math.max(0, Math.min(64, Number(query.depth) || 0)) : 64;
        const globRe = query.glob ? globToRegex(query.glob) : null;
        const type = ['dir', 'file', 'link'].includes(String(query.type)) ? String(query.type) : '';
        const since = Number(query.since) > 0 ? Number(query.since) : 0;
        const limit = Math.max(1, Math.min(10000, Number(query.limit) || 1000));
        const offset = Math.max(0, Number(query.cursor) || 0);
        try {
            const all = [];
            await walkTree(raw, { maxDepth, globRe, type, since }, all);
            all.sort((a, b) => a.path.localeCompare(b.path));
            const page = all.slice(offset, offset + limit);
            const nextOffset = offset + page.length;
            sendJson(res, 200, {
                ok: true,
                data: {
                    path: raw,
                    entries: page,
                    total: all.length,
                    truncated: nextOffset < all.length,
                    nextCursor: nextOffset < all.length ? String(nextOffset) : null,
                    limit,
                },
            });
        }
        catch (err) {
            sendErr(res, 500, 'TREE_FAILED', err?.message || String(err));
        }
    });
    // ---- POST /fs/edit ----
    router.post('/fs/edit', async (req, res, _params, _query, body) => {
        if (replayIfIdempotent(req, res, 'edit'))
            return;
        const raw = requireAbs(String(body?.path || '').trim());
        const search = typeof body?.search === 'string' ? body.search : '';
        const replace = typeof body?.replace === 'string' ? body.replace : '';
        const all = body?.all !== false; // 缺省替换全部
        if (!raw) {
            sendErr(res, 400, 'BAD_REQUEST', 'path 必须是绝对路径');
            return;
        }
        if (!search) {
            sendErr(res, 400, 'BAD_REQUEST', 'search 不能为空');
            return;
        }
        if (!existsSync(raw)) {
            sendErr(res, 404, 'NOT_FOUND', `文件不存在: ${raw}`);
            return;
        }
        let content;
        try {
            const buf = await readFile(raw);
            content = buf.toString('utf8');
            if (Buffer.compare(buf, Buffer.from(content, 'utf8')) !== 0) {
                sendErr(res, 415, 'NOT_TEXT_FILE', '文件不是合法 UTF-8 文本，拒绝 edit（请改用 patch 二进制工作流或整文件上传）');
                return;
            }
        }
        catch (err) {
            sendErr(res, 415, 'NOT_TEXT_FILE', `读取失败: ${err?.message || err}`);
            return;
        }
        const count = content.split(search).length - 1;
        if (count === 0) {
            sendErr(res, 409, 'SEARCH_NOT_FOUND', `未找到目标文本（出现 0 次）: ${search.slice(0, 80)}`);
            return;
        }
        if (!all && count > 1) {
            sendErr(res, 409, 'AMBIGUOUS_MATCH', `目标文本出现 ${count} 次，需传 all:true 或先缩小范围`);
            return;
        }
        const next = all ? content.split(search).join(replace) : content.replace(search, replace);
        if (body?.dryRun) {
            sendJson(res, 200, { ok: true, data: { dryRun: true, path: raw, replacements: count, size: Buffer.byteLength(next) } });
            return;
        }
        try {
            await writeFile(raw, next, 'utf8');
            finishIdempotent(req, res, 'edit', 200, { ok: true, data: { path: raw, replacements: count, size: Buffer.byteLength(next) } });
        }
        catch (err) {
            sendErr(res, 500, 'EDIT_FAILED', err?.message || String(err));
        }
    });
    // ---- POST /fs/patch ----
    router.post('/fs/patch', async (req, res, _params, _query, body) => {
        if (replayIfIdempotent(req, res, 'patch'))
            return;
        const raw = requireAbs(String(body?.path || '').trim());
        const diff = typeof body?.diff === 'string' ? body.diff : '';
        if (!raw) {
            sendErr(res, 400, 'BAD_REQUEST', 'path 必须是绝对路径');
            return;
        }
        if (!diff.trim()) {
            sendErr(res, 400, 'BAD_REQUEST', 'diff 不能为空');
            return;
        }
        if (!existsSync(raw)) {
            sendErr(res, 404, 'NOT_FOUND', `文件不存在: ${raw}`);
            return;
        }
        const parsed = parseUnifiedDiff(diff);
        if (!parsed) {
            sendErr(res, 400, 'PARSE_FAILED', '无法解析 unified diff（缺少 @@ hunk 头）');
            return;
        }
        let content;
        try {
            content = (await readFile(raw)).toString('utf8');
        }
        catch (err) {
            sendErr(res, 415, 'NOT_TEXT_FILE', `读取失败: ${err?.message || err}`);
            return;
        }
        const eol = content.includes('\r\n') ? '\r\n' : '\n';
        const lines = content.split(eol);
        const patched = applyHunks(lines, parsed.hunks);
        if (patched === null) {
            sendErr(res, 422, 'PATCH_CONTEXT_MISMATCH', 'diff 上下文与文件内容不匹配，未应用任何改动');
            return;
        }
        const next = patched.join(eol);
        if (body?.dryRun) {
            sendJson(res, 200, { ok: true, data: { dryRun: true, path: raw, hunks: parsed.hunks.length, size: Buffer.byteLength(next) } });
            return;
        }
        try {
            await writeFile(raw, next, 'utf8');
            finishIdempotent(req, res, 'patch', 200, { ok: true, data: { path: raw, hunks: parsed.hunks.length, size: Buffer.byteLength(next) } });
        }
        catch (err) {
            sendErr(res, 500, 'PATCH_FAILED', err?.message || String(err));
        }
    });
    // ---- POST /fs/append ----
    router.post('/fs/append', async (req, res, _params, _query, body) => {
        if (replayIfIdempotent(req, res, 'append'))
            return;
        const raw = requireAbs(String(body?.path || '').trim());
        const content = typeof body?.content === 'string' ? body.content : '';
        if (!raw) {
            sendErr(res, 400, 'BAD_REQUEST', 'path 必须是绝对路径');
            return;
        }
        if (!content) {
            sendErr(res, 400, 'BAD_REQUEST', 'content 不能为空');
            return;
        }
        if (isProtectedRoot(raw)) {
            sendErr(res, 403, 'FORBIDDEN', '禁止写入根目录或用户主目录根');
            return;
        }
        if (body?.dryRun) {
            const prev = existsSync(raw) ? (await stat(raw)).size : 0;
            sendJson(res, 200, { ok: true, data: { dryRun: true, path: raw, size: prev + Buffer.byteLength(content) } });
            return;
        }
        try {
            if (body?.createDirs)
                await mkdir(path.dirname(raw), { recursive: true });
            const parent = path.dirname(raw);
            if (!existsSync(parent)) {
                sendErr(res, 400, 'BAD_REQUEST', `父目录不存在: ${parent}`);
                return;
            }
            await appendFile(raw, content, 'utf8');
            const st = await stat(raw);
            finishIdempotent(req, res, 'append', 200, { ok: true, data: { path: raw, size: st.size, appended: Buffer.byteLength(content) } });
        }
        catch (err) {
            sendErr(res, 500, 'APPEND_FAILED', err?.message || String(err));
        }
    });
    // ---- POST /fs/write（条件写：If-Match ETag） ----
    router.post('/fs/write', async (req, res, _params, _query, body) => {
        if (replayIfIdempotent(req, res, 'write'))
            return;
        const raw = requireAbs(String(body?.path || '').trim());
        const content = typeof body?.content === 'string' ? body.content : Buffer.isBuffer(body?.content) ? body.content.toString('utf8') : '';
        if (!raw) {
            sendErr(res, 400, 'BAD_REQUEST', 'path 必须是绝对路径');
            return;
        }
        if (isProtectedRoot(raw)) {
            sendErr(res, 403, 'FORBIDDEN', '禁止写入根目录或用户主目录根');
            return;
        }
        const ifMatch = typeof body?.ifMatch === 'string' && body.ifMatch.trim() ? body.ifMatch.trim() : null;
        if (!ifMatch && body?.ifMatch !== undefined && body?.ifMatch !== null) {
            sendErr(res, 400, 'BAD_REQUEST', 'ifMatch 必须是字符串 ETag');
            return;
        }
        try {
            if (ifMatch) {
                if (!existsSync(raw)) {
                    sendErr(res, 412, 'PRECONDITION_FAILED', `If-Match 目标不存在: ${raw}`);
                    return;
                }
                const current = etagOf(await sha256File(raw));
                if (current !== ifMatch) {
                    sendJson(res, 412, { ok: false, error: `ETag 不匹配（期望 ${ifMatch}，实际 ${current}）`, code: 'PRECONDITION_FAILED' });
                    return;
                }
            }
            if (body?.createDirs)
                await mkdir(path.dirname(raw), { recursive: true });
            const parent = path.dirname(raw);
            if (!existsSync(parent)) {
                sendErr(res, 400, 'BAD_REQUEST', `父目录不存在: ${parent}`);
                return;
            }
            await writeFile(raw, content, 'utf8');
            const sha = await sha256File(raw);
            finishIdempotent(req, res, 'write', 200, { ok: true, data: { path: raw, size: Buffer.byteLength(content), sha256: sha, etag: etagOf(sha) } });
        }
        catch (err) {
            sendErr(res, 500, 'WRITE_FAILED', err?.message || String(err));
        }
    });
    // ---- POST /fs/batch ----
    router.post('/fs/batch', async (req, res, _params, _query, body) => {
        if (replayIfIdempotent(req, res, 'batch'))
            return;
        const ops = Array.isArray(body?.operations) ? body.operations : [];
        if (!ops.length) {
            sendErr(res, 400, 'BAD_REQUEST', 'operations 不能为空');
            return;
        }
        if (ops.length > 100) {
            sendErr(res, 400, 'BAD_REQUEST', 'operations 单次最多 100 条');
            return;
        }
        // upload 体积保护：单条 ≤1MiB，单批总和 ≤10MiB（解码后字节数）
        let uploadTotalBytes = 0;
        const results = [];
        for (let i = 0; i < ops.length; i++) {
            const op = ops[i] || {};
            const kind = String(op.op || '').toLowerCase();
            const dryRun = Boolean(body?.dryRun || op.dryRun);
            try {
                if (kind === 'move' || kind === 'copy') {
                    const from = requireAbs(String(op.from || '').trim());
                    const toRaw = requireAbs(String(op.to || '').trim());
                    if (!from || !toRaw)
                        throw Object.assign(new Error('from/to 必须是绝对路径'), { code: 'BAD_REQUEST' });
                    if (!existsSync(from))
                        throw Object.assign(new Error(`源不存在: ${from}`), { code: 'NOT_FOUND' });
                    const dest = await resolveDest(from, toRaw);
                    if (!dest)
                        throw Object.assign(new Error(`目标父目录不存在: ${path.dirname(toRaw)}`), { code: 'BAD_REQUEST' });
                    if (!op.overwrite && existsSync(dest.target))
                        throw Object.assign(new Error(`目标已存在: ${dest.target}`), { code: 'ALREADY_EXISTS' });
                    if (dryRun) {
                        results.push({ index: i, op: kind, ok: true, dryRun: true, from, path: dest.target });
                        continue;
                    }
                    if (kind === 'move')
                        await rename(from, dest.target);
                    else
                        await copyDeep(from, dest.target);
                    results.push({ index: i, op: kind, ok: true, from, path: dest.target });
                }
                else if (kind === 'delete') {
                    const target = requireAbs(String(op.path || '').trim());
                    if (!target)
                        throw Object.assign(new Error('path 必须是绝对路径'), { code: 'BAD_REQUEST' });
                    if (isProtectedRoot(target))
                        throw Object.assign(new Error('禁止删除根目录或用户主目录根'), { code: 'FORBIDDEN' });
                    if (!existsSync(target))
                        throw Object.assign(new Error(`目标不存在: ${target}`), { code: 'NOT_FOUND' });
                    if (!dryRun)
                        await rm(target, { recursive: true, force: true });
                    results.push({ index: i, op: 'delete', ok: true, ...(dryRun ? { dryRun: true } : {}), path: target, removed: true });
                }
                else if (kind === 'upload') {
                    const target = requireAbs(String(op.path || '').trim());
                    if (!target)
                        throw Object.assign(new Error('path 必须是绝对路径'), { code: 'BAD_REQUEST' });
                    if (isProtectedRoot(target))
                        throw Object.assign(new Error('禁止写入根目录或用户主目录根'), { code: 'FORBIDDEN' });
                    const hasText = op.content !== undefined && op.content !== null;
                    const hasB64 = op.contentBase64 !== undefined && op.contentBase64 !== null;
                    if (hasText === hasB64)
                        throw Object.assign(new Error('content 与 contentBase64 必须二选一'), { code: 'BAD_REQUEST' });
                    let buf;
                    if (hasText) {
                        if (typeof op.content !== 'string')
                            throw Object.assign(new Error('content 必须是 UTF-8 文本字符串'), { code: 'BAD_REQUEST' });
                        buf = Buffer.from(op.content, 'utf8');
                    }
                    else {
                        if (typeof op.contentBase64 !== 'string')
                            throw Object.assign(new Error('contentBase64 必须是 Base64 字符串'), { code: 'BAD_REQUEST' });
                        const compact = op.contentBase64.replace(/\s+/g, '');
                        if (Buffer.from(compact, 'base64').toString('base64') !== compact) {
                            throw Object.assign(new Error('contentBase64 不是合法 Base64'), { code: 'BAD_REQUEST' });
                        }
                        buf = Buffer.from(compact, 'base64');
                    }
                    if (buf.length > 1024 * 1024) {
                        throw Object.assign(new Error(`单条 upload 解码后超过 1MiB 上限: ${buf.length} 字节`), { code: 'PAYLOAD_TOO_LARGE' });
                    }
                    uploadTotalBytes += buf.length;
                    if (uploadTotalBytes > 10 * 1024 * 1024) {
                        throw Object.assign(new Error('单次 batch upload 总字节数超过 10MiB 上限'), { code: 'PAYLOAD_TOO_LARGE' });
                    }
                    const st = await stat(target).catch(() => null);
                    if (st?.isDirectory())
                        throw Object.assign(new Error(`目标是已存在目录: ${target}`), { code: 'BAD_REQUEST' });
                    if (st && !op.overwrite)
                        throw Object.assign(new Error(`目标已存在: ${target}（overwrite:true 可覆盖）`), { code: 'ALREADY_EXISTS' });
                    const parent = path.dirname(target);
                    const parentOk = existsSync(parent) && statSync(parent).isDirectory();
                    if (!parentOk && !op.createDirs) {
                        throw Object.assign(new Error(`父目录不存在: ${parent}（createDirs:true 可自动创建）`), { code: 'BAD_REQUEST' });
                    }
                    if (dryRun) {
                        results.push({ index: i, op: 'upload', ok: true, dryRun: true, path: target, size: buf.length });
                        continue;
                    }
                    if (!parentOk)
                        await mkdir(parent, { recursive: true });
                    await writeFile(target, buf);
                    results.push({ index: i, op: 'upload', ok: true, path: target, size: buf.length, sha256: createHash('sha256').update(buf).digest('hex') });
                }
                else {
                    results.push({ index: i, op: kind || 'unknown', ok: false, error: `不支持的批量操作: ${kind}（仅 move/copy/delete/upload）`, code: 'BAD_REQUEST' });
                }
            }
            catch (err) {
                results.push({ index: i, op: kind || 'unknown', ok: false, error: err?.message || String(err), code: err?.code || 'INTERNAL_ERROR' });
            }
        }
        const failed = results.filter((r) => r.ok === false).length;
        finishIdempotent(req, res, 'batch', 200, {
            ok: true,
            data: { total: ops.length, succeeded: ops.length - failed, failed, results },
        });
    });
    // ---- POST /fs/archive ----
    router.post('/fs/archive', async (req, res, _params, _query, body) => {
        if (replayIfIdempotent(req, res, 'archive'))
            return;
        const raw = requireAbs(String(body?.path || '').trim());
        const format = String(body?.format || 'zip').toLowerCase();
        if (!raw) {
            sendErr(res, 400, 'BAD_REQUEST', 'path 必须是绝对路径');
            return;
        }
        if (!['zip', 'tar.gz'].includes(format)) {
            sendErr(res, 400, 'BAD_REQUEST', 'format 仅支持 zip / tar.gz');
            return;
        }
        if (!existsSync(raw) || !statSync(raw).isDirectory()) {
            sendErr(res, 400, 'BAD_REQUEST', `目标不是目录: ${raw}`);
            return;
        }
        if (isProtectedRoot(raw)) {
            sendErr(res, 403, 'FORBIDDEN', '禁止打包根目录或用户主目录根');
            return;
        }
        try {
            const entries = await collectArchiveEntries(raw);
            const ext = format === 'zip' ? '.zip' : '.tar.gz';
            const name = String(body?.name || '').trim() || `${path.basename(raw)}-${randomUUID().slice(0, 8)}${ext}`;
            const safeName = name.replace(/[\\/]/g, '_');
            const target = path.join(path.dirname(raw), safeName.endsWith(ext) ? safeName : safeName + ext);
            if (existsSync(target)) {
                sendErr(res, 409, 'ALREADY_EXISTS', `同名归档已存在: ${target}`);
                return;
            }
            const buf = format === 'zip' ? buildZip(entries) : buildTarGz(entries);
            await writeFile(target, buf);
            finishIdempotent(req, res, 'archive', 200, {
                ok: true,
                data: { path: target, name: path.basename(target), format, size: buf.length, entries: entries.length },
            });
        }
        catch (err) {
            sendErr(res, 500, 'ARCHIVE_FAILED', err?.message || String(err));
        }
    });
    // ---- GET /fs/head、/fs/tail（二进制安全区间读） ----
    async function readSlice(res, query, mode) {
        const raw = requireAbs(String(query.path || '').trim());
        if (!raw) {
            sendErr(res, 400, 'BAD_REQUEST', 'path 必须是绝对路径');
            return;
        }
        if (!existsSync(raw)) {
            sendErr(res, 404, 'NOT_FOUND', `文件不存在: ${raw}`);
            return;
        }
        const st = await stat(raw).catch(() => null);
        if (!st || !st.isFile()) {
            sendErr(res, 400, 'BAD_REQUEST', '该路径不是常规文件');
            return;
        }
        const bytes = Math.max(1, Math.min(8 * 1024 * 1024, Number(query.bytes) || 8192));
        const fh = await open(raw, 'r');
        try {
            let start;
            let length;
            if (mode === 'head') {
                start = 0;
                length = Math.min(bytes, st.size);
            }
            else {
                length = Math.min(bytes, st.size);
                start = st.size - length;
            }
            const buf = Buffer.alloc(length);
            if (length > 0)
                await fh.read(buf, 0, length, start);
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/octet-stream');
            res.setHeader('Content-Length', String(length));
            res.setHeader('X-Range-Start', String(start));
            res.setHeader('X-Range-End', String(start + length - 1));
            res.setHeader('X-Total-Size', String(st.size));
            res.end(buf);
        }
        finally {
            await fh.close();
        }
    }
    router.get('/fs/head', async (_req, res, _params, query) => { await readSlice(res, query, 'head'); });
    router.get('/fs/tail', async (_req, res, _params, query) => { await readSlice(res, query, 'tail'); });
}
/* 引用保留：appendFile 由 append 路由消费 */
void createWriteStream;
//# sourceMappingURL=fs-ops.js.map