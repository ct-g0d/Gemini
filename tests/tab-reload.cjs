const assert = require('node:assert/strict');
const { TabController } = require('../src/main/tab-controller.js');

class FakeWebContents {
  constructor() { this.url = ''; this.reloads = 0; this.loaded = []; this.rejectLoads = false; this.invalidations = 0; }
  setBackgroundThrottling() {}
  setZoomFactor() {}
  setWindowOpenHandler() {}
  getURL() { return this.url; }
  getTitle() { return this.url; }
  reload() { this.reloads += 1; }
  invalidate() { this.invalidations += 1; }
  loadURL(url) {
    this.url = url;
    this.loaded.push(url);
    return this.rejectLoads ? Promise.reject(new Error('load failed')) : undefined;
  }
}

class FakeView {
  constructor() { this.webContents = new FakeWebContents(); this.visible = false; this.bounds = []; }
  setVisible(value) { this.visible = value; }
  setBounds(bounds) { this.bounds.push({ ...bounds }); }
}

const view = new FakeView();
const controller = new TabController({
  ownerId: 'reload-test',
  container: { addChildView() {}, removeChildView() {} },
  createView: () => view,
});
const id = controller.createTab('https://example.test/page', true);
const tab = controller.getTab(id);
view.webContents.loaded = [];
controller.detachTabView(tab);
view.setVisible(false);
view.bounds = [];
view.webContents.invalidations = 0;
assert.equal(controller.reload(), true);
assert.equal(view.webContents.reloads, 1);
assert.equal(tab.viewAttached, true, 'reload reattaches an active view that was hidden during navigation');
assert.equal(view.visible, true, 'reload keeps the active browser visible');
assert.equal(view.webContents.invalidations, 1, 'reload invalidates the compositor surface');
assert.deepEqual(view.bounds.at(-1), controller.viewport, 'reload reapplies the active viewport bounds');
view.bounds = [];
view.webContents.invalidations = 0;
assert.equal(controller.reload(), true);
assert.equal(view.webContents.invalidations, 1, 'reload invalidates an already attached compositor surface');
assert.deepEqual(view.bounds.at(-1), controller.viewport, 'reload reapplies bounds when the view remains attached');
tab.errorPage = true;
assert.equal(controller.reload(), true);
assert.deepEqual(view.webContents.loaded, ['https://example.test/page']);
view.webContents.rejectLoads = true;
assert.equal(controller.reload(), true, 'a rejected retry still dispatches navigation');
(async () => {
  await new Promise((resolve) => setImmediate(resolve));
  controller.recordRecentlyClosed(tab);
  const beforeRestore = view.webContents.loaded.length;
  assert.ok(await controller.restoreRecentlyClosed(), 'recently closed tab restores after a failed history fallback');
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(view.webContents.loaded.length > beforeRestore, 'restore fallback dispatches loadURL');
  console.log('PASS: toolbar reload and recently-closed restore consume rejected load promises.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
