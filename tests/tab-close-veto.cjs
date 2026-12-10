const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { TabController } = require('../src/main/tab-controller.js');

class FakeWebContents extends EventEmitter {
  constructor(url) { super(); this.url = url; this.destroyed = false; }
  isDestroyed() { return this.destroyed; }
  setBackgroundThrottling() {}
  setZoomFactor() {}
  setAudioMuted() {}
  stopFindInPage() {}
  getURL() { return this.url; }
  getTitle() { return this.url; }
  setWindowOpenHandler(handler) { this.windowOpenHandler = handler; }
  close() { this.destroyed = true; this.emit('destroyed'); }
}

const controller = new TabController({
  ownerId: 'close-veto-test',
  container: { addChildView() {}, removeChildView() {} },
  createView: () => ({ webContents: new FakeWebContents('https://example.test/'), setVisible() {} }),
  onWindowShouldClose: () => false,
});

const id = controller.createTab('https://example.test/', true);
assert.equal(controller.closeTab(id), true);
assert.equal(controller.tabs.size, 1, 'a vetoed window close leaves a replacement tab');
assert.equal(controller.getActive()?.url, '', 'replacement tab is the home tab');
console.log('PASS: vetoed last-tab close keeps the window usable.');
