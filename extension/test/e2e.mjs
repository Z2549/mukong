/**
 * 真实 Chrome 端到端联调（扩展模式）：
 *   本地起测试网页 + 视频（带 Range 支持）与“假手机” WebSocket 服务端 →
 *   无头 Chrome 加载 unpacked 扩展 → 通过 CDP 把手机地址写入扩展 storage →
 *   验证 hello/welcome/state、播放暂停、绝对/相对定位、边界、上下集、暂停后位置稳定、popup 界面。
 * 运行：npm run e2e（需要本机 Chrome 与 desktop/node_modules/ws）
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { WebSocket, WebSocketServer } = require('../../desktop/node_modules/ws');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_DIR = path.resolve(__dirname, '..');
const DESKTOP_DIR = path.resolve(EXT_DIR, '..', 'desktop');
const FIXTURE_DIR = path.join(DESKTOP_DIR, 'test', 'fixtures');
const SHOT_DIR = path.join(EXT_DIR, '.shots');
const PHONE_PORT = 18765;

/**
 * 找可用浏览器：Chrome 137+ 移除了 --load-extension 支持（正式版不再加载未打包扩展），
 * 因此优先用环境变量 MUKONG_CHROME，或工作区 .cache/chrome-for-testing 下的 Chrome for Testing。
 */
function resolveChrome() {
  const candidates = [];
  if (process.env.MUKONG_CHROME) candidates.push(process.env.MUKONG_CHROME);
  const cacheDir = path.resolve(EXT_DIR, '..', '.cache', 'chrome-for-testing');
  const cfNames = [
    'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  ];
  for (const n of cfNames) candidates.push(path.join(cacheDir, n));
  if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    candidates.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  } else if (process.platform === 'win32') {
    candidates.push('C:/Program Files/Google/Chrome/Application/chrome.exe');
    candidates.push('C:/Program Files (x86)/Google/Chrome/Application/chrome.exe');
  } else {
    candidates.push('/usr/bin/google-chrome');
    candidates.push('/usr/bin/chromium');
    candidates.push('/usr/bin/chromium-browser');
  }
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return candidates[candidates.length - 1];
}
const CHROME = resolveChrome();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ts() {
  return new Date().toISOString().slice(11, 19);
}
function info(...a) {
  console.log(`[e2e ${ts()}]`, ...a);
}

/* ── 本地 HTTP：测试页 + 支持 Range 的视频 ─────────────── */

const PAGE_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>幕控扩展测试视频</title>
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}video{width:100vw;height:100vh;display:block}
#nextBtn{position:fixed;left:10px;bottom:10px;z-index:9;width:96px;height:44px;font-size:16px;border-radius:10px;border:0;background:#ffb454;color:#1a1206;font-weight:800}</style>
</head><body>
<video id="player" src="/sample.webm" preload="auto"></video>
<button id="nextBtn" aria-label="下一集" title="下一集"
  onclick="window.__nextClicks=(window.__nextClicks||0)+1;document.title='第 2 集 · 幕控扩展测试';">下一集</button>
</body></html>`;

function startHttp() {
  const videoPath = path.join(FIXTURE_DIR, 'sample.webm');
  const stat = fs.statSync(videoPath);
  const server = http.createServer((req, res) => {
    const url = (req.url || '').split('?')[0];
    if (url === '/' || url === '/video.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(PAGE_HTML);
      return;
    }
    if (url === '/sample.webm') {
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      let start = 0;
      let end = stat.size - 1;
      if (range) {
        if (range[1] !== '') start = Number(range[1]);
        if (range[2] !== '') end = Math.min(stat.size - 1, Number(range[2]));
        if (range[1] === '' && range[2] !== '') {
          start = Math.max(0, stat.size - Number(range[2]));
          end = stat.size - 1;
        }
      }
      const valid = start >= 0 && start <= end && end < stat.size;
      const headers = {
        'content-type': 'video/webm',
        'accept-ranges': 'bytes',
        'cache-control': 'no-store',
      };
      if (range && valid) {
        headers['content-range'] = `bytes ${start}-${end}/${stat.size}`;
        headers['content-length'] = end - start + 1;
        res.writeHead(206, headers);
        if (req.method === 'HEAD') return res.end();
        fs.createReadStream(videoPath, { start, end }).pipe(res);
      } else {
        headers['content-length'] = stat.size;
        res.writeHead(200, headers);
        if (req.method === 'HEAD') return res.end();
        fs.createReadStream(videoPath).pipe(res);
      }
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

/* ── 假手机（WebSocket 服务端） ──────────────────────── */

function startPhone() {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: PHONE_PORT });
  let phone = null;
  wss.on('connection', (ws, req) => {
    info('扩展已连上假手机，来自', req.socket.remoteAddress);
    const messages = [];
    const waiters = [];
    const wsPongs = [];
    ws.on('pong', (d) => wsPongs.push(String(d)));
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      messages.push(msg);
      for (let i = waiters.length - 1; i >= 0; i--) {
        const w = waiters[i];
        const idx = messages.findIndex((m, k) => k >= w.from && w.predicate(m));
        if (idx >= 0) {
          const found = messages[idx];
          messages.splice(idx, 1);
          waiters.splice(i, 1);
          clearTimeout(w.timer);
          w.resolve(found);
        }
      }
    });
    phone = {
      ws,
      messages,
      wsPongs,
      /** 从当前位置之后等待一条匹配消息（匹配成功即消费掉，避免重复命中） */
      waitFor(predicate, { from = 0, timeoutMs = 8000, label = '消息' } = {}) {
        const idx = messages.findIndex((m, k) => k >= from && predicate(m));
        if (idx >= 0) {
          const found = messages[idx];
          messages.splice(idx, 1);
          return Promise.resolve(found);
        }
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            const wi = waiters.findIndex((w) => w.timer === timer);
            if (wi >= 0) waiters.splice(wi, 1);
            reject(new Error(`等待${label}超时；已收到：${JSON.stringify(messages.slice(-6))}`));
          }, timeoutMs);
          waiters.push({ predicate, resolve, timer, from: 0 });
        });
      },
      send(obj) {
        ws.send(JSON.stringify(obj));
      },
      clear() {
        messages.length = 0;
      },
    };
  });
  const ready = new Promise((resolve, reject) => {
    wss.once('listening', resolve);
    wss.once('error', reject);
  });
  return {
    wss,
    ready,
    get phone() {
      return phone;
    },
    async waitConnection(timeoutMs = 15000) {
      const t0 = Date.now();
      while (!phone) {
        if (Date.now() - t0 > timeoutMs) throw new Error('扩展没有连上假手机（等待连接超时）');
        await sleep(100);
      }
      return phone;
    },
  };
}

/* ── 简易 CDP 客户端 ─────────────────────────────────── */

async function fetchJson(url, opts) {
  const res = await fetch(url, opts);
  return res.json();
}

async function cdpConnect(wsUrl, label = 'cdp') {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  let seq = 0;
  const pending = new Map();
  ws.on('message', (raw) => {
    if (process.env.MK_DEBUG_CDP) console.error(`[${label}<-]`, raw.toString().slice(0, 300));
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP 调用超时：${method}`));
      }, 15000);
      pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  ws.on('close', () => {
    for (const { reject } of pending.values()) reject(new Error('CDP 连接已关闭'));
    pending.clear();
  });
  return { ws, send, close: () => ws.close() };
}

async function evalIn(cdp, expression, { awaitPromise = true } = {}) {
  const r = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise,
    returnByValue: true,
    userGesture: true,
  });
  if (r && r.exceptionDetails) {
    throw new Error(`CDP 求值失败：${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description || ''}`);
  }
  return r && r.result ? r.result.value : undefined;
}

async function waitForValue(fn, predicate, { timeoutMs = 8000, intervalMs = 100, label = '条件' } = {}) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeoutMs) {
    last = await fn();
    if (predicate(last)) return last;
    await sleep(intervalMs);
  }
  throw new Error(`等待${label}超时，最后值：${JSON.stringify(last)}`);
}

/* ── 主流程 ─────────────────────────────────────────── */

async function main() {
  if (!fs.existsSync(CHROME)) throw new Error('未找到 Google Chrome：' + CHROME);
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const tmpRoot = path.join(os.tmpdir(), `mukong-ext-e2e-${process.pid}`);
  const profileDir = path.join(tmpRoot, 'chrome-profile');
  fs.mkdirSync(profileDir, { recursive: true });

  info(`使用浏览器：${CHROME}`);
  const httpSrv = await startHttp();
  const phoneSrv = startPhone();
  await phoneSrv.ready;
  info(`测试页 http://127.0.0.1:${httpSrv.port}/video.html，假手机 ws://127.0.0.1:${PHONE_PORT}/ws`);

  const cdpPort = 9600 + Math.floor(Math.random() * 200);
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--mute-audio',
      '--no-first-run',
      '--no-default-browser-check',
      '--autoplay-policy=no-user-gesture-required',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      `--window-size=1280,720`,
      ...(process.env.MK_DEBUG_CDP ? ['--enable-logging=stderr'] : []),
      // 新版 Chrome 已忽略命令行的 --load-extension，改为启动后通过 CDP 的 Extensions.loadUnpacked 加载
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  let chromeErr = '';
  chrome.stderr.on('data', (d) => {
    chromeErr += d.toString();
    if (chromeErr.length > 20000) chromeErr = chromeErr.slice(-10000);
  });

  let cdpBrowser = null;
  try {
    // 等 CDP 端点
    const version = await waitForValue(
      async () => {
        try {
          return await fetchJson(`http://127.0.0.1:${cdpPort}/json/version`);
        } catch {
          return null;
        }
      },
      (v) => v && v.webSocketDebuggerUrl,
      { timeoutMs: 12000, label: 'Chrome CDP 端点' }
    );
    cdpBrowser = await cdpConnect(version.webSocketDebuggerUrl, 'browser');

    // 通过浏览器级 CDP 加载未打包扩展（比 --load-extension 可靠，Chrome 137+ 已移除该开关）
    let extId;
    try {
      const loaded = await cdpBrowser.send('Extensions.loadUnpacked', { path: EXT_DIR });
      extId = loaded && loaded.id;
      if (!extId) throw new Error('返回为空：' + JSON.stringify(loaded));
    } catch (e) {
      throw new Error('加载扩展失败（需要 Chrome/Chromium 126+ 的 Extensions.loadUnpacked）：' + (e && e.message));
    }
    info('扩展已加载，ID =', extId);

    // 加载扩展后再打开测试页（否则内容脚本来不及注入）
    await fetchJson(`http://127.0.0.1:${cdpPort}/json/new?${encodeURIComponent(`http://127.0.0.1:${httpSrv.port}/video.html`)}`, { method: 'PUT' });

    // 找到本扩展的 Service Worker 目标（注意排除浏览器内置组件扩展的 background.js）
    const swUrlPrefix = `chrome-extension://${extId}/`;
    const swTarget = await waitForValue(
      async () => {
        const list = await fetchJson(`http://127.0.0.1:${cdpPort}/json/list`);
        return list.find((t) => t.type === 'service_worker' && t.url.startsWith(swUrlPrefix)) || null;
      },
      (t) => !!t && !!t.webSocketDebuggerUrl,
      { timeoutMs: 10000, label: '扩展 Service Worker 目标' }
    );

    // 通过 SW 的 CDP 写入手机地址（等同于弹窗里点“保存并连接”）
    const swCdp = await cdpConnect(swTarget.webSocketDebuggerUrl, 'sw');
    // 先启用 Runtime 让 Service Worker 恢复运行并创建带扩展绑定的执行上下文（否则 chrome 未定义）
    await swCdp.send('Runtime.enable');
    await sleep(400);
    const saved = await evalIn(
      swCdp,
      `new Promise((resolve) => chrome.storage.local.set({ server: '127.0.0.1:${PHONE_PORT}' }, () => resolve('saved')))`
    );
    assert.equal(saved, 'saved');

    // 1) 连接与握手
    const phone = await phoneSrv.waitConnection();
    const hello = await phone.waitFor((m) => m.type === 'hello', { label: 'hello 消息' });
    assert.equal(hello.client, 'extension');
    assert.equal(hello.version, '2.0.1');
    assert.ok(/Chrome|Edge|扩展/.test(hello.name), 'hello.name 应包含浏览器扩展名称：' + hello.name);
    info('hello:', JSON.stringify(hello));

    phone.send({
      type: 'welcome',
      session: 's-e2e',
      server: { name: '测试手机', platform: 'android', version: '2.0.0' },
    });

    // 2) 初始 state：识别到视频（暂停中）
    const st0 = await phone.waitFor(
      (m) => m.type === 'state' && m.state && m.state.hasMedia === true,
      { label: '首个 hasMedia state', timeoutMs: 10000 }
    );
    info('初始 state:', JSON.stringify(st0.state));
    assert.equal(st0.state.source, 'extension');
    assert.equal(st0.state.sourceLabel, '浏览器扩展');
    assert.equal(st0.state.paused, true);
    assert.ok(Math.abs(st0.state.duration - 24.008) < 0.1, '时长约 24.008，实际 ' + st0.state.duration);
    assert.match(st0.state.title, /幕控扩展测试视频/);
    assert.equal(st0.state.detail, '127.0.0.1');
    assert.deepEqual(
      { seekRel: st0.state.supports.seekRel, seekAbs: st0.state.supports.seekAbs, prevNext: st0.state.supports.prevNext, timeline: st0.state.supports.timeline },
      { seekRel: true, seekAbs: true, prevNext: true, timeline: true }
    );
    assert.equal(st0.state.supports.volume, true);
    assert.ok(Number.isInteger(st0.state.volume) && st0.state.volume >= 0 && st0.state.volume <= 100, '初始 volume 应为 0–100 整数：' + st0.state.volume);
    assert.ok(Number.isInteger(st0.state.rev) && st0.state.rev >= 1, 'rev 应为递增整数：' + st0.state.rev);

    let cmdSeq = 0;
    async function command(action, extra = {}, expectOk = true) {
      const id = `c-${++cmdSeq}`;
      phone.clear();
      phone.send({ type: 'cmd', id, action, ...extra });
      const ack = await phone.waitFor((m) => m.type === 'ack' && m.id === id, { label: `ack ${action}` });
      assert.equal(ack.action, action);
      assert.equal(ack.via, 'extension');
      if (expectOk !== null) assert.equal(ack.ok, expectOk, `${action} ack.ok=${ack.ok} message=${ack.message}`);
      const st = await phone.waitFor((m) => m.type === 'state' && m.state, { label: `${action} 后的 state` });
      return { ack, state: st.state, id };
    }

    // 3) 播放
    let r = await command('play_pause');
    assert.equal(r.state.paused, false);
    assert.equal(r.ack.boundary, false);
    info('play_pause → 播放中，position =', r.state.position);

    // 4) 绝对定位 8 秒
    r = await command('seek_abs', { position: 8 });
    assert.ok(r.state.position >= 7.6 && r.state.position < 9.5, '定位后位置应约 8 秒，实际 ' + r.state.position);
    assert.equal(r.state.paused, false);
    info('seek_abs 8 → position =', r.state.position);

    // 5) 相对快退 3.5 秒
    const beforeRel = r.state.position;
    r = await command('seek_rel', { delta: -3.5 });
    assert.ok(Math.abs(r.state.position - (beforeRel - 3.5)) < 0.8, `相对快退后应约 ${beforeRel - 3.5}，实际 ${r.state.position}`);
    info('seek_rel -3.5 → position =', r.state.position);

    // 6) 大幅快进（夹到结尾前，不算 boundary）
    r = await command('seek_rel', { delta: 500 });
    assert.equal(r.ack.boundary, false);
    assert.ok(r.state.position >= 23.9 && r.state.position <= 24.008, '应夹到结尾前，实际 ' + r.state.position);
    const endPos = r.state.position;
    info('seek_rel +500 → 夹到', endPos);

    // 7) 再次快进命中结尾边界
    r = await command('seek_rel', { delta: 5 });
    assert.equal(r.ack.ok, true);
    assert.equal(r.ack.boundary, true);
    assert.match(r.ack.message, /结尾/);
    assert.ok(Math.abs(r.state.position - endPos) < 0.06, '边界时位置不应变化');
    info('再次 seek_rel +5 → 边界：', r.ack.message);

    // 8) 往回 5 秒 + 播放 + 暂停后位置保持
    r = await command('seek_rel', { delta: -5 });
    assert.equal(r.ack.boundary, false);
    assert.ok(r.state.position < endPos - 4, '应往回约 5 秒，实际 ' + r.state.position);
    // 若到结尾后已自动暂停，先确保在播放
    if (r.state.paused !== false) r = await command('play_pause');
    assert.equal(r.state.paused, false);
    r = await command('seek_abs', { position: 15 });
    assert.ok(r.state.paused === false, '定位后应仍在播放');
    // 暂停
    r = await command('play_pause');
    assert.equal(r.state.paused, true);
    const pausePos = r.state.position;
    info('暂停在', pausePos);
    phone.clear();
    await sleep(3200);
    // 暂停且状态未变化时不再周期性重发（服务端按签名去重），直接查页面真实位置
    const extraStates = phone.messages.filter((m) => m.type === 'state').length;
    assert.equal(extraStates, 0, '暂停且无变化时不应重复推送 state，实际 ' + extraStates);
    const pausePages = await fetchJson(`http://127.0.0.1:${cdpPort}/json/list`);
    const pausePage = pausePages.find((t) => t.type === 'page' && /\/video\.html/.test(t.url));
    const pauseCdp = await cdpConnect(pausePage.webSocketDebuggerUrl, 'pause-page');
    const afterPausePos = await evalIn(pauseCdp, 'document.querySelector("video").currentTime');
    const afterPausePaused = await evalIn(pauseCdp, 'document.querySelector("video").paused');
    pauseCdp.close();
    assert.equal(afterPausePaused, true, '页面视频应保持暂停');
    assert.ok(Math.abs(afterPausePos - pausePos) < 0.06, '暂停后位置不应前进，实际 ' + afterPausePos);
    info('暂停 3.2 秒后页面位置仍为', afterPausePos, '（无重复 state 推送）');

    // 8b) 音量条：绝对设置 volume_abs（非整数四舍五入 / 0 静音 / 超界夹紧到 100）
    r = await command('volume_abs', { level: 37.6 });
    assert.equal(r.ack.ok, true);
    assert.ok(Number.isInteger(r.state.volume) && Math.abs(r.state.volume - 38) <= 1, 'volume_abs 37.6 后 volume 应约 38：' + r.state.volume);
    info('volume_abs 37.6 → volume =', r.state.volume);
    r = await command('volume_abs', { level: 0 });
    assert.equal(r.state.volume, 0);
    info('volume_abs 0 → volume =', r.state.volume);
    r = await command('volume_abs', { level: 120 });
    assert.equal(r.state.volume, 100);
    info('volume_abs 120 → 夹紧到', r.state.volume);

    // 9) 下一集（页面按钮启发式点击 → 标题变化）
    r = await command('next');
    assert.equal(r.ack.ok, true);
    assert.equal(r.ack.boundary, false);
    const stNext = await phone.waitFor(
      (m) => m.type === 'state' && m.state && /第 2 集/.test(m.state.title || ''),
      { label: '下一集后的标题 state', timeoutMs: 6000 }
    );
    info('next → 标题变为', stNext.state.title);
    // 页面里的点击计数（通过页面目标的 CDP 校验）
    const pages = await fetchJson(`http://127.0.0.1:${cdpPort}/json/list`);
    const pageTarget = pages.find((t) => t.type === 'page' && /\/video\.html/.test(t.url));
    assert.ok(pageTarget, '应能通过 CDP 找到测试页面');
    const pageCdp = await cdpConnect(pageTarget.webSocketDebuggerUrl, 'page');
    const clicks = await evalIn(pageCdp, 'window.__nextClicks || 0');
    assert.equal(clicks, 1, '下一页按钮应被真实点击一次');
    pageCdp.close();
    info('页面内点击计数 =', clicks);

    // 10) 上一集：页面没有上一集按钮 → ok:false + 明确提示
    r = await command('prev', {}, null);
    assert.equal(r.ack.ok, false);
    assert.equal(r.ack.boundary, false);
    assert.match(r.ack.message, /上一集/);
    info('prev（无按钮）→', r.ack.message);

    // 11) 非法命令
    phone.clear();
    phone.send({ type: 'cmd', id: 'bad-1', action: 'format_disk' });
    const badAck = await phone.waitFor((m) => m.type === 'ack' && m.id === 'bad-1', { label: '无效命令 ack' });
    assert.equal(badAck.ok, false);
    assert.match(badAck.message, /无效/);

    // 12) WebSocket Ping → 浏览器自动 Pong（保活链路）
    phone.ws.ping('mk-e2e');
    await waitForValue(async () => phone.wsPongs.length, (n) => n > 0, { timeoutMs: 3000, label: 'WS Pong' });
    assert.deepEqual(phone.wsPongs, ['mk-e2e']);
    info('WS Ping/Pong 正常');

    // 13) 弹窗界面：打开 popup.html 截图并校验文字
    const popupTarget = await fetchJson(
      `http://127.0.0.1:${cdpPort}/json/new?chrome-extension://${extId}/popup.html`,
      { method: 'PUT' }
    );
    const popupCdp = await cdpConnect(popupTarget.webSocketDebuggerUrl, 'popup');
    await popupCdp.send('Emulation.setDeviceMetricsOverride', {
      width: 372,
      height: 640,
      deviceScaleFactor: 2,
      mobile: false,
    });
    // 重新播放并定位一个好看的状态方便截图
    r = await command('seek_abs', { position: 12 });
    if (r.state.paused !== false) await command('play_pause');
    await waitForValue(
      async () => evalIn(popupCdp, `document.getElementById('statusText').textContent`),
      (t) => /已连接/.test(t || ''),
      { timeoutMs: 6000, label: 'popup 已连接状态' }
    );
    await sleep(700);
    const popupText = await evalIn(
      popupCdp,
      `JSON.stringify({
        status: document.getElementById('statusText').textContent,
        title: document.getElementById('videoTitle').textContent,
        host: document.getElementById('videoHost').textContent,
        time: document.getElementById('videoTime').textContent,
        badge: document.getElementById('mediaBadge').textContent,
        input: document.getElementById('addr').value,
        logs: [...document.querySelectorAll('#logs li')].map(li => li.textContent)
      })`
    );
    info('popup 状态:', popupText);
    const pv = JSON.parse(popupText);
    assert.match(pv.status, /已连接.*测试手机/);
    assert.match(pv.title, /第 2 集/);
    assert.equal(pv.host, '127.0.0.1');
    assert.match(pv.time, /^\d\d:\d\d \/ 00:24$/);
    assert.match(pv.badge, /播放中|已暂停/);
    assert.equal(pv.input, `127.0.0.1:${PHONE_PORT}`);
    assert.ok(pv.logs.length > 0 && pv.logs.some((l) => /手机指令|手机已确认|已连接手机/.test(l)), '日志应包含活动记录');
    const shot = await popupCdp.send('Page.captureScreenshot', { format: 'png' });
    const shotPath = path.join(SHOT_DIR, 'popup-connected.png');
    fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
    info('popup 截图已保存：', shotPath);
    popupCdp.close();
    swCdp.close();

    // 14) 手机端断开 → 扩展自动重连
    const oldPhone = phone;
    oldPhone.ws.close();
    const phone2 = await (async () => {
      // 等待下一条新连接（忽略旧连接）
      const t0 = Date.now();
      while (Date.now() - t0 < 7000) {
        const p = phoneSrv.phone;
        if (p && p !== oldPhone && p.ws.readyState === 1) return p;
        await sleep(100);
      }
      throw new Error('扩展没有自动重连');
    })();
    const hello2 = await phone2.waitFor((m) => m.type === 'hello', { label: '重连 hello' });
    assert.equal(hello2.client, 'extension');
    phone2.send({ type: 'welcome', session: 's-e2e-2', server: { name: '测试手机', platform: 'android', version: '2.0.1' } });
    const stRe = await phone2.waitFor((m) => m.type === 'state' && m.state && m.state.hasMedia === true, {
      label: '重连后的 state',
      timeoutMs: 8000,
    });
    assert.equal(stRe.state.source, 'extension');
    info('断开后自动重连成功，rev =', stRe.state.rev);

    info('全部端到端检查通过 ✓');
  } finally {
    if (process.env.MK_DEBUG_CDP) {
      const lines = chromeErr.split('\n').filter((l) => /crash|extension|worker|mukong|Error|error/i.test(l) && !/CVDisplay|ssl_client_socket/.test(l));
      console.error('[chrome stderr 摘录]\n' + lines.slice(-40).join('\n'));
    }
    try {
      if (cdpBrowser) {
        await Promise.race([cdpBrowser.send('Browser.close'), sleep(1200)]);
      }
    } catch {
      /* ignore */
    }
    try {
      chrome.kill('SIGKILL');
    } catch {
      /* ignore */
    }
    await sleep(400);
    try {
      phoneSrv.wss.clients.forEach((c) => c.terminate());
      phoneSrv.wss.close();
    } catch {
      /* ignore */
    }
    try {
      httpSrv.server.close();
      httpSrv.server.closeAllConnections?.();
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

main().catch((err) => {
  console.error('\n[e2e] 失败：', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
