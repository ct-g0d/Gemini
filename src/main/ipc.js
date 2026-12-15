'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DEFAULT_SHORTCUTS } = require('./store.js');
const { isHttpUrl, finiteInt } = require('./util.js');

const PROXY_PRESETS = Object.freeze({
  system: { proxyMode: 'system', proxyRules: '', proxyBypass: '' },
  direct: { proxyMode: 'direct', proxyRules: '', proxyBypass: '' },
  dove: { proxyMode: 'dove', proxyRules: 'http=127.0.0.1:17897;https=127.0.0.1:17897;socks5=127.0.0.1:17897', proxyBypass: 'localhost;127.0.0.1;<local>' },
  lisahost: { proxyMode: 'lisahost', proxyRules: 'http=127.0.0.1:28443;https=127.0.0.1:28443;socks5=127.0.0.1:28443', proxyBypass: 'localhost;127.0.0.1;<local>' },
});

function validateViewport(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Invalid viewport');
  const out = { x: finiteInt(v.x, 0), y: finiteInt(v.y, 0), width: Math.max(1, finiteInt(v.width, 1)), height: Math.max(1, finiteInt(v.height, 1)) };
  if (Number.isSafeInteger(v.version) && v.version >= 0) {
    out.version = v.version;
    out.stable = Boolean(v.stable);
  }
  if (v.secondary && typeof v.secondary === 'object') {
    out.secondary = { x: finiteInt(v.secondary.x, 0), y: finiteInt(v.secondary.y, 0), width: Math.max(1, finiteInt(v.secondary.width, 1)), height: Math.max(1, finiteInt(v.secondary.height, 1)) };
  } else if ('secondary' in v) {
    out.secondary = null;
  }
  return out;
}

function runtimeInfo(appController) {
  return {
    appName: 'ChatGPT',
    version: appController?.app?.getVersion?.() || '2.1.7',
    electron: process.versions.electron || '',
    chromium: process.versions.chrome || '',
    node: process.versions.node || '',
    platform: process.platform,
    arch: process.arch,
  };
}

function restoreNormalSession(appController, targetWindow) {
  const settings = appController?.store?.getSettingsRaw?.() || {};
  const startupMode = settings.startup?.mode;
  if (startupMode === 'newtab' || (startupMode !== 'continue' && settings.general?.continueWhereLeftOff === false)) return { restored: false, count: 0 };
  const restore = appController?.store?.getSessionRestore?.();
  const winSnap = restore?.windows?.[0];
  if (!winSnap?.tabs?.length) return { restored: false, count: 0 };
  const tc = targetWindow.tabs;
  const activeId = winSnap.tabs.some((t) => t.id === winSnap.activeTabId) ? winSnap.activeTabId : winSnap.tabs[0].id;
  for (const t of winSnap.tabs) {
    try {
      tc.createTab(t.url, false, {
        id: t.id, title: t.title, favicon: t.favicon, pinned: t.pinned, groupId: t.groupId,
        localPage: t.localPage, localSection: t.localSection, lazy: t.id !== activeId, appendEnd: true,
      });
    } catch {}
  }
  for (const g of winSnap.groups || []) {
    const ids = winSnap.tabs.filter((t) => t.groupId === g.id && !t.pinned).map((t) => t.id).filter((id) => tc.has(id));
    if (ids.length) tc.createGroup({ id: g.id, title: g.title, color: g.color, tabIds: ids });
    if (g.collapsed) tc.setGroupCollapsed(g.id, true);
  }
  if (tc.has(activeId)) tc.activateTab(activeId);
  else if (tc.tabs.size) tc.activateTab([...tc.tabs.keys()][0]);
  return { restored: tc.tabs.size > 0, count: tc.tabs.size };
}

function registerIpc({ ipcMain, appController, dialogModule = null, shellModule = null, clipboardModule = null } = {}) {
  const electron = (() => { try { return require('electron'); } catch { return {}; } })();
  const dialog = dialogModule || electron.dialog;
  const shell = shellModule || electron.shell;
  const clipboard = clipboardModule || electron.clipboard;
  const store = appController.store;

  const ownerFor = (event) => {
    const owner = appController.resolveSender(event.sender);
    if (!owner || owner.closed) throw new Error('Untrusted IPC sender');
    return owner;
  };
  const emitAll = () => { for (const c of appController.windows?.values?.() || []) if (!c.closed) appController.emitState?.(c); };
  const handle = (ch, fn) => ipcMain.handle(ch, async (event, payload) => fn(ownerFor(event), payload, event));

  // App state & shell
  handle('app:get-state', (o) => o.getState());
  handle('shell:show-page', (o, page) => o.showPage(page));
  handle('shell:set-overlay', (o, vis) => o.setOverlayVisible(Boolean(vis)));
  handle('shell:copy-text', (_o, text) => { clipboard?.writeText?.(String(text ?? '')); return true; });
  handle('window:set-name', (o, name) => { o.windowName = String(name || '').slice(0, 64); appController.emitState(o); return true; });
  handle('side-panel:set', (o, p = {}) => {
    o.sidePanelOpen = Boolean(p.open);
    if (p.view === 'bookmarks' || p.view === 'history') o.sidePanelView = p.view;
    appController.emitState(o, { immediate: true });
    return true;
  });

  // Tabs & navigation
  handle('tabs:create', (o, p) => {
    const url = typeof p === 'string' ? p : (p?.url || '');
    const opts = p && typeof p === 'object' ? { index: p.index } : {};
    const activate = p && typeof p === 'object' && p.activate === false ? false : true;
    return o.createTab(url, activate, opts) || null;
  });
  handle('tabs:duplicate', (o, id) => o.duplicateTab(id, true) || null);
  handle('tabs:activate', (o, id) => o.activateTab(id));
  handle('tabs:close', (o, id) => o.closeTab(id));
  handle('tabs:close-others', (o, id) => o.tabs.closeOtherTabs(id));
  handle('tabs:close-right', (o, id) => o.tabs.closeTabsToRight(id));
  handle('tabs:sleep', (o, p) => o.tabs.sleepTab(typeof p === 'string' ? p : p?.id, null, { force: true }));
  handle('tabs:pin', (o, p = {}) => o.tabs.pinTab(p.id, p.value));
  handle('tabs:mute', (o, p = {}) => o.tabs.muteTab(p.id, p.value));
  handle('tabs:reorder', (o, p = {}) => o.tabs.reorderTab(p.sourceId, p.targetId, p.position || 'before'));
  handle('tabs:restore-recently-closed', (o, url) => o.tabs.restoreRecentlyClosed(typeof url === 'string' ? url : ''));
  handle('tabs:navigate', (o, input) => o.navigate(typeof input === 'string' ? input : ''));
  handle('tabs:back', (o) => o.tabs.goBack());
  handle('tabs:forward', (o) => o.tabs.goForward());
  handle('tabs:go-history-index', (o, idx) => o.tabs.goHistoryIndex(Number(idx)));
  handle('tabs:reload', (o, hard) => o.tabs.reload(Boolean(hard)));
  handle('tabs:stop', (o) => o.tabs.stop());
  handle('tabs:print', (o) => o.tabs.print());
  handle('tabs:devtools', (o) => o.tabs.openDevTools());
  handle('tabs:zoom', (o, action) => o.tabs.zoomActive(action));
  handle('tabs:find', (o, p = {}) => o.tabs.findInPage(p.text, p));
  handle('tabs:find-stop', (o, action) => o.tabs.stopFind(action || 'clearSelection'));
  handle('tabs:set-layout', (o, layout) => o.tabs.setLayout(layout));

  // Split View & Groups
  handle('tabs:split-set', (o, p = {}) => p && p.leftTabId && p.rightTabId ? o.tabs.setSplitView(p.leftTabId, p.rightTabId, p) : o.tabs.closeSplitView());
  handle('tabs:split-close', (o) => o.tabs.closeSplitView());
  handle('tabs:group-create', (o, p = {}) => o.createGroup(p));
  handle('tabs:group-update', (o, p = {}) => o.updateGroup(p.id, p));
  handle('tabs:group-collapse', (o, p = {}) => o.setGroupCollapsed(p.id, Boolean(p.collapsed)));
  handle('tabs:group-assign', (o, p = {}) => o.tabs.setTabGroup(p.tabId, p.groupId || null));
  handle('tabs:group-delete', (o, id) => o.deleteGroup(id));
  handle('tabs:group-close', (o, id) => o.tabs.closeGroup(id));

  // Bookmarks & NTP Tiles
  handle('favorites:toggle', (o) => {
    const cur = o.tabs.getActive();
    const res = store.toggleFavorite({ url: cur?.url, title: cur?.title, favicon: cur?.favicon, privateMode: o.privateMode });
    emitAll();
    return res;
  });
  handle('favorites:remove', (o, url) => { const r = store.removeFavorite(url, { privateMode: o.privateMode }); emitAll(); return r; });
  handle('bookmarks:add', (_o, p = {}) => {
    const res = p.id ? store.updateBookmark(p.id, p) : store.addBookmark({ title: p.title, url: p.url, favicon: p.favicon, parentId: p.parentId || p.folder || 'root-bar', confirmDuplicate: true });
    emitAll(); return res;
  });
  handle('favorites:update', (_o, p = {}) => { const r = store.updateBookmark(p.id, p.patch || p); emitAll(); return r; });
  handle('favorites:remove-id', (_o, p = {}) => { const r = store.removeBookmark(typeof p === 'string' ? p : p.id, { confirm: Boolean(p?.confirm ?? true) }); emitAll(); return r; });
  handle('favorites:create-folder', (_o, p = {}) => { const r = store.createBookmarkFolder({ title: p?.title || 'New Folder', parentId: p?.parentId || 'root-other' }); emitAll(); return r; });
  handle('favorites:reorder', (_o, p = {}) => { const r = store.reorderBookmark(p.id, p.patch || p); emitAll(); return r; });
  handle('bookmarks:import', async (o) => {
    const picked = await dialog?.showOpenDialog?.(o.browserWindow, { title: 'Import Bookmarks', properties: ['openFile'], filters: [{ name: 'HTML Bookmarks', extensions: ['html', 'htm'] }] });
    if (!picked || picked.canceled || !picked.filePaths?.[0]) return { imported: 0, canceled: true };
    const res = store.importBookmarks(fs.readFileSync(picked.filePaths[0], 'utf8'), { name: path.basename(picked.filePaths[0], path.extname(picked.filePaths[0])) });
    emitAll(); return res;
  });
  handle('bookmarks:import-browser', async (_o, p = {}) => {
    const { importFromBrowser } = require('./browser-import.js');
    const nodes = importFromBrowser(p?.browser || p?.source || 'chrome');
    const res = store.importBookmarks(nodes, { name: `Imported from ${p?.browser || p?.source || 'Browser'}` });
    emitAll(); return res;
  });
  handle('bookmarks:export', async (o) => {
    const picked = await dialog?.showSaveDialog?.(o.browserWindow, { title: 'Export Bookmarks', defaultPath: 'bookmarks.html', filters: [{ name: 'HTML', extensions: ['html'] }] });
    if (!picked || picked.canceled || !picked.filePath) return { canceled: true };
    fs.writeFileSync(picked.filePath, store.exportBookmarks(), 'utf8');
    return { exported: true, filePath: picked.filePath };
  });
  handle('ntp:add', (_o, p = {}) => { const r = store.addNtpTile(p); emitAll(); return r; });
  handle('ntp:update', (_o, p = {}) => { const r = store.updateNtpTile(p.oldUrl, p); emitAll(); return r; });
  handle('ntp:remove', (_o, url) => { const r = store.removeNtpTile(url); emitAll(); return r; });

  // History, Cookies & Clear Browsing Data
  handle('history:query', (_o, p = {}) => {
    const q = typeof p === 'string' ? p : (p?.query || '');
    return store.queryHistory(q, { limit: p?.limit || 500 });
  });
  handle('history:remove', (_o, p = {}) => { const r = store.removeHistory(typeof p === 'string' ? { id: p } : p); emitAll(); return r; });
  handle('history:clear', (_o, p = {}) => { const r = store.clearHistory(p?.range || 'all-time'); emitAll(); return r; });
  handle('history:reopen', (o, p = {}) => p?.kind === 'window' ? false : o.restoreClosedTab(p?.id));
  handle('library:open', (o, p = {}) => p?.newTab ? Boolean(o.createTab(p.url, true)) : o.navigate(p?.url || ''));
  handle('cookies:list', async (o) => {
    const s = o.session || appController.sessionManager.getNormalSession();
    return (await s?.cookies?.get?.({})) || [];
  });
  handle('cookies:remove', async (o, p = {}) => {
    const s = o.session || appController.sessionManager.getNormalSession();
    if (s?.cookies?.remove && p?.url && p?.name) await s.cookies.remove(p.url, p.name);
    return true;
  });
  handle('browsing-data:clear', async (o, opts = {}) => {
    const s = o.session || appController.sessionManager.getNormalSession();
    if (opts.history !== false && !o.privateMode) store.clearHistory(opts.range || 'all-time');
    if (opts.downloads && !o.privateMode) store.clearDownloads();
    if (opts.cookies) await s?.clearStorageData?.({ storages: ['cookies', 'localstorage', 'indexdb'] }).catch(() => {});
    if (opts.cache) await s?.clearCache?.().catch(() => {});
    emitAll();
    return true;
  });

  // Settings, Proxy Routes, Startup Pages, Shortcuts, Profile, uBlock
  handle('settings:get', () => store.getSettings());
  handle('settings:update', async (o, p = {}) => {
    store.updateSetting(p.section, p.key, p.value, { privateMode: o.privateMode });
    if ((p.section === 'privacy' || p.section === 'system') && ['proxyMode', 'proxyRules', 'proxyBypass'].includes(p.key)) {
      await appController.sessionManager?.applyProxy?.();
    }
    const latest = store.getSettings();
    for (const c of appController.windows?.values?.() || []) {
      if (!c.closed) {
        c.applySettings?.(latest);
        c.shellWebContents?.send?.('settings:changed', { settings: latest });
        appController.emitState?.(c);
      }
    }
    return { settings: latest };
  });
  handle('settings:reset-section', async (o, p) => {
    const sec = typeof p === 'string' ? p : (p?.section || 'all');
    const next = store.resetSettingsSection(sec, { privateMode: o.privateMode });
    await appController.sessionManager?.applyProxy?.();
    for (const c of appController.windows?.values?.() || []) { if (!c.closed) { c.applySettings?.(next); appController.emitState?.(c); } }
    return next;
  });
  handle('routes:get', () => {
    const priv = store.getSettingsRaw().privacy || {};
    return { proxyMode: priv.proxyMode, proxyRules: priv.proxyRules, proxyBypass: priv.proxyBypass };
  });
  handle('routes:set', async (o, route) => {
    const preset = PROXY_PRESETS[route] || (route && typeof route === 'object' ? route : PROXY_PRESETS.system);
    for (const [k, v] of Object.entries(preset)) store.updateSetting('privacy', k, v, { privateMode: o.privateMode });
    await appController.sessionManager.applyProxy();
    emitAll();
    return store.getSettingsRaw().privacy;
  });
  handle('startup:add-page', (_o, url) => {
    const norm = isHttpUrl(url) ? url : (url ? `https://${String(url).trim()}` : '');
    if (!norm) return false;
    const pages = [...(store.getSettingsRaw().startup?.pages || [])];
    if (!pages.includes(norm)) pages.push(norm);
    store.updateSetting('startup', 'pages', pages);
    emitAll(); return pages;
  });
  handle('startup:remove-page', (_o, idx) => {
    const pages = [...(store.getSettingsRaw().startup?.pages || [])];
    if (Number.isInteger(idx) && idx >= 0 && idx < pages.length) pages.splice(idx, 1);
    store.updateSetting('startup', 'pages', pages);
    emitAll(); return pages;
  });
  handle('startup:use-current', (o) => {
    const pages = [...o.tabs.tabs.values()].map((t) => t.url).filter((u) => isHttpUrl(u));
    store.updateSetting('startup', 'pages', pages);
    store.updateSetting('startup', 'mode', 'specific');
    emitAll(); return pages;
  });
  handle('shortcuts:update', (_o, p = {}) => {
    const cur = (store.getSettingsRaw().system?.shortcuts || DEFAULT_SHORTCUTS).map((s) => ({ ...s, bindings: [...(s.bindings || [])] }));
    if (p.op === 'reset-all') {
      store.updateSetting('system', 'shortcuts', DEFAULT_SHORTCUTS.map((s) => ({ ...s, bindings: [...s.bindings] })));
    } else {
      const item = cur.find((s) => s.id === p.id);
      if (item) {
        if (p.op === 'add' && p.combo && !item.bindings.includes(p.combo)) item.bindings.push(p.combo);
        else if (p.op === 'remove') item.bindings = item.bindings.filter((b) => b !== p.combo);
        else if (p.op === 'reset') {
          const def = DEFAULT_SHORTCUTS.find((d) => d.id === p.id);
          if (def) item.bindings = [...def.bindings];
        }
        item.keys = item.bindings[0] || '';
        store.updateSetting('system', 'shortcuts', cur);
      }
    }
    emitAll(); return store.getSettingsRaw().system.shortcuts;
  });
  handle('profile:update', (_o, p = {}) => {
    const pe = store.getSettingsRaw().people || {};
    const list = (pe.profiles || [{ id: 'prof-1', name: 'Default', color: '#3551d2', avatar: 'default' }]).map((x) => ({ ...x }));
    const target = list.find((x) => x.id === (p.id || pe.activeProfileId)) || list[0];
    if (typeof p.name === 'string' && p.name.trim()) { target.name = p.name.trim().slice(0, 40); store.updateSetting('people', 'profileName', target.name); }
    if (typeof p.color === 'string') target.color = p.color;
    if (typeof p.avatar === 'string') target.avatar = p.avatar;
    store.updateSetting('people', 'profiles', list);
    emitAll(); return list;
  });
  handle('ublock:toggle', () => { const v = store.setUblockEnabled(!store.data.ublockEnabled); emitAll(); return v; });
  handle('ublock:purge', () => { store.data.ublockBlockedTotal = 0; store.scheduleSave(); emitAll(); return true; });

  // Downloads
  handle('downloads:choose-folder', async (o) => {
    const picked = await dialog?.showOpenDialog?.(o.browserWindow, { title: 'Choose Download Folder', properties: ['openDirectory'] });
    if (!picked || picked.canceled || !picked.filePaths?.[0]) return null;
    store.updateSetting('downloads', 'folder', picked.filePaths[0]);
    emitAll(); return picked.filePaths[0];
  });
  handle('downloads:action', (o, p = {}) => o.downloads?.action?.(p.id, p.action, o.privateMode));
  handle('downloads:retry', (o, id) => o.downloads?.retry?.(id, o.privateMode));
  handle('downloads:show', (o, id) => o.downloads?.show?.(id, o.privateMode));
  handle('downloads:open', (o, id) => o.downloads?.open?.(id, o.privateMode));
  handle('downloads:remove-record', (o, id) => { const r = o.downloads?.removeRecord?.(id, o.privateMode) ?? store.removeDownload(id, { privateMode: o.privateMode }); emitAll(); return r; });
  handle('downloads:clear-completed', (o) => { const r = o.downloads?.clearCompleted?.(o.privateMode) ?? store.clearCompletedDownloads({ privateMode: o.privateMode }); emitAll(); return r; });

  // Extensions
  handle('extensions:list', () => appController.extensions?.list?.() || []);
  handle('extensions:manage', async (o, p = {}) => {
    const ext = appController.extensions;
    if (!ext) return false;
    let res = false;
    if (p.action === 'import-directory') res = await ext.import(o, 'directory');
    else if (p.action === 'import-zip') res = await ext.import(o, 'zip');
    else if (p.action === 'popup') res = await ext.popup(o, p.key);
    else if (p.action === 'toggle') {
      const rec = ext.records?.find((r) => r.key === p.key || r.id === p.key);
      if (rec) res = await ext.change(rec.key, rec.enabled ? 'disable' : 'enable');
    } else if (['enable', 'disable', 'remove'].includes(p.action)) {
      const rec = ext.records?.find((r) => r.key === p.key || r.id === p.key);
      if (rec) res = await ext.change(rec.key, p.action);
    }
    emitAll(); return res;
  });
  handle('extensions:dev-mode', (_o, val) => { store.setDeveloperMode(Boolean(val)); emitAll(); return Boolean(val); });
  ipcMain.handle('extensions:bridge', (event, payload = {}) => appController.extensions?.bridge?.(event, payload.method, payload.args));

  // Files & Page actions
  handle('files:open', async (o, kind) => {
    const picked = await dialog?.showOpenDialog?.(o.browserWindow, { title: 'Open File', properties: [kind === 'directory' ? 'openDirectory' : 'openFile'] });
    if (!picked || picked.canceled || !picked.filePaths?.[0]) return false;
    return o.navigate(pathToFileURL(picked.filePaths[0]).href);
  });
  handle('files:save-page', async (o) => {
    const wc = o.tabs.getActive()?.view?.webContents;
    if (!wc) return false;
    const picked = await dialog?.showSaveDialog?.(o.browserWindow, { title: 'Save Page', defaultPath: 'page.html', filters: [{ name: 'Webpage', extensions: ['html'] }] });
    if (!picked || picked.canceled || !picked.filePath) return false;
    await wc.savePage(picked.filePath, 'HTMLComplete');
    return true;
  });

  // Permissions
  handle('permissions:list', (o) => o.permissionManager?.list?.() || store.listPermissions());
  handle('permissions:respond', (o, p = {}) => o.permissionManager?.respond?.(p.id, p.decision, o.id));
  handle('permissions:reset-origin', (o, origin) => o.permissionManager?.resetOrigin?.(origin));
  handle('permissions:set-default', (o, p = {}) => {
    const res = o.permissionManager?.setDefault?.(p.capability, p.decision);
    emitAll(); return res;
  });
  handle('permissions:set-origin', (o, p = {}) => o.permissionManager?.setOrigin?.(p.origin, p.capability, p.decision));

  // Windows & Overlay
  handle('window:create', () => { appController.createWindow({ mode: 'normal' }); return true; });
  handle('window:create-private', () => { appController.createPrivateWindow(); return true; });
  handle('window:toggle-fullscreen', (o) => o.toggleFullscreen());
  handle('window:maximize', (o) => o.toggleMaximize());
  handle('system:default-browser', (_o, op) => {
    if (op === 'set' && process.platform === 'win32') { try { shell?.openExternal?.('ms-settings:defaultapps'); } catch {} }
    return { supported: true, isDefault: false };
  });
  handle('overlay:show', (o, p = {}) => o.overlay?.show?.({ surfaceType: p.surfaceType, payload: p.payload, bounds: p.bounds, focus: p.options?.focus !== false }));
  handle('overlay:action', (o, p = {}) => o.overlay?.handleAction?.(p));
  handle('overlay:dismiss', (o) => o.overlay?.dismiss?.() || false);
  handle('overlay:ready', (o) => o.overlay?.handleReady?.() || true);
  handle('context-menu', (o, p = {}) => o.overlay?.show?.({ surfaceType: 'menu', payload: { contextMenu: true, ...p }, bounds: p.anchor }));

  // Fire-and-forget IPC channels
  ipcMain.on('shell:viewport', (event, bounds) => { try { ownerFor(event).setViewport(validateViewport(bounds)); } catch {} });
  ipcMain.on('window:minimize', (event) => { try { ownerFor(event).minimize(); } catch {} });
  ipcMain.on('window:maximize', (event) => { try { ownerFor(event).toggleMaximize(); } catch {} });
  ipcMain.on('window:close', (event) => { try { ownerFor(event).close(); } catch {} });
  ipcMain.on('stealth:theme', (event, isDark) => {
    try {
      if (typeof isDark !== 'boolean') return;
      const owner = appController.resolveWebContents?.(event.sender);
      if (owner && !owner.closed && owner.stealthCoverView?.webContents === event.sender) owner.setStealthDark?.(isDark);
    } catch {}
  });
}

module.exports = { registerIpc, runtimeInfo, restoreNormalSession, validateViewport };
