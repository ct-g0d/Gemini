const { contextBridge, ipcRenderer } = require('electron');
if (location.protocol === 'chrome-extension:' && process.isMainFrame) {
  contextBridge.exposeInMainWorld('geminiExtension', {
    invoke: (method, args) => ipcRenderer.invoke('extensions:bridge', method, args),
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
    const call = method => (args, callback) => {
      if (typeof args === 'function') { callback = args; args = {}; }
      const result = window.geminiExtension.invoke(method, args || {});
      if (callback) { result.then(callback, error => { chrome.runtime.lastError = { message: error.message }; callback(); delete chrome.runtime.lastError; }); return; }
      return result;
    };
    for (const [namespace, methods] of Object.entries({ search: ['query'], bookmarks: ['getTree'], permissions: ['request', 'contains', 'remove'], tabs: ['query'] })) {
      chrome[namespace] ||= {};
      for (const method of methods) chrome[namespace][method] = call(`${namespace}.${method}`);
    }
  } });
}
