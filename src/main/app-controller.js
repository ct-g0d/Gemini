'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { WindowController } = require('./window-controller.js');
const { OverlayController } = require('./overlay-controller.js');
const { isHttpUrl, isFileUrl } = require('./navigation.js');

const TAB_SLEEP_SWEEP_MS = 30_000;

class AppController {
  constructor(opts = {}) {
    if (!opts.store || !opts.sessionManager || typeof opts.createBrowserWindow !== 'function' || typeof opts.createRemoteView !== 'function') {
      throw new Error('AppController dependencies are incomplete');
    }
    this.app = opts.app;
    this.store = opts.store;
    this.sessionManager = opts.sessionManager;
    this.createBrowserWindow = opts.createBrowserWindow;
    this.createRemoteView = opts.createRemoteView;
    this.createOverlayView = opts.createOverlayView || null;
    this.overlayUrl = opts.overlayUrl || null;
    this.normalizeUrl = opts.normalizeUrl;
    this.downloadManagers = opts.downloadManagers || {};
    this.popupManager = opts.popupManager || null;
    this.certificateManager = null;
    this.screenModule = opts.screenModule || null;
    this.runtimeProvider = opts.runtimeProvider || null;
    this.idFactory = opts.idFactory || (() => crypto.randomUUID());
    this.windows = new Map();
    this.pendingStateControllers = new Set();
    this.stateNotificationHandle = null;
    this.recentlyClosedWindows = [];
    this.quitting = false;
    this.sessionSavedForQuit = false;
    this.sessionSaveTimer = null;
    this.stealthEnabled = Boolean(opts.stealthEnabled);
    this.stealthCoverUrl = opts.stealthCoverUrl;
    this.trayEnabled = Boolean(opts.trayEnabled);
    this.onTrayHide = typeof opts.onTrayHide === 'function' ? opts.onTrayHide : null;
    this.isDarkTheme = typeof opts.isDarkTheme === 'function' ? opts.isDarkTheme : () => false;

    this.historyMaintenanceTimer = setInterval(() => {
      if (this.store.pruneHistory?.()) this.emitModeState('normal');
    }, 3600_000);
    this.historyMaintenanceTimer.unref?.();

    this.tabSleepTimer = setInterval(() => this.sweepIdleTabs(), TAB_SLEEP_SWEEP_MS);
    this.tabSleepTimer.unref?.();
  }

  get normalWindows() { return [...this.windows.values()].filter((w) => w.mode === 'normal'); }
  get privateWindows() { return [...this.windows.values()].filter((w) => w.mode === 'private'); }

  handleTabStateSaved(controller, tab, snapshot) {
    if (!controller.privateMode) {
      if (tab === null && snapshot === null) this.saveSession({ force: true });
      else this.scheduleSessionSave();
    }
  }

  scheduleSessionSave(delayMs = 1500) {
    if (this.sessionSavedForQuit || typeof this.store?.setSessionRestore !== 'function' || this.sessionSaveTimer) return;
    this.sessionSaveTimer = setTimeout(() => { this.sessionSaveTimer = null; this.saveSession(); }, Math.max(0, delayMs));
    this.sessionSaveTimer.unref?.();
  }

  saveSession({ force = false } = {}) {
    if (this.sessionSaveTimer) { clearTimeout(this.sessionSaveTimer); this.sessionSaveTimer = null; }
    if (typeof this.store?.setSessionRestore !== 'function' || (this.sessionSavedForQuit && !force)) return null;
    const windows = [];
    for (const c of this.windows.values()) {
      if (c.mode !== 'normal' || c.privateMode || c.closed) continue;
      const snap = c.tabs?.getRestoreSnapshot?.();
      if (snap?.tabs?.length) windows.push(snap);
    }
    if (!windows.length && (this.quitting || force)) return null;
    return this.store.setSessionRestore({ windows });
  }

  sweepIdleTabs() {
    for (const c of this.windows.values()) {
      if (c.closed) continue;
      c.checkWatchdog?.();
      const activeDlTabs = new Set((c.downloads?.getActiveRecords?.(c.privateMode) || []).map((r) => r.sourceTabId).filter(Boolean));
      for (const tab of c.tabs?.tabs?.values?.() || []) {
        Promise.resolve(c.tabs.sleepTab(tab, activeDlTabs)).catch(() => {});
      }
    }
  }

  createWindow({ mode = 'normal', ensureInitialTab = true } = {}) {
    const privateMode = mode === 'private';
    const targetSession = privateMode ? this.sessionManager.acquirePrivateSession() : this.sessionManager.getNormalSession();
    const windowId = this.idFactory();
    const browserWindow = this.createBrowserWindow({ mode, privateMode });
    const sessionPartition = privateMode ? this.sessionManager.privatePartition : this.sessionManager.normalPartition;
    const settings = this.store.getSettingsRaw?.() || this.store.getSettings?.() || {};

    let controller = null;
    const overlayController = new OverlayController({
      ownerId: windowId,
      container: browserWindow.contentView,
      createView: this.createOverlayView ? (o) => this.createOverlayView({ ...o, browserWindow }) : null,
      overlayUrl: this.overlayUrl,
      getViewport: () => { const [w, h] = browserWindow.getContentSize?.() || [1280, 800]; return { width: w, height: h }; },
      onAction: (req) => this.handleOverlayAction(controller, req),
      onDismiss: (state) => {
        if (state?.surfaceType === 'permission') controller?.permissionManager?.respond?.(state.payload?.id, 'block', controller.id);
        if (state?.surfaceType === 'sheet') {
          const deny = (state.payload?.options || []).find((o) => o?.action === 'cert-deny');
          if (deny?.payload?.id) this.certificateManager?.deny?.(deny.payload.id);
        }
      },
      getLocale: () => (this.store.getSettingsRaw?.() || {})?.general?.language || 'system',
      onState: () => { if (controller) this.emitState(controller); },
    });

    controller = new WindowController({
      id: windowId,
      browserWindow,
      mode,
      sessionPartition,
      privateMode,
      viewFactory: (o = {}) => this.createRemoteView({ session: targetSession, sessionPartition, privateMode, stealthCover: Boolean(o?.stealthCover) }),
      normalizeUrl: this.normalizeUrl,
      newTabUrl: () => (privateMode ? '' : this.extensions?.newTabUrl() || ''),
      screenModule: this.screenModule,
      overlayController,
      onPopup: ({ url }) => { if (isHttpUrl(url)) controller.createTab(url, true); },
      onWindowOpen: (req) => this.handleWindowOpen(controller, req),
      isTabBusy: (tab, activeDlIds = null) => {
        const sid = tab?.view?.webContents?.id;
        if (sid === undefined) return false;
        if (activeDlIds instanceof Set) return activeDlIds.has(String(sid));
        return Boolean(controller?.downloads?.getActiveRecords?.(privateMode)?.some((r) => r.sourceTabId === String(sid)));
      },
      onContextMenu: (owner, tab, params, wc) => this.showContextMenu(owner, tab, params, wc),
      onShortcut: (owner, tab, cmd) => this.handleRemoteShortcut(owner, tab, cmd),
      onVisit: (tab, meta) => this.recordVisit(controller, tab, meta),
      onPrivateClose: (owner) => this.requestWindowClose(owner, true),
      onNormalClose: (owner) => this.requestWindowClose(owner, false),
      onState: (owner, opts) => this.emitState(owner, opts),
      onClosed: (owner) => this.removeWindow(owner),
      onTabStateSaved: (tab, snap) => this.handleTabStateSaved(controller, tab, snap),
      stateProvider: (owner) => this.stateFor(owner),
      deferLocalViews: true,
      stealthEnabled: this.stealthEnabled,
      startInStealthCover: this.stealthEnabled && !privateMode,
      stealthCoverUrl: this.stealthCoverUrl,
      onHideToTray: this.trayEnabled ? (owner, reason) => this.hideWindowToTray(owner, reason) : null,
      isQuitting: () => Boolean(this.quitting),
      onStealthWindowOpen: (owner, details, view) => this.handleStealthWindowOpen(owner, details, view),
      isDarkTheme: this.isDarkTheme,
    });

    controller.applySettings(settings);
    controller.overlay = overlayController;
    controller.downloads = this.downloadManagers[mode] || (privateMode ? this.sessionManager.privateDownloadManager : null);
    controller.session = targetSession;
    controller.permissionManager = privateMode ? this.sessionManager.privatePermissionManager : this.sessionManager.normalPermissionManager;
    this.windows.set(windowId, controller);

    browserWindow.on?.('maximize', () => browserWindow.webContents.send?.('window:maximized', true));
    browserWindow.on?.('unmaximize', () => browserWindow.webContents.send?.('window:maximized', false));
    browserWindow.webContents.once?.('did-finish-load', () => {
      if (ensureInitialTab && !controller.tabs.getActive()) controller.createTab('', true);
      this.emitState(controller, { immediate: true });
      // Defer background pre-warm (overlay + spare tab view + stealth cover) until after first paint
      const warmTimer = setTimeout(() => {
        if (controller.closed) return;
        controller.overlay?.warmUp?.();
        controller.tabs?.warmSpareView?.();
        if (this.stealthEnabled && !privateMode) controller.scheduleStealthPrewarm?.(200);
      }, 600);
      warmTimer.unref?.();
    });
    browserWindow.webContents.on?.('render-process-gone', () => {
      if (browserWindow.isDestroyed?.()) return;
      browserWindow.webContents.once?.('did-finish-load', () => this.emitState(controller, { immediate: true }));
      browserWindow.webContents.reload?.();
    });
    browserWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
    return controller;
  }

  // Compact state payload (caps history to top 40 recent entries for fast IPC; full history via queryHistory)
  stateFor(controller) {
    const bookmarksAll = this.store.listBookmarks?.() || [];
    const bookmarkFolders = bookmarksAll.filter((b) => b.type === 'folder').map((f) => ({
      id: f.id === 'root-bar' ? 'bar' : f.id === 'root-other' ? 'other' : f.id,
      rawId: f.id,
      title: f.title,
      parentId: f.parentId === 'root-bar' ? 'bar' : f.parentId === 'root-other' ? 'other' : f.parentId,
      builtIn: f.id === 'root-bar' || f.id === 'root-other',
    }));
    const bookmarks = bookmarksAll.filter((b) => b.type === 'bookmark');
    const history = controller.privateMode ? [] : (this.store.data?.history || []).slice(0, 40);
    const downloads = controller.downloads?.list?.(controller.privateMode) || (controller.privateMode ? [] : (this.store.data?.downloads || []).slice(0, 40));
    const extensions = this.extensions?.list?.() || [];
    return {
      settings: this.store.getSettingsRaw?.() || this.store.getSettings?.() || {},
      bookmarks,
      bookmarkFolders,
      favorites: bookmarks,
      bookmarkRevision: this.store.bookmarkRevision || 1,
      history,
      downloads,
      extensions,
      ntpTiles: this.store.data?.ntpTiles || [],
      ublockEnabled: this.store.data?.ublockEnabled !== false,
      ublockBlockedTotal: this.store.data?.ublockBlockedTotal || 0,
      developerMode: Boolean(this.store.data?.developerMode),
      recentlyClosedWindows: controller.privateMode ? [] : this.recentlyClosedWindows.slice(0, 5),
      runtime: this.runtimeProvider?.() || null,
    };
  }

  recordVisit(controller, tab, meta = {}) {
    if (!controller || controller.privateMode) return null;
    return this.store.recordVisit?.({ url: meta.url || tab?.url, title: meta.title || tab?.title, privateMode: false, ...meta });
  }

  showContextMenu(owner, tab, params = {}, wc = null) {
    if (!owner || owner.closed) return;
    const items = [];
    if (params.linkURL && isHttpUrl(params.linkURL)) {
      items.push(
        { label: 'Open link in new tab', action: 'open-link-tab', payload: { url: params.linkURL }, icon: 'tab' },
        { label: 'Copy link address', action: 'copy-text', payload: { text: params.linkURL }, icon: 'link' },
        { type: 'separator' },
      );
    }
    if (params.selectionText) {
      items.push({ label: 'Copy', action: 'copy-text', payload: { text: params.selectionText }, icon: 'copy' }, { type: 'separator' });
    }
    items.push(
      { label: 'Back', action: 'back', enabled: Boolean(tab?.canGoBack), icon: 'back' },
      { label: 'Forward', action: 'forward', enabled: Boolean(tab?.canGoForward), icon: 'forward' },
      { label: 'Reload', action: 'reload', icon: 'reload' },
      { type: 'separator' },
      { label: 'Save as…', action: 'save-page', icon: 'save' },
      { label: 'Print…', action: 'print', icon: 'print' },
      { type: 'separator' },
      { label: 'Inspect', action: 'devtools', icon: 'code' },
    );
    const vp = owner.viewport || { x: 0, y: 0 };
    const anchor = { x: Math.round((params.x || 0) + vp.x), y: Math.round((params.y || 0) + vp.y), width: 1, height: 1 };
    owner.overlay?.show?.({ surfaceType: 'menu', payload: { contextMenu: true, items, anchor, panelWidth: 220, panelHeight: items.length * 30 + 16 }, bounds: anchor, invokingWebContents: wc });
  }

  handleRemoteShortcut(owner, tab, command) {
    if (!owner || owner.closed) return false;
    const t = owner.tabs;
    const map = {
      'new-tab': () => owner.createTab('', true),
      'close-tab': () => tab && owner.closeTab(tab.id),
      'restore-tab': () => owner.restoreRecentlyClosed(),
      'new-window': () => this.createWindow({ mode: 'normal' }),
      'new-private-window': () => this.createWindow({ mode: 'private' }),
      'close-window': () => owner.close(),
      'focus-address': () => owner.focusAddress(),
      reload: () => t.reload(false),
      'hard-reload': () => t.reload(true),
      back: () => t.goBack(),
      forward: () => t.goForward(),
      print: () => t.print(),
      devtools: () => t.openDevTools(),
      fullscreen: () => owner.toggleFullscreen(),
      bookmark: () => owner.shellWebContents?.send?.('tabs:bookmark-shortcut'),
      'bookmark-bar': () => owner.shellWebContents?.send?.('tabs:bookmark-bar-shortcut'),
      history: () => owner.showPage('history'),
      downloads: () => owner.showPage('downloads'),
      bookmarks: () => owner.showPage('favorites'),
      settings: () => owner.showPage('settings'),
      'previous-tab': () => this.stepTab(owner, -1),
      'next-tab': () => this.stepTab(owner, 1),
      'toggle-sidebar': () => owner.shellWebContents?.send?.('shell:shortcut', 'toggle-sidebar'),
      'toggle-zen': () => owner.shellWebContents?.send?.('shell:shortcut', 'toggle-zen'),
      'zen-pin-top': () => owner.shellWebContents?.send?.('shell:shortcut', 'zen-pin-top'),
      'flip-sidebar': () => owner.shellWebContents?.send?.('shell:shortcut', 'flip-sidebar'),
      'tab-search': () => owner.shellWebContents?.send?.('shell:shortcut', 'tab-search'),
      'copy-url': () => owner.shellWebContents?.send?.('shell:shortcut', 'copy-url'),
    };
    if (map[command]) { map[command](); return true; }
    if (command?.startsWith('tab-')) {
      const idx = Number(command.slice(4));
      const ids = [...t.tabs.keys()];
      if (ids.length) t.activateTab(idx === 9 ? ids.at(-1) : ids[Math.min(idx - 1, ids.length - 1)]);
      return true;
    }
    return false;
  }

  stepTab(owner, delta) {
    const ids = [...owner.tabs.tabs.keys()];
    if (ids.length < 2) return;
    const i = ids.indexOf(owner.tabs.activeTabId);
    owner.activateTab(ids[(i + delta + ids.length) % ids.length]);
  }

  handleOverlayAction(controller, { action, payload = {} } = {}) {
    if (!controller || controller.closed) return false;
    const actions = {
      dismiss: () => controller.overlay?.dismiss?.(),
      'open-link-tab': () => isHttpUrl(payload.url) && controller.createTab(payload.url, true),
      'copy-text': () => { try { require('electron').clipboard.writeText(String(payload.text || '')); } catch {} return true; },
      back: () => controller.tabs.goBack(),
      forward: () => controller.tabs.goForward(),
      reload: () => controller.tabs.reload(),
      print: () => controller.tabs.print(),
      devtools: () => controller.tabs.openDevTools(),
      'save-page': () => controller.shellWebContents?.send?.('files:shortcut', 'save-page'),
      'cert-allow': () => this.certificateManager?.allow?.(payload.id),
      'cert-deny': () => this.certificateManager?.deny?.(payload.id),
      'normal-close-keep': () => { controller.normalClosePending = false; controller.overlay?.dismiss?.(); return true; },
      'normal-close-cancel': async () => { controller.normalClosePending = false; controller.overlay?.dismiss?.(); await controller.downloads?.cancelAndWait?.(false); return controller.finalizeClose(); },
      'private-close-keep': () => { controller.privateClosePending = false; controller.overlay?.dismiss?.(); return true; },
      'private-close-cancel': async () => { controller.privateClosePending = false; controller.overlay?.dismiss?.(); await controller.downloads?.cancelAndWait?.(true); return controller.finalizeClose(); },
    };
    if (actions[action]) return actions[action]();
    return false;
  }

  emitModeState(mode) {
    for (const c of this.windows.values()) if (c.mode === mode && !c.closed) this.emitState(c);
  }

  emitState(controller, { immediate = false } = {}) {
    if (!controller || controller.closed || !this.windows.has(controller.id)) return;
    if (immediate) {
      this.pendingStateControllers.delete(controller);
      controller.shellWebContents?.send?.('app:state', controller.getState());
      return;
    }
    this.pendingStateControllers.add(controller);
    if (this.stateNotificationHandle !== null) return;
    this.stateNotificationHandle = setImmediate(() => {
      this.stateNotificationHandle = null;
      const pending = [...this.pendingStateControllers];
      this.pendingStateControllers.clear();
      for (const target of pending) {
        if (!target.closed && this.windows.has(target.id)) target.shellWebContents?.send?.('app:state', target.getState());
      }
    });
    this.stateNotificationHandle.unref?.();
  }

  stateForSender(sender) { return this.resolveSender(sender)?.getState() || null; }
  resolveSender(sender) { for (const c of this.windows.values()) if (c.ownsSender(sender)) return c; return null; }
  resolveWebContents(wc) { for (const c of this.windows.values()) if (c.ownsWebContents(wc)) return c; return null; }
  resolveWindow(id) { return this.windows.get(id) || null; }
  getActiveWindow() { for (const c of this.windows.values()) if (!c.closed && c.active) return c; return [...this.windows.values()].find((c) => !c.closed) || null; }

  removeWindow(controller) {
    if (!this.windows.has(controller.id)) return false;
    controller.permissionManager?.clearOwner?.(controller.id);
    this.windows.delete(controller.id);
    if (!controller.privateMode && controller.closeSnapshot?.tabs?.length) {
      this.recentlyClosedWindows.unshift({ id: controller.id, windowId: controller.id, ...controller.closeSnapshot });
      if (this.recentlyClosedWindows.length > 10) this.recentlyClosedWindows.length = 10;
    }
    if (controller.privateMode) {
      controller.privateClosePending = false;
      this.sessionManager.releasePrivateSession().catch(() => {});
    }
    return true;
  }

  requestNormalWindowClose(controller) { return this.requestWindowClose(controller, false); }
  requestPrivateWindowClose(controller) { return this.requestWindowClose(controller, true); }

  requestWindowClose(controller, isPrivate) {
    if (!controller || controller.closed || Boolean(controller.privateMode) !== Boolean(isPrivate)) return false;
    const peers = isPrivate ? this.privateWindows : this.normalWindows;
    if ((!isPrivate && this.quitting) || peers.length > 1) return controller.finalizeClose();
    const active = isPrivate ? (controller.downloads?.getActivePrivateRecords?.() || []) : (controller.downloads?.getActiveRecords?.(false) || []);
    const flag = isPrivate ? 'privateClosePending' : 'normalClosePending';
    if (!active.length) { controller[flag] = false; return controller.finalizeClose(); }
    if (controller[flag]) return false;
    controller[flag] = 'awaiting-choice';
    const prefix = isPrivate ? 'private' : 'normal';
    controller.overlay?.show?.({
      surfaceType: 'sheet',
      payload: {
        label: isPrivate ? 'Private Window' : 'Downloads',
        title: 'Downloads are still active',
        message: `Keep this window open, or cancel ${active.length} active downloads before closing.`,
        panelWidth: 420, panelHeight: 220,
        options: [
          { label: 'Keep Window Open', action: `${prefix}-close-keep`, payload: { windowId: controller.id } },
          { label: `Close and Cancel ${active.length} Downloads`, action: `${prefix}-close-cancel`, payload: { windowId: controller.id } },
        ],
      },
    });
    return false;
  }

  createPrivateWindow() { return this.createWindow({ mode: 'private' }); }
  setPopupManager(m) { this.popupManager = m || null; return this.popupManager; }
  setCertificateManager(m) { this.certificateManager = m || null; return this.certificateManager; }

  handleWindowOpen(controller, { tab = null, webContents = null, details = {} } = {}) {
    if (!controller || controller.closed) return { action: 'deny' };
    if (this.popupManager?.handleWindowOpen) {
      try {
        const res = this.popupManager.handleWindowOpen({
          owner: controller, tab, webContents, details,
          openTab: (url, activate = true, opts = {}) => {
            if (!isHttpUrl(url) && !isFileUrl(url)) return false;
            controller.createTab(url, activate !== false, opts);
            return true;
          },
        });
        if (res?.action === 'allow' || res?.action === 'deny') return res;
      } catch {}
    }
    if (isHttpUrl(details?.url) || isFileUrl(details?.url)) controller.createTab(details.url, true);
    return { action: 'deny' };
  }

  handleStealthWindowOpen(controller, details = {}, view = null) {
    if (!controller || controller.closed) return { action: 'deny' };
    if (this.popupManager?.handleWindowOpen) {
      try {
        const res = this.popupManager.handleWindowOpen({
          owner: controller, tab: null, webContents: view?.webContents || null, details,
          openTab: (u) => { if (!isHttpUrl(u)) return false; try { Promise.resolve(view?.webContents?.loadURL?.(u)).catch(() => {}); } catch {} return true; },
        });
        if (res?.action === 'allow' || res?.action === 'deny') return res;
      } catch {}
    }
    if (isHttpUrl(details?.url) && view?.webContents && !view.webContents.isDestroyed?.()) {
      try { Promise.resolve(view.webContents.loadURL(details.url)).catch(() => {}); } catch {}
    }
    return { action: 'deny' };
  }

  hideWindowToTray(controller, reason = 'minimize') {
    if (!controller || controller.closed) return false;
    try { controller.browserWindow.hide?.(); } catch {}
    try { this.onTrayHide?.(controller, reason); } catch {}
    return true;
  }

  enterStealthCoverAll(reason = 'lock-screen') {
    let count = 0;
    for (const c of this.windows.values()) if (!c.closed && c.stealthEnabled && c.enterStealthCover?.(reason)) count += 1;
    return count;
  }

  syncTitleBarOverlays() { for (const c of this.windows.values()) if (!c.closed) c.syncTitleBarOverlay?.(); }

  revealWindow(target, fromTray = false) {
    const needsReveal = fromTray || Boolean(target.stealthEnabled && (target.hiddenToTray || target.browserWindow.isMinimized?.() || !target.browserWindow.isVisible?.()));
    target.hiddenToTray = false;
    if (needsReveal) target.prepareForTrayReveal?.();
    if (target.browserWindow.isMinimized?.()) target.browserWindow.restore?.();
    target.browserWindow.show?.();
    target.browserWindow.focus?.();
    if (needsReveal) target.revealAfterPaint?.();
    return target;
  }

  restoreFromTray() {
    const target = this.normalWindows.find((c) => !c.closed && c.hiddenToTray) || [...this.windows.values()].find((c) => !c.closed && c.hiddenToTray);
    return target ? this.revealWindow(target, true) : this.activate();
  }

  activate() {
    const existing = this.normalWindows.find((c) => !c.closed) || [...this.windows.values()].find((c) => !c.closed);
    return existing ? this.revealWindow(existing, false) : this.createWindow({ mode: 'normal' });
  }

  beginQuit() {
    if (!this.sessionSavedForQuit) {
      if (this.normalWindows.some((c) => !c.closed)) this.saveSession({ force: true });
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
    if (this.sessionSaveTimer) { clearTimeout(this.sessionSaveTimer); this.sessionSaveTimer = null; }
    if (this.historyMaintenanceTimer) { clearInterval(this.historyMaintenanceTimer); this.historyMaintenanceTimer = null; }
    if (this.tabSleepTimer) { clearInterval(this.tabSleepTimer); this.tabSleepTimer = null; }
    for (const c of [...this.windows.values()]) c.close();
  }
}

module.exports = { AppController };
