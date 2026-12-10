const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
(async () => {
  let pending;
  let requested;
  const resourceRequested = new Promise(resolve => { requested = resolve; });
  const server = http.createServer((req,res) => {
    if (req.url === '/pending.js') { pending = res; requested(); return; }
    res.setHeader('Content-Type','text/html');
    res.end('<!doctype html><title>Loading test</title><h1>Loading</h1><script src="/pending.js"></script>');
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const root = path.resolve(__dirname,'..');
  const env = {...process.env}; delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({executablePath:path.join(root,'node_modules/electron/dist/electron.exe'),args:[root,`--user-data-dir=${path.join(root,'.qa/loading-profile')}`],env});
  try {
    const page = await app.firstWindow();
    await page.locator('.tab').waitFor();
    await page.locator('#add-tab').click();
    await page.waitForFunction(() => document.querySelectorAll('.tab').length === 2);
    const elapsed = await page.evaluate(async url => { const start = performance.now(); await window.gemini.navigate(url); return performance.now()-start; },`http://127.0.0.1:${server.address().port}/`);
    assert.ok(elapsed<1500,`navigation dispatch blocked for ${elapsed} ms`);
    await page.locator('.selected.loading').waitFor();
    const loadingIcon = await page.locator('.selected.loading > :first-child').evaluate(el => ({
      animation: getComputedStyle(el).animationName,
      transform: getComputedStyle(el).transform,
    }));
    assert.equal(loadingIcon.animation,'none'); assert.equal(loadingIcon.transform,'none');
    const before = await page.locator('.tab').evaluateAll(nodes => nodes.map(node=>node.dataset.id));
    const last = await page.locator('.tab').last().boundingBox();
    await page.mouse.move(last.x+40,last.y+15); await page.mouse.down();
    await page.mouse.move(last.x+40-last.width*.7,last.y+15,{steps:12});
    await page.waitForFunction(() => new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.tab:not(.dragging)')).transform).m41>100);
    await page.mouse.up();
    await page.waitForFunction(id => document.querySelector('.tab').dataset.id === id,before[1]);
    assert.equal(await page.locator('.selected.loading').count(),1,'drag completes while resource remains pending');
    await resourceRequested;
    pending.end('');
    await page.locator('.tab.loading').waitFor({state:'hidden'});
    const overlayCode = code => app.evaluate(({BrowserWindow},code) => BrowserWindow.getAllWindows()[0].contentView.children.at(-1).webContents.executeJavaScript(code),code);
    for (const kind of ['history','downloads']) {
      await page.locator(`#${kind}`).click();
      for (let i=0;i<40;i++) { if (await overlayCode('document.querySelector("#popup")?.classList.contains("recent-popup") && !document.querySelector("#popup").hidden')) break; await page.waitForTimeout(50); }
      assert.equal(await overlayCode('document.querySelector("#popup").classList.contains("recent-popup") && !document.querySelector("#popup").hidden'),true);
      assert.equal((await page.evaluate(()=>window.gemini.getState())).visiblePage,'browser');
      await overlayCode('window.gemini.dismissOverlay()');
    }
    await page.evaluate(()=>window.gemini.showPage('settings'));
    await page.getByRole('combobox',{name:'模式'}).waitFor();
    assert.equal(await page.locator('#library-nav button').count(),10);
    await page.getByRole('combobox',{name:'模式'}).selectOption('dark');
    await page.waitForFunction(()=>document.body.classList.contains('dark'));
    await page.locator('#library-nav').getByText('下载内容',{exact:true}).click();
    await page.getByRole('switch').check();
    assert.equal((await page.evaluate(()=>window.gemini.getSettings())).settings.downloads.askEveryTime,true);
    await page.getByRole('switch').uncheck();
    await page.locator('#library-search').fill('摄像头');
    assert.equal(await page.getByRole('combobox',{name:'摄像头'}).count(),1);
    await page.getByRole('combobox',{name:'摄像头'}).selectOption('block');
    assert.equal((await page.evaluate(()=>window.gemini.getSettings())).settings.sitePermissions.camera,'block');
    console.log(`PASS: navigation returns in ${Math.round(elapsed)} ms while response pending; loading spinner, drag gap/reorder, history/download native popups, settings categories/search/persistence.`);
  } finally { pending?.end(''); await app.close(); server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); }
})().catch(error=>{console.error(error);process.exitCode=1;});
