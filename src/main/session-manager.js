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
  const majorMatch = /Chrome\/(\d+)/i.exec(String(userAgent || ''));
  const major = majorMatch ? majorMatch[1] : String(process.versions?.chrome || '152').split('.')[0];
  const platformName = platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : platform === 'linux' ? 'Linux' : 'Windows';
  return {
    'Sec-CH-UA': `"Not?A_Brand";v="24", "Chromium";v="${major}"`,
    'Sec-CH-UA-Mobile': '?0',
    'Sec-CH-UA-Platform': `"${platformName}"`,
  };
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
    this.headerGuardedSessions = new WeakSet();
    this.configureSessionHeaders(this.sessionModule.defaultSession);
    this.applyProxyTo(this.sessionModule.defaultSession).catch(() => {});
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
      targetSession.webRequest.onBeforeSendHeaders(
        { urls: ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*', 'http://[::1]/*'] },
        (details, callback) => {
          const requestHeaders = details?.requestHeaders ? { ...details.requestHeaders } : {};
          const existingKeys = new Set(Object.keys(requestHeaders).map((k) => k.toLowerCase()));
          let changed = false;
          for (const [name, value] of Object.entries(hints)) {
            if (!existingKeys.has(name.toLowerCase())) {
              requestHeaders[name] = value;
              changed = true;
            }
          }
          callback(changed ? { requestHeaders } : { cancel: false });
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
    this.applyProxyTo(targetSession).catch(() => {});
    return { session: targetSession, permissionManager, downloadManager };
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

module.exports = { SessionManager, browserAcceptLanguages, browserUserAgent, clientHintHeaders };
