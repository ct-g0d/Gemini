const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const { SEARCH_ENGINES } = require('./navigation');

const MAX_STORAGE_BYTES = 10 * 1024 * 1024;
const BLOCKED_STORAGE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeStorageObject(value) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [k, v] of Object.entries(value)) {
    if (!BLOCKED_STORAGE_KEYS.has(k) && v !== undefined) out[k] = v;
  }
  return out;
}

function hostPattern(value) {
  if (value === '<all_urls>') value = '*://*/*';
  const match = typeof value === 'string' && value.length <= 8192 && /^(https?|\*):\/\/(\*|\*\.[^/]+|[^/*]+)\/.*$/.exec(value);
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
const requiredOrigins = (record) => [...(record.manifest.host_permissions || []), ...(record.manifest.permissions || []).filter(hostPattern)];
function canAccess(record, url) {
  try {
    const t = new URL(url);
    if (t.username || t.password || !['http:', 'https:'].includes(t.protocol)) return false;
    const requested = `${t.protocol}//${t.hostname}:${t.port || (t.protocol === 'https:' ? '443' : '80')}/*`;
    return [...requiredOrigins(record), ...(record.origins || [])].some((o) => hostCovers(o, requested));
  } catch { return false; }
}
function extensionPage(root, relative) {
  if (typeof relative !== 'string' || !relative || relative.includes('\\')) throw new Error('Invalid extension page path');
  const result = path.resolve(root, relative);
  if (!result.startsWith(path.resolve(root) + path.sep)) throw new Error('Extension page must reside within the extension directory');
  return result;
}
async function readManifest(root) {
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'manifest.json'), 'utf8'));
  if (![2, 3].includes(manifest.manifest_version) || typeof manifest.name !== 'string' || typeof manifest.version !== 'string') throw new Error('Not a valid Chrome extension');
  for (const page of [manifest.chrome_url_overrides?.newtab, (manifest.action || manifest.browser_action)?.default_popup]) {
    if (page) await fs.access(extensionPage(root, page));
  }
  return manifest;
}

class ExtensionManager {
  constructor({ appController, session, directory, dialog, BrowserWindow }) {
    Object.assign(this, { appController, session, directory, dialog, BrowserWindow });
    this.records = []; this.popups = new Map(); this.busy = false; this.requests = new Map(); this.writeChain = Promise.resolve(); this.storageChains = new Map(); this.preloadRegistered = false;
  }
  storagePath(key) {
    if (typeof key !== 'string' || !/^[a-f0-9-]{36}$/.test(key)) throw new Error('Invalid extension key');
    return path.join(this.directory, '.storage', `${key}.json`);
  }
  withStorageLock(key, fn) {
    const prev = this.storageChains.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.storageChains.set(key, next);
    next.finally(() => { if (this.storageChains.get(key) === next) this.storageChains.delete(key); });
    return next;
  }
  async readStorage(key) {
    try {
      const parsed = JSON.parse(await fs.readFile(this.storagePath(key), 'utf8'));
      return sanitizeStorageObject(parsed);
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  }
  async writeStorage(key, data) {
    const serialized = JSON.stringify(sanitizeStorageObject(data));
    if (Buffer.byteLength(serialized, 'utf8') > MAX_STORAGE_BYTES) throw new Error('Extension storage exceeds 10 MB');
    const file = this.storagePath(key);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    await fs.writeFile(tmp, serialized, 'utf8');
    await fs.rename(tmp, file);
  }
  resolveTargetUrl(record, rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) throw new Error('Invalid tab URL');
    let parsed;
    try { parsed = new URL(rawUrl.trim()); } catch { throw new Error('Invalid tab URL'); }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      if (parsed.username || parsed.password) throw new Error('Invalid tab URL');
      return parsed.href;
    }
    if (parsed.protocol === 'chrome-extension:' && parsed.hostname === record.id) {
      const rel = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
      if (!rel || rel.includes('\\')) throw new Error('Invalid extension page path');
      extensionPage(path.join(this.directory, record.key), rel);
      return parsed.href;
    }
    throw new Error('URL scheme is not allowed');
  }
  ensurePreloadRegistered() {
    if (this.preloadRegistered || typeof this.session?.registerPreloadScript !== 'function') return;
    this.preloadRegistered = true;
    this.session.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, '../extension-preload.js') });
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
      const records = JSON.parse(require('node:fs').readFileSync(path.join(this.directory, 'installed.json'), 'utf8'));
      return Array.isArray(records) && records.some((r) => r?.enabled && r?.manifest?.chrome_url_overrides?.newtab);
    } catch { return false; }
  }
  async initialize() {
    try { this.records = JSON.parse(await fs.readFile(path.join(this.directory, 'installed.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!Array.isArray(this.records) || this.records.some((r) => !/^[a-f0-9-]{36}$/.test(r.key))) throw new Error('Invalid extension registry');
    const enabled = this.records.filter((r) => r.enabled);
    if (enabled.length) this.ensurePreloadRegistered();
    await Promise.all(enabled.map((r) => this.load(r).catch((e) => { r.error = e.message; })));
  }
  async load(record) {
    this.ensurePreloadRegistered();
    const extension = await this.session.extensions.loadExtension(path.join(this.directory, record.key));
    record.id = extension.id; record.manifest = extension.manifest; delete record.error;
  }
  async fetch(record, sender, args) {
    if (typeof args.id !== 'string' || args.id.length > 64 || !canAccess(record, args.url)) throw new Error('Access to this site has not been granted');
    if (args.body && (!(args.body instanceof Uint8Array) || args.body.byteLength > 64 * 1024 * 1024)) throw new Error('Request body exceeds 64 MB');
    if (!['follow', 'error', 'manual', undefined].includes(args.redirect)) throw new Error('Invalid redirect option');
    const key = `${sender.id}:${args.id}`;
    if (this.requests.has(key)) throw new Error('Duplicate request');
    const headers = new Headers(args.headers || []);
    for (const name of [...headers.keys()]) if (/^(host|cookie|cookie2|connection|origin|referer|content-length|sec-.*)$/i.test(name)) headers.delete(name);
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 120000);
    this.requests.set(key, { controller, record });
    let url = args.url, method = args.method || 'GET', body = args.body;
    try {
      for (let redirects = 0; redirects <= 20; redirects++) {
        if (!record.enabled || !canAccess(record, url)) throw new Error('Access to this site has not been granted');
        const res = await this.session.fetch(url, { method, headers, body, redirect: 'manual', credentials: args.credentials === 'include' ? 'include' : 'omit', cache: args.cache, signal: controller.signal });
        if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.has('location') && args.redirect !== 'manual') {
          await res.body?.cancel();
          if (args.redirect === 'error') throw new Error('Redirects are not allowed for this request');
          const next = new URL(res.headers.get('location'), url).href;
          if (new URL(next).origin !== new URL(url).origin) { headers.delete('authorization'); headers.delete('cookie'); }
          if ((res.status === 303 && method !== 'HEAD') || ([301, 302].includes(res.status) && method === 'POST')) { method = 'GET'; body = undefined; headers.delete('content-type'); }
          url = next; continue;
        }
        // ponytail: buffer at most 64 MiB; use streaming IPC if larger downloads are needed.
        const chunks = []; let size = 0;
        for await (const chunk of res.body || []) {
          if ((size += chunk.byteLength) > 64 * 1024 * 1024) { controller.abort(); throw new Error('Response body exceeds 64 MB'); }
          chunks.push(Buffer.from(chunk));
        }
        if (!record.enabled || !canAccess(record, url)) throw new Error('Site access permission was revoked');
        return { status: res.status, statusText: res.statusText, headers: [...res.headers].filter(([k]) => !/^set-cookie2?$/i.test(k)), body: Buffer.concat(chunks), url, redirected: redirects > 0 };
      }
      throw new Error('Too many redirects');
    } finally { clearTimeout(timer); this.requests.delete(key); }
  }
  list() {
    return this.records.map((r) => ({
      id: r.key, key: r.key, name: r.manifest.name, version: r.manifest.version,
      desc: r.manifest.description || r.description || '',
      enabled: r.enabled, error: r.error, popup: Boolean((r.manifest.action || r.manifest.browser_action)?.default_popup),
    }));
  }
  newTabUrl() {
    const r = this.records.findLast((x) => x.enabled && !x.error && x.id && this.session.extensions.getExtension(x.id) && x.manifest.chrome_url_overrides?.newtab);
    return r ? `chrome-extension://${r.id}/${r.manifest.chrome_url_overrides.newtab}` : '';
  }
  allows(url) { try { const u = new URL(url); return u.protocol === 'chrome-extension:' && Boolean(this.session.extensions.getExtension(u.hostname)); } catch { return false; } }
  async import(owner, kind) {
    if (!['directory', 'zip'].includes(kind)) throw new Error('Invalid import type');
    owner.beginNativeDialog?.();
    let selected;
    try { selected = await this.dialog.showOpenDialog(owner.browserWindow, { title: 'Import Extension', properties: [kind === 'zip' ? 'openFile' : 'openDirectory'], ...(kind === 'zip' ? { filters: [{ name: 'Extension ZIP', extensions: ['zip'] }] } : {}) }); }
    finally { owner.endNativeDialog?.(); }
    if (selected.canceled) return false;
    const key = crypto.randomUUID(), destination = path.join(this.directory, key);
    await fs.mkdir(destination, { recursive: true });
    try {
      let source = selected.filePaths[0];
      if (kind === 'zip') {
        const ps = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.IO.Compression.FileSystem;"
          + "$a=[IO.Compression.ZipFile]::OpenRead($env:GEMINI_EXTENSION_ZIP);try{$t=0;if($a.Entries.Count -gt 20000){throw 'Too many ZIP entries'}"
          + "foreach($e in $a.Entries){$p=[IO.Path]::GetFullPath([IO.Path]::Combine($env:GEMINI_EXTENSION_DEST,$e.FullName));"
          + "if(!$p.StartsWith($env:GEMINI_EXTENSION_DEST+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Unsafe ZIP path'}"
          + "$t+=$e.Length;if($t -gt 536870912){throw 'Extension exceeds 512 MB'}}}finally{$a.Dispose()};"
          + "[IO.Compression.ZipFile]::ExtractToDirectory($env:GEMINI_EXTENSION_ZIP,$env:GEMINI_EXTENSION_DEST)";
        await execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, env: { ...process.env, GEMINI_EXTENSION_ZIP: source, GEMINI_EXTENSION_DEST: destination } });
        source = destination;
      }
      const candidates = [source, path.join(source, 'dist')];
      for (const item of await fs.readdir(source, { withFileTypes: true })) if (item.isDirectory()) candidates.push(path.join(source, item.name), path.join(source, item.name, 'dist'));
      let root;
      for (const c of candidates) { try { await fs.access(path.join(c, 'manifest.json')); root = c; break; } catch {} }
      if (!root) throw new Error('manifest.json not found; select a built extension directory');
      const manifest = await readManifest(root), permissions = [...(manifest.permissions || []), ...(manifest.host_permissions || [])];
      owner.beginNativeDialog?.();
      let approval;
      try { approval = await this.dialog.showMessageBox(owner.browserWindow, { type: 'question', title: 'Install Extension', message: `Install ${manifest.name} ${manifest.version}?`, detail: `Requested permissions: ${permissions.join(', ') || 'None'}\nExtensions run in standard browser windows. Electron supports a subset of Chrome extension APIs.`, buttons: ['Cancel', 'Install'], defaultId: 0, cancelId: 0 }); }
      finally { owner.endNativeDialog?.(); }
      if (approval.response !== 1) { await fs.rm(destination, { recursive: true, force: true }); return false; }
      if (root !== destination) {
        const staging = destination + '-copy';
        await fs.cp(root, staging, { recursive: true, filter: async (p) => { if ((await fs.lstat(p)).isSymbolicLink()) throw new Error('Symbolic links are not supported in extension directories'); return true; } });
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
    const record = this.records.find((r) => r.key === key);
    if (!record || !['enable', 'disable', 'remove'].includes(action)) throw new Error('Invalid extension action');
    if (action === 'enable') { await this.load(record); record.enabled = true; }
    else {
      record.enabled = false;
      for (const req of this.requests.values()) if (req.record === record) req.controller.abort();
      for (const [popup, ctx] of this.popups) if (ctx.record === record) popup.close();
      for (const owner of this.appController.windows.values()) {
        const affected = [...owner.tabs.tabs.values()].filter((t) => t.url.startsWith(`chrome-extension://${record.id}/`));
        if (affected.length && affected.length === owner.tabs.tabs.size) owner.createTab('', true);
        for (const tab of affected) owner.tabs.closeTab(tab.id);
      }
      this.session.extensions.removeExtension(record.id);
      if (action === 'remove') this.records = this.records.filter((item) => item !== record);
    }
    await this.save();
    if (action === 'remove') {
      await fs.rm(path.join(this.directory, record.key), { recursive: true, force: true });
      await fs.rm(this.storagePath(record.key), { force: true });
    }
    return true;
  }
  async popup(owner, key) {
    const record = this.records.find((r) => r.key === key && r.enabled && !r.error);
    const relative = (record?.manifest.action || record?.manifest.browser_action)?.default_popup;
    if (!relative) throw new Error('Extension does not have a popup page');
    owner.noteOwnedFocusHandoff?.(350);
    const win = new this.BrowserWindow({ parent: owner.browserWindow, width: 390, height: 520, minWidth: 300, minHeight: 240, maxWidth: 800, maxHeight: 800, resizable: true, show: false, autoHideMenuBar: true, title: record.manifest.name, webPreferences: { partition: this.session.partition || 'persist:main', sandbox: true, contextIsolation: true, nodeIntegration: false } });
    this.popups.set(win, { owner, record, tab: owner.tabs.getActive() });
    win.on('closed', () => this.popups.delete(win));
    win.on('blur', () => win.close());
    win.webContents.setWindowOpenHandler((details) => {
      if (typeof details?.url === 'string' && !owner.closed) {
        try {
          const parsed = new URL(details.url);
          if (parsed.protocol === 'http:' || parsed.protocol === 'https:') owner.createTab(parsed.href, true);
        } catch {}
      }
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, url) => { if (!url.startsWith(`chrome-extension://${record.id}/`)) event.preventDefault(); });
    win.once('ready-to-show', () => win.show());
    try { await win.loadURL(`chrome-extension://${record.id}/${relative}`); } catch (error) { win.close(); throw error; }
    return true;
  }
  async bridge(event, method, args = {}) {
    if (typeof method !== 'string' || !args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Invalid extension call arguments');
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame || event.sender.session !== this.session || !this.allows(frame.url)) throw new Error('Untrusted extension call');
    const record = this.records.find((r) => r.id === new URL(frame.url).hostname && r.enabled);
    if (!record) throw new Error('Extension is not enabled');
    const context = [...this.popups].find(([w]) => w.webContents === event.sender)?.[1] || null;
    let owner = context?.owner || null;
    if (!owner) for (const w of this.appController.windows.values()) if ([...w.tabs.tabs.values()].some((t) => t.view?.webContents === event.sender)) { owner = w; break; }
    if (!owner || owner.privateMode) throw new Error('Extension cannot access this window');
    if (method === 'network.fetch') return this.fetch(record, event.sender, args);
    if (method === 'network.abort') { this.requests.get(`${event.sender.id}:${args.id}`)?.controller.abort(); return; }
    const permissions = [...(record.manifest.permissions || []), ...(record.granted || [])];
    if (method.startsWith('permissions.')) {
      const required = requiredOrigins(record), requested = args.permissions || [], origins = args.origins || [];
      if (!Array.isArray(requested) || requested.some((i) => i !== 'bookmarks') || !Array.isArray(origins) || origins.length > 100 || origins.some((o) => !hostPattern(o))) return false;
      const granted = requested.every((i) => permissions.includes(i)) && origins.every((o) => [...required, ...(record.origins || [])].some((v) => hostCovers(v, o)));
      if (method === 'permissions.contains') return granted;
      if (method === 'permissions.remove') {
        if (requested.some((i) => record.manifest.permissions?.includes(i)) || origins.some((o) => required.some((v) => hostCovers(v, o)))) return false;
        record.granted = (record.granted || []).filter((i) => !requested.includes(i));
        record.origins = (record.origins || []).filter((v) => !origins.some((o) => hostCovers(o, v) || hostCovers(v, o)));
        for (const req of this.requests.values()) if (req.record === record) req.controller.abort();
        await this.save(); return true;
      }
      const declared = [...required, ...(record.manifest.optional_host_permissions || []), ...(record.manifest.optional_permissions || []).filter(hostPattern)];
      if (method !== 'permissions.request' || requested.some((i) => ![...(record.manifest.optional_permissions || []), ...(record.manifest.permissions || [])].includes(i)) || origins.some((o) => !declared.some((v) => hostCovers(v, o)))) return false;
      if (granted) return true;
      owner.beginNativeDialog?.();
      let result;
      try { result = await this.dialog.showMessageBox(owner.browserWindow, { title: 'Extension Permissions', message: `Allow ${record.manifest.name} to access the following?`, detail: [...(requested.length ? ['Browser bookmarks'] : []), ...origins].join('\n'), buttons: ['Deny', 'Allow'], defaultId: 0, cancelId: 0 }); }
      finally { owner.endNativeDialog?.(); }
      if (result.response !== 1) return false;
      record.granted = [...new Set([...(record.granted || []), ...requested])];
      record.origins = [...new Set([...(record.origins || []), ...origins])];
      await this.save(); return true;
    }
    if (method === 'bookmarks.getTree' && permissions.includes('bookmarks')) {
      const byParent = new Map(), roots = [];
      for (const item of this.appController.store.listBookmarks()) {
        const parent = item.parentId || null;
        if (!byParent.has(parent)) byParent.set(parent, []);
        byParent.get(parent).push(item);
        if (item.id === 'root-bar' || item.id === 'root-other') roots.push(item);
      }
      const build = (pid) => (byParent.get(pid) || []).map((i) => ({ id: i.id, parentId: pid, title: i.title, ...(i.type === 'folder' ? { children: build(i.id) } : { url: i.url }) }));
      return [{ id: '0', title: '', children: roots.map((r) => ({ id: r.id, title: r.title, children: build(r.id) })) }];
    }
    if (method === 'tabs.query' && context && permissions.includes('activeTab')) {
      const tab = context.tab;
      return tab && !tab.destroyed ? [{ id: tab.view?.webContents.id, active: true, url: tab.url, title: tab.title, favIconUrl: tab.favicon }] : [];
    }
    if (method === 'tabs.create') {
      const url = args.url === undefined ? '' : this.resolveTargetUrl(record, args.url);
      const active = args.active !== false;
      const tabId = owner.createTab(url, active);
      const tab = typeof tabId === 'string' ? owner.tabs.getTab?.(tabId) : null;
      return { id: tab?.view?.webContents?.id ?? tabId, active, url: tab?.url || url, title: tab?.title || '' };
    }
    if (method === 'tabs.update') {
      const hasTabId = args.tabId !== undefined && args.tabId !== null;
      let tab;
      if (hasTabId) {
        if (typeof args.tabId !== 'number' || !Number.isInteger(args.tabId)) throw new Error('Invalid tab id');
        tab = [...owner.tabs.tabs.values()].find((t) => !t.destroyed && t.view?.webContents?.id === args.tabId) || null;
        if (!tab) throw new Error(`No tab with id: ${args.tabId}`);
      } else {
        tab = owner.tabs.getActive?.() || null;
      }
      let resolvedUrl;
      if (args.url !== undefined) {
        resolvedUrl = this.resolveTargetUrl(record, args.url);
        const isTargetActive = !hasTabId || tab === owner.tabs.getActive?.();
        if (isTargetActive) {
          owner.tabs.navigateActive(resolvedUrl);
          tab = owner.tabs.getActive?.() || tab;
        } else {
          Object.assign(tab, { localPage: null, localSection: null, localUrl: '', url: resolvedUrl, _mainFrameLoading: true, loading: true, loadProgress: 0.12, failed: false, crashed: false });
          if (typeof tab.view?.webContents?.loadURL === 'function') Promise.resolve(tab.view.webContents.loadURL(resolvedUrl)).catch(() => {});
          owner.tabs.notify?.();
        }
      }
      if (!tab) return null;
      const active = tab === owner.tabs.getActive?.();
      const canReadTabInfo = permissions.includes('tabs') || Boolean(context && permissions.includes('activeTab') && (tab === context.tab || active));
      return canReadTabInfo
        ? { id: tab.view?.webContents?.id, active, url: tab.url || resolvedUrl || '', title: tab.title || '' }
        : { id: tab.view?.webContents?.id, active };
    }
    if (method === 'runtime.openOptionsPage') {
      const page = record.manifest.options_ui?.page || record.manifest.options_page;
      if (!page) throw new Error('Extension does not have an options page');
      await fs.access(extensionPage(path.join(this.directory, record.key), page));
      const url = new URL(page, `chrome-extension://${record.id}/`).href;
      owner.createTab(url, true);
      return true;
    }
    if (method.startsWith('storage.local.') && permissions.includes('storage')) {
      return this.withStorageLock(record.key, async () => {
        if (method === 'storage.local.get') {
          const data = await this.readStorage(record.key);
          const { keys } = args;
          if (keys === undefined || keys === null) return JSON.parse(JSON.stringify(data));
          if (typeof keys === 'string') return Object.hasOwn(data, keys) ? { [keys]: JSON.parse(JSON.stringify(data[keys])) } : {};
          if (Array.isArray(keys)) {
            const out = {};
            for (const k of keys) if (typeof k === 'string' && !BLOCKED_STORAGE_KEYS.has(k) && Object.hasOwn(data, k)) out[k] = data[k];
            return JSON.parse(JSON.stringify(out));
          }
          if (typeof keys === 'object') {
            const out = sanitizeStorageObject(keys);
            for (const k of Object.keys(out)) if (Object.hasOwn(data, k)) out[k] = data[k];
            return JSON.parse(JSON.stringify(out));
          }
          throw new Error('Invalid storage.local.get keys');
        }
        if (method === 'storage.local.set') {
          if (!args.items || typeof args.items !== 'object' || Array.isArray(args.items)) throw new Error('Invalid storage.local.set items');
          const data = await this.readStorage(record.key);
          Object.assign(data, sanitizeStorageObject(args.items));
          await this.writeStorage(record.key, data);
          return;
        }
        if (method === 'storage.local.remove') {
          const list = typeof args.keys === 'string' ? [args.keys] : (Array.isArray(args.keys) ? args.keys : null);
          if (!list) throw new Error('Invalid storage.local.remove keys');
          const data = await this.readStorage(record.key);
          for (const k of list) if (typeof k === 'string' && !BLOCKED_STORAGE_KEYS.has(k)) delete data[k];
          await this.writeStorage(record.key, data);
          return;
        }
        if (method === 'storage.local.clear') {
          await this.writeStorage(record.key, {});
          return;
        }
        throw new Error('Unauthorized or unsupported extension API');
      });
    }
    if (method === 'search.query' && permissions.includes('search')) {
      if (typeof args.text !== 'string' || args.text.length > 8192 || !['CURRENT_TAB', 'NEW_TAB', 'NEW_WINDOW', undefined].includes(args.disposition)) throw new Error('Invalid search parameters');
      const url = `${SEARCH_ENGINES[this.appController.store.getSettings()?.search?.engine] || SEARCH_ENGINES.Google}${encodeURIComponent(args.text)}`;
      if (args.disposition === 'NEW_WINDOW') this.appController.createWindow({ ensureInitialTab: false }).createTab(url, true);
      else if (args.disposition === 'NEW_TAB') owner.createTab(url, true);
      else owner.tabs.navigateActive(url);
      return;
    }
    throw new Error('Unauthorized or unsupported extension API');
  }
}
module.exports = { ExtensionManager, extensionPage, readManifest, hostCovers, canAccess };
