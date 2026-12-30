'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  SessionManager, extractRegistrableDomain, isThirdPartyRequest,
  normalizeAllowlistHost, isOriginAllowlisted, AD_HOST_SUFFIXES,
} = require('../src/main/session-manager.js');
const { TabController, keyboardShortcut, buildErrorPageHtml } = require('../src/main/tab-controller.js');
const { CertificateManager } = require('../src/main/certificate-manager.js');
const { PermissionManager } = require('../src/main/permission-manager.js');
const { listBrowserProfiles, readBrowserBookmarks } = require('../src/main/browser-import.js');
const { registerPasswordIpc } = require('../src/main/password-manager.js');
const { Store, DEFAULT_SHORTCUTS } = require('../src/main/store.js');

(async () => {
  // 1. Third-party cookie blocking, eTLD+1, defaultSession protection, Google Auth exemption & container isolation
  {
    assert.equal(extractRegistrableDomain('accounts.google.com'), 'google.com');
    assert.equal(extractRegistrableDomain('a.b.example.co.uk'), 'example.co.uk');
    assert.equal(isThirdPartyRequest('https://cdn.google.com/x.js', 'https://mail.google.com/'), false);
    assert.equal(isThirdPartyRequest('https://ads.doubleclick.net/p', 'https://news.example.com/'), true);
    assert.ok(AD_HOST_SUFFIXES.length >= 80, 'expanded ad/tracker ruleset');
    assert.equal(normalizeAllowlistHost('https://www.Example.COM/path'), 'example.com');
    assert.equal(isOriginAllowlisted('https://www.example.com/a', ['example.com']), true);
    assert.equal(isOriginAllowlisted('https://sub.example.com/a', ['https://www.example.com']), true);
    assert.equal(isOriginAllowlisted('https://other.com/a', ['example.com']), false);

    const sessions = new Map();
    const makeMockSession = (name) => {
      const handlers = { beforeRequest: null, beforeSendHeaders: null, headersReceived: null };
      let cleared = 0;
      const s = {
        name,
        handlers,
        get cleared() { return cleared; },
        setUserAgent() {},
        setSpellCheckerEnabled() {},
        setSpellCheckerLanguages() {},
        setProxy: () => Promise.resolve(),
        clearStorageData: () => { cleared += 1; return Promise.resolve(); },
        clearCache: () => Promise.resolve(),
        clearAuthCache: () => Promise.resolve(),
        clearHostResolverCache: () => Promise.resolve(),
        clearCodeCaches: () => Promise.resolve(),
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
      return s;
    };
    const defaultSession = makeMockSession('default');
    const sentinel = () => {};
    defaultSession.webRequest.onHeadersReceived(sentinel);

    const sessionModule = {
      defaultSession,
      fromPartition(part) {
        if (!sessions.has(part)) sessions.set(part, makeMockSession(part));
        return sessions.get(part);
      },
    };
    const pm = new PermissionManager({ privateMode: false });
    const sm = new SessionManager({
      sessionModule,
      createPermissionManager: () => pm,
      privacySettingsProvider: () => ({ gpc: true, doNotTrack: true, blockThirdPartyCookies: true, adblockExceptions: ['example.com'] }),
    });
    assert.equal(defaultSession.handlers.headersReceived, sentinel, 'defaultSession onHeadersReceived must not be clobbered');

    const ns = sm.getNormalSession();
    // 3P Cookie stripped on outgoing request & Set-Cookie stripped on response
    let outHeaders = null;
    ns.handlers.beforeSendHeaders({
      url: 'https://tracker.other.org/pixel',
      referrer: 'https://site.example.com/',
      resourceType: 'image',
      requestHeaders: { Cookie: 'id=123', Accept: '*/*' },
    }, (r) => { outHeaders = r.requestHeaders; });
    assert.equal('Cookie' in outHeaders, false, 'third-party Cookie stripped');

    let respRes = null;
    ns.handlers.headersReceived({
      url: 'https://tracker.other.org/pixel',
      referrer: 'https://site.example.com/',
      resourceType: 'image',
      responseHeaders: { 'Set-Cookie': ['a=1'], 'Content-Type': ['image/png'] },
    }, (r) => { respRes = r; });
    assert.equal('Set-Cookie' in respRes.responseHeaders, false, 'third-party Set-Cookie stripped');

    // Google Auth tab subresources exempt from 3P Set-Cookie stripping
    sm.googleAuthWebContentsIds.add(42);
    let authResp = null;
    ns.handlers.headersReceived({
      webContentsId: 42,
      url: 'https://consent.google.com/save',
      referrer: 'https://accounts.google.com/',
      resourceType: 'xhr',
      responseHeaders: { 'Set-Cookie': ['g=1'] },
    }, (r) => { authResp = r; });
    assert.deepEqual(authResp, {}, 'Google auth webContents exempt from 3P Set-Cookie stripping');

    // Adblock allowlist skips blocking on allowlisted top-level site
    let allowlistedDecision = null;
    ns.handlers.beforeRequest({
      url: 'https://ads.doubleclick.net/gampad',
      referrer: 'https://www.example.com/article',
      resourceType: 'script',
    }, (r) => { allowlistedDecision = r; });
    assert.deepEqual(allowlistedDecision, {}, 'allowlisted site bypasses adblocker');

    // Real isolated container session reuses shared normalPermissionManager and clears storage on removal
    const cEntry = sm.ensureContainerSession('work', { temporary: false });
    assert.equal(cEntry.partition, 'persist:container-work');
    assert.equal(cEntry.permissionManager, sm.normalPermissionManager);
    assert.equal(pm.installedSessions.has(cEntry.session), true);
    await sm.removeContainerSession('work');
    assert.ok(cEntry.session.cleared >= 1, 'container storage cleared on remove');
  }

  // 2. Custom shortcuts, alternate bindings preservation, English error page, default zoom & tab detach/container
  {
    // Untouched DEFAULT_SHORTCUTS preserves alternate OS bindings (F6, Alt+D, Ctrl+F4)
    assert.equal(keyboardShortcut({ type: 'keyDown', key: 'F6', code: 'F6' }, DEFAULT_SHORTCUTS), 'focus-address');
    assert.equal(keyboardShortcut({ type: 'keyDown', alt: true, key: 'd' }, DEFAULT_SHORTCUTS), 'focus-address');
    assert.equal(keyboardShortcut({ type: 'keyDown', control: true, key: 'F4', code: 'F4' }, DEFAULT_SHORTCUTS), 'close-tab');
    // Remapped shortcut works (including Ctrl++ and Ctrl+Space) and suppresses old primary default
    const custom = [
      { id: 'new_tab', bindings: ['Ctrl+Space'] },
      { id: 'find', bindings: ['Ctrl++'] },
    ];
    assert.equal(keyboardShortcut({ type: 'keyDown', control: true, key: ' ', code: 'Space' }, custom), 'new-tab');
    assert.equal(keyboardShortcut({ type: 'keyDown', control: true, key: 't' }, custom), null);
    assert.equal(keyboardShortcut({ type: 'keyDown', control: true, key: '+' }, custom), 'find');
    assert.equal(keyboardShortcut({ type: 'keyDown', control: true, key: 'f' }, custom), null);

    // English error page
    const errHtml = buildErrorPageHtml({ url: 'https://down.example', code: '-105' });
    assert.ok(errHtml.includes('lang="en"') && errHtml.includes('Reload') && !/[\u4e00-\u9fff]/.test(errHtml));

    // Container duplication & tab detach
    const parts = [];
    const mockView = (o) => {
      parts.push(o.sessionPartition);
      return {
        setVisible() {}, setBounds() {}, setBorderRadius() {},
        webContents: {
          id: parts.length, on() {}, once() {}, removeListener() {}, isDestroyed: () => false,
          setZoomFactor() {}, setBackgroundThrottling() {}, setAudioMuted() {}, stop() {}, close() {}, destroy() {},
          loadURL: () => Promise.resolve(), getURL: () => 'https://example.com/', getTitle: () => 'Ex',
          setWindowOpenHandler() {},
          navigationHistory: { getAllEntries: () => [{ url: 'https://example.com/', title: 'Ex' }], getActiveIndex: () => 0, canGoBack: () => false, canGoForward: () => false },
        },
      };
    };
    const tc = new TabController({
      createView: mockView,
      resolvePartition: (cid) => cid ? `persist:container-${cid}` : 'persist:main',
      defaultZoomFactor: 1.25,
    });
    const t1 = tc.createTab('https://example.com/', true, { containerId: 'work' });
    const t2 = tc.duplicateTab(t1, false);
    assert.equal(tc.getTab(t2).containerId, 'work', 'duplicateTab preserves containerId');
    assert.equal(tc.getTab(t2).activePartition, 'persist:container-work');
    const detached = tc.extractTabForDetach(t2);
    assert.equal(detached.containerId, 'work');
    assert.equal(tc.tabs.size, 1);
    assert.equal(tc.recentlyClosed.length, 0);
  }

  // 3. CertificateManager non-bypassable HSTS/pinning/revoked + certDetails
  {
    const cm = new CertificateManager();
    let shownPayload = null;
    const owner = { id: 'w1', closed: false, privateMode: false, overlay: { show(o) { shownPayload = o.payload; return { nonce: 'n1' }; } } };
    let cbResult = null;
    const wc = { once() {}, removeListener() {}, isDestroyed: () => false };
    cm.handleError({
      event: { preventDefault() {} },
      webContents: wc,
      url: 'https://pinned.example/',
      error: 'net::ERR_SSL_PINNED_KEY_NOT_IN_CERT_CHAIN',
      certificate: { subjectName: 'pinned.example', issuerName: 'Test CA', validStart: 1704067200, validExpiry: 1735689600, fingerprint: 'sha256/ABC', serialNumber: '01' },
      callback: (v) => { cbResult = v; },
      owner,
    });
    assert.equal(shownPayload.nonBypassable, true);
    assert.equal(shownPayload.options.length, 1, 'non-bypassable cert only offers Go Back');
    assert.equal(shownPayload.certDetails.subject, 'pinned.example');
    assert.equal(shownPayload.certDetails.issuer, 'Test CA');
    assert.equal(shownPayload.certDetails.fingerprint, 'sha256/ABC');
    assert.equal(cm.allow(shownPayload.options[0].payload.id), false, 'allow() rejected for non-bypassable cert');
    assert.equal(cm.deny(shownPayload.options[0].payload.id), true);
    assert.equal(cbResult, false);
  }

  // 4. Multi-profile browser bookmark discovery
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-multi-'));
    try {
      const userData = path.join(tmp, 'Google', 'Chrome', 'User Data');
      fs.mkdirSync(path.join(userData, 'Profile 2'), { recursive: true });
      fs.writeFileSync(path.join(userData, 'Local State'), JSON.stringify({ profile: { info_cache: { 'Profile 2': { name: 'Work' } } } }));
      fs.writeFileSync(path.join(userData, 'Profile 2', 'Bookmarks'), JSON.stringify({
        roots: { bookmark_bar: { type: 'folder', name: 'Bar', children: [{ type: 'url', name: 'GitHub', url: 'https://github.com' }] } },
      }));
      const profiles = listBrowserProfiles('chrome', { platform: 'win32', env: { LOCALAPPDATA: tmp } });
      assert.equal(profiles.length, 1);
      assert.equal(profiles[0].profileDir, 'Profile 2');
      assert.equal(profiles[0].name, 'Work');
      const res = readBrowserBookmarks('chrome', { platform: 'win32', env: { LOCALAPPDATA: tmp } });
      assert.equal(res.profileDir, 'Profile 2');
      assert.equal(res.nodes.length, 1);
      assert.throws(() => readBrowserBookmarks('chrome', { platform: 'win32', env: { LOCALAPPDATA: tmp }, profileDir: '../etc' }), /INVALID_PROFILE_DIR|Invalid/i);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // 5. Multi-account passwords:fill
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-multi-'));
    try {
      const handlers = new Map();
      const ipcMain = { handle(ch, fn) { handlers.set(ch, fn); } };
      const sender = { getURL: () => 'https://app.example/login' };
      const appController = { resolveWebContents: () => ({ id: 'w1', closed: false, privateMode: false, tabs: { getActive: () => ({ view: { webContents: sender } }) }, overlay: { show: () => null, ownsWebContents: () => false } }) };
      const safeStorage = { decryptStringAsync: async (b) => ({ result: b.toString('utf8') }), encryptStringAsync: async (s) => Buffer.from(s, 'utf8') };
      const filePath = path.join(tmp, 'passwords.enc');
      fs.writeFileSync(filePath, JSON.stringify([
        { id: 'p1', origin: 'https://app.example', username: 'alice@example.com', password: 'pw1' },
        { id: 'p2', origin: 'https://app.example', username: 'bob@example.com', password: 'pw2' },
      ]));
      registerPasswordIpc({ ipcMain, appController, safeStorage, filePath });
      const fill = handlers.get('passwords:fill');
      const multi = await fill({ sender }, { origin: 'https://app.example', username: '' });
      assert.equal(multi.multiple, true);
      assert.equal(multi.accounts.length, 2);
      const picked = await fill({ sender }, { origin: 'https://app.example', username: 'bob@example.com' });
      assert.deepEqual(picked, { username: 'bob@example.com', password: 'pw2' });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // 6. Store accepts remoteSuggestions & adblockExceptions
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'store-par-'));
    try {
      const store = new Store({ filePath: path.join(tmp, 'data.json') });
      store.load();
      store.updateSetting('search', 'remoteSuggestions', true);
      store.updateSetting('privacy', 'adblockExceptions', ['example.com']);
      assert.equal(store.getSettingsRaw().search.remoteSuggestions, true);
      assert.deepEqual(store.getSettingsRaw().privacy.adblockExceptions, ['example.com']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // 7. File System Access API (`fileSystem` permission + `file-system-access-restricted` sheet)
  {
    const ses = new EventEmitter();
    let checkHandler = null;
    let reqHandler = null;
    ses.setPermissionCheckHandler = (fn) => { checkHandler = fn; };
    ses.setPermissionRequestHandler = (fn) => { reqHandler = fn; };
    ses.setDisplayMediaRequestHandler = () => {};
    ses.setDevicePermissionHandler = () => {};
    ses.setUSBProtectedClassesHandler = () => {};

    const tabWc = new EventEmitter();
    tabWc.id = 77;
    tabWc.getURL = () => 'https://cyan-dl.pages.dev/';
    tabWc.isDestroyed = () => false;

    const shownSheets = [];
    let handoffCount = 0;
    const owner = {
      id: 'w-fsa',
      closed: false,
      browserWindow: { isDestroyed: () => false },
      noteOwnedFocusHandoff: () => { handoffCount += 1; },
      overlay: { show: (req) => { shownSheets.push(req); return true; } },
      tabs: {
        ownsWebContents: (wc) => wc === tabWc,
        getTabByWebContents: (wc) => (wc === tabWc ? { url: 'https://cyan-dl.pages.dev/' } : null),
        isActiveWebContents: (wc) => wc === tabWc,
      },
    };
    const pm = new PermissionManager({
      headless: false,
      ownerResolver: (wc) => (wc === tabWc ? owner : null),
    });
    pm.install(ses);

    // Electron always passes isMainFrame=false for fileSystem checks/requests
    assert.equal(
      checkHandler(tabWc, 'fileSystem', 'https://cyan-dl.pages.dev', {
        isMainFrame: false, filePath: 'D:\\Music\\U87', isDirectory: true, fileAccessType: 'writable',
      }),
      true,
      'fileSystem check allows OS-picked directory handle on secure same-origin tab',
    );
    assert.equal(
      checkHandler(tabWc, 'fileSystem', 'https://evil.example', {
        isMainFrame: false, filePath: 'D:\\Music\\U87', isDirectory: true, fileAccessType: 'writable',
      }),
      false,
      'fileSystem check rejects cross-origin frame',
    );
    assert.equal(
      checkHandler(tabWc, 'fileSystem', 'http://insecure.example', {
        isMainFrame: false, filePath: 'D:\\Music\\U87', isDirectory: true, fileAccessType: 'writable',
      }),
      false,
      'fileSystem check rejects non-secure HTTP origin',
    );

    const granted = await new Promise((resolve) => {
      reqHandler(tabWc, 'fileSystem', resolve, {
        requestingUrl: 'https://cyan-dl.pages.dev/',
        isMainFrame: false,
        filePath: 'D:\\Music\\U87',
        isDirectory: true,
        fileAccessType: 'writable',
      });
    });
    assert.equal(granted, true, 'fileSystem request grants user-picked folder');

    // Subsequent subpath check with webContents=null (as Electron does in FileSystemAccessPermissionContext)
    assert.equal(
      checkHandler(null, 'fileSystem', 'https://cyan-dl.pages.dev', {
        isMainFrame: false, filePath: 'D:\\Music\\U87\\01 - track.flac', isDirectory: false, fileAccessType: 'writable',
      }),
      true,
      'subpath check under granted directory succeeds with null webContents',
    );

    // file-system-access-restricted: Allow / Choose another folder (tryAgain) / Cancel (deny)
    let restrictedRes1 = null;
    ses.emit('file-system-access-restricted', {}, {
      origin: 'https://cyan-dl.pages.dev',
      path: 'C:\\Users\\test\\Downloads',
      isDirectory: true,
      webContents: tabWc,
    }, (act) => { restrictedRes1 = act; });
    assert.equal(shownSheets.length, 1, 'restricted folder opens overlay confirmation sheet');
    const reqId1 = shownSheets[0].payload.requestId;
    assert.equal(pm.respondFileSystemRestricted(reqId1, 'allow', 'w-fsa'), true);
    assert.equal(restrictedRes1, 'allow', 'clicking Allow passes allow callback');
    assert.equal(pm.hasAnyFileSystemGrantForOrigin('https://cyan-dl.pages.dev/album/1'), true, 'tracks active origin fileSystem grant for tab throttling/sleep guard');

    // Re-selecting the same already-allowed restricted folder auto-allows without re-opening the overlay sheet
    let restrictedRepeat = null;
    ses.emit('file-system-access-restricted', {}, {
      origin: 'https://cyan-dl.pages.dev',
      path: 'C:\\Users\\test\\Downloads',
      isDirectory: true,
      webContents: tabWc,
    }, (act) => { restrictedRepeat = act; });
    assert.equal(restrictedRepeat, 'allow', 'already-allowed restricted folder auto-allows in same session');
    assert.equal(shownSheets.length, 1, 'does not re-open overlay sheet for already-allowed folder');

    let restrictedRes2 = null;
    ses.emit('file-system-access-restricted', {}, {
      origin: 'https://cyan-dl.pages.dev',
      path: 'C:\\Users\\test\\Documents',
      isDirectory: true,
      webContents: tabWc,
    }, (act) => { restrictedRes2 = act; });
    const reqId2 = shownSheets[1].payload.requestId;
    assert.equal(pm.respondFileSystemRestricted(reqId2, 'tryAgain', 'w-fsa'), true);
    assert.equal(restrictedRes2, 'tryAgain', 'clicking Choose another folder passes tryAgain callback');
    assert.ok(handoffCount >= 1, 'tryAgain notes owned focus handoff before re-opening OS picker');

    let restrictedRes3 = null;
    ses.emit('file-system-access-restricted', {}, {
      origin: 'https://cyan-dl.pages.dev',
      path: 'C:\\Windows',
      isDirectory: true,
      webContents: tabWc,
    }, (act) => { restrictedRes3 = act; });
    const reqId3 = shownSheets[2].payload.requestId;
    assert.equal(pm.respondFileSystemRestricted(reqId3, 'deny', 'w-fsa'), true);
    assert.equal(restrictedRes3, 'deny', 'clicking Cancel passes deny callback');

    // Blocking fileSystem for the origin rejects both check and request
    pm.setDecision('https://cyan-dl.pages.dev', 'fileSystem', 'block');
    assert.equal(
      checkHandler(tabWc, 'fileSystem', 'https://cyan-dl.pages.dev', {
        isMainFrame: false, filePath: 'D:\\Music\\U87', isDirectory: true, fileAccessType: 'writable',
      }),
      false,
      'blocked origin is denied fileSystem check',
    );
    pm.clearSession();
    assert.equal(pm.grantedFileSystem.size, 0, 'clearSession clears in-memory fileSystem grants');
    assert.equal(pm.hasAnyFileSystemGrantForOrigin('https://cyan-dl.pages.dev/'), false);
  }

  // 8. sleepTab does not detach view on beforeunload veto, respects sleepBlocked, and keeps vetoed tab unthrottled
  {
    const removed = [];
    const container = {
      children: [],
      addChildView(v) { if (!this.children.includes(v)) this.children.push(v); },
      removeChildView(v) { removed.push(v); this.children = this.children.filter((x) => x !== v); },
    };
    const makeMockView = () => {
      const wc = new EventEmitter();
      wc.id = Math.floor(Math.random() * 10000);
      wc.throttled = null;
      wc.closeCalls = 0;
      wc.url = 'https://cyan-dl.pages.dev/';
      wc.getURL = () => wc.url;
      wc.getTitle = () => 'cyan-dl';
      wc.isDestroyed = () => false;
      wc.isCurrentlyAudible = () => false;
      wc.setBackgroundThrottling = (v) => { wc.throttled = Boolean(v); };
      wc.setAudioMuted = () => {};
      wc.setZoomFactor = () => {};
      wc.setWindowOpenHandler = () => {};
      wc.loadURL = (u) => { wc.url = u; return Promise.resolve(); };
      wc.close = () => { wc.closeCalls += 1; queueMicrotask(() => wc.emit('will-prevent-unload')); };
      wc.navigationHistory = { getAllEntries: () => [{ url: wc.url, title: 'cyan-dl' }], getActiveIndex: () => 0, canGoBack: () => false, canGoForward: () => false };
      return { webContents: wc, visible: false, setVisible(v) { this.visible = Boolean(v); }, setBounds() {}, setBorderRadius() {} };
    };
    let fakeNow = Date.parse('2026-12-30T10:00:00.000Z');
    const tc = new TabController({
      container,
      createView: makeMockView,
      sleepIdleMs: 60_000,
      now: () => new Date(fakeNow),
    });
    const id1 = tc.createTab('https://cyan-dl.pages.dev/', true);
    const id2 = tc.createTab('https://example.com/', true);
    assert.ok(id1 && id2);
    const bgTab = tc.getTab(id1);
    bgTab.view.webContents.emit('did-stop-loading');
    fakeNow += 120_000;
    const slept1 = await tc.sleepTab(bgTab);
    assert.equal(slept1, false, 'beforeunload veto cancels sleep');
    assert.equal(bgTab.sleepBlocked, true, 'vetoed tab marked sleepBlocked');
    assert.equal(removed.length, 0, 'vetoed sleep must NOT detach tab view via removeChildView');
    assert.equal(bgTab.view.webContents.throttled, false, 'vetoed tab kept unthrottled');
    const closeCountAfterFirst = bgTab.view.webContents.closeCalls;
    fakeNow += 120_000;
    const slept2 = await tc.sleepTab(bgTab);
    assert.equal(slept2, false, 'subsequent sweep skips sleepBlocked tab');
    assert.equal(bgTab.view.webContents.closeCalls, closeCountAfterFirst, 'sleepBlocked tab is not probed with wc.close() again');
    // Navigating to a new page clears sleepBlocked
    bgTab.view.webContents.emit('did-navigate', {}, 'https://other.example/');
    assert.equal(bgTab.sleepBlocked, false, 'did-navigate clears sleepBlocked');
  }

  console.log('PASS: backend parity & UI upgrades regression suite.');
})().catch((err) => { console.error(err); process.exitCode = 1; });
