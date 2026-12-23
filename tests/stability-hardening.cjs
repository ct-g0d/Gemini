'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { AppController } = require('../src/main/app-controller.js');
const { AtmosphereOverlay } = require('../src/main/atmosphere-overlay.js');
const { OverlayController } = require('../src/main/overlay-controller.js');
const { PermissionManager } = require('../src/main/permission-manager.js');
const { PopupManager } = require('../src/main/popup-manager.js');
const { Store } = require('../src/main/store.js');
const { TabController } = require('../src/main/tab-controller.js');
const { WindowController } = require('../src/main/window-controller.js');

class RealisticWebContents extends EventEmitter {
  constructor(url = 'https://example.test/') {
    super();
    this.id = Math.floor(Math.random() * 100000) + 10;
    this.url = url;
    this.title = 'Example';
    this.destroyed = false;
    this.loadCalls = [];
    this._entries = [
      { url: 'https://example.test/step1', title: 'Step 1' },
      { url, title: 'Step 2' },
    ];
    this._index = 1;
    this.navigationHistory = {
      getAllEntries: () => {
        if (this.destroyed) throw new Error('Object has been destroyed');
        return this._entries;
      },
      getActiveIndex: () => {
        if (this.destroyed) throw new Error('Object has been destroyed');
        return this._index;
      },
      restore: async (snap) => { this.restored = snap; },
    };
  }
  isDestroyed() { return this.destroyed; }
  isCurrentlyAudible() { return false; }
  setBackgroundThrottling() {}
  setAudioMuted() {}
  setZoomFactor() {}
  setWindowOpenHandler() {}
  getURL() { return this.url; }
  getTitle() { return this.title; }
  stop() {}
  invalidate() {}
  focus() {}
  loadURL(url, opts) {
    this.url = url;
    this.loadCalls.push({ url, opts });
    return Promise.resolve();
  }
  close() {
    this.destroyed = true;
    this.emit('destroyed');
  }
  destroy() {
    this.destroyed = true;
    this.emit('destroyed');
  }
}

class MockView {
  constructor(url) {
    this.webContents = new RealisticWebContents(url);
    this.visible = false;
  }
  setVisible(v) { this.visible = Boolean(v); }
  setBounds() {}
  setBorderRadius() {}
}

function makeContainer() {
  return {
    children: [],
    addChildView(v, i) {
      this.children = this.children.filter((c) => c !== v);
      if (Number.isInteger(i) && i >= 0 && i <= this.children.length) this.children.splice(i, 0, v);
      else this.children.push(v);
    },
    removeChildView(v) { this.children = this.children.filter((c) => c !== v); },
  };
}

function makeBrowserWindow() {
  const wc = new EventEmitter();
  wc.id = 1;
  wc.isDestroyed = () => false;
  wc.send = () => {};
  wc.focus = () => {};
  wc.invalidate = () => {};
  wc.setZoomFactor = () => {};
  const win = new EventEmitter();
  win.id = 1;
  win.webContents = wc;
  win.contentView = makeContainer();
  win._focused = true;
  win.isFocused = () => win._focused;
  win.isDestroyed = () => false;
  win.isMaximized = () => false;
  win.isFullScreen = () => false;
  win.isMinimized = () => false;
  win.getContentSize = () => [1280, 800];
  win.getContentBounds = () => ({ x: 0, y: 0, width: 1280, height: 800 });
  win.setTitle = () => {};
  win.setTitleBarOverlay = () => {};
  win.close = () => { win.emit('close'); win.emit('closed'); };
  return win;
}

(async () => {
  // 1. sleepTab snapshots navigation history BEFORE wc.close() destroys WebContents
  const externalOpened = [];
  const tc = new TabController({
    ownerId: 'stab-1',
    container: makeContainer(),
    createView: () => new MockView('https://example.test/step2'),
    onExternalProtocol: (u) => externalOpened.push(u),
  });
  const tActive = tc.createTab('https://example.test/active', true);
  const tSleep = tc.createTab('https://example.test/step2', false, { httpReferrer: 'https://ref.example/from' });
  const sleepTab = tc.getTab(tSleep);
  assert.deepEqual(
    sleepTab.view.webContents.loadCalls[0],
    { url: 'https://example.test/step2', opts: { httpReferrer: 'https://ref.example/from' } },
    'createTab forwards httpReferrer into webContents.loadURL',
  );

  // Safe external protocols (mailto:, tel:) delegate cleanly ONLY on active non-suppressed tab; background/stealth/javascript stay blocked
  let prevented = false;
  sleepTab.view.webContents.emit('will-navigate', { preventDefault: () => { prevented = true; } }, 'mailto:bg@example.com');
  assert.equal(prevented, true);
  assert.deepEqual(externalOpened, [], 'background tab cannot launch mailto: external apps');
  const activeTab = tc.getTab(tActive);
  tc.setViewsSuppressed(true);
  activeTab.view.webContents.emit('will-navigate', { preventDefault() {} }, 'mailto:stealth@example.com');
  assert.deepEqual(externalOpened, [], 'suppressed stealth tab cannot launch external apps');
  tc.setViewsSuppressed(false);
  activeTab.view.webContents.emit('will-navigate', { preventDefault: () => { prevented = true; } }, 'mailto:help@example.com');
  assert.deepEqual(externalOpened, ['mailto:help@example.com'], 'active visible tab mailto: delegates to onExternalProtocol');
  activeTab.view.webContents.emit('will-navigate', { preventDefault() {} }, 'javascript:alert(1)');
  assert.deepEqual(externalOpened, ['mailto:help@example.com'], 'javascript: never delegates externally');

  // pendingNavUrl tracks top-level navigation before commit (for HTTP auth origin matching)
  activeTab.view.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }, 'https://auth-first.example/protected');
  assert.equal(activeTab.pendingNavUrl, 'https://auth-first.example/protected');
  activeTab.view.webContents.emit('did-navigate', {}, 'https://auth-first.example/protected');
  assert.equal(activeTab.pendingNavUrl, '');

  // clean-exit on render-process-gone must not mark tab as crashed
  activeTab.view.webContents.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 });
  assert.equal(activeTab.crashed, false, 'clean-exit renderer teardown must not trigger crash UI');

  // Sleep captures multi-entry navigationHistory BEFORE close() destroys WebContents
  sleepTab.loading = false;
  sleepTab.lastActiveAt = new Date(Date.now() - 200_000).toISOString();
  assert.equal(await tc.sleepTab(tSleep), true);
  assert.equal(sleepTab.sleepSnapshot.entries.length, 2, 'full back/forward history preserved before wc.close()');
  assert.equal(sleepTab.sleepSnapshot.index, 1, 'active history index preserved before wc.close()');
  tc.destroyAll();

  // 2. WindowController: safer sleep defaults + stealth blur ignores native dialogs and owned popups
  const bw = makeBrowserWindow();
  let ownedFocused = false;
  const wcCtrl = new WindowController({
    id: 'w-stealth',
    browserWindow: bw,
    viewFactory: () => new MockView('https://example.test/'),
    normalizeUrl: (u) => u,
    stealthEnabled: true,
    startInStealthCover: false,
    isOwnedFocusActive: () => ownedFocused,
  });
  wcCtrl.applySettings({ performance: { memorySaver: true, memorySaverMode: 'balanced' } });
  assert.equal(wcCtrl.tabs.sleepIdleMs, 900_000, 'balanced memory saver waits 15 minutes instead of 3 minutes');
  wcCtrl.createTab('https://example.test/', true);

  // Native file dialog open -> blur must NOT trigger stealth cover
  wcCtrl.beginNativeDialog();
  bw._focused = false;
  bw.emit('blur');
  assert.equal(wcCtrl.stealthCover, false, 'blur during native file dialog does not activate stealth cover');
  wcCtrl.endNativeDialog();

  // Owned OAuth/DevTools popup focused -> blur must NOT trigger stealth cover
  ownedFocused = true;
  bw.emit('blur');
  assert.equal(wcCtrl.stealthCover, false, 'blur to owned popup/DevTools does not activate stealth cover');

  // Blur to external app -> stealth cover still activates as expected
  ownedFocused = false;
  bw.emit('blur');
  assert.equal(wcCtrl.stealthCover, true, 'blur to external app still activates stealth cover');
  wcCtrl.finalizeClose();

  // 3. OverlayController: modal surfaces cannot be clobbered by passive overlays, and crash dismisses cleanly
  let dismissedState = null;
  const ovView = {
    setVisible() {},
    setBounds() {},
    webContents: Object.assign(new EventEmitter(), {
      id: 99,
      send() {},
      loadFile: () => Promise.resolve(),
      setBackgroundThrottling() {},
      focus() {},
      close() {},
    }),
  };
  const oc = new OverlayController({
    ownerId: 'ov-1',
    container: makeContainer(),
    createView: () => ovView,
    overlayUrl: 'overlay.html',
    getViewport: () => ({ width: 1280, height: 800 }),
    onDismiss: (st) => { dismissedState = st; },
  });
  const permShown = oc.show({ surfaceType: 'permission', payload: { id: 'p-1', options: [{ label: 'Allow Once', payload: { id: 'p-1', decision: 'allow-once' } }] } });
  assert.ok(permShown, 'permission modal opens');
  const hoverAttempt = oc.show({ surfaceType: 'html-mirror', payload: { html: '<div class="h-tab-hover-card"></div>' } });
  assert.equal(hoverAttempt, null, 'passive html-mirror cannot clobber open permission prompt');
  assert.equal(oc.dismiss('html-mirror'), false, 'dismissing html-mirror does not dismiss open permission modal');
  assert.equal(oc.state.surfaceType, 'permission');

  // Displacing a modal with a new modal calls onDismiss for the displaced modal so callbacks never hang
  oc.show({ surfaceType: 'auth', payload: { id: 'a-1', title: 'Sign in' } });
  assert.equal(dismissedState?.payload?.id, 'p-1', 'displaced modal receives onDismiss');
  assert.equal(oc.state.surfaceType, 'auth');
  dismissedState = null;

  // Overlay crash dismisses open modal so callers (permission/cert/auth) settle instead of hanging
  ovView.webContents.emit('render-process-gone');
  assert.equal(oc.open, false, 'overlay render-process-gone dismisses stranded open state');
  assert.equal(dismissedState?.payload?.id, 'a-1', 'onDismiss fired on overlay crash');
  oc.destroy();

  // 4. PermissionManager includes payload.id + overlay.js sends allow-once/allow-always/block (never 'allow')
  let capturedOverlayCall = null;
  const fakeOwner = {
    id: 'w-perm',
    closed: false,
    overlay: { show: (arg) => { capturedOverlayCall = arg; return { nonce: 'n1' }; } },
    tabs: { ownsWebContents: () => true, isActiveWebContents: () => true, activeTabId: 't1', getTabByWebContents: () => ({ url: 'https://meet.example' }) },
  };
  const pm = new PermissionManager({ ownerResolver: () => fakeOwner });
  const permReqPromise = pm.request({
    webContents: new RealisticWebContents('https://meet.example'),
    permission: 'media',
    requestingOrigin: 'https://meet.example',
    embeddingOrigin: 'https://meet.example',
    details: { mediaTypes: ['audio'], isMainFrame: true },
  });
  await new Promise((r) => setImmediate(r));
  assert.ok(capturedOverlayCall?.payload?.id, 'PermissionManager defaultPrompt includes payload.id');
  assert.equal(pm.respond(capturedOverlayCall.payload.id, 'allow-once', 'w-perm'), true, 'allow-once decision is accepted');
  assert.equal(await permReqPromise, true, 'permission request resolves true on allow-once');
  const overlaySrc = fs.readFileSync(path.join(__dirname, '../src/renderer/overlay.js'), 'utf8');
  assert.doesNotMatch(overlaySrc, /data-perm="allow"/, 'overlay.js no longer sends invalid "allow" permission value');
  assert.match(overlaySrc, /passwordOffer/, 'overlay.js handles passwordOffer prompts');
  assert.match(overlaySrc, /surfaceType === 'auth'/, 'overlay.js handles HTTP/proxy auth prompts');

  // 5. AppController HTTP auth prompt settles on submit and cancels on dismiss
  const authSettled = [];
  const authApp = Object.create(AppController.prototype);
  authApp.idFactory = () => 'id1';
  authApp.pendingAuth = new Map();
  let authOverlayReq = null;
  const authOwner = { closed: false, overlay: { show: (r) => { authOverlayReq = r; return true; } } };
  assert.equal(authApp.promptHttpAuth(authOwner, {
    url: 'https://intranet.example/',
    authInfo: { host: 'intranet.example', realm: 'Corp', isProxy: false },
    callback: (u, p) => authSettled.push({ u, p }),
  }), true);
  authApp.settleHttpAuth(authOverlayReq.payload.id, { username: 'alice', password: 'secret' });
  assert.deepEqual(authSettled, [{ u: 'alice', p: 'secret' }], 'HTTP auth submit delivers credentials');
  authApp.promptHttpAuth(authOwner, {
    url: 'https://proxy.example/',
    authInfo: { host: '127.0.0.1', port: 8080, isProxy: true },
    callback: (u, p) => authSettled.push({ u, p }),
  });
  authApp.settleHttpAuth(authOverlayReq.payload.id, null);
  assert.deepEqual(authSettled[1], { u: undefined, p: undefined }, 'HTTP auth cancel calls empty callback()');

  // 6. PopupManager preserves window.opener for OAuth/named popups and tracks focused popups
  const fakePopupWin = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), { id: 500, getURL: () => 'https://accounts.google.com/o/oauth2/v2/auth', getTitle: () => '', setWindowOpenHandler() {} }),
    isDestroyed: () => false,
    isFocused: () => true,
    setTitle() {},
    show() {},
    close() { this.emit('closed'); },
  });
  const popupMgr = new PopupManager({ createWindow: () => fakePopupWin });
  const oauthDecision = popupMgr.handleWindowOpen({
    webContents: { id: 42, getURL: () => 'https://app.example/', once() {} },
    details: { url: 'https://accounts.google.com/o/oauth2/v2/auth', disposition: 'foreground-tab' },
    openTab: () => { throw new Error('OAuth popup should not lose window.opener via disconnected tab'); },
  });
  assert.equal(oauthDecision.action, 'allow', 'OAuth URL preserves native popup with window.opener');
  oauthDecision.createWindow();
  assert.equal(popupMgr.hasFocusedPopupOwnedBy({ tabs: { tabs: new Map([['t1', { view: { webContents: { id: 42 } } }]]) } }), true, 'focused owned popup detected for stealth-blur guard');
  // Lookalike Google domains & normal docs paths must NOT open standalone popup windows
  let normalTabUrl = '';
  const lookalike = popupMgr.handleWindowOpen({
    webContents: { id: 42, getURL: () => 'https://app.example/' },
    details: { url: 'https://accounts.google.evil.com/phish', disposition: 'foreground-tab' },
    openTab: (u) => { normalTabUrl = u; return true; },
  });
  assert.equal(lookalike.action, 'deny');
  assert.equal(normalTabUrl, 'https://accounts.google.evil.com/phish', 'lookalike host stays in regular tab');
  const docsLink = popupMgr.handleWindowOpen({
    webContents: { id: 42, getURL: () => 'https://docs.example/' },
    details: { url: 'https://docs.example/oauth-apps/getting-started', disposition: 'foreground-tab' },
    openTab: (u) => { normalTabUrl = u; return true; },
  });
  assert.equal(docsLink.action, 'deny');
  assert.equal(normalTabUrl, 'https://docs.example/oauth-apps/getting-started', '/oauth-apps docs link stays in regular tab');
  fakePopupWin.close();

  // 7. Store serializes overlapping flushAsync calls and retries transient Windows EPERM rename locks
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-store-retry-'));
  try {
    const filePath = path.join(tmpDir, 'data.json');
    let renameFailsLeft = 2;
    const wrappedFs = {
      ...fs,
      promises: {
        ...fs.promises,
        rename: async (src, dst) => {
          if (renameFailsLeft > 0) {
            renameFailsLeft -= 1;
            const err = new Error('EPERM busy');
            err.code = 'EPERM';
            throw err;
          }
          return fs.promises.rename(src, dst);
        },
      },
    };
    const store = new Store({ filePath, fsModule: wrappedFs });
    store.load();
    store.updateSetting('appearance', 'theme', 'dark');
    const p1 = store.flushAsync();
    store.updateSetting('appearance', 'theme', 'light');
    const p2 = store.flushAsync();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1, true);
    assert.equal(r2, true);
    assert.equal(JSON.parse(fs.readFileSync(filePath, 'utf8')).settings.appearance.theme, 'light', 'serialized async writes preserve final state after EPERM retries');
    const strayTmps = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.tmp'));
    assert.equal(strayTmps.length, 0, 'no stray .tmp files left behind');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 8. AtmosphereOverlay destroys child window when theme turns off
  let atmoDestroyed = 0;
  class FakeAtmoWin extends EventEmitter {
    constructor() {
      super();
      this._destroyed = false;
      this.webContents = Object.assign(new EventEmitter(), { send() {}, setBackgroundThrottling() {} });
    }
    isDestroyed() { return this._destroyed; }
    setIgnoreMouseEvents() {}
    setBounds() {}
    setOpacity() {}
    isVisible() { return false; }
    showInactive() {}
    hide() {}
    loadFile() { return Promise.resolve(); }
    destroy() { this._destroyed = true; atmoDestroyed += 1; this.emit('closed'); }
  }
  const atmoParent = makeBrowserWindow();
  const atmo = new AtmosphereOverlay({ parentWindow: atmoParent, BrowserWindow: FakeAtmoWin, enabled: true });
  atmo.sync({ atmosphere: 'desk' });
  assert.ok(atmo.win, 'active atmosphere theme creates overlay window');
  atmo.sync({ atmosphere: 'off' });
  assert.equal(atmo.win, null, 'atmosphere off destroys idle transparent child window');
  assert.equal(atmoDestroyed, 1);
  atmo.destroy();

  console.log('PASS: unit stability hardening checks.');

  // 9. Live Electron runtime verification:
  //    (a) Real WebContentsView sleep -> wake preserves multi-entry back/forward history
  //    (b) Real overlay.html + overlay.js permission prompt resolves PermissionManager.request() to true on click
  //    (c) Real overlay.html + overlay.js passwordOffer + HTTP auth prompts work end-to-end
  //    (d) Real GPU features stay enabled on Windows D3D11 without --ignore-gpu-blocklist
  const http = require('node:http');
  const { execFileSync, spawn } = require('node:child_process');
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><title>Page ${req.url}</title></head><body><h1>${req.url}</h1></body></html>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const liveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-stab-live-'));
  const scriptPath = path.join(liveDir, 'probe.cjs');
  const repoRoot = path.resolve(__dirname, '..');
  const electronExe = require('electron');

  fs.writeFileSync(scriptPath, `
const assert = require('node:assert/strict');
const path = require('node:path');
const { app, BrowserWindow, WebContentsView, session, ipcMain } = require('electron');
const { AppController } = require(${JSON.stringify(path.join(repoRoot, 'src/main/app-controller.js'))});
const { PermissionManager } = require(${JSON.stringify(path.join(repoRoot, 'src/main/permission-manager.js'))});
const { SessionManager } = require(${JSON.stringify(path.join(repoRoot, 'src/main/session-manager.js'))});
const { Store } = require(${JSON.stringify(path.join(repoRoot, 'src/main/store.js'))});
const { registerIpc } = require(${JSON.stringify(path.join(repoRoot, 'src/main/ipc.js'))});

if (process.platform === 'win32') app.commandLine.appendSwitch('use-angle', 'd3d11');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-accelerated-video-decode');
app.commandLine.appendSwitch('enable-features', 'ParallelDownloading,BackForwardCache,CanvasOopRasterization,D3D11VideoDecoder');
app.setPath('userData', ${JSON.stringify(path.join(liveDir, 'ud'))});
setTimeout(() => { console.error('LIVE_STAB_TIMEOUT'); app.exit(2); }, 22000).unref();

app.whenReady().then(async () => {
  const store = new Store({ filePath: path.join(app.getPath('userData'), 'data.json') });
  store.load();
  let controller = null;
  const sessionManager = new SessionManager({
    sessionModule: session,
    createPermissionManager: ({ privateMode }) => new PermissionManager({
      privateMode, store, ownerResolver: (wc) => controller?.resolveWebContents(wc) || null,
    }),
  });
  const createBrowserWindow = () => new BrowserWindow({
    x: -32000, y: -32000, width: 1100, height: 760, show: false, skipTaskbar: true,
    webPreferences: {
      preload: ${JSON.stringify(path.join(repoRoot, 'src/preload.js'))},
      nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
    },
  });
  const createRemoteView = ({ sessionPartition }) => new WebContentsView({
    webPreferences: {
      preload: ${JSON.stringify(path.join(repoRoot, 'src/password-preload.js'))},
      nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, partition: sessionPartition,
    },
  });
  const createOverlayView = () => {
    const view = new WebContentsView({
      webPreferences: {
        preload: ${JSON.stringify(path.join(repoRoot, 'src/preload.js'))},
        additionalArguments: ['--gemini-overlay'],
        nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
      },
    });
    view.setBackgroundColor('#00000000');
    return view;
  };
  controller = new AppController({
    app, store, sessionManager, createBrowserWindow, createRemoteView, createOverlayView,
    overlayUrl: ${JSON.stringify(path.join(repoRoot, 'src/renderer/overlay.html'))},
    normalizeUrl: (u) => u,
    stealthEnabled: false,
    trayEnabled: false,
  });
  registerIpc({ ipcMain, appController: controller });
  let pwDecision = null;
  ipcMain.handle('passwords:decision', (_e, p) => { pwDecision = p; return true; });

  const winCtrl = controller.createWindow({ mode: 'normal', ensureInitialTab: false });
  await new Promise((r) => winCtrl.browserWindow.webContents.once('did-finish-load', r));
  winCtrl.browserWindow.showInactive();

  const waitLoaded = (wc) => new Promise((r) => {
    if (!wc.isLoadingMainFrame?.() && !wc.isLoading?.() && wc.getURL?.()) return r();
    wc.once('did-finish-load', r);
  });

  // (d) GPU enabled without --ignore-gpu-blocklist
  await app.getGPUInfo('basic').catch(() => {});
  let gpu = app.getGPUFeatureStatus();
  for (let i = 0; i < 30 && gpu.gpu_compositing !== 'enabled'; i++) {
    await new Promise((r) => setTimeout(r, 50));
    gpu = app.getGPUFeatureStatus();
  }
  assert.equal(gpu.gpu_compositing, 'enabled', 'gpu_compositing enabled without --ignore-gpu-blocklist');

  // (a) Real WebContentsView multi-step navigation -> sleep -> wake preserves Back history
  const t1 = winCtrl.createTab(${JSON.stringify(`${baseUrl}/one`)}, true);
  const tab1 = winCtrl.tabs.getTab(t1);
  await waitLoaded(tab1.view.webContents);
  await tab1.view.webContents.loadURL(${JSON.stringify(`${baseUrl}/two`)});
  assert.equal(tab1.view.webContents.navigationHistory.canGoBack(), true, 'tab1 has back history before sleep');
  const t2 = winCtrl.createTab(${JSON.stringify(`${baseUrl}/other`)}, true);
  tab1.loading = false;
  tab1.lastActiveAt = new Date(Date.now() - 2_000_000).toISOString();
  const slept = await winCtrl.tabs.sleepTab(t1);
  assert.equal(slept, true, 'real WebContentsView tab slept cleanly');
  assert.ok(tab1.sleepSnapshot.entries.length >= 2, 'real Electron navigationHistory captured BEFORE wc.close()');
  winCtrl.tabs.activateTab(t1);
  await waitLoaded(tab1.view.webContents);
  assert.equal(tab1.view.webContents.navigationHistory.canGoBack(), true, 'Back history survives real Electron sleep -> wake');

  // (b) Real overlay.html + overlay.js permission prompt resolves PermissionManager.request() to true
  const permPromise = winCtrl.permissionManager.request({
    webContents: tab1.view.webContents,
    permission: 'media',
    requestingOrigin: ${JSON.stringify(baseUrl)},
    embeddingOrigin: ${JSON.stringify(baseUrl)},
    details: { mediaTypes: ['audio'], isMainFrame: true },
  });
  for (let i = 0; i < 40 && !winCtrl.overlay.loaded; i++) await new Promise((r) => setTimeout(r, 40));
  for (let i = 0; i < 40; i++) {
    const hasBtn = await winCtrl.overlay.view.webContents.executeJavaScript('Boolean(document.querySelector("[data-perm-idx]"))');
    if (hasBtn) break;
    await new Promise((r) => setTimeout(r, 30));
  }
  const clickedPerm = await winCtrl.overlay.view.webContents.executeJavaScript(\`(() => {
    const btn = [...document.querySelectorAll('[data-perm-idx]')].find((b) => b.textContent.includes('Allow Once'));
    if (!btn) return false;
    btn.click();
    return true;
  })()\`);
  assert.equal(clickedPerm, true, 'real overlay rendered Allow Once button');
  assert.equal(await permPromise, true, 'clicking Allow Once in real overlay grants permission');

  // (c) Real overlay.html + overlay.js passwordOffer and HTTP auth prompts
  winCtrl.overlay.show({ surfaceType: 'permission', payload: { passwordOffer: { token: 'tok-99', origin: 'https://login.example', username: 'bob' } } });
  for (let i = 0; i < 30; i++) {
    const ok = await winCtrl.overlay.view.webContents.executeJavaScript('Boolean(document.querySelector("[data-pw-save]"))');
    if (ok) break;
    await new Promise((r) => setTimeout(r, 30));
  }
  await winCtrl.overlay.view.webContents.executeJavaScript('document.querySelector("[data-pw-save=true]").click()');
  for (let i = 0; i < 30 && !pwDecision; i++) await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(pwDecision, { token: 'tok-99', save: true }, 'real overlay password prompt calls passwordDecision(token, true)');

  let authCreds = null;
  controller.promptHttpAuth(winCtrl, {
    url: 'https://corp.example/',
    authInfo: { host: 'corp.example', realm: 'SSO', isProxy: false },
    callback: (u, p) => { authCreds = { u, p }; },
  });
  for (let i = 0; i < 30; i++) {
    const ok = await winCtrl.overlay.view.webContents.executeJavaScript('Boolean(document.querySelector("#ov-auth-form"))');
    if (ok) break;
    await new Promise((r) => setTimeout(r, 30));
  }
  await winCtrl.overlay.view.webContents.executeJavaScript(\`(() => {
    document.querySelector('#ov-auth-user').value = 'carol';
    document.querySelector('#ov-auth-pass').value = 'pw123';
    document.querySelector('#ov-auth-form').requestSubmit();
  })()\`);
  for (let i = 0; i < 30 && !authCreds; i++) await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(authCreds, { u: 'carol', p: 'pw123' }, 'real overlay HTTP auth form submits credentials cleanly');

  controller.quitting = true;
  winCtrl.browserWindow.destroy();
  console.log('LIVE_STAB_OK');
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
    const timer = setTimeout(() => {
      try { if (process.platform === 'win32' && child.pid) execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); else child.kill(); } catch {}
      resolve(124);
    }, 28000);
    child.once('exit', (c) => { clearTimeout(timer); resolve(c); });
  });
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  try { fs.rmSync(liveDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}
  assert.equal(code, 0, `Live stability probe failed (code=${code}): ${stderr || stdout}`);
  assert.match(stdout, /LIVE_STAB_OK/);
  console.log('PASS: live Electron stability hardening (GPU without blocklist override, real sleep->wake back history, real permission/password/auth overlay flows).');
})().catch((err) => { console.error(err); process.exitCode = 1; });
