'use strict';

const http = require('node:http');
const dgram = require('node:dgram');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { WebSocketServer, WebSocket } = require('ws');

const {
  PROTOCOL,
  decode,
  encode,
  deviceReply,
  isDiscoveryRequest,
  isValidCommand,
} = require('./protocol');
const { createBackend } = require('./backend');
const { CdpAdapter } = require('./cdp');
const { MpvAdapter } = require('./mpv');
const { VlcAdapter } = require('./vlc');
const { ControlEngine } = require('./engine');
const {
  launchControlledBrowser,
  findInstalledBrowser,
  probeCdpEndpoint,
  browserNameFromEndpoint,
} = require('./browser');

const MAX_LOGS = 80;
const HEARTBEAT_MS = 15000;

function isPrivateIPv4(ip) {
  return /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
}

function localAddresses() {
  const result = [];
  const ifaces = os.networkInterfaces();
  for (const [name, entries] of Object.entries(ifaces)) {
    for (const entry of entries || []) {
      const family = typeof entry.family === 'string' ? entry.family : entry.family === 4 ? 'IPv4' : 'IPv6';
      if (family !== 'IPv4' || entry.internal) continue;
      let score = 0;
      if (isPrivateIPv4(entry.address)) score += 100;
      if (/^(en\d+|eth\d*|wlan\d*|wi-?fi|ethernet|以太网|WLAN)/i.test(name)) score += 50;
      if (/^(utun|awdl|llw|bridge|ap\d|gif|stf|vmnet|vboxnet|docker|veth|tun|tap)/i.test(name)) score -= 80;
      if (/^169\.254\./.test(entry.address)) score -= 100;
      result.push({ name, address: entry.address, score });
    }
  }
  result.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const seen = new Set();
  const usable = result.filter((item) => {
    if (seen.has(item.address)) return false;
    seen.add(item.address);
    if (/^(utun|awdl|llw|bridge|ap\d|gif|stf|vmnet|vboxnet|docker|veth|tun|tap)/i.test(item.name)) return false;
    if (/^169\.254\./.test(item.address)) return false;
    return true;
  });
  const privateOnes = usable.filter((item) => isPrivateIPv4(item.address));
  return privateOnes.length ? privateOnes : usable;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 幕控被控端核心代理（不依赖 Electron，可独立测试）。
 */
class DesktopAgent extends EventEmitter {
  constructor({
    appPath = path.join(__dirname, '..'),
    userDataPath = path.join(os.tmpdir(), 'mukong-desktop'),
    version = PROTOCOL.APP_VERSION,
    port = PROTOCOL.HTTP_PORT,
    discoveryPort = PROTOCOL.DISCOVERY_PORT,
    cdpPort = PROTOCOL.CDP_PORT,
    vlcUrl = process.env.VLC_URL || PROTOCOL.VLC_URL,
    hostName = process.env.MUKONG_NAME || '',
    focusGuard = null,
    backend = null,
    cdp = null,
    mpv = null,
    vlc = null,
    mpvSockets = undefined,
    now = Date.now,
  } = {}) {
    super();
    this.appPath = appPath;
    this.userDataPath = userDataPath;
    this.version = version;
    this.port = port;
    this.discoveryPort = discoveryPort;
    this.cdpPort = cdpPort;
    this.vlcUrl = vlcUrl;
    this.focusGuard = focusGuard;
    this.now = now;

    this.name = String(hostName || os.hostname().replace(/\.local$/i, '') || '我的电脑').slice(0, 40);
    this.id = crypto
      .createHash('sha1')
      .update(`${os.hostname()}|${process.platform}|${this.name}`)
      .digest('hex')
      .slice(0, 8);

    this.backend = backend || createBackend({ platform: process.platform, appPath });
    this.cdp = cdp || new CdpAdapter({ port: cdpPort });
    this.mpv = mpv || new MpvAdapter(mpvSockets ? { sockets: mpvSockets } : undefined);
    this.vlc = vlc || new VlcAdapter({ url: vlcUrl });

    this.engine = new ControlEngine({
      backend: this.backend,
      cdp: this.cdp,
      mpv: this.mpv,
      vlc: this.vlc,
      focusGuard: this.focusGuard,
      now,
    });

    this.clients = new Set();
    this.logs = [];
    this.running = false;
    this.httpServer = null;
    this.wss = null;
    this.udp = null;
    this._heartbeat = null;
    this._cmdChain = Promise.resolve();
    this._trustCache = { at: 0, value: { supported: true, granted: false } };
    this._lastDiscoveryLogAt = 0;
    this._lastClientSeq = 0;
    this._starting = null;

    this.engine.on('log', (entry) => this._pushLog(entry.text, entry.level));
    this.engine.on('state', (state) => {
      this._broadcast({ type: 'state', state });
    });
  }

  _pushLog(text, level = 'info') {
    const entry = { ts: this.now(), level, text: String(text).slice(0, 300) };
    this.logs.push(entry);
    if (this.logs.length > MAX_LOGS) this.logs.splice(0, this.logs.length - MAX_LOGS);
    this.emit('log', entry);
  }

  log(text, level = 'info') {
    this._pushLog(text, level);
  }

  _broadcast(message) {
    if (!this.clients.size) return;
    const raw = encode(message);
    for (const client of this.clients) {
      if (client.ws.readyState === WebSocket.OPEN) {
        try {
          client.ws.send(raw);
        } catch {
          /* ignore */
        }
      }
    }
  }

  _send(ws, message) {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(encode(message));
    } catch {
      /* ignore */
    }
  }

  async start() {
    if (this.running) return this.snapshot();
    if (this._starting) return this._starting;
    this._starting = this._doStart().finally(() => {
      this._starting = null;
    });
    return this._starting;
  }

  async _doStart() {
    let backendOk = false;
    try {
      backendOk = await this.backend.init();
    } catch {
      backendOk = false;
    }
    if (!backendOk) {
      this._pushLog(`按键辅助不可用：${this.backend.lastError || '初始化失败'}`, 'warn');
    }

    await this._startHttp();
    try {
      await this._startDiscovery();
    } catch (error) {
      this._pushLog(`设备发现服务启动失败（UDP ${this.discoveryPort}）：${error.message}`, 'warn');
    }
    await this.engine.start();
    this._startHeartbeat();
    this.running = true;

    const browser = findInstalledBrowser(process.platform);
    this._pushLog(
      browser ? `被控端已就绪，监听 TCP ${this.port} / UDP ${this.discoveryPort}` : `被控端已就绪（未找到 Chromium 浏览器，仍可使用 mpv/VLC/键盘控制）`,
      'system'
    );
    this._pushLog(`受控方式：自动选择（浏览器精准 → mpv → VLC → 键盘回退）`, 'system');
    return this.snapshot();
  }

  _startHttp() {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        if (req.method === 'GET' && (req.url === '/health' || req.url === '/health/')) {
          const body = encode({
            ok: true,
            app: 'mukong',
            version: this.version,
            name: this.name,
            platform: process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform,
          });
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'no-store',
          });
          res.end(body);
          return;
        }
        if (req.method === 'GET' && req.url === '/') {
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('幕控被控端正在运行。请用幕控 App 连接，或访问 /health 检查状态。\n');
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
      });

      this.httpServer = server;
      this.wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 64 * 1024 });
      this.wss.on('connection', (ws, req) => this._onConnection(ws, req));
      server.on('upgrade', (req, socket, head) => {
        let pathname = '';
        try {
          pathname = new URL(req.url, 'http://localhost').pathname;
        } catch {
          pathname = '';
        }
        if (pathname !== PROTOCOL.WS_PATH) {
          socket.destroy();
          return;
        }
        this.wss.handleUpgrade(req, socket, head, (ws) => {
          this.wss.emit('connection', ws, req);
        });
      });

      const onError = (error) => {
        reject(new Error(error.code === 'EADDRINUSE' ? `端口 ${this.port} 已被占用` : error.message));
      };
      server.once('error', onError);
      server.listen(this.port, '0.0.0.0', () => {
        server.removeListener('error', onError);
        this.port = server.address().port;
        this.portReady = true;
        resolve();
      });
    });
  }

  _startDiscovery() {
    return new Promise((resolve, reject) => {
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.udp = socket;
      socket.on('error', (error) => {
        if (!this.running) {
          this._pushLog(`设备发现服务异常：${error.message}`, 'warn');
        }
      });
      socket.on('message', (msg, rinfo) => {
        const parsed = decode(msg);
        if (!isDiscoveryRequest(parsed)) return;
        const reply = deviceReply({
          id: this.id,
          name: this.name,
          platform: process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform,
          port: this.port,
          version: this.version,
        });
        try {
          socket.send(reply, rinfo.port, rinfo.address);
        } catch {
          /* ignore */
        }
        const now = Date.now();
        if (now - this._lastDiscoveryLogAt > 8000) {
          this._lastDiscoveryLogAt = now;
          this._pushLog(`收到 ${rinfo.address} 的设备发现请求，已应答`, 'net');
        }
      });
      socket.once('error', reject);
      socket.bind(this.discoveryPort, '0.0.0.0', () => {
        socket.removeListener('error', reject);
        // 绑定后再挂一次常规错误监听，避免未捕获异常
        socket.on('error', () => {});
        try {
          socket.setBroadcast(true);
        } catch {
          /* ignore */
        }
        this.discoveryPort = socket.address().port;
        resolve();
      });
    });
  }

  _welcome(session) {
    return {
      type: 'welcome',
      session,
      server: {
        name: this.name,
        platform: process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform,
        version: this.version,
      },
      state: this.engine.state,
    };
  }

  _onConnection(ws, req) {
    this._lastClientSeq += 1;
    const client = {
      cid: `c${this._lastClientSeq}`,
      ws,
      session: `s-${crypto.randomBytes(3).toString('hex')}`,
      remote: String(req.socket.remoteAddress || '').replace(/^::ffff:/, ''),
      name: '',
      hello: false,
      alive: true,
      connectedAt: Date.now(),
    };
    this.clients.add(client);

    // 连接建立后立即发送 welcome（协议要求）
    this._send(ws, this._welcome(client.session));

    ws.on('pong', () => {
      client.alive = true;
    });
    ws.on('message', (raw) => {
      client.alive = true;
      const message = decode(raw);
      if (!message) {
        this._send(ws, { type: 'error', code: 'bad_request', message: '无效的 JSON 消息' });
        return;
      }
      this._onClientMessage(client, message);
    });
    ws.on('close', () => {
      this.clients.delete(client);
      this._pushLog(`手机连接已断开：${client.name || client.remote}`, 'net');
    });
    ws.on('error', () => {
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
    });
  }

  _onClientMessage(client, message) {
    if (message.type === 'hello') {
      const first = !client.hello;
      client.hello = true;
      client.name = String(message.name || '安卓设备').replace(/[\r\n\t]/g, ' ').slice(0, 40) || '安卓设备';
      client.version = String(message.version || '').slice(0, 20);
      this._send(client.ws, this._welcome(client.session));
      this._pushLog(`手机已连接：${client.name}（${client.remote}）`, 'net');
      this._send(client.ws, { type: 'state', state: this.engine.state });
      if (first) this.emit('client', { type: 'connected', name: client.name, remote: client.remote });
      return;
    }

    if (message.type === 'cmd') {
      if (!isValidCommand(message)) {
        this._send(client.ws, {
          type: 'ack',
          id: typeof message.id === 'string' ? message.id : '',
          ok: false,
          action: String(message.action || ''),
          via: 'none',
          boundary: false,
          message: '无效的命令格式',
        });
        return;
      }
      const cmd = { ...message };
      this._cmdChain = this._cmdChain
        .then(async () => {
          const result = await this.engine.execute(cmd);
          this._send(client.ws, {
            type: 'ack',
            id: typeof message.id === 'string' ? message.id : '',
            ok: result.ok,
            action: cmd.action,
            via: result.via,
            boundary: !!result.boundary,
            message: result.message || '',
          });
        })
        .catch((error) => {
          this._send(client.ws, {
            type: 'ack',
            id: typeof message.id === 'string' ? message.id : '',
            ok: false,
            action: cmd.action,
            via: 'none',
            boundary: false,
            message: error.message || '执行失败',
          });
        });
      return;
    }

    if (message.type === 'ping') {
      this._send(client.ws, { type: 'pong', t: message.t });
      return;
    }

    this._send(client.ws, { type: 'error', code: 'bad_request', message: `未知消息类型：${message.type}` });
  }

  _startHeartbeat() {
    if (this._heartbeat) clearInterval(this._heartbeat);
    this._heartbeat = setInterval(() => {
      for (const client of this.clients) {
        if (!client.alive) {
          try {
            client.ws.terminate();
          } catch {
            /* ignore */
          }
          continue;
        }
        client.alive = false;
        try {
          client.ws.ping();
        } catch {
          /* ignore */
        }
      }
    }, HEARTBEAT_MS);
    if (this._heartbeat.unref) this._heartbeat.unref();
  }

  async _trustStatus() {
    const now = Date.now();
    if (now - this._trustCache.at < 1500) return this._trustCache.value;
    let value;
    try {
      value = await this.backend.trusted();
    } catch {
      value = { supported: true, granted: false };
    }
    this._trustCache = { at: Date.now(), value };
    return value;
  }

  async launchBrowser() {
    const result = await launchControlledBrowser({
      platform: process.platform,
      port: this.cdpPort,
      profileDir: path.join(this.userDataPath, 'controlled-browser'),
      startPagePath: path.join(this.appPath, 'assets', 'browser-start.html'),
    });
    if (result.ok) {
      if (result.browserName) this.cdp.setBrowserName(result.browserName);
      this._pushLog(
        result.alreadyRunning
          ? `受控浏览器已在运行（调试端口 ${this.cdpPort}）`
          : `已打开受控浏览器：${result.browserName}（独立配置目录，调试端口 ${this.cdpPort}）`,
        'system'
      );
      setTimeout(() => {
        this.engine
          .refresh({ forceProbe: true })
          .then(() => this.engine._publish())
          .catch(() => {});
      }, 500);
    } else {
      this._pushLog(`打开受控浏览器失败：${result.message}`, 'error');
    }
    return result;
  }

  async requestAccessibility() {
    try {
      const trusted = await this.backend.requestTrust();
      this._trustCache = { at: Date.now(), value: { supported: true, granted: !!trusted } };
      this._pushLog(trusted ? '辅助功能权限已授权' : '已请求辅助功能权限，请在系统设置中打开开关', 'system');
      return { granted: !!trusted };
    } catch (error) {
      return { granted: false, message: error.message };
    }
  }

  async snapshot() {
    const trust = await this._trustStatus();
    const browser = findInstalledBrowser(process.platform);
    const cdpEndpoint = this.cdp ? await probeCdpEndpoint(this.cdpPort, 250).catch(() => null) : null;
    if (cdpEndpoint && this.cdp) this.cdp.setBrowserName(browserNameFromEndpoint(cdpEndpoint.browser));
    const addresses = localAddresses();
    const port = this.httpServer && this.httpServer.listening ? this.httpServer.address().port : this.port;
    const describe = this.engine.describe();
    describe.cdp = {
      ...(describe.cdp || {}),
      endpointReachable: !!cdpEndpoint,
      debugPort: this.cdpPort,
    };
    return {
      running: this.running,
      name: this.name,
      id: this.id,
      platform: process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform,
      version: this.version,
      port,
      discoveryPort: this.discoveryPort,
      cdpPort: this.cdpPort,
      profileDir: path.join(this.userDataPath, 'controlled-browser'),
      addresses: addresses.map((a) => a.address),
      urls: addresses.map((a) => `${a.address}:${port}`),
      state: this.engine.state,
      clients: Array.from(this.clients).map((c) => ({
        cid: c.cid,
        name: c.name || '连接中…',
        remote: c.remote,
        hello: c.hello,
        connectedAt: c.connectedAt,
      })),
      logs: this.logs.slice(-MAX_LOGS),
      engine: describe,
      trust,
      browser: {
        installed: !!browser,
        name: browser ? browser.name : '',
        controlledRunning: !!cdpEndpoint,
        endpoint: cdpEndpoint,
      },
      serverRunning: !!(this.httpServer && this.httpServer.listening),
    };
  }

  async stop() {
    this.running = false;
    if (this._heartbeat) clearInterval(this._heartbeat);
    this._heartbeat = null;
    for (const client of this.clients) {
      try {
        client.ws.terminate();
      } catch {
        /* ignore */
      }
    }
    this.clients.clear();
    if (this.wss) {
      try {
        this.wss.close();
      } catch {
        /* ignore */
      }
    }
    if (this.httpServer) {
      try {
        this.httpServer.close();
      } catch {
        /* ignore */
      }
      this.httpServer = null;
    }
    if (this.udp) {
      try {
        this.udp.close();
      } catch {
        /* ignore */
      }
      this.udp = null;
    }
    try {
      await this.engine.stop();
    } catch {
      /* ignore */
    }
  }
}

module.exports = { DesktopAgent, localAddresses, isPrivateIPv4 };
