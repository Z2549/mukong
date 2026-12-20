'use strict';

const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const PROBE_MS = 350;
const RECONNECT_MS = 1800;

function defaultSockets(platform = process.platform) {
  const list = [];
  if (process.env.MPV_IPC) list.push(process.env.MPV_IPC);
  if (platform === 'win32') {
    list.push('\\\\.\\pipe\\mpv', '\\\\.\\pipe\\mpv-pipe', '\\\\.\\pipe\\mukong-mpv');
  } else {
    list.push('/tmp/mpv-socket', '/tmp/mpv.sock', path.join(os.tmpdir(), 'mpv-socket'));
  }
  return Array.from(new Set(list));
}

function finite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function connectSocket(socketPath, timeoutMs = 450) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      socket.destroy();
      reject(new Error('connect timeout'));
    }, timeoutMs);
    socket.once('connect', () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.removeListener('error', onError);
      resolve(socket);
    });
    const onError = (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    };
    socket.once('error', onError);
  });
}

/** mpv JSON IPC 适配器（Unix socket / Windows 命名管道）。 */
class MpvAdapter extends EventEmitter {
  constructor({ sockets } = {}) {
    super();
    this.sockets = sockets || defaultSockets();
    this.socket = null;
    this.socketPath = '';
    this.connected = false;
    this.buffer = '';
    this.nextId = 1;
    this.pending = new Map();
    this._lastProbeAt = 0;
    this._lastConnectAttempt = 0;
    this._probing = null;
    this._connecting = false;
    this.info = this._emptyInfo('mpv 未启动或未开启 IPC');
  }

  _emptyInfo(reason) {
    return {
      available: false,
      active: false,
      playing: false,
      paused: null,
      title: '',
      detail: 'mpv · IPC',
      duration: 0,
      position: 0,
      supports: { seekRel: false, seekAbs: false, prevNext: false, timeline: false },
      source: 'mpv',
      sourceLabel: 'mpv 精准控制',
      idleReason: reason,
    };
  }

  async _tryConnect() {
    if (this._connecting) return false;
    this._connecting = true;
    try {
      for (const candidate of this.sockets) {
        try {
          const socket = await connectSocket(candidate);
          this._attach(socket, candidate);
          return true;
        } catch {
          /* try next */
        }
      }
      return false;
    } finally {
      this._connecting = false;
    }
  }

  _attach(socket, socketPath) {
    this.socket = socket;
    this.socketPath = socketPath;
    this.connected = true;
    this.buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => this._onData(chunk));
    const onGone = () => {
      if (this.socket !== socket) return;
      this._detach(new Error('mpv 连接已断开'));
    };
    socket.on('close', onGone);
    socket.on('error', onGone);
  }

  _detach(error) {
    const sock = this.socket;
    this.socket = null;
    this.connected = false;
    this.buffer = '';
    if (sock) {
      try {
        sock.destroy();
      } catch {
        /* ignore */
      }
    }
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(error || new Error('mpv 未连接'));
    }
    this.pending.clear();
  }

  _onData(chunk) {
    this.buffer += chunk;
    let idx;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof msg.request_id !== 'number') continue;
      const p = this.pending.get(msg.request_id);
      if (!p) continue;
      this.pending.delete(msg.request_id);
      clearTimeout(p.timer);
      p.resolve({ ok: msg.error === 'success', error: msg.error || 'unknown', data: msg.data });
    }
  }

  _request(command, timeoutMs = 900) {
    return new Promise((resolve, reject) => {
      if (!this.socket || !this.connected) {
        reject(new Error('mpv 未连接'));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('mpv 响应超时'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.socket.write(JSON.stringify({ command, request_id: id }) + '\n');
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async _get(prop) {
    try {
      const res = await this._request(['get_property', prop]);
      return res.ok ? res.data : null;
    } catch {
      return undefined; // undefined 表示通信失败，null 表示属性不可用
    }
  }

  async probe(now = Date.now(), { force = false } = {}) {
    if (!force && now - this._lastProbeAt < PROBE_MS) return this.info;
    if (this._probing) return this._probing;
    this._lastProbeAt = now;
    this._probing = this._doProbe(now).finally(() => {
      this._probing = null;
    });
    return this._probing;
  }

  async _doProbe(now) {
    if (!this.connected) {
      if (now - this._lastConnectAttempt >= RECONNECT_MS && !this._connecting) {
        this._lastConnectAttempt = now;
        await this._tryConnect();
      }
      if (!this.connected) {
        this._setInfo(this._emptyInfo('mpv 未启动或未开启 IPC'));
        return this.info;
      }
    }

    const [idle, pause, timePos, duration, mediaTitle, filename, filePath] = await Promise.all([
      this._get('idle-active'),
      this._get('pause'),
      this._get('time-pos'),
      this._get('duration'),
      this._get('media-title'),
      this._get('filename'),
      this._get('path'),
    ]);

    if (idle === undefined) {
      // 通信失败
      this._detach(new Error('mpv 通信失败'));
      this._setInfo(this._emptyInfo('mpv 连接已断开'));
      return this.info;
    }

    const dur = finite(duration) || 0;
    const pos = finite(timePos) || 0;
    const active = idle === false;
    if (!active) {
      this._setInfo({ ...this._emptyInfo('mpv 已连接，当前没有播放内容'), available: true, connected: true });
      return this.info;
    }
    const title =
      (typeof mediaTitle === 'string' && mediaTitle.trim()) ||
      (typeof filePath === 'string' && path.basename(filePath)) ||
      (typeof filename === 'string' && filename) ||
      'mpv 播放中';
    const paused = pause === true;
    this._setInfo({
      available: true,
      active: true,
      playing: !paused,
      paused,
      title: title.slice(0, 100),
      detail: 'mpv · IPC',
      duration: dur,
      position: pos,
      supports: { seekRel: true, seekAbs: dur > 0, prevNext: true, timeline: dur > 0 },
      source: 'mpv',
      sourceLabel: 'mpv 精准控制',
      idleReason: '',
    });
    return this.info;
  }

  _setInfo(next) {
    this.info = next;
    this.emit('status');
  }

  async _currentTime() {
    const [pos, dur] = await Promise.all([this._get('time-pos'), this._get('duration')]);
    return { position: finite(pos) || 0, duration: finite(dur) || 0 };
  }

  async handle(action, payload = {}) {
    if (!this.connected) {
      await this.probe(Date.now(), { force: true });
      if (!this.connected) return { ok: false, message: 'mpv 未连接（请使用 --input-ipc-server 启动 mpv）' };
    }
    try {
      if (action === 'play_pause') {
        const res = await this._request(['cycle', 'pause']);
        if (!res.ok) return { ok: false, message: `mpv 拒绝执行：${res.error}` };
        const pause = await this._get('pause');
        return { ok: true, paused: pause === true };
      }

      if (action === 'seek_rel' || action === 'seek_abs') {
        const { position, duration } = await this._currentTime();
        let target;
        let boundary = false;
        if (action === 'seek_rel') {
          const delta = Number(payload.delta) || 0;
          if (duration > 0) target = Math.min(Math.max(duration - 0.05, 0), Math.max(0, position + delta));
          else target = Math.max(0, position + delta);
          boundary = Math.abs(target - position) < 0.03;
        } else {
          if (duration <= 0) return { ok: false, message: '当前媒体没有可用时长，无法定位' };
          target = Math.min(Math.max(duration - 0.05, 0), Math.max(0, Number(payload.position) || 0));
          boundary = false;
        }
        if (boundary) {
          return {
            ok: true,
            boundary: true,
            position,
            message: (Number(payload.delta) || 0) < 0 ? '已经到开头了' : '已经到结尾了',
          };
        }
        const res = await this._request(['seek', target, 'absolute']);
        if (!res.ok) return { ok: false, message: `mpv 拒绝跳转：${res.error}` };
        return { ok: true, boundary: false, position: target, duration };
      }

      if (action === 'prev' || action === 'next') {
        const cmd = action === 'prev' ? 'playlist-prev' : 'playlist-next';
        const res = await this._request([cmd]);
        if (!res.ok) {
          const boundary = /no (previous|next)|playlist/i.test(res.error || '');
          return {
            ok: false,
            boundary,
            message: boundary ? (action === 'prev' ? '已经是第一个播放条目' : '已经是最后一个播放条目') : `mpv 拒绝执行：${res.error}`,
          };
        }
        return { ok: true };
      }
      return { ok: false, message: `不支持的动作：${action}` };
    } catch (error) {
      this._detach(error);
      return { ok: false, message: `mpv 控制失败：${error.message}` };
    }
  }

  describe() {
    return {
      connected: this.connected,
      socketPath: this.socketPath || this.sockets[0] || '',
      candidates: this.sockets,
      active: this.info.active,
      idleReason: this.info.idleReason || '',
    };
  }

  async stop() {
    this._detach(new Error('适配器已停止'));
  }
}

module.exports = { MpvAdapter, defaultSockets };
