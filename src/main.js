'use strict';

const { app, BrowserWindow, WebContentsView, ipcMain, session, shell, screen, safeStorage, dialog, nativeTheme, Tray, Menu, powerMonitor } = require('electron');
const { execFile, execFileSync, spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const { AppController } = require('./main/app-controller.js');
const { AtmosphereOverlay } = require('./main/atmosphere-overlay.js');
const { SessionManager, browserAcceptLanguages, browserUserAgent } = require('./main/session-manager.js');
const { Store } = require('./main/store.js');
const { CONTENT_CORNER_RADIUS } = require('./main/tab-controller.js');
const { titleBarOverlayOptions } = require('./main/window-controller.js');
const { registerIpc, runtimeInfo, restoreNormalSession } = require('./main/ipc.js');
const { normalizeNavigation } = require('./main/navigation.js');

const RUNTIME_APP_NAME = 'ChatGPT';
const DATA_APP_NAME = 'AppData';
const isHeadless = process.env.GEMINI_HEADLESS === '1';
const stealthEnabled = !isHeadless || process.env.GEMINI_STEALTH_TEST === '1';
const trayEnabled = !isHeadless || process.env.GEMINI_STEALTH_TEST === '1';
const stealthCoverUrl = process.env.GEMINI_STEALTH_URL || undefined;

let appController = null;
let normalDownloadManager = null;
let privateDownloadManager = null;
let appTray = null;
let secondInstancePending = false;
let defaultSessionCookieGuarded = false;
let preferDarkSurface = () => Boolean(nativeTheme?.shouldUseDarkColors);

// Disable Cast/SSDP/mDNS/WebRTC-UDP inbound listeners (prevents Windows Firewall UAC popup)
// & CalculateNativeWinOcclusion (prevents Windows Chromium from throttling/freezing the shell renderer when stealthCoverView covers it)
app.commandLine.appendSwitch(
  'disable-features',
  'MediaRouter,DialMediaRouteProvider,CastMediaRouteProvider,GlobalMediaControlsCastStartStop,WebRtcHideLocalIpsWithMdns,CalculateNativeWinOcclusion,SpareRendererForSitePerProcess,AutofillServerCommunication,OptimizationHints,Translate',
);
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp');
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
app.commandLine.appendSwitch('disk-cache-size', String(512 * 1024 * 1024));

const cliDebugPort = process.argv.find((a) => a.startsWith('--remote-debugging-port='))?.split('=')[1];
if (cliDebugPort || process.env.GEMINI_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', String(cliDebugPort || process.env.GEMINI_DEBUG_PORT));
}

app.setName(RUNTIME_APP_NAME);
app.userAgentFallback = browserUserAgent(app.userAgentFallback, process.versions.chrome);

const explicitUserData = app.commandLine?.getSwitchValue?.('user-data-dir')?.trim();
let userDataRoot = explicitUserData ? path.resolve(explicitUserData) : path.join(app.getPath('appData'), RUNTIME_APP_NAME);
if (!explicitUserData && !fs.existsSync(userDataRoot)) {
  for (const enc of ['U3VyZmV4', 'R2VtaW5paQ==']) {
    const legacy = path.join(app.getPath('appData'), Buffer.from(enc, 'base64').toString());
    if (!fs.existsSync(legacy)) continue;
    try { fs.renameSync(legacy, userDataRoot); } catch { userDataRoot = legacy; }
    break;
  }
}
app.setPath('userData', userDataRoot);
const dataRoot = path.join(userDataRoot, DATA_APP_NAME);

function readHardwareAccelerationPref() {
  try {
    const raw = fs.readFileSync(path.join(dataRoot, 'data.json'), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed?.settings?.system?.hardwareAcceleration === false) return false;
  } catch {}
  return true;
}

if (!readHardwareAccelerationPref()) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('enable-features', 'ParallelDownloading');
} else {
  if (process.platform === 'win32') app.commandLine.appendSwitch('use-angle', 'd3d11');
  app.commandLine.appendSwitch('enable-gpu-rasterization');
  app.commandLine.appendSwitch('enable-accelerated-video-decode');
  app.commandLine.appendSwitch('enable-accelerated-mjpeg-decode');
  app.commandLine.appendSwitch(
    'enable-features',
    'ParallelDownloading,CanvasOopRasterization,D3D11VideoDecoder,PlatformHEVCDecoderSupport,MediaFoundationD3D11VideoCapture',
  );
}

const STABILITY_LOG_MAX_BYTES = 256 * 1024;
function logStabilityEvent(kind, details = {}) {
  try {
    fs.mkdirSync(dataRoot, { recursive: true });
    const logPath = path.join(dataRoot, 'stability.log');
    try {
      const st = fs.statSync(logPath);
      if (st.size > STABILITY_LOG_MAX_BYTES) fs.truncateSync(logPath, 0);
    } catch {}
    const line = `${new Date().toISOString()} [${kind}] ${typeof details === 'string' ? details : JSON.stringify(details)}\n`;
    fs.appendFileSync(logPath, line, 'utf8');
  } catch {}
}

process.on('uncaughtException', (err) => {
  logStabilityEvent('uncaughtException', { message: err?.message || String(err), stack: err?.stack?.slice(0, 1200) || '' });
});
process.on('unhandledRejection', (reason) => {
  logStabilityEvent('unhandledRejection', { message: reason?.message || String(reason), stack: reason?.stack?.slice(0, 1200) || '' });
});

const hasSingleInstanceLock = app.requestSingleInstanceLock({ execPath: process.execPath });
const legacyDataRoot = path.join(app.getPath('appData'), Buffer.from('Z2VtaW5p', 'base64').toString());

function prepareDataRoot() {
  fs.mkdirSync(dataRoot, { recursive: true });
  if (!explicitUserData) {
    for (const [oldName, newName] of [['gemini-data.json', 'data.json'], ['passwords.enc', 'passwords.enc']]) {
      const tgt = path.join(dataRoot, newName), leg = path.join(legacyDataRoot, oldName);
      if (!fs.existsSync(tgt) && fs.existsSync(leg)) fs.copyFileSync(leg, tgt);
    }
    const extDir = path.join(dataRoot, 'extensions'), legExt = path.join(legacyDataRoot, 'extensions');
    if (!fs.existsSync(extDir) && fs.existsSync(legExt)) fs.cpSync(legExt, extDir, { recursive: true });
  }
  const partDir = path.join(userDataRoot, 'Partitions');
  const tgtPart = path.join(partDir, 'main'), legPart = path.join(partDir, Buffer.from('Z2VtaW5p', 'base64').toString());
  if (!fs.existsSync(tgtPart) && fs.existsSync(legPart)) {
    fs.mkdirSync(partDir, { recursive: true });
    try { fs.renameSync(legPart, tgtPart); } catch { try { fs.cpSync(legPart, tgtPart, { recursive: true }); } catch {} }
  }
}

const SECURE_PREFS = Object.freeze({ nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true });
const surfaceBg = ({ privateMode = false } = {}) => ((privateMode || preferDarkSurface()) ? '#111316' : '#eceef1');

const LIGHT_ICON_PATH = path.join(__dirname, 'assets/chatgpt.ico');
const DARK_ICON_PATH = path.join(__dirname, 'assets/chatgpt-dark.ico');
const BASE_APP_USER_MODEL_ID = 'com.chatgpt.browser';
const WM_SETTINGCHANGE = 0x001A;
let taskbarDark = null;
let taskbarProbeTimer = null;
let iconApplySeq = 0;
const taskbarRefreshTimers = new WeakMap();
let themeAumidsRegistered = false;

function themeAppUserModelId(dark = isTaskbarDark()) {
  return dark ? `${BASE_APP_USER_MODEL_ID}.dark` : `${BASE_APP_USER_MODEL_ID}.light`;
}

function parseSystemUsesLightTheme(output) {
  const m = String(output || '').match(/SystemUsesLightTheme\s+REG_DWORD\s+0x([0-9a-f]+)/i);
  return m ? parseInt(m[1], 16) === 0 : null;
}

function readTaskbarDarkSync() {
  if (process.platform !== 'win32' || isHeadless) return null;
  try {
    const out = execFileSync(
      'reg.exe',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', '/v', 'SystemUsesLightTheme'],
      { windowsHide: true, encoding: 'utf8', timeout: 500 },
    );
    return parseSystemUsesLightTheme(out);
  } catch { return null; }
}

function isTaskbarDark() {
  if (typeof taskbarDark !== 'boolean') {
    const synced = readTaskbarDarkSync();
    taskbarDark = typeof synced === 'boolean' ? synced : Boolean(nativeTheme?.shouldUseDarkColors);
  }
  return taskbarDark;
}

function appIconPath(dark = isTaskbarDark()) {
  return dark && fs.existsSync(DARK_ICON_PATH) ? DARK_ICON_PATH : LIGHT_ICON_PATH;
}

// Windows shell reads taskbar/AppUserModel icons by path and cannot read inside app.asar,
// so keep a real on-disk copy of the theme-appropriate icon for the shell to pick up.
function shellIconPath(dark = isTaskbarDark()) {
  const src = appIconPath(dark);
  try {
    const dir = path.join(dataRoot, 'icons');
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, path.basename(src));
    if (!fs.existsSync(dest) || fs.statSync(dest).size !== fs.statSync(src).size) fs.copyFileSync(src, dest);
    return dest;
  } catch { return src; }
}

function windowAppDetails(dark = isTaskbarDark()) {
  const relaunchExe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  return {
    appId: themeAppUserModelId(dark), relaunchDisplayName: RUNTIME_APP_NAME,
    relaunchCommand: `"${relaunchExe}"`,
    appIconPath: shellIconPath(dark), appIconIndex: 0,
  };
}

function getManagedTaskbarWindows() {
  const overlayWins = new Set();
  for (const c of appController?.windows?.values?.() || []) {
    if (c?.atmosphereOverlay?.window) overlayWins.add(c.atmosphereOverlay.window);
  }
  return (BrowserWindow.getAllWindows?.() || []).filter((bw) => bw && !bw.isDestroyed?.() && !overlayWins.has(bw));
}

function refreshTaskbarButton(bw) {
  if (process.platform !== 'win32' || isHeadless || !bw || bw.isDestroyed?.() || !bw.isVisible?.()) return;
  const prev = taskbarRefreshTimers.get(bw);
  if (prev) clearTimeout(prev);
  try { bw.setSkipTaskbar?.(true); } catch { return; }
  const timer = setTimeout(() => {
    taskbarRefreshTimers.delete(bw);
    try { if (!bw.isDestroyed?.()) bw.setSkipTaskbar?.(false); } catch {}
  }, 80);
  timer.unref?.();
  taskbarRefreshTimers.set(bw, timer);
}

function applyAppIcons(dark = isTaskbarDark(), { refreshButtons = true } = {}) {
  const seq = ++iconApplySeq;
  const icon = shellIconPath(dark);
  const details = windowAppDetails(dark);
  try { if (appTray && !appTray.isDestroyed?.()) appTray.setImage(icon); } catch {}
  try { if (appController?.popupManager) appController.popupManager.iconPath = icon; } catch {}
  const updateWindows = () => {
    if (seq !== iconApplySeq) return;
    try {
      for (const bw of getManagedTaskbarWindows()) {
        if (bw.isDestroyed?.()) continue;
        bw.setIcon?.(icon);
        bw.setAppDetails?.(details);
        if (refreshButtons) refreshTaskbarButton(bw);
      }
    } catch {}
  };
  if (process.platform === 'win32' && !isHeadless) {
    registerWindowsAppUserModelId(dark, updateWindows);
  } else {
    updateWindows();
  }
}

let lastTaskbarProbe = 0;
function refreshTaskbarIconTheme() {
  lastTaskbarProbe = Date.now();
  if (process.platform !== 'win32') {
    const next = Boolean(nativeTheme?.shouldUseDarkColors);
    if (next !== taskbarDark) { taskbarDark = next; applyAppIcons(next); }
    return;
  }
  try {
    execFile(
      'reg.exe',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', '/v', 'SystemUsesLightTheme'],
      { windowsHide: true, encoding: 'utf8', timeout: 1000 },
      (err, stdout) => {
        const parsed = err ? null : parseSystemUsesLightTheme(stdout);
        const next = typeof parsed === 'boolean' ? parsed : Boolean(nativeTheme?.shouldUseDarkColors);
        if (next !== taskbarDark) { taskbarDark = next; applyAppIcons(next); }
      },
    );
  } catch {}
}

function scheduleTaskbarIconProbe(delayMs = 150) {
  if (taskbarProbeTimer) clearTimeout(taskbarProbeTimer);
  taskbarProbeTimer = setTimeout(() => {
    taskbarProbeTimer = null;
    refreshTaskbarIconTheme();
  }, delayMs);
  taskbarProbeTimer.unref?.();
}

function ensureAppTray() {
  if (isHeadless || !trayEnabled || appTray) return appTray;
  try {
    appTray = new Tray(shellIconPath());
    appTray.setToolTip('ChatGPT');
    appTray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open ChatGPT', click: () => appController?.restoreFromTray?.() },
      { type: 'separator' },
      { label: 'Quit ChatGPT', click: () => { appController?.beginQuit?.(); app.quit(); } },
    ]));
    appTray.on('click', () => appController?.restoreFromTray?.());
    appTray.on('double-click', () => appController?.restoreFromTray?.());
  } catch { appTray = null; }
  return appTray;
}

function destroyAppTray() {
  try { if (appTray && !appTray.isDestroyed?.()) appTray.destroy(); } catch {}
  appTray = null;
}

function guardDefaultSessionCookies(defaultSession) {
  if (defaultSessionCookieGuarded || !defaultSession?.webRequest?.onHeadersReceived) return;
  defaultSessionCookieGuarded = true;
  defaultSession.webRequest.onHeadersReceived((details, callback) => {
    let called = false;
    const done = (res) => { if (!called) { called = true; try { callback(res); } catch {} } };
    try {
      const hdrs = details?.responseHeaders;
      if (hdrs && typeof hdrs === 'object') {
        let changed = false;
        const next = { ...hdrs };
        for (const k of Object.keys(next)) if (k.toLowerCase() === 'set-cookie') { delete next[k]; changed = true; }
        if (changed) return done({ responseHeaders: next });
      }
    } catch {}
    done({});
  });
}

function createBrowserWindow({ privateMode = false, deferShow = false, skipStealthStart = false } = {}) {
  const useNativeTitleBar = process.platform === 'win32';
  const startsInStealth = Boolean(stealthEnabled && !privateMode && !skipStealthStart);
  const additionalArguments = [];
  if (startsInStealth) additionalArguments.push('--gemini-stealth-start');
  if (useNativeTitleBar) additionalArguments.push('--gemini-native-titlebar');
  const window = new BrowserWindow({
    width: 1380, height: 900, minWidth: 440, minHeight: 160,
    ...(useNativeTitleBar
      ? { titleBarStyle: 'hidden', titleBarOverlay: titleBarOverlayOptions({ stealthCover: startsInStealth, dark: privateMode || preferDarkSurface(), active: true }) }
      : { frame: false }),
    show: false,
    backgroundColor: surfaceBg({ privateMode }),
    title: 'ChatGPT',
    icon: shellIconPath(),
    webPreferences: { ...SECURE_PREFS, spellcheck: false, preload: path.join(__dirname, 'preload.js'), ...(additionalArguments.length ? { additionalArguments } : {}) },
  });
  if (!isHeadless && !deferShow) {
    window.once('ready-to-show', () => { if (!window.isDestroyed()) window.show(); });
  }
  if (process.platform === 'win32') {
    try {
      window.setMenu?.(null);
      window.setAppDetails?.(windowAppDetails());
    } catch {}
    try {
      window.hookWindowMessage?.(WM_SETTINGCHANGE, () => scheduleTaskbarIconProbe(150));
    } catch {}
    window.on('show', () => {
      if (Date.now() - lastTaskbarProbe > 1000) refreshTaskbarIconTheme();
    });
  }
  return window;
}

const FONT_SIZE_PX = Object.freeze({ small: 14, medium: 16, large: 20, xlarge: 24 });
const DOH_SERVERS = Object.freeze({
  'Cloudflare (1.1.1.1)': 'https://cloudflare-dns.com/dns-query',
  'Google (8.8.8.8)': 'https://dns.google/dns-query',
  'Quad9 (9.9.9.9)': 'https://dns.quad9.net/dns-query',
  NextDNS: 'https://dns.nextdns.io',
});

function applySecureDnsPref(privacy = {}) {
  if (typeof app?.configureHostResolver !== 'function') return false;
  try {
    if (!privacy?.secureDns) {
      app.configureHostResolver({ secureDnsMode: 'off', secureDnsServers: [] });
      return true;
    }
    const provider = String(privacy.secureDnsProvider || 'OS default').trim();
    const server = DOH_SERVERS[provider] || (/^https:\/\/\S+/i.test(provider) ? provider : '');
    if (server) app.configureHostResolver({ secureDnsMode: 'secure', secureDnsServers: [server] });
    else app.configureHostResolver({ secureDnsMode: 'automatic', secureDnsServers: [] });
    return true;
  } catch { return false; }
}

function remoteFontWebPrefs() {
  try {
    const ap = appController?.store?.getSettingsRaw?.()?.appearance || {};
    const defaultFontSize = FONT_SIZE_PX[ap.fontSize] || 16;
    const minimumFontSize = Math.max(0, Math.min(36, Math.round(Number(ap.minFontSize) || 0)));
    return {
      defaultFontSize,
      minimumFontSize,
      defaultFontFamily: {
        standard: ap.fontSans || 'Inter',
        sansSerif: ap.fontSans || 'Inter',
        serif: ap.fontSerif || 'Times New Roman',
        monospace: ap.fontFixed || 'Consolas',
      },
    };
  } catch { return {}; }
}

function createRemoteView({ sessionPartition, privateMode = false, stealthCover = false }) {
  const view = new WebContentsView({
    webPreferences: {
      ...SECURE_PREFS,
      ...(stealthCover ? {} : remoteFontWebPrefs()),
      preload: path.join(__dirname, stealthCover ? 'stealth-preload.js' : 'password-preload.js'),
      plugins: true,
      partition: sessionPartition,
    },
  });
  view.setBackgroundColor?.(surfaceBg({ privateMode }));
  view.setBorderRadius?.(CONTENT_CORNER_RADIUS);
  appController?.sessionManager?.trackWebContents?.(view.webContents);
  return view;
}

function createOverlayView() {
  const view = new WebContentsView({
    webPreferences: { ...SECURE_PREFS, spellcheck: false, backgroundThrottling: true, preload: path.join(__dirname, 'preload.js'), additionalArguments: ['--gemini-overlay'] },
  });
  view.setBackgroundColor?.('#00000000');
  return view;
}

function buildControllers() {
  prepareDataRoot();
  const store = new Store({ filePath: path.join(dataRoot, 'data.json') });
  const loadResult = store.load();
  const syncNativeTheme = (theme) => {
    if (!nativeTheme) return;
    const next = theme === 'dark' || theme === 'light' ? theme : 'system';
    if (nativeTheme.themeSource !== next) nativeTheme.themeSource = next;
  };
  syncNativeTheme(store.getSettingsRaw()?.appearance?.theme);
  preferDarkSurface = () => {
    try {
      const theme = store.getSettingsRaw()?.appearance?.theme || 'system';
      return theme === 'dark' || (theme === 'system' && Boolean(nativeTheme?.shouldUseDarkColors));
    } catch { return Boolean(nativeTheme?.shouldUseDarkColors); }
  };

  // Lazy-require secondary managers after core boot objects exist
  const { DownloadManager } = require('./main/download-manager.js');
  const { PermissionManager } = require('./main/permission-manager.js');
  const { PopupManager } = require('./main/popup-manager.js');
  const { CertificateManager } = require('./main/certificate-manager.js');
  const { ExtensionManager } = require('./main/extension-manager.js');
  const { registerPasswordIpc } = require('./main/password-manager.js');

  const ownerResolver = (wc) => appController?.resolveWebContents(wc) || null;
  normalDownloadManager = new DownloadManager({
    store, downloadDirectory: app.getPath('downloads'), shellModule: shell, ownerResolver,
    onState: () => { for (const c of appController?.windows.values?.() || []) appController.emitState(c); },
  });

  guardDefaultSessionCookies(session?.defaultSession);
  const sessionManager = new SessionManager({
    sessionModule: session,
    userAgentProvider: () => browserUserAgent(app.userAgentFallback, process.versions.chrome),
    acceptLanguagesProvider: () => browserAcceptLanguages(app.getPreferredSystemLanguages?.()),
    proxySettingsProvider: () => store.getSettingsRaw()?.privacy || {},
    privacySettingsProvider: () => store.getSettingsRaw()?.privacy || {},
    languagesSettingsProvider: () => store.getSettingsRaw()?.languages || {},
    ublockEnabledProvider: () => store.data?.ublockEnabled !== false,
    onBlockedRequest: (wcId) => {
      store.incrementUblockBlocked();
      for (const c of appController?.windows.values?.() || []) {
        for (const t of c.tabs?.tabs?.values?.() || []) {
          if (t.view?.webContents?.id === wcId) { c.tabs.recordBlocked(wcId); break; }
        }
      }
    },
    createPermissionManager: ({ privateMode }) => {
      const pm = new PermissionManager({
        privateMode, store, ownerResolver,
        onState: (perms) => {
          for (const c of appController?.windows.values?.() || []) {
            if (c.permissionManager === pm) c.shellWebContents?.send?.('permissions:changed', perms);
          }
        },
      });
      return pm;
    },
    createDownloadManager: ({ privateMode }) => {
      if (!privateMode) return normalDownloadManager;
      privateDownloadManager ||= new DownloadManager({
        store, downloadDirectory: app.getPath('downloads'), shellModule: shell, ownerResolver,
        onState: () => { for (const c of appController?.windows.values?.() || []) if (c.privateMode) appController.emitState(c); },
      });
      return privateDownloadManager;
    },
  });

  appController = new AppController({
    app, store, sessionManager, createBrowserWindow, createRemoteView, createOverlayView,
    createAtmosphereOverlay: ({ parentWindow }) => new AtmosphereOverlay({
      parentWindow,
      BrowserWindow,
      preloadPath: path.join(__dirname, 'atmosphere-preload.js'),
      htmlPath: path.join(__dirname, 'renderer/atmosphere.html'),
      enabled: !isHeadless || process.env.GEMINI_ATMOSPHERE_TEST === '1',
    }),
    overlayUrl: path.join(__dirname, 'renderer/overlay.html'),
    normalizeUrl: (v) => appController?.extensions?.allows(v) ? v : normalizeNavigation(v, { searchEngine: store.getSettingsRaw()?.search?.defaultEngine || store.getSettingsRaw()?.search?.engine }),
    screenModule: screen,
    runtimeProvider: () => runtimeInfo(appController),
    downloadManagers: { normal: normalDownloadManager, private: null },
    stealthEnabled, stealthCoverUrl, trayEnabled,
    onTrayHide: () => ensureAppTray(),
    onExternalProtocol: (url) => { if (!isHeadless) try { Promise.resolve(shell.openExternal(url)).catch(() => {}); } catch {} },
    isDarkTheme: () => preferDarkSurface(),
    syncNativeTheme,
    onStabilityEvent: logStabilityEvent,
  });
  appController.applySecureDns = () => applySecureDnsPref(store.getSettingsRaw?.()?.privacy || {});
  appController.applySecureDns();
  appController.storeNotice = loadResult.notice || null;
  appController.setPopupManager(new PopupManager({
    iconPath: shellIconPath(),
    remotePreloadPath: path.join(__dirname, 'password-preload.js'),
    isDarkTheme: () => preferDarkSurface(),
    onPopupCreated: (popupWc, info) => {
      sessionManager.trackWebContents(popupWc, info?.url || '');
      if (process.platform === 'win32') {
        try { BrowserWindow.fromWebContents?.(popupWc)?.setAppDetails?.(windowAppDetails()); } catch {}
      }
    },
  }));
  appController.setCertificateManager(new CertificateManager());
  appController.extensions = new ExtensionManager({ appController, session: sessionManager.getNormalSession(), directory: path.join(dataRoot, 'extensions'), dialog, BrowserWindow });
  registerIpc({ ipcMain, appController });
  registerPasswordIpc({ ipcMain, appController, safeStorage, filePath: path.join(dataRoot, 'passwords.enc') });
  return appController;
}

function openStartupPages(controller, targetWindow) {
  const s = controller.store.getSettingsRaw?.() || {};
  const isPages = s.startup?.mode === 'specific' || s.general?.startup === 'pages';
  if (!isPages) return false;
  const pages = (s.startup?.pages?.length ? s.startup.pages : s.general?.startupPages || []).filter((u) => typeof u === 'string' && u.trim()).slice(0, 25);
  if (!pages.length) return false;
  let opened = false;
  pages.forEach((u, i) => { try { if (targetWindow.createTab(u, i === 0)) opened = true; } catch {} });
  return opened;
}

function parseCommandLineTargets(argv = [], cwd = process.cwd()) {
  const { pathToFileURL } = require('node:url');
  let appRoot = '';
  try { appRoot = path.resolve(app.getAppPath()).toLowerCase(); } catch {}
  const targets = [];
  for (const arg of (Array.isArray(argv) ? argv : []).slice(1)) {
    if (!arg || typeof arg !== 'string' || arg.startsWith('-')) continue;
    if (arg === '.' || /(?:main\.js|electron\.exe|Gemini\.exe|ChatGPT\.exe)$/i.test(arg)) continue;
    if (/^(?:https?|file):\/\//i.test(arg)) { targets.push(arg); continue; }
    try {
      const resolved = path.isAbsolute(arg) ? arg : path.resolve(cwd, arg);
      if (appRoot && resolved.toLowerCase() === appRoot) continue;
      if (fs.existsSync(resolved) && !fs.statSync(resolved).isDirectory()) targets.push(pathToFileURL(resolved).href);
    } catch {}
  }
  return targets;
}

function registerWindowsAppUserModelId(dark = isTaskbarDark(), onDone = null) {
  if (process.platform !== 'win32' || isHeadless) {
    onDone?.();
    return;
  }
  const iconUri = `${shellIconPath(dark)},0`;
  const entries = [
    ['HKCU\\Software\\Classes\\AppUserModelId\\com.chatgpt.browser', iconUri],
  ];
  if (!themeAumidsRegistered) {
    themeAumidsRegistered = true;
    entries.push(
      ['HKCU\\Software\\Classes\\AppUserModelId\\com.chatgpt.browser.light', `${shellIconPath(false)},0`],
      ['HKCU\\Software\\Classes\\AppUserModelId\\com.chatgpt.browser.dark', `${shellIconPath(true)},0`],
    );
  }
  let pending = entries.length * 2;
  let finished = false;
  const done = () => {
    pending -= 1;
    if (!finished && pending <= 0) {
      finished = true;
      onDone?.();
    }
  };
  for (const [regKey, uri] of entries) {
    for (const [name, value] of [['DisplayName', RUNTIME_APP_NAME], ['IconUri', uri]]) {
      try {
        execFile('reg.exe', ['add', regKey, '/v', name, '/t', 'REG_SZ', '/d', value, '/f'], { windowsHide: true }, done);
      } catch { done(); }
    }
  }
  if (typeof onDone === 'function') {
    const fallback = setTimeout(() => {
      if (!finished) { finished = true; onDone(); }
    }, 350);
    fallback.unref?.();
  }
}

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, cmdLine, cwd, extra) => {
    const targets = parseCommandLineTargets(cmdLine, cwd);
    const incoming = typeof extra?.execPath === 'string' ? extra.execPath.trim() : '';
    if (incoming && path.resolve(incoming).toLowerCase() !== path.resolve(process.execPath).toLowerCase() && fs.existsSync(incoming)) {
      try { app.releaseSingleInstanceLock(); } catch {}
      try { spawn(incoming, targets, { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch {}
      appController?.beginQuit?.();
      app.quit();
      return;
    }
    if (appController) {
      const targetWin = appController.getActiveWindow() || [...appController.windows.values()][0];
      if (targetWin && targets.length) targets.forEach((t, i) => targetWin.createTab(t, i === 0));
      appController.restoreFromTray();
    } else secondInstancePending = true;
  });

  app.whenReady().then(() => {
    if (process.platform !== 'darwin') {
      try { Menu.setApplicationMenu?.(null); } catch {}
    }
    app.userAgentFallback = browserUserAgent(app.userAgentFallback, process.versions.chrome);
    app.setAppUserModelId('com.chatgpt.browser');
    const controller = buildControllers();
    registerWindowsAppUserModelId(isTaskbarDark());
    nativeTheme?.on?.('updated', () => {
      controller.syncTitleBarOverlays?.();
      refreshTaskbarIconTheme();
    });
    // Toggling Windows mode (taskbar theme) does not always fire nativeTheme 'updated';
    // re-check when the user comes back to the app.
    app.on('browser-window-focus', () => {
      if (Date.now() - lastTaskbarProbe > 5000) refreshTaskbarIconTheme();
    });
    if (stealthEnabled && powerMonitor?.on) {
      powerMonitor.on('lock-screen', () => controller.enterStealthCoverAll?.('lock-screen'));
      powerMonitor.on('suspend', () => controller.enterStealthCoverAll?.('suspend'));
      powerMonitor.on('unlock-screen', () => controller.handleScreenUnlockAll?.('unlock-screen'));
      powerMonitor.on('resume', () => controller.handleScreenUnlockAll?.('resume'));
    }
    const gpuCrashTimestamps = [];
    app.on('child-process-gone', (_event, details = {}) => {
      if (details.reason === 'clean-exit') return;
      logStabilityEvent('child-process-gone', { type: details.type, reason: details.reason, exitCode: details.exitCode, serviceName: details.serviceName || '' });
      if (details.type === 'GPU') {
        const now = Date.now();
        gpuCrashTimestamps.push(now);
        while (gpuCrashTimestamps.length && now - gpuCrashTimestamps[0] > 30_000) gpuCrashTimestamps.shift();
        for (const c of controller.windows?.values?.() || []) {
          if (c.closed) continue;
          try { c.shellWebContents?.invalidate?.(); } catch {}
          try {
            if (!c.stealthCover) {
              c.tabs?.updateViewBounds?.(true);
              const split = c.tabs?.getActiveSplit?.();
              if (split) {
                split.left?.view?.webContents?.invalidate?.();
                split.right?.view?.webContents?.invalidate?.();
              } else {
                c.tabs?.getActive()?.view?.webContents?.invalidate?.();
              }
            }
          } catch {}
          try { if (c.stealthCover) { c.updateStealthCoverBounds?.(); c.stealthCoverView?.webContents?.invalidate?.(); } } catch {}
          if (gpuCrashTimestamps.length >= 3) {
            try { c.shellWebContents?.send?.('app:toast', 'GPU process restarted repeatedly — you can disable Hardware Acceleration in Settings → System.'); } catch {}
          }
        }
      }
    });
    app.on('certificate-error', (event, wc, url, error, cert, cb) => {
      try { controller.certificateManager?.handleError?.({ event, webContents: wc, url, error, certificate: cert, callback: cb, owner: controller.resolveWebContents(wc) }); }
      catch { try { event.preventDefault(); cb(false); } catch {} }
    });
    app.on('login', (event, wc, details, authInfo, cb) => {
      try {
        event.preventDefault();
        const owner = controller.resolveWebContents(wc);
        const isProxy = Boolean(authInfo?.isProxy);
        const tab = owner?.tabs?.getTabForWebContents?.(wc) || null;
        const isActiveTab = Boolean(owner?.tabs?.isActiveWebContents?.(wc));
        const sameMainOrigin = (() => {
          try {
            const navUrl = tab?.pendingNavUrl || tab?.url || wc?.getURL?.() || '';
            return Boolean(navUrl && details?.url && new URL(navUrl).origin === new URL(details.url).origin);
          } catch { return false; }
        })();
        if (isHeadless || !owner || owner.closed || owner.stealthCover || (!isProxy && (!isActiveTab || !sameMainOrigin)) || typeof controller.promptHttpAuth !== 'function') {
          cb?.();
          return;
        }
        controller.promptHttpAuth(owner, { webContents: wc, url: details?.url || '', authInfo, callback: cb });
      } catch { try { cb?.(); } catch {} }
    });

    const launchTargets = parseCommandLineTargets(process.argv);
    const firstWindow = controller.createWindow({ mode: 'normal', ensureInitialTab: false, deferShow: true });
    setImmediate(() => { ensureAppTray(); refreshTaskbarIconTheme(); });
    const openInitialTabs = (allowBlank = true) => {
      if (firstWindow.closed) return true;
      if (launchTargets.length) { launchTargets.forEach((t, i) => firstWindow.createTab(t, i === 0)); return true; }
      if (firstWindow.tabs.tabs.size) return true;
      if (openStartupPages(controller, firstWindow)) return true;
      if (restoreNormalSession(controller, firstWindow)?.restored && firstWindow.tabs.tabs.size) return true;
      if (allowBlank && !firstWindow.tabs.tabs.size) { firstWindow.createTab('', true); return true; }
      return false;
    };
    const waitExt = launchTargets.length === 0 && controller.extensions.hasEnabledNewTabOverrideSync();
    const proxyReady = controller.sessionManager?.whenNormalProxyReady?.(1500) || Promise.resolve(true);
    let opened = false;
    const tabsOpenedPromise = proxyReady.then(() => { if (!firstWindow.closed) opened = openInitialTabs(!waitExt); });
    controller.extensionsReady = Promise.all([proxyReady, controller.extensions.initialize().catch(() => { controller.extensions.records = []; })])
      .then(() => { if (!opened && !firstWindow.closed && !firstWindow.tabs.tabs.size) openInitialTabs(true); });

    // Reveal window immediately as soon as shell UI finishes loading (hard 180ms cap; no network wait!)
    if (!isHeadless) {
      Promise.race([
        firstWindow.shellReadyPromise || Promise.resolve(true),
        new Promise((r) => { const t = setTimeout(r, 180); t.unref?.(); }),
      ]).then(() => {
        if (!firstWindow.closed && !firstWindow.hiddenToTray && !firstWindow.browserWindow.isDestroyed?.()) {
          firstWindow.browserWindow.show();
          firstWindow.browserWindow.focus();
          firstWindow.atmosphereOverlay?.syncVisibility?.();
        }
      });
    }
    if (secondInstancePending) { secondInstancePending = false; controller.restoreFromTray(); }
    app.on('activate', () => controller.restoreFromTray());
  });
}

let quitStorageFlushed = false;
app.on('before-quit', (event) => {
  destroyAppTray();
  try { appController?.flush(); } catch {}
  if (quitStorageFlushed) return;
  const sessions = appController?.sessionManager?.getAllSessions?.() || [appController?.sessionManager?.normalSession, appController?.sessionManager?.privateSession].filter(Boolean);
  if (!sessions.length) return;
  quitStorageFlushed = true;
  event.preventDefault();
  const finish = () => { try { app.quit(); } catch {} };
  const coe = appController?.store?.getSettingsRaw?.()?.privacy?.clearOnExit || {};
  const ns = appController?.sessionManager?.normalSession;
  const clearTasks = [];
  if (ns && coe.cookies) clearTasks.push(Promise.resolve(ns.clearStorageData?.({ storages: ['cookies', 'localstorage', 'indexdb'] })).catch(() => {}));
  if (ns && coe.cache) clearTasks.push(Promise.resolve(ns.clearCache?.()).catch(() => {}));
  const runQuitWork = async () => {
    if (clearTasks.length) await Promise.all(clearTasks);
    await Promise.all(sessions.map((s) => Promise.resolve(s.flushStorageData?.()).catch(() => {})));
  };
  Promise.race([runQuitWork(), new Promise((r) => setTimeout(r, 1500))]).then(finish, finish);
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
