const { app, BrowserWindow, Menu, Tray, ipcMain, shell, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const inst = require('./lib/instances');

const file = () => path.join(app.getPath('userData'), 'instances.json');

/** The server list saved when the app was called Sentinel. */
function adoptOldList() {
  const old = path.join(app.getPath('appData'), 'sentinel-desktop', 'instances.json');
  if (fs.existsSync(file()) || !fs.existsSync(old)) return;
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.copyFileSync(old, file());
}

let win; let tray;
const open = new Map();

function openServer(item) {
  if (open.has(item.id)) { open.get(item.id).focus(); return; }
  const w = new BrowserWindow({
    width: 1280, height: 860, title: `Homeport: ${item.name}`,
    webPreferences: { partition: `persist:server-${item.id}`, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  open.set(item.id, w);
  w.on('closed', () => open.delete(item.id));
  const inside = (u) => { try { return new URL(u).origin === item.url; } catch { return false; } };
  const safeExternal = (u) => { try { const p = new URL(u).protocol; return p === 'https:' || p === 'http:'; } catch { return false; } };
  let oauthActive = false;
  const isOAuthStart = (u) => {
    try {
      const p = new URL(u);
      return p.origin === item.url && (p.pathname.endsWith('/central/start') || p.pathname.endsWith('/central/connect') || p.pathname.endsWith('/auth/github'));
    } catch { return false; }
  };
  w.webContents.on('will-redirect', (e, url) => {
    if (isOAuthStart(url)) oauthActive = true;
    if (!inside(url) && !oauthActive) {
      e.preventDefault();
      if (safeExternal(url)) shell.openExternal(url);
    }
  });
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (inside(url)) w.loadURL(url);
    else if (safeExternal(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (e, url) => {
    if (isOAuthStart(url)) { oauthActive = true; return; }
    if (inside(url)) { oauthActive = false; return; }
    if (oauthActive && safeExternal(url)) return;
    e.preventDefault();
    if (safeExternal(url)) shell.openExternal(url);
  });
  w.webContents.on('did-fail-load', (e, code, desc) => {
    if (code === -3) return;
    w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<h2>Cannot reach ${item.name}</h2><p>${desc} (${code})</p>`)}`);
  });
  w.loadURL(`${item.url}/login`);
}

function createWindow() {
  win = new BrowserWindow({
    width: 520, height: 640, title: 'Homeport',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => { win = null; });
}

ipcMain.handle('instances:list', async () => {
  const list = inst.load(file());
  return Promise.all(list.map(async (i) => ({ ...i, online: await inst.ping(i.url) })));
});
ipcMain.handle('instances:add', (e, v) => inst.add(file(), v || {}));
ipcMain.handle('instances:remove', (e, id) => { inst.remove(file(), String(id)); });
ipcMain.handle('instances:open', (e, id) => { const i = inst.load(file()).find((x) => x.id === id); if (i) openServer(i); });

app.whenReady().then(() => {
  if (process.argv.includes('--smoke')) { console.log('SMOKE_OK', app.getVersion()); app.quit(); return; }
  createWindow();
  const trayIcon = nativeImage.createFromDataURL('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAH0lEQVR42mP8z8DwnwEKRg0Y1QBqgFEGgwwGAQAA//8DAPsGA/6V5q5HAAAAAElFTkSuQmCC');
  tray = new Tray(trayIcon);
  tray.setToolTip('Homeport');
  const rebuild = () => tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Homeport servers…', click: () => (win ? win.focus() : createWindow()) },
    ...inst.load(file()).map((i) => ({ label: `Open ${i.name}`, click: () => openServer(i) })),
    { type: 'separator' }, { role: 'quit' },
  ]));
  rebuild(); setInterval(rebuild, 30000);
});
app.on('window-all-closed', () => {});
app.on('activate', () => { if (!win) createWindow(); });
