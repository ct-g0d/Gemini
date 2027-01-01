'use strict';

const crypto = require('node:crypto');
const { LOCAL_PAGE_URLS, localPageRouteForUrl, isHttpUrl } = require('./navigation.js');
const { clamp, escapeHtml, nowIso, safeCall } = require('./util.js');

const ZOOM_FACTORS = Object.freeze([0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.33, 1.5, 1.75, 2, 2.5, 3, 4, 5]);
const GROUP_COLORS = Object.freeze(['#3551d2', '#1a73e8', '#1e8e3e', '#d93025', '#e8710a', '#a142f4', '#007b83', '#d01884', '#5f6368']);
const MAX_GROUP_TITLE_LENGTH = 64;
const CONTENT_CORNER_RADIUS = 8;
const WATCHDOG_HANG_TIMEOUT_MS = 45000;
const DEFAULT_SLEEP_IDLE_MS = 180000;
const SAFE_EXTERNAL_PROTOCOL_RE = /^(?:mailto:|tel:)/i;
const MEDIA_SLEEP_GRACE_MS = 30 * 60 * 1000;
const LOCAL_TITLES = { home: 'New Tab', favorites: 'Bookmarks', history: 'History', downloads: 'Downloads', settings: 'Settings', extensions: 'Extensions', 'split-view-new-tab': 'Split View' };

const inputKey = (input = {}) => { const k = String(input.key || ''); return k.length === 1 ? k.toLowerCase() : k; };
const primaryModifierPressed = (input = {}) => (process.platform === 'darwin' ? Boolean(input.meta) : Boolean(input.control));

function zoomActionForInput(input = {}) {
  if (!input || input.type !== 'keyDown' || !primaryModifierPressed(input) || input.alt) return null;
  const k = inputKey(input), c = String(input.code || '');
  if (k === '+' || k === '=' || c === 'Equal' || c === 'NumpadAdd') return 'in';
  if (k === '-' || k === '_' || c === 'Minus' || c === 'NumpadSubtract') return 'out';
  if (k === '0' || c === 'Digit0' || c === 'Numpad0') return 'reset';
  return null;
}

const SHORTCUT_ID_TO_CMD = Object.freeze({
  new_tab: 'new-tab', close_tab: 'close-tab', reopen_tab: 'restore-tab',
  new_window: 'new-window', new_incognito: 'new-private-window', focus_address: 'focus-address',
  copy_url: 'copy-url', find: 'find', bookmarks_bar: 'bookmark-bar',
  toggle_vertical: 'save-or-sidebar', cycle_layout: 'flip-sidebar', toggle_zen: 'toggle-zen',
  history: 'history', downloads: 'downloads', bookmark_manager: 'bookmarks',
});
const DEFAULT_PRIMARY_BINDING_BY_ID = Object.freeze({
  new_tab: 'Ctrl+T', close_tab: 'Ctrl+W', reopen_tab: 'Ctrl+Shift+T',
  new_window: 'Ctrl+N', new_incognito: 'Ctrl+Shift+N', focus_address: 'Ctrl+L',
  copy_url: 'Ctrl+Shift+C', find: 'Ctrl+F', bookmarks_bar: 'Ctrl+Shift+B',
  toggle_vertical: 'Ctrl+S', cycle_layout: 'Alt+Shift+L', toggle_zen: 'Alt+Shift+Z',
  history: 'Ctrl+H', downloads: 'Ctrl+J', bookmark_manager: 'Ctrl+Shift+O',
});
const REPEAT_BLOCKED_CMDS = new Set(['fullscreen', 'devtools', 'save-or-sidebar', 'toggle-zen', 'zen-pin-top', 'flip-sidebar', 'bookmark-bar']);

function parseShortcutCombo(combo = '') {
  const raw = String(combo || '').trim();
  if (!raw) return null;
  let trailingPlus = false;
  let work = raw;
  if (work.endsWith('++')) { trailingPlus = true; work = work.slice(0, -1); }
  const parts = work.split('+').map((p) => p.trim()).filter(Boolean);
  if (trailingPlus) parts.push('+');
  if (!parts.length) return null;
  let mod = false, shift = false, alt = false, key = '';
  for (const part of parts) {
    const low = part.toLowerCase();
    if (low === 'ctrl' || low === 'control' || low === 'cmd' || low === 'command' || low === 'meta' || low === 'cmdorctrl') mod = true;
    else if (low === 'shift') shift = true;
    else if (low === 'alt' || low === 'option') alt = true;
    else if (low === 'plus') key = '+';
    else if (low === 'space' || low === 'spacebar') key = ' ';
    else key = part.length === 1 ? low : part;
  }
  if (!key) return null;
  return { mod, shift, alt, key };
}

function shortcutMatchesInput(parsed, input = {}) {
  if (!parsed) return false;
  const mod = primaryModifierPressed(input), shift = Boolean(input.shift), alt = Boolean(input.alt);
  const k = inputKey(input);
  const normInputKey = k === 'Spacebar' ? ' ' : k;
  const keyMatch = parsed.key === ' '
    ? (normInputKey === ' ' || String(input.code || '') === 'Space')
    : (parsed.key.length === 1 ? normInputKey === parsed.key : normInputKey.toLowerCase() === parsed.key.toLowerCase());
  return parsed.mod === mod && parsed.shift === shift && parsed.alt === alt && keyMatch;
}

function matchCustomShortcut(input = {}, customShortcuts = null) {
  if (!Array.isArray(customShortcuts) || !customShortcuts.length) return null;
  const repeat = Boolean(input.isAutoRepeat);
  for (const item of customShortcuts) {
    const cmd = SHORTCUT_ID_TO_CMD[item?.id];
    if (!cmd) continue;
    const bindings = Array.isArray(item.bindings) ? item.bindings : (item.keys ? [item.keys] : []);
    for (const raw of bindings) {
      if (shortcutMatchesInput(parseShortcutCombo(raw), input)) {
        return (repeat && REPEAT_BLOCKED_CMDS.has(cmd)) ? null : cmd;
      }
    }
  }
  return null;
}

function keyboardShortcut(input = {}, customShortcuts = null) {
  if (!input || input.type !== 'keyDown') return null;
  const custom = matchCustomShortcut(input, customShortcuts);
  if (custom) return custom;
  const fallback = _defaultKeyboardShortcut(input);
  if (!fallback || !Array.isArray(customShortcuts) || !customShortcuts.length) return fallback;
  // Suppress ONLY the primary default binding when the user explicitly remapped/cleared that command
  // (preserves alternate OS bindings like F6, Alt+D, Ctrl+F4 when defaults are untouched or remapped).
  for (const item of customShortcuts) {
    if (SHORTCUT_ID_TO_CMD[item?.id] !== fallback) continue;
    const defCombo = DEFAULT_PRIMARY_BINDING_BY_ID[item.id];
    const bindings = Array.isArray(item.bindings) ? item.bindings : (item.keys ? [item.keys] : []);
    const stillHasDefault = defCombo && bindings.some((b) => String(b || '').trim().toLowerCase() === defCombo.toLowerCase());
    if (!stillHasDefault && defCombo && shortcutMatchesInput(parseShortcutCombo(defCombo), input)) return null;
  }
  return fallback;
}

function _defaultKeyboardShortcut(input = {}) {
  const mod = primaryModifierPressed(input), shift = Boolean(input.shift), alt = Boolean(input.alt), repeat = Boolean(input.isAutoRepeat);
  const k = inputKey(input), c = String(input.code || '');
  if (k === 'F3' || c === 'F3') return (!mod && !alt) ? (shift ? 'find-prev' : 'find-next') : null;
  if (k === 'F5' || (mod && !alt && k === 'r')) return shift ? 'hard-reload' : 'reload';
  if (k === 'F6' || c === 'F6') return (!mod && !alt && !shift) ? 'focus-address' : null;
  if (k === 'F11') return (!mod && !alt && !repeat) ? 'fullscreen' : null;
  if (k === 'F12' || (mod && !alt && shift && (k === 'i' || k === 'j'))) return repeat ? null : 'devtools';
  if (alt && !mod && k === 'ArrowLeft') return 'back';
  if (alt && !mod && k === 'ArrowRight') return 'forward';
  if (alt && !mod && !shift && (k === 'Home' || c === 'Home')) return 'home';
  if (alt && !mod && k === 'd') return 'focus-address';
  if (alt && shift && k === 'z') return repeat ? null : 'toggle-zen';
  if (alt && shift && k === 'l') return repeat ? null : 'flip-sidebar';
  if (!mod || alt) return null;
  const zoom = zoomActionForInput(input);
  if (zoom) return `zoom-${zoom}`;
  if (k === 'PageUp' || c === 'PageUp') return 'previous-tab';
  if (k === 'PageDown' || c === 'PageDown') return 'next-tab';
  if (k === 'F4' || c === 'F4') return !shift ? 'close-tab' : null;
  const map = {
    t: shift ? 'restore-tab' : 'new-tab', w: shift ? 'close-window' : 'close-tab',
    n: shift ? 'new-private-window' : 'new-window', l: shift ? (repeat ? null : 'zen-pin-top') : 'focus-address',
  };
  if (Object.hasOwn(map, k)) return map[k];
  if (!shift) {
    const plain = { f: 'find', d: 'bookmark', h: 'history', j: 'downloads', p: 'print', s: repeat ? null : 'save-or-sidebar', ',': 'settings', u: 'view-source' };
    if (Object.hasOwn(plain, k)) return plain[k];
  } else {
    const shifted = { o: 'bookmarks', b: repeat ? null : 'bookmark-bar', a: 'tab-search', c: 'copy-url' };
    if (Object.hasOwn(shifted, k)) return shifted[k];
  }
  if (k === 'Tab' || c === 'Tab') return shift ? 'previous-tab' : 'next-tab';
  if (k >= '1' && k <= '9' && !shift) return `tab-${k}`;
  return null;
}

function buildErrorPageHtml({ title = "This site can't be reached", url = '', code = '', description = '', crashed = false } = {}) {
  const h = crashed ? 'Aw, Snap!' : (title || "This site can't be reached");
  const d = description || (crashed ? 'The tab renderer process stopped responding.' : 'Check your network connection or proxy settings and try again.');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(h)}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:14px/1.5 "Segoe UI",system-ui,sans-serif;background:#f7f8fa;color:#181a1d}@media(prefers-color-scheme:dark){body{background:#1a1c20;color:#efeff0}.card{background:#23262c;border-color:rgba(255,255,255,.1)}.meta{color:#8e929b}}.card{max-width:460px;padding:28px 30px;border-radius:12px;background:#fff;border:1px solid rgba(15,23,42,.1)}h1{margin:0 0 8px;font-size:18px;font-weight:600}p{margin:0 0 12px;opacity:.85}.meta{font-size:12px;color:#71757d;word-break:break-all;margin-bottom:18px}button{padding:7px 16px;border-radius:8px;border:0;background:#3551d2;color:#fff;font:500 13px inherit;cursor:pointer}</style></head><body><div class="card"><h1>${escapeHtml(h)}</h1><p>${escapeHtml(d)}</p><div class="meta">${escapeHtml(url)}${code ? ` (${escapeHtml(code)})` : ''}</div><button onclick="location.href=${escapeHtml(JSON.stringify(String(url || '')))}">Reload</button></div></body></html>`;
}

const isErrorDataUrl = (u) => typeof u === 'string' && u.startsWith('data:text/html;');
const localPageUrl = (p = 'home', s = '') => (p === 'settings' && s ? `${LOCAL_PAGE_URLS.settings}/${s}` : (LOCAL_PAGE_URLS[p] || LOCAL_PAGE_URLS.home));
const displayTitleForLocalPage = (p) => LOCAL_TITLES[p] || 'New Tab';
const displayTitleForUrl = (u) => { if (!u) return 'New Tab'; const l = localPageRouteForUrl(u); if (l) return displayTitleForLocalPage(l.page); try { return new URL(u).hostname.replace(/^www\./i, '') || u; } catch { return u; } };
const isRawUrlTitle = (title = '', url = '') => {
  const t = String(title || '').trim();
  if (!t) return true;
  if (/^https?:\/\//i.test(t) || t === url) return true;
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./i, '');
    const hostPort = u.host.replace(/^www\./i, '');
    const stripped = t.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '');
    return stripped === host || stripped === hostPort
      || stripped.startsWith(host + '/') || stripped.startsWith(hostPort + '/')
      || stripped.startsWith(host + '?') || stripped.startsWith(hostPort + '?');
  } catch { return false; }
};
const navHistory = (wc) => wc?.navigationHistory || null;
const navCan = (wc, fn) => { const nh = navHistory(wc); return Boolean(nh && typeof nh[fn] === 'function' ? safeCall(nh, fn) : safeCall(wc, fn)); };
const loadUrlSafe = (wc, u, opts) => { try { Promise.resolve(opts ? wc?.loadURL?.(u, opts) : wc?.loadURL?.(u)).catch(() => {}); } catch {} };

class TabController {
  constructor(opts = {}) {
    Object.assign(this, {
      ownerId: opts.ownerId || 'window', container: opts.container || null, createView: opts.createView,
      sessionPartition: opts.sessionPartition || 'persist:main', privateMode: Boolean(opts.privateMode),
      resolvePartition: typeof opts.resolvePartition === 'function' ? opts.resolvePartition : null,
      defaultZoomFactor: clamp(Number(opts.defaultZoomFactor) || 1, 0.25, 5),
      customShortcuts: Array.isArray(opts.customShortcuts) ? opts.customShortcuts : null,
      normalizeUrl: opts.normalizeUrl || ((u) => u), newTabUrl: typeof opts.newTabUrl === 'function' ? opts.newTabUrl : () => '',
      onState: opts.onState || (() => {}), onTabsChanged: opts.onTabsChanged || null, onEmitState: opts.onEmitState || null,
      onWindowShouldClose: opts.onWindowShouldClose || (() => {}),
      onFocusShell: opts.onFocusShell || (() => {}), onFocusRemote: opts.onFocusRemote || (() => {}),
      onFindShortcut: opts.onFindShortcut || (() => {}), onShortcut: opts.onShortcut || null,
      onStabilityEvent: typeof opts.onStabilityEvent === 'function' ? opts.onStabilityEvent : null,
      onEnsureOverlayOnTop: opts.onEnsureOverlayOnTop || null,
      onVisit: opts.onVisit || (() => {}), onVisitTitle: opts.onVisitTitle || null, onPopup: opts.onPopup || (() => {}), onWindowOpen: opts.onWindowOpen || null,
      onExternalProtocol: typeof opts.onExternalProtocol === 'function' ? opts.onExternalProtocol : null,
      allowsUrl: typeof opts.allowsUrl === 'function' ? opts.allowsUrl : null,
      onConfirmBeforeUnload: typeof opts.onConfirmBeforeUnload === 'function' ? opts.onConfirmBeforeUnload : null,
      isTabBusy: opts.isTabBusy || (() => false), onContextMenu: opts.onContextMenu || (() => {}),
      onTabStateSaved: opts.onTabStateSaved || (() => {}), idFactory: opts.idFactory || (() => crypto.randomUUID()),
      now: opts.now || (() => new Date()), closeWindowWithLastTab: opts.closeWindowWithLastTab !== false,
      recentlyClosedLimit: Number.isInteger(opts.recentlyClosedLimit) ? opts.recentlyClosedLimit : 25,
      newTabNextToActive: Boolean(opts.newTabNextToActive), sleepIdleMs: Number.isFinite(opts.sleepIdleMs) ? opts.sleepIdleMs : DEFAULT_SLEEP_IDLE_MS,
      keepOneTab: Boolean(opts.keepOneTab), deferLocalViews: Boolean(opts.deferLocalViews),
      isFullscreen: typeof opts.isFullscreen === 'function' ? opts.isFullscreen : () => false,
      tabs: new Map(), groups: new Map(), _activeTabId: null, recentlyClosed: [], visiblePage: 'home',
      overlayVisible: false, viewsSuppressed: false, tabLayout: 'vertical', layoutRevision: 0,
      viewport: { x: 200, y: 34, width: 1080, height: 766 }, secondaryViewport: null, splitView: null, spareView: null,
      findState: { tabId: null, text: '', activeMatchOrdinal: 0, matches: 0 }, _notifyHandle: null, _metaNotifyTimer: null,
      blockedByWcId: new Map(), webContentsTabCache: new WeakMap(),
    });
  }

  get activeTabId() { return this._activeTabId; }
  set activeTabId(v) { this._activeTabId = v; }
  has(id) { return this.tabs.has(id); }
  getTab(id) { return this.tabs.get(id) || null; }
  getActive() { return this._activeTabId ? this.tabs.get(this._activeTabId) || null : null; }
  getRecentlyClosed() { return this.recentlyClosed.map((r) => ({ ...r })); }

  getTabForWebContents(wc) {
    if (!wc) return null;
    const cached = this.webContentsTabCache.get(wc);
    if (cached && this.tabs.get(cached.id) === cached) return cached;
    for (const t of this.tabs.values()) if (t.view?.webContents === wc || (wc.id != null && t.view?.webContents?.id === wc.id)) return t;
    return null;
  }
  getTabByWebContents(wc) { return this.getTabForWebContents(wc); }
  ownsWebContents(wc) { return Boolean(this.getTabForWebContents(wc)); }
  isActiveWebContents(wc) { const a = this.getActive(); return Boolean(a?.view?.webContents && wc && (a.view.webContents === wc || (wc.id != null && a.view.webContents.id === wc.id))); }
  recordBlocked(wcId) { if (Number.isInteger(wcId)) this.blockedByWcId.set(wcId, (this.blockedByWcId.get(wcId) || 0) + 1); }
  getBlockedForActive() { const id = this.getActive()?.view?.webContents?.id; return Number.isInteger(id) ? (this.blockedByWcId.get(id) || 0) : 0; }

  _emitNotify() { this.onState(this); this.onTabsChanged?.(this); this.onEmitState?.(this); }
  flushNotifications() {
    if (this._notifyHandle) { clearImmediate(this._notifyHandle); this._notifyHandle = null; }
    if (this._metaNotifyTimer) { clearTimeout(this._metaNotifyTimer); this._metaNotifyTimer = null; }
    this._emitNotify();
  }
  notify(immediate = false) {
    if (immediate) { this.flushNotifications(); return; }
    if (this._notifyHandle) return;
    this._notifyHandle = setImmediate(() => { this._notifyHandle = null; if (this._metaNotifyTimer) { clearTimeout(this._metaNotifyTimer); this._metaNotifyTimer = null; } this._emitNotify(); });
    this._notifyHandle.unref?.();
  }
  notifyMetadata(ms = 50) {
    if (this._notifyHandle || this._metaNotifyTimer) return;
    this._metaNotifyTimer = setTimeout(() => { this._metaNotifyTimer = null; this._emitNotify(); }, ms);
    this._metaNotifyTimer.unref?.();
  }

  setTabSettings({ closeWindowWithLastTab, restoreRecentlyClosedLimit, newTabNextToActive, sleepIdleMs, defaultZoomFactor, customShortcuts } = {}) {
    if (typeof closeWindowWithLastTab === 'boolean') this.closeWindowWithLastTab = closeWindowWithLastTab;
    if (Number.isInteger(restoreRecentlyClosedLimit) && restoreRecentlyClosedLimit >= 0) {
      this.recentlyClosedLimit = restoreRecentlyClosedLimit;
      if (this.recentlyClosed.length > restoreRecentlyClosedLimit) this.recentlyClosed.length = restoreRecentlyClosedLimit;
    }
    if (typeof newTabNextToActive === 'boolean') this.newTabNextToActive = newTabNextToActive;
    if (Number.isFinite(sleepIdleMs) && sleepIdleMs >= 0) this.sleepIdleMs = sleepIdleMs;
    if (Number.isFinite(defaultZoomFactor) && defaultZoomFactor >= 0.25 && defaultZoomFactor <= 5) {
      const nextDefault = clamp(defaultZoomFactor, 0.25, 5);
      if (Math.abs((this.defaultZoomFactor || 1) - nextDefault) > 0.001) {
        this.defaultZoomFactor = nextDefault;
        for (const tab of this.tabs.values()) {
          if (!tab.zoomCustomized) {
            tab.zoomFactor = nextDefault;
            this.applyZoom(tab);
          }
        }
        this.notify();
      }
    }
    if (Array.isArray(customShortcuts)) this.customShortcuts = customShortcuts;
  }

  setLayout(layout) {
    if (!['horizontal', 'vertical'].includes(layout) || layout === this.tabLayout) return false;
    this.tabLayout = layout; this.layoutRevision += 1; this.notify(); return true;
  }

  warmSpareView() {
    if (this.spareView || typeof this.createView !== 'function') return false;
    try {
      const v = this.createView({ sessionPartition: this.sessionPartition, privateMode: this.privateMode });
      if (!v) return false;
      safeCall(v, 'setVisible', false);
      if (this.viewport && typeof v.setBounds === 'function') {
        safeCall(v, 'setBounds', { x: Math.max(0, Math.round(this.viewport.x)), y: Math.max(0, Math.round(this.viewport.y)), width: Math.max(1, Math.round(this.viewport.width)), height: Math.max(1, Math.round(this.viewport.height)) });
      }
      this.spareView = v;
      return true;
    } catch { return false; }
  }
  acquireView() {
    if (this.spareView && safeCall(this.spareView.webContents, 'isDestroyed') !== true) {
      const v = this.spareView; this.spareView = null;
      return v;
    }
    this.spareView = null;
    return this.createView({ sessionPartition: this.sessionPartition, privateMode: this.privateMode });
  }

  getActiveSplit() {
    if (!this.splitView) return null;
    const { leftTabId, rightTabId } = this.splitView;
    const left = this.tabs.get(leftTabId), right = this.tabs.get(rightTabId);
    if (!left || !right || leftTabId === rightTabId) { this.splitView = null; return null; }
    return (this._activeTabId === leftTabId || this._activeTabId === rightTabId) ? { left, right, ...this.splitView } : null;
  }
  setSplitView(leftTabId, rightTabId, { ratio = 0.5, vertical = false } = {}) {
    if (!leftTabId || !rightTabId || leftTabId === rightTabId) return this.closeSplitView();
    if (!this.tabs.has(leftTabId) || !this.tabs.has(rightTabId)) return false;
    this.splitView = { leftTabId, rightTabId, ratio: clamp(Number(ratio) || 0.5, 0.15, 0.85), vertical: Boolean(vertical) };
    if (this._activeTabId !== leftTabId && this._activeTabId !== rightTabId) this._activeTabId = leftTabId;
    this.syncVisibleViews(); this.notify(true); return true;
  }
  closeSplitView() {
    if (!this.splitView) return false;
    this.splitView = null; this.secondaryViewport = null; this.syncVisibleViews(); this.notify(true); return true;
  }

  setViewport(bounds, secondaryBounds = undefined) {
    if (bounds) this.viewport = { ...this.viewport, ...bounds };
    if (secondaryBounds !== undefined) this.secondaryViewport = secondaryBounds ? { ...secondaryBounds } : null;
    this.syncVisibleViews(); return this.viewport;
  }
  setSecondaryViewport(bounds) { this.secondaryViewport = bounds ? { ...bounds } : null; this.syncVisibleViews(); }

  setBackgroundThrottling(tab, throttled) {
    if (!tab?.view?.webContents) return false;
    const v = Boolean(throttled);
    if (tab.backgroundThrottling === v) return false;
    safeCall(tab.view.webContents, 'setBackgroundThrottling', v);
    tab.backgroundThrottling = v; return true;
  }
  isTabAudible(tab) { return Boolean(tab?.audible || safeCall(tab?.view?.webContents, 'isCurrentlyAudible')); }

  attachTabView(tab, { forceInvalidate = false } = {}) {
    if (!tab || tab.destroyed || this.viewsSuppressed) return false;
    this.ensureTabView(tab);
    if (!tab.view) return false;
    const wasAttached = tab.viewAttached;
    const wasLive = wasAttached && tab.viewState === 'live';
    if (!wasAttached) { safeCall(this.container, 'addChildView', tab.view, 0); tab.viewAttached = true; }
    tab.viewState = 'live';
    this.setBackgroundThrottling(tab, false);
    if (!wasLive || forceInvalidate) { tab.lastViewBounds = null; safeCall(tab.view.webContents, 'invalidate'); }
    this.onEnsureOverlayOnTop?.();
    return true;
  }

  parkTabView(tab) {
    if (!tab || tab.destroyed || !tab.view) return false;
    if (tab.viewState !== 'parked') { safeCall(tab.view, 'setVisible', false); tab.viewState = 'parked'; }
    const keepUnthrottled = (!tab.muted && (tab.mediaPlaying || this.isTabAudible(tab))) || Boolean(tab.sleepBlocked) || Boolean(this.isTabBusy(tab, null, { forThrottling: true }));
    this.setBackgroundThrottling(tab, !keepUnthrottled);
    return true;
  }
  detachTabView(tab) { if (!tab || !tab.viewAttached) return false; safeCall(this.container, 'removeChildView', tab.view); tab.viewAttached = false; return true; }

  applyBoundsToTab(tab, rect, force = false) {
    if (!tab?.view || typeof tab.view.setBounds !== 'function' || !rect) return;
    const next = { x: Math.max(0, Math.round(rect.x)), y: Math.max(0, Math.round(rect.y)), width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) };
    const p = tab.lastViewBounds;
    if (!force && p && p.x === next.x && p.y === next.y && p.width === next.width && p.height === next.height) return;
    try {
      tab.view.setBounds(next);
      tab.lastViewBounds = next;
    } catch {}
  }

  updateViewBounds(force = false) {
    if (this.viewsSuppressed) return;
    const split = this.getActiveSplit();
    if (split && !this.overlayVisible) {
      if (!split.left.localPage) this.applyBoundsToTab(split.left, this.viewport, force);
      if (!split.right.localPage && this.secondaryViewport) this.applyBoundsToTab(split.right, this.secondaryViewport, force);
      return;
    }
    const tab = this.getActive();
    if (tab && this.visiblePage === 'browser') this.applyBoundsToTab(tab, this.viewport, force);
  }

  syncVisibleViews() {
    if (this.viewsSuppressed || this.overlayVisible) { this.hideAllViews(); return; }
    const split = this.getActiveSplit(), visibleIds = new Set();
    if (split) {
      if (!split.left.localPage) visibleIds.add(split.left.id);
      if (!split.right.localPage && this.secondaryViewport) visibleIds.add(split.right.id);
    } else {
      const a = this.getActive();
      if (a && this.visiblePage === 'browser' && !a.localPage) visibleIds.add(a.id);
    }
    for (const t of this.tabs.values()) if (!visibleIds.has(t.id) && t.viewAttached && t.viewState !== 'parked') this.parkTabView(t);
    for (const id of visibleIds) {
      const t = this.tabs.get(id); if (!t) continue;
      const wasLive = Boolean(t.view && t.viewAttached && t.viewState === 'live');
      if (!wasLive) this.attachTabView(t);
      const targetBounds = (split && id === split.right.id) ? this.secondaryViewport : this.viewport;
      const targetRadius = this.isFullscreen() ? 0 : CONTENT_CORNER_RADIUS;
      if (t._lastCornerRadius !== targetRadius) { t._lastCornerRadius = targetRadius; safeCall(t.view, 'setBorderRadius', targetRadius); }
      this.applyBoundsToTab(t, targetBounds);
      if (!wasLive) safeCall(t.view, 'setVisible', true);
      if (t.lastViewBounds) {
        const prevVis = t.lastVisibleBounds;
        const sizeChangedWhileHidden = !wasLive && (!prevVis || prevVis.width !== t.lastViewBounds.width || prevVis.height !== t.lastViewBounds.height);
        t.lastVisibleBounds = { ...t.lastViewBounds };
        if (sizeChangedWhileHidden && isHttpUrl(t.url) && typeof t.view?.webContents?.executeJavaScript === 'function') {
          try { Promise.resolve(t.view.webContents.executeJavaScript('try{window.dispatchEvent(new Event("resize"))}catch{}', true)).catch(() => {}); } catch {}
        }
      }
    }
    this.onEnsureOverlayOnTop?.();
  }

  hideAllViews() {
    for (const t of this.tabs.values()) {
      if (t.view && (t.viewAttached || t.viewState !== 'parked' || t.backgroundThrottling === false)) this.parkTabView(t);
    }
  }
  setViewsSuppressed(s, { detach = false } = {}) {
    this.viewsSuppressed = Boolean(s);
    if (this.viewsSuppressed) {
      this.hideAllViews();
      if (detach) {
        for (const t of this.tabs.values()) if (t.view && t.viewAttached) this.detachTabView(t);
      }
    }
    return this.viewsSuppressed;
  }
  setOverlayVisible(v) {
    this.overlayVisible = Boolean(v);
    if (!this.viewsSuppressed) { if (this.overlayVisible) this.hideAllViews(); else this.syncVisibleViews(); }
    this.notify(); return true;
  }
  bringViewToFront(tab = this.getActive()) {
    if (!tab || this.overlayVisible || this.viewsSuppressed) return false;
    const split = this.getActiveSplit();
    const keep = split ? new Set([split.left.id, split.right.id]) : new Set([tab.id]);
    for (const c of this.tabs.values()) if (!keep.has(c.id) && c.viewAttached) this.parkTabView(c);
    return this.attachTabView(tab);
  }

  teardownView(tab, nextState = 'destroyed', { alreadyClosed = false, forceCrash = false } = {}) {
    if (tab?.watchdogTimer) { clearTimeout(tab.watchdogTimer); tab.watchdogTimer = null; }
    if (tab?._audioOffTimer) { clearTimeout(tab._audioOffTimer); tab._audioOffTimer = null; }
    if (tab?._thumbTimer) { clearTimeout(tab._thumbTimer); tab._thumbTimer = null; }
    const view = tab?.view;
    if (!view) return;
    const wc = view.webContents;
    this.detachTabEvents(tab);
    try { view.__geminiCleanup?.(); } catch {}
    if (tab.viewAttached) safeCall(this.container, 'removeChildView', view);
    tab.viewAttached = false; safeCall(view, 'setVisible', false);
    tab.viewState = nextState; tab.lastViewBounds = null; tab.savedState = null; tab.thumbnail = null;
    if (wc) { this.webContentsTabCache.delete(wc); safeCall(wc, 'setWindowOpenHandler', () => ({ action: 'deny' })); }
    if (wc && safeCall(wc, 'isDestroyed') !== true) {
      if (Number.isInteger(wc.id)) this.blockedByWcId.delete(wc.id);
      safeCall(wc, 'setAudioMuted', true); safeCall(wc, 'stop');
      if (forceCrash && !alreadyClosed) safeCall(wc, 'forcefullyCrashRenderer');
      if (!alreadyClosed) { try { wc.close?.({ waitForBeforeUnload: false }); } catch {} }
      if (safeCall(wc, 'isDestroyed') !== true) { try { wc.destroy?.(); } catch {} }
    }
    tab.view = null;
  }

  partitionForTab(tab) {
    if (!this.privateMode && tab?.containerId && typeof this.resolvePartition === 'function') {
      try {
        const p = this.resolvePartition(tab.containerId);
        if (typeof p === 'string' && p) return p;
      } catch {}
    }
    return this.sessionPartition;
  }

  ensureTabView(tab) {
    if (!tab || tab.destroyed) return null;
    if (tab.view && safeCall(tab.view.webContents, 'isDestroyed') !== true) return tab.view;
    const partition = this.partitionForTab(tab);
    const view = partition === this.sessionPartition
      ? this.acquireView()
      : this.createView({ sessionPartition: partition, privateMode: this.privateMode, containerId: tab.containerId });
    if (!view) return null;
    tab.view = view;
    tab.activePartition = partition;
    tab._lastCornerRadius = null;
    if (view.webContents) this.webContentsTabCache.set(view.webContents, tab);
    Object.assign(tab, { viewAttached: false, viewState: 'parked', lastViewBounds: null, lastVisibleBounds: null, backgroundThrottling: null });
    safeCall(view, 'setVisible', false);
    if (this.viewsSuppressed) this.setBackgroundThrottling(tab, true);
    if (this.viewport) this.applyBoundsToTab(tab, this.viewport, true);
    this.attachTabEvents(tab);
    if (tab.muted) safeCall(view.webContents, 'setAudioMuted', true);
    this.applyZoom(tab);
    return view;
  }

  setTabContainer(tabId, containerId) {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.destroyed) return false;
    const nextContainerId = containerId || null;
    tab.containerId = nextContainerId;
    const nextPartition = this.partitionForTab(tab);
    if (!tab.localPage && tab.view && tab.activePartition && tab.activePartition !== nextPartition) {
      const targetUrl = tab.url;
      const snap = this.navigationHistorySnapshot(tab);
      const wasActive = this._activeTabId === tab.id;
      this.teardownView(tab, 'parked');
      if (targetUrl) {
        this.ensureTabView(tab);
        if (tab.view) {
          const nh = navHistory(tab.view.webContents);
          if (snap?.entries?.length && typeof nh?.restore === 'function') {
            try { Promise.resolve(nh.restore({ entries: snap.entries, index: snap.index })).catch(() => loadUrlSafe(tab.view.webContents, targetUrl)); } catch {}
          } else {
            loadUrlSafe(tab.view.webContents, targetUrl);
          }
          const sp = this.getActiveSplit();
          const isVisible = wasActive || Boolean(sp && (sp.left.id === tab.id || sp.right.id === tab.id));
          if (isVisible && !this.viewsSuppressed && !this.overlayVisible) {
            this.syncVisibleViews();
            if (wasActive) this.onFocusRemote(tab);
          }
        }
      }
    }
    this.notify();
    this.onTabStateSaved(tab, null);
    return true;
  }

  extractTabForDetach(id) {
    const tab = this.tabs.get(id);
    if (!tab || tab.destroyed || this.tabs.size <= 1) return null;
    const snap = {
      url: tab.url || '',
      localUrl: tab.localUrl || '',
      localPage: tab.localPage || null,
      localSection: tab.localSection || null,
      title: tab.title || 'New Tab',
      favicon: tab.favicon || '',
      pinned: Boolean(tab.pinned),
      pinnedUrl: tab.pinned ? (tab.pinnedUrl || tab.localUrl || tab.url || '') : '',
      muted: Boolean(tab.muted),
      zoomFactor: tab.zoomFactor || this.defaultZoomFactor || 1,
      containerId: tab.containerId || null,
      navigationHistory: this.navigationHistorySnapshot(tab) || tab.sleepSnapshot || null,
    };
    const keys = [...this.tabs.keys()], idx = keys.indexOf(id);
    tab.destroyed = true;
    this.teardownView(tab, 'destroyed');
    this.tabs.delete(id);
    if (this.splitView && (this.splitView.leftTabId === id || this.splitView.rightTabId === id)) this.splitView = null;
    if (this._activeTabId === id) this.activateTab(keys[idx + 1] || keys[idx - 1] || [...this.tabs.keys()][0]);
    else { this.syncVisibleViews(); this.notify(); }
    this.onTabStateSaved(null, null);
    return snap;
  }

  attachTabEvents(tab) {
    const wc = tab?.view?.webContents;
    if (!wc || typeof wc.on !== 'function') return;
    this.detachTabEvents(tab);
    tab.eventBindings = []; tab.eventController = this;
    const bind = (ev, fn) => { wc.on(ev, fn); tab.eventBindings.push([ev, fn]); };
    const syncNav = (evUrl) => {
      if (tab.destroyed) return;
      const raw = (typeof evUrl === 'string' && evUrl) || safeCall(wc, 'getURL') || tab.url;
      if (raw && !isErrorDataUrl(raw) && raw !== 'about:blank') Object.assign(tab, { url: raw, localPage: null, localSection: null, localUrl: '' });
      const title = safeCall(wc, 'getTitle');
      if (title && !isErrorDataUrl(raw)) {
        if (!isRawUrlTitle(title, raw) || isRawUrlTitle(tab.title, raw)) tab.title = isRawUrlTitle(title, raw) ? displayTitleForUrl(raw) : title;
      }
      tab.canGoBack = navCan(wc, 'canGoBack'); tab.canGoForward = navCan(wc, 'canGoForward');
      if (!tab._audioOffTimer) tab.audible = Boolean(safeCall(wc, 'isCurrentlyAudible'));
      this.notify();
    };
    bind('will-navigate', (e, url) => {
      if (tab.destroyed || e?.isMainFrame === false || e?.isSameDocument || !url) return;
      if (/^(?:blob:|https?:|about:blank|data:text\/html;)/i.test(url)) return;
      if (/^chrome-extension:\/\//i.test(url) && this.allowsUrl?.(url)) return;
      if (/^view-source:https?:\/\//i.test(url) && /^view-source:/i.test(tab.url || '')) return;
      if (/^file:\/\//i.test(url) && (tab.errorPage || /^file:\/\//i.test(tab.url || ''))) return;
      e?.preventDefault?.();
      if (SAFE_EXTERNAL_PROTOCOL_RE.test(url) && !this.viewsSuppressed && tab.id === this._activeTabId
        && url.length <= 2048 && !/[\u0000-\u001f\u007f]/.test(url)) {
        const now = Date.now();
        if (!tab._lastExtProtoAt || now - tab._lastExtProtoAt >= 1500) {
          tab._lastExtProtoAt = now;
          try { this.onExternalProtocol?.(url, tab); } catch {}
        }
      }
    });
    bind('will-redirect', (e, url, isInPlace, isMainFrame) => {
      if (tab.destroyed) return;
      const mainFrame = typeof e?.isMainFrame === 'boolean' ? e.isMainFrame : isMainFrame !== false;
      const sameDoc = typeof e?.isSameDocument === 'boolean' ? e.isSameDocument : Boolean(isInPlace);
      if (mainFrame && !sameDoc && url && !isErrorDataUrl(url)) tab.pendingNavUrl = url;
    });
    bind('did-start-navigation', (e, url, isInPlace, isMainFrame) => {
      if (tab.destroyed) return;
      const mainFrame = typeof e?.isMainFrame === 'boolean' ? e.isMainFrame : isMainFrame !== false;
      const sameDoc = typeof e?.isSameDocument === 'boolean' ? e.isSameDocument : Boolean(isInPlace);
      if (!mainFrame || sameDoc || !url || isErrorDataUrl(url)) return;
      tab.pendingNavUrl = url;
      tab._mainFrameLoading = true;
      if (!tab.loading) {
        Object.assign(tab, { loading: true, loadProgress: 0.12, failed: false, crashed: false, errorPage: false, faviconResolved: false, loadError: null });
        if (Number.isInteger(wc.id)) this.blockedByWcId.set(wc.id, 0);
        this.notify();
      }
    });
    bind('did-change-load-progress', (_e, p) => {
      if (tab.destroyed || !tab._mainFrameLoading || !tab.loading) return;
      const nextP = Math.max(tab.loadProgress || 0.12, Math.max(0, Math.min(0.95, Number(p) || 0)));
      if (nextP > (tab.loadProgress || 0) + 0.005) {
        tab.loadProgress = nextP;
        this.notifyMetadata(32);
      }
    });
    bind('did-start-loading', () => {
      if (tab.destroyed || !tab._mainFrameLoading) return;
      if (!tab.loading) {
        Object.assign(tab, { loading: true, loadProgress: Math.max(tab.loadProgress || 0, 0.12), failed: false, crashed: false, errorPage: false, faviconResolved: false, loadError: null });
        if (Number.isInteger(wc.id)) this.blockedByWcId.set(wc.id, 0);
        this.notify();
      }
    });
    bind('did-stop-loading', () => {
      if (tab.destroyed) return;
      tab.pendingNavUrl = '';
      tab._mainFrameLoading = false;
      tab.loading = false; tab.loadProgress = 1;
      if (!tab.crashed && !tab.failed && !tab.errorPage) tab.crashCount = 0;
      syncNav();
      const needFav = !tab.faviconResolved;
      const needTitle = isRawUrlTitle(tab.title, tab.url);
      if ((needFav || needTitle) && isHttpUrl(tab.url) && typeof wc.executeJavaScript === 'function') {
        const expectedUrl = tab.url;
        try {
          Promise.resolve(wc.executeJavaScript(`(() => {
            const links = [...document.querySelectorAll('link[rel~="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]')];
            const best = links.find((l) => /svg|png/i.test(l.type || l.href)) || links[0];
            return { icon: (best && best.href) || new URL('/favicon.ico', location.href).href, title: (document.title || '').trim() };
          })()`, true)).then((res) => {
            if (tab.destroyed || tab.url !== expectedUrl || !res) return;
            let changed = false;
            if (!tab.faviconResolved && typeof res.icon === 'string' && /^(https?:|data:image\/)/i.test(res.icon)) {
              tab.favicon = res.icon; tab.faviconResolved = true;
              if (tab.savedState) tab.savedState.favicon = res.icon;
              changed = true;
            }
            if (res.title && !isRawUrlTitle(res.title, expectedUrl) && tab.title !== res.title) {
              tab.title = res.title;
              if (tab.savedState) tab.savedState.title = res.title;
              this.onVisitTitle?.(tab, expectedUrl, res.title);
              changed = true;
            }
            if (changed) this.notifyMetadata(16);
          }).catch(() => {});
        } catch {}
      }
    });
    bind('did-navigate', (_e, url) => {
      if (tab.destroyed || isErrorDataUrl(url)) return;
      tab.pendingNavUrl = '';
      tab.sleepBlocked = false;
      if (tab._mainFrameLoading || tab.loading) tab.loadProgress = Math.max(tab.loadProgress || 0, 0.65);
      tab.errorPage = false;
      try { const prevHost = new URL(tab.url).host, nextHost = new URL(url).host; if (prevHost !== nextHost) { tab.favicon = ''; tab.faviconResolved = false; } } catch {}
      syncNav(url);
      this.autoSaveTabState(tab);
      this.onVisit(tab, { url, title: tab.title, favicon: tab.favicon, isMainFrame: true, committed: true });
    });
    bind('did-navigate-in-page', (_e, url, main) => { if (!tab.destroyed && main !== false && !isErrorDataUrl(url)) syncNav(url); });
    bind('page-title-updated', (_e, title) => {
      if (tab.destroyed || !title) return;
      const curUrl = safeCall(wc, 'getURL') || tab.url;
      if (isErrorDataUrl(curUrl)) return;
      if (isRawUrlTitle(title, curUrl) && !isRawUrlTitle(tab.title, curUrl)) return;
      tab.title = isRawUrlTitle(title, curUrl) ? displayTitleForUrl(curUrl) : title;
      if (tab.savedState) tab.savedState.title = tab.title;
      if (!isRawUrlTitle(tab.title, curUrl)) this.onVisitTitle?.(tab, curUrl, tab.title);
      this.notifyMetadata(16);
    });
    bind('page-favicon-updated', (_e, favs) => {
      if (tab.destroyed || !Array.isArray(favs) || !favs.length) return;
      const valid = favs.filter((f) => typeof f === 'string' && /^(https?:|data:image\/)/i.test(f));
      if (!valid.length) return;
      const best = valid.find((f) => /\.svg(\?|$)/i.test(f)) || valid.find((f) => /\.png(\?|$)/i.test(f)) || valid[0];
      tab.faviconResolved = true;
      if (best !== tab.favicon) {
        tab.favicon = best;
        if (tab.savedState) tab.savedState.favicon = best;
        this.notifyMetadata(32);
      }
    });
    const setAudibleState = (nextAudible) => {
      if (tab.destroyed) return;
      const want = Boolean(nextAudible);
      if (want) {
        if (tab._audioOffTimer) { clearTimeout(tab._audioOffTimer); tab._audioOffTimer = null; }
        tab.lastAudibleAt = Date.now();
        this.setBackgroundThrottling(tab, false);
        if (!tab.audible) { tab.audible = true; this.notifyMetadata(32); }
        return;
      }
      if (!tab.audible) return;
      if (tab._audioOffTimer) return;
      tab._audioOffTimer = setTimeout(() => {
        tab._audioOffTimer = null;
        if (tab.destroyed) return;
        const stillAudible = Boolean(safeCall(wc, 'isCurrentlyAudible'));
        if (stillAudible) return;
        tab.audible = false;
        tab.lastAudibleAt = Date.now();
        if (tab.viewState === 'parked' && !tab.mediaPlaying && !this.isTabBusy(tab, null, { forThrottling: true })) this.setBackgroundThrottling(tab, true);
        this.notifyMetadata(32);
      }, 350);
      tab._audioOffTimer.unref?.();
    };
    bind('audio-state-changed', (_e, audible) => setAudibleState(audible));
    bind('media-started-playing', () => {
      tab.mediaPlaying = true;
      tab.lastAudibleAt = Date.now();
      this.setBackgroundThrottling(tab, false);
      if (safeCall(wc, 'isCurrentlyAudible')) setAudibleState(true);
    });
    bind('media-paused', () => {
      tab.mediaPlaying = false;
      tab.lastAudibleAt = Date.now();
      const realAudible = Boolean(safeCall(wc, 'isCurrentlyAudible'));
      if (tab.viewState === 'parked' && !realAudible && !this.isTabBusy(tab, null, { forThrottling: true })) this.setBackgroundThrottling(tab, true);
      if (!realAudible) setAudibleState(false);
    });
    bind('did-fail-load', (_e, code, desc, url, main) => {
      if (tab.destroyed || main === false || code === -3) return;
      Object.assign(tab, { pendingNavUrl: '', _mainFrameLoading: false, loading: false, loadProgress: 1, failed: true, errorPage: true, loadError: { code: String(code), description: desc || 'Load failed' } });
      loadUrlSafe(wc, `data:text/html;charset=utf-8,${encodeURIComponent(buildErrorPageHtml({ url: url || tab.url, code: String(code), description: desc }))}`);
      this.notify();
    });
    bind('render-process-gone', (_e, d = {}) => {
      if (tab.destroyed || d.reason === 'clean-exit') return;
      this.onStabilityEvent?.('render-process-gone', { tabId: tab.id, url: tab.url, reason: d.reason || 'crashed', exitCode: d.exitCode });
      Object.assign(tab, { _mainFrameLoading: false, loading: false, crashed: true, unresponsive: false, loadError: { code: 'RENDERER_GONE', description: d.reason || 'crashed', reason: d.reason || 'crashed' } });
      if (tab.watchdogTimer) { clearTimeout(tab.watchdogTimer); tab.watchdogTimer = null; }
      const now = Date.now();
      if (this._activeTabId === tab.id && (tab.crashCount || 0) < 2 && (!tab.lastCrashAt || now - tab.lastCrashAt > 8000)) {
        tab.crashCount = (tab.crashCount || 0) + 1; tab.lastCrashAt = now;
        const t = setTimeout(() => { if (!tab.destroyed && tab.crashed && this._activeTabId === tab.id) this.recoverCrashedTab(tab, { clearCrashed: false }); }, 400);
        t.unref?.();
      } else {
        tab.errorPage = true;
        if (this._activeTabId === tab.id) {
          this.teardownView(tab, 'crashed'); this.ensureTabView(tab);
          if (tab.view) { loadUrlSafe(tab.view.webContents, `data:text/html;charset=utf-8,${encodeURIComponent(buildErrorPageHtml({ url: tab.url, crashed: true, description: d.reason || 'crashed' }))}`); this.bringViewToFront(tab); this.updateViewBounds(true); safeCall(tab.view, 'setVisible', true); }
        } else {
          this.teardownView(tab, 'crashed');
        }
      }
      this.notify();
    });
    bind('unresponsive', () => {
      this.onStabilityEvent?.('tab-unresponsive', { tabId: tab.id, url: tab.url });
      tab.unresponsive = true; tab.unresponsiveSince = Date.now();
      if (!tab.watchdogTimer) { tab.watchdogTimer = setTimeout(() => { tab.watchdogTimer = null; this.checkWatchdog(); }, WATCHDOG_HANG_TIMEOUT_MS); tab.watchdogTimer.unref?.(); }
      this.notify();
    });
    bind('responsive', () => { tab.unresponsive = false; tab.unresponsiveSince = null; if (tab.watchdogTimer) { clearTimeout(tab.watchdogTimer); tab.watchdogTimer = null; } this.notify(); });
    bind('destroyed', () => {
      if (tab.destroyed || tab.sleepInFlight || tab.closeInFlight || tab.view?.webContents !== wc) return;
      this.onStabilityEvent?.('tab-wc-destroyed-unexpected', { tabId: tab.id, url: tab.url });
      const savedSnap = tab.savedState?.navigationHistory;
      const entries = Array.isArray(savedSnap?.entries) && savedSnap.entries.length ? savedSnap.entries : (tab.url ? [{ url: tab.url, title: tab.title }] : null);
      if (!tab.sleepSnapshot && entries) {
        const idx = Number.isInteger(savedSnap?.index) && savedSnap.index >= 0 && savedSnap.index < entries.length ? savedSnap.index : entries.length - 1;
        tab.sleepSnapshot = { entries, index: idx, url: tab.url, title: tab.title, favicon: tab.favicon, zoomFactor: tab.zoomFactor };
      }
      this.teardownView(tab, 'sleeping', { alreadyClosed: true });
      if (this._activeTabId === tab.id && !tab.localPage && !this.viewsSuppressed && !this.overlayVisible) {
        this.wakeTab(tab);
        this.syncVisibleViews();
      }
      this.notify();
    });
    bind('found-in-page', (_e, r) => { if (this.findState.tabId === tab.id && r) { this.findState.activeMatchOrdinal = r.activeMatchOrdinal || 0; this.findState.matches = r.matches || 0; this.notify(); } });
    bind('context-menu', (_e, params) => this.onContextMenu({ tab, params, webContents: wc }));
    bind('before-input-event', (event, input) => {
      const cmd = keyboardShortcut(input, this.customShortcuts);
      if (!cmd) return;
      if (cmd === 'find') { event.preventDefault?.(); this.onFindShortcut(); return; }
      if (cmd.startsWith('zoom-')) { event.preventDefault?.(); this.zoomActive(cmd.slice(5)); return; }
      if (this.onShortcut) { event.preventDefault?.(); this.onShortcut(tab, cmd); }
    });
    wc.setWindowOpenHandler?.((details) => {
      if (this.onWindowOpen) return this.onWindowOpen({ tab, webContents: wc, details });
      if (isHttpUrl(details?.url)) this.onPopup({ url: details.url, tab });
      return { action: 'deny' };
    });
  }

  detachTabEvents(tab) {
    const wc = tab?.view?.webContents;
    for (const [ev, fn] of tab?.eventBindings || []) wc?.removeListener?.(ev, fn);
    if (tab) { tab.eventBindings = null; tab.eventController = null; }
  }

  navigationHistorySnapshot(tab) {
    const wc = tab?.view?.webContents;
    const nh = navHistory(wc);
    const entries = safeCall(nh, 'getAllEntries');
    if (!Array.isArray(entries) || entries.length === 0) return null;
    const idx = safeCall(nh, 'getActiveIndex');
    return { entries, index: Number.isInteger(idx) && idx >= 0 && idx < entries.length ? idx : entries.length - 1 };
  }

  autoSaveTabState(tab) {
    if (!tab || tab.destroyed || tab.errorPage || tab.crashed || isErrorDataUrl(tab.url)) return null;
    const snap = this.navigationHistorySnapshot(tab);
    tab.savedState = { url: tab.url, title: tab.title, favicon: tab.favicon, savedAt: nowIso(this.now), navigationHistory: snap || { entries: [{ url: tab.url, title: tab.title }], index: 0 } };
    this.onTabStateSaved(tab, tab.savedState);
    return tab.savedState;
  }

  recoverCrashedTab(tab, { clearCrashed = true, forceCrash = false } = {}) {
    if (!tab || tab.destroyed) return false;
    const saved = tab.savedState, savedUrl = saved?.url || tab.url;
    this.teardownView(tab, 'crashed', { forceCrash }); this.ensureTabView(tab);
    if (clearCrashed) tab.crashed = false;
    if (tab.view) {
      const nh = navHistory(tab.view.webContents);
      const entries = Array.isArray(saved?.navigationHistory) ? saved.navigationHistory : saved?.navigationHistory?.entries;
      if (entries?.length && typeof nh?.restore === 'function') {
        const idx = Number.isInteger(saved?.navigationHistory?.index) ? saved.navigationHistory.index : entries.length - 1;
        try { Promise.resolve(nh.restore({ entries, index: idx })).catch(() => {}); } catch {}
      } else if (savedUrl && isHttpUrl(savedUrl)) { tab._mainFrameLoading = true; tab.loading = true; tab.loadProgress = 0.12; loadUrlSafe(tab.view.webContents, savedUrl); }
      else loadUrlSafe(tab.view.webContents, `data:text/html;charset=utf-8,${encodeURIComponent(buildErrorPageHtml({ url: savedUrl, code: 'RENDERER_GONE', crashed: true }))}`);
      if (this._activeTabId === tab.id && !this.viewsSuppressed) { this.bringViewToFront(tab); this.updateViewBounds(true); safeCall(tab.view, 'setVisible', true); }
    }
    return true;
  }

  checkWatchdog(hangMs = WATCHDOG_HANG_TIMEOUT_MS) {
    const now = Date.now();
    for (const tab of this.tabs.values()) {
      if (tab.destroyed || tab.localPage) continue;
      const hung = tab.unresponsive && tab.unresponsiveSince && (now - tab.unresponsiveSince) >= hangMs;
      const dead = !tab.crashed && tab.view?.webContents && safeCall(tab.view.webContents, 'isCrashed');
      if (!hung && !dead) continue;
      this.onStabilityEvent?.('watchdog-recovery', { tabId: tab.id, url: tab.url, reason: hung ? 'unresponsive' : 'crashed', active: this._activeTabId === tab.id });
      tab.crashed = true; tab.unresponsive = false;
      tab.loadError = hung ? { code: 'UNRESPONSIVE', description: 'Page became unresponsive', reason: 'unresponsive' } : { code: 'RENDERER_GONE', description: 'The page renderer crashed.', reason: 'crashed' };
      if (this._activeTabId === tab.id) this.recoverCrashedTab(tab, { forceCrash: hung });
      else this.teardownView(tab, 'crashed', { forceCrash: hung });
      this.notify();
    }
  }

  sleepTab(idOrTab, activeSourceTabIds = null, { force = false } = {}) {
    const tab = typeof idOrTab === 'string' ? this.tabs.get(idOrTab) : idOrTab;
    if (!tab || this.tabs.get(tab.id) !== tab || tab.destroyed || tab.localPage || tab.id === this._activeTabId
      || tab.viewState === 'sleeping' || tab.sleepInFlight || !isHttpUrl(tab.url) || tab.loading
      || tab.mediaPlaying || this.isTabAudible(tab) || this.isTabBusy(tab, activeSourceTabIds)) return false;
    const sp = this.getActiveSplit();
    if (sp && (sp.left.id === tab.id || sp.right.id === tab.id)) return false;
    if (!force) {
      if (tab.pinned || tab.sleepBlocked) return false;
      if (this.sleepIdleMs <= 0) return false;
      const nowMs = Date.parse(nowIso(this.now));
      if (tab.lastAudibleAt && Number.isFinite(nowMs) && (nowMs - tab.lastAudibleAt) < MEDIA_SLEEP_GRACE_MS) return false;
      const idle = nowMs - Date.parse(tab.lastActiveAt || '');
      if (!Number.isFinite(idle) || idle < this.sleepIdleMs) return false;
    }
    if (!tab.view) { tab.viewState = 'sleeping'; this.notify(); return true; }
    return this._sleepTabAsync(tab, tab.view, { force });
  }

  async _hasLiveBackgroundTasks(wc) {
    if (!wc || typeof wc.executeJavaScript !== 'function' || safeCall(wc, 'isDestroyed') === true) return false;
    try {
      const busy = await Promise.race([
        Promise.resolve(wc.executeJavaScript(`(async () => {
          try {
            const media = document.querySelectorAll('audio, video');
            for (const m of media) {
              if (!m.paused && !m.ended && m.readyState >= 2) return 'active';
            }
            if (navigator.locks && typeof navigator.locks.query === 'function' && typeof navigator.locks.request === 'function') {
              const probe = '__gmn_sleep_probe_' + Math.random().toString(36).slice(2);
              const ownBusy = await navigator.locks.request(probe, async () => {
                const st = await navigator.locks.query();
                const held = Array.isArray(st?.held) ? st.held : [];
                const me = held.find((l) => l.name === probe)?.clientId;
                if (!me) return false;
                return held.some((l) => l.clientId === me && l.name !== probe);
              });
              if (ownBusy) return 'active';
            }
            const dirtyInputs = document.querySelectorAll('textarea, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"])');
            for (const el of dirtyInputs) {
              if (!el.disabled && !el.readOnly && el.value !== el.defaultValue && String(el.value || '').trim().length > 0) return 'dirty-form';
            }
            const ae = document.activeElement;
            if (ae && ae.isContentEditable && String(ae.textContent || '').trim().length > 0) return 'dirty-form';
          } catch {}
          return false;
        })()`, true)).catch(() => false),
        new Promise((r) => { const t = setTimeout(() => r(false), 250); t.unref?.(); }),
      ]);
      return busy === 'active' || busy === 'dirty-form' ? busy : (busy ? 'active' : false);
    } catch { return false; }
  }

  _sleepTab(tab, view) { return this._sleepTabAsync(tab, view, { force: true }); }
  async _sleepTabAsync(tab, view, { force = false } = {}) {
    tab.sleepInFlight = true;
    const wc = view.webContents, wasAttached = tab.viewAttached;
    // Unthrottle before probing or firing beforeunload so a background-throttled renderer
    // does not time out the 1200ms close handshake and die asynchronously afterwards.
    this.setBackgroundThrottling(tab, false);
    if (!force && typeof wc?.executeJavaScript === 'function') {
      const busyKind = await this._hasLiveBackgroundTasks(wc);
      if (busyKind) {
        tab.sleepInFlight = false;
        tab.lastActiveAt = nowIso(this.now);
        if (busyKind === 'active') this.setBackgroundThrottling(tab, false);
        else if (tab.viewState === 'parked') this.setBackgroundThrottling(tab, true);
        return false;
      }
      if (tab.destroyed || tab.id === this._activeTabId || tab.view !== view) {
        tab.sleepInFlight = false;
        return false;
      }
    }
    // Capture navigation history before wc.close() destroys the underlying WebContents.
    // Keep the view attached and event listeners intact until we know beforeunload did not veto sleep,
    // so active background work (e.g. File System Access archives) is never detached or disrupted on veto.
    const nhBefore = navHistory(wc);
    const navEntriesBefore = safeCall(nhBefore, 'getAllEntries');
    const idxBefore = safeCall(nhBefore, 'getActiveIndex');
    const vetoed = await new Promise((resolve) => {
      if (!wc || typeof wc.close !== 'function' || safeCall(wc, 'isDestroyed')) return resolve(false);
      let done = false;
      const finish = (v) => { if (done) return; done = true; clearTimeout(t); wc.removeListener?.('will-prevent-unload', onV); wc.removeListener?.('destroyed', onD); resolve(v); };
      const onV = () => finish(true), onD = () => finish(false);
      const t = setTimeout(() => finish(true), 1200);
      wc.once?.('will-prevent-unload', onV); wc.once?.('destroyed', onD);
      try { wc.close({ waitForBeforeUnload: true }); } catch { finish(false); }
    });
    tab.sleepInFlight = false;
    const actuallyDestroyed = safeCall(wc, 'isDestroyed') === true;
    if (vetoed && !actuallyDestroyed) {
      tab.sleepBlocked = true;
      tab.lastActiveAt = nowIso(this.now);
      this.setBackgroundThrottling(tab, false);
      this.notify(); return false;
    }
    if (wasAttached) { safeCall(this.container, 'removeChildView', view); tab.viewAttached = false; }
    this.detachTabEvents(tab); safeCall(view, 'setVisible', false);
    const nh = navHistory(wc);
    const navEntries = (Array.isArray(navEntriesBefore) && navEntriesBefore.length) ? navEntriesBefore : safeCall(nh, 'getAllEntries');
    const entries = Array.isArray(navEntries) && navEntries.length ? navEntries : [{ url: tab.url, title: tab.title }];
    const idx = Number.isInteger(idxBefore) ? idxBefore : safeCall(nh, 'getActiveIndex');
    const safeIdx = Number.isInteger(idx) && idx >= 0 && idx < entries.length ? idx : entries.length - 1;
    tab.sleepSnapshot = { entries, index: safeIdx, url: tab.url, title: tab.title, favicon: tab.favicon, zoomFactor: tab.zoomFactor };
    this.teardownView(tab, 'sleeping', { alreadyClosed: true });
    if (this._activeTabId === tab.id && !tab.destroyed) { this.wakeTab(tab); this.syncVisibleViews(); }
    this.notify(); return true;
  }

  wakeTab(idOrTab) {
    const tab = typeof idOrTab === 'string' ? this.tabs.get(idOrTab) : idOrTab;
    if (!tab || tab.destroyed) return false;
    if (tab.view && tab.viewState !== 'sleeping' && tab.viewState !== 'deferred') return true;
    const snap = tab.sleepSnapshot, targetUrl = snap?.url || tab.url;
    tab.sleepSnapshot = null;
    if (!targetUrl || tab.localPage) { tab.viewState = 'parked'; return true; }
    this.ensureTabView(tab);
    if (tab.view) {
      tab._mainFrameLoading = true;
      tab.loading = true;
      tab.loadProgress = 0.12;
      const nh = navHistory(tab.view.webContents);
      if (snap?.entries && typeof nh?.restore === 'function') {
        try { Promise.resolve(nh.restore({ entries: snap.entries, index: snap.index })).catch(() => loadUrlSafe(tab.view.webContents, targetUrl)); } catch {}
      } else loadUrlSafe(tab.view.webContents, targetUrl);
    }
    this.notify(); return true;
  }

  createTab(rawUrl = '', activate = true, options = {}) {
    const fallbackUrl = !rawUrl && !options.localPage ? (this.newTabUrl() || '') : rawUrl;
    const normalized = fallbackUrl ? this.normalizeUrl(fallbackUrl) : '';
    const optRoute = options.localPage ? localPageRouteForUrl(localPageUrl(options.localPage, options.localSection)) : null;
    const route = optRoute || localPageRouteForUrl(normalized) || (!normalized ? localPageRouteForUrl('gemini://home') : null);
    const localPage = route?.page || null, localSection = route?.section || null;
    const url = localPage ? (localPage === 'home' ? '' : route.url) : normalized;
    const id = options.id || this.idFactory();
    const lazy = Boolean(options.lazy === true && !activate && !localPage && url);
    const tab = {
      id, url, title: options.title || displayTitleForUrl(url || route?.url || ''), favicon: options.favicon || '',
      pinned: Boolean(options.pinned), pinnedUrl: options.pinned ? (typeof options.pinnedUrl === 'string' && options.pinnedUrl ? options.pinnedUrl : (route?.url || url || '')) : '',
      muted: Boolean(options.muted), audible: false, mediaPlaying: false,
      _mainFrameLoading: !localPage && !lazy && Boolean(url),
      loading: !localPage && !lazy && Boolean(url), loadProgress: !localPage && !lazy && Boolean(url) ? 0.12 : 0, crashed: false, failed: false,
      unresponsive: false, unresponsiveSince: null, loadError: null, canGoBack: false, canGoForward: false,
      zoomFactor: Number(options.zoomFactor) || this.defaultZoomFactor || 1, zoomCustomized: Boolean(options.zoomFactor && Math.abs(Number(options.zoomFactor) - (this.defaultZoomFactor || 1)) > 0.001),
      groupId: options.pinned ? null : (options.groupId || null), containerId: options.containerId || null,
      activePartition: null,
      localPage, localSection, localUrl: route?.url || '', view: null, viewAttached: false,
      viewState: lazy ? 'deferred' : 'parked', lastViewBounds: null, backgroundThrottling: null,
      lastActiveAt: nowIso(this.now), destroyed: false, sleepInFlight: false, sleepBlocked: false, sleepSnapshot: null, eventBindings: null,
    };
    const entries = [...this.tabs.entries()];
    const pinnedCount = entries.reduce((n, [, t]) => n + (t.pinned ? 1 : 0), 0);
    let insertAt = tab.pinned ? pinnedCount : entries.length;
    if (Number.isSafeInteger(options.index) && options.index >= 0 && options.index <= entries.length) insertAt = options.index;
    else if (!tab.pinned && this.newTabNextToActive && this._activeTabId && !options.appendEnd) {
      const i = entries.findIndex(([tid]) => tid === this._activeTabId);
      if (i >= 0) insertAt = i + 1;
    }
    insertAt = tab.pinned ? Math.min(insertAt, pinnedCount) : Math.max(insertAt, pinnedCount);
    entries.splice(insertAt, 0, [id, tab]);
    this.tabs = new Map(entries);
    if (!localPage && !lazy && url) {
      this.ensureTabView(tab);
      if (tab.view) {
        if (activate && !this.viewsSuppressed) this.setBackgroundThrottling(tab, false);
        else if (this.viewsSuppressed) this.setBackgroundThrottling(tab, true);
        const nh = navHistory(tab.view.webContents);
        const histEntries = options.navigationHistory?.entries;
        if (Array.isArray(histEntries) && histEntries.length && typeof nh?.restore === 'function') {
          const histIdx = Number.isInteger(options.navigationHistory?.index) ? options.navigationHistory.index : histEntries.length - 1;
          try { Promise.resolve(nh.restore({ entries: histEntries, index: histIdx })).catch(() => loadUrlSafe(tab.view.webContents, url)); } catch {}
        } else {
          const loadOpts = (typeof options.httpReferrer === 'string' && options.httpReferrer) ? { httpReferrer: options.httpReferrer } : undefined;
          loadUrlSafe(tab.view.webContents, url, loadOpts);
        }
      }
    }
    if (activate || (!this._activeTabId && !lazy)) this.activateTab(id);
    else { if (tab.view) this.setBackgroundThrottling(tab, true); this.notify(); }
    this.onTabStateSaved(tab, null);
    return id;
  }

  duplicateTab(id, activate = true) {
    const src = this.tabs.get(id);
    if (!src) return null;
    return this.createTab(src.localUrl || src.url, activate, { title: src.title, favicon: src.favicon, groupId: src.groupId, containerId: src.containerId, index: [...this.tabs.keys()].indexOf(id) + 1 });
  }

  activateTab(id) {
    const tab = this.tabs.get(id);
    if (!tab || tab.destroyed) return false;
    const viewDead = Boolean(tab.view && safeCall(tab.view.webContents, 'isDestroyed') === true);
    if (this._activeTabId === id && this.visiblePage === (tab.localPage || 'browser') && (tab.localPage || (tab.view && !viewDead && tab.viewState === 'live'))) return true;
    const prev = this.getActive();
    if (prev && prev !== tab) {
      prev.lastActiveAt = nowIso(this.now);
      if (this.findState?.tabId && this.findState.tabId !== id) {
        const prevFindTab = this.tabs.get(this.findState.tabId);
        safeCall(prevFindTab?.view?.webContents, 'stopFindInPage', 'clearSelection');
        this.findState = { tabId: null, text: '', activeMatchOrdinal: 0, matches: 0 };
      }
    }
    this._activeTabId = id; tab.lastActiveAt = nowIso(this.now);
    this.visiblePage = tab.localPage || 'browser';
    if (!tab.localPage) {
      if (viewDead) this.teardownView(tab, 'sleeping', { alreadyClosed: true });
      if (tab.viewState === 'sleeping' || tab.viewState === 'deferred' || !tab.view) this.wakeTab(tab);
    }
    this.syncVisibleViews();
    if (!this.viewsSuppressed && !this.overlayVisible) { if (this.visiblePage === 'browser' && tab.view) this.onFocusRemote(tab); else this.onFocusShell(); }
    this.notify(); return true;
  }

  recordRecentlyClosed(tab) {
    if (!tab || this.privateMode || this.recentlyClosedLimit <= 0) return;
    const url = tab.localUrl || tab.url;
    if (!url) return;
    this.recentlyClosed.unshift({ id: this.idFactory(), url, title: tab.title || url, favicon: tab.favicon || '', closedAt: nowIso(this.now) });
    if (this.recentlyClosed.length > this.recentlyClosedLimit) this.recentlyClosed.length = this.recentlyClosedLimit;
  }

  _finalizeCloseTab(id, { alreadyClosed = false } = {}) {
    const tab = this.tabs.get(id);
    if (!tab || tab.destroyed) return false;
    tab.closeInFlight = false;
    const keys = [...this.tabs.keys()], idx = keys.indexOf(id);
    this.recordRecentlyClosed(tab); tab.destroyed = true; this.teardownView(tab, 'destroyed', { alreadyClosed }); this.tabs.delete(id);
    if (this.splitView && (this.splitView.leftTabId === id || this.splitView.rightTabId === id)) this.splitView = null;
    if (this.tabs.size === 0) {
      this._activeTabId = null;
      if (this.keepOneTab || !this.closeWindowWithLastTab) this.createTab('', true);
      else { this.notify(); if (this.onWindowShouldClose() === false) this.createTab('', true); }
      return true;
    }
    if (this._activeTabId === id) this.activateTab(keys[idx + 1] || keys[idx - 1] || [...this.tabs.keys()][0]);
    else { this.syncVisibleViews(); this.notify(); }
    this.onTabStateSaved(null, null); return true;
  }

  closeTab(id, { respectBeforeUnload = false } = {}) {
    const tab = this.tabs.get(id);
    if (!tab || tab.destroyed) return false;
    const wc = tab.view?.webContents;
    if (respectBeforeUnload && wc && isHttpUrl(tab.url) && !tab.crashed && !tab.failed && !tab.errorPage
      && typeof wc.close === 'function' && safeCall(wc, 'isDestroyed') !== true) {
      if (tab.closeInFlight) return false;
      tab.closeInFlight = true;
      this.setBackgroundThrottling(tab, false);
      return new Promise((resolve) => {
        let done = false;
        const finish = (vetoed, alreadyClosed = false) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          wc.removeListener?.('will-prevent-unload', onVeto);
          wc.removeListener?.('destroyed', onDestroyed);
          if (vetoed) {
            if (typeof this.onConfirmBeforeUnload === 'function' && !tab.destroyed) {
              let settled = false;
              const settleConfirm = (leave, closedMeanwhile = false) => {
                if (settled) return;
                settled = true;
                wc.removeListener?.('destroyed', onDestroyedDuringConfirm);
                tab.closeInFlight = false;
                if (closedMeanwhile) resolve(this._finalizeCloseTab(id, { alreadyClosed: true }));
                else resolve(leave ? this._finalizeCloseTab(id, { alreadyClosed: false }) : false);
              };
              const onDestroyedDuringConfirm = () => settleConfirm(true, true);
              wc.once?.('destroyed', onDestroyedDuringConfirm);
              Promise.resolve(this.onConfirmBeforeUnload(tab)).then(
                (leave) => settleConfirm(Boolean(leave), false),
                () => settleConfirm(false, false),
              );
              return;
            }
            tab.closeInFlight = false;
            resolve(false);
            return;
          }
          resolve(this._finalizeCloseTab(id, { alreadyClosed }));
        };
        const onVeto = () => finish(true, false);
        const onDestroyed = () => finish(false, true);
        const timer = setTimeout(() => finish(false, false), 900);
        timer.unref?.();
        wc.once?.('will-prevent-unload', onVeto);
        wc.once?.('destroyed', onDestroyed);
        try { wc.close({ waitForBeforeUnload: true }); } catch { finish(false, false); }
      });
    }
    return this._finalizeCloseTab(id, { alreadyClosed: false });
  }

  closeOtherTabs(keepId) { for (const id of [...this.tabs.keys()]) if (id !== keepId && !this.tabs.get(id)?.pinned) this.closeTab(id); return true; }
  closeTabsToRight(anchorId) {
    const keys = [...this.tabs.keys()], idx = keys.indexOf(anchorId);
    if (idx < 0) return false;
    for (const id of keys.slice(idx + 1)) if (!this.tabs.get(id)?.pinned) this.closeTab(id);
    return true;
  }
  restoreRecentlyClosed(specificUrl = '') {
    if (specificUrl) {
      const idx = this.recentlyClosed.findIndex((r) => r.url === specificUrl);
      if (idx >= 0) {
        const [item] = this.recentlyClosed.splice(idx, 1);
        return Boolean(this.createTab(item.url, true, { title: item.title, favicon: item.favicon }));
      }
      return Boolean(this.createTab(specificUrl, true));
    }
    const item = this.recentlyClosed.shift();
    return item ? Boolean(this.createTab(item.url, true, { title: item.title, favicon: item.favicon })) : false;
  }
  restoreClosedTab(id) {
    const idx = this.recentlyClosed.findIndex((r) => r.id === id);
    if (idx < 0) return false;
    const [item] = this.recentlyClosed.splice(idx, 1);
    this.createTab(item.url, true, { title: item.title, favicon: item.favicon }); return true;
  }
  reorderTab(sourceId, targetId, position = 'before') {
    if (!this.tabs.has(sourceId) || !this.tabs.has(targetId) || sourceId === targetId) return false;
    const srcTab = this.tabs.get(sourceId), tgtTab = this.tabs.get(targetId);
    if (Boolean(srcTab?.pinned) !== Boolean(tgtTab?.pinned)) return false;
    const entries = [...this.tabs.entries()];
    const [src] = entries.splice(entries.findIndex(([id]) => id === sourceId), 1);
    const tgt = entries.findIndex(([id]) => id === targetId) + (position === 'after' ? 1 : 0);
    entries.splice(tgt, 0, src);
    this.tabs = new Map(entries.sort(([, a], [, b]) => Number(b.pinned) - Number(a.pinned)));
    this.notify(); this.onTabStateSaved(srcTab, null); return true;
  }
  pinTab(id, value) {
    const tab = this.tabs.get(id); if (!tab) return false;
    const nextPinned = value === undefined ? !tab.pinned : Boolean(value);
    if (nextPinned === tab.pinned) return true;
    tab.pinned = nextPinned;
    if (tab.pinned) {
      tab.groupId = null;
      if (!tab.pinnedUrl) tab.pinnedUrl = tab.localUrl || tab.url || '';
      if (this.splitView && (this.splitView.leftTabId === id || this.splitView.rightTabId === id)) {
        this.splitView = null;
        this.secondaryViewport = null;
        this.syncVisibleViews();
      }
    } else {
      tab.pinnedUrl = '';
    }
    this.tabs = new Map([...this.tabs.entries()].sort(([, a], [, b]) => Number(b.pinned) - Number(a.pinned)));
    this.notify(); this.onTabStateSaved(tab, null); return true;
  }
  muteTab(id, value) {
    const tab = this.tabs.get(id); if (!tab) return false;
    tab.muted = value === undefined ? !tab.muted : Boolean(value);
    safeCall(tab.view?.webContents, 'setAudioMuted', tab.muted);
    this.notify(); return true;
  }

  navigateActive(rawInput) {
    const tab = this.getActive() || this.getTab(this.createTab('', true));
    if (!tab) return false;
    const normalized = rawInput ? this.normalizeUrl(rawInput) : '';
    const route = localPageRouteForUrl(normalized) || (!normalized ? localPageRouteForUrl('gemini://home') : null);
    if (route) {
      Object.assign(tab, { localPage: route.page, localSection: route.section || null, localUrl: route.url, url: route.page === 'home' ? '' : route.url, title: displayTitleForLocalPage(route.page), _mainFrameLoading: false, loading: false, loadProgress: 1, failed: false, crashed: false });
      this.visiblePage = route.page; this.syncVisibleViews();
      if (!this.viewsSuppressed) this.onFocusShell();
      this.notify(); return true;
    }
    Object.assign(tab, { localPage: null, localSection: null, localUrl: '', url: normalized, title: displayTitleForUrl(normalized), _mainFrameLoading: true, loading: true, loadProgress: 0.12, failed: false, crashed: false });
    this.visiblePage = 'browser'; this.ensureTabView(tab); this.setBackgroundThrottling(tab, false); this.syncVisibleViews();
    if (tab.view) { loadUrlSafe(tab.view.webContents, normalized); if (!this.viewsSuppressed && !this.overlayVisible) this.onFocusRemote(tab); }
    this.notify(); return true;
  }

  showLocalPage(page = 'home', section = '') { return this.navigateActive(localPageUrl(page, section)); }
  showHomeInActiveTab() { return this.showLocalPage('home'); }
  showActiveBrowser() {
    const tab = this.getActive();
    if (!tab || tab.localPage) return false;
    this.visiblePage = 'browser'; this.syncVisibleViews();
    if (!this.viewsSuppressed && !this.overlayVisible) this.onFocusRemote(tab);
    this.notify(); return true;
  }

  goBack() { const wc = this.getActive()?.view?.webContents; if (!wc || !navCan(wc, 'canGoBack')) return false; (navHistory(wc)?.goBack || wc.goBack)?.call(navHistory(wc)?.goBack ? navHistory(wc) : wc); return true; }
  goForward() { const wc = this.getActive()?.view?.webContents; if (!wc || !navCan(wc, 'canGoForward')) return false; (navHistory(wc)?.goForward || wc.goForward)?.call(navHistory(wc)?.goForward ? navHistory(wc) : wc); return true; }
  goHistoryIndex(index) { const nh = navHistory(this.getActive()?.view?.webContents); if (!nh?.goToIndex || !Number.isInteger(index)) return false; try { nh.goToIndex(index); return true; } catch { return false; } }

  reload(hard = false) {
    const tab = this.getActive();
    if (!tab || tab.localPage) return false;
    if (tab.crashed || tab.failed || !tab.view) {
      tab.crashed = false; tab.failed = false; this.ensureTabView(tab);
      if (!tab.url || !tab.view) return false;
      tab._mainFrameLoading = true; tab.loading = true; tab.loadProgress = 0.12; loadUrlSafe(tab.view.webContents, tab.url); this.syncVisibleViews(); this.notify(); return true;
    }
    tab._mainFrameLoading = true; tab.loading = true; tab.loadProgress = 0.12;
    const wc = tab.view.webContents, cur = safeCall(wc, 'getURL') || '', wasLive = tab.viewAttached && tab.viewState === 'live';
    if ((tab.errorPage || !cur || cur === 'about:blank' || isErrorDataUrl(cur)) && tab.url) { tab.errorPage = false; loadUrlSafe(wc, tab.url); }
    else if (hard && typeof wc.reloadIgnoringCache === 'function') wc.reloadIgnoringCache();
    else wc.reload?.();
    if (this._activeTabId === tab.id && !this.viewsSuppressed && !this.overlayVisible) {
      this.bringViewToFront(tab); this.updateViewBounds(true); safeCall(tab.view, 'setVisible', true);
      if (wasLive) safeCall(wc, 'invalidate');
    }
    this.notify();
    return true;
  }

  stop() {
    const tab = this.getActive();
    safeCall(tab?.view?.webContents, 'stop');
    if (tab) { tab._mainFrameLoading = false; tab.loading = false; tab.loadProgress = 1; this.notify(); }
    return true;
  }
  print() { safeCall(this.getActive()?.view?.webContents, 'print'); return true; }
  openDevTools() {
    const wc = this.getActive()?.view?.webContents;
    if (!wc || safeCall(wc, 'isDestroyed')) return false;
    if (safeCall(wc, 'isDevToolsOpened')) safeCall(wc, 'closeDevTools');
    else safeCall(wc, 'openDevTools', { mode: 'detach' });
    return true;
  }
  applyZoom(tab) { if (tab?.view?.webContents) safeCall(tab.view.webContents, 'setZoomFactor', tab.zoomFactor || 1); }
  zoomActive(action = 'reset') {
    const tab = this.getActive(); if (!tab) return 1;
    const baseDefault = this.defaultZoomFactor || 1;
    const cur = tab.zoomFactor || baseDefault;
    let next = baseDefault;
    if (action === 'in') next = ZOOM_FACTORS.find((f) => f > cur + 0.001) || ZOOM_FACTORS.at(-1);
    else if (action === 'out') next = [...ZOOM_FACTORS].reverse().find((f) => f < cur - 0.001) || ZOOM_FACTORS[0];
    else if (typeof action === 'number' && Number.isFinite(action)) next = clamp(action, 0.25, 5);
    tab.zoomFactor = next;
    tab.zoomCustomized = action !== 'reset' && Math.abs(next - baseDefault) > 0.001;
    this.applyZoom(tab); this.notify(); return next;
  }
  findInPage(text, { forward = true, findNext = false } = {}) {
    const tab = this.getActive(), wc = tab?.view?.webContents;
    if (!wc || !text) return this.stopFind();
    const query = String(text);
    const sameSession = Boolean(findNext && this.findState?.tabId === tab.id && this.findState?.text === query);
    // Electron's findInPage uses `findNext: true` to BEGIN a new search session and `false` for follow-up Next/Prev steps.
    const beginNewSession = !sameSession;
    this.findState = sameSession
      ? { ...this.findState, tabId: tab.id, text: query }
      : { tabId: tab.id, text: query, activeMatchOrdinal: 0, matches: 0 };
    try { wc.findInPage(query, { forward: forward !== false, findNext: beginNewSession }); } catch {}
    return true;
  }
  stopFind(action = 'clearSelection') {
    const tab = this.findState.tabId ? this.tabs.get(this.findState.tabId) : this.getActive();
    safeCall(tab?.view?.webContents, 'stopFindInPage', action);
    this.findState = { tabId: null, text: '', activeMatchOrdinal: 0, matches: 0 }; this.notify(); return true;
  }

  createGroup({ id = this.idFactory(), title = 'Group', color = GROUP_COLORS[this.groups.size % GROUP_COLORS.length], tabIds = [], tabId = null } = {}) {
    const group = { id, title: String(title || 'Group').slice(0, MAX_GROUP_TITLE_LENGTH), color, collapsed: false };
    this.groups.set(id, group);
    for (const tid of (tabIds.length ? tabIds : (tabId ? [tabId] : []))) { const t = this.tabs.get(tid); if (t && !t.pinned) t.groupId = id; }
    this.notify(); return group;
  }
  updateGroup(id, patch = {}) {
    const g = this.groups.get(id); if (!g) return false;
    if (typeof patch.title === 'string') g.title = patch.title.slice(0, MAX_GROUP_TITLE_LENGTH);
    if (typeof patch.color === 'string' && patch.color) g.color = patch.color;
    if (typeof patch.collapsed === 'boolean') g.collapsed = patch.collapsed;
    this.notify(); return true;
  }
  setGroupCollapsed(id, collapsed) { return this.updateGroup(id, { collapsed: Boolean(collapsed) }); }
  setTabGroup(tabId, groupId) { const t = this.tabs.get(tabId); if (!t || t.pinned) return false; t.groupId = groupId && this.groups.has(groupId) ? groupId : null; this.notify(); return true; }
  deleteGroup(id) { if (!this.groups.delete(id)) return false; for (const t of this.tabs.values()) if (t.groupId === id) t.groupId = null; this.notify(); return true; }
  async closeGroup(id) { const ids = [...this.tabs.values()].filter((t) => t.groupId === id).map((t) => t.id); this.groups.delete(id); for (const tid of ids) await this.closeTab(tid); return true; }

  serializeTab(t) {
    const isSleeping = t.viewState === 'sleeping' || t.viewState === 'deferred' || (!t.localPage && !t.view && t.id !== this._activeTabId);
    const nh = t.view?.webContents ? navHistory(t.view.webContents) : null;
    const rawEntries = nh ? safeCall(nh, 'getAllEntries') : null;
    const hasEntries = Array.isArray(rawEntries) && rawEntries.length > 0;
    const history = hasEntries
      ? rawEntries.map((e) => String(e?.url || ''))
      : (t.sleepSnapshot?.entries?.length ? t.sleepSnapshot.entries.map((e) => String(e?.url || '')) : []);
    const rawIdx = hasEntries ? safeCall(nh, 'getActiveIndex') : (t.sleepSnapshot?.index ?? -1);
    const historyIndex = Number.isInteger(rawIdx) && rawIdx >= 0 && rawIdx < history.length ? rawIdx : Math.max(0, history.length - 1);
    return {
      id: t.id, url: t.localUrl || t.url || '', title: t.title || 'New Tab', favicon: t.favicon || '',
      pinned: t.pinned, pinnedUrl: t.pinned ? (t.pinnedUrl || t.localUrl || t.url || '') : '',
      muted: t.muted, audible: t.audible, loading: t.loading, loadProgress: t.loadProgress,
      sleeping: isSleeping, hibernated: isSleeping, crashed: t.crashed,
      unresponsive: Boolean(t.unresponsive), failed: t.failed, loadError: t.loadError, canGoBack: t.canGoBack,
      canGoForward: t.canGoForward, history, historyIndex, zoomFactor: t.zoomFactor || 1, zoom: Math.round((t.zoomFactor || 1) * 100),
      groupId: t.groupId, containerId: t.containerId, pid: t.view?.webContents ? (safeCall(t.view.webContents, 'getOSProcessId') || null) : null, thumbnail: null, localPage: t.localPage, localSection: t.localSection,
    };
  }
  async captureTabThumbnail(tab, { force = false } = {}) {
    if (!tab || tab.destroyed || tab.localPage || !tab.view?.webContents) return tab?.thumbnail || null;
    const wc = tab.view.webContents;
    if (safeCall(wc, 'isDestroyed') === true || typeof wc.capturePage !== 'function') return tab.thumbnail || null;
    const now = Date.now();
    if (!force && tab.thumbnail && tab.thumbnailUrl === tab.url && (now - (tab.thumbnailAt || 0)) < 15000) return tab.thumbnail;
    if (tab.viewState !== 'live') return tab.thumbnail || null;
    if (tab._thumbInFlight) return tab._thumbInFlight;
    tab._thumbInFlight = (async () => {
      try {
        const img = await Promise.race([
          wc.capturePage(),
          new Promise((r) => { const t = setTimeout(() => r(null), 650); t.unref?.(); }),
        ]);
        if (!img || img.isEmpty?.() || tab.destroyed) return tab.thumbnail || null;
        const resized = typeof img.resize === 'function' ? img.resize({ width: 240, quality: 'good' }) : img;
        const buf = typeof resized.toJPEG === 'function' ? resized.toJPEG(70) : null;
        if (buf && buf.length > 0) {
          tab.thumbnail = `data:image/jpeg;base64,${buf.toString('base64')}`;
          tab.thumbnailUrl = tab.url;
          tab.thumbnailAt = Date.now();
        }
      } catch {} finally {
        tab._thumbInFlight = null;
      }
      return tab.thumbnail || null;
    })();
    return tab._thumbInFlight;
  }

  tabSummary(tab) { return tab ? { ...this.serializeTab(tab), thumbnail: tab.thumbnail ?? null } : null; }
  getState() {
    const active = this.getActive();
    return {
      tabs: [...this.tabs.values()].map((t) => this.serializeTab(t)),
      groups: [...this.groups.values()].map((g) => ({ ...g })),
      activeTabId: this._activeTabId, current: active ? this.serializeTab(active) : null,
      visiblePage: this.visiblePage, overlayVisible: this.overlayVisible,
      splitView: this.splitView ? { ...this.splitView } : null,
      splitTabIds: this.splitView ? [this.splitView.leftTabId, this.splitView.rightTabId] : [],
      recentlyClosed: this.recentlyClosed.map((r) => ({ ...r })), find: { ...this.findState },
      ublockBlockedPage: this.getBlockedForActive(),
    };
  }
  getRestoreSnapshot() {
    return {
      activeTabId: this._activeTabId,
      tabs: [...this.tabs.values()].filter((t) => !t.destroyed).map((t) => ({ id: t.id, url: t.localUrl || t.url || '', title: t.title || '', favicon: t.favicon || '', pinned: t.pinned, pinnedUrl: t.pinned ? (t.pinnedUrl || t.localUrl || t.url || '') : '', groupId: t.groupId, localPage: t.localPage, localSection: t.localSection })),
      groups: [...this.groups.values()].map((g) => ({ ...g })),
    };
  }
  destroyAll() {
    if (this._notifyHandle) { clearImmediate(this._notifyHandle); this._notifyHandle = null; }
    for (const tab of [...this.tabs.values()]) { tab.destroyed = true; this.teardownView(tab, 'destroyed'); }
    this.tabs.clear(); this.groups.clear();
    if (this.spareView) { try { this.spareView.webContents?.close?.({ waitForBeforeUnload: false }); this.spareView.webContents?.destroy?.(); } catch {} this.spareView = null; }
    this._activeTabId = null;
  }
}

module.exports = {
  CONTENT_CORNER_RADIUS, GROUP_COLORS, MAX_GROUP_TITLE_LENGTH, TabController,
  WATCHDOG_HANG_TIMEOUT_MS, ZOOM_FACTORS, buildErrorPageHtml,
  inputKey, keyboardShortcut, parseShortcutCombo, primaryModifierPressed, zoomActionForInput,
};
