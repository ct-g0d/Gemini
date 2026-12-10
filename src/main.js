const { app, BrowserWindow, WebContentsView, ipcMain, session, shell, screen, safeStorage, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const { AppController } = require('./main/app-controller.js');
const { CertificateManager } = require('./main/certificate-manager.js');
const { DownloadManager } = require('./main/download-manager.js');
const { PermissionManager } = require('./main/permission-manager.js');
const { PopupManager } = require('./main/popup-manager.js');
const { SessionManager } = require('./main/session-manager.js');
const { Store } = require('./main/store.js');
const { CONTENT_CORNER_RADIUS } = require('./main/tab-controller.js');
const { registerIpc, runtimeInfo, restoreNormalSession } = require('./main/ipc.js');
const { normalizeNavigation } = require('./main/navigation.js');
const { registerPasswordIpc } = require('./main/password-manager.js');
const { ExtensionManager } = require('./main/extension-manager.js');

let appController = null;
let normalDownloadManager = null;
let privateDownloadManager = null;

// Cast/SSDP discovery opens inbound multicast sockets, which is what makes
// Windows raise the firewall prompt for an unsigned portable app. Nothing in
// Surfex uses Cast, so the whole subsystem stays off. Must run before ready.
app.commandLine.appendSwitch('disable-features', 'MediaRouter');

// GPU raster/zero-copy are left to Chromium's per-GPU defaults: forcing them
// on Windows causes flicker, stale frames and GPU process crashes on some drivers.

// Expose Chrome DevTools Protocol port only when explicitly requested via CLI or env
const cliDebugPort = process.argv.find((arg) => arg.startsWith('--remote-debugging-port='))?.split('=')[1];
const debugPort = cliDebugPort || process.env.GEMINI_DEBUG_PORT;
if (debugPort) {
  app.commandLine.appendSwitch('remote-debugging-port', String(debugPort));
}

function createBrowserWindow() {
  const window = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 440,
    minHeight: 160,
    frame: false,
    backgroundColor: '#ffffff',
    title: 'Surfex',
    icon: path.join(__dirname, 'assets/surfex.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });
  return window;
}

function createRemoteView({ sessionPartition }) {
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'password-preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      plugins: true,
      partition: sessionPartition,
    },
  });
  view.setBackgroundColor?.('#ffffff');
  view.setBorderRadius?.(CONTENT_CORNER_RADIUS);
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
  const store = new Store({ filePath: path.join(dataRoot, 'gemini-data.json') });
  const loadResult = store.load();
  const ownerResolver = (webContents) => appController?.resolveWebContents(webContents) || null;

  normalDownloadManager = new DownloadManager({
    store,
    downloadDirectory: app.getPath('downloads'),
    shellModule: shell,
    onState: () => {
      for (const controller of appController?.windows.values?.() || []) appController.emitState(controller);
    },
  });

  const sessionManager = new SessionManager({
    sessionModule: session,
    proxySettingsProvider: () => {
      try {
        return store.getSettings?.()?.privacy || {};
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
  });
  appController.storeNotice = loadResult.notice || null;
  // Popup windows are plain user-level BrowserWindows: no installation and no
  // elevation is ever required to open, track, or close them.
  appController.setPopupManager(new PopupManager({ iconPath: path.join(__dirname, 'assets/surfex.ico') }));
  appController.setCertificateManager(new CertificateManager());
  appController.extensions = new ExtensionManager({ appController, session: sessionManager.getNormalSession(), directory: path.join(dataRoot, 'extensions'), dialog, BrowserWindow });
  registerIpc({ ipcMain, appController });
  registerPasswordIpc({ ipcMain, appController, safeStorage, filePath: path.join(dataRoot, 'passwords.enc') });
  return appController;
}

let secondInstancePending = false;
const RUNTIME_APP_NAME = 'Surfex';
const DATA_APP_NAME = 'gemini';
app.setName(RUNTIME_APP_NAME);
// Carry the Chromium profile (cookies, site logins) over from the old Geminii name;
// if the folder is still locked by a running Geminii, keep using it this launch.
let userDataRoot = path.join(app.getPath('appData'), RUNTIME_APP_NAME);
const oldUserDataRoot = path.join(app.getPath('appData'), 'Geminii');
if (!fs.existsSync(userDataRoot) && fs.existsSync(oldUserDataRoot)) {
  try { fs.renameSync(oldUserDataRoot, userDataRoot); } catch { userDataRoot = oldUserDataRoot; }
}
app.setPath('userData', userDataRoot);
const hasSingleInstanceLock = app.requestSingleInstanceLock();
const dataRoot = path.join(app.getPath('appData'), DATA_APP_NAME);
const legacyDataRoot = userDataRoot;

function prepareDataRoot() {
  fs.mkdirSync(dataRoot, { recursive: true });
  for (const name of ['gemini-data.json', 'passwords.enc']) {
    const target = path.join(dataRoot, name);
    const legacy = path.join(legacyDataRoot, name);
    if (!fs.existsSync(target) && fs.existsSync(legacy)) fs.copyFileSync(legacy, target);
  }
  const extensions = path.join(dataRoot, 'extensions');
  const legacyExtensions = path.join(legacyDataRoot, 'extensions');
  if (!fs.existsSync(extensions) && fs.existsSync(legacyExtensions)) fs.cpSync(legacyExtensions, extensions, { recursive: true });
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
  const fs = require('node:fs');
  const targets = [];
  const args = Array.isArray(argv) ? argv : [];
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (!arg || typeof arg !== 'string') continue;
    if (arg.startsWith('--') || arg.startsWith('-')) continue;
    if (arg === '.' || arg.endsWith('main.js') || arg.endsWith('electron.exe') || arg.endsWith('Gemini.exe') || arg.endsWith('Surfex.exe')) continue;
    if (/^https?:\/\//i.test(arg) || /^file:\/\//i.test(arg)) {
      targets.push(arg);
    } else {
      try {
        const resolved = path.isAbsolute(arg) ? arg : path.resolve(cwd, arg);
        if (fs.existsSync(resolved) || /^[a-zA-Z]:[\\/]/.test(arg) || arg.includes('/') || arg.includes('\\')) {
          targets.push(pathToFileURL(resolved).href);
        }
      } catch {}
    }
  }
  return targets;
}

if (!hasSingleInstanceLock) {
  console.log('[Surfex] An existing instance owns the development lock; exiting this launcher.');
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine, workingDirectory) => {
    const targets = parseCommandLineTargets(commandLine, workingDirectory);
    if (appController) {
      const targetWindow = appController.getActiveWindow?.() || [...appController.windows.values()][0];
      if (targetWindow && targets.length) {
        targets.forEach((target, idx) => targetWindow.createTab(target, idx === 0));
      }
      appController.activate();
    } else {
      secondInstancePending = true;
    }
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('com.surfex.browser');
    const controller = buildControllers();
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
    // HTTP/proxy auth dialogs are never answered for the user: deny silently
    // instead of popping a credential prompt.
    app.on('login', (event) => {
      try {
        event.preventDefault();
      } catch {
        // Denial is best effort.
      }
    });
    const firstWindow = controller.createWindow({ mode: 'normal', ensureInitialTab: false });
    controller.extensionsReady = controller.extensions.initialize().catch(error => {
      controller.extensions.records = [];
      console.error('[Surfex] Extensions could not be restored:', error.message);
    }).then(() => {
      if (firstWindow.closed) return;
      if (launchTargets.length > 0) {
        launchTargets.forEach((target, idx) => firstWindow.createTab(target, idx === 0));
        return;
      }
      if (firstWindow.tabs.tabs.size) return;
      if (openStartupPages(controller, firstWindow)) return;
      restoreNormalSession(controller, firstWindow);
      if (!firstWindow.tabs.tabs.size) firstWindow.createTab('', true);
    });
    if (secondInstancePending) {
      secondInstancePending = false;
      controller.activate();
    }
    app.on('activate', () => controller.activate());
  });
}

let quitStorageFlushed = false;
app.on('before-quit', (event) => {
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
