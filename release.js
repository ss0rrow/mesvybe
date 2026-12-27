#!/usr/bin/env node
/* Vybe one-command release.
 *
 *   node tools/release.js [--version 1.0.2] [--notes "text"] [--skip-git]
 *
 * What it does:
 *  1. Syncs package.json / package-lock.json / android version to --version
 *     (default: current package.json version) and bumps build = YYYYMMDDHH.
 *  2. Copies www/new-app.html -> new-app.html, runs `npx cap sync android`.
 *  3. Builds app-debug.apk -> releases/Vybe-latest.apk (served by GitHub Pages).
 *  4. Builds the Windows installer via electron-builder.
 *  5. Publishes a GitHub Release (tag v<version>) with latest.yml + exe +
 *     blockmap; version.json.exeUrl points at the installer, which
 *     installed apps download and run silently (/S) on quit.
 *     Token is taken from `git credential fill` (same as git push).
 *  6. Rewrites version.json and commits+pushes everything (unless --skip-git).
 *
 * NOTE: the exe (~129MB) exceeds GitHub's 100MB repo file limit, so it is
 * distributed via GitHub Releases instead of releases/.
 */
const { execSync, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const REPO = 'ss0rrow/mesvybe';
const APK_NAME = 'Vybe-latest.apk';
const PAGES = 'https://ss0rrow.github.io/mesvybe';

const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : null; };
const has = k => args.includes('--' + k);
const VERSION = opt('version');
const NOTES = opt('notes') || '';
const SKIP_GIT = has('skip-git');
const SKIP_EXE_RELEASE = has('skip-exe-release');

const sh = (cmd, cwd, env) => {
  console.log('\n> ' + cmd);
  execSync(cmd, { cwd: cwd || ROOT, stdio: 'inherit', shell: true, env: { ...process.env, ...env } });
};

function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
function writeJson(p, o) { fs.writeFileSync(p, JSON.stringify(o, null, 2) + '\n'); }

// git may not be on PATH on this machine — fall back to portable MinGit.
function gitExe() {
  try { execSync('git --version', { stdio: 'ignore' }); return 'git'; }
  catch (e) {
    const p = path.join(ROOT, 'tools', 'mingit', 'cmd', 'git.exe');
    if (fs.existsSync(p)) return '"' + p + '"';
    return 'git';
  }
}
const GIT = gitExe();

function ghToken() {
  try {
    const out = execFileSync(GIT.includes('"') ? GIT.slice(1, -1) : GIT,
      ['credential', 'fill'],
      { input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8' });
    const m = /^password=(.+)$/m.exec(out);
    if (m) return m[1].trim();
  } catch (e) {}
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  console.warn('WARN: no GitHub token (git credential / GH_TOKEN) — skipping release publish.');
  return null;
}

async function api(method, url, token, body, isForm) {
  const headers = { 'Accept': 'application/vnd.github+json', 'User-Agent': 'vybe-release' };
  if (token) headers['Authorization'] = 'token ' + token;
  let payload;
  if (body instanceof Buffer || typeof body === 'string' && isForm) {
    payload = body;
    headers['Content-Type'] = 'application/octet-stream';
  } else if (body) {
    payload = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) {}
  if (!res.ok) throw new Error('GitHub API ' + res.status + ': ' + (json && json.message || text.slice(0, 200)));
  return json;
}

async function publishExeRelease(version, latestYmlPath) {
  const token = ghToken();
  if (!token) return;
  const tag = 'v' + version;
  // Найти или создать релиз.
  let rel = null;
  const list = await api('GET', `https://api.github.com/repos/${REPO}/releases`, token);
  rel = (list || []).find(r => r.tag_name === tag);
  if (!rel) {
    rel = await api('POST', `https://api.github.com/repos/${REPO}/releases`, token, {
      tag_name: tag, target_commitish: 'main',
      name: 'Vybe ' + version,
      body: NOTES || 'Vybe ' + version,
      draft: false, prerelease: false
    });
    console.log('Created release ' + tag);
  } else {
    // Перезаливка: сносим старые ассеты с теми же именами.
    for (const a of rel.assets || []) {
      await api('DELETE', a.url, token).catch(() => {});
    }
    console.log('Reusing release ' + tag);
  }
  const upload = async (file, name) => {
    const buf = fs.readFileSync(file);
    const url = rel.upload_url.split('{')[0] + '?name=' + encodeURIComponent(name);
    // exe ~130MB: node fetch периодически обрывается — большие файлы
    // заливаем через curl.exe (на Windows он есть в System32).
    if (buf.length > 20 * 1024 * 1024 && process.platform === 'win32') {
      execFileSync('curl.exe', [
        '-sS', '--retry', '3', '--retry-delay', '5',
        '-X', 'POST',
        '-H', 'Authorization: token ' + token,
        '-H', 'Accept: application/vnd.github+json',
        '-H', 'Content-Type: application/octet-stream',
        '--data-binary', '@' + file,
        url
      ], { stdio: 'inherit' });
    } else {
      await api('POST', url, token, buf, true);
    }
    console.log('  asset: ' + name + ' (' + (buf.length / 1048576).toFixed(1) + ' MB)');
  };
  const dist = path.join(ROOT, 'dist');
  const yml = readFileSyncSafe(path.join(dist, 'latest.yml'));
  const exeName = (/path:\s*(\S+)/.exec(yml) || [])[1] || ('Vybe-Setup-' + version + '.exe');
  const exeFile = path.join(dist, 'Vybe Setup ' + version + '.exe');
  const exeExists = fs.existsSync(exeFile) ? exeFile : null;
  if (!exeExists) throw new Error('Installer not found in dist/ — run electron-builder first.');
  await upload(path.join(dist, 'latest.yml'), 'latest.yml');
  await upload(exeExists, exeName);
  const bm = path.join(dist, exeName + '.blockmap');
  const bmAlt = path.join(dist, 'Vybe Setup ' + version + '.exe.blockmap');
  if (fs.existsSync(bm)) await upload(bm, exeName + '.blockmap');
  else if (fs.existsSync(bmAlt)) await upload(bmAlt, exeName + '.blockmap');
  console.log('GitHub release published: ' + rel.html_url);
}
function readFileSyncSafe(p) { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return ''; } }

async function main() {
  const pkgPath = path.join(ROOT, 'package.json');
  const pkg = readJson(pkgPath);
  const version = VERSION || pkg.version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Bad version: ' + version);
  // versionCode — 32-битный int у Android: номер сборки обязан расти
  // (иначе обновление отклоняется как даунгрейд), но не переполнять
  // Integer.MAX_VALUE, поэтому формат строго YYYYMMDDHH и не ниже
  // предыдущей сборки из version.json.
  const _d = new Date();
  const _ymd = String(_d.getFullYear()) + String(_d.getMonth() + 1).padStart(2, '0') +
    String(_d.getDate()).padStart(2, '0');
  let build = parseInt(_ymd + String(_d.getHours()).padStart(2, '0'), 10);
  try {
    const prev = Number(JSON.parse(fs.readFileSync(path.join(ROOT, 'version.json'), 'utf8')).versionCode) || 0;
    if (build <= prev) build = prev + 1;
  } catch (e) {}

  // 1. versions
  if (pkg.version !== version) { pkg.version = version; writeJson(pkgPath, pkg); }
  const lockPath = path.join(ROOT, 'package-lock.json');
  if (fs.existsSync(lockPath)) {
    const lock = readJson(lockPath);
    lock.version = version;
    if (lock.packages && lock.packages['']) lock.packages[''].version = version;
    writeJson(lockPath, lock);
  }
  const gradlePath = path.join(ROOT, 'android', 'app', 'build.gradle');
  let gradle = fs.readFileSync(gradlePath, 'utf8');
  gradle = gradle.replace(/versionCode\s+\d+/, 'versionCode ' + build)
    .replace(/versionName\s+"[^"]+"/, 'versionName "' + version + '"');
  fs.writeFileSync(gradlePath, gradle);
  console.log('version=' + version + ' build=' + build);

  // 2. web -> android sync
  fs.copyFileSync(path.join(ROOT, 'www', 'new-app.html'), path.join(ROOT, 'new-app.html'));
  fs.copyFileSync(path.join(ROOT, 'www', 'index.html'), path.join(ROOT, 'index.html'));
  sh('npx cap sync android');

  // 3. APK
  sh('gradlew.bat assembleDebug', path.join(ROOT, 'android'),
    { JAVA_HOME: 'C:\\Program Files\\Android\\Android Studio\\jbr' });
  fs.mkdirSync(path.join(ROOT, 'releases'), { recursive: true });
  const apkSrc = path.join(ROOT, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
  fs.copyFileSync(apkSrc, path.join(ROOT, 'releases', APK_NAME));
  console.log('APK -> releases/' + APK_NAME);

  // 4. exe
  if (!has('skip-exe')) {
    sh('npx electron-builder --win');
  }

  // 5. version.json
  const vjson = {
    version, build, versionCode: build,
    apkUrl: PAGES + '/releases/' + APK_NAME,
    exeUrl: 'https://github.com/' + REPO + '/releases/latest/download/Vybe-Setup-' + version + '.exe',
    notes: NOTES || ''
  };
  writeJson(path.join(ROOT, 'version.json'), vjson);

  // 6. GitHub release for the exe (version.json.exeUrl)
  if (!SKIP_EXE_RELEASE && !has('skip-exe')) {
    await publishExeRelease(version);
  }

  // 7. git
  if (!SKIP_GIT) {
    sh(GIT + ' add -A');
    sh(GIT + ' -c user.name="Devin" -c user.email="158243242+devin-ai-integration[bot]@users.noreply.github.com" commit -m "Release ' + version + ' (build ' + build + ')"');
    sh(GIT + ' push origin main');
  }
  console.log('\nDONE: Vybe ' + version + ' (build ' + build + ') released.');
}

main().catch(e => { console.error('\nRELEASE FAILED:', e.message || e); process.exit(1); });
