const { app, BrowserWindow, globalShortcut, ipcMain, session, screen, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');

app.setAppUserModelId('Vybe');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
// Совместимость со старыми ПК/драйверами и капризными сетями:
// мягкий SSL-фолбэк и отключённый GPU-сэндбокс против белых экранов.
app.commandLine.appendSwitch('ignore-certificate-errors');
app.commandLine.appendSwitch('disable-gpu-sandbox');

const BG = '#1E0F3C';
const NORMAL_SIZE = { width: 1100, height: 750 };
const CHAT_SIZE = { width: 380, height: 480 };
const OVERLAY_MIN = { width: 320, height: 360 };
const BALL_SIZE = { width: 56, height: 56 };

let win = null;
let overlayOn = false;
let collapsed = false;
let overlayOpacity = 1;
let savedOverlay = null;
let saveTimer = null;
let remoteCheckDone = false;

// Живое обновление интерфейса: свежий new-app.html качается с GitHub Pages
// (таймаут 3с, параметр ?t= против кэша) и кладётся в userData. При старте
// грузится более новая из двух версий (встроенная www/ или кэш), а при
// офлайне/таймауте — последняя доступная.
const REMOTE_APP_URL = 'https://ss0rrow.github.io/mesvybe/new-app.html';
const WEB_DIR = () => path.join(__dirname, 'www');
const WEB_CACHE_DIR = () => path.join(app.getPath('userData'), 'vybe-web');
const BUNDLED_APP_FILE = () => path.join(WEB_DIR(), 'new-app.html');
const CACHED_APP_FILE = () => path.join(WEB_CACHE_DIR(), 'new-app.html');

function vybeBuildOf(html) {
  const m = /vybe-build"\s+content="([^"]+)"/.exec(html || '');
  return m ? m[1] : '';
}

// Принимаем только похожий на полный документ HTML — защита от
// битых/пустых ответов GitHub Pages и повреждённого кэша.
function looksLikeAppHtml(html) {
  return typeof html === 'string' && html.length > 20000 &&
    html.indexOf('vybe-build') > -1 &&
    /<html[\s>]/i.test(html) && html.indexOf('</body>') > -1;
}

function startAppFile() {
  try {
    const bb = vybeBuildOf(fs.readFileSync(BUNDLED_APP_FILE(), 'utf8'));
    const cf = CACHED_APP_FILE();
    if (fs.existsSync(cf) && fs.statSync(cf).size > 20000) {
      const cb = vybeBuildOf(fs.readFileSync(cf, 'utf8'));
      if (cb && (!bb || cb > bb)) return cf;
    }
  } catch (e) {}
  return BUNDLED_APP_FILE();
}

async function checkRemoteAppUpdate() {
  if (remoteCheckDone) return;
  remoteCheckDone = true;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 3000);
    const res = await fetch(REMOTE_APP_URL + '?t=' + Date.now(), {
      cache: 'no-store',
      signal: ctrl.signal
    });
    clearTimeout(timer);
    if (!res.ok) return;
    const html = await res.text();
    if (!looksLikeAppHtml(html)) return;
    const rb = vybeBuildOf(html);
    if (!rb) return;
    const currentFile = startAppFile();
    const cb = vybeBuildOf(fs.readFileSync(currentFile, 'utf8'));
    if (!cb || rb <= cb) return;
    fs.mkdirSync(WEB_CACHE_DIR(), { recursive: true });
    fs.writeFileSync(CACHED_APP_FILE(), html);
    try {
      for (const f of fs.readdirSync(WEB_DIR())) {
        if (f === 'new-app.html') continue;
        fs.copyFileSync(path.join(WEB_DIR(), f), path.join(WEB_CACHE_DIR(), f));
      }
    } catch (e) {}
    if (win && !win.isDestroyed()) win.loadFile(CACHED_APP_FILE());
  } catch (e) {}
}

function overlayStateFile() {
  return path.join(app.getPath('userData'), 'vybe-overlay.json');
}

// Геометрия плавающего окна (width/height/x/y) — отдельный файл,
// чтобы переживать перезапуск и переключения Alt+V внутри сессии.
function floatingBoundsFile() {
  return path.join(app.getPath('userData'), 'floating-bounds.json');
}

// Тихое обновление нативной оболочки: version.json на GitHub Pages —
// единый источник правды (тот же, что у Android). Если version/build
// новее текущего — exe из exeUrl качается в фоне в userData и
// запускается с флагом /S (тихая установка NSIS) при выходе из приложения.
const VERSION_JSON_URL = 'https://ss0rrow.github.io/mesvybe/version.json';
const SHELL_STATE_FILE = () => path.join(app.getPath('userData'), 'vybe-shell-update.json');
let shellUpdatePending = null;
let shellUpdateChecking = false;

function semverGt(a, b) {
  const pa = String(a).split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

async function checkShellUpdate() {
  if (!app.isPackaged || process.platform !== 'win32') return;
  if (shellUpdatePending || shellUpdateChecking) return;
  shellUpdateChecking = true;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 6000);
    const res = await fetch(VERSION_JSON_URL + '?t=' + Date.now(), {
      cache: 'no-store', signal: ctrl.signal
    });
    clearTimeout(timer);
    if (!res.ok) return;
    const meta = await res.json();
    const remoteVer = String(meta.version || '');
    const remoteBuild = Number(meta.build || 0);
    const exeUrl = String(meta.exeUrl || '');
    if (!remoteVer || !exeUrl) return;
    let state = null;
    try { state = JSON.parse(fs.readFileSync(SHELL_STATE_FILE(), 'utf8')); } catch (e) {}
    const storedBuild = state && Number(state.build) || 0;
    if (semverGt(remoteVer, app.getVersion())) {
      // новая версия оболочки — качаем
    } else if (remoteVer === app.getVersion() && remoteBuild > storedBuild) {
      if (!state) {
        // первый запуск этой сборки: просто запоминаем build,
        // чтобы не качать тот же exe повторно
        try { fs.writeFileSync(SHELL_STATE_FILE(), JSON.stringify({ version: remoteVer, build: remoteBuild })); } catch (e) {}
        return;
      }
      // та же версия, но более свежий билд — качаем
    } else {
      return;
    }
    const dir = path.join(app.getPath('userData'), 'vybe-update');
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, 'Vybe-Setup-latest.exe');
    const r2 = await fetch(exeUrl, { cache: 'no-store' });
    if (!r2.ok || !r2.body) return;
    const buf = Buffer.from(await r2.arrayBuffer());
    // Защита от битого/пустого ответа — не затираем рабочий установщик.
    if (buf.length < 5 * 1024 * 1024) return;
    fs.writeFileSync(dest, buf);
    shellUpdatePending = dest;
    try {
      fs.writeFileSync(SHELL_STATE_FILE(), JSON.stringify({ version: remoteVer, build: remoteBuild, pending: dest }));
    } catch (e) {}
  } catch (e) {}
  finally { shellUpdateChecking = false; }
}

function resumePendingShellUpdate() {
  try {
    const state = JSON.parse(fs.readFileSync(SHELL_STATE_FILE(), 'utf8'));
    if (state && state.pending && fs.existsSync(state.pending)) {
      shellUpdatePending = state.pending;
    }
  } catch (e) {}
}

function loadOverlay() {
  try { savedOverlay = JSON.parse(fs.readFileSync(floatingBoundsFile(), 'utf8')); }
  catch (e) {
    // миграция со старого файла, если floating-bounds.json ещё нет
    try { savedOverlay = JSON.parse(fs.readFileSync(overlayStateFile(), 'utf8')); }
    catch (e2) { savedOverlay = null; }
  }
}

function saveOverlay() {
  if (!win || win.isDestroyed() || !overlayOn || collapsed) return;
  try {
    const b = win.getBounds();
    // Страховка от перезаписи floating-bounds.json развёрнутым
    // окном: сохраняем ТОЛЬКО настоящие размеры плавающего окна.
    if (b.width >= 650 || b.height >= 750) return;
    // Обновляем и память, и диск: иначе overlayBounds() при повторном
    // включении брал устаревшие bounds, прочитанные при старте приложения.
    savedOverlay = b;
    fs.writeFileSync(floatingBoundsFile(), JSON.stringify(b));
  } catch (e) {}
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveOverlay, 400);
}

// Мгновенная запись текущих bounds в floating-bounds.json —
// вызывается перед выходом из оверлея и при завершении приложения,
// чтобы не потерять финальную позицию/размер из-за debounce-таймера.
function persistBoundsNow() {
  if (!win || win.isDestroyed()) return;
  try {
    const b = win.getBounds();
    savedOverlay = b;
    fs.writeFileSync(floatingBoundsFile(), JSON.stringify(b));
  } catch (e) {}
}

function overlayBounds() {
  const { workArea } = screen.getPrimaryDisplay();
  const b = (savedOverlay && typeof savedOverlay === 'object') ? savedOverlay : CHAT_SIZE;
  // Строго по сохранённым координатам и размеру: пользователь мог сам
  // растянуть окно — не ограничиваем максимум, только минимум и экран.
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

// Прозрачность оверлея: значение приходит из настроек (localStorage
// на стороне страницы), применяется только пока окно в плавающем
// режиме; при выходе в обычное окно возвращаем 1.0.
function applyOverlayOpacity() {
  if (!win || win.isDestroyed()) return;
  try { win.setOpacity(overlayOn ? overlayOpacity : 1); } catch (e) {}
}

function sendMode() {
  if (win && !win.isDestroyed()) {
    win.webContents.send('vybe:overlay-mode', { overlay: overlayOn, collapsed });
  }
}

// Сразу после setBounds просим рендерер пересобрать текстуру чата:
// invalidate() заставляет Chromium перерисовать кадр, а события
// 'vybe:window-mode-changed' и 'vybe:force-rerender-chat' дают странице
// шанс почистить GPU-хинты (will-change/translateZ/contain) и
// полностью перерендерить ленту сообщений.
function repaintWebContents(force) {
  if (!win || win.isDestroyed()) return;
  try { win.webContents.invalidate(); } catch (e) {}
  try { win.webContents.send('vybe:window-mode-changed'); } catch (e) {}
  if (force) {
    try { win.webContents.send('vybe:force-rerender-chat'); } catch (e) {}
  }
}

function updateTitleBarChrome(on) {
  if (!win || win.isDestroyed()) return;
  if (process.platform === 'darwin') {
    try { win.setWindowButtonVisibility(!on); } catch (e) {}
    return;
  }
  try {
    // В плавающем режиме прячем системные кнопки Windows полностью:
    // нулевой overlay и прозрачные символы убирают регион WCO,
    // остаются только наши кнопки в шапке чата.
    win.setTitleBarOverlay(on
      ? { color: '#00000000', symbolColor: '#00000000', height: 0 }
      : { color: '#0E0F12', symbolColor: '#cfc4ee', height: 34 });
  } catch (e) {}
}

async function setOverlay(on) {
  // Перед выключением оверлея фиксируем финальные координаты/размер —
  // следующее включение откроет окно строго в этом месте.
  // В свёрнутом шарике bounds = 56x56, их сохранять нельзя.
  if (!on && overlayOn && !collapsed) {
    // Принудительно фиксируем финальные координаты плавающего окна
    // ДО того, как начнём разворачивать его обратно в полноразмерный
    // режим — последующие события 'resize'/'move' уже не должны
    // перезаписать floating-bounds.json размерами обычного окна.
    persistBoundsNow();
    clearTimeout(saveTimer);
  }
  overlayOn = !!on;
  applyOverlayOpacity();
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
    repaintWebContents();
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
  repaintWebContents(true);
  win.show();
  win.focus();
  sendMode();
}

async function collapse() {
  if (!win || win.isDestroyed() || !overlayOn || collapsed) return;
  collapsed = true;
  await win.setBounds(chatBounds(BALL_SIZE));
  repaintWebContents();
  win.blur();
  sendMode();
}

async function expand() {
  if (!win || win.isDestroyed() || !overlayOn || !collapsed) return;
  collapsed = false;
  await win.setBounds(overlayBounds());
  repaintWebContents(true);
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
    // transparent:false обязателен: setOpacity() на Windows работает
    // только у непрозрачных окон.
    transparent: false,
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
      // Кэш скомпилированного JS (V8 code cache): окно открывается
      // заметно быстрее при повторных запусках и после хот-апдейтов.
      v8CacheOptions: 'code',
      // Окно грузит только локальный файл (loadFile), поэтому ослабляем
      // webSecurity, чтобы запросы к Supabase не резались CORS при file://.
      webSecurity: false,
      backgroundThrottling: false
    }
  });

  win.once('ready-to-show', () => {
    if (win && !win.isDestroyed()) win.show();
  });

  // Сначала всегда локальный файл: окно отрисовывается мгновенно,
  // проверка GitHub Pages идёт строго в фоне после первой отрисовки.
  win.loadFile(startAppFile());
  let updateChecked = false;
  win.webContents.once('did-finish-load', () => {
    setTimeout(() => {
      if (!updateChecked) { updateChecked = true; checkRemoteAppUpdate(); }
    }, 1500);
  });

  // Любой сбой загрузки/рендера → принудительно локальный www/new-app.html.
  let failReloads = 0;
  const fallbackLoad = (why) => {
    try {
      if (!win || win.isDestroyed()) return;
      if (failReloads > 2) return; // не зацикливаемся
      failReloads++;
      console.warn('Vybe fallback load:', why);
      win.loadFile(BUNDLED_APP_FILE());
    } catch (e) {}
  };
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame) return;
    if (code === -3) return; // ERR_ABORTED — штатная отмена навигации
    fallbackLoad('did-fail-load ' + code + ' ' + desc + ' ' + url);
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    fallbackLoad('render-process-gone ' + (details && details.reason));
  });
  // Успешная отрисовка — сбрасываем счётчик фолбэков.
  win.webContents.on('did-finish-load', () => { failReloads = 0; });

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

  // Автообновление нативной оболочки через version.json (GitHub Pages):
  // exe скачивается в фоне и ставится молча (/S) при выходе. Работает
  // только в установленной сборке, в dev — тихо пропускаем.
  if (app.isPackaged) {
    resumePendingShellUpdate();
    setTimeout(() => { try { checkShellUpdate(); } catch (e) {} }, 10000);
    setInterval(() => {
      try { checkShellUpdate(); } catch (e) {}
    }, 4 * 60 * 60 * 1000);
  }

  globalShortcut.register('Alt+V', toggleOverlay);

  // Сбой GPU-процесса (старые видеокарты/драйверы) → откат на
  // программный рендеринг, чтобы окно не оставалось белым/чёрным.
  app.on('child-process-gone', (_e, details) => {
    if (details && details.type === 'GPU') {
      try { app.disableHardwareAcceleration(); } catch (e) {}
    }
  });

  // После сна/пробуждения Windows даём updater'у повторный шанс
  // подтянуть свежий new-app.html (до этого проверка уже отработала).
  powerMonitor.on('resume', () => {
    remoteCheckDone = false;
    setTimeout(() => { try { checkRemoteAppUpdate(); } catch (e) {} }, 2000);
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  // Пишем bounds только из развёрнутого оверлея — в свёрнутом
  // шарике getBounds() вернул бы 56x56 и затёр сохраненное окно.
  try { if (overlayOn && !collapsed) persistBoundsNow(); } catch (e) {}
  // Тихая установка скачанного обновления оболочки (NSIS /S).
  if (shellUpdatePending && process.platform === 'win32') {
    try {
      const { spawn } = require('child_process');
      spawn(shellUpdatePending, ['/S'], { detached: true, stdio: 'ignore' }).unref();
    } catch (e) {}
  }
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

// Ползунок «Прозрачность плавающего окна» из настроек страницы.
ipcMain.on('vybe:set-opacity', (_e, v) => {
  const n = Math.min(1, Math.max(0.4, Number(v)));
  if (!isFinite(n)) return;
  overlayOpacity = n;
  applyOverlayOpacity();
});

// «Сбросить размер и позицию»: стираем floating-bounds.json и, если
// оверлей сейчас развёрнут, возвращаем окно в дефолт 380x480 справа
// внизу экрана.
ipcMain.handle('vybe:reset-overlay-bounds', async () => {
  savedOverlay = null;
  try { fs.unlinkSync(floatingBoundsFile()); } catch (e) {}
  if (win && !win.isDestroyed() && overlayOn && !collapsed) {
    await win.setBounds(overlayBounds());
    repaintWebContents();
  }
  return { ok: true };
});
ipcMain.on('vybe:collapse', collapse);
ipcMain.on('vybe:expand', expand);
ipcMain.on('vybe:notify-click', (_e, extra) => {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (extra) win.webContents.send('vybe:open-chat', extra);
});
