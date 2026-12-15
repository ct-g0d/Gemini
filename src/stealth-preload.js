'use strict';

const { ipcRenderer } = require('electron');
let lastDark = null;

function isDarkPage() {
  const html = document.documentElement;
  if (html?.classList?.contains('dark')) return true;
  if (html?.classList?.contains('light')) return false;
  const s = html?.style?.colorScheme || '';
  if (s.includes('dark') && !s.includes('light')) return true;
  if (s.includes('light') && !s.includes('dark')) return false;
  try {
    const m = getComputedStyle(document.body || html).backgroundColor?.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/);
    if (m && (m[4] === undefined || Number(m[4]) > 0.1)) return (Number(m[1]) * 299 + Number(m[2]) * 587 + Number(m[3]) * 114) / 1000 < 128;
  } catch {}
  return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
}

const report = () => { const d = isDarkPage(); if (d === lastDark) return; lastDark = d; try { ipcRenderer.send('stealth:theme', d); } catch {} };
const init = () => {
  report();
  if (document.documentElement && typeof MutationObserver === 'function') new MutationObserver(report).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
  try { window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', report); } catch {}
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true }); else init();
