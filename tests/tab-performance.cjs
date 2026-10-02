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
console.log(`PASS: pure state, retained previews, media throttling; 30-tab payload ${originalBytes} -> ${leanBytes} bytes (${(100 * (1 - leanBytes / originalBytes)).toFixed(1)}% smaller).`);
