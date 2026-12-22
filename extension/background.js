/**
 * 幕控扩展 · 后台 Service Worker（MV3）。
 * 连接拓扑（纯扩展模式）：手机端监听 ws://<手机IP>:8765/ws，扩展作为客户端反向连接手机。
 * 职责：维护与手机的 WebSocket（自动重连、心跳）、汇总各标签页/iframe 上报的视频快照、
 * 选择“当前受控视频”并推送 state、执行手机下发的 cmd 并回 ack。
 */
import { APP_VERSION, formatTime, normalizeAction, parseServerAddress } from './lib/protocol.js';
import { buildState, pickTarget, videoKey } from './lib/engine.js';

const ALARM_NAME = 'mk-keepalive';
const FRAME_STALE_MS = 8000;
const HEARTBEAT_MS = 14000;
const PONG_TIMEOUT_MS = 40000;
const MAX_LOGS = 40;

/** @type {Map<string, {tabId:number, frameId:number, href:string, pageTitle:string, videos:Array, updatedAt:number}>} */
const frames = new Map();
/** 快照表版本号：每次有帧新增/更新/删除就 +1，用于丢弃“await 期间已过时”的状态计算。 */
let framesVersion = 0;
const bumpFrames = () => {
  framesVersion += 1;
};
const logs = [];

let savedRaw = '';
/** @type {{host:string, port:number, url:string} | null} */
let config = null;

/** @type {WebSocket | null} */
let ws = null;
let gen = 0;
let reconnectTimer = null;
let backoff = 700;
let heartbeatTimer = null;
let lastPongAt = 0;

const status = {
  connected: false,
  connecting: false,
  error: '',
  serverName: '',
  serverPlatform: '',
  serverVersion: '',
  connectedAt: 0,
};

let rev = 0;
let lastTargetKey = null;
let lastState = null;
let lastStateSig = '';
let pushTimer = null;
let cmdChain = Promise.resolve();
let stateChain = Promise.resolve();
let pushing = false;
let pushWanted = false;
let pushForce = false;

/* ── 工具 ─────────────────────────────── */

const frameKey = (tabId, frameId) => `${tabId}:${frameId}`;

function browserLabel() {
  let ua = '';
  try {
    ua = navigator.userAgent || '';
  } catch {
    /* ignore */
  }
  if (/Edg\//i.test(ua)) return 'Edge 扩展';
  if (/OPR\//i.test(ua)) return 'Opera 扩展';
  if (/Chrome\//i.test(ua)) return 'Chrome 扩展';
  return '浏览器扩展';
}

function log(text, level = 'info') {
  logs.push({ t: Date.now(), text: String(text).slice(0, 160), level });
  if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
}

function sendRaw(obj) {
  if (!ws || ws.readyState !== 1) return false;
  try {
    ws.send(JSON.stringify(obj));
    return true;
  } catch {
    return false;
  }
}

function sanitizeVideos(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const v of list.slice(0, 12)) {
    if (!v || typeof v !== 'object') continue;
    const uid = String(v.uid || '').slice(0, 32);
    if (!uid) continue;
    const num = (x) => {
      const n = Number(x);
      return Number.isFinite(n) ? n : 0;
    };
    out.push({
      uid,
      paused: typeof v.paused === 'boolean' ? v.paused : null,
      duration: Math.max(0, num(v.duration)),
      position: Math.max(0, num(v.position)),
      volume:
        typeof v.volume === 'number' && Number.isFinite(v.volume)
          ? Math.min(100, Math.max(0, Math.round(v.volume)))
          : null,
      width: Math.max(0, num(v.width)),
      height: Math.max(0, num(v.height)),
      visible: v.visible !== false,
      ended: !!v.ended,
    });
  }
  return out;
}

function pruneFrames(now) {
  let removed = false;
  for (const [key, f] of frames) {
    if (now - f.updatedAt > FRAME_STALE_MS) {
      frames.delete(key);
      removed = true;
    }
  }
  if (removed) bumpFrames();
}

/* ── 快照与状态 ───────────────────────── */

function storeSnapshot(tabId, frameId, snap) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  const fid = typeof frameId === 'number' ? frameId : 0;
  const key = frameKey(tabId, fid);
  if (!snap || typeof snap !== 'object') {
    frames.delete(key);
    bumpFrames();
    schedulePushState();
    return;
  }
  const videos = sanitizeVideos(snap.videos);
  if (videos.length === 0) {
    frames.delete(key);
  } else {
    frames.set(key, {
      tabId,
      frameId: fid,
      href: String(snap.href || '').slice(0, 500),
      pageTitle: String(snap.pageTitle || '').slice(0, 160),
      videos,
      updatedAt: Date.now(),
    });
  }
  bumpFrames();
  schedulePushState();
}

function collectFrameList(activeTabId) {
  return [...frames.values()].map((f) => ({
    ...f,
    tabActive: activeTabId >= 0 && f.tabId === activeTabId,
  }));
}

async function composeAndMaybeSend(force) {
  const versionAtStart = framesVersion;
  pruneFrames(Date.now());
  let activeTabId = -1;
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    activeTabId = tabs && tabs[0] ? tabs[0].id : -1;
  } catch {
    /* ignore */
  }
  const list = collectFrameList(activeTabId);
  const target = pickTarget(list, lastTargetKey);
  // 顶层帧自带 document.title 时不必再查 tabs.get（少一次异步往返，状态推送更快）
  let tabTitle = target && target.frameId === 0 ? String(target.pageTitle || '') : '';
  if (target && !tabTitle) {
    try {
      const tab = await chrome.tabs.get(target.tabId);
      tabTitle = (tab && tab.title) || '';
    } catch {
      /* 标签页可能刚关闭 */
    }
  }
  const state = buildState({ target, frames: list, rev: 0, now: Date.now(), tabTitle });
  // 计算期间快照又被更新（例如刚执行完指令）：本次结果已过时，丢弃并重算，避免给手机发旧状态
  if (framesVersion !== versionAtStart) return 'retry';
  // 签名必须排除每次都变的 serverTime，否则去重永远失效，空闲时也会反复推全量状态
  const { serverTime: _serverTime, ...stable } = state;
  const sig = JSON.stringify(stable);
  if (!force && sig === lastStateSig) return 'same';
  lastStateSig = sig;
  state.rev = ++rev;
  lastState = state;
  if (status.connected && ws && ws.readyState === 1) {
    sendRaw({ type: 'state', state });
  }
  return 'sent';
}

/**
 * 合并状态推送：同一时刻最多只有一次 compose 在跑，期间来的多次请求合并成“跑完再补一次”
 * （force 取并集），避免多标签页/多帧同时上报时队列越积越旧、手机收到过期状态。
 */
function pushState(force) {
  if (force) pushForce = true;
  pushWanted = true;
  if (pushing) return stateChain;
  pushing = true;
  stateChain = (async () => {
    let retries = 0;
    try {
      while (pushWanted) {
        pushWanted = false;
        const f = pushForce;
        pushForce = false;
        const outcome = await composeAndMaybeSend(f);
        if (outcome === 'retry' && retries < 8) {
          retries += 1;
          if (f) pushForce = true;
          pushWanted = true;
        }
      }
    } catch {
      /* ignore */
    } finally {
      pushing = false;
    }
  })();
  return stateChain;
}

function schedulePushState(delay = 30) {
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    pushState(false);
  }, delay);
}

/* ── 指令 ─────────────────────────────── */

function sendAck(id, action, res) {
  sendRaw({
    type: 'ack',
    id,
    ok: !!res.ok,
    action,
    via: 'extension',
    boundary: !!res.boundary,
    message: String(res.message || '').slice(0, 80),
  });
}

function commandLabel(cmd) {
  switch (cmd.action) {
    case 'play_pause':
      return '播放/暂停';
    case 'seek_rel':
      return cmd.delta < 0 ? `快退 ${Math.abs(cmd.delta)} 秒` : `快进 ${cmd.delta} 秒`;
    case 'seek_abs':
      return `定位到 ${formatTime(cmd.position)}`;
    case 'prev':
      return '上一集';
    case 'next':
      return '下一集';
    case 'volume_abs':
      return `音量 ${Math.round(cmd.level)}%`;
    default:
      return cmd.action;
  }
}

async function runCommand(id, cmd) {
  // 与状态推送使用同一套“当前激活标签页优先”的选择规则，确保指令落在手机上正在显示的那个视频
  let activeTabId = -1;
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    activeTabId = tabs && tabs[0] ? tabs[0].id : -1;
  } catch {
    /* ignore */
  }
  const target = pickTarget(collectFrameList(activeTabId), lastTargetKey);
  let res = null;

  if (!target) {
    res = { ok: false, boundary: false, message: '当前页面没有可控制的视频' };
  } else {
    lastTargetKey = videoKey(target);
    try {
      const resp = await chrome.tabs.sendMessage(
        target.tabId,
        {
          type: 'mk-exec',
          reqId: id,
          action: cmd.action,
          delta: cmd.delta,
          position: cmd.position,
          level: cmd.level,
          uid: target.uid,
        },
        { frameId: target.frameId }
      );
      if (resp && typeof resp === 'object') res = resp;
      else res = { ok: false, boundary: false, message: '页面没有响应' };
    } catch {
      // 内容脚本失联：整页跳转触发的上下集仍按成功处理；其余清掉过期帧
      frames.delete(frameKey(target.tabId, target.frameId));
      bumpFrames();
      if (cmd.action === 'prev' || cmd.action === 'next') {
        res = { ok: true, boundary: false, message: '' };
      } else {
        res = { ok: false, boundary: false, message: '页面已关闭或刷新，请重试' };
      }
    }
  }

  if (res && res.snapshot) {
    // 命令执行后的即时快照（用于回推最新状态）
    const snap = res.snapshot;
    const videos = sanitizeVideos(snap.videos);
    if (target && typeof target.tabId === 'number') {
      const key = frameKey(target.tabId, target.frameId);
      if (videos.length > 0) {
        frames.set(key, {
          tabId: target.tabId,
          frameId: target.frameId,
          href: String(snap.href || '').slice(0, 500),
          pageTitle: String(snap.pageTitle || '').slice(0, 160),
          videos,
          updatedAt: Date.now(),
        });
        bumpFrames();
      }
    }
  }

  sendAck(id, cmd.action, res);
  const outcome = res.ok
    ? res.boundary
      ? `边界：${res.message || '到边界了'}`
      : res.message || '成功'
    : `失败：${res.message || '未知错误'}`;
  log(`手机指令：${commandLabel(cmd)} → ${outcome}`, res.ok && !res.boundary ? 'ok' : 'warn');
  pushState(true);
}

function onCommand(msg) {
  const id = typeof msg.id === 'string' ? msg.id.slice(0, 80) : '';
  const action = String(msg.action || '').slice(0, 24);
  const cmd = normalizeAction(msg);
  if (!cmd) {
    sendAck(id, action, { ok: false, boundary: false, message: '无效的命令格式' });
    log(`收到无效指令：${action || '空'}`, 'warn');
    return;
  }
  cmdChain = cmdChain
    .then(() => runCommand(id, cmd))
    .catch(() => {
      sendAck(id, cmd.action, { ok: false, boundary: false, message: '扩展内部错误' });
    });
}

/* ── 与手机的 WebSocket ───────────────── */

function detachAndCloseSocket() {
  const old = ws;
  ws = null;
  if (!old) return;
  old.onopen = null;
  old.onmessage = null;
  old.onerror = null;
  old.onclose = null;
  try {
    old.close();
  } catch {
    /* ignore */
  }
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function startHeartbeat() {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    if (!ws || ws.readyState !== 1) return;
    if (Date.now() - lastPongAt > PONG_TIMEOUT_MS) {
      log('手机端心跳超时，正在重连…', 'warn');
      const dead = ws;
      ws = null;
      try {
        dead.close();
      } catch {
        /* ignore */
      }
      handleSocketClosed(4000);
      return;
    }
    sendRaw({ type: 'ping', t: Date.now() });
  }, HEARTBEAT_MS);
}

function scheduleReconnect(myGen) {
  if (reconnectTimer || !config) return;
  if (myGen !== gen) return;
  const delay = backoff;
  backoff = Math.min(3000, Math.round(backoff * 1.5));
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (myGen !== gen || !config) return;
    openSocket(gen);
  }, delay);
}

function resetStatus() {
  status.connected = false;
  status.connecting = false;
  status.serverName = '';
  status.serverPlatform = '';
  status.serverVersion = '';
  status.connectedAt = 0;
}

function handleSocketClosed(code) {
  const wasConnected = status.connected;
  stopHeartbeat();
  ws = null;
  resetStatus();
  if (!config) return;
  if (wasConnected) {
    status.error = '';
    log(`与手机的连接已断开（${code || '网络中断'}），正在重连…`, 'warn');
  } else {
    status.error = '连不上手机：请确认手机「幕控」已打开扩展模式、地址正确，且与电脑在同一 Wi-Fi';
    log('连接失败，稍后自动重试', 'warn');
  }
  scheduleReconnect(gen);
}

function openSocket(myGen) {
  if (!config) return;
  const my = typeof myGen === 'number' ? myGen : gen;
  if (my !== gen) return;
  if (ws) return; // 已有一条连接在尝试或已打开
  status.connecting = true;
  let socket;
  try {
    socket = new WebSocket(config.url);
  } catch {
    status.connecting = false;
    status.error = '无法创建连接，请检查手机地址';
    scheduleReconnect(my);
    return;
  }
  ws = socket;
  socket.onopen = () => {
    if (my !== gen || ws !== socket) {
      try {
        socket.close();
      } catch {
        /* ignore */
      }
      return;
    }
    status.connecting = false;
    status.connected = true;
    status.error = '';
    status.connectedAt = Date.now();
    lastPongAt = Date.now();
    backoff = 700;
    log(`已连接手机 ${config.host}:${config.port}`);
    sendRaw({ type: 'hello', client: 'extension', version: APP_VERSION, name: browserLabel() });
    startHeartbeat();
  };
  socket.onmessage = (ev) => {
    if (my !== gen || ws !== socket) return;
    lastPongAt = Date.now();
    handleServerMessage(String(ev.data));
  };
  socket.onerror = () => {
    /* 浏览器随后会触发 onclose */
  };
  socket.onclose = (ev) => {
    if (my !== gen || ws !== socket) return;
    handleSocketClosed(ev && typeof ev.code === 'number' ? ev.code : 0);
  };
}

function handleServerMessage(raw) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }
  if (!msg || typeof msg !== 'object') return;
  switch (msg.type) {
    case 'welcome': {
      const srv = msg.server && typeof msg.server === 'object' ? msg.server : {};
      status.serverName = String(srv.name || '').slice(0, 60);
      status.serverPlatform = String(srv.platform || '').slice(0, 20);
      status.serverVersion = String(srv.version || '').slice(0, 20);
      log(`手机已确认：${status.serverName || '安卓手机'}`, 'ok');
      pushState(true);
      break;
    }
    case 'cmd':
      onCommand(msg);
      break;
    case 'pong':
      break;
    case 'error':
      log(`手机返回错误：${String(msg.message || msg.code || '').slice(0, 80)}`, 'warn');
      break;
    default:
      break;
  }
}

function restartConnection() {
  gen += 1;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  stopHeartbeat();
  detachAndCloseSocket();
  resetStatus();
  backoff = 700;
  status.error = '';

  if (!savedRaw.trim()) {
    return;
  }
  if (!config) {
    status.error = '地址格式不对，例如 192.168.1.23 或 192.168.1.23:8765';
    return;
  }
  openSocket(gen);
}

function applyConfig() {
  config = parseServerAddress(savedRaw);
  restartConnection();
}

/* ── 供弹窗查询的状态 ─────────────────── */

function buildStatusResponse() {
  schedulePushState(0);
  return {
    ok: true,
    version: APP_VERSION,
    browserName: browserLabel(),
    savedRaw,
    connected: status.connected,
    connecting: status.connecting,
    error: status.error,
    serverName: status.serverName,
    serverPlatform: status.serverPlatform,
    serverVersion: status.serverVersion,
    state: lastState,
    logs: logs.slice(-8),
  };
}

/* ── 初始化与事件 ─────────────────────── */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return undefined;

  if (msg.type === 'mk-snapshot') {
    if (sender && sender.tab && typeof sender.tab.id === 'number') {
      storeSnapshot(sender.tab.id, typeof sender.frameId === 'number' ? sender.frameId : 0, msg);
    }
    sendResponse({ ok: true });
    return undefined;
  }

  if (msg.type === 'mk-status') {
    sendResponse(buildStatusResponse());
    return undefined;
  }

  if (msg.type === 'mk-config') {
    const raw = String(msg.server ?? '')
      .trim()
      .slice(0, 120);
    if (raw && !parseServerAddress(raw)) {
      sendResponse({ ok: false, error: '地址格式不对，例如 192.168.1.23 或 192.168.1.23:8765' });
      return undefined;
    }
    const prev = savedRaw;
    chrome.storage.local
      .set({ server: raw })
      .then(() => {
        if (prev === raw) {
          savedRaw = raw;
          applyConfig();
        }
        sendResponse({ ok: true });
      })
      .catch(() => sendResponse({ ok: false, error: '保存失败，请重试' }));
    return true;
  }

  if (msg.type === 'mk-reconnect') {
    if (config) restartConnection();
    sendResponse({ ok: true });
    return undefined;
  }

  return undefined;
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.server) {
    savedRaw = String(changes.server.newValue || '');
    applyConfig();
  }
});

try {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
} catch {
  /* ignore */
}
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== ALARM_NAME) return;
  pruneFrames(Date.now());
  if (config && !ws && !reconnectTimer) openSocket(gen);
  if (ws && ws.readyState === 1) sendRaw({ type: 'ping', t: Date.now() });
});

try {
  chrome.tabs.onRemoved.addListener((tabId) => {
    let changed = false;
    for (const [key, f] of frames) {
      if (f.tabId === tabId) {
        frames.delete(key);
        changed = true;
      }
    }
    if (changed) {
      bumpFrames();
      schedulePushState(20);
    }
  });
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo && changeInfo.status === 'loading') {
      let changed = false;
      for (const [key, f] of frames) {
        if (f.tabId === tabId) {
          frames.delete(key);
          changed = true;
        }
      }
      if (changed) {
        bumpFrames();
        schedulePushState(20);
      }
    }
  });
} catch {
  /* ignore */
}

chrome.storage.local
  .get({ server: '' })
  .then((s) => {
    savedRaw = String((s && s.server) || '');
    applyConfig();
  })
  .catch(() => {});
