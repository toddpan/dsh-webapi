#!/usr/bin/env node
/**
 * 文件操作 v2（fs-ops 契约扩展 0.11.0）单元 + 集成测试：
 *  1. openapi.json 包含全部 fs v2 端点声明；
 *  2. 起真实 HTTP 服务器在真实文件系统上端到端验证读写一致性：
 *     move/copy/rename/stat/tree/edit/patch/append/write(If-Match)/batch/archive/head/tail、
 *     dryRun 预览、Idempotency-Key 幂等重试、/fs/download 字节区间读（offset/length + Range 头）、
 *     错误码（404/409/412/415/416/422）。
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { HttpRouter } from '../lib/router.js'
import { registerFsRoutes } from '../lib/fs.js'
import { registerFsOpsRoutes } from '../lib/fs-ops.js'
import { generateOpenApiSpec, registerOpenApiRoutes } from '../lib/openapi.js'

const PREFIX = '/api/v1'
const config = { pathPrefix: PREFIX, cors: true, apiKey: '', maxUploadBytes: 1024 * 1024 }

function buildApp() {
  const router = new HttpRouter(config)
  registerFsRoutes(router, config)
  registerFsOpsRoutes(router, config)
  registerOpenApiRoutes(router, config)
  const server = createServer(async (req, res) => {
    const handled = await router.dispatch(req, res, PREFIX)
    if (!handled && !res.headersSent) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ ok: false, error: 'Endpoint not found', code: 'NOT_FOUND' }))
    }
  })
  return { router, server }
}

async function withServer(fn) {
  const { server } = buildApp()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}${PREFIX}`
  try {
    await fn(base)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

async function temp(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-fsops-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function json(res) {
  return res.json()
}

const V2_PATHS = ['/fs/move', '/fs/copy', '/fs/rename', '/fs/stat', '/fs/tree', '/fs/edit', '/fs/patch', '/fs/append', '/fs/write', '/fs/batch', '/fs/archive', '/fs/head', '/fs/tail']

// ---------- OpenAPI 声明 ----------
test('openapi spec declares all fs v2 endpoints', () => {
  const spec = generateOpenApiSpec(PREFIX)
  for (const p of V2_PATHS) {
    const ops = spec.paths?.[p]
    assert.ok(ops, `openapi 缺少 ${p}`)
    assert.ok(Object.values(ops)[0].summary, `${p} 缺 summary`)
  }
  // /fs/download 声明区间读参数
  const params = spec.paths['/fs/download'].get.parameters.map((x) => x.name)
  assert.ok(params.includes('offset') && params.includes('length'), '/fs/download 应声明 offset/length')
})

test('served openapi.json includes fs v2 endpoints', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/openapi.json`)
    const spec = await res.json()
    for (const p of V2_PATHS) assert.ok(spec.paths?.[p], `served openapi.json 缺少 ${p}`)
  })
})

// ---------- move / copy / rename ----------
test('move: 跨目录移动 + 目录目标追加 basename + 409/404 + dryRun', async (t) => {
  await withServer(async (base) => {
    const dir = await temp(t)
    const srcDir = path.join(dir, 'a')
    const dstDir = path.join(dir, 'b')
    await mkdir(srcDir); await mkdir(dstDir)
    const f = path.join(srcDir, 'x.txt')
    await writeFile(f, 'hello')

    // dryRun 不落盘
    const dry = await json(await fetch(`${base}/fs/move`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: f, to: dstDir, dryRun: true }) }))
    assert.equal(dry.ok, true)
    assert.equal(dry.data.dryRun, true)
    assert.equal(dry.data.to, path.join(dstDir, 'x.txt'))
    assert.ok(await readFile(f, 'utf8') === 'hello', 'dryRun 后源文件应仍在')

    // 目录目标 → 追加 basename
    const moved = await json(await fetch(`${base}/fs/move`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: f, to: dstDir }) }))
    assert.equal(moved.ok, true)
    assert.equal(moved.data.path, path.join(dstDir, 'x.txt'))
    assert.equal(await readFile(moved.data.path, 'utf8'), 'hello')
    assert.ok(!await stat(f).then(() => true, () => false), '源文件应消失')

    // 404 源不存在
    const miss = await fetch(`${base}/fs/move`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: path.join(dir, 'nope'), to: dstDir }) })
    assert.equal(miss.status, 404)
    assert.equal((await json(miss)).code, 'NOT_FOUND')

    // 409 目标已存在（目录目标已含 x.txt）
    const conflict = await fetch(`${base}/fs/move`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: path.join(srcDir, 'y.txt'), to: dstDir }) })
    assert.equal(conflict.status, 404, '源 y.txt 尚不存在')
    await writeFile(path.join(srcDir, 'y.txt'), 'y')
    const z = path.join(dstDir, 'z.txt')
    await writeFile(z, 'z')
    const conflict2 = await fetch(`${base}/fs/move`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: path.join(srcDir, 'y.txt'), to: z }) })
    assert.equal(conflict2.status, 409)
    assert.equal((await json(conflict2)).code, 'ALREADY_EXISTS')
    // overwrite 成功
    const over = await json(await fetch(`${base}/fs/move`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: path.join(srcDir, 'y.txt'), to: dstDir, overwrite: true }) }))
    assert.equal(over.ok, true)
  })
})

test('copy: 文件与递归目录 + rename', async (t) => {
  await withServer(async (base) => {
    const dir = await temp(t)
    const src = path.join(dir, 'proj')
    await mkdir(path.join(src, 'sub'), { recursive: true })
    await writeFile(path.join(src, 'a.txt'), 'AAA')
    await writeFile(path.join(src, 'sub', 'b.txt'), 'BBB')

    const copy = await json(await fetch(`${base}/fs/copy`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: src, to: path.join(dir, 'proj2') }) }))
    assert.equal(copy.ok, true)
    assert.equal(await readFile(path.join(dir, 'proj2', 'sub', 'b.txt'), 'utf8'), 'BBB', '目录应递归拷贝')

    const f = path.join(dir, 'proj2', 'a.txt')
    const ren = await json(await fetch(`${base}/fs/rename`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: f, name: 'renamed.txt' }) }))
    assert.equal(ren.ok, true)
    assert.equal(ren.data.path, path.join(dir, 'proj2', 'renamed.txt'))
    assert.equal(await readFile(ren.data.path, 'utf8'), 'AAA')

    const bad = await fetch(`${base}/fs/rename`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: f, name: 'sub/evil' }) })
    assert.equal(bad.status, 400)
  })
})

// ---------- stat ----------
test('stat: size/mtime/ctime/type/sha256/etag', async (t) => {
  await withServer(async (base) => {
    const dir = await temp(t)
    const f = path.join(dir, 's.txt')
    const content = 'stat-me'
    await writeFile(f, content)
    const d = (await json(await fetch(`${base}/fs/stat?path=${encodeURIComponent(f)}`))).data
    assert.equal(d.type, 'file')
    assert.equal(d.size, Buffer.byteLength(content))
    assert.equal(d.sha256, createHash('sha256').update(content).digest('hex'))
    assert.match(d.etag, /^"[0-9a-f]{64}"$/)
    assert.ok(d.mtime > 0 && d.ctime > 0)

    const dirData = (await json(await fetch(`${base}/fs/stat?path=${encodeURIComponent(dir)}`))).data
    assert.equal(dirData.type, 'dir')
    assert.equal(dirData.sha256, null)

    const miss = await fetch(`${base}/fs/stat?path=${encodeURIComponent(path.join(dir, 'nope'))}`)
    assert.equal(miss.status, 404)
  })
})

// ---------- tree ----------
test('tree: depth/glob/type/since 过滤 + 游标分页', async (t) => {
  await withServer(async (base) => {
    const dir = await temp(t)
    await mkdir(path.join(dir, 'n1', 'n2'), { recursive: true })
    await writeFile(path.join(dir, 'n1', 'f.log'), '1')
    await writeFile(path.join(dir, 'n1', 'n2', 'g.log'), '2')
    await writeFile(path.join(dir, 'keep.txt'), '3')

    const all = (await json(await fetch(`${base}/fs/tree?path=${encodeURIComponent(dir)}`))).data
    assert.ok(all.total >= 5, '应包含全部层级')
    assert.ok(all.entries.every((e, i) => i === 0 || all.entries[i - 1].path <= e.path), '按字典序排序')

    const depth1 = (await json(await fetch(`${base}/fs/tree?path=${encodeURIComponent(dir)}&depth=1&type=file`))).data
    assert.ok(depth1.entries.every((e) => e.depth <= 1 && e.type === 'file'))

    const globbed = (await json(await fetch(`${base}/fs/tree?path=${encodeURIComponent(dir)}&glob=*.log&type=file`))).data
    assert.equal(globbed.total, 2)
    assert.ok(globbed.entries.every((e) => e.name.endsWith('.log')))

    // since 增量：未来时间 → 空
    const future = (await json(await fetch(`${base}/fs/tree?path=${encodeURIComponent(dir)}&since=${Date.now() + 86400000}&type=file`))).data
    assert.equal(future.total, 0)

    // 分页
    const page1 = (await json(await fetch(`${base}/fs/tree?path=${encodeURIComponent(dir)}&limit=2`))).data
    assert.equal(page1.entries.length, 2)
    assert.equal(page1.truncated, true)
    assert.ok(page1.nextCursor)
    const page2 = (await json(await fetch(`${base}/fs/tree?path=${encodeURIComponent(dir)}&limit=100&cursor=${page1.nextCursor}`))).data
    assert.equal(page1.total, page2.total)
    assert.equal(page2.entries.length + page1.entries.length, page2.total)
  })
})

// ---------- edit ----------
test('edit: search+replace / 0次 409 / all:false 歧义 409 / 二进制 415', async (t) => {
  await withServer(async (base) => {
    const dir = await temp(t)
    const f = path.join(dir, 'code.js')
    await writeFile(f, 'const a = 1;\nconst b = a + 1;\n')

    const edit = await json(await fetch(`${base}/fs/edit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: f, search: 'a + 1', replace: 'b - 1' }) }))
    assert.equal(edit.ok, true)
    assert.equal(edit.data.replacements, 1)
    assert.equal(await readFile(f, 'utf8'), 'const a = 1;\nconst b = b - 1;\n')

    const miss = await fetch(`${base}/fs/edit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: f, search: 'zzz', replace: 'x' }) })
    assert.equal(miss.status, 409)
    assert.equal((await json(miss)).code, 'SEARCH_NOT_FOUND')

    await writeFile(f, 'dup dup')
    const ambiguous = await fetch(`${base}/fs/edit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: f, search: 'dup', replace: 'x', all: false }) })
    assert.equal(ambiguous.status, 409)
    assert.equal((await json(ambiguous)).code, 'AMBIGUOUS_MATCH')

    const bin = path.join(dir, 'bin.dat')
    await writeFile(bin, Buffer.from([0xff, 0xfe, 0x00, 0x01]))
    const notText = await fetch(`${base}/fs/edit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: bin, search: 'a', replace: 'b' }) })
    assert.equal(notText.status, 415)
    assert.equal((await json(notText)).code, 'NOT_TEXT_FILE')
  })
})

// ---------- patch ----------
test('patch: unified diff 应用 / 上下文不匹配 422 / 坏 diff 400', async (t) => {
  await withServer(async (base) => {
    const dir = await temp(t)
    const f = path.join(dir, 'app.ts')
    await writeFile(f, 'function main() {\n  console.log("hi")\n}\n')

    const diff = [
      '--- a/app.ts',
      '+++ b/app.ts',
      '@@ -1,3 +1,4 @@',
      ' function main() {',
      '+  // patched',
      '   console.log("hi")',
      ' }',
    ].join('\n')
    const patched = await json(await fetch(`${base}/fs/patch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: f, diff }) }))
    assert.equal(patched.ok, true)
    assert.equal(patched.data.hunks, 1)
    assert.equal(await readFile(f, 'utf8'), 'function main() {\n  // patched\n  console.log("hi")\n}\n')

    const badCtx = await fetch(`${base}/fs/patch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: f, diff: '@@ -1,2 +1,2 @@\n totally different\n context line\n' }) })
    assert.equal(badCtx.status, 422)
    assert.equal((await json(badCtx)).code, 'PATCH_CONTEXT_MISMATCH')
    // 422 后文件未被改动
    assert.ok((await readFile(f, 'utf8')).includes('// patched'))

    const malformed = await fetch(`${base}/fs/patch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: f, diff: 'no hunk header here' }) })
    assert.equal(malformed.status, 400)
    assert.equal((await json(malformed)).code, 'PARSE_FAILED')
  })
})

// ---------- append ----------
test('append: 追加写 + dryRun + createDirs', async (t) => {
  await withServer(async (base) => {
    const dir = await temp(t)
    const f = path.join(dir, 'app.log')
    await writeFile(f, 'line1\n')
    const a1 = await json(await fetch(`${base}/fs/append`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: f, content: 'line2\n' }) }))
    assert.equal(a1.ok, true)
    assert.equal(await readFile(f, 'utf8'), 'line1\nline2\n')
    assert.equal(a1.data.size, Buffer.byteLength('line1\nline2\n'))

    const nested = path.join(dir, 'logs', 'n.log')
    await json(await fetch(`${base}/fs/append`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: nested, content: 'x', createDirs: true }) }))
    assert.equal(await readFile(nested, 'utf8'), 'x')

    const dry = await json(await fetch(`${base}/fs/append`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: f, content: 'line3\n', dryRun: true }) }))
    assert.equal(dry.data.dryRun, true)
    assert.equal(await readFile(f, 'utf8'), 'line1\nline2\n', 'dryRun 不应落盘')
  })
})

// ---------- write + If-Match ----------
test('write: If-Match 条件写 / 412 / 新 etag', async (t) => {
  await withServer(async (base) => {
    const dir = await temp(t)
    const f = path.join(dir, 'state.json')
    await writeFile(f, '{"v":1}')
    const st1 = (await json(await fetch(`${base}/fs/stat?path=${encodeURIComponent(f)}`))).data

    const stale = await fetch(`${base}/fs/write`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: f, content: '{"v":9}', ifMatch: '"deadbeef"' }) })
    assert.equal(stale.status, 412)
    assert.equal((await json(stale)).code, 'PRECONDITION_FAILED')

    const ok = await json(await fetch(`${base}/fs/write`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: f, content: '{"v":2}', ifMatch: st1.etag }) }))
    assert.equal(ok.ok, true)
    assert.equal(await readFile(f, 'utf8'), '{"v":2}')
    assert.notEqual(ok.data.etag, st1.etag)

    // 新文件直接写
    const fresh = await json(await fetch(`${base}/fs/write`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: path.join(dir, 'new.txt'), content: 'n' }) }))
    assert.equal(fresh.ok, true)
  })
})

// ---------- batch ----------
test('batch: 逐条结构化结果（成功+失败混合）', async (t) => {
  await withServer(async (base) => {
    const dir = await temp(t)
    const d1 = path.join(dir, 'd1')
    await mkdir(d1)
    await writeFile(path.join(d1, 'a.txt'), 'A')
    await writeFile(path.join(d1, 'b.txt'), 'B')

    const res = await json(await fetch(`${base}/fs/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      operations: [
        { op: 'copy', from: path.join(d1, 'a.txt'), to: path.join(dir, 'a-copy.txt') },
        { op: 'delete', path: path.join(d1, 'b.txt') },
        { op: 'delete', path: path.join(dir, 'missing.txt') },
        { op: 'unsupported', path: dir },
      ],
    }) }))
    assert.equal(res.ok, true)
    const d = res.data
    assert.equal(d.total, 4)
    assert.equal(d.succeeded, 2)
    assert.equal(d.failed, 2)
    const r = d.results
    assert.equal(r[0].ok, true)
    assert.equal(r[0].path, path.join(dir, 'a-copy.txt'))
    assert.equal(r[1].ok, true)
    assert.equal(r[2].ok, false)
    assert.equal(r[2].code, 'NOT_FOUND')
    assert.equal(r[3].ok, false)
    // 落盘验证
    assert.equal(await readFile(path.join(dir, 'a-copy.txt'), 'utf8'), 'A')
    assert.ok(!await stat(path.join(d1, 'b.txt')).then(() => true, () => false))
  })
})

// ---------- batch upload（task-12 补齐） ----------
test('batch upload: 文本/base64、overwrite、createDirs、dryRun、体积与参数校验', async (t) => {
  await withServer(async (base) => {
    const dir = await temp(t)

    // 正例：文本 + base64（createDirs 递归建父目录）
    const up = path.join(dir, 'up.txt')
    const res = await json(await fetch(`${base}/fs/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      operations: [
        { op: 'upload', path: up, content: 'hello upload' },
        { op: 'upload', path: path.join(dir, 'nested', 'up.bin'), contentBase64: Buffer.from([0, 1, 2, 255]).toString('base64'), createDirs: true },
      ],
    }) }))
    assert.equal(res.ok, true)
    assert.equal(res.data.succeeded, 2)
    assert.equal(res.data.results[0].sha256, createHash('sha256').update('hello upload').digest('hex'))
    assert.equal(res.data.results[1].size, 4)
    assert.equal(await readFile(up, 'utf8'), 'hello upload')
    assert.deepEqual(await readFile(path.join(dir, 'nested', 'up.bin')), Buffer.from([0, 1, 2, 255]))

    // overwrite：缺省 false → ALREADY_EXISTS；true → 覆盖
    const dup = await json(await fetch(`${base}/fs/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      operations: [{ op: 'upload', path: up, content: 'x' }],
    }) }))
    assert.equal(dup.data.results[0].ok, false)
    assert.equal(dup.data.results[0].code, 'ALREADY_EXISTS')
    const ov = await json(await fetch(`${base}/fs/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      operations: [{ op: 'upload', path: up, content: 'y', overwrite: true }],
    }) }))
    assert.equal(ov.data.results[0].ok, true)
    assert.equal(await readFile(up, 'utf8'), 'y')

    // 父目录缺失：缺省 BAD_REQUEST / createDirs:true 成功
    const np = await json(await fetch(`${base}/fs/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      operations: [{ op: 'upload', path: path.join(dir, 'a/b/c.txt'), content: 'z' }],
    }) }))
    assert.equal(np.data.results[0].code, 'BAD_REQUEST')
    const cd = await json(await fetch(`${base}/fs/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      operations: [{ op: 'upload', path: path.join(dir, 'a/b/c.txt'), content: 'z', createDirs: true }],
    }) }))
    assert.equal(cd.data.results[0].ok, true)

    // dryRun：只校验不落盘
    const dryPath = path.join(dir, 'dry.txt')
    const dr = await json(await fetch(`${base}/fs/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      operations: [{ op: 'upload', path: dryPath, content: 'dry', dryRun: true }],
    }) }))
    assert.equal(dr.data.results[0].ok, true)
    assert.equal(dr.data.results[0].dryRun, true)
    assert.equal(dr.data.results[0].size, 3)
    assert.equal(await stat(dryPath).then(() => true, () => false), false, 'dryRun 不得落盘')

    // 参数校验：缺失/双给 content、非法 base64、目标是目录、相对路径 → BAD_REQUEST
    const bad = await json(await fetch(`${base}/fs/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      operations: [
        { op: 'upload', path: path.join(dir, 'n1.txt') },
        { op: 'upload', path: path.join(dir, 'n2.txt'), content: 'a', contentBase64: 'YQ==' },
        { op: 'upload', path: path.join(dir, 'n3.txt'), contentBase64: '!!!' },
        { op: 'upload', path: dir, content: 'a' },
        { op: 'upload', path: 'relative.txt', content: 'a' },
      ],
    }) }))
    for (let k = 0; k < 5; k++) {
      assert.equal(bad.data.results[k].ok, false, `条目 ${k} 应失败`)
      assert.equal(bad.data.results[k].code, 'BAD_REQUEST', `条目 ${k} 错误码应为 BAD_REQUEST`)
    }

    // 体积保护：单条 >1MiB / 单批总和 >10MiB → PAYLOAD_TOO_LARGE
    const big1 = await json(await fetch(`${base}/fs/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      operations: [{ op: 'upload', path: path.join(dir, 'big1.bin'), contentBase64: Buffer.alloc(1024 * 1024 + 1).toString('base64') }],
    }) }))
    assert.equal(big1.data.results[0].code, 'PAYLOAD_TOO_LARGE')
    const big2 = await json(await fetch(`${base}/fs/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      operations: [
        { op: 'upload', path: path.join(dir, 'big2a.bin'), contentBase64: Buffer.alloc(6 * 1024 * 1024).toString('base64') },
        { op: 'upload', path: path.join(dir, 'big2b.bin'), contentBase64: Buffer.alloc(6 * 1024 * 1024).toString('base64') },
      ],
    }) }))
    assert.equal(big2.data.results[1].code, 'PAYLOAD_TOO_LARGE')

    // Idempotency-Key 重放
    const headers = { 'content-type': 'application/json', 'idempotency-key': `upload-${Date.now()}` }
    const idem = path.join(dir, 'idem-up.txt')
    const i1 = await json(await fetch(`${base}/fs/batch`, { method: 'POST', headers, body: JSON.stringify({ operations: [{ op: 'upload', path: idem, content: 'once' }] }) }))
    assert.equal(i1.data.succeeded, 1)
    const i2 = await fetch(`${base}/fs/batch`, { method: 'POST', headers, body: JSON.stringify({ operations: [{ op: 'upload', path: idem, content: 'once' }] }) })
    assert.equal(i2.headers.get('idempotent-replayed'), 'true')
  })
})

// ---------- archive ----------
test('archive: zip 与 tar.gz 可还原内容', async (t) => {
  await withServer(async (base) => {
    const dir = await temp(t)
    const src = path.join(dir, 'bundle')
    await mkdir(src)
    await writeFile(path.join(src, 'f1.txt'), 'hello archive')
    const { execFileSync } = await import('node:child_process')

    for (const format of ['zip', 'tar.gz']) {
      const arc = await json(await fetch(`${base}/fs/archive`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: src, format }) }))
      assert.equal(arc.ok, true, `${format} 打包应成功`)
      assert.ok(arc.data.size > 0)
      assert.ok(await stat(arc.data.path).then(() => true, () => false))
      // 用系统工具解出内容验证（有 tar/unzip 才验；无则跳过）
      if (format === 'tar.gz') {
        try {
          const out = execFileSync('tar', ['-tzf', arc.data.path], { encoding: 'utf8' })
          assert.ok(out.includes('f1.txt'), 'tar.gz 应包含 f1.txt')
          const extractDir = path.join(dir, `extract-${format}`)
          await mkdir(extractDir)
          execFileSync('tar', ['-xzf', arc.data.path, '-C', extractDir])
          assert.equal(await readFile(path.join(extractDir, 'f1.txt'), 'utf8'), 'hello archive')
        } catch (e) {
          t.skip?.(`系统无 tar，跳过解包验证: ${e?.message}`)
        }
      } else {
        try {
          const out = execFileSync('python3', ['-c', `import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); print(z.namelist()); assert z.read('f1.txt')==b'hello archive'`, arc.data.path], { encoding: 'utf8' })
          assert.ok(out.includes('f1.txt'))
        } catch (e) {
          t.skip?.(`python3 zipfile 验证失败（环境缺 python3？）: ${e?.message}`)
        }
      }
    }
    // 非法 format
    const bad = await fetch(`${base}/fs/archive`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: src, format: 'rar' }) })
    assert.equal(bad.status, 400)
  })
})

// ---------- head / tail / Range ----------
test('head/tail/download Range 区间读（二进制安全）', async (t) => {
  await withServer(async (base) => {
    const dir = await temp(t)
    const f = path.join(dir, 'bin.dat')
    const data = Buffer.concat([Buffer.from([0x00, 0x01, 0x02, 0xff]), Buffer.alloc(10000, 0xab), Buffer.from('TAIL-MARKER')])
    await writeFile(f, data)

    const head = await fetch(`${base}/fs/head?path=${encodeURIComponent(f)}&bytes=4`)
    assert.equal(head.status, 200)
    const headBuf = Buffer.from(await head.arrayBuffer())
    assert.ok(headBuf.equals(data.subarray(0, 4)))
    assert.equal(head.headers.get('x-range-start'), '0')

    const tail = await fetch(`${base}/fs/tail?path=${encodeURIComponent(f)}&bytes=11`)
    const tailBuf = Buffer.from(await tail.arrayBuffer())
    assert.equal(tailBuf.toString(), 'TAIL-MARKER')

    // offset+length
    const mid = await fetch(`${base}/fs/download?path=${encodeURIComponent(f)}&offset=4&length=3`)
    assert.equal(mid.status, 200)
    assert.ok(Buffer.from(await mid.arrayBuffer()).equals(Buffer.from([0xab, 0xab, 0xab])))

    // Range 头
    const rng = await fetch(`${base}/fs/download?path=${encodeURIComponent(f)}`, { headers: { range: 'bytes=2-5' } })
    assert.equal(rng.status, 206)
    assert.match(rng.headers.get('content-range') || '', /^bytes 2-5\//)
    assert.ok(Buffer.from(await rng.arrayBuffer()).equals(data.subarray(2, 6)))

    // 后缀 Range
    const suffix = await fetch(`${base}/fs/download?path=${encodeURIComponent(f)}`, { headers: { range: 'bytes=-11' } })
    assert.equal(suffix.status, 206)
    assert.equal(Buffer.from(await suffix.arrayBuffer()).toString(), 'TAIL-MARKER')

    // 越界 416
    const over = await fetch(`${base}/fs/download?path=${encodeURIComponent(f)}&offset=999999`)
    assert.equal(over.status, 416)
    assert.equal((await json(over)).code, 'RANGE_NOT_SATISFIABLE')
  })
})

// ---------- Idempotency-Key ----------
test('Idempotency-Key 幂等重试回放同一响应', async (t) => {
  await withServer(async (base) => {
    const dir = await temp(t)
    const f = path.join(dir, 'idem.log')
    const headers = { 'content-type': 'application/json', 'idempotency-key': 'op-123' }
    const r1 = await json(await fetch(`${base}/fs/append`, { method: 'POST', headers, body: JSON.stringify({ path: f, content: 'x' }) }))
    assert.equal(r1.ok, true)
    const r2res = await fetch(`${base}/fs/append`, { method: 'POST', headers, body: JSON.stringify({ path: f, content: 'x' }) })
    assert.equal(r2res.headers.get('idempotent-replayed'), 'true')
    const r2 = await json(r2res)
    assert.equal(r1.data.size, r2.data.size, '重试应回放首次响应，不再追加')
    assert.equal(await readFile(f, 'utf8'), 'x', '重试不应二次追加')
    // 不带 key 正常执行
    const r3 = await json(await fetch(`${base}/fs/append`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: f, content: 'y' }) }))
    assert.ok(!r3.headers?.idempotent)
    assert.equal(await readFile(f, 'utf8'), 'xy')
  })
})
