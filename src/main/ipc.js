const { MAX_URL_LENGTH, isHttpUrl, isFileUrl } = require('./navigation.js');
const { MAX_BOOKMARK_IMPORT_BYTES } = require('./store.js');
const fs = require('node:fs');
const path = require('node:path');

const MAX_TITLE_LENGTH = 1024;
const MAX_ID_LENGTH = 128;
const MAX_CLIPBOARD_BYTES = 1024 * 1024;
const FROSTED_TIERS = new Set(['opaque', 'mist', 'low-power']);
const CONTEXT_MENU_KINDS = new Set(['editable', 'selection', 'link', 'image', 'media', 'page', 'tab', 'bookmark', 'history', 'download']);
const CONTEXT_MENU_ACTIONS = new Set([
  'activate-tab', 'pin-tab', 'mute-tab', 'close-tab',
  'context-undo', 'context-redo', 'context-cut', 'context-copy', 'context-paste', 'context-select-all',
  'context-copy-text', 'context-search-selected', 'context-open-selection',
  'context-open-url', 'context-open-link-new-tab', 'context-open-link-new-window', 'context-open-link-private', 'context-copy-url',
  'context-open-image-new-tab', 'context-save-image', 'context-copy-image-address',
  'context-play-media', 'context-pause-media', 'context-mute-media', 'context-unmute-media', 'context-open-media-new-tab', 'context-save-media',
  'context-toggle-favorite', 'context-print', 'context-view-source', 'context-back', 'context-forward', 'context-reload',
  'context-new-tab-right', 'context-reload-tab', 'context-duplicate-tab', 'context-toggle-pin', 'context-toggle-mute', 'context-sleep-tab',
  'context-group-tab', 'context-move-tab', 'context-close-tab', 'context-close-other-tabs', 'context-close-tabs-right',
  'context-remove-bookmark', 'context-edit-bookmark', 'context-move-bookmark',
  'context-remove-history', 'context-download-action', 'context-retry-download',
  'context-show-download', 'context-open-download', 'context-remove-download',
  'context-copy-image', 'context-copy-video-frame', 'context-inspect',
]);
const CONTEXT_MENU_ACTIONS_BY_KIND = Object.freeze({
  editable: new Set(['context-undo', 'context-redo', 'context-cut', 'context-copy', 'context-paste', 'context-select-all', 'context-inspect']),
  selection: new Set(['context-copy-text', 'context-search-selected', 'context-open-selection', 'context-inspect']),
  link: new Set(['context-open-link-new-tab', 'context-open-link-new-window', 'context-open-link-private', 'context-copy-url']),
  image: new Set(['context-open-image-new-tab', 'context-save-image', 'context-copy-image', 'context-copy-image-address', 'context-inspect']),
  media: new Set(['context-play-media', 'context-pause-media', 'context-mute-media', 'context-unmute-media', 'context-open-media-new-tab', 'context-save-media', 'context-copy-video-frame', 'context-inspect']),
  page: new Set(['context-copy-text', 'context-toggle-favorite', 'context-back', 'context-forward', 'context-reload', 'context-print', 'context-view-source', 'context-inspect']),
  tab: new Set(['activate-tab', 'pin-tab', 'mute-tab', 'close-tab', 'context-new-tab-right', 'context-reload-tab', 'context-duplicate-tab', 'context-toggle-pin', 'context-toggle-mute', 'context-sleep-tab', 'context-group-tab', 'context-move-tab', 'context-close-tab', 'context-close-other-tabs', 'context-close-tabs-right']),
  bookmark: new Set(['context-open-url', 'context-copy-url', 'context-remove-bookmark', 'context-edit-bookmark', 'context-move-bookmark']),
  history: new Set(['context-open-url', 'context-copy-url', 'context-remove-history']),
  download: new Set(['context-copy-url', 'context-download-action', 'context-retry-download', 'context-show-download', 'context-open-download', 'context-remove-download']),
});
const runtimeManifestCache = new WeakMap();

class IpcError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'IpcError';
    this.code = code;
  }
}

function invalid(message) {
  throw new IpcError('INVALID_PAYLOAD', message);
}

function validateExactObject(value, allowedKeys, requiredKeys = allowedKeys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('Payload must be an object');
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(value)) if (!allowed.has(key)) invalid(`Unexpected payload key: ${key}`);
  for (const key of requiredKeys) if (!Object.hasOwn(value, key)) invalid(`Missing payload key: ${key}`);
  return value;
}

function validateString(value, name, maximum = MAX_URL_LENGTH) {
  if (typeof value !== 'string' || value.length > maximum) invalid(`${name} must be a string of at most ${maximum} characters`);
  return value;
}

function validateId(value, name = 'id') {
  return validateString(value, name, MAX_ID_LENGTH);
}

function validateViewport(value) {
  const versionedKeys = ['version', 'windowWidth', 'windowHeight', 'layoutToken', 'stable'];
  validateExactObject(value, ['x', 'y', 'width', 'height', ...versionedKeys], ['x', 'y', 'width', 'height']);
  for (const key of ['x', 'y', 'width', 'height']) if (!Number.isFinite(value[key]) || !Number.isInteger(value[key])) invalid(`viewport.${key} must be a finite integer`);
  if (value.width < 1 || value.height < 1) invalid('viewport dimensions must be positive');
  if (versionedKeys.some((key) => Object.hasOwn(value, key))) {
    for (const key of versionedKeys) if (!Object.hasOwn(value, key)) invalid(`Missing viewport key: ${key}`);
    if (!Number.isSafeInteger(value.version) || value.version < 0) invalid('viewport.version must be a non-negative safe integer');
    for (const key of ['windowWidth', 'windowHeight']) {
      if (!Number.isSafeInteger(value[key]) || value[key] < 1) invalid(`viewport.${key} must be a positive safe integer`);
    }
    validateString(value.layoutToken, 'viewport.layoutToken', 32);
    if (!value.layoutToken) invalid('viewport.layoutToken must not be empty');
    if (typeof value.stable !== 'boolean') invalid('viewport.stable must be boolean');
  }
  return value;
}

function validateContextMenuBounds(value) {
  validateExactObject(value, ['x', 'y', 'width', 'height']);
  for (const key of ['x', 'y', 'width', 'height']) {
    if (!Number.isFinite(value[key]) || !Number.isInteger(value[key])) invalid(`context menu bounds.${key} must be a finite integer`);
  }
  if (value.width < 1 || value.height < 1) invalid('context menu bounds must be positive');
  return value;
}

function normalizedContextParams(params = {}) {
  const source = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  const result = {};
  for (const key of ['kind', 'selectionText', 'linkURL', 'srcURL', 'mediaType', 'pageURL', 'url', 'tabId', 'bookmarkId', 'historyId', 'downloadId', 'downloadState', 'title', 'groupId']) {
    if (typeof source[key] === 'string') result[key] = source[key].slice(0, key === 'selectionText' ? MAX_CLIPBOARD_BYTES : MAX_URL_LENGTH);
  }
  for (const key of ['isEditable', 'canUndo', 'canRedo', 'canCut', 'canCopy', 'canPaste', 'canSelectAll', 'mediaPaused', 'mediaMuted', 'isBookmarked', 'pinned', 'audible', 'muted', 'sleeping', 'canGoBack', 'canGoForward', 'privateMode']) {
    if (typeof source[key] === 'boolean') result[key] = source[key];
  }
  if (Number.isSafeInteger(source.x)) result.x = source.x;
  if (Number.isSafeInteger(source.y)) result.y = source.y;
  if (source.editFlags && typeof source.editFlags === 'object' && !Array.isArray(source.editFlags)) {
    for (const [flag, key] of [['canUndo', 'canUndo'], ['canRedo', 'canRedo'], ['canCut', 'canCut'], ['canCopy', 'canCopy'], ['canPaste', 'canPaste'], ['canSelectAll', 'canSelectAll']]) {
      if (typeof source.editFlags[flag] === 'boolean') result[key] = source.editFlags[flag];
    }
  }
  result.mediaType = result.mediaType || 'none';
  return result;
}

function contextPayload(params, extra = {}) {
  const payload = { ...extra };
  if (params.tabId) payload.tabId = params.tabId;
  return payload;
}

function contextItem(label, action, payload = {}, icon = null, disabled = false) {
  return { label, action, payload, ...(icon ? { icon } : {}), ...(disabled ? { disabled: true } : {}) };
}

function isSelectionUrl(value) {
  if (typeof value !== 'string' || value.trim().length > MAX_URL_LENGTH) return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function buildContextMenuModel(rawParams = {}, { privateMode = false, tabId = null } = {}) {
  if (!rawParams || typeof rawParams !== 'object' || Array.isArray(rawParams)) invalid('Context parameters must be an object');
  if (rawParams.kind !== undefined && (typeof rawParams.kind !== 'string' || !CONTEXT_MENU_KINDS.has(rawParams.kind))) invalid('Unsupported context menu kind');
  const params = normalizedContextParams({
    ...rawParams,
    privateMode: privateMode === true,
    ...(tabId !== null && tabId !== undefined ? { tabId } : {}),
  });
  const selection = typeof params.selectionText === 'string' ? params.selectionText.trim() : '';
  let kind = params.kind;
  if (!CONTEXT_MENU_KINDS.has(kind)) {
    kind = params.isEditable ? 'editable'
      : params.linkURL && (isHttpUrl(params.linkURL) || isFileUrl(params.linkURL)) ? 'link'
        : params.mediaType && params.mediaType !== 'none' && params.mediaType !== 'image' ? 'media'
          : params.mediaType === 'image' && (isHttpUrl(params.srcURL) || isFileUrl(params.srcURL)) ? 'image'
            : selection ? 'selection' : 'page';
  }
  const payloadFor = (extra = {}) => contextPayload(params, extra);
  const items = [];
  const point = Number.isSafeInteger(params.x) && Number.isSafeInteger(params.y) ? { x: params.x, y: params.y } : {};
  const inspectItem = () => contextItem('检查', 'context-inspect', payloadFor({ ...point }), 'code');
  if (kind === 'editable') {
    items.push(
      contextItem('撤销', 'context-undo', payloadFor(), 'undo', params.canUndo === false),
      contextItem('重做', 'context-redo', payloadFor(), 'redo', params.canRedo === false),
      contextItem('剪切', 'context-cut', payloadFor(), 'cut', params.canCut === false),
      contextItem('复制', 'context-copy', payloadFor(), 'copy', params.canCopy === false),
      contextItem('粘贴', 'context-paste', payloadFor(), 'paste', params.canPaste === false),
      contextItem('全选', 'context-select-all', payloadFor(), 'selectAll', params.canSelectAll === false),
      inspectItem(),
    );
  } else if (kind === 'selection') {
    if (selection) items.push(contextItem('复制', 'context-copy-text', payloadFor({ text: selection }), 'copy', params.canCopy === false));
    if (selection) items.push(contextItem('在 Google 中搜索选中文本', 'context-search-selected', payloadFor({ text: selection }), 'search'));
    if (isSelectionUrl(selection)) items.push(contextItem('打开所选网址', 'context-open-selection', payloadFor({ url: selection }), 'external'));
    items.push(inspectItem());
  } else if (kind === 'link' && (isHttpUrl(params.linkURL) || isFileUrl(params.linkURL))) {
    items.push(contextItem('在新标签页中打开链接', 'context-open-link-new-tab', payloadFor({ url: params.linkURL }), 'plus'));
    items.push(contextItem('在新窗口中打开链接', 'context-open-link-new-window', payloadFor({ url: params.linkURL }), 'window'));
    if (!privateMode) items.push(contextItem('在无痕窗口中打开链接', 'context-open-link-private', payloadFor({ url: params.linkURL }), 'shield'));
    items.push(contextItem('复制链接地址', 'context-copy-url', payloadFor({ url: params.linkURL }), 'copy'));
  } else if (kind === 'image' && (isHttpUrl(params.srcURL) || isFileUrl(params.srcURL))) {
    items.push(contextItem('在新标签页中打开图片', 'context-open-image-new-tab', payloadFor({ url: params.srcURL }), 'plus'));
    items.push(contextItem('图片另存为…', 'context-save-image', payloadFor({ url: params.srcURL }), 'download'));
    items.push(contextItem('复制图片', 'context-copy-image', payloadFor({ url: params.srcURL, ...point }), 'copy'));
    items.push(contextItem('复制图片地址', 'context-copy-image-address', payloadFor({ url: params.srcURL }), 'copy'));
    items.push(inspectItem());
  } else if (kind === 'media' && (isHttpUrl(params.srcURL) || isFileUrl(params.srcURL))) {
    items.push(contextItem(params.mediaPaused ? '播放' : '暂停', params.mediaPaused ? 'context-play-media' : 'context-pause-media', payloadFor({ url: params.srcURL, ...point }), params.mediaPaused ? 'play' : 'pause'));
    items.push(contextItem(params.mediaMuted ? '取消静音' : '静音', params.mediaMuted ? 'context-unmute-media' : 'context-mute-media', payloadFor({ url: params.srcURL }), 'audio'));
    items.push(contextItem('在新标签页中打开媒体', 'context-open-media-new-tab', payloadFor({ url: params.srcURL }), 'plus'));
    items.push(contextItem('音频/视频另存为…', 'context-save-media', payloadFor({ url: params.srcURL }), 'download'));
    if (params.mediaType === 'video') items.push(contextItem('复制视频帧', 'context-copy-video-frame', payloadFor({ url: params.srcURL, ...point }), 'copy'));
    items.push(inspectItem());
  } else if (kind === 'tab') {
    const tabPayload = payloadFor({ id: params.tabId });
    const groupPayload = params.groupId ? payloadFor({ id: params.tabId, groupId: params.groupId, remove: true }) : tabPayload;
    items.push(contextItem('在右侧新建标签页', 'context-new-tab-right', tabPayload, 'plus'));
    items.push(contextItem('重新加载', 'context-reload-tab', tabPayload, 'reload'));
    if (!params.sleeping) items.push(contextItem('休眠标签页', 'context-sleep-tab', tabPayload, 'pause'));
    items.push(contextItem('复制标签页', 'context-duplicate-tab', tabPayload, 'copy'));
    items.push(contextItem(params.pinned ? '取消固定' : '固定标签页', 'context-toggle-pin', tabPayload, 'bookmark'));
    if (params.audible || params.muted) items.push(contextItem(params.muted ? '取消静音' : '静音', 'context-toggle-mute', tabPayload, 'audio'));
    items.push(contextItem(params.groupId ? '从标签页组中移除' : '添加到标签页组', 'context-group-tab', groupPayload, 'folder'));
    items.push(contextItem('移动到新窗口', 'context-move-tab', tabPayload, 'window'));
    items.push(contextItem('关闭', 'context-close-tab', tabPayload, 'close'));
    items.push(contextItem('关闭其他标签页', 'context-close-other-tabs', tabPayload, 'close'));
    items.push(contextItem('关闭右侧标签页', 'context-close-tabs-right', tabPayload, 'close'));
  } else if (kind === 'bookmark') {
    const idPayload = payloadFor({ id: params.bookmarkId });
    if (isHttpUrl(params.url || params.linkURL) || isFileUrl(params.url || params.linkURL)) {
      const url = params.url || params.linkURL;
      items.push(contextItem('打开', 'context-open-url', payloadFor({ url, newTab: false }), 'bookmark'));
      items.push(contextItem('在新标签页中打开', 'context-open-url', payloadFor({ url, newTab: true }), 'plus'));
    }
    items.push(contextItem('修改…', 'context-edit-bookmark', idPayload, 'settings'));
    items.push(contextItem('移动…', 'context-move-bookmark', idPayload, 'folder'));
    items.push(contextItem('删除', 'context-remove-bookmark', idPayload, 'close'));
  } else if (kind === 'history') {
    const url = params.url || params.linkURL;
    const idPayload = payloadFor({ id: params.historyId });
    if (isHttpUrl(url) || isFileUrl(url)) {
      items.push(contextItem('打开', 'context-open-url', payloadFor({ url, newTab: false }), 'history'));
      items.push(contextItem('在新标签页中打开', 'context-open-url', payloadFor({ url, newTab: true }), 'plus'));
    }
    items.push(contextItem('从历史记录中移除', 'context-remove-history', idPayload, 'close'));
  } else if (kind === 'download') {
    const idPayload = payloadFor({ id: params.downloadId });
    if (params.downloadState === 'completed') {
      items.push(contextItem('打开', 'context-open-download', idPayload, 'external'));
      items.push(contextItem('在文件夹中显示', 'context-show-download', idPayload, 'external'));
    } else if (params.downloadState === 'starting') {
      items.push(contextItem('取消', 'context-download-action', { id: params.downloadId, action: 'cancel' }, 'close'));
    } else if (params.downloadState === 'progressing') {
      items.push(contextItem('暂停', 'context-download-action', { id: params.downloadId, action: 'pause' }, 'chevronDown'));
      items.push(contextItem('取消', 'context-download-action', { id: params.downloadId, action: 'cancel' }, 'close'));
    } else if (params.downloadState === 'paused') {
      items.push(contextItem('继续', 'context-download-action', { id: params.downloadId, action: 'resume' }, 'chevronUp'));
      items.push(contextItem('取消', 'context-download-action', { id: params.downloadId, action: 'cancel' }, 'close'));
    } else if (['failed', 'interrupted'].includes(params.downloadState)) items.push(contextItem('重试', 'context-retry-download', idPayload, 'reload'));
    items.push(contextItem('从列表中移除', 'context-remove-download', idPayload, 'close'));
  } else if (kind === 'page') {
    if (selection) items.push(contextItem('复制', 'context-copy-text', payloadFor({ text: selection }), 'copy', params.canCopy === false));
    items.push(contextItem(params.isBookmarked ? '修改书签' : '为此网页添加书签', 'context-toggle-favorite', payloadFor(), 'bookmark'));
    items.push(contextItem('后退', 'context-back', payloadFor(), 'back', params.canGoBack === false));
    items.push(contextItem('前进', 'context-forward', payloadFor(), 'forward', params.canGoForward === false));
    items.push(contextItem('重新加载', 'context-reload', payloadFor(), 'reload'));
    items.push(contextItem('打印…', 'context-print', payloadFor(), 'print'));
    items.push(contextItem('查看网页源代码', 'context-view-source', payloadFor(), 'code'));
    items.push(inspectItem());
  }
  const allowedItems = [];
  for (const item of items) if (CONTEXT_MENU_ACTIONS.has(item.action)) allowedItems.push(item);
  return { kind, label: `${kind[0].toUpperCase()}${kind.slice(1)} actions`, items: allowedItems };
}

function validateTransferRect(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('transfer rectangle must be an object');
  validateExactObject(value, ['x', 'y', 'width', 'height']);
  for (const key of ['x', 'y', 'width', 'height']) {
    if (!Number.isSafeInteger(value[key])) invalid(`transfer rectangle.${key} must be a safe integer`);
  }
  if (value.width < 1 || value.height < 1) invalid('transfer rectangle must be positive');
  return value;
}

function validateScreenPoint(value) {
  if (value === null || value === undefined) return value;
  validateExactObject(value, ['x', 'y']);
  for (const key of ['x', 'y']) if (!Number.isSafeInteger(value[key])) invalid(`release point.${key} must be a safe integer`);
  return value;
}

function validateSurfaceState(value) {
  if (value === null) return null;
  validateExactObject(value, ['revision', 'theme', 'frostedTier', 'frostedReason', 'frostedState', 'frostedPreference', 'accessibility', 'capabilities', 'metrics']);
  if (!Number.isSafeInteger(value.revision) || value.revision < 0) invalid('surface.revision must be a non-negative safe integer');
  if (!['light', 'dark'].includes(value.theme)) invalid('surface.theme is unsupported');
  if (!FROSTED_TIERS.has(value.frostedTier)) invalid('surface.frostedTier is unsupported');
  validateString(value.frostedReason, 'surface.frostedReason', 128);
  validateString(value.frostedState, 'surface.frostedState', 32);
  if (!['automatic', 'low-power', 'opaque'].includes(value.frostedPreference)) invalid('surface.frostedPreference is unsupported');
  validateExactObject(value.accessibility, ['forcedColors', 'reducedMotion', 'reducedTransparency', 'increasedContrast']);
  for (const key of ['forcedColors', 'reducedMotion', 'reducedTransparency', 'increasedContrast']) {
    if (typeof value.accessibility[key] !== 'boolean') invalid(`surface.accessibility.${key} must be boolean`);
  }
  if (value.capabilities !== undefined) {
    validateExactObject(value.capabilities, ['backdropFilter']);
    if (typeof value.capabilities.backdropFilter !== 'boolean') invalid('surface.capabilities.backdropFilter must be boolean');
  }
  if (value.metrics !== undefined) {
    if (!value.metrics || typeof value.metrics !== 'object' || Array.isArray(value.metrics)) invalid('surface.metrics must be an object');
    for (const [key, metric] of Object.entries(value.metrics)) {
      validateString(key, 'surface metric name', 64);
      if (!Number.isFinite(Number(metric)) || Number(metric) < 0) invalid(`surface.metrics.${key} must be a non-negative number`);
    }
  }
  if (JSON.stringify(value).length > 65536) invalid('surface state is too large');
  return value;
}

function requireOwner(event, appController) {
  const owner = appController.resolveSender(event?.sender);
  if (!owner) throw new IpcError('UNTRUSTED_SENDER', 'IPC sender is not a registered ChatGPT shell or overlay');
  return owner;
}

function requireShellOwner(event, appController) {
  const owner = requireOwner(event, appController);
  if (owner.shellWebContents !== event.sender && owner.shellWebContents?.id !== event.sender?.id && !owner.overlay?.ownsWebContents(event.sender)) throw new IpcError('UNTRUSTED_SENDER', 'This IPC operation is restricted to the shell');
  return owner;
}

function requireOwnedTab(owner, id) {
  validateId(id, 'tab id');
  if (!owner.tabs?.has?.(id)) throw new IpcError('NOT_OWNER', 'The tab is not owned by this window');
  return id;
}

function noPayload(value) {
  if (value !== undefined) invalid('This operation does not accept a payload');
}

function invokeHandler(ipcMain, channel, handler) {
  ipcMain.handle(channel, handler);
}

function installBookmarkShortcutBridge(appController) {
  if (!appController || appController.__geminiBookmarkShortcutBridgeInstalled || typeof appController.app?.on !== 'function') return false;
  appController.__geminiBookmarkShortcutBridgeInstalled = true;
  appController.app.on('web-contents-created', (_event, webContents) => {
    if (typeof webContents?.on !== 'function') return;
    webContents.on('before-input-event', (event, input = {}) => {
      if (!(input.control || input.meta) || String(input.key || '').toLowerCase() !== 'd') return;
      const owner = appController.resolveWebContents?.(webContents);
      if (!owner || owner.closed || owner.tabs?.isActiveWebContents?.(webContents) !== true) return;
      event.preventDefault?.();
      owner.shellWebContents?.send?.('tabs:bookmark-shortcut');
    });
  });
  return true;
}

function normalSessionSnapshot(appController) {
  const windows = [];
  for (const controller of appController.windows?.values?.() || []) {
    if (controller.mode !== 'normal' || controller.privateMode || controller.closed) continue;
    const snapshot = controller.tabs?.getRestoreSnapshot?.();
    if (snapshot) windows.push(snapshot);
  }
  return { windows };
}

function persistNormalSession(appController) {
  if (appController.sessionSavedForQuit) return null;
  if (typeof appController.store?.setSessionRestore !== 'function') return null;
  return appController.store.setSessionRestore(normalSessionSnapshot(appController));
}

function persistAfterTabChange(appController, owner, result) {
  if (!owner?.privateMode) persistNormalSession(appController);
  return result;
}

function copyToClipboard(text) {
  try {
    const { clipboard } = require('electron');
    if (typeof clipboard?.writeText !== 'function') return false;
    clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// Serialized into the page via executeJavaScript for media play/pause.
function toggleMediaScript(x, y, play) {
  const pick = () => {
    try {
      if (Number.isFinite(x) && Number.isFinite(y) && document.elementFromPoint) {
        const element = document.elementFromPoint(x, y);
        const media = element && element.closest ? element.closest('audio,video') : null;
        if (media) return media;
      }
    } catch {
      // Fall through to the document-wide fallback below.
    }
    const medias = document.querySelectorAll('audio,video');
    let fallback = null;
    for (const media of medias) {
      fallback ||= media;
      if (play ? media.paused : !media.paused && !media.ended) return media;
    }
    return fallback;
  };
  const target = pick();
  if (!target) return false;
  try {
    if (play) {
      const result = target.play();
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } else {
      target.pause();
    }
    return true;
  } catch {
    return false;
  }
}

function contextWebContents(owner, payload = {}) {
  if (payload.tabId !== undefined) {
    validateId(payload.tabId, 'context tab id');
    const tab = owner.tabs?.getTab?.(payload.tabId);
    if (!tab) throw new IpcError('NOT_OWNER', 'The context menu tab is not owned by this window');
    return tab.view?.webContents || null;
  }
  return owner.tabs?.getActive?.()?.view?.webContents || null;
}

function browserPageContents(owner) {
  if (owner.tabs?.visiblePage !== 'browser') throw new Error('请先切换到网页后再使用此功能');
  const webContents = owner.tabs?.getActive?.()?.view?.webContents || null;
  if (!webContents) throw new Error('当前没有可用的网页');
  return webContents;
}

function escapeReaderHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

function buildReaderHtml(title, paragraphs) {
  const safeTitle = escapeReaderHtml(String(title || '正文').slice(0, 200)) || '正文';
  const body = paragraphs.map((item) => {
    const text = escapeReaderHtml(item.text);
    return item.heading ? `<h2>${text}</h2>` : `<p>${text}</p>`;
  }).join('\n');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><title>${safeTitle}</title><style>body{max-width:42rem;margin:0 auto;padding:32px 20px;font:17px/1.8 system-ui,sans-serif;color:#1f1f1f;background:#fafafa}h1{font-size:24px;line-height:1.4}h2{font-size:19px;margin-top:1.6em}p{margin:1em 0}</style></head><body><h1>${safeTitle}</h1>${body}</body></html>`;
}

// Serialized into the page via executeJavaScript for reader mode.
function extractReaderScript() {
  const skipTag = (element) => {
    const tag = String(element?.tagName || '').toLowerCase();
    return ['script', 'style', 'nav', 'header', 'footer', 'aside', 'form', 'button', 'input', 'select', 'textarea', 'noscript', 'svg', 'canvas', 'video', 'audio', 'iframe'].includes(tag);
  };
  const roots = [];
  try {
    for (const selector of ['article', 'main', '[role="main"]']) {
      const found = document.querySelector(selector);
      if (found) roots.push(found);
    }
  } catch {
    // Selector failures fall through to the body scan below.
  }
  if (!roots.length) {
    let best = null;
    let bestLength = 0;
    try {
      const candidates = document.querySelectorAll('div,section');
      for (let index = 0; index < candidates.length && index < 2000; index += 1) {
        const element = candidates[index];
        if (skipTag(element)) continue;
        const length = (element.innerText || '').length;
        if (length > bestLength) {
          bestLength = length;
          best = element;
        }
      }
    } catch {
      // A hostile DOM falls back to the whole body below.
    }
    roots.push(best && bestLength > 500 ? best : document.body);
  }
  const seen = new Set();
  const paragraphs = [];
  for (const root of roots) {
    let blocks = [];
    try {
      blocks = root.querySelectorAll('p,h1,h2,h3,li');
    } catch {
      blocks = [];
    }
    for (let index = 0; index < blocks.length && paragraphs.length < 300; index += 1) {
      const element = blocks[index];
      if (skipTag(element)) continue;
      const text = String(element.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 5000);
      if (text.length < 40 || seen.has(text)) continue;
      seen.add(text);
      paragraphs.push({ heading: /^h[1-3]$/i.test(element.tagName || ''), text });
    }
    if (paragraphs.length) break;
  }
  return { title: String(document.title || ''), paragraphs };
}

function contextTab(owner, payload = {}) {
  if (payload.tabId !== undefined) {
    validateId(payload.tabId, 'context tab id');
    const tab = owner.tabs?.getTab?.(payload.tabId);
    if (!tab) throw new IpcError('NOT_OWNER', 'The context menu tab is not owned by this window');
    return tab;
  }
  return owner.tabs?.getActive?.() || null;
}

function validateContextUrl(value, name = 'url') {
  validateString(value, name);
  if (!isHttpUrl(value) && !isFileUrl(value)) invalid('Only web and local file URLs are allowed');
  return value;
}

function validateClipboardText(value, name) {
  validateString(value, name, MAX_CLIPBOARD_BYTES);
  if (Buffer.byteLength(value, 'utf8') > MAX_CLIPBOARD_BYTES) invalid(`${name} exceeds the clipboard limit`);
  return value;
}

function showBookmarkContextEditor(appController, owner, id, mode) {
  const bookmark = appController.store?.bookmarkById?.(id);
  if (!bookmark || bookmark.type !== 'bookmark' || !isHttpUrl(bookmark.url)) return false;
  const folders = [];
  for (const item of appController.store?.listBookmarks?.() || []) {
    if (item?.type !== 'folder' || typeof item.id !== 'string') continue;
    folders.push({ id: item.id, title: item.title || 'Folder' });
    if (folders.length >= 200) break;
  }
  const moving = mode === 'move';
  const shown = owner.overlay?.show?.({
    surfaceType: 'sheet',
    payload: {
      bookmarkEditor: true,
      label: moving ? 'Move bookmark' : 'Edit bookmark',
      editorTitle: moving ? 'Move bookmark' : 'Edit bookmark',
      message: moving ? 'Choose a destination folder.' : 'Update the saved page.',
      id: bookmark.id,
      title: bookmark.title,
      url: bookmark.url,
      parentId: bookmark.parentId || 'root-bar',
      folders,
      panelWidth: 380,
      panelHeight: 300,
    },
    invokingWebContents: owner.shellWebContents,
  });
  return shown ? { keepOverlayOpen: true } : false;
}

function contextActionIsListed(owner, action, payload = {}) {
  const overlayState = owner?.overlay?.getState?.();
  if (overlayState?.payload?.contextMenu !== true) return true;
  const items = Array.isArray(overlayState.payload.items) ? overlayState.payload.items : [];
  return items.some((item) => item?.action === action && JSON.stringify(item.payload || {}) === JSON.stringify(payload || {}));
}

function handleContextAction(appController, owner, { action, payload = {} } = {}) {
  if (!owner || typeof action !== 'string') return false;
  if (action.startsWith('context-') && !CONTEXT_MENU_ACTIONS.has(action)) return false;
  if (action === 'context-undo' || action === 'context-redo' || action === 'context-cut' || action === 'context-copy' || action === 'context-paste' || action === 'context-select-all') {
    validateExactObject(payload, ['tabId']);
    const webContents = contextWebContents(owner, payload);
    const method = {
      'context-undo': 'undo',
      'context-redo': 'redo',
      'context-cut': 'cut',
      'context-copy': 'copy',
      'context-paste': 'paste',
      'context-select-all': 'selectAll',
    }[action];
    // Editing commands return void — a missing function is the only failure.
    if (!webContents || typeof webContents[method] !== 'function') return false;
    webContents[method]();
    return true;
  }
  if (action === 'context-search-selected') {
    validateExactObject(payload, ['text', 'tabId'], ['text']);
    validateClipboardText(payload.text, 'selected text');
    if (payload.tabId !== undefined) contextWebContents(owner, payload);
    return owner.navigate?.(payload.text) || false;
  }
  if (['context-open-link-new-tab', 'context-open-image-new-tab', 'context-open-media-new-tab', 'context-open-selection'].includes(action)) {
    validateExactObject(payload, ['url', 'tabId'], ['url']);
    const url = validateContextUrl(payload.url);
    if (payload.tabId !== undefined) contextWebContents(owner, payload);
    return persistAfterTabChange(appController, owner, owner.createTab?.(url, true));
  }
  if (action === 'context-open-link-new-window' || action === 'context-open-link-private') {
    validateExactObject(payload, ['url', 'tabId'], ['url']);
    const url = validateContextUrl(payload.url);
    if (payload.tabId !== undefined) contextWebContents(owner, payload);
    if (action === 'context-open-link-private' && owner.privateMode) return false;
    const target = appController[action === 'context-open-link-private' ? 'createPrivateWindow' : 'createWindow']?.({ mode: action === 'context-open-link-private' ? 'private' : 'normal', ensureInitialTab: false });
    if (!target) return false;
    return persistAfterTabChange(appController, target, target.createTab?.(url, true));
  }
  if (['context-save-image', 'context-save-media'].includes(action)) {
    validateExactObject(payload, ['url', 'tabId'], ['url']);
    const url = validateContextUrl(payload.url);
    const webContents = contextWebContents(owner, payload);
    if (!webContents || typeof webContents.downloadURL !== 'function') return false;
    webContents.downloadURL(url);
    return true;
  }
  if (action === 'context-copy-image-address') {
    validateExactObject(payload, ['url', 'tabId'], ['url']);
    if (payload.tabId !== undefined) contextWebContents(owner, payload);
    return copyToClipboard(validateContextUrl(payload.url));
  }
  if (['context-play-media', 'context-pause-media'].includes(action)) {
    validateExactObject(payload, ['url', 'tabId', 'x', 'y'], ['url']);
    validateContextUrl(payload.url);
    const webContents = contextWebContents(owner, payload);
    if (!webContents || typeof webContents.executeJavaScript !== 'function') return false;
    const play = action === 'context-play-media';
    const point = Number.isSafeInteger(payload.x) && Number.isSafeInteger(payload.y)
      ? { x: payload.x, y: payload.y }
      : { x: null, y: null };
    const script = `(${toggleMediaScript.toString()})(${JSON.stringify(point.x)}, ${JSON.stringify(point.y)}, ${play ? 'true' : 'false'})`;
    Promise.resolve(webContents.executeJavaScript(script, true)).catch(() => {});
    return true;
  }
  if (action === 'context-copy-image' || action === 'context-copy-video-frame') {
    validateExactObject(payload, ['url', 'tabId', 'x', 'y'], ['url']);
    validateContextUrl(payload.url);
    const webContents = contextWebContents(owner, payload);
    const method = action === 'context-copy-image' ? 'copyImageAt' : 'copyVideoFrameAt';
    if (!webContents || typeof webContents[method] !== 'function') return false;
    if (!Number.isSafeInteger(payload.x) || !Number.isSafeInteger(payload.y)) return false;
    webContents[method](payload.x, payload.y);
    return true;
  }
  if (['context-mute-media', 'context-unmute-media'].includes(action)) {
    validateExactObject(payload, ['url', 'tabId'], ['url']);
    validateContextUrl(payload.url);
    const webContents = contextWebContents(owner, payload);
    webContents?.setAudioMuted?.(action === 'context-mute-media');
    return Boolean(webContents);
  }
  if (action === 'context-inspect') {
    validateExactObject(payload, ['tabId', 'x', 'y', 'url', 'text'], []);
    const webContents = contextWebContents(owner, payload);
    if (!webContents || typeof webContents.inspectElement !== 'function') return false;
    webContents.inspectElement(
      Number.isSafeInteger(payload.x) ? payload.x : 0,
      Number.isSafeInteger(payload.y) ? payload.y : 0,
    );
    return true;
  }
  if (action === 'context-print') {
    validateExactObject(payload, ['tabId']);
    const webContents = contextWebContents(owner, payload);
    if (typeof webContents?.print !== 'function') return false;
    webContents.print();
    return true;
  }
  if (action === 'context-view-source') {
    validateExactObject(payload, ['tabId', 'url'], ['tabId']);
    const url = validateContextUrl(payload.url || owner.tabs?.getActive?.()?.url);
    return appController.openViewSource?.(url, owner) || false;
  }
  if (action === 'context-edit-bookmark' || action === 'context-move-bookmark') {
    validateExactObject(payload, ['id', 'tabId'], ['id']);
    validateId(payload.id, 'bookmark id');
    if (payload.tabId !== undefined) contextWebContents(owner, payload);
    return showBookmarkContextEditor(appController, owner, payload.id, action === 'context-move-bookmark' ? 'move' : 'edit');
  }
  if (action === 'context-new-tab-right') {
    validateExactObject(payload, ['id', 'tabId'], ['id']);
    validateId(payload.id, 'tab id');
    requireOwnedTab(owner, payload.id);
    const created = owner.createTab?.('', true);
    if (!created) return false;
    owner.tabs?.reorderTabs?.(created, payload.id, 'after');
    return created;
  }
  if (action === 'context-reload-tab' || action === 'context-duplicate-tab' || action === 'context-toggle-pin' || action === 'context-toggle-mute' || action === 'context-sleep-tab' || action === 'context-close-tab') {
    validateExactObject(payload, ['id', 'tabId'], ['id']);
    validateId(payload.id, 'tab id');
    requireOwnedTab(owner, payload.id);
    if (action === 'context-reload-tab') {
      const webContents = owner.tabs.getTab(payload.id)?.view?.webContents;
      if (typeof webContents?.reload === 'function') return webContents.reload() !== false;
      return owner.tabs.reload?.(payload.id) ?? owner.tabs.reload?.();
    }
    if (action === 'context-sleep-tab') return Promise.resolve(owner.tabs.sleepTab(payload.id)).then((result) => persistAfterTabChange(appController, owner, result));
    if (action === 'context-duplicate-tab') return persistAfterTabChange(appController, owner, owner.duplicateTab?.(payload.id, true));
    if (action === 'context-toggle-pin') return owner.tabs.setPinned?.(payload.id, !owner.tabs.getTab(payload.id)?.pinned) || false;
    if (action === 'context-toggle-mute') return owner.tabs.setMuted?.(payload.id, !owner.tabs.getTab(payload.id)?.muted) || false;
    return owner.closeTab?.(payload.id) || false;
  }
  if (action === 'context-group-tab') {
    validateExactObject(payload, ['id', 'tabId', 'groupId', 'remove'], ['id']);
    validateId(payload.id, 'tab id');
    requireOwnedTab(owner, payload.id);
    if (payload.remove === true) return owner.tabs.setGroup?.(payload.id, null) || false;
    if (payload.groupId !== undefined && payload.groupId !== null) {
      validateId(payload.groupId, 'group id');
      return owner.tabs.setGroup?.(payload.id, payload.groupId) || false;
    }
    return owner.tabs.createGroup?.({ tabIds: [payload.id] }) || false;
  }
  if (action === 'context-move-tab') {
    validateExactObject(payload, ['id', 'tabId', 'targetWindowId'], ['id']);
    validateId(payload.id, 'tab id');
    requireOwnedTab(owner, payload.id);
    if (payload.targetWindowId !== undefined && payload.targetWindowId !== null) validateId(payload.targetWindowId, 'target window id');
    return appController.moveTabsToWindow?.(owner, [payload.id], payload.targetWindowId) || false;
  }
  if (action === 'context-close-other-tabs' || action === 'context-close-tabs-right') {
    validateExactObject(payload, ['id', 'tabId'], ['id']);
    validateId(payload.id, 'tab id');
    requireOwnedTab(owner, payload.id);
    const ids = [...(owner.tabs?.tabs?.keys?.() || [])];
    const index = ids.indexOf(payload.id);
    const targets = action === 'context-close-other-tabs' ? ids.filter((id) => id !== payload.id) : ids.slice(index + 1);
    targets.forEach((id) => owner.closeTab?.(id));
    return true;
  }
  if (action === 'context-retry-download') {
    validateExactObject(payload, ['id']);
    validateId(payload.id, 'download id');
    return owner.downloads?.retry?.({ id: payload.id, mode: owner.mode }) || false;
  }
  if (action === 'context-open-download') {
    validateExactObject(payload, ['id']);
    validateId(payload.id, 'download id');
    return owner.downloads?.open?.({ id: payload.id, mode: owner.mode }) || false;
  }
  if (action === 'context-open-url') {
    validateExactObject(payload, ['url', 'newTab', 'tabId'], ['url', 'newTab']);
    validateString(payload.url, 'url');
    if (!isHttpUrl(payload.url) && !isFileUrl(payload.url)) invalid('Only web and local file URLs can be opened');
    if (typeof payload.newTab !== 'boolean') invalid('newTab must be boolean');
    if (payload.tabId !== undefined) contextWebContents(owner, payload);
    const result = payload.newTab ? owner.createTab?.(payload.url, true) : owner.navigate?.(payload.url);
    return persistAfterTabChange(appController, owner, result);
  }
  if (action === 'context-copy-text' || action === 'context-copy-url') {
    const key = action === 'context-copy-text' ? 'text' : 'url';
    validateExactObject(payload, [key, 'tabId'], [key]);
    const value = payload[key];
    if (action === 'context-copy-text') validateClipboardText(value, 'text');
    else validateString(value, 'url');
    if (action === 'context-copy-url' && !isHttpUrl(value) && !isFileUrl(value)) invalid('Only web and local file URLs can be copied');
    if (payload.tabId !== undefined) contextWebContents(owner, payload);
    return copyToClipboard(value);
  }
  if (action === 'context-toggle-favorite') {
    validateExactObject(payload, ['tabId'], []);
    const current = contextTab(owner, payload);
    const result = appController.store?.toggleFavorite?.({
      url: current?.url,
      title: current?.title,
      favicon: current?.favicon,
      privateMode: owner.privateMode,
    }) || false;
    if (!owner.privateMode) broadcastNormalState(appController);
    else owner.emitState?.();
    return result;
  }
  if (action === 'context-remove-bookmark') {
    validateExactObject(payload, ['id', 'tabId'], ['id']);
    validateId(payload.id, 'bookmark id');
    if (payload.tabId !== undefined) contextWebContents(owner, payload);
    const result = appController.store?.removeBookmark?.(payload.id, { privateMode: owner.privateMode }) || false;
    if (!owner.privateMode) broadcastNormalState(appController);
    else owner.emitState?.();
    return result;
  }
  if (action === 'context-remove-history') {
    if (owner.privateMode) return false;
    if (payload.id !== undefined) {
      validateExactObject(payload, ['id', 'tabId'], ['id']);
      validateId(payload.id, 'history id');
      if (payload.tabId !== undefined) contextWebContents(owner, payload);
    } else {
      validateExactObject(payload, ['url', 'visitedAt']);
      validateString(payload.url, 'url');
      validateString(payload.visitedAt, 'visitedAt', 128);
    }
    const result = appController.store?.removeHistory?.(payload) || false;
    broadcastNormalState(appController);
    return result;
  }
  if (action === 'context-download-action') {
    validateExactObject(payload, ['id', 'action']);
    validateId(payload.id, 'download id');
    if (!['pause', 'resume', 'cancel'].includes(payload.action)) invalid('Unsupported download action');
    return owner.downloads?.action?.({ id: payload.id, action: payload.action, mode: owner.mode }) || false;
  }
  if (action === 'context-show-download') {
    validateExactObject(payload, ['id']);
    validateId(payload.id, 'download id');
    return owner.downloads?.show?.({ id: payload.id, mode: owner.mode }) || false;
  }
  if (action === 'context-remove-download') {
    validateExactObject(payload, ['id']);
    validateId(payload.id, 'download id');
    return owner.downloads?.removeRecord?.({ id: payload.id, mode: owner.mode }) || false;
  }
  if (['context-back', 'context-forward', 'context-reload'].includes(action)) {
    validateExactObject(payload, ['tabId'], []);
    const method = { 'context-back': 'goBack', 'context-forward': 'goForward', 'context-reload': 'reload' }[action];
    if (payload.tabId !== undefined) {
      const webContents = contextWebContents(owner, payload);
      if (typeof webContents?.[method] !== 'function') return false;
      return webContents[method]() !== false;
    }
    return owner.tabs?.[method]?.() || false;
  }
  return null;
}

function broadcastNormalState(appController) {
  if (typeof appController.emitModeState === 'function') return appController.emitModeState('normal');
  for (const controller of appController.windows?.values?.() || []) {
    if (controller.mode === 'normal' && !controller.privateMode && !controller.closed) appController.emitState?.(controller);
  }
}

function sanitizeRestoredTabTitle(title, url) {
  const raw = typeof title === 'string' ? title.trim() : '';
  if (raw && raw !== 'Page crashed' && raw !== 'Page frozen' && raw !== '无法访问此网站' && !raw.endsWith(' (Frozen)')) {
    return raw;
  }
  try {
    const host = new URL(url).hostname.replace(/^www\./i, '');
    if (host) return host;
  } catch {}
  return url || 'New tab';
}

function sanitizeRestoredTabUrl(url) {
  if (typeof url !== 'string' || !url) return url;
  if (/^https:\/\/accounts\.google\.[^/]+\//i.test(url) && url.includes('flowName=WebLiteSignIn')) {
    return url.replace(/flowName=WebLiteSignIn/g, 'flowName=GlifWebSignIn');
  }
  return url;
}

function restoreWindowSnapshot(controller, snapshot) {
  const tabController = controller.tabs;
  for (const group of tabController.getState().groups || []) tabController.deleteGroup(group.id);
  tabController.destroyAll();
  const snapshotTabs = snapshot.tabs || [];
  let activeId = snapshotTabs[0]?.id || null;
  for (const tab of snapshotTabs) {
    if (tab.id === snapshot.activeTabId) {
      activeId = snapshot.activeTabId;
      break;
    }
  }
  for (const tab of snapshotTabs) {
    let url = sanitizeRestoredTabUrl(tab.url);
    if (url.startsWith('chrome-extension:')) { try { tabController.normalizeUrl(url); } catch { url = ''; } }
    tabController.createTab(url, false, {
      id: tab.id,
      title: sanitizeRestoredTabTitle(tab.title, url),
      favicon: tab.favicon,
      pinned: tab.pinned,
      lazy: tab.id !== activeId,
    });
  }
  for (const group of snapshot.groups || []) {
    const tabIds = [];
    for (const tab of snapshotTabs) {
      if (tab.groupId === group.id && tab.pinned !== true && tabController.has(tab.id)) tabIds.push(tab.id);
    }
    if (!tabIds.length || tabController.createGroup({ id: group.id, title: group.title, color: group.color, tabIds }) === false) continue;
    if (group.collapsed) tabController.setGroupCollapsed(group.id, true);
  }
  if (snapshotTabs.length && activeId) {
    tabController.activateTab(activeId);
  } else {
    tabController.createTab('', true);
  }
}

function restoreNormalSession(appController, owner, { allowMultiple = false, confirm = false } = {}) {
  if (owner.privateMode) return { restored: false, reason: 'private-window' };
  if (appController.__geminiSessionRestoreConsumed) return { restored: false, reason: 'already-restored' };
  const settings = appController.store.getSettings?.() || {};
  if (settings.general?.continueWhereLeftOff !== true) return { restored: false, reason: 'disabled' };
  const snapshot = appController.store.getSessionRestore?.();
  if (!snapshot?.windows?.length) {
    appController.__geminiSessionRestoreConsumed = true;
    return { restored: false, reason: 'empty' };
  }
  if (snapshot.cleanExit !== true && snapshot.windows.length > 1 && !allowMultiple && !confirm) {
    return { restored: false, requiresConfirmation: true, windowCount: snapshot.windows.length };
  }
  appController.__geminiSessionRestoreConsumed = true;
  const selected = snapshot.cleanExit === true || allowMultiple ? snapshot.windows : snapshot.windows.slice(0, 1);
  const controllers = [owner];
  for (let index = 1; index < selected.length; index += 1) controllers.push(appController.createWindow({ mode: 'normal' }));
  selected.forEach((windowSnapshot, index) => restoreWindowSnapshot(controllers[index], windowSnapshot));
  persistNormalSession(appController);
  return { restored: true, windowCount: selected.length, skippedWindows: Math.max(0, snapshot.windows.length - selected.length) };
}

function normalTabOverview(appController, currentOwner) {
  const privateMode = currentOwner.privateMode === true;
  const controllers = [];
  for (const controller of appController.windows?.values?.() || []) {
    if (controller.mode === (privateMode ? 'private' : 'normal') && controller.privateMode === privateMode && !controller.closed) controllers.push(controller);
  }
  controllers.sort((left, right) => (left.id === currentOwner.id ? -1 : right.id === currentOwner.id ? 1 : left.id.localeCompare(right.id)));
  const rows = [];
  for (let windowIndex = 0; windowIndex < controllers.length; windowIndex += 1) {
    const controller = controllers[windowIndex];
    const state = controller.getState?.() || {};
    const groups = new Map();
    for (const group of state.groups || []) groups.set(group.id, group);
    const stateTabs = state.tabs || [];
    for (let tabIndex = 0; tabIndex < stateTabs.length; tabIndex += 1) {
      const tab = stateTabs[tabIndex];
      const group = tab.groupId ? groups.get(tab.groupId) : null;
      const windowLabel = controller.id === currentOwner.id ? 'This window' : `Window ${windowIndex + 1}`;
      const groupLabel = group?.title || 'Ungrouped';
      const placeholder = !tab.url && (!tab.title || tab.title === 'New tab');
      const title = tab.title || 'New tab';
      const identity = placeholder
        ? `#${(String(tab.id || 'tab').replace(/[^a-zA-Z0-9]/g, '').slice(-6) || 'tab').toUpperCase()}`
        : '';
      const titleLabel = identity ? `${title} ${identity}` : title;
      const url = tab.url || '';
      let domain = '';
      try { domain = url ? new URL(url).hostname : ''; } catch { domain = ''; }
      const label = `${windowLabel} · ${groupLabel} · ${titleLabel} · ${url || 'New Tab'}`;
      const payload = { id: tab.id, windowId: controller.id };
      const ariaParts = [windowLabel, groupLabel, titleLabel];
      if (domain) ariaParts.push(domain);
      if (url) ariaParts.push(url);
      if (tab.loading) ariaParts.push('Loading');
      if (tab.audible) ariaParts.push('Audible');
      if (tab.muted) ariaParts.push('Muted');
      if (tab.crashed) ariaParts.push('Crashed');
      rows.push({
        label,
        ariaLabel: ariaParts.join(', '),
        title,
        url,
        domain,
        favicon: tab.favicon || '',
        loading: Boolean(tab.loading),
        audible: Boolean(tab.audible),
        muted: Boolean(tab.muted),
        crashed: Boolean(tab.crashed),
        pinned: Boolean(tab.pinned),
        identity,
        groupLabel,
        searchText: `${label} ${titleLabel} ${domain} ${url}`,
        action: 'activate-tab',
        payload,
        actions: [
          { label: tab.pinned ? 'Unpin tab' : 'Pin tab', action: 'pin-tab', payload: { ...payload, value: !tab.pinned }, icon: tab.pinned ? 'star' : 'bookmark' },
          ...((tab.audible || tab.muted) ? [{ label: tab.muted ? 'Unmute tab' : 'Mute tab', action: 'mute-tab', payload: { ...payload, value: !tab.muted }, icon: 'audio' }] : []),
          { label: 'Close tab', action: 'close-tab', payload, icon: 'close' },
        ],
        windowIndex,
        groupOrder: Number.isInteger(group?.order) ? group.order : 999,
        recency: tab.lastActiveAt || '',
        tabIndex,
      });
    }
  }
  rows.sort((left, right) => left.windowIndex - right.windowIndex || left.groupOrder - right.groupOrder || String(right.recency).localeCompare(String(left.recency)) || left.tabIndex - right.tabIndex);
  return rows.map(({ windowIndex, groupOrder, recency, tabIndex, ...item }) => item);
}

function registerIpc({ ipcMain, appController } = {}) {
  if (!ipcMain || !appController) throw new Error('registerIpc requires ipcMain and appController');
  installBookmarkShortcutBridge(appController);
  appController.store?.markSessionUnclean?.();
  if (!appController.__geminiSessionLifecyclePatched && typeof appController.flush === 'function') {
    const flush = appController.flush.bind(appController);
    appController.flush = (...args) => {
      appController.store?.markCleanExit?.();
      return flush(...args);
    };
    appController.__geminiSessionLifecyclePatched = true;
  }
  if (!appController.__geminiOverlayTabActionsPatched && typeof appController.handleOverlayAction === 'function') {
    const handleOverlayAction = appController.handleOverlayAction.bind(appController);
    appController.handleOverlayAction = (controller, request = {}) => {
      if (request.action?.startsWith?.('context-')) {
        if (!contextActionIsListed(controller, request.action, request.payload || {})) return false;
        const result = handleContextAction(appController, controller, request);
        if (result !== null) return result;
      }
      if (['activate-tab', 'close-tab', 'pin-tab', 'mute-tab', 'undo-close-tab'].includes(request.action)) {
        const targetWindow = request.payload?.windowId ? appController.resolveWindow?.(request.payload.windowId) : controller;
        const sameMode = Boolean(targetWindow && controller && targetWindow.privateMode === controller.privateMode && targetWindow.mode === controller.mode);
        if (!sameMode) return false;
        const id = validateId(request.payload?.id, 'tab id');
        if (request.action === 'undo-close-tab') {
          const result = targetWindow.restoreClosedTab?.(id) || false;
          const finish = (restored) => {
            if (!restored) return false;
            persistAfterTabChange(appController, targetWindow, restored);
            return { ok: true, id };
          };
          return result && typeof result.then === 'function' ? result.then(finish) : finish(result);
        }
        const ownedId = requireOwnedTab(targetWindow, id);
        if (request.action === 'activate-tab') {
          const result = targetWindow.activateTab(ownedId);
          targetWindow.browserWindow?.focus?.();
          persistAfterTabChange(appController, targetWindow, result);
          return result;
        }
        if (request.action === 'pin-tab' || request.action === 'mute-tab') {
          if (typeof request.payload?.value !== 'boolean') return false;
          const result = request.action === 'pin-tab'
            ? targetWindow.tabs.setPinned(ownedId, request.payload.value)
            : targetWindow.tabs.setMuted(ownedId, request.payload.value);
          persistAfterTabChange(appController, targetWindow, result);
          return result;
        }
        const snapshot = targetWindow.tabs.snapshotTab?.(targetWindow.tabs.getTab(ownedId));
        const result = targetWindow.closeTab(ownedId);
        if (!result) return false;
        persistAfterTabChange(appController, targetWindow, result);
        return { ok: true, undo: snapshot ? { payload: { id: snapshot.id, windowId: targetWindow.id } } : null };
      }
      return handleOverlayAction(controller, request);
    };
    appController.__geminiOverlayTabActionsPatched = true;
  }
  const ownerFor = (event) => requireOwner(event, appController);
  const shellOwnerFor = (event) => requireShellOwner(event, appController);
  invokeHandler(ipcMain, 'extensions:list', async event => { shellOwnerFor(event); await appController.extensionsReady; return appController.extensions.list(); });
  invokeHandler(ipcMain, 'extensions:manage', async (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['action', 'key'], ['action']);
    if (owner.privateMode) throw new Error('请在普通窗口管理扩展');
    await appController.extensionsReady;
    const manager = appController.extensions;
    if (manager.busy) throw new Error('扩展操作正在进行');
    manager.busy = true;
    try {
      if (payload.action === 'directory' || payload.action === 'zip') return await manager.import(owner, payload.action);
      if (payload.action === 'popup') return await manager.popup(owner, payload.key);
      return await manager.change(payload.key, payload.action);
    } finally { manager.busy = false; }
  });
  invokeHandler(ipcMain, 'extensions:bridge', (event, method, args) => appController.extensions.bridge(event, method, args));
  invokeHandler(ipcMain, 'files:open', async (event, kind = 'file') => {
    const owner = shellOwnerFor(event);
    if (!['file','folder'].includes(kind)) invalid('Invalid file selection kind');
    const {dialog} = require('electron');
    const selection = await dialog.showOpenDialog(owner.browserWindow, {title:kind === 'folder' ? '打开文件夹' : '打开本地文件',properties:kind === 'folder' ? ['openDirectory'] : ['openFile','multiSelections']});
    if (selection.canceled) return false;
    for (const filePath of selection.filePaths) owner.createTab(require('node:url').pathToFileURL(filePath).href,true);
    return true;
  });
  invokeHandler(ipcMain, 'files:save-page', async event => {
    const owner = shellOwnerFor(event);
    const contents = owner.tabs.getActive()?.view?.webContents;
    if (!contents || owner.tabs.visiblePage !== 'browser') return false;
    const {dialog} = require('electron');
    const result = await dialog.showSaveDialog(owner.browserWindow,{title:'网页另存为',defaultPath:'网页.html',filters:[{name:'网页，全部',extensions:['html']}]});
    if (result.canceled || !result.filePath) return false;
    await contents.savePage(result.filePath,'HTMLComplete');
    return true;
  });
  invokeHandler(ipcMain, 'shell:copy-text', (event, text) => {
    shellOwnerFor(event);
    validateClipboardText(text, 'text');
    return copyToClipboard(text);
  });
  invokeHandler(ipcMain, 'page:print-preview', async (event, payload) => {
    const owner = shellOwnerFor(event);
    noPayload(payload);
    const webContents = browserPageContents(owner);
    let pdf;
    try {
      pdf = await webContents.printToPDF({});
    } catch {
      throw new Error('无法生成打印预览');
    }
    if (!pdf || !pdf.length) throw new Error('无法生成打印预览');
    const manager = appController.popupManager;
    if (!manager || typeof manager.previewPath !== 'function' || typeof manager.openFilePopup !== 'function') throw new Error('预览窗口不可用');
    const { dir, file } = manager.previewPath('print-preview.pdf');
    try {
      require('node:fs').mkdirSync(dir, { recursive: true });
      require('node:fs').writeFileSync(file, pdf);
    } catch {
      throw new Error('无法写入预览文件');
    }
    if (!manager.openFilePopup(file, { title: '打印预览' })) throw new Error('无法打开预览窗口');
    return true;
  });
  invokeHandler(ipcMain, 'page:screenshot', async (event, payload) => {
    const owner = shellOwnerFor(event);
    noPayload(payload);
    const webContents = browserPageContents(owner);
    let png;
    try {
      png = await webContents.capturePage().then((image) => image?.toPNG?.());
    } catch {
      throw new Error('无法截取屏幕');
    }
    if (!png || !png.length) throw new Error('无法截取屏幕');
    const { dialog } = require('electron');
    const result = await dialog.showSaveDialog(owner.browserWindow, { title: '保存截图', defaultPath: 'screenshot.png', filters: [{ name: 'PNG 图片', extensions: ['png'] }] });
    if (result.canceled || !result.filePath) return false;
    try {
      require('node:fs').writeFileSync(result.filePath, png);
    } catch {
      throw new Error('无法保存截图');
    }
    return true;
  });
  invokeHandler(ipcMain, 'page:reader', async (event, payload) => {
    const owner = shellOwnerFor(event);
    noPayload(payload);
    const webContents = browserPageContents(owner);
    let extracted = null;
    try {
      extracted = await webContents.executeJavaScript(`(${extractReaderScript.toString()})()`, true);
    } catch {
      throw new Error('无法进入阅读模式');
    }
    const paragraphs = Array.isArray(extracted?.paragraphs) ? extracted.paragraphs.filter((p) => p && typeof p.text === 'string' && p.text.trim()).slice(0, 300) : [];
    if (!paragraphs.length) throw new Error('当前页面没有可阅读的正文');
    const manager = appController.popupManager;
    if (!manager || typeof manager.previewPath !== 'function' || typeof manager.openFilePopup !== 'function') throw new Error('阅读窗口不可用');
    const { dir, file } = manager.previewPath('reader.html');
    try {
      require('node:fs').mkdirSync(dir, { recursive: true });
      require('node:fs').writeFileSync(file, buildReaderHtml(extracted.title, paragraphs), 'utf8');
    } catch {
      throw new Error('无法生成阅读页面');
    }
    if (!manager.openFilePopup(file, { title: `阅读模式 - ${String(extracted.title || '').slice(0, 80) || '正文'}` })) throw new Error('无法打开阅读窗口');
    return true;
  });

  invokeHandler(ipcMain, 'app:get-state', (event, payload) => {
    noPayload(payload);
    return ownerFor(event).getState();
  });
  invokeHandler(ipcMain, 'tabs:create', (event, raw) => {
    const owner = shellOwnerFor(event);
    let url = '';
    let options;
    if (raw === undefined) url = '';
    else if (typeof raw === 'string') {
      validateString(raw, 'url');
      url = raw;
    } else {
      validateExactObject(raw, ['url', 'index'], ['url']);
      validateString(raw.url, 'url');
      if (raw.index !== undefined) {
        if (!Number.isSafeInteger(raw.index) || raw.index < 0) invalid('index must be a non-negative safe integer');
        options = { index: raw.index };
      }
      url = raw.url;
    }
    return persistAfterTabChange(appController, owner, owner.createTab(url || '', true, options));
  });
  invokeHandler(ipcMain, 'tabs:duplicate', (event, id) => {
    const owner = shellOwnerFor(event);
    return persistAfterTabChange(appController, owner, owner.duplicateTab(requireOwnedTab(owner, id), true));
  });
  invokeHandler(ipcMain, 'tabs:thumbnail', async (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['id'], ['id']);
    validateId(payload.id, 'tab id');
    const tab = owner.tabs?.getTab?.(payload.id);
    if (!tab) return { ok: false, thumbnail: null };
    // Answer inline: a global state push per hover would re-broadcast every
    // tab's thumbnail and jank the browser. The caller repaints its own card.
    // Reuse the last visible snapshot: parked views can produce blank captures.
    const existing = (typeof tab.thumbnail === 'string' && tab.thumbnailUrl === tab.url) ? tab.thumbnail : null;
    if (existing) return { ok: true, thumbnail: existing };
    const captured = await owner.tabs.captureTabThumbnail(tab).catch(() => false);
    if (captured !== true) return { ok: false, thumbnail: null };
    return { ok: true, thumbnail: tab.thumbnailUrl === tab.url ? tab.thumbnail : null };
  });
  invokeHandler(ipcMain, 'tabs:activate', (event, id) => {
    const owner = ownerFor(event);
    return persistAfterTabChange(appController, owner, owner.activateTab(requireOwnedTab(owner, id)));
  });
  invokeHandler(ipcMain, 'tabs:sleep', (event, payload) => {
    const owner = ownerFor(event);
    validateExactObject(payload, ['id'], ['id']);
    const id = requireOwnedTab(owner, payload.id);
    return Promise.resolve(owner.tabs.sleepTab(id)).then((result) => persistAfterTabChange(appController, owner, result));
  });
  invokeHandler(ipcMain, 'tabs:select', (event, id) => {
    const owner = ownerFor(event);
    return persistAfterTabChange(appController, owner, owner.tabs.activateTab(requireOwnedTab(owner, id), { focus: false }));
  });
  invokeHandler(ipcMain, 'tabs:close', (event, id) => {
    const owner = ownerFor(event);
    return persistAfterTabChange(appController, owner, owner.closeTab(requireOwnedTab(owner, id)));
  });
  invokeHandler(ipcMain, 'tabs:select-range', (event, id) => {
    const owner = ownerFor(event);
    return persistAfterTabChange(appController, owner, owner.tabs.selectRange(requireOwnedTab(owner, id)));
  });
  invokeHandler(ipcMain, 'tabs:toggle-select', (event, id) => {
    const owner = ownerFor(event);
    return persistAfterTabChange(appController, owner, owner.tabs.toggleSelect(requireOwnedTab(owner, id)));
  });
  invokeHandler(ipcMain, 'tabs:clear-selection', (event, payload) => {
    noPayload(payload);
    const owner = ownerFor(event);
    return persistAfterTabChange(appController, owner, owner.tabs.clearSelection());
  });
  invokeHandler(ipcMain, 'tabs:move-selected', (event, direction) => {
    const owner = ownerFor(event);
    validateString(direction, 'direction', 16);
    if (!['left', 'right', 'up', 'down'].includes(direction)) invalid('Unsupported tab movement');
    return persistAfterTabChange(appController, owner, owner.tabs.moveSelected(direction));
  });
  invokeHandler(ipcMain, 'tabs:restore-recently-closed', (event, payload) => {
    noPayload(payload);
    const owner = ownerFor(event);
    return persistAfterTabChange(appController, owner, owner.tabs.restoreRecentlyClosed());
  });
  invokeHandler(ipcMain, 'tabs:reorder', (event, payload) => {
    const owner = ownerFor(event);
    validateExactObject(payload, ['sourceId', 'targetId', 'position']);
    requireOwnedTab(owner, payload.sourceId);
    requireOwnedTab(owner, payload.targetId);
    if (!['before', 'after'].includes(payload.position)) invalid('position is not supported');
    return persistAfterTabChange(appController, owner, owner.tabs.reorderTabs(payload.sourceId, payload.targetId, payload.position));
  });
  invokeHandler(ipcMain, 'tabs:transfer-begin', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['tabIds']);
    if (!Array.isArray(payload.tabIds) || payload.tabIds.length < 1 || payload.tabIds.length > 200) invalid('transfer tabIds must contain between one and 200 tabs');
    payload.tabIds.forEach((id) => validateId(id, 'transfer tab id'));
    return appController.beginTabTransfer({ sourceWindowId: owner.id, tabIds: payload.tabIds });
  });
  invokeHandler(ipcMain, 'tabs:transfer-update', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['token', 'targetWindowId', 'insertionIndex', 'rect'], ['token']);
    validateString(payload.token, 'transfer token', 256);
    if (payload.targetWindowId !== undefined && payload.targetWindowId !== null) validateId(payload.targetWindowId, 'target window id');
    if (payload.insertionIndex !== undefined && (!Number.isSafeInteger(payload.insertionIndex) || payload.insertionIndex < 0)) invalid('transfer insertionIndex must be a non-negative safe integer');
    if (payload.rect !== undefined && payload.rect !== null) validateTransferRect(payload.rect);
    if (payload.targetWindowId && payload.targetWindowId !== owner.id) throw new IpcError('UNTRUSTED_SENDER', 'Transfer updates must be reported by the target shell');
    return appController.updateTabTransfer(payload.token, {
      targetWindowId: payload.targetWindowId ?? null,
      insertionIndex: payload.insertionIndex ?? 0,
      rect: payload.rect ?? null,
    });
  });
  invokeHandler(ipcMain, 'tabs:transfer-cancel', (event, payload) => {
    shellOwnerFor(event);
    validateExactObject(payload, ['token']);
    validateString(payload.token, 'transfer token', 256);
    return appController.cancelTabTransfer(payload.token);
  });
  invokeHandler(ipcMain, 'tabs:transfer-commit', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['token', 'targetWindowId', 'insertionIndex', 'releasePoint'], ['token']);
    validateString(payload.token, 'transfer token', 256);
    if (payload.targetWindowId !== undefined && payload.targetWindowId !== null) validateId(payload.targetWindowId, 'target window id');
    if (payload.insertionIndex !== undefined && (!Number.isSafeInteger(payload.insertionIndex) || payload.insertionIndex < 0)) invalid('transfer insertionIndex must be a non-negative safe integer');
    if (payload.releasePoint !== undefined && payload.releasePoint !== null) validateScreenPoint(payload.releasePoint);
    if (payload.targetWindowId && payload.targetWindowId !== owner.id) throw new IpcError('UNTRUSTED_SENDER', 'Transfer commits must be reported by the target shell');
    return appController.commitTabTransfer(payload.token, {
      targetWindowId: payload.targetWindowId,
      insertionIndex: payload.insertionIndex,
      releasePoint: payload.releasePoint ?? null,
    });
  });
  invokeHandler(ipcMain, 'tabs:navigate', (event, rawInput) => {
    const owner = shellOwnerFor(event);
    validateString(rawInput, 'input');
    try {
      const result = owner.navigate(rawInput);
      if (!owner.privateMode) persistNormalSession(appController);
      return Promise.resolve(result).then((value) => {
        if (!owner.privateMode) persistNormalSession(appController);
        return value;
      });
    } catch (error) {
      if (error?.code === 'BLOCKED_NAVIGATION') throw new IpcError('BLOCKED_NAVIGATION', 'Navigation scheme or URL was blocked');
      throw error;
    }
  });
  invokeHandler(ipcMain, 'tabs:back', (event, payload) => { noPayload(payload); const owner = ownerFor(event); return persistAfterTabChange(appController, owner, owner.tabs.goBack()); });
  invokeHandler(ipcMain, 'tabs:forward', (event, payload) => { noPayload(payload); const owner = ownerFor(event); return persistAfterTabChange(appController, owner, owner.tabs.goForward()); });
  invokeHandler(ipcMain, 'tabs:reload', (event, payload) => { noPayload(payload); const owner = ownerFor(event); return persistAfterTabChange(appController, owner, owner.tabs.reload()); });
  invokeHandler(ipcMain, 'tabs:print', (event, payload) => {
    noPayload(payload);
    const owner = ownerFor(event);
    const webContents = owner.tabs?.getActive?.()?.view?.webContents;
    if (typeof webContents?.print !== 'function') return false;
    webContents.print();
    return true;
  });
  invokeHandler(ipcMain, 'tabs:stop', (event, payload) => { noPayload(payload); const owner = ownerFor(event); return persistAfterTabChange(appController, owner, owner.tabs.stop()); });
  invokeHandler(ipcMain, 'tabs:find', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['text', 'forward', 'findNext'], ['text']);
    validateString(payload.text, 'find text', 256);
    if (payload.forward !== undefined && typeof payload.forward !== 'boolean') invalid('find forward must be boolean');
    if (payload.findNext !== undefined && typeof payload.findNext !== 'boolean') invalid('findNext must be boolean');
    return owner.tabs.findInPageAndWait(payload.text, { forward: payload.forward !== false, findNext: payload.findNext !== false });
  });
  invokeHandler(ipcMain, 'tabs:find-stop', (event, action) => {
    const owner = shellOwnerFor(event);
    const value = action === undefined ? 'clearSelection' : validateString(action, 'find stop action', 32);
    if (!['clearSelection', 'keepSelection', 'activateSelection'].includes(value)) invalid('Unsupported find stop action');
    return owner.tabs.stopFind(value);
  });
  invokeHandler(ipcMain, 'tabs:zoom', (event, action) => {
    const owner = shellOwnerFor(event);
    validateString(action, 'zoom action', 16);
    if (!['in', 'out', 'reset'].includes(action)) invalid('Unsupported zoom action');
    return owner.tabs.zoomActive(action);
  });
  invokeHandler(ipcMain, 'tabs:pin', (event, payload) => { const owner = ownerFor(event); return persistAfterTabChange(appController, owner, dispatchTabFlag(owner, payload, 'pinned')); });
  invokeHandler(ipcMain, 'tabs:mute', (event, payload) => { const owner = ownerFor(event); return persistAfterTabChange(appController, owner, dispatchTabFlag(owner, payload, 'muted')); });
  invokeHandler(ipcMain, 'tabs:set-layout', (event, layout) => {
    const owner = ownerFor(event);
    validateString(layout, 'layout', 32);
    if (!['horizontal', 'vertical'].includes(layout)) invalid('Unsupported tab layout');
    owner.tabLayout = layout;
    const changed = owner.tabs.setLayout?.(layout) ?? (owner.emitState?.(), true);
    try {
      const settings = appController.store.updateSetting('tabs', 'layout', layout, { privateMode: owner.privateMode });
      broadcastSettings(appController, owner, 'tabs', 'layout', settings);
    } catch (error) {
      if (error?.code) throw new IpcError(error.code, error.message);
      throw error;
    }
    return persistAfterTabChange(appController, owner, changed);
  });
  invokeHandler(ipcMain, 'tabs:group-create', (event, payload) => {
    const owner = ownerFor(event);
    validateExactObject(payload, ['title', 'color', 'tabIds']);
    validateString(payload.title, 'group title', 80);
    validateString(payload.color, 'group color', 32);
    if (!['blue', 'purple', 'pink', 'red', 'orange', 'green'].includes(payload.color)) invalid('Unsupported group color');
    if (!Array.isArray(payload.tabIds) || payload.tabIds.length === 0 || payload.tabIds.length > 200) invalid('group tabIds must contain at least one tab');
    payload.tabIds.forEach((id) => requireOwnedTab(owner, id));
    if (payload.tabIds.some((id) => owner.tabs.getTab(id)?.pinned)) invalid('Pinned tabs cannot be added to a group');
    return persistAfterTabChange(appController, owner, owner.tabs.createGroup({ title: payload.title, color: payload.color, tabIds: payload.tabIds }));
  });
  invokeHandler(ipcMain, 'tabs:group-update', (event, payload) => {
    const owner = ownerFor(event);
    validateExactObject(payload, ['id', 'title', 'color', 'collapsed'], ['id']);
    validateId(payload.id, 'group id');
    if (payload.title !== undefined) validateString(payload.title, 'group title', 80);
    if (payload.color !== undefined) {
      validateString(payload.color, 'group color', 32);
      if (!['blue', 'purple', 'pink', 'red', 'orange', 'green'].includes(payload.color)) invalid('Unsupported group color');
    }
    if (payload.collapsed !== undefined && typeof payload.collapsed !== 'boolean') invalid('collapsed must be boolean');
    const patch = {};
    for (const key of ['title', 'color', 'collapsed']) if (payload[key] !== undefined) patch[key] = payload[key];
    return persistAfterTabChange(appController, owner, owner.tabs.updateGroup(payload.id, patch));
  });
  invokeHandler(ipcMain, 'tabs:group-collapse', (event, payload) => {
    const owner = ownerFor(event);
    validateExactObject(payload, ['id', 'collapsed']);
    validateId(payload.id, 'group id');
    if (typeof payload.collapsed !== 'boolean') invalid('collapsed must be boolean');
    return persistAfterTabChange(appController, owner, owner.tabs.setGroupCollapsed(payload.id, payload.collapsed));
  });
  invokeHandler(ipcMain, 'tabs:group-delete', (event, id) => {
    const owner = ownerFor(event);
    return persistAfterTabChange(appController, owner, owner.tabs.deleteGroup(requireId(id, 'group id')));
  });
  invokeHandler(ipcMain, 'tabs:restore-session', (event, payload) => {
    const owner = shellOwnerFor(event);
    const options = payload === undefined ? {} : validateExactObject(payload, ['allowMultiple', 'confirm'], []);
    if (options.allowMultiple !== undefined && typeof options.allowMultiple !== 'boolean') invalid('allowMultiple must be a boolean');
    if (options.confirm !== undefined && typeof options.confirm !== 'boolean') invalid('confirm must be a boolean');
    return restoreNormalSession(appController, owner, options);
  });
  invokeHandler(ipcMain, 'tabs:overview', (event, payload) => {
    const owner = shellOwnerFor(event);
    noPayload(payload);
    return { items: normalTabOverview(appController, owner) };
  });

  invokeHandler(ipcMain, 'favorites:toggle', (event, payload) => {
    noPayload(payload);
    const owner = shellOwnerFor(event);
    const current = owner.tabs.getActive();
    const result = appController.store.toggleFavorite({ url: current?.url, title: current?.title, favicon: current?.favicon, privateMode: owner.privateMode });
    if (!owner.privateMode) broadcastNormalState(appController);
    else owner.emitState?.();
    return result;
  });
  invokeHandler(ipcMain, 'bookmarks:add', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['title', 'url', 'parentId', 'index', 'confirmDuplicate'], []);
    if (payload.title !== undefined) validateString(payload.title, 'bookmark title', MAX_TITLE_LENGTH);
    if (payload.url !== undefined) validateString(payload.url, 'bookmark url');
    if (payload.parentId !== undefined && payload.parentId !== null) validateId(payload.parentId, 'bookmark parent id');
    if (payload.index !== undefined && (!Number.isInteger(payload.index) || payload.index < 0)) invalid('bookmark index must be a non-negative integer');
    if (payload.confirmDuplicate !== undefined && typeof payload.confirmDuplicate !== 'boolean') invalid('confirmDuplicate must be boolean');
    const current = owner.tabs.getActive?.();
    const result = appController.store.addBookmark?.({
      url: payload.url ?? current?.url,
      title: payload.title || current?.title || current?.url,
      favicon: current?.favicon,
      parentId: payload.parentId,
      index: payload.index,
      confirmDuplicate: payload.confirmDuplicate === true,
    }, { privateMode: owner.privateMode }) || false;
    if (!owner.privateMode) broadcastNormalState(appController);
    else owner.emitState?.();
    return result;
  });
  invokeHandler(ipcMain, 'favorites:remove', (event, url) => {
    const owner = shellOwnerFor(event);
    validateString(url, 'url');
    const result = appController.store.removeFavorite(url, { privateMode: owner.privateMode });
    if (!owner.privateMode) broadcastNormalState(appController);
    else owner.emitState?.();
    return result;
  });
  invokeHandler(ipcMain, 'favorites:remove-id', (event, id) => {
    const owner = shellOwnerFor(event);
    const payload = typeof id === 'string' ? { id, confirm: false } : validateExactObject(id, ['id', 'confirm'], ['id']);
    validateId(payload.id, 'bookmark id');
    if (payload.confirm !== undefined && typeof payload.confirm !== 'boolean') invalid('confirm must be boolean');
    const result = appController.store.removeBookmark?.(payload.id, { confirm: payload.confirm === true, privateMode: owner.privateMode }) || false;
    if (!owner.privateMode) broadcastNormalState(appController);
    else owner.emitState?.();
    return result;
  });
  invokeHandler(ipcMain, 'favorites:update', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['id', 'patch']);
    validateId(payload.id, 'bookmark id');
    validateExactObject(payload.patch, ['title', 'url', 'parentId', 'index', 'confirmDuplicate'], []);
    if (payload.patch.title !== undefined) validateString(payload.patch.title, 'bookmark title', MAX_TITLE_LENGTH);
    if (payload.patch.url !== undefined) validateString(payload.patch.url, 'bookmark url');
    if (payload.patch.parentId !== undefined && payload.patch.parentId !== null) validateId(payload.patch.parentId, 'bookmark parent id');
    if (payload.patch.index !== undefined && (!Number.isInteger(payload.patch.index) || payload.patch.index < 0)) invalid('bookmark index must be a non-negative integer');
    if (payload.patch.confirmDuplicate !== undefined && typeof payload.patch.confirmDuplicate !== 'boolean') invalid('confirmDuplicate must be boolean');
    const result = appController.store.updateBookmark?.(payload.id, payload.patch, { privateMode: owner.privateMode }) || false;
    if (!owner.privateMode) broadcastNormalState(appController);
    else owner.emitState?.();
    return result;
  });
  invokeHandler(ipcMain, 'favorites:create-folder', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['title', 'parentId'], ['title']);
    validateString(payload.title, 'folder title', MAX_TITLE_LENGTH);
    if (payload.parentId !== undefined && payload.parentId !== null) validateId(payload.parentId, 'folder parent id');
    const result = appController.store.createBookmarkFolder?.(payload, { privateMode: owner.privateMode }) || false;
    if (!owner.privateMode) broadcastNormalState(appController);
    else owner.emitState?.();
    return result;
  });
  invokeHandler(ipcMain, 'favorites:reorder', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['id', 'parentId', 'index', 'targetId'], ['id']);
    validateId(payload.id, 'bookmark id');
    if (payload.parentId !== undefined && payload.parentId !== null) validateId(payload.parentId, 'bookmark parent id');
    if (payload.targetId !== undefined && payload.targetId !== null) validateId(payload.targetId, 'bookmark target id');
    if (payload.index !== undefined && (!Number.isInteger(payload.index) || payload.index < 0)) invalid('bookmark index must be a non-negative integer');
    const result = appController.store.reorderBookmark?.(payload.id, payload, { privateMode: owner.privateMode }) || false;
    if (!owner.privateMode) broadcastNormalState(appController);
    else owner.emitState?.();
    return result;
  });
  invokeHandler(ipcMain, 'bookmarks:import', async (event, payload) => {
    const owner = shellOwnerFor(event);
    noPayload(payload);
    const dialog = require('electron').dialog;
    if (!dialog?.showOpenDialog) throw new IpcError('DIALOG_UNAVAILABLE', 'The bookmark file picker is unavailable.');
    const selection = await dialog.showOpenDialog(owner.browserWindow, {
      properties: ['openFile'],
      filters: [{ name: 'Bookmarks', extensions: ['html', 'htm'] }],
    });
    const selectedPath = selection?.canceled ? null : selection?.filePaths?.[0];
    if (!selectedPath) return { imported: false, count: 0 };
    if (typeof selectedPath !== 'string' || !path.isAbsolute(selectedPath)) throw new IpcError('INVALID_BOOKMARK_FILE', 'The selected bookmark file is invalid.');
    let source;
    try {
      const stats = fs.statSync(selectedPath);
      if (!stats.isFile() || stats.size > MAX_BOOKMARK_IMPORT_BYTES) throw new Error('too-large');
      source = fs.readFileSync(selectedPath, 'utf8');
    } catch (error) {
      if (error?.message === 'too-large') throw new IpcError('BOOKMARK_IMPORT_LIMIT', 'Bookmark import exceeds 10 MiB.');
      throw new IpcError('BOOKMARK_IMPORT_READ_FAILED', 'The selected bookmark file could not be read.');
    }
    if (Buffer.byteLength(source, 'utf8') > MAX_BOOKMARK_IMPORT_BYTES) throw new IpcError('BOOKMARK_IMPORT_LIMIT', 'Bookmark import exceeds 10 MiB.');
    try {
      const result = appController.store.importBookmarks(source);
      if (!owner.privateMode) broadcastNormalState(appController);
      else owner.emitState?.();
      return { imported: true, count: result.count, folder: { id: result.folder.id, title: result.folder.title } };
    } catch (error) {
      if (error?.code) throw new IpcError(error.code, error.message);
      throw error;
    }
  });
  invokeHandler(ipcMain, 'bookmarks:export', async (event, payload) => {
    const owner = shellOwnerFor(event);
    noPayload(payload);
    const dialog = require('electron').dialog;
    if (!dialog?.showSaveDialog) throw new IpcError('DIALOG_UNAVAILABLE', 'The bookmark save dialog is unavailable.');
    const selection = await dialog.showSaveDialog(owner.browserWindow, {
      defaultPath: 'chatgpt-bookmarks.html',
      filters: [{ name: 'Bookmarks', extensions: ['html'] }],
    });
    const selectedPath = selection?.canceled ? null : selection?.filePath;
    if (!selectedPath) return { exported: false, count: 0 };
    if (typeof selectedPath !== 'string' || !path.isAbsolute(selectedPath)) throw new IpcError('INVALID_BOOKMARK_FILE', 'The selected bookmark destination is invalid.');
    const html = appController.store.exportBookmarks();
    try {
      fs.writeFileSync(selectedPath, html, { encoding: 'utf8', mode: 0o600 });
    } catch {
      throw new IpcError('BOOKMARK_EXPORT_FAILED', 'The bookmark file could not be saved.');
    }
    let count = 0;
    for (const item of appController.store.listBookmarks()) if (item.type === 'bookmark') count += 1;
    return { exported: true, count };
  });
  invokeHandler(ipcMain, 'bookmarks:import-browser', async (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['browser'], ['browser']);
    validateString(payload.browser, 'browser', 16);
    const { readBrowserBookmarks } = require('./browser-import.js');
    const { exportNetscapeBookmarks } = require('./store.js');
    let nodes = null;
    let label = payload.browser;
    try {
      const result = readBrowserBookmarks(payload.browser);
      nodes = result.nodes;
      label = result.label;
    } catch (error) {
      if (error?.code) throw new IpcError(error.code, error.message);
      throw error;
    }
    if (!nodes.length) throw new IpcError('BOOKMARK_IMPORT_EMPTY', `未在${label}中找到书签。`);
    try {
      const result = appController.store.importBookmarks(exportNetscapeBookmarks(nodes), { name: `${label} 书签` });
      if (!owner.privateMode) broadcastNormalState(appController);
      else owner.emitState?.();
      return { imported: true, count: result.count, folder: { id: result.folder.id, title: result.folder.title } };
    } catch (error) {
      if (error?.code) throw new IpcError(error.code, error.message);
      throw error;
    }
  });
  invokeHandler(ipcMain, 'history:clear', (event, payload) => {
    const owner = shellOwnerFor(event);
    if (owner.privateMode) return false;
    const value = payload === undefined ? { range: 'all-time' } : validateExactObject(payload, ['range']);
    validateString(value.range, 'history range', 32);
    if (!['last-hour', 'last-24-hours', 'last-7-days', 'last-4-weeks', 'all-time'].includes(value.range)) invalid('Unsupported history clear range');
    const result = appController.store.clearHistory?.(value.range) ?? false;
    broadcastNormalState(appController);
    return result;
  });
  invokeHandler(ipcMain, 'browsing-data:clear', async (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['range', 'history', 'downloads', 'cookies', 'cache']);
    validateString(payload.range, 'history range', 32);
    if (!['last-hour', 'last-24-hours', 'last-7-days', 'last-4-weeks', 'all-time'].includes(payload.range)) invalid('Unsupported history clear range');
    for (const key of ['history', 'downloads', 'cookies', 'cache']) if (typeof payload[key] !== 'boolean') invalid(`${key} must be boolean`);
    if (payload.history && !owner.privateMode) appController.store.clearHistory?.(payload.range);
    if (payload.downloads) owner.downloads?.clearAll?.(owner.mode);
    const session = owner.session;
    if (payload.cookies && typeof session?.clearStorageData === 'function') {
      await session.clearStorageData({ storages: ['cookies', 'localstorage', 'indexeddb', 'serviceworkers', 'cachestorage'] });
    }
    if (payload.cache && typeof session?.clearCache === 'function') await session.clearCache();
    if (owner.privateMode) owner.emitState?.();
    else broadcastNormalState(appController);
    return true;
  });
  invokeHandler(ipcMain, 'cookies:list', async (event, payload) => {
    const owner = shellOwnerFor(event);
    noPayload(payload);
    const cookiesApi = owner.session?.cookies;
    const getter = cookiesApi?.get || cookiesApi?.getAll;
    if (typeof getter !== 'function') return [];
    const cookies = await getter.call(cookiesApi, {});
    return (Array.isArray(cookies) ? cookies : []).map((cookie) => {
      const name = typeof cookie?.name === 'string' ? cookie.name.slice(0, 256) : '';
      const value = typeof cookie?.value === 'string' ? cookie.value : '';
      const domain = typeof cookie?.domain === 'string' ? cookie.domain.slice(0, 512) : '';
      const path = typeof cookie?.path === 'string' && cookie.path.startsWith('/') ? cookie.path.slice(0, 512) : '/';
      const host = domain.replace(/^\./, '') || 'localhost';
      const protocol = cookie?.secure ? 'https:' : 'http:';
      return {
        name,
        domain,
        path,
        url: `${protocol}//${host}${path}`,
        bytes: Buffer.byteLength(name, 'utf8') + Buffer.byteLength(value, 'utf8'),
        secure: cookie?.secure === true,
        hostOnly: !domain.startsWith('.'),
        expirationDate: Number.isFinite(cookie?.expirationDate) ? cookie.expirationDate : null,
      };
    }).filter((cookie) => cookie.name && cookie.domain);
  });
  invokeHandler(ipcMain, 'cookies:remove', async (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['url', 'name']);
    validateString(payload.url, 'cookie url', MAX_URL_LENGTH);
    validateString(payload.name, 'cookie name', 256);
    if (!isHttpUrl(payload.url)) invalid('cookie url must use HTTP or HTTPS');
    const remove = owner.session?.cookies?.remove;
    if (typeof remove !== 'function') return false;
    await remove.call(owner.session.cookies, payload.url, payload.name);
    return true;
  });
  invokeHandler(ipcMain, 'history:remove', (event, payload) => {
    const owner = shellOwnerFor(event);
    if (owner.privateMode) return false;
    if (payload?.id !== undefined) {
      validateExactObject(payload, ['id']);
      validateId(payload.id, 'history id');
    } else {
      validateExactObject(payload, ['url', 'visitedAt']);
      validateString(payload.url, 'url');
      validateString(payload.visitedAt, 'visitedAt', 128);
    }
    const result = appController.store.removeHistory?.(payload) ?? false;
    broadcastNormalState(appController);
    return result;
  });
  invokeHandler(ipcMain, 'history:query', (event, payload) => {
    const owner = shellOwnerFor(event);
    if (owner.privateMode) return { items: [], groups: [] };
    const value = payload === undefined ? { query: '', groupBy: 'day', limit: 50000, timeZone: undefined } : validateExactObject(payload, ['query', 'groupBy', 'limit', 'timeZone'], []);
    if (value.query !== undefined) validateString(value.query, 'history query', 512);
    if (value.groupBy !== undefined) {
      validateString(value.groupBy, 'history grouping', 16);
      if (!['day', 'domain'].includes(value.groupBy)) invalid('Unsupported history grouping');
    }
    if (value.limit !== undefined && (!Number.isSafeInteger(value.limit) || value.limit < 1 || value.limit > 50000)) invalid('history limit is invalid');
    if (value.timeZone !== undefined) validateString(value.timeZone, 'history time zone', 128);
    const query = value.query || '';
    const items = appController.store.queryHistory?.(query, { limit: value.limit || 50000, timeZone: value.timeZone }) || [];
    const { historyGroup } = require('./store.js');
    return { items, groups: historyGroup(items, { groupBy: value.groupBy || 'day', timeZone: value.timeZone, sorted: true, clone: false }) };
  });
  invokeHandler(ipcMain, 'history:reopen', async (event, payload) => {
    const owner = shellOwnerFor(event);
    if (owner.privateMode) return false;
    validateExactObject(payload, ['id', 'kind']);
    validateId(payload.id, 'recent history id');
    validateString(payload.kind, 'recent history kind', 16);
    if (payload.kind === 'tab') return persistAfterTabChange(appController, owner, owner.restoreClosedTab?.(payload.id) || false);
    if (payload.kind === 'window') return appController.restoreRecentlyClosedWindow?.(payload.id) || false;
    invalid('Unsupported recent history kind');
  });
  invokeHandler(ipcMain, 'library:open', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['url', 'newTab']);
    validateString(payload.url, 'url');
    if (typeof payload.newTab !== 'boolean') invalid('newTab must be boolean');
    const result = payload.newTab ? owner.createTab(payload.url, true) : owner.navigate(payload.url);
    return persistAfterTabChange(appController, owner, result);
  });
  invokeHandler(ipcMain, 'shell:show-page', (event, page) => {
    const owner = shellOwnerFor(event);
    validateString(page, 'page', 32);
    if (!['home', 'favorites', 'history', 'downloads', 'settings', 'browser'].includes(page)) invalid('Unsupported local page');
    return owner.showPage(page);
  });
  invokeHandler(ipcMain, 'shell:set-overlay', (event, visible) => {
    const owner = shellOwnerFor(event);
    if (typeof visible !== 'boolean') invalid('overlay visibility must be boolean');
    return owner.setOverlayVisible(visible);
  });
  invokeHandler(ipcMain, 'context-menu', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['params', 'kind', 'label', 'items', 'bounds'], ['bounds']);
    let label;
    let items;
    if (payload.params !== undefined) {
      if (!payload.params || typeof payload.params !== 'object' || Array.isArray(payload.params)) invalid('Context parameters must be an object');
      let serializedSize;
      try { serializedSize = Buffer.byteLength(JSON.stringify(payload.params), 'utf8'); } catch { invalid('Context parameters must be serializable'); }
      if (serializedSize > MAX_CLIPBOARD_BYTES) invalid('Context parameters are too large');
      const params = normalizedContextParams(payload.params);
      const contextTabId = params.tabId || owner.tabs?.getActive?.()?.id || null;
      if (contextTabId) requireOwnedTab(owner, contextTabId);
      const model = buildContextMenuModel(params, {
        privateMode: owner.privateMode === true,
        tabId: contextTabId,
      });
      if (!model.items.length) return false;
      label = model.label;
      items = model.items;
    } else {
      validateExactObject(payload, ['kind', 'label', 'items', 'bounds']);
      validateString(payload.kind, 'context menu kind', 32);
      if (!CONTEXT_MENU_KINDS.has(payload.kind)) invalid('Unsupported context menu kind');
      validateString(payload.label, 'context menu label', 128);
      if (!Array.isArray(payload.items) || payload.items.length < 1 || payload.items.length > 20) invalid('Context menu items are invalid');
      items = payload.items.map((item) => {
        validateExactObject(item, ['label', 'action', 'payload', 'icon', 'disabled'], ['label', 'action', 'payload']);
        validateString(item.label, 'context menu item label', 128);
        validateString(item.action, 'context menu item action', 64);
        if (!CONTEXT_MENU_ACTIONS.has(item.action) || !CONTEXT_MENU_ACTIONS_BY_KIND[payload.kind].has(item.action)) invalid('Unsupported context menu action');
        if (!item.payload || typeof item.payload !== 'object' || Array.isArray(item.payload)) invalid('Context menu item payload must be an object');
        if (JSON.stringify(item.payload).length > MAX_CLIPBOARD_BYTES) invalid('Context menu item payload is too large');
        if (item.icon !== undefined) validateString(item.icon, 'context menu item icon', 64);
        if (item.disabled !== undefined && typeof item.disabled !== 'boolean') invalid('Context menu item disabled must be boolean');
        return item;
      });
      label = payload.label;
    }
    const bounds = validateContextMenuBounds(payload.bounds);
    return owner.overlay?.show({
      surfaceType: 'menu',
      payload: {
        contextMenu: true,
        label,
        panelWidth: 280,
        panelHeight: Math.min(360, Math.max(132, 48 + items.length * 40)),
        items,
      },
      bounds,
      invokingWebContents: owner.shellWebContents,
    }) || false;
  });
  invokeHandler(ipcMain, 'settings:get', (event, payload) => {
    const owner = shellOwnerFor(event);
    noPayload(payload);
    return { settings: appController.store.getSettings(), runtime: runtimeInfo(appController), permissions: owner.permissionManager?.listDecisions?.() || { origins: {}, pending: [] } };
  });
  invokeHandler(ipcMain, 'permissions:list', (event, payload) => {
    const owner = shellOwnerFor(event);
    noPayload(payload);
    return owner.permissionManager?.listDecisions?.() || { origins: appController.store.listPermissions?.() || {}, pending: [] };
  });
  invokeHandler(ipcMain, 'settings:update', async (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['section', 'key', 'value']);
    validateString(payload.section, 'settings section', 64);
    validateString(payload.key, 'setting key', 128);
    try {
      let settings = appController.store.updateSetting(payload.section, payload.key, payload.value, { privateMode: owner.privateMode });
      if (payload.section === 'sitePermissions') {
        const capability = { location: 'geolocation', displayCapture: 'display-capture', clipboardRead: 'clipboard-read' }[payload.key] || payload.key;
        owner.permissionManager?.setDefault?.(capability, payload.value);
      }
      if (payload.section === 'privacy' && ['proxyMode', 'proxyRules', 'proxyBypass'].includes(payload.key)) {
        const applied = await appController.sessionManager?.applyProxy?.().catch(() => false);
        if (!applied) throw new IpcError('PROXY_FAILED', '代理设置已保存，但未能生效：请检查代理规则格式。');
        settings = appController.store.getSettings();
      }
      broadcastSettings(appController, owner, payload.section, payload.key, settings);
      return { settings, section: payload.section, key: payload.key };
    } catch (error) {
      if (error?.code) throw new IpcError(error.code, error.message);
      throw error;
    }
  });
  // Connection routes: four presets layered on the existing proxy settings.
  const PROXY_ROUTES = {
    system: { proxyMode: 'system', proxyRules: '', proxyBypass: '' },
    direct: { proxyMode: 'direct', proxyRules: '', proxyBypass: '' },
    dove: { proxyMode: 'manual', proxyRules: 'http://127.0.0.1:17897', proxyBypass: 'localhost,127.0.0.1,<local>' },
    lisahost: { proxyMode: 'manual', proxyRules: 'http://127.0.0.1:28443', proxyBypass: 'localhost,127.0.0.1,<local>' },
  };
  const proxyRouteFor = (privacy) => {
    if (!privacy?.proxyMode || privacy.proxyMode === 'system') return 'system';
    if (privacy.proxyMode === 'direct') return 'direct';
    const rules = String(privacy.proxyRules || '');
    if (rules.includes('17897')) return 'dove';
    if (rules.includes('28443')) return 'lisahost';
    return 'custom';
  };
  invokeHandler(ipcMain, 'routes:get', (event, payload) => {
    noPayload(payload);
    const privacy = appController.store.getSettings()?.privacy || {};
    return { route: proxyRouteFor(privacy), proxyMode: privacy.proxyMode || 'system' };
  });
  invokeHandler(ipcMain, 'routes:set', async (event, payload) => {
    const owner = shellOwnerFor(event);
    validateString(payload, 'route', 32);
    const preset = PROXY_ROUTES[payload];
    if (!preset) throw new IpcError('INVALID_ROUTE', '未知的连接路由');
    for (const [key, value] of Object.entries(preset)) {
      appController.store.updateSetting('privacy', key, value, { privateMode: owner.privateMode });
    }
    const applied = await appController.sessionManager?.applyProxy?.().catch(() => false);
    if (!applied) throw new IpcError('PROXY_FAILED', '代理设置已保存，但未能生效');
    broadcastSettings(appController, owner, 'privacy', 'proxyMode', appController.store.getSettings());
    return { route: payload };
  });
  invokeHandler(ipcMain, 'settings:reset-section', (event, payload) => {    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['section']);
    validateString(payload.section, 'settings section', 64);
    try {
      const settings = appController.store.resetSettingsSection(payload.section, { privateMode: owner.privateMode });
      if (payload.section === 'sitePermissions') {
        const capabilityBySetting = {
          camera: 'camera',
          microphone: 'microphone',
          location: 'geolocation',
          displayCapture: 'display-capture',
          pointerLock: 'pointerLock',
          keyboardLock: 'keyboardLock',
          notifications: 'notifications',
          clipboardRead: 'clipboard-read',
        };
        for (const [key, capability] of Object.entries(capabilityBySetting)) {
          owner.permissionManager?.setDefault?.(capability, settings.sitePermissions[key]);
        }
      }
      broadcastSettings(appController, owner, payload.section, null, settings);
      return { settings, section: payload.section };
    } catch (error) {
      if (error?.code) throw new IpcError(error.code, error.message);
      throw error;
    }
  });
  invokeHandler(ipcMain, 'downloads:choose-folder', async (event, payload) => {
    const owner = shellOwnerFor(event);
    noPayload(payload);
    const dialog = require('electron').dialog;
    if (!dialog?.showOpenDialog) throw new IpcError('DIALOG_UNAVAILABLE', 'The folder picker is unavailable.');
    const result = await dialog.showOpenDialog(owner.browserWindow, { properties: ['openDirectory', 'createDirectory'] });
    const folder = result?.canceled ? null : result?.filePaths?.[0];
    if (!folder) return { folder: null, settings: appController.store.getSettings() };
    if (!path.isAbsolute(folder)) throw new IpcError('INVALID_DOWNLOAD_FOLDER', 'The selected download folder is invalid.');
    try {
      if (!fs.statSync(folder).isDirectory()) throw new Error('not-directory');
    } catch {
      throw new IpcError('INVALID_DOWNLOAD_FOLDER', 'The selected download folder is unavailable.');
    }
    const settings = appController.store.updateSetting('downloads', 'folder', folder, { privateMode: owner.privateMode });
    broadcastSettings(appController, owner, 'downloads', 'folder', settings);
    return { folder: path.normalize(folder), settings };
  });
  invokeHandler(ipcMain, 'settings:open-report', (event, payload) => {
    shellOwnerFor(event);
    validateExactObject(payload, ['reportId']);
    validateString(payload.reportId, 'report id', 64);
    if (payload.reportId !== 'reconstruction-report') invalid('Unknown trusted report');
    const reportPath = path.join(appController.app?.getAppPath?.() || process.cwd(), 'docs', 'reconstruction-report.md');
    if (!fs.existsSync(reportPath)) throw new IpcError('REPORT_NOT_FOUND', 'The reconstruction report is not included in this build.');
    let content;
    try { content = fs.readFileSync(reportPath, 'utf8').slice(0, 512 * 1024); }
    catch { throw new IpcError('REPORT_READ_FAILED', 'The reconstruction report could not be read.'); }
    return { opened: 'trusted', title: 'Reconstruction report', path: reportPath, content };
  });
  invokeHandler(ipcMain, 'downloads:action', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['id', 'action']);
    validateId(payload.id, 'download id');
    if (!['pause', 'resume', 'cancel'].includes(payload.action)) invalid('Unsupported download action');
    return owner.downloads?.action({ id: payload.id, action: payload.action, mode: owner.mode }) || false;
  });
  invokeHandler(ipcMain, 'downloads:retry', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['id']);
    validateId(payload.id, 'download id');
    return owner.downloads?.retry?.({ id: payload.id, mode: owner.mode }) || false;
  });
  invokeHandler(ipcMain, 'downloads:show', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['id']);
    validateId(payload.id, 'download id');
    return owner.downloads?.show({ id: payload.id, mode: owner.mode }) || false;
  });
  invokeHandler(ipcMain, 'downloads:open', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['id']);
    validateId(payload.id, 'download id');
    return owner.downloads?.open?.({ id: payload.id, mode: owner.mode }) || false;
  });
  invokeHandler(ipcMain, 'downloads:remove-record', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['id']);
    validateId(payload.id, 'download id');
    return owner.downloads?.removeRecord({ id: payload.id, mode: owner.mode }) || false;
  });
  invokeHandler(ipcMain, 'downloads:clear-completed', (event, payload) => {
    const owner = shellOwnerFor(event);
    noPayload(payload);
    return owner.downloads?.clearCompleted(owner.mode) || false;
  });

  invokeHandler(ipcMain, 'window:create', (event, payload) => {
    shellOwnerFor(event);
    noPayload(payload);
    const controller = appController.createWindow({ mode: 'normal' });
    persistNormalSession(appController);
    return controller.id;
  });
  invokeHandler(ipcMain, 'window:create-private', (event, payload) => {
    shellOwnerFor(event);
    noPayload(payload);
    return appController.createPrivateWindow().id;
  });
  invokeHandler(ipcMain, 'window:toggle-fullscreen', (event, payload) => { noPayload(payload); return shellOwnerFor(event).toggleFullscreen(); });
  invokeHandler(ipcMain, 'window:maximize', (event, payload) => { noPayload(payload); return shellOwnerFor(event).toggleMaximize(); });
  invokeHandler(ipcMain, 'window:tile', (event, payload) => { const owner = shellOwnerFor(event); validateExactObject(payload, ['placement']); validateString(payload.placement, 'placement', 16); if (!['left', 'right'].includes(payload.placement)) invalid('Unsupported window placement'); return owner.tile(payload.placement); });
  invokeHandler(ipcMain, 'window:focus-state', (event, state) => { const owner = shellOwnerFor(event); validateExactObject(state, ['active']); if (typeof state.active !== 'boolean') invalid('active must be boolean'); owner.active = state.active; owner.emitState?.(); return true; });
  invokeHandler(ipcMain, 'system:default-browser', (event, payload) => {
    shellOwnerFor(event);
    validateExactObject(payload, ['op'], ['op']);
    if (!['status', 'set'].includes(payload.op)) invalid('Unsupported default browser operation');
    const app = appController.app;
    if (!app || typeof app.isDefaultProtocolClient !== 'function') throw new IpcError('DEFAULT_BROWSER_UNAVAILABLE', 'Default browser status is unavailable.');
    // HTTP/HTTPS associations live under HKCU on Windows: user-level, no elevation.
    if (payload.op === 'set') {
      for (const protocol of ['http', 'https']) {
        try {
          app.setAsDefaultProtocolClient(protocol);
        } catch {
          throw new IpcError('DEFAULT_BROWSER_FAILED', 'ChatGPT could not register as the default browser.');
        }
      }
    }
    return { http: app.isDefaultProtocolClient('http'), https: app.isDefaultProtocolClient('https') };
  });
  invokeHandler(ipcMain, 'system:task-manager', (event, payload) => {
    const owner = shellOwnerFor(event);
    noPayload(payload);
    return appController.handleOverlayAction(owner, { action: 'task-manager', payload: {} });
  });

  invokeHandler(ipcMain, 'overlay:show', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['surfaceType', 'payload', 'bounds', 'options'], ['surfaceType']);
    validateString(payload.surfaceType, 'surfaceType', 64);
    if (payload.options !== undefined) {
      validateExactObject(payload.options, ['focus'], []);
      if (payload.options.focus !== undefined && typeof payload.options.focus !== 'boolean') invalid('overlay focus must be boolean');
    }
    if (payload.payload !== undefined && JSON.stringify(payload.payload).length > MAX_CLIPBOARD_BYTES) invalid('overlay payload is too large');
    let overlayPayload = payload.payload || {};
    if (payload.surfaceType === 'app-actions') {
      overlayPayload = { ...overlayPayload, items: appController.appMenuItems?.(owner) || [] };
    }
    const findOverlay = payload.surfaceType === 'sheet' && overlayPayload.find === true;
    if (findOverlay) {
      validateExactObject(overlayPayload, ['find', 'label', 'title', 'message', 'findText', 'matches', 'activeMatch', 'panelWidth', 'panelHeight']);
      validateString(overlayPayload.findText, 'find text', 256);
      for (const key of ['matches', 'activeMatch']) {
        if (!Number.isSafeInteger(overlayPayload[key]) || overlayPayload[key] < 0) invalid(`find ${key} must be a non-negative safe integer`);
      }
      for (const key of ['panelWidth', 'panelHeight']) {
        if (!Number.isSafeInteger(overlayPayload[key]) || overlayPayload[key] < 1) invalid(`find ${key} must be a positive safe integer`);
      }
      owner.setFindOverlayOpen?.(true);
    } else owner.setFindOverlayOpen?.(false);
    const result = owner.overlay?.show({ surfaceType: payload.surfaceType, payload: overlayPayload, bounds: payload.bounds || null, invokingWebContents: owner.shellWebContents, focus: payload.options?.focus });
    if (findOverlay && !result) owner.setFindOverlayOpen?.(false);
    return result;
  });
  invokeHandler(ipcMain, 'overlay:action', (event, payload) => {
    const owner = ownerFor(event);
    if (!owner.overlay?.ownsWebContents(event.sender)) throw new IpcError('UNTRUSTED_SENDER', 'Overlay action sender is not owned by this window');
    validateExactObject(payload, ['nonce', 'action', 'payload'], ['nonce', 'action']);
    validateString(payload.nonce, 'nonce', 128);
    validateString(payload.action, 'action', 64);
    if (['site-controls-reset-permissions', 'site-controls-reset-zoom', 'settings-site-permissions', 'display-capture-source', 'display-capture-cancel', 'find', 'find-stop', 'bookmark-save', 'bookmark-folder-save', 'bookmark-remove', 'bookmark-open', 'bookmark-open-manager'].includes(payload.action)) {
      const state = owner.overlay.getState?.() || {};
      if (!state.open || state.nonce !== payload.nonce) return { ok: false, code: 'STALE_OVERLAY_NONCE' };
      const actionPayload = payload.payload && typeof payload.payload === 'object' && !Array.isArray(payload.payload) ? payload.payload : {};
      if (payload.action === 'bookmark-open-manager') {
        validateExactObject(actionPayload, []);
        return { ok: true, result: owner.showPage?.('favorites') || false };
      }
      if (payload.action === 'bookmark-open') {
        validateExactObject(actionPayload, ['id', 'newTab']);
        validateId(actionPayload.id, 'bookmark id');
        if (typeof actionPayload.newTab !== 'boolean') invalid('newTab must be boolean');
        const bookmark = appController.store.bookmarkById?.(actionPayload.id);
        if (!bookmark || bookmark.type !== 'bookmark' || !bookmark.url) return { ok: false, code: 'BOOKMARK_NOT_FOUND' };
        const result = actionPayload.newTab ? owner.createTab(bookmark.url, true) : owner.navigate(bookmark.url);
        return Promise.resolve(result).then((value) => ({ ok: true, result: persistAfterTabChange(appController, owner, value) }));
      }
      if (payload.action === 'bookmark-folder-save') {
        validateExactObject(actionPayload, ['id', 'title', 'parentId']);
        validateString(actionPayload.title, 'bookmark folder title', MAX_TITLE_LENGTH);
        if (actionPayload.id !== null && actionPayload.id !== undefined) validateId(actionPayload.id, 'bookmark folder id');
        validateId(actionPayload.parentId, 'bookmark folder parent id');
        const result = actionPayload.id
          ? appController.store.updateBookmark(actionPayload.id, {
            title: actionPayload.title,
            parentId: actionPayload.parentId,
          }, { privateMode: owner.privateMode })
          : appController.store.createBookmarkFolder({
            title: actionPayload.title,
            parentId: actionPayload.parentId,
          }, { privateMode: owner.privateMode });
        if (result === false) return { ok: false, code: 'BOOKMARK_NOT_FOUND' };
        if (!owner.privateMode) broadcastNormalState(appController);
        else owner.emitState?.();
        return { ok: true, result };
      }
      if (payload.action === 'bookmark-save') {
        validateExactObject(actionPayload, ['id', 'title', 'url', 'parentId', 'confirmDuplicate'], ['title']);
        validateString(actionPayload.title, 'bookmark title', MAX_TITLE_LENGTH);
        if (actionPayload.id !== undefined && actionPayload.id !== null) validateId(actionPayload.id, 'bookmark id');
        if (actionPayload.url !== undefined) validateString(actionPayload.url, 'bookmark URL', 8192);
        if (actionPayload.parentId !== undefined && actionPayload.parentId !== null) validateId(actionPayload.parentId, 'bookmark parent id');
        if (actionPayload.confirmDuplicate !== undefined && typeof actionPayload.confirmDuplicate !== 'boolean') invalid('confirmDuplicate must be boolean');
        try {
          const current = owner.tabs?.getActive?.();
          const result = actionPayload.id
            ? appController.store.updateBookmark(actionPayload.id, {
              title: actionPayload.title,
              ...(actionPayload.url !== undefined ? { url: actionPayload.url } : {}),
              ...(actionPayload.parentId ? { parentId: actionPayload.parentId } : {}),
              confirmDuplicate: actionPayload.confirmDuplicate === true,
            }, { privateMode: owner.privateMode })
            : appController.store.addBookmark({
              url: actionPayload.url !== undefined ? actionPayload.url : current?.url,
              title: actionPayload.title,
              favicon: current?.favicon,
              parentId: actionPayload.parentId || 'root-bar',
              confirmDuplicate: actionPayload.confirmDuplicate === true,
            }, { privateMode: owner.privateMode });
          if (result?.requiresConfirmation) return { ok: false, code: 'BOOKMARK_DUPLICATE_CONFIRMATION_REQUIRED' };
          if (!owner.privateMode) broadcastNormalState(appController);
          else owner.emitState?.();
          return { ok: true, result };
        } catch (error) {
          if (error?.code) throw new IpcError(error.code, error.message);
          throw error;
        }
      }
      if (payload.action === 'bookmark-remove') {
        validateExactObject(actionPayload, ['id', 'confirm']);
        validateId(actionPayload.id, 'bookmark id');
        if (typeof actionPayload.confirm !== 'boolean') invalid('confirm must be boolean');
        const result = appController.store.removeBookmark(actionPayload.id, { confirm: actionPayload.confirm, privateMode: owner.privateMode });
        if (result?.requiresConfirmation) return { ok: false, code: 'BOOKMARK_CONFIRMATION_REQUIRED' };
        if (!owner.privateMode) broadcastNormalState(appController);
        else owner.emitState?.();
        return { ok: true, result };
      }
      if (payload.action === 'find') {
        validateExactObject(actionPayload, ['text', 'forward', 'findNext'], ['text']);
        validateString(actionPayload.text, 'find text', 256);
        if (actionPayload.forward !== undefined && typeof actionPayload.forward !== 'boolean') invalid('find forward must be boolean');
        if (actionPayload.findNext !== undefined && typeof actionPayload.findNext !== 'boolean') invalid('findNext must be boolean');
        return Promise.resolve(owner.tabs?.findInPageAndWait?.(actionPayload.text, {
          forward: actionPayload.forward !== false,
          findNext: actionPayload.findNext !== false,
        }) || false).then((result) => ({ ok: true, result }));
      }
      if (payload.action === 'find-stop') {
        validateExactObject(actionPayload, ['action']);
        validateString(actionPayload.action, 'find stop action', 32);
        if (actionPayload.action !== 'clearSelection') invalid('Find overlay only supports clearSelection');
        return { ok: true, result: owner.tabs?.stopFind?.('clearSelection') || false };
      }
      if (payload.action === 'site-controls-reset-permissions') {
        validateExactObject(actionPayload, ['origin']);
        validateString(actionPayload.origin, 'origin', MAX_URL_LENGTH);
        return { ok: true, result: owner.permissionManager?.resetOrigin?.(actionPayload.origin) || false };
      }
      if (payload.action === 'site-controls-reset-zoom') {
        validateExactObject(actionPayload, []);
        return { ok: true, result: owner.tabs?.zoomActive?.('reset') || false };
      }
      if (payload.action === 'settings-site-permissions') {
        validateExactObject(actionPayload, []);
        return { ok: true, result: owner.showPage?.('settings') || false };
      }
      if (payload.action === 'display-capture-cancel') {
        validateExactObject(actionPayload, ['id']);
        validateId(actionPayload.id, 'display capture request id');
        return { ok: true, result: owner.permissionManager?.cancelDisplayCapture?.(actionPayload.id, owner.id) || false };
      }
      validateExactObject(actionPayload, ['id', 'sourceId']);
      validateId(actionPayload.id, 'display capture request id');
      validateString(actionPayload.sourceId, 'display source id', 256);
      return { ok: true, result: owner.permissionManager?.respondDisplayCapture?.(actionPayload.id, actionPayload.sourceId, owner.id) || false };
    }
    return owner.overlay.handleAction(payload);
  });
  invokeHandler(ipcMain, 'overlay:dismiss', (event, payload) => {
    noPayload(payload);
    const owner = ownerFor(event);
    if (owner.findOverlayOpen) owner.tabs?.stopFind?.('clearSelection');
    return owner.overlay?.dismiss() || false;
  });
  invokeHandler(ipcMain, 'overlay:update-anchor', (event, bounds) => {
    const owner = shellOwnerFor(event);
    return owner.overlay?.updateAnchor?.(validateViewport(bounds)) || false;
  });
  invokeHandler(ipcMain, 'overlay:ready', (event, payload) => {
    noPayload(payload);
    const overlay = ownerFor(event).overlay;
    overlay?.sendState?.();
    return Boolean(overlay);
  });

  invokeHandler(ipcMain, 'permissions:respond', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['id', 'decision']);
    validateId(payload.id, 'permission request id');
    if (!['allow-once', 'allow-always', 'block'].includes(payload.decision)) invalid('Unsupported permission decision');
    return owner.permissionManager?.respond?.(payload.id, payload.decision, owner.id) || false;
  });
  invokeHandler(ipcMain, 'permissions:reset-origin', (event, origin) => { const owner = shellOwnerFor(event); validateString(origin, 'origin', MAX_URL_LENGTH); return owner.permissionManager?.resetOrigin?.(origin) || false; });
  invokeHandler(ipcMain, 'permissions:set-default', (event, payload) => { const owner = shellOwnerFor(event); validateExactObject(payload, ['capability', 'decision']); validateString(payload.capability, 'capability', 64); if (!['ask', 'allow-once', 'allow-always', 'block'].includes(payload.decision)) invalid('Unsupported permission decision'); owner.permissionManager?.setDefault?.(payload.capability, payload.decision); return true; });
  invokeHandler(ipcMain, 'permissions:set-origin', (event, payload) => {
    const owner = shellOwnerFor(event);
    validateExactObject(payload, ['origin', 'capability', 'decision']);
    validateString(payload.origin, 'origin', MAX_URL_LENGTH);
    validateString(payload.capability, 'capability', 64);
    if (!['allow-always', 'block', 'ask'].includes(payload.decision)) invalid('Unsupported origin permission decision');
    const capability = { location: 'geolocation' }[payload.capability] || payload.capability;
    return owner.permissionManager?.setDecision?.(payload.origin, capability, payload.decision) || false;
  });

  ipcMain.on('shell:viewport', (event, bounds) => {
    try {
      const owner = shellOwnerFor(event);
      owner.setViewport(validateViewport(bounds));
    } catch {
      // Send-only telemetry cannot reject a renderer promise; invalid reports are ignored.
    }
  });
  ipcMain.on('tabs:strip-rect', (event, bounds) => {
    try {
      const owner = shellOwnerFor(event);
      owner.setTabStripRect?.(validateTransferRect(bounds));
    } catch {
      // Send-only geometry telemetry fails closed and never mutates ownership.
    }
  });
  ipcMain.on('shell:surface-state', (event, state) => {
    try {
      const owner = shellOwnerFor(event);
      owner.setSurfaceState?.(validateSurfaceState(state));
    } catch {
      // Send-only surface telemetry fails closed without affecting the shell.
    }
  });
  for (const [channel, action] of [['window:minimize', 'minimize'], ['window:maximize', 'toggleMaximize'], ['window:close', 'close']]) {
    ipcMain.on(channel, (event, payload) => {
      try {
        noPayload(payload);
        const owner = shellOwnerFor(event);
        if (action === 'close' && !owner.privateMode) persistNormalSession(appController);
        owner[action]();
      } catch {
        // Send-only window commands fail closed without crashing the main process.
      }
    });
  }
  ipcMain.on('stealth:window-control', (event, command) => {
    try {
      const actionMap = { minimize: 'minimize', maximize: 'toggleMaximize', close: 'close' };
      const action = typeof command === 'string' ? actionMap[command] : null;
      if (!action) return;
      const owner = appController.resolveWebContents?.(event.sender);
      if (!owner || owner.closed || owner.stealthCoverView?.webContents !== event.sender) return;
      if (action === 'close' && !owner.privateMode) persistNormalSession(appController);
      owner[action]();
    } catch {
      // Fail closed on untrusted or torn-down stealth view senders.
    }
  });

}

function runtimeInfo(appController) {
  let manifest = runtimeManifestCache.get(appController);
  if (!manifest) {
    try {
      const manifestPath = path.join(appController.app?.getAppPath?.() || path.resolve(__dirname, '../..'), 'package.json');
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      manifest = {};
    }
    runtimeManifestCache.set(appController, manifest);
  }
  const appVersion = appController.app?.getVersion?.() || manifest.version || 'unknown';
  const load = appController.store?.lastLoad;
  return {
    electron: process.versions.electron || manifest?.build?.electronVersion || 'unknown',
    chromium: process.versions.chrome || 'unknown',
    node: process.versions.node || 'unknown',
    appVersion,
    build: process.env.GEMINI_BUILD_ID || manifest.buildId || manifest.build?.buildId || 'unknown',
    commit: process.env.GEMINI_COMMIT || manifest.commit || manifest.build?.commit || 'unknown',
    recoveryStatus: load?.corrupt
      ? 'A corrupt data file was quarantined and defaults are active.'
      : appController.store?.recoveryNotice?.message || 'Recovery manifest preserved; intentional source changes are recorded.',
    safeBrowsing: 'ChatGPT does not provide Safe Browsing or malware scanning.',
  };
}

function broadcastSettings(appController, owner, section, key, settings) {
  const controllers = ['appearance', 'downloads', 'privacy', 'sitePermissions'].includes(section)
    ? [...(appController.windows?.values?.() || [])]
    : [owner];
  for (const controller of controllers) {
    controller.applySettings?.(settings);
    controller.shellWebContents?.send?.('settings:changed', { settings, section, key });
    appController.emitState?.(controller);
  }
}

function dispatchTabFlag(owner, payload, property) {
  validateExactObject(payload, ['id', 'value']);
  requireOwnedTab(owner, payload.id);
  if (typeof payload.value !== 'boolean') invalid('Tab flag value must be boolean');
  if (property === 'pinned' && typeof owner.tabs.setPinned === 'function') return owner.tabs.setPinned(payload.id, payload.value);
  if (property === 'muted' && typeof owner.tabs.setMuted === 'function') return owner.tabs.setMuted(payload.id, payload.value);
  const tab = owner.tabs.getTab(payload.id);
  if (!tab) throw new IpcError('NOT_OWNER', 'The tab is not owned by this window');
  tab[property] = payload.value;
  owner.emitState?.();
  return true;
}

function requireId(value, name) {
  return validateId(value, name);
}

module.exports = {
  CONTEXT_MENU_ACTIONS,
  CONTEXT_MENU_ACTIONS_BY_KIND,
  CONTEXT_MENU_KINDS,
  IpcError,
  MAX_CLIPBOARD_BYTES,
  MAX_ID_LENGTH,
  MAX_TITLE_LENGTH,
  buildContextMenuModel,
  buildReaderHtml,
  escapeReaderHtml,
  handleContextAction,
  normalTabOverview,
  registerIpc,
  restoreNormalSession,
  runtimeInfo,
  normalizedContextParams,
  installBookmarkShortcutBridge,
  validateExactObject,
  validateId,
  validateSurfaceState,
  validateViewport,
};
