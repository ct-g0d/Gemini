const { ipcRenderer, contextBridge } = require('electron');

// Present a Chrome-consistent userAgentData to pages (Google sign-in checks it against Sec-CH-UA).
try {
  const chrome = process.versions.chrome || '144.0.0.0';
  const parts = chrome.split('.');
  while (parts.length < 4) parts.push('0');
  const full = parts.slice(0, 4).join('.');
  const major = full.split('.')[0];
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
    func: (brandsArg, fullListArg, fullVersion) => {
      try {
        const data = {
          brands: brandsArg,
          mobile: false,
          platform: 'Windows',
          getHighEntropyValues: async (hints) => {
            const out = { brands: brandsArg, mobile: false, platform: 'Windows' };
            const asked = Array.isArray(hints) ? hints : [];
            if (asked.includes('platformVersion')) out.platformVersion = '15.0.0';
            if (asked.includes('architecture')) out.architecture = 'x86';
            if (asked.includes('bitness')) out.bitness = '64';
            if (asked.includes('model')) out.model = '';
            if (asked.includes('uaFullVersion')) out.uaFullVersion = fullVersion;
            if (asked.includes('fullVersionList')) out.fullVersionList = fullListArg;
            if (asked.includes('wow64')) out.wow64 = false;
            return out;
          },
          toJSON: () => ({ brands: brandsArg, mobile: false, platform: 'Windows' }),
        };
        Object.defineProperty(Navigator.prototype, 'userAgentData', {
          get: () => data,
          configurable: true,
        });
      } catch {}
    },
    args: [brands, fullVersionList, full],
  });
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
