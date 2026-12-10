const assert = require('node:assert/strict');
const { PopupManager } = require('../src/main/popup-manager.js');

let createdOptions = null;
const manager = new PopupManager({ createWindow: (options) => { createdOptions = options; return { webContents: {} }; } });
let opened = null;
const openTab = (url, activate) => { opened = { url, activate }; return true; };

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
assert.deepEqual(opened, { url: 'https://example.com', activate: true });

opened = null;
const backgroundTab = manager.handleWindowOpen({
  webContents: { getURL: () => 'https://x.com' },
  details: { url: 'https://example.com', disposition: 'background-tab' },
  openTab,
});
assert.deepEqual(backgroundTab, { action: 'deny' });
assert.deepEqual(opened, { url: 'https://example.com', activate: false });

console.log('PASS: new-window uses native popup; foreground/background tabs retain tab routing.');
