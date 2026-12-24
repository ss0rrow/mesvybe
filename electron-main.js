const { app, BrowserWindow, globalShortcut, ipcMain, session, screen } = require('electron');
const path = require('path');

app.setAppUserModelId('Vybe');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

const BG = '#1E0F3C';
const NORMAL_SIZE = { width: 1100, height: 750 };
const CHAT_SIZE = { width: 340, height: 280 };
const BALL_SIZE = { width: 56, height: 56 };

let win = null;
let overlayOn = false;
let collapsed = false;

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

async function setOverlay(on) {
  overlayOn = !!on;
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
  win.setResizable(false);
  // Оверлей меньше минимального размера обычного окна — временно
  // опускаем ограничения, чтобы setBounds применился.
  win.setMinimumSize(300, 200);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  await win.setBounds(chatBounds(CHAT_SIZE));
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
  await win.setBounds(chatBounds(CHAT_SIZE));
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

  win.on('closed', () => { win = null; });
}

app.whenReady().then(() => {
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
