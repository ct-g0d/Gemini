const PERMISSION_ALLOWLIST = new Set([
  'media',
  'geolocation',
  'notifications',
  'clipboard-read',
  'clipboard-sanitized-write',
  'display-capture',
  'fullscreen',
  'pointerLock',
  'keyboardLock',
]);

const ALWAYS_ALLOWED = new Set(['microphone', 'camera', 'geolocation', 'notifications']);
const NEVER_PERSISTED = new Set(['clipboard-read', 'clipboard-sanitized-write', 'display-capture', 'fullscreen', 'pointerLock', 'keyboardLock']);
const KNOWN_CAPABILITIES = new Set([...PERMISSION_ALLOWLIST, ...ALWAYS_ALLOWED]);
const DECISIONS = new Set(['allow-once', 'allow-always', 'block']);
const DEFAULT_PROMPT_TIMEOUT_MS = 30000;
const SETTING_BY_CAPABILITY = Object.freeze({
  geolocation: 'location',
  'display-capture': 'displayCapture',
  'clipboard-read': 'clipboardRead',
  'clipboard-sanitized-write': 'clipboardRead',
});

function normalizeOrigin(value) {
  if (typeof value !== 'string' || value.length > 8192) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'file:') return 'file://';
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function mediaTypes(details = {}) {
  let raw = details.mediaTypes ?? details.mediaType;
  if (raw === undefined && (details.audioRequested === true || details.videoRequested === true)) {
    raw = [];
    if (details.audioRequested === true) raw.push('audio');
    if (details.videoRequested === true) raw.push('video');
  }
  const values = Array.isArray(raw) ? raw : [raw];
  const normalized = new Set();
  for (const value of values) {
    if (typeof value !== 'string') return null;
    for (const part of value.toLowerCase().split(/[+,\s_-]+/)) {
      if (!part) continue;
      if (part === 'audio' || part === 'microphone' || part === 'mic') normalized.add('audio');
      else if (part === 'video' || part === 'camera') normalized.add('video');
      else if (part !== 'media') return null;
    }
  }
  if (!normalized.size) return null;
  return [...normalized].sort((left, right) => left === 'audio' ? -1 : right === 'audio' ? 1 : 0);
}

function mediaCapabilities(permission, details = {}) {
  if (permission !== 'media') return [permission];
  const types = mediaTypes(details);
  if (!types) return null;
  return types.map((type) => type === 'audio' ? 'microphone' : 'camera');
}

function hasUserGesture(details = {}) {
  return details.userGesture === true || details.hasUserGesture === true;
}

function isMainFrame(details = {}) {
  return details.isMainFrame !== false;
}

function isSecureOrigin(origin) {
  return typeof origin === 'string' && origin.startsWith('https://');
}

function displaySourceId(source) {
  return typeof source?.id === 'string' ? source.id.slice(0, 256) : '';
}

function displaySourcePayload(source) {
  const id = displaySourceId(source);
  const name = typeof source?.name === 'string' ? source.name.trim().slice(0, 256) : 'Screen or window';
  let thumbnail = '';
  try {
    if (source?.thumbnail && typeof source.thumbnail.toDataURL === 'function') thumbnail = source.thumbnail.toDataURL();
  } catch { /* Native thumbnails may disappear while the picker is opening. */ }
  return {
    id,
    name: name || 'Screen or window',
    thumbnail: typeof thumbnail === 'string' && thumbnail.length <= 48000 ? thumbnail : '',
  };
}

class PermissionManager {
  constructor({
    privateMode = false,
    store = null,
    ownerResolver = () => null,
    prompt = null,
    promptTimeoutMs = DEFAULT_PROMPT_TIMEOUT_MS,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
    now = () => Date.now(),
    idFactory = () => require('node:crypto').randomUUID(),
    onState = () => {},
    desktopCapturer = null,
    sourcePicker = null,
  } = {}) {
    this.privateMode = privateMode;
    this.store = store;
    this.ownerResolver = ownerResolver;
    this.prompt = prompt || ((request) => this.defaultPrompt(request));
    this.promptTimeoutMs = Math.max(1, Number.isFinite(Number(promptTimeoutMs)) ? Number(promptTimeoutMs) : DEFAULT_PROMPT_TIMEOUT_MS);
    this.setTimeout = setTimeoutFn;
    this.clearTimeout = clearTimeoutFn;
    this.now = now;
    this.idFactory = idFactory;
    this.onState = typeof onState === 'function' ? onState : () => {};
    this.desktopCapturer = desktopCapturer;
    this.sourcePicker = sourcePicker;
    this.decisions = new Map();
    this.defaults = new Map();
    this.pending = new Map();
    this.installedOn = null;
    this.lastResolution = null;
    this.pendingDisplay = new Map();
    this.revision = 0;
  }

  notify() {
    this.revision += 1;
    try { this.onState(this.listDecisions()); } catch { /* Permission reporting must never affect the decision path. */ }
  }

  install(targetSession) {
    if (!targetSession || this.installedOn === targetSession) return;
    this.installedOn = targetSession;
    targetSession.setPermissionCheckHandler?.((webContents, permission, requestingOrigin, details) => this.check({ webContents, permission, requestingOrigin, details }));
    targetSession.setPermissionRequestHandler?.((webContents, permission, callback, details) => {
      Promise.resolve(this.request({
        webContents,
        permission,
        requestingOrigin: details?.requestingOrigin || details?.securityOrigin || details?.requestingUrl,
        embeddingOrigin: details?.embeddingOrigin,
        details,
      }))
        .then((allowed) => callback(Boolean(allowed)))
        .catch(() => callback(false));
    });
    targetSession.setDisplayMediaRequestHandler?.((request, callback) => {
      this.handleDisplayMediaRequest(request).then((source) => {
        if (source) callback({ video: source });
        else callback();
      }).catch(() => callback());
    });
    targetSession.setDevicePermissionHandler?.(() => false);
    targetSession.setUSBProtectedClassesHandler?.(() => []);
  }

  resolveRequest({ permission, requestingOrigin, embeddingOrigin, details = {} } = {}) {
    if (!PERMISSION_ALLOWLIST.has(permission)) return null;
    const requesting = normalizeOrigin(requestingOrigin || details.requestingOrigin || details.securityOrigin || details.requestingUrl);
    const embedding = normalizeOrigin(embeddingOrigin || details.embeddingOrigin || requestingOrigin || details.requestingOrigin || details.securityOrigin || details.requestingUrl);
    if (!requesting || !embedding || requesting !== embedding) return null;
    if ((permission === 'geolocation' || permission === 'notifications') && !isSecureOrigin(requesting)) return null;
    if (!isMainFrame(details) && permission !== 'media' && permission !== 'fullscreen') return null;
    const capabilities = mediaCapabilities(permission, details);
    if (!capabilities) return null;
    return {
      permission,
      capability: capabilities.length === 1 ? capabilities[0] : capabilities.join('+'),
      capabilities,
      mediaTypes: permission === 'media' ? mediaTypes(details) : null,
      requestingOrigin: requesting,
      embeddingOrigin: embedding,
      details,
    };
  }

  currentOriginFor(pending) {
    const tab = pending?.owner?.tabs?.getTabByWebContents?.(pending.webContents);
    if (!tab) return null;
    const url = tab.url || pending.webContents?.getURL?.() || '';
    return normalizeOrigin(url);
  }

  ownerFor(webContents) {
    const owner = this.ownerResolver(webContents);
    if (!owner || owner.closed) return null;
    if (webContents && typeof owner.tabs?.ownsWebContents !== 'function') return null;
    if (webContents && !owner.tabs.ownsWebContents(webContents)) return null;
    return owner;
  }

  activeOwned({ webContents, details = {}, allowSubframes = false } = {}) {
    if (!allowSubframes && !isMainFrame(details)) return false;
    const owner = this.ownerFor(webContents);
    const tabs = owner?.tabs;
    if (!tabs || typeof tabs.isActiveWebContents !== 'function' || !tabs.isActiveWebContents(webContents)) return false;
    if (Object.hasOwn(details, 'activeTabId') && details.activeTabId !== tabs.activeTabId) return false;
    return true;
  }

  getDecision(origin, capability) {
    const memoryDecision = this.decisions.get(`${origin}|${capability}`);
    if (memoryDecision) return memoryDecision;
    const persisted = !this.privateMode ? this.store?.getPermission?.(origin, capability) : null;
    return persisted || null;
  }

  getDefault(capability) {
    const explicit = this.defaults.get(capability);
    if (explicit) return explicit;
    const key = SETTING_BY_CAPABILITY[capability] || capability;
    return this.store?.getSettings?.()?.sitePermissions?.[key] || 'ask';
  }

  evaluate(request, consumeOnce = false) {
    const decisions = [];
    for (const capability of request.capabilities) {
      decisions.push({
        capability,
        source: this.decisions.has(`${request.requestingOrigin}|${capability}`) ? 'memory' : 'default',
        value: this.getDecision(request.requestingOrigin, capability) || this.getDefault(capability),
      });
    }
    for (const decision of decisions) if (decision.value !== 'allow-always' && decision.value !== 'allow-once') return false;
    if (consumeOnce) {
      for (const { capability, value, source } of decisions) {
        if (value !== 'allow-once') continue;
        if (source === 'memory') this.decisions.delete(`${request.requestingOrigin}|${capability}`);
        else this.defaults.delete(capability);
        this.revision += 1;
      }
    }
    return true;
  }

  resolveFastPathPermission({ webContents, permission, requestingOrigin, details = {} } = {}) {
    if (permission === 'background-sync') return Boolean(this.ownerFor(webContents));
    if (permission === 'clipboard-sanitized-write' || permission === 'clipboard-read') {
      if (!this.activeOwned({ webContents, details, allowSubframes: true })) return false;
      if (permission === 'clipboard-read') {
        const requesting = normalizeOrigin(requestingOrigin || details?.requestingOrigin || details?.securityOrigin || details?.requestingUrl);
        if (requesting && this.getDecision(requesting, 'clipboardRead') === 'block') return false;
      }
      return true;
    }
    if (permission === 'storage-access' || permission === 'top-level-storage-access' || permission === 'persistent-storage' || permission === 'fullscreen') {
      return this.activeOwned({ webContents, details, allowSubframes: true });
    }
    return null;
  }

  check({ webContents, permission, requestingOrigin, embeddingOrigin, details = {} } = {}) {
    const fastDecision = this.resolveFastPathPermission({ webContents, permission, requestingOrigin, details });
    if (fastDecision !== null) return fastDecision;
    const request = this.resolveRequest({ permission, requestingOrigin, embeddingOrigin, details });
    if (!request) return false;
    if (!this.ownerFor(webContents)) return false;
    if (permission === 'display-capture' || permission === 'pointerLock' || permission === 'keyboardLock') {
      if (!this.activeOwned({ webContents, details }) || !hasUserGesture(details)) return false;
    }
    return this.evaluate(request, false);
  }

  async request({ webContents, permission, requestingOrigin, embeddingOrigin, details = {} } = {}) {
    const fastDecision = this.resolveFastPathPermission({ webContents, permission, requestingOrigin, details });
    if (fastDecision !== null) return fastDecision;
    const request = this.resolveRequest({ permission, requestingOrigin, embeddingOrigin, details });
    if (!request) return false;
    const owner = this.ownerFor(webContents);
    if (!owner) return false;
    if (permission === 'display-capture' || permission === 'pointerLock' || permission === 'keyboardLock') {
      if (!this.activeOwned({ webContents, details }) || !hasUserGesture(details)) return false;
    }
    for (const capability of request.capabilities) {
      const decision = this.getDecision(request.requestingOrigin, capability) || this.getDefault(capability);
      if (decision === 'block') return false;
    }
    if (this.evaluate(request, true)) return true;
    const promptId = String(this.idFactory());
    let decision = await new Promise((resolve) => {
      let settled = false;
      const finish = (value, reason) => {
        if (settled) return false;
        settled = true;
        if (pending.timer) this.clearTimeout(pending.timer);
        if (pending.destroyListener && typeof webContents?.removeListener === 'function') webContents.removeListener('destroyed', pending.destroyListener);
        if (pending.navigationListener && typeof webContents?.removeListener === 'function') {
          for (const event of ['did-start-navigation', 'did-navigate', 'did-navigate-in-page']) webContents.removeListener(event, pending.navigationListener);
        }
        this.pending.delete(promptId);
        this.lastResolution = { id: promptId, ownerId: owner.id || null, reason, decision: DECISIONS.has(value) ? value : 'block' };
        this.notify();
        resolve(DECISIONS.has(value) ? value : 'block');
        return true;
      };
      const pending = {
        ...request,
        id: promptId,
        owner,
        ownerId: owner.id || null,
        webContents,
        cancelled: false,
        deadlineAt: (() => {
          const value = this.now();
          const timestamp = value instanceof Date ? value.getTime() : Number(value);
          return (Number.isFinite(timestamp) ? timestamp : Date.now()) + this.promptTimeoutMs;
        })(),
        timer: null,
        destroyListener: null,
        navigationListener: null,
        resolve: (value = 'block', reason = 'cancelled') => {
          pending.cancelled = true;
          return finish(value, reason);
        },
      };
      this.pending.set(promptId, pending);
      this.notify();
      pending.timer = this.setTimeout(() => finish('block', 'timeout'), this.promptTimeoutMs);
      pending.destroyListener = () => finish('block', 'webcontents-destroyed');
      if (typeof webContents?.once === 'function') webContents.once('destroyed', pending.destroyListener);
      pending.navigationListener = (_event, url) => {
        const eventOrigin = normalizeOrigin(url);
        const currentOrigin = this.currentOriginFor(pending);
        if ((eventOrigin && eventOrigin !== pending.requestingOrigin) || (currentOrigin && currentOrigin !== pending.requestingOrigin)) finish('block', 'stale-origin');
      };
      if (typeof webContents?.on === 'function') {
        for (const event of ['did-start-navigation', 'did-navigate', 'did-navigate-in-page']) webContents.on(event, pending.navigationListener);
      }
      if (webContents?.isDestroyed?.()) finish('block', 'webcontents-already-destroyed');
      Promise.resolve()
        .then(() => this.prompt({ id: promptId, ...request, ownerId: owner.id || null, webContents, privateMode: this.privateMode }))
        .then((promptDecision) => {
          if (promptDecision !== undefined) finish(promptDecision, DECISIONS.has(promptDecision) ? 'prompt' : 'prompt-invalid');
        })
        .catch(() => finish('block', 'prompt-error'));
    });
    if (!DECISIONS.has(decision)) return false;
    if (this.privateMode && decision === 'allow-always') decision = 'block';
    if (decision === 'allow-always' && !this.privateMode && request.capabilities.every((capability) => ALWAYS_ALLOWED.has(capability) && !NEVER_PERSISTED.has(capability))) {
      for (const capability of request.capabilities) this.store?.setPermission?.(request.requestingOrigin, capability, decision);
      this.notify();
    }
    return decision === 'allow-once' || decision === 'allow-always';
  }

  defaultPrompt(request) {
    const owner = this.ownerFor(request.webContents);
    const overlay = owner?.overlay || owner?.overlayController;
    if (!overlay?.show) return 'block';
    const labels = { microphone: 'Microphone', camera: 'Camera', geolocation: 'Location', notifications: 'Notifications' };
    let capabilities = '';
    let canAlwaysAllow = !this.privateMode;
    for (let index = 0; index < request.capabilities.length; index += 1) {
      const capability = request.capabilities[index];
      if (index) capabilities += ' and ';
      capabilities += labels[capability] || capability;
      if (!ALWAYS_ALLOWED.has(capability) || NEVER_PERSISTED.has(capability)) canAlwaysAllow = false;
    }
    const options = [
      { label: 'Allow Once', action: 'permission-response', payload: { id: request.id, decision: 'allow-once' } },
    ];
    if (canAlwaysAllow) options.push({ label: 'Always Allow', action: 'permission-response', payload: { id: request.id, decision: 'allow-always' } });
    options.push({ label: 'Block', action: 'permission-response', payload: { id: request.id, decision: 'block' } });
    const result = overlay.show({
      surfaceType: 'permission',
      payload: {
        label: 'Permission request',
        title: `${capabilities} requested`,
        message: `${request.requestingOrigin} is requesting access to ${capabilities.toLocaleLowerCase()}.`,
        origin: request.requestingOrigin,
        capabilities: request.capabilities,
        options,
      },
    });
    return result ? undefined : 'block';
  }

  setDecision(originValue, capability, decision) {
    const origin = normalizeOrigin(originValue);
    if (!origin || typeof capability !== 'string' || !KNOWN_CAPABILITIES.has(capability) || !['allow-once', 'allow-always', 'block', 'ask'].includes(decision)) return false;
    if (decision === 'allow-always' && (!ALWAYS_ALLOWED.has(capability) || NEVER_PERSISTED.has(capability) || this.privateMode)) return false;
    if (decision === 'allow-always') {
      this.decisions.delete(`${origin}|${capability}`);
      this.store?.setPermission?.(origin, capability, decision);
    } else if (decision === 'ask') this.decisions.delete(`${origin}|${capability}`);
    else this.decisions.set(`${origin}|${capability}`, decision);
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

  settleDisplay(id, value = null) {
    const pending = this.pendingDisplay.get(id);
    if (!pending) return false;
    if (pending.timer) {
      try { this.clearTimeout(pending.timer); } catch { /* A closing session may already own the timer. */ }
    }
    if (pending.destroyListener && typeof pending.webContents?.removeListener === 'function') {
      pending.webContents.removeListener('destroyed', pending.destroyListener);
    }
    if (pending.navigationListener && typeof pending.webContents?.removeListener === 'function') {
      for (const event of ['did-start-navigation', 'did-navigate', 'did-navigate-in-page']) {
        pending.webContents.removeListener(event, pending.navigationListener);
      }
    }
    this.pendingDisplay.delete(id);
    pending.resolve(value);
    return true;
  }

  clearSession() {
    for (const pending of this.pending.values()) pending.resolve('block');
    for (const id of [...this.pendingDisplay.keys()]) this.settleDisplay(id, null);
    this.pending.clear();
    this.decisions.clear();
    this.defaults.clear();
    this.notify();
    return true;
  }

  clearOwner(ownerId) {
    let cleared = false;
    for (const pending of this.pending.values()) {
      if (pending.ownerId === ownerId) cleared = pending.resolve('block', 'owner-closed') || cleared;
    }
    for (const [id, pending] of this.pendingDisplay) {
      if (pending.ownerId !== ownerId) continue;
      cleared = this.settleDisplay(id, null) || cleared;
    }
    return cleared;
  }

  clearWebContents(webContents) {
    let cleared = false;
    for (const pending of this.pending.values()) {
      if (pending.webContents === webContents) cleared = pending.resolve('block', 'webcontents-destroyed') || cleared;
    }
    for (const [id, pending] of this.pendingDisplay) {
      if (pending.webContents !== webContents) continue;
      cleared = this.settleDisplay(id, null) || cleared;
    }
    return cleared;
  }

  getPendingState() {
    const result = [];
    for (const pending of this.pending.values()) {
      result.push({
        id: pending.id,
        ownerId: pending.ownerId,
        origin: pending.requestingOrigin,
        capability: pending.capability,
        capabilities: [...pending.capabilities],
        deadlineAt: pending.deadlineAt,
      });
    }
    return result;
  }

  listDecisions() {
    const origins = this.store?.listPermissions?.() || {};
    for (const [key, decision] of this.decisions) {
      const separator = key.indexOf('|');
      const origin = key.slice(0, separator);
      const capability = key.slice(separator + 1);
      origins[origin] ||= {};
      origins[origin][capability] = decision;
    }
    return { origins, pending: this.getPendingState() };
  }

  respond(id, decision, ownerId = null) {
    if (!DECISIONS.has(decision)) return false;
    const pending = this.pending.get(id);
    if (!pending) return false;
    if (ownerId !== null && pending.ownerId !== ownerId) return false;
    const currentOrigin = this.currentOriginFor(pending);
    if (currentOrigin && currentOrigin !== pending.requestingOrigin) {
      pending.resolve('block', 'stale-origin');
      return false;
    }
    return pending.resolve(decision, 'responded');
  }

  cancelDisplayCapture(id, ownerId = null) {
    const pending = this.pendingDisplay.get(id);
    if (!pending || (ownerId !== null && pending.ownerId !== ownerId)) return false;
    return this.settleDisplay(id, null);
  }

  async enumerateDisplaySources() {
    let capturer = this.desktopCapturer;
    if (!capturer) {
      try { capturer = require('electron').desktopCapturer; } catch { capturer = null; }
    }
    if (typeof capturer?.getSources !== 'function') return [];
    const sources = await capturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 320, height: 180 },
      fetchWindowIcons: false,
    });
    const result = [];
    if (!Array.isArray(sources)) return result;
    for (const source of sources) {
      if (!displaySourceId(source)) continue;
      result.push(source);
      if (result.length >= 32) break;
    }
    return result;
  }

  async chooseDisplaySource({ owner, webContents, origin, sources }) {
    if (typeof this.sourcePicker === 'function') {
      const selected = await this.sourcePicker({ owner, webContents, origin, sources: sources.map(displaySourcePayload), privateMode: this.privateMode });
      const selectedId = typeof selected === 'string' ? selected : selected?.id;
      for (const source of sources) if (displaySourceId(source) === selectedId) return source;
      return null;
    }
    const overlay = owner?.overlay || owner?.overlayController;
    if (!overlay?.show) return null;
    const requestId = String(this.idFactory());
    const payloadSources = [];
    for (const source of sources) {
      const payload = displaySourcePayload(source);
      if (payload.id) payloadSources.push(payload);
    }
    if (!payloadSources.length) return null;
    const selected = new Promise((resolve) => {
      const pending = {
        ownerId: owner.id || null,
        owner,
        webContents,
        origin,
        resolve,
        timer: null,
        destroyListener: null,
        navigationListener: null,
      };
      this.pendingDisplay.set(requestId, pending);
      pending.timer = this.setTimeout(() => this.settleDisplay(requestId, null), this.promptTimeoutMs);
      pending.destroyListener = () => this.settleDisplay(requestId, null);
      pending.navigationListener = (_event, url) => {
        const eventOrigin = normalizeOrigin(url);
        const currentOrigin = this.currentOriginFor(pending);
        if ((eventOrigin && eventOrigin !== origin) || (currentOrigin && currentOrigin !== origin)) this.settleDisplay(requestId, null);
      };
      if (typeof webContents?.once === 'function') webContents.once('destroyed', pending.destroyListener);
      if (typeof webContents?.on === 'function') {
        for (const event of ['did-start-navigation', 'did-navigate', 'did-navigate-in-page']) webContents.on(event, pending.navigationListener);
      }
    });
    const options = [];
    for (const source of payloadSources) options.push({ label: source.name, action: 'display-capture-source', payload: { id: requestId, sourceId: source.id } });
    const shown = overlay.show({
      surfaceType: 'sheet',
      payload: {
        label: 'Choose what to share',
        title: 'Choose a screen or window',
        message: `${origin} can share only the source you select.`,
        requestId,
        displaySources: payloadSources,
        options,
      },
    });
    if (!shown) {
      this.settleDisplay(requestId, null);
      return null;
    }
    const source = await selected;
    const sourceId = typeof source === 'string' ? source : source?.id;
    const currentOrigin = this.currentOriginFor({ owner, webContents });
    if (!sourceId || (currentOrigin && currentOrigin !== origin)) return null;
    for (const candidate of sources) if (displaySourceId(candidate) === sourceId) return candidate;
    return null;
  }

  async handleDisplayMediaRequest(request = {}) {
    const webContents = request.webContents || request.frame?.webContents;
    const details = {
      ...(request.details && typeof request.details === 'object' ? request.details : {}),
      isMainFrame: request.isMainFrame ?? request.details?.isMainFrame ?? true,
      userGesture: request.userGesture ?? request.details?.userGesture,
    };
    const requestingOrigin = request.requestingOrigin || request.securityOrigin || request.requestingUrl || request.details?.requestingOrigin;
    const owner = this.ownerFor(webContents);
    if (!owner || !this.activeOwned({ webContents, details }) || !hasUserGesture(details)) return null;
    const allowed = await this.request({
      webContents,
      permission: 'display-capture',
      requestingOrigin,
      embeddingOrigin: request.embeddingOrigin || requestingOrigin,
      details,
    });
    if (!allowed) return null;
    const origin = normalizeOrigin(requestingOrigin);
    if (!origin) return null;
    const sources = await this.enumerateDisplaySources();
    return this.chooseDisplaySource({ owner, webContents, origin, sources });
  }

  respondDisplayCapture(id, sourceId, ownerId = null) {
    const pending = this.pendingDisplay.get(id);
    if (!pending || typeof sourceId !== 'string' || (ownerId !== null && pending.ownerId !== ownerId)) return false;
    const currentOrigin = this.currentOriginFor(pending);
    if (currentOrigin && currentOrigin !== pending.origin) {
      pending.resolve(null);
      this.pendingDisplay.delete(id);
      return false;
    }
    return this.settleDisplay(id, sourceId);
  }

  setDefault(capability, decision) {
    if (typeof capability !== 'string' || !KNOWN_CAPABILITIES.has(capability) || !['ask', 'allow-once', 'allow-always', 'block'].includes(decision)) return false;
    if (decision === 'allow-always' && (!ALWAYS_ALLOWED.has(capability) || NEVER_PERSISTED.has(capability) || this.privateMode)) return false;
    this.defaults.set(capability, decision);
    this.notify();
    return true;
  }
}

module.exports = {
  NEVER_PERSISTED,
  PERMISSION_ALLOWLIST,
  PermissionManager,
  normalizeOrigin,
};
