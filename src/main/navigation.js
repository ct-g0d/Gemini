'use strict';

const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { isHttpUrl, isFileUrl } = require('./util.js');

const MAX_URL_LENGTH = 8192;
const DEFAULT_SEARCH_URL = 'https://www.google.com/search?q=';
const SEARCH_ENGINES = Object.freeze({
  Google: 'https://www.google.com/search?q=',
  Bing: 'https://www.bing.com/search?q=',
  Baidu: 'https://www.baidu.com/s?wd=',
  DuckDuckGo: 'https://duckduckgo.com/?q=',
  Ecosia: 'https://www.ecosia.org/search?q=',
});
const LOCAL_PAGE_URLS = Object.freeze({
  home: 'gemini://home',
  favorites: 'gemini://favorites',
  history: 'gemini://history',
  downloads: 'gemini://downloads',
  settings: 'gemini://settings',
  extensions: 'gemini://extensions',
  'split-view-new-tab': 'gemini://split-view-new-tab',
});
const HELIUM_PAGE_ALIASES = Object.freeze({
  newtab: 'home',
  home: 'home',
  bookmarks: 'favorites',
  favorites: 'favorites',
  history: 'history',
  downloads: 'downloads',
  settings: 'settings',
  extensions: 'extensions',
  'split-view-new-tab': 'split-view-new-tab',
});
const SETTINGS_SECTIONS = Object.freeze([
  'general', 'appearance', 'tabs', 'search', 'privacy', 'sitePermissions', 'downloads', 'about',
  'people', 'performance', 'onStartup', 'startup', 'languages', 'accessibility', 'system', 'reset',
]);
const SETTINGS_ROUTE_PATHS = Object.freeze([
  ...SETTINGS_SECTIONS, 'autofill', 'startHomeNTP', 'toolbar', 'appearance/toolbar',
  'people/manageprofile', 'manageprofile', 'privacy/security', 'security',
  'privacy/sitesettings', 'sitesettings', 'privacy/cookies', 'cookies', 'privacy/cleardata', 'cleardata',
  'privacy/clearBrowsingData', 'privacy/clearBrowsingData/clearOnClose', 'privacy/trackingPrevention',
  'privacy/privacy', 'privacy/cookies/AllCookies', 'privacy/sitePermissions/allSites',
  'privacy/sitePermissions/recentSites', 'privacy/sitePermissions/allPermissions',
  'system/shortcuts', 'shortcuts', 'system/manageSystem', 'system/managePerformance', 'searchengines', 'help',
]);
const BLOCKED_SCHEMES = new Set(['javascript:', 'data:', 'vbscript:', 'chrome:', 'devtools:']);

const NAVIGATION_COPY = Object.freeze({
  placeholder: 'Search or enter web address',
  inputLabel: 'Address and search bar',
  submitLabel: 'Search or enter web address',
  clearLabel: 'Clear address',
});

function normalizeFileUrl(value) {
  const parsed = new URL(value);
  if (parsed.protocol !== 'file:' || parsed.username || parsed.password || parsed.port) throw new Error('invalid-file-url');
  return pathToFileURL(path.normalize(fileURLToPath(parsed))).href;
}

function isFilePath(value) {
  return path.isAbsolute(value) || /^(?:[a-z]:[\\/]|\\\\)/i.test(value);
}

function localPageRouteForUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const parsed = new URL(value);
    if ((parsed.protocol !== 'gemini:' && parsed.protocol !== 'helium:') || parsed.username || parsed.password || parsed.port) return null;
    const rawHost = parsed.hostname.toLowerCase();
    const page = HELIUM_PAGE_ALIASES[rawHost];
    if (!page || !Object.hasOwn(LOCAL_PAGE_URLS, page)) return null;
    const cleanPath = parsed.pathname.replace(/^\/+|\/+$/g, '');
    if (!cleanPath && !parsed.search && !parsed.hash) return { page, section: '', url: LOCAL_PAGE_URLS[page] };
    if (page === 'settings') {
      if (!cleanPath && !parsed.hash && parsed.searchParams.has('search')) {
        return { page, section: '', url: `${LOCAL_PAGE_URLS.settings}?search=${encodeURIComponent(parsed.searchParams.get('search') || '')}` };
      }
      const route = `${cleanPath}${parsed.search}${parsed.hash}`;
      if (SETTINGS_ROUTE_PATHS.includes(route)
        || /^privacy\/sitePermissions\/allPermissions\/[a-zA-Z0-9_-]+$/.test(cleanPath)
        || (cleanPath === 'privacy/sitePermissions/allSites/siteDetails' && /^chrome-extension:\/\/[a-z0-9]{16,64}\/?$/i.test(parsed.searchParams.get('site') || ''))
        || parsed.protocol === 'helium:') {
        return { page, section: route, url: `${LOCAL_PAGE_URLS.settings}/${route}` };
      }
      return null;
    }
    return null;
  } catch { return null; }
}

function localPageForUrl(value) { return localPageRouteForUrl(value)?.page || null; }

function hostLike(value) {
  if (/^(?:localhost|127\.\d{1,3}\.\d{1,3}|\[[0-9a-f:]+\]|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?(?:[\/?#][^\s]*)?$/i.test(value)) return true;
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?::\d+)?(?:[\/?#][^\s]*)?$/i.test(value);
}

function isLoopbackHost(hostname) {
  const v = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (v === 'localhost' || v === '::1') return true;
  const o = v.split('.');
  return o.length === 4 && Number(o[0]) === 127 && o.every((x) => /^\d+$/.test(x) && Number(x) <= 255);
}

function searchUrl(input, engine = 'Google') {
  return `${SEARCH_ENGINES[engine] || DEFAULT_SEARCH_URL}${encodeURIComponent(input)}`;
}

function classifyNavigation(input = '', options = {}) {
  if (typeof input !== 'string') return { kind: 'blocked', reason: 'input-type' };
  let value = input.trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1).trim();
  if (!value) return { kind: 'home', url: '' };
  if (value.length > MAX_URL_LENGTH) return { kind: 'blocked', reason: 'url-too-long' };
  if (isFilePath(value)) {
    try { return { kind: 'file', url: pathToFileURL(path.normalize(value)).href }; } catch { return { kind: 'blocked', reason: 'invalid-file-path' }; }
  }
  const schemeMatch = hostLike(value) ? null : value.match(/^([a-z][a-z\d+.-]*:)/i);
  const scheme = schemeMatch ? schemeMatch[1].toLowerCase() : null;
  if (scheme) {
    if (scheme === 'gemini:' || scheme === 'helium:') {
      const route = localPageRouteForUrl(value);
      if (route) return route.section ? { kind: 'local', page: route.page, section: route.section, url: route.url } : { kind: 'local', page: route.page, url: route.url };
      return { kind: 'blocked', reason: `unsupported-scheme:${scheme}` };
    }
    if (scheme === 'file:') {
      try { return { kind: 'file', url: normalizeFileUrl(value) }; } catch { return { kind: 'blocked', reason: 'invalid-file-url' }; }
    }
    if (BLOCKED_SCHEMES.has(scheme)) return { kind: 'blocked', reason: `blocked-scheme:${scheme}` };
    if (scheme !== 'http:' && scheme !== 'https:') return { kind: 'blocked', reason: `unsupported-scheme:${scheme}` };
    if (!isHttpUrl(value)) return { kind: 'blocked', reason: 'invalid-url' };
    return scheme === 'http:' ? { kind: 'url', url: value, connection: 'not-secure' } : { kind: 'url', url: value };
  }
  if (hostLike(value)) {
    try {
      const candidate = new URL(`https://${value}`);
      if (candidate.hostname) {
        if (isLoopbackHost(candidate.hostname)) return { kind: 'url', url: new URL(`http://${value}`).toString(), connection: 'not-secure' };
        return { kind: 'url', url: candidate.toString() };
      }
    } catch { return { kind: 'blocked', reason: 'invalid-host' }; }
  }
  return { kind: 'search', url: searchUrl(value, options.searchEngine), query: value };
}

function getNavigationStatus({ input = '', currentUrl = '', loading = false, error = null } = {}) {
  const url = String(currentUrl || '');
  const err = typeof error === 'string' ? error : error?.message || '';
  return {
    phase: err ? 'error' : loading ? 'loading' : 'idle',
    loading: Boolean(loading),
    clearable: Boolean(String(input ?? '').trim()),
    secureIcon: /^https:\/\//i.test(url) ? 'shield' : /^http:\/\//i.test(url) ? 'shieldHttp' : 'shieldUnopened',
  };
}

function createNavigationModel(input = '', options = {}) {
  const value = String(input ?? '');
  return {
    input: value,
    ...classifyNavigation(value, options),
    ...NAVIGATION_COPY,
    status: getNavigationStatus({ input: value, currentUrl: options.currentUrl, loading: options.loading, error: options.error }),
  };
}

function normalizeNavigation(input = '', options = {}) {
  const res = classifyNavigation(input, options);
  if (res.kind === 'blocked') {
    const err = new Error(res.reason);
    err.code = 'BLOCKED_NAVIGATION';
    throw err;
  }
  return res.kind === 'home' ? '' : res.url;
}

module.exports = Object.freeze({
  BLOCKED_SCHEMES, DEFAULT_SEARCH_URL, LOCAL_PAGE_URLS, SETTINGS_SECTIONS, SETTINGS_ROUTE_PATHS,
  SEARCH_ENGINES, MAX_URL_LENGTH, NAVIGATION_COPY,
  classifyNavigation, createNavigationModel, getNavigationStatus, isHttpUrl, isFileUrl,
  localPageRouteForUrl, localPageForUrl, normalizeNavigation,
});
