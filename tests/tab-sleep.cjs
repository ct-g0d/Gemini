const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { AppController } = require('../src/main/app-controller.js');
const { TabController } = require('../src/main/tab-controller.js');

class FakeWebContents extends EventEmitter {
  constructor(url) {
    super();
    this.url = url;
    this.title = url;
    this.destroyed = false;
    this.audible = false;
    this.vetoClose = false;
    this.deferClose = false;
    this.throttled = false;
    this.navigationHistory = {
      entries: [{ url, title: 'Page', pageState: 'saved-form-and-scroll' }],
      activeIndex: 0,
      restoreOptions: null,
      getAllEntries: () => this.navigationHistory.entries,
      getActiveIndex: () => this.navigationHistory.activeIndex,
      restore: async (options) => { this.navigationHistory.restoreOptions = options; },
    };
  }

  isDestroyed() { return this.destroyed; }
  isCurrentlyAudible() { return this.audible; }
  setBackgroundThrottling(value) { this.throttled = value; }
  setZoomFactor() {}
  setAudioMuted() {}
  getURL() { return this.url; }
  getTitle() { return this.title; }
  loadURL(url) { this.url = url; return Promise.resolve(); }
  close(options) {
    assert.deepEqual(options, { waitForBeforeUnload: true });
    if (this.vetoClose) return this.emit('will-prevent-unload');
    if (this.deferClose) return;
    this.destroyed = true;
    this.emit('destroyed');
  }
  completeClose() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('destroyed');
  }
}

class FakeView {
  constructor(webContents) { this.webContents = webContents; this.visible = false; }
  setVisible(value) { this.visible = value; }
  setBounds(bounds) { this.bounds = bounds; }
}

const container = {
  addChildView(view) { view.added = true; },
  removeChildView(view) { view.added = false; },
};
const views = [];

(async () => {
const controller = new TabController({
  ownerId: 'sleep-test',
  container,
  createView: () => {
    const view = new FakeView(new FakeWebContents(`https://example.test/${views.length}`));
    view.__geminiCleanup = () => { view.__geminiCleanup = null; };
    views.push(view);
    return view;
  },
});

const activeId = controller.createTab('https://example.test/active', true);
const sleepId = controller.createTab('https://example.test/sleep', false);
const vetoId = controller.createTab('https://example.test/veto', false);
const activeView = controller.tabs.get(activeId).view.webContents;
activeView.emit('unresponsive');
const markedUnresponsive = controller.getState().current.unresponsive;
activeView.emit('responsive');
const responsiveAgain = controller.getState().current.unresponsive;
activeView.emit('unresponsive');
activeView.emit('render-process-gone');
assert.deepEqual({ markedUnresponsive, responsiveAgain, crashed: controller.getState().current.crashed, unresponsiveAfterCrash: controller.getState().current.unresponsive }, {
  markedUnresponsive: true,
  responsiveAgain: false,
  crashed: true,
  unresponsiveAfterCrash: false,
}, 'hung renderer state is surfaced, cleared on recovery, and cleared on crash');
controller.tabs.get(sleepId).loading = false;
controller.tabs.get(vetoId).loading = false;
const idleAt = new Date(Date.now() - 181000).toISOString();
controller.tabs.get(sleepId).lastActiveAt = idleAt;
controller.tabs.get(sleepId).view.webContents.navigationHistory.entries[0].url = 'https://example.test/sleep';
controller.tabs.get(vetoId).view.webContents.navigationHistory.entries[0].url = 'https://example.test/veto';
controller.tabs.get(vetoId).view.webContents.vetoClose = true;
const sleepingWebContents = controller.tabs.get(sleepId).view.webContents;
const sleepingView = controller.tabs.get(sleepId).view;
controller.getTabForWebContents(sleepingWebContents);

assert.equal(controller.sleepTab(activeId), false, 'active tabs cannot sleep synchronously');
assert.equal(await controller.sleepTab(sleepId), true, 'inactive HTTP tab sleeps');
const sleeping = controller.tabs.get(sleepId);
assert.equal(sleeping.view, null);
assert.equal(sleeping.viewState, 'sleeping');
assert.equal(sleeping.sleepSnapshot.entries[0].pageState, 'saved-form-and-scroll');
assert.equal(sleepingView.__geminiCleanup, null);
assert.equal(controller.webContentsTabCache.get(sleepingWebContents), undefined);
assert.equal(controller.sleepTab(sleepId), false, 'sleep is idempotent synchronously');

assert.equal(await controller.wakeTab(sleepId), true, 'sleeping tab wakes');
const awake = controller.tabs.get(sleepId);
assert.ok(awake.view);
assert.deepEqual(awake.view.webContents.navigationHistory.restoreOptions, awake.sleepSnapshot || {
  entries: [{ url: 'https://example.test/sleep', title: 'Page', pageState: 'saved-form-and-scroll' }],
  index: 0,
});
assert.equal(awake.sleepSnapshot, null);

awake.lastActiveAt = idleAt;
awake.loading = false;
assert.equal(await controller.sleepTab(sleepId), true, 'an idle tab can sleep again');
assert.equal(await controller.activateTab(sleepId), true, 'activating a sleeping tab wakes it');
assert.equal(controller.activeTabId, sleepId);

const raceId = controller.createTab('https://example.test/race', false);
const raceTab = controller.tabs.get(raceId);
raceTab.loading = false;
raceTab.lastActiveAt = idleAt;
awake.lastActiveAt = idleAt;
const raceView = raceTab.view;
raceView.webContents.deferClose = true;
const raceSleep = controller.sleepTab(raceId);
assert.equal(raceTab.sleepInFlight, true, 'sleep marks the tab while close is pending');
assert.equal(controller.activateTab(raceId), true, 'activation can arrive while sleep close is pending');
raceView.webContents.completeClose();
assert.equal(await raceSleep, true, 'the pending sleep completes');
const recoveredRace = controller.tabs.get(raceId);
assert.equal(controller.activeTabId, raceId, 'the raced tab remains active');
assert.ok(recoveredRace.view && recoveredRace.view !== raceView, 'the raced tab gets a fresh view');
assert.equal(recoveredRace.viewState, 'live', 'the raced tab is visible after recovery');
assert.equal(await controller.sleepTab(sleepId), false, 'a tab gets the full idle window after switching away');
recoveredRace.lastActiveAt = idleAt;
controller.createTab('https://example.test/opened', true);
assert.equal(await controller.sleepTab(raceId), false, 'opening a tab refreshes the outgoing idle window');

const vetoTab = controller.tabs.get(vetoId);
const vetoView = vetoTab.view;
assert.equal(await controller.sleepTab(vetoId), false, 'recently active tabs stay live');
vetoTab.lastActiveAt = idleAt;
assert.equal(await controller.sleepTab(vetoId), false, 'beforeunload veto blocks sleep');
assert.equal(vetoTab.view, vetoView);
assert.equal(vetoTab.viewState, 'parked');
assert.equal(vetoTab.eventController, controller);

vetoTab.loading = true;
assert.equal(await controller.sleepTab(vetoId), false, 'loading tabs stay live');
vetoTab.loading = false;
vetoTab.mediaPlaying = true;
assert.equal(await controller.sleepTab(vetoId), false, 'playing tabs stay live');
vetoTab.mediaPlaying = false;
vetoTab.view.webContents.audible = true;
assert.equal(await controller.sleepTab(vetoId), false, 'audible tabs stay live');
vetoTab.view.webContents.audible = false;
const activeDownloadSourceTabIds = new Set([String(vetoTab.view.webContents.id)]);
controller.isTabBusy = (tab, sourceTabIds = null) => (sourceTabIds || activeDownloadSourceTabIds).has(String(tab.view?.webContents?.id));
assert.equal(await controller.sleepTab(vetoId), false, 'tabs with active downloads stay live');
assert.equal(await controller.sleepTab(vetoId, activeDownloadSourceTabIds), false, 'sweep busy set keeps tabs live');
controller.isTabBusy = () => false;
vetoTab.sleepInFlight = true;
assert.equal(await controller.sleepTab(vetoId), false, 'in-flight tabs stay live');

controller.notificationCancel?.();
let activeRecordLookups = 0;
const sweepSets = new Set();
const sweepController = {
  closed: false,
  privateMode: false,
  downloads: { getActiveRecords: (privateMode) => {
    assert.equal(privateMode, false);
    activeRecordLookups += 1;
    return [{ sourceTabId: String(vetoView.webContents.id) }];
  } },
  tabs: {
    tabs: new Map([['one', {}], ['two', {}], ['three', {}]]),
    sleepTab: (_tab, sourceTabIds) => { sweepSets.add(sourceTabIds); return false; },
  },
};
AppController.prototype.sweepIdleTabs.call({ windows: new Map([['test', sweepController]]) });
assert.equal(activeRecordLookups, 1, 'active downloads are read once per controller sweep');
assert.equal(sweepSets.size, 1, 'one active source set is shared across tabs');
assert.equal([...sweepSets][0].has(String(vetoView.webContents.id)), true, 'source tab remains protected');
console.log('PASS: controller tab sleep guards, beforeunload veto, WebContents recreation, and history PageState restore.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
