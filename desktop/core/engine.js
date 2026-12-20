'use strict';

const { EventEmitter } = require('node:events');
const { formatTime, ACTION_LABELS } = require('./protocol');
const {
  isBrowserFront,
  profileKeyForFront,
  getProfile,
  bindingFor,
  arrowRepeats,
} = require('./keymap');

const DEFAULT_SELF_IDS = new Set([
  'com.mukong.desktop',
  'com.github.electron',
  'mukong',
  'mukong.exe',
  'electron',
  'electron.exe',
  '幕控',
]);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function round3(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
}

function initialAdapterInfo(reason) {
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
    idleReason: reason || '',
  };
}

/**
 * 控制引擎：探测各适配器 → 自动选择受控目标 → 分发手机命令 → 生成统一状态。
 */
class ControlEngine extends EventEmitter {
  constructor({
    backend,
    cdp,
    mpv,
    vlc,
    focusGuard,
    pollMs = 400,
    settleMs = 70,
    selfIds = DEFAULT_SELF_IDS,
    now = Date.now,
  }) {
    super();
    this.backend = backend;
    this.cdp = cdp;
    this.mpv = mpv;
    this.vlc = vlc;
    this.focusGuard = focusGuard || null;
    this.pollMs = pollMs;
    this.settleMs = settleMs;
    this.selfIds = selfIds;
    this.now = now;

    this.mode = 'auto';
    this.rev = 0;
    this.stopped = true;
    this.busy = false;
    this._refreshing = null;
    this._lastRefreshAt = 0;
    this._lastFrontQuery = 0;
    this._lastSelectionKey = '';
    this._timer = null;
    this._tickRunning = false;

    this.front = { id: 'unknown', name: '桌面应用', raw: 'unknown' };
    this.lastNonSelfFront = null;
    this.frontSelf = false;
    this.profileKey = 'generic';
    this.current = { kind: 'none', adapter: null, profileKey: 'generic', profile: getProfile('generic') };
    this.keyboardPaused = null;
    this.keyboardPausedKey = '';

    this.state = {
      rev: 0,
      mode: 'auto',
      source: 'none',
      sourceLabel: '正在探测受控目标',
      title: '',
      detail: '',
      hasMedia: false,
      paused: null,
      duration: 0,
      position: 0,
      supports: { seekRel: false, seekAbs: false, prevNext: false, timeline: false },
      serverTime: this.now(),
    };
  }

  async start() {
    this.stopped = false;
    try {
      await this.refresh({ forceProbe: true });
      this._publish();
    } catch (error) {
      this._log(`初始化探测失败：${error.message}`, 'error');
    }
    this._schedule();
  }

  async stop() {
    this.stopped = true;
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
    try {
      await Promise.allSettled([this.backend?.dispose?.(), this.cdp?.stop?.(), this.mpv?.stop?.(), this.vlc?.stop?.()]);
    } catch {
      /* ignore */
    }
  }

  _schedule() {
    if (this.stopped) return;
    this._timer = setTimeout(async () => {
      this._timer = null;
      if (this.stopped) return;
      if (!this._tickRunning && !this._refreshing && !this.busy) {
        this._tickRunning = true;
        try {
          await this.refresh();
          this._publish();
        } catch (error) {
          this._log(`状态探测异常：${error.message}`, 'error');
        } finally {
          this._tickRunning = false;
        }
      }
      this._schedule();
    }, this.pollMs);
  }

  _isSelf(front) {
    if (!front) return false;
    const id = String(front.id || '').toLowerCase();
    const name = String(front.name || '').toLowerCase();
    if (this.selfIds.has(id) || this.selfIds.has(name)) return true;
    return ['mukong', '幕控', 'electron'].includes(name);
  }

  _effectiveFront() {
    if (this.frontSelf) {
      return this.lastNonSelfFront || { id: 'unknown', name: '桌面应用', raw: 'unknown' };
    }
    return this.front;
  }

  _profileFor(front) {
    return profileKeyForFront(front?.id, this.backend?.platform || process.platform);
  }

  _isMpvFront(front) {
    const id = String(front?.id || '').toLowerCase();
    return this.backend?.platform === 'darwin' ? id === 'io.mpv' : id === 'mpv.exe';
  }

  _isVlcFront(front) {
    const id = String(front?.id || '').toLowerCase();
    return this.backend?.platform === 'darwin' ? id === 'org.videolan.vlc' : id === 'vlc.exe';
  }

  _select() {
    const cdp = this.cdp?.info || initialAdapterInfo();
    const mpv = this.mpv?.info || initialAdapterInfo();
    const vlc = this.vlc?.info || initialAdapterInfo();
    const front = this._effectiveFront();
    const browserFront = isBrowserFront(front.id);

    if (cdp.active && (browserFront || cdp.playing)) {
      return { kind: 'cdp', adapter: this.cdp, profileKey: this._profileFor(front), profile: getProfile(this._profileFor(front)) };
    }
    if (mpv.active && (this._isMpvFront(front) || mpv.playing)) {
      return { kind: 'mpv', adapter: this.mpv, profileKey: this._profileFor(front), profile: getProfile(this._profileFor(front)) };
    }
    if (vlc.active && (this._isVlcFront(front) || vlc.playing)) {
      return { kind: 'vlc', adapter: this.vlc, profileKey: this._profileFor(front), profile: getProfile(this._profileFor(front)) };
    }
    const profileKey = this._profileFor(front);
    return { kind: 'keys', adapter: null, profileKey, profile: getProfile(profileKey) };
  }

  async refresh({ forceProbe = false } = {}) {
    if (this.stopped && forceProbe && !this._refreshing) {
      // 允许测试或停止后显式调用一次
    }
    if (this._refreshing) {
      if (!forceProbe) return this._refreshing;
      try {
        await this._refreshing;
      } catch {
        /* ignore */
      }
    }
    this._refreshing = this._doRefresh(forceProbe).finally(() => {
      this._refreshing = null;
    });
    return this._refreshing;
  }

  async _doRefresh(forceProbe) {
    const now = this.now();

    // 1. 前台应用（节流，避免频繁启动辅助程序）
    if (forceProbe || now - this._lastFrontQuery >= 650) {
      this._lastFrontQuery = now;
      try {
        const f = await this.backend.frontmost();
        if (f && f.id && f.id !== 'unknown') {
          if (this._isSelf(f)) {
            this.frontSelf = true;
          } else {
            this.frontSelf = false;
            this.front = f;
            this.lastNonSelfFront = f;
          }
        } else if (this.frontSelf) {
          this.frontSelf = true;
        }
      } catch {
        /* 保留上一次前台信息 */
      }
    }

    // 2. 并行探测各适配器
    const probes = [];
    if (this.cdp) probes.push(this.cdp.probe(now, { force: forceProbe }).catch(() => {}));
    if (this.mpv) probes.push(this.mpv.probe(now, { force: forceProbe }).catch(() => {}));
    if (this.vlc) probes.push(this.vlc.probe(now, { force: forceProbe }).catch(() => {}));
    await Promise.all(probes);

    // 3. 自动选择
    const next = this._select();
    const front = this._effectiveFront();
    const selKey = `${next.kind}|${next.profileKey}|${front.id}`;
    if (selKey !== this._lastSelectionKey) {
      const first = !this._lastSelectionKey;
      this._lastSelectionKey = selKey;
      if (next.kind === 'keys' && this.keyboardPausedKey !== `${next.profileKey}|${front.id}`) {
        this.keyboardPaused = null;
        this.keyboardPausedKey = `${next.profileKey}|${front.id}`;
      }
      const label = this._selectionLabel(next, front);
      if (!first) this._log(`受控目标切换为：${label}`, 'target');
      else this._log(`当前受控目标：${label}`, 'target');
    }
    this.current = next;
    this.profileKey = next.profileKey;
    this._lastRefreshAt = now;
  }

  _selectionLabel(sel, front) {
    if (sel.kind === 'cdp') return '浏览器精准控制';
    if (sel.kind === 'mpv') return 'mpv 精准控制';
    if (sel.kind === 'vlc') return 'VLC 网页接口';
    return `键盘回退 · ${sel.profile.label}（${front?.name || '桌面应用'}）`;
  }

  _composeState() {
    const now = this.now();
    const sel = this.current;
    const front = this._effectiveFront();
    let base;

    if (sel.kind === 'cdp' || sel.kind === 'mpv' || sel.kind === 'vlc') {
      const info = sel.adapter.info;
      if (info && info.active) {
        base = {
          source: sel.kind,
          sourceLabel: info.sourceLabel || sel.kind,
          title: info.title || '正在播放',
          detail: info.detail || '',
          hasMedia: true,
          paused: info.paused === null || info.paused === undefined ? null : !!info.paused,
          duration: round3(info.duration || 0),
          position: round3(info.position || 0),
          supports: { ...info.supports },
          idleReason: '',
        };
      } else {
        base = this._keysOrUnavailable(front, sel);
      }
    } else {
      base = this._keysOrUnavailable(front, sel);
    }

    this.rev += 1;
    return {
      rev: this.rev,
      mode: this.mode,
      ...base,
      serverTime: now,
    };
  }

  _keysOrUnavailable(front, sel) {
    const ready = !!this.backend?.ready;
    if (!ready) {
      return {
        source: 'none',
        sourceLabel: '按键辅助不可用',
        title: this.backend?.lastError || '按键辅助未就绪',
        detail: '可在电脑端查看权限与安装说明',
        hasMedia: false,
        paused: null,
        duration: 0,
        position: 0,
        supports: { seekRel: false, seekAbs: false, prevNext: false, timeline: false },
        idleReason: this.backend?.lastError || '按键辅助未就绪',
      };
    }
    return {
      source: 'keys',
      sourceLabel: `键盘 · ${sel.profile.label}`,
      title: front?.name || '桌面应用',
      detail: sel.profile.label,
      hasMedia: true,
      paused: this.keyboardPaused,
      duration: 0,
      position: 0,
      supports: { seekRel: true, seekAbs: false, prevNext: true, timeline: false },
      idleReason: '',
    };
  }

  _publish() {
    const state = this._composeState();
    this.state = state;
    this.emit('state', state);
    return state;
  }

  _log(text, level = 'info') {
    this.emit('log', { ts: this.now(), level, text });
  }

  _describeCommand(cmd) {
    if (cmd.action === 'seek_rel') {
      const delta = Number(cmd.delta) || 0;
      return `${delta < 0 ? '快退' : '快进'} ${Math.abs(delta)} 秒`;
    }
    if (cmd.action === 'seek_abs') return `定位到 ${formatTime(Number(cmd.position) || 0)}`;
    return ACTION_LABELS[cmd.action] || cmd.action;
  }

  async _performKey(binding, repeat) {
    if (!binding) return { ok: false, message: '当前按键方案没有配置该动作' };
    if (!this.backend?.ready) {
      return { ok: false, message: this.backend?.lastError || '按键辅助不可用' };
    }
    try {
      if (this.focusGuard) {
        try {
          await this.focusGuard();
        } catch {
          /* 让出焦点失败时仍尝试发送 */
        }
      }
      await this.backend.perform(binding, repeat);
      return { ok: true };
    } catch (error) {
      return { ok: false, message: error?.message || '按键发送失败' };
    }
  }

  async execute(cmd) {
    this.busy = true;
    let result = { ok: false, message: '未知错误' };
    try {
      const now = this.now();
      if (!this.current || now - this._lastRefreshAt > 220) {
        await this.refresh({ forceProbe: true });
      }
      const sel = this.current;
      const kind = sel.kind;
      const adapter = sel.adapter;
      const front = this._effectiveFront();
      let via = kind === 'keys' ? 'keys' : kind;
      let boundary = false;

      const keyFallback = async (actionName) => {
        const pk = this._profileFor(front);
        const binding = bindingFor(pk, actionName);
        const res = await this._performKey(binding, 1);
        via = 'keys';
        return res;
      };

      if (kind === 'none') {
        result = { ok: false, message: '当前没有可控制的视频' };
      } else if (kind === 'keys') {
        if (cmd.action === 'play_pause') {
          result = await this._performKey(bindingFor(sel.profileKey, 'playPause'), 1);
          if (result.ok) {
            // 键盘模式无法读取真实状态：null 视为“当前正在播放”，按一次后变为暂停
            this.keyboardPaused = this.keyboardPaused === null ? true : !this.keyboardPaused;
            result.paused = this.keyboardPaused;
          }
        } else if (cmd.action === 'seek_rel') {
          const delta = Number(cmd.delta) || 0;
          if (delta === 0) {
            result = { ok: true, boundary: false };
          } else {
            const repeat = arrowRepeats(sel.profileKey, delta);
            const binding = bindingFor(sel.profileKey, delta < 0 ? 'seekBack' : 'seekFwd');
            result = await this._performKey(binding, repeat);
          }
        } else if (cmd.action === 'seek_abs') {
          result = { ok: false, message: '键盘模式无法获取时长，请左右拖动进度区域进行相对快进/快退' };
        } else if (cmd.action === 'prev' || cmd.action === 'next') {
          result = await this._performKey(bindingFor(sel.profileKey, cmd.action), 1);
        } else {
          result = { ok: false, message: `不支持的动作：${cmd.action}` };
        }
      } else {
        // 精准适配器
        if (cmd.action === 'play_pause') {
          result = await adapter.handle('play_pause', {});
        } else if (cmd.action === 'seek_rel') {
          result = await adapter.handle('seek_rel', { delta: Number(cmd.delta) || 0 });
        } else if (cmd.action === 'seek_abs') {
          if (adapter.info?.supports?.seekAbs === false) {
            result = { ok: false, message: '当前媒体没有可用时长，无法绝对定位' };
          } else {
            result = await adapter.handle('seek_abs', { position: Number(cmd.position) || 0 });
          }
        } else if (cmd.action === 'prev' || cmd.action === 'next') {
          if (adapter.info?.supports?.prevNext) {
            result = await adapter.handle(cmd.action, {});
          } else {
            // 例如 CDP：通用网页没有上一集/下一集接口，回退到媒体键
            result = await keyFallback(cmd.action);
            result.fallback = true;
          }
        } else {
          result = { ok: false, message: `不支持的动作：${cmd.action}` };
        }
      }

      if (!result || typeof result !== 'object') result = { ok: false, message: '受控端返回了无效结果' };
      if (result.ok === undefined) result.ok = true;
      boundary = !!result.boundary;
      if (result.fallback) via = 'keys';

      const ok = result.ok !== false;
      const extra = !ok && result.message ? `（${result.message}）` : boundary ? '（已到边界）' : '';
      this._log(`手机指令：${this._describeCommand(cmd)} → ${via} ${ok ? '成功' : '失败'}${extra}`, ok ? 'command' : 'warn');

      if (this.settleMs > 0) await delay(this.settleMs);
      await this.refresh({ forceProbe: true });
      this._publish();

      return {
        ok,
        action: cmd.action,
        via,
        boundary,
        message: result.message || (boundary ? '已经到边界了' : ''),
      };
    } catch (error) {
      this._log(`命令执行异常：${error.message}`, 'error');
      return { ok: false, action: cmd.action, via: 'none', boundary: false, message: error.message || '执行异常' };
    } finally {
      this.busy = false;
    }
  }

  describe() {
    const front = this._effectiveFront();
    return {
      mode: this.mode,
      selection: this.current.kind,
      selectionLabel: this._selectionLabel(this.current, front),
      frontmost: {
        id: front.id,
        name: front.name,
        self: this.frontSelf,
        lastNonSelf: this.lastNonSelfFront ? { ...this.lastNonSelfFront } : null,
      },
      keyboard: {
        ready: !!this.backend?.ready,
        label: this.backend?.label || '',
        lastError: this.backend?.lastError || '',
        profileKey: this.profileKey,
        profileLabel: getProfile(this.profileKey).label,
        pausedEstimate: this.keyboardPaused,
      },
      cdp: this.cdp ? this.cdp.describe() : null,
      mpv: this.mpv ? this.mpv.describe() : null,
      vlc: this.vlc ? this.vlc.describe() : null,
    };
  }
}

module.exports = { ControlEngine, DEFAULT_SELF_IDS };
