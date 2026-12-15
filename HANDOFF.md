# Handoff — Remaining Work & Next Steps

Last updated: `2026-12-15` (after PR #29, PR #30, and snow/regression test PR).

## 1. Completed & Verified on `main`
- **Fullscreen (`requestFullscreen()` + `F11`)**: fixed focus-mode hang/exit and browser chrome/border/overlay hiding (`tests/fullscreen-sleep-atmosphere.cjs`).
- **Resting ("at rest") tab favicons**: fixed deferred/sleeping tab serialization and grayscale/faded `<img>` favicon styling (`tests/fullscreen-sleep-atmosphere.cjs`).
- **Atmosphere overlay reveal animation**: pre-warmed `type: 'toolbar'` window + `html.is-instant-reveal` eliminates Windows DWM fade/slide animation on startup and `Ctrl+Alt` unstealth (`tests/fullscreen-sleep-atmosphere.cjs`).
- **Christmas reindeer clip + snow ramp fix**: ambient sky canvas raised to `152 px` (`santa.baseY = 48..76 px`) so Santa's sleigh never clips, while top snowflakes stay capped/faded at `SNOW_H = 92 px` and bottom sidebar snowbank stays capped at `targetH = 64 px` / `maxCap = 10.0 px` (`tests/optimization-and-themes.cjs`).
- **Performance, memory, 52% code cut, & compact build**:
  - `src/` cut from `25,992` → `12,461` lines (`-52.1%`) with identical UI/features.
  - Main-process IPC loop: `210.0 → 14.9 ms` (`14.1×`), tab switch loop: `306.3 → 104.6 ms` (`2.9×`).
  - Removed eager `overlay.warmUp()`, `warmSpareView()`, and `SpareRendererForSitePerProcess`; extracted lean `src/renderer/overlay.html` + `overlay.js` with 90 s idle teardown; throttled hidden `stealthCoverView`.
  - Solid LZMA portable build (`139.90 → 98.01 MiB`, `-29.9%`).
  - All **14** test suites pass (`node --test scripts/verify-identity.test.mjs` + all 13 `tests/*.cjs` scripts).

---

## 2. Left To Do (User + Next Agent)

### A. Investigate & Fix Remaining X.com "Stuck Top of Feed" Bug
**Symptom:** On `x.com` ("For you" timeline), after scrolling down a lot and scrolling back up, the top of the timeline (composer box + upper tweets) refuses to load / stays stuck right at a mid-feed tweet with the sticky `For you | Following` header directly touching it and the blue `↑ [avatars] posted` pill floating over it. Confirmed **only happens in this browser**, not Chrome/Edge.

**Already ruled out:**
- Removing `--enable-zero-copy`, `--enable-gpu-rasterization`, `CanvasOopRasterization`, and `--disable-background-timer-throttling` in `src/main.js` (tested by user on build `fe612406b46e` — bug still reproduces).
- `src/main/session-manager.js` `AD_URL_PATTERNS` / `AUTH_HEADER_URLS` do not match `x.com` or `twimg.com`.
- `src/main/permission-manager.js` does not block X.com APIs.

**Mandatory first step for the next agent (do NOT guess blindly before capturing this):**
The user will not have the DevTools diagnostic line pasted when starting the next thread, so **the next agent must give the user this snippet (or launch `ChatGPT.exe --remote-debugging-port=9222` to inspect it directly via CDP)** once X.com is in the stuck state:

```js
copy(JSON.stringify((() => { const tl = document.querySelector('[aria-label*="Timeline"] > div'); const cells = [...document.querySelectorAll('[data-testid="cellInnerDiv"]')].slice(0, 6).map(e => ({ top: Math.round(e.getBoundingClientRect().top), h: Math.round(e.getBoundingClientRect().height), tf: e.style.transform })); return { scrollY: Math.round(window.scrollY), scrollH: document.documentElement.scrollHeight, innerH: window.innerHeight, dpr: devicePixelRatio, tlMinH: tl?.style.minHeight || null, hasComposer: Boolean(document.querySelector('[data-testid="tweetTextarea_0"]')), cells }; })()))
```

**How to interpret the captured JSON & prioritized suspects:**
1. **`scrollY > 0` and wheel/scrollbar won't move back to `0`:** Chromium/Electron scroll-chaining, `overflow-anchor`, or `WebContentsView` wheel/hit-test issue. Check `WebContentsView.setBorderRadius(8)` (`src/main.js`, `src/main/tab-controller.js`) and `device-scale-factor=1.25`.
2. **`scrollY === 0`, `hasComposer === false`, and `cells[0].tf` has a large `translateY(...)` or missing top items:** X.com's React Native Web `VirtualizedList` failed to re-mount upper cells. Top suspects to test systematically:
   - **Electron 44.5.1 / Chromium 152** regression (compare against Electron 35/36 or standard Chrome version).
   - **`stealthCover` blur/unblur cycle** (`src/main/window-controller.js`: `enterStealthCover` → `setVisible(false)` + `setBackgroundThrottling(true)` while scrolled deep on X.com, then `exitStealthCover` → `setVisible(true)`).
   - **`src/main.js` flags:** `CalculateNativeWinOcclusion`, `disable-quic`, `disable-background-networking`, `BackForwardCache`.
   - **`src/password-preload.js`:** `Navigator.prototype.userAgentData` override or capture-phase `click`/`focusin` listeners.
   - **Corrupted X.com Service Worker / site cache** inside `%APPDATA%\ChatGPT\Partitions\main` (test in a clean `--user-data-dir` or Incognito window first!).
3. Once root cause is proven, add a regression test for it in `tests/` alongside the fix.

### B. Rebuild Portable `dist/ChatGPT.exe`
- **Important:** The `dist/ChatGPT.exe` currently on disk (`stamp=fe612406b46e`) was built **before** the snow ramp cap fix (`10 px` bottom cap / `92 px` snow fade).
- Rebuild **once** after fixing the X.com bug (or immediately if you want the snow fix in the portable `.exe` right away):
  ```powershell
  Set-Location D:\Dev\GMN\Gemini
  node scripts/build-dist.mjs
  ```
- Note: `SetCompressorDictSize 64` in `scripts/portable-cached.nsi` takes ~9 min (produces `98.01 MiB`). If faster rebuild iterations are wanted, `SetCompressorDictSize 16` or `32` cuts build time roughly 2–3× for ~1–2 MiB more size.
- Quit the running tray `ChatGPT.exe` before launching the newly built `dist/ChatGPT.exe` so the portable wrapper unpacks the new build stamp.

### C. Quick Verification Commands
```powershell
Set-Location D:\Dev\GMN\Gemini
node --test scripts/verify-identity.test.mjs
# Run all 17 zero-dependency/Electron test suites (skipping legacy Playwright *-smoke.cjs files)
Get-ChildItem tests\*.cjs | Where-Object { $_.Name -notlike '*-smoke.cjs' } | ForEach-Object { node $_.FullName; if ($LASTEXITCODE -ne 0) { throw $_.Name } }
```
