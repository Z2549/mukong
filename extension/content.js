/**
 * 幕控扩展 · 内容脚本（运行在 http/https 页面及其所有 iframe 中）。
 * 负责：发现页面里的 <video>、上报快照、执行手机指令（播放暂停 / 快进快退 / 定位 / 上下集 / 音量）。
 * 快照通过一次性 runtime.sendMessage 上报（不用长连接，避免 Service Worker 休眠时端口反复重连）；
 * 指令由后台通过 chrome.tabs.sendMessage 发来并等待结果。
 */
(() => {
  if (window.__mukongExtLoaded) return;
  window.__mukongExtLoaded = true;

  const MAX_VIDEOS = 8;
  const uidMap = new WeakMap();
  let nextUid = 1;
  let tickCount = 0;
  let timer = null;
  let debounceTimer = null;
  let lastSentSig = '';
  let lastSentAt = 0;
  let lastHadVideos = false;
  const bound = new WeakSet();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function runtimeAlive() {
    try {
      return !!(chrome && chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  }

  function uidOf(v) {
    let id = uidMap.get(v);
    if (!id) {
      id = 'v' + nextUid++;
      uidMap.set(v, id);
    }
    return id;
  }

  function round3(n) {
    return Math.round(n * 1000) / 1000;
  }

  /** 收集 <video>：deep=true 时递归进入开放 shadow root。 */
  function collectElements(deep) {
    const found = [];
    const seen = new Set();
    const walk = (root, depth) => {
      if (!root || depth > 6) return;
      let vids = [];
      try {
        vids = root.querySelectorAll('video');
      } catch {
        vids = [];
      }
      for (const v of vids) {
        if (!seen.has(v)) {
          seen.add(v);
          found.push(v);
        }
      }
      if (!deep) return;
      let all = [];
      try {
        all = root.querySelectorAll('*');
      } catch {
        all = [];
      }
      for (const el of all) {
        if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
      }
    };
    walk(document, 0);
    return found;
  }

  function infoOf(v) {
    let w = 0;
    let h = 0;
    try {
      const r = v.getBoundingClientRect();
      w = Math.max(0, Math.round(r.width || 0));
      h = Math.max(0, Math.round(r.height || 0));
    } catch {
      /* ignore */
    }
    let styleOk = true;
    try {
      // 尺寸已经太小不可能是播放器时就不必强制计算样式（省一次主线程样式计算）
      if (w >= 8 && h >= 8) {
        const cs = getComputedStyle(v);
        styleOk = cs.display !== 'none' && cs.visibility !== 'hidden';
      }
    } catch {
      /* ignore */
    }
    let paused = null;
    try {
      paused = typeof v.paused === 'boolean' ? v.paused : null;
    } catch {
      /* ignore */
    }
    let duration = 0;
    try {
      const d = Number(v.duration);
      if (Number.isFinite(d) && d > 0) duration = d;
    } catch {
      /* ignore */
    }
    let position = 0;
    try {
      const p = Number(v.currentTime);
      if (Number.isFinite(p) && p > 0) position = p;
    } catch {
      /* ignore */
    }
    let ended = false;
    try {
      ended = !!v.ended;
    } catch {
      /* ignore */
    }
    // 音量统一折算成 0–100 的百分比；静音视为 0
    let volume = null;
    try {
      const vol = Number(v.volume);
      if (Number.isFinite(vol)) volume = Math.round((v.muted ? 0 : Math.max(0, Math.min(1, vol))) * 100);
    } catch {
      /* ignore */
    }
    return {
      el: v,
      snap: {
        uid: uidOf(v),
        paused,
        duration: round3(duration),
        position: round3(position),
        volume,
        width: w,
        height: h,
        visible: styleOk && w >= 80 && h >= 45,
        ended,
      },
    };
  }

  function bindEvents(v) {
    if (bound.has(v)) return;
    bound.add(v);
    for (const ev of ['play', 'pause', 'ended', 'seeked', 'durationchange', 'loadedmetadata', 'emptied', 'volumechange']) {
      try {
        v.addEventListener(ev, () => scheduleSend(60), { passive: true });
      } catch {
        /* ignore */
      }
    }
  }

  let deepAlways = false;

  /** 当前页面视频列表：按画面面积从大到小，最多 8 个。 */
  function listVideos() {
    // 浅层扫描只查 document 里的 <video>，很快；深层（递归 shadow DOM）只在首次、
    // 每 15 个 tick，或确认页面存在 shadow DOM 视频后才做，避免在重页面上每秒全量遍历 DOM。
    const light = collectElements(false);
    const wantDeep = deepAlways || tickCount === 1 || tickCount % 15 === 0;
    let els = light;
    if (wantDeep) {
      const all = collectElements(true);
      if (all.length > light.length) deepAlways = true;
      els = all;
    }
    const items = [];
    for (const v of els) {
      bindEvents(v);
      items.push(infoOf(v));
    }
    items.sort((a, b) => b.snap.width * b.snap.height - a.snap.width * a.snap.height);
    return items.slice(0, MAX_VIDEOS);
  }

  function pageTitle() {
    try {
      return String(document.title || '').trim().slice(0, 120);
    } catch {
      return '';
    }
  }

  function makeSnapshot(videos) {
    return {
      href: String(location.href || ''),
      pageTitle: pageTitle(),
      videos,
    };
  }

  function snapshotNow() {
    return makeSnapshot(listVideos().map((it) => it.snap));
  }

  function sendMessageSafe(msg) {
    if (!runtimeAlive()) return;
    try {
      const p = chrome.runtime.sendMessage(msg);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {
      /* 扩展被重载后旧内容脚本失效，忽略 */
    }
  }

  function sendSnapshot(videos) {
    const now = Date.now();
    const snap = makeSnapshot(videos);
    const sig =
      snap.href +
      '|' +
      snap.pageTitle +
      '|' +
      snap.videos
        .map(
          (v) =>
            `${v.uid}:${v.paused}:${v.duration}:${Math.round(v.position)}:${v.volume}:${v.width}x${v.height}:${v.visible}:${v.ended}`
        )
        .join(';');
    lastSentSig = sig;
    lastSentAt = now;
    lastHadVideos = videos.length > 0;
    sendMessageSafe({ type: 'mk-snapshot', ...snap });
  }

  function tick() {
    if (!runtimeAlive()) {
      if (timer) clearInterval(timer);
      timer = null;
      return;
    }
    tickCount++;
    const videos = listVideos().map((it) => it.snap);
    const hasVideos = videos.length > 0;
    const anyPlaying = videos.some((v) => v.paused === false);
    const snap = makeSnapshot(videos);
    const sig =
      snap.href +
      '|' +
      snap.pageTitle +
      '|' +
      videos
        .map(
          (v) =>
            `${v.uid}:${v.paused}:${v.duration}:${Math.round(v.position)}:${v.volume}:${v.width}x${v.height}:${v.visible}:${v.ended}`
        )
        .join(';');
    const changed = sig !== lastSentSig;
    // 播放中每秒上报一次位置；暂停时位置不会变，只做较慢的保活（后台还会按签名去重）
    const period = anyPlaying ? 1000 : 8000;
    const due = hasVideos && Date.now() - lastSentAt >= period;
    if (hasVideos ? changed || due : changed && lastHadVideos) {
      sendSnapshot(videos);
    } else if (!hasVideos && changed) {
      // 还没有出现过视频：只更新本地签名，不唤醒后台
      lastSentSig = sig;
    }
  }

  /** 事件触发的快速上报（播放/暂停/跳转等），80ms 内合并多次。 */
  function scheduleSend(delay) {
    if (debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (!runtimeAlive()) return;
      const videos = listVideos().map((it) => it.snap);
      sendSnapshot(videos);
    }, delay);
  }

  /* ── 指令执行 ───────────────────────────── */

  function visibleEnough(el) {
    try {
      const r = el.getBoundingClientRect();
      if (!r || r.width < 8 || r.height < 8) return false;
      const cs = getComputedStyle(el);
      if (!cs) return true;
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      if (Number(cs.opacity) === 0) return false;
      return true;
    } catch {
      return false;
    }
  }

  function isDisabledEl(el) {
    try {
      if (el.disabled === true) return true;
      if (el.getAttribute('aria-disabled') === 'true') return true;
      if (el.classList && (el.classList.contains('disabled') || el.classList.contains('is-disabled'))) return true;
    } catch {
      /* ignore */
    }
    return false;
  }

  const NEXT_RE =
    /^(下一集|下一话|下一期|下集|下一个视频|下一部|观看下一集|播放下一集|跳过本集|next(\s+(video|episode))?)(\s*[:：].*)?$/i;
  const PREV_RE =
    /^(上一集|上一话|上一期|上集|上一个视频|上一部|观看上一集|播放上一集|previous(\s+(video|episode))?|prev)(\s*[:：].*)?$/i;
  const NEXT_SELECTORS = ['.ytp-next-button', '.bpx-player-ctrl-next', '[data-testid="next-episode"]'];
  const PREV_SELECTORS = ['.ytp-prev-button', '.bpx-player-ctrl-prev', '[data-testid="prev-episode"]'];

  function labelsOf(el) {
    const out = [];
    try {
      const aria = el.getAttribute('aria-label');
      if (aria) out.push(aria);
      const title = el.getAttribute('title');
      if (title) out.push(title);
      const txt = String(el.textContent || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (txt && txt.length <= 20) out.push(txt);
    } catch {
      /* ignore */
    }
    return out
      .map((s) =>
        s
          .replace(/[⌄▾▼▸►>›»\u2192\s]+$/g, '')
          .trim()
      )
      .filter(Boolean);
  }

  /**
   * 在页面里找“下一集 / 上一集”的可点控件（尽力而为，站点无关的启发式）：
   * 先看 YouTube / Bilibili 等常见播放器控件的固定选择器，再按可见按钮的文字 / aria-label / title 精确匹配。
   * @returns {{el: Element, disabled: boolean} | null}
   */
  function findEpisodeControl(direction) {
    const isNext = direction === 'next';
    const selectors = isNext ? NEXT_SELECTORS : PREV_SELECTORS;
    for (const sel of selectors) {
      let nodes = [];
      try {
        nodes = document.querySelectorAll(sel);
      } catch {
        nodes = [];
      }
      for (const el of nodes) {
        if (!visibleEnough(el)) continue;
        return { el, disabled: isDisabledEl(el) };
      }
    }

    const re = isNext ? NEXT_RE : PREV_RE;
    let nodes = [];
    try {
      nodes = document.querySelectorAll('a, button, [role="button"], [aria-label], [title]');
    } catch {
      nodes = [];
    }
    let enabledBest = null;
    let disabledBest = null;
    for (const el of nodes) {
      const labels = labelsOf(el);
      if (!labels.some((l) => re.test(l))) continue;
      if (!visibleEnough(el)) continue;
      let area = 0;
      try {
        const r = el.getBoundingClientRect();
        area = r.width * r.height;
      } catch {
        /* ignore */
      }
      const item = { el, disabled: isDisabledEl(el), area };
      if (item.disabled) {
        if (!disabledBest || item.area < disabledBest.area) disabledBest = item;
      } else if (!enabledBest || item.area < enabledBest.area) {
        enabledBest = item;
      }
    }
    const pick = enabledBest || disabledBest;
    return pick ? { el: pick.el, disabled: pick.disabled } : null;
  }

  function pickBestElement() {
    const items = listVideos();
    if (!items.length) return null;
    const cands = items.filter((it) => it.snap.visible);
    const pool = cands.length ? cands : items;
    const playing = pool.filter((it) => it.snap.paused === false);
    const use = playing.length ? playing : pool;
    use.sort((a, b) => b.snap.width * b.snap.height - a.snap.width * a.snap.height);
    return use[0].el;
  }

  function findTargetEl(uid) {
    if (uid) {
      const items = listVideos();
      const hit = items.find((it) => it.snap.uid === uid);
      if (hit) return hit.el;
    }
    return pickBestElement();
  }

  function result(extra) {
    return { ...extra, snapshot: snapshotNow() };
  }

  function fail(message) {
    return result({ ok: false, boundary: false, message });
  }

  async function stepEpisode(direction) {
    const ctl = findEpisodeControl(direction);
    if (!ctl) {
      return {
        ok: false,
        boundary: false,
        message: direction === 'next' ? '当前页面没有找到「下一集」按钮' : '当前页面没有找到「上一集」按钮',
      };
    }
    if (ctl.disabled) {
      return {
        ok: true,
        boundary: true,
        message: direction === 'next' ? '已经是最后一个了' : '已经是第一个了',
      };
    }
    try {
      ctl.el.click();
    } catch {
      return { ok: false, boundary: false, message: direction === 'next' ? '点击下一集失败' : '点击上一集失败' };
    }
    await sleep(120);
    return { ok: true, boundary: false, message: '' };
  }

  async function execute(msg) {
    const action = String(msg.action || '');

    if (action === 'prev' || action === 'next') {
      // 上下集不要求当前有视频：即使视频被移走，页面上的“下一集”按钮仍可点
      const r = await stepEpisode(action);
      return result(r);
    }

    const el = findTargetEl(msg.uid);
    if (!el) return { ok: false, boundary: false, message: '当前页面没有可控制的视频' };

    try {
      if (action === 'play_pause') {
        if (el.paused) {
          let p;
          try {
            p = el.play();
          } catch {
            return fail('浏览器阻止了自动播放，请先在页面上点一下播放');
          }
          try {
            if (p && typeof p.then === 'function') await p;
          } catch {
            return fail('浏览器阻止了自动播放，请先在页面上点一下播放');
          }
        } else {
          el.pause();
        }
        return result({ ok: true, boundary: false, message: '' });
      }

      if (action === 'volume_abs') {
        const level = Number(msg.level);
        if (!Number.isFinite(level)) return fail('无效的命令格式');
        const clamped = Math.max(0, Math.min(100, level));
        try {
          if (clamped <= 0) {
            // 0% 直接静音并归零，避免个别站点把 0 当作“恢复默认音量”
            el.muted = true;
            el.volume = 0;
          } else {
            el.muted = false;
            el.volume = clamped / 100;
          }
        } catch {
          return fail('当前视频不能调节音量');
        }
        return result({ ok: true, boundary: false, message: '' });
      }

      if (action === 'seek_rel') {
        const delta = Number(msg.delta);
        if (!Number.isFinite(delta)) return fail('无效的命令格式');
        const cur = Number.isFinite(el.currentTime) ? el.currentTime : 0;
        const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
        const backward = delta < 0;
        if (dur > 0) {
          const limit = Math.max(0, dur - 0.05);
          const target = Math.min(limit, Math.max(0, cur + delta));
          if (Math.abs(target - cur) < 0.03) {
            return result({
              ok: true,
              boundary: true,
              message: backward ? '已经到开头了' : '已经到结尾了',
            });
          }
          el.currentTime = target;
          return result({ ok: true, boundary: false, message: '' });
        }
        // 直播 / 时长未知：只做相对平移，不允许退到 0 之前
        const target = Math.max(0, cur + delta);
        if (Math.abs(target - cur) < 0.03) {
          return result({ ok: true, boundary: true, message: backward ? '已经到开头了' : '已经到结尾了' });
        }
        el.currentTime = target;
        return result({ ok: true, boundary: false, message: '' });
      }

      if (action === 'seek_abs') {
        const position = Number(msg.position);
        if (!Number.isFinite(position)) return fail('无效的命令格式');
        const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
        if (dur <= 0) return fail('当前视频不能定位进度');
        const limit = Math.max(0, dur - 0.05);
        const target = Math.min(limit, Math.max(0, position));
        el.currentTime = target;
        return result({ ok: true, boundary: false, message: '' });
      }

      return fail('无效的命令格式');
    } catch {
      return fail('页面执行失败');
    }
  }

  try {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || msg.type !== 'mk-exec') return undefined;
      execute(msg)
        .then((res) => sendResponse(res))
        .catch(() => sendResponse({ ok: false, boundary: false, message: '页面执行失败' }));
      return true; // 异步响应
    });
  } catch {
    /* 扩展上下文已失效 */
  }

  timer = setInterval(tick, 1000);
  tick();
})();
