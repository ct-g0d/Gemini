'use strict';

const { installLocalFiles } = require('./local-files.js');

const GOOGLE_AUTH_HOST = /(^|\.)(accounts\.google\.[a-z.]+|accounts\.youtube\.com|myaccount\.google\.[a-z.]+|gds\.google\.com)$/i;
const FIREFOX_AUTH_VERSION = '137.0';
const BG_RESOURCE_TYPES = new Set(['xhr', 'media', 'webSocket', 'object']);
const HTTPS_UPGRADE_TTL_MS = 10_000;
const HTTPS_FALLBACK_TTL_MS = 5 * 60_000;
// Native C++ URL patterns for Chromium's network service — 0 JS calls on 99.9% of web requests!
const AD_URL_PATTERNS = [
  '*://*.doubleclick.net/*', '*://*.googlesyndication.com/*', '*://*.googleadservices.com/*',
  '*://*.adservice.google.com/*', '*://*.adnxs.com/*', '*://*.adsrvr.org/*', '*://*.amazon-adsystem.com/*',
  '*://*.criteo.com/*', '*://*.outbrain.com/*', '*://*.taboola.com/*', '*://*.scorecardresearch.com/*',
  '*://*.quantserve.com/*', '*://*.hotjar.com/*', '*://*.mixpanel.com/*', '*://*.segment.io/*',
  '*://*.moatads.com/*', '*://*.rubiconproject.com/*', '*://*.pubmatic.com/*', '*://*.openx.net/*',
];
const AD_HOST_SUFFIXES = [
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com',
  'adservice.google.com', 'adnxs.com', 'adsrvr.org', 'amazon-adsystem.com',
  'criteo.com', 'outbrain.com', 'taboola.com', 'scorecardresearch.com',
  'quantserve.com', 'hotjar.com', 'mixpanel.com', 'segment.io',
  'moatads.com', 'rubiconproject.com', 'pubmatic.com', 'openx.net',
];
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
    'Sec-CH-UA': `"Not?A_Brand";v="99", "Google Chrome";v="${major}", "Chromium";v="${major}"`,
    'Sec-CH-UA-Full-Version-List': `"Not?A_Brand";v="99.0.0.0", "Google Chrome";v="${fv}", "Chromium";v="${fv}"`,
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

    // Non-blocking observers for background XHR/fetch/media/WebSocket activity (Chromium reports fetch() as 'xhr')
    const bgFilter = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'], types: ['xhr', 'media', 'webSocket', 'object'] };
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

    if (typeof s.webRequest.onBeforeRequest === 'function') {
      const filter = httpsOnly ? { urls: ['http://*/*', ...AD_URL_PATTERNS] } : { urls: AD_URL_PATTERNS };
      s.webRequest.onBeforeRequest(filter, (details, cb) => {
        const url = details?.url || '';
        if (httpsOnly && details?.resourceType === 'mainFrame') {
          const candidate = shouldUpgradeToHttps(url);
          if (candidate) {
            const st = this._httpsState(s);
            const now = Date.now();
            const fallbackUntil = st.fallback.get(candidate.host);
            if (fallbackUntil && fallbackUntil > now) return cb({});
            if (fallbackUntil) st.fallback.delete(candidate.host);
            st.upgraded.set(candidate.host, now + HTTPS_UPGRADE_TTL_MS);
            return cb({ redirectURL: candidate.redirectURL });
          }
        }
        if (details?.resourceType !== 'mainFrame' && this.ublockEnabledProvider?.() && (!httpsOnly || isAdUrl(url))) {
          this.onBlockedRequest?.(details.webContentsId, url);
          return cb({ cancel: true });
        }
        cb({});
      });
    }

    this._installBeforeSendHeaders(s, { ua, sendDnt, sendGpc });
  }

  _installBeforeSendHeaders(s, { ua = this.userAgentProvider?.() || '', sendDnt = false, sendGpc = false } = {}) {
    if (!s?.webRequest || typeof s.webRequest.onBeforeSendHeaders !== 'function') return;
    const normalUa = ua || browserUserAgent();
    const hintEntries = Object.entries(clientHintHeaders(normalUa));
    const hintNames = new Set(hintEntries.map(([n]) => n.toLowerCase()));
    const authUa = googleAuthUserAgent();
    const wildcard = Boolean(sendDnt || sendGpc || this.googleAuthWebContentsIds.size > 0 || this.firefoxUaWebContentsIds.size > 0);
    this._headerFilterWildcard.set(s, wildcard);
    const filter = wildcard ? { urls: ['http://*/*', 'https://*/*'] } : { urls: AUTH_HEADER_URLS };
    s.webRequest.onBeforeSendHeaders(filter, (details, cb) => {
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
        return cb({ requestHeaders: headers });
      }
      let restoredUa = false;
      for (const k in headers) {
        if (k.toLowerCase() === 'user-agent' && headers[k] === authUa) {
          headers[k] = normalUa;
          restoredUa = true;
        }
      }
      if (restoredUa || loopback || !(sendDnt || sendGpc)) {
        for (const k in headers) if (hintNames.has(k.toLowerCase())) delete headers[k];
        for (const [k, v] of hintEntries) headers[k] = v;
      }
      if (sendDnt) headers.DNT = '1';
      if (sendGpc) headers['Sec-GPC'] = '1';
      cb({ requestHeaders: headers });
    });
  }

  _syncHeaderFilter() {
    let pv = {};
    try { pv = this.privacySettingsProvider?.() || {}; } catch {}
    const sendDnt = Boolean(pv.doNotTrack);
    const sendGpc = Boolean(pv.gpc);
    const wantWildcard = Boolean(sendDnt || sendGpc || this.googleAuthWebContentsIds.size > 0 || this.firefoxUaWebContentsIds.size > 0);
    const ua = this.userAgentProvider?.() || '';
    for (const s of [this.sessionModule.defaultSession, this.normalSession, this.privateSession]) {
      if (!s || this._headerFilterWildcard.get(s) === wantWildcard) continue;
      this._installBeforeSendHeaders(s, { ua, sendDnt, sendGpc });
    }
  }

  applyPrivacy() {
    this.applyPrivacyTo(this.sessionModule.defaultSession);
    this.applyPrivacyTo(this.normalSession);
    this.applyPrivacyTo(this.privateSession);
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
    this.applySpellCheckTo(this.normalSession);
    this.applySpellCheckTo(this.privateSession);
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
  applyProxy() { return Promise.all([this.applyProxyTo(this.sessionModule.defaultSession), this.applyProxyTo(this.normalSession), this.applyProxyTo(this.privateSession)]).then((r) => r.some(Boolean)); }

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

module.exports = { SessionManager, browserAcceptLanguages, browserUserAgent, clientHintHeaders, isGoogleAuthUrl, googleAuthUserAgent };
