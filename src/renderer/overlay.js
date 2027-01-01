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
  const SCROLLABLE_SEL = '#vertical-sidebar, #omnibox-popup, .h-popup-list, .h-bubble-list, .h-modal, .h-modal-body, .h-menu';
  const RELAY_KEYS = new Set(['Enter', 'ArrowUp', 'ArrowDown', 'Tab', 'F3']);
  let curNonce = null;
  let curSurfaceType = null;
  let curBoundsMode = 'viewport';
  let curBounds = null;
  let closeSubTimer = 0;
  let lastHoverId = null;
  let hasFloatingSidebar = false;
  let hasZenTop = false;
  let lastSidebarInside = null;
  let lastZenTopInside = null;
  let savedScrollPositions = new Map();
  let lastAppliedFocusToken = null;
  let isComposing = false;
  let pendingMirrorMsg = null;
  let lastLocalInput = null;

  document.addEventListener('error', (e) => {
    const img = e.target;
    if (img?.tagName === 'IMG' && img.classList.contains('h-fav-img')) img.closest('.h-fav-wrap')?.classList.add('is-fallback');
  }, true);

  const clearOverlay = () => {
    curNonce = null; curSurfaceType = null; curBounds = null; hasFloatingSidebar = false; hasZenTop = false;
    lastSidebarInside = null; lastZenTopInside = null; lastAppliedFocusToken = null;
    isComposing = false; pendingMirrorMsg = null; lastLocalInput = null;
    savedScrollPositions.clear();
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
      const displaySources = Array.isArray(payload.displaySources) && payload.displaySources.length ? payload.displaySources : null;
      if (displaySources) {
        const srcOpts = opts.filter((o) => o?.action === 'display-capture-source');
        const footOpts = opts.filter((o) => o?.action !== 'display-capture-source');
        const thumbById = new Map(displaySources.map((s) => [s.id, s]));
        const cardsHtml = srcOpts.map((o) => {
          const idx = opts.indexOf(o);
          const src = thumbById.get(o?.payload?.sourceId) || {};
          const thumbUrl = src.thumbnail || src.thumbnailDataUrl || '';
          const thumb = typeof thumbUrl === 'string' && thumbUrl.startsWith('data:image/') ? `<img src="${esc(thumbUrl)}" alt="" style="width:100%;height:78px;object-fit:cover;border-radius:6px;display:block;margin-bottom:6px;background:#111;" />` : '';
          return `<button type="button" class="h-btn" data-sheet-idx="${idx}" style="display:flex;flex-direction:column;align-items:stretch;padding:8px;height:auto;text-align:left;">${thumb}<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;">${esc(o.label)}</span></button>`;
        }).join('');
        ovRoot.innerHTML = `<div class="h-modal-backdrop" style="display:flex;"><div class="h-modal" role="dialog" aria-modal="true" style="max-width:560px;width:92%;"><div class="h-modal-head"><div class="h-modal-title">${esc(payload.title || payload.label || 'Choose what to share')}</div></div><div class="h-modal-body"><p style="margin:0 0 12px;color:var(--h-text-secondary);line-height:1.5;">${esc(payload.message || '')}</p><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(148px,1fr));gap:8px;max-height:320px;overflow:auto;">${cardsHtml}</div></div><div class="h-modal-foot">${footOpts.map((o) => `<button type="button" class="h-btn" data-sheet-idx="${opts.indexOf(o)}">${esc(o.label)}</button>`).join('')}</div></div></div>`;
      } else {
        const cert = payload.certDetails && typeof payload.certDetails === 'object' ? payload.certDetails : null;
        const fmtCertDate = (v) => {
          if (v === undefined || v === null || v === '') return '';
          if (typeof v === 'number' && Number.isFinite(v)) {
            const ms = v > 1e12 ? v : v * 1000;
            const d = new Date(ms);
            return Number.isNaN(d.getTime()) ? String(v) : d.toISOString().slice(0, 10);
          }
          return String(v);
        };
        const certRows = [];
        if (cert) {
          const errCode = cert.errorCode || cert.error || cert.code || payload.error || '';
          const subject = cert.subject || cert.subjectName || '';
          const issuer = cert.issuer || cert.issuerName || '';
          const validFrom = fmtCertDate(cert.validFrom ?? cert.validStart);
          const validTo = fmtCertDate(cert.validTo ?? cert.validExpiry);
          const validRange = (validFrom || validTo) ? `${validFrom || '?'} – ${validTo || '?'}` : '';
          const fingerprint = cert.fingerprint || '';
          if (errCode) certRows.push(`<tr><th>Error</th><td class="ov-cert-mono" title="${esc(errCode)}">${esc(errCode)}</td></tr>`);
          if (subject) certRows.push(`<tr><th>Issued to</th><td title="${esc(subject)}">${esc(subject)}</td></tr>`);
          if (issuer) certRows.push(`<tr><th>Issued by</th><td title="${esc(issuer)}">${esc(issuer)}</td></tr>`);
          if (validRange) certRows.push(`<tr><th>Valid</th><td class="ov-cert-mono">${esc(validRange)}</td></tr>`);
          if (fingerprint) certRows.push(`<tr><th>SHA-256</th><td class="ov-cert-mono" title="${esc(fingerprint)}">${esc(fingerprint)}</td></tr>`);
        }
        const certHtml = cert && certRows.length
          ? `<div class="ov-cert-details"><details><summary>Certificate details</summary><table class="ov-cert-table"><tbody>${certRows.join('')}</tbody></table></details></div>`
          : '';
        const certErrCode = String(cert?.errorCode || cert?.error || cert?.code || payload.error || '');
        const nonBypassMsg = /REVOKED/i.test(certErrCode)
          ? 'This certificate has been revoked, so proceeding is disabled to protect your connection.'
          : /PINNED/i.test(certErrCode)
            ? 'This site enforces certificate pinning, so proceeding is disabled to protect your connection.'
            : /HSTS/i.test(certErrCode)
              ? 'This site enforces HSTS, so proceeding is disabled to protect your connection.'
              : 'This certificate error cannot be bypassed for your security.';
        const nonBypassHtml = payload.nonBypassable
          ? `<div class="ov-cert-notice" role="note">${esc(nonBypassMsg)}</div>`
          : '';
        ovRoot.innerHTML = `<div class="h-modal-backdrop" style="display:flex;"><div class="h-modal" role="dialog" aria-modal="true" style="max-width:${cert ? '480px' : '440px'};"><div class="h-modal-head"><div class="h-modal-title">${esc(payload.title || payload.label || 'Notice')}</div></div><div class="h-modal-body"><p style="margin:0;color:var(--h-text-secondary);line-height:1.5;">${esc(payload.message || '')}</p>${nonBypassHtml}${certHtml}</div><div class="h-modal-foot" style="flex-wrap:wrap;">${opts.map((o, i) => `<button type="button" class="h-btn ${i === 0 ? 'h-btn--primary' : ''}" data-sheet-idx="${i}">${esc(o.label)}</button>`).join('')}</div></div></div>`;
      }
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

  const getScrollKey = (el, idx) => {
    if (el.id) return `#${el.id}`;
    const hostId = el.parentElement?.closest?.('[id]')?.id || '';
    return `${hostId}|${el.className || el.tagName}|${idx}`;
  };
  const applyHtmlMirror = (msg) => {
    const prevScrollables = ovRoot.querySelectorAll(SCROLLABLE_SEL);
    prevScrollables.forEach((el, i) => {
      savedScrollPositions.set(getScrollKey(el, i), { top: el.scrollTop || 0, left: el.scrollLeft || 0 });
    });
    const ae = document.activeElement;
    const focusId = ae?.dataset?.ovId || null;
    const activeDomId = ae?.id || null;
    const s0 = typeof ae?.selectionStart === 'number' ? ae.selectionStart : null;
    const s1 = typeof ae?.selectionEnd === 'number' ? ae.selectionEnd : null;
    const sDir = ae?.selectionDirection || 'none';
    const prevVal = (ae && 'value' in ae && ae.type !== 'checkbox' && ae.type !== 'radio') ? ae.value : null;
    ovRoot.innerHTML = `<div class="h-overlay-stage" style="position:fixed;inset:0;">${msg.payload?.html || ''}</div>`;
    hasFloatingSidebar = Boolean(ovRoot.querySelector('#vertical-sidebar'));
    hasZenTop = Boolean(ovRoot.querySelector('#top-container'));
    const nextKeys = new Set();
    ovRoot.querySelectorAll(SCROLLABLE_SEL).forEach((el, i) => {
      const key = getScrollKey(el, i);
      nextKeys.add(key);
      const saved = savedScrollPositions.get(key);
      if (saved) {
        if (saved.top > 0) el.scrollTop = saved.top;
        if (saved.left > 0) el.scrollLeft = saved.left;
      }
      el.addEventListener('scroll', () => {
        savedScrollPositions.set(key, { top: el.scrollTop || 0, left: el.scrollLeft || 0 });
      }, { passive: true });
    });
    for (const k of [...savedScrollPositions.keys()]) {
      if (!nextKeys.has(k)) savedScrollPositions.delete(k);
    }
    ovRoot.querySelector('#ts-list .is-sub-open')?.scrollIntoView?.({ block: 'nearest' });
    const wantFocusSel = msg.payload?.focusSelector;
    const wantFocusToken = msg.payload?.focusToken ?? null;
    if (wantFocusSel && wantFocusToken !== null && wantFocusToken !== lastAppliedFocusToken) {
      lastAppliedFocusToken = wantFocusToken;
      const target = ovRoot.querySelector(wantFocusSel);
      if (target) {
        target.focus();
        const sel = msg.payload?.focusSelection;
        if (sel && typeof target.setSelectionRange === 'function') {
          try {
            const maxLen = typeof target.value === 'string' ? target.value.length : 0;
            target.setSelectionRange(Math.max(0, Math.min(maxLen, sel.start ?? 0)), Math.max(0, Math.min(maxLen, sel.end ?? sel.start ?? 0)));
          } catch {}
        }
      }
    } else if (activeDomId || focusId) {
      const el = (activeDomId && ovRoot.querySelector(`#${CSS.escape(activeDomId)}`))
        || (focusId && ovRoot.querySelector(`[data-ov-id="${CSS.escape(focusId)}"]`));
      if (el) {
        const matchesLocal = lastLocalInput && (lastLocalInput.domId ? el.id === lastLocalInput.domId : (!el.id && el.dataset?.ovId === lastLocalInput.ovId));
        if (matchesLocal && Date.now() - lastLocalInput.at < 250 && el.value !== lastLocalInput.value) {
          el.value = lastLocalInput.value;
        } else if (matchesLocal && el.value === lastLocalInput.value) {
          lastLocalInput = null;
        }
        el.focus();
        if (s0 !== null && typeof el.setSelectionRange === 'function' && prevVal !== null) {
          try {
            const maxLen = typeof el.value === 'string' ? el.value.length : 0;
            el.setSelectionRange(Math.max(0, Math.min(maxLen, s0)), Math.max(0, Math.min(maxLen, s1 ?? s0)), sDir);
          } catch {}
        }
      }
    }
    requestAnimationFrame(() => api.overlayPainted?.(msg.version));
  };

  api.onOverlayState?.((msg) => {
    if (!msg || (!msg.open && !msg.visible)) { clearOverlay(); return; }
    curNonce = msg.nonce || null;
    curSurfaceType = msg.surfaceType || null;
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
      if (isComposing && document.activeElement?.dataset?.ovId) {
        pendingMirrorMsg = msg;
        requestAnimationFrame(() => api.overlayPainted?.(msg.version));
        return;
      }
      pendingMirrorMsg = null;
      applyHtmlMirror(msg);
      return;
    }
    pendingMirrorMsg = null;
    lastAppliedFocusToken = null;
    hasFloatingSidebar = false;
    hasZenTop = false;
    renderNative(msg);
    requestAnimationFrame(() => api.overlayPainted?.(msg.version));
  });

  ovRoot.addEventListener('compositionstart', () => { isComposing = true; });
  ovRoot.addEventListener('compositionend', () => {
    isComposing = false;
    if (pendingMirrorMsg && curSurfaceType === 'html-mirror') {
      const msg = pendingMirrorMsg;
      pendingMirrorMsg = null;
      applyHtmlMirror(msg);
    }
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
  const isOutsideInteractiveSurface = (target) => !target?.closest?.('.h-menu, .h-bubble, .h-modal, .h-modal-backdrop, .h-omnibox-popup, .h-find-bar, .h-vertical-sidebar, .h-top-container');
  ovRoot.addEventListener('mousedown', (e) => {
    const t = e.target?.closest?.('[data-ov-id]');
    if (!t) {
      if ((e.button === 0 || e.button === 2) && isOutsideInteractiveSurface(e.target)
        && (curBoundsMode !== 'panel' || Boolean(ovRoot.querySelector('#downloads-bubble, #tab-hover-card, #status-toast')))) {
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
    if (e.target?.classList?.contains?.('h-modal-backdrop') && curNonce) {
      e.stopPropagation();
      api.overlayAction?.(curNonce, 'mirror-event', { type: 'modal-backdrop-click' });
      return;
    }
    lastLocalInput = null;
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
  ovRoot.addEventListener('input', (e) => {
    const t = e.target?.closest?.('[data-ov-id]');
    if (t && 'value' in t && t.type !== 'checkbox' && t.type !== 'radio') {
      lastLocalInput = { domId: t.id || null, ovId: t.id ? null : t.dataset.ovId, value: t.value, at: Date.now() };
    }
    relay('input', e);
  });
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
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      clearSubTimer();
      e.preventDefault();
      if (curSurfaceType === 'html-mirror' && curNonce && ovRoot.querySelector('.h-modal-backdrop')) {
        api.overlayAction?.(curNonce, 'mirror-event', { type: 'keydown', key: 'Escape', code: e.code || 'Escape', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false });
        return;
      }
      api.dismissOverlay?.();
      return;
    }
    if (curSurfaceType !== 'html-mirror' || !curNonce || e.isComposing || e.keyCode === 229) return;
    if (!RELAY_KEYS.has(e.key)) return;
    const t = e.target?.closest?.('[data-ov-id]') || document.activeElement?.closest?.('[data-ov-id]');
    if ((t?.tagName === 'SELECT' || e.target?.tagName === 'SELECT') && e.key !== 'F3') return;
    if (e.key !== 'Tab') e.preventDefault();
    api.overlayAction?.(curNonce, 'mirror-event', {
      type: 'keydown',
      ovId: t?.dataset?.ovId || null,
      key: e.key,
      code: e.code || '',
      shiftKey: Boolean(e.shiftKey),
      ctrlKey: Boolean(e.ctrlKey),
      altKey: Boolean(e.altKey),
      metaKey: Boolean(e.metaKey),
      value: (t && 'value' in t && t.type !== 'checkbox' && t.type !== 'radio') ? t.value : undefined,
      selectionStart: typeof t?.selectionStart === 'number' ? t.selectionStart : undefined,
      selectionEnd: typeof t?.selectionEnd === 'number' ? t.selectionEnd : undefined,
    });
  });
  api.overlayReady?.();
})();
