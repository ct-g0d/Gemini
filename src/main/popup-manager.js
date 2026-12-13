const { isFileUrl, isHttpUrl } = require('./navigation.js');

const DEFAULT_POPUP_WIDTH = 800;
const DEFAULT_POPUP_HEIGHT = 600;
const MIN_POPUP_WIDTH = 240;
const MIN_POPUP_HEIGHT = 160;
const MAX_POPUP_WIDTH = 1600;
const MAX_POPUP_HEIGHT = 1200;

function clampInt(value, fallback, min, max) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, Math.round(numeric)));
}

function parseWindowFeatures(raw) {
  const parsed = { width: null, height: null, x: null, y: null };
  if (typeof raw !== 'string' || !raw) return parsed;
  for (const part of raw.split(',')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const key = part.slice(0, separator).trim().toLowerCase();
    const numeric = Number(part.slice(separator + 1).trim());
    if (!Number.isFinite(numeric)) continue;
    if (key === 'width') parsed.width = Math.round(numeric);
    else if (key === 'height') parsed.height = Math.round(numeric);
    else if (key === 'left' || key === 'screenx') parsed.x = Math.round(numeric);
    else if (key === 'top' || key === 'screeny') parsed.y = Math.round(numeric);
  }
  return parsed;
}

function wantsPopupWindow(features = {}) {
  return ['width', 'height', 'x', 'y'].some((key) => Number.isFinite(features[key]) && features[key] > 0);
}

function isAboutBlank(value) {
  return typeof value === 'string' && value.trim().toLowerCase().startsWith('about:');
}

function isBlobUrl(value) {
  return typeof value === 'string' && value.trim().toLowerCase().startsWith('blob:');
}

function isDataUrl(value) {
  return typeof value === 'string' && value.trim().toLowerCase().startsWith('data:');
}

function hasPostBody(details = {}) {
  const postBody = details?.postBody;
  if (!postBody || typeof postBody !== 'object') return false;
  if (Array.isArray(postBody.data) && postBody.data.length > 0) return true;
  return typeof postBody.contentType === 'string' && postBody.contentType.trim().length > 0;
}

function formatPopupTitle(rawTitle, rawUrl) {
  let host = '';
  let secure = false;
  if (typeof rawUrl === 'string' && rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      host = parsed.hostname;
      secure = parsed.protocol === 'https:';
    } catch {}
  }
  const lock = secure ? '🔒 ' : '';
  const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
  if (title && host && !title.toLowerCase().includes(host.toLowerCase())) {
    return `${lock}${title} — ${host}`;
  }
  if (title) return `${lock}${title}`;
  if (host) return `${lock}${host}`;
  return 'ChatGPT';
}

function buildPopupOptions(features = {}, { iconPath = null, title = 'ChatGPT' } = {}) {
  const options = {
    width: clampInt(features.width, DEFAULT_POPUP_WIDTH, MIN_POPUP_WIDTH, MAX_POPUP_WIDTH),
    height: clampInt(features.height, DEFAULT_POPUP_HEIGHT, MIN_POPUP_HEIGHT, MAX_POPUP_HEIGHT),
    minWidth: MIN_POPUP_WIDTH,
    minHeight: MIN_POPUP_HEIGHT,
    show: false,
    frame: true,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    title,
  };
  if (Number.isFinite(features.x) && Number.isFinite(features.y)) {
    options.x = Math.round(features.x);
    options.y = Math.round(features.y);
  }
  if (typeof iconPath === 'string' && iconPath) options.icon = iconPath;
  return options;
}

function defaultCreateWindow(options) {
  return new (require('electron').BrowserWindow)(options);
}

class PopupManager {
  constructor({ createWindow = null, iconPath = null, tempDir = null, remotePreloadPath = null, onPopupCreated = null } = {}) {
    this.createWindow = typeof createWindow === 'function' ? createWindow : defaultCreateWindow;
    this.iconPath = iconPath;
    this.tempDirOverride = tempDir;
    this.remotePreloadPath = typeof remotePreloadPath === 'string' && remotePreloadPath ? remotePreloadPath : null;
    this.onPopupCreated = typeof onPopupCreated === 'function' ? onPopupCreated : null;
    this.popups = new Map();
    this.byOpener = new Map();
    this.trackedOpeners = new WeakSet();
  }

  count() {
    return this.popups.size;
  }

  handleWindowOpen({ owner = null, tab = null, webContents = null, details = {}, openTab = null } = {}) {
    const url = typeof details.url === 'string' ? details.url : '';
    const disposition = details.disposition || 'default';
    let currentUrl = '';
    try {
      currentUrl = webContents?.getURL?.() || '';
    } catch {
      currentUrl = '';
    }
    if (url && isFileUrl(url) && !isFileUrl(currentUrl)) return { action: 'deny' };
    const openInTab = (target, activate) => {
      if (typeof openTab !== 'function') return false;
      try {
        const referrer = typeof details?.referrer?.url === 'string' && details.referrer.url ? details.referrer.url : '';
        return (referrer ? openTab(target, activate, { httpReferrer: referrer }) : openTab(target, activate)) || false;
      } catch {
        return false;
      }
    };
    // Script-driven blank popups (OAuth, print previews, document.write flows)
    // require a live opener, so they always become popup windows.
    if (isAboutBlank(url)) return this.allowPopup({ webContents, details });
    // Data URLs opened via target=_blank or window.open (e.g. 2FA backup codes,
    // exported files) are blocked from top-frame navigation by Chromium, so
    // hand them directly to the opener's download pipeline instead of denying.
    if (isDataUrl(url)) {
      if (typeof webContents?.downloadURL === 'function') {
        try { webContents.downloadURL(url); } catch {}
      }
      return { action: 'deny' };
    }
    // Blob URLs need the opener's session and blob store; let Chromium open
    // them in a popup window (which auto-closes if it immediately triggers a
    // download without rendering a page).
    if (isBlobUrl(url)) return this.allowPopup({ webContents, details });
    if (!isHttpUrl(url)) return { action: 'deny' };
    // POST form submissions targeting _blank (e.g. CSRF-protected backup code
    // downloads) must stay on Chromium's native popup path so details.postBody
    // is preserved instead of downgraded to a GET tab.
    if (hasPostBody(details)) return this.allowPopup({ webContents, details });
    if (disposition === 'background-tab') {
      openInTab(url, false);
      return { action: 'deny' };
    }
    // Sites use NEW_WINDOW for links that must leave the custom tab shell,
    // even when they omit window dimensions (for example, Grok from X).
    if (disposition === 'new-window') return this.allowPopup({ webContents, details });
    if (!wantsPopupWindow(parseWindowFeatures(details.features))) {
      // Plain window.open() / target=_blank without dimensions behaves like a
      // new tab, matching Chrome.
      openInTab(url, true);
      return { action: 'deny' };
    }
    return this.allowPopup({ webContents, details });
  }

  allowPopup({ webContents = null, details = {} } = {}) {
    const chrome = buildPopupOptions(parseWindowFeatures(details.features), { iconPath: this.iconPath });
    const openerWcId = Number.isInteger(webContents?.id) ? webContents.id : null;
    return {
      action: 'allow',
      createWindow: (electronOptions = {}) => {
        const window = this.spawnPopup(electronOptions, chrome, { webContents, openerWcId, initialUrl: details?.url || '' });
        return window.webContents;
      },
    };
  }

  spawnPopup(electronOptions = {}, chrome = {}, { webContents = null, openerWcId = null, initialUrl = '' } = {}) {
    const mergedWebPreferences = {
      ...((electronOptions && electronOptions.webPreferences) || {}),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    };
    // Popups never host shell bridges; attach only the remote page preload when configured.
    delete mergedWebPreferences.preload;
    if (this.remotePreloadPath) mergedWebPreferences.preload = this.remotePreloadPath;
    const window = this.createWindow({ ...electronOptions, ...chrome, webPreferences: mergedWebPreferences });
    const popupWc = window?.webContents || null;
    if (popupWc) {
      try { this.onPopupCreated?.(popupWc, { url: initialUrl, opener: webContents }); } catch {}
    }
    const popupWcId = Number.isInteger(popupWc?.id) ? popupWc.id : null;
    if (popupWcId !== null) {
      this.popups.set(popupWcId, { window, openerWcId });
      if (Number.isInteger(openerWcId)) {
        let owned = this.byOpener.get(openerWcId);
        if (!owned) {
          owned = new Set();
          this.byOpener.set(openerWcId, owned);
        }
        owned.add(popupWcId);
      }
    }
    let hasCommittedDocument = false;
    let downloadTriggered = false;
    let downloadCloseTimer = null;
    const popupSession = popupWc?.session || null;
    const onPopupDownload = (_event, _item, dlWebContents) => {
      if (dlWebContents !== popupWc || hasCommittedDocument) return;
      downloadTriggered = true;
      if (downloadCloseTimer) clearTimeout(downloadCloseTimer);
      downloadCloseTimer = setTimeout(() => {
        downloadCloseTimer = null;
        try {
          if (!hasCommittedDocument && window && !window.isDestroyed?.()) window.close?.();
        } catch {}
      }, 250);
      downloadCloseTimer.unref?.();
    };
    try { popupSession?.on?.('will-download', onPopupDownload); } catch {}
    const updateTitle = () => {
      try {
        if (!window || window.isDestroyed()) return;
        const pageTitle = popupWc?.getTitle?.() || '';
        const pageUrl = popupWc?.getURL?.() || '';
        if (pageUrl && !isAboutBlank(pageUrl)) hasCommittedDocument = true;
        window.setTitle(formatPopupTitle(pageTitle, pageUrl));
      } catch {}
    };
    try {
      popupWc?.on?.('page-title-updated', (_event, title) => {
        try {
          if (!window || window.isDestroyed()) return;
          window.setTitle(formatPopupTitle(title, popupWc?.getURL?.() || ''));
        } catch {}
      });
      popupWc?.on?.('did-navigate', updateTitle);
      popupWc?.on?.('did-navigate-in-page', updateTitle);
    } catch {}
    // Nested popups inherit the same policy, rooted at the latest opener.
    try {
      popupWc?.setWindowOpenHandler?.((nested) => {
        try {
          const response = this.handleWindowOpen({ webContents: popupWc, details: nested || {} });
          if (response && (response.action === 'allow' || response.action === 'deny')) return response;
        } catch {
          // A broken nested request must never break the hosting popup.
        }
        return { action: 'deny' };
      });
    } catch {
      // Older Electron builds may reject late handler registration.
    }
    try {
      window?.once?.('ready-to-show', () => {
        try {
          if (downloadTriggered && !hasCommittedDocument) return;
          window?.show?.();
        } catch {
          // Showing is best effort; the window remains usable when visible.
        }
      });
    } catch {
      // Showing is best effort.
    }
    const cleanupPopup = () => {
      if (downloadCloseTimer) {
        clearTimeout(downloadCloseTimer);
        downloadCloseTimer = null;
      }
      try { popupSession?.removeListener?.('will-download', onPopupDownload); } catch {}
      this.untrack(popupWcId);
    };
    try {
      window?.once?.('closed', cleanupPopup);
    } catch {
      cleanupPopup();
    }
    this.trackOpener(webContents, openerWcId);
    return window;
  }

  // Standalone utility windows (view source, …): tracked for shutdown, but
  // with no opener cascade since the user owns their lifetime.
  openUrlPopup(url, { title = 'ChatGPT', width = DEFAULT_POPUP_WIDTH, height = DEFAULT_POPUP_HEIGHT, session = null } = {}) {
    if (typeof url !== 'string' || !url) return null;
    let window = null;
    try {
      window = this.spawnPopup(
        session ? { webPreferences: { session } } : {},
        buildPopupOptions({ width, height }, { iconPath: this.iconPath, title }),
        { webContents: null, openerWcId: null },
      );
    } catch {
      return null;
    }
    if (!window) return null;
    try {
      Promise.resolve(window.webContents?.loadURL?.(url)).catch(() => {});
    } catch {
      // The window stays open on the default error page.
    }
    return window;
  }

  // File-backed utility windows (print preview, reader mode, …). The file is
  // removed when the window closes; only files under the preview directory
  // are ever deleted.
  previewDir() {
    const path = require('node:path');
    const base = this.tempDirOverride || require('electron').app.getPath('temp');
    return path.join(base, 'chatgpt-preview');
  }

  previewPath(filename) {
    const crypto = require('node:crypto');
    const path = require('node:path');
    const safe = String(filename || 'preview').replace(/[^a-zA-Z0-9_.-]+/g, '_').slice(0, 64) || 'preview';
    return { dir: this.previewDir(), file: path.join(this.previewDir(), `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safe}`) };
  }

  openFilePopup(filePath, { title = 'ChatGPT' } = {}) {
    if (typeof filePath !== 'string' || !filePath) return null;
    let window = null;
    try {
      window = this.spawnPopup(
        {},
        buildPopupOptions({ width: 960, height: 680 }, { iconPath: this.iconPath, title }),
        { webContents: null, openerWcId: null },
      );
    } catch {
      return null;
    }
    if (!window) return null;
    try {
      const { pathToFileURL } = require('node:url');
      Promise.resolve(window.webContents?.loadURL?.(pathToFileURL(filePath).href)).catch(() => {});
    } catch {
      // The window stays open on the default error page.
    }
    try {
      window.once('closed', () => {
        try {
          const path = require('node:path');
          const resolved = path.resolve(filePath);
          const dir = path.resolve(this.previewDir()) + path.sep;
          if (resolved.startsWith(dir)) require('node:fs').unlinkSync(resolved);
        } catch {
          // Preview cleanup is best effort.
        }
      });
    } catch {
      // Preview cleanup is best effort.
    }
    return window;
  }

  trackOpener(webContents, openerWcId) {
    if (!Number.isInteger(openerWcId)) return;
    if (!webContents || typeof webContents.once !== 'function' || this.trackedOpeners.has(webContents)) return;
    this.trackedOpeners.add(webContents);
    try {
      webContents.once('destroyed', () => this.closePopupsOf(openerWcId));
    } catch {
      // Opener teardown is best effort; orphaned popups stay user-closable.
    }
  }

  untrack(popupWcId) {
    if (popupWcId === null || popupWcId === undefined) return false;
    const record = this.popups.get(popupWcId);
    if (!record) return false;
    this.popups.delete(popupWcId);
    const owned = this.byOpener.get(record.openerWcId);
    if (owned) {
      owned.delete(popupWcId);
      if (!owned.size) this.byOpener.delete(record.openerWcId);
    }
    return true;
  }

  closePopupsOf(openerWcId) {
    const owned = this.byOpener.get(openerWcId);
    if (!owned || !owned.size) return 0;
    this.byOpener.delete(openerWcId);
    let closed = 0;
    for (const popupWcId of [...owned]) {
      const record = this.popups.get(popupWcId);
      if (!record) continue;
      try {
        record.window?.close?.();
        closed += 1;
      } catch {
        // A popup that refuses to close stays tracked until 'closed' fires.
        let retry = this.byOpener.get(openerWcId);
        if (!retry) {
          retry = new Set();
          this.byOpener.set(openerWcId, retry);
        }
        retry.add(popupWcId);
      }
    }
    return closed;
  }

  closeAll() {
    let closed = 0;
    for (const [, record] of [...this.popups]) {
      try {
        record.window?.close?.();
        closed += 1;
      } catch {
        // Shutdown continues through windows that refuse to close.
      }
    }
    return closed;
  }
}

module.exports = {
  DEFAULT_POPUP_WIDTH,
  DEFAULT_POPUP_HEIGHT,
  PopupManager,
  buildPopupOptions,
  parseWindowFeatures,
  wantsPopupWindow,
};
