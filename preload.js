const { contextBridge, ipcRenderer, Notification } = require('electron');
const path = require('path');

function iconPath() {
  try {
    return path.join(__dirname, 'build', 'icon.ico').replace('app.asar', 'app.asar.unpacked');
  } catch (e) {
    return undefined;
  }
}

function notifyDesktop(title, body, extra) {
  try {
    const n = new Notification({
      title: String(title || 'Vybe'),
      body: String(body || ''),
      icon: iconPath()
    });
    n.on('click', () => {
      ipcRenderer.send('vybe:notify-click', extra || {});
    });
    n.show();
  } catch (e) {}
}

let lastMode = null;

contextBridge.exposeInMainWorld('vybeDesktop', {
  isDesktop: true,
  platform: process.platform,
  setOverlay: (on) => ipcRenderer.invoke('vybe:set-overlay', !!on),
  setOverlayOpacity: (v) => ipcRenderer.send('vybe:set-opacity', v),
  resetOverlayBounds: () => ipcRenderer.invoke('vybe:reset-overlay-bounds'),
  getState: () => ipcRenderer.invoke('vybe:get-state'),
  getMode: () => lastMode,
  collapse: () => ipcRenderer.send('vybe:collapse'),
  expand: () => ipcRenderer.send('vybe:expand'),
  winControl: (action) => ipcRenderer.send('vybe:win-control', action),
  notify: (title, body, extra) => notifyDesktop(title, body, extra),
  onModeChange: (cb) => ipcRenderer.on('vybe:overlay-mode', (_e, m) => cb(m)),
  onOpenChat: (cb) => ipcRenderer.on('vybe:open-chat', (_e, x) => cb(x)),
  onWinState: (cb) => ipcRenderer.on('vybe:win-state', (_e, s) => cb(s)),
  onWinModeChanged: (cb) => ipcRenderer.on('vybe:window-mode-changed', () => cb()),
  onForceRerender: (cb) => ipcRenderer.on('vybe:force-rerender-chat', () => cb())
});

function injectOverlayUI() {
  document.documentElement.classList.add('vybe-desktop');
  document.documentElement.classList.add('vybe-platform-' + process.platform);

  const collapse = document.getElementById('vybeOverlayCollapse');
  const exit = document.getElementById('vybeOverlayExit');
  if (collapse) {
    collapse.addEventListener('click', (e) => {
      e.stopPropagation();
      ipcRenderer.send('vybe:collapse');
    });
  }
  if (exit) {
    exit.addEventListener('click', (e) => {
      e.stopPropagation();
      ipcRenderer.invoke('vybe:set-overlay', false).catch(() => {});
    });
  }

  const controls = document.getElementById('windowControls');
  if (controls) {
    controls.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-win]');
      if (!btn) return;
      e.stopPropagation();
      ipcRenderer.send('vybe:win-control', btn.dataset.win);
    });
  }

  document.addEventListener('dblclick', (e) => {
    if (e.target.closest('button,a,input,textarea,select,[data-no-drag]')) return;
    if (document.body.classList.contains('vybe-collapsed')) {
      ipcRenderer.send('vybe:expand');
    }
  });
}

function applyMode(m) {
  lastMode = m || null;
  const collapsedMode = !!(m && m.overlay && m.collapsed);
  const overlayMode = !!(m && m.overlay);
  document.documentElement.classList.toggle('floating-compact', overlayMode);
  document.documentElement.classList.toggle('vybe-desktop-overlay', overlayMode);
  document.documentElement.classList.toggle('vybe-collapsed', collapsedMode);
  document.body.classList.toggle('vybe-collapsed', collapsedMode);
  document.body.classList.toggle('vybe-desktop-overlay', overlayMode);
  // При входе в оверлей сразу применяем сохранённую прозрачность —
  // ползунок живёт в localStorage страницы настроек.
  if (overlayMode) {
    try {
      const v = parseInt(localStorage.getItem('vybe_float_opacity') || '95', 10);
      if (isFinite(v)) ipcRenderer.send('vybe:set-opacity', v / 100);
    } catch (e) {}
  }
  // -webkit-app-region управляется только CSS (.chathead/.panelhead drag,
  // кнопки no-drag) — inline-стиль на body мог глушить drag-зоны.
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', injectOverlayUI);
} else {
  injectOverlayUI();
}

ipcRenderer.on('vybe:overlay-mode', (_e, m) => {
  if (document.body) applyMode(m);
  else lastMode = m || null;
});

ipcRenderer.on('vybe:win-state', (_e, s) => {
  document.documentElement.classList.toggle('vybe-window-maximized', !!(s && s.maximized));
});

ipcRenderer.invoke('vybe:get-state').then((m) => {
  lastMode = m || null;
  if (document.body) applyMode(m);
}).catch(() => {});
