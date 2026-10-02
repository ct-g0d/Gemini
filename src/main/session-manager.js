const { installLocalFiles } = require('./local-files.js');

class SessionManager {
  constructor({
    sessionModule,
    permissionManagerFactory,
    createPermissionManager,
    downloadManagerFactory,
    createDownloadManager,
    proxySettingsProvider = () => ({}),
    normalPartition = 'persist:gemini',
    privatePartition = 'gemini-private',
  } = {}) {
    if (!sessionModule || typeof sessionModule.fromPartition !== 'function') throw new Error('SessionManager requires Electron session.fromPartition');
    this.sessionModule = sessionModule;
    this.createPermissionManager = createPermissionManager || permissionManagerFactory || (() => ({ install: () => {} }));
    this.createDownloadManager = createDownloadManager || downloadManagerFactory || (() => ({ install: () => {} }));
    this.proxySettingsProvider = proxySettingsProvider;
    this.normalPartition = normalPartition;
    this.privatePartition = privatePartition.startsWith('persist:') ? `private-${privatePartition.slice(7)}` : privatePartition;
    this.normalSession = null;
    this.privateSession = null;
    this.privateReferenceCount = 0;
    this.privatePermissionManager = null;
    this.privateDownloadManager = null;
    this.normalPermissionManager = null;
    this.normalDownloadManager = null;
  }

  createSession(partition, privateMode) {
    const targetSession = this.sessionModule.fromPartition(partition, { cache: !privateMode });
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
    return Promise.all([this.applyProxyTo(this.normalSession), this.applyProxyTo(this.privateSession)]).then((results) => results.some(Boolean));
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

module.exports = { SessionManager };
