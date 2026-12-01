#!/usr/bin/env node
/**
 * 会话级原生 systemPrompt（appendSystemPrompt）测试。
 *
 * 覆盖：
 * 1. 输入规范化（trim / 换行统一 / 长度上限 / 非字符串 / 空串清空语义）；
 * 2. SessionSystemPromptStore 持久化（跨实例文件读回 / 清空 / 删除 / 损坏恢复 / 同步 peek）；
 * 3. REST 路由：POST /sessions 注入与别名、GET 详情元数据、GET/PUT /sessions/:id/system-prompt、
 *    DELETE 清理、旧客户端不传字段的向后兼容、宿主不支持时的降级与 501；
 * 4. 真实宿主集成（可选，检出缺失时跳过）：把本插件 section 注册进真正的
 *    @deepseek-ai/dsh-system-prompt registry，验证
 *    - POST 后 assemble({ agent }) 原生注入且其它会话不受影响；
 *    - interpolate:false 时 `{{...}}` 字面量不触发严格插值抛错；
 *    - PUT 更新 / 清空后下一次 assemble 立即生效（等价 /compact 后持续生效：
 *      compaction 只替换同会话历史区间，不重建会话，section 每步按会话 id 重读）。
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { HttpRouter } from '../lib/router.js'
import { registerSessionRoutes, resolveSessionSystemPromptInput } from '../lib/sessions.js'
import {
  SessionSystemPromptStore,
  SESSION_SYSTEM_PROMPT_SECTION,
  normalizeSystemPromptInput,
  registerSessionSystemPrompt,
} from '../lib/session-system-prompt.js'

// ==================== fixture ====================

async function tempHome(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-web-sp-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function makeStore(dshHome, maxChars) {
  return new SessionSystemPromptStore({ dshHome, ...(maxChars ? { maxChars } : {}) })
}

/** 装配路由：宿主服务可注入；promptStore 缺省时模拟未启用本功能的旧节点 */
async function fixture(t, { withStore = true, hostSupported = true, maxChars, dshHome, services = {} } = {}) {
  const home = dshHome ?? await tempHome(t)
  const store = withStore ? makeStore(home, maxChars) : undefined
  // hostSupported=true 模拟 registerSessionSystemPrompt 在宿主注册成功后的能力标记
  if (store && hostSupported) store.markSupported(true)
  const counters = { created: [], renamed: [] }
  const knownSessions = new Set()
  const controller = {
    async create(input) {
      counters.created.push(input)
      knownSessions.add(String(input.sessionId))
      return { sessionId: input.sessionId }
    },
    async rename(input) {
      counters.renamed.push(input)
      return { title: input.title }
    },
    // GET /sessions/:id 的冷读取入口（旧宿主 inspect 形态；会话详情需要 meta）
    async inspect(sessionId) {
      if (!knownSessions.has(String(sessionId))) throw new Error('no persisted session')
      return { meta: { id: String(sessionId), title: 'fixture', cwd: '/fixture' }, events: [] }
    },
    async resolveAgent() { return { error: { message: 'not live' } } },
  }
  const ctx = {
    get: key => (key === 'sessionController' ? controller : services[key] ?? undefined),
  }
  const router = new HttpRouter({ cors: false, apiKey: '' })
  registerSessionRoutes(ctx, router, {}, store)
  const server = http.createServer((req, res) => {
    router.dispatch(req, res, '').catch(error => { res.statusCode = 500; res.end(String(error)) })
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  const base = `http://127.0.0.1:${server.address().port}`
  async function request(method, requestPath, body) {
    const response = await fetch(base + requestPath, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    })
    return { status: response.status, body: await response.json() }
  }
  return { store, counters, request, home }
}

// ==================== 输入规范化 ====================

test('normalize trims whitespace and unifies line endings', () => {
  const r = normalizeSystemPromptInput('  你是执行者\r\n尽职尽责。\r\n  ')
  assert.equal(r.ok, true)
  assert.equal(r.text, '你是执行者\n尽职尽责。')
})

test('normalize rejects non-string input', () => {
  assert.equal(normalizeSystemPromptInput(42).code, 'SYSTEM_PROMPT_INVALID')
  assert.equal(normalizeSystemPromptInput(null).code, 'SYSTEM_PROMPT_REQUIRED')
})

test('normalize enforces the length cap with the normalized length', () => {
  const r = normalizeSystemPromptInput('a'.repeat(11), 10)
  assert.equal(r.ok, false)
  assert.equal(r.code, 'SYSTEM_PROMPT_TOO_LONG')
  assert.equal(r.length, 11)
})

test('normalize treats whitespace-only text as a valid empty (clear) prompt', () => {
  const r = normalizeSystemPromptInput('   \n  ')
  assert.equal(r.ok, true)
  assert.equal(r.text, '')
})

test('resolveSessionSystemPromptInput treats the alias as equivalent and rejects conflicts', () => {
  const primary = resolveSessionSystemPromptInput({ systemPrompt: 'A' }, 100)
  const alias = resolveSessionSystemPromptInput({ appendSystemPrompt: 'A' }, 100)
  assert.deepEqual(primary, alias)
  const conflict = resolveSessionSystemPromptInput({ systemPrompt: 'A', appendSystemPrompt: 'B' }, 100)
  assert.equal(conflict.code, 'SYSTEM_PROMPT_CONFLICT')
  const matching = resolveSessionSystemPromptInput({ systemPrompt: 'A', appendSystemPrompt: 'A ' }, 100)
  assert.deepEqual(matching, { provided: true, text: 'A' })
  assert.deepEqual(resolveSessionSystemPromptInput({}, 100), { provided: false, text: '' })
})

// ==================== 存储单元 ====================

test('store roundtrip persists across instances and clears on empty set', async t => {
  const home = await tempHome(t)
  const store = makeStore(home)
  await store.ensureReady()
  assert.equal(await store.set('s1', '角色提示词'), true)
  assert.equal(await store.get('s1'), '角色提示词')

  const reopened = makeStore(home)
  await reopened.ensureReady()
  assert.equal(await reopened.get('s1'), '角色提示词')

  const status = await reopened.status('s1')
  assert.equal(status.hasSystemPrompt, true)
  assert.equal(status.systemPromptLength, '角色提示词'.length)
  assert.ok(status.updatedAt > 0)

  assert.equal(await reopened.set('s1', ''), true)
  assert.equal(await reopened.get('s1'), null)
  const cleared = await reopened.status('s1')
  assert.equal(cleared.hasSystemPrompt, false)
  assert.equal(cleared.systemPromptLength, 0)
})

test('store delete removes the entry', async t => {
  const home = await tempHome(t)
  const store = makeStore(home)
  await store.ensureReady()
  await store.set('s1', 'x')
  await store.delete('s1')
  assert.equal(await store.get('s1'), null)
})

test('store survives a corrupted file and keeps the original for inspection', async t => {
  const home = await tempHome(t)
  const dir = path.join(home, 'dsh-web-service')
  const file = path.join(dir, 'session-system-prompts.json')
  await mkdir(dir, { recursive: true })
  await writeFile(file, '{not json', 'utf8')
  const store = makeStore(home)
  await store.ensureReady()
  assert.equal(await store.get('s1'), null)
  const leftovers = (await readdir(dir)).filter(name => name.startsWith('session-system-prompts.json.corrupt-'))
  assert.equal(leftovers.length, 1, 'corrupted file must be preserved for inspection')
})

test('peek reads the cache synchronously for the section text provider', async t => {
  const home = await tempHome(t)
  const store = makeStore(home)
  await store.ensureReady()
  await store.set('s1', '同步读')
  assert.equal(store.peek('s1'), '同步读')
  assert.equal(store.peek('missing'), null)
})

// ==================== REST 路由 ====================

test('POST /sessions applies systemPrompt natively and reports applied state', async t => {
  const { store, request } = await fixture(t)
  const { status, body } = await request('POST', '/sessions', { sessionId: 's1', systemPrompt: '你是严谨的执行者。' })
  assert.equal(status, 201)
  assert.equal(body.ok, true)
  assert.equal(body.data.systemPromptApplied, true)
  assert.equal(body.data.systemPrompt.supported, true)
  assert.equal(body.data.systemPrompt.applied, true)
  assert.equal(body.data.systemPrompt.hasSystemPrompt, true)
  assert.equal(await store.get('s1'), '你是严谨的执行者。')
})

test('POST /sessions accepts the appendSystemPrompt alias', async t => {
  const { store, request } = await fixture(t)
  const { body } = await request('POST', '/sessions', { sessionId: 's1', appendSystemPrompt: '别名生效' })
  assert.equal(body.data.systemPromptApplied, true)
  assert.equal(await store.get('s1'), '别名生效')
})

test('POST /sessions rejects conflicting alias values and invalid input without creating a session', async t => {
  const { counters, request } = await fixture(t, { maxChars: 10 })
  const conflict = await request('POST', '/sessions', { sessionId: 's1', systemPrompt: 'A', appendSystemPrompt: 'B' })
  assert.equal(conflict.status, 400)
  assert.equal(conflict.body.code, 'SYSTEM_PROMPT_CONFLICT')
  const tooLong = await request('POST', '/sessions', { sessionId: 's1', systemPrompt: 'a'.repeat(11) })
  assert.equal(tooLong.status, 400)
  assert.equal(tooLong.body.code, 'SYSTEM_PROMPT_TOO_LONG')
  const notString = await request('POST', '/sessions', { sessionId: 's1', systemPrompt: 7 })
  assert.equal(notString.status, 400)
  assert.equal(notString.body.code, 'SYSTEM_PROMPT_INVALID')
  assert.equal(counters.created.length, 0)
})

test('POST /sessions without systemPrompt keeps the legacy response shape (backward compatible)', async t => {
  const { store, request } = await fixture(t)
  const { status, body } = await request('POST', '/sessions', { sessionId: 's1', title: '标题' })
  assert.equal(status, 201)
  assert.equal(body.data.sessionId, 's1')
  assert.equal(body.data.title, '标题')
  assert.equal(body.data.systemPromptApplied, false)
  assert.equal(body.data.systemPrompt.hasSystemPrompt, false)
  assert.equal(await store.get('s1'), null)
})

test('POST /sessions reports degraded applied=false when the host lacks the prompt registry', async t => {
  const { store, request } = await fixture(t, { hostSupported: false })
  store.markSupported(false)
  const { body } = await request('POST', '/sessions', { sessionId: 's1', systemPrompt: '期望状态' })
  assert.equal(body.data.systemPrompt.supported, false)
  assert.equal(body.data.systemPrompt.applied, false)
  assert.ok(body.data.systemPrompt.reason)
  // 期望状态仍落盘：节点升级后自动生效
  assert.equal(await store.get('s1'), '期望状态')
})

test('GET /sessions/:id exposes metadata without the full prompt text', async t => {
  const { store, request } = await fixture(t)
  await request('POST', '/sessions', { sessionId: 's1' })
  await store.set('s1', '秘密角色提示词-不应出现在详情里')
  const { status, body } = await request('GET', '/sessions/s1')
  assert.equal(status, 200)
  assert.equal(body.data.systemPrompt.hasSystemPrompt, true)
  assert.equal(body.data.systemPrompt.systemPromptLength, '秘密角色提示词-不应出现在详情里'.length)
  assert.equal(JSON.stringify(body).includes('秘密角色提示词'), false)
})

test('GET /sessions/:id/system-prompt reads back the full prompt', async t => {
  const { store, request } = await fixture(t)
  await store.set('s1', '全文读回')
  const { body } = await request('GET', '/sessions/s1/system-prompt')
  assert.equal(body.data.supported, true)
  assert.equal(body.data.systemPrompt, '全文读回')
  assert.equal(body.data.systemPromptLength, 4)
  const missing = await request('GET', '/sessions/absent/system-prompt')
  assert.equal(missing.body.data.systemPrompt, null)
  assert.equal(missing.body.data.hasSystemPrompt, false)
})

test('PUT /sessions/:id/system-prompt updates, clears, and validates', async t => {
  const { store, request } = await fixture(t)
  await request('POST', '/sessions', { sessionId: 's1' })

  const updated = await request('PUT', '/sessions/s1/system-prompt', { systemPrompt: '项目指令 v2\n' })
  assert.equal(updated.status, 200)
  assert.equal(updated.body.data.applied, true)
  assert.equal(updated.body.data.cleared, false)
  assert.equal(updated.body.data.systemPromptLength, '项目指令 v2'.length)
  assert.equal(await store.get('s1'), '项目指令 v2')

  const cleared = await request('PUT', '/sessions/s1/system-prompt', { systemPrompt: '' })
  assert.equal(cleared.status, 200)
  assert.equal(cleared.body.data.cleared, true)
  assert.equal(cleared.body.data.hasSystemPrompt, false)
  assert.equal(await store.get('s1'), null)

  const missing = await request('PUT', '/sessions/s1/system-prompt', {})
  assert.equal(missing.status, 400)
  assert.equal(missing.body.code, 'SYSTEM_PROMPT_REQUIRED')

  const notString = await request('PUT', '/sessions/s1/system-prompt', { systemPrompt: true })
  assert.equal(notString.status, 400)
  assert.equal(notString.body.code, 'SYSTEM_PROMPT_INVALID')
})

test('DELETE /sessions/:id purges the stored prompt', async t => {
  const { store, request } = await fixture(t)
  await store.set('s1', '残留')
  const { body } = await request('DELETE', '/sessions/s1')
  assert.equal(body.data.deleted, true)
  assert.equal(await store.get('s1'), null)
})

test('routes fail closed with 501 when the feature store is absent (legacy nodes)', async t => {
  const { request } = await fixture(t, { withStore: false })
  const get = await request('GET', '/sessions/s1/system-prompt')
  assert.equal(get.status, 501)
  assert.equal(get.body.code, 'NOT_SUPPORTED')
  const put = await request('PUT', '/sessions/s1/system-prompt', { systemPrompt: 'x' })
  assert.equal(put.status, 501)
})

// ==================== 真实宿主集成（检出缺失时跳过） ====================

/** 从 build.sh 建立的 cordis 符号链接反推 DSH 检出根目录（<checkout>/vendor/cordis → 上溯两级） */
function resolveHarnessCheckout() {
  try {
    const link = fileURLToPath(new URL('../node_modules/@deepseek-ai/cordis', import.meta.url))
    return path.resolve(realpathSync(link), '..', '..')
  } catch {
    return null
  }
}

async function loadRealSystemPrompt() {
  const checkout = resolveHarnessCheckout()
  const entry = checkout && path.join(checkout, 'packages/core/system-prompt/lib/index.js')
  if (!entry || !existsSync(entry)) return null
  return import(pathToFileURL(entry).href)
}

test('real harness registry injects the session prompt for its session only', async t => {
  const mod = await loadRealSystemPrompt()
  if (!mod) return t.skip('deepseek-harness checkout not available')
  const { Context } = await import(pathToFileURL(path.join(resolveHarnessCheckout(), 'vendor/cordis/lib/index.js')).href)

  const store = makeStore(await tempHome(t))
  await store.ensureReady()
  const ctx = new Context()
  await ctx.plugin(mod.SystemPrompt ?? mod.default, { personaPrefix: 'You are the deployment.' })
  const registration = registerSessionSystemPrompt(ctx, store)
  assert.equal(registration.supported, true)

  await store.set('s1', '执行者角色：{{不存在的变量}} 也要原样保留')
  const promptOf = async sessionId => {
    const assembly = await ctx.systemPrompt.assemble({ agent: { id: sessionId }, scope: { id: sessionId } })
    const section = assembly.sections.find(s => s.name === SESSION_SYSTEM_PROMPT_SECTION)
    return { section, rendered: mod.renderPrompt(assembly) }
  }

  const own = await promptOf('s1')
  assert.ok(own.section, 'section must be present for the owning session')
  assert.equal(own.section.text.includes('{{不存在的变量}}'), true)
  assert.equal(own.rendered.includes('{{不存在的变量}}'), true)

  const other = await promptOf('s2')
  // 真实语义：其它会话下 section 仍在装配清单里但 text 为空（renderPrompt 丢弃空段）
  assert.ok(!other.section || other.section.text === '')
  assert.equal(other.rendered.includes('执行者角色'), false)

  const diagnostics = await ctx.systemPrompt.assemble({})
  assert.equal(diagnostics.sections.some(s => s.name === SESSION_SYSTEM_PROMPT_SECTION && s.text), false)

  const names = (await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { id: 's1' } })).sections.map(s => s.name)
  assert.ok(names.indexOf(SESSION_SYSTEM_PROMPT_SECTION) > names.indexOf('deployment:persona-suffix'))
})

test('real harness registry reflects PUT updates and clears on the next assembly', async t => {
  const mod = await loadRealSystemPrompt()
  if (!mod) return t.skip('deepseek-harness checkout not available')
  const { Context } = await import(pathToFileURL(path.join(resolveHarnessCheckout(), 'vendor/cordis/lib/index.js')).href)

  const store = makeStore(await tempHome(t))
  await store.ensureReady()
  const ctx = new Context()
  await ctx.plugin(mod.SystemPrompt ?? mod.default, {})
  assert.equal(registerSessionSystemPrompt(ctx, store).supported, true)

  const assembled = async () => {
    const assembly = await ctx.systemPrompt.assemble({ agent: { id: 's1' }, scope: { id: 's1' } })
    return assembly.sections.find(s => s.name === SESSION_SYSTEM_PROMPT_SECTION)?.text ?? ''
  }

  assert.equal(await assembled(), '')
  await store.set('s1', 'v1')
  assert.equal(await assembled(), 'v1')
  // 等价 /compact 后：compaction 只替换同会话历史区间，section 每步按会话 id 重读最新值
  await store.set('s1', 'v2 after compact')
  assert.equal(await assembled(), 'v2 after compact')
  await store.set('s1', '')
  assert.equal(await assembled(), '')
})

test('registerSessionSystemPrompt degrades gracefully without the host registry', async t => {
  const store = makeStore(await tempHome(t))
  const registration = registerSessionSystemPrompt({ get: () => undefined }, store)
  assert.equal(registration.supported, false)
  assert.ok(registration.reason)
  assert.equal(store.isSupported, false)
})
