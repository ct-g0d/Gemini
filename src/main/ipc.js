'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DEFAULT_SHORTCUTS } = require('./store.js');
const { isHttpUrl, finiteInt } = require('./util.js');

const PROXY_PRESETS = Object.freeze({
  system: { proxyMode: 'system', proxyRules: '', proxyBypass: '' },
  direct: { proxyMode: 'direct', proxyRules: '', proxyBypass: '' },
  dove: { proxyMode: 'manual', proxyRules: 'http://127.0.0.1:17897', proxyBypass: 'localhost,127.0.0.1,<local>' },
  lisahost: { proxyMode: 'manual', proxyRules: 'http://127.0.0.1:28443', proxyBypass: 'localhost,127.0.0.1,<local>' },
});

function validateViewport(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Invalid viewport');
  const out = { x: finiteInt(v.x, 0), y: finiteInt(v.y, 0), width: Math.max(1, finiteInt(v.width, 1)), height: Math.max(1, finiteInt(v.height, 1)) };
  if (Number.isSafeInteger(v.version) && v.version >= 0) { out.version = v.version; out.stable = Boolean(v.stable); }
  if (v.secondary && typeof v.secondary === 'object') out.secondary = { x: finiteInt(v.secondary.x, 0), y: finiteInt(v.secondary.y, 0), width: Math.max(1, finiteInt(v.secondary.width, 1)), height: Math.max(1, finiteInt(v.secondary.height, 1)) };
  else if ('secondary' in v) out.secondary = null;
  return out;
}

const runtimeInfo = (ac) => ({ appName: 'ChatGPT', version: ac?.app?.getVersion?.() || '2.1.7', electron: process.versions.electron || '', chromium: process.versions.chrome || '', node: process.versions.node || '', platform: process.platform, arch: process.arch });

function restoreWindowTabs(win, snap, s) {
  if (!win || !snap?.tabs?.length) return { restored: false, count: 0 };
  const restoreFull = !(s.startup?.mode === 'newtab' || (s.startup?.mode !== 'continue' && s.general?.continueWhereLeftOff === false));
  const tabsToRestore = restoreFull
    ? snap.tabs
    : (s.behavior?.persistentPins !== false ? snap.tabs.filter((t) => t.pinned) : []);
  if (!tabsToRestore.length) return { restored: false, count: 0 };
  const tc = win.tabs, activeId = restoreFull && tabsToRestore.some((t) => t.id === snap.activeTabId) ? snap.activeTabId : tabsToRestore[0].id;
  for (const t of tabsToRestore) { try { tc.createTab(t.url, false, { id: t.id, title: t.title, favicon: t.favicon, pinned: t.pinned, pinnedUrl: t.pinnedUrl, groupId: t.groupId, localPage: t.localPage, localSection: t.localSection, lazy: t.id !== activeId, appendEnd: true }); } catch {} }
  if (restoreFull) {
    for (const g of snap.groups || []) {
      const ids = tabsToRestore.filter((t) => t.groupId === g.id && !t.pinned).map((t) => t.id).filter((id) => tc.has(id));
      if (ids.length) tc.createGroup({ id: g.id, title: g.title, color: g.color, tabIds: ids });
      if (g.collapsed) tc.setGroupCollapsed(g.id, true);
    }
    if (tc.has(activeId)) tc.activateTab(activeId); else if (tc.tabs.size) tc.activateTab([...tc.tabs.keys()][0]);
  } else {
    tc.createTab('', true);
  }
  return { restored: tc.tabs.size > 0, count: tc.tabs.size };
}

function restoreNormalSession(ac, win) {
  const s = ac?.store?.getSettingsRaw?.() || {};
  const allWindows = ac?.store?.getSessionRestore?.()?.windows || [];
  if (!allWindows[0]?.tabs?.length) return { restored: false, count: 0 };
  const first = restoreWindowTabs(win, allWindows[0], s);
  const restoreFull = !(s.startup?.mode === 'newtab' || (s.startup?.mode !== 'continue' && s.general?.continueWhereLeftOff === false));
  let total = first.count;
  if (restoreFull && allWindows.length > 1 && typeof ac?.createWindow === 'function') {
    for (const extraSnap of allWindows.slice(1)) {
      if (!extraSnap?.tabs?.length) continue;
      try {
        const extraWin = ac.createWindow({ mode: 'normal', ensureInitialTab: false, deferShow: false });
        if (extraWin) total += restoreWindowTabs(extraWin, extraSnap, s).count;
      } catch {}
    }
  }
  return { restored: first.restored || total > 0, count: total };
}

function registerIpc({ ipcMain, appController, dialogModule = null, shellModule = null, clipboardModule = null } = {}) {
  const electron = (() => { try { return require('electron'); } catch { return {}; } })();
  const dialog = dialogModule || electron.dialog, shell = shellModule || electron.shell, clipboard = clipboardModule || electron.clipboard, store = appController.store;
  const ownerFor = (e) => { const o = appController.resolveSender(e.sender); if (!o || o.closed) throw new Error('Untrusted IPC sender'); return o; };
  const withDialog = async (o, fn) => { o?.beginNativeDialog?.(); try { return await fn(); } finally { o?.endNativeDialog?.(); } };
  const emitAll = () => { for (const c of appController.windows?.values?.() || []) if (!c.closed) appController.emitState?.(c); };
  const h = (ch, fn) => ipcMain.handle(ch, async (e, p) => fn(ownerFor(e), p, e));

  h('app:get-state', (o) => o.getState());
  h('app:metrics', () => getAppMetricsCached().map((m) => ({
    pid: m.pid, type: m.type, name: m.name || '',
    cpu: m.cpu ? { percentCPUUsage: Math.round((m.cpu.percentCPUUsage || 0) * 10) / 10 } : null,
    memory: m.memory ? { workingSetSize: m.memory.workingSetSize || 0, privateBytes: m.memory.privateBytes || 0 } : null,
  })));
  h('shell:show-page', (o, p) => o.showPage(p));
  h('shell:set-overlay', (o, v) => o.setOverlayVisible(Boolean(v)));
  h('shell:copy-text', (_o, t) => { clipboard?.writeText?.(String(t ?? '')); return true; });
  h('clipboard:read-text', () => String(clipboard?.readText?.() ?? ''));
  h('window:set-name', (o, n) => { o.windowName = String(n || '').slice(0, 64); appController.emitState(o); return true; });
  h('side-panel:set', (o, p = {}) => { o.sidePanelOpen = Boolean(p.open); if (p.view === 'bookmarks' || p.view === 'history') o.sidePanelView = p.view; appController.emitState(o, { immediate: true }); return true; });

  h('tabs:create', (o, p) => o.createTab(typeof p === 'string' ? p : (p?.url || ''), !(p && typeof p === 'object' && p.activate === false), p && typeof p === 'object' ? { index: p.index, containerId: p.containerId } : {}) || null);
  h('tabs:duplicate', (o, id) => o.duplicateTab(id, true) || null);
  h('tabs:activate', (o, id) => o.activateTab(id));
  h('tabs:close', (o, id) => o.closeTab(id, { respectBeforeUnload: true }));
  h('tabs:close-others', (o, id) => o.tabs.closeOtherTabs(id));
  h('tabs:close-right', (o, id) => o.tabs.closeTabsToRight(id));
  h('tabs:sleep', (o, p) => o.tabs.sleepTab(typeof p === 'string' ? p : p?.id, null, { force: true }));
  h('tabs:pin', (o, p = {}) => o.tabs.pinTab(p.id, p.value));
  h('tabs:mute', (o, p = {}) => o.tabs.muteTab(p.id, p.value));
  h('tabs:reorder', (o, p = {}) => o.tabs.reorderTab(p.sourceId, p.targetId, p.position || 'before'));
  h('tabs:detach', (o, id) => appController.detachTabToNewWindow?.(o, typeof id === 'string' ? id : id?.id) || { ok: false });
  h('tabs:restore-recently-closed', (o, u) => o.tabs.restoreRecentlyClosed(typeof u === 'string' ? u : ''));
  h('tabs:navigate', (o, i) => o.navigate(typeof i === 'string' ? i : ''));
  h('tabs:back', (o) => o.tabs.goBack());
  h('tabs:forward', (o) => o.tabs.goForward());
  h('tabs:go-history-index', (o, i) => o.tabs.goHistoryIndex(Number(i)));
  h('tabs:reload', (o, hard) => o.tabs.reload(Boolean(hard)));
  h('tabs:stop', (o) => o.tabs.stop());
  h('tabs:print', (o) => o.tabs.print());
  h('tabs:print-pdf', async (o) => {
    const tab = o.tabs.getActive();
    const wc = tab?.view?.webContents;
    if (!wc || wc.isDestroyed?.() || typeof wc.printToPDF !== 'function') return { ok: false };
    const { safeFilename } = require('./download-manager.js');
    let rawName = String(tab.title || '').trim();
    if (!rawName || rawName === 'New Tab') {
      try { const u = new URL(tab.url || wc.getURL?.() || ''); rawName = path.basename(u.pathname) || u.hostname || 'page'; } catch { rawName = 'page'; }
    }
    rawName = safeFilename(rawName);
    if (!/\.pdf$/i.test(rawName)) rawName = `${rawName.replace(/[. ]+$/, '') || 'page'}.pdf`;
    const picked = await withDialog(o, () => dialog?.showSaveDialog?.(o.browserWindow, { title: 'Save as PDF', defaultPath: rawName, filters: [{ name: 'PDF Document', extensions: ['pdf'] }] }));
    if (!picked || picked.canceled || !picked.filePath) return { ok: false, canceled: true };
    if (wc.isDestroyed?.()) return { ok: false };
    const pdfBuf = await wc.printToPDF({ printBackground: true, preferCSSPageSize: true });
    fs.writeFileSync(picked.filePath, pdfBuf);
    return { ok: true, filePath: picked.filePath, fileName: path.basename(picked.filePath) };
  });
  h('tabs:devtools', (o) => {
    o.noteOwnedFocusHandoff?.(400);
    if (o.tabs.openDevTools()) return true;
    const wc = o.shellWebContents;
    if (!wc || wc.isDestroyed?.()) return false;
    if (wc.isDevToolsOpened?.()) wc.closeDevTools?.();
    else wc.openDevTools?.({ mode: 'detach' });
    return true;
  });
  h('tabs:zoom', (o, a) => o.tabs.zoomActive(a));
  h('tabs:find', (o, p = {}) => o.tabs.findInPage(p.text, p));
  h('tabs:find-stop', (o, a) => o.tabs.stopFind(a || 'clearSelection'));
  h('tabs:set-layout', (o, l) => o.tabs.setLayout(l));
  let cachedMetrics = null;
  let cachedMetricsAt = 0;
  const getAppMetricsCached = () => {
    const now = Date.now();
    if (cachedMetrics && (now - cachedMetricsAt) < 1500) return cachedMetrics;
    cachedMetrics = electron.app?.getAppMetrics?.() || [];
    cachedMetricsAt = now;
    return cachedMetrics;
  };
  h('tabs:preview', async (o, tabId) => {
    const t = o.tabs.getTab(tabId);
    if (!t || t.destroyed) return null;
    const sleeping = t.viewState === 'sleeping' || t.viewState === 'deferred' || (!t.view && !t.localPage);
    let memoryKb = null;
    let cpuPercent = null;
    const wc = t.view?.webContents;
    if (wc && !wc.isDestroyed?.()) {
      try {
        const pid = wc.getOSProcessId?.();
        const metrics = getAppMetricsCached();
        const match = metrics.find((m) => m && m.pid === pid);
        if (match?.memory) {
          memoryKb = Number(match.memory.workingSetSize || match.memory.privateBytes || 0) || null;
        }
        if (match?.cpu && Number.isFinite(match.cpu.percentCPUUsage)) {
          cpuPercent = Math.round(match.cpu.percentCPUUsage * 10) / 10;
        }
      } catch {}
    }
    const hasFreshThumb = Boolean(t.thumbnail && t.thumbnailUrl === t.url);
    let thumbnail = t.thumbnail || null;
    if (!t.localPage && !sleeping) {
      if (hasFreshThumb) {
        if ((Date.now() - (t.thumbnailAt || 0)) >= 12000) o.tabs.captureTabThumbnail(t).catch(() => {});
      } else {
        thumbnail = await o.tabs.captureTabThumbnail(t);
      }
    }
    return {
      id: t.id,
      title: t.title || 'New Tab',
      url: t.localUrl || t.url || '',
      thumbnail: thumbnail || null,
      memoryKb,
      cpuPercent,
      sleeping,
      localPage: Boolean(t.localPage),
    };
  });
  h('tabs:set-container', (o, p = {}) => o.tabs.setTabContainer(p.tabId, p.containerId || null));
  h('tabs:split-set', (o, p = {}) => (p?.leftTabId && p?.rightTabId ? o.tabs.setSplitView(p.leftTabId, p.rightTabId, p) : o.tabs.closeSplitView()));
  h('tabs:split-close', (o) => o.tabs.closeSplitView());
  h('tabs:group-create', (o, p = {}) => o.createGroup(p));
  h('tabs:group-update', (o, p = {}) => o.updateGroup(p.id, p));
  h('tabs:group-collapse', (o, p = {}) => o.setGroupCollapsed(p.id, Boolean(p.collapsed)));
  h('tabs:group-assign', (o, p = {}) => o.tabs.setTabGroup(p.tabId, p.groupId || null));
  h('tabs:group-delete', (o, id) => o.deleteGroup(id));
  h('tabs:group-close', (o, id) => o.tabs.closeGroup(id));

  h('containers:add', (_o, c = {}) => {
    const list = [...(store.getSettingsRaw().people?.containers || [])];
    const item = { id: c.id || `ctr-${Date.now()}`, name: String(c.name || 'Container').slice(0, 40), color: c.color || '#3551d2', icon: c.icon || 'fingerprint', temporary: Boolean(c.temporary) };
    list.push(item); store.updateSetting('people', 'containers', list); emitAll(); return item;
  });
  h('containers:update', (_o, p = {}) => {
    const list = (store.getSettingsRaw().people?.containers || []).map((c) => (c.id === p.id ? { ...c, ...(p.patch || p), id: c.id } : c));
    store.updateSetting('people', 'containers', list); emitAll(); return list;
  });
  h('containers:remove', (_o, id) => {
    const list = (store.getSettingsRaw().people?.containers || []).filter((c) => c.id !== id);
    store.updateSetting('people', 'containers', list);
    for (const c of appController.windows?.values?.() || []) {
      if (c.closed) continue;
      for (const tab of c.tabs?.tabs?.values?.() || []) {
        if (tab.containerId === id) c.tabs.setTabContainer(tab.id, null);
      }
    }
    appController.sessionManager?.removeContainerSession?.(id)?.catch?.(() => {});
    emitAll(); return list;
  });

  h('favorites:toggle', (o) => { const cur = o.tabs.getActive(); const r = store.toggleFavorite({ url: cur?.url, title: cur?.title, favicon: cur?.favicon, privateMode: o.privateMode }); emitAll(); return r; });
  h('favorites:remove', (o, u) => { const r = store.removeFavorite(u, { privateMode: o.privateMode }); emitAll(); return r; });
  h('bookmarks:add', (_o, p = {}) => { const r = p.id ? store.updateBookmark(p.id, p) : store.addBookmark({ title: p.title, url: p.url, favicon: p.favicon, parentId: p.parentId || p.folder || 'root-bar', confirmDuplicate: true }); emitAll(); return r; });
  h('favorites:update', (_o, p = {}) => { const r = store.updateBookmark(p.id, p.patch || p); emitAll(); return r; });
  h('favorites:remove-id', (_o, p = {}) => { const r = store.removeBookmark(typeof p === 'string' ? p : p.id); emitAll(); return r; });
  h('favorites:create-folder', (_o, p = {}) => { const r = store.createBookmarkFolder({ title: p?.title || 'New Folder', parentId: p?.parentId || 'root-other' }); emitAll(); return r; });
  h('favorites:reorder', (_o, p = {}) => { const r = store.reorderBookmark(p.id, p.patch || p); emitAll(); return r; });
  h('bookmarks:import', async (o) => {
    const picked = await withDialog(o, () => dialog?.showOpenDialog?.(o.browserWindow, { title: 'Import Bookmarks', properties: ['openFile'], filters: [{ name: 'HTML Bookmarks', extensions: ['html', 'htm'] }] }));
    if (!picked || picked.canceled || !picked.filePaths?.[0]) return { imported: 0, canceled: true };
    const r = store.importBookmarks(fs.readFileSync(picked.filePaths[0], 'utf8'), { name: path.basename(picked.filePaths[0], path.extname(picked.filePaths[0])) }); emitAll(); return r;
  });
  h('bookmarks:list-profiles', (_o, p = {}) => {
    const { listBrowserProfiles } = require('./browser-import.js');
    return typeof listBrowserProfiles === 'function' ? listBrowserProfiles(p?.browser || p?.source || 'chrome') : [];
  });
  h('bookmarks:import-browser', (_o, p = {}) => {
    const { readBrowserBookmarks } = require('./browser-import.js');
    const res = readBrowserBookmarks(p?.browser || p?.source || 'chrome', p?.profileDir ? { profileDir: p.profileDir } : undefined);
    const r = store.importBookmarks(res.nodes, { name: `Imported from ${res.label}` }); emitAll(); return r;
  });
  h('bookmarks:export', async (o) => {
    const picked = await withDialog(o, () => dialog?.showSaveDialog?.(o.browserWindow, { title: 'Export Bookmarks', defaultPath: 'bookmarks.html', filters: [{ name: 'HTML', extensions: ['html'] }] }));
    if (!picked || picked.canceled || !picked.filePath) return { canceled: true };
    fs.writeFileSync(picked.filePath, store.exportBookmarks(), 'utf8'); return { exported: true, filePath: picked.filePath };
  });
  h('ntp:add', (_o, p = {}) => { const r = store.addNtpTile(p); emitAll(); return r; });
  h('ntp:update', (_o, p = {}) => { const r = store.updateNtpTile(p.oldUrl, p); emitAll(); return r; });
  h('ntp:remove', (_o, u) => { const r = store.removeNtpTile(u); emitAll(); return r; });

  h('history:query', (_o, p = {}) => store.queryHistory(typeof p === 'string' ? p : (p?.query || ''), { limit: p?.limit || 500 }));
  h('history:remove', (_o, p = {}) => { const r = store.removeHistory(typeof p === 'string' ? { id: p } : p); emitAll(); return r; });
  h('history:clear', (_o, p = {}) => { const r = store.clearHistory(p?.range || 'all-time'); emitAll(); return r; });
  h('history:reopen', (o, p = {}) => (p?.kind === 'window' ? false : o.restoreClosedTab(p?.id)));
  h('library:open', (o, p = {}) => (p?.newTab ? Boolean(o.createTab(p.url, true)) : o.navigate(p?.url || '')));
  h('cookies:list', async (o) => (await (o.session || appController.sessionManager.getNormalSession())?.cookies?.get?.({})) || []);
  h('cookies:remove', async (o, p = {}) => { const s = o.session || appController.sessionManager.getNormalSession(); if (s?.cookies?.remove && p?.url && p?.name) await s.cookies.remove(p.url, p.name); return true; });
  h('browsing-data:clear', async (o, opts = {}) => {
    const s = o.session || appController.sessionManager.getNormalSession();
    const range = opts.range || 'all-time';
    if (opts.history !== false && !o.privateMode) store.clearHistory(range);
    if (opts.downloads && !o.privateMode) store.clearDownloads({ range });
    if (opts.cookies) await s?.clearStorageData?.({ storages: ['cookies', 'localstorage', 'indexdb'] }).catch(() => {});
    if (opts.cache) await s?.clearCache?.().catch(() => {});
    emitAll(); return true;
  });

  h('settings:get', () => store.getSettings());
  h('settings:update', async (o, p = {}) => {
    store.updateSetting(p.section, p.key, p.value, { privateMode: o.privateMode });
    if (p.section === 'appearance' && p.key === 'zenSidebarPinned' && p.value === true) {
      store.updateSetting('appearance', 'verticalCollapsed', false, { privateMode: o.privateMode });
    }
    if ((p.section === 'privacy' || p.section === 'system') && ['proxyMode', 'proxyRules', 'proxyBypass'].includes(p.key)) await appController.sessionManager?.applyProxy?.();
    if (p.section === 'privacy' && ['doNotTrack', 'gpc', 'httpsOnly', 'blockThirdPartyCookies', 'adblockExceptions'].includes(p.key)) appController.sessionManager?.applyPrivacy?.();
    if (p.section === 'privacy' && ['secureDns', 'secureDnsProvider'].includes(p.key)) appController.applySecureDns?.();
    if (p.section === 'languages' && ['spellCheck', 'preferred'].includes(p.key)) appController.sessionManager?.applySpellCheck?.();
    const latest = store.getSettings();
    if (p.section === 'appearance' && p.key === 'theme') appController.syncNativeTheme?.(latest?.appearance?.theme);
    for (const c of appController.windows?.values?.() || []) if (!c.closed) { c.applySettings?.(latest); c.shellWebContents?.send?.('settings:changed', { settings: latest }); appController.emitState?.(c); }
    return { settings: latest };
  });
  h('settings:reset-section', async (o, p) => {
    const section = typeof p === 'string' ? p : (p?.section || 'all');
    const next = store.resetSettingsSection(section, { privateMode: o.privateMode });
    if (section === 'sitePermissions' || section === 'privacy' || section === 'all') {
      appController.sessionManager?.normalPermissionManager?.defaults?.clear?.();
      appController.sessionManager?.privatePermissionManager?.defaults?.clear?.();
      for (const c of appController.windows?.values?.() || []) {
        if (!c.closed) c.permissionManager?.defaults?.clear?.();
      }
    }
    await appController.sessionManager?.applyProxy?.();
    appController.sessionManager?.applyPrivacy?.();
    appController.applySecureDns?.();
    appController.sessionManager?.applySpellCheck?.();
    appController.syncNativeTheme?.(next?.appearance?.theme);
    for (const c of appController.windows?.values?.() || []) if (!c.closed) { c.applySettings?.(next); appController.emitState?.(c); }
    return next;
  });
  const routeSnapshot = () => {
    const pv = store.getSettingsRaw().privacy || {};
    const mode = pv.proxyMode || 'system', rules = String(pv.proxyRules || '').trim();
    let route = 'custom';
    if (mode === 'system') route = 'system';
    else if (mode === 'direct') route = 'direct';
    else if (mode === 'dove' || rules.includes('17897')) route = 'dove';
    else if (mode === 'lisahost' || rules.includes('28443')) route = 'lisahost';
    return { route, proxyMode: mode, proxyRules: rules, proxyBypass: pv.proxyBypass || '' };
  };
  h('routes:get', () => routeSnapshot());
  h('routes:set', async (o, route) => {
    const preset = PROXY_PRESETS[route] || (route && typeof route === 'object' ? route : PROXY_PRESETS.system);
    for (const [k, v] of Object.entries(preset)) store.updateSetting('privacy', k, v, { privateMode: o.privateMode });
    await appController.sessionManager.applyProxy(); emitAll(); return routeSnapshot();
  });
  h('startup:add-page', (_o, u) => { const n = isHttpUrl(u) ? u : (u ? `https://${String(u).trim()}` : ''); if (!n) return false; const pages = [...(store.getSettingsRaw().startup?.pages || [])]; if (!pages.includes(n)) pages.push(n); store.updateSetting('startup', 'pages', pages); emitAll(); return pages; });
  h('startup:remove-page', (_o, i) => { const pages = [...(store.getSettingsRaw().startup?.pages || [])]; if (Number.isInteger(i) && i >= 0 && i < pages.length) pages.splice(i, 1); store.updateSetting('startup', 'pages', pages); emitAll(); return pages; });
  h('startup:use-current', (o) => { const pages = [...o.tabs.tabs.values()].map((t) => t.url).filter(isHttpUrl); store.updateSetting('startup', 'pages', pages); store.updateSetting('startup', 'mode', 'specific'); emitAll(); return pages; });
  h('shortcuts:update', (_o, p = {}) => {
    const cur = (store.getSettingsRaw().system?.shortcuts || DEFAULT_SHORTCUTS).map((s) => ({ ...s, bindings: [...(s.bindings || [])] }));
    if (p.op === 'reset-all') store.updateSetting('system', 'shortcuts', DEFAULT_SHORTCUTS.map((s) => ({ ...s, bindings: [...s.bindings] })));
    else {
      const it = cur.find((s) => s.id === p.id);
      if (it) {
        if (p.op === 'add' && p.combo && !it.bindings.includes(p.combo)) it.bindings.push(p.combo);
        else if (p.op === 'remove') it.bindings = it.bindings.filter((b) => b !== p.combo);
        else if (p.op === 'reset') { const def = DEFAULT_SHORTCUTS.find((d) => d.id === p.id); if (def) it.bindings = [...def.bindings]; }
        it.keys = it.bindings[0] || ''; store.updateSetting('system', 'shortcuts', cur);
      }
    }
    const latest = store.getSettings();
    for (const c of appController.windows?.values?.() || []) if (!c.closed) { c.applySettings?.(latest); appController.emitState?.(c); }
    return store.getSettingsRaw().system.shortcuts;
  });
  h('profile:update', (_o, p = {}) => {
    const pe = store.getSettingsRaw().people || {}, list = (pe.profiles || [{ id: 'prof-1', name: 'Default', color: '#3551d2', avatar: 'default' }]).map((x) => ({ ...x }));
    const t = list.find((x) => x.id === (p.id || pe.activeProfileId)) || list[0];
    if (typeof p.name === 'string' && p.name.trim()) { t.name = p.name.trim().slice(0, 40); store.updateSetting('people', 'profileName', t.name); }
    if (typeof p.color === 'string') t.color = p.color;
    if (typeof p.avatar === 'string') t.avatar = p.avatar;
    store.updateSetting('people', 'profiles', list); emitAll(); return list;
  });
  h('profile:add', (_o, p = {}) => {
    const pe = store.getSettingsRaw().people || {};
    const list = (pe.profiles || [{ id: 'prof-1', name: pe.profileName || 'Person 1', color: '#3551d2', avatar: 'default' }]).map((x) => ({ ...x }));
    const item = { id: `prof-${Date.now()}`, name: String(p.name || `Person ${list.length + 1}`).trim().slice(0, 40), color: p.color || '#2e8b57', avatar: p.avatar || 'default' };
    list.push(item);
    store.updateSetting('people', 'profiles', list);
    store.updateSetting('people', 'activeProfileId', item.id);
    store.updateSetting('people', 'profileName', item.name);
    emitAll(); return item;
  });
  h('profile:switch', (_o, id) => {
    const pe = store.getSettingsRaw().people || {};
    const found = (pe.profiles || []).find((x) => x.id === id);
    if (!found) return false;
    store.updateSetting('people', 'activeProfileId', found.id);
    store.updateSetting('people', 'profileName', found.name);
    emitAll(); return true;
  });
  h('profile:remove', (_o, id) => {
    const pe = store.getSettingsRaw().people || {};
    const list = (pe.profiles || []).filter((x) => x.id !== id);
    if (!list.length) return false;
    store.updateSetting('people', 'profiles', list);
    if (pe.activeProfileId === id) {
      store.updateSetting('people', 'activeProfileId', list[0].id);
      store.updateSetting('people', 'profileName', list[0].name);
    }
    emitAll(); return true;
  });
  h('privacy:noise-exception', (_o, p = {}) => {
    const raw = p && typeof p === 'object' ? p : { origin: p };
    const origObj = raw.origin && typeof raw.origin === 'object' ? raw.origin : null;
    const orig = String(origObj ? origObj.origin : (raw.origin || '')).trim();
    if (!orig) return [];
    const remove = typeof raw.remove === 'boolean' ? raw.remove : (origObj ? origObj.allow === false : raw.allow === false);
    const cur = [...(store.getSettingsRaw().privacy?.noiseExceptions || [])];
    const next = remove ? cur.filter((x) => x !== orig) : (cur.includes(orig) ? cur : [...cur, orig]);
    store.updateSetting('privacy', 'noiseExceptions', next);
    emitAll(); return next;
  });
  h('downloads:add-local', (o, p = {}) => {
    const rec = store.addDownload({ filename: p.filename || 'page.html', url: p.url || '', state: 'completed', totalBytes: Number(p.bytes) || 0, receivedBytes: Number(p.bytes) || 0 }, { privateMode: o.privateMode });
    emitAll(); return rec;
  });
  h('ublock:toggle', () => { const v = store.setUblockEnabled(!store.data.ublockEnabled); emitAll(); return v; });
  h('ublock:purge', () => {
    store.data.ublockBlockedTotal = 0;
    for (const c of appController.windows?.values?.() || []) {
      if (!c.closed) c.tabs?.blockedByWcId?.clear?.();
    }
    store.scheduleSave(); emitAll(); return true;
  });
  h('ublock:toggle-site', (_o, rawOrigin) => {
    const { normalizeAllowlistHost } = require('./session-manager.js');
    const norm = normalizeAllowlistHost(rawOrigin);
    if (!norm) return { allowlisted: false, exceptions: [] };
    const cur = [...(store.getSettingsRaw().privacy?.adblockExceptions || [])];
    const filtered = cur.filter((x) => normalizeAllowlistHost(x) !== norm);
    let allowlisted = false;
    if (filtered.length === cur.length) { filtered.push(norm); allowlisted = true; }
    store.updateSetting('privacy', 'adblockExceptions', filtered);
    appController.sessionManager?.applyPrivacy?.();
    emitAll();
    return { allowlisted, exceptions: filtered };
  });
  h('search:suggest', async (o, rawQuery) => {
    const q = String(rawQuery || '').trim();
    const sr = store.getSettingsRaw()?.search || {};
    if (o.privateMode || !sr.remoteSuggestions || q.length < 2 || q.length > 200) return [];
    const fetchFn = electron.net?.fetch || globalThis.fetch;
    if (typeof fetchFn !== 'function') return [];
    const engine = sr.defaultEngine || sr.engine || 'Google';
    const enc = encodeURIComponent(q);
    const endpoint = engine === 'Bing' ? `https://api.bing.com/osjson.aspx?query=${enc}`
      : engine === 'DuckDuckGo' ? `https://duckduckgo.com/ac/?q=${enc}&type=list`
      : engine === 'Ecosia' ? `https://ac.ecosia.org/autocomplete?q=${enc}&type=list`
      : engine === 'Baidu' ? `https://suggestion.baidu.com/su?wd=${enc}&action=opensearch`
      : `https://suggestqueries.google.com/complete/search?client=firefox&q=${enc}`;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 1500);
    timer.unref?.();
    try {
      const res = await fetchFn(endpoint, { signal: ac.signal, headers: { Accept: 'application/json' } });
      if (!res?.ok) return [];
      const data = await res.json();
      const rawList = Array.isArray(data?.[1]) ? data[1] : [];
      return rawList.filter((x) => typeof x === 'string' && x.trim()).slice(0, 5);
    } catch { return []; } finally { clearTimeout(timer); }
  });

  h('downloads:choose-folder', async (o) => { const p = await withDialog(o, () => dialog?.showOpenDialog?.(o.browserWindow, { title: 'Choose Download Folder', properties: ['openDirectory'] })); if (!p || p.canceled || !p.filePaths?.[0]) return null; store.updateSetting('downloads', 'folder', p.filePaths[0]); emitAll(); return p.filePaths[0]; });
  h('downloads:action', (o, p = {}) => o.downloads?.action?.({ id: p.id, action: p.action, mode: o.privateMode ? 'private' : 'normal' }));
  h('downloads:retry', (o, id) => o.downloads?.retry?.({ id, mode: o.privateMode ? 'private' : 'normal' }));
  h('downloads:show', (o, id) => o.downloads?.show?.({ id, mode: o.privateMode ? 'private' : 'normal' }));
  h('downloads:open', (o, id) => o.downloads?.open?.({ id, mode: o.privateMode ? 'private' : 'normal' }));
  h('downloads:remove-record', (o, id) => { const r = o.downloads?.removeRecord?.({ id, mode: o.privateMode ? 'private' : 'normal' }) ?? store.removeDownload(id, { privateMode: o.privateMode }); emitAll(); return r; });
  h('downloads:clear-completed', (o) => { const r = o.downloads?.clearCompleted?.(o.privateMode ? 'private' : 'normal') ?? store.clearCompletedDownloads({ privateMode: o.privateMode }); emitAll(); return r; });

  h('extensions:list', () => appController.extensions?.list?.() || []);
  h('extensions:manage', async (o, p = {}) => {
    if (p.key === 'ext-ubo' && p.action === 'toggle') {
      store.setUblockEnabled(!(store.data?.ublockEnabled !== false));
      emitAll();
      return { ok: true, enabled: store.data.ublockEnabled };
    }
    const ext = appController.extensions; if (!ext) return false;
    let r = false;
    if (p.action === 'import-directory') r = await ext.import(o, 'directory');
    else if (p.action === 'import-zip') r = await ext.import(o, 'zip');
    else if (p.action === 'popup') r = await ext.popup(o, p.key);
    else { const rec = ext.records?.find((x) => x.key === p.key || x.id === p.key); if (rec) r = await ext.change(rec.key, p.action === 'toggle' ? (rec.enabled ? 'disable' : 'enable') : p.action); }
    emitAll(); return r;
  });
  h('extensions:dev-mode', (_o, v) => { store.setDeveloperMode(Boolean(v)); emitAll(); return Boolean(v); });
  ipcMain.handle('extensions:bridge', (e, p) => {
    const { method, args } = p && typeof p === 'object' ? p : {};
    return appController.extensions?.bridge?.(e, method, args);
  });

  h('files:open', async (o, k) => { const p = await withDialog(o, () => dialog?.showOpenDialog?.(o.browserWindow, { title: 'Open File', properties: [k === 'directory' ? 'openDirectory' : 'openFile'] })); return (!p || p.canceled || !p.filePaths?.[0]) ? false : o.navigate(pathToFileURL(p.filePaths[0]).href); });
  h('files:save-page', async (o) => {
    const tab = o.tabs.getActive();
    const wc = tab?.view?.webContents;
    if (!wc) return false;
    const { safeFilename } = require('./download-manager.js');
    let rawName = String(tab.title || '').trim();
    if (!rawName || rawName === 'New Tab') {
      try { const u = new URL(tab.url || wc.getURL?.() || ''); rawName = path.basename(u.pathname) || u.hostname || 'page'; } catch { rawName = 'page'; }
    }
    rawName = safeFilename(rawName);
    if (!/\.html?$/i.test(rawName)) rawName = `${rawName.replace(/[. ]+$/, '') || 'page'}.html`;
    const p = await withDialog(o, () => dialog?.showSaveDialog?.(o.browserWindow, { title: 'Save Page', defaultPath: rawName, filters: [{ name: 'Webpage', extensions: ['html'] }] }));
    if (!p || p.canceled || !p.filePath) return false;
    await wc.savePage(p.filePath, 'HTMLComplete');
    return true;
  });

  h('permissions:list', (o) => o.permissionManager?.list?.() || o.permissionManager?.listDecisions?.() || store.listPermissions());
  h('permissions:respond', (o, p = {}) => o.permissionManager?.respond?.(p.id, p.decision, o.id));
  h('permissions:reset-origin', (o, orig) => o.permissionManager?.resetOrigin?.(orig));
  h('permissions:set-default', (o, p = {}) => { const r = o.permissionManager?.setDefault?.(p.capability, p.decision); emitAll(); return r; });
  h('permissions:set-origin', (o, p = {}) => o.permissionManager?.setOrigin?.(p.origin, p.capability, p.decision) ?? o.permissionManager?.setDecision?.(p.origin, p.capability, p.decision));

  h('window:create', () => { appController.createWindow({ mode: 'normal' }); return true; });
  h('window:create-private', () => { appController.createPrivateWindow(); return true; });
  h('window:toggle-fullscreen', (o) => o.toggleFullscreen());
  h('window:maximize', (o) => o.toggleMaximize());
  h('system:default-browser', (_o, op) => { if (op === 'set' && process.platform === 'win32') { try { shell?.openExternal?.('ms-settings:defaultapps'); } catch {} } return { supported: true, isDefault: false }; });
  h('overlay:show', (o, p = {}) => o.overlay?.show?.({ surfaceType: p.surfaceType, payload: p.payload, bounds: p.bounds, focus: p.options?.focus !== false }));
  h('overlay:warm', (o) => { o.overlay?.warmUp?.(); return true; });
  h('overlay:action', (o, p = {}) => o.overlay?.handleAction?.(p));
  h('overlay:dismiss', (o, onlySurfaceType) => o.overlay?.dismiss?.(typeof onlySurfaceType === 'string' ? onlySurfaceType : null) || false);
  h('overlay:ready', (o) => o.overlay?.handleReady?.() || true);
  ipcMain.on('overlay:painted', (e, v) => { try { ownerFor(e).overlay?.handlePainted?.(v); } catch {} });
  h('context-menu', (o, p = {}) => o.overlay?.show?.({ surfaceType: 'menu', payload: { contextMenu: true, ...p }, bounds: p.anchor }));

  ipcMain.on('shell:viewport', (e, b) => { try { ownerFor(e).setViewport(validateViewport(b)); } catch {} });
  ipcMain.on('shell:atmosphere-sync', (e, p) => { try { ownerFor(e).atmosphereOverlay?.sync?.(p); } catch {} });
  ipcMain.on('shell:atmosphere-pulse', (e, k) => { try { ownerFor(e).atmosphereOverlay?.pulse?.(k); } catch {} });
  ipcMain.on('atmosphere:ready', (e) => {
    try {
      for (const c of appController.windows?.values?.() || []) {
        if (!c.closed && c.atmosphereOverlay?.ownsWebContents?.(e.sender)) { c.atmosphereOverlay.handleReady(); break; }
      }
    } catch {}
  });
  ipcMain.on('shell:preconnect', (e, url) => {
    try {
      if (typeof url !== 'string' || !isHttpUrl(url)) return;
      const o = ownerFor(e);
      const s = o.session || appController.sessionManager.getNormalSession();
      s?.preconnect?.({ url, numSockets: 4 });
    } catch {}
  });
  ipcMain.on('window:minimize', (e) => { try { ownerFor(e).minimize(); } catch {} });
  ipcMain.on('window:maximize', (e) => { try { ownerFor(e).toggleMaximize(); } catch {} });
  ipcMain.on('window:close', (e) => { try { ownerFor(e).close(); } catch {} });
  ipcMain.on('stealth:theme', (e, payload) => {
    try {
      const dark = typeof payload === 'boolean' ? payload : (payload && typeof payload.dark === 'boolean' ? payload.dark : null);
      if (typeof dark !== 'boolean') return;
      const bg = (payload && typeof payload.bg === 'string' && /^#[0-9a-f]{6}$/i.test(payload.bg)) ? payload.bg : null;
      const o = appController.resolveWebContents?.(e.sender);
      if (o && !o.closed && o.stealthCoverView?.webContents === e.sender) o.setStealthDark?.(dark, bg);
    } catch {}
  });
}

module.exports = { registerIpc, runtimeInfo, restoreNormalSession, validateViewport };
