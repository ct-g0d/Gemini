const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const { ExtensionManager, readManifest, extensionPage, hostCovers, canAccess } = require('../src/main/extension-manager');
const { normalizeSessionRestore } = require('../src/main/store');

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gemini-extension-check-'));
  try {
    const source = path.join(root, 'sample', 'dist');
    await fs.mkdir(source, { recursive: true });
    const manifest = { manifest_version: 3, name: 'Sample', version: '1.0', chrome_url_overrides: { newtab: 'index.html' }, action: { default_popup: 'popup.html' }, permissions: ['search', 'storage', 'activeTab'], optional_permissions: ['bookmarks'], optional_host_permissions: ['https://*/*', 'http://127.0.0.1/*'] };
    await fs.writeFile(path.join(source, 'manifest.json'), JSON.stringify(manifest));
    for (const page of ['index.html', 'popup.html']) await fs.writeFile(path.join(source, page), '<html></html>');
    assert.equal((await readManifest(source)).name, 'Sample');
    assert.throws(() => extensionPage(source, '../outside.html'));
    assert.throws(() => extensionPage(source, 'C:\\outside.html'));
    const id = 'a'.repeat(32);
    const loaded = new Map();
    const session = { registerPreloadScript() {}, fetch: (...args) => fetch(...args), extensions: {
      async loadExtension(directory) { const extension = { id, manifest: await readManifest(directory) }; loaded.set(id, extension); return extension; },
      getExtension(id) { return loaded.get(id); }, removeExtension(id) { loaded.delete(id); },
    } };
    let approved = true;
    let selectedPath = path.dirname(source);
    const dialog = { async showOpenDialog() { return { canceled: false, filePaths: [selectedPath] }; }, async showMessageBox() { return { response: approved ? 1 : 0 }; } };
    let searched;
    const tab = { url: 'https://example.com/', title: 'Example', view: { webContents: { id: 1 } } };
    const owner = { browserWindow: {}, tabs: { tabs: new Map([['tab', tab]]), getActive: () => tab, navigateActive: url => { searched = url; } } };
    const appController = { windows: new Map([['owner', owner]]), store: { getSettings: () => ({ search: { engine: 'Bing' } }), listBookmarks: () => [{ id: 'root-bar', type: 'folder', title: 'Bookmarks' }, { id: 'one', parentId: 'root-bar', type: 'bookmark', title: 'Example', url: tab.url }] } };
    const directory = path.join(root, 'installed');
    const manager = new ExtensionManager({ appController, session, directory, dialog });
    await manager.initialize();
    assert.equal(await manager.import(owner, 'directory'), true);
    const key = manager.list()[0].key;
    assert.equal(manager.newTabUrl(), `chrome-extension://${id}/index.html`);
    loaded.delete(id);
    assert.equal(manager.newTabUrl(), '');
    await manager.load(manager.records[0]);
    const restored = normalizeSessionRestore({ windows: [{ tabs: [{ url: manager.newTabUrl(), favicon: 'data:image/png;base64,AAAA' }] }] });
    assert.equal(restored.windows[0].tabs[0].url, manager.newTabUrl());
    assert.equal(restored.windows[0].tabs[0].favicon, 'data:image/png;base64,AAAA');
    const restarted = new ExtensionManager({ appController, session, directory, dialog });
    await restarted.initialize();
    assert.equal(restarted.newTabUrl(), manager.newTabUrl());
    const frame = { url: manager.newTabUrl() };
    const sender = { id: 1, session, mainFrame: frame };
    tab.view.webContents = sender;
    const event = { sender, senderFrame: frame };
    await assert.rejects(manager.bridge({ sender, senderFrame: { url: frame.url } }, 'bookmarks.getTree'));
    await assert.rejects(manager.bridge(event, 'bookmarks.getTree'));
    approved = false;
    assert.equal(await manager.bridge(event, 'permissions.request', { permissions: ['bookmarks'] }), false);
    approved = true;
    assert.equal(await manager.bridge(event, 'permissions.request', { permissions: ['bookmarks'] }), true);
    assert.equal((await manager.bridge(event, 'bookmarks.getTree'))[0].children[0].children[0].url, tab.url);
    assert.equal(await manager.bridge(event, 'permissions.request', { origins: ['http://example.com/*'] }), false);
    assert.equal(hostCovers('https://*.example.com/*', 'https://sub.example.com/*'), true);
    assert.equal(hostCovers('https://*.example.com/*', 'https://example.com.evil.test/*'), false);
    assert.equal(hostCovers('https://example.com/*', 'https://*.example.com/*'), false);
    assert.equal(hostCovers('https://*/*', 'http://example.com/*'), false);
    assert.equal(hostCovers('https://example.com:8443/*', 'https://example.com:9443/*'), false);
    assert.equal(hostCovers('https://example.com:443/*', 'https://example.com:8443/*'), false);
    assert.equal(canAccess({ manifest: {}, origins: ['https://example.com:443/*'] }, 'https://example.com/'), true);
    const origins = ['http://127.0.0.1/*'];
    approved = false;
    assert.equal(await manager.bridge(event, 'permissions.request', { origins }), false);
    approved = true;
    assert.equal(await manager.bridge(event, 'permissions.request', { origins }), true);
    assert.equal(await manager.bridge(event, 'permissions.contains', { origins }), true);
    assert.equal(canAccess(manager.records[0], 'file:///C:/Windows/win.ini'), false);
    assert.equal(canAccess(manager.records[0], 'http://user:password@127.0.0.1/'), false);
    const persisted = new ExtensionManager({ appController, session, directory, dialog });
    await persisted.initialize();
    assert.deepEqual(persisted.records[0].origins, origins);
    const server = require('node:http').createServer((request, response) => {
      if (request.url === '/redirect') { response.writeHead(302, { Location: `http://localhost:${server.address().port}/` }); response.end(); return; }
      const chunks = [];
      request.on('data', chunk => chunks.push(chunk));
      request.on('end', () => { response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Set-Cookie': 'secret=hidden; HttpOnly' }); response.end(chunks.length ? Buffer.concat(chunks) : Buffer.from('website reached')); });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const url = `http://127.0.0.1:${server.address().port}/`;
      const result = await manager.bridge(event, 'network.fetch', { id: 'get', url });
      assert.equal(result.body.toString(), 'website reached');
      assert.ok(!result.headers.some(([name]) => name === 'set-cookie'));
      const bytes = new Uint8Array([0, 1, 128, 255]);
      const upload = await manager.bridge(event, 'network.fetch', { id: 'put', url, method: 'PUT', body: bytes });
      assert.deepEqual([...upload.body], [...bytes]);
      await assert.rejects(manager.bridge(event, 'network.fetch', { id: 'redirect', url: url + 'redirect' }), /not been granted/i);
      await manager.bridge(event, 'permissions.remove', { origins });
      assert.equal(await manager.bridge(event, 'permissions.contains', { origins }), false);
      await assert.rejects(manager.bridge(event, 'network.fetch', { id: 'revoked', url }), /not been granted/i);
      assert.equal(manager.requests.size, 0);
    } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    console.log('PASS: host permission scopes, consent, persistence, real HTTP GET/PUT, cookie filtering, redirect rejection, revocation');
    await manager.bridge(event, 'search.query', { text: 'a & b' });
    assert.equal(searched, 'https://www.bing.com/search?q=a%20%26%20b');
    await manager.bridge(event, 'permissions.remove', { permissions: ['bookmarks'] });
    await assert.rejects(manager.bridge(event, 'bookmarks.getTree'));
    await manager.change(key, 'disable');
    assert.equal(manager.newTabUrl(), '');
    await manager.change(key, 'enable');
    assert.ok(manager.newTabUrl());
    await manager.change(key, 'remove');
    assert.equal(manager.list().length, 0);
    await assert.rejects(fs.access(path.join(directory, key)));
    if (process.argv.includes('--zip')) {
      selectedPath = path.join(root, 'sample.zip');
      await execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:GEMINI_TEST_SOURCE, $env:GEMINI_TEST_ZIP)"], { windowsHide: true, env: { ...process.env, GEMINI_TEST_SOURCE: path.dirname(source), GEMINI_TEST_ZIP: selectedPath } });
      assert.equal(await manager.import(owner, 'zip'), true);
      assert.equal(manager.list()[0].name, 'Sample');
      await manager.change(manager.list()[0].key, 'remove');
      selectedPath = path.join(root, 'unsafe.zip');
      await execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Add-Type -AssemblyName System.IO.Compression.FileSystem; $zip = [IO.Compression.ZipFile]::Open($env:GEMINI_TEST_ZIP, 'Create'); $entry = $zip.CreateEntry('../escape.txt'); $zip.Dispose()"], { windowsHide: true, env: { ...process.env, GEMINI_TEST_ZIP: selectedPath } });
      await assert.rejects(manager.import(owner, 'zip'), /Unsafe ZIP path/);
      assert.equal(manager.list().length, 0);
      console.log('PASS: nested ZIP import and ZIP traversal rejection');
    }
    console.log('PASS: import, path boundaries, restart, permission denial/grant/revocation, sender checks, search engine, enable/disable/remove');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });

