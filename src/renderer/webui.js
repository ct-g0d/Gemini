'use strict';

(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let settingsSection = 'appearance';
  let settingsQuery = '';
  let bookmarksFolder = 'all';
  let bookmarksQuery = '';
  let historyQuery = '';
  let historyCache = null;

  const toggleHtml = (checked, key) => `<button type="button" class="h-toggle" role="switch" aria-checked="${Boolean(checked)}" data-bind="${esc(key)}"></button>`;
  const rowHtml = (label, desc, ctrl) => `<div class="h-setting-row"><div><div class="h-setting-label">${esc(label)}</div>${desc ? `<div class="h-setting-desc">${esc(desc)}</div>` : ''}</div><div>${ctrl}</div></div>`;
  const selectHtml = (val, opts, key) => `<select class="h-select" data-bind="${esc(key)}">${opts.map(([v, l]) => `<option value="${esc(v)}"${String(val) === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;

  function wireBindings(root, api, state, rerender) {
    root.querySelectorAll('[data-bind]').forEach((el) => {
      const [sec, key] = el.dataset.bind.split('.');
      if (el.getAttribute('role') === 'switch') {
        el.onclick = async () => {
          const next = el.getAttribute('aria-checked') !== 'true';
          el.setAttribute('aria-checked', String(next));
          await api.updateSetting(sec, key, next);
        };
      } else if (el.tagName === 'SELECT') {
        el.onchange = async () => {
          let v = el.value;
          if (v === 'true') v = true; else if (v === 'false') v = false;
          else if (/^\d+(\.\d+)?$/.test(v) && ['pageZoom', 'customHue'].includes(key)) v = Number(v);
          await api.updateSetting(sec, key, v);
        };
      } else if (el.tagName === 'INPUT') {
        el.onchange = async () => {
          const v = el.type === 'range' || el.type === 'number' ? Number(el.value) : el.value;
          await api.updateSetting(sec, key, v);
        };
      }
    });
    root.querySelectorAll('[data-layout-pick]').forEach((b) => {
      b.onclick = () => api.updateSetting('appearance', 'layout', b.dataset.layoutPick);
    });
    root.querySelectorAll('[data-accent-pick]').forEach((b) => {
      b.onclick = () => api.updateSetting('appearance', 'accent', b.dataset.accentPick);
    });
    root.querySelectorAll('[data-route-pick]').forEach((b) => {
      b.onchange = () => api.setRoute(b.value);
    });
    root.querySelectorAll('[data-perm-def]').forEach((s) => {
      s.onchange = () => api.setPermissionDefault(s.dataset.permDef, s.value);
    });
    root.querySelector('[data-act="reset-toolbar"]')?.addEventListener('click', () => api.resetToolbarDefaults());
    root.querySelector('[data-act="reset-theme"]')?.addEventListener('click', () => api.resetThemeDefaults());
    root.querySelector('[data-act="reset-all"]')?.addEventListener('click', () => api.resetAllSettings());
    root.querySelector('[data-act="choose-dl"]')?.addEventListener('click', () => api.chooseDownloadFolder());
    root.querySelector('[data-act="default-browser"]')?.addEventListener('click', () => api.defaultBrowser('set'));
    root.querySelector('[data-act="clear-data"]')?.addEventListener('click', () => api.clearBrowsingData({ history: true, cookies: true, cache: true }));
    root.querySelector('[data-act="ublock-toggle"]')?.addEventListener('click', () => api.toggleUblock());
    root.querySelector('[data-act="startup-cur"]')?.addEventListener('click', () => api.useCurrentStartupPages());
    root.querySelector('[data-act="startup-add"]')?.addEventListener('click', () => {
      const inp = root.querySelector('#startup-url-in');
      if (inp?.value.trim()) { api.addStartupPage(inp.value.trim()); inp.value = ''; }
    });
    root.querySelectorAll('[data-startup-del]').forEach((b) => {
      b.onclick = () => api.removeStartupPage(Number(b.dataset.startupDel));
    });
    root.querySelector('[data-act="profile-save"]')?.addEventListener('click', () => {
      const name = root.querySelector('#prof-name-in')?.value;
      const color = root.querySelector('#prof-color-in')?.value;
      api.updateProfile(state.settings?.people?.activeProfileId || 'prof-1', { name, color });
    });
    root.querySelector('[data-act="shortcuts-reset"]')?.addEventListener('click', () => api.resetShortcuts());
    root.querySelectorAll('[data-shortcut-reset]').forEach((b) => {
      b.onclick = () => api.resetShortcut(b.dataset.shortcutReset);
    });
    if (rerender) {
      root.querySelectorAll('[data-sec]').forEach((b) => {
        b.onclick = () => { settingsSection = b.dataset.sec; rerender(); };
      });
    }
  }

  /* 1. NEW TAB PAGE */
  function renderNtp(el, state, api) {
    const key = `ntp|${state.privateMode}|${state.settings?.appearance?.showShortcuts}|${JSON.stringify(state.ntpTiles || [])}`;
    if (el.dataset.renderKey === key) return;
    el.dataset.renderKey = key;

    if (state.privateMode) {
      el.innerHTML = `<div class="h-ntp"><h1 style="font-size:20px;margin:0 0 8px">Incognito</h1><p class="h-bubble-sub" style="max-width:440px;text-align:center">Pages you view in this window will not appear in your browsing history, cookie store, or search history once all Incognito windows are closed.</p></div>`;
      return;
    }
    const showTiles = state.settings?.appearance?.showShortcuts !== false;
    const tiles = state.ntpTiles || [];
    el.innerHTML = `<div class="h-ntp">
      ${showTiles ? `<div class="h-ntp-grid">
        ${tiles.map((t) => `<button type="button" class="h-ntp-tile" data-url="${esc(t.url)}" title="${esc(t.title || t.url)}">
          <div class="h-ntp-tile-icon">${t.favicon ? `<img src="${esc(t.favicon)}" alt="">` : esc((t.title || t.url || '?').charAt(0).toUpperCase())}</div>
          <span class="h-ntp-tile-label">${esc(t.title || t.url)}</span>
        </button>`).join('')}
        <button type="button" class="h-ntp-tile" data-add-tile="1"><div class="h-ntp-tile-icon">+</div><span class="h-ntp-tile-label">Add shortcut</span></button>
      </div>` : ''}
      <button type="button" class="h-ntp-customize" data-customize="1">Customize</button>
    </div>`;

    el.querySelectorAll('[data-url]').forEach((b) => {
      b.onclick = () => api.navigate(b.dataset.url);
      b.oncontextmenu = (e) => { e.preventDefault(); api.removeNtpTile(b.dataset.url); };
    });
    el.querySelector('[data-add-tile]')?.addEventListener('click', () => openTileModal(api));
    el.querySelector('[data-customize]')?.addEventListener('click', () => api.showPage('settings'));
  }

  function openTileModal(api) {
    const bg = document.querySelector('#modal-backdrop');
    const dlg = document.querySelector('#modal-dialog');
    if (!bg || !dlg) return;
    dlg.innerHTML = `<h2>Add shortcut</h2>
      <div style="display:flex;flex-direction:column;gap:8px">
        <input class="h-input" id="nt-title" placeholder="Name (e.g. GitHub)">
        <input class="h-input" id="nt-url" placeholder="URL (e.g. https://github.com)">
      </div>
      <div class="h-modal-actions"><button class="h-btn" id="nt-cancel">Cancel</button><button class="h-btn h-btn--primary" id="nt-save">Add</button></div>`;
    bg.hidden = false;
    dlg.querySelector('#nt-cancel').onclick = () => { bg.hidden = true; };
    dlg.querySelector('#nt-save').onclick = async () => {
      const title = dlg.querySelector('#nt-title').value.trim();
      let url = dlg.querySelector('#nt-url').value.trim();
      if (!url) return;
      if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
      await api.addNtpTile({ title: title || url, url });
      bg.hidden = true;
    };
  }

  /* 2. SPLIT VIEW PICKER */
  function renderSplitPicker(el, state, api) {
    const key = `split-pick|${(state.tabs || []).map((t) => t.id).join(',')}`;
    if (el.dataset.renderKey === key) return;
    el.dataset.renderKey = key;
    const others = (state.tabs || []).filter((t) => t.url !== 'helium://split-view-new-tab');
    el.innerHTML = `<div class="h-ntp" style="gap:16px">
      <h2 style="margin:0;font-size:16px">Choose a tab or URL for Split View</h2>
      <div style="display:flex;gap:8px;width:min(420px,90%)"><input class="h-input" id="sp-url" placeholder="Enter address or search…"><button class="h-btn h-btn--primary" id="sp-go">Open</button></div>
      <div style="width:min(420px,90%)">${others.map((t) => `<div class="h-list-row" data-pick="${esc(t.id)}" style="cursor:pointer"><span class="h-list-title">${esc(t.title || t.url || 'New Tab')}</span><span class="h-list-sub">${esc(t.url || '')}</span></div>`).join('')}</div>
    </div>`;
    const go = () => { const v = el.querySelector('#sp-url').value.trim(); if (v) api.navigate(v); };
    el.querySelector('#sp-go').onclick = go;
    el.querySelector('#sp-url').onkeydown = (e) => { if (e.key === 'Enter') go(); };
    el.querySelectorAll('[data-pick]').forEach((r) => {
      r.onclick = () => {
        const left = state.splitView?.leftTabId || state.activeTabId;
        if (left && r.dataset.pick !== left) api.setSplitView(left, r.dataset.pick);
      };
    });
  }

  /* 3. SETTINGS PAGE */
  const SETTINGS_SECTIONS = [
    ['appearance', 'Appearance'], ['toolbar', 'Toolbar'], ['behavior', 'Behavior & Tabs'], ['people', 'Profile'],
    ['privacy', 'Privacy & Security'], ['performance', 'Performance'], ['search', 'Search Engine'],
    ['startup', 'On Startup'], ['languages', 'Languages'], ['downloads', 'Downloads'],
    ['accessibility', 'Accessibility'], ['system', 'System & Proxy'], ['shortcuts', 'Shortcuts'], ['about', 'About'],
  ];

  function renderSettingsBody(sec, state) {
    const s = state.settings || {};
    const ap = s.appearance || {};
    const tb = s.toolbar || {};
    const bh = s.behavior || {};
    const pv = s.privacy || {};
    const pf = s.performance || {};
    const se = s.search || {};
    const st = s.startup || {};
    const dl = s.downloads || {};
    const ac = s.accessibility || {};
    const sy = s.system || {};
    const pe = s.people || {};
    const rt = state.runtime || {};

    const blocks = {
      appearance: `<h2>Appearance</h2>
        <div class="h-layout-cards">${[['vertical', 'Vertical'], ['classic', 'Classic'], ['dynamic', 'Dynamic'], ['compact', 'Compact']].map(([id, l]) => `<button type="button" class="h-layout-card${(ap.layout || 'vertical') === id ? ' is-active' : ''}" data-layout-pick="${id}">${l}</button>`).join('')}</div>
        <div class="h-setting-group">
          ${rowHtml('Theme', '', selectHtml(ap.theme || 'system', [['light', 'Light'], ['dark', 'Dark'], ['system', 'System']], 'appearance.theme'))}
          ${rowHtml('Accent color', '', `<div class="h-swatch-row">${[['grayscale', '#5E6470'], ['indigo', '#3551D2'], ['custom', 'conic-gradient(red,yellow,lime,cyan,blue,magenta,red)']].map(([id, bg]) => `<button type="button" class="h-swatch${(ap.accent || 'grayscale') === id ? ' is-active' : ''}" data-accent-pick="${id}" title="${id}" style="background:${bg}"></button>`).join('')}</div>`)}
          ${ap.accent === 'custom' ? rowHtml('Custom hue', '', `<input type="range" min="0" max="360" value="${ap.customHue ?? 220}" data-bind="appearance.customHue">`) : ''}
          ${rowHtml('Atmosphere', 'Subtle frame palette tint', selectHtml(ap.atmosphereTheme || 'off', [['off', 'Off'], ['desk', 'Warm Desk'], ['terminal', 'Terminal'], ['new-year', 'New Year'], ['lunar-new-year', 'Lunar New Year'], ['easter', 'Easter'], ['mid-autumn', 'Mid-Autumn'], ['halloween', 'Halloween'], ['thanksgiving', 'Thanksgiving'], ['christmas', 'Christmas']], 'appearance.atmosphereTheme'))}
          ${rowHtml('Density', '', selectHtml(ap.density || 'default', [['default', 'Default'], ['spacious', 'Spacious']], 'appearance.density'))}
          ${rowHtml('Vertical sidebar side', '', selectHtml(ap.verticalSide || 'left', [['left', 'Left'], ['right', 'Right']], 'appearance.verticalSide'))}
          ${rowHtml('Auto-hide vertical sidebar', 'Hover screen edge to reveal', toggleHtml(ap.verticalCollapsed, 'appearance.verticalCollapsed'))}
          ${rowHtml('Zen / Frameless mode', 'Hide chrome until edge hover', toggleHtml(ap.zen, 'appearance.zen'))}
          ${rowHtml('Rounded webpage frame', '', toggleHtml(ap.roundedFrame !== false, 'appearance.roundedFrame'))}
          ${rowHtml('Centered address bar', '', toggleHtml(ap.centeredBar !== false, 'appearance.centeredBar'))}
          ${rowHtml('Minimal URL display', 'Show domain only when not focused', toggleHtml(ap.minimalUrl !== false, 'appearance.minimalUrl'))}
          ${rowHtml('Loading progress bar', '', toggleHtml(ap.showProgressBar !== false, 'appearance.showProgressBar'))}
          ${rowHtml('Show bookmarks bar', '', toggleHtml(ap.bookmarksBar, 'appearance.bookmarksBar'))}
          ${rowHtml('Show shortcuts on New Tab', '', toggleHtml(ap.showShortcuts !== false, 'appearance.showShortcuts'))}
          ${rowHtml('Default page zoom', '', selectHtml(ap.pageZoom || 100, [[75, '75%'], [90, '90%'], [100, '100%'], [110, '110%'], [125, '125%'], [150, '150%']], 'appearance.pageZoom'))}
          ${rowHtml('Reset appearance', '', '<button type="button" class="h-btn" data-act="reset-theme">Reset to defaults</button>')}
        </div>`,
      toolbar: `<h2>Toolbar</h2><div class="h-setting-group">
        ${rowHtml('Home button', '', toggleHtml(tb.showHome !== false, 'toolbar.showHome'))}
        ${rowHtml('Split View button', '', toggleHtml(tb.showSplitView !== false, 'toolbar.showSplitView'))}
        ${rowHtml('Tab Search button', '', toggleHtml(tb.showTabSearch !== false, 'toolbar.showTabSearch'))}
        ${rowHtml('Zoom pill', '', toggleHtml(tb.showZoom !== false, 'toolbar.showZoom'))}
        ${rowHtml('Downloads button', '', toggleHtml(tb.showDownloads !== false, 'toolbar.showDownloads'))}
        ${rowHtml('uBlock Shield button', '', toggleHtml(tb.showUblock !== false, 'toolbar.showUblock'))}
        ${rowHtml('Extensions button', '', toggleHtml(tb.showExtensions !== false, 'toolbar.showExtensions'))}
        ${rowHtml('Side Panel button', '', toggleHtml(tb.showSidePanel !== false, 'toolbar.showSidePanel'))}
        ${rowHtml('Profile button', '', toggleHtml(tb.showProfile !== false, 'toolbar.showProfile'))}
        ${rowHtml('Reset toolbar', '', '<button type="button" class="h-btn" data-act="reset-toolbar">Reset defaults</button>')}
      </div>`,
      behavior: `<h2>Behavior & Tabs</h2><div class="h-setting-group">
        ${rowHtml('Open new tabs next to active tab', '', toggleHtml(bh.newTabNextToActive, 'behavior.newTabNextToActive'))}
        ${rowHtml('Dim hibernated tabs', '', toggleHtml(bh.dimHibernated !== false, 'behavior.dimHibernated'))}
        ${rowHtml('Middle-click closes tabs', '', toggleHtml(bh.middleClickClose !== false, 'behavior.middleClickClose'))}
        ${rowHtml('Confirm before closing multiple tabs', '', toggleHtml(bh.confirmCloseMultiple, 'behavior.confirmCloseMultiple'))}
        ${rowHtml('Smooth scrolling', '', toggleHtml(bh.smoothScroll !== false, 'behavior.smoothScroll'))}
      </div>`,
      people: `<h2>Profile</h2><div class="h-setting-group">
        ${rowHtml('Profile name', '', `<input class="h-input" id="prof-name-in" value="${esc(pe.profileName || 'Default')}" style="width:200px">`)}
        ${rowHtml('Profile badge color', '', `<input type="color" id="prof-color-in" value="${esc(pe.profiles?.[0]?.color || '#3551d2')}">`)}
        ${rowHtml('Save profile changes', '', '<button type="button" class="h-btn h-btn--primary" data-act="profile-save">Save</button>')}
      </div>`,
      privacy: `<h2>Privacy & Security</h2><div class="h-setting-group">
        ${rowHtml('Built-in Ad & Tracker Shield', `${state.ublockBlockedTotal || 0} requests blocked`, `<button type="button" class="h-btn${state.ublockEnabled !== false ? ' h-btn--primary' : ''}" data-act="ublock-toggle">${state.ublockEnabled !== false ? 'Enabled' : 'Paused'}</button>`)}
        ${rowHtml('Send Global Privacy Control (Sec-GPC)', '', toggleHtml(pv.gpc !== false, 'privacy.gpc'))}
        ${rowHtml('Send Do Not Track (DNT)', '', toggleHtml(pv.doNotTrack, 'privacy.doNotTrack'))}
        ${rowHtml('Block third-party cookies', '', toggleHtml(pv.blockThirdPartyCookies, 'privacy.blockThirdPartyCookies'))}
        ${rowHtml('Clear browsing data', 'History, cookies, and cache', '<button type="button" class="h-btn h-btn--danger" data-act="clear-data">Clear now</button>')}
        ${rowHtml('Default: Notifications', '', `<select class="h-select" data-perm-def="notifications"><option value="ask">Ask</option><option value="allow">Allow</option><option value="block">Block</option></select>`)}
        ${rowHtml('Default: Camera & Microphone', '', `<select class="h-select" data-perm-def="media"><option value="ask">Ask</option><option value="allow">Allow</option><option value="block">Block</option></select>`)}
      </div>`,
      performance: `<h2>Performance</h2><div class="h-setting-group">
        ${rowHtml('Memory Saver', 'Automatically hibernate idle background tabs', toggleHtml(pf.memorySaver !== false, 'performance.memorySaver'))}
        ${rowHtml('Memory Saver aggressiveness', '', selectHtml(pf.memorySaverMode || 'balanced', [['moderate', 'Moderate (30 min)'], ['balanced', 'Balanced (10 min)'], ['maximum', 'Maximum (5 min)']], 'performance.memorySaverMode'))}
      </div>`,
      search: `<h2>Search Engine</h2><div class="h-setting-group">
        ${rowHtml('Address bar search engine', '', selectHtml(se.engine || se.defaultEngine || 'Google', [['Google', 'Google'], ['Bing', 'Bing'], ['Baidu', 'Baidu'], ['DuckDuckGo', 'DuckDuckGo'], ['Ecosia', 'Ecosia']], 'search.engine'))}
      </div>`,
      startup: `<h2>On Startup</h2><div class="h-setting-group">
        ${rowHtml('Startup behavior', '', selectHtml(st.mode || 'continue', [['newtab', 'Open the New Tab page'], ['continue', 'Continue where you left off'], ['specific', 'Open specific pages']], 'startup.mode'))}
        ${rowHtml('Add startup page', '', '<div style="display:flex;gap:6px"><input class="h-input" id="startup-url-in" placeholder="https://…" style="width:200px"><button class="h-btn" data-act="startup-add">Add</button><button class="h-btn" data-act="startup-cur">Use current</button></div>')}
        ${(st.pages || []).map((u, i) => `<div class="h-list-row"><span class="h-list-title">${esc(u)}</span><button class="h-btn" data-startup-del="${i}">Remove</button></div>`).join('')}
      </div>`,
      languages: `<h2>Languages</h2><div class="h-setting-group">
        ${rowHtml('Interface language', '', selectHtml(s.languages?.preferred || s.general?.language || 'en-US', [['en-US', 'English (United States)'], ['zh-CN', '简体中文'], ['ru', 'Русский'], ['system', 'System default']], 'languages.preferred'))}
      </div>`,
      downloads: `<h2>Downloads</h2><div class="h-setting-group">
        ${rowHtml('Download location', dl.folder || 'System Downloads folder', '<button type="button" class="h-btn" data-act="choose-dl">Change…</button>')}
        ${rowHtml('Ask where to save each file', '', toggleHtml(dl.askEveryTime, 'downloads.askEveryTime'))}
      </div>`,
      accessibility: `<h2>Accessibility</h2><div class="h-setting-group">
        ${rowHtml('Reduce motion', 'Disable UI animations and transitions', toggleHtml(ac.reducedMotion, 'accessibility.reducedMotion'))}
        ${rowHtml('High contrast outlines', '', toggleHtml(ac.highContrast, 'accessibility.highContrast'))}
      </div>`,
      system: `<h2>System & Proxy</h2><div class="h-setting-group">
        ${rowHtml('Network Proxy Route', 'Applied live to browser traffic', `<select class="h-select" data-route-pick="1">${[['system', 'System Proxy'], ['direct', 'Direct (No Proxy)'], ['dove', 'Dove VPN (127.0.0.1:17897)'], ['lisahost', 'Lisahost (127.0.0.1:28443)'], ['custom', 'Custom Rules']].map(([v, l]) => `<option value="${v}"${(pv.proxyMode || 'system') === v ? ' selected' : ''}>${l}</option>`).join('')}</select>`)}
        ${rowHtml('Custom proxy rules', 'e.g. socks5=127.0.0.1:1080', `<input class="h-input" style="width:240px" value="${esc(pv.proxyRules || '')}" data-bind="privacy.proxyRules">`)}
        ${rowHtml('Proxy bypass list', 'e.g. localhost;127.0.0.1', `<input class="h-input" style="width:240px" value="${esc(pv.proxyBypass || '')}" data-bind="privacy.proxyBypass">`)}
        ${rowHtml('Hardware acceleration', 'Requires restart', toggleHtml(sy.hardwareAcceleration !== false, 'system.hardwareAcceleration'))}
        ${rowHtml('Default browser', '', '<button type="button" class="h-btn" data-act="default-browser">Open OS defaults</button>')}
        ${rowHtml('Reset all settings', 'Restore every preference to defaults', '<button type="button" class="h-btn h-btn--danger" data-act="reset-all">Reset all</button>')}
      </div>`,
      shortcuts: `<h2>Keyboard Shortcuts</h2><div class="h-setting-group">
        ${rowHtml('Reset all shortcuts', '', '<button type="button" class="h-btn" data-act="shortcuts-reset">Reset all</button>')}
        ${(sy.shortcuts || []).map((k) => `<div class="h-list-row"><span class="h-list-title">${esc(k.label || k.id)}</span><span class="h-menu-accel">${esc((k.bindings || [k.keys]).filter(Boolean).join(', '))}</span><button class="h-btn" data-shortcut-reset="${esc(k.id)}">Reset</button></div>`).join('')}
      </div>`,
      about: `<h2>About</h2><div class="h-setting-group">
        ${rowHtml('Application', '', `<strong>${esc(rt.appName || 'ChatGPT')} ${esc(rt.version || '2.1.7')}</strong>`)}
        ${rowHtml('Chromium engine', '', `<code>${esc(rt.chromium || '')}</code>`)}
        ${rowHtml('Electron runtime', '', `<code>${esc(rt.electron || '')}</code>`)}
        ${rowHtml('Node.js runtime', '', `<code>${esc(rt.node || '')}</code>`)}
      </div>`,
    };
    if (settingsQuery.trim()) {
      const q = settingsQuery.trim().toLowerCase();
      return Object.values(blocks).filter((h) => h.toLowerCase().includes(q)).join('') || '<p class="h-bubble-sub">No matching settings.</p>';
    }
    return blocks[sec] || blocks.appearance;
  }

  function renderSettings(el, state, api) {
    const rerender = () => { el.dataset.renderKey = ''; renderSettings(el, state, api); };
    el.dataset.renderKey = `settings|${settingsSection}|${settingsQuery}|${JSON.stringify(state.settings)}`;
    el.innerHTML = `<div class="h-webui">
      <div class="h-webui-header"><h1>Settings</h1><input class="h-webui-search" id="set-search" placeholder="Search settings…" value="${esc(settingsQuery)}"></div>
      <div class="h-webui-body">
        <nav class="h-webui-nav">${SETTINGS_SECTIONS.map(([id, l]) => `<button type="button" class="h-webui-nav-item${settingsSection === id ? ' is-active' : ''}" data-sec="${id}">${l}</button>`).join('')}</nav>
        <div class="h-webui-main">${renderSettingsBody(settingsSection, state)}</div>
      </div>
    </div>`;
    const search = el.querySelector('#set-search');
    search.oninput = () => { settingsQuery = search.value; el.querySelector('.h-webui-main').innerHTML = renderSettingsBody(settingsSection, state); wireBindings(el, api, state, rerender); };
    wireBindings(el, api, state, rerender);
  }

  /* 4. HISTORY PAGE */
  async function renderHistory(el, state, api) {
    const items = historyQuery ? await api.queryHistory(historyQuery, { limit: 200 }) : (historyCache || state.history || []);
    el.dataset.renderKey = `history|${historyQuery}|${items.length}`;
    el.innerHTML = `<div class="h-webui">
      <div class="h-webui-header"><h1>History</h1><input class="h-webui-search" id="hist-search" placeholder="Search history…" value="${esc(historyQuery)}"><button class="h-btn h-btn--danger" id="hist-clear">Clear history</button></div>
      <div class="h-webui-body"><div class="h-webui-main" style="max-width:960px">
        ${items.length ? items.map((h) => `<div class="h-list-row"><button class="h-list-title" style="text-align:left" data-open="${esc(h.url)}">${esc(h.title || h.url)}</button><span class="h-list-sub">${esc(h.url)}</span><button class="h-btn" data-del="${esc(h.id || h.url)}">×</button></div>`).join('') : '<p class="h-bubble-sub">No browsing history.</p>'}
      </div></div>
    </div>`;
    el.querySelector('#hist-search').oninput = async (e) => { historyQuery = e.target.value; historyCache = await api.queryHistory(historyQuery, { limit: 200 }); renderHistory(el, state, api); };
    el.querySelector('#hist-clear').onclick = async () => { await api.clearHistory('all-time'); historyCache = []; renderHistory(el, state, api); };
    el.querySelectorAll('[data-open]').forEach((b) => { b.onclick = () => api.navigate(b.dataset.open); });
    el.querySelectorAll('[data-del]').forEach((b) => { b.onclick = async () => { await api.removeHistoryItem(b.dataset.del); historyCache = await api.queryHistory(historyQuery, { limit: 200 }); renderHistory(el, state, api); }; });
  }

  /* 5. BOOKMARKS PAGE */
  function renderBookmarks(el, state, api) {
    const folders = state.bookmarkFolders || [{ id: 'bar', rawId: 'root-bar', title: 'Bookmarks Bar' }, { id: 'other', rawId: 'root-other', title: 'Other Bookmarks' }];
    const all = state.bookmarks || [];
    const q = bookmarksQuery.trim().toLowerCase();
    const list = all.filter((b) => {
      if (bookmarksFolder !== 'all' && b.parentId !== bookmarksFolder) return false;
      return !q || `${b.title} ${b.url}`.toLowerCase().includes(q);
    });
    el.dataset.renderKey = `bm|${state.bookmarkRevision}|${bookmarksFolder}|${bookmarksQuery}`;
    el.innerHTML = `<div class="h-webui">
      <div class="h-webui-header"><h1>Bookmarks</h1>
        <input class="h-webui-search" id="bm-search" placeholder="Search bookmarks…" value="${esc(bookmarksQuery)}">
        <button class="h-btn" id="bm-imp-html">Import HTML</button>
        <button class="h-btn" id="bm-imp-chrome">Import Chrome</button>
        <button class="h-btn" id="bm-exp">Export</button>
      </div>
      <div class="h-webui-body">
        <nav class="h-webui-nav">
          <button type="button" class="h-webui-nav-item${bookmarksFolder === 'all' ? ' is-active' : ''}" data-bf="all">All Bookmarks</button>
          ${folders.map((f) => `<button type="button" class="h-webui-nav-item${bookmarksFolder === (f.rawId || f.id) ? ' is-active' : ''}" data-bf="${esc(f.rawId || f.id)}">${esc(f.title)}</button>`).join('')}
        </nav>
        <div class="h-webui-main" style="max-width:920px">
          ${list.length ? list.map((b) => `<div class="h-list-row"><button class="h-list-title" style="text-align:left" data-open="${esc(b.url)}">${esc(b.title || b.url)}</button><span class="h-list-sub">${esc(b.url)}</span><button class="h-btn" data-del="${esc(b.id)}">Remove</button></div>`).join('') : '<p class="h-bubble-sub">No bookmarks in this folder.</p>'}
        </div>
      </div>
    </div>`;
    el.querySelector('#bm-search').oninput = (e) => { bookmarksQuery = e.target.value; renderBookmarks(el, state, api); };
    el.querySelector('#bm-imp-html').onclick = () => api.importBookmarks();
    el.querySelector('#bm-imp-chrome').onclick = () => api.importBrowserBookmarks('chrome');
    el.querySelector('#bm-exp').onclick = () => api.exportBookmarks();
    el.querySelectorAll('[data-bf]').forEach((b) => { b.onclick = () => { bookmarksFolder = b.dataset.bf; renderBookmarks(el, state, api); }; });
    el.querySelectorAll('[data-open]').forEach((b) => { b.onclick = () => api.navigate(b.dataset.open); });
    el.querySelectorAll('[data-del]').forEach((b) => { b.onclick = () => api.removeBookmark(b.dataset.del, true); });
  }

  /* 6. DOWNLOADS PAGE */
  function renderDownloads(el, state, api) {
    const items = state.downloads || [];
    el.dataset.renderKey = `dl|${JSON.stringify(items.map((d) => [d.id, d.state, d.receivedBytes]))}`;
    el.innerHTML = `<div class="h-webui">
      <div class="h-webui-header"><h1>Downloads</h1><div style="flex:1"></div><button class="h-btn" id="dl-clear">Clear completed</button></div>
      <div class="h-webui-body"><div class="h-webui-main" style="max-width:920px">
        ${items.length ? items.map((d) => {
          const pct = d.totalBytes > 0 ? Math.min(100, Math.round((d.receivedBytes / d.totalBytes) * 100)) : 0;
          return `<div class="h-list-row">
            <span class="h-list-title">${esc(d.filename || 'Download')}</span>
            ${d.state === 'progressing' ? `<div class="h-dl-bar"><div class="h-dl-bar-fill" style="width:${pct}%"></div></div><button class="h-btn" data-act="pause" data-id="${esc(d.id)}">Pause</button><button class="h-btn" data-act="cancel" data-id="${esc(d.id)}">Cancel</button>` : ''}
            ${d.state === 'paused' ? `<button class="h-btn" data-act="resume" data-id="${esc(d.id)}">Resume</button><button class="h-btn" data-act="cancel" data-id="${esc(d.id)}">Cancel</button>` : ''}
            ${d.state === 'completed' ? `<button class="h-btn" data-open="${esc(d.id)}">Open</button><button class="h-btn" data-show="${esc(d.id)}">Folder</button>` : ''}
            ${['interrupted', 'cancelled'].includes(d.state) ? `<button class="h-btn" data-retry="${esc(d.id)}">Retry</button>` : ''}
            <button class="h-btn" data-rem="${esc(d.id)}">×</button>
          </div>`;
        }).join('') : '<p class="h-bubble-sub">No downloads yet.</p>'}
      </div></div>
    </div>`;
    el.querySelector('#dl-clear').onclick = () => api.clearCompletedDownloads();
    el.querySelectorAll('[data-open]').forEach((b) => { b.onclick = () => api.openDownload(b.dataset.open); });
    el.querySelectorAll('[data-show]').forEach((b) => { b.onclick = () => api.showDownload(b.dataset.show); });
    el.querySelectorAll('[data-retry]').forEach((b) => { b.onclick = () => api.retryDownload(b.dataset.retry); });
    el.querySelectorAll('[data-rem]').forEach((b) => { b.onclick = () => api.removeDownloadRecord(b.dataset.rem); });
    el.querySelectorAll('[data-act]').forEach((b) => { b.onclick = () => api.downloadAction(b.dataset.id, b.dataset.act); });
  }

  /* 7. EXTENSIONS PAGE */
  function renderExtensions(el, state, api) {
    const exts = state.extensions || [];
    el.dataset.renderKey = `ext|${state.developerMode}|${JSON.stringify(exts.map((x) => [x.id, x.enabled]))}`;
    el.innerHTML = `<div class="h-webui">
      <div class="h-webui-header"><h1>Extensions</h1>
        <button class="h-btn" id="ext-dir">Load unpacked</button>
        <button class="h-btn" id="ext-zip">Import ZIP</button>
        <div style="flex:1"></div>
        <label style="display:flex;align-items:center;gap:8px;font-size:12.5px">Developer mode <button type="button" class="h-toggle" id="ext-dev" role="switch" aria-checked="${Boolean(state.developerMode)}"></button></label>
      </div>
      <div class="h-webui-body"><div class="h-webui-main" style="max-width:920px">
        ${exts.length ? exts.map((x) => `<div class="h-list-row">
          <div style="flex:1;min-width:0"><div class="h-setting-label">${esc(x.name || x.id)} <span class="h-menu-accel">${esc(x.version || '')}</span></div><div class="h-setting-desc">${esc(x.description || '')}</div></div>
          ${x.hasPopup ? `<button class="h-btn" data-pop="${esc(x.key || x.id)}">Popup</button>` : ''}
          <button type="button" class="h-toggle" role="switch" aria-checked="${x.enabled !== false}" data-tog="${esc(x.key || x.id)}"></button>
          <button class="h-btn h-btn--danger" data-rem="${esc(x.key || x.id)}">Remove</button>
        </div>`).join('') : '<p class="h-bubble-sub">No extensions installed. Load an unpacked Chromium extension folder or ZIP.</p>'}
      </div></div>
    </div>`;
    el.querySelector('#ext-dir').onclick = () => api.manageExtension('import-directory');
    el.querySelector('#ext-zip').onclick = () => api.manageExtension('import-zip');
    el.querySelector('#ext-dev').onclick = () => api.setDeveloperMode(!state.developerMode);
    el.querySelectorAll('[data-tog]').forEach((b) => { b.onclick = () => api.toggleExtension(b.dataset.tog); });
    el.querySelectorAll('[data-pop]').forEach((b) => { b.onclick = () => api.manageExtension('popup', b.dataset.pop); });
    el.querySelectorAll('[data-rem]').forEach((b) => { b.onclick = () => api.removeExtension(b.dataset.rem); });
  }

  /* 8. SIDE PANEL */
  function renderSidePanel(el, view, state, api) {
    const items = view === 'history' ? (state.history || []) : (state.bookmarks || []);
    el.innerHTML = items.length
      ? items.slice(0, 80).map((it) => `<button type="button" class="h-menu-item" data-sp-url="${esc(it.url)}" title="${esc(it.url)}"><span class="h-menu-item-label">${esc(it.title || it.url)}</span></button>`).join('')
      : `<p class="h-bubble-sub">No ${esc(view)} items.</p>`;
    el.querySelectorAll('[data-sp-url]').forEach((b) => { b.onclick = () => api.navigate(b.dataset.spUrl); });
  }

  window.HeliumWebUI = {
    renderPage(el, kind, _url, state, api) {
      if (kind === 'newtab') return renderNtp(el, state, api);
      if (kind === 'split-view-new-tab') return renderSplitPicker(el, state, api);
      if (kind === 'settings') return renderSettings(el, state, api);
      if (kind === 'history') return renderHistory(el, state, api);
      if (kind === 'bookmarks') return renderBookmarks(el, state, api);
      if (kind === 'downloads') return renderDownloads(el, state, api);
      if (kind === 'extensions') return renderExtensions(el, state, api);
      return renderNtp(el, state, api);
    },
    renderSidePanel,
  };
})();
