const {_electron}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
(async()=>{
 const root=path.resolve(__dirname,'..');const folder=path.join(root,'.qa/local files 测试');fs.mkdirSync(folder,{recursive:true});
 const file=path.join(folder,'本地页面.html');fs.writeFileSync(file,'<title>Local file verification</title><h1>Local file verification</h1><p>find-me find-me</p>');
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 const app=await _electron.launch({executablePath:process.env.GEMINI_EXE || path.join(root,'node_modules/electron/dist/electron.exe'),args:[...(!process.env.GEMINI_EXE?[root]:[]),`--user-data-dir=${path.join(root,'.qa/local-files-profile')}`],env});
 try {
  const page=await app.firstWindow();await page.locator('.tab').waitFor();
  await app.evaluate(({dialog},{file,folder})=>{dialog.showOpenDialog=async(_win,options)=>({canceled:false,filePaths:[options.properties.includes('openDirectory')?folder:file]});},{file,folder});
  await page.keyboard.press('Control+o');
  await page.waitForFunction(()=>document.querySelector('.selected .tab-label').textContent==='Local file verification');
  assert.equal((await page.evaluate(()=>window.gemini.getState())).tabs.length,2);
  for(let i=0;i<80;i++){if(!(await page.evaluate(()=>window.gemini.getState())).current.loading)break;await page.waitForTimeout(50);}
  const found=await page.evaluate(()=>window.gemini.findInPage('find-me',{findNext:false}));assert.equal(found.matches,2);
  const saved=path.join(folder,'saved.html');
  await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},saved);
  await page.evaluate(()=>window.gemini.savePage());
  assert.ok(fs.readFileSync(saved,'utf8').includes('Local file verification'));
  await page.evaluate(()=>window.gemini.openLocal('folder'));
  for(let i=0;i<80;i++){if((await page.evaluate(()=>window.gemini.getState())).current.loading===false)break;await page.waitForTimeout(50);}
  const state=await page.evaluate(()=>window.gemini.getState());
  assert.equal(state.current.failed,false,'directory index loads');
  const remote=app.context().pages().find(p=>p.url()===state.current.url);
  assert.ok(remote);
  assert.ok((await remote.locator('body').innerText()).includes('本地页面.html'),'directory lists local filenames');
  await remote.getByRole('link',{name:'本地页面.html',exact:true}).click();
  await remote.waitForFunction(()=>document.title==='Local file verification');
  const count=(await page.evaluate(()=>window.gemini.getState())).tabs.length;
  await app.evaluate(({BrowserWindow})=>{
    const view=BrowserWindow.getAllWindows()[0].contentView.children.find(view=>view.getVisible() && !view.webContents.getURL().includes('renderer/index.html'));
    view.webContents.focus();
    view.webContents.sendInputEvent({type:'keyDown',keyCode:'O',modifiers:['control']});
    view.webContents.sendInputEvent({type:'keyUp',keyCode:'O',modifiers:['control']});
  });
  await page.waitForFunction(count=>document.querySelectorAll('.tab').length===count+1,count);
  console.log('PASS: Ctrl+O from shell and webpage, native file/folder picker routing, Unicode local paths, directory index/link navigation, page save and find count.');
 } finally {await app.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
