const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { TabController, WATCHDOG_HANG_TIMEOUT_MS } = require('../src/main/tab-controller.js');

console.log('=== Tab Watchdog, Crash Recovery & Memory Cleanup Tests ===\n');

class FakeWebContents extends EventEmitter {
  constructor(url, title = 'Page Title') {
    super();
    this.url = url;
    this.title = title;
    this.destroyed = false;
    this.stopped = false;
    this.audioMuted = false;
    this.closeCalls = 0;
    this.destroyCalls = 0;
    this.throttled = false;
    this.zoomFactor = 1;
    this.historyRestored = null;
    this.navigationHistory = {
      entries: [{ url, title }],
      activeIndex: 0,
      getAllEntries: () => this.navigationHistory.entries,
      getActiveIndex: () => this.navigationHistory.activeIndex,
      restore: async (snapshot) => {
        this.historyRestored = snapshot;
        return true;
      },
    };
  }

  isDestroyed() { return this.destroyed; }
  isCrashed() { return false; }
  isCurrentlyAudible() { return false; }
  setBackgroundThrottling(val) { this.throttled = val; }
  setZoomFactor(val) { this.zoomFactor = val; }
  setAudioMuted(val) { this.audioMuted = val; }
  stop() { this.stopped = true; }
  getURL() { return this.url; }
  getTitle() { return this.title; }
  loadURL(url) { this.url = url; return Promise.resolve(); }
  setWindowOpenHandler(h) { this.windowOpenHandler = h; }
  close(options) {
    this.closeCalls += 1;
    // Note: in WebContentsView, close() does not necessarily destroy WebContents
  }
  destroy() {
    this.destroyCalls += 1;
    this.destroyed = true;
    this.emit('destroyed');
  }
}

class FakeView {
  constructor(webContents) {
    this.webContents = webContents;
    this.visible = false;
  }
  setVisible(val) { this.visible = val; }
  setBounds(b) { this.bounds = b; }
}

const container = {
  addChildView(v) { v.added = true; },
  removeChildView(v) { v.added = false; },
};

// 1. Test Tab Memory Cleanup on Close
console.log('1. Testing Tab Memory Cleanup on close...');
{
  const records = [];
  const controller = new TabController({
    ownerId: 'cleanup-test',
    container,
    createView: () => {
      const wc = new FakeWebContents('https://example.com/test');
      const v = new FakeView(wc);
      v.__geminiCleanup = () => { v.__geminiCleanup = null; };
      records.push({ wc, v });
      return v;
    },
  });

  const tabId = controller.createTab('https://example.com/test', true);
  const tab = controller.getTab(tabId);
  const { wc, v } = records[0];

  assert.equal(tab.view, v);
  assert.equal(wc.destroyCalls, 0);

  // Close tab
  const closed = controller.closeTab(tabId);
  assert.equal(closed, true);

  // Verify memory cleanup
  assert.equal(wc.stopped, true, 'webContents.stop() was called');
  assert.equal(wc.closeCalls, 1, 'webContents.close() was called');
  assert.equal(wc.destroyCalls, 1, 'webContents.destroy() was explicitly called to reclaim OS RAM');
  assert.equal(wc.isDestroyed(), true, 'webContents is marked destroyed');
  assert.equal(tab.view, null, 'tab.view reference is cleared');
  assert.equal(tab.savedState, null, 'tab.savedState reference is cleared');
  assert.equal(tab.eventBindings, null, 'tab.eventBindings is cleared');
  assert.equal(controller.webContentsTabCache.get(wc), undefined, 'tab cache is purged');

  controller.notificationCancel?.();
  console.log('   \u2713 Tab close fully terminates renderer and frees all references');
}

// 2. Test Auto-Save Tab State & Session Callback
console.log('2. Testing Auto-Save Tab State...');
{
  let savedSnapshot = null;
  const controller = new TabController({
    ownerId: 'autosave-test',
    container,
    createView: () => new FakeView(new FakeWebContents('https://example.com/page1', 'Page 1')),
    onTabStateSaved: (_tab, snapshot) => {
      savedSnapshot = snapshot;
    },
  });

  const tabId = controller.createTab('https://example.com/page1', true);
  const tab = controller.getTab(tabId);
  const wc = tab.view.webContents;

  // Simulate navigation
  wc.emit('did-navigate', {}, 'https://example.com/page2');
  assert.ok(savedSnapshot, 'State was auto-saved on did-navigate');
  assert.equal(savedSnapshot.url, 'https://example.com/page2');
  assert.ok(savedSnapshot.navigationHistory, 'Navigation history was captured in state');

  // Simulate title update
  wc.emit('page-title-updated', {}, 'Updated Title');
  assert.equal(tab.savedState.title, 'Updated Title');

  controller.notificationCancel?.();
  console.log('   \u2713 Auto-save captures URL, title, and full navigation history');
}

// 3. Test Watchdog on Frozen Tabs & Auto-Recovery
console.log('3. Testing Watchdog on Frozen Tabs...');
{
  let viewsCreated = 0;
  let lastWebContents = null;
  const controller = new TabController({
    ownerId: 'watchdog-test',
    container,
    createView: () => {
      viewsCreated += 1;
      const wc = new FakeWebContents(`https://example.com/page-${viewsCreated}`, `Title ${viewsCreated}`);
      lastWebContents = wc;
      return new FakeView(wc);
    },
  });

  const tabId = controller.createTab('https://example.com/frozen-page', true);
  const tab = controller.getTab(tabId);
  const originalWc = tab.view.webContents;

  // Initial navigation
  originalWc.emit('did-navigate', {}, 'https://example.com/frozen-page');
  assert.equal(viewsCreated, 1);

  // Tab becomes unresponsive (spins in infinite JS loop)
  originalWc.emit('unresponsive');
  assert.equal(tab.unresponsive, true);
  assert.ok(tab.unresponsiveSince > 0);
  assert.ok(tab.watchdogTimer, 'Watchdog timer scheduled');

  // Fast-forward or trigger watchdog check
  tab.unresponsiveSince = Date.now() - 12000; // 12 seconds ago (> 10s threshold)
  controller.checkWatchdog(10000);

  // Watchdog should terminate hung renderer and auto-recover since it is active
  assert.equal(originalWc.destroyCalls, 1, 'Original hung renderer was destroyed');
  assert.equal(viewsCreated, 2, 'New WebContents was created to recover the tab');
  assert.equal(tab.unresponsive, false, 'Unresponsive flag cleared');
  assert.equal(tab.crashed, false, 'Crashed flag cleared on recovery');
  assert.ok(lastWebContents.historyRestored, 'Navigation history was restored from auto-saved snapshot');

  // Test responsive event cancelling watchdog
  const secondWc = tab.view.webContents;
  secondWc.emit('unresponsive');
  assert.ok(tab.watchdogTimer);
  secondWc.emit('responsive');
  assert.equal(tab.unresponsive, false);
  assert.equal(tab.watchdogTimer, null, 'Watchdog timer cancelled when page responds');

  controller.notificationCancel?.();
  console.log('   \u2713 Watchdog terminates frozen renderers and recovers active tab with history');
}

// 4. Test Background Tab CPU Throttling
console.log('4. Testing CPU Throttling on Tab Switch...');
{
  const controller = new TabController({
    ownerId: 'throttling-test',
    container,
    createView: () => new FakeView(new FakeWebContents('https://example.com/test')),
  });

  const tab1Id = controller.createTab('https://example.com/1', true);
  const tab2Id = controller.createTab('https://example.com/2', false);
  const tab1 = controller.getTab(tab1Id);
  const tab2 = controller.getTab(tab2Id);

  // Background tab should be throttled
  assert.equal(tab2.view.webContents.throttled, true, 'Background tab is throttled');

  // Switching active tab: tab1 should be throttled immediately to save CPU
  controller.activateTab(tab2Id);
  assert.equal(tab1.view.webContents.throttled, true, 'Deactivated tab1 is immediately throttled');

  controller.notificationCancel?.();
  console.log('   \u2713 Background tabs are throttled to reduce CPU pressure');
}

console.log('\nAll Tab Watchdog, Recovery & Memory Cleanup Tests Passed!');
