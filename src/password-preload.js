const { ipcRenderer, contextBridge } = require('electron');

const GOOGLE_AUTH_HOST = /(^|\.)(accounts\.google\.[a-z.]+|accounts\.youtube\.com|myaccount\.google\.[a-z.]+|gds\.google\.com)$/i;
const FIREFOX_AUTH_VERSION = '137.0';
let isGoogleAuthContext = false;

// Patch navigator/UA APIs on HTTP(S) documents AND about: subframes inside Google auth tabs.
try {
  const protocol = typeof location === 'object' ? location.protocol : '';
  const hostname = typeof location === 'object' ? (location.hostname || '') : '';
  const isGoogleHost = GOOGLE_AUTH_HOST.test(hostname);
  const isLoopbackHost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  const nativeFirefoxUa = typeof navigator === 'object' && /\bFirefox\//.test(navigator.userAgent || '');
  isGoogleAuthContext = isGoogleHost || ((protocol === 'about:' || isLoopbackHost) && nativeFirefoxUa);

  if (isGoogleAuthContext && ['http:', 'https:', 'about:'].includes(protocol)) {
    const osToken = { darwin: 'Macintosh; Intel Mac OS X 10.15', linux: 'X11; Linux x86_64' }[process.platform] || 'Windows NT 10.0; Win64; x64';
    const authUa = `Mozilla/5.0 (${osToken}; rv:${FIREFOX_AUTH_VERSION}) Gecko/20100101 Firefox/${FIREFOX_AUTH_VERSION}`;
    contextBridge.executeInMainWorld({
      func: (ua, alreadyNativeFirefox) => {
        const def = (obj, k, get) => Object.defineProperty(obj, k, { get, configurable: true });
        const cleanRealm = win => { try {
          const navProto = win?.Navigator?.prototype;
          if (!navProto) return;
          if (!alreadyNativeFirefox) { def(navProto, 'userAgent', () => ua); def(navProto, 'appVersion', () => ua.replace(/^Mozilla\//, '')); }
          if (win.navigator?.vendor) def(navProto, 'vendor', () => '');
          try { delete navProto.userAgentData; } catch {}
          if (win.navigator && 'userAgentData' in win.navigator) try { def(navProto, 'userAgentData', () => undefined); } catch {}
          try { delete win.chrome; } catch {}
          if ('chrome' in win) try { def(win, 'chrome', () => undefined); } catch {}
        } catch {} };
        cleanRealm(window);
        try {
          const desc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
          if (desc && typeof desc.get === 'function') def(HTMLIFrameElement.prototype, 'contentWindow', function () { const win = desc.get.call(this); cleanRealm(win); return win; });
        } catch {}
      },
      args: [authUa, nativeFirefoxUa],
    });
  } else if (nativeFirefoxUa && (protocol === 'http:' || protocol === 'https:')) {
    // Landed on a relying party via 302 redirect out of Google auth before the next navigation resets native UA:
    // keep window.chrome / navigator.userAgentData intact and expose Chrome navigator.userAgent immediately.
    const chromeVer = process.versions.chrome || '144.0.0.0';
    const osToken = { darwin: 'Macintosh; Intel Mac OS X 10_15_7', linux: 'X11; Linux x86_64' }[process.platform] || 'Windows NT 10.0; Win64; x64';
    const chromeUa = `Mozilla/5.0 (${osToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVer} Safari/537.36`;
    contextBridge.executeInMainWorld({
      func: (ua) => {
        try {
          const navProto = Navigator.prototype;
          Object.defineProperty(navProto, 'userAgent', { get: () => ua, configurable: true });
          Object.defineProperty(navProto, 'appVersion', { get: () => ua.replace(/^Mozilla\//, ''), configurable: true });
          Object.defineProperty(navProto, 'vendor', { get: () => 'Google Inc.', configurable: true });
        } catch {}
      },
      args: [chromeUa],
    });
  }
} catch {}

// Skip password autofill/offer listeners on Google auth hosts so BotGuard integrity stays untouched.
if (process.isMainFrame && !isGoogleAuthContext) {
  const fields = container => {
    const pwNodes = container.querySelectorAll('input[type="password"]');
    if (!pwNodes.length) return { username: null, password: null };
    let password = null;
    for (let i = 0; i < pwNodes.length; i++) {
      const el = pwNodes[i];
      if (!el.disabled && el.autocomplete !== 'new-password' && el.getClientRects().length) { password = el; break; }
    }
    if (!password) return { username: null, password: null };
    const inputs = [...container.querySelectorAll('input')].filter(i => !i.disabled && i.getClientRects().length);
    const username = inputs.find(i => i.autocomplete === 'username') || inputs.find(i => ['email', 'text'].includes(i.type));
    return { username, password };
  };
  let offered = '';
  const offer = container => {
    const { username, password } = fields(container);
    if (!password?.value) return;
    const sig = `${username?.value || ''}\0${password.value}`;
    if (sig === offered) return;
    offered = sig;
    ipcRenderer.invoke('passwords:offer', { username: username?.value || '', password: password.value }).catch(() => { offered = ''; });
  };
  document.addEventListener('submit', e => { if (e.isTrusted) offer(e.target); }, true);
  document.addEventListener('click', e => {
    const btn = e.target.closest('button,input[type=submit]');
    if (e.isTrusted && btn?.form && btn.type === 'submit') offer(btn.form);
  }, true);
  document.addEventListener('focusin', async e => {
    if (!e.isTrusted || !(e.target instanceof HTMLInputElement)) return;
    const { type } = e.target;
    if (!['password', 'text', 'email', 'tel'].includes(type)) return;
    const container = e.target.form || document;
    if (type !== 'password' && !container.querySelector('input[type="password"]')) return;
    const { username, password } = fields(container);
    if (!password || password.value || ![username, password].includes(e.target)) return;
    const reqUser = username?.value || '';
    const saved = await ipcRenderer.invoke('passwords:fill', reqUser).catch(() => null);
    if (!saved || password.value || !password.isConnected || (username?.value || '') !== reqUser) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (const [input, val] of [[username, saved.username], [password, saved.password]]) if (input) {
      setter.call(input, val);
      ['input', 'change'].forEach(t => input.dispatchEvent(new Event(t, { bubbles: true })));
    }
  });
}
