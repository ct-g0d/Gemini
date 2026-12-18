'use strict';

const { ipcRenderer } = require('electron');

const THEME_ATTRS = ['class', 'style', 'data-theme', 'data-color-mode', 'data-color-scheme', 'data-mode'];
let lastSig = '';
let rafPending = false;
let bodyObserved = false;

function parseOpaqueRgb(str) {
  if (!str || typeof str !== 'string') return null;
  const m = str.match(/rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i);
  if (!m) return null;
  if (m[4] !== undefined) {
    const raw = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    if (!Number.isFinite(raw) || raw <= 0.1) return null;
  }
  const r = Math.max(0, Math.min(255, Math.round(Number(m[1]))));
  const g = Math.max(0, Math.min(255, Math.round(Number(m[2]))));
  const b = Math.max(0, Math.min(255, Math.round(Number(m[3]))));
  const hex = `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
  const luma = (r * 299 + g * 587 + b * 114) / 1000;
  return { hex, luma };
}

function detectExplicitDark(el) {
  if (!el) return null;
  if (el.classList?.contains('dark')) return true;
  if (el.classList?.contains('light')) return false;
  for (const attr of ['data-theme', 'data-color-mode', 'data-color-scheme', 'data-mode']) {
    const v = (el.getAttribute?.(attr) || '').toLowerCase();
    if (!v) continue;
    if (v.includes('dark') || v === 'black') return true;
    if (v.includes('light')) return false;
  }
  const inlineCs = (el.style?.colorScheme || '').toLowerCase();
  if (inlineCs.includes('dark') && !inlineCs.includes('light')) return true;
  if (inlineCs.includes('light') && !inlineCs.includes('dark')) return false;
  return null;
}

function detectPageTheme() {
  const html = document.documentElement;
  const body = document.body;

  let sampledBg = null;
  try {
    for (const el of [body, html, document.querySelector?.('main, #__next, #root')]) {
      if (!el) continue;
      const parsed = parseOpaqueRgb(getComputedStyle(el).backgroundColor);
      if (parsed) { sampledBg = parsed; break; }
    }
  } catch {}

  let dark = detectExplicitDark(html);
  if (dark === null) dark = detectExplicitDark(body);

  if (dark === null) {
    try {
      for (const el of [html, body]) {
        if (!el) continue;
        const cs = (getComputedStyle(el).colorScheme || '').toLowerCase();
        if (cs.includes('dark') && !cs.includes('light')) { dark = true; break; }
        if (cs.includes('light') && !cs.includes('dark')) { dark = false; break; }
      }
    } catch {}
  }

  if (dark === null && sampledBg) {
    dark = sampledBg.luma < 128;
  }

  if (dark === null) {
    dark = Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  }

  const bg = (sampledBg && ((dark && sampledBg.luma < 128) || (!dark && sampledBg.luma >= 128)))
    ? sampledBg.hex
    : null;

  return { dark, bg };
}

function report() {
  rafPending = false;
  const theme = detectPageTheme();
  const sig = `${theme.dark ? 1 : 0}|${theme.bg || ''}`;
  if (sig === lastSig) return;
  lastSig = sig;
  try { ipcRenderer.send('stealth:theme', theme); } catch {}
}

function scheduleReport() {
  if (rafPending) return;
  rafPending = true;
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(report);
  else setTimeout(report, 0);
}

function observeBody(observer) {
  if (bodyObserved || !document.body || !observer) return;
  bodyObserved = true;
  try { observer.observe(document.body, { attributes: true, attributeFilter: THEME_ATTRS }); } catch {}
}

function init() {
  report();
  if (typeof MutationObserver === 'function') {
    const attrObserver = new MutationObserver(() => {
      observeBody(attrObserver);
      scheduleReport();
    });
    if (document.documentElement) {
      attrObserver.observe(document.documentElement, { attributes: true, attributeFilter: THEME_ATTRS });
    }
    observeBody(attrObserver);
    if (!bodyObserved && document.documentElement) {
      const bodyWaiter = new MutationObserver(() => {
        if (document.body) {
          observeBody(attrObserver);
          bodyWaiter.disconnect();
          scheduleReport();
        }
      });
      bodyWaiter.observe(document.documentElement, { childList: true });
    }
    if (document.head) {
      new MutationObserver((mutations) => {
        for (const m of mutations) {
          for (const node of m.addedNodes || []) {
            if (node?.tagName === 'LINK' && node.rel === 'stylesheet') {
              node.addEventListener?.('load', scheduleReport, { once: true });
            }
          }
        }
        scheduleReport();
      }).observe(document.head, { childList: true });
    }
  }
  window.addEventListener('load', scheduleReport, { once: true });
  try { window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', scheduleReport); } catch {}
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
else init();
