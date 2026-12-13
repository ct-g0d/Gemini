const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');

const SCHEMA_VERSION = 2;
const ROOT_BOOKMARK_IDS = Object.freeze(['root-bar', 'root-other']);
const ROOT_BOOKMARK_ID_SET = new Set(ROOT_BOOKMARK_IDS);
const ROOT_BOOKMARK_ORDER = new Map(ROOT_BOOKMARK_IDS.map((id, index) => [id, index]));
const MAX_HISTORY_ROWS = 50000;
const MAX_DOWNLOAD_ROWS = 1000;
const HISTORY_CLEAR_RANGES = Object.freeze(['last-hour', 'last-24-hours', 'last-7-days', 'last-4-weeks', 'all-time']);
const HISTORY_RANGE_MILLISECONDS = Object.freeze({
  'last-hour': 60 * 60 * 1000,
  'last-24-hours': 24 * 60 * 60 * 1000,
  'last-7-days': 7 * 24 * 60 * 60 * 1000,
  'last-4-weeks': 28 * 24 * 60 * 60 * 1000,
});
const MAX_BOOKMARK_TITLE_LENGTH = 1024;
const MAX_BOOKMARK_IMPORT_BYTES = 10 * 1024 * 1024;
const MAX_BOOKMARK_IMPORT_DEPTH = 32;
const MAX_BOOKMARK_IMPORT_NODES = 50000;
const DOWNLOAD_STATES = new Set(['starting', 'progressing', 'paused', 'completed', 'cancelled', 'interrupted', 'failed']);
const DOWNLOAD_TRANSITIONS = Object.freeze({
  starting: new Set(['progressing', 'paused', 'completed', 'cancelled', 'interrupted', 'failed']),
  progressing: new Set(['paused', 'completed', 'cancelled', 'interrupted', 'failed']),
  paused: new Set(['progressing', 'cancelled', 'interrupted', 'failed']),
  completed: new Set(),
  cancelled: new Set(),
  interrupted: new Set(),
  failed: new Set(),
});
const ACTIVE_DOWNLOAD_STATES = new Set(['starting', 'progressing', 'paused']);
const RETRYABLE_DOWNLOAD_STATES = new Set(['interrupted', 'failed']);
const ALLOWED_DOWNLOAD_STATES = DOWNLOAD_STATES;
const DEFAULT_DOWNLOAD_FOLDER = path.join(os.homedir(), 'Downloads');
const historyDayFormatterCache = new Map();

function canTransitionDownloadState(from, to, { retry = false } = {}) {
  if (!DOWNLOAD_STATES.has(from) || !DOWNLOAD_STATES.has(to)) return false;
  if (from === to) return true;
  if (retry && RETRYABLE_DOWNLOAD_STATES.has(from) && to === 'starting') return true;
  return Boolean(DOWNLOAD_TRANSITIONS[from]?.has(to));
}

function transitionDownloadState(record, next, options = {}) {
  if (!record || !canTransitionDownloadState(record.state, next, options)) return false;
  record.state = next;
  return true;
}

const DEFAULT_SETTINGS = Object.freeze({
  general: Object.freeze({ startup: 'new-tab', homepage: 'gemini-start-page', startupPages: Object.freeze([]), continueWhereLeftOff: true, language: 'system' }),
  appearance: Object.freeze({ theme: 'system', glass: 'automatic', bookmarkBar: 'new-tab-only', accentColor: '#ffffff', neutralColor: '#eef1f4', homeWallpaper: 'replica1-default' }),
  tabs: Object.freeze({ layout: 'horizontal', closeWindowWithLastTab: true, restoreRecentlyClosedLimit: 25 }),
  search: Object.freeze({ engine: 'Google', localSuggestions: true, remoteSuggestions: false }),
  privacy: Object.freeze({ historyRetentionDays: 90, clearPrivateOnLastWindow: true, proxyMode: 'system', proxyRules: '', proxyBypass: '' }),
  sitePermissions: Object.freeze({
    camera: 'ask',
    microphone: 'ask',
    location: 'ask',
    displayCapture: 'ask',
    pointerLock: 'ask',
    keyboardLock: 'ask',
    notifications: 'block',
    clipboardRead: 'ask',
    fullscreen: 'active-owned-tab-user-gesture',
    storageAccess: 'block',
    topLevelStorageAccess: 'block',
  }),
  downloads: Object.freeze({ folder: DEFAULT_DOWNLOAD_FOLDER, askEveryTime: false, removeCompleted: 'manual' }),
  accessibility: Object.freeze({
    textScale: 100,
    reduceMotionOverride: 'follow-system',
    reduceTransparencyOverride: 'follow-system',
    increasedContrastOverride: 'follow-system',
  }),
  browser: Object.freeze({ replica: Object.freeze({}) }),
});

const SETTING_DEFINITIONS = Object.freeze({
  general: Object.freeze({
    startup: Object.freeze({ type: 'enum', values: Object.freeze(['new-tab', 'gemini-start-page', 'pages']) }),
    homepage: Object.freeze({ type: 'enum', values: Object.freeze(['gemini-start-page']) }),
    startupPages: Object.freeze({ type: 'string-list', maxItems: 25, maxLength: 2048 }),
    continueWhereLeftOff: Object.freeze({ type: 'boolean' }),
    language: Object.freeze({ type: 'enum', values: Object.freeze(['system', 'en', 'zh', 'ru']) }),
  }),
  appearance: Object.freeze({
    theme: Object.freeze({ type: 'enum', values: Object.freeze(['system', 'light', 'dark']) }),
    glass: Object.freeze({ type: 'enum', values: Object.freeze(['automatic', 'low-power', 'opaque']) }),
    bookmarkBar: Object.freeze({ type: 'enum', values: Object.freeze(['new-tab-only', 'always', 'never']) }),
    accentColor: Object.freeze({ type: 'color' }),
    neutralColor: Object.freeze({ type: 'color' }),
    homeWallpaper: Object.freeze({ type: 'enum', values: Object.freeze(['replica1-default']) }),
  }),
  tabs: Object.freeze({
    layout: Object.freeze({ type: 'enum', values: Object.freeze(['horizontal', 'vertical']) }),
    closeWindowWithLastTab: Object.freeze({ type: 'boolean' }),
    restoreRecentlyClosedLimit: Object.freeze({ type: 'enum', values: Object.freeze([0, 5, 10, 25, 50]) }),
  }),
  search: Object.freeze({
    engine: Object.freeze({ type: 'enum', values: Object.freeze(['Google', 'Bing', 'DuckDuckGo', 'Ecosia']) }),
    localSuggestions: Object.freeze({ type: 'boolean' }),
    remoteSuggestions: Object.freeze({ type: 'boolean', configurable: false }),
  }),
  privacy: Object.freeze({
    historyRetentionDays: Object.freeze({ type: 'enum', values: Object.freeze([30, 60, 90, 180, 365, 'forever']) }),
    clearPrivateOnLastWindow: Object.freeze({ type: 'boolean', configurable: false }),
    proxyMode: Object.freeze({ type: 'enum', values: Object.freeze(['system', 'direct', 'manual']) }),
    proxyRules: Object.freeze({ type: 'string', maxLength: 2048 }),
    proxyBypass: Object.freeze({ type: 'string', maxLength: 2048 }),
  }),
  sitePermissions: Object.freeze({
    camera: Object.freeze({ type: 'enum', values: Object.freeze(['ask', 'allow-always', 'block']) }),
    microphone: Object.freeze({ type: 'enum', values: Object.freeze(['ask', 'allow-always', 'block']) }),
    location: Object.freeze({ type: 'enum', values: Object.freeze(['ask', 'allow-always', 'block']) }),
    displayCapture: Object.freeze({ type: 'enum', values: Object.freeze(['ask', 'allow-always', 'block']) }),
    pointerLock: Object.freeze({ type: 'enum', values: Object.freeze(['ask', 'allow-always', 'block']) }),
    keyboardLock: Object.freeze({ type: 'enum', values: Object.freeze(['ask', 'allow-always', 'block']) }),
    notifications: Object.freeze({ type: 'enum', values: Object.freeze(['ask', 'allow-always', 'block']) }),
    clipboardRead: Object.freeze({ type: 'enum', values: Object.freeze(['ask', 'allow-once', 'block']) }),
    fullscreen: Object.freeze({ type: 'enum', values: Object.freeze(['active-owned-tab-user-gesture']), configurable: false }),
    storageAccess: Object.freeze({ type: 'enum', values: Object.freeze(['block']), configurable: false }),
    topLevelStorageAccess: Object.freeze({ type: 'enum', values: Object.freeze(['block']), configurable: false }),
  }),
  downloads: Object.freeze({
    folder: Object.freeze({ type: 'download-folder' }),
    askEveryTime: Object.freeze({ type: 'boolean' }),
    removeCompleted: Object.freeze({ type: 'enum', values: Object.freeze(['manual', 'after-download']) }),
  }),
  accessibility: Object.freeze({
    textScale: Object.freeze({ type: 'number', min: 90, max: 130 }),
    reduceMotionOverride: Object.freeze({ type: 'enum', values: Object.freeze(['follow-system', 'on', 'off']) }),
    reduceTransparencyOverride: Object.freeze({ type: 'enum', values: Object.freeze(['follow-system', 'on', 'off']) }),
    increasedContrastOverride: Object.freeze({ type: 'enum', values: Object.freeze(['follow-system', 'on', 'off']) }),
  }),
  browser: Object.freeze({
    replica: Object.freeze({ type: 'object', maxBytes: 64 * 1024 }),
  }),
});

const SETTING_SECTIONS = Object.freeze(Object.keys(DEFAULT_SETTINGS));
const PRIVATE_ONLY_SETTINGS_SECTIONS = new Set(['privacy']);
const PRIVATE_ALLOWED_PRIVACY_KEYS = new Set(['proxyMode', 'proxyRules', 'proxyBypass']);

class StoreError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'StoreError';
    this.code = code;
  }
}

function clone(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

function nowIso(now) {
  const value = typeof now === 'function' ? now() : now;
  const date = value instanceof Date ? value : new Date(value || Date.now());
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

function idValue(value, fallback) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 ? value : fallback();
}

function normalizeHttpUrl(value) {
  if (typeof value !== 'string' || value.length > 8192) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.href;
  } catch {
    return null;
  }
}

function normalizeFaviconUrl(value) {
  if (typeof value === 'string' && value.length <= 131072 && /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd.microsoft.icon|svg\+xml)[;,]/i.test(value)) return value;
  if (typeof value !== 'string' || value.length > 8192) return '';
  try {
    const url = new URL(value.trim());
    return ['https:', 'http:', 'chrome-extension:', 'file:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function normalizeHistoryUrl(value) {
  return normalizeHttpUrl(value);
}

function historyRangeCutoff(range = 'all-time', now = Date.now()) {
  if (range === 'all-time') return Number.NEGATIVE_INFINITY;
  if (!Object.hasOwn(HISTORY_RANGE_MILLISECONDS, range)) return null;
  const current = new Date(nowIso(now)).getTime();
  return Number.isFinite(current) ? current - HISTORY_RANGE_MILLISECONDS[range] : null;
}

function historyLocalDay(value, timeZone = undefined) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'unknown-date';
  try {
    const key = timeZone || '';
    let formatter = historyDayFormatterCache.get(key);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
      if (historyDayFormatterCache.size >= 16) historyDayFormatterCache.clear();
      historyDayFormatterCache.set(key, formatter);
    }
    const parts = formatter.formatToParts(date);
    let year = '';
    let month = '';
    let day = '';
    for (const part of parts) {
      if (part.type === 'year') year = part.value;
      else if (part.type === 'month') month = part.value;
      else if (part.type === 'day') day = part.value;
    }
    return `${year}-${month}-${day}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function historyDomain(url) {
  try { return new URL(url).hostname || url; } catch { return ''; }
}

function historySearchFields(entry, timeZone = undefined) {
  const url = String(entry?.url || '');
  const title = String(entry?.title || '');
  const domain = historyDomain(url);
  const visitedAt = String(entry?.visitedAt || '');
  const day = timeZone ? historyLocalDay(visitedAt, timeZone) : visitedAt.slice(0, 10);
  return `${title} ${url} ${domain} ${day} ${visitedAt} ${visitedAt}`.toLocaleLowerCase();
}

function historyGroup(entries = [], { groupBy = 'day', timeZone = undefined, sorted = false, clone = true } = {}) {
  const groups = new Map();
  const source = Array.isArray(entries) ? entries : [];
  const ordered = sorted ? source : [];
  if (!sorted) {
    for (const entry of source) {
      if (entry) ordered.push({ entry, visitedMs: new Date(entry.visitedAt).getTime() });
    }
    ordered.sort((left, right) => right.visitedMs - left.visitedMs);
  }
  for (const item of ordered) {
    const entry = sorted ? item : item.entry;
    if (!entry) continue;
    const key = groupBy === 'domain' ? historyDomain(entry.url) : historyLocalDay(entry.visitedAt, timeZone);
    let groupedEntries = groups.get(key);
    if (!groupedEntries) {
      groupedEntries = [];
      groups.set(key, groupedEntries);
    }
    groupedEntries.push(clone ? { ...entry } : entry);
  }
  const result = [];
  for (const [key, groupedEntries] of groups) result.push({ key, entries: groupedEntries });
  return result;
}

function validHttpUrl(value) {
  return normalizeHttpUrl(value) !== null;
}

function normalizeBookmarkTitle(value, fallback) {
  if (typeof value !== 'string' || !value.trim()) return String(fallback || '').slice(0, MAX_BOOKMARK_TITLE_LENGTH);
  return value.trim().slice(0, MAX_BOOKMARK_TITLE_LENGTH);
}

function validTimestamp(value, fallback) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
}

function defaultSettings() {
  return clone(DEFAULT_SETTINGS);
}

function settingDefinition(section, key) {
  if (!Object.hasOwn(SETTING_DEFINITIONS, section)) throw new StoreError('UNKNOWN_SETTING_SECTION', `Unknown settings section: ${section}`);
  if (!Object.hasOwn(SETTING_DEFINITIONS[section], key)) throw new StoreError('UNKNOWN_SETTING', `Unknown setting: ${section}.${key}`);
  return SETTING_DEFINITIONS[section][key];
}

function validateSettingValue(section, key, value) {
  const definition = settingDefinition(section, key);
  if (section === 'downloads' && key === 'folder') {
    if (value === 'os-downloads') return DEFAULT_DOWNLOAD_FOLDER;
    if (typeof value !== 'string' || value.length > 4096 || value.includes('\u0000') || !path.isAbsolute(value)) {
      throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} must be an absolute folder path`);
    }
    return path.normalize(value);
  }
  if (definition.configurable === false && value !== DEFAULT_SETTINGS[section][key]) {
    throw new StoreError('SETTING_NOT_CONFIGURABLE', `${section}.${key} is fixed by the browser policy`);
  }
  if (definition.type === 'color') {
    if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) {
      throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} must be a #RRGGBB color`);
    }
    return value.toLowerCase();
  }
  if (definition.type === 'boolean' && typeof value !== 'boolean') {
    throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} must be a boolean`);
  }
  if (definition.type === 'string') {
    if (typeof value !== 'string') throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} must be a string`);
    const maxLength = Number.isInteger(definition.maxLength) && definition.maxLength > 0 ? definition.maxLength : 2048;
    return value.trim().slice(0, maxLength);
  }
  if (definition.type === 'string-list') {
    if (!Array.isArray(value)) throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} must be a list of strings`);
    const maxItems = Number.isInteger(definition.maxItems) && definition.maxItems > 0 ? definition.maxItems : 25;
    const maxLength = Number.isInteger(definition.maxLength) && definition.maxLength > 0 ? definition.maxLength : 2048;
    const result = [];
    for (const entry of value) {
      if (typeof entry !== 'string') continue;
      const normalized = entry.trim().slice(0, maxLength);
      if (!normalized) continue;
      result.push(normalized);
      if (result.length >= maxItems) break;
    }
    return result;
  }
  if (definition.type === 'enum' && !definition.values.includes(value)) {
    throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} has an unsupported value`);
  }
  if (definition.type === 'download-folder') {
    if (value === 'os-downloads') return DEFAULT_DOWNLOAD_FOLDER;
    if (typeof value !== 'string' || value.length > 4096 || !path.isAbsolute(value)) {
      throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} must be an absolute user-selected directory`);
    }
    return path.normalize(value);
  }
  if (definition.type === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value)) throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} must be an integer`);
    return Math.min(definition.max, Math.max(definition.min, value));
  }
  if (definition.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} must be a plain object`);
    const entries = Object.entries(value);
    let invalidEntry = entries.length > 256;
    for (const [name, child] of entries) {
      const type = typeof child;
      if (name.length > 128 || name === '__proto__' || name === 'constructor' || name === 'prototype'
        || (type !== 'boolean' && type !== 'number' && type !== 'string')
        || (type === 'number' && !Number.isFinite(child))
        || (type === 'string' && child.length > 512)) {
        invalidEntry = true;
        break;
      }
    }
    if (invalidEntry) {
      throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} contains unsupported values`);
    }
    let serialized;
    try { serialized = JSON.stringify(value); } catch { throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} is not serializable`); }
    if (serialized.length > (definition.maxBytes || 64 * 1024)) throw new StoreError('INVALID_SETTING_VALUE', `${section}.${key} is too large`);
    return JSON.parse(serialized);
  }
  return value;
}

function normalizeSettings(input) {
  const result = defaultSettings();
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  for (const section of SETTING_SECTIONS) {
    const sourceSection = source[section];
    if (!sourceSection || typeof sourceSection !== 'object' || Array.isArray(sourceSection)) continue;
    for (const key of Object.keys(SETTING_DEFINITIONS[section])) {
      if (!Object.hasOwn(sourceSection, key)) continue;
      try {
        result[section][key] = validateSettingValue(section, key, sourceSection[key]);
      } catch {
        // Invalid persisted values are discarded in favor of the safe default.
      }
    }
  }
  return result;
}

function rootBookmarkNodes(timestamp) {
  return [
    { id: 'root-bar', type: 'folder', parentId: null, index: 0, title: 'Bookmarks Bar', url: null, createdAt: timestamp, updatedAt: timestamp },
    { id: 'root-other', type: 'folder', parentId: null, index: 1, title: 'Other Bookmarks', url: null, createdAt: timestamp, updatedAt: timestamp },
  ];
}

function defaultSchema(now = Date.now()) {
  const timestamp = nowIso(now);
  return {
    schemaVersion: SCHEMA_VERSION,
    bookmarks: rootBookmarkNodes(timestamp),
    history: [],
    downloads: [],
    settings: defaultSettings(),
    permissions: {},
    sessionRestore: null,
  };
}

function normalizeHistoryEntry(entry, fallbackTime) {
  const url = normalizeHistoryUrl(entry?.url);
  if (!entry || !url) return null;
  const visitedAt = validTimestamp(entry.visitedAt, null);
  if (!visitedAt) return null;
  return {
    id: idValue(entry.id, () => crypto.randomUUID()),
    url,
    title: typeof entry.title === 'string' ? entry.title.slice(0, MAX_BOOKMARK_TITLE_LENGTH) : url,
    visitedAt,
    visitCount: Number.isInteger(entry.visitCount) && entry.visitCount > 0 ? entry.visitCount : 1,
    transition: typeof entry.transition === 'string' ? entry.transition.slice(0, 64) : 'link',
  };
}

function downloadDomain(value) {
  if (typeof value !== 'string' || !value) return '';
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'blob:') {
      try { return new URL(parsed.pathname).hostname || ''; } catch { return ''; }
    }
    return parsed.hostname || '';
  } catch {
    return '';
  }
}

const DOWNLOAD_URL_PROTOCOLS = new Set(['http:', 'https:', 'blob:', 'data:', 'file:']);
const MAX_DOWNLOAD_HTTP_URL_LENGTH = 32768;

function normalizeDownloadUrl(value) {
  // Downloads often originate from blob:/data: URLs (backup codes, generated
  // exports, canvas saves), long signed http(s) URLs, or file: URLs.
  // Rejecting them cancels the download in DownloadManager. For data: URLs of
  // any size, persist only the media-type header ("data:<mediatype>,") so
  // large exports never fail persistence and sensitive payloads (like 2FA
  // backup codes) are never stored in plaintext in data.json.
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^data:/i.test(trimmed)) {
    const comma = trimmed.indexOf(',');
    if (comma === -1) return null;
    const header = trimmed.slice(0, comma);
    if (/[\u0000-\u001f\u007f]/.test(header)) return null;
    return `${header.slice(0, 255)},`;
  }
  if (trimmed.length > MAX_DOWNLOAD_HTTP_URL_LENGTH) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        const stripped = `${parsed.origin}${parsed.pathname}`.slice(0, 8192);
        return normalizeHttpUrl(stripped);
      }
    } catch {}
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      if (trimmed.length <= 8192) return normalizeHttpUrl(trimmed);
      return parsed.href;
    }
    if (!DOWNLOAD_URL_PROTOCOLS.has(parsed.protocol) || trimmed.length > 8192) return null;
    return trimmed;
  } catch {
    return null;
  }
}

function normalizeDownloadEntry(entry, fallbackTime, { reconcileActive = false } = {}) {
  if (!entry || typeof entry !== 'object' || !normalizeDownloadUrl(entry.url) || typeof entry.filename !== 'string' || !entry.filename.trim()) return null;
  const startedAt = validTimestamp(entry.startedAt, fallbackTime);
  const sourceState = ALLOWED_DOWNLOAD_STATES.has(entry.state) ? entry.state : 'interrupted';
  const state = reconcileActive && ACTIVE_DOWNLOAD_STATES.has(sourceState) ? 'interrupted' : sourceState;
  const endedAt = entry.endedAt ? validTimestamp(entry.endedAt, null) : (state === 'interrupted' && sourceState !== 'interrupted' ? fallbackTime : null);
  return {
    id: idValue(entry.id, () => crypto.randomUUID()),
    url: normalizeDownloadUrl(entry.url),
    filename: entry.filename.slice(0, 255),
    targetPath: typeof entry.targetPath === 'string' ? entry.targetPath : typeof entry.path === 'string' ? entry.path : '',
    startedAt,
    endedAt,
    receivedBytes: Number.isFinite(Number(entry.receivedBytes)) ? Math.max(0, Number(entry.receivedBytes)) : 0,
    totalBytes: Number.isFinite(Number(entry.totalBytes)) ? Math.max(0, Number(entry.totalBytes)) : 0,
    state,
    dangerCapability: 'unavailable',
    sourceDomain: typeof entry.sourceDomain === 'string' ? entry.sourceDomain.slice(0, 255) : downloadDomain(entry.url),
    sourceTabId: typeof entry.sourceTabId === 'string' ? entry.sourceTabId.slice(0, 128) : null,
    previousAttemptId: typeof entry.previousAttemptId === 'string' ? entry.previousAttemptId.slice(0, 128) : null,
    speedBytesPerSecond: Number.isFinite(Number(entry.speedBytesPerSecond)) ? Math.max(0, Number(entry.speedBytesPerSecond)) : null,
    etaSeconds: Number.isFinite(Number(entry.etaSeconds)) ? Math.max(0, Number(entry.etaSeconds)) : null,
    errorMessage: typeof entry.errorMessage === 'string' ? entry.errorMessage.slice(0, 512) : null,
  };
}

function normalizeBookmarkEntry(entry, index, timestamp, idFactory) {
  if (!entry || typeof entry !== 'object') return null;
  const type = entry.type === 'folder' ? 'folder' : 'bookmark';
  const url = type === 'bookmark' ? normalizeHttpUrl(entry.url) : null;
  if (type === 'bookmark' && !url) return null;
  const id = idValue(entry.id, idFactory);
  const parentId = typeof entry.parentId === 'string' && entry.parentId.length > 0 && entry.parentId.length <= 128
    ? entry.parentId
    : 'root-other';
  return {
    id,
    type,
    parentId,
    index: Number.isInteger(entry.index) && entry.index >= 0 ? entry.index : index,
    title: typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim().slice(0, MAX_BOOKMARK_TITLE_LENGTH) : type === 'folder' ? 'Folder' : url,
    url,
    favicon: type === 'bookmark' ? normalizeFaviconUrl(entry.favicon) : '',
    createdAt: validTimestamp(entry.createdAt, timestamp),
    updatedAt: validTimestamp(entry.updatedAt, timestamp),
  };
}

function normalizeBookmarkIndices(bookmarks, timestamp = null, { touch = false } = {}) {
  const byParent = new Map();
  for (let order = 0; order < bookmarks.length; order += 1) {
    const item = bookmarks[order];
    const parentId = item.parentId || null;
    let siblings = byParent.get(parentId);
    if (!siblings) {
      siblings = [];
      byParent.set(parentId, siblings);
    }
    siblings.push({ item, order });
  }
  for (const siblings of byParent.values()) {
    siblings.sort((left, right) => Number(left.item.index) - Number(right.item.index)
      || left.order - right.order
      || String(left.item.title).localeCompare(String(right.item.title)));
    for (let index = 0; index < siblings.length; index += 1) {
      const item = siblings[index].item;
      item.index = index;
      if (touch && timestamp) item.updatedAt = timestamp;
    }
  }
}

function normalizeSessionRestore(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Array.isArray(input.windows)) return null;
  const windows = [];
  const windowCount = Math.min(16, input.windows.length);
  for (let windowIndex = 0; windowIndex < windowCount; windowIndex += 1) {
    const windowEntry = input.windows[windowIndex];
    if (!windowEntry || typeof windowEntry !== 'object' || !Array.isArray(windowEntry.tabs)) continue;
    const tabs = [];
    const tabCount = Math.min(200, windowEntry.tabs.length);
    for (let tabIndex = 0; tabIndex < tabCount; tabIndex += 1) {
      const tab = windowEntry.tabs[tabIndex];
      if (!tab || typeof tab !== 'object' || !(validHttpUrl(tab.url) || (typeof tab.url === 'string' && tab.url.length <= 8192 && /^chrome-extension:\/\/[a-p]{32}\//.test(tab.url)))) continue;
      tabs.push({
        id: idValue(tab.id, () => crypto.randomUUID()),
        url: tab.url,
        title: typeof tab.title === 'string' && tab.title.trim() ? tab.title.slice(0, 1024) : tab.url,
        favicon: normalizeFaviconUrl(tab.favicon),
        pinned: tab.pinned === true,
        groupId: typeof tab.groupId === 'string' && tab.groupId.length <= 128 ? tab.groupId : null,
      });
    }
    const groups = [];
    if (Array.isArray(windowEntry.groups)) {
      const groupCount = Math.min(50, windowEntry.groups.length);
      for (let groupIndex = 0; groupIndex < groupCount; groupIndex += 1) {
        const group = windowEntry.groups[groupIndex];
        if (!group || typeof group !== 'object') continue;
        groups.push({
          id: idValue(group.id, () => 'restore-group-' + windowIndex + '-' + groupIndex),
          title: typeof group.title === 'string' ? group.title.slice(0, 80) : 'Group',
          color: typeof group.color === 'string' ? group.color.slice(0, 32) : 'blue',
          collapsed: group.collapsed === true,
          order: Number.isInteger(group.order) && group.order >= 0 ? group.order : groupIndex,
        });
      }
    }
    windows.push({
      windowId: idValue(windowEntry.windowId, () => 'restore-window-' + windowIndex),
      activeTabId: typeof windowEntry.activeTabId === 'string' ? windowEntry.activeTabId.slice(0, 128) : tabs[0]?.id || null,
      tabs,
      groups,
    });
  }
  return { windows, cleanExit: input.cleanExit === true };
}

function sanitizeV2(input, options = {}) {
  const timestamp = nowIso(options.now || Date.now());
  const idFactory = options.idFactory || (() => crypto.randomUUID());
  const result = defaultSchema(timestamp);
  const bookmarks = Array.isArray(input.bookmarks) ? input.bookmarks : [];
  const usedIds = new Set(ROOT_BOOKMARK_IDS);
  const normalized = [];
  for (let index = 0; index < bookmarks.length; index += 1) {
    const source = bookmarks[index];
    if (!source || source.id === 'root-bar' || source.id === 'root-other') continue;
    const item = normalizeBookmarkEntry(source, index, timestamp, idFactory);
    if (!item) continue;
    if (usedIds.has(item.id)) {
      let id = idFactory();
      while (usedIds.has(id)) id = crypto.randomUUID();
      item.id = id;
    }
    usedIds.add(item.id);
    normalized.push(item);
  }
  const folderIds = new Set(ROOT_BOOKMARK_IDS);
  for (const item of normalized) if (item.type === 'folder') folderIds.add(item.id);
  const normalizedById = new Map();
  for (const item of normalized) normalizedById.set(item.id, item);
  for (const item of normalized) {
    if (!folderIds.has(item.parentId) || item.parentId === item.id) {
      item.parentId = 'root-other';
      continue;
    }
    const seen = new Set([item.id]);
    let parentId = item.parentId;
    let cyclic = false;
    while (parentId && !ROOT_BOOKMARK_ID_SET.has(parentId)) {
      if (seen.has(parentId)) {
        cyclic = true;
        break;
      }
      seen.add(parentId);
      parentId = normalizedById.get(parentId)?.parentId || null;
    }
    if (cyclic) item.parentId = 'root-other';
  }
  result.bookmarks.push(...normalized);
  normalizeBookmarkIndices(result.bookmarks);
  result.history = [];
  for (const entry of Array.isArray(input.history) ? input.history : []) {
    if (result.history.length >= MAX_HISTORY_ROWS) break;
    const normalizedEntry = normalizeHistoryEntry(entry, timestamp);
    if (normalizedEntry) result.history.push(normalizedEntry);
  }
  result.downloads = [];
  for (const entry of Array.isArray(input.downloads) ? input.downloads : []) {
    if (result.downloads.length >= MAX_DOWNLOAD_ROWS) break;
    const normalizedEntry = normalizeDownloadEntry(entry, timestamp, { reconcileActive: true });
    if (normalizedEntry) result.downloads.push(normalizedEntry);
  }
  result.settings = normalizeSettings(input.settings);
  if (input.permissions && typeof input.permissions === 'object' && !Array.isArray(input.permissions)) {
    for (const [origin, decision] of Object.entries(input.permissions)) {
      if (!/^https?:\/\/[^\s/]+(?::\d+)?$/i.test(origin)) continue;
      if (!decision || typeof decision !== 'object') continue;
      result.permissions[origin] = { ...clone(decision), updatedAt: validTimestamp(decision.updatedAt, timestamp) };
    }
  }
  result.sessionRestore = normalizeSessionRestore(input.sessionRestore);
  return result;
}

function migrateStoreData(input, options = {}) {
  const timestamp = nowIso(options.now || Date.now());
  const source = input && typeof input === 'object' ? input : {};
  if (source.schemaVersion === SCHEMA_VERSION) {
    return { data: sanitizeV2(source, options), migrated: false, backupRequired: false, backupData: null };
  }
  const idFactory = options.idFactory || (() => crypto.randomUUID());
  const data = defaultSchema(timestamp);
  const favorites = Array.isArray(source.favorites) ? source.favorites : [];
  favorites.forEach((favorite, index) => {
    if (!favorite || !validHttpUrl(favorite.url)) return;
    const createdAt = validTimestamp(favorite.addedAt, timestamp);
    data.bookmarks.push({
      id: idValue(favorite.id, idFactory),
      type: 'bookmark',
      parentId: 'root-other',
      index,
      title: typeof favorite.title === 'string' && favorite.title.trim() ? favorite.title.trim().slice(0, 1024) : favorite.url,
      url: favorite.url,
      createdAt,
      updatedAt: createdAt,
    });
  });
  normalizeBookmarkIndices(data.bookmarks);
  data.history = [];
  for (const entry of Array.isArray(source.history) ? source.history : []) {
    const normalizedEntry = normalizeHistoryEntry(entry, timestamp);
    if (normalizedEntry && data.history.length < MAX_HISTORY_ROWS) data.history.push(normalizedEntry);
  }
  data.downloads = [];
  for (const entry of Array.isArray(source.downloads) ? source.downloads : []) {
    const normalizedEntry = normalizeDownloadEntry(entry, timestamp, { reconcileActive: true });
    if (normalizedEntry && data.downloads.length < MAX_DOWNLOAD_ROWS) data.downloads.push(normalizedEntry);
  }
  return { data, migrated: true, backupRequired: true, backupData: source };
}

function safeTimestampForFilename(value) {
  return nowIso(value).replace(/[^0-9A-Za-z_-]/g, '-');
}

const NETSCAPE_ALLOWED_TAGS = new Set(['dl', 'dt', 'h3', 'a']);
const NETSCAPE_PASSTHROUGH_TAGS = new Set(['html', 'head', 'body', 'p', 'meta', 'title', 'link', 'br', 'hr', 'b', 'i', 'em', 'strong', 'span', 'font', 'center']);
const HTML_ENTITIES = Object.freeze({ amp: '&', apos: "'", gt: '>', lt: '<', nbsp: '\u00a0', quot: '"' });

function importLimit(message) {
  throw new StoreError('BOOKMARK_IMPORT_LIMIT', message);
}

function decodeHtmlEntities(value) {
  const source = String(value || '');
  let output = '';
  let cursor = 0;
  while (cursor < source.length) {
    if (source[cursor] !== '&') {
      output += source[cursor];
      cursor += 1;
      continue;
    }
    const end = source.indexOf(';', cursor + 1);
    if (end < 0 || end - cursor > 16) {
      output += source[cursor];
      cursor += 1;
      continue;
    }
    const entity = source.slice(cursor + 1, end);
    let decoded = HTML_ENTITIES[entity.toLowerCase()];
    if (decoded === undefined && entity.startsWith('#x')) {
      const codePoint = Number.parseInt(entity.slice(2), 16);
      if (Number.isFinite(codePoint)) decoded = String.fromCodePoint(Math.min(0x10ffff, Math.max(0, codePoint)));
    } else if (decoded === undefined && entity.startsWith('#X')) {
      const codePoint = Number.parseInt(entity.slice(2), 16);
      if (Number.isFinite(codePoint)) decoded = String.fromCodePoint(Math.min(0x10ffff, Math.max(0, codePoint)));
    } else if (decoded === undefined && entity.startsWith('#')) {
      const codePoint = Number.parseInt(entity.slice(1), 10);
      if (Number.isFinite(codePoint)) decoded = String.fromCodePoint(Math.min(0x10ffff, Math.max(0, codePoint)));
    }
    if (decoded === undefined) {
      output += source.slice(cursor, end + 1);
      cursor = end + 1;
    } else {
      output += decoded;
      cursor = end + 1;
    }
  }
  return output;
}

function cleanBookmarkText(value, fallback = '') {
  const cleaned = decodeHtmlEntities(value).replace(/\s+/g, ' ').trim().slice(0, MAX_BOOKMARK_TITLE_LENGTH);
  return cleaned || fallback;
}

function findTagEnd(source, start) {
  let quote = '';
  for (let cursor = start; cursor < source.length; cursor += 1) {
    const character = source[cursor];
    if (quote) {
      if (character === quote) quote = '';
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      return cursor;
    }
  }
  return source.length - 1;
}

function isTagNameCharacter(character) {
  return Boolean(character) && /[A-Za-z0-9:-]/.test(character);
}

function parseNetscapeTag(source, start) {
  const end = findTagEnd(source, start + 1);
  let cursor = start + 1;
  let closing = false;
  if (source[cursor] === '/') {
    closing = true;
    cursor += 1;
  }
  while (cursor < end && /\s/.test(source[cursor])) cursor += 1;
  const nameStart = cursor;
  while (cursor < end && isTagNameCharacter(source[cursor])) cursor += 1;
  const name = source.slice(nameStart, cursor).toLowerCase();
  const attributes = {};
  while (!closing && cursor < end) {
    while (cursor < end && /\s/.test(source[cursor])) cursor += 1;
    if (cursor >= end || source[cursor] === '/') break;
    const keyStart = cursor;
    while (cursor < end && isTagNameCharacter(source[cursor])) cursor += 1;
    const key = source.slice(keyStart, cursor).toLowerCase();
    if (!key) {
      cursor += 1;
      continue;
    }
    while (cursor < end && /\s/.test(source[cursor])) cursor += 1;
    let value = '';
    if (source[cursor] === '=') {
      cursor += 1;
      while (cursor < end && /\s/.test(source[cursor])) cursor += 1;
      const quote = source[cursor] === '"' || source[cursor] === "'" ? source[cursor++] : '';
      const valueStart = cursor;
      if (quote) {
        while (cursor < end && source[cursor] !== quote) cursor += 1;
        value = source.slice(valueStart, cursor);
        if (source[cursor] === quote) cursor += 1;
      } else {
        while (cursor < end && !/\s/.test(source[cursor]) && source[cursor] !== '/') cursor += 1;
        value = source.slice(valueStart, cursor);
      }
    }
    attributes[key] = decodeHtmlEntities(value);
  }
  return { end, name, closing, attributes, selfClosing: /\/\s*$/.test(source.slice(start + 1, end)) };
}

function tokenizeNetscapeBookmarks(source) {
  const tokens = [];
  const lowerSource = source.toLowerCase();
  let cursor = 0;
  while (cursor < source.length) {
    const open = source.indexOf('<', cursor);
    if (open < 0) {
      if (cursor < source.length) tokens.push({ type: 'text', value: source.slice(cursor) });
      break;
    }
    if (open > cursor) tokens.push({ type: 'text', value: source.slice(cursor, open) });
    if (source.startsWith('<!--', open)) {
      const commentEnd = source.indexOf('-->', open + 4);
      cursor = commentEnd < 0 ? source.length : commentEnd + 3;
      continue;
    }
    if (source[open + 1] === '!' || source[open + 1] === '?') {
      cursor = findTagEnd(source, open + 1) + 1;
      continue;
    }
    const tag = parseNetscapeTag(source, open);
    cursor = tag.end + 1;
    if (!tag.name) continue;
    if (!tag.closing && (tag.name === 'script' || tag.name === 'style')) {
      const closeStart = lowerSource.indexOf(`</${tag.name}`, cursor);
      cursor = closeStart < 0 ? source.length : findTagEnd(source, closeStart + 1) + 1;
      continue;
    }
    if (NETSCAPE_ALLOWED_TAGS.has(tag.name)) {
      tokens.push({ type: tag.closing ? 'close' : 'open', name: tag.name, attributes: tag.attributes });
      continue;
    }
    if (NETSCAPE_PASSTHROUGH_TAGS.has(tag.name) || tag.selfClosing) continue;
    const closeStart = lowerSource.indexOf(`</${tag.name}`, cursor);
    cursor = closeStart < 0 ? source.length : findTagEnd(source, closeStart + 1) + 1;
  }
  return tokens;
}

function parseNetscapeBookmarks(input) {
  if (typeof input !== 'string') throw new StoreError('INVALID_BOOKMARK_IMPORT', 'Bookmark import must be text');
  if (Buffer.byteLength(input, 'utf8') > MAX_BOOKMARK_IMPORT_BYTES) importLimit('Bookmark import exceeds 10 MiB');
  const tokens = tokenizeNetscapeBookmarks(input);
  const roots = [];
  const stack = [];
  let current = roots;
  let folderDepth = 0;
  let pendingFolderTitle = null;
  let capture = null;
  let nodeCount = 0;
  const addNode = (node) => {
    nodeCount += 1;
    if (nodeCount > MAX_BOOKMARK_IMPORT_NODES) importLimit('Bookmark import exceeds 50,000 nodes');
    current.push(node);
  };
  for (const token of tokens) {
    if (capture) {
      if (token.type === 'close' && token.name === capture.type) {
        if (capture.type === 'h3') pendingFolderTitle = cleanBookmarkText(capture.text, 'Imported Folder');
        if (capture.type === 'a') {
          const href = capture.attributes.href || '';
          const url = normalizeHttpUrl(href) || (typeof href === 'string' && href.startsWith('file:') ? href : null);
          const icon = capture.attributes.icon || capture.attributes.ICON || '';
          const favicon = normalizeFaviconUrl(icon);
          if (url) addNode({ type: 'bookmark', title: cleanBookmarkText(capture.text, url), url, ...(favicon ? { favicon } : {}) });
        }
        capture = null;
      } else if (token.type === 'text') capture.text += token.value;
      continue;
    }
    if (token.type === 'open' && token.name === 'h3') {
      capture = { type: 'h3', text: '', attributes: token.attributes };
    } else if (token.type === 'open' && token.name === 'a') {
      capture = { type: 'a', text: '', attributes: token.attributes };
    } else if (token.type === 'open' && token.name === 'dl') {
      if (pendingFolderTitle !== null) {
        if (folderDepth >= MAX_BOOKMARK_IMPORT_DEPTH) importLimit('Bookmark import exceeds folder depth 32');
        const folder = { type: 'folder', title: pendingFolderTitle, children: [] };
        addNode(folder);
        stack.push({ current, folderDepth });
        current = folder.children;
        folderDepth += 1;
        pendingFolderTitle = null;
      } else stack.push({ current, folderDepth });
    } else if (token.type === 'close' && token.name === 'dl' && stack.length) {
      const frame = stack.pop();
      current = frame.current;
      folderDepth = frame.folderDepth;
    }
  }
  return roots;
}

function escapeBookmarkHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

function exportNetscapeBookmarks(nodes = []) {
  const lines = [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>Bookmarks</TITLE>',
    '<H1>Bookmarks</H1>',
    '<DL><p>',
  ];
  const write = (items, depth) => {
    const indent = '  '.repeat(depth);
    for (const item of items) {
      if (item.type === 'folder') {
        lines.push(`${indent}<DT><H3>${escapeBookmarkHtml(item.title || 'Folder')}</H3>`);
        lines.push(`${indent}<DL><p>`);
        write(Array.isArray(item.children) ? item.children : [], depth + 1);
        lines.push(`${indent}</DL><p>`);
      } else if (normalizeHttpUrl(item.url) || (typeof item.url === 'string' && item.url.startsWith('file:'))) {
        const url = normalizeHttpUrl(item.url) || item.url;
        const iconAttr = item.favicon ? ` ICON="${escapeBookmarkHtml(item.favicon)}"` : '';
        lines.push(`${indent}<DT><A HREF="${escapeBookmarkHtml(url)}"${iconAttr}>${escapeBookmarkHtml(item.title || item.url)}</A>`);
      }
    }
  };
  write(Array.isArray(nodes) ? nodes : [], 1);
  lines.push('</DL><p>');
  return `${lines.join('\n')}\n`;
}

class Store {
  constructor({ filePath, fsModule = fs, pathModule = path, now = () => new Date(), idFactory } = {}) {
    if (!filePath) throw new StoreError('STORE_PATH_REQUIRED', 'A store file path is required');
    this.filePath = filePath;
    this.fs = fsModule;
    this.path = pathModule;
    this.now = now;
    this.idFactory = idFactory || (() => crypto.randomUUID());
    this.data = defaultSchema(this.now);
    this.saveTimer = null;
    this.writeGeneration = 0;
    this.lastLoad = null;
    this.lastFlush = null;
    this.recoveryNotice = null;
    this.lastHistoryPruneDay = null;
    this.historyIndex = new Map();
    this.historyTermsById = new Map();
    this.historyIndexTimeZone = null;
    this.historyIndexSource = null;
    this.historyIndexDirty = true;
    this.bookmarkRevision = 0;
    this.historyRevision = 0;
    this.settingsRevision = 0;
    this.permissionsRevision = 0;
    this.bookmarkListCache = null;
    this.downloadIndex = new Map();
    this.lastSessionRestoreSerialized = null;
  }

  rebuildDownloadIndex() {
    this.downloadIndex.clear();
    for (const record of this.data.downloads || []) if (!this.downloadIndex.has(record.id)) this.downloadIndex.set(record.id, record);
    return this.downloadIndex;
  }

  invalidateBookmarkList() {
    this.bookmarkRevision += 1;
    this.bookmarkListCache = null;
  }

  bumpAllRevisions() {
    this.historyRevision += 1;
    this.settingsRevision += 1;
    this.permissionsRevision += 1;
  }

  load() {
    if (!this.fs.existsSync(this.filePath)) {
      this.data = defaultSchema(this.now);
      this.invalidateBookmarkList();
      this.bumpAllRevisions();
      this.rebuildDownloadIndex();
      this.lastHistoryPruneDay = null;
      this.markHistoryIndexDirty();
      this.lastLoad = { data: this.data, migrated: false, corrupt: false, backupPath: null, notice: null };
      return this.lastLoad;
    }
    let parsed;
    try {
      parsed = JSON.parse(this.fs.readFileSync(this.filePath, 'utf8'));
    } catch (error) {
      const corruptPath = `${this.filePath}.corrupt-${safeTimestampForFilename(this.now())}.json`;
      this.fs.renameSync(this.filePath, corruptPath);
      this.data = defaultSchema(this.now);
      this.invalidateBookmarkList();
      this.bumpAllRevisions();
      this.rebuildDownloadIndex();
      this.lastHistoryPruneDay = null;
      this.markHistoryIndexDirty();
      this.lastLoad = {
        data: this.data,
        migrated: false,
        corrupt: true,
        corruptPath,
        backupPath: null,
        notice: { code: 'STORE_RECOVERED', message: 'ChatGPT recovered an unreadable data file; a fresh store is in use.' },
        errorCode: error.code || 'INVALID_JSON',
      };
      return this.lastLoad;
    }
    const result = migrateStoreData(parsed, { now: this.now, idFactory: this.idFactory });
    this.data = result.data;
    this.invalidateBookmarkList();
    this.rebuildDownloadIndex();
    this.lastHistoryPruneDay = null;
    this.markHistoryIndexDirty();
    this.historyRevision += 1;
    const prunedHistory = this.pruneHistory({ persist: false, force: true });
    if (prunedHistory) this.scheduleSave();
    let backupPath = null;
    if (result.backupRequired) {
      backupPath = this.path.join(this.path.dirname(this.filePath), `${this.path.basename(this.filePath, this.path.extname(this.filePath))}.v1-backup.json`);
      if (!this.fs.existsSync(backupPath)) this.writeAtomicPath(backupPath, JSON.stringify(result.backupData, null, 2));
      this.flush();
    }
    this.lastLoad = { data: this.data, migrated: result.migrated, corrupt: false, backupPath, notice: null };
    return this.lastLoad;
  }

  writeAtomicPath(targetPath, text) {
    const temporaryPath = `${targetPath}.${process.pid}.${Date.now()}.${crypto.randomUUID()}.tmp`;
    this.fs.mkdirSync(this.path.dirname(targetPath), { recursive: true });
    let descriptor = null;
    let committed = false;
    try {
      descriptor = this.fs.openSync(temporaryPath, 'wx', 0o600);
      this.fs.writeFileSync(descriptor, text, 'utf8');
      this.fs.fsyncSync(descriptor);
      this.fs.closeSync(descriptor);
      descriptor = null;
      this.fs.renameSync(temporaryPath, targetPath);
      committed = true;
    } finally {
      if (descriptor !== null) {
        try { this.fs.closeSync(descriptor); } catch { /* Preserve the original write failure. */ }
      }
      if (!committed) {
        try { this.fs.unlinkSync(temporaryPath); } catch { /* The temp file may not have been created. */ }
      }
    }
  }

  async writeAtomicPathAsync(targetPath, text, generation) {
    const fsp = this.fs.promises;
    const temporaryPath = `${targetPath}.${process.pid}.${Date.now()}.${crypto.randomUUID()}.tmp`;
    await fsp.mkdir(this.path.dirname(targetPath), { recursive: true });
    let handle = null;
    let committed = false;
    try {
      handle = await fsp.open(temporaryPath, 'wx', 0o600);
      await handle.writeFile(text, 'utf8');
      await handle.sync?.();
      await handle.close();
      handle = null;
      if (generation !== this.writeGeneration) return false;
      await fsp.rename(temporaryPath, targetPath);
      committed = true;
      return true;
    } finally {
      if (handle !== null) {
        try { await handle.close(); } catch { /* Preserve the original write failure. */ }
      }
      if (!committed) {
        try { await fsp.unlink(temporaryPath); } catch { /* The temp file may not have been created. */ }
      }
    }
  }

  recordFlushSuccess() {
    this.lastFlush = { ok: true, at: nowIso(this.now) };
    this.recoveryNotice = null;
    return true;
  }

  recordFlushError(error) {
    this.lastFlush = { ok: false, at: nowIso(this.now), code: error?.code || 'STORE_WRITE_FAILED' };
    this.recoveryNotice = {
      code: 'STORE_WRITE_FAILED',
      message: 'ChatGPT could not save local data. The previous data file was preserved; retry after storage is available.',
      at: this.lastFlush.at,
    };
    if (this.lastLoad) this.lastLoad.notice = this.recoveryNotice;
    return this.recoveryNotice.message;
  }

  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.assertCanPersist({ privateMode: false });
    this.writeGeneration += 1;
    try {
      this.writeAtomicPath(this.filePath, JSON.stringify(this.data));
      return this.recordFlushSuccess();
    } catch (error) {
      throw new StoreError('STORE_WRITE_FAILED', this.recordFlushError(error));
    }
  }

  async flushAsync(generation = ++this.writeGeneration) {
    this.assertCanPersist({ privateMode: false });
    const serialized = JSON.stringify(this.data);
    try {
      const committed = await this.writeAtomicPathAsync(this.filePath, serialized, generation);
      if (committed && generation === this.writeGeneration) this.recordFlushSuccess();
      return committed;
    } catch (error) {
      if (generation === this.writeGeneration) this.recordFlushError(error);
      throw new StoreError('STORE_WRITE_FAILED', this.recoveryNotice?.message || 'ChatGPT could not save local data.');
    }
  }

  scheduleSave(delayMs = 600) {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      if (this.fs.promises?.open && this.fs.promises?.rename) {
        const generation = ++this.writeGeneration;
        this.flushAsync(generation).catch(() => { /* The recovery notice is exposed to the next state render. */ });
      } else {
        try { this.flush(); } catch { /* The recovery notice is exposed to the next state render. */ }
      }
    }, Math.max(0, delayMs));
    this.saveTimer.unref?.();
  }

  setData(data, { privateMode = false } = {}) {
    this.assertCanPersist({ privateMode });
    if (!data || data.schemaVersion !== SCHEMA_VERSION) throw new StoreError('INVALID_SCHEMA', 'Only schema version 2 can be persisted');
    this.data = sanitizeV2(data, { now: this.now, idFactory: this.idFactory });
    this.invalidateBookmarkList();
    this.lastSessionRestoreSerialized = null;
    this.bumpAllRevisions();
    this.rebuildDownloadIndex();
    this.lastHistoryPruneDay = null;
    this.markHistoryIndexDirty();
    this.pruneHistory({ persist: false, force: true });
  }

  getSettingsRaw() {
    return this.data.settings;
  }

  getSettings() {
    return clone(this.data.settings);
  }

  getSessionRestore() {
    return clone(this.data.sessionRestore);
  }

  setSessionRestore(snapshot, { privateMode = false } = {}) {
    this.assertCanPersist({ privateMode });
    const normalized = normalizeSessionRestore(snapshot);
    const next = normalized ? { ...normalized, cleanExit: false } : null;
    const nextSerialized = JSON.stringify(next);
    if (this.lastSessionRestoreSerialized === nextSerialized) return this.getSessionRestore();
    this.lastSessionRestoreSerialized = nextSerialized;
    this.data.sessionRestore = next;
    this.scheduleSave();
    return this.getSessionRestore();
  }

  markSessionUnclean() {
    if (!this.data.sessionRestore || this.data.sessionRestore.cleanExit === false) return false;
    this.data.sessionRestore.cleanExit = false;
    this.lastSessionRestoreSerialized = null;
    this.scheduleSave(0);
    return true;
  }

  markCleanExit() {
    if (!this.data.sessionRestore || this.data.sessionRestore.cleanExit === true) return false;
    this.data.sessionRestore.cleanExit = true;
    this.lastSessionRestoreSerialized = null;
    this.scheduleSave();
    return true;
  }

  clearSessionRestore({ privateMode = false } = {}) {
    this.assertCanPersist({ privateMode });
    const changed = this.data.sessionRestore !== null;
    this.data.sessionRestore = null;
    if (changed) this.scheduleSave();
    return changed;
  }

  updateSetting(section, key, value, { privateMode = false } = {}) {
    if (privateMode && PRIVATE_ONLY_SETTINGS_SECTIONS.has(section) && !(section === 'privacy' && PRIVATE_ALLOWED_PRIVACY_KEYS.has(key))) {
      this.assertCanPersist({ privateMode });
    }
    const normalized = validateSettingValue(section, key, value);
    this.data.settings[section][key] = normalized;
    this.settingsRevision += 1;
    if (section === 'privacy' && key === 'historyRetentionDays') this.pruneHistory({ force: true });
    this.scheduleSave();
    return this.getSettings();
  }

  resetSettingsSection(section, { privateMode = false } = {}) {
    if (!Object.hasOwn(SETTING_DEFINITIONS, section)) throw new StoreError('UNKNOWN_SETTING_SECTION', `Unknown settings section: ${section}`);
    if (privateMode && PRIVATE_ONLY_SETTINGS_SECTIONS.has(section)) this.assertCanPersist({ privateMode });
    this.data.settings[section] = clone(DEFAULT_SETTINGS[section]);
    this.settingsRevision += 1;
    if (section === 'privacy') this.pruneHistory({ force: true });
    this.scheduleSave();
    return this.getSettings();
  }

  assertCanPersist({ privateMode = false } = {}) {
    if (privateMode) throw new StoreError('PRIVATE_DATA_NOT_PERSISTED', 'Private-window data is never persisted');
    return true;
  }

  markHistoryIndexDirty() {
    this.historyIndexDirty = true;
    this.historyIndexSource = null;
    if (this.historyIndex.size) this.historyIndex.clear();
    if (this.historyTermsById.size) this.historyTermsById.clear();
  }

  rebuildHistoryIndex({ timeZone = undefined, force = true } = {}) {
    if (!force && !this.historyIndexDirty && this.historyIndexTimeZone === timeZone && this.historyIndexSource === this.data.history) return this.historyIndex;
    if (force) this.historyRevision += 1;
    this.historyIndex = new Map();
    this.historyTermsById = new Map();
    this.historyIndexTimeZone = timeZone;
    this.historyIndexSource = this.data.history;
    this.historyIndexDirty = false;
    for (const entry of this.data.history || []) this.indexHistoryEntry(entry, timeZone);
    return this.historyIndex;
  }

  indexHistoryEntry(entry, timeZone = this.historyIndexTimeZone) {
    if (this.historyIndexDirty) return;
    const fields = historySearchFields(entry, timeZone);
    const terms = new Set();
    for (const term of fields.split(/\s+/)) if (term) terms.add(term);
    terms.add(fields);
    this.historyTermsById.set(entry.id, terms);
    for (const term of terms) {
      let ids = this.historyIndex.get(term);
      if (!ids) {
        ids = new Set();
        this.historyIndex.set(term, ids);
      }
      ids.add(entry.id);
    }
  }

  removeHistoryIndexEntry(entry) {
    const terms = this.historyTermsById.get(entry?.id);
    if (!terms) return false;
    for (const term of terms) {
      const ids = this.historyIndex.get(term);
      if (!ids) continue;
      ids.delete(entry.id);
      if (!ids.size) this.historyIndex.delete(term);
    }
    this.historyTermsById.delete(entry.id);
    return true;
  }

  pruneHistory({ now = this.now, persist = true, force = false } = {}) {
    const current = new Date(nowIso(now)).getTime();
    if (!Number.isFinite(current)) return 0;
    const currentDay = new Date(current).toISOString().slice(0, 10);
    const shouldPruneByRetention = force || this.lastHistoryPruneDay !== currentDay;
    const before = this.data.history.length;
    let changed = false;
    if (shouldPruneByRetention) {
      const retention = this.data.settings?.privacy?.historyRetentionDays;
      if (retention === 'forever') {
        // Forever still participates in the daily maintenance guard and cap.
      } else {
        const cutoff = current - Number(retention || 90) * 24 * 60 * 60 * 1000;
        this.data.history = this.data.history.filter((entry) => {
          const visitedAt = new Date(entry.visitedAt).getTime();
          return Number.isFinite(visitedAt) && visitedAt >= cutoff;
        });
      }
      this.lastHistoryPruneDay = currentDay;
      changed = before !== this.data.history.length;
    }
    if (this.data.history.length > MAX_HISTORY_ROWS) {
      this.data.history = this.data.history.slice(0, MAX_HISTORY_ROWS);
      changed = true;
    }
    if (changed) {
      this.historyRevision += 1;
      this.markHistoryIndexDirty();
      if (persist) this.scheduleSave();
    }
    return before - this.data.history.length;
  }

  clearHistory(range = 'all-time', { now = this.now } = {}) {
    if (!HISTORY_CLEAR_RANGES.includes(range)) throw new StoreError('INVALID_HISTORY_RANGE', 'Unsupported history clear range');
    const cutoff = historyRangeCutoff(range, now);
    if (cutoff === null) throw new StoreError('INVALID_HISTORY_RANGE', 'History clear range has no valid cutoff');
    const before = this.data.history.length;
    this.data.history = range === 'all-time'
      ? []
      : this.data.history.filter((item) => {
        const visitedAt = new Date(item.visitedAt).getTime();
        return !Number.isFinite(visitedAt) || visitedAt < cutoff;
      });
    const changed = before !== this.data.history.length;
    if (changed) {
      this.historyRevision += 1;
      this.markHistoryIndexDirty();
      this.scheduleSave();
    }
    return changed;
  }

  removeHistoryById(id) {
    if (typeof id !== 'string' || !id) return false;
    const before = this.data.history.length;
    this.data.history = this.data.history.filter((item) => item.id !== id);
    const changed = before !== this.data.history.length;
    if (changed) {
      this.historyRevision += 1;
      this.markHistoryIndexDirty();
      this.scheduleSave();
    }
    return changed;
  }

  removeHistory({ id, url, visitedAt } = {}) {
    if (typeof id === 'string' && id) return this.removeHistoryById(id);
    const normalized = normalizeHistoryUrl(url);
    const before = this.data.history.length;
    this.data.history = this.data.history.filter((item) => item.url !== normalized || item.visitedAt !== visitedAt);
    const changed = before !== this.data.history.length;
    if (changed) {
      this.historyRevision += 1;
      this.markHistoryIndexDirty();
      this.scheduleSave();
    }
    return changed;
  }

  queryHistory(query = '', { limit = 50000, timeZone = undefined } = {}) {
    this.rebuildHistoryIndex({ timeZone, force: false });
    const terms = new Set();
    for (const term of String(query || '').trim().toLocaleLowerCase().split(/\s+/)) if (term) terms.add(term);
    let candidateIds = null;
    for (const term of terms) {
      const matchingIds = new Set();
      for (const [indexed, ids] of this.historyIndex.entries()) if (indexed.includes(term)) {
        for (const id of ids) matchingIds.add(id);
      }
      if (candidateIds === null) candidateIds = matchingIds;
      else {
        const next = new Set();
        for (const id of candidateIds) if (matchingIds.has(id)) next.add(id);
        candidateIds = next;
      }
      if (!candidateIds.size) break;
    }
    const rows = [];
    for (const entry of this.data.history || []) {
      if (candidateIds !== null && !candidateIds.has(entry.id)) continue;
      rows.push({ entry, visitedMs: new Date(entry.visitedAt).getTime() });
    }
    rows.sort((left, right) => right.visitedMs - left.visitedMs);
    const maxRows = Math.max(1, Math.min(MAX_HISTORY_ROWS, Number(limit) || MAX_HISTORY_ROWS));
    const result = [];
    for (let index = 0; index < rows.length && index < maxRows; index += 1) result.push({ ...rows[index].entry });
    return result;
  }

  historySuggestions(query = '', { limit = 12 } = {}) {
    const result = [];
    for (const entry of this.queryHistory(query, { limit })) result.push({
      id: entry.id,
      title: entry.title,
      url: entry.url,
      visitedAt: entry.visitedAt,
      visitCount: entry.visitCount,
    });
    return result;
  }

  recordVisit({ url, title, privateMode = false, transition = 'link', isMainFrame = true, committed = true, sameDocument = false, previousUrl = '', background = false, failed = false, popupDenied = false } = {}) {
    this.assertCanPersist({ privateMode });
    if (!isMainFrame || !committed || background || failed || popupDenied) return false;
    const normalized = normalizeHistoryUrl(url);
    if (!normalized) return false;
    if (sameDocument && normalizeHistoryUrl(previousUrl)?.replace(/#.*$/, '') === normalized.replace(/#.*$/, '')) return false;
    const visitedAt = nowIso(this.now);
    this.pruneHistory({ now: visitedAt, persist: false });
    const visitedMs = new Date(visitedAt).getTime();
    let existingIndex = -1;
    for (let index = 0; index < this.data.history.length; index += 1) {
      const entry = this.data.history[index];
      if (entry.url === normalized && Math.abs(visitedMs - new Date(entry.visitedAt).getTime()) < 30000) {
        existingIndex = index;
        break;
      }
    }
    if (existingIndex >= 0) {
      const [existing] = this.data.history.splice(existingIndex, 1);
      this.removeHistoryIndexEntry(existing);
      existing.title = typeof title === 'string' && title ? title.slice(0, 1024) : existing.title;
      existing.visitedAt = visitedAt;
      existing.visitCount += 1;
      this.data.history.unshift(existing);
      this.indexHistoryEntry(existing);
    } else {
      const entry = { id: this.idFactory(), url: normalized, title: typeof title === 'string' && title ? title.slice(0, 1024) : normalized, visitedAt, visitCount: 1, transition };
      this.data.history.unshift(entry);
      this.indexHistoryEntry(entry);
      if (this.data.history.length > MAX_HISTORY_ROWS) {
        const removed = this.data.history.pop();
        this.removeHistoryIndexEntry(removed);
      }
    }
    this.historyRevision += 1;
    this.scheduleSave();
    return true;
  }

  listFavorites() {
    const items = this.listBookmarks();
    const byId = new Map();
    for (const item of items) byId.set(item.id, item);
    const pathCache = new Map();
    const folderPathFor = (parentId) => {
      if (!parentId) return '';
      if (pathCache.has(parentId)) return pathCache.get(parentId);
      const chain = [];
      const seen = new Set();
      let current = parentId;
      let path = '';
      while (current && !seen.has(current)) {
        if (pathCache.has(current)) {
          path = pathCache.get(current);
          break;
        }
        seen.add(current);
        const parent = byId.get(current);
        if (!parent) break;
        chain.push(parent);
        current = parent.parentId;
      }
      for (let index = chain.length - 1; index >= 0; index -= 1) {
        const title = chain[index].title == null ? '' : chain[index].title;
        path = path ? `${path} / ${title}` : title;
        pathCache.set(chain[index].id, path);
      }
      if (!pathCache.has(parentId)) pathCache.set(parentId, path);
      return path;
    };
    const folderPath = (item) => {
      return folderPathFor(item.parentId);
    };
    const favorites = [];
    for (const item of items) {
      if (item.type !== 'bookmark') continue;
      favorites.push({
        id: item.id,
        url: item.url,
        title: item.title,
        addedAt: item.createdAt,
        parentId: item.parentId,
        index: item.index,
        folderPath: folderPath(item),
      });
    }
    return favorites;
  }

  listBookmarks() {
    if (this.bookmarkListCache?.revision === this.bookmarkRevision) {
      return this.bookmarkListCache.items.map((item) => ({ ...item }));
    }
    const byParent = new Map();
    for (const item of this.data.bookmarks) {
      const parent = item.parentId || null;
      let siblings = byParent.get(parent);
      if (!siblings) {
        siblings = [];
        byParent.set(parent, siblings);
      }
      siblings.push(item);
    }
    const ordered = this.data.bookmarks
      .filter((item) => ROOT_BOOKMARK_ID_SET.has(item.id))
      .sort((left, right) => left.index - right.index || ROOT_BOOKMARK_ORDER.get(left.id) - ROOT_BOOKMARK_ORDER.get(right.id))
      .map((item) => ({ ...item }));
    const visit = (parentId) => {
      const children = byParent.get(parentId) || [];
      children.sort((left, right) => left.index - right.index || left.title.localeCompare(right.title));
      for (const item of children) {
        ordered.push({ ...item });
        if (item.type === 'folder') visit(item.id);
      }
    };
    for (const rootId of ROOT_BOOKMARK_IDS) visit(rootId);
    const known = new Set();
    for (const item of ordered) known.add(item.id);
    for (const item of this.data.bookmarks) if (!known.has(item.id)) ordered.push({ ...item });
    this.bookmarkListCache = { revision: this.bookmarkRevision, items: ordered };
    return ordered.map((item) => ({ ...item }));
  }

  bookmarkPathFor(itemOrId) {
    const item = typeof itemOrId === 'string' ? this.bookmarkById(itemOrId) : itemOrId;
    if (!item) return '';
    const parts = [];
    const seen = new Set();
    let parentId = item.type === 'folder' ? item.parentId : item.parentId;
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = this.bookmarkById(parentId);
      if (!parent) break;
      parts.unshift(parent.title);
      parentId = parent.parentId;
    }
    return parts.join(' / ');
  }

  searchBookmarks(query = '') {
    const normalizedQuery = String(query || '').trim().toLocaleLowerCase();
    const bookmarks = this.listBookmarks();
    const byId = new Map();
    for (const item of bookmarks) byId.set(item.id, item);
    const pathCache = new Map();
    const folderPathFor = (parentId) => {
      if (!parentId) return '';
      if (pathCache.has(parentId)) return pathCache.get(parentId);
      const chain = [];
      const seen = new Set();
      let current = parentId;
      let path = '';
      while (current && !seen.has(current)) {
        if (pathCache.has(current)) {
          path = pathCache.get(current);
          break;
        }
        seen.add(current);
        const parent = byId.get(current);
        if (!parent) break;
        chain.push(parent);
        current = parent.parentId;
      }
      for (let index = chain.length - 1; index >= 0; index -= 1) {
        const title = chain[index].title == null ? '' : chain[index].title;
        path = path ? `${path} / ${title}` : title;
        pathCache.set(chain[index].id, path);
      }
      if (!pathCache.has(parentId)) pathCache.set(parentId, path);
      return path;
    };
    const folderPath = (item) => {
      return folderPathFor(item.parentId);
    };
    const results = [];
    for (const item of bookmarks) {
      const result = { ...item, folderPath: folderPath(item) };
      if (!normalizedQuery || `${result.title || ''} ${result.url || ''} ${result.folderPath || ''}`.toLocaleLowerCase().includes(normalizedQuery)) results.push(result);
    }
    return results;
  }

  bookmarkById(id) {
    return this.data.bookmarks.find((item) => item.id === id) || null;
  }

  normalizeBookmarkParent(parentId, itemId = null) {
    if (parentId === null || parentId === undefined || parentId === '') return 'root-other';
    if (ROOT_BOOKMARK_ID_SET.has(parentId)) return parentId;
    const byId = new Map();
    for (const item of this.data.bookmarks) if (!byId.has(item.id)) byId.set(item.id, item);
    const parent = byId.get(parentId);
    if (!parent || parent.type !== 'folder' || parent.id === itemId) throw new StoreError('INVALID_BOOKMARK_PARENT', 'Bookmark parent must be an existing folder');
    let current = parent.id;
    const seen = new Set();
    while (current && !seen.has(current)) {
      if (current === itemId) throw new StoreError('INVALID_BOOKMARK_PARENT', 'A folder cannot be moved inside itself');
      seen.add(current);
      current = byId.get(current)?.parentId || null;
    }
    return parent.id;
  }

  reindexBookmarks(parentId) {
    const siblings = this.data.bookmarks
      .filter((item) => item.parentId === parentId)
      .sort((left, right) => left.index - right.index || left.title.localeCompare(right.title));
    const timestamp = nowIso(this.now);
    siblings.forEach((item, index) => {
      item.index = index;
      item.updatedAt = timestamp;
    });
  }

  placeBookmark(item, parentId, index) {
    const oldParent = item.parentId;
    const siblings = this.data.bookmarks
      .filter((candidate) => candidate.parentId === parentId && candidate.id !== item.id)
      .sort((left, right) => left.index - right.index || left.title.localeCompare(right.title));
    const requestedIndex = Number.isInteger(index) && index >= 0 ? index : siblings.length;
    const nextIndex = Math.min(requestedIndex, siblings.length);
    siblings.splice(nextIndex, 0, item);
    item.parentId = parentId;
    const timestamp = nowIso(this.now);
    siblings.forEach((sibling, siblingIndex) => {
      sibling.index = siblingIndex;
      sibling.updatedAt = timestamp;
    });
    if (oldParent !== parentId) this.reindexBookmarks(oldParent);
    return nextIndex;
  }

  addBookmark({ title, url, favicon, parentId = 'root-bar', index, confirmDuplicate = false } = {}) {
    const normalizedUrl = normalizeHttpUrl(url);
    if (!normalizedUrl) throw new StoreError('INVALID_BOOKMARK', 'Bookmark URL must be http or https');
    const duplicate = this.data.bookmarks.find((item) => item.type === 'bookmark' && normalizeHttpUrl(item.url) === normalizedUrl);
    if (duplicate && confirmDuplicate !== true) {
      return { requiresConfirmation: true, duplicateId: duplicate.id, url: normalizedUrl };
    }
    const parent = this.normalizeBookmarkParent(parentId);
    const timestamp = nowIso(this.now);
    const bookmark = {
      id: this.idFactory(),
      type: 'bookmark',
      parentId: parent,
      index: 0,
      title: normalizeBookmarkTitle(title, normalizedUrl),
      url: normalizedUrl,
      favicon: normalizeFaviconUrl(favicon),
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.data.bookmarks.push(bookmark);
    this.placeBookmark(bookmark, parent, index);
    this.invalidateBookmarkList();
    this.scheduleSave();
    return { ...bookmark };
  }

  createBookmarkFolder({ title = 'New Folder', parentId = 'root-other' } = {}) {
    if (typeof title !== 'string' || !title.trim() || title.length > MAX_BOOKMARK_TITLE_LENGTH) throw new StoreError('INVALID_BOOKMARK', 'Folder title is required');
    const parent = this.normalizeBookmarkParent(parentId);
    const timestamp = nowIso(this.now);
    const folder = {
      id: this.idFactory(),
      type: 'folder',
      parentId: parent,
      index: 0,
      title: normalizeBookmarkTitle(title, 'New Folder'),
      url: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.data.bookmarks.push(folder);
    this.placeBookmark(folder, parent, this.data.bookmarks.length);
    this.invalidateBookmarkList();
    this.scheduleSave();
    return { ...folder };
  }

  updateBookmark(id, patch = {}) {
    const item = this.bookmarkById(id);
    if (!item || ROOT_BOOKMARK_ID_SET.has(item.id)) return false;
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new StoreError('INVALID_BOOKMARK', 'Bookmark update must be an object');
    const allowed = new Set(['title', 'url', 'favicon', 'parentId', 'index', 'confirmDuplicate']);
    if (Object.keys(patch).some((key) => !allowed.has(key))) throw new StoreError('INVALID_BOOKMARK', 'Unsupported bookmark field');
    const nextTitle = patch.title === undefined ? item.title : normalizeBookmarkTitle(patch.title, item.title);
    const nextUrl = item.type === 'bookmark' && patch.url !== undefined ? normalizeHttpUrl(patch.url) : item.url;
    if (item.type === 'bookmark' && patch.url !== undefined && !nextUrl) throw new StoreError('INVALID_BOOKMARK', 'Bookmark URL must be http or https');
    const nextFavicon = item.type === 'bookmark'
      ? patch.favicon === undefined ? normalizeFaviconUrl(item.favicon) : normalizeFaviconUrl(patch.favicon)
      : '';
    if (patch.title !== undefined && (typeof patch.title !== 'string' || !patch.title.trim() || patch.title.length > MAX_BOOKMARK_TITLE_LENGTH)) throw new StoreError('INVALID_BOOKMARK', 'Bookmark title is required');
    if (patch.index !== undefined && (!Number.isInteger(patch.index) || patch.index < 0)) throw new StoreError('INVALID_BOOKMARK', 'Bookmark index must be a non-negative integer');
    const duplicate = item.type === 'bookmark' && nextUrl
      ? this.data.bookmarks.find((candidate) => candidate.type === 'bookmark' && candidate.id !== item.id && normalizeHttpUrl(candidate.url) === nextUrl)
      : null;
    if (duplicate && patch.confirmDuplicate !== true) return { requiresConfirmation: true, duplicateId: duplicate.id, url: nextUrl };
    const nextParent = patch.parentId === undefined ? item.parentId : this.normalizeBookmarkParent(patch.parentId, item.id);
    const nextIndex = patch.index === undefined ? item.index : patch.index;
    item.title = nextTitle;
    if (item.type === 'bookmark') item.url = nextUrl;
    if (item.type === 'bookmark') item.favicon = nextFavicon;
    const shouldMove = patch.parentId !== undefined || patch.index !== undefined;
    if (shouldMove) this.placeBookmark(item, nextParent, nextIndex);
    item.updatedAt = nowIso(this.now);
    this.invalidateBookmarkList();
    this.scheduleSave();
    return { ...item };
  }

  removeBookmark(id, { confirm = false } = {}) {
    const item = this.bookmarkById(id);
    if (!item || ROOT_BOOKMARK_ID_SET.has(item.id)) return false;
    const childrenByParent = new Map();
    for (const candidate of this.data.bookmarks) {
      if (!candidate.parentId) continue;
      let children = childrenByParent.get(candidate.parentId);
      if (!children) {
        children = [];
        childrenByParent.set(candidate.parentId, children);
      }
      children.push(candidate.id);
    }
    const hasChildren = item.type === 'folder' && childrenByParent.has(item.id);
    if (hasChildren && confirm !== true) return { requiresConfirmation: true, id: item.id };
    const ids = new Set([id]);
    const pending = [id];
    while (pending.length) {
      const parentId = pending.pop();
      for (const childId of childrenByParent.get(parentId) || []) {
        if (ids.has(childId)) continue;
        ids.add(childId);
        pending.push(childId);
      }
    }
    this.data.bookmarks = this.data.bookmarks.filter((candidate) => !ids.has(candidate.id));
    this.reindexBookmarks(item.parentId);
    this.invalidateBookmarkList();
    this.scheduleSave();
    return true;
  }

  reorderBookmark(id, { parentId, index, targetId = null } = {}) {
    const item = this.bookmarkById(id);
    if (!item || ROOT_BOOKMARK_ID_SET.has(item.id)) return false;
    const oldParent = item.parentId;
    const nextParent = parentId === undefined ? oldParent : this.normalizeBookmarkParent(parentId, id);
    let nextIndex = index;
    if (targetId) {
      const target = this.bookmarkById(targetId);
      if (!target || target.id === id || target.parentId !== nextParent) return false;
      nextIndex = this.data.bookmarks
        .filter((candidate) => candidate.parentId === nextParent && candidate.id !== item.id)
        .sort((left, right) => left.index - right.index || left.title.localeCompare(right.title))
        .findIndex((candidate) => candidate.id === target.id);
    }
    if (!Number.isInteger(nextIndex) || nextIndex < 0) nextIndex = 0;
    this.placeBookmark(item, nextParent, nextIndex);
    item.updatedAt = nowIso(this.now);
    this.invalidateBookmarkList();
    this.scheduleSave();
    return true;
  }

  toggleFavorite({ url, title, favicon, privateMode = false } = {}) {
    const normalizedUrl = normalizeHttpUrl(url);
    if (!normalizedUrl) return false;
    const existing = this.data.bookmarks.find((item) => item.type === 'bookmark' && normalizeHttpUrl(item.url) === normalizedUrl);
    if (existing) {
      this.removeBookmark(existing.id, { confirm: true });
      return false;
    }
    this.addBookmark({ url: normalizedUrl, title: title || normalizedUrl, favicon, parentId: 'root-bar', confirmDuplicate: true });
    return true;
  }

  removeFavorite(url, { privateMode = false } = {}) {
    const normalizedUrl = normalizeHttpUrl(url);
    if (!normalizedUrl) return false;
    const before = this.data.bookmarks.length;
    const parents = new Set();
    this.data.bookmarks = this.data.bookmarks.filter((item) => {
      const remove = item.type === 'bookmark' && normalizeHttpUrl(item.url) === normalizedUrl;
      if (remove) parents.add(item.parentId);
      return !remove;
    });
    for (const parent of parents) this.reindexBookmarks(parent);
    const changed = this.data.bookmarks.length !== before;
    if (changed) {
      this.invalidateBookmarkList();
      this.scheduleSave();
    }
    return changed;
  }

  importBookmarks(input, { name, timestamp } = {}) {
    const parsed = parseNetscapeBookmarks(input);
    const importedTitle = normalizeBookmarkTitle(name, `Imported ${safeTimestampForFilename(timestamp || this.now())}`);
    const folder = this.createBookmarkFolder({ title: importedTitle, parentId: 'root-other' });
    let count = 0;
    const addNodes = (nodes, parentId) => {
      for (const node of nodes) {
        if (node.type === 'folder') {
          const childFolder = this.createBookmarkFolder({ title: node.title, parentId });
          count += 1;
          addNodes(node.children || [], childFolder.id);
        } else {
          const bookmark = this.addBookmark({ title: node.title, url: node.url, favicon: node.favicon, parentId, confirmDuplicate: true });
          if (bookmark && bookmark.type === 'bookmark') count += 1;
        }
      }
    };
    addNodes(parsed, folder.id);
    return { folder, count };
  }

  exportBookmarks() {
    const items = this.listBookmarks();
    const children = new Map();
    for (const item of items) {
      const parentId = item.parentId || null;
      let siblings = children.get(parentId);
      if (!siblings) {
        siblings = [];
        children.set(parentId, siblings);
      }
      if (item.parentId) siblings.push(item);
    }
    const roots = [];
    for (const rootId of ROOT_BOOKMARK_IDS) {
      for (const item of children.get(rootId) || []) {
        const node = { type: item.type, title: item.title, url: item.url, favicon: item.favicon, children: [] };
        const fill = (target, source) => {
          if (source.type !== 'folder') return;
          target.children = (children.get(source.id) || []).map((child) => {
            const childNode = { type: child.type, title: child.title, url: child.url, favicon: child.favicon, children: [] };
            fill(childNode, child);
            return childNode;
          });
        };
        fill(node, item);
        roots.push(node);
      }
    }
    return exportNetscapeBookmarks(roots);
  }

  addDownload(record, { privateMode = false } = {}) {
    this.assertCanPersist({ privateMode });
    const normalized = normalizeDownloadEntry(record, nowIso(this.now));
    if (!normalized) throw new StoreError('INVALID_DOWNLOAD', 'Download summary is invalid');
    this.data.downloads.unshift(normalized);
    this.data.downloads = this.data.downloads.slice(0, MAX_DOWNLOAD_ROWS);
    this.rebuildDownloadIndex();
    this.scheduleSave();
    return normalized.id;
  }

  updateDownload(record, { privateMode = false } = {}) {
    this.assertCanPersist({ privateMode });
    if (!record || typeof record.id !== 'string') return false;
    const existing = this.getDownload(record.id);
    if (!existing) return false;
    if (record.state !== undefined) {
      if (!ALLOWED_DOWNLOAD_STATES.has(record.state)) throw new StoreError('INVALID_DOWNLOAD_STATE', 'Unsupported download state');
      if (!canTransitionDownloadState(existing.state, record.state)) throw new StoreError('INVALID_DOWNLOAD_TRANSITION', `Cannot move download from ${existing.state} to ${record.state}`);
    }
    Object.assign(existing, {
      targetPath: typeof record.targetPath === 'string' ? record.targetPath : existing.targetPath,
      receivedBytes: Number.isFinite(Number(record.receivedBytes)) ? Math.max(0, Number(record.receivedBytes)) : existing.receivedBytes,
      totalBytes: Number.isFinite(Number(record.totalBytes)) ? Math.max(0, Number(record.totalBytes)) : existing.totalBytes,
      state: ALLOWED_DOWNLOAD_STATES.has(record.state) ? record.state : existing.state,
      endedAt: record.endedAt || existing.endedAt,
      sourceDomain: typeof record.sourceDomain === 'string' ? record.sourceDomain.slice(0, 255) : existing.sourceDomain,
      sourceTabId: typeof record.sourceTabId === 'string' ? record.sourceTabId.slice(0, 128) : existing.sourceTabId,
      previousAttemptId: typeof record.previousAttemptId === 'string' ? record.previousAttemptId.slice(0, 128) : existing.previousAttemptId,
      speedBytesPerSecond: record.speedBytesPerSecond === null ? null : Number.isFinite(Number(record.speedBytesPerSecond)) ? Math.max(0, Number(record.speedBytesPerSecond)) : existing.speedBytesPerSecond,
      etaSeconds: record.etaSeconds === null ? null : Number.isFinite(Number(record.etaSeconds)) ? Math.max(0, Number(record.etaSeconds)) : existing.etaSeconds,
      errorMessage: typeof record.errorMessage === 'string' ? record.errorMessage.slice(0, 512) : existing.errorMessage,
    });
    this.scheduleSave();
    return true;
  }

  getDownload(id) {
    const indexed = this.downloadIndex.get(id);
    if (indexed) return indexed;
    const found = this.data.downloads.find((item) => item.id === id) || null;
    if (found) this.downloadIndex.set(id, found);
    return found;
  }

  removeDownload(id, { privateMode = false } = {}) {
    this.assertCanPersist({ privateMode });
    const before = this.data.downloads.length;
    this.data.downloads = this.data.downloads.filter((item) => item.id !== id);
    if (before !== this.data.downloads.length) this.rebuildDownloadIndex();
    if (before !== this.data.downloads.length) this.scheduleSave();
    return before !== this.data.downloads.length;
  }

  clearCompletedDownloads({ privateMode = false } = {}) {
    this.assertCanPersist({ privateMode });
    const before = this.data.downloads.length;
    this.data.downloads = this.data.downloads.filter((item) => item.state !== 'completed');
    if (before !== this.data.downloads.length) this.rebuildDownloadIndex();
    if (before !== this.data.downloads.length) this.scheduleSave();
    return before !== this.data.downloads.length;
  }

  clearDownloads({ privateMode = false } = {}) {
    this.assertCanPersist({ privateMode });
    const changed = this.data.downloads.length > 0;
    if (changed) {
      this.data.downloads = [];
      this.downloadIndex.clear();
      this.scheduleSave();
    }
    return changed;
  }

  getPermission(origin, capability) {
    return this.data.permissions?.[origin]?.[capability] || null;
  }

  setPermission(origin, capability, decision, { privateMode = false } = {}) {
    this.assertCanPersist({ privateMode });
    if (typeof origin !== 'string' || typeof capability !== 'string') return false;
    if (!this.data.permissions[origin]) this.data.permissions[origin] = {};
    this.data.permissions[origin][capability] = decision;
    this.data.permissions[origin].updatedAt = nowIso(this.now);
    this.permissionsRevision += 1;
    this.scheduleSave();
    return true;
  }

  resetPermissions(origin, { privateMode = false } = {}) {
    this.assertCanPersist({ privateMode });
    if (!Object.hasOwn(this.data.permissions, origin)) return false;
    delete this.data.permissions[origin];
    this.permissionsRevision += 1;
    this.scheduleSave();
    return true;
  }

  listPermissions() {
    return clone(this.data.permissions || {});
  }
}

module.exports = {
  DEFAULT_SETTINGS,
  DEFAULT_DOWNLOAD_FOLDER,
  ACTIVE_DOWNLOAD_STATES,
  DOWNLOAD_STATES,
  DOWNLOAD_TRANSITIONS,
  HISTORY_CLEAR_RANGES,
  MAX_BOOKMARK_IMPORT_BYTES,
  MAX_BOOKMARK_IMPORT_DEPTH,
  MAX_BOOKMARK_IMPORT_NODES,
  SETTING_DEFINITIONS,
  SETTING_SECTIONS,
  MAX_DOWNLOAD_ROWS,
  MAX_HISTORY_ROWS,
  ROOT_BOOKMARK_IDS,
  SCHEMA_VERSION,
  Store,
  StoreError,
  defaultSchema,
  migrateStoreData,
  normalizeSettings,
  normalizeSessionRestore,
  normalizeHttpUrl,
  normalizeHistoryUrl,
  historyGroup,
  historyRangeCutoff,
  canTransitionDownloadState,
  transitionDownloadState,
  normalizeDownloadEntry,
  normalizeDownloadUrl,
  exportNetscapeBookmarks,
  parseNetscapeBookmarks,
  validateSettingValue,
};
