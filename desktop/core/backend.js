'use strict';

const { execFile } = require('node:child_process');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { EventEmitter } = require('node:events');

const EXEC_TIMEOUT_MS = 4000;

function execFileAsync(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: EXEC_TIMEOUT_MS, maxBuffer: 1024 * 1024, ...options }, (error, stdout, stderr) => {
      if (error) {
        error.stdout = String(stdout || '');
        error.stderr = String(stderr || '');
        reject(error);
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function decodeHelperError(error) {
  const text = `${error?.message || ''} ${error?.stderr || ''}`;
  if (/not permitted|assistive|accessibility|trusted|1002/i.test(text)) {
    return '辅助功能权限未授予，请在系统设置中允许幕控控制电脑';
  }
  if (/ETIMEDOUT|timed out|timeout/i.test(text)) {
    return '按键辅助程序响应超时';
  }
  return text.trim() || '按键辅助程序执行失败';
}

/** macOS 按键后端：调用 Swift 编译的 mukong-helper。 */
class MacBackend extends EventEmitter {
  constructor(helperPath) {
    super();
    this.platform = 'darwin';
    this.label = 'macOS 原生按键';
    this.helperPath = helperPath;
    this.ready = false;
    this.lastError = '';
  }

  async init() {
    try {
      await fs.promises.access(this.helperPath, fs.constants.X_OK);
      const { stdout } = await this._exec(['trusted']);
      this.ready = true;
      this.lastError = '';
      return true;
    } catch (error) {
      this.ready = false;
      this.lastError = error?.message || 'helper 不存在';
      return false;
    }
  }

  async _exec(args) {
    try {
      return await execFileAsync(this.helperPath, args);
    } catch (error) {
      throw new Error(decodeHelperError(error));
    }
  }

  async frontmost() {
    try {
      const { stdout } = await this._exec(['frontmost']);
      const line = stdout.split('\n')[0].trim();
      const tab = line.indexOf('\t');
      const bundleId = (tab >= 0 ? line.slice(0, tab) : line).trim() || 'unknown';
      const name = (tab >= 0 ? line.slice(tab + 1) : bundleId).trim() || bundleId;
      return { id: bundleId.toLowerCase(), name, raw: bundleId };
    } catch {
      return { id: 'unknown', name: '未知应用', raw: 'unknown' };
    }
  }

  async trusted() {
    try {
      const { stdout } = await this._exec(['trusted']);
      return { supported: true, granted: stdout.trim() === '1' };
    } catch {
      return { supported: true, granted: false };
    }
  }

  async requestTrust() {
    try {
      const { stdout } = await this._exec(['request-trust']);
      return stdout.trim() === '1';
    } catch {
      return false;
    }
  }

  async perform(binding, repeat = 1) {
    const count = Math.max(1, Math.min(60, repeat | 0 || 1));
    if (binding.kind === 'media') {
      const { stdout } = await this._exec(['media', binding.key, '--count', String(count)]);
      if (!stdout.includes('OK')) throw new Error('媒体键发送失败');
      return;
    }
    const mac = binding.mac;
    const flagsHex = '0x' + (mac.flags || 0).toString(16);
    const { stdout } = await this._exec(['key', String(mac.vk), '--flags', flagsHex, '--count', String(count)]);
    if (!stdout.includes('OK')) throw new Error('按键发送失败');
  }

  async dispose() {}
}

/**
 * 常驻 PowerShell 宿主：一次性编译 C# P/Invoke，之后逐行交换 ASCII 命令。
 */
class PowerShellHost extends EventEmitter {
  constructor(scriptPath) {
    super();
    this.scriptPath = scriptPath;
    this.proc = null;
    this.ready = false;
    this.disposed = false;
    this.pending = null; // { resolve, reject, timer }
    this.chain = Promise.resolve();
    this.stderrTail = '';
    this.readyWaiters = [];
  }

  run(command) {
    const task = this.chain.then(() => this._runOnce(command));
    this.chain = task.catch(() => {});
    return task;
  }

  async _ensure() {
    if (this.ready && this.proc) return;
    if (this.disposed) throw new Error('按键辅助进程已关闭');
    if (this._starting) return this._starting;
    this._starting = new Promise((resolve, reject) => {
      const proc = spawn(
        'powershell.exe',
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-WindowStyle',
          'Hidden',
          '-File',
          this.scriptPath,
        ],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
      );
      this.proc = proc;
      this.ready = false;
      this.stderrTail = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this._starting = null;
        reject(new Error('Windows 按键辅助脚本启动超时'));
      }, 15000);

      const rl = readline.createInterface({ input: proc.stdout });
      rl.on('line', (line) => {
        const text = line.trim();
        if (!settled && text === 'READY') {
          settled = true;
          clearTimeout(timer);
          this.ready = true;
          this._starting = null;
          resolve();
          return;
        }
        if (this.pending) {
          const p = this.pending;
          this.pending = null;
          clearTimeout(p.timer);
          if (text.startsWith('ERR')) p.reject(new Error(text.slice(3).trim() || 'helper_error'));
          else p.resolve(text);
        }
      });
      proc.stderr.on('data', (chunk) => {
        this.stderrTail = (this.stderrTail + chunk.toString()).slice(-800);
      });
      const onDead = (reason) => {
        this.ready = false;
        this.proc = null;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this._starting = null;
          const detail = this.stderrTail.trim().split('\n').slice(-2).join(' ');
          reject(new Error(`Windows 按键辅助脚本不可用：${detail || reason || '未知错误'}`));
        }
        if (this.pending) {
          const p = this.pending;
          this.pending = null;
          clearTimeout(p.timer);
          p.reject(new Error('Windows 按键辅助脚本已退出'));
        }
        this.emit('down');
      };
      proc.on('error', (error) => onDead(error.message));
      proc.on('exit', (code) => onDead(`exit ${code}`));
    });
    return this._starting;
  }

  async _runOnce(command) {
    await this._ensure();
    const proc = this.proc;
    if (!proc || !this.ready) throw new Error('Windows 按键辅助脚本未就绪');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending && this.pending.timer === timer) {
          this.pending = null;
          reject(new Error('Windows 按键辅助脚本响应超时'));
        }
      }, 8000);
      this.pending = { resolve, reject, timer };
      try {
        proc.stdin.write(command + '\n');
      } catch (error) {
        clearTimeout(timer);
        this.pending = null;
        reject(error);
      }
    });
  }

  dispose() {
    this.disposed = true;
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      clearTimeout(p.timer);
      p.reject(new Error('按键辅助进程已关闭'));
    }
    try {
      this.proc?.stdin?.end();
      this.proc?.kill();
    } catch {
      /* ignore */
    }
    this.ready = false;
    this.proc = null;
  }
}

const WIN_FRIENDLY = Object.freeze({
  'chrome.exe': 'Google Chrome',
  'msedge.exe': 'Microsoft Edge',
  'brave.exe': 'Brave',
  'firefox.exe': 'Firefox',
  'opera.exe': 'Opera',
  'vivaldi.exe': 'Vivaldi',
  'arc.exe': 'Arc',
  'chromium.exe': 'Chromium',
  'potplayer.exe': 'PotPlayer',
  'potplayermini.exe': 'PotPlayer Mini',
  'potplayermini64.exe': 'PotPlayer Mini64',
  'vlc.exe': 'VLC',
  'mpv.exe': 'mpv',
  'microsoft.photos.exe': '照片',
  'applicationframehost.exe': '系统应用',
  'explorer.exe': '文件资源管理器',
});

function friendlyWindowsName(exe) {
  const id = exe.toLowerCase();
  if (WIN_FRIENDLY[id]) return WIN_FRIENDLY[id];
  const base = id.replace(/\.exe$/i, '').replace(/[-_]+/g, ' ').trim();
  if (!base) return '未知应用';
  return base.charAt(0).toUpperCase() + base.slice(1);
}

/** Windows 按键后端：常驻 PowerShell 辅助脚本。 */
class WindowsBackend extends EventEmitter {
  constructor(scriptPath) {
    super();
    this.platform = 'win32';
    this.label = 'Windows 原生按键';
    this.scriptPath = scriptPath;
    this.host = null;
    this.ready = false;
    this.lastError = '';
    this._initPromise = null;
  }

  async init() {
    if (this._initPromise) return this._initPromise;
    this._initPromise = (async () => {
      try {
        await fs.promises.access(this.scriptPath, fs.constants.R_OK);
        this.host = new PowerShellHost(this.scriptPath);
        this.host.on('down', () => {
          this.ready = false;
        });
        await this.host.run('FRONTMOST');
        this.ready = true;
        this.lastError = '';
        return true;
      } catch (error) {
        this.ready = false;
        this.lastError = error?.message || 'PowerShell 辅助脚本不可用';
        return false;
      }
    })();
    return this._initPromise;
  }

  async _run(command) {
    if (!this.host) throw new Error(this.lastError || '按键辅助脚本未初始化');
    try {
      const result = await this.host.run(command);
      this.ready = true;
      return result;
    } catch (error) {
      this.ready = false;
      this.lastError = error?.message || '按键发送失败';
      throw error;
    }
  }

  async frontmost() {
    try {
      const raw = (await this._run('FRONTMOST')).trim() || 'unknown';
      const id = raw.toLowerCase();
      return { id, name: friendlyWindowsName(id), raw: id };
    } catch {
      return { id: 'unknown', name: '未知应用', raw: 'unknown' };
    }
  }

  async trusted() {
    return { supported: true, granted: true };
  }

  async requestTrust() {
    return true;
  }

  async perform(binding, repeat = 1) {
    const count = Math.max(1, Math.min(60, repeat | 0 || 1));
    if (binding.kind === 'media') {
      await this._run(`MEDIA ${binding.key} ${count}`);
      return;
    }
    const win = binding.win;
    await this._run(`KEY ${Number(win.vk)} ${Number(win.flags || 0)} ${count}`);
  }

  async dispose() {
    try {
      this.host?.dispose();
    } catch {
      /* ignore */
    }
    this.host = null;
    this.ready = false;
  }
}

/** 其它平台或测试用：无原生按键能力。 */
class NullBackend extends EventEmitter {
  constructor(reason = '当前系统不支持原生按键') {
    super();
    this.platform = process.platform;
    this.label = '不可用';
    this.ready = false;
    this.lastError = reason;
  }

  async init() {
    return false;
  }

  async frontmost() {
    return { id: 'unknown', name: '未知应用', raw: 'unknown' };
  }

  async trusted() {
    return { supported: false, granted: false };
  }

  async requestTrust() {
    return false;
  }

  async perform() {
    throw new Error(this.lastError);
  }

  async dispose() {}
}

function createBackend({ platform = process.platform, appPath }) {
  if (platform === 'darwin') {
    return new MacBackend(path.join(appPath, 'helper', 'macos', 'mukong-helper'));
  }
  if (platform === 'win32') {
    return new WindowsBackend(path.join(appPath, 'helper', 'windows', 'mukong-helper.ps1'));
  }
  return new NullBackend();
}

module.exports = {
  MacBackend,
  WindowsBackend,
  NullBackend,
  PowerShellHost,
  createBackend,
  friendlyWindowsName,
  WIN_FRIENDLY,
};
