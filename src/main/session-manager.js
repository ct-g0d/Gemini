'use strict';

const { installLocalFiles } = require('./local-files.js');

const GOOGLE_AUTH_HOST = /(^|\.)(accounts\.google\.[a-z.]+|accounts\.youtube\.com|myaccount\.google\.[a-z.]+|gds\.google\.com)$/i;
const VERIFICATION_HOST_SUFFIXES = [
  'captcha-delivery.com', 'datadome.co',
  'challenges.cloudflare.com', 'cloudflare.com', 'turnstile.com',
  'hcaptcha.com', 'recaptcha.net', 'gstatic.com',
  'arkoselabs.com', 'funcaptcha.com', 'octocaptcha.com',
  'geetest.com', 'gtimg.com', 'qcloud.com', 'aliyuncs.com', 'alicdn.com',
  'dun.163.com', '163yun.com', 'dingxiang-inc.com', 'fengkongcloud.com',
  'perimeterx.net', 'px-cloud.net', 'px-cdn.net', 'humansecurity.com',
  'kasada.io', 'awswaf.com', 'incapsula.com', 'impervadns.net',
  'friendlycaptcha.com', 'mtcaptcha.com', 'procaptcha.com',
];
const VERIFICATION_HOST_TOKEN_RE = /(?:^|[.-])(?:captcha|challenge|datadome|turnstile|arkose|geetest|perimeterx|botguard|octocaptcha)(?:$|[.-])/i;
const VERIFICATION_PATH_RE = /\/(?:cdn-cgi\/challenge-platform|captcha|datadome|turnstile|recaptcha|hcaptcha)\b/i;
const PARTITIONED_COOKIE_RE = /(?:^|;)\s*partitioned(?:\s*;|=|\s*$)/i;
const FIREFOX_AUTH_VERSION = '137.0';
const BG_RESOURCE_TYPES = new Set(['xhr', 'media', 'webSocket', 'object', 'other']);
const HTTPS_UPGRADE_TTL_MS = 10_000;
const HTTPS_FALLBACK_TTL_MS = 5 * 60_000;
// Native C++ URL patterns for Chromium's network service — 0 JS calls on 99%+ of web requests!
const AD_HOST_SUFFIXES = [
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'adservice.google.com',
  'pagead2.googlesyndication.com', 'tpc.googlesyndication.com', 'google-analytics.com', 'googletagmanager.com',
  'adnxs.com', 'adsrvr.org', 'amazon-adsystem.com', 'criteo.com', 'criteo.net',
  'outbrain.com', 'taboola.com', 'scorecardresearch.com', 'quantserve.com', 'quantcount.com',
  'hotjar.com', 'mixpanel.com', 'segment.io', 'segment.com', 'moatads.com',
  'rubiconproject.com', 'pubmatic.com', 'openx.net', 'casalemedia.com', 'indexww.com',
  'smartadserver.com', 'adform.net', 'adroll.com', 'advertising.com', 'bidswitch.net',
  'bluekai.com', 'chartbeat.com', 'chartbeat.net', 'clicktale.net', 'comscore.com',
  'contextweb.com', 'crazyegg.com', 'demdex.net', 'doubleverify.com', 'exelator.com',
  'eyeota.net', 'flashtalking.com', 'fullstory.com', 'heapanalytics.com', 'iasds01.com',
  'adsafeprotected.com', 'imrworldwide.com', 'intentiq.com', 'krxd.net', 'liadm.com',
  'lijit.com', 'liveintent.com', 'lkqd.net', 'mathtag.com', 'media.net',
  'mediavine.com', 'mgid.com', 'ml314.com', 'newrelic.com', 'nr-data.net',
  'omtrdc.net', 'onetrust.com', 'optimizely.com', 'parsely.com', 'permutive.com',
  'pixel.wp.com', 'popads.net', 'popcash.net', 'propellerads.com', 'revcontent.com',
  'rfihub.com', 'rlcdn.com', 'sharethrough.com', 'simpli.fi', 'skimresources.com',
  'spotxchange.com', 'tapad.com', 'teads.tv', 'tidaltv.com', 'tremorhub.com',
  'tribalfusion.com', 'turn.com', 'yieldmo.com', 'zemanta.com', 'zedo.com',
  '3lift.com', '33across.com', 'amplitude.com', 'branch.io', 'bugsnag.com',
  'clarity.ms', 'connect.facebook.net', 'bat.bing.com', 'analytics.tiktok.com', 'ads-twitter.com',
  'static.ads-twitter.com', 'sc-static.net', 'tr.snapchat.com', 'ct.pinterest.com', 'px.ads.linkedin.com',
];
const AD_URL_PATTERNS = AD_HOST_SUFFIXES.map((d) => `*://*.${d}/*`);
const MULTI_PART_PUBLIC_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'gov.uk', 'ac.uk', 'com.au', 'net.au', 'org.au', 'co.jp', 'ne.jp', 'or.jp',
  'com.br', 'com.cn', 'net.cn', 'org.cn', 'com.hk', 'com.tw', 'co.kr', 'co.in', 'com.sg', 'co.nz',
  'com.mx', 'com.tr', 'com.ua', 'com.ar', 'co.za', 'com.my', 'com.ph', 'com.vn', 'com.pk',
]);
function extractRegistrableDomain(hostname = '') {
  const h = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!h || h === 'localhost' || /^\d+(?:\.\d+){3}$/.test(h) || h.includes(':')) return h;
  const parts = h.split('.');
  if (parts.length <= 2) return h;
  const lastTwo = parts.slice(-2).join('.');
  if (MULTI_PART_PUBLIC_SUFFIXES.has(lastTwo) && parts.length >= 3) return parts.slice(-3).join('.');
  return lastTwo;
}
function isThirdPartyRequest(requestUrl = '', firstPartyUrl = '') {
  if (!requestUrl || !firstPartyUrl) return false;
  try {
    const req = new URL(requestUrl);
    const top = new URL(firstPartyUrl);
    if (!['http:', 'https:'].includes(req.protocol) || !['http:', 'https:'].includes(top.protocol)) return false;
    const reqDom = extractRegistrableDomain(req.hostname);
    const topDom = extractRegistrableDomain(top.hostname);
    return Boolean(reqDom && topDom && reqDom !== topDom);
  } catch { return false; }
}
function normalizeAllowlistHost(raw = '') {
  let s = String(typeof raw === 'string' ? raw : (raw?.origin || '')).trim().toLowerCase();
  if (!s) return '';
  try {
    const u = new URL(s.includes('://') ? s : `https://${s}`);
    if (u.protocol === 'http:' || u.protocol === 'https:') s = u.hostname.toLowerCase();
  } catch {}
  return s.replace(/^www\./, '').replace(/\.$/, '');
}
function isOriginAllowlisted(firstPartyUrl = '', exceptions = []) {
  if (!firstPartyUrl || !Array.isArray(exceptions) || !exceptions.length) return false;
  const host = normalizeAllowlistHost(firstPartyUrl);
  if (!host) return false;
  return exceptions.some((raw) => {
    const entry = normalizeAllowlistHost(raw);
    return Boolean(entry && (host === entry || host.endsWith(`.${entry}`)));
  });
}
const AUTH_HEADER_URLS = [
  'https://accounts.google.com/*', 'https://accounts.google.co.uk/*', 'https://accounts.google.co.jp/*',
  'https://accounts.google.co.in/*', 'https://accounts.google.co.kr/*', 'https://accounts.google.ca/*',
  'https://accounts.google.de/*', 'https://accounts.google.fr/*', 'https://accounts.google.com.au/*',
  'https://accounts.google.com.br/*', 'https://accounts.youtube.com/*', 'https://myaccount.google.com/*',
  'https://gds.google.com/*',
  'http://localhost/*', 'http://127.0.0.1/*', 'http://[::1]/*',
  'https://localhost/*', 'https://127.0.0.1/*', 'https://[::1]/*',
];

function isLoopbackUrl(url = '') {
  if (typeof url !== 'string' || !url) return false;
  try {
    const h = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return h === 'localhost' || h === '::1' || /^127(?:\.\d{1,3}){3}$/.test(h);
  } catch { return false; }
}
function shouldUpgradeToHttps(url = '') {
  if (!/^http:\/\//i.test(url) || isLoopbackUrl(url)) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:') return null;
    if (u.port && u.port !== '80') return null;
    u.protocol = 'https:';
    return { host: u.hostname.toLowerCase(), redirectURL: u.href };
  } catch { return null; }
}
function isAdUrl(url = '') {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return AD_HOST_SUFFIXES.some((s) => h === s || h.endsWith(`.${s}`));
  } catch { return false; }
}
function safeTopFrameUrl(details) {
  try {
    const frame = details?.frame;
    if (frame && !frame.isDestroyed?.()) {
      const top = frame.top;
      if (top && !top.isDestroyed?.() && typeof top.url === 'string' && top.url) return top.url;
      if (typeof frame.url === 'string' && frame.url) return frame.url;
    }
  } catch {}
  return typeof details?.referrer === 'string' ? details.referrer : '';
}
function safeRequestFrameUrl(details) {
  try {
    const frame = details?.frame;
    if (frame && !frame.isDestroyed?.() && typeof frame.url === 'string' && frame.url) return frame.url;
  } catch {}
  return typeof details?.referrer === 'string' ? details.referrer : '';
}
function isVerificationUrl(url = '') {
  if (typeof url !== 'string' || !url) return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase().replace(/\.$/, '');
    if (VERIFICATION_HOST_SUFFIXES.some((s) => h === s || h.endsWith(`.${s}`))) return true;
    if (VERIFICATION_HOST_TOKEN_RE.test(h)) return true;
    if (VERIFICATION_PATH_RE.test(u.pathname || '')) return true;
    return false;
  } catch { return false; }
}
function isPartitionedSetCookie(value = '') {
  return typeof value === 'string' && PARTITIONED_COOKIE_RE.test(value);
}
function hasHeaderKey(headers, lowerName) {
  if (!headers || typeof headers !== 'object') return false;
  for (const k in headers) if (k.toLowerCase() === lowerName) return true;
  return false;
}

function browserUserAgent(fallback = '', chromeVersion = process.versions.chrome) {
  const cleaned = String(fallback || '').replace(/\s+(?:ChatGPT|Surfex|Geminii|Electron)\/[^\s]+/gi, '').replace(/\s{2,}/g, ' ').trim();
  return /Chrome\/\d+/i.test(cleaned) ? cleaned : `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion || '144.0.0.0'} Safari/537.36`;
}

function browserAcceptLanguages(preferred = []) {
  const tags = [];
  const add = (t) => { const c = String(t || '').split(';')[0].trim().replace(/_/g, '-'); if (c && !tags.some((x) => x.toLowerCase() === c.toLowerCase())) tags.push(c); };
  for (const raw of Array.isArray(preferred) ? preferred : []) {
    const c = String(raw || '').split(';')[0].trim().replace(/_/g, '-');
    if (!c) continue;
    const p = c.split('-');
    if (p.length === 3 && p[1].length === 4) { add(`${p[0]}-${p[2]}`); add(p[0]); } else { add(c); if (p[0] && p.length > 1) add(p[0]); }
  }
  add('en-US'); add('en');
  return tags.slice(0, 6).join(',') || 'zh-CN,zh,en-US,en';
}

function clientHintHeaders(userAgent = '', platform = process.platform) {
  const full = /Chrome\/(\d+(?:\.\d+){0,3})/i.exec(String(userAgent || ''))?.[1] || String(process.versions?.chrome || '144.0.0.0');
  const major = full.split('.')[0];
  const plat = platform === 'darwin' ? 'macOS' : platform === 'linux' ? 'Linux' : 'Windows';
  const fv = full.split('.').length >= 4 ? full : `${full}.0.0.0`.split('.').slice(0, 4).join('.');
  return {
    'Sec-CH-UA': `"Not?A_Brand";v="24", "Chromium";v="${major}", "Google Chrome";v="${major}"`,
    'Sec-CH-UA-Full-Version-List': `"Not?A_Brand";v="24.0.0.0", "Chromium";v="${fv}", "Google Chrome";v="${fv}"`,
    'Sec-CH-UA-Mobile': '?0', 'Sec-CH-UA-Platform': `"${plat}"`,
    'Sec-CH-UA-Platform-Version': platform === 'win32' ? '"15.0.0"' : '""',
    'Sec-CH-UA-Arch': '"x86"', 'Sec-CH-UA-Bitness': '"64"', 'Sec-CH-UA-Model': '""',
  };
}

function isGoogleAuthUrl(url = '') {
  if (typeof url !== 'string' || (!url.includes('google.') && !url.includes('accounts.youtube.com'))) return false;
  try { return GOOGLE_AUTH_HOST.test(new URL(url).hostname); } catch { return false; }
}

function googleAuthUserAgent(platform = process.platform) {
  const os = platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10.15' : platform === 'linux' ? 'X11; Linux x86_64' : 'Windows NT 10.0; Win64; x64';
  return `Mozilla/5.0 (${os}; rv:${FIREFOX_AUTH_VERSION}) Gecko/20100101 Firefox/${FIREFOX_AUTH_VERSION}`;
}

class SessionManager {
  constructor(opts = {}) {
    if (!opts.sessionModule || typeof opts.sessionModule.fromPartition !== 'function') throw new Error('SessionManager requires Electron session.fromPartition');
    Object.assign(this, {
      sessionModule: opts.sessionModule,
      createPermissionManager: opts.createPermissionManager || opts.permissionManagerFactory || (() => ({ install: () => {} })),
      createDownloadManager: opts.createDownloadManager || opts.downloadManagerFactory || (() => ({ install: () => {} })),
      proxySettingsProvider: opts.proxySettingsProvider || (() => ({})),
      privacySettingsProvider: opts.privacySettingsProvider || (() => ({})),
      languagesSettingsProvider: opts.languagesSettingsProvider || (() => ({})),
      ublockEnabledProvider: opts.ublockEnabledProvider || (() => true),
      onBlockedRequest: opts.onBlockedRequest || null,
      userAgentProvider: opts.userAgentProvider || (() => browserUserAgent()),
      acceptLanguagesProvider: opts.acceptLanguagesProvider || (() => browserAcceptLanguages()),
      normalPartition: opts.normalPartition || 'persist:main',
      privatePartition: (opts.privatePartition || 'main-private').startsWith('persist:') ? `private-${opts.privatePartition.slice(7)}` : (opts.privatePartition || 'main-private'),
      normalSession: null, privateSession: null, privateReferenceCount: 0,
      privatePermissionManager: null, privateDownloadManager: null, normalPermissionManager: null, normalDownloadManager: null,
      normalProxyReady: Promise.resolve(true), privateProxyReady: Promise.resolve(true),
      normalProxySettled: true, privateProxySettled: true,
      containerSessions: new Map(),
      headerGuardedSessions: new WeakSet(), observedSessions: new WeakSet(), httpsStateBySession: new WeakMap(),
      googleAuthWebContentsIds: new Set(), firefoxUaWebContentsIds: new Set(), trackedWebContents: new WeakSet(),
      wcNetworkActivity: new Map(), _headerFilterWildcard: new WeakMap(),
    });
    this.configureSessionHeaders(this.sessionModule.defaultSession);
    if (this.proxyConfig().mode !== 'system') this.applyProxyTo(this.sessionModule.defaultSession).catch(() => {});
  }

  syncWebContentsAuthMode(wc, url = '', { applyNativeUa = true } = {}) {
    if (!wc || wc.isDestroyed?.() || typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
    const wcId = Number.isInteger(wc.id) ? wc.id : null;
    const hadAuth = this.googleAuthWebContentsIds.size > 0 || this.firefoxUaWebContentsIds.size > 0;
    const authUa = googleAuthUserAgent();
    if (isGoogleAuthUrl(url)) {
      if (wcId !== null) this.googleAuthWebContentsIds.add(wcId);
      if (applyNativeUa) {
        if (wcId !== null) this.firefoxUaWebContentsIds.add(wcId);
        try { if (wc.getUserAgent?.() !== authUa) wc.setUserAgent?.(authUa); } catch {}
      }
      if (!hadAuth) this._syncHeaderFilter();
      return true;
    }
    if (wcId !== null) this.googleAuthWebContentsIds.delete(wcId);
    if (applyNativeUa) {
      const hadFirefoxUa = (wcId !== null && this.firefoxUaWebContentsIds.has(wcId)) || wc.getUserAgent?.() === authUa;
      if (wcId !== null) this.firefoxUaWebContentsIds.delete(wcId);
      if (hadFirefoxUa) {
        try { wc.setUserAgent?.(this.userAgentProvider?.() || browserUserAgent()); } catch {}
      }
    }
    const hasAuth = this.googleAuthWebContentsIds.size > 0 || this.firefoxUaWebContentsIds.size > 0;
    if (hadAuth !== hasAuth) this._syncHeaderFilter();
    return false;
  }

  trackWebContents(wc, initialUrl = '') {
    if (!wc || typeof wc.on !== 'function' || this.trackedWebContents.has(wc)) return false;
    this.trackedWebContents.add(wc);
    const wcId = Number.isInteger(wc.id) ? wc.id : null;
    if (initialUrl) this.syncWebContentsAuthMode(wc, initialUrl, { applyNativeUa: true });
    // In Electron 44+, wc.setUserAgent() triggers a reload of the currently committed page.
    // Calling it inside will-navigate / will-redirect aborts OAuth redirects (looping back to
    // Google's consent page). Only update tracking state there; apply native UA in did-start-navigation.
    const onPreNav = (e, url, isInPlace, main = true) => {
      if (e?.isSameDocument || isInPlace || e?.isMainFrame === false || main === false) return;
      const target = typeof url === 'string' && url ? url : (e?.url || '');
      if (target) this.syncWebContentsAuthMode(wc, target, { applyNativeUa: false });
    };
    const onStartNav = (e, url, isInPlace, main = true) => {
      if (e?.isSameDocument || isInPlace || e?.isMainFrame === false || main === false) return;
      const target = typeof url === 'string' && url ? url : (e?.url || '');
      if (target) this.syncWebContentsAuthMode(wc, target, { applyNativeUa: true });
    };
    wc.on('will-navigate', onPreNav);
    wc.on('will-redirect', onPreNav);
    wc.on('did-start-navigation', onStartNav);
    wc.once?.('destroyed', () => {
      if (wcId !== null) {
        const hadAuth = this.googleAuthWebContentsIds.size > 0 || this.firefoxUaWebContentsIds.size > 0;
        this.googleAuthWebContentsIds.delete(wcId);
        this.firefoxUaWebContentsIds.delete(wcId);
        this.wcNetworkActivity.delete(wcId);
        if (hadAuth && this.googleAuthWebContentsIds.size === 0 && this.firefoxUaWebContentsIds.size === 0) {
          this._syncHeaderFilter();
        }
      }
    });
    return true;
  }

  _noteNetworkStart(wcId, reqId) {
    if (!Number.isInteger(wcId)) return;
    let entry = this.wcNetworkActivity.get(wcId);
    if (!entry) { entry = { inFlight: new Map(), lastActivityAt: 0 }; this.wcNetworkActivity.set(wcId, entry); }
    const now = Date.now();
    entry.inFlight.set(reqId, now);
    entry.lastActivityAt = now;
  }

  _noteNetworkEnd(wcId, reqId) {
    if (!Number.isInteger(wcId)) return;
    const entry = this.wcNetworkActivity.get(wcId);
    if (!entry) return;
    entry.inFlight.delete(reqId);
    entry.lastActivityAt = Date.now();
  }

  isWebContentsNetworkBusy(wcId, recentWindowMs = 120_000) {
    if (!Number.isInteger(wcId)) return false;
    const entry = this.wcNetworkActivity.get(wcId);
    if (!entry) return false;
    const now = Date.now();
    for (const [reqId, startedAt] of entry.inFlight.entries()) {
      if (now - startedAt > 600_000) entry.inFlight.delete(reqId);
    }
    if (entry.inFlight.size > 0) return true;
    return recentWindowMs > 0 && entry.lastActivityAt > 0 && (now - entry.lastActivityAt) < recentWindowMs;
  }

  hasInFlightNetwork(wcId) {
    return this.isWebContentsNetworkBusy(wcId, 15_000);
  }

  configureSessionHeaders(s) {
    if (!s) return;
    const ua = this.userAgentProvider?.() || '', langs = this.acceptLanguagesProvider?.() || '';
    if (ua && typeof s.setUserAgent === 'function') s.setUserAgent(ua, langs || undefined);
    this.applyPrivacyTo(s);
    if (this.headerGuardedSessions.has(s)) return;
    this.headerGuardedSessions.add(s);

    // Non-blocking observers for background XHR/fetch/media/WebSocket activity (Chromium reports fetch() as 'xhr' or 'other')
    const bgFilter = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'], types: ['xhr', 'media', 'webSocket', 'object', 'other'] };
    if (typeof s.webRequest?.onSendHeaders === 'function') {
      try { s.webRequest.onSendHeaders(bgFilter, (d) => this._noteNetworkStart(d?.webContentsId, d?.id)); } catch {}
    }
    if (typeof s.webRequest?.onCompleted === 'function') {
      try { s.webRequest.onCompleted(bgFilter, (d) => this._noteNetworkEnd(d?.webContentsId, d?.id)); } catch {}
    }
    this._ensureRequestObservers(s);
  }

  _httpsState(s) {
    let st = this.httpsStateBySession.get(s);
    if (!st) { st = { upgraded: new Map(), fallback: new Map() }; this.httpsStateBySession.set(s, st); }
    return st;
  }

  _noteHttpsFallback(s, url = '') {
    try {
      const host = new URL(url).hostname.toLowerCase();
      const st = this._httpsState(s);
      const now = Date.now();
      const upgradedUntil = st.upgraded.get(host);
      if (!upgradedUntil || upgradedUntil <= now) return false;
      st.upgraded.delete(host);
      st.fallback.set(host, now + HTTPS_FALLBACK_TTL_MS);
      return true;
    } catch { return false; }
  }

  _ensureRequestObservers(s) {
    if (!s?.webRequest || this.observedSessions.has(s)) return;
    this.observedSessions.add(s);
    if (typeof s.webRequest.onErrorOccurred === 'function') {
      try {
        s.webRequest.onErrorOccurred({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (d) => {
          if (!d?.resourceType || BG_RESOURCE_TYPES.has(d.resourceType)) this._noteNetworkEnd(d?.webContentsId, d?.id);
          if (d?.resourceType === 'mainFrame' && d?.error !== 'net::ERR_ABORTED' && /^https:\/\//i.test(d?.url || '')) {
            this._noteHttpsFallback(s, d.url);
          }
        });
      } catch {}
    }
    if (typeof s.webRequest.onBeforeRedirect === 'function') {
      try {
        s.webRequest.onBeforeRedirect({ urls: ['https://*/*'], types: ['mainFrame'] }, (d) => {
          try {
            const from = new URL(d?.url || ''), to = new URL(d?.redirectURL || '');
            if (from.protocol === 'https:' && to.protocol === 'http:' && from.hostname.toLowerCase() === to.hostname.toLowerCase()) {
              this._noteHttpsFallback(s, d.url);
            }
          } catch {}
        });
      } catch {}
    }
  }

  applyPrivacyTo(s) {
    if (!s?.webRequest) return;
    this._ensureRequestObservers(s);
    let pv = {};
    try { pv = this.privacySettingsProvider?.() || {}; } catch {}
    const ua = this.userAgentProvider?.() || '';
    const httpsOnly = Boolean(pv.httpsOnly);
    const sendDnt = Boolean(pv.doNotTrack);
    const sendGpc = Boolean(pv.gpc);
    const block3p = Boolean(pv.blockThirdPartyCookies);
    const adblockExceptions = Array.isArray(pv.adblockExceptions) ? pv.adblockExceptions : [];

    if (typeof s.webRequest.onBeforeRequest === 'function') {
      const filter = httpsOnly ? { urls: ['http://*/*', ...AD_URL_PATTERNS] } : { urls: AD_URL_PATTERNS };
      s.webRequest.onBeforeRequest(filter, (details, cb) => {
        let called = false;
        const done = (res) => { if (!called) { called = true; try { cb(res); } catch {} } };
        try {
          const url = details?.url || '';
          if (httpsOnly && details?.resourceType === 'mainFrame') {
            const candidate = shouldUpgradeToHttps(url);
            if (candidate) {
              const st = this._httpsState(s);
              const now = Date.now();
              const fallbackUntil = st.fallback.get(candidate.host);
              if (fallbackUntil && fallbackUntil > now) return done({});
              if (fallbackUntil) st.fallback.delete(candidate.host);
              st.upgraded.set(candidate.host, now + HTTPS_UPGRADE_TTL_MS);
              return done({ redirectURL: candidate.redirectURL });
            }
          }
          if (details?.resourceType !== 'mainFrame' && this.ublockEnabledProvider?.() && (!httpsOnly || isAdUrl(url))) {
            const topUrl = adblockExceptions.length ? safeTopFrameUrl(details) : '';
            if (!isOriginAllowlisted(topUrl, adblockExceptions)) {
              try { this.onBlockedRequest?.(details.webContentsId, url); } catch {}
              return done({ cancel: true });
            }
          }
        } catch {}
        done({});
      });
    }

    this._installBeforeSendHeaders(s, { ua, sendDnt, sendGpc, blockThirdPartyCookies: block3p });
    this._installHeadersReceived(s, { blockThirdPartyCookies: block3p });
  }

  _installHeadersReceived(s, { blockThirdPartyCookies = false } = {}) {
    if (!s?.webRequest || typeof s.webRequest.onHeadersReceived !== 'function') return;
    // Never overwrite or clear main.js's guardDefaultSessionCookies listener on defaultSession.
    if (s === this.sessionModule.defaultSession) return;
    if (!blockThirdPartyCookies) {
      try { s.webRequest.onHeadersReceived(null); } catch {}
      return;
    }
    s.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, (details, cb) => {
      let called = false;
      const done = (res) => { if (!called) { called = true; try { cb(res); } catch {} } };
      try {
        const resp = details?.responseHeaders;
        if (!resp || typeof resp !== 'object' || !hasHeaderKey(resp, 'set-cookie')) return done({});
        const url = details?.url || '';
        const wcId = Number.isInteger(details?.webContentsId) ? details.webContentsId : null;
        if (details?.resourceType === 'mainFrame' || isGoogleAuthUrl(url) || isLoopbackUrl(url) || isVerificationUrl(url) || (wcId !== null && this.googleAuthWebContentsIds.has(wcId))) return done({});
        const topUrl = safeTopFrameUrl(details);
        const frameUrl = safeRequestFrameUrl(details);
        if (!topUrl || !isThirdPartyRequest(url, topUrl) || isVerificationUrl(topUrl) || isVerificationUrl(frameUrl)) return done({});
        let stripped = false;
        const next = {};
        for (const [k, v] of Object.entries(resp)) {
          if (k.toLowerCase() === 'set-cookie') {
            if (Array.isArray(v)) {
              const kept = v.filter(isPartitionedSetCookie);
              if (kept.length < v.length) stripped = true;
              if (kept.length) next[k] = kept;
            } else if (isPartitionedSetCookie(v)) {
              next[k] = v;
            } else {
              stripped = true;
            }
            continue;
          }
          next[k] = v;
        }
        return done(stripped ? { responseHeaders: next } : {});
      } catch {}
      done({});
    });
  }

  _installBeforeSendHeaders(s, { ua = this.userAgentProvider?.() || '', sendDnt = false, sendGpc = false, blockThirdPartyCookies = false } = {}) {
    if (!s?.webRequest || typeof s.webRequest.onBeforeSendHeaders !== 'function') return;
    const normalUa = ua || browserUserAgent();
    const hints = clientHintHeaders(normalUa);
    const secChUa = hints['Sec-CH-UA'];
    const secChUaFull = hints['Sec-CH-UA-Full-Version-List'];
    const lowEntropyHints = [
      ['Sec-CH-UA', secChUa],
      ['Sec-CH-UA-Mobile', hints['Sec-CH-UA-Mobile']],
      ['Sec-CH-UA-Platform', hints['Sec-CH-UA-Platform']],
    ];
    const authUa = googleAuthUserAgent();
    this._headerFilterWildcard.set(s, true);
    s.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, cb) => {
      let called = false;
      const done = (res) => { if (!called) { called = true; try { cb(res); } catch {} } };
      try {
        const headers = details?.requestHeaders ? { ...details.requestHeaders } : {};
        const url = details?.url || '';
        const directAuth = isGoogleAuthUrl(url);
        const loopback = isLoopbackUrl(url);
        const wcId = Number.isInteger(details?.webContentsId) ? details.webContentsId : null;
        if (directAuth && details?.resourceType === 'mainFrame' && wcId !== null && !this.googleAuthWebContentsIds.has(wcId)) {
          this.googleAuthWebContentsIds.add(wcId);
          this._syncHeaderFilter();
        }
        const isGoogleAuthReq = directAuth || (details?.resourceType !== 'mainFrame' && !loopback && wcId !== null && this.googleAuthWebContentsIds.has(wcId));
        if (isGoogleAuthReq) {
          let hasUa = false;
          for (const k in headers) { const l = k.toLowerCase(); if (l.startsWith('sec-ch-ua')) delete headers[k]; else if (l === 'user-agent') { headers[k] = authUa; hasUa = true; } }
          if (!hasUa) headers['User-Agent'] = authUa;
          return done({ requestHeaders: headers });
        }
        let restoredUa = false;
        let secChUaKey = null;
        let secChUaFullKey = null;
        for (const k in headers) {
          const l = k.toLowerCase();
          if (l === 'user-agent' && headers[k] === authUa) {
            headers[k] = normalUa;
            restoredUa = true;
          } else if (l === 'sec-ch-ua') {
            secChUaKey = k;
          } else if (l === 'sec-ch-ua-full-version-list') {
            secChUaFullKey = k;
          }
        }
        if (blockThirdPartyCookies && details?.resourceType !== 'mainFrame' && !loopback && !isVerificationUrl(url) && hasHeaderKey(headers, 'cookie')) {
          const topUrl = safeTopFrameUrl(details);
          const frameUrl = safeRequestFrameUrl(details);
          if (topUrl && isThirdPartyRequest(url, topUrl) && !isVerificationUrl(topUrl) && !isVerificationUrl(frameUrl)) {
            for (const k in headers) if (k.toLowerCase() === 'cookie') delete headers[k];
          }
        }
        // Keep Sec-CH-UA aligned with real Google Chrome across all normal HTTPS/HTTP requests without injecting unrequested high-entropy headers.
        if (secChUaKey) {
          headers[secChUaKey] = secChUa;
        } else if (restoredUa || loopback || details?.resourceType === 'mainFrame' || details?.resourceType === 'subFrame') {
          for (const [hk, hv] of lowEntropyHints) {
            if (!hasHeaderKey(headers, hk.toLowerCase())) headers[hk] = hv;
            else if (hk === 'Sec-CH-UA') headers[hk] = hv;
          }
        }
        if (secChUaFullKey) headers[secChUaFullKey] = secChUaFull;
        if (sendDnt) headers.DNT = '1';
        if (sendGpc) headers['Sec-GPC'] = '1';
        return done({ requestHeaders: headers });
      } catch {}
      done({});
    });
  }

  getAllSessions() {
    const out = [this.sessionModule.defaultSession, this.normalSession, this.privateSession];
    for (const entry of this.containerSessions.values()) if (entry?.session) out.push(entry.session);
    return out.filter(Boolean);
  }

  getAdblockRuleCount() { return AD_HOST_SUFFIXES.length; }

  _syncHeaderFilter() {
    let pv = {};
    try { pv = this.privacySettingsProvider?.() || {}; } catch {}
    const sendDnt = Boolean(pv.doNotTrack);
    const sendGpc = Boolean(pv.gpc);
    const block3p = Boolean(pv.blockThirdPartyCookies);
    const wantWildcard = Boolean(sendDnt || sendGpc || block3p || this.googleAuthWebContentsIds.size > 0 || this.firefoxUaWebContentsIds.size > 0);
    const ua = this.userAgentProvider?.() || '';
    for (const s of this.getAllSessions()) {
      if (!s || this._headerFilterWildcard.get(s) === wantWildcard) continue;
      this._installBeforeSendHeaders(s, { ua, sendDnt, sendGpc, blockThirdPartyCookies: block3p });
    }
  }

  applyPrivacy() {
    for (const s of this.getAllSessions()) this.applyPrivacyTo(s);
    return true;
  }

  applySpellCheckTo(s) {
    if (!s) return false;
    let lang = {};
    try { lang = this.languagesSettingsProvider?.() || {}; } catch {}
    const enabled = Boolean(lang.spellCheck);
    try { s.setSpellCheckerEnabled?.(enabled); } catch {}
    if (enabled && typeof s.setSpellCheckerLanguages === 'function') {
      const raw = Array.isArray(lang.preferred) ? lang.preferred : String(lang.preferred || 'en-US').split(',');
      const cleaned = raw.map((x) => String(x || '').trim()).filter(Boolean);
      if (cleaned.length) { try { s.setSpellCheckerLanguages(cleaned); } catch {} }
    }
    return true;
  }

  applySpellCheck() {
    for (const s of this.getAllSessions()) {
      if (s !== this.sessionModule.defaultSession) this.applySpellCheckTo(s);
    }
    return true;
  }

  createSession(partition, privateMode) {
    const s = this.sessionModule.fromPartition(partition, { cache: !privateMode });
    this.applySpellCheckTo(s);
    this.configureSessionHeaders(s); installLocalFiles(s);
    const pm = this.createPermissionManager({ session: s, privateMode }), dm = this.createDownloadManager({ session: s, privateMode });
    pm?.install?.(s); dm?.install?.(s, { privateMode });
    const needsProxy = this.proxyConfig().mode !== 'system';
    if (privateMode) this.privateProxySettled = !needsProxy;
    else this.normalProxySettled = !needsProxy;
    const proxyPromise = !needsProxy
      ? Promise.resolve(true)
      : this.applyProxyTo(s).catch(() => false).finally(() => {
        if (privateMode) this.privateProxySettled = true;
        else this.normalProxySettled = true;
      });
    if (privateMode) this.privateProxyReady = proxyPromise; else this.normalProxyReady = proxyPromise;
    return { session: s, permissionManager: pm, downloadManager: dm };
  }

  whenNormalProxyReady(ms = 1500) {
    this.getNormalSession();
    if (this.normalProxySettled) return Promise.resolve(true);
    return Promise.race([this.normalProxyReady || Promise.resolve(true), new Promise((r) => { const t = setTimeout(() => r(false), Math.max(50, Number(ms) || 1500)); t.unref?.(); })]);
  }

  whenPrivateProxyReady(ms = 1500) {
    if (!this.privateSession || this.privateProxySettled) return Promise.resolve(true);
    return Promise.race([this.privateProxyReady || Promise.resolve(true), new Promise((r) => { const t = setTimeout(() => r(false), Math.max(50, Number(ms) || 1500)); t.unref?.(); })]);
  }

  preconnect(url, { privateMode = false, numSockets = 2 } = {}) {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
    try {
      const s = privateMode ? this.privateSession : (this.normalSession || this.getNormalSession());
      if (typeof s?.preconnect === 'function') { s.preconnect({ url, numSockets }); return true; }
    } catch {}
    return false;
  }

  proxyConfig() {
    let p = {}; try { p = this.proxySettingsProvider?.() || {}; } catch {}
    const bypass = (typeof p.proxyBypass === 'string' && p.proxyBypass.trim()) ? p.proxyBypass.trim() : 'localhost,127.0.0.1,<local>';
    if (p.proxyMode === 'direct') return { mode: 'direct' };
    if (p.proxyMode === 'dove') return { mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:17897', proxyBypassRules: bypass };
    if (p.proxyMode === 'lisahost') return { mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:28443', proxyBypassRules: bypass };
    if ((p.proxyMode === 'manual' || p.proxyMode === 'custom') && typeof p.proxyRules === 'string' && p.proxyRules.trim()) {
      return { mode: 'fixed_servers', proxyRules: p.proxyRules.trim(), proxyBypassRules: bypass };
    }
    return { mode: 'system' };
  }

  applyProxyTo(s) {
    if (!s || typeof s.setProxy !== 'function') return Promise.resolve(false);
    try { return Promise.resolve(s.setProxy(this.proxyConfig())).then(() => true).catch(() => false); } catch { return Promise.resolve(false); }
  }
  applyProxy() { return Promise.all(this.getAllSessions().map((s) => this.applyProxyTo(s))).then((r) => r.some(Boolean)); }

  partitionForContainer(containerId, { temporary = false } = {}) {
    const safe = String(containerId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
    if (!safe) return this.normalPartition;
    return temporary ? `container-temp-${safe}` : `persist:container-${safe}`;
  }

  ensureContainerSession(containerId, { temporary = false } = {}) {
    const key = String(containerId || '').trim();
    if (!key) return { session: this.getNormalSession(), partition: this.normalPartition };
    const existing = this.containerSessions.get(key);
    if (existing) return existing;
    this.getNormalSession();
    const partition = this.partitionForContainer(key, { temporary });
    const s = this.sessionModule.fromPartition(partition, { cache: !temporary });
    this.applySpellCheckTo(s);
    this.configureSessionHeaders(s);
    installLocalFiles(s);
    const pm = this.normalPermissionManager;
    const dm = this.normalDownloadManager || this.createDownloadManager({ session: s, privateMode: false });
    pm?.install?.(s);
    dm?.install?.(s, { privateMode: false });
    if (this.proxyConfig().mode !== 'system') this.applyProxyTo(s).catch(() => {});
    const entry = { session: s, partition, permissionManager: pm, downloadManager: dm, temporary: Boolean(temporary) };
    this.containerSessions.set(key, entry);
    return entry;
  }

  async removeContainerSession(containerId) {
    const key = String(containerId || '').trim();
    if (!key) return false;
    const entry = this.containerSessions.get(key);
    this.containerSessions.delete(key);
    const targets = [];
    if (entry?.session) targets.push(entry.session);
    else {
      try { targets.push(this.sessionModule.fromPartition(this.partitionForContainer(key, { temporary: false }), { cache: true })); } catch {}
      try { targets.push(this.sessionModule.fromPartition(this.partitionForContainer(key, { temporary: true }), { cache: false })); } catch {}
    }
    for (const s of targets) {
      for (const fn of [() => s?.clearStorageData?.(), () => s?.clearCache?.(), () => s?.clearAuthCache?.(), () => s?.clearHostResolverCache?.(), () => s?.clearCodeCaches?.()]) {
        try { await fn(); } catch {}
      }
    }
    return targets.length > 0;
  }

  getNormalSession() {
    if (!this.normalSession) { const c = this.createSession(this.normalPartition, false); this.normalSession = c.session; this.normalPermissionManager = c.permissionManager; this.normalDownloadManager = c.downloadManager; }
    return this.normalSession;
  }
  acquirePrivateSession() {
    if (!this.privateSession) { const c = this.createSession(this.privatePartition, true); this.privateSession = c.session; this.privatePermissionManager = c.permissionManager; this.privateDownloadManager = c.downloadManager; }
    this.privateReferenceCount += 1; return this.privateSession;
  }
  async releasePrivateSession() {
    if (this.privateReferenceCount === 0) return false;
    if (--this.privateReferenceCount > 0 || !this.privateSession) return true;
    const { privateSession: s, privatePermissionManager: pm, privateDownloadManager: dm } = this;
    this.privateSession = this.privatePermissionManager = this.privateDownloadManager = null;
    let err = null;
    for (const fn of [() => s.clearStorageData?.(), () => s.clearCache?.(), () => s.clearAuthCache?.(), () => s.clearHostResolverCache?.(), () => s.clearCodeCaches?.(), () => pm?.clearSession?.(), () => dm?.clearPrivate?.()]) {
      try { await fn(); } catch (e) { err ||= e; }
    }
    if (err) throw err;
    return true;
  }
  async clearPrivateNow() { while (this.privateReferenceCount > 0) await this.releasePrivateSession(); return true; }
}

module.exports = {
  SessionManager, browserAcceptLanguages, browserUserAgent, clientHintHeaders,
  isGoogleAuthUrl, googleAuthUserAgent, extractRegistrableDomain, isThirdPartyRequest,
  normalizeAllowlistHost, isOriginAllowlisted, isVerificationUrl, AD_HOST_SUFFIXES,
};
