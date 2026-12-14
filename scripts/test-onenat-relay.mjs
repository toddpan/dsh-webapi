import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { ApiKeyStore } from '../lib/api-keys-store.js'
import { registerApiKeyRoutes } from '../lib/api-keys.js'
import { generateApiKeysHtml } from '../lib/api-keys-page.js'
import { HttpRouter } from '../lib/router.js'
import { OnenatRelay, registerOnenatRelayRoutes } from '../lib/onenat-relay.js'
import { OnenatTunnel, onenatReleaseAsset } from '../lib/onenat-tunnel.js'

function fakeSpawn() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    exitCode: null,
    killed: false,
    kill() {
      this.killed = true
      this.exitCode = 0
      queueMicrotask(() => this.emit('exit', 0, null))
      return true
    },
  })
  return child
}

async function preinstallFakeClient(onenatDir) {
  const { onenatReleaseAsset } = await import('../lib/onenat-tunnel.js')
  const asset = onenatReleaseAsset()
  const binary = path.join(onenatDir, asset)
  const payload = Buffer.from('#!/bin/sh\nexit 0\n')
  const sha = createHash('sha256').update(payload).digest('hex')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(onenatDir, { recursive: true, mode: 0o700 })
  await writeFile(binary, payload, { mode: 0o700 })
  await writeFile(path.join(onenatDir, 'installed.json'), JSON.stringify({ asset, releaseTag: 'r2026.12.13', sha256: sha }))
}

test('OnenatRelay device flow -> bootstrap -> restore -> unbind lifecycle', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'dsh-onenat-relay-'))
  try {
    const keys = new ApiKeyStore('', home)
    await keys.ensureReady()
    const onenatDir = path.join(keys.dir, 'onenat-relay', 'onenat')
    await preinstallFakeClient(onenatDir)

    let tokenState = 'pending'
    let revoked = false
    let bootstrapCalls = []
    let lastApiKey = ''
    const deviceToken = 'ond-' + 'a'.repeat(64)

    // Mock oneNat server
    const mockOnenat = createServer(async (req, res) => {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
      const json = (code, data) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)) }
      if (req.url === '/api/device/code' && req.method === 'POST') {
        assert.equal(body.app_type, 'dsh-web-service')
        return json(200, {
          device_code: 'devcode-123',
          user_code: 'K7MP-4N9X',
          verification_uri: `http://127.0.0.1:${mockPort}/device`,
          verification_uri_complete: `http://127.0.0.1:${mockPort}/device?code=K7MP-4N9X`,
          expires_in: 600,
          interval: 2,
        })
      }
      if (req.url === '/api/device/token' && req.method === 'POST') {
        assert.equal(body.device_code, 'devcode-123')
        if (tokenState === 'pending') return json(200, { status: 'authorization_pending', interval: 2 })
        return json(200, { status: 'approved', device_token: deviceToken, owner: 'alice', name: 'Alice Dev' })
      }
      if (req.url === '/api/client/bootstrap' && req.method === 'POST') {
        if (revoked || req.headers.authorization !== 'Bearer ' + deviceToken) return json(401, { error: 'unauthorized' })
        bootstrapCalls.push(body)
        lastApiKey = body.api_key
        return json(200, {
          tunnel_id: 'tun-1',
          mapping_id: 'map-1',
          client_id: body.client_id,
          name: body.name,
          protocol: 'tcp',
          remote_port: 31999,
          local_port: body.local_port,
          online: false,
          config: 'server_addr: "127.0.0.1:4443"\ntrust_host_root_certs: true\nauth_token: "ngk-1234567890abcdef1234567890abcdef"\ngate: off\ninspect_addr: disabled\ntunnels: {}\n',
        })
      }
      if (req.url?.startsWith('/api/client/status') && req.method === 'GET') {
        if (revoked || req.headers.authorization !== 'Bearer ' + deviceToken) return json(401, { error: 'unauthorized' })
        return json(200, { online: true, public_url: 'tcp://127.0.0.1:31999' })
      }
      if (req.url === '/api/client/revoke' && req.method === 'POST') {
        revoked = true
        return json(200, { ok: true })
      }
      json(404, { error: 'not found' })
    })
    await new Promise(resolve => mockOnenat.listen(0, '127.0.0.1', resolve))
    const mockPort = mockOnenat.address().port

    try {
      let localPort = 31811
      const tunnel = new OnenatTunnel({ dir: onenatDir, onLocalPort: () => localPort, spawnClient: fakeSpawn })
      const relay = new OnenatRelay({}, keys, {
        getLocalPort: () => localPort,
        getMainPort: () => 0,
        startService: async () => ({ ok: true, message: 'started' }),
      }, { tunnel })

      // 1. Start device auth
      const pending = await relay.startDeviceAuth({ serverUrl: `http://127.0.0.1:${mockPort}`, name: 'My Mac' })
      assert.equal(pending.userCode, 'K7MP-4N9X')
      assert.ok(pending.verificationUriComplete.includes('/device?code=K7MP-4N9X'))

      // 2. Approve on mock server and wait for poller to complete bootstrap & go online
      tokenState = 'approved'
      const deadline = Date.now() + 8000
      let st = await relay.status()
      while (Date.now() < deadline && (!st.bound || st.tunnel.phase !== 'online')) {
        await new Promise(r => setTimeout(r, 150))
        st = await relay.status()
      }
      assert.equal(st.bound, true)
      assert.equal(st.owner, 'alice')
      assert.equal(st.deviceName, 'Alice Dev')
      assert.equal(st.tunnel.phase, 'online')
      assert.equal(st.tunnel.publicUrl, 'tcp://127.0.0.1:31999')
      assert.equal(bootstrapCalls.length, 1)
      assert.equal(bootstrapCalls[0].app_type, 'dsh-web-service')
      assert.equal(keys.getAuthEnabled(), true)
      assert.equal(keys.verifyDataToken(lastApiKey).ok, true)

      // Relay record must seal the device token (never plaintext when keyStore is ready)
      const rawFile = await readFile(path.join(keys.dir, 'onenat-relay', 'relay.json'), 'utf8')
      assert.equal(rawFile.includes(deviceToken), false, 'device token must be sealed on disk')

      // 3. Stop & restore on fresh instance
      await relay.close()
      localPort = 31822
      const tunnel2 = new OnenatTunnel({ dir: onenatDir, onLocalPort: () => localPort, spawnClient: fakeSpawn })
      const relay2 = new OnenatRelay({}, keys, {
        getLocalPort: () => localPort,
        getMainPort: () => 0,
        startService: async () => ({ ok: true, message: 'started' }),
      }, { tunnel: tunnel2 })
      await relay2.restore()
      const st2 = await relay2.status()
      assert.equal(st2.bound, true)
      assert.equal(st2.tunnel.phase, 'online')
      assert.equal(bootstrapCalls.length, 2)
      assert.equal(bootstrapCalls[1].local_port, 31822)

      // 4. Unbind revokes remote token, revokes managed DSH API key, and clears local record
      const afterUnbind = await relay2.unbind()
      assert.equal(revoked, true)
      assert.equal(afterUnbind.bound, false)
      assert.equal(afterUnbind.tunnel.running, false)
      assert.equal(keys.verifyDataToken(lastApiKey).ok, false, 'managed DSH key must be revoked on unbind')
      await relay2.close()
    } finally {
      mockOnenat.close()
    }
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('Refactored settings UI separates Basic Service from oneNat Relay with zero WorkBuddy coupling', () => {
  const html = generateApiKeysHtml({ prefix: '/api/v1' })
  assert.ok(html.includes('id="mainTab-basic"'), 'must render Basic Service tab')
  assert.ok(html.includes('id="mainTab-relay"'), 'must render oneNat Relay tab')
  assert.ok(html.includes('id="relayBridge"'), 'Basic Service tab must introduce oneNat Relay')
  assert.ok(html.includes('id="svcPublicRow"'), 'Basic Service tab must display public Relay API URL row')
  assert.ok(html.includes('id="svcPublicUrl"'), 'Basic Service tab must display public Relay API URL value')
  assert.ok(html.includes('formatRelayApiUrl'), 'must format public API URL with prefix')
  assert.ok(html.includes('https://github.com/toddpan/onenat'), 'must guide users to the oneNat project')
  assert.ok(html.includes('https://natpass.yikaihui.com'), 'must prefill default oneNat server URL')
  assert.ok(html.includes('id="relayUserCode"'), 'must render device code UI')
  assert.ok(html.includes('id="relayVerifyLink"'), 'must render oneNat verification link')
  assert.equal(html.includes('清除本机管理令牌'), false, 'must remove legacy local admin token clear button')
  assert.equal(html.includes('clearNodeTicket'), false, 'must not call removed clearNodeTicket')
  assert.equal(html.includes('loadNodeConnection'), false, 'must not call removed loadNodeConnection')
  assert.equal(/workbuddy/i.test(html), false, 'settings UI must not reference WorkBuddy')
  // Verify inline script parses cleanly with zero syntax errors
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1])
  assert.ok(scripts.length >= 2, 'must contain inline scripts')
  for (const code of scripts) {
    new Function(code)
  }
})

test('Local GUI session token auto-authorizes /api-keys on mainPort loopback and rejects proxied requests', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'dsh-local-gui-'))
  try {
    const keys = new ApiKeyStore('', home)
    await keys.ensureReady()
    const router = new HttpRouter({ pathPrefix: '/api/v1' })
    let mainPort = 0
    const relay = new OnenatRelay({}, keys, {
      getLocalPort: () => 31800,
      getMainPort: () => mainPort,
      startService: async () => ({ ok: true, message: 'ok' }),
    })
    registerOnenatRelayRoutes(router, { pathPrefix: '/api/v1' }, keys, relay)
    registerApiKeyRoutes(router, { pathPrefix: '/api/v1' }, keys, {
      getMainPort: () => mainPort,
      isLocalGuiAuthorized: (req) => relay.localSetupAuthorized(req),
    })
    const server = createServer((req, res) => { void router.dispatch(req, res, '/api/v1') })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    mainPort = server.address().port
    try {
      // 1. Proxied request cannot obtain local-token
      const proxied = await fetch(`http://127.0.0.1:${mainPort}/api/v1/onenat-relay/local-token`, {
        headers: { 'x-forwarded-for': '203.0.113.10' },
      })
      assert.equal(proxied.status, 403)

      // 2. Direct loopback mainPort obtains ephemeral local session token
      const tokRes = await fetch(`http://127.0.0.1:${mainPort}/api/v1/onenat-relay/local-token`)
      assert.equal(tokRes.status, 200)
      const tokJson = await tokRes.json()
      assert.ok(tokJson.ok && tokJson.data.token)

      // 3. Ephemeral token authorizes /api-keys without manual admin-token
      const listRes = await fetch(`http://127.0.0.1:${mainPort}/api/v1/api-keys`, {
        headers: { 'x-relay-setup-token': tokJson.data.token },
      })
      assert.equal(listRes.status, 200)
      const listJson = await listRes.json()
      assert.equal(listJson.ok, true)

      // 4. Proxied request with the same token is still rejected
      const proxiedApi = await fetch(`http://127.0.0.1:${mainPort}/api/v1/api-keys`, {
        headers: { 'x-relay-setup-token': tokJson.data.token, 'x-forwarded-for': '203.0.113.10' },
      })
      assert.equal(proxiedApi.status, 401)
    } finally {
      server.close()
      await relay.close()
    }
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('HTTP routes enforce admin/local-token auth for /onenat-relay/*', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'dsh-relay-http-'))
  try {
    const keys = new ApiKeyStore('', home)
    await keys.ensureReady()
    const router = new HttpRouter({ pathPrefix: '/api/v1' })
    const relay = new OnenatRelay({}, keys, {
      getLocalPort: () => 31800,
      getMainPort: () => 0,
      startService: async () => ({ ok: true, message: 'ok' }),
    })
    registerOnenatRelayRoutes(router, { pathPrefix: '/api/v1' }, keys, relay)
    const server = createServer((req, res) => { void router.dispatch(req, res, '/api/v1') })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = server.address().port
    try {
      const unauth = await fetch(`http://127.0.0.1:${port}/api/v1/onenat-relay`)
      assert.equal(unauth.status, 401)
      const token = (await readFile(keys.adminTokenPath, 'utf8')).trim()
      const ok = await fetch(`http://127.0.0.1:${port}/api/v1/onenat-relay`, {
        headers: { authorization: 'Bearer ' + token },
      })
      assert.equal(ok.status, 200)
      const data = await ok.json()
      assert.equal(data.ok, true)
      assert.equal(data.data.bound, false)
      assert.equal(data.data.defaultServerUrl, 'https://natpass.yikaihui.com')
    } finally {
      server.close()
      await relay.close()
    }
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('OnenatRelay adopts legacy node-connection clientId and cached binary on first load', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'dsh-onenat-adopt-'))
  try {
    const keys = new ApiKeyStore('', home)
    await keys.ensureReady()
    const legacyDir = path.join(keys.dir, 'node-connection', 'onenat')
    await mkdir(legacyDir, { recursive: true })
    const legacyClientId = '7538ca84e1ef9eee527a0fc18340b6e11947'
    await writeFile(path.join(legacyDir, 'private.json'), JSON.stringify({ clientId: legacyClientId }), 'utf8')
    const asset = onenatReleaseAsset()
    const binData = Buffer.from('#!/bin/sh\nexit 0\n')
    await writeFile(path.join(legacyDir, asset), binData, { mode: 0o700 })
    await writeFile(path.join(legacyDir, 'installed.json'), JSON.stringify({
      asset,
      releaseTag: 'r2026.11.16',
      sha256: createHash('sha256').update(binData).digest('hex'),
    }), 'utf8')

    const relay = new OnenatRelay({ dshHome: home, pathPrefix: '/api/v1' }, keys, {
      getLocalPort: () => 31800,
      getMainPort: () => 3080,
      startService: async () => ({ ok: true, message: 'ok' }),
    })
    const st = await relay.status()
    assert.equal(st.tunnel.clientId, legacyClientId)
    assert.equal(st.tunnel.installed, true)
    assert.equal(st.tunnel.releaseTag, 'r2026.11.16')
    await relay.close()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
