'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

function killChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill();
    }
  } catch {}
}

async function runLiveProbe() {
  const favSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#e11d48"/></svg>';
  const server = http.createServer((req, res) => {
    if (req.url === '/favicon.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end(favSvg);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>Chess Focus</title><link rel="icon" type="image/svg+xml" href="/favicon.svg"></head><body style="margin:0;background:#36512d">ok</body></html>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-fs-sleep-atmo-'));
  const scriptPath = path.join(tempDir, 'probe.cjs');
  const repoRoot = path.resolve(__dirname, '..');
  const electronExe = require('electron');

  fs.writeFileSync(scriptPath, `
const assert = require('node:assert/strict');
const path = require('node:path');
const { app, BrowserWindow, WebContentsView, session, ipcMain } = require('electron');
const { AppController } = require(${JSON.stringify(path.join(repoRoot, 'src/main/app-controller.js'))});
const { AtmosphereOverlay } = require(${JSON.stringify(path.join(repoRoot, 'src/main/atmosphere-overlay.js'))});
const { PermissionManager } = require(${JSON.stringify(path.join(repoRoot, 'src/main/permission-manager.js'))});
const { SessionManager } = require(${JSON.stringify(path.join(repoRoot, 'src/main/session-manager.js'))});
const { Store } = require(${JSON.stringify(path.join(repoRoot, 'src/main/store.js'))});
const { registerIpc } = require(${JSON.stringify(path.join(repoRoot, 'src/main/ipc.js'))});
const { titleBarOverlayOptions } = require(${JSON.stringify(path.join(repoRoot, 'src/main/window-controller.js'))});

app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.setPath('userData', ${JSON.stringify(path.join(tempDir, 'ud'))});
setTimeout(() => { console.error('PROBE_TIMEOUT'); app.exit(2); }, 18000).unref();

app.whenReady().then(async () => {
  const store = new Store({ filePath: path.join(app.getPath('userData'), 'data.json') });
  store.load();
  store.updateSetting('appearance', 'atmosphereTheme', 'desk');

  let controller = null;
  const sessionManager = new SessionManager({
    sessionModule: session,
    createPermissionManager: ({ privateMode }) => new PermissionManager({
      privateMode, store, ownerResolver: (wc) => controller?.resolveWebContents(wc) || null,
    }),
  });
  const createBrowserWindow = () => new BrowserWindow({
    x: -32000, y: -32000, width: 1200, height: 800,
    ...(process.platform === 'win32'
      ? { titleBarStyle: 'hidden', titleBarOverlay: titleBarOverlayOptions({ stealthCover: true, dark: false, active: true }) }
      : { frame: false }),
    show: false, skipTaskbar: true,
    webPreferences: {
      preload: ${JSON.stringify(path.join(repoRoot, 'src/preload.js'))},
      additionalArguments: process.platform === 'win32' ? ['--gemini-stealth-start', '--gemini-native-titlebar'] : ['--gemini-stealth-start'],
      nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
    },
  });
  const createRemoteView = ({ sessionPartition, stealthCover = false }) => new WebContentsView({
    webPreferences: {
      preload: stealthCover ? ${JSON.stringify(path.join(repoRoot, 'src/stealth-preload.js'))} : ${JSON.stringify(path.join(repoRoot, 'src/password-preload.js'))},
      nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, partition: sessionPartition,
    },
  });

  controller = new AppController({
    app, store, sessionManager, createBrowserWindow, createRemoteView,
    createAtmosphereOverlay: ({ parentWindow }) => new AtmosphereOverlay({
      parentWindow, BrowserWindow,
      preloadPath: ${JSON.stringify(path.join(repoRoot, 'src/atmosphere-preload.js'))},
      htmlPath: ${JSON.stringify(path.join(repoRoot, 'src/renderer/atmosphere.html'))},
      enabled: true,
    }),
    normalizeUrl: (u) => u,
    stealthEnabled: true,
    stealthCoverUrl: ${JSON.stringify(`${baseUrl}/`)},
    trayEnabled: false,
  });
  registerIpc({ ipcMain, appController: controller });

  const winCtrl = controller.createWindow({ mode: 'normal', ensureInitialTab: false });
  await new Promise((r) => winCtrl.browserWindow.webContents.once('did-finish-load', r));
  winCtrl.browserWindow.showInactive();
  winCtrl.createTab(${JSON.stringify(`${baseUrl}/active`)}, true);
  const bgId = winCtrl.createTab(${JSON.stringify(`${baseUrl}/bg`)}, false, { lazy: true, title: 'Resting Tab', favicon: ${JSON.stringify(`${baseUrl}/favicon.svg`)} });

  // Wait for pre-warmed atmosphere overlay to load while still in stealth cover
  for (let i = 0; i < 40 && !winCtrl.atmosphereOverlay?.loaded; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(winCtrl.stealthCover, true, 'starts in stealth cover');
  assert.equal(winCtrl.atmosphereOverlay.loaded, true, 'atmosphere overlay pre-warmed behind stealth cover');
  assert.equal(winCtrl.atmosphereOverlay.win.getOpacity(), 0, 'pre-warmed atmosphere overlay stays invisible at opacity 0 during stealth');
  const pausedInStealth = await winCtrl.atmosphereOverlay.win.webContents.executeJavaScript('document.documentElement.dataset.paused');
  assert.equal(pausedInStealth, 'true', 'atmosphere animation loop is paused while suppressed in stealth');
  const decorationsMountedInStealth = await winCtrl.atmosphereOverlay.win.webContents.executeJavaScript('Boolean(document.querySelector(".t3plus-holiday-lights, .t3plus-holiday-burst"))');
  assert.equal(decorationsMountedInStealth, true, 'theme decorations are already mounted before first Ctrl+Alt reveal');

  // Count hide/showInactive calls across Ctrl+Alt stealth exit -> must be 0 (instant opacity flip, no DWM animation)
  let showCalls = 0;
  const origShowInactive = winCtrl.atmosphereOverlay.win.showInactive.bind(winCtrl.atmosphereOverlay.win);
  winCtrl.atmosphereOverlay.win.showInactive = () => { showCalls += 1; return origShowInactive(); };

  winCtrl.exitStealthCover('shortcut');
  assert.equal(winCtrl.atmosphereOverlay.win.getOpacity(), 1, 'Ctrl+Alt synchronously flips atmosphere overlay opacity to 1');
  assert.equal(showCalls, 0, 'Ctrl+Alt does not call showInactive() (avoids Windows DWM window-open animation)');
  await new Promise((r) => setTimeout(r, 350));

  const pausedAfterUnlock = await winCtrl.atmosphereOverlay.win.webContents.executeJavaScript('document.documentElement.dataset.paused');
  assert.equal(pausedAfterUnlock, 'false', 'atmosphere resumes after Ctrl+Alt unlock');

  // Verify deferred/at-rest tab is serialized as hibernated/sleeping and renders dimmed with grayscale+faded <img> favicon
  const bgSerialized = winCtrl.tabs.getState().tabs.find((t) => t.id === bgId);
  assert.equal(bgSerialized.sleeping, true, 'deferred background tab reports sleeping=true');
  assert.equal(bgSerialized.hibernated, true, 'deferred background tab reports hibernated=true');

  const restingUi = await winCtrl.browserWindow.webContents.executeJavaScript(\`(() => {
    const node = document.querySelector('.h-vtab[data-tab-id=' + JSON.stringify(\${JSON.stringify(bgId)}) + ']');
    if (!node) return null;
    const img = node.querySelector('.h-tab-favicon img');
    const rowCs = getComputedStyle(node);
    const imgCs = img ? getComputedStyle(img) : null;
    return {
      hasClass: node.classList.contains('is-hibernated'),
      dimAttr: document.documentElement.dataset.dimHibernated,
      rowOpacity: parseFloat(rowCs.opacity),
      imgFilter: imgCs ? imgCs.filter : '',
      imgOpacity: imgCs ? parseFloat(imgCs.opacity) : 1,
    };
  })()\`);
  assert.ok(restingUi, 'resting tab node exists in vertical strip');
  assert.equal(restingUi.hasClass, true, 'resting tab has .is-hibernated class');
  assert.equal(restingUi.dimAttr, 'true');
  assert.ok(restingUi.rowOpacity < 0.7, 'resting tab row is dimmed');
  assert.match(restingUi.imgFilter, /grayscale\\(1\\)/, 'resting tab real <img> favicon is desaturated');
  assert.ok(restingUi.imgOpacity < 0.75, 'resting tab real <img> favicon is faded');

  // Verify HTML5 requestFullscreen resolves immediately, hides chrome + atmosphere, expands bounds, and exits cleanly
  const activeTab = winCtrl.tabs.getActive();
  const boundsBefore = activeTab.view.getBounds();
  const fsEvents = [];
  winCtrl.browserWindow.on('enter-full-screen', () => fsEvents.push('bw:enter-fs:' + winCtrl.browserWindow.isFullScreen()));
  activeTab.view.webContents.on('enter-html-full-screen', () => fsEvents.push('tab:enter-html-fs'));
  const fsRes = await Promise.race([
    activeTab.view.webContents.executeJavaScript(\`new Promise((resolve) => {
      document.documentElement.requestFullscreen().then(() => resolve('ok'), (e) => resolve('err:' + e.name + ':' + e.message));
    })\`, true),
    new Promise((r) => setTimeout(() => r('STUCK:' + JSON.stringify({ url: activeTab.view.webContents.getURL(), isFs: winCtrl.browserWindow.isFullScreen(), htmlFs: winCtrl.htmlFullscreen, stealth: winCtrl.stealthCover, fsEvents })), 2500)),
  ]);
  assert.equal(fsRes, 'ok', 'requestFullscreen() resolves cleanly without hanging');
  await new Promise((r) => setTimeout(r, 300));
  const fsBounds = activeTab.view.getBounds();
  const fsShellSize = winCtrl.browserWindow.getContentSize();
  assert.equal(winCtrl.htmlFullscreen, true, 'htmlFullscreen flag set');
  assert.equal(winCtrl.atmosphereOverlay.win.getOpacity(), 0, 'atmosphere overlay suppressed during HTML fullscreen');
  assert.equal(fsBounds.x, 0);
  assert.equal(fsBounds.y, 0);
  assert.equal(fsBounds.width, fsShellSize[0]);
  assert.equal(fsBounds.height, fsShellSize[1]);
  const headerHiddenInFs = await winCtrl.browserWindow.webContents.executeJavaScript('getComputedStyle(document.querySelector("header")).display');
  assert.equal(headerHiddenInFs, 'none', 'browser header hidden during HTML fullscreen');

  await activeTab.view.webContents.executeJavaScript('document.exitFullscreen()', true);
  await new Promise((r) => setTimeout(r, 350));
  assert.equal(winCtrl.htmlFullscreen, false, 'htmlFullscreen cleared on exitFullscreen()');
  assert.equal(winCtrl.browserWindow.isFullScreen(), false, 'window exits OS fullscreen cleanly');
  assert.equal(winCtrl.atmosphereOverlay.win.getOpacity(), 1, 'atmosphere overlay restored after exiting fullscreen');
  const boundsAfterHtmlFs = activeTab.view.getBounds();
  assert.equal(boundsAfterHtmlFs.x, boundsBefore.x, 'viewport x restored after HTML fullscreen');
  assert.equal(boundsAfterHtmlFs.y, boundsBefore.y, 'viewport y restored after HTML fullscreen');

  // Verify F11 browser fullscreen hides chrome & atmosphere and restores on second toggle
  winCtrl.toggleFullscreen();
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(winCtrl.fullscreen, true);
  assert.equal(winCtrl.atmosphereOverlay.win.getOpacity(), 0, 'atmosphere suppressed during F11 fullscreen');
  const f11Header = await winCtrl.browserWindow.webContents.executeJavaScript('getComputedStyle(document.querySelector("header")).display');
  assert.equal(f11Header, 'none', 'browser header hidden during F11 fullscreen');
  const f11Bounds = activeTab.view.getBounds();
  assert.equal(f11Bounds.x, 0);
  assert.equal(f11Bounds.y, 0);

  winCtrl.toggleFullscreen();
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(winCtrl.fullscreen, false);
  assert.equal(winCtrl.atmosphereOverlay.win.getOpacity(), 1, 'atmosphere restored after F11 exit');
  const headerRestored = await winCtrl.browserWindow.webContents.executeJavaScript('getComputedStyle(document.querySelector("header")).display');
  assert.notEqual(headerRestored, 'none', 'browser header restored after F11 exit');

  controller.quitting = true;
  winCtrl.atmosphereOverlay?.destroy?.();
  winCtrl.browserWindow.destroy();
  console.log('LIVE_ALL_THREE_OK');
  app.exit(0);
}).catch((err) => { console.error(err); app.exit(1); });
`);

  let stdout = '';
  let stderr = '';
  const childEnv = { ...process.env, GEMINI_HEADLESS: '1', GEMINI_STEALTH_TEST: '1', GEMINI_ATMOSPHERE_TEST: '1' };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  const child = spawn(electronExe, [scriptPath], { env: childEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { stdout += d.toString(); });
  child.stderr.on('data', (d) => { stderr += d.toString(); });

  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => { killChild(child); resolve(124); }, 25000);
    child.once('exit', (exitCode) => { clearTimeout(timer); resolve(exitCode); });
  });

  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  try { fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}

  assert.equal(code, 0, `Live probe failed (code=${code}): ${stderr || stdout}`);
  assert.match(stdout, /LIVE_ALL_THREE_OK/);
  console.log('PASS: HTML/F11 fullscreen, dimmed resting tab favicons, and zero-animation pre-warmed atmosphere reveal.');
}

runLiveProbe().catch((err) => { console.error(err); process.exitCode = 1; });
