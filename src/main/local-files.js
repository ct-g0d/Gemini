const fs = require('node:fs/promises');
const path = require('node:path');
const {fileURLToPath,pathToFileURL} = require('node:url');
const {net} = require('electron');
const installed = new WeakSet();

const escape = text => String(text).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
function installLocalFiles(session) {
  if (installed.has(session)) return;
  installed.add(session);
  session.protocol.handle('file', async request => {
    let folder;
    try {
      folder = fileURLToPath(request.url);
      if (!(await fs.stat(folder)).isDirectory()) return net.fetch(request.url,{bypassCustomProtocolHandlers:true});
      const entries = await fs.readdir(folder,{withFileTypes:true});
      entries.sort((a,b)=>Number(b.isDirectory())-Number(a.isDirectory()) || a.name.localeCompare(b.name));
      const parent = path.dirname(folder);
      const rows = entries.map(entry=>`<li><a href="${escape(pathToFileURL(path.join(folder,entry.name)).href)}">${escape(entry.name)}${entry.isDirectory()?'/':''}</a></li>`).join('');
      const html = `<!doctype html><meta charset="utf-8"><title>${escape(folder)}</title><style>body{font:14px system-ui;margin:32px;color:#202124}h1{font-size:22px;font-weight:500}a{color:#1967d2}li{padding:8px 0}input{padding:10px;width:320px;max-width:90%}ul{list-style:none;padding:0}</style><h1>${escape(folder)}</h1>${parent!==folder?`<p><a href="${escape(pathToFileURL(parent).href)}">Parent directory</a></p>`:''}<input aria-label="Filter files" placeholder="Filter files"><ul>${rows}</ul><script>document.querySelector('input').oninput=e=>{for(const row of document.querySelectorAll('li'))row.hidden=!row.textContent.toLowerCase().includes(e.target.value.toLowerCase())}</script>`;
      return new Response(html,{headers:{'content-type':'text/html; charset=utf-8'}});
    } catch {
      return net.fetch(request.url,{bypassCustomProtocolHandlers:true});
    }
  });
}
module.exports = {installLocalFiles};
