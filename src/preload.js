'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

const receive = (channel, cb) => {
  if (typeof cb !== 'function') throw new TypeError('IPC callback must be a function');
  const listener = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};
const invoke = (ch, ...a) => ipcRenderer.invoke(ch, ...a);
const send = (ch, ...a) => ipcRenderer.send(ch, ...a);

const bridge = {
  isMock: false,
  isOverlay: process.argv.includes('--gemini-overlay'),
  startsInStealth: process.argv.includes('--gemini-stealth-start'),
  nativeTitleBar: process.argv.includes('--gemini-native-titlebar'),
  getPathForFile: (file) => { try { return webUtils?.getPathForFile?.(file) || file?.path || ''; } catch { return file?.path || ''; } },

  // State & shell
  getState: () => invoke('app:get-state'),
  showPage: (page) => invoke('shell:show-page', page),
  setOverlay: (visible) => invoke('shell:set-overlay', visible),
  copyText: (text) => invoke('shell:copy-text', text),
  setWindowName: (name) => invoke('window:set-name', name),
  setSidePanel: (open, view) => invoke('side-panel:set', { open: Boolean(open), ...(view ? { view } : {}) }),
  reportViewport: (bounds) => send('shell:viewport', bounds),

  // Tabs & Navigation
  createTab: (url, opts) => invoke('tabs:create', typeof url === 'object' ? url : (opts ? { url, ...opts } : url)),
  duplicateTab: (id) => invoke('tabs:duplicate', id),
  activateTab: (id) => invoke('tabs:activate', id),
  closeTab: (id) => invoke('tabs:close', id),
  closeOtherTabs: (id) => invoke('tabs:close-others', id),
  closeTabsToRight: (id) => invoke('tabs:close-right', id),
  sleepTab: (id) => invoke('tabs:sleep', id),
  hibernateTab: (id) => invoke('tabs:sleep', id),
  pinTab: (id, value) => invoke('tabs:pin', { id, value }),
  muteTab: (id, value) => invoke('tabs:mute', { id, value }),
  reorderTab: (sourceId, targetId, position) => invoke('tabs:reorder', { sourceId, targetId, position }),
  restoreRecentlyClosed: (url) => invoke('tabs:restore-recently-closed', url),
  navigate: (input) => invoke('tabs:navigate', input),
  goBack: () => invoke('tabs:back'),
  goForward: () => invoke('tabs:forward'),
  goHistoryIndex: (idx) => invoke('tabs:go-history-index', idx),
  reload: (hard) => invoke('tabs:reload', Boolean(hard)),
  stop: () => invoke('tabs:stop'),
  print: () => invoke('tabs:print'),
  openDevTools: () => invoke('tabs:devtools'),
  zoom: (action) => invoke('tabs:zoom', action),
  findInPage: (text, opts = {}) => invoke('tabs:find', { text, forward: opts.forward !== false, findNext: Boolean(opts.findNext) }),
  stopFind: (action = 'clearSelection') => invoke('tabs:find-stop', action),
  setTabLayout: (layout) => invoke('tabs:set-layout', layout),

  // Split View & Groups
  setSplitView: (leftTabId, rightTabId, opts = {}) => invoke('tabs:split-set', leftTabId ? { leftTabId, rightTabId, ...opts } : null),
  closeSplitView: () => invoke('tabs:split-close'),
  createGroup: (payload) => invoke('tabs:group-create', payload),
  updateGroup: (id, patch) => invoke('tabs:group-update', { id, ...patch }),
  setGroupCollapsed: (id, collapsed) => invoke('tabs:group-collapse', { id, collapsed }),
  setTabGroup: (tabId, groupId) => invoke('tabs:group-assign', { tabId, groupId }),
  ungroup: (id) => invoke('tabs:group-delete', id),
  deleteGroup: (id) => invoke('tabs:group-delete', id),
  closeGroup: (id) => invoke('tabs:group-close', id),

  // Bookmarks & NTP
  toggleFavorite: () => invoke('favorites:toggle'),
  removeFavorite: (url) => invoke('favorites:remove', url),
  saveBookmark: (opts = {}) => invoke('bookmarks:add', opts),
  addBookmark: (opts = {}) => invoke('bookmarks:add', opts),
  updateBookmark: (id, patch) => invoke('favorites:update', { id, patch }),
  removeBookmark: (id, confirm = true) => invoke('favorites:remove-id', { id, confirm }),
  createBookmarkFolder: (title, parentId) => invoke('favorites:create-folder', { title, ...(parentId ? { parentId } : {}) }),
  renameBookmarkFolder: (id, title) => invoke('favorites:update', { id, patch: { title } }),
  removeBookmarkFolder: (id) => invoke('favorites:remove-id', { id, confirm: true }),
  reorderBookmark: (id, patch) => invoke('favorites:reorder', { id, patch }),
  importBookmarks: () => invoke('bookmarks:import'),
  importBrowserBookmarks: (browser) => invoke('bookmarks:import-browser', { browser }),
  importBrowserData: (opts = {}) => invoke('bookmarks:import-browser', { browser: opts.source || 'chrome' }),
  exportBookmarks: () => invoke('bookmarks:export'),
  addNtpTile: (tile) => invoke('ntp:add', tile),
  updateNtpTile: (oldUrl, tile) => invoke('ntp:update', { oldUrl, ...tile }),
  removeNtpTile: (url) => invoke('ntp:remove', url),

  // History, Cookies, Privacy
  queryHistory: (query = '', opts = {}) => invoke('history:query', { query, ...opts }),
  removeHistoryItem: (idOrUrl, visitedAt) => invoke('history:remove', visitedAt === undefined ? { id: idOrUrl } : { url: idOrUrl, visitedAt }),
  clearHistory: (range) => invoke('history:clear', range ? { range } : {}),
  reopenHistory: (id, kind) => invoke('history:reopen', { id, kind }),
  openHistoryItem: (url, newTab) => invoke('library:open', { url, newTab }),
  clearBrowsingData: (opts) => invoke('browsing-data:clear', opts),
  getCookies: () => invoke('cookies:list'),
  removeCookie: (url, name) => invoke('cookies:remove', { url, name }),
  toggleUblock: () => invoke('ublock:toggle'),
  purgeUblockFilters: () => invoke('ublock:purge'),

  // Settings, Startup, Shortcuts, Profile, Routes
  getSettings: () => invoke('settings:get'),
  updateSetting: (section, key, value) => invoke('settings:update', { section, key, value }),
  resetSettingsSection: (section) => invoke('settings:reset-section', section),
  resetAllSettings: () => invoke('settings:reset-section', 'all'),
  resetThemeDefaults: () => invoke('settings:reset-section', 'appearance'),
  resetToolbarDefaults: () => invoke('settings:reset-section', 'toolbar'),
  getRoute: () => invoke('routes:get'),
  setRoute: (route) => invoke('routes:set', route),
  addStartupPage: (url) => invoke('startup:add-page', url),
  removeStartupPage: (idx) => invoke('startup:remove-page', idx),
  useCurrentStartupPages: () => invoke('startup:use-current'),
  addShortcutBinding: (id, combo) => invoke('shortcuts:update', { op: 'add', id, combo }),
  removeShortcutBinding: (id, combo) => invoke('shortcuts:update', { op: 'remove', id, combo }),
  resetShortcut: (id) => invoke('shortcuts:update', { op: 'reset', id }),
  resetShortcuts: () => invoke('shortcuts:update', { op: 'reset-all' }),
  updateProfile: (id, patch) => invoke('profile:update', { id, ...patch }),

  // Downloads, Extensions, Passwords, Permissions, Files
  chooseDownloadFolder: () => invoke('downloads:choose-folder'),
  downloadAction: (id, action) => invoke('downloads:action', { id, action }),
  retryDownload: (id) => invoke('downloads:retry', id),
  showDownload: (id) => invoke('downloads:show', id),
  openDownload: (id) => invoke('downloads:open', id),
  removeDownloadRecord: (id) => invoke('downloads:remove-record', id),
  clearCompletedDownloads: () => invoke('downloads:clear-completed'),
  listExtensions: () => invoke('extensions:list'),
  manageExtension: (action, key) => invoke('extensions:manage', { action, ...(key ? { key } : {}) }),
  toggleExtension: (key) => invoke('extensions:manage', { action: 'toggle', key }),
  removeExtension: (key) => invoke('extensions:manage', { action: 'remove', key }),
  setDeveloperMode: (val) => invoke('extensions:dev-mode', Boolean(val)),
  listPasswords: () => invoke('passwords:list'),
  removePassword: (id) => invoke('passwords:remove', id),
  exportPasswords: () => invoke('passwords:export'),
  importPasswords: () => invoke('passwords:import'),
  passwordDecision: (token, save) => invoke('passwords:decision', { token, save }),
  getPermissions: () => invoke('permissions:list'),
  permissionResponse: (id, decision) => invoke('permissions:respond', { id, decision }),
  resetPermissionOrigin: (origin) => invoke('permissions:reset-origin', origin),
  setPermissionDefault: (capability, decision) => invoke('permissions:set-default', { capability, decision }),
  setPermissionOrigin: (origin, capability, decision) => invoke('permissions:set-origin', { origin, capability, decision }),
  openLocal: (kind) => invoke('files:open', kind),
  savePage: () => invoke('files:save-page'),

  // Windows & Overlay
  createWindow: () => invoke('window:create'),
  createPrivateWindow: () => invoke('window:create-private'),
  openNewWindow: ({ incognito = false } = {}) => invoke(incognito ? 'window:create-private' : 'window:create'),
  toggleFullscreen: () => invoke('window:toggle-fullscreen'),
  defaultBrowser: (op) => invoke('system:default-browser', op),
  showOverlay: (surfaceType, payload, bounds, options) => invoke('overlay:show', { surfaceType, payload, bounds, ...(options ? { options } : {}) }),
  overlayReady: () => invoke('overlay:ready'),
  contextMenu: (payload) => invoke('context-menu', payload),
  overlayAction: (nonce, action, payload) => invoke('overlay:action', { nonce, action, payload }),
  dismissOverlay: () => invoke('overlay:dismiss'),
  minimize: () => send('window:minimize'),
  maximize: () => send('window:maximize'),
  closeWindow: () => send('window:close'),

  // Push listeners
  onState: (cb) => receive('app:state', cb),
  onSettingsChanged: (cb) => receive('settings:changed', cb),
  onPermissionsChanged: (cb) => receive('permissions:changed', cb),
  onFocusAddress: (cb) => receive('shell:focus-address', cb),
  onFindShortcut: (cb) => receive('tabs:find-shortcut', cb),
  onBookmarkShortcut: (cb) => receive('tabs:bookmark-shortcut', cb),
  onBookmarkBarShortcut: (cb) => receive('tabs:bookmark-bar-shortcut', cb),
  onFileShortcut: (cb) => receive('files:shortcut', cb),
  onShortcut: (cb) => receive('shell:shortcut', cb),
  onMaximized: (cb) => receive('window:maximized', cb),
  onOverlayState: (cb) => receive('overlay:state', cb),
};

contextBridge.exposeInMainWorld('gemini', Object.freeze(bridge));
