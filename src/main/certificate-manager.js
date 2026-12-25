'use strict';

const CERT_MESSAGE_BY_ERROR = new Map([
  ['ERR_CERT_AUTHORITY_INVALID', 'The certificate authority for this site is not trusted'],
  ['ERR_CERT_COMMON_NAME_INVALID', 'The certificate name does not match the site address'],
  ['ERR_CERT_DATE_INVALID', 'The certificate has expired or is not yet valid'],
  ['ERR_CERT_REVOKED', 'The certificate has been revoked'],
  ['ERR_CERT_WEAK_SIGNATURE_ALGORITHM', 'The certificate uses a weak signature algorithm'],
  ['ERR_SSL_PINNED_KEY_NOT_IN_CERT_CHAIN', 'The certificate failed public-key pinning verification'],
]);
const describeCertError = (e) => {
  if (typeof e !== 'string' || !e) return 'Certificate verification failed';
  return CERT_MESSAGE_BY_ERROR.get(e) || CERT_MESSAGE_BY_ERROR.get(e.replace(/^net::/i, '')) || e;
};

function overrideKeyFor(url = '', certificate = null, owner = null) {
  let origin = '';
  try { origin = new URL(String(url || '')).origin; } catch { return ''; }
  const fp = typeof certificate?.fingerprint === 'string' ? certificate.fingerprint : '';
  return origin && fp ? `${owner?.privateMode ? 'private' : 'normal'}|${origin}|${fp}` : '';
}

class CertificateManager {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.pending = new Map();
    this.allowedOverrides = new Set();
    this.activeByOwner = new Map();
    this.queues = new Map();
    this.nextId = 1;
  }
  pendingCount() { return this.pending.size; }
  clearOverrides(privateMode) {
    if (typeof privateMode !== 'boolean') { this.allowedOverrides.clear(); return; }
    const prefix = `${privateMode ? 'private' : 'normal'}|`;
    for (const k of this.allowedOverrides) {
      if (k.startsWith(prefix)) this.allowedOverrides.delete(k);
    }
  }

  _attachCallback(entry, webContents, callback) {
    const item = { webContents, callback, onDestroy: null };
    item.onDestroy = () => this._detachCallback(entry.id, item);
    entry.callbacks.push(item);
    try { webContents?.once?.('destroyed', item.onDestroy); } catch {}
    return item;
  }

  _detachCallback(id, item) {
    const entry = this.pending.get(id);
    if (!entry) return false;
    const idx = entry.callbacks.indexOf(item);
    if (idx < 0) return false;
    entry.callbacks.splice(idx, 1);
    try { item.webContents?.removeListener?.('destroyed', item.onDestroy); } catch {}
    try { item.callback(false); } catch {}
    if (entry.callbacks.length === 0) {
      const wasActive = this.activeByOwner.get(entry.owner) === id;
      this.deny(id);
      if (wasActive && entry.owner && !entry.owner.closed) {
        try { entry.owner.overlay?.dismiss?.('sheet'); } catch {}
      }
    }
    return true;
  }

  _drainQueue(owner) {
    const q = this.queues.get(owner);
    while (q?.length) {
      const nextId = q.shift();
      const next = this.pending.get(nextId);
      if (!next) continue;
      if (next.overrideKey && this.allowedOverrides.has(next.overrideKey)) {
        this.decide(nextId, true);
        continue;
      }
      this.activeByOwner.set(owner, nextId);
      queueMicrotask(() => {
        if (!owner || owner.closed) { this.deny(nextId); return; }
        const live = this.pending.get(nextId);
        if (!live) {
          if (this.activeByOwner.get(owner) === nextId) {
            this.activeByOwner.delete(owner);
            this._drainQueue(owner);
          }
          return;
        }
        if (live.overrideKey && this.allowedOverrides.has(live.overrideKey)) {
          this.decide(nextId, true);
          return;
        }
        this._present(live);
      });
      break;
    }
    if (q && !q.length) this.queues.delete(owner);
  }

  _present(entry) {
    const { id, owner, webContents, url, error } = entry;
    if (!owner || owner.closed) { this.deny(id); return false; }
    this.activeByOwner.set(owner, id);
    let shown = null;
    try {
      shown = owner.overlay?.show?.({
        surfaceType: 'sheet', invokingWebContents: webContents,
        payload: {
          label: 'Security',
          title: 'Your connection is not private',
          message: `${describeCertError(error)}: ${url}. Proceeding may expose your account and browsing data.`,
          panelWidth: 460, panelHeight: 260,
          options: [
            { label: 'Back to safety', action: 'cert-deny', payload: { id } },
            { label: 'Proceed anyway (unsafe)', action: 'cert-allow', payload: { id } },
          ],
        },
      });
    } catch {}
    if (shown) return true;
    this.deny(id);
    return false;
  }

  handleError({ event, webContents, url = '', error = '', certificate = null, callback, owner } = {}) {
    try { event?.preventDefault?.(); } catch {}
    if (typeof callback !== 'function') return null;
    if (!owner || owner.closed) { try { callback(false); } catch {} return null; }
    const overrideKey = overrideKeyFor(url, certificate, owner);
    if (overrideKey && this.allowedOverrides.has(overrideKey)) {
      try { callback(true); } catch {}
      return 'override';
    }
    if (overrideKey) {
      for (const existing of this.pending.values()) {
        if (existing.owner === owner && existing.overrideKey === overrideKey) {
          this._attachCallback(existing, webContents, callback);
          return existing.id;
        }
      }
    }
    const id = `cert-${this.nextId++}`;
    const entry = { id, owner, overrideKey, callbacks: [], webContents, url: String(url || ''), error, at: this.now() };
    this.pending.set(id, entry);
    this._attachCallback(entry, webContents, callback);
    if (this.activeByOwner.has(owner)) {
      const q = this.queues.get(owner) || [];
      q.push(id);
      this.queues.set(owner, q);
      return id;
    }
    return this._present(entry) ? id : null;
  }

  decide(id, allow) {
    const r = typeof id === 'string' ? this.pending.get(id) : null;
    if (!r) return false;
    this.pending.delete(id);
    const callbacks = r.callbacks.splice(0, r.callbacks.length);
    for (const item of callbacks) {
      try { item.webContents?.removeListener?.('destroyed', item.onDestroy); } catch {}
    }
    if (allow === true && r.overrideKey) this.allowedOverrides.add(r.overrideKey);
    for (const item of callbacks) { try { item.callback(allow === true); } catch {} }
    if (this.activeByOwner.get(r.owner) === id) {
      this.activeByOwner.delete(r.owner);
      this._drainQueue(r.owner);
    }
    return true;
  }
  allow(id) { return this.decide(id, true); }
  deny(id) { return this.decide(id, false); }
}

module.exports = { CERT_MESSAGE_BY_ERROR, CertificateManager, describeCertError };
