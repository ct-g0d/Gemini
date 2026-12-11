const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const { SEARCH_ENGINES } = require('./navigation');

function hostPattern(value) {
  if (value === '<all_urls>') value = '*://*/*';
  if (typeof value !== 'string' || value.length > 8192) return null;
  const match = /^(https?|\*):\/\/(\*|\*\.[^/]+|[^/*]+)\/.*$/.exec(value);
  if (!match) return null;
  try {
    const url = new URL(`https://${match[2].replace(/^\*\./, '').replace(/^\*$/, 'wildcard.invalid')}`);
    if (url.username || url.password || url.search || url.hash) return null;
    const port = /:(\d+)$/.exec(match[2])?.[1];
    return { scheme: match[1], host: match[2] === '*' ? '*' : (match[2].startsWith('*.') ? '*.' : '') + url.hostname, port: port ? String(Number(port)) : '' };
  } catch { return null; }
}
function hostCovers(grant, requested) {
  const a = hostPattern(grant), b = hostPattern(requested);
  if (!a || !b || (a.scheme !== '*' && a.scheme !== b.scheme) || (a.port && a.port !== b.port)) return false;
  return a.host === '*' || a.host === b.host || (a.host.startsWith('*.') && (b.host === a.host.slice(2) || b.host.endsWith(a.host.slice(1))));
}
function requiredOrigins(record) {
  const origins = [];
  for (const value of record.manifest.host_permissions || []) origins.push(value);
  for (const value of record.manifest.permissions || []) if (hostPattern(value)) origins.push(value);
  return origins;
}
function canAccess(record, url) {
  try {
    const target = new URL(url);
    if (target.username || target.password || !['http:', 'https:'].includes(target.protocol)) return false;
    const requested = `${target.protocol}//${target.hostname}:${target.port || (target.protocol === 'https:' ? '443' : '80')}/*`;
    for (const origin of requiredOrigins(record)) if (hostCovers(origin, requested)) return true;
    for (const origin of record.origins || []) if (hostCovers(origin, requested)) return true;
    return false;
  } catch { return false; }
}

function extensionPage(root, relative) {
  if (typeof relative !== 'string' || !relative || relative.includes('\\')) throw new Error('扩展页面路径无效');
  const result = path.resolve(root, relative);
  if (!result.startsWith(path.resolve(root) + path.sep)) throw new Error('扩展页面必须位于扩展目录内');
  return result;
}

async function readManifest(root) {
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'manifest.json'), 'utf8'));
  if (![2, 3].includes(manifest.manifest_version) || typeof manifest.name !== 'string' || typeof manifest.version !== 'string') throw new Error('不是有效的 Chrome 扩展');
  const newTabPage = manifest.chrome_url_overrides?.newtab;
  const popupPage = (manifest.action || manifest.browser_action)?.default_popup;
  if (newTabPage) await fs.access(extensionPage(root, newTabPage));
  if (popupPage) await fs.access(extensionPage(root, popupPage));
  return manifest;
}

class ExtensionManager {
  constructor({ appController, session, directory, dialog, BrowserWindow }) {
    Object.assign(this, { appController, session, directory, dialog, BrowserWindow });
    this.records = [];
    this.popups = new Map();
    this.busy = false;
    this.requests = new Map();
    this.writeChain = Promise.resolve();
  }
  save() {
    this.writeChain = this.writeChain.catch(() => {}).then(async () => {
      await fs.mkdir(this.directory, { recursive: true });
      const file = path.join(this.directory, 'installed.json');
      await fs.writeFile(file + '.tmp', JSON.stringify(this.records, null, 2));
      await fs.rename(file + '.tmp', file);
    });
    return this.writeChain;
  }
  hasEnabledNewTabOverrideSync() {
    try {
      const raw = require('node:fs').readFileSync(path.join(this.directory, 'installed.json'), 'utf8');
      const records = JSON.parse(raw);
      return Array.isArray(records) && records.some((record) => record?.enabled && record?.manifest?.chrome_url_overrides?.newtab);
    } catch {
      return false;
    }
  }
  async initialize() {
    try { this.records = JSON.parse(await fs.readFile(path.join(this.directory, 'installed.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!Array.isArray(this.records) || this.records.some(record => !/^[a-f0-9-]{36}$/.test(record.key))) throw new Error('扩展安装记录无效');
    this.session.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, '../extension-preload.js') });
    const loads = [];
    for (const record of this.records) {
      if (!record.enabled) continue;
      loads.push(this.load(record).catch((error) => { record.error = error.message; }));
    }
    await Promise.all(loads);
  }
  async load(record) {
    const extension = await this.session.extensions.loadExtension(path.join(this.directory, record.key));
    record.id = extension.id;
    record.manifest = extension.manifest;
    delete record.error;
  }
  async fetch(record, sender, args) {
    if (typeof args.id !== 'string' || args.id.length > 64 || !canAccess(record, args.url)) throw new Error('尚未授权访问此网站');
    if (args.body && (!(args.body instanceof Uint8Array) || args.body.byteLength > 64 * 1024 * 1024)) throw new Error('请求内容超过 64 MB');
    if (!['follow', 'error', 'manual', undefined].includes(args.redirect)) throw new Error('无效的重定向选项');
    const key = `${sender.id}:${args.id}`;
    if (this.requests.has(key)) throw new Error('重复的请求');
    const headers = new Headers(args.headers || []);
    for (const name of [...headers.keys()]) if (/^(host|cookie|cookie2|connection|origin|referer|content-length|sec-.*)$/i.test(name)) headers.delete(name);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);
    this.requests.set(key, { controller, record });
    let url = args.url, method = args.method || 'GET', body = args.body;
    try {
      for (let redirects = 0; redirects <= 20; redirects++) {
        if (!record.enabled || !canAccess(record, url)) throw new Error('尚未授权访问此网站');
        const response = await this.session.fetch(url, { method, headers, body, redirect: 'manual', credentials: args.credentials === 'include' ? 'include' : 'omit', cache: args.cache, signal: controller.signal });
        if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.has('location') && args.redirect !== 'manual') {
          await response.body?.cancel();
          if (args.redirect === 'error') throw new Error('请求不允许重定向');
          const next = new URL(response.headers.get('location'), url).href;
          if (new URL(next).origin !== new URL(url).origin) { headers.delete('authorization'); headers.delete('cookie'); }
          if ((response.status === 303 && method !== 'HEAD') || ([301, 302].includes(response.status) && method === 'POST')) { method = 'GET'; body = undefined; headers.delete('content-type'); }
          url = next;
          continue;
        }
        // ponytail: buffer at most 64 MiB; use streaming IPC if larger downloads are needed.
        const chunks = []; let size = 0;
        for await (const chunk of response.body || []) {
          size += chunk.byteLength;
          if (size > 64 * 1024 * 1024) { controller.abort(); throw new Error('响应内容超过 64 MB'); }
          chunks.push(Buffer.from(chunk));
        }
        if (!record.enabled || !canAccess(record, url)) throw new Error('网站访问权限已撤销');
        const responseHeaders = [];
        for (const header of response.headers) if (!/^set-cookie2?$/i.test(header[0])) responseHeaders.push(header);
        return { status: response.status, statusText: response.statusText, headers: responseHeaders, body: Buffer.concat(chunks), url, redirected: redirects > 0 };
      }
      throw new Error('重定向次数过多');
    } finally { clearTimeout(timer); this.requests.delete(key); }
  }
  list() {
    const result = [];
    for (const record of this.records) {
      result.push({
        key: record.key,
        name: record.manifest.name,
        version: record.manifest.version,
        enabled: record.enabled,
        error: record.error,
        popup: Boolean((record.manifest.action || record.manifest.browser_action)?.default_popup),
      });
    }
    return result;
  }
  newTabUrl() {
    const record = this.records.findLast(record => record.enabled && !record.error && record.id && this.session.extensions.getExtension(record.id) && record.manifest.chrome_url_overrides?.newtab);
    return record ? `chrome-extension://${record.id}/${record.manifest.chrome_url_overrides.newtab}` : '';
  }
  allows(url) { try { const parsed = new URL(url); return parsed.protocol === 'chrome-extension:' && Boolean(this.session.extensions.getExtension(parsed.hostname)); } catch { return false; } }
  async import(owner, kind) {
    if (!['directory', 'zip'].includes(kind)) throw new Error('无效的导入类型');
    const selected = await this.dialog.showOpenDialog(owner.browserWindow, { title: '导入扩展', properties: [kind === 'zip' ? 'openFile' : 'openDirectory'], ...(kind === 'zip' ? { filters: [{ name: '扩展 ZIP', extensions: ['zip'] }] } : {}) });
    if (selected.canceled) return false;
    const key = crypto.randomUUID();
    const destination = path.join(this.directory, key);
    await fs.mkdir(destination, { recursive: true });
    try {
      let source = selected.filePaths[0];
      if (kind === 'zip') {
        await execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($env:GEMINI_EXTENSION_ZIP)
try {
  $total = 0
  if ($archive.Entries.Count -gt 20000) { throw 'Too many ZIP entries' }
  foreach ($entry in $archive.Entries) {
    $target = [IO.Path]::GetFullPath([IO.Path]::Combine($env:GEMINI_EXTENSION_DEST, $entry.FullName))
    if (!$target.StartsWith($env:GEMINI_EXTENSION_DEST + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe ZIP path' }
    $total += $entry.Length
    if ($total -gt 536870912) { throw 'Extension exceeds 512 MB' }
  }
} finally { $archive.Dispose() }
[IO.Compression.ZipFile]::ExtractToDirectory($env:GEMINI_EXTENSION_ZIP, $env:GEMINI_EXTENSION_DEST)`], { windowsHide: true, env: { ...process.env, GEMINI_EXTENSION_ZIP: source, GEMINI_EXTENSION_DEST: destination } });
        source = destination;
      }
      const candidates = [source, path.join(source, 'dist')];
      for (const item of await fs.readdir(source, { withFileTypes: true })) if (item.isDirectory()) candidates.push(path.join(source, item.name), path.join(source, item.name, 'dist'));
      let root;
      for (const candidate of candidates) { try { await fs.access(path.join(candidate, 'manifest.json')); root = candidate; break; } catch {} }
      if (!root) throw new Error('未找到 manifest.json；请选择扩展成品目录');
      const manifest = await readManifest(root);
      const permissions = [...(manifest.permissions || []), ...(manifest.host_permissions || [])];
      const approval = await this.dialog.showMessageBox(owner.browserWindow, { type: 'question', title: '安装扩展', message: `安装 ${manifest.name} ${manifest.version}？`, detail: `请求权限：${permissions.join('、') || '无'}\n扩展将在普通浏览窗口运行。Electron 仅支持部分 Chrome 扩展 API。`, buttons: ['取消', '安装'], defaultId: 0, cancelId: 0 });
      if (approval.response !== 1) { await fs.rm(destination, { recursive: true, force: true }); return false; }
      if (root !== destination) {
        const staging = destination + '-copy';
        await fs.cp(root, staging, { recursive: true, filter: async sourcePath => { if ((await fs.lstat(sourcePath)).isSymbolicLink()) throw new Error('扩展目录不支持符号链接'); return true; } });
        await fs.rm(destination, { recursive: true, force: true });
        await fs.rename(staging, destination);
      }
      const record = { key, manifest, enabled: true, granted: [] };
      await this.load(record);
      this.records.push(record);
      try { await this.save(); } catch (error) { this.records.pop(); this.session.extensions.removeExtension(record.id); throw error; }
      return true;
    } catch (error) { await fs.rm(destination, { recursive: true, force: true }); await fs.rm(destination + '-copy', { recursive: true, force: true }); throw error; }
  }
  async change(key, action) {
    const record = this.records.find(record => record.key === key);
    if (!record || !['enable', 'disable', 'remove'].includes(action)) throw new Error('无效的扩展操作');
    if (action === 'enable') { await this.load(record); record.enabled = true; }
    else {
      record.enabled = false;
      for (const request of this.requests.values()) if (request.record === record) request.controller.abort();
      for (const [popup, context] of this.popups) if (context.record === record) popup.close();
      for (const owner of this.appController.windows.values()) {
        const affected = [];
        for (const tab of owner.tabs.tabs.values()) if (tab.url.startsWith(`chrome-extension://${record.id}/`)) affected.push(tab);
        if (affected.length && affected.length === owner.tabs.tabs.size) owner.createTab('', true);
        for (const tab of affected) owner.tabs.closeTab(tab.id);
      }
      this.session.extensions.removeExtension(record.id);
      if (action === 'remove') this.records = this.records.filter(item => item !== record);
    }
    await this.save();
    if (action === 'remove') await fs.rm(path.join(this.directory, record.key), { recursive: true, force: true });
    return true;
  }
  async popup(owner, key) {
    const record = this.records.find(record => record.key === key && record.enabled && !record.error);
    const relative = (record?.manifest.action || record?.manifest.browser_action)?.default_popup;
    if (!relative) throw new Error('扩展没有可用的弹出窗口');
    const win = new this.BrowserWindow({ parent: owner.browserWindow, width: 390, height: 520, resizable: false, show: false, autoHideMenuBar: true, title: record.manifest.name, webPreferences: { partition: this.session.partition || 'persist:main', sandbox: true, contextIsolation: true, nodeIntegration: false } });
    this.popups.set(win, { owner, record, tab: owner.tabs.getActive() });
    win.on('closed', () => this.popups.delete(win));
    win.on('blur', () => win.close());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => { if (!url.startsWith(`chrome-extension://${record.id}/`)) event.preventDefault(); });
    win.once('ready-to-show', () => require('./window-motion').showWindow(win, this.appController.store.getSettings()));
    try { await win.loadURL(`chrome-extension://${record.id}/${relative}`); } catch (error) { win.close(); throw error; }
    return true;
  }
  async bridge(event, method, args = {}) {
    if (typeof method !== 'string' || !args || typeof args !== 'object' || Array.isArray(args)) throw new Error('无效的扩展调用参数');
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame || event.sender.session !== this.session || !this.allows(frame.url)) throw new Error('不受信任的扩展调用');
    const id = new URL(frame.url).hostname;
    const record = this.records.find(record => record.id === id && record.enabled);
    if (!record) throw new Error('扩展未启用');
    let context = null;
    for (const [win, value] of this.popups) {
      if (win.webContents === event.sender) {
        context = value;
        break;
      }
    }
    let owner = context?.owner || null;
    if (!owner) {
      for (const candidate of this.appController.windows.values()) {
        for (const tab of candidate.tabs.tabs.values()) {
          if (tab.view?.webContents !== event.sender) continue;
          owner = candidate;
          break;
        }
        if (owner) break;
      }
    }
    if (!owner || owner.privateMode) throw new Error('扩展无法访问此窗口');
    if (method === 'network.fetch') return this.fetch(record, event.sender, args);
    if (method === 'network.abort') { this.requests.get(`${event.sender.id}:${args.id}`)?.controller.abort(); return; }
    if (method.startsWith('permissions.')) {
      const permissions = [...(record.manifest.permissions || []), ...(record.granted || [])];
      const required = requiredOrigins(record);
      const requested = args.permissions || [];
      const origins = args.origins || [];
      if (!Array.isArray(requested) || requested.some(item => item !== 'bookmarks') || !Array.isArray(origins) || origins.length > 100 || origins.some(origin => !hostPattern(origin))) return false;
      const granted = requested.every(item => permissions.includes(item)) && origins.every(origin => [...required, ...(record.origins || [])].some(value => hostCovers(value, origin)));
      if (method === 'permissions.contains') return granted;
      if (method === 'permissions.remove') {
        if (requested.some(item => record.manifest.permissions?.includes(item)) || origins.some(origin => required.some(value => hostCovers(value, origin)))) return false;
        record.granted = (record.granted || []).filter(item => !requested.includes(item));
        record.origins = (record.origins || []).filter(value => !origins.some(origin => hostCovers(origin, value) || hostCovers(value, origin)));
        for (const request of this.requests.values()) if (request.record === record) request.controller.abort();
        await this.save(); return true;
      }
      const declared = [...required, ...(record.manifest.optional_host_permissions || []), ...(record.manifest.optional_permissions || []).filter(value => hostPattern(value))];
      if (method !== 'permissions.request' || requested.some(item => ![...(record.manifest.optional_permissions || []), ...(record.manifest.permissions || [])].includes(item)) || origins.some(origin => !declared.some(value => hostCovers(value, origin)))) return false;
      if (granted) return true;
      const result = await this.dialog.showMessageBox(owner.browserWindow, { title: '扩展权限', message: `允许 ${record.manifest.name} 访问以下内容？`, detail: [...(requested.length ? ['浏览器书签'] : []), ...origins].join('\n'), buttons: ['拒绝', '允许'], defaultId: 0, cancelId: 0 });
      if (result.response !== 1) return false;
      record.granted = [...new Set([...(record.granted || []), ...requested])];
      record.origins = [...new Set([...(record.origins || []), ...origins])];
      await this.save(); return true;
    }
    const permissions = [...(record.manifest.permissions || []), ...(record.granted || [])];
    if (method === 'bookmarks.getTree' && permissions.includes('bookmarks')) {
      const items = this.appController.store.listBookmarks();
      const byParent = new Map();
      const roots = [];
      for (const item of items) {
        const parent = item.parentId || null;
        let siblings = byParent.get(parent);
        if (!siblings) {
          siblings = [];
          byParent.set(parent, siblings);
        }
        siblings.push(item);
        if (item.id === 'root-bar' || item.id === 'root-other') roots.push(item);
      }
      const children = (parentId) => {
        const result = [];
        for (const item of byParent.get(parentId) || []) {
          result.push({ id: item.id, parentId, title: item.title, ...(item.type === 'folder' ? { children: children(item.id) } : { url: item.url }) });
        }
        return result;
      };
      const rootChildren = [];
      for (const item of roots) rootChildren.push({ id: item.id, title: item.title, children: children(item.id) });
      return [{ id: '0', title: '', children: rootChildren }];
    }
    if (method === 'tabs.query' && context && permissions.includes('activeTab')) {
      const tab = context.tab;
      return tab && !tab.destroyed ? [{ id: tab.view?.webContents.id, active: true, url: tab.url, title: tab.title, favIconUrl: tab.favicon }] : [];
    }
    if (method === 'search.query' && permissions.includes('search')) {
      if (typeof args.text !== 'string' || args.text.length > 8192 || !['CURRENT_TAB', 'NEW_TAB', 'NEW_WINDOW', undefined].includes(args.disposition)) throw new Error('搜索参数无效');
      const engine = this.appController.store.getSettings()?.search?.engine;
      const url = `${SEARCH_ENGINES[engine] || SEARCH_ENGINES.Google}${encodeURIComponent(args.text)}`;
      if (args.disposition === 'NEW_WINDOW') this.appController.createWindow({ ensureInitialTab: false }).createTab(url, true);
      else if (args.disposition === 'NEW_TAB') owner.createTab(url, true);
      else owner.tabs.navigateActive(url);
      return;
    }
    throw new Error('未授权或尚未支持的扩展 API');
  }
}
module.exports = { ExtensionManager, extensionPage, readManifest, hostCovers, canAccess };
