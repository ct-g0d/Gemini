const api = window.gemini;
const $ = selector => document.querySelector(selector);
const tabs = $('#tabs');
const popup = $('#popup');
const address = $('#omnibox');
const backButton = $('#back');
const forwardButton = $('#forward');
const reloadIcon = $('#reload .icon');
const favoriteButton = $('#favorite');
const siteInfoIcon = $('#site-info .icon');
const fullscreenButton = $('#fullscreen-window');
const newTabSurface = $('#new-tab');
const librarySurface = $('#library');
const mainSurface = $('main');
const titlebar = $('.titlebar');
const windowControls = $('.window-controls');
const tabSearchButton = $('#tab-search');
const addTabButton = $('#add-tab');
const libraryTitle = $('#library-title');
const librarySearch = $('#library-search');
const libraryNav = $('#library-nav');
const libraryContent = $('#library-content');
const bookmarkBar = $('#bookmark-bar');
const shortcuts = $('#shortcuts');
const downloadsButton = $('#downloads');
const LIBRARY_PAGE_META = Object.freeze({
  history: { name: '历史记录', icon: 'history' },
  downloads: { name: '下载内容', icon: 'download' },
  favorites: { name: '书签', icon: 'star' },
  settings: { name: '设置', icon: 'settings' },
});
let currentState = null;
let drag = null;
let popupOwner = null;
let popupAnchor = null;
let passwordOfferToken = null;
let lastFindText = '';
let settingsPage = 'appearance';
let bookmarkFolderId = 'root-bar';
let noticeTimer;
let popupMotion = null;
let tabWidthEpoch = 0;
let lastViewportReport = null;
// The tab strip is the hottest layout in the shell: state pushes arrive for
// downloads, history, settings, etc. Gate all strip work on what actually
// changed so idle pages cost nothing. The structural signature covers tab
// order/count/pinning (anything affecting widths or layout); selection is
// tracked separately. The content signature covers per-tab paint (title,
// icon, audio).
let lastStripSignature = null;
let lastContentSignature = null;
let lastActiveTabId = null;
let lastLibrarySignature = null;
let lastContentZoom = '';
let lastLanguage = '';
let lastFullscreen = null;
let lastViewportStateSignature = null;
let lastDarkMode = null;
let lastReduceMotion = null;
let lastVideoFullscreen = null;
let lastWindowInactive = null;
let lastSurfaceVisibility = '';
let lastShowBookmarkBar = null;
let lastNavigationControlSignature = '';
function tabSignatures(state) {
  let ids = '';
  let pinned = '';
  let content = '';
  for (const item of state.tabs) {
    ids += `${ids ? ',' : ''}${item.id ?? ''}`;
    pinned += item.pinned ? '1' : '0';
    content += `${content ? '|' : ''}${[
      item.id,
      item.pinned ? 1 : 0,
      item.loading ? 1 : 0,
      item.sleeping ? 1 : 0,
      item.audible ? 1 : 0,
      item.muted ? 1 : 0,
      item.favicon || '',
      item.url || '',
      !item.url || item.title === 'New tab' ? '新标签页' : item.title,
    ].join('~')}`;
  }
  return {
    strip: `${ids}|${pinned}`,
    content,
  };
}
function librarySignature(state) {
  const page = state?.visiblePage || '';
  const query = librarySearch?.value || '';
  const rows = page === 'history' ? state?.history
    : page === 'downloads' ? state?.downloads
      : page === 'favorites' ? state?.bookmarks
        : null;
  const settings = page === 'settings' ? [settingsPage, state?.settings, state?.permissions] : '';
  return `${page}|${bookmarkFolderId}|${query}|${JSON.stringify(rows || settings)}`;
}
let dlTerminalSeen = new Set();
let dlAttention = false;
let dlHadActive = false;
let dlSeenInit = false;
let historyQueryToken = 0;
let librarySearchTimer = null;
const historyDayLabelCache = new Map();
const reducedMotionQuery = matchMedia('(prefers-reduced-motion: reduce)');

function ensureDownloadRing() {
  const btn = downloadsButton || $('#downloads');
  if (!btn || btn.querySelector('.dl-ring')) return btn;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'dl-ring');
  svg.setAttribute('viewBox', '0 0 34 34');
  svg.setAttribute('aria-hidden', 'true');
  for (const cls of ['dl-track', 'dl-bar']) {
    const c = document.createElementNS(ns, 'circle');
    c.setAttribute('class', cls);
    c.setAttribute('cx', '17');
    c.setAttribute('cy', '17');
    c.setAttribute('r', '13');
    svg.appendChild(c);
  }
  btn.append(svg);
  const dot = document.createElement('span');
  dot.className = 'dl-dot';
  dot.setAttribute('aria-hidden', 'true');
  btn.append(dot);
  return btn;
}

function updateDownloadButton(state) {
  const btn = ensureDownloadRing();
  if (!btn) return;
  const downloads = Array.isArray(state?.downloads) ? state.downloads : [];
  let activeCount = 0;
  const terminalIds = new Set();
  let hasPaused = false;
  let hasActiveOrPaused = false;
  let received = 0;
  let total = 0;
  let determinate = false;
  for (const item of downloads) {
    if (item?.state === 'starting' || item?.state === 'progressing') {
      activeCount += 1;
      hasActiveOrPaused = true;
      const receivedBytes = Number(item.receivedBytes) || 0;
      const totalBytes = Number(item.totalBytes) || 0;
      received += Math.max(0, receivedBytes);
      if (totalBytes > 0) {
        total += totalBytes;
        determinate = true;
      }
    } else if (item?.state === 'paused') {
      hasPaused = true;
      hasActiveOrPaused = true;
    } else if (item?.state === 'completed' || item?.state === 'failed' || item?.state === 'interrupted') {
      terminalIds.add(item.id);
    }
  }
  const pausedOnly = activeCount === 0 && hasPaused;
  // First paint after launch: persisted terminals from previous sessions are
  // not "new" — seed the seen set so the dot only fires for downloads that
  // actually finish while the browser is open.
  if (!dlSeenInit) {
    dlSeenInit = true;
    dlTerminalSeen = terminalIds;
  }
  let sawNewTerminal = false;
  for (const id of terminalIds) {
    if (!dlTerminalSeen.has(id)) sawNewTerminal = true;
  }
  dlTerminalSeen = terminalIds;
  if (state?.visiblePage === 'downloads') dlAttention = false;
  else if (sawNewTerminal && (dlHadActive || activeCount === 0)) dlAttention = true;
  if (activeCount > 0) {
    dlHadActive = true;
    dlAttention = false;
  } else if (!hasActiveOrPaused) {
    dlHadActive = false;
  }
  const progress = determinate && total > 0 ? Math.min(1, Math.max(0, received / total)) : 0;
  btn.classList.toggle('dl-active', activeCount > 0);
  btn.classList.toggle('dl-paused', pausedOnly);
  btn.classList.toggle('dl-attention', dlAttention && activeCount === 0 && !pausedOnly);
  btn.classList.toggle('dl-indeterminate', activeCount > 0 && !determinate);
  const bar = btn.querySelector('.dl-bar');
  if (bar) {
    const circumference = 81.68;
    bar.style.strokeDashoffset = activeCount > 0 && determinate
      ? String(circumference * (1 - progress))
      : activeCount > 0 ? String(circumference * 0.75) : String(circumference);
  }
  const pct = activeCount > 0 && determinate ? ` ${Math.round(progress * 100)}%` : activeCount > 0 ? ' 下载中' : pausedOnly ? ' 已暂停' : '';
  const label = activeCount > 0 ? `下载${pct}` : pausedOnly ? '下载已暂停' : dlAttention ? '下载已完成' : '下载内容';
  btn.setAttribute('aria-label', label);
  btn.title = activeCount > 0 ? `下载内容${pct}` : '下载内容';
}

function notice(text) {
  const err = $('#error');
  if (!err) return;
  err.textContent = text;
  err.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { err.hidden = true; }, 5000);
}

function siteIcon(item = {}) {
  if (item.url && /^file:/i.test(item.url)) {
    return icon('document');
  }
  let host = '';
  let fallback = '';
  try { const url = new URL(item.url); host = url.hostname.replace(/^www\./, ''); if (/^https?:$/.test(url.protocol)) fallback = new URL('/favicon.ico', url.origin).href; } catch {}
  const monogram = document.createElement('span');
  monogram.className = 'site-monogram';
  monogram.textContent = host ? host[0].toUpperCase() : '✦';
  monogram.setAttribute('aria-hidden', 'true');
  const source = /^(https?:|chrome-extension:|file:|data:image\/)/i.test(item.favicon || '') ? item.favicon : fallback;
  if (!source) return monogram;
  const image = document.createElement('img');
  image.className = 'tab-favicon'; image.alt = ''; image.draggable = false; image.referrerPolicy = 'no-referrer';
  image.onerror = () => { if (fallback && image.src !== fallback) image.src = fallback; else image.replaceWith(monogram); };
  image.src = source;
  return image;
}
function reducedMotion() { return document.body.classList.contains('reduce-motion') || reducedMotionQuery.matches; }

async function act(operation) {
  try { return await operation(); }
  catch (error) {
    notice(error.message);
  }
}
function icon(name) {
  const node = document.createElement('i');
  node.className = `icon ${name}`;
  return node;
}
function button(label, glyph, action, className = 'menu-row') {
  const node = document.createElement('button');
  node.className = className;
  if (glyph) node.append(icon(glyph));
  const text = document.createElement('span');
  text.className = 'label';
  text.textContent = label;
  node.append(text);
  node.onclick = () => act(action);
  return node;
}
async function closePopup() {
  if (passwordOfferToken) {
    const token = passwordOfferToken;
    passwordOfferToken = null;
    await api.passwordDecision(token,false);
  }
  const owner = popupOwner;
  popupMotion?.cancel();
  if (!popup.hidden && !reducedMotion()) {
    popupMotion = popup.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.97)' }], { duration: 90, easing: 'ease-out' });
    try { await popupMotion.finished; } catch { return; }
  }
  popup.hidden = true;
  popupOwner?.setAttribute('aria-expanded', 'false');
  popupOwner = null;
  if (!api.isOverlay) owner?.focus({ preventScroll: true });
  return api.isOverlay ? api.dismissOverlay() : api.setOverlay(false);
}
// Anchors measured inside a zoomed section (#new-tab/#library carry the tab
// zoom and text scaling) come back scaled from getBoundingClientRect, while
// #popup itself is unzoomed. Normalize to document coordinates so popups
// triggered from library pages land on their trigger.
function anchorRect(element) {
  const rect = element.getBoundingClientRect();
  const box = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  for (const root of [$('#new-tab'), $('#library')]) {
    if (!root || root === element || !root.contains(element)) continue;
    const factor = Number(root.style.zoom) || 1;
    if (factor === 1) break;
    const origin = root.getBoundingClientRect();
    return {
      x: origin.x + (box.x - origin.x) / factor,
      y: origin.y + (box.y - origin.y) / factor,
      width: box.width / factor,
      height: box.height / factor,
    };
  }
  return box;
}
async function openPopup(owner, title = '', anchor = null, contextMenu = false) {
  const rect = anchor || (owner ? anchorRect(owner) : null);
  if (rect) popupAnchor = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  if (!api.isOverlay && currentState?.visiblePage === 'browser') {
    await api.showOverlay('menu', { chromePopup: owner?.id, title, tabId: owner?.dataset.id, bookmarkId: owner?.dataset.bookmarkId, anchor: popupAnchor });
    return false;
  }
  if (!popup.hidden && popupOwner === owner) { await closePopup(); return false; }
  popupOwner?.setAttribute('aria-expanded', 'false');
  popupOwner = owner;
  popupMotion?.cancel();
  owner?.setAttribute('aria-expanded', 'true');
  popup.replaceChildren();
  popup.classList.remove('recent-popup', 'tab-search-popup');
  popup.classList.toggle('context-menu-popup', contextMenu);
  popup.setAttribute('aria-label', title || '菜单');
  if (title) { const h = document.createElement('h2'); h.textContent = title; popup.append(h); }
  if (!api.isOverlay) await api.setOverlay(true);
  popup.hidden = false;
  positionPopup();
  if (!reducedMotion()) {
    popupMotion = contextMenu
      ? popup.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 100, easing: 'ease-out' })
      : popup.animate(
        [{ opacity: 0, transform: 'translateY(var(--popup-dy, 6px)) scale(.96)' }, { opacity: 1, transform: 'translateY(0) scale(1)' }],
        { duration: 200, easing: 'cubic-bezier(.22,1,.36,1)' },
      );
  }
  requestAnimationFrame(() => {
    if (!popup.contains(document.activeElement)) popup.querySelector('button:not(:disabled), input')?.focus({ preventScroll: true });
  });
  return true;
}
function positionPopup() {
  if (popup.hidden) return;
  const anchor = popupAnchor || { x: innerWidth - 8, y: 79, width: 0, height: 0 };
  const below = anchor.y + anchor.height + 4;
  popup.style.maxHeight = `${Math.max(80, innerHeight - (anchor.y < 100 ? below : 0) - 8)}px`;
  const width = popup.offsetWidth;
  const height = popup.offsetHeight;
  const leftAligned = (!popupOwner && anchor.width === 0 && anchor.height === 0) || ['tab-search', 'site-info'].includes(popupOwner?.id) || popupOwner?.classList.contains('tab') || popup.getAttribute('aria-label') === '书签菜单';
  const x = leftAligned ? anchor.x : anchor.x + anchor.width - width;
  const opensAbove = !(anchor.y < 100 || below + height <= innerHeight - 8);
  const y = opensAbove ? anchor.y - height - 4 : below;
  // Motion follows placement: the popup grows out of its trigger edge.
  popup.style.setProperty('--popup-dy', opensAbove ? '6px' : '-6px');
  popup.style.transformOrigin = `${leftAligned ? 'left' : 'right'} ${opensAbove ? 'bottom' : 'top'}`;
  popup.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, x))}px`;
  popup.style.top = `${Math.max(8, Math.min(innerHeight - height - 8, y))}px`;
}
function row(label, glyph, action, shortcut, submenu = false) {
  const node = button(label, glyph, async () => { if (!submenu) await closePopup(); await action(); });
  if (shortcut) { const kbd = document.createElement('kbd'); kbd.textContent = shortcut; node.append(kbd); }
  popup.append(node);
}
function rule() { const line = document.createElement('div'); line.className = 'menu-rule'; popup.append(line); }
function paragraph(text) { const p = document.createElement('p'); p.textContent = text; popup.append(p); }
function reportViewport() {
  if (api.isOverlay) return;
  const rect = mainSurface.getBoundingClientRect();
  const strip = titlebar.getBoundingClientRect();
  const viewport = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
  const tabStrip = { x: 0, y: 0, width: Math.round(strip.width), height: Math.round(strip.height) };
  const signature = `${innerWidth}x${innerHeight}|${viewport.x},${viewport.y},${viewport.width},${viewport.height}|${tabStrip.width},${tabStrip.height}`;
  if (signature === lastViewportReport) return;
  lastViewportReport = signature;
  api.reportViewport(viewport);
  api.reportTabStripRect(tabStrip);
}
function releaseTabWidth(node) {
  if (!node) return;
  node.style.width = '';
  node.style.flex = '';
  node.style.minWidth = '';
  node.style.paddingLeft = '';
  node.style.paddingRight = '';
  node.style.overflow = '';
  node.style.left = '';
}

let trafficInactive = null;
function syncTrafficLights(inactive) {
  if (inactive === trafficInactive) return;
  trafficInactive = inactive;
  for (const name of ['close', 'minimize', 'fullscreen']) {
    const btn = document.getElementById(name === 'fullscreen' ? 'fullscreen-window' : `${name}-window`);
    if (!btn) continue;
    for (const [layer, file] of [['tl-base', `${name}.png`], ['tl-hover', `${name}-hover.png`]]) {
      const img = btn.querySelector(`.${layer}`);
      if (img) img.src = inactive ? '../assets/icons/traffic/unfocused.svg' : `../assets/icons/traffic/${file}`;
    }
  }
}
// Tab widths are owned in whole *device* pixels. On fractional display
// scaling (125%/150%) integer CSS pixels still land each 1px divider on a
// different sub-pixel; snapping in device space keeps every divider on the
// same sub-pixel offset so they all render identically. At DPR 1 this
// degenerates to plain integer snapping.
let dividerDevicePixelRatio = 0;
function deviceSnap(value) {
  const dpr = dividerDevicePixelRatio || window.devicePixelRatio || 1;
  return Math.round(value * dpr) / dpr;
}
function syncDevicePixelStyles() {
  const dpr = window.devicePixelRatio || 1;
  if (dpr === dividerDevicePixelRatio) return;
  dividerDevicePixelRatio = dpr;
  // Keep one physical pixel for tab dividers even at fractional display scale.
  document.documentElement.style.setProperty('--tab-divider-width', `${1 / dpr}px`);
}
syncDevicePixelStyles();
function computeSnapWidths() {
  const normals = [];
  let pinnedCount = 0;
  for (const node of tabs.children) {
    if (!node.classList?.contains('tab')) continue;
    if (node.classList.contains('pinned')) pinnedCount += 1;
    else normals.push(node);
  }
  if (!normals.length) return new Map();
  const style = getComputedStyle(tabs);
  const pad = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  const pinnedW = pinnedCount * deviceSnap(42);
  const controlsW = windowControls ? windowControls.offsetWidth : 68;
  const searchW = tabSearchButton ? (tabSearchButton.offsetWidth + (parseFloat(getComputedStyle(tabSearchButton).marginRight) || 0)) : 33;
  const addW = addTabButton ? (addTabButton.offsetWidth + (parseFloat(getComputedStyle(addTabButton).marginLeft) || 0)) : 32;
  const minDragW = 32;
  const totalAvail = titlebar
    ? Math.max(0, titlebar.clientWidth - controlsW - searchW - addW - minDragW - pad - pinnedW)
    : Math.max(0, tabs.clientWidth - pad - pinnedW);
  const avail = Math.max(tabs.clientWidth - pad - pinnedW, totalAvail);
  const fit = avail / normals.length;
  const dpr = dividerDevicePixelRatio || window.devicePixelRatio || 1;
  const totalUnits = Math.floor(avail * dpr);
  const base = Math.floor(totalUnits / normals.length);
  const extra = totalUnits - base * normals.length;
  const widths = new Map();
  for (let index = 0; index < normals.length; index += 1) {
    const node = normals[index];
    const minWidth = node.querySelector('.tab-audio') ? 102 : 72;
    widths.set(node.dataset.id, fit > 240 ? deviceSnap(240) : fit < minWidth ? deviceSnap(minWidth) : (base + (index < extra ? 1 : 0)) / dpr);
  }
  return widths;
}
function applyTabTargets(nodeById) {
  const widths = computeSnapWidths();
  for (const [id, width] of widths) {
    const node = nodeById.get(id);
    if (!node) continue;
    const widthText = `${width}px`;
    const flexText = `0 0 ${widthText}`;
    if (node.style.minWidth !== widthText || node.style.paddingLeft || node.style.paddingRight
      || node.style.overflow || node.style.left || node.style.width !== widthText || node.style.flex !== flexText) {
      node.style.minWidth = widthText;
      node.style.paddingLeft = '';
      node.style.paddingRight = '';
      node.style.overflow = '';
      node.style.left = '';
      node.style.width = widthText;
      node.style.flex = flexText;
    }
  }
  // Unpinned nodes outside the map must not keep stale inline widths; pinned
  // nodes are owned by applyPinnedLayout below, never released here.
  for (const [id, node] of nodeById) {
    if (!widths.has(id) && !node.classList.contains('pinned')) releaseTabWidth(node);
  }
}
// Pinned tabs keep a fixed device-snapped width and scroll together with the
// rest of the strip: only unpinned tabs shrink when the strip overflows.
function applyPinnedLayout() {
  const width = deviceSnap(42);
  const widthText = `${width}px`;
  const flexText = `0 0 ${widthText}`;
  for (const node of tabs.children) {
    if (!node.classList || !node.classList.contains('tab') || !node.classList.contains('pinned')) continue;
    if (node.style.minWidth !== widthText || node.style.width !== widthText || node.style.flex !== flexText || node.style.left) {
      node.style.minWidth = widthText;
      node.style.width = widthText;
      node.style.flex = flexText;
      node.style.left = '';
    }
  }
}
// Steady-state snap without animating.
function snapTabWidths() {
  if (drag || !tabs.children.length) return;
  syncDevicePixelStyles();
  tabs.classList.add('snapping');
  const nodeById = new Map();
  for (const node of tabs.children) if (node.classList?.contains('tab')) nodeById.set(node.dataset.id, node);
  applyTabTargets(nodeById);
  applyPinnedLayout();
  void tabs.offsetWidth;
  tabs.classList.remove('snapping');
  alignTabDividers();
}
function keepSelectedVisible() {
  const selected = tabs.querySelector('.tab.selected');
  if (!selected) return;
  const strip = tabs.getBoundingClientRect();
  const rect = selected.getBoundingClientRect();
  // The selected tab's inverse corners extend 8px past its border box on
  // each side: include that overhang so the corners are never clipped flush
  // at the scrollport edge (a new last tab lands exactly there every time).
  const overhang = 8;
  const leftEdge = rect.left - overhang;
  const rightEdge = rect.right + overhang;
  if (leftEdge < strip.left) tabs.scrollLeft = deviceSnap(tabs.scrollLeft + (leftEdge - strip.left));
  else if (rightEdge > strip.right) tabs.scrollLeft = deviceSnap(tabs.scrollLeft + (rightEdge - strip.right));
}
// CSS layout quantizes fractional widths; align actual edges instead of
// ideal accumulated widths, including fractional scrolling.
function alignTabDividers() {
  for (const node of tabs.children) {
    if (!node.classList?.contains('tab')) continue;
    const right = node.getBoundingClientRect().right;
    const offset = `${deviceSnap(right) - right}px`;
    if (node.style.getPropertyValue('--tab-divider-offset') !== offset) node.style.setProperty('--tab-divider-offset', offset);
  }
}
let dividerFrame = 0;
function queueDividerAlignment() {
  if (dividerFrame) return;
  dividerFrame = requestAnimationFrame(() => {
    dividerFrame = 0;
    alignTabDividers();
  });
}
function render(state) {
  const previousPage = currentState?.visiblePage;
  currentState = state;
  const windowInactive = state.active === false;
  if (windowInactive !== lastWindowInactive) {
    lastWindowInactive = windowInactive;
    document.body.classList.toggle('window-inactive', windowInactive);
  }
  syncTrafficLights(windowInactive);
  const active = state.current;
  const videoFullscreen = state.htmlFullscreen === true;
  if (videoFullscreen !== lastVideoFullscreen) {
    lastVideoFullscreen = videoFullscreen;
    document.body.classList.toggle('video-fullscreen', videoFullscreen);
  }
  const theme = state.settings?.appearance?.theme || 'system';
  const darkMode = state.privateMode || theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  if (darkMode !== lastDarkMode) {
    lastDarkMode = darkMode;
    document.body.classList.toggle('dark', darkMode);
  }
  const reduceMotion = state.settings?.accessibility?.reduceMotionOverride === 'on';
  if (reduceMotion !== lastReduceMotion) {
    lastReduceMotion = reduceMotion;
    document.body.classList.toggle('reduce-motion', reduceMotion);
  }
  if (!drag) {
    // Gate strip work on actual tab changes: unrelated state pushes
    // (downloads, history, settings, ...) must not touch layout at all.
    const signatures = tabSignatures(state);
    const stripSignature = signatures.strip;
    const contentSignature = signatures.content;
    const stripChanged = stripSignature !== lastStripSignature;
    const contentChanged = contentSignature !== lastContentSignature;
    const activeChanged = state.activeTabId !== lastActiveTabId;
    if (stripChanged || contentChanged) {
      lastStripSignature = stripSignature;
      lastContentSignature = contentSignature;
    }
    if (stripChanged || contentChanged) {
    const liveNodes = [];
    const existing = new Map();
    for (const node of tabs.children) {
      if (!node.classList?.contains('tab')) continue;
      liveNodes.push(node);
      existing.set(node.dataset.id, node);
    }
    const addedIds = new Set();
    for (const item of state.tabs) {
      if (!existing.has(item.id)) addedIds.add(item.id);
    }
    const canAnimate = !reducedMotion() && liveNodes.length > 0;
    const nodeById = new Map();
    for (const item of state.tabs) {
      let node = existing.get(item.id);
      const isNew = !node;
      if (!node) {
        node = document.createElement('div');
        node.className = 'tab';
        node.dataset.id = item.id;
        node.setAttribute('role', 'tab');
        node.innerHTML = '<i class="icon globe"></i><span class="tab-label"></span><button class="tab-close" aria-label="关闭标签页"><i class="icon dismiss"></i></button>';
      }
      const labelNode = node._tabLabel || (node._tabLabel = node.querySelector('.tab-label'));
      const closeNode = node._tabClose || (node._tabClose = node.querySelector('.tab-close'));
      node.classList.toggle('selected', item.id === state.activeTabId);
      node.classList.toggle('pinned', item.pinned);
      node.classList.toggle('loading', item.loading);
      node.classList.toggle('sleeping', item.sleeping === true);
      node.setAttribute('aria-selected', String(item.id === state.activeTabId));
      node.tabIndex = item.id === state.activeTabId ? 0 : -1;
      const title = !item.url || item.title === 'New tab' ? '新标签页' : item.title;
      labelNode.textContent = title;
      node.title = title;
      const favicon = `${item.favicon || ''}|${item.url || ''}`;
      if (node.dataset.favicon !== favicon) {
        node.dataset.favicon = favicon;
        node.firstElementChild.replaceWith(siteIcon(item));
      }
      // Pinned tabs never show a speaker/mute button: there is no room for
      // one at 42px and the icon would cover the favicon.
      const noisy = !item.pinned && (item.audible || item.muted);
      let audioBtn = node._tabAudio || (node._tabAudio = node.querySelector('.tab-audio'));
      if (noisy && !audioBtn) {
        audioBtn = document.createElement('button');
        audioBtn.className = 'tab-audio';
        audioBtn.innerHTML = '<i class="icon audio"></i>';
        node.insertBefore(audioBtn, closeNode);
        node._tabAudio = audioBtn;
      }
      if (!noisy && audioBtn) { audioBtn.remove(); audioBtn = null; node._tabAudio = null; }
      if (audioBtn) {
        audioBtn.classList.toggle('muted', Boolean(item.muted));
        const tip = item.muted ? '取消静音' : '静音此标签页';
        audioBtn.setAttribute('aria-label', tip);
        audioBtn.title = tip;
      }
      tabs.append(node);
      existing.delete(item.id);
      nodeById.set(item.id, node);
      if (isNew && canAnimate && !item.pinned) {
        // Add, phase 1: collapse first so the space can open before the tab.
        // (New pinned tabs are only 42px: they appear instantly.)
        node.classList.add('entering');
        node.style.width = '0px';
        node.style.flex = '0 0 0px';
        node.style.minWidth = '0';
        node.style.paddingLeft = '0px';
        node.style.paddingRight = '0px';
        node.style.overflow = 'hidden';
      }
    }
    const closedCount = existing.size;
    // Close, phase 1: dead tabs vanish immediately; survivors ease shut after.
    for (const node of existing.values()) node.remove();
    // Flush the removals before measuring: without this the survivors can
    // keep their stale inline widths until the next unrelated state push
    // (the "must click the strip to shrink" bug).
    if (closedCount > 0) void tabs.offsetWidth;
    const epoch = ++tabWidthEpoch;
    const needsAnimation = canAnimate && (closedCount > 0 || addedIds.size > 0);
    if (!needsAnimation) {
      for (const node of nodeById.values()) { node.classList.remove('entering'); releaseTabWidth(node); }
      snapTabWidths();
    } else if (addedIds.size > 0) {
      // Add, phase 2: open the space and reveal the tab in the same frame.
      // The 130ms fade overlaps the 180ms expansion, so the tab is visible
      // at once instead of after a dead 200ms wait.
      void tabs.offsetWidth;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (epoch !== tabWidthEpoch) return;
        applyTabTargets(nodeById);
        queueDividerAlignment();
        keepSelectedVisible();
        for (const id of addedIds) {
          const node = nodeById.get(id);
          if (node && node.isConnected) node.classList.remove('entering');
        }
      }));
    } else {
      // Close-only: ease straight from the last paint into snapped widths
      // (no flash of a gap), then fix the scroll once layout has settled.
      // Leftover entering flags from an aborted add must not stick.
      for (const node of nodeById.values()) node.classList.remove('entering');
      applyTabTargets(nodeById);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (epoch !== tabWidthEpoch) return;
        keepSelectedVisible();
      }));
    }
    // Overflow: pinned tabs keep 42px and never shrink; only unpinned tabs
    // shrink, and the whole strip scrolls left together. Keep the active
    // tab visible after every layout.
    applyPinnedLayout();
    keepSelectedVisible();
    queueDividerAlignment();
    }
    if (activeChanged) {
      if (!stripChanged && !contentChanged) {
        const previousSelected = tabs.querySelector('.tab.selected');
        if (previousSelected) {
          previousSelected.classList.remove('selected');
          previousSelected.setAttribute('aria-selected', 'false');
          previousSelected.tabIndex = -1;
        }
        for (const node of tabs.children) {
          if (!node.classList?.contains('tab') || node.dataset.id !== state.activeTabId) continue;
          node.classList.add('selected');
          node.setAttribute('aria-selected', 'true');
          node.tabIndex = 0;
          break;
        }
        keepSelectedVisible();
      }
      lastActiveTabId = state.activeTabId;
    }
  }
  const activeUrl = active?.url || '';
  if (document.activeElement !== address && address.value !== activeUrl) address.value = activeUrl;
  const navigationControlSignature = `${active?.canGoBack === true ? 1 : 0}|${active?.canGoForward === true ? 1 : 0}|${active?.loading === true ? 1 : 0}`;
  if (navigationControlSignature !== lastNavigationControlSignature) {
    lastNavigationControlSignature = navigationControlSignature;
    backButton.disabled = active?.canGoBack !== true;
    forwardButton.disabled = active?.canGoForward !== true;
    reloadIcon.className = `icon ${active?.loading === true ? 'dismiss' : 'reload'}`;
  }
  let favoriteSaved = false;
  for (const item of state.favorites || []) {
    if (item.url === active?.url) {
      favoriteSaved = true;
      break;
    }
  }
  favoriteButton.classList.toggle('saved', favoriteSaved);
  favoriteButton.disabled = !/^https?:/.test(active?.url || '');
  siteInfoIcon.className = `icon ${active?.url ? 'tune' : 'search'}`;
  const fullscreen = state.fullscreen === true;
  if (fullscreen !== lastFullscreen) {
    lastFullscreen = fullscreen;
    fullscreenButton.setAttribute('aria-label', fullscreen ? '退出全屏' : '进入全屏');
  }
  const language = state.settings?.general?.language || 'system';
  const documentLanguage = language === 'system' ? (navigator.language || 'zh-CN') : language;
  if (documentLanguage !== lastLanguage) {
    lastLanguage = documentLanguage;
    document.documentElement.lang = documentLanguage;
  }
  // Text scaling applies to content sections only: the viewport protocol
  // reports main-area CSS px, so shell chrome must stay unscaled.
  const textScale = Math.min(130, Math.max(90, Number(state.settings?.accessibility?.textScale) || 100)) / 100;
  const home = state.visiblePage === 'home';
  const newTab = newTabSurface;
  const library = librarySurface;
  const contentZoom = String((active?.zoomFactor || 1) * textScale);
  if (contentZoom !== lastContentZoom) {
    lastContentZoom = contentZoom;
    newTab.style.zoom = contentZoom;
    library.style.zoom = contentZoom;
  }
  const surfaceVisibility = `${home ? 1 : 0}|${state.visiblePage === 'browser' ? 1 : 0}`;
  if (surfaceVisibility !== lastSurfaceVisibility) {
    lastSurfaceVisibility = surfaceVisibility;
    newTab.hidden = !home;
    library.hidden = home || state.visiblePage === 'browser';
  }
  const barMode = state.settings?.appearance?.bookmarkBar || 'new-tab-only';
  const showBar = barMode === 'always' || (barMode === 'new-tab-only' && home);
  if (showBar !== lastShowBookmarkBar) {
    lastShowBookmarkBar = showBar;
    bookmarkBar.hidden = !showBar;
    document.body.classList.toggle('no-bookmarks', !showBar);
  }
  renderBookmarks(state);
  if (!library.hidden) {
    const signature = librarySignature(state);
    if (signature !== lastLibrarySignature) {
      lastLibrarySignature = signature;
      renderLibrary();
    }
  }
  updateDownloadButton(state);
  // A refresh capture can land while its preview is already open: repaint it
  // in place instead of waiting for the next hover. Never repaint while a
  // close/drag cooldown is active: the card must not pop back over the tab
  // the pointer just acted on.
  if (tabPreviewFor && !api.isOverlay && typeof tabPreviewSuppressed === 'function' && tabPreviewSuppressed()) {
    hideTabPreview();
  } else if (tabPreviewFor && !api.isOverlay) {
    let live = null;
    for (const item of currentState.tabs || []) {
      if (item.id === tabPreviewFor) {
        live = item;
        break;
      }
    }
    if (!live) hideTabPreview();
    else if (live.thumbnail && live.thumbnail !== tabPreviewShownThumb) {
      const node = tabs.querySelector(`.tab[data-id="${tabPreviewFor}"]`);
      if (node) showTabPreview(node, tabPreviewFor);
      else hideTabPreview();
    }
  }
  if (previousPage && previousPage !== state.visiblePage && state.visiblePage !== 'browser' && !reducedMotion()) {
    const surface = home ? newTab : library;
    surface.getAnimations().forEach(animation => animation.cancel());
    surface.animate([{ opacity: .4, transform: 'translateY(5px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 160, easing: 'cubic-bezier(.22,1,.36,1)' });
  }
  const viewportStateSignature = `${state.visiblePage || ''}|${showBar ? 1 : 0}|${contentZoom}|${state.htmlFullscreen === true ? 1 : 0}`;
  if (viewportStateSignature !== lastViewportStateSignature) {
    lastViewportStateSignature = viewportStateSignature;
    reportViewport();
  }
}
function renderBookmarks(state) {
  const bar = bookmarkBar;
  const bookmarks = [];
  const signatureRows = [];
  for (const item of state.bookmarks || []) {
    if (item.parentId !== 'root-bar') continue;
    bookmarks.push(item);
    signatureRows.push([item.id, item.type, item.title, item.url, item.favicon, item.index]);
  }
  const signature = JSON.stringify(signatureRows);
  if (bar.dataset.signature === signature) return;
  bar.dataset.signature = signature;
  bar.replaceChildren();
  shortcuts.replaceChildren();
  let shortcutCount = 0;
  for (const item of bookmarks) {
    const bookmark = button(item.title || item.url, item.type === 'folder' ? 'folder' : 'globe', () => { if (item.type !== 'folder') return api.navigate(item.url); bookmarkFolderId = item.id; return api.showPage('favorites'); }, 'bookmark');
    bookmark.dataset.bookmarkId = item.id;
    if (item.type !== 'folder') bookmark.firstElementChild.replaceWith(siteIcon(item));
    bar.append(bookmark);
    if (item.type !== 'bookmark' || shortcutCount >= 9) continue;
    const shortcut = button(item.title || item.url, null, () => api.navigate(item.url), 'shortcut');
    shortcut.dataset.bookmarkId = item.id;
    const circle = document.createElement('span'); circle.className = 'shortcut-icon'; circle.append(siteIcon(item));
    shortcut.prepend(circle); shortcut.lastElementChild.className = 'shortcut-label';
    shortcuts.append(shortcut);
    shortcutCount += 1;
  }
  if (!bookmarks.length) {
    const hint = document.createElement('span'); hint.className = 'bookmark-hint';
    hint.textContent = '将书签放在书签栏上，即可快速访问。';
    const importButton = button('立即导入书签', null, () => api.importBookmarks(), ''); hint.append(importButton);
    bar.append(hint);
  }
  const add = button('添加快捷方式', null, () => shortcutDialog(), 'shortcut');
  const circle = document.createElement('span'); circle.className = 'shortcut-icon'; circle.append(icon('add')); add.prepend(circle); add.lastElementChild.className = 'shortcut-label';
  shortcuts.append(add);
}
async function shortcutDialog() {
  if (!await openPopup($('#customize'), '添加快捷方式')) return;
  const form = document.createElement('form'); form.className = 'popup-form';
  form.innerHTML = '<label>名称<input name="title" required maxlength="200"></label><label>网址<input name="url" type="url" required placeholder="https://"></label><button class="primary">完成</button>';
  form.onsubmit = event => { event.preventDefault(); act(async () => { await api.addBookmark({title:form.elements.title.value, url:form.elements.url.value, parentId:'root-bar'}); await closePopup(); }); };
  popup.append(form); form.elements.title.focus();
}
async function appMenu() {
  if (!await openPopup($('#menu-button'))) return;
  row('新建标签页', 'add', () => api.createTab(''), 'Ctrl+T');
  row('新建窗口', 'expand', () => api.createWindow(), 'Ctrl+N');
  row('打开本地文件…', 'folder', () => api.openLocal('file'), 'Ctrl+O');
  row('打开本地文件夹…', 'folder', () => api.openLocal('folder'));
  row('打开新的无痕式窗口', 'person', () => api.createPrivateWindow(), 'Ctrl+Shift+N');
  rule();
  row('个人资料', 'person', () => profileMenu(), null, true);
  row('密码和自动填充', 'shield', () => { settingsPage = 'passwords'; return api.showPage('settings'); });
  row('历史记录', 'history', () => api.showPage('history'), 'Ctrl+H');
  row('下载内容', 'download', () => api.showPage('downloads'), 'Ctrl+J');
  row('书签和清单', 'star', () => api.showPage('favorites'));
  row('扩展程序', 'extensions', () => extensionsMenu(), null, true);
  row('任务管理器', 'grid', () => api.taskManager());
  rule();
  const zoom = document.createElement('div'); zoom.className = 'zoom-row';
  const label = document.createElement('span'); label.textContent = '缩放';
  const value = document.createElement('span'); value.textContent = `${Math.round((currentState.current?.zoomFactor || 1) * 100)}%`;
  const change = async direction => { await api.zoom(direction); const state = await api.getState(); value.textContent = `${Math.round((state.current?.zoomFactor || 1) * 100)}%`; };
  zoom.append(label, button('−', null, () => change('out'), 'tool'), value, button('+', null, () => change('in'), 'tool'), button('', 'expand', () => api.maximize(), 'tool')); popup.append(zoom);
  rule();
  row('打印…', 'print', () => api.print(), 'Ctrl+P');
  row('打印预览', 'print', () => api.printPreview());
  row('截取屏幕…', 'download', () => api.captureScreenshot());
  row('阅读模式', 'document', () => api.openReader());
  row('网页另存为…', 'download', () => api.savePage(), 'Ctrl+S');
  row('在页面中查找…', 'search', () => findDialog(), 'Ctrl+F', true);
  row('设置', 'settings', () => api.showPage('settings'));
  rule();
  row('关闭窗口', 'dismiss', () => api.closeWindow(), 'Alt+F4');
}
async function profileMenu() { if (await openPopup($('#profile'), currentState.privateMode ? '无痕模式' : '个人资料')) { paragraph('您正在使用本地个人资料'); row('打开新的无痕式窗口', 'person', () => api.createPrivateWindow()); } }
async function extensionsMenu() {
  if (!await openPopup($('#extensions'), '扩展程序')) return;
  const refresh = async (action, key) => { await closePopup(); await api.manageExtension(action, key); await extensionsMenu(); };
  row('导入解压目录…', 'folder', () => refresh('directory'), null, true);
  row('导入 ZIP 扩展…', 'add', () => refresh('zip'), null, true);
  rule();
  const extensions = await api.listExtensions();
  if (!extensions.length) paragraph('选择扩展成品目录或 ZIP。支持 Oh My Tab 等扩展；启用的新标签页扩展将在下次新建标签时生效。');
  for (const extension of extensions) {
    paragraph(`${extension.name} · ${extension.version}${extension.error ? ` — ${extension.error}` : ''}`);
    if (extension.enabled && extension.popup && !extension.error) row('打开扩展', 'extensions', () => api.manageExtension('popup', extension.key));
    row(extension.enabled ? '停用' : '启用', 'check', () => refresh(extension.enabled ? 'disable' : 'enable', extension.key), null, true);
    row('卸载', 'dismiss', () => refresh('remove', extension.key), null, true);
    rule();
  }
}
async function findDialog() {
  popupOwner = null;
  if (!await openPopup($('#menu-button'), '在页面中查找')) return;
  const form = document.createElement('form'); form.className = 'popup-form';
  form.innerHTML = '<input aria-label="查找文字" placeholder="在页面中查找"><output aria-live="polite"></output><div class="dialog-actions"><button type="button">上一个</button><button type="submit">下一个</button><button type="button">关闭</button></div>';
  let searchVersion=0;
  const search = async (forward,findNext) => {lastFindText=form.elements[0].value;const version=++searchVersion;const result=await api.findInPage(form.elements[0].value,{forward,findNext});if(version===searchVersion)form.querySelector('output').textContent=`${result?.activeMatch || 0} / ${result?.matches || 0}`;};
  form.elements[0].oninput=()=>act(()=>search(true,false));
  form.onsubmit=event=>{event.preventDefault();act(()=>search(true,true));};
  form.querySelectorAll('button')[0].onclick=()=>act(()=>search(false,true));
  form.querySelectorAll('button')[2].onclick=()=>act(async()=>{await api.stopFind();await closePopup();});
  popup.append(form);form.elements[0].focus();
}
function historyDayKey(visitedAt) {
  const date = new Date(visitedAt);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function historyDayLabel(key) {
  const today = historyDayKey(Date.now());
  const yesterday = historyDayKey(Date.now() - 24 * 60 * 60 * 1000);
  if (key === today) return '今天';
  if (key === yesterday) return '昨天';
  const cached = historyDayLabelCache.get(key);
  if (cached) return cached;
  try {
    const label = new Date(`${key}T12:00:00`).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
    if (historyDayLabelCache.size >= 128) historyDayLabelCache.clear();
    historyDayLabelCache.set(key, label);
    return label;
  } catch {
    return key;
  }
}

function historyRow(item) {
  const node = document.createElement('div'); node.className = 'library-item'; node.append(icon('globe'));
  node.firstElementChild.replaceWith(siteIcon(item));
  const link = document.createElement('a'); link.textContent = item.title || item.url || '文件';
  if (item.url) link.href = item.url;
  const sub = document.createElement('small'); sub.textContent = item.url || ''; link.append(sub); node.append(link);
  const remove = button('', 'dismiss', () => api.removeHistoryItem(item.id), 'tool');
  remove.title = '从历史记录中移除'; remove.setAttribute('aria-label', remove.title); node.append(remove);
  return node;
}

function appendHistoryGroups(content, groups) {
  let total = 0;
  for (const group of groups) {
    const entries = Array.isArray(group.entries) ? group.entries : [];
    if (!entries.length || total >= 200) continue;
    const heading = document.createElement('h2');
    heading.textContent = historyDayLabel(group.key || historyDayKey(entries[0]?.visitedAt));
    content.append(heading);
    const card = document.createElement('div'); card.className = 'library-card';
    for (const item of entries) {
      if (total >= 200) break;
      total += 1;
      card.append(historyRow(item));
    }
    content.append(card);
  }
  return total;
}

function groupHistoryByDay(rows) {
  const groups = new Map();
  for (const item of rows || []) {
    const key = historyDayKey(item.visitedAt) || '未知日期';
    let entries = groups.get(key);
    if (!entries) {
      entries = [];
      groups.set(key, entries);
    }
    entries.push(item);
  }
  const result = [];
  for (const [key, entries] of groups) result.push({ key, entries });
  return result;
}

function renderHistory(content, rawQuery) {
  if (!rawQuery) {
    if (!(currentState.history || []).length) {
      const empty = document.createElement('p'); empty.className = 'empty';
      empty.textContent = '您访问的网页将显示在此处'; content.append(empty); return;
    }
    appendHistoryGroups(content, groupHistoryByDay(currentState.history));
    return;
  }
  const token = ++historyQueryToken;
  const loading = document.createElement('p'); loading.className = 'empty'; loading.textContent = '正在搜索…';
  content.append(loading);
  act(async () => {
    const result = await api.queryHistory(rawQuery);
    if (token !== historyQueryToken || currentState.visiblePage !== 'history' || librarySearch.value.trim() !== rawQuery) return;
    content.replaceChildren();
    const groups = Array.isArray(result?.groups) ? result.groups : [];
    let hasEntries = false;
    for (const group of groups) {
      if ((group.entries || []).length) {
        hasEntries = true;
        break;
      }
    }
    if (!hasEntries) {
      const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = '没有找到搜索结果';
      content.append(empty); return;
    }
    appendHistoryGroups(content, groups);
  });
}

function formatBytes(value) {
  const bytes = Math.max(0, Number(value) || 0);
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function downloadProgressText(item = {}) {
  if (item.state === 'progressing' || item.state === 'starting' || item.state === 'paused') {
    const parts = [];
    if (item.totalBytes > 0) parts.push(`${formatBytes(item.receivedBytes)} / ${formatBytes(item.totalBytes)}`);
    else if (item.receivedBytes > 0) parts.push(formatBytes(item.receivedBytes));
    if (Number.isFinite(item.speedBytesPerSecond) && item.speedBytesPerSecond > 0) parts.push(`${formatBytes(item.speedBytesPerSecond)}/s`);
    if (Number.isFinite(item.etaSeconds) && item.etaSeconds >= 0 && item.totalBytes > 0) {
      parts.push(item.etaSeconds < 1 ? '即将完成' : `还剩约${Math.round(item.etaSeconds)}秒`);
    }
    if (item.state === 'paused') parts.push('已暂停');
    return parts.join(' · ') || '正在准备…';
  }
  return { completed: '已完成', failed: '下载失败', interrupted: '下载中断', cancelled: '已取消' }[item.state] || item.state || '';
}

function downloadRow(item) {
  const node = document.createElement('div'); node.className = 'library-item'; node.append(icon('download'));
  const link = document.createElement('a'); link.textContent = item.title || item.filename || item.fileName || item.url || '文件';
  const sub = document.createElement('small'); sub.textContent = downloadProgressText(item); link.append(sub); node.append(link);
  link.title = item.url || '';
  link.onclick = () => act(() => api.openDownload(item.id));
  const reveal = button('', 'folder', () => api.showDownload(item.id), 'tool');
  reveal.setAttribute('aria-label', '在文件夹中显示');
  reveal.title = '在文件夹中显示';
  node.append(reveal);
  const actions = item.state === 'progressing' ? [['暂停', 'pause'], ['取消', 'cancel']]
    : item.state === 'starting' ? [['取消', 'cancel']]
      : item.state === 'paused' ? [['继续', 'resume'], ['取消', 'cancel']]
        : ['interrupted', 'failed'].includes(item.state) && /^https?:/i.test(item.url || '') ? [['重试', 'retry']] : [];
  for (const [label, action] of actions) node.append(button(label, null, () => action === 'retry' ? api.retryDownload(item.id) : api.downloadAction(item.id, action), 'download-action'));
  if (['completed', 'failed', 'interrupted', 'cancelled'].includes(item.state)) node.append(button('删除', null, () => api.removeDownloadRecord(item.id), 'download-action'));
  return node;
}

function renderDownloads(content, query) {
  const actions = document.createElement('div'); actions.className = 'library-actions';
  actions.append(button('清空已完成', 'dismiss', () => api.clearCompletedDownloads(), 'download-action'));
  content.append(actions);
  const items = [];
  for (const item of currentState.downloads || []) {
    if (!JSON.stringify([item.title, item.url, item.filename, item.fileName]).toLowerCase().includes(query)) continue;
    items.push(item);
    if (items.length === 200) break;
  }
  if (!items.length) {
    const empty = document.createElement('p'); empty.className = 'empty';
    empty.textContent = query ? '没有找到搜索结果' : '下载的文件将显示在此处'; content.append(empty); return;
  }
  const card = document.createElement('div'); card.className = 'library-card';
  for (const item of items) card.append(downloadRow(item));
  content.append(card);
}

function renderLibrary() {
  lastLibrarySignature = librarySignature(currentState);
  const names = { history: '历史记录', downloads: '下载内容', favorites: '书签', settings: '设置' };
  const page = currentState.visiblePage;
  libraryTitle.textContent = names[page] || '';
  librarySearch.placeholder = `搜索${names[page] || ''}`;
  libraryNav.replaceChildren();
  if (page === 'settings') { renderSettings(); return; }
  for (const [key, name] of Object.entries(names)) {
    const node = button(name, {favorites:'star',downloads:'download',settings:'settings',history:'history'}[key], () => api.showPage(key));
    node.classList.toggle('selected', page === key); libraryNav.append(node);
  }
  const content = libraryContent; content.replaceChildren();
  const query = librarySearch.value.toLowerCase();
  const rawQuery = librarySearch.value.trim();
  if (page === 'history') { renderHistory(content, rawQuery); return; }
  if (page === 'downloads') { renderDownloads(content, query); return; }
  if (page === 'favorites') {
    let folder = null;
    for (const item of currentState.bookmarks || []) {
      if (item.id === bookmarkFolderId) {
        folder = item;
        break;
      }
    }
    if (!folder) bookmarkFolderId = 'root-bar';
    const actions = document.createElement('div'); actions.className = 'library-actions';
    actions.append(button('书签栏','folder',()=>{bookmarkFolderId='root-bar';renderLibrary();},'download-action'),button('其他书签','folder',()=>{bookmarkFolderId='root-other';renderLibrary();},'download-action'));
    if (folder?.parentId) actions.append(button('上一级','back',()=>{bookmarkFolderId=folder.parentId;renderLibrary();},'download-action'));
    const create = button('新建文件夹','add',async()=>{
      if (!await openPopup(create,'新建文件夹')) return;
      const form = document.createElement('form'); form.className='popup-form';
      form.innerHTML='<label>名称<input name="title" required maxlength="1024"></label><button class="primary">创建</button>';
      form.onsubmit=event=>{event.preventDefault();act(async()=>{await api.createBookmarkFolder(form.elements.title.value,bookmarkFolderId);await closePopup();});};
      popup.append(form);form.elements.title.focus();
    },'download-action');
    actions.append(create,button('导入','folder',()=>api.importBookmarks(),'download-action'),button('从 Chrome 导入','folder',()=>api.importBrowserBookmarks('chrome'),'download-action'),button('从 Edge 导入','folder',()=>api.importBrowserBookmarks('edge'),'download-action'),button('导出','download',()=>api.exportBookmarks(),'download-action'));
    content.append(actions);
  }
  const items = [];
  for (const item of currentState.bookmarks || []) {
    if (!(query || item.parentId === bookmarkFolderId) || !JSON.stringify([item.title, item.url]).toLowerCase().includes(query)) continue;
    items.push(item);
    if (items.length === 200) break;
  }
  if (!items.length) { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = query ? '没有找到搜索结果' : '保存的书签将显示在此处'; content.append(empty); return; }
  const card = document.createElement('div'); card.className = 'library-card';
  for (const item of items) {
    if (item.id === 'root-bar' || item.id === 'root-other') continue;
    const node = document.createElement('div'); node.className = 'library-item'; node.append(icon(item.type === 'folder' ? 'folder' : 'globe'));
    if (item.type !== 'folder') node.firstElementChild.replaceWith(siteIcon(item));
    node.dataset.bookmarkId = item.id;
    const link = document.createElement('a'); link.textContent = item.title || item.url || '文件';
    if (item.type === 'folder') { link.href = '#'; link.onclick = event => { event.preventDefault(); event.stopPropagation(); bookmarkFolderId = item.id; librarySearch.value = ''; renderLibrary(); }; }
    else if (item.url) { link.href = item.url; }
    const sub = document.createElement('small'); sub.textContent = item.url || ''; link.append(sub); node.append(link);
    card.append(node);
  }
  content.append(card);
}

function passwordTools() {
  const bar = document.createElement('div'); bar.className = 'library-actions';
  bar.append(button('导出密码…', 'download', () => api.exportPasswords(), 'download-action'));
  bar.append(button('导入密码…', 'folder', async () => {
    const result = await api.importPasswords();
    if (result?.imported && result.count > 0) {
      notice(`已成功导入 ${result.count} 个密码`);
      renderLibrary();
    } else if (result?.reason === 'invalid-header') {
      notice('CSV 格式不正确（需包含 url/origin, username, password 列）');
    } else if (result?.imported && result.count === 0) {
      notice('未发现新密码或所有密码已存在');
    }
  }, 'download-action'));
  bar.append(button('生成强密码', 'add', async () => {
    const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*';
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const generated = [...bytes].map(value => charset[value % charset.length]).join('');
    await api.copyText(generated);
    if (!await openPopup(bar, '强密码已复制')) return;
    paragraph('已复制到剪贴板，请妥善保存：');
    paragraph(generated);
    row('完成', 'check', () => {});
  }, 'download-action'));
  return bar;
}

function renderDefaultBrowserCard(content) {
  const heading = document.createElement('h2'); heading.textContent = '默认浏览器'; content.append(heading);
  const card = document.createElement('div'); card.className = 'library-card'; content.append(card);
  const loading = document.createElement('p'); loading.className = 'empty'; loading.textContent = '正在读取…'; card.append(loading);
  const refresh = () => act(async () => {
    let status = null;
    try {
      status = await api.defaultBrowser('status');
    } catch {
      status = null;
    }
    if (!card.isConnected) return;
    card.replaceChildren();
    const item = document.createElement('div'); item.className = 'library-item';
    const label = document.createElement('span');
    const isDefault = Boolean(status && status.http && status.https);
    label.textContent = status ? (isDefault ? 'Gemini 已是默认浏览器' : 'Gemini 尚未设为默认浏览器') : '无法读取默认浏览器状态';
    item.append(icon('globe'), label);
    if (status && !isDefault) item.append(button('设为默认', 'check', async () => { await api.defaultBrowser('set'); refresh(); }, 'download-action'));
    card.append(item);
  });
  refresh();
}

function renderCookieCard(content) {
  const heading = document.createElement('h2'); heading.textContent = '已保存的 Cookie'; content.append(heading);
  const card = document.createElement('div'); card.className = 'library-card'; content.append(card);
  const loading = document.createElement('p'); loading.className = 'empty'; loading.textContent = '正在读取…'; card.append(loading);
  act(async () => {
    const cookies = await api.getCookies();
    if (!card.isConnected) return;
    card.replaceChildren();
    const byDomain = new Map();
    for (const cookie of cookies || []) {
      if (!cookie?.domain) continue;
      if (!byDomain.has(cookie.domain)) byDomain.set(cookie.domain, []);
      byDomain.get(cookie.domain).push(cookie);
    }
    if (!byDomain.size) { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = '没有保存的 Cookie'; card.append(empty); return; }
    let domainCount = 0;
    for (const [domain, list] of byDomain) {
      if (domainCount >= 100) break;
      domainCount += 1;
      const item = document.createElement('div'); item.className = 'library-item';
      const label = document.createElement('span'); label.textContent = domain;
      const sub = document.createElement('small'); sub.textContent = `${list.length} 个 Cookie`; label.append(sub);
      const clear = button('清除', 'dismiss', async () => { for (const cookie of list) await api.removeCookie(cookie.url, cookie.name); renderLibrary(); }, 'download-action');
      item.append(icon('shield'), label, clear); card.append(item);
    }
  });
}

function renderPermissionExceptions(content) {
  const heading = document.createElement('h2'); heading.textContent = '站点权限例外'; content.append(heading);
  const card = document.createElement('div'); card.className = 'library-card'; content.append(card);
  const loading = document.createElement('p'); loading.className = 'empty'; loading.textContent = '正在读取…'; card.append(loading);
  act(async () => {
    const result = await api.getPermissions();
    if (!card.isConnected) return;
    card.replaceChildren();
    const origins = result?.origins || {};
    const names = [];
    for (const origin of Object.keys(origins)) {
      if (origin && Object.keys(origins[origin] || {}).some(key => key !== 'updatedAt')) names.push(origin);
      if (names.length === 100) break;
    }
    if (!names.length) { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = '没有站点例外，全部使用默认设置'; card.append(empty); return; }
    for (const origin of names) {
      const summary = Object.entries(origins[origin]).filter(([key]) => key !== 'updatedAt').map(([key, value]) => `${key}：${typeof value === 'object' ? JSON.stringify(value) : value}`).join('、');
      const item = document.createElement('div'); item.className = 'library-item';
      const label = document.createElement('span'); label.textContent = origin;
      const sub = document.createElement('small'); sub.textContent = summary; label.append(sub);
      const reset = button('重置', 'reload', async () => { await api.resetPermissionOrigin(origin); renderLibrary(); }, 'download-action');
      item.append(icon('tune'), label, reset); card.append(item);
    }
  });
}

function renderSettings() {
  const categories = { passwords:'密码管理器', appearance:'外观', search:'搜索引擎', privacy:'隐私和安全', sitePermissions:'网站设置', downloads:'下载内容', general:'常规', tabs:'标签页', accessibility:'无障碍', reset:'重置设置' };
  const choices = values => values.map(value => [value, String(value)]);
  const controls = [
    ['appearance','theme','模式',[['system','使用设备模式'],['light','浅色'],['dark','深色']]],
    ['appearance','bookmarkBar','显示书签栏',[['new-tab-only','仅在新标签页'],['always','始终显示'],['never','不显示']]],
    ['search','engine','地址栏中使用的搜索引擎',choices(['Google','Bing','DuckDuckGo'])],
    ['privacy','historyRetentionDays','历史记录保留时间',[[30,'30 天'],[60,'60 天'],[90,'90 天'],[180,'180 天'],[365,'一年'],['forever','不限时间']]],
    ...Object.entries({camera:'摄像头',microphone:'麦克风',location:'位置信息',displayCapture:'屏幕共享',notifications:'通知',pointerLock:'鼠标锁定',keyboardLock:'键盘锁定',clipboardRead:'剪贴板'}).map(([key,label]) => ['sitePermissions',key,label,[['ask','询问'],[key === 'clipboardRead' ? 'allow-once' : 'allow-always','允许'],['block','禁止']]]),
    ['downloads','askEveryTime','下载前询问每个文件的保存位置',null],
    ['downloads','removeCompleted','下载完成后保留记录',[['manual','保留，直到手动删除'],['after-download','自动移除记录']]],
    ['general','language','语言',[['system','跟随系统'],['zh','中文'],['en','English'],['ru','Русский']]],
    ['general','startup','启动时',[['new-tab','打开新标签页'],['gemini-start-page','打开起始页'],['pages','打开特定网页']]],
    ['general','startupPages','特定网页（每行一个，优先于“继续上次”）','textarea'],
    ['general','continueWhereLeftOff','继续浏览上次打开的网页',null],
    ['privacy','proxyMode','代理模式',[['system','跟随系统'],['direct','直连'],['manual','手动配置']]],
    ['privacy','proxyRules','代理规则（手动时生效，如 127.0.0.1:7890）','text'],
    ['privacy','proxyBypass','不走代理的地址（逗号分隔）','text'],
    ['tabs','closeWindowWithLastTab','关闭最后一个标签页时关闭窗口',null],
    ['tabs','restoreRecentlyClosedLimit','保留最近关闭的标签页数量',choices([0,5,10,25,50])],
    ['accessibility','textScale','文字大小',[[90,'90%'],[100,'100%'],[110,'110%'],[125,'125%'],[130,'130%']]],
    ['accessibility','reduceMotionOverride','减少动画效果',[['follow-system','跟随系统'],['on','开启'],['off','关闭']]],
  ];
  const query = librarySearch.value.trim().toLowerCase();
  for (const [key,name] of Object.entries(categories)) {
    const node = button(name, {appearance:'edit',search:'search',privacy:'shield',sitePermissions:'tune',downloads:'download',general:'globe',tabs:'folder',accessibility:'person',reset:'reload'}[key], () => { settingsPage = key; librarySearch.value = ''; renderLibrary(); });
    node.classList.toggle('selected', settingsPage === key && !query);
    libraryNav.append(node);
  }
  const content = libraryContent; content.replaceChildren();
  for (const [section,title] of Object.entries(categories)) {
    if (!query && section !== settingsPage) continue;
    const entries = controls.filter(([group,,label]) => group === section && (!query || `${title} ${label}`.toLowerCase().includes(query)));
    if (query && !entries.length) continue;
    const heading = document.createElement('h2'); heading.textContent = title; content.append(heading);
    const card = document.createElement('div'); card.className = 'library-card'; content.append(card);
    if (section === 'passwords') content.append(passwordTools());
    if (section === 'passwords') {
      act(async () => {
        const records = await api.listPasswords();
        if (!card.isConnected) return;
        if (!records.length) { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = '登录网站后，可以选择保存密码'; card.append(empty); }
        for (const record of records) {
          const item = document.createElement('div'); item.className = 'library-item';
          const label = document.createElement('span'); label.textContent = record.origin;
          const username = document.createElement('small'); username.textContent = record.username || '未填写用户名'; label.append(username);
          const remove = button('删除', 'dismiss', async () => { await api.removePassword(record.id); renderLibrary(); }, 'download-action');
          item.append(icon('shield'),label,remove); card.append(item);
        }
      });
    }
    if (section === 'downloads') {
      const location = button(`位置：${currentState.settings.downloads.folder}`, 'folder', () => api.chooseDownloadFolder(), 'library-item setting-action'); card.append(location);
    }
    if (section === 'privacy') {
      const clear = button('删除浏览数据','dismiss',()=>clearDataDialog(clear),'library-item setting-action'); card.append(clear);
    }
    for (const [group, key, label, options] of entries) {
      const item = document.createElement('label'); item.className = 'library-item';
      const text = document.createElement('span'); text.textContent = label;
      // Control kinds: select (options array), textarea ('textarea'), single-line text ('text'), switch (null).
      const kind = options === 'textarea' ? 'textarea' : options === 'text' ? 'text' : options ? 'select' : 'switch';
      const control = document.createElement(kind === 'switch' ? 'input' : kind === 'text' ? 'input' : kind);
      control.setAttribute('aria-label', label);
      const value = currentState.settings[group][key];
      if (kind === 'select') {
        for (const [optionValue, title] of options) { const option = document.createElement('option'); option.value = optionValue; option.textContent = title; control.append(option); }
        control.value = String(value);
      } else if (kind === 'textarea') {
        control.rows = 4;
        control.value = Array.isArray(value) ? value.join('\n') : '';
      } else if (kind === 'text') {
        control.type = 'text';
        control.value = value ?? '';
      } else { control.type = 'checkbox'; control.setAttribute('role', 'switch'); control.checked = value; }
      control.onchange = () => act(() => api.updateSetting(group, key,
        kind === 'textarea' ? control.value.split(/\r?\n/)
          : kind === 'text' ? control.value
            : kind === 'select' ? options.find(([optionValue]) => String(optionValue) === control.value)[0]
              : control.checked));
      item.append(text, control); card.append(item);
    }
    if (section === 'sitePermissions' && !query) {
      renderCookieCard(content);
      renderPermissionExceptions(content);
    }
    if (section === 'general' && !query) renderDefaultBrowserCard(content);
    if (section === 'reset') {
      for (const [key,title] of Object.entries(categories).filter(([key]) => !['reset','passwords'].includes(key))) card.append(button(`重置${title}`, 'reload', () => api.resetSettingsSection(key), 'library-item setting-action'));
    }
  }
  if (!content.children.length) { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = '没有找到搜索结果'; content.append(empty); }
}

async function clearDataDialog(owner) {
  if (!await openPopup(owner,'删除全部浏览数据')) return;
  const form=document.createElement('form');form.className='popup-form';
  for (const [name,title] of [['history','浏览记录'],['cookies','Cookie 和网站数据'],['cache','缓存的图片和文件'],['downloads','下载记录（保留已下载的文件）']]) {
    const label=document.createElement('label');label.className='check-row';
    const input=document.createElement('input');input.type='checkbox';input.name=name;label.append(input,document.createTextNode(title));form.append(label);
  }
  const submit=button('删除数据',null,()=>{},'primary');submit.type='submit';form.append(submit);
  form.onsubmit=event=>{event.preventDefault();act(async()=>{await api.clearBrowsingData({range:'all-time',...Object.fromEntries([...form.querySelectorAll('input')].map(input=>[input.name,input.checked]))});await closePopup();});};
  popup.append(form);
}

$('#close-window').onclick = () => api.closeWindow();
$('#minimize-window').onclick = () => api.minimize();
$('#fullscreen-window').onclick = () => act(() => api.maximize());
$('#add-tab').onclick = () => act(() => api.createTab(''));
$('#back').onclick = () => act(() => api.goBack());
$('#forward').onclick = () => act(() => api.goForward());
$('#reload').onclick = () => act(() => currentState.current?.loading ? api.stop() : api.reload());
$('#home').onclick = () => act(() => api.navigate(''));
$('#favorite').onclick = () => act(() => api.toggleFavorite());
$('#downloads').onclick = () => act(async () => { dlAttention = false; updateDownloadButton(currentState); await recentPopup('downloads'); });
$('#history').onclick = () => act(() => recentPopup('history'));
$('#profile').onclick = () => act(profileMenu);
$('#extensions').onclick = () => act(extensionsMenu);
$('#menu-button').onclick = () => act(appMenu);
librarySearch.oninput = () => {
  clearTimeout(librarySearchTimer);
  // History search hits the full store over IPC — debounce keystrokes.
  if (currentState?.visiblePage === 'history' && librarySearch.value.trim()) {
    librarySearchTimer = setTimeout(renderLibrary, 200);
  } else renderLibrary();
};
$('#address-form').onsubmit = event => { event.preventDefault(); const input = address.value; address.blur(); act(async () => { await closePopup(); await api.navigate(input); }); };
$('#search-form').onsubmit = event => { event.preventDefault(); act(() => api.navigate($('#search-input').value)); };
address.addEventListener('focus', () => address.select());
address.addEventListener('blur', () => {
  address.value = currentState?.current?.url || '';
});
// Ctrl/Cmd + wheel zooms the active page (shell pages live in this document;
// remote pages get keys via focus staying in the view — see titlebar note).
document.addEventListener('wheel', event => {
  if (!(event.ctrlKey || event.metaKey)) return;
  if (!event.deltaY && !event.deltaX) return;
  event.preventDefault();
  act(() => api.zoom((event.deltaY || event.deltaX) < 0 ? 'in' : 'out'));
}, { passive: false });
address.addEventListener('input', () => {
  const query=address.value.trim().toLowerCase();
  const suggestions=$('#address-suggestions');suggestions.replaceChildren();
  if (!query) return;
  const seen=new Set();
  outer: for (const items of [currentState.bookmarks || [], currentState.history || []]) {
    for (const item of items) {
      if (!item.url || seen.has(item.url) || !`${item.title} ${item.url}`.toLowerCase().includes(query)) continue;
      seen.add(item.url);const option=document.createElement('option');option.value=item.url;option.label=item.title || '';suggestions.append(option);
      if (seen.size >= 8) break outer;
    }
  }
});
$('#site-info').onclick = () => act(async () => { if (await openPopup($('#site-info'), '网站信息')) paragraph(currentState.current?.url ? `${currentState.current.url}\n${currentState.current.url.startsWith('https:') ? '连接使用 HTTPS' : '连接未使用 HTTPS'}` : '新标签页'); });
$('#tab-search').onclick = () => act(async () => {
  if (!await openPopup($('#tab-search'), '搜索标签页')) return;
  popup.classList.add('tab-search-popup');
  const input = document.createElement('input'); input.placeholder = '搜索标题或网址'; input.setAttribute('aria-label','搜索标签页'); input.className = 'tab-search-input'; popup.append(input);
  const list = document.createElement('div'); list.className = 'tab-search-results'; popup.append(list);
  const update = () => {
    list.replaceChildren();
    const query = input.value.toLowerCase();
    for (const tab of currentState.tabs) {
      if (!`${tab.title} ${tab.url}`.toLowerCase().includes(query)) continue;
      const entry = button(tab.url ? tab.title : '新标签页', null, async () => { await closePopup(); await api.activateTab(tab.id); }, 'tab-result');
      entry.prepend(siteIcon(tab)); entry.title = `${tab.title}\n${tab.url || ''}`;
      entry.classList.toggle('active', tab.id === currentState.activeTabId);
      const detail = document.createElement('small');
      try { detail.textContent = new URL(tab.url).hostname; } catch { detail.textContent = '新标签页'; }
      entry.lastElementChild.append(detail); list.append(entry);
    }
    if (!list.children.length) { const empty = document.createElement('p'); empty.textContent = '没有匹配的标签页'; list.append(empty); }
  };
  input.onkeydown = event => { if (event.key === 'ArrowDown') { event.preventDefault(); list.querySelector('button')?.focus(); } if (event.key === 'Enter') list.querySelector('button')?.click(); };
  input.oninput = update; update(); input.focus();
});
$('#customize').onclick = () => act(async () => { if (await openPopup($('#customize'), '自定义 Gemini')) { row('浅色', 'settings', () => api.updateSetting('appearance','theme','light')); row('深色', 'settings', () => api.updateSetting('appearance','theme','dark')); row('添加快捷方式', 'add', shortcutDialog); } });
$('#google-apps').onclick = () => act(async () => { if (await openPopup($('#google-apps'), 'Google 应用')) for (const [name,url] of [['搜索','https://www.google.com/'],['Gmail','https://mail.google.com/'],['云端硬盘','https://drive.google.com/'],['YouTube','https://www.youtube.com/']]) row(name,'grid',() => api.navigate(url)); });
document.addEventListener('click', event => {
  const link = event.target.closest('a[href]');
  if (link) { event.preventDefault(); act(() => api.navigate(link.getAttribute('href'))); }
  if (!popup.hidden && !popup.contains(event.target) && !event.target.closest('button')) act(closePopup);
});
document.addEventListener('contextmenu', event => {
  const owner = event.target.closest('[data-bookmark-id]');
  if (!owner) return;
  event.preventDefault();
  act(() => bookmarkMenu(owner, owner.dataset.bookmarkId, {x:event.clientX,y:event.clientY,width:0,height:0}));
});

function renderTabPreviewOverlay(payload = {}, localOffset = {}) {
  // The native view leaves bounded shadow room around this card.
  const box = $('#tab-preview');
  box.replaceChildren();
  if (payload.thumbnail) {
    const shot = document.createElement('img');
    shot.className = 'preview-shot';
    shot.alt = '';
    shot.draggable = false;
    shot.src = payload.thumbnail;
    box.append(shot);
  }
  const head = document.createElement('div'); head.className = 'preview-head';
  if (payload.favicon && /^(https?:|chrome-extension:|data:image\/)/i.test(payload.favicon)) {
    const favicon = document.createElement('img');
    favicon.className = 'tab-favicon'; favicon.alt = ''; favicon.draggable = false;
    favicon.src = payload.favicon;
    head.append(favicon);
  } else {
    head.append(siteIcon({ url: payload.url || '', favicon: '' }));
  }
  const title = document.createElement('span'); title.className = 'preview-title'; title.textContent = payload.url ? payload.title || payload.url : '新标签页';
  head.append(title);
  box.append(head);
  if (payload.url) {
    const url = document.createElement('p'); url.className = 'preview-url'; url.textContent = payload.url;
    box.append(url);
  }
  // Keep the card at the panel origin inside the expanded native view.
  const offsetX = Number.isFinite(Number(localOffset.x)) ? Number(localOffset.x) : 0;
  const offsetY = Number.isFinite(Number(localOffset.y)) ? Number(localOffset.y) : 0;
  box.style.left = `${Math.max(0, offsetX)}px`;
  box.style.top = `${Math.max(0, offsetY)}px`;
  box.hidden = false;
}
async function bookmarkMenu(owner, id, anchor) {
  const item = currentState.bookmarks.find(bookmark => bookmark.id === id);
  if (!item || !await openPopup(owner, '书签菜单', anchor)) return;
  if (item.type !== 'folder') {
    row('打开', 'globe', () => api.navigate(item.url));
    row('在新标签页中打开', 'add', () => api.createTab(item.url));
    rule();
  }
  row(item.type === 'folder' ? '重命名' : '修改…', 'edit', () => {
    popup.replaceChildren();
    const heading = document.createElement('h2'); heading.textContent = item.type === 'folder' ? '重命名文件夹' : '修改书签'; popup.append(heading);
    const form = document.createElement('form'); form.className = 'popup-form';
    form.innerHTML = '<label>名称<input name="title" required maxlength="1024"></label>' + (item.type === 'folder' ? '' : '<label>网址<input name="url" type="url" required></label>') + '<div class="dialog-actions"><button type="button">取消</button><button class="primary">保存</button></div>';
    form.elements.title.value = item.title;
    if (form.elements.url) form.elements.url.value = item.url;
    form.querySelector('[type=button]').onclick = () => act(closePopup);
    form.onsubmit = event => { event.preventDefault(); act(async () => { await api.updateBookmark(item.id,{title:form.elements.title.value,...(form.elements.url ? {url:form.elements.url.value} : {})}); await closePopup(); }); };
    popup.append(form); form.elements.title.focus(); form.elements.title.select();
  }, null, true);
  row('删除', 'dismiss', async () => {
    const result = await api.removeBookmark(item.id);
    if (!result?.requiresConfirmation) { await closePopup(); return; }
    popup.replaceChildren();
    const heading = document.createElement('h2'); heading.textContent = '删除文件夹？'; popup.append(heading);
    paragraph(`“${item.title}”及其中的所有书签都会被删除。`);
    row('取消', null, () => {});
    row('删除文件夹及书签', 'dismiss', () => api.removeBookmark(item.id,true));
  }, null, true);
  rule();
  row('书签管理器', 'folder', () => api.showPage('favorites'));
}
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') { if (drag) act(() => finishDrag({ type: 'cancel' })); hideTabPreview(); if (!api.isOverlay && currentState?.overlay?.open && currentState?.overlay?.surfaceType === 'tab-preview') act(() => api.dismissOverlay()); act(closePopup); act(() => api.stopFind()); address.value = currentState?.current?.url || ''; address.blur(); return; }
  if (!popup.hidden && ['ArrowDown','ArrowUp','Home','End'].includes(event.key) && !['INPUT','SELECT'].includes(event.target.tagName)) {
    const items = [...popup.querySelectorAll('button:not(:disabled)')];
    if (items.length) {
      event.preventDefault();
      const index = items.indexOf(document.activeElement);
      items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length-1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    }
    return;
  }
  if (!(event.ctrlKey || event.metaKey)) return;
  const key = event.key.toLowerCase();
  if (key === 'o') { event.preventDefault(); act(() => api.openLocal('file')); return; }
  if (key === 's') { event.preventDefault(); act(() => api.savePage()); return; }
  if (key === 'g') { event.preventDefault(); act(() => lastFindText ? api.findInPage(lastFindText, { forward: !event.shiftKey, findNext: false }) : findDialog()); return; }
  if (/^[1-9]$/.test(event.key) && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    const tabList = currentState?.tabs || [];
    if (!tabList.length) return;
    const num = parseInt(event.key, 10);
    const targetTab = num === 9 ? tabList[tabList.length - 1] : tabList[num - 1];
    if (targetTab) act(() => api.activateTab(targetTab.id));
    return;
  }
  if (event.shiftKey && (key === 'delete' || event.key === 'Delete')) {
    event.preventDefault();
    act(() => clearDataDialog(null));
    return;
  }
  const action = key === 'l' ? () => { address.focus(); address.select(); } : key === 't' ? () => event.shiftKey ? api.restoreRecentlyClosed() : api.createTab('') : key === 'w' ? () => api.closeTab(currentState.activeTabId) : key === 'n' ? () => event.shiftKey ? api.createPrivateWindow() : api.createWindow() : key === 'r' ? () => api.reload() : key === 'h' ? () => api.showPage('history') : key === 'j' ? () => api.showPage('downloads') : key === 'd' ? () => api.toggleFavorite() : key === 'f' ? findDialog : null;
  if (action) { event.preventDefault(); act(action); }
});
tabs.addEventListener('click', event => {
  const tab = event.target.closest('.tab');
  if (!tab) return;
  if (event.target.closest('.tab-audio')) {
    const live = currentState.tabs.find(item => item.id === tab.dataset.id);
    act(() => api.muteTab(tab.dataset.id, !(live && live.muted)));
    return;
  }
  if (event.target.closest('.tab-close')) { suppressTabPreview(); act(() => api.closeTab(tab.dataset.id)); }
});
tabs.addEventListener('auxclick', event => { const tab = event.target.closest('.tab'); if (event.button === 1 && tab) { suppressTabPreview(); act(() => api.closeTab(tab.dataset.id)); } });
// Tab hover previews: a stationary hover is required before the card opens,
// and no preview may interrupt a close click or a tab drag. Both complaints
// (sweep jank + sticky close/drag) are this same timer.
const TAB_PREVIEW_HOVER_MS = 800;
const TAB_PREVIEW_COOLDOWN_MS = 1200;
const TAB_PREVIEW_MOVE_TOLERANCE_PX = 8;
let tabPreviewTimer = null;
let tabPreviewFor = null;
let tabPreviewShownThumb = null;
let tabPreviewNode = null;
let tabPreviewPendingId = null;
let tabPreviewAnchorX = 0;
let tabPreviewAnchorY = 0;
let tabPreviewSuppressUntil = 0;
const tabPreviewRefreshTried = new Set();
function tabPreviewSuppressed() {
  return drag != null || Date.now() < tabPreviewSuppressUntil;
}
function suppressTabPreview() {
  clearTimeout(tabPreviewTimer);
  tabPreviewTimer = null;
  tabPreviewPendingId = null;
  tabPreviewSuppressUntil = Date.now() + TAB_PREVIEW_COOLDOWN_MS;
  hideTabPreview();
  if (!api.isOverlay && currentState?.overlay?.open && currentState?.overlay?.surfaceType === 'tab-preview') {
    act(() => api.dismissOverlay());
  }
}
function hideTabPreview() {
  clearTimeout(tabPreviewTimer);
  tabPreviewTimer = null;
  tabPreviewPendingId = null;
  tabPreviewFor = null;
  tabPreviewShownThumb = null;
  tabPreviewNode = null;
  $('#tab-preview').hidden = true;
}
function scheduleTabPreview(node, id, x, y) {
  clearTimeout(tabPreviewTimer);
  tabPreviewPendingId = id;
  tabPreviewAnchorX = x;
  tabPreviewAnchorY = y;
  tabPreviewTimer = setTimeout(() => {
    tabPreviewTimer = null;
    tabPreviewPendingId = null;
    showTabPreview(node, id);
  }, TAB_PREVIEW_HOVER_MS);
}
function showTabPreview(node, id, thumbnailOverride = null) {
  if (tabPreviewSuppressed()) return;
  const tab = currentState.tabs.find(item => item.id === id);
  if (!tab || !node.isConnected) return;
  // Restored tabs may never have produced a thumbnail: ask main for one and
  // repaint this card inline when it lands. Parked views reject the capture.
  if (tab.url && !tab.thumbnail && !tab.loading && thumbnailOverride === null) {
    const key = `${id}|${tab.url}`;
    if (!tabPreviewRefreshTried.has(key)) {
      tabPreviewRefreshTried.add(key);
      if (tabPreviewRefreshTried.size > 50) tabPreviewRefreshTried.delete(tabPreviewRefreshTried.values().next().value);
      act(async () => {
        const result = await api.refreshTabThumbnail(id).catch(() => null);
        if (tabPreviewFor !== id || !result?.thumbnail || !tabPreviewNode?.isConnected) return;
        showTabPreview(tabPreviewNode, id, result.thumbnail);
      });
    }
  }
  // Never clobber an open menu or sheet; previews may replace previews.
  if (currentState.overlay?.open && currentState.overlay?.surfaceType !== 'tab-preview') return;
  tabPreviewFor = id;
  tabPreviewNode = node;
  const thumbnail = thumbnailOverride || tab.thumbnail || null;
  tabPreviewShownThumb = thumbnail;
  if (currentState.visiblePage === 'browser' && !api.isOverlay) {
    // The remote page is a native view above this document: render the card
    // in a panel-sized overlay view instead, without stealing focus. A small
    // panel keeps compositing (and backdrop blur) cheap on weak GPUs.
    const rect = node.getBoundingClientRect();
    const anchor = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    act(() => api.showOverlay('tab-preview', {
      title: tab.url ? tab.title : '新标签页',
      url: tab.url || '',
      favicon: tab.favicon || '',
      thumbnail,
      tabId: id,
      anchor,
      panelWidth: 344,
      panelHeight: thumbnail ? 300 : 150,
    }, anchor, { focus: false }));
    return;
  }
  const box = $('#tab-preview');
  box.replaceChildren();
  // Thumbnails are captured while tabs are visible and ride along in state,
  // so hovering never depends on screenshotting a parked view.
  if (thumbnail) {
    const shot = document.createElement('img');
    shot.className = 'preview-shot';
    shot.alt = '';
    shot.draggable = false;
    shot.src = thumbnail;
    box.append(shot);
  }
  const head = document.createElement('div'); head.className = 'preview-head';
  head.append(siteIcon(tab));
  const title = document.createElement('span'); title.className = 'preview-title'; title.textContent = tab.url ? tab.title : '新标签页';
  head.append(title);
  const close = document.createElement('button'); close.className = 'preview-close'; close.title = '关闭标签页';
  close.setAttribute('aria-label', '关闭标签页');
  close.append(icon('dismiss'));
  close.onclick = event => { event.stopPropagation(); suppressTabPreview(); act(() => api.closeTab(id)); };
  head.append(close);
  box.append(head);
  if (tab.url) {
    const url = document.createElement('p'); url.className = 'preview-url'; url.textContent = tab.url;
    box.append(url);
  }
  const rect = node.getBoundingClientRect();
  box.style.left = `${Math.max(8, Math.min(innerWidth - 336, rect.x))}px`;
  box.style.top = `${Math.min(innerHeight - 280, rect.bottom + 8)}px`;
  box.hidden = false;
}
tabs.addEventListener('pointerover', event => {
  const node = event.target.closest('.tab');
  if (!node || node.dataset.id === tabPreviewFor) return;
  // Hovering the close/mute button means "click", not "preview": never arm
  // the timer there, or every close click summons a card on top of itself.
  if (event.target.closest('.tab-close, .tab-audio')) {
    clearTimeout(tabPreviewTimer);
    tabPreviewTimer = null;
    tabPreviewPendingId = null;
    return;
  }
  if (event.relatedTarget && event.relatedTarget instanceof Node && node.contains(event.relatedTarget)) return;
  if (tabPreviewSuppressed()) return;
  scheduleTabPreview(node, node.dataset.id, event.clientX, event.clientY);
});
tabs.addEventListener('pointermove', event => {
  if (!tabPreviewTimer || !tabPreviewPendingId) return;
  const moved = Math.hypot(event.clientX - tabPreviewAnchorX, event.clientY - tabPreviewAnchorY);
  if (moved <= TAB_PREVIEW_MOVE_TOLERANCE_PX) return;
  const node = event.target.closest('.tab');
  if (!node || node.dataset.id !== tabPreviewPendingId) return;
  if (event.target.closest('.tab-close, .tab-audio')) {
    clearTimeout(tabPreviewTimer);
    tabPreviewTimer = null;
    tabPreviewPendingId = null;
    return;
  }
  // The pointer is still travelling across the strip: re-arm the stationary
  // hover timer instead of opening while sweeping.
  scheduleTabPreview(node, node.dataset.id, event.clientX, event.clientY);
});
tabs.addEventListener('pointerleave', () => {
  hideTabPreview();
  // The overlay card floats above the page outside this document: only ever
  // dismiss it when it is actually a preview, never a menu or sheet.
  if (!api.isOverlay && currentState?.overlay?.open && currentState?.overlay?.surfaceType === 'tab-preview') {
    act(() => api.dismissOverlay());
  }
});
tabs.addEventListener('pointerdown', () => {
  suppressTabPreview();
});
tabs.addEventListener('contextmenu', event => {
  const node = event.target.closest('.tab'); if (!node) return; event.preventDefault();
  hideTabPreview();
  act(async () => { if (!await openPopup(node, '标签页')) return; const tab = currentState.tabs.find(item => item.id === node.dataset.id); if (!tab) return; row('复制标签页', 'copy', () => api.duplicateTab(tab.id)); if (tab.url) row('复制链接', 'external', () => api.copyText(tab.url)); row(tab.pinned ? '取消固定' : '固定', 'star', () => api.pinTab(tab.id, !tab.pinned)); row(tab.muted ? '取消静音' : '将网站静音', 'audio', () => api.muteTab(tab.id, !tab.muted)); if (tab.url && tab.sleeping !== true) row('休眠标签页', 'pause', () => api.sleepTab(tab.id)); rule(); row('关闭', 'dismiss', () => api.closeTab(tab.id)); row('重新打开关闭的标签页', 'history', () => api.restoreRecentlyClosed(), 'Ctrl+Shift+T'); });
});
tabs.addEventListener('keydown', event => {
  const tab = event.target.closest('.tab'); if (!tab || event.target.closest('button')) return;
  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); act(() => api.activateTab(tab.dataset.id)); }
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); const next = event.key === 'ArrowLeft' ? tab.previousElementSibling : tab.nextElementSibling; if (next) act(async () => { await api.activateTab(next.dataset.id); next.focus(); }); }
});
const linkDrag = event => !drag && [...(event.dataTransfer?.types || [])].some(type => type === 'text/uri-list' || type === 'text/plain' || type === 'Files');
function linkDropUrl(event) {
  if (event.dataTransfer?.files?.length) {
    const file = event.dataTransfer.files[0];
    const path = (api.getPathForFile ? api.getPathForFile(file) : '') || file.path || '';
    if (path) {
      let normalized = path.replace(/\\/g, '/');
      if (!normalized.startsWith('/')) normalized = '/' + normalized;
      return encodeURI(`file://${normalized}`);
    }
  }
  const value = (event.dataTransfer.getData('text/uri-list') || event.dataTransfer.getData('text/plain')).split(/\r?\n/).find(line => line.trim() && !line.startsWith('#'))?.trim();
  try { const url = new URL(value); if (['http:', 'https:', 'file:'].includes(url.protocol)) return url.href; } catch {}
  return null;
}
// Insertion slot among unpinned tabs for a link drop at clientX.
function linkDropSlot(clientX) {
  const nodes = [...tabs.children].filter(node => node.classList.contains('tab') && !node.classList.contains('closing'));
  const normals = nodes.filter(node => !node.classList.contains('pinned'));
  for (let i = 0; i < normals.length; i++) {
    const rect = normals[i].getBoundingClientRect();
    if (clientX < rect.left + rect.width / 2) return { index: i, node: normals[i], before: true };
  }
  if (normals.length) return { index: normals.length, node: normals[normals.length - 1], before: false };
  // Only pinned tabs (or none): insert right after the pinned section.
  const pinned = nodes.filter(node => node.classList.contains('pinned'));
  return { index: 0, node: pinned[pinned.length - 1] || null, before: false };
}
function updateDropIndicator(clientX) {
  const slot = linkDropSlot(clientX);
  let bar = $('#drop-indicator');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'drop-indicator';
    bar.hidden = true;
    $('.titlebar').append(bar);
  }
  const strip = $('.titlebar').getBoundingClientRect();
  let x;
  if (slot.node) {
    const rect = slot.node.getBoundingClientRect();
    x = (slot.before ? rect.left : rect.right) - strip.left - 1;
  } else {
    x = tabs.getBoundingClientRect().left - strip.left;
  }
  bar.style.left = `${Math.round(x)}px`;
  bar.hidden = false;
}
function hideDropIndicator() {
  const bar = $('#drop-indicator');
  if (bar) bar.hidden = true;
}
document.addEventListener('dragenter', event => { if (linkDrag(event)) document.body.classList.add('link-drag'); });
document.addEventListener('dragleave', event => { if (event.clientX <= 0 || event.clientY <= 0 || event.clientX >= innerWidth || event.clientY >= innerHeight) document.body.classList.remove('link-drag'); });
document.addEventListener('pointermove', event => { if (!event.buttons) document.body.classList.remove('link-drag'); });
for (const type of ['drop', 'dragend']) document.addEventListener(type, () => { document.body.classList.remove('link-drag'); hideDropIndicator(); });
$('.titlebar').addEventListener('dragover', event => { if (linkDrag(event)) { event.preventDefault(); event.dataTransfer.dropEffect = 'link'; } });
$('.titlebar').addEventListener('drop', event => {
  event.preventDefault();
  hideDropIndicator();
  const href = linkDropUrl(event);
  if (href) act(() => api.createTab(href));
});
tabs.addEventListener('dragover', event => {
  if (!linkDrag(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'link';
  updateDropIndicator(event.clientX);
});
tabs.addEventListener('dragleave', event => {
  if (!event.relatedTarget || !tabs.contains(event.relatedTarget)) hideDropIndicator();
});
tabs.addEventListener('drop', event => {
  if (!linkDrag(event)) return;
  event.preventDefault();
  event.stopPropagation();
  const href = linkDropUrl(event);
  const slot = linkDropSlot(event.clientX);
  hideDropIndicator();
  if (href) act(() => api.createTab(href, { index: slot.index }));
});
const mainArea = $('main');
if (mainArea) {
  mainArea.addEventListener('dragover', event => {
    if (linkDrag(event)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'link';
    }
  });
  mainArea.addEventListener('drop', event => {
    if (!linkDrag(event)) return;
    event.preventDefault();
    const href = linkDropUrl(event);
    if (href) act(() => api.createTab(href));
  });
}
tabs.addEventListener('dragstart', event => event.preventDefault());
// The tab strip must never steal keyboard focus from the page on mouse
// clicks: video shortcuts and page hotkeys keep working, like in Edge.
// (Keyboard Tab navigation still focuses tabs normally.)
$('.titlebar').addEventListener('mousedown', event => { event.preventDefault(); });
tabs.addEventListener('wheel', event => {
  if (event.ctrlKey || event.metaKey) return;
  if (tabs.scrollWidth <= tabs.clientWidth + 1) return;
  const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : 0;
  if (!delta) return;
  event.preventDefault();
  tabs.scrollLeft = deviceSnap(tabs.scrollLeft + delta);
}, { passive: false });
tabs.addEventListener('scroll', queueDividerAlignment, { passive: true });
tabs.addEventListener('transitionend', queueDividerAlignment);
// Moving across monitors can change devicePixelRatio: re-snap everything.
function watchDevicePixelRatio() {
  const query = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  query.addEventListener('change', () => { snapTabWidths(); watchDevicePixelRatio(); }, { once: true });
}
watchDevicePixelRatio();
tabs.addEventListener('pointerdown', event => {
  const node = event.target.closest('.tab');
  if (drag || event.button !== 0 || !node || event.target.closest('button')) return;
  const nodes = [...tabs.children].filter(tab => tab.classList.contains('pinned') === node.classList.contains('pinned'));
  const rects = nodes.map(tab => tab.getBoundingClientRect());
  const index = nodes.indexOf(node);
  drag = { node, nodes, rects, index, destination: index, x: event.clientX, moved: false, settling: false };
  for (const tab of tabs.children) {
    tab.classList.toggle('selected', tab === node);
    tab.setAttribute('aria-selected', String(tab === node));
  }
  tabs.setPointerCapture(event.pointerId);
  act(() => api.selectTab(node.dataset.id));
});
tabs.addEventListener('pointermove', event => {
  if (!drag || drag.settling) return;
  const { node, nodes, rects, index } = drag;
  const origin = rects[index];
  const delta = Math.max(rects[0].left - origin.left, Math.min(rects.at(-1).right - origin.right, event.clientX - drag.x));
  if (!drag.moved && Math.abs(delta) < 5) return;
  drag.moved = true;
  tabs.classList.add('reordering');
  node.classList.add('dragging');
  node.style.transform = `translateX(${delta}px)`;
  const left = origin.left + delta;
  const right = origin.right + delta;
  let destination = index;
  for (let i = 0; i < rects.length; i++) {
    const midpoint = rects[i].left + rects[i].width / 2;
    if (i < index && left <= midpoint) { destination = i; break; }
    if (i > index && right >= midpoint) destination = i;
  }
  const destinationChanged = destination !== drag.destination;
  drag.destination = destination;
  if (destinationChanged) {
    nodes.forEach((tab, i) => {
      if (tab === node) return;
      const shift = i > index && i <= destination ? -origin.width : i < index && i >= destination ? origin.width : 0;
      tab.style.transform = `translateX(${shift}px)`;
    });
  }
});
async function finishDrag(event) {
  if (!drag || drag.settling) return;
  const finished = drag;
  finished.settling = true;
  const commit = event.type === 'pointerup' && finished.moved;
  const destination = commit ? finished.destination : finished.index;
  const target = finished.nodes[destination];
  if (finished.moved) {
    if (!commit) finished.nodes.forEach(node => { if (node !== finished.node) node.style.transform = ''; });
    const offset = finished.rects[destination].left - finished.rects[finished.index].left;
    const animation = finished.node.animate([
      { transform: finished.node.style.transform },
      { transform: `translateX(${offset}px)` },
    ], { duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 160, easing: 'cubic-bezier(.2,0,0,1)', fill: 'forwards' });
    await animation.finished;
    if (commit && destination !== finished.index) await act(() => api.reorderTab(finished.node.dataset.id, target.dataset.id, destination > finished.index ? 'after' : 'before'));
    currentState = await api.getState();
    animation.cancel();
  }
  tabs.classList.remove('reordering');
  for (const node of finished.nodes) { node.classList.remove('dragging'); node.style.transform = ''; }
  drag = null;
  snapTabWidths();
  // A drag just ended under the pointer: keep previews suppressed briefly so
  // the card doesn't open on the tab the pointer was released over.
  tabPreviewSuppressUntil = Date.now() + TAB_PREVIEW_COOLDOWN_MS;
  hideTabPreview();
  if (currentState) render(currentState);
  if (event.type === 'pointerup') await api.activateTab(finished.node.dataset.id);
}
for (const event of ['pointerup','pointercancel','lostpointercapture']) tabs.addEventListener(event, event => act(() => finishDrag(event)));
window.addEventListener('blur', () => act(() => finishDrag({ type: 'cancel' })));
new ResizeObserver(reportViewport).observe($('main'));
new ResizeObserver(positionPopup).observe(popup);
window.addEventListener('resize', () => {
  const rect = popupOwner?.getBoundingClientRect();
  if (rect) popupAnchor = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  positionPopup();
});
// Inline snapped widths go stale when the window size changes: re-snap.
let snapQueued = false;
window.addEventListener('resize', () => {
  if (snapQueued) return;
  snapQueued = true;
  requestAnimationFrame(() => { snapQueued = false; snapTabWidths(); });
});
// The strip itself can change size without a window resize (bookmark bar
// toggles, layout shifts): re-snap on real box changes only, so widths
// adapt without needing a click on the strip. Fires rarely: no power cost.
let stripBoxWidth = 0;
new ResizeObserver(() => {
  const width = tabs.clientWidth;
  if (width === stripBoxWidth) return;
  stripBoxWidth = width;
  snapTabWidths();
}).observe(tabs);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (currentState) render(currentState); });
if (api.isOverlay) {
  document.documentElement.classList.add('overlay-document');
  api.onOverlayState(message => act(async () => {
    // Hover previews refresh constantly while sweeping tabs: render the card
    // straight from the message. A full getState (all thumbnails, history)
    // per hover is what locked the browser up.
    if (message.surfaceType === 'tab-preview') {
      popupOwner = null;
      popup.hidden = true;
      renderTabPreviewOverlay(message.payload || {}, message.localOffset || {});
      return;
    }
    currentState = await api.getState();
    render(currentState);
    popupOwner = null;
    popupAnchor = message.payload?.anchor || message.bounds;
    popup.hidden = true;
    $('#tab-preview').hidden = true;
    if (message.payload?.passwordOffer) {
      const offer = message.payload.passwordOffer;
      passwordOfferToken = offer.token;
      await openPopup(null,'保存密码？',message.payload.anchor);
      paragraph(offer.origin);
      paragraph(`用户名：${offer.username || '未填写'}　密码：••••••••`);
      row('保存', 'check', async () => { await api.passwordDecision(offer.token,true); passwordOfferToken = null; await closePopup(); }, null, true);
      row('暂不保存', 'dismiss', closePopup, null, true);
    } else if (message.payload?.bookmarkId) {
      await bookmarkMenu(null,message.payload.bookmarkId,message.payload.anchor);
    } else if (message.payload?.chromePopup) {
      if (message.payload.title === '在页面中查找') await findDialog();
      else document.getElementById(message.payload.chromePopup)?.click();
    } else if (message.payload?.tabId) {
      [...tabs.children].find(node => node.dataset.id === message.payload.tabId)?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    } else {
      const isContextMenu = message.payload?.contextMenu === true;
      await openPopup(null, isContextMenu ? '' : message.payload?.label || '菜单', null, isContextMenu);
      if (message.payload?.message) paragraph(message.payload.message);
      for (const item of message.payload?.items || message.payload?.options || []) {
        if (item.type === 'separator') { rule(); continue; }
        const node = button(item.label || item.title || '', item.icon || 'globe', async () => { await api.overlayAction(message.nonce, item.action, item.payload || {}); await closePopup(); });
        node.disabled = item.enabled === false;
        popup.append(node);
      }
    }
  }));
}
api.onFocusAddress(() => { address.focus(); address.select(); });
api.onFindShortcut(() => act(findDialog));
api.onFileShortcut(action => act(() => action === 'open-local' ? api.openLocal('file') : api.savePage()));
api.onBookmarkShortcut(() => act(() => api.toggleFavorite()));
let receivedState = false;
api.onState(state => { receivedState = true; render(state); });
act(async () => { const state = await api.getState(); if (!receivedState) render(state); });
async function recentPopup(kind) {
  const title = kind === 'history' ? '历史记录' : '最近的下载记录';
  if (!await openPopup(document.getElementById(kind), title)) return;
  popup.classList.add('recent-popup');
  const records = currentState[kind] || [];
  if (!records.length) paragraph(kind === 'history' ? '您访问过的网页会显示在这里' : '下载的文件会显示在这里');
  for (const item of records.slice(0, 10)) {
    const entry = document.createElement('div'); entry.className = 'recent-item';
    const isDownload = kind === 'downloads';
    const open = button(item.title || item.filename || item.fileName || item.url || '文件', isDownload ? 'download' : 'globe', async () => { await closePopup(); await (isDownload ? api.openDownload(item.id) : api.navigate(item.url)); }, 'recent-open');
    if (!isDownload) open.firstElementChild.replaceWith(siteIcon(item));
    const detail = document.createElement('small');
    let host = item.url || '';
    try { host = new URL(host).hostname; } catch {}
    const states = { completed:'已完成',progressing:'正在下载',starting:'正在开始',paused:'已暂停',cancelled:'已取消',interrupted:'下载中断',failed:'下载失败' };
    detail.textContent = isDownload ? states[item.state] || host : host;
    open.lastElementChild.append(detail); entry.append(open);
    if (isDownload) {
      const reveal = button('', 'folder', () => api.showDownload(item.id), 'tool');
      reveal.title = '在文件夹中显示'; reveal.setAttribute('aria-label',reveal.title);
      entry.append(reveal);
    }
    popup.append(entry);
  }
  rule();
  row(kind === 'history' ? '查看所有历史记录' : '显示所有下载内容', 'forward', () => api.showPage(kind), kind === 'history' ? 'Ctrl+H' : 'Ctrl+J');
}
