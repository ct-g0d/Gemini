const path = require('node:path');
const crypto = require('node:crypto');
const {
  DOWNLOAD_STATES,
  DOWNLOAD_TRANSITIONS,
  canTransitionDownloadState,
  transitionDownloadState,
} = require('./store.js');

const ACTIVE_STATES = new Set(['starting', 'progressing', 'paused']);
const RETRYABLE_STATES = new Set(['failed', 'interrupted']);
const FINISHED_STATES = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
const TERMINAL_STATES = new Set(['completed', 'cancelled']);
const MAX_FILENAME_LENGTH = 255;
const MAX_NAME_ATTEMPTS = 10000;
const DEFAULT_CANCEL_TIMEOUT_MS = 10000;
const DEFAULT_ACTION_TIMEOUT_MS = 5000;
const DEFAULT_SPEED_SAMPLE_LIMIT = 5;

function safeFilename(value) {
  const raw = typeof value === 'string' ? value : 'download';
  const base = raw.split(/[\\/]/).pop() || 'download';
  const cleaned = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '');
  const parsed = path.parse(cleaned);
  let name = parsed.name || 'download';
  const extension = parsed.ext || '';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) name = `_${name}`;
  const availableNameLength = Math.max(1, MAX_FILENAME_LENGTH - extension.length);
  name = name.slice(0, availableNameLength).replace(/[. ]+$/g, '') || 'download';
  return `${name}${extension.slice(0, MAX_FILENAME_LENGTH - name.length)}`;
}

function nowValue(now) {
  const value = typeof now === 'function' ? now() : now;
  const date = value instanceof Date ? value : new Date(value === undefined || value === null ? Date.now() : value);
  return Number.isNaN(date.getTime()) ? new Date(0) : date;
}

function nowIso(now) {
  return nowValue(now).toISOString();
}

function httpUrl(value) {
  if (typeof value !== 'string' || value.length > 32768) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.href;
  } catch {
    return null;
  }
}

function sourceDomain(value) {
  if (typeof value !== 'string' || !value) return '';
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'blob:') {
      try { return new URL(parsed.pathname).hostname || ''; } catch { return ''; }
    }
    return parsed.hostname || '';
  } catch {
    return '';
  }
}

function persistableDownloadUrl(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (/^data:/i.test(trimmed)) {
    const comma = trimmed.indexOf(',');
    if (comma !== -1) return `${trimmed.slice(0, Math.min(comma, 255))},`;
  }
  return trimmed;
}

function finiteBytes(value, fallback = 0) {
  return Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : fallback;
}

function activeState(value) {
  if (value === 'paused') return 'paused';
  if (value === 'progressing') return 'progressing';
  if (value === 'starting') return 'starting';
  if (value === 'completed') return 'completed';
  if (value === 'cancelled') return 'cancelled';
  if (value === 'interrupted') return 'interrupted';
  if (value === 'failed') return 'failed';
  return null;
}

class DownloadManager {
  constructor({
    store = null,
    fsModule,
    pathModule = path,
    cryptoModule = crypto,
    downloadDirectory = '',
    shellModule = null,
    dialogModule = null,
    onState = () => {},
    cancelTimeoutMs = DEFAULT_CANCEL_TIMEOUT_MS,
    actionTimeoutMs = DEFAULT_ACTION_TIMEOUT_MS,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
    now = () => Date.now(),
    downloadStarter = null,
    settings = {},
  } = {}) {
    this.store = store;
    this.fs = fsModule || require('node:fs');
    this.path = pathModule;
    this.crypto = cryptoModule;
    this.downloadDirectory = downloadDirectory;
    this.shell = shellModule;
    this.dialog = dialogModule;
    this.onState = onState;
    this.cancelTimeoutMs = Math.max(1, Number(cancelTimeoutMs) || DEFAULT_CANCEL_TIMEOUT_MS);
    this.actionTimeoutMs = Math.max(1, Number(actionTimeoutMs) || DEFAULT_ACTION_TIMEOUT_MS);
    this.setTimeout = setTimeoutFn;
    this.clearTimeout = clearTimeoutFn;
    this.now = now;
    this.downloadStarter = downloadStarter;
    this.settingsOverride = settings && typeof settings === 'object' ? settings : {};
    this.active = new Map();
    this.privateRecords = new Map();
    this.runtime = new Map();
    this.pendingRetries = new Map();
    this.installedSessions = new WeakSet();
    this.reservedTargets = new Set();
    this.sessionStarted = false;
  }

  install(targetSession, { privateMode = false } = {}) {
    if (!targetSession || this.installedSessions.has(targetSession)) return;
    this.installedSessions.add(targetSession);
    targetSession.on?.('will-download', (_event, item, webContents) => this.handleWillDownload(item, {
      privateMode,
      webContents,
      sourceTabId: webContents?.id === undefined ? null : String(webContents.id),
    }));
  }

  directory() {
    const configured = this.store?.getSettings?.()?.downloads?.folder || this.settingsOverride.downloads?.folder;
    if (configured && configured !== 'os-downloads' && this.path.isAbsolute?.(configured)) {
      try {
        if (this.fs.statSync(configured).isDirectory()) return configured;
      } catch {
        // Fall back to the configured OS directory when a selected folder disappears.
      }
    }
    if (this.downloadDirectory) return this.downloadDirectory;
    try {
      const electronApp = require('electron').app;
      const downloads = electronApp?.getPath?.('downloads');
      if (downloads) return downloads;
    } catch {
      // Unit tests and non-Electron callers use the current working directory.
    }
    return process.cwd();
  }

  nextTarget(filename) {
    return this.reserveTarget(filename, this.directory());
  }

  reserveTarget(filename, directory) {
    const parsed = this.path.parse(filename);
    for (let suffix = 0; suffix < MAX_NAME_ATTEMPTS; suffix += 1) {
      const name = suffix === 0 ? filename : `${parsed.name} (${suffix})${parsed.ext}`;
      const candidate = this.path.join(directory, name);
      if (this.reservedTargets.has(candidate)) continue;
      if (typeof this.fs.openSync !== 'function') {
        if (this.fs.existsSync?.(candidate)) continue;
        this.reservedTargets.add(candidate);
        return candidate;
      }
      try {
        const descriptor = this.fs.openSync(candidate, 'wx');
        this.fs.closeSync(descriptor);
        this.reservedTargets.add(candidate);
        return candidate;
      } catch (error) {
        if (error?.code === 'EEXIST') continue;
        if (typeof this.fs.existsSync === 'function' && !this.fs.existsSync(candidate)) throw error;
      }
    }
    throw new Error('No safe download filename is available');
  }

  releaseTarget(targetPath, removeEmpty = false) {
    if (!targetPath) return;
    this.reservedTargets.delete(targetPath);
    if (!removeEmpty) return;
    try {
      if (this.fs.statSync(targetPath).size === 0) this.fs.unlinkSync(targetPath);
    } catch {
      // The download may already have removed the partial file.
    }
  }

  settings() {
    const stored = this.store?.getSettings?.() || {};
    return {
      ...stored,
      downloads: {
        ...(stored.downloads || {}),
        ...(this.settingsOverride.downloads || {}),
      },
    };
  }

  resolveDialog() {
    if (this.dialog) return this.dialog;
    try {
      this.dialog = require('electron').dialog;
    } catch {
      this.dialog = null;
    }
    return this.dialog;
  }

  resolveOwnerWindow(webContents) {
    try { return require('electron').BrowserWindow?.fromWebContents?.(webContents) || null; } catch { return null; }
  }

  chooseSavePath(item, suggestedPath, ownerWindow = null) {
    const dialog = this.resolveDialog();
    if (!dialog?.showSaveDialog) return Promise.resolve(null);
    const options = { title: 'Save download', defaultPath: suggestedPath, buttonLabel: 'Save' };
    return Promise.resolve(ownerWindow ? dialog.showSaveDialog(ownerWindow, options) : dialog.showSaveDialog(options))
      .then((result) => result?.canceled || !result?.filePath ? null : result.filePath);
  }

  persist(record) {
    if (!record?.privateMode) {
      try {
        this.store?.updateDownload?.(record);
      } catch {
        // Persistence must never throw into Electron's download event
        // handlers — that surfaces as a main-process error dialog after
        // the file has already finished downloading.
      }
    }
  }

  clearActionPending(record) {
    const pending = record?.actionPending;
    if (!pending) return false;
    if (pending.timer) this.clearTimeout(pending.timer);
    record.actionPending = null;
    return true;
  }

  failAction(record, message) {
    if (!record) return false;
    this.clearActionPending(record);
    record.errorMessage = message;
    this.persist(record);
    this.onState();
    return false;
  }

  transition(record, next, { retry = false, allowImplicitProgress = false } = {}) {
    if (!record) return false;
    if (canTransitionDownloadState(record.state, next, { retry })) {
      transitionDownloadState(record, next, { retry });
      return true;
    }
    if (allowImplicitProgress && record.state === 'starting' && next === 'completed') {
      transitionDownloadState(record, 'progressing');
      transitionDownloadState(record, next);
      return true;
    }
    return false;
  }

  confirmAction(record, state) {
    if (!record?.actionPending || (state && record.actionPending.expectedState !== state)) return false;
    record.errorMessage = null;
    this.clearActionPending(record);
    this.persist(record);
    this.onState();
    return true;
  }

  updateMetrics(record, runtime) {
    if (!runtime) return;
    const at = nowValue(this.now).getTime();
    const received = finiteBytes(record.receivedBytes);
    if (!Number.isFinite(at)) return;
    runtime.samples.push({ at, bytes: received });
    if (runtime.samples.length > DEFAULT_SPEED_SAMPLE_LIMIT) runtime.samples.shift();
    if (runtime.samples.length < 2 || record.totalBytes <= 0 || record.state === 'paused') {
      record.speedBytesPerSecond = null;
      record.etaSeconds = null;
      return;
    }
    let rateTotal = 0;
    let rateCount = 0;
    for (let index = 1; index < runtime.samples.length; index += 1) {
      const previous = runtime.samples[index - 1];
      const current = runtime.samples[index];
      const elapsed = current.at - previous.at;
      const bytes = current.bytes - previous.bytes;
      if (elapsed > 0 && bytes >= 0) {
        rateTotal += bytes / (elapsed / 1000);
        rateCount += 1;
      }
    }
    if (!rateCount || rateTotal <= 0) {
      record.speedBytesPerSecond = null;
      record.etaSeconds = null;
      return;
    }
    const speed = rateTotal / rateCount;
    record.speedBytesPerSecond = speed;
    record.etaSeconds = Math.max(0, (record.totalBytes - record.receivedBytes) / speed);
  }

  runtimeFor(record) {
    return record ? this.runtime.get(record.id) || null : null;
  }

  handleWillDownload(item, {
    privateMode = false,
    ownerId = null,
    sourceTabId = null,
    webContents = null,
    ownerWindow = null,
    previousAttemptId = null,
  } = {}) {
    if (!item) return null;
    this.sessionStarted = true;
    const url = httpUrl(item.getURL?.() || '');
    const filename = safeFilename(item.getFilename?.());
    let targetPath;
    try {
      targetPath = this.nextTarget(filename);
    } catch {
      try { item.cancel?.(); } catch { /* The item may already be terminal. */ }
      return null;
    }
    const retryKey = `${webContents?.id ?? ''}|${url || ''}`;
    const pendingRetry = this.pendingRetries.get(retryKey);
    if (pendingRetry) {
      previousAttemptId = pendingRetry.previousAttemptId;
      this.pendingRetries.delete(retryKey);
    }
    const timestamp = nowIso(this.now);
    const rawItemUrl = typeof item.getURL === 'function' ? item.getURL() : '';
    const record = {
      id: this.crypto.randomUUID(),
      url: url || persistableDownloadUrl(rawItemUrl),
      filename,
      targetPath,
      startedAt: timestamp,
      endedAt: null,
      receivedBytes: 0,
      totalBytes: finiteBytes(item.getTotalBytes?.()),
      state: 'starting',
      dangerCapability: 'unavailable',
      privateMode: Boolean(privateMode),
      ownerId,
      notificationOwnerId: ownerId,
      sourceTabId: sourceTabId || (webContents?.id === undefined ? null : String(webContents.id)),
      sourceDomain: sourceDomain(url || item.getURL?.()),
      previousAttemptId: typeof previousAttemptId === 'string' ? previousAttemptId : null,
      speedBytesPerSecond: null,
      etaSeconds: null,
      actionPending: null,
      errorMessage: null,
    };
    if (privateMode) this.privateRecords.set(record.id, record);
    else {
      try {
        this.store?.addDownload?.(record);
      } catch {
        // Never leak the reserved empty placeholder when persistence fails —
        // it would otherwise sit in the downloads folder as a 0-byte file
        // with no record for the UI to show.
        this.releaseTarget(targetPath, true);
        try { item.cancel?.(); } catch { /* The item may already be terminal. */ }
        return null;
      }
    }
    this.active.set(record.id, { item, record });
    this.runtime.set(record.id, { item, webContents, samples: [] });
    try { this.onState(); } catch { /* State fans out to renderers; never fail the download. */ }

    const finish = (state, message = null) => {
      try {
        const next = activeState(state) || 'failed';
        if (record.state !== next && !this.transition(record, next, { allowImplicitProgress: next === 'completed' })) {
          if (!this.transition(record, 'failed')) return false;
        }
        record.errorMessage = message;
        record.endedAt = nowIso(this.now);
        this.active.delete(record.id);
        this.clearActionPending(record);
        this.releaseTarget(record.targetPath, record.state !== 'completed');
        if (record.privateMode) {
          if (!RETRYABLE_STATES.has(record.state)) this.runtime.delete(record.id);
        } else if (this.settings().downloads?.removeCompleted === 'after-download' && record.state === 'completed') {
          try { this.store?.removeDownload?.(record.id); } catch { /* Best effort; record is already terminal. */ }
          this.runtime.delete(record.id);
        } else {
          this.persist(record);
          if (!RETRYABLE_STATES.has(record.state)) this.runtime.delete(record.id);
        }
      } finally {
        try { this.onState(); } catch { /* Never surface a dialog for a finished download. */ }
      }
      return true;
    };

    const failDownload = (message) => finish('failed', message);
    const setTarget = (selectedPath = targetPath) => {
      let finalPath = selectedPath;
      if (selectedPath !== targetPath) {
        if (typeof selectedPath !== 'string' || !this.path.isAbsolute?.(selectedPath)) return failDownload('The selected save location is invalid.');
        this.releaseTarget(targetPath, true);
        try {
          finalPath = this.reserveTarget(safeFilename(this.path.basename(selectedPath)), this.path.dirname(selectedPath));
        } catch {
          return failDownload('The selected save location is unavailable.');
        }
        record.targetPath = finalPath;
      }
      try {
        item.setSavePath?.(finalPath);
        return true;
      } catch {
        return failDownload('The download could not be saved.');
      }
    };

    item.on?.('updated', (_event, state) => {
      try {
        const previous = {
          receivedBytes: record.receivedBytes,
          totalBytes: record.totalBytes,
          state: record.state,
          speedBytesPerSecond: record.speedBytesPerSecond,
          etaSeconds: record.etaSeconds,
          action: record.actionPending?.action || null,
          expectedState: record.actionPending?.expectedState || null,
          errorMessage: record.errorMessage || null,
        };
        record.receivedBytes = finiteBytes(item.getReceivedBytes?.(), record.receivedBytes);
        record.totalBytes = finiteBytes(item.getTotalBytes?.(), record.totalBytes);
        const reported = activeState(state);
        const next = item.isPaused?.() ? 'paused' : reported;
        if (next && next !== record.state) {
          // Best effort: even when the state transition is rejected, the
          // byte counts below must still be persisted and fanned out, or the
          // progress ring stalls with an apparently frozen download.
          this.transition(record, next);
        }
        this.updateMetrics(record, this.runtimeFor(record));
        const confirmed = record.actionPending && record.actionPending.expectedState === record.state
          ? this.confirmAction(record, record.state)
          : false;
        if (confirmed) return;
        const changed = previous.receivedBytes !== record.receivedBytes
          || previous.totalBytes !== record.totalBytes
          || previous.state !== record.state
          || previous.speedBytesPerSecond !== record.speedBytesPerSecond
          || previous.etaSeconds !== record.etaSeconds
          || previous.action !== (record.actionPending?.action || null)
          || previous.expectedState !== (record.actionPending?.expectedState || null)
          || previous.errorMessage !== (record.errorMessage || null);
        if (!changed) return;
        this.persist(record);
        this.onState();
      } catch {
        // Progress events must never throw into Chromium — that is what
        // produced the error dialog mid-download.
      }
    });
    item.once?.('done', (_event, state) => {
      try {
        finish(state);
      } catch {
        try { this.onState(); } catch { /* Stay silent on completion. */ }
      }
    });

    const downloadSettings = this.settings().downloads || {};
    if (downloadSettings.askEveryTime) {
      try { item.pause?.(); } catch { /* The item may not support pausing before the dialog. */ }
      this.chooseSavePath(item, targetPath, ownerWindow || this.resolveOwnerWindow(webContents)).then((selectedPath) => {
        if (selectedPath) {
          if (setTarget(selectedPath)) {
            try { item.resume?.(); } catch { failDownload('The download could not be resumed.'); }
          }
          return;
        }
        try { item.cancel?.(); } catch { /* done or failure handler records the terminal result. */ }
        if (this.active.has(record.id)) finish('cancelled', 'The download was cancelled because no save location was selected.');
      }).catch(() => failDownload('The save dialog could not be opened.'));
    } else if (!setTarget(targetPath)) return record.id;
    return record.id;
  }

  recordFor(id, mode = 'normal') {
    const active = this.active.get(id)?.record;
    if (active && (mode === 'private') === Boolean(active.privateMode)) return active;
    if (mode === 'private') return this.privateRecords.get(id) || null;
    return this.store?.getDownload?.(id) || null;
  }

  summary(record) {
    if (!record) return null;
    return {
      id: record.id,
      url: record.url,
      filename: record.filename,
      sourceDomain: record.sourceDomain || sourceDomain(record.url),
      sourceTabId: record.sourceTabId || null,
      previousAttemptId: record.previousAttemptId || null,
      startedAt: record.startedAt,
      endedAt: record.endedAt,
      receivedBytes: record.receivedBytes,
      totalBytes: record.totalBytes,
      state: record.state,
      dangerCapability: 'unavailable',
      speedBytesPerSecond: Number.isFinite(record.speedBytesPerSecond) ? record.speedBytesPerSecond : null,
      etaSeconds: Number.isFinite(record.etaSeconds) ? record.etaSeconds : null,
      actionPending: record.actionPending ? { action: record.actionPending.action } : null,
      error: record.errorMessage || null,
    };
  }

  list(mode = 'normal') {
    const records = mode === 'private' ? [...this.privateRecords.values()] : this.store?.data?.downloads || [];
    const result = [];
    for (const record of records) result.push(this.summary(record));
    return result;
  }

  getActiveRecords(privateMode = false) {
    const result = [];
    for (const { record } of this.active.values()) {
      if (Boolean(record.privateMode) === Boolean(privateMode) && ACTIVE_STATES.has(record.state)) result.push(record);
    }
    return result;
  }

  getActivePrivateRecords() {
    return this.getActiveRecords(true);
  }

  rehomeOwner(closedOwnerId, nextOwnerId) {
    if (typeof closedOwnerId !== 'string' || typeof nextOwnerId !== 'string' || closedOwnerId === nextOwnerId) return false;
    let changed = false;
    for (const { record } of this.active.values()) {
      if (record.notificationOwnerId === closedOwnerId) {
        record.notificationOwnerId = nextOwnerId;
        changed = true;
      }
    }
    if (changed) this.onState();
    return changed;
  }

  async cancelAndWait({ privateMode = false } = {}) {
    const waiting = [];
    for (const { item, record } of [...this.active.values()]) {
      if (Boolean(record.privateMode) !== Boolean(privateMode) || !ACTIVE_STATES.has(record.state)) continue;
      waiting.push(new Promise((resolve) => {
        let settled = false;
        let timer = null;
        const cleanup = () => {
          if (timer) this.clearTimeout(timer);
          item.removeListener?.('done', onDone);
        };
        const finishWait = () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        };
        const finishRecord = (state, message) => {
          const current = this.active.get(record.id);
          if (!current) return;
          const next = activeState(state) || 'interrupted';
          if (record.state !== next) this.transition(record, next, { allowImplicitProgress: next === 'completed' });
          record.errorMessage = message;
          record.endedAt = nowIso(this.now);
          this.active.delete(record.id);
          this.clearActionPending(record);
          this.releaseTarget(record.targetPath, record.state !== 'completed');
          if (record.privateMode) this.runtime.delete(record.id);
          else this.persist(record);
          this.onState();
        };
        const interrupt = (message) => {
          if (settled) return;
          finishRecord('interrupted', message);
          finishWait();
        };
        const onDone = (_event, state) => {
          if (this.active.has(record.id)) finishRecord(state || 'cancelled', null);
          finishWait();
        };
        item.once?.('done', onDone);
        timer = this.setTimeout(() => interrupt('Download cancellation timed out; the download was interrupted.'), this.cancelTimeoutMs);
        try {
          const result = item.cancel?.();
          if (result === false) interrupt('The download could not be cancelled; it was interrupted.');
          else if (result && typeof result.then === 'function') result.catch(() => interrupt('The download could not be cancelled; it was interrupted.'));
        } catch {
          interrupt('The download could not be cancelled; it was interrupted.');
        }
      }));
    }
    await Promise.all(waiting);
    return true;
  }

  async cancelPrivateAndWait() {
    return this.cancelAndWait({ privateMode: true });
  }

  action({ id, action, mode = 'normal' } = {}) {
    if (!['pause', 'resume', 'cancel'].includes(action)) return false;
    const active = this.active.get(id);
    if (!active || (mode === 'private') !== Boolean(active.record.privateMode)) return false;
    const { item, record } = active;
    if (record.actionPending) return record.actionPending.action === action;
    const valid = action === 'pause'
      ? record.state === 'progressing' || record.state === 'starting'
      : action === 'resume'
        ? record.state === 'paused' && item.canResume?.() !== false
        : ACTIVE_STATES.has(record.state);
    if (!valid) return false;
    const method = item[action];
    if (typeof method !== 'function') return this.failAction(record, `The download does not support ${action}.`);
    const expectedState = action === 'pause' ? 'paused' : action === 'resume' ? 'progressing' : null;
    record.actionPending = { action, expectedState, timer: null };
    record.errorMessage = null;
    record.actionPending.timer = this.setTimeout(() => this.failAction(record, `The download did not confirm ${action}.`), this.actionTimeoutMs);
    try {
      if (record.state === 'starting' && (action === 'pause' || action === 'cancel')) this.transition(record, 'progressing');
      const result = method.call(item);
      if (result === false) return this.failAction(record, `The download rejected ${action}.`);
      if (expectedState && ((action === 'pause' && item.isPaused?.() === true) || (action === 'resume' && item.isPaused?.() === false))) {
        if (record.state !== expectedState) this.transition(record, expectedState);
        this.confirmAction(record, expectedState);
      }
      if (action === 'cancel' && result && typeof result.then === 'function') result.catch(() => this.failAction(record, 'The download rejected cancel.'));
    } catch {
      return this.failAction(record, `The download rejected ${action}.`);
    }
    return true;
  }

  retry({ id, mode = 'normal' } = {}) {
    const record = this.recordFor(id, mode);
    if (!record || !RETRYABLE_STATES.has(record.state) || !httpUrl(record.url)) return false;
    const runtime = this.runtimeFor(record);
    const webContents = runtime?.webContents;
    if (typeof this.downloadStarter === 'function') {
      let item;
      try {
        item = this.downloadStarter({
          url: record.url,
          filename: record.filename,
          previousAttemptId: record.id,
          privateMode: Boolean(record.privateMode),
          ownerId: record.notificationOwnerId || record.ownerId || null,
          sourceTabId: record.sourceTabId || null,
          webContents,
          record,
        });
      } catch {
        return false;
      }
      if (!item) return false;
      return this.handleWillDownload(item, {
        privateMode: Boolean(record.privateMode),
        ownerId: record.notificationOwnerId || record.ownerId || null,
        sourceTabId: record.sourceTabId || null,
        webContents,
        previousAttemptId: record.id,
      });
    }
    if (!webContents || typeof webContents.downloadURL !== 'function') return false;
    const key = `${webContents.id ?? ''}|${httpUrl(record.url)}`;
    this.pendingRetries.set(key, { previousAttemptId: record.id });
    try {
      webContents.downloadURL(record.url);
      return true;
    } catch {
      this.pendingRetries.delete(key);
      return false;
    }
  }

  open({ id, mode = 'normal' } = {}) {
    const record = this.recordFor(id, mode);
    if (!record || record.state !== 'completed' || !this.path.isAbsolute?.(record.targetPath)) return false;
    this.shell?.openPath?.(record.targetPath);
    return true;
  }

  show({ id, mode = 'normal' } = {}) {
    const record = this.recordFor(id, mode);
    if (!record || record.state !== 'completed' || !this.path.isAbsolute?.(record.targetPath)) return false;
    this.shell?.showItemInFolder?.(record.targetPath);
    return true;
  }

  removeRecord({ id, mode = 'normal' } = {}) {
    const record = this.recordFor(id, mode);
    if (!record || ACTIVE_STATES.has(record.state)) return false;
    const changed = mode === 'private' ? this.privateRecords.delete(id) : this.store?.removeDownload?.(id) || false;
    if (changed) {
      this.runtime.delete(id);
      this.onState();
    }
    return changed;
  }

  clearCompleted(mode = 'normal') {
    if (mode === 'private') {
      let changed = false;
      for (const [id, record] of this.privateRecords) if (record.state === 'completed') {
        this.privateRecords.delete(id);
        this.runtime.delete(id);
        changed = true;
      }
      if (changed) this.onState();
      return changed;
    }
    const changed = this.store?.clearCompletedDownloads?.() || false;
    if (changed) this.onState();
    return changed;
  }

  clearAll(mode = 'normal') {
    if (mode === 'private') {
      const changed = this.privateRecords.size > 0;
      this.privateRecords.clear();
      this.runtime.clear();
      if (changed) this.onState();
      return changed;
    }
    const changed = this.store?.clearDownloads?.() || false;
    if (changed) this.onState();
    return changed;
  }

  clearPrivate() {
    for (const [id, active] of this.active) {
      if (active.record.privateMode) {
        try { active.item.cancel?.(); } catch { /* Forced shutdown cleanup is best effort. */ }
        this.releaseTarget(active.record.targetPath, true);
        this.active.delete(id);
        this.runtime.delete(id);
      }
    }
    this.privateRecords.clear();
    this.onState();
  }
}

module.exports = {
  ACTIVE_STATES,
  DOWNLOAD_STATES,
  DOWNLOAD_TRANSITIONS,
  FINISHED_STATES,
  TERMINAL_STATES,
  DownloadManager,
  canTransitionDownloadState,
  safeFilename,
};
