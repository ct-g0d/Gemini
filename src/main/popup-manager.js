const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { isFileUrl, isHttpUrl } = require('./navigation.js');
const { ZOOM_FACTORS, primaryModifierPressed, zoomActionForInput } = require('./tab-controller.js');

const DEFAULT_POPUP_WIDTH = 800;
const DEFAULT_POPUP_HEIGHT = 600;
const [MIN_POPUP_WIDTH, MIN_POPUP_HEIGHT, MAX_POPUP_WIDTH, MAX_POPUP_HEIGHT] = [240, 160, 1600, 1200];

const safe = (fn) => { try { return fn(); } catch { return undefined; } };
const clampInt = (v, fb, min, max) => (Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Math.round(Number(v)))) : fb);
const hasScheme = (v, prefix) => typeof v === 'string' && v.trim().toLowerCase().startsWith(prefix);
const wantsPopupWindow = (f = {}) => ['width', 'height', 'x', 'y'].some((k) => Number.isFinite(f[k]) && f[k] > 0);
const STANDARD_FRAME_TARGETS = new Set(['', '_blank', '_self', '_top', '_parent', '_new']);
const OAUTH_POPUP_HOST = /(^|\.)(accounts\.google\.(?:com|[a-z]{2,3}(?:\.[a-z]{2})?)|login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com|id\.apple\.com|auth0\.com)$/i;
const OAUTH_POPUP_PATH = /\/(?:o\/oauth2|oauth2?\/authorize|login\/oauth\/authorize)(?:\/|$)/i;
function isOAuthOrNamedPopup(details = {}) {
  const frameName = typeof details.frameName === 'string' ? details.frameName.trim().toLowerCase() : '';
  if (frameName && !STANDARD_FRAME_TARGETS.has(frameName)) return true;
  if (typeof details.url !== 'string' || !details.url) return false;
  try {
    const u = new URL(details.url);
    return OAUTH_POPUP_HOST.test(u.hostname) || OAUTH_POPUP_PATH.test(u.pathname);
  } catch { return false; }
}
const hasPostBody = (d = {}) => Boolean(d?.postBody && typeof d.postBody === 'object' && ((Array.isArray(d.postBody.data) && d.postBody.data.length > 0) || (typeof d.postBody.contentType === 'string' && d.postBody.contentType.trim())));
const defaultCreateWindow = (options) => new (require('electron').BrowserWindow)(options);
const addOwned = (map, k, v) => { let s = map.get(k); if (!s) map.set(k, (s = new Set())); s.add(v); };

function parseWindowFeatures(raw) {
  const parsed = { width: null, height: null, x: null, y: null };
  if (typeof raw !== 'string' || !raw) return parsed;
  const keyMap = { __proto__: null, width: 'width', height: 'height', left: 'x', screenx: 'x', top: 'y', screeny: 'y' };
  for (const part of raw.split(',')) {
    const sep = part.indexOf('=');
    const field = sep < 0 ? null : keyMap[part.slice(0, sep).trim().toLowerCase()];
    const numeric = sep < 0 ? NaN : Number(part.slice(sep + 1).trim());
    if (field && Number.isFinite(numeric)) parsed[field] = Math.round(numeric);
  }
  return parsed;
}

function formatPopupTitle(rawTitle, rawUrl) {
  let host = '';
  let secure = false;
  if (typeof rawUrl === 'string' && rawUrl) safe(() => { const u = new URL(rawUrl); host = u.hostname; secure = u.protocol === 'https:'; });
  const lock = secure ? '🔒 ' : '';
  const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
  if (title && host && !title.toLowerCase().includes(host.toLowerCase())) return `${lock}${title} — ${host}`;
  return title ? `${lock}${title}` : (host ? `${lock}${host}` : 'ChatGPT');
}

function buildPopupOptions(features = {}, { iconPath = null, title = 'ChatGPT', backgroundColor = '#ffffff' } = {}) {
  const options = {
    width: clampInt(features.width, DEFAULT_POPUP_WIDTH, MIN_POPUP_WIDTH, MAX_POPUP_WIDTH),
    height: clampInt(features.height, DEFAULT_POPUP_HEIGHT, MIN_POPUP_HEIGHT, MAX_POPUP_HEIGHT),
    minWidth: MIN_POPUP_WIDTH, minHeight: MIN_POPUP_HEIGHT, show: false, frame: true, autoHideMenuBar: true, backgroundColor, title,
  };
  if (Number.isFinite(features.x) && Number.isFinite(features.y)) { options.x = Math.round(features.x); options.y = Math.round(features.y); }
  if (typeof iconPath === 'string' && iconPath) options.icon = iconPath;
  return options;
}

class PopupManager {
  constructor({ createWindow = null, iconPath = null, tempDir = null, remotePreloadPath = null, onPopupCreated = null, isDarkTheme = null } = {}) {
    Object.assign(this, {
      createWindow: typeof createWindow === 'function' ? createWindow : defaultCreateWindow,
      iconPath, tempDirOverride: tempDir,
      remotePreloadPath: typeof remotePreloadPath === 'string' && remotePreloadPath ? remotePreloadPath : null,
      onPopupCreated: typeof onPopupCreated === 'function' ? onPopupCreated : null,
      isDarkTheme: typeof isDarkTheme === 'function' ? isDarkTheme : () => false,
      popups: new Map(), byOpener: new Map(), trackedOpeners: new WeakSet(),
    });
  }

  count() { return this.popups.size; }

  handleWindowOpen({ owner = null, webContents = null, details = {}, openTab = null } = {}) {
    const url = typeof details.url === 'string' ? details.url : '';
    const disposition = details.disposition || 'default';
    const currentUrl = safe(() => webContents?.getURL?.()) || '';
    if (url && isFileUrl(url) && !isFileUrl(currentUrl)) return { action: 'deny' };
    // Blank/blob popups need a live opener; data URLs trigger direct download.
    if (hasScheme(url, 'about:') || hasScheme(url, 'blob:')) return this.allowPopup({ owner, webContents, details, openTab });
    if (hasScheme(url, 'data:')) { safe(() => webContents?.downloadURL?.(url)); return { action: 'deny' }; }
    if (!isHttpUrl(url)) return { action: 'deny' };
    if (hasPostBody(details)) return this.allowPopup({ owner, webContents, details, openTab });
    const openInTab = (activate) => {
      if (typeof openTab !== 'function') return;
      const ref = typeof details?.referrer?.url === 'string' && details.referrer.url ? details.referrer.url : '';
      safe(() => (ref ? openTab(url, activate, { httpReferrer: ref }) : openTab(url, activate)));
    };
    if (disposition === 'background-tab') { openInTab(false); return { action: 'deny' }; }
    if (disposition === 'new-window' || wantsPopupWindow(parseWindowFeatures(details.features)) || isOAuthOrNamedPopup(details)) return this.allowPopup({ owner, webContents, details, openTab });
    openInTab(true);
    return { action: 'deny' };
  }

  allowPopup({ owner = null, webContents = null, details = {}, openTab = null } = {}) {
    owner?.noteOwnedFocusHandoff?.(350);
    const backgroundColor = this.isDarkTheme() ? '#111316' : '#ffffff';
    const chrome = buildPopupOptions(parseWindowFeatures(details.features), { iconPath: this.iconPath, backgroundColor });
    const openerWcId = Number.isInteger(webContents?.id) ? webContents.id : null;
    return {
      action: 'allow',
      createWindow: (electronOptions = {}) => {
        owner?.noteOwnedFocusHandoff?.(350);
        return this.spawnPopup(electronOptions, chrome, { webContents, openerWcId, initialUrl: details?.url || '', owner, openTab }).webContents;
      },
    };
  }

  spawnPopup(electronOptions = {}, chrome = {}, { webContents = null, openerWcId = null, initialUrl = '', owner = null, openTab = null } = {}) {
    const webPreferences = { ...(electronOptions?.webPreferences || {}), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true };
    // Popups never host shell bridges; attach only the remote page preload when configured.
    delete webPreferences.preload;
    if (this.remotePreloadPath) webPreferences.preload = this.remotePreloadPath;
    const window = this.createWindow({ ...electronOptions, ...chrome, webPreferences });
    const popupWc = window?.webContents || null;
    if (popupWc) safe(() => this.onPopupCreated?.(popupWc, { url: initialUrl, opener: webContents }));
    const popupWcId = Number.isInteger(popupWc?.id) ? popupWc.id : null;
    if (popupWcId !== null) {
      this.popups.set(popupWcId, { window, openerWcId });
      if (Number.isInteger(openerWcId)) addOwned(this.byOpener, openerWcId, popupWcId);
    }
    let hasCommittedDocument = false, downloadTriggered = false, downloadCloseTimer = null;
    const popupSession = popupWc?.session || null;
    const onPopupDownload = (_e, _item, dlWc) => {
      if (dlWc !== popupWc || hasCommittedDocument) return;
      downloadTriggered = true;
      if (downloadCloseTimer) clearTimeout(downloadCloseTimer);
      downloadCloseTimer = setTimeout(() => {
        downloadCloseTimer = null;
        safe(() => { if (!hasCommittedDocument && window && !window.isDestroyed?.()) window.close?.(); });
      }, 250);
      downloadCloseTimer.unref?.();
    };
    const updateTitle = (explicitTitle, markCommitted) => safe(() => {
      if (!window || window.isDestroyed()) return;
      const pageUrl = popupWc?.getURL?.() || '';
      if (markCommitted && pageUrl && !hasScheme(pageUrl, 'about:')) hasCommittedDocument = true;
      window.setTitle(formatPopupTitle(explicitTitle ?? (popupWc?.getTitle?.() || ''), pageUrl));
    });
    safe(() => popupSession?.on?.('will-download', onPopupDownload));
    safe(() => {
      popupWc?.on?.('page-title-updated', (_e, title) => updateTitle(title, false));
      popupWc?.on?.('did-navigate', () => updateTitle(undefined, true));
      popupWc?.on?.('did-navigate-in-page', () => updateTitle(undefined, true));
      popupWc?.on?.('before-input-event', (e, input = {}) => {
        if (!input || input.type !== 'keyDown') return;
        const mod = primaryModifierPressed(input), shift = Boolean(input.shift), alt = Boolean(input.alt);
        const k = String(input.key || '').toLowerCase();
        const zoom = zoomActionForInput(input);
        if (zoom) {
          e.preventDefault?.();
          const cur = Number(safe(() => popupWc.getZoomFactor?.())) || 1;
          const next = zoom === 'in'
            ? (ZOOM_FACTORS.find((f) => f > cur + 0.001) || ZOOM_FACTORS.at(-1))
            : zoom === 'out'
              ? ([...ZOOM_FACTORS].reverse().find((f) => f < cur - 0.001) || ZOOM_FACTORS[0])
              : 1;
          safe(() => popupWc.setZoomFactor?.(next));
          return;
        }
        if (mod && !alt && !shift && k === 'w') { e.preventDefault?.(); safe(() => window?.close?.()); return; }
        if ((k === 'f5' && !mod && !alt) || (mod && !alt && k === 'r')) {
          e.preventDefault?.();
          safe(() => (shift ? popupWc.reloadIgnoringCache?.() : popupWc.reload?.()));
          return;
        }
        if (!input.isAutoRepeat && (k === 'f12' || (mod && !alt && shift && (k === 'i' || k === 'j')))) {
          e.preventDefault?.();
          safe(() => (popupWc.isDevToolsOpened?.() ? popupWc.closeDevTools?.() : popupWc.openDevTools?.({ mode: 'detach' })));
        }
      });
      popupWc?.on?.('context-menu', (_e, params = {}) => safe(() => {
        const { Menu, clipboard } = require('electron');
        if (!Menu?.buildFromTemplate) return;
        const items = [];
        if (params.linkURL && isHttpUrl(params.linkURL)) {
          if (typeof openTab === 'function') items.push({ label: 'Open link in new tab', click: () => safe(() => openTab(params.linkURL, true)) });
          items.push({ label: 'Copy link address', click: () => safe(() => clipboard?.writeText?.(params.linkURL)) }, { type: 'separator' });
        }
        if (params.mediaType === 'image' && params.srcURL && isHttpUrl(params.srcURL)) {
          items.push(
            { label: 'Copy image', click: () => safe(() => popupWc.copyImageAt?.(Math.round(params.x || 0), Math.round(params.y || 0))) },
            { label: 'Copy image address', click: () => safe(() => clipboard?.writeText?.(params.srcURL)) },
            { type: 'separator' },
          );
        }
        if (params.isEditable) {
          items.push(
            { label: 'Cut', enabled: Boolean(params.editFlags?.canCut), click: () => safe(() => popupWc.cut?.()) },
            { label: 'Copy', enabled: Boolean(params.editFlags?.canCopy), click: () => safe(() => popupWc.copy?.()) },
            { label: 'Paste', enabled: Boolean(params.editFlags?.canPaste), click: () => safe(() => popupWc.paste?.()) },
            { label: 'Select All', enabled: Boolean(params.editFlags?.canSelectAll), click: () => safe(() => popupWc.selectAll?.()) },
            { type: 'separator' },
          );
        } else if (params.selectionText) {
          items.push({ label: 'Copy', click: () => safe(() => clipboard?.writeText?.(params.selectionText)) }, { type: 'separator' });
        }
        items.push(
          { label: 'Back', enabled: Boolean(safe(() => popupWc.navigationHistory?.canGoBack?.() ?? popupWc.canGoBack?.())), click: () => safe(() => (popupWc.navigationHistory?.goBack || popupWc.goBack)?.call(popupWc.navigationHistory?.goBack ? popupWc.navigationHistory : popupWc)) },
          { label: 'Forward', enabled: Boolean(safe(() => popupWc.navigationHistory?.canGoForward?.() ?? popupWc.canGoForward?.())), click: () => safe(() => (popupWc.navigationHistory?.goForward || popupWc.goForward)?.call(popupWc.navigationHistory?.goForward ? popupWc.navigationHistory : popupWc)) },
          { label: 'Reload', click: () => safe(() => popupWc.reload?.()) },
          { type: 'separator' },
          { label: 'Inspect', click: () => safe(() => popupWc.openDevTools?.({ mode: 'detach' })) },
        );
        Menu.buildFromTemplate(items).popup({ window });
      }));
    });
    safe(() => popupWc?.setWindowOpenHandler?.((nested) => {
      const res = safe(() => this.handleWindowOpen({ owner, webContents: popupWc, details: nested || {}, openTab }));
      return res?.action === 'allow' || res?.action === 'deny' ? res : { action: 'deny' };
    }));
    safe(() => window?.once?.('ready-to-show', () => safe(() => { if (!downloadTriggered || hasCommittedDocument) window?.show?.(); })));
    const cleanup = () => {
      if (downloadCloseTimer) { clearTimeout(downloadCloseTimer); downloadCloseTimer = null; }
      safe(() => popupSession?.removeListener?.('will-download', onPopupDownload));
      this.untrack(popupWcId);
    };
    try { window?.once?.('closed', cleanup); } catch { cleanup(); }
    this.trackOpener(webContents, openerWcId);
    return window;
  }

  openUtilityPopup(target, { title = 'ChatGPT', width = DEFAULT_POPUP_WIDTH, height = DEFAULT_POPUP_HEIGHT, session = null, toUrl = (v) => v, onClosed = null } = {}) {
    if (typeof target !== 'string' || !target) return null;
    const backgroundColor = this.isDarkTheme() ? '#111316' : '#ffffff';
    const window = safe(() => this.spawnPopup(
      session ? { webPreferences: { session } } : {},
      buildPopupOptions({ width, height }, { iconPath: this.iconPath, title, backgroundColor }),
      { webContents: null, openerWcId: null },
    ));
    if (!window) return null;
    safe(() => Promise.resolve(window.webContents?.loadURL?.(toUrl(target))).catch(() => {}));
    if (onClosed) safe(() => window.once('closed', onClosed));
    return window;
  }

  openUrlPopup(url, opts = {}) { return this.openUtilityPopup(url, opts); }
  previewDir() { return path.join(this.tempDirOverride || require('electron').app.getPath('temp'), 'chatgpt-preview'); }

  previewPath(filename) {
    const safeName = String(filename || 'preview').replace(/[^a-zA-Z0-9_.-]+/g, '_').slice(0, 64) || 'preview';
    const dir = this.previewDir();
    return { dir, file: path.join(dir, `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safeName}`) };
  }

  openFilePopup(filePath, { title = 'ChatGPT' } = {}) {
    return this.openUtilityPopup(filePath, {
      title, width: 960, height: 680, toUrl: (p) => pathToFileURL(p).href,
      onClosed: () => safe(() => { const r = path.resolve(filePath); if (r.startsWith(path.resolve(this.previewDir()) + path.sep)) fs.unlinkSync(r); }),
    });
  }

  trackOpener(webContents, openerWcId) {
    if (!Number.isInteger(openerWcId) || typeof webContents?.once !== 'function' || this.trackedOpeners.has(webContents)) return;
    this.trackedOpeners.add(webContents);
    safe(() => webContents.once('destroyed', () => this.closePopupsOf(openerWcId)));
  }

  untrack(popupWcId) {
    if (popupWcId === null || popupWcId === undefined) return false;
    const record = this.popups.get(popupWcId);
    if (!record) return false;
    this.popups.delete(popupWcId);
    const owned = this.byOpener.get(record.openerWcId);
    if (owned && (owned.delete(popupWcId), !owned.size)) this.byOpener.delete(record.openerWcId);
    return true;
  }

  closePopupsOf(openerWcId) {
    const owned = this.byOpener.get(openerWcId);
    if (!owned?.size) return 0;
    this.byOpener.delete(openerWcId);
    let closed = 0;
    for (const popupWcId of [...owned]) {
      const record = this.popups.get(popupWcId);
      if (!record) continue;
      try { record.window?.close?.(); closed += 1; } catch { addOwned(this.byOpener, openerWcId, popupWcId); }
    }
    return closed;
  }

  hasFocusedPopupOwnedBy(owner) {
    if (!owner || !this.popups.size) return false;
    const ownerWcIds = new Set();
    if (Number.isInteger(owner.stealthCoverView?.webContents?.id)) ownerWcIds.add(owner.stealthCoverView.webContents.id);
    for (const tab of owner.tabs?.tabs?.values?.() || []) {
      if (Number.isInteger(tab.view?.webContents?.id)) ownerWcIds.add(tab.view.webContents.id);
    }
    for (const record of this.popups.values()) {
      const win = record?.window;
      if (!win || win.isDestroyed?.() || !win.isFocused?.()) continue;
      if (record.openerWcId === null || record.openerWcId === undefined) return true;
      let curId = record.openerWcId;
      const seen = new Set();
      while (curId !== null && curId !== undefined && !seen.has(curId)) {
        if (ownerWcIds.has(curId)) return true;
        seen.add(curId);
        curId = this.popups.get(curId)?.openerWcId ?? null;
      }
    }
    return false;
  }

  closeAll() {
    let closed = 0;
    for (const [, record] of [...this.popups]) safe(() => { record.window?.close?.(); closed += 1; });
    return closed;
  }
}

module.exports = { DEFAULT_POPUP_WIDTH, DEFAULT_POPUP_HEIGHT, PopupManager, buildPopupOptions, parseWindowFeatures, wantsPopupWindow };
