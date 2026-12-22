import test from 'node:test';
import assert from 'node:assert/strict';
import { SUPPORTS, buildState, isCandidate, pickTarget, videoKey } from '../lib/engine.js';

const vid = (uid, over = {}) => ({
  uid,
  paused: false,
  duration: 100,
  position: 10,
  width: 1280,
  height: 720,
  visible: true,
  ...over,
});
const frame = (tabId, frameId, videos, over = {}) => ({
  tabId,
  frameId,
  tabActive: false,
  pageTitle: `页面${tabId}`,
  href: `https://example.com/watch/${tabId}`,
  updatedAt: 1000,
  videos,
  ...over,
});

test('isCandidate：过滤太小和不可见的视频', () => {
  assert.equal(isCandidate(vid('a')), true);
  assert.equal(isCandidate(vid('a', { width: 79 })), false);
  assert.equal(isCandidate(vid('a', { height: 44 })), false);
  assert.equal(isCandidate(vid('a', { visible: false })), false);
  assert.equal(isCandidate(null), false);
});

test('pickTarget：没有视频返回 null', () => {
  assert.equal(pickTarget([], null), null);
  assert.equal(pickTarget([frame(1, 0, [vid('a', { width: 10, height: 10 })])], null), null);
});

test('pickTarget：有播放中的视频时只在播放中的里面挑', () => {
  const frames = [
    frame(1, 0, [vid('paused-big', { paused: true, width: 1920, height: 1080 })]),
    frame(2, 0, [vid('playing', { paused: false, width: 640, height: 360 })]),
  ];
  assert.equal(pickTarget(frames, null).uid, 'playing');
});

test('pickTarget：激活标签页优先于更大的后台播放', () => {
  const frames = [
    frame(1, 0, [vid('bg', { paused: false, width: 1920, height: 1080 })]),
    frame(2, 0, [vid('active', { paused: false, width: 640, height: 360 })], { tabActive: true }),
  ];
  assert.equal(pickTarget(frames, null).uid, 'active');
});

test('pickTarget：同一页面多个视频取面积最大的', () => {
  const frames = [
    frame(1, 0, [
      vid('preview', { paused: true, width: 320, height: 180 }),
      vid('main', { paused: true, width: 1280, height: 720 }),
      vid('ad', { paused: false, width: 300, height: 250 }),
    ]),
  ];
  // 只有 ad 在播放：优先播放中的视频（符合实际观看行为）
  assert.equal(pickTarget(frames, null).uid, 'ad');
  // 都在播放：取面积最大的 main
  frames[0].videos.forEach((v) => (v.paused = false));
  assert.equal(pickTarget(frames, null).uid, 'main');
});

test('pickTarget：跨 iframe 选择播放中的大画面', () => {
  const frames = [
    frame(3, 0, [], { pageTitle: '主页面' }),
    frame(3, 7, [vid('iframe-main', { width: 1280, height: 720, paused: false })], { tabActive: true }),
  ];
  const t = pickTarget(frames, null);
  assert.equal(t.uid, 'iframe-main');
  assert.equal(t.frameId, 7);
});

test('pickTarget：没有激活标签页候选时保持上次受控目标', () => {
  const frames = [
    frame(1, 0, [vid('big', { paused: true, width: 1920, height: 1080 })]),
    frame(2, 0, [vid('last', { paused: true, width: 640, height: 360 })]),
  ];
  // 都暂停、没有激活标签页：默认面积最大
  assert.equal(pickTarget(frames, null).uid, 'big');
  // 记住上次受控目标：即使更小也保持，避免界面来回跳
  assert.equal(pickTarget(frames, videoKey({ tabId: 2, frameId: 0, uid: 'last' })).uid, 'last');
  // 激活标签页里的候选优先
  frames[1].tabActive = true;
  assert.equal(pickTarget(frames, null).uid, 'last');
  // 后台出现正在播放的视频：播放优先于暂停/激活
  frames[0].videos[0].paused = false;
  assert.equal(pickTarget(frames, videoKey({ tabId: 2, frameId: 0, uid: 'last' })).uid, 'big');
});

test('buildState：无视频时与安卓 MediaState 约定一致', () => {
  const s = buildState({ target: null, frames: [], rev: 3, now: 1234 });
  assert.equal(s.source, 'extension');
  assert.equal(s.hasMedia, false);
  assert.equal(s.paused, null);
  assert.equal(s.duration, 0);
  assert.equal(s.position, 0);
  assert.equal(s.volume, null);
  assert.deepEqual(s.supports, SUPPORTS);
  assert.equal(s.supports.volume, true);
  assert.equal(s.rev, 3);
  assert.equal(s.serverTime, 1234);
});

test('buildState：有视频时给出完整时间轴与五项能力', () => {
  const frames = [
    frame(5, 0, [vid('v1', { paused: false, duration: 24.008, position: 8.0004 })], {
      pageTitle: '幕控 CDP 测试页',
      href: 'https://www.bilibili.com/video/BV1xx?p=2',
    }),
  ];
  const target = pickTarget(frames, null);
  const s = buildState({ target, frames, rev: 0, now: 9999, tabTitle: '【测试】第 3 集_哔哩哔哩' });
  assert.equal(s.source, 'extension');
  assert.equal(s.sourceLabel, '浏览器扩展');
  assert.equal(s.title, '【测试】第 3 集_哔哩哔哩');
  assert.equal(s.detail, 'www.bilibili.com');
  assert.equal(s.hasMedia, true);
  assert.equal(s.paused, false);
  assert.equal(s.duration, 24.008);
  assert.equal(s.position, 8);
  assert.equal(s.supports.timeline, true);
  assert.equal(s.supports.seekRel, true);
  assert.equal(s.supports.seekAbs, true);
  assert.equal(s.supports.prevNext, true);
  assert.equal(s.supports.volume, true);
  assert.equal(s.volume, null, '快照未带 volume 时为 null');
  assert.equal(s.rev, 0);

  // 音量百分比：取整并夹到 0–100
  const withVol = (volume) => {
    const t = pickTarget([frame(5, 0, [vid('v1', { volume })])], null);
    return buildState({ target: t, frames: [], rev: 0, now: 1 }).volume;
  };
  assert.equal(withVol(73), 73);
  assert.equal(withVol(42.6), 43);
  assert.equal(withVol(130), 100);
  assert.equal(withVol(-1), 0);

  // 无 tabTitle 时回退到顶层 frame 标题，再回退到目标 frame 标题
  const s2 = buildState({ target, frames, rev: 1, now: 1 });
  assert.equal(s2.title, '幕控 CDP 测试页');
});

test('buildState：position 不超过 duration，非法值归零', () => {
  const frames = [
    frame(1, 0, [vid('v', { duration: 10, position: 25, paused: true })], { href: 'not a url' }),
  ];
  const target = pickTarget(frames, null);
  const s = buildState({ target, frames });
  assert.equal(s.position, 10);
  assert.equal(s.paused, true);
  assert.equal(s.detail, '网页视频');
});
