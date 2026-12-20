'use strict';

/**
 * 幕控局域网协议常量与消息编解码。仅依赖 Node / 浏览器通用能力，便于在测试与主进程复用。
 */

const PROTOCOL = Object.freeze({
  VERSION: 1,
  APP_VERSION: '1.0.0',
  APP_ID: 'mukong',
  HTTP_PORT: 8765,
  DISCOVERY_PORT: 8766,
  WS_PATH: '/ws',
  CDP_PORT: 9222,
  VLC_URL: 'http://127.0.0.1:8080',
  PLATFORM: 'mukong',
});

const DISCOVER_TYPE = 'discover';
const DEVICE_TYPE = 'device';

const ACTIONS = Object.freeze([
  'play_pause',
  'seek_rel',
  'seek_abs',
  'prev',
  'next',
]);

const ACTION_LABELS = Object.freeze({
  play_pause: '播放/暂停',
  seek_rel: '快进/快退',
  seek_abs: '定位',
  prev: '上一集',
  next: '下一集',
});

function encode(message) {
  return JSON.stringify(message);
}

function decode(raw) {
  if (typeof raw !== 'string' && !Buffer.isBuffer(raw)) return null;
  try {
    const value = JSON.parse(raw.toString());
    if (!value || typeof value !== 'object' || typeof value.type !== 'string') return null;
    return value;
  } catch {
    return null;
  }
}

function discoveryRequest() {
  return encode({ mukong: PROTOCOL.VERSION, type: DISCOVER_TYPE });
}

function isDiscoveryRequest(message) {
  return !!message && message.mukong === PROTOCOL.VERSION && message.type === DISCOVER_TYPE;
}

function deviceReply({ id, name, platform, port, version = PROTOCOL.APP_VERSION }) {
  return encode({
    mukong: PROTOCOL.VERSION,
    type: DEVICE_TYPE,
    id,
    name,
    platform,
    port,
    version,
  });
}

function isDeviceReply(message) {
  return (
    !!message &&
    message.mukong === PROTOCOL.VERSION &&
    message.type === DEVICE_TYPE &&
    typeof message.port === 'number' &&
    Number.isFinite(message.port)
  );
}

function isValidCommand(message) {
  if (!message || message.type !== 'cmd') return false;
  if (!ACTIONS.includes(message.action)) return false;
  if (message.action === 'seek_rel') {
    return typeof message.delta === 'number' && Number.isFinite(message.delta);
  }
  if (message.action === 'seek_abs') {
    return typeof message.position === 'number' && Number.isFinite(message.position);
  }
  return true;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/** 秒 → mm:ss 或 h:mm:ss */
function formatTime(seconds, { hours = 'auto' } = {}) {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  const total = Math.floor(seconds + 1e-6);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  if (h > 0 || hours === 'always') return `${h}:${mm}:${ss}`;
  return `${mm}:${ss}`;
}

module.exports = {
  PROTOCOL,
  DISCOVER_TYPE,
  DEVICE_TYPE,
  ACTIONS,
  ACTION_LABELS,
  encode,
  decode,
  discoveryRequest,
  isDiscoveryRequest,
  deviceReply,
  isDeviceReply,
  isValidCommand,
  clamp,
  formatTime,
};
