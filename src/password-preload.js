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
  } else if (protocol === 'http:' || protocol === 'https:') {
    const chromeVer = process.versions.chrome || '144.0.0.0';
    const chromeMajor = chromeVer.split('.')[0] || '144';
    const osToken = { darwin: 'Macintosh; Intel Mac OS X 10_15_7', linux: 'X11; Linux x86_64' }[process.platform] || 'Windows NT 10.0; Win64; x64';
    const chromeUa = `Mozilla/5.0 (${osToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVer} Safari/537.36`;
    contextBridge.executeInMainWorld({
      func: (ua, fullVer, majorVer, fixFirefoxUa) => {
        const patchedRealms = new WeakSet();
        const ensureGoogleChromeBrand = (list, fallbackVer) => {
          if (!Array.isArray(list)) return list;
          if (list.some((b) => b && b.brand === 'Google Chrome')) return list;
          const chrom = list.find((b) => b && b.brand === 'Chromium');
          const ver = chrom?.version || fallbackVer;
          return [...list, { brand: 'Google Chrome', version: ver }];
        };
        const patchRealm = (win) => {
          try {
            if (!win || patchedRealms.has(win)) return;
            patchedRealms.add(win);
            if (fixFirefoxUa && win.Navigator?.prototype) {
              const navProto = win.Navigator.prototype;
              Object.defineProperty(navProto, 'userAgent', { get: () => ua, configurable: true });
              Object.defineProperty(navProto, 'appVersion', { get: () => ua.replace(/^Mozilla\//, ''), configurable: true });
              Object.defineProperty(navProto, 'vendor', { get: () => 'Google Inc.', configurable: true });
            }
            const uadProto = win.NavigatorUAData?.prototype;
            if (uadProto) {
              const brandsDesc = Object.getOwnPropertyDescriptor(uadProto, 'brands');
              if (brandsDesc && typeof brandsDesc.get === 'function') {
                Object.defineProperty(uadProto, 'brands', {
                  get() { return ensureGoogleChromeBrand(brandsDesc.get.call(this), majorVer); },
                  enumerable: true,
                  configurable: true,
                });
              }
              const origHigh = uadProto.getHighEntropyValues;
              if (typeof origHigh === 'function') {
                Object.defineProperty(uadProto, 'getHighEntropyValues', {
                  value(hints) {
                    return origHigh.call(this, hints).then((res) => {
                      if (!res || typeof res !== 'object') return res;
                      const out = { ...res };
                      if (Array.isArray(out.brands)) out.brands = ensureGoogleChromeBrand(out.brands, majorVer);
                      if (Array.isArray(out.fullVersionList)) out.fullVersionList = ensureGoogleChromeBrand(out.fullVersionList, fullVer);
                      return out;
                    });
                  },
                  writable: true,
                  configurable: true,
                });
              }
            }
          } catch {}
        };
        patchRealm(window);
        try {
          const desc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
          if (desc && typeof desc.get === 'function') {
            Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
              get() {
                const win = desc.get.call(this);
                patchRealm(win);
                return win;
              },
              configurable: true,
            });
          }
        } catch {}
      },
      args: [chromeUa, chromeVer, chromeMajor, nativeFirefoxUa],
    });
  }
} catch {}

// Skip password autofill/offer listeners on Google auth hosts so BotGuard integrity stays untouched.
if (process.isMainFrame && !isGoogleAuthContext) {
  const PENDING_USER_TTL_MS = 5 * 60 * 1000;
  const memoryPendingUsers = new Map();
  const boundShadowRoots = new WeakSet();

  const currentOrigin = () => {
    try { return typeof location === 'object' && location.origin && location.origin !== 'null' ? location.origin : ''; }
    catch { return ''; }
  };

  const rememberUsername = (value) => {
    const clean = typeof value === 'string' ? value.trim() : '';
    const origin = currentOrigin();
    if (!clean || !origin || clean.length > 1024) return;
    memoryPendingUsers.set(origin, { origin, username: clean, at: Date.now() });
  };

  const getRememberedUsername = () => {
    const origin = currentOrigin();
    if (!origin) return '';
    const now = Date.now();
    const mem = memoryPendingUsers.get(origin);
    if (mem && (now - mem.at) <= PENDING_USER_TTL_MS) return mem.username;
    if (mem) memoryPendingUsers.delete(origin);
    return '';
  };

  const clearRememberedUsername = () => {
    const origin = currentOrigin();
    if (origin) memoryPendingUsers.delete(origin);
  };

  const eventTarget = (e) => {
    try {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : null;
      if (path && path.length) return path[0];
    } catch {}
    return e.target;
  };

  const attachShadowSubmit = (sr) => {
    if (!sr || boundShadowRoots.has(sr)) return;
    boundShadowRoots.add(sr);
    try {
      sr.addEventListener('submit', e => {
        if (e.isTrusted) handleSubmitLike(eventTarget(e) || sr);
      }, true);
    } catch {}
  };

  const MAX_SHADOW_WALK_NODES = 300;
  const queryAllDeep = (root, selector, out = [], budget = null) => {
    if (!root) return out;
    const state = budget || { remaining: MAX_SHADOW_WALK_NODES, allowShadowScan: root !== document };
    try {
      if (root.shadowRoot) {
        attachShadowSubmit(root.shadowRoot);
        queryAllDeep(root.shadowRoot, selector, out, state);
      }
      if (typeof root.querySelectorAll === 'function') {
        const matched = root.querySelectorAll(selector);
        for (let i = 0; i < matched.length; i++) out.push(matched[i]);
        if (state.allowShadowScan && state.remaining > 0) {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
          let node = walker.nextNode();
          while (node && state.remaining > 0) {
            state.remaining -= 1;
            const sr = node.shadowRoot;
            if (sr) {
              attachShadowSubmit(sr);
              queryAllDeep(sr, selector, out, state);
            }
            node = walker.nextNode();
          }
        }
      }
    } catch {}
    return out;
  };

  const hasPasswordFieldFast = (scope) => {
    if (!scope || typeof scope.querySelector !== 'function') return false;
    try {
      if (scope.querySelector('input[type="password"]')) return true;
      if (scope !== document) return queryAllDeep(scope, 'input[type="password"]').length > 0;
    } catch {}
    return false;
  };

  const isInteractiveInput = (el) => el instanceof HTMLInputElement && !el.disabled && !el.readOnly;
  const isVisibleInput = (el) => isInteractiveInput(el) && el.getClientRects().length > 0;

  const hasAuthAutocomplete = (el) => {
    const ac = (el?.getAttribute?.('autocomplete') || el?.autocomplete || '').trim().toLowerCase();
    return /(?:^|\s)(username|email|login)(?:\s|$)/.test(ac);
  };

  const isInAuthLikeForm = (el) => {
    if (!el) return false;
    if (hasAuthAutocomplete(el)) return true;
    const form = el.form;
    if (!form) return false;
    if (hasPasswordFieldFast(form)) return true;
    try {
      const acInputs = form.querySelectorAll('input[autocomplete]');
      for (let i = 0; i < acInputs.length; i++) if (hasAuthAutocomplete(acInputs[i])) return true;
    } catch {}
    return false;
  };

  const isUsernameCandidate = (el, { checkLayout = true } = {}) => {
    if (!(checkLayout ? isVisibleInput(el) : isInteractiveInput(el))) return false;
    if (el.autocomplete === 'username' || el.autocomplete === 'email' || el.type === 'email') return true;
    if (el.type === 'text' || el.type === 'tel') {
      const hint = `${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${el.autocomplete || ''} ${el.getAttribute?.('aria-label') || ''}`;
      return /(user|email|mail|login|account|identifier|handle|phone|member)/i.test(hint);
    }
    return false;
  };

  const findUsernameInput = (inputs, { allowPlainText = false } = {}) => (
    inputs.find(i => i.autocomplete === 'username')
    || inputs.find(i => i.autocomplete === 'email' || i.type === 'email')
    || inputs.find(i => isUsernameCandidate(i))
    || (allowPlainText ? inputs.find(i => i.type === 'text') : null)
    || null
  );

  const fields = (container, { includeNewPassword = false } = {}) => {
    const scope = container || document;
    const pwNodes = queryAllDeep(scope, 'input[type="password"]');
    if (!pwNodes.length) return { username: null, password: null };
    let password = null;
    for (let i = 0; i < pwNodes.length; i++) {
      const el = pwNodes[i];
      if (!el.disabled && !el.readOnly && (includeNewPassword || el.autocomplete !== 'new-password') && el.getClientRects().length) {
        password = el;
        break;
      }
    }
    if (!password) return { username: null, password: null };
    const userScope = scope instanceof HTMLFormElement ? scope : (password.form || password.getRootNode?.() || scope);
    const inputs = queryAllDeep(userScope, 'input').filter(isVisibleInput);
    const username = findUsernameInput(inputs, { allowPlainText: userScope instanceof HTMLFormElement });
    return { username, password };
  };

  const fillInput = (input, val) => {
    if (!input || !input.isConnected) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(input, val);
    else input.value = val;
    ['input', 'change'].forEach(t => input.dispatchEvent(new Event(t, { bubbles: true, composed: true })));
  };

  const randomIndex = (max) => {
    const limit = Math.floor(0x100000000 / max) * max;
    const buf = new Uint32Array(1);
    while (true) {
      crypto.getRandomValues(buf);
      if (buf[0] < limit) return buf[0] % max;
    }
  };

  const generateStrongPassword = (length = 20) => {
    const lower = 'abcdefghijkmnopqrstuvwxyz';
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const digits = '23456789';
    const symbols = '!@#$%^&*()-_=+[]{}?';
    const all = lower + upper + digits + symbols;
    const chars = [
      lower[randomIndex(lower.length)],
      upper[randomIndex(upper.length)],
      digits[randomIndex(digits.length)],
      symbols[randomIndex(symbols.length)],
    ];
    while (chars.length < length) chars.push(all[randomIndex(all.length)]);
    for (let i = chars.length - 1; i > 0; i--) {
      const j = randomIndex(i + 1);
      const tmp = chars[i];
      chars[i] = chars[j];
      chars[j] = tmp;
    }
    return chars.join('');
  };

  const findConfirmPasswordInputs = (target) => {
    const inForm = Boolean(target.form);
    const scope = target.form || target.getRootNode?.() || document;
    const pwInputs = queryAllDeep(scope, 'input[type="password"]').filter(el => el !== target && isVisibleInput(el));
    if (!pwInputs.length) return [];
    const confirmRe = /(confirm|verify|repeat|retype|again|match)/i;
    const matched = pwInputs.filter(el => {
      const hint = `${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${el.getAttribute?.('aria-label') || ''}`;
      return confirmRe.test(hint);
    });
    if (matched.length) return matched;
    if (inForm) {
      const emptyNewPw = pwInputs.filter(el => el.autocomplete === 'new-password' && !el.value);
      if (emptyNewPw.length === 1) return emptyNewPw;
    }
    return [];
  };

  let activePopover = null;

  const dismissPopover = () => {
    if (!activePopover) return;
    const { host, cleanup } = activePopover;
    activePopover = null;
    try { cleanup(); } catch {}
    try { host.remove(); } catch {}
  };

  const showPopover = (anchorInput, { title, items }) => {
    dismissPopover();
    if (!anchorInput || !anchorInput.isConnected || !items?.length) return;
    const mount = document.documentElement || document.body;
    if (!mount) return;

    const host = document.createElement('div');
    host.setAttribute('data-surfex-pw-popover', '1');
    host.style.cssText = 'position:fixed;z-index:2147483647;margin:0;padding:0;border:0;background:transparent;pointer-events:auto;';
    const shadow = host.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; }
      .panel {
        box-sizing: border-box;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 13px;
        line-height: 1.35;
        color: #18181b;
        background: #ffffff;
        border: 1px solid rgba(24, 24, 27, 0.14);
        border-radius: 10px;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.14), 0 2px 6px rgba(0, 0, 0, 0.06);
        padding: 4px;
        min-width: 240px;
        max-width: 340px;
        max-height: 260px;
        overflow-y: auto;
      }
      .hdr {
        font-size: 11px;
        font-weight: 600;
        color: #71717a;
        padding: 6px 10px 4px;
        user-select: none;
      }
      .row {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        width: 100%;
        box-sizing: border-box;
        border: 0;
        border-radius: 7px;
        background: transparent;
        color: inherit;
        font: inherit;
        text-align: left;
        padding: 7px 10px;
        cursor: pointer;
        outline: none;
      }
      .row:hover, .row:focus-visible, .row[data-active="1"] {
        background: rgba(24, 24, 27, 0.07);
      }
      .primary {
        font-weight: 500;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 100%;
      }
      .sub {
        font-size: 11px;
        color: #71717a;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 100%;
      }
      @media (prefers-color-scheme: dark) {
        .panel {
          color: #f4f4f5;
          background: #1c1c1f;
          border-color: rgba(255, 255, 255, 0.14);
          box-shadow: 0 12px 32px rgba(0, 0, 0, 0.48), 0 2px 8px rgba(0, 0, 0, 0.3);
        }
        .hdr, .sub { color: #a1a1aa; }
        .row:hover, .row:focus-visible, .row[data-active="1"] {
          background: rgba(255, 255, 255, 0.1);
        }
      }
    `;

    const panel = document.createElement('div');
    panel.className = 'panel';
    panel.setAttribute('role', 'listbox');

    if (title) {
      const hdr = document.createElement('div');
      hdr.className = 'hdr';
      hdr.textContent = title;
      panel.appendChild(hdr);
    }

    const buttons = [];
    let activeIdx = -1;
    const setActive = (idx) => {
      activeIdx = idx;
      buttons.forEach((b, i) => b.setAttribute('data-active', i === idx ? '1' : '0'));
    };

    items.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'row';
      btn.setAttribute('role', 'option');
      const primary = document.createElement('span');
      primary.className = 'primary';
      primary.textContent = item.label;
      btn.appendChild(primary);
      if (item.sublabel) {
        const sub = document.createElement('span');
        sub.className = 'sub';
        sub.textContent = item.sublabel;
        btn.appendChild(sub);
      }
      btn.addEventListener('mousedown', e => { e.preventDefault(); });
      btn.addEventListener('mouseenter', () => setActive(idx));
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        dismissPopover();
        item.onSelect();
      });
      buttons.push(btn);
      panel.appendChild(btn);
    });

    shadow.appendChild(style);
    shadow.appendChild(panel);
    mount.appendChild(host);

    const position = () => {
      if (!anchorInput.isConnected) { dismissPopover(); return; }
      const rect = anchorInput.getBoundingClientRect();
      if (!rect.width && !rect.height) { dismissPopover(); return; }
      const panelWidth = Math.min(340, Math.max(rect.width, 240), Math.max(200, window.innerWidth - 16));
      panel.style.width = `${Math.round(panelWidth)}px`;
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - panelWidth - 8));
      const panelHeight = panel.offsetHeight || 120;
      const spaceBelow = window.innerHeight - rect.bottom - 8;
      const top = spaceBelow >= panelHeight || spaceBelow >= rect.top
        ? Math.min(rect.bottom + 4, Math.max(8, window.innerHeight - panelHeight - 8))
        : Math.max(8, rect.top - panelHeight - 4);
      host.style.left = `${Math.round(left)}px`;
      host.style.top = `${Math.round(top)}px`;
    };
    position();

    const onKeyDown = (e) => {
      if (e.key === 'Escape' || e.key === 'Tab') {
        dismissPopover();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActive((activeIdx + 1) % buttons.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActive((activeIdx - 1 + buttons.length) % buttons.length);
      } else if (e.key === 'Enter' && activeIdx >= 0 && buttons[activeIdx]) {
        e.preventDefault();
        buttons[activeIdx].click();
      }
    };
    const onPointerDown = (e) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
      if (path.includes(host) || path.includes(anchorInput)) return;
      dismissPopover();
    };
    const onFocusOut = (e) => {
      const next = e.relatedTarget;
      if (next && (next === host || host.contains(next))) return;
      dismissPopover();
    };
    const onViewportChange = () => dismissPopover();

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    anchorInput.addEventListener('focusout', onFocusOut);
    window.addEventListener('resize', onViewportChange, true);
    window.addEventListener('scroll', onViewportChange, true);

    activePopover = {
      host,
      anchorInput,
      cleanup: () => {
        document.removeEventListener('keydown', onKeyDown, true);
        document.removeEventListener('pointerdown', onPointerDown, true);
        anchorInput.removeEventListener('focusout', onFocusOut);
        window.removeEventListener('resize', onViewportChange, true);
        window.removeEventListener('scroll', onViewportChange, true);
      },
    };
  };

  let offered = '';
  const offer = (container) => {
    const { username, password } = fields(container, { includeNewPassword: true });
    if (!password?.value) return;
    const directUser = username?.value?.trim() || '';
    const resolvedUser = directUser || getRememberedUsername();
    const sig = `${resolvedUser}\0${password.value}`;
    if (sig === offered) return;
    offered = sig;
    ipcRenderer.invoke('passwords:offer', { username: resolvedUser, password: password.value })
      .then((ok) => { if (ok && !directUser && resolvedUser) clearRememberedUsername(); })
      .catch(() => { offered = ''; });
  };

  const captureStepOneUsername = (container) => {
    const scope = container || document;
    const selector = scope === document
      ? 'input[autocomplete="username"], input[autocomplete="email"], input[type="email"]'
      : 'input';
    const inputs = queryAllDeep(scope, selector).filter(isVisibleInput);
    const userInput = findUsernameInput(inputs);
    if (userInput && isInAuthLikeForm(userInput) && userInput.value.trim()) rememberUsername(userInput.value.trim());
  };

  const handleSubmitLike = (container) => {
    const scope = container || document;
    if (scope === document && !hasPasswordFieldFast(scope)) {
      captureStepOneUsername(scope);
      return;
    }
    const { username, password } = fields(scope, { includeNewPassword: true });
    if (username?.value?.trim() && (password || isInAuthLikeForm(username))) rememberUsername(username.value.trim());
    if (password?.value) offer(scope);
    else captureStepOneUsername(scope);
  };

  const findSubmitButton = (e) => {
    try {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
      for (let i = 0; i < path.length; i++) {
        const node = path[i];
        if (node instanceof Element && node.matches?.('button,input[type="submit"]')) return node;
      }
    } catch {}
    const t = eventTarget(e);
    return t instanceof Element ? t.closest?.('button,input[type="submit"]') : null;
  };

  document.addEventListener('input', e => {
    const target = eventTarget(e);
    if (isUsernameCandidate(target, { checkLayout: false }) && isInAuthLikeForm(target) && target.value.trim()) rememberUsername(target.value.trim());
  }, true);

  document.addEventListener('change', e => {
    const target = eventTarget(e);
    if (isUsernameCandidate(target, { checkLayout: false }) && isInAuthLikeForm(target) && target.value.trim()) rememberUsername(target.value.trim());
  }, true);

  document.addEventListener('submit', e => {
    if (e.isTrusted) handleSubmitLike(eventTarget(e) || document);
  }, true);

  document.addEventListener('click', e => {
    if (!e.isTrusted) return;
    const btn = findSubmitButton(e);
    if (!btn) return;
    if (btn.form && btn.type === 'submit') {
      handleSubmitLike(btn.form);
    } else if (btn.type === 'submit') {
      const root = btn.getRootNode?.();
      const scope = root instanceof ShadowRoot ? root : document;
      const hit = scope.querySelector?.('input[type="password"], input[autocomplete="username"], input[autocomplete="email"], input[type="email"]');
      if (hit) {
        if (hit.type === 'password') handleSubmitLike(scope);
        else if (isInteractiveInput(hit) && hit.value.trim()) rememberUsername(hit.value.trim());
      }
    }
  }, true);

  document.addEventListener('focusin', async e => {
    const target = eventTarget(e);
    if (!e.isTrusted || !(target instanceof HTMLInputElement)) return;
    const rootNode = target.getRootNode?.();
    if (rootNode instanceof ShadowRoot) attachShadowSubmit(rootNode);
    const { type } = target;
    if (!['password', 'text', 'email', 'tel'].includes(type)) return;

    if (type === 'password' && target.autocomplete === 'new-password' && !target.disabled && !target.readOnly && !target.value && target.getClientRects().length) {
      showPopover(target, {
        title: 'Password suggestion',
        items: [{
          label: 'Generate strong password',
          sublabel: '20 characters, mixed letters, numbers & symbols',
          onSelect: () => {
            const generated = generateStrongPassword(20);
            fillInput(target, generated);
            for (const confirmEl of findConfirmPasswordInputs(target)) fillInput(confirmEl, generated);
          },
        }],
      });
      return;
    }

    const container = target.form || (rootNode instanceof ShadowRoot ? rootNode : document);
    if (type !== 'password' && !hasPasswordFieldFast(container)) return;
    const { username, password } = fields(container);
    if (!password || password.value || ![username, password].includes(target)) return;
    const reqUser = username?.value || '';
    const saved = await ipcRenderer.invoke('passwords:fill', reqUser).catch(() => null);
    if (!saved || password.value || !password.isConnected || (username?.value || '') !== reqUser) return;

    if (saved.multiple && Array.isArray(saved.accounts) && saved.accounts.length > 0) {
      if (target.getRootNode?.()?.activeElement !== target) return;
      const origin = currentOrigin();
      showPopover(target, {
        title: 'Saved accounts',
        items: saved.accounts.map(acc => ({
          label: acc.username || '(No username)',
          sublabel: origin,
          onSelect: async () => {
            const picked = await ipcRenderer.invoke('passwords:fill', { origin, username: acc.username, id: acc.id }).catch(() => null);
            if (!picked || !picked.password || !password.isConnected || password.value || currentOrigin() !== origin) return;
            if (username) fillInput(username, picked.username);
            fillInput(password, picked.password);
          },
        })),
      });
      return;
    }

    if (typeof saved.password === 'string') {
      if (username) fillInput(username, saved.username);
      fillInput(password, saved.password);
    }
  });
}
