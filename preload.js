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
  setOverlay: (on) => ipcRenderer.invoke('vybe:set-overlay', !!on),
  getState: () => ipcRenderer.invoke('vybe:get-state'),
  getMode: () => lastMode,
  collapse: () => ipcRenderer.send('vybe:collapse'),
  expand: () => ipcRenderer.send('vybe:expand'),
  notify: (title, body, extra) => notifyDesktop(title, body, extra),
  onModeChange: (cb) => ipcRenderer.on('vybe:overlay-mode', (_e, m) => cb(m)),
  onOpenChat: (cb) => ipcRenderer.on('vybe:open-chat', (_e, x) => cb(x))
});

function injectOverlayUI() {
  if (document.getElementById('vybeDesktopBar')) return;

  const style = document.createElement('style');
  style.textContent = `
    #vybeDesktopBar{position:fixed;top:0;left:0;right:0;height:30px;z-index:2147483000;
      display:none;align-items:center;justify-content:space-between;padding:0 6px 0 12px;
      background:rgba(30,15,60,.92);color:#cfc4ee;font:600 12px/1 system-ui,sans-serif;
      -webkit-app-region:drag;user-select:none;border-bottom:1px solid rgba(255,255,255,.08)}
    #vybeDesktopBar button{width:24px;height:22px;border:0;border-radius:6px;background:transparent;
      color:#cfc4ee;font-size:16px;line-height:1;cursor:pointer;-webkit-app-region:no-drag;padding:0}
    #vybeDesktopBar button:hover{background:rgba(255,255,255,.12)}
    body.vybe-collapsed{cursor:grab}
  `;
  document.head.appendChild(style);

  const bar = document.createElement('div');
  bar.id = 'vybeDesktopBar';
  bar.innerHTML = '<span>Vybe</span><button type="button" id="vybeDesktopMinus" aria-label="Свернуть">−</button>';
  document.body.appendChild(bar);

  bar.querySelector('#vybeDesktopMinus').addEventListener('click', (e) => {
    e.stopPropagation();
    ipcRenderer.send('vybe:collapse');
  });

  document.addEventListener('dblclick', () => {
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
  document.body.classList.toggle('vybe-collapsed', collapsedMode);
  document.body.style.setProperty('-webkit-app-region', collapsedMode ? 'drag' : 'no-drag');
  const bar = document.getElementById('vybeDesktopBar');
  if (bar) bar.style.display = overlayMode && !collapsedMode ? 'flex' : 'none';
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

ipcRenderer.invoke('vybe:get-state').then((m) => {
  lastMode = m || null;
  if (document.body) applyMode(m);
}).catch(() => {});
