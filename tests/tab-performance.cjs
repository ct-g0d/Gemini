const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { TabController } = require('../src/main/tab-controller.js');

const controller = new TabController({ ownerId: 'test', container: {}, createView: () => ({}) });
for (let index = 0; index < 30; index += 1) {
  const webContents = new EventEmitter();
  webContents.setBackgroundThrottling = value => { webContents.throttled = value; };
  const url = `https://example.com/${index}`;
  const tab = { id: String(index), url, title: `Tab ${index}`, view: { webContents }, viewState: 'parked', thumbnail: 'data:image/jpeg;base64,' + 'A'.repeat(100000), thumbnailUrl: url };
  controller.tabs.set(tab.id, tab);
}
controller._activeTabId = '0';
const first = controller.getState();
assert.deepEqual(controller.getState(), first, 'reading state must not consume thumbnail updates');
assert.ok(first.tabs.every(tab => tab.thumbnail === null));
assert.equal(first.current.thumbnail, null);
assert.equal(controller.tabs.get('1').thumbnail.length, 100023, 'on-demand snapshot stays available');
const leanBytes = Buffer.byteLength(JSON.stringify(first));
const originalBytes = Buffer.byteLength(JSON.stringify({ ...first, tabs: [...controller.tabs.values()].map(tab => controller.tabSummary(tab)), current: controller.tabSummary(controller.getActive()) }));
assert.ok(leanBytes < originalBytes / 50, 'large snapshots must not ride on each state push');
const parked = controller.tabs.get('1');
controller.attachTabEvents(parked);
parked.view.webContents.emit('media-started-playing');
assert.equal(parked.view.webContents.throttled, false, 'playing background media remains unthrottled');
parked.view.webContents.emit('media-paused');
assert.equal(parked.view.webContents.throttled, true, 'paused background tab resumes throttling');
parked.viewState = 'live';
parked.view.webContents.emit('media-started-playing');
parked.view.webContents.emit('media-paused');
assert.equal(parked.view.webContents.throttled, false, 'visible tab stays unthrottled');
controller.notificationCancel?.();

// Lazy restored background tabs: no WebContentsView created until activated,
// full metadata preserved in restore snapshots, and seamless wake on click.
let createdViews = 0;
const loadedUrls = [];
const lazyController = new TabController({
  ownerId: 'lazy-test',
  container: { children: [], addChildView() {}, removeChildView() {} },
  createView: () => {
    createdViews += 1;
    const wc = new EventEmitter();
    wc.loadURL = (url) => { loadedUrls.push(url); return Promise.resolve(); };
    wc.setBackgroundThrottling = () => {};
    wc.setZoomFactor = () => {};
    wc.setWindowOpenHandler = () => {};
    wc.invalidate = () => {};
    wc.focus = () => {};
    return { webContents: wc, setVisible() {}, setBounds() {} };
  },
});
lazyController.createTab('https://example.com/bg-1', false, { id: 'bg-1', title: 'BG 1', favicon: 'https://example.com/favicon.ico', lazy: true });
lazyController.createTab('https://example.com/bg-2', false, { id: 'bg-2', title: 'BG 2', lazy: true });
assert.equal(createdViews, 0, 'lazy background tabs must not allocate WebContentsView before activation');
assert.equal(lazyController.getTab('bg-1').viewState, 'deferred');
const snapshot = lazyController.getRestoreSnapshot();
assert.equal(snapshot.tabs.length, 2, 'deferred tabs must stay in session restore snapshots');
assert.equal(snapshot.tabs[0].url, 'https://example.com/bg-1');
lazyController.activateTab('bg-1');
assert.equal(createdViews, 1, 'activating a deferred tab creates its view on demand');
assert.deepEqual(loadedUrls, ['https://example.com/bg-1']);
assert.equal(lazyController.getTab('bg-1').viewState, 'live');
lazyController.notificationCancel?.();

// Lazy history index: load() defers full-text indexing until first search.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/main/store.js');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-perf-'));
try {
  const storePath = path.join(tmpDir, 'data.json');
  const s1 = new Store({ filePath: storePath });
  s1.recordVisit({ url: 'https://example.com/fast-boot', title: 'Fast Boot' });
  s1.flush();
  const s2 = new Store({ filePath: storePath });
  s2.load();
  assert.equal(s2.historyIndexDirty, true, 'load() must defer history index construction');
  assert.equal(s2.historyIndex.size, 0, 'history index stays empty until searched');
  const hits = s2.queryHistory('fast-boot');
  assert.equal(hits.length, 1, 'queryHistory lazily builds index and returns matches');
  assert.equal(s2.historyIndexDirty, false);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`PASS: pure state, retained previews, media throttling, lazy restore, lazy history index; 30-tab payload ${originalBytes} -> ${leanBytes} bytes (${(100 * (1 - leanBytes / originalBytes)).toFixed(1)}% smaller).`);
