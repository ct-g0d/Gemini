const crypto = require('node:crypto');
const { WindowController } = require('./window-controller.js');
const { OverlayController } = require('./overlay-controller.js');
const { isHttpUrl, isFileUrl } = require('./navigation.js');
const { HISTORY_CLEAR_RANGES } = require('./store.js');
const { normalTabOverview } = require('./ipc.js');

const TAB_SLEEP_SWEEP_INTERVAL_MS = 30 * 1000;

function appMenuAccelerator(command) {
  const mac = process.platform === 'darwin';
  const modifier = mac ? '⌘' : 'Ctrl+';
  const labels = {
    newWindow: `${modifier}N`,
    newPrivateWindow: `${modifier}⇧N`,
    newTab: `${modifier}T`,
    restore: `${modifier}⇧T`,
    closeTab: `${modifier}W`,
    closeWindow: `${modifier}⇧W`,
    reload: `${modifier}R`,
    focusAddress: `${modifier}L`,
    bookmark: `${modifier}D`,
    bookmarkBar: `${modifier}⇧B`,
    history: `${modifier}H`,
    downloads: `${modifier}J`,
    find: `${modifier}F`,
    print: `${modifier}P`,
    zoomIn: `${modifier}+`,
    zoomOut: `${modifier}−`,
    zoomReset: `${modifier}0`,
    settings: `${modifier},`,
    previousTab: `${modifier}⇧Tab`,
    nextTab: `${modifier}Tab`,
    fullscreen: 'F11',
  };
  return labels[command] || '';
}

class AppController {
  constructor({
    app,
    store,
    sessionManager,
    createBrowserWindow,
    createRemoteView,
    createOverlayView = null,
    overlayUrl = null,
    normalizeUrl,
    downloadManagers = {},
    popupManager = null,
    screenModule = null,
    runtimeProvider = null,
    idFactory = () => crypto.randomUUID(),
    transferNow = () => Date.now(),
    transferTokenFactory = () => crypto.randomUUID(),
    stealthEnabled = false,
    stealthCoverUrl = undefined,
    trayEnabled = false,
    onTrayHide = null,
    isDarkTheme = () => false,
  } = {}) {
    if (!store || !sessionManager || typeof createBrowserWindow !== 'function' || typeof createRemoteView !== 'function') throw new Error('AppController dependencies are incomplete');
    this.app = app;
    this.store = store;
    this.sessionManager = sessionManager;
    this.createBrowserWindow = createBrowserWindow;
    this.createRemoteView = createRemoteView;
    this.createOverlayView = createOverlayView;
    this.overlayUrl = overlayUrl;
    this.normalizeUrl = normalizeUrl;
    this.downloadManagers = downloadManagers;
    this.popupManager = popupManager;
    this.certificateManager = null;
    this.screenModule = screenModule;
    this.runtimeProvider = runtimeProvider;
    this.idFactory = idFactory;
    this.transferNow = transferNow;
    this.transferTokenFactory = transferTokenFactory;
    this.transferTokens = new Map();
    this.windows = new Map();
    this.pendingStateControllers = new Set();
    this.stateNotificationHandle = null;
    this.stateNotificationCancel = null;
    this.recentlyClosedWindows = [];
    this.recentlyClosedWindowLimit = 10;
    this.quitting = false;
    this.sessionSavedForQuit = false;
    this.sessionSaveTimer = null;
    this.stealthEnabled = Boolean(stealthEnabled);
    this.stealthCoverUrl = stealthCoverUrl;
    this.trayEnabled = Boolean(trayEnabled);
    this.onTrayHide = typeof onTrayHide === 'function' ? onTrayHide : null;
    this.isDarkTheme = typeof isDarkTheme === 'function' ? isDarkTheme : () => false;
    this.historyMaintenanceTimer = setInterval(() => {
      if (this.store.pruneHistory?.()) this.emitModeState('normal');
    }, 60 * 60 * 1000);
    this.historyMaintenanceTimer.unref?.();
    this.tabSleepTimer = setInterval(() => this.sweepIdleTabs(), TAB_SLEEP_SWEEP_INTERVAL_MS);
    this.tabSleepTimer.unref?.();
  }

  handleTabStateSaved(controller, tab, snapshot) {
    if (!controller.privateMode) {
      if (tab === null && snapshot === null) this.saveSession({ force: true });
      else this.scheduleSessionSave();
    }
  }

  scheduleSessionSave(delayMs = 1500) {
    if (this.sessionSavedForQuit || typeof this.store?.setSessionRestore !== 'function') return;
    if (this.sessionSaveTimer) return;
    this.sessionSaveTimer = setTimeout(() => {
      this.sessionSaveTimer = null;
      this.saveSession();
    }, Math.max(0, delayMs));
    this.sessionSaveTimer.unref?.();
  }

  saveSession({ force = false } = {}) {
    if (this.sessionSaveTimer) {
      clearTimeout(this.sessionSaveTimer);
      this.sessionSaveTimer = null;
    }
    if (typeof this.store?.setSessionRestore !== 'function') return null;
    if (this.sessionSavedForQuit && !force) return null;
    const windows = [];
    for (const controller of this.windows.values()) {
      if (controller.mode !== 'normal' || controller.privateMode || controller.closed) continue;
      const snapshot = controller.tabs?.getRestoreSnapshot?.();
      if (snapshot?.tabs?.length) windows.push(snapshot);
    }
    if (!windows.length && (this.quitting || force)) return null;
    return this.store.setSessionRestore({ windows });
  }

  sweepIdleTabs() {
    for (const controller of this.windows.values()) {
      if (controller.closed) continue;
      controller.checkWatchdog?.();
      const activeSourceTabIds = new Set(
        (controller.downloads?.getActiveRecords?.(controller.privateMode) || [])
          .map((record) => record.sourceTabId)
          .filter((sourceTabId) => typeof sourceTabId === 'string')
      );
      for (const tab of controller.tabs?.tabs?.values?.() || []) {
        const result = controller.tabs.sleepTab(tab, activeSourceTabIds);
        if (result && typeof result.then === 'function') result.catch?.(() => {});
      }
    }
  }

  get normalWindows() {
    const result = [];
    for (const controller of this.windows.values()) if (controller.mode === 'normal') result.push(controller);
    return result;
  }

  get privateWindows() {
    const result = [];
    for (const controller of this.windows.values()) if (controller.mode === 'private') result.push(controller);
    return result;
  }

  createWindow({ mode = 'normal', ensureInitialTab = true } = {}) {
    const privateMode = mode === 'private';
    const targetSession = privateMode ? this.sessionManager.acquirePrivateSession() : this.sessionManager.getNormalSession();
    const windowId = this.idFactory();
    const browserWindow = this.createBrowserWindow({ mode, privateMode });
    const sessionPartition = privateMode ? this.sessionManager.privatePartition : this.sessionManager.normalPartition;
    const settings = this.store.getSettingsRaw?.() || this.store.getSettings?.() || {};
    const overlayController = new OverlayController({
      ownerId: windowId,
      container: browserWindow.contentView,
      createView: this.createOverlayView ? (options) => this.createOverlayView({ ...options, browserWindow }) : null,
      overlayUrl: this.overlayUrl,
      getViewport: () => {
        const [width, height] = browserWindow.getContentSize?.() || [1200, 800];
        return { width, height };
      },
      onAction: (request) => this.handleOverlayAction(controller, request),
      onDismiss: (state) => {
        if (state?.surfaceType === 'drag-preview') this.cancelTransfersForWindow(controller?.id);
        if (state?.surfaceType === 'permission') {
          controller?.permissionManager?.respond?.(state.payload?.id, 'block', controller.id);
        }
        if (state?.surfaceType === 'sheet') {
          const denyOption = Array.isArray(state.payload?.options)
            ? state.payload.options.find((option) => option?.action === 'cert-deny')
            : null;
          if (denyOption?.payload?.id) this.certificateManager?.deny?.(denyOption.payload.id);
        }
      },
      onVisibilityChange: () => {},
      getSurfaceState: () => controller?.getSurfaceState?.() || null,
      getLocale: () => (this.store.getSettingsRaw?.() || this.store.getSettings?.())?.general?.language || 'system',
      onState: () => {
        if (controller) this.emitState(controller);
      },
    });
    let controller = new WindowController({
      id: windowId,
      browserWindow,
      mode,
      sessionPartition,
      privateMode,
      viewFactory: (options = {}) => this.createRemoteView({ session: targetSession, sessionPartition, privateMode, stealthCover: Boolean(options?.stealthCover) }),
      normalizeUrl: this.normalizeUrl,
      newTabUrl: () => privateMode ? '' : this.extensions?.newTabUrl() || '',
      screenModule: this.screenModule,
      overlayController,
      onPopup: ({ url }) => {
        if (isHttpUrl(url)) controller.createTab(url, true);
      },
      onWindowOpen: (request) => this.handleWindowOpen(controller, request),
      isTabBusy: (tab, activeSourceTabIds = null) => {
        const sourceTabId = tab?.view?.webContents?.id;
        if (sourceTabId === undefined) return false;
        if (activeSourceTabIds instanceof Set) return activeSourceTabIds.has(String(sourceTabId));
        return Boolean(controller?.downloads?.getActiveRecords?.(privateMode)?.some((record) => record.sourceTabId === String(sourceTabId)));
      },
      onContextMenu: (owner, tab, params, webContents) => this.showContextMenu(owner, tab, params, webContents),
      onShortcut: (owner, tab, command) => this.handleRemoteShortcut(owner, tab, command),
      onVisit: (tab, metadata) => this.recordVisit(controller, tab, metadata),
      onPrivateClose: (owner) => this.requestPrivateWindowClose(owner),
      onNormalClose: (owner) => this.requestNormalWindowClose(owner),
      onState: (owner, options) => this.emitState(owner, options),
      onClosed: (owner) => this.removeWindow(owner, owner.closeSnapshot),
      onTabStateSaved: (tab, snapshot) => this.handleTabStateSaved(controller, tab, snapshot),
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
    browserWindow.on?.('enter-full-screen', () => this.emitState(controller));
    browserWindow.on?.('leave-full-screen', () => this.emitState(controller));
    browserWindow.webContents.once?.('did-finish-load', () => {
      // Defer background overlay renderer prewarm until after initial paint and page load settle.
      // overlay.show() still loads on demand immediately if triggered earlier.
      const overlayWarmTimer = setTimeout(() => {
        if (!controller.closed) controller.overlay?.warmUp?.();
      }, 2500);
      overlayWarmTimer.unref?.();
      if (ensureInitialTab && !controller.tabs.getActive()) controller.createTab('', true);
      if (this.stealthEnabled && !privateMode) controller.scheduleStealthPrewarm?.();
      this.emitState(controller);
    });
    // A dead shell renderer leaves the window frozen; reload it and resend state.
    browserWindow.webContents.on?.('render-process-gone', () => {
      if (browserWindow.isDestroyed?.()) return;
      browserWindow.webContents.once?.('did-finish-load', () => this.emitState(controller));
      browserWindow.webContents.reload?.();
    });
    browserWindow.loadFile(require('node:path').join(__dirname, '../renderer/index.html'));
    return controller;
  }

  transferTokenRecord(token) {
    if (typeof token !== 'string') return null;
    const record = this.transferTokens.get(token);
    if (!record) return null;
    if (this.transferNow() >= record.expiresAt) {
      this.transferTokens.delete(token);
      record.source?.overlay?.dismiss?.();
      return null;
    }
    return record;
  }

  cancelTransfersForWindow(windowId) {
    if (typeof windowId !== 'string') return false;
    let cancelled = false;
    for (const [token, record] of this.transferTokens) {
      if (record.source?.id !== windowId) continue;
      this.transferTokens.delete(token);
      cancelled = true;
    }
    return cancelled;
  }

  transferModesMatch(source, target) {
    return Boolean(source && target && !source.closed && !target.closed
      && source.mode === target.mode && source.privateMode === target.privateMode);
  }

  validateTransferRect(target, rect) {
    if (!rect) return true;
    if (typeof target?.setTabStripRect === 'function') return target.setTabStripRect(rect);
    const x = Number(rect.x);
    const y = Number(rect.y);
    const width = Number(rect.width);
    const height = Number(rect.height);
    const size = target?.browserWindow?.getContentSize?.() || [1200, 800];
    return Number.isSafeInteger(x) && Number.isSafeInteger(y)
      && Number.isSafeInteger(width) && Number.isSafeInteger(height)
      && width >= 1 && height >= 1 && x >= 0 && y >= 0
      && x + width <= Number(size[0] || 1200)
      && y + height <= Number(size[1] || 800);
  }

  beginTabTransfer({ sourceWindowId, tabIds = [] } = {}) {
    // Expired drags are only noticed on access: sweep them on every entry so
    // abandoned transfers can't accumulate.
    for (const [knownToken, known] of this.transferTokens) {
      if (this.transferNow() >= known.expiresAt) this.transferTokens.delete(knownToken);
    }
    const source = this.resolveWindow(sourceWindowId);
    if (!source || source.closed || !source.tabs) return false;
    const ids = [...new Set(Array.isArray(tabIds) && tabIds.length
      ? tabIds
      : (source.tabs.getSelectedTabs?.() || []).map((tab) => tab.id))];
    if (!ids.length || ids.some((id) => !source.tabs.has?.(id))) return false;
    const sourceSnapshot = source.tabs.snapshotTransferState?.();
    if (!sourceSnapshot) return false;
    const token = this.transferTokenFactory();
    const views = new Map();
    const webContentsIds = new Map();
    for (const id of ids) {
      const view = source.tabs.getTab(id)?.view;
      views.set(id, view);
      webContentsIds.set(id, view?.webContents?.id);
    }
    const record = {
      token,
      source,
      sourceWindowId: source.id,
      mode: source.mode,
      privateMode: source.privateMode,
      tabIds: ids,
      sourceSnapshot,
      views,
      webContentsIds,
      createdAt: this.transferNow(),
      expiresAt: this.transferNow() + 30_000,
      candidate: null,
    };
    this.transferTokens.set(token, record);
    return token;
  }

  updateTabTransfer(token, { targetWindowId = null, insertionIndex = 0, rect = null } = {}) {
    const record = this.transferTokenRecord(token);
    if (!record) return { accepted: false, reason: 'expired-or-unknown-token' };
    const target = targetWindowId ? this.resolveWindow(targetWindowId) : null;
    if (targetWindowId && !this.transferModesMatch(record.source, target)) {
      return { accepted: false, reason: 'incompatible-window' };
    }
    if (target && !this.validateTransferRect(target, rect)) return { accepted: false, reason: 'invalid-tab-strip-rect' };
    if (!Number.isSafeInteger(insertionIndex) || insertionIndex < 0) return { accepted: false, reason: 'invalid-insertion-index' };
    record.candidate = {
      targetWindowId: target?.id || null,
      insertionIndex,
      rect: rect ? { ...rect } : null,
    };
    return { accepted: true, targetWindowId: target?.id || null, insertionIndex };
  }

  cancelTabTransfer(token) {
    const record = this.transferTokenRecord(token);
    if (!record) return false;
    this.transferTokens.delete(token);
    record.source?.overlay?.dismiss?.();
    return true;
  }

  transferWindowBounds(source, target, releasePoint) {
    const sourceBounds = source.getTransferBounds?.() || source.browserWindow?.getNormalBounds?.() || source.browserWindow?.getBounds?.() || { x: 80, y: 80, width: 1380, height: 900 };
    const point = releasePoint && Number.isFinite(releasePoint.x) && Number.isFinite(releasePoint.y)
      ? { x: Math.round(releasePoint.x), y: Math.round(releasePoint.y) }
      : this.screenModule?.getCursorScreenPoint?.() || { x: sourceBounds.x, y: sourceBounds.y };
    const display = this.screenModule?.getDisplayNearestPoint?.(point)
      || this.screenModule?.getDisplayMatching?.(sourceBounds);
    const workArea = display?.workArea;
    if (!workArea) return sourceBounds;
    const width = Math.min(sourceBounds.width, Math.max(1, workArea.width));
    const height = Math.min(sourceBounds.height, Math.max(1, workArea.height));
    return {
      x: Math.min(workArea.x + workArea.width - width, Math.max(workArea.x, point.x - Math.round(width / 2))),
      y: Math.min(workArea.y + workArea.height - height, Math.max(workArea.y, point.y - 32)),
      width,
      height,
    };
  }

  commitTabTransfer(token, { targetWindowId = undefined, insertionIndex = undefined, releasePoint = null } = {}) {
    const record = this.transferTokenRecord(token);
    if (!record) return false;
    this.transferTokens.delete(token);
    const source = record.source;
    let target = this.resolveWindow(targetWindowId === undefined ? record.candidate?.targetWindowId : targetWindowId);
    let createdTarget = false;
    let extracted = null;
    let targetSnapshot = null;
    try {
      if (targetWindowId && !target) return false;
      if (target && !this.transferModesMatch(source, target)) return false;
      if (!target) {
        target = this.createWindow({ mode: source.mode, ensureInitialTab: false });
        if (!target || target.closed) return false;
        createdTarget = true;
        target.browserWindow?.setBounds?.(this.transferWindowBounds(source, target, releasePoint));
      }
      if (!source.tabs.canAcceptTransferredTabs || !target.tabs.canAcceptTransferredTabs) return false;
      const sourceTabs = [];
      for (const id of record.tabIds) {
        const tab = source.tabs.getTab(id);
        if (tab?.view !== record.views.get(id)) return false;
        sourceTabs.push(tab);
      }
      if (!target.tabs.canAcceptTransferredTabs(sourceTabs)) return false;
      targetSnapshot = target.tabs.snapshotTransferState?.();
      extracted = source.tabs.extractTabsForTransfer(record.tabIds);
      if (!extracted) return false;
      const index = insertionIndex === undefined ? record.candidate?.insertionIndex ?? target.tabs.tabs.size : insertionIndex;
      if (!Number.isSafeInteger(index) || index < 0) throw new Error('TRANSFER_INDEX_INVALID');
      target.tabs.insertTransferredTabs({ tabs: extracted.tabs, groups: extracted.groups, insertionIndex: index, activeTabId: extracted.activeTabId });
      for (const id of record.tabIds) {
        const transferred = target.tabs.getTab(id);
        if (!transferred || transferred.view !== record.views.get(id) || transferred.view?.webContents?.id !== record.webContentsIds.get(id)) throw new Error('TRANSFER_VIEW_CHANGED');
      }
      source.overlay?.dismiss?.();
      target.overlay?.dismiss?.();
      source.emitState?.();
      target.emitState?.();
      target.focusRemote?.(target.tabs.getActive?.());
      if (source.tabs.tabs.size === 0) source.finalizeClose?.();
      if (!source.privateMode) this.store.setSessionRestore?.();
      return true;
    } catch {
      if (target && extracted) {
        try { target.tabs.removeTransferredTabs(record.tabIds); } catch { /* rollback continues through the source snapshot */ }
      }
      if (target && targetSnapshot) {
        try { target.tabs.restoreTransferState(targetSnapshot); } catch { /* source rollback is still attempted */ }
      }
      if (extracted?.sourceSnapshot) source.tabs.restoreTransferState?.(extracted.sourceSnapshot);
      else source.tabs.restoreTransferState?.(record.sourceSnapshot);
      if (createdTarget) target.finalizeClose?.();
      source.overlay?.dismiss?.();
      target?.overlay?.dismiss?.();
      source.emitState?.();
      target?.emitState?.();
      return false;
    }
  }

  moveTabsToWindow(source, tabIds, targetWindowId = undefined) {
    const token = this.beginTabTransfer({ sourceWindowId: source.id, tabIds });
    if (!token) return false;
    return this.commitTabTransfer(token, targetWindowId === undefined ? {} : { targetWindowId });
  }

  handleOverlayAction(controller, { action, payload = {} } = {}) {
    if (!controller || controller.closed) return false;
    if (action === 'dismiss') return controller.overlay?.dismiss?.() || false;
    if (action === 'permission-response') {
      if (!payload || typeof payload.id !== 'string' || !['allow-once', 'allow-always', 'block'].includes(payload.decision)) return false;
      return controller.permissionManager?.respond?.(payload.id, payload.decision, controller.id) || false;
    }
    if (action === 'new-window') return Boolean(this.createWindow({ mode: 'normal' }));
    if (action === 'new-private-window') return Boolean(this.createPrivateWindow());
    if (action === 'new-tab') return Boolean(controller.createTab('', true));
    if (action === 'close-active-tab') return Boolean(controller.closeTab?.(controller.tabs?.activeTabId || controller.tabs?.getActive?.()?.id));
    if (action === 'task-manager') {
      let metrics = [];
      try {
        metrics = this.app?.getAppMetrics?.() || [];
      } catch {
        metrics = [];
      }
      const items = (Array.isArray(metrics) ? metrics : []).slice(0, 50).map((entry) => {
        const cpu = Math.round(Number(entry?.cpu?.percentCPUUsage) * 10) / 10 || 0;
        const memoryMb = Math.round(Number(entry?.memory?.workingSetSize) / 1024) || 0;
        const label = `${entry?.name || entry?.type || '进程'} · pid ${entry?.pid ?? '?'} · CPU ${cpu}% · 内存 ${memoryMb} MB`;
        return { label, ariaLabel: label, title: label, action: 'dismiss', payload: {}, icon: 'grid' };
      });
      return controller.overlay?.show?.({
        surfaceType: 'listbox',
        payload: {
          label: 'Task manager',
          items,
          searchable: false,
          totalCount: items.length,
          panelWidth: 480,
          panelHeight: Math.min(620, 92 + Math.min(items.length, 8) * 64),
        },
        invokingWebContents: controller.shellWebContents,
      }) || false;
    }
    if (action === 'tab-overview') {
      const items = normalTabOverview(this, controller);
      return controller.overlay?.show?.({
        surfaceType: 'listbox',
        payload: {
          label: 'Tab overview',
          items,
          searchable: true,
          totalCount: items.length,
          panelWidth: 440,
          panelHeight: Math.min(620, 92 + Math.min(items.length, 8) * 64),
        },
        invokingWebContents: controller.shellWebContents,
      }) || false;
    }
    if (action === 'move-tab-new-window' || action === 'move-tab-to-window') {
      if (!Array.isArray(payload.tabIds) || !payload.tabIds.length || payload.tabIds.length > 200 || payload.tabIds.some((id) => typeof id !== 'string')) return false;
      if (action === 'move-tab-to-window' && typeof payload.targetWindowId !== 'string') return false;
      return this.moveTabsToWindow(controller, payload.tabIds, action === 'move-tab-to-window' ? payload.targetWindowId : undefined);
    }
    if (action === 'private-close-keep') {
      if (!this.isPrivateCloseActionFor(controller, payload)) return false;
      controller.privateClosePending = false;
      return true;
    }
    if (action === 'private-close-cancel') {
      if (!this.isPrivateCloseActionFor(controller, payload)) return false;
      controller.privateClosePending = 'cancelling';
      const cancellation = controller.downloads?.cancelPrivateAndWait?.();
      Promise.resolve(cancellation).then(() => {
        if (!controller.closed) controller.finalizeClose();
      }).catch(() => {
        if (!controller.closed) controller.finalizeClose();
      });
      return true;
    }
    if (action === 'normal-close-keep') {
      if (!this.isNormalCloseActionFor(controller, payload)) return false;
      controller.normalClosePending = false;
      return true;
    }
    if (action === 'normal-close-cancel') {
      if (!this.isNormalCloseActionFor(controller, payload)) return false;
      controller.normalClosePending = 'cancelling';
      const cancellation = controller.downloads?.cancelAndWait?.({ privateMode: false });
      Promise.resolve(cancellation).then(() => {
        this.store.flush?.();
        this.quitting = true;
        if (!controller.closed) controller.finalizeClose();
        this.app?.quit?.();
      }).catch(() => {
        this.store.flush?.();
        this.quitting = true;
        if (!controller.closed) controller.finalizeClose();
        this.app?.quit?.();
      });
      return true;
    }
    if (action === 'cert-allow' || action === 'cert-deny') {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.id !== 'string') return false;
      const decided = this.certificateManager?.decide?.(payload.id, action === 'cert-allow') || false;
      if (decided) controller.overlay?.dismiss?.();
      return decided;
    }
    if (action === 'settings') return controller.showPage('settings');
    if (action === 'home') return controller.showPage('home');
    if (action === 'close-window') {
      controller.close?.();
      return true;
    }
    if (action === 'back') return persistAfterTabChange(this, controller, controller.tabs?.goBack?.() || false);
    if (action === 'forward') return persistAfterTabChange(this, controller, controller.tabs?.goForward?.() || false);
    if (action === 'reload') return persistAfterTabChange(this, controller, controller.tabs?.reload?.() || false);
    if (action === 'zoom-in' || action === 'zoom-out' || action === 'zoom-reset') {
      return controller.tabs?.zoomActive?.({ 'zoom-in': 'in', 'zoom-out': 'out', 'zoom-reset': 'reset' }[action]) || false;
    }
    if (action === 'print') {
      const webContents = controller.tabs?.getActive?.()?.view?.webContents;
      if (typeof webContents?.print !== 'function') return false;
      webContents.print();
      return true;
    }
    if (action === 'focus-address') return controller.focusAddress?.() || false;
    if (action === 'bookmark-active') {
      controller.shellWebContents?.send?.('tabs:bookmark-shortcut');
      return true;
    }
    if (action === 'toggle-bookmark-bar') {
      controller.shellWebContents?.send?.('tabs:bookmark-bar-shortcut');
      return true;
    }
    if (action === 'restore-recently-closed') return controller.restoreRecentlyClosed?.() || false;
    if (action === 'history-reopen-tab') return controller.restoreClosedTab?.(payload.id) || false;
    if (action === 'history-reopen-window') return this.restoreRecentlyClosedWindow(payload.id);
    if (action === 'activate-tab') {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)
        || Object.keys(payload).some((key) => !['id', 'windowId'].includes(key))
        || typeof payload.id !== 'string' || payload.id.length > 256
        || (payload.windowId !== undefined && (typeof payload.windowId !== 'string' || payload.windowId !== controller.id))) return false;
      return controller.activateTab(payload.id);
    }
    if (action === 'mute-tab') {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)
        || Object.keys(payload).some((key) => !['id', 'value', 'windowId'].includes(key))
        || typeof payload.id !== 'string' || payload.id.length > 256 || typeof payload.value !== 'boolean'
        || (payload.windowId !== undefined && (typeof payload.windowId !== 'string' || payload.windowId !== controller.id))) return false;
      return controller.tabs?.setMuted?.(payload.id, payload.value) || false;
    }
    if (action === 'history-open') {
      if (controller.privateMode || !payload || typeof payload !== 'object' || Array.isArray(payload)
        || Object.keys(payload).some((key) => !['id', 'newTab'].includes(key))
        || typeof payload.id !== 'string' || payload.id.length > 256 || typeof payload.newTab !== 'boolean') return false;
      const entry = this.store.data.history.find((item) => item?.id === payload.id);
      if (!entry || !isHttpUrl(entry.url)) return false;
      return payload.newTab ? controller.createTab(entry.url, true) : controller.navigate(entry.url);
    }
    if (action === 'history-remove') {
      if (controller.privateMode || !payload || typeof payload !== 'object' || Array.isArray(payload)
        || Object.keys(payload).some((key) => key !== 'id') || typeof payload.id !== 'string' || payload.id.length > 256) return false;
      const result = this.store.removeHistoryById(payload.id);
      if (result) this.emitModeState('normal');
      return result;
    }
    if (action === 'history-clear-range') {
      if (controller.privateMode || !payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
      if (Object.keys(payload).some((key) => key !== 'range') || !HISTORY_CLEAR_RANGES.includes(payload.range)) return false;
      const result = this.store.clearHistory?.(payload.range) || false;
      if (result) this.emitModeState('normal');
      return result;
    }
    if (action === 'download-action') {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).some((key) => !['id', 'action'].includes(key)) || typeof payload.id !== 'string' || !['pause', 'resume', 'cancel'].includes(payload.action)) return false;
      return controller.downloads?.action?.({ id: payload.id, action: payload.action, mode: controller.mode }) || false;
    }
    if (action === 'download-retry') {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).some((key) => key !== 'id') || typeof payload.id !== 'string') return false;
      return controller.downloads?.retry?.({ id: payload.id, mode: controller.mode }) || false;
    }
    if (action === 'download-open' || action === 'download-show' || action === 'download-remove') {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).some((key) => key !== 'id') || typeof payload.id !== 'string') return false;
      const method = { 'download-open': 'open', 'download-show': 'show', 'download-remove': 'removeRecord' }[action];
      return controller.downloads?.[method]?.({ id: payload.id, mode: controller.mode }) || false;
    }
    if (action === 'download-clear-completed') {
      if (payload && (typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).length)) return false;
      return controller.downloads?.clearCompleted?.(controller.mode) || false;
    }
    if (action === 'find-shortcut') {
      controller.shellWebContents?.send?.('tabs:find-shortcut');
      return true;
    }
    if (action === 'help') return controller.showPage('settings');
    if (action === 'quit') {
      this.beginQuit();
      this.app?.quit?.();
      return true;
    }
    if (action === 'fullscreen') return controller.toggleFullscreen();
    if (action === 'left-half' || action === 'right-half') return controller.tile(action === 'left-half' ? 'left' : 'right');
    if (action === 'activate-page') return controller.showPage(payload.page);
    return false;
  }

  showContextMenu(controller, tab, params = {}, webContents = tab?.view?.webContents) {
    if (!controller || controller.closed || !tab || controller.tabs.getTab(tab.id) !== tab) return false;
    try {
      const { buildContextMenuModel } = require('./ipc.js');
      const model = buildContextMenuModel(params, {
        privateMode: controller.privateMode,
        tabId: tab.id,
      });
      if (!model.items.length) return false;
      const cursor = this.screenModule?.getCursorScreenPoint?.();
      const windowBounds = controller.browserWindow.getContentBounds?.();
      const viewBounds = tab.view?.getBounds?.() || controller.viewport;
      const anchor = {
        x: cursor && windowBounds ? cursor.x - windowBounds.x : (params.x || 0) + (viewBounds?.x || 0),
        y: cursor && windowBounds ? cursor.y - windowBounds.y : (params.y || 0) + (viewBounds?.y || 0),
        width: 0, height: 0,
      };
      return controller.overlay?.show?.({
        surfaceType: 'menu',
        payload: {
          contextMenu: true,
          anchor,
          label: model.label,
          panelWidth: 300,
          panelHeight: Math.min(520, Math.max(132, 48 + model.items.length * 38)),
          items: model.items,
        },
        bounds: anchor,
        invokingWebContents: webContents,
      }) || false;
    } catch {
      return false;
    }
  }

  handleRemoteShortcut(controller, tab, command = {}) {
    if (!controller || controller.closed || !tab || controller.tabs?.getTab?.(tab.id) !== tab) return false;
    const active = controller.tabs?.getActive?.();
    const activeTab = active || tab;
    const action = command.action;
    if (action === 'new-window') return Boolean(this.createWindow({ mode: 'normal' }));
    if (action === 'new-private-window') return Boolean(this.createPrivateWindow());
    if (action === 'new-tab') return Boolean(controller.createTab('', true));
    if (action === 'restore-recently-closed') return Boolean(controller.restoreRecentlyClosed?.());
    if (action === 'close-tab') return Boolean(controller.closeTab(tab.id));
    if (action === 'close-window') {
      controller.close?.();
      return true;
    }
    if (action === 'reload') return Boolean(controller.tabs?.reload?.());
    if (action === 'focus-address') return Boolean(controller.focusAddress?.());
    if (action === 'bookmark') {
      controller.shellWebContents?.send?.('tabs:bookmark-shortcut');
      return true;
    }
    if (action === 'toggle-bookmark-bar') {
      controller.shellWebContents?.send?.('tabs:bookmark-bar-shortcut');
      return true;
    }
    if (action === 'history') return Boolean(controller.showPage('history'));
    if (action === 'downloads') return Boolean(controller.showPage('downloads'));
    if (action === 'open-local' || action === 'save-page') {
      controller.shellWebContents?.send?.('files:shortcut',action);
      return true;
    }
    if (action === 'find') {
      controller.shellWebContents?.send?.('tabs:find-shortcut');
      return true;
    }
    if (action === 'print') {
      const webContents = activeTab?.view?.webContents;
      if (typeof webContents?.print !== 'function') return false;
      webContents.print();
      return true;
    }
    if (action === 'inspect') {
      const webContents = activeTab?.view?.webContents;
      if (!webContents) return false;
      if (typeof webContents.isDevToolsOpened === 'function' && webContents.isDevToolsOpened()) {
        if (typeof webContents.closeDevTools !== 'function') return false;
        webContents.closeDevTools();
      } else {
        if (typeof webContents.openDevTools !== 'function') return false;
        webContents.openDevTools({ mode: 'detach' });
      }
      return true;
    }
    if (action === 'zoom-in' || action === 'zoom-out' || action === 'zoom-reset') {
      return Boolean(controller.tabs?.zoomActive?.({ 'zoom-in': 'in', 'zoom-out': 'out', 'zoom-reset': 'reset' }[action]));
    }
    if (action === 'settings') return Boolean(controller.showPage('settings'));
    if (action === 'back' || action === 'forward') return Boolean(controller.tabs?.[action === 'back' ? 'goBack' : 'goForward']?.());
    if (action === 'fullscreen') return Boolean(controller.toggleMaximize?.());
    if (action === 'select-tab') {
      const ids = controller.tabs?.getVisibleTabIds?.() || [...(controller.tabs?.tabs?.keys?.() || [])];
      const targetId = Number(command.index) === 9
        ? ids[ids.length - 1]
        : ids[Math.max(0, Number(command.index) - 1)];
      return targetId ? Boolean(controller.activateTab(targetId)) : false;
    }
    if (action === 'next-tab' || action === 'previous-tab') {
      const ids = controller.tabs?.getVisibleTabIds?.() || [...(controller.tabs?.tabs?.keys?.() || [])];
      if (!ids.length) return false;
      const index = Math.max(0, ids.indexOf(active?.id));
      const next = action === 'previous-tab' ? (index - 1 + ids.length) % ids.length : (index + 1) % ids.length;
      return Boolean(controller.activateTab(ids[next]));
    }
    if (action === 'focus-next') return Boolean(controller.focusAddress?.());
    if (action === 'focus-previous') return Boolean(controller.focusShell?.());
    if (action === 'context-menu') {
      return this.showContextMenu(controller, tab, { kind: 'page', x: 0, y: 0 }, tab.view?.webContents);
    }
    return false;
  }

  recordVisit(controller, tab, metadata = {}) {
    if (controller.privateMode) return;
    if (!tab.url || !isHttpUrl(tab.url)) return;
    const changed = this.store.recordVisit({ url: tab.url, title: tab.title, transition: 'link', ...metadata });
    if (changed) this.emitModeState('normal');
  }

  stateFor(controller) {
    const downloads = controller.downloads?.list?.(controller.mode) || [];
    const bookmarkRevision = Number.isFinite(this.store.bookmarkRevision) ? this.store.bookmarkRevision : null;
    let bookmarks;
    let favorites;
    if (bookmarkRevision !== null && this.bookmarkStateCache?.revision === bookmarkRevision) {
      ({ bookmarks, favorites } = this.bookmarkStateCache);
    } else {
      const listedBookmarks = this.store.listBookmarks?.();
      bookmarks = listedBookmarks || this.store.listFavorites?.() || [];
      const bookmarksById = new Map();
      for (const item of bookmarks) bookmarksById.set(item.id, item);
      const pathCache = new Map();
      const folderPathFor = (parentId) => {
        if (!parentId) return '';
        if (pathCache.has(parentId)) return pathCache.get(parentId);
        const chain = [];
        const seen = new Set();
        let current = parentId;
        let path = '';
        while (current && !seen.has(current)) {
          if (pathCache.has(current)) {
            path = pathCache.get(current);
            break;
          }
          seen.add(current);
          const parent = bookmarksById.get(current);
          if (!parent) break;
          chain.push(parent);
          current = parent.parentId;
        }
        for (let index = chain.length - 1; index >= 0; index -= 1) {
          const title = chain[index].title == null ? '' : chain[index].title;
          path = path ? `${path} / ${title}` : title;
          pathCache.set(chain[index].id, path);
        }
        if (!pathCache.has(parentId)) pathCache.set(parentId, path);
        return path;
      };
      const favoritesFor = (item) => folderPathFor(item?.parentId);
      favorites = [];
      if (listedBookmarks) {
        for (const item of listedBookmarks) {
          if (item.type !== 'bookmark') continue;
          favorites.push({
            id: item.id,
            url: item.url,
            title: item.title,
            addedAt: item.createdAt,
            parentId: item.parentId,
            index: item.index,
            folderPath: favoritesFor(item),
          });
        }
      } else favorites.push(...bookmarks);
      if (bookmarkRevision !== null) this.bookmarkStateCache = { revision: bookmarkRevision, bookmarks, favorites };
    }
    // History can hold up to 50k rows: resending all of it on every tab event
    // (each emitState fans out to the shell) costs megabytes per push. The
    // history page renders its initial list from this array but searches older
    // entries on demand via `history:query`, so only the most recent slice
    // rides along. The store keeps the full history; this is IPC-only.
    let history = [];
    if (!controller.privateMode) {
      const historyRevision = Number.isFinite(this.store.historyRevision) ? this.store.historyRevision : null;
      if (historyRevision !== null && this.historyStateCache?.revision === historyRevision) {
        history = this.historyStateCache.entries;
      } else {
        for (let index = 0; index < this.store.data.history.length && index < 200; index += 1) history.push({ ...this.store.data.history[index] });
        if (historyRevision !== null) this.historyStateCache = { revision: historyRevision, entries: history };
      }
    }
    const settingsRevision = Number.isFinite(this.store.settingsRevision) ? this.store.settingsRevision : null;
    let settings;
    if (settingsRevision !== null && this.settingsStateCache?.revision === settingsRevision) {
      settings = this.settingsStateCache.value;
    } else {
      settings = this.store.getSettings?.() || {};
      if (settingsRevision !== null) this.settingsStateCache = { revision: settingsRevision, value: settings };
    }
    const permRevision = `${Number.isFinite(this.store.permissionsRevision) ? this.store.permissionsRevision : -1}|${Number.isFinite(controller.permissionManager?.revision) ? controller.permissionManager.revision : -1}`;
    let permissions;
    if (permRevision !== '-1|-1' && controller._permissionStateCache?.revision === permRevision) {
      permissions = controller._permissionStateCache.value;
    } else {
      permissions = controller.permissionManager?.listDecisions?.() || { origins: {}, pending: [] };
      if (permRevision !== '-1|-1') controller._permissionStateCache = { revision: permRevision, value: permissions };
    }
    const transferWindows = [];
    for (const item of this.windows.values()) {
      if (item.mode === controller.mode && !item.closed) transferWindows.push({ id: item.id, mode: item.mode, privateMode: item.privateMode });
    }
    return {
      favorites: controller.privateMode ? [] : favorites,
      bookmarks,
      bookmarkRevision,
      history,
      recentlyClosedWindows: controller.privateMode ? [] : this.getRecentlyClosedWindows(),
      downloads,
      downloadSessionStarted: Boolean(controller.downloads?.sessionStarted),
      settings,
      runtime: this.runtimeProvider?.() || null,
      permissions,
      transferWindows,
    };
  }

  emitModeState(mode = 'normal') {
    for (const controller of this.windows.values()) {
      if (controller.mode === mode && !controller.closed) this.emitState(controller);
    }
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
    const flush = () => {
      this.stateNotificationHandle = null;
      this.stateNotificationCancel = null;
      const pending = [...this.pendingStateControllers];
      this.pendingStateControllers.clear();
      for (const target of pending) {
        if (!target.closed && this.windows.has(target.id)) target.shellWebContents?.send?.('app:state', target.getState());
      }
    };
    if (typeof setImmediate === 'function') {
      const handle = setImmediate(() => {
        if (this.stateNotificationHandle === handle) flush();
      });
      this.stateNotificationHandle = handle;
      this.stateNotificationCancel = () => clearImmediate(handle);
      handle.unref?.();
    } else {
      const handle = setTimeout(() => {
        if (this.stateNotificationHandle === handle) flush();
      }, 0);
      this.stateNotificationHandle = handle;
      this.stateNotificationCancel = () => clearTimeout(handle);
    }
  }

  stateForSender(sender) {
    const owner = this.resolveSender(sender);
    return owner ? owner.getState() : null;
  }

  resolveSender(sender) {
    for (const controller of this.windows.values()) if (controller.ownsSender(sender)) return controller;
    return null;
  }

  resolveWebContents(webContents) {
    for (const controller of this.windows.values()) if (controller.ownsWebContents(webContents)) return controller;
    return null;
  }

  resolveWindow(windowId) {
    return this.windows.get(windowId) || null;
  }

  removeWindow(controller) {
    if (!this.windows.has(controller.id)) return false;
    controller.permissionManager?.clearOwner?.(controller.id);
    this.windows.delete(controller.id);
    if (!controller.privateMode && controller.closeSnapshot?.tabs?.length) {
      this.recentlyClosedWindows.unshift({
        id: controller.id,
        windowId: controller.id,
        closedAt: controller.closeSnapshot.closedAt || new Date().toISOString(),
        activeTabId: controller.closeSnapshot.activeTabId || controller.closeSnapshot.tabs[0]?.id || null,
        tabs: controller.closeSnapshot.tabs.map((tab) => ({ ...tab })),
        groups: (controller.closeSnapshot.groups || []).map((group) => ({ ...group })),
      });
      this.recentlyClosedWindows = this.recentlyClosedWindows.slice(0, this.recentlyClosedWindowLimit);
    }
    if (controller.privateMode) {
      controller.privateClosePending = false;
      this.sessionManager.releasePrivateSession().catch(() => {});
    }
    if (controller.downloads) {
      const remaining = [];
      for (const item of this.windows.values()) {
        if (item.mode === controller.mode && !item.closed && item.id !== controller.id) remaining.push(item);
      }
      remaining.sort((left, right) => Number(right.active) - Number(left.active));
      if (remaining[0]) controller.downloads.rehomeOwner?.(controller.id, remaining[0].id);
    }
    return true;
  }

  isPrivateCloseActionFor(controller, payload = {}) {
    return Boolean(controller.privateMode && controller.privateClosePending === 'awaiting-choice' && (!payload.windowId || payload.windowId === controller.id));
  }

  isNormalCloseActionFor(controller, payload = {}) {
    return Boolean(!controller.privateMode && controller.normalClosePending === 'awaiting-choice' && (!payload.windowId || payload.windowId === controller.id));
  }

  getRecentlyClosedWindows() {
    const result = [];
    for (const item of this.recentlyClosedWindows) {
      const tabs = [];
      for (const { navigationHistory, ...tab } of item.tabs) tabs.push({ ...tab });
      const groups = [];
      for (const group of item.groups) groups.push({ ...group });
      result.push({
        ...item,
        // Navigation entries stay in the private restore snapshot. They are
        // not needed by the shell state and can be large after long sessions.
        tabs,
        groups,
      });
    }
    return result;
  }

  restoreRecentlyClosedWindow(id) {
    if (typeof id !== 'string') return false;
    const index = this.recentlyClosedWindows.findIndex((item) => item.id === id);
    if (index < 0) return false;
    const snapshot = this.recentlyClosedWindows.splice(index, 1)[0];
    const controller = this.createWindow({ mode: 'normal', ensureInitialTab: false });
    if (!controller || controller.closed) return false;
    const tabController = controller.tabs;
    const snapshotTabs = snapshot.tabs || [];
    const activeTabId = snapshot.activeTabId && snapshotTabs.some((tab) => tab.id === snapshot.activeTabId)
      ? snapshot.activeTabId
      : snapshotTabs[0]?.id || null;
    for (const tab of snapshotTabs) tabController.createTab(tab.url, false, {
      id: tab.id,
      title: tab.title,
      favicon: tab.favicon,
      pinned: tab.pinned,
      groupId: tab.groupId,
      lazy: tab.id !== activeTabId,
    });
    for (const group of snapshot.groups || []) {
      const tabIds = (snapshot.tabs || []).filter((tab) => tab.groupId === group.id && !tab.pinned).map((tab) => tab.id).filter((tabId) => tabController.has(tabId));
      if (tabIds.length) tabController.createGroup({ id: group.id, title: group.title, color: group.color, tabIds });
    }
    if (snapshot.activeTabId && tabController.has(snapshot.activeTabId)) tabController.activateTab(snapshot.activeTabId);
    else if (snapshot.tabs?.[0]?.id && tabController.has(snapshot.tabs[0].id)) tabController.activateTab(snapshot.tabs[0].id);
    else tabController.createTab('', true);
    this.emitState(controller);
    return controller.id;
  }

  appMenuItems(controller) {
    const recentTabs = (controller?.getState?.()?.recentlyClosed || []).slice(0, 20).map((item) => ({
      label: `Reopen ${item.title || item.url || 'tab'}`,
      action: 'history-reopen-tab',
      payload: { id: item.id },
      icon: 'history',
      section: 'Tabs',
    }));
    const recentWindows = controller?.privateMode ? [] : this.getRecentlyClosedWindows().slice(0, 5).map((item) => ({
      label: `Reopen Window (${item.tabs.length} tabs)`,
      action: 'history-reopen-window',
      payload: { id: item.id },
      icon: 'window',
      section: 'Window',
    }));
    return [
      { label: 'New Tab', action: 'new-tab', payload: {}, icon: 'plus', section: 'Window', accelerator: appMenuAccelerator('newTab') },
      { label: 'New Window', action: 'new-window', payload: {}, icon: 'window', section: 'Window', accelerator: appMenuAccelerator('newWindow') },
      { label: 'New Private Window', action: 'new-private-window', payload: {}, icon: 'shield', section: 'Window', accelerator: appMenuAccelerator('newPrivateWindow') },
      { label: 'Close Tab', action: 'close-active-tab', payload: {}, icon: 'close', section: 'Window', accelerator: appMenuAccelerator('closeTab') },
      { label: 'Close Window', action: 'close-window', payload: {}, icon: 'close', section: 'Window', accelerator: appMenuAccelerator('closeWindow') },
      { label: 'Tab Overview', action: 'tab-overview', payload: {}, icon: 'tabs', section: 'Tabs' },
      ...recentTabs,
      ...recentWindows,
      { label: 'Bookmarks', action: 'activate-page', payload: { page: 'favorites' }, icon: 'bookmark', section: 'Bookmarks' },
      { label: 'Bookmark This Page', action: 'bookmark-active', payload: {}, icon: 'bookmark', section: 'Bookmarks', accelerator: appMenuAccelerator('bookmark') },
      { label: 'Toggle Bookmark Bar', action: 'toggle-bookmark-bar', payload: {}, icon: 'bookmark', section: 'Bookmarks', accelerator: appMenuAccelerator('bookmarkBar') },
      { label: 'History', action: 'activate-page', payload: { page: 'history' }, icon: 'history', section: 'History', accelerator: appMenuAccelerator('history') },
      { label: 'Downloads', action: 'activate-page', payload: { page: 'downloads' }, icon: 'download', section: 'Downloads', accelerator: appMenuAccelerator('downloads') },
      { label: 'Home', action: 'home', payload: {}, icon: 'home', section: 'View' },
      { label: 'Back', action: 'back', payload: {}, icon: 'back', section: 'View', accelerator: process.platform === 'darwin' ? '⌘←' : 'Alt+←' },
      { label: 'Forward', action: 'forward', payload: {}, icon: 'forward', section: 'View', accelerator: process.platform === 'darwin' ? '⌘→' : 'Alt+→' },
      { label: 'Reload', action: 'reload', payload: {}, icon: 'reload', section: 'View', accelerator: appMenuAccelerator('reload') },
      { label: 'Find in Page', action: 'find-shortcut', payload: {}, icon: 'search', section: 'View', accelerator: appMenuAccelerator('find') },
      { label: 'Print', action: 'print', payload: {}, icon: 'print', section: 'View', accelerator: appMenuAccelerator('print') },
      { label: 'Zoom In', action: 'zoom-in', payload: {}, icon: 'plus', section: 'View', accelerator: appMenuAccelerator('zoomIn') },
      { label: 'Zoom Out', action: 'zoom-out', payload: {}, icon: 'minus', section: 'View', accelerator: appMenuAccelerator('zoomOut') },
      { label: 'Actual Size', action: 'zoom-reset', payload: {}, icon: 'reset', section: 'View', accelerator: appMenuAccelerator('zoomReset') },
      { label: 'Full Screen', action: 'fullscreen', payload: {}, icon: 'fullscreen', section: 'View', accelerator: appMenuAccelerator('fullscreen') },
      { label: 'Settings', action: 'settings', payload: {}, icon: 'settings', section: 'Settings', accelerator: appMenuAccelerator('settings') },
      { label: 'Help', action: 'help', payload: {}, icon: 'info', section: 'Help' },
      { label: 'Quit', action: 'quit', payload: {}, icon: 'close', section: 'Help' },
    ];
  }

  requestNormalWindowClose(controller) {
    if (!controller || controller.closed || controller.privateMode) return false;
    if (this.quitting || this.normalWindows.length > 1) return controller.finalizeClose();
    const active = controller.downloads?.getActiveRecords?.(false) || [];
    // A download can finish after the close sheet is shown. Clear that stale
    // veto so a later close request can complete instead of being ignored.
    if (!active.length) {
      controller.normalClosePending = false;
      return controller.finalizeClose();
    }
    if (controller.normalClosePending) return false;
    controller.normalClosePending = 'awaiting-choice';
    controller.overlay?.show?.({
      surfaceType: 'sheet',
      payload: {
        label: 'Downloads',
        title: 'Downloads are still active',
        message: 'Keep this window open, or cancel active downloads and quit ChatGPT.',
        panelWidth: 440,
        panelHeight: 240,
        options: [
          { label: 'Keep Window Open', action: 'normal-close-keep', payload: { windowId: controller.id }, icon: 'home' },
          { label: `Quit and Cancel ${active.length} Downloads`, action: 'normal-close-cancel', payload: { windowId: controller.id }, icon: 'close' },
        ],
      },
    });
    return false;
  }

  requestPrivateWindowClose(controller) {
    if (!controller || controller.closed || !controller.privateMode) return false;
    if (this.privateWindows.length > 1) return controller.finalizeClose();
    const active = controller.downloads?.getActivePrivateRecords?.() || [];
    // Match normal-window close behavior when a guarded download finishes
    // without the user choosing an option from the sheet.
    if (!active.length) {
      controller.privateClosePending = false;
      return controller.finalizeClose();
    }
    if (controller.privateClosePending) return false;
    controller.privateClosePending = 'awaiting-choice';
    controller.overlay?.show?.({
      surfaceType: 'sheet',
      payload: {
        label: 'Private Window',
        title: 'Downloads are still active',
        message: 'Keep this Private Window open, or cancel the active downloads before closing it.',
        panelWidth: 420,
        panelHeight: 220,
        options: [
          { label: 'Keep Window Open', action: 'private-close-keep', payload: { windowId: controller.id }, icon: 'home' },
          { label: `Close and Cancel ${active.length} Downloads`, action: 'private-close-cancel', payload: { windowId: controller.id }, icon: 'close' },
        ],
      },
    });
    return false;
  }

  createPrivateWindow() {
    return this.createWindow({ mode: 'private' });
  }

  setPopupManager(manager) {
    this.popupManager = manager || null;
    return this.popupManager;
  }

  setCertificateManager(manager) {
    this.certificateManager = manager || null;
    return this.certificateManager;
  }

  openViewSource(url, owner = null) {
    if (!isHttpUrl(url) || !this.popupManager || typeof this.popupManager.openUrlPopup !== 'function') return false;
    try {
      // Private windows view source in their own session — never leak the
      // URL or cookies into the normal session.
      const session = owner?.session || null;
      return Boolean(this.popupManager.openUrlPopup(`view-source:${url}`, { title: `Source of ${url}`, session }));
    } catch {
      return false;
    }
  }

  handleWindowOpen(controller, { tab = null, webContents = null, details = {} } = {}) {
    if (!controller || controller.closed) return { action: 'deny' };
    if (this.popupManager && typeof this.popupManager.handleWindowOpen === 'function') {
      try {
        const response = this.popupManager.handleWindowOpen({
          owner: controller,
          tab,
          webContents,
          details,
          openTab: (url, activate = true, options = {}) => {
            if (!isHttpUrl(url) && !isFileUrl(url)) return false;
            controller.createTab(url, activate !== false, options && typeof options === 'object' ? options : {});
            return true;
          },
        });
        if (response && (response.action === 'allow' || response.action === 'deny')) return response;
      } catch {
        // A broken popup decision must never break the hosting page.
      }
    }
    const url = details?.url;
    if (isHttpUrl(url) || isFileUrl(url)) controller.createTab(url, true);
    return { action: 'deny' };
  }

  handleStealthWindowOpen(controller, details = {}, view = null) {
    if (!controller || controller.closed) return { action: 'deny' };
    const url = details?.url;
    if (this.popupManager && typeof this.popupManager.handleWindowOpen === 'function') {
      try {
        const response = this.popupManager.handleWindowOpen({
          owner: controller,
          tab: null,
          webContents: view?.webContents || null,
          details,
          openTab: (nextUrl) => {
            if (!isHttpUrl(nextUrl)) return false;
            try {
              const loaded = view?.webContents?.loadURL?.(nextUrl);
              if (loaded && typeof loaded.catch === 'function') loaded.catch(() => {});
            } catch {}
            return true;
          },
        });
        if (response && (response.action === 'allow' || response.action === 'deny')) return response;
      } catch {}
    }
    if (isHttpUrl(url) && view?.webContents && !view.webContents.isDestroyed?.()) {
      try {
        const loaded = view.webContents.loadURL?.(url);
        if (loaded && typeof loaded.catch === 'function') loaded.catch(() => {});
      } catch {}
    }
    return { action: 'deny' };
  }

  hideWindowToTray(controller, reason = 'minimize') {
    if (!controller || controller.closed) return false;
    try { controller.browserWindow.hide?.(); } catch {}
    try { this.onTrayHide?.(controller, reason); } catch {}
    return true;
  }

  enterStealthCoverAll(reason = 'lock-screen', { animate = false } = {}) {
    let count = 0;
    for (const controller of this.windows.values()) {
      if (controller.closed || !controller.stealthEnabled) continue;
      if (controller.enterStealthCover?.(reason, { animate })) count += 1;
    }
    return count;
  }

  syncTitleBarOverlays() {
    for (const controller of this.windows.values()) {
      if (controller.closed) continue;
      controller.syncTitleBarOverlay?.();
    }
  }

  restoreFromTray() {
    let target = null;
    for (const controller of this.windows.values()) {
      if (!controller.closed && controller.hiddenToTray && controller.mode === 'normal') {
        target = controller;
        break;
      }
    }
    if (!target) {
      for (const controller of this.windows.values()) {
        if (!controller.closed && controller.hiddenToTray) {
          target = controller;
          break;
        }
      }
    }
    if (!target) return this.activate();
    target.hiddenToTray = false;
    target.prepareForTrayReveal?.();
    if (target.browserWindow.isMinimized?.()) target.browserWindow.restore?.();
    target.browserWindow.show?.();
    target.browserWindow.focus?.();
    target.revealAfterPaint?.();
    return target;
  }

  activate() {
    let existing = null;
    for (const controller of this.windows.values()) {
      if (controller.mode === 'normal' && !controller.closed) {
        existing = controller;
        break;
      }
    }
    if (!existing) for (const controller of this.windows.values()) {
      if (!controller.closed) {
        existing = controller;
        break;
      }
    }
    if (!existing) return this.createWindow({ mode: 'normal' });
    const needsStealthReveal = Boolean(existing.stealthEnabled && (existing.hiddenToTray || existing.browserWindow.isMinimized?.() || !existing.browserWindow.isVisible?.()));
    existing.hiddenToTray = false;
    if (needsStealthReveal) existing.prepareForTrayReveal?.();
    if (existing.browserWindow.isMinimized?.()) existing.browserWindow.restore?.();
    existing.browserWindow.show?.();
    existing.browserWindow.focus?.();
    if (needsStealthReveal) existing.revealAfterPaint?.();
    return existing;
  }

  beginQuit() {
    if (!this.sessionSavedForQuit) {
      const hasOpenNormalWindow = [...this.windows.values()].some(
        (controller) => controller.mode === 'normal' && !controller.privateMode && !controller.closed,
      );
      if (hasOpenNormalWindow) this.saveSession({ force: true });
      this.store.markCleanExit?.();
      this.sessionSavedForQuit = true;
    }
    this.quitting = true;
    this.store.flush();
  }

  flush() {
    this.beginQuit();
  }

  closeAll() {
    try {
      this.popupManager?.closeAll?.();
    } catch {
      // Shutdown continues through popups that refuse to close.
    }    this.stateNotificationCancel?.();
    this.stateNotificationHandle = null;
    this.stateNotificationCancel = null;
    this.pendingStateControllers.clear();
    if (this.sessionSaveTimer) clearTimeout(this.sessionSaveTimer);
    this.sessionSaveTimer = null;
    if (this.historyMaintenanceTimer) clearInterval(this.historyMaintenanceTimer);
    this.historyMaintenanceTimer = null;
    if (this.tabSleepTimer) clearInterval(this.tabSleepTimer);
    this.tabSleepTimer = null;
    for (const controller of [...this.windows.values()]) controller.close();
  }
}

module.exports = { AppController };
