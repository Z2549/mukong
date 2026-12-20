'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PROFILES,
  isBrowserFront,
  profileKeyForFront,
  getProfile,
  bindingFor,
  arrowRepeats,
} = require('../core/keymap');

test('浏览器识别覆盖 macOS bundle id 与 Windows exe', () => {
  assert.equal(isBrowserFront('com.google.chrome'), true);
  assert.equal(isBrowserFront('com.microsoft.edgemac'), true);
  assert.equal(isBrowserFront('chrome.exe'), true);
  assert.equal(isBrowserFront('msedge.exe'), true);
  assert.equal(isBrowserFront('com.apple.safari'), true);
  assert.equal(isBrowserFront('org.videolan.vlc'), false);
  assert.equal(isBrowserFront('notepad.exe'), false);
});

test('前台应用 → 按键方案', () => {
  assert.equal(profileKeyForFront('com.google.chrome', 'darwin'), 'browser');
  assert.equal(profileKeyForFront('org.videolan.vlc', 'darwin'), 'vlc');
  assert.equal(profileKeyForFront('io.mpv', 'darwin'), 'mpv');
  assert.equal(profileKeyForFront('com.colliderli.iina', 'darwin'), 'iina');
  assert.equal(profileKeyForFront('potplayer.exe', 'win32'), 'potplayer');
  assert.equal(profileKeyForFront('potplayermini64.exe', 'win32'), 'potplayer');
  assert.equal(profileKeyForFront('vlc.exe', 'win32'), 'vlc');
  assert.equal(profileKeyForFront('mpv.exe', 'win32'), 'mpv');
  assert.equal(profileKeyForFront('wechat.exe', 'win32'), 'generic');
  // macOS 上不会把 Windows 的 potplayer 规则误用
  assert.equal(profileKeyForFront('potplayer.exe', 'darwin'), 'generic');
});

test('IINA 方案：空格、方向键 5 秒、Cmd+←/→ 切集', () => {
  const p = getProfile('iina');
  assert.equal(p.seekUnit, 5);
  assert.deepEqual(bindingFor('iina', 'playPause'), { kind: 'key', mac: { vk: 49, flags: 0 }, win: { vk: 0x20, flags: 0 } });
  assert.equal(bindingFor('iina', 'seekFwd').mac.vk, 124);
  assert.equal(bindingFor('iina', 'prev').mac.vk, 123);
  assert.equal(bindingFor('iina', 'prev').mac.flags, 0x100000);
  assert.equal(bindingFor('iina', 'next').mac.flags, 0x100000);
});

test('VLC 方案：Option+方向键（10 秒）、P/N 切集', () => {
  const p = getProfile('vlc');
  assert.equal(p.seekUnit, 10);
  const back = bindingFor('vlc', 'seekBack');
  assert.equal(back.mac.flags, 0x80000);
  assert.equal(back.win.flags & 4, 4);
  assert.equal(back.win.flags & 8, 8);
  assert.equal(bindingFor('vlc', 'prev').mac.vk, 35);
  assert.equal(bindingFor('vlc', 'next').win.vk, 0x4e);
  assert.equal(arrowRepeats('vlc', 30), 3);
  assert.equal(arrowRepeats('vlc', 5), 1);
});

test('浏览器 / 通用方案使用媒体键切集', () => {
  assert.deepEqual(bindingFor('browser', 'prev'), { kind: 'media', key: 'prev' });
  assert.deepEqual(bindingFor('browser', 'next'), { kind: 'media', key: 'next' });
  assert.deepEqual(bindingFor('generic', 'playPause'), { kind: 'media', key: 'play' });
  assert.equal(bindingFor('potplayer', 'next').win.vk, 0x22);
  assert.equal(bindingFor('mpv', 'prev').mac.vk, 116);
});

test('方向键次数：按方案的单次跳转秒数换算并限制上限', () => {
  assert.equal(arrowRepeats('browser', 10), 2);
  assert.equal(arrowRepeats('browser', -30), 6);
  assert.equal(arrowRepeats('potplayer', 5), 1);
  assert.equal(arrowRepeats('unknown', 10), 2);
  assert.equal(arrowRepeats('browser', 500), 16);
  assert.equal(arrowRepeats('browser', 0), 1);
  assert.equal(Object.keys(PROFILES).length, 6);
});
