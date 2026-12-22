// Electron main process: opens build/index.html in a window
const { app, BrowserWindow, protocol, Menu, shell, ipcMain, dialog, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BUILD = path.join(__dirname, '..', 'build');

// One running copy only: a second start brings the open window to the front instead of loading everything again
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// JavaScript heap limit per page and worker, as in a normal browser; WebAssembly memory is covered by the memory guard
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=4096');

// Custom protocol so that WebAssembly (STEP import) can be loaded via fetch
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// Start log in the user data folder (overwritten at every start): load steps, crashes and memory, to find out
// why a start hangs on a particular computer
let logFile = null;
function log(...a) {
  const line = `${new Date().toISOString()} ${a.join(' ')}\n`;
  try { fs.appendFileSync(logFile, line); } catch { /* log is optional */ }
}

// Language chosen in the Windows setup (resources/installer.nsh writes the Windows language id). Missing when
// started from source; the page then follows the system language.
function setupLanguage() {
  try {
    const id = fs.readFileSync(path.join(process.resourcesPath, 'installer-language'), 'utf8').trim();
    if (id === '1031') return 'de';
    if (id === '1033') return 'en';
  } catch { /* no setup language */ }
  return null;
}

const MENU_TEXT = {
  de: { file: 'Datei', quit: 'Beenden', view: 'Ansicht', reload: 'Neu laden', reset: 'Originalgröße', zoomIn: 'Vergrößern', zoomOut: 'Verkleinern', full: 'Vollbild' },
  en: { file: 'File', quit: 'Exit', view: 'View', reload: 'Reload', reset: 'Actual size', zoomIn: 'Zoom in', zoomOut: 'Zoom out', full: 'Full screen' },
};
let uiLang = 'en';

function setMenu(lang) {
  uiLang = MENU_TEXT[lang] ? lang : 'en';
  const t = MENU_TEXT[uiLang];
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: t.file, submenu: [{ role: 'quit', label: t.quit }] },
    { label: t.view, submenu: [{ role: 'reload', label: t.reload }, { type: 'separator' }, { role: 'resetZoom', label: t.reset }, { role: 'zoomIn', label: t.zoomIn }, { role: 'zoomOut', label: t.zoomOut }, { type: 'separator' }, { role: 'togglefullscreen', label: t.full, accelerator: 'F11' }] },
  ]));
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };

// Memory guard: if all processes of the app together use more than this share of the computer's memory, the
// window is closed before the whole system becomes unusable. Large models need a few GB, so the limit is generous.
const MEM_SHARE = 0.7;
let memTimer = null;
function watchMemory(win) {
  const limitKB = (os.totalmem() / 1024) * MEM_SHARE;
  let lastLog = 0;
  memTimer = setInterval(() => {
    const kb = app.getAppMetrics().reduce((a, m) => a + (m.memory ? m.memory.workingSetSize : 0), 0);
    if (Date.now() - lastLog > 10000) { lastLog = Date.now(); log('memory', Math.round(kb / 1024), 'MB'); }
    if (kb <= limitKB) return;
    clearInterval(memTimer);
    log('memory limit exceeded', Math.round(kb / 1024), 'MB of', Math.round(limitKB / 1024), 'MB allowed');
    const de = uiLang === 'de';
    try { win.webContents.forcefullyCrashRenderer(); } catch { /* window already gone */ }
    dialog.showErrorBox('Schnittwerk 3D',
      de ? `Schnittwerk 3D hat mehr als ${Math.round(MEM_SHARE * 100)} % des Arbeitsspeichers belegt und wurde zum Schutz deines Computers beendet.\n\nEin Protokoll liegt unter:\n${logFile}`
        : `Schnittwerk 3D used more than ${Math.round(MEM_SHARE * 100)} % of the computer's memory and was closed to protect your computer.\n\nA log is at:\n${logFile}`);
    app.exit(1);
  }, 2000);
}

const isAppUrl = (url) => { try { const u = new URL(url); return u.protocol === 'app:' && u.host === 'local'; } catch { return false; } };
const isHttpsUrl = (url) => { try { return new URL(url).protocol === 'https:'; } catch { return false; } };

// Saving (exports, project files): the suggested name is reduced to a bare file name, so it can never point into
// another folder, and the save dialog always starts in the Downloads folder
function guardDownloads(ses) {
  ses.on('will-download', (e, item) => {
    const name = path.basename(item.getFilename().replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')).replace(/^\.+/, '') || 'schnittwerk';
    item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('downloads'), name) });
  });
}

function createWindow(lang) {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: 'Schnittwerk 3D',
    backgroundColor: '#16181c',
    // Page without Node.js access, isolated from the preload script and in the Chromium sandbox
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false, spellcheck: false, preload: path.join(__dirname, 'preload.js') },
  });
  const wc = win.webContents;
  // The window only ever shows the app itself: any navigation elsewhere (a link, a file dropped onto the window)
  // is blocked
  wc.on('will-navigate', (e, url) => { if (!isAppUrl(url)) { e.preventDefault(); log('navigation blocked'); } });
  wc.on('will-redirect', (e, url) => { if (!isAppUrl(url)) { e.preventDefault(); log('redirect blocked'); } });
  wc.on('will-attach-webview', (e) => e.preventDefault());
  // Load-loop guard: the page reloads itself only after a language change, so more than a few loads within a
  // minute mean something is going wrong; then the window stops instead of reloading again and again
  const loads = [];
  wc.on('did-start-loading', () => {
    log('page loading');
    const now = Date.now();
    loads.push(now);
    while (loads.length && now - loads[0] > 60000) loads.shift();
    if (loads.length <= 4) return;
    log('load loop stopped');
    wc.stop();
    dialog.showErrorBox('Schnittwerk 3D', uiLang === 'de'
      ? `Schnittwerk 3D hat sich mehrfach hintereinander neu geladen und wurde angehalten.\n\nEin Protokoll liegt unter:\n${logFile}`
      : `Schnittwerk 3D reloaded itself several times in a row and was stopped.\n\nA log is at:\n${logFile}`);
    app.exit(1);
  });
  // Developer tools are not in the menu; Ctrl+Shift+I still opens them, e.g. to read an error message.
  // Full screen hides the title bar and the menu: F11 switches it on and off, Esc leaves it (and does nothing else
  // then, so a selection is not cleared by accident).
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.control && input.shift && !input.alt && input.code === 'KeyI') { e.preventDefault(); wc.toggleDevTools(); return; }
    const plain = !input.control && !input.shift && !input.alt && !input.meta;
    if (plain && input.code === 'F11') { e.preventDefault(); win.setFullScreen(!win.isFullScreen()); return; }
    if (plain && input.code === 'Escape' && win.isFullScreen()) { e.preventDefault(); win.setFullScreen(false); }
  });
  // The page shows "leave full screen" and "close" in its own header while the window is in full screen
  const tellFull = () => { if (!wc.isDestroyed()) wc.send('full-screen', win.isFullScreen()); };
  win.on('enter-full-screen', tellFull);
  win.on('leave-full-screen', tellFull);
  wc.on('did-finish-load', tellFull);
  wc.on('did-finish-load', () => log('page loaded, zoom', wc.getZoomFactor()));
  wc.on('did-fail-load', (e, code, desc, url) => log('page failed', code, desc, url));
  wc.on('render-process-gone', (e, d) => log('renderer gone', d.reason, d.exitCode));
  wc.on('unresponsive', () => log('window unresponsive'));
  wc.on('responsive', () => log('window responsive again'));
  wc.on('console-message', (e) => { if (e.level === 'error') log('page error', String(e.message).slice(0, 300)); });
  win.loadURL('app://local/index.html' + (lang ? `?setupLang=${lang}` : ''));
  // No new windows; https links open in the default browser, every other kind of address (file:, custom protocols)
  // is ignored
  wc.setWindowOpenHandler(({ url }) => { if (isHttpsUrl(url)) shell.openExternal(url); return { action: 'deny' }; });
  watchMemory(win);
  return win;
}

// No spell checking: the app has no text fields that need it, and Chromium would otherwise download dictionaries
// from Google when a session starts
app.on('session-created', (ses) => { ses.setSpellCheckerEnabled(false); try { ses.setSpellCheckerLanguages([]); } catch { /* not available on macOS */ } });

app.on('child-process-gone', (e, d) => log('child process gone', d.type, d.reason, d.exitCode));

app.whenReady().then(() => {
  logFile = path.join(app.getPath('userData'), 'start.log');
  try { fs.mkdirSync(path.dirname(logFile), { recursive: true }); fs.writeFileSync(logFile, ''); } catch { /* log is optional */ }
  log('start', app.getVersion(), process.platform, os.release(), 'electron', process.versions.electron, 'memory total', Math.round(os.totalmem() / 1048576), 'MB');
  // Files are read with fs (which also reads inside app.asar) and answered directly
  protocol.handle('app', async (req) => {
    const { pathname } = new URL(req.url);
    const file = path.normalize(path.join(BUILD, decodeURIComponent(pathname)));
    if (!file.startsWith(BUILD + path.sep)) return new Response('Forbidden', { status: 403 });
    try {
      const data = await fs.promises.readFile(file);
      return new Response(data, { headers: { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' } });
    } catch (e) {
      log('file not found', file);
      return new Response('Not found', { status: 404 });
    }
  });
  const lang = setupLanguage();
  // First guess until the page reports the language it actually uses
  setMenu(lang || (/^de\b/i.test(app.getLocale()) ? 'de' : 'en'));
  // Only the app page itself may change the menu language, and only to a known language
  ipcMain.on('set-language', (e, l) => { if (e.senderFrame && isAppUrl(e.senderFrame.url) && (l === 'de' || l === 'en')) setMenu(l); });
  const fromApp = (e) => e.senderFrame && isAppUrl(e.senderFrame.url);
  ipcMain.on('leave-full-screen', (e) => { const w = BrowserWindow.fromWebContents(e.sender); if (fromApp(e) && w) w.setFullScreen(false); });
  ipcMain.on('close-window', (e) => { const w = BrowserWindow.fromWebContents(e.sender); if (fromApp(e) && w) w.close(); });
  // No camera, microphone, location, notifications, USB, serial port etc.: the app needs none of them
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, done) => done(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.on('select-hid-device', (e, d, cb) => { e.preventDefault(); cb(''); });
  ses.on('select-serial-port', (e, l, wc, cb) => { e.preventDefault(); cb(''); });
  ses.on('select-usb-device', (e, d, cb) => { e.preventDefault(); cb(''); });
  // The app makes no network requests; anything that is not the app's own protocol (or data/blob inside the page)
  // is refused, as a second safeguard next to the page's Content Security Policy
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(app|data|blob|devtools|chrome-extension):/.test(d.url) }));
  guardDownloads(ses);
  let win = createWindow(lang);
  app.on('second-instance', () => { if (win.isMinimized()) win.restore(); win.focus(); });
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) win = createWindow(lang); });
});

app.on('window-all-closed', () => { clearInterval(memTimer); if (process.platform !== 'darwin') app.quit(); });
