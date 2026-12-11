const fs = require('node:fs/promises');
const crypto = require('node:crypto');

function registerPasswordIpc({ ipcMain, appController, safeStorage, filePath }) {
  let loaded;
  let writing = Promise.resolve();
  const pending = new Map();
  const observed = new WeakSet();
  const read = () => loaded ||= fs.readFile(filePath).then(async bytes => JSON.parse((await safeStorage.decryptStringAsync(bytes)).result)).catch(error => {
    loaded = null;
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const mutate = operation => {
    const result = writing.then(async () => {
      const next = operation(await read());
      const bytes = await safeStorage.encryptStringAsync(JSON.stringify(next));
      await fs.writeFile(`${filePath}.tmp`, bytes);
      await fs.rename(`${filePath}.tmp`, filePath);
      loaded = Promise.resolve(next);
      return true;
    });
    writing = result.catch(() => {});
    return result;
  };
  function ownerFor(event, remote = false) {
    const owner = remote ? appController.resolveWebContents(event.sender) : appController.resolveSender(event.sender);
    if (!owner || owner.privateMode || event.senderFrame !== event.sender.mainFrame) throw new Error('Password access denied');
    const trustedShell = event.sender === owner.shellWebContents || owner.overlay?.ownsWebContents(event.sender);
    if (remote ? owner.tabs.getActive()?.view?.webContents !== event.sender : !trustedShell) throw new Error('Password access denied');
    return owner;
  }
  function originOf(sender) {
    const url = new URL(sender.getURL());
    if (!['http:','https:'].includes(url.protocol)) throw new Error('Unsupported password origin');
    return url.origin;
  }
  ipcMain.handle('passwords:offer', async (event, credentials) => {
    const owner = ownerFor(event,true);
    if (!credentials || typeof credentials.username !== 'string' || credentials.username.length > 1024 || typeof credentials.password !== 'string' || !credentials.password || credentials.password.length > 8192) throw new Error('Invalid credentials');
    const origin = originOf(event.sender);
    const records = await read();
    ownerFor(event,true);
    if (originOf(event.sender) !== origin) return false;
    if (records.some(item => item.origin === origin && item.username === credentials.username && item.password === credentials.password)) return false;
    const token = crypto.randomUUID();
    pending.set(event.sender.id, {token,owner,sender:event.sender,origin,username:credentials.username,password:credentials.password});
    if (!observed.has(event.sender)) {
      observed.add(event.sender);
      const senderId = event.sender.id;
      event.sender.once('destroyed', () => pending.delete(senderId));
    }
    owner.overlay.show({surfaceType:'permission',payload:{passwordOffer:{token,origin,username:credentials.username},anchor:{x:owner.browserWindow.getContentSize()[0]-60,y:83,width:0,height:0}}});
    return true;
  });
  ipcMain.handle('passwords:decision', async (event, {token,save} = {}) => {
    const owner = ownerFor(event);
    if (typeof token !== 'string' || typeof save !== 'boolean') throw new Error('Invalid password decision');
    const entry = [...pending.values()].find(item => item.token === token && item.owner === owner);
    if (!entry) return false;
    pending.delete(entry.sender.id);
    if (!save || entry.sender.isDestroyed() || originOf(entry.sender) !== entry.origin) return false;
    return mutate(records => {
      const previous = records.find(item => item.origin === entry.origin && item.username === entry.username);
      return [...records.filter(item => item !== previous),{id:previous?.id || crypto.randomUUID(),origin:entry.origin,username:entry.username,password:entry.password}];
    });
  });
  ipcMain.handle('passwords:fill', async (event, username = '') => {
    ownerFor(event,true);
    if (typeof username !== 'string' || username.length > 1024) throw new Error('Invalid username');
    const origin = originOf(event.sender);
    const matches = (await read()).filter(item => item.origin === origin);
    ownerFor(event,true);
    if (originOf(event.sender) !== origin) return null;
    const selected = username ? matches.find(item => item.username === username) : matches.length === 1 ? matches[0] : null;
    return selected ? {username:selected.username,password:selected.password} : null;
  });
  ipcMain.handle('passwords:list', async event => {
    ownerFor(event);
    return (await read()).map(({id,origin,username}) => ({id,origin,username}));
  });
  ipcMain.handle('passwords:remove', async (event,id) => {
    ownerFor(event);
    if (typeof id !== 'string') throw new Error('Invalid password id');
    return mutate(records => records.filter(item => item.id !== id));
  });
  ipcMain.handle('passwords:export', async event => {
    const owner = ownerFor(event);
    const records = await read();
    const { dialog } = require('electron');
    const result = await dialog.showSaveDialog(owner.browserWindow, { title: '导出密码', defaultPath: 'chatgpt-passwords.csv', filters: [{ name: 'CSV 文件', extensions: ['csv'] }] });
    if (result.canceled || !result.filePath) return false;
    const quote = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const csv = ['origin,username,password', ...records.map((item) => [item.origin, item.username, item.password].map(quote).join(','))].join('\r\n');
    await fs.writeFile(result.filePath, '\uFEFF' + csv, 'utf8');
    return true;
  });
  ipcMain.handle('passwords:import', async (event) => {
    const owner = ownerFor(event);
    const { dialog } = require('electron');
    const result = await dialog.showOpenDialog(owner.browserWindow, {
      title: '导入密码',
      filters: [{ name: 'CSV 文件', extensions: ['csv'] }, { name: '所有文件', extensions: ['*'] }],
      properties: ['openFile'],
    });
    if (result.canceled || !result.filePaths?.length) return { imported: false, count: 0 };
    const content = await fs.readFile(result.filePaths[0], 'utf8');
    const parseCsvLine = (line) => {
      const parts = [];
      let current = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (char === '"') {
          if (inQuotes && line[i + 1] === '"') {
            current += '"';
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (char === ',' && !inQuotes) {
          parts.push(current.trim());
          current = '';
        } else {
          current += char;
        }
      }
      parts.push(current.trim());
      return parts;
    };
    const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
    if (!lines.length) return { imported: true, count: 0 };
    const header = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
    let originIdx = header.indexOf('origin');
    if (originIdx < 0) originIdx = header.indexOf('url');
    const userIdx = header.indexOf('username');
    const passIdx = header.indexOf('password');
    if (originIdx < 0 || userIdx < 0 || passIdx < 0) return { imported: false, count: 0, reason: 'invalid-header' };
    let imported = 0;
    const toAdd = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      const rawOrigin = cols[originIdx] || '';
      const username = cols[userIdx] || '';
      const password = cols[passIdx] || '';
      if (!rawOrigin || !password) continue;
      let origin = '';
      try {
        const u = new URL(rawOrigin.startsWith('http') ? rawOrigin : `https://${rawOrigin}`);
        origin = u.origin;
      } catch {
        continue;
      }
      toAdd.push({ origin, username, password });
    }
    if (toAdd.length) {
      await mutate((records) => {
        for (const item of toAdd) {
          const exists = records.some((r) => r.origin === item.origin && r.username === item.username);
          if (!exists) {
            records.push({ id: crypto.randomUUID(), origin: item.origin, username: item.username, password: item.password });
            imported++;
          }
        }
        return records;
      });
    }
    return { imported: true, count: imported };
  });
}
module.exports = { registerPasswordIpc };
