/* 幕控扩展弹窗：显示与手机的连接状态、当前受控视频、活动日志，并保存手机地址。 */
(() => {
  const $ = (id) => document.getElementById(id);
  const addrEl = $('addr');
  const saveBtn = $('saveBtn');
  const formError = $('formError');
  const connHint = $('connHint');
  const statusPill = $('statusPill');
  const statusText = $('statusText');
  const mediaBadge = $('mediaBadge');
  const videoTitle = $('videoTitle');
  const videoHost = $('videoHost');
  const videoTime = $('videoTime');
  const barFill = $('barFill');
  const logsEl = $('logs');
  const reconnectBtn = $('reconnectBtn');
  const versionEl = $('version');
  const browserNameEl = $('browserName');

  let initialized = false;
  let dirty = false;
  let lastLogsSig = '';

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function fmtTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '--:--';
    const total = Math.floor(sec + 1e-6);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  function showFormError(text) {
    if (!text) {
      formError.hidden = true;
      formError.textContent = '';
      return;
    }
    formError.hidden = false;
    formError.textContent = text;
  }

  function renderStatus(s) {
    statusPill.className = 'pill';
    if (s.connected) {
      statusPill.classList.add('connected');
      statusText.textContent = `已连接 · ${s.serverName || '手机'}`;
    } else if (!s.savedRaw || !s.savedRaw.trim()) {
      statusPill.classList.add('off');
      statusText.textContent = '未配置';
    } else if (s.connecting) {
      statusPill.classList.add('connecting');
      statusText.textContent = '连接中…';
    } else if (s.error) {
      statusPill.classList.add('err');
      statusText.textContent = '未连接';
    } else {
      statusPill.classList.add('off');
      statusText.textContent = '未连接';
    }

    if (s.error) {
      connHint.textContent = s.error;
      connHint.classList.add('warn');
    } else if (s.connected) {
      connHint.textContent = `已连接 ${s.serverName || '手机'}${s.serverVersion ? '（v' + s.serverVersion + '）' : ''}，指令会实时作用于当前视频。`;
      connHint.classList.remove('warn');
    } else {
      connHint.textContent = '手机与电脑连接同一个 Wi-Fi；地址只需填一次，之后自动重连。';
      connHint.classList.remove('warn');
    }

    if (!initialized && !dirty && document.activeElement !== addrEl) {
      addrEl.value = s.savedRaw || '';
    }
  }

  function renderMedia(s) {
    const m = s.state;
    if (m && m.hasMedia) {
      videoTitle.textContent = m.title || '浏览器视频';
      videoTitle.classList.remove('empty');
      videoHost.textContent = m.detail || '网页视频';
      const dur = Number(m.duration) || 0;
      const pos = Number(m.position) || 0;
      videoTime.textContent = `${fmtTime(pos)} / ${fmtTime(dur)}`;
      barFill.style.width = dur > 0 ? `${Math.max(0, Math.min(100, (pos / dur) * 100))}%` : '0%';
      if (m.paused === false) {
        mediaBadge.textContent = '播放中';
        mediaBadge.className = 'mini badge playing';
      } else if (m.paused === true) {
        mediaBadge.textContent = '已暂停';
        mediaBadge.className = 'mini badge paused';
      } else {
        mediaBadge.textContent = '已连接视频';
        mediaBadge.className = 'mini badge';
      }
    } else {
      videoTitle.textContent = '在任意标签页播放视频即可被手机控制';
      videoTitle.classList.add('empty');
      videoHost.textContent = '—';
      videoTime.textContent = '--:-- / --:--';
      barFill.style.width = '0%';
      mediaBadge.textContent = '等待视频';
      mediaBadge.className = 'mini badge idle';
    }
  }

  function renderLogs(s) {
    const logs = Array.isArray(s.logs) ? s.logs : [];
    const sig = logs.map((l) => `${l.t}:${l.level}:${l.text}`).join('|');
    if (sig === lastLogsSig) return;
    lastLogsSig = sig;
    logsEl.textContent = '';
    if (!logs.length) {
      const li = document.createElement('li');
      li.className = 'muted';
      li.textContent = '还没有记录';
      logsEl.appendChild(li);
      return;
    }
    for (let i = logs.length - 1; i >= 0; i--) {
      const l = logs[i];
      const li = document.createElement('li');
      if (l.level === 'ok') li.className = 'ok';
      else if (l.level === 'warn') li.className = 'warn';
      const d = new Date(l.t || Date.now());
      const ts = document.createElement('span');
      ts.className = 't';
      ts.textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
      const tx = document.createElement('span');
      tx.textContent = String(l.text || '');
      li.appendChild(ts);
      li.appendChild(tx);
      logsEl.appendChild(li);
    }
  }

  async function poll() {
    let s;
    try {
      s = await chrome.runtime.sendMessage({ type: 'mk-status' });
    } catch {
      statusPill.className = 'pill err';
      statusText.textContent = '后台未响应';
      connHint.textContent = '扩展后台没有响应，可点「重新连接」或重新加载扩展。';
      connHint.classList.add('warn');
      return;
    }
    if (!s || !s.ok) return;
    initialized = true;
    if (versionEl) versionEl.textContent = s.version || '';
    if (browserNameEl) browserNameEl.textContent = s.browserName || '浏览器扩展';
    if (!dirty && document.activeElement !== addrEl) {
      addrEl.value = s.savedRaw || '';
    }
    renderStatus(s);
    renderMedia(s);
    renderLogs(s);
  }

  async function save() {
    const raw = addrEl.value.trim();
    saveBtn.disabled = true;
    showFormError('');
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'mk-config', server: raw });
      if (!resp || !resp.ok) {
        showFormError((resp && resp.error) || '保存失败，请重试');
        return;
      }
      dirty = false;
      addrEl.blur();
      saveBtn.textContent = '已保存';
      setTimeout(() => {
        saveBtn.textContent = '保存并连接';
      }, 1200);
      poll();
    } catch {
      showFormError('扩展后台没有响应');
    } finally {
      saveBtn.disabled = false;
    }
  }

  addrEl.addEventListener('input', () => {
    dirty = true;
    showFormError('');
  });
  addrEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      save();
    }
  });
  saveBtn.addEventListener('click', save);

  reconnectBtn.addEventListener('click', async () => {
    try {
      await chrome.runtime.sendMessage({ type: 'mk-reconnect' });
    } catch {
      /* ignore */
    }
    poll();
  });

  poll();
  setInterval(poll, 600);
})();
