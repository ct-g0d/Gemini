const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
(async () => {
  const root = path.resolve(__dirname, '..');
  const server = http.createServer((req, res) => res.end('<!doctype html><title>Viewport verification</title><style>body{margin:0;background:#dcebdc;font:24px Arial}h1{padding:32px}footer{position:fixed;bottom:0;right:0;background:#174b29;color:white}</style><h1>Browser viewport verification</h1><a href="/second">Second page</a><footer>Bottom right corner</footer>'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ executablePath: process.env.GEMINI_EXE || path.join(root,'node_modules/electron/dist/electron.exe'), args:[...(!process.env.GEMINI_EXE ? [root] : []),`--user-data-dir=${path.join(root,'.qa/remote-profile')}`], env });
  try {
    const page = await app.firstWindow();
    await page.locator('.tab').waitFor();
    await page.evaluate(() => window.gemini.zoom('in'));
    await page.waitForFunction(() => Number(document.querySelector('#new-tab').style.zoom) > 1);
    await page.evaluate(() => window.gemini.zoom('reset'));
    await page.locator('#omnibox').fill(url);
    await page.locator('#omnibox').press('Enter');
    await page.waitForFunction(() => document.querySelector('.tab-label').textContent === 'Viewport verification');
    const geometry = () => app.evaluate(({BrowserWindow}) => {
      const win = BrowserWindow.getAllWindows()[0];
      const remote = win.contentView.children.find(view => view.webContents.getURL().startsWith('http:'));
      return { size:win.getContentSize(), bounds:remote.getBounds(), visible:remote.getVisible(), zoom:remote.webContents.getZoomFactor() };
    });
    const initial = await geometry();
    assert.equal(initial.bounds.x,0); assert.equal(initial.bounds.width,initial.size[0]);
    assert.equal(initial.bounds.y + initial.bounds.height,initial.size[1]);
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(1000,700));
    await page.waitForFunction(() => innerWidth <= 1000);
    const resized = await geometry();
    assert.equal(resized.bounds.width,resized.size[0]);
    assert.equal(resized.bounds.y + resized.bounds.height,resized.size[1]);
    await page.locator('#menu-button').click();
    await page.waitForFunction(async () => (await window.gemini.getState()).overlay.open);
    const overlayEval = code => app.evaluate(async ({BrowserWindow}, code) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.at(-1);
      return view.webContents.executeJavaScript(code);
    }, code);
    for (let i=0;i<30;i++) { if (await overlayEval('!document.querySelector("#popup").hidden')) break; await new Promise(resolve=>setTimeout(resolve,50)); }
    const overlay = await overlayEval('({visible:!document.querySelector("#popup").hidden, rect:document.querySelector("#popup").getBoundingClientRect().toJSON(), error:document.querySelector("#error").textContent})');
    assert.equal(overlay.visible,true); assert.equal(overlay.error,'');
    assert.ok(overlay.rect.right <= resized.size[0]);
    assert.ok(overlay.rect.top >= 75);
    assert.equal((await geometry()).visible,true);
    await overlayEval('document.querySelectorAll(".zoom-row button")[1].click()');
    for (let i=0;i<30 && (await geometry()).zoom===1;i++) await new Promise(resolve=>setTimeout(resolve,50));
    assert.ok((await geometry()).zoom>1,'menu zoom changes remote page');
    const screenshot = await app.evaluate(async ({BrowserWindow}) => {
      const image = await BrowserWindow.getAllWindows()[0].capturePage();
      return image.toPNG().toString('base64');
    });
    fs.writeFileSync(path.join(root,'.qa/remote-menu.png'),Buffer.from(screenshot,'base64'));
    await overlayEval('window.gemini.dismissOverlay()');
    await page.locator('#site-info').click();
    await page.waitForFunction(async () => (await window.gemini.getState()).overlay.open);
    for (let i=0;i<30;i++) { if (await overlayEval('document.querySelector("#popup").getAttribute("aria-label")==="网站信息"')) break; await new Promise(resolve=>setTimeout(resolve,50)); }
    const site = await overlayEval('document.querySelector("#popup").getBoundingClientRect().toJSON()');
    assert.ok(site.x < 250,'site information anchors beside address icon');
    await overlayEval('window.gemini.dismissOverlay()');
    await app.evaluate(async ({BrowserWindow}) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.find(view => view.webContents.getURL().startsWith('http:'));
      view.webContents.focus();
      BrowserWindow.getAllWindows()[0].show();
      BrowserWindow.getAllWindows()[0].focus();
      await view.webContents.executeJavaScript(`const video = document.createElement('video'); video.controls = true; document.body.append(video); const fullscreenButton = document.createElement('button'); fullscreenButton.textContent = 'Fullscreen'; fullscreenButton.style.cssText = 'position:fixed;top:0;left:0;width:200px;height:100px'; fullscreenButton.onclick = () => video.requestFullscreen().catch(error => window.fullscreenError = error.message); document.body.append(fullscreenButton)`);
      view.webContents.sendInputEvent({type:'mouseDown',x:50,y:30,button:'left',clickCount:1});
      view.webContents.sendInputEvent({type:'mouseUp',x:50,y:30,button:'left',clickCount:1});
    });
    await page.waitForFunction(async () => (await window.gemini.getState()).htmlFullscreen);
    await page.locator('header').waitFor({state:'hidden',timeout:3000});
    assert.equal(await page.locator('header').isVisible(), false);
    const full = await geometry();
    assert.equal(full.bounds.y, 0);
    assert.equal(full.bounds.width, full.size[0]);
    assert.equal(full.bounds.height, full.size[1]);
    assert.equal(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].isFullScreen()), true);
    const fullscreenElement = () => app.evaluate(async ({BrowserWindow}) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.find(view => view.webContents.getURL().startsWith('http:'));
      return view.webContents.executeJavaScript('document.fullscreenElement?.tagName');
    });
    for (let i=0;i<40 && await fullscreenElement() !== 'VIDEO';i++) await page.waitForTimeout(50);
    assert.equal(await fullscreenElement(),'VIDEO','the video itself enters HTML fullscreen');
    await app.evaluate(async ({BrowserWindow}) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.find(view => view.webContents.getURL().startsWith('http:'));
      await view.webContents.executeJavaScript('document.exitFullscreen().then(() => true)');
    });
    await page.waitForFunction(async () => !(await window.gemini.getState()).htmlFullscreen);
    await page.locator('header').waitFor({state:'visible'});
    assert.equal(await page.locator('header').isVisible(), true);
    assert.ok((await geometry()).bounds.y >= 87);
    console.log('PASS: local zoom, real navigation, viewport resize, native overlay, menu zoom, anchored site info, HTML fullscreen hides chrome and restores it on exit.');
  } finally { await app.close(); await new Promise(resolve=>server.close(resolve)); }
})().catch(error=>{console.error(error);process.exitCode=1;});



