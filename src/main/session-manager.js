const { installLocalFiles } = require('./local-files.js');

function browserUserAgent(fallback = '', chromeVersion = process.versions.chrome) {
  const cleaned = String(fallback || '')
    .replace(/\s+(?:ChatGPT|Surfex|Geminii|Electron)\/[^\s]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (/Chrome\/\d+/i.test(cleaned)) return cleaned;
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion || '152.0.7977.130'} Safari/537.36`;
}

function browserAcceptLanguages(preferred = []) {
  const tags = [];
  const add = (tag) => {
    const clean = String(tag || '').split(';')[0].trim().replace(/_/g, '-');
    if (!clean) return;
    if (!tags.some((item) => item.toLowerCase() === clean.toLowerCase())) tags.push(clean);
  };
  for (const raw of Array.isArray(preferred) ? preferred : []) {
    const clean = String(raw || '').split(';')[0].trim().replace(/_/g, '-');
    if (!clean) continue;
    const parts = clean.split('-');
    if (parts.length === 3 && parts[1].length === 4) {
      add(`${parts[0]}-${parts[2]}`);
      add(parts[0]);
      continue;
    }
    add(clean);
    if (parts[0] && parts.length > 1) add(parts[0]);
  }
  add('en-US');
  add('en');
  return tags.slice(0, 6).join(',') || 'zh-CN,zh,en-US,en';
}

function clientHintHeaders(userAgent = '', platform = process.platform) {
  const chromeMatch = /Chrome\/(\d+(?:\.\d+){0,3})/i.exec(String(userAgent || ''));
  const full = chromeMatch ? chromeMatch[1] : String(process.versions?.chrome || '144.0.0.0');
  const major = full.split('.')[0];
  const platformName = platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : platform === 'linux' ? 'Linux' : 'Windows';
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

// Google's BotGuard rejects embedded Chromium when requests carry Chrome/Electron hints,
// and Electron/ triggers WebLiteSignIn / JS errors. Presenting a platform-matched Firefox UA
// natively on the WebContents and across all companion requests from that tab passes GlifWebSignIn.
const GOOGLE_AUTH_HOST = /(^|\.)(accounts\.google\.[a-z.]+|accounts\.youtube\.com|myaccount\.google\.[a-z.]+|gds\.google\.com)$/i;
const FIREFOX_AUTH_VERSION = '137.0';

function isGoogleAuthUrl(url = '') {
  if (typeof url !== 'string' || (!url.includes('google.') && !url.includes('accounts.youtube.com'))) return false;
  try {
    return GOOGLE_AUTH_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

function googleAuthUserAgent(platform = process.platform) {
  const osToken = platform === 'darwin'
    ? 'Macintosh; Intel Mac OS X 10.15'
    : platform === 'linux'
      ? 'X11; Linux x86_64'
      : 'Windows NT 10.0; Win64; x64';
  return `Mozilla/5.0 (${osToken}; rv:${FIREFOX_AUTH_VERSION}) Gecko/20100101 Firefox/${FIREFOX_AUTH_VERSION}`;
}

class SessionManager {
  constructor({
    sessionModule,
    permissionManagerFactory,
    createPermissionManager,
    downloadManagerFactory,
    createDownloadManager,
    proxySettingsProvider = () => ({}),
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
    this.applyProxyTo(this.sessionModule.defaultSession).catch(() => {});
  }

  syncWebContentsAuthMode(webContents, url = '') {
    if (!webContents || webContents.isDestroyed?.()) return false;
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
    const wcId = Number.isInteger(webContents.id) ? webContents.id : null;
    if (isGoogleAuthUrl(url)) {
      if (wcId !== null) this.googleAuthWebContentsIds.add(wcId);
      const authUa = googleAuthUserAgent();
      try {
        if (typeof webContents.getUserAgent !== 'function' || webContents.getUserAgent() !== authUa) {
          webContents.setUserAgent?.(authUa);
        }
      } catch {}
      return true;
    }
    if (wcId !== null && this.googleAuthWebContentsIds.has(wcId)) {
      this.googleAuthWebContentsIds.delete(wcId);
      const normalUa = this.userAgentProvider?.() || browserUserAgent();
      try { webContents.setUserAgent?.(normalUa); } catch {}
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
    webContents.once?.('destroyed', () => {
      if (wcId !== null) this.googleAuthWebContentsIds.delete(wcId);
    });
    return true;
  }

  configureSessionHeaders(targetSession) {
    if (!targetSession) return;
    const ua = this.userAgentProvider?.() || '';
    const acceptLanguages = this.acceptLanguagesProvider?.() || '';
    if (ua && typeof targetSession.setUserAgent === 'function') {
      targetSession.setUserAgent(ua, acceptLanguages || undefined);
    }
    if (typeof targetSession.webRequest?.onBeforeSendHeaders === 'function' && !this.headerGuardedSessions.has(targetSession)) {
      this.headerGuardedSessions.add(targetSession);
      const hints = clientHintHeaders(ua);
      const hintEntries = Object.entries(hints);
      const hintNames = new Set(hintEntries.map(([name]) => name.toLowerCase()));
      const authUserAgent = googleAuthUserAgent();
      targetSession.webRequest.onBeforeSendHeaders(
        { urls: ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*', 'http://[::1]/*'] },
        (details, callback) => {
          const requestHeaders = details?.requestHeaders ? { ...details.requestHeaders } : {};
          const directGoogleAuth = isGoogleAuthUrl(details?.url);
          if (directGoogleAuth && details?.resourceType === 'mainFrame' && Number.isInteger(details?.webContentsId)) {
            this.googleAuthWebContentsIds.add(details.webContentsId);
          }
          const inGoogleAuth = directGoogleAuth
            || (Number.isInteger(details?.webContentsId) && this.googleAuthWebContentsIds.has(details.webContentsId));
          if (inGoogleAuth) {
            let hasUserAgent = false;
            for (const key in requestHeaders) {
              const lower = key.toLowerCase();
              if (lower.startsWith('sec-ch-ua')) delete requestHeaders[key];
              else if (lower === 'user-agent') {
                requestHeaders[key] = authUserAgent;
                hasUserAgent = true;
              }
            }
            if (!hasUserAgent) {
              requestHeaders['User-Agent'] = authUserAgent;
            }
            return callback({ requestHeaders });
          }
          for (const existing in requestHeaders) {
            if (hintNames.has(existing.toLowerCase())) delete requestHeaders[existing];
          }
          for (let index = 0; index < hintEntries.length; index += 1) {
            const entry = hintEntries[index];
            requestHeaders[entry[0]] = entry[1];
          }
          callback({ requestHeaders });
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
    const proxyPromise = this.applyProxyTo(targetSession).catch(() => false);
    if (privateMode) this.privateProxyReady = proxyPromise;
    else this.normalProxyReady = proxyPromise;
    return { session: targetSession, permissionManager, downloadManager };
  }

  whenNormalProxyReady(timeoutMs = 1500) {
    this.getNormalSession();
    const pending = this.normalProxyReady || Promise.resolve(true);
    return Promise.race([
      pending,
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), Math.max(50, Number(timeoutMs) || 1500));
        timer.unref?.();
      }),
    ]);
  }

  proxyConfig() {
    let privacy = {};
    try {
      privacy = this.proxySettingsProvider?.() || {};
    } catch {
      privacy = {};
    }
    if (privacy.proxyMode === 'direct') return { mode: 'direct' };
    if (privacy.proxyMode === 'manual' && typeof privacy.proxyRules === 'string' && privacy.proxyRules.trim()) {
      const config = { proxyRules: privacy.proxyRules.trim() };
      if (typeof privacy.proxyBypass === 'string' && privacy.proxyBypass.trim()) config.proxyBypassRules = privacy.proxyBypass.trim();
      return config;
    }
    return { mode: 'system' };
  }

  applyProxyTo(targetSession) {
    if (!targetSession || typeof targetSession.setProxy !== 'function') return Promise.resolve(false);
    try {
      return Promise.resolve(targetSession.setProxy(this.proxyConfig())).then(() => true).catch(() => false);
    } catch {
      return Promise.resolve(false);
    }
  }

  applyProxy() {
    return Promise.all([
      this.applyProxyTo(this.sessionModule.defaultSession),
      this.applyProxyTo(this.normalSession),
      this.applyProxyTo(this.privateSession),
    ]).then((results) => results.some(Boolean));
  }

  getNormalSession() {
    if (!this.normalSession) {
      const created = this.createSession(this.normalPartition, false);
      this.normalSession = created.session;
      this.normalPermissionManager = created.permissionManager;
      this.normalDownloadManager = created.downloadManager;
    }
    return this.normalSession;
  }

  acquirePrivateSession() {
    if (!this.privateSession) {
      const created = this.createSession(this.privatePartition, true);
      this.privateSession = created.session;
      this.privatePermissionManager = created.permissionManager;
      this.privateDownloadManager = created.downloadManager;
    }
    this.privateReferenceCount += 1;
    return this.privateSession;
  }

  async releasePrivateSession() {
    if (this.privateReferenceCount === 0) return false;
    this.privateReferenceCount -= 1;
    if (this.privateReferenceCount > 0 || !this.privateSession) return true;
    const session = this.privateSession;
    const permissionManager = this.privatePermissionManager;
    const downloadManager = this.privateDownloadManager;
    this.privateSession = null;
    this.privatePermissionManager = null;
    this.privateDownloadManager = null;
    let firstError = null;
    for (const clear of [
      () => session.clearStorageData?.(),
      () => session.clearCache?.(),
      () => session.clearAuthCache?.(),
      () => session.clearHostResolverCache?.(),
      () => session.clearCodeCaches?.(),
    ]) {
      try {
        await clear();
      } catch (error) {
        firstError ||= error;
      }
    }
    try {
      permissionManager?.clearSession?.();
    } catch (error) {
      firstError ||= error;
    }
    try {
      downloadManager?.clearPrivate?.();
    } catch (error) {
      firstError ||= error;
    }
    if (firstError) throw firstError;
    return true;
  }

  async clearPrivateNow() {
    while (this.privateReferenceCount > 0) await this.releasePrivateSession();
    return true;
  }
}

module.exports = {
  SessionManager,
  browserAcceptLanguages,
  browserUserAgent,
  clientHintHeaders,
  isGoogleAuthUrl,
  googleAuthUserAgent,
};
