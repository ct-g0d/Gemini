const crypto = require('node:crypto');

const SAFE_INSET = 8;
const TAB_PREVIEW_SHADOW_MARGIN = 24;
const SURFACE_TYPES = new Set(['menu', 'listbox', 'sheet', 'toast', 'drag-preview', 'placement', 'app-actions', 'permission', 'tab-preview']);
const FALLBACK_MESSAGE = 'This overlay could not be displayed. Close it and try again.';
const CONTEXT_NONCE_TTL_MS = 30_000;

function finite(value, fallback = 0) {
  return Number.isFinite(Number(value)) ? Number(value) : fallback;
}

function integer(value, fallback = 0) {
  return Math.round(finite(value, fallback));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function normalizedRect(value = {}) {
  return {
    x: finite(value.x),
    y: finite(value.y),
    width: Math.max(0, finite(value.width)),
    height: Math.max(0, finite(value.height)),
  };
}

function tabPreviewLocalOffset(surfaceType, bounds = {}) {
  if (surfaceType !== 'tab-preview') return { x: 0, y: 0 };
  const panelBounds = normalizedRect(bounds);
  return {
    x: Math.min(TAB_PREVIEW_SHADOW_MARGIN, Math.max(0, integer(panelBounds.x))),
    y: Math.min(TAB_PREVIEW_SHADOW_MARGIN, Math.max(0, integer(panelBounds.y))),
  };
}

function placeOverlay({ anchor = {}, size = {}, viewport = {}, safeInset = SAFE_INSET } = {}) {
  const inset = Math.max(0, integer(safeInset, SAFE_INSET));
  const windowWidth = Math.max(1, integer(viewport.width, 1));
  const windowHeight = Math.max(1, integer(viewport.height, 1));
  const maxWidth = Math.max(1, windowWidth - inset * 2);
  const maxHeight = Math.max(1, windowHeight - inset * 2);
  const width = clamp(Math.max(1, integer(size.width, 320)), 1, maxWidth);
  const height = clamp(Math.max(1, integer(size.height, 180)), 1, maxHeight);
  const target = normalizedRect(anchor);
  const maxX = Math.max(inset, windowWidth - inset - width);
  const maxY = Math.max(inset, windowHeight - inset - height);
  const preferredX = target.x + target.width + width <= windowWidth - inset
    ? target.x
    : target.x + target.width - width;
  const preferredY = target.y + target.height + height <= windowHeight - inset
    ? target.y + target.height + inset
    : target.y - height - inset;
  return {
    x: clamp(integer(preferredX, inset), inset, maxX),
    y: clamp(integer(preferredY, inset), inset, maxY),
    width,
    height,
  };
}

function fallbackUrl() {
  const document = `<!doctype html><html lang="en"><head><meta charset="UTF-8"><title>gemini overlay unavailable</title><style>html,body{height:100%;margin:0}body{display:grid;place-items:center;background:#111217;color:#f5f5f7;font:15px system-ui,sans-serif}main{max-width:28rem;padding:24px;text-align:center}</style></head><body><main role="alert">${FALLBACK_MESSAGE}</main></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(document)}`;
}

class OverlayController {
  constructor({
    ownerId,
    container,
    createView = null,
    overlayUrl = null,
    getViewport = () => ({ width: 1, height: 1 }),
    onAction = () => {},
    onDismiss = () => {},
    onVisibilityChange = () => {},
    getSurfaceState = () => null,
    getLocale = () => 'system',
    onState = () => {},
    now = () => Date.now(),
    contextNonceTtlMs = CONTEXT_NONCE_TTL_MS,
  } = {}) {
    this.ownerId = ownerId;
    this.container = container;
    this.createView = createView;
    this.overlayUrl = overlayUrl;
    this.getViewport = getViewport;
    this.onAction = onAction;
    this.onDismiss = onDismiss;
    this.onVisibilityChange = onVisibilityChange;
    this.getSurfaceState = getSurfaceState;
    this.getLocale = getLocale;
    this.onState = onState;
    this.now = now;
    this.contextNonceTtlMs = Math.max(1, Number(contextNonceTtlMs) || CONTEXT_NONCE_TTL_MS);
    this.view = null;
    this.loaded = false;
    this.open = false;
    this.appliedViewBounds = null;
    this.nonce = null;
    this.contextMenu = false;
    this.contextNonceUsed = false;
    this.contextNonceExpiresAt = 0;
    this.state = null;
    this.version = 0;
    this.loadRequested = false;
    this.warmed = false;
    this.fallback = false;
    this.fallbackLoadRequested = false;
  }

  surfaceState() {
    const state = this.getSurfaceState?.() || this._surfaceState;
    return state && typeof state === 'object' && !Array.isArray(state) ? state : null;
  }

  viewBounds(viewport = {}) {
    const fullBounds = {
      x: 0,
      y: 0,
      width: Math.max(1, integer(viewport.width, 1)),
      height: Math.max(1, integer(viewport.height, 1)),
    };
    if (this.state?.boundsMode !== 'panel' || !this.state.bounds) return fullBounds;
    const panelBounds = normalizedRect(this.state.bounds);
    const localOffset = tabPreviewLocalOffset(this.state.surfaceType, panelBounds);
    return {
      x: Math.max(0, integer(panelBounds.x - localOffset.x)),
      y: Math.max(0, integer(panelBounds.y - localOffset.y)),
      width: Math.max(1, integer(panelBounds.width + localOffset.x, 1)),
      height: Math.max(1, integer(panelBounds.height + localOffset.y, 1)),
    };
  }

  // setBounds forces a compositor relayout: skip it when nothing changed so
  // hover refreshes don't churn the GPU process.
  applyViewBounds(view, bounds) {
    const prev = this.appliedViewBounds;
    if (prev && prev.x === bounds.x && prev.y === bounds.y && prev.width === bounds.width && prev.height === bounds.height) return false;
    try {
      view.setBounds?.(bounds);
    } catch {
      return false;
    }
    this.appliedViewBounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    return true;
  }

  ownsWebContents(webContents) {
    return Boolean(this.view?.webContents && webContents && this.view.webContents.id === webContents.id);
  }

  ensureView() {
    if (this.view || typeof this.createView !== 'function') return this.view;
    this.view = this.createView({ ownerId: this.ownerId });
    this.view.setVisible?.(false);
    this.view.webContents?.on?.('did-finish-load', () => this.handleReady());
    this.view.webContents?.on?.('did-fail-load', (...args) => this.handleLoadFailure(...args));
    return this.view;
  }

  warmUp() {
    this.warmed = true;
    this.loadOnce();
    return this.view;
  }

  handleReady() {
    this.loaded = true;
    this.fallback = this.fallbackLoadRequested;
    this.view?.setVisible?.(false);
    this.view?.webContents?.send?.('overlay:ready');
    this.sendState();
    if (this.open) {
      this.view?.setVisible?.(true);
      if (this.state?.focus !== false) this.view?.webContents?.focus?.();
    }
    this.onState(this);
    return true;
  }

  handleLoadFailure(_event, _errorCode, _errorDescription, _validatedURL, isMainFrame = true) {
    if (isMainFrame === false) return false;
    this.loaded = false;
    this.fallback = true;
    this.view?.setVisible?.(false);
    if (this.open && this.state) {
      this.state.payload = {
        ...(this.state.payload && typeof this.state.payload === 'object' ? this.state.payload : {}),
        fallbackMessage: FALLBACK_MESSAGE,
      };
    }
    this.loadFallbackOnce();
    this.onState(this);
    return true;
  }

  loadFallbackOnce() {
    const view = this.view;
    const loadURL = view?.webContents?.loadURL;
    if (this.fallbackLoadRequested || typeof loadURL !== 'function') return false;
    this.fallbackLoadRequested = true;
    try {
      Promise.resolve(loadURL.call(view.webContents, fallbackUrl())).catch(() => {});
    } catch {
      // A destroyed view cannot be recovered; it remains hidden and stale content is never shown.
    }
    return true;
  }

  loadOnce() {
    const view = this.ensureView();
    if (this.loadRequested || !view || !this.overlayUrl) return;
    this.loadRequested = true;
    try {
      if (typeof view.webContents.loadFile === 'function') Promise.resolve(view.webContents.loadFile(this.overlayUrl)).catch(() => {});
      else if (typeof view.webContents.loadURL === 'function') Promise.resolve(view.webContents.loadURL(this.overlayUrl)).catch(() => {});
    } catch {
      this.handleLoadFailure();
    }
  }

  show({ surfaceType = 'menu', payload = {}, bounds = null, invokingWebContents = null, focus = true } = {}) {
    const view = this.ensureView();
    if (!view || !this.container) return null;
    const selectedSurface = SURFACE_TYPES.has(surfaceType) ? surfaceType : 'menu';
    this.loadOnce();
    // Same-surface refresh (hover previews): swap content in place. Tearing
    // the native view down and up per hover is what froze the browser.
    const reattach = !(this.open && this.state?.surfaceType === selectedSurface);
    if (reattach) {
      if (this.open) view.setVisible?.(false);
      else {
        this.onVisibilityChange(true);
        this.container.addChildView(view);
      }
    }
    this.open = true;
    this.version += 1;
    this.nonce = crypto.randomUUID();
    this.contextMenu = payload?.contextMenu === true;
    this.contextNonceUsed = false;
    this.contextNonceExpiresAt = this.contextMenu ? Number(this.now?.() || Date.now()) + this.contextNonceTtlMs : 0;
    const viewport = this.getViewport?.() || { width: 1, height: 1 };
    const panelSize = {
      width: payload?.panelWidth || payload?.width || 320,
      height: payload?.panelHeight || payload?.height || 180,
    };
    const panelBounds = placeOverlay({ anchor: bounds || {}, size: panelSize, viewport, safeInset: SAFE_INSET });
    this.state = {
      surfaceType: selectedSurface,
      payload: this.fallback ? { ...(payload && typeof payload === 'object' ? payload : {}), fallbackMessage: FALLBACK_MESSAGE } : payload,
      bounds: panelBounds,
      boundsMode: selectedSurface === 'drag-preview' || selectedSurface === 'tab-preview' ? 'panel' : 'viewport',
      localOffset: tabPreviewLocalOffset(selectedSurface, panelBounds),
      anchorBounds: bounds,
      invokingWebContents,
      focus: focus !== false,
      version: this.version,
    };
    this.applyViewBounds(view, this.viewBounds(viewport));
    this.sendState();
    if (this.loaded) {
      if (reattach) view.setVisible?.(true);
      if (this.state.focus && reattach) view.webContents?.focus?.();
    }
    this.onState(this);
    return { nonce: this.nonce, state: this.getState() };
  }

  sendState() {
    if (!this.open || !this.state || !this.loaded) return false;
    const message = {
      open: this.open,
      surfaceType: this.state.surfaceType,
      payload: this.state.payload,
      nonce: this.nonce,
      bounds: this.state.bounds,
      boundsMode: this.state.boundsMode,
      localOffset: this.state.localOffset || { x: 0, y: 0 },
    };
    const locale = this.getLocale?.();
    if (locale && locale !== 'system') message.language = locale;
    if (this.warmed) {
      message.version = this.state.version;
      message.fallback = this.fallback;
    }
    const surface = this.surfaceState();
    if (surface) {
      message.surface = surface;
      message.theme = surface.theme;
      message.frostedTier = surface.frostedTier;
      message.frostedReason = surface.frostedReason;
      message.frostedState = surface.frostedState;
      message.frostedPreference = surface.frostedPreference;
      message.accessibility = surface.accessibility;
      message.revision = surface.revision;
    }
    this.view?.webContents?.send?.('overlay:state', message);
    return true;
  }

  updateViewport() {
    if (!this.open || !this.state || !this.view) return false;
    const viewport = this.getViewport?.() || { width: 1, height: 1 };
    const panelBounds = placeOverlay({
      anchor: this.state.anchorBounds || {},
      size: {
        width: this.state.payload?.panelWidth || this.state.payload?.width || 320,
        height: this.state.payload?.panelHeight || this.state.payload?.height || 180,
      },
      viewport,
      safeInset: SAFE_INSET,
    });
    this.state.bounds = panelBounds;
    this.state.localOffset = tabPreviewLocalOffset(this.state.surfaceType, panelBounds);
    this.version += 1;
    this.state.version = this.version;
    this.applyViewBounds(this.view, this.viewBounds(viewport));
    this.sendState();
    this.onState(this);
    return true;
  }

  updateAnchor(bounds = null) {
    if (!this.open || !this.state || !this.view) return false;
    if (!bounds || typeof bounds !== 'object') {
      this.dismiss();
      return false;
    }
    const nextAnchor = normalizedRect(bounds);
    const previousAnchor = this.state.anchorBounds;
    if (previousAnchor
      && previousAnchor.x === nextAnchor.x
      && previousAnchor.y === nextAnchor.y
      && previousAnchor.width === nextAnchor.width
      && previousAnchor.height === nextAnchor.height) return false;
    this.state.anchorBounds = nextAnchor;
    const viewport = this.getViewport?.() || { width: 1, height: 1 };
    this.state.bounds = placeOverlay({
      anchor: this.state.anchorBounds,
      size: {
        width: this.state.payload?.panelWidth || this.state.payload?.width || 320,
        height: this.state.payload?.panelHeight || this.state.payload?.height || 180,
      },
      viewport,
      safeInset: SAFE_INSET,
    });
    this.state.localOffset = tabPreviewLocalOffset(this.state.surfaceType, this.state.bounds);
    this.version += 1;
    this.state.version = this.version;
    this.applyViewBounds(this.view, this.viewBounds(viewport));
    this.sendState();
    this.onState(this);
    return true;
  }

  setSurfaceState(state = null) {
    this._surfaceState = state && typeof state === 'object' && !Array.isArray(state) ? state : null;
    if (!this.open) return true;
    this.sendState();
    this.onState(this);
    return true;
  }

  handleAction({ nonce, action, payload = {} } = {}) {
    if (!this.open || nonce !== this.nonce || typeof action !== 'string') return { ok: false, code: 'STALE_OVERLAY_NONCE' };
    if (this.contextMenu && (this.contextNonceUsed || Number(this.now?.() || Date.now()) >= this.contextNonceExpiresAt)) {
      return { ok: false, code: 'STALE_CONTEXT_NONCE' };
    }
    if (this.contextMenu && action !== 'dismiss') this.contextNonceUsed = true;
    const result = this.onAction({ ownerId: this.ownerId, action, payload, state: this.state });
    if (result && typeof result.then === 'function') return result.then((value) => ({ ok: true, result: value }));
    return { ok: true, result };
  }

  dismiss() {
    if (!this.open) return false;
    const dismissedState = this.state;
    const invokingWebContents = dismissedState?.invokingWebContents;
    this.onDismiss(dismissedState);
    this.view?.setVisible?.(false);
    this.container?.removeChildView?.(this.view);
    this.open = false;
    this.nonce = null;
    this.contextMenu = false;
    this.contextNonceUsed = false;
    this.contextNonceExpiresAt = 0;
    this.state = null;
    this.version += 1;
    this.appliedViewBounds = null;
    this.onVisibilityChange(false);
    try { invokingWebContents?.focus?.(); } catch { /* The owning window may already be destroyed during teardown. */ }
    this.onState(this);
    return true;
  }

  destroy() {
    this.dismiss();
    this.view?.webContents?.close?.();
    this.view = null;
    this.loaded = false;
    this.loadRequested = false;
    this.warmed = false;
    this.fallback = false;
    this.fallbackLoadRequested = false;
    return true;
  }

  getState() {
    const state = {
      open: this.open,
      surfaceType: this.state?.surfaceType || null,
      bounds: this.state?.bounds || null,
      boundsMode: this.state?.boundsMode || null,
      localOffset: this.state?.localOffset || { x: 0, y: 0 },
      pending: Boolean(this.open && !this.loaded && !this.fallback),
      nonce: this.open ? this.nonce : null,
      version: this.open ? this.state?.version ?? null : null,
      fallback: Boolean(this.open && this.fallback),
    };
    const surface = this.surfaceState();
    if (surface) state.surface = surface;
    return state;
  }
}

module.exports = { CONTEXT_NONCE_TTL_MS, OverlayController, SAFE_INSET, SURFACE_TYPES, placeOverlay };
