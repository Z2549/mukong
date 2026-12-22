/**
 * 跨端冒烟：扮演「浏览器扩展被控端」（与 background.js 相同的协议角色），
 * 反向连接真实的安卓端传输层（ExtensionServer 的 JVM 测试实例），
 * 校验 /health、WebSocket 握手（由 Node 的 ws 严格实现检验安卓端 RFC 6455 帧）、
 * hello/welcome、state 上报、cmd 执行与 ack + state 回推、ping/pong、非法命令。
 *
 * 由安卓单元测试 CrossEndSmokeTest 启动：node cross-android.mjs <port>
 * 成功时打印 "CROSS_OK ..." 并以 0 退出；任何失败打印 "CROSS_FAIL ..." 并以 1 退出。
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { WebSocket } = require(path.join(__dirname, '..', '..', 'desktop', 'node_modules', 'ws'));

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port <= 0) {
  console.log('CROSS_FAIL 缺少端口参数');
  process.exit(2);
}

const fail = (msg) => {
  console.log('CROSS_FAIL ' + msg);
  process.exit(1);
};
const assert = (cond, msg) => {
  if (!cond) fail(msg);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 看门狗：任何一步卡住都失败退出，避免挂住 Gradle 测试
const watchdog = setTimeout(() => fail('超时：跨端流程未在 20 秒内完成'), 20000);
watchdog.unref?.();

/* ── 1) HTTP /health ─────────────────────────────── */
let health;
try {
  const res = await fetch(`http://127.0.0.1:${port}/health`);
  assert(res.status === 200, `/health 状态码应为 200，实际 ${res.status}`);
  health = await res.json();
} catch (e) {
  fail(`GET /health 失败：${e.message}`);
}
assert(health.ok === true, 'health.ok 应为 true');
assert(health.app === 'mukong-android', 'health.app 应为 mukong-android');
assert(health.mode === 'extension', 'health.mode 应为 extension');
assert(health.version === '2.0.1', 'health.version 应为 2.0.1');
assert(health.port === port, `health.port 应为 ${port}`);

/* ── 2) WebSocket 连接 + 握手 + 协议流程 ─────────── */
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
  // ws 客户端会自动生成 Sec-WebSocket-Key 并严格校验 101 与 Sec-WebSocket-Accept
  handshakeTimeout: 5000,
});

/** 被控端的“当前视频”模型（模拟 content.js 的行为） */
const video = {
  title: '跨端联调视频',
  detail: 'cross.test',
  duration: 100.0,
  position: 40.0,
  paused: true,
  volume: 68,
  rev: 0,
};

function stateMessage() {
  video.rev += 1;
  return {
    type: 'state',
    state: {
      source: 'extension',
      sourceLabel: '浏览器扩展',
      title: video.title,
      detail: video.detail,
      hasMedia: true,
      paused: video.paused,
      duration: video.duration,
      position: video.position,
      volume: video.volume,
      supports: { seekRel: true, seekAbs: true, prevNext: true, timeline: true, volume: true },
      rev: video.rev,
      serverTime: Date.now(),
    },
  };
}

const send = (obj) => ws.send(JSON.stringify(obj));
const sendState = () => send(stateMessage());

function sendAck(cmd, { ok = true, boundary = false, message = '' } = {}) {
  send({
    type: 'ack',
    id: cmd.id,
    ok,
    action: cmd.action,
    via: 'extension',
    boundary,
    message,
  });
}

let sawWelcome = false;

ws.on('open', () => {
  send({ type: 'hello', client: 'extension', version: '2.0.1', name: 'Node 跨端扩展' });
});

ws.on('error', (e) => fail('WebSocket 错误：' + e.message));
ws.on('unexpected-response', (_req, res) => fail('握手被拒绝，状态码 ' + res.statusCode));

ws.on('message', async (raw) => {
  let msg;
  try {
    msg = JSON.parse(raw.toString());
  } catch (e) {
    fail('收到非 JSON 文本帧：' + raw.toString().slice(0, 80));
  }

  if (msg.type === 'welcome') {
    sawWelcome = true;
    assert(typeof msg.session === 'string' && msg.session.startsWith('s-'), 'welcome.session 格式不对：' + msg.session);
    assert(msg.server && msg.server.platform === 'android', 'welcome.server.platform 应为 android');
    assert(msg.server.name === '跨端测试手机', 'welcome.server.name 应为 跨端测试手机，实际 ' + msg.server.name);
    assert(msg.server.version === '2.0.1', 'welcome.server.version 应为 2.0.1');
    assert(!('state' in msg), '纯扩展模式的 welcome 不应携带 state');
    // 稍等片刻让安卓端完成对 hello 的处理，再上报首个 state
    await sleep(120);
    sendState();
    return;
  }

  if (msg.type === 'pong') {
    assert(msg.t === 20261220, 'pong 应原样带回 ping 的 t，实际 ' + msg.t);
    return;
  }

  if (msg.type !== 'cmd') return;
  const cmd = msg;
  assert(typeof cmd.id === 'string' && cmd.id.startsWith('c-'), 'cmd.id 格式不对：' + cmd.id);

  switch (cmd.action) {
    case 'play_pause': {
      video.paused = !video.paused;
      sendAck(cmd);
      sendState();
      break;
    }
    case 'seek_rel': {
      assert(typeof cmd.delta === 'number' && Number.isFinite(cmd.delta), 'seek_rel 应带数值 delta');
      const target = Math.min(video.duration - 0.05, Math.max(0, video.position + cmd.delta));
      if (Math.abs(target - video.position) < 0.03) {
        sendAck(cmd, { ok: true, boundary: true, message: cmd.delta > 0 ? '已经到结尾了' : '已经到开头了' });
      } else {
        video.position = target;
        sendAck(cmd);
      }
      sendState();
      break;
    }
    case 'seek_abs': {
      assert(typeof cmd.position === 'number' && Number.isFinite(cmd.position), 'seek_abs 应带数值 position');
      video.position = Math.min(video.duration - 0.05, Math.max(0, cmd.position));
      sendAck(cmd);
      sendState();
      break;
    }
    case 'volume_abs': {
      assert(typeof cmd.level === 'number' && Number.isFinite(cmd.level), 'volume_abs 应带数值 level');
      video.volume = Math.round(Math.min(100, Math.max(0, cmd.level)));
      sendAck(cmd);
      sendState();
      break;
    }
    case 'prev': {
      // 页面没有上一集按钮时的结果：协议层 ok:false + 明确提示
      sendAck(cmd, { ok: false, message: '当前页面没有找到「上一集」按钮' });
      break;
    }
    case 'next': {
      video.title = '第 2 集 · 跨端联调';
      video.position = 0;
      sendAck(cmd);
      sendState();
      break;
    }
    default: {
      sendAck(cmd, { ok: false, message: '无效的命令格式' });
      break;
    }
  }
});

ws.on('close', (code) => {
  if (!sawWelcome) fail('连接在收到 welcome 前被关闭：' + code);
});

// 收尾：安卓测试在“下一集”之前已校验完全部指令；看到第 2 集的 state 被上报后打印摘要并成功退出
let finishing = false;
const tick = setInterval(() => {
  if (finishing || !video.title.startsWith('第 2 集')) return;
  finishing = true;
  clearInterval(tick);
  setTimeout(() => {
    console.log(
      'CROSS_OK ' +
        JSON.stringify({
          health: { app: health.app, mode: health.mode, version: health.version },
          serverName: '跨端测试手机',
          title: video.title,
          position: Number(video.position.toFixed(2)),
          paused: video.paused,
          volume: video.volume,
          rev: video.rev,
        })
    );
    // 给安卓端留一点时间读完最后的帧，再正常关闭
    ws.close(1000, 'done');
    setTimeout(() => process.exit(0), 150);
  }, 250);
}, 20);
