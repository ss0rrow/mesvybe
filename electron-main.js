const { app, BrowserWindow, globalShortcut, ipcMain, session, screen } = require('electron');
const path = require('path');
const fs = require('fs');

app.setAppUserModelId('Vybe');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

const BG = '#1E0F3C';
const NORMAL_SIZE = { width: 1100, height: 750 };
const CHAT_SIZE = { width: 420, height: 520 };
const OVERLAY_MIN = { width: 320, height: 360 };
const BALL_SIZE = { width: 56, height: 56 };

let win = null;
let overlayOn = false;
let collapsed = false;
let savedOverlay = null;
let saveTimer = null;

function overlayStateFile() {
  return path.join(app.getPath('userData'), 'vybe-overlay.json');
}

function loadOverlay() {
  try { savedOverlay = JSON.parse(fs.readFileSync(overlayStateFile(), 'utf8')); }
  catch (e) { savedOverlay = null; }
}

function saveOverlay() {
  if (!win || win.isDestroyed() || !overlayOn || collapsed) return;
  try { fs.writeFileSync(overlayStateFile(), JSON.stringify(win.getBounds())); }
  catch (e) {}
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveOverlay, 400);
}

function overlayBounds() {
  const { workArea } = screen.getPrimaryDisplay();
  const b = (savedOverlay && typeof savedOverlay === 'object') ? savedOverlay : CHAT_SIZE;
  const width = Math.min(Math.max(b.width || CHAT_SIZE.width, OVERLAY_MIN.width), workArea.width);
  const height = Math.min(Math.max(b.height || CHAT_SIZE.height, OVERLAY_MIN.height), workArea.height);
  const defX = workArea.x + workArea.width - width - 24;
  const defY = workArea.y + workArea.height - height - 24;
  const x = Math.min(Math.max(b.x == null ? defX : b.x, workArea.x), workArea.x + workArea.width - width);
  const y = Math.min(Math.max(b.y == null ? defY : b.y, workArea.y), workArea.y + workArea.height - height);
  return { x, y, width, height };
}

function chatBounds(size) {
  const { workArea } = screen.getPrimaryDisplay();
  return {
    x: workArea.x + workArea.width - size.width - 24,
    y: workArea.y + workArea.height - size.height - 24,
    width: size.width,
    height: size.height
  };
}

function sendMode() {
  if (win && !win.isDestroyed()) {
    win.webContents.send('vybe:overlay-mode', { overlay: overlayOn, collapsed });
  }
}

function updateTitleBarChrome(on) {
  if (!win || win.isDestroyed()) return;
  if (process.platform === 'darwin') {
    try { win.setWindowButtonVisibility(!on); } catch (e) {}
    return;
  }
  try {
    win.setTitleBarOverlay(on
      ? { color: 'rgba(14,15,18,0)', symbolColor: 'rgba(0,0,0,0)', height: 0 }
      : { color: '#0E0F12', symbolColor: '#cfc4ee', height: 34 });
  } catch (e) {}
}

async function setOverlay(on) {
  overlayOn = !!on;
  updateTitleBarChrome(overlayOn);
  if (!win || win.isDestroyed()) return;
  if (!overlayOn) {
    collapsed = false;
    win.setResizable(true);
    win.setMinimumSize(900, 620);
    win.setAlwaysOnTop(false);
    win.setVisibleOnAllWorkspaces(false, { visibleOnFullScreen: false });
    const b = chatBounds(NORMAL_SIZE);
    await win.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
    sendMode();
    return;
  }
  collapsed = false;
  win.setResizable(true);
  // Оверлей меньше минимального размера обычного окна — ставим
  // собственные ограничения, чтобы окно можно было тянуть мышкой.
  win.setMinimumSize(OVERLAY_MIN.width, OVERLAY_MIN.height);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  await win.setBounds(overlayBounds());
  win.show();
  win.focus();
  sendMode();
}

async function collapse() {
  if (!win || win.isDestroyed() || !overlayOn || collapsed) return;
  collapsed = true;
  await win.setBounds(chatBounds(BALL_SIZE));
  win.blur();
  sendMode();
}

async function expand() {
  if (!win || win.isDestroyed() || !overlayOn || !collapsed) return;
  collapsed = false;
  await win.setBounds(overlayBounds());
  win.focus();
  sendMode();
}

function toggleOverlay() {
  // Первое нажатие — компактный оверлей, повторное — полный выход
  // из оверлея обратно в обычный полноразмерный режим (без сворачивания в шарик).
  setOverlay(!overlayOn);
}

function createWindow() {
  win = new BrowserWindow({
    ...NORMAL_SIZE,
    minWidth: 900,
    minHeight: 620,
    title: 'Vybe',
    backgroundColor: BG,
    show: false,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 12, y: 16 } }
      : { titleBarOverlay: { color: '#0E0F12', symbolColor: '#cfc4ee', height: 34 } }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      devTools: false,
      // Окно грузит только локальный файл (loadFile), поэтому ослабляем
      // webSecurity, чтобы запросы к Supabase не резались CORS при file://.
      webSecurity: false,
      backgroundThrottling: false
    }
  });

  win.once('ready-to-show', () => {
    if (win && !win.isDestroyed()) win.show();
  });

  win.loadFile(path.join(__dirname, 'www', 'new-app.html'));

  win.on('resize', () => { scheduleSave(); sendWinState(); });
  win.on('maximize', sendWinState);
  win.on('unmaximize', sendWinState);
  win.on('move', scheduleSave);
  win.on('closed', () => { win = null; });
}

app.whenReady().then(() => {
  loadOverlay();
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    if (permission === 'display-capture') return callback(false);
    callback(true);
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    if (permission === 'display-capture') return false;
    return true;
  });

  createWindow();

  globalShortcut.register('Alt+V', toggleOverlay);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

function sendWinState() {
  if (win && !win.isDestroyed()) {
    win.webContents.send('vybe:win-state', { maximized: win.isMaximized() });
  }
}

ipcMain.on('vybe:win-control', (_e, action) => {
  if (!win || win.isDestroyed()) return;
  try {
    if (action === 'minimize') win.minimize();
    else if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize();
    else if (action === 'close') win.close();
    sendWinState();
  } catch (e) {}
});

ipcMain.handle('vybe:set-overlay', async (_e, on) => {
  await setOverlay(on);
  return { overlay: overlayOn, collapsed };
});

ipcMain.handle('vybe:get-state', () => ({ overlay: overlayOn, collapsed }));
ipcMain.on('vybe:collapse', collapse);
ipcMain.on('vybe:expand', expand);
ipcMain.on('vybe:notify-click', (_e, extra) => {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (extra) win.webContents.send('vybe:open-chat', extra);
});
