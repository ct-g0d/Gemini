'use strict';

const crypto = require('node:crypto');
const { clamp } = require('./util.js');

const SAFE_INSET = 8;
const SURFACE_TYPES = new Set(['menu', 'bubble', 'omnibox', 'html-mirror', 'listbox', 'sheet', 'toast', 'drag-preview', 'placement', 'app-actions', 'permission', 'auth']);
const MODAL_SURFACES = new Set(['permission', 'sheet', 'auth']);
const FALLBACK_MESSAGE = 'This overlay could not be displayed. Close it and try again.';
const CONTEXT_NONCE_TTL_MS = 30_000;

const num = (v, f = 0) => (Number.isFinite(Number(v)) ? Number(v) : f);
const int = (v, f = 0) => Math.round(num(v, f));
const rectOf = (v = {}) => ({ x: num(v.x), y: num(v.y), width: Math.max(0, num(v.width)), height: Math.max(0, num(v.height)) });

function placeOverlay({ anchor = {}, size = {}, viewport = {}, safeInset = SAFE_INSET } = {}) {
  const inset = Math.max(0, int(safeInset, SAFE_INSET));
  const vw = Math.max(1, int(viewport.width, 1)), vh = Math.max(1, int(viewport.height, 1));
  const width = clamp(Math.max(1, int(size.width, 320)), 1, Math.max(1, vw - inset * 2));
  const height = clamp(Math.max(1, int(size.height, 180)), 1, Math.max(1, vh - inset * 2));
  const t = rectOf(anchor);
  const px = t.x + t.width + width <= vw - inset ? t.x : t.x + t.width - width;
  const py = t.y + t.height + height <= vh - inset ? t.y + t.height + inset : t.y - height - inset;
  return { x: clamp(int(px, inset), inset, Math.max(inset, vw - inset - width)), y: clamp(int(py, inset), inset, Math.max(inset, vh - inset - height)), width, height };
}

class OverlayController {
  constructor(opts = {}) {
    Object.assign(this, {
      ownerId: opts.ownerId, container: opts.container, createView: opts.createView || null, overlayUrl: opts.overlayUrl || null,
      getViewport: opts.getViewport || (() => ({ width: 1, height: 1 })), onAction: opts.onAction || (() => {}),
      onBeforeInput: typeof opts.onBeforeInput === 'function' ? opts.onBeforeInput : null,
      onDismiss: opts.onDismiss || (() => {}), onVisibilityChange: opts.onVisibilityChange || (() => {}),
      getSurfaceState: opts.getSurfaceState || (() => null), getLocale: opts.getLocale || (() => 'system'),
      getFocusedWebContents: typeof opts.getFocusedWebContents === 'function'
        ? opts.getFocusedWebContents
        : (() => { try { return require('electron').webContents?.getFocusedWebContents?.() || null; } catch { return null; } }),
      onState: opts.onState || (() => {}), now: opts.now || (() => Date.now()),
      contextNonceTtlMs: Math.max(1, Number(opts.contextNonceTtlMs) || CONTEXT_NONCE_TTL_MS),
      view: null, loaded: false, open: false, appliedViewBounds: null, nonce: null, contextMenu: false,
      contextNonceUsed: false, contextNonceExpiresAt: 0, state: null, version: 0, loadRequested: false,
      warmed: false, fallback: false, fallbackLoadRequested: false, idleTimer: null,
      revealFallbackTimer: null, pendingRevealVersion: 0, pendingRevealFocus: false,
      _nonFocusRestoreWc: null, _suppressAutoFocus: false, _autoFocusReleaseTimer: null,
    });
  }

  surfaceState() { const s = this.getSurfaceState?.() || this._surfaceState; return s && typeof s === 'object' && !Array.isArray(s) ? s : null; }
  viewBounds(vp = {}) {
    if (this.state?.boundsMode !== 'panel' || !this.state.bounds) return { x: 0, y: 0, width: Math.max(1, int(vp.width, 1)), height: Math.max(1, int(vp.height, 1)) };
    const b = rectOf(this.state.bounds);
    return { x: Math.max(0, int(b.x)), y: Math.max(0, int(b.y)), width: Math.max(1, int(b.width, 1)), height: Math.max(1, int(b.height, 1)) };
  }
  applyViewBounds(view, b) {
    const p = this.appliedViewBounds;
    if (p && p.x === b.x && p.y === b.y && p.width === b.width && p.height === b.height) return false;
    try { view.setBounds?.(b); } catch { return false; }
    this.appliedViewBounds = { ...b }; return true;
  }
  ownsWebContents(wc) { return Boolean(this.view?.webContents && wc && this.view.webContents.id === wc.id); }

  ensureView() {
    if (this.view || typeof this.createView !== 'function') return this.view;
    this.view = this.createView({ ownerId: this.ownerId });
    this.view.setVisible?.(false);
    try { this.view.webContents?.setBackgroundThrottling?.(true); } catch {}
    const guardAutoFocus = () => {
      if ((!this.open || this.state?.focus === false) && (this._suppressAutoFocus || !this.loaded)) {
        this.restorePreviousFocusIfStolen();
      }
    };
    this.view.webContents?.on?.('did-navigate', guardAutoFocus);
    this.view.webContents?.on?.('did-frame-finish-load', guardAutoFocus);
    this.view.webContents?.on?.('did-finish-load', () => this.handleReady());
    this.view.webContents?.on?.('did-fail-load', (...a) => this.handleLoadFailure(...a));
    this.view.webContents?.on?.('focus', guardAutoFocus);
    if (this.onBeforeInput) this.view.webContents?.on?.('before-input-event', (e, i) => this.onBeforeInput(e, i));
    this.view.webContents?.on?.('render-process-gone', () => {
      this.loaded = false;
      this.loadRequested = false;
      this.appliedViewBounds = null;
      if (this.open) this.dismiss();
      this.loadOnce();
    });
    return this.view;
  }
  warmUp() { this.warmed = true; this.loadOnce(); return this.view; }

  clearRevealTimer() {
    if (this.revealFallbackTimer) { clearTimeout(this.revealFallbackTimer); this.revealFallbackTimer = null; }
  }

  captureNonFocusRestoreTarget() {
    try {
      const focused = this.getFocusedWebContents?.();
      if (focused && focused !== this.view?.webContents && !focused.isDestroyed?.()) {
        this._nonFocusRestoreWc = focused;
      }
    } catch {}
  }

  armAutoFocusSuppression(ms = 0) {
    this._suppressAutoFocus = true;
    if (this._autoFocusReleaseTimer) { clearTimeout(this._autoFocusReleaseTimer); this._autoFocusReleaseTimer = null; }
    if (ms > 0) {
      this._autoFocusReleaseTimer = setTimeout(() => {
        this._autoFocusReleaseTimer = null;
        this._suppressAutoFocus = false;
      }, ms);
      this._autoFocusReleaseTimer.unref?.();
    }
  }

  restorePreviousFocusIfStolen() {
    if (this.open && this.state?.focus !== false) return false;
    const ovWc = this.view?.webContents;
    const prev = this._nonFocusRestoreWc;
    if (!prev || prev === ovWc || prev.isDestroyed?.()) return false;
    const ovFocused = Boolean(ovWc?.isFocused?.());
    const prevLost = typeof prev.isFocused === 'function' ? !prev.isFocused() : ovFocused;
    if (!ovFocused && !prevLost) return false;
    try { prev.focus?.(); return true; } catch {}
    return false;
  }

  revealNow(shouldFocus = false) {
    this.clearRevealTimer();
    this.pendingRevealVersion = 0;
    this.pendingRevealFocus = false;
    if (!this.open || !this.view) return false;
    const wantFocus = Boolean(shouldFocus && this.state?.focus !== false);
    if (!wantFocus) {
      this.captureNonFocusRestoreTarget();
      this.armAutoFocusSuppression(120);
    } else {
      this._suppressAutoFocus = false;
      if (this._autoFocusReleaseTimer) { clearTimeout(this._autoFocusReleaseTimer); this._autoFocusReleaseTimer = null; }
    }
    this.ensureOnTop();
    this.view.setVisible?.(true);
    if (this.state) {
      const b = this.viewBounds(this.state.viewport || this.getViewport?.() || {});
      try { this.view.setBounds?.(b); this.appliedViewBounds = { ...b }; } catch {}
      try { this.view.webContents?.invalidate?.(); } catch {}
    }
    if (wantFocus) this.view.webContents?.focus?.();
    else this.restorePreviousFocusIfStolen();
    return true;
  }

  schedulePaintReveal(version, shouldFocus = false) {
    this.clearRevealTimer();
    this.pendingRevealVersion = version;
    this.pendingRevealFocus = Boolean(shouldFocus);
    this.revealFallbackTimer = setTimeout(() => {
      this.revealFallbackTimer = null;
      if (this.open && this.pendingRevealVersion === version) this.revealNow(this.pendingRevealFocus);
    }, 64);
    this.revealFallbackTimer.unref?.();
  }

  handlePainted(version) {
    if (!this.open || !this.view) return false;
    if (Number.isInteger(version) && this.state?.version && version < this.state.version) return false;
    if (this.pendingRevealVersion) return this.revealNow(this.pendingRevealFocus);
    return true;
  }

  ensureOnTop() {
    if (!this.open || !this.view || !this.container) return false;
    const ch = this.container.children;
    if (Array.isArray(ch) && ch.at(-1) === this.view) return true;
    try { this.container.removeChildView?.(this.view); } catch {}
    try { this.container.addChildView?.(this.view); return true; } catch { return false; }
  }

  handleReady() {
    const first = !this.loaded;
    this.loaded = true; this.fallback = this.fallbackLoadRequested;
    if (!first) { this.onState(this); return true; }
    this.view?.setVisible?.(false);
    this.restorePreviousFocusIfStolen();
    if (!this.open || this.state?.focus === false) this.armAutoFocusSuppression(120);
    this.view?.webContents?.send?.('overlay:ready');
    this.sendState();
    if (this.open) {
      this.ensureOnTop();
      if (this.fallback) this.revealNow(this.state?.focus !== false);
      else this.schedulePaintReveal(this.state?.version || this.version, this.state?.focus !== false);
    }
    this.onState(this); return true;
  }

  handleLoadFailure(_e, _c, _d, _u, main = true) {
    if (main === false) return false;
    this.loaded = false; this.fallback = true; this.view?.setVisible?.(false);
    if (this.open && this.state) this.state.payload = { ...(this.state.payload || {}), fallbackMessage: FALLBACK_MESSAGE };
    if (!this.fallbackLoadRequested && typeof this.view?.webContents?.loadURL === 'function') {
      this.fallbackLoadRequested = true;
      try { Promise.resolve(this.view.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><body style="margin:0;display:grid;place-items:center;height:100vh;background:#111;color:#fff;font:14px system-ui">${FALLBACK_MESSAGE}</body></html>`)}`)).catch(() => {}); } catch {}
    }
    this.onState(this); return true;
  }

  loadOnce() {
    const view = this.ensureView();
    if (this.loadRequested || !view || !this.overlayUrl) return;
    if (!this.open || this.state?.focus === false) {
      this.captureNonFocusRestoreTarget();
      this.armAutoFocusSuppression(0);
    }
    this.loadRequested = true;
    try { Promise.resolve(view.webContents[typeof view.webContents.loadFile === 'function' ? 'loadFile' : 'loadURL']?.(this.overlayUrl)).catch(() => {}); } catch { this.handleLoadFailure(); }
  }

  show({ surfaceType = 'menu', payload = {}, bounds = null, invokingWebContents = null, focus = true } = {}) {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    const selected = SURFACE_TYPES.has(surfaceType) ? surfaceType : 'menu';
    // Never let passive/hover overlays clobber an active permission, certificate, password, auth prompt, or context menu
    if (this.open && MODAL_SURFACES.has(this.state?.surfaceType) && !MODAL_SURFACES.has(selected)) return null;
    if (this.open && this.state?.surfaceType === 'menu' && selected === 'html-mirror' && focus === false && payload?.boundsMode === 'panel') return null;
    const view = this.ensureView();
    if (!view || !this.container) return null;
    if (focus === false) {
      this.captureNonFocusRestoreTarget();
      this.armAutoFocusSuppression(0);
    } else {
      this._suppressAutoFocus = false;
      if (this._autoFocusReleaseTimer) { clearTimeout(this._autoFocusReleaseTimer); this._autoFocusReleaseTimer = null; }
    }
    this.loadOnce();
    const wasOpen = this.open;
    const prevState = wasOpen ? this.state : null;
    const prevBoundsMode = prevState?.boundsMode || null;
    const boundsMode = (selected === 'drag-preview' || selected === 'omnibox' || payload?.boundsMode === 'panel') ? 'panel' : 'viewport';
    const reattach = !(wasOpen && prevState?.surfaceType === selected && prevBoundsMode === boundsMode);
    if (prevState && (MODAL_SURFACES.has(prevState.surfaceType) || prevState.surfaceType !== selected)) {
      this.onDismiss(prevState);
    }
    if (reattach) {
      view.setVisible?.(false);
      if (!wasOpen) { this.onVisibilityChange(true); this.container.addChildView(view); }
    }
    try { view.webContents?.setBackgroundThrottling?.(false); } catch {}
    this.open = true; this.version += 1;
    if (reattach || !this.nonce || selected !== 'html-mirror') this.nonce = crypto.randomUUID();
    this.ensureOnTop();
    this.contextMenu = payload?.contextMenu === true; this.contextNonceUsed = false;
    this.contextNonceExpiresAt = this.contextMenu ? Number(this.now?.() || Date.now()) + this.contextNonceTtlMs : 0;
    const vp = this.getViewport?.() || { width: 1, height: 1 };
    const panelSize = { width: payload?.panelWidth || payload?.width || 320, height: payload?.panelHeight || payload?.height || 180 };
    const panelBounds = boundsMode === 'panel' && bounds
      ? rectOf(bounds)
      : (selected === 'menu' && this.contextMenu && bounds)
        ? rectOf(bounds)
        : placeOverlay({ anchor: bounds || {}, size: panelSize, viewport: vp, safeInset: SAFE_INSET });
    this.state = {
      surfaceType: selected, payload: this.fallback ? { ...(payload || {}), fallbackMessage: FALLBACK_MESSAGE } : payload,
      bounds: panelBounds, boundsMode, viewport: vp, localOffset: { x: 0, y: 0 }, anchorBounds: bounds, invokingWebContents,
      focus: focus !== false, version: this.version,
    };
    this.applyViewBounds(view, this.viewBounds(vp));
    this.sendState();
    const focusRequested = this.state.focus && Boolean(payload?.focusSelector) && payload?.focusToken !== prevState?.payload?.focusToken;
    if (this.loaded) {
      if (reattach) this.schedulePaintReveal(this.version, this.state.focus);
      else { view.setVisible?.(true); if (focusRequested) view.webContents?.focus?.(); }
    }
    this.onState(this);
    return { nonce: this.nonce, state: this.getState() };
  }

  sendState() {
    if (!this.open || !this.state || !this.loaded) return false;
    const msg = {
      open: this.open, visible: this.open, surfaceType: this.state.surfaceType, payload: this.state.payload,
      nonce: this.nonce, bounds: this.state.bounds, boundsMode: this.state.boundsMode,
      viewport: this.state.viewport || this.getViewport?.() || { width: 1, height: 1 },
      version: this.state.version, localOffset: this.state.localOffset || { x: 0, y: 0 },
    };
    const locale = this.getLocale?.();
    if (locale && locale !== 'system') msg.language = locale;
    if (this.warmed) { msg.fallback = this.fallback; }
    const s = this.surfaceState();
    if (s) Object.assign(msg, { surface: s, theme: s.theme, accessibility: s.accessibility, revision: s.revision });
    this.view?.webContents?.send?.('overlay:state', msg);
    return true;
  }

  updateViewport() {
    if (!this.open || !this.state || !this.view) return false;
    const vp = this.getViewport?.() || { width: 1, height: 1 };
    this.state.viewport = vp;
    if (this.state.boundsMode !== 'panel' && !(this.state.surfaceType === 'menu' && this.contextMenu)) {
      this.state.bounds = placeOverlay({ anchor: this.state.anchorBounds || {}, size: { width: this.state.payload?.panelWidth || this.state.payload?.width || 320, height: this.state.payload?.panelHeight || this.state.payload?.height || 180 }, viewport: vp, safeInset: SAFE_INSET });
    }
    this.state.version = ++this.version;
    this.ensureOnTop();
    this.applyViewBounds(this.view, this.viewBounds(vp)); this.sendState(); this.onState(this); return true;
  }
  updateAnchor(bounds = null) {
    if (!this.open || !this.state || !this.view) return false;
    if (!bounds || typeof bounds !== 'object') { this.dismiss(); return false; }
    const next = rectOf(bounds), prev = this.state.anchorBounds;
    if (prev && prev.x === next.x && prev.y === next.y && prev.width === next.width && prev.height === next.height) return false;
    this.state.anchorBounds = next; return this.updateViewport();
  }
  setSurfaceState(s = null) { this._surfaceState = s && typeof s === 'object' && !Array.isArray(s) ? s : null; if (this.open) { this.sendState(); this.onState(this); } return true; }

  handleAction({ nonce, action, payload = {} } = {}) {
    if (!this.open || nonce !== this.nonce || typeof action !== 'string') return { ok: false, code: 'STALE_OVERLAY_NONCE' };
    if (this.contextMenu && (this.contextNonceUsed || Number(this.now?.() || Date.now()) >= this.contextNonceExpiresAt)) return { ok: false, code: 'STALE_CONTEXT_NONCE' };
    if (this.contextMenu && action !== 'dismiss') this.contextNonceUsed = true;
    const res = this.onAction({ ownerId: this.ownerId, action, payload, state: this.state });
    return res && typeof res.then === 'function' ? res.then((v) => ({ ok: true, result: v })) : { ok: true, result: res };
  }

  dismiss(onlySurfaceType = null) {
    if (onlySurfaceType && this.state?.surfaceType !== onlySurfaceType) return false;
    this.clearRevealTimer();
    this.pendingRevealVersion = 0;
    this.pendingRevealFocus = false;
    if (!this.open) return false;
    const prev = this.state;
    const focusedBeforeDismiss = (() => {
      try { const f = this.getFocusedWebContents?.(); return (f && f !== this.view?.webContents && !f.isDestroyed?.()) ? f : null; } catch { return null; }
    })();
    this.onDismiss(prev); this.view?.setVisible?.(false); this.container?.removeChildView?.(this.view);
    try { this.view?.webContents?.setBackgroundThrottling?.(true); } catch {}
    this.view?.webContents?.send?.('overlay:state', { open: false, visible: false });
    Object.assign(this, { open: false, nonce: null, contextMenu: false, contextNonceUsed: false, contextNonceExpiresAt: 0, state: null, appliedViewBounds: null });
    this.version += 1; this.onVisibilityChange(false);
    try {
      if (prev?.focus !== false) prev?.invokingWebContents?.focus?.();
      else if (focusedBeforeDismiss && !focusedBeforeDismiss.isDestroyed?.() && !focusedBeforeDismiss.isFocused?.()) focusedBeforeDismiss.focus?.();
    } catch {}
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => { this.idleTimer = null; if (!this.open && this.view) this.destroy(); }, 300_000);
    this.idleTimer.unref?.();
    this.onState(this); return true;
  }
  destroy() {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    if (this._autoFocusReleaseTimer) { clearTimeout(this._autoFocusReleaseTimer); this._autoFocusReleaseTimer = null; }
    this._suppressAutoFocus = false;
    this._nonFocusRestoreWc = null;
    this.dismiss();
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    try { this.view?.webContents?.close?.(); } catch {} Object.assign(this, { view: null, loaded: false, loadRequested: false, warmed: false, fallback: false, fallbackLoadRequested: false }); return true;
  }
  getState() {
    const out = { open: this.open, surfaceType: this.state?.surfaceType || null, bounds: this.state?.bounds || null, boundsMode: this.state?.boundsMode || null, localOffset: this.state?.localOffset || { x: 0, y: 0 }, pending: Boolean(this.open && !this.loaded && !this.fallback), nonce: this.open ? this.nonce : null, version: this.open ? this.state?.version ?? null : null, fallback: Boolean(this.open && this.fallback) };
    const s = this.surfaceState(); if (s) out.surface = s;
    return out;
  }
}

module.exports = { CONTEXT_NONCE_TTL_MS, OverlayController, SAFE_INSET, SURFACE_TYPES, placeOverlay };
