const crypto = require('node:crypto');
const { LOCAL_PAGE_URLS, isFileUrl, localPageRouteForUrl } = require('./navigation.js');
const { isGoogleAuthUrl, googleAuthUserAgent } = require('./session-manager.js');

function prepareNavigationUserAgent(webContents, url) {
  if (!webContents || typeof url !== 'string' || !isGoogleAuthUrl(url)) return;
  try {
    const authUa = googleAuthUserAgent();
    if (typeof webContents.getUserAgent !== 'function' || webContents.getUserAgent() !== authUa) {
      webContents.setUserAgent?.(authUa);
    }
  } catch {}
}

const GROUP_COLORS = Object.freeze(['blue', 'purple', 'pink', 'red', 'orange', 'green']);
const MAX_GROUP_TITLE_LENGTH = 80;
const WATCHDOG_HANG_TIMEOUT_MS = 60000;
const CONTENT_CORNER_RADIUS = 0;
const ZOOM_FACTORS = Object.freeze([0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]);
const ZOOM_FACTOR_SET = new Set(ZOOM_FACTORS);
const LOCAL_PAGE_TITLES = Object.freeze({
  home: 'New tab',
  favorites: 'Bookmarks',
  history: 'History',
  downloads: 'Downloads',
  settings: 'Settings',
});

function safeCall(target, method, ...args) {
  if (!target || typeof target[method] !== 'function') return undefined;
  try {
    return target[method](...args);
  } catch {
    return undefined;
  }
}

function faviconUrlForPage(url) {
  try {
    const page = new URL(url);
    return page.protocol === 'http:' || page.protocol === 'https:'
      ? new URL('/favicon.ico', page.origin).toString()
      : '';
  } catch {
    return '';
  }
}

function urlsMatchForFailure(validatedUrl, tabUrl) {
  if (!validatedUrl || !tabUrl) return true;
  if (String(validatedUrl) === String(tabUrl)) return true;
  try {
    const a = new URL(validatedUrl);
    const b = new URL(tabUrl);
    const pathA = a.pathname.replace(/\/+$/, '');
    const pathB = b.pathname.replace(/\/+$/, '');
    if (a.host === b.host && pathA === pathB && a.search === b.search) return true;
    return a.origin === b.origin && pathA === pathB;
  } catch {
    return false;
  }
}

function buildErrorPageHtml({ url, code, description }) {
  const escape = (str) => String(str || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>无法访问此网站</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; background: #ffffff; color: #202124; margin: 0; padding: 60px 40px 40px; display: flex; justify-content: center; }
    @media (prefers-color-scheme: dark) {
      body { background: #202124; color: #e8eaed; }
      .btn-primary { background: #8ab4f8 !important; color: #202124 !important; }
      .code { color: #9aa0a6 !important; }
    }
    .container { max-width: 600px; width: 100%; }
    .icon { width: 56px; height: 56px; margin-bottom: 24px; }
    h1 { font-size: 24px; font-weight: 500; margin: 0 0 16px; line-height: 1.3; }
    p { font-size: 14px; line-height: 1.6; margin: 0 0 12px; }
    .url { word-break: break-all; font-weight: 500; }
    ul { margin: 12px 0 24px; padding-left: 20px; font-size: 14px; line-height: 1.6; }
    .actions { margin-top: 24px; }
    .btn-primary { background: #1a73e8; color: #ffffff; border: none; border-radius: 4px; padding: 10px 24px; font-size: 14px; font-weight: 500; cursor: pointer; transition: background 150ms ease; }
    .btn-primary:hover { opacity: 0.9; }
    .code { margin-top: 32px; font-size: 12px; color: #5f6368; font-family: monospace; }
  </style>
</head>
<body>
  <div class="container">
    <svg class="icon" viewBox="0 0 48 48" fill="none">
      <circle cx="24" cy="24" r="22" stroke="#ea4335" stroke-width="3" fill="none"/>
      <path d="M24 13v14" stroke="#ea4335" stroke-width="3" stroke-linecap="round"/>
      <circle cx="24" cy="33" r="2" fill="#ea4335"/>
    </svg>
    <h1>无法访问此网站</h1>
    <p><span class="url">${escape(url)}</span> 无法访问或连接失败。</p>
    <p>请尝试以下方法：</p>
    <ul>
      <li>检查网络连接或本地文件路径是否正确</li>
      <li>检查代理服务器和防火墙设置</li>
      <li>确认网址或文件是否存在</li>
    </ul>
    <div class="actions">
      <button class="btn-primary" onclick="location.href=${JSON.stringify(url)}">重新加载</button>
    </div>
    <div class="code">${escape(code)}: ${escape(description)}</div>
  </div>
</body>
</html>`;
}

function buildCrashPageHtml({ url = '', reason = 'crashed', exitCode } = {}) {
  const escape = (str) => String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  const detail = exitCode !== undefined && exitCode !== null ? `${reason} (exit ${exitCode})` : reason;
  const reloadTarget = isBrowserUrl(url) ? url : '';
  const reloadAction = reloadTarget ? `location.href=${JSON.stringify(reloadTarget)}` : 'location.reload()';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Page crashed</title>
  <style>
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #ffffff;
      color: #202124;
      display: flex;
      justify-content: center;
      padding: 14vh 24px 0;
      line-height: 1.6;
    }
    @media (prefers-color-scheme: dark) {
      body { background: #202124; color: #e8eaed; }
      p, .code { color: #9aa0a6; }
      .btn-primary { background: #8ab4f8; color: #202124; }
    }
    .container { max-width: 560px; width: 100%; }
    .icon { width: 48px; height: 48px; margin-bottom: 20px; }
    h1 { font-size: 22px; font-weight: 500; margin-bottom: 12px; }
    p { font-size: 14px; color: #5f6368; margin-bottom: 14px; }
    .url { font-weight: 500; color: inherit; word-break: break-all; }
    .actions { margin-top: 22px; }
    .btn-primary { background: #1a73e8; color: #ffffff; border: none; border-radius: 6px; padding: 9px 22px; font-size: 14px; font-weight: 500; cursor: pointer; }
    .btn-primary:hover { opacity: 0.92; }
    .code { margin-top: 28px; font-size: 12px; color: #5f6368; font-family: monospace; }
  </style>
</head>
<body>
  <div class="container">
    <svg class="icon" viewBox="0 0 48 48" fill="none">
      <circle cx="24" cy="24" r="22" stroke="#ea4335" stroke-width="3" fill="none"/>
      <path d="M24 13v14" stroke="#ea4335" stroke-width="3" stroke-linecap="round"/>
      <circle cx="24" cy="33" r="2" fill="#ea4335"/>
    </svg>
    <h1>Aw, Snap!</h1>
    <p>Something went wrong while displaying ${reloadTarget ? `<span class="url">${escape(reloadTarget)}</span>` : 'this webpage'}.</p>
    <div class="actions">
      <button class="btn-primary" onclick="${escape(reloadAction)}">Reload</button>
    </div>
    <div class="code">RENDERER_GONE: ${escape(detail)}</div>
  </div>
</body>
</html>`;
}

function isValidHistorySnapshot(snapshot) {
  return Boolean(
    snapshot
    && Array.isArray(snapshot.entries)
    && snapshot.entries.length > 0
    && Number.isInteger(snapshot.index)
    && snapshot.index >= 0
    && snapshot.index < snapshot.entries.length
  );
}

function navigationApi(webContents) {
  try {
    return webContents?.navigationHistory || webContents;
  } catch {
    return webContents;
  }
}

function navigationCan(webContents, method) {
  const history = navigationApi(webContents);
  const result = safeCall(history, method);
  if (typeof result === 'boolean') return result;
  if (history !== webContents) {
    const legacyResult = safeCall(webContents, method);
    if (typeof legacyResult === 'boolean') return legacyResult;
  }
  const entries = safeCall(history, 'getAllEntries');
  const activeIndex = safeCall(history, 'getActiveIndex');
  if (!Array.isArray(entries) || !Number.isInteger(activeIndex)) return false;
  return method === 'canGoBack' ? activeIndex > 0 : activeIndex < entries.length - 1;
}

function navigationActiveIndex(webContents) {
  const history = navigationApi(webContents);
  const activeIndex = safeCall(history, 'getActiveIndex');
  if (Number.isInteger(activeIndex)) return activeIndex;
  if (history !== webContents) {
    const legacyIndex = safeCall(webContents, 'getActiveIndex');
    if (Number.isInteger(legacyIndex)) return legacyIndex;
  }
  return undefined;
}

function navigationCall(webContents, method) {
  const history = navigationApi(webContents);
  if (typeof history?.[method] === 'function') return safeCall(history, method);
  return safeCall(webContents, method);
}

function isoNow(now) {
  const value = typeof now === 'function' ? now() : now;
  const date = value instanceof Date ? value : new Date(value || Date.now());
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function isBrowserUrl(value) {
  return isHttpUrl(value) || isFileUrl(value) || /^chrome-extension:\/\/[a-p]{32}\//.test(value);
}

function isInternalErrorPageUrl(value) {
  return typeof value === 'string' && value.startsWith('data:text/html;charset=utf-8,');
}

function localPageUrl(page, section = '') {
  const base = LOCAL_PAGE_URLS[page] || '';
  if (page !== 'settings' || !section) return base;
  return localPageRouteForUrl(`${base}/${section}`)?.url || '';
}

function localRouteForTab(tab) {
  const localUrl = typeof tab?.localUrl === 'string' ? tab.localUrl : '';
  const tabUrl = typeof tab?.url === 'string' ? tab.url : '';
  const route = (localUrl || /^gemini:/i.test(tabUrl))
    ? (localPageRouteForUrl(localUrl) || localPageRouteForUrl(tabUrl))
    : null;
  if (route) return route;
  if (!tab?.localPage || !localPageUrl(tab.localPage)) return null;
  const section = tab.localPage === 'settings' ? String(tab.localSection || '') : '';
  const url = localPageUrl(tab.localPage, section);
  return url ? { page: tab.localPage, section, url } : null;
}

function pageForTab(tab) {
  return tab?.localPage || (tab?.url ? 'browser' : 'home');
}

function visibleTabUrl(tab) {
  if (tab?.localPage) return tab.localPage === 'home' ? '' : tab.localUrl || localPageUrl(tab.localPage, tab.localSection);
  return tab?.url || '';
}

function sameDocumentHashOnly(previousUrl, nextUrl) {
  const normalize = (value) => {
    try {
      const parsed = new URL(value);
      if (!['http:', 'https:'].includes(parsed.protocol)) return null;
      parsed.hash = '';
      return parsed.href;
    } catch {
      return null;
    }
  };
  const previous = normalize(previousUrl);
  const next = normalize(nextUrl);
  return Boolean(previous && next && previous === next && String(previousUrl).includes('#') !== String(nextUrl).includes('#'))
    || Boolean(previous && next && previous === next && String(previousUrl) !== String(nextUrl));
}

function nearestZoomFactor(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 1;
  return ZOOM_FACTORS.reduce((best, factor) => Math.abs(factor - numeric) < Math.abs(best - numeric) ? factor : best, 1);
}

function safeErrorDescription(value) {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 256)
    : '';
}

function inputKey(input = {}) {
  const key = String(input.key || '').toLowerCase();
  if (key) return key;
  return {
    equal: '=',
    numpadadd: 'add',
    numpadsubtract: 'subtract',
    digit0: '0',
    numpad0: '0',
  }[String(input.code || '').toLowerCase()] || '';
}

function primaryModifierPressed(input = {}, platform = process.platform) {
  const modifiers = Array.isArray(input.modifiers)
    ? input.modifiers.map((value) => String(value).toLowerCase())
    : String(input.modifiers || '').toLowerCase().split(/[+,\s]+/).filter(Boolean);
  const modifier = platform === 'darwin' ? 'meta' : 'control';
  return Boolean(input[modifier] || modifiers.includes(modifier));
}

function zoomActionForInput(input = {}) {
  const key = inputKey(input);
  if (key === '+' || key === '=' || key === 'add') return 'in';
  if (key === '-' || key === '_' || key === 'subtract') return 'out';
  if (key === '0') return 'reset';
  if (input.type === 'mouseWheel' || input.type === 'wheel') {
    const delta = Number(input.deltaY ?? input.wheelTicksY);
    if (Number.isFinite(delta) && delta !== 0) return delta < 0 ? 'in' : 'out';
  }
  return null;
}

function keyboardShortcut(input = {}, platform = process.platform) {
  const key = inputKey(input);
  const primary = platform === 'darwin' ? input.meta : input.control;
  if (!primary && !input.alt && !input.shift) {
    if (key === 'f6') return { action: 'focus-next' };
    if (key === 'f11') return { action: 'fullscreen' };
    if (key === 'f12') return { action: 'inspect' };
    if (key === 'contextmenu' || key === 'apps' || key === 'menu') return { action: 'context-menu' };
  }
  if (!primary && input.shift && !input.alt && key === 'f6') return { action: 'focus-previous' };
  if (!primary && input.shift && !input.alt && key === 'f10') return { action: 'context-menu' };
  if (platform === 'darwin' && input.meta && !input.control && !input.alt && (key === 'arrowleft' || key === 'arrowright')) {
    return { action: key === 'arrowleft' ? 'back' : 'forward' };
  }
  if (platform !== 'darwin' && input.alt && !input.control && !input.meta && (key === 'arrowleft' || key === 'arrowright')) {
    return { action: key === 'arrowleft' ? 'back' : 'forward' };
  }
  if (!primary || input.alt) return null;
  if (['a', 'c', 'v', 'x', 'y', 'z'].includes(key)) return null;
  if (key === 'i' && input.shift) return { action: 'inspect' };
  if (key === 'n') return { action: input.shift ? 'new-private-window' : 'new-window' };
  if (key === 't') return { action: input.shift ? 'restore-recently-closed' : 'new-tab' };
  if (key === 'w') return { action: input.shift ? 'close-window' : 'close-tab' };
  if (key === 'r') return { action: 'reload' };
  if (key === 'l' || (key === 'k' && !input.shift)) return { action: 'focus-address' };
  if (key === 'b' && input.shift) return { action: 'toggle-bookmark-bar' };
  if (key === 'h') return { action: 'history' };
  if (key === 'j') return { action: 'downloads' };
  if (key === 'o') return { action: 'open-local' };
  if (key === 's') return { action: 'save-page' };
  if (key === 'f') return { action: 'find' };
  if (key === 'p') return { action: 'print' };
  if (key === '+' || key === '=' || key === 'add') return { action: 'zoom-in' };
  if (key === '-' || key === '_' || key === 'subtract') return { action: 'zoom-out' };
  if (key === '0') return { action: 'zoom-reset' };
  if (key === ',') return { action: 'settings' };
  if (key === 'tab') return { action: input.shift ? 'previous-tab' : 'next-tab' };
  if (key === 'pageup') return { action: 'previous-tab' };
  if (key === 'pagedown') return { action: 'next-tab' };
  if (/^[1-9]$/.test(key)) return { action: 'select-tab', index: Number(key) };
  return null;
}

class TabController {
  constructor({
    ownerId,
    container,
    createView,
    sessionPartition = 'persist:main',
    privateMode = false,
    idFactory = () => crypto.randomUUID(),
    normalizeUrl = (value) => value,
    newTabUrl = () => '',
    onState = () => {},
    onTabsChanged = () => {},
    onVisit = () => {},
    onPopup = () => {},
    onWindowOpen = null,
    isTabBusy = () => false,
    onContextMenu = () => {},
    onBlockedNavigation = () => {},
    onRestoreNotice = () => {},
    onWindowShouldClose = () => {},
    onFocusShell = () => {},
    onFocusRemote = (tab) => safeCall(tab?.view?.webContents, 'focus'),
    onFindShortcut = () => {},
    onShortcut = null,
    closeWindowWithLastTab = true,
    recentlyClosedLimit = 25,
    keepOneTab = false,
    deferLocalViews = false,
    onTabStateSaved = () => {},
    now = () => new Date(),
  } = {}) {
    if (!ownerId || !container || typeof createView !== 'function') throw new Error('TabController requires an owner, container, and view factory');
    this.ownerId = ownerId;
    this.container = container;
    this.createView = createView;
    this.sessionPartition = sessionPartition;
    this.privateMode = privateMode;
    this.idFactory = idFactory;
    this.normalizeUrl = normalizeUrl;
    this.newTabUrl = newTabUrl;
    this.onState = onState;
    this.onTabsChanged = onTabsChanged;
    this.onVisit = onVisit;
    this.onPopup = onPopup;
    this.onWindowOpen = onWindowOpen;
    this.isTabBusy = isTabBusy;
    this.onContextMenu = onContextMenu;
    this.onBlockedNavigation = onBlockedNavigation;
    this.onRestoreNotice = onRestoreNotice;
    this.onWindowShouldClose = onWindowShouldClose;
    this.onFocusShell = onFocusShell;
    this.onFocusRemote = onFocusRemote;
    this.onFindShortcut = onFindShortcut;
    this.onShortcut = onShortcut;
    this.closeWindowWithLastTab = closeWindowWithLastTab !== false;
    this.recentlyClosedLimit = Math.max(0, Number.isInteger(recentlyClosedLimit) ? recentlyClosedLimit : 25);
    this.keepOneTab = keepOneTab === true;
    this.deferLocalViews = deferLocalViews === true;
    this.onTabStateSaved = onTabStateSaved;
    this.now = now;
    this.tabs = new Map();
    this.webContentsTabCache = new WeakMap();
    this.groups = new Map();
    this.recentlyClosed = [];
    this._activeTabId = null;
    this._selectionAnchorId = null;
    this.tabLayout = 'horizontal';
    this.layoutRevision = 0;
    this.visiblePage = 'home';
    this.overlayVisible = false;
    this.viewport = { x: 0, y: 112, width: 1200, height: 700 };
    this.pendingTabPatches = new Map();
    this.notificationHandle = null;
    this.notificationCancel = null;
    this.notificationMetrics = {
      deferredEvents: 0,
      notificationBatches: 0,
      lastBatchSize: 0,
      priorityEvents: [],
    };
  }

  get activeTabId() {
    return this._activeTabId;
  }

  has(id) {
    return this.tabs.has(id);
  }

  ownsWebContents(webContents) {
    return Boolean(this.getTabForWebContents(webContents));
  }

  getTabForWebContents(webContents) {
    if (!webContents) return null;
    const cached = typeof webContents === 'object' ? this.webContentsTabCache.get(webContents) : null;
    const cachedContents = cached?.view?.webContents;
    const cachedMatches = cachedContents === webContents
      || (cachedContents?.id && cachedContents.id === webContents.id);
    if (cached && cachedMatches && this.tabs.get(cached.id) === cached && !cached.destroyed) return cached;
    for (const tab of this.tabs.values()) {
      if (tab.view?.webContents === webContents || (tab.view?.webContents?.id && tab.view.webContents.id === webContents.id)) {
        if (typeof webContents === 'object') this.webContentsTabCache.set(webContents, tab);
        if (typeof tab.view?.webContents === 'object') this.webContentsTabCache.set(tab.view.webContents, tab);
        return tab;
      }
    }
    return null;
  }

  getTabByWebContents(webContents) {
    return this.getTabForWebContents(webContents);
  }

  isActiveWebContents(webContents) {
    return this.tabs.get(this._activeTabId)?.view?.webContents === webContents;
  }

  getTab(id) {
    return this.tabs.get(id) || null;
  }

  getActive() {
    return this.getTab(this._activeTabId);
  }

  isTabAudible(tab) {
    if (!tab) return false;
    let audible = tab.audibleProbe === null ? Boolean(tab.audible) : Boolean(tab.audibleProbe);
    const webContents = tab.view?.webContents;
    if (!webContents) return audible;
    const now = Date.now();
    if (tab.audibleProbeAt === null || !Number.isFinite(tab.audibleProbeAt) || now - tab.audibleProbeAt >= 1000) {
      tab.audibleProbeAt = now;
      const liveAudible = safeCall(webContents, 'isCurrentlyAudible');
      if (typeof liveAudible === 'boolean') {
        tab.audibleProbe = liveAudible;
        audible = liveAudible;
      }
    }
    return audible;
  }

  tabSummary(tab) {
    const audible = this.isTabAudible(tab);
    return {
      id: tab.id,
      ownerWindowId: this.ownerId,
      title: tab.title || 'New tab',
      url: visibleTabUrl(tab),
      localPage: tab.localPage || null,
      localSection: tab.localSection || null,
      localUrl: tab.localPage ? tab.localUrl || localPageUrl(tab.localPage, tab.localSection) : '',
      favicon: tab.favicon || '',
      loading: Boolean(tab.loading),
      loadProgress: Number.isFinite(tab.loadProgress) ? tab.loadProgress : (tab.loading ? 0.08 : 0),
      sleeping: tab.viewState === 'sleeping',
      crashed: Boolean(tab.crashed),
      unresponsive: Boolean(tab.unresponsive),
      canGoBack: this.canGoBackForTab(tab),
      canGoForward: this.canGoForwardForTab(tab),
      // Belt and braces: media events can be missed across view re-attaches,
      // so fall back to the live player state — a sounding tab must always
      // show its speaker/mute button.
      audible,
      muted: Boolean(tab.muted),
      pinned: Boolean(tab.pinned),
      groupId: tab.groupId || null,
      selected: Boolean(tab.selected),
      viewState: tab.viewState || (tab.viewAttached ? 'live' : 'parked'),
      lastActiveAt: tab.lastActiveAt,
      zoomFactor: Number.isFinite(tab.zoomFactor) ? tab.zoomFactor : 1,
      findText: tab.findText || '',
      findMatches: Number.isInteger(tab.findMatches) ? tab.findMatches : 0,
      findActiveMatch: Number.isInteger(tab.findActiveMatch) ? tab.findActiveMatch : 0,
      failed: Boolean(tab.failed),
      loadError: tab.loadError ? { ...tab.loadError } : null,
      privateMode: this.privateMode,
      thumbnail: typeof tab.thumbnail === 'string' && tab.thumbnailUrl === tab.url ? tab.thumbnail : null,
    };
  }

  // Thumbnails are captured while the tab is still visible (on deactivate and
  // when the active tab finishes loading) so hover previews never depend on
  // capturing a parked view, which yields blank or degenerate frames.
  // Memory-only: snapshots pick explicit fields, so this never hits the disk.
  async captureTabThumbnail(tab) {
    if (!tab || tab.destroyed || tab.thumbnailPending || this.thumbnailCaptureBusy) return false;
    // Rapid tab flips would queue a GPU readback per switch: refresh at most
    // every 15s per URL (navigations clear the thumbnail first). Dropped
    // captures simply retry on the next trigger instead of piling up.
    if (tab.thumbnail && tab.thumbnailUrl === tab.url && Number.isFinite(tab.thumbnailAt) && Date.now() - tab.thumbnailAt < 15000) return false;
    const webContents = tab.view?.webContents;
    if (!tab.viewAttached || tab.viewState !== 'live') return false;
    if (!webContents || typeof webContents.capturePage !== 'function') return false;
    const captureUrl = tab.url;
    tab.thumbnailPending = true;
    this.thumbnailCaptureBusy = true;
    try {
      const image = await webContents.capturePage();
      const size = image?.getSize?.() || { width: 0, height: 0 };
      if (!image || image.isEmpty?.() || size.width < 200 || size.height < 100) return false;
      const resized = typeof image.resize === 'function' ? image.resize({ width: 320 }) : image;
      const jpeg = typeof resized?.toJPEG === 'function' ? resized.toJPEG(70) : null;
      if (!jpeg || !jpeg.length || jpeg.length > 150000) return false;
      if (tab.destroyed || this.tabs.get(tab.id) !== tab || tab.view?.webContents !== webContents || tab.url !== captureUrl) return false;
      tab.thumbnail = `data:image/jpeg;base64,${jpeg.toString('base64')}`;
      tab.thumbnailUrl = tab.url;
      tab.thumbnailAt = Date.now();
      return true;
    } catch {
      return false;
    } finally {
      tab.thumbnailPending = false;
      this.thumbnailCaptureBusy = false;
    }
  }

  getState() {
    const current = this.getActive();
    // Preview images are fetched through tabs:thumbnail, never broadcast per tab event.
    let currentSummary = null;
    const tabs = [];
    for (const tab of this.tabs.values()) {
      const summary = this.tabSummary(tab);
      summary.thumbnail = null;
      tabs.push(summary);
      if (tab === current) currentSummary = summary;
    }
    // recentlyClosed snapshots carry full navigationHistory entries for
    // restore, but the renderer only needs id/title/url (restore round-trips
    // by id). Strip the histories from the IPC payload; the in-memory
    // this.recentlyClosed keeps them for restoreRecentlyClosed().
    const recentlyClosed = this.recentlyClosed.length
      ? this.recentlyClosed.map(({ navigationHistory, ...rest }) => ({ ...rest }))
      : [];
    const groups = this.groups.size
      ? [...this.groups.values()].sort((left, right) => left.order - right.order).map((group) => ({ ...group }))
      : [];
    return {
      tabs,
      groups,
      recentlyClosed,
      activeTabId: this._activeTabId,
      tabLayout: this.tabLayout,
      layoutRevision: this.layoutRevision,
      visiblePage: this.visiblePage,
      current: currentSummary,
      ownerId: this.ownerId,
      privateMode: this.privateMode,
    };
  }

  emitState() {
    this.onState(this.getState());
  }

  notify() {
    this.enforceInvariants();
    this.flushNotifications();
  }

  queueNotification({ tabId = null, patch = null, priority = 'metadata' } = {}) {
    if (tabId) {
      this.pendingTabPatches.set(tabId, true);
    }
    this.notificationMetrics.deferredEvents += 1;
    this.notificationMetrics.priorityEvents.push({ tabId, priority });
    if (this.notificationMetrics.priorityEvents.length > 32) this.notificationMetrics.priorityEvents.shift();
    const isDebounced = priority === 'metadata' || priority === 'progress';
    if (this.notificationHandle !== null) {
      if (isDebounced || !this.notificationIsDebounced) return;
      this.notificationCancel?.();
      this.notificationHandle = null;
      this.notificationCancel = null;
    }
    this.notificationIsDebounced = isDebounced;
    const flush = () => {
      this.notificationHandle = null;
      this.notificationCancel = null;
      this.notificationIsDebounced = false;
      this.flushNotifications();
    };
    if (!isDebounced && typeof setImmediate === 'function') {
      const handle = setImmediate(() => {
        if (this.notificationHandle === handle) flush();
      });
      this.notificationHandle = handle;
      this.notificationCancel = () => clearImmediate(handle);
      handle.unref?.();
    } else {
      const delay = isDebounced ? 32 : 0;
      const handle = setTimeout(() => {
        if (this.notificationHandle === handle) flush();
      }, delay);
      this.notificationHandle = handle;
      this.notificationCancel = () => clearTimeout(handle);
      handle.unref?.();
    }
  }

  flushNotifications() {
    this.notificationCancel?.();
    this.notificationHandle = null;
    this.notificationCancel = null;
    this.notificationIsDebounced = false;
    this.notificationMetrics.notificationBatches += 1;
    this.notificationMetrics.lastBatchSize = this.pendingTabPatches.size;
    this.pendingTabPatches.clear();
    this.onTabsChanged(this);
    this.emitState();
  }

  deferNotify({ tabId = null, patch = null, priority = 'metadata' } = {}) {
    this.enforceInvariants(tabId);
    this.queueNotification({ tabId, patch, priority });
  }

  getNotificationMetrics() {
    return {
      ...this.notificationMetrics,
      priorityEvents: this.notificationMetrics.priorityEvents.slice(),
      pendingTabIds: [...this.pendingTabPatches.keys()],
    };
  }

  enforceTabInvariant(id, tab) {
    tab.id = id;
    tab.ownerId = this.ownerId;
    tab.ownerWindowId = this.ownerId;
    tab.privateMode = this.privateMode;
    const route = localRouteForTab(tab);
    if (route) {
      tab.localPage = route.page;
      tab.localSection = route.section || null;
      tab.localUrl = route.url;
      tab.url = route.page === 'home' ? '' : route.url;
    } else if (!tab.url) {
      tab.localPage = 'home';
      tab.localSection = null;
      tab.localUrl = localPageUrl('home');
    } else {
      tab.localPage = null;
      tab.localSection = null;
      tab.localUrl = '';
    }
    tab.groupId = tab.pinned ? null : (tab.groupId && this.groups.has(tab.groupId) ? tab.groupId : null);
    tab.selected = Boolean(tab.selected);
    if (!ZOOM_FACTOR_SET.has(tab.zoomFactor)) tab.zoomFactor = nearestZoomFactor(tab.zoomFactor);
  }

  enforceInvariants(tabId = null) {
    if (tabId !== null && tabId !== undefined) {
      const tab = this.tabs.get(tabId);
      if (!tab) return;
      this.enforceTabInvariant(tabId, tab);
      if (this._activeTabId === tabId) {
        tab.selected = true;
        this.visiblePage = pageForTab(tab);
      }
      return;
    }
    for (const [id, tab] of this.tabs.entries()) this.enforceTabInvariant(id, tab);
    let sawNormal = false;
    let needsReorder = false;
    for (const tab of this.tabs.values()) {
      if (tab.pinned) {
        if (sawNormal) {
          needsReorder = true;
          break;
        }
      } else sawNormal = true;
    }
    if (needsReorder) {
      const pinned = [];
      const normal = [];
      for (const entry of this.tabs.entries()) (entry[1].pinned ? pinned : normal).push(entry);
      this.tabs = new Map([...pinned, ...normal]);
    }
    if (this._activeTabId && !this.tabs.has(this._activeTabId)) this._activeTabId = this.tabs.keys().next().value || null;
    if (this._activeTabId) this.tabs.get(this._activeTabId).selected = true;
    if (this._activeTabId) this.visiblePage = pageForTab(this.getActive());
    for (const group of this.groups.values()) if (group.ownerWindowId !== this.ownerId) group.ownerWindowId = this.ownerId;
  }

  setViewport(bounds) {
    this.viewport = { ...this.viewport, ...bounds };
    const tab = this.getActive();
    this.updateViewBounds();
    if (tab && this.visiblePage === 'browser' && !this.overlayVisible && !this.viewsSuppressed) {
      if (!tab.view || !tab.viewAttached || tab.viewState !== 'live') {
        this.bringViewToFront(tab);
      }
      safeCall(tab.view, 'setVisible', true);
    }
    return this.viewport;
  }

  setBackgroundThrottling(tab, throttled) {
    if (!tab?.view?.webContents) return false;
    const value = Boolean(throttled);
    if (tab.backgroundThrottling === value) return false;
    safeCall(tab.view.webContents, 'setBackgroundThrottling', value);
    tab.backgroundThrottling = value;
    return true;
  }

  sleepTab(idOrTab, activeSourceTabIds = null) {
    const tab = typeof idOrTab === 'string' ? this.tabs.get(idOrTab) : idOrTab;
    const nowMs = Date.parse(isoNow(this.now));
    const lastActiveMs = Date.parse(tab?.lastActiveAt || '');
    if (!tab || this.tabs.get(tab.id) !== tab || tab.destroyed || tab.localPage || tab.id === this._activeTabId
      || tab.viewState === 'sleeping' || tab.sleepInFlight || tab.wakeInFlight
      || !isHttpUrl(tab.url) || tab.loading || tab.mediaPlaying || this.isTabAudible(tab)
      || this.isTabBusy(tab, activeSourceTabIds)
      || !Number.isFinite(nowMs) || !Number.isFinite(lastActiveMs) || nowMs - lastActiveMs < 180000) return false;
    const view = tab.view;
    const webContents = view?.webContents;
    if (!webContents || typeof webContents.close !== 'function' || safeCall(webContents, 'isDestroyed') === true) return false;
    const history = navigationApi(webContents);
    const entries = safeCall(history, 'getAllEntries');
    const activeIndex = safeCall(history, 'getActiveIndex');
    if (!Array.isArray(entries) || !entries.length || !Number.isInteger(activeIndex)
      || activeIndex < 0 || activeIndex >= entries.length) return false;
    const snapshot = {
      entries: entries.map((entry) => (entry && typeof entry === 'object' ? { ...entry } : entry)),
      index: activeIndex,
    };
    return this._sleepTab(tab, view, webContents, snapshot);
  }

  async _sleepTab(tab, view, webContents, snapshot) {
    const wasAttached = Boolean(tab.viewAttached);
    tab.sleepInFlight = true;
    this.detachTabEvents(tab);
    safeCall(view, 'setVisible', false);
    if (wasAttached) {
      safeCall(this.container, 'removeChildView', view);
      tab.viewAttached = false;
    }
    const result = await new Promise((resolve) => {
      let settled = false;
      let sleepTimer = null;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        if (sleepTimer) clearTimeout(sleepTimer);
        webContents.removeListener?.('will-prevent-unload', onPreventUnload);
        webContents.removeListener?.('destroyed', onDestroyed);
        resolve(value);
      };
      const onPreventUnload = () => finish({ destroyed: false, vetoed: true });
      const onDestroyed = () => finish({ destroyed: true, vetoed: false });
      sleepTimer = setTimeout(() => finish({ destroyed: false, vetoed: false }), 5000);
      sleepTimer.unref?.();
      webContents.once?.('will-prevent-unload', onPreventUnload);
      webContents.once?.('destroyed', onDestroyed);
      try {
        webContents.close({ waitForBeforeUnload: true });
        if (safeCall(webContents, 'isDestroyed') === true) onDestroyed();
      } catch {
        finish({ destroyed: false, vetoed: false });
      }
    });
    tab.sleepInFlight = false;
    if (!result.destroyed) {
      this.attachTabEvents(tab);
      if (wasAttached) {
        safeCall(this.container, 'addChildView', view, 0);
        tab.viewAttached = true;
      }
      tab.viewState = 'parked';
      tab.sleepBlocked = Boolean(result.vetoed);
      safeCall(view, 'setVisible', false);
      this.setBackgroundThrottling(tab, true);
      if (this._activeTabId === tab.id && this.tabs.get(tab.id) === tab && !tab.destroyed) this.showActiveBrowser();
      else this.notify();
      return false;
    }
    tab.sleepSnapshot = snapshot;
    tab.sleepBlocked = false;
    try { view?.__geminiCleanup?.(); } catch { /* View-specific listeners are best effort during sleep teardown. */ }
    safeCall(webContents, 'setWindowOpenHandler', () => ({ action: 'deny' }));
    if (webContents && typeof webContents === 'object') this.webContentsTabCache.delete(webContents);
    if (webContents && safeCall(webContents, 'isDestroyed') !== true && typeof webContents.destroy === 'function') {
      try { webContents.destroy(); } catch {}
    }
    tab.view = null;
    tab.viewAttached = false;
    tab.viewState = 'sleeping';
    tab.lastViewBounds = null;
    tab.backgroundThrottling = false;
    // Activation can race the async close above. Recreate and re-show an
    // active tab here, otherwise the close completion leaves it blank.
    if (this._activeTabId === tab.id && this.tabs.get(tab.id) === tab && !tab.destroyed) {
      let woke = false;
      try { woke = await this.wakeTab(tab); } catch {}
      if (woke && this._activeTabId === tab.id && this.tabs.get(tab.id) === tab) this.activateTab(tab.id);
      else this.notify();
    } else this.notify();
    return true;
  }

  async wakeTab(idOrTab) {
    const tab = typeof idOrTab === 'string' ? this.tabs.get(idOrTab) : idOrTab;
    if (!tab || this.tabs.get(tab.id) !== tab || tab.destroyed || tab.wakeInFlight || tab.sleepInFlight) return false;
    if (tab.viewState !== 'sleeping' || !tab.sleepSnapshot) return Boolean(tab.view);
    tab.wakeInFlight = true;
    const snapshot = tab.sleepSnapshot;
    const view = this.ensureTabView(tab);
    if (!view) {
      tab.wakeInFlight = false;
      return false;
    }
    const webContents = view.webContents;
    tab.viewState = 'parked';
    tab.loading = Boolean(tab.url);
    tab.crashed = false;
    tab.unresponsive = false;
    tab.failed = false;
    tab.errorPage = false;
    let restored = false;
    if (isValidHistorySnapshot(snapshot)) {
      try {
        const history = navigationApi(webContents);
        if (typeof history?.restore === 'function') {
          await history.restore({ entries: snapshot.entries, index: snapshot.index });
          const restoredUrl = safeCall(webContents, 'getURL');
          if (restoredUrl !== '') restored = true;
        }
      } catch {}
    }
    if (!restored && tab.url) {
      try { await Promise.resolve(webContents.loadURL?.(tab.url)); } catch {}
    }
    tab.sleepSnapshot = null;
    tab.wakeInFlight = false;
    this.notify();
    return true;
  }

    teardownDeadTabView(tab) {
    if (!tab || !tab.view) return false;
    const view = tab.view;
    const webContents = view?.webContents;
    this.clearWatchdogForTab(tab);
    this.detachTabEvents(tab);
    try { view?.__geminiCleanup?.(); } catch {}
    safeCall(webContents, 'setWindowOpenHandler', () => ({ action: 'deny' }));
    if (webContents && typeof webContents === 'object') this.webContentsTabCache.delete(webContents);
    if (tab.viewAttached) safeCall(this.container, 'removeChildView', view);
    tab.viewAttached = false;
    safeCall(view, 'setVisible', false);
    if (webContents && safeCall(webContents, 'isDestroyed') !== true) {
      try { safeCall(webContents, 'stop'); } catch {}
      if (typeof webContents.close === 'function') {
        try { webContents.close({ waitForBeforeUnload: false }); } catch {}
      }
      if (safeCall(webContents, 'isDestroyed') !== true && typeof webContents.destroy === 'function') {
        try { webContents.destroy(); } catch {}
      }
    }
    tab.view = null;
    return true;
  }

  renderCrashPage(tab, { reason = 'crashed', exitCode } = {}) {
    if (!tab || tab.destroyed || tab.localPage) return false;
    const targetUrl = tab.url || tab.savedState?.url || '';
    this.teardownDeadTabView(tab);
    tab.crashed = true;
    tab.errorPage = true;
    tab.failed = false;
    tab.loading = false;
    tab.unresponsive = false;
    tab.unresponsiveSince = null;
    tab.title = 'Page crashed';
    tab.loadError = {
      code: 'RENDERER_GONE',
      description: `The page renderer stopped unexpectedly (${reason}).`,
      reason,
      exitCode,
    };
    const view = this.ensureTabView(tab);
    if (!view) return false;
    try {
      const crashHtml = buildCrashPageHtml({ url: targetUrl, reason, exitCode });
      Promise.resolve(safeCall(view.webContents, 'loadURL', `data:text/html;charset=utf-8,${encodeURIComponent(crashHtml)}`)).catch(() => {});
    } catch {}
    if (this._activeTabId === tab.id && this.tabs.get(tab.id) === tab && !tab.destroyed) {
      this.showActiveBrowser({ focus: false });
    }
    this.deferNotify({
      tabId: tab.id,
      patch: { loading: false, crashed: true, unresponsive: false, failed: false, loadError: tab.loadError, title: tab.title },
      priority: 'critical',
    });
    return true;
  }

  async recoverCrashedTab(tab) {
    if (!tab || tab.destroyed || tab.localPage || tab.recoverInFlight) return false;
    tab.recoverInFlight = true;
    try {
      const savedState = tab.savedState || {
        url: tab.url,
        title: tab.title === 'Page crashed' ? (tab.url || 'New tab') : tab.title,
        favicon: tab.favicon,
        navigationHistory: null,
        zoomFactor: tab.zoomFactor || 1,
      };
      this.teardownDeadTabView(tab);
      tab.crashed = false;
      tab.unresponsive = false;
      tab.unresponsiveSince = null;
      tab.failed = false;
      tab.errorPage = false;
      tab.loadError = null;
      tab.loading = Boolean(savedState.url || tab.url);
      tab.url = savedState.url || tab.url;
      tab.title = (savedState.title && savedState.title !== 'Page crashed') ? savedState.title : (tab.url || 'New tab');
      tab.favicon = savedState.favicon || tab.favicon;

      const view = this.ensureTabView(tab);
      if (!view) return false;
      const webContents = view.webContents;

      let restoredHistory = false;
      if (isValidHistorySnapshot(savedState.navigationHistory) && typeof webContents?.navigationHistory?.restore === 'function') {
        try {
          const result = await webContents.navigationHistory.restore(savedState.navigationHistory);
          const restoredUrl = safeCall(webContents, 'getURL');
          if (result !== false && restoredUrl !== '') restoredHistory = true;
        } catch (err) {
          console.warn(`[tab-controller] Failed to restore navigation history for tab ${tab.id}:`, err);
        }
      }

      if (!restoredHistory && tab.url) {
        try {
          await Promise.resolve(webContents?.loadURL?.(tab.url));
        } catch (err) {
          console.warn(`[tab-controller] Failed to reload crashed tab ${tab.id}:`, err);
        }
      }

      if (savedState.zoomFactor && savedState.zoomFactor !== 1) {
        try { webContents?.setZoomFactor?.(savedState.zoomFactor); } catch {}
      }

      if (this._activeTabId === tab.id && this.tabs.get(tab.id) === tab && !tab.destroyed) {
        this.showActiveBrowser({ focus: true });
      }
      this.notify();
      return true;
    } finally {
      tab.recoverInFlight = false;
    }
  }

  autoSaveTabState(tab, { includeHistory = true } = {}) {
    if (!tab || tab.destroyed || tab.localPage || tab.crashed || tab.errorPage || tab.failed) return null;
    const prev = tab.savedState;
    const history = includeHistory ? this.navigationHistorySnapshot(tab) : (prev?.navigationHistory || null);
    const snapshot = {
      id: tab.id,
      url: tab.url,
      title: tab.title || tab.url || 'New tab',
      favicon: tab.favicon || '',
      pinned: Boolean(tab.pinned),
      groupId: tab.groupId || null,
      zoomFactor: tab.zoomFactor || 1,
      navigationHistory: history || prev?.navigationHistory || null,
      savedAt: Date.now(),
    };
    const unchanged = Boolean(
      prev
      && prev.url === snapshot.url
      && prev.title === snapshot.title
      && prev.favicon === snapshot.favicon
      && prev.pinned === snapshot.pinned
      && prev.groupId === snapshot.groupId
      && prev.zoomFactor === snapshot.zoomFactor
      && prev.navigationHistory?.index === snapshot.navigationHistory?.index
      && prev.navigationHistory?.entries?.length === snapshot.navigationHistory?.entries?.length
    );
    tab.savedState = snapshot;
    if (!unchanged && typeof this.onTabStateSaved === 'function') {
      try { this.onTabStateSaved(tab, snapshot); } catch {}
    }
    return snapshot;
  }

  clearWatchdogForTab(tab) {
    if (!tab) return;
    if (tab.watchdogTimer) {
      clearTimeout(tab.watchdogTimer);
      tab.watchdogTimer = null;
    }
  }

  scheduleWatchdogCheck(tab, timeoutMs = WATCHDOG_HANG_TIMEOUT_MS) {
    if (!tab || tab.destroyed || tab.localPage) return;
    this.clearWatchdogForTab(tab);
    tab.watchdogTimer = setTimeout(() => {
      tab.watchdogTimer = null;
      this.handleFrozenTab(tab);
    }, timeoutMs);
  }

  handleFrozenTab(tab) {
    if (!tab || tab.destroyed || tab.localPage || tab.crashed) return false;
    if (!tab.unresponsive) return false;
    const elapsed = tab.unresponsiveSince ? Math.round((Date.now() - tab.unresponsiveSince) / 1000) : 10;
    console.warn(`[watchdog] Tab ${tab.id} (${tab.url}) is frozen/unresponsive for ${elapsed}s. Terminating hung renderer to relieve CPU pressure.`);

    if (!tab.savedState) {
      this.autoSaveTabState(tab);
    }

    this.teardownDeadTabView(tab);
    tab.unresponsive = false;
    tab.unresponsiveSince = null;
    tab.crashed = true;
    tab.failed = false;
    tab.errorPage = false;
    tab.loadError = {
      code: 'TAB_FROZEN',
      description: 'The page froze and was terminated by the watchdog to restore CPU performance.',
      frozen: true,
      reason: 'frozen-watchdog',
    };
    tab.title = tab.title ? `${tab.title} (Frozen)` : 'Page frozen';

    if (this._activeTabId === tab.id && !tab.destroyed) {
      this.recoverCrashedTab(tab);
    } else {
      this.deferNotify({
        tabId: tab.id,
        patch: {
          loading: false,
          crashed: true,
          unresponsive: false,
          failed: false,
          loadError: tab.loadError,
          title: tab.title,
        },
        priority: 'critical',
      });
    }
    return true;
  }

  checkWatchdog(hangThresholdMs = WATCHDOG_HANG_TIMEOUT_MS) {
    const now = Date.now();
    for (const tab of this.tabs.values()) {
      if (tab.destroyed || tab.localPage) continue;
      if (tab.unresponsive && tab.unresponsiveSince && (now - tab.unresponsiveSince) >= hangThresholdMs) {
        this.handleFrozenTab(tab);
        continue;
      }
      if (!tab.crashed && tab.view?.webContents && safeCall(tab.view.webContents, 'isCrashed')) {
        console.warn(`[watchdog] Detected silently crashed webContents for tab ${tab.id}`);
        tab.crashed = true;
        tab.loadError = {
          code: 'RENDERER_GONE',
          description: 'The page renderer crashed.',
          reason: 'crashed',
        };
        if (this._activeTabId === tab.id) {
          this.recoverCrashedTab(tab);
        } else {
          this.teardownDeadTabView(tab);
        }
      }
    }
  }

  attachTabView(tab, { forceInvalidate = false } = {}) {
    if (!tab || tab.destroyed || this.viewsSuppressed) return false;
    this.ensureTabView(tab);
    if (!tab.view) return false;
    const alreadyLive = tab.viewAttached && tab.viewState === 'live';
    if (!tab.viewAttached) {
      // Keep the remote page below the dedicated popup overlay.
      // The shell toolbar remains outside the remote viewport.
      safeCall(this.container, 'addChildView', tab.view, 0);
      tab.viewAttached = true;
    }
    tab.viewState = 'live';
    this.setBackgroundThrottling(tab, false);
    if (!alreadyLive || forceInvalidate) {
      // A hidden WebContentsView can keep a stale compositor surface after it
      // becomes visible again. Reapply its bounds on the next layout pass and
      // request a repaint so switching tabs does not require a window resize.
      tab.lastViewBounds = null;
      safeCall(tab.view.webContents, 'invalidate');
    }
    return true;
  }

  parkTabView(tab) {
    if (!tab || tab.destroyed || !tab.view) return false;
    if (tab.viewState === 'parked') {
      if (!tab.muted && !tab.mediaPlaying && !this.isTabAudible(tab)) this.setBackgroundThrottling(tab, true);
      return true;
    }
    // Hide only: detaching tears down the compositor surface, which leaves
    // playing video black when the tab is shown again.
    safeCall(tab.view, 'setVisible', false);
    tab.viewState = 'parked';
    // Never throttle a tab that is (or may be) playing: a suspended media
    // pipeline drops video frames and the picture stays black on return.
    if (!tab.muted && !tab.mediaPlaying && !this.isTabAudible(tab)) this.setBackgroundThrottling(tab, true);
    return true;
  }

  detachTabView(tab) {
    if (!tab || !tab.viewAttached) return false;
    safeCall(this.container, 'removeChildView', tab.view);
    tab.viewAttached = false;
    return true;
  }

  updateViewBounds() {
    const tab = this.getActive();
    if (!tab || this.visiblePage !== 'browser' || this.viewsSuppressed) return;
    const x = Math.max(0, Math.round(this.viewport.x));
    const y = Math.max(0, Math.round(this.viewport.y));
    const width = Math.max(1, Math.round(this.viewport.width));
    const height = Math.max(1, Math.round(this.viewport.height));
    const previous = tab.lastViewBounds;
    if (previous && previous.x === x && previous.y === y
      && previous.width === width && previous.height === height) return;
    if (!tab.view || typeof tab.view.setBounds !== 'function') return;
    const bounds = { x, y, width, height };
    try {
      tab.view.setBounds(bounds);
      tab.lastViewBounds = bounds;
    } catch {}
  }

  hideAllViews() {
    for (const tab of this.tabs.values()) if (tab.viewAttached && tab.viewState !== 'parked') this.parkTabView(tab);
  }

  setViewsSuppressed(suppressed) {
    this.viewsSuppressed = Boolean(suppressed);
    if (this.viewsSuppressed) this.hideAllViews();
    return this.viewsSuppressed;
  }

  canGoBackForTab(tab) {
    if (!tab || tab.homeHistoryActive) return false;
    return this.canUseBrowserBack(tab) || Boolean(tab.homeHistoryEntry && tab.homeHistoryReady);
  }

  canUseBrowserBack(tab) {
    if (!tab || tab.homeHistoryActive) return false;
    const activeIndex = navigationActiveIndex(tab.view?.webContents);
    if (tab.homeHistoryEntry && Number.isInteger(tab.homeHistoryBaseIndex) && Number.isInteger(activeIndex)) {
      return activeIndex > tab.homeHistoryBaseIndex;
    }
    return navigationCan(tab.view?.webContents, 'canGoBack');
  }

  canGoForwardForTab(tab) {
    if (!tab) return false;
    if (tab.homeHistoryActive && tab.homeHistoryForward) return true;
    return navigationCan(tab.view?.webContents, 'canGoForward');
  }

  showLocalPage(page = 'home', section = '', urlOverride = '') {
    if (page === 'home' && this.newTabUrl()) return this.navigateActive(this.newTabUrl());
    if (!Object.hasOwn(LOCAL_PAGE_URLS, page)) return false;
    const routeUrl = urlOverride || localPageUrl(page, section);
    const route = localPageRouteForUrl(routeUrl);
    if (!route) return false;
    let tab = this.getActive();
    if (!tab) {
      this.createTab('', true);
      tab = this.getActive();
    }
    if (!tab) return false;
    const returnTarget = tab.localPageReturn || (!tab.localPage && tab.url
      ? {
        url: tab.url,
        title: tab.title || safeCall(tab.view?.webContents, 'getTitle') || tab.url,
        favicon: tab.favicon || '',
      }
      : null);
    tab.localPageReturn = returnTarget;
    tab.localPage = route.page;
    tab.localSection = route.section || null;
    tab.localUrl = route.url;
    tab.url = route.page === 'home' ? '' : route.url;
    tab.title = LOCAL_PAGE_TITLES[route.page] || route.page;
    tab.favicon = '';
    tab.loading = false;
    tab.failed = false;
    tab.crashed = false;
    tab.unresponsive = false;
    tab.loadError = null;
    tab.errorPage = false;
    if (route.page === 'home') {
      tab.homeHistoryEntry = true;
      tab.homeHistoryReady = Boolean(returnTarget?.url);
      tab.homeHistoryActive = true;
      tab.homeHistoryForward = Boolean(returnTarget?.url);
      tab.homeHistoryTarget = returnTarget;
      tab.homeHistoryBaseIndex = navigationActiveIndex(tab.view?.webContents);
    } else {
      tab.homeHistoryActive = false;
      tab.homeHistoryForward = false;
    }
    this.visiblePage = route.page;
    this.hideAllViews();
    this.onFocusShell();
    this.emitState();
    return true;
  }

  showHomeInActiveTab() {
    return this.showLocalPage('home');
  }

  bringViewToFront(tab = this.getActive()) {
    if (!tab || this.overlayVisible || this.viewsSuppressed) return false;
    for (const candidate of this.tabs.values()) {
      if (candidate !== tab && candidate.viewAttached) this.parkTabView(candidate);
    }
    return this.attachTabView(tab);
  }

  showActiveBrowser({ focus = true } = {}) {
    const tab = this.getActive();
    if (tab?.localPage) {
      const target = tab.localPageReturn || (tab.localPage === 'home' && tab.homeHistoryForward ? tab.homeHistoryTarget : null);
      if (!target?.url) return false;
      tab.localPage = null;
      tab.localSection = null;
      tab.localUrl = '';
      tab.localPageReturn = null;
      tab.url = target.url;
      tab.title = target.title || tab.url;
      tab.favicon = target.favicon || '';
      tab.homeHistoryActive = false;
      tab.homeHistoryForward = false;
      tab.homeHistoryTarget = null;
    }
    if (tab) this.ensureTabView(tab);
    const wasActiveBrowser = Boolean(tab && this.visiblePage === 'browser' && !this.overlayVisible && tab.viewAttached);
    this.visiblePage = 'browser';
    if (!wasActiveBrowser) this.hideAllViews();
    if (tab && !this.overlayVisible && !this.viewsSuppressed) {
      this.bringViewToFront(tab);
      this.updateViewBounds();
      safeCall(tab.view, 'setVisible', true);
      if (focus) this.onFocusRemote(tab);
    }
    this.emitState();
    return true;
  }

  setOverlayVisible(visible) {
    this.overlayVisible = Boolean(visible);
    if (this.viewsSuppressed) {
      this.emitState();
      return true;
    }
    if (this.overlayVisible) {
      // Keep the active remote page mounted underneath the overlay. Removing
      // it exposes the shell's blank background and makes context menus and
      // site controls look detached from the page they belong to.
      const tab = this.visiblePage === 'browser' ? this.getActive() : null;
      if (tab) {
        this.attachTabView(tab);
        this.updateViewBounds();
        safeCall(tab.view, 'setVisible', true);
      }
    } else if (this.visiblePage === 'browser') {
      const tab = this.getActive();
      if (tab) {
        this.bringViewToFront(tab);
        this.updateViewBounds();
        safeCall(tab.view, 'setVisible', true);
        this.onFocusRemote(tab);
      }
    }
    this.emitState();
    return true;
  }

  createTab(rawUrl = '', activate = true, options = {}) {
    if ((!rawUrl || rawUrl === 'gemini://home') && (!options.localPage || options.localPage === 'home')) {
      const override = this.newTabUrl();
      if (override) { rawUrl = override; options = { ...options, localPage: null }; }
    }
    const normalizedUrl = rawUrl ? this.normalizeUrl(rawUrl) : '';
    const optionRoute = options.localPage && localPageUrl(options.localPage, options.localSection)
      ? localPageRouteForUrl(localPageUrl(options.localPage, options.localSection))
      : null;
    const route = optionRoute || localPageRouteForUrl(normalizedUrl) || (!rawUrl ? localPageRouteForUrl('gemini://home') : null);
    const localPage = route?.page || null;
    const localSection = route?.section || null;
    const url = localPage ? (localPage === 'home' ? '' : route.url) : normalizedUrl;
    const id = options.id || this.idFactory();
    const deferView = Boolean(options.lazy === true && !activate && !localPage && url);
    const view = (localPage && this.deferLocalViews) || deferView
      ? null
      : this.createView({ ownerId: this.ownerId, privateMode: this.privateMode, sessionPartition: this.sessionPartition });
    safeCall(view, 'setVisible', false);
    safeCall(view?.webContents, 'setBackgroundThrottling', true);
    const tab = {
      id,
      ownerId: this.ownerId,
      ownerWindowId: this.ownerId,
      sessionPartition: this.sessionPartition,
      view,
      title: options.title || LOCAL_PAGE_TITLES[localPage] || 'New tab',
      url,
      localPage,
      localSection,
      localUrl: localPage ? route.url : '',
      localPageReturn: null,
      favicon: options.favicon || faviconUrlForPage(url),
      loading: Boolean(url && !localPage && !deferView),
      crashed: false,
      unresponsive: false,
      audible: false,
      audibleProbe: null,
      audibleProbeAt: null,
      mediaPlaying: false,
      muted: false,
      pinned: options.pinned === true,
      groupId: options.groupId || null,
      selected: false,
      lastActiveAt: isoNow(this.now),
      zoomFactor: nearestZoomFactor(options.zoomFactor),
      failed: false,
      loadError: null,
      errorPage: false,
      findText: '',
      findMatches: 0,
      findActiveMatch: 0,
      findWaiters: new Set(),
      privateMode: this.privateMode,
      homeHistoryEntry: localPage === 'home' || !url,
      homeHistoryReady: false,
      homeHistoryActive: localPage === 'home',
      homeHistoryForward: false,
      homeHistoryTarget: null,
      homeHistoryBaseIndex: null,
      destroyed: false,
      viewAttached: false,
      viewState: deferView ? 'deferred' : 'parked',
      backgroundThrottling: Boolean(view),
      savedState: null,
      unresponsiveSince: null,
      watchdogTimer: null,
    };
    this.tabs.set(id, tab);
    // Ordered insertion for link drops: place the new tab at the requested
    // position among unpinned tabs (pinned tabs always stay first).
    const requestedIndex = Number.isSafeInteger(options.index) ? options.index : null;
    if (requestedIndex != null && !tab.pinned) {
      const pinned = [];
      const normal = [];
      let normalCount = 0;
      let inserted = false;
      const insertionIndex = Math.max(0, requestedIndex);
      const entry = [id, tab];
      for (const current of this.tabs.entries()) {
        if (current[0] === id) continue;
        if (current[1].pinned) pinned.push(current);
        else {
          if (!inserted && normalCount === insertionIndex) {
            normal.push(entry);
            inserted = true;
          }
          normal.push(current);
          normalCount += 1;
        }
      }
      if (!inserted) normal.push(entry);
      this.tabs = new Map([...pinned, ...normal]);
    }
    if (view) {
      this.attachTabEvents(tab);
      this.applyZoom(tab);
      if (url && !localPage) {
        prepareNavigationUserAgent(view.webContents, url);
        const loadOptions = typeof options.httpReferrer === 'string' && options.httpReferrer
          ? { httpReferrer: options.httpReferrer }
          : undefined;
        Promise.resolve(loadOptions
          ? safeCall(view.webContents, 'loadURL', url, loadOptions)
          : safeCall(view.webContents, 'loadURL', url)).catch(() => {});
      }
    }
    if (activate || (!this._activeTabId && !deferView)) {
      const previous = this.getActive();
      if (previous && previous !== tab && !previous.destroyed) previous.lastActiveAt = isoNow(this.now);
      this._activeTabId = id;
      for (const item of this.tabs.values()) item.selected = item.id === id;
      this._selectionAnchorId = id;
      tab.lastActiveAt = isoNow(this.now);
      if (localPage) {
        this.visiblePage = localPage;
        this.hideAllViews();
        this.onFocusShell();
      } else if (url) {
        this.visiblePage = 'browser';
        this.showActiveBrowser();
      } else {
        this.visiblePage = 'home';
        this.hideAllViews();
        this.onFocusShell();
      }
    }
    this.notify();
    return id;
  }

  ensureTabView(tab) {
    if (!tab || tab.destroyed) return null;
    if (tab.view) {
      if ((tab.crashed && !tab.errorPage) || safeCall(tab.view?.webContents, 'isCrashed') || safeCall(tab.view?.webContents, 'isDestroyed')) {
        this.teardownDeadTabView(tab);
      } else {
        return tab.view;
      }
    }
    const view = this.createView({ ownerId: this.ownerId, privateMode: this.privateMode, sessionPartition: this.sessionPartition });
    tab.view = view;
    tab.unresponsive = false;
    tab.unresponsiveSince = null;
    this.clearWatchdogForTab(tab);
    tab.appliedZoomFactor = undefined;
    tab.lastViewBounds = null;
    safeCall(view, 'setVisible', false);
    safeCall(view?.webContents, 'setBackgroundThrottling', true);
    tab.backgroundThrottling = true;
    this.attachTabEvents(tab);
    this.applyZoom(tab);
    return view;
  }

  syncTabNavigation(tab, eventUrl = undefined, { defer = false, priority = 'metadata' } = {}) {
    const webContents = tab.view?.webContents;
    if (!tab.homeHistoryActive) {
      const url = typeof eventUrl === 'string' && eventUrl ? eventUrl : safeCall(webContents, 'getURL');
      if (url) {
        try {
          if (!tab.favicon || (tab.url && new URL(url).origin !== new URL(tab.url).origin)) {
            tab.favicon = faviconUrlForPage(url);
          }
        } catch {}
        tab.url = url;
      }
      tab.title = safeCall(webContents, 'getTitle') || tab.title || tab.url || 'New tab';
      if (tab.homeHistoryEntry && url) {
        tab.homeHistoryReady = true;
        if (!Number.isInteger(tab.homeHistoryBaseIndex)) tab.homeHistoryBaseIndex = navigationActiveIndex(webContents);
      }
    }
    tab.crashed = false;
    tab.failed = false;
    tab.loadError = null;
    tab.audible = Boolean(safeCall(webContents, 'isCurrentlyAudible')) || tab.audible;
    if (tab.id === this._activeTabId && this.visiblePage === 'browser' && !this.overlayVisible && !this.viewsSuppressed) {
      if (!tab.view || !tab.viewAttached || tab.viewState !== 'live') {
        this.bringViewToFront(tab);
      }
      this.updateViewBounds();
      safeCall(tab.view, 'setVisible', true);
    }
    const patch = {
      url: tab.url,
      title: tab.title,
      favicon: tab.favicon,
      loading: tab.loading,
      crashed: tab.crashed,
      failed: tab.failed,
      loadError: tab.loadError,
      audible: tab.audible,
    };
    if (defer) this.deferNotify({ tabId: tab.id, patch, priority });
    else this.notify();
  }

  detachTabEvents(tab) {
    const webContents = tab?.view?.webContents;
    for (const [event, handler] of tab?.eventBindings || []) webContents?.removeListener?.(event, handler);
    if (tab) {
      tab.eventBindings = null;
      tab.eventController = null;
    }
  }

  attachTabEvents(tab) {
    const webContents = tab?.view?.webContents;
    if (!webContents) return false;
    this.detachTabEvents(tab);
    const bindings = [];
    const bind = (event, handler) => {
      webContents.on?.(event, handler);
      bindings.push([event, handler]);
    };
    tab.eventBindings = bindings;
    tab.eventController = this;
    safeCall(webContents, 'setWindowOpenHandler', (details = {}) => {
      if (tab.destroyed || tab.eventController !== this) return { action: 'deny' };
      if (typeof this.onWindowOpen === 'function') {
        try {
          const response = this.onWindowOpen({ controller: this, tab, webContents, details });
          if (response && (response.action === 'allow' || response.action === 'deny')) return response;
        } catch {
          // A broken popup decision must never break the hosting page.
        }
      }
      const { url } = details || {};
      if (isFileUrl(url) && !isFileUrl(webContents.getURL())) return { action: 'deny' };
      this.onPopup({ controller: this, tab, url });
      return { action: 'deny' };
    });
    bind('will-navigate', (event, url) => {
      if (tab.destroyed) return;
      if (event?.isSameDocument || event?.isMainFrame === false) return;
      const target = typeof url === 'string' && url ? url : (event?.url || '');
      if (!target || /^(?:about|blob|data|javascript):/i.test(target)) return;
      if (isFileUrl(target) && !isFileUrl(webContents.getURL()) && !tab.errorPage) { event.preventDefault(); return; }
      try {
        if (!(tab.errorPage && isFileUrl(target))) this.normalizeUrl(target);
      } catch (error) {
        event.preventDefault();
        this.onBlockedNavigation({ tab, url: target, error });
      }
    });
    bind('did-start-navigation', (_event, url, isInPlace, isMainFrame = true) => {
      if (tab.destroyed || tab.localPage || isMainFrame === false) return;
      if (tab.errorPage && isInternalErrorPageUrl(url)) return;
      tab.errorPage = false;
      if (url && typeof url === 'string') {
        tab.url = url;
        tab.loading = true;
        if (!isInPlace) {
          tab.loadProgress = 0.08;
          tab.pageFaviconResolved = false;
        }
        this.deferNotify({ tabId: tab.id, patch: { url: tab.url, loading: true, loadProgress: tab.loadProgress }, priority: 'navigation' });
      }
    });
    bind('did-redirect-navigation', (_event, url, isInPlace, isMainFrame = true) => {
      if (tab.destroyed || tab.localPage || isMainFrame === false) return;
      if (url && typeof url === 'string') {
        tab.url = url;
        this.deferNotify({ tabId: tab.id, patch: { url: tab.url }, priority: 'navigation' });
      }
    });
    bind('did-start-loading', () => {
      if (tab.destroyed || tab.localPage || tab.errorPage) return;
      tab.loading = true;
      tab.loadProgress = Math.max(tab.loadProgress || 0, 0.08);
      tab.crashed = false;
      tab.failed = false;
      tab.loadError = null;
      this.deferNotify({ tabId: tab.id, patch: { loading: true, loadProgress: tab.loadProgress, crashed: false, failed: false, loadError: null }, priority: 'loading' });
    });
    bind('did-change-load-progress', (_event, progress) => {
      if (tab.destroyed || tab.localPage || tab.errorPage) return;
      const clamped = Number.isFinite(Number(progress)) ? Math.max(0, Math.min(1, Number(progress))) : null;
      if (clamped === null || (Math.abs((tab.loadProgress || 0) - clamped) < 0.03 && clamped < 1)) return;
      tab.loadProgress = clamped;
      this.deferNotify({ tabId: tab.id, patch: { loadProgress: clamped }, priority: 'progress' });
    });
    bind('did-stop-loading', () => {
      if (tab.destroyed || tab.localPage || tab.errorPage) return;
      tab.loading = false;
      tab.loadProgress = 1;
      if (tab.failed || tab.crashed) {
        this.deferNotify({
          tabId: tab.id,
          patch: { loading: false, loadProgress: 1, crashed: tab.crashed, failed: tab.failed, loadError: tab.loadError },
          priority: 'loading',
        });
      } else {
        tab.crashCount = 0;
        this.syncTabNavigation(tab, undefined, { defer: true, priority: 'loading' });
        try {
          if (tab.view && !tab.localPage && !tab.pageFaviconResolved) {
            tab.view.webContents?.executeJavaScript?.(`(() => {
              const el = document.querySelector('link[rel~="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]');
              return el ? el.href : '';
            })()`, true)?.then?.((extracted) => {
              if (tab.destroyed || this.tabs.get(tab.id) !== tab) return;
              if (extracted && typeof extracted === 'string' && extracted !== tab.favicon) {
                tab.favicon = extracted;
                tab.pageFaviconResolved = true;
                this.deferNotify({ tabId: tab.id, patch: { favicon: tab.favicon }, priority: 'metadata' });
                this.autoSaveTabState(tab);
              }
            })?.catch?.(() => {});
          }
        } catch {}
      }
      this.autoSaveTabState(tab);
    });
    bind('did-navigate', (_event, url) => {
      if (tab.destroyed || tab.localPage) return;
      if (tab.errorPage && isInternalErrorPageUrl(url)) return;
      tab.errorPage = false;
      const previousUrl = tab.url;
      tab.thumbnail = null;
      tab.thumbnailUrl = null;
      this.clearFindForTab(tab);
      this.syncTabNavigation(tab, url, { defer: false, priority: 'navigation' });
      this.onVisit(tab, { isMainFrame: true, committed: true, previousUrl, sameDocument: false });
      this.autoSaveTabState(tab);
    });
    bind('did-navigate-in-page', (_event, url, isMainFrame = true) => {
      if (tab.destroyed || tab.localPage || isMainFrame === false) return;
      if (tab.errorPage && isInternalErrorPageUrl(url)) return;
      tab.errorPage = false;
      const previousUrl = tab.url;
      this.clearFindForTab(tab);
      this.syncTabNavigation(tab, url, { defer: false, priority: 'navigation' });
      if (isMainFrame !== false && !sameDocumentHashOnly(previousUrl, tab.url)) this.onVisit(tab, { isMainFrame: true, committed: true, previousUrl, sameDocument: true });
      this.autoSaveTabState(tab);
    });
    bind('page-title-updated', (_event, title) => {
      if (tab.destroyed || tab.localPage || tab.errorPage) return;
      tab.title = title || tab.url || 'New tab';
      this.deferNotify({ tabId: tab.id, patch: { title: tab.title }, priority: 'metadata' });
      this.autoSaveTabState(tab, { includeHistory: false });
    });
    bind('page-favicon-updated', (_event, favicons) => {
      if (tab.destroyed || tab.localPage || tab.errorPage) return;
      const favicon = Array.isArray(favicons) ? favicons[0] || '' : '';
      if (favicon) {
        tab.favicon = favicon;
        tab.pageFaviconResolved = true;
      }
      this.deferNotify({ tabId: tab.id, patch: { favicon: tab.favicon }, priority: 'metadata' });
    });
    bind('media-started-playing', () => {
      if (tab.destroyed) return;
      tab.mediaPlaying = true;
      tab.audible = true;
      tab.audibleProbe = true;
      tab.audibleProbeAt = Date.now();
      // A background tab can start playing while parked: keep its media
      // pipeline running so the picture survives the switch back.
      this.setBackgroundThrottling(tab, false);
      this.deferNotify({ tabId: tab.id, patch: { audible: true }, priority: 'metadata' });
    });
    bind('media-paused', () => {
      if (tab.destroyed) return;
      tab.mediaPlaying = false;
      tab.audible = false;
      tab.audibleProbe = false;
      tab.audibleProbeAt = Date.now();
      if (tab.viewState === 'parked') this.setBackgroundThrottling(tab, true);
      this.deferNotify({ tabId: tab.id, patch: { audible: false }, priority: 'metadata' });
    });
    const setUnresponsive = (value) => {
      if (tab.localPage || tab.destroyed || tab.crashed || tab.failed || tab.eventController !== this || tab.view?.webContents !== webContents) return;
      if (tab.unresponsive === value) return;
      tab.unresponsive = value;
      if (value) {
        tab.unresponsiveSince = Date.now();
        this.autoSaveTabState(tab);
        this.scheduleWatchdogCheck(tab);
      } else {
        tab.unresponsiveSince = null;
        this.clearWatchdogForTab(tab);
      }
      this.deferNotify({ tabId: tab.id, patch: { unresponsive: value }, priority: 'critical' });
    };
    bind('unresponsive', () => setUnresponsive(true));
    bind('responsive', () => setUnresponsive(false));
    bind('render-process-gone', (_event, details) => {
      if (tab.localPage || tab.destroyed) return;
      this.clearWatchdogForTab(tab);
      tab.loading = false;
      tab.crashed = true;
      tab.unresponsive = false;
      tab.unresponsiveSince = null;
      tab.mediaPlaying = false;
      tab.audibleProbe = false;
      tab.audibleProbeAt = Date.now();
      tab.failed = false;
      const reason = details?.reason || 'crashed';
      const exitCode = details?.exitCode;
      console.warn(`[tab-controller] Tab ${tab.id} render process gone: reason=${reason}, exitCode=${exitCode}`);
      tab.loadError = {
        code: 'RENDERER_GONE',
        description: `The page renderer stopped unexpectedly (${reason}).`,
        reason,
        exitCode,
      };
      tab.title = 'Page crashed';
      this.deferNotify({ tabId: tab.id, patch: { loading: false, crashed: true, unresponsive: false, failed: false, loadError: tab.loadError, title: tab.title }, priority: 'critical' });

      if (this._activeTabId === tab.id && !tab.destroyed) {
        const now = Date.now();
        if ((tab.crashCount || 0) < 2 && (!tab.lastCrashAt || now - tab.lastCrashAt > 8000)) {
          tab.lastCrashAt = now;
          tab.crashCount = (tab.crashCount || 0) + 1;
          setTimeout(() => {
            if (!tab.destroyed && tab.crashed && this._activeTabId === tab.id) {
              this.recoverCrashedTab(tab);
            }
          }, 400);
        } else {
          this.renderCrashPage(tab, { reason, exitCode });
        }
      }
    });
    bind('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame = true) => {
      if (tab.localPage || tab.destroyed || isMainFrame === false || Number(errorCode) === -3) return;
      if (validatedURL && tab.url && !urlsMatchForFailure(validatedURL, tab.url)) return;
      if (tab.failed && tab.loadError) return;
      tab.loading = false;
      tab.loadProgress = 1;
      tab.crashed = false;
      tab.unresponsive = false;
      tab.mediaPlaying = false;
      tab.audibleProbe = false;
      tab.audibleProbeAt = Date.now();
      tab.failed = true;
      tab.errorPage = true;
      const targetUrl = isBrowserUrl(validatedURL) ? String(validatedURL).slice(0, 8192) : (tab.url || '');
      tab.loadError = {
        code: Number.isFinite(Number(errorCode)) ? Number(errorCode) : 'LOAD_FAILED',
        description: safeErrorDescription(errorDescription) || 'The page could not be loaded.',
        url: targetUrl,
      };
      tab.title = '无法访问此网站';
      try {
        const errorHtml = buildErrorPageHtml({ url: targetUrl, code: tab.loadError.code, description: tab.loadError.description });
        Promise.resolve(safeCall(webContents, 'loadURL', `data:text/html;charset=utf-8,${encodeURIComponent(errorHtml)}`)).catch(() => {});
      } catch {}
      this.deferNotify({ tabId: tab.id, patch: { loading: false, loadProgress: 1, crashed: false, unresponsive: false, failed: true, loadError: tab.loadError, title: tab.title }, priority: 'critical' });
    });
    bind('before-input-event', (event, input = {}) => {
      if (!this.isActiveWebContents(webContents)) return;
      if (input.type === 'keyUp') return;
      const command = keyboardShortcut(input);
      if (command?.action === 'context-menu') return;
      if (command && typeof this.onShortcut === 'function') {
        const handled = this.onShortcut(tab, command);
        if (handled !== false) {
          event.preventDefault?.();
          return;
        }
      }
      if (!primaryModifierPressed(input)) return;
      const wheelDelta = Number(input.deltaY ?? input.wheelTicksY);
      if ((input.type === 'mouseWheel' || input.type === 'wheel') && Number.isFinite(wheelDelta) && wheelDelta !== 0) {
        event.preventDefault?.();
        this.zoomActive(wheelDelta < 0 ? 'in' : 'out');
        return;
      }
      const key = inputKey(input);
      if (key === 'f') {
        event.preventDefault?.();
        this.onFindShortcut(tab);
      } else if (zoomActionForInput(input) === 'in') {
        event.preventDefault?.();
        this.zoomActive('in');
      } else if (zoomActionForInput(input) === 'out') {
        event.preventDefault?.();
        this.zoomActive('out');
      } else if (zoomActionForInput(input) === 'reset') {
        event.preventDefault?.();
        this.zoomActive('reset');
      }
    });
    bind('found-in-page', (_event, result = {}) => {
      if (tab.destroyed) return;
      if (tab.findRequestId !== undefined && result.requestId !== undefined && String(result.requestId) !== String(tab.findRequestId)) return;
      tab.findMatches = Number.isInteger(result.matches) ? result.matches : 0;
      tab.findActiveMatch = Number.isInteger(result.activeMatchOrdinal) ? result.activeMatchOrdinal : 0;
      const settled = {
        requestId: result.requestId ?? tab.findRequestId ?? null,
        matches: tab.findMatches,
        activeMatch: tab.findActiveMatch,
      };
      for (const waiter of result.finalUpdate ? tab.findWaiters || [] : []) {
        if (String(waiter.requestId) !== String(settled.requestId)) continue;
        clearTimeout(waiter.timer);
        tab.findWaiters.delete(waiter);
        waiter.resolve(settled);
      }
      this.deferNotify({ tabId: tab.id, patch: { findText: tab.findText, findMatches: tab.findMatches, findActiveMatch: tab.findActiveMatch }, priority: 'metadata' });
    });
    bind('context-menu', (_event, params = {}) => {
      if (tab.destroyed) return;
      this.onContextMenu({ controller: this, tab, webContents, params });
    });
    return true;
  }

  activateTab(id, { focus = true } = {}) {
    const tab = this.tabs.get(id);
    if (!tab) return false;
    const previous = this.getActive();
    if (previous && previous !== tab && !previous.destroyed) previous.lastActiveAt = isoNow(this.now);
    if (tab.viewState === 'deferred') {
      if (previous && previous !== tab && !previous.destroyed && !previous.localPage && previous.url) {
        if (!previous.muted && !previous.mediaPlaying && !this.isTabAudible(previous)) {
          this.setBackgroundThrottling(previous, true);
        }
      }
      this._activeTabId = id;
      for (const item of this.tabs.values()) {
        const selected = item.id === id;
        if (item.selected !== selected) item.selected = selected;
      }
      this._selectionAnchorId = id;
      tab.lastActiveAt = isoNow(this.now);
      tab.viewState = 'parked';
      const view = this.ensureTabView(tab);
      if (view && tab.url) {
        tab.loading = true;
        tab.loadProgress = 0.08;
        this.visiblePage = 'browser';
        this.showActiveBrowser({ focus });
        Promise.resolve(safeCall(view.webContents, 'loadURL', tab.url)).catch(() => {});
      } else {
        this.visiblePage = 'home';
        this.hideAllViews();
        this.onFocusShell();
        this.notify();
      }
      return true;
    }
    if (tab.viewState === 'sleeping') {
      this._activeTabId = id;
      for (const item of this.tabs.values()) item.selected = item.id === id;
      this._selectionAnchorId = id;
      tab.lastActiveAt = isoNow(this.now);
      this.visiblePage = 'browser';
      this.hideAllViews();
      this.notify();
      return this.wakeTab(tab).then((woke) => {
        if (!woke || this.tabs.get(id) !== tab || this._activeTabId !== id) return false;
        return this.activateTab(id, { focus });
      }).catch(() => false);
    }
    const viewDead = safeCall(tab.view?.webContents, 'isCrashed') || safeCall(tab.view?.webContents, 'isDestroyed');
    if ((tab.crashed && !tab.errorPage) || viewDead) {
      this._activeTabId = id;
      for (const item of this.tabs.values()) item.selected = item.id === id;
      this._selectionAnchorId = id;
      tab.lastActiveAt = isoNow(this.now);
      this.recoverCrashedTab(tab);
      return true;
    }
    if (previous && previous !== tab && !previous.destroyed && !previous.localPage && previous.url) {
      if (!previous.muted && !previous.mediaPlaying && !this.isTabAudible(previous)) {
        this.setBackgroundThrottling(previous, true);
      }
    }
    this._activeTabId = id;
    for (const item of this.tabs.values()) {
      const selected = item.id === id;
      if (item.selected !== selected) item.selected = selected;
    }
    this._selectionAnchorId = id;
    tab.lastActiveAt = isoNow(this.now);
    this.applyZoom(tab);
    if (tab.localPage) {
      this.visiblePage = tab.localPage;
      this.hideAllViews();
      this.onFocusShell();
      this.notify();
    } else if (tab.url) this.showActiveBrowser({ focus });
    else {
      this.visiblePage = 'home';
      this.hideAllViews();
      this.onFocusShell();
      this.notify();
    }
    return true;
  }

  selectOne(id) {
    return this.activateTab(id);
  }

  toggleSelect(id) {
    const tab = this.tabs.get(id);
    if (!tab) return false;
    if (id === this._activeTabId) tab.selected = true;
    else tab.selected = !tab.selected;
    this._selectionAnchorId = id;
    this.notify();
    return tab.selected;
  }

  selectRange(id) {
    if (!this.tabs.has(id)) return false;
    const ids = [...this.tabs.keys()];
    const anchorId = this._activeTabId || this._selectionAnchorId || id;
    const anchor = ids.indexOf(anchorId);
    const target = ids.indexOf(id);
    const start = Math.min(anchor, target);
    const end = Math.max(anchor, target);
    for (const tab of this.tabs.values()) if (tab.selected) tab.selected = false;
    for (let index = start; index <= end; index += 1) {
      const tab = this.tabs.get(ids[index]);
      if (tab && !tab.selected) tab.selected = true;
    }
    // Range selection changes the selection set, not the visible content.
    // Keeping the active tab stable prevents a selected tab and the displayed
    // page from drifting apart.
    this._selectionAnchorId = anchorId;
    this.notify();
    return true;
  }

  clearSelection() {
    for (const tab of this.tabs.values()) {
      const selected = tab.id === this._activeTabId;
      if (tab.selected !== selected) tab.selected = selected;
    }
    this._selectionAnchorId = this._activeTabId;
    this.notify();
    return true;
  }

  getSelectedTabs() {
    const selected = [];
    for (const tab of this.tabs.values()) if (tab.selected) selected.push(tab);
    if (!selected.length && this.getActive()) return [this.getActive()];
    return selected;
  }

  moveSelected(direction) {
    const selected = this.getSelectedTabs();
    if (!selected.length) return false;
    const selectedIds = new Set();
    for (const tab of selected) selectedIds.add(tab.id);
    const entries = [...this.tabs.entries()];
    const moved = [];
    const remaining = [];
    let first = -1;
    let last = -1;
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (selectedIds.has(entry[0])) {
        if (first < 0) first = index;
        last = index;
        moved.push(entry);
      } else remaining.push(entry);
    }
    const step = direction === 'left' || direction === 'up' ? -1 : direction === 'right' || direction === 'down' ? 1 : 0;
    if (!step || (step < 0 && first === 0) || (step > 0 && last === entries.length - 1)) return false;
    const insertAt = step < 0 ? Math.max(0, first - 1) : Math.min(remaining.length, first + 1);
    remaining.splice(insertAt, 0, ...moved);
    this.tabs = new Map(remaining);
    this.notify();
    return true;
  }

  navigateActive(rawInput) {
    let tab = this.getActive();
    if (!tab) {
      this.createTab('', true);
      tab = this.getActive();
    }
    const url = this.normalizeUrl(rawInput);
    const route = localPageRouteForUrl(url);
    if (!url || route) return Promise.resolve(this.showLocalPage(route?.page || 'home', route?.section || '', route?.url || ''));
    this.clearFindForTab(tab);
    if (tab.homeHistoryActive && tab.homeHistoryForward) {
      safeCall(navigationApi(tab.view?.webContents), 'clear');
    }
    if (tab.homeHistoryActive) {
      tab.homeHistoryBaseIndex = null;
      tab.homeHistoryReady = false;
    }
    tab.homeHistoryEntry = tab.homeHistoryEntry || tab.homeHistoryActive;
    tab.homeHistoryActive = false;
    tab.homeHistoryForward = false;
    tab.homeHistoryTarget = null;
    tab.localPage = null;
    tab.localSection = null;
    tab.localUrl = '';
    tab.localPageReturn = null;
    const prevUrl = tab.url;
    tab.url = url;
    try {
      const host = new URL(url).hostname.replace(/^www\./i, '');
      tab.title = host || url;
    } catch {
      tab.title = url || 'New tab';
    }
    try {
      if (!tab.favicon || (prevUrl && new URL(url).origin !== new URL(prevUrl).origin)) {
        tab.favicon = faviconUrlForPage(url);
      }
    } catch {
      tab.favicon = faviconUrlForPage(url);
    }
    tab.loading = true;
    tab.loadProgress = 0.08;
    tab.pageFaviconResolved = false;
    tab.sleeping = false;
    tab.sleepSnapshot = null;
    if (tab.viewState === 'sleeping') tab.viewState = 'live';
    tab.crashed = false;
    tab.failed = false;
    tab.loadError = null;
    tab.errorPage = false;
    this.visiblePage = 'browser';
    this.showActiveBrowser();
    prepareNavigationUserAgent(tab.view?.webContents, url);
    Promise.resolve(safeCall(tab.view?.webContents, 'loadURL', url)).catch(() => {});
    return true;
  }

  findInPage(text, { forward = true, findNext = true } = {}) {
    const tab = this.getActive();
    const webContents = tab?.view?.webContents;
    if (!tab || typeof webContents?.findInPage !== 'function') return false;
    this.clearFindWaiters(tab);
    const query = typeof text === 'string' ? text.slice(0, 256) : '';
    if (!query) {
      this.stopFind('clearSelection');
      return { requestId: null, matches: 0, activeMatch: 0 };
    }
    const newSearch = tab.findText !== query || findNext !== true;
    tab.findText = query;
    tab.findMatches = 0;
    tab.findActiveMatch = 0;
    try {
      // Electron names its "begin a new search" option findNext.
      tab.findRequestId = webContents.findInPage(query, { forward: forward !== false, findNext: newSearch });
    } catch {
      return false;
    }
    this.emitState();
    return { requestId: tab.findRequestId, matches: 0, activeMatch: 0 };
  }

  clearFindWaiters(tab, result = null) {
    if (!tab?.findWaiters) return;
    const settled = result || {
      requestId: tab.findRequestId ?? null,
      matches: Number.isInteger(tab.findMatches) ? tab.findMatches : 0,
      activeMatch: Number.isInteger(tab.findActiveMatch) ? tab.findActiveMatch : 0,
    };
    for (const waiter of tab.findWaiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(settled);
    }
    tab.findWaiters.clear();
  }

  findInPageAndWait(text, options = {}) {
    const result = this.findInPage(text, options);
    if (!result || typeof result !== 'object' || result.requestId === null || result.requestId === undefined) return Promise.resolve(result);
    const tab = this.getActive();
    if (!tab) return Promise.resolve(result);
    return new Promise((resolve) => {
      const waiter = {
        requestId: result.requestId,
        timer: null,
        resolve,
      };
      waiter.timer = setTimeout(() => {
        if (!tab.findWaiters?.has(waiter)) return;
        tab.findWaiters.delete(waiter);
        resolve({
          requestId: tab.findRequestId ?? result.requestId,
          matches: Number.isInteger(tab.findMatches) ? tab.findMatches : 0,
          activeMatch: Number.isInteger(tab.findActiveMatch) ? tab.findActiveMatch : 0,
        });
      }, 1500);
      waiter.timer?.unref?.();
      tab.findWaiters ||= new Set();
      tab.findWaiters.add(waiter);
    });
  }

  clearFindForTab(tab, action = 'clearSelection') {
    if (!tab) return false;
    this.clearFindWaiters(tab);
    try { tab.view?.webContents?.stopFindInPage?.(action); } catch { return false; }
    if (action === 'clearSelection') {
      tab.findRequestId = undefined;
      tab.findText = '';
      tab.findMatches = 0;
      tab.findActiveMatch = 0;
    }
    return true;
  }

  stopFind(action = 'clearSelection') {
    const tab = this.getActive();
    const webContents = tab?.view?.webContents;
    if (!tab || typeof webContents?.stopFindInPage !== 'function') return false;
    if (!['clearSelection', 'keepSelection', 'activateSelection'].includes(action)) return false;
    this.clearFindWaiters(tab);
    try { webContents.stopFindInPage(action); } catch { return false; }
    if (action === 'clearSelection') {
      tab.findRequestId = undefined;
      tab.findText = '';
      tab.findMatches = 0;
      tab.findActiveMatch = 0;
    }
    this.emitState();
    return true;
  }

  applyZoom(tab) {
    const webContents = tab?.view?.webContents;
    if (tab && pageForTab(tab) !== 'browser') return true;
    if (!tab || typeof webContents?.setZoomFactor !== 'function') return false;
    if (tab.appliedZoomFactor === tab.zoomFactor) return true;
    try {
      webContents.setZoomFactor(tab.zoomFactor);
      tab.appliedZoomFactor = tab.zoomFactor;
      return true;
    } catch {
      return false;
    }
  }

  zoomActive(action = 'reset') {
    const tab = this.getActive();
    if (!tab || !['in', 'out', 'reset'].includes(action)) return false;
    let next = 1;
    if (action !== 'reset') {
      const currentIndex = ZOOM_FACTORS.indexOf(nearestZoomFactor(tab.zoomFactor));
      next = ZOOM_FACTORS[Math.min(ZOOM_FACTORS.length - 1, Math.max(0, currentIndex + (action === 'in' ? 1 : -1)))];
    }
    const previous = tab.zoomFactor;
    tab.zoomFactor = next;
    if (!this.applyZoom(tab)) {
      tab.zoomFactor = previous;
      return false;
    }
    this.updateViewBounds();
    this.emitState();
    return tab.zoomFactor;
  }

  goBack() {
    const tab = this.getActive();
    const webContents = tab?.view?.webContents;
    if (!tab) return false;
    if (tab.localPage && tab.localPage !== 'home' && tab.localPageReturn?.url) return this.showActiveBrowser();
    if (!tab.localPage && this.canUseBrowserBack(tab)) {
      this.clearFindForTab(tab);
      tab.errorPage = false;
      const result = navigationCall(webContents, 'goBack');
      return result === false ? false : true;
    }
    if (tab.homeHistoryEntry && tab.homeHistoryReady && !tab.homeHistoryActive) {
      tab.errorPage = false;
      const currentUrl = tab.url || safeCall(webContents, 'getURL') || '';
      tab.homeHistoryTarget = {
        url: currentUrl,
        title: tab.title || safeCall(webContents, 'getTitle') || currentUrl,
        favicon: tab.favicon || '',
      };
      if (!Number.isInteger(tab.homeHistoryBaseIndex)) tab.homeHistoryBaseIndex = navigationActiveIndex(webContents);
      tab.homeHistoryActive = true;
      tab.homeHistoryForward = Boolean(currentUrl);
      tab.url = '';
      tab.localPage = 'home';
      tab.localSection = null;
      tab.localUrl = localPageUrl('home');
      tab.localPageReturn = currentUrl ? tab.homeHistoryTarget : null;
      tab.title = 'New tab';
      tab.favicon = '';
      tab.loading = false;
      this.visiblePage = 'home';
      this.hideAllViews();
      this.onFocusShell();
      this.notify();
      return true;
    }
    return false;
  }

  goForward() {
    const tab = this.getActive();
    const webContents = tab?.view?.webContents;
    if (!tab) return false;
    if (tab.homeHistoryActive && tab.homeHistoryForward) {
      const target = tab.homeHistoryTarget || {};
      tab.errorPage = false;
      tab.homeHistoryActive = false;
      tab.homeHistoryForward = false;
      tab.homeHistoryTarget = null;
      tab.localPage = null;
      tab.localSection = null;
      tab.localUrl = '';
      tab.localPageReturn = null;
      tab.url = safeCall(webContents, 'getURL') || target.url || '';
      tab.title = safeCall(webContents, 'getTitle') || target.title || tab.url || 'New tab';
      tab.favicon = target.favicon || '';
      this.visiblePage = tab.url ? 'browser' : 'home';
      if (this.visiblePage === 'browser') this.showActiveBrowser();
      else this.notify();
      return true;
    }
    if (tab.localPage) return false;
    if (navigationCan(webContents, 'canGoForward')) {
      this.clearFindForTab(tab);
      tab.errorPage = false;
      this.visiblePage = 'browser';
      const result = navigationCall(webContents, 'goForward');
      return result === false ? false : true;
    }
    return false;
  }

  reload() {
    const tab = this.getActive();
    if (!tab || tab.localPage) return false;
    if (tab.crashed || !tab.view?.webContents || safeCall(tab.view?.webContents, 'isCrashed') || safeCall(tab.view?.webContents, 'isDestroyed')) {
      tab.crashCount = 0;
      tab.lastCrashAt = 0;
      return this.recoverCrashedTab(tab);
    }
    const webContents = tab?.view?.webContents;
    this.clearFindForTab(tab);
    tab.crashed = false;
    tab.crashCount = 0;
    tab.failed = false;
    tab.loadError = null;
    const retryUrl = tab.errorPage ? tab.url : '';
    tab.errorPage = false;
    try {
      if (retryUrl) Promise.resolve(webContents.loadURL(retryUrl)).catch(() => {});
      else webContents.reload();
      // Reload can recreate Chromium's compositor surface without changing
      // the tab bounds. Invalidate at most once when already live and attached,
      // otherwise let showActiveBrowser -> attachTabView invalidate on attach.
      const alreadyLive = Boolean(tab.viewAttached && tab.viewState === 'live');
      if (this.visiblePage === 'browser' && !this.overlayVisible) {
        if (alreadyLive) {
          tab.lastViewBounds = null;
          safeCall(webContents, 'invalidate');
        }
        this.showActiveBrowser({ focus: false });
      } else {
        tab.lastViewBounds = null;
      }
      return true;
    } catch {
      return false;
    }
  }

  duplicateTab(id, activate = true) {
    const source = this.tabs.get(id);
    if (!source) return false;
    return this.createTab(visibleTabUrl(source), activate, {
      title: source.title,
      favicon: source.favicon,
      pinned: source.pinned,
      groupId: source.pinned ? null : source.groupId,
      zoomFactor: source.zoomFactor,
    });
  }

  stop() {
    return safeCall(this.getActive()?.view?.webContents, 'stop') || false;
  }

  reorderTabs(sourceId, targetId, position = 'before') {
    if (sourceId === targetId || !this.tabs.has(sourceId) || !this.tabs.has(targetId) || !['before', 'after'].includes(position)) return false;
    const selected = this.getSelectedTabs();
    const selectedIds = new Set();
    let sourceSelected = false;
    for (const tab of selected) {
      if (tab.id === sourceId) sourceSelected = true;
      selectedIds.add(tab.id);
    }
    if (!sourceSelected) {
      selectedIds.clear();
      selectedIds.add(sourceId);
    }
    const target = this.tabs.get(targetId);
    const moved = [];
    const remaining = [];
    for (const entry of this.tabs.entries()) (selectedIds.has(entry[0]) ? moved : remaining).push(entry);
    let targetIndex = remaining.findIndex(([id]) => id === targetId);
    if (targetIndex < 0) return false;
    if (position === 'after') targetIndex += 1;
    if (target.pinned) {
      for (const [, tab] of moved) if (tab.groupId) tab.groupId = null;
    }
    remaining.splice(targetIndex, 0, ...moved);
    this.tabs = new Map(remaining);
    this.notify();
    return true;
  }

  pinTab(id, value = true) {
    const tab = this.tabs.get(id);
    if (!tab) return false;
    const pinned = Boolean(value);
    if (tab.pinned === pinned) return true;
    const entries = [];
    for (const entry of this.tabs.entries()) if (entry[0] !== id) entries.push(entry);
    tab.pinned = pinned;
    if (tab.pinned) {
      tab.groupId = null;
      const insertAt = entries.findIndex(([, item]) => !item.pinned);
      entries.splice(insertAt < 0 ? entries.length : insertAt, 0, [id, tab]);
    } else {
      let pinnedCount = 0;
      for (const [, item] of entries) if (item.pinned) pinnedCount += 1;
      entries.splice(pinnedCount, 0, [id, tab]);
    }
    this.tabs = new Map(entries);
    this.notify();
    return true;
  }

  unpinTab(id) {
    return this.pinTab(id, false);
  }

  setPinned(id, value) {
    return this.pinTab(id, value);
  }

  createGroup({ id = this.idFactory(), title = 'New group', color = 'blue', tabIds = [] } = {}) {
    if (!Array.isArray(tabIds) || !tabIds.length) return false;
    const members = [];
    const memberIds = new Set();
    for (const tabId of tabIds) {
      const member = this.tabs.get(tabId);
      if (!member || member.pinned || memberIds.has(tabId)) return false;
      memberIds.add(tabId);
      members.push(member);
    }
    const group = {
      id,
      ownerWindowId: this.ownerId,
      title: String(title || 'New group').slice(0, MAX_GROUP_TITLE_LENGTH),
      color: GROUP_COLORS.includes(color) ? color : 'blue',
      collapsed: false,
      order: this.groups.size,
    };
    this.groups.set(id, group);
    for (const tab of members) this.setGroup(tab.id, id, false);
    this.notify();
    return id;
  }

  updateGroup(id, patch = {}) {
    const group = this.groups.get(id);
    if (!group || !patch || typeof patch !== 'object') return false;
    let changed = false;
    if (Object.hasOwn(patch, 'title')) {
      const title = String(patch.title || 'New group').slice(0, MAX_GROUP_TITLE_LENGTH);
      if (group.title !== title) { group.title = title; changed = true; }
    }
    if (Object.hasOwn(patch, 'color') && GROUP_COLORS.includes(patch.color) && group.color !== patch.color) {
      group.color = patch.color;
      changed = true;
    }
    if (Object.hasOwn(patch, 'collapsed')) {
      const collapsed = Boolean(patch.collapsed);
      if (group.collapsed !== collapsed) { group.collapsed = collapsed; changed = true; }
    }
    if (changed) this.notify();
    return true;
  }

  setGroupCollapsed(id, collapsed) {
    return this.updateGroup(id, { collapsed });
  }

  deleteGroup(id) {
    if (!this.groups.has(id)) return false;
    this.groups.delete(id);
    for (const tab of this.tabs.values()) if (tab.groupId === id) tab.groupId = null;
    this.notify();
    return true;
  }

  setGroup(tabId, groupId, notify = true) {
    const tab = this.tabs.get(tabId);
    if (!tab) return false;
    let nextGroupId = null;
    if (tab.pinned) nextGroupId = null;
    else if (groupId === null || groupId === undefined) nextGroupId = null;
    else if (this.groups.has(groupId)) nextGroupId = groupId;
    else return false;
    if (tab.groupId === nextGroupId) return true;
    tab.groupId = nextGroupId;
    if (notify) this.notify();
    return true;
  }

  getVisibleTabIds() {
    const ids = [];
    for (const tab of this.tabs.values()) {
      if (!tab.groupId || !this.groups.get(tab.groupId)?.collapsed || tab.id === this._activeTabId) ids.push(tab.id);
    }
    return ids;
  }

  setTabState(id, patch = {}) {
    const tab = this.tabs.get(id);
    if (!tab || !patch || typeof patch !== 'object') return false;
    let changed = false;
    for (const key of ['loading', 'crashed', 'audible', 'muted', 'failed']) {
      if (!Object.hasOwn(patch, key)) continue;
      const next = Boolean(patch[key]);
      changed ||= tab[key] !== next;
      tab[key] = next;
    }
    if (Object.hasOwn(patch, 'loadError')) {
      const previous = tab.loadError;
      if (patch.loadError && typeof patch.loadError === 'object') {
        let same = previous !== null;
        let keyCount = 0;
        if (same) {
          for (const key of Object.keys(patch.loadError)) {
            keyCount += 1;
            if (previous[key] !== patch.loadError[key]) {
              same = false;
              break;
            }
          }
          if (same && keyCount !== Object.keys(previous).length) same = false;
        }
        if (!same) {
          tab.loadError = { ...patch.loadError };
          changed = true;
        }
      } else if (previous) {
        tab.loadError = null;
        changed = true;
      }
    }
    if (Object.hasOwn(patch, 'zoomFactor') && Number.isFinite(Number(patch.zoomFactor))) {
      const next = nearestZoomFactor(patch.zoomFactor);
      changed ||= tab.zoomFactor !== next;
      tab.zoomFactor = next;
      this.applyZoom(tab);
    }
    if (changed) this.notify();
    return true;
  }

  setMuted(id, value) {
    const tab = this.tabs.get(id);
    if (!tab) return false;
    const next = Boolean(value);
    if (tab.muted === next) return true;
    tab.muted = next;
    safeCall(tab.view?.webContents, 'setAudioMuted', tab.muted);
    this.notify();
    return true;
  }

  setAudible(id, value) {
    return this.setTabState(id, { audible: value });
  }

  setTabSettings({ closeWindowWithLastTab, restoreRecentlyClosedLimit } = {}) {
    let changed = false;
    if (typeof closeWindowWithLastTab === 'boolean' && this.closeWindowWithLastTab !== closeWindowWithLastTab) {
      this.closeWindowWithLastTab = closeWindowWithLastTab;
      changed = true;
    }
    if (Number.isInteger(restoreRecentlyClosedLimit) && restoreRecentlyClosedLimit >= 0) {
      if (this.recentlyClosedLimit !== restoreRecentlyClosedLimit) {
        this.recentlyClosedLimit = restoreRecentlyClosedLimit;
        this.recentlyClosed = this.recentlyClosed.slice(0, this.recentlyClosedLimit);
        changed = true;
      }
    }
    if (changed) this.notify();
    return { closeWindowWithLastTab: this.closeWindowWithLastTab, restoreRecentlyClosedLimit: this.recentlyClosedLimit };
  }

  navigationHistorySnapshot(tab) {
    const navigationHistory = tab.view?.webContents?.navigationHistory;
    const entries = safeCall(navigationHistory, 'getAllEntries');
    if (!Array.isArray(entries)) return null;
    const activeIndex = safeCall(navigationHistory, 'getActiveIndex');
    const safeEntries = entries.filter((entry) => isHttpUrl(entry?.url)).map((entry) => ({ ...entry }));
    if (!safeEntries.length) return null;
    const activeEntry = Number.isInteger(activeIndex) ? entries[activeIndex] : null;
    const activeSafeIndex = activeEntry
      ? safeEntries.findIndex((entry) => entry.url === activeEntry.url && entry.title === activeEntry.title)
      : -1;
    return {
      entries: safeEntries,
      index: activeSafeIndex >= 0 ? activeSafeIndex : safeEntries.length - 1,
    };
  }

  snapshotTab(tab) {
    return {
      id: tab.id,
      ownerWindowId: this.ownerId,
      title: tab.title || 'New tab',
      url: visibleTabUrl(tab),
      favicon: tab.favicon || '',
      pinned: Boolean(tab.pinned),
      groupId: tab.groupId || null,
      zoomFactor: tab.zoomFactor,
      navigationHistory: this.navigationHistorySnapshot(tab),
      closedAt: isoNow(this.now),
    };
  }

  getRecentlyClosed() {
    return clone(this.recentlyClosed);
  }

  recordRecentlyClosed(tab) {
    if (this.privateMode || this.recentlyClosedLimit === 0) return false;
    const snapshot = this.snapshotTab(tab);
    this.recentlyClosed.unshift(snapshot);
    this.recentlyClosed = this.recentlyClosed.slice(0, this.recentlyClosedLimit);
    return true;
  }

  async restoreRecentlyClosed(snapshot = null, options = {}) {
    const source = snapshot || this.recentlyClosed.shift();
    if (!source) return false;
    if (snapshot) {
      const index = this.recentlyClosed.findIndex((item) => item.id === snapshot.id);
      if (index >= 0) this.recentlyClosed.splice(index, 1);
    }
    const sourceLocalRoute = localPageRouteForUrl(source.url);
    const id = this.createTab(sourceLocalRoute || isBrowserUrl(source.url) ? source.url : '', true, source);
    const tab = this.getTab(id);
    let restoredHistory = false;
    const restoreHook = options.restore || tab.view?.webContents?.navigationHistory?.restore;
    if (!sourceLocalRoute && typeof restoreHook === 'function') {
      try {
        const result = await restoreHook.call(tab.view.webContents.navigationHistory, source.navigationHistory);
        if (result !== false) restoredHistory = true;
      } catch {
        restoredHistory = false;
      }
    }
    tab.localPage = sourceLocalRoute?.page || (!source.url ? 'home' : null);
    tab.localSection = sourceLocalRoute?.section || null;
    tab.localUrl = tab.localPage ? sourceLocalRoute?.url || localPageUrl(tab.localPage, tab.localSection) : '';
    tab.url = tab.localPage ? (tab.localPage === 'home' ? '' : tab.localUrl) : source.url || '';
    tab.title = source.title || tab.title;
    tab.favicon = source.favicon || '';
    tab.homeHistoryEntry = tab.localPage === 'home' || !tab.url;
    tab.homeHistoryReady = false;
    tab.homeHistoryActive = tab.localPage === 'home';
    tab.homeHistoryForward = false;
    tab.homeHistoryTarget = null;
    tab.homeHistoryBaseIndex = null;
    tab.pinned = source.pinned === true;
    tab.groupId = tab.pinned ? null : source.groupId || null;
    if (!restoredHistory && tab.url && !tab.localPage) {
      Promise.resolve(safeCall(tab.view?.webContents, 'loadURL', tab.url)).catch(() => {});
      this.onRestoreNotice({ tabId: id, reason: 'navigation-history-fallback' });
    }
    this.visiblePage = pageForTab(tab);
    if (tab.localPage) {
      this.hideAllViews();
      this.onFocusShell();
      this.emitState();
    } else this.showActiveBrowser();
    this.notify();
    return id;
  }

  restoreClosedTab(id) {
    const snapshot = this.recentlyClosed.find((item) => item.id === id);
    if (!snapshot) return false;
    return this.restoreRecentlyClosed(snapshot);
  }

  getRestoreSnapshot() {
    if (this.privateMode) return null;
    return {
      windowId: this.ownerId,
      activeTabId: this._activeTabId,
      tabs: [...this.tabs.values()].filter((tab) => isBrowserUrl(tab.url)).map((tab) => {
        const transient = tab.crashed || tab.errorPage || tab.failed || tab.title === 'Page crashed' || tab.title === 'Page frozen' || tab.title === '无法访问此网站' || String(tab.title || '').endsWith(' (Frozen)');
        const safeTitle = transient ? (tab.savedState?.title || tab.url) : (tab.title || tab.url);
        return {
          id: tab.id,
          url: tab.url,
          title: safeTitle,
          favicon: tab.favicon || '',
          pinned: Boolean(tab.pinned),
          groupId: tab.groupId || null,
        };
      }),
      groups: [...this.groups.values()].map((group) => ({ ...group })),
    };
  }

  closeTab(id) {
    const tab = this.tabs.get(id);
    if (!tab) return false;
    const ids = [...this.tabs.keys()];
    const index = ids.indexOf(id);
    this.recordRecentlyClosed(tab);
    this.destroyTab(tab);
    this.tabs.delete(id);
    if (this._activeTabId === id) {
      const nextId = ids[index + 1] || ids[index - 1] || null;
      this._activeTabId = nextId && this.tabs.has(nextId) ? nextId : null;
      if (this._activeTabId) this.activateTab(this._activeTabId);
      else {
        this.notify();
        if (this.closeWindowWithLastTab) {
          // A close guard can veto the window (for example, while asking
          // about active downloads); keep the shell usable with one tab.
          if (!this.onWindowShouldClose()) this.createTab('', true);
        }
        else if (this.keepOneTab || !this.closeWindowWithLastTab) this.createTab('', true);
      }
    } else this.notify();
    return true;
  }

    destroyTab(tab) {
    if (!tab || tab.destroyed) return false;
    tab.destroyed = true;
    this.clearWatchdogForTab(tab);
    const view = tab.view;
    const webContents = view?.webContents;
    this.detachTabEvents(tab);
    try { view?.__geminiCleanup?.(); } catch { /* View-specific listeners are best effort during teardown. */ }
    safeCall(webContents, 'setWindowOpenHandler', () => ({ action: 'deny' }));
    if (webContents && typeof webContents === 'object') this.webContentsTabCache.delete(webContents);
    tab.thumbnail = null;
    tab.thumbnailUrl = null;
    tab.thumbnailAt = 0;
    // Mute first: detaching the view alone leaves the renderer alive until
    // GC, so a playing tab keeps sounding for a while after it is closed.
    try { webContents?.setAudioMuted?.(true); } catch { /* Muting is best effort before teardown. */ }
    if (tab.viewAttached) safeCall(this.container, 'removeChildView', view);
    tab.viewAttached = false;
    safeCall(view, 'setVisible', false);
    tab.viewState = 'destroyed';
    this.clearFindForTab(tab);
    // Explicitly close and destroy the WebContents immediately to terminate
    // the renderer process and release all RAM/GPU resources back to the OS.
    if (webContents && safeCall(webContents, 'isDestroyed') !== true) {
      try { safeCall(webContents, 'stop'); } catch {}
      if (typeof webContents.close === 'function') {
        try { webContents.close({ waitForBeforeUnload: false }); } catch {}
      }
      if (safeCall(webContents, 'isDestroyed') !== true && typeof webContents.destroy === 'function') {
        try { webContents.destroy(); } catch {}
      }
    }
    tab.view = null;
    tab.savedState = null;
    tab.sleepSnapshot = null;
    tab.eventBindings = null;
    tab.eventController = null;
    return true;
  }

  destroyAll() {
    this.notificationCancel?.();
    this.notificationHandle = null;
    this.notificationCancel = null;
    for (const tab of [...this.tabs.values()]) this.destroyTab(tab);
    this.recentlyClosed = [];
    this.tabs.clear();
    this._activeTabId = null;
    this.notify();
  }

  snapshotTransferState() {
    return {
      entries: [...this.tabs.entries()],
      groups: [...this.groups.entries()].map(([id, group]) => [id, { ...group }]),
      activeTabId: this._activeTabId,
      selectionAnchorId: this._selectionAnchorId,
      visiblePage: this.visiblePage,
      overlayVisible: this.overlayVisible,
      tabStates: [...this.tabs.values()].map((tab) => ({
        tab,
        ownerId: tab.ownerId,
        ownerWindowId: tab.ownerWindowId,
        sessionPartition: tab.sessionPartition,
        privateMode: tab.privateMode,
        groupId: tab.groupId,
        selected: tab.selected,
        viewAttached: tab.viewAttached,
        viewState: tab.viewState,
        detached: tab.detached,
        destroyed: tab.destroyed,
      })),
    };
  }

  restoreTransferState(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.entries)) return false;
    const expected = new Set(snapshot.entries.map(([, tab]) => tab));
    for (const tab of this.tabs.values()) {
      if (expected.has(tab)) continue;
      if (tab.viewAttached) safeCall(this.container, 'removeChildView', tab.view);
      tab.viewAttached = false;
      tab.viewState = 'detached';
    }
    this.tabs = new Map(snapshot.entries);
    this.groups = new Map((snapshot.groups || []).map(([id, group]) => [id, { ...group }]));
    this._activeTabId = snapshot.activeTabId && this.tabs.has(snapshot.activeTabId) ? snapshot.activeTabId : null;
    this._selectionAnchorId = snapshot.selectionAnchorId && this.tabs.has(snapshot.selectionAnchorId) ? snapshot.selectionAnchorId : this._activeTabId;
    this.visiblePage = snapshot.visiblePage || 'home';
    this.overlayVisible = Boolean(snapshot.overlayVisible);
    for (const tab of this.tabs.values()) tab.lastViewBounds = null;
    for (const item of snapshot.tabStates || []) {
      const tab = this.tabs.get(item.tab.id);
      if (!tab) continue;
      tab.ownerId = item.ownerId;
      tab.ownerWindowId = item.ownerWindowId;
      tab.sessionPartition = item.sessionPartition;
      tab.privateMode = item.privateMode;
      tab.groupId = item.groupId;
      tab.selected = item.selected;
      tab.viewAttached = item.viewAttached;
      tab.viewState = item.viewState;
      tab.detached = item.detached;
      tab.destroyed = item.destroyed;
    }
    this.enforceInvariants();
    for (const tab of this.tabs.values()) {
      if (!tab.destroyed && tab.view?.webContents && tab.eventController !== this) this.attachTabEvents(tab);
    }
    for (const tab of this.tabs.values()) {
      if (tab.viewAttached) safeCall(this.container, 'addChildView', tab.view, 0);
      else safeCall(tab.view, 'setVisible', false);
    }
    if (this._activeTabId && this.visiblePage === 'browser' && !this.overlayVisible && !this.viewsSuppressed) {
      const active = this.getActive();
      this.updateViewBounds();
      safeCall(active?.view, 'setVisible', true);
    } else if (this._activeTabId && !this.viewsSuppressed) this.onFocusShell();
    return true;
  }

  extractTabsForTransfer(tabIds = []) {
    const ids = [...new Set(Array.isArray(tabIds) ? tabIds : [])];
    if (!ids.length || ids.some((id) => !this.tabs.has(id))) return null;
    const snapshot = this.snapshotTransferState();
    const selected = new Set(ids);
    const entries = [];
    const tabs = [];
    const selectedGroupCounts = new Map();
    const groupCounts = new Map();
    let activeIndex = -1;
    for (const entry of this.tabs.entries()) {
      entries.push(entry);
      const [id, tab] = entry;
      if (id === snapshot.activeTabId) activeIndex = entries.length - 1;
      if (selected.has(id)) tabs.push(tab);
      if (!tab.groupId) continue;
      groupCounts.set(tab.groupId, (groupCounts.get(tab.groupId) || 0) + 1);
      if (selected.has(tab.id)) selectedGroupCounts.set(tab.groupId, (selectedGroupCounts.get(tab.groupId) || 0) + 1);
    }
    const groups = [];
    for (const group of this.groups.values()) {
      const selectedCount = selectedGroupCounts.get(group.id) || 0;
      if (selectedCount && selectedCount === groupCounts.get(group.id)) groups.push({ ...group });
    }
    const wholeGroupIds = new Set(groups.map((group) => group.id));
    for (const tab of tabs) {
      if (tab.groupId && !wholeGroupIds.has(tab.groupId)) tab.groupId = null;
      this.detachTabEvents(tab);
      if (tab.viewAttached) safeCall(this.container, 'removeChildView', tab.view);
      tab.viewAttached = false;
      tab.viewState = 'detached';
      tab.detached = true;
      this.tabs.delete(tab.id);
    }
    for (const group of groups) this.groups.delete(group.id);
    const activeWasMoved = selected.has(snapshot.activeTabId);
    if (activeWasMoved) {
      let nextId = null;
      for (let index = activeIndex + 1; index < entries.length; index += 1) {
        if (!selected.has(entries[index][0])) {
          nextId = entries[index][0];
          break;
        }
      }
      if (!nextId) {
        for (let index = activeIndex - 1; index >= 0; index -= 1) {
          if (!selected.has(entries[index][0])) {
            nextId = entries[index][0];
            break;
          }
        }
      }
      this._activeTabId = nextId || null;
    }
    if (this._activeTabId && this.tabs.has(this._activeTabId)) {
      for (const tab of this.tabs.values()) if (selected.has(tab.id)) tab.selected = false;
      this.tabs.get(this._activeTabId).selected = true;
      this._selectionAnchorId = this._activeTabId;
    } else {
      this._activeTabId = null;
      this._selectionAnchorId = null;
      for (const tab of this.tabs.values()) tab.selected = false;
    }
    this.enforceInvariants();
    return {
      tabs,
      groups,
      activeTabId: activeWasMoved ? snapshot.activeTabId : tabs[0]?.id || null,
      sourceSnapshot: snapshot,
    };
  }

  canAcceptTransferredTabs(tabs = []) {
    if (!Array.isArray(tabs) || !tabs.length) return false;
    return tabs.every((tab) => tab && !tab.destroyed && !this.tabs.has(tab.id)
      && Boolean(tab.privateMode) === this.privateMode
      && (!tab.sessionPartition || tab.sessionPartition === this.sessionPartition)
      && !safeCall(tab.view?.webContents, 'isDestroyed'));
  }

  setTransferActive(id) {
    const tab = this.tabs.get(id);
    if (!tab) return false;
    const previous = this.getActive();
    if (previous && previous !== tab && !previous.destroyed) previous.lastActiveAt = isoNow(this.now);
    this._activeTabId = id;
    this._selectionAnchorId = id;
    for (const item of this.tabs.values()) {
      const selected = item.id === id;
      if (item.selected !== selected) item.selected = selected;
    }
    this.visiblePage = pageForTab(tab);
    this.hideAllViews();
    if (this.visiblePage === 'browser' && !this.overlayVisible && !this.viewsSuppressed) {
      this.attachTabView(tab);
      this.updateViewBounds();
      safeCall(tab.view, 'setVisible', true);
    } else if (!this.viewsSuppressed) this.onFocusShell();
    return true;
  }

  insertTransferredTabs({ tabs = [], groups = [], insertionIndex = 0, activeTabId = null } = {}) {
    if (this.failTransferAttach || !this.canAcceptTransferredTabs(tabs)) throw new Error('TRANSFER_TARGET_REJECTED');
    const moved = tabs.slice();
    const groupIds = new Map();
    const incomingGroupIds = new Set(groups.map((group) => group.id));
    for (const group of groups) {
      let id = group.id;
      while (this.groups.has(id) || groupIds.has(id)) id = this.idFactory();
      groupIds.set(group.id, id);
      this.groups.set(id, { ...group, id, ownerWindowId: this.ownerId, order: this.groups.size });
    }
    for (const tab of moved) {
      tab.ownerId = this.ownerId;
      tab.ownerWindowId = this.ownerId;
      tab.sessionPartition = this.sessionPartition;
      tab.privateMode = this.privateMode;
      tab.groupId = groupIds.get(tab.groupId) || (incomingGroupIds.has(tab.groupId) ? tab.groupId : null);
      tab.detached = false;
      tab.viewAttached = false;
      tab.viewState = 'parked';
      tab.destroyed = false;
      tab.lastViewBounds = null;
      if (tab.view) this.attachTabEvents(tab);
    }
    const existing = [...this.tabs.values()];
    const pinned = existing.filter((tab) => tab.pinned);
    const normal = existing.filter((tab) => !tab.pinned);
    const movedPinned = moved.filter((tab) => tab.pinned);
    const movedNormal = moved.filter((tab) => !tab.pinned);
    const numericIndex = Number.isInteger(insertionIndex) ? insertionIndex : existing.length;
    const pinnedIndex = Math.min(pinned.length, Math.max(0, numericIndex));
    const normalIndex = Math.min(normal.length, Math.max(0, numericIndex - pinned.length));
    pinned.splice(pinnedIndex, 0, ...movedPinned);
    normal.splice(normalIndex, 0, ...movedNormal);
    this.tabs = new Map([...pinned, ...normal].map((tab) => [tab.id, tab]));
    const targetActive = activeTabId && this.tabs.has(activeTabId) ? activeTabId : moved[0]?.id;
    if (targetActive) this.setTransferActive(targetActive);
    else this.enforceInvariants();
    return true;
  }

  removeTransferredTabs(tabIds = []) {
    for (const id of tabIds) {
      const tab = this.tabs.get(id);
      if (!tab) continue;
      this.detachTabEvents(tab);
      if (tab.viewAttached) safeCall(this.container, 'removeChildView', tab.view);
      tab.viewAttached = false;
      tab.viewState = 'detached';
      tab.detached = true;
      this.tabs.delete(id);
    }
    const usedGroupIds = new Set();
    for (const tab of this.tabs.values()) if (tab.groupId) usedGroupIds.add(tab.groupId);
    for (const id of this.groups.keys()) if (!usedGroupIds.has(id)) this.groups.delete(id);
    if (this._activeTabId && !this.tabs.has(this._activeTabId)) this._activeTabId = this.tabs.keys().next().value || null;
    this.enforceInvariants();
    return true;
  }

  detachTab(id) {
    const tab = this.tabs.get(id);
    if (!tab) return null;
    this.detachTabEvents(tab);
    if (tab.viewAttached) safeCall(this.container, 'removeChildView', tab.view);
    tab.viewAttached = false;
    tab.viewState = 'detached';
    tab.lastViewBounds = null;
    this.tabs.delete(id);
    if (this._activeTabId === id) this._activeTabId = this.tabs.keys().next().value || null;
    this.notify();
    return { ...tab, detached: true };
  }

  attachDetachedTab(tab, activate = true) {
    if (!tab || tab.destroyed || this.tabs.has(tab.id)) return false;
    if (Boolean(tab.privateMode) !== this.privateMode) return false;
    if (tab.sessionPartition && tab.sessionPartition !== this.sessionPartition) return false;
    tab.ownerId = this.ownerId;
    tab.ownerWindowId = this.ownerId;
    tab.sessionPartition = this.sessionPartition;
    tab.detached = false;
    tab.viewAttached = false;
    tab.viewState = 'parked';
    tab.lastViewBounds = null;
    if (tab.view) this.attachTabEvents(tab);
    this.tabs.set(tab.id, tab);
    if (activate) this.activateTab(tab.id);
    else this.notify();
    return true;
  }

  setLayout(layout) {
    if (!['horizontal', 'vertical'].includes(layout) || layout === this.tabLayout) return false;
    this.tabLayout = layout;
    this.layoutRevision += 1;
    const tab = this.getActive();
    if (tab && this.visiblePage === 'browser' && !this.overlayVisible) this.hideAllViews();
    this.notify();
    return true;
  }
}

module.exports = {
  CONTENT_CORNER_RADIUS,
  GROUP_COLORS,
  MAX_GROUP_TITLE_LENGTH,
  TabController,
  WATCHDOG_HANG_TIMEOUT_MS,
  ZOOM_FACTORS,
  buildErrorPageHtml,
  inputKey,
  keyboardShortcut,
  primaryModifierPressed,
  zoomActionForInput,
};
