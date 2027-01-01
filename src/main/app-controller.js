'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { WindowController } = require('./window-controller.js');
const { OverlayController } = require('./overlay-controller.js');
const { SEARCH_ENGINES, isHttpUrl, isFileUrl } = require('./navigation.js');

class AppController {
  constructor(opts = {}) {
    if (!opts.store || !opts.sessionManager || typeof opts.createBrowserWindow !== 'function' || typeof opts.createRemoteView !== 'function') throw new Error('AppController dependencies are incomplete');
    Object.assign(this, {
      app: opts.app, store: opts.store, sessionManager: opts.sessionManager, createBrowserWindow: opts.createBrowserWindow,
      createRemoteView: opts.createRemoteView, createOverlayView: opts.createOverlayView || null, createAtmosphereOverlay: opts.createAtmosphereOverlay || null, overlayUrl: opts.overlayUrl || null,
      normalizeUrl: opts.normalizeUrl, downloadManagers: opts.downloadManagers || {}, popupManager: opts.popupManager || null,
      certificateManager: null, screenModule: opts.screenModule || null, runtimeProvider: opts.runtimeProvider || null,
      idFactory: opts.idFactory || (() => crypto.randomUUID()), windows: new Map(), pendingStateControllers: new Set(),
      stateNotificationHandle: null, recentlyClosedWindows: [], quitting: false, sessionSavedForQuit: false, sessionSaveTimer: null,
      stealthEnabled: Boolean(opts.stealthEnabled), stealthCoverUrl: opts.stealthCoverUrl, trayEnabled: Boolean(opts.trayEnabled),
      onTrayHide: typeof opts.onTrayHide === 'function' ? opts.onTrayHide : null,
      onExternalProtocol: typeof opts.onExternalProtocol === 'function' ? opts.onExternalProtocol : null,
      isDarkTheme: typeof opts.isDarkTheme === 'function' ? opts.isDarkTheme : () => false,
      syncNativeTheme: typeof opts.syncNativeTheme === 'function' ? opts.syncNativeTheme : null,
      onStabilityEvent: typeof opts.onStabilityEvent === 'function' ? opts.onStabilityEvent : null,
      pendingAuth: new Map(), pendingPasswordDismiss: null,
    });
    this.historyMaintenanceTimer = setInterval(() => { if (this.store.pruneHistory?.()) this.emitModeState('normal'); }, 3600_000);
    this.historyMaintenanceTimer.unref?.();
    this.tabSleepTimer = setInterval(() => this.sweepIdleTabs(), 30_000);
    this.tabSleepTimer.unref?.();
  }

  get normalWindows() { return [...this.windows.values()].filter((w) => w.mode === 'normal'); }
  get privateWindows() { return [...this.windows.values()].filter((w) => w.mode === 'private'); }

  handleTabStateSaved(c, tab, snap) { if (!c.privateMode) { if (tab === null && snap === null) this.saveSession({ force: true }); else this.scheduleSessionSave(); } }
  scheduleSessionSave(ms = 1500) {
    if (this.sessionSavedForQuit || typeof this.store?.setSessionRestore !== 'function' || this.sessionSaveTimer) return;
    this.sessionSaveTimer = setTimeout(() => { this.sessionSaveTimer = null; this.saveSession(); }, Math.max(0, ms));
    this.sessionSaveTimer.unref?.();
  }
  saveSession({ force = false } = {}) {
    if (this.sessionSaveTimer) { clearTimeout(this.sessionSaveTimer); this.sessionSaveTimer = null; }
    if (typeof this.store?.setSessionRestore !== 'function' || (this.sessionSavedForQuit && !force)) return null;
    const windows = [];
    for (const c of this.windows.values()) { if (c.mode === 'normal' && !c.privateMode && !c.closed) { const s = c.tabs?.getRestoreSnapshot?.(); if (s?.tabs?.length) windows.push(s); } }
    return (!windows.length && (this.quitting || force)) ? null : this.store.setSessionRestore({ windows });
  }
  sweepIdleTabs() {
    for (const c of this.windows.values()) {
      if (c.closed) continue;
      c.checkWatchdog?.();
      const activeDl = new Set((c.downloads?.getActiveRecords?.(c.privateMode) || []).map((r) => r.sourceTabId).filter(Boolean));
      for (const tab of c.tabs?.tabs?.values?.() || []) Promise.resolve(c.tabs.sleepTab(tab, activeDl)).catch(() => {});
    }
  }

  createWindow({ mode = 'normal', ensureInitialTab = true, deferShow = false, skipStealthStart = false } = {}) {
    const privateMode = mode === 'private';
    const targetSession = privateMode ? this.sessionManager.acquirePrivateSession() : this.sessionManager.getNormalSession();
    const windowId = this.idFactory(), bw = this.createBrowserWindow({ mode, privateMode, deferShow, skipStealthStart });
    const sessionPartition = privateMode ? this.sessionManager.privatePartition : this.sessionManager.normalPartition;
    const settings = this.store.getSettingsRaw?.() || this.store.getSettings?.() || {};

    let controller = null;
    const overlayController = new OverlayController({
      ownerId: windowId, container: bw.contentView,
      createView: this.createOverlayView ? (o) => this.createOverlayView({ ...o, browserWindow: bw }) : null,
      overlayUrl: this.overlayUrl,
      getViewport: () => { const [w, h] = bw.getContentSize?.() || [1280, 800]; return { width: w, height: h }; },
      onAction: (req) => this.handleOverlayAction(controller, req),
      onBeforeInput: (e, i) => controller?.handleBeforeInputStealth?.(e, i),
      onDismiss: (st) => {
        if (st?.surfaceType === 'html-mirror') controller?.shellWebContents?.send?.('overlay:mirror-dismiss');
        if (st?.surfaceType === 'permission') {
          const permId = st.payload?.id || st.payload?.options?.[0]?.payload?.id;
          if (permId) controller?.permissionManager?.dismiss?.(permId, controller.id);
          if (st.payload?.passwordOffer?.token) this.pendingPasswordDismiss?.(st.payload.passwordOffer.token);
        }
        if (st?.surfaceType === 'auth' && st.payload?.id) this.settleHttpAuth(st.payload.id, null);
        if (st?.surfaceType === 'sheet') {
          const opts = st.payload?.options || [];
          const d = opts.find((o) => o?.action === 'cert-deny'); if (d?.payload?.id) this.certificateManager?.deny?.(d.payload.id);
          const dc = opts.find((o) => o?.action === 'display-capture-cancel' || o?.action === 'display-capture-source');
          if (dc?.payload?.id) controller?.permissionManager?.cancelDisplayCapture?.(dc.payload.id, controller.id);
          const dev = opts.find((o) => o?.action === 'device-cancel' || o?.action === 'device-select');
          if (dev?.payload?.id) controller?.permissionManager?.cancelDeviceChoice?.(dev.payload.id, controller.id);
          const fsa = opts.find((o) => o?.action === 'fsa-restricted-deny' || o?.action === 'fsa-restricted-allow');
          if (fsa?.payload?.id) controller?.permissionManager?.respondFileSystemRestricted?.(fsa.payload.id, 'deny', controller.id);
          const cu = opts.find((o) => o?.action === 'close-tab-stay');
          if (cu?.payload?.resolve) cu.payload.resolve(false);
          else if (cu?.payload?.tabId) this.settleBeforeUnload?.(cu.payload.tabId, false);
        }
      },
      getLocale: () => (this.store.getSettingsRaw?.() || {})?.general?.language || 'system',
      onState: () => { if (controller) this.emitState(controller); },
    });

    const atmosphereOverlay = (!privateMode && typeof this.createAtmosphereOverlay === 'function')
      ? this.createAtmosphereOverlay({ parentWindow: bw })
      : null;

    controller = new WindowController({
      id: windowId, browserWindow: bw, mode, sessionPartition, privateMode, overlayController, atmosphereOverlay, screenModule: this.screenModule,
      resolvePartition: (containerId) => {
        if (privateMode || !containerId) return sessionPartition;
        const people = this.store.getSettingsRaw?.()?.people || {};
        if (!people.containersEnabled) return sessionPartition;
        const ctr = (people.containers || []).find((x) => x && x.id === containerId);
        const entry = this.sessionManager?.ensureContainerSession?.(containerId, { temporary: Boolean(ctr?.temporary) });
        return entry?.partition || sessionPartition;
      },
      viewFactory: (o = {}) => this.createRemoteView({ session: targetSession, sessionPartition: o?.sessionPartition || sessionPartition, privateMode, stealthCover: Boolean(o?.stealthCover) }),
      normalizeUrl: this.normalizeUrl, newTabUrl: () => (privateMode ? '' : this.extensions?.newTabUrl() || ''),
      onPopup: ({ url }) => { if (isHttpUrl(url)) controller.createTab(url, true); },
      onWindowOpen: (req) => this.handleWindowOpen(controller, req),
      onExternalProtocol: (url) => this.onExternalProtocol?.(url),
      allowsUrl: (url) => Boolean(this.extensions?.allows?.(url)),
      onConfirmBeforeUnload: (tab) => this.confirmBeforeUnload(controller, tab),
      isOwnedFocusActive: (owner) => this.isOwnedFocusActive(owner),
      isTabBusy: (tab, dlSet = null, opts = null) => {
        const sid = tab?.view?.webContents?.id; if (sid === undefined) return false;
        const hasDl = dlSet instanceof Set ? dlSet.has(String(sid)) : Boolean(controller?.downloads?.getActiveRecords?.(privateMode)?.some((r) => r.sourceTabId === String(sid)));
        if (hasDl) return true;
        if (controller?.permissionManager?.hasAnyFileSystemGrantForOrigin?.(tab?.url || tab?.view?.webContents?.getURL?.() || '')) return true;
        if (opts?.forThrottling) return Boolean(this.sessionManager?.hasInFlightNetwork?.(sid) || this.sessionManager?.isWebContentsNetworkBusy?.(sid));
        return Boolean(this.sessionManager?.isWebContentsNetworkBusy?.(sid));
      },
      onContextMenu: (o, t, p, wc) => this.showContextMenu(o, t, p, wc),
      onShortcut: (o, t, cmd) => this.handleRemoteShortcut(o, t, cmd),
      onVisit: (t, m) => this.recordVisit(controller, t, m),
      onVisitTitle: (t, url, title) => { if (!controller.privateMode) this.store.updateVisitTitle?.(url, title, { privateMode: false }); },
      onPrivateClose: (o) => this.requestWindowClose(o, true), onNormalClose: (o) => this.requestWindowClose(o, false),
      onState: (o, opts) => this.emitState(o, opts), onClosed: (o) => this.removeWindow(o),
      onTabStateSaved: (t, s) => this.handleTabStateSaved(controller, t, s), stateProvider: (o) => this.stateFor(o),
      deferLocalViews: true, stealthEnabled: this.stealthEnabled, startInStealthCover: this.stealthEnabled && !privateMode && !skipStealthStart,
      stealthCoverUrl: this.stealthCoverUrl,
      onHideToTray: this.trayEnabled ? (o, r) => this.hideWindowToTray(o, r) : null,
      canHideToTray: (o) => this.shouldHideToTray(o),
      isQuitting: () => Boolean(this.quitting), onStealthWindowOpen: (o, d, v) => this.handleStealthWindowOpen(o, d, v), isDarkTheme: this.isDarkTheme,
      isProxyReady: () => (privateMode ? this.sessionManager.privateProxySettled !== false : this.sessionManager.normalProxySettled !== false),
      whenProxyReady: (ms) => (privateMode ? (this.sessionManager.whenPrivateProxyReady?.(ms) || Promise.resolve(true)) : (this.sessionManager.whenNormalProxyReady?.(ms) || Promise.resolve(true))),
      preconnect: (url) => this.sessionManager.preconnect?.(url, { privateMode }),
      onStabilityEvent: this.onStabilityEvent,
    });
    controller.applySettings(settings);
    controller.overlay = overlayController;
    controller.downloads = this.downloadManagers[mode] || (privateMode ? this.sessionManager.privateDownloadManager : null);
    controller.session = targetSession;
    controller.permissionManager = privateMode ? this.sessionManager.privatePermissionManager : this.sessionManager.normalPermissionManager;
    this.windows.set(windowId, controller);

    bw.on?.('maximize', () => bw.webContents.send?.('window:maximized', true));
    bw.on?.('unmaximize', () => bw.webContents.send?.('window:maximized', false));
    let resolveShellReady;
    controller.shellReadyPromise = new Promise((r) => { resolveShellReady = r; });
    bw.once?.('ready-to-show', () => resolveShellReady(true));
    bw.webContents.once?.('did-finish-load', () => {
      if (ensureInitialTab && !controller.tabs.getActive()) controller.createTab('', true);
      controller._sentRevs = null;
      this.emitState(controller, { immediate: true, force: true });
      resolveShellReady(true);
    });
    bw.webContents.on?.('render-process-gone', () => { if (!bw.isDestroyed?.()) { bw.webContents.once?.('did-finish-load', () => { controller._sentRevs = null; this.emitState(controller, { immediate: true, force: true }); }); bw.webContents.reload?.(); } });
    bw.loadFile(path.join(__dirname, '../renderer/index.html'));
    return controller;
  }

  stateFor(c) {
    const sRev = this.store.settingsRevision || 1, hRev = this.store.historyRevision || 1, bRev = this.store.bookmarkRevision || 1;
    if (this._sRev !== sRev) { this._sRev = sRev; this._sCache = this.store.getSettings?.() || {}; }
    if (this._hRev !== hRev) { this._hRev = hRev; this._hCache = (this.store.data?.history || []).slice(0, 120); }
    if (this._bRev !== bRev) {
      this._bRev = bRev;
      const bmAll = this.store.listBookmarks?.() || [];
      this._bfCache = bmAll.filter((b) => b.type === 'folder').map((f) => ({ id: f.id === 'root-bar' ? 'bar' : f.id === 'root-other' ? 'other' : f.id, rawId: f.id, title: f.title, parentId: f.parentId === 'root-bar' ? 'bar' : f.parentId === 'root-other' ? 'other' : f.parentId, builtIn: f.id === 'root-bar' || f.id === 'root-other' }));
      this._bmCache = bmAll.filter((b) => b.type === 'bookmark');
    }
    const uboEnabled = this.store.data?.ublockEnabled !== false;
    const uboBlockedTotal = this.store.data?.ublockBlockedTotal || 0;
    const userExts = this.extensions?.list?.() || [];
    const ruleCount = this.sessionManager?.getAdblockRuleCount?.() || 0;
    const uboBuiltIn = {
      id: 'ext-ubo', name: 'Built-in Ad & Tracker Blocker', version: '1.63.2', builtin: true, enabled: uboEnabled,
      desc: `Network ad & tracker blocker (${ruleCount} domain rules • ${uboBlockedTotal.toLocaleString()} blocked).`,
      permissions: ['webRequest', 'webRequestBlocking', '<all_urls>'],
    };
    const extensions = userExts.some((e) => e.id === 'ext-ubo') ? userExts : [uboBuiltIn, ...userExts];
    return {
      settings: this._sCache, settingsRevision: sRev, historyRevision: hRev, bookmarkRevision: bRev,
      bookmarks: this._bmCache, bookmarkFolders: this._bfCache,
      history: c.privateMode ? (this._emptyArr ||= []) : this._hCache,
      downloads: c.downloads?.list?.(c.privateMode ? 'private' : 'normal') || (c.privateMode ? (this._emptyArr ||= []) : (this.store.data?.downloads || []).slice(0, 30)),
      extensions,
      ntpTiles: this.store.data?.ntpTiles || [],
      ublockEnabled: uboEnabled,
      ublockBlockedTotal: uboBlockedTotal,
      developerMode: Boolean(this.store.data?.developerMode),
      recentlyClosedWindows: c.privateMode ? (this._emptyArr ||= []) : this.recentlyClosedWindows.slice(0, 5),
      runtime: this.runtimeProvider?.() || null,
    };
  }

  recordVisit(c, tab, meta = {}) { return (!c || c.privateMode) ? null : this.store.recordVisit?.({ url: meta.url || tab?.url, title: meta.title || tab?.title, privateMode: false, ...meta }); }

  showContextMenu(o, tab, params = {}, wc = null) {
    if (!o || o.closed) return;
    const items = [];
    if (params.misspelledWord) {
      const suggestions = Array.isArray(params.dictionarySuggestions) ? params.dictionarySuggestions.slice(0, 6) : [];
      for (const word of suggestions) items.push({ label: word, action: 'replace-misspelling', payload: { word } });
      items.push({ label: 'Add to dictionary', action: 'add-dictionary-word', payload: { word: params.misspelledWord } }, { type: 'separator' });
    }
    if (params.linkURL && isHttpUrl(params.linkURL)) {
      items.push(
        { label: 'Open link in new tab', action: 'open-link-tab', payload: { url: params.linkURL } },
        { label: 'Save link as…', action: 'save-link', payload: { url: params.linkURL } },
        { label: 'Copy link address', action: 'copy-text', payload: { text: params.linkURL } },
        { type: 'separator' },
      );
    }
    if (params.mediaType === 'image' && params.srcURL && isHttpUrl(params.srcURL)) {
      items.push(
        { label: 'Open image in new tab', action: 'open-link-tab', payload: { url: params.srcURL } },
        { label: 'Copy image', action: 'copy-image', payload: { x: params.x || 0, y: params.y || 0 } },
        { label: 'Save image as…', action: 'save-image', payload: { url: params.srcURL } },
        { label: 'Copy image address', action: 'copy-text', payload: { text: params.srcURL } },
        { type: 'separator' },
      );
    }
    const sel = String(params.selectionText || '').trim();
    if (params.isEditable) {
      items.push(
        { label: 'Cut', action: 'cut', enabled: Boolean(params.editFlags?.canCut ?? params.selectionText) },
        { label: 'Copy', action: 'copy', enabled: Boolean(params.editFlags?.canCopy ?? params.selectionText) },
        { label: 'Paste', action: 'paste', enabled: Boolean(params.editFlags?.canPaste ?? true) },
        { label: 'Select All', action: 'select-all', enabled: Boolean(params.editFlags?.canSelectAll ?? true) },
      );
      if (sel) {
        const engine = this.store?.getSettingsRaw?.()?.search?.defaultEngine || this.store?.getSettingsRaw?.()?.search?.engine || 'Google';
        const snippet = sel.length > 28 ? `${sel.slice(0, 27)}…` : sel;
        items.push({ label: `Search ${engine} for "${snippet}"`, action: 'search-selection', payload: { text: sel } });
      }
      items.push({ type: 'separator' });
    } else if (sel) {
      const engine = this.store?.getSettingsRaw?.()?.search?.defaultEngine || this.store?.getSettingsRaw?.()?.search?.engine || 'Google';
      const snippet = sel.length > 28 ? `${sel.slice(0, 27)}…` : sel;
      items.push(
        { label: 'Copy', action: 'copy-text', payload: { text: params.selectionText } },
        { label: `Search ${engine} for "${snippet}"`, action: 'search-selection', payload: { text: sel } },
        { type: 'separator' },
      );
    }
    items.push(
      { label: 'Back', action: 'back', enabled: Boolean(tab?.canGoBack) },
      { label: 'Forward', action: 'forward', enabled: Boolean(tab?.canGoForward) },
      { label: 'Reload', action: 'reload' },
      { type: 'separator' },
      { label: 'Save as…', action: 'save-page' },
      { label: 'Save as PDF…', action: 'print-pdf' },
      { label: 'Print…', action: 'print' },
      ...(isHttpUrl(tab?.url) ? [{ label: 'View page source', action: 'view-source' }] : []),
      { type: 'separator' },
      { label: 'Inspect', action: 'devtools' },
    );
    const liveBounds = (() => { try { const b = tab?.view?.getBounds?.(); return (b && b.width > 0 && b.height > 0) ? b : null; } catch { return null; } })();
    const vp = liveBounds || tab?.lastViewBounds || o.viewport || { x: 0, y: 0 };
    let ax = Math.round((params.x || 0) + vp.x);
    let ay = Math.round((params.y || 0) + vp.y);
    if (params.menuSourceType !== 'keyboard') {
      try {
        const cursor = this.screenModule?.getCursorScreenPoint?.();
        const cb = o.browserWindow?.getContentBounds?.();
        if (cursor && cb && cb.width > 0 && cb.height > 0) {
          const rx = Math.round(cursor.x - cb.x);
          const ry = Math.round(cursor.y - cb.y);
          const inWin = rx >= 0 && ry >= 0 && rx <= cb.width && ry <= cb.height;
          const inView = !vp.width || !vp.height || (rx >= vp.x - 24 && ry >= vp.y - 24 && rx <= vp.x + vp.width + 24 && ry <= vp.y + vp.height + 24);
          if (inWin && inView) { ax = rx; ay = ry; }
        }
      } catch {}
    }
    const anchor = { x: ax, y: ay, width: 1, height: 1 };
    o.overlay?.show?.({ surfaceType: 'menu', payload: { contextMenu: true, items, anchor, settings: this.store.getSettingsRaw?.() }, bounds: anchor, invokingWebContents: wc });
  }

  handleRemoteShortcut(o, tab, cmd) {
    if (!o || o.closed) return false;
    const t = o.tabs, send = (c) => o.shellWebContents?.send?.('shell:shortcut', c);
    const s = this.store?.getSettingsRaw?.() || {};
    const focusFind = () => { o.focusShell?.(); o.shellWebContents?.send?.('tabs:find-shortcut'); };
    const map = {
      'new-tab': () => o.createTab('', true),
      'close-tab': () => {
        if (!tab) return;
        if (tab.pinned && (s.tabs?.persistentPins || s.behavior?.persistentPins)) return;
        o.closeTab(tab.id, { respectBeforeUnload: true });
      },
      'restore-tab': () => o.restoreRecentlyClosed(),
      'new-window': () => this.createWindow({ mode: 'normal' }), 'new-private-window': () => this.createWindow({ mode: 'private' }),
      'close-window': () => o.close(), 'focus-address': () => o.focusAddress(), reload: () => t.reload(false), 'hard-reload': () => t.reload(true),
      back: () => t.goBack(), forward: () => t.goForward(), print: () => t.print(), devtools: () => { o.noteOwnedFocusHandoff?.(400); return t.openDevTools(); }, fullscreen: () => o.toggleFullscreen(),
      bookmark: () => o.shellWebContents?.send?.('tabs:bookmark-shortcut'), 'bookmark-bar': () => o.shellWebContents?.send?.('tabs:bookmark-bar-shortcut'),
      'find-next': () => { if (t.findState?.text) t.findInPage(t.findState.text, { forward: true, findNext: true }); else focusFind(); },
      'find-prev': () => { if (t.findState?.text) t.findInPage(t.findState.text, { forward: false, findNext: true }); else focusFind(); },
      'view-source': () => { const u = (tab || t.getActive())?.url || ''; if (isHttpUrl(u)) o.createTab(`view-source:${u}`, true); },
      home: () => { const a = s.appearance || {}; o.navigate(a.toolbarHomeUrl === 'custom' && a.toolbarHomeCustomUrl ? a.toolbarHomeCustomUrl : 'gemini://home'); },
      'save-page': () => o.shellWebContents?.send?.('files:shortcut', 'save-page'),
      'save-or-sidebar': () => { if (s.behavior?.verticalCollapseShortcut === false) o.shellWebContents?.send?.('files:shortcut', 'save-page'); else send('toggle-sidebar'); },
      history: () => this.openInternalTab(o, 'history'), downloads: () => this.openInternalTab(o, 'downloads'),
      bookmarks: () => this.openInternalTab(o, 'favorites'), settings: () => this.openInternalTab(o, 'settings'),
      'previous-tab': () => this.stepTab(o, -1), 'next-tab': () => this.stepTab(o, 1),
      'toggle-sidebar': () => send('toggle-sidebar'), 'toggle-zen': () => send('toggle-zen'), 'zen-pin-top': () => send('zen-pin-top'),
      'flip-sidebar': () => send('flip-sidebar'), 'tab-search': () => { o.focusShell?.(); send('tab-search'); }, 'copy-url': () => send('copy-url'),
    };
    if (map[cmd]) { map[cmd](); return true; }
    if (cmd?.startsWith('tab-')) { const ids = [...t.tabs.keys()], idx = Number(cmd.slice(4)); if (ids.length) t.activateTab(idx === 9 ? ids.at(-1) : ids[Math.min(idx - 1, ids.length - 1)]); return true; }
    return false;
  }
  openInternalTab(o, page) {
    const t = o?.tabs;
    if (!t) return false;
    const existing = [...t.tabs.values()].find((tab) => tab.localPage === page);
    if (existing) return t.activateTab(existing.id);
    const active = t.getActive();
    if (!active || active.localPage === 'home' || !active.url) return o.showPage(page);
    return Boolean(o.createTab(`gemini://${page}`, true));
  }
  stepTab(o, d) {
    const entries = [...o.tabs.tabs.values()];
    if (entries.length <= 1) return;
    const s = this.store?.getSettingsRaw?.() || {};
    const ordered = (s.tabs?.mruTabCycling || s.behavior?.mruTabCycling)
      ? entries.sort((a, b) => (Date.parse(b.lastActiveAt || '') || 0) - (Date.parse(a.lastActiveAt || '') || 0))
      : entries;
    const ids = ordered.map((t) => t.id);
    const idx = ids.indexOf(o.tabs.activeTabId);
    o.activateTab(ids[(Math.max(0, idx) + d + ids.length) % ids.length]);
  }

  confirmBeforeUnload(owner, tab) {
    if (!owner || owner.closed || !tab || !owner.overlay?.show) return Promise.resolve(false);
    const wc = tab.view?.webContents;
    if (wc?.isDestroyed?.() === true) return Promise.resolve(true);
    this._pendingBeforeUnload ||= new Map();
    if (this._pendingBeforeUnload.has(tab.id)) return Promise.resolve(false);
    return new Promise((resolve) => {
      const onDestroy = () => {
        if (!this._pendingBeforeUnload?.has(tab.id)) return;
        done(false);
        const opts = owner.overlay?.state?.payload?.options;
        if (Array.isArray(opts) && opts.some((o) => o?.action === 'close-tab-stay' && o?.payload?.tabId === tab.id)) {
          owner.overlay?.dismiss?.('sheet');
        }
      };
      const done = (leave) => {
        if (!this._pendingBeforeUnload?.has(tab.id)) return;
        this._pendingBeforeUnload.delete(tab.id);
        try { wc?.removeListener?.('destroyed', onDestroy); } catch {}
        resolve(Boolean(leave));
      };
      this._pendingBeforeUnload.set(tab.id, done);
      try { wc?.once?.('destroyed', onDestroy); } catch {}
      const shown = owner.overlay.show({
        surfaceType: 'sheet',
        payload: {
          label: 'Leave site?',
          title: 'Leave site?',
          message: 'Changes you made may not be saved.',
          panelWidth: 400,
          panelHeight: 200,
          options: [
            { label: 'Stay', action: 'close-tab-stay', payload: { tabId: tab.id } },
            { label: 'Leave', action: 'close-tab-leave', payload: { tabId: tab.id } },
          ],
        },
      });
      if (!shown) done(false);
    });
  }
  settleBeforeUnload(tabId, leave) {
    const done = this._pendingBeforeUnload?.get(tabId);
    if (!done) return false;
    done(Boolean(leave));
    return true;
  }

  handleOverlayAction(c, { action, payload = {}, state = null } = {}) {
    if (!c || c.closed) return false;
    const targetWc = () => {
      const cand = state?.invokingWebContents || c.tabs.getActive()?.view?.webContents || null;
      return (cand && !cand.isDestroyed?.()) ? cand : null;
    };
    const map = {
      dismiss: () => c.overlay?.dismiss?.(),
      'mirror-event': () => { c.shellWebContents?.send?.('overlay:mirror-event', payload); return true; },
      'open-link-tab': () => isHttpUrl(payload.url) && c.createTab(payload.url, true),
      'save-link': () => { const wc = targetWc(); if (wc && isHttpUrl(payload.url)) wc.downloadURL?.(payload.url); return true; },
      'save-image': () => { const wc = targetWc(); if (wc && isHttpUrl(payload.url)) wc.downloadURL?.(payload.url); return true; },
      'copy-image': () => { const wc = targetWc(); if (wc) wc.copyImageAt?.(Math.round(Number(payload.x) || 0), Math.round(Number(payload.y) || 0)); return true; },
      'copy-text': () => { try { require('electron').clipboard.writeText(String(payload.text || '')); } catch {} return true; },
      'replace-misspelling': () => { if (payload.word) targetWc()?.replaceMisspelling?.(String(payload.word)); return true; },
      'add-dictionary-word': () => { if (payload.word) (c.session || this.sessionManager?.getNormalSession?.())?.addWordToSpellCheckerDictionary?.(String(payload.word)); return true; },
      'search-selection': () => {
        const q = String(payload.text || '').trim();
        if (!q) return false;
        const engine = this.store?.getSettingsRaw?.()?.search?.defaultEngine || this.store?.getSettingsRaw?.()?.search?.engine;
        c.createTab(`${SEARCH_ENGINES[engine] || SEARCH_ENGINES.Google}${encodeURIComponent(q)}`, true);
        return true;
      },
      'view-source': () => { const u = c.tabs?.getActive()?.url || ''; if (isHttpUrl(u)) c.createTab(`view-source:${u}`, true); return true; },
      cut: () => { targetWc()?.cut?.(); return true; },
      copy: () => { targetWc()?.copy?.(); return true; },
      paste: () => { targetWc()?.paste?.(); return true; },
      'select-all': () => { targetWc()?.selectAll?.(); return true; },
      'auth-submit': () => this.settleHttpAuth(payload.id, { username: String(payload.username || ''), password: String(payload.password || '') }),
      'auth-cancel': () => this.settleHttpAuth(payload.id, null),
      'display-capture-source': () => { const ok = c.permissionManager?.respondDisplayCapture?.(payload.id, payload.sourceId, c.id); c.overlay?.dismiss?.('sheet'); return Boolean(ok); },
      'display-capture-cancel': () => { c.permissionManager?.cancelDisplayCapture?.(payload.id, c.id); c.overlay?.dismiss?.('sheet'); return true; },
      'device-select': () => { const ok = c.permissionManager?.respondDeviceChoice?.(payload.id, payload.deviceId, c.id); c.overlay?.dismiss?.('sheet'); return Boolean(ok); },
      'device-cancel': () => { c.permissionManager?.cancelDeviceChoice?.(payload.id, c.id); c.overlay?.dismiss?.('sheet'); return true; },
      'fsa-restricted-allow': () => { const ok = c.permissionManager?.respondFileSystemRestricted?.(payload.id, 'allow', c.id); c.overlay?.dismiss?.('sheet'); return Boolean(ok); },
      'fsa-restricted-retry': () => { const ok = c.permissionManager?.respondFileSystemRestricted?.(payload.id, 'tryAgain', c.id); c.overlay?.dismiss?.('sheet'); return Boolean(ok); },
      'fsa-restricted-deny': () => { c.permissionManager?.respondFileSystemRestricted?.(payload.id, 'deny', c.id); c.overlay?.dismiss?.('sheet'); return true; },
      'close-tab-leave': () => { const ok = this.settleBeforeUnload(payload.tabId, true); c.overlay?.dismiss?.('sheet'); return ok; },
      'close-tab-stay': () => { const ok = this.settleBeforeUnload(payload.tabId, false); c.overlay?.dismiss?.('sheet'); return ok; },
      back: () => c.tabs.goBack(), forward: () => c.tabs.goForward(), reload: () => c.tabs.reload(), print: () => c.tabs.print(),
      'print-pdf': () => c.shellWebContents?.send?.('files:shortcut', 'print-pdf'),
      devtools: () => { c.noteOwnedFocusHandoff?.(400); return c.tabs.openDevTools(); },
      'save-page': () => c.shellWebContents?.send?.('files:shortcut', 'save-page'),
      'cert-allow': () => { const ok = this.certificateManager?.allow?.(payload.id); c.overlay?.dismiss?.('sheet'); return Boolean(ok); },
      'cert-deny': () => { const ok = this.certificateManager?.deny?.(payload.id); c.overlay?.dismiss?.('sheet'); return Boolean(ok); },
      'normal-close-keep': () => { c.normalClosePending = false; c.overlay?.dismiss?.(); return true; },
      'normal-close-cancel': async () => { c.normalClosePending = false; c.overlay?.dismiss?.(); await c.downloads?.cancelAndWait?.({ privateMode: false }); return c.finalizeClose(); },
      'private-close-keep': () => { c.privateClosePending = false; c.overlay?.dismiss?.(); return true; },
      'private-close-cancel': async () => { c.privateClosePending = false; c.overlay?.dismiss?.(); await c.downloads?.cancelAndWait?.({ privateMode: true }); return c.finalizeClose(); },
    };
    return map[action] ? map[action]() : false;
  }

  emitModeState(mode) { for (const c of this.windows.values()) if (c.mode === mode && !c.closed) this.emitState(c); }
  _payloadFor(c, { force = false } = {}) {
    const full = c.getState();
    const sent = c._sentRevs;
    let dlSig = sent?.d || '';
    if (!sent || full.downloads !== sent.dlRef || (Array.isArray(full.downloads) && full.downloads.some((d) => d.state === 'progressing' || d.state === 'in_progress'))) {
      dlSig = Array.isArray(full.downloads) ? full.downloads.map((d) => `${d.id}:${d.state}:${d.receivedBytes || 0}:${d.totalBytes || 0}`).join('|') : '';
    }
    const extKey = `${full.ublockEnabled ? 1 : 0}:${full.ublockBlockedTotal || 0}:${full.extensions?.length || 0}`;
    const extSig = (sent && sent.extKey === extKey && full.extensions?.length === sent.extLen)
      ? sent.e
      : (Array.isArray(full.extensions) ? full.extensions.map((e) => `${e.id}:${e.enabled ? 1 : 0}:${e.desc || ''}`).join('|') : '');
    const ntpSig = (sent && full.ntpTiles === sent.ntpRef)
      ? sent.n
      : (Array.isArray(full.ntpTiles) ? full.ntpTiles.map((t) => `${t.url}:${t.title}`).join('|') : '');
    let tabSig = `${full.activeTabId || ''}|${full.visiblePage || ''}|${full.overlayVisible ? 1 : 0}|${full.maximized ? 1 : 0}${full.fullscreen ? 1 : 0}${full.htmlFullscreen ? 1 : 0}${full.active ? 1 : 0}${full.stealthCover ? 1 : 0}${full.stealthDark ? 1 : 0}:${full.stealthBg || ''}|${full.sidePanelOpen ? 1 : 0}|${full.sidePanelView || ''}|${full.splitView ? `${full.splitView.leftTabId}:${full.splitView.rightTabId}:${full.splitView.ratio}:${full.splitView.vertical ? 1 : 0}` : ''}|${full.find?.text || ''}:${full.find?.activeMatchOrdinal || 0}:${full.find?.matches || 0}|${full.ublockBlockedPage || 0}|${full.overlay?.open ? full.overlay.version : 0}|${full.recentlyClosed?.length || 0}|`;
    for (let i = 0; i < (full.tabs?.length || 0); i++) {
      const t = full.tabs[i];
      tabSig += `${t.id}\x1f${t.url}\x1f${t.title}\x1f${t.favicon}\x1f${t.pinned ? 1 : 0}${t.muted ? 1 : 0}${t.audible ? 1 : 0}${t.loading ? 1 : 0}${t.sleeping ? 1 : 0}${t.crashed ? 1 : 0}${t.unresponsive ? 1 : 0}${t.canGoBack ? 1 : 0}${t.canGoForward ? 1 : 0}\x1f${t.loadProgress}\x1f${t.zoom}\x1f${t.history?.length || 0}:${t.historyIndex || 0}\x1f${t.groupId || ''}\x1f${t.containerId || ''}\x1e`;
    }
    for (let i = 0; i < (full.groups?.length || 0); i++) {
      const g = full.groups[i];
      tabSig += `${g.id}:${g.title}:${g.color}:${g.collapsed ? 1 : 0}|`;
    }
    if (!sent) {
      c._sentRevs = {
        s: full.settingsRevision, h: full.historyRevision, b: full.bookmarkRevision,
        d: dlSig, dlRef: full.downloads, e: extSig, extKey, extLen: full.extensions?.length || 0,
        n: ntpSig, ntpRef: full.ntpTiles, t: tabSig,
      };
      return full;
    }
    if (!force && sent.t === tabSig && sent.s === full.settingsRevision && sent.h === full.historyRevision && sent.b === full.bookmarkRevision && sent.d === dlSig && sent.e === extSig && sent.n === ntpSig) {
      return null;
    }
    sent.t = tabSig;
    const delta = { ...full, _delta: true };
    delete delta.runtime;
    if (sent.s === full.settingsRevision) delete delta.settings; else sent.s = full.settingsRevision;
    if (sent.h === full.historyRevision) delete delta.history; else sent.h = full.historyRevision;
    if (sent.b === full.bookmarkRevision) { delete delta.bookmarks; delete delta.bookmarkFolders; } else sent.b = full.bookmarkRevision;
    if (sent.d === dlSig) delete delta.downloads; else { sent.d = dlSig; sent.dlRef = full.downloads; }
    if (sent.e === extSig) delete delta.extensions; else { sent.e = extSig; sent.extKey = extKey; sent.extLen = full.extensions?.length || 0; }
    if (sent.n === ntpSig) delete delta.ntpTiles; else { sent.n = ntpSig; sent.ntpRef = full.ntpTiles; }
    return delta;
  }
  emitState(c, { immediate = false, force = false } = {}) {
    if (!c || c.closed || !this.windows.has(c.id)) return;
    if (immediate) {
      this.pendingStateControllers.delete(c);
      const payload = this._payloadFor(c, { force });
      if (payload) c.shellWebContents?.send?.('app:state', payload);
      return;
    }
    this.pendingStateControllers.add(c);
    if (this.stateNotificationHandle !== null) return;
    this.stateNotificationHandle = setImmediate(() => {
      this.stateNotificationHandle = null;
      const list = [...this.pendingStateControllers]; this.pendingStateControllers.clear();
      for (const t of list) if (!t.closed && this.windows.has(t.id)) {
        const payload = this._payloadFor(t);
        if (payload) t.shellWebContents?.send?.('app:state', payload);
      }
    });
    this.stateNotificationHandle.unref?.();
  }

  stateForSender(s) { return this.resolveSender(s)?.getState() || null; }
  resolveSender(s) { for (const c of this.windows.values()) if (c.ownsSender(s)) return c; return null; }
  resolveWebContents(wc) { for (const c of this.windows.values()) if (c.ownsWebContents(wc)) return c; return null; }
  resolveWindow(id) { return this.windows.get(id) || null; }
  getActiveWindow() { for (const c of this.windows.values()) if (!c.closed && c.active) return c; return [...this.windows.values()].find((c) => !c.closed) || null; }

  removeWindow(c) {
    if (!this.windows.has(c.id)) return false;
    for (const [id, entry] of [...this.pendingAuth.entries()]) if (entry.owner === c) this.settleHttpAuth(id, null);
    c.permissionManager?.clearOwner?.(c.id); this.windows.delete(c.id);
    if (!c.privateMode && c.closeSnapshot?.tabs?.length) { this.recentlyClosedWindows.unshift({ id: c.id, windowId: c.id, ...c.closeSnapshot }); if (this.recentlyClosedWindows.length > 10) this.recentlyClosedWindows.length = 10; }
    if (c.privateMode) {
      c.privateClosePending = false;
      if (!this.privateWindows.length) this.certificateManager?.clearOverrides?.(true);
      this.sessionManager.releasePrivateSession().catch(() => {});
    }
    return true;
  }

  isOwnedFocusActive(owner) {
    if (!owner || owner.closed) return false;
    if (this.popupManager?.hasFocusedPopupOwnedBy?.(owner)) return true;
    for (const [win, ctx] of this.extensions?.popups || []) {
      if (ctx?.owner === owner && !win.isDestroyed?.() && win.isFocused?.()) return true;
    }
    try {
      const checkWc = (wc) => Boolean(wc && !wc.isDestroyed?.() && wc.isDevToolsOpened?.() && wc.isDevToolsFocused?.());
      if (checkWc(owner.shellWebContents)) return true;
      for (const tab of owner.tabs?.tabs?.values?.() || []) if (checkWc(tab.view?.webContents)) return true;
    } catch {}
    if (Date.now() < (owner._winInProcessDeactivateUntil || 0)) {
      const anotherManagedFocused = [...this.windows.values()].some(
        (w) => w !== owner && !w.closed && w.browserWindow && !w.browserWindow.isDestroyed?.() && w.browserWindow.isFocused?.(),
      );
      if (!anotherManagedFocused) return true;
    }
    return false;
  }

  promptHttpAuth(owner, { webContents = null, url = '', authInfo = {}, callback = null } = {}) {
    if (typeof callback !== 'function') return false;
    if (!owner || owner.closed || !owner.overlay?.show) { try { callback(); } catch {} return false; }
    const id = `auth-${this.idFactory()}`;
    const target = authInfo?.isProxy
      ? `Proxy ${authInfo.host || ''}${authInfo.port ? `:${authInfo.port}` : ''}`
      : (authInfo?.host || url || 'Website');
    const realm = authInfo?.realm ? ` (${authInfo.realm})` : '';
    const onDestroy = () => this.settleHttpAuth(id, null);
    const entry = { owner, callback, webContents, onDestroy };
    this.pendingAuth.set(id, entry);
    try { webContents?.once?.('destroyed', onDestroy); } catch {}
    const shown = owner.overlay.show({
      surfaceType: 'auth',
      invokingWebContents: webContents,
      payload: { id, title: authInfo?.isProxy ? 'Proxy authentication' : 'Sign in', message: `${target}${realm} requires a username and password.` },
    });
    if (!shown) { this.settleHttpAuth(id, null); return false; }
    return true;
  }

  settleHttpAuth(id, creds = null) {
    const entry = id ? this.pendingAuth.get(id) : null;
    if (!entry) return false;
    this.pendingAuth.delete(id);
    try { entry.webContents?.removeListener?.('destroyed', entry.onDestroy); } catch {}
    try {
      if (creds && typeof creds.username === 'string') entry.callback(creds.username, String(creds.password || ''));
      else entry.callback();
    } catch {}
    return true;
  }

  requestNormalWindowClose(c) { return this.requestWindowClose(c, false); }
  requestPrivateWindowClose(c) { return this.requestWindowClose(c, true); }
  requestWindowClose(c, isPriv) {
    if (!c || c.closed || Boolean(c.privateMode) !== Boolean(isPriv)) return false;
    if ((!isPriv && this.quitting) || (isPriv ? this.privateWindows : this.normalWindows).length > 1) return c.finalizeClose();
    const active = isPriv ? (c.downloads?.getActivePrivateRecords?.() || []) : (c.downloads?.getActiveRecords?.(false) || []);
    const flag = isPriv ? 'privateClosePending' : 'normalClosePending';
    if (!active.length) { c[flag] = false; return c.finalizeClose(); }
    if (c[flag]) return false;
    c[flag] = 'awaiting-choice';
    const p = isPriv ? 'private' : 'normal';
    c.overlay?.show?.({ surfaceType: 'sheet', payload: { label: isPriv ? 'Private Window' : 'Downloads', title: 'Downloads are still active', message: `Keep this window open, or cancel ${active.length} active downloads before closing.`, panelWidth: 420, panelHeight: 220, options: [{ label: 'Keep Window Open', action: `${p}-close-keep`, payload: { windowId: c.id } }, { label: `Close and Cancel ${active.length} Downloads`, action: `${p}-close-cancel`, payload: { windowId: c.id } }] } });
    return false;
  }

  createPrivateWindow() { return this.createWindow({ mode: 'private' }); }
  detachTabToNewWindow(sourceWin, tabId) {
    if (!sourceWin || sourceWin.closed || !tabId) return { ok: false };
    const tab = sourceWin.tabs?.getTab?.(tabId);
    if (!tab || tab.destroyed || (sourceWin.tabs?.tabs?.size || 0) <= 1) return { ok: false };
    const nextWin = this.createWindow({ mode: sourceWin.mode, ensureInitialTab: false, deferShow: false, skipStealthStart: true });
    if (!nextWin) return { ok: false };
    const snap = sourceWin.tabs?.extractTabForDetach?.(tabId);
    if (!snap) { try { nextWin.finalizeClose?.(); } catch {} return { ok: false }; }
    nextWin.tabs.createTab(snap.localUrl || snap.url, true, {
      title: snap.title, favicon: snap.favicon, pinned: snap.pinned, pinnedUrl: snap.pinnedUrl,
      muted: snap.muted, zoomFactor: snap.zoomFactor, containerId: snap.containerId,
      localPage: snap.localPage, localSection: snap.localSection, navigationHistory: snap.navigationHistory,
    });
    this.emitState(sourceWin, { immediate: true });
    this.emitState(nextWin, { immediate: true });
    return { ok: true, windowId: nextWin.id };
  }
  setPopupManager(m) { this.popupManager = m || null; return this.popupManager; }
  setCertificateManager(m) { this.certificateManager = m || null; return this.certificateManager; }

  handleWindowOpen(c, { tab = null, webContents = null, details = {} } = {}) {
    if (!c || c.closed) return { action: 'deny' };
    if (this.popupManager?.handleWindowOpen) {
      try { const r = this.popupManager.handleWindowOpen({ owner: c, tab, webContents, details, openTab: (u, a = true, o = {}) => ((isHttpUrl(u) || isFileUrl(u)) ? (c.createTab(u, a !== false, o), true) : false) }); if (r?.action === 'allow' || r?.action === 'deny') return r; } catch {}
    }
    if (isHttpUrl(details?.url) || isFileUrl(details?.url)) c.createTab(details.url, true);
    return { action: 'deny' };
  }
  handleStealthWindowOpen(c, details = {}, view = null) {
    if (!c || c.closed) return { action: 'deny' };
    if (this.popupManager?.handleWindowOpen) {
      try { const r = this.popupManager.handleWindowOpen({ owner: c, tab: null, webContents: view?.webContents || null, details, openTab: (u) => (isHttpUrl(u) ? (Promise.resolve(view?.webContents?.loadURL?.(u)).catch(() => {}), true) : false) }); if (r?.action === 'allow' || r?.action === 'deny') return r; } catch {}
    }
    if (isHttpUrl(details?.url) && view?.webContents && !view.webContents.isDestroyed?.()) { try { Promise.resolve(view.webContents.loadURL(details.url)).catch(() => {}); } catch {} }
    return { action: 'deny' };
  }

  shouldHideToTray(c) {
    if (!this.trayEnabled || !c || c.closed || this.quitting || c.privateMode) return false;
    if (this.normalWindows.filter((w) => !w.closed).length > 1) return false;
    if (this.stealthEnabled) return true;
    return Boolean(this.store?.getSettingsRaw?.()?.system?.continueInBackground);
  }
  hideWindowToTray(c, r = 'minimize') { if (!c || c.closed) return false; try { c.browserWindow.hide?.(); } catch {} try { this.onTrayHide?.(c, r); } catch {} return true; }
  enterStealthCoverAll(r = 'lock-screen') { let n = 0; for (const c of this.windows.values()) if (!c.closed && c.stealthEnabled && c.enterStealthCover?.(r)) n++; return n; }
  handleScreenUnlockAll(r = 'unlock-screen') { let n = 0; for (const c of this.windows.values()) if (!c.closed && c.stealthEnabled && c.handleScreenUnlock?.(r)) n++; return n; }
  syncTitleBarOverlays() { for (const c of this.windows.values()) if (!c.closed) { c.syncTitleBarOverlay?.(); if (c.stealthCover) this.emitState(c, { immediate: true }); } }
  revealWindow(t, fromTray = false) {
    if (!t || t.closed || t.screenLocked) return t;
    const mask = fromTray || Boolean(t.stealthEnabled && (t.hiddenToTray || t.browserWindow.isMinimized?.() || !t.browserWindow.isVisible?.()));
    t.hiddenToTray = false;
    if (mask && t.prepareForTrayReveal?.() === false) return t;
    if (t.browserWindow.isMinimized?.()) t.browserWindow.restore?.();
    t.browserWindow.show?.(); t.browserWindow.focus?.(); if (mask) t.revealAfterPaint?.({ waitForCover: true }); return t;
  }
  restoreFromTray() { const t = this.normalWindows.find((c) => !c.closed && c.hiddenToTray) || [...this.windows.values()].find((c) => !c.closed && c.hiddenToTray); return t ? this.revealWindow(t, true) : this.activate(); }
  activate() { const e = this.normalWindows.find((c) => !c.closed) || [...this.windows.values()].find((c) => !c.closed); return e ? this.revealWindow(e, false) : this.createWindow({ mode: 'normal' }); }
  beginQuit() {
    if (!this.sessionSavedForQuit) {
      if (this.normalWindows.some((c) => !c.closed)) this.saveSession({ force: true });
      const coe = this.store?.getSettingsRaw?.()?.privacy?.clearOnExit || {};
      if (coe.history) try { this.store.clearHistory?.('all-time'); } catch {}
      if (coe.downloads) try { this.store.clearDownloads?.(); } catch {}
      this.store.markCleanExit?.();
      this.sessionSavedForQuit = true;
    }
    this.quitting = true;
    this.store.flush();
  }
  flush() { this.beginQuit(); }
  closeAll() {
    try { this.popupManager?.closeAll?.(); } catch {}
    if (this.stateNotificationHandle) { clearImmediate(this.stateNotificationHandle); this.stateNotificationHandle = null; }
    this.pendingStateControllers.clear();
    for (const k of ['sessionSaveTimer', 'historyMaintenanceTimer', 'tabSleepTimer']) { if (this[k]) { clearTimeout(this[k]); clearInterval(this[k]); this[k] = null; } }
    for (const c of [...this.windows.values()]) c.close();
  }
}

module.exports = { AppController };
