(() => {
  'use strict';
  const api = window.gemini;
  const ovRoot = document.getElementById('overlay-root');
  if (!api || !ovRoot) return;
  const root = document.documentElement;
  root.classList.add('overlay-document');

  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const THEME_VARS = ['--h-primary', '--h-primary-hover', '--h-focus-ring', '--h-accent-soft', '--h-frame', '--h-bar-bg', '--h-bar-bg-hover', '--h-tab-hover', '--h-border', '--h-vtab-w', '--h-zen-side-top'];
  const MANAGED_CLASSES = ['is-vtab-floating', 'is-vertical-hover-expanded', 'is-zen-top-open'];
  let curNonce = null;
  let curBoundsMode = 'viewport';
  let curBounds = null;
  let closeSubTimer = 0;
  let lastHoverId = null;
  let hasFloatingSidebar = false;
  let hasZenTop = false;
  let lastSidebarInside = null;
  let lastZenTopInside = null;
  let savedSidebarScrollTop = 0;

  document.addEventListener('error', (e) => {
    const img = e.target;
    if (img?.tagName === 'IMG' && img.classList.contains('h-fav-img')) img.closest('.h-fav-wrap')?.classList.add('is-fallback');
  }, true);

  const clearOverlay = () => {
    curNonce = null; curBounds = null; hasFloatingSidebar = false; hasZenTop = false;
    lastSidebarInside = null; lastZenTopInside = null;
    for (const c of MANAGED_CLASSES) root.classList.remove(c);
    ovRoot.innerHTML = ''; ovRoot.hidden = true;
  };
  const clearSubTimer = () => { if (closeSubTimer) { clearTimeout(closeSubTimer); closeSubTimer = 0; } };
  const scheduleCloseSub = (ms) => {
    if (closeSubTimer || !ovRoot.querySelector('.h-submenu')) return;
    closeSubTimer = setTimeout(() => {
      closeSubTimer = 0;
      if (curNonce && ovRoot.querySelector('.h-submenu')) {
        lastHoverId = null;
        api.overlayAction?.(curNonce, 'mirror-event', { type: 'close-submenus' });
      }
    }, ms);
  };

  const renderNative = ({ surfaceType, payload = {}, bounds = {}, viewport = null }) => {
    const vpW = (viewport?.width > 0 ? viewport.width : window.innerWidth) || 1280;
    const vpH = (viewport?.height > 0 ? viewport.height : window.innerHeight) || 800;
    if (surfaceType === 'menu') {
      const items = Array.isArray(payload.items) ? payload.items : [];
      const ax = Math.round(Number.isFinite(Number(payload.anchor?.x)) ? Number(payload.anchor.x) : (bounds.x || 12));
      const ay = Math.round(Number.isFinite(Number(payload.anchor?.y)) ? Number(payload.anchor.y) : (bounds.y || 12));
      const maxMenuH = Math.max(120, vpH - 16);
      ovRoot.innerHTML = `<div class="h-menu h-menu--compact" style="left:0px;top:0px;max-height:${maxMenuH}px;visibility:hidden;display:block;">${items.map((it, i) => it.type === 'separator'
        ? '<div class="h-menu-sep"></div>'
        : `<button type="button" class="h-menu-item" data-ov-idx="${i}" ${it.enabled === false ? 'disabled' : ''}><span class="h-menu-text">${esc(it.label)}</span></button>`
      ).join('')}</div>`;
      const menuEl = ovRoot.firstElementChild;
      if (menuEl) {
        const mw = menuEl.offsetWidth || 220;
        const mh = Math.min(maxMenuH, Math.max(menuEl.offsetHeight || 0, (menuEl.scrollHeight || 0) + 2)) || Math.max(120, items.length * 32);
        let x = ax + mw <= vpW - 8 ? ax : ax - mw;
        let y = ay + mh <= vpH - 8 ? ay : ay - mh;
        x = Math.max(8, Math.min(Math.max(8, vpW - mw - 8), x));
        y = Math.max(8, Math.min(Math.max(8, vpH - mh - 8), y));
        menuEl.style.left = `${x}px`;
        menuEl.style.top = `${y}px`;
        menuEl.style.visibility = '';
      }
      ovRoot.querySelectorAll('[data-ov-idx]').forEach((btn) => btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const it = items[Number(btn.dataset.ovIdx)];
        if (!it || it.enabled === false) return;
        api.overlayAction?.(curNonce, it.action, it.payload || {});
        api.dismissOverlay?.();
      }));
    } else if (surfaceType === 'sheet') {
      const opts = Array.isArray(payload.options) ? payload.options : [];
      ovRoot.innerHTML = `<div class="h-modal-backdrop" style="display:flex;"><div class="h-modal" role="dialog" aria-modal="true" style="max-width:440px;"><div class="h-modal-head"><div class="h-modal-title">${esc(payload.title || payload.label || 'Notice')}</div></div><div class="h-modal-body"><p style="margin:0;color:var(--h-text-secondary);line-height:1.5;">${esc(payload.message || '')}</p></div><div class="h-modal-foot">${opts.map((o, i) => `<button type="button" class="h-btn ${i === 0 ? 'h-btn--primary' : ''}" data-sheet-idx="${i}">${esc(o.label)}</button>`).join('')}</div></div></div>`;
      ovRoot.querySelectorAll('[data-sheet-idx]').forEach((btn) => btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const o = opts[Number(btn.dataset.sheetIdx)];
        if (o) api.overlayAction?.(curNonce, o.action, o.payload || {});
      }));
    } else if (surfaceType === 'permission') {
      const offer = payload.passwordOffer;
      if (offer && offer.token) {
        const ax = Math.max(12, Math.min(Math.max(12, vpW - 344), Math.round(Number(payload.anchor?.x) || (vpW - 344))));
        const ay = Math.max(40, Math.round(Number(payload.anchor?.y) || 44));
        ovRoot.innerHTML = `<div class="h-bubble" style="left:${ax}px;top:${ay}px;width:332px;display:block;"><div class="h-bubble-title">Save password?</div><div class="h-bubble-sub" style="margin:6px 0 12px;word-break:break-all;">${esc(offer.origin || '')}${offer.username ? ` · ${esc(offer.username)}` : ''}</div><div style="display:flex;gap:8px;justify-content:flex-end;"><button type="button" class="h-btn" data-pw-save="false">Never</button><button type="button" class="h-btn h-btn--primary" data-pw-save="true">Save</button></div></div>`;
        ovRoot.querySelectorAll('[data-pw-save]').forEach((btn) => btn.addEventListener('click', (e) => {
          e.stopPropagation();
          api.passwordDecision?.(offer.token, btn.dataset.pwSave === 'true');
          api.dismissOverlay?.();
        }));
        return;
      }
      const req = payload.request || payload;
      const pid = req.id || payload.id || payload.options?.[0]?.payload?.id || '';
      const opts = Array.isArray(payload.options) && payload.options.length
        ? payload.options
        : [
          { label: 'Block', payload: { id: pid, decision: 'block' } },
          { label: 'Allow Once', payload: { id: pid, decision: 'allow-once' } },
        ];
      ovRoot.innerHTML = `<div class="h-bubble" style="left:${Math.max(12, Math.round(bounds.x || 220))}px;top:${Math.max(40, Math.round(bounds.y || 44))}px;width:340px;display:block;"><div class="h-bubble-title">${esc(payload.title || `${req.origin || 'Site'} wants permission`)}</div><div class="h-bubble-sub" style="margin:6px 0 12px;">${esc(payload.message || req.capability || req.permission || 'Access requested')}</div><div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;">${opts.map((o, i) => `<button type="button" class="h-btn ${o.payload?.decision === 'allow-once' || o.payload?.decision === 'allow-always' ? 'h-btn--primary' : ''}" data-perm-idx="${i}">${esc(o.label)}</button>`).join('')}</div></div>`;
      ovRoot.querySelectorAll('[data-perm-idx]').forEach((btn) => btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const o = opts[Number(btn.dataset.permIdx)];
        const decision = o?.payload?.decision || 'block';
        api.permissionResponse?.(o?.payload?.id || pid, decision);
        api.dismissOverlay?.();
      }));
    } else if (surfaceType === 'auth') {
      const authId = payload.id || '';
      ovRoot.innerHTML = `<div class="h-modal-backdrop" style="display:flex;"><form class="h-modal" id="ov-auth-form" role="dialog" aria-modal="true" style="max-width:400px;width:100%;"><div class="h-modal-head"><div class="h-modal-title">${esc(payload.title || 'Sign in')}</div></div><div class="h-modal-body" style="display:flex;flex-direction:column;gap:10px;"><p style="margin:0;color:var(--h-text-secondary);line-height:1.45;word-break:break-all;">${esc(payload.message || '')}</p><input id="ov-auth-user" class="h-input" type="text" placeholder="Username" autocomplete="username" autofocus /><input id="ov-auth-pass" class="h-input" type="password" placeholder="Password" autocomplete="current-password" /></div><div class="h-modal-foot"><button type="button" class="h-btn" id="ov-auth-cancel">Cancel</button><button type="submit" class="h-btn h-btn--primary">Sign in</button></div></form></div>`;
      const form = ovRoot.querySelector('#ov-auth-form');
      ovRoot.querySelector('#ov-auth-cancel')?.addEventListener('click', (e) => {
        e.stopPropagation();
        api.overlayAction?.(curNonce, 'auth-cancel', { id: authId });
        api.dismissOverlay?.();
      });
      form?.addEventListener('submit', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const username = ovRoot.querySelector('#ov-auth-user')?.value || '';
        const password = ovRoot.querySelector('#ov-auth-pass')?.value || '';
        api.overlayAction?.(curNonce, 'auth-submit', { id: authId, username, password });
        api.dismissOverlay?.();
      });
      requestAnimationFrame(() => ovRoot.querySelector('#ov-auth-user')?.focus?.());
    }
  };

  api.onOverlayState?.((msg) => {
    if (!msg || (!msg.open && !msg.visible)) { clearOverlay(); return; }
    curNonce = msg.nonce || null;
    curBoundsMode = msg.boundsMode || 'viewport';
    curBounds = msg.bounds || null;
    const attrs = msg.payload?.themeAttrs;
    if (attrs && typeof attrs === 'object') {
      for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) root.dataset[k] = String(v);
    } else if (msg.theme) root.dataset.theme = msg.theme === 'dark' ? 'dark' : 'light';
    const rootClasses = Array.isArray(msg.payload?.rootClasses) ? msg.payload.rootClasses : [];
    for (const c of MANAGED_CLASSES) root.classList.toggle(c, rootClasses.includes(c));
    const vars = msg.payload?.themeVars;
    for (const k of THEME_VARS) { if (vars?.[k]) root.style.setProperty(k, vars[k]); else root.style.removeProperty(k); }
    ovRoot.hidden = false;

    if (msg.surfaceType === 'html-mirror') {
      const prevSb = ovRoot.querySelector('#vertical-sidebar');
      if (prevSb) savedSidebarScrollTop = prevSb.scrollTop || 0;
      const ae = document.activeElement;
      const focusId = ae?.dataset?.ovId || null;
      const s0 = typeof ae?.selectionStart === 'number' ? ae.selectionStart : null;
      const s1 = typeof ae?.selectionEnd === 'number' ? ae.selectionEnd : null;
      ovRoot.innerHTML = `<div class="h-overlay-stage" style="position:fixed;inset:0;">${msg.payload?.html || ''}</div>`;
      const nextSb = ovRoot.querySelector('#vertical-sidebar');
      hasFloatingSidebar = Boolean(nextSb);
      hasZenTop = Boolean(ovRoot.querySelector('#top-container'));
      if (nextSb) {
        if (savedSidebarScrollTop > 0) nextSb.scrollTop = savedSidebarScrollTop;
        nextSb.addEventListener('scroll', () => { savedSidebarScrollTop = nextSb.scrollTop || 0; }, { passive: true });
      }
      if (focusId) {
        const el = ovRoot.querySelector(`[data-ov-id="${CSS.escape(focusId)}"]`);
        if (el) { el.focus(); if (s0 !== null && typeof el.setSelectionRange === 'function') try { el.setSelectionRange(s0, s1 ?? s0); } catch {} }
      }
      requestAnimationFrame(() => api.overlayPainted?.(msg.version));
      return;
    }
    hasFloatingSidebar = false;
    hasZenTop = false;
    renderNative(msg);
    requestAnimationFrame(() => api.overlayPainted?.(msg.version));
  });

  const notifyHoverState = (kind, inside, force = false) => {
    if (!curNonce) return;
    if (kind === 'sidebar') {
      if (!force && lastSidebarInside === inside) return;
      lastSidebarInside = inside;
      api.overlayAction?.(curNonce, 'mirror-event', { type: 'sidebar-hover', inside });
    } else if (kind === 'zen-top') {
      if (!force && lastZenTopInside === inside) return;
      lastZenTopInside = inside;
      api.overlayAction?.(curNonce, 'mirror-event', { type: 'zen-top-hover', inside });
    }
  };
  const relay = (type, e, extra = null) => {
    if (!curNonce) return;
    const t = e.target?.closest?.('[data-ov-id]');
    if (!t) return;
    e.stopPropagation();
    const ox = curBoundsMode === 'panel' ? (curBounds?.x || 0) : 0;
    const oy = curBoundsMode === 'panel' ? (curBounds?.y || 0) : 0;
    api.overlayAction?.(curNonce, 'mirror-event', {
      ovId: t.dataset.ovId, type,
      value: 'value' in t ? t.value : undefined,
      checked: 'checked' in t ? Boolean(t.checked) : undefined,
      ...(typeof e.clientX === 'number' ? { clientX: Math.round(ox + e.clientX), clientY: Math.round(oy + e.clientY) } : {}),
      ...(typeof e.button === 'number' ? { button: e.button } : {}),
      ...(extra || {}),
    });
  };
  const isOutsideInteractiveSurface = (target) => !target?.closest?.('.h-menu, .h-bubble, .h-modal, .h-omnibox-popup, .h-find-bar, .h-vertical-sidebar, .h-top-container');
  ovRoot.addEventListener('mousedown', (e) => {
    const t = e.target?.closest?.('[data-ov-id]');
    if (!t) {
      if (curBoundsMode !== 'panel' && (e.button === 0 || e.button === 2) && isOutsideInteractiveSurface(e.target)) {
        e.preventDefault();
        api.dismissOverlay?.();
      }
      return;
    }
    if (t.classList.contains('h-omni-row')) { e.preventDefault(); relay('mousedown', e); return; }
    if (e.button === 0 && (t.classList.contains('h-vtab') || t.classList.contains('h-tab')) && !e.target?.closest?.('button')) {
      e.preventDefault();
      relay('tab-activate', e);
    }
  });
  ovRoot.addEventListener('click', (e) => {
    const t = e.target?.closest?.('[data-ov-id]');
    if (t) {
      if ((t.classList.contains('h-vtab') || t.classList.contains('h-tab')) && !e.target?.closest?.('button')) return;
      relay('click', e);
      return;
    }
    if (curBoundsMode !== 'panel' && isOutsideInteractiveSurface(e.target)) api.dismissOverlay?.();
  });
  ovRoot.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    if (e.target?.closest?.('[data-ov-id]')) { e.preventDefault(); relay('auxclick', e); }
  });
  ovRoot.addEventListener('contextmenu', (e) => {
    if (e.target?.closest?.('[data-ov-id]')) { e.preventDefault(); relay('contextmenu', e); return; }
    e.preventDefault();
    if (curBoundsMode !== 'panel' && isOutsideInteractiveSurface(e.target)) api.dismissOverlay?.();
  });
  ovRoot.addEventListener('input', (e) => relay('input', e));
  ovRoot.addEventListener('change', (e) => relay('change', e));
  ovRoot.addEventListener('mousemove', (e) => {
    if (!curNonce) return;
    if (hasFloatingSidebar) {
      const sb = ovRoot.querySelector('#vertical-sidebar');
      if (sb) {
        const r = sb.getBoundingClientRect();
        const rightSide = root.dataset.verticalSide === 'right';
        const inside = rightSide
          ? (e.clientX >= r.left - 12 && e.clientY >= r.top - 10 && e.clientY <= r.bottom + 10)
          : (e.clientX <= r.right + 12 && e.clientY >= r.top - 10 && e.clientY <= r.bottom + 10);
        notifyHoverState('sidebar', inside);
      }
    }
    if (hasZenTop) {
      const top = ovRoot.querySelector('#top-container');
      if (top) {
        const r = top.getBoundingClientRect();
        notifyHoverState('zen-top', e.clientY <= r.bottom + 12);
      }
    }
  }, { passive: true });
  ovRoot.addEventListener('mouseover', (e) => {
    if (!curNonce) return;
    if (hasFloatingSidebar && e.target?.closest?.('#vertical-sidebar')) notifyHoverState('sidebar', true);
    if (hasZenTop && e.target?.closest?.('#top-container')) notifyHoverState('zen-top', true);
    if (e.target?.closest?.('.h-submenu')) { clearSubTimer(); return; }
    if (e.target?.closest?.('.h-menu:not(.h-submenu)')) {
      const subBtn = e.target?.closest?.('[data-sub][data-ov-id], [data-has-sub][data-ov-id]');
      if (subBtn) {
        clearSubTimer();
        if (subBtn.dataset.ovId !== lastHoverId) { lastHoverId = subBtn.dataset.ovId; relay('mouseenter', { target: subBtn, stopPropagation() {} }); }
        return;
      }
      const nonSub = e.target?.closest?.('.h-menu-item, .h-menu-zoom-row, .h-menu-sep');
      if (nonSub) { lastHoverId = nonSub.dataset?.ovId || null; scheduleCloseSub(65); }
      return;
    }
    lastHoverId = null; scheduleCloseSub(110);
  });
  document.addEventListener('mouseleave', () => {
    lastHoverId = null; scheduleCloseSub(110);
    if (hasFloatingSidebar) notifyHoverState('sidebar', false, true);
    if (hasZenTop) notifyHoverState('zen-top', false, true);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { clearSubTimer(); e.preventDefault(); api.dismissOverlay?.(); } });
  api.overlayReady?.();
})();
