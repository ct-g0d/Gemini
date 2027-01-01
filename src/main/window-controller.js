'use strict';

const { TabController, CONTENT_CORNER_RADIUS, primaryModifierPressed, zoomActionForInput } = require('./tab-controller.js');
const { clamp, finiteInt } = require('./util.js');

const STEALTH_BAR_HEIGHT = 32;
const BROWSER_TITLEBAR_HEIGHT = 34;
const REMOTE_VIEWPORT_MIN_Y = 34;
const STEALTH_COVER_URL = 'https://chatgpt.com/';
const STEALTH_FOCUS_GUARD_MS = 2000;
const STEALTH_PREWARM_DELAY_MS = 1200;
const STEALTH_MASK_OPACITY = 0.005;
const WM_ACTIVATE = 0x0006;
const WM_ENABLE = 0x000A;
const WM_KEYDOWN = 0x0100;
const WM_KEYUP = 0x0101;
const WM_SYSKEYDOWN = 0x0104;
const WM_SYSKEYUP = 0x0105;
const VK_CONTROL = 0x11;
const VK_MENU = 0x12;
const VK_LWIN = 0x5B;
const VK_RWIN = 0x5C;
const NON_TYPING_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'NumLock', 'ScrollLock', 'Fn', 'FnLock', 'Hyper', 'Super', 'Symbol', 'SymbolLock', 'OS']);

function readWinParamU32(v) {
  return Buffer.isBuffer(v) && v.length >= 4 ? v.readUInt32LE(0) : (Number(v) >>> 0);
}
function isWinParamNonZero(v) {
  if (Buffer.isBuffer(v)) {
    for (let i = 0; i < v.length; i += 1) if (v[i] !== 0) return true;
    return false;
  }
  return Boolean(Number(v));
}

function isTypingKeyInput(input = {}) {
  if (!input || input.type !== 'keyDown') return false;
  const key = String(input.key || '');
  return Boolean(key) && !NON_TYPING_KEYS.has(key);
}

function titleBarOverlayOptions({ stealthCover = false, dark = false, active = true, stealthBg = null } = {}) {
  if (stealthCover) {
    const color = (typeof stealthBg === 'string' && /^#[0-9a-f]{6}$/i.test(stealthBg))
      ? stealthBg
      : (dark ? '#212121' : '#ffffff');
    return { color, symbolColor: dark ? '#ececec' : '#1f1f1f', height: STEALTH_BAR_HEIGHT };
  }
  if (dark) return { color: '#00000000', symbolColor: active ? '#efeff0' : '#8e929b', height: BROWSER_TITLEBAR_HEIGHT };
  return { color: '#00000000', symbolColor: active ? '#181a1d' : '#71757d', height: BROWSER_TITLEBAR_HEIGHT };
}

function isStealthToggleInput(input = {}) {
  if (!input || input.type !== 'keyDown' || input.isAutoRepeat) return false;
  const key = String(input.key || ''), code = String(input.code || '');
  if (key === 'AltGraph') return false;
  const ctrl = Boolean(input.control), alt = Boolean(input.alt), meta = Boolean(input.meta);
  const isCtrl = key === 'Control' || code === 'ControlLeft' || code === 'ControlRight';
  const isAlt = key === 'Alt' || code === 'AltLeft' || code === 'AltRight';
  const isMeta = key === 'Meta' || code === 'MetaLeft' || code === 'MetaRight';
  return (ctrl && (isAlt || isMeta || key === 'Fn' || code === 'Fn')) || ((alt || meta) && isCtrl);
}
const isStealthUnlockInput = isStealthToggleInput;

class WindowController {
  constructor(opts = {}) {
    if (!opts.id || !opts.browserWindow || typeof opts.viewFactory !== 'function') throw new Error('WindowController requires id, browserWindow, and viewFactory');
    const isPriv = opts.privateMode === true || opts.mode === 'private';
    Object.defineProperty(this, 'mode', { value: isPriv ? 'private' : 'normal', enumerable: true });
    Object.defineProperty(this, 'privateMode', { value: isPriv, enumerable: true });
    Object.assign(this, {
      id: opts.id, browserWindow: opts.browserWindow, overlayController: opts.overlayController || null, atmosphereOverlay: opts.atmosphereOverlay || null, screenModule: opts.screenModule || null,
      onState: opts.onState || (() => {}), onClosed: opts.onClosed || (() => {}), onPrivateClose: opts.onPrivateClose || null, onNormalClose: opts.onNormalClose || null,
      stateProvider: opts.stateProvider || (() => ({})), onTabStateSaved: opts.onTabStateSaved || (() => {}),
      stealthEnabled: Boolean(opts.stealthEnabled), stealthCoverUrl: opts.stealthCoverUrl?.trim?.() || STEALTH_COVER_URL,
      onHideToTray: typeof opts.onHideToTray === 'function' ? opts.onHideToTray : null,
      _canHideToTray: typeof opts.canHideToTray === 'function' ? opts.canHideToTray : null,
      isQuitting: typeof opts.isQuitting === 'function' ? opts.isQuitting : () => false,
      onStealthWindowOpen: typeof opts.onStealthWindowOpen === 'function' ? opts.onStealthWindowOpen : null, isDarkTheme: typeof opts.isDarkTheme === 'function' ? opts.isDarkTheme : () => false,
      isProxyReady: typeof opts.isProxyReady === 'function' ? opts.isProxyReady : () => true,
      whenProxyReady: typeof opts.whenProxyReady === 'function' ? opts.whenProxyReady : () => Promise.resolve(true),
      preconnect: typeof opts.preconnect === 'function' ? opts.preconnect : null,
      _isOwnedFocusActive: typeof opts.isOwnedFocusActive === 'function' ? opts.isOwnedFocusActive : null,
      nativeDialogDepth: 0, ownedFocusGraceUntil: 0, winModalDisabled: false, _winInProcessDeactivateUntil: 0, _lastStealthReason: '', _lastStealthAt: 0,
      viewFactory: opts.viewFactory, stealthCover: false, screenLocked: false, stealthCoverLoaded: false, stealthDark: null, stealthBg: null, lastTitleBarOverlayKey: '', stealthCoverView: null, stealthCoverAttached: false,
      stealthFocusGuardTimer: null, stealthPrewarmTimer: null, stealthSettleTimer: null, hasBeenFocused: Boolean(opts.browserWindow.isFocused?.()),
      _winModifiers: { ctrl: false, alt: false, meta: false, ctrlDownAt: 0 }, _winStealthFallbackTimer: null, _lastBieStealthAt: 0, _lastWinStealthAt: 0, _dlDismissHandle: null,
      hiddenToTray: false, revealGeneration: 0, revealTimer: null, _revealCleanup: null, revealInFlight: false, closed: false, closeRequested: false, closeSnapshot: null,
      normalClosePending: false, active: true, htmlFullscreen: false, maximized: Boolean(opts.browserWindow.isMaximized?.()),
      fullscreen: Boolean(opts.browserWindow.isFullScreen?.()), _browserFullscreen: Boolean(opts.browserWindow.isFullScreen?.()), _htmlForcedWindowFs: false, windowName: '', sidePanelOpen: false, sidePanelView: 'bookmarks', zenMode: false,
      secondaryViewport: null, viewportVersion: -1, focusTarget: 'shell', findOverlayOpen: false,
    });
    this.shellViewport = this.measureShellViewport();
    const initVp = { x: 200, y: BROWSER_TITLEBAR_HEIGHT, width: Math.max(1, this.shellViewport.width - 200), height: Math.max(1, this.shellViewport.height - BROWSER_TITLEBAR_HEIGHT) };
    this.viewport = { ...initVp }; this.lastBrowserViewport = { ...initVp };
    this.viewportInsets = { right: 0, bottom: 0 };

    const bw = opts.browserWindow;
    this.tabs = this.tabController = new TabController({
      ownerId: opts.id, container: bw.contentView, sessionPartition: opts.sessionPartition || 'persist:main', privateMode: isPriv,
      resolvePartition: opts.resolvePartition || null,
      normalizeUrl: opts.normalizeUrl, newTabUrl: opts.newTabUrl, onState: () => this.emitState(), onWindowShouldClose: () => this.close(),
      onFocusShell: () => this.focusShell(), onFocusRemote: (t) => this.focusRemote(t),
      onFindShortcut: () => { this.focusShell(); this.shellWebContents?.send?.('tabs:find-shortcut'); },
      onEnsureOverlayOnTop: () => this.overlayController?.ensureOnTop?.(),
      onShortcut: opts.onShortcut ? (t, c) => opts.onShortcut(this, t, c) : null,
      onStabilityEvent: typeof opts.onStabilityEvent === 'function' ? opts.onStabilityEvent : null,
      closeWindowWithLastTab: true, recentlyClosedLimit: 25, onVisit: opts.onVisit || (() => {}), onVisitTitle: opts.onVisitTitle || null, onPopup: opts.onPopup || (() => {}),
      onWindowOpen: opts.onWindowOpen || null, onExternalProtocol: opts.onExternalProtocol || null,
      allowsUrl: opts.allowsUrl || null, onConfirmBeforeUnload: opts.onConfirmBeforeUnload || null,
      isTabBusy: opts.isTabBusy || (() => false),
      onContextMenu: ({ tab, params, webContents }) => opts.onContextMenu?.(this, tab, params, webContents),
      keepOneTab: Boolean(opts.keepOneTab), deferLocalViews: Boolean(opts.deferLocalViews), onTabStateSaved: (t, s) => this.onTabStateSaved?.(t, s),
      isFullscreen: () => this.isAnyFullscreen(),
      createView: (viewOpts) => {
        const view = opts.viewFactory(viewOpts);
        const onEnterFs = () => {
          if (this.tabs.getActive()?.view !== view) return;
          this.htmlFullscreen = true;
          this.syncAtmosphereSuppression();
          this.syncActiveViewCornerRadius(view);
          this.shellViewport = this.measureShellViewport();
          this.tabs.viewport = { ...this.shellViewport };
          this.tabs.updateViewBounds(true);
          this.emitState({ immediate: true });
        };
        const onLeaveFs = () => {
          if (!this.htmlFullscreen) return;
          this.htmlFullscreen = false;
          this.syncAtmosphereSuppression();
          this.syncActiveViewCornerRadius(view);
          if (!this.fullscreen) {
            this.setViewport(this.lastBrowserViewport);
          } else {
            this.shellViewport = this.measureShellViewport();
            this.tabs.viewport = { ...this.shellViewport };
            this.tabs.updateViewBounds(true);
          }
          this.emitState({ immediate: true });
        };
        const onBeforeInput = (e, i = {}) => {
          if (this.handleBeforeInputStealth(e, i)) return;
          if (isTypingKeyInput(i)) this.scheduleDismissDownloadsOverlay();
        };
        const onInputEvent = (_e, ie = {}) => {
          if (ie?.type === 'mouseDown') this.scheduleDismissDownloadsOverlay();
        };
        view.webContents.on('enter-html-full-screen', onEnterFs); view.webContents.on('leave-html-full-screen', onLeaveFs); view.webContents.on('before-input-event', onBeforeInput); view.webContents.on('input-event', onInputEvent);
        view.__geminiCleanup = () => { view.webContents.removeListener?.('enter-html-full-screen', onEnterFs); view.webContents.removeListener?.('leave-html-full-screen', onLeaveFs); view.webContents.removeListener?.('before-input-event', onBeforeInput); view.webContents.removeListener?.('input-event', onInputEvent); view.__geminiCleanup = null; };
        return view;
      },
    });
    this.tabs.setViewport(this.viewport);
    bw.webContents?.setZoomFactor?.(1);
    bw.webContents?.on?.('before-input-event', (e, i = {}) => {
      if (this.handleBeforeInputStealth(e, i)) return;
      if (i.type === 'keyDown' && primaryModifierPressed(i)) { const a = zoomActionForInput(i); if (a) { e.preventDefault?.(); this.tabs.zoomActive(a); } }
    });
    bw.on?.('app-command', (e, c) => { if (!this.stealthCover) { if (c === 'browser-backward') { e.preventDefault?.(); this.tabs.goBack(); } else if (c === 'browser-forward') { e.preventDefault?.(); this.tabs.goForward(); } } });
    bw.on?.('focus', () => {
      this.active = true; this.hasBeenFocused = true; this.hiddenToTray = false;
      this.winModalDisabled = false; this._winInProcessDeactivateUntil = 0;
      this.resetWinStealthModifiers();
      if (this.screenLocked) {
        this.handleScreenUnlock('focus');
        this.syncTitleBarOverlay();
        if (this.stealthCover && this.stealthCoverView && !this.stealthCoverView.webContents?.isDestroyed?.()) { try { this.stealthCoverView.webContents.focus?.(); } catch {} }
        return;
      }
      this.syncStealthFocusGuard(); this.syncTitleBarOverlay();
      if (!this.screenLocked && !this.closed && !this.hiddenToTray && !this.revealInFlight && this.stealthEnabled && bw.getOpacity?.() < 1) {
        this.revealAfterPaint({ waitForCover: true });
      }
      if (this.stealthCover && this.stealthCoverView && !this.stealthCoverView.webContents?.isDestroyed?.()) { try { this.stealthCoverView.webContents.focus?.(); } catch {} }
      this.emitState();
    });
    bw.on?.('blur', () => {
      this.active = false; this.resetWinStealthModifiers(); this.syncTitleBarOverlay();
      if (this.stealthEnabled && !this.stealthCover && !this.closed && !this.isQuitting() && !bw.isFocused?.() && !this.isOwnedFocusActive()) {
        this.enterStealthCover('blur'); return;
      }
      this.emitState();
    });
    bw.on?.('minimize', (e) => { if (this.closed || this.isQuitting()) return; if (this.shouldHideToTray('minimize')) { e?.preventDefault?.(); this.hideToTray('minimize'); } else if (this.stealthEnabled && !this.stealthCover) this.enterStealthCover('minimize'); });
    bw.on?.('restore', () => {
      if (!this.closed && !this.screenLocked && !this.hiddenToTray && !this.revealInFlight && this.stealthEnabled && bw.getOpacity?.() < 1) {
        this.revealAfterPaint({ waitForCover: true });
      }
    });
    bw.on?.('hide', () => { if (!this.closed && !this.isQuitting() && this.stealthEnabled && !this.stealthCover) this.enterStealthCover('hide'); });
    bw.on?.('show', () => { if (!this.closed && !this.revealInFlight && !this.screenLocked && this.stealthEnabled && bw.getOpacity?.() < 1) this.revealAfterPaint({ waitForCover: true }); });
    const syncShellResize = () => {
      if (this.closed || this.browserWindow.isDestroyed?.() || this.browserWindow.isMinimized?.()) return;
      const nextShell = this.measureShellViewport();
      if (nextShell.width < 100 || nextShell.height < 100) return;
      this.shellViewport = nextShell;
      if (this.stealthCover) this.updateStealthCoverBounds();
      else if (this.isAnyFullscreen()) {
        this.tabs.viewport = { ...nextShell };
        this.tabs.updateViewBounds(true);
      } else {
        const x = clamp(this.viewport.x, 0, Math.max(0, nextShell.width - 1));
        const y = clamp(this.viewport.y, 0, Math.max(0, nextShell.height - 1));
        const rightInset = Math.min(this.viewportInsets.right, Math.max(0, nextShell.width - x - 1));
        const bottomInset = Math.min(this.viewportInsets.bottom, Math.max(0, nextShell.height - y - 1));
        const width = Math.max(1, nextShell.width - x - rightInset);
        const height = Math.max(1, nextShell.height - y - bottomInset);
        this.setViewport({ x, y, width, height, _fromResize: true });
      }
      this.overlayController?.updateViewport?.();
    };
    bw.on?.('maximize', () => { this.maximized = true; syncShellResize(); this.emitState({ immediate: true }); });
    bw.on?.('unmaximize', () => { this.maximized = false; syncShellResize(); this.emitState({ immediate: true }); });
    bw.on?.('enter-full-screen', () => {
      this.fullscreen = true;
      this.syncAtmosphereSuppression();
      this.syncActiveViewCornerRadius();
      syncShellResize();
      this.emitState({ immediate: true });
    });
    bw.on?.('leave-full-screen', () => {
      this.fullscreen = false;
      this._browserFullscreen = false;
      if (this.htmlFullscreen && !bw.isFullScreen?.()) this.htmlFullscreen = false;
      this.syncAtmosphereSuppression();
      this.syncActiveViewCornerRadius();
      this.setViewport(this.lastBrowserViewport);
      this.emitState({ immediate: true });
    });
    bw.on?.('resize', syncShellResize);
    bw.on?.('resized', syncShellResize);
    bw.on?.('closed', () => {
      if (this.closed) return;
      this.closed = true; this.stopStealthTimers(); this.destroyStealthCoverView();
      if (!this.closeSnapshot && !this.privateMode) this.closeSnapshot = this.captureCloseSnapshot();
      this.permissionManager?.clearOwner?.(this.id); this.overlayController?.destroy?.(); this.atmosphereOverlay?.destroy?.(); this.tabs.destroyAll(); this.onClosed(this);
    });
    bw.on?.('close', (e) => {
      if (!this.closed && !this.closeRequested && !this.isQuitting() && this.shouldHideToTray('close')) { e?.preventDefault?.(); this.hideToTray('close'); return; }
      if (!this.closed && !this.closeRequested && !this.isQuitting() && e && typeof e.preventDefault === 'function' && (this.privateMode ? this.onPrivateClose : this.onNormalClose)) {
        e.preventDefault(); this.close(); return;
      }
      if (!this.closed && !this.privateMode && !this.closeSnapshot) this.closeSnapshot = this.captureCloseSnapshot();
      this.onTabStateSaved?.(null, null); this.permissionManager?.clearOwner?.(this.id);
    });
    if (this.stealthEnabled) {
      this.installWin32StealthKeyHooks();
      if (opts.startInStealthCover) this.enterStealthCover('startup');
      else this.scheduleStealthPrewarm();
      this.syncStealthFocusGuard();
    }
    this.syncTitleBarOverlay();
  }

  get shellWebContents() { if (this.closed || this.browserWindow?.isDestroyed?.()) return null; try { const wc = this.browserWindow.webContents; return wc?.isDestroyed?.() ? null : wc; } catch { return null; } }
  measureShellViewport() { const fb = this.shellViewport || { width: 1280, height: 800 }, sz = this.browserWindow.getContentSize?.() || []; return { x: 0, y: 0, width: Math.max(1, finiteInt(sz[0], fb.width)), height: Math.max(1, finiteInt(sz[1], fb.height)) }; }
  focusShell() { const wc = this.shellWebContents; if (!wc) return false; try { wc.focus?.(); this.focusTarget = 'shell'; return true; } catch { return false; } }
  focusRemote(t = this.tabs?.getActive()) { if (!t?.view?.webContents) return false; try { t.view.webContents.focus?.(); this.focusTarget = 'remote'; return true; } catch { return false; } }
  ownsSender(s) { return Boolean(!this.closed && s && (s === this.shellWebContents || (this.overlayController?.ownsWebContents?.(s)))); }
  ownsWebContents(wc) { return Boolean(!this.closed && wc && (wc === this.shellWebContents || wc === this.stealthCoverView?.webContents || this.overlayController?.ownsWebContents?.(wc) || this.atmosphereOverlay?.ownsWebContents?.(wc) || this.tabs.ownsWebContents(wc))); }
  captureCloseSnapshot() { return this.tabs.getRestoreSnapshot(); }
  checkWatchdog() { return this.tabs.checkWatchdog(); }

  applySettings(s = {}) {
    const mode = s.performance?.memorySaverMode || 'balanced';
    this.zenMode = Boolean(s.appearance?.zen);
    const pageZoom = Number(s.appearance?.pageZoom);
    this.tabs.setTabSettings({
      closeWindowWithLastTab: s.tabs?.closeWindowWithLastTab, restoreRecentlyClosedLimit: s.tabs?.restoreRecentlyClosedLimit,
      newTabNextToActive: s.behavior?.newTabNextToActive,
      sleepIdleMs: s.performance?.memorySaver === false ? 0 : (mode === 'maximum' ? 300_000 : mode === 'moderate' ? 2_700_000 : 900_000),
      defaultZoomFactor: Number.isFinite(pageZoom) && pageZoom >= 25 && pageZoom <= 500 ? pageZoom / 100 : 1,
      customShortcuts: Array.isArray(s.system?.shortcuts) ? s.system.shortcuts : null,
    });
    this.syncTitleBarOverlay();
  }

  beginNativeDialog() { this.nativeDialogDepth += 1; }
  endNativeDialog() { this.nativeDialogDepth = Math.max(0, this.nativeDialogDepth - 1); }
  noteOwnedFocusHandoff(ms = 350) { this.ownedFocusGraceUntil = Math.max(this.ownedFocusGraceUntil || 0, Date.now() + Math.max(0, Number(ms) || 0)); }
  isOwnedFocusActive() {
    if (this.nativeDialogDepth > 0 || this.winModalDisabled || Date.now() < (this.ownedFocusGraceUntil || 0)) return true;
    try { if (typeof this.browserWindow?.isEnabled === 'function' && !this.browserWindow.isEnabled()) return true; } catch {}
    try { return Boolean(this._isOwnedFocusActive?.(this)); } catch { return false; }
  }

  isAnyFullscreen() { return Boolean(this.htmlFullscreen || this.fullscreen); }
  syncAtmosphereSuppression() { this.atmosphereOverlay?.setSuppressed?.(Boolean(this.stealthCover || this.isAnyFullscreen())); }
  syncActiveViewCornerRadius(view = this.tabs?.getActive()?.view) { try { view?.setBorderRadius?.(this.isAnyFullscreen() ? 0 : CONTENT_CORNER_RADIUS); } catch {} }

  emitState(opts = {}) { if (!this.closed) this.onState(this, opts); }
  getState() {
    const t = this.tabs.getState(), extra = this.stateProvider(this) || {};
    return {
      ...extra, ...t, windowId: this.id, mode: this.mode, privateMode: this.privateMode, incognito: this.privateMode,
      windowName: this.windowName, maximized: this.maximized, fullscreen: this.fullscreen, htmlFullscreen: this.htmlFullscreen, active: this.active,
      stealthEnabled: this.stealthEnabled, stealthCover: this.stealthCover, stealthDark: this.effectiveStealthDark(), stealthBg: this.stealthBg,
      sidePanelOpen: this.sidePanelOpen, sidePanelView: this.sidePanelView, closedTabs: t.recentlyClosed || [],
      overlay: this.overlayController?.getState?.() || null,
    };
  }

  stopStealthTimers() {
    if (this._revealCleanup) { try { this._revealCleanup(); } catch {} this._revealCleanup = null; }
    if (this._dlDismissHandle) { clearImmediate(this._dlDismissHandle); this._dlDismissHandle = null; }
    for (const k of ['stealthFocusGuardTimer', 'stealthPrewarmTimer', 'stealthSettleTimer', 'revealTimer', '_winStealthFallbackTimer']) { if (this[k]) { clearTimeout(this[k]); clearInterval(this[k]); this[k] = null; } }
  }

  scheduleDismissDownloadsOverlay() {
    const st = this.overlayController?.open ? this.overlayController.state : null;
    if (!st || st.surfaceType !== 'html-mirror' || (!st.payload?.hasDownloadsBubble && !st.payload?.isPassiveOnly)) return false;
    if (this._dlDismissHandle) return true;
    this._dlDismissHandle = setImmediate(() => {
      this._dlDismissHandle = null;
      if (!this.closed) this.dismissDownloadsOverlayIfOpen();
    });
    this._dlDismissHandle.unref?.();
    return true;
  }

  dismissDownloadsOverlayIfOpen() {
    const st = this.overlayController?.open ? this.overlayController.state : null;
    if (!st || st.surfaceType !== 'html-mirror' || (!st.payload?.hasDownloadsBubble && !st.payload?.isPassiveOnly)) return false;
    if (st.payload.dismissDownloadsOnly || st.payload.isPassiveOnly) this.overlayController.dismiss('html-mirror');
    else this.shellWebContents?.send?.('shell:dismiss-downloads-bubble');
    return true;
  }

  resetWinStealthModifiers() {
    this._winModifiers = { ctrl: false, alt: false, meta: false, ctrlDownAt: 0 };
    if (this._winStealthFallbackTimer) { clearTimeout(this._winStealthFallbackTimer); this._winStealthFallbackTimer = null; }
  }

  handleBeforeInputStealth(e, i = {}) {
    if (!this.stealthEnabled || this.closed || !isStealthToggleInput(i)) return false;
    e?.preventDefault?.();
    if (this._winStealthFallbackTimer) { clearTimeout(this._winStealthFallbackTimer); this._winStealthFallbackTimer = null; }
    const now = Date.now();
    if (now - (this._lastWinStealthAt || 0) < 120) return true;
    this._lastBieStealthAt = now;
    this.toggleStealthCover('shortcut');
    return true;
  }

  scheduleWinStealthFallback() {
    if (this.closed || !this.stealthEnabled) return false;
    if (this._winStealthFallbackTimer) clearTimeout(this._winStealthFallbackTimer);
    this._winStealthFallbackTimer = setTimeout(() => {
      this._winStealthFallbackTimer = null;
      if (this.closed || !this.stealthEnabled || this.browserWindow.isDestroyed?.()) return;
      if (typeof this.browserWindow.isFocused === 'function' && !this.browserWindow.isFocused()) return;
      const now = Date.now();
      if (now - (this._lastBieStealthAt || 0) < 120) return;
      this._lastWinStealthAt = now;
      this.toggleStealthCover('shortcut');
    }, 16);
    this._winStealthFallbackTimer.unref?.();
    return true;
  }

  handleWin32KeyMessage(msg, wParam, lParam) {
    if (!this.stealthEnabled || this.closed) return false;
    const vk = readWinParamU32(wParam);
    const lp = readWinParamU32(lParam);
    const isDown = msg === WM_KEYDOWN || msg === WM_SYSKEYDOWN;
    const isUp = msg === WM_KEYUP || msg === WM_SYSKEYUP;
    const m = this._winModifiers || (this._winModifiers = { ctrl: false, alt: false, meta: false, ctrlDownAt: 0 });
    if (isUp) {
      if (vk === VK_CONTROL) m.ctrl = false;
      else if (vk === VK_MENU) m.alt = false;
      else if (vk === VK_LWIN || vk === VK_RWIN) m.meta = false;
      return false;
    }
    if (!isDown) return false;
    const isRepeat = Boolean(lp & 0x40000000);
    if (isRepeat) return false;
    const isExtended = Boolean(lp & 0x01000000);
    const altContext = Boolean(lp & 0x20000000);
    const now = Date.now();
    if (vk === VK_CONTROL) {
      const was = m.ctrl;
      m.ctrl = true;
      if (!was) {
        m.ctrlDownAt = now;
        if (m.alt || m.meta || altContext) return this.scheduleWinStealthFallback();
      }
    } else if (vk === VK_MENU) {
      const was = m.alt;
      m.alt = true;
      if (!was) {
        const looksAltGr = isExtended && m.ctrl && (now - m.ctrlDownAt) < 15;
        if (!looksAltGr && m.ctrl) return this.scheduleWinStealthFallback();
      }
    } else if (vk === VK_LWIN || vk === VK_RWIN) {
      const was = m.meta;
      m.meta = true;
      if (!was && m.ctrl) return this.scheduleWinStealthFallback();
    }
    return false;
  }

  handleWin32ModalMessage(msg, wParam, lParam) {
    if (this.closed) return false;
    if (msg === WM_ENABLE) {
      const enabled = isWinParamNonZero(wParam);
      this.winModalDisabled = !enabled;
      this.noteOwnedFocusHandoff(enabled ? 400 : 500);
      if (!enabled && this.stealthCover && !this.screenLocked && this._lastStealthReason === 'blur' && (Date.now() - (this._lastStealthAt || 0)) < 250) {
        this.exitStealthCover('modal-dialog');
      }
      return true;
    }
    if (msg === WM_ACTIVATE) {
      const state = readWinParamU32(wParam) & 0xFFFF;
      if (state === 0) {
        this._winInProcessDeactivateUntil = isWinParamNonZero(lParam) ? Date.now() + 1500 : 0;
      } else {
        this._winInProcessDeactivateUntil = 0;
        this.winModalDisabled = false;
      }
      return true;
    }
    return false;
  }

  installWin32StealthKeyHooks() {
    if (process.platform !== 'win32' || typeof this.browserWindow?.hookWindowMessage !== 'function') return false;
    for (const msg of [WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP]) {
      try { this.browserWindow.hookWindowMessage(msg, (wParam, lParam) => this.handleWin32KeyMessage(msg, wParam, lParam)); } catch {}
    }
    for (const msg of [WM_ENABLE, WM_ACTIVATE]) {
      try { this.browserWindow.hookWindowMessage(msg, (wParam, lParam) => this.handleWin32ModalMessage(msg, wParam, lParam)); } catch {}
    }
    return true;
  }
  cancelPendingReveal() {
    this.revealGeneration += 1; this.revealInFlight = false;
    if (this._revealCleanup) { try { this._revealCleanup(); } catch {} this._revealCleanup = null; }
    if (this.revealTimer) { clearTimeout(this.revealTimer); this.revealTimer = null; }
  }
  shouldHideToTray(reason = 'close') { return Boolean(this.onHideToTray && !this.closed && !this.isQuitting() && (this._canHideToTray ? this._canHideToTray(this, reason) : true)); }

  syncStealthFocusGuard() {
    const want = Boolean(this.stealthEnabled && !this.stealthCover && !this.closed && !this.hiddenToTray && this.hasBeenFocused);
    if (!want) { if (this.stealthFocusGuardTimer) { clearInterval(this.stealthFocusGuardTimer); this.stealthFocusGuardTimer = null; } return; }
    if (this.stealthFocusGuardTimer) return;
    this.stealthFocusGuardTimer = setInterval(() => {
      if (this.closed || this.stealthCover || this.isQuitting()) { this.syncStealthFocusGuard(); return; }
      if (!this.browserWindow.isFocused?.() && !this.isOwnedFocusActive()) this.enterStealthCover('focus-guard');
    }, STEALTH_FOCUS_GUARD_MS);
    this.stealthFocusGuardTimer.unref?.();
  }
  scheduleStealthPrewarm(ms = STEALTH_PREWARM_DELAY_MS) {
    if (!this.stealthEnabled || this.closed || this.stealthCoverView || this.stealthPrewarmTimer) return false;
    this.stealthPrewarmTimer = setTimeout(() => { this.stealthPrewarmTimer = null; if (!this.closed && !this.stealthCoverView) this.ensureStealthCoverView(); }, Math.max(0, Number(ms) || 0));
    this.stealthPrewarmTimer.unref?.(); return true;
  }

  ensureStealthCoverView() {
    if (this.closed) return null;
    if (this.stealthCoverView && !this.stealthCoverView.webContents?.isDestroyed?.()) return this.stealthCoverView;
    const view = this.viewFactory({ stealthCover: true }); if (!view) return null;
    this.stealthCoverView = view; this.stealthCoverAttached = false; this.stealthCoverLoaded = false;
    const bg = this.stealthBg || (this.effectiveStealthDark() ? '#212121' : '#ffffff');
    try { view.setBackgroundColor?.(bg); } catch {}
    try { view.setVisible?.(false); } catch {}
    const wc = view.webContents;
    const markLoaded = () => { if (this.stealthCoverView === view) this.stealthCoverLoaded = true; };
    wc?.on?.('dom-ready', markLoaded);
    wc?.on?.('did-finish-load', markLoaded);
    wc?.on?.('did-fail-load', markLoaded);
    wc?.on?.('render-process-gone', (_e, details = {}) => {
      if (this.stealthCoverView !== view || details?.reason === 'clean-exit') return;
      this.destroyStealthCoverView();
      if (!this.closed && this.stealthCover) {
        const next = this.mountStealthCoverTopmost();
        if (next && !this.screenLocked && this.browserWindow.isFocused?.()) { try { next.webContents?.focus?.(); } catch {} }
      }
    });
    wc?.on?.('before-input-event', (e, i = {}) => { this.handleBeforeInputStealth(e, i); });
    wc?.setWindowOpenHandler?.((d) => this.onStealthWindowOpen?.(this, d, view) || { action: 'deny' });
    const startCoverLoad = () => {
      if (this.closed || this.stealthCoverView !== view || wc?.isDestroyed?.()) return;
      try { this.preconnect?.(this.stealthCoverUrl); } catch {}
      try { Promise.resolve(wc?.loadURL?.(this.stealthCoverUrl)).catch(() => {}); } catch {}
    };
    if (this.isProxyReady()) startCoverLoad();
    else Promise.resolve(this.whenProxyReady(500)).then(startCoverLoad, startCoverLoad);
    return view;
  }
  destroyStealthCoverView() {
    const v = this.stealthCoverView; this.stealthCoverView = null; this.stealthCoverAttached = false; this.stealthCoverLoaded = false;
    if (!v) return;
    try { this.browserWindow.contentView?.removeChildView?.(v); v.setVisible?.(false); if (!v.webContents?.isDestroyed?.()) { v.webContents?.close?.(); v.webContents?.destroy?.(); } } catch {}
  }
  stealthCoverBounds() { this.shellViewport = this.measureShellViewport(); const top = Math.min(STEALTH_BAR_HEIGHT, Math.max(0, this.shellViewport.height - 1)); return { x: 0, y: top, width: Math.max(1, this.shellViewport.width), height: Math.max(1, this.shellViewport.height - top) }; }
  effectiveStealthDark() {
    return typeof this.stealthDark === 'boolean' ? this.stealthDark : (this.privateMode || Boolean(this.isDarkTheme()));
  }
  syncTitleBarOverlay() {
    if (this.closed || this.browserWindow?.isDestroyed?.() || typeof this.browserWindow?.setTitleBarOverlay !== 'function') return false;
    const dark = this.stealthCover ? this.effectiveStealthDark() : (this.privateMode || Boolean(this.isDarkTheme()));
    const opts = titleBarOverlayOptions({ stealthCover: this.stealthCover, dark, active: this.active, stealthBg: this.stealthCover ? this.stealthBg : null });
    const key = `${opts.color}|${opts.symbolColor}|${opts.height}`;
    if (key === this.lastTitleBarOverlayKey) return true;
    try { this.browserWindow.setTitleBarOverlay(opts); this.lastTitleBarOverlayKey = key; return true; } catch { return false; }
  }
  setStealthDark(dark, bg = null) {
    const rawDark = (dark && typeof dark === 'object') ? dark.dark : dark;
    const rawBg = (dark && typeof dark === 'object') ? dark.bg : bg;
    const n = typeof rawDark === 'boolean' ? rawDark : null;
    const nextBg = (typeof rawBg === 'string' && /^#[0-9a-f]{6}$/i.test(rawBg)) ? rawBg.toLowerCase() : null;
    if (n === this.stealthDark && nextBg === this.stealthBg) return false;
    this.stealthDark = n;
    this.stealthBg = nextBg;
    if (this.stealthCoverView) {
      const bg = this.stealthBg || (this.effectiveStealthDark() ? '#212121' : '#ffffff');
      try { this.stealthCoverView.setBackgroundColor?.(bg); } catch {}
    }
    this.syncTitleBarOverlay();
    this.emitState({ immediate: true });
    return true;
  }
  updateStealthCoverBounds() { if (!this.stealthCoverView || this.closed) return null; const b = this.stealthCoverBounds(); try { this.stealthCoverView.setBounds?.(b); } catch {} return b; }
  mountStealthCoverTopmost() {
    const v = this.ensureStealthCoverView(); if (!v) return null;
    const ch = this.browserWindow.contentView?.children;
    if (!this.stealthCoverAttached || !Array.isArray(ch) || ch.at(-1) !== v) { try { this.browserWindow.contentView?.addChildView?.(v); this.stealthCoverAttached = true; } catch {} }
    this.updateStealthCoverBounds();
    try { v.setVisible?.(true); v.webContents?.invalidate?.(); } catch {}
    return v;
  }

  enterStealthCover(reason = 'manual') {
    if (this.closed) return false;
    const isLock = reason === 'lock-screen' || reason === 'suspend';
    const shouldMask = reason === 'blur' || reason === 'focus-guard' || reason === 'minimize' || reason === 'hide';
    this.cancelPendingReveal();
    if (isLock) {
      this.screenLocked = true;
      try { this.browserWindow.setOpacity?.(0); } catch {}
    } else if (!this.stealthCover && shouldMask) {
      try { this.browserWindow.setOpacity?.(0); } catch {}
    }
    if (this.stealthSettleTimer) { clearTimeout(this.stealthSettleTimer); this.stealthSettleTimer = null; }
    const wasStealth = this.stealthCover;
    this.stealthCover = true; this._lastStealthReason = String(reason || ''); this._lastStealthAt = Date.now();
    this.syncStealthFocusGuard(); this.syncTitleBarOverlay();
    this.syncAtmosphereSuppression();
    try { this.overlayController?.dismiss?.(); } catch {}
    this.tabs.setViewsSuppressed(true, { detach: isLock });
    const v = this.mountStealthCoverTopmost();
    try { v?.webContents?.setBackgroundThrottling?.(false); } catch {}
    if (v && !this.screenLocked && this.browserWindow.isFocused?.()) { try { v.webContents?.focus?.(); } catch {} }
    try { this.browserWindow.setTitle?.('ChatGPT'); } catch {}
    this.emitState({ immediate: true });
    if (!wasStealth && shouldMask && !this.screenLocked && !this.hiddenToTray
      && reason !== 'minimize' && reason !== 'hide' && reason !== 'tray') {
      this.revealAfterPaint({ waitForCover: true });
    }
    return true;
  }

  handleScreenUnlock(_reason = 'unlock-screen') {
    if (this.closed || !this.stealthEnabled) return false;
    this.screenLocked = false;
    if (this.hiddenToTray) return true;
    if (!this.stealthCover) this.enterStealthCover('unlock-screen');
    else {
      this.tabs.setViewsSuppressed(true);
      this.mountStealthCoverTopmost();
      this.updateStealthCoverBounds();
      this.emitState({ immediate: true });
    }
    try { this.stealthCoverView?.webContents?.invalidate?.(); } catch {}
    try { this.shellWebContents?.invalidate?.(); } catch {}
    try { if (this.browserWindow.getOpacity?.() === 0) this.browserWindow.setOpacity(STEALTH_MASK_OPACITY); } catch {}
    this.revealAfterPaint({ waitForCover: true });
    return true;
  }

  exitStealthCover(reason = 'manual') {
    if (this.closed || !this.stealthCover) return false;
    this.stealthCover = false;
    this.cancelPendingReveal();
    if (this.screenLocked) {
      this.screenLocked = false;
    }
    if (!this.hiddenToTray && !this.screenLocked) {
      try { if (this.browserWindow.getOpacity?.() < 1) this.browserWindow.setOpacity?.(1); } catch {}
    }
    if (this.htmlFullscreen && !this.browserWindow.isFullScreen?.()) this.htmlFullscreen = false;
    this.syncStealthFocusGuard(); this.syncTitleBarOverlay();
    this.syncAtmosphereSuppression();
    if (this.stealthCoverView) { try { this.stealthCoverView.setVisible?.(false); this.stealthCoverView.webContents?.setBackgroundThrottling?.(true); this.browserWindow.contentView?.removeChildView?.(this.stealthCoverView); } catch {} this.stealthCoverAttached = false; }
    this.emitState({ immediate: true });
    try { this.shellWebContents?.invalidate?.(); } catch {}
    const saved = this.lastBrowserViewport || this.viewport;
    this.shellViewport = this.measureShellViewport();
    if (this.isAnyFullscreen()) {
      this.viewport = { ...this.shellViewport };
    } else {
      const minY = this.zenMode ? 0 : Math.min(REMOTE_VIEWPORT_MIN_Y, Math.max(0, this.shellViewport.height - 1));
      const x = clamp(finiteInt(saved?.x, 0), 0, Math.max(0, this.shellViewport.width - 1));
      const y = clamp(finiteInt(saved?.y, BROWSER_TITLEBAR_HEIGHT), minY, Math.max(minY, this.shellViewport.height - 1));
      const rightInset = Math.min(this.viewportInsets.right, Math.max(0, this.shellViewport.width - x - 1));
      const bottomInset = Math.min(this.viewportInsets.bottom, Math.max(0, this.shellViewport.height - y - 1));
      this.viewport = { x, y, width: Math.max(1, this.shellViewport.width - x - rightInset), height: Math.max(1, this.shellViewport.height - y - bottomInset) };
    }
    this.syncActiveViewCornerRadius();
    this.tabs.setViewsSuppressed(false); this.tabs.setViewport(this.viewport);
    if (this.secondaryViewport) this.tabs.setSecondaryViewport?.(this.secondaryViewport);
    const active = this.tabs.getActive();
    if (this.tabs.visiblePage === 'browser' && active) {
      this.tabs.bringViewToFront(active); this.tabs.updateViewBounds(true);
      try { active.view?.setVisible?.(true); active.view?.webContents?.invalidate?.(); } catch {}
      if (reason !== 'modal-dialog') this.focusRemote(active);
    } else if (reason !== 'modal-dialog') this.focusShell();
    if (this.stealthSettleTimer) clearTimeout(this.stealthSettleTimer);
    this.stealthSettleTimer = setTimeout(() => {
      this.stealthSettleTimer = null;
      if (this.closed || this.stealthCover) return;
      try { this.shellWebContents?.invalidate?.(); } catch {}
      this.tabs.updateViewBounds(true);
      const a = this.tabs.getActive();
      if (this.tabs.visiblePage === 'browser' && a?.view) { try { a.view.webContents?.invalidate?.(); } catch {} }
    }, 24);
    this.stealthSettleTimer.unref?.(); return true;
  }
  toggleStealthCover(r = 'shortcut') { return (!this.stealthEnabled || this.closed) ? false : (this.stealthCover ? this.exitStealthCover(r) : this.enterStealthCover(r)); }

  hideToTray(reason = 'minimize') {
    if (this.closed) return false;
    this.cancelPendingReveal();
    if (this.stealthEnabled) { try { this.browserWindow.setOpacity?.(0); } catch {} if (!this.stealthCover) this.enterStealthCover('tray'); }
    this.hiddenToTray = true; this.syncStealthFocusGuard();
    if (this.onHideToTray) this.onHideToTray(this, reason); else { try { this.browserWindow.hide?.(); } catch {} }
    this.emitState({ immediate: true }); return true;
  }
  prepareForTrayReveal() {
    if (this.closed) return false;
    if (this.screenLocked) {
      this.cancelPendingReveal();
      try { this.browserWindow.setOpacity?.(0); } catch {}
      return false;
    }
    this.cancelPendingReveal();
    if (!this.stealthEnabled) return true;
    try { this.browserWindow.setOpacity?.(STEALTH_MASK_OPACITY); } catch {}
    if (!this.stealthCover) this.enterStealthCover('tray-restore');
    else {
      this.tabs.setViewsSuppressed(true);
      const v = this.mountStealthCoverTopmost();
      try { v?.webContents?.setBackgroundThrottling?.(false); } catch {}
      this.emitState({ immediate: true });
    }
    try { this.stealthCoverView?.webContents?.invalidate?.(); } catch {}
    try { this.shellWebContents?.invalidate?.(); } catch {}
    this.revealInFlight = true; return true;
  }
  revealAfterPaint({ waitForCover = false } = {}) {
    if (this.closed || this.screenLocked) return false;
    if (!this.stealthEnabled || typeof this.browserWindow.setOpacity !== 'function') { this.revealInFlight = false; return true; }
    const gen = ++this.revealGeneration; this.revealInFlight = true;
    const finish = () => {
      if (gen !== this.revealGeneration) return;
      if (this._revealCleanup) { try { this._revealCleanup(); } catch {} this._revealCleanup = null; }
      this.revealInFlight = false;
      if (this.revealTimer) { clearTimeout(this.revealTimer); this.revealTimer = null; }
      if (!this.closed && !this.hiddenToTray && !this.screenLocked && !this.browserWindow.isDestroyed?.()) { try { this.browserWindow.setOpacity(1); } catch {} }
    };
    const startFrameWait = () => {
      if (gen !== this.revealGeneration || this.closed || this.screenLocked) return;
      if (this.revealTimer) { clearTimeout(this.revealTimer); this.revealTimer = null; }
      try { if (this.browserWindow.getOpacity?.() === 0) this.browserWindow.setOpacity(STEALTH_MASK_OPACITY); } catch {}
      this.revealTimer = setTimeout(finish, 135); this.revealTimer.unref?.();
      const coverWc = this.stealthCoverView?.webContents;
      const shellWc = this.shellWebContents;
      const waitFrames = 'new Promise((r)=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))))';
      const waits = [];
      if (coverWc && !coverWc.isDestroyed?.() && typeof coverWc.executeJavaScript === 'function') {
        waits.push(coverWc.executeJavaScript(waitFrames));
      }
      if (shellWc && shellWc !== coverWc && !shellWc.isDestroyed?.() && typeof shellWc.executeJavaScript === 'function') {
        waits.push(shellWc.executeJavaScript(waitFrames));
      }
      if (waits.length === 1) Promise.resolve(waits[0]).then(finish, finish);
      else if (waits.length > 1) Promise.all(waits).then(finish, finish);
      else setTimeout(finish, 16);
    };
    if (waitForCover && this.stealthCoverView && !this.stealthCoverLoaded) {
      const coverWc = this.stealthCoverView.webContents;
      if (coverWc && !coverWc.isDestroyed?.() && typeof coverWc.once === 'function' && typeof coverWc.isLoading === 'function') {
        const events = ['dom-ready', 'did-finish-load', 'did-fail-load'];
        const onReady = () => { if (gen !== this.revealGeneration) return; if (this._revealCleanup) { this._revealCleanup(); this._revealCleanup = null; } startFrameWait(); };
        this._revealCleanup = () => { events.forEach((ev) => coverWc.removeListener?.(ev, onReady)); };
        events.forEach((ev) => coverWc.once(ev, onReady));
        this.revealTimer = setTimeout(onReady, 350); this.revealTimer.unref?.();
        return true;
      }
    }
    if (!waitForCover) { try { if (this.browserWindow.getOpacity?.() === 0) this.browserWindow.setOpacity(STEALTH_MASK_OPACITY); } catch {} }
    startFrameWait();
    return true;
  }

  createTab(u = '', a = true, o = {}) { return this.tabs.createTab(u, a, o); }
  duplicateTab(id, a = true) { return this.tabs.duplicateTab(id, a); }
  activateTab(id) { return this.tabs.activateTab(id); }
  closeTab(id, opts) { return this.tabs.closeTab(id, opts); }
  restoreRecentlyClosed(u = '') { return this.tabs.restoreRecentlyClosed(u); }
  restoreClosedTab(id) { return this.tabs.restoreClosedTab(id); }
  navigate(i) { return this.tabs.navigateActive(i); }
  showPage(p = 'home', s = '') { return this.tabs.showLocalPage(p, s); }
  setOverlayVisible(v) { return this.tabs.setOverlayVisible(v); }
  createGroup(p) { return this.tabs.createGroup(p); }
  updateGroup(id, p) { return this.tabs.updateGroup(id, p); }
  setGroupCollapsed(id, c) { return this.tabs.setGroupCollapsed(id, c); }
  deleteGroup(id) { return this.tabs.deleteGroup(id); }

  setViewport(bounds) {
    if (!bounds || typeof bounds !== 'object') return this.viewport;
    if (Number.isSafeInteger(bounds.version) && bounds.version < this.viewportVersion) return { accepted: false, version: bounds.version };
    this.shellViewport = this.measureShellViewport();
    const maxW = Math.max(1, this.shellViewport.width), maxH = Math.max(1, this.shellViewport.height);
    const minY = (Boolean(this.browserWindow.isFullScreen?.()) || this.zenMode || this.isAnyFullscreen()) ? 0 : Math.min(REMOTE_VIEWPORT_MIN_Y, Math.max(0, maxH - 1));
    const width = clamp(finiteInt(bounds.width, maxW), 1, maxW), x = clamp(finiteInt(bounds.x, 0), 0, Math.max(0, maxW - width));
    const y = clamp(finiteInt(bounds.y, minY), minY, Math.max(minY, maxH - 1)), height = clamp(finiteInt(bounds.height, maxH - y), 1, Math.max(1, maxH - y));
    this.viewport = { x, y, width, height };
    if (!this.stealthCover && !this.isAnyFullscreen()) {
      this.lastBrowserViewport = { ...this.viewport };
      if (!bounds._fromResize && !this.browserWindow.isMinimized?.() && maxW >= 320 && maxH >= 150) {
        this.viewportInsets = {
          right: Math.max(0, maxW - (x + width)),
          bottom: Math.max(0, maxH - (y + height)),
        };
      }
    }
    if (bounds.secondary && typeof bounds.secondary === 'object') {
      const sw = clamp(finiteInt(bounds.secondary.width, 1), 1, maxW), sx = clamp(finiteInt(bounds.secondary.x, 0), 0, Math.max(0, maxW - sw));
      const sy = clamp(finiteInt(bounds.secondary.y, y), minY, Math.max(minY, maxH - 1)), sh = clamp(finiteInt(bounds.secondary.height, 1), 1, Math.max(1, maxH - sy));
      this.secondaryViewport = { x: sx, y: sy, width: sw, height: sh };
    } else if ('secondary' in bounds) this.secondaryViewport = null;
    if (this.stealthCover) { this.updateStealthCoverBounds(); return this.stealthCoverBounds(); }
    if (this.isAnyFullscreen()) { this.tabs.viewport = { ...this.shellViewport }; this.tabs.updateViewBounds(true); }
    else this.tabs.setViewport(this.viewport, this.secondaryViewport);
    if (Number.isSafeInteger(bounds.version) && bounds.version >= 0) { this.viewportVersion = bounds.version; return { accepted: true, version: bounds.version, stable: bounds.stable === true }; }
    return this.viewport;
  }

  focusAddress() { this.focusShell(); this.shellWebContents?.send?.('shell:focus-address'); return true; }
  minimize() { if (this.shouldHideToTray('minimize')) return this.hideToTray('minimize'); this.browserWindow.minimize?.(); return true; }
  toggleMaximize() { if (this.maximized) { this.browserWindow.unmaximize?.(); this.maximized = false; } else { this.browserWindow.maximize?.(); this.maximized = true; } return true; }
  toggleFullscreen() {
    const next = !this.isAnyFullscreen();
    this._browserFullscreen = next;
    this.fullscreen = next;
    if (!next && this.htmlFullscreen) {
      this.htmlFullscreen = false;
      this._htmlForcedWindowFs = false;
      const wc = this.tabs?.getActive()?.view?.webContents;
      if (wc && !wc.isDestroyed?.() && typeof wc.executeJavaScript === 'function') {
        try { Promise.resolve(wc.executeJavaScript('try{if(document.fullscreenElement)document.exitFullscreen()}catch{}', true)).catch(() => {}); } catch {}
      }
    }
    this.syncAtmosphereSuppression();
    this.syncActiveViewCornerRadius();
    this.browserWindow.setFullScreen?.(next);
    if (!next) this.setViewport(this.lastBrowserViewport);
    else {
      this.shellViewport = this.measureShellViewport();
      this.tabs.viewport = { ...this.shellViewport };
      this.tabs.updateViewBounds(true);
    }
    this.emitState({ immediate: true });
    return true;
  }
  finalizeClose() {
    if (this.closed || this.closeRequested) return false;
    this.closeRequested = true; this.stopStealthTimers(); this.destroyStealthCoverView();
    if (!this.privateMode) { this.closeSnapshot = this.captureCloseSnapshot(); this.onTabStateSaved?.(null, null); }
    this.permissionManager?.clearOwner?.(this.id); this.overlayController?.dismiss?.(); this.atmosphereOverlay?.destroy?.(); this.tabs.destroyAll(); this.browserWindow.close?.(); return true;
  }
  close() {
    if (this.closed) return false;
    if (this.shouldHideToTray('close')) return this.hideToTray('close');
    if (this.privateMode && typeof this.onPrivateClose === 'function') return this.onPrivateClose(this);
    if (!this.privateMode && typeof this.onNormalClose === 'function') return this.onNormalClose(this);
    return this.finalizeClose();
  }
}

module.exports = {
  WindowController, STEALTH_BAR_HEIGHT, BROWSER_TITLEBAR_HEIGHT, STEALTH_COVER_URL,
  titleBarOverlayOptions, isStealthToggleInput, isStealthUnlockInput, isTypingKeyInput,
  WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN,
};
