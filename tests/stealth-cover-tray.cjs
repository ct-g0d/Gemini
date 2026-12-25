const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const { AppController } = require('../src/main/app-controller.js');
const { Store } = require('../src/main/store.js');
const { restoreNormalSession } = require('../src/main/ipc.js');
const {
  WindowController,
  STEALTH_BAR_HEIGHT,
  BROWSER_TITLEBAR_HEIGHT,
  titleBarOverlayOptions,
  isStealthUnlockInput,
} = require('../src/main/window-controller.js');

class MockWebContents extends EventEmitter {
  constructor(url = 'about:blank') {
    super();
    this.url = url;
    this.title = 'Example';
    this.destroyed = false;
    this.focused = 0;
    this.jsCalls = [];
    this.loadedUrls = [];
    this.windowOpenHandler = null;
    this.navigationHistory = {
      getAllEntries: () => [{ url: this.url, title: this.title }],
      getActiveIndex: () => 0,
      canGoBack: () => false,
      canGoForward: () => false,
    };
  }
  getURL() { return this.url; }
  getTitle() { return this.title; }
  isDestroyed() { return this.destroyed; }
  isCrashed() { return false; }
  isCurrentlyAudible() { return false; }
  setBackgroundThrottling() {}
  setAudioMuted() {}
  setZoomFactor() {}
  setWindowOpenHandler(fn) { this.windowOpenHandler = fn; }
  stop() {}
  invalidate() {}
  close() {}
  destroy() { this.destroyed = true; }
  executeJavaScript(code) {
    this.jsCalls.push(code);
    return Promise.resolve(true);
  }
  loadURL(url) {
    this.url = url;
    this.loadedUrls.push(url);
    return Promise.resolve();
  }
  send() {}
  focus() { this.focused += 1; }
}

class MockView {
  constructor(url = 'about:blank') {
    this.webContents = new MockWebContents(url);
    this.bounds = null;
    this.visible = false;
  }
  setBounds(bounds) { this.bounds = bounds; }
  getBounds() { return this.bounds; }
  setVisible(v) { this.visible = Boolean(v); }
  getVisible() { return this.visible; }
}

function makeFakeBrowserWindow() {
  const wc = new EventEmitter();
  wc.send = () => {};
  wc.isDestroyed = () => false;
  wc.focus = () => {};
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
    removeChildView(v) {
      this.children = this.children.filter((c) => c !== v);
    },
  };
  win._focused = true;
  win._visible = true;
  win._minimized = false;
  win._opacity = 1;
  win.opacityHistory = [];
  win.opacityAtShow = [];
  win._title = 'ChatGPT';
  win.hideCalls = 0;
  win.showCalls = 0;
  win.closeCalls = 0;
  win.minimizeCalls = 0;
  win.titleBarOverlays = [];
  win.setTitleBarOverlay = (opts) => { win.titleBarOverlays.push({ ...opts }); };
  win.getContentSize = () => [1200, 800];
  win.getBounds = () => ({ x: 0, y: 0, width: 1200, height: 800 });
  win.isFocused = () => win._focused;
  win.isVisible = () => win._visible;
  win.isMinimized = () => win._minimized;
  win.isMaximized = () => false;
  win.isFullScreen = () => false;
  win.isDestroyed = () => false;
  win.getOpacity = () => win._opacity;
  win.setOpacity = (v) => { win._opacity = v; win.opacityHistory.push(v); };
  win.setTitle = (t) => { win._title = t; };
  win.focus = () => { win._focused = true; win.emit('focus'); };
  win.show = () => { win._visible = true; win.showCalls += 1; win.opacityAtShow.push(win._opacity); win.emit('show'); };
  win.hide = () => { win._visible = false; win.hideCalls += 1; win.emit('hide'); };
  win.minimize = () => { win._minimized = true; win.minimizeCalls += 1; };
  win.restore = () => { win._minimized = false; };
  win.loadFile = () => Promise.resolve();
  win.close = () => {
    let prevented = false;
    win.emit('close', { preventDefault: () => { prevented = true; } });
    if (prevented) return;
    win.closeCalls += 1;
    win.emit('closed');
  };
  return win;
}

async function runUnitTests() {
  // 1. Toggle shortcut recognition (Ctrl+Alt, Ctrl+Win/Meta, and Ctrl+Fn if emitted)
  assert.equal(isStealthUnlockInput({ type: 'keyDown', control: true, key: 'Alt', code: 'AltLeft' }), true);
  assert.equal(isStealthUnlockInput({ type: 'keyDown', alt: true, key: 'Control', code: 'ControlLeft' }), true);
  assert.equal(isStealthUnlockInput({ type: 'keyDown', control: true, key: 'Meta', code: 'MetaLeft' }), true);
  assert.equal(isStealthUnlockInput({ type: 'keyDown', meta: true, key: 'Control', code: 'ControlLeft' }), true);
  assert.equal(isStealthUnlockInput({ type: 'keyDown', control: true, key: 'Fn', code: 'Fn' }), true);
  assert.equal(isStealthUnlockInput({ type: 'keyDown', control: true, key: 'AltGraph' }), false);
  assert.equal(isStealthUnlockInput({ type: 'keyDown', control: true, key: 'Alt', isAutoRepeat: true }), false);
  assert.equal(isStealthUnlockInput({ type: 'keyUp', control: true, key: 'Alt' }), false);
  assert.equal(isStealthUnlockInput({ type: 'keyDown', control: true, key: 'c' }), false);

  // 1b. Stealth titleBarOverlayOptions respects exact stealthBg when supplied and falls back to #212121 / #ffffff
  assert.deepEqual(
    titleBarOverlayOptions({ stealthCover: true, dark: true, stealthBg: '#000000' }),
    { color: '#000000', symbolColor: '#ececec', height: STEALTH_BAR_HEIGHT },
  );
  assert.deepEqual(
    titleBarOverlayOptions({ stealthCover: true, dark: true, stealthBg: null }),
    { color: '#212121', symbolColor: '#ececec', height: STEALTH_BAR_HEIGHT },
  );
  assert.deepEqual(
    titleBarOverlayOptions({ stealthCover: true, dark: false, stealthBg: null }),
    { color: '#ffffff', symbolColor: '#1f1f1f', height: STEALTH_BAR_HEIGHT },
  );
  assert.equal(isStealthUnlockInput({ type: 'keyDown', alt: true, key: 'Tab' }), false);

  // 2. Fresh startup with startInStealthCover=true starts directly in ChatGPT cover
  const startupWin = makeFakeBrowserWindow();
  const startupCtrl = new WindowController({
    id: 'w-start',
    browserWindow: startupWin,
    viewFactory: () => new MockView(),
    normalizeUrl: (u) => u,
    stealthEnabled: true,
    startInStealthCover: true,
    stealthCoverUrl: 'https://chatgpt.com/',
  });
  assert.equal(startupCtrl.stealthCover, true, 'starts directly in ChatGPT stealth cover on launch');
  assert.equal(startupCtrl.stealthCoverView.visible, true, 'cover view mounted immediately on startup');
  startupCtrl.createTab('https://example.com', true);
  assert.equal(startupCtrl.tabs.getActive().view.visible, false, 'restored startup tab stays hidden underneath ChatGPT cover');
  startupCtrl.exitStealthCover('shortcut');
  assert.equal(startupCtrl.stealthCover, false, 'unlock reveals restored startup tab');
  assert.equal(startupCtrl.tabs.getActive().view.visible, true);

  // 3. Blur -> instant 0ms stealth cover (no blur veil), stays locked on refocus, unlocks on Ctrl+Alt / Ctrl+Win
  let quitting = false;
  const trayHides = [];
  const win = makeFakeBrowserWindow();
  const controller = new WindowController({
    id: 'w1',
    browserWindow: win,
    viewFactory: () => new MockView(),
    normalizeUrl: (u) => u,
    stealthEnabled: true,
    stealthCoverUrl: 'https://chatgpt.com/',
    onHideToTray: (_owner, reason) => {
      trayHides.push(reason);
      win.hide();
    },
    isQuitting: () => quitting,
  });

  controller.createTab('https://example.com', true);
  const activeTab = controller.tabs.getActive();
  assert.equal(controller.stealthCover, false);
  assert.equal(activeTab.view.visible, true);

  // Simulate blur (lost focus)
  win._focused = false;
  win.emit('blur');
  assert.equal(controller.stealthCover, true, 'blur activates ChatGPT stealth cover');
  assert.equal(activeTab.view.visible, false, 'active browser tab is hidden under stealth cover');
  assert.ok(controller.stealthCoverView, 'stealth cover view created');
  assert.equal(controller.stealthCoverView.visible, true, 'stealth cover view visible');
  assert.equal(controller.stealthCoverView.webContents.url, 'https://chatgpt.com/');
  assert.equal(STEALTH_BAR_HEIGHT, 32, 'GPT stealth cover has a 32px top bar');
  assert.equal(BROWSER_TITLEBAR_HEIGHT, 34, 'browser titlebar overlay height matches 34px Helium topbar');
  assert.deepEqual(controller.stealthCoverView.bounds, {
    x: 0,
    y: 32,
    width: 1200,
    height: 768,
  });
  assert.deepEqual(win.titleBarOverlays.at(-1), {
    color: '#ffffff',
    symbolColor: '#1f1f1f',
    height: 32,
  }, 'native Windows titleBarOverlay switches to 32px light bar in stealth cover');
  controller.setStealthDark(true);
  assert.deepEqual(win.titleBarOverlays.at(-1), {
    color: '#212121',
    symbolColor: '#ececec',
    height: 32,
  }, 'stealth dark theme syncs native Windows titleBarOverlay to dark');
  controller.setStealthDark(false);
  assert.equal(
    controller.stealthCoverView.webContents.jsCalls.some((code) => code.includes('__gpt_stealth_blur_veil__')),
    false,
    '0ms browser -> GPT switch does not inject blur veil'
  );
  assert.equal(
    activeTab.view.webContents.jsCalls.some((code) => code.includes('__gpt_stealth_blur_veil__')),
    false,
    '0ms switch does not pre-arm blur veil on browser tab'
  );

  // Background tab attach must be suppressed while stealth cover is active
  assert.equal(controller.tabs.attachTabView(activeTab), false, 'background tab cannot pop over stealth cover');

  // Focusing the window back must keep ChatGPT cover active until shortcut
  win.focus();
  assert.equal(controller.stealthCover, true, 'refocusing stays in ChatGPT cover');

  // Unlock via Ctrl+Alt inside the ChatGPT cover webContents
  let prevented = false;
  controller.stealthCoverView.webContents.emit(
    'before-input-event',
    { preventDefault: () => { prevented = true; } },
    { type: 'keyDown', control: true, key: 'Alt', code: 'AltLeft' }
  );
  assert.equal(prevented, true);
  assert.equal(controller.stealthCover, false, 'Ctrl+Alt unlocks back to full browser');
  assert.equal(controller.stealthCoverView.visible, false, 'cover view parked hidden (still warm)');
  assert.equal(activeTab.view.visible, true, 'browser tab restored immediately');
  assert.deepEqual(win.titleBarOverlays.at(-1), {
    color: '#00000000',
    symbolColor: '#181a1d',
    height: 34,
  }, 'native Windows titleBarOverlay switches to 34px transparent Helium topbar on unlock');
  assert.equal(win.contentView.children.includes(controller.stealthCoverView), false, 'stealth cover detached on single unlock');
  assert.ok(activeTab.view.bounds.y >= 34, 'single unlock clips active view below top bar (never fullscreen y=0)');
  assert.equal(
    activeTab.view.webContents.jsCalls.some((code) => code.includes('__gpt_stealth_blur_veil__')),
    false,
    '0ms GPT -> browser switch does not inject blur veil'
  );

  // Toggle BACK into ChatGPT cover from inside a browser tab via Ctrl+Alt (instant 0ms, no blur)
  const blurCallsBefore = controller.stealthCoverView.webContents.jsCalls.length;
  let tabPrevented = false;
  activeTab.view.webContents.emit(
    'before-input-event',
    { preventDefault: () => { tabPrevented = true; } },
    { type: 'keyDown', control: true, key: 'Alt', code: 'AltLeft' }
  );
  assert.equal(tabPrevented, true, 'Ctrl+Alt inside browser tab handled');
  assert.equal(controller.stealthCover, true, 'Ctrl+Alt inside browser tab flips straight back to ChatGPT cover');
  assert.equal(activeTab.view.visible, false, 'browser tab hidden again under cover');
  assert.equal(controller.stealthCoverView.webContents.jsCalls.length, blurCallsBefore, 'instant 0ms switch injects no blur animation');

  // Toggle back to browser via Ctrl+Win on cover view, then back to GPT via Ctrl+Win on shell
  controller.stealthCoverView.webContents.emit(
    'before-input-event',
    { preventDefault: () => {} },
    { type: 'keyDown', control: true, key: 'Meta', code: 'MetaLeft' }
  );
  assert.equal(controller.stealthCover, false, 'Ctrl+Win exits cover');
  win.webContents.emit(
    'before-input-event',
    { preventDefault: () => {} },
    { type: 'keyDown', control: true, key: 'Meta', code: 'MetaLeft' }
  );
  assert.equal(controller.stealthCover, true, 'Ctrl+Win on browser shell toggles back to GPT');
  controller.exitStealthCover('shortcut');

  // 3. Minimize (-) and Close (x) both minimize to tray AND engage ChatGPT stealth cover
  controller.minimize();
  assert.equal(controller.stealthCover, true, 'minimize button engages stealth cover');
  assert.equal(win._visible, false, 'minimize button hides window to tray');
  assert.equal(trayHides[trayHides.length - 1], 'minimize');

  // Restore from tray -> stays in ChatGPT cover
  win.show();
  win.focus();
  assert.equal(controller.stealthCover, true, 'restored from tray stays in ChatGPT cover');

  // Unlock with Ctrl+Win on shell webContents
  win.webContents.emit(
    'before-input-event',
    { preventDefault: () => {} },
    { type: 'keyDown', control: true, key: 'Meta', code: 'MetaLeft' }
  );
  assert.equal(controller.stealthCover, false, 'Ctrl+Win unlocks back to full browser');

  // Click close (x) -> minimizes to tray instead of closing
  controller.close();
  assert.equal(controller.closed, false, 'close button hides to tray instead of destroying window');
  assert.equal(controller.stealthCover, true, 'close button engages stealth cover');
  assert.equal(win._visible, false, 'close button hides window to tray');
  assert.equal(trayHides[trayHides.length - 1], 'close');

  // OS close event while not quitting -> prevented and hidden to tray
  win.show();
  win.close();
  assert.equal(controller.closed, false, 'OS close event hidden to tray when not quitting');
  assert.equal(win._visible, false);

  // AppController lock-screen + restoreFromTray (must mask opacity across show() so DWM never flashes stale webpage)
  const fakeApp = Object.create(AppController.prototype);
  fakeApp.windows = new Map([[controller.id, controller]]);
  fakeApp.quitting = false;
  win.opacityAtShow.length = 0;
  fakeApp.restoreFromTray();
  assert.equal(win._visible, true, 'restoreFromTray shows window');
  assert.equal(controller.stealthCover, true, 'restoreFromTray keeps ChatGPT cover active');
  assert.ok(win.opacityAtShow.length >= 1 && win.opacityAtShow[0] > 0 && win.opacityAtShow[0] < 0.02, 'window is masked at 1/255 alpha during show() to prevent stale DWM webpage flash');
  assert.equal(win.contentView.children.at(-1), controller.stealthCoverView, 'ChatGPT cover view is topmost child before reveal');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(win._opacity, 1, 'opacity restores to 1 after paint');

  // Unlock, then trigger lock-screen
  controller.exitStealthCover('shortcut');
  assert.equal(controller.stealthCover, false);
  assert.equal(fakeApp.enterStealthCoverAll('lock-screen'), 1);
  assert.equal(controller.stealthCover, true, 'screen lock activates ChatGPT cover');

  // Real quit path closes cleanly
  quitting = true;
  controller.close();
  assert.equal(controller.closed, true, 'quitting closes window cleanly');

  // 4. Tray Quit saves all open tabs + cleanExit and fresh launch restores them under ChatGPT cover
  const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatgpt-session-restore-'));
  try {
    const storePath = path.join(sessionDir, 'data.json');
    const store1 = new Store({ filePath: storePath });
    store1.load();
    assert.equal(store1.getSettings().general.continueWhereLeftOff, true, 'tab restore enabled by default');

    const fakeSession = {
      defaultSession: {},
      fromPartition: () => ({}),
      getNormalSession: () => ({}),
      acquirePrivateSession: () => ({}),
      normalPartition: 'persist:main',
      privatePartition: 'private-main',
    };
    const app1 = new AppController({
      app: { quit() {} },
      store: store1,
      sessionManager: fakeSession,
      createBrowserWindow: () => makeFakeBrowserWindow(),
      createRemoteView: () => new MockView(),
      normalizeUrl: (u) => u,
      stealthEnabled: true,
      trayEnabled: true,
    });
    const w1 = app1.createWindow({ mode: 'normal', ensureInitialTab: false });
    w1.exitStealthCover('shortcut');
    w1.createTab('https://example.com/first', true);
    w1.createTab('https://example.com/second', true);
    w1.hideToTray('close');
    // Simulate Tray -> Quit ChatGPT (beginQuit before closing windows)
    app1.beginQuit();
    w1.close();
    assert.equal(w1.closed, true, 'window closes on quit');

    // Fresh store & AppController launch
    const store2 = new Store({ filePath: storePath });
    store2.load();
    const saved = store2.getSessionRestore();
    assert.equal(saved.cleanExit, true, 'clean quit marked cleanExit=true');
    assert.deepEqual(
      saved.windows[0].tabs.map((t) => t.url),
      ['https://example.com/first', 'https://example.com/second'],
      'all tabs saved across tray quit'
    );

    const app2 = new AppController({
      app: { quit() {} },
      store: store2,
      sessionManager: fakeSession,
      createBrowserWindow: () => makeFakeBrowserWindow(),
      createRemoteView: () => new MockView(),
      normalizeUrl: (u) => u,
      stealthEnabled: true,
      trayEnabled: true,
    });
    const w2 = app2.createWindow({ mode: 'normal', ensureInitialTab: false });
    const restored = restoreNormalSession(app2, w2);
    assert.equal(restored.restored, true, 'previous tabs restored automatically on reopen');
    assert.deepEqual(
      w2.tabs.getState().tabs.map((t) => t.url),
      ['https://example.com/first', 'https://example.com/second'],
      'restored tabs match pre-quit tabs'
    );
    assert.equal(w2.stealthCover, true, 'reopened app stays in ChatGPT cover while tabs restore underneath');
    assert.equal(w2.tabs.getActive().view.visible, false, 'restored active tab stays hidden under ChatGPT cover');
    w2.exitStealthCover('shortcut');
    assert.equal(w2.tabs.getActive().url, 'https://example.com/second', 'active tab preserved after unlock');
    assert.equal(w2.tabs.getActive().view.visible, true, 'restored active tab shown on unlock');
    app2.beginQuit();
    w2.close();
  } finally {
    try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch {}
  }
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
      res.end('<!doctype html><html><head><title>ChatGPT</title></head><body><h1>ChatGPT Cover</h1></body></html>');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Set-Cookie': 'auth_token=keep_me_signed_in; Path=/; SameSite=Lax',
    });
    res.end('<!doctype html><html><head><title>Work Tab</title></head><body><h1>Work Tab</h1></body></html>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatgpt-stealth-live-'));
  const electronExe = require('electron');
  const scriptPath = path.join(tempDir, 'probe.cjs');
  const repoRoot = path.resolve(__dirname, '..');

  // Small Electron main probe that runs the real renderer + WindowController + SessionManager
  fs.writeFileSync(scriptPath, `
const assert = require('node:assert/strict');
const path = require('node:path');
const { app, BrowserWindow, WebContentsView, session, ipcMain } = require('electron');
const { AppController } = require(${JSON.stringify(path.join(repoRoot, 'src/main/app-controller.js'))});
const { SessionManager } = require(${JSON.stringify(path.join(repoRoot, 'src/main/session-manager.js'))});
const { Store } = require(${JSON.stringify(path.join(repoRoot, 'src/main/store.js'))});
const { registerIpc } = require(${JSON.stringify(path.join(repoRoot, 'src/main/ipc.js'))});
const { titleBarOverlayOptions } = require(${JSON.stringify(path.join(repoRoot, 'src/main/window-controller.js'))});

app.setPath('userData', ${JSON.stringify(path.join(tempDir, 'ud'))});
app.whenReady().then(async () => {
  const store = new Store({ filePath: path.join(app.getPath('userData'), 'data.json') });
  store.load();
  const sessionManager = new SessionManager({ sessionModule: session });
  const useNativeTitleBar = process.platform === 'win32';
  const createBrowserWindow = () => new BrowserWindow({
    x: -32000,
    y: -32000,
    width: 1100,
    height: 760,
    ...(useNativeTitleBar
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: titleBarOverlayOptions({ stealthCover: true, dark: false, active: true }),
        }
      : { frame: false }),
    show: false,
    skipTaskbar: true,
    webPreferences: {
      preload: ${JSON.stringify(path.join(repoRoot, 'src/preload.js'))},
      additionalArguments: useNativeTitleBar ? ['--gemini-stealth-start', '--gemini-native-titlebar'] : ['--gemini-stealth-start'],
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });
  const createRemoteView = ({ sessionPartition, stealthCover = false }) => new WebContentsView({
    webPreferences: {
      preload: stealthCover
        ? ${JSON.stringify(path.join(repoRoot, 'src/stealth-preload.js'))}
        : ${JSON.stringify(path.join(repoRoot, 'src/password-preload.js'))},
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      partition: sessionPartition,
    },
  });
  const controller = new AppController({
    app,
    store,
    sessionManager,
    createBrowserWindow,
    createRemoteView,
    normalizeUrl: (u) => u,
    stealthEnabled: true,
    stealthCoverUrl: ${JSON.stringify(`${baseUrl}/gpt`)},
    trayEnabled: true,
  });
  registerIpc({ ipcMain, appController: controller });
  const winCtrl = controller.createWindow({ mode: 'normal', ensureInitialTab: false });
  await new Promise((r) => winCtrl.browserWindow.webContents.once('did-finish-load', r));
  winCtrl.createTab(${JSON.stringify(`${baseUrl}/work`)}, true);
  await new Promise((r) => setTimeout(r, 700));

  // Verify app starts directly in ChatGPT stealth cover on launch with 32px top bar and Windows native controls
  const startupUi = await winCtrl.browserWindow.webContents.executeJavaScript(\`(() => {
    const bar = document.querySelector('#stealth-bar');
    const barRect = bar.getBoundingClientRect();
    const controls = bar.querySelector('.window-controls');
    return {
      stealthClass: document.body.classList.contains('stealth-cover'),
      nativeClass: document.body.classList.contains('native-titlebar'),
      headerDisplay: getComputedStyle(document.querySelector('header')).display,
      barDisplay: getComputedStyle(bar).display,
      barHidden: bar.hidden,
      barHeight: Math.round(barRect.height),
      barTitle: bar.querySelector('.stealth-title')?.textContent?.trim(),
      customBtnDisplay: getComputedStyle(document.querySelector('#stealth-close')).display,
      controlsWidth: Math.round(controls.getBoundingClientRect().width),
    };
  })()\`);
  assert.equal(startupUi.stealthClass, true, 'starts in stealth-cover on app launch');
  assert.equal(startupUi.headerDisplay, 'none', 'browser chrome hidden on app launch');
  assert.equal(startupUi.barHidden, false, 'stealth top bar visible on app launch');
  assert.equal(startupUi.barDisplay, 'flex', 'stealth top bar rendered as flex row');
  assert.equal(startupUi.barHeight, 32, 'stealth top bar is 32px tall');
  assert.equal(startupUi.barTitle, 'ChatGPT', 'stealth top bar displays ChatGPT title');
  if (useNativeTitleBar) {
    assert.equal(startupUi.nativeClass, true, 'native-titlebar class enabled on Windows');
    assert.equal(startupUi.customBtnDisplay, 'none', 'custom SVG caption buttons hidden when native Windows controls are active');
    assert.ok(startupUi.controlsWidth >= 130, 'native Windows caption button region reserved');
  }
  assert.equal(winCtrl.stealthCoverView.getBounds().y, 32, 'ChatGPT cover starts below 32px top bar');
  const startupCoverInfo = await winCtrl.stealthCoverView.webContents.executeJavaScript(\`(() => ({
    title: document.title,
    hasInjectedControls: Boolean(document.getElementById('__chatgpt_win_controls__')),
  }))()\`);
  assert.equal(startupCoverInfo.title, 'ChatGPT', 'ChatGPT cover loaded immediately on launch');
  assert.equal(startupCoverInfo.hasInjectedControls, false, 'no fake injected DOM controls inside ChatGPT page');

  // Verify stealth page dark theme syncs to stealth top bar
  await winCtrl.stealthCoverView.webContents.executeJavaScript(\`document.documentElement.classList.add('dark')\`);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(winCtrl.stealthDark, true, 'stealth cover dark class synced to WindowController');
  const darkBarBg = await winCtrl.browserWindow.webContents.executeJavaScript(\`getComputedStyle(document.querySelector('#stealth-bar')).backgroundColor\`);
  assert.equal(darkBarBg, 'rgb(33, 33, 33)', 'stealth top bar matches dark ChatGPT background (#212121)');

  // Verify body-only StyleX-style pure-black background (no html.dark class) syncs exact color to stealth top bar
  await winCtrl.stealthCoverView.webContents.executeJavaScript(\`(() => { document.documentElement.classList.remove('dark'); document.body.style.backgroundColor = 'rgb(0, 0, 0)'; })()\`);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(winCtrl.stealthDark, true, 'body dark background synced to WindowController without html.dark');
  assert.equal(winCtrl.stealthBg, '#000000', 'exact black stealth background synced');
  const blackBarBg = await winCtrl.browserWindow.webContents.executeJavaScript(\`getComputedStyle(document.querySelector('#stealth-bar')).backgroundColor\`);
  assert.equal(blackBarBg, 'rgb(0, 0, 0)', 'stealth top bar matches pure black ChatGPT background (#000000)');

  // Verify switching body back to light white updates stealth top bar back to light
  await winCtrl.stealthCoverView.webContents.executeJavaScript(\`document.body.style.backgroundColor = 'rgb(255, 255, 255)'\`);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(winCtrl.stealthDark, false, 'body light background synced back to light');
  assert.equal(winCtrl.stealthBg, '#ffffff', 'exact white stealth background synced');
  const lightBarBg = await winCtrl.browserWindow.webContents.executeJavaScript(\`getComputedStyle(document.querySelector('#stealth-bar')).backgroundColor\`);
  assert.equal(lightBarBg, 'rgb(255, 255, 255)', 'stealth top bar returns to white (#ffffff)');

  // Unlock with Ctrl+Alt to inspect normal browser UI + Windows native caption overlay reservation
  winCtrl.exitStealthCover('shortcut');
  await new Promise((r) => setTimeout(r, 250));

  const normalUi = await winCtrl.browserWindow.webContents.executeJavaScript(\`(() => {
    const trafficCount = document.querySelectorAll('.traffic').length;
    const controls = document.querySelector('#win-controls-toolbar');
    const controlsRect = controls.getBoundingClientRect();
    const closeDisplay = getComputedStyle(document.querySelector('#close-window')).display;
    const stealthHidden = document.querySelector('#stealth-bar').hidden;
    const topRect = document.querySelector('#top-container').getBoundingClientRect();
    const sideRect = document.querySelector('#vertical-sidebar').getBoundingClientRect();
    return {
      trafficCount,
      controlsWidth: Math.round(controlsRect.width),
      rightAligned: controlsRect.right >= window.innerWidth - 2 && controlsRect.left > window.innerWidth / 2,
      closeDisplay,
      stealthHidden,
      topHeight: Math.round(topRect.height),
      sideWidth: Math.round(sideRect.width),
    };
  })()\`);
  assert.equal(normalUi.trafficCount, 0, 'macOS traffic-light buttons removed');
  assert.equal(normalUi.rightAligned, true, 'caption control area sits top right');
  assert.ok(normalUi.controlsWidth >= 130, 'caption control area reserves width for native Windows buttons');
  assert.ok(normalUi.topHeight >= 34, 'Helium top bar visible immediately on first unstealth');
  assert.ok(normalUi.sideWidth >= 150, 'Helium vertical sidebar visible immediately on first unstealth');
  const firstUnlockBounds = winCtrl.tabs.getActive().view.getBounds();
  assert.ok(firstUnlockBounds.y >= 34, 'first Ctrl+Alt unstealth clips remote view below top bar (never fullscreen)');
  assert.ok(firstUnlockBounds.x >= 150, 'first Ctrl+Alt unstealth preserves vertical sidebar inset');
  assert.equal(winCtrl.browserWindow.contentView.children.includes(winCtrl.stealthCoverView), false, 'stealth cover detached from contentView on first unstealth');
  assert.equal(winCtrl.stealthCoverView.getVisible(), false, 'stealth cover hidden on first unstealth');
  if (useNativeTitleBar) {
    assert.equal(normalUi.closeDisplay, 'none', 'browser tabstrip uses Windows native caption buttons instead of custom SVGs');
  }
  assert.equal(normalUi.stealthHidden, true);

  // Verify sign-in cookie exists on persist:main
  const cookiesBefore = await sessionManager.getNormalSession().cookies.get({ url: ${JSON.stringify(baseUrl)} });
  assert.ok(cookiesBefore.some((c) => c.name === 'auth_token' && c.value === 'keep_me_signed_in'), 'session cookie set');

  // Trigger stealth cover (browser -> GPT, 0ms instant switch)
  winCtrl.enterStealthCover('blur');
  await new Promise((r) => setTimeout(r, 250));

  const stealthUi = await winCtrl.browserWindow.webContents.executeJavaScript(\`(() => ({
    bodyHasClass: document.body.classList.contains('stealth-cover'),
    headerDisplay: getComputedStyle(document.querySelector('header')).display,
    barDisplay: getComputedStyle(document.querySelector('#stealth-bar')).display,
    barHidden: document.querySelector('#stealth-bar').hidden,
  }))()\`);
  assert.equal(stealthUi.bodyHasClass, true, 'stealth-cover class active');
  assert.equal(stealthUi.headerDisplay, 'none', 'all browser chrome hidden in stealth cover');
  assert.equal(stealthUi.barHidden, false, 'stealth top bar visible in stealth cover');
  assert.equal(stealthUi.barDisplay, 'flex', 'stealth top bar displayed as flex row');
  assert.equal(winCtrl.stealthCoverView.getBounds().y, 32, 'stealth cover view starts below 32px top bar');

  // Minimize hides window to tray and restoreFromTray brings it back cleanly
  winCtrl.minimize();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(winCtrl.hiddenToTray, true, 'minimize hides window to tray');
  controller.restoreFromTray();
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(winCtrl.hiddenToTray, false, 'restoreFromTray brings window back after minimize');
  assert.equal(winCtrl.browserWindow.getOpacity(), 1, 'opacity restores cleanly to 1');

  // Verify cover view loaded GPT page and shares the exact same session cookies
  const coverTitle = await winCtrl.stealthCoverView.webContents.executeJavaScript('document.title');
  assert.equal(coverTitle, 'ChatGPT');
  const cookiesDuring = await sessionManager.getNormalSession().cookies.get({ url: ${JSON.stringify(baseUrl)} });
  assert.ok(cookiesDuring.some((c) => c.name === 'auth_token' && c.value === 'keep_me_signed_in'), 'cookies preserved in stealth cover');

  // Unlock via Ctrl+Alt -> browser UI returns, cookies untouched
  winCtrl.exitStealthCover('shortcut');
  await new Promise((r) => setTimeout(r, 200));
  const afterUnlock = await winCtrl.browserWindow.webContents.executeJavaScript(\`(() => ({
    stealthClass: document.body.classList.contains('stealth-cover'),
    headerDisplay: getComputedStyle(document.querySelector('header')).display,
  }))()\`);
  assert.equal(afterUnlock.stealthClass, false);
  assert.notEqual(afterUnlock.headerDisplay, 'none');

  // Minimize from a normal page, then restoreFromTray -> must mask opacity on show(), paint stealth cover, and reveal at opacity=1
  let opacityAtShow = null;
  winCtrl.browserWindow.once('show', () => { opacityAtShow = winCtrl.browserWindow.getOpacity(); });
  winCtrl.minimize();
  assert.equal(winCtrl.closed, false);
  assert.equal(winCtrl.stealthCover, true);
  assert.equal(winCtrl.browserWindow.getOpacity(), 0, 'hideToTray masks window opacity to 0 before hiding');
  controller.restoreFromTray();
  assert.ok(opacityAtShow !== null && opacityAtShow > 0 && opacityAtShow < 0.02, 'restoreFromTray shows window masked at 1/255 alpha while compositor paints ChatGPT');
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(winCtrl.browserWindow.getOpacity(), 1, 'restoreFromTray restores full opacity after stealth cover paints');
  const postRestoreUi = await winCtrl.browserWindow.webContents.executeJavaScript(\`(() => ({
    stealthClass: document.body.classList.contains('stealth-cover'),
    headerDisplay: getComputedStyle(document.querySelector('header')).display,
  }))()\`);
  assert.equal(postRestoreUi.stealthClass, true, 'shell is in stealth-cover when opacity reaches 1');
  assert.equal(postRestoreUi.headerDisplay, 'none', 'browser chrome hidden when opacity reaches 1');
  assert.equal(winCtrl.tabs.getActive().view.getVisible(), false, 'normal webpage view stays hidden after tray restore');
  assert.equal(winCtrl.stealthCoverView.getVisible(), true, 'ChatGPT cover view is visible after tray restore');
  assert.equal(winCtrl.browserWindow.contentView.children.at(-1), winCtrl.stealthCoverView, 'ChatGPT cover view is topmost child');
  winCtrl.close();
  assert.equal(winCtrl.closed, false);

  // Direct close (x) while in browser mode -> restoreFromTray must paint stealth cover on shell BEFORE setOpacity(1)
  controller.restoreFromTray();
  await new Promise((r) => setTimeout(r, 150));
  winCtrl.exitStealthCover('shortcut');
  await new Promise((r) => setTimeout(r, 350));
  await winCtrl.stealthCoverView.webContents.executeJavaScript(\`document.body.style.backgroundColor = 'rgb(0, 255, 0)'\`);
  await new Promise((r) => setTimeout(r, 120));
  const origSetOpacity = winCtrl.browserWindow.setOpacity.bind(winCtrl.browserWindow);
  let shellRgbAtReveal = null;
  let shellCapturePromise = null;
  winCtrl.browserWindow.setOpacity = (v) => {
    if (v === 1 && !shellCapturePromise) {
      shellCapturePromise = winCtrl.browserWindow.webContents.capturePage().then((img) => {
        const sz = img.getSize();
        const bmp = img.toBitmap();
        const i = (Math.floor(sz.height * 0.015) * sz.width + Math.floor(sz.width * 0.5)) * 4;
        shellRgbAtReveal = [bmp[i + 2], bmp[i + 1], bmp[i]];
      });
    }
    origSetOpacity(v);
  };
  winCtrl.browserWindow.close();
  assert.equal(winCtrl.closed, false, 'direct browser-mode close hides to tray');
  assert.equal(winCtrl.hiddenToTray, true);
  assert.equal(winCtrl.browserWindow.getOpacity(), 0);
  await new Promise((r) => setTimeout(r, 400));
  controller.restoreFromTray();
  for (let i = 0; i < 30; i++) {
    if (winCtrl.browserWindow.getOpacity() === 1) break;
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.equal(winCtrl.browserWindow.getOpacity(), 1, 'direct-close tray restore reaches full opacity');
  if (shellCapturePromise) await shellCapturePromise;
  winCtrl.browserWindow.setOpacity = origSetOpacity;
  assert.ok(shellRgbAtReveal && shellRgbAtReveal[1] > 200 && shellRgbAtReveal[0] < 40 && shellRgbAtReveal[2] < 40,
    'shell has already painted stealth cover (green) at exact moment setOpacity(1) fires after direct browser-mode close; got ' + JSON.stringify(shellRgbAtReveal));

  const cookiesAfter = await sessionManager.getNormalSession().cookies.get({ url: ${JSON.stringify(baseUrl)} });
  assert.ok(cookiesAfter.some((c) => c.name === 'auth_token' && c.value === 'keep_me_signed_in'), 'cookies preserved after tray cycles');

  controller.quitting = true;
  console.log('LIVE_STEALTH_OK');
  app.quit();
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
`);

  let stdout = '';
  let stderr = '';
  const childEnv = { ...process.env, GEMINI_HEADLESS: '1', GEMINI_STEALTH_TEST: '1' };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  const child = spawn(electronExe, [scriptPath], {
    env: childEnv,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { stdout += d.toString(); });
  child.stderr.on('data', (d) => { stderr += d.toString(); });

  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => { killChildProcess(child); resolve(124); }, 25000);
    child.once('exit', (exitCode) => { clearTimeout(timer); resolve(exitCode); });
  });

  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  try { fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}

  assert.equal(code, 0, `Live Electron stealth probe failed (code=${code}): ${stderr || stdout}`);
  assert.match(stdout, /LIVE_STEALTH_OK/);
}

(async () => {
  await runUnitTests();
  await runLiveElectronCheck();
  console.log('PASS: ChatGPT 32px top bar, Windows native titleBarOverlay (- □ ×), 0ms stealth toggle, tray restore masking, and sign-in cookie preservation.');
})();
