const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// 注册特权协议 asset:// 用于安全高效加载本地离线媒体资源与编译后的数据
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'asset',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

const PROJECT_ROOT = path.resolve(__dirname, '..');

function resolveContentDir(subDir) {
  const local = path.join(PROJECT_ROOT, subDir);
  if (fs.existsSync(local)) return local;
  if (process.resourcesPath) {
    const res = path.join(process.resourcesPath, subDir);
    if (fs.existsSync(res)) return res;
  }
  return local;
}

const ASSETS_DIR = resolveContentDir('assets');
const COMPILED_DIR = resolveContentDir('compiled');

function getSaveDir() {
  const dir = path.join(app.getPath('userData'), 'saves');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function resolveSafeAssetPath(urlString) {
  const u = new URL(urlString);
  // asset://media/<rel> -> assets/<rel>
  // asset://data/<rel>  -> compiled/<rel>
  const host = u.hostname;
  const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
  const baseDir = host === 'data' ? COMPILED_DIR : ASSETS_DIR;
  const target = path.resolve(baseDir, rel);
  if (!target.startsWith(baseDir + path.sep) && target !== baseDir) {
    throw new Error(`Forbidden asset path: ${urlString}`);
  }
  // 便携发布版将 WAV 对白压缩为 Ogg Opus（.ogg/.opus），若请求 .wav 缺失则自动回退到同名压缩音轨
  if (!fs.existsSync(target) && host === 'media' && target.toLowerCase().endsWith('.wav')) {
    for (const altExt of ['.ogg', '.opus']) {
      const alt = target.slice(0, -4) + altExt;
      if (fs.existsSync(alt)) return alt;
    }
  }
  return target;
}

function createWindow() {
  const iconPath = path.join(__dirname, 'app-icon.png');
  const win = new BrowserWindow({
    width: 1440,
    height: 860,
    minWidth: 1120,
    minHeight: 680,
    backgroundColor: '#090b12',
    title: 'NIKKE 2×2 LOVE — 本地复刻版',
    autoHideMenuBar: true,
    ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    win.loadURL(devUrl);
  } else {
    win.loadFile(path.join(PROJECT_ROOT, 'out', 'index.html'));
  }
}

app.whenReady().then(() => {
  protocol.handle('asset', (request) => {
    try {
      const filePath = resolveSafeAssetPath(request.url);
      if (!fs.existsSync(filePath)) {
        return new Response('Not Found', { status: 404 });
      }
      return net.fetch(pathToFileURL(filePath).toString());
    } catch (err) {
      return new Response(String(err), { status: 403 });
    }
  });

  // 存档读/写 IPC
  ipcMain.handle('save:readAll', () => {
    const saveFile = path.join(getSaveDir(), 'progress.json');
    if (!fs.existsSync(saveFile)) {
      return null;
    }
    try {
      return JSON.parse(fs.readFileSync(saveFile, 'utf-8'));
    } catch {
      return null;
    }
  });

  ipcMain.handle('save:writeAll', (_event, payload) => {
    const saveFile = path.join(getSaveDir(), 'progress.json');
    const tmp = saveFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8');
    fs.renameSync(tmp, saveFile);
    return true;
  });

  ipcMain.handle('save:resetAll', () => {
    const saveFile = path.join(getSaveDir(), 'progress.json');
    if (fs.existsSync(saveFile)) {
      fs.unlinkSync(saveFile);
    }
    return true;
  });

  ipcMain.handle('window:toggleFullscreen', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return false;
    const next = !win.isFullScreen();
    win.setFullScreen(next);
    return next;
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
