'use strict';

const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { isHttpUrl, isFileUrl } = require('./util.js');

const MAX_URL_LENGTH = 8192;
const DEFAULT_SEARCH_URL = 'https://www.google.com/search?q=';
const SEARCH_ENGINES = Object.freeze({ Google: DEFAULT_SEARCH_URL, Bing: 'https://www.bing.com/search?q=', Baidu: 'https://www.baidu.com/s?wd=', DuckDuckGo: 'https://duckduckgo.com/?q=', Ecosia: 'https://www.ecosia.org/search?q=' });
const LOCAL_PAGE_URLS = Object.freeze({ home: 'gemini://home', favorites: 'gemini://favorites', history: 'gemini://history', downloads: 'gemini://downloads', settings: 'gemini://settings', extensions: 'gemini://extensions', 'split-view-new-tab': 'gemini://split-view-new-tab' });
const PAGE_ALIASES = Object.freeze({ newtab: 'home', home: 'home', bookmarks: 'favorites', favorites: 'favorites', history: 'history', downloads: 'downloads', settings: 'settings', extensions: 'extensions', 'split-view-new-tab': 'split-view-new-tab' });
const SETTINGS_SECTIONS = Object.freeze(['general', 'appearance', 'tabs', 'search', 'privacy', 'sitePermissions', 'downloads', 'about', 'people', 'performance', 'onStartup', 'startup', 'languages', 'accessibility', 'system', 'reset']);
const SETTINGS_ROUTE_PATHS = Object.freeze([...SETTINGS_SECTIONS, 'autofill', 'startHomeNTP', 'toolbar', 'appearance/toolbar', 'people/manageprofile', 'manageprofile', 'privacy/security', 'security', 'privacy/sitesettings', 'sitesettings', 'privacy/cookies', 'cookies', 'privacy/cleardata', 'cleardata', 'privacy/clearBrowsingData', 'privacy/clearBrowsingData/clearOnClose', 'privacy/trackingPrevention', 'privacy/privacy', 'privacy/cookies/AllCookies', 'privacy/sitePermissions/allSites', 'privacy/sitePermissions/recentSites', 'privacy/sitePermissions/allPermissions', 'system/shortcuts', 'shortcuts', 'system/manageSystem', 'system/managePerformance', 'searchengines', 'help']);
const BLOCKED_SCHEMES = new Set(['javascript:', 'data:', 'vbscript:', 'chrome:', 'devtools:']);
const NAVIGATION_COPY = Object.freeze({ placeholder: 'Search or enter web address', inputLabel: 'Address and search bar', submitLabel: 'Search or enter web address', clearLabel: 'Clear address' });

const isFilePath = (v) => path.isAbsolute(v) || /^(?:[a-z]:[\\/]|\\\\)/i.test(v);
const hostLike = (v) => /^(?:localhost|127\.\d{1,3}\.\d{1,3}|\[[0-9a-f:]+\]|(?:\d{1,3}\.){3}\d{1,3}|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)(?::\d+)?(?:[\/?#][^\s]*)?$/i.test(v);
const isLoopback = (h) => { const v = String(h || '').toLowerCase().replace(/^\[|\]$/g, ''); if (v === 'localhost' || v === '::1') return true; const o = v.split('.'); return o.length === 4 && Number(o[0]) === 127 && o.every((x) => /^\d+$/.test(x) && Number(x) <= 255); };

function localPageRouteForUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const p = new URL(value);
    if ((p.protocol !== 'gemini:' && p.protocol !== 'helium:') || p.username || p.password || p.port) return null;
    const page = PAGE_ALIASES[p.hostname.toLowerCase()];
    if (!page || !Object.hasOwn(LOCAL_PAGE_URLS, page)) return null;
    const clean = p.pathname.replace(/^\/+|\/+$/g, '');
    if (!clean && !p.search && !p.hash) return { page, section: '', url: LOCAL_PAGE_URLS[page] };
    if (page === 'settings') {
      if (!clean && !p.hash && p.searchParams.has('search')) return { page, section: '', url: `${LOCAL_PAGE_URLS.settings}?search=${encodeURIComponent(p.searchParams.get('search') || '')}` };
      const route = `${clean}${p.search}${p.hash}`;
      if (SETTINGS_ROUTE_PATHS.includes(route) || /^privacy\/sitePermissions\/allPermissions\/[a-zA-Z0-9_-]+$/.test(clean) || (clean === 'privacy/sitePermissions/allSites/siteDetails' && /^chrome-extension:\/\/[a-z0-9]{16,64}\/?$/i.test(p.searchParams.get('site') || '')) || p.protocol === 'helium:') {
        return { page, section: route, url: `${LOCAL_PAGE_URLS.settings}/${route}` };
      }
    }
    return null;
  } catch { return null; }
}
const localPageForUrl = (v) => localPageRouteForUrl(v)?.page || null;

function classifyNavigation(input = '', opts = {}) {
  if (typeof input !== 'string') return { kind: 'blocked', reason: 'input-type' };
  let v = input.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1).trim();
  if (!v) return { kind: 'home', url: '' };
  if (v.length > MAX_URL_LENGTH) return { kind: 'blocked', reason: 'url-too-long' };
  if (isFilePath(v)) { try { return { kind: 'file', url: pathToFileURL(path.normalize(v)).href }; } catch { return { kind: 'blocked', reason: 'invalid-file-path' }; } }
  const sm = hostLike(v) ? null : v.match(/^([a-z][a-z\d+.-]*:)/i);
  const scheme = sm ? sm[1].toLowerCase() : null;
  if (scheme) {
    if (scheme === 'gemini:' || scheme === 'helium:') {
      const r = localPageRouteForUrl(v);
      return r ? (r.section ? { kind: 'local', page: r.page, section: r.section, url: r.url } : { kind: 'local', page: r.page, url: r.url }) : { kind: 'blocked', reason: `unsupported-scheme:${scheme}` };
    }
    if (scheme === 'file:') {
      try {
        const p = new URL(v);
        if (p.protocol !== 'file:' || p.username || p.password || p.port) throw 0;
        return { kind: 'file', url: `${pathToFileURL(path.normalize(fileURLToPath(p))).href}${p.search || ''}${p.hash || ''}` };
      } catch { return { kind: 'blocked', reason: 'invalid-file-url' }; }
    }
    if (scheme === 'view-source:') {
      const inner = v.slice('view-source:'.length);
      return isHttpUrl(inner) ? { kind: 'url', url: `view-source:${inner}` } : { kind: 'blocked', reason: 'invalid-view-source' };
    }
    if (BLOCKED_SCHEMES.has(scheme)) return { kind: 'blocked', reason: `blocked-scheme:${scheme}` };
    if (scheme !== 'http:' && scheme !== 'https:') return { kind: 'blocked', reason: `unsupported-scheme:${scheme}` };
    if (!isHttpUrl(v)) return { kind: 'blocked', reason: 'invalid-url' };
    return scheme === 'http:' ? { kind: 'url', url: v, connection: 'not-secure' } : { kind: 'url', url: v };
  }
  if (hostLike(v)) {
    try { const c = new URL(`https://${v}`); if (c.hostname) return isLoopback(c.hostname) ? { kind: 'url', url: new URL(`http://${v}`).toString(), connection: 'not-secure' } : { kind: 'url', url: c.toString() }; } catch { return { kind: 'blocked', reason: 'invalid-host' }; }
  }
  return { kind: 'search', url: `${SEARCH_ENGINES[opts.searchEngine] || DEFAULT_SEARCH_URL}${encodeURIComponent(v)}`, query: v };
}

const getNavigationStatus = ({ input = '', currentUrl = '', loading = false, error = null } = {}) => ({
  phase: (typeof error === 'string' ? error : error?.message) ? 'error' : loading ? 'loading' : 'idle',
  loading: Boolean(loading), clearable: Boolean(String(input ?? '').trim()),
  secureIcon: /^https:\/\//i.test(currentUrl) ? 'shield' : /^http:\/\//i.test(currentUrl) ? 'shieldHttp' : 'shieldUnopened',
});
const createNavigationModel = (input = '', opts = {}) => ({ input: String(input ?? ''), ...classifyNavigation(String(input ?? ''), opts), ...NAVIGATION_COPY, status: getNavigationStatus({ input, currentUrl: opts.currentUrl, loading: opts.loading, error: opts.error }) });
function normalizeNavigation(input = '', opts = {}) {
  const res = classifyNavigation(input, opts);
  if (res.kind === 'blocked') { const err = new Error(res.reason); err.code = 'BLOCKED_NAVIGATION'; throw err; }
  return res.kind === 'home' ? '' : res.url;
}

module.exports = Object.freeze({ BLOCKED_SCHEMES, DEFAULT_SEARCH_URL, LOCAL_PAGE_URLS, SETTINGS_SECTIONS, SETTINGS_ROUTE_PATHS, SEARCH_ENGINES, MAX_URL_LENGTH, NAVIGATION_COPY, classifyNavigation, createNavigationModel, getNavigationStatus, isHttpUrl, isFileUrl, localPageRouteForUrl, localPageForUrl, normalizeNavigation });
