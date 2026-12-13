'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const {
  SessionManager,
  browserUserAgent,
  isGoogleAuthUrl,
  googleAuthUserAgent,
} = require('../src/main/session-manager.js');
const { PopupManager } = require('../src/main/popup-manager.js');

function runUnitTests() {
  assert.equal(isGoogleAuthUrl('https://accounts.google.com/v3/signin/identifier'), true);
  assert.equal(isGoogleAuthUrl('https://myaccount.google.com/security'), true);
  assert.equal(isGoogleAuthUrl('https://accounts.youtube.com/accounts/CheckConnection'), true);
  assert.equal(isGoogleAuthUrl('https://gds.google.com/web/chip'), true);
  assert.equal(isGoogleAuthUrl('https://www.google.com/search?q=test'), false);
  assert.equal(isGoogleAuthUrl('https://x.com/home'), false);

  let beforeSendHandler = null;
  const fakeSession = {
    ua: '',
    setUserAgent(ua) { this.ua = ua; },
    setProxy: async () => {},
    webRequest: {
      onBeforeSendHeaders(_filter, fn) { beforeSendHandler = fn; },
    },
  };
  const manager = new SessionManager({
    sessionModule: { defaultSession: fakeSession, fromPartition: () => fakeSession },
    userAgentProvider: () => browserUserAgent('', '152.0.7977.130'),
  });
  assert.equal(typeof beforeSendHandler, 'function');

  const wc = new EventEmitter();
  wc.id = 42;
  wc._ua = browserUserAgent('', '152.0.7977.130');
  wc.getUserAgent = () => wc._ua;
  wc.setUserAgent = (ua) => { wc._ua = ua; };
  wc.isDestroyed = () => false;

  manager.trackWebContents(wc);
  wc.emit('will-navigate', {}, 'https://accounts.google.com/v3/signin/identifier');
  assert.equal(wc._ua, googleAuthUserAgent(), 'native WebContents UA switches to Firefox on Google auth');
  assert.equal(manager.googleAuthWebContentsIds.has(42), true, 'WebContents tracked in Google auth set');

  // Companion requests (clients6, play.google, recaptcha) from the same tab get Firefox UA and zero Sec-CH-UA*
  let companionHeaders = null;
  beforeSendHandler(
    {
      url: 'https://waa-pa.clients6.google.com/$rpc/google.internal.waa.v1.Waa/Create',
      webContentsId: 42,
      resourceType: 'xhr',
      requestHeaders: {
        'User-Agent': 'Chrome/152',
        'Sec-CH-UA': '"Google Chrome";v="152"',
        'Sec-CH-UA-Platform': '"Windows"',
      },
    },
    (res) => { companionHeaders = res.requestHeaders; },
  );
  assert.equal(companionHeaders['User-Agent'], googleAuthUserAgent(), 'companion Google XHR uses Firefox UA');
  assert.equal(Object.keys(companionHeaders).some((k) => k.toLowerCase().startsWith('sec-ch-ua')), false, 'Sec-CH-UA* stripped on companion requests');

  // A different normal tab keeps Chrome UA + Sec-CH-UA*
  let normalHeaders = null;
  beforeSendHandler(
    {
      url: 'https://www.google.com/search?q=hello',
      webContentsId: 99,
      resourceType: 'mainFrame',
      requestHeaders: { 'User-Agent': browserUserAgent('', '152.0.7977.130') },
    },
    (res) => { normalHeaders = res.requestHeaders; },
  );
  assert.match(normalHeaders['Sec-CH-UA'], /Google Chrome/);

  // Leaving Google auth restores Chrome UA and removes tab from Google auth set
  wc.emit('did-start-navigation', {}, 'https://x.com/home', false, true);
  assert.equal(manager.googleAuthWebContentsIds.has(42), false, 'leaving Google auth clears tracking');
  assert.match(wc._ua, /Chrome\/152/, 'leaving Google auth restores Chrome UA');

  // PopupManager attaches remote preload (never shell preload) and invokes onPopupCreated
  let capturedPopupOpts = null;
  let createdCallbackInfo = null;
  const popupMgr = new PopupManager({
    remotePreloadPath: '/fake/password-preload.js',
    onPopupCreated: (_wc, info) => { createdCallbackInfo = info; },
    createWindow: (opts) => {
      capturedPopupOpts = opts;
      const win = new EventEmitter();
      win.webContents = new EventEmitter();
      win.webContents.id = 77;
      win.isDestroyed = () => false;
      win.setTitle = () => {};
      win.show = () => {};
      return win;
    },
  });
  const decision = popupMgr.handleWindowOpen({
    webContents: wc,
    details: { url: 'https://accounts.google.com/o/oauth2/auth', features: 'width=500,height=600' },
  });
  assert.equal(decision.action, 'allow');
  decision.createWindow({ webPreferences: { preload: '/should/never/keep/shell-preload.js' } });
  assert.equal(capturedPopupOpts.webPreferences.preload, '/fake/password-preload.js', 'popup receives remote preload only');
  assert.equal(createdCallbackInfo.url, 'https://accounts.google.com/o/oauth2/auth', 'onPopupCreated receives initial OAuth URL');
}

async function runLiveLocalElectronTest() {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>Auth Test</title></head><body><h1>Local Auth Probe</h1></body></html>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/auth`;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gauth-local-'));
  const electronExe = require('electron');
  const scriptPath = path.join(tempDir, 'probe.cjs');
  const repoRoot = path.resolve(__dirname, '..');

  fs.writeFileSync(scriptPath, `
const assert = require('node:assert/strict');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const { googleAuthUserAgent } = require(${JSON.stringify(path.join(repoRoot, 'src/main/session-manager.js'))});

app.setPath('userData', ${JSON.stringify(path.join(tempDir, 'ud'))});
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    x: -32000, y: -32000, width: 800, height: 600,
    show: false, skipTaskbar: true,
    webPreferences: {
      preload: ${JSON.stringify(path.join(repoRoot, 'src/password-preload.js'))},
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });
  win.webContents.setUserAgent(googleAuthUserAgent());
  await win.loadURL(${JSON.stringify(baseUrl)});
  const report = await win.webContents.executeJavaScript(\`(() => {
    const f = document.createElement('iframe');
    document.body.appendChild(f);
    const fw = f.contentWindow;
    const uaGetter = Object.getOwnPropertyDescriptor(Navigator.prototype, 'userAgent')?.get;
    const iframeUaGetter = Object.getOwnPropertyDescriptor(fw.Navigator.prototype, 'userAgent')?.get;
    return {
      ua: navigator.userAgent,
      uaNative: Boolean(uaGetter && uaGetter.toString().includes('[native code]')),
      hasUaData: 'userAgentData' in navigator,
      hasChrome: 'chrome' in window,
      vendor: navigator.vendor,
      iframeUa: fw.navigator.userAgent,
      iframeUaNative: Boolean(iframeUaGetter && iframeUaGetter.toString().includes('[native code]')),
      iframeHasUaData: 'userAgentData' in fw.navigator,
      iframeHasChrome: 'chrome' in fw,
      iframeVendor: fw.navigator.vendor,
    };
  })()\`);
  assert.match(report.ua, /Firefox\\//);
  assert.equal(report.uaNative, true, 'main window navigator.userAgent getter stays native code');
  assert.equal(report.hasUaData, false, 'main window userAgentData removed');
  assert.equal(report.hasChrome, false, 'main window.chrome removed');
  assert.equal(report.vendor, '', 'main window navigator.vendor empty');
  assert.match(report.iframeUa, /Firefox\\//);
  assert.equal(report.iframeUaNative, true, 'about:blank iframe navigator.userAgent stays native code');
  assert.equal(report.iframeHasUaData, false, 'about:blank iframe userAgentData removed synchronously');
  assert.equal(report.iframeHasChrome, false, 'about:blank iframe window.chrome removed synchronously');
  assert.equal(report.iframeVendor, '', 'about:blank iframe navigator.vendor empty');
  console.log('LOCAL_GOOGLE_AUTH_OK');
  win.destroy();
  app.quit();
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
`);

  let stdout = '';
  let stderr = '';
  const childEnv = { ...process.env };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  const child = spawn(electronExe, [scriptPath], { env: childEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { stdout += d.toString(); });
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => { try { child.kill(); } catch {} resolve(124); }, 15000);
    child.once('exit', (c) => { clearTimeout(timer); resolve(c); });
  });
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
  assert.equal(code, 0, `Local Electron Google-auth probe failed (code=${code}): ${stderr || stdout}`);
  assert.match(stdout, /LOCAL_GOOGLE_AUTH_OK/);
}

(async () => {
  runUnitTests();
  await runLiveLocalElectronTest();
  console.log('PASS: Google auth native Firefox UA, companion header isolation, popup preload, and synchronous about:blank iframe Realm cleanup.');
})();
