// PoE Advanced Trade desktop window (Electron).
//
// Same login as the site: "Log in with Steam" opens pathofexile.com in an app
// window. There you log in with Steam (Steam -> back to pathofexile.com,
// which creates the session). When the account page opens, the app reads
// that window's POESESSID cookie, hands it to the local server and closes
// the window. Nothing to copy and paste.
//
// The login window uses a persistent partition: next time, if the session
// is still valid on the site (or Steam remembers you), login is one click.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, session: electronSession, shell } = require('electron');
const server = require('../server.js');

const SITE = 'https://www.pathofexile.com';
const PARTITION = 'persist:pathofexile';
let mainWin = null;

// In WSLg the video driver is on Chromium's GPU blocklist and WebGL is
// disabled. Cloudflare's check uses WebGL to tell a real browser apart;
// without it the check silently restarts in a loop.
// Ignoring the blocklist, WebGL works through software rendering (llvmpipe).
// Only needed on Linux (WSLg); Windows and macOS have WebGL out of the box.
if (process.platform === 'linux') app.commandLine.appendSwitch('ignore-gpu-blocklist');

// Electron's default user agent has "Electron/x" and the app name; use a
// plain Chrome one (also applies to the check's iframes and workers).
const PLAIN_UA = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
app.userAgentFallback = PLAIN_UA;
const plainUA = () => PLAIN_UA;

// Login flow log (URLs without query strings, never cookies), to see where
// it gets stuck: .cache/login-debug.log
const DEBUG_LOG = path.join(__dirname, '..', '.cache', 'login-debug.log');
function debug(...parts) {
  try {
    fs.mkdirSync(path.dirname(DEBUG_LOG), { recursive: true });
    fs.appendFileSync(DEBUG_LOG, `${new Date().toISOString()} ${parts.join(' ')}\n`);
  } catch {}
}
const bareUrl = (u) => {
  try { const x = new URL(u); return x.origin + x.pathname; } catch { return String(u).slice(0, 80); }
};

function watch(win, label) {
  const wc = win.webContents;
  wc.on('did-navigate', (_e, url, code) => debug(label, 'navigate', code, bareUrl(url)));
  wc.on('did-frame-navigate', (_e, url, code, _t, isMain) => { if (!isMain) debug(label, 'frame', code, bareUrl(url)); });
  wc.on('did-fail-load', (_e, code, desc, url) => debug(label, 'FAIL', code, desc, bareUrl(url)));
  wc.on('console-message', (e) => {
    const level = e.level ?? '';
    if (level === 'warning' || level === 'error' || level === 2 || level === 3) debug(label, 'console', level, String(e.message).slice(0, 300));
  });
  wc.on('render-process-gone', (_e, d) => debug(label, 'renderer gone', d.reason));
}

// Asks the site's own page (same origin, already past Cloudflare) whether
// an account is logged in. Returns { account } or null.
async function loggedInAccount(win) {
  try {
    return await win.webContents.executeJavaScript(`
      fetch('/my-account', { credentials: 'include' }).then(async (r) => {
        if (!r.ok || new URL(r.url).pathname.startsWith('/login')) return null;
        const html = await r.text();
        const m = html.match(/\\/account\\/view-profile\\/([^"'/?#<>\\s]+)/);
        return { account: m ? decodeURIComponent(m[1]) : null };
      }).catch(() => null)
    `);
  } catch {
    return null;
  }
}

async function captureSession(win) {
  const info = await loggedInAccount(win);
  if (!info) return null;
  const ses = electronSession.fromPartition(PARTITION);
  const [cookie] = await ses.cookies.get({ url: SITE, name: 'POESESSID' });
  if (!cookie) return null;
  // the cookie's own expiry (30 days from login on the site): there is no refresh token
  const expiresAt = cookie.expirationDate ? Math.round(cookie.expirationDate * 1000) : null;
  server.setSession({ poesessid: cookie.value, account: info.account, expiresAt });
  return { ok: true, account: info.account };
}

function openSiteWindow({ show }) {
  const win = new BrowserWindow({
    width: 960,
    height: 820,
    show,
    parent: show ? mainWin : undefined,
    title: 'Log in to Path of Exile',
    backgroundColor: '#121316',
    autoHideMenuBar: true,
    webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setUserAgent(plainUA());
  watch(win, show ? 'login' : 'refresh');
  // Steam popups (e.g. QR code, Steam Guard) open in the same partition
  win.webContents.setWindowOpenHandler(() => ({
    action: 'allow',
    overrideBrowserWindowOptions: { webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true } },
  }));
  return win;
}

// Visible login: the window stays open until the account shows up or you close it.
function login() {
  return new Promise((resolve) => {
    const win = openSiteWindow({ show: true });
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      resolve(result);
      if (!win.isDestroyed()) win.close();
    };
    const check = async () => {
      if (done || win.isDestroyed()) return;
      const url = win.webContents.getURL();
      if (!url.startsWith(`${SITE}/`) || new URL(url).pathname.startsWith('/login')) return;
      const r = await captureSession(win);
      if (r) finish(r);
    };
    win.on('closed', () => finish({ ok: false, cancelled: true }));
    win.webContents.on('did-finish-load', check);
    win.webContents.on('did-navigate-in-page', check);
    win.loadURL(`${SITE}/login`);
  });
}

// On app start: if the login window already holds a valid session, renew the
// server's session in the background (without showing anything).
function silentRefresh() {
  return new Promise((resolve) => {
    const win = openSiteWindow({ show: false });
    const timer = setTimeout(() => finish(null), 20_000);
    let done = false;
    function finish(r) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!win.isDestroyed()) win.destroy();
      resolve(r);
    }
    win.webContents.on('did-finish-load', async () => {
      // /my-account sends logged-out visitors to /login: the saved session is gone
      const url = win.webContents.getURL();
      if (url.startsWith(`${SITE}/`) && new URL(url).pathname.startsWith('/login')) return finish({ loggedOut: true });
      finish(await captureSession(win));
    });
    win.loadURL(`${SITE}/my-account`);
  });
}

async function logout() {
  server.clearSession();
  await electronSession.fromPartition(PARTITION).clearStorageData();
  return { ok: true };
}

// Main window size, position and maximized state, to reopen the same way.
const WINDOW_FILE = path.join(require('node:os').homedir(), '.config', 'poe2-trade', 'window.json');
function loadWindowState() {
  try {
    const s = JSON.parse(fs.readFileSync(WINDOW_FILE, 'utf8'));
    if (s.width >= 600 && s.height >= 400) return s;
  } catch {}
  return { width: 1440, height: 920 };
}
function saveWindowState(win) {
  try {
    const s = { ...win.getNormalBounds(), maximized: win.isMaximized() };
    fs.mkdirSync(path.dirname(WINDOW_FILE), { recursive: true });
    fs.writeFileSync(WINDOW_FILE, JSON.stringify(s));
  } catch {}
}

ipcMain.handle('poe-login', () => login());
ipcMain.handle('poe-logout', () => logout());

app.whenReady().then(async () => {
  debug('start', `electron ${process.versions.electron}`, `webgl ${app.getGPUFeatureStatus().webgl}`);
  const port = await server.start();
  const ws = loadWindowState();
  mainWin = new BrowserWindow({
    width: ws.width,
    height: ws.height,
    ...(Number.isFinite(ws.x) && Number.isFinite(ws.y) && { x: ws.x, y: ws.y }),
    title: 'PoE Advanced Trade',
    backgroundColor: '#121316',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  // external links (e.g. "Open on pathofexile.com") go to the system browser
  mainWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  if (ws.maximized) mainWin.maximize();
  // save on move/resize (covers a forced shutdown) and on close
  let boundsTimer;
  const saveSoon = () => { clearTimeout(boundsTimer); boundsTimer = setTimeout(() => saveWindowState(mainWin), 500); };
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize']) mainWin.on(ev, saveSoon);
  mainWin.on('close', () => { clearTimeout(boundsTimer); saveWindowState(mainWin); });
  mainWin.loadURL(`http://localhost:${port}`);
  checkSession();
  // The session doesn't rotate, but it can end early (logged out on the site,
  // password change). Check again every 6 hours while the app is open.
  setInterval(checkSession, 6 * 60 * 60 * 1000);
});

function checkSession() {
  silentRefresh().then((r) => {
    if (!r) return; // site unreachable (offline, Cloudflare check): keep the saved session
    if (r.loggedOut) server.clearSession(); // no longer valid on the site: back to the login screen
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('poe-session-changed');
  });
}

app.on('window-all-closed', () => app.quit());
// stopped from the terminal (Ctrl+C) or by the system: close windows normally
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { if (mainWin && !mainWin.isDestroyed()) mainWin.close(); app.quit(); });
