const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');

const MAX_URL_LENGTH = 8192;
const DEFAULT_SEARCH_URL = 'https://www.google.com/search?q=';
const SEARCH_ENGINES = Object.freeze({
  Google: 'https://www.google.com/search?q=',
  Bing: 'https://www.bing.com/search?q=',
  DuckDuckGo: 'https://duckduckgo.com/?q=',
});
const NAVIGATION_COPY = Object.freeze({
  placeholder: 'Search or enter an address',
  inputLabel: 'Address and Search',
  submitLabel: 'Search or enter an address',
  clearLabel: 'Clear address',
});
const NAVIGATION_COPY_ZH = Object.freeze({
  placeholder: '搜索或输入 Web 地址',
  inputLabel: '地址和搜索',
  submitLabel: '搜索或输入 Web 地址',
  clearLabel: '清除地址',
});
const NAVIGATION_COPY_RU = Object.freeze({
  placeholder: 'Поиск или ввод веб-адреса',
  inputLabel: 'Адрес и поиск',
  submitLabel: 'Поиск или ввод веб-адреса',
  clearLabel: 'Очистить адрес',
});
const LOCAL_PAGE_URLS = Object.freeze({
  home: 'gemini://home',
  favorites: 'gemini://favorites',
  history: 'gemini://history',
  downloads: 'gemini://downloads',
  settings: 'gemini://settings',
});
const SETTINGS_SECTIONS = Object.freeze([
  'general',
  'appearance',
  'tabs',
  'search',
  'privacy',
  'sitePermissions',
  'downloads',
  'about',
]);
const SETTINGS_ROUTE_PATHS = Object.freeze([
  ...SETTINGS_SECTIONS,
  'languages',
  'autofill',
  'startHomeNTP',
  'reset',
  'privacy/trackingPrevention',
  'privacy/clearBrowsingData',
  'privacy/clearBrowsingData/clearOnClose',
  'privacy/privacy',
  'privacy/cookies',
  'privacy/cookies/AllCookies',
  'privacy/security',
  'privacy/sitePermissions/allSites',
  'privacy/sitePermissions/recentSites',
  'privacy/sitePermissions/allPermissions',
  'privacy/sitePermissions/allPermissions/location',
  'privacy/sitePermissions/allPermissions/camera',
  'privacy/sitePermissions/allPermissions/microphone',
  'privacy/sitePermissions/allPermissions/images',
  'privacy/sitePermissions/allPermissions/popups',
  'privacy/sitePermissions/allPermissions/notifications',
  'privacy/sitePermissions/allPermissions/automaticDownloads',
  'privacy/sitePermissions/allPermissions/motionSensors',
  'privacy/sitePermissions/allPermissions/javascript',
  'privacy/sitePermissions/allPermissions/scareware',
  'privacy/sitePermissions/allPermissions/intrusiveAds',
  'privacy/sitePermissions/allPermissions/backgroundSync',
  'privacy/sitePermissions/allPermissions/midi',
  'privacy/sitePermissions/allPermissions/zoomLevels',
  'privacy/sitePermissions/allPermissions/usb',
  'privacy/sitePermissions/allPermissions/serialPorts',
  'privacy/sitePermissions/allPermissions/fileEditing',
  'privacy/sitePermissions/allPermissions/pdfDocuments',
  'privacy/sitePermissions/allPermissions/autoPictureInPicture',
  'privacy/sitePermissions/allPermissions/magnifiedImages',
  'privacy/sitePermissions/allPermissions/handwriting',
  'privacy/sitePermissions/allPermissions/protectedContentId',
  'privacy/sitePermissions/allPermissions/clipboard',
  'privacy/sitePermissions/allPermissions/paymentHandlers',
  'privacy/sitePermissions/allPermissions/mediaAutoplay',
  'privacy/sitePermissions/allPermissions/insecureContent',
  'privacy/sitePermissions/allPermissions/virtualReality',
  'privacy/sitePermissions/allPermissions/augmentedReality',
  'privacy/sitePermissions/allPermissions/deviceUse',
  'privacy/sitePermissions/allPermissions/windowManagement',
  'privacy/sitePermissions/allPermissions/font',
  'privacy/sitePermissions/allPermissions/webAppInstall',
  'privacy/sitePermissions/allPermissions/thirdPartySignIn',
  'privacy/sitePermissions/allPermissions/localNetwork',
  'privacy/sitePermissions/allPermissions/deviceApps',
  'privacy/sitePermissions/allPermissions/autoFullscreen',
  'privacy/sitePermissions/allPermissions/autoVerify',
  'system/manageSystem',
  'system/managePerformance',
  'appearance#ZoomPage&1',
]);
const BLOCKED_SCHEMES = new Set([
  'javascript:',
  'data:',
  'vbscript:',
  'chrome:',
  'devtools:',
]);

function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function isFileUrl(value) {
  try { return new URL(value).protocol === 'file:'; } catch { return false; }
}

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
    if (parsed.protocol !== 'gemini:' || parsed.username || parsed.password || parsed.port) return null;
    const page = parsed.hostname.toLowerCase();
    if (!Object.hasOwn(LOCAL_PAGE_URLS, page)) return null;
    const path = parsed.pathname.replace(/^\/+|\/+$/g, '');
    if (!path && !parsed.search && !parsed.hash) return { page, section: '', url: LOCAL_PAGE_URLS[page] };
    if (page === 'settings'
      && !path
      && !parsed.hash
      && parsed.searchParams.size === 1
      && parsed.searchParams.getAll('search').length === 1) {
      const query = parsed.searchParams.get('search') || '';
      return { page, section: '', url: `${LOCAL_PAGE_URLS.settings}?search=${encodeURIComponent(query)}` };
    }
    if (page !== 'settings') return null;
    const route = `${path}${parsed.search}${parsed.hash}`;
    const siteDetails = path === 'privacy/sitePermissions/allSites/siteDetails'
      && !parsed.hash
      && parsed.searchParams.size === 1
      && /^chrome-extension:\/\/[a-z0-9]{16,64}\/?$/i.test(parsed.searchParams.get('site') || '');
    if (!SETTINGS_ROUTE_PATHS.includes(route) && !siteDetails) return null;
    return { page, section: route, url: `${LOCAL_PAGE_URLS.settings}/${route}` };
  } catch {
    return null;
  }
}

function localPageForUrl(value) {
  return localPageRouteForUrl(value)?.page || null;
}

function hostLike(value) {
  if (/^(?:localhost|127\.\d{1,3}\.\d{1,3})(?::\d+)?(?:[\/?#][^\s]*)?$/i.test(value)) return true;
  if (/^\[[0-9a-f:]+\](?::\d+)?(?:[\/?#][^\s]*)?$/i.test(value)) return true;
  if (/^(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:[\/?#][^\s]*)?$/i.test(value)) return true;
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?:\:\d+)?(?:[\/?#][^\s]*)?$/i.test(value);
}

function isLoopbackHost(hostname) {
  const value = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (value === 'localhost' || value === '::1') return true;
  const octets = value.split('.');
  return octets.length === 4 && Number(octets[0]) === 127 && octets.every((octet) => /^\d+$/.test(octet) && Number(octet) <= 255);
}

function blockedScheme(value) {
  const match = value.match(/^([a-z][a-z\d+.-]*:)/i);
  return match ? match[1].toLowerCase() : null;
}

function searchUrl(input, engine = 'Google') {
  const baseUrl = SEARCH_ENGINES[engine] || DEFAULT_SEARCH_URL;
  return `${baseUrl}${encodeURIComponent(input)}`;
}

function classifyNavigation(input = '', options = {}) {
  if (typeof input !== 'string') return { kind: 'blocked', reason: 'input-type' };
  let value = input.trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1).trim();
  }
  if (!value) return { kind: 'home', url: '' };
  if (value.length > MAX_URL_LENGTH) return { kind: 'blocked', reason: 'url-too-long' };

  if (isFilePath(value)) {
    try { return { kind: 'file', url: pathToFileURL(path.normalize(value)).href }; } catch { return { kind: 'blocked', reason: 'invalid-file-path' }; }
  }

  // "localhost:3000" looks like a "localhost:" scheme; treat host:port as a host.
  const scheme = hostLike(value) ? null : blockedScheme(value);
  if (scheme) {
    if (scheme === 'gemini:') {
      const route = localPageRouteForUrl(value);
      if (route) {
        const result = { kind: 'local', page: route.page, url: route.url };
        if (route.section) result.section = route.section;
        return result;
      }
      return { kind: 'blocked', reason: 'unsupported-scheme:gemini:' };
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
        const loopback = isLoopbackHost(candidate.hostname);
        if (loopback) {
          const url = new URL(`http://${value}`);
          return { kind: 'url', url: url.toString(), connection: 'not-secure' };
        }
        return { kind: 'url', url: candidate.toString() };
      }
    } catch {
      return { kind: 'blocked', reason: 'invalid-host' };
    }
  }

  if (/\s/.test(value)) {
    return { kind: 'search', url: searchUrl(value, options.searchEngine), query: value };
  }
  return { kind: 'search', url: searchUrl(value, options.searchEngine), query: value };
}

function getNavigationStatus({ input = '', currentUrl = '', loading = false, error = null } = {}) {
  const value = typeof input === 'string' ? input : String(input ?? '');
  const url = typeof currentUrl === 'string' ? currentUrl : '';
  const errorMessage = typeof error === 'string' ? error : error?.message || '';
  return {
    phase: errorMessage ? 'error' : loading ? 'loading' : 'idle',
    loading: Boolean(loading),
    clearable: Boolean(value.trim()),
    secureIcon: /^https:\/\//i.test(url)
      ? 'shield'
      : /^http:\/\//i.test(url) ? 'shieldHttp' : 'shieldUnopened',
  };
}

function navigationCopyForLocale(locale) {
  const value = String(locale || '');
  if (/^zh(?:-|$)/i.test(value)) return NAVIGATION_COPY_ZH;
  if (/^ru(?:-|$)/i.test(value)) return NAVIGATION_COPY_RU;
  return NAVIGATION_COPY;
}

function createNavigationModel(input = '', options = {}) {
  const value = typeof input === 'string' ? input : String(input ?? '');
  const result = classifyNavigation(value, options);
  const copy = navigationCopyForLocale(options.locale);
  return {
    input: value,
    ...result,
    placeholder: copy.placeholder,
    inputLabel: copy.inputLabel,
    submitLabel: copy.submitLabel,
    clearLabel: copy.clearLabel,
    status: getNavigationStatus({
      input: value,
      currentUrl: options.currentUrl,
      loading: options.loading,
      error: options.error,
    }),
  };
}

function normalizeNavigation(input = '', options = {}) {
  const result = classifyNavigation(input, options);
  if (result.kind === 'blocked') {
    const error = new Error(result.reason);
    error.code = 'BLOCKED_NAVIGATION';
    throw error;
  }
  return result.kind === 'home' ? '' : result.url;
}

const navigationApi = Object.freeze({
  BLOCKED_SCHEMES,
  DEFAULT_SEARCH_URL,
  LOCAL_PAGE_URLS,
  SETTINGS_SECTIONS,
  SETTINGS_ROUTE_PATHS,
  SEARCH_ENGINES,
  MAX_URL_LENGTH,
  NAVIGATION_COPY,
  classifyNavigation,
  createNavigationModel,
  getNavigationStatus,
  isHttpUrl,
  isFileUrl,
  localPageRouteForUrl,
  localPageForUrl,
  normalizeNavigation,
});

if (typeof module !== 'undefined' && module.exports) module.exports = navigationApi;
else if (typeof globalThis !== 'undefined') globalThis.geminiNavigation = navigationApi;
