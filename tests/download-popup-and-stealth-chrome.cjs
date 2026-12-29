'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const { OverlayController } = require('../src/main/overlay-controller.js');
const {
  WindowController,
  isTypingKeyInput,
  WM_KEYDOWN,
  WM_KEYUP,
  WM_SYSKEYDOWN,
  WM_SYSKEYUP,
  VK_CONTROL,
  VK_MENU,
} = require('../src/main/window-controller.js');

class MockWebContents extends EventEmitter {
  constructor(url = 'about:blank') {
    super();
    this.id = Math.floor(Math.random() * 1e6);
    this.url = url;
    this.title = 'Example';
    this.destroyed = false;
    this.focused = 0;
    this.sent = [];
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
  setWindowOpenHandler() {}
  stop() {}
  invalidate() {}
  close() {}
  destroy() { this.destroyed = true; }
  executeJavaScript() { return Promise.resolve(true); }
  loadURL(url) { this.url = url; return Promise.resolve(); }
  loadFile() { return Promise.resolve(); }
  send(ch, payload) { this.sent.push({ ch, payload }); }
  focus() { this.focused += 1; }
}

class MockView {
  constructor(url = 'about:blank') {
    this.webContents = new MockWebContents(url);
    this.bounds = null;
    this.visible = false;
  }
  setBounds(b) { this.bounds = b; }
  getBounds() { return this.bounds; }
  setVisible(v) { this.visible = Boolean(v); }
  getVisible() { return this.visible; }
}

function makeFakeWindow() {
  const wc = new MockWebContents('file:///index.html');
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
  win._focused = true;
  win._visible = true;
  win._opacity = 1;
  win._hooks = new Map();
  win.hookWindowMessage = (msg, fn) => { win._hooks.set(msg, fn); };
  win.emitWinMsg = (msg, vk, lp = 0) => {
    const fn = win._hooks.get(msg);
    if (!fn) return;
    const wb = Buffer.alloc(8); wb.writeUInt32LE(vk >>> 0, 0);
    const lb = Buffer.alloc(8); lb.writeUInt32LE(lp >>> 0, 0);
    fn(wb, lb);
  };
  win.getContentSize = () => [1280, 800];
  win.getBounds = () => ({ x: 0, y: 0, width: 1280, height: 800 });
  win.isFocused = () => win._focused;
  win.isVisible = () => win._visible;
  win.isMinimized = () => false;
  win.isMaximized = () => false;
  win.isFullScreen = () => false;
  win.isDestroyed = () => false;
  win.getOpacity = () => win._opacity;
  win.setOpacity = (v) => { win._opacity = v; };
  win.setTitle = () => {};
  win.setTitleBarOverlay = () => {};
  win.loadFile = () => Promise.resolve();
  win.close = () => { win.emit('closed'); };
  return win;
}

async function runUnitTests() {
  // 1. Typing key detection excludes bare modifier/lock keys and accepts real typing keys
  assert.equal(isTypingKeyInput({ type: 'keyDown', key: 'a' }), true);
  assert.equal(isTypingKeyInput({ type: 'keyDown', key: ' ' }), true);
  assert.equal(isTypingKeyInput({ type: 'keyDown', key: 'Backspace' }), true);
  assert.equal(isTypingKeyInput({ type: 'keyDown', key: 'Enter' }), true);
  assert.equal(isTypingKeyInput({ type: 'keyDown', key: 'Shift' }), false);
  assert.equal(isTypingKeyInput({ type: 'keyDown', key: 'Control' }), false);
  assert.equal(isTypingKeyInput({ type: 'keyDown', key: 'Alt' }), false);
  assert.equal(isTypingKeyInput({ type: 'keyDown', key: 'Meta' }), false);
  assert.equal(isTypingKeyInput({ type: 'keyUp', key: 'a' }), false);

  // 2. OverlayController routes Ctrl+Alt before-input-event to WindowController stealth toggle
  const win = makeFakeWindow();
  let controller = null;
  const overlay = new OverlayController({
    ownerId: 'w1',
    container: win.contentView,
    createView: () => new MockView('file:///overlay.html'),
    overlayUrl: 'file:///overlay.html',
    getViewport: () => ({ width: 1280, height: 800 }),
    onBeforeInput: (e, i) => controller?.handleBeforeInputStealth?.(e, i),
  });
  controller = new WindowController({
    id: 'w1',
    browserWindow: win,
    overlayController: overlay,
    viewFactory: () => new MockView(),
    normalizeUrl: (u) => u,
    stealthEnabled: true,
    startInStealthCover: false,
    stealthCoverUrl: 'https://chatgpt.com/',
  });
  controller.createTab('https://example.com', true);
  const tab = controller.tabs.getActive();

  overlay.show({ surfaceType: 'menu', payload: { items: [{ label: 'Reload', action: 'reload' }] }, bounds: { x: 100, y: 100, width: 1, height: 1 } });
  assert.equal(overlay.open, true);
  assert.equal(controller.stealthCover, false);

  let ovPrevented = false;
  overlay.view.webContents.emit(
    'before-input-event',
    { preventDefault: () => { ovPrevented = true; } },
    { type: 'keyDown', control: true, key: 'Alt', code: 'AltLeft' },
  );
  assert.equal(ovPrevented, true, 'Ctrl+Alt while overlay is focused is handled');
  assert.equal(controller.stealthCover, true, 'Ctrl+Alt from overlay enters stealth cover');
  assert.equal(overlay.open, false, 'entering stealth cover dismisses active overlay');

  // Exit stealth back to browser
  controller.exitStealthCover('shortcut');
  assert.equal(controller.stealthCover, false);

  // 3. Downloads bubble in panel mode: never steals focus; typing or mouseDown in tab dismisses it without preventing input
  const overlayFocusBefore = overlay.view.webContents.focused;
  overlay.show({
    surfaceType: 'html-mirror',
    payload: {
      html: '<div id="downloads-bubble" class="h-bubble"></div>',
      boundsMode: 'panel',
      hasDownloadsBubble: true,
      dismissDownloadsOnly: true,
    },
    bounds: { x: 920, y: 36, width: 340, height: 220 },
    focus: false,
  });
  overlay.handleReady();
  overlay.handlePainted(overlay.state.version);
  assert.equal(overlay.open, true);
  assert.equal(overlay.state.boundsMode, 'panel');
  assert.equal(overlay.state.focus, false);
  assert.equal(overlay.view.webContents.focused, overlayFocusBefore, 'downloads bubble never focuses overlay view');

  // Bare Shift does NOT dismiss downloads bubble
  let shiftPrevented = false;
  tab.view.webContents.emit(
    'before-input-event',
    { preventDefault: () => { shiftPrevented = true; } },
    { type: 'keyDown', key: 'Shift', code: 'ShiftLeft' },
  );
  assert.equal(shiftPrevented, false);
  assert.equal(overlay.open, true, 'bare modifier key does not dismiss downloads bubble');

  // Typing 'a' dismisses downloads bubble without preventing input (deferred via setImmediate so keystroke delivers first)
  let typePrevented = false;
  tab.view.webContents.emit(
    'before-input-event',
    { preventDefault: () => { typePrevented = true; } },
    { type: 'keyDown', key: 'a', code: 'KeyA' },
  );
  assert.equal(typePrevented, false, 'typing keystroke passes straight through to webpage');
  await new Promise((r) => setImmediate(r));
  assert.equal(overlay.open, false, 'typing dismisses downloads bubble overlay immediately');

  // Re-open downloads bubble alongside another panel (dismissDownloadsOnly=false) -> sends targeted IPC instead of nuking overlay
  win.webContents.sent.length = 0;
  overlay.show({
    surfaceType: 'html-mirror',
    payload: {
      html: '<div id="find-bar"></div><div id="downloads-bubble"></div>',
      boundsMode: 'panel',
      hasDownloadsBubble: true,
      dismissDownloadsOnly: false,
    },
    bounds: { x: 900, y: 36, width: 360, height: 260 },
    focus: false,
  });
  tab.view.webContents.emit('input-event', {}, { type: 'mouseDown' });
  await new Promise((r) => setImmediate(r));
  assert.equal(overlay.open, true, 'shared overlay stays open while targeted dismiss IPC closes only downloads bubble');
  assert.ok(win.webContents.sent.some((m) => m.ch === 'shell:dismiss-downloads-bubble'), 'shell receives targeted downloads bubble dismiss');
  overlay.dismiss();

  // Re-open sole downloads bubble -> mouseDown in remote tab dismisses it cleanly
  overlay.show({
    surfaceType: 'html-mirror',
    payload: { html: '<div id="downloads-bubble"></div>', boundsMode: 'panel', hasDownloadsBubble: true, dismissDownloadsOnly: true },
    bounds: { x: 920, y: 36, width: 340, height: 220 },
    focus: false,
  });
  tab.view.webContents.emit('input-event', {}, { type: 'mouseDown' });
  await new Promise((r) => setImmediate(r));
  assert.equal(overlay.open, false, 'clicking webpage dismisses sole downloads bubble');

  // 4. Win32 HWND WM_KEYDOWN / WM_SYSKEYDOWN fallback toggles stealth when no WebContents received before-input-event
  if (process.platform === 'win32') {
    assert.equal(win._hooks.has(WM_KEYDOWN), true);
    assert.equal(win._hooks.has(WM_SYSKEYDOWN), true);

    // Wait past dedup window from earlier before-input-event test
    await new Promise((r) => setTimeout(r, 140));
    assert.equal(controller.stealthCover, false);

    // Simulate Ctrl then Alt arriving at HWND (no webContents before-input-event)
    win.emitWinMsg(WM_KEYDOWN, VK_CONTROL, 0x001D0001);
    win.emitWinMsg(WM_KEYDOWN, VK_MENU, 0x00380001);
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(controller.stealthCover, true, 'Win32 Ctrl+Alt toggles stealth cover when chrome/drag region has focus');

    // Auto-repeat while held must NOT double-toggle
    win.emitWinMsg(WM_KEYDOWN, VK_MENU, 0x40380001);
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(controller.stealthCover, true, 'Win32 auto-repeat does not double-toggle');

    win.emitWinMsg(WM_KEYUP, VK_MENU, 0xC0380001);
    win.emitWinMsg(WM_KEYUP, VK_CONTROL, 0xC01D0001);

    // Simulate Alt first (WM_SYSKEYDOWN) then Ctrl -> unlocks back to browser
    win.emitWinMsg(WM_SYSKEYDOWN, VK_MENU, 0x20380001);
    win.emitWinMsg(WM_KEYDOWN, VK_CONTROL, 0x201D0001);
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(controller.stealthCover, false, 'Win32 Alt+Ctrl unlocks back to browser');
    win.emitWinMsg(WM_KEYUP, VK_CONTROL, 0xC01D0001);
    win.emitWinMsg(WM_SYSKEYUP, VK_MENU, 0xC0380001);

    // When BOTH Win32 WM_KEYDOWN and before-input-event fire for the same press, must toggle ONCE (not twice!)
    await new Promise((r) => setTimeout(r, 140));
    win.emitWinMsg(WM_KEYDOWN, VK_CONTROL, 0x001D0001);
    win.emitWinMsg(WM_KEYDOWN, VK_MENU, 0x00380001);
    win.webContents.emit('before-input-event', { preventDefault: () => {} }, { type: 'keyDown', control: true, key: 'Alt', code: 'AltLeft' });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(controller.stealthCover, true, 'Win32 + before-input-event deduplicates to a single toggle');
    win.emitWinMsg(WM_KEYUP, VK_MENU, 0xC0380001);
    win.emitWinMsg(WM_KEYUP, VK_CONTROL, 0xC01D0001);

    // Synthetic AltGr (Ctrl + extended AltRight within 15ms) must NOT trigger Win32 fallback
    controller.exitStealthCover('shortcut');
    await new Promise((r) => setTimeout(r, 140));
    win.emitWinMsg(WM_KEYDOWN, VK_CONTROL, 0x001D0001);
    win.emitWinMsg(WM_KEYDOWN, VK_MENU, 0x01380001);
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(controller.stealthCover, false, 'synthetic AltGr does not trigger Win32 stealth fallback');
    win.emitWinMsg(WM_KEYUP, VK_MENU, 0xC1380001);
    win.emitWinMsg(WM_KEYUP, VK_CONTROL, 0xC01D0001);
  }

  controller.finalizeClose();
}

function killChildProcess(child) {
  if (!child || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill('SIGKILL');
    }
  } catch {}
}

async function runLiveElectronCheck() {
  const electronExe = require('electron');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-dl-stealth-'));
  const dlDir = path.join(tempDir, 'downloads');
  fs.mkdirSync(dlDir, { recursive: true });

  const server = http.createServer((req, res) => {
    if (req.url === '/file.txt') {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="sample.txt"',
      });
      res.end('hello download content');
      return;
    }
    if (req.url === '/stealth') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body style="background:#fff"><h1>Cover</h1></body></html>');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><body><input id="editor" type="text" autofocus /><a id="dl" href="/file.txt">dl</a><script>window.__keys=[];document.getElementById("editor").addEventListener("keydown",(e)=>window.__keys.push(e.key));</script></body></html>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const scriptPath = path.join(tempDir, 'live-probe.cjs');
  fs.writeFileSync(scriptPath, `
const assert = require('node:assert/strict');
const path = require('node:path');
const { app, BrowserWindow, WebContentsView, ipcMain, session, Menu } = require('electron');
const repoRoot = ${JSON.stringify(path.resolve(__dirname, '..'))};
const { AppController } = require(path.join(repoRoot, 'src/main/app-controller.js'));
const { SessionManager } = require(path.join(repoRoot, 'src/main/session-manager.js'));
const { Store } = require(path.join(repoRoot, 'src/main/store.js'));
const { DownloadManager } = require(path.join(repoRoot, 'src/main/download-manager.js'));
const { registerIpc } = require(path.join(repoRoot, 'src/main/ipc.js'));

app.setPath('userData', ${JSON.stringify(path.join(tempDir, 'userData'))});
app.whenReady().then(async () => {
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  const store = new Store({ filePath: ${JSON.stringify(path.join(tempDir, 'data.json'))} });
  store.load();
  const dlMgr = new DownloadManager({
    store,
    downloadDirectory: ${JSON.stringify(dlDir)},
    onState: () => { for (const c of controller.windows.values()) controller.emitState(c, { immediate: true }); },
  });
  const sessionManager = new SessionManager({
    sessionModule: session,
    createDownloadManager: () => dlMgr,
  });
  const controller = new AppController({
    app, store, sessionManager,
    createBrowserWindow: () => {
      const bw = new BrowserWindow({
        x: -32000, y: -32000, width: 1200, height: 800, show: false, opacity: 0,
        titleBarStyle: process.platform === 'win32' ? 'hidden' : undefined,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(repoRoot, 'src/preload.js') },
      });
      if (process.platform === 'win32') bw.setMenu(null);
      return bw;
    },
    createRemoteView: ({ sessionPartition }) => new WebContentsView({
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, partition: sessionPartition },
    }),
    createOverlayView: () => {
      const v = new WebContentsView({
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(repoRoot, 'src/preload.js'), additionalArguments: ['--gemini-overlay'] },
      });
      v.setBackgroundColor('#00000000');
      return v;
    },
    overlayUrl: path.join(repoRoot, 'src/renderer/overlay.html'),
    normalizeUrl: (u) => u,
    downloadManagers: { normal: dlMgr, private: null },
    stealthEnabled: true,
    stealthCoverUrl: ${JSON.stringify(baseUrl + '/stealth')},
  });
  registerIpc({ ipcMain, appController: controller });

  const winCtrl = controller.createWindow({ mode: 'normal', ensureInitialTab: false, deferShow: true });
  await winCtrl.shellReadyPromise;
  winCtrl.browserWindow.showInactive();
  await new Promise((r) => setTimeout(r, 150));

  // Exit startup stealth cover and open test webpage with focused text input
  winCtrl.exitStealthCover('shortcut');
  const tabId = winCtrl.createTab(${JSON.stringify(baseUrl + '/page')}, true);
  const tab = winCtrl.tabs.getTab(tabId);
  await new Promise((resolve) => {
    if (!tab.loading && tab.view?.webContents?.getURL?.().includes('/page')) return resolve();
    tab.view.webContents.once('did-finish-load', resolve);
  });
  await new Promise((r) => setTimeout(r, 150));
  tab.view.webContents.focus();
  await tab.view.webContents.executeJavaScript('const el = document.getElementById("editor"); el.value = "hi"; el.focus(); el.setSelectionRange(2, 2);');

  // Trigger a real download and wait for #downloads-bubble to auto-open and reveal
  tab.view.webContents.downloadURL(${JSON.stringify(baseUrl + '/file.txt')});
  for (let i = 0; i < 80; i++) {
    if (winCtrl.overlay.open && winCtrl.overlay.loaded && winCtrl.overlay.view?.getVisible?.() && winCtrl.overlay.state?.payload?.hasDownloadsBubble) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(winCtrl.overlay.open, true, 'downloads bubble mirrored into overlay after download completes');
  assert.equal(winCtrl.overlay.view?.getVisible?.(), true, 'downloads bubble overlay revealed');
  assert.equal(winCtrl.overlay.state.boundsMode, 'panel', 'downloads bubble uses compact panel bounds (does not cover page)');
  assert.equal(winCtrl.overlay.state.focus, false, 'downloads bubble opens with focus:false');
  const b = winCtrl.overlay.state.bounds;
  assert.ok(b.width < 520 && b.height < 520, 'downloads bubble panel stays small: ' + JSON.stringify(b));
  assert.equal(winCtrl.overlay.view.webContents.isFocused(), false, 'overlay view did not steal focus from webpage');
  assert.equal(tab.view.webContents.isFocused(), true, 'webpage view kept focus while downloads bubble appeared');
  const beforeType = await tab.view.webContents.executeJavaScript('({ hasFocus: document.hasFocus(), ae: document.activeElement && document.activeElement.id })');
  assert.equal(beforeType.ae, 'editor', 'text cursor stayed inside #editor');

  // Keep typing in the webpage -> downloads bubble disappears without preventing the keystroke or losing focus
  let typeEventPrevented = null;
  const origBeforeInput = tab.view.webContents.listeners('before-input-event').slice();
  tab.view.webContents.removeAllListeners('before-input-event');
  tab.view.webContents.on('before-input-event', (ev, input) => {
    let prevented = false;
    const origPrevent = ev.preventDefault.bind(ev);
    ev.preventDefault = () => { prevented = true; return origPrevent(); };
    for (const fn of origBeforeInput) fn(ev, input);
    if (input.type === 'keyDown' && String(input.key || '').toLowerCase() === 'x') typeEventPrevented = prevented;
  });
  tab.view.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'X' });
  tab.view.webContents.sendInputEvent({ type: 'char', keyCode: 'x' });
  tab.view.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'X' });
  for (let i = 0; i < 30; i++) {
    if (!winCtrl.overlay.open) break;
    await new Promise((r) => setTimeout(r, 30));
  }
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(typeEventPrevented, false, 'typing keystroke was not prevented or swallowed');
  assert.equal(winCtrl.overlay.open, false, 'downloads bubble overlay dismissed immediately when user kept typing');
  const dlHiddenInShell = await winCtrl.browserWindow.webContents.executeJavaScript('document.getElementById("downloads-bubble").hidden');
  assert.equal(dlHiddenInShell, true, 'downloads bubble hidden in shell DOM after typing');
  assert.equal(tab.view.webContents.isFocused(), true, 'webpage view remained focused after downloads bubble dismissed');
  const editorState = await tab.view.webContents.executeJavaScript('({ ae: document.activeElement && document.activeElement.id, hasFocus: document.hasFocus() })');
  assert.equal(editorState.ae, 'editor', 'text cursor stayed in #editor after typing dismissed bubble');
  assert.equal(editorState.hasFocus, true, 'webpage document kept focus after typing dismissed bubble');

  // Open an interactive overlay (app menu) and press Ctrl+Alt while overlay has focus -> enters stealth cover
  winCtrl.overlay.show({ surfaceType: 'menu', payload: { items: [{ label: 'Reload', action: 'reload' }] }, bounds: { x: 100, y: 100, width: 1, height: 1 }, focus: true });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(winCtrl.stealthCover, false);
  winCtrl.overlay.view.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Control', modifiers: ['control'] });
  winCtrl.overlay.view.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Alt', modifiers: ['control', 'alt'] });
  winCtrl.overlay.view.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Alt', modifiers: ['control'] });
  winCtrl.overlay.view.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Control', modifiers: [] });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(winCtrl.stealthCover, true, 'Ctrl+Alt while overlay is focused enters stealth cover');

  if (process.platform !== 'darwin') {
    assert.equal(Menu.getApplicationMenu(), null, 'default Electron application menu is cleared on Windows/Linux');
  }

  controller.quitting = true;
  console.log('LIVE_DL_STEALTH_OK');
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

  assert.equal(code, 0, `Live Electron download+stealth probe failed (code=${code}): ${stderr || stdout}`);
  assert.match(stdout, /LIVE_DL_STEALTH_OK/);
}

(async () => {
  await runUnitTests();
  await runLiveElectronCheck();
  console.log('PASS: downloads popup never steals mouse/cursor/focus, dismisses on typing/page-click, and Ctrl+Alt stealth works across overlays & chrome.');
})();
