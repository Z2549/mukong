'use strict';

const { EventEmitter } = require('node:events');

const PROBE_MS = 700;
const REQUEST_TIMEOUT_MS = 800;

function finite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** VLC HTTP 接口适配器（默认 http://127.0.0.1:8080）。 */
class VlcAdapter extends EventEmitter {
  constructor({ url = process.env.VLC_URL || 'http://127.0.0.1:8080' } = {}) {
    super();
    this.url = String(url).replace(/\/+$/, '');
    this.info = this._emptyInfo('VLC 网页接口未开启');
    this._lastProbeAt = 0;
    this._probing = null;
    this._authRetry = false;
  }

  _emptyInfo(reason) {
    return {
      available: false,
      active: false,
      playing: false,
      paused: null,
      title: '',
      detail: 'VLC · HTTP',
      duration: 0,
      position: 0,
      supports: { seekRel: false, seekAbs: false, prevNext: false, timeline: false },
      source: 'vlc',
      sourceLabel: 'VLC 网页接口',
      idleReason: reason,
    };
  }

  async _get(params = '', withAuth = false) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const headers = {};
      if (withAuth) headers.Authorization = 'Basic ' + Buffer.from(':').toString('base64');
      const res = await fetch(`${this.url}/requests/status.json${params ? `?${params}` : ''}`, {
        signal: controller.signal,
        headers,
      });
      if (res.status === 401 && !withAuth) {
        return await this._get(params, true);
      }
      if (!res.ok) throw new Error(`VLC HTTP ${res.status}`);
      const text = await res.text();
      if (!text.trim()) return {};
      try {
        return JSON.parse(text);
      } catch {
        return {};
      }
    } finally {
      clearTimeout(timer);
    }
  }

  _titleFrom(status) {
    const info = status?.information || {};
    const categories = info.category || {};
    const meta = categories.meta || {};
    const pick = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
    const title =
      pick(meta.title) ||
      pick(meta.filename) ||
      pick(meta.now_playing) ||
      pick(status?.information?.title) ||
      pick(status?.information?.filename) ||
      'VLC 媒体';
    return title.slice(0, 100);
  }

  _statusToInfo(status) {
    const state = String(status?.state || 'stopped').toLowerCase();
    const active = state === 'playing' || state === 'paused';
    const duration = Math.max(0, finite(status?.length) || 0);
    const position = Math.max(0, finite(status?.time) || 0);
    const paused = state === 'paused';
    return {
      available: true,
      active,
      playing: state === 'playing',
      paused: active ? paused : null,
      title: active ? this._titleFrom(status) : '',
      detail: 'VLC · HTTP',
      duration: active ? duration : 0,
      position: active ? position : 0,
      supports: {
        seekRel: active && duration > 0,
        seekAbs: active && duration > 0,
        prevNext: active,
        timeline: active && duration > 0,
      },
      source: 'vlc',
      sourceLabel: 'VLC 网页接口',
      idleReason: active ? '' : 'VLC 网页接口已连接，当前没有播放内容',
    };
  }

  _setInfo(next) {
    this.info = next;
    this.emit('status');
  }

  async probe(now = Date.now(), { force = false } = {}) {
    if (!force && now - this._lastProbeAt < PROBE_MS) return this.info;
    if (this._probing) return this._probing;
    this._lastProbeAt = now;
    this._probing = this._doProbe().finally(() => {
      this._probing = null;
    });
    return this._probing;
  }

  async _doProbe() {
    try {
      const status = await this._get();
      this._setInfo(this._statusToInfo(status));
    } catch (error) {
      const reason = error?.name === 'AbortError' ? 'VLC 网页接口响应超时' : 'VLC 网页接口未开启';
      this._setInfo(this._emptyInfo(reason));
    }
    return this.info;
  }

  async handle(action, payload = {}) {
    let status;
    try {
      status = await this._get();
    } catch (error) {
      this._setInfo(this._emptyInfo('VLC 网页接口未开启'));
      return { ok: false, message: 'VLC 网页接口不可用，请使用 vlc --extraintf http 启动' };
    }
    const info = this._statusToInfo(status);
    if (!info.active) {
      return { ok: false, message: 'VLC 当前没有正在播放的媒体' };
    }

    try {
      if (action === 'play_pause') {
        await this._get('command=pl_pause');
        let after;
        try {
          after = await this._get();
        } catch {
          after = null;
        }
        const paused = after ? String(after.state).toLowerCase() === 'paused' : !info.paused;
        return { ok: true, paused };
      }

      if (action === 'seek_rel' || action === 'seek_abs') {
        const duration = finite(status.length) || 0;
        const current = finite(status.time) || 0;
        let target;
        let boundary = false;
        if (action === 'seek_rel') {
          const delta = Number(payload.delta) || 0;
          if (duration <= 0) return { ok: false, message: '当前媒体没有可用时长，无法跳转' };
          target = Math.min(Math.max(duration - 0.1, 0), Math.max(0, current + delta));
          boundary = Math.abs(target - current) < 0.03;
        } else {
          if (duration <= 0) return { ok: false, message: '当前媒体没有可用时长，无法定位' };
          target = Math.min(Math.max(duration - 0.1, 0), Math.max(0, Number(payload.position) || 0));
          boundary = false;
        }
        if (boundary) {
          return {
            ok: true,
            boundary: true,
            position: current,
            message: (Number(payload.delta) || 0) < 0 ? '已经到开头了' : '已经到结尾了',
          };
        }
        await this._get(`command=seek&val=${Math.round(target * 10) / 10}`);
        return { ok: true, boundary: false, position: target, duration };
      }

      if (action === 'prev' || action === 'next') {
        await this._get(action === 'prev' ? 'command=pl_previous' : 'command=pl_next');
        return { ok: true };
      }
      return { ok: false, message: `不支持的动作：${action}` };
    } catch (error) {
      return { ok: false, message: `VLC 控制失败：${error?.message || '未知错误'}` };
    }
  }

  describe() {
    return {
      available: this.info.available,
      url: this.url,
      active: this.info.active,
      idleReason: this.info.idleReason || '',
    };
  }

  async stop() {}
}

module.exports = { VlcAdapter };
