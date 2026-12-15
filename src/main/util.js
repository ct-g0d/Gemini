'use strict';

function clone(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

function nowIso(now) {
  const value = typeof now === 'function' ? now() : now;
  const date = value instanceof Date ? value : new Date(value ?? Date.now());
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function finiteInt(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) && Number.isInteger(n) ? n : fallback;
}

function isHttpUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch { return false; }
}

function isFileUrl(value) {
  if (typeof value !== 'string' || !/^file:\/\//i.test(value)) return false;
  try { return new URL(value).protocol === 'file:'; } catch { return false; }
}

function normalizeHttpUrl(value) {
  if (typeof value !== 'string' || value.length > 8192) return null;
  try {
    const u = new URL(value.trim());
    return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : null;
  } catch { return null; }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeCall(target, method, ...args) {
  try {
    return typeof target?.[method] === 'function' ? target[method](...args) : undefined;
  } catch { return undefined; }
}

module.exports = {
  clone,
  nowIso,
  clamp,
  finiteInt,
  isHttpUrl,
  isFileUrl,
  normalizeHttpUrl,
  escapeHtml,
  safeCall,
};
