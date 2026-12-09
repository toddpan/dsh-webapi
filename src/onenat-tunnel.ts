import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import type { ReadableStreamReadResult } from 'node:stream/web'
// @ts-ignore vendored Android loader-env helper is native ESM
import { androidExternalEnv, androidSpawnWrapper } from '../vendor/security-node/android-env.mjs'

const RELEASE_REPO = 'toddpan/onenat'
/** GitHub 直连被墙/限速时的加速镜像；仅替换下载主机，SHA256 校验兜底保证内容与官方一致。 */
const RELEASE_SOURCE_WRAPS: ((path: string) => string)[] = [
  path => path,
  path => 'https://ghfast.top/' + path,
  path => 'https://gh-proxy.com/' + path,
]
/** 首源（直连 GitHub）的单次尝试预算：直连被限速时尽快换源，已下载字节经断点续传跨源累积。 */
const DIRECT_ATTEMPT_BUDGET_MS = 45_000
/** 连接/响应头阶段限时；头到达后解除，正文交给停滞守卫，避免慢链路被总超时腰斩。 */
const CONNECT_TIMEOUT_MS = 20_000
/** 正文 30 秒无字节视为停滞，换下一个源/尝试。 */
const STALL_TIMEOUT_MS = 30_000
const MAX_ASSET_BYTES = 100 * 1024 * 1024
export type OnenatProtocol = 'https' | 'tcp'
export interface OnenatTunnelSettings {
  serverUrl: string
  username: string
  password: string
  name: string
  subdomain?: string
  remotePort?: number
  protocol?: OnenatProtocol
  autoStart?: boolean
}
export interface OnenatManagedInput {
  config: string
  clientId: string
  mappingId: string
  tunnelId: string
  serverUrl?: string
  name?: string
  protocol?: OnenatProtocol
  subdomain?: string
  remotePort?: number
  autoStart?: boolean
}
export interface OnenatInstallProgress {
  phase: 'resolving' | 'checksums' | 'downloading' | 'verifying' | 'installing' | 'done'
  message: string
  startedAt: number
  bytesDone?: number
  bytesTotal?: number
  percent?: number
  attempt?: number
}
export interface OnenatRemoteState { online?: boolean; public_url?: string; error?: string }
export interface OnenatTunnelState {
  configured: boolean
  /** true when the WorkBuddy account flow supplies a managed, credential-scoped tunnel. */
  managed: boolean
  installed: boolean
  running: boolean
  phase: 'stopped' | 'installing' | 'connecting' | 'online' | 'error'
  clientId: string
  serverUrl: string
  name: string
  protocol: OnenatProtocol
  subdomain: string
  remotePort: number
  localPort: number
  tunnelId?: string
  mappingId?: string
  publicUrl?: string
  origin?: string
  error?: string
  releaseTag?: string
  startedAt?: number
  restarts: number
  binaryPath?: string
  installProgress?: OnenatInstallProgress
  settings: Omit<OnenatTunnelSettings, 'password'> & { passwordSet: boolean }
}
interface PrivateState {
  clientId: string
  settings?: OnenatTunnelSettings
  managed?: Omit<OnenatManagedInput, 'config'>
}
export interface OnenatTunnelOptions {
  dir: string
  onLocalPort: () => number
  log?: (message: string) => void
  /** Dependency injection for isolated HTTP/process tests. */
  fetch?: typeof globalThis.fetch
  spawnClient?: (binary: string, args: string[]) => ChildProcess
  platform?: string
  arch?: string
}

/** Asset names match ONENAT's Makefile release-clients and GitHub Releases. */
export function onenatReleaseAsset(platform = process.platform as string, arch = process.arch as string): string {
  const os = ({ darwin: 'darwin', linux: 'linux', win32: 'windows', android: 'android' } as Record<string, string>)[platform]
  const cpu = ({ x64: 'amd64', arm64: 'arm64', arm: 'arm' } as Record<string, string>)[arch]
  if (!os || !cpu || (cpu === 'arm' && os !== 'linux')) throw new Error('ONENAT 不支持当前平台：' + platform + '/' + arch)
  return 'onenat-client_' + os + '_' + cpu + (os === 'windows' ? '.exe' : '')
}

/** 比较 v1.2.3 / r2026.11.16 形态的 release tag；解析失败的一方视为更旧（宁可漏报升级也不误报），预发布排在正式版之前。 */
export function compareVersionTags(a: string, b: string): number {
  const parse = (tag: string): { parts: number[]; pre?: string } | null => {
    const match = /^v?r?(\d+(?:\.\d+)*)(?:[-+](.*))?$/i.exec(String(tag).trim())
    return match ? { parts: match[1].split('.').map(Number), pre: match[2] || undefined } : null
  }
  const left = parse(a)
  const right = parse(b)
  if (!left && !right) return 0
  if (!left) return -1
  if (!right) return 1
  const width = Math.max(left.parts.length, right.parts.length)
  for (let i = 0; i < width; i++) {
    const x = left.parts[i] ?? 0
    const y = right.parts[i] ?? 0
    if (x !== y) return x > y ? 1 : -1
  }
  if (!!left.pre !== !!right.pre) return left.pre ? -1 : 1
  return 0
}

/** GitHub API 优先，限流/直连失败时退回 releases/latest 的 HTML 重定向（含加速镜像源）。 */
async function latestReleaseTag(fetcher: typeof globalThis.fetch): Promise<string> {
  try {
    const response = await fetcher('https://api.github.com/repos/' + RELEASE_REPO + '/releases/latest', { signal: AbortSignal.timeout(20_000), headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'dsh-web-service-onenat' } })
    if (response.ok) return String((await response.json() as { tag_name?: string }).tag_name ?? '')
  } catch { /* GitHub's HTML redirect remains usable when the API is rate limited. */ }
  let last: unknown
  for (const wrap of RELEASE_SOURCE_WRAPS) {
    try {
      const response = await fetchWithConnectTimeout(fetcher, wrap('https://github.com/' + RELEASE_REPO + '/releases/latest'), {})
      if (!response.ok) throw new Error('HTTP ' + response.status)
      // 镜像源的最终 URL 可能是 github.com 原形，也可能带镜像前缀，宽松匹配 tag 段即可。
      const match = /github\.com\/toddpan\/onenat\/releases\/tag\/([^/?#]+)/.exec(response.url)
      await response.body?.cancel()
      if (match) return decodeURIComponent(match[1])
      throw new Error('ONENAT GitHub latest 未返回有效的 release tag')
    } catch (error) { last = error }
  }
  throw last instanceof Error ? last : new Error('无法查询 ONENAT GitHub Release')
}
function checksumFor(text: string, asset: string): string {
  for (const line of text.split(/\r?\n/)) {
    const m = /^([a-fA-F0-9]{64})\s+[*]?(.+)$/.exec(line.trim())
    if (m && m[2].replace(/^\.\//, '') === asset) return m[1].toLowerCase()
  }
  throw new Error('ONENAT checksums.txt 未包含 ' + asset)
}
async function privateWrite(file: string, content: string | Buffer, mode = 0o600): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = file + '.' + randomBytes(6).toString('hex') + '.tmp'
  try {
    await fs.writeFile(temporary, content, { mode, flag: 'wx' })
    await fs.rename(temporary, file)
    await fs.chmod(file, mode)
  } finally { await fs.unlink(temporary).catch(() => {}) }
}

/** 连接/响应头阶段限时；头到达后解除中止信号，正文由停滞守卫接管。 */
function fetchWithConnectTimeout(fetcher: typeof globalThis.fetch, url: string, init: { headers?: Record<string, string> }): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), CONNECT_TIMEOUT_MS)
  return fetcher(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer))
}

/** 单次读：30 秒无字节视为停滞并取消流。 */
async function readChunk(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<ReadableStreamReadResult<Uint8Array>> {
  let stallTimer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        stallTimer = setTimeout(() => { reject(new Error('下载停滞超过 ' + Math.round(STALL_TIMEOUT_MS / 1000) + ' 秒')); void reader.cancel().catch(() => {}) }, STALL_TIMEOUT_MS)
      }),
    ])
  } finally { clearTimeout(stallTimer) }
}

/** 多源断点续传下载：字节跨尝试累积，206 续传、源不支持 Range 时回退全量，SHA256 由调用方校验。 */
async function downloadBytes(fetcher: typeof globalThis.fetch, sources: string[], maxBytes: number, onProgress?: (done: number, total: number | undefined, attempt: number) => void): Promise<Buffer> {
  const maxAttempts = sources.length * 2
  let chunks: Buffer[] = []
  let received = 0
  let total: number | undefined
  let last: unknown
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const sourceIndex = (attempt - 1) % sources.length
    // 直连预算按整次尝试计时：涓流限速（每秒都有字节、永不触发停滞守卫）也能在预算内换源。
    const deadlineAt = new URL(sources[sourceIndex]).hostname === 'github.com' ? Date.now() + DIRECT_ATTEMPT_BUDGET_MS : undefined
    try {
      onProgress?.(received, total, attempt)
      const resumed = received > 0
      const response = await fetchWithConnectTimeout(fetcher, sources[sourceIndex], resumed ? { headers: { Range: 'bytes=' + received + '-' } } : {})
      if (!response.ok) throw new Error('下载 ONENAT 失败：HTTP ' + response.status)
      if (response.status !== 206 && resumed) { chunks = []; received = 0 }
      if (response.status === 206) {
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '')
        if (!range || Number(range[1]) !== received || Number(range[2]) < received || Number(range[2]) >= Number(range[3])) {
          await response.body?.cancel()
          throw new Error('ONENAT 断点续传响应范围无效')
        }
        total = Number(range[3])
      } else {
        const declared = Number(response.headers.get('content-length') || 0)
        total = declared > 0 ? declared : undefined
      }
      if ((total ?? 0) > maxBytes) throw new Error('ONENAT 下载文件超过大小限制')
      const reader = response.body?.getReader()
      if (!reader) throw new Error('ONENAT 下载响应为空')
      let clearBudget: (() => void) | undefined
      const budget = deadlineAt ? new Promise<never>((_, reject) => {
        const timer = setTimeout(() => { reject(new Error('直连下载过慢，换源重试')); void reader.cancel().catch(() => {}) }, Math.max(1_000, deadlineAt - Date.now()))
        clearBudget = () => clearTimeout(timer)
      }) : undefined
      try {
        for (;;) {
          const { value, done } = await Promise.race([readChunk(reader), ...(budget ? [budget] : [])])
          if (done) break
          chunks.push(Buffer.from(value))
          received += value.byteLength
          if (received > maxBytes) { await reader.cancel().catch(() => {}); throw new Error('ONENAT 下载文件超过大小限制') }
          onProgress?.(received, total, attempt)
        }
      } finally { clearBudget?.(); void reader.cancel().catch(() => {}) }
      if (total !== undefined && received !== total) throw new Error('ONENAT 下载响应提前结束，继续断点续传')
      return Buffer.concat(chunks)
    } catch (error) {
      last = error
      if (attempt < maxAttempts) await new Promise(resolve => setTimeout(resolve, Math.min(8_000, 1_000 * 2 ** (attempt - 1))))
    }
  }
  throw new Error('ONENAT 下载失败（已尝试直连与镜像源共 ' + maxAttempts + ' 次）： ' + errorText(last))
}
export async function installOnenatClient(options: Pick<OnenatTunnelOptions, 'dir' | 'fetch' | 'platform' | 'arch'> & { refresh?: boolean; onProgress?: (progress: OnenatInstallProgress) => void }): Promise<{ binary: string; releaseTag: string }> {
  const startedAt = Date.now()
  const report = (phase: OnenatInstallProgress['phase'], message: string, extra: Partial<OnenatInstallProgress> = {}) => options.onProgress?.({ phase, message, startedAt, ...extra })
  report('resolving', '正在检查本地客户端与发行版')
  const fetcher = options.fetch ?? globalThis.fetch
  const asset = onenatReleaseAsset(options.platform, options.arch)
  const binary = path.join(options.dir, asset)
  const manifestFile = path.join(options.dir, 'installed.json')
  if (!options.refresh) {
    try {
      const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8')) as { asset: string; sha256: string; releaseTag: string }
      const bytes = await fs.readFile(binary)
      if (manifest.asset === asset && /^[a-f0-9]{64}$/.test(manifest.sha256) && createHash('sha256').update(bytes).digest('hex') === manifest.sha256) {
        await fs.chmod(binary, 0o700)
        report('done', '已验证本地客户端，无需下载')
        return { binary, releaseTag: manifest.releaseTag }
      }
    } catch { /* Install only after verified cache lookup failed. */ }
  }
  const releaseTag = await latestReleaseTag(fetcher)
  if (!/^[a-zA-Z0-9._-]+$/.test(releaseTag)) throw new Error('ONENAT GitHub release tag 无效')
  const base = 'https://github.com/' + RELEASE_REPO + '/releases/download/' + encodeURIComponent(releaseTag) + '/'
  report('checksums', '正在获取 SHA256 校验清单')
  const sums = await downloadBytes(fetcher, RELEASE_SOURCE_WRAPS.map(wrap => wrap(base + 'checksums.txt')), 2 * 1024 * 1024)
  const expected = checksumFor(sums.toString('utf8'), asset)
  // 直连可能返回被中间链路损坏的「完整」数据：单源下载成功但校验失败时按源重拉，直到校验通过或源耗尽。
  let bytes: Buffer | undefined
  let lastError: unknown
  for (let sourceOffset = 0; sourceOffset < RELEASE_SOURCE_WRAPS.length; sourceOffset++) {
    try {
      const candidate = await downloadBytes(fetcher, RELEASE_SOURCE_WRAPS.slice(sourceOffset).map(wrap => wrap(base + asset)), MAX_ASSET_BYTES, (bytesDone, bytesTotal, attempt) => {
        report('downloading', attempt > 1 ? `下载重试中（第 ${attempt} 次尝试，自动换源/断点续传）` : '正在下载 ONENAT 客户端，首次下载可能需要几分钟', {
          bytesDone, bytesTotal, attempt,
          percent: bytesTotal ? Math.min(100, Math.floor(bytesDone / bytesTotal * 100)) : undefined,
        })
      })
      report('verifying', '下载完成，正在校验 SHA256')
      if (createHash('sha256').update(candidate).digest('hex') !== expected) throw new Error('ONENAT 客户端 SHA256 校验失败（该源数据损坏），换源重试')
      bytes = candidate
      break
    } catch (error) { lastError = error }
  }
  if (!bytes) throw lastError instanceof Error ? lastError : new Error('ONENAT 客户端下载失败')
  report('installing', '校验通过，正在安装客户端')
  await privateWrite(binary, bytes, 0o700)
  await privateWrite(manifestFile, JSON.stringify({ asset, releaseTag, sha256: expected }))
  report('done', '客户端安装完成')
  return { binary, releaseTag }
}

function cleanServerUrl(value: string): string {
  const url = new URL(value)
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) throw new Error('ONENAT 服务地址必须使用 HTTPS')
  if (url.username || url.password || url.search || url.hash) throw new Error('ONENAT 服务地址不能包含账号、参数或片段')
  return url.href.replace(/\/+$/, '')
}
function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error) }

/** Owns the binary, credentials/config and the child process behind one small interface. */
export class OnenatTunnel {
  private readonly opts: OnenatTunnelOptions
  private readonly fetcher: typeof globalThis.fetch
  private readonly ready: Promise<void>
  private readonly file: string
  private readonly configFile: string
  private saved: PrivateState = { clientId: randomBytes(18).toString('hex') }
  private child?: ChildProcess
  private binary?: string
  private releaseTag?: string
  private installProgress?: OnenatInstallProgress
  private startedAt?: number
  private restarts = 0
  private readonly logs: string[] = []
  private phase: OnenatTunnelState['phase'] = 'stopped'
  private lastError?: string
  private publicUrl?: string
  private origin?: string
  private cookie?: string
  private operation: Promise<unknown> = Promise.resolve()
  private restart?: ReturnType<typeof setTimeout>
  private stopped = true
  private closed = false
  private retries = 0

  constructor(options: OnenatTunnelOptions) {
    this.opts = options; this.fetcher = options.fetch ?? globalThis.fetch
    this.file = path.join(options.dir, 'private.json'); this.configFile = path.join(options.dir, 'managed.yml')
    this.ready = this.load()
  }
  private async load(): Promise<void> {
    await fs.mkdir(this.opts.dir, { recursive: true, mode: 0o700 })
    await fs.chmod(this.opts.dir, 0o700)
    try {
      const saved = JSON.parse(await fs.readFile(this.file, 'utf8')) as PrivateState
      if (!/^[a-zA-Z0-9_-]{16,80}$/.test(saved.clientId)) throw new Error('invalid client_id')
      this.saved = saved
      await fs.chmod(this.file, 0o600)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('ONENAT 私有配置损坏；请检查后重试')
      await this.save()
    }
    const asset = onenatReleaseAsset(this.opts.platform, this.opts.arch)
    try {
      const manifest = JSON.parse(await fs.readFile(path.join(this.opts.dir, 'installed.json'), 'utf8')) as { asset: string; sha256: string; releaseTag: string }
      const binary = path.join(this.opts.dir, asset)
      if (manifest.asset === asset && createHash('sha256').update(await fs.readFile(binary)).digest('hex') === manifest.sha256) { this.binary = binary; this.releaseTag = manifest.releaseTag }
    } catch { /* Not installed yet. */ }
  }
  private save(): Promise<void> { return privateWrite(this.file, JSON.stringify(this.saved, null, 2) + '\n') }
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const pending = this.operation.then(() => this.ready).then(fn)
    this.operation = pending.catch(() => {})
    return pending
  }
  private sanitize(message: string): string {
    const password = this.saved.settings?.password
    if (password) message = message.split(password).join('[redacted]')
    return message.replace(/ngk-[a-zA-Z0-9-]+/g, '[redacted]').replace(/(authtoken|password|cookie)\s*[:=]\s*[^\s]+/gi, '$1=[redacted]')
  }
  private fail(error: unknown): void { this.lastError = this.sanitize(errorText(error)); this.phase = 'error'; this.origin = undefined; this.publicUrl = undefined }
  private view(): OnenatTunnelState {
    const direct = this.saved.settings
    const managed = this.saved.managed
    const protocol = managed?.protocol ?? direct?.protocol ?? 'https'
    const serverUrl = managed?.serverUrl ?? direct?.serverUrl ?? ''
    const name = managed?.name ?? direct?.name ?? ''
    const subdomain = managed?.subdomain ?? direct?.subdomain ?? ''
    const remotePort = managed?.remotePort ?? direct?.remotePort ?? 0
    return {
      configured: !!managed || !!direct, managed: !!managed, installed: !!this.binary, running: !!this.child && this.child.exitCode === null && !this.child.killed,
      phase: this.phase, clientId: this.saved.clientId, serverUrl, name, protocol, subdomain, remotePort,
      localPort: this.opts.onLocalPort(), tunnelId: managed?.tunnelId, mappingId: managed?.mappingId,
      publicUrl: this.publicUrl, origin: this.origin, error: this.lastError, releaseTag: this.releaseTag,
      startedAt: this.startedAt, restarts: this.restarts, binaryPath: this.binary, installProgress: this.installProgress,
      settings: { serverUrl, username: direct?.username ?? '', name, protocol, subdomain, remotePort, autoStart: managed?.autoStart ?? direct?.autoStart ?? true, passwordSet: !!direct?.password },
    }
  }
  async status(): Promise<OnenatTunnelState> { await this.ready; return this.view() }
  private async install(): Promise<void> {
    if (this.binary) return
    this.phase = 'installing'
    const installed = await installOnenatClient({ ...this.opts, fetch: this.fetcher, onProgress: progress => { this.installProgress = progress } })
    this.binary = installed.binary; this.releaseTag = installed.releaseTag
  }
  private async terminate(): Promise<void> {
    if (this.restart) clearTimeout(this.restart)
    this.restart = undefined
    const child = this.child; this.child = undefined
    if (!child || child.exitCode !== null) return
    await new Promise<void>(resolve => {
      const kill = setTimeout(() => { child.kill('SIGKILL'); resolve() }, 3_000)
      kill.unref()
      child.once('exit', () => { clearTimeout(kill); resolve() })
      child.kill('SIGTERM')
    })
  }
  /** 环形日志缓冲：供设置页 oneNat 客户端 TAB 展示最近输出。 */
  private pushLog(text: string): void {
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue
      this.logs.push(line.slice(0, 500))
    }
    if (this.logs.length > 120) this.logs.splice(0, this.logs.length - 120)
  }
  tailLogs(limit = 80): string[] { return this.logs.slice(-limit) }
  async checkUpdate(): Promise<{ installed: boolean; current: string; latest: string; updateAvailable: boolean }> {
    await this.ready
    const latest = await latestReleaseTag(this.fetcher)
    const current = this.releaseTag ?? ''
    return { installed: !!this.binary, current, latest,
      updateAvailable: !!this.binary && !!latest && compareVersionTags(latest, current) > 0 }
  }
  /** 升级 = 强制重新安装最新 release；校验通过前旧二进制不动，失败时原进程照常恢复。 */
  upgrade(options: { force?: boolean } = {}): Promise<OnenatTunnelState & { noop?: boolean; message?: string }> {
    return this.enqueue(async () => {
      if (this.closed) throw new Error('ONENAT 管理器已关闭')
      if (!this.saved.managed && !this.saved.settings) throw new Error('ONENAT 尚未配置，无需升级客户端')
      const wasRunning = !!this.child
      const latest = await latestReleaseTag(this.fetcher)
      if (!options.force && this.binary && latest && compareVersionTags(latest, this.releaseTag ?? '') <= 0) {
        return { ...this.view(), noop: true, message: '已是最新版本 ' + (this.releaseTag || latest) }
      }
      this.stopped = true
      await this.terminate()
      this.phase = 'installing'
      try {
        const installed = await installOnenatClient({ ...this.opts, fetch: this.fetcher, refresh: true, onProgress: progress => { this.installProgress = progress } })
        this.binary = installed.binary
        this.releaseTag = installed.releaseTag
        this.retries = 0
        if (wasRunning) this.launch()
        else this.phase = 'stopped'
      } catch (error) {
        this.fail(error)
        if (wasRunning) this.launch()
        throw error
      }
      return this.view()
    })
  }
  /** 手动下载/安装客户端：不依赖 WorkBuddy 受管配置（Windows 预装与排障用），仅下载校验、不启动进程。 */
  installClient(options: { force?: boolean } = {}): Promise<OnenatTunnelState & { noop?: boolean; message?: string }> {
    return this.enqueue(async () => {
      if (this.closed) throw new Error('ONENAT 管理器已关闭')
      if (this.binary && !options.force) {
        return { ...this.view(), noop: true, message: '客户端已安装 ' + (this.releaseTag || '') }
      }
      this.stopped = true
      await this.terminate()
      this.phase = 'installing'
      try {
        const installed = await installOnenatClient({ ...this.opts, fetch: this.fetcher, refresh: options.force === true, onProgress: progress => { this.installProgress = progress } })
        this.binary = installed.binary
        this.releaseTag = installed.releaseTag
        this.retries = 0
        this.phase = 'stopped'
      } catch (error) {
        this.fail(error)
        throw error
      }
      return this.view()
    })
  }
  private launch(): void {
    if (!this.binary) throw new Error('ONENAT 客户端尚未安装')
    this.stopped = false; this.phase = 'connecting'; this.lastError = undefined; this.publicUrl = undefined; this.origin = undefined
    this.startedAt = Date.now()
    // Android：app 域直接 exec 快照/插件目录 ELF 恒 EACCES，与壳侧一致经
    // /system/bin/linker64 加载。注意 linker64 保留原始 exec argv（argv[0] 是
    // linker64、真实路径在 argv[1]），客户端在 ParseArgs 里对这种形态做了一次平移。
    // env 走最小集合：客户端是绑定系统 bionic 的 NDK 产物，不需要快照加载器变量，
    // 也不应拿到宿主 env 里的引擎令牌（见 androidExternalEnv）。非 Android 返回
    // undefined，保持继承宿主 env 的原行为。
    const wrap = androidSpawnWrapper(this.binary)
    const spawnArgs = ['-log=stdout', '-log-level=INFO', '-config=' + this.configFile, 'managed']
    const child = this.opts.spawnClient ? this.opts.spawnClient(this.binary, spawnArgs) : spawn(wrap.file, [...wrap.prefix, ...spawnArgs], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, cwd: this.opts.dir, env: androidExternalEnv() })
    this.child = child
    const log = (chunk: Buffer) => {
      const text = this.sanitize(chunk.toString('utf8').slice(-8_000))
      this.opts.log?.(text)
      this.pushLog(text)
    }
    child.stdout?.on('data', log); child.stderr?.on('data', log)
    child.once('error', error => { if (this.child === child) { this.child = undefined; this.fail(error) } })
    child.once('exit', (code, signal) => {
      if (this.child !== child) return
      this.child = undefined; this.publicUrl = undefined; this.origin = undefined
      if (this.stopped || this.closed) return
      this.fail(new Error('ONENAT 客户端退出：' + (signal ?? code)))
      this.restarts++
      this.restart = setTimeout(() => { if (!this.stopped && !this.closed) this.launch() }, Math.min(30_000, 1_000 * 2 ** Math.min(this.retries++, 5)))
      this.restart.unref()
    })
  }
  /** The normal WorkBuddy flow: its backend provisions ONENAT; no ONENAT login reaches this plugin. */
  startManaged(input: OnenatManagedInput): Promise<OnenatTunnelState> {
    return this.enqueue(async () => {
      try {
        if (this.closed) throw new Error('ONENAT 管理器已关闭')
        if (!/^[a-zA-Z0-9_-]{16,80}$/.test(input.clientId) || !input.mappingId || !input.tunnelId || !input.config || input.config.length > 64 * 1024) throw new Error('ONENAT 受管配置不完整')
        if (!/^server_addr:\s*.+$/m.test(input.config) || !/^(?:auth_token|authtoken):\s*.+$/m.test(input.config)) throw new Error('ONENAT 受管配置缺少控制地址或隧道凭证')
        this.stopped = true; await this.terminate()
        this.saved.clientId = input.clientId
        const { config, ...managed } = input
        this.saved.managed = { ...managed, protocol: input.protocol ?? 'https' }
        this.saved.settings = undefined; this.cookie = undefined
        await privateWrite(this.configFile, config); await this.save(); await this.install(); this.launch()
      } catch (error) { this.fail(error) }
      return this.view()
    })
  }
  /** Update with authoritative WorkBuddy-proxied ONENAT runtime status. Never synthesize an online URL. */
  updateRemoteState(input: OnenatRemoteState): Promise<OnenatTunnelState> {
    return this.enqueue(async () => {
      if (this.stopped || !this.child) { this.publicUrl = undefined; this.origin = undefined; return this.view() }
      if (input.error) { this.fail(new Error(input.error)); return this.view() }
      if (!input.online || !input.public_url) { this.phase = 'connecting'; this.publicUrl = undefined; this.origin = undefined; return this.view() }
      try {
        const url = new URL(input.public_url)
        if (url.username || url.password || url.search || url.hash || !['https:', 'tcp:'].includes(url.protocol)) throw new Error('ONENAT 返回了不安全或无效的公网 URL')
        if (this.view().protocol === 'https' && url.protocol !== 'https:') throw new Error('ONENAT HTTPS 映射未返回 HTTPS origin')
        if (url.protocol === 'https:') {
          const response = await this.fetcher(url.origin + '/', { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
          await response.body?.cancel()
          if (response.status >= 500) throw new Error('公网 HTTPS 入口尚未就绪：HTTP ' + response.status)
          this.origin = url.origin
        } else this.origin = undefined
        this.publicUrl = url.href.replace(/\/$/, ''); this.phase = 'online'; this.lastError = undefined; this.retries = 0
      } catch (error) { this.fail(error) }
      return this.view()
    })
  }
  /** Advanced direct-ONENAT fallback, not needed by the WorkBuddy account flow. */
  ensure(settings: OnenatTunnelSettings): Promise<OnenatTunnelState> {
    return this.enqueue(async () => {
      try {
        const old = this.saved.settings
        const next = { ...settings, password: settings.password || old?.password || '', serverUrl: cleanServerUrl(settings.serverUrl), protocol: settings.protocol ?? 'https', subdomain: settings.subdomain || old?.subdomain || 'dsh-' + this.saved.clientId.slice(0, 20) }
        if (!next.username || !next.password || !next.name) throw new Error('ONENAT 服务地址、账号、密码和名称必填')
        this.saved.settings = next; this.saved.managed = undefined; await this.save()
        this.stopped = true; await this.terminate(); await this.login()
        const body = await this.api('/api/client/bootstrap', { method: 'POST', body: JSON.stringify({ client_id: this.saved.clientId, name: next.name, protocol: next.protocol, subdomain: next.protocol === 'https' ? next.subdomain : '', remote_port: next.remotePort ?? 0, local_port: this.opts.onLocalPort() }) })
        if (typeof body.config !== 'string' || !body.tunnel_id || !body.mapping_id) throw new Error('ONENAT bootstrap 响应不完整')
        this.saved.managed = { clientId: this.saved.clientId, mappingId: String(body.mapping_id), tunnelId: String(body.tunnel_id), serverUrl: next.serverUrl, name: next.name, protocol: next.protocol, subdomain: String(body.subdomain ?? ''), remotePort: Number(body.remote_port ?? 0) }
        await privateWrite(this.configFile, body.config); await this.save(); await this.install(); this.launch()
      } catch (error) { this.fail(error) }
      return this.view()
    })
  }
  private async login(): Promise<void> {
    const settings = this.saved.settings
    if (!settings) throw new Error('ONENAT 账号尚未配置')
    const response = await this.fetcher(settings.serverUrl + '/api/login', { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: settings.username, password: settings.password }), signal: AbortSignal.timeout(15_000) })
    if (!response.ok) { await response.body?.cancel(); throw new Error('ONENAT 登录失败：HTTP ' + response.status) }
    const cookies = response.headers.getSetCookie?.() ?? [response.headers.get('set-cookie') ?? '']
    this.cookie = cookies.map(value => value.split(';')[0]).filter(value => value.startsWith('onenat_dash=')).join('; ')
    await response.body?.cancel()
    if (!this.cookie) throw new Error('ONENAT 登录未返回有效会话')
  }
  private async api(endpoint: string, init: { method?: string; body?: string } = {}): Promise<Record<string, unknown>> {
    if (!this.cookie) await this.login()
    const response = await this.fetcher(this.saved.settings!.serverUrl + endpoint, { ...init, redirect: 'error', headers: { 'Content-Type': 'application/json', Cookie: this.cookie! }, signal: AbortSignal.timeout(15_000) })
    let body: Record<string, unknown>
    try { body = await response.json() as Record<string, unknown> } catch { throw new Error('ONENAT 响应不是有效 JSON；请升级服务端以支持客户端 bootstrap') }
    if (!response.ok) throw new Error('ONENAT：' + (typeof body.error === 'string' ? body.error : 'HTTP ' + response.status))
    return body
  }
  async start(settings?: OnenatTunnelSettings): Promise<OnenatTunnelState> {
    if (settings) return this.ensure(settings)
    return this.enqueue(async () => {
      try {
        if (!this.saved.managed) throw new Error('ONENAT 尚未获得受管配置')
        if (this.closed) throw new Error('ONENAT 管理器已关闭')
        if (!this.child) { await fs.access(this.configFile); await this.install(); this.launch() }
      } catch (error) { this.fail(error) }
      return this.view()
    })
  }
  stop(): Promise<OnenatTunnelState> {
    return this.enqueue(async () => { this.stopped = true; await this.terminate(); this.phase = 'stopped'; this.lastError = undefined; this.publicUrl = undefined; this.origin = undefined; return this.view() })
  }
  async close(): Promise<void> { this.closed = true; await this.stop() }
}
