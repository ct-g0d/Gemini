const path = require('node:path');
const crypto = require('node:crypto');
const { DOWNLOAD_STATES, DOWNLOAD_TRANSITIONS, canTransitionDownloadState, transitionDownloadState } = require('./store.js');

const ACTIVE_STATES = new Set(['starting', 'progressing', 'paused']);
const RETRYABLE_STATES = new Set(['failed', 'interrupted']);
const FINISHED_STATES = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
const TERMINAL_STATES = new Set(['completed', 'cancelled']);

function safeFilename(value) {
  const base = (typeof value === 'string' ? value : 'download').split(/[\\/]/).pop() || 'download';
  const { name: raw, ext = '' } = path.parse(base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, ''));
  let name = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(raw || 'download') ? `_${raw}` : (raw || 'download');
  name = name.slice(0, Math.max(1, 255 - ext.length)).replace(/[. ]+$/g, '') || 'download';
  return `${name}${ext.slice(0, 255 - name.length)}`;
}
const nowValue = (now) => {
  const v = typeof now === 'function' ? now() : now;
  const d = v instanceof Date ? v : new Date(v == null ? Date.now() : v);
  return Number.isNaN(d.getTime()) ? new Date(0) : d;
};
const finiteBytes = (v, fb = 0) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : fb);
const activeState = (v) => (DOWNLOAD_STATES.has(v) ? v : null);
const httpUrl = (v) => { try { const u = typeof v === 'string' && v.length <= 32768 ? new URL(v.trim()) : null; return u && (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : null; } catch { return null; } };
const sourceDomain = (v) => {
  if (typeof v !== 'string' || !v) return '';
  try { const u = new URL(v); return u.protocol === 'blob:' ? (() => { try { return new URL(u.pathname).hostname || ''; } catch { return ''; } })() : (u.hostname || ''); } catch { return ''; }
};
const persistableDownloadUrl = (v) => {
  if (typeof v !== 'string') return '';
  const t = v.trim(), comma = /^data:/i.test(t) ? t.indexOf(',') : -1;
  return comma !== -1 ? `${t.slice(0, Math.min(comma, 255))},` : t;
};
const normalizeMode = (m) => (m === true || m === 'private' || m?.privateMode === true || m?.mode === 'private' ? 'private' : 'normal');
const normalizeIdArgs = (idOrOpts, modeOrPrivate = 'normal') => (
  idOrOpts && typeof idOrOpts === 'object'
    ? { id: idOrOpts.id, mode: normalizeMode(idOrOpts.mode ?? idOrOpts.privateMode ?? modeOrPrivate) }
    : { id: idOrOpts, mode: normalizeMode(modeOrPrivate) }
);

class DownloadManager {
  constructor({
    store = null, fsModule, pathModule = path, cryptoModule = crypto, downloadDirectory = '', shellModule = null,
    dialogModule = null, ownerResolver = null, onState = () => {}, cancelTimeoutMs = 10000, actionTimeoutMs = 5000,
    setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout, now = () => Date.now(), downloadStarter = null, settings = {},
  } = {}) {
    Object.assign(this, {
      store, fs: fsModule || require('node:fs'), path: pathModule, crypto: cryptoModule, downloadDirectory, shell: shellModule,
      dialog: dialogModule, ownerResolver: typeof ownerResolver === 'function' ? ownerResolver : null, onState, setTimeout: setTimeoutFn, clearTimeout: clearTimeoutFn, now, downloadStarter,
      cancelTimeoutMs: Math.max(1, Number(cancelTimeoutMs) || 10000), actionTimeoutMs: Math.max(1, Number(actionTimeoutMs) || 5000),
      settingsOverride: settings && typeof settings === 'object' ? settings : {}, active: new Map(), privateRecords: new Map(),
      runtime: new Map(), pendingRetries: new Map(), installedSessions: new WeakSet(), reservedTargets: new Set(), sessionStarted: false,
    });
  }

  install(targetSession, { privateMode = false } = {}) {
    if (!targetSession || this.installedSessions.has(targetSession)) return;
    this.installedSessions.add(targetSession);
    targetSession.on?.('will-download', (_e, item, webContents) => this.handleWillDownload(item, {
      privateMode, webContents, sourceTabId: webContents?.id === undefined ? null : String(webContents.id),
    }));
  }
  directory() {
    const cfg = this.store?.getSettings?.()?.downloads?.folder || this.settingsOverride.downloads?.folder;
    if (cfg && cfg !== 'os-downloads' && this.path.isAbsolute?.(cfg)) try { if (this.fs.statSync(cfg).isDirectory()) return cfg; } catch {}
    if (this.downloadDirectory) return this.downloadDirectory;
    try { const d = require('electron').app?.getPath?.('downloads'); if (d) return d; } catch {}
    return process.cwd();
  }
  nextTarget(filename) { return this.reserveTarget(filename, this.directory()); }
  reserveTarget(filename, directory) {
    const { name, ext } = this.path.parse(filename);
    for (let i = 0; i < 10000; i += 1) {
      const candidate = this.path.join(directory, i ? `${name} (${i})${ext}` : filename);
      if (this.reservedTargets.has(candidate)) continue;
      try {
        if (typeof this.fs.openSync === 'function') this.fs.closeSync(this.fs.openSync(candidate, 'wx'));
        else if (this.fs.existsSync?.(candidate)) continue;
        this.reservedTargets.add(candidate);
        return candidate;
      } catch (err) {
        if (err?.code === 'EEXIST') continue;
        if (typeof this.fs.existsSync === 'function' && !this.fs.existsSync(candidate)) throw err;
      }
    }
    throw new Error('No safe download filename is available');
  }
  releaseTarget(targetPath, removeEmpty = false) {
    if (!targetPath) return;
    this.reservedTargets.delete(targetPath);
    if (removeEmpty) try { if (this.fs.statSync(targetPath).size === 0) this.fs.unlinkSync(targetPath); } catch {}
  }
  settings() {
    const stored = this.store?.getSettings?.() || {};
    return { ...stored, downloads: { ...(stored.downloads || {}), ...(this.settingsOverride.downloads || {}) } };
  }
  resolveDialog() { if (!this.dialog) try { this.dialog = require('electron').dialog; } catch { this.dialog = null; } return this.dialog; }
  resolveOwnerWindow(wc) { try { return require('electron').BrowserWindow?.fromWebContents?.(wc) || null; } catch { return null; } }
  chooseSavePath(_item, defaultPath, ownerWindow = null, owner = null) {
    const dialog = this.resolveDialog();
    if (!dialog?.showSaveDialog) return Promise.resolve(null);
    const opts = { title: 'Save download', defaultPath, buttonLabel: 'Save' };
    owner?.beginNativeDialog?.();
    return Promise.resolve(ownerWindow ? dialog.showSaveDialog(ownerWindow, opts) : dialog.showSaveDialog(opts))
      .then((r) => (r?.canceled || !r?.filePath ? null : r.filePath))
      .finally(() => { owner?.endNativeDialog?.(); });
  }
  // Persistence must never throw into Electron download handlers.
  persist(record) { if (!record?.privateMode) try { this.store?.updateDownload?.(record); } catch {} }
  clearActionPending(r) {
    if (!r?.actionPending) return false;
    if (r.actionPending.timer) this.clearTimeout(r.actionPending.timer);
    r.actionPending = null;
    return true;
  }
  failAction(r, msg) { if (!r) return false; this.clearActionPending(r); r.errorMessage = msg; this.persist(r); this.onState(); return false; }
  confirmAction(r, state) { return Boolean(r?.actionPending && (!state || r.actionPending.expectedState === state)) && (this.failAction(r, null), true); }
  transition(record, next, { retry = false, allowImplicitProgress = false } = {}) {
    if (!record) return false;
    if (canTransitionDownloadState(record.state, next, { retry })) return transitionDownloadState(record, next, { retry });
    if (allowImplicitProgress && record.state === 'starting' && next === 'completed') {
      transitionDownloadState(record, 'progressing');
      return transitionDownloadState(record, next);
    }
    return false;
  }
  updateMetrics(record, runtime) {
    const at = runtime ? nowValue(this.now).getTime() : NaN;
    if (!Number.isFinite(at)) return;
    runtime.samples.push({ at, bytes: finiteBytes(record.receivedBytes) });
    if (runtime.samples.length > 5) runtime.samples.shift();
    let total = 0, count = 0;
    if (runtime.samples.length >= 2 && record.totalBytes > 0 && record.state !== 'paused') {
      for (let i = 1; i < runtime.samples.length; i += 1) {
        const dt = runtime.samples[i].at - runtime.samples[i - 1].at, db = runtime.samples[i].bytes - runtime.samples[i - 1].bytes;
        if (dt > 0 && db >= 0) { total += db / (dt / 1000); count += 1; }
      }
    }
    const speed = count && total > 0 ? total / count : null;
    record.speedBytesPerSecond = speed;
    record.etaSeconds = speed ? Math.max(0, (record.totalBytes - record.receivedBytes) / speed) : null;
  }
  runtimeFor(record) { return record ? this.runtime.get(record.id) || null : null; }

  finishRecord(record, state, message = null, { fallback = 'failed', requireActive = false, dropPrivateRuntime = false } = {}) {
    if (requireActive && !this.active.has(record.id)) return false;
    try {
      const next = activeState(state) || fallback;
      if (record.state !== next && !this.transition(record, next, { allowImplicitProgress: next === 'completed' }) && !requireActive && !this.transition(record, 'failed')) return false;
      Object.assign(record, { errorMessage: message, endedAt: nowValue(this.now).toISOString() });
      this.active.delete(record.id);
      this.clearActionPending(record);
      this.releaseTarget(record.targetPath, record.state !== 'completed' && !record._existedBefore);
      const autoDrop = !record.privateMode && record.state === 'completed' && this.settings().downloads?.removeCompleted === 'after-download';
      if (autoDrop) try { this.store?.removeDownload?.(record.id); } catch {}
      else this.persist(record);
      if (autoDrop || (dropPrivateRuntime && record.privateMode) || !RETRYABLE_STATES.has(record.state)) this.runtime.delete(record.id);
    } finally { try { this.onState(); } catch {} }
    return true;
  }

  handleWillDownload(item, { privateMode = false, ownerId = null, sourceTabId = null, webContents = null, ownerWindow = null, previousAttemptId = null } = {}) {
    if (!item) return null;
    this.sessionStarted = true;
    const rawUrl = typeof item.getURL === 'function' ? item.getURL() : '', url = httpUrl(rawUrl), filename = safeFilename(item.getFilename?.());
    let targetPath;
    try { targetPath = this.nextTarget(filename); } catch { try { item.cancel?.(); } catch {} return null; }
    const retryKey = `${webContents?.id ?? ''}|${url || ''}`, pendingRetry = this.pendingRetries.get(retryKey);
    if (pendingRetry) { previousAttemptId = pendingRetry.previousAttemptId; this.pendingRetries.delete(retryKey); }
    const record = {
      id: this.crypto.randomUUID(), url: url || persistableDownloadUrl(rawUrl), filename, targetPath, savePath: targetPath, startedAt: nowValue(this.now).toISOString(), endedAt: null,
      receivedBytes: 0, totalBytes: finiteBytes(item.getTotalBytes?.()), state: 'starting', dangerCapability: 'unavailable', privateMode: Boolean(privateMode),
      ownerId, notificationOwnerId: ownerId, sourceTabId: sourceTabId || (webContents?.id === undefined ? null : String(webContents.id)),
      sourceDomain: sourceDomain(url || rawUrl), previousAttemptId: typeof previousAttemptId === 'string' ? previousAttemptId : null,
      speedBytesPerSecond: null, etaSeconds: null, actionPending: null, errorMessage: null,
    };
    if (privateMode) this.privateRecords.set(record.id, record);
    else { try { this.store?.addDownload?.(record); } catch { this.releaseTarget(targetPath, true); try { item.cancel?.(); } catch {} return null; } }
    this.active.set(record.id, { item, record });
    this.runtime.set(record.id, { item, webContents, samples: [] });
    try { this.onState(); } catch {}

    const finish = (state, msg = null) => this.finishRecord(record, state, msg);
    const setTarget = (selected = targetPath, { explicit = false } = {}) => {
      if (selected !== targetPath) {
        if (typeof selected !== 'string' || !this.path.isAbsolute?.(selected)) return finish('failed', 'The selected save location is invalid.');
        this.releaseTarget(targetPath, true);
        if (explicit) {
          const dir = this.path.dirname(selected);
          const exactPath = this.path.join(dir, safeFilename(this.path.basename(selected)));
          try {
            if (typeof this.fs.statSync === 'function' && !this.fs.statSync(dir).isDirectory()) throw new Error('Not a directory');
            let existedBefore = false;
            if (exactPath !== targetPath) {
              if (typeof this.fs.existsSync === 'function') existedBefore = Boolean(this.fs.existsSync(exactPath));
              else if (typeof this.fs.statSync === 'function') { try { this.fs.statSync(exactPath); existedBefore = true; } catch {} }
            }
            record._existedBefore = existedBefore;
            this.reservedTargets.add(exactPath);
            record.targetPath = exactPath;
            record.savePath = exactPath;
            record.filename = this.path.basename(exactPath);
          } catch { return finish('failed', 'The selected save location is unavailable.'); }
        } else {
          try {
            record.targetPath = this.reserveTarget(safeFilename(this.path.basename(selected)), this.path.dirname(selected));
            record.savePath = record.targetPath;
          } catch { return finish('failed', 'The selected save location is unavailable.'); }
        }
        this.persist(record);
      }
      try { item.setSavePath?.(record.targetPath); return true; } catch { return finish('failed', 'The download could not be saved.'); }
    };

    item.on?.('updated', (_e, state) => {
      try {
        const snap = () => JSON.stringify([record.receivedBytes, record.totalBytes, record.state, record.speedBytesPerSecond, record.etaSeconds, record.actionPending?.action ?? null, record.actionPending?.expectedState ?? null, record.errorMessage ?? null]);
        const prev = snap();
        record.receivedBytes = finiteBytes(item.getReceivedBytes?.(), record.receivedBytes);
        record.totalBytes = finiteBytes(item.getTotalBytes?.(), record.totalBytes);
        const next = item.isPaused?.() ? 'paused' : activeState(state);
        if (next && next !== record.state) this.transition(record, next);
        this.updateMetrics(record, this.runtimeFor(record));
        if (!this.confirmAction(record, record.state) && snap() !== prev) { this.persist(record); this.onState(); }
      } catch {}
    });
    item.once?.('done', (_e, state) => { try { finish(state); } catch { try { this.onState(); } catch {} } });

    if (this.settings().downloads?.askEveryTime) {
      try { item.pause?.(); } catch {}
      const owner = this.ownerResolver?.(webContents) || null;
      this.chooseSavePath(item, targetPath, ownerWindow || owner?.browserWindow || this.resolveOwnerWindow(webContents), owner).then((selected) => {
        if (!this.active.has(record.id)) return;
        if (selected) { if (setTarget(selected, { explicit: true })) try { item.resume?.(); } catch { finish('failed', 'The download could not be resumed.'); } }
        else { try { item.cancel?.(); } catch {} if (this.active.has(record.id)) finish('cancelled', 'The download was cancelled because no save location was selected.'); }
      }).catch(() => { if (this.active.has(record.id)) finish('failed', 'The save dialog could not be opened.'); });
    } else setTarget(targetPath);
    return record.id;
  }

  recordFor(id, mode = 'normal') {
    const m = normalizeMode(mode);
    const a = this.active.get(id)?.record;
    return a && (m === 'private') === Boolean(a.privateMode) ? a : ((m === 'private' ? this.privateRecords.get(id) : this.store?.getDownload?.(id)) || null);
  }
  summary(r) {
    return r ? {
      id: r.id, url: r.url, filename: r.filename, sourceDomain: r.sourceDomain || sourceDomain(r.url), sourceTabId: r.sourceTabId || null,
      previousAttemptId: r.previousAttemptId || null, startedAt: r.startedAt, endedAt: r.endedAt, receivedBytes: r.receivedBytes,
      totalBytes: r.totalBytes, state: r.state, dangerCapability: 'unavailable',
      speedBytesPerSecond: Number.isFinite(r.speedBytesPerSecond) ? r.speedBytesPerSecond : null,
      etaSeconds: Number.isFinite(r.etaSeconds) ? r.etaSeconds : null,
      actionPending: r.actionPending ? { action: r.actionPending.action } : null, error: r.errorMessage || null,
    } : null;
  }
  list(mode = 'normal') { return (normalizeMode(mode) === 'private' ? [...this.privateRecords.values()] : this.store?.data?.downloads || []).map((r) => this.summary(r)); }
  getActiveRecords(privateMode = false) { const priv = normalizeMode(privateMode) === 'private'; return [...this.active.values()].map((e) => e.record).filter((r) => Boolean(r.privateMode) === priv && ACTIVE_STATES.has(r.state)); }
  getActivePrivateRecords() { return this.getActiveRecords(true); }
  rehomeOwner(closedOwnerId, nextOwnerId) {
    if (typeof closedOwnerId !== 'string' || typeof nextOwnerId !== 'string' || closedOwnerId === nextOwnerId) return false;
    let changed = false;
    for (const { record } of this.active.values()) if (record.notificationOwnerId === closedOwnerId) { record.notificationOwnerId = nextOwnerId; changed = true; }
    if (changed) this.onState();
    return changed;
  }

  async cancelAndWait(opts = {}) {
    const privateMode = normalizeMode(opts) === 'private';
    await Promise.all(this.getActiveRecords(privateMode).map((record) => new Promise((resolve) => {
      const { item } = this.active.get(record.id);
      let settled = false, timer = null;
      const settle = (state, msg) => {
        if (settled) return;
        settled = true;
        if (timer) this.clearTimeout(timer);
        item.removeListener?.('done', onDone);
        if (state) this.finishRecord(record, state, msg, { fallback: 'interrupted', requireActive: true, dropPrivateRuntime: true });
        resolve();
      };
      const onDone = (_e, state) => settle(this.active.has(record.id) ? (state || 'cancelled') : null, null);
      const fail = (m = 'The download could not be cancelled; it was interrupted.') => settle('interrupted', m);
      item.once?.('done', onDone);
      timer = this.setTimeout(() => fail('Download cancellation timed out; the download was interrupted.'), this.cancelTimeoutMs);
      try {
        const res = item.cancel?.();
        if (res === false) fail();
        else if (typeof res?.then === 'function') res.catch(() => fail());
      } catch { fail(); }
    })));
    return true;
  }
  async cancelPrivateAndWait() { return this.cancelAndWait({ privateMode: true }); }

  action(idOrOpts, actionArg, modeArg = 'normal') {
    const { id, action, mode } = (idOrOpts && typeof idOrOpts === 'object')
      ? { id: idOrOpts.id, action: idOrOpts.action, mode: normalizeMode(idOrOpts.mode ?? idOrOpts.privateMode ?? 'normal') }
      : { id: idOrOpts, action: actionArg, mode: normalizeMode(modeArg) };
    const active = ['pause', 'resume', 'cancel'].includes(action) ? this.active.get(id) : null;
    if (!active || (mode === 'private') !== Boolean(active.record.privateMode)) return false;
    const { item, record } = active;
    if (record.actionPending) return record.actionPending.action === action;
    const valid = { pause: record.state === 'progressing' || record.state === 'starting', resume: record.state === 'paused' && item.canResume?.() !== false, cancel: ACTIVE_STATES.has(record.state) }[action];
    if (!valid) return false;
    if (typeof item[action] !== 'function') return this.failAction(record, `The download does not support ${action}.`);
    const expectedState = action === 'pause' ? 'paused' : action === 'resume' ? 'progressing' : null;
    record.actionPending = { action, expectedState, timer: null };
    record.errorMessage = null;
    record.actionPending.timer = this.setTimeout(() => this.failAction(record, `The download did not confirm ${action}.`), this.actionTimeoutMs);
    try {
      if (record.state === 'starting' && action !== 'resume') this.transition(record, 'progressing');
      const res = item[action]();
      if (res === false) return this.failAction(record, `The download rejected ${action}.`);
      if (expectedState && item.isPaused?.() === (action === 'pause')) {
        if (record.state !== expectedState) this.transition(record, expectedState);
        this.confirmAction(record, expectedState);
      }
      if (action === 'cancel' && typeof res?.then === 'function') res.catch(() => this.failAction(record, 'The download rejected cancel.'));
    } catch { return this.failAction(record, `The download rejected ${action}.`); }
    return true;
  }

  retry(idOrOpts, modeArg = 'normal') {
    const { id, mode } = normalizeIdArgs(idOrOpts, modeArg);
    const record = this.recordFor(id, mode), url = record && RETRYABLE_STATES.has(record.state) && httpUrl(record.url);
    if (!url) return false;
    const webContents = this.runtimeFor(record)?.webContents;
    const ctx = { privateMode: Boolean(record.privateMode), ownerId: record.notificationOwnerId || record.ownerId || null, sourceTabId: record.sourceTabId || null, webContents, previousAttemptId: record.id };
    if (typeof this.downloadStarter === 'function') {
      try { const item = this.downloadStarter({ url: record.url, filename: record.filename, ...ctx, record }); return item ? this.handleWillDownload(item, ctx) : false; }
      catch { return false; }
    }
    if (typeof webContents?.downloadURL !== 'function') return false;
    const key = `${webContents.id ?? ''}|${url}`;
    this.pendingRetries.set(key, { previousAttemptId: record.id });
    try { webContents.downloadURL(record.url); return true; } catch { this.pendingRetries.delete(key); return false; }
  }

  shellAction(id, mode, method) {
    const record = this.recordFor(id, mode);
    const fp = record?.targetPath || record?.savePath;
    if (!record || record.state !== 'completed' || !this.path.isAbsolute?.(fp)) return false;
    this.shell?.[method]?.(fp);
    return true;
  }
  open(idOrOpts, modeArg = 'normal') { const { id, mode } = normalizeIdArgs(idOrOpts, modeArg); return this.shellAction(id, mode, 'openPath'); }
  show(idOrOpts, modeArg = 'normal') { const { id, mode } = normalizeIdArgs(idOrOpts, modeArg); return this.shellAction(id, mode, 'showItemInFolder'); }
  removeRecord(idOrOpts, modeArg = 'normal') {
    const { id, mode } = normalizeIdArgs(idOrOpts, modeArg);
    const record = this.recordFor(id, mode);
    if (!record || ACTIVE_STATES.has(record.state)) return false;
    const changed = mode === 'private' ? this.privateRecords.delete(id) : Boolean(this.store?.removeDownload?.(id));
    if (changed) { this.runtime.delete(id); this.onState(); }
    return changed;
  }
  clearRecords(mode, completedOnly) {
    const m = normalizeMode(mode);
    let changed = false;
    if (m === 'private') {
      for (const [id, r] of this.privateRecords) if (!completedOnly || r.state === 'completed') { this.privateRecords.delete(id); this.runtime.delete(id); changed = true; }
      if (!completedOnly) this.runtime.clear();
    } else changed = Boolean(completedOnly ? this.store?.clearCompletedDownloads?.() : this.store?.clearDownloads?.());
    if (changed) this.onState();
    return changed;
  }
  clearCompleted(mode = 'normal') { return this.clearRecords(mode, true); }
  clearAll(mode = 'normal') { return this.clearRecords(mode, false); }
  clearPrivate() {
    for (const [id, { item, record }] of this.active) if (record.privateMode) {
      try { item.cancel?.(); } catch {}
      this.releaseTarget(record.targetPath, !record._existedBefore);
      this.active.delete(id); this.runtime.delete(id);
    }
    this.privateRecords.clear(); this.onState();
  }
}

module.exports = { ACTIVE_STATES, DOWNLOAD_STATES, DOWNLOAD_TRANSITIONS, FINISHED_STATES, TERMINAL_STATES, DownloadManager, canTransitionDownloadState, safeFilename };
