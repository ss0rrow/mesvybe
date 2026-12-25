# Vybe — project notes

## Auto-update mechanism

`new-app.html` and `index.html` carry `<meta name="vybe-build" content="YYYYMMDDHHMM">`.
All updaters compare builds **chronologically as strings** (`rb > local`), so:

- **Bump `vybe-build` on EVERY change** to `new-app.html` / `index.html`, in both the
  root copy and `www/` copy (they must stay identical — `www/` is what Electron and
  Capacitor actually load; root copies are what GitHub Pages serves).
- Format must stay fixed-width `YYYYMMDDHHMM` for string comparison to work.

Where updates happen:

- **Electron** (`electron-main.js`): fetches
  `https://ss0rrow.github.io/mesvybe/new-app.html?t=<ts>` with a 3s timeout on start,
  caches a newer build in `%APPDATA%/vybe/vybe-web/`, and reloads the window.
  Offline/timeout → loads newest of bundled `www/new-app.html` vs cache.
- **Android (Capacitor)**: bootstrap script at top of `new-app.html` — inside
  `Capacitor.isNativePlatform()` it applies a newer cached copy from
  `localStorage["vybe:hot-html"]` via `document.write`, then checks the remote URL
  (3s timeout). Hot-applied docs set `window.__vybeHotApplied` to avoid loops.
  `window.Capacitor` and plugins survive `document.write` (same window/origin).
- **Web**: same script polls the remote build (once ~1.5s after load, then every
  10 min) and reloads on newer build; `index.html` does the same for itself.

## Build / sync commands (Windows, PowerShell)

- Git is NOT on PATH — use portable MinGit: `$env:PATH="C:\Vybe\tools\mingit\cmd;$env:PATH"; git ...`
- `npm`/`npx` .ps1 shim is blocked — call `npx.cmd` / `cmd /c "npx ..."`.
- Sync web assets to Android: `cmd /c "npx cap sync android"`
- APK: `cd android; $env:JAVA_HOME='C:\Program Files\Android\Android Studio\jbr'; .\gradlew.bat assembleDebug`
  → `android/app/build/outputs/apk/debug/app-debug.apk`
- PC build: `cmd /c "npx electron-builder --win"` → `dist/`
- `www/`, `android/`, `dist/`, `tools/`, `node_modules/` are gitignored; only root
  files are pushed (Pages serves the repo root).
