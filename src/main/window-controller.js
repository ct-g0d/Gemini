const { TabController, primaryModifierPressed, zoomActionForInput } = require('./tab-controller.js');

const REMOTE_VIEWPORT_MIN_Y = 87;
const STEALTH_BAR_HEIGHT = 32;
const STEALTH_COVER_URL = 'https://chatgpt.com/';
const STEALTH_FOCUS_GUARD_INTERVAL_MS = 500;
const STEALTH_PREWARM_DELAY_MS = 1500;
// Non-zero 1/255 alpha keeps the window invisible to the eye while preventing
// Windows Chromium's occlusion tracker from throttling compositor frames.
const STEALTH_MASK_OPACITY = 0.005;

function isStealthToggleInput(input = {}) {
  if (!input || input.type !== 'keyDown' || input.isAutoRepeat) return false;
  const key = String(input.key || '');
  const code = String(input.code || '');
  if (key === 'AltGraph') return false;
  const ctrl = Boolean(input.control);
  const alt = Boolean(input.alt);
  const meta = Boolean(input.meta);
  const isCtrlKey = key === 'Control' || code === 'ControlLeft' || code === 'ControlRight';
  const isAltKey = key === 'Alt' || code === 'AltLeft' || code === 'AltRight';
  const isMetaKey = key === 'Meta' || code === 'MetaLeft' || code === 'MetaRight';
  const isFnKey = key === 'Fn' || code === 'Fn';
  if (ctrl && (isAltKey || isMetaKey || isFnKey)) return true;
  if ((alt || meta) && isCtrlKey) return true;
  return false;
}
const isStealthUnlockInput = isStealthToggleInput;

const STEALTH_ARM_BLUR_SCRIPT = `(() => {
  try {
    const id = '__gpt_stealth_blur_veil__';
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement('div');
      el.id = id;
      const host = document.documentElement || document.body;
      if (!host) return false;
      host.appendChild(el);
    }
    if (el.__stealthCleanup) { clearTimeout(el.__stealthCleanup); el.__stealthCleanup = null; }
    if (el.__stealthAnim) { try { el.__stealthAnim.cancel(); } catch {} el.__stealthAnim = null; }
    const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    el.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:2147483647', 'pointer-events:none',
      'backdrop-filter:blur(11px)', '-webkit-backdrop-filter:blur(11px)',
      'background:' + (dark ? 'rgba(33,33,33,0.14)' : 'rgba(255,255,255,0.14)'),
      'opacity:1', 'will-change:opacity'
    ].join(';');
    return true;
  } catch { return false; }
})();`;

const STEALTH_RELEASE_BLUR_SCRIPT = `(() => {
  try {
    const id = '__gpt_stealth_blur_veil__';
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement('div');
      el.id = id;
      const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      el.style.cssText = [
        'position:fixed', 'inset:0', 'z-index:2147483647', 'pointer-events:none',
        'backdrop-filter:blur(11px)', '-webkit-backdrop-filter:blur(11px)',
        'background:' + (dark ? 'rgba(33,33,33,0.14)' : 'rgba(255,255,255,0.14)'),
        'opacity:1', 'will-change:opacity'
      ].join(';');
      const host = document.documentElement || document.body;
      if (!host) return false;
      host.appendChild(el);
    }
    if (el.__stealthCleanup) { clearTimeout(el.__stealthCleanup); el.__stealthCleanup = null; }
    if (el.__stealthAnim) { try { el.__stealthAnim.cancel(); } catch {} el.__stealthAnim = null; }
    const remove = () => { try { el.remove(); } catch {} };
    if (typeof el.animate === 'function') {
      const anim = el.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 95,
        easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
        fill: 'forwards',
      });
      el.__stealthAnim = anim;
      anim.onfinish = remove;
      anim.oncancel = remove;
    } else {
      el.style.transition = 'opacity 95ms cubic-bezier(0.16, 1, 0.3, 1)';
      el.style.opacity = '0';
    }
    el.__stealthCleanup = setTimeout(remove, 140);
    return true;
  } catch { return false; }
})();`;

const STEALTH_CLEAR_BLUR_SCRIPT = `(() => {
  try {
    const el = document.getElementById('__gpt_stealth_blur_veil__');
    if (el) {
      if (el.__stealthCleanup) clearTimeout(el.__stealthCleanup);
      if (el.__stealthAnim) { try { el.__stealthAnim.cancel(); } catch {} }
      el.remove();
    }
  } catch {}
})();`;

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
    stealthEnabled = false,
    startInStealthCover = false,
    stealthCoverUrl = STEALTH_COVER_URL,
    onHideToTray = null,
    isQuitting = () => false,
    onStealthWindowOpen = null,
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
    this.stealthEnabled = Boolean(stealthEnabled);
    this.stealthCoverUrl = typeof stealthCoverUrl === 'string' && stealthCoverUrl.trim() ? stealthCoverUrl.trim() : STEALTH_COVER_URL;
    this.onHideToTray = typeof onHideToTray === 'function' ? onHideToTray : null;
    this.isQuitting = typeof isQuitting === 'function' ? isQuitting : () => false;
    this.onStealthWindowOpen = typeof onStealthWindowOpen === 'function' ? onStealthWindowOpen : null;
    this.stealthCover = false;
    this.stealthCoverView = null;
    this.stealthCoverAttached = false;
    this.prearmedBrowserTab = null;
    this.stealthFocusGuardTimer = null;
    this.stealthPrewarmTimer = null;
    this.hasBeenFocused = Boolean(browserWindow.isFocused?.());
    this.hiddenToTray = false;
    this.revealGeneration = 0;
    this.revealTimer = null;
    this.revealInFlight = false;
    this.viewFactory = viewFactory;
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
        const onBeforeInput = (event, input = {}) => {
          if (this.stealthEnabled && isStealthToggleInput(input)) {
            event.preventDefault?.();
            this.toggleStealthCover('shortcut');
          }
        };
        const onDidFinishLoad = () => {
          if (this.stealthCover && this.tabs.getActive()?.view === view) {
            this.armStealthBlur(view);
            this.prearmedBrowserTab = this.tabs.getActive();
          }
        };
        view.webContents.on('enter-html-full-screen', onEnterHtmlFullscreen);
        view.webContents.on('leave-html-full-screen', onLeaveHtmlFullscreen);
        view.webContents.on('before-input-event', onBeforeInput);
        view.webContents.on('did-finish-load', onDidFinishLoad);
        view.__geminiCleanup = () => {
          view.webContents.removeListener?.('enter-html-full-screen', onEnterHtmlFullscreen);
          view.webContents.removeListener?.('leave-html-full-screen', onLeaveHtmlFullscreen);
          view.webContents.removeListener?.('before-input-event', onBeforeInput);
          view.webContents.removeListener?.('did-finish-load', onDidFinishLoad);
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
      if (this.stealthEnabled && isStealthToggleInput(input)) {
        event.preventDefault?.();
        this.toggleStealthCover('shortcut');
        return;
      }
      if (input.type !== 'keyDown') return;
      if (!primaryModifierPressed(input)) return;
      const action = zoomActionForInput(input);
      if (!action) return;
      event.preventDefault?.();
      this.tabController.zoomActive(action);
    });
    browserWindow.on?.('app-command', (event, cmd) => {
      if (this.stealthCover) return;
      if (cmd === 'browser-backward') {
        event.preventDefault?.();
        this.tabController.goBack();
      } else if (cmd === 'browser-forward') {
        event.preventDefault?.();
        this.tabController.goForward();
      }
    });
    browserWindow.on?.('focus', () => {
      this.active = true;
      this.hasBeenFocused = true;
      this.hiddenToTray = false;
      this.syncStealthFocusGuard();
      if (this.stealthCover && this.stealthCoverView && !this.stealthCoverView.webContents?.isDestroyed?.()) {
        try { this.stealthCoverView.webContents.focus?.(); } catch {}
      }
      this.emitState();
    });
    browserWindow.on?.('blur', () => {
      this.active = false;
      if (this.stealthEnabled && !this.stealthCover && !this.closed && !this.isQuitting() && !browserWindow.isFocused?.()) {
        this.enterStealthCover('blur', { animate: true });
        return;
      }
      this.emitState();
    });
    browserWindow.on?.('minimize', (event) => {
      if (this.closed || this.isQuitting()) return;
      if (this.onHideToTray) {
        event?.preventDefault?.();
        this.hideToTray('minimize');
      } else if (this.stealthEnabled && !this.stealthCover) {
        this.enterStealthCover('minimize', { animate: false });
      }
    });
    browserWindow.on?.('hide', () => {
      if (this.closed || this.isQuitting()) return;
      if (this.stealthEnabled && !this.stealthCover) {
        this.enterStealthCover('hide', { animate: false });
      }
    });
    browserWindow.on?.('show', () => {
      if (this.closed || this.revealInFlight) return;
      if (this.stealthEnabled && typeof browserWindow.getOpacity === 'function' && browserWindow.getOpacity() < 1) {
        this.revealAfterPaint();
      }
    });
    browserWindow.on?.('maximize', () => { this.maximized = true; this.emitState(); });
    browserWindow.on?.('unmaximize', () => { this.maximized = false; this.emitState(); });
    browserWindow.on?.('enter-full-screen', () => { this.fullscreen = true; this.emitState(); });
    browserWindow.on?.('leave-full-screen', () => { this.fullscreen = false; this.emitState(); });
    browserWindow.on?.('resize', () => {
      this.shellViewport = this.measureShellViewport();
      if (this.stealthCover) {
        this.updateStealthCoverBounds();
      } else {
        this.setViewport({ x: 0, y: this.viewport.y, width: this.shellViewport.width, height: Math.max(1, this.shellViewport.height - this.viewport.y) });
      }
      this.overlayController?.updateViewport?.();
    });
    browserWindow.on?.('closed', () => {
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
    browserWindow.on?.('close', (event) => {
      if (!this.closed && !this.closeRequested && !this.isQuitting() && this.onHideToTray) {
        event?.preventDefault?.();
        this.hideToTray('close');
        return;
      }
      if (!this.closed && !this.privateMode && !this.closeSnapshot) {
        this.closeSnapshot = this.captureCloseSnapshot();
      }
      this.onTabStateSaved?.(null, null);
      this.permissionManager?.clearOwner?.(this.id);
    });
    if (this.stealthEnabled) {
      if (startInStealthCover) {
        this.enterStealthCover('startup', { animate: false });
      }
      this.syncStealthFocusGuard();
    }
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
    return this.tabController.ownsWebContents(webContents)
      || this.overlayController?.ownsWebContents?.(webContents) === true
      || Boolean(this.stealthCoverView && this.stealthCoverView.webContents === webContents);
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
      stealthCover: this.stealthCover,
      overlay: this.overlayController?.getState?.() || { open: false },
      tabLayout: this.tabController.tabLayout,
    };
  }

  syncStealthFocusGuard() {
    const shouldGuard = this.stealthEnabled && !this.closed && !this.stealthCover && !this.hiddenToTray && !this.isQuitting();
    if (!shouldGuard) {
      if (this.stealthFocusGuardTimer) {
        clearInterval(this.stealthFocusGuardTimer);
        this.stealthFocusGuardTimer = null;
      }
      return;
    }
    if (this.stealthFocusGuardTimer) return;
    const browserWindow = this.browserWindow;
    this.stealthFocusGuardTimer = setInterval(() => {
      if (this.closed || this.stealthCover || this.isQuitting() || !this.hasBeenFocused) return;
      const visible = typeof browserWindow.isVisible === 'function' ? browserWindow.isVisible() : true;
      const focused = typeof browserWindow.isFocused === 'function' ? browserWindow.isFocused() : true;
      if (visible && !focused) {
        this.enterStealthCover('not-on-top', { animate: true });
      }
    }, STEALTH_FOCUS_GUARD_INTERVAL_MS);
    this.stealthFocusGuardTimer.unref?.();
  }

  stopStealthTimers() {
    if (this.stealthFocusGuardTimer) {
      clearInterval(this.stealthFocusGuardTimer);
      this.stealthFocusGuardTimer = null;
    }
    if (this.stealthPrewarmTimer) {
      clearTimeout(this.stealthPrewarmTimer);
      this.stealthPrewarmTimer = null;
    }
    this.cancelPendingReveal();
  }

  cancelPendingReveal() {
    this.revealGeneration += 1;
    this.revealInFlight = false;
    if (this.revealTimer) {
      clearTimeout(this.revealTimer);
      this.revealTimer = null;
    }
  }

  scheduleStealthPrewarm(delayMs = STEALTH_PREWARM_DELAY_MS) {
    if (!this.stealthEnabled || this.closed || this.stealthCoverView || this.stealthPrewarmTimer) return false;
    this.stealthPrewarmTimer = setTimeout(() => {
      this.stealthPrewarmTimer = null;
      if (this.closed || this.stealthCoverView) return;
      this.ensureStealthCoverView();
    }, Math.max(0, Number(delayMs) || 0));
    this.stealthPrewarmTimer.unref?.();
    return true;
  }

  ensureStealthCoverView() {
    if (this.closed) return null;
    if (this.stealthCoverView && !this.stealthCoverView.webContents?.isDestroyed?.()) {
      return this.stealthCoverView;
    }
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
    wc?.on?.('did-finish-load', () => {
      if (!this.stealthCover && !this.closed) {
        this.armStealthBlur(view);
      }
    });
    if (typeof wc?.setWindowOpenHandler === 'function') {
      wc.setWindowOpenHandler((details) => {
        if (typeof this.onStealthWindowOpen === 'function') {
          return this.onStealthWindowOpen(this, details, view);
        }
        return { action: 'deny' };
      });
    }
    try {
      const loadResult = wc?.loadURL?.(this.stealthCoverUrl);
      if (loadResult && typeof loadResult.catch === 'function') loadResult.catch(() => {});
    } catch {}
    return view;
  }

  destroyStealthCoverView() {
    const view = this.stealthCoverView;
    this.stealthCoverView = null;
    this.stealthCoverAttached = false;
    if (!view) return;
    try { this.browserWindow.contentView?.removeChildView?.(view); } catch {}
    try { view.setVisible?.(false); } catch {}
    try {
      if (!view.webContents?.isDestroyed?.()) {
        view.webContents?.close?.();
        view.webContents?.destroy?.();
      }
    } catch {}
  }

  stealthCoverBounds() {
    this.shellViewport = this.measureShellViewport();
    const y = Math.min(STEALTH_BAR_HEIGHT, Math.max(0, this.shellViewport.height - 1));
    return {
      x: 0,
      y,
      width: Math.max(1, this.shellViewport.width),
      height: Math.max(1, this.shellViewport.height - y),
    };
  }

  updateStealthCoverBounds() {
    if (!this.stealthCoverView || this.closed) return null;
    const bounds = this.stealthCoverBounds();
    try { this.stealthCoverView.setBounds?.(bounds); } catch {}
    return bounds;
  }

  runStealthBlurScript(view, script) {
    const wc = view?.webContents;
    if (!wc || wc.isDestroyed?.() || typeof wc.executeJavaScript !== 'function') return false;
    try {
      const promise = wc.executeJavaScript(script, false);
      if (promise && typeof promise.catch === 'function') promise.catch(() => {});
      return true;
    } catch {
      return false;
    }
  }

  armStealthBlur(view) {
    return this.runStealthBlurScript(view, STEALTH_ARM_BLUR_SCRIPT);
  }

  releaseStealthBlur(view) {
    return this.runStealthBlurScript(view, STEALTH_RELEASE_BLUR_SCRIPT);
  }

  clearStealthBlur(view) {
    return this.runStealthBlurScript(view, STEALTH_CLEAR_BLUR_SCRIPT);
  }

  enterStealthCover(reason = 'manual', { animate = true } = {}) {
    if (this.closed) return false;
    const wasStealth = this.stealthCover;
    const outgoingTab = !wasStealth && this.tabController.visiblePage === 'browser'
      ? this.tabController.getActive()
      : null;
    this.stealthCover = true;
    this.syncStealthFocusGuard();
    try { this.overlayController?.dismiss?.(); } catch {}
    this.tabController.setViewsSuppressed(true);
    if (outgoingTab?.view) {
      this.armStealthBlur(outgoingTab.view);
      this.prearmedBrowserTab = outgoingTab;
    }
    const view = this.ensureStealthCoverView();
    if (view) {
      const children = this.browserWindow.contentView?.children;
      const isTopmost = this.stealthCoverAttached && Array.isArray(children) && children.at(-1) === view;
      if (!isTopmost) {
        try {
          this.browserWindow.contentView?.addChildView?.(view);
          this.stealthCoverAttached = true;
        } catch {}
      }
      this.updateStealthCoverBounds();
      try { view.setVisible?.(true); } catch {}
      try { view.webContents?.invalidate?.(); } catch {}
      if (animate && !wasStealth) this.releaseStealthBlur(view);
      else this.clearStealthBlur(view);
      if (this.browserWindow.isFocused?.()) {
        try { view.webContents?.focus?.(); } catch {}
      }
    }
    try { this.browserWindow.setTitle?.('ChatGPT'); } catch {}
    this.emitState({ immediate: true });
    return true;
  }

  exitStealthCover(reason = 'shortcut', { animate = true } = {}) {
    if (this.closed || !this.stealthCover) return false;
    this.stealthCover = false;
    this.syncStealthFocusGuard();
    if (this.stealthCoverView) {
      // Keep the cover view attached (hidden only) so its compositor surface stays warm
      // with the pre-armed blur veil ready on frame 0 for the next switch.
      try { this.stealthCoverView.setVisible?.(false); } catch {}
      this.armStealthBlur(this.stealthCoverView);
    }
    this.tabController.setViewsSuppressed(false);
    this.shellViewport = this.measureShellViewport();
    const restoredY = Math.min(this.viewport.y, Math.max(0, this.shellViewport.height - 1));
    this.viewport = {
      x: 0,
      y: restoredY,
      width: Math.max(1, this.shellViewport.width),
      height: Math.max(1, this.shellViewport.height - restoredY),
    };
    this.tabController.setViewport(this.viewport);
    const prevPrearmed = this.prearmedBrowserTab;
    this.prearmedBrowserTab = null;
    if (this.tabController.visiblePage === 'browser') {
      const active = this.tabController.getActive();
      if (prevPrearmed && prevPrearmed !== active) this.clearStealthBlur(prevPrearmed.view);
      if (active) {
        this.tabController.bringViewToFront(active);
        this.tabController.updateViewBounds();
        try { active.view?.setVisible?.(true); } catch {}
        try { active.view?.webContents?.invalidate?.(); } catch {}
        if (animate) this.releaseStealthBlur(active.view);
        else this.clearStealthBlur(active.view);
        this.focusRemote(active);
      } else {
        this.focusShell();
      }
    } else {
      if (prevPrearmed) this.clearStealthBlur(prevPrearmed.view);
      this.focusShell();
    }
    this.emitState();
    return true;
  }

  toggleStealthCover(reason = 'shortcut') {
    if (!this.stealthEnabled || this.closed) return false;
    return this.stealthCover
      ? this.exitStealthCover(reason)
      : this.enterStealthCover(reason, { animate: true });
  }

  hideToTray(reason = 'minimize') {
    if (this.closed) return false;
    this.cancelPendingReveal();
    if (this.stealthEnabled) {
      // Mask the HWND before hiding so Windows DWM cannot flash a frozen
      // pre-hide webpage swapchain frame when the window is later shown.
      try { this.browserWindow.setOpacity?.(0); } catch {}
      if (!this.stealthCover) {
        this.enterStealthCover('tray', { animate: false });
      }
    }
    this.hiddenToTray = true;
    this.syncStealthFocusGuard();
    if (this.onHideToTray) {
      this.onHideToTray(this, reason);
    } else {
      try { this.browserWindow.hide?.(); } catch {}
    }
    this.emitState({ immediate: true });
    return true;
  }

  prepareForTrayReveal() {
    if (this.closed) return false;
    this.cancelPendingReveal();
    if (!this.stealthEnabled) return true;
    // Use 1/255 alpha before show() so DWM never flashes a frozen pre-hide
    // webpage swapchain frame while Chromium still composites at full 60Hz.
    try { this.browserWindow.setOpacity?.(STEALTH_MASK_OPACITY); } catch {}
    if (!this.stealthCover) {
      this.enterStealthCover('tray-restore', { animate: false });
    } else {
      this.tabController.setViewsSuppressed(true);
      const view = this.ensureStealthCoverView();
      if (view) {
        const children = this.browserWindow.contentView?.children;
        const isTopmost = this.stealthCoverAttached && Array.isArray(children) && children.at(-1) === view;
        if (!isTopmost) {
          try {
            this.browserWindow.contentView?.addChildView?.(view);
            this.stealthCoverAttached = true;
          } catch {}
        }
        this.updateStealthCoverBounds();
        try { view.setVisible?.(true); } catch {}
        this.clearStealthBlur(view);
        try { view.webContents?.invalidate?.(); } catch {}
      }
      this.emitState({ immediate: true });
    }
    this.revealInFlight = true;
    return true;
  }

  revealAfterPaint() {
    if (this.closed) return false;
    if (!this.stealthEnabled || typeof this.browserWindow.setOpacity !== 'function') {
      this.revealInFlight = false;
      return true;
    }
    const gen = ++this.revealGeneration;
    this.revealInFlight = true;
    // Ensure non-zero alpha if entered from an OS-initiated show event while at 0.
    try {
      if (typeof this.browserWindow.getOpacity === 'function' && this.browserWindow.getOpacity() === 0) {
        this.browserWindow.setOpacity(STEALTH_MASK_OPACITY);
      }
    } catch {}
    const finish = () => {
      if (gen !== this.revealGeneration) return;
      if (this.revealTimer) {
        clearTimeout(this.revealTimer);
        this.revealTimer = null;
      }
      this.revealInFlight = false;
      if (this.closed || this.hiddenToTray || this.browserWindow?.isDestroyed?.()) return;
      try { this.browserWindow.setOpacity(1); } catch {}
      if (this.stealthCover && this.stealthCoverView && !this.stealthCoverView.webContents?.isDestroyed?.()) {
        try { this.stealthCoverView.webContents.invalidate?.(); } catch {}
        if (this.browserWindow.isFocused?.()) {
          try { this.stealthCoverView.webContents.focus?.(); } catch {}
        }
      }
    };
    // Hard cap so a busy renderer can never trap the window invisible.
    this.revealTimer = setTimeout(finish, 90);
    this.revealTimer.unref?.();

    try { this.stealthCoverView?.webContents?.invalidate?.(); } catch {}
    const wc = this.shellWebContents;
    if (!wc || wc.isDestroyed?.() || typeof wc.executeJavaScript !== 'function') {
      finish();
      return true;
    }
    const script = `new Promise((resolve) => {
      const paint = () => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (document.body && document.body.classList.contains('stealth-cover')) paint();
      else requestAnimationFrame(paint);
    })`;
    try {
      Promise.resolve(wc.executeJavaScript(script, false)).then(finish, finish);
    } catch {
      finish();
    }
    return true;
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

  emitState(options = undefined) {
    this.onState(this, options);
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
    if (this.stealthCover) {
      this.updateStealthCoverBounds();
      return this.stealthCoverBounds();
    }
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
    if (this.onHideToTray && !this.closed && !this.isQuitting()) {
      return this.hideToTray('minimize');
    }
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
    this.stopStealthTimers();
    this.destroyStealthCoverView();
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
    if (this.onHideToTray && !this.isQuitting()) {
      return this.hideToTray('close');
    }
    if (this.privateMode && typeof this.onPrivateClose === 'function') return this.onPrivateClose(this);
    if (!this.privateMode && typeof this.onNormalClose === 'function') return this.onNormalClose(this);
    return this.finalizeClose();
  }
}

module.exports = { WindowController, STEALTH_BAR_HEIGHT, STEALTH_COVER_URL, isStealthToggleInput, isStealthUnlockInput };
