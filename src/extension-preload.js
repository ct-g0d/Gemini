const { contextBridge, ipcRenderer } = require('electron');
if (location.protocol === 'chrome-extension:' && process.isMainFrame) {
  contextBridge.exposeInMainWorld('geminiExtension', {
    invoke: (method, args) => ipcRenderer.invoke('extensions:bridge', { method, args }),
  });
  contextBridge.executeInMainWorld({ func: () => {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (!/^https?:/.test(request.url)) return nativeFetch(request);
      request.signal.throwIfAborted();
      const id = crypto.randomUUID();
      const abort = () => { window.geminiExtension.invoke('network.abort', { id }).catch(() => {}); };
      const body = request.body ? new Uint8Array(await request.arrayBuffer()) : undefined;
      request.signal.throwIfAborted();
      request.signal.addEventListener('abort', abort, { once: true });
      try {
        const result = await window.geminiExtension.invoke('network.fetch', { id, url: request.url, method: request.method, headers: [...request.headers], body, credentials: request.credentials, redirect: request.redirect, cache: request.cache });
        request.signal.throwIfAborted();
        const response = new Response(request.method === 'HEAD' || [204, 205, 304].includes(result.status) ? null : result.body, { status: result.status, statusText: result.statusText, headers: result.headers });
        Object.defineProperties(response, { url: { value: result.url }, redirected: { value: result.redirected } });
        return response;
      } finally { request.signal.removeEventListener('abort', abort); }
    };
    const invoke = (method, args, callback) => {
      const result = window.geminiExtension.invoke(method, args || {});
      if (callback) {
        result.then(callback, error => {
          const runtime = (chrome.runtime ||= {});
          runtime.lastError = { message: error.message };
          try { callback(); } finally { delete runtime.lastError; }
        });
        return;
      }
      return result;
    };
    const call = method => (args, callback) => {
      if (typeof args === 'function') { callback = args; args = {}; }
      return invoke(method, args, callback);
    };
    for (const [namespace, methods] of Object.entries({
      search: ['query'],
      bookmarks: ['getTree'],
      permissions: ['request', 'contains', 'remove'],
      tabs: ['query', 'create'],
      runtime: ['openOptionsPage'],
    })) {
      chrome[namespace] ||= {};
      for (const method of methods) chrome[namespace][method] = call(`${namespace}.${method}`);
    }
    chrome.tabs.update = (tabId, props, callback) => {
      if (typeof tabId === 'function') {
        callback = tabId; props = {}; tabId = undefined;
      } else if (typeof tabId === 'object' && tabId !== null) {
        callback = typeof props === 'function' ? props : callback;
        props = tabId;
        tabId = undefined;
      } else if (typeof props === 'function') {
        callback = props;
        props = {};
      }
      const payload = { ...(props && typeof props === 'object' ? props : {}) };
      if (tabId !== undefined && tabId !== null) payload.tabId = tabId;
      return invoke('tabs.update', payload, callback);
    };
    if (!chrome.storage?.local) {
      chrome.storage ||= {};
      chrome.storage.local = {
        get: (keys, callback) => {
          if (typeof keys === 'function') { callback = keys; keys = null; }
          return invoke('storage.local.get', { keys: keys ?? null }, callback);
        },
        set: (items, callback) => {
          if (typeof items === 'function') { callback = items; items = {}; }
          return invoke('storage.local.set', { items: items ?? {} }, callback);
        },
        remove: (keys, callback) => {
          if (typeof keys === 'function') { callback = keys; keys = []; }
          return invoke('storage.local.remove', { keys }, callback);
        },
        clear: call('storage.local.clear'),
      };
    }
  } });
}
