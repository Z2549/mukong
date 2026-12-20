'use strict';

/**
 * 真实 Chrome + CDP 端到端联调：
 *   启动无头 Chrome 打开本地测试视频 → 被控端自动选中 CDP → 通过 WebSocket 手机协议发送命令
 *   → 校验 ack、状态推送以及视频元素真实状态。
 * 运行：npm run e2e:cdp
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const { PROTOCOL, decode, encode } = require('../core/protocol');
const { DesktopAgent } = require('../core/agent');
const { CdpAdapter } = require('../core/cdp');
const { launchControlledBrowser, findInstalledBrowser } = require('../core/browser');
const { MpvAdapter } = require('../core/mpv');
const { VlcAdapter } = require('../core/vlc');
const { bindingFor } = require('../core/keymap');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  async perform(binding, repeat) {
    this.performed.push({ binding, repeat });
  }
  async dispose() {}
}

function openClient(url) {
  const ws = new WebSocket(url);
  const messages = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = decode(raw);
    messages.push(msg);
    for (let i = waiters.length - 1; i >= 0; i--) {
      const w = waiters[i];
      if (messages.length - 1 >= w.from && w.predicate(msg)) {
        waiters.splice(i, 1);
        clearTimeout(w.timer);
        w.resolve(msg);
      }
    }
  });
  const waitFor = (predicate, { from = 0, timeoutMs = 7000 } = {}) => {
    for (let i = from; i < messages.length; i++) {
      if (predicate(messages[i])) return Promise.resolve(messages[i]);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error('等待 WebSocket 消息超时'));
      }, timeoutMs);
      waiters.push({ predicate, resolve, timer, from });
    });
  };
  const opened = new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  return { ws, messages, waitFor, opened };
}

async function main() {
  const desktopRoot = path.join(__dirname, '..');
  const browser = findInstalledBrowser('darwin');
  if (!browser) throw new Error('未找到可用于联调的 Chromium 浏览器');
  const port = 9400 + Math.floor(Math.random() * 300);
  const tmpRoot = path.join(os.tmpdir(), `mukong-e2e-${process.pid}`);
  const profileDir = path.join(tmpRoot, 'chrome-profile');
  fs.mkdirSync(profileDir, { recursive: true });

  console.log(`[e2e] 使用 ${browser.name}（headless），调试端口 ${port}`);
  const launch = await launchControlledBrowser({
    platform: 'darwin',
    port,
    profileDir,
    startPagePath: path.join(__dirname, 'fixtures', 'video.html'),
    browserPath: browser.path,
    extraArgs: ['--headless=new', '--mute-audio', '--no-sandbox', '--disable-gpu'],
  });
  assert.equal(launch.ok, true, launch.message);
  assert.ok(launch.pid, '应返回 Chrome 进程 PID');
  console.log('[e2e] Chrome 已启动，pid =', launch.pid);

  const backend = new FakeBackend();
  const cdp = new CdpAdapter({ port, browserName: 'Google Chrome' });
  const mpv = new MpvAdapter({ sockets: [path.join(tmpRoot, 'no-mpv.sock')] });
  const vlc = new VlcAdapter({ url: 'http://127.0.0.1:9' });
  const agent = new DesktopAgent({
    appPath: desktopRoot,
    userDataPath: tmpRoot,
    port: 0,
    discoveryPort: 0,
    cdpPort: port,
    backend,
    cdp,
    mpv,
    vlc,
    hostName: 'E2E 测试机',
  });

  let client = null;
  try {
    await agent.start();

    // 等待引擎发现视频页
    let snap = null;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      snap = await agent.snapshot();
      if (snap.state && snap.state.source === 'cdp' && snap.state.hasMedia && snap.state.duration > 20) break;
      await sleep(300);
    }
    assert.equal(snap.state.source, 'cdp', '应自动选择 CDP 适配器');
    assert.equal(snap.state.hasMedia, true);
    assert.match(snap.state.title, /幕控 CDP 测试视频/);
    assert.ok(Math.abs(snap.state.duration - 24) < 1, `时长应约 24 秒，实际 ${snap.state.duration}`);
    assert.equal(snap.state.paused, true, '初始应为暂停状态');
    assert.equal(snap.state.supports.timeline, true);
    assert.equal(snap.engine.cdp.active, true);
    console.log('[e2e] 已发现受控视频：', snap.state.title, '| 时长', snap.state.duration, '| 当前', snap.state.position);

    client = openClient(`ws://127.0.0.1:${agent.port}/ws`);
    await client.opened;
    await client.waitFor((m) => m.type === 'welcome');
    client.ws.send(encode({ type: 'hello', client: 'android', name: 'E2E 手机', version: '1.0.0' }));
    await client.waitFor((m) => m.type === 'welcome' && m.server.name === 'E2E 测试机');

    let seq = 0;
    const sendCmd = async (cmd, timeoutMs = 8000) => {
      const from = client.messages.length;
      const id = `e2e-${++seq}`;
      client.ws.send(encode({ type: 'cmd', id, ...cmd }));
      const ack = await client.waitFor((m) => m.type === 'ack' && m.id === id, { from, timeoutMs });
      return { ack, from };
    };
    const waitState = async (predicate, from, timeoutMs = 6000) => {
      const msg = await client.waitFor((m) => m.type === 'state' && predicate(m.state), { from, timeoutMs });
      return msg.state;
    };
    const pageValue = async (expr) => {
      const page = cdp._activePage();
      assert.ok(page, '应存在活动 CDP 页面');
      return page.evaluate(expr);
    };

    // 1. 播放
    let { ack, from } = await sendCmd({ action: 'play_pause' });
    assert.equal(ack.ok, true, ack.message);
    assert.equal(ack.via, 'cdp');
    let state = await waitState((s) => s.paused === false, from);
    assert.equal(await pageValue('document.querySelector("video").paused'), false);
    assert.equal(state.supports.timeline, true);
    console.log('[e2e] play_pause → 播放中，位置', state.position);

    // 2. 绝对定位 8 秒
    ({ ack, from } = await sendCmd({ action: 'seek_abs', position: 8 }));
    assert.equal(ack.ok, true, ack.message);
    state = await waitState((s) => Math.abs(s.position - 8) < 2.5, from);
    let currentTime = await pageValue('document.querySelector("video").currentTime');
    assert.ok(Math.abs(currentTime - 8) < 2.5, `视频 currentTime 应约 8 秒，实际 ${currentTime}`);
    console.log('[e2e] seek_abs 8s → currentTime =', currentTime.toFixed(2), 'state.position =', state.position);

    // 3. 相对快退 3.5 秒
    ({ ack, from } = await sendCmd({ action: 'seek_rel', delta: -3.5 }));
    assert.equal(ack.ok, true, ack.message);
    assert.equal(ack.boundary, false);
    state = await waitState((s) => s.position < 7.5 && s.position > 2.5, from);
    currentTime = await pageValue('document.querySelector("video").currentTime');
    assert.ok(Math.abs(currentTime - 4.5) < 2.5, `快退后 currentTime 应约 4.5 秒，实际 ${currentTime}`);
    console.log('[e2e] seek_rel -3.5s → currentTime =', currentTime.toFixed(2));

    // 4. 快进到结尾：第一次夹到结尾前，第二次命中边界
    ({ ack, from } = await sendCmd({ action: 'seek_rel', delta: 500 }));
    assert.equal(ack.ok, true, ack.message);
    assert.equal(ack.boundary, false);
    state = await waitState((s) => s.position > 23, from);
    assert.equal(state.paused, false, '播放中应自然走到结尾');
    ({ ack, from } = await sendCmd({ action: 'seek_rel', delta: 5 }));
    assert.equal(ack.ok, true, ack.message);
    assert.equal(ack.boundary, true, '已在结尾再次快进应命中边界');
    assert.match(ack.message, /结尾/);
    console.log('[e2e] 结尾边界 → boundary =', ack.boundary, '|', ack.message);

    // 5. 播放到结束后再点播放，应该从头开始；先回到 15 秒并播放
    await agent.engine.execute({ action: 'seek_abs', position: 15 });
    await sleep(120);
    let { ack: ackPlay } = await sendCmd({ action: 'play_pause' });
    assert.equal(ackPlay.ok, true, ackPlay.message);
    const pausedNow = await pageValue('document.querySelector("video").paused');
    if (pausedNow) {
      // 若已在结尾，再按一次开始播放
      await sendCmd({ action: 'play_pause' });
    }
    await sleep(350);

    // 6. 暂停
    ({ ack, from } = await sendCmd({ action: 'play_pause' }));
    assert.equal(ack.ok, true, ack.message);
    state = await waitState((s) => s.paused === true, from);
    assert.equal(await pageValue('document.querySelector("video").paused'), true);
    const posA = await pageValue('document.querySelector("video").currentTime');
    await sleep(650);
    const posB = await pageValue('document.querySelector("video").currentTime');
    assert.ok(Math.abs(posA - posB) < 0.05, '暂停后播放位置不应继续前进');
    console.log('[e2e] play_pause → 暂停于', posB.toFixed(2), '秒');

    // 7. 上一集 / 下一集：CDP 不支持 → 回退浏览器媒体键
    ({ ack } = await sendCmd({ action: 'prev' }));
    assert.equal(ack.ok, true, ack.message);
    assert.equal(ack.via, 'keys');
    assert.deepEqual(backend.performed.at(-1).binding, bindingFor('browser', 'prev'));
    assert.equal(backend.performed.at(-1).repeat, 1);
    ({ ack } = await sendCmd({ action: 'next' }));
    assert.equal(ack.ok, true, ack.message);
    assert.equal(ack.via, 'keys');
    assert.deepEqual(backend.performed.at(-1).binding, bindingFor('browser', 'next'));
    console.log('[e2e] prev / next → 回退媒体键，via =', ack.via);

    // 8. 状态周期推送包含最新进度
    const latest = await agent.snapshot();
    assert.equal(latest.state.source, 'cdp');
    assert.equal(latest.state.paused, true);
    assert.ok(latest.logs.some((l) => /手机已连接：E2E 手机/.test(l.text)));
    assert.ok(latest.logs.some((l) => /手机指令：定位到/.test(l.text)));
    console.log('[e2e] 全部通过');
  } finally {
    try {
      client?.ws?.close();
    } catch {
      /* ignore */
    }
    await agent.stop().catch(() => {});
    try {
      if (launch.pid) process.kill(-launch.pid, 'SIGTERM');
    } catch {
      try {
        if (launch.pid) process.kill(launch.pid, 'SIGTERM');
      } catch {
        /* ignore */
      }
    }
    await sleep(400);
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

main().catch((error) => {
  console.error('[e2e] 失败：', error);
  process.exit(1);
});
