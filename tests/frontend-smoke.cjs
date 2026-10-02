// Run with Node and Playwright available through NODE_PATH.
const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

(async () => {
  const root = path.resolve(__dirname, '..');
  fs.mkdirSync(path.join(root, '.qa'), { recursive: true });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [root, `--user-data-dir=${path.join(root, '.qa/profile')}`],
    env,
  });
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('.tab').waitFor();
    assert.equal(await page.locator('.tab').count(), 1);
    await page.locator('#add-tab').click();
    await page.waitForFunction(() => document.querySelectorAll('.tab').length === 2);
    const before = await page.locator('.tab').evaluateAll(nodes => nodes.map(n => n.dataset.id));
    const first = await page.locator('.tab').first().boundingBox();
    const second = await page.locator('.tab').last().boundingBox();
    await page.mouse.move(first.x + 40, first.y + 15);
    await page.mouse.down();
    await page.mouse.move(first.x + 40 + first.width * .65, first.y + 15, { steps: 12 });
    await page.waitForFunction(() => new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.tab:not(.dragging)')).transform).m41 < -100);
    await page.screenshot({ path: path.join(root, '.qa/tab-drag-gap.png') });
    await page.mouse.move(second.x + second.width + 600, second.y + 15);
    const bounded = await page.locator('.dragging').boundingBox();
    assert.ok(bounded.x + bounded.width <= second.x + second.width + 1, 'drag stays inside the tab strip');
    await page.mouse.up();
    await page.waitForFunction(id => document.querySelector('.tab').dataset.id !== id, before[0]);
    assert.deepEqual(await page.locator('.tab').evaluateAll(nodes => nodes.map(n => n.dataset.id)), before.reverse());
    const order = await page.locator('.tab').evaluateAll(nodes => nodes.map(n => n.dataset.id));
    const cancelStart = await page.locator('.tab').first().boundingBox();
    await page.mouse.move(cancelStart.x + 40, cancelStart.y + 15);
    await page.mouse.down();
    await page.mouse.move(cancelStart.x + 330, cancelStart.y + 15, { steps: 10 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector('.dragging'));
    assert.deepEqual(await page.locator('.tab').evaluateAll(nodes => nodes.map(n => n.dataset.id)), order);
    await page.locator('.tab').first().click({ position: { x: 40, y: 15 } });
    await page.waitForFunction(() => document.querySelector('.tab').getAttribute('aria-selected') === 'true');
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    assert.equal(await page.locator('#new-tab').isVisible(), true);
    await page.locator('#menu-button').click();
    await page.locator('#popup').waitFor({ state: 'visible' });
    await page.screenshot({ path: path.join(root, '.qa/chrome-menu.png') });
    await page.keyboard.press('Escape');
    await page.locator('#fullscreen-window').click();
    await page.waitForFunction(async () => (await window.gemini.getState()).fullscreen);
    await page.locator('#fullscreen-window').click();
    await page.waitForFunction(async () => !(await window.gemini.getState()).fullscreen);
    await page.locator('.tab-close').last().click();
    await page.waitForFunction(() => document.querySelectorAll('.tab').length === 1);
    await page.mouse.move(600, 200);
    await page.screenshot({ path: path.join(root, '.qa/frontend.png') });
    await page.locator('#close-window').hover();
    assert.equal(await page.locator('#close-window .icon').evaluate(n => getComputedStyle(n).opacity), '1');
    await page.screenshot({ path: path.join(root, '.qa/hover.png') });
    await page.locator('#minimize-window').click();
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()), true);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore());
    assert.deepEqual(errors, []);
    const closed = app.waitForEvent('close');
    await page.locator('#close-window').click();
    await closed;
    console.log('PASS: launch, add/select/reorder/close tabs, visual buttons, fullscreen, minimize, close; no renderer errors.');
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
