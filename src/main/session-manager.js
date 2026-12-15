'use strict';

const { installLocalFiles } = require('./local-files.js');

const GOOGLE_AUTH_HOST = /(^|\.)(accounts\.google\.[a-z.]+|accounts\.youtube\.com|myaccount\.google\.[a-z.]+|gds\.google\.com)$/i;
const FIREFOX_AUTH_VERSION = '137.0';
const AD_TRACKER_HOSTS = /(^|\.)(doubleclick\.net|googlesyndication\.com|googleadservices\.com|adservice\.google\.com|adnxs\.com|adsrvr\.org|amazon-adsystem\.com|criteo\.com|outbrain\.com|taboola\.com|scorecardresearch\.com|quantserve\.com|hotjar\.com|mixpanel\.com|segment\.io|facebook\.net|ads-twitter\.com|moatads\.com|rubiconproject\.com|pubmatic\.com|openx\.net|casalemedia\.com|indexww\.com)$/i;

function browserUserAgent(fallback = '', chromeVersion = process.versions.chrome) {
  const cleaned = String(fallback || '')
    .replace(/\s+(?:ChatGPT|Surfex|Geminii|Electron)\/[^\s]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (/Chrome\/\d+/i.test(cleaned)) return cleaned;
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion || '144.0.0.0'} Safari/537.36`;
}

function browserAcceptLanguages(preferred = []) {
  const tags = [];
  const add = (tag) => {
    const clean = String(tag || '').split(';')[0].trim().replace(/_/g, '-');
    if (clean && !tags.some((t) => t.toLowerCase() === clean.toLowerCase())) tags.push(clean);
  };
  for (const raw of Array.isArray(preferred) ? preferred : []) {
    const clean = String(raw || '').split(';')[0].trim().replace(/_/g, '-');
    if (!clean) continue;
    const parts = clean.split('-');
    if (parts.length === 3 && parts[1].length === 4) { add(`${parts[0]}-${parts[2]}`); add(parts[0]); continue; }
    add(clean);
    if (parts[0] && parts.length > 1) add(parts[0]);
  }
  add('en-US'); add('en');
  return tags.slice(0, 6).join(',') || 'zh-CN,zh,en-US,en';
}

function clientHintHeaders(userAgent = '', platform = process.platform) {
  const full = /Chrome\/(\d+(?:\.\d+){0,3})/i.exec(String(userAgent || ''))?.[1] || String(process.versions?.chrome || '144.0.0.0');
  const major = full.split('.')[0];
  const platformName = platform === 'darwin' ? 'macOS' : platform === 'linux' ? 'Linux' : 'Windows';
  const fullVersion = full.split('.').length >= 4 ? full : `${full}.0.0.0`.split('.').slice(0, 4).join('.');
  return {
    'Sec-CH-UA': `"Not?A_Brand";v="99", "Google Chrome";v="${major}", "Chromium";v="${major}"`,
    'Sec-CH-UA-Full-Version-List': `"Not?A_Brand";v="99.0.0.0", "Google Chrome";v="${fullVersion}", "Chromium";v="${fullVersion}"`,
    'Sec-CH-UA-Mobile': '?0',
    'Sec-CH-UA-Platform': `"${platformName}"`,
    'Sec-CH-UA-Platform-Version': platform === 'win32' ? '"15.0.0"' : '""',
    'Sec-CH-UA-Arch': '"x86"',
    'Sec-CH-UA-Bitness': '"64"',
    'Sec-CH-UA-Model': '""',
  };
}

function isGoogleAuthUrl(url = '') {
  if (typeof url !== 'string' || (!url.includes('google.') && !url.includes('accounts.youtube.com'))) return false;
  try { return GOOGLE_AUTH_HOST.test(new URL(url).hostname); } catch { return false; }
}

function googleAuthUserAgent(platform = process.platform) {
  const osToken = platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10.15' : platform === 'linux' ? 'X11; Linux x86_64' : 'Windows NT 10.0; Win64; x64';
  return `Mozilla/5.0 (${osToken}; rv:${FIREFOX_AUTH_VERSION}) Gecko/20100101 Firefox/${FIREFOX_AUTH_VERSION}`;
}

class SessionManager {
  constructor({
    sessionModule,
    permissionManagerFactory, createPermissionManager,
    downloadManagerFactory, createDownloadManager,
    proxySettingsProvider = () => ({}),
    privacySettingsProvider = () => ({}),
    ublockEnabledProvider = () => true,
    onBlockedRequest = null,
    userAgentProvider = () => browserUserAgent(),
    acceptLanguagesProvider = () => browserAcceptLanguages(),
    normalPartition = 'persist:main',
    privatePartition = 'main-private',
  } = {}) {
    if (!sessionModule || typeof sessionModule.fromPartition !== 'function') throw new Error('SessionManager requires Electron session.fromPartition');
    this.sessionModule = sessionModule;
    this.createPermissionManager = createPermissionManager || permissionManagerFactory || (() => ({ install: () => {} }));
    this.createDownloadManager = createDownloadManager || downloadManagerFactory || (() => ({ install: () => {} }));
    this.proxySettingsProvider = proxySettingsProvider;
    this.privacySettingsProvider = privacySettingsProvider;
    this.ublockEnabledProvider = ublockEnabledProvider;
    this.onBlockedRequest = onBlockedRequest;
    this.userAgentProvider = userAgentProvider;
    this.acceptLanguagesProvider = acceptLanguagesProvider;
    this.normalPartition = normalPartition;
    this.privatePartition = privatePartition.startsWith('persist:') ? `private-${privatePartition.slice(7)}` : privatePartition;
    this.normalSession = null;
    this.privateSession = null;
    this.privateReferenceCount = 0;
    this.privatePermissionManager = null;
    this.privateDownloadManager = null;
    this.normalPermissionManager = null;
    this.normalDownloadManager = null;
    this.normalProxyReady = Promise.resolve(true);
    this.privateProxyReady = Promise.resolve(true);
    this.headerGuardedSessions = new WeakSet();
    this.googleAuthWebContentsIds = new Set();
    this.trackedWebContents = new WeakSet();
    this.configureSessionHeaders(this.sessionModule.defaultSession);
    if (this.proxyConfig().mode !== 'system') this.applyProxyTo(this.sessionModule.defaultSession).catch(() => {});
  }

  syncWebContentsAuthMode(webContents, url = '') {
    if (!webContents || webContents.isDestroyed?.() || typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
    const wcId = Number.isInteger(webContents.id) ? webContents.id : null;
    if (isGoogleAuthUrl(url)) {
      if (wcId !== null) this.googleAuthWebContentsIds.add(wcId);
      const authUa = googleAuthUserAgent();
      try { if (webContents.getUserAgent?.() !== authUa) webContents.setUserAgent?.(authUa); } catch {}
      return true;
    }
    if (wcId !== null && this.googleAuthWebContentsIds.has(wcId)) {
      this.googleAuthWebContentsIds.delete(wcId);
      try { webContents.setUserAgent?.(this.userAgentProvider?.() || browserUserAgent()); } catch {}
    }
    return false;
  }

  trackWebContents(webContents, initialUrl = '') {
    if (!webContents || typeof webContents.on !== 'function' || this.trackedWebContents.has(webContents)) return false;
    this.trackedWebContents.add(webContents);
    const wcId = Number.isInteger(webContents.id) ? webContents.id : null;
    if (initialUrl) this.syncWebContentsAuthMode(webContents, initialUrl);
    const onNav = (event, url, _isInPlace, isMainFrame = true) => {
      if (event?.isSameDocument || event?.isMainFrame === false || isMainFrame === false) return;
      const target = typeof url === 'string' && url ? url : (event?.url || '');
      if (target) this.syncWebContentsAuthMode(webContents, target);
    };
    webContents.on('will-navigate', onNav);
    webContents.on('will-redirect', onNav);
    webContents.on('did-start-navigation', onNav);
    webContents.once?.('destroyed', () => { if (wcId !== null) this.googleAuthWebContentsIds.delete(wcId); });
    return true;
  }

  configureSessionHeaders(targetSession) {
    if (!targetSession) return;
    const ua = this.userAgentProvider?.() || '';
    const langs = this.acceptLanguagesProvider?.() || '';
    if (ua && typeof targetSession.setUserAgent === 'function') targetSession.setUserAgent(ua, langs || undefined);
    if (this.headerGuardedSessions.has(targetSession)) return;
    this.headerGuardedSessions.add(targetSession);

    if (typeof targetSession.webRequest?.onBeforeRequest === 'function') {
      targetSession.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] }, (details, callback) => {
        if (details?.resourceType !== 'mainFrame' && this.ublockEnabledProvider?.()) {
          try {
            const host = new URL(details.url).hostname;
            if (AD_TRACKER_HOSTS.test(host)) {
              this.onBlockedRequest?.(details.webContentsId, host);
              return callback({ cancel: true });
            }
          } catch {}
        }
        callback({});
      });
    }

    if (typeof targetSession.webRequest?.onBeforeSendHeaders === 'function') {
      const hintEntries = Object.entries(clientHintHeaders(ua));
      const hintNames = new Set(hintEntries.map(([n]) => n.toLowerCase()));
      const authUa = googleAuthUserAgent();
      targetSession.webRequest.onBeforeSendHeaders(
        { urls: ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*', 'http://[::1]/*'] },
        (details, callback) => {
          const headers = details?.requestHeaders ? { ...details.requestHeaders } : {};
          const directAuth = isGoogleAuthUrl(details?.url);
          if (directAuth && details?.resourceType === 'mainFrame' && Number.isInteger(details?.webContentsId)) {
            this.googleAuthWebContentsIds.add(details.webContentsId);
          }
          const inAuth = directAuth || (Number.isInteger(details?.webContentsId) && this.googleAuthWebContentsIds.has(details.webContentsId));
          if (inAuth) {
            let hasUa = false;
            for (const key in headers) {
              const lower = key.toLowerCase();
              if (lower.startsWith('sec-ch-ua')) delete headers[key];
              else if (lower === 'user-agent') { headers[key] = authUa; hasUa = true; }
            }
            if (!hasUa) headers['User-Agent'] = authUa;
            return callback({ requestHeaders: headers });
          }
          for (const key in headers) if (hintNames.has(key.toLowerCase())) delete headers[key];
          for (let i = 0; i < hintEntries.length; i++) headers[hintEntries[i][0]] = hintEntries[i][1];
          const priv = this.privacySettingsProvider?.() || {};
          if (priv.gpc) headers['Sec-GPC'] = '1';
          if (priv.doNotTrack) headers['DNT'] = '1';
          callback({ requestHeaders: headers });
        },
      );
    }
  }

  createSession(partition, privateMode) {
    const targetSession = this.sessionModule.fromPartition(partition, { cache: !privateMode });
    this.configureSessionHeaders(targetSession);
    installLocalFiles(targetSession);
    const permissionManager = this.createPermissionManager({ session: targetSession, privateMode });
    const downloadManager = this.createDownloadManager({ session: targetSession, privateMode });
    permissionManager?.install?.(targetSession);
    downloadManager?.install?.(targetSession, { privateMode });
    // Skip blocking setProxy on startup when system proxy (Chromium's native default) is active
    const cfg = this.proxyConfig();
    const proxyPromise = cfg.mode === 'system' ? Promise.resolve(true) : this.applyProxyTo(targetSession).catch(() => false);
    if (privateMode) this.privateProxyReady = proxyPromise;
    else this.normalProxyReady = proxyPromise;
    return { session: targetSession, permissionManager, downloadManager };
  }

  whenNormalProxyReady(timeoutMs = 1500) {
    this.getNormalSession();
    return Promise.race([
      this.normalProxyReady || Promise.resolve(true),
      new Promise((resolve) => { const t = setTimeout(() => resolve(false), Math.max(50, Number(timeoutMs) || 1500)); t.unref?.(); }),
    ]);
  }

  proxyConfig() {
    let p = {};
    try { p = this.proxySettingsProvider?.() || {}; } catch {}
    if (p.proxyMode === 'direct') return { mode: 'direct' };
    if (p.proxyMode === 'dove') return { proxyRules: 'http=127.0.0.1:17897;https=127.0.0.1:17897;socks5=127.0.0.1:17897', proxyBypassRules: p.proxyBypass || 'localhost;127.0.0.1;<local>' };
    if (p.proxyMode === 'lisahost') return { proxyRules: 'http=127.0.0.1:28443;https=127.0.0.1:28443;socks5=127.0.0.1:28443', proxyBypassRules: p.proxyBypass || 'localhost;127.0.0.1;<local>' };
    if ((p.proxyMode === 'manual' || p.proxyMode === 'custom') && typeof p.proxyRules === 'string' && p.proxyRules.trim()) {
      const cfg = { proxyRules: p.proxyRules.trim() };
      if (typeof p.proxyBypass === 'string' && p.proxyBypass.trim()) cfg.proxyBypassRules = p.proxyBypass.trim();
      return cfg;
    }
    return { mode: 'system' };
  }

  applyProxyTo(targetSession) {
    if (!targetSession || typeof targetSession.setProxy !== 'function') return Promise.resolve(false);
    try { return Promise.resolve(targetSession.setProxy(this.proxyConfig())).then(() => true).catch(() => false); } catch { return Promise.resolve(false); }
  }

  applyProxy() {
    return Promise.all([
      this.applyProxyTo(this.sessionModule.defaultSession),
      this.applyProxyTo(this.normalSession),
      this.applyProxyTo(this.privateSession),
    ]).then((r) => r.some(Boolean));
  }

  getNormalSession() {
    if (!this.normalSession) {
      const c = this.createSession(this.normalPartition, false);
      this.normalSession = c.session;
      this.normalPermissionManager = c.permissionManager;
      this.normalDownloadManager = c.downloadManager;
    }
    return this.normalSession;
  }

  acquirePrivateSession() {
    if (!this.privateSession) {
      const c = this.createSession(this.privatePartition, true);
      this.privateSession = c.session;
      this.privatePermissionManager = c.permissionManager;
      this.privateDownloadManager = c.downloadManager;
    }
    this.privateReferenceCount += 1;
    return this.privateSession;
  }

  async releasePrivateSession() {
    if (this.privateReferenceCount === 0) return false;
    this.privateReferenceCount -= 1;
    if (this.privateReferenceCount > 0 || !this.privateSession) return true;
    const { privateSession: s, privatePermissionManager: pm, privateDownloadManager: dm } = this;
    this.privateSession = this.privatePermissionManager = this.privateDownloadManager = null;
    let firstErr = null;
    for (const fn of [() => s.clearStorageData?.(), () => s.clearCache?.(), () => s.clearAuthCache?.(), () => s.clearHostResolverCache?.(), () => s.clearCodeCaches?.(), () => pm?.clearSession?.(), () => dm?.clearPrivate?.()]) {
      try { await fn(); } catch (err) { firstErr ||= err; }
    }
    if (firstErr) throw firstErr;
    return true;
  }

  async clearPrivateNow() {
    while (this.privateReferenceCount > 0) await this.releasePrivateSession();
    return true;
  }
}

module.exports = { SessionManager, browserAcceptLanguages, browserUserAgent, clientHintHeaders, isGoogleAuthUrl, googleAuthUserAgent };
