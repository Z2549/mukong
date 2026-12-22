/**
 * 被控目标选择与 state 构造（纯函数）。
 * 在多个标签页 / iframe 的视频里选出一个“当前受控视频”，并生成与安卓 MediaState.parse 匹配的 state。
 */
import { clamp, round3 } from './protocol.js';

/** 支持能力：纯扩展直接操作 <video>，全部开启（含音量调节）。 */
export const SUPPORTS = Object.freeze({
  seekRel: true,
  seekAbs: true,
  prevNext: true,
  timeline: true,
  volume: true,
});

/** 能看到的、尺寸像播放器的视频才算候选。 */
export function isCandidate(v) {
  if (!v || typeof v !== 'object') return false;
  const w = Number(v.width);
  const h = Number(v.height);
  if (!Number.isFinite(w) || !Number.isFinite(h)) return false;
  if (w < 80 || h < 45) return false;
  if (v.visible === false) return false;
  return true;
}

export function videoKey(v) {
  return `${v.tabId}:${v.frameId}:${v.uid}`;
}

/**
 * @param {Array} frames [{tabId, frameId, tabActive, pageTitle, href, updatedAt, videos:[{uid, paused, duration, position, width, height, visible, title}]}]
 * @param {string|null} lastTargetKey
 * @returns {object|null} 选中的视频（带 tabId/frameId/tabActive 等上下文）
 */
export function pickTarget(frames, lastTargetKey) {
  const candidates = [];
  for (const f of frames || []) {
    for (const v of f.videos || []) {
      if (!isCandidate(v)) continue;
      candidates.push({
        ...v,
        tabId: f.tabId,
        frameId: f.frameId,
        tabActive: !!f.tabActive,
        pageTitle: f.pageTitle || '',
        href: f.href || '',
        frameUpdatedAt: f.updatedAt || 0,
      });
    }
  }
  if (!candidates.length) return null;

  const area = (c) => Number(c.width) * Number(c.height);
  const playing = candidates.filter((c) => c.paused === false);
  // 有视频在播放时只在播放中的视频里挑；都暂停（或状态未知）则全部参与
  const pool = playing.length ? playing : candidates;

  // 1) 当前激活标签页里的候选优先（同页多个视频取画面最大的）
  const active = pool.filter((c) => c.tabActive);
  if (active.length) return active.sort((a, b) => area(b) - area(a))[0];

  // 2) 否则保持上次受控目标（避免多个后台标签页同时播放时来回跳）
  if (lastTargetKey) {
    const last = pool.find((c) => videoKey(c) === lastTargetKey);
    if (last) return last;
  }

  // 3) 再按面积最大
  return pool.sort((a, b) => area(b) - area(a))[0];
}

function clampNum(v) {
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function hostOf(href) {
  try {
    return new URL(href).hostname || '';
  } catch {
    return '';
  }
}

/**
 * 构造协议 state（与安卓 MediaState.parse 的字段一一对应）。
 * 无视频时 hasMedia=false，paused 为 null。
 */
export function buildState({ target, frames, rev = 0, now = Date.now(), tabTitle = '' }) {
  const supports = { ...SUPPORTS };
  if (!target) {
    return {
      source: 'extension',
      sourceLabel: '浏览器扩展',
      title: '',
      detail: '',
      hasMedia: false,
      paused: null,
      duration: 0,
      position: 0,
      volume: null,
      supports,
      rev,
      serverTime: now,
    };
  }

  const topFrame = (frames || []).find((f) => f.tabId === target.tabId && f.frameId === 0);
  const title = String(tabTitle || topFrame?.pageTitle || target.pageTitle || '').trim().slice(0, 120) || '浏览器视频';
  const detail = hostOf(target.href) || hostOf(topFrame?.href || '') || '网页视频';
  const duration = clampNum(Number(target.duration));
  const position = Math.min(clampNum(Number(target.position)), duration > 0 ? duration : Number.MAX_SAFE_INTEGER);
  const paused = typeof target.paused === 'boolean' ? target.paused : null;
  const volume =
    typeof target.volume === 'number' && Number.isFinite(target.volume)
      ? Math.round(clamp(target.volume, 0, 100))
      : null;

  return {
    source: 'extension',
    sourceLabel: '浏览器扩展',
    title,
    detail,
    hasMedia: true,
    paused,
    duration: round3(duration),
    position: round3(position),
    volume,
    supports,
    rev,
    serverTime: now,
  };
}
