'use strict';

const { ipcRenderer } = require('electron');

const HOST_ID = '__chatgpt_win_controls__';
const PAGE_STYLE_ID = '__chatgpt_win_controls_page_css__';

let hostEl = null;
let shadowRoot = null;
let containerEl = null;
let maxBtn = null;
let currentMaximized = false;

function isDarkPage() {
  const html = document.documentElement;
  if (html?.classList?.contains('dark')) return true;
  if (html?.classList?.contains('light')) return false;
  const scheme = html?.style?.colorScheme || '';
  if (scheme.includes('dark') && !scheme.includes('light')) return true;
  if (scheme.includes('light') && !scheme.includes('dark')) return false;
  try {
    const bg = getComputedStyle(document.body || html).backgroundColor;
    const match = bg && bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/);
    if (match && (match[4] === undefined || Number(match[4]) > 0.1)) {
      const lum = (Number(match[1]) * 299 + Number(match[2]) * 587 + Number(match[3]) * 114) / 1000;
      return lum < 128;
    }
  } catch {}
  return Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

function syncTheme() {
  if (!containerEl) return;
  containerEl.classList.toggle('dark', isDarkPage());
}

function syncMaximized(maximized) {
  currentMaximized = Boolean(maximized);
  if (!containerEl || !maxBtn) return;
  containerEl.classList.toggle('maximized', currentMaximized);
  const label = currentMaximized ? '还原' : '最大化';
  maxBtn.setAttribute('aria-label', label);
  maxBtn.title = label;
}

function ensurePageStyles() {
  const parent = document.head || document.documentElement;
  if (!parent || document.getElementById(PAGE_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = PAGE_STYLE_ID;
  style.textContent = `
    #page-header,
    header.sticky.top-0,
    main header.sticky,
    [data-testid="page-header"] {
      padding-right: 132px !important;
      -webkit-app-region: drag;
    }
    #page-header button,
    #page-header a,
    #page-header input,
    #page-header [role="button"],
    #page-header [role="menuitem"],
    header.sticky.top-0 button,
    header.sticky.top-0 a,
    header.sticky.top-0 input,
    header.sticky.top-0 [role="button"],
    main header.sticky button,
    main header.sticky a,
    main header.sticky input,
    main header.sticky [role="button"],
    [data-testid="page-header"] button,
    [data-testid="page-header"] a,
    [data-testid="page-header"] input,
    [data-testid="page-header"] [role="button"] {
      -webkit-app-region: no-drag;
    }
  `;
  parent.appendChild(style);
}

function mountControls() {
  const root = document.documentElement;
  if (!root) return;
  ensurePageStyles();
  if (hostEl && hostEl.isConnected) {
    syncTheme();
    return;
  }
  const existing = document.getElementById(HOST_ID);
  if (existing) existing.remove();

  hostEl = document.createElement('div');
  hostEl.id = HOST_ID;
  hostEl.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
  shadowRoot = hostEl.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = `
    .drag-strip {
      position: fixed;
      top: 0;
      left: 0;
      right: 128px;
      height: 10px;
      background: transparent;
      pointer-events: auto;
      -webkit-app-region: drag;
      user-select: none;
    }
    .controls {
      position: fixed;
      top: 8px;
      right: 8px;
      height: 32px;
      display: flex;
      align-items: center;
      gap: 2px;
      background: transparent;
      pointer-events: auto;
      -webkit-app-region: no-drag;
      user-select: none;
    }
    .win-btn {
      width: 36px;
      height: 32px;
      display: grid;
      place-items: center;
      border: 0;
      border-radius: 8px;
      padding: 0;
      margin: 0;
      background: transparent;
      color: #5d5d5d;
      cursor: default;
      outline: none;
      transition: background-color 110ms ease-out, color 110ms ease-out;
    }
    .win-btn:hover {
      background: rgba(0, 0, 0, 0.07);
      color: #0d0d0d;
    }
    .win-btn:active {
      background: rgba(0, 0, 0, 0.12);
    }
    .win-btn.close:hover {
      background: #c42b1c;
      color: #ffffff;
    }
    .win-btn.close:active {
      background: #b02517;
      color: #ffffff;
    }
    .controls.dark .win-btn {
      color: #b4b4b4;
    }
    .controls.dark .win-btn:hover {
      background: rgba(255, 255, 255, 0.10);
      color: #ffffff;
    }
    .controls.dark .win-btn:active {
      background: rgba(255, 255, 255, 0.16);
    }
    .controls.dark .win-btn.close:hover {
      background: #c42b1c;
      color: #ffffff;
    }
    .win-icon {
      width: 10px;
      height: 10px;
      display: block;
      pointer-events: none;
    }
    .win-icon-restore { display: none; }
    .controls.maximized .win-icon-max { display: none; }
    .controls.maximized .win-icon-restore { display: block; }
  `;

  const dragStrip = document.createElement('div');
  dragStrip.className = 'drag-strip';
  dragStrip.addEventListener('dblclick', () => {
    ipcRenderer.send('stealth:window-control', 'maximize');
  });

  containerEl = document.createElement('div');
  containerEl.className = 'controls';
  containerEl.setAttribute('aria-label', '窗口控制');

  const minBtn = document.createElement('button');
  minBtn.type = 'button';
  minBtn.className = 'win-btn minimize';
  minBtn.setAttribute('aria-label', '最小化到托盘');
  minBtn.title = '最小化到托盘';
  minBtn.innerHTML = '<svg class="win-icon" viewBox="0 0 10 10" aria-hidden="true"><path d="M1 5h8" fill="none" stroke="currentColor" stroke-width="1" shape-rendering="crispEdges"/></svg>';
  minBtn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    ipcRenderer.send('stealth:window-control', 'minimize');
  });

  maxBtn = document.createElement('button');
  maxBtn.type = 'button';
  maxBtn.className = 'win-btn maximize';
  maxBtn.setAttribute('aria-label', '最大化');
  maxBtn.title = '最大化';
  maxBtn.innerHTML = '<svg class="win-icon win-icon-max" viewBox="0 0 10 10" aria-hidden="true"><rect x="1.5" y="1.5" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1" shape-rendering="crispEdges"/></svg><svg class="win-icon win-icon-restore" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 3.5h5v5h-5z M3.5 3.5V1.5h5v5H7.5" fill="none" stroke="currentColor" stroke-width="1" shape-rendering="crispEdges"/></svg>';
  maxBtn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    ipcRenderer.send('stealth:window-control', 'maximize');
  });

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'win-btn close';
  closeBtn.setAttribute('aria-label', '最小化到托盘');
  closeBtn.title = '最小化到托盘';
  closeBtn.innerHTML = '<svg class="win-icon" viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>';
  closeBtn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    ipcRenderer.send('stealth:window-control', 'close');
  });

  containerEl.append(minBtn, maxBtn, closeBtn);
  shadowRoot.append(style, dragStrip, containerEl);
  root.appendChild(hostEl);
  syncTheme();
  syncMaximized(currentMaximized);
}

ipcRenderer.on('stealth:window-maximized', (_event, maximized) => {
  syncMaximized(maximized);
});

function init() {
  mountControls();
  const root = document.documentElement;
  if (root && typeof MutationObserver === 'function') {
    const observer = new MutationObserver(() => {
      if (!hostEl || !hostEl.isConnected) mountControls();
      else syncTheme();
    });
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'style'], childList: true });
  }
  if (window.matchMedia) {
    try {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncTheme);
    } catch {}
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
