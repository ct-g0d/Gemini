'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const { AppController } = require('../src/main/app-controller.js');
const { CertificateManager } = require('../src/main/certificate-manager.js');
const { DownloadManager } = require('../src/main/download-manager.js');
const { ExtensionManager } = require('../src/main/extension-manager.js');
const { normalizeNavigation } = require('../src/main/navigation.js');
const { PermissionManager } = require('../src/main/permission-manager.js');
const { Store } = require('../src/main/store.js');
const { TabController, keyboardShortcut } = require('../src/main/tab-controller.js');
const { WindowController } = require('../src/main/window-controller.js');

class MockWebContents extends EventEmitter {
  constructor(url = 'about:blank') {
    super();
    this.id = Math.floor(Math.random() * 1e6);
    this.url = url;
    this.title = 'Example';
    this.destroyed = false;
    this.focused = 0;
    this.invalidated = 0;
    this.jsCalls = [];
    this.navigationHistory = {
      getAllEntries: () => [{ url: this.url, title: this.title }],
      getActiveIndex: () => 0,
      canGoBack: () => false,
      canGoForward: () => false,
    };
  }
  getURL() { return this.url; }
  getTitle() { return this.title; }
  getOSProcessId() { return 4242; }
  isDestroyed() { return this.destroyed; }
  isCrashed() { return false; }
  isCurrentlyAudible() { return false; }
  setBackgroundThrottling() {}
  setAudioMuted() {}
  setZoomFactor() {}
  setWindowOpenHandler() {}
  stop() {}
  stopFindInPage() {}
  invalidate() { this.invalidated += 1; }
  close() {}
  destroy() { this.destroyed = true; this.emit('destroyed'); }
  executeJavaScript(code) { this.jsCalls.push(code); return Promise.resolve(true); }
  loadURL(url) { this.url = url; queueMicrotask(() => { if (!this.destroyed) this.emit('did-finish-load'); }); return Promise.resolve(); }
  send() {}
  focus() { this.focused += 1; }
}

class MockView {
  constructor(url = 'about:blank') {
    this.webContents = new MockWebContents(url);
    this.bounds = null;
    this.visible = false;
    this.bg = null;
  }
  setBounds(b) { this.bounds = b; }
  getBounds() { return this.bounds; }
  setVisible(v) { this.visible = Boolean(v); }
  getVisible() { return this.visible; }
  setBackgroundColor(c) { this.bg = c; }
  setBorderRadius() {}
}

function makeFakeWindow() {
  const wc = new EventEmitter();
  wc.send = () => {};
  wc.isDestroyed = () => false;
  wc.focus = () => { wc.focused = (wc.focused || 0) + 1; };
  wc.invalidate = () => { wc.invalidated = (wc.invalidated || 0) + 1; };
  wc.setZoomFactor = () => {};
  wc.focused = 0;
  wc.invalidated = 0;
  const win = new EventEmitter();
  win.id = Math.floor(Math.random() * 1e6);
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
  win._focused = true;
  win._visible = true;
  win._minimized = false;
  win._opacity = 1;
  win.opacityHistory = [];
  win.getContentSize = () => [1280, 800];
  win.getBounds = () => ({ x: 0, y: 0, width: 1280, height: 800 });
  win.isFocused = () => win._focused;
  win.isVisible = () => win._visible;
  win.isMinimized = () => win._minimized;
  win.isMaximized = () => false;
  win.isFullScreen = () => false;
  win.isDestroyed = () => false;
  win.getOpacity = () => win._opacity;
  win.setOpacity = (v) => { win._opacity = v; win.opacityHistory.push(v); };
  win.setTitle = () => {};
  win.setTitleBarOverlay = () => {};
  win.focus = () => { win._focused = true; win.emit('focus'); };
  win.show = () => { win._visible = true; win.emit('show'); };
  win.hide = () => { win._visible = false; win.emit('hide'); };
  win.minimize = () => { win._minimized = true; };
  win.restore = () => { win._minimized = false; };
  win.loadFile = () => Promise.resolve();
  win.close = () => {
    let prevented = false;
    win.emit('close', { preventDefault: () => { prevented = true; } });
    if (prevented) return;
    win.emit('closed');
  };
  return win;
}

async function runUnitTests() {
  // 1. Stealth Win+L lock/unlock sequence (blur -> lock-screen -> unlock-screen)
  let ownedFocus = false;
  const win = makeFakeWindow();
  const wc = new WindowController({
    id: 'w-lock',
    browserWindow: win,
    viewFactory: () => new MockView(),
    normalizeUrl: (u) => u,
    stealthEnabled: true,
    startInStealthCover: false,
    stealthCoverUrl: 'https://chatgpt.com/',
    isOwnedFocusActive: () => ownedFocus,
  });
  wc.createTab('https://secret.example.com/', true);
  const tab = wc.tabs.getActive();
  assert.equal(win.contentView.children.includes(tab.view), true);

  // Blur masks opacity to 0, hides remote tab without detaching it (preserves open native file/folder pickers), and schedules reveal
  win._focused = false;
  win.emit('blur');
  assert.equal(wc.stealthCover, true);
  assert.equal(tab.view.visible, false);
  assert.equal(win.contentView.children.includes(tab.view), true, 'blur keeps remote tab view attached so open file/folder pickers are not aborted');
  assert.ok(win.opacityHistory.includes(0), 'blur synchronously masks window opacity to 0');

  // Lock-screen arrives AFTER blur already set stealthCover=true -> MUST still set screenLocked, detach view, and force opacity 0
  wc.enterStealthCover('lock-screen');
  assert.equal(wc.screenLocked, true);
  assert.equal(win.contentView.children.includes(tab.view), false, 'lock-screen detaches remote tab view to prevent Win+L unlock flash');
  assert.equal(win.getOpacity(), 0, 'lock-screen forces opacity 0 even when stealthCover was already true');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(win.getOpacity(), 0, 'window stays masked at opacity 0 while screen is locked');

  // Unlock-screen clears screenLocked, invalidates cover & shell, masks at 0.005 during paint, then reveals to 1
  win.opacityHistory.length = 0;
  wc.handleScreenUnlock('unlock-screen');
  assert.equal(wc.screenLocked, false);
  assert.ok(win.opacityHistory.some((v) => v > 0 && v < 0.02), 'unlock keeps window masked at 0.005 while cover repaints');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(win.getOpacity(), 1, 'opacity restores to 1 only after post-unlock paint');
  assert.equal(wc.stealthCover, true, 'unlock stays in ChatGPT stealth cover');
  assert.equal(tab.view.visible, false, 'browsed tab remains hidden after unlock');

  // Ctrl+Alt shortcut stealth hides view WITHOUT detaching it (so showDirectoryPicker / file pickers survive Ctrl+Alt)
  wc.exitStealthCover('shortcut');
  assert.equal(wc.stealthCover, false);
  assert.equal(win.contentView.children.includes(tab.view), true, 'active tab re-attached on exitStealthCover');
  wc.toggleStealthCover('shortcut');
  assert.equal(wc.stealthCover, true);
  assert.equal(tab.view.visible, false, 'shortcut stealth hides tab view');
  assert.equal(win.contentView.children.includes(tab.view), true, 'shortcut stealth keeps tab view attached so native pickers are not cancelled');
  wc.toggleStealthCover('shortcut');
  assert.equal(wc.stealthCover, false);
  assert.equal(tab.view.visible, true, 'exiting shortcut stealth restores tab view visibility');

  // Native renderer modal dialog (WM_ENABLE=0 / isEnabled=false, e.g. showDirectoryPicker) must prevent blur stealth
  win.isEnabled = () => false;
  wc.handleWin32ModalMessage(0x000A, 0, 0);
  win._focused = false;
  win.emit('blur');
  assert.equal(wc.stealthCover, false, 'blur skips stealth while native OS file/folder picker disables owner window');
  win.isEnabled = () => true;
  wc.handleWin32ModalMessage(0x000A, 1, 0);
  wc.ownedFocusGraceUntil = 0;

  // Cross-thread race: blur fires a few ms before WM_ENABLE(0) arrives -> WM_ENABLE(0) reverts false-positive blur stealth
  win._focused = false;
  win.emit('blur');
  assert.equal(wc.stealthCover, true, 'blur enters stealth before WM_ENABLE arrives');
  wc.handleWin32ModalMessage(0x000A, 0, 0);
  assert.equal(wc.stealthCover, false, 'WM_ENABLE(0) within 250ms reverts false-positive blur stealth');
  wc.handleWin32ModalMessage(0x000A, 1, 0);
  wc.ownedFocusGraceUntil = 0;

  // In-process WM_ACTIVATE deactivation (e.g. renderer picker before WM_ENABLE) skips blur stealth, external app (lParam=0) enters stealth
  wc.handleWin32ModalMessage(0x0006, 0, Buffer.from([1, 0, 0, 0, 0, 0, 0, 0]));
  assert.ok(wc._winInProcessDeactivateUntil > Date.now(), 'in-process WM_ACTIVATE sets short grace window');
  wc.handleWin32ModalMessage(0x0006, 0, Buffer.alloc(8));
  assert.equal(wc._winInProcessDeactivateUntil, 0, 'external app WM_ACTIVATE clears in-process grace');
  win._focused = true;
  win.emit('focus');

  // Owned focus (e.g. DevTools open) must NOT block lock-screen stealth
  ownedFocus = true;
  win._focused = false;
  win.emit('blur');
  assert.equal(wc.stealthCover, false, 'blur still skips stealth while owned DevTools/popup is focused');
  wc.enterStealthCover('lock-screen');
  assert.equal(wc.stealthCover, true, 'lock-screen overrides owned focus guard');
  assert.equal(wc.screenLocked, true);
  assert.equal(win.contentView.children.includes(tab.view), false, 'lock-screen detaches tab even after owned focus');
  assert.equal(win.getOpacity(), 0);

  // Focus event while screenLocked recovers opacity so window can never be stuck invisible
  win.focus();
  assert.equal(wc.screenLocked, false, 'focus recovers from screenLocked if unlock-screen was missed');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(win.getOpacity(), 1);
  wc.finalizeClose();

  // 2. Private & secondary windows actually close instead of hiding to tray
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-parity-unit-'));
  try {
    const store = new Store({ filePath: path.join(tmpDir, 'data.json') });
    store.load();
    let privateReleased = 0;
    const fakeSession = {
      normalPartition: 'persist:main',
      privatePartition: 'private-main',
      getNormalSession: () => ({}),
      acquirePrivateSession: () => ({}),
      releasePrivateSession: () => { privateReleased += 1; return Promise.resolve(); },
    };
    const appCtrl = new AppController({
      app: { quit() {} },
      store,
      sessionManager: fakeSession,
      createBrowserWindow: () => makeFakeWindow(),
      createRemoteView: () => new MockView(),
      normalizeUrl: (u) => u,
      stealthEnabled: true,
      trayEnabled: true,
    });
    const norm1 = appCtrl.createWindow({ mode: 'normal', ensureInitialTab: false });
    const norm2 = appCtrl.createWindow({ mode: 'normal', ensureInitialTab: false });
    const priv1 = appCtrl.createWindow({ mode: 'private', ensureInitialTab: false });

    priv1.close();
    assert.equal(priv1.closed, true, 'closing private window actually destroys it');
    assert.equal(privateReleased, 1, 'closing last private window releases private session');

    norm2.close();
    assert.equal(norm2.closed, true, 'closing secondary normal window destroys it');

    norm1.close();
    assert.equal(norm1.closed, false, 'closing last normal window hides to tray');
    assert.equal(norm1.hiddenToTray, true);

    // focusAddress moves native focus to shell
    const focusBefore = norm1.browserWindow.webContents.focused;
    norm1.focusAddress();
    assert.ok(norm1.browserWindow.webContents.focused > focusBefore, 'focusAddress focuses shell webContents');

    // 3. DownloadManager signature compatibility, isolation & persistence
    const dm = new DownloadManager({ store, downloadDirectory: tmpDir });
    const makeFakeDownloadItem = (filename, url) => {
      const it = new EventEmitter();
      it.cancelled = 0;
      it.paused = false;
      it.savePath = '';
      it.getURL = () => url;
      it.getFilename = () => filename;
      it.getTotalBytes = () => 100;
      it.getReceivedBytes = () => 10;
      it.isPaused = () => it.paused;
      it.setSavePath = (p) => { it.savePath = p; };
      it.pause = () => { it.paused = true; };
      it.resume = () => { it.paused = false; };
      it.cancel = () => { it.cancelled += 1; it.emit('done', {}, 'cancelled'); };
      return it;
    };
    const normItem = makeFakeDownloadItem('a.txt', 'https://a.test/a.txt');
    const privItem = makeFakeDownloadItem('b.txt', 'https://b.test/b.txt');
    const normId = dm.handleWillDownload(normItem, { privateMode: false });
    const privId = dm.handleWillDownload(privItem, { privateMode: true });
    normItem.emit('updated', {}, 'progressing');
    privItem.emit('updated', {}, 'progressing');

    assert.deepEqual(dm.list(true).map((r) => r.id), [privId], 'list(true) returns only private downloads');
    assert.deepEqual(dm.list(false).map((r) => r.id), [normId], 'list(false) returns only normal downloads');
    await dm.cancelAndWait(true);
    assert.equal(privItem.cancelled, 1, 'cancelAndWait(true) cancels private download');
    assert.equal(normItem.cancelled, 0, 'cancelAndWait(true) does NOT cancel normal downloads');
    normItem.cancel();

    // Persisted download keeps savePath / targetPath after reload
    const donePath = path.join(tmpDir, 'done.pdf');
    store.addDownload({ id: 'dl-done', filename: 'done.pdf', url: 'https://a.test/done.pdf', savePath: donePath, state: 'completed', receivedBytes: 50, totalBytes: 50 });
    store.flush();
    const storeReloaded = new Store({ filePath: path.join(tmpDir, 'data.json') });
    storeReloaded.load();
    const dmReloaded = new DownloadManager({ store: storeReloaded, downloadDirectory: tmpDir });
    const loadedRec = dmReloaded.recordFor('dl-done', 'normal');
    assert.equal(loadedRec?.savePath, donePath, 'savePath persisted across restart');
    assert.equal(loadedRec?.targetPath, donePath, 'targetPath hydrated from savePath on restart');

    // 4. Display media & Certificate dismissal + override caching
    let dismissedTypes = [];
    const pm = new PermissionManager({ privateMode: false, store });
    assert.equal(pm.canSet('mediaKeySystem', 'allow-always'), true, 'mediaKeySystem allowed in PermissionManager');
    pm.setDecision('http://localhost:3000', 'notifications', 'block');
    assert.equal(store.listPermissions()['http://localhost:3000']?.notifications, 'block', 'block decision persisted in Store');

    const cm = new CertificateManager();
    appCtrl.setCertificateManager(cm);
    const certWin = {
      id: 'w-cert',
      closed: false,
      overlay: {
        show: () => true,
        dismiss: (t) => { dismissedTypes.push(t); return true; },
      },
      permissionManager: pm,
      tabs: norm1.tabs,
    };
    let certResult = null;
    cm.handleError({
      event: { preventDefault() {} },
      webContents: new MockWebContents('https://selfsigned.local/'),
      url: 'https://selfsigned.local/',
      error: 'ERR_CERT_AUTHORITY_INVALID',
      certificate: { fingerprint: 'sha256/TESTFP', issuerName: 'Test CA' },
      callback: (ok) => { certResult = ok; },
      owner: certWin,
    });
    const certId = [...cm.pending.keys()][0];
    assert.ok(certId);
    appCtrl.handleOverlayAction(certWin, { action: 'cert-allow', payload: { id: certId } });
    assert.equal(certResult, true, 'cert-allow grants certificate');
    assert.equal(dismissedTypes.at(-1), 'sheet', 'cert-allow dismisses sheet overlay');

    let cachedResult = null;
    cm.handleError({
      event: { preventDefault() {} },
      webContents: new MockWebContents('https://selfsigned.local/next'),
      url: 'https://selfsigned.local/next',
      error: 'ERR_CERT_AUTHORITY_INVALID',
      certificate: { fingerprint: 'sha256/TESTFP', issuerName: 'Test CA' },
      callback: (ok) => { cachedResult = ok; },
      owner: certWin,
    });
    assert.equal(cachedResult, true, 'subsequent visit with same origin+fingerprint uses cached session override');

    // 5. Shortcuts & Navigation parity
    assert.equal(keyboardShortcut({ type: 'keyDown', control: true, shift: true, key: 'p' }), null, 'Ctrl+Shift+P passes through to web apps');
    assert.equal(keyboardShortcut({ type: 'keyDown', control: true, shift: true, key: 'f' }), null, 'Ctrl+Shift+F passes through to web apps');
    assert.equal(keyboardShortcut({ type: 'keyDown', control: true, shift: true, key: 's' }), null, 'Ctrl+Shift+S passes through to web apps');
    assert.equal(keyboardShortcut({ type: 'keyDown', control: true, shift: true, key: 'j' }), 'devtools', 'Ctrl+Shift+J opens DevTools');
    assert.equal(keyboardShortcut({ type: 'keyDown', key: 'F3' }), 'find-next', 'F3 finds next');
    assert.equal(keyboardShortcut({ type: 'keyDown', shift: true, key: 'F3' }), 'find-prev', 'Shift+F3 finds previous');
    assert.equal(keyboardShortcut({ type: 'keyDown', control: true, key: 'PageDown' }), 'next-tab', 'Ctrl+PageDown steps next tab');
    assert.equal(keyboardShortcut({ type: 'keyDown', control: true, key: 'PageUp' }), 'previous-tab', 'Ctrl+PageUp steps prev tab');
    assert.equal(keyboardShortcut({ type: 'keyDown', control: true, key: 'u' }), 'view-source', 'Ctrl+U opens view-source');
    assert.equal(keyboardShortcut({ type: 'keyDown', key: 'F6' }), 'focus-address', 'F6 focuses address bar');
    assert.equal(keyboardShortcut({ type: 'keyDown', alt: true, key: 'Home' }), 'home', 'Alt+Home navigates home');
    assert.equal(keyboardShortcut({ type: 'keyDown', key: 'F11', isAutoRepeat: true }), null, 'auto-repeat toggle shortcuts ignored');

    const fileNorm = normalizeNavigation('file:///C:/Temp/doc.html?foo=1#sec-2');
    assert.ok(String(fileNorm).includes('?foo=1#sec-2'), `file:// query+hash preserved: ${fileNorm}`);
    const vsNorm = normalizeNavigation('view-source:https://example.com/a');
    assert.equal(vsNorm, 'view-source:https://example.com/a', 'view-source URL preserved');

    // 6. ExtensionManager.list() exposes id + key + desc
    const em = new ExtensionManager({ directory: path.join(tmpDir, 'exts') });
    em.records = [{ key: 'ext-abc', name: 'Test Ext', version: '1.0.0', enabled: true, manifest: { description: 'Desc here' } }];
    const extList = em.list();
    assert.equal(extList[0].id, 'ext-abc');
    assert.equal(extList[0].key, 'ext-abc');
    assert.equal(extList[0].desc, 'Desc here');

    // 7. Store clearHistory range filtering
    const now = Date.now();
    store.data.history = [
      { id: 'h-recent', url: 'https://recent.test/', title: 'Recent', visitedAt: new Date(now - 5 * 60_000).toISOString(), visitCount: 1 },
      { id: 'h-old', url: 'https://old.test/', title: 'Old', visitedAt: new Date(now - 10 * 86_400_000).toISOString(), visitCount: 1 },
    ];
    store.clearHistory('last-hour');
    assert.deepEqual(store.data.history.map((h) => h.id), ['h-old'], 'clearHistory(last-hour) keeps older history');

    appCtrl.beginQuit();
    appCtrl.closeAll();
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
  console.log('UNIT_TESTS_PASS');
}

function killChildProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill();
    }
  } catch {}
}

async function runLiveElectronCheck() {
  const server = http.createServer((req, res) => {
    if (req.url === '/gpt') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>ChatGPT</title></head><body style="background:#212121;color:#fff"><h1>ChatGPT</h1></body></html>');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>Find Page</title></head><body><p>needle alpha needle beta needle gamma</p></body></html>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-parity-live-'));
  const scriptPath = path.join(tempDir, 'probe.cjs');
  const repoRoot = path.resolve(__dirname, '..');

  fs.writeFileSync(scriptPath, `
const assert = require('node:assert/strict');
const path = require('node:path');
const { app, BrowserWindow, WebContentsView, session, ipcMain } = require('electron');
const { AppController } = require(${JSON.stringify(path.join(repoRoot, 'src/main/app-controller.js'))});
const { CertificateManager } = require(${JSON.stringify(path.join(repoRoot, 'src/main/certificate-manager.js'))});
const { PermissionManager } = require(${JSON.stringify(path.join(repoRoot, 'src/main/permission-manager.js'))});
const { SessionManager } = require(${JSON.stringify(path.join(repoRoot, 'src/main/session-manager.js'))});
const { Store } = require(${JSON.stringify(path.join(repoRoot, 'src/main/store.js'))});
const { registerIpc } = require(${JSON.stringify(path.join(repoRoot, 'src/main/ipc.js'))});
const { titleBarOverlayOptions } = require(${JSON.stringify(path.join(repoRoot, 'src/main/window-controller.js'))});

app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.setPath('userData', ${JSON.stringify(path.join(tempDir, 'ud'))});
setTimeout(() => { console.error('LIVE_TIMEOUT'); app.exit(2); }, 25000).unref();

const waitLoaded = (wc) => new Promise((resolve) => {
  if (!wc || wc.isDestroyed()) return resolve();
  if (!wc.isLoadingMainFrame() && wc.getURL() && wc.getURL() !== 'about:blank') return resolve();
  const done = () => { wc.removeListener('did-finish-load', done); wc.removeListener('did-fail-load', done); resolve(); };
  wc.on('did-finish-load', done);
  wc.on('did-fail-load', done);
});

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
  const createOverlayView = () => {
    const view = new WebContentsView({
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, preload: ${JSON.stringify(path.join(repoRoot, 'src/preload.js'))}, additionalArguments: ['--gemini-overlay'] },
    });
    view.setBackgroundColor('#00000000');
    return view;
  };
  controller = new AppController({
    app, store, sessionManager, createBrowserWindow, createRemoteView, createOverlayView,
    overlayUrl: ${JSON.stringify(path.join(repoRoot, 'src/renderer/overlay.html'))},
    normalizeUrl: (u) => u,
    stealthEnabled: true,
    stealthCoverUrl: ${JSON.stringify(`${baseUrl}/gpt`)},
    trayEnabled: false,
  });
  controller.setCertificateManager(new CertificateManager());
  registerIpc({ ipcMain, appController: controller });

  const winCtrl = controller.createWindow({ mode: 'normal', ensureInitialTab: false });
  await waitLoaded(winCtrl.browserWindow.webContents);
  winCtrl.browserWindow.showInactive();
  await waitLoaded(winCtrl.stealthCoverView.webContents);

  // Confirm is-booting cleared cleanly on startup
  const booted = await winCtrl.browserWindow.webContents.executeJavaScript('document.documentElement.classList.contains("is-booting")');
  assert.equal(booted, false, 'is-booting class removed after initial stealth sync');

  // Unlock stealth and load a page with 3 "needle" matches
  winCtrl.exitStealthCover('shortcut');
  winCtrl.createTab(${JSON.stringify(`${baseUrl}/find`)}, true);
  const activeTab = winCtrl.tabs.getActive();
  await waitLoaded(activeTab.view.webContents);
  await new Promise((r) => setTimeout(r, 250));

  // Verify Find in Page updates live match count (1/3 instead of stuck 0/0)
  await winCtrl.browserWindow.webContents.executeJavaScript(\`(() => {
    document.getElementById('find-bar').hidden = false;
    const inp = document.getElementById('find-input');
    inp.value = 'needle';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  })()\`);
  let findText = '';
  for (let i = 0; i < 20; i++) {
    findText = await winCtrl.browserWindow.webContents.executeJavaScript('document.getElementById("find-count").textContent');
    if (findText.includes('/3')) break;
    await new Promise((r) => setTimeout(r, 80));
  }
  assert.match(findText, /\\d+\\/3/, 'remote Find in Page displays real match count (expected */3, got ' + findText + ', state=' + JSON.stringify(winCtrl.tabs.findState) + ', tabUrl=' + activeTab.view.webContents.getURL() + ', bounds=' + JSON.stringify(activeTab.view.getBounds()) + ', findHidden=' + await winCtrl.browserWindow.webContents.executeJavaScript('document.getElementById("find-bar").hidden') + ')');

  // Simulate Win+L lock/unlock while browsing with Find open
  winCtrl.enterStealthCover('blur');
  controller.enterStealthCoverAll('lock-screen');
  assert.equal(winCtrl.screenLocked, true, 'screenLocked set on lock-screen');
  assert.equal(winCtrl.browserWindow.getOpacity(), 0, 'window masked to opacity 0 during lock');
  assert.equal(winCtrl.browserWindow.contentView.children.includes(activeTab.view), false, 'remote tab detached during lock');
  assert.equal(activeTab.view.getVisible(), false, 'remote tab hidden during lock');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(winCtrl.browserWindow.getOpacity(), 0, 'opacity remains 0 while still locked');

  // Now unlock screen -> paints ChatGPT cover -> restores opacity to 1
  controller.handleScreenUnlockAll('unlock-screen');
  assert.equal(winCtrl.screenLocked, false, 'screenLocked cleared on unlock-screen');
  for (let i = 0; i < 30; i++) {
    if (winCtrl.browserWindow.getOpacity() === 1) break;
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.equal(winCtrl.browserWindow.getOpacity(), 1, 'opacity restores cleanly to 1 after unlock paint');
  assert.equal(winCtrl.stealthCover, true, 'remains in stealth cover after unlock');
  assert.equal(winCtrl.stealthCoverView.getVisible(), true, 'ChatGPT cover visible after unlock');
  assert.equal(activeTab.view.getVisible(), false, 'browsed tab remains hidden after unlock');
  const findHiddenAfterStealth = await winCtrl.browserWindow.webContents.executeJavaScript('document.getElementById("find-bar").hidden');
  assert.equal(findHiddenAfterStealth, true, '#find-bar closed when entering stealth');

  // Unlock back to browser and verify live Display Capture sheet & Certificate sheet dismiss cleanly
  winCtrl.exitStealthCover('shortcut');
  await new Promise((r) => setTimeout(r, 150));

  const chosenPromise = winCtrl.permissionManager.chooseDisplaySource({
    owner: winCtrl,
    webContents: activeTab.view.webContents,
    origin: ${JSON.stringify(baseUrl)},
    sources: [
      { id: 'screen:0:0', name: 'Entire Screen', display_id: '0', thumbnail: { toDataURL: () => 'data:image/png;base64,iVBORw0KGgo=' } },
      { id: 'window:1:0', name: 'Editor', thumbnail: { toDataURL: () => 'data:image/png;base64,iVBORw0KGgo=' } },
    ],
  });
  await new Promise((r) => setTimeout(r, 250));
  const sheetClick = await winCtrl.overlay.view.webContents.executeJavaScript(\`(() => {
    const btns = [...document.querySelectorAll('[data-sheet-idx]')];
    const hasImg = document.querySelectorAll('#overlay-root img').length;
    if (btns[0]) btns[0].click();
    return { count: btns.length, hasImg };
  })()\`);
  assert.equal(sheetClick.count, 3, 'display picker renders 2 sources + Cancel');
  assert.equal(sheetClick.hasImg, 2, 'display picker renders thumbnails');
  const chosen = await chosenPromise;
  assert.equal(chosen?.id, 'screen:0:0', 'clicking display source resolves chooseDisplaySource');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(winCtrl.overlay.open, false, 'display capture sheet dismissed after selection');

  // Certificate sheet dismisses after clicking Return to safety
  let certOutcome = null;
  controller.certificateManager.handleError({
    event: { preventDefault() {} },
    webContents: activeTab.view.webContents,
    url: 'https://badcert.example/',
    error: 'ERR_CERT_DATE_INVALID',
    certificate: { fingerprint: 'sha256/BAD', issuerName: 'Bad CA' },
    callback: (ok) => { certOutcome = ok; },
    owner: winCtrl,
  });
  await new Promise((r) => setTimeout(r, 250));
  await winCtrl.overlay.view.webContents.executeJavaScript(\`(() => {
    const btn = document.querySelector('[data-sheet-idx="0"]');
    if (btn) btn.click();
  })()\`);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(certOutcome, false, 'cert-deny settles callback with false');
  assert.equal(winCtrl.overlay.open, false, 'cert sheet dismissed after user choice');

  // File System Access restricted folder sheet renders 3 buttons and settles 'allow' on click
  winCtrl.permissionManager.headless = false;
  let fsaOutcome = null;
  sessionManager.getNormalSession().emit('file-system-access-restricted', {}, {
    origin: ${JSON.stringify(baseUrl)},
    path: 'C:\\\\Users\\\\test\\\\Downloads',
    isDirectory: true,
    webContents: activeTab.view.webContents,
  }, (action) => { fsaOutcome = action; });
  await new Promise((r) => setTimeout(r, 250));
  const fsaClick = await winCtrl.overlay.view.webContents.executeJavaScript(\`(() => {
    const btns = [...document.querySelectorAll('[data-sheet-idx]')].map((b) => b.textContent.trim());
    const allowBtn = document.querySelector('[data-sheet-idx="0"]');
    if (allowBtn) allowBtn.click();
    return btns;
  })()\`);
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual(fsaClick, ['Allow', 'Choose another folder', 'Cancel'], 'restricted folder sheet renders Allow / Choose another folder / Cancel');
  assert.equal(fsaOutcome, 'allow', 'clicking Allow settles file-system-access-restricted with allow');
  assert.equal(winCtrl.overlay.open, false, 'restricted folder sheet dismissed after user choice');

  controller.quitting = true;
  console.log('LIVE_PARITY_AND_STEALTH_OK');
  app.quit();
}).catch((err) => { console.error(err); process.exit(1); });
`);

  let stdout = '';
  let stderr = '';
  const childEnv = { ...process.env, GEMINI_HEADLESS: '1', GEMINI_STEALTH_TEST: '1' };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [scriptPath], { env: childEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { stdout += d.toString(); });
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => { killChildProcess(child); resolve(124); }, 30000);
    child.once('exit', (exitCode) => { clearTimeout(timer); resolve(exitCode); });
  });
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  try { fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}

  assert.equal(code, 0, `Live parity/stealth probe failed (code=${code}): ${stderr || stdout}`);
  assert.match(stdout, /LIVE_PARITY_AND_STEALTH_OK/);
  console.log('LIVE_PARITY_AND_STEALTH_OK');
}

(async () => {
  await runUnitTests();
  await runLiveElectronCheck();
  console.log('PASS: Win+L stealth lock/unlock masking, remote Find count, display capture picker, cert dismissal, shortcuts, downloads, and permissions.');
})();
