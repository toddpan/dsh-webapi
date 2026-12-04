#!/usr/bin/env node
/**
 * dsh-web-service - ask_user_question 答复桥回归测试
 *
 * 复现并回归以下问题：
 *   桥接监听器以 { global: true, prepend: true } 注册在 user-questions/request
 *   waterfall 最前；对「无法用 ALS 归属」的请求还会用 request.agent 反查
 *   sessionController.list() —— 这会把 **GUI/浏览器会话** 的提问也据为己有，
 *   且不调用 next()，导致宿主转发给浏览器的监听器永远轮不到：
 *   ask_user_question UI 不显示，工具永久挂起，直到用户点停止。
 *
 * 场景：
 *   A. GUI 会话提问（无 ALS，agent 属于已列出会话）→ 必须透传给浏览器转发器
 *   B. REST 会话提问（ALS 归属）→ 桥接接管，REST 答复端点 resolve
 *   C. 无 agent 且无 ALS 的请求 → 透传
 *   D. GUI 会话提问（scoped 派发 + 携带 agent，官方 ask() 真实形状）→ 透传，且不污染其他会话的挂起批次
 *   E. REST 会话提问（scoped 派发 + 携带 agent + ALS，官方 ask() 真实形状）→ 桥接抢占接管
 *
 * 用法：node scripts/test-user-questions-bridge.mjs
 */
import { Context } from '@deepseek-ai/cordis'
import { registerUserQuestionBridge, askSessionStorage } from '../lib/user-questions.js'

const GUI_SESSION = 'gui-session-1'
const REST_SESSION = 'rest-session-2'

function makeRouterStub() {
  const routes = { get: new Map(), post: new Map() }
  return {
    routes,
    get(path, handler) { routes.get.set(path, handler) },
    post(path, handler) { routes.post.set(path, handler) },
  }
}

function makeRes() {
  return {
    headersSent: false,
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(k, v) { this.headers[k] = v },
    end(data) { this.ended = true; if (data !== undefined) this.body += String(data) },
  }
}

async function setup() {
  const ctx = new Context()
  const fakeAgent = { id: GUI_SESSION }
  ctx.provide('userQuestions', { ctx }) // 桥接把监听器注册到该服务的 ctx（= 根 ctx）
  ctx.provide('agents', {
    get: (id) => (id === GUI_SESSION ? fakeAgent : undefined),
    roots: () => [fakeAgent],
  })
  ctx.provide('sessionController', {
    list: async () => ({ items: [{ sessionId: GUI_SESSION }] }),
  })
  const router = makeRouterStub()
  // 模拟宿主 connection 层的浏览器转发器：先注册（顺序在后），命中即返回 BROWSER 答复
  const relayCalls = []
  ctx.on('user-questions/request', async function (request, next) {
    relayCalls.push(request)
    return { answers: request.questions.map((q) => ({ id: q.id, selected: ['BROWSER'] })) }
  })
  registerUserQuestionBridge(ctx, router)
  return { ctx, router, relayCalls, fakeAgent }
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

let failures = 0
function check(name, cond, detail = '') {
  console.log(` ${cond ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`)
  if (!cond) failures++
}

// ---- 场景 A：GUI 会话提问（无 ALS，agent 可反查到已列出会话）----
{
  const { ctx, router, relayCalls, fakeAgent } = await setup()
  const request = {
    questions: [{ id: 'q1', question: '继续吗?', options: [{ label: '是' }, { label: '否' }] }],
    agent: fakeAgent,
  }
  const outcome = await Promise.race([
    ctx.waterfall('user-questions/request', request, async () => {
      throw new Error('NO_PROVIDER')
    }).then((v) => 'resolved:' + JSON.stringify(v), (e) => 'rejected:' + e.message),
    delay(400).then(() => 'PENDING'),
  ])
  check('A1 GUI 提问被转发给浏览器转发器', relayCalls.length === 1, `relayCalls=${relayCalls.length}`)
  check('A2 waterfall 及时返回（不挂起）', outcome !== 'PENDING', `outcome=${outcome}`)
  check('A3 答复来自浏览器而非桥接', typeof outcome === 'string' && outcome.includes('BROWSER'), outcome)
  const res = makeRes()
  await router.routes.get.get('/sessions/:id/questions')({}, res, { id: GUI_SESSION })
  check('A4 桥接未为 GUI 会话登记挂起批次', res.body.includes('"count":0'), res.body)
}

// ---- 场景 B：REST 会话提问（ALS 归属 → 桥接接管 + REST 答复）----
{
  const { ctx, router } = await setup()
  const request = {
    questions: [{ id: 'q2', question: '选一个?', options: [{ label: 'X' }, { label: 'Y' }] }],
  }
  const dispatchPromise = askSessionStorage.run({ sessionId: REST_SESSION }, () =>
    ctx.waterfall('user-questions/request', request, async () => { throw new Error('NO_PROVIDER') }))
  await delay(50)
  const listRes = makeRes()
  await router.routes.get.get('/sessions/:id/questions')({}, listRes, { id: REST_SESSION })
  check('B1 桥接为 REST 会话登记挂起批次', listRes.body.includes('"count":1'), listRes.body)
  const answerRes = makeRes()
  await router.routes.post.get('/sessions/:id/answers')({}, answerRes, { id: REST_SESSION }, {}, {
    answers: [{ id: 'q2', selected: ['Y'] }],
  })
  check('B2 REST 答复端点受理', answerRes.statusCode === 200, `status=${answerRes.statusCode} body=${answerRes.body}`)
  const outcome = await Promise.race([
    dispatchPromise.then((v) => 'resolved:' + JSON.stringify(v), (e) => 'rejected:' + e.message),
    delay(400).then(() => 'PENDING'),
  ])
  check('B3 waterfall 以 REST 答复 resolve', typeof outcome === 'string' && outcome.includes('"Y"'), outcome)
  const afterRes = makeRes()
  await router.routes.get.get('/sessions/:id/questions')({}, afterRes, { id: REST_SESSION })
  check('B4 答复后批次清理', afterRes.body.includes('"count":0'), afterRes.body)
}

// ---- 场景 C：无 agent 且无 ALS → 透传 ----
{
  const { ctx, relayCalls } = await setup()
  const outcome = await Promise.race([
    ctx.waterfall('user-questions/request', { questions: [{ id: 'q3', question: 'x?' }] }, async () => {
      throw new Error('NO_PROVIDER')
    }).then((v) => 'resolved:' + JSON.stringify(v), (e) => 'rejected:' + e.message),
    delay(400).then(() => 'PENDING'),
  ])
  check('C1 无归属请求透传给转发器', relayCalls.length === 1, `relayCalls=${relayCalls.length}`)
  check('C2 waterfall 及时返回', outcome !== 'PENDING', outcome)
}

// 真实派发形状：官方 @deepseek-ai/dsh-user-questions 在 agent 存在时用
// ctx.waterfall(scopeTarget(agent, agent), 'user-questions/request', { ...request, agent }, noAnswerer)
// —— scopeTarget 是带 cordis.filter 符号的 carrier（dsh-scope lib/index.js scopeTarget），
// dispatch() 用 hook.global || !filter || filter.call(...) 决定准入（cordis lib/index.js EventsService.dispatch）。
// 这里按同构方式构造 carrier，覆盖「scoped + 携带 agent」的真实路径（场景 A/B 用的是无 carrier 的裸派发）。
const kFilter = Context.filter ?? Symbol.for('cordis.filter')
const scopedCarrier = (agent) => ({
  [kFilter]: (hookCtx) => {
    // 与 scopeTarget 同语义：无 scope 标签的 hook ctx 一律准入（本测试的桥/转发器都注册在根 ctx）
    return true
  },
})

// ---- 场景 D：GUI 会话提问（scoped 派发 + 携带 agent），且另一 REST 会话挂有批次 → 必须透传且不污染 ----
{
  const { ctx, router, relayCalls, fakeAgent } = await setup()
  // 先让桥为 REST 会话登记一个挂起批次（ALS 包裹的派发）
  const restDispatch = askSessionStorage.run({ sessionId: REST_SESSION }, () =>
    ctx.waterfall('user-questions/request', { questions: [{ id: 'qr', question: 'REST?' }] }, async () => {
      throw new Error('NO_PROVIDER')
    }))
  await delay(50)
  const before = makeRes()
  await router.routes.get.get('/sessions/:id/questions')({}, before, { id: REST_SESSION })
  check('D0 前置：REST 会话已有挂起批次', before.body.includes('"count":1'), before.body)

  // GUI 会话的真实派发形状：scoped carrier + agent
  const outcome = await Promise.race([
    ctx.waterfall(scopedCarrier(fakeAgent), 'user-questions/request', {
      questions: [{ id: 'qd', question: '继续吗?' }],
      agent: fakeAgent,
    }, async () => { throw new Error('NO_PROVIDER') })
      .then((v) => 'resolved:' + JSON.stringify(v), (e) => 'rejected:' + e.message),
    delay(400).then(() => 'PENDING'),
  ])
  check('D1 GUI 提问（scoped+agent）被转发给浏览器转发器', relayCalls.length === 1, `relayCalls=${relayCalls.length}`)
  check('D2 答复来自浏览器而非桥接', typeof outcome === 'string' && outcome.includes('BROWSER'), outcome)
  const guiRes = makeRes()
  await router.routes.get.get('/sessions/:id/questions')({}, guiRes, { id: GUI_SESSION })
  check('D3 GUI 会话未被登记挂起批次', guiRes.body.includes('"count":0'), guiRes.body)
  const restRes = makeRes()
  await router.routes.get.get('/sessions/:id/questions')({}, restRes, { id: REST_SESSION })
  check('D4 REST 会话挂起批次不受 GUI 提问影响', restRes.body.includes('"count":1'), restRes.body)
  // 清理：答复释放 REST 批次，避免悬挂 promise
  await router.routes.post.get('/sessions/:id/answers')({}, makeRes(), { id: REST_SESSION }, {}, {
    answers: [{ id: 'qr', selected: ['ok'] }],
  })
  await restDispatch.catch(() => {})
}

// ---- 场景 E：REST 会话提问（scoped 派发 + 携带 agent + ALS）→ 桥接抢占接管，转发器轮不到 ----
{
  const { ctx, router, relayCalls, fakeAgent } = await setup()
  const dispatchPromise = askSessionStorage.run({ sessionId: REST_SESSION }, () =>
    ctx.waterfall(scopedCarrier(fakeAgent), 'user-questions/request', {
      questions: [{ id: 'qe', question: '选一个?' }],
      agent: fakeAgent,
    }, async () => { throw new Error('NO_PROVIDER') }))
  await delay(50)
  check('E1 桥接抢占：浏览器转发器未被咨询', relayCalls.length === 0, `relayCalls=${relayCalls.length}`)
  const listRes = makeRes()
  await router.routes.get.get('/sessions/:id/questions')({}, listRes, { id: REST_SESSION })
  check('E2 桥接登记挂起批次（含 source 诊断字段）',
    listRes.body.includes('"count":1') && listRes.body.includes('"source":"rest-bridge"'), listRes.body)
  const answerRes = makeRes()
  await router.routes.post.get('/sessions/:id/answers')({}, answerRes, { id: REST_SESSION }, {}, {
    answers: [{ id: 'qe', selected: ['Y'] }],
  })
  check('E3 REST 答复端点受理 scoped 批次', answerRes.statusCode === 200, `status=${answerRes.statusCode} body=${answerRes.body}`)
  const outcome = await Promise.race([
    dispatchPromise.then((v) => 'resolved:' + JSON.stringify(v), (e) => 'rejected:' + e.message),
    delay(400).then(() => 'PENDING'),
  ])
  check('E4 waterfall 以 REST 答复 resolve', typeof outcome === 'string' && outcome.includes('"Y"'), outcome)
}

console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项失败`)
process.exit(failures === 0 ? 0 : 1)
