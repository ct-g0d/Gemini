'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const {
  SessionManager,
  browserUserAgent,
  isVerificationUrl,
} = require('../src/main/session-manager.js');

function makeMockSession() {
  const handlers = { beforeRequest: null, beforeSendHeaders: null, headersReceived: null };
  return {
    handlers,
    setUserAgent() {},
    setSpellCheckerEnabled() {},
    setSpellCheckerLanguages() {},
    setProxy: () => Promise.resolve(),
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    setDisplayMediaRequestHandler() {},
    setDevicePermissionHandler() {},
    setUSBProtectedClassesHandler() {},
    on() {},
    protocol: { handle() {} },
    webRequest: {
      onBeforeRequest(filter, fn) { handlers.beforeRequest = fn; },
      onBeforeSendHeaders(filter, fn) { handlers.beforeSendHeaders = fn; },
      onHeadersReceived(filter, fn) { handlers.headersReceived = typeof filter === 'function' ? filter : fn; },
      onSendHeaders() {},
      onCompleted() {},
      onErrorOccurred() {},
      onBeforeRedirect() {},
    },
  };
}

function runUnitTests() {
  // 1. Verification host & path recognition
  for (const url of [
    'https://geo.captcha-delivery.com/captcha/?initialCid=abc',
    'https://api-js.datadome.co/js/',
    'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile',
    'https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html',
    'https://www.recaptcha.net/recaptcha/api2/anchor',
    'https://octocaptcha.com/fc/gc/',
    'https://client-api.arkoselabs.com/fc/a/',
    'https://github.com/cdn-cgi/challenge-platform/orchestrate/chl_page/v1',
  ]) {
    assert.equal(isVerificationUrl(url), true, `expected verification URL: ${url}`);
  }
  for (const url of [
    'https://tracker.other.org/pixel',
    'https://ads.doubleclick.net/gampad',
    'https://github.com/openai/codex',
  ]) {
    assert.equal(isVerificationUrl(url), false, `expected non-verification URL: ${url}`);
  }

  // 2. Third-party cookie blocking exempts verification widgets & Partitioned (CHIPS) cookies, while still blocking trackers
  const defaultSession = makeMockSession();
  const normalSession = makeMockSession();
  const sm = new SessionManager({
    sessionModule: { defaultSession, fromPartition: () => normalSession },
    userAgentProvider: () => browserUserAgent('', '152.0.7977.130'),
    privacySettingsProvider: () => ({ gpc: true, doNotTrack: true, blockThirdPartyCookies: true }),
  });
  sm.getNormalSession();

  // DataDome iframe Set-Cookie & Cookie MUST NOT be stripped under blockThirdPartyCookies: true
  let ddSetResp = null;
  normalSession.handlers.headersReceived({
    url: 'https://geo.captcha-delivery.com/captcha/check',
    resourceType: 'xhr',
    frame: { url: 'https://geo.captcha-delivery.com/captcha/', top: { url: 'https://github.com/' } },
    responseHeaders: { 'Set-Cookie': ['datadome=tok123; Path=/; SameSite=None; Secure'] },
  }, (r) => { ddSetResp = r; });
  assert.deepEqual(ddSetResp, {}, 'DataDome verification Set-Cookie must not be stripped');

  let ddOut = null;
  normalSession.handlers.beforeSendHeaders({
    url: 'https://geo.captcha-delivery.com/captcha/check',
    resourceType: 'xhr',
    frame: { url: 'https://geo.captcha-delivery.com/captcha/', top: { url: 'https://github.com/' } },
    requestHeaders: { Cookie: 'datadome=tok123', 'Sec-CH-UA': '"Not?A_Brand";v="24", "Chromium";v="152"' },
  }, (r) => { ddOut = r.requestHeaders; });
  assert.equal(ddOut.Cookie, 'datadome=tok123', 'DataDome verification Cookie must not be stripped');
  assert.match(ddOut['Sec-CH-UA'], /"Google Chrome";v="152"/, 'Sec-CH-UA must include Google Chrome even when DNT/GPC/3P block are enabled');
  assert.equal('Sec-CH-UA-Arch' in ddOut, false, 'must not inject unrequested high-entropy Sec-CH-UA-Arch');

  // Partitioned (CHIPS) 3P Set-Cookie preserved, non-partitioned tracker Set-Cookie stripped
  let chipsResp = null;
  normalSession.handlers.headersReceived({
    url: 'https://widget.other.org/api',
    resourceType: 'xhr',
    frame: { url: 'https://widget.other.org/frame', top: { url: 'https://site.example.com/' } },
    responseHeaders: {
      'Set-Cookie': [
        'track=1; Path=/; SameSite=None; Secure',
        'chips=ok; Path=/; SameSite=None; Secure; Partitioned',
      ],
    },
  }, (r) => { chipsResp = r; });
  assert.deepEqual(chipsResp.responseHeaders['Set-Cookie'], ['chips=ok; Path=/; SameSite=None; Secure; Partitioned']);

  // Regular site Sec-CH-UA also gets Google Chrome when all privacy flags are false
  const normalOff = makeMockSession();
  const smOff = new SessionManager({
    sessionModule: { defaultSession: makeMockSession(), fromPartition: () => normalOff },
    userAgentProvider: () => browserUserAgent('', '152.0.7977.130'),
    privacySettingsProvider: () => ({ gpc: false, doNotTrack: false, blockThirdPartyCookies: false }),
  });
  smOff.getNormalSession();
  let ghOut = null;
  normalOff.handlers.beforeSendHeaders({
    url: 'https://github.com/',
    resourceType: 'mainFrame',
    requestHeaders: {
      'User-Agent': browserUserAgent('', '152.0.7977.130'),
      'Sec-CH-UA': '"Not?A_Brand";v="24", "Chromium";v="152"',
      'Sec-CH-UA-Full-Version-List': '"Not?A_Brand";v="24.0.0.0", "Chromium";v="152.0.7977.130"',
    },
  }, (r) => { ghOut = r.requestHeaders; });
  assert.match(ghOut['Sec-CH-UA'], /"Google Chrome";v="152"/, 'github.com Sec-CH-UA includes Google Chrome');
  assert.match(ghOut['Sec-CH-UA-Full-Version-List'], /"Google Chrome";v="152\.0\.7977\.130"/, 'Full-Version-List updated when requested');
}

async function runLiveElectronParityTest() {
  let capturedHeaders = null;
  let capturedJs = null;
  const srv = http.createServer((req, res) => {
    if (req.url === '/probe') {
      capturedHeaders = req.headers;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><body><script>
        (async () => {
          const f = document.createElement('iframe');
          document.body.appendChild(f);
          const high = await navigator.userAgentData.getHighEntropyValues(['brands', 'fullVersionList', 'platformVersion']);
          const payload = {
            ua: navigator.userAgent,
            brands: navigator.userAgentData.brands,
            iframeBrands: f.contentWindow.navigator.userAgentData.brands,
            high,
            leakedOwnProps: Object.getOwnPropertyNames(window).filter((k) => /surfex|gemini|electron/i.test(k)),
          };
          await fetch('/report', { method: 'POST', body: JSON.stringify(payload) });
        })();
      </script></body></html>`);
      return;
    }
    if (req.url === '/report') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        capturedJs = JSON.parse(body);
        res.writeHead(200);
        res.end('ok');
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verif-parity-'));
  const scriptPath = path.join(tmpDir, 'run.cjs');
  const repoRoot = path.resolve(__dirname, '..');
  const electronExe = require('electron');

  fs.writeFileSync(scriptPath, `
    const path = require('node:path');
    const { app, BrowserWindow, session } = require('electron');
    const { SessionManager, browserUserAgent } = require(${JSON.stringify(path.join(repoRoot, 'src/main/session-manager.js'))});
    app.setPath('userData', ${JSON.stringify(path.join(tmpDir, 'ud'))});
    app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
    app.userAgentFallback = browserUserAgent(app.userAgentFallback, process.versions.chrome);
    app.whenReady().then(async () => {
      const sm = new SessionManager({
        sessionModule: session,
        userAgentProvider: () => browserUserAgent(app.userAgentFallback, process.versions.chrome),
        privacySettingsProvider: () => ({ gpc: true, doNotTrack: true, blockThirdPartyCookies: true }),
      });
      const ns = sm.getNormalSession();
      await ns.setProxy({ mode: 'direct' });
      const win = new BrowserWindow({
        x: -32000, y: -32000, width: 640, height: 480, show: false, skipTaskbar: true,
        webPreferences: {
          preload: ${JSON.stringify(path.join(repoRoot, 'src/password-preload.js'))},
          partition: sm.normalPartition,
          nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
        },
      });
      await win.loadURL('http://127.0.0.1:${port}/probe');
      setTimeout(() => { win.destroy(); app.quit(); }, 1200);
    });
  `);

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electronExe, [scriptPath], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  const exitCode = await new Promise((resolve) => {
    const t = setTimeout(() => { try { child.kill(); } catch {} resolve(124); }, 15000);
    child.once('exit', (c) => { clearTimeout(t); resolve(c); });
  });
  srv.closeAllConnections?.();
  await new Promise((r) => srv.close(r));
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}

  assert.equal(exitCode, 0, `Electron parity probe exited with ${exitCode}: ${stderr}`);
  assert.ok(capturedHeaders, 'captured HTTP headers');
  assert.ok(capturedJs, 'captured JS navigator report');
  assert.match(capturedHeaders['sec-ch-ua'] || '', /"Google Chrome";v="\d+"/, 'HTTP Sec-CH-UA contains Google Chrome');
  assert.ok(capturedJs.brands.some((b) => b.brand === 'Google Chrome'), 'JS navigator.userAgentData.brands contains Google Chrome');
  assert.ok(capturedJs.iframeBrands.some((b) => b.brand === 'Google Chrome'), 'iframe navigator.userAgentData.brands contains Google Chrome');
  assert.ok(capturedJs.high.fullVersionList.some((b) => b.brand === 'Google Chrome'), 'high-entropy fullVersionList contains Google Chrome');
  assert.deepEqual(capturedJs.leakedOwnProps, [], 'no custom preload properties leaked onto window');
}

(async () => {
  runUnitTests();
  await runLiveElectronParityTest();
  console.log('verification-challenge-parity tests passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
