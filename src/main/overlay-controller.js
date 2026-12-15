'use strict';

const crypto = require('node:crypto');
const { clamp } = require('./util.js');

const SAFE_INSET = 8;
const SURFACE_TYPES = new Set(['menu', 'listbox', 'sheet', 'toast', 'drag-preview', 'placement', 'app-actions', 'permission']);
const FALLBACK_MESSAGE = 'This overlay could not be displayed. Close it and try again.';
const CONTEXT_NONCE_TTL_MS = 30_000;

const num = (v, f = 0) => (Number.isFinite(Number(v)) ? Number(v) : f);
const int = (v, f = 0) => Math.round(num(v, f));
const rectOf = (v = {}) => ({ x: num(v.x), y: num(v.y), width: Math.max(0, num(v.width)), height: Math.max(0, num(v.height)) });

function placeOverlay({ anchor = {}, size = {}, viewport = {}, safeInset = SAFE_INSET } = {}) {
  const inset = Math.max(0, int(safeInset, SAFE_INSET));
  const vw = Math.max(1, int(viewport.width, 1));
  const vh = Math.max(1, int(viewport.height, 1));
  const width = clamp(Math.max(1, int(size.width, 320)), 1, Math.max(1, vw - inset * 2));
  const height = clamp(Math.max(1, int(size.height, 180)), 1, Math.max(1, vh - inset * 2));
  const t = rectOf(anchor);
  const px = t.x + t.width + width <= vw - inset ? t.x : t.x + t.width - width;
  const py = t.y + t.height + height <= vh - inset ? t.y + t.height + inset : t.y - height - inset;
  return {
    x: clamp(int(px, inset), inset, Math.max(inset, vw - inset - width)),
    y: clamp(int(py, inset), inset, Math.max(inset, vh - inset - height)),
    width,
    height,
  };
}

class OverlayController {
  constructor(opts = {}) {
    this.ownerId = opts.ownerId;
    this.container = opts.container;
    this.createView = opts.createView || null;
    this.overlayUrl = opts.overlayUrl || null;
    this.getViewport = opts.getViewport || (() => ({ width: 1, height: 1 }));
    this.onAction = opts.onAction || (() => {});
    this.onDismiss = opts.onDismiss || (() => {});
    this.onVisibilityChange = opts.onVisibilityChange || (() => {});
    this.getSurfaceState = opts.getSurfaceState || (() => null);
    this.getLocale = opts.getLocale || (() => 'system');
    this.onState = opts.onState || (() => {});
    this.now = opts.now || (() => Date.now());
    this.contextNonceTtlMs = Math.max(1, Number(opts.contextNonceTtlMs) || CONTEXT_NONCE_TTL_MS);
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
    const s = this.getSurfaceState?.() || this._surfaceState;
    return s && typeof s === 'object' && !Array.isArray(s) ? s : null;
  }

  viewBounds(viewport = {}) {
    if (this.state?.boundsMode !== 'panel' || !this.state.bounds) {
      return { x: 0, y: 0, width: Math.max(1, int(viewport.width, 1)), height: Math.max(1, int(viewport.height, 1)) };
    }
    const b = rectOf(this.state.bounds);
    return { x: Math.max(0, int(b.x)), y: Math.max(0, int(b.y)), width: Math.max(1, int(b.width, 1)), height: Math.max(1, int(b.height, 1)) };
  }

  applyViewBounds(view, bounds) {
    const p = this.appliedViewBounds;
    if (p && p.x === bounds.x && p.y === bounds.y && p.width === bounds.width && p.height === bounds.height) return false;
    try { view.setBounds?.(bounds); } catch { return false; }
    this.appliedViewBounds = { ...bounds };
    return true;
  }

  ownsWebContents(wc) { return Boolean(this.view?.webContents && wc && this.view.webContents.id === wc.id); }

  ensureView() {
    if (this.view || typeof this.createView !== 'function') return this.view;
    this.view = this.createView({ ownerId: this.ownerId });
    this.view.setVisible?.(false);
    this.view.webContents?.on?.('dom-ready', () => this.handleReady());
    this.view.webContents?.on?.('did-finish-load', () => this.handleReady());
    this.view.webContents?.on?.('did-fail-load', (...a) => this.handleLoadFailure(...a));
    this.view.webContents?.on?.('render-process-gone', () => { this.loaded = false; this.loadRequested = false; this.loadOnce(); });
    return this.view;
  }

  warmUp() { this.warmed = true; this.loadOnce(); return this.view; }

  handleReady() {
    const first = !this.loaded;
    this.loaded = true;
    this.fallback = this.fallbackLoadRequested;
    if (!first) { this.onState(this); return true; }
    this.view?.setVisible?.(false);
    this.view?.webContents?.send?.('overlay:ready');
    this.sendState();
    if (this.open) {
      if (Array.isArray(this.container?.children) && this.container.children.at(-1) !== this.view) this.container?.addChildView?.(this.view);
      this.view?.setVisible?.(true);
      if (this.state?.focus !== false) this.view?.webContents?.focus?.();
    }
    this.onState(this);
    return true;
  }

  handleLoadFailure(_e, _code, _desc, _url, isMainFrame = true) {
    if (isMainFrame === false) return false;
    this.loaded = false; this.fallback = true;
    this.view?.setVisible?.(false);
    if (this.open && this.state) this.state.payload = { ...(this.state.payload || {}), fallbackMessage: FALLBACK_MESSAGE };
    if (!this.fallbackLoadRequested && typeof this.view?.webContents?.loadURL === 'function') {
      this.fallbackLoadRequested = true;
      const html = `<!doctype html><html><body style="margin:0;display:grid;place-items:center;height:100vh;background:#111;color:#fff;font:14px system-ui">${FALLBACK_MESSAGE}</body></html>`;
      try { Promise.resolve(this.view.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)).catch(() => {}); } catch {}
    }
    this.onState(this);
    return true;
  }

  loadOnce() {
    const view = this.ensureView();
    if (this.loadRequested || !view || !this.overlayUrl) return;
    this.loadRequested = true;
    try {
      const fn = typeof view.webContents.loadFile === 'function' ? 'loadFile' : 'loadURL';
      Promise.resolve(view.webContents[fn]?.(this.overlayUrl)).catch(() => {});
    } catch { this.handleLoadFailure(); }
  }

  show({ surfaceType = 'menu', payload = {}, bounds = null, invokingWebContents = null, focus = true } = {}) {
    const view = this.ensureView();
    if (!view || !this.container) return null;
    const selected = SURFACE_TYPES.has(surfaceType) ? surfaceType : 'menu';
    this.loadOnce();
    const reattach = !(this.open && this.state?.surfaceType === selected);
    if (reattach) {
      if (this.open) view.setVisible?.(false);
      else { this.onVisibilityChange(true); this.container.addChildView(view); }
    }
    if (Array.isArray(this.container.children) && this.container.children.at(-1) !== view) this.container.addChildView(view);
    this.open = true;
    this.version += 1;
    this.nonce = crypto.randomUUID();
    this.contextMenu = payload?.contextMenu === true;
    this.contextNonceUsed = false;
    this.contextNonceExpiresAt = this.contextMenu ? Number(this.now?.() || Date.now()) + this.contextNonceTtlMs : 0;
    const viewport = this.getViewport?.() || { width: 1, height: 1 };
    const panelSize = { width: payload?.panelWidth || payload?.width || 320, height: payload?.panelHeight || payload?.height || 180 };
    const boundsMode = (selected === 'drag-preview' || payload?.boundsMode === 'panel') ? 'panel' : 'viewport';
    const panelBounds = boundsMode === 'panel' && bounds
      ? rectOf(bounds)
      : placeOverlay({ anchor: bounds || {}, size: panelSize, viewport, safeInset: SAFE_INSET });
    this.state = {
      surfaceType: selected,
      payload: this.fallback ? { ...(payload || {}), fallbackMessage: FALLBACK_MESSAGE } : payload,
      bounds: panelBounds, boundsMode, localOffset: { x: 0, y: 0 },
      anchorBounds: bounds, invokingWebContents, focus: focus !== false, version: this.version,
    };
    this.applyViewBounds(view, this.viewBounds(viewport));
    this.sendState();
    if (this.loaded) {
      view.setVisible?.(true);
      if (this.state.focus && reattach) view.webContents?.focus?.();
    }
    this.onState(this);
    return { nonce: this.nonce, state: this.getState() };
  }

  sendState() {
    if (!this.open || !this.state || !this.loaded) return false;
    const msg = {
      open: this.open, surfaceType: this.state.surfaceType, payload: this.state.payload,
      nonce: this.nonce, bounds: this.state.bounds, boundsMode: this.state.boundsMode,
      localOffset: this.state.localOffset || { x: 0, y: 0 },
    };
    const locale = this.getLocale?.();
    if (locale && locale !== 'system') msg.language = locale;
    if (this.warmed) { msg.version = this.state.version; msg.fallback = this.fallback; }
    const s = this.surfaceState();
    if (s) Object.assign(msg, { surface: s, theme: s.theme, accessibility: s.accessibility, revision: s.revision });
    this.view?.webContents?.send?.('overlay:state', msg);
    return true;
  }

  updateViewport() {
    if (!this.open || !this.state || !this.view) return false;
    const viewport = this.getViewport?.() || { width: 1, height: 1 };
    if (this.state.boundsMode !== 'panel') {
      this.state.bounds = placeOverlay({
        anchor: this.state.anchorBounds || {},
        size: { width: this.state.payload?.panelWidth || this.state.payload?.width || 320, height: this.state.payload?.panelHeight || this.state.payload?.height || 180 },
        viewport, safeInset: SAFE_INSET,
      });
    }
    this.version += 1; this.state.version = this.version;
    this.applyViewBounds(this.view, this.viewBounds(viewport));
    this.sendState();
    this.onState(this);
    return true;
  }

  updateAnchor(bounds = null) {
    if (!this.open || !this.state || !this.view) return false;
    if (!bounds || typeof bounds !== 'object') { this.dismiss(); return false; }
    const next = rectOf(bounds), prev = this.state.anchorBounds;
    if (prev && prev.x === next.x && prev.y === next.y && prev.width === next.width && prev.height === next.height) return false;
    this.state.anchorBounds = next;
    return this.updateViewport();
  }

  setSurfaceState(state = null) {
    this._surfaceState = state && typeof state === 'object' && !Array.isArray(state) ? state : null;
    if (this.open) { this.sendState(); this.onState(this); }
    return true;
  }

  handleAction({ nonce, action, payload = {} } = {}) {
    if (!this.open || nonce !== this.nonce || typeof action !== 'string') return { ok: false, code: 'STALE_OVERLAY_NONCE' };
    if (this.contextMenu && (this.contextNonceUsed || Number(this.now?.() || Date.now()) >= this.contextNonceExpiresAt)) {
      return { ok: false, code: 'STALE_CONTEXT_NONCE' };
    }
    if (this.contextMenu && action !== 'dismiss') this.contextNonceUsed = true;
    const res = this.onAction({ ownerId: this.ownerId, action, payload, state: this.state });
    return res && typeof res.then === 'function' ? res.then((v) => ({ ok: true, result: v })) : { ok: true, result: res };
  }

  dismiss() {
    if (!this.open) return false;
    const prev = this.state;
    this.onDismiss(prev);
    this.view?.setVisible?.(false);
    this.container?.removeChildView?.(this.view);
    this.open = false; this.nonce = null; this.contextMenu = false; this.contextNonceUsed = false;
    this.contextNonceExpiresAt = 0; this.state = null; this.version += 1; this.appliedViewBounds = null;
    this.onVisibilityChange(false);
    try { prev?.invokingWebContents?.focus?.(); } catch {}
    this.onState(this);
    return true;
  }

  destroy() {
    this.dismiss();
    try { this.view?.webContents?.close?.(); } catch {}
    this.view = null; this.loaded = this.loadRequested = this.warmed = this.fallback = this.fallbackLoadRequested = false;
    return true;
  }

  getState() {
    const out = {
      open: this.open, surfaceType: this.state?.surfaceType || null,
      bounds: this.state?.bounds || null, boundsMode: this.state?.boundsMode || null,
      localOffset: this.state?.localOffset || { x: 0, y: 0 },
      pending: Boolean(this.open && !this.loaded && !this.fallback),
      nonce: this.open ? this.nonce : null, version: this.open ? this.state?.version ?? null : null,
      fallback: Boolean(this.open && this.fallback),
    };
    const s = this.surfaceState();
    if (s) out.surface = s;
    return out;
  }
}

module.exports = { CONTEXT_NONCE_TTL_MS, OverlayController, SAFE_INSET, SURFACE_TYPES, placeOverlay };
