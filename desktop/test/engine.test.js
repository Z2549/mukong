'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ControlEngine } = require('../core/engine');
const { bindingFor } = require('../core/keymap');

function adapterInfo(overrides = {}) {
  return {
    available: true,
    active: false,
    playing: false,
    paused: null,
    title: '',
    detail: '',
    duration: 0,
    position: 0,
    supports: { seekRel: false, seekAbs: false, prevNext: false, timeline: false },
    sourceLabel: 'fake',
    idleReason: '',
    ...overrides,
  };
}

class FakeAdapter {
  constructor(kind, info) {
    this.kind = kind;
    this.info = adapterInfo(info);
    this.handled = [];
    this.onHandle = null;
    this.probeCalls = 0;
    this.stopped = false;
  }

  async probe() {
    this.probeCalls += 1;
  }

  async handle(action, payload) {
    this.handled.push({ action, payload });
    if (this.onHandle) return this.onHandle(action, payload, this);
    return { ok: true };
  }

  describe() {
    return { connected: !!this.info.available, active: !!this.info.active, idleReason: this.info.idleReason };
  }

  async stop() {
    this.stopped = true;
  }
}

class FakeBackend {
  constructor(platform = 'darwin', front = { id: 'com.google.chrome', name: 'Google Chrome' }) {
    this.platform = platform;
    this.label = 'Fake 按键';
    this.ready = true;
    this.lastError = '';
    this.front = front;
    this.performed = [];
    this.trustedResult = { supported: true, granted: true };
  }

  async init() {
    return true;
  }

  async frontmost() {
    return this.front;
  }

  async trusted() {
    return this.trustedResult;
  }

  async perform(binding, repeat) {
    this.performed.push({ binding, repeat });
  }

  async dispose() {}
}

function makeEngine({ platform = 'darwin', front, cdp, mpv, vlc, backend, focusGuard } = {}) {
  const b = backend || new FakeBackend(platform, front);
  const c = cdp || new FakeAdapter('cdp', {});
  const m = mpv || new FakeAdapter('mpv', {});
  const v = vlc || new FakeAdapter('vlc', {});
  const engine = new ControlEngine({ backend: b, cdp: c, mpv: m, vlc: v, focusGuard, settleMs: 0, pollMs: 60000 });
  return { engine, backend: b, cdp: c, mpv: m, vlc: v };
}

async function settle(engine) {
  await engine.refresh({ forceProbe: true });
  return engine._publish();
}

test('自动选择：浏览器前台且有视频 → CDP（暂停也选）', async () => {
  const cdp = new FakeAdapter('cdp', {
    active: true,
    paused: true,
    title: '测试视频',
    duration: 100,
    position: 12,
    supports: { seekRel: true, seekAbs: true, prevNext: false, timeline: true },
  });
  const { engine } = makeEngine({ cdp, front: { id: 'com.google.chrome', name: 'Google Chrome' } });
  const state = await settle(engine);
  assert.equal(state.source, 'cdp');
  assert.equal(state.title, '测试视频');
  assert.equal(state.paused, true);
  assert.deepEqual(state.supports, { seekRel: true, seekAbs: true, prevNext: false, timeline: true });
  assert.equal(engine.current.kind, 'cdp');
});

test('自动选择：视频在后台播放时仍选 CDP；暂停且不在前台时回退键盘', async () => {
  const cdp = new FakeAdapter('cdp', {
    active: true,
    playing: true,
    paused: false,
    title: '后台播放',
    duration: 60,
    position: 3,
    supports: { seekRel: true, seekAbs: true, prevNext: false, timeline: true },
  });
  const { engine } = makeEngine({ cdp, front: { id: 'com.apple.finder', name: '访达' } });
  let state = await settle(engine);
  assert.equal(state.source, 'cdp');

  cdp.info.playing = false;
  cdp.info.paused = true;
  state = await settle(engine);
  assert.equal(state.source, 'keys');
  assert.equal(state.sourceLabel, '键盘 · 通用播放器');
  assert.equal(state.duration, 0);
  assert.equal(state.supports.timeline, false);
  assert.equal(state.hasMedia, true);
});

test('自动选择：VLC 前台优先于 mpv，mpv 播放中优先于 VLC，CDP 播放中优先级最高', async () => {
  const cdp = new FakeAdapter('cdp', { active: false });
  const mpv = new FakeAdapter('mpv', {
    active: true,
    playing: true,
    paused: false,
    title: 'mpv 视频',
    duration: 80,
    position: 5,
    supports: { seekRel: true, seekAbs: true, prevNext: true, timeline: true },
  });
  const vlc = new FakeAdapter('vlc', {
    active: true,
    playing: false,
    paused: true,
    title: 'VLC 视频',
    duration: 90,
    position: 10,
    supports: { seekRel: true, seekAbs: true, prevNext: true, timeline: true },
  });
  const { engine } = makeEngine({ cdp, mpv, vlc, front: { id: 'org.videolan.vlc', name: 'VLC' } });
  let state = await settle(engine);
  // mpv 正在播放，优先级高于前台暂停的 VLC
  assert.equal(state.source, 'mpv');

  mpv.info.playing = false;
  mpv.info.paused = true;
  state = await settle(engine);
  assert.equal(state.source, 'vlc');
  assert.equal(state.title, 'VLC 视频');

  cdp.info = adapterInfo({
    active: true,
    playing: true,
    paused: false,
    title: '网页视频',
    duration: 30,
    position: 1,
    supports: { seekRel: true, seekAbs: true, prevNext: false, timeline: true },
  });
  state = await settle(engine);
  assert.equal(state.source, 'cdp');
});

test('自动选择：Windows 前台 PotPlayer → potplayer 按键方案', async () => {
  const backend = new FakeBackend('win32', { id: 'potplayer.exe', name: 'PotPlayer' });
  const { engine } = makeEngine({ platform: 'win32', backend });
  const state = await settle(engine);
  assert.equal(state.source, 'keys');
  assert.equal(state.sourceLabel, '键盘 · PotPlayer');
  assert.equal(state.title, 'PotPlayer');
  assert.equal(state.paused, null);
});

test('CDP 命令：播放暂停、边界快进、上一集回退媒体键', async () => {
  const cdp = new FakeAdapter('cdp', {
    active: true,
    playing: true,
    paused: false,
    title: '第 1 集',
    duration: 100,
    position: 50,
    supports: { seekRel: true, seekAbs: true, prevNext: false, timeline: true },
  });
  let guardCalls = 0;
  cdp.onHandle = async (action, payload, self) => {
    if (action === 'play_pause') {
      self.info.paused = !self.info.paused;
      self.info.playing = !self.info.paused;
      return { ok: true, paused: self.info.paused };
    }
    if (action === 'seek_rel') {
      if (payload.delta < 0 && self.info.position + payload.delta < 0) {
        self.info.position = 0;
        return { ok: true, boundary: true, position: 0, message: '已经到开头了' };
      }
      self.info.position += payload.delta;
      return { ok: true, boundary: false, position: self.info.position };
    }
    return { ok: true };
  };
  const { engine, backend } = makeEngine({ cdp, focusGuard: async () => { guardCalls += 1; } });
  await settle(engine);

  let res = await engine.execute({ action: 'play_pause' });
  assert.equal(res.ok, true);
  assert.equal(res.via, 'cdp');
  assert.equal(engine.state.paused, true);
  assert.equal(guardCalls, 0, '精准适配器命令不应触发让出焦点');
  assert.equal(backend.performed.length, 0);

  res = await engine.execute({ action: 'seek_rel', delta: -10 });
  assert.equal(res.ok, true);
  assert.equal(res.boundary, false);
  assert.equal(engine.state.position, 40);

  res = await engine.execute({ action: 'seek_rel', delta: -100 });
  assert.equal(res.ok, true);
  assert.equal(res.boundary, true);
  assert.match(res.message, /开头/);
  assert.equal(engine.state.position, 0);

  // prev 在 CDP 下不支持 → 回退浏览器方案的媒体键
  res = await engine.execute({ action: 'prev' });
  assert.equal(res.ok, true);
  assert.equal(res.via, 'keys');
  assert.equal(backend.performed.length, 1);
  assert.deepEqual(backend.performed[0].binding, bindingFor('browser', 'prev'));
  assert.equal(backend.performed[0].repeat, 1);
  assert.equal(guardCalls, 1, '回退按键前必须让出焦点');
  assert.equal(engine.state.source, 'cdp', '状态仍来自 CDP');
});

test('键盘模式：相对快进按方案换算次数、切集、播放暂停估算与绝对定位拒绝', async () => {
  const backend = new FakeBackend('darwin', { id: 'org.videolan.vlc', name: 'VLC' });
  const { engine } = makeEngine({ backend, front: backend.front });
  let state = await settle(engine);
  assert.equal(state.source, 'keys');
  assert.equal(state.sourceLabel, '键盘 · VLC');
  assert.equal(state.paused, null);

  let res = await engine.execute({ action: 'seek_rel', delta: -20 });
  assert.equal(res.ok, true);
  assert.equal(res.via, 'keys');
  assert.equal(backend.performed.length, 1);
  assert.deepEqual(backend.performed[0].binding, bindingFor('vlc', 'seekBack'));
  assert.equal(backend.performed[0].repeat, 2, 'VLC 单次 Alt+← 为 10 秒，-20 秒应发送 2 次');

  res = await engine.execute({ action: 'seek_rel', delta: 10 });
  assert.deepEqual(backend.performed[1].binding, bindingFor('vlc', 'seekFwd'));
  assert.equal(backend.performed[1].repeat, 1);

  res = await engine.execute({ action: 'play_pause' });
  assert.equal(res.ok, true);
  assert.equal(engine.state.paused, true);
  res = await engine.execute({ action: 'play_pause' });
  assert.equal(engine.state.paused, false);

  res = await engine.execute({ action: 'next' });
  assert.deepEqual(backend.performed.at(-1).binding, bindingFor('vlc', 'next'));

  const before = backend.performed.length;
  res = await engine.execute({ action: 'seek_abs', position: 42 });
  assert.equal(res.ok, false);
  assert.match(res.message, /键盘模式/);
  assert.equal(backend.performed.length, before, '绝对定位被拒绝时不应发送按键');

  // 切到 PotPlayer 后重新估算暂停状态
  backend.front = { id: 'potplayer.exe', name: 'PotPlayer' };
  // 模拟 macOS 前台 VLC → PotPlayer 不被识别为 potplayer 方案（平台规则），改用 Windows 引擎验证
  const winBackend = new FakeBackend('win32', { id: 'potplayer.exe', name: 'PotPlayer' });
  const win = makeEngine({ platform: 'win32', backend: winBackend });
  await settle(win.engine);
  await win.engine.execute({ action: 'play_pause' });
  assert.equal(win.engine.state.paused, true);
  winBackend.front = { id: 'vlc.exe', name: 'VLC' };
  await settle(win.engine);
  assert.equal(win.engine.state.sourceLabel, '键盘 · VLC');
  assert.equal(win.engine.state.paused, null, '切换受控应用后暂停估算应重置');
});

test('键盘辅助不可用 → source=none，命令返回失败原因', async () => {
  const backend = new FakeBackend('darwin', { id: 'com.apple.finder', name: '访达' });
  backend.ready = false;
  backend.lastError = '辅助功能权限未授予';
  const { engine } = makeEngine({ backend });
  const state = await settle(engine);
  assert.equal(state.source, 'none');
  assert.equal(state.hasMedia, false);
  assert.equal(state.supports.seekRel, false);
  assert.match(state.sourceLabel, /不可用/);
  const res = await engine.execute({ action: 'play_pause' });
  assert.equal(res.ok, false);
  assert.match(res.message, /辅助功能权限未授予/);
});

test('受控端窗口在前台时，使用上一个非自身前台应用选择按键方案', async () => {
  const backend = new FakeBackend('darwin', { id: 'com.google.chrome', name: 'Google Chrome' });
  const { engine } = makeEngine({ backend });
  let state = await settle(engine);
  assert.equal(state.sourceLabel, '键盘 · 浏览器 / 网页视频');

  backend.front = { id: 'com.mukong.desktop', name: '幕控' };
  state = await settle(engine);
  assert.equal(engine.frontSelf, true);
  assert.equal(engine._effectiveFront().id, 'com.google.chrome');
  assert.equal(state.sourceLabel, '键盘 · 浏览器 / 网页视频');
});

test('start/stop 生命周期：定时推送状态，停止后清理适配器', async () => {
  const { engine, cdp, mpv, vlc, backend } = makeEngine({
    cdp: new FakeAdapter('cdp', {
      active: true,
      playing: true,
      paused: false,
      title: 'x',
      duration: 10,
      position: 1,
      supports: { seekRel: true, seekAbs: true, prevNext: false, timeline: true },
    }),
  });
  engine.pollMs = 25;
  const states = [];
  const logs = [];
  engine.on('state', (s) => states.push(s));
  engine.on('log', (l) => logs.push(l));
  await engine.start();
  await new Promise((r) => setTimeout(r, 90));
  await engine.stop();
  assert.ok(states.length >= 2, '应周期性推送状态');
  assert.ok(states[states.length - 1].rev > states[0].rev);
  assert.equal(cdp.stopped, true);
  assert.equal(mpv.stopped, true);
  assert.equal(vlc.stopped, true);
  assert.ok(Array.isArray(backend.performed));
  assert.ok(logs.some((l) => /当前受控目标/.test(l.text)));
});
