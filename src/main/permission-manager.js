const crypto = require('node:crypto');

const PERMISSION_ALLOWLIST = new Set(['media', 'geolocation', 'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'display-capture', 'fullscreen', 'pointerLock', 'keyboardLock', 'mediaKeySystem', 'speaker-selection']);
const ALWAYS_ALLOWED = new Set(['microphone', 'camera', 'geolocation', 'notifications', 'mediaKeySystem', 'speaker-selection']);
const BLOCK_PERSISTED = new Set([...ALWAYS_ALLOWED]);
const DELEGABLE_SUBFRAMES = new Set(['media', 'fullscreen', 'mediaKeySystem', 'speaker-selection']);
const NEVER_PERSISTED = new Set(['clipboard-read', 'clipboard-sanitized-write', 'display-capture', 'fullscreen', 'pointerLock', 'keyboardLock']);
const KNOWN_CAPABILITIES = new Set([...PERMISSION_ALLOWLIST, ...ALWAYS_ALLOWED]);
const DECISIONS = new Set(['allow-once', 'allow-always', 'block']);
const VALID_SETTINGS = new Set(['ask', ...DECISIONS]);
const ACTIVE_GATED = new Set(['display-capture', 'pointerLock', 'keyboardLock']);
const FAST_ACTIVE_SUBFRAMES = new Set(['storage-access', 'top-level-storage-access', 'persistent-storage', 'fullscreen']);
const NAV_EVENTS = ['did-start-navigation', 'did-navigate', 'did-navigate-in-page'];
const SETTING_BY_CAPABILITY = Object.freeze({ geolocation: 'location', 'display-capture': 'displayCapture', 'clipboard-read': 'clipboardRead', 'clipboard-sanitized-write': 'clipboardRead', 'speaker-selection': 'speakerSelection' });
const MEDIA_LABELS = { microphone: 'Microphone', camera: 'Camera', geolocation: 'Location', notifications: 'Notifications', mediaKeySystem: 'Protected content', 'speaker-selection': 'Speaker selection' };
const MEDIA_ALIASES = { __proto__: null, audio: 'audio', microphone: 'audio', mic: 'audio', video: 'video', camera: 'video' };

function normalizeOrigin(value) {
  if (typeof value !== 'string' || value.length > 8192) return null;
  try { const u = new URL(value); return u.protocol === 'file:' ? 'file://' : (u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null); } catch { return null; }
}
function isSecureOrigin(origin = '') {
  if (typeof origin !== 'string') return false;
  if (origin.startsWith('https://')) return true;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:') return false;
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return h === 'localhost' || h === '::1' || /^127(?:\.\d{1,3}){3}$/.test(h);
  } catch { return false; }
}
const normalizeSettingDecision = (v) => (v === 'allow' ? 'allow-always' : (v === 'deny' ? 'block' : v));
const pickOrigin = (origin, d) => origin || d?.requestingOrigin || d?.securityOrigin || d?.requestingUrl;
const hasUserGesture = (d = {}) => d.userGesture === true || d.hasUserGesture === true;
const isMainFrame = (d = {}) => d.isMainFrame !== false;
const displaySourceId = (s) => (typeof s?.id === 'string' ? s.id.slice(0, 256) : '');
const canPersist = (c) => ALWAYS_ALLOWED.has(c) && !NEVER_PERSISTED.has(c);
const canPersistBlock = (c) => BLOCK_PERSISTED.has(c) && !NEVER_PERSISTED.has(c);
const requestOriginKey = (request) => (request.requestingOrigin !== request.embeddingOrigin ? `${request.embeddingOrigin}|${request.requestingOrigin}` : request.requestingOrigin);

function mediaTypes(details = {}) {
  let raw = details.mediaTypes ?? details.mediaType;
  if (raw === undefined && (details.audioRequested || details.videoRequested)) {
    raw = [...(details.audioRequested === true ? ['audio'] : []), ...(details.videoRequested === true ? ['video'] : [])];
  }
  const normalized = new Set();
  for (const value of Array.isArray(raw) ? raw : [raw]) {
    if (typeof value !== 'string') return null;
    for (const part of value.toLowerCase().split(/[+,\s_-]+/)) {
      if (!part || part === 'media') continue;
      if (!MEDIA_ALIASES[part]) return null;
      normalized.add(MEDIA_ALIASES[part]);
    }
  }
  return normalized.size ? [...normalized].sort((a, b) => (a === 'audio' ? -1 : b === 'audio' ? 1 : 0)) : null;
}

const mediaCapabilities = (p, d = {}) => (p !== 'media' ? [p] : mediaTypes(d)?.map((t) => (t === 'audio' ? 'microphone' : 'camera')) || null);

function displaySourcePayload(source) {
  let thumbnail = '';
  try { if (typeof source?.thumbnail?.toDataURL === 'function') thumbnail = source.thumbnail.toDataURL(); } catch {}
  return { id: displaySourceId(source), name: (typeof source?.name === 'string' ? source.name.trim().slice(0, 256) : '') || 'Screen or window', thumbnail: typeof thumbnail === 'string' && thumbnail.length <= 48000 ? thumbnail : '' };
}

class PermissionManager {
  constructor({ privateMode = false, store = null, ownerResolver = () => null, prompt = null, promptTimeoutMs = 30000, setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout, now = () => Date.now(), idFactory = () => crypto.randomUUID(), onState = () => {}, desktopCapturer = null, sourcePicker = null } = {}) {
    Object.assign(this, {
      privateMode, store, ownerResolver, setTimeout: setTimeoutFn, clearTimeout: clearTimeoutFn, now, idFactory, desktopCapturer, sourcePicker,
      prompt: prompt || ((request) => this.defaultPrompt(request)),
      promptTimeoutMs: Math.max(1, Number.isFinite(Number(promptTimeoutMs)) ? Number(promptTimeoutMs) : 30000),
      onState: typeof onState === 'function' ? onState : () => {},
      decisions: new Map(), defaults: new Map(), pending: new Map(), pendingDisplay: new Map(), installedOn: null, lastResolution: null, revision: 0,
    });
  }

  notify() { this.revision += 1; try { this.onState(this.listDecisions()); } catch {} }

  install(targetSession) {
    if (!targetSession || this.installedOn === targetSession) return;
    this.installedOn = targetSession;
    targetSession.setPermissionCheckHandler?.((webContents, permission, requestingOrigin, details) => this.check({ webContents, permission, requestingOrigin, details }));
    targetSession.setPermissionRequestHandler?.((webContents, permission, cb, details) => {
      Promise.resolve(this.request({ webContents, permission, requestingOrigin: pickOrigin(null, details), embeddingOrigin: details?.embeddingOrigin, details })).then((ok) => cb(Boolean(ok)), () => cb(false));
    });
    targetSession.setDisplayMediaRequestHandler?.((req, cb) => {
      this.handleDisplayMediaRequest(req).then((s) => {
        if (!s) return cb();
        return cb(req?.audioRequested ? { video: s, audio: 'loopback' } : { video: s });
      }, () => cb());
    });
    targetSession.setDevicePermissionHandler?.(() => false);
    targetSession.setUSBProtectedClassesHandler?.(() => []);
  }

  resolveRequest({ permission, requestingOrigin, embeddingOrigin, details = {} } = {}) {
    if (!PERMISSION_ALLOWLIST.has(permission)) return null;
    const rawOrigin = pickOrigin(requestingOrigin, details);
    const requesting = normalizeOrigin(rawOrigin);
    const embedding = normalizeOrigin(embeddingOrigin || details.embeddingOrigin || rawOrigin);
    if (!requesting || !embedding) return null;
    const allowDelegated = !isMainFrame(details) && DELEGABLE_SUBFRAMES.has(permission);
    if (requesting !== embedding && !allowDelegated) return null;
    if ((permission === 'geolocation' || permission === 'notifications') && !isSecureOrigin(requesting)) return null;
    if (!isMainFrame(details) && !DELEGABLE_SUBFRAMES.has(permission)) return null;
    const capabilities = mediaCapabilities(permission, details);
    if (!capabilities) return null;
    return { permission, capability: capabilities.length === 1 ? capabilities[0] : capabilities.join('+'), capabilities, mediaTypes: permission === 'media' ? mediaTypes(details) : null, requestingOrigin: requesting, embeddingOrigin: embedding, details };
  }

  currentOriginFor(pending) { const tab = pending?.owner?.tabs?.getTabByWebContents?.(pending.webContents); return tab ? normalizeOrigin(tab.url || pending.webContents?.getURL?.() || '') : null; }
  ownerFor(webContents) {
    const owner = this.ownerResolver(webContents);
    return (!owner || owner.closed || (webContents && (typeof owner.tabs?.ownsWebContents !== 'function' || !owner.tabs.ownsWebContents(webContents)))) ? null : owner;
  }
  activeOwned({ webContents, details = {}, allowSubframes = false } = {}) {
    if (!allowSubframes && !isMainFrame(details)) return false;
    const tabs = this.ownerFor(webContents)?.tabs;
    return Boolean(tabs && typeof tabs.isActiveWebContents === 'function' && tabs.isActiveWebContents(webContents) && (!Object.hasOwn(details, 'activeTabId') || details.activeTabId === tabs.activeTabId));
  }
  getDecision(origin, capability) { return this.decisions.get(`${origin}|${capability}`) || (!this.privateMode && this.store?.getPermission?.(origin, capability)) || null; }
  getDefault(capability) {
    const key = SETTING_BY_CAPABILITY[capability] || capability;
    const settings = this.store?.getSettings?.() || {};
    const raw = this.defaults.get(capability) ?? settings?.sitePermissions?.[key] ?? settings?.privacy?.sitePermissions?.[key] ?? 'ask';
    return normalizeSettingDecision(raw) || 'ask';
  }
  isStale(entry, expectedOrigin) { const cur = this.currentOriginFor(entry); return Boolean(cur && cur !== expectedOrigin); }
  getOwnedPending(map, id, ownerId) { const e = map.get(id); return e && (ownerId === null || e.ownerId === ownerId) ? e : null; }
  overlayFor(owner) { const o = owner?.overlay || owner?.overlayController; return o?.show ? o : null; }

  evaluate(request, consumeOnce = false) {
    const originKey = requestOriginKey(request);
    const resolved = request.capabilities.map((c) => ({ c, fromMem: this.decisions.has(`${originKey}|${c}`), value: this.getDecision(originKey, c) || this.getDefault(c) }));
    if (resolved.some((d) => d.value !== 'allow-always' && d.value !== 'allow-once')) return false;
    if (consumeOnce) for (const { c, value, fromMem } of resolved) if (value === 'allow-once') {
      if (fromMem) this.decisions.delete(`${originKey}|${c}`); else this.defaults.delete(c);
      this.revision += 1;
    }
    return true;
  }

  resolveFastPathPermission({ webContents, permission, requestingOrigin, details = {} } = {}) {
    if (permission === 'background-sync') return Boolean(this.ownerFor(webContents));
    if (permission === 'clipboard-sanitized-write' || permission === 'clipboard-read') {
      if (!this.activeOwned({ webContents, details, allowSubframes: true })) return false;
      const origin = permission === 'clipboard-read' ? normalizeOrigin(pickOrigin(requestingOrigin, details)) : null;
      return !(origin && this.getDecision(origin, 'clipboardRead') === 'block');
    }
    return FAST_ACTIVE_SUBFRAMES.has(permission) ? this.activeOwned({ webContents, details, allowSubframes: true }) : null;
  }

  prepareRequest({ webContents, permission, requestingOrigin, embeddingOrigin, details = {} } = {}) {
    const fast = this.resolveFastPathPermission({ webContents, permission, requestingOrigin, details });
    if (fast !== null) return { fast };
    const request = this.resolveRequest({ permission, requestingOrigin, embeddingOrigin, details });
    const owner = request ? this.ownerFor(webContents) : null;
    if (!request || !owner || (ACTIVE_GATED.has(permission) && (!this.activeOwned({ webContents, details }) || !hasUserGesture(details)))) return { fast: false };
    return { request, owner };
  }

  check(opts = {}) { const p = this.prepareRequest(opts); return 'fast' in p ? p.fast : this.evaluate(p.request, false); }

  /** Register a pending permission or display-capture request with shared timeout, destroy, and origin-change teardown. */
  trackPending(map, id, { owner, webContents, expectedOrigin, timeoutValue, extra = {}, onSettle }) {
    let settled = false;
    const entry = { ...extra, id, owner, ownerId: owner.id || null, webContents, timer: null, destroyListener: null, navigationListener: null };
    entry.settle = (value, reason) => {
      if (settled) return false;
      settled = true;
      if (entry.timer) try { this.clearTimeout(entry.timer); } catch {}
      if (typeof webContents?.removeListener === 'function') {
        if (entry.destroyListener) webContents.removeListener('destroyed', entry.destroyListener);
        if (entry.navigationListener) NAV_EVENTS.forEach((e) => webContents.removeListener(e, entry.navigationListener));
      }
      map.delete(id);
      onSettle(value, reason);
      return true;
    };
    map.set(id, entry);
    if (map === this.pending) this.notify();
    entry.timer = this.setTimeout(() => entry.settle(timeoutValue, 'timeout'), this.promptTimeoutMs);
    entry.destroyListener = () => entry.settle(timeoutValue, 'webcontents-destroyed');
    entry.navigationListener = (_e, url) => {
      const eventOrigin = normalizeOrigin(url);
      if ((eventOrigin && eventOrigin !== expectedOrigin) || this.isStale(entry, expectedOrigin)) entry.settle(timeoutValue, 'stale-origin');
    };
    webContents?.once?.('destroyed', entry.destroyListener);
    if (typeof webContents?.on === 'function') NAV_EVENTS.forEach((e) => webContents.on(e, entry.navigationListener));
    if (map === this.pending && webContents?.isDestroyed?.()) entry.settle(timeoutValue, 'webcontents-already-destroyed');
    return entry;
  }
  async request(opts = {}) {
    const prepared = this.prepareRequest(opts);
    if ('fast' in prepared) return prepared.fast;
    const { request, owner } = prepared, { webContents } = opts;
    const originKey = requestOriginKey(request);
    if (request.capabilities.some((c) => (this.getDecision(originKey, c) || this.getDefault(c)) === 'block')) return false;
    if (this.evaluate(request, true)) return true;
    const promptId = String(this.idFactory()), nowVal = this.now(), ts = nowVal instanceof Date ? nowVal.getTime() : Number(nowVal);
    const deadlineAt = (Number.isFinite(ts) ? ts : Date.now()) + this.promptTimeoutMs;
    const { decision, reason } = await new Promise((resolve) => {
      const entry = this.trackPending(this.pending, promptId, {
        owner, webContents, expectedOrigin: request.embeddingOrigin, timeoutValue: 'block',
        extra: { ...request, cancelled: false, deadlineAt, resolve: (v = 'block', r = 'cancelled') => { entry.cancelled = true; return entry.settle(v, r); } },
        onSettle: (value, r) => {
          const final = DECISIONS.has(value) ? value : 'block';
          this.lastResolution = { id: promptId, ownerId: owner.id || null, reason: r, decision: final };
          this.notify();
          resolve({ decision: final, reason: r });
        },
      });
      Promise.resolve().then(() => this.prompt({ id: promptId, ...request, ownerId: owner.id || null, webContents, privateMode: this.privateMode }))
        .then((d) => { if (d !== undefined) entry.settle(d, DECISIONS.has(d) ? 'prompt' : 'prompt-invalid'); }, () => entry.settle('block', 'prompt-error'));
    });
    if (!DECISIONS.has(decision) || (this.privateMode && decision === 'allow-always')) return false;
    const isMainOrigin = request.requestingOrigin === request.embeddingOrigin;
    if (!this.privateMode && isMainOrigin && decision === 'allow-always' && request.capabilities.every(canPersist)) {
      for (const c of request.capabilities) this.store?.setPermission?.(request.requestingOrigin, c, decision);
      this.notify();
    } else if (!this.privateMode && isMainOrigin && decision === 'block' && reason === 'responded' && request.capabilities.every(canPersistBlock)) {
      for (const c of request.capabilities) this.store?.setPermission?.(request.requestingOrigin, c, decision);
      this.notify();
    }
    return decision === 'allow-once' || decision === 'allow-always';
  }

  defaultPrompt(request) {
    const overlay = this.overlayFor(this.ownerFor(request.webContents));
    if (!overlay) return 'block';
    const names = request.capabilities.map((c) => MEDIA_LABELS[c] || c).join(' and ');
    const options = [
      { label: 'Allow Once', action: 'permission-response', payload: { id: request.id, decision: 'allow-once' } },
      ...(!this.privateMode && request.requestingOrigin === request.embeddingOrigin && request.capabilities.every(canPersist) ? [{ label: 'Always Allow', action: 'permission-response', payload: { id: request.id, decision: 'allow-always' } }] : []),
      { label: 'Block', action: 'permission-response', payload: { id: request.id, decision: 'block' } },
    ];
    const originLabel = request.embeddingOrigin && request.embeddingOrigin !== request.requestingOrigin
      ? `${request.requestingOrigin} (embedded in ${request.embeddingOrigin})`
      : request.requestingOrigin;
    return overlay.show({ surfaceType: 'permission', payload: { id: request.id, label: 'Permission request', title: `${names} requested`, message: `${originLabel} is requesting access to ${names.toLocaleLowerCase()}.`, origin: request.requestingOrigin, capabilities: request.capabilities, options } }) ? undefined : 'block';
  }

  canSet(c, d) { return typeof c === 'string' && KNOWN_CAPABILITIES.has(c) && VALID_SETTINGS.has(d) && (d !== 'allow-always' || (canPersist(c) && !this.privateMode)); }
  setDecision(originValue, capability, decision) {
    const origin = normalizeOrigin(originValue);
    if (!origin || !this.canSet(capability, decision)) return false;
    const key = `${origin}|${capability}`;
    if (decision === 'allow-always' || (decision === 'block' && canPersistBlock(capability) && !this.privateMode)) {
      this.decisions.delete(key);
      if (!this.privateMode) this.store?.setPermission?.(origin, capability, decision);
    } else if (decision === 'ask') {
      this.decisions.delete(key);
      if (!this.privateMode) this.store?.setPermission?.(origin, capability, null);
    } else this.decisions.set(key, decision);
    this.notify();
    return true;
  }
  resetOrigin(originValue) {
    const origin = normalizeOrigin(originValue);
    if (!origin) return false;
    for (const key of this.decisions.keys()) if (key.startsWith(`${origin}|`)) this.decisions.delete(key);
    if (!this.privateMode) this.store?.resetPermissions?.(origin);
    this.notify();
    return true;
  }
  setDefault(capability, decision) {
    if (!this.canSet(capability, decision)) return false;
    this.defaults.set(capability, decision);
    if (!this.privateMode && this.store?.updateSetting) {
      try { this.store.updateSetting('sitePermissions', SETTING_BY_CAPABILITY[capability] || capability, decision); } catch {}
    }
    this.notify();
    return true;
  }
  settleDisplay(id, value = null) { return this.pendingDisplay.get(id)?.settle(value) || false; }
  clearMatching(predicate, pendingReason) {
    let cleared = false;
    for (const p of [...this.pending.values()]) if (predicate(p)) cleared = p.resolve('block', pendingReason) || cleared;
    for (const p of [...this.pendingDisplay.values()]) if (predicate(p)) cleared = p.settle(null) || cleared;
    return cleared;
  }
  clearSession() { this.clearMatching(() => true, 'cancelled'); this.decisions.clear(); this.defaults.clear(); this.notify(); return true; }
  clearOwner(ownerId) { return this.clearMatching((p) => p.ownerId === ownerId, 'owner-closed'); }
  clearWebContents(webContents) { return this.clearMatching((p) => p.webContents === webContents, 'webcontents-destroyed'); }
  getPendingState() { return [...this.pending.values()].map((p) => ({ id: p.id, ownerId: p.ownerId, origin: p.requestingOrigin, capability: p.capability, capabilities: [...p.capabilities], deadlineAt: p.deadlineAt })); }
  listDecisions() {
    const origins = this.store?.listPermissions?.() || {};
    for (const [key, decision] of this.decisions) { const sep = key.indexOf('|'); (origins[key.slice(0, sep)] ||= {})[key.slice(sep + 1)] = decision; }
    return { origins, pending: this.getPendingState() };
  }
  dismiss(id, ownerId = null) {
    const p = this.getOwnedPending(this.pending, id, ownerId);
    return p ? p.resolve('block', 'dismissed') : false;
  }
  respond(id, decision, ownerId = null) {
    const p = DECISIONS.has(decision) ? this.getOwnedPending(this.pending, id, ownerId) : null;
    return p ? (this.isStale(p, p.embeddingOrigin || p.requestingOrigin) ? (p.resolve('block', 'stale-origin'), false) : p.resolve(decision, 'responded')) : false;
  }
  cancelDisplayCapture(id, ownerId = null) { return this.getOwnedPending(this.pendingDisplay, id, ownerId) ? this.settleDisplay(id, null) : false; }
  respondDisplayCapture(id, sourceId, ownerId = null) {
    const p = typeof sourceId === 'string' ? this.getOwnedPending(this.pendingDisplay, id, ownerId) : null;
    return p ? (this.isStale(p, p.origin) ? (this.settleDisplay(id, null), false) : this.settleDisplay(id, sourceId)) : false;
  }

  async enumerateDisplaySources() {
    let capturer = this.desktopCapturer;
    if (!capturer) try { capturer = require('electron').desktopCapturer; } catch { capturer = null; }
    if (typeof capturer?.getSources !== 'function') return [];
    const sources = await capturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 }, fetchWindowIcons: false });
    return Array.isArray(sources) ? sources.filter((s) => displaySourceId(s)).slice(0, 32) : [];
  }

  async chooseDisplaySource({ owner, webContents, origin, sources }) {
    if (typeof this.sourcePicker === 'function') {
      const sel = await this.sourcePicker({ owner, webContents, origin, sources: sources.map(displaySourcePayload), privateMode: this.privateMode });
      const selId = typeof sel === 'string' ? sel : sel?.id;
      return sources.find((s) => displaySourceId(s) === selId) || null;
    }
    const overlay = this.overlayFor(owner), payloadSources = overlay ? sources.map(displaySourcePayload).filter((s) => s.id) : [];
    if (!overlay || !payloadSources.length) return null;
    const requestId = String(this.idFactory());
    let entry;
    const selected = new Promise((resolve) => { entry = this.trackPending(this.pendingDisplay, requestId, { owner, webContents, expectedOrigin: origin, timeoutValue: null, extra: { origin, resolve }, onSettle: resolve }); });
    const options = [
      ...payloadSources.map((s) => ({ label: s.name, action: 'display-capture-source', payload: { id: requestId, sourceId: s.id } })),
      { label: 'Cancel', action: 'display-capture-cancel', payload: { id: requestId } },
    ];
    const shown = overlay.show({ surfaceType: 'sheet', payload: { label: 'Choose what to share', title: 'Choose a screen or window', message: `${origin} can share only the source you select.`, requestId, displaySources: payloadSources, options } });
    if (!shown) { entry.settle(null); return null; }
    const source = await selected, sourceId = typeof source === 'string' ? source : source?.id;
    return sourceId && !this.isStale({ owner, webContents }, origin) ? sources.find((c) => displaySourceId(c) === sourceId) || null : null;
  }

  async handleDisplayMediaRequest(request = {}) {
    const webContents = request.webContents || request.frame?.webContents;
    const details = { ...(request.details && typeof request.details === 'object' ? request.details : {}), isMainFrame: request.isMainFrame ?? request.details?.isMainFrame ?? true, userGesture: request.userGesture ?? request.details?.userGesture };
    const requestingOrigin = pickOrigin(request.requestingOrigin || request.securityOrigin || request.requestingUrl, request.details);
    if (!this.ownerFor(webContents) || !this.activeOwned({ webContents, details }) || !hasUserGesture(details)) return null;
    const allowed = await this.request({ webContents, permission: 'display-capture', requestingOrigin, embeddingOrigin: request.embeddingOrigin || requestingOrigin, details });
    const origin = allowed ? normalizeOrigin(requestingOrigin) : null;
    const owner = origin ? this.ownerFor(webContents) : null;
    return owner ? this.chooseDisplaySource({ owner, webContents, origin, sources: await this.enumerateDisplaySources() }) : null;
  }
}

module.exports = { NEVER_PERSISTED, PERMISSION_ALLOWLIST, PermissionManager, normalizeOrigin };
