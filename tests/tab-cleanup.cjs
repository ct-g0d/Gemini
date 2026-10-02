const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { TabController } = require('../src/main/tab-controller.js');

class FakeWebContents extends EventEmitter {
  constructor(url) {
    super();
    this.url = url;
    this.destroyed = false;
    this.audioMuted = false;
    this.closeCalls = 0;
    this.navigationHistory = {
      getAllEntries: () => [{ url: this.url, title: this.url }],
      getActiveIndex: () => 0,
    };
  }

  isDestroyed() { return this.destroyed; }
  setBackgroundThrottling() {}
  setZoomFactor() {}
  setAudioMuted(value) { this.audioMuted = value; }
  stopFindInPage() {}
  getURL() { return this.url; }
  getTitle() { return this.url; }
  loadURL(url) { this.url = url; return Promise.resolve(); }
  setWindowOpenHandler(handler) { this.windowOpenHandler = handler; }
  close(options) {
    assert.deepEqual(options, { waitForBeforeUnload: false });
    assert.equal(this.audioMuted, true, 'audio is muted before native close');
    this.closeCalls += 1;
    this.destroyed = true;
    this.emit('destroyed');
  }
}

const container = {
  addChildView() {},
  removeChildView() {},
};
const records = [];
const controller = new TabController({
  ownerId: 'cleanup-test',
  container,
  createView: () => {
    const webContents = new FakeWebContents(`https://example.test/${records.length}`);
    const view = { webContents, setVisible() {} };
    const onEnter = () => {};
    const onLeave = () => {};
    webContents.on('enter-html-full-screen', onEnter);
    webContents.on('leave-html-full-screen', onLeave);
    view.__geminiCleanup = () => {
      webContents.removeListener('enter-html-full-screen', onEnter);
      webContents.removeListener('leave-html-full-screen', onLeave);
      view.__geminiCleanup = null;
    };
    records.push({ view, webContents });
    return view;
  },
});

const ids = [];
for (let index = 0; index < 50; index += 1) ids.push(controller.createTab(`https://example.test/${index}`, index === 0));
for (let index = 0; index < ids.length; index += 1) {
  const tab = controller.getTab(ids[index]);
  const { view, webContents } = records[index];
  assert.equal(controller.getTabForWebContents(webContents), tab, 'cache is populated before close');
  assert.equal(controller.closeTab(ids[index]), true, `tab ${index} closes`);
  assert.equal(webContents.closeCalls, 1, `tab ${index} uses native close once`);
  assert.equal(webContents.destroyed, true, `tab ${index} renderer is destroyed`);
  assert.equal(controller.webContentsTabCache.get(webContents), undefined, `tab ${index} cache entry is deleted`);
  assert.equal(tab.view, null, `tab ${index} view reference is cleared`);
  assert.equal(view.__geminiCleanup, null, `tab ${index} fullscreen cleanup is consumed`);
  assert.equal(webContents.listenerCount('enter-html-full-screen'), 0, `tab ${index} enter fullscreen listener is removed`);
  assert.equal(webContents.listenerCount('leave-html-full-screen'), 0, `tab ${index} leave fullscreen listener is removed`);
  assert.equal(webContents.eventNames().filter((event) => event !== 'destroyed').length, 0, `tab ${index} tracked listeners are removed`);
  assert.deepEqual(webContents.windowOpenHandler({}), { action: 'deny' }, `tab ${index} window-open handler is inert`);
}
assert.equal(controller.getRecentlyClosed().length, 25, 'recently closed history keeps its configured limit');
assert.ok(controller.getRecentlyClosed().every((snapshot) => !('view' in snapshot) && !('webContents' in snapshot)));
controller.notificationCancel?.();
console.log('PASS: 50 closed tabs release views, listeners, cache entries, and renderer references.');
