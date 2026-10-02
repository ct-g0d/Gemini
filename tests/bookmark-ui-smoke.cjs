const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
(async()=>{
  const root=path.resolve(__dirname,'..');
  const server=http.createServer((req,res)=>res.end('<title>Bookmark test</title><h1>Bookmark test</h1>'));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const env={...process.env}; delete env.ELECTRON_RUN_AS_NODE;
  const app=await electron.launch({executablePath:process.env.GEMINI_EXE || path.join(root,'node_modules/electron/dist/electron.exe'),args:[...(!process.env.GEMINI_EXE ? [root] : []),`--user-data-dir=${path.join(root,'.qa/bookmark-profile')}`],env});
  try {
    const page=await app.firstWindow(); await page.locator('.tab').waitFor();
    const item=await page.evaluate(url=>window.gemini.addBookmark({title:'Context test',url,parentId:'root-bar'}),url);
    const bookmark=page.locator(`#bookmark-bar [data-bookmark-id="${item.id}"]`);
    await bookmark.click({button:'right'});
    await page.locator('#popup').getByText('修改…',{exact:true}).click();
    await page.locator('#popup input[name=title]').fill('Renamed bookmark');
    await page.locator('#popup').getByRole('button',{name:'保存',exact:true}).click();
    await page.waitForFunction(id=>document.querySelector(`#bookmark-bar [data-bookmark-id="${id}"]`).textContent==='Renamed bookmark',item.id);
    await page.evaluate(()=>window.gemini.updateSetting('appearance','bookmarkBar','always'));
    await page.evaluate(url=>window.gemini.navigate(url),url);
    await page.waitForFunction(()=>document.querySelector('.tab-label').textContent==='Bookmark test');
    await bookmark.click({button:'right'});
    const overlayCode=code=>app.evaluate(({BrowserWindow},code)=>BrowserWindow.getAllWindows()[0].contentView.children.at(-1).webContents.executeJavaScript(code),code);
    for(let i=0;i<40;i++){if(await overlayCode('document.querySelector("#popup")?.getAttribute("aria-label")==="书签菜单" && !document.querySelector("#popup").hidden'))break;await page.waitForTimeout(50);}
    assert.equal(await overlayCode('document.querySelector("#popup").getAttribute("aria-label")'),'书签菜单');
    await overlayCode('[...document.querySelectorAll("#popup button")].find(b=>b.textContent==="删除").click()');
    await bookmark.waitFor({state:'detached'});
    await page.evaluate(()=>window.gemini.showPage('home'));
    const folder=await page.evaluate(()=>window.gemini.createBookmarkFolder('Folder test','root-bar'));
    await page.evaluate(({url,id})=>window.gemini.addBookmark({title:'Child',url,parentId:id}),{url,id:folder.id});
    const folderNode=page.locator(`#bookmark-bar [data-bookmark-id="${folder.id}"]`);
    await folderNode.click({button:'right'});
    await page.locator('#popup').getByRole('button',{name:'删除',exact:true}).click();
    await page.locator('#popup').getByText('删除文件夹？',{exact:true}).waitFor();
    await page.locator('#popup').getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(await folderNode.count(),1);
    await folderNode.click({button:'right'});
    await page.locator('#popup').getByRole('button',{name:'删除',exact:true}).click();
    await page.locator('#popup').getByRole('button',{name:'删除文件夹及书签',exact:true}).click();
    await folderNode.waitFor({state:'detached'});
    console.log('PASS: bookmark right-click edit, native context menu over webpage, delete, non-empty folder confirmation/cancel/delete.');
  } finally {await app.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
