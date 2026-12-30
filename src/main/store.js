'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { clone, nowIso, normalizeHttpUrl, escapeHtml } = require('./util.js');

const SCHEMA_VERSION = 2;
const ROOT_BOOKMARK_IDS = Object.freeze(['root-bar', 'root-other']);
const ROOT_SET = new Set(ROOT_BOOKMARK_IDS);
const MAX_HISTORY_ROWS = 50000, MAX_DOWNLOAD_ROWS = 1000, MAX_BOOKMARK_TITLE_LENGTH = 1024;
const MAX_BOOKMARK_IMPORT_BYTES = 10 * 1024 * 1024, MAX_BOOKMARK_IMPORT_DEPTH = 32, MAX_BOOKMARK_IMPORT_NODES = 50000;
const HISTORY_CLEAR_RANGES = Object.freeze(['last-hour', 'last-24-hours', 'last-7-days', 'last-4-weeks', 'all-time']);
const HISTORY_RANGE_MS = Object.freeze({ 'last-hour': 36e5, 'last-24-hours': 864e5, 'last-7-days': 6048e5, 'last-4-weeks': 24192e5 });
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
const PRIVATE_PROXY_KEYS = new Set(['proxyMode', 'proxyRules', 'proxyBypass']);

const DEFAULT_SHORTCUTS = Object.freeze([
  ['new_tab', 'Open a new tab', 'Ctrl+T'], ['close_tab', 'Close current tab', 'Ctrl+W'], ['reopen_tab', 'Reopen closed tab', 'Ctrl+Shift+T'],
  ['new_window', 'New window', 'Ctrl+N'], ['new_incognito', 'Incognito window', 'Ctrl+Shift+N'], ['focus_address', 'Focus address bar', 'Ctrl+L'],
  ['copy_url', 'Copy page link', 'Ctrl+Shift+C'], ['find', 'Find in page', 'Ctrl+F'], ['bookmarks_bar', 'Toggle bookmarks bar', 'Ctrl+Shift+B'],
  ['toggle_vertical', 'Toggle vertical sidebar', 'Ctrl+S'], ['cycle_layout', 'Flip sidebar side', 'Alt+Shift+L'], ['toggle_zen', 'Toggle Zen mode', 'Alt+Shift+Z'],
  ['history', 'Open History', 'Ctrl+H'], ['downloads', 'Open Downloads', 'Ctrl+J'], ['bookmark_manager', 'Open Bookmarks', 'Ctrl+Shift+O'],
].map(([id, name, keys]) => ({ id, name, keys, bindings: [keys] })));

const DEFAULT_NTP_TILES = Object.freeze([
  { title: 'GitHub', url: 'https://github.com' }, { title: 'YouTube', url: 'https://www.youtube.com' },
  { title: 'Wikipedia', url: 'https://wikipedia.org' }, { title: 'Google', url: 'https://www.google.com' },
]);

const DEFAULT_SETTINGS = Object.freeze({
  general: Object.freeze({ startup: 'new-tab', homepage: 'gemini-start-page', startupPages: Object.freeze([]), continueWhereLeftOff: true, language: 'system' }),
  appearance: Object.freeze({
    theme: 'system', glass: 'automatic', bookmarkBar: 'new-tab-only', accentColor: '#ffffff', neutralColor: '#eef1f4', homeWallpaper: 'replica1-default',
    layout: 'vertical', density: 'default', accent: 'grayscale', customHue: null, atmosphereTheme: 'off', autoHoliday: true, holidayOverrideKey: '', holidayOverrideTheme: '', ambientPageGlow: true,
    zen: false, zenSidebarPinned: false, zenTopPinned: false, centeredBar: true, minimalUrl: true, showProgressBar: true,
    showHomeButton: true, roundedFrame: true, bookmarksBar: false, verticalCollapsed: false, verticalSide: 'left',
    verticalExpandOnHover: true, verticalWidth: 200, tabScrollButtons: false, sidePanelRight: true, showZoomIndicator: true,
    showShortcuts: true, shortcutsMode: 'custom', toolbarHomeUrl: 'newtab', toolbarHomeCustomUrl: 'https://www.google.com',
    fontSize: 'medium', fontSerif: 'Times New Roman', fontSans: 'Inter', fontFixed: 'Consolas', minFontSize: 0, pageZoom: 100,
  }),
  toolbar: Object.freeze({ showBack: true, showForward: true, showReload: true, showHome: true, showZoom: true, showTabSearch: true, showDownloads: true, showUblock: true, showMedia: true, showSplitView: true, showExtensions: true, showSidePanel: true, showProfile: true, showMenu: true }),
  behavior: Object.freeze({ newTabNextToActive: false, mruTabCycling: false, shiftRightClickContextMenu: true, copyPageUrlShortcut: true, verticalCollapseShortcut: true, autoPinNewTabGroups: true, splitViewDragAndDrop: true, persistentPins: true, middleClickClose: true, confirmCloseMultiple: false, smoothScroll: true, dimHibernated: true }),
  tabs: Object.freeze({ layout: 'vertical', closeWindowWithLastTab: true, restoreRecentlyClosedLimit: 25 }),
  search: Object.freeze({ engine: 'Google', defaultEngine: 'Google', localSuggestions: true, localHistory: true, localBookmarks: true, remoteSuggestions: false }),
  privacy: Object.freeze({ historyRetentionDays: 90, clearPrivateOnLastWindow: true, proxyMode: 'system', proxyRules: '', proxyBypass: '', gpc: true, doNotTrack: true, blockThirdPartyCookies: true, adblockExceptions: Object.freeze([]), noiseEnabled: false, noiseExceptions: Object.freeze([]), servicesEnabled: false, servicesOrigin: '', pushServerMode: 'default', customPushServer: '', httpsOnly: false, secureDns: false, secureDnsProvider: 'OS default', protectedContent: false, sitePermissions: Object.freeze({ location: 'ask', camera: 'ask', microphone: 'ask', notifications: 'block', popups: 'block', javascript: 'allow' }), clearOnExit: Object.freeze({ history: false, downloads: false, cookies: false, cache: false }) }),
  sitePermissions: Object.freeze({ camera: 'ask', microphone: 'ask', location: 'ask', displayCapture: 'ask', pointerLock: 'ask', keyboardLock: 'ask', notifications: 'block', clipboardRead: 'ask', fullscreen: 'active-owned-tab-user-gesture', storageAccess: 'block', topLevelStorageAccess: 'block', mediaKeySystem: 'ask', speakerSelection: 'ask', usb: 'ask', hid: 'ask', serial: 'ask' }),
  performance: Object.freeze({ memorySaver: true, memorySaverMode: 'balanced', dimHibernatedTabs: true, preloadPages: false }),
  people: Object.freeze({ profileName: 'Default', activeProfileId: 'prof-1', profiles: Object.freeze([{ id: 'prof-1', name: 'Default', color: '#3551d2', avatar: 'default' }]), containersEnabled: false, newTabContainerTarget: 'none', containers: Object.freeze([]) }),
  startup: Object.freeze({ mode: 'continue', pages: Object.freeze([]) }),
  defaultBrowser: Object.freeze({ isDefault: false }),
  languages: Object.freeze({ preferred: 'en-US', uiLanguage: 'English (United States)', spellCheck: false, heliumTranslate: false }),
  downloads: Object.freeze({ folder: DEFAULT_DOWNLOAD_FOLDER, location: DEFAULT_DOWNLOAD_FOLDER, askEveryTime: false, askWhereToSave: false, removeCompleted: 'manual' }),
  accessibility: Object.freeze({ textScale: 100, reduceMotionOverride: 'follow-system', reduceTransparencyOverride: 'follow-system', increasedContrastOverride: 'follow-system', actionToasts: true, liveCaption: false, caretBrowsing: false, reducedMotion: false, highContrast: false }),
  system: Object.freeze({ hardwareAcceleration: true, continueInBackground: false, proxyMode: 'system', proxyRules: '', proxyBypass: 'localhost;127.0.0.1;<local>', shortcuts: DEFAULT_SHORTCUTS }),
  browser: Object.freeze({ replica: Object.freeze({}) }),
});

const B = { type: 'boolean' }, S = (m = 2048) => ({ type: 'string', maxLength: m }), E = (values, extra = {}) => ({ type: 'enum', values, ...extra }), N = (min, max) => ({ type: 'number', min, max });
const PROXY_MODES = ['system', 'direct', 'manual', 'custom', 'dove', 'lisahost'];
const PERM_VALS = ['ask', 'allow-always', 'block'];
const SETTING_DEFINITIONS = Object.freeze({
  general: { startup: E(['new-tab', 'gemini-start-page', 'pages']), homepage: E(['gemini-start-page']), startupPages: { type: 'string-list', maxItems: 25, maxLength: 2048 }, continueWhereLeftOff: B, language: E(['system', 'en', 'zh', 'ru']) },
  appearance: {
    theme: E(['system', 'light', 'dark', 'device']), glass: E(['automatic', 'low-power', 'opaque']), bookmarkBar: E(['new-tab-only', 'always', 'never']),
    accentColor: { type: 'color' }, neutralColor: { type: 'color' }, homeWallpaper: E(['replica1-default']),
    layout: E(['vertical', 'classic', 'compact', 'dynamic']), density: E(['default', 'spacious']),
    accent: E(['grayscale', 'indigo', 'ocean', 'sage', 'amber', 'plum', 'crimson', 'custom']), customHue: { type: 'nullable-number', min: 0, max: 360 },
    atmosphereTheme: E(['off', 'desk', 'terminal', 'new-year', 'lunar-new-year', 'easter', 'mid-autumn', 'halloween', 'thanksgiving', 'christmas']),
    autoHoliday: B, holidayOverrideKey: S(64), holidayOverrideTheme: S(64),
    ambientPageGlow: B, zen: B, zenSidebarPinned: B, zenTopPinned: B, centeredBar: B, minimalUrl: B, showProgressBar: B, showHomeButton: B,
    roundedFrame: B, bookmarksBar: B, verticalCollapsed: B, verticalSide: E(['left', 'right']), verticalExpandOnHover: B, verticalWidth: N(150, 360),
    tabScrollButtons: B, sidePanelRight: B, showZoomIndicator: B, showShortcuts: B, shortcutsMode: E(['custom', 'most-visited']),
    toolbarHomeUrl: E(['newtab', 'custom']), toolbarHomeCustomUrl: S(), fontSize: E(['small', 'medium', 'large', 'xlarge']),
    fontSerif: S(128), fontSans: S(128), fontFixed: S(128), minFontSize: N(0, 36), pageZoom: N(25, 500),
  },
  toolbar: Object.fromEntries(Object.keys(DEFAULT_SETTINGS.toolbar).map((k) => [k, B])),
  behavior: Object.fromEntries(Object.keys(DEFAULT_SETTINGS.behavior).map((k) => [k, B])),
  tabs: { layout: E(['horizontal', 'vertical']), closeWindowWithLastTab: B, restoreRecentlyClosedLimit: E([0, 5, 10, 25, 50]) },
  search: { engine: E(['Google', 'Bing', 'Baidu', 'DuckDuckGo', 'Ecosia']), defaultEngine: E(['Google', 'Bing', 'Baidu', 'DuckDuckGo', 'Ecosia']), localSuggestions: B, localHistory: B, localBookmarks: B, remoteSuggestions: B },
  privacy: { historyRetentionDays: E([30, 60, 90, 180, 365, 'forever']), clearPrivateOnLastWindow: { type: 'boolean', configurable: false }, proxyMode: E(PROXY_MODES), proxyRules: S(), proxyBypass: S(), gpc: B, doNotTrack: B, blockThirdPartyCookies: B, adblockExceptions: { type: 'any' }, noiseEnabled: B, noiseExceptions: { type: 'any' }, servicesEnabled: B, servicesOrigin: S(256), pushServerMode: S(64), customPushServer: S(256), httpsOnly: B, secureDns: B, secureDnsProvider: S(128), protectedContent: B, sitePermissions: { type: 'object', maxBytes: 8192 }, clearOnExit: { type: 'object', maxBytes: 4096 } },
  sitePermissions: { camera: E(PERM_VALS), microphone: E(PERM_VALS), location: E(PERM_VALS), displayCapture: E(PERM_VALS), pointerLock: E(PERM_VALS), keyboardLock: E(PERM_VALS), notifications: E(PERM_VALS), clipboardRead: E(['ask', 'allow-once', 'block']), fullscreen: E(['active-owned-tab-user-gesture'], { configurable: false }), storageAccess: E(['block'], { configurable: false }), topLevelStorageAccess: E(['block'], { configurable: false }), mediaKeySystem: E(PERM_VALS), speakerSelection: E(PERM_VALS), usb: E(PERM_VALS), hid: E(PERM_VALS), serial: E(PERM_VALS) },
  performance: { memorySaver: B, memorySaverMode: E(['moderate', 'balanced', 'maximum']), dimHibernatedTabs: B, preloadPages: B },
  people: { profileName: S(64), activeProfileId: S(64), profiles: { type: 'any' }, containersEnabled: B, newTabContainerTarget: S(64), containers: { type: 'any' } },
  startup: { mode: E(['newtab', 'continue', 'specific']), pages: { type: 'string-list', maxItems: 25, maxLength: 2048 } },
  defaultBrowser: { isDefault: B },
  languages: { preferred: S(32), uiLanguage: S(64), spellCheck: B, heliumTranslate: B },
  downloads: { folder: { type: 'download-folder' }, location: { type: 'download-folder' }, askEveryTime: B, askWhereToSave: B, removeCompleted: E(['manual', 'after-download']) },
  accessibility: { textScale: N(90, 130), reduceMotionOverride: E(['follow-system', 'on', 'off']), reduceTransparencyOverride: E(['follow-system', 'on', 'off']), increasedContrastOverride: E(['follow-system', 'on', 'off']), actionToasts: B, liveCaption: B, caretBrowsing: B, reducedMotion: B, highContrast: B },
  system: { hardwareAcceleration: B, continueInBackground: B, proxyMode: E(PROXY_MODES), proxyRules: S(), proxyBypass: S(), shortcuts: { type: 'any' } },
  browser: { replica: { type: 'object', maxBytes: 65536 } },
});
const SETTING_SECTIONS = Object.freeze(Object.keys(DEFAULT_SETTINGS));

class StoreError extends Error { constructor(code, message) { super(message); this.name = 'StoreError'; this.code = code; } }

const idVal = (v, fb) => (typeof v === 'string' && v.length > 0 && v.length <= 128 ? v : fb());
const normalizeBookmarkUrl = (v) => normalizeHttpUrl(v) || (typeof v === 'string' && /^file:\/\/\//i.test(v.trim()) && v.length <= 8192 ? v.trim() : null);
const normalizeHistoryUrl = normalizeHttpUrl;
const normalizeDownloadUrl = (v) => {
  if (typeof v !== 'string' || !v.trim()) return null;
  const s = v.trim();
  if (/^https?:\/\//i.test(s)) { try { const u = new URL(s); return ['http:', 'https:'].includes(u.protocol) ? s.slice(0, 65536) : null; } catch { return null; } }
  if (/^blob:https?:\/\//i.test(s) && s.length <= 8192) return s;
  if (/^data:/i.test(s)) { const idx = s.indexOf(','); return idx >= 0 ? s.slice(0, Math.min(idx + 1, 256)) : s.slice(0, 256); }
  return null;
};
const downloadSourceDomain = (url = '') => {
  try {
    const u = new URL(url.startsWith('blob:') ? url.slice(5) : url);
    return u.hostname || '';
  } catch { return ''; }
};
const normalizeFaviconUrl = (v) => {
  if (typeof v !== 'string' || !v) return '';
  if (v.length <= 131072 && /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml)[;,]/i.test(v)) return v;
  if (v.length > 8192) return '';
  try { return ['https:', 'http:', 'chrome-extension:', 'file:'].includes(new URL(v.trim()).protocol) ? v.trim() : ''; } catch { return ''; }
};
const canTransitionDownloadState = (from, to, { retry = false } = {}) => DOWNLOAD_STATES.has(from) && DOWNLOAD_STATES.has(to) && (from === to || (retry && RETRYABLE_STATES.has(from) && to === 'starting') || Boolean(DOWNLOAD_TRANSITIONS[from]?.has(to)));
const transitionDownloadState = (rec, next, opts = {}) => (rec && canTransitionDownloadState(rec.state, next, opts) ? ((rec.state = next), true) : false);
const historyRangeCutoff = (range = 'all-time', now = Date.now()) => (range === 'all-time' ? Number.NEGATIVE_INFINITY : (Object.hasOwn(HISTORY_RANGE_MS, range) ? new Date(nowIso(now)).getTime() - HISTORY_RANGE_MS[range] : null));

function historyGroup(entries = [], { groupBy = 'day', sorted = false } = {}) {
  const groups = new Map(), list = Array.isArray(entries) ? (sorted ? entries : [...entries].sort((a, b) => Date.parse(b.visitedAt) - Date.parse(a.visitedAt))) : [];
  for (const e of list) {
    if (!e) continue;
    let key = String(e.visitedAt || '').slice(0, 10) || 'unknown-date';
    if (groupBy === 'domain') { try { key = new URL(e.url).hostname || e.url; } catch { key = ''; } }
    (groups.get(key) || groups.set(key, []).get(key)).push(e);
  }
  return [...groups.entries()].map(([key, items]) => ({ key, entries: items }));
}

function validateSettingValue(section, key, value) {
  const def = SETTING_DEFINITIONS[section]?.[key];
  if (!def) throw new StoreError('INVALID_SETTING_KEY', `Unknown setting: ${section}.${key}`);
  if (def.configurable === false) throw new StoreError('IMMUTABLE_SETTING', `Immutable: ${section}.${key}`);
  const fail = (m) => { throw new StoreError('INVALID_SETTING_VALUE', m); };
  if (def.type === 'boolean') return typeof value === 'boolean' ? value : fail('boolean');
  if (def.type === 'enum') return def.values.includes(value) ? value : fail('enum');
  if (def.type === 'number') return (typeof value === 'number' && Number.isFinite(value) && value >= def.min && value <= def.max) ? Math.round(value) : fail('number');
  if (def.type === 'nullable-number') return value === null ? null : ((typeof value === 'number' && Number.isFinite(value) && value >= def.min && value <= def.max) ? Math.round(value) : fail('nullable-number'));
  if (def.type === 'color') return (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim())) ? value.trim().toLowerCase() : fail('color');
  if (def.type === 'string') return (typeof value === 'string' && value.length <= (def.maxLength || 2048)) ? value.trim() : fail('string');
  if (def.type === 'string-list') return (Array.isArray(value) && value.length <= (def.maxItems || 25)) ? value.filter((x) => typeof x === 'string' && x.trim() && x.length <= (def.maxLength || 2048)).map((x) => x.trim()) : fail('list');
  if (def.type === 'download-folder') return (typeof value === 'string' && value.trim() && value.length <= 4096 && path.isAbsolute(value.trim())) ? path.normalize(value.trim()) : fail('path');
  if (def.type === 'object') return (value && typeof value === 'object' && !Array.isArray(value) && Buffer.byteLength(JSON.stringify(value)) <= (def.maxBytes || 65536)) ? clone(value) : fail('object');
  if (def.type === 'any') return clone(value);
  return fail('unsupported');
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
  if (raw.appearance?.theme === 'device') out.appearance.theme = 'system';
  if (raw.appearance && 'bookmarkBar' in raw.appearance && !('bookmarksBar' in raw.appearance)) out.appearance.bookmarksBar = out.appearance.bookmarkBar === 'always';
  if (raw.search && 'engine' in raw.search && !('defaultEngine' in raw.search)) out.search.defaultEngine = out.search.engine;
  if (raw.search && 'defaultEngine' in raw.search && !('engine' in raw.search)) out.search.engine = out.search.defaultEngine;
  if (raw.privacy && 'proxyMode' in raw.privacy && !(raw.system && 'proxyMode' in raw.system)) Object.assign(out.system, { proxyMode: out.privacy.proxyMode, proxyRules: out.privacy.proxyRules, proxyBypass: out.privacy.proxyBypass });
  if (raw.downloads && 'folder' in raw.downloads && !('location' in raw.downloads)) out.downloads.location = out.downloads.folder;
  if (raw.downloads && 'askEveryTime' in raw.downloads && !('askWhereToSave' in raw.downloads)) out.downloads.askWhereToSave = out.downloads.askEveryTime;
  if (raw.general && !raw.startup) { out.startup.mode = out.general.startup === 'pages' ? 'specific' : (out.general.continueWhereLeftOff ? 'continue' : 'newtab'); out.startup.pages = [...(out.general.startupPages || [])]; }
  return out;
}

function normalizeDownloadEntry(e, { now = () => new Date(), idFactory = () => crypto.randomUUID() } = {}) {
  if (!e || typeof e !== 'object') return null;
  const url = normalizeDownloadUrl(e.url); if (!url) return null;
  const totalBytes = Math.max(0, Number(e.totalBytes) || 0), receivedBytes = Math.max(0, Number(e.receivedBytes) || 0);
  const name = String(e.fileName || e.filename || 'download').slice(0, 512);
  const savePath = typeof e.savePath === 'string' && e.savePath ? e.savePath : (typeof e.targetPath === 'string' ? e.targetPath : '');
  return {
    id: idVal(e.id, idFactory), url, sourceDomain: e.sourceDomain || downloadSourceDomain(url), fileName: name, filename: name, mimeType: String(e.mimeType || ''),
    savePath, targetPath: savePath, state: DOWNLOAD_STATES.has(e.state) ? e.state : 'failed',
    receivedBytes, totalBytes, size: e.size || (totalBytes ? `${(totalBytes / 1048576).toFixed(1)} MB` : ''),
    canResume: Boolean(e.canResume), startedAt: nowIso(e.startedAt || now), updatedAt: nowIso(e.updatedAt || e.startedAt || now),
    completedAt: e.completedAt ? nowIso(e.completedAt) : null, error: e.error ? String(e.error).slice(0, 512) : '',
    sourceTabId: e.sourceTabId ? String(e.sourceTabId) : null, privateMode: Boolean(e.privateMode),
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
      const u = typeof t.url === 'string' ? t.url.trim() : '';
      const pu = typeof t.pinnedUrl === 'string' ? t.pinnedUrl.trim() : '';
      const pinned = Boolean(t.pinned);
      tabs.push({ id: idVal(t.id, idFactory), url: !u || /^(?:https?|file|gemini|helium|chrome-extension):\/\//i.test(u) ? u : '', title: String(t.title || '').slice(0, 512), favicon: normalizeFaviconUrl(t.favicon), pinned, pinnedUrl: pinned && pu && /^(?:https?|file|gemini|helium|chrome-extension):\/\//i.test(pu) ? pu : '', groupId: pinned ? null : (typeof t.groupId === 'string' ? t.groupId : null), localPage: typeof t.localPage === 'string' ? t.localPage : null, localSection: typeof t.localSection === 'string' ? t.localSection : null });
    }
    if (!tabs.length) continue;
    const groups = (Array.isArray(w.groups) ? w.groups : []).filter((g) => g?.id).map((g) => ({ id: String(g.id), title: String(g.title || '').slice(0, 128), color: String(g.color || '#3551d2'), collapsed: Boolean(g.collapsed) }));
    windows.push({ activeTabId: tabs.some((t) => t.id === w.activeTabId) ? w.activeTabId : tabs[0].id, tabs, groups });
  }
  return { cleanExit: raw.cleanExit !== false, updatedAt: nowIso(raw.updatedAt || now), windows };
}

function defaultSchema(now = () => new Date()) {
  const ts = nowIso(now);
  return {
    schemaVersion: SCHEMA_VERSION,
    bookmarks: [{ id: 'root-bar', type: 'folder', title: 'Bookmarks Bar', parentId: null, index: 0, createdAt: ts, updatedAt: ts }, { id: 'root-other', type: 'folder', title: 'Other Bookmarks', parentId: null, index: 1, createdAt: ts, updatedAt: ts }],
    history: [], downloads: [], permissions: {}, settings: clone(DEFAULT_SETTINGS),
    sessionRestore: { cleanExit: true, updatedAt: ts, windows: [] }, ntpTiles: clone(DEFAULT_NTP_TILES),
    ublockEnabled: true, ublockBlockedTotal: 0, developerMode: false,
  };
}

function normalizeBookmarks(raw, { now = () => new Date(), idFactory = () => crypto.randomUUID() } = {}) {
  const ts = nowIso(now);
  const byId = new Map([
    ['root-bar', { id: 'root-bar', type: 'folder', title: 'Bookmarks Bar', parentId: null, index: 0, createdAt: ts, updatedAt: ts }],
    ['root-other', { id: 'root-other', type: 'folder', title: 'Other Bookmarks', parentId: null, index: 1, createdAt: ts, updatedAt: ts }],
  ]);
  for (const it of Array.isArray(raw) ? raw : []) {
    if (!it || typeof it !== 'object') continue;
    if (ROOT_SET.has(it.id)) { if (typeof it.title === 'string' && it.title.trim()) byId.get(it.id).title = it.title.trim().slice(0, 128); continue; }
    const id = idVal(it.id, idFactory), type = it.type === 'folder' ? 'folder' : 'bookmark';
    const base = { id, type, index: Number.isInteger(it.index) && it.index >= 0 ? it.index : 999999, createdAt: nowIso(it.createdAt || now), updatedAt: nowIso(it.updatedAt || it.createdAt || now) };
    if (type === 'bookmark') {
      const url = normalizeBookmarkUrl(it.url); if (!url) continue;
      byId.set(id, { ...base, title: String(it.title || url).trim().slice(0, MAX_BOOKMARK_TITLE_LENGTH) || url, url, favicon: normalizeFaviconUrl(it.favicon), parentId: typeof it.parentId === 'string' ? it.parentId : 'root-bar' });
    } else byId.set(id, { ...base, title: String(it.title || 'Folder').trim().slice(0, MAX_BOOKMARK_TITLE_LENGTH) || 'Folder', parentId: typeof it.parentId === 'string' ? it.parentId : 'root-other' });
  }
  const byParent = new Map();
  for (const it of byId.values()) {
    if (ROOT_SET.has(it.id)) continue;
    const p = byId.get(it.parentId);
    if (!p || p.type !== 'folder' || p.id === it.id) it.parentId = it.type === 'folder' ? 'root-other' : 'root-bar';
    (byParent.get(it.parentId) || byParent.set(it.parentId, []).get(it.parentId)).push(it);
  }
  for (const arr of byParent.values()) { arr.sort((a, b) => a.index - b.index); arr.forEach((it, i) => { it.index = i; }); }
  return [...byId.values()];
}

function migrateStoreData(raw, opts = {}) {
  const now = opts.now || (() => new Date()), idFactory = opts.idFactory || (() => crypto.randomUUID());
  if (!raw || typeof raw !== 'object') return defaultSchema(now);
  const fast = raw.schemaVersion === SCHEMA_VERSION;
  const bmIn = Array.isArray(raw.bookmarks) ? raw.bookmarks : (Array.isArray(raw.favorites) ? raw.favorites.map((f, i) => ({ ...f, type: 'bookmark', parentId: 'root-bar', index: i })) : []);
  const history = [];
  for (const h of Array.isArray(raw.history) ? raw.history : []) {
    const ru = h?.url, url = fast && typeof ru === 'string' && (ru.startsWith('https://') || ru.startsWith('http://')) ? ru : normalizeHistoryUrl(ru);
    if (!url) continue;
    history.push(fast && typeof h.id === 'string' && typeof h.visitedAt === 'string' ? h : { id: idVal(h.id, idFactory), url, title: String(h.title || url).slice(0, 512), visitedAt: nowIso(h.visitedAt || now), transition: String(h.transition || 'link') });
    if (history.length >= MAX_HISTORY_ROWS) break;
  }
  const downloads = [];
  for (const d of Array.isArray(raw.downloads) ? raw.downloads : []) { const n = normalizeDownloadEntry(d, { now, idFactory }); if (n && !n.privateMode) downloads.push(n); if (downloads.length >= MAX_DOWNLOAD_ROWS) break; }
  const permissions = {};
  if (raw.permissions && typeof raw.permissions === 'object') for (const [o, c] of Object.entries(raw.permissions)) if (typeof o === 'string' && c && typeof c === 'object') permissions[o] = { ...c };
  const ntpTiles = Array.isArray(raw.ntpTiles) ? raw.ntpTiles.filter((t) => t && normalizeHttpUrl(t.url)).map((t) => ({ title: String(t.title || t.url).slice(0, 128), url: normalizeHttpUrl(t.url) })).slice(0, 20) : clone(DEFAULT_NTP_TILES);
  return {
    schemaVersion: SCHEMA_VERSION, bookmarks: normalizeBookmarks(bmIn, { now, idFactory }), history, downloads, permissions,
    settings: normalizeSettings(raw.settings), sessionRestore: normalizeSessionRestore(raw.sessionRestore, { now, idFactory }),
    ntpTiles, ublockEnabled: raw.ublockEnabled !== false, ublockBlockedTotal: Math.max(0, Number(raw.ublockBlockedTotal) || 0), developerMode: Boolean(raw.developerMode),
  };
}

const decodeEnt = (s) => String(s || '').replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (_, e) => {
  const l = e.toLowerCase();
  if ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[l]) return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[l];
  const c = l.startsWith('#x') ? parseInt(l.slice(2), 16) : parseInt(l.slice(1), 10);
  return Number.isFinite(c) && c > 0 ? String.fromCodePoint(c) : _;
});

function parseNetscapeBookmarks(html) {
  if (typeof html !== 'string' || Buffer.byteLength(html) > MAX_BOOKMARK_IMPORT_BYTES) throw new StoreError('BOOKMARK_IMPORT_TOO_LARGE', 'Too large');
  const root = { type: 'folder', title: 'Imported', children: [] }, stack = [root], re = /<\/?(dl|h3|a)\b([^>]*)>([^<]*)/gi;
  let m, lastFolder = null, count = 0;
  while ((m = re.exec(html))) {
    const tag = m[1].toLowerCase(), attrs = m[2] || '', text = decodeEnt((m[3] || '').trim()), closing = m[0].startsWith('</');
    if (tag === 'dl') {
      if (!closing && lastFolder) { if (stack.length >= MAX_BOOKMARK_IMPORT_DEPTH) throw new StoreError('BOOKMARK_IMPORT_TOO_DEEP', 'Too deep'); stack.push(lastFolder); lastFolder = null; }
      else if (closing && stack.length > 1) stack.pop();
    } else if (tag === 'h3' && !closing) {
      if (++count > MAX_BOOKMARK_IMPORT_NODES) throw new StoreError('BOOKMARK_IMPORT_TOO_MANY', 'Too many nodes');
      lastFolder = { type: 'folder', title: text.slice(0, MAX_BOOKMARK_TITLE_LENGTH) || 'Folder', children: [] };
      stack.at(-1).children.push(lastFolder);
    } else if (tag === 'a' && !closing) {
      const hm = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
      const url = normalizeBookmarkUrl(decodeEnt(hm?.[1] || hm?.[2] || hm?.[3] || ''));
      if (!url) continue;
      if (++count > MAX_BOOKMARK_IMPORT_NODES) throw new StoreError('BOOKMARK_IMPORT_TOO_MANY', 'Too many nodes');
      const im = /\bicon\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
      stack.at(-1).children.push({ type: 'bookmark', title: (text || url).slice(0, MAX_BOOKMARK_TITLE_LENGTH), url, favicon: normalizeFaviconUrl(decodeEnt(im?.[1] || im?.[2] || '')) });
    }
  }
  return root.children;
}

function exportNetscapeBookmarks(nodes = []) {
  const lines = ['<!DOCTYPE NETSCAPE-Bookmark-file-1>', '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">', '<TITLE>Bookmarks</TITLE>', '<H1>Bookmarks</H1>', '<DL><p>'];
  const write = (list, d) => {
    const pad = '  '.repeat(d);
    for (const n of list || []) {
      if (n.type === 'folder') { lines.push(`${pad}<DT><H3>${escapeHtml(n.title)}</H3>`, `${pad}<DL><p>`); write(n.children, d + 1); lines.push(`${pad}</DL><p>`); }
      else if (n.url) lines.push(`${pad}<DT><A HREF="${escapeHtml(n.url)}"${n.favicon ? ` ICON="${escapeHtml(n.favicon)}"` : ''}>${escapeHtml(n.title || n.url)}</A>`);
    }
  };
  write(Array.isArray(nodes) ? nodes : [], 1); lines.push('</DL><p>'); return lines.join('\n');
}

class Store {
  constructor({ filePath, fsModule = fs, pathModule = path, now = () => new Date(), idFactory = () => crypto.randomUUID() } = {}) {
    if (!filePath) throw new Error('Store requires a filePath');
    Object.assign(this, { filePath, fs: fsModule, path: pathModule, now, idFactory, data: defaultSchema(now), dirty: false, saveTimer: null, lastFlushError: null, bookmarkRevision: 1, historyRevision: 1, settingsRevision: 1, downloadIndex: new Map(), historyIndex: new Map(), historyIndexDirty: true, _cachedBookmarkList: null, _cachedFavoriteList: null, _writeChain: Promise.resolve(), _tmpSeq: 0, _writeGen: 0 });
  }
  rebuildDownloadIndex() { this.downloadIndex.clear(); for (const d of this.data.downloads) this.downloadIndex.set(d.id, d); }
  invalidateBookmarkList() { this.bookmarkRevision += 1; this._cachedBookmarkList = this._cachedFavoriteList = null; }
  _resetCaches() { this.rebuildDownloadIndex(); this.historyIndex.clear(); this.historyIndexDirty = true; this.invalidateBookmarkList(); this.historyRevision += 1; this.settingsRevision += 1; }

  load() {
    let notice = null;
    try { this.data = this.fs.existsSync(this.filePath) ? migrateStoreData(JSON.parse(this.fs.readFileSync(this.filePath, 'utf8')), { now: this.now, idFactory: this.idFactory }) : defaultSchema(this.now); }
    catch (err) { notice = `Recovered from corrupt data file: ${err.message}`; try { this.fs.renameSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`); } catch {} this.data = defaultSchema(this.now); }
    this._resetCaches(); this.dirty = false; return { data: this.data, notice };
  }
  writeAtomicPath(p, text) {
    const dir = this.path.dirname(p);
    if (!this.fs.existsSync(dir)) this.fs.mkdirSync(dir, { recursive: true });
    const tmp = `${p}.${process.pid}.${Date.now()}.${++this._tmpSeq}.tmp`;
    try {
      this.fs.writeFileSync(tmp, text, 'utf8');
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try { this.fs.renameSync(tmp, p); return; }
        catch (err) {
          if (attempt < 3 && (err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES')) continue;
          throw err;
        }
      }
    } catch (err) {
      try { if (this.fs.existsSync(tmp)) this.fs.unlinkSync(tmp); } catch {}
      throw err;
    }
  }
  flush() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; this.saveDueAt = 0; }
    if (!this.dirty && this.fs.existsSync(this.filePath)) return true;
    this._writeGen += 1;
    try { this.writeAtomicPath(this.filePath, JSON.stringify(this.data)); this.dirty = false; this.lastFlushError = null; return true; }
    catch (err) { this.lastFlushError = err; return false; }
  }
  async flushAsync() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; this.saveDueAt = 0; }
    if (!this.dirty && this.fs.existsSync(this.filePath)) return this._writeChain || true;
    const run = async () => {
      if (!this.dirty && this.fs.existsSync(this.filePath)) return true;
      const gen = ++this._writeGen;
      const text = JSON.stringify(this.data);
      this.dirty = false;
      const tmp = `${this.filePath}.${process.pid}.${Date.now()}.${++this._tmpSeq}.tmp`;
      try {
        const dir = this.path.dirname(this.filePath);
        if (!this.fs.existsSync(dir)) this.fs.mkdirSync(dir, { recursive: true });
        if (this.fs.promises?.writeFile && this.fs.promises?.rename) {
          await this.fs.promises.writeFile(tmp, text, 'utf8');
          for (let attempt = 0; attempt < 4; attempt += 1) {
            if (gen !== this._writeGen) {
              try { if (this.fs.existsSync(tmp)) this.fs.unlinkSync(tmp); } catch {}
              return true;
            }
            try { await this.fs.promises.rename(tmp, this.filePath); break; }
            catch (err) {
              if (attempt < 3 && (err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES')) {
                await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
                continue;
              }
              throw err;
            }
          }
        } else {
          if (gen === this._writeGen) this.writeAtomicPath(this.filePath, text);
        }
        this.lastFlushError = null;
        return true;
      } catch (err) {
        try { if (this.fs.existsSync(tmp)) this.fs.unlinkSync(tmp); } catch {}
        if (gen === this._writeGen) this.dirty = true;
        this.lastFlushError = err;
        return false;
      }
    };
    const next = (this._writeChain || Promise.resolve()).then(run, run);
    this._writeChain = next.catch(() => false);
    return next;
  }
  scheduleSave(ms = 1500) {
    this.dirty = true;
    const delay = Math.max(0, Number(ms) || 0), dueAt = Date.now() + delay;
    if (this.saveTimer && this.saveDueAt <= dueAt) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveDueAt = dueAt;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.saveDueAt = 0; this.flushAsync(); }, delay);
    this.saveTimer.unref?.();
  }
  assertCanPersist({ privateMode = false } = {}) { if (privateMode) throw new StoreError('PRIVATE_DATA_NOT_PERSISTED', 'Private-window sessions cannot persist data'); }
  setData(data, { privateMode = false } = {}) { this.assertCanPersist({ privateMode }); this.data = migrateStoreData(data, { now: this.now, idFactory: this.idFactory }); this._resetCaches(); this.scheduleSave(0); return this.data; }

  getSettingsRaw() { return this.data.settings; }
  getSettings() { return clone(this.data.settings); }
  getSessionRestore() { return clone(this.data.sessionRestore); }
  setSessionRestore(snap, { privateMode = false } = {}) {
    if (privateMode) return null;
    const next = normalizeSessionRestore(snap, { now: this.now, idFactory: this.idFactory });
    const prev = this.data.sessionRestore;
    const nextWinJson = JSON.stringify(next.windows);
    const unchanged = prev && prev.cleanExit === next.cleanExit && this._lastSessionWinJson === nextWinJson;
    this._lastSessionWinJson = nextWinJson;
    this.data.sessionRestore = next;
    if (!unchanged) this.scheduleSave();
    return this.data.sessionRestore;
  }
  markSessionUnclean() { this.data.sessionRestore.cleanExit = false; this.scheduleSave(); }
  markCleanExit() { this.data.sessionRestore.cleanExit = true; this.dirty = true; }
  clearSessionRestore({ privateMode = false } = {}) { if (privateMode) return false; this.data.sessionRestore = { cleanExit: true, updatedAt: nowIso(this.now), windows: [] }; this.scheduleSave(); return true; }

  updateSetting(sec, key, value, { privateMode = false } = {}) {
    if (privateMode && !((sec === 'privacy' || sec === 'system') && PRIVATE_PROXY_KEYS.has(key))) throw new StoreError('PRIVATE_DATA_NOT_PERSISTED', 'Private-window sessions can only update proxy settings');
    const v = validateSettingValue(sec, key, value), s = this.data.settings;
    s[sec][key] = v;
    if (sec === 'appearance' && key === 'theme' && v === 'device') s.appearance.theme = 'system';
    if (sec === 'appearance' && key === 'bookmarksBar') s.appearance.bookmarkBar = v ? 'always' : 'never';
    if (sec === 'appearance' && key === 'bookmarkBar') s.appearance.bookmarksBar = v === 'always';
    if (sec === 'appearance' && key === 'showHomeButton') s.toolbar.showHome = v;
    if (sec === 'toolbar' && key === 'showHome') s.appearance.showHomeButton = v;
    if (sec === 'appearance' && key === 'accent' && v !== 'custom') s.appearance.customHue = null;
    if (sec === 'search' && (key === 'engine' || key === 'defaultEngine')) s.search.engine = s.search.defaultEngine = v;
    if ((sec === 'privacy' || sec === 'system') && PRIVATE_PROXY_KEYS.has(key)) s.privacy[key] = s.system[key] = v;
    if (sec === 'downloads' && (key === 'folder' || key === 'location')) s.downloads.folder = s.downloads.location = v;
    if (sec === 'downloads' && (key === 'askEveryTime' || key === 'askWhereToSave')) s.downloads.askEveryTime = s.downloads.askWhereToSave = v;
    if (sec === 'startup' && key === 'mode') { s.general.startup = v === 'specific' ? 'pages' : 'new-tab'; s.general.continueWhereLeftOff = v === 'continue'; }
    if (sec === 'startup' && key === 'pages') s.general.startupPages = [...v];
    if (sec === 'general' && key === 'startupPages') s.startup.pages = [...v];
    if (sec === 'accessibility' && key === 'reducedMotion') s.accessibility.reduceMotionOverride = v ? 'on' : 'off';
    if (sec === 'privacy' && key === 'sitePermissions' && v && typeof v === 'object') {
      for (const pk of ['camera', 'microphone', 'location', 'notifications']) {
        if (!Object.hasOwn(v, pk)) continue;
        const mapped = v[pk] === 'allow' ? 'allow-always' : (v[pk] === 'deny' ? 'block' : v[pk]);
        if (PERM_VALS.includes(mapped)) s.sitePermissions[pk] = mapped;
      }
    }
    if (sec === 'sitePermissions' && ['camera', 'microphone', 'location', 'notifications'].includes(key)) {
      s.privacy.sitePermissions = { ...(s.privacy.sitePermissions || {}), [key]: v === 'allow-always' ? 'allow' : v };
    }
    this.settingsRevision += 1; this.scheduleSave(); return this.getSettings();
  }
  resetSettingsSection(sec, { privateMode = false } = {}) {
    this.assertCanPersist({ privateMode });
    if (sec === 'all') this.data.settings = clone(DEFAULT_SETTINGS);
    else { if (!DEFAULT_SETTINGS[sec]) throw new StoreError('INVALID_SETTING_SECTION', `Unknown: ${sec}`); this.data.settings[sec] = clone(DEFAULT_SETTINGS[sec]); }
    if (sec === 'privacy') {
      for (const pk of ['camera', 'microphone', 'location', 'notifications']) {
        this.data.settings.sitePermissions[pk] = DEFAULT_SETTINGS.sitePermissions[pk];
      }
    } else if (sec === 'sitePermissions') {
      this.data.settings.privacy.sitePermissions = clone(DEFAULT_SETTINGS.privacy.sitePermissions);
    }
    this.settingsRevision += 1; this.scheduleSave(); return this.getSettings();
  }

  pruneHistory({ now = this.now, persist = true } = {}) {
    const days = this.data.settings.privacy.historyRetentionDays;
    if (days === 'forever' || !Number.isFinite(Number(days))) return false;
    const cutoff = new Date(nowIso(now)).getTime() - Number(days) * 86400000, before = this.data.history.length;
    this.data.history = this.data.history.filter((h) => Date.parse(h.visitedAt) >= cutoff);
    if (this.data.history.length === before) return false;
    this.historyRevision += 1; if (persist) this.scheduleSave(); return true;
  }
  clearHistory(range = 'all-time', { now = this.now } = {}) {
    const cutoff = historyRangeCutoff(range, now); if (cutoff === null) throw new StoreError('INVALID_HISTORY_RANGE', `Invalid: ${range}`);
    const before = this.data.history.length;
    this.data.history = cutoff === Number.NEGATIVE_INFINITY ? [] : this.data.history.filter((h) => Date.parse(h.visitedAt) < cutoff);
    if (this.data.history.length !== before) { this.historyRevision += 1; this.scheduleSave(); }
    return before - this.data.history.length;
  }
  removeHistoryById(id) { const i = this.data.history.findIndex((h) => h.id === id); if (i < 0) return false; this.data.history.splice(i, 1); this.historyRevision += 1; this.scheduleSave(); return true; }
  removeHistory({ id, url, visitedAt } = {}) {
    if (id) return this.removeHistoryById(id);
    const b = this.data.history.length; this.data.history = this.data.history.filter((h) => !(h.url === url && (!visitedAt || h.visitedAt === visitedAt)));
    if (this.data.history.length === b) return false;
    this.historyRevision += 1; this.scheduleSave(); return true;
  }
  queryHistory(query = '', { limit = 50000 } = {}) {
    if (this.historyIndexDirty) { this.historyIndex.clear(); for (const h of this.data.history) this.historyIndex.set(h.id, `${h.title || ''} ${h.url || ''}`.toLowerCase()); this.historyIndexDirty = false; }
    const q = String(query || '').trim().toLowerCase(), max = Math.max(1, Math.min(MAX_HISTORY_ROWS, Number(limit) || 50000)), out = [];
    for (const h of this.data.history) { if (!q || (this.historyIndex.get(h.id) || '').includes(q)) { out.push(h); if (out.length >= max) break; } }
    return out;
  }
  historySuggestions(q = '', { limit = 12 } = {}) { return this.queryHistory(q, { limit }); }
  recordVisit({ url, title, privateMode = false, transition = 'link', isMainFrame = true, committed = true, sameDocument = false, background = false, failed = false, popupDenied = false } = {}) {
    if (privateMode || !isMainFrame || !committed || sameDocument || background || failed || popupDenied) return null;
    const norm = normalizeHistoryUrl(url); if (!norm) return null;
    const entry = { id: this.idFactory(), url: norm, title: String(title || norm).slice(0, 512), visitedAt: nowIso(this.now), transition: String(transition || 'link') };
    this.data.history.unshift(entry); if (this.data.history.length > MAX_HISTORY_ROWS) this.data.history.length = MAX_HISTORY_ROWS;
    if (!this.historyIndexDirty) this.historyIndex.set(entry.id, `${entry.title} ${entry.url}`.toLowerCase());
    this.historyRevision += 1; this.scheduleSave(); return entry;
  }
  updateVisitTitle(url, title, { privateMode = false } = {}) {
    if (privateMode || !url || !title) return false;
    const norm = normalizeHistoryUrl(url); if (!norm) return false;
    const clean = String(title).trim().slice(0, 512); if (!clean) return false;
    const recent = this.data.history.slice(0, 12).find((h) => h.url === norm);
    if (!recent || recent.title === clean) return false;
    recent.title = clean;
    if (!this.historyIndexDirty) this.historyIndex.set(recent.id, `${recent.title} ${recent.url}`.toLowerCase());
    this.historyRevision += 1; this.scheduleSave(); return true;
  }

  bookmarkById(id) { return this.data.bookmarks.find((b) => b.id === id) || null; }
  normalizeBookmarkParent(pid, itemId = null) {
    const t = this.bookmarkById(pid === 'bar' ? 'root-bar' : pid === 'other' ? 'root-other' : pid);
    if (!t || t.type !== 'folder' || t.id === itemId) return 'root-bar';
    for (let c = t; c; c = c.parentId ? this.bookmarkById(c.parentId) : null) if (c.id === itemId) return 'root-bar';
    return t.id;
  }
  reindexBookmarks(pid) { this.data.bookmarks.filter((b) => b.parentId === pid).sort((a, b) => a.index - b.index).forEach((b, i) => { b.index = i; }); }
  listBookmarks() { return (this._cachedBookmarkList ||= this.data.bookmarks.map((b) => ({ ...b, folder: b.parentId === 'root-bar' ? 'bar' : b.parentId === 'root-other' ? 'other' : (b.parentId || 'bar') }))); }
  listFavorites() { return (this._cachedFavoriteList ||= this.listBookmarks().filter((b) => b.type === 'bookmark')); }
  bookmarkPathFor(x) { const out = []; let c = (typeof x === 'string' ? this.bookmarkById(x) : x)?.parentId; while (c) { const n = this.bookmarkById(c); if (!n) break; out.unshift(n.title); c = n.parentId; } return out; }
  searchBookmarks(q = '') { const s = String(q || '').trim().toLowerCase(); return this.listFavorites().filter((b) => !s || b.title.toLowerCase().includes(s) || b.url.toLowerCase().includes(s)); }
  addBookmark({ title, url, favicon = '', parentId = 'root-bar', index, confirmDuplicate = false } = {}) {
    const norm = normalizeBookmarkUrl(url); if (!norm) throw new StoreError('INVALID_BOOKMARK_URL', 'Invalid URL');
    const pid = this.normalizeBookmarkParent(parentId), ex = this.data.bookmarks.find((b) => b.type === 'bookmark' && b.url === norm && b.parentId === pid);
    if (ex && !confirmDuplicate) return ex;
    const ts = nowIso(this.now), sib = this.data.bookmarks.filter((b) => b.parentId === pid);
    const it = { id: this.idFactory(), type: 'bookmark', title: String(title || norm).trim().slice(0, MAX_BOOKMARK_TITLE_LENGTH) || norm, url: norm, favicon: normalizeFaviconUrl(favicon), parentId: pid, index: Number.isInteger(index) ? Math.max(0, Math.min(sib.length, index)) : sib.length, createdAt: ts, updatedAt: ts };
    this.data.bookmarks.push(it); this.reindexBookmarks(pid); this.invalidateBookmarkList(); this.scheduleSave(); return it;
  }
  createBookmarkFolder({ title = 'New Folder', parentId = 'root-other' } = {}) {
    const pid = this.normalizeBookmarkParent(parentId), ts = nowIso(this.now);
    const it = { id: this.idFactory(), type: 'folder', title: String(title || 'New Folder').trim().slice(0, MAX_BOOKMARK_TITLE_LENGTH) || 'New Folder', parentId: pid, index: this.data.bookmarks.filter((b) => b.parentId === pid).length, createdAt: ts, updatedAt: ts };
    this.data.bookmarks.push(it); this.invalidateBookmarkList(); this.scheduleSave(); return it;
  }
  updateBookmark(id, p = {}) {
    const it = this.bookmarkById(id); if (!it || ROOT_SET.has(id)) return null;
    if (typeof p.title === 'string' && p.title.trim()) it.title = p.title.trim().slice(0, MAX_BOOKMARK_TITLE_LENGTH);
    if (it.type === 'bookmark' && typeof p.url === 'string') { const n = normalizeHttpUrl(p.url); if (n) it.url = n; }
    if (typeof p.favicon === 'string') it.favicon = normalizeFaviconUrl(p.favicon);
    if (p.parentId || p.folder) { const old = it.parentId; it.parentId = this.normalizeBookmarkParent(p.parentId || p.folder, id); if (old !== it.parentId) { this.reindexBookmarks(old); this.reindexBookmarks(it.parentId); } }
    it.updatedAt = nowIso(this.now); this.invalidateBookmarkList(); this.scheduleSave(); return it;
  }
  removeBookmark(id) {
    if (ROOT_SET.has(id)) return false;
    const it = this.bookmarkById(id); if (!it) return false;
    const rem = new Set([id]), walk = (pid) => { for (const b of this.data.bookmarks) if (b.parentId === pid && !rem.has(b.id)) { rem.add(b.id); if (b.type === 'folder') walk(b.id); } };
    if (it.type === 'folder') walk(id);
    this.data.bookmarks = this.data.bookmarks.filter((b) => !rem.has(b.id)); this.reindexBookmarks(it.parentId); this.invalidateBookmarkList(); this.scheduleSave(); return true;
  }
  reorderBookmark(id, { parentId, index, targetId = null } = {}) {
    const it = this.bookmarkById(id); if (!it || ROOT_SET.has(id)) return null;
    const old = it.parentId, pid = parentId ? this.normalizeBookmarkParent(parentId, id) : old; it.parentId = pid;
    const sib = this.data.bookmarks.filter((b) => b.parentId === pid && b.id !== id).sort((a, b) => a.index - b.index);
    let pos = Number.isInteger(index) ? Math.max(0, Math.min(sib.length, index)) : sib.length;
    if (targetId) { const ti = sib.findIndex((s) => s.id === targetId); if (ti >= 0) pos = ti; }
    sib.splice(pos, 0, it); sib.forEach((s, i) => { s.index = i; });
    if (old !== pid) this.reindexBookmarks(old);
    this.invalidateBookmarkList(); this.scheduleSave(); return it;
  }
  toggleFavorite({ url, title, favicon, privateMode = false } = {}) {
    if (privateMode) return { saved: false };
    const norm = normalizeHttpUrl(url); if (!norm) return { saved: false };
    const ex = this.data.bookmarks.find((b) => b.type === 'bookmark' && b.url === norm);
    if (ex) { this.removeBookmark(ex.id); return { saved: false }; }
    return { saved: true, bookmark: this.addBookmark({ url: norm, title: title || norm, favicon: favicon || '', parentId: 'root-bar' }) };
  }
  removeFavorite(url, { privateMode = false } = {}) {
    if (privateMode) return false;
    const norm = normalizeHttpUrl(url), items = this.data.bookmarks.filter((b) => b.type === 'bookmark' && b.url === (norm || url));
    if (!items.length) return false;
    items.forEach((b) => this.removeBookmark(b.id)); return true;
  }
  importBookmarks(input, { name } = {}) {
    const nodes = typeof input === 'string' ? parseNetscapeBookmarks(input) : (Array.isArray(input) ? input : []);
    const root = name ? this.createBookmarkFolder({ title: name, parentId: 'root-other' }) : null;
    let imported = 0;
    const walk = (list, pid) => { for (const n of list || []) { if (n.type === 'folder') walk(n.children, this.createBookmarkFolder({ title: n.title || 'Folder', parentId: pid }).id); else if (n.url) { try { this.addBookmark({ title: n.title, url: n.url, favicon: n.favicon || '', parentId: pid, confirmDuplicate: true }); imported++; } catch {} } } };
    walk(nodes, root ? root.id : 'root-other'); return { imported, folderId: root?.id || 'root-other' };
  }
  exportBookmarks() {
    const tree = (pid) => this.data.bookmarks.filter((b) => b.parentId === pid).sort((a, b) => a.index - b.index).map((b) => (b.type === 'folder' ? { type: 'folder', title: b.title, children: tree(b.id) } : { type: 'bookmark', title: b.title, url: b.url, favicon: b.favicon }));
    return exportNetscapeBookmarks(ROOT_BOOKMARK_IDS.map((rid) => ({ type: 'folder', title: this.bookmarkById(rid)?.title || rid, children: tree(rid) })));
  }

  addDownload(rec, { privateMode = false } = {}) {
    if (privateMode) return null;
    const norm = normalizeDownloadEntry(rec, { now: this.now, idFactory: this.idFactory }); if (!norm) return null;
    this.data.downloads.unshift(norm); this.downloadIndex.set(norm.id, norm);
    if (this.data.downloads.length > MAX_DOWNLOAD_ROWS) { const r = this.data.downloads.pop(); if (r) this.downloadIndex.delete(r.id); }
    this.scheduleSave(); return norm;
  }
  updateDownload(rec, { privateMode = false } = {}) {
    if (privateMode || !rec?.id) return null;
    const ex = this.downloadIndex.get(rec.id); if (!ex) return this.addDownload(rec, { privateMode });
    const savePath = rec.savePath || rec.targetPath || ex.savePath || ex.targetPath || '';
    Object.assign(ex, { ...rec, savePath, targetPath: savePath, fileName: rec.fileName || rec.filename || ex.fileName, filename: rec.fileName || rec.filename || ex.filename, updatedAt: nowIso(this.now) });
    this.scheduleSave(); return ex;
  }
  getDownload(id) { return this.downloadIndex.get(id) || null; }
  removeDownload(id, { privateMode = false } = {}) { if (privateMode) return false; const i = this.data.downloads.findIndex((d) => d.id === id); if (i < 0) return false; this.data.downloads.splice(i, 1); this.downloadIndex.delete(id); this.scheduleSave(); return true; }
  clearCompletedDownloads({ privateMode = false } = {}) { if (privateMode) return 0; const b = this.data.downloads.length; this.data.downloads = this.data.downloads.filter((d) => ACTIVE_DOWNLOAD_STATES.has(d.state)); this.rebuildDownloadIndex(); if (this.data.downloads.length !== b) this.scheduleSave(); return b - this.data.downloads.length; }
  clearDownloads({ privateMode = false, range = 'all-time', now = this.now } = {}) {
    if (privateMode) return 0;
    const cutoff = historyRangeCutoff(range, now);
    if (cutoff === null) throw new StoreError('INVALID_HISTORY_RANGE', `Invalid: ${range}`);
    const before = this.data.downloads.length;
    if (cutoff === Number.NEGATIVE_INFINITY) {
      this.data.downloads = [];
      this.downloadIndex.clear();
    } else {
      this.data.downloads = this.data.downloads.filter((d) => Date.parse(d.startedAt || d.updatedAt || '') < cutoff);
      this.rebuildDownloadIndex();
    }
    const removed = before - this.data.downloads.length;
    if (removed) this.scheduleSave();
    return removed;
  }

  getPermission(o, c) { return this.data.permissions?.[o]?.[c] || null; }
  setPermission(o, c, d, { privateMode = false } = {}) {
    if (privateMode) return false;
    if (d === null || d === undefined || d === 'ask') {
      if (this.data.permissions?.[o] && Object.hasOwn(this.data.permissions[o], c)) {
        delete this.data.permissions[o][c];
        if (!Object.keys(this.data.permissions[o]).length) delete this.data.permissions[o];
        this.scheduleSave();
      }
      return true;
    }
    (this.data.permissions[o] ||= {})[c] = d; this.scheduleSave(); return true;
  }
  resetPermissions(o, { privateMode = false } = {}) { if (privateMode) return false; if (o) delete this.data.permissions[o]; else this.data.permissions = {}; this.scheduleSave(); return true; }
  listPermissions() { return clone(this.data.permissions); }

  addNtpTile({ title, url }) { const n = normalizeHttpUrl(url); if (!n) return this.data.ntpTiles; const t = (this.data.ntpTiles ||= []), i = t.findIndex((x) => x.url === n), e = { title: String(title || new URL(n).hostname).slice(0, 64), url: n }; if (i >= 0) t[i] = e; else t.push(e); this.scheduleSave(); return t; }
  updateNtpTile(oldUrl, { title, url }) { const n = normalizeHttpUrl(url); if (!n) return this.data.ntpTiles; const t = (this.data.ntpTiles ||= []), i = t.findIndex((x) => x.url === oldUrl), e = { title: String(title || new URL(n).hostname).slice(0, 64), url: n }; if (i >= 0) t[i] = e; else t.push(e); this.scheduleSave(); return t; }
  removeNtpTile(url) { this.data.ntpTiles = (this.data.ntpTiles || []).filter((t) => t.url !== url); this.scheduleSave(); return this.data.ntpTiles; }
  setUblockEnabled(v) { this.data.ublockEnabled = Boolean(v); this.scheduleSave(); return this.data.ublockEnabled; }
  incrementUblockBlocked() { this.data.ublockBlockedTotal = (this.data.ublockBlockedTotal || 0) + 1; this.scheduleSave(10000); }
  setDeveloperMode(v) { this.data.developerMode = Boolean(v); this.scheduleSave(); return this.data.developerMode; }
}

module.exports = {
  DEFAULT_SETTINGS, DEFAULT_DOWNLOAD_FOLDER, DEFAULT_SHORTCUTS, DEFAULT_NTP_TILES, ACTIVE_DOWNLOAD_STATES, DOWNLOAD_STATES, DOWNLOAD_TRANSITIONS,
  HISTORY_CLEAR_RANGES, MAX_BOOKMARK_IMPORT_BYTES, MAX_BOOKMARK_IMPORT_DEPTH, MAX_BOOKMARK_IMPORT_NODES, SETTING_DEFINITIONS, SETTING_SECTIONS,
  MAX_DOWNLOAD_ROWS, MAX_HISTORY_ROWS, ROOT_BOOKMARK_IDS, SCHEMA_VERSION, Store, StoreError, defaultSchema, migrateStoreData, normalizeSettings,
  normalizeSessionRestore, normalizeHttpUrl, normalizeHistoryUrl, historyGroup, historyRangeCutoff, canTransitionDownloadState,
  transitionDownloadState, normalizeDownloadEntry, normalizeDownloadUrl, exportNetscapeBookmarks, parseNetscapeBookmarks, validateSettingValue,
};
