'use strict';

const clone = (v) => (v === null || v === undefined || typeof v !== 'object' ? v : (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v))));
const nowIso = (n) => { const v = typeof n === 'function' ? n() : n; const d = v instanceof Date ? v : new Date(v ?? Date.now()); return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString(); };
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const finiteInt = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) && Number.isInteger(n) ? n : fb; };
const isHttpUrl = (v) => { if (typeof v !== 'string' || !/^https?:\/\//i.test(v)) return false; try { const p = new URL(v).protocol; return p === 'http:' || p === 'https:'; } catch { return false; } };
const isFileUrl = (v) => { if (typeof v !== 'string' || !/^file:\/\//i.test(v)) return false; try { return new URL(v).protocol === 'file:'; } catch { return false; } };
const normalizeHttpUrl = (v) => { if (typeof v !== 'string' || v.length > 8192) return null; try { const u = new URL(v.trim()); return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : null; } catch { return null; } };
const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const safeCall = (t, m, ...a) => { try { return typeof t?.[m] === 'function' ? t[m](...a) : undefined; } catch { return undefined; } };

module.exports = { clone, nowIso, clamp, finiteInt, isHttpUrl, isFileUrl, normalizeHttpUrl, escapeHtml, safeCall };
