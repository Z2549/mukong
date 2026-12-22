/**
 * 幕控扩展模式协议工具（纯函数，Node 与扩展 Service Worker 共用）。
 * 对应安卓端 protocol/Protocol.kt，端口与动作保持一致。
 */

export const APP_VERSION = '2.0.0';
export const DEFAULT_PORT = 8765;
export const WS_PATH = '/ws';

export const ACTIONS = ['play_pause', 'seek_rel', 'seek_abs', 'prev', 'next', 'volume_abs'];

/**
 * 解析手机地址：`192.168.1.23`、`192.168.1.23:8765`、`my-phone.local`、`ws://192.168.1.23:8765/ws`。
 * 与安卓端 parseManualAddress 规则一致（IPv4 拒绝前导零、不支持 IPv6 字面量）。
 * @returns {{host:string, port:number, url:string} | null}
 */
export function parseServerAddress(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return null;
  s = s.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
  s = s.split('/')[0];
  if (!s) return null;
  if (s.startsWith('[')) return null; // 不支持 IPv6 字面量

  let host = s;
  let port = DEFAULT_PORT;
  const colons = (s.match(/:/g) || []).length;
  if (colons === 1) {
    const i = s.indexOf(':');
    host = s.slice(0, i);
    const portPart = s.slice(i + 1);
    if (!/^\d{1,5}$/.test(portPart)) return null;
    port = Number(portPart);
    if (port < 1 || port > 65535) return null;
  } else if (colons > 1) {
    return null;
  }
  if (!host || host.length > 253) return null;

  const ipv4 = host.split('.');
  if (ipv4.length === 4 && ipv4.every((p) => /^\d{1,3}$/.test(p))) {
    for (const part of ipv4) {
      const n = Number(part);
      if (n < 0 || n > 255) return null;
      if (part.length > 1 && part.startsWith('0')) return null;
    }
  } else {
    const labelRe = /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
    if (!host.split('.').every((l) => labelRe.test(l))) return null;
  }
  return { host, port, url: `ws://${host}:${port}${WS_PATH}` };
}

/**
 * 校验手机下发的 cmd，并归一化参数。
 * @returns {{action:string, delta?:number, position?:number, level?:number} | null}
 */
export function normalizeAction(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const action = String(msg.action || '');
  if (!ACTIONS.includes(action)) return null;
  if (action === 'seek_rel') {
    const delta = numericParam(msg.delta);
    if (delta === null) return null;
    return { action, delta };
  }
  if (action === 'seek_abs') {
    const position = numericParam(msg.position);
    if (position === null) return null;
    return { action, position };
  }
  if (action === 'volume_abs') {
    // 音量 0–100（百分比）；超出范围夹紧，非数值一律判为非法
    const level = numericParam(msg.level);
    if (level === null) return null;
    return { action, level: clamp(level, 0, 100) };
  }
  return { action };
}

/** 仅接受真正的数字或数字字符串；null / 空串 / 布尔 / 对象数组 / NaN / Infinity 一律拒绝。 */
function numericParam(v) {
  if (v === null || v === undefined || typeof v === 'boolean') return null;
  if (typeof v === 'object') return null; // Number([]) === 0、Number([5]) === 5，必须显式拒绝
  if (typeof v === 'string' && v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

export function round3(v) {
  return Math.round(Number(v) * 1000) / 1000;
}

/** 语音播报用的时间量（与安卓 speakTime 对应）：1 小时 2 分、2 分 15 秒、45 秒。 */
export function speakTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '未知时间';
  const total = Math.floor(seconds + 1e-6);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0 && m > 0) return `${h} 小时 ${m} 分`;
  if (h > 0) return `${h} 小时`;
  if (m > 0 && s > 0) return `${m} 分 ${s} 秒`;
  if (m > 0) return `${m} 分`;
  return `${s} 秒`;
}

/** mm:ss 或 h:mm:ss。 */
export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  const total = Math.floor(seconds + 1e-6);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}
