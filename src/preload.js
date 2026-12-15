'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');
const inv = (c, ...a) => ipcRenderer.invoke(c, ...a);
const snd = (c, ...a) => ipcRenderer.send(c, ...a);
const on = (c, cb) => { if (typeof cb !== 'function') throw new TypeError('IPC callback must be a function'); const l = (_e, p) => cb(p); ipcRenderer.on(c, l); return () => ipcRenderer.removeListener(c, l); };

const bridge = {
  isMock: false,
  isOverlay: process.argv.includes('--gemini-overlay'),
  startsInStealth: process.argv.includes('--gemini-stealth-start'),
  nativeTitleBar: process.argv.includes('--gemini-native-titlebar'),
  getPathForFile: (f) => { try { return webUtils?.getPathForFile?.(f) || f?.path || ''; } catch { return f?.path || ''; } },

  getState: () => inv('app:get-state'), showPage: (p) => inv('shell:show-page', p), setOverlay: (v) => inv('shell:set-overlay', v),
  copyText: (t) => inv('shell:copy-text', t), setWindowName: (n) => inv('window:set-name', n),
  setSidePanel: (open, view) => inv('side-panel:set', { open: Boolean(open), ...(view ? { view } : {}) }),
  reportViewport: (b) => snd('shell:viewport', b),
  preconnect: (u) => snd('shell:preconnect', u),

  createTab: (u, o) => inv('tabs:create', typeof u === 'object' ? u : (o ? { url: u, ...o } : u)),
  duplicateTab: (id) => inv('tabs:duplicate', id), activateTab: (id) => inv('tabs:activate', id),
  closeTab: (id) => inv('tabs:close', id), closeOtherTabs: (id) => inv('tabs:close-others', id),
  closeTabsToRight: (id) => inv('tabs:close-right', id), sleepTab: (id) => inv('tabs:sleep', id), hibernateTab: (id) => inv('tabs:sleep', id),
  pinTab: (id, value) => inv('tabs:pin', { id, value }), muteTab: (id, value) => inv('tabs:mute', { id, value }),
  reorderTab: (sourceId, targetId, position) => inv('tabs:reorder', { sourceId, targetId, position }),
  restoreRecentlyClosed: (u) => inv('tabs:restore-recently-closed', u), navigate: (i) => inv('tabs:navigate', i),
  goBack: () => inv('tabs:back'), goForward: () => inv('tabs:forward'), goHistoryIndex: (i) => inv('tabs:go-history-index', i),
  reload: (h) => inv('tabs:reload', Boolean(h)), stop: () => inv('tabs:stop'), print: () => inv('tabs:print'),
  openDevTools: () => inv('tabs:devtools'), zoom: (a) => inv('tabs:zoom', a),
  findInPage: (text, o = {}) => inv('tabs:find', { text, forward: o.forward !== false, findNext: Boolean(o.findNext) }),
  stopFind: (a = 'clearSelection') => inv('tabs:find-stop', a), setTabLayout: (l) => inv('tabs:set-layout', l),
  getTabPreview: (tabId) => inv('tabs:preview', tabId),

  setSplitView: (leftTabId, rightTabId, o = {}) => inv('tabs:split-set', leftTabId ? { leftTabId, rightTabId, ...o } : null),
  closeSplitView: () => inv('tabs:split-close'), createGroup: (p) => inv('tabs:group-create', p),
  updateGroup: (id, p) => inv('tabs:group-update', { id, ...p }), setGroupCollapsed: (id, collapsed) => inv('tabs:group-collapse', { id, collapsed }),
  setTabGroup: (tabId, groupId) => inv('tabs:group-assign', { tabId, groupId }), setTabContainer: (tabId, containerId) => inv('tabs:set-container', { tabId, containerId }), ungroup: (id) => inv('tabs:group-delete', id),
  addContainer: (c) => inv('containers:add', c), updateContainer: (id, patch) => inv('containers:update', { id, patch }), removeContainer: (id) => inv('containers:remove', id),
  deleteGroup: (id) => inv('tabs:group-delete', id), closeGroup: (id) => inv('tabs:group-close', id),

  toggleFavorite: () => inv('favorites:toggle'), removeFavorite: (u) => inv('favorites:remove', u),
  saveBookmark: (o = {}) => inv('bookmarks:add', o), addBookmark: (o = {}) => inv('bookmarks:add', o),
  updateBookmark: (id, patch) => inv('favorites:update', { id, patch }), removeBookmark: (id, confirm = true) => inv('favorites:remove-id', { id, confirm }),
  createBookmarkFolder: (title, parentId) => inv('favorites:create-folder', { title, ...(parentId ? { parentId } : {}) }),
  renameBookmarkFolder: (id, title) => inv('favorites:update', { id, patch: { title } }), removeBookmarkFolder: (id) => inv('favorites:remove-id', { id, confirm: true }),
  reorderBookmark: (id, patch) => inv('favorites:reorder', { id, patch }), importBookmarks: () => inv('bookmarks:import'),
  importBrowserBookmarks: (browser) => inv('bookmarks:import-browser', { browser }), importBrowserData: (o = {}) => inv('bookmarks:import-browser', { browser: o.source || 'chrome' }),
  exportBookmarks: () => inv('bookmarks:export'), addNtpTile: (t) => inv('ntp:add', t),
  updateNtpTile: (oldUrl, t) => inv('ntp:update', { oldUrl, ...t }), removeNtpTile: (u) => inv('ntp:remove', u),

  queryHistory: (query = '', o = {}) => inv('history:query', { query, ...o }),
  removeHistoryItem: (idOrUrl, visitedAt) => inv('history:remove', visitedAt === undefined ? { id: idOrUrl } : { url: idOrUrl, visitedAt }),
  clearHistory: (range) => inv('history:clear', range ? { range } : {}), reopenHistory: (id, kind) => inv('history:reopen', { id, kind }),
  openHistoryItem: (url, newTab) => inv('library:open', { url, newTab }), clearBrowsingData: (o) => inv('browsing-data:clear', o),
  getCookies: () => inv('cookies:list'), removeCookie: (url, name) => inv('cookies:remove', { url, name }),
  toggleUblock: () => inv('ublock:toggle'), purgeUblockFilters: () => inv('ublock:purge'),

  getSettings: () => inv('settings:get'), updateSetting: (section, key, value) => inv('settings:update', { section, key, value }),
  resetSettingsSection: (s) => inv('settings:reset-section', s), resetAllSettings: () => inv('settings:reset-section', 'all'),
  resetThemeDefaults: () => inv('settings:reset-section', 'appearance'), resetToolbarDefaults: () => inv('settings:reset-section', 'toolbar'),
  getRoute: () => inv('routes:get'), setRoute: (r) => inv('routes:set', r),
  addStartupPage: (u) => inv('startup:add-page', u), removeStartupPage: (i) => inv('startup:remove-page', i), useCurrentStartupPages: () => inv('startup:use-current'),
  addShortcutBinding: (id, combo) => inv('shortcuts:update', { op: 'add', id, combo }), removeShortcutBinding: (id, combo) => inv('shortcuts:update', { op: 'remove', id, combo }),
  resetShortcut: (id) => inv('shortcuts:update', { op: 'reset', id }), resetShortcuts: () => inv('shortcuts:update', { op: 'reset-all' }),
  updateProfile: (id, patch) => inv('profile:update', { id, ...patch }),
  addProfile: (p) => inv('profile:add', p), switchProfile: (id) => inv('profile:switch', id), removeProfile: (id) => inv('profile:remove', id),
  addNoiseException: (origin) => inv('privacy:noise-exception', { origin, remove: false }),
  removeNoiseException: (origin) => inv('privacy:noise-exception', { origin, remove: true }),
  addDownload: (p) => inv('downloads:add-local', p),
  addExtension: () => inv('extensions:manage', { action: 'import-directory' }),

  chooseDownloadFolder: () => inv('downloads:choose-folder'), downloadAction: (id, action) => inv('downloads:action', { id, action }),
  retryDownload: (id) => inv('downloads:retry', id), showDownload: (id) => inv('downloads:show', id), openDownload: (id) => inv('downloads:open', id),
  removeDownloadRecord: (id) => inv('downloads:remove-record', id), clearCompletedDownloads: () => inv('downloads:clear-completed'),
  listExtensions: () => inv('extensions:list'), manageExtension: (action, key) => inv('extensions:manage', { action, ...(key ? { key } : {}) }),
  toggleExtension: (key) => inv('extensions:manage', { action: 'toggle', key }), removeExtension: (key) => inv('extensions:manage', { action: 'remove', key }),
  setDeveloperMode: (v) => inv('extensions:dev-mode', Boolean(v)),
  listPasswords: () => inv('passwords:list'), removePassword: (id) => inv('passwords:remove', id),
  exportPasswords: () => inv('passwords:export'), importPasswords: () => inv('passwords:import'),
  passwordDecision: (token, save) => inv('passwords:decision', { token, save }),
  getPermissions: () => inv('permissions:list'), permissionResponse: (id, decision) => inv('permissions:respond', { id, decision }),
  resetPermissionOrigin: (o) => inv('permissions:reset-origin', o), setPermissionDefault: (capability, decision) => inv('permissions:set-default', { capability, decision }),
  setPermissionOrigin: (origin, capability, decision) => inv('permissions:set-origin', { origin, capability, decision }),
  openLocal: (k) => inv('files:open', k), savePage: () => inv('files:save-page'),

  createWindow: () => inv('window:create'), createPrivateWindow: () => inv('window:create-private'),
  openNewWindow: ({ incognito = false } = {}) => inv(incognito ? 'window:create-private' : 'window:create'),
  toggleFullscreen: () => inv('window:toggle-fullscreen'), defaultBrowser: (op) => inv('system:default-browser', op),
  showOverlay: (surfaceType, payload, bounds, options) => inv('overlay:show', { surfaceType, payload, bounds, ...(options ? { options } : {}) }),
  overlayReady: () => inv('overlay:ready'), contextMenu: (p) => inv('context-menu', p),
  overlayAction: (nonce, action, payload) => inv('overlay:action', { nonce, action, payload }), dismissOverlay: () => inv('overlay:dismiss'),
  minimize: () => snd('window:minimize'), maximize: () => snd('window:maximize'), closeWindow: () => snd('window:close'),

  onState: (cb) => on('app:state', cb), onSettingsChanged: (cb) => on('settings:changed', cb), onPermissionsChanged: (cb) => on('permissions:changed', cb),
  onFocusAddress: (cb) => on('shell:focus-address', cb), onFindShortcut: (cb) => on('tabs:find-shortcut', cb),
  onBookmarkShortcut: (cb) => on('tabs:bookmark-shortcut', cb), onBookmarkBarShortcut: (cb) => on('tabs:bookmark-bar-shortcut', cb),
  onFileShortcut: (cb) => on('files:shortcut', cb), onShortcut: (cb) => on('shell:shortcut', cb),
  onMaximized: (cb) => on('window:maximized', cb), onOverlayState: (cb) => on('overlay:state', cb),
  onOverlayMirrorEvent: (cb) => on('overlay:mirror-event', cb), onOverlayMirrorDismiss: (cb) => on('overlay:mirror-dismiss', cb),
  onToast: (cb) => on('app:toast', cb),
};

contextBridge.exposeInMainWorld('gemini', Object.freeze(bridge));
