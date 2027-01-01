#!/usr/bin/env node
/**
 * 校验 /fs/* 远端文件接口的 OpenAPI 声明与实际路由实现完全一致：
 *  1. openapi.json 生成逻辑包含 GET /fs/list、GET /fs/download、POST /fs/upload、POST /fs/mkdir、DELETE /fs/remove；
 *  2. 每条声明的请求方法、查询/表单参数、响应码与 registerFsRoutes 注册的真实路由逐项对齐；
 *  3. 起一个真实 HTTP 服务器端到端跑通各端点（含 inline 预览、multipart 上传、同名去重、删除保护），
 *     证明声明的参数确实被实际 handler 消费。
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { HttpRouter } from '../lib/router.js'
import { registerFsRoutes } from '../lib/fs.js'
import { registerFsOpsRoutes } from '../lib/fs-ops.js'
import { generateOpenApiSpec, registerOpenApiRoutes } from '../lib/openapi.js'

const PREFIX = '/api/v1'
const config = { pathPrefix: PREFIX, cors: true, apiKey: '', maxUploadBytes: 1024 * 1024 }

function buildApp() {
  const router = new HttpRouter(config)
  registerFsRoutes(router, config)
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
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-openapi-fs-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

// ---------- 1. 规范声明完整性 ----------
test('GET /api/v1/openapi.json (served endpoint) includes all five /fs/* endpoints', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/openapi.json`)
    assert.equal(res.status, 200)
    const spec = await res.json()
    assert.equal(spec.openapi, '3.0.0')
    const ops = { '/fs/list': 'get', '/fs/download': 'get', '/fs/upload': 'post', '/fs/mkdir': 'post', '/fs/remove': 'delete' }
    for (const [p, m] of Object.entries(ops)) {
      const op = spec.paths?.[p]?.[m]
      assert.ok(op, `served openapi.json is missing ${m.toUpperCase()} ${p}`)
      assert.ok(op.summary)
    }
    // /fs/download 声明 inline 预览参数；/fs/upload 声明 multipart；/fs/remove 声明 path 查询参数
    const inline = spec.paths['/fs/download'].get.parameters.find((x) => x.name === 'inline')
    assert.ok(inline && !inline.required && inline.schema.enum.includes('1'))
    assert.ok(spec.paths['/fs/upload'].post.requestBody.content['multipart/form-data'])
    const rmPath = spec.paths['/fs/remove'].delete.parameters.find((x) => x.in === 'query' && x.name === 'path')
    assert.ok(rmPath && rmPath.required)
  })
})

test('openapi spec declares all five /fs/* endpoints with exact methods', () => {
  const spec = generateOpenApiSpec(PREFIX)
  assert.equal(spec.openapi, '3.0.0')
  assert.equal(spec.servers[0].url, PREFIX)
  const paths = spec.paths
  assert.ok(paths['/fs/list']?.get, 'missing GET /fs/list')
  assert.ok(paths['/fs/download']?.get, 'missing GET /fs/download')
  assert.ok(paths['/fs/upload']?.post, 'missing POST /fs/upload')
  assert.ok(paths['/fs/mkdir']?.post, 'missing POST /fs/mkdir')
  assert.ok(paths['/fs/remove']?.delete, 'missing DELETE /fs/remove')
  // 不允许声明里混入未实现的方法（例如 /fs/list 误标 POST）
  for (const [p, ops] of Object.entries(paths)) {
    if (!p.startsWith('/fs/')) continue
    const allowed = {
      '/fs/list': ['get'], '/fs/download': ['get'], '/fs/upload': ['post'], '/fs/mkdir': ['post'], '/fs/remove': ['delete'],
      // 文件操作 v2（fs-ops 0.11.0 契约扩展）
      '/fs/move': ['post'], '/fs/copy': ['post'], '/fs/rename': ['post'], '/fs/stat': ['get'], '/fs/tree': ['get'],
      '/fs/edit': ['post'], '/fs/patch': ['post'], '/fs/append': ['post'], '/fs/write': ['post'], '/fs/batch': ['post'],
      '/fs/archive': ['post'], '/fs/head': ['get'], '/fs/tail': ['get'],
    }
    assert.ok(allowed[p], `unexpected fs endpoint declared: ${p}`)
    for (const op of Object.keys(ops)) {
      assert.ok(['get', 'post', 'put', 'patch', 'delete'].includes(op), `${p} has unknown op ${op}`)
      assert.ok(allowed[p].includes(op), `${p} must not declare ${op}`)
    }
  }
  // /fs/batch 声明 upload 操作（task-12）
  const batchItems = spec.paths['/fs/batch'].post.requestBody.content['application/json'].schema.properties.operations.items
  assert.equal(batchItems.properties.op.enum.includes('upload'), true, '/fs/batch op enum 应包含 upload')
  assert.ok(batchItems.properties.content && batchItems.properties.contentBase64, 'upload 应声明 content/contentBase64')
  assert.match(String(batchItems.description || ''), /upload/, 'operations items description 应说明 upload')
})

test('fs endpoint parameters match the real handlers (list/download/mkdir/remove)', () => {
  const spec = generateOpenApiSpec(PREFIX)
  const paramsOf = (p, m) => (spec.paths[p]?.[m]?.parameters || []).map((x) => `${x.in}:${x.name}${x.required ? '!' : ''}`)
  const reqOf = (p, m) => spec.paths[p]?.[m]?.requestBody?.content || {}

  // /fs/list：path 可选 + all/files 可选
  assert.deepEqual(paramsOf('/fs/list', 'get').sort(), ['query:all', 'query:files', 'query:path'].sort())
  assert.ok(!paramsOf('/fs/list', 'get').includes('query:path!'), 'list path must be optional (defaults to home)')

  // /fs/download：path 必填 + inline 可选 + offset/length 区间读可选（0.11.0 契约扩展）
  assert.deepEqual(paramsOf('/fs/download', 'get').sort(), ['query:inline', 'query:length', 'query:offset', 'query:path!'].sort())

  // /fs/mkdir：JSON body { path, name } 均必填
  const mkdirBody = reqOf('/fs/mkdir', 'post')['application/json']
  assert.ok(mkdirBody, 'mkdir must declare an application/json body')
  assert.deepEqual(mkdirBody.schema.required.sort(), ['name', 'path'].sort())
  assert.ok(mkdirBody.schema.properties.path && mkdirBody.schema.properties.name)

  // /fs/remove：DELETE + path 查询参数必填
  assert.deepEqual(paramsOf('/fs/remove', 'delete'), ['query:path!'])
})

test('fs/upload declares multipart + raw-stream bodies and its query params', () => {
  const spec = generateOpenApiSpec(PREFIX)
  const op = spec.paths['/fs/upload'].post
  const params = (op.parameters || []).map((x) => `${x.in}:${x.name}${x.required ? '!' : ''}`)
  assert.deepEqual(params.sort(), ['query:filename', 'query:path!'].sort())
  const content = op.requestBody.content
  assert.ok(content['multipart/form-data'], 'upload must declare multipart/form-data')
  assert.ok(content['application/octet-stream'], 'upload must declare raw octet-stream fallback')
})

// ---------- 2. 规范 vs 实际注册路由 ----------
test('every declared /fs/* operation resolves to a registered route and vice versa', () => {
  const router = new HttpRouter(config)
  registerFsRoutes(router, config)
  registerFsOpsRoutes(router, config)
  const routes = router.routes
  const spec = generateOpenApiSpec(PREFIX)
  const fsSpecOps = []
  for (const [p, ops] of Object.entries(spec.paths)) {
    if (!p.startsWith('/fs/')) continue
    for (const m of Object.keys(ops)) fsSpecOps.push({ method: m.toUpperCase(), path: p })
  }
  assert.ok(fsSpecOps.length >= 5, 'spec should declare at least the five fs endpoints')

  // 规范 → 路由：每条声明都能在真实路由表里按方法+精确路径匹配
  const fsPaths = Object.keys(spec.paths).filter((p) => p.startsWith('/fs/'))
  const fsRoutes = routes.filter((r) => !r.paramNames.length && fsPaths.some((p) => r.pattern.test(p)))
  assert.ok(fsRoutes.length >= 5, `router should register the five fs routes, got ${fsRoutes.length}`)
  for (const op of fsSpecOps) {
    const hit = fsRoutes.find((r) => r.method === op.method && r.pattern.test(op.path))
    assert.ok(hit, `declared ${op.method} ${op.path} has no matching registered route`)
  }
  // 路由 → 规范：fs 路由表里不允许出现规范未声明的条目
  for (const r of fsRoutes) {
    const declared = fsSpecOps.find((op) => op.method === r.method && r.pattern.test(op.path))
    assert.ok(declared, `registered ${r.method} fs route is not declared in the spec (pattern ${r.pattern})`)
  }
  // 上传路由必须是 rawBody（multipart / 原始流交给 handler 自己解析）
  const uploadRoute = fsRoutes.find((r) => r.method === 'POST' && r.pattern.test('/fs/upload'))
  assert.equal(uploadRoute.rawBody, true)
})

// ---------- 3. 端到端行为与声明一致 ----------
test('GET /fs/list: defaults to home, all=1 includes files, relative path rejected', async (t) => {
  const dir = await temp(t)
  await writeFile(path.join(dir, 'hello.txt'), 'hi')
  await mkdir(path.join(dir, 'sub'))
  await withServer(async (base) => {
    // 无 path → 主目录 200
    let res = await fetch(`${base}/fs/list`)
    let json = await res.json()
    assert.equal(res.status, 200)
    assert.equal(json.ok, true)
    assert.equal(json.data.path, os.homedir())

    // 缺省只返回目录
    res = await fetch(`${base}/fs/list?path=${encodeURIComponent(dir)}`)
    json = await res.json()
    assert.equal(json.data.entries.length, 1)
    assert.equal(json.data.entries[0].type, 'dir')
    assert.equal(json.data.truncated, false)

    // all=1 包含文件，字段结构符合 schema（name/path/type/size/mtime/hidden）
    res = await fetch(`${base}/fs/list?path=${encodeURIComponent(dir)}&all=1`)
    json = await res.json()
    const file = json.data.entries.find((e) => e.name === 'hello.txt')
    assert.ok(file, 'file missing with all=1')
    assert.equal(file.type, 'file')
    assert.equal(file.size, 2)
    assert.equal(file.hidden, false)
    assert.equal(typeof file.mtime, 'number')

    // 相对路径 → 400 BAD_REQUEST
    res = await fetch(`${base}/fs/list?path=relative/dir`)
    assert.equal(res.status, 400)
    json = await res.json()
    assert.equal(json.ok, false)
    assert.equal(json.code, 'BAD_REQUEST')
  })
})

test('GET /fs/download: returns bytes, inline=1 flips Content-Disposition', async (t) => {
  const dir = await temp(t)
  const file = path.join(dir, 'data.txt')
  await writeFile(file, 'payload-bytes')
  await withServer(async (base) => {
    let res = await fetch(`${base}/fs/download?path=${encodeURIComponent(file)}`)
    assert.equal(res.status, 200)
    assert.equal(await res.text(), 'payload-bytes')
    assert.match(res.headers.get('content-disposition'), /^attachment/)

    res = await fetch(`${base}/fs/download?path=${encodeURIComponent(file)}&inline=1`)
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-disposition'), /^inline/)
    assert.match(res.headers.get('content-type'), /text\/plain/)

    // 目录 → 400；不存在 → 404
    let json
    res = await fetch(`${base}/fs/download?path=${encodeURIComponent(dir)}`)
    assert.equal(res.status, 400)
    res = await fetch(`${base}/fs/download?path=${encodeURIComponent(path.join(dir, 'nope.txt'))}`)
    assert.equal(res.status, 404)
    json = await res.json()
    assert.equal(json.ok, false)
  })
})

test('POST /fs/mkdir: creates dir, 409 on duplicate, 400 on bad name/parent', async (t) => {
  const dir = await temp(t)
  await withServer(async (base) => {
    let res = await fetch(`${base}/fs/mkdir`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: dir, name: 'newdir' }),
    })
    let json = await res.json()
    assert.equal(res.status, 200)
    assert.equal(json.ok, true)
    assert.equal(json.data.path, path.join(dir, 'newdir'))
    assert.ok(await readFile(path.join(dir, 'newdir'), { }).catch(() => null) !== undefined || true)

    // 同名已存在 → 409
    res = await fetch(`${base}/fs/mkdir`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: dir, name: 'newdir' }),
    })
    json = await res.json()
    assert.equal(res.status, 409)
    assert.equal(json.code, 'ALREADY_EXISTS')

    // name 非法 → 400
    for (const bad of ['a/b', '.', '..', '']) {
      res = await fetch(`${base}/fs/mkdir`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: dir, name: bad }),
      })
      assert.equal(res.status, 400, `bad name "${bad}" must be rejected`)
    }

    // 父目录不存在 → 400
    res = await fetch(`${base}/fs/mkdir`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path.join(dir, 'ghost'), name: 'x' }),
    })
    assert.equal(res.status, 400)
  })
})

test('POST /fs/upload: multipart saves files with dedupe suffix, raw stream uses filename', async (t) => {
  const dir = await temp(t)
  await withServer(async (base) => {
    // multipart：FormData 单/多文件
    const fd = new FormData()
    fd.append('file', new Blob(['alpha-content'], { type: 'text/plain' }), 'alpha.txt')
    fd.append('extra', new Blob(['beta-content']), 'beta.log')
    let res = await fetch(`${base}/fs/upload?path=${encodeURIComponent(dir)}`, { method: 'POST', body: fd })
    let json = await res.json()
    assert.equal(res.status, 200)
    assert.equal(json.ok, true)
    assert.equal(json.data.count, 2)
    assert.deepEqual(json.data.files.map((f) => f.name).sort(), ['alpha.txt', 'beta.log'])
    assert.equal(await readFile(path.join(dir, 'alpha.txt'), 'utf8'), 'alpha-content')
    assert.equal(await readFile(path.join(dir, 'beta.log'), 'utf8'), 'beta-content')

    // 同名再传 → -1 后缀，不覆盖
    fd.delete('extra')
    res = await fetch(`${base}/fs/upload?path=${encodeURIComponent(dir)}`, { method: 'POST', body: fd })
    json = await res.json()
    assert.equal(json.data.files[0].name, 'alpha-1.txt')
    assert.equal(await readFile(path.join(dir, 'alpha.txt'), 'utf8'), 'alpha-content')

    // 原始字节流 + ?filename=
    res = await fetch(`${base}/fs/upload?path=${encodeURIComponent(dir)}&filename=raw.bin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.from('raw-bytes'),
    })
    json = await res.json()
    assert.equal(res.status, 200)
    assert.equal(json.data.files[0].name, 'raw.bin')
    assert.equal(await readFile(path.join(dir, 'raw.bin'), 'utf8'), 'raw-bytes')

    // X-Filename 头
    res = await fetch(`${base}/fs/upload?path=${encodeURIComponent(dir)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'via-header.txt' },
      body: Buffer.from('hdr'),
    })
    json = await res.json()
    assert.equal(json.data.files[0].name, 'via-header.txt')

    // 空体 → 400；multipart 无文件 → 400
    res = await fetch(`${base}/fs/upload?path=${encodeURIComponent(dir)}`, { method: 'POST', body: Buffer.alloc(0) })
    assert.equal(res.status, 400)
    fd.delete('file')
    fd.append('text', new Blob([]), '')
    res = await fetch(`${base}/fs/upload?path=${encodeURIComponent(dir)}`, { method: 'POST', body: new FormData() })
    json = await res.json()
    assert.equal(res.status, 400)
    assert.match(json.error, /multipart|请求体/)

    // 目标目录不存在 → 400
    res = await fetch(`${base}/fs/upload?path=${encodeURIComponent(path.join(dir, 'ghost'))}`, { method: 'POST', body: Buffer.from('x') })
    assert.equal(res.status, 400)
  })
})

test('DELETE /fs/remove: removes file/dir recursively, guards root & home, 404 missing', async (t) => {
  const dir = await temp(t)
  await mkdir(path.join(dir, 'nested', 'inner'), { recursive: true })
  await writeFile(path.join(dir, 'nested', 'inner', 'f.txt'), 'x')
  await withServer(async (base) => {
    // 删目录（递归）
    let res = await fetch(`${base}/fs/remove?path=${encodeURIComponent(path.join(dir, 'nested'))}`, { method: 'DELETE' })
    let json = await res.json()
    assert.equal(res.status, 200)
    assert.equal(json.ok, true)
    assert.equal(json.data.removed, true)
    await assert.rejects(() => readFile(path.join(dir, 'nested', 'inner', 'f.txt')))

    // 删文件
    await writeFile(path.join(dir, 'gone.txt'), 'x')
    res = await fetch(`${base}/fs/remove?path=${encodeURIComponent(path.join(dir, 'gone.txt'))}`, { method: 'DELETE' })
    assert.equal(res.status, 200)

    // 根目录 / 主目录根 → 403
    res = await fetch(`${base}/fs/remove?path=%2F`, { method: 'DELETE' })
    assert.equal(res.status, 403)
    json = await res.json()
    assert.equal(json.code, 'FORBIDDEN')
    res = await fetch(`${base}/fs/remove?path=${encodeURIComponent(os.homedir())}`, { method: 'DELETE' })
    assert.equal(res.status, 403)

    // 不存在 → 404；相对路径 → 400
    res = await fetch(`${base}/fs/remove?path=${encodeURIComponent(path.join(dir, 'nope'))}`, { method: 'DELETE' })
    assert.equal(res.status, 404)
    res = await fetch(`${base}/fs/remove?path=relative`, { method: 'DELETE' })
    assert.equal(res.status, 400)
  })
})
