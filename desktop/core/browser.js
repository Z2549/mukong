'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const BROWSER_LABELS = Object.freeze({
  chrome: 'Google Chrome',
  msedge: 'Microsoft Edge',
  brave: 'Brave',
  chromium: 'Chromium',
  vivaldi: 'Vivaldi',
  arc: 'Arc',
});

function macCandidates() {
  const home = process.env.HOME || '';
  const apps = [
    ['chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
    ['msedge', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
    ['brave', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
    ['chromium', '/Applications/Chromium.app/Contents/MacOS/Chromium'],
    ['vivaldi', '/Applications/Vivaldi.app/Contents/MacOS/Vivaldi'],
    ['chrome', path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')],
    ['msedge', path.join(home, 'Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge')],
  ];
  return apps.map(([id, file]) => ({ id, name: BROWSER_LABELS[id], path: file }));
}

function winCandidates() {
  const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
  const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  const items = [
    ['chrome', path.join(pf, 'Google\\Chrome\\Application\\chrome.exe')],
    ['chrome', path.join(pf86, 'Google\\Chrome\\Application\\chrome.exe')],
    ['chrome', path.join(local, 'Google\\Chrome\\Application\\chrome.exe')],
    ['msedge', path.join(pf86, 'Microsoft\\Edge\\Application\\msedge.exe')],
    ['msedge', path.join(pf, 'Microsoft\\Edge\\Application\\msedge.exe')],
    ['brave', path.join(pf, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe')],
    ['brave', path.join(local, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe')],
    ['chromium', path.join(pf, 'Chromium\\Application\\chrome.exe')],
    ['vivaldi', path.join(local, 'Vivaldi\\Application\\vivaldi.exe')],
  ];
  return items.map(([id, file]) => ({ id, name: BROWSER_LABELS[id], path: file }));
}

function findInstalledBrowser(platform = process.platform, env = process.env) {
  if (env.MUKONG_BROWSER && fs.existsSync(env.MUKONG_BROWSER)) {
    return { id: 'chrome', name: 'Chromium 浏览器', path: env.MUKONG_BROWSER };
  }
  const list = platform === 'darwin' ? macCandidates() : platform === 'win32' ? winCandidates() : [];
  for (const item of list) {
    try {
      if (fs.existsSync(item.path)) return item;
    } catch {
      /* ignore */
    }
  }
  return null;
}

function browserNameFromEndpoint(browserString) {
  const raw = String(browserString || '');
  if (/HeadlessChrome/i.test(raw)) return 'Chrome (headless)';
  if (/Edg\//i.test(raw)) return 'Microsoft Edge';
  if (/Brave/i.test(raw)) return 'Brave';
  if (/Vivaldi/i.test(raw)) return 'Vivaldi';
  if (/Chromium/i.test(raw)) return 'Chromium';
  if (/Chrome/i.test(raw)) return 'Google Chrome';
  return raw.split('/')[0] || 'Chromium 浏览器';
}

async function probeCdpEndpoint(port = 9222, timeoutMs = 600) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: controller.signal });
    if (!res.ok) return null;
    const data = await res.json();
    return { browser: String(data.Browser || 'Chromium'), webSocketDebuggerUrl: data.webSocketDebuggerUrl || '' };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 启动一个启用远程调试端口的独立 Chromium 窗口。
 * Chrome 136+ 要求 --remote-debugging-port 必须配合非默认 --user-data-dir。
 */
async function launchControlledBrowser({
  platform = process.platform,
  port = 9222,
  profileDir,
  startPagePath,
  browserPath,
  timeoutMs = 15000,
  extraArgs = [],
}) {
  const existing = await probeCdpEndpoint(port, 500);
  const browser = browserPath
    ? { id: 'chrome', name: 'Chromium 浏览器', path: browserPath }
    : findInstalledBrowser(platform);
  if (!browser) {
    if (existing) {
      return { ok: true, alreadyRunning: true, browserName: existing.browser, message: '受控浏览器已在运行' };
    }
    return {
      ok: false,
      browserName: '',
      message: platform === 'darwin'
        ? '没有找到 Chrome / Edge / Brave 等 Chromium 浏览器，请先安装其中一个'
        : '没有找到 Chrome / Edge 等 Chromium 浏览器，请先安装其中一个',
    };
  }
  try {
    fs.mkdirSync(profileDir, { recursive: true });
  } catch {
    /* ignore */
  }
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate,MediaRouter',
    '--autoplay-policy=no-user-gesture-required',
    '--new-window',
    ...extraArgs,
  ];
  if (startPagePath && fs.existsSync(startPagePath)) {
    args.push(/^[a-z][a-z0-9+.-]*:\/\//i.test(startPagePath) ? startPagePath : pathToFileURL(startPagePath).href);
  }
  let childPid = 0;
  try {
    const child = spawn(browser.path, args, { detached: true, stdio: 'ignore', windowsHide: false });
    childPid = child.pid || 0;
    child.on('error', () => {});
    child.unref();
  } catch (error) {
    return { ok: false, browserName: browser.name, message: `无法启动浏览器：${error.message}` };
  }

  if (existing) {
    return {
      ok: true,
      alreadyRunning: true,
      browserName: BROWSER_LABELS[browser.id] || browserNameFromEndpoint(existing.browser),
      message: '已在受控浏览器中打开起始页',
      pid: childPid,
    };
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const endpoint = await probeCdpEndpoint(port, 600);
    if (endpoint) {
      return {
        ok: true,
        alreadyRunning: false,
        browserName: BROWSER_LABELS[browser.id] || endpoint.browser,
        message: `已启动 ${BROWSER_LABELS[browser.id] || browser.name}`,
        pid: childPid,
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  return { ok: false, browserName: browser.name, message: '浏览器启动超时，请稍后重试' };
}

module.exports = {
  BROWSER_LABELS,
  findInstalledBrowser,
  probeCdpEndpoint,
  browserNameFromEndpoint,
  launchControlledBrowser,
};
