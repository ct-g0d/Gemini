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
  wc.setUaCalls = 0;
  wc.getUserAgent = () => wc._ua;
  wc.setUserAgent = (ua) => { wc.setUaCalls += 1; wc._ua = ua; };
  wc.isDestroyed = () => false;

  manager.trackWebContents(wc);
  // will-navigate / will-redirect must NOT call wc.setUserAgent() (in Electron 44+ it aborts the navigation and reloads!)
  wc.emit('will-navigate', {}, 'https://accounts.google.com/v3/signin/identifier');
  assert.equal(wc.setUaCalls, 0, 'will-navigate must not call setUserAgent');
  assert.equal(manager.googleAuthWebContentsIds.has(42), true, 'WebContents tracked in Google auth set on will-navigate');

  // did-start-navigation applies native Firefox UA safely without aborting redirects
  wc.emit('did-start-navigation', {}, 'https://accounts.google.com/v3/signin/identifier', false, true);
  assert.equal(wc._ua, googleAuthUserAgent(), 'native WebContents UA switches to Firefox on did-start-navigation');
  assert.equal(wc.setUaCalls, 1);
  assert.equal(manager.googleAuthWebContentsIds.has(42), true, 'WebContents tracked in Google auth set');
  assert.equal(manager.firefoxUaWebContentsIds.has(42), true, 'WebContents tracked in Firefox native UA set');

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

  // Leaving Google auth via 302 redirect (confirm/allow -> callback): will-redirect clears auth tracking
  // WITHOUT calling setUserAgent (preventing reload loop), and onBeforeSendHeaders restores Chrome UA + Sec-CH-UA
  const callsBeforeRedirect = wc.setUaCalls;
  wc.emit('will-redirect', {}, 'https://example.com/auth/google/callback?code=abc', false, true);
  assert.equal(wc.setUaCalls, callsBeforeRedirect, 'will-redirect leaving Google auth must not call setUserAgent');
  assert.equal(manager.googleAuthWebContentsIds.has(42), false, 'will-redirect leaving Google auth clears auth tracking');
  assert.equal(manager.firefoxUaWebContentsIds.has(42), true, 'Firefox UA remains tracked for deferred native reset');

  let callbackHeaders = null;
  beforeSendHandler(
    {
      url: 'https://example.com/auth/google/callback?code=abc',
      webContentsId: 42,
      resourceType: 'mainFrame',
      requestHeaders: { 'User-Agent': googleAuthUserAgent() },
    },
    (res) => { callbackHeaders = res.requestHeaders; },
  );
  assert.match(callbackHeaders['User-Agent'], /Chrome\/152/, 'OAuth callback request restores Chrome User-Agent header');
  assert.match(callbackHeaders['Sec-CH-UA'], /Google Chrome/, 'OAuth callback request restores Chrome Sec-CH-UA header');

  // Next did-start-navigation restores native Chrome UA cleanly even though will-redirect already cleared googleAuthWebContentsIds
  wc.emit('did-start-navigation', {}, 'https://x.com/home', false, true);
  assert.equal(manager.googleAuthWebContentsIds.has(42), false, 'leaving Google auth clears tracking');
  assert.equal(manager.firefoxUaWebContentsIds.has(42), false, 'native Firefox UA tracking cleared after reset');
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
  await win.webContents.session.setProxy({ mode: 'direct' });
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

async function runLiveOAuthConsentRedirectTest() {
  const reqs = [];
  const server = http.createServer((req, res) => {
    const ua = (req.headers['user-agent'] || '').includes('Firefox') ? 'FF' : 'CH';
    const hasCh = Object.keys(req.headers).some((k) => k.toLowerCase().startsWith('sec-ch-ua'));
    reqs.push({ method: req.method, url: req.url, ua, hasCh });
    if (req.url === '/site') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><body>
        <a id="go-auth" href="/gauth/consent">Sign in</a>
        <script>
          window.__msgs = [];
          window.addEventListener('message', (e) => window.__msgs.push(e.data));
          window.__openOAuth = (u) => window.open(u, 'google_oauth', 'width=500,height=600');
        </script>
      </body></html>`);
      return;
    }
    if (req.url === '/gauth/consent') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><body>
        <form id="allow" method="POST" action="/gauth/approve"><button type="submit">Continue</button></form>
      </body></html>`);
      return;
    }
    if (req.url === '/gauth/approve') {
      res.writeHead(302, { Location: '/site/callback?code=ONCE' });
      res.end();
      return;
    }
    if (req.url.startsWith('/site/callback')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><body>
        <a id="dash" href="/site/dashboard">Dashboard</a>
        <script>
          if (window.opener) {
            window.opener.postMessage({ ok: true, search: location.search }, '*');
            window.close();
          }
        </script>
      </body></html>`);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><body>DASHBOARD</body></html>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gauth-consent-'));
  const electronExe = require('electron');
  const scriptPath = path.join(tempDir, 'consent-probe.cjs');
  const repoRoot = path.resolve(__dirname, '..');

  fs.writeFileSync(scriptPath, `
const assert = require('node:assert/strict');
const path = require('node:path');
const { app, BrowserWindow, WebContentsView, session } = require('electron');
const { SessionManager, browserUserAgent, googleAuthUserAgent } = require(${JSON.stringify(path.join(repoRoot, 'src/main/session-manager.js'))});
const { PopupManager } = require(${JSON.stringify(path.join(repoRoot, 'src/main/popup-manager.js'))});

app.on('window-all-closed', () => {});
app.setPath('userData', ${JSON.stringify(path.join(tempDir, 'ud'))});
app.userAgentFallback = browserUserAgent(app.userAgentFallback, process.versions.chrome);

app.whenReady().then(async () => {
  const sm = new SessionManager({
    sessionModule: session,
    userAgentProvider: () => browserUserAgent(app.userAgentFallback, process.versions.chrome),
    privacySettingsProvider: () => ({ gpc: true, doNotTrack: true, httpsOnly: false }),
  });
  // Treat /gauth/ paths as Google auth URLs inside this local loopback test
  const origSync = sm.syncWebContentsAuthMode.bind(sm);
  sm.syncWebContentsAuthMode = (wc, url = '', opts = {}) => {
    const mapped = typeof url === 'string' && url.includes('/gauth/')
      ? 'https://accounts.google.com/signin/oauth/consent'
      : url;
    return origSync(wc, mapped, opts);
  };
  const normalSession = sm.getNormalSession();
  await normalSession.setProxy({ mode: 'direct' });

  let popupWc = null;
  const pm = new PopupManager({
    remotePreloadPath: path.join(${JSON.stringify(repoRoot)}, 'src/password-preload.js'),
    onPopupCreated: (wc, info) => { popupWc = wc; sm.trackWebContents(wc, info?.url || ''); },
  });

  const win = new BrowserWindow({ x: -32000, y: -32000, width: 700, height: 500, show: false, skipTaskbar: true });
  const view = new WebContentsView({
    webPreferences: {
      nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
      preload: path.join(${JSON.stringify(repoRoot)}, 'src/password-preload.js'),
      partition: sm.normalPartition,
    },
  });
  win.contentView.addChildView(view);
  view.setBounds({ x: 0, y: 0, width: 700, height: 500 });
  sm.trackWebContents(view.webContents);
  view.webContents.setWindowOpenHandler((details) => pm.handleWindowOpen({ webContents: view.webContents, details }));

  // 1. Same-tab consent approval: /site -> /gauth/consent -> POST /gauth/approve -> 302 -> /site/callback?code=ONCE -> /site/dashboard
  await view.webContents.loadURL(${JSON.stringify(baseUrl + '/site')});
  await view.webContents.executeJavaScript('document.getElementById("go-auth").click(); true;', true);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(view.webContents.getURL(), ${JSON.stringify(baseUrl + '/gauth/consent')});
  assert.match(await view.webContents.executeJavaScript('navigator.userAgent'), /Firefox\\//, 'consent page runs with native Firefox UA');

  await view.webContents.executeJavaScript('document.getElementById("allow").submit(); true;', true);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(view.webContents.getURL(), ${JSON.stringify(baseUrl + '/site/callback?code=ONCE')}, 'clicking Continue leaves consent page and lands on callback without looping');

  await view.webContents.executeJavaScript('document.getElementById("dash").click(); true;', true);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(view.webContents.getURL(), ${JSON.stringify(baseUrl + '/site/dashboard')});
  assert.match(await view.webContents.executeJavaScript('navigator.userAgent'), /Chrome\\//, 'next navigation restores native Chrome UA');

  // 2. Popup consent approval: window.open(/gauth/consent) -> POST /gauth/approve -> 302 -> /site/callback -> postMessage + close
  await view.webContents.loadURL(${JSON.stringify(baseUrl + '/site')});
  await view.webContents.executeJavaScript(\`window.__openOAuth(${JSON.stringify(baseUrl + '/gauth/consent')}); true;\`, true);
  await new Promise((r) => setTimeout(r, 500));
  assert.ok(popupWc && !popupWc.isDestroyed(), 'OAuth popup opened');
  await popupWc.executeJavaScript('document.getElementById("allow").submit(); true;', true);
  await new Promise((r) => setTimeout(r, 600));
  const msgs = await view.webContents.executeJavaScript('window.__msgs');
  assert.deepEqual(msgs, [{ ok: true, search: '?code=ONCE' }], 'popup OAuth callback delivers message to opener without looping');
  assert.equal(popupWc.isDestroyed(), true, 'popup closed cleanly after callback');

  console.log('CONSENT_REDIRECT_OK');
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
    const timer = setTimeout(() => { try { child.kill(); } catch {} resolve(124); }, 20000);
    child.once('exit', (c) => { clearTimeout(timer); resolve(c); });
  });
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
  assert.equal(code, 0, `Live OAuth consent redirect probe failed (code=${code}): ${stderr || stdout}`);
  assert.match(stdout, /CONSENT_REDIRECT_OK/);
  const consentReqs = reqs.filter((r) => r.url === '/gauth/consent');
  assert.equal(consentReqs.length, 2, `consent page must load once per flow (no reload loop), got ${JSON.stringify(reqs)}`);
  const callbackReqs = reqs.filter((r) => r.url === '/site/callback?code=ONCE');
  assert.equal(callbackReqs.length, 2, `one-time OAuth callback must be hit once per flow, got ${JSON.stringify(reqs)}`);
  for (const cbReq of callbackReqs) {
    assert.equal(cbReq.ua, 'CH', `OAuth callback must send Chrome UA header, got ${JSON.stringify(cbReq)}`);
    assert.equal(cbReq.hasCh, true, `OAuth callback must restore Chrome Sec-CH-UA header, got ${JSON.stringify(cbReq)}`);
  }
}

(async () => {
  runUnitTests();
  await runLiveLocalElectronTest();
  await runLiveOAuthConsentRedirectTest();
  console.log('PASS: Google auth native Firefox UA, companion header isolation, popup preload, synchronous about:blank iframe Realm cleanup, and non-looping OAuth consent redirects.');
})();
