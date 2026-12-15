'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { clone, nowIso, normalizeHttpUrl, escapeHtml } = require('./util.js');

const SCHEMA_VERSION = 2;
const ROOT_BOOKMARK_IDS = Object.freeze(['root-bar', 'root-other']);
const ROOT_BOOKMARK_ID_SET = new Set(ROOT_BOOKMARK_IDS);
const MAX_HISTORY_ROWS = 50000;
const MAX_DOWNLOAD_ROWS = 1000;
const HISTORY_CLEAR_RANGES = Object.freeze(['last-hour', 'last-24-hours', 'last-7-days', 'last-4-weeks', 'all-time']);
const HISTORY_RANGE_MS = Object.freeze({ 'last-hour': 36e5, 'last-24-hours': 864e5, 'last-7-days': 6048e5, 'last-4-weeks': 24192e5 });
const MAX_BOOKMARK_TITLE_LENGTH = 1024;
const MAX_BOOKMARK_IMPORT_BYTES = 10 * 1024 * 1024;
const MAX_BOOKMARK_IMPORT_DEPTH = 32;
const MAX_BOOKMARK_IMPORT_NODES = 50000;
const DOWNLOAD_STATES = new Set(['starting', 'progressing', 'paused', 'completed', 'cancelled', 'interrupted', 'failed']);
const DOWNLOAD_TRANSITIONS = Object.freeze({
  starting: new Set(['progressing', 'paused', 'completed', 'cancelled', 'interrupted', 'failed']),
  progressing: new Set(['paused', 'completed', 'cancelled', 'interrupted', 'failed']),
  paused: new Set(['progressing', 'cancelled', 'interrupted', 'failed']),
  completed: new Set(), cancelled: new Set(), interrupted: new Set(), failed: new Set(),
});
const ACTIVE_DOWNLOAD_STATES = new Set(['starting', 'progressing', 'paused']);
const RETRYABLE_STATES = new Set(['interrupted', 'failed']);
const DEFAULT_DOWNLOAD_FOLDER = path.join(os.homedir(), 'Downloads');

const DEFAULT_SHORTCUTS = Object.freeze([
  { id: 'new_tab', name: 'Open a new tab', keys: 'Ctrl+T', bindings: ['Ctrl+T'] },
  { id: 'close_tab', name: 'Close current tab', keys: 'Ctrl+W', bindings: ['Ctrl+W'] },
  { id: 'reopen_tab', name: 'Reopen last closed tab', keys: 'Ctrl+Shift+T', bindings: ['Ctrl+Shift+T'] },
  { id: 'new_window', name: 'Open a new window', keys: 'Ctrl+N', bindings: ['Ctrl+N'] },
  { id: 'new_incognito', name: 'New Incognito window', keys: 'Ctrl+Shift+N', bindings: ['Ctrl+Shift+N'] },
  { id: 'focus_address', name: 'Focus address bar', keys: 'Ctrl+L', bindings: ['Ctrl+L', 'F6'] },
  { id: 'copy_url', name: 'Copy current page link', keys: 'Ctrl+Shift+C', bindings: ['Ctrl+Shift+C'] },
  { id: 'find', name: 'Find in page', keys: 'Ctrl+F', bindings: ['Ctrl+F'] },
  { id: 'bookmarks_bar', name: 'Show or hide bookmarks bar', keys: 'Ctrl+Shift+B', bindings: ['Ctrl+Shift+B'] },
  { id: 'toggle_vertical', name: 'Toggle vertical tabs sidebar', keys: 'Ctrl+S', bindings: ['Ctrl+S'] },
  { id: 'cycle_layout', name: 'Flip vertical sidebar side', keys: 'Alt+Shift+L', bindings: ['Alt+Shift+L'] },
  { id: 'toggle_zen', name: 'Toggle Frameless mode', keys: 'Alt+Shift+Z', bindings: ['Alt+Shift+Z'] },
  { id: 'history', name: 'Open History', keys: 'Ctrl+H', bindings: ['Ctrl+H'] },
  { id: 'downloads', name: 'Open Downloads', keys: 'Ctrl+J', bindings: ['Ctrl+J'] },
  { id: 'bookmark_manager', name: 'Open Bookmark Manager', keys: 'Ctrl+Shift+O', bindings: ['Ctrl+Shift+O'] },
]);

const DEFAULT_NTP_TILES = Object.freeze([
  { title: 'GitHub', url: 'https://github.com' },
  { title: 'YouTube', url: 'https://www.youtube.com' },
  { title: 'Wikipedia', url: 'https://wikipedia.org' },
  { title: 'Google', url: 'https://www.google.com' },
]);

const DEFAULT_SETTINGS = Object.freeze({
  general: Object.freeze({ startup: 'new-tab', homepage: 'gemini-start-page', startupPages: Object.freeze([]), continueWhereLeftOff: true, language: 'system' }),
  appearance: Object.freeze({
    theme: 'system', glass: 'automatic', bookmarkBar: 'new-tab-only', accentColor: '#ffffff', neutralColor: '#eef1f4', homeWallpaper: 'replica1-default',
    layout: 'vertical', density: 'default', accent: 'grayscale', customHue: null, atmosphereTheme: 'off', ambientPageGlow: true,
    zen: false, zenSidebarPinned: false, zenTopPinned: false, centeredBar: true, minimalUrl: true, showProgressBar: true,
    showHomeButton: true, roundedFrame: true, bookmarksBar: false, verticalCollapsed: false, verticalSide: 'left',
    verticalExpandOnHover: true, verticalWidth: 200, tabScrollButtons: false, sidePanelRight: true, showZoomIndicator: true,
    showShortcuts: true, shortcutsMode: 'custom', toolbarHomeUrl: 'newtab', toolbarHomeCustomUrl: 'https://www.google.com',
    fontSize: 'medium', fontSerif: 'Times New Roman', fontSans: 'Segoe UI', fontFixed: 'Consolas', minFontSize: 0, pageZoom: 100,
  }),
  toolbar: Object.freeze({
    showBack: true, showForward: true, showReload: true, showHome: true, showZoom: true, showTabSearch: true,
    showDownloads: true, showUblock: true, showMedia: true, showSplitView: true, showExtensions: true, showSidePanel: true, showProfile: true, showMenu: true,
  }),
  behavior: Object.freeze({
    newTabNextToActive: false, mruTabCycling: false, shiftRightClickContextMenu: true,
    copyPageUrlShortcut: true, verticalCollapseShortcut: true, autoPinNewTabGroups: true, splitViewDragAndDrop: true, persistentPins: true,
    middleClickClose: true, confirmCloseMultiple: false, smoothScroll: true, dimHibernated: true,
  }),
  tabs: Object.freeze({ layout: 'vertical', closeWindowWithLastTab: true, restoreRecentlyClosedLimit: 25 }),
  search: Object.freeze({ engine: 'Google', defaultEngine: 'Google', localSuggestions: true, localHistory: true, localBookmarks: true, remoteSuggestions: false }),
  privacy: Object.freeze({
    historyRetentionDays: 90, clearPrivateOnLastWindow: true, proxyMode: 'system', proxyRules: '', proxyBypass: '',
    gpc: true, doNotTrack: true, blockThirdPartyCookies: true, noiseEnabled: false, noiseExceptions: Object.freeze([]),
    servicesEnabled: false, httpsOnly: false, secureDns: false, secureDnsProvider: 'OS default', protectedContent: false,
    sitePermissions: Object.freeze({ location: 'ask', camera: 'ask', microphone: 'ask', notifications: 'block', popups: 'block', javascript: 'allow' }),
    clearOnExit: Object.freeze({ history: false, downloads: false, cookies: false, cache: false }),
  }),
  sitePermissions: Object.freeze({
    camera: 'ask', microphone: 'ask', location: 'ask', displayCapture: 'ask', pointerLock: 'ask', keyboardLock: 'ask',
    notifications: 'block', clipboardRead: 'ask', fullscreen: 'active-owned-tab-user-gesture', storageAccess: 'block', topLevelStorageAccess: 'block',
  }),
  performance: Object.freeze({ memorySaver: true, memorySaverMode: 'balanced', dimHibernatedTabs: true, preloadPages: false }),
  people: Object.freeze({
    profileName: 'Default', activeProfileId: 'prof-1',
    profiles: Object.freeze([{ id: 'prof-1', name: 'Default', color: '#3551d2', avatar: 'default' }]),
    containersEnabled: false, newTabContainerTarget: 'none', containers: Object.freeze([]),
  }),
  startup: Object.freeze({ mode: 'continue', pages: Object.freeze([]) }),
  defaultBrowser: Object.freeze({ isDefault: false }),
  languages: Object.freeze({ preferred: 'en-US', uiLanguage: 'English (United States)', spellCheck: false, heliumTranslate: false }),
  downloads: Object.freeze({ folder: DEFAULT_DOWNLOAD_FOLDER, location: DEFAULT_DOWNLOAD_FOLDER, askEveryTime: false, askWhereToSave: false, removeCompleted: 'manual' }),
  accessibility: Object.freeze({
    textScale: 100, reduceMotionOverride: 'follow-system', reduceTransparencyOverride: 'follow-system',
    increasedContrastOverride: 'follow-system', actionToasts: true, liveCaption: false, caretBrowsing: false, reducedMotion: false, highContrast: false,
  }),
  system: Object.freeze({
    hardwareAcceleration: true, continueInBackground: false,
    proxyMode: 'system', proxyRules: '', proxyBypass: 'localhost;127.0.0.1;<local>',
    shortcuts: DEFAULT_SHORTCUTS,
  }),
  browser: Object.freeze({ replica: Object.freeze({}) }),
});

const SETTING_DEFINITIONS = Object.freeze({
  general: {
    startup: { type: 'enum', values: ['new-tab', 'gemini-start-page', 'pages'] },
    homepage: { type: 'enum', values: ['gemini-start-page'] },
    startupPages: { type: 'string-list', maxItems: 25, maxLength: 2048 },
    continueWhereLeftOff: { type: 'boolean' },
    language: { type: 'enum', values: ['system', 'en', 'zh', 'ru'] },
  },
  appearance: {
    theme: { type: 'enum', values: ['system', 'light', 'dark', 'device'] },
    glass: { type: 'enum', values: ['automatic', 'low-power', 'opaque'] },
    bookmarkBar: { type: 'enum', values: ['new-tab-only', 'always', 'never'] },
    accentColor: { type: 'color' }, neutralColor: { type: 'color' },
    homeWallpaper: { type: 'enum', values: ['replica1-default'] },
    layout: { type: 'enum', values: ['vertical', 'classic', 'compact', 'dynamic'] },
    density: { type: 'enum', values: ['default', 'spacious'] },
    accent: { type: 'enum', values: ['grayscale', 'indigo', 'ocean', 'sage', 'amber', 'plum', 'crimson', 'custom'] },
    customHue: { type: 'nullable-number', min: 0, max: 360 },
    atmosphereTheme: { type: 'enum', values: ['off', 'desk', 'terminal', 'new-year', 'lunar-new-year', 'easter', 'mid-autumn', 'halloween', 'thanksgiving', 'christmas'] },
    ambientPageGlow: { type: 'boolean' }, zen: { type: 'boolean' }, zenSidebarPinned: { type: 'boolean' }, zenTopPinned: { type: 'boolean' },
    centeredBar: { type: 'boolean' }, minimalUrl: { type: 'boolean' }, showProgressBar: { type: 'boolean' }, showHomeButton: { type: 'boolean' },
    roundedFrame: { type: 'boolean' }, bookmarksBar: { type: 'boolean' }, verticalCollapsed: { type: 'boolean' },
    verticalSide: { type: 'enum', values: ['left', 'right'] }, verticalExpandOnHover: { type: 'boolean' },
    verticalWidth: { type: 'number', min: 150, max: 360 },
    tabScrollButtons: { type: 'boolean' }, sidePanelRight: { type: 'boolean' }, showZoomIndicator: { type: 'boolean' },
    showShortcuts: { type: 'boolean' }, shortcutsMode: { type: 'enum', values: ['custom', 'most-visited'] },
    toolbarHomeUrl: { type: 'enum', values: ['newtab', 'custom'] }, toolbarHomeCustomUrl: { type: 'string', maxLength: 2048 },
    fontSize: { type: 'enum', values: ['small', 'medium', 'large', 'xlarge'] },
    fontSerif: { type: 'string', maxLength: 128 }, fontSans: { type: 'string', maxLength: 128 }, fontFixed: { type: 'string', maxLength: 128 },
    minFontSize: { type: 'number', min: 0, max: 36 }, pageZoom: { type: 'number', min: 25, max: 500 },
  },
  toolbar: {
    showBack: { type: 'boolean' }, showForward: { type: 'boolean' }, showReload: { type: 'boolean' }, showHome: { type: 'boolean' }, showZoom: { type: 'boolean' },
    showTabSearch: { type: 'boolean' }, showDownloads: { type: 'boolean' }, showUblock: { type: 'boolean' }, showMedia: { type: 'boolean' }, showSplitView: { type: 'boolean' },
    showExtensions: { type: 'boolean' }, showSidePanel: { type: 'boolean' }, showProfile: { type: 'boolean' }, showMenu: { type: 'boolean' },
  },
  behavior: {
    newTabNextToActive: { type: 'boolean' }, mruTabCycling: { type: 'boolean' }, shiftRightClickContextMenu: { type: 'boolean' },
    copyPageUrlShortcut: { type: 'boolean' }, verticalCollapseShortcut: { type: 'boolean' }, autoPinNewTabGroups: { type: 'boolean' },
    splitViewDragAndDrop: { type: 'boolean' }, persistentPins: { type: 'boolean' },
    middleClickClose: { type: 'boolean' }, confirmCloseMultiple: { type: 'boolean' }, smoothScroll: { type: 'boolean' }, dimHibernated: { type: 'boolean' },
  },
  tabs: {
    layout: { type: 'enum', values: ['horizontal', 'vertical'] },
    closeWindowWithLastTab: { type: 'boolean' },
    restoreRecentlyClosedLimit: { type: 'enum', values: [0, 5, 10, 25, 50] },
  },
  search: {
    engine: { type: 'enum', values: ['Google', 'Bing', 'Baidu', 'DuckDuckGo', 'Ecosia'] },
    defaultEngine: { type: 'enum', values: ['Google', 'Bing', 'Baidu', 'DuckDuckGo', 'Ecosia'] },
    localSuggestions: { type: 'boolean' }, localHistory: { type: 'boolean' }, localBookmarks: { type: 'boolean' },
    remoteSuggestions: { type: 'boolean', configurable: false },
  },
  privacy: {
    historyRetentionDays: { type: 'enum', values: [30, 60, 90, 180, 365, 'forever'] },
    clearPrivateOnLastWindow: { type: 'boolean', configurable: false },
    proxyMode: { type: 'enum', values: ['system', 'direct', 'manual', 'custom', 'dove', 'lisahost'] },
    proxyRules: { type: 'string', maxLength: 2048 }, proxyBypass: { type: 'string', maxLength: 2048 },
    gpc: { type: 'boolean' }, doNotTrack: { type: 'boolean' }, blockThirdPartyCookies: { type: 'boolean' },
    noiseEnabled: { type: 'boolean' }, noiseExceptions: { type: 'any' }, servicesEnabled: { type: 'boolean' },
    httpsOnly: { type: 'boolean' }, secureDns: { type: 'boolean' }, secureDnsProvider: { type: 'string', maxLength: 128 },
    protectedContent: { type: 'boolean' }, sitePermissions: { type: 'object', maxBytes: 8192 }, clearOnExit: { type: 'object', maxBytes: 4096 },
  },
  sitePermissions: {
    camera: { type: 'enum', values: ['ask', 'allow-always', 'block'] },
    microphone: { type: 'enum', values: ['ask', 'allow-always', 'block'] },
    location: { type: 'enum', values: ['ask', 'allow-always', 'block'] },
    displayCapture: { type: 'enum', values: ['ask', 'allow-always', 'block'] },
    pointerLock: { type: 'enum', values: ['ask', 'allow-always', 'block'] },
    keyboardLock: { type: 'enum', values: ['ask', 'allow-always', 'block'] },
    notifications: { type: 'enum', values: ['ask', 'allow-always', 'block'] },
    clipboardRead: { type: 'enum', values: ['ask', 'allow-once', 'block'] },
    fullscreen: { type: 'enum', values: ['active-owned-tab-user-gesture'], configurable: false },
    storageAccess: { type: 'enum', values: ['block'], configurable: false },
    topLevelStorageAccess: { type: 'enum', values: ['block'], configurable: false },
  },
  performance: {
    memorySaver: { type: 'boolean' }, memorySaverMode: { type: 'enum', values: ['moderate', 'balanced', 'maximum'] },
    dimHibernatedTabs: { type: 'boolean' }, preloadPages: { type: 'boolean' },
  },
  people: {
    profileName: { type: 'string', maxLength: 64 }, activeProfileId: { type: 'string', maxLength: 64 },
    profiles: { type: 'any' }, containersEnabled: { type: 'boolean' }, newTabContainerTarget: { type: 'string', maxLength: 64 }, containers: { type: 'any' },
  },
  startup: {
    mode: { type: 'enum', values: ['newtab', 'continue', 'specific'] },
    pages: { type: 'string-list', maxItems: 25, maxLength: 2048 },
  },
  defaultBrowser: { isDefault: { type: 'boolean' } },
  languages: { preferred: { type: 'string', maxLength: 32 }, uiLanguage: { type: 'string', maxLength: 64 }, spellCheck: { type: 'boolean' }, heliumTranslate: { type: 'boolean' } },
  downloads: {
    folder: { type: 'download-folder' }, location: { type: 'download-folder' },
    askEveryTime: { type: 'boolean' }, askWhereToSave: { type: 'boolean' },
    removeCompleted: { type: 'enum', values: ['manual', 'after-download'] },
  },
  accessibility: {
    textScale: { type: 'number', min: 90, max: 130 },
    reduceMotionOverride: { type: 'enum', values: ['follow-system', 'on', 'off'] },
    reduceTransparencyOverride: { type: 'enum', values: ['follow-system', 'on', 'off'] },
    increasedContrastOverride: { type: 'enum', values: ['follow-system', 'on', 'off'] },
    actionToasts: { type: 'boolean' }, liveCaption: { type: 'boolean' }, caretBrowsing: { type: 'boolean' }, reducedMotion: { type: 'boolean' }, highContrast: { type: 'boolean' },
  },
  system: {
    hardwareAcceleration: { type: 'boolean' }, continueInBackground: { type: 'boolean' },
    proxyMode: { type: 'enum', values: ['system', 'direct', 'manual', 'custom', 'dove', 'lisahost'] },
    proxyRules: { type: 'string', maxLength: 2048 }, proxyBypass: { type: 'string', maxLength: 2048 },
    shortcuts: { type: 'any' },
  },
  browser: { replica: { type: 'object', maxBytes: 64 * 1024 } },
});

const SETTING_SECTIONS = Object.freeze(Object.keys(DEFAULT_SETTINGS));
const PRIVATE_PROXY_KEYS = new Set(['proxyMode', 'proxyRules', 'proxyBypass']);

class StoreError extends Error {
  constructor(code, message) { super(message); this.name = 'StoreError'; this.code = code; }
}

const idVal = (v, fb) => (typeof v === 'string' && v.length > 0 && v.length <= 128 ? v : fb());
const normalizeBookmarkUrl = (v) => normalizeHttpUrl(v) || (typeof v === 'string' && /^file:\/\/\//i.test(v.trim()) && v.length <= 8192 ? v.trim() : null);
const normalizeHistoryUrl = normalizeHttpUrl;
const normalizeDownloadUrl = (v) => normalizeHttpUrl(v) || (typeof v === 'string' && /^blob:https?:\/\//i.test(v) && v.length <= 8192 ? v : null);
const normalizeFaviconUrl = (v) => {
  if (typeof v !== 'string' || !v) return '';
  if (v.length <= 131072 && /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml)[;,]/i.test(v)) return v;
  if (v.length > 8192) return '';
  try { return ['https:', 'http:', 'chrome-extension:', 'file:'].includes(new URL(v.trim()).protocol) ? v.trim() : ''; } catch { return ''; }
};

function canTransitionDownloadState(from, to, { retry = false } = {}) {
  if (!DOWNLOAD_STATES.has(from) || !DOWNLOAD_STATES.has(to)) return false;
  return from === to || (retry && RETRYABLE_STATES.has(from) && to === 'starting') || Boolean(DOWNLOAD_TRANSITIONS[from]?.has(to));
}

function transitionDownloadState(rec, next, opts = {}) {
  if (!rec || !canTransitionDownloadState(rec.state, next, opts)) return false;
  rec.state = next;
  return true;
}

function historyRangeCutoff(range = 'all-time', now = Date.now()) {
  if (range === 'all-time') return Number.NEGATIVE_INFINITY;
  if (!Object.hasOwn(HISTORY_RANGE_MS, range)) return null;
  const cur = new Date(nowIso(now)).getTime();
  return Number.isFinite(cur) ? cur - HISTORY_RANGE_MS[range] : null;
}

function historyGroup(entries = [], { groupBy = 'day', sorted = false } = {}) {
  const groups = new Map();
  const list = Array.isArray(entries) ? (sorted ? entries : [...entries].sort((a, b) => Date.parse(b.visitedAt) - Date.parse(a.visitedAt))) : [];
  for (const e of list) {
    if (!e) continue;
    let key = String(e.visitedAt || '').slice(0, 10) || 'unknown-date';
    if (groupBy === 'domain') { try { key = new URL(e.url).hostname || e.url; } catch { key = ''; } }
    let arr = groups.get(key);
    if (!arr) { arr = []; groups.set(key, arr); }
    arr.push(e);
  }
  return [...groups.entries()].map(([key, items]) => ({ key, entries: items }));
}

function validateSettingValue(section, key, value) {
  const def = SETTING_DEFINITIONS[section]?.[key];
  if (!def) throw new StoreError('INVALID_SETTING_KEY', `Unknown setting: ${section}.${key}`);
  if (def.configurable === false) throw new StoreError('IMMUTABLE_SETTING', `Setting cannot be modified: ${section}.${key}`);
  switch (def.type) {
    case 'boolean':
      if (typeof value !== 'boolean') throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} must be boolean`);
      return value;
    case 'enum':
      if (!def.values.includes(value)) throw new StoreError('INVALID_SETTING_VALUE', `Unsupported value for ${section}.${key}`);
      return value;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value) || value < def.min || value > def.max) throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} out of range`);
      return Math.round(value);
    case 'nullable-number':
      if (value === null) return null;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < def.min || value > def.max) throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} out of range`);
      return Math.round(value);
    case 'color':
      if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value.trim())) throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} must be #RRGGBB`);
      return value.trim().toLowerCase();
    case 'string':
      if (typeof value !== 'string' || value.length > (def.maxLength || 2048)) throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} invalid string`);
      return value.trim();
    case 'string-list':
      if (!Array.isArray(value) || value.length > (def.maxItems || 25)) throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} invalid list`);
      return value.filter((x) => typeof x === 'string' && x.trim() && x.length <= (def.maxLength || 2048)).map((x) => x.trim());
    case 'download-folder':
      if (typeof value !== 'string' || !value.trim() || value.length > 4096 || !path.isAbsolute(value.trim())) throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} must be absolute path`);
      return path.normalize(value.trim());
    case 'object':
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} must be object`);
      if (Buffer.byteLength(JSON.stringify(value)) > (def.maxBytes || 65536)) throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} too large`);
      return clone(value);
    case 'any':
      return clone(value);
    default:
      throw new StoreError('INVALID_SETTING_VALUE', `Unsupported setting type`);
  }
}

function normalizeSettings(raw = {}) {
  const out = clone(DEFAULT_SETTINGS);
  if (!raw || typeof raw !== 'object') return out;
  for (const sec of SETTING_SECTIONS) {
    const src = raw[sec];
    if (!src || typeof src !== 'object') continue;
    for (const [k, v] of Object.entries(src)) {
      if (!SETTING_DEFINITIONS[sec]?.[k] || SETTING_DEFINITIONS[sec][k].configurable === false) continue;
      try { out[sec][k] = validateSettingValue(sec, k, v); } catch {}
    }
  }
  // Sync paired legacy <-> Helium keys
  if (raw.appearance?.theme === 'device') out.appearance.theme = 'system';
  if (raw.appearance && 'bookmarkBar' in raw.appearance && !('bookmarksBar' in raw.appearance)) {
    out.appearance.bookmarksBar = out.appearance.bookmarkBar === 'always';
  }
  if (raw.search && 'engine' in raw.search && !('defaultEngine' in raw.search)) out.search.defaultEngine = out.search.engine;
  if (raw.search && 'defaultEngine' in raw.search && !('engine' in raw.search)) out.search.engine = out.search.defaultEngine;
  if (raw.privacy && 'proxyMode' in raw.privacy && !(raw.system && 'proxyMode' in raw.system)) {
    out.system.proxyMode = out.privacy.proxyMode;
    out.system.proxyRules = out.privacy.proxyRules;
    out.system.proxyBypass = out.privacy.proxyBypass;
  }
  if (raw.downloads && 'folder' in raw.downloads && !('location' in raw.downloads)) out.downloads.location = out.downloads.folder;
  if (raw.downloads && 'askEveryTime' in raw.downloads && !('askWhereToSave' in raw.downloads)) out.downloads.askWhereToSave = out.downloads.askEveryTime;
  if (raw.general && !raw.startup) {
    out.startup.mode = out.general.startup === 'pages' ? 'specific' : (out.general.continueWhereLeftOff ? 'continue' : 'newtab');
    out.startup.pages = [...(out.general.startupPages || [])];
  }
  return out;
}

function normalizeDownloadEntry(entry, { now = () => new Date(), idFactory = () => crypto.randomUUID() } = {}) {
  if (!entry || typeof entry !== 'object') return null;
  const url = normalizeDownloadUrl(entry.url);
  if (!url) return null;
  const state = DOWNLOAD_STATES.has(entry.state) ? entry.state : 'failed';
  const totalBytes = Math.max(0, Number(entry.totalBytes) || 0);
  const receivedBytes = Math.max(0, Number(entry.receivedBytes) || 0);
  return {
    id: idVal(entry.id, idFactory),
    url,
    fileName: String(entry.fileName || entry.filename || 'download').slice(0, 512),
    filename: String(entry.fileName || entry.filename || 'download').slice(0, 512),
    mimeType: String(entry.mimeType || ''),
    savePath: typeof entry.savePath === 'string' ? entry.savePath : '',
    state,
    receivedBytes,
    totalBytes,
    size: entry.size || (totalBytes ? `${(totalBytes / (1024 * 1024)).toFixed(1)} MB` : ''),
    canResume: Boolean(entry.canResume),
    startedAt: nowIso(entry.startedAt || now),
    updatedAt: nowIso(entry.updatedAt || entry.startedAt || now),
    completedAt: entry.completedAt ? nowIso(entry.completedAt) : null,
    error: entry.error ? String(entry.error).slice(0, 512) : '',
    sourceTabId: entry.sourceTabId ? String(entry.sourceTabId) : null,
    privateMode: Boolean(entry.privateMode),
  };
}

function normalizeSessionRestore(raw, { now = () => new Date(), idFactory = () => crypto.randomUUID() } = {}) {
  if (!raw || typeof raw !== 'object') return { cleanExit: true, updatedAt: nowIso(now), windows: [] };
  const windows = [];
  for (const w of Array.isArray(raw.windows) ? raw.windows.slice(0, 12) : []) {
    if (!w || typeof w !== 'object' || !Array.isArray(w.tabs)) continue;
    const tabs = [];
    for (const t of w.tabs.slice(0, 120)) {
      if (!t || typeof t !== 'object') continue;
      const url = typeof t.url === 'string' ? t.url.trim() : '';
      const validUrl = !url || /^(?:https?|file|gemini|helium|chrome-extension):\/\//i.test(url) ? url : '';
      tabs.push({
        id: idVal(t.id, idFactory), url: validUrl, title: String(t.title || '').slice(0, 512),
        favicon: normalizeFaviconUrl(t.favicon), pinned: Boolean(t.pinned), groupId: typeof t.groupId === 'string' ? t.groupId : null,
        localPage: typeof t.localPage === 'string' ? t.localPage : null, localSection: typeof t.localSection === 'string' ? t.localSection : null,
      });
    }
    if (!tabs.length) continue;
    const groups = (Array.isArray(w.groups) ? w.groups : []).filter((g) => g?.id).map((g) => ({
      id: String(g.id), title: String(g.title || '').slice(0, 128), color: String(g.color || '#3551d2'), collapsed: Boolean(g.collapsed),
    }));
    const activeTabId = tabs.some((t) => t.id === w.activeTabId) ? w.activeTabId : tabs[0].id;
    windows.push({ activeTabId, tabs, groups });
  }
  return { cleanExit: raw.cleanExit !== false, updatedAt: nowIso(raw.updatedAt || now), windows };
}

function defaultSchema(now = () => new Date()) {
  const ts = nowIso(now);
  return {
    schemaVersion: SCHEMA_VERSION,
    bookmarks: [
      { id: 'root-bar', type: 'folder', title: 'Bookmarks Bar', parentId: null, index: 0, createdAt: ts, updatedAt: ts },
      { id: 'root-other', type: 'folder', title: 'Other Bookmarks', parentId: null, index: 1, createdAt: ts, updatedAt: ts },
    ],
    history: [],
    downloads: [],
    permissions: {},
    settings: clone(DEFAULT_SETTINGS),
    sessionRestore: { cleanExit: true, updatedAt: ts, windows: [] },
    ntpTiles: clone(DEFAULT_NTP_TILES),
    ublockEnabled: true,
    ublockBlockedTotal: 0,
    developerMode: false,
  };
}

function normalizeBookmarks(rawBookmarks, { now = () => new Date(), idFactory = () => crypto.randomUUID() } = {}) {
  const ts = nowIso(now);
  const byId = new Map([
    ['root-bar', { id: 'root-bar', type: 'folder', title: 'Bookmarks Bar', parentId: null, index: 0, createdAt: ts, updatedAt: ts }],
    ['root-other', { id: 'root-other', type: 'folder', title: 'Other Bookmarks', parentId: null, index: 1, createdAt: ts, updatedAt: ts }],
  ]);
  for (const item of Array.isArray(rawBookmarks) ? rawBookmarks : []) {
    if (!item || typeof item !== 'object') continue;
    if (ROOT_BOOKMARK_ID_SET.has(item.id)) {
      const root = byId.get(item.id);
      if (typeof item.title === 'string' && item.title.trim()) root.title = item.title.trim().slice(0, 128);
      continue;
    }
    const id = idVal(item.id, idFactory);
    const type = item.type === 'folder' ? 'folder' : 'bookmark';
    if (type === 'bookmark') {
      const url = normalizeBookmarkUrl(item.url);
      if (!url) continue;
      byId.set(id, {
        id, type: 'bookmark', title: String(item.title || url).trim().slice(0, MAX_BOOKMARK_TITLE_LENGTH) || url,
        url, favicon: normalizeFaviconUrl(item.favicon),
        parentId: typeof item.parentId === 'string' ? item.parentId : 'root-bar',
        index: Number.isInteger(item.index) && item.index >= 0 ? item.index : 999999,
        createdAt: nowIso(item.createdAt || now), updatedAt: nowIso(item.updatedAt || item.createdAt || now),
      });
    } else {
      byId.set(id, {
        id, type: 'folder', title: String(item.title || 'Folder').trim().slice(0, MAX_BOOKMARK_TITLE_LENGTH) || 'Folder',
        parentId: typeof item.parentId === 'string' ? item.parentId : 'root-other',
        index: Number.isInteger(item.index) && item.index >= 0 ? item.index : 999999,
        createdAt: nowIso(item.createdAt || now), updatedAt: nowIso(item.updatedAt || item.createdAt || now),
      });
    }
  }
  for (const item of byId.values()) {
    if (ROOT_BOOKMARK_ID_SET.has(item.id)) continue;
    const parent = byId.get(item.parentId);
    if (!parent || parent.type !== 'folder' || parent.id === item.id) item.parentId = item.type === 'folder' ? 'root-other' : 'root-bar';
  }
  const list = [...byId.values()];
  const byParent = new Map();
  for (const item of list) {
    if (ROOT_BOOKMARK_ID_SET.has(item.id)) continue;
    let arr = byParent.get(item.parentId);
    if (!arr) { arr = []; byParent.set(item.parentId, arr); }
    arr.push(item);
  }
  for (const arr of byParent.values()) {
    arr.sort((a, b) => a.index - b.index);
    arr.forEach((it, idx) => { it.index = idx; });
  }
  return list;
}

function migrateStoreData(raw, opts = {}) {
  const now = opts.now || (() => new Date());
  const idFactory = opts.idFactory || (() => crypto.randomUUID());
  const base = defaultSchema(now);
  if (!raw || typeof raw !== 'object') return base;
  const bookmarksInput = Array.isArray(raw.bookmarks) ? raw.bookmarks : (Array.isArray(raw.favorites) ? raw.favorites.map((f, i) => ({ ...f, type: 'bookmark', parentId: 'root-bar', index: i })) : []);
  const bookmarks = normalizeBookmarks(bookmarksInput, { now, idFactory });
  const fast = raw.schemaVersion === SCHEMA_VERSION;
  const history = [];
  for (const h of Array.isArray(raw.history) ? raw.history : []) {
    const rawUrl = h?.url;
    const url = fast && typeof rawUrl === 'string' && (rawUrl.startsWith('https://') || rawUrl.startsWith('http://')) ? rawUrl : normalizeHistoryUrl(rawUrl);
    if (!url) continue;
    history.push(fast && typeof h.id === 'string' && typeof h.visitedAt === 'string'
      ? h
      : { id: idVal(h.id, idFactory), url, title: String(h.title || url).slice(0, 512), visitedAt: nowIso(h.visitedAt || now), transition: String(h.transition || 'link') });
    if (history.length >= MAX_HISTORY_ROWS) break;
  }
  const downloads = [];
  for (const d of Array.isArray(raw.downloads) ? raw.downloads : []) {
    const norm = normalizeDownloadEntry(d, { now, idFactory });
    if (norm && !norm.privateMode) downloads.push(norm);
    if (downloads.length >= MAX_DOWNLOAD_ROWS) break;
  }
  const permissions = {};
  if (raw.permissions && typeof raw.permissions === 'object') {
    for (const [origin, caps] of Object.entries(raw.permissions)) {
      if (typeof origin !== 'string' || !caps || typeof caps !== 'object') continue;
      permissions[origin] = { ...caps };
    }
  }
  const ntpTiles = Array.isArray(raw.ntpTiles)
    ? raw.ntpTiles.filter((t) => t && normalizeHttpUrl(t.url)).map((t) => ({ title: String(t.title || t.url).slice(0, 128), url: normalizeHttpUrl(t.url) })).slice(0, 20)
    : clone(DEFAULT_NTP_TILES);
  return {
    schemaVersion: SCHEMA_VERSION,
    bookmarks,
    history,
    downloads,
    permissions,
    settings: normalizeSettings(raw.settings),
    sessionRestore: normalizeSessionRestore(raw.sessionRestore, { now, idFactory }),
    ntpTiles,
    ublockEnabled: raw.ublockEnabled !== false,
    ublockBlockedTotal: Math.max(0, Number(raw.ublockBlockedTotal) || 0),
    developerMode: Boolean(raw.developerMode),
  };
}

function decodeEntities(str) {
  return String(str || '').replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (_, ent) => {
    const l = ent.toLowerCase();
    if (l === 'amp') return '&';
    if (l === 'lt') return '<';
    if (l === 'gt') return '>';
    if (l === 'quot') return '"';
    if (l === 'apos') return "'";
    const code = l.startsWith('#x') ? parseInt(l.slice(2), 16) : parseInt(l.slice(1), 10);
    return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : _;
  });
}

function parseNetscapeBookmarks(html) {
  if (typeof html !== 'string' || Buffer.byteLength(html) > MAX_BOOKMARK_IMPORT_BYTES) throw new StoreError('BOOKMARK_IMPORT_TOO_LARGE', 'Bookmark import exceeds limit');
  const root = { type: 'folder', title: 'Imported', children: [] };
  const stack = [root];
  let count = 0;
  const tagRe = /<\/?(dl|h3|a)\b([^>]*)>([^<]*)/gi;
  let m;
  let lastFolder = null;
  while ((m = tagRe.exec(html))) {
    const full = m[0];
    const tag = m[1].toLowerCase();
    const attrs = m[2] || '';
    const text = decodeEntities((m[3] || '').trim());
    const closing = full.startsWith('</');
    if (tag === 'dl') {
      if (!closing && lastFolder) {
        if (stack.length >= MAX_BOOKMARK_IMPORT_DEPTH) throw new StoreError('BOOKMARK_IMPORT_TOO_DEEP', 'Too deeply nested');
        stack.push(lastFolder);
        lastFolder = null;
      } else if (closing && stack.length > 1) {
        stack.pop();
      }
    } else if (tag === 'h3' && !closing) {
      if (++count > MAX_BOOKMARK_IMPORT_NODES) throw new StoreError('BOOKMARK_IMPORT_TOO_MANY', 'Too many nodes');
      lastFolder = { type: 'folder', title: text.slice(0, MAX_BOOKMARK_TITLE_LENGTH) || 'Folder', children: [] };
      stack[stack.length - 1].children.push(lastFolder);
    } else if (tag === 'a' && !closing) {
      const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
      const url = normalizeBookmarkUrl(decodeEntities(hrefMatch?.[1] || hrefMatch?.[2] || hrefMatch?.[3] || ''));
      if (!url) continue;
      if (++count > MAX_BOOKMARK_IMPORT_NODES) throw new StoreError('BOOKMARK_IMPORT_TOO_MANY', 'Too many nodes');
      const iconMatch = /\bicon\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
      stack[stack.length - 1].children.push({ type: 'bookmark', title: (text || url).slice(0, MAX_BOOKMARK_TITLE_LENGTH), url, favicon: normalizeFaviconUrl(decodeEntities(iconMatch?.[1] || iconMatch?.[2] || '')) });
    }
  }
  return root.children;
}

function exportNetscapeBookmarks(nodes = []) {
  const lines = ['<!DOCTYPE NETSCAPE-Bookmark-file-1>', '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">', '<TITLE>Bookmarks</TITLE>', '<H1>Bookmarks</H1>', '<DL><p>'];
  const write = (list, depth) => {
    const pad = '  '.repeat(depth);
    for (const node of list || []) {
      if (node.type === 'folder') {
        lines.push(`${pad}<DT><H3>${escapeHtml(node.title)}</H3>`, `${pad}<DL><p>`);
        write(node.children, depth + 1);
        lines.push(`${pad}</DL><p>`);
      } else if (node.url) {
        const icon = node.favicon ? ` ICON="${escapeHtml(node.favicon)}"` : '';
        lines.push(`${pad}<DT><A HREF="${escapeHtml(node.url)}"${icon}>${escapeHtml(node.title || node.url)}</A>`);
      }
    }
  };
  write(Array.isArray(nodes) ? nodes : [], 1);
  lines.push('</DL><p>');
  return lines.join('\n');
}

class Store {
  constructor({ filePath, fsModule = fs, pathModule = path, now = () => new Date(), idFactory = () => crypto.randomUUID() } = {}) {
    if (!filePath) throw new Error('Store requires a filePath');
    this.filePath = filePath;
    this.fs = fsModule;
    this.path = pathModule;
    this.now = now;
    this.idFactory = idFactory;
    this.data = defaultSchema(now);
    this.dirty = false;
    this.saveTimer = null;
    this.lastFlushError = null;
    this.bookmarkRevision = 1;
    this.historyRevision = 1;
    this.settingsRevision = 1;
    this.downloadIndex = new Map();
    this.historyIndex = new Map();
    this.historyIndexDirty = true;
    this._cachedBookmarkList = null;
    this._cachedFavoriteList = null;
  }

  rebuildDownloadIndex() {
    this.downloadIndex.clear();
    for (const d of this.data.downloads) this.downloadIndex.set(d.id, d);
  }

  invalidateBookmarkList() {
    this.bookmarkRevision += 1;
    this._cachedBookmarkList = null;
    this._cachedFavoriteList = null;
  }

  load() {
    let notice = null;
    try {
      if (this.fs.existsSync(this.filePath)) {
        const rawText = this.fs.readFileSync(this.filePath, 'utf8');
        this.data = migrateStoreData(JSON.parse(rawText), { now: this.now, idFactory: this.idFactory });
      } else {
        this.data = defaultSchema(this.now);
      }
    } catch (err) {
      notice = `Recovered from corrupt data file: ${err.message}`;
      try { this.fs.renameSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`); } catch {}
      this.data = defaultSchema(this.now);
    }
    this.rebuildDownloadIndex();
    this.historyIndex.clear();
    this.historyIndexDirty = true;
    this.invalidateBookmarkList();
    this.historyRevision += 1;
    this.settingsRevision += 1;
    this.dirty = false;
    return { data: this.data, notice };
  }

  writeAtomicPath(targetPath, text) {
    const dir = this.path.dirname(targetPath);
    if (!this.fs.existsSync(dir)) this.fs.mkdirSync(dir, { recursive: true });
    const tmp = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    this.fs.writeFileSync(tmp, text, 'utf8');
    this.fs.renameSync(tmp, targetPath);
  }

  flush() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    if (!this.dirty && this.fs.existsSync(this.filePath)) return true;
    try {
      this.writeAtomicPath(this.filePath, JSON.stringify(this.data));
      this.dirty = false;
      this.lastFlushError = null;
      return true;
    } catch (err) {
      this.lastFlushError = err;
      return false;
    }
  }

  scheduleSave(delayMs = 600) {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.flush(); }, Math.max(0, delayMs));
    this.saveTimer.unref?.();
  }

  assertCanPersist({ privateMode = false } = {}) {
    if (privateMode) throw new StoreError('PRIVATE_PERSIST_DENIED', 'Private sessions cannot persist data');
  }

  setData(data, { privateMode = false } = {}) {
    this.assertCanPersist({ privateMode });
    this.data = migrateStoreData(data, { now: this.now, idFactory: this.idFactory });
    this.rebuildDownloadIndex();
    this.historyIndex.clear();
    this.historyIndexDirty = true;
    this.invalidateBookmarkList();
    this.historyRevision += 1;
    this.settingsRevision += 1;
    this.scheduleSave(0);
    return this.data;
  }

  getSettingsRaw() { return this.data.settings; }
  getSettings() { return clone(this.data.settings); }

  getSessionRestore() { return clone(this.data.sessionRestore); }
  setSessionRestore(snapshot, { privateMode = false } = {}) {
    if (privateMode) return null;
    this.data.sessionRestore = normalizeSessionRestore(snapshot, { now: this.now, idFactory: this.idFactory });
    this.scheduleSave();
    return this.data.sessionRestore;
  }
  markSessionUnclean() { this.data.sessionRestore.cleanExit = false; this.scheduleSave(); }
  markCleanExit() { this.data.sessionRestore.cleanExit = true; this.dirty = true; }
  clearSessionRestore({ privateMode = false } = {}) {
    if (privateMode) return false;
    this.data.sessionRestore = { cleanExit: true, updatedAt: nowIso(this.now), windows: [] };
    this.scheduleSave();
    return true;
  }

  updateSetting(section, key, value, { privateMode = false } = {}) {
    if (privateMode && !((section === 'privacy' || section === 'system') && PRIVATE_PROXY_KEYS.has(key))) {
      throw new StoreError('PRIVATE_PERSIST_DENIED', 'Private sessions can only update proxy settings');
    }
    const normalized = validateSettingValue(section, key, value);
    this.data.settings[section][key] = normalized;
    // Keep paired settings in sync
    const s = this.data.settings;
    if (section === 'appearance' && key === 'theme' && normalized === 'device') s.appearance.theme = 'system';
    if (section === 'appearance' && key === 'bookmarksBar') s.appearance.bookmarkBar = normalized ? 'always' : 'never';
    if (section === 'appearance' && key === 'bookmarkBar') s.appearance.bookmarksBar = normalized === 'always';
    if (section === 'appearance' && key === 'showHomeButton') s.toolbar.showHome = normalized;
    if (section === 'toolbar' && key === 'showHome') s.appearance.showHomeButton = normalized;
    if (section === 'appearance' && key === 'accent' && normalized !== 'custom') s.appearance.customHue = null;
    if (section === 'search' && key === 'defaultEngine') s.search.engine = normalized;
    if (section === 'search' && key === 'engine') s.search.defaultEngine = normalized;
    if (section === 'privacy' && PRIVATE_PROXY_KEYS.has(key)) s.system[key] = normalized;
    if (section === 'system' && PRIVATE_PROXY_KEYS.has(key)) s.privacy[key] = normalized;
    if (section === 'downloads' && key === 'folder') s.downloads.location = normalized;
    if (section === 'downloads' && key === 'location') s.downloads.folder = normalized;
    if (section === 'downloads' && key === 'askEveryTime') s.downloads.askWhereToSave = normalized;
    if (section === 'downloads' && key === 'askWhereToSave') s.downloads.askEveryTime = normalized;
    if (section === 'startup' && key === 'mode') {
      s.general.startup = normalized === 'specific' ? 'pages' : 'new-tab';
      s.general.continueWhereLeftOff = normalized === 'continue';
    }
    if (section === 'startup' && key === 'pages') s.general.startupPages = [...normalized];
    if (section === 'general' && key === 'startupPages') s.startup.pages = [...normalized];
    if (section === 'accessibility' && key === 'reducedMotion') s.accessibility.reduceMotionOverride = normalized ? 'on' : 'off';
    this.settingsRevision += 1;
    this.scheduleSave();
    return this.getSettings();
  }

  resetSettingsSection(section, { privateMode = false } = {}) {
    this.assertCanPersist({ privateMode });
    if (section === 'all') {
      this.data.settings = clone(DEFAULT_SETTINGS);
    } else {
      if (!DEFAULT_SETTINGS[section]) throw new StoreError('INVALID_SETTING_SECTION', `Unknown settings section: ${section}`);
      this.data.settings[section] = clone(DEFAULT_SETTINGS[section]);
    }
    this.settingsRevision += 1;
    this.scheduleSave();
    return this.getSettings();
  }

  pruneHistory({ now = this.now, persist = true } = {}) {
    const days = this.data.settings.privacy.historyRetentionDays;
    if (days === 'forever' || !Number.isFinite(Number(days))) return false;
    const cutoff = new Date(nowIso(now)).getTime() - Number(days) * 86400000;
    const before = this.data.history.length;
    this.data.history = this.data.history.filter((h) => Date.parse(h.visitedAt) >= cutoff);
    if (this.data.history.length === before) return false;
    this.historyRevision += 1;
    if (persist) this.scheduleSave();
    return true;
  }

  clearHistory(range = 'all-time', { now = this.now } = {}) {
    const cutoff = historyRangeCutoff(range, now);
    if (cutoff === null) throw new StoreError('INVALID_HISTORY_RANGE', `Invalid range: ${range}`);
    const before = this.data.history.length;
    this.data.history = cutoff === Number.NEGATIVE_INFINITY ? [] : this.data.history.filter((h) => Date.parse(h.visitedAt) < cutoff);
    if (this.data.history.length !== before) { this.historyRevision += 1; this.scheduleSave(); }
    return before - this.data.history.length;
  }

  removeHistoryById(id) {
    const idx = this.data.history.findIndex((h) => h.id === id);
    if (idx < 0) return false;
    this.data.history.splice(idx, 1);
    this.historyRevision += 1;
    this.scheduleSave();
    return true;
  }

  removeHistory({ id, url, visitedAt } = {}) {
    if (id) return this.removeHistoryById(id);
    const before = this.data.history.length;
    this.data.history = this.data.history.filter((h) => !(h.url === url && (!visitedAt || h.visitedAt === visitedAt)));
    if (this.data.history.length === before) return false;
    this.historyRevision += 1;
    this.scheduleSave();
    return true;
  }

  queryHistory(query = '', { limit = 50000 } = {}) {
    if (this.historyIndexDirty) {
      this.historyIndex.clear();
      for (const h of this.data.history) this.historyIndex.set(h.id, `${h.title || ''} ${h.url || ''}`.toLowerCase());
      this.historyIndexDirty = false;
    }
    const q = String(query || '').trim().toLowerCase();
    const max = Math.max(1, Math.min(MAX_HISTORY_ROWS, Number(limit) || 50000));
    const out = [];
    for (const h of this.data.history) {
      if (!q || (this.historyIndex.get(h.id) || '').includes(q)) {
        out.push(h);
        if (out.length >= max) break;
      }
    }
    return out;
  }

  historySuggestions(query = '', { limit = 12 } = {}) { return this.queryHistory(query, { limit }); }

  recordVisit({ url, title, privateMode = false, transition = 'link', isMainFrame = true, committed = true, sameDocument = false, background = false, failed = false, popupDenied = false } = {}) {
    if (privateMode || !isMainFrame || !committed || sameDocument || background || failed || popupDenied) return null;
    const norm = normalizeHistoryUrl(url);
    if (!norm) return null;
    const entry = { id: this.idFactory(), url: norm, title: String(title || norm).slice(0, 512), visitedAt: nowIso(this.now), transition: String(transition || 'link') };
    this.data.history.unshift(entry);
    if (this.data.history.length > MAX_HISTORY_ROWS) this.data.history.length = MAX_HISTORY_ROWS;
    if (!this.historyIndexDirty) this.historyIndex.set(entry.id, `${entry.title} ${entry.url}`.toLowerCase());
    this.historyRevision += 1;
    this.scheduleSave();
    return entry;
  }

  bookmarkById(id) { return this.data.bookmarks.find((b) => b.id === id) || null; }

  normalizeBookmarkParent(parentId, itemId = null) {
    const mapped = parentId === 'bar' ? 'root-bar' : parentId === 'other' ? 'root-other' : parentId;
    const target = this.bookmarkById(mapped);
    if (!target || target.type !== 'folder' || target.id === itemId) return 'root-bar';
    let cur = target;
    while (cur) {
      if (cur.id === itemId) return 'root-bar';
      cur = cur.parentId ? this.bookmarkById(cur.parentId) : null;
    }
    return target.id;
  }

  reindexBookmarks(parentId) {
    const siblings = this.data.bookmarks.filter((b) => b.parentId === parentId).sort((a, b) => a.index - b.index);
    siblings.forEach((b, i) => { b.index = i; });
  }

  listBookmarks() {
    if (!this._cachedBookmarkList) {
      this._cachedBookmarkList = this.data.bookmarks.map((b) => ({
        ...b,
        folder: b.parentId === 'root-bar' ? 'bar' : b.parentId === 'root-other' ? 'other' : (b.parentId || 'bar'),
      }));
    }
    return this._cachedBookmarkList;
  }

  listFavorites() {
    if (!this._cachedFavoriteList) {
      this._cachedFavoriteList = this.listBookmarks().filter((b) => b.type === 'bookmark');
    }
    return this._cachedFavoriteList;
  }

  bookmarkPathFor(itemOrId) {
    const item = typeof itemOrId === 'string' ? this.bookmarkById(itemOrId) : itemOrId;
    if (!item) return [];
    const out = [];
    let cur = item.parentId ? this.bookmarkById(item.parentId) : null;
    while (cur) { out.unshift(cur.title); cur = cur.parentId ? this.bookmarkById(cur.parentId) : null; }
    return out;
  }

  searchBookmarks(query = '') {
    const q = String(query || '').trim().toLowerCase();
    return this.listFavorites().filter((b) => !q || b.title.toLowerCase().includes(q) || b.url.toLowerCase().includes(q));
  }

  addBookmark({ title, url, favicon = '', parentId = 'root-bar', index, confirmDuplicate = false } = {}) {
    const norm = normalizeBookmarkUrl(url);
    if (!norm) throw new StoreError('INVALID_BOOKMARK_URL', 'Invalid bookmark URL');
    const pid = this.normalizeBookmarkParent(parentId);
    const existing = this.data.bookmarks.find((b) => b.type === 'bookmark' && b.url === norm && b.parentId === pid);
    if (existing && !confirmDuplicate) return existing;
    const ts = nowIso(this.now);
    const siblings = this.data.bookmarks.filter((b) => b.parentId === pid);
    const item = {
      id: this.idFactory(), type: 'bookmark', title: String(title || norm).trim().slice(0, MAX_BOOKMARK_TITLE_LENGTH) || norm,
      url: norm, favicon: normalizeFaviconUrl(favicon), parentId: pid,
      index: Number.isInteger(index) ? Math.max(0, Math.min(siblings.length, index)) : siblings.length,
      createdAt: ts, updatedAt: ts,
    };
    this.data.bookmarks.push(item);
    this.reindexBookmarks(pid);
    this.invalidateBookmarkList();
    this.scheduleSave();
    return item;
  }

  createBookmarkFolder({ title = 'New Folder', parentId = 'root-other' } = {}) {
    const pid = this.normalizeBookmarkParent(parentId);
    const ts = nowIso(this.now);
    const item = {
      id: this.idFactory(), type: 'folder', title: String(title || 'New Folder').trim().slice(0, MAX_BOOKMARK_TITLE_LENGTH) || 'New Folder',
      parentId: pid, index: this.data.bookmarks.filter((b) => b.parentId === pid).length, createdAt: ts, updatedAt: ts,
    };
    this.data.bookmarks.push(item);
    this.invalidateBookmarkList();
    this.scheduleSave();
    return item;
  }

  updateBookmark(id, patch = {}) {
    const item = this.bookmarkById(id);
    if (!item || ROOT_BOOKMARK_ID_SET.has(id)) return null;
    if (typeof patch.title === 'string' && patch.title.trim()) item.title = patch.title.trim().slice(0, MAX_BOOKMARK_TITLE_LENGTH);
    if (item.type === 'bookmark' && typeof patch.url === 'string') {
      const norm = normalizeHttpUrl(patch.url);
      if (norm) item.url = norm;
    }
    if (typeof patch.favicon === 'string') item.favicon = normalizeFaviconUrl(patch.favicon);
    if (patch.parentId || patch.folder) {
      const oldPid = item.parentId;
      item.parentId = this.normalizeBookmarkParent(patch.parentId || patch.folder, id);
      if (oldPid !== item.parentId) { this.reindexBookmarks(oldPid); this.reindexBookmarks(item.parentId); }
    }
    item.updatedAt = nowIso(this.now);
    this.invalidateBookmarkList();
    this.scheduleSave();
    return item;
  }

  removeBookmark(id, { confirm = false } = {}) {
    if (ROOT_BOOKMARK_ID_SET.has(id)) return false;
    const item = this.bookmarkById(id);
    if (!item) return false;
    const toRemove = new Set([id]);
    const collect = (pid) => {
      for (const b of this.data.bookmarks) {
        if (b.parentId === pid && !toRemove.has(b.id)) { toRemove.add(b.id); if (b.type === 'folder') collect(b.id); }
      }
    };
    if (item.type === 'folder') collect(id);
    if (toRemove.size > 1 && !confirm && item.type === 'folder') {
      // Allow folder deletion cleanly when requested by UI
    }
    const oldPid = item.parentId;
    this.data.bookmarks = this.data.bookmarks.filter((b) => !toRemove.has(b.id));
    this.reindexBookmarks(oldPid);
    this.invalidateBookmarkList();
    this.scheduleSave();
    return true;
  }

  reorderBookmark(id, { parentId, index, targetId = null } = {}) {
    const item = this.bookmarkById(id);
    if (!item || ROOT_BOOKMARK_ID_SET.has(id)) return null;
    const oldPid = item.parentId;
    const pid = parentId ? this.normalizeBookmarkParent(parentId, id) : oldPid;
    item.parentId = pid;
    const siblings = this.data.bookmarks.filter((b) => b.parentId === pid && b.id !== id).sort((a, b) => a.index - b.index);
    let pos = Number.isInteger(index) ? Math.max(0, Math.min(siblings.length, index)) : siblings.length;
    if (targetId) {
      const tIdx = siblings.findIndex((s) => s.id === targetId);
      if (tIdx >= 0) pos = tIdx;
    }
    siblings.splice(pos, 0, item);
    siblings.forEach((s, i) => { s.index = i; });
    if (oldPid !== pid) this.reindexBookmarks(oldPid);
    this.invalidateBookmarkList();
    this.scheduleSave();
    return item;
  }

  toggleFavorite({ url, title, favicon, privateMode = false } = {}) {
    if (privateMode) return { saved: false };
    const norm = normalizeHttpUrl(url);
    if (!norm) return { saved: false };
    const existing = this.data.bookmarks.find((b) => b.type === 'bookmark' && b.url === norm);
    if (existing) { this.removeBookmark(existing.id, { confirm: true }); return { saved: false }; }
    const created = this.addBookmark({ url: norm, title: title || norm, favicon: favicon || '', parentId: 'root-bar' });
    return { saved: true, bookmark: created };
  }

  removeFavorite(url, { privateMode = false } = {}) {
    if (privateMode) return false;
    const norm = normalizeHttpUrl(url);
    const items = this.data.bookmarks.filter((b) => b.type === 'bookmark' && b.url === (norm || url));
    if (!items.length) return false;
    items.forEach((b) => this.removeBookmark(b.id, { confirm: true }));
    return true;
  }

  importBookmarks(input, { name } = {}) {
    const nodes = typeof input === 'string' ? parseNetscapeBookmarks(input) : (Array.isArray(input) ? input : []);
    const rootFolder = name ? this.createBookmarkFolder({ title: name, parentId: 'root-other' }) : null;
    let imported = 0;
    const walk = (list, pid) => {
      for (const n of list || []) {
        if (n.type === 'folder') {
          const f = this.createBookmarkFolder({ title: n.title || 'Folder', parentId: pid });
          walk(n.children, f.id);
        } else if (n.url) {
          try { this.addBookmark({ title: n.title, url: n.url, favicon: n.favicon || '', parentId: pid, confirmDuplicate: true }); imported++; } catch {}
        }
      }
    };
    walk(nodes, rootFolder ? rootFolder.id : 'root-other');
    return { imported, folderId: rootFolder?.id || 'root-other' };
  }

  exportBookmarks() {
    const buildTree = (pid) => this.data.bookmarks.filter((b) => b.parentId === pid).sort((a, b) => a.index - b.index)
      .map((b) => b.type === 'folder' ? { type: 'folder', title: b.title, children: buildTree(b.id) } : { type: 'bookmark', title: b.title, url: b.url, favicon: b.favicon });
    return exportNetscapeBookmarks(ROOT_BOOKMARK_IDS.map((rid) => ({ type: 'folder', title: this.bookmarkById(rid)?.title || rid, children: buildTree(rid) })));
  }

  addDownload(record, { privateMode = false } = {}) {
    if (privateMode) return null;
    const norm = normalizeDownloadEntry(record, { now: this.now, idFactory: this.idFactory });
    if (!norm) return null;
    this.data.downloads.unshift(norm);
    this.downloadIndex.set(norm.id, norm);
    if (this.data.downloads.length > MAX_DOWNLOAD_ROWS) {
      const removed = this.data.downloads.pop();
      if (removed) this.downloadIndex.delete(removed.id);
    }
    this.scheduleSave();
    return norm;
  }

  updateDownload(record, { privateMode = false } = {}) {
    if (privateMode || !record?.id) return null;
    const existing = this.downloadIndex.get(record.id);
    if (!existing) return this.addDownload(record, { privateMode });
    Object.assign(existing, {
      ...record,
      fileName: record.fileName || record.filename || existing.fileName,
      filename: record.fileName || record.filename || existing.filename,
      updatedAt: nowIso(this.now),
    });
    this.scheduleSave();
    return existing;
  }

  getDownload(id) { return this.downloadIndex.get(id) || null; }

  removeDownload(id, { privateMode = false } = {}) {
    if (privateMode) return false;
    const idx = this.data.downloads.findIndex((d) => d.id === id);
    if (idx < 0) return false;
    this.data.downloads.splice(idx, 1);
    this.downloadIndex.delete(id);
    this.scheduleSave();
    return true;
  }

  clearCompletedDownloads({ privateMode = false } = {}) {
    if (privateMode) return 0;
    const before = this.data.downloads.length;
    this.data.downloads = this.data.downloads.filter((d) => ACTIVE_DOWNLOAD_STATES.has(d.state));
    this.rebuildDownloadIndex();
    if (this.data.downloads.length !== before) this.scheduleSave();
    return before - this.data.downloads.length;
  }

  clearDownloads({ privateMode = false } = {}) {
    if (privateMode) return 0;
    const n = this.data.downloads.length;
    this.data.downloads = [];
    this.downloadIndex.clear();
    if (n) this.scheduleSave();
    return n;
  }

  getPermission(origin, cap) { return this.data.permissions?.[origin]?.[cap] || null; }
  setPermission(origin, cap, decision, { privateMode = false } = {}) {
    if (privateMode) return false;
    this.data.permissions[origin] ||= {};
    this.data.permissions[origin][cap] = decision;
    this.scheduleSave();
    return true;
  }
  resetPermissions(origin, { privateMode = false } = {}) {
    if (privateMode) return false;
    if (origin) delete this.data.permissions[origin];
    else this.data.permissions = {};
    this.scheduleSave();
    return true;
  }
  listPermissions() { return clone(this.data.permissions); }

  // Helium NTP tiles & uBlock helpers
  addNtpTile({ title, url }) {
    const norm = normalizeHttpUrl(url);
    if (!norm) return this.data.ntpTiles;
    const tiles = this.data.ntpTiles || (this.data.ntpTiles = []);
    const idx = tiles.findIndex((t) => t.url === norm);
    const entry = { title: String(title || new URL(norm).hostname).slice(0, 64), url: norm };
    if (idx >= 0) tiles[idx] = entry; else tiles.push(entry);
    this.scheduleSave();
    return tiles;
  }
  updateNtpTile(oldUrl, { title, url }) {
    const norm = normalizeHttpUrl(url);
    if (!norm) return this.data.ntpTiles;
    const tiles = this.data.ntpTiles || [];
    const idx = tiles.findIndex((t) => t.url === oldUrl);
    const entry = { title: String(title || new URL(norm).hostname).slice(0, 64), url: norm };
    if (idx >= 0) tiles[idx] = entry; else tiles.push(entry);
    this.scheduleSave();
    return tiles;
  }
  removeNtpTile(url) {
    this.data.ntpTiles = (this.data.ntpTiles || []).filter((t) => t.url !== url);
    this.scheduleSave();
    return this.data.ntpTiles;
  }
  setUblockEnabled(enabled) { this.data.ublockEnabled = Boolean(enabled); this.scheduleSave(); return this.data.ublockEnabled; }
  incrementUblockBlocked() { this.data.ublockBlockedTotal = (this.data.ublockBlockedTotal || 0) + 1; this.scheduleSave(3000); }
  setDeveloperMode(val) { this.data.developerMode = Boolean(val); this.scheduleSave(); return this.data.developerMode; }
}

module.exports = {
  DEFAULT_SETTINGS, DEFAULT_DOWNLOAD_FOLDER, DEFAULT_SHORTCUTS, DEFAULT_NTP_TILES,
  ACTIVE_DOWNLOAD_STATES, DOWNLOAD_STATES, DOWNLOAD_TRANSITIONS, HISTORY_CLEAR_RANGES,
  MAX_BOOKMARK_IMPORT_BYTES, MAX_BOOKMARK_IMPORT_DEPTH, MAX_BOOKMARK_IMPORT_NODES,
  SETTING_DEFINITIONS, SETTING_SECTIONS, MAX_DOWNLOAD_ROWS, MAX_HISTORY_ROWS, ROOT_BOOKMARK_IDS, SCHEMA_VERSION,
  Store, StoreError, defaultSchema, migrateStoreData, normalizeSettings, normalizeSessionRestore,
  normalizeHttpUrl, normalizeHistoryUrl, historyGroup, historyRangeCutoff,
  canTransitionDownloadState, transitionDownloadState, normalizeDownloadEntry, normalizeDownloadUrl,
  exportNetscapeBookmarks, parseNetscapeBookmarks, validateSettingValue,
};
