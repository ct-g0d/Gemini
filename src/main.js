const { app, BrowserWindow, WebContentsView, ipcMain, session, shell, screen, safeStorage, dialog, nativeTheme, Tray, Menu, powerMonitor } = require('electron');
const { execFile, spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const { AppController } = require('./main/app-controller.js');
const { CertificateManager } = require('./main/certificate-manager.js');
const { DownloadManager } = require('./main/download-manager.js');
const { PermissionManager } = require('./main/permission-manager.js');
const { PopupManager } = require('./main/popup-manager.js');
const { SessionManager, browserAcceptLanguages, browserUserAgent } = require('./main/session-manager.js');
const { Store } = require('./main/store.js');
const { CONTENT_CORNER_RADIUS } = require('./main/tab-controller.js');
const { titleBarOverlayOptions } = require('./main/window-controller.js');
const { registerIpc, runtimeInfo, restoreNormalSession } = require('./main/ipc.js');
const { normalizeNavigation } = require('./main/navigation.js');
const { registerPasswordIpc } = require('./main/password-manager.js');
const { ExtensionManager } = require('./main/extension-manager.js');

let appController = null;
let normalDownloadManager = null;
let privateDownloadManager = null;
let appTray = null;

const isHeadless = process.env.GEMINI_HEADLESS === '1';
const stealthEnabled = !isHeadless || process.env.GEMINI_STEALTH_TEST === '1';
const trayEnabled = !isHeadless || process.env.GEMINI_STEALTH_TEST === '1';
const stealthCoverUrl = process.env.GEMINI_STEALTH_URL || undefined;

function ensureAppTray() {
  if (isHeadless || !trayEnabled || appTray) return appTray;
  try {
    appTray = new Tray(path.join(__dirname, 'assets/chatgpt.ico'));
    appTray.setToolTip('ChatGPT');
    appTray.setContextMenu(Menu.buildFromTemplate([
      {
        label: 'Open ChatGPT',
        click: () => appController?.restoreFromTray?.(),
      },
      { type: 'separator' },
      {
        label: 'Quit ChatGPT',
        click: () => {
          appController?.beginQuit?.();
          app.quit();
        },
      },
    ]));
    appTray.on('click', () => appController?.restoreFromTray?.());
    appTray.on('double-click', () => appController?.restoreFromTray?.());
  } catch {
    appTray = null;
  }
  return appTray;
}

function destroyAppTray() {
  if (!appTray) return;
  try {
    if (!appTray.isDestroyed?.()) appTray.destroy();
  } catch {}
  appTray = null;
}

// Cast/SSDP discovery opens inbound multicast sockets, which is what makes
// Windows raise the firewall prompt for an unsigned portable app. Nothing in
// ChatGPT uses Cast, so the whole subsystem stays off. Must run before ready.
app.commandLine.appendSwitch('disable-features', 'MediaRouter');
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
app.commandLine.appendSwitch('enable-features', 'SpareRendererForSitePerProcess,ParallelDownloading');

// GPU raster/zero-copy are left to Chromium's per-GPU defaults: forcing them
// on Windows causes flicker, stale frames and GPU process crashes on some drivers.

// Expose Chrome DevTools Protocol port only when explicitly requested via CLI or env
const cliDebugPort = process.argv.find((arg) => arg.startsWith('--remote-debugging-port='))?.split('=')[1];
const debugPort = cliDebugPort || process.env.GEMINI_DEBUG_PORT;
if (debugPort) {
  app.commandLine.appendSwitch('remote-debugging-port', String(debugPort));
}

let preferDarkSurface = () => Boolean(nativeTheme?.shouldUseDarkColors);

function defaultSurfaceBackground({ privateMode = false } = {}) {
  return (privateMode || preferDarkSurface()) ? '#202124' : '#ffffff';
}

let defaultSessionCookieGuarded = false;
function guardDefaultSessionCookies(defaultSession) {
  if (defaultSessionCookieGuarded || !defaultSession?.webRequest?.onHeadersReceived) return;
  defaultSessionCookieGuarded = true;
  defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = details?.responseHeaders;
    if (responseHeaders && typeof responseHeaders === 'object') {
      const next = { ...responseHeaders };
      let changed = false;
      for (const key of Object.keys(next)) {
        if (key.toLowerCase() === 'set-cookie') {
          delete next[key];
          changed = true;
        }
      }
      if (changed) return callback({ responseHeaders: next });
    }
    return callback({});
  });
}

function createBrowserWindow({ privateMode = false } = {}) {
  const useNativeTitleBar = process.platform === 'win32';
  const startsInStealth = Boolean(stealthEnabled && !privateMode);
  const additionalArguments = [];
  if (startsInStealth) additionalArguments.push('--gemini-stealth-start');
  if (useNativeTitleBar) additionalArguments.push('--gemini-native-titlebar');
  const window = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 440,
    minHeight: 160,
    ...(useNativeTitleBar
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: titleBarOverlayOptions({
            stealthCover: startsInStealth,
            dark: privateMode || preferDarkSurface(),
            active: true,
          }),
        }
      : { frame: false }),
    ...(process.env.GEMINI_HEADLESS === '1' ? { show: false } : {}),
    backgroundColor: defaultSurfaceBackground({ privateMode }),
    title: 'ChatGPT',
    icon: path.join(__dirname, 'assets/chatgpt.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      ...(additionalArguments.length ? { additionalArguments } : {}),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });
  if (process.platform === 'win32') {
    const relaunchExe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    const iconPath = app.isPackaged
      ? relaunchExe
      : path.join(__dirname, 'assets/chatgpt.ico');
    try {
      window.setAppDetails?.({
        appId: 'com.chatgpt.browser',
        relaunchDisplayName: RUNTIME_APP_NAME,
        relaunchCommand: `"${relaunchExe}"`,
        appIconPath: iconPath,
        appIconIndex: 0,
      });
    } catch {}
  }
  return window;
}

function createRemoteView({ sessionPartition, privateMode = false, stealthCover = false }) {
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, stealthCover ? 'stealth-preload.js' : 'password-preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      plugins: true,
      partition: sessionPartition,
    },
  });
  view.setBackgroundColor?.(defaultSurfaceBackground({ privateMode }));
  view.setBorderRadius?.(CONTENT_CORNER_RADIUS);
  if (!stealthCover) {
    appController?.sessionManager?.trackWebContents?.(view.webContents);
  }
  return view;
}

function createOverlayView() {
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: ['--gemini-overlay'],
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });
  view.setBackgroundColor?.('#00000000');
  return view;
}

function buildControllers() {
  prepareDataRoot();
  const store = new Store({ filePath: path.join(dataRoot, 'data.json') });
  const loadResult = store.load();
  preferDarkSurface = () => {
    try {
      const theme = (store.getSettingsRaw?.() || store.getSettings?.())?.appearance?.theme || 'system';
      return theme === 'dark' || (theme === 'system' && Boolean(nativeTheme?.shouldUseDarkColors));
    } catch {
      return Boolean(nativeTheme?.shouldUseDarkColors);
    }
  };
  const ownerResolver = (webContents) => appController?.resolveWebContents(webContents) || null;

  normalDownloadManager = new DownloadManager({
    store,
    downloadDirectory: app.getPath('downloads'),
    shellModule: shell,
    onState: () => {
      for (const controller of appController?.windows.values?.() || []) appController.emitState(controller);
    },
  });

  guardDefaultSessionCookies(session?.defaultSession);
  const sessionManager = new SessionManager({
    sessionModule: session,
    userAgentProvider: () => browserUserAgent(app.userAgentFallback, process.versions.chrome),
    acceptLanguagesProvider: () => browserAcceptLanguages(app.getPreferredSystemLanguages?.()),
    proxySettingsProvider: () => {
      try {
        return (store.getSettingsRaw?.() || store.getSettings?.())?.privacy || {};
      } catch {
        return {};
      }
    },
    createPermissionManager: ({ privateMode }) => {
      let manager = null;
      manager = new PermissionManager({
        privateMode,
        store,
        ownerResolver,
        onState: (permissions) => {
          for (const controller of appController?.windows.values?.() || []) {
            if (controller.permissionManager === manager) controller.shellWebContents?.send?.('permissions:changed', permissions);
          }
        },
      });
      return manager;
    },
    createDownloadManager: ({ privateMode }) => {
      if (!privateMode) return normalDownloadManager;
      if (!privateDownloadManager) {
        privateDownloadManager = new DownloadManager({
          store,
          downloadDirectory: app.getPath('downloads'),
          shellModule: shell,
          onState: () => {
            for (const controller of appController?.windows.values?.() || []) if (controller.privateMode) appController.emitState(controller);
          },
        });
      }
      return privateDownloadManager;
    },
  });

  appController = new AppController({
    app,
    store,
    sessionManager,
    createBrowserWindow,
    createRemoteView,
    createOverlayView,
    overlayUrl: path.join(__dirname, 'renderer/index.html'),
    normalizeUrl: (value) => appController?.extensions?.allows(value) ? value : normalizeNavigation(value, { searchEngine: store.getSettings()?.search?.engine }),
    screenModule: screen,
    runtimeProvider: () => runtimeInfo(appController),
    downloadManagers: { normal: normalDownloadManager, private: null },
    stealthEnabled,
    stealthCoverUrl,
    trayEnabled,
    onTrayHide: () => ensureAppTray(),
    isDarkTheme: () => preferDarkSurface(),
  });
  appController.storeNotice = loadResult.notice || null;
  // Popup windows are plain user-level BrowserWindows: no installation and no
  // elevation is ever required to open, track, or close them.
  appController.setPopupManager(new PopupManager({
    iconPath: path.join(__dirname, 'assets/chatgpt.ico'),
    remotePreloadPath: path.join(__dirname, 'password-preload.js'),
    onPopupCreated: (popupWc, info) => sessionManager.trackWebContents(popupWc, info?.url || ''),
  }));
  app.on('web-contents-created', (_event, wc) => {
    try {
      const wcSession = wc?.session;
      if (wcSession && (wcSession === sessionManager.normalSession || wcSession === sessionManager.privateSession)) {
        sessionManager.trackWebContents(wc);
      }
    } catch {}
  });
  appController.setCertificateManager(new CertificateManager());
  appController.extensions = new ExtensionManager({ appController, session: sessionManager.getNormalSession(), directory: path.join(dataRoot, 'extensions'), dialog, BrowserWindow });
  registerIpc({ ipcMain, appController });
  registerPasswordIpc({ ipcMain, appController, safeStorage, filePath: path.join(dataRoot, 'passwords.enc') });
  return appController;
}

let secondInstancePending = false;
const RUNTIME_APP_NAME = 'ChatGPT';
const DATA_APP_NAME = 'AppData';
app.setName(RUNTIME_APP_NAME);
app.userAgentFallback = browserUserAgent(app.userAgentFallback, process.versions.chrome);
// Honor an explicit --user-data-dir (isolated test/profile launches); otherwise carry the
// Chromium profile over from previous build names unless still locked by a running build.
const explicitUserData = app.commandLine?.getSwitchValue?.('user-data-dir')?.trim();
let userDataRoot = explicitUserData ? path.resolve(explicitUserData) : path.join(app.getPath('appData'), RUNTIME_APP_NAME);
if (!explicitUserData && !fs.existsSync(userDataRoot)) {
  const legacyNames = ['U3VyZmV4', 'R2VtaW5paQ=='].map((encoded) => Buffer.from(encoded, 'base64').toString());
  for (const legacyName of legacyNames) {
    const legacyRoot = path.join(app.getPath('appData'), legacyName);
    if (!fs.existsSync(legacyRoot)) continue;
    try { fs.renameSync(legacyRoot, userDataRoot); } catch { userDataRoot = legacyRoot; }
    break;
  }
}
app.setPath('userData', userDataRoot);
const hasSingleInstanceLock = app.requestSingleInstanceLock({ execPath: process.execPath });
const dataRoot = path.join(userDataRoot, DATA_APP_NAME);
const legacyDataRoot = path.join(app.getPath('appData'), Buffer.from('Z2VtaW5p', 'base64').toString());

function prepareDataRoot() {
  fs.mkdirSync(dataRoot, { recursive: true });
  if (!explicitUserData) {
    for (const [name, targetName] of [['gemini-data.json', 'data.json'], ['passwords.enc', 'passwords.enc']]) {
      const target = path.join(dataRoot, targetName);
      const legacy = path.join(legacyDataRoot, name);
      if (!fs.existsSync(target) && fs.existsSync(legacy)) fs.copyFileSync(legacy, target);
    }
    const extensions = path.join(dataRoot, 'extensions');
    const legacyExtensions = path.join(legacyDataRoot, 'extensions');
    if (!fs.existsSync(extensions) && fs.existsSync(legacyExtensions)) fs.cpSync(legacyExtensions, extensions, { recursive: true });
  }
  // Migrate persisted Chromium cookies/storage from persist:gemini -> persist:main once.
  const partitionsDir = path.join(userDataRoot, 'Partitions');
  const targetPartition = path.join(partitionsDir, 'main');
  const legacyPartition = path.join(partitionsDir, Buffer.from('Z2VtaW5p', 'base64').toString());
  if (!fs.existsSync(targetPartition) && fs.existsSync(legacyPartition)) {
    fs.mkdirSync(partitionsDir, { recursive: true });
    try { fs.renameSync(legacyPartition, targetPartition); } catch {
      try { fs.cpSync(legacyPartition, targetPartition, { recursive: true }); } catch { /* Best effort migration. */ }
    }
  }
}

// "Open specific pages" startup: explicit pages win over session restore.
function openStartupPages(appController, targetWindow) {
  let settings = null;
  try {
    settings = appController.store.getSettings?.();
  } catch {
    return false;
  }
  if (settings?.general?.startup !== 'pages') return false;
  const pages = Array.isArray(settings.general?.startupPages) ? settings.general.startupPages.filter((url) => typeof url === 'string' && url.trim()).slice(0, 25) : [];
  if (!pages.length) return false;
  let opened = false;
  pages.forEach((url, index) => {
    try {
      if (targetWindow.createTab(url, index === 0)) opened = true;
    } catch {
      // Blocked startup URLs are skipped; the home tab fallback covers all-blocked.
    }
  });
  return opened;
}

function parseCommandLineTargets(argv = [], cwd = process.cwd()) {
  const { pathToFileURL } = require('node:url');
  const args = Array.isArray(argv) ? argv : [];
  let appRoot = '';
  try { appRoot = path.resolve(app.getAppPath()).toLowerCase(); } catch {}
  const targets = [];
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (!arg || typeof arg !== 'string') continue;
    if (arg.startsWith('--') || arg.startsWith('-')) continue;
    if (arg === '.' || arg.endsWith('main.js') || arg.endsWith('electron.exe') || arg.endsWith('Gemini.exe') || arg.endsWith('ChatGPT.exe')) continue;
    if (/^https?:\/\//i.test(arg) || /^file:\/\//i.test(arg)) {
      targets.push(arg);
    } else {
      try {
        const resolved = path.isAbsolute(arg) ? arg : path.resolve(cwd, arg);
        if (appRoot && resolved.toLowerCase() === appRoot) continue;
        if (fs.existsSync(resolved)) {
          if (fs.statSync(resolved).isDirectory()) continue;
          targets.push(pathToFileURL(resolved).href);
        } else if (/^[a-zA-Z]:[\\/]/.test(arg) || arg.includes('/') || arg.includes('\\')) {
          targets.push(pathToFileURL(resolved).href);
        }
      } catch {}
    }
  }
  return targets;
}

function registerWindowsAppUserModelId() {
  if (process.platform !== 'win32' || isHeadless) return;
  const regKey = 'HKCU\\Software\\Classes\\AppUserModelId\\com.chatgpt.browser';
  const iconUri = app.isPackaged
    ? `${process.env.PORTABLE_EXECUTABLE_FILE || process.execPath},0`
    : path.join(__dirname, 'assets/chatgpt.ico');
  const entries = [
    ['DisplayName', RUNTIME_APP_NAME],
    ['IconUri', iconUri],
  ];
  for (const [name, value] of entries) {
    try {
      execFile(
        'reg.exe',
        ['add', regKey, '/v', name, '/t', 'REG_SZ', '/d', value, '/f'],
        { windowsHide: true },
        () => {},
      );
    } catch {}
  }
}

if (!hasSingleInstanceLock) {
  console.log('[ChatGPT] An existing instance owns the development lock; exiting this launcher.');
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine, workingDirectory, additionalData) => {
    const targets = parseCommandLineTargets(commandLine, workingDirectory);
    const incomingExec = typeof additionalData?.execPath === 'string' ? additionalData.execPath.trim() : '';
    if (
      incomingExec
      && path.resolve(incomingExec).toLowerCase() !== path.resolve(process.execPath).toLowerCase()
      && fs.existsSync(incomingExec)
    ) {
      // A newer packaged build (different runtime stamp) was launched while this older
      // build was still alive in the tray. Hand off cleanly instead of waking the old build.
      try { app.releaseSingleInstanceLock(); } catch {}
      try {
        const child = spawn(incomingExec, targets, { detached: true, stdio: 'ignore', windowsHide: true });
        child.unref();
      } catch {}
      appController?.prepareQuit?.();
      app.quit();
      return;
    }
    if (appController) {
      const targetWindow = appController.getActiveWindow?.() || [...appController.windows.values()][0];
      if (targetWindow && targets.length) {
        targets.forEach((target, idx) => targetWindow.createTab(target, idx === 0));
      }
      appController.restoreFromTray();
    } else {
      secondInstancePending = true;
    }
  });

  app.whenReady().then(() => {
    app.userAgentFallback = browserUserAgent(app.userAgentFallback, process.versions.chrome);
    app.setAppUserModelId('com.chatgpt.browser');
    const aumidTimer = setTimeout(() => registerWindowsAppUserModelId(), 3000);
    aumidTimer.unref?.();
    const controller = buildControllers();
    ensureAppTray();
    nativeTheme?.on?.('updated', () => controller.syncTitleBarOverlays?.());
    if (stealthEnabled && powerMonitor?.on) {
      powerMonitor.on('lock-screen', () => controller.enterStealthCoverAll?.('lock-screen', { animate: false }));
      powerMonitor.on('suspend', () => controller.enterStealthCoverAll?.('suspend', { animate: false }));
    }
    const launchTargets = parseCommandLineTargets(process.argv);
    // Untrusted certificates never fail silently: the user decides per request.
    app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
      try {
        controller.certificateManager?.handleError?.({
          event, webContents, url, error, certificate, callback,
          owner: controller.resolveWebContents(webContents),
        });
      } catch {
        try { event.preventDefault(); } catch { /* Denial below still applies. */ }
        try { callback(false); } catch { /* Denial is best effort. */ }
      }
    });
    const appendCrashLog = (kind, details = {}) => {
      try {
        fs.mkdirSync(dataRoot, { recursive: true });
        const logPath = path.join(dataRoot, 'crash.log');
        const line = `${new Date().toISOString()} [${kind}] reason=${details.reason || 'unknown'} exitCode=${details.exitCode ?? 'n/a'} type=${details.type || 'renderer'} name=${details.name || ''} service=${details.serviceName || ''}`;
        let existing = [];
        if (fs.existsSync(logPath)) {
          existing = fs.readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean);
        }
        existing.push(line);
        if (existing.length > 50) existing = existing.slice(-50);
        fs.writeFileSync(logPath, `${existing.join('\n')}\n`, 'utf8');
      } catch {}
    };
    app.on('render-process-gone', (_event, _webContents, details) => {
      appendCrashLog('render-process-gone', details || {});
    });
    app.on('child-process-gone', (_event, details) => {
      appendCrashLog('child-process-gone', details || {});
    });

    // HTTP/proxy auth dialogs are never answered for the user: cancel silently
    // by invoking callback() so Chromium does not stall the navigation forever.
    app.on('login', (event, _webContents, _details, _authInfo, callback) => {
      try {
        event.preventDefault();
        if (typeof callback === 'function') callback();
      } catch {
        // Denial is best effort.
      }
    });
    const firstWindow = controller.createWindow({ mode: 'normal', ensureInitialTab: false });
    const openInitialTabs = (allowBlankFallback = true) => {
      if (firstWindow.closed) return true;
      if (launchTargets.length > 0) {
        launchTargets.forEach((target, idx) => firstWindow.createTab(target, idx === 0));
        return true;
      }
      if (firstWindow.tabs.tabs.size) return true;
      if (openStartupPages(controller, firstWindow)) return true;
      if (restoreNormalSession(controller, firstWindow) && firstWindow.tabs.tabs.size) return true;
      if (allowBlankFallback && !firstWindow.tabs.tabs.size) {
        firstWindow.createTab('', true);
        return true;
      }
      return false;
    };
    const waitForNewTabExtension = launchTargets.length === 0 && controller.extensions.hasEnabledNewTabOverrideSync();
    // Wait for the configured proxy (e.g. DOVE / manual proxy) to apply to the normal session
    // before firing initial tab navigations, so restored tabs never leak direct and hang blank.
    const proxyReady = typeof controller.sessionManager?.whenNormalProxyReady === 'function'
      ? controller.sessionManager.whenNormalProxyReady(1500)
      : Promise.resolve(true);
    let openedImmediately = false;
    proxyReady.then(() => {
      if (firstWindow.closed) return;
      openedImmediately = waitForNewTabExtension ? openInitialTabs(false) : openInitialTabs(true);
    });
    controller.extensionsReady = Promise.all([
      proxyReady,
      controller.extensions.initialize().catch(error => {
        controller.extensions.records = [];
        console.error('[ChatGPT] Extensions could not be restored:', error.message);
      }),
    ]).then(() => {
      if (!openedImmediately && !firstWindow.closed && !firstWindow.tabs.tabs.size) {
        openInitialTabs(true);
      }
    });
    if (secondInstancePending) {
      secondInstancePending = false;
      controller.restoreFromTray();
    }
    app.on('activate', () => controller.restoreFromTray());
  });
}

let quitStorageFlushed = false;
app.on('before-quit', (event) => {
  destroyAppTray();
  try {
    appController?.flush();
  } catch {
    // The quit path must not keep Electron alive if persistence is already unavailable.
  }
  // Cookies and DOM storage flush lazily: without an explicit flush, logins
  // can silently roll back to an older snapshot on quit.
  if (quitStorageFlushed) return;
  let sessions = [];
  try {
    const manager = appController?.sessionManager;
    if (manager?.normalSession) sessions.push(manager.normalSession);
    if (manager?.privateSession) sessions.push(manager.privateSession);
  } catch {
    sessions = [];
  }
  if (!sessions.length) return;
  quitStorageFlushed = true;
  event.preventDefault();
  const finish = () => {
    try {
      app.quit();
    } catch {
      // Quitting is best effort once storage settled.
    }
  };
  Promise.race([
    Promise.all(sessions.map((target) => {
      try {
        return target.flushStorageData?.() || Promise.resolve();
      } catch {
        return Promise.resolve();
      }
    })),
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ]).then(finish, finish);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
