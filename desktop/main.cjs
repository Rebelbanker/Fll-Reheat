// The desktop app: a start window (fly, get the scenery, mods, manual) and the game in a window of its own.
// The game is the same build the web page uses. It is served from inside the app at fullreheat://game/, a fixed address, so settings and
// saved campaigns stay put, and no web server or open port is needed.
const { app, BrowserWindow, Menu, dialog, ipcMain, net, powerSaveBlocker, protocol, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const tar = require('tar');
const { Scenery } = require('./scenery.cjs');

const SCHEME = 'fullreheat';
const ORIGIN = `${SCHEME}://game`;
const SITE = 'https://github.com/Rebelbanker/Full-Reheat';
const TEST = process.env.FULL_REHEAT_TEST; // tools and CI only: open the game at this address (e.g. "?menu=0") without the start window

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }]);
app.commandLine.appendSwitch('force_high_performance_gpu'); // laptops with two graphics chips: use the fast one
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.setName('Full Reheat');

const resources = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..');
const gameDir = path.join(resources, app.isPackaged ? 'game' : 'dist');
const sceneryDir = process.env.FULL_REHEAT_SCENERY ?? path.join(app.getPath('userData'), 'scenery');
const modsDir = path.join(app.getPath('documents'), 'Full Reheat', 'Mods');

const scenery = new Scenery({
  dir: sceneryDir,
  manifest: JSON.parse(fs.readFileSync(path.join(__dirname, 'scenery.json'), 'utf8')),
  fetch: (url, o) => net.fetch(url, o),
  extract: ({ file, cwd }) => tar.x({ file, cwd }),
});
const sceneryReady = () => Boolean(process.env.FULL_REHEAT_SCENERY) || scenery.ready();

let startWin = null;
let gameWin = null;
let problem = '';

if (!TEST && !app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { const w = gameWin ?? startWin; if (w) { if (w.isMinimized()) w.restore(); w.focus(); } });

// ---- The game's files ----

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.webp': 'image/webp', '.glb': 'model/gltf-binary', '.png': 'image/png', '.jpg': 'image/jpeg' };

/** The file under `root`, or null when the address points outside it. */
function inside(root, rel) {
  const file = path.normalize(path.join(root, rel));
  return file.startsWith(root + path.sep) ? file : null;
}

async function serve(request) {
  const url = new URL(request.url);
  let rel;
  try { rel = decodeURIComponent(url.pathname).slice(1) || 'index.html'; } catch { return new Response(null, { status: 400 }); }
  if (url.host !== 'game') return new Response(null, { status: 404 });
  if (rel === 'mods/index.json') return Response.json({ files: await listMods() });
  let file;
  if (rel.startsWith('mods/')) file = inside(modsDir, rel.slice(5));
  else if (rel.startsWith('world/') || rel.startsWith('packs/')) file = sceneryReady() ? inside(sceneryDir, rel) : null;
  else file = inside(gameDir, rel);
  if (!file || !fs.existsSync(file)) return new Response(null, { status: 404 });
  const res = await net.fetch(pathToFileURL(file).toString());
  return new Response(res.body, { headers: { 'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream' } });
}

async function listMods() {
  try {
    const all = await fs.promises.readdir(modsDir, { recursive: true, withFileTypes: true });
    return await Promise.all(all.filter((d) => d.isFile()).map(async (d) => {
      const full = path.join(d.parentPath, d.name);
      return { path: path.relative(modsDir, full).split(path.sep).join('/'), size: (await fs.promises.stat(full)).size };
    }));
  } catch { return []; }
}

// ---- Windows ----

/** Links open in the player's own browser, never inside the app. */
function lockDown(win) {
  win.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith('https://')) void shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(`${ORIGIN}/`)) e.preventDefault(); });
}

function openStart() {
  if (startWin) { startWin.show(); startWin.focus(); return; }
  startWin = new BrowserWindow({
    width: 920, height: 600, useContentSize: true, resizable: false, maximizable: false, fullscreenable: false, title: 'Full Reheat', backgroundColor: '#10161d',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs') },
  });
  lockDown(startWin);
  void startWin.loadFile(path.join(__dirname, 'start.html'));
  startWin.on('closed', () => { startWin = null; });
}

function openGame(query = '') {
  if (gameWin) { gameWin.focus(); return; }
  gameWin = new BrowserWindow({ width: 1600, height: 900, title: 'Full Reheat', backgroundColor: '#000000', fullscreen: !TEST, autoHideMenuBar: true });
  lockDown(gameWin);
  const awake = powerSaveBlocker.start('prevent-display-sleep'); // flying with a joystick does not count as using the computer
  gameWin.webContents.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit') return;
    dialog.showErrorBox('Full Reheat stopped', `The game stopped (${d.reason}). If it keeps happening, choose a lower graphics setting on the start screen.`);
    gameWin?.destroy();
  });
  gameWin.on('page-title-updated', (e) => e.preventDefault());
  // Leaving in the middle of a flight by accident: ask first.
  gameWin.on('close', (e) => {
    if (TEST) return;
    const pick = dialog.showMessageBoxSync(gameWin, { type: 'question', buttons: ['Leave the game', 'Keep flying'], defaultId: 1, cancelId: 1, message: 'Leave the game?', detail: 'A flight in progress is not saved.' });
    if (pick === 1) e.preventDefault();
  });
  gameWin.on('closed', () => { powerSaveBlocker.stop(awake); gameWin = null; if (!TEST) openStart(); });
  void gameWin.loadURL(`${ORIGIN}/index.html${query}`);
  startWin?.hide();
}

function openManual() {
  const win = new BrowserWindow({ width: 1200, height: 860, title: 'TSR-2 manual', autoHideMenuBar: true });
  lockDown(win);
  void win.loadFile(path.join(resources, 'tsr2manual.html'));
}

// ---- The start window's buttons ----

const state = () => ({
  version: app.getVersion(), ready: sceneryReady(), busy: Boolean(scenery.running), have: scenery.have(), total: scenery.total, problem,
});
function tell() {
  const s = state();
  startWin?.webContents.send('state', s);
  for (const w of [startWin, gameWin]) w?.setProgressBar(s.busy ? s.have / s.total : -1);
}

function getScenery() {
  problem = '';
  scenery.start(tell).then(() => {
    if (gameWin) dialog.showMessageBox(gameWin, { message: 'The full scenery is ready.', detail: 'It will be there the next time you start the game.' }).catch(() => {});
  }, (e) => { if (e.name !== 'AbortError') { console.error(e); problem = e.fatal ? e.message : 'The download stopped. Check your internet connection and press Continue. Nothing is lost.'; } }).finally(tell);
  tell();
}

const ACTIONS = {
  fly: () => openGame(),
  scenery: getScenery,
  pause: () => scenery.stop(),
  mods: async () => { fs.mkdirSync(modsDir, { recursive: true }); await shell.openPath(modsDir); },
  manual: openManual,
  help: () => shell.openExternal(`${SITE}/issues`),
};
const fromStart = (e) => startWin && e.sender === startWin.webContents;
ipcMain.handle('state', (e) => (fromStart(e) ? state() : null));
ipcMain.handle('do', async (e, what) => { if (fromStart(e) && Object.hasOwn(ACTIONS, what)) await ACTIONS[what](); });

// ---- Start ----

app.whenReady().then(() => {
  protocol.handle(SCHEME, serve);
  // The game may use the full screen, hold the mouse and open the folders the player picks. Nothing else (camera, location and so on).
  const allowed = new Set(['fullscreen', 'pointerLock', 'fileSystem', 'keyboardLock', 'clipboard-sanitized-write']);
  session.defaultSession.setPermissionRequestHandler((wc, p, cb) => cb(allowed.has(p) && wc.getURL().startsWith(ORIGIN)));
  session.defaultSession.setPermissionCheckHandler((_wc, p, origin) => allowed.has(p) && origin.startsWith(ORIGIN));

  // Mac needs a menu for Quit, Hide and copy and paste. Windows gets none, so Alt and Ctrl keys all reach the game.
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'togglefullscreen' }] },
  ]) : null);

  if (TEST !== undefined) openGame(TEST);
  else openStart();
  app.on('activate', () => { if (!gameWin) openStart(); });
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => scenery.stop());
