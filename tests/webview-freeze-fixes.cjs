'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const { SessionManager } = require('../src/main/session-manager.js');
const { TabController } = require('../src/main/tab-controller.js');
const { WindowController } = require('../src/main/window-controller.js');
const { AppController } = require('../src/main/app-controller.js');

function makeMockView(id) {
  const wc = new EventEmitter();
  let destroyed = false;
  let url = '';
  let title = '';
  const calls = {
    invalidate: 0,
    setBackgroundThrottling: [],
    loadURL: [],
    forcefullyCrashRenderer: 0,
    close: 0,
    destroy: 0,
  };
  Object.assign(wc, {
    id,
    isDestroyed: () => destroyed,
    isCrashed: () => false,
    isCurrentlyAudible: () => false,
    getURL: () => url,
    getTitle: () => title,
    invalidate: () => { calls.invalidate += 1; },
    setBackgroundThrottling: (v) => { calls.setBackgroundThrottling.push(Boolean(v)); },
    setAudioMuted: () => {},
    setZoomFactor: () => {},
    stop: () => {},
    focus: () => {},
    setWindowOpenHandler: () => {},
    loadURL: (u) => { url = u; calls.loadURL.push(u); return Promise.resolve(); },
    forcefullyCrashRenderer: () => { calls.forcefullyCrashRenderer += 1; },
    close: () => { calls.close += 1; },
    destroy: () => { calls.destroy += 1; destroyed = true; },
    navigationHistory: {
      canGoBack: () => false,
      canGoForward: () => false,
      getAllEntries: () => (url ? [{ url, title }] : []),
      getActiveIndex: () => 0,
      restore: ({ entries, index }) => {
        const target = entries?.[index] || entries?.[0];
        if (target?.url) { url = target.url; calls.loadURL.push(target.url); }
        return Promise.resolve();
      },
    },
    _markDestroyed: (emitEvent = false) => {
      destroyed = true;
      if (emitEvent) wc.emit('destroyed');
    },
  });
  const view = {
    webContents: wc,
    calls,
    boundsHistory: [],
    visibleHistory: [],
    setBounds: (b) => { view.boundsHistory.push(b); },
    setVisible: (v) => { view.visibleHistory.push(Boolean(v)); },
    setBorderRadius: () => {},
  };
  return view;
}

async function testSessionManagerWebRequestSafety() {
  const handlers = {};
  const reg = (name) => (a, b) => {
    const fn = typeof a === 'function' ? a : b;
    if (fn) handlers[name] = fn;
  };
  const mockSession = {
    webRequest: {
      onBeforeRequest: reg('onBeforeRequest'),
      onBeforeSendHeaders: reg('onBeforeSendHeaders'),
      onHeadersReceived: reg('onHeadersReceived'),
      onSendHeaders: () => {},
      onCompleted: () => {},
      onErrorOccurred: () => {},
    },
    setPermissionRequestHandler: () => {},
    setPermissionCheckHandler: () => {},
    setDisplayMediaRequestHandler: () => {},
    setDevicePermissionHandler: () => {},
    setUSBProtectedClassesHandler: () => {},
    setCertificateVerifyProc: () => {},
    setSpellCheckerEnabled: () => {},
    setSpellCheckerLanguages: () => {},
    setProxy: () => Promise.resolve(),
    clearStorageData: () => Promise.resolve(),
    clearCache: () => Promise.resolve(),
    clearAuthCache: () => Promise.resolve(),
    cookies: { get: () => Promise.resolve([]), remove: () => Promise.resolve() },
    protocol: { handle: () => {} },
    on: () => {},
  };
  const sm = new SessionManager({
    sessionModule: { fromPartition: () => mockSession },
    privacySettingsProvider: () => ({ blockThirdPartyCookies: true, gpc: true, doNotTrack: true }),
    ublockEnabledProvider: () => true,
  });
  sm.getNormalSession();

  // 1. Throwing details.frame getter must NEVER leave webRequest callback uncalled (Chromium permanent hang)
  const throwingDetails = {
    id: 1,
    url: 'https://api.example.com/data',
    resourceType: 'xhr',
    requestHeaders: { Cookie: 'a=1' },
    responseHeaders: { 'Set-Cookie': ['sid=123; Path=/'] },
    get frame() { throw new Error('Render frame was disposed before WebFrameMain could be accessed'); },
  };

  for (const name of ['onBeforeRequest', 'onBeforeSendHeaders', 'onHeadersReceived']) {
    let calls = 0;
    let result = null;
    handlers[name](throwingDetails, (res) => { calls += 1; result = res; });
    assert.equal(calls, 1, `${name} must invoke callback exactly once even when details.frame throws`);
    assert.ok(result && typeof result === 'object', `${name} must pass an object to callback`);
  }

  // 2. Non-cookie responses & requests must short-circuit without touching details.frame
  let frameReads = 0;
  const noCookieResp = {
    id: 2,
    url: 'https://cdn.example.com/app.js',
    resourceType: 'script',
    responseHeaders: { 'content-type': ['application/javascript'] },
    get frame() { frameReads += 1; return { top: { url: 'https://site.example.org/' } }; },
  };
  let respRes = null;
  handlers.onHeadersReceived(noCookieResp, (r) => { respRes = r; });
  assert.equal(frameReads, 0, 'onHeadersReceived must skip frame lookup when no Set-Cookie header is present');
  assert.deepEqual(respRes, {});

  const noCookieReq = {
    id: 3,
    url: 'https://cdn.example.com/app.js',
    resourceType: 'script',
    requestHeaders: { Accept: '*/*' },
    get frame() { frameReads += 1; return { top: { url: 'https://site.example.org/' } }; },
  };
  let reqRes = null;
  handlers.onBeforeSendHeaders(noCookieReq, (r) => { reqRes = r; });
  assert.equal(frameReads, 0, 'onBeforeSendHeaders must skip frame lookup when no Cookie header is present');
  assert.equal(reqRes.requestHeaders.DNT, '1');
  assert.equal(reqRes.requestHeaders['Sec-GPC'], '1');

  // 3. Third-party cookies are still blocked when frame.top.url is valid
  let tpRes = null;
  handlers.onHeadersReceived({
    id: 4,
    url: 'https://tracker.thirdparty.net/pixel',
    resourceType: 'image',
    responseHeaders: { 'Set-Cookie': ['id=xyz'], 'Content-Type': ['image/png'] },
    frame: { top: { url: 'https://publisher.example.org/article' } },
  }, (r) => { tpRes = r; });
  assert.equal(tpRes.responseHeaders['Set-Cookie'], undefined, 'third-party Set-Cookie must still be stripped');
  assert.deepEqual(tpRes.responseHeaders['Content-Type'], ['image/png']);
}

async function testTabControllerUnparkSleepWatchdog() {
  let nextWcId = 100;
  const stabilityEvents = [];
  const container = {
    children: [],
    addChildView: (v) => { if (!container.children.includes(v)) container.children.push(v); },
    removeChildView: (v) => { container.children = container.children.filter((x) => x !== v); },
  };
  const tc = new TabController({
    container,
    createView: () => makeMockView(nextWcId++),
    onStabilityEvent: (event, data) => stabilityEvents.push({ event, data }),
  });
  tc.setViewport({ x: 200, y: 34, width: 1080, height: 766 });

  // 1. Live viewport resize must NOT invalidate; unparking an already-attached parked view MUST invalidate & refresh bounds
  const id1 = tc.createTab('https://example.com/a', true);
  const tab1 = tc.tabs.get(id1);
  const view1 = tab1.view;
  view1.calls.invalidate = 0;
  view1.boundsHistory.length = 0;
  tc.setViewport({ x: 200, y: 34, width: 1000, height: 700 });
  assert.equal(view1.calls.invalidate, 0, 'setViewport on live attached view must not invalidate');

  // Park without detaching (like stealth blur or tab switch)
  tc.parkTabView(tab1);
  assert.equal(tab1.viewAttached, true);
  assert.equal(tab1.viewState, 'parked');
  view1.calls.invalidate = 0;
  view1.boundsHistory.length = 0;
  tc.syncVisibleViews();
  assert.equal(tab1.viewState, 'live');
  assert.equal(view1.calls.invalidate, 1, 'unparking an attached view must invalidate compositor frame');
  assert.ok(view1.boundsHistory.length >= 1, 'unparking must re-apply bounds');

  // 2. _sleepTabAsync must unthrottle BEFORE wc.close() and handle unexpected late destruction cleanly
  const id2 = tc.createTab('https://example.com/b', true);
  assert.equal(tab1.viewState, 'parked');
  assert.equal(tab1.backgroundThrottling, true);

  let throttledAtCloseTime = null;
  view1.webContents.close = () => {
    throttledAtCloseTime = tab1.backgroundThrottling;
    // Simulate a renderer that vetoes/times-out then dies asynchronously later
    view1.webContents.emit('will-prevent-unload');
  };
  const slept = await tc._sleepTabAsync(tab1, view1, { force: true });
  assert.equal(slept, false);
  assert.equal(throttledAtCloseTime, false, '_sleepTabAsync must unthrottle renderer before wc.close()');

  // Now simulate the WebContents dying unexpectedly after sleep veto
  view1.webContents._markDestroyed(true);
  assert.equal(tab1.view, null, 'unexpected destroyed event must clear zombie view reference');
  assert.equal(tab1.viewState, 'sleeping', 'unexpected destroyed event must transition background tab to sleeping');

  // Activating tab1 must recreate view and reload its URL (not a blank about:blank view)
  tc.activateTab(id1);
  assert.ok(tab1.view && tab1.view !== view1, 'activating tab after unexpected destruction must allocate fresh view');
  assert.ok(tab1.view.calls.loadURL.includes('https://example.com/a'), 'woken tab must reload its URL');

  // 3. Watchdog recovery for hung (unresponsive) tab must call forcefullyCrashRenderer
  const activeView = tab1.view;
  activeView.webContents.emit('unresponsive');
  assert.equal(tab1.unresponsive, true);
  assert.ok(stabilityEvents.some((e) => e.event === 'tab-unresponsive'));
  tc.checkWatchdog(0);
  assert.equal(activeView.calls.forcefullyCrashRenderer, 1, 'watchdog must force-crash hung renderer before replacement');
  assert.ok(stabilityEvents.some((e) => e.event === 'watchdog-recovery' && e.data.reason === 'unresponsive'));
  assert.ok(tab1.view && tab1.view !== activeView, 'watchdog must replace hung view for active tab');

  tc.destroyAll();
}

async function testAppControllerPayloadUnresponsiveAndPassiveOverlay() {
  // Verify AppController._payloadFor detects unresponsive changes in tabSig
  const fakeCtrl = {
    id: 'w1',
    closed: false,
    _sentRevs: null,
    _unresponsive: false,
    getState() {
      return {
        activeTabId: 't1',
        visiblePage: 'browser',
        overlayVisible: false,
        maximized: false,
        fullscreen: false,
        htmlFullscreen: false,
        active: true,
        stealthCover: false,
        stealthDark: false,
        stealthBg: '',
        sidePanelOpen: false,
        sidePanelView: 'bookmarks',
        splitView: null,
        find: null,
        ublockBlockedPage: 0,
        ublockEnabled: true,
        ublockBlockedTotal: 0,
        overlay: null,
        recentlyClosed: [],
        settingsRevision: 1,
        historyRevision: 1,
        bookmarkRevision: 1,
        downloads: [],
        extensions: [],
        ntpTiles: [],
        groups: [],
        tabs: [{
          id: 't1', url: 'https://example.com', title: 'Example', favicon: '',
          pinned: false, muted: false, audible: false, loading: false, sleeping: false,
          crashed: false, unresponsive: this._unresponsive, canGoBack: false, canGoForward: false,
          loadProgress: 1, zoom: 1, history: [], historyIndex: 0, groupId: null, containerId: null,
        }],
      };
    },
  };
  const first = AppController.prototype._payloadFor.call({}, fakeCtrl);
  assert.ok(first, 'initial payload must be emitted');
  const dup = AppController.prototype._payloadFor.call({}, fakeCtrl);
  assert.equal(dup, null, 'unchanged payload must be deduplicated');
  fakeCtrl._unresponsive = true;
  const delta = AppController.prototype._payloadFor.call({}, fakeCtrl);
  assert.ok(delta && delta._delta === true, 'unresponsive state flip must trigger a state delta');

  // Verify WindowController dismisses passive-only overlays on webpage input
  const dismissed = [];
  const wcCtx = {
    closed: false,
    _dlDismissHandle: null,
    overlayController: {
      open: true,
      state: { surfaceType: 'html-mirror', payload: { isPassiveOnly: true } },
      dismiss: (surface) => dismissed.push(surface),
    },
    shellWebContents: { send: () => {} },
    dismissDownloadsOverlayIfOpen: WindowController.prototype.dismissDownloadsOverlayIfOpen,
  };
  const scheduled = WindowController.prototype.scheduleDismissDownloadsOverlay.call(wcCtx);
  assert.equal(scheduled, true, 'passive-only html-mirror overlay must schedule dismiss on webpage click');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(dismissed, ['html-mirror']);

  // Verify static source invariants
  const mainSrc = fs.readFileSync(path.join(ROOT, 'src/main.js'), 'utf8');
  assert.equal(mainSrc.includes('BackForwardCache'), false, 'main.js must not force-enable BackForwardCache');
  assert.ok(mainSrc.includes('onStabilityEvent: logStabilityEvent'), 'main.js must wire stability telemetry');

  const appSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/app.js'), 'utf8');
  assert.ok(appSrc.includes('isPassiveOnly'), 'app.js must tag passive-only mirror overlays');
  assert.ok(appSrc.includes('if (toastOpen && !hasInteractiveTarget && !hoverOpen) targets.push(toastEl);'), 'app.js must not merge distant toast with interactive panel');

  const ovSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/overlay.js'), 'utf8');
  assert.ok(ovSrc.includes('#tab-hover-card, #status-toast'), 'overlay.js must allow outside-click dismiss for passive panel surfaces');
}

async function testLiveElectronPreloadAndWebRequest() {
  const electronExe = path.join(ROOT, 'node_modules/electron/dist/electron.exe');
  if (!fs.existsSync(electronExe)) return;

  const server = http.createServer((req, res) => {
    if (req.url === '/api') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 't=1; Path=/' });
      res.end('{"ok":true}');
      return;
    }
    if (req.url === '/login') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<!doctype html><html><body>
        <form id="f" onsubmit="event.preventDefault()">
          <input id="u" type="email" autocomplete="username" value="alice@example.com">
          <input id="p" type="password" value="s3cr3t-pass">
          <button id="go" type="submit">Sign in</button>
        </form>
      </body></html>`);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<!doctype html><html><body>
      <button id="btn">Click me</button>
      <input id="inp" type="text">
      <div id="mount"></div>
      <script>
        const m = document.getElementById('mount');
        const frag = document.createDocumentFragment();
        for (let i = 0; i < 4000; i++) {
          const d = document.createElement('div');
          d.innerHTML = '<span>row ' + i + '</span><b>val</b>';
          frag.appendChild(d);
        }
        m.appendChild(frag);
        for (let s = 0; s < 15; s++) {
          const h = document.createElement('div');
          const sr = h.attachShadow({ mode: 'open' });
          sr.innerHTML = '<div class="s"><span>shadow ' + s + '</span></div>';
          m.appendChild(h);
        }
        window.__clickStall = -1;
        window.__focusStall = -1;
        const btn = document.getElementById('btn');
        btn.addEventListener('pointerdown', () => { window.__t0 = performance.now(); });
        btn.addEventListener('click', () => { window.__clickStall = Math.round((performance.now() - window.__t0) * 10) / 10; });
        const inp = document.getElementById('inp');
        inp.addEventListener('pointerdown', () => { window.__f0 = performance.now(); });
        inp.addEventListener('focus', () => { window.__focusStall = Math.round((performance.now() - window.__f0) * 10) / 10; });
      </script>
    </body></html>`);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-freeze-test-'));
  const scriptPath = path.join(profileDir, 'runner.cjs');
  const preloadPath = path.join(ROOT, 'src/password-preload.js');
  const smPath = path.join(ROOT, 'src/main/session-manager.js');

  fs.writeFileSync(scriptPath, `
    const { app, BrowserWindow, WebContentsView, session, ipcMain } = require('electron');
    const { SessionManager } = require(${JSON.stringify(smPath)});
    app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
    const offered = [];
    ipcMain.handle('passwords:offer', (_e, payload) => { offered.push(payload); return true; });
    ipcMain.handle('passwords:fill', () => null);
    app.whenReady().then(async () => {
      try {
        const part = 'persist:freeze-test-' + Date.now();
        const ses = session.fromPartition(part);
        const sm = new SessionManager({
          sessionModule: { fromPartition: () => ses },
          privacySettingsProvider: () => ({ blockThirdPartyCookies: true, gpc: true, doNotTrack: true }),
          ublockEnabledProvider: () => true,
        });
        sm.getNormalSession();

        const win = new BrowserWindow({ x: -32000, y: -32000, width: 900, height: 600, show: false, skipTaskbar: true, focusable: false, opacity: 0 });
        const view = new WebContentsView({
          webPreferences: {
            partition: part,
            preload: ${JSON.stringify(preloadPath)},
            contextIsolation: true,
            sandbox: true,
          },
        });
        win.contentView.addChildView(view);
        view.setBounds({ x: 0, y: 0, width: 900, height: 600 });
        win.showInactive();

        const waitForPaint = () => view.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
        await view.webContents.loadURL('http://127.0.0.1:${port}/');
        await waitForPaint();
        view.webContents.debugger.attach('1.3');
        const clickAt = async (sel) => {
          const r = await view.webContents.executeJavaScript('(() => { const b = document.querySelector(' + JSON.stringify(sel) + ').getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()');
          await view.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
          await view.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
        };

        await clickAt('#btn');
        await clickAt('#inp');
        const perf = await view.webContents.executeJavaScript('({ clickStall: window.__clickStall, focusStall: window.__focusStall })');

        // Verify 20 concurrent fetches through SessionManager never hang
        const fetchOk = await view.webContents.executeJavaScript(\`(async () => {
          const res = await Promise.all(Array.from({ length: 20 }, () => fetch('/api').then((r) => r.ok)));
          return res.every(Boolean);
        })()\`);

        // Verify password save offer still works on real login form
        await view.webContents.loadURL('http://127.0.0.1:${port}/login');
        await waitForPaint();
        await clickAt('#go');
        await new Promise((r) => setTimeout(r, 150));

        console.log('LIVE_RESULT=' + JSON.stringify({ perf, fetchOk, offered }));
        win.destroy();
        app.exit(0);
      } catch (err) {
        console.error('LIVE_ERR:', err && err.stack || err);
        app.exit(1);
      }
    });
  `);

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  try {
    const out = await new Promise((resolve, reject) => {
      let buf = '';
      const child = spawn(electronExe, [scriptPath, `--user-data-dir=${profileDir}`, '--no-sandbox'], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        reject(new Error(`Live Electron freeze test timed out:\n${buf}`));
      }, 20000);
      child.stdout.on('data', (d) => { buf += d.toString(); });
      child.stderr.on('data', (d) => { buf += d.toString(); });
      child.on('exit', (code) => {
        clearTimeout(timer);
        if (code !== 0) reject(new Error(`Live Electron freeze test failed (code=${code}):\n${buf}`));
        else resolve(buf);
      });
    });

    const match = out.match(/LIVE_RESULT=(\{.*\})/);
    assert.ok(match, `Expected LIVE_RESULT line in output:\n${out}`);
    const parsed = JSON.parse(match[1]);
    assert.equal(parsed.fetchOk, true, 'All 20 concurrent webRequest fetches must settle without hanging');
    assert.ok(parsed.perf.clickStall >= 0 && parsed.perf.clickStall < 20, `Expected fast click without full-DOM scan stall, got ${parsed.perf.clickStall}ms`);
    assert.ok(parsed.perf.focusStall >= 0 && parsed.perf.focusStall < 20, `Expected fast focus without full-DOM scan stall, got ${parsed.perf.focusStall}ms`);
    assert.equal(parsed.offered.length, 1, 'Password save offer must still trigger on trusted login submit');
    assert.equal(parsed.offered[0].username, 'alice@example.com');
    assert.equal(parsed.offered[0].password, 's3cr3t-pass');
  } finally {
    server.close();
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
}

(async () => {
  await testSessionManagerWebRequestSafety();
  await testTabControllerUnparkSleepWatchdog();
  await testAppControllerPayloadUnresponsiveAndPassiveOverlay();
  await testLiveElectronPreloadAndWebRequest();
  console.log('PASS: webview freeze root-cause regressions verified (webRequest safety, password-preload fast path, unpark/sleep/watchdog recovery, passive overlay bounds).');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
