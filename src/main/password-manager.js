const fs = require('node:fs/promises');
const crypto = require('node:crypto');

function registerPasswordIpc({ ipcMain, appController, safeStorage, filePath }) {
  let loaded, writing = Promise.resolve();
  const pending = new Map(), observed = new WeakSet();
  if (appController) {
    appController.pendingPasswordDismiss = (token) => {
      for (const [id, entry] of pending) if (entry.token === token) { pending.delete(id); break; }
    };
  }
  const read = () => loaded ||= fs.readFile(filePath).then(async bytes => JSON.parse((await safeStorage.decryptStringAsync(bytes)).result)).catch(err => {
    loaded = null;
    if (err.code === 'ENOENT') return [];
    throw err;
  });
  const mutate = op => {
    const res = writing.then(async () => {
      const next = op(await read());
      await fs.writeFile(`${filePath}.tmp`, await safeStorage.encryptStringAsync(JSON.stringify(next)));
      await fs.rename(`${filePath}.tmp`, filePath);
      loaded = Promise.resolve(next);
      return true;
    });
    writing = res.catch(() => {});
    return res;
  };
  const ownerFor = (event, remote = false) => {
    const owner = remote ? appController.resolveWebContents(event.sender) : appController.resolveSender(event.sender);
    if (!owner || owner.privateMode || event.senderFrame !== event.sender.mainFrame) throw new Error('Password access denied');
    const trusted = event.sender === owner.shellWebContents || owner.overlay?.ownsWebContents(event.sender);
    if (remote ? owner.tabs.getActive()?.view?.webContents !== event.sender : !trusted) throw new Error('Password access denied');
    return owner;
  };
  const originOf = sender => {
    const url = new URL(sender.getURL());
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Unsupported password origin');
    return url.origin;
  };
  const parseCsvLine = line => {
    const parts = [];
    let cur = '', inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') inQuotes && line[i + 1] === '"' ? (cur += '"', i++) : (inQuotes = !inQuotes);
      else if (c === ',' && !inQuotes) { parts.push(cur.trim()); cur = ''; }
      else cur += c;
    }
    return [...parts, cur.trim()];
  };

  ipcMain.handle('passwords:offer', async (event, creds) => {
    const owner = ownerFor(event, true);
    if (!creds || typeof creds.username !== 'string' || creds.username.length > 1024 || typeof creds.password !== 'string' || !creds.password || creds.password.length > 8192) throw new Error('Invalid credentials');
    const origin = originOf(event.sender), records = await read();
    ownerFor(event, true);
    if (originOf(event.sender) !== origin || records.some(r => r.origin === origin && r.username === creds.username && r.password === creds.password)) return false;
    const token = crypto.randomUUID();
    pending.set(event.sender.id, { token, owner, sender: event.sender, origin, username: creds.username, password: creds.password });
    if (!observed.has(event.sender)) {
      observed.add(event.sender);
      const id = event.sender.id;
      event.sender.once('destroyed', () => pending.delete(id));
    }
    const shown = owner.overlay?.show?.({ surfaceType: 'permission', payload: { passwordOffer: { token, origin, username: creds.username }, anchor: { x: owner.browserWindow.getContentSize()[0] - 60, y: 83, width: 0, height: 0 } } });
    if (!shown) { pending.delete(event.sender.id); return false; }
    return true;
  });
  ipcMain.handle('passwords:decision', async (event, { token, save } = {}) => {
    const owner = ownerFor(event);
    if (typeof token !== 'string' || typeof save !== 'boolean') throw new Error('Invalid password decision');
    const entry = [...pending.values()].find(i => i.token === token && i.owner === owner);
    if (!entry) return false;
    pending.delete(entry.sender.id);
    if (!save || entry.sender.isDestroyed() || originOf(entry.sender) !== entry.origin) return false;
    return mutate(records => {
      const prev = records.find(r => r.origin === entry.origin && r.username === entry.username);
      return [...records.filter(r => r !== prev), { id: prev?.id || crypto.randomUUID(), origin: entry.origin, username: entry.username, password: entry.password }];
    });
  });
  ipcMain.handle('passwords:fill', async (event, arg = '') => {
    ownerFor(event, true);
    let username = '';
    let requestedOrigin = null;
    let requestedId = null;
    if (typeof arg === 'string') {
      username = arg;
    } else if (arg && typeof arg === 'object') {
      if (arg.username !== undefined && typeof arg.username !== 'string') throw new Error('Invalid username');
      username = arg.username || '';
      if (arg.origin !== undefined && typeof arg.origin !== 'string') throw new Error('Invalid origin');
      requestedOrigin = arg.origin || null;
      if (arg.id !== undefined && typeof arg.id !== 'string') throw new Error('Invalid password id');
      requestedId = arg.id || null;
    } else if (arg != null) {
      throw new Error('Invalid username');
    }
    if (username.length > 1024) throw new Error('Invalid username');
    const origin = originOf(event.sender), matches = (await read()).filter(r => r.origin === origin);
    ownerFor(event, true);
    if (originOf(event.sender) !== origin) return null;
    if (requestedOrigin && requestedOrigin !== origin) return null;
    if (!requestedId && !username && matches.length > 1) {
      return { multiple: true, accounts: matches.map(m => ({ id: m.id, username: m.username })) };
    }
    const selected = requestedId
      ? matches.find(r => r.id === requestedId)
      : username
        ? matches.find(r => r.username === username)
        : matches.length === 1
          ? matches[0]
          : null;
    return selected ? { username: selected.username, password: selected.password } : null;
  });
  ipcMain.handle('passwords:list', async event => (ownerFor(event), (await read()).map(({ id, origin, username }) => ({ id, origin, username }))));
  ipcMain.handle('passwords:remove', async (event, id) => {
    ownerFor(event);
    if (typeof id !== 'string') throw new Error('Invalid password id');
    return mutate(records => records.filter(r => r.id !== id));
  });
  ipcMain.handle('passwords:export', async event => {
    const owner = ownerFor(event), records = await read(), { dialog } = require('electron');
    owner.beginNativeDialog?.();
    let res;
    try { res = await dialog.showSaveDialog(owner.browserWindow, { title: 'Export passwords', defaultPath: 'chatgpt-passwords.csv', filters: [{ name: 'CSV files', extensions: ['csv'] }] }); }
    finally { owner.endNativeDialog?.(); }
    const { canceled, filePath: outPath } = res;
    if (canceled || !outPath) return false;
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    await fs.writeFile(outPath, '\uFEFF' + ['origin,username,password', ...records.map(r => [r.origin, r.username, r.password].map(q).join(','))].join('\r\n'), 'utf8');
    return true;
  });
  ipcMain.handle('passwords:import', async event => {
    const owner = ownerFor(event), { dialog } = require('electron');
    owner.beginNativeDialog?.();
    let res;
    try { res = await dialog.showOpenDialog(owner.browserWindow, { title: 'Import passwords', filters: [{ name: 'CSV files', extensions: ['csv'] }, { name: 'All files', extensions: ['*'] }], properties: ['openFile'] }); }
    finally { owner.endNativeDialog?.(); }
    const { canceled, filePaths } = res;
    if (canceled || !filePaths?.length) return { imported: false, count: 0 };
    const lines = (await fs.readFile(filePaths[0], 'utf8')).replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
    if (!lines.length) return { imported: true, count: 0 };
    const hdr = parseCsvLine(lines[0]).map(h => h.toLowerCase());
    const oi = hdr.includes('origin') ? hdr.indexOf('origin') : hdr.indexOf('url'), ui = hdr.indexOf('username'), pi = hdr.indexOf('password');
    if (oi < 0 || ui < 0 || pi < 0) return { imported: false, count: 0, reason: 'invalid-header' };
    const toAdd = lines.slice(1).flatMap(line => {
      const cols = parseCsvLine(line), raw = cols[oi] || '', username = cols[ui] || '', password = cols[pi] || '';
      if (!raw || !password) return [];
      try { return [{ origin: new URL(raw.startsWith('http') ? raw : `https://${raw}`).origin, username, password }]; } catch { return []; }
    });
    let count = 0;
    if (toAdd.length) await mutate(records => {
      for (const item of toAdd) if (!records.some(r => r.origin === item.origin && r.username === item.username)) { records.push({ id: crypto.randomUUID(), ...item }); count++; }
      return records;
    });
    return { imported: true, count };
  });
}
module.exports = { registerPasswordIpc };
