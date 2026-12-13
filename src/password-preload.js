const { ipcRenderer, contextBridge } = require('electron');

const GOOGLE_AUTH_HOST = /(^|\.)(accounts\.google\.[a-z.]+|accounts\.youtube\.com)$/i;
const FIREFOX_AUTH_VERSION = '137.0';

function googleAuthUserAgent(platform = process.platform) {
  const osToken = platform === 'darwin'
    ? 'Macintosh; Intel Mac OS X 10.15'
    : platform === 'linux'
      ? 'X11; Linux x86_64'
      : 'Windows NT 10.0; Win64; x64';
  return `Mozilla/5.0 (${osToken}; rv:${FIREFOX_AUTH_VERSION}) Gecko/20100101 Firefox/${FIREFOX_AUTH_VERSION}`;
}

// Only patch navigator/UA APIs on HTTP(S) documents; skip about:blank, data:, blob:, error pages.
try {
  const protocol = typeof location === 'object' ? location.protocol : '';
  if (protocol === 'http:' || protocol === 'https:') {
    const hostname = location.hostname || '';
    if (GOOGLE_AUTH_HOST.test(hostname)) {
      contextBridge.executeInMainWorld({
        func: (authUa) => {
          try {
            Object.defineProperty(Navigator.prototype, 'userAgent', { get: () => authUa, configurable: true });
            Object.defineProperty(Navigator.prototype, 'appVersion', { get: () => authUa.replace(/^Mozilla\//, ''), configurable: true });
            Object.defineProperty(Navigator.prototype, 'vendor', { get: () => '', configurable: true });
            try { delete Navigator.prototype.userAgentData; } catch {}
            if ('userAgentData' in navigator) {
              try { Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => undefined, configurable: true }); } catch {}
            }
            try { delete window.chrome; } catch {}
            if ('chrome' in window) {
              try { Object.defineProperty(window, 'chrome', { get: () => undefined, configurable: true }); } catch {}
            }
          } catch {}
        },
        args: [googleAuthUserAgent(process.platform)],
      });
    } else {
      // Present a Chrome-consistent userAgentData matching SessionManager's Sec-CH-UA headers.
      const chrome = process.versions.chrome || '144.0.0.0';
      const parts = chrome.split('.');
      while (parts.length < 4) parts.push('0');
      const full = parts.slice(0, 4).join('.');
      const major = full.split('.')[0];
      const platformName = process.platform === 'darwin' ? 'macOS' : process.platform === 'linux' ? 'Linux' : 'Windows';
      const platformVersion = process.platform === 'win32' ? '15.0.0' : '';
      const brands = [
        { brand: 'Not?A_Brand', version: '99' },
        { brand: 'Google Chrome', version: major },
        { brand: 'Chromium', version: major },
      ];
      const fullVersionList = [
        { brand: 'Not?A_Brand', version: '99.0.0.0' },
        { brand: 'Google Chrome', version: full },
        { brand: 'Chromium', version: full },
      ];
      contextBridge.executeInMainWorld({
        func: (brandsArg, fullListArg, fullVersion, platName, platVer) => {
          try {
            const data = {
              brands: brandsArg,
              mobile: false,
              platform: platName,
              getHighEntropyValues: async (hints) => {
                const out = { brands: brandsArg, mobile: false, platform: platName };
                const asked = Array.isArray(hints) ? hints : [];
                if (asked.includes('platformVersion')) out.platformVersion = platVer;
                if (asked.includes('architecture')) out.architecture = 'x86';
                if (asked.includes('bitness')) out.bitness = '64';
                if (asked.includes('model')) out.model = '';
                if (asked.includes('uaFullVersion')) out.uaFullVersion = fullVersion;
                if (asked.includes('fullVersionList')) out.fullVersionList = fullListArg;
                if (asked.includes('wow64')) out.wow64 = false;
                return out;
              },
              toJSON: () => ({ brands: brandsArg, mobile: false, platform: platName }),
            };
            if (typeof NavigatorUAData !== 'undefined' && NavigatorUAData.prototype) {
              try { Object.setPrototypeOf(data, NavigatorUAData.prototype); } catch {}
            }
            Object.defineProperty(Navigator.prototype, 'userAgentData', {
              get: () => data,
              configurable: true,
            });
          } catch {}
        },
        args: [brands, fullVersionList, full, platformName, platformVersion],
      });
    }
  }
} catch {}

if (process.isMainFrame) {
  function fields(container) {
    const inputs = [...container.querySelectorAll('input')].filter(input => !input.disabled && input.getClientRects().length);
    const password = inputs.find(input => input.type === 'password' && input.autocomplete !== 'new-password');
    const username = inputs.find(input => input.autocomplete === 'username') || inputs.find(input => ['email','text'].includes(input.type));
    return {username,password};
  }
  let offered = '';
  function offer(container) {
    const {username,password} = fields(container);
    if (!password?.value) return;
    const signature = `${username?.value || ''}\0${password.value}`;
    if (signature === offered) return;
    offered = signature;
    ipcRenderer.invoke('passwords:offer',{username:username?.value || '',password:password.value}).catch(() => { offered = ''; });
  }
  document.addEventListener('submit', event => { if (event.isTrusted) offer(event.target); },true);
  document.addEventListener('click', event => {
    const button = event.target.closest('button,input[type=submit]');
    if (event.isTrusted && button?.form && button.type === 'submit') offer(button.form);
  },true);
  document.addEventListener('focusin', async event => {
    if (!event.isTrusted || !(event.target instanceof HTMLInputElement)) return;
    const type = event.target.type;
    if (!['password', 'text', 'email', 'tel'].includes(type)) return;
    const container = event.target.form || document;
    if (type !== 'password' && !container.querySelector('input[type="password"]')) return;
    const {username,password} = fields(container);
    if (!password || password.value || ![username,password].includes(event.target)) return;
    const requestedUsername = username?.value || '';
    const saved = await ipcRenderer.invoke('passwords:fill',requestedUsername).catch(() => null);
    if (!saved || password.value || !password.isConnected || (username?.value || '') !== requestedUsername) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
    for (const [input,value] of [[username,saved.username],[password,saved.password]]) {
      if (!input) continue;
      setter.call(input,value);
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.dispatchEvent(new Event('change',{bubbles:true}));
    }
  });
}
