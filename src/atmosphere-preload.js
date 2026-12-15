'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('atmosphereBridge', Object.freeze({
  onSync: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const h = (_e, payload) => cb(payload);
    ipcRenderer.on('atmosphere:sync', h);
    return () => ipcRenderer.removeListener('atmosphere:sync', h);
  },
  onPulse: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const h = (_e, kind) => cb(kind);
    ipcRenderer.on('atmosphere:pulse', h);
    return () => ipcRenderer.removeListener('atmosphere:pulse', h);
  },
  ready: () => ipcRenderer.send('atmosphere:ready'),
}));
