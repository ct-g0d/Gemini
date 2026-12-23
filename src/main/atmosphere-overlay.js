'use strict';

const path = require('node:path');

class AtmosphereOverlay {
  constructor({ parentWindow, BrowserWindow, preloadPath, htmlPath, enabled = true } = {}) {
    this.parentWindow = parentWindow || null;
    this.BrowserWindow = BrowserWindow || null;
    this.preloadPath = preloadPath || path.join(__dirname, '../atmosphere-preload.js');
    this.htmlPath = htmlPath || path.join(__dirname, '../renderer/atmosphere.html');
    this.enabled = Boolean(enabled && parentWindow && BrowserWindow);
    this.win = null;
    this.loaded = false;
    this.destroyed = false;
    this.suppressed = false;
    this.lastPayload = null;
    this.lastBoundsKey = '';

    if (this.enabled && this.parentWindow) {
      const syncB = () => this.syncBounds();
      const hideWin = () => this.hide();
      const syncVis = () => this.syncVisibility();
      this._bindings = [
        ['move', syncB], ['moved', syncB],
        ['resize', syncB], ['resized', syncB],
        ['maximize', syncB], ['unmaximize', syncB],
        ['enter-full-screen', syncB], ['leave-full-screen', syncB],
        ['minimize', hideWin], ['hide', hideWin],
        ['show', syncVis], ['restore', syncVis],
        ['closed', () => this.destroy()],
      ];
      for (const [ev, fn] of this._bindings) this.parentWindow.on?.(ev, fn);
    } else {
      this._bindings = [];
    }
  }

  ensureWindow() {
    if (!this.enabled || this.destroyed || this.parentWindow?.isDestroyed?.()) return null;
    if (this.win && !this.win.isDestroyed?.()) return this.win;
    const b = this.parentWindow.getContentBounds?.() || { x: 0, y: 0, width: 1280, height: 800 };
    const win = new this.BrowserWindow({
      parent: this.parentWindow,
      ...(process.platform === 'win32' ? { type: 'toolbar' } : {}),
      x: Math.round(b.x),
      y: Math.round(b.y),
      width: Math.max(1, Math.round(b.width)),
      height: Math.max(1, Math.round(b.height)),
      transparent: true,
      frame: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      opacity: 0,
      backgroundColor: '#00000000',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: true,
        preload: this.preloadPath,
      },
    });
    try { win.setIgnoreMouseEvents?.(true); } catch {}
    win.on?.('closed', () => { if (this.win === win) { this.win = null; this.loaded = false; } });
    win.webContents?.on?.('did-finish-load', () => {
      this.loaded = true;
      this.pushPayload();
      this.syncVisibility();
    });
    try { Promise.resolve(win.loadFile(this.htmlPath)).catch(() => {}); } catch {}
    this.win = win;
    this.lastBoundsKey = `${Math.round(b.x)},${Math.round(b.y)},${Math.max(1, Math.round(b.width))},${Math.max(1, Math.round(b.height))}`;
    return win;
  }

  ownsWebContents(wc) {
    return Boolean(wc && this.win && !this.win.isDestroyed?.() && this.win.webContents === wc);
  }

  handleReady() {
    this.loaded = true;
    this.pushPayload();
    this.syncVisibility();
  }

  isActiveTheme() {
    const atmo = this.lastPayload?.atmosphere;
    return Boolean(atmo && atmo !== 'off');
  }

  pushPayload() {
    if (!this.win || this.win.isDestroyed?.() || !this.loaded || !this.lastPayload) return;
    const payload = this.isActiveTheme()
      ? { ...this.lastPayload, paused: Boolean(this.suppressed) }
      : { ...this.lastPayload, atmosphere: 'off', paused: true };
    try { this.win.webContents?.send?.('atmosphere:sync', payload); } catch {}
  }

  sync(payload = {}) {
    if (!this.enabled || this.destroyed) return false;
    this.lastPayload = { ...payload };
    if (!this.isActiveTheme()) {
      if (this.win && !this.win.isDestroyed?.()) {
        try { this.win.destroy?.(); } catch {}
        this.win = null;
        this.loaded = false;
        this.lastBoundsKey = '';
      }
      return true;
    }
    this.ensureWindow();
    this.syncBounds();
    this.pushPayload();
    this.syncVisibility();
    return true;
  }

  pulse(kind) {
    if (!this.win || this.win.isDestroyed?.() || !this.loaded || this.suppressed || !this.isActiveTheme()) return false;
    try { this.win.webContents?.send?.('atmosphere:pulse', kind); return true; } catch { return false; }
  }

  setSuppressed(flag) {
    const next = Boolean(flag);
    if (next === this.suppressed) return;
    this.suppressed = next;
    this.pushPayload();
    this.syncVisibility();
  }

  syncBounds() {
    if (!this.win || this.win.isDestroyed?.() || !this.parentWindow || this.parentWindow.isDestroyed?.()) return;
    if (this.parentWindow.isMinimized?.()) { this.hide(); return; }
    const b = this.parentWindow.getContentBounds?.();
    if (!b || b.width < 1 || b.height < 1) return;
    const next = { x: Math.round(b.x), y: Math.round(b.y), width: Math.max(1, Math.round(b.width)), height: Math.max(1, Math.round(b.height)) };
    const key = `${next.x},${next.y},${next.width},${next.height}`;
    if (key === this.lastBoundsKey) return;
    this.lastBoundsKey = key;
    try { this.win.setBounds?.(next); } catch {}
  }

  syncVisibility() {
    if (!this.win || this.win.isDestroyed?.() || !this.parentWindow || this.parentWindow.isDestroyed?.()) return;
    const parentVisible = !this.parentWindow.isMinimized?.() && Boolean(this.parentWindow.isVisible?.());
    if (!this.isActiveTheme() || !parentVisible) {
      this.hide();
      return;
    }
    this.syncBounds();
    try {
      this.win.setIgnoreMouseEvents?.(true);
      if (this.suppressed) {
        try { this.win.webContents?.setBackgroundThrottling?.(true); } catch {}
        this.win.setOpacity?.(0);
        if (!this.win.isVisible?.()) this.win.showInactive?.();
        return;
      }
      try { this.win.webContents?.setBackgroundThrottling?.(false); } catch {}
      if (!this.win.isVisible?.()) {
        this.win.setOpacity?.(0);
        this.win.showInactive?.();
      }
      if (this.loaded) this.win.setOpacity?.(1);
    } catch {}
  }

  hide() {
    if (!this.win || this.win.isDestroyed?.()) return;
    try {
      this.win.webContents?.setBackgroundThrottling?.(true);
      this.win.setOpacity?.(0);
      if (this.win.isVisible?.()) this.win.hide?.();
    } catch {}
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const [ev, fn] of this._bindings) {
      try { this.parentWindow?.removeListener?.(ev, fn); } catch {}
    }
    this._bindings = [];
    if (this.win && !this.win.isDestroyed?.()) {
      try { this.win.destroy?.(); } catch {}
    }
    this.win = null;
    this.loaded = false;
  }
}

module.exports = { AtmosphereOverlay };
