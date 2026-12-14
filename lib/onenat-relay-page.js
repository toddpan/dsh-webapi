/**
 * dsh-web-service - oneNat Relay UI fragment & script
 *
 * Cleanly separated from core local API settings, with progressive discovery
 * from the Basic Service tab into oneNat Relay and a GitHub `gh`-style
 * device code authorization experience.
 */
const ONENAT_PROJECT_URL = 'https://github.com/toddpan/onenat';
export const ONENAT_RELAY_CSS = String.raw `
  /* 顶层双主导航：基础服务 | 公网中继 · oneNat */
  .main-tabs { display:flex; gap:4px; padding:4px; margin:0 0 18px; border-radius:10px; background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l1); width:fit-content; max-width:100%; overflow-x:auto; }
  .main-tab { appearance:none; border:1px solid transparent; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:13.5px; font-weight:500; padding:7px 14px; border-radius:7px; cursor:pointer; display:inline-flex; align-items:center; gap:7px; white-space:nowrap; transition:background .15s,color .15s,border-color .15s; }
  .main-tab:hover { color:var(--dsw-alias-label-primary); }
  .main-tab[aria-selected="true"] { background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); border-color:var(--dsw-alias-border-l2); font-weight:600; box-shadow:0 1px 2px rgba(0,0,0,.04); }
  .relay-dot { flex:none; display:inline-block; width:8px; height:8px; border-radius:50%; background:var(--dsw-alias-label-caption); }
  .relay-dot.is-online { background:var(--dsw-alias-state-success-primary); box-shadow:0 0 0 3px var(--dsw-alias-state-success-tertiary); }
  .relay-dot.is-connecting { background:var(--dsw-alias-state-warn-primary); animation:relayPulse 1.2s ease-in-out infinite; }
  .relay-dot.is-error { background:var(--dsw-alias-state-error-primary); }
  @keyframes relayPulse { 50% { opacity:.35; } }

  /* 基础服务页内的公网地址行 & 未绑定引导条 */
  .svc-addr-group { display:flex; flex-direction:column; gap:10px; margin-top:12px; }
  .svc-public-box {
    padding:12px 14px; border-radius:10px;
    background:var(--dsw-alias-bg-layer-2);
    border:1px solid var(--dsw-alias-state-success-primary);
  }
  .svc-public-box.is-inactive { border-color:var(--dsw-alias-border-l2); }
  .svc-public-head { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:6px; }
  .svc-public-meta { display:inline-flex; align-items:center; gap:7px; flex-wrap:wrap; }

  .relay-bridge { margin-top:12px; padding:11px 14px; border-radius:10px; border:1px dashed var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-2); display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; }
  .relay-bridge-copy { min-width:0; flex:1 1 260px; display:flex; flex-direction:column; gap:2px; font-size:13px; }
  .relay-bridge-title { display:flex; align-items:center; gap:8px; font-weight:600; color:var(--dsw-alias-label-primary); }
  .relay-bridge-desc { color:var(--dsw-alias-label-secondary); font-size:12.5px; line-height:1.5; }
  .relay-bridge-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }

  /* oneNat Relay 专属面板 */
  #relayPanel [hidden], #relayBridge [hidden], #svcPublicRow [hidden], [hidden] { display:none !important; }
  .relay-hero { padding:16px 18px; border-radius:12px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-2); margin-bottom:16px; }
  .relay-hero-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; flex-wrap:wrap; }
  .relay-hero h2 { font-size:16px; margin:0 0 4px; }
  .relay-hero p { margin:0; font-size:13px; color:var(--dsw-alias-label-secondary); line-height:1.6; }
  .relay-steps { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:10px; margin-top:14px; }
  .relay-step { padding:10px 12px; border-radius:8px; background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l1); font-size:12.5px; color:var(--dsw-alias-label-secondary); }
  .relay-step strong { display:block; color:var(--dsw-alias-label-primary); margin-bottom:2px; font-size:13px; }
  @media (max-width:640px) { .relay-steps { grid-template-columns:1fr; } }

  /* 设备码等待卡片（类 GitHub gh auth login） */
  .relay-device-box { text-align:center; padding:22px 18px; border-radius:12px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-2); margin:12px 0; }
  .relay-code { font-family:var(--ds-font-family-code); font-size:30px; font-weight:700; letter-spacing:4px; padding:12px 20px; margin:12px auto; width:fit-content; border-radius:10px; background:var(--dsw-alias-bg-layer-1); border:1px dashed var(--dsw-alias-border-l2); color:var(--dsw-alias-label-primary); user-select:all; }
  .relay-actions { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-top:14px; }
  .relay-actions-center { justify-content:center; }
  .relay-statusbar { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:12px; }
  .relay-form-grid { display:grid; grid-template-columns:minmax(0,1.4fr) minmax(0,1fr); gap:12px; }
  @media (max-width:640px) { .relay-form-grid { grid-template-columns:1fr; } }
  .relay-cli-tip { margin-top:12px; padding:9px 12px; border-radius:8px; background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l1); font-size:12.5px; color:var(--dsw-alias-label-secondary); }
  .relay-secondary { border-top:1px solid var(--dsw-alias-border-l2); margin-top:18px; padding-top:12px; }
  .relay-secondary > summary { cursor:pointer; color:var(--dsw-alias-label-secondary); font-size:13px; }
  .relay-facts { display:grid; grid-template-columns:auto 1fr; gap:6px 16px; margin:12px 0; font-size:13px; }
  .relay-facts dt { color:var(--dsw-alias-label-secondary); white-space:nowrap; }
  .relay-facts dd { margin:0; word-break:break-all; }
  .relay-logs { max-height:240px; overflow:auto; background:var(--dsw-alias-markdown-code-block); border:1px solid var(--dsw-alias-border-l2); border-radius:8px; padding:10px 12px; font-family:var(--ds-font-family-code); font-size:12px; line-height:1.5; white-space:pre-wrap; word-break:break-all; margin:8px 0 0; }
  #relayInstallProgress { border:1px solid var(--dsw-alias-border-l2); border-radius:10px; padding:12px 14px; margin:0 0 14px; }
  #relayInstallBar { accent-color:var(--dsw-alias-state-business-primary,#4176e6); height:6px; width:100%; }
  #relayStatusMsg:empty { display:none; }
`;
export const ONENAT_BRIDGE_BANNER_HTML = String.raw `
  <div class="relay-bridge" id="relayBridge">
    <div class="relay-bridge-copy">
      <div class="relay-bridge-title">
        <span class="relay-dot" id="relayBridgeDot" aria-hidden="true"></span>
        <span id="relayBridgeTitle">需要从外网访问本机 DSH？开启 oneNat 公网中继</span>
      </div>
      <div class="relay-bridge-desc" id="relayBridgeDesc">
        通过开源内网穿透项目 <strong>oneNat</strong>，无需公网 IP 或端口映射，用设备码一键获得专属 HTTPS 公网 API 地址。
      </div>
    </div>
    <div class="relay-bridge-actions">
      <button type="button" class="btn btn-ghost btn-sm" id="relayBridgeAction" onclick="switchMainTab('relay')">开启公网中继 →</button>
    </div>
  </div>
`;
export const ONENAT_RELAY_PANEL_HTML = String.raw `
  <div id="relayPanel" role="tabpanel" aria-labelledby="mainTab-relay" hidden>
    <div class="relay-hero" id="relayIntroCard">
      <div class="relay-hero-head">
        <div>
          <h2>oneNat 公网中继（Relay）</h2>
          <p>
            <strong>oneNat</strong> 是开源、可私有部署的内网穿透与受管隧道平台。本机通过加密长连接主动连入 oneNat，无需公网 IP 或防火墙放行；
            绑定后自动开启 API 鉴权，生成公网 HTTPS 地址并将本机注册为 <code class="inline">dsh-web-service</code> 节点，供 <code class="inline">dsh-onenat</code> 与外部应用发现和调用。
          </p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <a href="${ONENAT_PROJECT_URL}" data-nav="external" target="_blank" rel="noopener noreferrer" class="btn btn-ghost btn-sm" style="text-decoration:none;">oneNat 开源项目 ↗</a>
          <a id="relayConsoleIntroLink" href="https://natpass.yikaihui.com" data-nav="external" target="_blank" rel="noopener noreferrer" class="btn btn-ghost btn-sm" style="text-decoration:none;">oneNat 控制台 ↗</a>
        </div>
      </div>
      <div class="relay-steps" id="relayStepsGuide">
        <div class="relay-step"><strong>1. 生成设备码</strong>点击下方按钮获取 8 位一次性设备授权码。</div>
        <div class="relay-step"><strong>2. 网页登录确认</strong>跳转到 oneNat 控制台登录账号并确认绑定。</div>
        <div class="relay-step"><strong>3. 自动上线</strong>自动拉起加密隧道，立即获得公网 HTTPS API 地址。</div>
      </div>
    </div>

    <section class="card" id="relayCard" aria-label="oneNat 中继状态与绑定">
      <p id="relayStatusMsg" class="muted" role="status" aria-live="polite" style="margin:0 0 12px;"></p>

      <div id="relayInstallProgress" hidden role="status" aria-live="polite">
        <strong id="relayInstallPhase"></strong>
        <p id="relayInstallMessage" class="muted" style="margin:4px 0;"></p>
        <progress id="relayInstallBar" max="100" aria-label="oneNat 客户端安装进度"></progress>
        <div id="relayInstallDetails" class="muted" style="margin-top:4px;font-size:12px;"></div>
      </div>

      <!-- 态 1：未绑定 -->
      <form id="relayUnboundForm" onsubmit="startRelayDeviceAuth(event)">
        <div class="relay-form-grid">
          <div class="field">
            <label class="field-label" for="relayServerUrl">oneNat 服务地址</label>
            <input id="relayServerUrl" type="url" required placeholder="https://natpass.yikaihui.com" autocomplete="url">
            <div class="field-hint">支持官方或自建 oneNat 服务端（需 HTTPS）</div>
          </div>
          <div class="field">
            <label class="field-label" for="relayDeviceName">设备名称（可选）</label>
            <input id="relayDeviceName" maxlength="64" placeholder="默认使用本机主机名">
            <div class="field-hint">将展示在 oneNat 控制台与资源列表中</div>
          </div>
        </div>
        <div class="relay-actions">
          <button class="btn" id="relayStartAuthBtn" type="submit">生成设备码并连接</button>
        </div>
        <div class="relay-cli-tip">
          无桌面 Linux 服务器也可直接在终端执行：<code class="inline">dsh-onenat login</code> 完成同等设备码授权。
        </div>
      </form>

      <!-- 态 2：等待设备码确认 -->
      <div id="relayPendingBox" class="relay-device-box" hidden>
        <div style="font-size:14px;font-weight:600;">请在 oneNat 网页端确认此设备码</div>
        <div class="relay-code" id="relayUserCode">---- ----</div>
        <div class="muted" id="relayPendingHint" style="font-size:13px;">正在等待确认…</div>
        <div class="relay-actions relay-actions-center">
          <a id="relayVerifyLink" class="btn" target="_blank" rel="noopener noreferrer" data-nav="external" style="text-decoration:none;">打开 oneNat 授权页面 ↗</a>
          <button class="btn btn-ghost" type="button" onclick="copyRelayUserCode()">复制设备码</button>
          <button class="btn btn-ghost" type="button" id="relayCancelAuthBtn" onclick="cancelRelayDeviceAuth()">取消</button>
        </div>
      </div>

      <!-- 态 3：已绑定 -->
      <div id="relayBoundBox" hidden>
        <div class="relay-statusbar">
          <span class="relay-dot" id="relayStatusDot" aria-hidden="true"></span>
          <strong id="relayStatusText">正在读取状态…</strong>
          <span class="badge" id="relayAccountBadge" hidden></span>
          <span class="badge" id="relayClientVersion" hidden></span>
        </div>

        <div class="svc-url-block" style="margin-top:0;">
          <div class="svc-url-head">
            <span class="field-label" style="margin:0;">公网 API 地址</span>
            <span class="muted" id="relayLocalMapping" style="font-size:12px;"></span>
          </div>
          <div class="url-row">
            <code class="inline svc-url" id="relayPublicUrl">等待隧道上线…</code>
            <button type="button" class="btn btn-ghost btn-sm" id="relayCopyUrlBtn" onclick="copyRelayApiUrl()" disabled>复制</button>
          </div>
        </div>

        <div class="relay-actions">
          <button class="btn" id="relayReconnectBtn" type="button" onclick="reconnectRelay()">重新连接</button>
          <button class="btn btn-ghost" id="relayStopBtn" type="button" onclick="stopRelay()">暂停连接</button>
          <a id="relayOpenConsoleBtn" class="btn btn-ghost" target="_blank" rel="noopener noreferrer" data-nav="external" style="text-decoration:none;">打开 oneNat 控制台 ↗</a>
          <button class="btn btn-ghost" id="relayUnbindBtn" type="button" onclick="unbindRelay()" style="color:var(--dsw-alias-state-error-primary);">解除绑定</button>
        </div>
      </div>

      <details class="relay-secondary" id="relayClientDetails" ontoggle="onRelayDetailsToggle(this)">
        <summary>客户端维护与运行日志</summary>
        <dl class="relay-facts">
          <dt>客户端状态</dt><dd id="relayClientInstall">—</dd>
          <dt>版本</dt><dd id="relayClientVerDetail">—</dd>
          <dt>进程运行</dt><dd id="relayClientProcess">—</dd>
          <dt>最近错误</dt><dd id="relayClientError">—</dd>
        </dl>
        <div class="relay-actions" style="margin-top:8px;">
          <button class="btn btn-ghost btn-sm" id="relayClientDownloadBtn" type="button" onclick="installRelayClient(false)">预下载客户端</button>
          <button class="btn btn-ghost btn-sm" id="relayClientCheckBtn" type="button" onclick="checkRelayClientUpdate()">检查更新</button>
          <button class="btn btn-sm" id="relayClientUpgradeBtn" type="button" onclick="upgradeRelayClient(false)" hidden>升级客户端</button>
          <button class="btn btn-ghost btn-sm" id="relayClientReinstallBtn" type="button" onclick="upgradeRelayClient(true)">重新下载安装</button>
        </div>
        <p class="muted" id="relayUpdateInfo" style="margin:8px 0 0;font-size:12.5px;"></p>
        <div style="margin-top:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <strong style="font-size:13px;">客户端日志</strong>
            <button class="btn btn-ghost btn-sm" type="button" onclick="loadRelayLogs()">刷新</button>
          </div>
          <pre class="relay-logs" id="relayLogs">暂无日志</pre>
        </div>
      </details>
    </section>
  </div>
`;
export const ONENAT_RELAY_SCRIPT = String.raw `
    var RELAY_BUSY = false;
    var RELAY_STATE = null;
    var RELAY_POLL_TIMER = 0;
    var RELAY_STATE_REQ = null;
    var RELAY_LAST_POLL = 0;
    var RELAY_INSTALL_ACTIVE = false;
    var RELAY_UPDATE = null;
    var RELAY_LOGS_TIMER = 0;
    var RELAY_PHASE_TEXT = { stopped: '已暂停', installing: '正在安装 oneNat 客户端', connecting: '正在建立加密隧道', online: '已在线', error: '连接异常' };
    var RELAY_PHASE_DOT = { online: 'is-online', connecting: 'is-connecting', installing: 'is-connecting', error: 'is-error', stopped: '' };

    function formatRelayApiUrl(originUrl) {
      if (!originUrl) return '';
      var clean = String(originUrl).trim().replace(/\/+$/, '');
      if (clean.indexOf('tcp://') === 0) clean = 'http://' + clean.slice(6);
      if (BASE && clean.slice(-BASE.length) !== BASE) return clean + BASE;
      return clean;
    }

    function currentRelayApiUrl() {
      var t = (RELAY_STATE && RELAY_STATE.tunnel) || {};
      if (t.phase !== 'online') return '';
      var raw = t.origin || t.publicUrl || '';
      return raw ? formatRelayApiUrl(raw) : '';
    }

    function switchMainTab(name) {
      var target = name === 'relay' ? 'relay' : 'basic';
      ['basic', 'relay'].forEach(function (tab) {
        var active = tab === target;
        var btn = document.getElementById('mainTab-' + tab);
        var panel = document.getElementById(tab === 'basic' ? 'basicPanel' : 'relayPanel');
        if (btn) btn.setAttribute('aria-selected', active ? 'true' : 'false');
        if (panel) panel.hidden = !active;
      });
      try { localStorage.setItem('dsh_settings_main_tab', target); } catch (_) {}
      if (target === 'relay') loadRelayStatus();
    }

    function restoreMainTab() {
      var saved = 'basic';
      try { saved = localStorage.getItem('dsh_settings_main_tab') || 'basic'; } catch (_) {}
      if (location.hash === '#relay') saved = 'relay';
      switchMainTab(saved === 'relay' ? 'relay' : 'basic');
    }

    function relayMsg(text) {
      var el = document.getElementById('relayStatusMsg');
      if (el) el.textContent = text || '';
    }

    function relayFormatDuration(ms) {
      var s = Math.max(0, Math.floor(ms / 1000));
      if (s < 60) return s + ' 秒';
      var m = Math.floor(s / 60);
      if (m < 60) return m + ' 分 ' + (s % 60) + ' 秒';
      return Math.floor(m / 60) + ' 时 ' + (m % 60) + ' 分';
    }

    function relayFormatBytes(bytes) {
      var units = ['B', 'KiB', 'MiB', 'GiB'], u = 0;
      while (bytes >= 1024 && u < units.length - 1) { bytes /= 1024; u++; }
      return bytes.toFixed(u ? 1 : 0) + ' ' + units[u];
    }

    async function relayApi(endpoint, body) {
      var headers = { 'Content-Type': 'application/json' };
      if (RELAY_SETUP_TOKEN) headers['X-Relay-Setup-Token'] = RELAY_SETUP_TOKEN;
      if (TOKEN) headers.Authorization = 'Bearer ' + TOKEN;
      var response = await fetch(BASE + '/onenat-relay' + endpoint, {
        method: body === undefined ? 'GET' : 'POST',
        headers: headers,
        cache: 'no-store',
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      var result;
      try { result = await response.json(); } catch (_) { throw new Error('oneNat Relay 接口不可用'); }
      if (!response.ok || !result.ok) throw new Error(result.error || 'oneNat Relay 请求失败');
      return result.data;
    }

    function renderRelayInstallProgress(t) {
      var p = t && t.installProgress;
      var box = document.getElementById('relayInstallProgress');
      if (!box) return;
      box.hidden = !p || p.phase === 'done';
      RELAY_INSTALL_ACTIVE = !!p && p.phase !== 'done' && t.phase !== 'error';
      if (!p) return;
      var names = { resolving: '解析版本', checksums: '获取校验值', downloading: '下载客户端', verifying: '校验 SHA256', installing: '安装中', done: '安装完成' };
      document.getElementById('relayInstallPhase').textContent = 'oneNat 客户端 · ' + (names[p.phase] || p.phase);
      document.getElementById('relayInstallMessage').textContent = p.message || '';
      var bar = document.getElementById('relayInstallBar');
      bar.hidden = t.phase === 'error';
      var pct = typeof p.percent === 'number' && Number.isFinite(p.percent) ? Math.min(100, p.percent)
        : (p.bytesDone && p.bytesTotal ? Math.min(100, p.bytesDone / p.bytesTotal * 100) : null);
      if (pct === null) bar.removeAttribute('value'); else bar.value = pct;
      var parts = [];
      if (typeof p.bytesDone === 'number') parts.push('已下载 ' + relayFormatBytes(p.bytesDone) + (p.bytesTotal ? ' / ' + relayFormatBytes(p.bytesTotal) : ''));
      if (pct !== null) parts.push(pct.toFixed(1) + '%');
      if (p.attempt > 1) parts.push('第 ' + p.attempt + ' 次尝试');
      document.getElementById('relayInstallDetails').textContent = parts.join(' · ');
    }

    function renderRelay(data) {
      RELAY_STATE = data;
      var t = data.tunnel || {};
      var rawOrigin = t.origin || t.publicUrl || '';
      var publicApiUrl = rawOrigin ? formatRelayApiUrl(rawOrigin) : '';
      var isOnline = t.phase === 'online' && !!publicApiUrl;

      // 1. 顶层 Tab 状态点
      var tabDot = document.getElementById('mainTabRelayDot');
      if (tabDot) {
        tabDot.hidden = !data.bound && !data.pendingAuth;
        tabDot.className = 'relay-dot ' + (RELAY_PHASE_DOT[t.phase] || '');
      }

      // 2. 基础服务卡内的「公网 API 地址」区块（已绑定时直接融入 API 服务与访问）
      var pubRow = document.getElementById('svcPublicRow');
      var pubDot = document.getElementById('svcPublicDot');
      var pubBadge = document.getElementById('svcPublicBadge');
      var pubOwner = document.getElementById('svcPublicOwner');
      var pubUrl = document.getElementById('svcPublicUrl');
      var pubCopy = document.getElementById('btnSvcPublicCopy');
      if (pubRow) {
        pubRow.hidden = !data.bound;
        if (data.bound) {
          pubRow.classList.toggle('is-inactive', !isOnline);
          if (pubDot) pubDot.className = 'relay-dot ' + (RELAY_PHASE_DOT[t.phase] || '');
          if (pubBadge) {
            pubBadge.textContent = isOnline ? '在线' : (RELAY_PHASE_TEXT[t.phase] || '未连接');
            pubBadge.className = 'badge ' + (isOnline ? 'badge-active' : 'badge-off');
          }
          if (pubOwner) {
            var meta = [data.owner, data.deviceName].filter(Boolean).join(' · ');
            pubOwner.textContent = meta;
          }
          if (pubUrl) {
            pubUrl.textContent = isOnline ? publicApiUrl : ('隧道' + (RELAY_PHASE_TEXT[t.phase] || '未连接') + '，点击右侧管理');
            pubUrl.classList.toggle('is-preview', !isOnline);
          }
          if (pubCopy) pubCopy.disabled = !isOnline;
        }
      }

      // 3. 基础服务页内的引导条（仅未绑定或待确认时显示，避免与上方公网地址重复）
      var bridge = document.getElementById('relayBridge');
      var bDot = document.getElementById('relayBridgeDot');
      var bTitle = document.getElementById('relayBridgeTitle');
      var bDesc = document.getElementById('relayBridgeDesc');
      var bAct = document.getElementById('relayBridgeAction');
      if (bridge) {
        bridge.hidden = !!data.bound;
        if (!data.bound) {
          bDot.className = 'relay-dot ' + (data.pendingAuth ? 'is-connecting' : '');
          if (data.pendingAuth) {
            bTitle.textContent = '等待 oneNat 设备码确认（' + data.pendingAuth.userCode + '）';
            bDesc.textContent = '请在浏览器中前往 oneNat 控制台确认绑定设备。';
            bAct.textContent = '继续绑定 →';
          } else {
            bTitle.textContent = '需要从外网访问本机 DSH？开启 oneNat 公网中继';
            bDesc.innerHTML = '通过开源内网穿透项目 <strong>oneNat</strong>，无需公网 IP 或端口映射，用设备码一键获得专属 HTTPS 公网 API 地址。';
            bAct.textContent = '开启公网中继 →';
          }
        }
      }

      // 4. 更新 Relay 主面板
      var urlInput = document.getElementById('relayServerUrl');
      var nameInput = document.getElementById('relayDeviceName');
      if (urlInput && !urlInput.value) urlInput.value = data.serverUrl || data.defaultServerUrl || '';
      if (nameInput && !nameInput.value) nameInput.value = data.deviceName || '';
      var introConsole = document.getElementById('relayConsoleIntroLink');
      if (introConsole && (data.serverUrl || data.defaultServerUrl)) introConsole.href = data.serverUrl || data.defaultServerUrl;

      var steps = document.getElementById('relayStepsGuide');
      if (steps) steps.hidden = !!data.bound;

      var unboundForm = document.getElementById('relayUnboundForm');
      var pendingBox = document.getElementById('relayPendingBox');
      var boundBox = document.getElementById('relayBoundBox');
      if (data.pendingAuth) {
        unboundForm.hidden = true; pendingBox.hidden = false; boundBox.hidden = true;
        document.getElementById('relayUserCode').textContent = data.pendingAuth.userCode;
        document.getElementById('relayVerifyLink').href = data.pendingAuth.verificationUriComplete;
        var remain = Math.max(0, data.pendingAuth.expiresAt - Date.now());
        document.getElementById('relayPendingHint').textContent = remain > 0
          ? '请在浏览器中打开 oneNat 确认绑定（剩余 ' + relayFormatDuration(remain) + '）…'
          : '设备码已过期，请取消后重新生成';
      } else if (data.bound) {
        unboundForm.hidden = true; pendingBox.hidden = true; boundBox.hidden = false;
        document.getElementById('relayStatusDot').className = 'relay-dot ' + (RELAY_PHASE_DOT[t.phase] || '');
        var statusTxt = RELAY_PHASE_TEXT[t.phase] || t.phase;
        if (data.error || t.error) statusTxt += ' · ' + (data.error || t.error);
        document.getElementById('relayStatusText').textContent = statusTxt;
        var accBadge = document.getElementById('relayAccountBadge');
        accBadge.hidden = !data.owner;
        if (data.owner) accBadge.textContent = data.owner + ' · ' + data.deviceName;
        var verBadge = document.getElementById('relayClientVersion');
        verBadge.hidden = !t.releaseTag;
        if (t.releaseTag) verBadge.textContent = t.releaseTag;
        document.getElementById('relayPublicUrl').textContent = publicApiUrl || '等待隧道上线…';
        document.getElementById('relayCopyUrlBtn').disabled = !publicApiUrl;
        document.getElementById('relayLocalMapping').textContent = t.localPort ? ('→ 127.0.0.1:' + t.localPort) : '';
        document.getElementById('relayOpenConsoleBtn').href = data.serverUrl || data.defaultServerUrl;
        document.getElementById('relayReconnectBtn').hidden = !!t.running;
        document.getElementById('relayStopBtn').hidden = !t.running;
      } else {
        unboundForm.hidden = false; pendingBox.hidden = true; boundBox.hidden = true;
      }

      if (data.error && !data.bound) relayMsg(data.error);

      // 5. 客户端维护详情
      document.getElementById('relayClientInstall').textContent = t.installed ? '已安装' : '未安装（首次连接时自动下载）';
      document.getElementById('relayClientVerDetail').textContent = t.releaseTag || '—';
      document.getElementById('relayClientProcess').textContent = t.running && t.startedAt
        ? '已运行 ' + relayFormatDuration(Date.now() - t.startedAt) + ' · 自动重启 ' + (t.restarts || 0) + ' 次' : '未运行';
      document.getElementById('relayClientError').textContent = t.error || '—';
      document.getElementById('relayClientDownloadBtn').hidden = !!t.installed;
      document.getElementById('relayClientCheckBtn').hidden = !t.installed;
      document.getElementById('relayClientReinstallBtn').hidden = !t.installed;
      document.getElementById('relayClientUpgradeBtn').hidden = !t.installed || !RELAY_UPDATE || !RELAY_UPDATE.updateAvailable;

      renderRelayInstallProgress(t);
      updateRelayButtons();
      if (typeof renderCurl === 'function') renderCurl();
    }

    function updateRelayButtons() {
      var t = (RELAY_STATE && RELAY_STATE.tunnel) || {};
      var blocked = RELAY_BUSY || RELAY_INSTALL_ACTIVE || t.phase === 'installing';
      ['relayStartAuthBtn', 'relayReconnectBtn', 'relayStopBtn', 'relayUnbindBtn',
       'relayClientDownloadBtn', 'relayClientCheckBtn', 'relayClientUpgradeBtn', 'relayClientReinstallBtn']
        .forEach(function (id) { var el = document.getElementById(id); if (el) el.disabled = blocked; });
      var reinstall = document.getElementById('relayClientReinstallBtn');
      if (reinstall) reinstall.disabled = blocked || !!t.running;
    }

    function loadRelayStatus() {
      if (RELAY_STATE_REQ) return RELAY_STATE_REQ;
      RELAY_LAST_POLL = Date.now();
      RELAY_STATE_REQ = (async function () {
        try {
          var data = await relayApi('');
          renderRelay(data);
        } catch (err) {
          if (RELAY_BUSY || RELAY_INSTALL_ACTIVE) return;
          // 在远端未输入管理令牌时保持静默引导，不打断基础页
        }
      })().finally(function () { RELAY_STATE_REQ = null; });
      return RELAY_STATE_REQ;
    }

    async function startRelayDeviceAuth(event) {
      if (event) event.preventDefault();
      if (RELAY_BUSY) return;
      RELAY_BUSY = true; relayMsg(''); updateRelayButtons();
      try {
        var serverUrl = document.getElementById('relayServerUrl').value.trim();
        var name = document.getElementById('relayDeviceName').value.trim();
        await relayApi('/device/start', { serverUrl: serverUrl, name: name });
        await loadRelayStatus();
      } catch (err) {
        relayMsg(err.message || '获取设备码失败');
      } finally {
        RELAY_BUSY = false; updateRelayButtons();
      }
    }

    async function cancelRelayDeviceAuth() {
      try {
        await relayApi('/device/cancel', {});
        relayMsg('');
        await loadRelayStatus();
      } catch (err) { relayMsg(err.message); }
    }

    async function reconnectRelay() {
      if (RELAY_BUSY) return;
      RELAY_BUSY = true; relayMsg('正在重新建立 oneNat 隧道…'); updateRelayButtons();
      try {
        await relayApi('/start', {});
        relayMsg('');
        toast('oneNat Relay 已连接');
        await loadRelayStatus();
        if (AUTHED) loadService();
      } catch (err) { relayMsg(err.message); }
      finally { RELAY_BUSY = false; updateRelayButtons(); }
    }

    async function stopRelay() {
      if (RELAY_BUSY) return;
      RELAY_BUSY = true; relayMsg(''); updateRelayButtons();
      try {
        await relayApi('/stop', {});
        toast('已暂停 oneNat 连接');
        await loadRelayStatus();
      } catch (err) { relayMsg(err.message); }
      finally { RELAY_BUSY = false; updateRelayButtons(); }
    }

    async function unbindRelay() {
      if (RELAY_BUSY) return;
      if (!confirm('确定解除与 oneNat 的绑定？将断开公网隧道并吊销本机自动托管的 Relay 访问密钥。')) return;
      RELAY_BUSY = true; relayMsg(''); updateRelayButtons();
      try {
        await relayApi('/unbind', {});
        toast('已解除 oneNat 绑定');
        await loadRelayStatus();
        if (AUTHED) boot();
      } catch (err) { relayMsg(err.message); }
      finally { RELAY_BUSY = false; updateRelayButtons(); }
    }

    async function copyRelayApiUrl() {
      var url = currentRelayApiUrl();
      if (!url) {
        var t = (RELAY_STATE && RELAY_STATE.tunnel) || {};
        url = formatRelayApiUrl(t.origin || t.publicUrl || '');
      }
      if (!url) return;
      try { await writeClipboard(url); toast('已复制公网 API 地址'); } catch (_) { toast('复制失败'); }
    }

    async function copyRelayUserCode() {
      var code = RELAY_STATE && RELAY_STATE.pendingAuth && RELAY_STATE.pendingAuth.userCode;
      if (!code) return;
      try { await writeClipboard(code); toast('已复制设备码：' + code); } catch (_) { toast('复制失败'); }
    }

    async function installRelayClient(force) {
      if (RELAY_BUSY) return;
      RELAY_BUSY = true; relayMsg('正在下载 oneNat 客户端…'); updateRelayButtons();
      try {
        var data = await relayApi('/client/install', { force: !!force });
        toast(data.noop ? (data.message || '客户端已安装') : '客户端安装完成');
        relayMsg('');
        await loadRelayStatus();
      } catch (err) { relayMsg(err.message); }
      finally { RELAY_BUSY = false; updateRelayButtons(); }
    }

    async function checkRelayClientUpdate() {
      if (RELAY_BUSY) return;
      RELAY_BUSY = true; updateRelayButtons();
      document.getElementById('relayUpdateInfo').textContent = '正在检查更新…';
      try {
        var data = await relayApi('/client/update');
        RELAY_UPDATE = data;
        var info = document.getElementById('relayUpdateInfo');
        var up = document.getElementById('relayClientUpgradeBtn');
        if (!data.installed) { info.textContent = '客户端尚未安装，最新版本 ' + data.latest; up.hidden = true; }
        else if (data.updateAvailable) { info.textContent = '发现新版本：' + data.current + ' → ' + data.latest; up.textContent = '升级到 ' + data.latest; up.hidden = false; }
        else { info.textContent = '已是最新版本 ' + data.current; up.hidden = true; }
      } catch (err) { document.getElementById('relayUpdateInfo').textContent = err.message; }
      finally { RELAY_BUSY = false; updateRelayButtons(); }
    }

    async function upgradeRelayClient(force) {
      if (RELAY_BUSY) return;
      if (!(RELAY_STATE && RELAY_STATE.tunnel && RELAY_STATE.tunnel.configured)) return installRelayClient(force);
      RELAY_BUSY = true; relayMsg('正在更新 oneNat 客户端…'); updateRelayButtons();
      try {
        var data = await relayApi('/client/upgrade', { force: !!force });
        toast(data.noop ? (data.message || '已是最新版本') : '客户端已更新');
        relayMsg(''); RELAY_UPDATE = null;
        await loadRelayStatus();
      } catch (err) { relayMsg(err.message); }
      finally { RELAY_BUSY = false; updateRelayButtons(); }
    }

    async function loadRelayLogs() {
      try {
        var data = await relayApi('/client/logs');
        document.getElementById('relayLogs').textContent = (data.lines && data.lines.length) ? data.lines.join('\n') : '暂无日志';
      } catch (_) {}
    }

    function onRelayDetailsToggle(el) {
      clearInterval(RELAY_LOGS_TIMER); RELAY_LOGS_TIMER = 0;
      if (el && el.open) {
        loadRelayLogs();
        RELAY_LOGS_TIMER = setInterval(function () { if (!RELAY_BUSY) loadRelayLogs(); }, 5000);
      }
    }

    function startRelayPoller() {
      clearInterval(RELAY_POLL_TIMER);
      RELAY_POLL_TIMER = setInterval(function () {
        var fast = RELAY_BUSY || RELAY_INSTALL_ACTIVE
          || (RELAY_STATE && (RELAY_STATE.pendingAuth || (RELAY_STATE.tunnel && RELAY_STATE.tunnel.phase === 'connecting')));
        if (fast || Date.now() - RELAY_LAST_POLL >= 15000) loadRelayStatus();
      }, 1500);
    }

    window.addEventListener('pagehide', function () {
      clearInterval(RELAY_POLL_TIMER);
      clearInterval(RELAY_LOGS_TIMER);
      RELAY_SETUP_TOKEN = '';
    });
`;
//# sourceMappingURL=onenat-relay-page.js.map