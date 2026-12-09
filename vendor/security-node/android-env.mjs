/**
 * Android（DSH mobile 快照）子进程加载器环境。
 *
 * 为什么需要：Android 上没有 /usr/bin/python3，Termux 快照的 python 位于
 * `$DSH_FILES_DIR/usr/bin`，且只有带着 termux-exec 的 execve 重写钩子
 * （LD_PRELOAD + TERMUX_EXEC__*）与 LD_LIBRARY_PATH 才能被 exec 并加载
 * libpython。安全节点的 python() 与 preflight 探测都刻意使用最小 env（不继承
 * 宿主凭据）；本 helper 只从 process.env 挑出「让快照 python 可被加载」所必需
 * 的加载器变量，不透传任何凭据/密钥，语义与最小 env 保持一致。
 *
 * 仅在 process.platform === 'android' 时生效；其他平台返回空对象（行为不变）。
 */
const LOADER_KEYS = [
  'LD_LIBRARY_PATH',
  'LD_PRELOAD',
  'OPENSSL_CONF',
  'TERMUX_EXEC__EXECVE_CALL__INTERCEPT',
  'TERMUX_EXEC__SYSTEM_LINKER_EXEC__MODE',
  'TERMUX__PREFIX',
  'TERMUX__ROOTFS',
]

export function androidLoaderEnv(env = process.env) {
  if (process.platform !== 'android') return {}
  const out = {}
  for (const key of LOADER_KEYS) {
    const value = env[key]
    if (typeof value === 'string' && value) out[key] = value
  }
  // Termux 快照 python 的 stdlib 定位：termux-exec 的 execve 重写只改路径不改 argv[0]，
  // 以 /usr/bin/python3 拉起时 CPython getpath 推不出前缀（-I 还忽略 PYTHONHOME）；
  // 用真实绝对路径拉起则 argv0 正确、前缀自动识别。这里为 broker（无 -I）兜底显式
  // PYTHONHOME；exec 路径一律走 androidPython()。
  if (!out.PYTHONHOME) {
    const prefix = out.TERMUX__PREFIX || (typeof env.DSH_FILES_DIR === 'string' && env.DSH_FILES_DIR ? env.DSH_FILES_DIR + '/usr' : '')
    if (prefix) out.PYTHONHOME = prefix
  }
  return out
}

/**
 * Android 上快照 python 的真实绝对路径（TERMUX__PREFIX/bin/python3；缺席时从
 * DSH_FILES_DIR 推导）。非 Android 返回 undefined，调用方保持原 /usr/bin/python3。
 */
export function androidPython(env = process.env) {
  if (process.platform !== 'android') return undefined
  const prefix = (typeof env.TERMUX__PREFIX === 'string' && env.TERMUX__PREFIX)
    || (typeof env.DSH_FILES_DIR === 'string' && env.DSH_FILES_DIR ? env.DSH_FILES_DIR + '/usr' : '')
  return prefix ? prefix + '/bin/python3' : undefined
}

/**
 * Android app 域直接 exec app-data ELF 恒 EACCES（SELinux w^x，壳侧同类问题统一
 * 走 /system/bin/linker64 降级加载，见 dsh-mobile EngineManager/adb-chain）。
 * 返回 {file, prefix}: Android = linker64 + 目标真实路径；其他平台 = 原样。
 *
 * ⚠️ argv 语义会变：linker64 显式调用保留原始 exec argv，目标程序收到的
 * argv[0] 是 '/system/bin/linker64'、真实路径在 argv[1]（/proc/self/cmdline 实锤）。
 * termux-exec 的 execve 重写钩子不拦截 libuv/node 的 child_process spawn，所以这里
 * 不能靠钩子还原 argv。会解析 argv 的程序必须自己适配（onenat 客户端在 ParseArgs 里
 * 对 argv[0]==linker64 做一次平移）；按惯例忽略 argv[0] 的程序（node、python）不受影响。
 */
export function androidSpawnWrapper(file) {
  if (process.platform !== 'android') return { file, prefix: [] }
  return { file: '/system/bin/linker64', prefix: [file] }
}

/**
 * Android 上给「绑定系统 bionic 的外部二进制」（NDK 构建的 onenat 客户端）用的最小 env。
 *
 * 不整体继承宿主 env 的两个理由：① 宿主 env 带快照加载器变量（LD_PRELOAD、
 * LD_LIBRARY_PATH、TERMUX_EXEC__*），它们是给 Termux 前缀里的程序用的，预载进系统
 * bionic 进程会让同一进程里出现两套 libc；② 宿主 env 里有引擎令牌等凭据
 * （DSH_PICK_TOKEN 等），外部隧道客户端不需要。只透传通用变量。
 *
 * 非 Android 返回 undefined（调用方保持「继承宿主 env」的原行为）。
 */
export function androidExternalEnv(env = process.env) {
  if (process.platform !== 'android') return undefined
  const out = { PATH: '/system/bin' }
  for (const key of ['HOME', 'TMPDIR', 'TZ', 'LANG']) {
    if (typeof env[key] === 'string' && env[key]) out[key] = env[key]
  }
  return out
}

/**
 * Android 信任边界 = 应用沙箱目录（DSH_FILES_DIR；缺省回落 TERMUX__ROOTFS）。
 * 边界之上（/data、/data/user/0…）由 OS 强制隔离：/data 属 system、/data/user/0 是
 * 符号链接，桌面 Unix 的「逐级属主/无符号链接」检查在这里天然不成立，也不需要——
 * 其他 app 无法进入沙箱。返回 undefined 表示非 Android。
 */
export function androidTrustBoundary(env = process.env) {
  if (process.platform !== 'android') return undefined
  return (typeof env.DSH_FILES_DIR === 'string' && env.DSH_FILES_DIR)
    || (typeof env.TERMUX__ROOTFS === 'string' && env.TERMUX__ROOTFS) || undefined
}

/** /data/data/<pkg>（LEGACY 形态）与 /data/user/0/<pkg> 指向同一 inode；按字符串统一到 user/0 形态。 */
export function androidCanonicalAppPath(p, env = process.env) {
  const legacy = typeof env.TERMUX_APP__LEGACY_DATA_DIR === 'string' ? env.TERMUX_APP__LEGACY_DATA_DIR : ''
  const modern = typeof env.TERMUX_APP__DATA_DIR === 'string' ? env.TERMUX_APP__DATA_DIR : ''
  if (legacy && modern && (p === legacy || p.startsWith(legacy + '/'))) return modern + p.slice(legacy.length)
  return p
}

/** 生成 helper 的 --android-path-alias 参数（旧/新 app 目录字符串形态互认）。 */
export function androidLegacyAppAlias(env = process.env) {
  const legacy = typeof env.TERMUX_APP__LEGACY_DATA_DIR === 'string' ? env.TERMUX_APP__LEGACY_DATA_DIR : ''
  const modern = typeof env.TERMUX_APP__DATA_DIR === 'string' ? env.TERMUX_APP__DATA_DIR : ''
  return legacy && modern ? ['--android-path-alias=' + legacy + '=' + modern] : []
}
