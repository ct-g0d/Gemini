const {_electron}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const http=require('node:http');
(async()=>{
 const root=path.resolve(__dirname,'..');const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 const server=http.createServer((req,res)=>{res.setHeader('Set-Cookie','qaCookie=value; Path=/');res.end('<title>Library session</title><h1>Library session</h1>');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url=`http://127.0.0.1:${server.address().port}/`;
 const launch=()=>_electron.launch({executablePath:path.join(root,'node_modules/electron/dist/electron.exe'),args:[root,`--user-data-dir=${path.join(root,'.qa/library-session-profile')}`],env});
 async function shell(app) { for(let i=0;i<100;i++){for(const page of app.context().pages()){if(page.url().includes('/renderer/index.html') && await page.evaluate(()=>window.gemini && !window.gemini.isOverlay))return page;}await new Promise(resolve=>setTimeout(resolve,50));}throw new Error('Shell unavailable'); }
 let app=await launch();
 try {
  let page=await shell(app);await page.locator('.tab').first().waitFor();
  await page.evaluate(()=>window.gemini.updateSetting('general','continueWhereLeftOff',false));
  await page.evaluate(url=>window.gemini.navigate(url),url);
  await page.waitForFunction(()=>document.querySelector('.selected .tab-label').textContent==='Library session');
  assert.ok((await page.evaluate(()=>window.gemini.getCookies())).some(cookie=>cookie.name==='qaCookie'));
  await page.evaluate(()=>window.gemini.showPage('settings'));
  await page.locator('#library-nav').getByText('隐私和安全',{exact:true}).click();
  await page.getByRole('button',{name:'删除浏览数据',exact:true}).click();
  await page.locator('#popup input[name=cookies]').check();
  await page.locator('#popup').getByRole('button',{name:'删除数据',exact:true}).click();
  await page.locator('#popup').waitFor({state:'hidden'});
  assert.equal((await page.evaluate(()=>window.gemini.getCookies())).some(cookie=>cookie.name==='qaCookie'),false);
  await page.evaluate(()=>window.gemini.showPage('favorites'));
  await page.getByRole('button',{name:'新建文件夹',exact:true}).click();
  await page.locator('#popup input[name=title]').fill('QA folder');
  await page.locator('#popup').getByRole('button',{name:'创建',exact:true}).click();
  await page.locator('#library-content a').getByText('QA folder',{exact:true}).first().click();
  await page.getByRole('button',{name:'上一级',exact:true}).waitFor();
  await page.locator('#omnibox').fill('127.0.0.1');
  assert.ok(await page.locator('#address-suggestions option').count()>0);
  await page.evaluate(url=>window.gemini.navigate(url),url);
  await page.evaluate(url=>window.gemini.createTab(url+'second'),url);
  await page.evaluate(()=>window.gemini.updateSetting('general','continueWhereLeftOff',true));
  const before=(await page.evaluate(()=>window.gemini.getState())).tabs.map(tab=>tab.url);
  await app.close();app=await launch();page=await shell(app);await page.locator('.tab').first().waitFor();
  assert.deepEqual((await page.evaluate(()=>window.gemini.getState())).tabs.map(tab=>tab.url),before);
  await page.evaluate(()=>window.gemini.updateSetting('general','continueWhereLeftOff',false));
  console.log('PASS: webpage session cookies list/clear, folder create/open, local address suggestions, restart restores previous tabs.');
 } finally {await app.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
