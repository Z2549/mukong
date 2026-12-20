'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const WebSocket = require('ws');
const { DesktopAgent } = require('../core/agent');
const { discoveryRequest, decode, encode } = require('../core/protocol');

class FakeBackend {
  constructor() {
    this.platform = 'darwin';
    this.label = 'Fake 按键';
    this.ready = true;
    this.lastError = '';
    this.performed = [];
  }
  async init() {
    return true;
  }
  async frontmost() {
    return { id: 'com.google.chrome', name: 'Google Chrome' };
  }
  async trusted() {
    return { supported: true, granted: true };
  }
  async requestTrust() {
    return true;
  }
  async perform(binding, repeat) {
    this.performed.push({ binding, repeat });
  }
  async dispose() {}
}

class FakeCdp {
  constructor() {
    this.browserName = 'Google Chrome';
    this.info = {
      available: true,
      active: true,
      playing: true,
      paused: false,
      title: '局域网测试影片',
      detail: 'Google Chrome · HTML5',
      duration: 200,
      position: 20,
      supports: { seekRel: true, seekAbs: true, prevNext: false, timeline: true },
      source: 'cdp',
      sourceLabel: '浏览器精准控制',
      idleReason: '',
    };
    this.handled = [];
  }
  setBrowserName(name) {
    this.browserName = name;
  }
  async probe() {}
  async handle(action, payload) {
    this.handled.push({ action, payload });
    if (action === 'seek_rel') {
      this.info.position = Math.max(0, Math.min(this.info.duration, this.info.position + payload.delta));
      return { ok: true, boundary: false, position: this.info.position };
    }
    if (action === 'play_pause') {
      this.info.paused = !this.info.paused;
      this.info.playing = !this.info.paused;
      return { ok: true, paused: this.info.paused };
    }
    if (action === 'seek_abs') {
      this.info.position = payload.position;
      return { ok: true, boundary: false, position: payload.position };
    }
    return { ok: false, message: 'unsupported' };
  }
  describe() {
    return { reachable: true, port: 9222, browserName: this.browserName, videoCount: 1, active: true, lastError: '' };
  }
  async stop() {}
}

class FakeIdle {
  constructor(label) {
    this.info = {
      available: false,
      active: false,
      playing: false,
      paused: null,
      title: '',
      detail: label,
      duration: 0,
      position: 0,
      supports: { seekRel: false, seekAbs: false, prevNext: false, timeline: false },
      idleReason: '未连接',
    };
  }
  async probe() {}
  async handle() {
    return { ok: false, message: '未连接' };
  }
  describe() {
    return { connected: false, available: false, active: false };
  }
  async stop() {}
}

function openClient(url) {
  const ws = new WebSocket(url);
  const messages = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = decode(raw);
    messages.push(msg);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].predicate(msg)) {
        const w = waiters.splice(i, 1)[0];
        clearTimeout(w.timer);
        w.resolve(msg);
      }
    }
  });
  const waitFor = (predicate, timeoutMs = 4000) => {
    const found = messages.find(predicate);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error('等待消息超时'));
      }, timeoutMs);
      waiters.push({ predicate, resolve, timer });
    });
  };
  const opened = new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  return { ws, messages, waitFor, opened };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('被控端代理：健康检查、WebSocket 握手、命令、状态推送、UDP 发现与断开', async () => {
  const backend = new FakeBackend();
  const cdp = new FakeCdp();
  const agent = new DesktopAgent({
    port: 0,
    discoveryPort: 0,
    cdpPort: 19999,
    backend,
    cdp,
    mpv: new FakeIdle('mpv · IPC'),
    vlc: new FakeIdle('VLC · HTTP'),
    hostName: '测试电脑',
    userDataPath: '/tmp/mukong-agent-test',
  });
  await agent.start();
  assert.equal(agent.running, true);
  assert.ok(agent.port > 0);
  assert.ok(agent.discoveryPort > 0);

  // HTTP /health
  const health = await (await fetch(`http://127.0.0.1:${agent.port}/health`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.app, 'mukong');
  assert.equal(health.name, '测试电脑');

  const client = openClient(`ws://127.0.0.1:${agent.port}/ws`);
  await client.opened;

  const welcome1 = await client.waitFor((m) => m.type === 'welcome');
  assert.match(welcome1.session, /^s-[0-9a-f]{6}$/);
  assert.equal(welcome1.server.name, '测试电脑');
  assert.equal(welcome1.state.source, 'cdp');

  client.ws.send(encode({ type: 'hello', client: 'android', name: '测试手机', version: '1.0.0' }));
  const welcome2 = await client.waitFor((m) => m.type === 'welcome' && m.session === welcome1.session);
  assert.equal(welcome2.server.platform, 'macos');

  // 状态心跳
  await client.waitFor((m) => m.type === 'state' && m.state.source === 'cdp');
  await client.waitFor((m) => m.type === 'state' && m.state.rev > 0 && m.state.duration === 200);

  // 命令 → ack → 状态推进
  client.ws.send(encode({ type: 'cmd', id: 'c-1', action: 'seek_rel', delta: -5 }));
  const ack = await client.waitFor((m) => m.type === 'ack' && m.id === 'c-1');
  assert.equal(ack.ok, true);
  assert.equal(ack.via, 'cdp');
  assert.equal(ack.action, 'seek_rel');
  await client.waitFor((m) => m.type === 'state' && Math.abs(m.state.position - 15) < 0.01);
  assert.equal(cdp.handled[0].payload.delta, -5);

  client.ws.send(encode({ type: 'cmd', id: 'c-2', action: 'play_pause' }));
  const ack2 = await client.waitFor((m) => m.type === 'ack' && m.id === 'c-2');
  assert.equal(ack2.ok, true);
  await client.waitFor((m) => m.type === 'state' && m.state.paused === true);

  // 非法命令 → 失败 ack
  client.ws.send(encode({ type: 'cmd', id: 'bad', action: 'seek_rel', delta: 'abc' }));
  const badAck = await client.waitFor((m) => m.type === 'ack' && m.id === 'bad');
  assert.equal(badAck.ok, false);
  assert.match(badAck.message, /无效/);

  // ping/pong
  client.ws.send(encode({ type: 'ping', t: 12345 }));
  const pong = await client.waitFor((m) => m.type === 'pong');
  assert.equal(pong.t, 12345);

  // 未知消息类型
  client.ws.send(encode({ type: 'nonsense' }));
  const err = await client.waitFor((m) => m.type === 'error');
  assert.equal(err.code, 'bad_request');

  // UDP 发现
  const udp = dgram.createSocket('udp4');
  const discovered = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('UDP 发现超时')), 2500);
    udp.on('message', (msg) => {
      clearTimeout(timer);
      resolve(decode(msg));
    });
    udp.send(discoveryRequest(), agent.discoveryPort, '127.0.0.1');
  });
  udp.close();
  assert.equal(discovered.type, 'device');
  assert.equal(discovered.name, '测试电脑');
  assert.equal(discovered.platform, 'macos');
  assert.equal(discovered.port, agent.port);

  // 快照
  const snap = await agent.snapshot();
  assert.equal(snap.running, true);
  assert.equal(snap.name, '测试电脑');
  assert.equal(snap.clients.length, 1);
  assert.equal(snap.clients[0].name, '测试手机');
  assert.equal(snap.engine.selection, 'cdp');
  assert.equal(snap.trust.granted, true);
  assert.ok(snap.logs.some((l) => /手机已连接：测试手机/.test(l.text)));
  assert.ok(snap.logs.some((l) => /手机指令：快退 5 秒/.test(l.text)));

  client.ws.close();
  await sleep(120);
  const after = await agent.snapshot();
  assert.equal(after.clients.length, 0);

  await agent.stop();
  assert.equal(agent.running, false);
  await assert.rejects(fetch(`http://127.0.0.1:${agent.port}/health`));
});

test('被控端代理：端口被占用时启动失败并给出中文原因', async () => {
  const net = require('node:net');
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '0.0.0.0', resolve));
  const busyPort = blocker.address().port;
  const agent = new DesktopAgent({
    port: busyPort,
    discoveryPort: 0,
    backend: new FakeBackend(),
    cdp: new FakeCdp(),
    mpv: new FakeIdle('mpv'),
    vlc: new FakeIdle('vlc'),
  });
  await assert.rejects(agent.start(), /已被占用/);
  await agent.stop();
  await new Promise((resolve) => blocker.close(resolve));
});
