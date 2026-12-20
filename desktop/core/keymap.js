'use strict';

/**
 * 键盘 / 媒体键回退方案。
 *
 * 绑定格式：
 *   { kind: 'media', key: 'play' | 'next' | 'prev' }
 *   { kind: 'key', mac: { vk, flags }, win: { vk, flags } }
 *
 * mac.flags 直接使用 CGEventFlags 掩码（shift 0x20000 / ctrl 0x40000 / alt 0x80000 / cmd 0x100000）。
 * win.flags 是自定义位掩码（shift 1 / ctrl 2 / alt 4 / extended 8），由 Windows 辅助脚本翻译。
 */

const MAC_FLAGS = Object.freeze({
  shift: 0x20000,
  ctrl: 0x40000,
  alt: 0x80000,
  cmd: 0x100000,
});

const WIN_FLAGS = Object.freeze({
  shift: 1,
  ctrl: 2,
  alt: 4,
  extended: 8,
});

const MAC_VK = Object.freeze({
  left: 123,
  right: 124,
  space: 49,
  pageUp: 116,
  pageDown: 121,
  p: 35,
  n: 45,
});

const WIN_VK = Object.freeze({
  left: 0x25,
  right: 0x27,
  space: 0x20,
  pageUp: 0x21,
  pageDown: 0x22,
  p: 0x50,
  n: 0x4e,
});

function media(key) {
  return { kind: 'media', key };
}

function key(macVk, macFlags, winVk, winFlags) {
  return {
    kind: 'key',
    mac: { vk: macVk, flags: macFlags },
    win: { vk: winVk, flags: winFlags },
  };
}

const macArrowLeft = () => key(MAC_VK.left, 0, WIN_VK.left, WIN_FLAGS.extended);
const macArrowRight = () => key(MAC_VK.right, 0, WIN_VK.right, WIN_FLAGS.extended);
const space = () => key(MAC_VK.space, 0, WIN_VK.space, 0);

function profile(id, label, seekUnit, bindings) {
  return Object.freeze({
    id,
    label,
    seekUnit,
    bindings: Object.freeze(bindings),
  });
}

const PROFILES = Object.freeze({
  browser: profile('browser', '浏览器 / 网页视频', 5, {
    playPause: media('play'),
    seekBack: macArrowLeft(),
    seekFwd: macArrowRight(),
    prev: media('prev'),
    next: media('next'),
  }),
  generic: profile('generic', '通用播放器', 5, {
    playPause: media('play'),
    seekBack: macArrowLeft(),
    seekFwd: macArrowRight(),
    prev: media('prev'),
    next: media('next'),
  }),
  potplayer: profile('potplayer', 'PotPlayer', 5, {
    playPause: space(),
    seekBack: macArrowLeft(),
    seekFwd: macArrowRight(),
    prev: key(MAC_VK.pageUp, 0, WIN_VK.pageUp, WIN_FLAGS.extended),
    next: key(MAC_VK.pageDown, 0, WIN_VK.pageDown, WIN_FLAGS.extended),
  }),
  vlc: profile('vlc', 'VLC', 10, {
    playPause: space(),
    // VLC 默认“短跳”为 Alt/Option + 方向键 = 10 秒
    seekBack: key(MAC_VK.left, MAC_FLAGS.alt, WIN_VK.left, WIN_FLAGS.alt | WIN_FLAGS.extended),
    seekFwd: key(MAC_VK.right, MAC_FLAGS.alt, WIN_VK.right, WIN_FLAGS.alt | WIN_FLAGS.extended),
    prev: key(MAC_VK.p, 0, WIN_VK.p, 0),
    next: key(MAC_VK.n, 0, WIN_VK.n, 0),
  }),
  mpv: profile('mpv', 'mpv', 5, {
    playPause: space(),
    seekBack: macArrowLeft(),
    seekFwd: macArrowRight(),
    prev: key(MAC_VK.pageUp, 0, WIN_VK.pageUp, WIN_FLAGS.extended),
    next: key(MAC_VK.pageDown, 0, WIN_VK.pageDown, WIN_FLAGS.extended),
  }),
  iina: profile('iina', 'IINA', 5, {
    playPause: space(),
    seekBack: macArrowLeft(),
    seekFwd: macArrowRight(),
    // IINA 默认 Cmd+← / Cmd+→ 切换播放列表上一项 / 下一项
    prev: key(MAC_VK.left, MAC_FLAGS.cmd, WIN_VK.pageUp, WIN_FLAGS.extended),
    next: key(MAC_VK.right, MAC_FLAGS.cmd, WIN_VK.pageDown, WIN_FLAGS.extended),
  }),
});

const BROWSER_IDS = new Set([
  'com.google.chrome',
  'com.google.chrome.canary',
  'com.google.chrome.beta',
  'com.google.chrome.dev',
  'com.microsoft.edgemac',
  'com.microsoft.edgemac.beta',
  'com.brave.browser',
  'org.chromium.chromium',
  'com.vivaldi.vivaldi',
  'company.thebrowser.browser',
  'org.mozilla.firefox',
  'org.mozilla.firefoxdeveloperedition',
  'com.apple.safari',
  'com.apple.safaritechnologypreview',
  'com.kagi.kagimacos',
  'com.operasoftware.opera',
]);

const BROWSER_EXES = new Set([
  'chrome.exe',
  'msedge.exe',
  'brave.exe',
  'firefox.exe',
  'opera.exe',
  'launcher.exe',
  'vivaldi.exe',
  'chromium.exe',
  'arc.exe',
  '360se.exe',
  '360chrome.exe',
  '360chromex.exe',
  'qqbrowser.exe',
  'sogouexplorer.exe',
]);

function normalizeFrontId(id) {
  return String(id || '').trim().toLowerCase();
}

function isBrowserFront(frontId) {
  const id = normalizeFrontId(frontId);
  return BROWSER_IDS.has(id) || BROWSER_EXES.has(id);
}

/** 将前台应用标识映射到按键方案 id。 */
function profileKeyForFront(frontId, platform) {
  const id = normalizeFrontId(frontId);
  if (isBrowserFront(id)) return 'browser';
  if (platform === 'darwin') {
    if (id === 'org.videolan.vlc') return 'vlc';
    if (id === 'io.mpv') return 'mpv';
    if (id === 'com.colliderli.iina') return 'iina';
  } else {
    if (id === 'vlc.exe') return 'vlc';
    if (id === 'mpv.exe') return 'mpv';
    if (id === 'potplayer.exe' || id === 'potplayermini.exe' || id === 'potplayermini64.exe') {
      return 'potplayer';
    }
  }
  return 'generic';
}

function getProfile(key) {
  return PROFILES[key] || PROFILES.generic;
}

/** 依据方案与动作取具体按键绑定。action: playPause | seekBack | seekFwd | prev | next */
function bindingFor(profileKey, action) {
  const p = getProfile(profileKey);
  return p.bindings[action] || null;
}

/** 需要按箭头次数：stepSeconds / seekUnit，至少 1 次，最多 16 次。 */
function arrowRepeats(profileKey, stepSeconds) {
  const p = getProfile(profileKey);
  const unit = p.seekUnit > 0 ? p.seekUnit : 5;
  return Math.max(1, Math.min(16, Math.round(Math.abs(stepSeconds) / unit)));
}

/**
 * 键盘回退时“上一集/下一集”在部分方案里使用媒体键：
 * 浏览器方案依赖网页的 Media Session 支持。
 */
function profileUsesMediaKeys(profileKey) {
  const p = getProfile(profileKey);
  return p.bindings.prev.kind === 'media';
}

module.exports = {
  MAC_FLAGS,
  WIN_FLAGS,
  MAC_VK,
  WIN_VK,
  PROFILES,
  BROWSER_IDS,
  BROWSER_EXES,
  isBrowserFront,
  profileKeyForFront,
  getProfile,
  bindingFor,
  arrowRepeats,
  profileUsesMediaKeys,
};
