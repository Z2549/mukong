'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const { VlcAdapter } = require('../core/vlc');
const { MpvAdapter } = require('../core/mpv');

/* ── 模拟 VLC HTTP 接口 ─────────────────── */

function startFakeVlc() {
  const state = {
    status: {
      state: 'playing',
      time: 20,
      length: 100,
      information: { category: { meta: { title: 'VLC 示例电影', filename: 'movie.mkv' } } },
    },
    commands: [],
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname !== '/requests/status.json') {
      res.writeHead(404);
      res.end();
      return;
    }
    const command = url.searchParams.get('command');
    if (command) {
      state.commands.push({ command, val: url.searchParams.get('val') });
      if (command === 'pl_pause') {
        state.status.state = state.status.state === 'playing' ? 'paused' : 'playing';
      } else if (command === 'seek') {
        state.status.time = Number(url.searchParams.get('val'));
      } else if (command === 'pl_next') {
        state.status.information.category.meta.title = 'VLC 下一集';
      } else if (command === 'pl_previous') {
        state.status.information.category.meta.title = 'VLC 上一集';
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(state.status));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, state, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

test('VLC 适配器：探测、播放暂停、相对/绝对跳转、边界、切集与掉线', async () => {
  const fake = await startFakeVlc();
  const vlc = new VlcAdapter({ url: fake.url });
  try {
    let info = await vlc.probe(Date.now(), { force: true });
    assert.equal(info.active, true);
    assert.equal(info.playing, true);
    assert.equal(info.paused, false);
    assert.equal(info.title, 'VLC 示例电影');
    assert.equal(info.duration, 100);
    assert.equal(info.position, 20);
    assert.equal(info.supports.timeline, true);
    assert.equal(info.supports.prevNext, true);

    let res = await vlc.handle('play_pause');
    assert.equal(res.ok, true);
    assert.equal(res.paused, true);
    info = await vlc.probe(Date.now(), { force: true });
    assert.equal(info.paused, true);

    res = await vlc.handle('seek_rel', { delta: -5 });
    assert.equal(res.ok, true);
    assert.equal(res.position, 15);
    assert.deepEqual(fake.state.commands.at(-1), { command: 'seek', val: '15' });

    res = await vlc.handle('seek_abs', { position: 80 });
    assert.equal(res.position, 80);
    assert.equal(fake.state.status.time, 80);

    res = await vlc.handle('seek_rel', { delta: 100 });
    assert.equal(res.ok, true);
    assert.equal(res.boundary, false, '第一次大幅快进应停在结尾前 0.05 秒');
    assert.ok(res.position > 99.8);
    const countBefore = fake.state.commands.length;
    res = await vlc.handle('seek_rel', { delta: 100 });
    assert.equal(res.ok, true);
    assert.equal(res.boundary, true);
    assert.match(res.message, /结尾/);
    assert.equal(fake.state.commands.length, countBefore, '已在结尾时不应再发送 seek 命令');

    res = await vlc.handle('seek_rel', { delta: -500 });
    assert.equal(res.ok, true);
    assert.equal(res.boundary, false);
    assert.equal(res.position, 0);
    res = await vlc.handle('seek_rel', { delta: -10 });
    assert.equal(res.boundary, true);
    assert.match(res.message, /开头/);

    res = await vlc.handle('next');
    assert.equal(res.ok, true);
    assert.equal(fake.state.commands.at(-1).command, 'pl_next');
    info = await vlc.probe(Date.now(), { force: true });
    assert.equal(info.title, 'VLC 下一集');

    res = await vlc.handle('prev');
    assert.equal(res.ok, true);
    assert.equal(fake.state.commands.at(-1).command, 'pl_previous');

    // 停止状态不算 active
    fake.state.status.state = 'stopped';
    info = await vlc.probe(Date.now(), { force: true });
    assert.equal(info.active, false);
    assert.equal(info.available, true);
    res = await vlc.handle('play_pause');
    assert.equal(res.ok, false);
    assert.match(res.message, /没有正在播放/);
  } finally {
    await new Promise((r) => fake.server.close(r));
  }

  // 服务关闭后适配器应报不可用
  const info = await vlc.probe(Date.now(), { force: true });
  assert.equal(info.available, false);
  const res = await vlc.handle('play_pause');
  assert.equal(res.ok, false);
  assert.match(res.message, /不可用/);
});

/* ── 模拟 mpv JSON IPC ─────────────────── */

function startFakeMpv(socketPath) {
  const state = {
    props: {
      pause: false,
      'time-pos': 30,
      duration: 120,
      'media-title': 'mpv 示例视频',
      filename: 'sample.mkv',
      path: '/videos/sample.mkv',
      'idle-active': false,
    },
    playlistIndex: 0,
    playlist: ['mpv 示例视频', 'mpv 第二集'],
    commands: [],
  };
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        const [name, ...args] = msg.command || [];
        let error = 'success';
        let data = null;
        if (name === 'get_property') {
          data = Object.prototype.hasOwnProperty.call(state.props, args[0]) ? state.props[args[0]] : null;
          if (data === null) error = 'property unavailable';
        } else if (name === 'seek') {
          state.commands.push(msg.command);
          if (String(args[1]).startsWith('relative')) state.props['time-pos'] += Number(args[0]);
          else state.props['time-pos'] = Number(args[0]);
        } else if (name === 'cycle' && args[0] === 'pause') {
          state.commands.push(msg.command);
          state.props.pause = !state.props.pause;
        } else if (name === 'playlist-next') {
          state.commands.push(msg.command);
          if (state.playlistIndex >= state.playlist.length - 1) error = 'no next playlist entry';
          else {
            state.playlistIndex += 1;
            state.props['media-title'] = state.playlist[state.playlistIndex];
          }
        } else if (name === 'playlist-prev') {
          state.commands.push(msg.command);
          if (state.playlistIndex <= 0) error = 'no previous playlist entry';
          else {
            state.playlistIndex -= 1;
            state.props['media-title'] = state.playlist[state.playlistIndex];
          }
        }
        socket.write(JSON.stringify({ request_id: msg.request_id, error, data }) + '\n');
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolve({ server, state }));
  });
}

test('mpv IPC 适配器：探测、命令、边界与断开', async () => {
  const socketPath = path.join(os.tmpdir(), `mukong-mpv-test-${process.pid}-${Date.now()}.sock`);
  try {
    fs.unlinkSync(socketPath);
  } catch {
    /* ignore */
  }
  const fake = await startFakeMpv(socketPath);
  const mpv = new MpvAdapter({ sockets: [socketPath] });
  try {
    let info = await mpv.probe(Date.now(), { force: true });
    assert.equal(info.active, true);
    assert.equal(info.playing, true);
    assert.equal(info.paused, false);
    assert.equal(info.title, 'mpv 示例视频');
    assert.equal(info.duration, 120);
    assert.equal(info.position, 30);
    assert.equal(info.supports.timeline, true);
    assert.equal(info.supports.prevNext, true);

    let res = await mpv.handle('play_pause');
    assert.equal(res.ok, true);
    assert.equal(res.paused, true);
    info = await mpv.probe(Date.now(), { force: true });
    assert.equal(info.paused, true);
    assert.equal(info.playing, false);

    res = await mpv.handle('seek_abs', { position: 90 });
    assert.equal(res.ok, true);
    assert.equal(res.position, 90);
    info = await mpv.probe(Date.now(), { force: true });
    assert.equal(info.position, 90);

    res = await mpv.handle('seek_rel', { delta: 50 });
    assert.equal(res.ok, true);
    assert.equal(res.boundary, false, '第一次大幅快进应停在结尾前 0.05 秒');
    assert.ok(res.position > 119.9);
    const cmdCount = fake.state.commands.length;
    res = await mpv.handle('seek_rel', { delta: 50 });
    assert.equal(res.ok, true);
    assert.equal(res.boundary, true);
    assert.match(res.message, /结尾/);
    assert.equal(fake.state.commands.length, cmdCount, '边界时不应发送 seek');

    res = await mpv.handle('seek_rel', { delta: -10 });
    assert.equal(res.ok, true);
    assert.equal(res.boundary, false);
    assert.ok(Math.abs(res.position - 109.95) < 0.001);
    info = await mpv.probe(Date.now(), { force: true });
    assert.ok(Math.abs(info.position - 109.95) < 0.001);

    res = await mpv.handle('next');
    assert.equal(res.ok, true);
    info = await mpv.probe(Date.now(), { force: true });
    assert.equal(info.title, 'mpv 第二集');
    res = await mpv.handle('next');
    assert.equal(res.ok, false);
    assert.equal(res.boundary, true);
    assert.match(res.message, /最后一个/);

    res = await mpv.handle('prev');
    assert.equal(res.ok, true);
    res = await mpv.handle('prev');
    assert.equal(res.ok, false);
    assert.equal(res.boundary, true);
    assert.match(res.message, /第一个/);

    // 空闲状态
    fake.state.props['idle-active'] = true;
    info = await mpv.probe(Date.now(), { force: true });
    assert.equal(info.available, true);
    assert.equal(info.active, false);
    fake.state.props['idle-active'] = false;
  } finally {
    await mpv.stop();
    await new Promise((r) => fake.server.close(r));
    try {
      fs.unlinkSync(socketPath);
    } catch {
      /* ignore */
    }
  }
  const res = await mpv.handle('play_pause');
  assert.equal(res.ok, false);
  assert.match(res.message, /mpv 未连接/);
});

test('mpv IPC 适配器：没有可用套接字时保持静默不可用', async () => {
  const mpv = new MpvAdapter({ sockets: [path.join(os.tmpdir(), `mukong-none-${process.pid}.sock`)] });
  const info = await mpv.probe(Date.now(), { force: true });
  assert.equal(info.available, false);
  assert.equal(info.active, false);
  const res = await mpv.handle('play_pause');
  assert.equal(res.ok, false);
  await mpv.stop();
});
