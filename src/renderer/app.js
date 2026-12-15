'use strict';

(() => {
  const api = window.gemini;
  if (!api) return;

  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const GROUP_COLORS = { blue: '#3551D2', cyan: '#0B7A9E', green: '#1D844B', yellow: '#B87A00', orange: '#C85912', red: '#C42727', pink: '#B5387D', purple: '#7B3FC4', grey: '#5E6470' };
  const SEARCH_ENGINES = { Google: 'Google', Bing: 'Bing', Baidu: 'Baidu', DuckDuckGo: 'DuckDuckGo', Ecosia: 'Ecosia', google: 'Google', bing: 'Bing', baidu: 'Baidu', duckduckgo: 'DuckDuckGo' };
  const INTERNAL_HOSTS = new Set(['newtab', 'split-view-new-tab', 'settings', 'history', 'bookmarks', 'favorites', 'downloads', 'extensions', 'home']);

  let state = null;
  let webuiPromise = null;
  let toastTimer = null;
  let dragTabId = null;
  let omniItems = [];
  let omniSel = -1;
  let omniQuerySeq = 0;
  let lastViewportKey = '';
  let viewportVer = 0;
  let splitRatio = 0.5;
  let splitOrientation = 'horizontal';
  let wasStealth = Boolean(api.startsInStealth);

  const isInternalUrl = (u) => {
    const s = String(u || '').trim();
    if (!s || s === 'about:blank') return true;
    const m = /^(?:helium|gemini|chrome):\/\/([^/?#]+)/i.exec(s);
    return Boolean(m && INTERNAL_HOSTS.has(m[1].toLowerCase()));
  };
  const internalKind = (tab, fallback = 'browser') => {
    const norm = (k) => (k === 'favorites' ? 'bookmarks' : (k === 'home' ? 'newtab' : k));
    if (fallback && fallback !== 'browser') return norm(fallback);
    if (!tab) return 'newtab';
    if (tab.localPage) return norm(tab.localPage);
    const m = /^(?:helium|gemini|chrome):\/\/([^/?#]+)/i.exec(String(tab.url || ''));
    return m ? norm(m[1].toLowerCase()) : (!tab.url || tab.url === 'about:blank' ? 'newtab' : null);
  };
  const isRemoteTab = (t) => Boolean(t && !t.localPage && t.url && !isInternalUrl(t.url));
  const getActiveTab = () => state?.tabs?.find((t) => t.id === state.activeTabId) || state?.tabs?.[0] || null;
  const hasLiveRemoteView = () => {
    if (!state || state.stealthCover || state.visiblePage !== 'browser') return false;
    const active = getActiveTab();
    if (isRemoteTab(active)) return true;
    const sp = state.splitView;
    if (sp?.leftTabId && sp?.rightTabId) {
      const other = state.tabs.find((t) => t.id === (sp.leftTabId === active?.id ? sp.rightTabId : sp.leftTabId));
      if (isRemoteTab(other)) return true;
    }
    return false;
  };
  const showToast = (msg) => {
    const el = $('#status-toast');
    if (!el) return;
    el.textContent = String(msg || '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
  };
  const loadWebUI = () => window.HeliumWebUI
    ? Promise.resolve(window.HeliumWebUI)
    : (webuiPromise ||= new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'webui.js'; s.onload = () => res(window.HeliumWebUI); s.onerror = rej; document.head.appendChild(s); }));

  function applyTheme(settings) {
    const r = document.documentElement;
    const ap = settings?.appearance || {};
    const tb = settings?.toolbar || {};
    const bh = settings?.behavior || {};
    const ac = settings?.accessibility || {};
    const dark = ap.theme === 'dark' || (ap.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches) || Boolean(state?.privateMode);
    Object.assign(r.dataset, {
      theme: dark ? 'dark' : 'light', accent: ap.accent || 'grayscale', atmosphere: ap.atmosphereTheme || 'off',
      density: ap.density || 'default', layout: ap.layout || 'vertical',
      roundedFrame: String(ap.roundedFrame !== false), centeredBar: String(ap.centeredBar !== false),
      minimalUrl: String(ap.minimalUrl !== false), showProgress: String(ap.showProgressBar !== false),
      showHome: String(tb.showHome !== false), showZoom: String(tb.showZoom !== false),
      zen: String(Boolean(ap.zen)), zenTopPinned: String(Boolean(ap.zenTopPinned)),
      zenSidebarPinned: String(Boolean(ap.zenSidebarPinned)), verticalSide: ap.verticalSide === 'right' ? 'right' : 'left',
      sidebarHidden: String(Boolean(ap.verticalCollapsed)), bookmarks: String(Boolean(ap.bookmarksBar)),
      sidePanelRight: String(ap.sidePanelRight !== false), reducedMotion: String(Boolean(ac.reducedMotion)),
      dimHibernated: String(bh.dimHibernated !== false),
    });
    if (ap.verticalWidth) r.style.setProperty('--h-vtab-w', `${Math.max(150, Math.min(360, Number(ap.verticalWidth) || 200))}px`);
    if (ap.accent === 'custom' && ap.customHue != null) {
      const h = Number(ap.customHue) || 220;
      r.style.setProperty('--h-primary', `hsl(${h} 68% ${dark ? 68 : 48}%)`);
      r.style.setProperty('--h-focus-ring', `hsl(${h} 72% ${dark ? 70 : 50}%)`);
    } else { r.style.removeProperty('--h-primary'); r.style.removeProperty('--h-focus-ring'); }
    for (const [id, k] of [['#btn-downloads', 'showDownloads'], ['#btn-extensions', 'showExtensions'], ['#btn-ublock', 'showUblock'], ['#btn-side-panel', 'showSidePanel'], ['#btn-tab-search', 'showTabSearch'], ['#btn-split-view', 'showSplitView'], ['#btn-profile', 'showProfile']]) {
      const n = $(id); if (n) n.hidden = tb[k] === false;
    }
    const bm = $('#bookmarks-bar'); if (bm) bm.hidden = !ap.bookmarksBar;
  }

  /* Unified Action Table (shared by Shell & Overlay Document) */
  const SHARED_ACTIONS = {
    navigate: (p) => api.navigate(p.url || ''),
    'activate-tab': (p) => api.activateTab(p.id),
    'new-tab': (p) => api.createTab(p.url || ''),
    'new-window': () => api.createWindow(),
    incognito: () => api.createPrivateWindow(),
    'show-page': (p) => api.showPage(p.page),
    zoom: (p) => api.zoom(p.dir),
    fullscreen: () => api.toggleFullscreen(),
    devtools: () => api.openDevTools(),
    print: () => api.print(),
    'save-page': () => api.savePage(),
    'close-window': () => api.closeWindow(),
    'toggle-ublock': () => api.toggleUblock(),
    'purge-ublock': () => api.purgeUblockFilters(),
    'toggle-ext': (p) => api.toggleExtension(p.key),
    'ext-unpacked': () => api.manageExtension('import-directory'),
    'dl-open': (p) => api.openDownload(p.id),
    'dl-show': (p) => api.showDownload(p.id),
    'dl-action': (p) => api.downloadAction(p.id, p.op),
    'split-close': () => api.closeSplitView(),
    'tab-pin': (p) => api.pinTab(p.id),
    'tab-mute': (p) => api.muteTab(p.id),
    'tab-dup': (p) => api.duplicateTab(p.id),
    'tab-sleep': (p) => api.sleepTab(p.id),
    'tab-close': (p) => api.closeTab(p.id),
    'tab-close-others': (p) => api.closeOtherTabs(p.id),
    'tab-close-right': (p) => api.closeTabsToRight(p.id),
    'tab-group-new': (p) => api.createGroup({ title: 'Group', color: 'blue', tabIds: [p.id] }),
    'tab-ungroup': (p) => api.setTabGroup(p.id, null),
    'perm-respond': (p) => api.permissionResponse(p.id, p.decision),
    'set-perm': (p) => api.setPermissionOrigin(p.origin, p.capability, p.decision),
    'bookmark-save': (p) => api.saveBookmark(p),
    'bookmark-remove': (p) => api.removeBookmark(p.id, true),
    'clear-data': (p) => api.clearBrowsingData(p),
    'restore-closed': (p) => api.restoreRecentlyClosed(p.url || ''),
  };

  function placeFloating(el, anchor, alignRight = false) {
    el.style.left = '0px'; el.style.top = '0px';
    const r = el.getBoundingClientRect();
    let x = alignRight ? (anchor.x + (anchor.width || 0) - r.width) : anchor.x;
    let y = anchor.y + (anchor.height || 0) + 4;
    if (y + r.height > innerHeight - 8) y = Math.max(8, anchor.y - r.height - 4);
    el.style.left = `${Math.round(Math.max(8, Math.min(innerWidth - r.width - 8, x)))}px`;
    el.style.top = `${Math.round(Math.max(8, y))}px`;
  }

  function buildMenuDom(items, onAct) {
    const menu = document.createElement('div');
    menu.className = 'h-menu';
    for (const it of items || []) {
      if (it.type === 'separator') { menu.appendChild(Object.assign(document.createElement('div'), { className: 'h-menu-sep' })); continue; }
      if (it.type === 'zoom') {
        const row = Object.assign(document.createElement('div'), { className: 'h-zoom-row' });
        row.innerHTML = `<span>Zoom</span><div class="h-zoom-btns"><button class="h-zoom-btn" data-z="out">−</button><span>${esc(it.zoomPct || '100%')}</span><button class="h-zoom-btn" data-z="in">+</button><button class="h-zoom-btn" data-z="fs" title="Fullscreen">⛶</button></div>`;
        row.querySelector('[data-z="out"]').onclick = () => onAct('zoom', { dir: 'out' }, false);
        row.querySelector('[data-z="in"]').onclick = () => onAct('zoom', { dir: 'in' }, false);
        row.querySelector('[data-z="fs"]').onclick = () => onAct('fullscreen', {}, true);
        menu.appendChild(row);
        continue;
      }
      const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'h-menu-item', disabled: it.enabled === false });
      btn.innerHTML = `<span class="h-menu-item-label">${esc(it.label)}</span>${it.accel ? `<span class="h-menu-accel">${esc(it.accel)}</span>` : ''}`;
      btn.onclick = () => onAct(it.action, it.payload || {}, true);
      menu.appendChild(btn);
    }
    return menu;
  }

  function renderBubbleContent(el, kind, data, act, close) {
    if (kind === 'tab-search') {
      el.innerHTML = `<div class="h-bubble-title">Search tabs</div><input class="h-input" placeholder="Search open & closed tabs…" autofocus><div class="h-ts-list" style="margin-top:8px;max-height:300px;overflow:auto"></div>`;
      const inp = el.querySelector('input'); const list = el.querySelector('.h-ts-list');
      const draw = () => {
        const q = inp.value.trim().toLowerCase(); list.innerHTML = '';
        for (const t of (data.tabs || []).filter((x) => !q || `${x.title} ${x.url}`.toLowerCase().includes(q))) {
          const b = Object.assign(document.createElement('button'), { className: 'h-menu-item', innerHTML: `<span class="h-menu-item-label">${esc(t.title || t.url || 'New Tab')}</span>` });
          b.onclick = () => act('activate-tab', { id: t.id }); list.appendChild(b);
        }
        const closed = (data.closedTabs || []).filter((x) => !q || `${x.title} ${x.url}`.toLowerCase().includes(q)).slice(0, 8);
        if (closed.length) {
          list.appendChild(Object.assign(document.createElement('div'), { className: 'h-menu-sep' }));
          for (const c of closed) {
            const b = Object.assign(document.createElement('button'), { className: 'h-menu-item', innerHTML: `<span class="h-menu-item-label">↺ ${esc(c.title || c.url)}</span>` });
            b.onclick = () => act('restore-closed', { url: c.url }); list.appendChild(b);
          }
        }
      };
      inp.oninput = draw; draw(); setTimeout(() => inp.focus(), 10); return;
    }
    if (kind === 'ublock') {
      const on = data.enabled !== false;
      el.innerHTML = `<div class="h-bubble-title"><span>uBlock Shield</span><button class="h-btn${on ? ' h-btn--primary' : ''}" data-u="toggle">${on ? 'On' : 'Paused'}</button></div>
        <div class="h-bubble-row"><span>Blocked on this page</span><strong>${Number(data.tabBlocked || 0)}</strong></div>
        <div class="h-bubble-row"><span>Blocked total</span><strong>${Number(data.totalBlocked || 0)}</strong></div>
        <div class="h-bubble-row"><button class="h-btn" data-u="purge">Reset counter</button><button class="h-btn" data-u="close">Done</button></div>`;
      el.querySelector('[data-u="toggle"]').onclick = () => act('toggle-ublock');
      el.querySelector('[data-u="purge"]').onclick = () => act('purge-ublock');
      el.querySelector('[data-u="close"]').onclick = close; return;
    }
    if (kind === 'downloads') {
      const items = (data.downloads || []).slice(0, 8);
      el.innerHTML = `<div class="h-bubble-title"><span>Downloads</span><button class="h-btn" data-d="all">Full page</button></div>
        ${items.length ? items.map((d) => `<div class="h-bubble-row"><span class="h-menu-item-label" title="${esc(d.filename)}">${esc(d.filename || 'File')}</span><span>${d.state === 'completed' ? `<button class="h-btn" data-open="${esc(d.id)}">Open</button>` : esc(d.state)}</span></div>`).join('') : '<p class="h-bubble-sub">No recent downloads.</p>'}`;
      el.querySelector('[data-d="all"]').onclick = () => act('show-page', { page: 'downloads' });
      el.querySelectorAll('[data-open]').forEach((b) => { b.onclick = () => act('dl-open', { id: b.dataset.open }); }); return;
    }
    if (kind === 'extensions') {
      const exts = data.extensions || [];
      el.innerHTML = `<div class="h-bubble-title"><span>Extensions</span><button class="h-btn" data-e="manage">Manage</button></div>
        ${exts.length ? exts.map((x) => `<div class="h-bubble-row"><span class="h-menu-item-label">${esc(x.name || x.id)}</span><button class="h-toggle" role="switch" aria-checked="${x.enabled !== false}" data-tog="${esc(x.key || x.id)}"></button></div>`).join('') : '<p class="h-bubble-sub">No extensions installed.</p>'}
        <div class="h-bubble-row"><button class="h-btn" data-e="load">Load unpacked…</button></div>`;
      el.querySelector('[data-e="manage"]').onclick = () => act('show-page', { page: 'extensions' });
      el.querySelector('[data-e="load"]').onclick = () => act('ext-unpacked');
      el.querySelectorAll('[data-tog]').forEach((b) => { b.onclick = () => act('toggle-ext', { key: b.dataset.tog }); }); return;
    }
    if (kind === 'page-info') {
      const u = data.url || ''; const origin = (() => { try { return new URL(u).origin; } catch { return ''; } })();
      el.innerHTML = `<div class="h-bubble-title">${esc(origin || 'Internal page')}</div>
        <p class="h-bubble-sub">${u.startsWith('https://') ? '🔒 Connection is secure (HTTPS)' : (isInternalUrl(u) ? 'Helium built-in page' : '⚠ Connection is not secure')}</p>
        ${origin ? `<div class="h-bubble-row"><span>Notifications</span><select class="h-select" data-cap="notifications"><option value="ask">Ask</option><option value="allow">Allow</option><option value="block">Block</option></select></div>
        <div class="h-bubble-row"><span>Camera & Mic</span><select class="h-select" data-cap="media"><option value="ask">Ask</option><option value="allow">Allow</option><option value="block">Block</option></select></div>` : ''}
        <div class="h-bubble-row"><button class="h-btn" data-pi="settings">Site settings</button></div>`;
      el.querySelector('[data-pi="settings"]').onclick = () => act('show-page', { page: 'settings' });
      el.querySelectorAll('[data-cap]').forEach((s) => { s.onchange = () => act('set-perm', { origin, capability: s.dataset.cap, decision: s.value }); }); return;
    }
    if (kind === 'bookmark') {
      const bm = data.bookmark;
      el.innerHTML = `<div class="h-bubble-title">${bm ? 'Edit bookmark' : 'Add bookmark'}</div>
        <input class="h-input" data-bm="title" value="${esc(bm?.title || data.title || '')}" placeholder="Name">
        <select class="h-select" data-bm="folder" style="width:100%;margin-top:8px">${(data.folders || [{ rawId: 'root-bar', title: 'Bookmarks Bar' }]).map((f) => `<option value="${esc(f.rawId || f.id)}" ${(bm?.parentId || 'root-bar') === (f.rawId || f.id) ? 'selected' : ''}>${esc(f.title)}</option>`).join('')}</select>
        <div class="h-modal-actions">${bm ? '<button class="h-btn h-btn--danger" data-bm="remove">Remove</button>' : ''}<button class="h-btn h-btn--primary" data-bm="save">Done</button></div>`;
      el.querySelector('[data-bm="save"]').onclick = () => act('bookmark-save', { id: bm?.id, title: el.querySelector('[data-bm="title"]').value, url: data.url, parentId: el.querySelector('[data-bm="folder"]').value });
      if (bm) el.querySelector('[data-bm="remove"]').onclick = () => act('bookmark-remove', { id: bm.id }); return;
    }
    if (kind === 'profile') {
      el.innerHTML = `<div class="h-bubble-title">${esc(data.profileName || 'Default')}</div>
        <p class="h-bubble-sub">${data.privateMode ? 'Incognito window' : 'Local browser profile'}</p>
        <div class="h-bubble-row"><button class="h-btn" data-pr="win">New window</button><button class="h-btn" data-pr="inc">Incognito</button></div>
        <div class="h-bubble-row"><button class="h-btn" data-pr="set">Customize profile…</button></div>`;
      el.querySelector('[data-pr="win"]').onclick = () => act('new-window');
      el.querySelector('[data-pr="inc"]').onclick = () => act('incognito');
      el.querySelector('[data-pr="set"]').onclick = () => act('show-page', { page: 'settings' });
    }
  }

  /* ================= OVERLAY DOCUMENT MODE ================= */
  if (api.isOverlay) {
    document.documentElement.classList.add('overlay-document');
    const root = Object.assign(document.createElement('div'), { id: 'overlay-root', className: 'h-popup-layer' });
    document.body.appendChild(root);
    let curMsg = null;
    const close = () => { root.innerHTML = ''; curMsg = null; api.dismissOverlay(); };
    const run = async (nonce, act, p = {}, shouldClose = true) => {
      if (act === 'split-enter') await api.setSplitView(p.leftTabId, p.rightTabId);
      else if (SHARED_ACTIONS[act]) await SHARED_ACTIONS[act](p);
      else await api.overlayAction(nonce, act, p);
      if (shouldClose) close();
    };
    api.onOverlayState((msg) => {
      curMsg = msg; root.innerHTML = '';
      if (!msg?.visible) return;
      if (msg.payload?.settings) applyTheme(msg.payload.settings);
      const { surfaceType, payload = {}, nonce } = msg;
      const anchor = payload.anchor || msg.bounds || { x: 16, y: 40, width: 1, height: 1 };
      if (surfaceType === 'omnibox') {
        const box = Object.assign(document.createElement('div'), { className: 'h-omnibox-popup' });
        Object.assign(box.style, { position: 'fixed', left: `${anchor.x}px`, top: `${anchor.y}px`, width: `${anchor.width}px`, transform: 'none' });
        (payload.items || []).forEach((it, i) => {
          const row = Object.assign(document.createElement('div'), { className: `h-omni-row${i === payload.selectedIndex ? ' is-selected' : ''}` });
          row.innerHTML = `<span class="h-omni-primary">${esc(it.title)}</span><span class="h-omni-secondary">${esc(it.sub || '')}</span>${it.tag ? `<span class="h-omni-tag">${esc(it.tag)}</span>` : ''}`;
          row.onmousedown = (e) => { e.preventDefault(); run(nonce, it.tabId ? 'activate-tab' : 'navigate', it.tabId ? { id: it.tabId } : { url: it.url }); };
          box.appendChild(row);
        });
        root.appendChild(box);
      } else if (surfaceType === 'menu') {
        const m = buildMenuDom(payload.items, (a, p, c) => run(nonce, a, p, c));
        root.appendChild(m); placeFloating(m, anchor, Boolean(payload.alignRight));
      } else if (surfaceType === 'bubble') {
        const b = Object.assign(document.createElement('div'), { className: 'h-bubble' });
        renderBubbleContent(b, payload.kind, payload.data || {}, (a, p) => run(nonce, a, p), close);
        root.appendChild(b); placeFloating(b, anchor, payload.alignRight !== false);
      } else if (surfaceType === 'sheet' || surfaceType === 'permission') {
        const bg = Object.assign(document.createElement('div'), { className: 'h-modal-backdrop' });
        const dlg = Object.assign(document.createElement('div'), { className: 'h-modal' });
        const opts = payload.options || [{ label: 'Block', action: 'perm-respond', payload: { id: payload.id, decision: 'block' } }, { label: 'Allow', primary: true, action: 'perm-respond', payload: { id: payload.id, decision: 'allow' } }];
        dlg.innerHTML = `<h2>${esc(payload.title || `${payload.origin || 'This site'} wants ${payload.capability || 'permission'}`)}</h2><p class="h-bubble-sub">${esc(payload.message || '')}</p><div class="h-modal-actions"></div>`;
        opts.forEach((o) => {
          const b = Object.assign(document.createElement('button'), { type: 'button', className: `h-btn${o.primary ? ' h-btn--primary' : ''}`, textContent: o.label });
          b.onclick = () => run(nonce, o.action, o.payload || {}); dlg.querySelector('.h-modal-actions').appendChild(b);
        });
        bg.appendChild(dlg); bg.onclick = (e) => { if (e.target === bg) close(); }; root.appendChild(bg);
      }
    });
    root.onmousedown = (e) => { if (e.target === root) close(); };
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && curMsg?.visible) close(); });
    api.getState().then((s) => s?.settings && applyTheme(s.settings)).catch(() => {});
    api.overlayReady();
    return;
  }

  /* ================= SHELL DOCUMENT MODE ================= */
  if (api.startsInStealth) { document.body.classList.add('stealth-cover'); if ($('#stealth-bar')) $('#stealth-bar').hidden = false; }
  if (api.nativeTitleBar) document.body.classList.add('native-titlebar');

  const clearDrag = () => document.querySelectorAll('.is-drag-over-before,.is-drag-over-after').forEach((n) => n.classList.remove('is-drag-over-before', 'is-drag-over-after'));
  const showSplitDropZones = (v) => { $('#split-drop-start').classList.toggle('is-visible', v); $('#split-drop-end').classList.toggle('is-visible', v); };

  function createTabNode(tab, vertical) {
    const el = Object.assign(document.createElement('div'), { className: vertical ? 'h-vtab' : 'h-tab', draggable: true });
    el.dataset.tabId = tab.id; el.setAttribute('role', 'tab');
    el.innerHTML = `<span class="h-tab-favicon"></span><span class="h-tab-title"></span><button class="h-tab-audio" type="button" title="Toggle mute" hidden>🔊</button><button class="h-tab-close" type="button" title="Close tab" aria-label="Close">×</button>`;
    el.onpointerdown = (e) => {
      if (e.button === 1) { e.preventDefault(); api.closeTab(tab.id); return; }
      if (e.button === 0 && !e.target.closest('.h-tab-close,.h-tab-audio')) api.activateTab(tab.id);
    };
    el.querySelector('.h-tab-close').onclick = (e) => { e.stopPropagation(); api.closeTab(tab.id); };
    el.querySelector('.h-tab-audio').onclick = (e) => { e.stopPropagation(); api.muteTab(tab.id); };
    el.oncontextmenu = (e) => { e.preventDefault(); openTabContextMenu(tab, e.clientX, e.clientY); };
    el.ondragstart = (e) => { dragTabId = tab.id; e.dataTransfer?.setData('text/plain', tab.id); showSplitDropZones(true); };
    el.ondragend = () => { dragTabId = null; showSplitDropZones(false); clearDrag(); };
    el.ondragover = (e) => {
      if (!dragTabId || dragTabId === tab.id) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const before = vertical ? (e.clientY < r.top + r.height / 2) : (e.clientX < r.left + r.width / 2);
      el.classList.toggle('is-drag-over-before', before); el.classList.toggle('is-drag-over-after', !before);
    };
    el.ondragleave = () => el.classList.remove('is-drag-over-before', 'is-drag-over-after');
    el.ondrop = (e) => {
      e.preventDefault();
      const src = dragTabId || e.dataTransfer?.getData('text/plain');
      const before = el.classList.contains('is-drag-over-before'); clearDrag();
      if (src && src !== tab.id) api.reorderTab(src, tab.id, before ? 'before' : 'after');
    };
    return el;
  }

  function patchTab(el, tab, activeId) {
    el.classList.toggle('is-active', tab.id === activeId);
    el.classList.toggle('is-pinned', Boolean(tab.pinned));
    el.classList.toggle('is-hibernated', Boolean(tab.sleeping || tab.hibernated));
    el.setAttribute('aria-selected', String(tab.id === activeId));
    const title = tab.title || 'New Tab';
    el.title = tab.title || tab.url || 'New Tab';
    el.querySelector('.h-tab-title').textContent = title;
    const fav = tab.loading
      ? '<svg viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="5.5" stroke="var(--h-primary)" stroke-width="2" stroke-dasharray="22 12"/></svg>'
      : (tab.favicon && /^(https?:|data:|file:|chrome-extension:)/i.test(tab.favicon) ? `<img src="${esc(tab.favicon)}" alt="" loading="lazy">` : `<span>${esc(title.charAt(0).toUpperCase() || 'H')}</span>`);
    el.querySelector('.h-tab-favicon').innerHTML = fav;
    const aud = el.querySelector('.h-tab-audio');
    aud.hidden = !(tab.audible || tab.muted);
    if (!aud.hidden) aud.textContent = tab.muted ? '🔇' : '🔊';
  }

  const tabNodeCache = new Map();
  let lastTabLayoutKey = '';

  function getTabNode(tab, vertical) {
    const key = `${vertical ? 'v' : 'h'}:${tab.id}`;
    let el = tabNodeCache.get(key);
    if (!el) { el = createTabNode(tab, vertical); tabNodeCache.set(key, el); }
    patchTab(el, tab, state.activeTabId);
    return el;
  }

  function renderTabs() {
    const tabs = state.tabs || [];
    const groups = new Map((state.groups || []).map((g) => [g.id, g]));
    const activeId = state.activeTabId;
    const layout = state.settings?.appearance?.layout || 'vertical';
    document.documentElement.dataset.dynamicTabs = String(tabs.length > 1);

    const alive = new Set(tabs.map((t) => t.id));
    for (const [k] of tabNodeCache) if (!alive.has(k.slice(2))) tabNodeCache.delete(k);

    const structureKey = `${layout}|${state.splitView?.leftTabId || ''}:${state.splitView?.rightTabId || ''}|${tabs.map((t) => `${t.id}:${t.pinned ? 1 : 0}:${t.groupId || ''}`).join(',')}|${(state.groups || []).map((g) => `${g.id}:${g.collapsed ? 1 : 0}:${g.title}:${g.color}`).join(',')}`;
    if (structureKey === lastTabLayoutKey) {
      for (const t of tabs) {
        const el = tabNodeCache.get(`${layout === 'vertical' && !t.pinned ? 'v' : 'h'}:${t.id}`);
        if (el) patchTab(el, t, activeId);
      }
      return;
    }
    lastTabLayoutKey = structureKey;

    if (layout === 'vertical') {
      const pinnedEl = $('#vertical-pinned'); const listEl = $('#vertical-tabstrip');
      pinnedEl.replaceChildren(); listEl.replaceChildren();
      const split = state.splitView; const seenG = new Set(); const seenS = new Set();
      for (const tab of tabs) {
        if (tab.pinned) { pinnedEl.appendChild(getTabNode(tab, false)); continue; }
        if (split?.leftTabId && split?.rightTabId && (tab.id === split.leftTabId || tab.id === split.rightTabId)) {
          if (seenS.has(split.leftTabId)) continue;
          seenS.add(split.leftTabId);
          const w = Object.assign(document.createElement('div'), { className: 'h-vsplit-group' });
          for (const sid of [split.leftTabId, split.rightTabId]) {
            const st = tabs.find((x) => x.id === sid);
            if (st) w.appendChild(getTabNode(st, true));
          }
          listEl.appendChild(w); continue;
        }
        if (tab.groupId && groups.has(tab.groupId)) {
          if (seenG.has(tab.groupId)) continue;
          seenG.add(tab.groupId);
          const g = groups.get(tab.groupId);
          const gEl = Object.assign(document.createElement('div'), { className: `h-vtab-group${g.collapsed ? ' is-collapsed' : ''}` });
          gEl.style.setProperty('--tab-group-color', GROUP_COLORS[g.color] || g.color || '#3551D2');
          const hdr = Object.assign(document.createElement('div'), { className: 'h-vtab-group-header', innerHTML: `<span>${g.collapsed ? '▸' : '▾'}</span><span class="h-tab-title">${esc(g.title || 'Group')}</span>` });
          hdr.onclick = () => api.setGroupCollapsed(g.id, !g.collapsed);
          const body = Object.assign(document.createElement('div'), { className: 'h-vtab-group-body' });
          tabs.filter((x) => x.groupId === g.id && !x.pinned).forEach((gt) => body.appendChild(getTabNode(gt, true)));
          gEl.append(hdr, body); listEl.appendChild(gEl); continue;
        }
        listEl.appendChild(getTabNode(tab, true));
      }
      return;
    }

    const box = layout === 'compact' ? $('#compact-tabstrip-scroll') : $('#tabstrip-scroll');
    if (!box) return;
    box.replaceChildren();
    const seenG = new Set();
    for (const tab of tabs) {
      if (tab.groupId && groups.has(tab.groupId) && !seenG.has(tab.groupId)) {
        seenG.add(tab.groupId);
        const g = groups.get(tab.groupId);
        const c = Object.assign(document.createElement('button'), { type: 'button', className: 'h-group-chip', textContent: g.title || 'Group' });
        c.style.setProperty('--tab-group-color', GROUP_COLORS[g.color] || g.color || '#3551D2');
        c.onclick = () => api.setGroupCollapsed(g.id, !g.collapsed); box.appendChild(c);
      }
      if (tab.groupId && groups.get(tab.groupId)?.collapsed) continue;
      box.appendChild(getTabNode(tab, false));
    }
  }

  function renderToolbar() {
    const tab = getActiveTab();
    $('#btn-back').disabled = !tab?.canGoBack;
    $('#btn-forward').disabled = !tab?.canGoForward;
    $('#btn-reload').title = tab?.loading ? 'Stop (Esc)' : 'Reload (Ctrl+R)';
    const inp = $('#omnibox-input');
    if (document.activeElement !== inp) {
      inp.value = isInternalUrl(tab?.url) ? '' : (tab?.url || '');
      const u = String(tab?.url || '').trim();
      let host = '';
      if (u && !isInternalUrl(u)) {
        try { const p = new URL(u); host = state?.settings?.appearance?.minimalUrl !== false ? p.hostname.replace(/^www\./, '') : `${p.hostname}${p.pathname === '/' ? '' : p.pathname}`; } catch { host = u; }
      }
      $('#omnibox-display').innerHTML = host ? `<span class="h-loc-host">${esc(host)}</span>` : '<span class="h-loc-placeholder">Search or enter web address</span>';
      $('#location-bar').classList.remove('has-input');
    }
    const prog = $('#location-progress');
    prog.classList.toggle('is-loading', Boolean(tab?.loading));
    prog.style.setProperty('--prog', tab?.loading ? '72%' : '0%');
    const zPct = Math.round((tab?.zoomFactor || 1) * 100);
    const zBtn = $('#btn-zoom-pill');
    zBtn.hidden = !(state.settings?.toolbar?.showZoom !== false && zPct !== 100);
    if (!zBtn.hidden) zBtn.textContent = `${zPct}%`;
    $('#btn-bookmark-star').classList.toggle('is-bookmarked', Boolean(tab?.url && (state.bookmarks || []).some((b) => b.url === tab.url)));
    $('#btn-split-view').classList.toggle('is-split-active', Boolean(state.splitView?.leftTabId));
    $('#btn-split-view').setAttribute('aria-pressed', String(Boolean(state.splitView?.leftTabId)));
    $('#btn-ublock').classList.toggle('is-paused', state.ublockEnabled === false);
    $('#btn-side-panel').setAttribute('aria-pressed', String(Boolean(state.sidePanelOpen)));
    if (state.settings?.appearance?.bookmarksBar) {
      const items = (state.bookmarks || []).filter((b) => !b.parentId || b.parentId === 'root-bar' || b.parentId === 'bar').slice(0, 30);
      $('#bookmarks-bar').innerHTML = items.map((b) => `<button class="h-bm-btn" type="button" data-url="${esc(b.url)}" title="${esc(b.url)}">${esc(b.title || b.url)}</button>`).join('');
    }
  }

  async function renderPane(el, tab, fallback = 'browser') {
    const kind = internalKind(tab, fallback);
    if (!kind) {
      el.classList.add('is-remote');
      if (el.dataset.renderKey !== 'remote') { el.dataset.renderKey = 'remote'; el.innerHTML = ''; }
      return;
    }
    el.classList.remove('is-remote');
    const ui = await loadWebUI();
    ui.renderPage(el, kind, tab?.url || '', state, api);
  }

  function renderViewports() {
    if (!state || state.stealthCover) return;
    const frame = $('#contents-frame');
    const sp = state.splitView;
    const isSplit = Boolean(state.visiblePage === 'browser' && sp?.leftTabId && sp?.rightTabId);
    frame.classList.toggle('is-split', isSplit);
    frame.classList.toggle('is-split-vertical', isSplit && splitOrientation === 'vertical');
    $('#split-resizer').hidden = !isSplit;
    $('#split-pane-end').hidden = !isSplit;
    if (isSplit) {
      $('#split-pane-start').style.flex = `${splitRatio} 1 0`;
      $('#split-pane-end').style.flex = `${1 - splitRatio} 1 0`;
      $('#split-pane-start').classList.toggle('is-active', state.activeTabId === sp.leftTabId);
      $('#split-pane-end').classList.toggle('is-active', state.activeTabId === sp.rightTabId);
      renderPane($('#viewport'), state.tabs.find((t) => t.id === sp.leftTabId), 'browser');
      renderPane($('#viewport-secondary'), state.tabs.find((t) => t.id === sp.rightTabId), 'browser');
    } else {
      $('#split-pane-start').style.flex = '1 1 0';
      $('#split-pane-start').classList.add('is-active');
      renderPane($('#viewport'), getActiveTab(), state.visiblePage);
      $('#viewport-secondary').innerHTML = ''; $('#viewport-secondary').dataset.renderKey = '';
    }
    const side = $('#side-panel');
    side.hidden = !state.sidePanelOpen;
    if (state.sidePanelOpen) {
      const view = state.sidePanelView || 'bookmarks';
      $('#side-panel-select').value = view;
      loadWebUI().then((ui) => ui.renderSidePanel($('#side-panel-body'), view, state, api));
    }
    reportViewport(false);
  }

  function reportViewport(force = false) {
    if (document.body.classList.contains('stealth-cover')) return;
    const r = $('#viewport')?.getBoundingClientRect();
    if (!r || r.width < 10 || r.height < 10) return;
    const p = { x: Math.round(r.left), y: Math.round(r.top), width: Math.max(1, Math.round(r.width)), height: Math.max(1, Math.round(r.height)), version: ++viewportVer, stable: true, secondary: null };
    if (!$('#split-pane-end').hidden) {
      const r2 = $('#viewport-secondary').getBoundingClientRect();
      if (r2.width >= 10 && r2.height >= 10) p.secondary = { x: Math.round(r2.left), y: Math.round(r2.top), width: Math.max(1, Math.round(r2.width)), height: Math.max(1, Math.round(r2.height)) };
    }
    const key = JSON.stringify([p.x, p.y, p.width, p.height, p.secondary]);
    if (!force && key === lastViewportKey) return;
    lastViewportKey = key;
    api.reportViewport(p);
  }

  function applyState(next) {
    if (!next) return;
    state = next;
    applyTheme(state.settings);
    const isStealth = Boolean(state.stealthCover);
    document.body.classList.toggle('stealth-cover', isStealth);
    document.body.classList.toggle('stealth-dark', state.stealthDark === true);
    document.body.classList.toggle('stealth-light', state.stealthDark === false);
    if ($('#stealth-bar')) $('#stealth-bar').hidden = !isStealth;
    if (wasStealth && !isStealth) {
      closePopups(); lastViewportKey = ''; reportViewport(true);
      requestAnimationFrame(() => reportViewport(true));
    }
    wasStealth = isStealth;
    if (isStealth) return;
    renderTabs(); renderToolbar(); renderViewports();
  }

  function closePopups() {
    $('#popup-layer').hidden = true; $('#popup-layer').innerHTML = '';
    $('#omnibox-popup').hidden = true; $('#modal-backdrop').hidden = true;
    $('#location-bar').setAttribute('aria-expanded', 'false');
    if (hasLiveRemoteView()) api.dismissOverlay();
  }

  async function dispatchAction(act, p = {}) {
    if (act === 'find') return openFindBar();
    if (act === 'clear-data-modal') return openClearDataModal();
    if (act === 'split-enter') {
      const l = p.leftTabId || getActiveTab()?.id; if (!l) return;
      const other = state.tabs.find((t) => t.id !== l);
      const r = p.rightTabId || other?.id || await api.createTab('helium://split-view-new-tab', { activate: false });
      if (l && r && l !== r) return api.setSplitView(l, r);
      return;
    }
    if (act === 'split-swap') return state?.splitView?.leftTabId && api.setSplitView(state.splitView.rightTabId, state.splitView.leftTabId);
    if (act === 'split-orient') { splitOrientation = splitOrientation === 'horizontal' ? 'vertical' : 'horizontal'; return renderViewports(); }
    if (SHARED_ACTIONS[act]) return SHARED_ACTIONS[act](p);
  }

  const rectOf = (elOrPt) => elOrPt instanceof Element
    ? (() => { const r = elOrPt.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }; })()
    : { x: Math.round(elOrPt.x), y: Math.round(elOrPt.y), width: 1, height: 1 };

  function showMenu(items, target, { alignRight = false } = {}) {
    const anchor = rectOf(target);
    if (hasLiveRemoteView()) return api.showOverlay('menu', { items, anchor, alignRight, settings: state.settings }, anchor);
    closePopups();
    const layer = $('#popup-layer'); layer.hidden = false;
    const m = buildMenuDom(items, (a, p, c) => { if (c) closePopups(); dispatchAction(a, p); });
    layer.appendChild(m); placeFloating(m, anchor, alignRight);
  }

  function showBubble(kind, target, data = {}, alignRight = true) {
    const anchor = rectOf(target);
    if (hasLiveRemoteView()) return api.showOverlay('bubble', { kind, data, anchor, alignRight, settings: state.settings }, anchor);
    closePopups();
    const layer = $('#popup-layer'); layer.hidden = false;
    const b = Object.assign(document.createElement('div'), { className: 'h-bubble' });
    renderBubbleContent(b, kind, data, (a, p) => { closePopups(); dispatchAction(a, p); }, closePopups);
    layer.appendChild(b); placeFloating(b, anchor, alignRight);
  }

  function openTabContextMenu(tab, x, y) {
    showMenu([
      { label: 'New tab to the right', action: 'new-tab' },
      { label: 'Duplicate', action: 'tab-dup', payload: { id: tab.id } },
      { label: tab.pinned ? 'Unpin' : 'Pin', action: 'tab-pin', payload: { id: tab.id } },
      { label: tab.muted ? 'Unmute site' : 'Mute site', action: 'tab-mute', payload: { id: tab.id } },
      { type: 'separator' },
      { label: tab.groupId ? 'Remove from group' : 'Add tab to new group', action: tab.groupId ? 'tab-ungroup' : 'tab-group-new', payload: { id: tab.id } },
      { label: 'Add tab to Split View', action: 'split-enter', payload: { leftTabId: tab.id } },
      { label: 'Sleep / Hibernate tab', action: 'tab-sleep', payload: { id: tab.id } },
      { type: 'separator' },
      { label: 'Close', accel: 'Ctrl+W', action: 'tab-close', payload: { id: tab.id } },
      { label: 'Close other tabs', action: 'tab-close-others', payload: { id: tab.id } },
      { label: 'Close tabs to the right', action: 'tab-close-right', payload: { id: tab.id } },
    ], { x, y });
  }

  function openClearDataModal() {
    if (hasLiveRemoteView()) return api.showOverlay('sheet', { title: 'Delete browsing data', message: 'Clear browsing history, cookies, and cached files?', options: [{ label: 'Cancel', action: 'dismiss' }, { label: 'Delete data', primary: true, action: 'clear-data', payload: { history: true, cookies: true, cache: true } }] });
    const bg = $('#modal-backdrop'); const dlg = $('#modal-dialog');
    dlg.innerHTML = `<h2>Delete browsing data</h2><div class="h-bubble-row"><label><input type="checkbox" id="cd-hist" checked> Browsing history</label></div><div class="h-bubble-row"><label><input type="checkbox" id="cd-cook" checked> Cookies & site data</label></div><div class="h-bubble-row"><label><input type="checkbox" id="cd-cache" checked> Cached files</label></div><div class="h-modal-actions"><button class="h-btn" id="cd-cancel">Cancel</button><button class="h-btn h-btn--primary" id="cd-go">Delete data</button></div>`;
    bg.hidden = false; $('#cd-cancel').onclick = () => { bg.hidden = true; };
    $('#cd-go').onclick = async () => { await api.clearBrowsingData({ history: $('#cd-hist').checked, cookies: $('#cd-cook').checked, cache: $('#cd-cache').checked }); bg.hidden = true; showToast('Browsing data cleared'); };
  }

  async function updateOmniboxSuggestions(query) {
    const seq = ++omniQuerySeq; const q = query.trim();
    const eng = SEARCH_ENGINES[state?.settings?.search?.engine || state?.settings?.general?.searchEngine || 'google'] || 'Google';
    const items = [];
    if (q) {
      const isUrl = /^(https?:\/\/|helium:\/\/|gemini:\/\/|file:\/\/)/i.test(q) || (/^[^\s]+\.[a-z]{2,}(\/|$)/i.test(q) && !q.includes(' '));
      items.push({ title: q, sub: isUrl ? 'Go to address' : `${eng} Search`, url: q, tag: isUrl ? 'URL' : eng });
      (state?.tabs || []).filter((x) => `${x.title} ${x.url}`.toLowerCase().includes(q.toLowerCase())).slice(0, 3).forEach((t) => items.push({ title: t.title || t.url, sub: t.url, tabId: t.id, tag: 'Switch to tab' }));
      (state?.bookmarks || []).filter((x) => `${x.title} ${x.url}`.toLowerCase().includes(q.toLowerCase())).slice(0, 3).forEach((b) => items.push({ title: b.title || b.url, sub: b.url, url: b.url, tag: 'Bookmark' }));
      try {
        const hist = await api.queryHistory(q, { limit: 5 });
        if (seq !== omniQuerySeq) return;
        for (const h of hist || []) if (!items.some((x) => x.url === h.url)) items.push({ title: h.title || h.url, sub: h.url, url: h.url });
      } catch {}
    } else (state?.history || []).slice(0, 6).forEach((h) => items.push({ title: h.title || h.url, sub: h.url, url: h.url }));
    omniItems = items.slice(0, 8); omniSel = omniItems.length ? 0 : -1;
    renderOmniboxPopup();
  }

  function renderOmniboxPopup() {
    const pop = $('#omnibox-popup'); const bar = $('#location-bar');
    if (!omniItems.length || document.activeElement !== $('#omnibox-input')) {
      pop.hidden = true; bar.setAttribute('aria-expanded', 'false'); if (hasLiveRemoteView()) api.dismissOverlay(); return;
    }
    bar.setAttribute('aria-expanded', 'true');
    if (hasLiveRemoteView()) {
      pop.hidden = true; const r = bar.getBoundingClientRect();
      const anchor = { x: Math.round(r.left), y: Math.round(r.bottom + 4), width: Math.round(r.width), height: 0 };
      api.showOverlay('omnibox', { items: omniItems, selectedIndex: omniSel, anchor, settings: state.settings }, anchor, { focus: false });
      return;
    }
    pop.innerHTML = '';
    omniItems.forEach((it, i) => {
      const row = Object.assign(document.createElement('div'), { className: `h-omni-row${i === omniSel ? ' is-selected' : ''}` });
      row.innerHTML = `<span class="h-omni-primary">${esc(it.title)}</span><span class="h-omni-secondary">${esc(it.sub || '')}</span>${it.tag ? `<span class="h-omni-tag">${esc(it.tag)}</span>` : ''}`;
      row.onmousedown = (e) => { e.preventDefault(); $('#omnibox-input').blur(); closePopups(); it.tabId ? api.activateTab(it.tabId) : api.navigate(it.url); };
      pop.appendChild(row);
    });
    pop.hidden = false;
  }

  const openFindBar = () => { $('#find-bar').hidden = false; $('#find-input').focus(); $('#find-input').select(); };
  const closeFindBar = () => { $('#find-bar').hidden = true; $('#find-count').textContent = '0/0'; api.stopFind('clearSelection'); };

  document.addEventListener('click', (e) => {
    const wb = e.target.closest('[data-win]');
    if (wb) return ({ minimize: api.minimize, maximize: api.maximize, close: api.closeWindow })[wb.dataset.win]?.();
    const bm = e.target.closest('.h-bm-btn'); if (bm?.dataset.url) return api.navigate(bm.dataset.url);
    if (e.target === $('#popup-layer')) closePopups();
    if (e.target === $('#modal-backdrop')) $('#modal-backdrop').hidden = true;
  });

  $('#btn-back').onclick = () => api.goBack();
  $('#btn-forward').onclick = () => api.goForward();
  $('#btn-reload').onclick = () => (getActiveTab()?.loading ? api.stop() : api.reload(false));
  $('#btn-home').onclick = () => api.navigate('helium://newtab');
  $('#btn-zoom-pill').onclick = () => api.zoom('reset');
  ['#btn-new-tab-strip', '#btn-new-tab-compact', '#btn-dynamic-new-tab', '#btn-vertical-new-tab'].forEach((s) => { $(s).onclick = () => api.createTab(''); });
  $('#btn-vertical-collapse').onclick = () => api.updateSetting('appearance', 'verticalCollapsed', !state?.settings?.appearance?.verticalCollapsed);
  $('#btn-split-close-start').onclick = $('#btn-split-close-end').onclick = () => api.closeSplitView();
  $('#btn-split-view').onclick = () => showMenu(state?.splitView?.leftTabId
    ? [{ label: 'Swap left and right panes', action: 'split-swap' }, { label: splitOrientation === 'horizontal' ? 'Top / bottom split' : 'Left / right split', action: 'split-orient' }, { type: 'separator' }, { label: 'Close Split View', action: 'split-close' }]
    : [{ label: 'Open current tab in Split View', action: 'split-enter' }], $('#btn-split-view'));
  $('#btn-tab-search').onclick = () => showBubble('tab-search', $('#btn-tab-search'), { tabs: state?.tabs, closedTabs: state?.closedTabs }, false);
  $('#btn-page-info').onclick = () => showBubble('page-info', $('#btn-page-info'), { url: getActiveTab()?.url || '' }, false);
  $('#btn-bookmark-star').onclick = async () => {
    const tab = getActiveTab();
    if (!tab?.url || isInternalUrl(tab.url)) return showToast('Internal pages cannot be bookmarked');
    let bm = (state?.bookmarks || []).find((b) => b.url === tab.url);
    if (!bm) { await api.toggleFavorite(); bm = { title: tab.title, url: tab.url, parentId: 'root-bar' }; }
    showBubble('bookmark', $('#btn-bookmark-star'), { bookmark: bm, title: tab.title, url: tab.url, folders: state?.bookmarkFolders }, true);
  };
  $('#btn-downloads').onclick = () => showBubble('downloads', $('#btn-downloads'), { downloads: state?.downloads });
  $('#btn-ublock').onclick = () => showBubble('ublock', $('#btn-ublock'), { enabled: state?.ublockEnabled, tabBlocked: getActiveTab()?.blockedCount || 0, totalBlocked: state?.ublockBlockedTotal || 0 });
  $('#btn-extensions').onclick = () => showBubble('extensions', $('#btn-extensions'), { extensions: state?.extensions });
  $('#btn-side-panel').onclick = () => api.setSidePanel(!state?.sidePanelOpen, state?.sidePanelView || 'bookmarks');
  $('#btn-side-panel-close').onclick = () => api.setSidePanel(false);
  $('#side-panel-select').onchange = (e) => api.setSidePanel(true, e.target.value);
  $('#btn-profile').onclick = () => showBubble('profile', $('#btn-profile'), { profileName: state?.settings?.people?.profileName, privateMode: state?.privateMode });
  $('#btn-app-menu').onclick = () => showMenu([
    { label: 'New tab', accel: 'Ctrl+T', action: 'new-tab' }, { label: 'New window', accel: 'Ctrl+N', action: 'new-window' }, { label: 'New Incognito window', accel: 'Ctrl+Shift+N', action: 'incognito' },
    { type: 'separator' }, { type: 'zoom', zoomPct: `${Math.round((getActiveTab()?.zoomFactor || 1) * 100)}%` }, { type: 'separator' },
    { label: 'History', accel: 'Ctrl+H', action: 'show-page', payload: { page: 'history' } }, { label: 'Downloads', accel: 'Ctrl+J', action: 'show-page', payload: { page: 'downloads' } },
    { label: 'Bookmarks', accel: 'Ctrl+Shift+O', action: 'show-page', payload: { page: 'favorites' } }, { label: 'Extensions', action: 'show-page', payload: { page: 'extensions' } },
    { type: 'separator' }, { label: 'Find in page…', accel: 'Ctrl+F', action: 'find' }, { label: 'Save page as…', accel: 'Ctrl+S', action: 'save-page' },
    { label: 'Print…', accel: 'Ctrl+P', action: 'print' }, { label: 'Developer Tools', accel: 'F12', action: 'devtools' },
    { label: 'Delete browsing data…', accel: 'Ctrl+Shift+Del', action: 'clear-data-modal' },
    { type: 'separator' }, { label: 'Settings', accel: 'Ctrl+,', action: 'show-page', payload: { page: 'settings' } }, { label: 'Exit', action: 'close-window' },
  ], $('#btn-app-menu'), { alignRight: true });

  const omni = $('#omnibox-input');
  omni.onfocus = () => { $('#location-bar').classList.add('is-focused'); omni.select(); updateOmniboxSuggestions(omni.value); };
  omni.onblur = () => { $('#location-bar').classList.remove('is-focused'); setTimeout(() => { if (document.activeElement !== omni) { $('#omnibox-popup').hidden = true; if (hasLiveRemoteView()) api.dismissOverlay(); renderToolbar(); } }, 120); };
  omni.oninput = () => { $('#location-bar').classList.toggle('has-input', Boolean(omni.value)); updateOmniboxSuggestions(omni.value); };
  omni.onkeydown = (e) => {
    if (e.key === 'ArrowDown' && omniItems.length) { e.preventDefault(); omniSel = (omniSel + 1) % omniItems.length; renderOmniboxPopup(); }
    else if (e.key === 'ArrowUp' && omniItems.length) { e.preventDefault(); omniSel = (omniSel - 1 + omniItems.length) % omniItems.length; renderOmniboxPopup(); }
    else if (e.key === 'Enter') { e.preventDefault(); const it = omniItems[omniSel]; omni.blur(); closePopups(); it?.tabId ? api.activateTab(it.tabId) : api.navigate(it?.url || omni.value); }
    else if (e.key === 'Escape') { e.preventDefault(); omni.blur(); closePopups(); }
  };

  $('#find-input').oninput = async (e) => {
    if (!e.target.value) { $('#find-count').textContent = '0/0'; return api.stopFind('clearSelection'); }
    const r = await api.findInPage(e.target.value, { forward: true, findNext: false });
    if (r) $('#find-count').textContent = `${r.activeMatchOrdinal || 0}/${r.matches || 0}`;
  };
  $('#find-input').onkeydown = async (e) => {
    if (e.key === 'Escape') closeFindBar();
    else if (e.key === 'Enter') { const r = await api.findInPage($('#find-input').value, { forward: !e.shiftKey, findNext: true }); if (r) $('#find-count').textContent = `${r.activeMatchOrdinal || 0}/${r.matches || 0}`; }
  };
  $('#btn-find-prev').onclick = () => api.findInPage($('#find-input').value, { forward: false, findNext: true });
  $('#btn-find-next').onclick = () => api.findInPage($('#find-input').value, { forward: true, findNext: true });
  $('#btn-find-close').onclick = closeFindBar;

  const wireDrag = (h, onM, onE) => h?.addEventListener('pointerdown', (e) => {
    e.preventDefault(); h.setPointerCapture(e.pointerId);
    const up = () => { h.removeEventListener('pointermove', onM); h.removeEventListener('pointerup', up); onE?.(); };
    h.addEventListener('pointermove', onM); h.addEventListener('pointerup', up);
  });
  wireDrag($('#vertical-resize'), (e) => {
    const w = Math.max(150, Math.min(360, document.documentElement.dataset.verticalSide === 'right' ? innerWidth - e.clientX : e.clientX));
    document.documentElement.style.setProperty('--h-vtab-w', `${Math.round(w)}px`); reportViewport(false);
  }, () => api.updateSetting('appearance', 'verticalWidth', parseInt(getComputedStyle(document.documentElement).getPropertyValue('--h-vtab-w'), 10) || 200));
  wireDrag($('#split-resizer'), (e) => {
    const r = $('#contents-frame').getBoundingClientRect();
    splitRatio = Math.max(0.2, Math.min(0.8, splitOrientation === 'vertical' ? (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width));
    $('#split-pane-start').style.flex = `${splitRatio} 1 0`; $('#split-pane-end').style.flex = `${1 - splitRatio} 1 0`; reportViewport(false);
  });
  wireDrag($('#side-panel-resize'), (e) => { document.documentElement.style.setProperty('--h-side-panel-w', `${Math.max(240, Math.min(480, Math.round(innerWidth - e.clientX)))}px`); reportViewport(false); });

  for (const [sel, side] of [['#split-drop-start', 'start'], ['#split-drop-end', 'end']]) {
    const z = $(sel); z.ondragover = (e) => e.preventDefault();
    z.ondrop = (e) => { e.preventDefault(); showSplitDropZones(false); const src = dragTabId || e.dataTransfer?.getData('text/plain'); const cur = getActiveTab()?.id; if (src && cur && src !== cur) api.setSplitView(side === 'start' ? src : cur, side === 'start' ? cur : src); };
  }
  $('#vtab-edge-trigger').onmouseenter = () => { document.documentElement.classList.add('is-vertical-hover-expanded'); reportViewport(false); };
  $('#vertical-sidebar').onmouseleave = () => { if (document.documentElement.classList.remove('is-vertical-hover-expanded') || true) reportViewport(false); };
  $('#zen-top-trigger').onmouseenter = () => { document.documentElement.classList.add('is-zen-top-open'); reportViewport(false); };
  $('#top-container').onmouseleave = () => { document.documentElement.classList.remove('is-zen-top-open'); reportViewport(false); };

  const runShortcut = (cmd) => ({
    'toggle-sidebar': () => api.updateSetting('appearance', 'verticalCollapsed', !state?.settings?.appearance?.verticalCollapsed),
    'toggle-zen': () => api.updateSetting('appearance', 'zen', !state?.settings?.appearance?.zen),
    'zen-pin-top': () => api.updateSetting('appearance', 'zenTopPinned', !state?.settings?.appearance?.zenTopPinned),
    'flip-sidebar': () => api.updateSetting('appearance', 'verticalSide', state?.settings?.appearance?.verticalSide === 'right' ? 'left' : 'right'),
    'tab-search': () => $('#btn-tab-search').click(),
    'copy-url': () => { const u = getActiveTab()?.url; if (u) { api.copyText(u); showToast('URL copied'); } },
  })[cmd]?.();

  window.addEventListener('keydown', (e) => {
    if (document.body.classList.contains('stealth-cover')) return;
    const mod = e.ctrlKey || e.metaKey; const k = e.key.toLowerCase();
    if (e.key === 'Escape') { closePopups(); if (!$('#find-bar').hidden) closeFindBar(); return; }
    if (e.key === 'F11') { e.preventDefault(); return api.toggleFullscreen(); }
    if (e.key === 'F12') { e.preventDefault(); return api.openDevTools(); }
    if (e.key === 'F5') { e.preventDefault(); return api.reload(mod || e.shiftKey); }
    if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); return api.goBack(); }
    if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); return api.goForward(); }
    if (e.altKey && k === 'd') { e.preventDefault(); return omni.focus(); }
    if (!mod) return;
    const map = {
      t: () => (e.shiftKey ? api.restoreRecentlyClosed() : api.createTab('')),
      w: () => { const a = getActiveTab(); if (a) api.closeTab(a.id); },
      l: () => omni.focus(), r: () => api.reload(e.shiftKey), f: openFindBar,
      d: () => $('#btn-bookmark-star').click(), h: () => api.showPage('history'), j: () => api.showPage('downloads'),
      b: () => e.shiftKey && api.updateSetting('appearance', 'bookmarksBar', !state?.settings?.appearance?.bookmarksBar),
      o: () => e.shiftKey && api.showPage('favorites'), a: () => e.shiftKey && runShortcut('tab-search'),
      c: () => e.shiftKey && runShortcut('copy-url'),
      s: () => (!e.shiftKey && state?.settings?.appearance?.layout === 'vertical') ? runShortcut('toggle-sidebar') : false,
      ',': () => api.showPage('settings'), '=': () => api.zoom('in'), '+': () => api.zoom('in'), '-': () => api.zoom('out'), '0': () => api.zoom('reset'),
      n: () => (e.shiftKey ? api.createPrivateWindow() : api.createWindow()), p: () => api.print(),
    };
    if (map[k]) { if (map[k]() !== false) e.preventDefault(); return; }
    if (k >= '1' && k <= '9' && state?.tabs?.length) {
      e.preventDefault();
      api.activateTab(state.tabs[k === '9' ? state.tabs.length - 1 : Math.min(Number(k) - 1, state.tabs.length - 1)].id);
    }
  });

  api.onState(applyState);
  api.onFocusAddress(() => { omni.focus(); omni.select(); });
  api.onFindShortcut(openFindBar);
  api.onBookmarkShortcut(() => $('#btn-bookmark-star').click());
  api.onBookmarkBarShortcut(() => api.updateSetting('appearance', 'bookmarksBar', !state?.settings?.appearance?.bookmarksBar));
  api.onFileShortcut((op) => { if (op === 'save-page') api.savePage(); });
  api.onShortcut(runShortcut);

  const ro = new ResizeObserver(() => reportViewport(false));
  ['#contents-frame', '#top-container', '#vertical-sidebar', '#side-panel'].forEach((s) => { const n = $(s); if (n) ro.observe(n); });
  window.addEventListener('resize', () => reportViewport(false));
  api.getState().then(applyState).catch(() => {});
})();
