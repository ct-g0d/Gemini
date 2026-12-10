const assert = require('node:assert/strict');
const { registerIpc } = require('../src/main/ipc.js');

(async () => {
  const handlers = new Map();
  const sent = [];
  let finishProxy;
  const proxyPending = new Promise((resolve) => { finishProxy = resolve; });
  let current = { privacy: { proxyMode: 'system' }, appearance: { theme: 'light' } };
  const owner = {
    mode: 'normal',
    privateMode: false,
    shellWebContents: { send: (_channel, payload) => sent.push(payload.settings) },
    applySettings: (settings) => { owner.settings = settings; },
  };
  const appController = {
    windows: new Map([['owner', owner]]),
    resolveSender: () => owner,
    sessionManager: { applyProxy: () => proxyPending },
    store: {
      updateSetting(section, key, value) {
        current[section][key] = value;
        return structuredClone(current);
      },
      getSettings: () => structuredClone(current),
    },
  };
  registerIpc({ ipcMain: { handle: (channel, handler) => handlers.set(channel, handler), on() {} }, appController });
  const update = handlers.get('settings:update');
  const event = { sender: owner.shellWebContents };
  const slow = update(event, { section: 'privacy', key: 'proxyMode', value: 'direct' });
  await update(event, { section: 'appearance', key: 'theme', value: 'dark' });
  finishProxy(true);
  const result = await slow;
  assert.equal(result.settings.appearance.theme, 'dark', 'delayed proxy response preserves newer settings');
  assert.equal(owner.settings.appearance.theme, 'dark', 'delayed broadcast preserves newer controller settings');
  assert.ok(sent.every((settings) => settings.appearance.theme === 'dark'), 'all broadcasts preserve newer settings');
  console.log('PASS: delayed proxy IPC preserves newer settings.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
