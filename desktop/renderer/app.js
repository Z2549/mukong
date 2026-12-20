if (!/Mac/i.test(navigator.platform || navigator.userAgent)) document.documentElement.classList.add('win');

'use strict';

const $ = (id) => document.getElementById(id);
const api = window.mukong;

let lastSnap = null;
let baseline = { serverTime: -1, perf: 0 };
let pollBusy = false;
let logsSignature = '';
let permSignature = '';
let toastTimer = null;
let copyTimer = null;
let launching = false;

function fmtTime(value) {
  const sec = Number(value);
  if (!Number.isFinite(sec) || sec < 0) return '--:--';
  const total = Math.floor(sec + 1e-6);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function clock(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function setText(el, text) {
  const next = text == null ? '' : String(text);
  if (el.textContent !== next) el.textContent = next;
}

function setTone(el, tone) {
  el.classList.remove('tone-green', 'tone-amber', 'tone-red', 'tone-teal');
  if (tone) el.classList.add('tone-' + tone);
}

function toast(message, tone = '') {
  const el = $('toast');
  el.textContent = message;
  el.className = 'toast show' + (tone ? ' ' + tone : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.className = 'toast';
  }, 2800);
}

function makeSvgUse(symbol) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'ico');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', symbol);
  svg.appendChild(use);
  return svg;
}

function makeButton(label, className, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = label;
  btn.addEventListener('click', onClick);
  return btn;
}

/* ── 轮询快照 ─────────────────────────── */

async function poll() {
  if (pollBusy) return;
  pollBusy = true;
  try {
    const snap = await api.snapshot();
    if (snap) {
      lastSnap = snap;
      render(snap);
    }
  } catch (error) {
    setText($('topServiceText'), '主进程通信异常');
    $('topServiceDot').className = 'service-dot err';
  } finally {
    pollBusy = false;
  }
}

function render(snap) {
  renderTop(snap);
  renderHero(snap);
  renderNow(snap);
  renderAdapters(snap);
  renderSteps(snap);
  renderPermission(snap);
  renderLogs(snap);
  tickProgress();
}

function renderTop(snap) {
  setText($('versionText'), 'v' + (snap.version || '1.0.0'));
  const dot = $('topServiceDot');
  if (snap.error && !snap.running) {
    dot.className = 'service-dot err';
    setText($('topServiceText'), '被控端启动失败');
  } else if (snap.running) {
    dot.className = 'service-dot ok';
    setText($('topServiceText'), `服务运行中 · 端口 ${snap.port}`);
  } else {
    dot.className = 'service-dot warn';
    setText($('topServiceText'), '正在启动被控端…');
  }
}

function renderHero(snap) {
  const card = $('heroCard');
  const badge = $('heroBadge');
  const badgeText = $('heroBadgeText');
  const failed = !!snap.error && !snap.running;
  const clients = Array.isArray(snap.clients) ? snap.clients : [];
  const connected = clients.length > 0;
  card.classList.toggle('connected', connected && !failed);
  card.classList.toggle('error', failed);

  badge.classList.remove('ready', 'connecting', 'error');
  if (failed) {
    badge.classList.add('error');
    setText(badgeText, '启动失败');
    setText($('heroStatus'), '被控端启动失败');
    setText($('heroSub'), `${snap.error}。请检查端口是否被其他程序占用，然后重试。`);
  } else if (connected) {
    badge.classList.add('ready');
    setText(badgeText, `已连接 ${clients.length} 台`);
    setText($('heroStatus'), '手机已连接');
    setText($('heroSub'), '在手机幕控 App 上开始盲操：超大按钮、整条进度拖动、触觉与语音反馈。');
  } else if (snap.running) {
    badge.classList.add('ready');
    setText(badgeText, '等待连接');
    setText($('heroStatus'), '等待手机连接');
    setText($('heroSub'), '让手机和电脑连接同一个 Wi-Fi，打开幕控 App 会自动发现这台电脑；也可以手动输入下方地址。');
  } else {
    badge.classList.add('connecting');
    setText(badgeText, '启动中');
    setText($('heroStatus'), '正在启动被控端…');
    setText($('heroSub'), '正在打开局域网发现与控制通道，请稍候。');
  }

  const urls = Array.isArray(snap.urls) ? snap.urls : [];
  const showAddress = !failed;
  $('heroAddressRow').hidden = !showAddress;
  $('altAddresses').hidden = true;
  $('retryBtn').hidden = !failed;

  if (showAddress) {
    const primary = urls[0] || (snap.running ? `端口 ${snap.port}` : '—');
    setText($('primaryUrl'), primary);
    $('copyBtn').disabled = !urls.length;
    const alt = urls.slice(1, 4);
    const altBox = $('altAddresses');
    altBox.replaceChildren();
    if (alt.length) {
      alt.forEach((u) => {
        const s = document.createElement('span');
        s.className = 'alt-pill';
        s.textContent = u;
        altBox.appendChild(s);
      });
      altBox.hidden = false;
    }
  }

  const devicesBox = $('heroDevices');
  devicesBox.replaceChildren();
  if (connected && !failed) {
    clients.slice(0, 3).forEach((c) => {
      const pill = document.createElement('span');
      pill.className = 'device-pill';
      pill.appendChild(makeSvgUse('#i-phone'));
      const name = document.createElement('span');
      name.textContent = c.name || '安卓设备';
      pill.appendChild(name);
      if (c.remote) {
        const ip = document.createElement('span');
        ip.className = 'dev-ip';
        ip.textContent = c.remote;
        pill.appendChild(ip);
      }
      devicesBox.appendChild(pill);
    });
    if (clients.length > 3) {
      const more = document.createElement('span');
      more.className = 'alt-pill';
      more.textContent = `+${clients.length - 3}`;
      devicesBox.appendChild(more);
    }
    devicesBox.hidden = false;
  } else {
    devicesBox.hidden = true;
  }
}

/* ── 当前受控 ─────────────────────────── */

function renderNow(snap) {
  const st = snap.state;
  const source = st ? st.source || 'none' : 'none';
  const badge = $('sourceBadge');
  badge.className = 'source-badge src-' + source;
  setText($('sourceBadgeText'), st && st.sourceLabel ? st.sourceLabel : '正在探测…');

  const iconWrap = $('nowIcon');
  const iconUse = $('nowIconUse');
  iconWrap.classList.remove('playing', 'paused');
  let icon = '#i-play';
  if (st && st.hasMedia) {
    if (source === 'keys') {
      if (st.paused === true) {
        icon = '#i-play';
        iconWrap.classList.add('paused');
      } else if (st.paused === false) {
        icon = '#i-pause';
        iconWrap.classList.add('playing');
      }
    } else if (st.paused === false) {
      icon = '#i-pause';
      iconWrap.classList.add('playing');
    } else if (st.paused === true) {
      icon = '#i-play';
      iconWrap.classList.add('paused');
    }
  }
  iconUse.setAttribute('href', icon);

  let title = '正在探测受控目标…';
  let detail = '支持浏览器 HTML5 视频、mpv、VLC 与键盘回退';
  if (snap.error && !snap.running) {
    title = '等待被控端启动';
    detail = snap.error;
  } else if (st) {
    if (st.hasMedia) {
      title = st.title || '正在播放';
      detail = st.detail || st.sourceLabel || '';
    } else {
      title = st.title || st.sourceLabel || '暂无可控制的视频';
      detail = st.idleReason || st.detail || '打开视频后会自动切换受控方式';
    }
  }
  setText($('nowTitle'), title);
  setText($('nowDetail'), detail);

  const supports = (st && st.supports) || {};
  const timeline = !!(st && st.hasMedia && supports.timeline && st.duration > 0);
  const progress = $('progressBar');
  progress.classList.toggle('relative', !timeline);
  progress.classList.toggle('unknown', !timeline);
  if (!timeline) {
    setText($('nowPos'), st && st.hasMedia ? '—' : '--:--');
    setText($('nowDur'), st && st.hasMedia ? '—' : '--:--');
    $('progressFill').style.width = '0%';
  } else {
    setText($('nowDur'), fmtTime(st.duration));
  }

  const chips = $('nowChips');
  chips.replaceChildren();
  const addChip = (text, hot = false) => {
    const c = document.createElement('span');
    c.className = 'chip' + (hot ? ' hot' : '');
    c.textContent = text;
    chips.appendChild(c);
  };
  let hint = '';
  if (st && st.hasMedia) {
    if (source === 'keys') {
      addChip('相对快进快退', true);
      addChip('媒体键 / 快捷键');
      hint = '键盘回退不读取真实进度，手机端进度区变为左右拖动相对快进/快退';
    } else {
      addChip('进度条精准定位', true);
      if (supports.prevNext) addChip('支持切集');
      else {
        addChip('切集回退媒体键');
        hint = '上一集 / 下一集通过系统媒体键发送，是否生效取决于网页播放器';
      }
    }
  } else if (st && st.idleReason) {
    hint = st.idleReason;
  } else if (snap.error) {
    hint = snap.error;
  }
  setText($('nowHint'), hint);

  if (st && st.serverTime !== baseline.serverTime) {
    baseline = { serverTime: st.serverTime || Date.now(), perf: performance.now() };
  }
}

function tickProgress() {
  const snap = lastSnap;
  if (!snap || !snap.state) return;
  const st = snap.state;
  const supports = st.supports || {};
  if (!st.hasMedia || !supports.timeline || !(st.duration > 0)) return;
  let pos = Number(st.position) || 0;
  if (st.paused === false) {
    pos += (performance.now() - baseline.perf) / 1000;
  }
  pos = Math.max(0, Math.min(st.duration, pos));
  setText($('nowPos'), fmtTime(pos));
  const pct = Math.max(0, Math.min(100, (pos / st.duration) * 100));
  $('progressFill').style.width = pct.toFixed(2) + '%';
}

/* ── 受控引擎 ─────────────────────────── */

function updateAdapter(id, tone, statusText, subText, active) {
  setTone($('dot-' + id), tone);
  const status = $('status-' + id);
  setTone(status, tone);
  setText(status, statusText);
  if (subText != null) setText($('sub-' + id), subText);
  const tag = $('active-' + id);
  if (tag) tag.hidden = !active;
}

function renderAdapters(snap) {
  const eng = snap.engine;
  if (!eng) {
    ['cdp', 'mpv', 'vlc', 'keys'].forEach((id) => updateAdapter(id, '', '等待启动', null, false));
    return;
  }
  const cdp = eng.cdp || {};
  const browser = snap.browser || {};
  const sel = eng.selection;
  if (!snap.running) {
    updateAdapter('cdp', '', '未就绪', '等待被控端启动', false);
    updateAdapter('mpv', '', '未就绪', null, false);
    updateAdapter('vlc', '', '未就绪', null, false);
    updateAdapter('keys', '', '未就绪', null, false);
    return;
  }

  if (!browser.installed && !cdp.endpointReachable) {
    updateAdapter('cdp', 'red', '未找到浏览器', '请先安装 Chrome / Edge / Brave 等 Chromium 浏览器', sel === 'cdp');
  } else if (cdp.endpointReachable && cdp.active) {
    updateAdapter(
      'cdp',
      'green',
      '已发现视频',
      `${cdp.browserName || browser.name || 'Chrome'} · 调试端口 ${cdp.debugPort || snap.cdpPort} · ${cdp.videoCount || 1} 个视频页`,
      sel === 'cdp'
    );
  } else if (cdp.endpointReachable) {
    updateAdapter(
      'cdp',
      'amber',
      '已连接 · 等待视频',
      `${cdp.browserName || browser.name || 'Chrome'} · 调试端口 ${cdp.debugPort || snap.cdpPort} · 当前页没有视频`,
      sel === 'cdp'
    );
  } else {
    updateAdapter(
      'cdp',
      '',
      '未启动',
      browser.installed ? `${browser.name} · 用右侧按钮打开独立受控窗口` : '未找到 Chromium 浏览器',
      sel === 'cdp'
    );
  }

  const mpv = eng.mpv || {};
  if (mpv.connected && mpv.active) {
    updateAdapter('mpv', 'green', '已连接 · 播放中', `IPC：${mpv.socketPath}`, sel === 'mpv');
  } else if (mpv.connected) {
    updateAdapter('mpv', 'amber', '已连接 · 空闲', `IPC：${mpv.socketPath}`, sel === 'mpv');
  } else {
    updateAdapter('mpv', '', '未检测到', '未发现 IPC 套接字（可用 MPV_IPC 环境变量指定）', false);
  }

  const vlc = eng.vlc || {};
  if (vlc.available && vlc.active) {
    updateAdapter('vlc', 'green', '已连接 · 播放中', `${vlc.url} · HTTP 接口`, sel === 'vlc');
  } else if (vlc.available) {
    updateAdapter('vlc', 'amber', '已连接 · 空闲', `${vlc.url} · HTTP 接口`, sel === 'vlc');
  } else {
    updateAdapter('vlc', '', '未开启', `${vlc.url || 'http://127.0.0.1:8080'} · 可用 vlc --extraintf http 开启`, false);
  }

  const kb = eng.keyboard || {};
  const front = eng.frontmost || {};
  const granted = !!(snap.trust && snap.trust.granted);
  const keyActive = sel === 'keys' && snap.state && snap.state.source === 'keys';
  if (kb.ready && granted) {
    updateAdapter('keys', 'green', `可用 · ${kb.profileLabel}`, `${kb.label} · 前台：${front.name || '未知应用'}`, keyActive);
  } else if (kb.ready && !granted) {
    updateAdapter('keys', 'amber', '需要辅助功能权限', `前台：${front.name || '未知应用'} · 授权后可发送快捷键`, keyActive);
  } else {
    updateAdapter('keys', 'red', '不可用', kb.lastError || '按键辅助未就绪', false);
  }
}

/* ── 三步开始 ─────────────────────────── */

function renderSteps(snap) {
  const browser = snap.browser || {};
  const btn = $('launchBrowserBtn');
  const text = $('launchBrowserText');
  const running = !!browser.controlledRunning;
  $('browserRunPill').hidden = !running;

  if (launching) setText(text, '正在打开受控浏览器…');
  else if (running) setText(text, '再次打开受控浏览器');
  else setText(text, '打开受控浏览器');

  btn.disabled = launching || !snap.running || (!browser.installed && !running);

  const note = $('browserNote');
  note.classList.remove('warn', 'ok');
  if (launching) {
    setText(note, '正在启动独立受控窗口，请稍候…');
  } else if (!snap.running) {
    setText(note, '被控端尚未就绪，暂时无法打开受控浏览器。');
    note.classList.add('warn');
  } else if (!browser.installed && !running) {
    setText(note, '没有找到 Chrome / Edge / Brave 等 Chromium 浏览器，请先安装其中一个。');
    note.classList.add('warn');
  } else if (running) {
    const friendly = (snap.engine && snap.engine.cdp && snap.engine.cdp.browserName) || browser.name || 'Chrome';
    setText(note, `已连接 ${friendly} · 调试端口 ${snap.cdpPort} · 首次使用请在这个独立窗口里登录视频网站。`);
    note.classList.add('ok');
  } else {
    setText(note, `将打开 ${browser.name || 'Chrome'} 独立窗口（调试端口 ${snap.cdpPort}），首次使用需在该窗口登录视频网站。`);
  }
}

/* ── 权限卡 ───────────────────────────── */

function renderPermission(snap) {
  const granted = !!(snap.trust && snap.trust.granted);
  const sig = `${snap.platform}|${granted ? '1' : '0'}|${snap.running ? '1' : '0'}`;
  if (sig === permSignature) return;
  permSignature = sig;

  const card = $('permissionCard');
  const actions = $('permActions');
  actions.replaceChildren();
  card.classList.remove('ok', 'warn');

  if (snap.platform === 'win32' || snap.platform === 'windows') {
    card.classList.add('ok');
    setText($('permTitle'), '无需额外系统权限');
    setText($('permDesc'), 'Windows 可直接发送按键与媒体键；若播放器以管理员身份运行，请同样以管理员身份启动幕控。');
    return;
  }

  if (snap.platform !== 'macos' && snap.platform !== 'darwin') {
    setText($('permTitle'), '系统按键辅助');
    setText($('permDesc'), '当前系统仅支持浏览器精准模式（如已连接受控浏览器）。');
    return;
  }

  if (granted) {
    card.classList.add('ok');
    setText($('permTitle'), '辅助功能已授权');
    setText($('permDesc'), '可以向播放器发送媒体键与快捷键；浏览器精准模式不依赖此权限。');
    return;
  }

  card.classList.add('warn');
  setText($('permTitle'), '需要辅助功能权限');
  setText($('permDesc'), '键盘回退与网页切集需要向播放器发送按键。授权一次后立即生效，无需重启。');
  actions.appendChild(
    makeButton('请求授权', 'mini-btn primary', async () => {
      try {
        await api.requestAccessibility();
        await api.openAccessibilitySettings();
        toast('请在弹出的“系统设置 → 隐私与安全性 → 辅助功能”中打开幕控', 'warn');
        poll();
      } catch (error) {
        toast('无法请求权限：' + error.message, 'error');
      }
    })
  );
  actions.appendChild(
    makeButton('系统设置', 'mini-btn', async () => {
      try {
        await api.openAccessibilitySettings();
        toast('已打开“辅助功能”设置，请为幕控打开开关', '');
      } catch (error) {
        toast('无法打开系统设置：' + error.message, 'error');
      }
    })
  );
}

/* ── 活动日志 ─────────────────────────── */

function renderLogs(snap) {
  const logs = Array.isArray(snap.logs) ? snap.logs : [];
  const last = logs[logs.length - 1];
  const sig = `${logs.length}|${last ? last.ts : 0}|${last ? last.text : ''}`;
  setText($('logCount'), `${logs.length} 条`);
  if (sig === logsSignature) return;
  logsSignature = sig;
  const list = $('logList');
  list.replaceChildren();
  if (!logs.length) {
    const empty = document.createElement('div');
    empty.className = 'log-empty';
    empty.textContent = '暂无活动，等待被控端启动…';
    list.appendChild(empty);
    return;
  }
  logs.forEach((entry) => {
    const item = document.createElement('div');
    item.className = 'log-item lv-' + (entry.level || 'info');
    const t = document.createElement('span');
    t.className = 'log-time';
    t.textContent = clock(entry.ts);
    const dot = document.createElement('span');
    dot.className = 'log-dot';
    const txt = document.createElement('span');
    txt.className = 'log-text';
    txt.textContent = entry.text;
    item.append(t, dot, txt);
    list.appendChild(item);
  });
  requestAnimationFrame(() => {
    list.scrollTop = list.scrollHeight;
  });
}

/* ── 交互 ─────────────────────────────── */

function bindEvents() {
  $('copyBtn').addEventListener('click', async () => {
    const url = lastSnap && lastSnap.urls && lastSnap.urls[0];
    if (!url) return;
    try {
      await api.copyText(url);
      const btn = $('copyBtn');
      btn.classList.add('copied');
      setText($('copyBtnText'), '已复制');
      btn.querySelector('use').setAttribute('href', '#i-check');
      toast(`已复制连接地址 ${url}`, 'ok');
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        btn.classList.remove('copied');
        setText($('copyBtnText'), '复制');
        btn.querySelector('use').setAttribute('href', '#i-copy');
      }, 1600);
    } catch (error) {
      toast('复制失败：' + error.message, 'error');
    }
  });

  $('retryBtn').addEventListener('click', async () => {
    try {
      toast('正在重新启动被控端…', '');
      const snap = await api.restart();
      if (snap) {
        lastSnap = snap;
        render(snap);
      }
      if (snap && snap.error) toast('仍然启动失败：' + snap.error, 'error');
      else toast('被控端已重新启动', 'ok');
    } catch (error) {
      toast('重启失败：' + error.message, 'error');
    }
  });

  $('launchBrowserBtn').addEventListener('click', async () => {
    if (launching) return;
    launching = true;
    renderSteps(lastSnap || { browser: {}, running: false });
    try {
      const res = await api.launchBrowser();
      launching = false;
      toast(res.message || (res.ok ? '已打开受控浏览器' : '无法打开受控浏览器'), res.ok ? 'ok' : 'error');
      poll();
    } catch (error) {
      launching = false;
      toast('无法打开受控浏览器：' + error.message, 'error');
      poll();
    }
  });
}

bindEvents();
poll();
setInterval(poll, 480);
setInterval(tickProgress, 200);
