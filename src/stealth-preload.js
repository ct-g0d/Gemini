'use strict';

const { ipcRenderer } = require('electron');

let lastDark = null;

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

function reportTheme() {
  const dark = isDarkPage();
  if (dark === lastDark) return;
  lastDark = dark;
  try {
    ipcRenderer.send('stealth:theme', dark);
  } catch {}
}

function init() {
  reportTheme();
  const root = document.documentElement;
  if (root && typeof MutationObserver === 'function') {
    const observer = new MutationObserver(reportTheme);
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'style'] });
  }
  if (window.matchMedia) {
    try {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', reportTheme);
    } catch {}
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
