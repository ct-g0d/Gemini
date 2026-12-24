'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const { AppController } = require('../src/main/app-controller.js');
const { OverlayController } = require('../src/main/overlay-controller.js');
const { Store } = require('../src/main/store.js');
const { TabController } = require('../src/main/tab-controller.js');
const { restoreNormalSession } = require('../src/main/ipc.js');

function makeFakeView() {
  const wc = new EventEmitter();
  wc.id = Math.floor(Math.random() * 100000);
  wc.loadURL = () => Promise.resolve();
  wc.loadFile = () => Promise.resolve();
  wc.setBackgroundThrottling = () => {};
  wc.setAudioMuted = () => {};
  wc.setZoomFactor = () => {};
  wc.setWindowOpenHandler = () => {};
  wc.isDestroyed = () => false;
  wc.isCurrentlyAudible = () => false;
  wc.getURL = () => 'https://example.com';
  wc.getTitle = () => 'Example';
  wc.invalidate = () => {};
  wc.focus = () => {};
  wc.stop = () => {};
  wc.close = () => {};
  wc.destroy = () => {};
  let bounds = { x: 200, y: 34, width: 1080, height: 766 };
  return {
    webContents: wc,
    setBounds(b) { bounds = { ...b }; },
    getBounds() { return { ...bounds }; },
    setBorderRadius() {},
    setVisible() {},
  };
}

function runUnitTests() {
  // 1. TabController pin invariants: pinnedUrl, onTabStateSaved, split-view exit, pinned-first ordering
  let saveCalls = 0;
  const tc = new TabController({
    ownerId: 'w1',
    container: { children: [], addChildView() {}, removeChildView() {} },
    createView: makeFakeView,
    normalizeUrl: (u) => u,
    onTabStateSaved: () => { saveCalls += 1; },
  });
  const t1 = tc.createTab('https://one.test', true);
  const t2 = tc.createTab('https://two.test', false);
  const t3 = tc.createTab('https://three.test', false);
  tc.setSplitView(t1, t2);
  assert.ok(tc.splitView, 'split view active before pin');

  const savesBefore = saveCalls;
  assert.equal(tc.pinTab(t1, true), true);
  assert.ok(saveCalls > savesBefore, 'pinTab triggers onTabStateSaved');
  assert.equal(tc.splitView, null, 'pinning a split-view tab exits split view cleanly');
  assert.equal(tc.getTab(t1).pinnedUrl, 'https://one.test', 'pinnedUrl recorded on pin');

  // Creating a new tab at index 0 or duplicating pinned tab keeps unpinned tabs AFTER pinned tabs
  assert.equal(tc.pinTab(t2, true), true);
  const t4 = tc.createTab('https://four.test', false, { index: 1 });
  const t5 = tc.duplicateTab(t1, false);
  const order = [...tc.tabs.values()].map((t) => t.pinned);
  const firstUnpinned = order.indexOf(false);
  assert.ok(firstUnpinned >= 2, 'pinned tabs remain contiguous at the front');
  assert.equal(order.slice(firstUnpinned).every((p) => p === false), true, 'no pinned tab after unpinned');

  // Reordering across pinned/unpinned boundary is rejected
  assert.equal(tc.reorderTab(t1, t3, 'after'), false, 'cannot drag pinned tab into unpinned zone');
  assert.equal(tc.reorderTab(t3, t1, 'before'), false, 'cannot drag unpinned tab into pinned zone');
  assert.equal(tc.reorderTab(t1, t2, 'after'), true, 'pinned tabs can reorder among themselves');
  assert.equal([...tc.tabs.keys()][0], t2);
  assert.equal([...tc.tabs.keys()][1], t1);

  // Restore snapshot preserves pinnedUrl, and restoreNormalSession restores pinned tabs in newtab mode
  const snap = tc.getRestoreSnapshot();
  assert.equal(snap.tabs[0].pinnedUrl, 'https://two.test');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gmn-pin-store-'));
  try {
    const store = new Store({ filePath: path.join(tmpDir, 'data.json') });
    store.load();
    store.updateSetting('startup', 'mode', 'newtab');
    store.updateSetting('behavior', 'persistentPins', true);
    store.setSessionRestore({ windows: [snap] });
    const tc2 = new TabController({
      ownerId: 'w2',
      container: { children: [], addChildView() {}, removeChildView() {} },
      createView: makeFakeView,
      normalizeUrl: (u) => u,
    });
    const res = restoreNormalSession({ store }, { tabs: tc2 });
    assert.equal(res.restored, true);
    const restoredTabs = [...tc2.tabs.values()];
    assert.equal(restoredTabs.filter((t) => t.pinned).length, 2, 'pinned tabs survive newtab startup mode');
    assert.equal(restoredTabs.find((t) => t.id === t1)?.pinnedUrl, 'https://one.test');
    assert.equal(restoredTabs.some((t) => t.id === t3), false, 'unpinned tabs are not restored in newtab mode');
    tc2.destroyAll();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  tc.destroyAll();

  // 2. OverlayController: passive panel html-mirror must not clobber open context menu
  const oc = new OverlayController({
    ownerId: 'w1',
    container: { children: [], addChildView() {}, removeChildView() {} },
    createView: () => ({
      setVisible() {},
      setBounds() {},
      webContents: { id: 9, on() {}, send() {}, loadFile: () => Promise.resolve(), setBackgroundThrottling() {}, focus() {}, close() {} },
    }),
    overlayUrl: 'overlay.html',
    getViewport: () => ({ width: 1280, height: 800 }),
  });
  oc.show({ surfaceType: 'menu', payload: { contextMenu: true, items: [{ label: 'Reload', action: 'reload' }], anchor: { x: 400, y: 400 } }, bounds: { x: 400, y: 400, width: 1, height: 1 } });
  const blocked = oc.show({ surfaceType: 'html-mirror', payload: { html: '<div class="h-toast">hi</div>', boundsMode: 'panel' }, bounds: { x: 500, y: 740, width: 200, height: 50 }, focus: false });
  assert.equal(blocked, null, 'passive panel html-mirror must not clobber open context menu');
  assert.equal(oc.state.surfaceType, 'menu');
  oc.dismiss();
  // In-place html-mirror refreshes keep the same nonce so in-flight clicks/mouseleave aren't dropped
  const m1 = oc.show({ surfaceType: 'html-mirror', payload: { html: '<div>a</div>', boundsMode: 'panel' }, bounds: { x: 0, y: 0, width: 260, height: 700 }, focus: false });
  const m2 = oc.show({ surfaceType: 'html-mirror', payload: { html: '<div>b</div>', boundsMode: 'panel' }, bounds: { x: 0, y: 0, width: 260, height: 700 }, focus: false });
  assert.equal(m2.nonce, m1.nonce, 'in-place html-mirror refresh keeps active nonce');
  const m3 = oc.show({ surfaceType: 'html-mirror', payload: { html: '<div>c</div>', boundsMode: 'viewport' }, bounds: null, focus: true });
  assert.notEqual(m3.nonce, m1.nonce, 'boundsMode change rotates nonce');
  oc.destroy();

  // 3. AppController.showContextMenu uses window-relative cursor when pointer is inside window + target view
  let shownArgs = null;
  const fakeAc = Object.create(AppController.prototype);
  fakeAc.store = { getSettingsRaw: () => ({}) };
  fakeAc.screenModule = { getCursorScreenPoint: () => ({ x: 650, y: 420 }) };
  const fakeOwner = {
    closed: false,
    viewport: { x: 200, y: 34, width: 1080, height: 766 },
    browserWindow: { getContentBounds: () => ({ x: 100, y: 50, width: 1280, height: 800 }) },
    overlay: { show(args) { shownArgs = args; } },
  };
  const fakeTab = { view: { getBounds: () => ({ x: 200, y: 34, width: 1080, height: 766 }) } };
  fakeAc.showContextMenu(fakeOwner, fakeTab, { x: 999, y: 999, menuSourceType: 'mouse' }, null);
  assert.deepEqual(shownArgs.payload.anchor, { x: 550, y: 370, width: 1, height: 1 }, 'pointer context menu anchors to exact window-relative cursor');

  // Keyboard context menu keeps params.x/y + view bounds
  fakeAc.showContextMenu(fakeOwner, fakeTab, { x: 120, y: 80, menuSourceType: 'keyboard' }, null);
  assert.deepEqual(shownArgs.payload.anchor, { x: 320, y: 114, width: 1, height: 1 }, 'keyboard context menu uses params + view bounds');

  console.log('UNIT_TESTS_PASS');
}

async function runLiveElectronTest() {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><body style="margin:0;width:100vw;height:200vh">page</body></html>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gmn-pin-ctx-e2e-'));
  const scriptPath = path.join(tempDir, 'probe.cjs');
  const outPath = path.join(tempDir, 'result.json');

  fs.writeFileSync(scriptPath, `
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, WebContentsView, ipcMain, session } = require('electron');

const { AppController } = require(${JSON.stringify(path.join(ROOT, 'src/main/app-controller.js'))});
const { SessionManager } = require(${JSON.stringify(path.join(ROOT, 'src/main/session-manager.js'))});
const { PermissionManager } = require(${JSON.stringify(path.join(ROOT, 'src/main/permission-manager.js'))});
const { Store } = require(${JSON.stringify(path.join(ROOT, 'src/main/store.js'))});
const { registerIpc } = require(${JSON.stringify(path.join(ROOT, 'src/main/ipc.js'))});

app.setPath('userData', ${JSON.stringify(path.join(tempDir, 'ud'))});
setTimeout(() => { console.error('PIN_CTX_TIMEOUT'); app.exit(2); }, 18000).unref();

app.whenReady().then(async () => {
  try {
    const store = new Store({ filePath: path.join(app.getPath('userData'), 'data.json') });
    store.load();
    store.updateSetting('appearance', 'zen', true);
    store.updateSetting('appearance', 'zenSidebarPinned', true);
    store.updateSetting('appearance', 'zenTopPinned', false);
    store.updateSetting('appearance', 'verticalCollapsed', false);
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
      x: -32000, y: -32000, width: 1280, height: 800, show: false, skipTaskbar: true, frame: false,
      webPreferences: { preload: ${JSON.stringify(path.join(ROOT, 'src/preload.js'))}, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true },
    });
    const createRemoteView = ({ sessionPartition }) => new WebContentsView({
      webPreferences: { preload: ${JSON.stringify(path.join(ROOT, 'src/password-preload.js'))}, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, partition: sessionPartition },
    });
    const createOverlayView = () => {
      const view = new WebContentsView({
        webPreferences: { preload: ${JSON.stringify(path.join(ROOT, 'src/preload.js'))}, additionalArguments: ['--gemini-overlay'], nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true },
      });
      view.setBackgroundColor('#00000000');
      return view;
    };

    controller = new AppController({
      app, store, sessionManager, createBrowserWindow, createRemoteView, createOverlayView,
      overlayUrl: ${JSON.stringify(path.join(ROOT, 'src/renderer/overlay.html'))},
      normalizeUrl: (u) => u, stealthEnabled: false, trayEnabled: false,
    });
    registerIpc({ ipcMain, appController: controller });

    const winCtrl = controller.createWindow({ mode: 'normal', ensureInitialTab: false });
    await winCtrl.shellReadyPromise;
    winCtrl.browserWindow.showInactive();

    const t1 = winCtrl.createTab(${JSON.stringify(`${baseUrl}/tab1`)}, true);
    const t2 = winCtrl.createTab(${JSON.stringify(`${baseUrl}/tab2`)}, false);
    const tab1 = winCtrl.tabs.getTab(t1);
    await new Promise((r) => setTimeout(r, 350));

    // TEST 1: Trigger Zen top-bar mirror first (which previously stamped ov-5 onto #btn-split-view!),
    // then close Zen top-bar, right-click tab1, and click "Pin" (also ov-5) in the mirrored tab menu.
    await winCtrl.browserWindow.webContents.executeJavaScript(\`
      document.getElementById('zen-top-trigger').dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, clientX: 400, clientY: 1 }));
    \`);
    for (let i = 0; i < 40 && !winCtrl.overlay.open; i++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(winCtrl.overlay.open, true, 'zen top-bar mirrored into overlay');

    // Close Zen top-bar and right-click tab1
    await winCtrl.browserWindow.webContents.executeJavaScript(\`
      document.documentElement.classList.remove('is-zen-top-open');
      const tabEl = document.querySelector('#vertical-tabstrip .h-vtab');
      const r = tabEl.getBoundingClientRect();
      tabEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: Math.round(r.left + 80), clientY: Math.round(r.top + 15) }));
    \`);
    for (let i = 0; i < 40; i++) {
      const hasPin = await winCtrl.overlay.view.webContents.executeJavaScript(\`Boolean([...document.querySelectorAll('#overlay-root .h-menu-item')].find((b) => b.textContent.trim() === 'Pin'))\`).catch(() => false);
      if (hasPin) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    // Click "Pin" inside the overlay
    const clicked = await winCtrl.overlay.view.webContents.executeJavaScript(\`(() => {
      const btn = [...document.querySelectorAll('#overlay-root .h-menu-item')].find((b) => b.textContent.trim() === 'Pin');
      if (!btn) return null;
      const ovId = btn.dataset.ovId;
      btn.click();
      return ovId;
    })()\`);
    assert.ok(clicked, 'clicked Pin button in overlay');
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(winCtrl.tabs.getTab(t1).pinned, true, 'clicking Pin in mirrored tab menu must pin the tab');
    assert.equal(winCtrl.tabs.splitView, null, 'clicking Pin must NOT accidentally open Split View');

    // TEST 2: Webpage context menu near bottom after a small toast/panel overlay must flip upward inside viewport
    // and must NOT be clobbered by a still-visible toast!
    await winCtrl.browserWindow.webContents.executeJavaScript(\`
      const toast = document.getElementById('status-toast');
      toast.textContent = 'Pinned';
      toast.hidden = false;
    \`);
    winCtrl.overlay.show({ surfaceType: 'html-mirror', payload: { html: '<div class="h-toast" style="position:fixed;left:24px;top:24px">Pinned</div>', boundsMode: 'panel' }, bounds: { x: 500, y: 740, width: 160, height: 56 }, focus: false });
    await new Promise((r) => setTimeout(r, 150));

    controller.showContextMenu(winCtrl, tab1, { x: 700, y: 650, menuSourceType: 'keyboard' }, tab1.view.webContents);
    let menuBox = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 30));
      menuBox = await winCtrl.overlay.view.webContents.executeJavaScript(\`(() => {
        const m = document.querySelector('#overlay-root .h-menu');
        const r = m ? m.getBoundingClientRect() : null;
        return { innerW: window.innerWidth, innerH: window.innerHeight, rect: r ? { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), height: Math.round(r.height) } : null };
      })()\`);
      if (menuBox.innerH >= 700 && menuBox.rect) break;
    }
    assert.equal(winCtrl.overlay.state?.surfaceType, 'menu', 'context menu stays open and is not clobbered by toast');
    assert.ok(menuBox.innerH >= 700, \`overlay view resized to full viewport (\${menuBox.innerH})\`);
    assert.ok(menuBox.rect, 'context menu element rendered');
    assert.ok(menuBox.rect.top >= 8, 'menu top stays inside viewport');
    assert.ok(menuBox.rect.bottom <= menuBox.innerH - 8, \`menu bottom (\${menuBox.rect.bottom}) must stay inside viewport height (\${menuBox.innerH})\`);
    assert.ok(menuBox.rect.right <= menuBox.innerW - 8, \`menu right (\${menuBox.rect.right}) must stay inside viewport width (\${menuBox.innerW})\`);

    // TEST 3: Right-clicking backdrop while menu is open dismisses the overlay instead of getting stuck
    await winCtrl.overlay.view.webContents.executeJavaScript(\`
      const root = document.getElementById('overlay-root');
      root.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2, clientX: 50, clientY: 50 }));
    \`);
    for (let i = 0; i < 30 && winCtrl.overlay.open; i++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(winCtrl.overlay.open, false, 'right-clicking backdrop dismisses open context menu');

    // TEST 4: Pinned tab hover preview sits beside sidebar and panel bounds give full clearance for box-shadow
    await winCtrl.browserWindow.webContents.executeJavaScript(\`
      document.documentElement.dataset.theme = 'dark';
      document.getElementById('status-toast').hidden = true;
      document.documentElement.classList.remove('is-zen-top-open');
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 120 }));
      const pinEl = document.querySelector('#vertical-pinned .h-tab');
      const card = document.getElementById('tab-hover-card');
      card.innerHTML = '<div style="height:180px">hover</div>';
      card.hidden = false;
      pinEl.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
    \`);
    for (let i = 0; i < 40; i++) {
      const html = winCtrl.overlay.state?.payload?.html || '';
      if (winCtrl.overlay.open && winCtrl.overlay.state?.boundsMode === 'panel' && html.includes('tab-hover-card') && !html.includes('top-container')) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    await new Promise((r) => setTimeout(r, 150));
    const hoverCheck = await winCtrl.browserWindow.webContents.executeJavaScript(\`(() => {
      const sb = document.getElementById('vertical-sidebar').getBoundingClientRect();
      const cardEl = document.getElementById('tab-hover-card');
      const card = cardEl.getBoundingClientRect();
      return {
        sbRight: Math.round(sb.right),
        cardLeft: Math.round(card.left),
        cardTop: Math.round(card.top),
        cardRight: Math.round(card.right),
        cardBottom: Math.round(card.bottom),
        winW: window.innerWidth,
        winH: window.innerHeight,
        shellBridge: cardEl.classList.contains('is-shell-shadow-bridge'),
        shellClipPath: cardEl.style.clipPath || '',
      };
    })()\`);
    const panelBounds = winCtrl.overlay.state?.bounds || null;
    assert.ok(hoverCheck.cardLeft >= hoverCheck.sbRight, \`pinned tab hover card (\${hoverCheck.cardLeft}) sits beside sidebar (\${hoverCheck.sbRight})\`);
    assert.ok(panelBounds && winCtrl.overlay.state?.boundsMode === 'panel', 'hover card mirrors into panel overlay');
    assert.ok(panelBounds.x >= hoverCheck.sbRight, \`panel overlay x (\${panelBounds.x}) must not overlap sidebar (\${hoverCheck.sbRight})\`);
    assert.equal(hoverCheck.shellBridge, true, 'clamped left edge activates shell shadow bridge over sidebar');
    assert.match(hoverCheck.shellClipPath, /^polygon\\(/, 'shell shadow bridge clips strictly to sidebar side of overlay');
    const ovCardCheck = await winCtrl.overlay.view.webContents.executeJavaScript(\`(() => {
      const c = document.getElementById('tab-hover-card');
      return { hasBridge: c?.classList.contains('is-shell-shadow-bridge'), clip: c?.style.clipPath || '' };
    })()\`);
    assert.equal(ovCardCheck.hasBridge, false, 'cloned overlay hover card must not inherit shell shadow bridge class');
    assert.equal(ovCardCheck.clip, '', 'cloned overlay hover card must not inherit shell clip-path');
    const rightClearance = (panelBounds.x + panelBounds.width) - hoverCheck.cardRight;
    const bottomClearance = (panelBounds.y + panelBounds.height) - hoverCheck.cardBottom;
    const topClearance = hoverCheck.cardTop - panelBounds.y;
    assert.ok(rightClearance >= 48 || (panelBounds.x + panelBounds.width) >= hoverCheck.winW, \`hover card right shadow clearance (\${rightClearance}px) must prevent clipping\`);
    assert.ok(bottomClearance >= 60 || (panelBounds.y + panelBounds.height) >= hoverCheck.winH, \`hover card bottom shadow clearance (\${bottomClearance}px) must prevent clipping\`);
    assert.ok(topClearance >= Math.min(40, hoverCheck.cardTop), \`hover card top shadow clearance (\${topClearance}px) must prevent clipping\`);

    // Verify rendered dark-mode shadow actually fades to ~0 alpha before hitting right and bottom panel edges
    const ovImg = await winCtrl.overlay.view.webContents.capturePage();
    const ovSize = ovImg.getSize();
    const ovBmp = ovImg.toBitmap(); // BGRA
    let maxRightEdgeAlpha = 0;
    let maxBottomEdgeAlpha = 0;
    if (ovSize.width > 4 && ovSize.height > 4) {
      for (let y = 0; y < ovSize.height; y++) {
        const a = ovBmp[(y * ovSize.width + (ovSize.width - 1)) * 4 + 3];
        if (a > maxRightEdgeAlpha) maxRightEdgeAlpha = a;
      }
      for (let x = 0; x < ovSize.width; x++) {
        const a = ovBmp[((ovSize.height - 1) * ovSize.width + x) * 4 + 3];
        if (a > maxBottomEdgeAlpha) maxBottomEdgeAlpha = a;
      }
    }
    assert.ok(maxRightEdgeAlpha <= 2, \`right panel edge alpha (\${maxRightEdgeAlpha}) must be unclipped (<=2)\`);
    assert.ok(maxBottomEdgeAlpha <= 2, \`bottom panel edge alpha (\${maxBottomEdgeAlpha}) must be unclipped (<=2)\`);

    fs.writeFileSync(${JSON.stringify(outPath)}, JSON.stringify({ ok: true, clicked, menuBox, hoverCheck, panelBounds, maxRightEdgeAlpha, maxBottomEdgeAlpha }));
    controller.closeAll();
    app.exit(0);
  } catch (err) {
    fs.writeFileSync(${JSON.stringify(outPath)}, JSON.stringify({ ok: false, error: String(err?.stack || err) }));
    app.exit(1);
  }
});
`);

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const code = await new Promise((resolve) => {
    const child = spawn(require('electron'), [scriptPath], { windowsHide: true, env, stdio: 'inherit' });
    child.on('exit', (c) => resolve(c ?? 1));
  });
  server.close();
  const res = fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, 'utf8')) : { ok: false, error: 'no result' };
  try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
  if (code !== 0 || !res.ok) {
    throw new Error(`Live pin/context-menu test failed (code=${code}): ${res.error || JSON.stringify(res)}`);
  }
  console.log('LIVE_ELECTRON_PASS', JSON.stringify(res));
}

(async () => {
  runUnitTests();
  await runLiveElectronTest();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
