'use strict';

const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, clipboard, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { DesktopAgent } = require('./core/agent');
const { PROTOCOL } = require('./core/protocol');

if (process.env.MUKONG_USER_DATA) {
  app.setPath('userData', process.env.MUKONG_USER_DATA);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow = null;
let tray = null;
let agent = null;
let agentReady = Promise.resolve();
let startError = '';
let isQuitting = false;
let quitInProgress = false;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function appPath() {
  return app.getAppPath();
}

function trayIcon() {
  const name = process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png';
  const image = nativeImage.createFromPath(path.join(appPath(), 'assets', name));
  if (process.platform === 'darwin') {
    const sized = image.resize({ width: 18, height: 18 });
    sized.setTemplateImage(true);
    return sized;
  }
  return image.resize({ width: 20, height: 20 });
}

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  try {
    tray = new Tray(trayIcon());
    tray.setToolTip('幕控 · 手机遥控被控端');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '打开幕控面板', click: showWindow },
        { type: 'separator' },
        {
          label: '退出幕控',
          click: () => quitApp(),
        },
      ])
    );
    tray.on('click', showWindow);
    tray.on('double-click', showWindow);
  } catch (error) {
    console.error('无法创建托盘图标：', error);
  }
}

function createMenu() {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  const template = [
    {
      label: '幕控',
      submenu: [
        { label: '打开面板', click: showWindow },
        { type: 'separator' },
        { role: 'hide', label: '隐藏幕控' },
        { type: 'separator' },
        {
          label: '退出幕控',
          accelerator: 'Command+Q',
          click: () => quitApp(),
        },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'close', label: '关闭窗口' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1060,
    height: 820,
    minWidth: 900,
    minHeight: 680,
    show: false,
    title: '幕控 · 被控端',
    backgroundColor: '#07090f',
    icon: path.join(appPath(), 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 20, y: 22 },
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(appPath(), 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  mainWindow.loadFile(path.join(appPath(), 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    scheduleScreenshot();
  });
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function scheduleScreenshot() {
  const target = process.env.MUKONG_SCREENSHOT;
  if (!target) return;
  const wait = Number(process.env.MUKONG_SCREENSHOT_DELAY || 2400);
  setTimeout(async () => {
    try {
      const image = await mainWindow.webContents.capturePage();
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, image.toPNG());
      console.log(`[screenshot] ${target}`);
    } catch (error) {
      console.error('[screenshot] failed', error);
    } finally {
      if (process.env.MUKONG_SCREENSHOT_EXIT !== '0') {
        quitApp();
      }
    }
  }, Number.isFinite(wait) ? wait : 2400);
}

async function startAgent() {
  startError = '';
  if (agent) {
    try {
      await agent.stop();
    } catch {
      /* ignore */
    }
  }
  agent = new DesktopAgent({
    appPath: appPath(),
    userDataPath: app.getPath('userData'),
    version: PROTOCOL.APP_VERSION,
    focusGuard: async () => {
      if (mainWindow && mainWindow.isVisible() && mainWindow.isFocused()) {
        mainWindow.hide();
        await delay(180);
      }
    },
  });
  try {
    await agent.start();
  } catch (error) {
    startError = error?.message || '被控端启动失败';
    agent.log(`被控端启动失败：${startError}`, 'error');
  }
}

function failedSnapshot(errorText) {
  return {
    running: false,
    error: errorText || startError || '被控端尚未就绪',
    name: '',
    id: '',
    platform: process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform,
    version: PROTOCOL.APP_VERSION,
    port: PROTOCOL.HTTP_PORT,
    discoveryPort: PROTOCOL.DISCOVERY_PORT,
    cdpPort: PROTOCOL.CDP_PORT,
    addresses: [],
    urls: [],
    state: null,
    clients: [],
    logs: [],
    engine: null,
    trust: { supported: process.platform === 'darwin', granted: true },
    browser: { installed: false, name: '', controlledRunning: false },
    serverRunning: false,
  };
}

function registerIpc() {
  ipcMain.handle('agent:snapshot', async () => {
    await agentReady;
    if (!agent) return failedSnapshot('被控端尚未初始化');
    try {
      const snap = await agent.snapshot();
      snap.error = startError || '';
      return snap;
    } catch (error) {
      return failedSnapshot(error.message);
    }
  });

  ipcMain.handle('agent:launchBrowser', async () => {
    await agentReady;
    if (!agent) return { ok: false, message: '被控端尚未初始化' };
    try {
      return await agent.launchBrowser();
    } catch (error) {
      return { ok: false, message: error.message };
    }
  });

  ipcMain.handle('agent:requestAccessibility', async () => {
    await agentReady;
    if (!agent) return { granted: false };
    const result = await agent.requestAccessibility();
    return result;
  });

  ipcMain.handle('agent:openAccessibilitySettings', async () => {
    if (process.platform === 'darwin') {
      await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
    }
    return true;
  });

  ipcMain.handle('agent:openConsole', async () => {
    if (process.platform === 'darwin') {
      await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent');
    }
    return true;
  });

  ipcMain.handle('agent:restart', async () => {
    startError = '';
    agentReady = startAgent();
    await agentReady;
    if (!agent) return failedSnapshot('被控端尚未初始化');
    const snap = await agent.snapshot();
    snap.error = startError || '';
    return snap;
  });

  ipcMain.handle('agent:hideWindow', () => {
    mainWindow?.hide();
    return true;
  });

  ipcMain.handle('agent:copyText', (_event, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  ipcMain.handle('agent:quit', () => {
    quitApp();
    return true;
  });
}

app.on('second-instance', () => {
  showWindow();
});

app.whenReady().then(async () => {
  app.setAboutPanelOptions({
    applicationName: '幕控',
    applicationVersion: PROTOCOL.APP_VERSION,
    copyright: '局域网视频遥控被控端',
  });
  registerIpc();
  createMenu();
  agentReady = startAgent();
  createWindow();
  createTray();
  // 等待首轮启动，避免窗口首次查询快照时还没有结果
  await agentReady;
});

app.on('activate', () => {
  if (mainWindow) showWindow();
  else createWindow();
});

async function quitApp() {
  if (quitInProgress) return;
  quitInProgress = true;
  isQuitting = true;
  try {
    await Promise.race([Promise.resolve(agent && agent.stop()), delay(1600)]);
  } catch {
    /* ignore */
  }
  app.exit(0);
}

app.on('before-quit', (event) => {
  isQuitting = true;
  if (quitInProgress) return;
  event.preventDefault();
  quitApp();
});

app.on('window-all-closed', () => {
  // 关闭窗口只隐藏到托盘，只有显式退出才结束进程
});
