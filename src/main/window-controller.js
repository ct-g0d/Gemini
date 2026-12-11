const { TabController, primaryModifierPressed, zoomActionForInput } = require('./tab-controller.js');

const REMOTE_VIEWPORT_MIN_Y = 87;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function finiteInteger(value, fallback = 0) {
  return Number.isFinite(Number(value)) && Number.isInteger(Number(value)) ? Number(value) : fallback;
}

function normalizedBounds(value, fallback) {
  return {
    x: finiteInteger(value?.x, fallback.x),
    y: finiteInteger(value?.y, fallback.y),
    width: Math.max(1, finiteInteger(value?.width, fallback.width)),
    height: Math.max(1, finiteInteger(value?.height, fallback.height)),
  };
}

function readViewBounds(view, fallback) {
  try {
    const bounds = view?.getBounds?.();
    if (bounds) return normalizedBounds(bounds, fallback);
  } catch {
    // A view can disappear while a window is closing.
  }
  return { ...fallback };
}

function viewIsVisible(view) {
  try {
    if (typeof view?.getVisible === 'function') return view.getVisible();
  } catch {
    return false;
  }
  return Boolean(view?.visible);
}

class WindowController {
  constructor({
    id,
    browserWindow,
    mode = 'normal',
    sessionPartition = 'persist:main',
    privateMode = false,
    viewFactory,
    normalizeUrl,
    newTabUrl,
    onPopup = () => {},
    onWindowOpen = null,
    isTabBusy = () => false,
    onContextMenu = () => {},
    onVisit = () => {},
    onState = () => {},
    onClosed = () => {},
    onPrivateClose = null,
    onNormalClose = null,
    onShortcut = null,
    onTabStateSaved = () => {},
    overlayController = null,
    screenModule = null,
    keepOneTab = false,
    deferLocalViews = false,
    stateProvider = () => ({}),
  } = {}) {
    if (!id || !browserWindow || typeof viewFactory !== 'function') throw new Error('WindowController requires an id, BrowserWindow, and view factory');
    this.id = id;
    this.browserWindow = browserWindow;
    const resolvedPrivateMode = privateMode === true || mode === 'private';
    Object.defineProperty(this, 'mode', { value: resolvedPrivateMode ? 'private' : 'normal', enumerable: true, writable: false, configurable: false });
    Object.defineProperty(this, 'privateMode', { value: resolvedPrivateMode, enumerable: true, writable: false, configurable: false });
    this.overlayController = overlayController;
    this.screenModule = screenModule;
    this.onState = onState;
    this.onClosed = onClosed;
    this.onPrivateClose = onPrivateClose;
    this.onNormalClose = onNormalClose;
    this.stateProvider = stateProvider;
    this.onTabStateSaved = onTabStateSaved;
    this.closed = false;
    this.closeRequested = false;
    this.closeSnapshot = null;
    this.normalClosePending = false;
    this.active = true;
    this.htmlFullscreen = false;
    this.maximized = Boolean(browserWindow.isMaximized?.());
    this.fullscreen = Boolean(browserWindow.isFullScreen?.());
    this.viewport = { x: 0, y: 112, width: 1200, height: 700 };
    this.shellViewport = this.measureShellViewport();
    this.viewportVersion = -1;
    this.viewportStable = false;
    this.viewportLayoutToken = 'horizontal';
    this.viewportWindowSize = { width: this.shellViewport.width, height: this.shellViewport.height };
    this.tabStripRect = null;
    this.focusTarget = 'shell';
    this.surfaceState = null;
    this.surfaceStateSignature = 'null';
    this.findOverlayOpen = false;
    this.findOverlayTabId = null;
    this.tabController = new TabController({
      ownerId: id,
      container: browserWindow.contentView,
      createView: (options) => {
        const view = viewFactory(options);
        const onEnterHtmlFullscreen = () => {
          if (this.tabs.getActive()?.view !== view) return;
          this.fullscreenBeforeVideo = this.browserWindow.isFullScreen();
          this.htmlFullscreen = true;
          setImmediate(() => {
            if (this.closed || this.browserWindow?.isDestroyed?.() || !this.htmlFullscreen) return;
            this.browserWindow.setFullScreen(true);
            this.setViewport(this.viewport);
          });
          this.emitState();
        };
        const onLeaveHtmlFullscreen = () => {
          if (!this.htmlFullscreen) return;
          this.htmlFullscreen = false;
          if (!this.fullscreenBeforeVideo) this.browserWindow.setFullScreen(false);
          this.setViewport(this.viewport);
          this.emitState();
        };
        view.webContents.on('enter-html-full-screen', onEnterHtmlFullscreen);
        view.webContents.on('leave-html-full-screen', onLeaveHtmlFullscreen);
        view.__geminiCleanup = () => {
          view.webContents.removeListener?.('enter-html-full-screen', onEnterHtmlFullscreen);
          view.webContents.removeListener?.('leave-html-full-screen', onLeaveHtmlFullscreen);
          view.__geminiCleanup = null;
        };
        return view;
      },
      sessionPartition,
      privateMode,
      normalizeUrl,
      newTabUrl,
      onState: () => this.emitState(),
      onWindowShouldClose: () => this.close(),
      onFocusShell: () => this.focusShell(),
      onFocusRemote: (tab) => this.focusRemote(tab),
      onFindShortcut: () => this.shellWebContents?.send?.('tabs:find-shortcut'),
      onShortcut: onShortcut ? (tab, command) => onShortcut(this, tab, command) : null,
      closeWindowWithLastTab: true,
      recentlyClosedLimit: 25,
      onVisit,
      onPopup,
      onWindowOpen,
      isTabBusy,
      onContextMenu: ({ tab, params, webContents }) => onContextMenu(this, tab, params, webContents),
      keepOneTab,
      deferLocalViews,
      onTabStateSaved: (tab, snapshot) => this.onTabStateSaved?.(tab, snapshot),
    });
    this.tabs = this.tabController;
    browserWindow.webContents?.setZoomFactor?.(1);
    browserWindow.webContents?.on?.('before-input-event', (event, input = {}) => {
      if (input.type !== 'keyDown') return;
      if (!primaryModifierPressed(input)) return;
      const action = zoomActionForInput(input);
      if (!action) return;
      event.preventDefault?.();
      this.tabController.zoomActive(action);
    });
    browserWindow.on?.('app-command', (event, cmd) => {
      if (cmd === 'browser-backward') {
        event.preventDefault?.();
        this.tabController.goBack();
      } else if (cmd === 'browser-forward') {
        event.preventDefault?.();
        this.tabController.goForward();
      }
    });
    browserWindow.on?.('focus', () => { this.active = true; this.emitState(); });
    browserWindow.on?.('blur', () => { this.active = false; this.emitState(); });
    browserWindow.on?.('maximize', () => { this.maximized = true; this.emitState(); });
    browserWindow.on?.('unmaximize', () => { this.maximized = false; this.emitState(); });
    browserWindow.on?.('enter-full-screen', () => { this.fullscreen = true; this.emitState(); });
    browserWindow.on?.('leave-full-screen', () => { this.fullscreen = false; this.emitState(); });
    browserWindow.on?.('resize', () => {
      this.shellViewport = this.measureShellViewport();
      this.setViewport({ x: 0, y: this.viewport.y, width: this.shellViewport.width, height: Math.max(1, this.shellViewport.height - this.viewport.y) });
      this.overlayController?.updateViewport?.();
    });
    browserWindow.on?.('closed', () => {
      if (this.closed) return;
      this.closed = true;
      if (!this.closeSnapshot && !this.privateMode) this.closeSnapshot = this.captureCloseSnapshot();
      this.permissionManager?.clearOwner?.(this.id);
      this.overlayController?.destroy?.();
      this.tabController.destroyAll();
      this.onClosed(this);
    });
    browserWindow.on?.('close', () => {
      if (!this.closed && !this.privateMode && !this.closeSnapshot) {
        this.closeSnapshot = this.captureCloseSnapshot();
      }
      this.onTabStateSaved?.(null, null);
      this.permissionManager?.clearOwner?.(this.id);
    });
  }

  get shellWebContents() {
    if (this.closed || this.browserWindow?.isDestroyed?.()) return null;
    try {
      const webContents = this.browserWindow.webContents;
      return webContents?.isDestroyed?.() ? null : webContents;
    } catch {
      return null;
    }
  }

  measureShellViewport() {
    const fallback = this.shellViewport || { width: 1200, height: 800 };
    const contentSize = this.browserWindow.getContentSize?.() || [];
    return {
      x: 0,
      y: 0,
      width: Math.max(1, finiteInteger(contentSize[0], fallback.width)),
      height: Math.max(1, finiteInteger(contentSize[1], fallback.height)),
    };
  }

  setTabStripRect(rect) {
    if (!rect || typeof rect !== 'object' || Array.isArray(rect)) return false;
    const x = Number(rect.x);
    const y = Number(rect.y);
    const width = Number(rect.width);
    const height = Number(rect.height);
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) return false;
    if (x < 0 || y < 0 || x + width > this.shellViewport.width || y + height > this.shellViewport.height) return false;
    if (this.tabStripRect?.x === x && this.tabStripRect?.y === y
      && this.tabStripRect?.width === width && this.tabStripRect?.height === height) return true;
    this.tabStripRect = { x, y, width, height };
    return true;
  }

  getTabStripRect() {
    return this.tabStripRect ? { ...this.tabStripRect } : null;
  }

  getTransferBounds() {
    const fallback = { x: 80, y: 80, width: 1380, height: 900 };
    try {
      const bounds = this.browserWindow.getNormalBounds?.() || this.browserWindow.getBounds?.();
      if (bounds && Number.isFinite(bounds.width) && Number.isFinite(bounds.height)) {
        return {
          x: Number.isFinite(bounds.x) ? Math.round(bounds.x) : fallback.x,
          y: Number.isFinite(bounds.y) ? Math.round(bounds.y) : fallback.y,
          width: Math.max(1, Math.round(bounds.width)),
          height: Math.max(1, Math.round(bounds.height)),
        };
      }
    } catch {
      // A window can disappear while a transfer is being committed.
    }
    return fallback;
  }

  checkWatchdog() {
    return this.tabController?.checkWatchdog?.();
  }

  focusShell() {
    const shellWebContents = this.shellWebContents;
    if (!shellWebContents) return false;
    try {
      shellWebContents.focus?.();
    } catch {
      return false;
    }
    this.focusTarget = 'shell';
    return true;
  }

  focusRemote(tab = this.tabController?.getActive()) {
    if (!tab?.view?.webContents) return false;
    try {
      tab.view.webContents.focus?.();
    } catch {
      return false;
    }
    this.focusTarget = 'remote';
    return true;
  }

  ownsSender(sender) {
    if (!sender || this.closed) return false;
    const shellWebContents = this.shellWebContents;
    if (shellWebContents && (sender === shellWebContents || sender.id === shellWebContents.id)) return true;
    return Boolean(this.overlayController?.ownsWebContents?.(sender));
  }

  ownsTab(id) {
    return this.tabController.has(id);
  }

  ownsWebContents(webContents) {
    return this.tabController.ownsWebContents(webContents) || this.overlayController?.ownsWebContents?.(webContents) === true;
  }

  getState() {
    const external = this.stateProvider(this) || {};
    const surface = this.surfaceState ? { surface: this.surfaceState } : {};
    return {
      ...this.tabController.getState(),
      ...external,
      ...surface,
      windowId: this.id,
      mode: this.mode,
      privateMode: this.privateMode,
      active: this.active,
      maximized: this.maximized,
      fullscreen: this.fullscreen,
      htmlFullscreen: this.htmlFullscreen,
      overlay: this.overlayController?.getState?.() || { open: false },
      tabLayout: this.tabController.tabLayout,
    };
  }

  captureCloseSnapshot() {
    if (this.privateMode) return null;
    const snapshot = this.tabController.getRestoreSnapshot?.();
    return snapshot && Array.isArray(snapshot.tabs) && snapshot.tabs.length
      ? { ...snapshot, closedAt: new Date().toISOString() }
      : null;
  }

  applySettings(settings = {}) {
    const tabs = settings.tabs || {};
    this.tabController.setTabSettings({
      closeWindowWithLastTab: tabs.closeWindowWithLastTab,
      restoreRecentlyClosedLimit: tabs.restoreRecentlyClosedLimit,
    });
    if ((tabs.layout === 'horizontal' || tabs.layout === 'vertical') && tabs.layout !== this.tabController.tabLayout) {
      this.tabController.setLayout(tabs.layout);
    }
    return this.tabController.getState();
  }

  emitState() {
    this.onState(this);
  }

  createTab(url = '', activate = true, options = {}) {
    return this.tabController.createTab(url, activate, options);
  }

  duplicateTab(id, activate = true) {
    return this.tabController.duplicateTab(id, activate);
  }

  showHomeInActiveTab() {
    return this.tabController.showHomeInActiveTab();
  }

  activateTab(id) {
    return this.tabController.activateTab(id);
  }

  closeTab(id) {
    return this.tabController.closeTab(id);
  }

  selectTabRange(id) {
    return this.tabController.selectRange(id);
  }

  toggleTabSelection(id) {
    return this.tabController.toggleSelect(id);
  }

  clearTabSelection() {
    return this.tabController.clearSelection();
  }

  moveSelected(direction) {
    return this.tabController.moveSelected(direction);
  }

  restoreRecentlyClosed() {
    return this.tabController.restoreRecentlyClosed();
  }

  restoreClosedTab(id) {
    return this.tabController.restoreClosedTab?.(id) || false;
  }

  createGroup(options) {
    return this.tabController.createGroup(options);
  }

  updateGroup(id, patch) {
    return this.tabController.updateGroup(id, patch);
  }

  setGroupCollapsed(id, collapsed) {
    return this.tabController.setGroupCollapsed(id, collapsed);
  }

  deleteGroup(id) {
    return this.tabController.deleteGroup(id);
  }

  navigate(rawInput) {
    return this.tabController.navigateActive(rawInput);
  }

  showPage(page) {
    const pages = new Set(['home', 'favorites', 'history', 'downloads', 'settings', 'browser']);
    const selected = pages.has(page) ? page : 'home';
    if (selected === 'browser') this.tabController.showActiveBrowser();
    else return this.tabController.showLocalPage(selected);
    return true;
  }

  setOverlayVisible(visible) {
    if (!visible && this.findOverlayOpen) {
      this.findOverlayOpen = false;
      this.findOverlayTabId = null;
    }
    this.tabController.setOverlayVisible(Boolean(visible) && !this.findOverlayOpen);
    if (visible || this.tabController.visiblePage !== 'browser') this.focusShell();
    return true;
  }

  setFindOverlayOpen(visible) {
    this.findOverlayOpen = Boolean(visible);
    this.findOverlayTabId = this.findOverlayOpen ? this.tabController.getActive()?.id || null : null;
    return this.findOverlayOpen;
  }

  getSurfaceState() {
    return this.surfaceState;
  }

  setSurfaceState(state = null) {
    const next = state && typeof state === 'object' && !Array.isArray(state) ? state : null;
    if (next === this.surfaceState) return false;
    const signature = JSON.stringify(next);
    if (signature === this.surfaceStateSignature) return false;
    this.surfaceState = next;
    this.surfaceStateSignature = signature;
    this.overlayController?.setSurfaceState?.(next);
    this.emitState();
    return true;
  }

  setViewport(bounds) {
    const versioned = Number.isSafeInteger(bounds?.version) && bounds.version >= 0;
    if (versioned && bounds.version < this.viewportVersion) {
      return { accepted: false, stale: true, version: bounds.version };
    }
    this.shellViewport = this.measureShellViewport();
    const maxWidth = this.shellViewport.width;
    const maxHeight = this.shellViewport.height;
    const width = clamp(finiteInteger(bounds.width, this.viewport.width), 1, maxWidth);
    const x = clamp(finiteInteger(bounds.x, 0), 0, Math.max(0, maxWidth - width));
    // Window fullscreen hides all shell chrome, so the page must reach y=0.
    // Any positive floor here leaves a permanent gap strip in fullscreen.
    const chromeHidden = Boolean(this.browserWindow?.isFullScreen?.());
    const minimumY = chromeHidden ? 0 : Math.min(REMOTE_VIEWPORT_MIN_Y, Math.max(0, maxHeight - 1));
    const y = clamp(finiteInteger(bounds.y, this.viewport.y), minimumY, Math.max(minimumY, maxHeight - 1));
    const height = clamp(finiteInteger(bounds.height, this.viewport.height), 1, Math.max(1, maxHeight - y));
    this.viewport = { x, y, width, height };
    if (this.htmlFullscreen) {
      // Reattaching the view cancels Chromium's HTML fullscreen session.
      this.tabController.viewport = { ...this.shellViewport };
      this.tabController.updateViewBounds();
    } else this.tabController.setViewport(this.viewport);
    if (versioned) {
      this.viewportVersion = bounds.version;
      this.viewportStable = bounds.stable === true;
      if (typeof bounds.layoutToken === 'string') this.viewportLayoutToken = bounds.layoutToken;
      this.viewportWindowSize = {
        width: Math.max(1, finiteInteger(bounds.windowWidth, this.shellViewport.width)),
        height: Math.max(1, finiteInteger(bounds.windowHeight, this.shellViewport.height)),
      };
      return { accepted: true, version: bounds.version, stable: this.viewportStable };
    }
    return this.viewport;
  }

  getCompositorSnapshot() {
    const active = this.tabController.getActive();
    const children = Array.isArray(this.browserWindow.contentView?.children)
      ? this.browserWindow.contentView.children
      : [];
    return {
      shellViewport: { ...this.shellViewport },
      remoteViewBounds: active ? readViewBounds(active.view, this.viewport) : null,
      remoteViewTopmost: Boolean(active && children.length && children[children.length - 1] === active.view),
      remoteViewBottommost: Boolean(active && children.length && children[0] === active.view),
      remoteViewVisible: active ? viewIsVisible(active.view) : false,
      focusTarget: this.focusTarget,
    };
  }

  focusAddress() {
    this.shellWebContents?.send?.('shell:focus-address');
    return true;
  }

  minimize() {
    this.browserWindow.minimize?.();
    return true;
  }

  toggleMaximize() {
    if (this.maximized) {
      this.browserWindow.unmaximize?.();
      this.maximized = false;
    } else {
      this.browserWindow.maximize?.();
      this.maximized = true;
    }
    return true;
  }

  toggleFullscreen() {
    this.fullscreen = !this.fullscreen;
    this.browserWindow.setFullScreen?.(this.fullscreen);
    return true;
  }

  tile(placement) {
    if (!['left', 'right'].includes(placement)) return false;
    const display = this.screenModule?.getDisplayMatching?.(this.browserWindow.getBounds?.() || {}) || null;
    const workArea = display?.workArea;
    if (!workArea) return false;
    const halfWidth = Math.floor(workArea.width / 2);
    const x = placement === 'left' ? workArea.x : workArea.x + halfWidth;
    this.browserWindow.setBounds?.({ x, y: workArea.y, width: placement === 'left' ? halfWidth : workArea.width - halfWidth, height: workArea.height });
    return true;
  }

  finalizeClose() {
    if (this.closed || this.closeRequested) return false;
    this.closeRequested = true;
    if (!this.privateMode) {
      this.closeSnapshot = this.captureCloseSnapshot();
      this.onTabStateSaved?.(null, null);
    }
    this.permissionManager?.clearOwner?.(this.id);
    this.overlayController?.dismiss?.();
    this.tabController.destroyAll();
    this.browserWindow.close?.();
    return true;
  }

  close() {
    if (this.closed) return false;
    if (this.privateMode && typeof this.onPrivateClose === 'function') return this.onPrivateClose(this);
    if (!this.privateMode && typeof this.onNormalClose === 'function') return this.onNormalClose(this);
    return this.finalizeClose();
  }
}

module.exports = { WindowController };
