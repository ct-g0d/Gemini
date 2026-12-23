'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const { ExtensionManager } = require('../src/main/extension-manager.js');
const { TabController } = require('../src/main/tab-controller.js');
const { WindowController } = require('../src/main/window-controller.js');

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

function makeFakeView() {
  const wc = new EventEmitter();
  wc.id = Math.floor(Math.random() * 100000);
  wc.loadedUrls = [];
  wc.throttlingCalls = [];
  wc.captureCalls = 0;
  wc.loadURL = (u) => { wc.loadedUrls.push(u); return Promise.resolve(); };
  wc.loadFile = () => Promise.resolve();
  wc.setBackgroundThrottling = (v) => wc.throttlingCalls.push(Boolean(v));
  wc.setAudioMuted = () => {};
  wc.setZoomFactor = () => {};
  wc.setWindowOpenHandler = () => {};
  wc.isDestroyed = () => false;
  wc.isCurrentlyAudible = () => false;
  wc.getURL = () => wc.loadedUrls.at(-1) || '';
  wc.getTitle = () => 'Test';
  wc.invalidate = () => {};
  wc.focus = () => {};
  wc.stop = () => {};
  wc.close = () => {};
  wc.destroy = () => {};
  wc.capturePage = async () => { wc.captureCalls += 1; return null; };
  return {
    webContents: wc,
    visible: false,
    setBounds() {},
    setBorderRadius() {},
    setVisible(v) { this.visible = Boolean(v); },
  };
}

function makeFakeWindow() {
  const wc = new EventEmitter();
  wc.id = 1;
  wc.isDestroyed = () => false;
  wc.focus = () => {};
  wc.invalidate = () => {};
  wc.setZoomFactor = () => {};
  wc.send = () => {};
  const win = new EventEmitter();
  win.id = 1;
  win.webContents = wc;
  win.contentView = {
    children: [],
    addChildView(v, idx) {
      this.children = this.children.filter((c) => c !== v);
      if (Number.isInteger(idx) && idx >= 0 && idx <= this.children.length) this.children.splice(idx, 0, v);
      else this.children.push(v);
    },
    removeChildView(v) { this.children = this.children.filter((c) => c !== v); },
  };
  win.getContentSize = () => [1280, 800];
  win.isDestroyed = () => false;
  win.isFocused = () => true;
  win.isMaximized = () => false;
  win.isFullScreen = () => false;
  win.isMinimized = () => false;
  win.setTitle = () => {};
  win.setTitleBarOverlay = () => {};
  win.close = () => { win.emit('close'); win.emit('closed'); };
  return win;
}

async function runUnitChecks() {
  // 1. Stealth cover waits for proxy ready when proxy is pending, then preconnects + loads URL
  let resolveProxy;
  let proxySettled = false;
  const proxyPromise = new Promise((r) => { resolveProxy = () => { proxySettled = true; r(true); }; });
  const preconnected = [];
  const win = makeFakeWindow();
  const wcCtrl = new WindowController({
    id: 'stealth-proxy-test',
    browserWindow: win,
    viewFactory: () => makeFakeView(),
    normalizeUrl: (u) => u,
    stealthEnabled: true,
    startInStealthCover: true,
    stealthCoverUrl: 'https://chatgpt.com/',
    isProxyReady: () => proxySettled,
    whenProxyReady: () => proxyPromise,
    preconnect: (url) => { preconnected.push(url); },
  });
  assert.equal(wcCtrl.stealthCover, true, 'starts in stealth cover');
  assert.equal(wcCtrl.stealthCoverView.visible, true, 'stealth cover view is visible immediately');
  assert.deepEqual(wcCtrl.stealthCoverView.webContents.loadedUrls, [], 'defers stealth loadURL until proxy settles');
  resolveProxy();
  await proxyPromise;
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(preconnected, ['https://chatgpt.com/'], 'preconnects stealthCoverUrl once proxy settles');
  assert.deepEqual(wcCtrl.stealthCoverView.webContents.loadedUrls, ['https://chatgpt.com/'], 'loads stealthCoverUrl right after proxy settles');

  // 2. Tabs created while viewsSuppressed (stealth) are background-throttled & did-stop-loading avoids auto capturePage()
  const tabId = wcCtrl.createTab('https://example.com/', true);
  const tab = wcCtrl.tabs.getTab(tabId);
  assert.equal(tab.backgroundThrottling, true, 'active tab created under stealth cover stays background-throttled');
  wcCtrl.exitStealthCover('shortcut');
  assert.equal(tab.backgroundThrottling, false, 'active tab unthrottles on stealth exit');
  tab.view.webContents.emit('did-stop-loading');
  assert.equal(tab._thumbTimer || null, null, 'did-stop-loading must not schedule an automatic capturePage() GPU readback timer');

  wcCtrl.finalizeClose();

  // 3. ExtensionManager skips registering extension-preload.js when 0 extensions are enabled
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-ext-skip-'));
  try {
    let registerCalls = 0;
    const fakeSession = {
      registerPreloadScript() { registerCalls += 1; },
      extensions: { loadExtension: async () => ({ id: 'fakeext', manifest: { name: 'Fake', version: '1.0' } }) },
    };
    const em = new ExtensionManager({ appController: {}, session: fakeSession, directory: tmpDir, dialog: {}, BrowserWindow: {} });
    await em.initialize();
    assert.equal(registerCalls, 0, 'zero enabled extensions must not inject extension-preload.js into webpages');
    await em.load({ key: '00000000-0000-0000-0000-000000000000', enabled: true, manifest: {} });
    assert.equal(registerCalls, 1, 'loading an extension lazily registers extension-preload.js once');
    await em.load({ key: '00000000-0000-0000-0000-000000000001', enabled: true, manifest: {} });
    assert.equal(registerCalls, 1, 'preload registration is idempotent');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runLiveSidebarAndGpuChecks() {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>Remote Page</title></head><body style="margin:0;background:#1e293b;color:#fff">ok</body></html>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-sidebar-gpu-'));
  const scriptPath = path.join(tempDir, 'probe.cjs');
  const electronExe = require('electron');

  fs.writeFileSync(scriptPath, `
const assert = require('node:assert/strict');
const path = require('node:path');
const { app, BrowserWindow, WebContentsView, session, ipcMain } = require('electron');
const { AppController } = require(${JSON.stringify(path.join(ROOT, 'src/main/app-controller.js'))});
const { PermissionManager } = require(${JSON.stringify(path.join(ROOT, 'src/main/permission-manager.js'))});
const { SessionManager } = require(${JSON.stringify(path.join(ROOT, 'src/main/session-manager.js'))});
const { Store } = require(${JSON.stringify(path.join(ROOT, 'src/main/store.js'))});
const { registerIpc } = require(${JSON.stringify(path.join(ROOT, 'src/main/ipc.js'))});

app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
if (process.platform === 'win32') app.commandLine.appendSwitch('use-angle', 'd3d11');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-accelerated-video-decode');
app.commandLine.appendSwitch('enable-features', 'ParallelDownloading,BackForwardCache,CanvasOopRasterization,D3D11VideoDecoder');
app.setPath('userData', ${JSON.stringify(path.join(tempDir, 'ud'))});
setTimeout(() => { console.error('SIDEBAR_GPU_TIMEOUT'); app.exit(2); }, 20000).unref();

app.whenReady().then(async () => {
  const store = new Store({ filePath: path.join(app.getPath('userData'), 'data.json') });
  store.load();
  store.updateSetting('appearance', 'verticalCollapsed', true);
  store.updateSetting('appearance', 'atmosphereTheme', 'off');
  store.updateSetting('appearance', 'autoHoliday', false);

  let controller = null;
  const sessionManager = new SessionManager({
    sessionModule: session,
    createPermissionManager: ({ privateMode }) => new PermissionManager({
      privateMode, store, ownerResolver: (wc) => controller?.resolveWebContents(wc) || null,
    }),
  });
  const createBrowserWindow = () => new BrowserWindow({
    x: -32000, y: -32000, width: 1200, height: 800, show: false, skipTaskbar: true,
    webPreferences: {
      preload: ${JSON.stringify(path.join(ROOT, 'src/preload.js'))},
      nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
    },
  });
  const createRemoteView = ({ sessionPartition }) => new WebContentsView({
    webPreferences: {
      preload: ${JSON.stringify(path.join(ROOT, 'src/password-preload.js'))},
      nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, partition: sessionPartition,
    },
  });
  const createOverlayView = () => {
    const view = new WebContentsView({
      webPreferences: {
        preload: ${JSON.stringify(path.join(ROOT, 'src/preload.js'))},
        additionalArguments: ['--gemini-overlay'],
        nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
      },
    });
    view.setBackgroundColor('#00000000');
    return view;
  };

  controller = new AppController({
    app, store, sessionManager, createBrowserWindow, createRemoteView, createOverlayView,
    overlayUrl: ${JSON.stringify(path.join(ROOT, 'src/renderer/overlay.html'))},
    normalizeUrl: (u) => u,
    stealthEnabled: false,
    trayEnabled: false,
  });
  registerIpc({ ipcMain, appController: controller });

  const winCtrl = controller.createWindow({ mode: 'normal', ensureInitialTab: false });
  await new Promise((r) => winCtrl.browserWindow.webContents.once('did-finish-load', r));
  winCtrl.browserWindow.showInactive();
  const t1 = winCtrl.createTab(${JSON.stringify(`${baseUrl}/tab1`)}, true);
  const t2 = winCtrl.createTab(${JSON.stringify(`${baseUrl}/tab2`)}, false);
  await app.getGPUInfo('basic').catch(() => {});
  let gpuStatus = app.getGPUFeatureStatus();
  for (let i = 0; i < 40 && gpuStatus.gpu_compositing !== 'enabled'; i++) {
    await new Promise((r) => setTimeout(r, 50));
    gpuStatus = app.getGPUFeatureStatus();
  }
  assert.equal(gpuStatus.gpu_compositing, 'enabled', 'gpu_compositing must be enabled');
  assert.equal(gpuStatus['2d_canvas'], 'enabled', '2d_canvas must be GPU-accelerated');
  assert.match(String(gpuStatus.rasterization || ''), /^enabled/, 'rasterization must be GPU-accelerated');
  assert.equal(gpuStatus.video_decode, 'enabled', 'hardware video_decode must be enabled');
  assert.equal(gpuStatus.webgl, 'enabled', 'WebGL must be enabled');

  // Trigger left-edge hover over remote webpage
  await winCtrl.browserWindow.webContents.executeJavaScript(\`
    const edge = document.getElementById('vtab-edge-trigger');
    edge.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, clientX: 2, clientY: 220 }));
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 2, clientY: 220 }));
  \`);
  for (let i = 0; i < 40 && !winCtrl.overlayController?.open; i++) await new Promise((r) => setTimeout(r, 30));

  assert.equal(winCtrl.overlayController.open, true, 'hovering collapsed left edge opens floating sidebar in overlay WebContentsView');
  const children = winCtrl.browserWindow.contentView.children;
  assert.equal(children.at(-1), winCtrl.overlayController.view, 'overlay sidebar sits ABOVE remote webpage WebContentsView');
  const ovBounds = winCtrl.overlayController.view.getBounds();
  assert.equal(ovBounds.x, 0, 'left-side overlay sidebar starts at x=0 with zero dead zone');
  assert.ok(ovBounds.width >= 200, 'overlay sidebar covers full expanded width');

  // Verify overlay DOM contains both tabs and mousedown on tab2 activates tab2
  for (let i = 0; i < 30; i++) {
    const count = await winCtrl.overlayController.view.webContents.executeJavaScript('document.querySelectorAll(".h-vtab").length');
    if (count >= 2) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  const clicked = await winCtrl.overlayController.view.webContents.executeJavaScript(\`(() => {
    const row = document.querySelector('.h-vtab[data-tab-id=' + JSON.stringify(\${JSON.stringify(t2)}) + ']');
    if (!row) return false;
    row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    return true;
  })()\`);
  assert.equal(clicked, true, 'tab2 exists in mirrored overlay sidebar');
  for (let i = 0; i < 30 && winCtrl.tabs.activeTabId !== t2; i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(winCtrl.tabs.activeTabId, t2, 'clicking tab2 inside overlay sidebar immediately activates tab2');

  // Leaving overlay sidebar WebContentsView dismisses it cleanly
  await winCtrl.overlayController.view.webContents.executeJavaScript(\`
    document.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
  \`);
  for (let i = 0; i < 40 && winCtrl.overlayController.open; i++) await new Promise((r) => setTimeout(r, 30));
  assert.equal(winCtrl.overlayController.open, false, 'leaving overlay sidebar dismisses it cleanly');

  controller.quitting = true;
  winCtrl.browserWindow.destroy();
  console.log('LIVE_SIDEBAR_GPU_OK');
  app.exit(0);
}).catch((err) => { console.error(err); app.exit(1); });
`);

  let stdout = '';
  let stderr = '';
  const childEnv = { ...process.env, GEMINI_HEADLESS: '1' };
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

  assert.equal(code, 0, `Live sidebar/GPU probe failed (code=${code}): ${stderr || stdout}`);
  assert.match(stdout, /LIVE_SIDEBAR_GPU_OK/);
}

Promise.resolve()
  .then(runUnitChecks)
  .then(runLiveSidebarAndGpuChecks)
  .then(() => {
    console.log('PASS: Floating sidebar overlay hover/click/dismiss, stealth proxy-ready load & throttling, zero-extension preload skip, and GPU acceleration.');
  })
  .catch((err) => { console.error(err); process.exitCode = 1; });
