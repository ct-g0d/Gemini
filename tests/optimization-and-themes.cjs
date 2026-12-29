'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const { AppController } = require('../src/main/app-controller.js');
const { OverlayController } = require('../src/main/overlay-controller.js');
const { Store } = require('../src/main/store.js');
const { TabController } = require('../src/main/tab-controller.js');
const { WindowController } = require('../src/main/window-controller.js');

function makeFakeView() {
  const wc = new EventEmitter();
  wc.id = Math.floor(Math.random() * 100000);
  wc.throttlingCalls = [];
  wc.invalidations = 0;
  wc.loadURL = () => Promise.resolve();
  wc.loadFile = () => Promise.resolve();
  wc.setBackgroundThrottling = (v) => wc.throttlingCalls.push(Boolean(v));
  wc.setAudioMuted = () => {};
  wc.setZoomFactor = () => {};
  wc.setWindowOpenHandler = () => {};
  wc.isDestroyed = () => false;
  wc.isCurrentlyAudible = () => false;
  wc.invalidate = () => { wc.invalidations += 1; };
  wc.focus = () => {};
  wc.stop = () => {};
  wc.close = () => {};
  wc.destroy = () => {};
  wc.send = () => {};
  return {
    webContents: wc,
    boundsCalls: [],
    radiusCalls: [],
    visibleCalls: [],
    setBounds(b) { this.boundsCalls.push(b); },
    setBorderRadius(r) { this.radiusCalls.push(r); },
    setVisible(v) { this.visibleCalls.push(Boolean(v)); },
  };
}

function makeFakeWindow() {
  const wc = new EventEmitter();
  wc.id = 1;
  wc.sent = [];
  wc.send = (ch, payload) => wc.sent.push({ ch, payload });
  wc.isDestroyed = () => false;
  wc.focus = () => {};
  wc.invalidate = () => {};
  wc.setZoomFactor = () => {};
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
  win.loadFile = () => Promise.resolve();
  win.setTitle = () => {};
  win.setTitleBarOverlay = () => {};
  win.close = () => { win.emit('close'); win.emit('closed'); };
  return win;
}

function runStaticAndUnitChecks() {
  // 1. Hardware GPU acceleration is enabled for webpage rendering while unsafe flags stay banned
  const mainSrc = read('src/main.js');
  assert.doesNotMatch(mainSrc, /enable-zero-copy/, 'must not re-enable --enable-zero-copy on Windows');
  assert.doesNotMatch(mainSrc, /disable-background-timer-throttling/, 'must not disable background timer throttling globally');
  assert.match(mainSrc, /use-angle['"],\s*['"]d3d11/, 'must use ANGLE D3D11 on Windows');
  assert.match(mainSrc, /enable-gpu-rasterization/, 'must enable GPU rasterization for webpage rendering');
  assert.match(mainSrc, /CanvasOopRasterization/, 'must enable out-of-process GPU 2D canvas rasterization');
  assert.match(mainSrc, /D3D11VideoDecoder/, 'must enable hardware D3D11 video decoding');
  assert.match(mainSrc, /readHardwareAccelerationPref/, 'must honor settings.system.hardwareAcceleration');
  assert.match(mainSrc, /SpareRendererForSitePerProcess/, 'SpareRendererForSitePerProcess must be listed in disable-features');
  assert.match(mainSrc, /overlay\.html/, 'overlayUrl must point to lean overlay.html instead of index.html');

  // 2. Lean overlay.html never loads app.js or webui-pages.js
  const overlayHtml = read('src/renderer/overlay.html');
  assert.match(overlayHtml, /overlay\.js/);
  assert.doesNotMatch(overlayHtml, /app\.js|webui-pages\.js/);

  // 3. Compact portable packaging invariants
  const nsi = read('scripts/portable-cached.nsi');
  assert.match(nsi, /SetCompressor\s+\/SOLID\s+lzma/i, 'portable-cached.nsi must use solid LZMA compression');
  const buildScript = read('scripts/build-dist.mjs');
  assert.match(buildScript, /LICENSES\.chromium\.html/, 'build-dist.mjs must strip LICENSES.chromium.html');
  assert.match(buildScript, /vk_swiftshader\.dll/, 'build-dist.mjs must strip vk_swiftshader.dll');

  // 4. AppController: no eager boot spare/overlay warmup + IPC state deduplication
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-opt-unit-'));
  try {
    const store = new Store({ filePath: path.join(tmpDir, 'data.json') });
    store.load();
    let overlayViewsCreated = 0;
    let remoteViewsCreated = 0;
    const fakeSession = {
      cookies: { flushStore: async () => {} },
      setPermissionCheckHandler() {},
      setPermissionRequestHandler() {},
      setDisplayMediaRequestHandler() {},
      setDevicePermissionHandler() {},
      setUSBProtectedClassesHandler() {},
    };
    const appCtrl = new AppController({
      app: { on() {}, getPath: () => tmpDir },
      store,
      sessionManager: {
        normalPartition: 'persist:main',
        privatePartition: 'private-main',
        getNormalSession: () => fakeSession,
        acquirePrivateSession: () => fakeSession,
        releasePrivateSession: async () => true,
      },
      createBrowserWindow: () => makeFakeWindow(),
      createRemoteView: () => { remoteViewsCreated += 1; return makeFakeView(); },
      createOverlayView: () => { overlayViewsCreated += 1; return makeFakeView(); },
      overlayUrl: 'file:///overlay.html',
      normalizeUrl: (u) => u,
      stealthEnabled: true,
    });
    const win = appCtrl.createWindow({ mode: 'normal', ensureInitialTab: false });
    win.browserWindow.webContents.emit('did-finish-load');
    assert.equal(overlayViewsCreated, 0, 'boot must not eagerly warm up overlay renderer');
    assert.equal(win.tabs.spareView, null, 'boot must not eagerly allocate spareView renderer');
    // Only stealthCoverView should have been created (not a spare view)
    assert.equal(remoteViewsCreated, 1, 'boot allocates only the stealth cover view');

    // Stealth exit throttles hidden stealthCoverView; stealth re-enter unthrottles it
    win.exitStealthCover('shortcut');
    assert.equal(win.stealthCoverView.webContents.throttlingCalls.at(-1), true, 'hidden stealthCoverView must be background-throttled');
    win.enterStealthCover('shortcut');
    assert.equal(win.stealthCoverView.webContents.throttlingCalls.at(-1), false, 'visible stealthCoverView must unthrottle');

    // IPC deduplication: 100 identical immediate emits send 0 extra messages
    const sentBefore = win.browserWindow.webContents.sent.length;
    for (let i = 0; i < 100; i += 1) appCtrl.emitState(win, { immediate: true });
    assert.equal(win.browserWindow.webContents.sent.length, sentBefore, 'identical state pushes must be deduplicated');

    // Tab corner radius caching & idempotent activateTab
    win.exitStealthCover('shortcut');
    const t1 = win.createTab('https://one.example', true);
    const t2 = win.createTab('https://two.example', false);
    const v1 = win.tabs.getTab(t1).view;
    const radiusBefore = v1.radiusCalls.length;
    win.activateTab(t1);
    assert.equal(v1.radiusCalls.length, radiusBefore, 're-activating already-active tab must be a no-op');
    win.activateTab(t2);
    win.activateTab(t1);
    assert.equal(v1.radiusCalls.length, radiusBefore, 'corner radius must be cached across tab switches');

    // Overlay idle timer cleans up overlay cleanly on destroy()
    const oc = new OverlayController({
      ownerId: 'idle-test',
      container: win.browserWindow.contentView,
      createView: () => makeFakeView(),
      overlayUrl: 'file:///overlay.html',
    });
    oc.show({ surfaceType: 'menu', payload: { items: [{ label: 'Test', action: 'reload' }] } });
    assert.ok(oc.view, 'overlay lazily creates view on first show');
    oc.dismiss();
    assert.ok(oc.idleTimer, 'dismiss schedules idle renderer teardown');
    oc.destroy();
    assert.equal(oc.idleTimer, null, 'destroy clears idle teardown timer');

    appCtrl.quitting = true;
    appCtrl.closeAll();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function runLiveThemeAndSnowChecks() {
  const electronExe = path.join(ROOT, 'node_modules/electron/dist/electron.exe');
  const scriptPath = path.join(os.tmpdir(), `gemini-theme-snow-test-${Date.now()}.cjs`);
  fs.writeFileSync(scriptPath, `
    const assert = require('node:assert/strict');
    const path = require('node:path');
    const { app, BrowserWindow } = require('electron');
    setTimeout(() => { console.error('THEME_TEST_TIMEOUT'); app.exit(2); }, 20000).unref();
    app.whenReady().then(async () => {
      const errs = [];
      const win = new BrowserWindow({
        x: -32000, y: -32000, width: 1280, height: 800, show: false, skipTaskbar: true,
        webPreferences: {
          contextIsolation: true, nodeIntegration: false, sandbox: true,
          preload: ${JSON.stringify(path.join(ROOT, 'src/atmosphere-preload.js'))},
        },
      });
      win.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) errs.push(msg); });
      await win.loadFile(${JSON.stringify(path.join(ROOT, 'src/renderer/atmosphere.html'))});
      const res = await win.webContents.executeJavaScript(\`(async () => {
        const sb = document.getElementById('vertical-sidebar');
        sb.style.left = '0px'; sb.style.top = '34px'; sb.style.width = '200px'; sb.style.height = '766px';
        const loc = document.getElementById('location-bar');
        loc.style.left = '300px'; loc.style.top = '3px'; loc.style.width = '680px'; loc.style.height = '28px';
        const t3 = window.__heliumT3Themes;
        if (!t3) throw new Error('__heliumT3Themes missing');
        const themes = ['desk', 'terminal', 'new-year', 'lunar-new-year', 'easter', 'mid-autumn', 'halloween', 'thanksgiving', 'christmas'];
        const summary = {};
        for (const id of themes) {
          t3.setTheme(id);
          t3.sync();
          await new Promise(r => setTimeout(r, 35));
          const amb = document.querySelector('.t3plus-ambient-snow');
          const bot = document.querySelector('.t3plus-floor-snow');
          summary[id] = {
            attr: document.documentElement.getAttribute('data-t3plus-holiday-theme'),
            ambH: amb ? amb.height : null,
            botH: bot ? bot.height : null,
          };
        }
        t3.setTheme('off');
        return summary;
      })()\`);
      assert.equal(errs.length, 0, 'All 9 themes must mount with zero console errors: ' + errs.join('; '));
      assert.ok(res.christmas.ambH >= 150, 'Christmas sky canvas must be >= 150px so reindeer sleigh never clips (got ' + res.christmas.ambH + ')');
      assert.equal(res.christmas.botH, 64, 'Christmas bottom sidebar snow canvas must stay capped at 64px (got ' + res.christmas.botH + ')');
      for (const [id, info] of Object.entries(res)) {
        assert.equal(info.attr, id, 'theme attribute synced for ' + id);
      }
      win.destroy();
      app.exit(0);
    }).catch((e) => { console.error(e); app.exit(1); });
  `, 'utf8');

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    const r = spawnSync(electronExe, [scriptPath], { encoding: 'utf8', windowsHide: true, env, timeout: 25000 });
    assert.equal(r.status, 0, `Live theme/snow test failed (${r.status}):\n${r.stdout}\n${r.stderr}`);
  } finally {
    try { fs.rmSync(scriptPath, { force: true }); } catch {}
  }

  // Verify top snowflake fade stays capped at SNOW_H = 92 (does not fall the full 152px sleigh canvas)
  const bundleSrc = read('src/renderer/t3plus/bundle.js');
  assert.match(bundleSrc, /const\s+SNOW_H\s*=\s*92\b/, 'ambient snowflakes must stay capped at SNOW_H = 92');
  assert.match(bundleSrc, /maxCap:\s*10\.0\b/, 'bottom snowbank must stay capped at 10.0px');
  const nyStart = bundleSrc.indexOf('function createNewYearExperience');
  const nyEnd = bundleSrc.indexOf('function buildLunarLanternsSvg');
  const nySrc = nyStart >= 0 && nyEnd > nyStart ? bundleSrc.slice(nyStart, nyEnd) : bundleSrc;
  assert.doesNotMatch(bundleSrc, /\bsendRockets\b/, 'New Year send-button firework rockets must stay removed');
  assert.match(nySrc, /nextShell\s*=\s*285\s*\+/, 'New Year sky firework cadence stays at ~1 burst per 5 minutes');
  assert.match(nySrc, /const\s+SKY_H\s*=\s*180\b/, 'New Year sky canvas stays compact at 180px height');
  assert.doesNotMatch(nySrc, /skyCtx\.createRadialGradient/, 'New Year fireworks must not allocate per-frame radial gradients');
  assert.match(nySrc, /t3plus-ny-fizz/, 'New Year bottom champagne bubbles remain intact');
}

runStaticAndUnitChecks();
runLiveThemeAndSnowChecks();
console.log('PASS: GPU flags, lean overlay, IPC deduplication, stealth throttling, compact build invariants, all 9 themes, non-clipped reindeer (>=150px), and 10px/92px snow caps.');
