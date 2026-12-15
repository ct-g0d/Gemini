'use strict';

const { TabController, primaryModifierPressed, zoomActionForInput } = require('./tab-controller.js');
const { clamp, finiteInt } = require('./util.js');

const STEALTH_BAR_HEIGHT = 32;
const BROWSER_TITLEBAR_HEIGHT = 34; // Matches Helium kTabStripHeight (--h-strip-h: 34px)
const REMOTE_VIEWPORT_MIN_Y = 34;
const STEALTH_COVER_URL = 'https://chatgpt.com/';
const STEALTH_FOCUS_GUARD_MS = 500;
const STEALTH_PREWARM_DELAY_MS = 1200;
const STEALTH_MASK_OPACITY = 0.005;

function titleBarOverlayOptions({ stealthCover = false, dark = false, active = true } = {}) {
  if (stealthCover) {
    return { color: dark ? '#212121' : '#ffffff', symbolColor: dark ? '#ececec' : '#1f1f1f', height: STEALTH_BAR_HEIGHT };
  }
  if (dark) {
    return { color: active ? '#111316' : '#16181c', symbolColor: active ? '#efeff0' : '#8e929b', height: BROWSER_TITLEBAR_HEIGHT };
  }
  return { color: active ? '#eceef1' : '#f1f3f5', symbolColor: active ? '#181a1d' : '#71757d', height: BROWSER_TITLEBAR_HEIGHT };
}

function isStealthToggleInput(input = {}) {
  if (!input || input.type !== 'keyDown' || input.isAutoRepeat) return false;
  const key = String(input.key || ''), code = String(input.code || '');
  if (key === 'AltGraph') return false;
  const ctrl = Boolean(input.control), alt = Boolean(input.alt), meta = Boolean(input.meta);
  const isCtrl = key === 'Control' || code === 'ControlLeft' || code === 'ControlRight';
  const isAlt = key === 'Alt' || code === 'AltLeft' || code === 'AltRight';
  const isMeta = key === 'Meta' || code === 'MetaLeft' || code === 'MetaRight';
  const isFn = key === 'Fn' || code === 'Fn';
  return (ctrl && (isAlt || isMeta || isFn)) || ((alt || meta) && isCtrl);
}
const isStealthUnlockInput = isStealthToggleInput;

class WindowController {
  constructor(opts = {}) {
    if (!opts.id || !opts.browserWindow || typeof opts.viewFactory !== 'function') {
      throw new Error('WindowController requires an id, BrowserWindow, and view factory');
    }
    this.id = opts.id;
    this.browserWindow = opts.browserWindow;
    const isPriv = opts.privateMode === true || opts.mode === 'private';
    Object.defineProperty(this, 'mode', { value: isPriv ? 'private' : 'normal', enumerable: true });
    Object.defineProperty(this, 'privateMode', { value: isPriv, enumerable: true });
    this.overlayController = opts.overlayController || null;
    this.screenModule = opts.screenModule || null;
    this.onState = opts.onState || (() => {});
    this.onClosed = opts.onClosed || (() => {});
    this.onPrivateClose = opts.onPrivateClose || null;
    this.onNormalClose = opts.onNormalClose || null;
    this.stateProvider = opts.stateProvider || (() => ({}));
    this.onTabStateSaved = opts.onTabStateSaved || (() => {});
    this.stealthEnabled = Boolean(opts.stealthEnabled);
    this.stealthCoverUrl = typeof opts.stealthCoverUrl === 'string' && opts.stealthCoverUrl.trim() ? opts.stealthCoverUrl.trim() : STEALTH_COVER_URL;
    this.onHideToTray = typeof opts.onHideToTray === 'function' ? opts.onHideToTray : null;
    this.isQuitting = typeof opts.isQuitting === 'function' ? opts.isQuitting : () => false;
    this.onStealthWindowOpen = typeof opts.onStealthWindowOpen === 'function' ? opts.onStealthWindowOpen : null;
    this.isDarkTheme = typeof opts.isDarkTheme === 'function' ? opts.isDarkTheme : () => false;
    this.viewFactory = opts.viewFactory;

    this.stealthCover = false;
    this.stealthDark = null;
    this.lastTitleBarOverlayKey = '';
    this.stealthCoverView = null;
    this.stealthCoverAttached = false;
    this.stealthFocusGuardTimer = null;
    this.stealthPrewarmTimer = null;
    this.stealthSettleTimer = null;
    this.hasBeenFocused = Boolean(opts.browserWindow.isFocused?.());
    this.hiddenToTray = false;
    this.revealGeneration = 0;
    this.revealTimer = null;
    this.revealInFlight = false;
    this.closed = false;
    this.closeRequested = false;
    this.closeSnapshot = null;
    this.normalClosePending = false;
    this.active = true;
    this.htmlFullscreen = false;
    this.maximized = Boolean(opts.browserWindow.isMaximized?.());
    this.fullscreen = Boolean(opts.browserWindow.isFullScreen?.());
    this.windowName = '';
    this.sidePanelOpen = false;
    this.sidePanelView = 'bookmarks';
    this.zenMode = false;

    this.shellViewport = this.measureShellViewport();
    const defaultSidebarW = 200;
    const initVp = {
      x: defaultSidebarW,
      y: BROWSER_TITLEBAR_HEIGHT,
      width: Math.max(1, this.shellViewport.width - defaultSidebarW),
      height: Math.max(1, this.shellViewport.height - BROWSER_TITLEBAR_HEIGHT),
    };
    this.viewport = { ...initVp };
    this.lastBrowserViewport = { ...initVp };
    this.secondaryViewport = null;
    this.viewportVersion = -1;
    this.focusTarget = 'shell';
    this.findOverlayOpen = false;

    const bw = opts.browserWindow;
    this.tabController = new TabController({
      ownerId: opts.id,
      container: bw.contentView,
      createView: (viewOpts) => {
        const view = opts.viewFactory(viewOpts);
        const onEnterFs = () => {
          if (this.tabs.getActive()?.view !== view) return;
          this.fullscreenBeforeVideo = bw.isFullScreen?.();
          this.htmlFullscreen = true;
          setImmediate(() => {
            if (this.closed || bw.isDestroyed?.() || !this.htmlFullscreen) return;
            bw.setFullScreen?.(true);
            this.setViewport(this.viewport);
          });
          this.emitState();
        };
        const onLeaveFs = () => {
          if (!this.htmlFullscreen) return;
          this.htmlFullscreen = false;
          if (!this.fullscreenBeforeVideo) bw.setFullScreen?.(false);
          this.setViewport(this.lastBrowserViewport);
          this.emitState();
        };
        const onBeforeInput = (event, input = {}) => {
          if (this.stealthEnabled && isStealthToggleInput(input)) {
            event.preventDefault?.();
            this.toggleStealthCover('shortcut');
          }
        };
        view.webContents.on('enter-html-full-screen', onEnterFs);
        view.webContents.on('leave-html-full-screen', onLeaveFs);
        view.webContents.on('before-input-event', onBeforeInput);
        view.__geminiCleanup = () => {
          view.webContents.removeListener?.('enter-html-full-screen', onEnterFs);
          view.webContents.removeListener?.('leave-html-full-screen', onLeaveFs);
          view.webContents.removeListener?.('before-input-event', onBeforeInput);
          view.__geminiCleanup = null;
        };
        return view;
      },
      sessionPartition: opts.sessionPartition || 'persist:main',
      privateMode: isPriv,
      normalizeUrl: opts.normalizeUrl,
      newTabUrl: opts.newTabUrl,
      onState: () => this.emitState(),
      onWindowShouldClose: () => this.close(),
      onFocusShell: () => this.focusShell(),
      onFocusRemote: (tab) => this.focusRemote(tab),
      onFindShortcut: () => this.shellWebContents?.send?.('tabs:find-shortcut'),
      onShortcut: opts.onShortcut ? (tab, cmd) => opts.onShortcut(this, tab, cmd) : null,
      closeWindowWithLastTab: true,
      recentlyClosedLimit: 25,
      onVisit: opts.onVisit || (() => {}),
      onPopup: opts.onPopup || (() => {}),
      onWindowOpen: opts.onWindowOpen || null,
      isTabBusy: opts.isTabBusy || (() => false),
      onContextMenu: ({ tab, params, webContents }) => opts.onContextMenu?.(this, tab, params, webContents),
      keepOneTab: Boolean(opts.keepOneTab),
      deferLocalViews: Boolean(opts.deferLocalViews),
      onTabStateSaved: (tab, snap) => this.onTabStateSaved?.(tab, snap),
    });
    this.tabs = this.tabController;
    this.tabs.setViewport(this.viewport);

    bw.webContents?.setZoomFactor?.(1);
    bw.webContents?.on?.('before-input-event', (event, input = {}) => {
      if (this.stealthEnabled && isStealthToggleInput(input)) {
        event.preventDefault?.();
        this.toggleStealthCover('shortcut');
        return;
      }
      if (input.type === 'keyDown' && primaryModifierPressed(input)) {
        const action = zoomActionForInput(input);
        if (action) { event.preventDefault?.(); this.tabController.zoomActive(action); }
      }
    });
    bw.on?.('app-command', (event, cmd) => {
      if (this.stealthCover) return;
      if (cmd === 'browser-backward') { event.preventDefault?.(); this.tabController.goBack(); }
      else if (cmd === 'browser-forward') { event.preventDefault?.(); this.tabController.goForward(); }
    });
    bw.on?.('focus', () => {
      this.active = true; this.hasBeenFocused = true; this.hiddenToTray = false;
      this.syncStealthFocusGuard(); this.syncTitleBarOverlay();
      if (this.stealthCover && this.stealthCoverView && !this.stealthCoverView.webContents?.isDestroyed?.()) {
        try { this.stealthCoverView.webContents.focus?.(); } catch {}
      }
      this.emitState();
    });
    bw.on?.('blur', () => {
      this.active = false; this.syncTitleBarOverlay();
      if (this.stealthEnabled && !this.stealthCover && !this.closed && !this.isQuitting() && !bw.isFocused?.()) {
        this.enterStealthCover('blur');
        return;
      }
      this.emitState();
    });
    bw.on?.('minimize', (event) => {
      if (this.closed || this.isQuitting()) return;
      if (this.onHideToTray) { event?.preventDefault?.(); this.hideToTray('minimize'); }
      else if (this.stealthEnabled && !this.stealthCover) this.enterStealthCover('minimize');
    });
    bw.on?.('hide', () => { if (!this.closed && !this.isQuitting() && this.stealthEnabled && !this.stealthCover) this.enterStealthCover('hide'); });
    bw.on?.('show', () => {
      if (!this.closed && !this.revealInFlight && this.stealthEnabled && bw.getOpacity?.() < 1) this.revealAfterPaint();
    });
    bw.on?.('maximize', () => { this.maximized = true; this.emitState(); });
    bw.on?.('unmaximize', () => { this.maximized = false; this.emitState(); });
    bw.on?.('enter-full-screen', () => { this.fullscreen = true; this.emitState(); });
    bw.on?.('leave-full-screen', () => { this.fullscreen = false; this.emitState(); });
    bw.on?.('resize', () => {
      this.shellViewport = this.measureShellViewport();
      if (this.stealthCover) {
        this.updateStealthCoverBounds();
      } else {
        // Preserve x and y (never clobber vertical sidebar x to 0!)
        const x = clamp(this.viewport.x, 0, Math.max(0, this.shellViewport.width - 1));
        const y = clamp(this.viewport.y, 0, Math.max(0, this.shellViewport.height - 1));
        this.setViewport({ x, y, width: Math.max(1, this.shellViewport.width - x), height: Math.max(1, this.shellViewport.height - y) });
      }
      this.overlayController?.updateViewport?.();
    });
    bw.on?.('closed', () => {
      if (this.closed) return;
      this.closed = true;
      this.stopStealthTimers();
      this.destroyStealthCoverView();
      if (!this.closeSnapshot && !this.privateMode) this.closeSnapshot = this.captureCloseSnapshot();
      this.permissionManager?.clearOwner?.(this.id);
      this.overlayController?.destroy?.();
      this.tabController.destroyAll();
      this.onClosed(this);
    });
    bw.on?.('close', (event) => {
      if (!this.closed && !this.closeRequested && !this.isQuitting() && this.onHideToTray) {
        event?.preventDefault?.();
        this.hideToTray('close');
        return;
      }
      if (!this.closed && !this.privateMode && !this.closeSnapshot) this.closeSnapshot = this.captureCloseSnapshot();
      this.onTabStateSaved?.(null, null);
      this.permissionManager?.clearOwner?.(this.id);
    });

    if (this.stealthEnabled) {
      if (opts.startInStealthCover) this.enterStealthCover('startup');
      this.syncStealthFocusGuard();
    }
    this.syncTitleBarOverlay();
  }

  get shellWebContents() {
    if (this.closed || this.browserWindow?.isDestroyed?.()) return null;
    try { const wc = this.browserWindow.webContents; return wc?.isDestroyed?.() ? null : wc; } catch { return null; }
  }

  measureShellViewport() {
    const fb = this.shellViewport || { width: 1280, height: 800 };
    const sz = this.browserWindow.getContentSize?.() || [];
    return { x: 0, y: 0, width: Math.max(1, finiteInt(sz[0], fb.width)), height: Math.max(1, finiteInt(sz[1], fb.height)) };
  }

  focusShell() {
    const wc = this.shellWebContents;
    if (!wc) return false;
    try { wc.focus?.(); } catch { return false; }
    this.focusTarget = 'shell';
    return true;
  }

  focusRemote(tab = this.tabController?.getActive()) {
    if (!tab?.view?.webContents) return false;
    try { tab.view.webContents.focus?.(); } catch { return false; }
    this.focusTarget = 'remote';
    return true;
  }

  ownsSender(sender) {
    if (!sender || this.closed) return false;
    const wc = this.shellWebContents;
    return Boolean((wc && (sender === wc || sender.id === wc.id)) || this.overlayController?.ownsWebContents?.(sender));
  }
  ownsTab(id) { return this.tabController.has(id); }
  ownsWebContents(wc) {
    return this.tabController.ownsWebContents(wc)
      || this.overlayController?.ownsWebContents?.(wc) === true
      || Boolean(this.stealthCoverView && this.stealthCoverView.webContents === wc);
  }
  checkWatchdog() { return this.tabController?.checkWatchdog?.(); }

  getState() {
    const external = this.stateProvider(this) || {};
    const tabState = this.tabController.getState();
    return {
      ...tabState,
      ...external,
      windowId: this.id,
      windowName: this.windowName,
      mode: this.mode,
      privateMode: this.privateMode,
      incognito: this.privateMode,
      active: this.active,
      maximized: this.maximized,
      fullscreen: this.fullscreen,
      htmlFullscreen: this.htmlFullscreen,
      stealthCover: this.stealthCover,
      stealthDark: this.stealthDark,
      sidePanelOpen: this.sidePanelOpen,
      sidePanelView: this.sidePanelView,
      overlay: this.overlayController?.getState?.() || { open: false },
      tabLayout: this.tabController.tabLayout,
      closedTabs: tabState.recentlyClosed || [],
    };
  }

  // ── Stealth Cover Lifecycle (Root-Cause Fixed!) ─────────────────────────
  syncStealthFocusGuard() {
    const guard = this.stealthEnabled && !this.closed && !this.stealthCover && !this.hiddenToTray && !this.isQuitting();
    if (!guard) {
      if (this.stealthFocusGuardTimer) { clearInterval(this.stealthFocusGuardTimer); this.stealthFocusGuardTimer = null; }
      return;
    }
    if (this.stealthFocusGuardTimer) return;
    this.stealthFocusGuardTimer = setInterval(() => {
      if (this.closed || this.stealthCover || this.isQuitting() || !this.hasBeenFocused) return;
      const vis = this.browserWindow.isVisible?.() ?? true;
      const foc = this.browserWindow.isFocused?.() ?? true;
      if (vis && !foc) this.enterStealthCover('not-on-top');
    }, STEALTH_FOCUS_GUARD_MS);
    this.stealthFocusGuardTimer.unref?.();
  }

  stopStealthTimers() {
    if (this.stealthFocusGuardTimer) { clearInterval(this.stealthFocusGuardTimer); this.stealthFocusGuardTimer = null; }
    if (this.stealthPrewarmTimer) { clearTimeout(this.stealthPrewarmTimer); this.stealthPrewarmTimer = null; }
    if (this.stealthSettleTimer) { clearTimeout(this.stealthSettleTimer); this.stealthSettleTimer = null; }
    this.cancelPendingReveal();
  }

  cancelPendingReveal() {
    this.revealGeneration += 1;
    this.revealInFlight = false;
    if (this.revealTimer) { clearTimeout(this.revealTimer); this.revealTimer = null; }
  }

  scheduleStealthPrewarm(delayMs = STEALTH_PREWARM_DELAY_MS) {
    if (!this.stealthEnabled || this.closed || this.stealthCoverView || this.stealthPrewarmTimer) return false;
    this.stealthPrewarmTimer = setTimeout(() => {
      this.stealthPrewarmTimer = null;
      if (!this.closed && !this.stealthCoverView) this.ensureStealthCoverView();
    }, Math.max(0, Number(delayMs) || 0));
    this.stealthPrewarmTimer.unref?.();
    return true;
  }

  ensureStealthCoverView() {
    if (this.closed) return null;
    if (this.stealthCoverView && !this.stealthCoverView.webContents?.isDestroyed?.()) return this.stealthCoverView;
    const view = this.viewFactory({ stealthCover: true });
    if (!view) return null;
    this.stealthCoverView = view;
    this.stealthCoverAttached = false;
    try { view.setVisible?.(false); } catch {}
    const wc = view.webContents;
    wc?.on?.('before-input-event', (event, input = {}) => {
      if (this.stealthEnabled && isStealthToggleInput(input)) {
        event.preventDefault?.();
        this.toggleStealthCover('shortcut');
      }
    });
    wc?.setWindowOpenHandler?.((details) => this.onStealthWindowOpen?.(this, details, view) || { action: 'deny' });
    try { Promise.resolve(wc?.loadURL?.(this.stealthCoverUrl)).catch(() => {}); } catch {}
    return view;
  }

  destroyStealthCoverView() {
    const view = this.stealthCoverView;
    this.stealthCoverView = null;
    this.stealthCoverAttached = false;
    if (!view) return;
    try { this.browserWindow.contentView?.removeChildView?.(view); } catch {}
    try { view.setVisible?.(false); } catch {}
    try { if (!view.webContents?.isDestroyed?.()) { view.webContents?.close?.(); view.webContents?.destroy?.(); } } catch {}
  }

  stealthCoverBounds() {
    this.shellViewport = this.measureShellViewport();
    const topBar = Math.min(STEALTH_BAR_HEIGHT, Math.max(0, this.shellViewport.height - 1));
    return { x: 0, y: topBar, width: Math.max(1, this.shellViewport.width), height: Math.max(1, this.shellViewport.height - topBar) };
  }

  syncTitleBarOverlay() {
    if (this.closed || this.browserWindow?.isDestroyed?.() || typeof this.browserWindow?.setTitleBarOverlay !== 'function') return false;
    const dark = this.stealthCover
      ? (typeof this.stealthDark === 'boolean' ? this.stealthDark : (this.privateMode || Boolean(this.isDarkTheme())))
      : (this.privateMode || Boolean(this.isDarkTheme()));
    const opts = titleBarOverlayOptions({ stealthCover: this.stealthCover, dark, active: this.active });
    const key = `${opts.color}|${opts.symbolColor}|${opts.height}`;
    if (key === this.lastTitleBarOverlayKey) return true;
    try { this.browserWindow.setTitleBarOverlay(opts); this.lastTitleBarOverlayKey = key; return true; } catch { return false; }
  }

  setStealthDark(dark) {
    const next = typeof dark === 'boolean' ? dark : null;
    if (next === this.stealthDark) return false;
    this.stealthDark = next;
    this.syncTitleBarOverlay();
    this.emitState({ immediate: true });
    return true;
  }

  updateStealthCoverBounds() {
    if (!this.stealthCoverView || this.closed) return null;
    const bounds = this.stealthCoverBounds();
    try { this.stealthCoverView.setBounds?.(bounds); } catch {}
    return bounds;
  }

  mountStealthCoverTopmost() {
    const view = this.ensureStealthCoverView();
    if (!view) return null;
    const children = this.browserWindow.contentView?.children;
    if (!this.stealthCoverAttached || !Array.isArray(children) || children.at(-1) !== view) {
      try { this.browserWindow.contentView?.addChildView?.(view); this.stealthCoverAttached = true; } catch {}
    }
    this.updateStealthCoverBounds();
    try { view.setVisible?.(true); } catch {}
    try { view.webContents?.invalidate?.(); } catch {}
    return view;
  }

  enterStealthCover(_reason = 'manual') {
    if (this.closed) return false;
    if (this.stealthSettleTimer) { clearTimeout(this.stealthSettleTimer); this.stealthSettleTimer = null; }
    this.stealthCover = true;
    this.syncStealthFocusGuard();
    this.syncTitleBarOverlay();
    try { this.overlayController?.dismiss?.(); } catch {}
    this.tabController.setViewsSuppressed(true);
    const view = this.mountStealthCoverTopmost();
    if (view && this.browserWindow.isFocused?.()) { try { view.webContents?.focus?.(); } catch {} }
    try { this.browserWindow.setTitle?.('ChatGPT'); } catch {}
    this.emitState({ immediate: true });
    return true;
  }

  exitStealthCover(_reason = 'shortcut') {
    if (this.closed || !this.stealthCover) return false;
    this.stealthCover = false;
    if (this.htmlFullscreen && !this.browserWindow.isFullScreen?.()) this.htmlFullscreen = false;
    this.syncStealthFocusGuard();
    this.syncTitleBarOverlay();

    // Completely detach & hide stealthCoverView from contentView so it can NEVER occlude
    // or intercept browser chrome (its WebContents stays alive in memory for 0ms re-attach!).
    if (this.stealthCoverView) {
      try { this.stealthCoverView.setVisible?.(false); } catch {}
      try { this.browserWindow.contentView?.removeChildView?.(this.stealthCoverView); } catch {}
      this.stealthCoverAttached = false;
    }

    // Push state & invalidate shell FIRST so Helium chrome exits stealth-cover immediately
    this.emitState({ immediate: true });
    try { this.shellWebContents?.invalidate?.(); } catch {}

    // Restore exact browser viewport (preserving vertical sidebar x and topbar y, NEVER full-screen y=0!)
    this.shellViewport = this.measureShellViewport();
    const isOsFs = Boolean(this.browserWindow.isFullScreen?.());
    const minY = (isOsFs || this.zenMode) ? 0 : Math.min(REMOTE_VIEWPORT_MIN_Y, Math.max(0, this.shellViewport.height - 1));
    const saved = this.lastBrowserViewport || this.viewport;
    const restoredX = clamp(finiteInt(saved?.x, 0), 0, Math.max(0, this.shellViewport.width - 1));
    const restoredY = clamp(finiteInt(saved?.y, BROWSER_TITLEBAR_HEIGHT), minY, Math.max(minY, this.shellViewport.height - 1));
    this.viewport = {
      x: restoredX,
      y: restoredY,
      width: Math.max(1, Math.min(finiteInt(saved?.width, this.shellViewport.width - restoredX), this.shellViewport.width - restoredX)),
      height: Math.max(1, this.shellViewport.height - restoredY),
    };
    this.tabController.setViewsSuppressed(false);
    this.tabController.setViewport(this.viewport);
    if (this.secondaryViewport) this.tabController.setSecondaryViewport?.(this.secondaryViewport);

    if (this.tabController.visiblePage === 'browser') {
      const active = this.tabController.getActive();
      if (active) {
        this.tabController.bringViewToFront(active);
        this.tabController.updateViewBounds(true);
        try { active.view?.setVisible?.(true); } catch {}
        try { active.view?.webContents?.invalidate?.(); } catch {}
        this.focusRemote(active);
      } else {
        this.focusShell();
      }
    } else {
      this.focusShell();
    }

    // Post-WCO-settle repaint & bounds verification so a single Ctrl+Alt / Ctrl+Win always shows complete chrome
    if (this.stealthSettleTimer) clearTimeout(this.stealthSettleTimer);
    this.stealthSettleTimer = setTimeout(() => {
      this.stealthSettleTimer = null;
      if (this.closed || this.stealthCover) return;
      try { this.shellWebContents?.invalidate?.(); } catch {}
      this.tabController.updateViewBounds(true);
      const active = this.tabController.getActive();
      if (this.tabController.visiblePage === 'browser' && active?.view) {
        try { active.view.webContents?.invalidate?.(); } catch {}
      }
    }, 24);
    this.stealthSettleTimer.unref?.();
    return true;
  }

  toggleStealthCover(reason = 'shortcut') {
    if (!this.stealthEnabled || this.closed) return false;
    return this.stealthCover ? this.exitStealthCover(reason) : this.enterStealthCover(reason);
  }

  hideToTray(reason = 'minimize') {
    if (this.closed) return false;
    this.cancelPendingReveal();
    if (this.stealthEnabled) {
      try { this.browserWindow.setOpacity?.(0); } catch {}
      if (!this.stealthCover) this.enterStealthCover('tray');
    }
    this.hiddenToTray = true;
    this.syncStealthFocusGuard();
    if (this.onHideToTray) this.onHideToTray(this, reason);
    else { try { this.browserWindow.hide?.(); } catch {} }
    this.emitState({ immediate: true });
    return true;
  }

  prepareForTrayReveal() {
    if (this.closed) return false;
    this.cancelPendingReveal();
    if (!this.stealthEnabled) return true;
    try { this.browserWindow.setOpacity?.(STEALTH_MASK_OPACITY); } catch {}
    if (!this.stealthCover) this.enterStealthCover('tray-restore');
    else {
      this.tabController.setViewsSuppressed(true);
      this.mountStealthCoverTopmost();
      this.emitState({ immediate: true });
    }
    this.revealInFlight = true;
    return true;
  }

  revealAfterPaint() {
    if (this.closed) return false;
    if (!this.stealthEnabled || typeof this.browserWindow.setOpacity !== 'function') { this.revealInFlight = false; return true; }
    const gen = ++this.revealGeneration;
    this.revealInFlight = true;
    try { if (this.browserWindow.getOpacity?.() === 0) this.browserWindow.setOpacity(STEALTH_MASK_OPACITY); } catch {}
    const finish = () => {
      if (gen !== this.revealGeneration) return;
      if (this.revealTimer) { clearTimeout(this.revealTimer); this.revealTimer = null; }
      this.revealInFlight = false;
      if (this.closed || this.hiddenToTray || this.browserWindow?.isDestroyed?.()) return;
      try { this.browserWindow.setOpacity(1); } catch {}
      if (this.stealthCover && this.stealthCoverView && !this.stealthCoverView.webContents?.isDestroyed?.()) {
        try { this.stealthCoverView.webContents.invalidate?.(); } catch {}
        if (this.browserWindow.isFocused?.()) { try { this.stealthCoverView.webContents.focus?.(); } catch {} }
      }
    };
    this.revealTimer = setTimeout(finish, 90);
    this.revealTimer.unref?.();
    const coverWc = this.stealthCoverView?.webContents;
    try { coverWc?.invalidate?.(); } catch {}
    const targetWc = (coverWc && !coverWc.isDestroyed?.() && typeof coverWc.executeJavaScript === 'function') ? coverWc : this.shellWebContents;
    if (!targetWc || targetWc.isDestroyed?.() || typeof targetWc.executeJavaScript !== 'function') { finish(); return true; }
    try { Promise.resolve(targetWc.executeJavaScript('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))', false)).then(finish, finish); } catch { finish(); }
    return true;
  }

  captureCloseSnapshot() {
    if (this.privateMode) return null;
    const snap = this.tabController.getRestoreSnapshot?.();
    return snap?.tabs?.length ? { ...snap, closedAt: new Date().toISOString() } : null;
  }

  applySettings(settings = {}) {
    const tabs = settings.tabs || {}, beh = settings.behavior || {}, perf = settings.performance || {}, app = settings.appearance || {};
    this.zenMode = Boolean(app.zen);
    const sleepMs = perf.memorySaver === false ? 0 : (perf.memorySaverMode === 'maximum' ? 60000 : perf.memorySaverMode === 'moderate' ? 300000 : 180000);
    this.tabController.setTabSettings({
      closeWindowWithLastTab: tabs.closeWindowWithLastTab,
      restoreRecentlyClosedLimit: tabs.restoreRecentlyClosedLimit,
      newTabNextToActive: Boolean(beh.newTabNextToActive),
      sleepIdleMs: sleepMs,
    });
    if ((tabs.layout === 'horizontal' || tabs.layout === 'vertical') && tabs.layout !== this.tabController.tabLayout) {
      this.tabController.setLayout(tabs.layout);
    }
    this.syncTitleBarOverlay();
    return this.tabController.getState();
  }

  emitState(options = undefined) { this.onState(this, options); }
  createTab(url = '', activate = true, options = {}) { return this.tabController.createTab(url, activate, options); }
  duplicateTab(id, activate = true) { return this.tabController.duplicateTab(id, activate); }
  showHomeInActiveTab() { return this.tabController.showHomeInActiveTab(); }
  activateTab(id) { return this.tabController.activateTab(id); }
  closeTab(id) { return this.tabController.closeTab(id); }
  restoreRecentlyClosed() { return this.tabController.restoreRecentlyClosed(); }
  restoreClosedTab(id) { return this.tabController.restoreClosedTab?.(id) || false; }
  createGroup(options) { return this.tabController.createGroup(options); }
  updateGroup(id, patch) { return this.tabController.updateGroup(id, patch); }
  setGroupCollapsed(id, collapsed) { return this.tabController.setGroupCollapsed(id, collapsed); }
  deleteGroup(id) { return this.tabController.deleteGroup(id); }
  navigate(rawInput) { return this.tabController.navigateActive(rawInput); }

  showPage(page) {
    const pages = new Set(['home', 'favorites', 'history', 'downloads', 'settings', 'extensions', 'split-view-new-tab', 'browser']);
    const selected = pages.has(page) ? page : 'home';
    if (selected === 'browser') this.tabController.showActiveBrowser();
    else return this.tabController.showLocalPage(selected);
    return true;
  }

  setOverlayVisible(visible) {
    if (!visible && this.findOverlayOpen) this.findOverlayOpen = false;
    this.tabController.setOverlayVisible(Boolean(visible) && !this.findOverlayOpen);
    if (visible || this.tabController.visiblePage !== 'browser') this.focusShell();
    return true;
  }

  setFindOverlayOpen(visible) { this.findOverlayOpen = Boolean(visible); return this.findOverlayOpen; }

  setViewport(bounds) {
    if (!bounds || typeof bounds !== 'object') return this.viewport;
    if (Number.isSafeInteger(bounds.version) && bounds.version >= 0 && bounds.version < this.viewportVersion) {
      return { accepted: false, stale: true, version: bounds.version };
    }
    this.shellViewport = this.measureShellViewport();
    const maxW = this.shellViewport.width, maxH = this.shellViewport.height;
    const width = clamp(finiteInt(bounds.width, this.viewport.width), 1, maxW);
    const x = clamp(finiteInt(bounds.x, this.viewport.x), 0, Math.max(0, maxW - width));
    const chromeHidden = Boolean(this.browserWindow?.isFullScreen?.() || this.zenMode);
    const minY = chromeHidden ? 0 : Math.min(REMOTE_VIEWPORT_MIN_Y, Math.max(0, maxH - 1));
    const y = clamp(finiteInt(bounds.y, this.viewport.y), minY, Math.max(minY, maxH - 1));
    const height = clamp(finiteInt(bounds.height, this.viewport.height), 1, Math.max(1, maxH - y));
    this.viewport = { x, y, width, height };
    if (!chromeHidden && !this.htmlFullscreen) this.lastBrowserViewport = { ...this.viewport };

    if (bounds.secondary && typeof bounds.secondary === 'object') {
      const sw = clamp(finiteInt(bounds.secondary.width, 1), 1, maxW);
      const sx = clamp(finiteInt(bounds.secondary.x, 0), 0, Math.max(0, maxW - sw));
      const sy = clamp(finiteInt(bounds.secondary.y, y), minY, Math.max(minY, maxH - 1));
      const sh = clamp(finiteInt(bounds.secondary.height, 1), 1, Math.max(1, maxH - sy));
      this.secondaryViewport = { x: sx, y: sy, width: sw, height: sh };
    } else if ('secondary' in bounds) {
      this.secondaryViewport = null;
    }

    if (this.stealthCover) { this.updateStealthCoverBounds(); return this.stealthCoverBounds(); }
    if (this.htmlFullscreen) {
      this.tabController.viewport = { ...this.shellViewport };
      this.tabController.updateViewBounds();
    } else {
      this.tabController.setViewport(this.viewport, this.secondaryViewport);
    }
    if (Number.isSafeInteger(bounds.version) && bounds.version >= 0) {
      this.viewportVersion = bounds.version;
      return { accepted: true, version: bounds.version, stable: bounds.stable === true };
    }
    return this.viewport;
  }

  focusAddress() { this.shellWebContents?.send?.('shell:focus-address'); return true; }
  minimize() {
    if (this.onHideToTray && !this.closed && !this.isQuitting()) return this.hideToTray('minimize');
    this.browserWindow.minimize?.(); return true;
  }
  toggleMaximize() {
    if (this.maximized) { this.browserWindow.unmaximize?.(); this.maximized = false; }
    else { this.browserWindow.maximize?.(); this.maximized = true; }
    return true;
  }
  toggleFullscreen() { this.fullscreen = !this.fullscreen; this.browserWindow.setFullScreen?.(this.fullscreen); return true; }

  finalizeClose() {
    if (this.closed || this.closeRequested) return false;
    this.closeRequested = true;
    this.stopStealthTimers();
    this.destroyStealthCoverView();
    if (!this.privateMode) { this.closeSnapshot = this.captureCloseSnapshot(); this.onTabStateSaved?.(null, null); }
    this.permissionManager?.clearOwner?.(this.id);
    this.overlayController?.dismiss?.();
    this.tabController.destroyAll();
    this.browserWindow.close?.();
    return true;
  }

  close() {
    if (this.closed) return false;
    if (this.onHideToTray && !this.isQuitting()) return this.hideToTray('close');
    if (this.privateMode && typeof this.onPrivateClose === 'function') return this.onPrivateClose(this);
    if (!this.privateMode && typeof this.onNormalClose === 'function') return this.onNormalClose(this);
    return this.finalizeClose();
  }
}

module.exports = {
  WindowController,
  STEALTH_BAR_HEIGHT,
  BROWSER_TITLEBAR_HEIGHT,
  STEALTH_COVER_URL,
  titleBarOverlayOptions,
  isStealthToggleInput,
  isStealthUnlockInput,
};
