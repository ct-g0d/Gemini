(function () {
"use strict"; if ((window.gemini && window.gemini.isOverlay) || document.documentElement.classList.contains("overlay-document")) return;
const __cfg = { T3_SELECTORS: Object.freeze({ composerSurface: "#location-bar", composerBody: "#location-bar", composerEditor: "#omnibox-input",
conversationArea: "#main-area", composerOverlay: "#location-bar", composerStack: "#vertical-sidebar", sidebar: "#vertical-sidebar", sidebarInner: "#vertical-sidebar", }), T3PLUS: Object.freeze({
ownedAttr: "data-t3plus-owned", holidayAttr: "data-t3plus-holiday", holidayThemeAttr: "data-t3plus-holiday-theme",
holidayLightsAttr: "data-t3plus-holiday-lights", ambientSnowAttr: "data-t3plus-ambient-snow", bottomSnowAttr: "data-t3plus-bottom-snow", }), };
const HOLIDAY_THEME_META = Object.freeze({ off: { barOnly: false }, desk: { barOnly: true }, terminal: { barOnly: true },
"new-year": { barOnly: false }, "lunar-new-year": { barOnly: false }, easter: { barOnly: false },
"mid-autumn": { barOnly: false }, halloween: { barOnly: false }, thanksgiving: { barOnly: false }, christmas: { barOnly: false }, });
const isValidHolidayTheme = (id) => typeof id === "string" && Object.hasOwn(HOLIDAY_THEME_META, id);
const __exp = (function (T3PLUS, T3_SELECTORS) {
const clamp01 = (v) => Math.max(0, Math.min(1, v)); const smoothstep = (e0, e1, x) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
function mulberry32(seed) {
let a = seed | 0;
return () => {
a = (a + 1831565813) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}; }
function setupCanvas1x(canvas, width, height) {
const w = Math.max(1, Math.round(width)); const h = Math.max(1, Math.round(height)); if (canvas.width !== w) canvas.width = w;
if (canvas.height !== h) canvas.height = h; canvas.style.width = `${w}px`; canvas.style.height = `${h}px`; let ctx = null;
try {
ctx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
} catch { return null; }
if (!ctx) return null; ctx.setTransform(1, 0, 0, 1, 0, 0);
return ctx; }
function makeFixedCanvas(doc, className, attrName) {
const c = doc.createElement("canvas"); c.className = className; c.setAttribute("aria-hidden", "true"); c.setAttribute(T3PLUS.ownedAttr, ""); if (attrName) c.setAttribute(attrName, "true");
return c; }
function makeAccentEl(doc, className, accentId, svgHtml) {
const el = doc.createElement("span"); el.className = className; el.setAttribute("aria-hidden", "true"); el.setAttribute(T3PLUS.ownedAttr, "");
el.setAttribute("data-t3plus-holiday-accent", accentId); el.innerHTML = svgHtml; return el; }
function makeTopBanner(doc, accentId) {
const el = doc.createElement("div"); el.className = "t3plus-holiday-lights"; el.setAttribute("aria-hidden", "true"); el.setAttribute(T3PLUS.ownedAttr, "");
el.setAttribute("data-t3plus-holiday-accent", accentId); return el; }
function findBarStageRect(doc) {
const root = doc.documentElement; if (root.dataset.layout !== "vertical") return null;
if (root.dataset.sidebarHidden === "true" && !root.classList.contains("is-vertical-hover-expanded")) return null; const sb = doc.getElementById("vertical-sidebar");
if (!sb?.isConnected) return null; const r = sb.getBoundingClientRect?.(); if (!r || r.width < 120 || r.height < 80) return null;
return { left: r.left, right: r.right, top: r.bottom, bottom: r.bottom, width: r.width, height: 0, }; }
const TOP_SAFE_RIGHT_PX = 175;
function createBarStage(win, doc, className, stageHeight = 96, padX = 24, _fallbackTopCenter = false) {
const canvas = makeFixedCanvas(doc, `t3plus-holiday-burst ${className}`.trim(), T3PLUS.snowAttr); let ctx = null; let lastKey = ""; let rect = null; let hasBar = false;
let virtualW = 264; let ch = stageHeight; let barY = stageHeight; let lastSyncSec = -1;
function sync() {
if (!doc.body) return null; const r = findBarStageRect(doc);
if (!r) {
if (canvas.isConnected) canvas.style.display = "none"; rect = null; hasBar = false;
return null; }
if (!canvas.isConnected) doc.body.appendChild(canvas); canvas.style.display = "block"; rect = r; hasBar = true; const cssW = Math.round(r.width); const vBarW = Math.max(222, cssW); const scale = cssW / vBarW;
const cssH = Math.max(24, Math.round(stageHeight * scale)); const left = Math.round(r.left); const top = Math.round(r.bottom - cssH);
const dpr = Math.max(1, Math.min(2, Number(win.devicePixelRatio) || 2)); const key = `${left}:${top}:${cssW}:${cssH}:${vBarW}:${dpr}`;
if (key !== lastKey || !ctx) {
lastKey = key; virtualW = vBarW; ch = stageHeight; barY = stageHeight - 3; canvas.style.left = `${left}px`; canvas.style.top = `${top}px`; canvas.style.width = `${cssW}px`;
canvas.style.height = `${cssH}px`; const pw = Math.max(1, Math.round(cssW * dpr)); const ph = Math.max(1, Math.round(cssH * dpr)); if (canvas.width !== pw) canvas.width = pw;
if (canvas.height !== ph) canvas.height = ph;
try {
ctx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
} catch { ctx = null; }
if (ctx) ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0); }
return ctx ? { ctx, cw: virtualW, ch, barX: 0, barW: virtualW, barY, hasBar: true } : null; }
return { canvas, sync, get(timeSec) {
if (typeof timeSec === "number" && (lastSyncSec < 0 || Math.abs(timeSec - lastSyncSec) >= 0.45)) { lastSyncSec = timeSec; sync(); }
if (!ctx || !rect || canvas.style.display === "none") return null; return { ctx, cw: virtualW, ch, barX: 0, barW: virtualW, barY, hasBar };
}, destroy() { canvas.remove(); ctx = null; rect = null; hasBar = false; }, }; }
function buildNewYearBuntingSvg(width) {
const w = Math.max(320, Math.round(width)); const endX = Math.max(160, w - TOP_SAFE_RIGHT_PX); const swags = Math.max(2, Math.round(endX / 260)); const swagW = endX / swags;
const sag = 8.5; let wireA = `M 0 1`; let wireB = `M 0 3`;
for (let s = 0; s < swags; s += 1) {
const x0 = s * swagW; const x1 = (s + 1) * swagW; const mx = ((x0 + x1) * 0.5).toFixed(1); wireA += ` Q ${mx} ${(1 + sag * 2).toFixed(1)} ${x1.toFixed(1)} 1`;
wireB += ` Q ${mx} ${(3 + sag * 1.45).toFixed(1)} ${x1.toFixed(1)} 3`; }
const defs =
`<radialGradient id="t3plus-ny-pearl" cx="50%" cy="50%" r="50%">` +
`<stop offset="0%" stop-color="#fff4cc" stop-opacity="0.9"/>` +
`<stop offset="45%" stop-color="#f2c864" stop-opacity="0.34"/>` +
`<stop offset="100%" stop-color="#f2c864" stop-opacity="0"/>` +
`</radialGradient>`; const items = [];
for (let x = 28, idx = 0; x < endX - 20; x += 42, idx += 1) {
const s = Math.min(swags - 1, Math.floor(x / swagW)); const u = (x - s * swagW) / swagW; const y = 1 + 4 * sag * u * (1 - u); const dur = (3.4 + (idx % 4) * 0.75).toFixed(2);
const delay = (-((idx * 0.85) % 4.0)).toFixed(2);
if (idx % 3 === 1) {
const drop = 4.5 + (idx % 2) * 3.5;
items.push(
`<g class="t3plus-bulb" transform="translate(${x.toFixed(1)},${y.toFixed(1)})" style="--t3h-dur:${dur}s;--t3h-delay:${delay}s">` +
`<line x1="0" y1="0" x2="0" y2="${drop.toFixed(1)}" stroke="rgba(245,212,126,0.52)" stroke-width="0.65"/>` +
`<circle cx="0" cy="${(drop + 4.2).toFixed(1)}" r="8.5" fill="url(#t3plus-ny-pearl)" class="t3plus-bulb-halo"/>` +
`<path d="M0 ${drop.toFixed(1)}l1.1 3.1 3.1 1.1-3.1 1.1-1.1 3.1-1.1-3.1-3.1-1.1 3.1-1.1 1.1-3.1Z" fill="#ffeba6" class="t3plus-bulb-glass"/>` +
`</g>`, );
} else {
const beadY = y + (idx % 2 === 0 ? 1.5 : 3.2); const col = idx % 2 === 0 ? "#fff3cc" : "#f5cf6e";
items.push(
`<g class="t3plus-bulb" transform="translate(${x.toFixed(1)},${beadY.toFixed(1)})" style="--t3h-dur:${dur}s;--t3h-delay:${delay}s">` +
`<circle cx="0" cy="0" r="6.8" fill="url(#t3plus-ny-pearl)" class="t3plus-bulb-halo"/>` +
`<circle cx="0" cy="0" r="1.85" fill="${col}" class="t3plus-bulb-glass"/>` +
`</g>`, );
} }
return (
`<svg viewBox="0 0 ${w} 32" width="${w}" height="32" fill="none" aria-hidden="true">` +
`<defs>${defs}</defs>` +
`<path d="${wireA}" stroke="rgba(238, 200, 108, 0.45)" stroke-width="0.85" stroke-linecap="round"/>` +
`<path d="${wireB}" stroke="rgba(255, 232, 168, 0.24)" stroke-width="0.6" stroke-dasharray="2 3" stroke-linecap="round"/>` +
items.join("") +
`</svg>`
); }
const NY_CARD_SPRIG_SVG = `<svg viewBox="0 0 54 24" width="54" height="24" fill="none" aria-hidden="true">
<path d="M51 3.5C43 6.2 35 10.2 26 12.4" stroke="#e8c166" stroke-width="0.9" stroke-dasharray="2.4 2.4" stroke-linecap="round" opacity=".72"/>
<path d="M46 5.5l1.1 3.1 3.1 1.1-3.1 1.1-1.1 3.1-1.1-3.1-3.1-1.1 3.1-1.1 1.1-3.1Z" fill="#ffd970"/><path d="M36.5 8.5l.75 2.1 2.1.75-2.1.75-.75 2.1-.75-2.1-2.1-.75 2.1-.75.75-2.1Z" fill="#fff2cc"/>
<path d="M29.5 13l.55 1.5 1.5.55-1.5.55-.55 1.5-.55-1.5-1.5-.55 1.5-.55.55-1.5Z" fill="#e6be58"/></svg>`;
function getNextYearString() { const now = new Date(); return String(now.getMonth() === 0 && now.getDate() <= 3 ? now.getFullYear() : now.getFullYear() + 1); }
function drawNewYearBarDiorama(ctx, barX, barW, barY, timeSec, isDark) {
if (barW < 220) return; const lx = barX + 34; ctx.save(); ctx.translate(lx, barY); const gleam = ctx.createLinearGradient(0, 0, barW - 68, 0); gleam.addColorStop(0, "rgba(245, 206, 108, 0.48)");
gleam.addColorStop(0.5, "rgba(255, 238, 178, 0.14)"); gleam.addColorStop(1, "rgba(245, 206, 108, 0.48)"); ctx.strokeStyle = gleam; ctx.lineWidth = 1.25; ctx.beginPath();
ctx.moveTo(-24, 0.5); ctx.lineTo(barW - 44, 0.5); ctx.stroke(); ctx.fillStyle = isDark ? "#232d42" : "#2f3d58"; ctx.strokeStyle = "#e8be52"; ctx.lineWidth = 1.4; ctx.beginPath();
ctx.arc(-10, -10.5, 9.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.fillStyle = isDark ? "#fff8e4" : "#fffcf2"; ctx.beginPath(); ctx.arc(-10, -10.5, 7.2, 0, Math.PI * 2);
ctx.fill(); ctx.strokeStyle = "#2b364d"; ctx.lineWidth = 1.05; ctx.lineCap = "round"; const tick = Math.sin(timeSec * 2.2) * 0.08; ctx.beginPath();
ctx.moveTo(-10, -10.5); ctx.lineTo(-10.4, -14.6); ctx.moveTo(-10, -10.5); ctx.lineTo(-10 - Math.sin(0.22 - tick) * 5.6, -10.5 - Math.cos(0.22 - tick) * 5.6); ctx.stroke();
ctx.fillStyle = "#d99d24"; ctx.beginPath(); ctx.arc(-10, -10.5, 1.1, 0, Math.PI * 2); ctx.fill(); const clink = Math.sin(timeSec * 2.1) * 0.08;
const drawFlute = (fx, tilt) => {
ctx.save(); ctx.translate(fx, -0.5); ctx.rotate(tilt); ctx.strokeStyle = isDark ? "rgba(235, 244, 255, 0.85)" : "rgba(104, 122, 148, 0.85)"; ctx.lineWidth = 0.95; ctx.beginPath();
ctx.moveTo(-2.6, 0); ctx.lineTo(2.6, 0); ctx.moveTo(0, 0); ctx.lineTo(0, -6.5); ctx.stroke(); ctx.fillStyle = "rgba(255, 224, 128, 0.88)"; ctx.beginPath();
ctx.moveTo(-2.4, -13.2); ctx.lineTo(2.4, -13.2); ctx.quadraticCurveTo(2.1, -6.5, 0, -6.5); ctx.quadraticCurveTo(-2.1, -6.5, -2.4, -13.2); ctx.closePath(); ctx.fill();
ctx.beginPath(); ctx.moveTo(-2.8, -15.4); ctx.quadraticCurveTo(-2.4, -6.5, 0, -6.5); ctx.quadraticCurveTo(2.4, -6.5, 2.8, -15.4); ctx.stroke(); ctx.restore(); };
drawFlute(10, 0.14 + clink); drawFlute(21, -0.14 - clink); const sp = 0.55 + 0.45 * Math.sin(timeSec * 4.2); ctx.fillStyle = `rgba(255, 236, 152, ${sp.toFixed(2)})`; ctx.beginPath();
for (let i = 0; i < 8; i += 1) {
const a = (i * Math.PI) / 4; const rad = i % 2 === 0 ? 4.2 : 1.2; const px = 15.5 + Math.cos(a) * rad; const py = -19.5 + Math.sin(a) * rad; if (i === 0) ctx.moveTo(px, py);
else ctx.lineTo(px, py); }
ctx.closePath(); ctx.fill(); ctx.restore(); const rx = barX + barW - 44; ctx.save(); ctx.translate(rx, barY - 1);
ctx.fillStyle = isDark ? "rgba(255, 220, 120, 0.16)" : "rgba(226, 174, 48, 0.16)"; ctx.beginPath(); ctx.ellipse(0, -10, 26, 11, 0, 0, Math.PI * 2); ctx.fill();
ctx.fillStyle = isDark ? "rgba(28, 36, 54, 0.92)" : "rgba(38, 48, 70, 0.9)"; ctx.strokeStyle = "#f2c85b"; ctx.lineWidth = 1.1; ctx.beginPath(); ctx.roundRect?.(-21, -17, 42, 16, 4.5);
if (!ctx.roundRect) ctx.rect(-21, -17, 42, 16); ctx.fill(); ctx.stroke(); ctx.fillStyle = "#ffe596"; ctx.font = "700 10.5px system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
ctx.fillText(getNextYearString(), 0, -8.6);
for (let i = 0; i < 3; i += 1) {
const t = (timeSec * 0.85 + i * 0.34) % 1; ctx.fillStyle = `rgba(255, 238, 168, ${(1 - t).toFixed(2)})`; ctx.beginPath(); ctx.arc(-14 + i * 14, -18 - t * 10, 1.1, 0, Math.PI * 2); ctx.fill(); }
ctx.restore(); }
function createNewYearExperience({ win, doc }) {
const rand = mulberry32(2028); const buntingEl = makeTopBanner(doc, "ny-bunting"); const skyCanvas = makeFixedCanvas(doc, "t3plus-holiday-sky t3plus-ny-sky", T3PLUS.ambientSnowAttr);
const bottomCanvas = makeFixedCanvas(doc, "t3plus-floor-snow t3plus-ny-fizz", T3PLUS.bottomSnowAttr); const barStage = createBarStage(win, doc, "t3plus-ny-bar", 104, 34);
let skyCtx = null; let bottomCtx = null; let cardSprigEl = null; let vw = 0; let lastBuntingW = 0; const SKY_H = 290; const BOT_H = 56;
const confetti = []; const bubbles = []; const sendSparks = [];
const shells = []; const stars = []; const glitters = []; const flashes = []; const smokePuffs = [];
let nextShell = 90 + rand() * 90;
const WHITE_HOT = [255, 253, 245]; const WARM_EMBER = [255, 152, 58]; const GOLD_TAIL = [255, 212, 134]; const HUE_BUCKETS = 36;
let bloomSpritesDark = null; let bloomSpritesLight = null; let goldSpriteDark = null; let goldSpriteLight = null;
function hslToRgb(h, s, l) {
h = ((h % 360) + 360) % 360; const c = (1 - Math.abs(2 * l - 1)) * s; const x = c * (1 - Math.abs(((h / 60) % 2) - 1)); const m = l - c / 2;
let r = 0; let g = 0; let b = 0;
if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; } else if (h < 180) { g = c; b = x; } else if (h < 240) { g = x; b = c; } else if (h < 300) { r = x; b = c; } else { r = c; b = x; }
return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)]; }
const rgbStr = (rgb, a) => `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a.toFixed(3)})`;
const mixRgb = (a, b, t) => [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)];
function makeGlowSprite(rgb, dark) {
const c = doc.createElement("canvas"); c.width = 64; c.height = 64; const g = c.getContext?.("2d"); if (!g) return null;
const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
if (dark) { grad.addColorStop(0, "rgba(255,255,255,0.98)"); grad.addColorStop(0.11, rgbStr(mixRgb(WHITE_HOT, rgb, 0.45), 0.78)); grad.addColorStop(0.28, rgbStr(rgb, 0.34)); grad.addColorStop(0.55, rgbStr(rgb, 0.085)); grad.addColorStop(0.82, rgbStr(rgb, 0.015)); grad.addColorStop(1, rgbStr(rgb, 0)); }
else { grad.addColorStop(0, rgbStr(mixRgb(WHITE_HOT, rgb, 0.35), 0.96)); grad.addColorStop(0.16, rgbStr(rgb, 0.72)); grad.addColorStop(0.42, rgbStr(rgb, 0.24)); grad.addColorStop(0.75, rgbStr(rgb, 0.04)); grad.addColorStop(1, rgbStr(rgb, 0)); }
g.fillStyle = grad; g.fillRect(0, 0, 64, 64); return c; }
function ensureBloomSprites(isDark) {
if (isDark) { if (!bloomSpritesDark) { bloomSpritesDark = Array.from({ length: HUE_BUCKETS }, (_, i) => makeGlowSprite(hslToRgb(i * (360 / HUE_BUCKETS), 1, 0.6), true)); goldSpriteDark = makeGlowSprite(GOLD_TAIL, true); } return { list: bloomSpritesDark, gold: goldSpriteDark }; }
if (!bloomSpritesLight) { bloomSpritesLight = Array.from({ length: HUE_BUCKETS }, (_, i) => makeGlowSprite(hslToRgb(i * (360 / HUE_BUCKETS), 0.92, 0.46), false)); goldSpriteLight = makeGlowSprite([216, 152, 24], false); }
return { list: bloomSpritesLight, gold: goldSpriteLight }; }
const spriteForHue = (h, isDark) => ensureBloomSprites(isDark).list[Math.floor((((h % 360) + 360) % 360) / (360 / HUE_BUCKETS)) % HUE_BUCKETS] || null;
function pickBurstStyle() {
const modes = ["mixed", "rainbow", "random"]; const kinds = ["hanabi-chrysanthemum", "willow-rainbow", "peony-double"]; const baseHue = rand() * 360;
return { mode: modes[Math.floor(rand() * modes.length)], baseHue, secondaryHue: (baseHue + 115 + rand() * 130) % 360, pistilHue: (baseHue + 180 + (rand() - 0.5) * 70) % 360, kind: kinds[Math.floor(rand() * kinds.length)] }; }
function spawnSkyShell() {
if (vw < 320 || shells.length >= 1) return; const margin = Math.min(180, vw * 0.2); const tx = margin + rand() * Math.max(80, vw - margin * 2); const ty = 86 + rand() * 58; const sx = tx + (rand() - 0.5) * 70; const sy = SKY_H - 4;
shells.push({ sx, sy, x: sx, y: sy, tx, ty, t: 0, dur: 0.7 + rand() * 0.18, style: pickBurstStyle(), trail: [{ x: sx, y: sy }] }); }
function detonateShell(x, y, style, isDark) {
const { mode, baseHue, secondaryHue, pistilHue, kind } = style; const useRainbowOuter = mode === "rainbow" || (mode === "mixed" && rand() < 0.65); const useRainbowPistil = mode === "rainbow" || (mode === "mixed" && !useRainbowOuter);
const outerCount = kind === "willow-rainbow" ? 120 : 140; const baseSpeed = 215 + rand() * 40; const goldenAngle = Math.PI * (3 - Math.sqrt(5)); const lum = isDark ? 0.62 : 0.46; const flashColor = hslToRgb(baseHue, 0.94, lum);
flashes.push({ x, y, life: 0, max: 0.44, radius: 135, color: flashColor });
for (let s = 0; s < 5; s += 1) { const ang = rand() * Math.PI * 2; const dist = rand() * 26; smokePuffs.push({ x: x + Math.cos(ang) * dist, y: y + Math.sin(ang) * dist, vx: (rand() - 0.5) * 8, vy: -5 - rand() * 7, r: 24 + rand() * 22, grow: 15 + rand() * 12, life: 0, max: 2.6 + rand() * 1.1, color: hslToRgb((baseHue + s * 45) % 360, 0.7, lum) }); }
const tiltX = (rand() - 0.5) * 0.7; const tiltY = (rand() - 0.5) * 0.7; const cosX = Math.cos(tiltX); const sinX = Math.sin(tiltX); const cosY = Math.cos(tiltY); const sinY = Math.sin(tiltY);
for (let i = 0; i < outerCount; i += 1) {
const t = (i + 0.5) / outerCount; const phi = Math.acos(1 - 2 * t); const theta = goldenAngle * i + (rand() - 0.5) * 0.14;
const dx = Math.sin(phi) * Math.cos(theta); const dy = Math.cos(phi); const dz = Math.sin(phi) * Math.sin(theta);
const ry = dy * cosX - dz * sinX; const rz1 = dy * sinX + dz * cosX; const rx = dx * cosY + rz1 * sinY; const rz = -dx * sinY + rz1 * cosY;
const depthFactor = 0.6 + 0.4 * ((rz + 1) * 0.5); const spd = baseSpeed * (0.89 + rand() * 0.22);
const hue = useRainbowOuter ? (baseHue + ((theta % (Math.PI * 2)) / (Math.PI * 2)) * 360 + (phi / Math.PI) * 55) % 360 : (rand() < 0.68 ? baseHue : secondaryHue) + (rand() - 0.5) * 20;
const rgb = hslToRgb(hue, 0.98, lum); const endRgb = kind === "willow-rainbow" ? (isDark ? GOLD_TAIL : [214, 148, 22]) : hslToRgb((hue + (useRainbowOuter ? 42 : 18)) % 360, 0.96, lum);
stars.push({ x, y, vx: rx * spd, vy: ry * spd, depth: depthFactor, drag: kind === "willow-rainbow" ? 1.85 : 2.15 + rand() * 0.3, gravity: kind === "willow-rainbow" ? 56 : 44 + rand() * 12, life: 0, max: (kind === "willow-rainbow" ? 2.4 : 1.95) + rand() * 0.55, hue, rgb, endRgb, size: (0.95 + rand() * 0.65) * depthFactor, strobe: rand() < 0.42, strobePhase: rand() * 25, shedRate: kind === "willow-rainbow" ? 0.55 : 0.3, trail: [{ x, y }], maxTrail: kind === "willow-rainbow" ? 20 : 16 }); }
const pistilCount = kind === "peony-double" ? 44 : 34;
for (let i = 0; i < pistilCount; i += 1) {
const t = (i + 0.5) / pistilCount; const phi = Math.acos(1 - 2 * t); const theta = goldenAngle * i + (rand() - 0.5) * 0.18;
const spd = baseSpeed * (kind === "peony-double" ? 0.54 : 0.42) * (0.9 + rand() * 0.2);
const hue = useRainbowPistil ? (pistilHue + ((theta % (Math.PI * 2)) / (Math.PI * 2)) * 360) % 360 : pistilHue + (rand() - 0.5) * 16;
stars.push({ x, y, vx: Math.sin(phi) * Math.cos(theta) * spd, vy: Math.cos(phi) * spd, depth: 0.94, drag: 2.55, gravity: 34, life: 0, max: 1.25 + rand() * 0.35, hue, rgb: hslToRgb(hue, 0.98, isDark ? 0.72 : 0.48), endRgb: WHITE_HOT, size: 0.85 + rand() * 0.45, strobe: true, strobePhase: rand() * 25, shedRate: 0.14, trail: [{ x, y }], maxTrail: 10 }); } }
function initParticles(width) {
confetti.length = 0; const cols = ["#ffe28a", "#9ed0ff", "#ffabc8", "#ffffff", "#e6b84c"];
for (let i = 0; i < 22; i += 1) { confetti.push({ x: rand() * width, y: rand() * 190, vy: 14 + rand() * 18, vx: (rand() - 0.5) * 14, rot: rand() * 6.28,
vrot: (rand() - 0.5) * 4.5, flip: rand() * 6.28, w: 3.2 + rand() * 2.4, h: 1.5 + rand() * 1.1, col: cols[i % cols.length], }); }
bubbles.length = 0; for (let i = 0; i < 26; i += 1) { bubbles.push({ x: rand() * width, y: rand() * BOT_H, vy: -(12 + rand() * 22), r: 1.1 + rand() * 2.3, ph: rand() * 6.28, gold: i % 3 !== 0, });
} }
function syncDom() {
const nextW = Math.round(win.innerWidth || doc.documentElement.clientWidth || 0); if (nextW <= 0 || !doc.body) return; if (!buntingEl.isConnected) doc.body.appendChild(buntingEl);
if (Math.abs(nextW - lastBuntingW) >= 24) { lastBuntingW = nextW; buntingEl.innerHTML = buildNewYearBuntingSvg(nextW); }
if (!skyCanvas.isConnected) doc.body.appendChild(skyCanvas); if (!bottomCanvas.isConnected) doc.body.appendChild(bottomCanvas);
if (nextW !== vw || !skyCtx || !bottomCtx) { vw = nextW; skyCtx = setupCanvas1x(skyCanvas, vw, SKY_H); bottomCtx = setupCanvas1x(bottomCanvas, vw, BOT_H); initParticles(vw); }
barStage.sync(); const card = doc.querySelector(T3_SELECTORS.threadDetailsCard);
if (card) {
if (!cardSprigEl) cardSprigEl = makeAccentEl(doc, "t3plus-card-holly", "ny-sprig", NY_CARD_SPRIG_SVG); if (cardSprigEl.parentElement !== card) card.appendChild(cardSprigEl);
} else if (cardSprigEl?.isConnected) { cardSprigEl.remove(); } }
return { sync: syncDom, isActive: () => shells.length > 0 || stars.length > 0 || glitters.length > 0 || flashes.length > 0 || smokePuffs.length > 0 || sendSparks.length > 0, onType() {
const st = barStage.sync(); if (!st) return; const cols = ["#ffe28a", "#9ed0ff", "#ffabc8", "#ffffff"];
for (let i = 0; i < 4; i += 1) {
if (sendSparks.length >= 42) break; const ox = st.barX + rand() * st.barW;
sendSparks.push({ x: ox, y: st.barY - 2, px: ox, py: st.barY - 2, vx: (rand() - 0.5) * 44, vy: -(22 + rand() * 34), life: 0, max: 0.55 + rand() * 0.35, color: cols[Math.floor(rand() * cols.length)], r: 1.5 });
} }, onSend() {}, tick(timeSec, dt, isDark) {
if (dt > 0) { nextShell -= dt; if (nextShell <= 0) { spawnSkyShell(); nextShell = 285 + rand() * 30; } }
if (skyCtx && vw > 0) {
skyCtx.clearRect(0, 0, vw, SKY_H); const CONFETTI_H = 190;
for (const c of confetti) {
if (dt > 0) { c.y += c.vy * dt; c.x += (c.vx + Math.sin(timeSec * 2 + c.rot) * 10) * dt; c.rot += c.vrot * dt; c.flip += 4.2 * dt; }
if (c.y > CONFETTI_H + 6) { c.y = -6; c.x = rand() * vw; }
if (c.x < -8) c.x = vw + 6; else if (c.x > vw + 8) c.x = -6; const fade = smoothstep(0, 22, c.y) * (1 - smoothstep(CONFETTI_H * 0.58, CONFETTI_H, c.y)); if (fade <= 0.02) continue;
skyCtx.save(); skyCtx.translate(c.x, c.y); skyCtx.rotate(c.rot); skyCtx.scale(1, 0.25 + 0.75 * Math.abs(Math.cos(c.flip))); skyCtx.globalAlpha = fade * (isDark ? 0.78 : 0.72);
skyCtx.fillStyle = c.col; skyCtx.fillRect(-c.w * 0.5, -c.h * 0.5, c.w, c.h); skyCtx.restore(); }
if (shells.length > 0 || stars.length > 0 || glitters.length > 0 || flashes.length > 0 || smokePuffs.length > 0) {
if (dt > 0) {
for (let i = shells.length - 1; i >= 0; i -= 1) {
const s = shells[i]; s.t += dt; const u = clamp01(s.t / s.dur); const ease = 1 - Math.pow(1 - u, 2.35);
s.x = s.sx + (s.tx - s.sx) * ease + Math.sin(u * Math.PI) * 8; s.y = s.sy + (s.ty - s.sy) * ease;
s.trail.push({ x: s.x, y: s.y }); if (s.trail.length > 12) s.trail.shift();
if (rand() < 0.8 && glitters.length < 360) glitters.push({ x: s.x + (rand() - 0.5) * 3, y: s.y + (rand() - 0.5) * 3, vx: (rand() - 0.5) * 18, vy: 22 + rand() * 26, life: 0, max: 0.26 + rand() * 0.22, rgb: isDark ? GOLD_TAIL : [214, 148, 22], size: 0.85 });
if (u >= 1) { detonateShell(s.tx, s.ty, s.style, isDark); shells.splice(i, 1); } }
for (let i = flashes.length - 1; i >= 0; i -= 1) { flashes[i].life += dt; if (flashes[i].life >= flashes[i].max) flashes.splice(i, 1); }
for (let i = smokePuffs.length - 1; i >= 0; i -= 1) { const sm = smokePuffs[i]; sm.life += dt; if (sm.life >= sm.max) { smokePuffs.splice(i, 1); continue; } sm.x += sm.vx * dt; sm.y += sm.vy * dt; sm.r += sm.grow * dt; }
for (let i = stars.length - 1; i >= 0; i -= 1) {
const p = stars[i]; p.life += dt; if (p.life >= p.max) { stars.splice(i, 1); continue; }
const damp = Math.exp(-p.drag * dt); p.vx *= damp; p.vy = p.vy * damp + p.gravity * dt; p.x += p.vx * dt; p.y += p.vy * dt;
p.trail.push({ x: p.x, y: p.y }); if (p.trail.length > p.maxTrail) p.trail.shift();
if (p.life / p.max < 0.78 && rand() < p.shedRate * dt * 24 && glitters.length < 380) glitters.push({ x: p.x + (rand() - 0.5) * 2.5, y: p.y + (rand() - 0.5) * 2.5, vx: p.vx * 0.12 + (rand() - 0.5) * 16, vy: p.vy * 0.12 + (rand() - 0.5) * 16 + 10, life: 0, max: 0.24 + rand() * 0.3, rgb: rand() < 0.62 ? (isDark ? GOLD_TAIL : [214, 148, 22]) : p.rgb, size: 0.65 + rand() * 0.5 }); }
for (let i = glitters.length - 1; i >= 0; i -= 1) { const g = glitters[i]; g.life += dt; if (g.life >= g.max) { glitters.splice(i, 1); continue; } const damp = Math.exp(-3.4 * dt); g.vx *= damp; g.vy = g.vy * damp + 34 * dt; g.x += g.vx * dt; g.y += g.vy * dt; } }
for (const sm of smokePuffs) { const u = sm.life / sm.max; const a = Math.sin(u * Math.PI) * (isDark ? 0.055 : 0.03); if (a <= 0.004) continue; const g = skyCtx.createRadialGradient(sm.x, sm.y, 0, sm.x, sm.y, sm.r); g.addColorStop(0, rgbStr(sm.color, a)); g.addColorStop(1, rgbStr(sm.color, 0)); skyCtx.fillStyle = g; skyCtx.beginPath(); skyCtx.arc(sm.x, sm.y, sm.r, 0, Math.PI * 2); skyCtx.fill(); }
skyCtx.save(); if (isDark) skyCtx.globalCompositeOperation = "lighter";
for (const f of flashes) { const u = f.life / f.max; const intensity = Math.pow(1 - u, 2.2); const r = f.radius * (0.3 + 0.78 * u); const g = skyCtx.createRadialGradient(f.x, f.y, 0, f.x, f.y, r); g.addColorStop(0, rgbStr(isDark ? WHITE_HOT : f.color, intensity * (isDark ? 0.62 : 0.32))); g.addColorStop(0.28, rgbStr(f.color, intensity * (isDark ? 0.24 : 0.14))); g.addColorStop(1, rgbStr(f.color, 0)); skyCtx.fillStyle = g; skyCtx.beginPath(); skyCtx.arc(f.x, f.y, r, 0, Math.PI * 2); skyCtx.fill(); }
const { gold: goldSprite } = ensureBloomSprites(isDark);
for (const s of shells) {
if (s.trail.length > 1) { skyCtx.lineCap = "round"; for (let j = 1; j < s.trail.length; j += 1) { const frac = j / s.trail.length; skyCtx.strokeStyle = rgbStr(isDark ? GOLD_TAIL : [214, 148, 22], frac * 0.66); skyCtx.lineWidth = 0.6 + frac * 1.5; skyCtx.beginPath(); skyCtx.moveTo(s.trail[j - 1].x, s.trail[j - 1].y); skyCtx.lineTo(s.trail[j].x, s.trail[j].y); skyCtx.stroke(); } }
if (goldSprite) { skyCtx.globalAlpha = 0.92; skyCtx.drawImage(goldSprite, s.x - 10, s.y - 10, 20, 20); } }
for (const p of stars) {
const u = p.life / p.max; const fade = u < 0.08 ? (u / 0.08) : Math.pow(1 - (u - 0.08) / 0.92, 1.45);
const flicker = (p.strobe && u > 0.42) ? (0.38 + 0.62 * Math.pow(0.5 + 0.5 * Math.sin(timeSec * 34 + p.strobePhase), 2)) : 1;
const alpha = clamp01(fade * flicker * p.depth); if (alpha <= 0.015) continue;
const headRgb = u < 0.14 ? mixRgb(WHITE_HOT, p.rgb, u / 0.14) : u < 0.72 ? mixRgb(p.rgb, p.endRgb, (u - 0.14) / 0.58) : mixRgb(p.endRgb, WARM_EMBER, (u - 0.72) / 0.28);
const tr = p.trail;
if (tr.length > 1) { skyCtx.globalAlpha = 1; skyCtx.lineCap = "round"; const baseTail = isDark ? GOLD_TAIL : [214, 148, 22]; for (let j = 1; j < tr.length; j += 1) { const frac = j / (tr.length - 1); const tailRgb = mixRgb(baseTail, headRgb, Math.pow(frac, 0.85)); skyCtx.strokeStyle = rgbStr(tailRgb, alpha * Math.pow(frac, 1.65) * (isDark ? 0.8 : 0.74)); skyCtx.lineWidth = Math.max(0.4, p.size * (0.35 + frac * 1.1)); skyCtx.beginPath(); skyCtx.moveTo(tr[j - 1].x, tr[j - 1].y); skyCtx.lineTo(tr[j].x, tr[j].y); skyCtx.stroke(); } }
const sp = spriteForHue(p.hue, isDark); if (sp) { const bloomDia = p.size * (9.5 + (1 - u) * 5.0); skyCtx.globalAlpha = alpha * (isDark ? 0.88 : 0.78); skyCtx.drawImage(sp, p.x - bloomDia * 0.5, p.y - bloomDia * 0.5, bloomDia, bloomDia); } }
skyCtx.globalAlpha = 1;
for (const g of glitters) { const u = g.life / g.max; const a = Math.pow(1 - u, 1.7) * (0.5 + 0.5 * Math.sin(timeSec * 42 + g.x)); if (a <= 0.03) continue; skyCtx.fillStyle = rgbStr(g.rgb, a * (isDark ? 0.88 : 0.75)); skyCtx.beginPath(); skyCtx.arc(g.x, g.y, g.size, 0, Math.PI * 2); skyCtx.fill(); }
skyCtx.restore(); } }
const st = barStage.get(timeSec);
if (st) {
st.ctx.clearRect(0, 0, st.cw, st.ch); drawNewYearBarDiorama(st.ctx, st.barX, st.barW, st.barY, timeSec, isDark);
for (let i = sendSparks.length - 1; i >= 0; i -= 1) {
const p = sendSparks[i];
if (dt > 0) {
p.px = p.x; p.py = p.y; p.life += dt;
if (p.life >= p.max) { sendSparks.splice(i, 1); continue; }
p.vx *= Math.max(0, 1 - dt * 2.0); p.vy = p.vy * Math.max(0, 1 - dt * 1.6) + 38 * dt; p.x += p.vx * dt; p.y += p.vy * dt; }
st.ctx.save(); st.ctx.globalAlpha = clamp01(1 - p.life / p.max); st.ctx.strokeStyle = p.color; st.ctx.lineWidth = p.r; st.ctx.lineCap = "round"; st.ctx.beginPath();
st.ctx.moveTo(p.px, p.py); st.ctx.lineTo(p.x, p.y); st.ctx.stroke(); st.ctx.restore(); } }
if (bottomCtx && vw > 0) {
bottomCtx.clearRect(0, 0, vw, BOT_H); const rimGrad = bottomCtx.createLinearGradient(0, BOT_H - 12, 0, BOT_H); rimGrad.addColorStop(0, "rgba(255, 224, 130, 0)");
rimGrad.addColorStop(1, isDark ? "rgba(255, 220, 126, 0.16)" : "rgba(218, 174, 62, 0.16)"); bottomCtx.fillStyle = rimGrad; bottomCtx.fillRect(0, BOT_H - 12, vw, 12);
for (const b of bubbles) {
if (dt > 0) {
b.y += b.vy * dt; b.x += Math.sin(timeSec * 2.4 + b.ph) * 6 * dt;
if (b.y < -4) { b.y = BOT_H + 3; b.x = rand() * vw; } }
const alpha = smoothstep(0, 20, b.y) * (1 - smoothstep(BOT_H - 5, BOT_H + 3, b.y)) * 0.82; if (alpha <= 0.02) continue;
bottomCtx.save(); bottomCtx.globalAlpha = alpha; bottomCtx.strokeStyle = b.gold ? (isDark ? "#ffe494" : "#cc901c") : (isDark ? "#ffffff" : "#7ca0cc"); bottomCtx.lineWidth = 0.95;
bottomCtx.beginPath(); bottomCtx.arc(b.x, b.y, b.r, 0, Math.PI * 2); bottomCtx.stroke(); bottomCtx.fillStyle = "rgba(255, 250, 232, 0.42)"; bottomCtx.fill(); bottomCtx.restore(); }
} }, destroy() { buntingEl.remove(); skyCanvas.remove(); bottomCanvas.remove(); barStage.destroy(); cardSprigEl?.remove(); }, }; }
function buildLunarLanternsSvg(width) {
const w = Math.max(320, Math.round(width)); const endX = Math.max(160, w - TOP_SAFE_RIGHT_PX); const swags = Math.max(2, Math.round(endX / 240)); const swagW = endX / swags; const sag = 9; let wireD = `M 0 1`;
for (let s = 0; s < swags; s += 1) { const x0 = s * swagW; const x1 = (s + 1) * swagW; wireD += ` Q ${((x0 + x1) * 0.5).toFixed(1)} ${(1 + sag * 2).toFixed(1)} ${x1.toFixed(1)} 1`; }
const defs =
`<radialGradient id="t3plus-lny-glow" cx="50%" cy="50%" r="50%">` +
`<stop offset="0%" stop-color="#ff5a45" stop-opacity="0.68"/>` +
`<stop offset="50%" stop-color="#ff5a45" stop-opacity="0.22"/>` +
`<stop offset="100%" stop-color="#ff5a45" stop-opacity="0"/>` +
`</radialGradient>`; const lanterns = [];
for (let x = 44, idx = 0; x < endX - 24; x += 68, idx += 1) {
const s = Math.min(swags - 1, Math.floor(x / swagW)); const u = (x - s * swagW) / swagW; const y = 1 + 4 * sag * u * (1 - u); const dur = (4.6 + (idx % 3) * 1.0).toFixed(2);
const delay = (-((idx * 1.1) % 4.5)).toFixed(2);
if (idx % 2 === 1) {
lanterns.push(
`<g transform="translate(${x.toFixed(1)},${(y * 0.55).toFixed(1)}) scale(0.76)">` +
`<line x1="0" y1="0" x2="0" y2="3.2" stroke="#f5cb69" stroke-width="0.9"/>` +
`<g transform="translate(0,11.2) rotate(45)">` +
`<rect x="-6.2" y="-6.2" width="12.4" height="12.4" rx="1.2" fill="#c92222" stroke="#f5cb64" stroke-width="1.05"/>` +
`<rect x="-4.7" y="-4.7" width="9.4" height="9.4" rx="0.7" stroke="#f5cb64" stroke-width="0.45" opacity="0.68"/>` +
`</g>` +
`<text x="0" y="14.6" text-anchor="middle" font-size="9.5" font-weight="700" fill="#ffe28a" font-family="serif">福</text>` +
`<line x1="0" y1="19.6" x2="0" y2="24.2" stroke="#f5cb69" stroke-width="0.95" stroke-linecap="round"/>` +
`</g>`, );
} else {
lanterns.push(
`<g class="t3plus-bulb" transform="translate(${x.toFixed(1)},${(y * 0.6).toFixed(1)}) scale(0.84)" style="--t3h-dur:${dur}s;--t3h-delay:${delay}s">` +
`<circle cx="0" cy="6.6" r="12.5" fill="url(#t3plus-lny-glow)" class="t3plus-bulb-halo"/>` +
`<rect x="-2.4" y="0.4" width="4.8" height="1.5" rx="0.5" fill="#f3c65f"/>` +
`<ellipse cx="0" cy="6.2" rx="4.9" ry="4.6" fill="#d92626" class="t3plus-bulb-glass"/>` +
`<ellipse cx="0" cy="6.2" rx="2.3" ry="4.4" stroke="#ffd878" stroke-width="0.6" opacity="0.68"/>` +
`<rect x="-2.1" y="10.6" width="4.2" height="1.3" rx="0.5" fill="#f3c65f"/>` +
`<line x1="0" y1="11.9" x2="0" y2="16.2" stroke="#f5cb69" stroke-width="1.0" stroke-linecap="round"/>` +
`</g>`, );
} }
return (
`<svg viewBox="0 0 ${w} 36" width="${w}" height="36" fill="none" aria-hidden="true">` +
`<defs>${defs}</defs>` +
`<path d="${wireD}" stroke="rgba(218, 62, 54, 0.5)" stroke-width="1.15" stroke-linecap="round"/>` +
lanterns.join("") +
`</svg>`
); }
function drawImperialDragon(ctx, headX, headY, dir, timeSec, alpha, isDark, _waveFreq, waveAmp, phase) {
ctx.save(); ctx.globalAlpha = clamp01(alpha); ctx.translate(headX, headY); const SCALE = 0.62; ctx.scale(dir * SCALE, SCALE); const N = 40; const STEP = 5.4; const waveSpeed = 4.6; const spine = [];
for (let i = 0; i <= N; i += 1) {
const t = i / N; const x = -i * STEP; const env = 0.32 + 0.78 * Math.sin(t * Math.PI * 0.92 + 0.15);
const y = Math.sin(t * Math.PI * 2.55 - timeSec * waveSpeed + phase) * waveAmp * env; spine.push({ x, y, t }); }
const topEdge = []; const botEdge = []; const bellyEdge = [];
for (let i = 0; i <= N; i += 1) {
const p = spine[i]; const prev = spine[Math.max(0, i - 1)]; const next = spine[Math.min(N, i + 1)];
const dx = prev.x - next.x; // points toward head (+x)
const dy = prev.y - next.y; const len = Math.hypot(dx, dy) || 1; let nx = dy / len; let ny = -dx / len;
if (ny > 0) { nx = -nx; ny = -ny; }
const t = p.t;
const halfW = t < 0.1
? 4.6 + Math.sin((t / 0.1) * Math.PI * 0.5) * 3.1
: Math.max(0.95, 7.7 * Math.pow(1 - t, 0.72) * (1 + 0.08 * Math.sin(t * Math.PI))); const ang = Math.atan2(dy, dx);
topEdge.push({ x: p.x + nx * halfW, y: p.y + ny * halfW, nx, ny, halfW, ang }); botEdge.push({ x: p.x - nx * halfW, y: p.y - ny * halfW });
bellyEdge.push({ x: p.x - nx * (halfW * 0.34), y: p.y - ny * (halfW * 0.34) }); }
const drawAuspiciousCloud = (cx, cy, sc) => {
ctx.save(); ctx.translate(cx, cy); ctx.scale(sc, sc); ctx.fillStyle = isDark ? "rgba(255, 224, 148, 0.16)" : "rgba(218, 152, 54, 0.14)"; ctx.beginPath();
ctx.arc(-8, 2, 5.5, 0, Math.PI * 2); ctx.arc(0, -1, 7.2, 0, Math.PI * 2); ctx.arc(9, 2, 5.2, 0, Math.PI * 2); ctx.fill();
ctx.strokeStyle = isDark ? "rgba(255, 228, 156, 0.36)" : "rgba(196, 128, 28, 0.32)"; ctx.lineWidth = 0.85; ctx.beginPath(); ctx.arc(-11, 2.5, 3.2, Math.PI * 0.4, Math.PI * 1.8);
ctx.moveTo(-14, 5.5); ctx.quadraticCurveTo(0, 7.5, 16, 4.5); ctx.stroke(); ctx.restore(); }; drawAuspiciousCloud(spine[12].x, spine[12].y + 13, 0.92); drawAuspiciousCloud(spine[26].x, spine[26].y + 12, 0.78);
ctx.shadowColor = isDark ? "rgba(0, 0, 0, 0.44)" : "rgba(64, 18, 12, 0.2)"; ctx.shadowBlur = 3.5; ctx.shadowOffsetY = 1.6; ctx.fillStyle = isDark ? "#f7c954" : "#d9961c";
for (let i = 2; i < N - 2; i += 2) {
const e = topEdge[i]; const next = topEdge[Math.min(N, i + 2)]; const finLen = (1 - i / N) * 8.5 + 2.5; const flick = Math.sin(timeSec * 7.5 - i * 0.45) * 1.1; ctx.beginPath();
ctx.moveTo(e.x, e.y); ctx.quadraticCurveTo(e.x - 4.5, e.y - finLen * 0.85 + flick, e.x - 8.5 - finLen * 0.45, e.y - finLen * 0.65 + flick);
ctx.quadraticCurveTo(next.x - 1.5, next.y - finLen * 0.25, next.x, next.y); ctx.closePath(); ctx.fill(); }
const bodyGrad = ctx.createLinearGradient(0, -24, 0, 26); bodyGrad.addColorStop(0, "#eb3630"); bodyGrad.addColorStop(0.5, "#c41b22"); bodyGrad.addColorStop(1, "#821018");
ctx.beginPath(); ctx.moveTo(topEdge[0].x, topEdge[0].y); for (let i = 1; i <= N; i += 1) ctx.lineTo(topEdge[i].x, topEdge[i].y); for (let i = N; i >= 0; i -= 1) ctx.lineTo(botEdge[i].x, botEdge[i].y);
ctx.closePath(); ctx.fillStyle = bodyGrad; ctx.fill(); ctx.shadowColor = "transparent"; ctx.beginPath(); ctx.moveTo(bellyEdge[1].x, bellyEdge[1].y);
for (let i = 2; i <= N - 2; i += 1) ctx.lineTo(bellyEdge[i].x, bellyEdge[i].y); for (let i = N - 2; i >= 1; i -= 1) ctx.lineTo(botEdge[i].x, botEdge[i].y);
ctx.closePath(); ctx.fillStyle = "#ffe28c"; ctx.fill(); ctx.strokeStyle = "rgba(176, 102, 18, 0.48)"; ctx.lineWidth = 0.7;
for (let i = 2; i < N - 3; i += 1) { ctx.beginPath(); ctx.moveTo(bellyEdge[i].x, bellyEdge[i].y); ctx.lineTo(botEdge[i].x, botEdge[i].y); ctx.stroke(); }
ctx.strokeStyle = "rgba(255, 224, 126, 0.56)"; ctx.lineWidth = 0.75;
for (let i = 2; i < N - 4; i += 1) {
const p = spine[i]; const e = topEdge[i]; if (e.halfW < 2.2) continue;
const r = Math.min(3.1, e.halfW * 0.44); const sx = p.x + e.nx * (e.halfW * 0.25); const sy = p.y + e.ny * (e.halfW * 0.25); ctx.beginPath(); ctx.arc(sx, sy, r, e.ang - 1.15, e.ang + 1.15); ctx.stroke(); }
ctx.strokeStyle = "rgba(255, 226, 134, 0.72)"; ctx.lineWidth = 0.9; ctx.beginPath(); ctx.moveTo(topEdge[1].x, topEdge[1].y); for (let i = 2; i <= N - 1; i += 1) ctx.lineTo(topEdge[i].x, topEdge[i].y);
ctx.stroke();
const drawDragonLeg = (idx, phaseOff) => {
const b = botEdge[idx]; const stride = Math.sin(timeSec * 5.2 + phaseOff) * 2.2; const elbowX = b.x - 5.5; const elbowY = b.y + 6.5 + stride * 0.35; const wristX = elbowX + 6.2;
const wristY = elbowY + 4.2 + stride * 0.65; ctx.fillStyle = "#f7c954"; ctx.beginPath(); ctx.moveTo(elbowX, elbowY - 1);
ctx.quadraticCurveTo(elbowX - 7, elbowY - 2.5, elbowX - 10.5, elbowY + 0.5); ctx.quadraticCurveTo(elbowX - 6, elbowY + 3.2, elbowX - 1, elbowY + 2); ctx.closePath(); ctx.fill();
ctx.strokeStyle = "#b81a22"; ctx.lineWidth = 3.1; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.beginPath(); ctx.moveTo(b.x, b.y - 1.5); ctx.lineTo(elbowX, elbowY);
ctx.lineTo(wristX, wristY); ctx.stroke(); ctx.strokeStyle = "#ffe48f"; ctx.lineWidth = 1.1; ctx.beginPath();
ctx.moveTo(wristX, wristY); ctx.quadraticCurveTo(wristX + 2.8, wristY - 2.2, wristX + 5.0, wristY - 1.0);
ctx.moveTo(wristX, wristY); ctx.quadraticCurveTo(wristX + 3.4, wristY + 0.2, wristX + 5.2, wristY + 1.6);
ctx.moveTo(wristX, wristY); ctx.quadraticCurveTo(wristX + 1.8, wristY + 2.4, wristX + 3.4, wristY + 4.0);
ctx.moveTo(wristX, wristY); ctx.quadraticCurveTo(wristX - 2.2, wristY + 1.8, wristX - 3.6, wristY + 3.4); ctx.stroke(); };
drawDragonLeg(10, 0); drawDragonLeg(25, 2.3); const tail = spine[N]; const prevTail = spine[N - 2]; const tailAng = Math.atan2(tail.y - prevTail.y, tail.x - prevTail.x);
ctx.save(); ctx.translate(tail.x, tail.y); ctx.rotate(tailAng); const tf = Math.sin(timeSec * 6.8) * 2.4; ctx.fillStyle = "#e02c28"; ctx.beginPath(); ctx.moveTo(0, 0);
ctx.bezierCurveTo(7, -8 + tf * 0.4, 16, -9 + tf * 0.8, 25, -4 + tf); ctx.quadraticCurveTo(16, -1 + tf * 0.4, 27, 2.5 + tf);
ctx.bezierCurveTo(16, 8 + tf * 0.6, 8, 7 + tf * 0.3, 0, 0); ctx.closePath(); ctx.fill(); ctx.fillStyle = "#ffe07d"; ctx.beginPath(); ctx.moveTo(2, 0);
ctx.bezierCurveTo(8, -4.5 + tf * 0.3, 14, -4 + tf * 0.6, 20, -1 + tf * 0.8); ctx.bezierCurveTo(13, 3.5 + tf * 0.4, 8, 3.2 + tf * 0.3, 2, 0); ctx.closePath(); ctx.fill();
ctx.restore(); const h0 = spine[0]; const h2 = spine[2]; const headPitch = Math.max(-0.28, Math.min(0.28, Math.atan2(h0.y - h2.y, h0.x - h2.x) * 0.65)); ctx.save();
ctx.translate(h0.x, h0.y); ctx.rotate(headPitch); const mw = Math.sin(timeSec * 7.8) * 2.0; ctx.fillStyle = "#f2be44"; ctx.beginPath(); ctx.moveTo(-2, -6.5);
ctx.bezierCurveTo(-10, -15 + mw * 0.4, -18, -14 + mw * 0.7, -25, -9 + mw); ctx.quadraticCurveTo(-15, -6, -23, -1 + mw * 0.7); ctx.quadraticCurveTo(-14, 2, -21, 7 + mw * 0.5);
ctx.quadraticCurveTo(-10, 10, -1, 5.5); ctx.closePath(); ctx.fill(); ctx.strokeStyle = isDark ? "#ffe694" : "#d99416"; ctx.lineWidth = 1.65; ctx.lineCap = "round"; ctx.beginPath();
ctx.moveTo(-2.5, -7.2); ctx.bezierCurveTo(-7, -16, -15, -20.5, -24, -20); ctx.moveTo(-9, -15.2); ctx.lineTo(-8, -22.2); ctx.moveTo(-15.5, -18.8); ctx.lineTo(-16.5, -24.5);
ctx.moveTo(0.5, -7.5); ctx.bezierCurveTo(-2.5, -15, -8.5, -18.5, -15, -18.5); ctx.stroke(); ctx.fillStyle = "#a81720"; ctx.beginPath(); ctx.moveTo(-2, 3.2);
ctx.quadraticCurveTo(6, 3.5, 16.5, 6.2); ctx.quadraticCurveTo(12, 10.2, 2, 8.6); ctx.quadraticCurveTo(-3, 7.6, -4, 4.5); ctx.closePath(); ctx.fill(); ctx.fillStyle = "#f7c954";
ctx.beginPath(); ctx.moveTo(4, 8.2); ctx.quadraticCurveTo(-4, 12.5 + mw * 0.3, -13, 12 + mw * 0.6); ctx.quadraticCurveTo(-4, 9.2, 0, 6.5); ctx.closePath(); ctx.fill();
ctx.fillStyle = "#4d0b10"; ctx.beginPath(); ctx.moveTo(2, 1.8); ctx.lineTo(14.5, 2.2); ctx.lineTo(13.5, 5.6); ctx.lineTo(2, 4.4); ctx.closePath(); ctx.fill();
const headGrad = ctx.createLinearGradient(-5, -9, 20, 4); headGrad.addColorStop(0, "#ee3630"); headGrad.addColorStop(0.65, "#cf1e24"); headGrad.addColorStop(1, "#e5342c");
ctx.fillStyle = headGrad; ctx.beginPath(); ctx.moveTo(-6, -6.5);
ctx.bezierCurveTo(-1, -10.2, 4.5, -9.8, 7.5, -6.2); // fierce brow dome
ctx.bezierCurveTo(11, -5.8, 15.5, -6.6, 19.2, -5.2); // camel-curved snout bridge
ctx.bezierCurveTo(22.2, -4.0, 22.0, -0.4, 18.8, 1.4); // flared upturned nostril & upper lip
ctx.quadraticCurveTo(13, 2.2, 7, 1.4); // upper jaw edge
ctx.lineTo(-3, 3.4); ctx.closePath(); ctx.fill(); ctx.strokeStyle = "#ffd86b"; ctx.lineWidth = 0.85; ctx.stroke(); ctx.strokeStyle = "#ffe58f"; ctx.lineWidth = 1.05;
ctx.beginPath(); ctx.arc(17.8, -2.5, 1.65, 0.3, Math.PI * 1.8); ctx.moveTo(0.2, -6.4); ctx.quadraticCurveTo(4.2, -9.2, 8.2, -6.0); ctx.stroke(); ctx.fillStyle = "#fffdf2";
ctx.beginPath(); ctx.moveTo(15.0, 1.4); ctx.lineTo(16.2, 4.6); ctx.lineTo(13.6, 1.8); ctx.closePath();
ctx.moveTo(10.8, 1.6); ctx.lineTo(11.6, 3.8); ctx.lineTo(9.8, 1.7); ctx.closePath(); ctx.moveTo(13.4, 5.5); ctx.lineTo(14.2, 3.4); ctx.lineTo(12.2, 5.2); ctx.closePath();
ctx.fill(); ctx.fillStyle = "#fff4a8"; ctx.beginPath(); ctx.ellipse(4.4, -4.6, 2.5, 1.45, -0.18, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#260b06"; ctx.beginPath();
ctx.ellipse(4.9, -4.6, 0.75, 1.25, 0, 0, Math.PI * 2); ctx.fill(); const w1 = Math.sin(timeSec * 6.8) * 3.8; const w2 = Math.cos(timeSec * 6.2) * 3.4; ctx.strokeStyle = "#ffe694";
ctx.lineWidth = 1.15; ctx.lineCap = "round"; ctx.beginPath(); ctx.moveTo(17.5, -3.5); ctx.bezierCurveTo(23.5, -8.5, 14, -17 + w1 * 0.4, -4, -14 - w1 * 0.5);
ctx.bezierCurveTo(-14, -12 + w1 * 0.5, -22, -16 + w1, -30, -13 + w1 * 0.6); ctx.moveTo(16.8, -0.5); ctx.bezierCurveTo(22.5, 4.5, 12, 13 - w2 * 0.4, -6, 11 + w2 * 0.5);
ctx.bezierCurveTo(-16, 10 - w2 * 0.4, -24, 14 + w2 * 0.8, -32, 11 + w2 * 0.5); ctx.stroke(); ctx.restore(); const pearlX = 44; const pearlY = Math.sin(timeSec * 3.4 + phase) * 5.5;
const pearlHalo = ctx.createRadialGradient(pearlX, pearlY, 1, pearlX, pearlY, 17); pearlHalo.addColorStop(0, "rgba(255, 240, 168, 0.85)");
pearlHalo.addColorStop(0.42, "rgba(255, 178, 66, 0.3)"); pearlHalo.addColorStop(1, "rgba(255, 140, 44, 0)"); ctx.fillStyle = pearlHalo; ctx.beginPath();
ctx.arc(pearlX, pearlY, 17, 0, Math.PI * 2); ctx.fill(); const pf = Math.sin(timeSec * 9.5) * 1.6; ctx.fillStyle = "#ff8c38"; ctx.beginPath(); ctx.moveTo(pearlX - 4.5, pearlY - 1);
ctx.quadraticCurveTo(pearlX - 6.5, pearlY - 9 + pf, pearlX - 1.5, pearlY - 12.5 + pf); ctx.quadraticCurveTo(pearlX + 0.5, pearlY - 7, pearlX + 4.5, pearlY - 10 - pf);
ctx.quadraticCurveTo(pearlX + 6.5, pearlY - 4, pearlX + 4.2, pearlY + 1); ctx.closePath(); ctx.fill(); ctx.fillStyle = "#fff6cc"; ctx.beginPath();
ctx.arc(pearlX, pearlY, 4.2, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = "#f2b83a"; ctx.lineWidth = 0.8; ctx.stroke(); ctx.restore(); }
function drawLunarBarDiorama(ctx, barX, barW, barY, timeSec) {
if (barW < 220) return; ctx.strokeStyle = "rgba(242, 190, 74, 0.5)"; ctx.lineWidth = 1.25; ctx.beginPath(); ctx.moveTo(barX + 10, barY + 0.5); ctx.lineTo(barX + barW - 10, barY + 0.5); ctx.stroke();
const lx = barX + 28; const sway = Math.sin(timeSec * 2.1) * 0.09; ctx.save(); ctx.translate(lx, barY); ctx.strokeStyle = "#d9a23a"; ctx.lineWidth = 1.5; ctx.lineCap = "round";
ctx.beginPath(); ctx.moveTo(-4, 0); ctx.lineTo(-4, -21); ctx.quadraticCurveTo(-4, -24.5, 2.5, -24.5); ctx.lineTo(5, -22); ctx.stroke(); ctx.translate(5, -22); ctx.rotate(sway);
ctx.fillStyle = "rgba(255, 102, 76, 0.26)"; ctx.beginPath(); ctx.arc(0, 6.8, 9, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#f2c45a"; ctx.fillRect(-2.4, 1.2, 4.8, 1.4);
ctx.fillStyle = "#d92626"; ctx.beginPath(); ctx.ellipse(0, 6.6, 4.9, 4.6, 0, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = "rgba(255, 214, 118, 0.72)"; ctx.lineWidth = 0.65;
ctx.beginPath(); ctx.ellipse(0, 6.6, 2.3, 4.4, 0, 0, Math.PI * 2); ctx.stroke(); ctx.fillStyle = "#f2c45a"; ctx.fillRect(-2.1, 10.8, 4.2, 1.3);
ctx.strokeStyle = "#f5cb69"; ctx.lineWidth = 1.0; ctx.beginPath(); ctx.moveTo(0, 12.1); ctx.lineTo(0, 16.0); ctx.stroke(); ctx.restore(); ctx.save();
ctx.translate(lx + 24, barY - 10); ctx.save(); ctx.rotate(Math.PI * 0.25); ctx.fillStyle = "#c92222"; ctx.strokeStyle = "#f5cb64"; ctx.lineWidth = 1.1;
ctx.fillRect(-6.8, -6.8, 13.6, 13.6); ctx.strokeRect(-6.8, -6.8, 13.6, 13.6); ctx.restore(); ctx.fillStyle = "#ffe28a";
ctx.font = '700 9.5px "Noto Serif SC", "SimSun", Georgia, serif'; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("福", 0, 0.5); ctx.restore();
const rx = barX + barW - 36; ctx.save(); ctx.translate(rx, barY);
for (let i = 0; i < 3; i += 1) {
ctx.fillStyle = i === 1 ? "#e63232" : "#c72222"; ctx.fillRect(-20 + i * 3.1, -11, 2.7, 10.5); ctx.fillStyle = "#f2c45a"; ctx.fillRect(-20 + i * 3.1, -11, 2.7, 1.4); ctx.fillRect(-20 + i * 3.1, -2.0, 2.7, 1.4);
}
const sp = 0.5 + 0.5 * Math.sin(timeSec * 14); ctx.strokeStyle = "#c9a87a"; ctx.lineWidth = 0.8;
ctx.beginPath(); ctx.moveTo(-15.5, -11); ctx.quadraticCurveTo(-14.5, -14.5, -12, -15.5); ctx.stroke(); ctx.fillStyle = `rgba(255, 224, 110, ${sp.toFixed(2)})`;
ctx.beginPath(); ctx.arc(-11.8, -15.6, 2.1, 0, Math.PI * 2); ctx.fill(); ctx.save(); ctx.translate(-32, -1); ctx.rotate(-0.14); ctx.fillStyle = "#d92626";
ctx.fillRect(-4.5, -12, 9, 12); ctx.strokeStyle = "#f2c45a"; ctx.lineWidth = 0.75; ctx.strokeRect(-4.5, -12, 9, 12);
ctx.beginPath(); ctx.moveTo(-4.5, -8.5); ctx.quadraticCurveTo(0, -6, 4.5, -8.5); ctx.stroke();
ctx.fillStyle = "#ffe28a"; ctx.beginPath(); ctx.arc(0, -7.2, 1.4, 0, Math.PI * 2); ctx.fill(); ctx.restore(); const grad = ctx.createLinearGradient(-4, -9, 14, 0);
grad.addColorStop(0, "#ffe48f"); grad.addColorStop(0.5, "#f0b83a"); grad.addColorStop(1, "#c98b1e"); ctx.fillStyle = grad; ctx.beginPath();
ctx.moveTo(-3, -6.5); ctx.quadraticCurveTo(0.2, -0.4, 6, -0.4); ctx.quadraticCurveTo(11.8, -0.4, 15, -6.5); ctx.quadraticCurveTo(10.2, -4.8, 6, -4.8);
ctx.quadraticCurveTo(1.8, -4.8, -3, -6.5); ctx.closePath(); ctx.fill(); ctx.beginPath(); ctx.ellipse(6, -6.5, 4.2, 2.6, 0, Math.PI, 0, false); ctx.fillStyle = "#ffe596"; ctx.fill(); ctx.restore(); }
function createLunarNewYearExperience({ win, doc }) {
const rand = mulberry32(2027); const topLanternsEl = makeTopBanner(doc, "lunar-lanterns"); const skyCanvas = makeFixedCanvas(doc, "t3plus-holiday-sky", T3PLUS.ambientSnowAttr);
const bottomCanvas = makeFixedCanvas(doc, "t3plus-floor-snow", T3PLUS.bottomSnowAttr); const barStage = createBarStage(win, doc, "t3plus-lunar-bar", 96, 24); let skyCtx = null;
let bottomCtx = null; let w = 0; let lastLanternW = 0; const H = 205; const BOT_H = 66;
const dragon = { active: false, dir: 1, x: 0, baseY: 36, speed: 92, waveAmp: 6.5, waveFreq: 0.0085, phase: 0, clock: 0, nextLaunch: 1.6, sparkAccum: 0, };
const trail = []; const blossoms = []; const skyLanterns = []; const firecrackers = [];
function initAmbient(width) {
blossoms.length = 0;
for (let i = 0; i < 16; i += 1) {
blossoms.push({ x: rand() * width, y: rand() * H, vy: 12 + rand() * 14, sw: 0.6 + rand() * 1.1, ph: rand() * 6.28, rot: rand() * 6.28, vrot: (rand() - 0.5) * 1.4, r: 2.2 + rand() * 2.0, gold: i % 3 === 0 }); }
skyLanterns.length = 0;
for (let i = 0; i < 7; i += 1) {
skyLanterns.push({ x: (i + 0.5) * (width / 7) + (rand() - 0.5) * 70, y: rand() * BOT_H, vy: -(6 + rand() * 6), vx: (rand() - 0.5) * 5, ph: rand() * 6.28, scale: 0.78 + rand() * 0.36 }); } }
function launchDragon() {
if (w < 340 || dragon.active) return; dragon.active = true; dragon.dir = dragon.dir === 1 ? -1 : 1; dragon.x = dragon.dir === 1 ? -35 : w + 35; dragon.baseY = 28 + rand() * 14; dragon.speed = 86 + rand() * 18;
dragon.waveAmp = 5.5 + rand() * 2.5; dragon.waveFreq = 0.008 + rand() * 0.002; dragon.phase = rand() * 6.28; dragon.nextLaunch = dragon.clock + 24 + rand() * 14; }
function syncDom() {
const vw = Math.round(win.innerWidth || doc.documentElement.clientWidth || 0); if (vw <= 0 || !doc.body) return; if (!topLanternsEl.isConnected) doc.body.appendChild(topLanternsEl);
if (Math.abs(vw - lastLanternW) >= 24) { lastLanternW = vw; topLanternsEl.innerHTML = buildLunarLanternsSvg(vw); }
if (!skyCanvas.isConnected) doc.body.appendChild(skyCanvas); if (!bottomCanvas.isConnected) doc.body.appendChild(bottomCanvas);
if (vw !== w || !skyCtx || !bottomCtx) { w = vw; skyCtx = setupCanvas1x(skyCanvas, vw, H); bottomCtx = setupCanvas1x(bottomCanvas, vw, BOT_H); initAmbient(vw); }
barStage.sync(); }
return { sync: syncDom, isActive: () => dragon.active || trail.length > 0 || firecrackers.length > 0, onType() {
const st = barStage.sync(); if (!st) return;
for (let i = 0; i < 3; i += 1) {
if (firecrackers.length >= 36) break;
firecrackers.push({ x: st.barX + rand() * st.barW, y: st.barY - 4, vx: (rand() - 0.5) * 40, vy: -(20 + rand() * 30), life: 0, max: 0.5 + rand() * 0.3, r: 1.4, gold: rand() < 0.65 }); }
}, onSend() {
const st = barStage.sync(); if (!st) return; const ox = st.barX + st.barW - 48;
for (let i = 0; i < 24; i += 1) {
const ang = -Math.PI * (0.16 + rand() * 0.68); const spd = 48 + rand() * 96;
firecrackers.push({ x: ox + (rand() - 0.5) * 14, y: st.barY - 12, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd, life: 0, max: 0.55 + rand() * 0.45, r: 1.4 + rand() * 1.6, gold: rand() < 0.52 }); }
}, tick(timeSec, dt, isDark) {
if (dt > 0) { dragon.clock += dt; if (!dragon.active && dragon.clock >= dragon.nextLaunch) launchDragon(); }
if (skyCtx && w > 0) {
skyCtx.clearRect(0, 0, w, H);
for (const b of blossoms) {
if (dt > 0) { b.y += b.vy * dt; b.x += Math.sin(timeSec * b.sw + b.ph) * 10 * dt; b.rot += b.vrot * dt; }
if (b.y > H + 8) { b.y = -6; b.x = rand() * w; }
if (b.x < -8) b.x = w + 6; else if (b.x > w + 8) b.x = -6; const fade = smoothstep(0, 22, b.y) * (1 - smoothstep(H * 0.55, H, b.y));
if (fade <= 0.02) continue; skyCtx.save(); skyCtx.translate(b.x, b.y); skyCtx.rotate(b.rot); skyCtx.globalAlpha = fade * 0.84;
if (b.gold) {
skyCtx.fillStyle = isDark ? "#ffe07d" : "#d99d22";
skyCtx.beginPath(); skyCtx.moveTo(0, -b.r); skyCtx.lineTo(b.r * 0.65, 0); skyCtx.lineTo(0, b.r); skyCtx.lineTo(-b.r * 0.65, 0); skyCtx.closePath(); skyCtx.fill();
} else {
skyCtx.fillStyle = isDark ? "#f25768" : "#d93648";
for (let p = 0; p < 5; p += 1) { const a = (p * Math.PI * 2) / 5; skyCtx.beginPath(); skyCtx.arc(Math.cos(a) * b.r * 0.55, Math.sin(a) * b.r * 0.55, b.r * 0.45, 0, Math.PI * 2); skyCtx.fill(); }
skyCtx.fillStyle = "#ffe07d"; skyCtx.beginPath(); skyCtx.arc(0, 0, b.r * 0.25, 0, Math.PI * 2); skyCtx.fill(); }
skyCtx.restore(); }
for (let i = trail.length - 1; i >= 0; i -= 1) {
const p = trail[i];
if (dt > 0) { p.life += dt; if (p.life >= p.max) { trail.splice(i, 1); continue; } p.x += p.vx * dt; p.y += p.vy * dt; }
skyCtx.save(); skyCtx.globalAlpha = clamp01(1 - p.life / p.max) * 0.78; skyCtx.fillStyle = p.gold ? "#ffe07d" : "#f5626e";
skyCtx.beginPath(); skyCtx.arc(p.x, p.y, p.r, 0, Math.PI * 2); skyCtx.fill(); skyCtx.restore(); }
if (dragon.active) {
if (dt > 0) dragon.x += dragon.dir * dragon.speed * dt; const edgeFade = smoothstep(-165, 36, dragon.x) * (1 - smoothstep(w - 36, w + 165, dragon.x));
if (dt > 0 && edgeFade > 0.08) {
dragon.sparkAccum += dt * 14;
while (dragon.sparkAccum >= 1) {
dragon.sparkAccum -= 1;
trail.push({ x: dragon.x - dragon.dir * (8 + rand() * 78), y: dragon.baseY + (rand() - 0.5) * 9, vx: -dragon.dir * (10 + rand() * 14), vy: 4 + rand() * 10, life: 0, max: 0.75 + rand() * 0.6, r: 0.8 + rand() * 1.0, gold: rand() < 0.72 });
} }
if (edgeFade > 0.01) { drawImperialDragon(skyCtx, dragon.x, dragon.baseY, dragon.dir, timeSec, edgeFade * 0.96, isDark, dragon.waveFreq, dragon.waveAmp, dragon.phase); }
if ((dragon.dir === 1 && dragon.x > w + 180) || (dragon.dir === -1 && dragon.x < -180)) dragon.active = false; } }
const st = barStage.get(timeSec);
if (st) {
st.ctx.clearRect(0, 0, st.cw, st.ch);
if (!doc.getElementById("atmosphere-sidebar-stage") || doc.getElementById("atmosphere-sidebar-stage").hidden) { drawLunarBarDiorama(st.ctx, st.barX, st.barW, st.barY, timeSec); }
for (let i = firecrackers.length - 1; i >= 0; i -= 1) {
const p = firecrackers[i];
if (dt > 0) {
p.life += dt;
if (p.life >= p.max) { firecrackers.splice(i, 1); continue; }
p.vy += 115 * dt; p.vx *= Math.max(0, 1 - dt * 1.8); p.x += p.vx * dt; p.y += p.vy * dt; }
st.ctx.save(); st.ctx.globalAlpha = clamp01(1 - p.life / p.max); st.ctx.fillStyle = p.gold ? "#ffe07d" : "#e83838";
st.ctx.beginPath(); st.ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); st.ctx.fill(); st.ctx.restore(); } }
if (bottomCtx && w > 0) {
bottomCtx.clearRect(0, 0, w, BOT_H);
for (const l of skyLanterns) {
if (dt > 0) {
l.y += l.vy * dt; l.x += (l.vx + Math.sin(timeSec * 1.2 + l.ph) * 4) * dt;
if (l.y < -14) { l.y = BOT_H + 8; l.x = rand() * w; }
if (l.x < -12) l.x = w + 10; if (l.x > w + 12) l.x = -10; }
const alpha = smoothstep(-6, 18, l.y) * (1 - smoothstep(BOT_H - 4, BOT_H + 8, l.y)); if (alpha <= 0.02) continue;
bottomCtx.save(); bottomCtx.translate(l.x, l.y); bottomCtx.scale(l.scale, l.scale); bottomCtx.globalAlpha = alpha * 0.9;
bottomCtx.fillStyle = "rgba(255, 168, 76, 0.26)"; bottomCtx.beginPath(); bottomCtx.arc(0, 0, 10, 0, Math.PI * 2); bottomCtx.fill(); bottomCtx.fillStyle = "#e03e32";
bottomCtx.beginPath(); bottomCtx.moveTo(-4.4, -5.4); bottomCtx.quadraticCurveTo(0, -7.4, 4.4, -5.4); bottomCtx.lineTo(3.3, 4.4); bottomCtx.lineTo(-3.3, 4.4); bottomCtx.closePath(); bottomCtx.fill();
bottomCtx.fillStyle = "#ffe58f"; bottomCtx.beginPath(); bottomCtx.arc(0, 2.2, 2.2, 0, Math.PI * 2); bottomCtx.fill(); bottomCtx.restore(); }
} }, destroy() { topLanternsEl.remove(); skyCanvas.remove(); bottomCanvas.remove(); barStage.destroy(); }, }; }
function buildHalloweenTopSvg(width) {
const w = Math.max(320, Math.round(width)); const rx = Math.max(240, w - TOP_SAFE_RIGHT_PX);
const cornerWeb = (tx, sx, scale = 1) => (
`<g transform="translate(${tx},0) scale(${sx * scale},${scale})" opacity="0.76">` +
`<path d="M0 0L128 0M0 0L116 20M0 0L96 42M0 0L68 62M0 0L36 74M0 0L6 78" stroke="#c8b8e6" stroke-width="0.85" stroke-linecap="round"/>` +
`<path d="M22 0Q20 8 15 13Q9 18 2 20" stroke="#c8b8e6" stroke-width="0.72" fill="none"/>` +
`<path d="M44 0Q40 14 31 24Q20 33 4 38" stroke="#c8b8e6" stroke-width="0.75" fill="none"/>` +
`<path d="M70 0Q63 18 50 34Q34 48 6 56" stroke="#c8b8e6" stroke-width="0.78" fill="none"/>` +
`<path d="M98 0Q89 24 72 44Q50 61 9 72" stroke="#c8b8e6" stroke-width="0.8" fill="none"/>` +
`<path d="M122 0Q110 26 92 48" stroke="#c8b8e6" stroke-width="0.7" opacity="0.65" fill="none"/>` +
`</g>`
); const midX = Math.round(rx * 0.52);
const drape = rx > 520
? `<g opacity="0.52">` +
`<path d="M116 0Q${Math.round((116 + midX) * 0.5)} 18 ${midX} 0Q${Math.round((midX + rx - 116) * 0.5)} 16 ${rx - 116} 0" stroke="#c8b8e6" stroke-width="0.7" fill="none"/>` +
`<path d="M${midX} 0L${midX - 28} 18M${midX} 0L${midX + 26} 18M${midX} 0L${midX} 24M${midX - 18} 11Q${midX} 17 ${midX + 17} 11" stroke="#c8b8e6" stroke-width="0.68" fill="none"/>` +
`</g>`
: ""; return `<svg viewBox="0 0 ${w} 82" width="${w}" height="82" fill="none" aria-hidden="true">${cornerWeb(0, 1, 1)}${cornerWeb(rx, -1, 0.92)}${drape}</svg>`; }
const HALLOWEEN_WEB_SVG = `<svg viewBox="0 0 60 36" width="58" height="34" fill="none" aria-hidden="true">
<path d="M59 1L14 1M59 1L22 14M59 1L36 26M59 1L52 34" stroke="#b5a2d4" stroke-width="0.75" opacity=".52"/>
<path d="M48 1Q49 7 56 10M38 1Q42 10 55 18M26 1Q34 14 54 27" stroke="#b5a2d4" stroke-width="0.7" opacity=".46"/></svg>`;
const HALLOWEEN_EYES_SVG = `<svg viewBox="0 0 36 14" width="32" height="12" fill="none" aria-hidden="true"><path d="M2 7Q8 1.5 14 7Q8 12.5 2 7Z" fill="#ff9e36"/>
<ellipse cx="8" cy="7" rx="1.4" ry="3.4" fill="#1e142b"/><path d="M22 7Q28 1.5 34 7Q28 12.5 22 7Z" fill="#ff9e36"/><ellipse cx="28" cy="7" rx="1.4" ry="3.4" fill="#1e142b"/></svg>`;
function drawHalloweenBarDiorama(ctx, barX, barW, barY, timeSec, isDark) {
if (barW < 220) return;
const drawBarWeb = (originX, dirX) => {
ctx.save(); ctx.translate(originX, barY); ctx.scale(dirX, 1); ctx.strokeStyle = isDark ? "rgba(212, 196, 242, 0.44)" : "rgba(116, 94, 152, 0.44)"; ctx.lineWidth = 0.78;
ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(34, 0); ctx.moveTo(0, 0); ctx.lineTo(29, -11); ctx.moveTo(0, 0); ctx.lineTo(21, -21); ctx.moveTo(0, 0); ctx.lineTo(10, -28);
ctx.moveTo(0, 0); ctx.lineTo(0, -30); ctx.stroke(); ctx.beginPath(); ctx.moveTo(11, 0); ctx.quadraticCurveTo(9, -6, 6, -9); ctx.quadraticCurveTo(3, -11, 0, -11);
ctx.moveTo(21, 0); ctx.quadraticCurveTo(18, -10, 12, -16); ctx.quadraticCurveTo(6, -20, 0, -20);
ctx.moveTo(30, 0); ctx.quadraticCurveTo(26, -14, 17, -23); ctx.quadraticCurveTo(9, -27, 0, -28); ctx.stroke(); ctx.restore(); };
drawBarWeb(barX + 2, 1); drawBarWeb(barX + barW - 2, -1); const lx = barX + 36; ctx.save(); ctx.translate(lx, barY);
const flicker = 0.78 + 0.22 * Math.sin(timeSec * 6.4 + Math.sin(timeSec * 2.5)); ctx.fillStyle = `rgba(255, 162, 54, ${(0.24 * flicker).toFixed(3)})`;
ctx.beginPath(); ctx.arc(0, -6.5, 12.5, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = "#4b6b38"; ctx.lineWidth = 1.6; ctx.lineCap = "round";
ctx.beginPath(); ctx.moveTo(0, -11.8); ctx.quadraticCurveTo(1.2, -14.8, 3.0, -15.2); ctx.stroke(); ctx.fillStyle = isDark ? "#d4621e" : "#c75516";
ctx.beginPath(); ctx.ellipse(-3.8, -6.5, 3.8, 5.4, 0, 0, Math.PI * 2); ctx.ellipse(3.8, -6.5, 3.8, 5.4, 0, 0, Math.PI * 2); ctx.fill();
ctx.fillStyle = isDark ? "#eb7c28" : "#df6e1e"; ctx.beginPath(); ctx.ellipse(0, -6.5, 4.3, 5.8, 0, 0, Math.PI * 2); ctx.fill();
ctx.fillStyle = `rgba(255, 232, 130, ${(0.94 * flicker).toFixed(3)})`; ctx.beginPath(); ctx.moveTo(-3.6, -7.4); ctx.lineTo(-1.4, -7.4); ctx.lineTo(-2.5, -9.4); ctx.closePath();
ctx.moveTo(1.4, -7.4); ctx.lineTo(3.6, -7.4); ctx.lineTo(2.5, -9.4); ctx.closePath(); ctx.fill();
ctx.beginPath(); ctx.moveTo(-3.8, -5.0); ctx.quadraticCurveTo(0, -2.6, 3.8, -5.0); ctx.quadraticCurveTo(0, -4.1, -3.8, -5.0); ctx.closePath(); ctx.fill();
const tailSway = Math.sin(timeSec * 2.3) * 2.5; ctx.fillStyle = isDark ? "#231a33" : "#1f172e"; ctx.beginPath(); ctx.ellipse(16, -5.2, 4.0, 5.2, 0, 0, Math.PI * 2); ctx.fill();
ctx.beginPath(); ctx.arc(16, -11.4, 3.1, 0, Math.PI * 2); ctx.fill(); ctx.beginPath(); ctx.moveTo(13.2, -13.2); ctx.lineTo(13.6, -16.8); ctx.lineTo(15.6, -14.0);
ctx.moveTo(18.8, -13.2); ctx.lineTo(18.4, -16.8); ctx.lineTo(16.4, -14.0); ctx.fill(); ctx.strokeStyle = isDark ? "#231a33" : "#1f172e"; ctx.lineWidth = 1.6; ctx.lineCap = "round";
ctx.beginPath(); ctx.moveTo(19.5, -2.5); ctx.quadraticCurveTo(25 + tailSway * 0.5, -5, 24 + tailSway, -11); ctx.stroke(); ctx.fillStyle = "#ffbe4f";
ctx.beginPath(); ctx.arc(14.9, -11.6, 0.7, 0, Math.PI * 2); ctx.arc(17.1, -11.6, 0.7, 0, Math.PI * 2); ctx.fill(); ctx.restore(); const rx = barX + barW - 34; ctx.save();
ctx.translate(rx, barY); ctx.fillStyle = isDark ? "#2b2538" : "#262033"; ctx.beginPath(); ctx.ellipse(-18, -5.0, 6.4, 5.2, 0, 0, Math.PI * 2); ctx.fill();
ctx.fillRect(-23.5, -9.8, 11, 2.2); ctx.fillStyle = "#76e088"; ctx.beginPath(); ctx.ellipse(-18, -9.4, 4.6, 1.3, 0, 0, Math.PI * 2); ctx.fill();
for (let i = 0; i < 3; i += 1) {
const t = (timeSec * 0.8 + i * 0.34) % 1; ctx.fillStyle = i % 2 === 0 ? `rgba(126, 232, 146, ${(1 - t).toFixed(2)})` : `rgba(182, 134, 255, ${(1 - t).toFixed(2)})`;
ctx.beginPath(); ctx.arc(-20.5 + i * 2.5, -10.5 - t * 11, 1.4 - t * 0.6, 0, Math.PI * 2); ctx.fill(); }
const bob = Math.sin(timeSec * 2.4) * 1.6; ctx.translate(4, -2 + bob); ctx.fillStyle = isDark ? "rgba(232, 224, 255, 0.92)" : "rgba(246, 242, 255, 0.96)";
ctx.strokeStyle = isDark ? "rgba(176, 152, 235, 0.45)" : "rgba(124, 102, 178, 0.55)"; ctx.lineWidth = 0.75; ctx.beginPath(); ctx.moveTo(-5.4, -1.2); ctx.lineTo(-5.4, -8.2);
ctx.arc(0, -8.2, 5.4, Math.PI, 0, false); ctx.lineTo(5.4, -1.2); ctx.quadraticCurveTo(3.5, -3.2, 1.8, -1.0); ctx.quadraticCurveTo(0, -3.2, -1.8, -1.0);
ctx.quadraticCurveTo(-3.5, -3.2, -5.4, -1.2); ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.fillStyle = "#2b2340";
ctx.beginPath(); ctx.arc(-1.8, -8.4, 0.9, 0, Math.PI * 2); ctx.arc(1.8, -8.4, 0.9, 0, Math.PI * 2); ctx.fill(); ctx.restore(); }
function createHalloweenExperience({ win, doc }) {
const rand = mulberry32(1031); const topWebsEl = makeTopBanner(doc, "halloween-top-webs"); topWebsEl.classList.add("t3plus-hw-top-webs");
const skyCanvas = makeFixedCanvas(doc, "t3plus-holiday-sky t3plus-hw-sky", T3PLUS.ambientSnowAttr);
const bottomCanvas = makeFixedCanvas(doc, "t3plus-floor-snow", T3PLUS.bottomSnowAttr); const barStage = createBarStage(win, doc, "t3plus-hw-bar", 88, 24); let skyCtx = null;
let bottomCtx = null; let webEl = null; let eyesEl = null; let vw = 0; let lastTopW = 0; const SKY_H = 210; const BOT_H = 56;
const spider = { y: -12, targetY: 54, idleSec: 2.6, scurrying: false, xFrac: 0.62 }; const bats = []; const embers = []; const wisps = []; const barPuffs = [];
function initAmbient(width) {
bats.length = 0;
for (let i = 0; i < 4; i += 1) { bats.push({ x: rand() * width, y: 24 + rand() * 72, vx: (i % 2 === 0 ? 1 : -1) * (32 + rand() * 26), ph: rand() * 6.28, scale: 0.42 + rand() * 0.16 }); }
embers.length = 0;
for (let i = 0; i < 14; i += 1) { embers.push({ x: rand() * width, y: rand() * SKY_H, vy: 8 + rand() * 12, ph: rand() * 6.28, r: 1.2 + rand() * 1.4, purple: i % 3 === 0 }); }
wisps.length = 0;
for (let i = 0; i < 7; i += 1) { wisps.push({ x: rand() * width, vx: (i % 2 === 0 ? 1 : -1) * (8 + rand() * 12), ph: rand() * 6.28, r: 2.2 + rand() * 2.0, purple: i % 2 === 0 }); } }
function syncDom() {
const nextW = Math.round(win.innerWidth || doc.documentElement.clientWidth || 0); if (nextW <= 0 || !doc.body) return; if (!topWebsEl.isConnected) doc.body.appendChild(topWebsEl);
if (Math.abs(nextW - lastTopW) >= 24) { lastTopW = nextW; topWebsEl.innerHTML = buildHalloweenTopSvg(nextW); }
if (!skyCanvas.isConnected) doc.body.appendChild(skyCanvas); if (!bottomCanvas.isConnected) doc.body.appendChild(bottomCanvas);
if (nextW !== vw || !skyCtx || !bottomCtx) { vw = nextW; skyCtx = setupCanvas1x(skyCanvas, vw, SKY_H); bottomCtx = setupCanvas1x(bottomCanvas, vw, BOT_H); initAmbient(vw); }
barStage.sync(); const card = doc.querySelector(T3_SELECTORS.threadDetailsCard);
if (card) {
if (!webEl) webEl = makeAccentEl(doc, "t3plus-hw-web", "halloween-web", HALLOWEEN_WEB_SVG); if (webEl.parentElement !== card) card.appendChild(webEl);
} else if (webEl?.isConnected) webEl.remove(); const sidebar = doc.querySelector(T3_SELECTORS.sidebarInner);
if (sidebar) {
if (!eyesEl) eyesEl = makeAccentEl(doc, "t3plus-hw-eyes", "halloween-eyes", HALLOWEEN_EYES_SVG); if (eyesEl.parentElement !== sidebar) sidebar.appendChild(eyesEl);
} else if (eyesEl?.isConnected) eyesEl.remove(); }
function spawnBarSparks(n) {
const st = barStage.sync(); if (!st) return;
for (let i = 0; i < n; i += 1) {
if (barPuffs.length >= 28) break;
barPuffs.push({ x: st.barX + rand() * st.barW, y: st.barY - 6, vx: (rand() - 0.5) * 44, vy: -(18 + rand() * 32), life: 0, max: 0.65 + rand() * 0.4, r: 1.5, purple: rand() < 0.45 }); } }
return { sync: syncDom, isActive: () => spider.scurrying || spider.y > -16 || barPuffs.length > 0, onType() { spider.idleSec = 0; spider.scurrying = true; spawnBarSparks(3); },
onSend() { spider.idleSec = 0; spider.scurrying = true; spawnBarSparks(12); }, tick(timeSec, dt, isDark) {
if (dt > 0) {
spider.idleSec += dt;
if (spider.scurrying) {
spider.y -= 240 * dt;
if (spider.y <= -14) { spider.y = -14; spider.scurrying = false; spider.targetY = 42 + rand() * 28; spider.xFrac = 0.25 + rand() * 0.45; }
} else if (spider.idleSec >= 3.0 && spider.y < spider.targetY) { spider.y = Math.min(spider.targetY, spider.y + 22 * dt); } }
if (skyCtx && vw > 0) {
skyCtx.clearRect(0, 0, vw, SKY_H);
for (const e of embers) {
if (dt > 0) { e.y += e.vy * dt; e.x += Math.sin(timeSec * 1.4 + e.ph) * 8 * dt; if (e.y > SKY_H + 6) { e.y = -4; e.x = rand() * vw; } }
const fade = smoothstep(0, 20, e.y) * (1 - smoothstep(SKY_H * 0.55, SKY_H, e.y)); if (fade <= 0.02) continue;
skyCtx.save(); skyCtx.globalAlpha = fade * 0.72; skyCtx.fillStyle = e.purple ? "#b484ff" : "#ff9b3d"; skyCtx.beginPath(); skyCtx.arc(e.x, e.y, e.r, 0, Math.PI * 2); skyCtx.fill(); skyCtx.restore(); }
for (const b of bats) {
if (dt > 0) { b.x += b.vx * dt; if (b.x > vw + 32) b.x = -28; if (b.x < -32) b.x = vw + 28; }
const by = b.y + Math.sin(timeSec * 3.8 + b.ph) * 8; const beat = Math.sin(timeSec * 11.5 + b.ph); const wingY = beat * 6.5; const midY = beat * 3.8;
const fade = smoothstep(0, 56, b.x) * (1 - smoothstep(vw - 56, vw, b.x)); if (fade <= 0.02) continue;
skyCtx.save(); skyCtx.translate(b.x, by); skyCtx.scale(b.scale, b.scale); skyCtx.rotate(Math.sin(timeSec * 3.8 + b.ph) * 0.1 * (b.vx >= 0 ? 1 : -1));
skyCtx.globalAlpha = fade * (isDark ? 0.68 : 0.56); skyCtx.fillStyle = isDark ? "#2a1e42" : "#221736";
skyCtx.strokeStyle = isDark ? "rgba(180, 148, 240, 0.55)" : "rgba(74, 48, 112, 0.45)"; skyCtx.lineWidth = 0.7; skyCtx.beginPath(); skyCtx.moveTo(-2.1, -1.8);
skyCtx.lineTo(-2.6, -4.8); skyCtx.lineTo(-0.8, -2.8); skyCtx.lineTo(0.8, -2.8); skyCtx.lineTo(2.6, -4.8); skyCtx.lineTo(2.1, -1.8);
skyCtx.bezierCurveTo(6.2, -5.2 - midY, 10.5, -5.8 - wingY, 15.2, -2.2 - wingY); skyCtx.quadraticCurveTo(11.6, -0.4 - wingY * 0.5, 10.6, 2.2 - midY * 0.5);
skyCtx.quadraticCurveTo(8.2, 0.4 - midY * 0.3, 6.4, 3.0 - midY * 0.2); skyCtx.quadraticCurveTo(3.8, 1.4, 1.4, 4.2); skyCtx.lineTo(0, 5.4); skyCtx.lineTo(-1.4, 4.2);
skyCtx.quadraticCurveTo(-3.8, 1.4, -6.4, 3.0 - midY * 0.2); skyCtx.quadraticCurveTo(-8.2, 0.4 - midY * 0.3, -10.6, 2.2 - midY * 0.5);
skyCtx.quadraticCurveTo(-11.6, -0.4 - wingY * 0.5, -15.2, -2.2 - wingY); skyCtx.bezierCurveTo(-10.5, -5.8 - wingY, -6.2, -5.2 - midY, -2.1, -1.8); skyCtx.closePath();
skyCtx.fill(); skyCtx.stroke(); skyCtx.restore(); }
if (spider.y > -12) {
const anchorX = Math.min(vw - TOP_SAFE_RIGHT_PX - 30, Math.max(120, vw * spider.xFrac)); const sx = anchorX + Math.sin(timeSec * 1.4) * (spider.scurrying ? 0.3 : 3.0);
const sy = spider.y; skyCtx.save(); skyCtx.strokeStyle = isDark ? "rgba(224, 212, 248, 0.42)" : "rgba(104, 86, 134, 0.4)"; skyCtx.lineWidth = 0.7; skyCtx.beginPath();
skyCtx.moveTo(anchorX, 0); skyCtx.quadraticCurveTo((anchorX + sx) * 0.5, sy * 0.5, sx, sy - 3.6); skyCtx.stroke(); skyCtx.translate(sx, sy);
const wiggle = Math.sin(timeSec * (spider.scurrying ? 22 : 3.2)) * 0.8; skyCtx.strokeStyle = isDark ? "#3b2c59" : "#2d2045"; skyCtx.lineWidth = 0.95; skyCtx.lineCap = "round";
for (const side of [-1, 1]) {
for (let leg = 0; leg < 4; leg += 1) {
const a = -0.65 + leg * 0.44; const bend = (leg % 2 === 0 ? 1 : -1) * wiggle; skyCtx.beginPath(); skyCtx.moveTo(side * 2.4, Math.sin(a) * 1.8);
skyCtx.quadraticCurveTo(side * 5.6, Math.sin(a) * 3.8 - 1.4 + bend * 0.5, side * 6.8, Math.sin(a) * 5.2 + 1.2 + bend); skyCtx.stroke(); } }
skyCtx.fillStyle = isDark ? "#3b2c59" : "#2d2045"; skyCtx.beginPath(); skyCtx.arc(0, 0, 3.6, 0, Math.PI * 2); skyCtx.fill(); skyCtx.fillStyle = "#fff8e8"; skyCtx.beginPath();
skyCtx.arc(-1.2, 0.6, 1.05, 0, Math.PI * 2); skyCtx.arc(1.2, 0.6, 1.05, 0, Math.PI * 2); skyCtx.fill(); skyCtx.fillStyle = "#1c132b"; skyCtx.beginPath();
skyCtx.arc(-1.1, 0.7, 0.52, 0, Math.PI * 2); skyCtx.arc(1.3, 0.7, 0.52, 0, Math.PI * 2); skyCtx.fill(); skyCtx.restore(); } }
const st = barStage.get(timeSec);
if (st) {
st.ctx.clearRect(0, 0, st.cw, st.ch); drawHalloweenBarDiorama(st.ctx, st.barX, st.barW, st.barY, timeSec, isDark);
for (let i = barPuffs.length - 1; i >= 0; i -= 1) {
const p = barPuffs[i];
if (dt > 0) { p.life += dt; if (p.life >= p.max) { barPuffs.splice(i, 1); continue; } p.x += p.vx * dt; p.y += p.vy * dt; }
st.ctx.save(); st.ctx.globalAlpha = clamp01(1 - p.life / p.max); st.ctx.fillStyle = p.purple ? "#b484ff" : "#ff9b3d";
st.ctx.beginPath(); st.ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); st.ctx.fill(); st.ctx.restore(); } }
if (bottomCtx && vw > 0) {
bottomCtx.clearRect(0, 0, vw, BOT_H);
for (let layer = 0; layer < 2; layer += 1) {
const speed = layer === 0 ? 18 : -12; const amp = layer === 0 ? 6.0 : 4.2; const baseH = layer === 0 ? 18 : 12; bottomCtx.save(); bottomCtx.beginPath(); bottomCtx.moveTo(0, BOT_H);
for (let x = 0; x <= vw; x += 28) {
const wave = Math.sin((x + timeSec * speed) * 0.014 + layer * 2.1) * amp + Math.cos((x - timeSec * speed * 0.6) * 0.025) * (amp * 0.45); bottomCtx.lineTo(x, BOT_H - baseH - wave); }
bottomCtx.lineTo(vw, BOT_H); bottomCtx.closePath(); const grad = bottomCtx.createLinearGradient(0, BOT_H - 28, 0, BOT_H);
if (layer === 0) { grad.addColorStop(0, "rgba(136, 94, 212, 0)"); grad.addColorStop(1, isDark ? "rgba(136, 94, 212, 0.28)" : "rgba(116, 78, 178, 0.22)"); }
else { grad.addColorStop(0, "rgba(240, 140, 56, 0)"); grad.addColorStop(1, isDark ? "rgba(240, 140, 56, 0.18)" : "rgba(218, 112, 34, 0.18)"); }
bottomCtx.fillStyle = grad; bottomCtx.fill(); bottomCtx.restore(); }
for (const ws of wisps) {
if (dt > 0) { ws.x += ws.vx * dt; if (ws.x < -12) ws.x = vw + 12; if (ws.x > vw + 12) ws.x = -12; }
const wy = BOT_H - 14 + Math.sin(timeSec * 2.2 + ws.ph) * 6; bottomCtx.save(); bottomCtx.globalAlpha = 0.45 + 0.45 * Math.sin(timeSec * 3.0 + ws.ph);
bottomCtx.fillStyle = ws.purple ? "rgba(176, 128, 255, 0.34)" : "rgba(255, 168, 72, 0.34)";
bottomCtx.beginPath(); bottomCtx.arc(ws.x, wy, ws.r * 2.4, 0, Math.PI * 2); bottomCtx.fill(); bottomCtx.fillStyle = ws.purple ? "#d4b8ff" : "#ffd28a";
bottomCtx.beginPath(); bottomCtx.arc(ws.x, wy, ws.r * 0.75, 0, Math.PI * 2); bottomCtx.fill(); bottomCtx.restore(); }
} }, destroy() { topWebsEl.remove(); skyCanvas.remove(); bottomCanvas.remove(); barStage.destroy(); webEl?.remove(); eyesEl?.remove(); }, }; }
const MID_AUTUMN_CREST_SVG = `<svg viewBox="0 0 46 28" width="44" height="26" fill="none" aria-hidden="true"><path d="M36 4a8.5 8.5 0 1 0 6.5 13.5 6.8 6.8 0 1 1-6.5-13.5Z" fill="#f5ce66" opacity="0.78"/>
<circle cx="24" cy="11" r="1.4" fill="#ffd96b" opacity="0.8"/><circle cx="20.5" cy="14.5" r="1.1" fill="#ffe799" opacity="0.72"/><circle cx="27" cy="15.5" r="1.15" fill="#f0b842" opacity="0.78"/></svg>`;
function drawMidAutumnBarDiorama(ctx, barX, barW, barY, timeSec, isDark) {
if (barW < 220) return; const lx = barX + 28; const sway = Math.sin(timeSec * 1.8) * 0.08; ctx.save(); ctx.translate(lx, barY); ctx.strokeStyle = "#9c6d3b"; ctx.lineWidth = 1.4; ctx.lineCap = "round";
ctx.beginPath(); ctx.moveTo(-4, 0); ctx.lineTo(-4, -20); ctx.quadraticCurveTo(-4, -23.5, 2.5, -23.5); ctx.lineTo(5, -21); ctx.stroke(); ctx.translate(5, -21); ctx.rotate(sway);
ctx.fillStyle = "rgba(255, 224, 126, 0.28)"; ctx.beginPath(); ctx.arc(0, 6.5, 9, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#825529"; ctx.fillRect(-2.2, 1.2, 4.4, 1.3);
ctx.fillStyle = "#ffe596"; ctx.beginPath(); ctx.ellipse(0, 6.4, 4.1, 4.8, 0, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#825529"; ctx.fillRect(-2.0, 10.8, 4.0, 1.2);
ctx.strokeStyle = "#f2c45a"; ctx.lineWidth = 0.9; ctx.beginPath(); ctx.moveTo(0, 12); ctx.lineTo(0, 15.2); ctx.stroke(); ctx.restore(); const rx = barX + barW - 36; ctx.save(); ctx.translate(rx, barY);
const drawCake = (cx, cy, r) => {
ctx.fillStyle = "#d99338"; ctx.fillRect(cx - r, cy - 4.4, r * 2, 4.4); ctx.fillStyle = "#f2b857"; ctx.beginPath(); ctx.ellipse(cx, cy - 4.2, r, 1.5, 0, 0, Math.PI * 2); ctx.fill();
ctx.strokeStyle = "#b56e1c"; ctx.lineWidth = 0.55; ctx.stroke(); }; drawCake(-18, -0.5, 4.8); drawCake(-14, -4.6, 4.2); const rim = isDark ? "rgba(255, 232, 170, 0.45)" : "rgba(168, 134, 62, 0.52)";
ctx.fillStyle = "#fffdf5"; ctx.strokeStyle = rim; ctx.lineWidth = 0.7; ctx.beginPath(); ctx.ellipse(4, -4.5, 4.8, 4.2, -0.1, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
ctx.beginPath(); ctx.arc(6.2, -9.6, 3.0, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.beginPath(); ctx.ellipse(3.6, -14.2, 1.25, 3.8, -0.35, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
ctx.beginPath(); ctx.ellipse(5.8, -14.4, 1.25, 3.6, -0.12, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
ctx.fillStyle = "#3b2c1a"; ctx.beginPath(); ctx.arc(7.4, -10.1, 0.6, 0, Math.PI * 2); ctx.fill(); ctx.restore(); }
function createMidAutumnExperience({ win, doc }) {
const rand = mulberry32(815); const skyCanvas = makeFixedCanvas(doc, "t3plus-holiday-sky t3plus-ma-sky", T3PLUS.ambientSnowAttr);
const bottomCanvas = makeFixedCanvas(doc, "t3plus-floor-snow", T3PLUS.bottomSnowAttr); const barStage = createBarStage(win, doc, "t3plus-ma-bar", 88, 24); let skyCtx = null;
let bottomCtx = null; let crestEl = null; let vw = 0; const SKY_H = 215; const BOT_H = 56; const stars = []; const petals = []; const lotusLanterns = []; const barPetals = [];
let rabbitT = 0.05; let nextRabbit = 18;
function initAmbient(width) {
stars.length = 0;
for (let i = 0; i < 18; i += 1) { stars.push({ x: 30 + rand() * Math.max(100, width - TOP_SAFE_RIGHT_PX - 60), y: 12 + rand() * 68, r: 0.9 + rand() * 1.1, ph: rand() * 6.28 }); }
petals.length = 0;
for (let i = 0; i < 18; i += 1) { petals.push({ x: rand() * width, y: rand() * SKY_H, vx: -(14 + rand() * 16), vy: 7 + rand() * 10, rot: rand() * 6.28, r: 1.6 + rand() * 1.5 }); }
lotusLanterns.length = 0; const n = Math.max(5, Math.min(8, Math.round(width / 220)));
for (let i = 0; i < n; i += 1) { lotusLanterns.push({ x: (i + 0.5) * (width / n), vx: 6 + rand() * 6, ph: rand() * 6.28, scale: 0.85 + rand() * 0.32, color: i % 2 === 0 ? "#ffd28a" : "#ffb5c2" }); } }
function syncDom() {
const nextW = Math.round(win.innerWidth || doc.documentElement.clientWidth || 0); if (nextW <= 0 || !doc.body) return;
if (!skyCanvas.isConnected) doc.body.appendChild(skyCanvas); if (!bottomCanvas.isConnected) doc.body.appendChild(bottomCanvas);
if (nextW !== vw || !skyCtx || !bottomCtx) { vw = nextW; skyCtx = setupCanvas1x(skyCanvas, vw, SKY_H); bottomCtx = setupCanvas1x(bottomCanvas, vw, BOT_H); initAmbient(vw); }
barStage.sync(); const card = doc.querySelector(T3_SELECTORS.threadDetailsCard);
if (card) {
if (!crestEl) crestEl = makeAccentEl(doc, "t3plus-ma-crest", "mid-autumn-crest", MID_AUTUMN_CREST_SVG); if (crestEl.parentElement !== card) card.appendChild(crestEl);
} else if (crestEl?.isConnected) crestEl.remove(); }
return { sync: syncDom, isActive: () => rabbitT >= 0 || barPetals.length > 0, onType() {
const st = barStage.sync(); if (!st) return;
for (let i = 0; i < 3; i += 1) {
if (barPetals.length >= 24) break; barPetals.push({ x: st.barX + rand() * st.barW, y: st.barY - 4, vx: -(16 + rand() * 24), vy: -(12 + rand() * 18), life: 0, max: 0.85, r: 1.8 });
} }, onSend() { if (rabbitT < 0) rabbitT = 0; }, tick(timeSec, dt, isDark) {
if (skyCtx && vw > 0) {
skyCtx.clearRect(0, 0, vw, SKY_H);
for (const s of stars) {
skyCtx.save(); skyCtx.globalAlpha = 0.35 + 0.55 * (0.5 + 0.5 * Math.sin(timeSec * 2.2 + s.ph)); skyCtx.fillStyle = isDark ? "#ffe8a3" : "#d99d24";
skyCtx.beginPath(); skyCtx.arc(s.x, s.y, s.r, 0, Math.PI * 2); skyCtx.fill(); skyCtx.restore(); }
const locR = doc.getElementById("location-bar")?.getBoundingClientRect?.();
const moonX = locR && locR.left > 240 ? Math.round(locR.left - 58) : Math.max(160, vw - TOP_SAFE_RIGHT_PX - 36); const moonY = 30; const moonR = 17;
const halo = skyCtx.createRadialGradient(moonX, moonY, moonR * 0.4, moonX, moonY, moonR * 2.6);
halo.addColorStop(0, isDark ? "rgba(255, 232, 152, 0.4)" : "rgba(235, 186, 62, 0.3)"); halo.addColorStop(0.55, isDark ? "rgba(255, 220, 128, 0.12)" : "rgba(235, 186, 62, 0.09)");
halo.addColorStop(1, "rgba(255, 220, 128, 0)"); skyCtx.fillStyle = halo; skyCtx.beginPath(); skyCtx.arc(moonX, moonY, moonR * 2.6, 0, Math.PI * 2); skyCtx.fill();
skyCtx.fillStyle = isDark ? "#fff0be" : "#fce292"; skyCtx.beginPath(); skyCtx.arc(moonX, moonY, moonR, 0, Math.PI * 2); skyCtx.fill();
skyCtx.fillStyle = isDark ? "rgba(224, 184, 92, 0.24)" : "rgba(202, 152, 46, 0.22)";
skyCtx.beginPath(); skyCtx.arc(moonX - 9, moonY - 6, 5.8, 0, Math.PI * 2); skyCtx.arc(moonX + 10, moonY + 7, 7.6, 0, Math.PI * 2); skyCtx.arc(moonX + 5, moonY - 11, 3.8, 0, Math.PI * 2); skyCtx.fill();
if (dt > 0) {
if (rabbitT >= 0) { rabbitT += dt * 0.48; if (rabbitT > 1) { rabbitT = -1; nextRabbit = 18 + rand() * 14; } }
else { nextRabbit -= dt; if (nextRabbit <= 0) rabbitT = 0; } }
if (rabbitT >= 0) {
skyCtx.save(); skyCtx.beginPath(); skyCtx.arc(moonX, moonY, moonR - 1, 0, Math.PI * 2); skyCtx.clip(); const rx = moonX - 30 + rabbitT * 60;
const ry = moonY + 6 - Math.sin(rabbitT * Math.PI) * 19; skyCtx.translate(rx, ry); skyCtx.rotate(-0.25 + rabbitT * 0.48); skyCtx.fillStyle = isDark ? "rgba(92, 68, 34, 0.58)" : "rgba(148, 102, 32, 0.48)";
skyCtx.beginPath(); skyCtx.ellipse(0, 0, 6.5, 3.4, -0.15, 0, Math.PI * 2); skyCtx.arc(5.8, -2.2, 2.4, 0, Math.PI * 2); skyCtx.ellipse(2.9, -5.6, 3.8, 1.05, -0.5, 0, Math.PI * 2); skyCtx.fill();
skyCtx.restore(); }
const cloudShift = Math.sin(timeSec * 0.3) * 20; skyCtx.fillStyle = isDark ? "rgba(218, 228, 245, 0.16)" : "rgba(182, 198, 224, 0.28)";
skyCtx.beginPath(); skyCtx.ellipse(moonX - 18 + cloudShift, moonY + 19, 30, 5.8, 0, 0, Math.PI * 2); skyCtx.ellipse(moonX + 14 + cloudShift * 0.7, moonY + 22, 24, 4.6, 0, 0, Math.PI * 2); skyCtx.fill();
for (let i = petals.length - 1; i >= 0; i -= 1) {
const p = petals[i];
if (dt > 0) { p.x += p.vx * dt; p.y += p.vy * dt; p.rot += 1.4 * dt; }
if (p.x < -10 || p.y > SKY_H + 10) { p.x = vw + 6; p.y = rand() * (SKY_H * 0.72); }
const fade = smoothstep(0, 50, p.x) * (1 - smoothstep(SKY_H * 0.65, SKY_H, p.y)); if (fade <= 0.02) continue;
skyCtx.save(); skyCtx.translate(p.x, p.y); skyCtx.rotate(p.rot); skyCtx.globalAlpha = fade * 0.78; skyCtx.fillStyle = isDark ? "#ffe07d" : "#d99b1e";
skyCtx.beginPath(); skyCtx.ellipse(0, 0, p.r * 1.3, p.r * 0.7, 0, 0, Math.PI * 2); skyCtx.fill(); skyCtx.restore(); } }
const st = barStage.get(timeSec);
if (st) {
st.ctx.clearRect(0, 0, st.cw, st.ch); drawMidAutumnBarDiorama(st.ctx, st.barX, st.barW, st.barY, timeSec, isDark);
for (let i = barPetals.length - 1; i >= 0; i -= 1) {
const p = barPetals[i];
if (dt > 0) { p.life += dt; if (p.life >= p.max) { barPetals.splice(i, 1); continue; } p.x += p.vx * dt; p.y += p.vy * dt; }
st.ctx.save(); st.ctx.globalAlpha = clamp01(1 - p.life / p.max) * 0.85; st.ctx.fillStyle = isDark ? "#ffe07d" : "#d99b1e";
st.ctx.beginPath(); st.ctx.ellipse(p.x, p.y, p.r * 1.3, p.r * 0.7, p.life * 3, 0, Math.PI * 2); st.ctx.fill(); st.ctx.restore(); } }
if (bottomCtx && vw > 0) {
bottomCtx.clearRect(0, 0, vw, BOT_H); const waterGrad = bottomCtx.createLinearGradient(0, BOT_H - 20, 0, BOT_H); waterGrad.addColorStop(0, "rgba(255, 224, 136, 0)");
waterGrad.addColorStop(1, isDark ? "rgba(72, 102, 152, 0.28)" : "rgba(116, 148, 196, 0.24)"); bottomCtx.fillStyle = waterGrad; bottomCtx.fillRect(0, BOT_H - 20, vw, 20);
for (const l of lotusLanterns) {
if (dt > 0) { l.x += l.vx * dt; if (l.x > vw + 24) l.x = -24; }
const bob = Math.sin(timeSec * 2.1 + l.ph) * 1.5; bottomCtx.save(); bottomCtx.translate(l.x, BOT_H - 8 + bob); bottomCtx.scale(l.scale, l.scale);
bottomCtx.fillStyle = "rgba(255, 218, 122, 0.28)"; bottomCtx.beginPath(); bottomCtx.ellipse(0, 4.4, 12, 2.8, 0, 0, Math.PI * 2); bottomCtx.fill(); bottomCtx.fillStyle = l.color;
bottomCtx.beginPath(); bottomCtx.moveTo(-8, 1.5); bottomCtx.quadraticCurveTo(-5, -4.8, 0, -2.5); bottomCtx.quadraticCurveTo(5, -4.8, 8, 1.5); bottomCtx.quadraticCurveTo(0, 3.4, -8, 1.5); bottomCtx.closePath(); bottomCtx.fill();
bottomCtx.fillStyle = "#fff5cc"; bottomCtx.beginPath(); bottomCtx.arc(0, -1.8, 2.2, 0, Math.PI * 2); bottomCtx.fill(); bottomCtx.restore(); }
} }, destroy() { skyCanvas.remove(); bottomCanvas.remove(); barStage.destroy(); crestEl?.remove(); }, }; }
function buildEasterVinesSvg(width) {
const w = Math.max(320, Math.round(width)); const rx = Math.max(240, w - TOP_SAFE_RIGHT_PX);
const hangingEgg = (cx, topY, baseCol, bandCol, dotCol, tilt) => (
`<g transform="translate(${cx},${topY}) rotate(${tilt})">` +
`<line x1="0" y1="0" x2="0" y2="5.5" stroke="#e2a8c4" stroke-width="0.8"/>` +
`<ellipse cx="0" cy="11.5" rx="4.4" ry="6.0" fill="${baseCol}" stroke="rgba(120,96,144,0.28)" stroke-width="0.55"/>` +
`<path d="M-4.1 11.2L-2.0 9.6L0 11.4L2.0 9.6L4.1 11.2" stroke="${bandCol}" stroke-width="1.15" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` +
`<circle cx="-1.5" cy="14.2" r="0.8" fill="${dotCol}"/><circle cx="1.6" cy="14.2" r="0.8" fill="${dotCol}"/>` +
`<ellipse cx="-1.5" cy="8.8" rx="0.9" ry="1.8" transform="rotate(-18 -1.5 8.8)" fill="rgba(255,255,255,0.48)"/>` +
`</g>`
);
return (
`<svg viewBox="0 0 ${w} 36" width="${w}" height="36" fill="none" aria-hidden="true">` +
`<g opacity="0.94">` +
`<path d="M0 3C48 5 94 13 154 8C194 5 232 13 276 9" stroke="#5fa876" stroke-width="1.35" stroke-linecap="round"/>` +
`<ellipse cx="46" cy="8" rx="5" ry="2.1" transform="rotate(22 46 8)" fill="#7ec994"/>` +
`<ellipse cx="118" cy="12" rx="4.6" ry="2" transform="rotate(-18 118 12)" fill="#7ec994"/>` +
`<ellipse cx="204" cy="10" rx="4.6" ry="2" transform="rotate(18 204 10)" fill="#7ec994"/>` +
hangingEgg(78, 9, "#ffb8d0", "#ffffff", "#ffe680", -6) +
hangingEgg(162, 8, "#a8e6cf", "#fff0a8", "#ff8fb1", 5) +
hangingEgg(242, 10, "#d9b8ff", "#ffffff", "#a8e6cf", -4) +
`<g transform="translate(128,9) scale(0.85)"><circle cx="0" cy="-2.4" r="2.1" fill="#ffb8d0"/><circle cx="2.3" cy="-0.6" r="2.1" fill="#ffd1e0"/><circle cx="1.4" cy="2" r="2.1" fill="#ffb8d0"/><circle cx="-1.4" cy="2" r="2.1" fill="#ffd1e0"/><circle cx="-2.3" cy="-0.6" r="2.1" fill="#ffb8d0"/><circle cx="0" cy="0" r="1.2" fill="#ffe680"/></g>` +
`</g>` +
`<g transform="translate(${rx},0) scale(-1,1)" opacity="0.94">` +
`<path d="M0 3C46 6 92 13 148 8C182 5 214 12 246 9" stroke="#5fa876" stroke-width="1.35" stroke-linecap="round"/>` +
`<ellipse cx="56" cy="10" rx="4.6" ry="2" transform="rotate(20 56 10)" fill="#7ec994"/>` +
`<ellipse cx="152" cy="9" rx="4.4" ry="2" transform="rotate(-16 152 9)" fill="#7ec994"/>` +
hangingEgg(96, 10, "#ffe896", "#ff96b8", "#ffffff", 6) +
hangingEgg(194, 10, "#a8dcff", "#ffffff", "#d9b8ff", -5) +
`</g>` +
`</svg>`
); }
const EASTER_SPRIG_SVG = `<svg viewBox="0 0 46 24" width="44" height="22" fill="none" aria-hidden="true">
<path d="M43 4C36 6.5 29 9.5 20 11" stroke="#62a878" stroke-width="1.2" stroke-linecap="round" opacity=".75"/><ellipse cx="36" cy="10" rx="3.4" ry="4.6" transform="rotate(14 36 10)" fill="#ffb8d0"/>
<ellipse cx="29" cy="11.5" rx="3.1" ry="4.2" transform="rotate(-12 29 11.5)" fill="#a8e6cf"/><ellipse cx="22.5" cy="11.5" rx="2.4" ry="1.1" transform="rotate(-18 22.5 11.5)" fill="#7dc492"/></svg>`;
function drawPaintedEgg(ctx, x, y, rx, ry, tilt, baseCol, accentCol, pattern = 0) {
ctx.save(); ctx.translate(x, y); ctx.rotate(tilt);
const eggPath = () => {
ctx.beginPath(); ctx.moveTo(0, -ry); ctx.bezierCurveTo(rx * 0.82, -ry, rx * 1.06, -ry * 0.1, rx * 0.96, ry * 0.42); ctx.bezierCurveTo(rx * 0.85, ry * 0.92, rx * 0.45, ry, 0, ry);
ctx.bezierCurveTo(-rx * 0.45, ry, -rx * 0.85, ry * 0.92, -rx * 0.96, ry * 0.42); ctx.bezierCurveTo(-rx * 1.06, -ry * 0.1, -rx * 0.82, -ry, 0, -ry); ctx.closePath(); };
eggPath(); ctx.fillStyle = baseCol; ctx.fill(); ctx.save(); eggPath(); ctx.clip();
if (pattern === 0) {
ctx.strokeStyle = accentCol; ctx.lineWidth = Math.max(1.0, ry * 0.2); ctx.lineJoin = "round"; ctx.beginPath(); ctx.moveTo(-rx * 1.1, 0); ctx.lineTo(-rx * 0.55, -ry * 0.24);
ctx.lineTo(0, ry * 0.08); ctx.lineTo(rx * 0.55, -ry * 0.24); ctx.lineTo(rx * 1.1, 0); ctx.stroke(); ctx.fillStyle = "#ffffff"; ctx.beginPath();
ctx.arc(-rx * 0.35, ry * 0.45, rx * 0.16, 0, Math.PI * 2); ctx.arc(rx * 0.35, ry * 0.45, rx * 0.16, 0, Math.PI * 2); ctx.arc(0, -ry * 0.52, rx * 0.15, 0, Math.PI * 2); ctx.fill();
} else if (pattern === 1) {
ctx.fillStyle = accentCol; ctx.fillRect(-rx * 1.2, -ry * 0.28, rx * 2.4, ry * 0.24); ctx.fillStyle = "#ffffff"; ctx.fillRect(-rx * 1.2, ry * 0.18, rx * 2.4, ry * 0.18);
} else {
ctx.fillStyle = accentCol; const pts = [[-0.4, -0.35], [0.35, -0.25], [-0.1, 0.1], [0.45, 0.32], [-0.45, 0.45]];
for (const [px, py] of pts) { ctx.beginPath(); ctx.arc(px * rx, py * ry, rx * 0.19, 0, Math.PI * 2); ctx.fill(); } }
ctx.fillStyle = "rgba(255, 255, 255, 0.44)"; ctx.beginPath(); ctx.ellipse(-rx * 0.32, -ry * 0.34, rx * 0.18, ry * 0.28, -0.3, 0, Math.PI * 2); ctx.fill(); ctx.restore(); eggPath();
ctx.strokeStyle = "rgba(110, 86, 134, 0.28)"; ctx.lineWidth = 0.65; ctx.stroke(); ctx.restore(); }
function drawEasterBarDiorama(ctx, barX, barW, barY, timeSec, isDark, hopLift = 0) {
if (barW < 220) return; ctx.save(); ctx.translate(barX + 34, barY); ctx.strokeStyle = "#b57f45"; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.arc(0, -9, 10.5, Math.PI, 0, false); ctx.stroke();
drawPaintedEgg(ctx, -5.6, -10.5 - hopLift * 0.4, 3.6, 4.8, -0.26, "#a8e6cf", "#fff0a8", 1);
drawPaintedEgg(ctx, 5.4, -10.5 - hopLift * 0.4, 3.6, 4.8, 0.25, "#d9b8ff", "#ffffff", 2); drawPaintedEgg(ctx, 0, -11.6 - hopLift * 0.6, 4.0, 5.4, 0, "#ffb8d0", "#ffe680", 0);
ctx.fillStyle = "#c9904e"; ctx.beginPath(); ctx.moveTo(-11.5, -7.8); ctx.lineTo(11.5, -7.8); ctx.lineTo(8.8, -0.3); ctx.lineTo(-8.8, -0.3); ctx.closePath(); ctx.fill();
ctx.strokeStyle = "#96622b"; ctx.lineWidth = 0.8; ctx.beginPath(); ctx.moveTo(-10.8, -5.2); ctx.lineTo(10.8, -5.2); ctx.moveTo(-9.8, -2.7); ctx.lineTo(9.8, -2.7);
ctx.moveTo(-5.5, -7.8); ctx.lineTo(-4.4, -0.3); ctx.moveTo(0, -7.8); ctx.lineTo(0, -0.3); ctx.moveTo(5.5, -7.8); ctx.lineTo(4.4, -0.3); ctx.stroke();
drawPaintedEgg(ctx, 18, -5.6 - hopLift, 4.3, 5.8, -0.14, "#a8dcff", "#ff8fb1", 0); drawPaintedEgg(ctx, 26.5, -4.6 - hopLift * 0.7, 3.7, 4.9, 0.2, "#ffe896", "#b88cf5", 2); ctx.restore();
if (barW >= 420) {
drawPaintedEgg(ctx, barX + barW * 0.36, barY - 4.8 - hopLift * 0.8, 3.8, 5.1, -0.18, "#ffb8d0", "#ffffff", 1);
drawPaintedEgg(ctx, barX + barW * 0.64, barY - 4.8 - hopLift * 0.9, 3.8, 5.1, 0.16, "#a8e6cf", "#d9b8ff", 0); }
const wiggle = Math.sin(timeSec * 2.8) * 0.1; const rim = isDark ? "rgba(218, 198, 240, 0.45)" : "rgba(154, 132, 178, 0.55)"; ctx.save(); ctx.translate(barX + barW - 34, barY);
drawPaintedEgg(ctx, -18, -6.5 - hopLift, 5.1, 6.8, -0.12, "#d9b8ff", "#ffe896", 0); ctx.strokeStyle = "#5aa872"; ctx.lineWidth = 1.2;
ctx.beginPath(); ctx.moveTo(-28, 0); ctx.lineTo(-28, -11); ctx.stroke(); ctx.fillStyle = "#ff8fb1";
ctx.beginPath(); ctx.arc(-28, -12.5, 3.1, 0, Math.PI, false); ctx.lineTo(-31, -15); ctx.lineTo(-28, -13.2); ctx.lineTo(-25, -15); ctx.closePath(); ctx.fill(); ctx.translate(0, -hopLift * 1.1);
for (const side of [-1, 1]) {
ctx.save(); ctx.translate(side * 1.7, -11.4); ctx.rotate(side * (0.18 - wiggle)); ctx.fillStyle = "#ffffff"; ctx.strokeStyle = rim; ctx.lineWidth = 0.65;
ctx.beginPath(); ctx.ellipse(0, -3.9, 1.6, 4.7, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
ctx.fillStyle = "#ffb8d0"; ctx.beginPath(); ctx.ellipse(0, -3.8, 0.72, 2.8, 0, 0, Math.PI * 2); ctx.fill(); ctx.restore(); }
ctx.fillStyle = "#ffffff"; ctx.strokeStyle = rim;
ctx.beginPath(); ctx.arc(5.2, -3.0, 2.0, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); // fluffy cotton tail
ctx.beginPath(); ctx.ellipse(0, -4.8, 5.2, 4.7, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.beginPath(); ctx.arc(0, -10.2, 3.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
ctx.fillStyle = "#332a3d"; ctx.beginPath(); ctx.arc(-1.2, -10.6, 0.62, 0, Math.PI * 2); ctx.arc(1.2, -10.6, 0.62, 0, Math.PI * 2); ctx.fill();
ctx.fillStyle = "#ff9bb8"; ctx.beginPath(); ctx.arc(0, -9.5, 0.62, 0, Math.PI * 2); ctx.fill(); ctx.restore(); }
function createEasterExperience({ win, doc }) {
const rand = mulberry32(420); const vinesEl = makeTopBanner(doc, "easter-vines"); const skyCanvas = makeFixedCanvas(doc, "t3plus-holiday-sky", T3PLUS.ambientSnowAttr);
const barStage = createBarStage(win, doc, "t3plus-easter-canvas", 96, 28, true); const bottomCanvas = makeFixedCanvas(doc, "t3plus-floor-snow", T3PLUS.bottomSnowAttr);
let skyCtx = null; let bottomCtx = null; let sprigEl = null; let vw = 0; let lastVinesW = 0; const SKY_H = 160; const BOT_H = 56; const petals = []; const barPops = []; let hopEnergy = 0; const tufts = [];
const eggThemes = [ ["#ffb8d0", "#ffffff", 0], ["#a8e6cf", "#fff0a8", 1], ["#d9b8ff", "#ffffff", 2], ["#a8dcff", "#ff8fb1", 0], ["#ffe896", "#c496ff", 1], ["#ffc4a8", "#ffffff", 2], ];
function initMeadow(width) {
petals.length = 0; const pCols = ["#ffb8d0", "#d9b8ff", "#a8e6cf", "#fff0a8", "#a8dcff"];
for (let i = 0; i < 16; i += 1) {
petals.push({ x: rand() * width, y: rand() * SKY_H, vy: 10 + rand() * 12, vx: (rand() - 0.5) * 10, rot: rand() * 6.28, vrot: (rand() - 0.5) * 2.2, r: 2.2 + rand() * 1.6, col: pCols[i % pCols.length], ph: rand() * 6.28 });
}
tufts.length = 0; const count = Math.max(18, Math.min(38, Math.round(width / 40)));
for (let i = 0; i < count; i += 1) { tufts.push({ x: (i + 0.25 + rand() * 0.5) * (width / count), height: 9 + rand() * 10, ph: rand() * 6.28,
flower: i % 3 === 0 ? ["#ffb8d0", "#fff0a8", "#d9b8ff", "#ffffff"][i % 4] : null, egg: i % 3 === 1 ? { theme: eggThemes[i % eggThemes.length], tilt: (rand() - 0.5) * 0.42, scale: 0.9 + rand() * 0.25 } : null,
}); } }
function popEasterSparkles(count) {
hopEnergy = Math.min(1, hopEnergy + (count > 5 ? 0.95 : 0.42)); const st = barStage.sync(); if (!st || !st.hasBar) return; const cols = ["#ffb8d0", "#a8e6cf", "#d9b8ff", "#ffe896", "#a8dcff"];
for (let i = 0; i < count; i += 1) {
if (barPops.length >= 28) break;
barPops.push({ x: st.barX + rand() * st.barW, y: st.barY - 6, vx: (rand() - 0.5) * 48, vy: -(22 + rand() * 34), life: 0, max: 0.6 + rand() * 0.35, r: 2.0 + rand() * 1.2, col: cols[Math.floor(rand() * cols.length)] });
} }
function syncDom() {
if (!doc.body) return; const nextVw = Math.round(win.innerWidth || doc.documentElement.clientWidth || 0);
if (nextVw > 0) {
if (!vinesEl.isConnected) doc.body.appendChild(vinesEl);
if (Math.abs(nextVw - lastVinesW) >= 24) { lastVinesW = nextVw; vinesEl.innerHTML = buildEasterVinesSvg(nextVw); }
if (!skyCanvas.isConnected) doc.body.appendChild(skyCanvas); if (!bottomCanvas.isConnected) doc.body.appendChild(bottomCanvas);
if (nextVw !== vw || !skyCtx || !bottomCtx) { vw = nextVw; skyCtx = setupCanvas1x(skyCanvas, vw, SKY_H); bottomCtx = setupCanvas1x(bottomCanvas, vw, BOT_H); initMeadow(vw); } }
barStage.sync(); const card = doc.querySelector(T3_SELECTORS.threadDetailsCard);
if (card) {
if (!sprigEl) sprigEl = makeAccentEl(doc, "t3plus-easter-sprig", "easter-sprig", EASTER_SPRIG_SVG); if (sprigEl.parentElement !== card) card.appendChild(sprigEl);
} else if (sprigEl?.isConnected) sprigEl.remove(); }
return { sync: syncDom, isActive: () => hopEnergy > 0.02 || barPops.length > 0, onType() { popEasterSparkles(3); }, onSend() { popEasterSparkles(12); }, tick(timeSec, dt, isDark) {
if (dt > 0 && hopEnergy > 0) hopEnergy = Math.max(0, hopEnergy - dt * 2.4);
if (skyCtx && vw > 0) {
skyCtx.clearRect(0, 0, vw, SKY_H);
for (const p of petals) {
if (dt > 0) {
p.y += p.vy * dt; p.x += (p.vx + Math.sin(timeSec * 1.8 + p.ph) * 8) * dt; p.rot += p.vrot * dt;
if (p.y > SKY_H + 6) { p.y = -6; p.x = rand() * vw; }
if (p.x < -8) p.x = vw + 6; if (p.x > vw + 8) p.x = -6; }
const fade = smoothstep(0, 22, p.y) * (1 - smoothstep(SKY_H * 0.58, SKY_H, p.y)); if (fade <= 0.02) continue;
skyCtx.save(); skyCtx.translate(p.x, p.y); skyCtx.rotate(p.rot); skyCtx.globalAlpha = fade * 0.78; skyCtx.fillStyle = p.col;
skyCtx.beginPath(); skyCtx.ellipse(0, 0, p.r * 1.25, p.r * 0.65, 0, 0, Math.PI * 2); skyCtx.fill(); skyCtx.restore(); } }
const st = barStage.get(timeSec);
if (st) {
st.ctx.clearRect(0, 0, st.cw, st.ch); const hopLift = Math.sin(hopEnergy * Math.PI) * 5.2; if (st.hasBar) drawEasterBarDiorama(st.ctx, st.barX, st.barW, st.barY, timeSec, isDark, hopLift);
for (let i = barPops.length - 1; i >= 0; i -= 1) {
const p = barPops[i];
if (dt > 0) { p.life += dt; if (p.life >= p.max) { barPops.splice(i, 1); continue; } p.vy += 80 * dt; p.x += p.vx * dt; p.y += p.vy * dt; }
st.ctx.save(); st.ctx.globalAlpha = clamp01(1 - p.life / p.max); st.ctx.fillStyle = p.col;
st.ctx.beginPath(); st.ctx.ellipse(p.x, p.y, p.r * 1.1, p.r * 0.75, p.life * 4, 0, Math.PI * 2); st.ctx.fill(); st.ctx.restore(); } }
if (bottomCtx && vw > 0) {
bottomCtx.clearRect(0, 0, vw, BOT_H); bottomCtx.save(); bottomCtx.lineCap = "round";
for (const t of tufts) {
const sway = Math.sin(timeSec * 1.9 + t.ph) * 2.2;
if (t.egg) { const [base, acc, pat] = t.egg.theme; drawPaintedEgg(bottomCtx, t.x + 5, BOT_H - 6.2 * t.egg.scale, 4.6 * t.egg.scale, 6.2 * t.egg.scale, t.egg.tilt, base, acc, pat); }
bottomCtx.strokeStyle = isDark ? "rgba(118, 198, 146, 0.8)" : "rgba(76, 152, 102, 0.76)"; bottomCtx.lineWidth = 1.25;
for (const dx of [-3.4, 0, 3.4]) {
const bh = t.height * (dx === 0 ? 1 : 0.74);
bottomCtx.beginPath(); bottomCtx.moveTo(t.x + dx, BOT_H); bottomCtx.quadraticCurveTo(t.x + dx + sway * 0.5, BOT_H - bh * 0.55, t.x + dx + sway + dx * 0.6, BOT_H - bh); bottomCtx.stroke(); }
if (t.flower) {
bottomCtx.fillStyle = t.flower; bottomCtx.beginPath(); bottomCtx.arc(t.x + sway, BOT_H - t.height - 1.2, 2.4, 0, Math.PI * 2); bottomCtx.fill();
bottomCtx.fillStyle = "#ffe680"; bottomCtx.beginPath(); bottomCtx.arc(t.x + sway, BOT_H - t.height - 1.2, 0.95, 0, Math.PI * 2); bottomCtx.fill(); } }
bottomCtx.restore(); }
}, destroy() { vinesEl.remove(); skyCanvas.remove(); barStage.destroy(); bottomCanvas.remove(); sprigEl?.remove(); }, }; }
function buildThanksgivingGarlandSvg(width) {
const w = Math.max(320, Math.round(width)); const endX = Math.max(160, w - TOP_SAFE_RIGHT_PX); const swags = Math.max(2, Math.round(endX / 250)); const swagW = endX / swags; const sag = 9; let wireD = `M 0 1`;
for (let s = 0; s < swags; s += 1) { const x0 = s * swagW; const x1 = (s + 1) * swagW; wireD += ` Q ${((x0 + x1) * 0.5).toFixed(1)} ${(1 + sag * 2).toFixed(1)} ${x1.toFixed(1)} 1`; }
const leafColors = ["#d96424", "#e89c2e", "#b83b22", "#d47d28", "#8ca854"]; const items = [];
for (let x = 32, idx = 0; x < endX - 24; x += 58, idx += 1) {
const s = Math.min(swags - 1, Math.floor(x / swagW)); const u = (x - s * swagW) / swagW; const y = 1 + 4 * sag * u * (1 - u); const tilt = ((u - 0.5) * 26).toFixed(1);
const col = leafColors[idx % leafColors.length];
if (idx % 3 === 2) {
items.push(`<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${tilt})"><line x1="0" y1="0" x2="0" y2="2" stroke="#6b4120" stroke-width="0.9"/><path d="M-3.2 2.4C-3.2 0.8 3.2 0.8 3.2 2.4L2.8 4.2H-2.8Z" fill="#784b26"/><path d="M-2.5 4.2h5c0 3.0-1.1 5.0-2.5 5.8C-1.4 9.2-2.5 7.2-2.5 4.2Z" fill="#c97d32"/></g>`);
} else if (idx % 2 === 0) {
items.push(`<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${tilt})"><line x1="0" y1="0" x2="0" y2="3.2" stroke="#7a3b18" stroke-width="0.85"/><path d="M0 3.0L1.1 3.6L4.2 3.0L3.0 5.6L6.4 6.2L4.6 8.2L5.6 9.8L2.6 9.6L2.8 11.4L1.5 10.6L0 13.6L-1.5 10.6L-2.8 11.4L-2.6 9.6L-5.6 9.8L-4.6 8.2L-6.4 6.2L-3.0 5.6L-4.2 3.0L-1.1 3.6Z" fill="${col}" stroke="rgba(90,32,12,0.35)" stroke-width="0.45"/><path d="M0 3.4V12.2M0 6.8L4.2 7.0M0 6.8L-4.2 7.0" stroke="rgba(255,228,162,0.48)" stroke-width="0.55" stroke-linecap="round"/></g>`);
} else {
items.push(`<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${tilt})"><line x1="0" y1="0" x2="0" y2="3.0" stroke="#7a3b18" stroke-width="0.85"/><path d="M0 2.8C1.2 2.4 3.4 3.6 2.6 5.4C4.6 5.6 4.8 8.2 2.6 8.8C4.4 9.8 3.6 12.0 1.4 11.6C2.0 13.0 0.8 14.0 0 14.2C-0.8 14.0-2.0 13.0-1.4 11.6C-3.6 12.0-4.4 9.8-2.6 8.8C-4.8 8.2-4.6 5.6-2.6 5.4C-3.4 3.6-1.2 2.4 0 2.8Z" fill="${col}" stroke="rgba(90,32,12,0.35)" stroke-width="0.45"/><line x1="0" y1="3.4" x2="0" y2="12.8" stroke="rgba(255,228,162,0.48)" stroke-width="0.55" stroke-linecap="round"/></g>`);
} }
return `<svg viewBox="0 0 ${w} 32" width="${w}" height="32" fill="none" aria-hidden="true"><path d="${wireD}" stroke="rgba(142, 92, 46, 0.62)" stroke-width="1.2" stroke-linecap="round"/>${items.join("")}</svg>`;
}
const THANKSGIVING_SEAL_SVG = `<svg viewBox="0 0 28 28" width="24" height="24" fill="none" aria-hidden="true">
<path d="M14 3l2.6 5.2 5.6-.9-2.8 4.8 4 3.2-5.9.9-1.6 3.6-1.9-2.8-1.9 2.8-1.6-3.6-5.9-.9 4-3.2-2.8-4.8 5.6.9L14 3Z" fill="#d96424" opacity="0.78"/>
<path d="M14 6.5v16" stroke="#ffd282" stroke-width="1" stroke-linecap="round" opacity="0.78"/></svg>`;
function drawThanksgivingBarDiorama(ctx, barX, barW, barY, timeSec, isDark) {
if (barW < 220) return; ctx.save(); ctx.translate(barX + 32, barY); const sway = Math.sin(timeSec * 1.6) * 0.06; ctx.save(); ctx.translate(-12, 0); ctx.rotate(sway);
ctx.strokeStyle = "#d99d36"; ctx.lineWidth = 1.1; ctx.lineCap = "round";
for (const ang of [-0.26, 0, 0.26]) {
ctx.save(); ctx.rotate(ang); ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -16); ctx.stroke(); ctx.fillStyle = "#f2c65e";
for (let j = 0; j < 3; j += 1) { const gy = -9.5 - j * 2.5; ctx.beginPath(); ctx.ellipse(-1.4, gy, 1.3, 0.75, -0.5, 0, Math.PI * 2); ctx.ellipse(1.4, gy, 1.3, 0.75, 0.5, 0, Math.PI * 2); ctx.fill(); }
ctx.restore(); }
ctx.strokeStyle = "#c94426"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(-2.8, -4.6); ctx.lineTo(2.8, -4.6); ctx.stroke(); ctx.restore();
ctx.strokeStyle = "#4b6b38"; ctx.lineWidth = 1.5; ctx.lineCap = "round"; ctx.beginPath(); ctx.moveTo(2, -11); ctx.quadraticCurveTo(3.5, -14, 5, -14.2); ctx.stroke();
ctx.fillStyle = "#d4621e"; ctx.beginPath(); ctx.ellipse(-1.6, -6.2, 3.6, 5.2, 0, 0, Math.PI * 2); ctx.ellipse(5.6, -6.2, 3.6, 5.2, 0, 0, Math.PI * 2); ctx.fill();
ctx.fillStyle = "#eb7c28"; ctx.beginPath(); ctx.ellipse(2, -6.2, 4.0, 5.5, 0, 0, Math.PI * 2); ctx.fill();
ctx.fillStyle = "#f2cf78"; ctx.beginPath(); ctx.ellipse(11, -3.8, 3.2, 3.8, 0.16, 0, Math.PI * 2); ctx.fill(); ctx.restore(); ctx.save(); ctx.translate(barX + barW - 30, barY);
ctx.strokeStyle = "#b84a28"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(5.5, -5.5, 2.8, -Math.PI * 0.5, Math.PI * 0.5, false); ctx.stroke(); ctx.fillStyle = "#c9582a";
ctx.beginPath(); ctx.roundRect?.(-5.5, -10.5, 11, 10, 2); if (!ctx.roundRect) ctx.rect(-5.5, -10.5, 11, 10); ctx.fill(); ctx.fillStyle = "#f5d498"; ctx.fillRect(-5.5, -10.5, 11, 1.8);
ctx.strokeStyle = isDark ? "rgba(255, 232, 198, 0.52)" : "rgba(168, 128, 92, 0.48)"; ctx.lineWidth = 1.05; ctx.lineCap = "round";
for (let i = 0; i < 2; i += 1) {
const ox = -2 + i * 4; const wave = Math.sin(timeSec * 2.4 + i * 1.8) * 1.8; ctx.beginPath(); ctx.moveTo(ox, -12.5); ctx.quadraticCurveTo(ox + wave, -16.5, ox - wave * 0.6, -21); ctx.stroke(); }
ctx.restore(); }
function createThanksgivingExperience({ win, doc }) {
const rand = mulberry32(1126); const garlandEl = makeTopBanner(doc, "thanksgiving-garland"); const skyCanvas = makeFixedCanvas(doc, "t3plus-holiday-sky", T3PLUS.ambientSnowAttr);
const bottomCanvas = makeFixedCanvas(doc, "t3plus-floor-snow", T3PLUS.bottomSnowAttr); const barStage = createBarStage(win, doc, "t3plus-tg-bar", 84, 24); let skyCtx = null;
let bottomCtx = null; let sealEl = null; let vw = 0; let lastGarlandW = 0; const SKY_H = 195; const BOT_H = 148; const skyLeaves = []; const bottomLeaves = [];
let gustRibbon = null; let nextGust = 32 + rand() * 20;
function initAmbient(width) {
const cols = ["#d95b22", "#eb9e2e", "#b5361e", "#d47a26", "#e08428", "#9e3418", "#c9461d"]; skyLeaves.length = 0;
for (let i = 0; i < 6; i += 1) { skyLeaves.push({ x: rand() * width, y: rand() * SKY_H, vx: 12 + rand() * 16, vy: 7 + rand() * 9,
rot: rand() * 6.28, vrot: (rand() - 0.5) * 1.8, flip: rand() * 6.28, vflip: 1.4 + rand() * 1.8,
size: 5.4 + rand() * 4.0, col: cols[Math.floor(rand() * cols.length)], species: Math.floor(rand() * 3), ph: rand() * 6.28, gust: false, }); }
bottomLeaves.length = 0; const clusterCount = Math.max(3, Math.min(6, Math.round(width / 260))); const clusters = [];
for (let c = 0; c < clusterCount; c += 1) { clusters.push(40 + rand() * Math.max(80, width - 80)); }
const count = Math.max(16, Math.min(28, Math.round(width / 62)));
for (let i = 0; i < count; i += 1) {
const inCluster = rand() < 0.72;
const cx = inCluster
? clusters[Math.floor(rand() * clusters.length)] + (rand() + rand() - 1) * 76
: 18 + rand() * Math.max(40, width - 36); const x = Math.max(14, Math.min(width - 14, cx)); const baseY = BOT_H - 3 - Math.pow(rand(), 1.35) * 13; const restRot = (rand() - 0.5) * Math.PI * 1.9;
bottomLeaves.push({ x, baseY, y: baseY, vx: 0, vy: 0, rot: restRot, restRot, glideBaseRot: restRot, vrot: 0, fallTime: 0, swayPhase: rand() * 6.28, swayFreq: 2.1 + rand() * 1.5, swayAmp: 20 + rand() * 24,
terminalVy: 15 + rand() * 10, restFlip: 0.74 + rand() * 0.26, size: 5.0 + rand() * 5.2, col: cols[Math.floor(rand() * cols.length)],
species: Math.floor(rand() * 3), alpha: 0.78 + rand() * 0.2, ph: rand() * 6.28, });
} }
function triggerGust() {
if (vw < 200) return; const cols = ["#d95b22", "#eb9e2e", "#b5361e", "#d47a26", "#e08428", "#c9461d"];
gustRibbon = { x: -120, y: 48 + rand() * 58, speed: 210 + rand() * 50, amp: 14 + rand() * 8, ph: rand() * 6.28 };
for (let i = 0; i < 5; i += 1) {
if (skyLeaves.length >= 16) break;
skyLeaves.push({ x: -24 - rand() * 160, y: 22 + rand() * 115, vx: 95 + rand() * 70, vy: 8 + rand() * 16, rot: rand() * 6.28, vrot: (rand() - 0.5) * 4.2, flip: rand() * 6.28, vflip: 2.4 + rand() * 2.8,
size: 5.8 + rand() * 4.0, col: cols[Math.floor(rand() * cols.length)], species: Math.floor(rand() * 3), ph: rand() * 6.28, gust: true, }); }
nextGust = 80 + rand() * 50; }
function rustleBottomLeaves(strength = 1) {
for (const lf of bottomLeaves) {
if (rand() < 0.34) {
const heightDamp = lf.y < lf.baseY - 45 ? 0.35 : 1; lf.vy = Math.max(-92, lf.vy - (38 + rand() * 42) * strength * heightDamp);
lf.vx = Math.max(-64, Math.min(64, lf.vx + (rand() - 0.38) * 42 * strength)); lf.vrot = (rand() - 0.5) * 3.4; lf.fallTime = 0; lf.glideBaseRot = (rand() - 0.5) * Math.PI * 1.5; lf.swayPhase = rand() * 6.28;
} } }
function drawBotanicalLeaf(ctx, x, y, rot, scaleY, s, col, alpha, species) {
ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.scale(1, scaleY); ctx.globalAlpha = alpha; ctx.fillStyle = col; ctx.strokeStyle = "rgba(84, 30, 10, 0.36)"; ctx.lineWidth = 0.55;
if (species === 0) {
ctx.beginPath();
ctx.moveTo(0, -s * 1.08); // top central tip
ctx.lineTo(s * 0.24, -s * 0.58); ctx.lineTo(s * 0.42, -s * 0.68); ctx.lineTo(s * 0.36, -s * 0.32);
ctx.lineTo(s * 0.96, -s * 0.34); // right main lobe tip
ctx.lineTo(s * 0.72, -s * 0.02); ctx.lineTo(s * 0.88, s * 0.16); ctx.lineTo(s * 0.42, s * 0.22);
ctx.lineTo(s * 0.58, s * 0.56); // right basal lobe tip
ctx.lineTo(s * 0.14, s * 0.48); ctx.lineTo(0, s * 0.56); ctx.lineTo(-s * 0.14, s * 0.48);
ctx.lineTo(-s * 0.58, s * 0.56); // left basal lobe tip
ctx.lineTo(-s * 0.42, s * 0.22); ctx.lineTo(-s * 0.88, s * 0.16); ctx.lineTo(-s * 0.72, -s * 0.02);
ctx.lineTo(-s * 0.96, -s * 0.34); // left main lobe tip
ctx.lineTo(-s * 0.36, -s * 0.32); ctx.lineTo(-s * 0.42, -s * 0.68); ctx.lineTo(-s * 0.24, -s * 0.58); ctx.closePath(); ctx.fill(); ctx.stroke();
ctx.strokeStyle = "rgba(255, 224, 152, 0.52)"; ctx.lineWidth = 0.65; ctx.lineCap = "round"; ctx.beginPath(); ctx.moveTo(0, s * 0.52); ctx.lineTo(0, -s * 0.84);
ctx.moveTo(0, s * 0.28); ctx.lineTo(s * 0.72, -s * 0.24); ctx.moveTo(0, s * 0.28); ctx.lineTo(-s * 0.72, -s * 0.24); ctx.moveTo(0, s * 0.44); ctx.lineTo(s * 0.44, s * 0.46);
ctx.moveTo(0, s * 0.44); ctx.lineTo(-s * 0.44, s * 0.46); ctx.stroke(); ctx.strokeStyle = "#7a3b18"; ctx.lineWidth = 0.9;
ctx.beginPath(); ctx.moveTo(0, s * 0.52); ctx.quadraticCurveTo(s * 0.08, s * 0.85, s * 0.18, s * 1.04); ctx.stroke();
} else if (species === 1) {
ctx.beginPath(); ctx.moveTo(0, -s * 1.12); ctx.bezierCurveTo(s * 0.28, -s * 1.1, s * 0.34, -s * 0.82, s * 0.22, -s * 0.68);
ctx.bezierCurveTo(s * 0.58, -s * 0.76, s * 0.68, -s * 0.38, s * 0.36, -s * 0.22); ctx.bezierCurveTo(s * 0.72, -s * 0.2, s * 0.72, s * 0.18, s * 0.34, s * 0.26);
ctx.bezierCurveTo(s * 0.56, s * 0.36, s * 0.44, s * 0.66, s * 0.14, s * 0.6); ctx.lineTo(0, s * 0.68); ctx.lineTo(-s * 0.14, s * 0.6);
ctx.bezierCurveTo(-s * 0.44, s * 0.66, -s * 0.56, s * 0.36, -s * 0.34, s * 0.26); ctx.bezierCurveTo(-s * 0.72, s * 0.18, -s * 0.72, -s * 0.2, -s * 0.36, -s * 0.22);
ctx.bezierCurveTo(-s * 0.68, -s * 0.38, -s * 0.58, -s * 0.76, -s * 0.22, -s * 0.68); ctx.bezierCurveTo(-s * 0.34, -s * 0.82, -s * 0.28, -s * 1.1, 0, -s * 1.12); ctx.closePath();
ctx.fill(); ctx.stroke(); ctx.strokeStyle = "rgba(255, 224, 152, 0.5)"; ctx.lineWidth = 0.65; ctx.lineCap = "round"; ctx.beginPath();
ctx.moveTo(0, s * 0.62); ctx.lineTo(0, -s * 0.92); ctx.moveTo(0, 0.08 * s); ctx.lineTo(s * 0.45, -s * 0.05); ctx.moveTo(0, 0.08 * s); ctx.lineTo(-s * 0.45, -s * 0.05);
ctx.moveTo(0, -0.36 * s); ctx.lineTo(s * 0.42, -s * 0.48); ctx.moveTo(0, -0.36 * s); ctx.lineTo(-s * 0.42, -s * 0.48); ctx.stroke();
ctx.strokeStyle = "#7a3b18"; ctx.lineWidth = 0.9; ctx.beginPath(); ctx.moveTo(0, s * 0.64); ctx.quadraticCurveTo(-s * 0.06, s * 0.9, -s * 0.14, s * 1.06); ctx.stroke();
} else {
ctx.beginPath(); ctx.moveTo(0, -s * 1.06); ctx.bezierCurveTo(s * 0.34, -s * 0.62, s * 0.68, -s * 0.12, s * 0.52, s * 0.36); ctx.quadraticCurveTo(s * 0.32, s * 0.66, 0, s * 0.62);
ctx.quadraticCurveTo(-s * 0.32, s * 0.66, -s * 0.52, s * 0.36); ctx.bezierCurveTo(-s * 0.68, -s * 0.12, -s * 0.34, -s * 0.62, 0, -s * 1.06); ctx.closePath();
ctx.fill(); ctx.stroke(); ctx.strokeStyle = "rgba(255, 232, 168, 0.52)"; ctx.lineWidth = 0.62; ctx.lineCap = "round"; ctx.beginPath();
ctx.moveTo(0, s * 0.58); ctx.lineTo(0, -s * 0.88); ctx.moveTo(0, s * 0.24); ctx.lineTo(s * 0.34, s * 0.02); ctx.moveTo(0, s * 0.24); ctx.lineTo(-s * 0.34, s * 0.02);
ctx.moveTo(0, -s * 0.16); ctx.lineTo(s * 0.28, -s * 0.36); ctx.moveTo(0, -s * 0.16); ctx.lineTo(-s * 0.28, -s * 0.36); ctx.stroke();
ctx.strokeStyle = "#7a3b18"; ctx.lineWidth = 0.85; ctx.beginPath(); ctx.moveTo(0, s * 0.6); ctx.quadraticCurveTo(s * 0.06, s * 0.86, s * 0.14, s * 1.02); ctx.stroke(); }
ctx.restore(); }
function syncDom() {
const nextW = Math.round(win.innerWidth || doc.documentElement.clientWidth || 0); if (nextW <= 0 || !doc.body) return; if (!garlandEl.isConnected) doc.body.appendChild(garlandEl);
if (Math.abs(nextW - lastGarlandW) >= 24) { lastGarlandW = nextW; garlandEl.innerHTML = buildThanksgivingGarlandSvg(nextW); }
if (!skyCanvas.isConnected) doc.body.appendChild(skyCanvas); if (!bottomCanvas.isConnected) doc.body.appendChild(bottomCanvas);
if (nextW !== vw || !skyCtx || !bottomCtx) { vw = nextW; skyCtx = setupCanvas1x(skyCanvas, vw, SKY_H); bottomCtx = setupCanvas1x(bottomCanvas, vw, BOT_H); initAmbient(vw); }
barStage.sync(); const card = doc.querySelector(T3_SELECTORS.threadDetailsCard);
if (card) {
if (!sealEl) sealEl = makeAccentEl(doc, "t3plus-tg-seal", "thanksgiving-seal", THANKSGIVING_SEAL_SVG); if (sealEl.parentElement !== card) card.appendChild(sealEl);
} else if (sealEl?.isConnected) sealEl.remove(); }
return { sync: syncDom, isActive: () => Boolean(gustRibbon) || bottomLeaves.some((lf) => lf.y < lf.baseY - 1), onType() { rustleBottomLeaves(0.85); },
onSend() { rustleBottomLeaves(1.25); }, tick(timeSec, dt, isDark) {
if (dt > 0) { nextGust -= dt; if (nextGust <= 0 && !gustRibbon) triggerGust(); }
if (skyCtx && vw > 0) {
skyCtx.clearRect(0, 0, vw, SKY_H);
if (gustRibbon) {
if (dt > 0) gustRibbon.x += gustRibbon.speed * dt; const fade = smoothstep(-80, 120, gustRibbon.x) * (1 - smoothstep(vw - 140, vw + 140, gustRibbon.x));
if (fade > 0.01) {
skyCtx.save(); skyCtx.globalAlpha = fade * (isDark ? 0.26 : 0.22); skyCtx.strokeStyle = isDark ? "#ffd68a" : "#c97a28"; skyCtx.lineWidth = 1.4; skyCtx.lineCap = "round"; skyCtx.beginPath();
for (let i = 0; i <= 14; i += 1) {
const rx = gustRibbon.x - i * 12; const ry = gustRibbon.y + Math.sin(rx * 0.018 + gustRibbon.ph) * gustRibbon.amp; if (i === 0) skyCtx.moveTo(rx, ry); else skyCtx.lineTo(rx, ry); }
skyCtx.stroke(); skyCtx.restore(); }
if (gustRibbon.x > vw + 200) gustRibbon = null; }
for (let i = skyLeaves.length - 1; i >= 0; i -= 1) {
const lf = skyLeaves[i];
if (dt > 0) { lf.x += lf.vx * dt; lf.y += (lf.vy + Math.sin(timeSec * 3.2 + lf.ph) * (lf.gust ? 24 : 10)) * dt; lf.rot += lf.vrot * dt; lf.flip += lf.vflip * dt; }
if (lf.x > vw + 24 || lf.y > SKY_H + 24) { if (lf.gust) { skyLeaves.splice(i, 1); continue; } lf.x = -12; lf.y = rand() * (SKY_H * 0.65); }
const fade = smoothstep(-10, 40, lf.x) * (1 - smoothstep(vw - 60, vw + 18, lf.x)) * (1 - smoothstep(SKY_H - 35, SKY_H, lf.y)); if (fade <= 0.02) continue;
drawBotanicalLeaf(skyCtx, lf.x, lf.y, lf.rot, 0.38 + 0.62 * Math.abs(Math.cos(lf.flip)), lf.size, lf.col, fade * 0.92, lf.species); } }
const st = barStage.get(timeSec);
if (st) { st.ctx.clearRect(0, 0, st.cw, st.ch); drawThanksgivingBarDiorama(st.ctx, st.barX, st.barW, st.barY, timeSec, isDark); }
if (bottomCtx && vw > 0) {
bottomCtx.clearRect(0, 0, vw, BOT_H);
for (const lf of bottomLeaves) {
const airborne = lf.y < lf.baseY - 0.5 || lf.vy < 0;
if (dt > 0 && airborne) {
lf.swayPhase += lf.swayFreq * dt;
if (lf.vy < 0) {
lf.fallTime = 0; lf.vy *= Math.exp(-3.4 * dt); lf.vy += (lf.y < 34 ? 95 : 42) * dt; lf.vx *= Math.exp(-2.2 * dt); lf.x += lf.vx * dt; lf.y += lf.vy * dt; lf.rot += lf.vrot * dt;
} else {
lf.fallTime += dt; const fallBlend = smoothstep(0, 0.38, lf.fallTime); const swing = Math.sin(lf.swayPhase); const swingRate = Math.cos(lf.swayPhase);
const targetVy = lf.terminalVy * (0.44 + 0.56 * Math.abs(swingRate)); lf.vy += (targetVy - lf.vy) * Math.min(1, dt * 3.8); lf.vx *= Math.exp(-2.6 * dt);
const glideVx = swing * lf.swayAmp * fallBlend; lf.x += (lf.vx + glideVx) * dt; lf.y += lf.vy * dt; const targetTilt = lf.glideBaseRot + swing * 0.58 * fallBlend;
lf.rot += (targetTilt - lf.rot) * Math.min(1, dt * 3.4); }
if (lf.y < 18) { lf.y = 18; if (lf.vy < 0) lf.vy = 1; }
if (lf.y >= lf.baseY) { lf.y = lf.baseY; lf.vy = 0; lf.vx = 0; lf.vrot = 0; lf.fallTime = 0; lf.restRot = lf.rot; }
if (lf.x < 14) { lf.x = 14; lf.vx = Math.abs(lf.vx) * 0.4; }
if (lf.x > vw - 14) { lf.x = vw - 14; lf.vx = -Math.abs(lf.vx) * 0.4; } }
const heightFrac = clamp01((lf.baseY - lf.y) / 14); const flutterFlip = 0.56 + 0.44 * Math.abs(Math.cos(lf.swayPhase * 0.85)); const flipScale = lf.restFlip + (flutterFlip - lf.restFlip) * heightFrac;
const drawRot = airborne
? lf.rot
: lf.rot + Math.sin(timeSec * 1.4 + lf.ph) * 0.04; drawBotanicalLeaf(bottomCtx, lf.x, lf.y, drawRot, flipScale, lf.size, lf.col, lf.alpha, lf.species); }
} }, destroy() { garlandEl.remove(); skyCanvas.remove(); bottomCanvas.remove(); barStage.destroy(); sealEl?.remove(); }, }; }
function createDeskShelfExperience({ win, doc }) {
const STAGE_H = 54; const PAD_X = 16; const canvas = makeFixedCanvas(doc, "t3plus-holiday-burst t3plus-desk-shelf", T3PLUS.snowAttr); let ctx = null; let lastKey = ""; let cw = 0;
let ch = STAGE_H; let barX = PAD_X; let barW = 0; let barY = STAGE_H - 10; let hasBar = false; let lastSyncSec = -1; let typingEnergy = 0; let streaming = false;
let lastStreamCheckTs = -999; let steamPhase = 0;
function syncCanvas() {
if (!doc.body) return null; const r = findBarStageRect(doc);
if (!r) {
if (canvas.isConnected) canvas.style.display = "none"; hasBar = false; barW = 0;
return null; }
if (!canvas.isConnected) doc.body.appendChild(canvas); canvas.style.display = "block"; hasBar = true; const cssW = Math.round(r.width); const vBarW = Math.max(222, cssW); const scale = cssW / vBarW;
const cssH = Math.max(24, Math.round(STAGE_H * scale)); const left = Math.round(r.left); const top = Math.round(r.bottom - cssH);
const dpr = Math.max(1, Math.min(2, Number(win.devicePixelRatio) || 2)); const key = `${left}:${top}:${cssW}:${cssH}:${vBarW}:${dpr}`; barX = 0; barW = vBarW; barY = STAGE_H - 3;
if (key !== lastKey || !ctx) {
lastKey = key; cw = vBarW; ch = STAGE_H; canvas.style.left = `${left}px`; canvas.style.top = `${top}px`; canvas.style.width = `${cssW}px`; canvas.style.height = `${cssH}px`;
const pw = Math.max(1, Math.round(cssW * dpr)); const ph = Math.max(1, Math.round(cssH * dpr)); if (canvas.width !== pw) canvas.width = pw; if (canvas.height !== ph) canvas.height = ph;
try {
ctx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
} catch { ctx = null; }
if (ctx) ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0); }
return ctx ? { ctx, cw, ch, barX, barW, barY, hasBar } : null; }
function checkStreaming() {
try {
streaming = Boolean(
doc.querySelector('button[aria-label*="Stop" i], [data-chat-composer-stop="true"], [data-composer-streaming="true"]')
); const titleInput = doc.querySelector('[data-chat-header] input[aria-label="Thread title"]'); const titleEl = doc.querySelector('[data-chat-header] [aria-label="Thread title"]');
const actionsBtn = doc.querySelector('[data-chat-header] button[aria-label^="Thread actions for "]');
const rawTitle = (
(titleInput && typeof titleInput.value === "string" ? titleInput.value : "")
|| titleEl?.textContent
|| actionsBtn?.getAttribute?.("aria-label")?.replace(/^Thread actions for\s+/i, "")
|| ""
).trim(); if (rawTitle) liveTitle = rawTitle; const triggers = doc.querySelectorAll('[data-chat-composer-form="true"] button[aria-haspopup], [data-slot="composer-host"] button[aria-haspopup]');
for (const btn of triggers) {
const aria = (btn.getAttribute?.("aria-label") || "").trim(); if (/^(permissions|reasoning|effort|speed|mode|attach)/i.test(aria)) continue; const txt = (btn.textContent || "").replace(/\s+/g, " ").trim();
if (txt && txt.length >= 2 && txt.length <= 42 && !/^(auto|default|low|medium|high|xhigh|off|on)$/i.test(txt)) { liveModel = txt; break; } }
} catch { streaming = false; } }
function rrect(c, x, y, w, h, r) {
const rr = Math.min(r, w / 2, h / 2); c.beginPath(); c.moveTo(x + rr, y); c.lineTo(x + w - rr, y); c.quadraticCurveTo(x + w, y, x + w, y + rr); c.lineTo(x + w, y + h - rr);
c.quadraticCurveTo(x + w, y + h, x + w - rr, y + h); c.lineTo(x + rr, y + h); c.quadraticCurveTo(x, y + h, x, y + h - rr); c.lineTo(x, y + rr); c.quadraticCurveTo(x, y, x + rr, y); c.closePath(); }
let leafAngle = 0; let leafVel = 0;
function drawLeftCozy(c, lx, y0, isDark, t) {
c.save(); c.translate(lx, y0); const active = streaming || typingEnergy > 0.15; const breath = 0.93 + 0.07 * Math.sin(t * 1.25); const warmBoost = active ? 0.08 : 0;
const halo = c.createRadialGradient(13, -17, 1.5, 22, -2, 42);
halo.addColorStop(0, isDark ? `rgba(255, 222, 150, ${((0.3 + warmBoost) * breath).toFixed(3)})` : `rgba(242, 184, 82, ${((0.18 + warmBoost) * breath).toFixed(3)})`);
halo.addColorStop(0.55, isDark ? `rgba(255, 198, 118, ${((0.11 + warmBoost * 0.5) * breath).toFixed(3)})` : `rgba(242, 184, 82, ${(0.06 * breath).toFixed(3)})`);
halo.addColorStop(1, "rgba(255, 198, 118, 0)"); c.fillStyle = halo; c.beginPath(); c.moveTo(7.5, -19.5); c.lineTo(48, 0.5); c.lineTo(-4, 0.5); c.closePath(); c.fill();
const metal = isDark ? "#a9b4c4" : "#4b5563"; const brass = isDark ? "#e2be76" : "#b58b3a"; c.fillStyle = isDark ? "#3b4354" : "#3a414f";
c.strokeStyle = isDark ? "rgba(255, 255, 255, 0.18)" : "rgba(20, 26, 36, 0.25)"; c.lineWidth = 0.65; rrect(c, -4.5, -2.5, 11, 2.5, 1.2); c.fill(); c.stroke();
c.strokeStyle = metal; c.lineWidth = 1.3; c.lineCap = "round"; c.lineJoin = "round"; c.beginPath(); c.moveTo(0.8, -2.4); c.lineTo(-2.4, -12.0); c.lineTo(7.4, -20.2); c.stroke();
c.fillStyle = brass; c.beginPath(); c.arc(-2.4, -12.0, 1.25, 0, Math.PI * 2); c.fill(); const shadeGrad = c.createLinearGradient(4, -22, 15, -15);
shadeGrad.addColorStop(0, isDark ? "#ebd096" : "#cfa85c"); shadeGrad.addColorStop(1, isDark ? "#a87e3c" : "#8c6529"); c.fillStyle = shadeGrad;
c.strokeStyle = isDark ? "rgba(255, 244, 214, 0.36)" : "rgba(62, 46, 20, 0.3)"; c.lineWidth = 0.65; c.beginPath(); c.moveTo(5.2, -22.2);
c.quadraticCurveTo(11.6, -22.6, 14.2, -17.2); c.lineTo(6.8, -14.6); c.quadraticCurveTo(4.4, -18.4, 5.2, -22.2); c.closePath(); c.fill(); c.stroke(); c.fillStyle = "#fff1c2";
c.beginPath(); c.ellipse(10.6, -16.4, 2.1, 1.1, -0.32, 0, Math.PI * 2); c.fill(); const mx = 21; c.strokeStyle = isDark ? "#e3d6c3" : "#8c7b6b"; c.lineWidth = 1.4; c.beginPath();
c.arc(mx + 9.4, -4.8, 2.4, -Math.PI * 0.46, Math.PI * 0.46); c.stroke(); const mugGrad = c.createLinearGradient(mx, -9.8, mx + 9.6, -9.8);
if (isDark) {
mugGrad.addColorStop(0, "#f2e7d8"); mugGrad.addColorStop(0.65, "#d9c8b4"); mugGrad.addColorStop(1, "#b8a38c");
} else { mugGrad.addColorStop(0, "#998775"); mugGrad.addColorStop(0.65, "#7d6d5d"); mugGrad.addColorStop(1, "#635547"); }
c.fillStyle = mugGrad; rrect(c, mx, -9.8, 9.6, 9.8, 2.6); c.fill(); c.strokeStyle = isDark ? "rgba(255, 248, 236, 0.28)" : "rgba(46, 36, 26, 0.22)"; c.lineWidth = 0.6; c.stroke();
c.fillStyle = isDark ? "rgba(196, 114, 76, 0.55)" : "rgba(214, 134, 92, 0.55)"; c.fillRect(mx + 0.6, -3.6, 8.4, 1.8); c.fillStyle = "#54311d"; c.fillRect(mx + 1.3, -9.6, 7.0, 1.2); c.lineCap = "round";
for (let i = 0; i < 2; i += 1) {
const ph = (steamPhase + i * 0.5) % 1; const sx = mx + 3.2 + i * 3.1 + Math.sin(ph * Math.PI * 2 + i * 1.8) * (0.6 + ph * 1.2); const baseSteamY = -11.4 - ph * 11.0;
const fadeIn = smoothstep(0, 0.22, ph); const fadeOut = 1 - smoothstep(0.62, 1, ph); const a = fadeIn * fadeOut * (isDark ? 0.36 : 0.26); if (a <= 0.01) continue;
c.strokeStyle = isDark ? `rgba(255, 244, 224, ${a.toFixed(3)})` : `rgba(116, 98, 82, ${a.toFixed(3)})`; c.lineWidth = 0.95; c.beginPath(); c.moveTo(sx, baseSteamY);
c.quadraticCurveTo(sx + Math.sin(ph * Math.PI * 2 + i) * 1.4, baseSteamY - 2.3, sx - 0.4, baseSteamY - 4.8); c.stroke(); }
c.restore(); }
function drawRightCozy(c, rx, y0, isDark, t) {
c.save(); c.translate(rx, y0); const cx = -11; const cy = -9.6; const r = 8.4; c.fillStyle = isDark ? "#c8a062" : "#9c783e"; rrect(c, cx - 5.4, -1.6, 2.2, 1.6, 0.6); c.fill();
rrect(c, cx + 3.2, -1.6, 2.2, 1.6, 0.6); c.fill(); const caseGrad = c.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
caseGrad.addColorStop(0, isDark ? "#6b4c35" : "#5e412c"); caseGrad.addColorStop(1, isDark ? "#3b281c" : "#332217"); c.fillStyle = caseGrad;
c.strokeStyle = isDark ? "rgba(255, 234, 198, 0.28)" : "rgba(56, 36, 20, 0.32)"; c.lineWidth = 0.75; c.beginPath(); c.arc(cx, cy, r, 0, Math.PI * 2); c.fill(); c.stroke();
c.fillStyle = isDark ? "#f7f0e2" : "#fdf9f1"; c.beginPath(); c.arc(cx, cy, r - 1.55, 0, Math.PI * 2); c.fill(); c.strokeStyle = "#4d3c30";
for (let i = 0; i < 12; i += 1) {
const a = (i * Math.PI) / 6; const major = i % 3 === 0; const r1 = r - 2.1; const r2 = r - (major ? 3.5 : 2.8); c.lineWidth = major ? 0.9 : 0.5; c.beginPath();
c.moveTo(cx + Math.sin(a) * r1, cy - Math.cos(a) * r1); c.lineTo(cx + Math.sin(a) * r2, cy - Math.cos(a) * r2); c.stroke(); }
const now = new Date(); const sec = now.getSeconds() + now.getMilliseconds() / 1000; const min = now.getMinutes() + sec / 60; const hr = (now.getHours() % 12) + min / 60;
const hrAng = (hr / 12) * Math.PI * 2; const minAng = (min / 60) * Math.PI * 2; const secAng = (sec / 60) * Math.PI * 2; c.lineCap = "round"; c.strokeStyle = "#2b2019";
c.lineWidth = 1.25; c.beginPath(); c.moveTo(cx, cy); c.lineTo(cx + Math.sin(hrAng) * 3.5, cy - Math.cos(hrAng) * 3.5); c.stroke(); c.lineWidth = 0.9; c.beginPath();
c.moveTo(cx, cy); c.lineTo(cx + Math.sin(minAng) * 5.1, cy - Math.cos(minAng) * 5.1); c.stroke(); c.strokeStyle = "#d45a3b"; c.lineWidth = 0.6; c.beginPath();
c.moveTo(cx - Math.sin(secAng) * 1.4, cy + Math.cos(secAng) * 1.4); c.lineTo(cx + Math.sin(secAng) * 5.5, cy - Math.cos(secAng) * 5.5); c.stroke(); c.fillStyle = "#d45a3b";
c.beginPath(); c.arc(cx, cy, 0.85, 0, Math.PI * 2); c.fill(); const px = -29; c.fillStyle = isDark ? "#c8714a" : "#b5603b"; c.beginPath(); c.moveTo(px - 4.2, -6.6);
c.lineTo(px + 4.2, -6.6); c.lineTo(px + 3.0, 0); c.lineTo(px - 3.0, 0); c.closePath(); c.fill(); c.fillStyle = isDark ? "#dc865e" : "#c76e47";
rrect(c, px - 5.0, -8.5, 10.0, 2.1, 0.85); c.fill(); const sway = leafAngle + Math.sin(t * 1.3) * 0.035;
const leaves = [ { ang: -0.62 + sway * 1.1, len: 8.6, w: 2.2, col: isDark ? "#5da676" : "#428a5b" },
{ ang: 0.58 + sway * 0.95, len: 8.2, w: 2.1, col: isDark ? "#4b9164" : "#36754c" }, { ang: -0.05 + sway * 1.25, len: 10.8, w: 2.5, col: isDark ? "#77c290" : "#519e6c" }, ];
for (const lf of leaves) {
c.save(); c.translate(px, -8.2); c.rotate(lf.ang); c.fillStyle = lf.col; c.beginPath(); c.moveTo(0, 0); c.quadraticCurveTo(-lf.w, -lf.len * 0.52, 0, -lf.len);
c.quadraticCurveTo(lf.w, -lf.len * 0.52, 0, 0); c.fill(); c.restore(); }
c.restore(); }
return { sync() { syncCanvas(); }, onType() { typingEnergy = Math.min(1, typingEnergy + 0.34); leafVel += (Math.random() - 0.5) * 1.3; }, onSend() { typingEnergy = 0.85; leafVel += 0.9; },
tick(timeSec, dt, isDark) {
if (lastSyncSec < 0 || Math.abs(timeSec - lastSyncSec) >= 0.45) { lastSyncSec = timeSec; syncCanvas(); }
if (!ctx || !hasBar || barW < 220) return;
if (timeSec - lastStreamCheckTs >= 0.45) { lastStreamCheckTs = timeSec; checkStreaming(); }
typingEnergy = Math.max(0, typingEnergy - dt * 0.45); steamPhase = (steamPhase + dt * (0.14 + typingEnergy * 0.06)) % 1000; leafVel += (-leafAngle * 24 - leafVel * 4.5) * dt;
leafAngle += leafVel * dt; ctx.clearRect(0, 0, cw, ch); const gleam = ctx.createLinearGradient(barX + 24, 0, barX + barW - 24, 0);
gleam.addColorStop(0, isDark ? "rgba(255, 214, 138, 0.38)" : "rgba(188, 134, 60, 0.28)");
gleam.addColorStop(0.28, isDark ? "rgba(255, 214, 138, 0.08)" : "rgba(188, 134, 60, 0.08)"); gleam.addColorStop(0.5, "rgba(255, 214, 138, 0)");
gleam.addColorStop(0.72, isDark ? "rgba(255, 214, 138, 0.08)" : "rgba(188, 134, 60, 0.08)");
gleam.addColorStop(1, isDark ? "rgba(255, 206, 124, 0.34)" : "rgba(188, 134, 60, 0.26)"); ctx.strokeStyle = gleam; ctx.lineWidth = 1; ctx.beginPath();
ctx.moveTo(barX + 26, barY + 0.5); ctx.lineTo(barX + barW - 26, barY + 0.5); ctx.stroke(); drawLeftCozy(ctx, barX + 28, barY, isDark, timeSec); drawRightCozy(ctx, barX + barW - 26, barY, isDark, timeSec);
}, destroy() { canvas.remove(); ctx = null; hasBar = false; }, }; }
function createTerminalExperience({ win, doc }) {
const STAGE_H = 44; const PAD_X = 16; const canvas = makeFixedCanvas(doc, "t3plus-holiday-burst t3plus-terminal-bar", T3PLUS.snowAttr); let ctx = null; let lastKey = "";
let cw = 0; let ch = STAGE_H; let barX = PAD_X; let barW = 0; let barY = STAGE_H - 10; let hasBar = false; let lastSyncSec = -1; let typingEnergy = 0; let streaming = false;
let lastStreamCheckTs = -999; let lastPaletteCheckTs = -999; let sendFlash = 0; let cmdIndex = 0; let typedChars = 0; let keyPress = 0; let liveTitle = "";
let themeAccent = "#89b6e4"; let themeFg = "#e5eaf2"; let themeMuted = "rgba(186, 198, 218, 0.65)"; let themeSurface = "rgba(22, 26, 36, 0.84)"; let themeBorder = "rgba(255, 255, 255, 0.16)";
const COMMANDS = [ { verb: "agent", arg: " --run" }, { verb: "git", arg: " status -s" }, { verb: "npm", arg: " run verify" }, { verb: "bash", arg: " deploy.sh" }, { verb: "rg", arg: " -n fix src/" },
{ verb: "pnpm", arg: " test" }, ]; const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]; const SPARK_N = 18; const spark = new Array(SPARK_N).fill(0.18); let sparkAccum = 0;
function refreshThemePalette(isDark) {
try {
const cs = win.getComputedStyle?.(doc.documentElement);
const acc = cs?.getPropertyValue?.("--app-theme-accent")?.trim()
|| cs?.getPropertyValue?.("--primary")?.trim();
const fg = cs?.getPropertyValue?.("--app-theme-foreground")?.trim()
|| cs?.getPropertyValue?.("--foreground")?.trim();
const surf = cs?.getPropertyValue?.("--app-theme-surface")?.trim()
|| cs?.getPropertyValue?.("--card")?.trim();
const brd = cs?.getPropertyValue?.("--app-theme-border")?.trim()
|| cs?.getPropertyValue?.("--border")?.trim(); if (acc) themeAccent = acc; themeFg = fg || (isDark ? "#e5eaf2" : "#1e2430"); themeMuted = isDark ? "rgba(196, 208, 226, 0.62)" : "rgba(52, 62, 78, 0.62)";
themeSurface = surf || (isDark ? "#1a1f2b" : "#f4f6fa"); themeBorder = brd || (isDark ? "rgba(255, 255, 255, 0.18)" : "rgba(28, 36, 48, 0.18)");
} catch {
themeFg = isDark ? "#e5eaf2" : "#1e2430"; themeMuted = isDark ? "rgba(196, 208, 226, 0.62)" : "rgba(52, 62, 78, 0.62)"; themeSurface = isDark ? "#1a1f2b" : "#f4f6fa";
themeBorder = isDark ? "rgba(255, 255, 255, 0.18)" : "rgba(28, 36, 48, 0.18)"; } }
function syncCanvas() {
if (!doc.body) return null; const r = findBarStageRect(doc);
if (!r) {
if (canvas.isConnected) canvas.style.display = "none"; hasBar = false; barW = 0;
return null; }
if (!canvas.isConnected) doc.body.appendChild(canvas); canvas.style.display = "block"; hasBar = true; const cssW = Math.round(r.width); const vBarW = Math.max(262, cssW); const scale = cssW / vBarW;
const cssH = Math.max(24, Math.round(STAGE_H * scale)); const left = Math.round(r.left); const top = Math.round(r.bottom - cssH);
const dpr = Math.max(1, Math.min(2, Number(win.devicePixelRatio) || 2)); const key = `${left}:${top}:${cssW}:${cssH}:${vBarW}:${dpr}`; barX = 0; barW = vBarW; barY = STAGE_H - 3;
if (key !== lastKey || !ctx) {
lastKey = key; cw = vBarW; ch = STAGE_H; canvas.style.left = `${left}px`; canvas.style.top = `${top}px`; canvas.style.width = `${cssW}px`; canvas.style.height = `${cssH}px`;
const pw = Math.max(1, Math.round(cssW * dpr)); const ph = Math.max(1, Math.round(cssH * dpr)); if (canvas.width !== pw) canvas.width = pw; if (canvas.height !== ph) canvas.height = ph;
try {
ctx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
} catch { ctx = null; }
if (ctx) ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0); }
return ctx ? { ctx, cw, ch, barX, barW, barY, hasBar } : null; }
function checkStreaming() {
try {
streaming = Boolean(
doc.querySelector('.h-location-progress.is-loading, button[aria-label*="Stop" i], [data-chat-composer-stop="true"], [data-composer-streaming="true"]')
); const tabTitle = doc.querySelector('.h-vtab.is-active .h-vtab-title')?.textContent?.trim() || ""; if (tabTitle) liveTitle = tabTitle;
} catch { streaming = false; } }
function rrect(c, x, y, w, h, r) {
const rr = Math.min(r, w / 2, h / 2); c.beginPath(); c.moveTo(x + rr, y); c.lineTo(x + w - rr, y); c.quadraticCurveTo(x + w, y, x + w, y + rr); c.lineTo(x + w, y + h - rr);
c.quadraticCurveTo(x + w, y + h, x + w - rr, y + h); c.lineTo(x + rr, y + h); c.quadraticCurveTo(x, y + h, x, y + h - rr); c.lineTo(x, y + rr); c.quadraticCurveTo(x, y, x + rr, y); c.closePath(); }
function truncateWithEllipsis(c, text, maxWidth) {
if (!text) return ""; const measure = (s) => c.measureText?.(s)?.width || s.length * 5.2; if (measure(text) <= maxWidth) return text; const ell = "…"; const ellW = measure(ell); let out = text;
while (out.length > 1 && measure(out) + ellW > maxWidth) { out = out.slice(0, -1); }
return `${out.trimEnd()}${ell}`; }
function drawShellWindow(c, lx, y0, isDark, t) {
const winW = 138; const winH = 18; const wx = lx; const wy = y0 - winH - 1.5; c.save(); c.save(); c.globalAlpha = isDark ? 0.82 : 0.88; c.fillStyle = themeSurface;
rrect(c, wx, wy, winW, winH, 5.5); c.fill(); c.restore(); c.strokeStyle = streaming ? themeAccent : themeBorder; c.globalAlpha = streaming ? 0.62 : 0.45; c.lineWidth = 0.85;
rrect(c, wx, wy, winW, winH, 5.5); c.stroke(); c.globalAlpha = 1;
const dotColors = isDark
? ["rgba(235, 118, 118, 0.72)", "rgba(238, 190, 102, 0.72)", "rgba(104, 212, 148, 0.72)"]
: ["rgba(210, 82, 82, 0.7)", "rgba(206, 146, 48, 0.7)", "rgba(62, 168, 108, 0.7)"];
for (let i = 0; i < 3; i += 1) { c.fillStyle = dotColors[i]; c.beginPath(); c.arc(wx + 7.5 + i * 5.0, wy + winH / 2, 1.45, 0, Math.PI * 2); c.fill(); }
c.fillStyle = themeBorder; c.globalAlpha = 0.35; c.fillRect(wx + 23, wy + 4, 0.8, winH - 8); c.globalAlpha = 1; const tx = wx + 27.5; const ty = wy + winH / 2 + 0.4;
const textClipW = winW - 33.5; c.font = '600 8.5px ui-monospace, "Cascadia Mono", Consolas, monospace'; c.textAlign = "left"; c.textBaseline = "middle"; c.save(); c.beginPath();
c.rect(tx - 1, wy + 1, textClipW + 2, winH - 2); c.clip();
if (sendFlash > 0.15) {
c.fillStyle = themeAccent; c.fillText("✓", tx, ty); c.fillStyle = themeMuted; c.fillText(" exit 0", tx + 8, ty);
} else if (streaming) {
const spin = SPINNER[Math.floor(t * 10) % SPINNER.length]; c.fillStyle = themeAccent; c.fillText(spin, tx, ty); const avail = textClipW - 10;
const shownTitle = truncateWithEllipsis(c, liveTitle || "running", avail); c.fillStyle = themeFg; c.globalAlpha = 0.88; c.fillText(shownTitle, tx + 9.5, ty); c.globalAlpha = 1;
} else {
const entry = COMMANDS[cmdIndex % COMMANDS.length]; const full = entry.verb + entry.arg;
const limit = typingEnergy > 0.08
? Math.max(1, Math.min(full.length, Math.floor(typedChars)))
: full.length; const shownVerb = entry.verb.slice(0, limit); const shownArg = limit > entry.verb.length ? entry.arg.slice(0, limit - entry.verb.length) : "";
c.fillStyle = themeAccent; c.fillText("❯", tx, ty); const verbX = tx + 8.5; c.fillStyle = themeFg; c.fillText(shownVerb, verbX, ty);
const verbW = c.measureText?.(shownVerb)?.width || shownVerb.length * 5.2; let argW = 0;
if (shownArg) { c.fillStyle = themeMuted; c.fillText(shownArg, verbX + verbW, ty); argW = c.measureText?.(shownArg)?.width || shownArg.length * 5.2; }
const caretAlpha = 0.2 + 0.45 * (0.5 + 0.5 * Math.sin(t * 3.0)); c.fillStyle = themeAccent; c.globalAlpha = caretAlpha;
c.fillRect(Math.min(wx + winW - 7, verbX + verbW + argW + 1.5), wy + 4.8, 1.4, 8.4); c.globalAlpha = 1; }
c.restore(); c.restore(); }
function drawKeycap(c, kx, y0, isDark) {
const press = keyPress * 1.8; const capW = 15; const capH = 12; c.save(); c.translate(kx, y0);
if (keyPress > 0.05 || streaming) {
c.save(); c.globalAlpha = Math.min(0.45, keyPress * 0.4 + (streaming ? 0.18 : 0)); c.fillStyle = themeAccent; c.beginPath(); c.ellipse(0, -1.2, 8.5, 2.4, 0, Math.PI, 0, false); c.fill(); c.restore(); }
c.fillStyle = isDark ? "rgba(18, 22, 30, 0.9)" : "rgba(42, 50, 64, 0.85)"; rrect(c, -capW / 2 - 1, -3.0, capW + 2, 3.0, 1.2); c.fill(); const topY = -capH - 1.2 + press; c.save();
c.globalAlpha = isDark ? 0.88 : 0.92; c.fillStyle = themeSurface; rrect(c, -capW / 2, topY, capW, capH - 1.5, 2.8); c.fill(); c.restore();
c.strokeStyle = keyPress > 0.15 ? themeAccent : themeBorder; c.globalAlpha = keyPress > 0.15 ? 0.72 : 0.5; c.lineWidth = 0.75; rrect(c, -capW / 2, topY, capW, capH - 1.5, 2.8);
c.stroke(); c.globalAlpha = 1; c.font = '700 7.2px system-ui, sans-serif'; c.textAlign = "center"; c.textBaseline = "middle"; c.fillStyle = keyPress > 0.15 ? themeAccent : themeFg;
c.fillText("↵", 0, topY + (capH - 1.8) / 2); c.restore(); }
function drawAgentPill(c, rx, y0, isDark, t) {
const pillW = 86; const pillH = 18; const px = rx - pillW; const py = y0 - pillH - 1.5; c.save(); c.save(); c.globalAlpha = isDark ? 0.8 : 0.88; c.fillStyle = themeSurface;
rrect(c, px, py, pillW, pillH, 9); c.fill(); c.restore(); c.strokeStyle = streaming ? themeAccent : themeBorder; c.globalAlpha = streaming ? 0.62 : 0.45; c.lineWidth = 0.85;
rrect(c, px, py, pillW, pillH, 9); c.stroke(); c.globalAlpha = 1; const ledX = px + 9; const ledY = py + pillH / 2;
const ledPulse = 0.55 + 0.45 * Math.sin(t * (streaming ? 4.8 : 2.0)); c.fillStyle = themeAccent; c.globalAlpha = streaming || typingEnergy > 0.15 ? ledPulse : 0.55; c.beginPath();
c.arc(ledX, ledY, 1.65, 0, Math.PI * 2); c.fill(); c.globalAlpha = 1; const gx = px + 16; const gw = 34; const gyBot = py + pillH - 3.6; const gh = pillH - 7.4; c.beginPath(); c.moveTo(gx, gyBot);
for (let i = 0; i < SPARK_N; i += 1) { c.lineTo(gx + (i / (SPARK_N - 1)) * gw, gyBot - spark[i] * gh); }
c.lineTo(gx + gw, gyBot); c.closePath(); c.fillStyle = themeAccent; c.globalAlpha = 0.15; c.fill(); c.globalAlpha = streaming || typingEnergy > 0.15 ? 0.92 : 0.65;
c.strokeStyle = themeAccent; c.lineWidth = 1.1; c.lineCap = "round"; c.lineJoin = "round"; c.beginPath();
for (let i = 0; i < SPARK_N; i += 1) {
const sx = gx + (i / (SPARK_N - 1)) * gw; const sy = gyBot - spark[i] * gh; if (i === 0) c.moveTo(sx, sy);
else c.lineTo(sx, sy); }
c.stroke(); c.globalAlpha = 1; const tag = streaming ? "EXEC" : (typingEnergy > 0.15 ? "TYPE" : "IDLE"); c.font = '700 7.4px ui-monospace, "Cascadia Mono", Consolas, monospace';
c.textAlign = "right"; c.textBaseline = "middle"; c.fillStyle = streaming || typingEnergy > 0.15 ? themeAccent : themeMuted; c.fillText(tag, px + pillW - 7, py + pillH / 2 + 0.4); c.restore(); }
return { sync() { syncCanvas(); }, onType() {
typingEnergy = Math.min(1, typingEnergy + 0.36); keyPress = 1; typedChars += 1.2; const entry = COMMANDS[cmdIndex % COMMANDS.length]; const fullLen = entry.verb.length + entry.arg.length;
if (typedChars > fullLen + 2) { cmdIndex = (cmdIndex + 1) % COMMANDS.length; typedChars = 1; }
}, onSend() { sendFlash = 1; keyPress = 1; typingEnergy = 0.9; cmdIndex = (cmdIndex + 1) % COMMANDS.length; typedChars = 0; }, tick(timeSec, dt, isDark) {
if (lastSyncSec < 0 || Math.abs(timeSec - lastSyncSec) >= 0.45) { lastSyncSec = timeSec; syncCanvas(); }
if (!ctx || !hasBar || barW < 260) return;
if (timeSec - lastStreamCheckTs >= 0.45) { lastStreamCheckTs = timeSec; checkStreaming(); }
if (timeSec - lastPaletteCheckTs >= 2.0) { lastPaletteCheckTs = timeSec; refreshThemePalette(isDark); }
typingEnergy = Math.max(0, typingEnergy - dt * 0.5); sendFlash = Math.max(0, sendFlash - dt * 1.4); keyPress = Math.max(0, keyPress - dt * 6.5); sparkAccum += dt;
if (sparkAccum >= 0.085) {
sparkAccum = 0; spark.shift();
const nextVal = streaming
? 0.32 + 0.56 * (0.5 + 0.5 * Math.sin(timeSec * 5.6)) * (0.7 + Math.random() * 0.3)
: (typingEnergy > 0.1 ? 0.22 + typingEnergy * (0.35 + Math.random() * 0.4) : 0.14 + 0.08 * Math.sin(timeSec * 1.8)); spark.push(clamp01(nextVal)); }
ctx.clearRect(0, 0, cw, ch); const leftX = barX + 26; const rightX = barX + barW - 26; drawShellWindow(ctx, leftX, barY, isDark, timeSec); drawAgentPill(ctx, rightX, barY, isDark, timeSec);
if (barW >= 340) { drawKeycap(ctx, rightX - 98, barY, isDark); }
}, destroy() { canvas.remove(); ctx = null; hasBar = false; }, }; }
function createHolidayExperience({ win, doc, themeId }) {
if (themeId === "desk") return createDeskShelfExperience({ win, doc }); if (themeId === "terminal") return createTerminalExperience({ win, doc });
if (themeId === "new-year") return createNewYearExperience({ win, doc }); if (themeId === "lunar-new-year") return createLunarNewYearExperience({ win, doc });
if (themeId === "halloween") return createHalloweenExperience({ win, doc }); if (themeId === "mid-autumn") return createMidAutumnExperience({ win, doc });
if (themeId === "easter") return createEasterExperience({ win, doc }); if (themeId === "thanksgiving") return createThanksgivingExperience({ win, doc });
return null; }
return { createHolidayExperience }; })(__cfg.T3PLUS, __cfg.T3_SELECTORS);
const __snow = (function (T3PLUS, T3_SELECTORS, createHolidayExperience, HOLIDAY_THEME_META, isValidHolidayTheme) {
const clamp01 = (v) => Math.max(0, Math.min(1, v)); const smoothstep = (e0, e1, x) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
function mulberry32(seed) {
let a = seed | 0;
return () => {
a = (a + 1831565813) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}; }
function makeTrueRand(win) {
const buf = new Uint32Array(256); let idx = buf.length;
return () => {
if (idx >= buf.length) {
if (win?.crypto?.getRandomValues) win.crypto.getRandomValues(buf); else for (let i = 0; i < buf.length; i += 1) buf[i] = (Math.random() * 0xffffffff) >>> 0;
idx = 0; }
const v = buf[idx] / 4294967296; idx += 1; return v;
}; }
function setupCanvas(win, canvas, width, height, maxDpr = 2) {
const dpr = Math.min(maxDpr, win?.devicePixelRatio || 1); const w = Math.max(0, width); const h = Math.max(0, height); canvas.width = Math.max(1, Math.round(w * dpr));
canvas.height = Math.max(1, Math.round(h * dpr)); canvas.style.width = `${w}px`; canvas.style.height = `${h}px`; let ctx = null;
try {
ctx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
} catch { return null; }
if (!ctx) return null; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
return ctx; }
function drawCrystalFlake(ctx, x, y, r, angle, alpha, isDark, sprites = null) {
const sprite = sprites ? (isDark ? sprites.crystalDark : sprites.crystalLight) : null;
if (sprite) { const sz = r * 3.0; ctx.save(); ctx.translate(x, y); ctx.rotate(angle); ctx.globalAlpha = clamp01(alpha); ctx.drawImage(sprite, -sz * 0.5, -sz * 0.5, sz, sz); ctx.restore(); return; }
ctx.save(); ctx.translate(x, y); ctx.rotate(angle); ctx.globalAlpha = clamp01(alpha); ctx.lineCap = "round"; ctx.lineJoin = "round";
const traceCrystal = () => {
ctx.beginPath();
for (let i = 0; i < 6; i += 1) {
const a = (i * Math.PI) / 3; const ca = Math.cos(a); const sa = Math.sin(a); ctx.moveTo(0, 0); ctx.lineTo(ca * r, sa * r); const bx = ca * r * 0.58; const by = sa * r * 0.58;
const bLen = r * 0.36; ctx.moveTo(bx, by); ctx.lineTo(bx + Math.cos(a + 0.65) * bLen, by + Math.sin(a + 0.65) * bLen); ctx.moveTo(bx, by);
ctx.lineTo(bx + Math.cos(a - 0.65) * bLen, by + Math.sin(a - 0.65) * bLen); }
const hexR = r * 0.38;
for (let i = 0; i < 6; i += 1) {
const a = (i * Math.PI) / 3; const hx = Math.cos(a) * hexR; const hy = Math.sin(a) * hexR; if (i === 0) ctx.moveTo(hx, hy);
else ctx.lineTo(hx, hy); }
ctx.closePath(); };
if (isDark) {
ctx.strokeStyle = "#ffffff"; ctx.lineWidth = Math.max(0.8, r * 0.21); traceCrystal(); ctx.stroke();
} else {
ctx.strokeStyle = "rgba(116, 152, 192, 0.92)"; ctx.lineWidth = Math.max(1.15, r * 0.28); traceCrystal(); ctx.stroke(); ctx.strokeStyle = "#ffffff";
ctx.lineWidth = Math.max(0.5, r * 0.12); traceCrystal(); ctx.stroke(); }
ctx.restore(); }
function drawPineTree(ctx, x, baseY, scale, timeSec, isDark, phase) {
ctx.save(); ctx.globalAlpha = 1; ctx.translate(x, baseY); ctx.scale(scale, scale); ctx.fillStyle = isDark ? "#6b4730" : "#5c3b26"; ctx.fillRect(-1.3, -3.4, 2.6, 4.2);
const tiers = [ { y0: -2.8, y1: -10.5, w: 7.4, fill: isDark ? "#286548" : "#22583e" },
{ y0: -7.8, y1: -15.4, w: 5.7, fill: isDark ? "#317856" : "#2a694b" }, { y0: -12.4, y1: -19.8, w: 3.9, fill: isDark ? "#3d8d67" : "#337c59" }, ];
for (const t of tiers) {
ctx.beginPath(); ctx.moveTo(0, t.y1); ctx.quadraticCurveTo(t.w * 0.45, (t.y0 + t.y1) * 0.56, t.w, t.y0); ctx.quadraticCurveTo(0, t.y0 + 1.3, -t.w, t.y0);
ctx.quadraticCurveTo(-t.w * 0.45, (t.y0 + t.y1) * 0.56, 0, t.y1); ctx.closePath(); ctx.fillStyle = t.fill; ctx.fill(); ctx.beginPath(); ctx.moveTo(0, t.y1);
ctx.quadraticCurveTo(t.w * 0.34, (t.y0 + t.y1) * 0.48, t.w * 0.74, t.y0 - 0.9); ctx.quadraticCurveTo(t.w * 0.25, t.y1 + 2.6, 0, t.y1 + 2.2);
ctx.quadraticCurveTo(-t.w * 0.25, t.y1 + 2.6, -t.w * 0.74, t.y0 - 0.9); ctx.quadraticCurveTo(-t.w * 0.34, (t.y0 + t.y1) * 0.48, 0, t.y1); ctx.closePath();
ctx.fillStyle = "rgba(255, 255, 255, 0.88)"; ctx.fill(); }
const lights = [ { lx: -2.4, ly: -5.4, col: "#ffe08a", halo: "rgba(255, 218, 118, 0.55)" },
{ lx: 2.8, ly: -6.2, col: "#ef5b5b", halo: "rgba(239, 91, 91, 0.48)" }, { lx: -1.4, ly: -10.8, col: "#fff3cc", halo: "rgba(255, 240, 195, 0.5)" },
{ lx: 1.9, ly: -11.6, col: "#ffe08a", halo: "rgba(255, 218, 118, 0.55)" }, { lx: -0.6, ly: -15.4, col: "#ef5b5b", halo: "rgba(239, 91, 91, 0.48)" }, ];
for (let i = 0; i < lights.length; i += 1) {
const l = lights[i]; const pulse = 0.55 + 0.45 * Math.sin(timeSec * 2.4 + phase + i * 1.7); ctx.globalAlpha = pulse; ctx.fillStyle = l.halo; ctx.beginPath();
ctx.arc(l.lx, l.ly, 2.0, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = l.col; ctx.beginPath(); ctx.arc(l.lx, l.ly, 0.85, 0, Math.PI * 2); ctx.fill(); }
const starPulse = 0.78 + 0.22 * Math.sin(timeSec * 3.1 + phase); ctx.globalAlpha = starPulse; ctx.fillStyle = "rgba(255, 214, 102, 0.42)"; ctx.beginPath();
ctx.arc(0, -20.5, 3.0, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#ffd96b"; ctx.beginPath();
for (let i = 0; i < 8; i += 1) {
const a = (i * Math.PI) / 4 - Math.PI / 2; const rad = i % 2 === 0 ? 2.1 : 0.75; const sx = Math.cos(a) * rad; const sy = -20.5 + Math.sin(a) * rad; if (i === 0) ctx.moveTo(sx, sy);
else ctx.lineTo(sx, sy); }
ctx.closePath(); ctx.fill(); ctx.restore(); }
function drawSnowman(ctx, x, baseY, timeSec, isDark) {
ctx.save(); ctx.globalAlpha = 1; ctx.translate(x, baseY); const rimStroke = isDark ? "rgba(216, 230, 248, 0.42)" : "rgba(148, 174, 202, 0.62)";
ctx.strokeStyle = isDark ? "#8b6447" : "#6c4b32"; ctx.lineWidth = 0.9; ctx.lineCap = "round"; ctx.beginPath(); ctx.moveTo(-4.2, -5.8); ctx.lineTo(-8.2, -8.4);
ctx.moveTo(-6.8, -7.5); ctx.lineTo(-7.6, -9.3); ctx.moveTo(4.2, -5.8); ctx.lineTo(8.1, -8.2); ctx.moveTo(6.7, -7.4); ctx.lineTo(7.5, -9.1); ctx.stroke(); ctx.fillStyle = "#ffffff";
ctx.strokeStyle = rimStroke; ctx.lineWidth = 0.7; ctx.beginPath(); ctx.arc(0, -4.6, 5.1, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.beginPath();
ctx.arc(0, -11.0, 3.4, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.fillStyle = "#2d3542"; ctx.beginPath(); ctx.arc(0, -5.8, 0.65, 0, Math.PI * 2);
ctx.arc(0, -3.8, 0.65, 0, Math.PI * 2); ctx.fill(); const sway = Math.sin(timeSec * 2.2) * 1.1; ctx.strokeStyle = "#d43b42"; ctx.lineWidth = 1.8; ctx.lineCap = "round";
ctx.beginPath(); ctx.moveTo(-3.1, -8.2); ctx.quadraticCurveTo(0, -7.4, 3.1, -8.2); ctx.stroke(); ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(2.0, -8.0);
ctx.quadraticCurveTo(4.4, -7.2 + sway * 0.4, 5.6, -5.1 + sway); ctx.stroke(); ctx.fillStyle = "#242c38"; ctx.beginPath(); ctx.arc(-1.25, -11.6, 0.55, 0, Math.PI * 2);
ctx.arc(1.15, -11.6, 0.55, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#f28533"; ctx.beginPath(); ctx.moveTo(-0.1, -10.9); ctx.lineTo(-3.1, -10.3); ctx.lineTo(-0.1, -10.0);
ctx.closePath(); ctx.fill(); ctx.save(); ctx.translate(0.3, -13.9); ctx.rotate(0.14); ctx.fillStyle = "#2c3340"; ctx.fillRect(-4.1, -0.5, 8.2, 1.3);
ctx.fillRect(-2.6, -4.4, 5.2, 4.1); ctx.fillStyle = "#d43b42"; ctx.fillRect(-2.6, -1.5, 5.2, 1.0); ctx.fillStyle = "rgba(255, 255, 255, 0.92)"; ctx.beginPath();
ctx.ellipse(-0.4, -4.4, 2.2, 0.7, 0, 0, Math.PI * 2); ctx.fill(); ctx.restore(); ctx.restore(); }
function drawArticulatedLeg(ctx, hipX, hipY, upperLen, lowerLen, upperAng, lowerRelAng, color, width) {
const kneeX = hipX + Math.sin(upperAng) * upperLen; const kneeY = hipY + Math.cos(upperAng) * upperLen; const lowerAng = upperAng + lowerRelAng;
const hoofX = kneeX + Math.sin(lowerAng) * lowerLen; const hoofY = kneeY + Math.cos(lowerAng) * lowerLen; ctx.strokeStyle = color; ctx.lineCap = "round"; ctx.lineJoin = "round";
ctx.lineWidth = width; ctx.beginPath(); ctx.moveTo(hipX, hipY); ctx.lineTo(kneeX, kneeY); ctx.stroke(); ctx.lineWidth = width * 0.72; ctx.beginPath(); ctx.moveTo(kneeX, kneeY);
ctx.lineTo(hoofX, hoofY); ctx.stroke(); ctx.fillStyle = "rgba(38, 24, 16, 0.85)"; ctx.beginPath(); ctx.arc(hoofX, hoofY, width * 0.42, 0, Math.PI * 2); ctx.fill(); }
function drawGallopingReindeer(ctx, dx, dy, gallopPhase, rudolph, isDark) {
const g = gallopPhase; const lift = Math.sin(g); const pitch = -Math.cos(g) * 0.13;
const coatMain = rudolph
? (isDark ? "#b37448" : "#8e5530")
: (isDark ? "#9e663f" : "#7b4a2a"); const coatBack = isDark ? "#73472a" : "#5e361d"; const bellyTint = isDark ? "#cfa078" : "#b5825a";
const antlerCol = isDark ? "#e2c39d" : "#5e3c24"; ctx.save(); ctx.translate(dx, dy - lift * 2.1); ctx.rotate(pitch);
const foreAngle = (p) => {
const s = Math.sin(p);
const upper = 0.08 + s * 0.82; // +X forward reach when s > 0, tucked back when s < 0
const bend = -(0.18 + Math.max(0, -Math.cos(p - 0.35)) * 0.95); // knee bends backward cleanly
return { upper, bend }; };
const hindAngle = (p) => {
const s = Math.sin(p);
const upper = -0.18 + s * 0.85; // sweeps strongly back on push-off, gathers under belly
const bend = 0.22 + Math.max(0, Math.cos(p - 0.3)) * 0.72; // hock bends forward during gather
return { upper, bend }; }; const farHind = hindAngle(g + Math.PI * 0.92 - 0.52); const farFore = foreAngle(g - 0.52);
drawArticulatedLeg(ctx, -4.4, 0.8, 4.1, 4.0, farHind.upper, farHind.bend, coatBack, 1.35); drawArticulatedLeg(ctx, 3.7, 0.7, 3.8, 3.8, farFore.upper, farFore.bend, coatBack, 1.25);
ctx.fillStyle = coatMain; ctx.beginPath(); ctx.moveTo(-6.6, -1.2); ctx.bezierCurveTo(-4.8, -2.9, -1.6, -2.5, 1.4, -2.1);
ctx.bezierCurveTo(3.2, -1.9, 4.8, -3.5, 6.2, -6.4); // graceful arched neck back
ctx.quadraticCurveTo(7.2, -7.6, 8.6, -7.2); // crown
ctx.quadraticCurveTo(10.6, -6.7, 11.4, -5.6); // muzzle bridge
ctx.quadraticCurveTo(11.3, -4.6, 10.1, -4.6); // chin
ctx.quadraticCurveTo(8.5, -4.7, 7.6, -3.7); // jaw
ctx.bezierCurveTo(6.7, -2.2, 6.2, 0.4, 4.8, 1.8); // deep chest
ctx.bezierCurveTo(2.4, 2.7, -1.4, 2.1, -4.1, 2.0); // tucked flank
ctx.bezierCurveTo(-5.8, 2.0, -7.1, 0.5, -6.6, -1.2); // haunch
ctx.closePath(); ctx.fill(); ctx.fillStyle = bellyTint; ctx.globalAlpha *= 0.42; ctx.beginPath(); ctx.ellipse(1.0, 1.2, 3.8, 0.85, -0.06, 0, Math.PI * 2); ctx.fill();
ctx.globalAlpha /= 0.42; ctx.fillStyle = coatMain; ctx.beginPath(); ctx.moveTo(6.9, -7.1); ctx.quadraticCurveTo(6.0, -9.0, 5.2, -7.7); ctx.quadraticCurveTo(6.0, -7.2, 6.9, -6.8);
ctx.closePath(); ctx.fill(); ctx.fillStyle = "#f7f3ec"; ctx.beginPath(); ctx.moveTo(-6.4, -1.2); ctx.quadraticCurveTo(-8.5, -2.7, -8.8, -1.2);
ctx.quadraticCurveTo(-7.8, -0.3, -6.4, -0.5); ctx.closePath(); ctx.fill(); const nearHind = hindAngle(g + Math.PI * 0.92); const nearFore = foreAngle(g);
drawArticulatedLeg(ctx, -4.8, 0.9, 4.2, 4.1, nearHind.upper, nearHind.bend, coatMain, 1.45);
drawArticulatedLeg(ctx, 3.4, 0.9, 3.9, 3.9, nearFore.upper, nearFore.bend, coatMain, 1.35); ctx.strokeStyle = "#d9343b"; ctx.lineWidth = 1.25; ctx.beginPath();
ctx.moveTo(4.0, -2.1); ctx.quadraticCurveTo(5.6, -1.6, 6.2, -0.5); ctx.stroke(); ctx.fillStyle = "#ffd96b"; ctx.beginPath(); ctx.arc(6.3, -0.2, 0.85, 0, Math.PI * 2); ctx.fill();
ctx.strokeStyle = antlerCol; ctx.lineWidth = 0.8; ctx.lineCap = "round"; ctx.beginPath(); ctx.moveTo(7.4, -7.3); ctx.bezierCurveTo(6.6, -9.8, 5.2, -11.4, 3.2, -12.1);
ctx.moveTo(6.9, -8.8); ctx.quadraticCurveTo(8.1, -9.7, 8.9, -9.3); ctx.moveTo(5.9, -10.3); ctx.quadraticCurveTo(6.1, -11.9, 6.8, -12.4); ctx.moveTo(4.7, -11.3);
ctx.quadraticCurveTo(4.2, -12.6, 4.7, -13.1); ctx.stroke();
if (rudolph) {
ctx.fillStyle = "rgba(255, 62, 62, 0.24)"; ctx.beginPath(); ctx.arc(11.6, -5.4, 4.8, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "rgba(255, 80, 80, 0.48)"; ctx.beginPath();
ctx.arc(11.6, -5.4, 2.3, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#ff3b3b"; ctx.beginPath(); ctx.arc(11.6, -5.4, 1.15, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#ffd6d6";
ctx.beginPath(); ctx.arc(11.3, -5.7, 0.4, 0, Math.PI * 2); ctx.fill(); }
ctx.restore(); }
function drawSantaSleigh(ctx, x, y, dir, tilt, timeSec, alpha, isDark) {
ctx.save(); ctx.translate(x, y); ctx.globalAlpha = clamp01(alpha); ctx.scale(dir * 1.06, 1.06); ctx.rotate(tilt);
ctx.shadowColor = isDark ? "rgba(0, 0, 0, 0.45)" : "rgba(28, 42, 64, 0.16)"; ctx.shadowBlur = 3.5; ctx.shadowOffsetY = 1.5; ctx.strokeStyle = isDark ? "#f4c96b" : "#cf9a36";
ctx.lineWidth = 1.45; ctx.lineCap = "round"; ctx.beginPath(); ctx.moveTo(-31, 6.2); ctx.lineTo(-4.5, 6.2); ctx.bezierCurveTo(1.5, 6.2, 4.2, 3.0, 2.2, 0.2);
ctx.bezierCurveTo(0.8, -1.4, -1.6, -0.4, -0.5, 1.2); // Victorian front scroll curl
ctx.moveTo(-25.5, 6.2); ctx.quadraticCurveTo(-24.5, 4.0, -23.0, 2.6); ctx.moveTo(-11.5, 6.2); ctx.quadraticCurveTo(-10.5, 4.0, -9.8, 2.6); ctx.stroke();
ctx.fillStyle = isDark ? "#9e6d44" : "#875a36"; ctx.beginPath(); ctx.moveTo(-29.5, -1.5); ctx.bezierCurveTo(-31.2, -6.2, -26.5, -9.4, -22.2, -7.2);
ctx.bezierCurveTo(-19.8, -5.8, -19.5, -2.0, -21.0, 0.2); ctx.closePath(); ctx.fill(); ctx.fillStyle = "#2f7d57"; ctx.save(); ctx.translate(-24.8, -7.6); ctx.rotate(-0.25);
ctx.fillRect(-2.2, -2.0, 4.4, 3.8); ctx.fillStyle = "#f7d06b"; ctx.fillRect(-0.45, -2.0, 0.9, 3.8); ctx.restore(); ctx.fillStyle = "#487fb8"; ctx.save();
ctx.translate(-21.2, -6.8); ctx.rotate(0.2); ctx.fillRect(-1.7, -1.6, 3.4, 3.0); ctx.fillStyle = "#f26b6b"; ctx.fillRect(-0.4, -1.6, 0.8, 3.0); ctx.restore();
const hatWave = Math.sin(timeSec * 8.5); ctx.fillStyle = "#d42c35"; ctx.beginPath(); ctx.moveTo(-19.5, 0.5); ctx.bezierCurveTo(-20.2, -5.0, -17.0, -7.6, -13.2, -6.8);
ctx.bezierCurveTo(-10.8, -6.2, -10.2, -2.5, -11.5, 0.5); ctx.closePath(); ctx.fill(); ctx.strokeStyle = "#d42c35"; ctx.lineWidth = 2.4; ctx.lineCap = "round"; ctx.beginPath();
ctx.moveTo(-13.8, -5.0); ctx.quadraticCurveTo(-10.2, -4.6, -7.6, -4.8); ctx.stroke(); ctx.fillStyle = "#ffffff"; ctx.beginPath(); ctx.arc(-8.2, -4.8, 1.15, 0, Math.PI * 2);
ctx.fill(); ctx.fillStyle = "#2b2b32"; ctx.beginPath(); ctx.arc(-6.9, -4.8, 0.95, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#fad8be"; ctx.beginPath();
ctx.arc(-14.6, -9.0, 2.35, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "rgba(235, 118, 118, 0.55)"; ctx.beginPath(); ctx.arc(-13.2, -8.7, 0.75, 0, Math.PI * 2); ctx.fill();
ctx.fillStyle = "#ffffff"; ctx.beginPath(); ctx.moveTo(-15.5, -7.8); ctx.bezierCurveTo(-13.2, -8.5, -11.2, -7.2, -11.8, -5.2);
ctx.bezierCurveTo(-12.8, -4.0, -15.6, -4.8, -16.0, -6.6); ctx.closePath(); ctx.fill(); ctx.fillStyle = "#d42c35"; ctx.beginPath(); ctx.moveTo(-17.1, -10.0);
ctx.bezierCurveTo(-16.2, -13.6, -18.8, -14.2 + hatWave * 0.9, -22.2, -12.0 + hatWave * 1.4); ctx.quadraticCurveTo(-18.8, -11.2 + hatWave * 0.5, -12.4, -10.3); ctx.closePath();
ctx.fill(); ctx.fillStyle = "#ffffff"; ctx.beginPath(); ctx.ellipse(-14.8, -10.3, 2.6, 0.9, -0.1, 0, Math.PI * 2); ctx.fill(); ctx.beginPath();
ctx.arc(-22.5, -11.9 + hatWave * 1.4, 1.25, 0, Math.PI * 2); ctx.fill(); const hullGrad = ctx.createLinearGradient(0, -6, 0, 4); hullGrad.addColorStop(0, "#df3540");
hullGrad.addColorStop(0.55, "#b8202c"); hullGrad.addColorStop(1, "#8c1520"); ctx.fillStyle = hullGrad; ctx.beginPath();
ctx.moveTo(-31.2, -4.8); // high scrolled back peak
ctx.bezierCurveTo(-30.0, 1.2, -26.5, 3.6, -21.0, 3.6); ctx.lineTo(-6.2, 3.6);
ctx.bezierCurveTo(-1.2, 3.6, 1.6, 0.8, 0.8, -2.8); // sweeping bow prow
ctx.bezierCurveTo(-0.4, -3.4, -2.2, -1.6, -5.2, -1.5); ctx.lineTo(-19.5, -1.5); ctx.bezierCurveTo(-24.0, -1.5, -27.5, -5.2, -31.2, -4.8); ctx.closePath(); ctx.fill();
ctx.strokeStyle = "#f5cb6e"; ctx.lineWidth = 1.0; ctx.beginPath(); ctx.moveTo(-30.6, -4.5); ctx.bezierCurveTo(-26.8, -4.4, -23.5, -1.1, -19.2, -1.1); ctx.lineTo(-5.0, -1.1);
ctx.quadraticCurveTo(-1.6, -1.1, 0.4, -2.6); ctx.stroke(); ctx.strokeStyle = "rgba(255, 224, 138, 0.62)"; ctx.lineWidth = 0.7; ctx.beginPath(); ctx.moveTo(-26.2, 1.5);
ctx.bezierCurveTo(-19.5, 2.4, -12.0, 2.4, -4.2, 1.0); ctx.stroke(); ctx.shadowColor = "transparent"; ctx.fillStyle = "rgba(255, 218, 122, 0.28)"; ctx.beginPath();
ctx.arc(2.0, -3.6, 5.2, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#ffe89e"; ctx.beginPath(); ctx.arc(2.0, -3.6, 1.4, 0, Math.PI * 2); ctx.fill();
const team = [ { dx: 21, dy: -0.4, phase: 0.0, rudolph: false }, { dx: 45, dy: -2.4, phase: 0.9, rudolph: false }, { dx: 69, dy: -4.4, phase: 1.8, rudolph: false },
{ dx: 93, dy: -6.2, phase: 2.7, rudolph: true },
]; ctx.strokeStyle = isDark ? "rgba(248, 212, 124, 0.65)" : "rgba(192, 142, 48, 0.62)"; ctx.lineWidth = 0.7; ctx.beginPath(); ctx.moveTo(-6.8, -4.8); let prevX = -6.8; let prevY = -4.8;
for (const d of team) {
const bob = Math.sin(timeSec * 8.2 + d.phase) * 2.1; const tx = d.dx + 5.2; const ty = d.dy - bob - 1.5; ctx.quadraticCurveTo((prevX + tx) * 0.5, Math.max(prevY, ty) + 2.4, tx, ty); prevX = tx; prevY = ty; }
ctx.stroke(); ctx.shadowColor = isDark ? "rgba(0, 0, 0, 0.35)" : "rgba(28, 42, 64, 0.14)"; ctx.shadowBlur = 2.5; ctx.shadowOffsetY = 1.2;
for (const d of team) { drawGallopingReindeer(ctx, d.dx, d.dy, timeSec * 8.2 + d.phase, d.rudolph, isDark); }
ctx.restore(); }
function makeSoftFlakeSprite(doc, isDark = true) {
const s = 20; const c = doc.createElement("canvas"); c.width = s; c.height = s; let g = null;
try {
g = typeof c.getContext === "function" ? c.getContext("2d") : null;
} catch { return null; }
if (!g) return null; const half = s / 2;
if (isDark) {
const grad = g.createRadialGradient(half, half, 0, half, half, half); grad.addColorStop(0, "rgba(255,255,255,1)"); grad.addColorStop(0.42, "rgba(255,255,255,0.88)");
grad.addColorStop(0.75, "rgba(255,255,255,0.28)"); grad.addColorStop(1, "rgba(255,255,255,0)"); g.fillStyle = grad; g.fillRect(0, 0, s, s);
} else {
const grad = g.createRadialGradient(half, half, 0, half, half, half); grad.addColorStop(0, "rgba(255,255,255,1)"); grad.addColorStop(0.5, "rgba(255,255,255,0.95)");
grad.addColorStop(0.74, "rgba(156,184,214,0.48)"); grad.addColorStop(1, "rgba(156,184,214,0)"); g.fillStyle = grad; g.fillRect(0, 0, s, s); }
return c; }
function makeCrystalFlakeSprite(doc, isDark = true) {
const s = 32; const c = doc.createElement("canvas"); c.width = s; c.height = s; let g = null;
try {
g = typeof c.getContext === "function" ? c.getContext("2d") : null;
} catch { return null; }
if (!g) return null; const half = s / 2; const r = 10.5; g.translate(half, half); g.lineCap = "round"; g.lineJoin = "round";
const trace = () => {
g.beginPath();
for (let i = 0; i < 6; i += 1) {
const a = (i * Math.PI) / 3; const ca = Math.cos(a); const sa = Math.sin(a); g.moveTo(0, 0); g.lineTo(ca * r, sa * r); const bx = ca * r * 0.58; const by = sa * r * 0.58;
const bLen = r * 0.36; g.moveTo(bx, by); g.lineTo(bx + Math.cos(a + 0.65) * bLen, by + Math.sin(a + 0.65) * bLen); g.moveTo(bx, by); g.lineTo(bx + Math.cos(a - 0.65) * bLen, by + Math.sin(a - 0.65) * bLen); }
const hexR = r * 0.38;
for (let i = 0; i < 6; i += 1) {
const a = (i * Math.PI) / 3; const hx = Math.cos(a) * hexR; const hy = Math.sin(a) * hexR; if (i === 0) g.moveTo(hx, hy);
else g.lineTo(hx, hy); }
g.closePath(); };
if (isDark) {
const halo = g.createRadialGradient(0, 0, 0, 0, 0, half); halo.addColorStop(0, "rgba(215, 236, 255, 0.34)"); halo.addColorStop(0.6, "rgba(215, 236, 255, 0.1)");
halo.addColorStop(1, "rgba(215, 236, 255, 0)"); g.fillStyle = halo; g.fillRect(-half, -half, s, s); g.strokeStyle = "#ffffff"; g.lineWidth = 2.1; trace(); g.stroke();
} else { g.strokeStyle = "rgba(116, 152, 192, 0.92)"; g.lineWidth = 2.7; trace(); g.stroke(); g.strokeStyle = "#ffffff"; g.lineWidth = 1.2; trace(); g.stroke(); }
return c; }
function makeSnowSprites(doc) {
const softDark = makeSoftFlakeSprite(doc, true); if (!softDark) return null;
return { softDark, softLight: makeSoftFlakeSprite(doc, false), crystalDark: makeCrystalFlakeSprite(doc, true), crystalLight: makeCrystalFlakeSprite(doc, false), }; }
const cornerFrostCache = new Map();
function detectDarkTheme(win, doc) {
const root = doc.documentElement; if (root.classList.contains("dark") || root.dataset.theme === "dark") return true; if (root.classList.contains("light") || root.dataset.theme === "light") return false;
try {
const bg = win.getComputedStyle(doc.body || root).backgroundColor || ""; const m = bg.match(/\d+/g);
if (m && m.length >= 3) { const lum = (0.299 * +m[0] + 0.587 * +m[1] + 0.114 * +m[2]) / 255; return lum < 0.5; }
} catch {}
return Boolean(win.matchMedia?.("(prefers-color-scheme: dark)")?.matches); }
function buildFairyLightsSvg(width) {
const w = Math.max(320, Math.round(width)); const endX = Math.max(180, w - 175); const swags = Math.max(3, Math.round(endX / 240)); const swagW = endX / swags; const sag = 10; let wireD = `M 0 1`;
for (let s = 0; s < swags; s += 1) { const x0 = s * swagW; const x1 = (s + 1) * swagW; wireD += ` Q ${((x0 + x1) * 0.5).toFixed(1)} ${(1 + sag * 2).toFixed(1)} ${x1.toFixed(1)} 1`; }
const palette = [ { fill: "#ffe2a3", glow: "#ffd680", glowAlpha: 0.72 }, { fill: "#ffcf7d", glow: "#ffc260", glowAlpha: 0.68 }, { fill: "#f26b6b", glow: "#f26b6b", glowAlpha: 0.58 },
{ fill: "#fff4dc", glow: "#fff0ce", glowAlpha: 0.68 }, { fill: "#ffe2a3", glow: "#ffd680", glowAlpha: 0.72 }, { fill: "#67c796", glow: "#67c796", glowAlpha: 0.55 }, ];
const phases = [ { dur: 4.80, delay: -0.30, bulbs: [] }, { dur: 5.55, delay: -1.95, bulbs: [] }, { dur: 6.35, delay: -3.60, bulbs: [] }, ]; const caps = [];
for (let x = 28, idx = 0; x < endX - 18; x += 54, idx += 1) {
const s = Math.min(swags - 1, Math.floor(x / swagW)); const u = (x - s * swagW) / swagW; const y = 1 + 4 * sag * u * (1 - u); const ci = idx % palette.length;
const color = palette[ci]; const pi = (idx * 2 + (idx % 3)) % phases.length; const tilt = ((u - 0.5) * 14).toFixed(1); const xform = `translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${tilt})`;
caps.push(
`<g transform="${xform}">` +
`<rect x="-1.25" y="-0.6" width="2.5" height="2.2" rx="0.6" class="t3plus-bulb-cap" fill="rgba(42,48,56,0.72)"/>` +
`<circle cx="-0.55" cy="3.4" r="0.7" fill="#ffffff" opacity="0.85"/>` +
`</g>`, );
phases[pi].bulbs.push(
`<g class="t3plus-bulb" transform="${xform}">` +
`<circle cx="0" cy="4.8" r="10.5" fill="url(#t3plus-bglow-${pi}-${ci})" class="t3plus-bulb-halo"/>` +
`<ellipse cx="0" cy="4.4" rx="2.1" ry="3.1" fill="${color.fill}" class="t3plus-bulb-glass"/>` +
`</g>`, ); }
const baseSvg =
`<svg class="t3plus-holiday-lights-base" viewBox="0 0 ${w} 32" width="${w}" height="32" fill="none" aria-hidden="true">` +
`<path class="t3plus-holiday-lights-wire" d="${wireD}" stroke="rgba(42,50,62,0.42)" stroke-width="1.05" stroke-linecap="round"/>` +
caps.join("") +
`</svg>`;
const layerSvgs = phases.map((phase, pi) => {
if (!phase.bulbs.length) return "";
const defs = palette.map((c, i) =>
`<radialGradient id="t3plus-bglow-${pi}-${i}" cx="50%" cy="50%" r="50%">` +
`<stop offset="0%" stop-color="${c.glow}" stop-opacity="${c.glowAlpha}"/>` +
`<stop offset="45%" stop-color="${c.glow}" stop-opacity="${(c.glowAlpha * 0.36).toFixed(2)}"/>` +
`<stop offset="100%" stop-color="${c.glow}" stop-opacity="0"/>` +
`</radialGradient>`, ).join("");
return (
`<svg class="t3plus-bulb-layer" viewBox="0 0 ${w} 32" width="${w}" height="32" fill="none" aria-hidden="true" data-dur="${phase.dur}" data-delay="${phase.delay}" style="--t3h-dur:${phase.dur}s;--t3h-delay:${phase.delay}s">` +
`<defs>${defs}</defs>` +
phase.bulbs.join("") +
`</svg>`
); }).join("");
return baseSvg + layerSvgs; }
function createAmbientSnowSim(win, sprites) {
const rand = mulberry32(41); const trueRand = makeTrueRand(win); const flakes = []; const COUNT = 20;
for (let i = 0; i < COUNT; i += 1) {
const isCrystal = i % 3 === 0;
flakes.push({ x: 0, y: 0, vy: isCrystal ? 11 + rand() * 8 : 13 + rand() * 14, r: isCrystal ? 3.5 + rand() * 1.9 : 0.9 + rand() * 1.15,
a: isCrystal ? 0.72 + rand() * 0.26 : 0.45 + rand() * 0.45, sw: 0.45 + rand() * 0.9, ph: rand() * 6.28, rot: rand() * 6.28, rotSpeed: (rand() - 0.5) * 0.8, isCrystal, inited: false, }); }
const sparkles = [];
const santa = { active: false, dir: 1, x: 0, baseY: 56, speed: 96, waveAmp: 10, waveFreq: 0.0055,
phase: 0, nextLaunch: 180 + trueRand() * 120, lastLaunchClock: -300, clock: 0, sparkAccum: 0, }; const SNOW_H = 92; let w = 0; let h = 152;
function launchSanta(forceNow = false) {
if (w < 360 || santa.active) return; if (forceNow && santa.clock - santa.lastLaunchClock < 120) return;
santa.active = true; santa.dir = santa.dir === 1 ? -1 : 1; santa.x = santa.dir === 1 ? -125 : w + 125; santa.baseY = 48 + trueRand() * 28; santa.speed = 86 + trueRand() * 24;
santa.waveAmp = 8 + trueRand() * 5; santa.waveFreq = 0.0045 + trueRand() * 0.0025; santa.phase = trueRand() * 6.28; santa.lastLaunchClock = santa.clock; santa.nextLaunch = santa.clock + 480 + trueRand() * 240;
}
function reset(fl, fromTop) { fl.x = rand() * Math.max(1, w); fl.y = fromTop ? -6 - rand() * 14 : rand() * SNOW_H; fl.inited = true; }
return {
resize(nextW, nextH) {
w = nextW; h = nextH; for (const fl of flakes) if (!fl.inited) reset(fl, false);
}, triggerSanta() { launchSanta(true); }, isActive() { return santa.active || sparkles.length > 0; }, stepAndDraw(ctx, timeSec, dt, isDark) {
if (w <= 0 || h <= 0) return; ctx.clearRect(0, 0, w, h);
if (dt > 0) {
santa.clock += dt;
if (!santa.active && santa.clock >= santa.nextLaunch) { launchSanta(false); } }
if (sparkles.length > 0) {
for (let i = sparkles.length - 1; i >= 0; i -= 1) {
const sp = sparkles[i];
if (dt > 0) {
sp.life += dt;
if (sp.life > sp.max) { sparkles.splice(i, 1); continue; }
sp.x += sp.vx * dt; sp.y += sp.vy * dt; }
const a = (1 - sp.life / sp.max) * (0.62 + 0.38 * Math.sin(timeSec * 14 + i * 2.1)); ctx.save(); ctx.globalAlpha = clamp01(a);
const col = sp.gold ? (isDark ? "#ffe28a" : "#dfa232") : (isDark ? "#ffffff" : "#9dbad8"); ctx.fillStyle = col;
if (sp.star) {
ctx.beginPath(); ctx.moveTo(sp.x, sp.y - sp.r * 1.9); ctx.lineTo(sp.x + sp.r * 0.45, sp.y - sp.r * 0.45); ctx.lineTo(sp.x + sp.r * 1.9, sp.y);
ctx.lineTo(sp.x + sp.r * 0.45, sp.y + sp.r * 0.45); ctx.lineTo(sp.x, sp.y + sp.r * 1.9); ctx.lineTo(sp.x - sp.r * 0.45, sp.y + sp.r * 0.45); ctx.lineTo(sp.x - sp.r * 1.9, sp.y);
ctx.lineTo(sp.x - sp.r * 0.45, sp.y - sp.r * 0.45); ctx.closePath(); ctx.fill();
} else { ctx.beginPath(); ctx.arc(sp.x, sp.y, sp.r, 0, Math.PI * 2); ctx.fill(); }
ctx.restore(); } }
if (santa.active && dt >= 0) {
santa.x += santa.dir * santa.speed * dt; const sy = santa.baseY + Math.sin(santa.x * santa.waveFreq + santa.phase) * santa.waveAmp;
const dyDx = Math.cos(santa.x * santa.waveFreq + santa.phase) * santa.waveAmp * santa.waveFreq; const tilt = Math.max(-0.14, Math.min(0.14, dyDx * santa.dir));
const edgeFade = smoothstep(-105, 55, santa.x) * (1 - smoothstep(w - 55, w + 105, santa.x));
if (dt > 0 && edgeFade > 0.08) {
santa.sparkAccum += dt * 32;
while (santa.sparkAccum >= 1) {
santa.sparkAccum -= 1; const fromBow = trueRand() < 0.28;
sparkles.push({ x: santa.x + (fromBow ? santa.dir * (10 + trueRand() * 82) : -santa.dir * (26 + trueRand() * 10)),
y: sy + (fromBow ? (trueRand() - 0.5) * 6 : 5 + (trueRand() - 0.5) * 4), vx: -santa.dir * (8 + trueRand() * 14), vy: 4 + trueRand() * 13, life: 0,
max: 0.85 + trueRand() * 0.85, r: 0.85 + trueRand() * 1.15, gold: trueRand() < 0.72, star: trueRand() < 0.34, }); } }
if (edgeFade > 0.01) { drawSantaSleigh(ctx, santa.x, sy, santa.dir, tilt, timeSec, edgeFade * 0.94, isDark); }
if ((santa.dir === 1 && santa.x > w + 135) || (santa.dir === -1 && santa.x < -135)) { santa.active = false; } }
for (const fl of flakes) {
if (dt > 0) { fl.y += fl.vy * dt; fl.x += Math.sin(timeSec * fl.sw + fl.ph) * 8 * dt; if (fl.isCrystal) fl.rot += fl.rotSpeed * dt; }
if (fl.y > SNOW_H + 8) reset(fl, true); if (fl.x < -10) fl.x = w + 8; else if (fl.x > w + 10) fl.x = -8; const fade = smoothstep(0, 22, fl.y) * (1 - smoothstep(SNOW_H * 0.52, SNOW_H, fl.y)); const alpha = fl.a * fade;
if (alpha <= 0.015) continue;
if (fl.isCrystal) {
drawCrystalFlake(ctx, fl.x, fl.y, fl.r, fl.rot, alpha, isDark, sprites);
} else { drawSoftFlakeShared(ctx, sprites, fl.x, fl.y, fl.r, alpha, isDark); } }
ctx.globalAlpha = 1; }, }; }
function cornerDrop(distFromEdge, r) {
if (distFromEdge >= r) return 0; const dx = r - distFromEdge;
return r - Math.sqrt(Math.max(0, r * r - dx * dx)); }
function drawSoftFlakeShared(ctx, sprites, x, y, r, alpha, isDark = true) {
ctx.globalAlpha = clamp01(alpha); const sprite = sprites ? (isDark ? sprites.softDark : sprites.softLight) : null;
if (sprite) {
const sz = r * 3.1; ctx.drawImage(sprite, x - sz * 0.5, y - sz * 0.5, sz, sz);
} else if (isDark) {
ctx.fillStyle = "#ffffff"; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
} else {
ctx.fillStyle = "rgba(156, 184, 214, 0.48)"; ctx.beginPath(); ctx.arc(x, y, r + 0.55, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = "#ffffff"; ctx.beginPath();
ctx.arc(x, y, r * 0.85, 0, Math.PI * 2); ctx.fill(); } }
function smoothSnowBank(arr, capArr, len, passes = 2) {
if (len < 6) return; const tmp = new Float32Array(len);
for (let p = 0; p < passes; p += 1) {
tmp[0] = Math.min(capArr[0], arr[0] * 0.75 + arr[1] * 0.25); tmp[len - 1] = Math.min(capArr[len - 1], arr[len - 1] * 0.75 + arr[len - 2] * 0.25);
for (let i = 1; i < len - 1; i += 1) { const avg = arr[i - 1] * 0.25 + arr[i] * 0.5 + arr[i + 1] * 0.25; tmp[i] = Math.min(capArr[i], avg); }
arr.set(tmp); } }
function drawSmoothLedgeSnowShared(ctx, xStart, yBase, arr, curveArr, len, isDark, maxLip, fullBleed = false) {
if (len < 6) return; const step = len > 80 ? 5 : 2; const startI = fullBleed ? 0 : 2; const lastI = fullBleed ? len - 1 : len - 3; const pts = []; let maxH = 0;
for (let i = startI; i < lastI; i += step) {
const h = arr[i]; if (h > maxH) maxH = h;
pts.push({ x: xStart + i, topY: yBase + curveArr[i] - h, baseY: yBase + curveArr[i] + Math.min(maxLip, h * 0.16) }); }
if (arr[lastI] > maxH) maxH = arr[lastI];
pts.push({ x: xStart + lastI, topY: yBase + curveArr[lastI] - arr[lastI], baseY: yBase + curveArr[lastI] + Math.min(maxLip, arr[lastI] * 0.16), }); if (maxH < 0.22 || pts.length < 3) return;
const traceSmoothPath = () => {
ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].baseY); ctx.lineTo(pts[0].x, pts[0].topY);
for (let i = 0; i < pts.length - 1; i += 1) { const cur = pts[i]; const nxt = pts[i + 1]; ctx.quadraticCurveTo(cur.x, cur.topY, (cur.x + nxt.x) * 0.5, (cur.topY + nxt.topY) * 0.5); }
const last = pts[pts.length - 1]; ctx.lineTo(last.x, last.topY); ctx.lineTo(last.x, last.baseY);
for (let i = pts.length - 1; i > 0; i -= 1) { const cur = pts[i]; const prv = pts[i - 1]; ctx.quadraticCurveTo(cur.x, cur.baseY, (cur.x + prv.x) * 0.5, (cur.baseY + prv.baseY) * 0.5); }
ctx.closePath(); }; ctx.save(); ctx.translate(0, 1.0); ctx.fillStyle = isDark ? "rgba(0, 0, 0, 0.28)" : "rgba(128, 154, 184, 0.2)"; traceSmoothPath(); ctx.fill(); ctx.restore(); ctx.save();
const deep = clamp01((maxH - 12) / 48); const grad = ctx.createLinearGradient(0, yBase - maxH, 0, yBase + 1.5); grad.addColorStop(0, "#ffffff"); grad.addColorStop(0.72 - deep * 0.22, "#ffffff");
grad.addColorStop( 1, isDark
? `rgba(${Math.round(238 - deep * 16)}, ${Math.round(244 - deep * 10)}, ${Math.round(252 - deep * 2)}, 0.98)`
: `rgba(${Math.round(245 - deep * 16)}, ${Math.round(249 - deep * 10)}, ${Math.round(255 - deep * 2)}, 0.99)`,
); ctx.fillStyle = grad; traceSmoothPath(); ctx.fill(); ctx.clip(); ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].topY + 0.6);
for (let i = 0; i < pts.length - 1; i += 1) { const cur = pts[i]; const nxt = pts[i + 1]; ctx.quadraticCurveTo(cur.x, cur.topY + 0.6, (cur.x + nxt.x) * 0.5, (cur.topY + nxt.topY) * 0.5 + 0.6); }
ctx.strokeStyle = "rgba(255, 255, 255, 0.96)"; ctx.lineWidth = 1.6; ctx.stroke(); ctx.restore();
if (!isDark) {
ctx.save(); ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].topY);
for (let i = 0; i < pts.length - 1; i += 1) { const cur = pts[i]; const nxt = pts[i + 1]; ctx.quadraticCurveTo(cur.x, cur.topY, (cur.x + nxt.x) * 0.5, (cur.topY + nxt.topY) * 0.5); }
ctx.strokeStyle = "rgba(154, 180, 208, 0.52)"; ctx.lineWidth = 0.8; ctx.stroke(); ctx.restore(); } }
function createLedgeBankSim({ win, doc, sprites = null, mode = "ledge", seed = 19, flakeCount = 12, minCap = 2.2, maxCap = 5.0, initialMax = null, }) {
const isBottom = mode === "bottom"; let capLimit = maxCap; const seedCeiling = initialMax ?? (isBottom ? Math.min(maxCap, 5.5) : maxCap); const trueRand = makeTrueRand(win);
const flakeRand = mulberry32(seed); const flakes = [];
for (let i = 0; i < flakeCount; i += 1) {
const isCrystal = i % 5 === 0;
flakes.push({ x: 0, y: 0, vy: isCrystal ? 11 + flakeRand() * 7 : 12 + flakeRand() * 13,
r: isCrystal ? 2.6 + flakeRand() * 1.2 : 0.85 + flakeRand() * 1.05, a: isCrystal ? 0.66 + flakeRand() * 0.24 : 0.48 + flakeRand() * 0.38, sw: 0.55 + flakeRand() * 1.0, ph: flakeRand() * 6.28,
rot: flakeRand() * 6.28, rotSpeed: (flakeRand() - 0.5) * 0.8, isCrystal, inited: false, }); }
const puffs = []; const hills = []; const hillCount = isBottom ? 8 + Math.floor(trueRand() * 4) : 4 + Math.floor(trueRand() * 3);
for (let i = 0; i < hillCount; i += 1) { hills.push({ u: 0.04 + trueRand() * 0.92, sigL: 0.04 + trueRand() * 0.075, sigR: 0.04 + trueRand() * 0.08, amp: 0.45 + trueRand() * 0.95, }); }
const valleys = []; const valleyCount = isBottom ? 4 : 2;
for (let i = 0; i < valleyCount; i += 1) { valleys.push({ u: 0.08 + trueRand() * 0.84, sig: 0.035 + trueRand() * 0.07, depth: 0.3 + trueRand() * 0.4, }); }
let canvasW = 0; let canvasH = 0; let ledge = { x: 0, y: 0, w: 0, rLeft: 0, rRight: 0 }; let bankH = new Float32Array(0); let bankCap = new Float32Array(0);
let bankProfile = new Float32Array(0); let bankCurve = new Float32Array(0); let passiveAccum = 0; const bankCanvas = doc.createElement("canvas"); let bankCtx = null;
let bankDirty = true; let bankImmediate = true; let lastRebakeTime = -10; let lastBakedDark = null;
function computeMaxHeight() {
let maxH = 0;
for (let i = 0; i < bankH.length; i += 1) { if (bankH[i] > maxH) maxH = bankH[i]; }
return maxH; }
function resetFlake(fl, fromTop) {
fl.x = flakeRand() * Math.max(1, canvasW);
if (fromTop) {
fl.y = -4;
} else { const airSpace = Math.max(16, ledge.y - computeMaxHeight()); fl.y = flakeRand() * airSpace; }
fl.inited = true; }
function buildCaps(len) {
bankCap = new Float32Array(len); bankProfile = new Float32Array(len); const raw = new Float32Array(len); let maxRaw = 0.001;
for (let i = 0; i < len; i += 1) {
const u = i / Math.max(1, len - 1); let v = 0.36;
for (const h of hills) { const d = u - h.u; const s = d < 0 ? h.sigL : h.sigR; v += h.amp * Math.exp(-(d * d) / (2 * s * s)); }
for (const val of valleys) { const d = u - val.u; v *= 1 - val.depth * Math.exp(-(d * d) / (2 * val.sig * val.sig)); }
raw[i] = Math.max(0.24, v); if (raw[i] > maxRaw) maxRaw = raw[i]; }
const edgeSpan = Math.max(14, Math.max(ledge.rLeft, ledge.rRight) + 14);
for (let i = 0; i < len; i += 1) {
const norm = raw[i] / maxRaw; bankProfile[i] = 0.62 + 0.72 * norm;
if (isBottom) {
bankCap[i] = Math.min(capLimit, capLimit * (0.82 + 0.18 * norm));
} else {
const d = Math.min(i, len - 1 - i); const edgeTaper = smoothstep(2, edgeSpan, d); const shaped = minCap + (capLimit - minCap) * norm; bankCap[i] = Math.min(capLimit, shaped * edgeTaper);
} } }
function seedInitialSnow() {
const len = bankH.length; bankH.fill(0);
for (let i = 0; i < len; i += 1) {
if (isBottom) {
const baseSeed = Math.min(bankCap[i], minCap + (seedCeiling - minCap) * ((bankProfile[i] - 0.62) / 0.72)); bankH[i] = baseSeed * (0.55 + 0.16 * Math.sin(i * 0.014 + seed));
} else { bankH[i] = bankCap[i] * (0.48 + 0.14 * Math.sin(i * 0.014 + seed)); } }
smoothSnowBank(bankH, bankCap, len, 4); bankDirty = true; bankImmediate = true; }
function depositPassivePuff(cx, rad, amount) {
const len = bankH.length; if (len < 8) return false; const denom = 2 * (rad * 0.52) * (rad * 0.52); const minIdx = isBottom ? 0 : 1; const maxIdx = isBottom ? len - 1 : len - 2; let changed = false;
for (let dx = -rad; dx <= rad; dx += 1) {
const j = cx + dx;
if (j >= minIdx && j <= maxIdx && bankCap[j] > 0.05) {
const room = Math.max(0, bankCap[j] - bankH[j]);
if (room > 0.03) {
const falloff = Math.exp(-(dx * dx) / denom);
const roomScale = isBottom
? (0.35 + 0.65 * (room / bankCap[j])) * bankProfile[j]
: (room / bankCap[j]); const add = amount * falloff * roomScale;
if (add > 0.01) { bankH[j] = Math.min(bankCap[j], bankH[j] + add); changed = true; }
} } }
if (changed) smoothSnowBank(bankH, bankCap, len, 2); return changed; }
function depositRandomGrain() {
const len = bankH.length; if (len < 16) return; const h = hills[Math.floor(trueRand() * hills.length)];
const u = trueRand() < 0.62
? clamp01(h.u + (trueRand() - 0.5) * 0.25)
: (isBottom ? trueRand() : 0.03 + trueRand() * 0.94); const cx = Math.round(u * (len - 1));
const rad = isBottom ? 22 + Math.floor(trueRand() * 24) : 14 + Math.floor(trueRand() * 12); const amount = isBottom ? 0.62 + trueRand() * 0.52 : 0.18 + trueRand() * 0.16;
if (depositPassivePuff(cx, rad, amount)) { bankDirty = true; } }
function rebake(isDark, timeSec) {
if (!bankCtx || canvasW <= 0 || canvasH <= 0) return; bankCtx.clearRect(0, 0, canvasW, canvasH);
drawSmoothLedgeSnowShared( bankCtx, ledge.x, ledge.y, bankH, bankCurve, bankH.length, isDark,
isBottom ? 0 : 0.85, isBottom, ); bankDirty = false; bankImmediate = false; lastRebakeTime = timeSec; lastBakedDark = isDark; }
return {
resize(w, h, nextLedge) {
const firstInit = bankH.length === 0; const prevH = canvasH; const nextMaxCap = Number.isFinite(nextLedge?.maxCap) ? nextLedge.maxCap : capLimit;
const capChanged = Math.abs(nextMaxCap - capLimit) >= 1; capLimit = nextMaxCap; canvasW = w; canvasH = h; ledge = nextLedge; bankCtx = setupCanvas(win, bankCanvas, w, h, 1);
const len = Math.max(2, Math.round(ledge.w));
if (len !== bankH.length) {
const prev = bankH; bankH = new Float32Array(len); bankCurve = new Float32Array(len);
for (let i = 0; i < len; i += 1) {
const dropL = ledge.rLeft > 0 ? cornerDrop(i, ledge.rLeft) : 0; const dropR = ledge.rRight > 0 ? cornerDrop(len - 1 - i, ledge.rRight) : 0; bankCurve[i] = Math.max(dropL, dropR); }
buildCaps(len);
if (prev.length >= 8) {
for (let i = 0; i < len; i += 1) { const src = Math.min(prev.length - 1, Math.round((i / Math.max(1, len - 1)) * (prev.length - 1))); bankH[i] = Math.min(bankCap[i], prev[src]); }
} else { seedInitialSnow(); }
} else if (firstInit) {
buildCaps(len); seedInitialSnow();
} else if (capChanged) {
buildCaps(len);
for (let i = 0; i < len; i += 1) { if (bankH[i] > bankCap[i]) bankH[i] = bankCap[i]; } }
if (!firstInit && prevH > 0 && prevH !== h) {
const dy = h - prevH;
for (const fl of flakes) { if (fl.inited) fl.y += dy; }
for (const p of puffs) p.y += dy; }
for (const fl of flakes) if (!fl.inited) resetFlake(fl, false); bankDirty = true; bankImmediate = true;
}, puff(count, retainFactor) {
const len = bankH.length; if (len <= 16) return; let hadSnow = false;
for (let i = 0; i < len; i += 1) {
if (bankH[i] > 0.14) hadSnow = true; bankH[i] *= retainFactor;
if (bankH[i] < 0.14) bankH[i] = 0; }
if (!hadSnow) return; bankDirty = true; bankImmediate = true;
for (let i = 0; i < count; i += 1) {
if (puffs.length >= 24) break; const idx = 8 + Math.floor(trueRand() * (len - 16));
puffs.push({ x: ledge.x + idx, y: ledge.y + bankCurve[idx] - Math.max(1, bankH[idx]) - 1, vx: (trueRand() - 0.5) * 48,
vy: -(10 + trueRand() * 26), life: 0, max: 0.55 + trueRand() * 0.45, r: 0.8 + trueRand() * 0.9, }); }
}, hasActivePuffs() { return puffs.length > 0; }, getSnowVolume() {
let sum = 0; for (let i = 0; i < bankH.length; i += 1) sum += bankH[i];
return sum; }, getMaxHeight() { return computeMaxHeight(); }, depositForTest(cx, rad, amount) { if (depositPassivePuff(cx, rad, amount)) bankDirty = true; }, stepAndDraw(ctx, timeSec, dt, isDark) {
ctx.clearRect(0, 0, canvasW, canvasH); const len = bankH.length; if (canvasW <= 0 || canvasH <= 0 || len < 8) return;
if (dt > 0) {
const rate = isBottom ? 3.0 * Math.max(0.7, len / 1400) : 1.2; passiveAccum += dt * rate;
while (passiveAccum >= 1) { passiveAccum -= 1; depositRandomGrain(); } }
const hitMin = isBottom ? 0 : 2; const hitMax = isBottom ? len - 1 : len - 3; const hitRad = isBottom ? 18 : 12; const hitAmt = isBottom ? 0.55 : 0.3;
for (const fl of flakes) {
const prevY = fl.y;
if (dt > 0) { fl.y += fl.vy * dt; fl.x += Math.sin(timeSec * fl.sw + fl.ph) * 6 * dt; if (fl.isCrystal) fl.rot += fl.rotSpeed * dt; }
if (dt > 0) {
const ix = Math.round(fl.x - ledge.x);
if (ix >= hitMin && ix <= hitMax) {
const surfY = ledge.y + bankCurve[ix] - bankH[ix];
if (prevY < surfY && fl.y >= surfY) {
if (depositPassivePuff(ix, hitRad, hitAmt * Math.min(1.5, fl.r))) bankDirty = true; resetFlake(fl, true); continue;
} } }
if (fl.y > ledge.y + 6) resetFlake(fl, true);
const topFade = smoothstep(0, 16, fl.y); const botFade = fl.y > ledge.y - 3 ? 1 - smoothstep(ledge.y - 3, ledge.y + 6, fl.y) : 1; const alpha = fl.a * topFade * botFade;
if (alpha > 0.015) {
if (fl.isCrystal) drawCrystalFlake(ctx, fl.x, fl.y, fl.r, fl.rot, alpha, isDark, sprites); else drawSoftFlakeShared(ctx, sprites, fl.x, fl.y, fl.r, alpha, isDark);
} }
ctx.globalAlpha = 1;
if (puffs.length > 0) {
for (let i = puffs.length - 1; i >= 0; i -= 1) {
const p = puffs[i]; p.life += dt;
if (p.life > p.max) { puffs.splice(i, 1); continue; }
p.vy += 68 * dt; p.x += p.vx * dt; p.y += p.vy * dt; drawSoftFlakeShared(ctx, sprites, p.x, p.y, p.r, 0.9 * (1 - p.life / p.max), isDark); }
ctx.globalAlpha = 1; }
if (lastBakedDark !== isDark || (bankDirty && (bankImmediate || timeSec - lastRebakeTime >= 0.4))) { rebake(isDark, timeSec); }
ctx.globalAlpha = 1; if (bankCtx) ctx.drawImage(bankCanvas, 0, 0, canvasW, canvasH); }, }; }
function createComposerSnow({ win, doc }) {
let themeId = "off", enabled = false, paused = false, activeExperience = null, activeExperienceThemeId = "";
let lightsEl = null, bulbLayers = [], ambientCanvas = null, ambientCtx = null, bottomCanvas = null, bottomCtx = null; let isDark = false, lastPuffTs = 0, rafId = 0, loopTimer = 0, lastTs = 0, lastDrawTs = 0;
let ambientSim = null, bottomSim = null, sprites = null, globalEventsBound = false;
let lastBottomGeomKey = "", bottomCanvasH = 54, bottomViewportW = 0, bottomViewportH = 0, lastLightsWidth = 0; const nowMs = () => win.performance?.now?.() ?? Date.now();
const isReducedMotion = () => Boolean(win.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches); const isChristmas = () => themeId === "christmas";
const ensureSprites = () => (sprites ||= makeSnowSprites(doc)); const MODS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
const onGlobalKeydown = (e) => {
if (!enabled || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
if (!isChristmas()) {
if (e.key === "Enter" && !e.shiftKey && e.target?.closest?.("#location-bar, #omnibox-input")) { activeExperience?.onSend?.(); return; }
if (!MODS.has(e.key)) { const t = nowMs(); if (t - lastPuffTs >= 150) { lastPuffTs = t; activeExperience?.onType?.(); } }
return; }
if (MODS.has(e.key)) return; const t = nowMs(); if (t - lastPuffTs < 170) return; lastPuffTs = t; bottomSim?.puff(4, Math.max(0.15, Math.pow(0.91, 3)));
}; const bindGlobalEvents = () => { if (!globalEventsBound) { globalEventsBound = true; doc.addEventListener("keydown", onGlobalKeydown, { passive: true, capture: true }); } };
const unbindGlobalEvents = () => { if (globalEventsBound) { globalEventsBound = false; doc.removeEventListener("keydown", onGlobalKeydown, true); } };
const stopLoop = () => { if (loopTimer) { win.clearTimeout?.(loopTimer); loopTimer = 0; } if (rafId) { win.cancelAnimationFrame?.(rafId); rafId = 0; } lastTs = 0; lastDrawTs = 0; };
const nextFrameIntervalMs = () => {
if (isChristmas()) return (ambientSim?.isActive?.() || bottomSim?.hasActivePuffs?.()) ? 32 : 62;
return activeExperience?.isActive?.() === false ? 55 : 32; };
const scheduleNextFrame = () => {
if (!enabled || paused || doc.visibilityState === "hidden" || isReducedMotion() || rafId || loopTimer) return;
const interval = nextFrameIntervalMs();
loopTimer = win.setTimeout(() => {
loopTimer = 0;
if (!enabled || paused || doc.visibilityState === "hidden" || isReducedMotion()) return;
if (typeof win.requestAnimationFrame === "function") rafId = win.requestAnimationFrame(tick);
}, interval); };
function syncBottomCanvasHeight(force = false) {
if (!isChristmas() || !bottomCanvas?.isConnected || !bottomSim || bottomViewportW <= 0) return;
const targetH = 64;
if (!force && bottomCanvasH === targetH && bottomCtx) return;
bottomCanvasH = targetH; bottomCtx = setupCanvas(win, bottomCanvas, bottomViewportW, bottomCanvasH, 1);
bottomSim.resize(bottomViewportW, bottomCanvasH, { x: 0, y: bottomCanvasH, w: bottomViewportW, rLeft: 0, rRight: 0, maxCap: 10.0 }); }
const updateBulbPhases = (timeSec) => {
for (let i = 0; i < bulbLayers.length; i += 1) {
const b = bulbLayers[i];
const wave = 0.5 - 0.5 * Math.cos(((timeSec - b.delay) / b.dur) * Math.PI * 2);
b.el.style.opacity = (0.42 + 0.54 * wave).toFixed(3);
} };
function tick(ts) {
rafId = 0;
if (!enabled || paused || doc.visibilityState === "hidden") { lastTs = 0; lastDrawTs = 0; return; }
const dt = lastTs > 0 ? Math.min(0.12, (ts - lastTs) / 1000) : 0.033; lastTs = ts; lastDrawTs = ts;
const timeSec = ts / 1000;
if (!isChristmas()) {
activeExperience?.tick?.(timeSec, dt, isDark);
} else {
if (bulbLayers.length) updateBulbPhases(timeSec);
ambientSim?.stepAndDraw(ambientCtx, timeSec, dt, isDark);
if (bottomCtx && bottomSim && bottomCanvas?.isConnected && bottomCanvas.style.display !== "none") {
syncBottomCanvasHeight(false); bottomSim.stepAndDraw(bottomCtx, timeSec, dt, isDark);
if (bottomViewportW >= 140) {
drawPineTree(bottomCtx, 26, bottomCanvasH - 3, 1.0, timeSec, isDark, 0.4); drawPineTree(bottomCtx, 39, bottomCanvasH - 3, 0.66, timeSec, isDark, 2.3);
drawSnowman(bottomCtx, bottomViewportW - 28, bottomCanvasH - 3, timeSec, isDark); }
} }
scheduleNextFrame(); }
const startLoop = () => {
if (!enabled || paused || doc.visibilityState === "hidden" || isReducedMotion()) return;
if (!rafId && !loopTimer && typeof win.requestAnimationFrame === "function") { lastTs = 0; lastDrawTs = 0; rafId = win.requestAnimationFrame(tick); } };
function syncChristmasGlobalChrome(force = false) {
if (!isChristmas() || !doc.body) return; isDark = detectDarkTheme(win, doc); bindGlobalEvents(); const vw = Math.round(win.innerWidth || doc.documentElement.clientWidth || 0);
const vh = Math.round(win.innerHeight || doc.documentElement.clientHeight || 0); if (vw <= 0) return;
if (!lightsEl?.isConnected) {
lightsEl = doc.createElement("div"); lightsEl.className = "t3plus-holiday-lights";
lightsEl.setAttribute("aria-hidden", "true"); lightsEl.setAttribute(T3PLUS.ownedAttr, ""); lightsEl.setAttribute(T3PLUS.holidayLightsAttr, "true"); doc.body.appendChild(lightsEl); lastLightsWidth = 0; }
if (force || Math.abs(vw - lastLightsWidth) >= 24) { lastLightsWidth = vw; lightsEl.innerHTML = buildFairyLightsSvg(vw); bulbLayers = [...lightsEl.querySelectorAll(".t3plus-bulb-layer")].map((el) => ({ el, dur: Number(el.dataset.dur) || 5.4, delay: Number(el.dataset.delay) || 0 })); }
if (!ambientCanvas?.isConnected) {
ambientCanvas = doc.createElement("canvas"); ambientCanvas.className = "t3plus-ambient-snow";
ambientCanvas.setAttribute("aria-hidden", "true"); ambientCanvas.setAttribute(T3PLUS.ownedAttr, ""); ambientCanvas.setAttribute(T3PLUS.ambientSnowAttr, "true"); doc.body.appendChild(ambientCanvas); }
const ambH = 152;
if (force || ambientCanvas.style.width !== vw + "px") {
ambientCtx = setupCanvas(win, ambientCanvas, vw, ambH, 1); ambientSim ||= createAmbientSnowSim(win, ensureSprites()); ambientSim.resize(vw, ambH);
if (ambientCtx) ambientSim.stepAndDraw(ambientCtx, nowMs() / 1000, isReducedMotion() ? 0 : 0.033, isDark); }
const rootEl = doc.documentElement, sb = doc.getElementById("vertical-sidebar");
const sbVis = rootEl.dataset.layout === "vertical" && !(rootEl.dataset.sidebarHidden === "true" && !rootEl.classList.contains("is-vertical-hover-expanded")) && sb?.isConnected;
const sbRect = sbVis ? sb.getBoundingClientRect?.() : null;
if (!bottomCanvas?.isConnected) {
bottomCanvas = doc.createElement("canvas"); bottomCanvas.className = "t3plus-floor-snow";
bottomCanvas.setAttribute("aria-hidden", "true"); bottomCanvas.setAttribute(T3PLUS.ownedAttr, ""); bottomCanvas.setAttribute(T3PLUS.bottomSnowAttr, "true");
doc.body.appendChild(bottomCanvas); lastBottomGeomKey = ""; }
if (!sbRect || sbRect.width < 120) { bottomCanvas.style.display = "none"; } else {
bottomCanvas.style.display = "block"; bottomCanvas.style.left = Math.round(sbRect.left) + "px"; bottomViewportW = Math.round(sbRect.width); bottomViewportH = vh;
const bKey = Math.round(sbRect.left) + ":" + bottomViewportW + ":" + vh + ":" + isDark;
if (force || bKey !== lastBottomGeomKey) {
lastBottomGeomKey = bKey; bottomSim ||= createLedgeBankSim({ win, doc, sprites: ensureSprites(), mode: "bottom", seed: 31, flakeCount: 14, minCap: 3.0, maxCap: 10.0, initialMax: 5.5 });
syncBottomCanvasHeight(true);
if (bottomCtx) {
const tNow = nowMs() / 1000; bottomSim.stepAndDraw(bottomCtx, tNow, isReducedMotion() ? 0 : 0.033, isDark);
if (bottomViewportW >= 140) {
drawPineTree(bottomCtx, 26, bottomCanvasH - 3, 1.0, tNow, isDark, 0.4); drawPineTree(bottomCtx, 39, bottomCanvasH - 3, 0.66, tNow, isDark, 2.3);
drawSnowman(bottomCtx, bottomViewportW - 28, bottomCanvasH - 3, tNow, isDark); }
} }
} }
const unmountChristmas = () => {
lightsEl?.remove(); ambientCanvas?.remove(); bottomCanvas?.remove(); lightsEl = ambientCanvas = ambientCtx = bottomCanvas = bottomCtx = null; bulbLayers = [];
lastLightsWidth = bottomViewportW = bottomViewportH = 0; lastBottomGeomKey = ""; bottomCanvasH = 54; };
const destroyExperience = () => { activeExperience?.destroy?.(); activeExperience = null; activeExperienceThemeId = ""; };
const unmountAll = () => {
stopLoop(); unbindGlobalEvents(); destroyExperience(); unmountChristmas(); doc.documentElement.removeAttribute(T3PLUS.holidayAttr); doc.documentElement.removeAttribute(T3PLUS.holidayThemeAttr); };
function sync() {
if (!enabled) { unmountAll(); return; }
isDark = detectDarkTheme(win, doc); if (HOLIDAY_THEME_META[themeId]?.barOnly) doc.documentElement.removeAttribute(T3PLUS.holidayAttr);
else doc.documentElement.setAttribute(T3PLUS.holidayAttr, "true"); doc.documentElement.setAttribute(T3PLUS.holidayThemeAttr, themeId); bindGlobalEvents();
if (!isChristmas()) {
unmountChristmas();
if (!activeExperience || activeExperienceThemeId !== themeId) { destroyExperience(); activeExperience = createHolidayExperience({ win, doc, themeId }); activeExperienceThemeId = themeId; }
activeExperience?.sync?.(); startLoop(); return; }
destroyExperience(); syncChristmasGlobalChrome(); startLoop(); }
const onVisibility = () => { if (doc.visibilityState === "hidden") stopLoop(); else if (enabled) { if (isChristmas()) syncChristmasGlobalChrome(true); else activeExperience?.sync?.(); startLoop(); } };
const onResize = () => { if (!enabled) return; if (isChristmas()) syncChristmasGlobalChrome(true); else activeExperience?.sync?.(); };
doc.addEventListener("visibilitychange", onVisibility); win.addEventListener?.("resize", onResize, { passive: true });
function setTheme(nextTheme) {
const resolved = isValidHolidayTheme(nextTheme) ? nextTheme : "off", nextEnabled = resolved !== "off"; if (resolved === themeId && nextEnabled === enabled) return; themeId = resolved; enabled = nextEnabled;
if (!enabled) { unmountAll(); return; }
sync(); if (isChristmas()) syncChristmasGlobalChrome(true); }
return { setTheme, setEnabled(next) { setTheme(next ? (themeId !== "off" ? themeId : "christmas") : "off"); },
setPaused(next) { const f = Boolean(next); if (f === paused) return; paused = f; if (paused) stopLoop(); else if (enabled) startLoop(); }, sync,
destroy() { doc.removeEventListener("visibilitychange", onVisibility); win.removeEventListener?.("resize", onResize); themeId = "off"; enabled = false; unmountAll(); ambientSim = bottomSim = sprites = null; },
}; }
return { createComposerSnow }; })(__cfg.T3PLUS, __cfg.T3_SELECTORS, __exp.createHolidayExperience, HOLIDAY_THEME_META, isValidHolidayTheme);
const controller = __snow.createComposerSnow({ win: window, doc: document }); window.__heliumT3Themes = controller; const initial = document.documentElement.dataset.atmosphere;
if (initial && initial !== "off" && !document.body.classList.contains("stealth-cover")) { controller.setTheme(initial); controller.sync(); }
})();
