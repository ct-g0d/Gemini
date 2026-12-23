'use strict';

const { installLocalFiles } = require('./local-files.js');

const GOOGLE_AUTH_HOST = /(^|\.)(accounts\.google\.[a-z.]+|accounts\.youtube\.com|myaccount\.google\.[a-z.]+|gds\.google\.com)$/i;
const FIREFOX_AUTH_VERSION = '137.0';
// Native C++ URL patterns for Chromium's network service — 0 JS calls on 99.9% of web requests!
const AD_URL_PATTERNS = [
  '*://*.doubleclick.net/*', '*://*.googlesyndication.com/*', '*://*.googleadservices.com/*',
  '*://*.adservice.google.com/*', '*://*.adnxs.com/*', '*://*.adsrvr.org/*', '*://*.amazon-adsystem.com/*',
  '*://*.criteo.com/*', '*://*.outbrain.com/*', '*://*.taboola.com/*', '*://*.scorecardresearch.com/*',
  '*://*.quantserve.com/*', '*://*.hotjar.com/*', '*://*.mixpanel.com/*', '*://*.segment.io/*',
  '*://*.moatads.com/*', '*://*.rubiconproject.com/*', '*://*.pubmatic.com/*', '*://*.openx.net/*',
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
      headerGuardedSessions: new WeakSet(), googleAuthWebContentsIds: new Set(), trackedWebContents: new WeakSet(),
      wcNetworkActivity: new Map(),
    });
    this.configureSessionHeaders(this.sessionModule.defaultSession);
    if (this.proxyConfig().mode !== 'system') this.applyProxyTo(this.sessionModule.defaultSession).catch(() => {});
  }

  syncWebContentsAuthMode(wc, url = '') {
    if (!wc || wc.isDestroyed?.() || typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
    const wcId = Number.isInteger(wc.id) ? wc.id : null;
    if (isGoogleAuthUrl(url)) {
      if (wcId !== null) this.googleAuthWebContentsIds.add(wcId);
      const authUa = googleAuthUserAgent();
      try { if (wc.getUserAgent?.() !== authUa) wc.setUserAgent?.(authUa); } catch {}
      return true;
    }
    if (wcId !== null && this.googleAuthWebContentsIds.has(wcId)) {
      this.googleAuthWebContentsIds.delete(wcId);
      try { wc.setUserAgent?.(this.userAgentProvider?.() || browserUserAgent()); } catch {}
    }
    return false;
  }

  trackWebContents(wc, initialUrl = '') {
    if (!wc || typeof wc.on !== 'function' || this.trackedWebContents.has(wc)) return false;
    this.trackedWebContents.add(wc);
    const wcId = Number.isInteger(wc.id) ? wc.id : null;
    if (initialUrl) this.syncWebContentsAuthMode(wc, initialUrl);
    const onNav = (e, url, _inPlace, main = true) => {
      if (e?.isSameDocument || e?.isMainFrame === false || main === false) return;
      const target = typeof url === 'string' && url ? url : (e?.url || '');
      if (target) this.syncWebContentsAuthMode(wc, target);
    };
    wc.on('will-navigate', onNav); wc.on('will-redirect', onNav); wc.on('did-start-navigation', onNav);
    wc.once?.('destroyed', () => {
      if (wcId !== null) {
        this.googleAuthWebContentsIds.delete(wcId);
        this.wcNetworkActivity.delete(wcId);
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
    if (this.headerGuardedSessions.has(s)) return;
    this.headerGuardedSessions.add(s);

    // Ad/tracker filter runs natively in Chromium's C++ network thread (only matches ad URLs)
    if (typeof s.webRequest?.onBeforeRequest === 'function') {
      s.webRequest.onBeforeRequest({ urls: AD_URL_PATTERNS }, (details, cb) => {
        if (details?.resourceType !== 'mainFrame' && this.ublockEnabledProvider?.()) {
          this.onBlockedRequest?.(details.webContentsId, details.url);
          return cb({ cancel: true });
        }
        cb({});
      });
    }

    // Header rewrite scoped strictly to Google auth + loopback — zero JS overhead on all other websites!
    if (typeof s.webRequest?.onBeforeSendHeaders === 'function') {
      const hintEntries = Object.entries(clientHintHeaders(ua));
      const hintNames = new Set(hintEntries.map(([n]) => n.toLowerCase()));
      const authUa = googleAuthUserAgent();
      s.webRequest.onBeforeSendHeaders({ urls: AUTH_HEADER_URLS }, (details, cb) => {
        const headers = details?.requestHeaders ? { ...details.requestHeaders } : {};
        const directAuth = isGoogleAuthUrl(details?.url);
        if (directAuth && details?.resourceType === 'mainFrame' && Number.isInteger(details?.webContentsId)) this.googleAuthWebContentsIds.add(details.webContentsId);
        if (directAuth || (Number.isInteger(details?.webContentsId) && this.googleAuthWebContentsIds.has(details.webContentsId))) {
          let hasUa = false;
          for (const k in headers) { const l = k.toLowerCase(); if (l.startsWith('sec-ch-ua')) delete headers[k]; else if (l === 'user-agent') { headers[k] = authUa; hasUa = true; } }
          if (!hasUa) headers['User-Agent'] = authUa;
          return cb({ requestHeaders: headers });
        }
        for (const k in headers) if (hintNames.has(k.toLowerCase())) delete headers[k];
        for (const [k, v] of hintEntries) headers[k] = v;
        cb({ requestHeaders: headers });
      });
    }

    // Non-blocking observers for background XHR/fetch/media/WebSocket activity (Chromium reports fetch() as 'xhr')
    const bgFilter = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'], types: ['xhr', 'media', 'webSocket', 'object'] };
    if (typeof s.webRequest?.onSendHeaders === 'function') {
      try { s.webRequest.onSendHeaders(bgFilter, (d) => this._noteNetworkStart(d?.webContentsId, d?.id)); } catch {}
    }
    if (typeof s.webRequest?.onCompleted === 'function') {
      try { s.webRequest.onCompleted(bgFilter, (d) => this._noteNetworkEnd(d?.webContentsId, d?.id)); } catch {}
    }
    if (typeof s.webRequest?.onErrorOccurred === 'function') {
      try { s.webRequest.onErrorOccurred(bgFilter, (d) => this._noteNetworkEnd(d?.webContentsId, d?.id)); } catch {}
    }
  }

  createSession(partition, privateMode) {
    const s = this.sessionModule.fromPartition(partition, { cache: !privateMode });
    try { s.setSpellCheckerEnabled?.(false); } catch {}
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
