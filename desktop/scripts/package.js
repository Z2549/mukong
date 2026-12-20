#!/usr/bin/env node
'use strict';

/**
 * 幕控桌面端打包脚本
 * ------------------
 * 用法：
 *   node scripts/package.js mac    只打 macOS（.app 目录 + zip）
 *   node scripts/package.js win    只打 Windows（免安装目录 + zip，可在 macOS 上交叉产出）
 *   node scripts/package.js all    两者都打
 *
 * 说明：
 * - 使用 @electron/packager 的一体化应用目录（asar: false），保证 helper 原生二进制与
 *   Windows PowerShell 脚本以真实文件存在，被控端可以直接 execFile / 拉起。
 * - Electron 运行时 zip 从本地缓存目录（默认 desktop/.cache-electron，或 MUKONG_ELECTRON_ZIP_DIR）
 *   读取，不依赖打包时联网。文件名需为 electron-v<version>-<platform>-<arch>.zip。
 * - 产出目录默认是 <仓库>/release/desktop（或 MUKONG_RELEASE_DIR）。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const DESKTOP = path.resolve(__dirname, '..');
const ROOT = path.resolve(DESKTOP, '..');
const PKG = require(path.join(DESKTOP, 'package.json'));
const ELECTRON_VERSION = String((PKG.devDependencies && PKG.devDependencies.electron) || '').replace(/^[^\d]*/, '');
const ZIP_DIR = path.resolve(process.env.MUKONG_ELECTRON_ZIP_DIR || path.join(DESKTOP, '.cache-electron'));
const OUT_DIR = path.resolve(process.env.MUKONG_RELEASE_DIR || path.join(ROOT, 'release', 'desktop'));
const APP_NAME = PKG.productName || 'MuKong';
const VERSION = PKG.version || '1.0.0';

const TARGETS = {
  mac: { platform: 'darwin', arch: process.env.MUKONG_MAC_ARCH || (process.arch === 'arm64' ? 'arm64' : 'x64'), tag: 'macOS' },
  win: { platform: 'win32', arch: 'x64', tag: 'Windows' },
};

// ── 只保留运行时需要的文件 ───────────────────────────────

const KEEP_NAMES = new Set([
  'package.json', 'main.js', 'preload.js',
  'core', 'renderer', 'assets',
  'node_modules', 'node_modules/ws',
  'helper', 'helper/macos', 'helper/windows',
  'helper/macos/mukong-helper',
  'helper/windows/mukong-helper.ps1',
]);
const KEEP_PREFIXES = [
  'core/', 'renderer/', 'assets/', 'node_modules/ws/',
];

function keep(absPath) {
  if (!absPath || absPath === '.' || absPath === DESKTOP) return true;
  // @electron/packager 把源目录内的路径以 '/package.json'、'/core' 这种形式传给 ignore
  let rel;
  if (absPath.startsWith(DESKTOP + path.sep)) rel = absPath.slice(DESKTOP.length + 1);
  else rel = absPath.replace(/^\/+/, '');
  rel = rel.split(path.sep).join('/');
  if (KEEP_NAMES.has(rel)) return true;
  return KEEP_PREFIXES.some((p) => rel.startsWith(p));
}

const ignore = (absPath) => !keep(absPath);

// ── 平台相关参数 ─────────────────────────────────────────

function packagerOptions(target) {
  const common = {
    dir: DESKTOP,
    out: OUT_DIR,
    name: APP_NAME,
    electronVersion: ELECTRON_VERSION,
    electronZipDir: ZIP_DIR,
    platform: target.platform,
    arch: target.arch,
    asar: false,
    prune: true,
    overwrite: true,
    ignore,
    appVersion: VERSION,
    appCopyright: `Copyright © 2026 ${APP_NAME}`,
    quiet: true,
    download: { quiet: true },
  };
  if (target.platform === 'darwin') {
    return {
      ...common,
      icon: path.join(DESKTOP, 'assets', 'icon.icns'),
      appBundleId: 'com.mukong.desktop',
      appCategoryType: 'public.app-category.utilities',
      extendInfo: {
        CFBundleDisplayName: APP_NAME,
        CFBundleName: APP_NAME,
        NSHighResolutionCapable: true,
        LSMinimumSystemVersion: '12.0',
        NSHumanReadableCopyright: `Copyright © 2026 ${APP_NAME}`,
      },
    };
  }
  return {
    ...common,
    icon: path.join(DESKTOP, 'assets', 'icon.ico'),
    win32metadata: {
      CompanyName: APP_NAME,
      FileDescription: '幕控被控端 - 接收安卓手机的播放控制',
      ProductName: APP_NAME,
      InternalName: APP_NAME,
      OriginalFilename: `${APP_NAME}.exe`,
      LegalCopyright: `Copyright © 2026 ${APP_NAME}`,
    },
  };
}

// ── 工具函数 ─────────────────────────────────────────────

function ensureElectronZip(target) {
  const zipName = `electron-v${ELECTRON_VERSION}-${target.platform}-${target.arch}.zip`;
  const zipPath = path.join(ZIP_DIR, zipName);
  if (!fs.existsSync(zipPath)) {
    throw new Error(
      `缺少 Electron 运行时：${zipPath}\n` +
      `请先下载 ${zipName} 放到 ${ZIP_DIR}（或设置 MUKONG_ELECTRON_ZIP_DIR）。\n` +
      `官方地址：https://github.com/electron/electron/releases/download/v${ELECTRON_VERSION}/${zipName}`
    );
  }
  return zipPath;
}

async function exists(p) {
  try { await fsp.access(p); return true; } catch { return false; }
}

async function zipFolder(folder, zipPath) {
  await fsp.rm(zipPath, { force: true });
  // 用 zip 而不是 ditto：不写入 __MACOSX 资源分支（Windows 解压后干净），并保留可执行位
  execFileSync('zip', ['-r', '-y', '-q', zipPath, path.basename(folder), '-x', '*.DS_Store', '-x', '__MACOSX/*'], {
    cwd: path.dirname(folder),
    stdio: 'inherit',
  });
}

function humanSize(bytes) {
  if (bytes > 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (bytes > 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

async function dirSize(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    const entries = await fsp.readdir(cur, { withFileTypes: true });
    for (const e of entries) {
      const p = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) total += (await fsp.stat(p)).size;
    }
  }
  return total;
}

// ── 单个平台的打包流程 ───────────────────────────────────

/**
 * 修改 Info.plist / 图标后 Electron 自带的签名会失效，Apple Silicon 上会拒绝启动。
 * 在 macOS 本机打包时统一做一次 ad-hoc 签名（无需开发者证书）。
 */
async function adhocSign(appPath) {
  if (process.platform !== 'darwin') return;
  const helper = path.join(appPath, 'Contents', 'Resources', 'app', 'helper', 'macos', 'mukong-helper');
  try {
    execFileSync('codesign', ['--force', '--sign', '-', '--timestamp=none', helper], { stdio: 'pipe' });
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', appPath], { stdio: 'pipe' });
    execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'pipe' });
    console.log('  ✓ 已做 ad-hoc 签名');
  } catch (err) {
    const detail = err && err.stderr ? String(err.stderr).trim().split('\n').slice(-2).join(' | ') : (err && err.message) || String(err);
    throw new Error(`macOS ad-hoc 签名失败：${detail}`);
  }
}

async function verifyOutput(platform, appDir) {
  const must = [];
  if (platform === 'darwin') {
    must.push(
      path.join(appDir, 'Contents', 'MacOS', APP_NAME),
      path.join(appDir, 'Contents', 'Info.plist'),
      path.join(appDir, 'Contents', 'Resources', 'app', 'main.js'),
      path.join(appDir, 'Contents', 'Resources', 'app', 'core', 'agent.js'),
      path.join(appDir, 'Contents', 'Resources', 'app', 'renderer', 'index.html'),
      path.join(appDir, 'Contents', 'Resources', 'app', 'assets', 'browser-start.html'),
      path.join(appDir, 'Contents', 'Resources', 'app', 'helper', 'macos', 'mukong-helper'),
      path.join(appDir, 'Contents', 'Resources', 'app', 'node_modules', 'ws', 'package.json')
    );
  } else {
    must.push(
      path.join(appDir, `${APP_NAME}.exe`),
      path.join(appDir, 'resources', 'app', 'main.js'),
      path.join(appDir, 'resources', 'app', 'core', 'agent.js'),
      path.join(appDir, 'resources', 'app', 'renderer', 'index.html'),
      path.join(appDir, 'resources', 'app', 'assets', 'browser-start.html'),
      path.join(appDir, 'resources', 'app', 'helper', 'windows', 'mukong-helper.ps1'),
      path.join(appDir, 'resources', 'app', 'node_modules', 'ws', 'package.json')
    );
  }
  const missing = [];
  for (const m of must) if (!(await exists(m))) missing.push(path.relative(appDir, m));
  if (missing.length) throw new Error(`打包结果缺少必要文件：\n  - ${missing.join('\n  - ')}`);

  // 反向检查：不应包含开发/测试文件
  const appRoot = platform === 'darwin'
    ? path.join(appDir, 'Contents', 'Resources', 'app')
    : path.join(appDir, 'resources', 'app');
  const forbidden = ['test', 'scripts', '.shots', '.cache-electron', 'node_modules/electron', 'node_modules/@electron'];
  const leftovers = [];
  for (const f of forbidden) if (await exists(path.join(appRoot, f))) leftovers.push(f);
  if (leftovers.length) throw new Error(`打包结果混入了不应发布的目录：${leftovers.join(', ')}`);
}

async function packageTarget(key) {
  const target = TARGETS[key];
  if (!target) throw new Error(`未知目标：${key}`);
  if (!ELECTRON_VERSION) throw new Error('package.json 未声明 devDependencies.electron 版本');

  const zip = ensureElectronZip(target);
  console.log(`\n▶ 打包 ${target.platform}-${target.arch}（Electron ${ELECTRON_VERSION}）`);
  console.log(`  运行时: ${path.relative(ROOT, zip)}`);
  console.log(`  图标  : assets/${target.platform === 'darwin' ? 'icon.icns' : 'icon.ico'}`);

  // 清理上一轮同名产物
  const folderName = `${APP_NAME}-${target.platform}-${target.arch}`;
  const folderPath = path.join(OUT_DIR, folderName);
  const zipPath = path.join(OUT_DIR, `${APP_NAME}-${VERSION}-${target.platform}-${target.arch}.zip`);
  await fsp.rm(folderPath, { recursive: true, force: true });
  await fsp.rm(zipPath, { force: true });
  await fsp.mkdir(OUT_DIR, { recursive: true });

  const { packager } = await import('@electron/packager');
  const returned = await packager(packagerOptions(target));
  if (!returned || !returned.length) throw new Error('@electron/packager 没有返回产物路径');
  // packager 的返回值在不同平台上可能是 .app 目录，也可能是包含 .app 的文件夹；统一按约定路径定位
  const appPath = target.platform === 'darwin'
    ? path.join(folderPath, `${APP_NAME}.app`)
    : (returned[0] && (await exists(path.join(returned[0], `${APP_NAME}.exe`))) ? returned[0] : folderPath);
  if (!(await exists(appPath))) throw new Error(`未找到打包产物：${appPath}（packager 返回：${returned.join(', ')}）`);

  // 确保 macOS helper 有可执行位（zip 解压/拷贝有时会丢）
  if (target.platform === 'darwin') {
    const helper = path.join(appPath, 'Contents', 'Resources', 'app', 'helper', 'macos', 'mukong-helper');
    try {
      await fsp.chmod(helper, 0o755);
    } catch (err) {
      // 某些沙箱环境下 chmod 会失败；只要 zip 里已带可执行位即可继续
      try { fs.accessSync(helper, fs.constants.X_OK); } catch {
        throw new Error(`macOS helper 缺少可执行权限，且无法自动修复：${err.message}`);
      }
    }
  }

  if (target.platform === 'darwin') {
    await adhocSign(appPath);
  }

  await verifyOutput(target.platform, appPath);
  console.log(`  ✓ 产物目录: ${path.relative(ROOT, appPath)}`);

  await zipFolder(appPath, zipPath);
  const zipStat = await fsp.stat(zipPath);
  const rawSize = await dirSize(appPath);
  console.log(`  ✓ 压缩包  : ${path.relative(ROOT, zipPath)}（${humanSize(zipStat.size)}，解压后 ${humanSize(rawSize)}）`);

  return {
    platform: target.platform,
    arch: target.arch,
    tag: target.tag,
    appPath: path.relative(ROOT, appPath),
    zipPath: path.relative(ROOT, zipPath),
    zipName: path.basename(zipPath),
    zipBytes: zipStat.size,
    rawBytes: rawSize,
  };
}

async function main() {
  const arg = (process.argv[2] || 'all').toLowerCase();
  const keys = arg === 'all' ? ['mac', 'win'] : arg === 'mac' || arg === 'macos' || arg === 'darwin' ? ['mac'] : arg === 'win' || arg === 'windows' || arg === 'win32' ? ['win'] : null;
  if (!keys) {
    console.error('用法：node scripts/package.js [mac|win|all]');
    process.exit(2);
  }
  if (!fs.existsSync(ZIP_DIR)) {
    console.error(`Electron 运行时缓存目录不存在：${ZIP_DIR}`);
    process.exit(1);
  }

  const results = [];
  for (const key of keys) results.push(await packageTarget(key));

  const manifestPath = path.join(OUT_DIR, 'desktop-manifest.json');
  let manifest = { app: APP_NAME, version: VERSION, electron: ELECTRON_VERSION, artifacts: [] };
  if (await exists(manifestPath)) {
    try {
      const old = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
      if (old.version === VERSION) manifest.artifacts = Array.isArray(old.artifacts) ? old.artifacts : [];
    } catch { /* 忽略损坏的旧清单 */ }
  }
  for (const r of results) {
    manifest.artifacts = manifest.artifacts.filter((a) => !(a.platform === r.platform && a.arch === r.arch));
    manifest.artifacts.push(r);
  }
  await fsp.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  console.log('\n全部完成：');
  for (const r of results) console.log(`  • ${r.tag} (${r.arch}): ${r.zipPath}`);
}

main().catch((err) => {
  console.error(`\n打包失败：${err && err.message ? err.message : err}`);
  if (process.env.MUKONG_DEBUG && err && err.stack) console.error(err.stack);
  process.exit(1);
});
