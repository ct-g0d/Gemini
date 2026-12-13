const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const { PopupManager } = require('../src/main/popup-manager.js');

let createdOptions = null;
const manager = new PopupManager({ createWindow: (options) => { createdOptions = options; return { webContents: {} }; } });
let opened = null;
const openTab = (url, activate, options) => { opened = { url, activate, options }; return true; };

const nativeWindow = manager.handleWindowOpen({
  webContents: { getURL: () => 'https://x.com' },
  details: { url: 'https://grok.com', disposition: 'new-window' },
  openTab,
});
assert.equal(nativeWindow.action, 'allow');
assert.equal(typeof nativeWindow.createWindow, 'function');
nativeWindow.createWindow();
assert.equal(createdOptions.frame, true);
assert.equal(opened, null);

const foregroundTab = manager.handleWindowOpen({
  webContents: { getURL: () => 'https://x.com' },
  details: { url: 'https://example.com', disposition: 'foreground-tab' },
  openTab,
});
assert.deepEqual(foregroundTab, { action: 'deny' });
assert.deepEqual(opened, { url: 'https://example.com', activate: true, options: undefined });

opened = null;
const referrerTab = manager.handleWindowOpen({
  webContents: { getURL: () => 'https://myaccount.google.com/security' },
  details: {
    url: 'https://myaccount.google.com/download-codes',
    disposition: 'foreground-tab',
    referrer: { url: 'https://myaccount.google.com/security', policy: 'strict-origin-when-cross-origin' },
  },
  openTab,
});
assert.deepEqual(referrerTab, { action: 'deny' });
assert.deepEqual(opened, {
  url: 'https://myaccount.google.com/download-codes',
  activate: true,
  options: { httpReferrer: 'https://myaccount.google.com/security' },
});

opened = null;
const backgroundTab = manager.handleWindowOpen({
  webContents: { getURL: () => 'https://x.com' },
  details: { url: 'https://example.com', disposition: 'background-tab' },
  openTab,
});
assert.deepEqual(backgroundTab, { action: 'deny' });
assert.deepEqual(opened, { url: 'https://example.com', activate: false, options: undefined });

// POST form submissions targeting _blank must preserve postBody via native popup
opened = null;
const postDownload = manager.handleWindowOpen({
  webContents: { getURL: () => 'https://myaccount.google.com/security' },
  details: {
    url: 'https://myaccount.google.com/backup-codes/download',
    disposition: 'foreground-tab',
    postBody: { contentType: 'application/x-www-form-urlencoded', data: [{ type: 'rawData', bytes: Buffer.from('csrf=abc') }] },
  },
  openTab,
});
assert.equal(postDownload.action, 'allow');
assert.equal(opened, null);

// blob: target=_blank is allowed via native popup so opener session/blob store work
const blobPopup = manager.handleWindowOpen({
  webContents: { getURL: () => 'https://account.microsoft.com/security' },
  details: { url: 'blob:https://account.microsoft.com/1111-2222', disposition: 'foreground-tab' },
  openTab,
});
assert.equal(blobPopup.action, 'allow');

// data: target=_blank triggers webContents.downloadURL directly instead of being silently denied
let downloadedDataUrl = '';
const dataPopup = manager.handleWindowOpen({
  webContents: {
    getURL: () => 'https://account.microsoft.com/security',
    downloadURL: (u) => { downloadedDataUrl = u; },
  },
  details: { url: 'data:text/plain;charset=utf-8,1111-2222', disposition: 'foreground-tab' },
  openTab,
});
assert.deepEqual(dataPopup, { action: 'deny' });
assert.equal(downloadedDataUrl, 'data:text/plain;charset=utf-8,1111-2222');

// Helper popup that triggers will-download before navigating suppresses show() and closes cleanly
const fakeSession = new EventEmitter();
let shown = false;
let closed = false;
const fakePopupWc = Object.assign(new EventEmitter(), {
  id: 777,
  session: fakeSession,
  getURL: () => 'about:blank',
  getTitle: () => '',
  setWindowOpenHandler: () => {},
});
const fakePopupWin = Object.assign(new EventEmitter(), {
  webContents: fakePopupWc,
  isDestroyed: () => closed,
  show: () => { shown = true; },
  setTitle: () => {},
  close: () => { closed = true; fakePopupWin.emit('closed'); },
});
const dlManager = new PopupManager({ createWindow: () => fakePopupWin });
const dlResp = dlManager.handleWindowOpen({
  webContents: { id: 10, getURL: () => 'https://myaccount.google.com', once: () => {} },
  details: { url: 'blob:https://myaccount.google.com/abc', disposition: 'foreground-tab' },
});
dlResp.createWindow();
fakeSession.emit('will-download', {}, {}, fakePopupWc);
fakePopupWin.emit('ready-to-show');
assert.equal(shown, false, 'download-only popup must not flash visible window');
setTimeout(() => {
  assert.equal(closed, true, 'download-only popup auto-closes after triggering download');
  assert.equal(fakeSession.listenerCount('will-download'), 0, 'session listener cleaned up on close');
  console.log('PASS: popup routing, POST/blob/data backup-code downloads, referrer forwarding, and auto-closing download popups.');
}, 320);
