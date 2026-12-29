import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { OverlayController } = require(path.join(ROOT, 'src', 'main', 'overlay-controller.js'));

function createMockOverlayEnv() {
  const children = [];
  const sent = [];
  const listeners = new Map();
  let visible = false;
  let bounds = null;
  let throttled = null;
  const view = {
    setVisible(v) { visible = Boolean(v); },
    setBounds(b) { bounds = { ...b }; },
    webContents: {
      id: 42,
      on(ev, fn) { listeners.set(ev, fn); },
      send(ch, msg) { sent.push({ ch, msg }); },
      loadFile() { return Promise.resolve(); },
      setBackgroundThrottling(v) { throttled = Boolean(v); },
      focus() {},
      close() {},
    },
  };
  const container = {
    children,
    addChildView(v) { if (!children.includes(v)) children.push(v); },
    removeChildView(v) { const i = children.indexOf(v); if (i >= 0) children.splice(i, 1); },
  };
  return {
    container,
    sent,
    listeners,
    get visible() { return visible; },
    get bounds() { return bounds; },
    get throttled() { return throttled; },
    createView: () => view,
  };
}

test('OverlayController waits for did-finish-load and paint ACK before revealing context menu', () => {
  const env = createMockOverlayEnv();
  const oc = new OverlayController({
    ownerId: 'win-1',
    container: env.container,
    createView: env.createView,
    overlayUrl: 'overlay.html',
    getViewport: () => ({ width: 1380, height: 900 }),
  });

  // First right-click at (620, 410)
  oc.show({
    surfaceType: 'menu',
    payload: { contextMenu: true, items: [{ label: 'Reload', action: 'reload' }], anchor: { x: 620, y: 410 } },
    bounds: { x: 620, y: 410, width: 1, height: 1 },
  });

  // Must NOT bind dom-ready (causes unstyled/0x0 flash)
  assert.equal(env.listeners.has('dom-ready'), false);
  assert.equal(env.listeners.has('did-finish-load'), true);
  assert.equal(env.visible, false);

  // did-finish-load sends overlay:state with viewport + exact anchor, stays hidden until painted ACK
  env.listeners.get('did-finish-load')();
  assert.equal(env.visible, false);
  const stateMsg = env.sent.findLast((x) => x.ch === 'overlay:state')?.msg;
  assert.ok(stateMsg);
  assert.deepEqual(stateMsg.viewport, { width: 1380, height: 900 });
  assert.equal(stateMsg.bounds.x, 620);
  assert.equal(stateMsg.bounds.y, 410);
  assert.equal(stateMsg.version, 1);

  // Paint ACK reveals view on top
  oc.handlePainted(stateMsg.version);
  assert.equal(env.visible, true);
  assert.equal(env.container.children.at(-1), oc.view);
  oc.destroy();
});

test('OverlayController hides and re-syncs paint when switching from panel hover card to viewport context menu', () => {
  const env = createMockOverlayEnv();
  const oc = new OverlayController({
    ownerId: 'win-1',
    container: env.container,
    createView: env.createView,
    overlayUrl: 'overlay.html',
    getViewport: () => ({ width: 1380, height: 900 }),
  });

  // Open hover card in panel mode (small 296x200 bounds)
  oc.show({
    surfaceType: 'html-mirror',
    payload: { html: '<div class="h-tab-hover-card"></div>', boundsMode: 'panel' },
    bounds: { x: 205, y: 120, width: 296, height: 200 },
    focus: false,
  });
  env.listeners.get('did-finish-load')();
  oc.handlePainted(1);
  assert.equal(env.visible, true);
  assert.deepEqual(env.bounds, { x: 205, y: 120, width: 296, height: 200 });

  // Now right-click in viewport mode: must hide during bounds transition until paint ACK
  oc.show({
    surfaceType: 'menu',
    payload: { contextMenu: true, items: [{ label: 'Inspect', action: 'devtools' }], anchor: { x: 800, y: 500 } },
    bounds: { x: 800, y: 500, width: 1, height: 1 },
  });
  assert.equal(env.visible, false);
  assert.deepEqual(env.bounds, { x: 0, y: 0, width: 1380, height: 900 });
  const stateMsg = env.sent.findLast((x) => x.ch === 'overlay:state')?.msg;
  assert.deepEqual(stateMsg.viewport, { width: 1380, height: 900 });
  assert.equal(stateMsg.bounds.x, 800);
  assert.equal(stateMsg.bounds.y, 500);

  oc.handlePainted(stateMsg.version);
  assert.equal(env.visible, true);

  // Dismiss throttles background overlay view
  oc.dismiss();
  assert.equal(env.visible, false);
  assert.equal(env.throttled, true);
  oc.destroy();
});

test('styles.css suppresses shell-DOM mirrored popups when a remote WebContentsView is active', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'styles.css'), 'utf8');
  assert.match(css, /html\.has-remote-view:not\(\.overlay-document\)\s+\.h-tab-hover-card/);
  assert.match(css, /opacity:\s*0\s*!important/);
});

test('overlay.js uses viewport dimensions from main process instead of 0x0 window.innerWidth', () => {
  const overlayJs = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'overlay.js'), 'utf8');
  assert.match(overlayJs, /viewport\?\.width\s*>\s*0\s*\?\s*viewport\.width\s*:\s*window\.innerWidth/);
  assert.match(overlayJs, /api\.overlayPainted\?\.\(msg\.version\)/);
});

test('OverlayController wires onBeforeInput to overlay view webContents for global shortcuts', () => {
  const env = createMockOverlayEnv();
  let seen = null;
  const oc = new OverlayController({
    ownerId: 'win-1',
    container: env.container,
    createView: env.createView,
    overlayUrl: 'overlay.html',
    onBeforeInput: (_e, input) => { seen = input; },
  });
  oc.ensureView();
  assert.equal(env.listeners.has('before-input-event'), true);
  env.listeners.get('before-input-event')({}, { type: 'keyDown', control: true, key: 'Alt' });
  assert.deepEqual(seen, { type: 'keyDown', control: true, key: 'Alt' });
  oc.destroy();
});
