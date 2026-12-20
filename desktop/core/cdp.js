'use strict';

const WebSocket = require('ws');
const { EventEmitter } = require('node:events');

const PROBE_INTERVAL_MS = 350;
const ENDPOINT_TIMEOUT_MS = 700;

/** 在页面上下文中收集所有可见 <video> 的状态。 */
const SNAPSHOT_EXPR = `(() => {
  const out = { title: document.title || '', url: location.href, focused: false, visibility: document.visibilityState || '', videos: [] };
  try { out.focused = document.hasFocus() && document.visibilityState === 'visible'; } catch (e) { out.focused = false; }
  const vids = Array.from(document.querySelectorAll('video'));
  for (let i = 0; i < vids.length; i++) {
    const v = vids[i];
    let style;
    try { style = getComputedStyle(v); } catch (e) { continue; }
    if (!style || style.display === 'none' || style.visibility === 'hidden') continue;
    const r = v.getBoundingClientRect();
    const w = Math.max(0, Math.min(window.innerWidth, r.right) - Math.max(0, r.left));
    const h = Math.max(0, Math.min(window.innerHeight, r.bottom) - Math.max(0, r.top));
    const area = Math.round(w * h);
    const ready = Number(v.readyState) || 0;
    if (area < 6000 && ready < 1) continue;
    if (ready < 1) continue;
    const dur = Number.isFinite(v.duration) ? v.duration : 0;
    out.videos.push({
      index: i,
      area,
      width: Math.round(w),
      height: Math.round(h),
      paused: !!v.paused,
      ended: !!v.ended,
      readyState: ready,
      duration: dur,
      position: Number.isFinite(v.currentTime) ? v.currentTime : 0,
    });
  }
  return out;
})()`;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function cleanTitle(raw) {
  let title = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!title) return '';
  // 常见视频站标题后缀，仅用于展示
  title = title.replace(/\s*[-–—|]\s*YouTube\s*$/i, '');
  title = title.replace(/\s*[-–—|]\s*Bilibili\s*$/i, '');
  if (title.length > 90) title = title.slice(0, 88) + '…';
  return title;
}

class CdpPage {
  constructor(targetId, wsUrl) {
    this.targetId = targetId;
    this.wsUrl = wsUrl;
    this.ws = null;
    this.openPromise = null;
    this.closed = false;
    this.nextId = 1;
    this.pending = new Map();
  }

  open() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return Promise.resolve(this);
    if (this.openPromise) return this.openPromise;
    this.closed = false;
    this.openPromise = new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(this.wsUrl, { perMessageDeflate: false, handshakeTimeout: 1500 });
      this.ws = ws;
      ws.on('open', () => {
        settled = true;
        resolve(this);
      });
      ws.on('message', (data) => this._onMessage(data));
      ws.on('error', (error) => {
        if (!settled) {
          settled = true;
          this.openPromise = null;
          reject(error);
        }
      });
      ws.on('close', () => {
        this.closed = true;
        this.openPromise = null;
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error('CDP 连接已关闭'));
        }
        this.pending.clear();
        if (!settled) {
          settled = true;
          reject(new Error('CDP 连接已关闭'));
        }
      });
    });
    return this.openPromise;
  }

  _onMessage(data) {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (typeof msg.id !== 'number') return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(msg.error.message || 'CDP 错误'));
    else p.resolve(msg.result || {});
  }

  request(method, params = {}, timeoutMs = 1500) {
    return new Promise((resolve, reject) => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        reject(new Error('CDP 未连接'));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('CDP 请求超时'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async evaluate(expression, { awaitPromise = false, timeoutMs = 1800 } = {}) {
    const result = await this.request(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise, userGesture: true },
      timeoutMs
    );
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description || result.exceptionDetails.text || '页面脚本异常';
      throw new Error(detail);
    }
    return result.result ? result.result.value : undefined;
  }

  close() {
    try {
      this.ws?.terminate();
    } catch {
      /* ignore */
    }
    this.ws = null;
    this.openPromise = null;
    this.closed = true;
  }
}

function emptyInfo(extra = {}) {
  return {
    available: false,
    active: false,
    playing: false,
    paused: null,
    title: '',
    detail: '',
    duration: 0,
    position: 0,
    supports: { seekRel: false, seekAbs: false, prevNext: false, timeline: false },
    source: 'cdp',
    sourceLabel: '浏览器精准控制',
    ...extra,
  };
}

/**
 * 浏览器 HTML5 视频精准适配器（Chrome DevTools Protocol）。
 * 可读取真实播放进度、时长、暂停状态，并精确设置 currentTime。
 */
class CdpAdapter extends EventEmitter {
  constructor({ port = 9222, browserName = '' } = {}) {
    super();
    this.port = port;
    this.browserName = browserName;
    this.pages = new Map(); // targetId -> CdpPage
    this._active = null; // { targetId, index }
    this._lastProbeAt = 0;
    this._probing = null;
    this._lastError = '';
    this._reachable = false;
    this._hadVideo = false;
    this.info = emptyInfo({ idleReason: '受控浏览器未启动' });
    this._lastSignature = '';
  }

  setBrowserName(name) {
    if (name) this.browserName = name;
  }

  endpoint() {
    return `http://127.0.0.1:${this.port}`;
  }

  async _fetchTargets() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ENDPOINT_TIMEOUT_MS);
    try {
      const res = await fetch(`${this.endpoint()}/json/list`, { signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = await res.json();
      if (!Array.isArray(list)) throw new Error('无效的目标列表');
      return list.filter(
        (t) =>
          t &&
          t.type === 'page' &&
          typeof t.webSocketDebuggerUrl === 'string' &&
          typeof t.url === 'string' &&
          !t.url.startsWith('devtools://') &&
          !t.url.startsWith('chrome-extension://')
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async probe(now = Date.now(), { force = false } = {}) {
    if (!force && now - this._lastProbeAt < PROBE_INTERVAL_MS) return this.info;
    if (this._probing) return this._probing;
    this._lastProbeAt = now;
    this._probing = this._doProbe(now).finally(() => {
      this._probing = null;
    });
    return this._probing;
  }

  async _doProbe(now) {
    let targets;
    try {
      targets = await this._fetchTargets();
      this._reachable = true;
      this._lastError = '';
    } catch (error) {
      this._reachable = false;
      this._lastError = error?.name === 'AbortError' ? '连接受控浏览器超时' : error?.message || '无法连接受控浏览器';
      for (const page of this.pages.values()) page.close();
      this.pages.clear();
      this._active = null;
      this._setInfo(emptyInfo({ idleReason: '受控浏览器未启动' }));
      return this.info;
    }

    const wanted = new Map(targets.map((t) => [String(t.id), t]));
    for (const [id, page] of this.pages) {
      const target = wanted.get(id);
      if (!target || target.webSocketDebuggerUrl !== page.wsUrl) {
        page.close();
        this.pages.delete(id);
      }
    }
    for (const target of targets) {
      const id = String(target.id);
      if (!this.pages.has(id)) {
        this.pages.set(id, new CdpPage(id, target.webSocketDebuggerUrl));
      }
    }

    const snapshots = [];
    await Promise.all(
      Array.from(this.pages.entries()).map(async ([id, page]) => {
        try {
          await page.open();
          const snap = await page.evaluate(SNAPSHOT_EXPR, { timeoutMs: 1200 });
          if (snap && Array.isArray(snap.videos)) snapshots.push({ id, snap });
        } catch {
          /* 页面可能正在导航或已关闭，下一轮重试 */
        }
      })
    );

    let best = null;
    for (const { id, snap } of snapshots) {
      for (const v of snap.videos) {
        const paused = !!v.paused || !!v.ended;
        let score = 0;
        if (snap.focused) score += 4000;
        if (!paused) score += 2000;
        if (v.ended) score -= 300;
        if (v.position > 0.5) score += 100;
        if (v.duration > 0) score += 50;
        score += Math.min(400, v.area / 2500);
        if (!best || score > best.score) {
          best = { score, targetId: id, index: v.index, video: v, snapshot: snap };
        }
      }
    }

    if (!best) {
      this._active = null;
      this._hadVideo = false;
      this._setInfo(
        emptyInfo({
          available: true,
          active: false,
          idleReason: targets.length ? '受控浏览器中当前页面没有视频' : '受控浏览器没有可用页面',
          pageCount: targets.length,
        })
      );
      return this.info;
    }

    const v = best.video;
    const paused = !!v.paused || !!v.ended;
    const duration = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
    const info = {
      available: true,
      active: true,
      playing: !paused,
      paused,
      title: cleanTitle(best.snapshot.title) || '网页视频',
      detail: `${this.browserName || 'Chromium 浏览器'} · HTML5`,
      duration,
      position: Number.isFinite(v.position) ? v.position : 0,
      supports: {
        seekRel: true,
        seekAbs: duration > 0,
        prevNext: false,
        timeline: duration > 0,
      },
      source: 'cdp',
      sourceLabel: '浏览器精准控制',
      focused: !!best.snapshot.focused,
      url: best.snapshot.url,
      videoCount: snapshots.reduce((n, s) => n + s.snap.videos.length, 0),
      idleReason: '',
    };
    this._active = { targetId: best.targetId, index: best.index };
    this._hadVideo = true;
    this._setInfo(info);
    return this.info;
  }

  _setInfo(next) {
    this.info = next;
    const sig = JSON.stringify([
      next.available,
      next.active,
      next.playing,
      next.paused,
      next.title,
      Math.round(next.position || 0),
      Math.round((next.duration || 0) * 10),
      next.idleReason,
    ]);
    if (sig !== this._lastSignature) {
      this._lastSignature = sig;
      this.emit('status');
    }
  }

  _activePage() {
    if (!this._active) return null;
    return this.pages.get(this._active.targetId) || null;
  }

  _noVideo(message = '受控浏览器中没有找到视频') {
    return { ok: false, code: 'no_video', message };
  }

  async _evalOnVideo(body, { awaitPromise = false } = {}) {
    const page = this._activePage();
    if (!page || !this._active) return this._noVideo();
    const idx = this._active.index;
    const expr = `(() => {
      const v = document.querySelectorAll('video')[${idx}];
      if (!v) return { __mukong: true, ok: false, code: 'no_video', message: '视频元素已消失，请重试' };
      const duration = (typeof v.duration === 'number' && isFinite(v.duration) && v.duration > 0) ? v.duration : 0;
      const current = (typeof v.currentTime === 'number' && isFinite(v.currentTime)) ? v.currentTime : 0;
      ${body}
    })()`;
    try {
      const result = await page.evaluate(expr, { awaitPromise, timeoutMs: 2200 });
      if (!result || typeof result !== 'object') return { ok: false, message: '浏览器返回了无效结果' };
      return result;
    } catch (error) {
      return { ok: false, message: `浏览器执行失败：${error.message}` };
    }
  }

  async handle(action, payload = {}) {
    if (!this._active) {
      // 主动探测一次，避免刚切到播放页时误判
      await this.probe(Date.now(), { force: true });
    }
    if (!this._active) return this._noVideo();

    if (action === 'play_pause') {
      const code = `
        if (v.paused || v.ended) {
          try { await v.play(); } catch (e) { return { ok: false, code: 'play_rejected', message: '浏览器未能开始播放，请先在电脑上点一下播放' }; }
          return { ok: true, paused: false, playing: true };
        }
        v.pause();
        return { ok: true, paused: true, playing: false };
      `;
      const expr = `(async () => {
        const v = document.querySelectorAll('video')[${this._active.index}];
        if (!v) return { ok: false, code: 'no_video', message: '视频元素已消失，请重试' };
        ${code}
      })()`;
      const page = this._activePage();
      if (!page) return this._noVideo();
      try {
        const result = await page.evaluate(expr, { awaitPromise: true, timeoutMs: 2500 });
        return result && typeof result === 'object' ? result : { ok: false, message: '浏览器返回了无效结果' };
      } catch (error) {
        return { ok: false, message: `浏览器执行失败：${error.message}` };
      }
    }

    if (action === 'seek_rel') {
      const delta = Number(payload.delta) || 0;
      const result = await this._evalOnVideo(`
        let target;
        if (duration > 0) target = Math.min(Math.max(duration - 0.05, 0), Math.max(0, current + (${delta})));
        else target = Math.max(0, current + (${delta}));
        const boundary = Math.abs(target - current) < 0.03;
        if (!boundary) {
          try { v.currentTime = target; } catch (e) { return { ok: false, message: '当前视频不支持跳转进度' }; }
        }
        return { ok: true, boundary, position: boundary ? current : target, paused: !!v.paused || !!v.ended, duration };
      `);
      if (result.ok && result.boundary) {
        result.message = delta < 0 ? '已经到开头了' : '已经到结尾了';
      }
      return result;
    }

    if (action === 'seek_abs') {
      const position = Number(payload.position) || 0;
      const result = await this._evalOnVideo(`
        if (duration <= 0) return { ok: false, message: '当前视频没有可用时长，无法定位' };
        const target = Math.min(Math.max(duration - 0.05, 0), Math.max(0, ${position}));
        try { v.currentTime = target; } catch (e) { return { ok: false, message: '当前视频不支持跳转进度' }; }
        return { ok: true, boundary: false, position: target, paused: !!v.paused || !!v.ended, duration };
      `);
      return result;
    }

    if (action === 'prev' || action === 'next') {
      return { ok: false, code: 'unsupported', message: '网页视频不支持直接切换上一集/下一集，已回退到媒体键' };
    }

    return { ok: false, code: 'unsupported', message: `不支持的动作：${action}` };
  }

  describe() {
    return {
      reachable: this._reachable,
      port: this.port,
      browserName: this.browserName,
      videoCount: this.info.videoCount || 0,
      active: !!this.info.active,
      lastError: this._lastError,
    };
  }

  async stop() {
    for (const page of this.pages.values()) page.close();
    this.pages.clear();
    this._active = null;
  }
}

module.exports = { CdpAdapter, CdpPage, SNAPSHOT_EXPR, cleanTitle, clamp };
