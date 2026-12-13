const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

function killChildProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill();
    }
  } catch {
    try { child.kill(); } catch {}
  }
}

function cleanupDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 120 }); } catch {}
}

const { AppController } = require('../src/main/app-controller.js');
const { CertificateManager } = require('../src/main/certificate-manager.js');
const { registerIpc } = require('../src/main/ipc.js');
const { OverlayController } = require('../src/main/overlay-controller.js');
const { registerPasswordIpc } = require('../src/main/password-manager.js');
const { PermissionManager } = require('../src/main/permission-manager.js');
const { Store } = require('../src/main/store.js');
const { TabController } = require('../src/main/tab-controller.js');

class MockWebContents extends EventEmitter {
  constructor(url = 'https://example.com') {
    super();
    this.url = url;
    this.title = 'Example';
    this.destroyed = false;
    this.invalidations = 0;
    this.throttled = false;
    this.jsCalls = [];
    this.closed = 0;
    this.navigationHistory = {
      getAllEntries: () => [{ url: this.url, title: this.title }],
      getActiveIndex: () => 0,
      canGoBack: () => false,
      canGoForward: () => false,
      goBack: () => false,
      goForward: () => false,
    };
  }
  getURL() { return this.url; }
  getTitle() { return this.title; }
  isDestroyed() { return this.destroyed; }
  isCrashed() { return false; }
  isCurrentlyAudible() { return false; }
  setBackgroundThrottling(v) { this.throttled = Boolean(v); }
  setAudioMuted() {}
  setZoomFactor() {}
  setWindowOpenHandler() {}
  stop() {}
  invalidate() { this.invalidations += 1; }
  close() { this.closed += 1; }
  destroy() { this.destroyed = true; }
  executeJavaScript(code) {
    this.jsCalls.push(code);
    return Promise.resolve('');
  }
  loadURL(url) { this.url = url; return Promise.resolve(); }
  loadFile(file) { this.url = `file://${file}`; return Promise.resolve(); }
  send() {}
  focus() {}
}

class MockView {
  constructor(url) {
    this.webContents = new MockWebContents(url);
    this.boundsCalls = [];
    this.visibleCalls = [];
  }
  setBounds(bounds) { this.boundsCalls.push(bounds); }
  setVisible(v) { this.visibleCalls.push(Boolean(v)); }
}

function makeFakeContainer() {
  return {
    children: [],
    addChildView(v, index) {
      this.children = this.children.filter(c => c !== v);
      if (Number.isInteger(index) && index >= 0 && index <= this.children.length) this.children.splice(index, 0, v);
      else this.children.push(v);
    },
    removeChildView(v) { this.children = this.children.filter(c => c !== v); },
  };
}

let nextFakeWinId = 1;
function makeFakeBrowserWindow() {
  const id = nextFakeWinId++;
  const wc = new EventEmitter();
  wc.id = id;
  wc.send = () => {};
  wc.isDestroyed = () => false;
  const win = new EventEmitter();
  win.id = id;
  win.webContents = wc;
  win.contentView = makeFakeContainer();
  win.getContentSize = () => [1200, 800];
  win.getBounds = () => ({ x: 0, y: 0, width: 1200, height: 800 });
  win.isFocused = () => true;
  win.isDestroyed = () => false;
  win.focus = () => {};
  win.show = () => {};
  win.loadFile = () => Promise.resolve();
  win.close = () => {
    win.emit('close');
    win.emit('closed');
  };
  return win;
}

async function runUnitChecks() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-compat-unit-'));
  try {
    // 1. PermissionManager: storage-access, top-level-storage-access, persistent-storage, subframe fullscreen
    let activeWebContents = null;
    const permStore = new Store({ filePath: path.join(tempRoot, 'perm.json') });
    permStore.load();
    const permManager = new PermissionManager({
      store: permStore,
      ownerResolver: (wc) => (wc === activeWebContents || wc === backgroundWc ? {
        id: 'w1',
        tabs: {
          ownsWebContents: (candidate) => candidate === activeWebContents || candidate === backgroundWc,
          isActiveWebContents: (candidate) => candidate === activeWebContents,
          activeTabId: 't1',
        },
      } : null),
    });
    const activeWc = new MockWebContents('https://site.example');
    const backgroundWc = new MockWebContents('https://other.example');
    activeWebContents = activeWc;
    for (const permission of ['storage-access', 'top-level-storage-access', 'persistent-storage', 'fullscreen']) {
      const details = { isMainFrame: false, requestingOrigin: 'https://sso.thirdparty.example', embeddingOrigin: 'https://site.example' };
      assert.equal(permManager.check({ webContents: activeWc, permission, requestingOrigin: details.requestingOrigin, embeddingOrigin: details.embeddingOrigin, details }), true, `${permission} check allowed for active subframe`);
      assert.equal(await permManager.request({ webContents: activeWc, permission, requestingOrigin: details.requestingOrigin, embeddingOrigin: details.embeddingOrigin, details }), true, `${permission} request allowed for active subframe`);
      assert.equal(permManager.check({ webContents: backgroundWc, permission, requestingOrigin: details.requestingOrigin, embeddingOrigin: details.embeddingOrigin, details }), false, `${permission} denied for inactive tab`);
    }
    const unownedWc = new MockWebContents('https://unowned.example');
    assert.equal(permManager.check({ webContents: activeWc, permission: 'background-sync', requestingOrigin: 'https://site.example', details: {} }), true, 'background-sync allowed on active owned tab');
    assert.equal(permManager.check({ webContents: backgroundWc, permission: 'background-sync', requestingOrigin: 'https://other.example', details: {} }), true, 'background-sync allowed on background owned tab');
    assert.equal(permManager.check({ webContents: unownedWc, permission: 'background-sync', requestingOrigin: 'https://unowned.example', details: {} }), false, 'background-sync denied on unowned webContents');
    permManager.decisions.set('https://once.example|notifications', 'allow-once');
    assert.equal(permManager.check({ webContents: activeWc, permission: 'notifications', requestingOrigin: 'https://once.example', details: {} }), true, 'allow-once check #1 succeeds');
    assert.equal(permManager.check({ webContents: activeWc, permission: 'notifications', requestingOrigin: 'https://once.example', details: {} }), true, 'allow-once must not be consumed by passive check()');
    const revBeforePermConsume = permManager.revision;
    assert.equal(await permManager.request({ webContents: activeWc, permission: 'notifications', requestingOrigin: 'https://once.example', details: {} }), true, 'allow-once request() succeeds once');
    assert.ok(permManager.revision > revBeforePermConsume, 'allow-once consumption bumps PermissionManager revision');
    assert.equal(permManager.check({ webContents: activeWc, permission: 'notifications', requestingOrigin: 'https://once.example', details: {} }), false, 'allow-once is consumed after request()');

    // 2. Store: async scheduleSave + sync flush preemption + revisions
    const storePath = path.join(tempRoot, 'store.json');
    const store = new Store({ filePath: storePath });
    store.load();
    const revBefore = store.settingsRevision;
    store.updateSetting('appearance', 'bookmarkBar', 'always');
    assert.equal(store.settingsRevision, revBefore + 1);
    store.scheduleSave(15);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(JSON.parse(fs.readFileSync(storePath, 'utf8')).settings.appearance.bookmarkBar, 'always', 'async scheduleSave persists cleanly');
    store.updateSetting('appearance', 'bookmarkBar', 'never');
    store.flush();
    assert.equal(JSON.parse(fs.readFileSync(storePath, 'utf8')).settings.appearance.bookmarkBar, 'never', 'sync flush updates file immediately');
    let schedCalls = 0;
    const origSched = store.scheduleSave.bind(store);
    store.scheduleSave = (...args) => { schedCalls += 1; return origSched(...args); };
    const snap = { windows: [{ id: 'w', active: true, tabs: [{ id: 't1', url: 'https://example.org', title: 'Ex' }], activeTabId: 't1' }] };
    store.setSessionRestore(snap);
    store.setSessionRestore(snap);
    assert.equal(schedCalls, 1, 'identical sessionRestore snapshots skip redundant scheduleSave');
    store.scheduleSave = origSched;

    // 3. PasswordManager: transient read failure must not permanently poison subsequent calls
    const encPath = path.join(tempRoot, 'missing-dir-passwords.enc');
    fs.mkdirSync(encPath); // directory causes EISDIR on readFile
    const pwdHandlers = new Map();
    const safeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s, 'utf8'),
      decryptStringAsync: async (b) => ({ result: b.toString('utf8') }),
    };
    const fakeFrame = {};
    const fakeSender = { mainFrame: fakeFrame };
    const fakeOwner = { privateMode: false, shellWebContents: fakeSender };
    registerPasswordIpc({
      ipcMain: { handle: (ch, fn) => pwdHandlers.set(ch, fn) },
      appController: { windows: new Map(), resolveSender: () => fakeOwner },
      safeStorage,
      filePath: encPath,
    });
    const fakeEvent = { senderFrame: fakeFrame, sender: fakeSender };
    await assert.rejects(() => pwdHandlers.get('passwords:list')(fakeEvent));
    fs.rmSync(encPath, { recursive: true, force: true });
    assert.deepEqual(await pwdHandlers.get('passwords:list')(fakeEvent), [], 'passwords:list recovers cleanly after transient read error');

    // 4. AppController + CertificateManager dismiss + stateFor caching + flush + native close persistence
    const appStorePath = path.join(tempRoot, 'app.json');
    const appStore = new Store({ filePath: appStorePath });
    appStore.load();
    const fakeSession = {
      cookies: { flushStore: async () => {} },
      setPermissionCheckHandler() {},
      setPermissionRequestHandler() {},
      setDisplayMediaRequestHandler() {},
      setDevicePermissionHandler() {},
      setUSBProtectedClassesHandler() {},
    };
    const certManager = new CertificateManager();
    const appCtrl = new AppController({
      app: { on() {}, getPath: () => tempRoot },
      store: appStore,
      sessionManager: {
        getSession: () => fakeSession,
        getNormalSession: () => fakeSession,
        createPrivateSession: () => fakeSession,
        acquirePrivateSession: () => fakeSession,
        releasePrivateSession: async () => true,
        getPermissionManager: (mode) => (mode === 'private'
          ? new PermissionManager({ privateMode: true, store: appStore, ownerResolver: (wc) => appCtrl.resolveWebContents(wc) })
          : new PermissionManager({ privateMode: false, store: appStore, ownerResolver: (wc) => appCtrl.resolveWebContents(wc) })),
        getDownloadManager: () => ({ list: () => [], getActiveRecords: () => [], sessionStarted: false }),
        applyProxy: async () => true,
      },
      createBrowserWindow: () => makeFakeBrowserWindow(),
      createRemoteView: ({ url }) => new MockView(url),
      createOverlayView: () => ({ webContents: new MockWebContents('about:blank'), setBounds() {}, setVisible() {} }),
      overlayUrl: 'about:blank',
      normalizeUrl: (u) => {
        if (!/^https?:\/\//i.test(u)) throw new Error('BAD_SCHEME');
        return u;
      },
      screenModule: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1200, height: 800 } }) },
    });
    appCtrl.setCertificateManager(certManager);

    const win = appCtrl.createWindow({ mode: 'normal', ensureInitialTab: false });
    win.createTab('https://example.org/home', true);
    const state1 = appCtrl.stateFor(win);
    const state2 = appCtrl.stateFor(win);
    assert.equal(state1.settings, state2.settings, 'unchanged settings reuse cached state slice');
    assert.equal(state1.history, state2.history, 'unchanged history reuses cached state slice');
    appStore.updateSetting('appearance', 'bookmarkBar', 'always');
    const state3 = appCtrl.stateFor(win);
    assert.notEqual(state3.settings, state1.settings, 'settings revision change invalidates cache');

    // Certificate overlay dismiss must call callback(false) instead of hanging
    let certAllowed = null;
    const activeTabWc = win.tabs.getActive().view.webContents;
    certManager.handleError({
      event: { preventDefault() {} },
      webContents: activeTabWc,
      url: 'https://self-signed.example',
      error: 'net::ERR_CERT_AUTHORITY_INVALID',
      certificate: { subjectName: 'self-signed.example' },
      callback: (allow) => { certAllowed = allow; },
      owner: win,
    });
    assert.equal(certAllowed, null, 'certificate error waits for user decision while sheet is visible');
    win.overlay.dismiss();
    assert.equal(certAllowed, false, 'dismissing certificate sheet denies cleanly instead of hanging');

    // 5. Proxy routes 'system' handling via IPC
    const ipcHandlers = new Map();
    registerIpc({ ipcMain: { handle: (ch, fn) => ipcHandlers.set(ch, fn), on() {} }, appController: appCtrl });
    const shellEvt = { sender: win.browserWindow.webContents };
    const defaultRoute = await ipcHandlers.get('routes:get')(shellEvt);
    assert.equal(defaultRoute.route, 'system', 'default system proxy reports system route rather than custom');
    await ipcHandlers.get('routes:set')(shellEvt, 'dove');
    assert.equal((await ipcHandlers.get('routes:get')(shellEvt)).route, 'dove');
    await ipcHandlers.get('routes:set')(shellEvt, 'system');
    assert.equal((await ipcHandlers.get('routes:get')(shellEvt)).route, 'system');

    // 5b. Proxy route & manual proxy updates also work from private (无痕) windows, while non-proxy privacy prefs stay blocked
    const privWin = appCtrl.createPrivateWindow('https://example.org/private');
    const privEvt = { sender: privWin.browserWindow.webContents };
    await ipcHandlers.get('routes:set')(privEvt, 'lisahost');
    assert.equal((await ipcHandlers.get('routes:get')(privEvt)).route, 'lisahost', 'private window can switch proxy route');
    await ipcHandlers.get('settings:update')(privEvt, { section: 'privacy', key: 'proxyMode', value: 'direct' });
    assert.equal((await ipcHandlers.get('routes:get')(privEvt)).route, 'direct', 'private window can update proxyMode via settings');
    await assert.rejects(
      () => ipcHandlers.get('settings:update')(privEvt, { section: 'privacy', key: 'historyRetentionDays', value: 30 }),
      /PRIVATE_DATA_NOT_PERSISTED|Private-window/,
      'non-proxy privacy retention settings remain blocked in private windows',
    );
    await ipcHandlers.get('routes:set')(privEvt, 'system');
    privWin.browserWindow.close();

    // Native Alt+F4 close saves sessionRestore before tabs destroy & flush preserves it
    win.browserWindow.close();
    assert.equal(win.closed, true);
    appCtrl.flush();
    const persisted = JSON.parse(fs.readFileSync(appStorePath, 'utf8'));
    assert.ok(persisted.sessionRestore?.windows?.[0]?.tabs?.some(t => t.url === 'https://example.org/home'), 'native window close saves tabs before quit flush');

    // 6. TabController pipeline fixes: setViewport non-invalidation, bounds-before-visible,
    //    notification debounce, will-navigate subframes/blob/file-retry, crash cap, sleep timeout,
    //    did-fail-load normalized URLs, page-favicon-updated skipping redundant executeJavaScript
    let notifyCount = 0;
    const views = [];
    const tc = new TabController({
      ownerId: 'w2',
      container: makeFakeContainer(),
      createView: () => { const v = new MockView(); views.push(v); return v; },
      normalizeUrl: (u) => {
        if (!/^(?:https?|file):\/\//i.test(u)) throw new Error('BLOCKED');
        return u;
      },
      onTabsChanged: () => { notifyCount += 1; },
      onEmitState: () => {},
    });
    tc.createTab('https://alpha.test', true);
    const tab = tc.getActive();
    const v = tab.view;
    const wc = v.webContents;
    const invBeforeResize = wc.invalidations;
    tc.setViewport({ x: 0, y: 80, width: 1000, height: 700 });
    assert.equal(wc.invalidations, invBeforeResize, 'setViewport on live attached view must not invalidate compositor');

    // Bounds must be applied before setVisible(true) on a parked/new view show
    tc.parkTabView(tab);
    v.boundsCalls.length = 0;
    v.visibleCalls.length = 0;
    tc.setViewport({ x: 0, y: 80, width: 1100, height: 710 });
    assert.ok(v.boundsCalls.length >= 1 && v.visibleCalls.length >= 1, 'show after park sets bounds and visibility');

    // Metadata notifications coalesce over 32ms rather than immediate
    tc.flushNotifications();
    const baselineNotifies = notifyCount;
    wc.emit('did-change-load-progress', {}, 0.45);
    assert.equal(tab.loadProgress, 0.45);
    await new Promise((r) => setImmediate(r));
    assert.equal(notifyCount, baselineNotifies, 'progress/metadata notifications debounce instead of flushing on setImmediate');
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(notifyCount, baselineNotifies + 1, 'debounced progress notification flushes after 32ms window');

    // did-stop-loading skips executeJavaScript favicon extraction if page-favicon-updated already fired
    wc.jsCalls.length = 0;
    wc.emit('page-favicon-updated', {}, ['https://alpha.test/icon.png']);
    wc.emit('did-stop-loading');
    assert.equal(wc.jsCalls.length, 0, 'did-stop-loading skips executeJavaScript when page-favicon-updated succeeded');

    // will-navigate allows subframes, same-document, blob:, and file:// retry on error page, blocks untrusted file://
    for (const ev of [
      { isMainFrame: false, preventDefault() { throw new Error('should not block subframe'); } },
      { isSameDocument: true, preventDefault() { throw new Error('should not block same-document'); } },
    ]) {
      wc.emit('will-navigate', ev, 'chrome-error://chromewebdata/');
    }
    let blobBlocked = false;
    wc.emit('will-navigate', { preventDefault() { blobBlocked = true; } }, 'blob:https://alpha.test/123');
    assert.equal(blobBlocked, false, 'blob: navigation allowed');
    let remoteFileBlocked = false;
    wc.emit('will-navigate', { preventDefault() { remoteFileBlocked = true; } }, 'file:///C:/secret.txt');
    assert.equal(remoteFileBlocked, true, 'untrusted remote page cannot navigate to file://');

    // did-fail-load tolerates trailing slash / scheme upgrade differences
    tab.url = 'https://alpha.test/path';
    tab.loading = true;
    wc.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://alpha.test/path/', true);
    assert.equal(tab.failed, true);
    assert.equal(tab.loading, false, 'did-fail-load clears loading on normalized URL match');

    // Error page retry allows file:// reload
    let fileRetryBlocked = false;
    tab.errorPage = true;
    wc.emit('will-navigate', { preventDefault() { fileRetryBlocked = true; } }, 'file:///C:/local.html');
    assert.equal(fileRetryBlocked, false, 'error page retry allows file://');

    // render-process-gone crash recovery caps at 2 attempts
    tab.errorPage = false;
    tab.failed = false;
    tab.lastCrashAt = 0;
    tab.crashCount = 0;
    const origRecover = tc.recoverCrashedTab.bind(tc);
    let recoverCalls = 0;
    tc.recoverCrashedTab = () => { recoverCalls += 1; return origRecover(tab); };
    for (let i = 0; i < 4; i += 1) {
      tab.lastCrashAt = Date.now() - 10000;
      wc.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
    }
    assert.equal(tab.crashCount, 2, 'crash auto-recovery caps at 2 retries');
    assert.equal(tab.errorPage, true, 'exhausted crash retries render a crash recovery page instead of a blank dead view');
    assert.ok(String(tab.view?.webContents?.url || '').startsWith('data:text/html;charset=utf-8,'), 'crash recovery view loads crash HTML');
    assert.equal(tc.autoSaveTabState(tab), null, 'autoSaveTabState does not overwrite savedState with Page crashed');

    // navigationHistorySnapshot returns null when entries are empty, and recoverCrashedTab falls back to loadURL
    const emptySnapTabId = tc.createTab('https://recover-fallback.test', true);
    const emptySnapTab = tc.tabs.get(emptySnapTabId);
    emptySnapTab.view.webContents.navigationHistory.getAllEntries = () => [];
    assert.equal(tc.navigationHistorySnapshot(emptySnapTab), null, 'empty navigation history snapshot returns null instead of invalid index');
    emptySnapTab.savedState = {
      url: 'https://recover-fallback.test',
      title: 'Recover Fallback',
      favicon: '',
      navigationHistory: { entries: [], index: 0 },
      zoomFactor: 1,
    };
    emptySnapTab.crashed = true;
    const recoveredFallback = await tc.recoverCrashedTab(emptySnapTab);
    assert.equal(recoveredFallback, true);
    assert.equal(emptySnapTab.view.webContents.url, 'https://recover-fallback.test', 'recoverCrashedTab falls back to loadURL when history entries are empty');

    // DownloadManager + Store handle >8192B data: URLs (backup codes) and blob: domains without cancelling
    const { DownloadManager } = require('../src/main/download-manager.js');
    const dlTempDir = path.join(tempRoot, 'dl-unit');
    fs.mkdirSync(dlTempDir, { recursive: true });
    const dlStore = new Store({ filePath: path.join(tempRoot, 'dl-store.json') });
    dlStore.load();
    dlStore.updateSetting('downloads', 'folder', dlTempDir);
    const dm = new DownloadManager({ store: dlStore, downloadDirectory: dlTempDir });
    const makeFakeDownloadItem = (url, filename) => {
      const item = new EventEmitter();
      item.cancelled = false;
      item.savePath = '';
      item.getURL = () => url;
      item.getFilename = () => filename;
      item.getTotalBytes = () => 10000;
      item.getReceivedBytes = () => 10000;
      item.isPaused = () => false;
      item.setSavePath = (p) => { item.savePath = p; };
      item.cancel = () => { item.cancelled = true; };
      return item;
    };
    const bigDataItem = makeFakeDownloadItem(`data:text/plain;charset=utf-8,${'1234-5678\n'.repeat(1200)}`, 'backup-codes.txt');
    const bigDataId = dm.handleWillDownload(bigDataItem, { privateMode: false });
    assert.ok(bigDataId, 'large >8KB data: download is accepted instead of silently cancelled');
    assert.equal(bigDataItem.cancelled, false);
    const persistedBig = dlStore.getDownload(bigDataId);
    assert.equal(persistedBig.url, 'data:text/plain;charset=utf-8,', 'data: download persists compact media-type header without leaking secret payload');
    bigDataItem.emit('done', {}, 'completed');

    const blobItem = makeFakeDownloadItem('blob:https://account.microsoft.com/1111-2222-3333', 'recovery-codes.txt');
    const blobId = dm.handleWillDownload(blobItem, { privateMode: false });
    assert.ok(blobId);
    assert.equal(dlStore.getDownload(blobId).sourceDomain, 'account.microsoft.com', 'blob: download extracts real origin hostname');
    blobItem.emit('done', {}, 'completed');

    const longSignedUrl = `https://accounts.google.com/download/backup-codes?token=${'a'.repeat(10000)}`;
    const longHttpItem = makeFakeDownloadItem(longSignedUrl, 'google-backup-codes.txt');
    const longHttpId = dm.handleWillDownload(longHttpItem, { privateMode: false });
    assert.ok(longHttpId, 'long >8KB signed https: download URL is accepted');
    assert.equal(longHttpItem.cancelled, false);
    longHttpItem.emit('done', {}, 'completed');

    // _sleepTab resolves without ReferenceError on hung unload
    const bgTabId = tc.createTab('https://background.test', false);
    const bgTab = tc.tabs.get(bgTabId);
    bgTab.lastActiveAt = new Date(Date.now() - 240000).toISOString();
    bgTab.loading = false;
    const hungWc = bgTab.view.webContents;
    hungWc.emit('will-prevent-unload');
    const sleepPromise = tc._sleepTab(bgTab, bgTab.view, hungWc, { entries: [{ url: 'https://background.test', title: 'bg' }], index: 0 });
    hungWc.emit('will-prevent-unload');
    const slept = await sleepPromise;
    assert.equal(slept, false);
    assert.equal(bgTab.sleepInFlight, false);

    // 7. OverlayController: dom-ready reveals without waiting for did-finish-load,
    //    and overlay remains topmost above tab views
    const layerContainer = makeFakeContainer();
    const overlayMockView = new MockView('file:///overlay.html');
    const pageMockView = new MockView('https://example.org');
    layerContainer.addChildView(pageMockView, 0);
    const oc = new OverlayController({
      ownerId: 'w-layer',
      container: layerContainer,
      createView: () => overlayMockView,
      overlayUrl: 'file:///overlay.html',
      viewportProvider: () => ({ x: 0, y: 76, width: 1200, height: 724 }),
    });
    oc.show({ surfaceType: 'menu', payload: { chromePopup: 'routes' } });
    assert.equal(layerContainer.children.at(-1), overlayMockView, 'overlay sits on top of webpage view');
    overlayMockView.webContents.emit('dom-ready');
    assert.equal(oc.loaded, true, 'dom-ready marks overlay loaded without waiting for external subresources');
    assert.equal(overlayMockView.visibleCalls.at(-1), true, 'dom-ready reveals pending overlay');
    // Simulate a page attaching below at index 0 then same-surface refresh
    layerContainer.addChildView(new MockView('https://second.example'), 0);
    overlayMockView.visibleCalls.length = 0;
    oc.show({ surfaceType: 'menu', payload: { chromePopup: 'extensions' } });
    assert.equal(layerContainer.children.at(-1), overlayMockView, 'overlay stays topmost on container');
    assert.equal(overlayMockView.visibleCalls.at(-1), true, 'same-surface show keeps overlay visible');
    oc.destroy();
    tc.destroyAll();
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

async function runLiveElectronCheck() {
  const electronPath = path.join(__dirname, '../node_modules/electron/dist/electron.exe');
  const appPath = path.join(__dirname, '..');
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-compat-e2e-'));
  // Seed legacy persist:gemini partition to verify Partitions/gemini -> Partitions/main upgrade
  const legacyDir = path.join(profileDir, 'Partitions', Buffer.from('Z2VtaW5p', 'base64').toString());
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'migrated-marker.txt'), 'ok', 'utf8');

  let telemetry = null;
  let requestUa = '';
  let requestHeaders = null;
  let child = null;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    if (reqUrl.pathname === '/probe') {
      requestUa = req.headers['user-agent'] || '';
      requestHeaders = req.headers;
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': 'probe_cookie=alive; Path=/',
      });
      res.end(`<!doctype html><html><head><link rel="icon" href="/favicon.ico"><title>Probe</title></head><body>
        <iframe id="sub" src="/subframe"></iframe>
        <iframe id="auth" src="/auth401"></iframe>
        <script>
          Promise.all([
            new Promise((resolve) => {
              const f = document.getElementById('auth');
              f.onload = () => resolve('auth_settled');
              f.onerror = () => resolve('auth_error');
              setTimeout(() => resolve('auth_timeout'), 3000);
            }),
            new Promise((resolve) => {
              window.addEventListener('message', (e) => { if (e.data && e.data.subframe) resolve(e.data.subframe); });
              setTimeout(() => resolve('sub_timeout'), 3000);
            }),
            navigator.permissions.query({ name: 'background-sync' }).then((s) => s.state).catch((e) => 'err:' + e.message),
          ]).then(([authState, subState, bgSyncPerm]) => {
            const payload = {
              ua: navigator.userAgent,
              brands: (navigator.userAgentData && navigator.userAgentData.brands || []).map(b => b.brand),
              webdriver: navigator.webdriver,
              cookie: document.cookie,
              bgSyncPerm,
              authState,
              subState,
            };
            fetch('/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
          });
        </script></body></html>`);
      return;
    }
    if (reqUrl.pathname === '/subframe') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<script>
        (async () => {
          let saPerm = 'unsupported';
          let psPerm = 'unsupported';
          let persisted = false;
          try { saPerm = (await navigator.permissions.query({ name: 'storage-access' })).state; } catch (e) { saPerm = 'err:' + e.message; }
          try { psPerm = (await navigator.permissions.query({ name: 'persistent-storage' })).state; } catch (e) { psPerm = 'err:' + e.message; }
          try { persisted = await navigator.storage.persist(); } catch {}
          parent.postMessage({ subframe: saPerm + '|' + psPerm + '|' + persisted }, '*');
        })();
      </script>`);
      return;
    }
    if (reqUrl.pathname === '/auth401') {
      res.writeHead(401, {
        'WWW-Authenticate': 'Basic realm="TestRealm"',
        'Content-Type': 'text/html; charset=utf-8',
      });
      res.end('unauthorized');
      return;
    }
    if (reqUrl.pathname === '/favicon.ico') {
      res.writeHead(204, { 'Set-Cookie': 'favicon_stray=should_not_persist; Path=/' });
      res.end();
      return;
    }
    if (reqUrl.pathname === '/report' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try { telemetry = JSON.parse(body); } catch {}
        res.writeHead(200);
        res.end('ok');
      });
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const env = { ...process.env, GEMINI_HEADLESS: '1' };
  delete env.ELECTRON_RUN_AS_NODE;

  let output = '';
  try {
    child = spawn(electronPath, [appPath, `--user-data-dir=${profileDir}`, '--no-sandbox', `http://127.0.0.1:${port}/probe`], {
      env,
      stdio: 'pipe',
      windowsHide: true,
    });
    child.stdout.on('data', (d) => { output += d.toString(); });
    child.stderr.on('data', (d) => { output += d.toString(); });

    const deadline = Date.now() + 15000;
    while (!telemetry && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(telemetry, `Electron live probe did not report within 15s. Output:\n${output}`);
    assert.match(requestUa, /Chrome\/\d+/, 'HTTP User-Agent must identify as standard Chrome');
    assert.doesNotMatch(requestUa, /\b(?:ChatGPT|Electron)\//i, 'HTTP User-Agent must not leak ChatGPT/Electron tokens');
    assert.match(requestHeaders['sec-ch-ua'] || '', /Chromium/, 'Initial HTTP navigation includes Sec-CH-UA client hint');
    assert.equal(requestHeaders['sec-ch-ua-mobile'], '?0', 'Initial HTTP navigation includes Sec-CH-UA-Mobile');
    assert.match(requestHeaders['sec-ch-ua-platform'] || '', /^"(?:Windows|macOS|Linux)"$/, 'Initial HTTP navigation includes Sec-CH-UA-Platform');
    assert.doesNotMatch(requestHeaders['accept-language'] || '', /;q=[^,;]+;q=/, 'Accept-Language must not double q= weights');
    assert.doesNotMatch(telemetry.ua, /\b(?:ChatGPT|Electron)\//i, 'navigator.userAgent must not leak ChatGPT/Electron tokens');
    assert.equal(telemetry.webdriver, false, 'navigator.webdriver must be false');
    assert.equal(telemetry.bgSyncPerm, 'granted', 'navigator.permissions background-sync returns granted');
    assert.match(telemetry.cookie, /probe_cookie=alive/, 'Set-Cookie persists in WebContentsView partition');
    assert.equal(telemetry.authState, 'auth_settled', 'HTTP 401 Basic Auth must settle immediately via callback() instead of hanging');
    assert.equal(telemetry.subState, 'granted|granted|true', 'storage-access and persistent-storage in subframe must be granted cleanly');
    assert.equal(fs.existsSync(path.join(profileDir, 'Partitions', 'main', 'migrated-marker.txt')), true, 'Partitions/gemini must migrate to Partitions/main');
  } finally {
    if (child && !child.killed) {
      killChildProcess(child);
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 1500);
        child.once('exit', () => { clearTimeout(t); resolve(); });
      });
    }
    server.close();
    const defaultCookiesDb = path.join(profileDir, 'Network', 'Cookies');
    if (fs.existsSync(defaultCookiesDb)) {
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(defaultCookiesDb, { readOnly: true });
      try {
        const row = db.prepare('SELECT count(*) AS cnt FROM cookies').get();
        assert.equal(row.cnt, 0, 'defaultSession must strip Set-Cookie headers on shell requests');
      } finally {
        db.close();
      }
    }
    cleanupDir(profileDir);
  }
}

async function runRendererUiChecks() {
  const electronPath = path.join(__dirname, '../node_modules/electron/dist/electron.exe');
  const scriptPath = path.join(os.tmpdir(), `gemini-renderer-check-${Date.now()}.cjs`);
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-renderer-prof-'));
  const htmlPath = path.join(__dirname, '../src/renderer/index.html');
  fs.writeFileSync(scriptPath, `
    const assert = require('node:assert/strict');
    const path = require('node:path');
    const { app, BrowserWindow, ipcMain } = require('electron');
    const state = {
      visiblePage: 'browser',
      activeTabId: 't1',
      tabs: [
        { id: 't1', title: 'Alpha', url: 'https://alpha.test', loading: true, loadProgress: 0.42, selected: true, pinned: false, audible: false, muted: false },
        { id: 't2', title: 'Beta', url: 'https://beta.test', loading: false, loadProgress: 1, selected: false, pinned: false, audible: false, muted: false },
      ],
      favorites: [],
      bookmarks: [],
      history: [],
      downloads: [],
      settings: {
        appearance: { theme: 'dark', bookmarkBar: 'new-tab-only' },
        privacy: { proxyMode: 'system', proxyRules: '' },
        general: { language: 'zh-CN' },
        sitePermissions: { camera: 'ask', microphone: 'ask', location: 'ask', displayCapture: 'ask', notifications: 'ask', pointerLock: 'ask', keyboardLock: 'ask', clipboardRead: 'ask' },
      },
      permissions: { origins: {}, pending: [] },
      active: true,
    };
    state.current = state.tabs[0];
    let overlayShown = null;
    let routeSetTo = null;
    let bookmarkBarSetting = null;
    const cookies = Array.from({ length: 120 }, (_, i) => ({ name: 'c' + i, domain: 'd' + i + '.example', path: '/', url: 'https://d' + i + '.example/', bytes: 10 }));

    app.whenReady().then(async () => {
      const preloadPath = path.join(path.dirname(${JSON.stringify(scriptPath)}), 'preload-' + process.pid + '.js');
      require('node:fs').writeFileSync(preloadPath, \`
        const { contextBridge, ipcRenderer } = require('electron');
        const subs = new Map();
        contextBridge.exposeInMainWorld('gemini', {
          isOverlay: false,
          getState: () => ipcRenderer.invoke('t:getState'),
          onState: (cb) => { subs.set('state', cb); ipcRenderer.on('t:state', (_e, s) => cb(s)); },
          onBookmarkBarShortcut: (cb) => { subs.set('bb', cb); },
          overlayReady: () => {},
          onFocusAddress: () => {},
          onFindShortcut: () => {},
          onFileShortcut: () => {},
          onBookmarkShortcut: () => {},
          onSettingsChanged: () => {},
          onOverlayState: () => {},
          reportViewport: () => {},
          reportTabStripRect: () => {},
          setOverlay: () => Promise.resolve(),
          showOverlay: (kind, payload) => ipcRenderer.invoke('t:overlay', { kind, payload }),
          dismissOverlay: () => Promise.resolve(),
          setRoute: (r) => ipcRenderer.invoke('t:setRoute', r),
          getRoute: () => Promise.resolve({ route: 'system', proxyMode: 'system' }),
          updateSetting: (s, k, v) => ipcRenderer.invoke('t:updateSetting', { s, k, v }),
          getCookies: () => ipcRenderer.invoke('t:getCookies'),
          getPermissions: () => Promise.resolve({ origins: {}, pending: [] }),
          listExtensions: () => Promise.resolve([]),
          listPasswords: () => Promise.resolve([]),
          queryHistory: () => Promise.resolve([]),
          showPage: () => Promise.resolve(),
          activateTab: () => Promise.resolve(),
          closeTab: () => Promise.resolve(),
          closeWindow: () => {},
          minimize: () => {},
          maximize: () => {},
        });
      \`);
      ipcMain.handle('t:getState', () => state);
      ipcMain.handle('t:overlay', (_e, args) => { overlayShown = args; return true; });
      ipcMain.handle('t:setRoute', (_e, r) => { routeSetTo = r; return { route: r }; });
      ipcMain.handle('t:updateSetting', (_e, { s, k, v }) => { if (s === 'appearance' && k === 'bookmarkBar') bookmarkBarSetting = v; return state.settings; });
      ipcMain.handle('t:getCookies', () => cookies);

      const win = new BrowserWindow({ show: false, webPreferences: { preload: preloadPath, contextIsolation: true, sandbox: false } });
      win.webContents.on('console-message', (e) => console.error('REND:', e.level, e.message));
      await win.loadFile(${JSON.stringify(htmlPath)});
      await win.webContents.executeJavaScript(\`new Promise((resolve, reject) => {
        const start = Date.now();
        (function poll() {
          if (document.querySelector('.tab[data-id="t2"]')) return resolve();
          if (Date.now() - start > 3000) return reject(new Error('t2 not rendered'));
          setTimeout(poll, 20);
        })();
      })\`);

      // Check progress bar + route badge + non-reappend memoization + Ctrl+Shift+B + 120 cookie domains
      const res = await win.webContents.executeJavaScript(\`(async () => {
        const bar = document.getElementById('load-progress');
        const badge = document.getElementById('route-badge');
        const initialTransform = bar.style.transform;
        const initialActive = bar.classList.contains('active');
        const initialBadge = badge.textContent;
        const t2 = document.querySelector('.tab[data-id="t2"]');
        const t2LabelBefore = t2.querySelector('.tab-label').textContent;
        let mutationsOnT2 = 0;
        const obs = new MutationObserver(() => { mutationsOnT2 += 1; });
        obs.observe(t2, { attributes: true, childList: true, subtree: true });
        window.__t2Observer = obs;
        window.__t2Mutations = () => mutationsOnT2;
        // Click #routes while on visiblePage='browser' -> must request native overlay instead of clipping underneath WebContentsView
        document.getElementById('routes').click();
        await new Promise(r => setTimeout(r, 30));
        // Emit Ctrl+Shift+B shortcut on document (real keyboard event target path)
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'B', ctrlKey: true, shiftKey: true, bubbles: true }));
        await new Promise(r => setTimeout(r, 30));
        return { initialTransform, initialActive, initialBadge, mutationsOnT2, t2LabelBefore };
      })()\`);
      assert.equal(res.initialActive, true, '#load-progress is active during load');
      assert.equal(res.initialTransform, 'scaleX(0.42)', '#load-progress tracks loadProgress via transform');
      assert.equal(res.initialBadge, 'SYS', '#route-badge displays SYS for system proxy default');
      assert.equal(overlayShown?.kind, 'menu');
      assert.equal(overlayShown?.payload?.chromePopup, 'routes', '#routes delegates to overlay popup when viewing webpage');
      assert.equal(bookmarkBarSetting, 'always', 'Ctrl+Shift+B toggles bookmark bar visibility');

      // Update t1 title/loading ONLY -> verify t2 tab DOM was not touched by memoized renderer
      state.tabs[0].title = 'Alpha Updated';
      state.tabs[0].loading = false;
      state.tabs[0].loadProgress = 1;
      win.webContents.send('t:state', state);
      await win.webContents.executeJavaScript(\`new Promise(r => setTimeout(r, 50))\`);
      const t2Muts = await win.webContents.executeJavaScript(\`window.__t2Mutations()\`);
      assert.equal(t2Muts, 0, 'unrelated tab node t2 must not mutate when only t1 updates');
      const doneBar = await win.webContents.executeJavaScript(\`(() => {
        const b = document.getElementById('load-progress');
        return { active: b.classList.contains('active'), transform: b.style.transform };
      })()\`);
      assert.equal(doneBar.active, false, '#load-progress hides after finish');
      assert.equal(doneBar.transform, 'scaleX(1)', '#load-progress finishes at scaleX(1) instead of shrinking back to 0');

      // Check Settings Cookies lifts 100-domain cap + check dark mode #routes popup on settings page
      state.visiblePage = 'settings';
      win.webContents.send('t:state', state);
      await win.webContents.executeJavaScript(\`new Promise(r => setTimeout(r, 60))\`);
      await win.webContents.executeJavaScript(\`document.getElementById('routes').click();\`);
      await win.webContents.executeJavaScript(\`new Promise(r => setTimeout(r, 50))\`);
      const menuCheck = await win.webContents.executeJavaScript(\`(() => {
        const row = document.querySelector('#popup .menu-row[data-route="dove"]');
        const color = row ? getComputedStyle(row).color : '';
        return { hasRow: Boolean(row), color };
      })()\`);
      assert.equal(menuCheck.hasRow, true, 'routes menu renders route items via #popup');
      assert.notEqual(menuCheck.color, 'rgb(31, 31, 31)', 'route item respects dark theme text color instead of hardcoded #1f1f1f');

      // Check cookie list renders all 120 domains (not capped at 100)
      const cookieCount = await win.webContents.executeJavaScript(\`(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        const btns = [...document.querySelectorAll('#library-nav button')];
        btns.find(b => b.textContent.includes('网站设置'))?.click();
        await new Promise(r => setTimeout(r, 150));
        return [...document.querySelectorAll('.library-item')].filter(n => n.textContent.includes('个 Cookie')).length;
      })()\`);
      assert.equal(cookieCount, 120, 'renderCookieCard renders all 120 domains without 100-domain cap');
      require('node:fs').rmSync(preloadPath, { force: true });
      app.quit();
    }).catch((err) => {
      console.error(err);
      app.exit(1);
    });
  `);
  const env = { ...process.env, GEMINI_HEADLESS: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    await new Promise((resolve, reject) => {
      let out = '';
      const child = spawn(electronPath, [scriptPath, `--user-data-dir=${profileDir}`, '--no-sandbox'], { env, stdio: 'pipe', windowsHide: true });
      const watchdog = setTimeout(() => { killChildProcess(child); reject(new Error(`Renderer UI check timed out:\n${out}`)); }, 15000);
      child.stdout.on('data', d => { out += d.toString(); });
      child.stderr.on('data', d => { out += d.toString(); });
      child.on('exit', (code) => {
        clearTimeout(watchdog);
        if (code === 0) resolve();
        else reject(new Error(`Renderer UI check failed (${code}):\n${out}`));
      });
    });
  } finally {
    try { fs.rmSync(scriptPath, { force: true }); } catch {}
    cleanupDir(profileDir);
  }
}

async function runLiveOverlayZOrderCheck() {
  const electronPath = path.join(__dirname, '../node_modules/electron/dist/electron.exe');
  const scriptPath = path.join(os.tmpdir(), `gemini-overlay-live-${Date.now()}.cjs`);
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-overlay-prof-'));
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>WebPage</title><body><h1>Remote Page</h1></body>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  fs.writeFileSync(scriptPath, `
    const assert = require('node:assert/strict');
    const { app, BrowserWindow } = require('electron');
    process.argv = [process.argv[0], ${JSON.stringify(path.join(__dirname, '../src/main.js'))}, ${JSON.stringify(`--user-data-dir=${profileDir}`)}, '--no-sandbox', ${JSON.stringify(`http://127.0.0.1:${port}/page`)}];
    require(${JSON.stringify(path.join(__dirname, '../src/main.js'))});
    app.whenReady().then(async () => {
      const poll = async (fn, ms = 6000) => {
        const start = Date.now();
        while (Date.now() - start < ms) {
          const val = await fn();
          if (val) return val;
          await new Promise(r => setTimeout(r, 40));
        }
        return null;
      };
      const win = await poll(() => BrowserWindow.getAllWindows()[0]);
      assert.ok(win, 'main BrowserWindow created');
      await poll(() => win.contentView.children.length >= 1 && !win.webContents.isLoading());
      await new Promise(r => setTimeout(r, 150));
      await win.webContents.executeJavaScript('document.getElementById("routes").click()');
      const overlayView = await poll(() => {
        const children = win.contentView.children;
        return children.length >= 2 && children.at(-1).getVisible() ? children.at(-1) : null;
      });
      assert.ok(overlayView, 'overlay WebContentsView opens visible on top of webpage view');
      assert.equal(win.contentView.children.at(-1), overlayView, 'overlay WebContentsView is topmost layer above webpage');
      const popupState = await poll(() => overlayView.webContents.executeJavaScript('(() => { const p = document.getElementById("popup"); return p && !p.hidden && Boolean(p.querySelector("[data-route=dove]")) ? { hidden: p.hidden, routesCount: p.querySelectorAll("[data-route]").length, shellTabsCount: document.querySelectorAll("#tabs .tab").length } : null; })()').catch(() => null));
      assert.ok(popupState && popupState.routesCount >= 4, 'router popup renders above webpage inside overlay without external network stall');
      assert.equal(popupState.shellTabsCount, 0, 'overlay document skips redundant shell #tabs rendering');
      app.quit();
    }).catch((err) => {
      console.error(err);
      app.exit(1);
    });
  `);
  const env = { ...process.env, GEMINI_HEADLESS: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    await new Promise((resolve, reject) => {
      let out = '';
      const child = spawn(electronPath, [scriptPath, `--user-data-dir=${profileDir}`, '--no-sandbox'], { env, stdio: 'pipe', windowsHide: true });
      const watchdog = setTimeout(() => { killChildProcess(child); reject(new Error(`Overlay z-order check timed out:\n${out}`)); }, 15000);
      child.stdout.on('data', (d) => { out += d.toString(); });
      child.stderr.on('data', (d) => { out += d.toString(); });
      child.on('exit', (code) => {
        clearTimeout(watchdog);
        if (code === 0) resolve();
        else reject(new Error(`Overlay z-order check failed (${code}):\n${out}`));
      });
    });
  } finally {
    server.close();
    try { fs.rmSync(scriptPath, { force: true }); } catch {}
    cleanupDir(profileDir);
  }
}

(async () => {
  await runUnitChecks();
  await runLiveElectronCheck();
  await runLiveOverlayZOrderCheck();
  await runRendererUiChecks();
  console.log('PASS: permission storage-access/background-sync/allow-once, cert dismiss, store async preemption, password retry, proxy system route, tab/overlay layering, live Electron UA/Sec-CH-UA/401/cookie/partition, live #routes overlay above webpage, and renderer UI/progress checks.');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
