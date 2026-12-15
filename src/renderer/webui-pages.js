/* ============================================================================
 * Helium Internal WebUI Pages — 1:1 Forensic Parity with imputnet/helium
 * Mirrors: chromium/chrome/browser/resources/settings/ + patches/helium/*
 * Zero dependencies, injects scoped #helium-webui-exact CSS without touching styles.css
 * ========================================================================== */
window.HeliumWebUI = (function () {
  'use strict';

  const HELIUM_LOGO = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" aria-hidden="true">
      <defs>
        <linearGradient id="helium-logo-grad" x1="256" y1="89" x2="256" y2="935" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#a2b4fb"/>
          <stop offset="100%" stop-color="#3551d2"/>
        </linearGradient>
      </defs>
      <circle cx="512" cy="512" r="466" fill="url(#helium-logo-grad)" stroke="#f6f7fa" stroke-width="58"/>
      <path fill="#ffffff" d="M512 184 L554 432 L784 328 L612 512 L784 696 L554 592 L512 840 L470 592 L240 696 L412 512 L240 328 L470 432 Z"/>
    </svg>
  `;

  const HELIUM_ZOOM_PRESETS = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 133, 140, 150, 175, 200, 250, 300, 400, 500];

  const THEME_SWATCHES = [
    { id: 'grayscale', label: 'Grayscale', hue: null, bg: 'linear-gradient(135deg,#e5e7eb,#52525b)' },
    { id: 'indigo',    label: 'Helium Indigo', hue: null, bg: 'linear-gradient(135deg,#a2b4fb,#3450d1)' },
    { id: 'ocean',     label: 'Blue', hue: 214, bg: 'hsl(214, 72%, 52%)' },
    { id: 'sage',      label: 'Green', hue: 146, bg: 'hsl(146, 54%, 40%)' },
    { id: 'amber',     label: 'Amber', hue: 28, bg: 'hsl(28, 76%, 48%)' },
    { id: 'plum',      label: 'Purple', hue: 278, bg: 'hsl(278, 56%, 54%)' },
    { id: 'crimson',   label: 'Rose', hue: 350, bg: 'hsl(350, 68%, 50%)' },
  ];

  const ATMOSPHERE_THEMES = [
    { id: 'off',            group: 'everyday', label: 'Off',            swatch: null,      desc: 'Standard Helium chrome with no atmosphere overlays.' },
    { id: 'desk',           group: 'everyday', label: 'Warm Desk',      swatch: '#e8a85a', desc: 'Walnut-tinted chrome with a study lamp, steaming mug, succulent, and live analog desk clock in the sidebar.' },
    { id: 'terminal',       group: 'everyday', label: 'Terminal',       swatch: '#4ade80', desc: 'Theme-coherent T3 dev bar topper: frosted mini shell window, tactile ↵ keycap, and live activity sparkline pill.' },
    { id: 'new-year',       group: 'seasonal', label: "New Year's",     swatch: '#e6b84c', desc: 'Midnight champagne starlight along the top edge with distant fireworks in the sidebar.' },
    { id: 'lunar-new-year', group: 'seasonal', label: 'Lunar New Year', swatch: '#d42b2b', desc: 'Crimson silk & gold trim with a glowing lantern and diamond 福 seal in the sidebar.' },
    { id: 'easter',         group: 'seasonal', label: 'Easter',         swatch: '#d98be6', desc: 'Airy spring pastel chrome with gentle drifting petals and a roaming butterfly.' },
    { id: 'mid-autumn',     group: 'seasonal', label: 'Mid-Autumn',     swatch: '#f0be54', desc: 'Indigo moonlight chrome with a glowing full moon, drifting clouds, and rising sky lanterns.' },
    { id: 'halloween',      group: 'seasonal', label: 'Halloween',      swatch: '#e87a24', desc: 'Twilight violet chrome, flickering candlelight address bar focus, cobweb filament, and peeking eyes.' },
    { id: 'thanksgiving',   group: 'seasonal', label: 'Thanksgiving',   swatch: '#c8622a', desc: 'Warm hearth ochre chrome with drifting autumn maple and oak leaves.' },
    { id: 'christmas',      group: 'seasonal', label: 'Christmas',      swatch: '#d94343', desc: 'Frosted evergreen chrome, warm top fairy lights, and quiet snowfall in the sidebar.' },
  ];

  const TOOLBAR_PREF_DEFS = [
    { key: 'showBack',      label: 'Back',       sub: 'Show the Back navigation button' },
    { key: 'showForward',   label: 'Forward',    sub: 'Show the Forward navigation button' },
    { key: 'showReload',    label: 'Reload',     sub: 'Show the Reload / Stop page button' },
    { key: 'showHome',      label: 'Home',       sub: 'Show the Home button on the toolbar' },
    { key: 'showTabSearch', label: 'Tab search', sub: 'Show the Tab search button in the tab strip' },
    { key: 'showDownloads', label: 'Downloads',  sub: 'Pin the Downloads icon to the toolbar' },
    { key: 'showSplitView', label: 'Split view', sub: 'Show the Split view toggle button on the toolbar' },
    { key: 'showExtensions',label: 'Extensions', sub: 'Show the Extensions button on the toolbar' },
    { key: 'showSidePanel', label: 'Sidebar toggle', sub: 'Show the sidebar collapse button on the toolbar' },
    { key: 'showProfile',   label: 'Profile',    sub: 'Show the Profile avatar button on the toolbar' },
  ];

  const PROFILE_AVATARS = [
    { id: 'default',   label: 'Initial',   svg: null },
    { id: 'astronaut', label: 'Explorer',  svg: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a5 5 0 0 0-5 5v2H6a2 2 0 0 0-2 2v5a3 3 0 0 0 3 3h1v3h8v-3h1a3 3 0 0 0 3-3v-5a2 2 0 0 0-2-2h-1V7a5 5 0 0 0-5-5zm-3 5a3 3 0 0 1 6 0v2H9V7zm3 4a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5z"/></svg>' },
    { id: 'cat',       label: 'Cat',       svg: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 3l4 3.2A8.5 8.5 0 0 1 12 5.3c1.4 0 2.8.3 4 .9L20 3v7.3A7 7 0 0 1 12 21a7 7 0 0 1-8-10.7V3zm5.5 9a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4zm5 0a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4z"/></svg>' },
    { id: 'planet',    label: 'Orbit',     svg: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 5a7 7 0 0 0-6.7 9c-1.8 1.5-2.6 3-1.8 4 1 1.3 5 .2 9.4-2.5 4.4-2.8 7.5-6 6.7-7.4-.5-.8-2-.9-4.1-.4A7 7 0 0 0 12 5zm0 2a5 5 0 0 1 5 5 5 5 0 0 1-5 5 5 5 0 0 1-5-5 5 5 0 0 1 5-5z"/></svg>' },
    { id: 'compass',   label: 'Compass',   svg: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 1 0 .001 20.001A10 10 0 0 0 12 2zm3.9 6.1l-2.1 5.6-5.7 2.2 2.1-5.6 5.7-2.2zM11 12a1 1 0 1 0 2 0 1 1 0 0 0-2 0z"/></svg>' },
    { id: 'spark',     label: 'Spark',     svg: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.1 6.7L21 10l-5.6 4 2 6.8L12 16.9 6.6 20.8l2-6.8L3 10l6.9-1.3L12 2z"/></svg>' },
    { id: 'code',      label: 'Code',      svg: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8.6 16.6L4 12l4.6-4.6L10 8.8 6.8 12 10 15.2l-1.4 1.4zm6.8 0L14 15.2l3.2-3.2L14 8.8l1.4-1.4L20 12l-4.6 4.6z"/></svg>' },
  ];

  function profileAvatarMarkup(prof, size = 36) {
    const av = prof?.avatar || 'default';
    const bg = esc(prof?.color || '#3450d1');
    const style = `width:${size}px;height:${size}px;border-radius:50%;background:${bg};color:#fff;font-weight:600;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;overflow:hidden;font-size:${Math.round(size * 0.44)}px;`;
    if (typeof av === 'string' && av.startsWith('data:image/')) {
      return `<span style="${style}"><img src="${esc(av)}" alt="" style="width:100%;height:100%;object-fit:cover;" /></span>`;
    }
    const preset = PROFILE_AVATARS.find((a) => a.id === av);
    if (preset && preset.svg) {
      return `<span style="${style}"><span style="width:${Math.round(size * 0.6)}px;height:${Math.round(size * 0.6)}px;display:inline-flex;">${preset.svg}</span></span>`;
    }
    return `<span style="${style}">${esc((prof?.name || 'P')[0].toUpperCase())}</span>`;
  }

  // Exact Chromium/Helium 10-point geometric star mark for services & component badges
  const HELIUM_BADGE_STAR = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.2l1.6 6.8 6.8-3.2-5 5.4 5 5.4-6.8-3.2-1.6 6.8-1.6-6.8-6.8 3.2 5-5.4-5-5.4 6.8 3.2z"/></svg>`;

  const CONTAINER_COLORS = [
    { name: 'Blue',   hex: '#1a73e8' },
    { name: 'Grey',   hex: '#5f6368' },
    { name: 'Red',    hex: '#d93025' },
    { name: 'Green',  hex: '#1e8e3e' },
    { name: 'Yellow', hex: '#f9ab00' },
    { name: 'Pink',   hex: '#d01884' },
    { name: 'Purple', hex: '#a142f4' },
    { name: 'Cyan',   hex: '#007b83' },
    { name: 'Orange', hex: '#e8710a' },
  ];

  // Exact 11 container icons from helium-src containers_page.ts / containers-page.patch
  const CONTAINER_ICONS = {
    personal:  { label: 'Personal',  path: 'M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z' },
    work:      { label: 'Work',      path: 'M20 6h-4V4c0-1.1-.9-2-2-2h-4c-1.1 0-2 .9-2 2v2H4c-1.1 0-2 .9-2 2v11c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm-8-2h2v2h-4V4h2z' },
    shopping:  { label: 'Shopping',  path: 'M7 18c-1.1 0-1.99.9-1.99 2S5.9 22 7 22s2-.9 2-2-.9-2-2-2zm10 0c-1.1 0-1.99.9-1.99 2s.89 2 1.99 2 2-.9 2-2-.9-2-2-2zM7.16 14.26l.03-.12.9-1.64h7.45c.75 0 1.41-.41 1.75-1.03l3.58-6.49A1 1 0 0019.99 3H5.21l-.94-2H1v2h2l3.6 7.59-1.35 2.44C4.52 14.37 5.48 16 7 16h12v-2H7.42c-.14 0-.25-.11-.26-.25z' },
    social:    { label: 'Social',    path: 'M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z' },
    events:    { label: 'Events',    path: 'M19 4h-1V2h-2v2H8V2H6v2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 16H5V9h14v11z' },
    banking:   { label: 'Banking',   path: 'M4 10v7h3v-7H4zm6 0v7h3v-7h-3zM2 22h19v-3H2v3zm14-12v7h3v-7h-3zm-4.5-9L2 6v2h19V6l-9.5-5z' },
    star:      { label: 'Star',      path: 'M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z' },
    travel:    { label: 'Travel',    path: 'M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z' },
    school:    { label: 'School',    path: 'M5 13.18v4L12 21l7-3.82v-4L12 17l-7-3.82zM12 3L1 9l11 6 9-4.91V17h2V9L12 3z' },
    private:   { label: 'Private',   path: 'M12 2C9.24 2 7 4.24 7 7c0 1.79.94 3.36 2.35 4.24C6.18 12.19 4 15.13 4 18.6V21h16v-2.4c0-3.47-2.18-6.41-5.35-7.36C16.06 10.36 17 8.79 17 7c0-2.76-2.24-5-5-5zm0 2c1.65 0 3 1.35 3 3s-1.35 3-3 3-3-1.35-3-3 1.35-3 3-3z' },
    messaging: { label: 'Messaging', path: 'M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2z' },
  };

  function containerIconSvg(iconId, color) {
    const def = CONTAINER_ICONS[iconId] || CONTAINER_ICONS.personal;
    return `<svg viewBox="0 0 24 24" fill="${esc(color || '#1a73e8')}" aria-hidden="true"><path d="${def.path}"/></svg>`;
  }

  // Exact Chromium/Helium Material icons (20px) matching settings_menu + settings-page-icons.patch
  const ICONS = {
    people: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>',
    appearance: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3a9 9 0 0 0 0 18c.83 0 1.5-.67 1.5-1.5 0-.39-.15-.74-.39-1.01-.23-.26-.38-.61-.38-.99 0-.83.67-1.5 1.5-1.5H16c2.76 0 5-2.24 5-5 0-4.42-4.03-8-9-8zm-5.5 9c-.83 0-1.5-.67-1.5-1.5S5.67 9 6.5 9 8 9.67 8 10.5 7.33 12 6.5 12zm3-4C8.67 8 8 7.33 8 6.5S8.67 5 9.5 5s1.5.67 1.5 1.5S10.33 8 9.5 8zm5 0c-.83 0-1.5-.67-1.5-1.5S13.67 5 14.5 5s1.5.67 1.5 1.5S15.33 8 14.5 8zm3 4c-.83 0-1.5-.67-1.5-1.5S16.67 9 17.5 9s1.5.67 1.5 1.5-.67 1.5-1.5 1.5z"/></svg>',
    privacy: '<svg viewBox="0 -960 960 960" fill="currentColor"><path d="M480-80q-139-35-229.5-159.5T160-516v-244l320-120 320 120v244q0 152-90.5 276.5T480-80Zm0-84q104-33 172-132t68-220v-189l-240-90-240 90v189q0 121 68 220t172 132Zm0-316Zm-30 160h60v-130q19-9 29.5-26t10.5-37q0-30-21-51t-51-21q-30 0-51 21t-21 51q0 20 10.5 37t29.5 26v130Z"/></svg>',
    performance: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20.38 8.57l-1.23 1.85a8 8 0 0 1-.22 7.58H5.07A8 8 0 0 1 15.58 6.85l1.85-1.23A10 10 0 0 0 3.35 19a2 2 0 0 0 1.72 1h13.85a2 2 0 0 0 1.74-1 10 10 0 0 0-.27-10.44zm-9.79 6.84a2 2 0 0 0 2.83 0l5.66-8.49-8.49 5.66a2 2 0 0 0 0 2.83z"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></svg>',
    defaultBrowser: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z"/></svg>',
    onStartup: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M13 3h-2v10h2V3zm4.83 2.17l-1.42 1.42A6.92 6.92 0 0 1 19 12c0 3.87-3.13 7-7 7A6.995 6.995 0 0 1 7.58 6.58L6.17 5.17A8.932 8.932 0 0 0 3 12a9 9 0 0 0 18 0c0-2.74-1.23-5.18-3.17-6.83z"/></svg>',
    languages: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12.87 15.07l-2.54-2.51.03-.03A17.52 17.52 0 0 0 14.07 6H17V4h-7V2H8v2H1v2h11.17C11.5 7.92 10.44 9.75 9 11.35 8.07 10.32 7.3 9.19 6.69 8h-2c.73 1.63 1.73 3.17 2.98 4.56l-5.09 5.02L4 19l5-5 3.11 3.11.76-2.04zM18.5 10h-2L12 22h2l1.12-3h4.75L21 22h2l-4.5-12zm-2.62 7l1.62-4.33L19.12 17h-3.24z"/></svg>',
    downloads: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg>',
    accessibility: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2c1.1 0 2 .9 2 2s-.9 2-2 2-2-.9-2-2 .9-2 2-2zm9 7h-6v13h-2v-6h-2v6H9V9H3V7h18v2z"/></svg>',
    system: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19.14 12.94c.04-.3.06-.61.06-.94s-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.49.49 0 0 0-.59.22L2.74 8.87a.48.48 0 0 0 .12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/></svg>',
    reset: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.954 8.954 0 0 0 13 21a9 9 0 0 0 0-18z"/></svg>',
    extensions: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20.5 11H19V7c0-1.1-.9-2-2-2h-4V3.5a2.5 2.5 0 0 0-5 0V5H4c-1.1 0-1.99.9-1.99 2v3.8H3.5a2.7 2.7 0 0 1 0 5.4H2.01V20c0 1.1.9 2 2 2H8v-1.5a2.5 2.5 0 0 1 5 0V22h4c1.1 0 2-.9 2-2v-4h1.5a2.5 2.5 0 0 0 0-5z"/></svg>',
    about: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M11 7h2v2h-2zm0 4h2v6h-2zm1-9C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z"/></svg>',
    chevronRight: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg>',
    arrowBack: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a.996.996 0 0 0 0-1.41l-2.34-2.34a.996.996 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>',
    add: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>',
    keyboard: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20 5H4c-1.1 0-1.99.9-1.99 2L2 17c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm-9 3h2v2h-2V8zm0 3h2v2h-2v-2zM8 8h2v2H8V8zm0 3h2v2H8v-2zm-1 2H5v-2h2v2zm0-3H5V8h2v2zm9 7H8v-2h8v2zm0-4h-2v-2h2v2zm0-3h-2V8h2v2zm3 3h-2v-2h2v2zm0-3h-2V8h2v2z"/></svg>',
    lock: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zM9 6c0-1.66 1.34-3 3-3s3 1.34 3 3v2H9V6zm9 14H6V10h12v10zm-6-3c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2z"/></svg>',
    noise: '<svg viewBox="0 -960 960 960" fill="currentColor"><path d="M480-80q-139-35-229.5-159.5T160-516v-244l320-120 320 120v244q0 152-90.5 276.5T480-80Zm0-84q104-33 172-132t68-220v-189l-240-90-240 90v189q0 121 68 220t172 132Z"/></svg>',
    tune: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 17v2h6v-2H3zM3 5v2h10V5H3zm10 16v-2h8v-2h-8v-2h-2v6h2zM7 9v2H3v2h4v2h2V9H7zm14 4v-2H11v2h10zm-6-4h2V7h4V5h-4V3h-2v6z"/></svg>',
    warning: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z"/></svg>',
    folder: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>',
    openInNew: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19 19H5V5h7V3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z"/></svg>',
    history: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.954 8.954 0 0 0 13 21a9 9 0 0 0 0-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z"/></svg>',
    bookmarks: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M17 3H7c-1.1 0-1.99.9-1.99 2L5 21l7-3 7 3V5c0-1.1-.9-2-2-2z"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z"/></svg>',
    chevronDown: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z"/></svg>',
    incognito: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7.5 19.5c1.7 0 3.1-1 3.7-2.5.5-.2 1.1-.2 1.6 0 .6 1.5 2 2.5 3.7 2.5a4 4 0 0 0 4-4 4 4 0 0 0-4-4c-1.4 0-2.7.7-3.4 1.9-.7-.3-1.5-.3-2.2 0-.7-1.2-2-1.9-3.4-1.9a4 4 0 0 0-4 4 4 4 0 0 0 4 4zm9-6a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm-9 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM2 10.5v-2h3.4l2.1-5.8a1.4 1.4 0 0 1 1.7-.9L12 2.6l2.8-.8a1.4 1.4 0 0 1 1.7.9l2.1 5.8H22v2H2z"/></svg>',
    ubo: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#800000" d="M12 2L4 5.5v6.2c0 5.1 3.4 9.7 8 11.3 4.6-1.6 8-6.2 8-11.3V5.5L12 2z"/><path fill="#ffffff" d="M9.1 8.6v5.2c0 1.2.8 2 1.9 2s1.9-.8 1.9-2V8.6h1.6v5.3c0 2.1-1.4 3.5-3.5 3.5s-3.5-1.4-3.5-3.5V8.6h1.6zm6.9 4.5a2.1 2.1 0 1 1 0-4.2 2.1 2.1 0 0 1 0 4.2z"/></svg>`,
  };

  function ensureWebUiStyles() {
    if (document.getElementById('helium-webui-exact')) return;
    const style = document.createElement('style');
    style.id = 'helium-webui-exact';
    style.textContent = `
      /* === Helium Exact Cr-Components & Settings Overrides === */
      :root {
        --he-blue: #3450d1;
        --he-bg: #f7f8fa;
        --he-card-bg: #ffffff;
        --he-surface-subtle: #eff1f5;
        --he-hover: rgba(15, 23, 42, 0.05);
        --he-border: rgba(15, 23, 42, 0.095);
        --he-border-subtle: rgba(15, 23, 42, 0.065);
        --he-text: var(--h-text, #181a1d);
        --he-muted: var(--h-text-secondary, #595e68);
        --he-accent: var(--h-primary, #3450d1);
        --he-accent-soft: var(--h-accent-soft, rgba(52, 80, 209, 0.11));
        --he-preview-frame: #e3e5eb;
        --he-preview-bar: #cfd3dc;
        --he-preview-tab-active: #ffffff;
        --he-preview-tab-inactive: rgba(255, 255, 255, 0.56);
        --he-preview-content: #ffffff;
        --he-elevation-0: 0 0 0 1px var(--he-border), 0 1px 2px rgba(15, 23, 42, 0.03);
      }
      html[data-theme="dark"] {
        --he-bg: #17191d;
        --he-card-bg: #202328;
        --he-surface-subtle: #282c33;
        --he-hover: rgba(255, 255, 255, 0.065);
        --he-border: rgba(255, 255, 255, 0.095);
        --he-border-subtle: rgba(255, 255, 255, 0.065);
        --he-text: var(--h-text, #efeff0);
        --he-muted: var(--h-text-secondary, #9ea3ad);
        --he-preview-frame: #15171b;
        --he-preview-bar: #3a3e47;
        --he-preview-tab-active: #2e323a;
        --he-preview-tab-inactive: rgba(255, 255, 255, 0.10);
        --he-preview-content: #202328;
        --he-elevation-0: 0 0 0 1px var(--he-border);
      }

      .he-shell {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        min-height: 0;
        background: var(--he-bg);
        color: var(--he-text);
        font-family: var(--h-font, "Segoe UI", system-ui, -apple-system, sans-serif);
        font-size: 13px;
        line-height: 1.45;
        overflow: hidden;
      }

      /* cr-toolbar exact match: NO logo, 6px radius search centered directly over 680px cards */
      .he-toolbar {
        position: relative;
        flex: 0 0 auto;
        height: 56px;
        padding-top: 8px;
        display: flex;
        align-items: center;
        background: var(--he-bg);
        box-sizing: border-box;
      }
      .he-toolbar-title {
        flex: 0 0 256px;
        width: 256px;
        margin: 0;
        padding-inline-start: 24px;
        font-size: 21px;
        font-weight: 500;
        letter-spacing: -0.015em;
        color: var(--he-text);
        white-space: nowrap;
        box-sizing: border-box;
      }
      .he-toolbar-center {
        flex: 1;
        min-width: 120px;
        padding: 0 18px;
        display: flex;
        justify-content: center;
        box-sizing: border-box;
      }
      .he-search-wrap {
        position: relative;
        width: 100%;
        max-width: 680px;
        height: 40px;
        display: flex;
        align-items: center;
        gap: 6px;
        background: var(--he-surface-subtle);
        border: 1px solid var(--he-border-subtle);
        border-radius: 8px;
        padding: 0 10px 0 12px;
        box-sizing: border-box;
      }
      .he-toolbar-actions {
        position: static;
        transform: none;
        margin-top: 0;
        padding-inline-end: 20px;
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 8px;
        min-width: 0;
        white-space: nowrap;
      }
      .he-toolbar-actions:empty { display: none; }
      .he-toolbar--no-nav .he-toolbar-center {
        padding-inline-end: 18px;
      }
      @media (max-width: 1180px) {
        .he-toolbar-actions {
          padding-inline-end: 16px;
        }
        .he-toolbar-center,
        .he-toolbar--no-nav .he-toolbar-center { justify-content: flex-start; padding: 0 12px; }
        .he-toolbar-title { flex-basis: 204px; width: 204px; }
      }
      .he-search-wrap:focus-within {
        outline: 2px solid var(--he-accent);
        outline-offset: 0;
        background: var(--he-card-bg);
      }
      .he-search-wrap svg {
        width: 16px;
        height: 16px;
        color: var(--he-muted);
        flex-shrink: 0;
      }
      .he-search-input {
        flex: 1;
        min-width: 0;
        height: 100%;
        border: 0;
        outline: none;
        background: transparent;
        color: var(--he-text);
        font: inherit;
        font-size: 13px;
      }
      .he-search-input::placeholder { color: var(--he-muted); }
      .he-search-clear {
        width: 24px;
        height: 24px;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: var(--he-muted);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
      }
      .he-search-clear:hover { background: var(--he-hover); color: var(--he-text); }

      /* Two-pane body */
      .he-body {
        flex: 1;
        min-height: 0;
        display: flex;
        overflow: hidden;
      }
      .he-nav {
        flex: 0 0 256px;
        width: 256px;
        padding: 12px 0 24px;
        overflow-y: auto;
        border-right: 1px solid var(--he-border-subtle);
        box-sizing: border-box;
      }
      .he-nav-item {
        width: calc(100% - 16px);
        min-height: 40px;
        margin: 1px 8px;
        padding: 0 12px 0 16px;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: var(--he-muted);
        font: inherit;
        font-size: 13.5px;
        font-weight: 500;
        display: flex;
        align-items: center;
        gap: 16px;
        text-align: left;
        cursor: pointer;
        box-sizing: border-box;
      }
      .he-nav-item:hover { background: var(--he-hover); color: var(--he-text); }
      .he-nav-item.is-active {
        background: var(--he-accent-soft);
        color: var(--he-text);
      }
      .he-nav-item.is-active svg { color: var(--he-accent); }
      .he-nav-item svg { width: 20px; height: 20px; flex-shrink: 0; opacity: 0.9; }
      .he-nav-sep {
        height: 1px;
        margin: 8px 18px;
        background: var(--he-border-subtle);
      }

      /* Scrollable main column: 680px centered */
      .he-main {
        flex: 1;
        min-width: 0;
        overflow-y: auto;
        padding: 16px 28px 64px;
        box-sizing: border-box;
      }
      .he-container {
        max-width: 680px;
        width: 100%;
        margin: 0 auto;
      }
      .he-container--wide {
        max-width: 960px;
      }

      /* Section title OUTSIDE card (real settings-section layout) */
      .he-section { margin-bottom: 22px; }
      .he-section-title {
        margin: 0 0 10px 4px;
        font-size: 14px;
        font-weight: 500;
        color: var(--he-text);
      }
      .he-card {
        background: var(--he-card-bg);
        border-radius: 10px;
        box-shadow: var(--he-elevation-0);
        overflow: hidden;
      }
      .he-card--padded { padding: 16px 20px; }

      /* Subpage header */
      .he-subpage-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 14px;
        min-height: 40px;
      }
      .he-subpage-left {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
      }
      .he-subpage-title {
        margin: 0;
        font-size: 16px;
        font-weight: 500;
        color: var(--he-text);
      }
      .he-subpage-desc {
        margin: 0 0 12px 4px;
        font-size: 13px;
        color: var(--he-muted);
      }

      /* Rows matching cr-row / settings-toggle-button / cr-link-row */
      .he-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        min-height: 50px;
        padding: 10px 20px;
        border-top: 1px solid var(--he-border-subtle);
        box-sizing: border-box;
      }
      .he-row:first-child { border-top: 0; }
      .he-row--compact { min-height: 44px; padding: 8px 20px; }
      .he-row--indented {
        margin-inline-start: 36px;
        padding-inline-start: 16px;
      }
      .he-row--disabled { opacity: 0.48; pointer-events: none; }
      .he-row--clickable {
        cursor: pointer;
        width: 100%;
        border-left: 0;
        border-right: 0;
        border-bottom: 0;
        background: transparent;
        text-align: left;
        font: inherit;
        color: inherit;
      }
      .he-row--clickable:hover { background: var(--he-hover); }
      .he-row-start {
        display: flex;
        align-items: center;
        gap: 16px;
        flex: 1;
        min-width: 0;
      }
      .he-row-icon {
        width: 20px;
        height: 20px;
        flex-shrink: 0;
        color: var(--he-muted);
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .he-row-icon svg { width: 20px; height: 20px; }
      .he-row-text { flex: 1; min-width: 0; }
      .he-row-label {
        font-size: 13px;
        font-weight: 400;
        color: var(--he-text);
      }
      .he-row-label--strong { font-weight: 500; }
      .he-row-sub {
        margin-top: 2px;
        font-size: 12.5px;
        color: var(--he-muted);
        line-height: 1.4;
      }
      .he-row-end {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
      }
      .he-card-subsection {
        padding: 12px 20px 6px;
        font-size: 12.5px;
        font-weight: 500;
        color: var(--he-muted);
        border-top: 1px solid var(--he-border-subtle);
      }
      .he-card-subsection:first-child { border-top: 0; }

      /* cr-button / cr-icon-button exact radii (8px / 6px), zero pill */
      .he-btn {
        height: 32px;
        padding: 0 14px;
        border-radius: 8px;
        border: 1px solid var(--he-border);
        background: transparent;
        color: var(--he-accent);
        font: inherit;
        font-size: 13px;
        font-weight: 500;
        white-space: nowrap;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        cursor: pointer;
      }
      .he-btn:hover { background: var(--he-hover); }
      .he-btn--primary {
        border-color: transparent;
        background: var(--he-accent);
        color: #ffffff;
      }
      html[data-theme="dark"] .he-btn--primary {
        color: #111318;
      }
      .he-btn--primary:hover { filter: brightness(1.06); background: var(--he-accent); }
      .he-btn--neutral { color: var(--he-text); }
      .he-btn--danger { color: #d93025; border-color: rgba(217, 48, 37, 0.35); }
      html[data-theme="dark"] .he-btn--danger { color: #f28b82; border-color: rgba(242, 139, 130, 0.35); }
      .he-btn--sm { height: 28px; padding: 0 10px; font-size: 12px; }

      .he-icon-btn {
        width: 32px;
        height: 32px;
        padding: 0;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: var(--he-muted);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        flex-shrink: 0;
      }
      .he-icon-btn:hover { background: var(--he-hover); color: var(--he-text); }
      .he-icon-btn svg { width: 18px; height: 18px; }

      /* cr-toggle GM3 geometry (34x18) */
      .he-switch {
        position: relative;
        width: 34px;
        height: 18px;
        border-radius: 999px;
        border: 1px solid var(--he-muted);
        background: transparent;
        cursor: pointer;
        flex-shrink: 0;
        transition: background-color 140ms ease, border-color 140ms ease;
        box-sizing: border-box;
        padding: 0;
      }
      .he-switch::after {
        content: "";
        position: absolute;
        top: 2px;
        left: 2px;
        width: 12px;
        height: 12px;
        border-radius: 50%;
        background: var(--he-muted);
        transition: transform 140ms ease, width 140ms ease, height 140ms ease, top 140ms ease, background-color 140ms ease;
      }
      .he-switch[aria-checked="true"] {
        border-color: var(--he-accent);
        background: var(--he-accent);
      }
      .he-switch[aria-checked="true"]::after {
        width: 14px;
        height: 14px;
        top: 1px;
        transform: translateX(15px);
        background: #ffffff;
      }
      html[data-theme="dark"] .he-switch[aria-checked="true"]::after {
        background: #161818;
      }

      /* Form controls */
      .he-select {
        height: 32px;
        padding: 0 28px 0 10px;
        border-radius: 6px;
        border: 1px solid var(--he-border);
        background: var(--he-surface-subtle);
        color: var(--he-text);
        font: inherit;
        font-size: 13px;
        cursor: pointer;
      }
      .he-select:focus { outline: 2px solid var(--he-accent); outline-offset: -1px; }
      html[data-theme="dark"] .he-select option { background: #222424; color: #f1f0f0; }

      .he-input {
        height: 34px;
        padding: 0 10px;
        border-radius: 6px;
        border: 1px solid var(--he-border);
        background: var(--he-surface-subtle);
        color: var(--he-text);
        font: inherit;
        font-size: 13px;
        box-sizing: border-box;
      }
      .he-input:focus { outline: 2px solid var(--he-accent); outline-offset: -1px; background: var(--he-card-bg); }
      .he-input--invalid { border-color: #d93025 !important; outline-color: #d93025 !important; }
      .he-error-text { margin-top: 4px; font-size: 12px; color: #d93025; }
      html[data-theme="dark"] .he-error-text { color: #f28b82; }

      /* Exact appearance_layout_page.css Vertical Left/Right browser layout selector */
      .he-layout-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 196px));
        gap: 14px;
        padding: 16px 20px 14px;
      }
      .he-layout-card {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        padding: 0;
        border: 0;
        background: transparent;
        color: inherit;
        font: inherit;
        cursor: pointer;
        text-align: left;
      }
      .he-layout-preview {
        width: 100%;
        aspect-ratio: 16 / 10;
        border-radius: 6px;
        padding: 3px;
        margin-bottom: 8px;
        background: var(--he-preview-frame);
        border: 1px solid var(--he-border);
        outline: 2px solid transparent;
        outline-offset: 2px;
        display: flex;
        flex-direction: column;
        gap: 2px;
        box-sizing: border-box;
      }
      .he-layout-card.is-selected .he-layout-preview {
        outline-color: var(--he-accent);
      }
      .he-layout-preview--vertical {
        display: grid;
        grid-template-columns: 26% 1fr;
        gap: 3px;
      }
      .he-layout-preview--vertical-right {
        display: grid;
        grid-template-columns: 1fr 26%;
        gap: 3px;
      }
      .he-pv-bar {
        display: flex;
        align-items: center;
        gap: 2px;
        height: 8px;
        flex-shrink: 0;
      }
      .he-pv-bar--compact {
        display: grid;
        grid-template-columns: 2fr 3fr;
        gap: 2px;
        height: 9px;
      }
      .he-pv-bar--dynamic {
        height: 10px;
        gap: 3px;
      }
      .he-pv-tabs {
        display: flex;
        align-items: center;
        gap: 2px;
        height: 100%;
        flex: 1;
      }
      .he-pv-tab {
        width: 26%;
        height: 100%;
        border-radius: 3px;
        background: var(--he-preview-tab-inactive);
      }
      .he-pv-tab.is-active { background: var(--he-preview-tab-active); }
      .he-pv-toolbar {
        height: 9px;
        border-radius: 3px;
        background: var(--he-preview-tab-active);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 0 4px;
        box-sizing: border-box;
      }
      .he-pv-url {
        width: 65%;
        height: 4px;
        border-radius: 2px;
        background: var(--he-preview-bar);
      }
      .he-pv-content {
        flex: 1;
        min-height: 0;
        border-radius: 4px;
        background: var(--he-preview-content);
      }
      .he-pv-sidebar {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 1px 0;
      }
      .he-pv-sidebar .he-pv-tab { width: 100%; height: 8px; }
      .he-pv-vmain {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }
      .he-layout-meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-size: 13px;
        color: var(--he-text);
        padding: 0 2px;
      }
      .he-radio-disc {
        width: 16px;
        height: 16px;
        border-radius: 50%;
        border: 2px solid var(--he-muted);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        box-sizing: border-box;
      }
      .he-radio-disc.is-checked { border-color: var(--he-accent); }
      .he-radio-disc.is-checked::after {
        content: "";
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--he-accent);
      }

      /* Radio list rows (On startup, Push server, etc.) */
      .he-radio-row {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        padding: 11px 20px;
        border-top: 1px solid var(--he-border-subtle);
        cursor: pointer;
      }
      .he-radio-row:first-child { border-top: 0; }
      .he-radio-row:hover { background: var(--he-hover); }

      /* Containers list & color swatches */
      .he-container-icon-badge {
        width: 28px;
        height: 28px;
        border-radius: 8px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        background: var(--he-surface-subtle);
      }
      .he-container-icon-badge svg { width: 18px; height: 18px; }
      .he-swatch-grid {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      .he-swatch {
        width: 26px;
        height: 26px;
        border-radius: 50%;
        border: 2px solid transparent;
        cursor: pointer;
        box-sizing: border-box;
      }
      .he-swatch.is-selected {
        outline: 2px solid var(--he-accent);
        outline-offset: 2px;
      }
      .he-icon-picker {
        display: grid;
        grid-template-columns: repeat(6, 1fr);
        gap: 6px;
      }
      .he-icon-pick {
        height: 34px;
        border-radius: 8px;
        border: 1px solid var(--he-border);
        background: transparent;
        color: var(--he-muted);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
      }
      .he-icon-pick:hover { background: var(--he-hover); color: var(--he-text); }
      .he-icon-pick.is-selected {
        border-color: var(--he-accent);
        background: var(--he-accent-soft);
        color: var(--he-accent);
      }
      .he-icon-pick svg { width: 18px; height: 18px; }

      /* Keyboard shortcuts subpage (browser_shortcuts_page.html) */
      .he-shortcut-chips {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
      }
      .he-shortcut-chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 26px;
        padding: 0 6px 0 9px;
        border-radius: 6px;
        background: var(--he-surface-subtle);
        border: 1px solid var(--he-border);
        font-family: ui-monospace, "Cascadia Mono", Consolas, monospace;
        font-size: 12px;
        color: var(--he-text);
      }
      .he-shortcut-chip button {
        width: 18px;
        height: 18px;
        padding: 0;
        border: 0;
        border-radius: 4px;
        background: transparent;
        color: var(--he-muted);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
      }
      .he-shortcut-chip button:hover { background: var(--he-hover); color: var(--he-text); }
      .he-shortcut-chip button svg { width: 13px; height: 13px; }
      .he-capture-target {
        width: 100%;
        padding: 20px 14px;
        border-radius: 8px;
        border: 2px dashed var(--he-border);
        text-align: center;
        font-size: 13px;
        color: var(--he-muted);
        cursor: pointer;
        box-sizing: border-box;
      }
      .he-capture-target.is-recording {
        border-color: var(--he-accent);
        background: var(--he-accent-soft);
        color: var(--he-text);
      }

      /* Scoped WebUI modal dialog (for container editor / clear browsing data / shortcut capture / search engine) */
      .he-dialog-backdrop {
        position: fixed;
        inset: 0;
        z-index: 9000;
        background: rgba(0, 0, 0, 0.42);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
      }
      .he-dialog {
        width: 100%;
        max-width: 440px;
        border-radius: 10px;
        background: var(--he-card-bg);
        color: var(--he-text);
        box-shadow: 0 0 0 1px var(--he-border), 0 12px 32px rgba(0, 0, 0, 0.28);
        overflow: hidden;
      }
      .he-dialog-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 16px 20px 10px;
      }
      .he-dialog-head h3 { margin: 0; font-size: 16px; font-weight: 500; }
      .he-dialog-body {
        padding: 6px 20px 16px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .he-dialog-foot {
        padding: 10px 20px 16px;
        display: flex;
        justify-content: flex-end;
        gap: 8px;
      }
      .he-tabs-bar {
        display: grid;
        grid-template-columns: 1fr 1fr;
        border-bottom: 1px solid var(--he-border-subtle);
        margin-bottom: 4px;
      }
      .he-tab-btn {
        height: 36px;
        border: 0;
        border-bottom: 2px solid transparent;
        background: transparent;
        color: var(--he-muted);
        font: inherit;
        font-weight: 500;
        cursor: pointer;
      }
      .he-tab-btn.is-active {
        color: var(--he-accent);
        border-bottom-color: var(--he-accent);
      }

      /* Extensions grid matching extensions-item + uBlock Helium component badge */
      .he-ext-devbar {
        padding: 8px 20px;
        background: var(--he-card-bg);
        border-top: 1px solid var(--he-border-subtle);
        border-bottom: 1px solid var(--he-border-subtle);
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .he-ext-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
        gap: 14px;
      }
      .he-ext-card {
        background: var(--he-card-bg);
        border-radius: 8px;
        box-shadow: var(--he-elevation-0);
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        min-height: 152px;
      }
      .he-ext-card-main {
        padding: 16px 20px 12px;
        display: flex;
        gap: 16px;
      }
      .he-ext-icon-box {
        position: relative;
        width: 36px;
        height: 36px;
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .he-ext-icon-box > svg { width: 32px; height: 32px; }
      .he-ext-helium-badge {
        position: absolute;
        right: -5px;
        bottom: -4px;
        width: 20px;
        height: 20px;
        border-radius: 6px;
        background: #3450d1;
        color: #ffffff;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 0 0 1.5px var(--he-card-bg);
      }
      .he-ext-helium-badge svg { width: 14px; height: 14px; }
      .he-ext-footer {
        padding: 8px 16px 10px 20px;
        border-top: 1px solid var(--he-border-subtle);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }

      /* Side Panel exact parity (side-panel-webui-customize.patch / general) */
      .he-sp-wrap {
        padding: 6px 6px 16px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        color: var(--h-text, #1a1c1c);
      }
      .he-sp-card {
        border-radius: 9px;
        background: var(--h-card-bg, #ffffff);
        border: 1px solid var(--h-border, rgba(26, 28, 28, 0.12));
        padding: 10px 12px;
      }
      .he-sp-heading {
        height: 28px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 13px;
        font-weight: 500;
        margin-bottom: 6px;
      }
      .he-sp-segmented {
        height: 36px;
        padding: 2px;
        border-radius: 11px;
        background: var(--h-surface-subtle, rgba(0, 0, 0, 0.06));
        display: flex;
        align-items: stretch;
        gap: 2px;
        box-sizing: border-box;
      }
      .he-sp-seg-btn {
        flex: 1;
        min-width: 0;
        height: 100%;
        padding: 4px 6px;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: var(--h-text-secondary, #5d5e5f);
        font: inherit;
        font-size: 12.5px;
        font-weight: 500;
        cursor: pointer;
      }
      .he-sp-card .he-theme-swatch-btn {
        width: 24px;
        height: 24px;
      }
      .he-sp-seg-btn.is-active {
        background: var(--h-card-bg, #ffffff);
        color: var(--h-text, #1a1c1c);
        box-shadow: 0 0 0 1px var(--h-border, rgba(0, 0, 0, 0.08));
      }
      .he-sp-color-row {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
        margin-top: 8px;
      }
      .he-sp-color-opt {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px;
        border-radius: 12px;
        border: 1px solid var(--h-border, rgba(0, 0, 0, 0.1));
        background: var(--h-surface-subtle, rgba(0, 0, 0, 0.03));
        color: var(--h-text, #1a1c1c);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
      }
      .he-sp-color-opt.is-active {
        outline: 2px solid var(--h-primary, #3450d1);
        outline-offset: -1px;
      }
      .he-sp-tile {
        width: 22px;
        height: 22px;
        border-radius: 8px;
        flex-shrink: 0;
        border: 1px solid rgba(128, 128, 128, 0.25);
      }
      .he-sp-mini-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 6px 0;
        border-top: 1px solid var(--h-border-subtle, rgba(0, 0, 0, 0.06));
        font-size: 12.5px;
      }
      .he-sp-mini-row:first-of-type { border-top: 0; }

      /* Banner / Callout inside Services & Setup */
      .he-warning-box {
        margin: 8px 20px 14px;
        padding: 10px 12px;
        border-radius: 8px;
        background: var(--he-surface-subtle);
        border: 1px solid var(--he-border);
        font-size: 12.5px;
        color: var(--he-muted);
      }
      .he-warning-box b { color: var(--he-text); }

      @media (prefers-color-scheme: dark) {
        html[data-theme="device"] {
          --he-bg: #161818;
          --he-card-bg: #222424;
          --he-surface-subtle: #2b2d2e;
          --he-hover: rgba(255, 255, 255, 0.07);
          --he-border: rgba(255, 255, 255, 0.12);
          --he-border-subtle: rgba(255, 255, 255, 0.08);
          --he-text: #f1f0f0;
          --he-muted: #a2a3a5;
          --he-preview-frame: #181a1c;
          --he-preview-bar: #3d4045;
          --he-preview-tab-active: #35373a;
          --he-preview-tab-inactive: rgba(255, 255, 255, 0.11);
          --he-preview-content: #222426;
        }
      }

      /* Theme Swatches & Hue Slider */
      .he-theme-swatches {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
      }
      .he-theme-swatch-btn {
        width: 28px;
        height: 28px;
        border-radius: 50%;
        border: 2px solid transparent;
        padding: 0;
        cursor: pointer;
        box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.18);
        transition: transform 0.12s ease;
      }
      .he-theme-swatch-btn:hover { transform: scale(1.08); }
      .he-theme-swatch-btn.is-selected {
        border-color: var(--he-bg);
        outline: 2px solid var(--he-accent);
      }
      .he-hue-slider {
        -webkit-appearance: none;
        appearance: none;
        width: 148px;
        height: 8px;
        border-radius: 999px;
        background: linear-gradient(90deg, #ff3b30, #ff9500, #ffcc00, #34c759, #00c7be, #007aff, #5856d6, #af52de, #ff2d55, #ff3b30);
        outline: none;
        cursor: pointer;
      }
      .he-hue-slider::-webkit-slider-thumb {
        -webkit-appearance: none;
        appearance: none;
        width: 16px;
        height: 16px;
        border-radius: 50%;
        background: #ffffff;
        border: 2px solid var(--he-accent);
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
        cursor: pointer;
      }
      .he-avatar-grid {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        align-items: center;
      }
      .he-avatar-pick {
        padding: 3px;
        border-radius: 50%;
        border: 2px solid transparent;
        background: transparent;
        cursor: pointer;
        display: inline-flex;
      }
      .he-avatar-pick.is-selected { border-color: var(--he-accent); }
      .he-prof-color-input {
        width: 28px;
        height: 28px;
        padding: 0;
        border: 1px solid var(--he-border);
        border-radius: 50%;
        background: transparent;
        cursor: pointer;
        overflow: hidden;
      }
      .he-prof-color-input::-webkit-color-swatch-wrapper { padding: 0; }
      .he-prof-color-input::-webkit-color-swatch { border: none; border-radius: 50%; }

      /* Atmosphere & Seasonal Theme Picker */
      .he-atmo-groups {
        display: flex;
        flex-direction: column;
        gap: 8px;
        width: 100%;
      }
      .he-atmo-picker {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .he-atmo-pill {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        height: 30px;
        padding: 0 10px;
        border-radius: 8px;
        border: 1px solid var(--he-border);
        background: transparent;
        color: var(--he-text);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 110ms ease, border-color 110ms ease;
      }
      .he-atmo-pill:hover { background: var(--he-hover); }
      .he-atmo-pill.is-active {
        background: var(--he-accent-soft);
        border-color: var(--he-accent);
        color: var(--he-accent);
      }
      .he-atmo-swatch {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex-shrink: 0;
        box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.14);
      }
      .he-atmo-swatch--off {
        background: transparent;
        border: 1.5px solid var(--he-text-muted);
        box-shadow: none;
      }
      .he-atmo-desc {
        font-size: 12px;
        color: var(--he-text-secondary);
        line-height: 1.45;
      }

      /* Bookmarks Folder Tree */
      .he-bm-tree-item {
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 4px 8px;
        border-radius: 8px;
        cursor: pointer;
        user-select: none;
        font-size: 13px;
        color: var(--he-text);
      }
      .he-bm-tree-item:hover { background: var(--he-hover); }
      .he-bm-tree-item.is-active {
        background: var(--he-accent-soft);
        color: var(--he-accent);
        font-weight: 500;
      }
      .he-bm-chevron {
        width: 18px;
        height: 18px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: 4px;
        flex-shrink: 0;
        opacity: 0.72;
      }
      .he-bm-chevron:hover { background: var(--he-hover); opacity: 1; }
      .he-bm-chevron svg { width: 14px; height: 14px; }
      .he-bm-breadcrumbs {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
        font-size: 13px;
      }
      .he-bm-crumb {
        background: none;
        border: 0;
        color: var(--he-muted);
        font: inherit;
        font-weight: 500;
        cursor: pointer;
        padding: 2px 6px;
        border-radius: 6px;
      }
      .he-bm-crumb:hover { background: var(--he-hover); color: var(--he-text); }
      .he-bm-crumb.is-current { color: var(--he-text); font-weight: 600; cursor: default; }

      /* Incognito NTP + Fallback (clean-incognito-guest-ntp.patch) */
      html[data-incognito="true"] .h-ntp {
        background: #202124 !important;
        color: #e8eaed !important;
      }
      html[data-incognito="true"] .h-ntp .h-ntp-tiles,
      html[data-incognito="true"] .h-ntp .h-ntp-customize-btn,
      html[data-incognito="true"] .h-ntp .h-ntp-shortcut-grid {
        display: none !important;
      }
      .he-incognito-ntp {
        width: 100%;
        height: 100%;
        min-height: 100%;
        background: #202124;
        color: #e8eaed;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: flex-start;
        padding: 64px 32px 48px;
        overflow-y: auto;
        box-sizing: border-box;
        font-family: var(--h-font, "Segoe UI", system-ui, -apple-system, sans-serif);
      }
      .he-incognito-card {
        width: 100%;
        max-width: 600px;
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
      }
      .he-incognito-icon {
        width: 72px;
        height: 72px;
        color: #9aa0a6;
        margin-bottom: 18px;
      }
      .he-incognito-icon svg { width: 100%; height: 100%; display: block; }
      .he-incognito-title {
        margin: 0 0 14px;
        font-size: 24px;
        font-weight: 400;
        line-height: 1.3;
        color: #e8eaed;
      }
      .he-incognito-subtitle {
        margin: 0 0 28px;
        font-size: 13.5px;
        line-height: 1.55;
        color: #9aa0a6;
        max-width: 560px;
      }
      .he-incognito-cols {
        width: 100%;
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 32px;
        text-align: left;
      }
      .he-incognito-col h2 {
        margin: 0 0 10px;
        font-size: 13px;
        font-weight: 500;
        color: #e8eaed;
      }
      .he-incognito-col ul {
        margin: 0;
        padding-left: 18px;
        color: #9aa0a6;
        font-size: 13px;
        line-height: 1.7;
      }
      @media (max-width: 640px) {
        .he-incognito-cols { grid-template-columns: 1fr; gap: 20px; }
      }

      /* Quiet Hover-Reveal Scrollbars (no scrollbar-width: thin which breaks WebKit pill styling in Chromium) */
      .he-nav, .h-webui-sidebar {
        scrollbar-width: none;
      }
      .he-nav::-webkit-scrollbar,
      .h-webui-sidebar::-webkit-scrollbar {
        display: none;
        width: 0;
        height: 0;
      }
      .h-webui-main::-webkit-scrollbar,
      .h-side-panel-body::-webkit-scrollbar,
      .h-modal::-webkit-scrollbar,
      .he-main::-webkit-scrollbar,
      .he-dialog-body::-webkit-scrollbar,
      .he-incognito-ntp::-webkit-scrollbar {
        width: 7px;
        height: 7px;
        background: transparent;
      }
      .h-webui-main::-webkit-scrollbar-track,
      .h-side-panel-body::-webkit-scrollbar-track,
      .h-modal::-webkit-scrollbar-track,
      .he-main::-webkit-scrollbar-track,
      .he-dialog-body::-webkit-scrollbar-track,
      .he-incognito-ntp::-webkit-scrollbar-track {
        background: transparent;
      }
      .h-webui-main::-webkit-scrollbar-button,
      .h-side-panel-body::-webkit-scrollbar-button,
      .h-modal::-webkit-scrollbar-button,
      .he-main::-webkit-scrollbar-button,
      .he-dialog-body::-webkit-scrollbar-button,
      .he-incognito-ntp::-webkit-scrollbar-button {
        display: none;
        width: 0;
        height: 0;
      }
      .h-webui-main::-webkit-scrollbar-corner,
      .h-side-panel-body::-webkit-scrollbar-corner,
      .h-modal::-webkit-scrollbar-corner,
      .he-main::-webkit-scrollbar-corner,
      .he-dialog-body::-webkit-scrollbar-corner,
      .he-incognito-ntp::-webkit-scrollbar-corner {
        background: transparent;
      }
      .h-webui-main::-webkit-scrollbar-thumb,
      .h-side-panel-body::-webkit-scrollbar-thumb,
      .h-modal::-webkit-scrollbar-thumb,
      .he-main::-webkit-scrollbar-thumb,
      .he-dialog-body::-webkit-scrollbar-thumb,
      .he-incognito-ntp::-webkit-scrollbar-thumb {
        background: transparent;
        border-radius: 999px;
        border: 2px solid transparent;
        background-clip: content-box;
      }
      .h-webui-main:hover::-webkit-scrollbar-thumb,
      .h-side-panel-body:hover::-webkit-scrollbar-thumb,
      .h-modal:hover::-webkit-scrollbar-thumb,
      .he-main:hover::-webkit-scrollbar-thumb,
      .he-dialog-body:hover::-webkit-scrollbar-thumb,
      .he-incognito-ntp:hover::-webkit-scrollbar-thumb {
        background: rgba(15, 23, 42, 0.16);
        background-clip: content-box;
      }
      .h-webui-main::-webkit-scrollbar-thumb:hover,
      .h-side-panel-body::-webkit-scrollbar-thumb:hover,
      .h-modal::-webkit-scrollbar-thumb:hover,
      .he-main::-webkit-scrollbar-thumb:hover,
      .he-dialog-body::-webkit-scrollbar-thumb:hover,
      .he-incognito-ntp::-webkit-scrollbar-thumb:hover {
        background: rgba(15, 23, 42, 0.32);
        background-clip: content-box;
      }
      html[data-theme="dark"] .h-webui-main:hover::-webkit-scrollbar-thumb,
      html[data-theme="dark"] .h-side-panel-body:hover::-webkit-scrollbar-thumb,
      html[data-theme="dark"] .h-modal:hover::-webkit-scrollbar-thumb,
      html[data-theme="dark"] .he-main:hover::-webkit-scrollbar-thumb,
      html[data-theme="dark"] .he-dialog-body:hover::-webkit-scrollbar-thumb,
      html[data-theme="dark"] .he-incognito-ntp:hover::-webkit-scrollbar-thumb {
        background: rgba(255, 255, 255, 0.18);
        background-clip: content-box;
      }
      html[data-theme="dark"] .h-webui-main::-webkit-scrollbar-thumb:hover,
      html[data-theme="dark"] .h-side-panel-body::-webkit-scrollbar-thumb:hover,
      html[data-theme="dark"] .h-modal::-webkit-scrollbar-thumb:hover,
      html[data-theme="dark"] .he-main::-webkit-scrollbar-thumb:hover,
      html[data-theme="dark"] .he-dialog-body::-webkit-scrollbar-thumb:hover,
      html[data-theme="dark"] .he-incognito-ntp::-webkit-scrollbar-thumb:hover {
        background: rgba(255, 255, 255, 0.34);
        background-clip: content-box;
      }

      @media (max-width: 900px) {
        .he-nav { flex-basis: 204px; width: 204px; }
        .he-layout-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      }
    
      .he-truncate {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        min-width: 0;
      }
      .he-hist-row {
        display: flex; align-items: center; gap: 12px; padding: 9px 18px;
        border-top: 1px solid var(--he-divider); min-height: 44px;
      }
      .he-hist-row:first-child { border-top: 0; }
      .he-hist-row:hover { background: var(--he-hover); }
      .he-hist-row.is-selected { background: var(--he-accent-soft); }
      .he-hist-check { width: 15px; height: 15px; flex-shrink: 0; accent-color: var(--he-accent); cursor: pointer; }
      .he-hist-time { width: 52px; flex-shrink: 0; font-size: 12px; color: var(--he-muted); font-variant-numeric: tabular-nums; }
      .he-hist-link { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 10px; cursor: pointer; text-align: left; }
      .he-hist-title { font-size: 13.5px; font-weight: 500; color: var(--he-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1 1 auto; min-width: 0; }
      .he-hist-host { font-size: 12px; color: var(--he-muted); flex-shrink: 0; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .he-hist-bulkbar {
        display: flex; align-items: center; justify-content: space-between; gap: 12px;
        padding: 10px 16px; margin-bottom: 14px; border-radius: 10px;
        background: var(--he-card-bg); border: 1px solid var(--he-accent);
      }
      .he-dl-row {
        display: flex; align-items: center; justify-content: space-between; gap: 16px;
        padding: 12px 18px; border-top: 1px solid var(--he-divider);
      }
      .he-dl-row:first-child { border-top: 0; }
      .he-dl-row:hover { background: var(--he-hover); }
      .he-dl-start { display: flex; align-items: center; gap: 14px; flex: 1 1 auto; min-width: 0; }
      .he-dl-text { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
      .he-dl-name { font-size: 14px; font-weight: 560; color: var(--he-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .he-dl-meta { font-size: 12.5px; color: var(--he-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
      .he-dl-status--warn { color: #d93025; }
      html[data-theme="dark"] .he-dl-status--warn { color: #f28b82; }
      .hw-root, .he-shell { font-family: var(--h-font); font-size: 14px; font-weight: 480; }
      .hw-brand h1, .he-title, .he-brand h1 { font-size: 21px; font-weight: 620; }
      .hw-nav-item, .he-nav-btn { font-size: 14px; font-weight: 520; }
      .hw-nav-item.is-active, .he-nav-btn.is-active { font-weight: 620; }
      .hw-sec-title, .he-sec-h { font-size: 15px; font-weight: 620; }
      .hw-row-title, .he-row-label { font-size: 14px; font-weight: 540; }
      .hw-row-sub, .he-row-sub { font-size: 13px; font-weight: 460; }
      .hw-btn, .hw-select, .hw-input, .he-btn, .he-select, .he-input { font-size: 13.5px; font-weight: 520; }
      .hw-search input, .he-search input { font-size: 14px; font-weight: 500; }
      .hw-ext-name, .he-ext-title { font-size: 14.5px; font-weight: 600; }
      .hw-ext-desc, .he-ext-sub { font-size: 13px; font-weight: 460; }
      .hw-list-title, .he-item-title { font-size: 14px; font-weight: 540; }
      .hw-list-url, .hw-list-time, .he-item-url { font-size: 12.5px; font-weight: 460; }
`;
    document.head.appendChild(style);
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function hostOf(url) {
    try { return new URL(url).hostname; } catch { return ''; }
  }

  // Exact Chromium/Helium Vertical Left/Right layout preview miniature generator
  function renderLayoutPreviewCard(opt, activeSide) {
    const selected = activeSide === opt.id;
    const isRight = opt.id === 'right';
    const sidebarHtml = `
      <div class="he-pv-sidebar">
        <span class="he-pv-tab is-active"></span>
        <span class="he-pv-tab"></span>
        <span class="he-pv-tab"></span>
      </div>
    `;
    const mainHtml = `
      <div class="he-pv-vmain">
        <div class="he-pv-toolbar"><span class="he-pv-url"></span></div>
        <div class="he-pv-content"></div>
      </div>
    `;
    const body = isRight ? `${mainHtml}${sidebarHtml}` : `${sidebarHtml}${mainHtml}`;
    return `
      <button type="button" class="he-layout-card ${selected ? 'is-selected' : ''}" data-vertical-side-choice="${opt.id}" role="radio" aria-checked="${selected}">
        <div class="he-layout-preview ${isRight ? 'he-layout-preview--vertical-right' : 'he-layout-preview--vertical'}">
          ${body}
        </div>
        <div class="he-layout-meta">
          <span>${esc(opt.label)}</span>
          <span class="he-radio-disc ${selected ? 'is-checked' : ''}" aria-hidden="true"></span>
        </div>
      </button>
    `;
  }

  function toggleHtml({ sec, key, checked, label, sub = '', indented = false, disabled = false, id = '' }) {
    return `
      <div class="he-row ${indented ? 'he-row--indented' : ''} ${disabled ? 'he-row--disabled' : ''}" ${id ? `id="${esc(id)}"` : ''}>
        <div class="he-row-text">
          <div class="he-row-label">${esc(label)}</div>
          ${sub ? `<div class="he-row-sub">${sub}</div>` : ''}
        </div>
        <button type="button" class="he-switch" role="switch"
          aria-label="${esc(label)}" aria-checked="${Boolean(checked)}"
          data-toggle-sec="${esc(sec)}" data-toggle-key="${esc(key)}"></button>
      </div>
    `;
  }

  function selectHtml({ sec, key, value, label, sub = '', options = [], indented = false, type = 'string' }) {
    return `
      <div class="he-row ${indented ? 'he-row--indented' : ''}">
        <div class="he-row-text">
          <div class="he-row-label">${esc(label)}</div>
          ${sub ? `<div class="he-row-sub">${sub}</div>` : ''}
        </div>
        <select class="he-select" aria-label="${esc(label)}" data-select-sec="${esc(sec)}" data-select-key="${esc(key)}" data-select-type="${type}">
          ${options.map((o) => `<option value="${esc(o.value)}" ${String(value) === String(o.value) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
        </select>
      </div>
    `;
  }

  function linkRowHtml({ icon = '', label, sub = '', actionAttr = '', trailing = 'chevron', badge = '' }) {
    return `
      <button type="button" class="he-row he-row--clickable" ${actionAttr}>
        <div class="he-row-start">
          ${icon ? `<span class="he-row-icon">${icon}</span>` : ''}
          <div class="he-row-text">
            <div class="he-row-label">${esc(label)}</div>
            ${sub ? `<div class="he-row-sub">${sub}</div>` : ''}
          </div>
        </div>
        <div class="he-row-end">
          ${badge}
          ${trailing === 'chevron' ? `<span class="he-row-icon" style="width:18px;height:18px;">${ICONS.chevronRight}</span>` : ''}
          ${trailing === 'external' ? `<span class="he-row-icon" style="width:16px;height:16px;">${ICONS.openInNew}</span>` : ''}
        </div>
      </button>
    `;
  }

  // Persistent ephemeral UI state inside Settings, Bookmarks, and Side Panel across re-renders
  const uiState = {
    settingsQuery: '',
    shortcutsQuery: '',
    servicesOriginDraft: null,
    servicesOriginInvalid: false,
    noiseInputDraft: '',
    lastSettingsRouteKey: '',
    lastSettingsScrollTop: 0,
    bmFolder: 'bar',
    bmExpanded: new Set(['bar', 'other']),
    bmQuery: '',
    spSubView: 'main',
  };

  function renderIncognitoNtp(container, state) {
    ensureWebUiStyles();
    if (!container) return;
    if (!state || state.incognito !== false) {
      document.documentElement?.setAttribute('data-incognito', 'true');
    }
    container.innerHTML = `
      <div class="he-incognito-ntp" role="main" aria-label="Incognito New Tab">
        <div class="he-incognito-card">
          <div class="he-incognito-icon" aria-hidden="true">${ICONS.incognito}</div>
          <h1 class="he-incognito-title">You've gone Incognito</h1>
          <p class="he-incognito-subtitle">
            Helium will not save anything about your browsing in Incognito, but downloads and bookmarks will stick around. Your browsing won't leave any traces on this device, and other users won't be able to see your activity.
          </p>
          <div class="he-incognito-cols">
            <div class="he-incognito-col">
              <h2>Helium won't save:</h2>
              <ul>
                <li>Your browsing history</li>
                <li>Cookies and site data</li>
                <li>Information entered in forms</li>
              </ul>
            </div>
            <div class="he-incognito-col">
              <h2>Your activity might still be visible to:</h2>
              <ul>
                <li>Websites you visit</li>
                <li>Your employer or school</li>
                <li>Your internet service provider</li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function showWebUiDialog({ title, bodyHtml, footHtml, onMount }) {
    document.querySelectorAll('.he-dialog-backdrop').forEach((n) => n.remove());
    const bd = document.createElement('div');
    bd.className = 'he-dialog-backdrop';
    bd.innerHTML = `
      <div class="he-dialog" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="he-dialog-head">
          <h3>${esc(title)}</h3>
          <button type="button" class="he-icon-btn" data-he-dlg-close aria-label="Close">${ICONS.close}</button>
        </div>
        <div class="he-dialog-body">${bodyHtml}</div>
        ${footHtml ? `<div class="he-dialog-foot">${footHtml}</div>` : ''}
      </div>
    `;
    const close = () => bd.remove();
    bd.addEventListener('click', (e) => {
      if (e.target === bd || e.target.closest('[data-he-dlg-close]')) close();
    });
    document.body.appendChild(bd);
    if (onMount) onMount(bd, close);
    return close;
  }

  // Exact Chromium/Helium menu items in exact reorder-settings-menu.patch order
  const SETTINGS_MENU = [
    { id: 'people',         label: 'Profiles',                icon: ICONS.people },
    { id: 'appearance',     label: 'Appearance and behavior', icon: ICONS.appearance },
    { id: 'privacy',        label: 'Privacy and security',    icon: ICONS.privacy },
    { id: 'performance',    label: 'Performance',             icon: ICONS.performance },
    { id: 'search',         label: 'Search engine',           icon: ICONS.search },
    { id: 'onStartup',      label: 'On startup',              icon: ICONS.onStartup },
    { sep: true },
    { id: 'languages',      label: 'Languages',               icon: ICONS.languages },
    { id: 'downloads',      label: 'Downloads',               icon: ICONS.downloads },
    { id: 'accessibility',  label: 'Accessibility',           icon: ICONS.accessibility },
    { id: 'system',         label: 'System',                  icon: ICONS.system },
    { id: 'reset',          label: 'Reset settings',          icon: ICONS.reset },
    { sep: true },
    { id: 'extensions',     label: 'Extensions',              icon: ICONS.extensions, href: 'helium://extensions' },
    { id: 'about',          label: 'About Helium',            icon: ICONS.about },
  ];

  function parseSettingsRoute(url) {
    const raw = String(url || '').replace(/^helium:\/\/settings\/?/i, '').split(/[?#]/)[0].trim();
    if (!raw) return { section: 'appearance', sub: '' };
    const [head, ...rest] = raw.split('/').filter(Boolean);
    const sub = rest.join('/').toLowerCase();
    const h = head.toLowerCase();
    if (h === 'people' || h === 'containers' || h === 'manageprofile') {
      const mapped = h === 'people' ? sub : h;
      return { section: 'people', sub: mapped };
    }
    if (h === 'appearance' || h === 'toolbar' || h === 'fonts') {
      return { section: 'appearance', sub: h === 'appearance' ? sub : h };
    }
    if (h === 'privacy' || h === 'security' || h === 'services' || h === 'noise' || h === 'sitesettings' || h === 'cleardata' || h === 'cookies') {
      const mapped = h === 'privacy' ? sub : (h === 'cookies' ? 'sitesettings' : h);
      return { section: 'privacy', sub: mapped };
    }
    if (h === 'performance') return { section: 'performance', sub };
    if (h === 'search' || h === 'searchengines') return { section: 'search', sub: h === 'searchengines' ? 'engines' : sub };
    if (h === 'onstartup' || h === 'startup') return { section: 'onStartup', sub };
    if (h === 'languages') return { section: 'languages', sub };
    if (h === 'downloads') return { section: 'downloads', sub };
    if (h === 'accessibility') return { section: 'accessibility', sub };
    if (h === 'system' || h === 'shortcuts') return { section: 'system', sub: h === 'shortcuts' ? 'shortcuts' : sub };
    if (h === 'reset') return { section: 'reset', sub };
    if (h === 'help' || h === 'about') return { section: 'about', sub };
    return { section: 'appearance', sub: '' };
  }

  function renderSettingsApp(container, url, appState, api, showToast) {
    ensureWebUiStyles();
    const route = parseSettingsRoute(url);
    const s = appState.settings;
    const ap = s.appearance;
    const bh = s.behavior;
    const pr = s.privacy;
    const pf = s.performance;
    const pp = s.people;
    const sr = s.search;
    const st = s.startup;
    const lg = s.languages;
    const dl = s.downloads;
    const ac = s.accessibility;
    const sy = s.system;

    function buildLayoutSection() {
      const layoutOpts = [
        { id: 'left',  label: 'Left' },
        { id: 'right', label: 'Right' },
      ];
      const activeSide = ap.verticalSide === 'right' ? 'right' : 'left';
      const expandForcedOn = ap.zen && !ap.zenSidebarPinned;
      return `
        <section class="he-section">
          <h2 class="he-section-title">Layout</h2>
          <div class="he-card">
            <div class="he-row he-row--compact" style="border-bottom:1px solid var(--he-border-subtle);padding-bottom:8px;">
              <div class="he-row-text"><div class="he-row-label">Browser layout</div></div>
            </div>
            <div class="he-layout-grid" role="radiogroup" aria-label="Browser layout">
              ${layoutOpts.map((o) => renderLayoutPreviewCard(o, activeSide)).join('')}
            </div>
            ${toggleHtml({
              sec: 'appearance', key: 'verticalSide', checked: activeSide === 'right',
              label: 'Show vertical tabs on right side', id: 'row-vertical-side',
            })}
            ${toggleHtml({
              sec: 'appearance', key: 'verticalExpandOnHover',
              checked: expandForcedOn ? true : ap.verticalExpandOnHover,
              disabled: expandForcedOn,
              label: 'Expand vertical tabs on hover',
            })}
            ${toggleHtml({
              sec: 'appearance', key: 'showProgressBar', checked: ap.showProgressBar,
              label: 'Show loading progress in the address bar',
            })}
            ${toggleHtml({
              sec: 'appearance', key: 'zen', checked: ap.zen,
              label: 'Frameless mode',
              sub: 'Automatically hide browser UI until you hover the window edge',
            })}
            ${ap.zen ? `
              ${toggleHtml({
                sec: 'appearance', key: 'zenSidebarPinned', checked: ap.zenSidebarPinned,
                label: 'Always show the sidebar', indented: true,
              })}
              ${toggleHtml({
                sec: 'appearance', key: 'zenTopPinned', checked: ap.zenTopPinned,
                label: 'Always show the top bar', indented: true,
              })}
            ` : ''}
          </div>
        </section>
      `;
    }

    function buildAppearanceSection() {
      const hasHue = ap.customHue !== null && ap.customHue !== undefined && ap.customHue !== '' && Number.isFinite(Number(ap.customHue));
      const hueVal = hasHue ? Number(ap.customHue) : 228;
      return `
        <section class="he-section">
          <h2 class="he-section-title">Appearance</h2>
          <div class="he-card">
            ${selectHtml({
              sec: 'appearance', key: 'theme', value: ap.theme === 'system' ? 'device' : (ap.theme || 'device'),
              label: 'Mode',
              options: [
                { value: 'light',  label: 'Light' },
                { value: 'dark',   label: 'Dark' },
                { value: 'device', label: 'Device' },
              ],
            })}
            <div class="he-row" style="flex-direction:column;align-items:stretch;gap:10px;">
              <div class="he-row-text">
                <div class="he-row-label">Theme color</div>
                <div class="he-row-sub">Choose a preset swatch or pick a custom hue</div>
              </div>
              <div class="he-row-end" style="justify-content:space-between;flex-wrap:wrap;gap:10px;width:100%;">
                <div class="he-theme-swatches" role="radiogroup" aria-label="Theme color swatches">
                  ${THEME_SWATCHES.map((sw) => {
                    const selected = sw.hue === null ? (!hasHue && ap.accent === sw.id) : (hasHue && Number(ap.customHue) === sw.hue);
                    return `<button type="button" class="he-theme-swatch-btn ${selected ? 'is-selected' : ''}"
                      style="background:${sw.bg};" title="${esc(sw.label)}" aria-label="${esc(sw.label)}"
                      data-theme-swatch="${esc(sw.id)}" ${sw.hue !== null ? `data-theme-hue="${sw.hue}"` : ''}></button>`;
                  }).join('')}
                </div>
                <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                  <input type="range" min="0" max="360" value="${hueVal}" class="he-hue-slider" id="he-theme-hue-slider" aria-label="Custom theme hue" />
                  <button type="button" class="he-btn he-btn--sm he-btn--neutral" id="he-reset-theme-btn">Reset to default theme</button>
                </div>
              </div>
            </div>
            <div class="he-row" style="flex-direction:column;align-items:stretch;gap:10px;">
              ${(() => {
                const season = window.__heliumSeason?.resolve?.(ap) || {
                  baseTheme: ap.atmosphereTheme || 'off',
                  autoHoliday: ap.autoHoliday !== false,
                  effectiveTheme: ap.atmosphereTheme || 'off',
                  activeWindows: [],
                  primaryWindow: null,
                  availableIds: ['off', 'desk', 'terminal'],
                  isAutoOverride: false,
                };
                const effId = season.effectiveTheme || 'off';
                const everydayThemes = ATMOSPHERE_THEMES.filter((t) => t.group === 'everyday');
                const activeSeasonalThemes = season.activeWindows
                  .map((w) => ({ win: w, meta: ATMOSPHERE_THEMES.find((t) => t.id === w.id) }))
                  .filter((x) => Boolean(x.meta));
                const activeMeta = ATMOSPHERE_THEMES.find((t) => t.id === effId) || ATMOSPHERE_THEMES[0];
                const subText = season.primaryWindow
                  ? `Seasonal themes activate automatically during holiday windows (${season.activeWindows.map((w) => `${(ATMOSPHERE_THEMES.find((t) => t.id === w.id) || {}).label || w.id}: ${w.rangeLabel}`).join(', ')}).`
                  : 'Everyday themes stay available year-round; seasonal holiday themes appear automatically during their holiday window.';
                return `
                  <div class="he-row-text">
                    <div class="he-row-label">Browser atmosphere</div>
                    <div class="he-row-sub">${esc(subText)}</div>
                  </div>
                  <div class="he-atmo-groups">
                    <div class="he-atmo-picker" role="radiogroup" aria-label="Available atmosphere themes">
                      ${everydayThemes.map((t) => {
                        const active = effId === t.id;
                        return `<button type="button" class="he-atmo-pill ${active ? 'is-active' : ''}" role="radio" aria-checked="${active}" data-atmosphere-theme="${esc(t.id)}">
                          <span class="he-atmo-swatch ${t.swatch ? '' : 'he-atmo-swatch--off'}" ${t.swatch ? `style="background:${t.swatch};"` : ''}></span>
                          <span>${esc(t.label)}</span>
                        </button>`;
                      }).join('')}
                      ${activeSeasonalThemes.map(({ win, meta }) => {
                        const active = effId === meta.id;
                        return `<button type="button" class="he-atmo-pill ${active ? 'is-active' : ''}" role="radio" aria-checked="${active}" data-atmosphere-theme="${esc(meta.id)}" data-holiday-key="${esc(win.key)}">
                          <span class="he-atmo-swatch" style="background:${meta.swatch};"></span>
                          <span>${esc(meta.label)}</span>
                          <span style="opacity:.65;font-size:11px;margin-left:4px;">${esc(win.rangeLabel)}</span>
                        </button>`;
                      }).join('')}
                    </div>
                    <div class="he-atmo-desc">${esc(activeMeta.desc)}${season.isAutoOverride ? ' (Active automatically for the current holiday window.)' : ''}</div>
                  </div>`;
              })()}
            </div>
            ${toggleHtml({
              sec: 'appearance', key: 'autoHoliday', checked: ap.autoHoliday !== false,
              label: 'Auto-enable seasonal holiday themes',
              sub: 'Automatically switch to time-limited holiday themes (Christmas, New Year, Lunar New Year, etc.) during their dates and revert afterward',
            })}
            ${toggleHtml({
              sec: 'appearance', key: 'ambientPageGlow', checked: ap.ambientPageGlow !== false,
              label: 'Ambient page glow',
              sub: 'Bleed a subtle halo of the active webpage’s color into the surrounding browser frame',
            })}
            ${toggleHtml({
              sec: 'appearance', key: 'roundedFrame', checked: ap.roundedFrame,
              label: 'Show a rounded frame around web contents',
            })}
            ${linkRowHtml({
              label: 'Customize your toolbar',
              sub: 'Show or hide toolbar buttons',
              actionAttr: 'data-nav-sub="toolbar"',
            })}
            ${toggleHtml({
              sec: 'appearance', key: 'showHomeButton', checked: ap.showHomeButton,
              label: 'Show home button',
            })}
            ${ap.showHomeButton ? `
              <div class="he-row he-row--indented he-row--compact">
                <label class="he-row-start" style="cursor:pointer;">
                  <input type="radio" name="he-home-url" ${ap.toolbarHomeUrl !== 'custom' ? 'checked' : ''} data-home-mode="newtab" />
                  <span>New Tab page</span>
                </label>
              </div>
              <div class="he-row he-row--indented he-row--compact">
                <label class="he-row-start" style="cursor:pointer;gap:10px;">
                  <input type="radio" name="he-home-url" ${ap.toolbarHomeUrl === 'custom' ? 'checked' : ''} data-home-mode="custom" />
                  <input class="he-input" id="he-home-custom-input" style="flex:1;" value="${esc(ap.toolbarHomeCustomUrl || 'https://helium.computer')}" placeholder="Enter custom web address" />
                </label>
              </div>
            ` : ''}
            ${toggleHtml({
              sec: 'appearance', key: 'bookmarksBar', checked: ap.bookmarksBar,
              label: 'Show bookmarks bar',
            })}
            <div class="he-row">
              <div class="he-row-text"><div class="he-row-label">Side panel position</div></div>
              <select class="he-select" aria-label="Side panel position" id="he-side-panel-pos">
                <option value="right" ${ap.sidePanelRight !== false ? 'selected' : ''}>Show on right</option>
                <option value="left" ${ap.sidePanelRight === false ? 'selected' : ''}>Show on left</option>
              </select>
            </div>
            ${toggleHtml({
              sec: 'appearance', key: 'showShortcuts', checked: ap.showShortcuts !== false,
              label: 'Show shortcuts on New Tab page',
            })}
            ${ap.showShortcuts !== false ? `
              <div class="he-row he-row--indented he-row--compact">
                <label class="he-row-start" style="cursor:pointer;">
                  <input type="radio" name="he-ntp-shortcuts-mode" ${ap.shortcutsMode !== 'most-visited' ? 'checked' : ''} data-ntp-mode="custom" />
                  <span>My shortcuts</span>
                </label>
              </div>
              <div class="he-row he-row--indented he-row--compact">
                <label class="he-row-start" style="cursor:pointer;">
                  <input type="radio" name="he-ntp-shortcuts-mode" ${ap.shortcutsMode === 'most-visited' ? 'checked' : ''} data-ntp-mode="most-visited" />
                  <span>Most visited sites</span>
                </label>
              </div>
            ` : ''}
            ${selectHtml({
              sec: 'appearance', key: 'fontSize', value: ap.fontSize,
              label: 'Font size',
              options: [
                { value: 'small',  label: 'Small' },
                { value: 'medium', label: 'Medium (Recommended)' },
                { value: 'large',  label: 'Large' },
                { value: 'xlarge', label: 'Very large' },
              ],
            })}
            ${linkRowHtml({
              label: 'Customize fonts',
              actionAttr: 'data-open-custom-fonts="1"',
            })}
            ${selectHtml({
              sec: 'appearance', key: 'pageZoom', value: ap.pageZoom, type: 'number',
              label: 'Page zoom',
              options: HELIUM_ZOOM_PRESETS.map((z) => ({ value: z, label: `${z}%` })),
            })}
            ${toggleHtml({
              sec: 'appearance', key: 'showZoomIndicator', checked: ap.showZoomIndicator !== false,
              label: 'Show the zoom indicator in the address bar', indented: true,
            })}
          </div>
        </section>
      `;
    }

    function buildToolbarSubpage() {
      const tb = s.toolbar || {};
      return `
        <div class="he-subpage-header">
          <div class="he-subpage-left">
            <button type="button" class="he-icon-btn" data-nav-sub="appearance" aria-label="Back to Appearance and behavior">${ICONS.arrowBack}</button>
            <h2 class="he-subpage-title">Customize your toolbar</h2>
          </div>
          <button type="button" class="he-btn he-btn--neutral" id="he-reset-toolbar-btn">Reset to default</button>
        </div>
        <p class="he-subpage-desc">Choose which buttons stay pinned to the browser toolbar</p>
        <div class="he-card">
          ${TOOLBAR_PREF_DEFS.map((item) => toggleHtml({
            sec: 'toolbar',
            key: item.key,
            checked: tb[item.key] !== undefined ? Boolean(tb[item.key]) : (item.key !== 'showHome' && item.key !== 'showDownloads' && item.key !== 'showSplitView'),
            label: item.label,
            sub: item.sub,
          })).join('')}
        </div>
      `;
    }

    function buildBehaviorSection() {
      return `
        <section class="he-section">
          <h2 class="he-section-title">Behavior</h2>
          <div class="he-card">
            ${toggleHtml({
              sec: 'behavior', key: 'newTabNextToActive', checked: bh.newTabNextToActive,
              label: 'Open new tabs next to the active tab',
            })}
            ${toggleHtml({
              sec: 'behavior', key: 'mruTabCycling', checked: bh.mruTabCycling,
              label: 'Cycle through tabs in most recently used order with Ctrl+Tab',
            })}
            ${toggleHtml({
              sec: 'behavior', key: 'shiftRightClickContextMenu', checked: bh.shiftRightClickContextMenu,
              label: 'Force context menu with Shift+Right Click',
            })}
            ${toggleHtml({
              sec: 'behavior', key: 'copyPageUrlShortcut', checked: bh.copyPageUrlShortcut,
              label: 'Enable quick page link copying with Ctrl+Shift+C',
            })}
            ${toggleHtml({
              sec: 'behavior', key: 'verticalCollapseShortcut', checked: bh.verticalCollapseShortcut,
              label: 'Use Ctrl+S to toggle vertical tabs in Vertical layout',
            })}
            ${toggleHtml({
              sec: 'behavior', key: 'autoPinNewTabGroups', checked: bh.autoPinNewTabGroups,
              label: 'Automatically pin new tab groups to the bookmarks bar',
            })}
            ${toggleHtml({
              sec: 'behavior', key: 'splitViewDragAndDrop', checked: bh.splitViewDragAndDrop,
              label: 'Allow drag-and-drop Split View',
            })}
            ${toggleHtml({
              sec: 'behavior', key: 'persistentPins', checked: bh.persistentPins,
              label: 'Keep pinned tabs across windows and sessions',
              sub: 'Pinned tabs show up in every window and stay pinned when closed. When disabled, each window keeps its own pinned tabs.',
            })}
          </div>
        </section>
      `;
    }

    function buildPeopleSection() {
      const profiles = pp.profiles || [{ id: 'prof-1', name: pp.profileName || 'Person 1', color: '#3450d1', avatar: 'default' }];
      const activeProf = profiles.find((p) => p.id === pp.activeProfileId) || profiles[0];
      const profColors = ['#3450d1', '#1a73e8', '#2e8b57', '#c96a1b', '#9b4dca', '#d93025', '#007b83', '#5f6368'];
      const curColor = activeProf.color || '#3450d1';
      return `
        <section class="he-section">
          <h2 class="he-section-title">Active profile</h2>
          <div class="he-card">
            <div class="he-row">
              <div class="he-row-start" style="gap:14px;">
                ${profileAvatarMarkup(activeProf, 44)}
                <div class="he-row-text">
                  <div class="he-row-label he-row-label--strong">${esc(activeProf.name)}</div>
                  <div class="he-row-sub">Local profile &middot; Sync disabled</div>
                </div>
              </div>
              <input class="he-input" id="he-manage-prof-name" style="width:210px;" value="${esc(activeProf.name)}" aria-label="Profile name" placeholder="Profile name" />
            </div>
            <div class="he-row" style="flex-direction:column;align-items:stretch;gap:10px;">
              <div class="he-row-text">
                <div class="he-row-label">Profile color</div>
                <div class="he-row-sub">Pick a preset color or custom shade for your avatar badge</div>
              </div>
              <div class="he-theme-swatches">
                ${profColors.map((col) => `
                  <button type="button" class="he-theme-swatch-btn ${curColor.toLowerCase() === col.toLowerCase() ? 'is-selected' : ''}"
                    style="background:${col};" data-manage-prof-color="${col}" aria-label="Profile color ${col}"></button>
                `).join('')}
                <input type="color" id="he-manage-prof-custom-color" class="he-prof-color-input" value="${esc(/^#[0-9a-f]{6}$/i.test(curColor) ? curColor : '#3450d1')}" title="Custom color" aria-label="Custom profile color" />
              </div>
            </div>
            <div class="he-row" style="flex-direction:column;align-items:stretch;gap:10px;">
              <div class="he-row-start" style="justify-content:space-between;width:100%;">
                <div class="he-row-text">
                  <div class="he-row-label">Avatar</div>
                  <div class="he-row-sub">Choose an icon or upload a custom image</div>
                </div>
                <div style="display:flex;gap:8px;align-items:center;">
                  <input type="file" id="he-manage-prof-file" accept="image/*" hidden />
                  <button type="button" class="he-btn he-btn--sm" id="he-manage-prof-upload">Upload image</button>
                  ${(activeProf.avatar && activeProf.avatar !== 'default') ? `<button type="button" class="he-btn he-btn--sm he-btn--neutral" id="he-manage-prof-clear-avatar">Use initial</button>` : ''}
                </div>
              </div>
              <div class="he-avatar-grid" role="radiogroup" aria-label="Profile avatars">
                ${PROFILE_AVATARS.map((av) => {
                  const selected = (activeProf.avatar || 'default') === av.id;
                  return `
                    <button type="button" class="he-avatar-pick ${selected ? 'is-selected' : ''}"
                      data-manage-prof-avatar="${esc(av.id)}" title="${esc(av.label)}" aria-label="${esc(av.label)}" role="radio" aria-checked="${selected}">
                      ${profileAvatarMarkup({ name: activeProf.name, color: activeProf.color, avatar: av.id }, 38)}
                    </button>
                  `;
                }).join('')}
              </div>
            </div>
            ${linkRowHtml({
              label: 'Import bookmarks and settings',
              actionAttr: 'data-open-modal="import-bookmarks"',
            })}
            ${profiles.length > 1 ? `
              <div class="he-row" style="justify-content:space-between;">
                <div class="he-row-text">
                  <div class="he-row-label">Delete this profile</div>
                  <div class="he-row-sub">Remove "${esc(activeProf.name)}" and switch to another local profile</div>
                </div>
                <button type="button" class="he-btn he-btn--danger" id="he-manage-prof-delete">Delete profile</button>
              </div>
            ` : ''}
          </div>
        </section>
        <section class="he-section">
          <div style="display:flex;align-items:center;justify-content:space-between;margin:0 0 8px 2px;">
            <h2 class="he-section-title" style="margin:0;">All local profiles</h2>
            <button type="button" class="he-btn he-btn--sm he-btn--primary" data-open-modal="add-profile">Add profile</button>
          </div>
          <div class="he-card">
            ${profiles.map((prof) => {
              const isCur = prof.id === activeProf.id;
              return `
                <div class="he-row">
                  <div class="he-row-start">
                    ${profileAvatarMarkup(prof, 32)}
                    <div class="he-row-text">
                      <div class="he-row-label ${isCur ? 'he-row-label--strong' : ''}">${esc(prof.name)}</div>
                      <div class="he-row-sub">${isCur ? 'Current profile' : 'Local profile'}</div>
                    </div>
                  </div>
                  <div style="display:flex;gap:8px;align-items:center;">
                    ${isCur
                      ? '<span class="he-badge">Active</span>'
                      : `<button type="button" class="he-btn he-btn--sm" data-switch-prof="${esc(prof.id)}">Switch</button>`}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </section>
      `;
    }

    function buildManageProfileSubpage() {
      const profiles = pp.profiles || [{ id: 'prof-1', name: pp.profileName || 'Person 1', color: '#3450d1', avatar: 'default' }];
      const activeProf = profiles.find((p) => p.id === pp.activeProfileId) || profiles[0];
      const profColors = ['#3450d1', '#1a73e8', '#2e8b57', '#c96a1b', '#9b4dca', '#d93025', '#007b83', '#5f6368'];
      return `
        <div class="he-subpage-header">
          <div class="he-subpage-left">
            <button type="button" class="he-icon-btn" data-nav-sub="people" aria-label="Back to Profiles">${ICONS.arrowBack}</button>
            <h2 class="he-subpage-title">Customize profile</h2>
          </div>
        </div>
        <div class="he-card">
          <div class="he-row">
            <div class="he-row-start" style="gap:14px;">
              ${profileAvatarMarkup(activeProf, 48)}
              <div class="he-row-text">
                <div class="he-row-label">Profile name</div>
                <div class="he-row-sub">Shown in the window title and profile switcher</div>
              </div>
            </div>
            <input class="he-input" id="he-manage-prof-name" style="width:210px;" value="${esc(activeProf.name)}" aria-label="Profile name" />
          </div>
          <div class="he-row" style="flex-direction:column;align-items:stretch;gap:10px;">
            <div class="he-row-text">
              <div class="he-row-label">Theme color</div>
            </div>
            <div class="he-theme-swatches">
              ${profColors.map((col) => `
                <button type="button" class="he-theme-swatch-btn ${(activeProf.color || '#3450d1').toLowerCase() === col.toLowerCase() ? 'is-selected' : ''}"
                  style="background:${col};" data-manage-prof-color="${col}" aria-label="Profile color ${col}"></button>
              `).join('')}
            </div>
          </div>
          <div class="he-row" style="flex-direction:column;align-items:stretch;gap:10px;">
            <div class="he-row-start" style="justify-content:space-between;width:100%;">
              <div class="he-row-text">
                <div class="he-row-label">Choose an avatar</div>
                <div class="he-row-sub">Select a preset icon or upload a custom image</div>
              </div>
              <div style="display:flex;gap:8px;align-items:center;">
                <input type="file" id="he-manage-prof-file" accept="image/*" hidden />
                <button type="button" class="he-btn he-btn--sm" id="he-manage-prof-upload">Upload custom avatar</button>
                ${(activeProf.avatar && activeProf.avatar !== 'default') ? `<button type="button" class="he-btn he-btn--sm he-btn--neutral" id="he-manage-prof-clear-avatar">Use initial</button>` : ''}
              </div>
            </div>
            <div class="he-avatar-grid" role="radiogroup" aria-label="Profile avatars">
              ${PROFILE_AVATARS.map((av) => {
                const selected = (activeProf.avatar || 'default') === av.id;
                return `
                  <button type="button" class="he-avatar-pick ${selected ? 'is-selected' : ''}"
                    data-manage-prof-avatar="${esc(av.id)}" title="${esc(av.label)}" aria-label="${esc(av.label)}" role="radio" aria-checked="${selected}">
                    ${profileAvatarMarkup({ name: activeProf.name, color: activeProf.color, avatar: av.id }, 40)}
                  </button>
                `;
              }).join('')}
            </div>
          </div>
          <div class="he-row" style="justify-content:space-between;">
            <div class="he-row-text">
              <div class="he-row-label">Delete this profile</div>
              <div class="he-row-sub">${profiles.length <= 1 ? 'At least one profile must remain active.' : 'Remove this local profile and switch to another profile.'}</div>
            </div>
            <button type="button" class="he-btn he-btn--danger" id="he-manage-prof-delete" ${profiles.length <= 1 ? 'disabled' : ''}>Delete profile</button>
          </div>
        </div>
      `;
    }

    function buildPrivacyMain() {
      return `
        <section class="he-section">
          <h2 class="he-section-title">Privacy and security</h2>
          <div class="he-card">
            ${linkRowHtml({
              icon: ICONS.trash,
              label: 'Delete browsing data',
              sub: 'Delete history, downloads, cookies, and cache',
              actionAttr: 'data-nav-sub="privacy/clearData"',
            })}
            ${linkRowHtml({
              icon: ICONS.lock,
              label: 'Network and security',
              sub: 'Manage what privacy signals are sent with your browsing traffic',
              actionAttr: 'data-nav-sub="privacy/security"',
            })}
            ${linkRowHtml({
              icon: ICONS.tune,
              label: 'Site settings',
              sub: 'Controls what information sites can use and show (location, camera, pop-ups, and more)',
              actionAttr: 'data-nav-sub="privacy/siteSettings"',
            })}
          </div>
        </section>
      `;
    }

    function buildPrivacySecuritySubpage() {
      return `
        <div class="he-subpage-header">
          <div class="he-subpage-left">
            <button type="button" class="he-icon-btn" data-nav-sub="privacy" aria-label="Back to Privacy and security">${ICONS.arrowBack}</button>
            <h2 class="he-subpage-title">Network and security</h2>
          </div>
        </div>
        <p class="he-subpage-desc">Manage what privacy signals are allowed in your browser</p>

        <section class="he-section">
          <h2 class="he-section-title">Privacy signals</h2>
          <p class="he-subpage-desc" style="margin-bottom:8px;">
            Privacy signals communicate your preferences, but do not determine how websites will act. Global Privacy Control is more likely to be respected than Do Not Track.
          </p>
          <div class="he-card">
            ${toggleHtml({
              sec: 'privacy', key: 'gpc', checked: pr.gpc !== false,
              label: 'Global Privacy Control',
              sub: 'Tell websites to not sell or share your personal data',
            })}
            ${toggleHtml({
              sec: 'privacy', key: 'doNotTrack', checked: pr.doNotTrack,
              label: 'Send a "Do Not Track" signal with your browsing traffic',
              sub: 'Ask sites to not track you, but they\'re unlikely to comply',
            })}
          </div>
        </section>
      `;
    }

    function buildPrivacyClearDataSubpage() {
      const coe = pr.clearOnExit || {};
      return `
        <div class="he-subpage-header">
          <div class="he-subpage-left">
            <button type="button" class="he-icon-btn" data-nav-sub="privacy" aria-label="Back to Privacy and security">${ICONS.arrowBack}</button>
            <h2 class="he-subpage-title">Delete browsing data</h2>
          </div>
        </div>
        <p class="he-subpage-desc">Clear saved history, downloads, cookies, and cache</p>

        <section class="he-section">
          <h2 class="he-section-title">Delete now</h2>
          <div class="he-card">
            <div class="he-row">
              <div class="he-row-text"><div class="he-row-label">Time range</div></div>
              <select class="he-select" id="he-clear-now-range" aria-label="Time range">
                <option value="hour">Last hour</option>
                <option value="day">Last 24 hours</option>
                <option value="week">Last 7 days</option>
                <option value="all" selected>All time</option>
              </select>
            </div>
            <label class="he-row he-row--compact" style="cursor:pointer;">
              <span class="he-row-start"><input type="checkbox" id="he-clear-now-hist" checked /><span class="he-row-label">Browsing history (${(appState.history || []).length} items)</span></span>
            </label>
            <label class="he-row he-row--compact" style="cursor:pointer;">
              <span class="he-row-start"><input type="checkbox" id="he-clear-now-dl" /><span class="he-row-label">Download history (${(appState.downloads || []).length} items)</span></span>
            </label>
            <label class="he-row he-row--compact" style="cursor:pointer;">
              <span class="he-row-start"><input type="checkbox" id="he-clear-now-ck" checked /><span class="he-row-label">Cookies and other site data</span></span>
            </label>
            <label class="he-row he-row--compact" style="cursor:pointer;">
              <span class="he-row-start"><input type="checkbox" id="he-clear-now-cache" checked /><span class="he-row-label">Cached images and files</span></span>
            </label>
            <div class="he-row he-row--compact" style="justify-content:flex-end;">
              <button type="button" class="he-btn he-btn--primary" id="he-clear-now-submit">Delete data</button>
            </div>
          </div>
        </section>
      `;
    }

    function buildPrivacySiteSettingsSubpage() {
      const perms = pr.sitePermissions || {};
      const permItems = [
        { key: 'location',      label: 'Location',              allowLabel: 'Sites can ask for your location', blockLabel: 'Don\'t allow sites to see your location' },
        { key: 'camera',        label: 'Camera',                allowLabel: 'Sites can ask to use your camera', blockLabel: 'Don\'t allow sites to use your camera' },
        { key: 'microphone',    label: 'Microphone',            allowLabel: 'Sites can ask to use your microphone', blockLabel: 'Don\'t allow sites to use your microphone' },
        { key: 'notifications', label: 'Notifications',         allowLabel: 'Sites can ask to send notifications', blockLabel: 'Don\'t allow sites to send notifications' },
        { key: 'popups',        label: 'Pop-ups and redirects', allowLabel: 'Sites can send pop-ups', blockLabel: 'Don\'t allow sites to send pop-ups or use redirects' },
      ];
      return `
        <div class="he-subpage-header">
          <div class="he-subpage-left">
            <button type="button" class="he-icon-btn" data-nav-sub="privacy" aria-label="Back to Privacy and security">${ICONS.arrowBack}</button>
            <h2 class="he-subpage-title">Site settings</h2>
          </div>
        </div>
        <p class="he-subpage-desc">Controls what information sites can use and show</p>
        <section class="he-section">
          <h2 class="he-section-title">Content</h2>
          <div class="he-card">
            ${toggleHtml({
              sec: 'privacy', key: 'blockThirdPartyCookies', checked: pr.blockThirdPartyCookies,
              label: 'Block third-party cookies',
              sub: 'Prevent cross-site tracking cookies across all websites',
            })}
            ${linkRowHtml({
              label: 'Cookies and site data',
              sub: 'View active site origins and inspect or clear site data',
              actionAttr: 'data-open-modal="site-cookies"',
            })}
          </div>
        </section>
        <section class="he-section">
          <h2 class="he-section-title">Permissions</h2>
          <div class="he-card">
            ${permItems.map((pm) => {
              const cur = perms[pm.key] || (pm.key === 'javascript' ? 'allow' : pm.key === 'popups' ? 'block' : 'ask');
              return `
                <div class="he-row">
                  <div class="he-row-text">
                    <div class="he-row-label">${esc(pm.label)}</div>
                    <div class="he-row-sub">${cur === 'block' ? esc(pm.blockLabel) : esc(pm.allowLabel)}</div>
                  </div>
                  <select class="he-select" aria-label="${esc(pm.label)}" data-site-perm="${esc(pm.key)}">
                    ${pm.key !== 'javascript' && pm.key !== 'popups' ? `<option value="ask" ${cur === 'ask' ? 'selected' : ''}>Ask before accessing</option>` : ''}
                    <option value="allow" ${cur === 'allow' ? 'selected' : ''}>Allow</option>
                    <option value="block" ${cur === 'block' ? 'selected' : ''}>Block</option>
                  </select>
                </div>
              `;
            }).join('')}
          </div>
        </section>
      `;
    }

    function buildPerformanceSection() {
      return `
        <section class="he-section">
          <h2 class="he-section-title">Memory</h2>
          <div class="he-card">
            ${toggleHtml({
              sec: 'performance', key: 'memorySaver', checked: pf.memorySaver,
              label: 'Memory Saver',
              sub: 'When on, Helium frees up memory from inactive tabs',
            })}
            ${pf.memorySaver ? selectHtml({
              sec: 'performance', key: 'memorySaverMode', value: pf.memorySaverMode,
              label: 'Memory Saver intensity', indented: true,
              options: [
                { value: 'moderate', label: 'Moderate' },
                { value: 'balanced', label: 'Balanced (Recommended)' },
                { value: 'maximum',  label: 'Maximum' },
              ],
            }) : ''}
            ${toggleHtml({
              sec: 'performance', key: 'dimHibernatedTabs', checked: pf.dimHibernatedTabs !== false,
              label: 'Differentiate hibernated tabs',
              sub: 'Display hibernated tab icons in grayscale',
            })}
          </div>
        </section>
        <section class="he-section">
          <h2 class="he-section-title">Speed</h2>
          <div class="he-card">
            ${toggleHtml({
              sec: 'performance', key: 'preloadPages', checked: pf.preloadPages,
              label: 'Preload pages',
              sub: 'Helium preloads pages that you might visit for faster browsing and searching',
            })}
          </div>
        </section>
      `;
    }

    function buildSearchSection() {
      const allowedEngines = ['Google', 'Bing', 'Baidu'];
      const currentEngine = allowedEngines.includes(sr.defaultEngine) ? sr.defaultEngine : 'Google';
      const engineOptions = [
        { value: 'Google', label: 'Google' },
        { value: 'Bing',   label: 'Bing' },
        { value: 'Baidu',  label: 'Baidu' },
      ];
      return `
        <section class="he-section">
          <h2 class="he-section-title">Search engine</h2>
          <div class="he-card">
            ${selectHtml({
              sec: 'search', key: 'defaultEngine', value: currentEngine,
              label: 'Search engine used in the address bar',
              options: engineOptions,
            })}
          </div>
        </section>

        <section class="he-section">
          <h2 class="he-section-title">Address bar</h2>
          <div class="he-card">
            <div class="he-card-subsection">Local suggestions</div>
            ${toggleHtml({
              sec: 'search', key: 'localHistory', checked: sr.localHistory !== false,
              label: 'Show browsing history', indented: true,
            })}
            ${toggleHtml({
              sec: 'search', key: 'localBookmarks', checked: sr.localBookmarks !== false,
              label: 'Show bookmarks', indented: true,
            })}
          </div>
        </section>
      `;
    }

    function buildDefaultBrowserSection() {
      const isDef = Boolean(s.defaultBrowser?.isDefault);
      return `
        <section class="he-section">
          <h2 class="he-section-title">Default browser</h2>
          <div class="he-card">
            <div class="he-row">
              <div class="he-row-text">
                <div class="he-row-label">${isDef ? 'Helium is your default browser' : 'Make Helium your default browser'}</div>
              </div>
              <button type="button" class="he-btn ${isDef ? '' : 'he-btn--primary'}" id="he-default-browser-btn">
                ${isDef ? 'Default browser' : 'Make default'}
              </button>
            </div>
          </div>
        </section>
      `;
    }

    function buildOnStartupSection() {
      const pages = st.pages || [];
      return `
        <section class="he-section">
          <h2 class="he-section-title">On startup</h2>
          <div class="he-card">
            <label class="he-radio-row">
              <input type="radio" name="he-startup-mode" ${st.mode === 'newtab' ? 'checked' : ''} data-startup-mode="newtab" />
              <span>Open the New Tab page</span>
            </label>
            <label class="he-radio-row">
              <input type="radio" name="he-startup-mode" ${st.mode === 'continue' ? 'checked' : ''} data-startup-mode="continue" />
              <span>Continue where you left off</span>
            </label>
            <label class="he-radio-row">
              <input type="radio" name="he-startup-mode" ${st.mode === 'specific' ? 'checked' : ''} data-startup-mode="specific" />
              <span>Open a specific page or set of pages</span>
            </label>
            ${st.mode === 'specific' ? `
              ${pages.map((p, idx) => `
                <div class="he-row he-row--indented he-row--compact">
                  <div class="he-row-text"><div class="he-row-label">${esc(p)}</div></div>
                  <button type="button" class="he-icon-btn" data-remove-startup="${idx}" aria-label="Remove">${ICONS.trash}</button>
                </div>
              `).join('')}
              <div class="he-row he-row--indented he-row--compact" style="justify-content:flex-start;gap:8px;">
                <button type="button" class="he-btn he-btn--sm" data-open-modal="add-startup-page">Add a new page</button>
                <button type="button" class="he-btn he-btn--sm he-btn--neutral" id="he-startup-use-current">Use current pages</button>
              </div>
            ` : ''}
          </div>
        </section>
      `;
    }

    function buildLanguagesSection() {
      return `
        <section class="he-section">
          <h2 class="he-section-title">Languages</h2>
          <div class="he-card">
            ${selectHtml({
              sec: 'languages', key: 'uiLanguage', value: lg.uiLanguage,
              label: 'Preferred languages',
              options: [
                { value: 'English (United States)', label: 'English (United States)' },
                { value: 'English (United Kingdom)', label: 'English (United Kingdom)' },
                { value: 'Deutsch',                  label: 'Deutsch' },
                { value: 'Français',                 label: 'Français' },
                { value: '日本語',                    label: '日本語' },
              ],
            })}
          </div>
        </section>
      `;
    }

    function buildDownloadsSection() {
      return `
        <section class="he-section">
          <h2 class="he-section-title">Downloads</h2>
          <div class="he-card">
            <div class="he-row">
              <div class="he-row-text">
                <div class="he-row-label">Location</div>
                <div class="he-row-sub">${esc(dl.location)}</div>
              </div>
              <button type="button" class="he-btn" data-open-modal="download-location">Change</button>
            </div>
            ${toggleHtml({
              sec: 'downloads', key: 'askWhereToSave', checked: dl.askWhereToSave,
              label: 'Ask where to save each file before downloading',
            })}
          </div>
        </section>
      `;
    }

    function buildAccessibilitySection() {
      return `
        <section class="he-section">
          <h2 class="he-section-title">Accessibility</h2>
          <div class="he-card">
            ${toggleHtml({
              sec: 'accessibility', key: 'actionToasts', checked: ac.actionToasts !== false,
              label: 'Background action confirmation toasts',
              sub: 'Shows a toast notification when you copy content, such as links and images, or open a new background tab in Frameless mode',
            })}
            ${toggleHtml({
              sec: 'accessibility', key: 'reducedMotion', checked: ac.reducedMotion,
              label: 'Reduce browser UI animations',
            })}
          </div>
        </section>
      `;
    }

    function buildSystemMain() {
      return `
        <section class="he-section">
          <h2 class="he-section-title">System</h2>
          <div class="he-card">
            ${linkRowHtml({
              icon: ICONS.keyboard,
              label: 'Keyboard shortcuts',
              actionAttr: 'data-nav-sub="system/shortcuts"',
            })}
            ${linkRowHtml({
              label: 'Open your computer\'s proxy settings',
              sub: (sy.proxyMode === 'custom' || sy.proxyMode === 'manual') ? `Manual proxy: ${sy.proxyRules}` : 'Using system proxy settings',
              actionAttr: 'data-open-modal="proxy-settings"',
              trailing: 'external',
            })}
          </div>
        </section>
      `;
    }

    function buildShortcutsSubpage() {
      const q = uiState.shortcutsQuery.trim().toLowerCase();
      const list = (sy.shortcuts || []).filter((sc) =>
        !q || sc.name.toLowerCase().includes(q) || (sc.bindings || [sc.keys]).join(' ').toLowerCase().includes(q)
      );
      return `
        <div class="he-subpage-header">
          <div class="he-subpage-left">
            <button type="button" class="he-icon-btn" data-nav-sub="system" aria-label="Back to System">${ICONS.arrowBack}</button>
            <h2 class="he-subpage-title">Keyboard shortcuts</h2>
          </div>
          <button type="button" class="he-btn he-btn--neutral" id="he-reset-all-shortcuts">Reset all to defaults</button>
        </div>
        <div class="he-search-wrap" style="max-width:none;margin-bottom:14px;">
          ${ICONS.search}
          <input class="he-search-input" id="he-shortcuts-filter" placeholder="Search shortcuts" value="${esc(uiState.shortcutsQuery)}" />
        </div>
        <div class="he-card" id="he-shortcuts-list">
          ${renderShortcutsRows(list)}
        </div>
      `;
    }

    function renderShortcutsRows(list) {
      if (!list.length) {
        return `<div class="he-row"><span class="he-row-sub">No shortcuts match "${esc(uiState.shortcutsQuery)}".</span></div>`;
      }
      return list.map((sc) => {
        const bindings = Array.isArray(sc.bindings) ? sc.bindings : (sc.keys ? [sc.keys] : []);
        return `
          <div class="he-row" style="align-items:flex-start;">
            <div class="he-row-text" style="padding-top:4px;">
              <div class="he-row-label">${esc(sc.name)}</div>
            </div>
            <div class="he-row-end" style="flex-wrap:wrap;justify-content:flex-end;max-width:60%;">
              <div class="he-shortcut-chips">
                ${bindings.map((combo) => `
                  <span class="he-shortcut-chip">
                    <span>${esc(combo)}</span>
                    <button type="button" data-remove-shortcut-combo="${esc(sc.id)}" data-combo="${esc(combo)}" aria-label="Remove ${esc(combo)} from ${esc(sc.name)}">
                      ${ICONS.close}
                    </button>
                  </span>
                `).join('')}
              </div>
              <button type="button" class="he-icon-btn" title="Add shortcut" aria-label="Add shortcut to ${esc(sc.name)}" data-add-shortcut="${esc(sc.id)}">${ICONS.add}</button>
              <button type="button" class="he-icon-btn" title="Reset shortcut" aria-label="Reset ${esc(sc.name)}" data-reset-one-shortcut="${esc(sc.id)}">${ICONS.reset}</button>
            </div>
          </div>
        `;
      }).join('');
    }

    function buildResetSection() {
      return `
        <section class="he-section">
          <h2 class="he-section-title">Reset settings</h2>
          <div class="he-card">
            ${linkRowHtml({
              label: 'Restore settings to their original defaults',
              actionAttr: 'id="he-reset-all-btn"',
            })}
          </div>
        </section>
      `;
    }

    function buildAboutSection() {
      return `
        <section class="he-section">
          <h2 class="he-section-title">About Helium</h2>
          <div class="he-card">
            <div class="he-row" style="padding:18px 20px;">
              <div class="he-row-start" style="gap:16px;">
                <div style="width:42px;height:42px;flex-shrink:0;">${HELIUM_LOGO}</div>
                <div class="he-row-text">
                  <div style="font-size:18px;font-weight:500;">Helium</div>
                </div>
              </div>
            </div>
            <div class="he-row">
              <div class="he-row-text">
                <div class="he-row-label">Helium is up to date</div>
                <div class="he-row-sub">Version 0.11.3.2 (Official Build, Chromium 159.0.8154.58) (64-bit)</div>
              </div>
            </div>
            ${linkRowHtml({
              label: 'Get help with Helium',
              actionAttr: 'data-nav-url="https://helium.computer"',
              trailing: 'external',
            })}
            ${linkRowHtml({
              label: 'Source code on GitHub',
              actionAttr: 'data-nav-url="https://github.com/imputnet/helium"',
              trailing: 'external',
            })}
          </div>
        </section>
        <section class="he-section">
          <div class="he-card he-card--padded">
            <div class="he-row-label">Helium</div>
            <div class="he-row-sub" style="margin-top:4px;">Copyright 2026 The Helium Authors. All rights reserved.</div>
            <div class="he-row-sub" style="margin-top:4px;">Helium is made possible by the Chromium open source project and ungoogled-chromium.</div>
          </div>
        </section>
      `;
    }

    function renderSettingsMainContent(mainEl) {
      const prevTop = mainEl.scrollTop || 0;
      const q = uiState.settingsQuery.trim().toLowerCase();
      if (q) {
        const blocks = [
          { title: 'Profiles',              html: buildPeopleSection() },
          { title: 'Layout',                html: buildLayoutSection() },
          { title: 'Appearance & Toolbar',  html: buildAppearanceSection() + buildToolbarSubpage() },
          { title: 'Behavior',              html: buildBehaviorSection() },
          { title: 'Privacy and security',  html: buildPrivacyMain() + buildPrivacySecuritySubpage() + buildPrivacySiteSettingsSubpage() + buildPrivacyClearDataSubpage() },
          { title: 'Performance',           html: buildPerformanceSection() },
          { title: 'Search engine',         html: buildSearchSection() },
          { title: 'On startup',            html: buildOnStartupSection() },
          { title: 'Languages',             html: buildLanguagesSection() },
          { title: 'Downloads',             html: buildDownloadsSection() },
          { title: 'Accessibility',         html: buildAccessibilitySection() },
          { title: 'System & Shortcuts',    html: buildSystemMain() + buildShortcutsSubpage() },
          { title: 'Reset settings',        html: buildResetSection() },
          { title: 'About Helium',          html: buildAboutSection() },
        ];
        const tmp = document.createElement('div');
        const matched = blocks.filter((b) => {
          tmp.innerHTML = b.html;
          return tmp.textContent.toLowerCase().includes(q);
        });
        mainEl.innerHTML = `<div class="he-container">${
          matched.length
            ? matched.map((b) => b.html).join('')
            : `<div class="he-card he-card--padded"><div class="he-row-label">No search results found for "${esc(uiState.settingsQuery)}"</div></div>`
        }</div>`;
      } else {
        let html = '';
        if (route.section === 'people') {
          html = route.sub === 'manageprofile' ? buildManageProfileSubpage() : buildPeopleSection();
        } else if (route.section === 'appearance') {
          html = route.sub === 'toolbar'
            ? buildToolbarSubpage()
            : (buildLayoutSection() + buildAppearanceSection() + buildBehaviorSection());
        } else if (route.section === 'privacy') {
          if (route.sub === 'security') html = buildPrivacySecuritySubpage();
          else if (route.sub === 'sitesettings') html = buildPrivacySiteSettingsSubpage();
          else if (route.sub === 'cleardata') html = buildPrivacyClearDataSubpage();
          else html = buildPrivacyMain();
        } else if (route.section === 'performance') html = buildPerformanceSection();
        else if (route.section === 'search') html = buildSearchSection();
        else if (route.section === 'onStartup') html = buildOnStartupSection();
        else if (route.section === 'languages') html = buildLanguagesSection();
        else if (route.section === 'downloads') html = buildDownloadsSection();
        else if (route.section === 'accessibility') html = buildAccessibilitySection();
        else if (route.section === 'system') html = route.sub === 'shortcuts' ? buildShortcutsSubpage() : buildSystemMain();
        else if (route.section === 'reset') html = buildResetSection();
        else if (route.section === 'about') html = buildAboutSection();
        mainEl.innerHTML = `<div class="he-container">${html}</div>`;
      }
      mainEl.scrollTop = prevTop;
      wireSettingsInteractions(mainEl);
    }

    function wireSettingsInteractions(scope) {
      scope.querySelectorAll('[data-vertical-side-choice]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const side = btn.dataset.verticalSideChoice === 'right' ? 'right' : 'left';
          ap.verticalSide = side;
          renderSettingsMainContent(scope);
          api.updateSetting('appearance', 'verticalSide', side);
        });
      });

      scope.querySelectorAll('[data-toggle-sec]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sec = btn.dataset.toggleSec;
          const key = btn.dataset.toggleKey;
          if (!s[sec]) s[sec] = {};
          if (sec === 'appearance' && key === 'verticalSide') {
            const nextSide = ap.verticalSide === 'right' ? 'left' : 'right';
            ap.verticalSide = nextSide;
            renderSettingsMainContent(scope);
            api.updateSetting('appearance', 'verticalSide', nextSide);
            return;
          }
          const next = !Boolean(s[sec][key]);
          s[sec][key] = next;
          if (sec === 'appearance' && key === 'showHomeButton') {
            if (!s.toolbar) s.toolbar = {};
            s.toolbar.showHome = next;
          } else if (sec === 'toolbar' && key === 'showHome') {
            ap.showHomeButton = next;
          }
          renderSettingsMainContent(scope);
          api.updateSetting(sec, key, next);
        });
      });

      scope.querySelectorAll('[data-select-sec]').forEach((sel) => {
        sel.addEventListener('change', () => {
          const val = sel.dataset.selectType === 'number' ? Number(sel.value) : sel.value;
          if (!s[sel.dataset.selectSec]) s[sel.dataset.selectSec] = {};
          s[sel.dataset.selectSec][sel.dataset.selectKey] = val;
          renderSettingsMainContent(scope);
          api.updateSetting(sel.dataset.selectSec, sel.dataset.selectKey, val);
        });
      });

      scope.querySelectorAll('[data-nav-sub]').forEach((btn) => {
        btn.addEventListener('click', () => {
          uiState.settingsQuery = '';
          uiState.lastSettingsScrollTop = 0;
          const inp = container.querySelector('#he-settings-search');
          if (inp) inp.value = '';
          api.navigate('helium://settings/' + btn.dataset.navSub);
        });
      });

      scope.querySelectorAll('[data-nav-url]').forEach((btn) => {
        btn.addEventListener('click', () => api.createTab(btn.dataset.navUrl));
      });

      // Theme swatches, custom hue, reset theme, reset toolbar, NTP shortcuts
      scope.querySelectorAll('[data-theme-swatch]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.themeSwatch;
          const hue = btn.dataset.themeHue;
          if (hue !== undefined && hue !== '') {
            const h = Number(hue);
            ap.customHue = h;
            ap.atmosphereTheme = 'off';
            renderSettingsMainContent(scope);
            api.updateSetting('appearance', 'atmosphereTheme', 'off');
            api.updateSetting('appearance', 'customHue', h);
          } else {
            ap.accent = id;
            ap.customHue = null;
            ap.atmosphereTheme = 'off';
            renderSettingsMainContent(scope);
            api.updateSetting('appearance', 'atmosphereTheme', 'off');
            api.updateSetting('appearance', 'customHue', null);
            api.updateSetting('appearance', 'accent', id);
          }
        });
      });
      const hueSlider = scope.querySelector('#he-theme-hue-slider');
      if (hueSlider) {
        hueSlider.addEventListener('input', () => {
          const h = Number(hueSlider.value);
          ap.customHue = h;
          document.documentElement?.style.setProperty('--h-primary', `hsl(${h}, 68%, 48%)`);
          document.documentElement?.style.setProperty('--h-accent-soft', `hsla(${h}, 68%, 48%, 0.14)`);
        });
        hueSlider.addEventListener('change', () => {
          const h = Number(hueSlider.value);
          ap.customHue = h;
          api.updateSetting('appearance', 'customHue', h);
        });
      }
      const resetThemeBtn = scope.querySelector('#he-reset-theme-btn');
      if (resetThemeBtn) {
        resetThemeBtn.addEventListener('click', () => {
          ap.accent = 'grayscale';
          ap.customHue = null;
          ap.atmosphereTheme = 'off';
          ap.autoHoliday = true;
          ap.holidayOverrideKey = '';
          ap.holidayOverrideTheme = '';
          ap.ambientPageGlow = true;
          if (!appState.incognito) ap.theme = 'light';
          renderSettingsMainContent(scope);
          if (api.resetThemeDefaults) api.resetThemeDefaults();
          else api.updateSetting('appearance', 'customHue', null);
        });
      }
      scope.querySelectorAll('[data-atmosphere-theme]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextAtmo = btn.dataset.atmosphereTheme || 'off';
          const holidayKey = btn.dataset.holidayKey || '';
          const season = window.__heliumSeason?.resolve?.(ap);
          if (holidayKey) {
            ap.holidayOverrideKey = holidayKey;
            ap.holidayOverrideTheme = nextAtmo;
            ap.customHue = null;
            renderSettingsMainContent(scope);
            api.updateSetting('appearance', 'customHue', null);
            api.updateSetting('appearance', 'holidayOverrideKey', holidayKey);
            api.updateSetting('appearance', 'holidayOverrideTheme', nextAtmo);
          } else {
            ap.atmosphereTheme = nextAtmo;
            if (season?.primaryWindow) {
              ap.holidayOverrideKey = season.primaryWindow.key;
              ap.holidayOverrideTheme = 'base';
            } else {
              ap.holidayOverrideKey = '';
              ap.holidayOverrideTheme = '';
            }
            if (nextAtmo !== 'off') ap.customHue = null;
            renderSettingsMainContent(scope);
            if (nextAtmo !== 'off') api.updateSetting('appearance', 'customHue', null);
            api.updateSetting('appearance', 'atmosphereTheme', nextAtmo);
            api.updateSetting('appearance', 'holidayOverrideKey', ap.holidayOverrideKey);
            api.updateSetting('appearance', 'holidayOverrideTheme', ap.holidayOverrideTheme);
          }
        });
      });
      const resetToolbarBtn = scope.querySelector('#he-reset-toolbar-btn');
      if (resetToolbarBtn) {
        resetToolbarBtn.addEventListener('click', () => {
          api.resetToolbarDefaults?.();
        });
      }
      scope.querySelectorAll('[data-ntp-mode]').forEach((r) => {
        r.addEventListener('change', () => {
          ap.shortcutsMode = r.dataset.ntpMode;
          api.updateSetting('appearance', 'shortcutsMode', r.dataset.ntpMode);
        });
      });

      // Home URL custom option
      scope.querySelectorAll('[data-home-mode]').forEach((r) => {
        r.addEventListener('change', () => api.updateSetting('appearance', 'toolbarHomeUrl', r.dataset.homeMode));
      });
      const homeCustomInp = scope.querySelector('#he-home-custom-input');
      if (homeCustomInp) {
        homeCustomInp.addEventListener('change', () => api.updateSetting('appearance', 'toolbarHomeCustomUrl', homeCustomInp.value.trim()));
      }

      const spPos = scope.querySelector('#he-side-panel-pos');
      if (spPos) {
        spPos.addEventListener('change', () => api.updateSetting('appearance', 'sidePanelRight', spPos.value === 'right'));
      }

      const fontsBtn = scope.querySelector('[data-open-custom-fonts]');
      if (fontsBtn) {
        fontsBtn.addEventListener('click', () => {
          showWebUiDialog({
            title: 'Customize fonts',
            bodyHtml: `
              <label style="display:flex;justify-content:space-between;align-items:center;">
                <span>Standard / Sans-serif font</span>
                <select class="he-select" id="dlg-font-sans">
                  ${['Segoe UI', 'Inter', 'Arial', 'Roboto'].map((f) => `<option ${ap.fontSans === f ? 'selected' : ''}>${f}</option>`).join('')}
                </select>
              </label>
              <label style="display:flex;justify-content:space-between;align-items:center;">
                <span>Serif font</span>
                <select class="he-select" id="dlg-font-serif">
                  ${['Times New Roman', 'Georgia', 'Merriweather'].map((f) => `<option ${ap.fontSerif === f ? 'selected' : ''}>${f}</option>`).join('')}
                </select>
              </label>
              <label style="display:flex;justify-content:space-between;align-items:center;">
                <span>Fixed-width font</span>
                <select class="he-select" id="dlg-font-fixed">
                  ${['Consolas', 'Cascadia Mono', 'JetBrains Mono', 'Courier New'].map((f) => `<option ${ap.fontFixed === f ? 'selected' : ''}>${f}</option>`).join('')}
                </select>
              </label>
            `,
            footHtml: `<button type="button" class="he-btn" data-he-dlg-close>Close</button><button type="button" class="he-btn he-btn--primary" id="dlg-fonts-save">Save</button>`,
            onMount(bd, close) {
              bd.querySelector('#dlg-fonts-save').addEventListener('click', async () => {
                await api.updateSetting('appearance', 'fontSans', bd.querySelector('#dlg-font-sans').value);
                await api.updateSetting('appearance', 'fontSerif', bd.querySelector('#dlg-font-serif').value);
                await api.updateSetting('appearance', 'fontFixed', bd.querySelector('#dlg-font-fixed').value);
                close();
                showToast('Font preferences updated');
              });
            },
          });
        });
      }

      // Profiles & Containers (/manageProfile subpage + profile actions)
      const activeProfForWire = (pp.profiles || []).find((p) => p.id === pp.activeProfileId) || (pp.profiles || [])[0];
      const manageNameInp = scope.querySelector('#he-manage-prof-name');
      if (manageNameInp && activeProfForWire) {
        manageNameInp.addEventListener('change', () => {
          const val = manageNameInp.value.trim();
          if (val) api.updateProfile?.(activeProfForWire.id, { name: val });
        });
      }
      scope.querySelectorAll('[data-manage-prof-color]').forEach((b) => {
        b.addEventListener('click', () => {
          if (activeProfForWire) api.updateProfile?.(activeProfForWire.id, { color: b.dataset.manageProfColor });
        });
      });
      const profCustomCol = scope.querySelector('#he-manage-prof-custom-color');
      if (profCustomCol && activeProfForWire) {
        profCustomCol.addEventListener('input', () => {
          api.updateProfile?.(activeProfForWire.id, { color: profCustomCol.value });
        });
      }
      scope.querySelectorAll('[data-manage-prof-avatar]').forEach((b) => {
        b.addEventListener('click', () => {
          if (activeProfForWire) api.updateProfile?.(activeProfForWire.id, { avatar: b.dataset.manageProfAvatar });
        });
      });
      const profUploadBtn = scope.querySelector('#he-manage-prof-upload');
      const profFileInp = scope.querySelector('#he-manage-prof-file');
      if (profUploadBtn && profFileInp) {
        profUploadBtn.addEventListener('click', () => profFileInp.click());
        profFileInp.addEventListener('change', () => {
          const f = profFileInp.files?.[0];
          if (!f || !activeProfForWire) return;
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === 'string') api.updateProfile?.(activeProfForWire.id, { avatar: reader.result });
          };
          reader.readAsDataURL(f);
        });
      }
      const clearAvBtn = scope.querySelector('#he-manage-prof-clear-avatar');
      if (clearAvBtn && activeProfForWire) {
        clearAvBtn.addEventListener('click', () => api.updateProfile?.(activeProfForWire.id, { avatar: 'default' }));
      }
      const delProfBtn = scope.querySelector('#he-manage-prof-delete');
      if (delProfBtn && activeProfForWire) {
        delProfBtn.addEventListener('click', async () => {
          await api.removeProfile?.(activeProfForWire.id);
          api.navigate('helium://settings/people');
        });
      }
      scope.querySelectorAll('[data-switch-prof]').forEach((b) => {
        b.addEventListener('click', () => api.switchProfile?.(b.dataset.switchProf));
      });
      scope.querySelectorAll('[data-remove-container]').forEach((b) => {
        b.addEventListener('click', () => {
          const c = (pp.containers || []).find((x) => x.id === b.dataset.removeContainer);
          if (!c) return;
          showWebUiDialog({
            title: `Remove ${c.name}?`,
            bodyHtml: `<div class="he-row-sub">Its open tabs stay open. Its cookies and site data are deleted when Helium next starts with none of its tabs open or recently closed.</div>`,
            footHtml: `<button type="button" class="he-btn he-btn--neutral" data-he-dlg-close>Cancel</button><button type="button" class="he-btn he-btn--danger" id="dlg-rem-c">Remove</button>`,
            onMount(bd, close) {
              bd.querySelector('#dlg-rem-c').addEventListener('click', () => {
                api.removeContainer(c.id);
                close();
              });
            },
          });
        });
      });

      function openContainerEditor(existing) {
        let selColor = existing?.color || CONTAINER_COLORS[0].hex;
        let selIcon = existing?.icon || 'personal';
        showWebUiDialog({
          title: existing ? 'Edit container' : 'Add container',
          bodyHtml: `
            <div>
              <div class="he-row-label" style="margin-bottom:6px;">Name</div>
              <input class="he-input" id="dlg-c-name" style="width:100%;" value="${esc(existing?.name || '')}" placeholder="e.g. Research" />
            </div>
            <div>
              <div class="he-row-label" style="margin-bottom:6px;">Color</div>
              <div class="he-swatch-grid">
                ${CONTAINER_COLORS.map((col) => `<button type="button" class="he-swatch ${col.hex.toLowerCase() === selColor.toLowerCase() ? 'is-selected' : ''}" data-c-col="${col.hex}" style="background:${col.hex};" aria-label="${col.name}"></button>`).join('')}
              </div>
            </div>
            <div>
              <div class="he-row-label" style="margin-bottom:6px;">Icon</div>
              <div class="he-icon-picker">
                ${Object.entries(CONTAINER_ICONS).map(([id, def]) => `<button type="button" class="he-icon-pick ${id === selIcon ? 'is-selected' : ''}" data-c-icon="${id}" title="${def.label}">${containerIconSvg(id, 'currentColor')}</button>`).join('')}
              </div>
            </div>
          `,
          footHtml: `<button type="button" class="he-btn he-btn--neutral" data-he-dlg-close>Cancel</button><button type="button" class="he-btn he-btn--primary" id="dlg-c-save">Save</button>`,
          onMount(bd, close) {
            const inp = bd.querySelector('#dlg-c-name');
            inp.focus();
            bd.querySelectorAll('[data-c-col]').forEach((sw) => {
              sw.addEventListener('click', () => {
                selColor = sw.dataset.cCol;
                bd.querySelectorAll('[data-c-col]').forEach((x) => x.classList.toggle('is-selected', x === sw));
              });
            });
            bd.querySelectorAll('[data-c-icon]').forEach((ic) => {
              ic.addEventListener('click', () => {
                selIcon = ic.dataset.cIcon;
                bd.querySelectorAll('[data-c-icon]').forEach((x) => x.classList.toggle('is-selected', x === ic));
              });
            });
            bd.querySelector('#dlg-c-save').addEventListener('click', () => {
              const name = inp.value.trim();
              if (!name) { inp.classList.add('he-input--invalid'); return; }
              if (existing) api.updateContainer?.(existing.id, { name, color: selColor, icon: selIcon });
              else api.addContainer({ name, color: selColor, icon: selIcon });
              close();
            });
          },
        });
      }

      const addContBtn = scope.querySelector('#he-add-container-btn');
      if (addContBtn) addContBtn.addEventListener('click', () => openContainerEditor(null));
      scope.querySelectorAll('[data-edit-container]').forEach((b) => {
        b.addEventListener('click', () => {
          const c = (pp.containers || []).find((x) => x.id === b.dataset.editContainer);
          if (c) openContainerEditor(c);
        });
      });

      // Delete browsing data (Delete now / Delete on exit tabs per clear-data-on-exit-settings.patch)
      const delDataBtn = scope.querySelector('[data-open-delete-data]');
      if (delDataBtn) {
        delDataBtn.addEventListener('click', () => {
          let activeTab = 'now';
          const coe = pr.clearOnExit || {};
          showWebUiDialog({
            title: 'Delete browsing data',
            bodyHtml: `
              <div class="he-tabs-bar">
                <button type="button" class="he-tab-btn is-active" data-dbd-tab="now">Delete now</button>
                <button type="button" class="he-tab-btn" data-dbd-tab="exit">Delete on exit</button>
              </div>
              <div id="dbd-pane-now" style="display:flex;flex-direction:column;gap:10px;">
                <label style="display:flex;justify-content:space-between;align-items:center;">
                  <span>Time range</span>
                  <select class="he-select" id="dbd-range"><option>Last hour</option><option>Last 24 hours</option><option>Last 7 days</option><option selected>All time</option></select>
                </label>
                <label class="he-row-start" style="cursor:pointer;"><input type="checkbox" id="dbd-hist" checked /><span>Browsing history (${(appState.history || []).length} items)</span></label>
                <label class="he-row-start" style="cursor:pointer;"><input type="checkbox" id="dbd-dl" /><span>Download history (${(appState.downloads || []).length} items)</span></label>
                <label class="he-row-start" style="cursor:pointer;"><input type="checkbox" id="dbd-ck" checked /><span>Cookies and other site data</span></label>
                <label class="he-row-start" style="cursor:pointer;"><input type="checkbox" id="dbd-cache" checked /><span>Cached images and files</span></label>
              </div>
              <div id="dbd-pane-exit" style="display:none;flex-direction:column;gap:10px;">
                <div class="he-row-sub" style="margin:0;">Selected data is deleted when you close the last window of this profile.</div>
                <label class="he-row-start" style="cursor:pointer;"><input type="checkbox" id="coe-hist" ${coe.history ? 'checked' : ''} /><span>Browsing history</span></label>
                <label class="he-row-start" style="cursor:pointer;"><input type="checkbox" id="coe-dl" ${coe.downloads ? 'checked' : ''} /><span>Download history</span></label>
                <label class="he-row-start" style="cursor:pointer;"><input type="checkbox" id="coe-ck" ${coe.cookies ? 'checked' : ''} /><span>Cookies and other site data</span></label>
                <label class="he-row-start" style="cursor:pointer;"><input type="checkbox" id="coe-cache" ${coe.cache ? 'checked' : ''} /><span>Cached images and files</span></label>
              </div>
            `,
            footHtml: `<button type="button" class="he-btn he-btn--neutral" data-he-dlg-close>Cancel</button><button type="button" class="he-btn he-btn--primary" id="dbd-save">Delete data</button>`,
            onMount(bd, close) {
              const nowPane = bd.querySelector('#dbd-pane-now');
              const exitPane = bd.querySelector('#dbd-pane-exit');
              const saveBtn = bd.querySelector('#dbd-save');
              bd.querySelectorAll('[data-dbd-tab]').forEach((t) => {
                t.addEventListener('click', () => {
                  activeTab = t.dataset.dbdTab;
                  bd.querySelectorAll('[data-dbd-tab]').forEach((x) => x.classList.toggle('is-active', x === t));
                  nowPane.style.display = activeTab === 'now' ? 'flex' : 'none';
                  exitPane.style.display = activeTab === 'exit' ? 'flex' : 'none';
                  saveBtn.textContent = activeTab === 'now' ? 'Delete data' : 'Save';
                });
              });
              saveBtn.addEventListener('click', () => {
                if (activeTab === 'now') {
                  api.clearBrowsingData({
                    history: bd.querySelector('#dbd-hist').checked,
                    downloads: bd.querySelector('#dbd-dl').checked,
                    cookies: bd.querySelector('#dbd-ck').checked,
                    cache: bd.querySelector('#dbd-cache').checked,
                  });
                } else {
                  api.updateSetting('privacy', 'clearOnExit', {
                    history: bd.querySelector('#coe-hist').checked,
                    downloads: bd.querySelector('#coe-dl').checked,
                    cookies: bd.querySelector('#coe-ck').checked,
                    cache: bd.querySelector('#coe-cache').checked,
                  });
                  showToast('Saved delete-on-exit preferences');
                }
                close();
              });
            },
          });
        });
      }

      // Privacy clear-on-exit & clear-now & site permissions
      scope.querySelectorAll('[data-clear-exit]').forEach((chk) => {
        chk.addEventListener('change', () => {
          const nextCoe = { ...(pr.clearOnExit || {}) };
          nextCoe[chk.dataset.clearExit] = chk.checked;
          pr.clearOnExit = nextCoe;
          api.updateSetting('privacy', 'clearOnExit', nextCoe);
        });
      });
      const clearNowBtn = scope.querySelector('#he-clear-now-submit');
      if (clearNowBtn) {
        clearNowBtn.addEventListener('click', () => {
          api.clearBrowsingData({
            history: Boolean(scope.querySelector('#he-clear-now-hist')?.checked),
            downloads: Boolean(scope.querySelector('#he-clear-now-dl')?.checked),
            cookies: Boolean(scope.querySelector('#he-clear-now-ck')?.checked),
            cache: Boolean(scope.querySelector('#he-clear-now-cache')?.checked),
          });
        });
      }
      scope.querySelectorAll('[data-site-perm]').forEach((sel) => {
        sel.addEventListener('change', () => {
          const nextPerms = { ...(pr.sitePermissions || {}) };
          nextPerms[sel.dataset.sitePerm] = sel.value;
          pr.sitePermissions = nextPerms;
          renderSettingsMainContent(scope);
          api.updateSetting('privacy', 'sitePermissions', nextPerms);
        });
      });

      // Helium services custom origin & push server
      scope.querySelectorAll('[data-push-mode]').forEach((r) => {
        r.addEventListener('change', () => {
          pr.pushServerMode = r.dataset.pushMode;
          renderSettingsMainContent(scope);
          api.updateSetting('privacy', 'pushServerMode', r.dataset.pushMode);
          if (r.dataset.pushMode === 'custom') {
            scope.querySelector('#he-push-custom-input')?.focus();
          }
        });
      });
      const pushCustom = scope.querySelector('#he-push-custom-input');
      if (pushCustom) {
        pushCustom.addEventListener('change', () => api.updateSetting('privacy', 'customPushServer', pushCustom.value.trim()));
      }
      const originInp = scope.querySelector('#he-services-origin-input');
      if (originInp) {
        originInp.addEventListener('input', () => {
          uiState.servicesOriginDraft = originInp.value;
          const v = originInp.value.trim();
          let ok = !v;
          if (v) {
            try { const u = new URL(v); ok = u.protocol === 'https:' && Boolean(u.host); } catch { ok = false; }
          }
          uiState.servicesOriginInvalid = !ok;
          originInp.classList.toggle('he-input--invalid', !ok);
        });
        originInp.addEventListener('change', () => {
          const v = originInp.value.trim() || 'https://services.helium.imput.net';
          try {
            const u = new URL(v);
            if (u.protocol === 'https:' && u.host) {
              uiState.servicesOriginDraft = null;
              uiState.servicesOriginInvalid = false;
              api.updateSetting('privacy', 'servicesOrigin', u.origin);
              showToast('Updated Helium services endpoint');
            }
          } catch {}
        });
      }

      // Fingerprinting exceptions
      const noiseInp = scope.querySelector('#he-noise-ex-input');
      const noiseAdd = scope.querySelector('#he-noise-ex-add');
      if (noiseInp) noiseInp.addEventListener('input', () => { uiState.noiseInputDraft = noiseInp.value; });
      if (noiseAdd && noiseInp) {
        const submitNoise = () => {
          const val = noiseInp.value.trim();
          if (!val) return;
          uiState.noiseInputDraft = '';
          api.addNoiseException?.({ origin: val, allow: true });
        };
        noiseAdd.addEventListener('click', submitNoise);
        noiseInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitNoise(); });
      }
      scope.querySelectorAll('[data-remove-noise-ex]').forEach((b) => {
        b.addEventListener('click', () => api.removeNoiseException?.(b.dataset.removeNoiseEx));
      });

      // Default browser & Startup & About & Reset
      const defBtn = scope.querySelector('#he-default-browser-btn');
      if (defBtn) {
        defBtn.addEventListener('click', () => api.updateSetting('defaultBrowser', 'isDefault', !s.defaultBrowser?.isDefault));
      }
      scope.querySelectorAll('[data-startup-mode]').forEach((r) => {
        r.addEventListener('change', () => api.updateSetting('startup', 'mode', r.dataset.startupMode));
      });
      scope.querySelectorAll('[data-remove-startup]').forEach((b) => {
        b.addEventListener('click', () => api.removeStartupPage(Number(b.dataset.removeStartup)));
      });
      const useCur = scope.querySelector('#he-startup-use-current');
      if (useCur) useCur.addEventListener('click', () => api.useCurrentStartupPages());

      const resetAll = scope.querySelector('#he-reset-all-btn');
      if (resetAll) resetAll.addEventListener('click', () => api.resetAllSettings());

      // Keyboard shortcuts subpage (search + add/capture + remove chip + reset one + reset all)
      const scFilter = scope.querySelector('#he-shortcuts-filter');
      if (scFilter) {
        scFilter.addEventListener('input', () => {
          uiState.shortcutsQuery = scFilter.value;
          const listEl = scope.querySelector('#he-shortcuts-list');
          if (listEl) {
            const q2 = uiState.shortcutsQuery.trim().toLowerCase();
            const filtered = (sy.shortcuts || []).filter((sc) =>
              !q2 || sc.name.toLowerCase().includes(q2) || (sc.bindings || [sc.keys]).join(' ').toLowerCase().includes(q2)
            );
            listEl.innerHTML = renderShortcutsRows(filtered);
            wireShortcutRowButtons(listEl);
          }
        });
      }
      wireShortcutRowButtons(scope);

      function wireShortcutRowButtons(rootEl) {
        const resetAllSc = rootEl.querySelector('#he-reset-all-shortcuts');
        if (resetAllSc) {
          resetAllSc.addEventListener('click', () => {
            showWebUiDialog({
              title: 'Reset all to defaults?',
              bodyHtml: `<div class="he-row-sub">All keyboard shortcuts will be reset to their default values. Any custom shortcuts you've set will be lost.</div>`,
              footHtml: `<button type="button" class="he-btn he-btn--neutral" data-he-dlg-close>Cancel</button><button type="button" class="he-btn he-btn--primary" id="dlg-sc-reset-all">Reset all to defaults</button>`,
              onMount(bd, close) {
                bd.querySelector('#dlg-sc-reset-all').addEventListener('click', () => {
                  api.resetShortcuts();
                  close();
                });
              },
            });
          });
        }
        rootEl.querySelectorAll('[data-remove-shortcut-combo]').forEach((b) => {
          b.addEventListener('click', () => api.removeShortcutBinding?.(b.dataset.removeShortcutCombo, b.dataset.combo));
        });
        rootEl.querySelectorAll('[data-reset-one-shortcut]').forEach((b) => {
          b.addEventListener('click', () => api.resetShortcut?.(b.dataset.resetOneShortcut));
        });
        rootEl.querySelectorAll('[data-add-shortcut]').forEach((b) => {
          b.addEventListener('click', () => {
            const sc = (sy.shortcuts || []).find((x) => x.id === b.dataset.addShortcut);
            if (!sc) return;
            let captured = '';
            showWebUiDialog({
              title: `Add shortcut — ${sc.name}`,
              bodyHtml: `
                <div class="he-capture-target is-recording" id="he-capture-box" tabindex="0">
                  Press a combination of keys to create a new shortcut
                </div>
                <div class="he-row-sub" id="he-capture-hint">Include a key that is not a modifier.</div>
              `,
              footHtml: `<button type="button" class="he-btn he-btn--neutral" data-he-dlg-close>Cancel</button><button type="button" class="he-btn he-btn--primary" id="dlg-sc-save" disabled>Save</button>`,
              onMount(bd, close) {
                const box = bd.querySelector('#he-capture-box');
                const hint = bd.querySelector('#he-capture-hint');
                const saveBtn = bd.querySelector('#dlg-sc-save');
                box.focus();
                const onKey = (ev) => {
                  ev.preventDefault();
                  ev.stopPropagation();
                  if (['Control', 'Alt', 'Shift', 'Meta'].includes(ev.key)) return;
                  const parts = [];
                  if (ev.ctrlKey) parts.push('Ctrl');
                  if (ev.altKey) parts.push('Alt');
                  if (ev.shiftKey) parts.push('Shift');
                  parts.push(ev.key.length === 1 ? ev.key.toUpperCase() : ev.key);
                  captured = parts.join('+');
                  box.textContent = captured;
                  const conflict = (sy.shortcuts || []).find((o) => o.id !== sc.id && (o.bindings || [o.keys]).some((x) => x.toLowerCase() === captured.toLowerCase()));
                  hint.textContent = conflict ? `Saving will remove this shortcut from ${conflict.name}.` : 'Shortcut ready to save.';
                  saveBtn.disabled = false;
                };
                box.addEventListener('keydown', onKey);
                saveBtn.addEventListener('click', () => {
                  if (captured) api.addShortcutBinding?.(sc.id, captured);
                  close();
                });
              },
            });
          });
        });
      }

      // Existing app.js modals ([data-open-modal])
      scope.querySelectorAll('[data-open-modal]').forEach((btn) => {
        btn.addEventListener('click', () => window.__heliumModal?.(btn.dataset.openModal));
      });
    }

    const routeKey = `${route.section}:${route.sub}:${uiState.settingsQuery ? 'q' : ''}`;
    if (uiState.lastSettingsRouteKey !== routeKey) {
      uiState.lastSettingsScrollTop = 0;
      uiState.lastSettingsRouteKey = routeKey;
    }

    container.innerHTML = `
      <div class="he-shell">
        <header class="he-toolbar">
          <h1 class="he-toolbar-title">Settings</h1>
          <div class="he-toolbar-center">
            <div class="he-search-wrap">
              ${ICONS.search}
              <input class="he-search-input" id="he-settings-search" placeholder="Search settings" value="${esc(uiState.settingsQuery)}" />
              <button type="button" class="he-search-clear" id="he-settings-search-clear" aria-label="Clear search" ${uiState.settingsQuery ? '' : 'hidden'}>${ICONS.close}</button>
            </div>
          </div>
          <div class="he-toolbar-actions"></div>
        </header>
        <div class="he-body">
          <nav class="he-nav" aria-label="Settings sections">
            ${SETTINGS_MENU.map((item) => {
              if (item.sep) return '<div class="he-nav-sep" role="separator"></div>';
              const active = !uiState.settingsQuery && item.id === route.section;
              return `
                <button type="button" class="he-nav-item ${active ? 'is-active' : ''}" data-nav-section="${esc(item.id)}" ${item.href ? `data-nav-href="${esc(item.href)}"` : ''}>
                  ${item.icon}
                  <span>${esc(item.label)}</span>
                </button>
              `;
            }).join('')}
          </nav>
          <main class="he-main" id="he-settings-main"></main>
        </div>
      </div>
    `;

    const mainEl = container.querySelector('#he-settings-main');
    const searchEl = container.querySelector('#he-settings-search');
    const clearEl = container.querySelector('#he-settings-search-clear');

    container.querySelectorAll('[data-nav-section]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.navHref) { api.navigate(btn.dataset.navHref); return; }
        uiState.settingsQuery = '';
        uiState.lastSettingsScrollTop = 0;
        searchEl.value = '';
        clearEl.hidden = true;
        api.navigate('helium://settings/' + btn.dataset.navSection);
      });
    });

    searchEl.addEventListener('input', () => {
      uiState.settingsQuery = searchEl.value;
      clearEl.hidden = !uiState.settingsQuery;
      container.querySelectorAll('.he-nav-item').forEach((n) => {
        n.classList.toggle('is-active', !uiState.settingsQuery && n.dataset.navSection === route.section);
      });
      renderSettingsMainContent(mainEl);
    });

    clearEl.addEventListener('click', () => {
      uiState.settingsQuery = '';
      searchEl.value = '';
      clearEl.hidden = true;
      searchEl.focus();
      renderSettingsMainContent(mainEl);
    });

    mainEl.addEventListener('scroll', () => {
      uiState.lastSettingsScrollTop = mainEl.scrollTop;
    });

    renderSettingsMainContent(mainEl);
    mainEl.scrollTop = uiState.lastSettingsScrollTop || 0;
  }

  function renderExtensionsApp(container, appState, api, showToast) {
    ensureWebUiStyles();
    let query = '';
    const exts = appState.extensions || [];

    function renderGrid(mainEl) {
      const q = query.trim().toLowerCase();
      const filtered = exts.filter((e) => !q || e.name.toLowerCase().includes(q) || (e.desc || '').toLowerCase().includes(q));
      mainEl.innerHTML = `
        <div class="he-container he-container--wide">
          <div class="he-ext-grid">
            ${filtered.map((ext) => `
              <article class="he-ext-card">
                <div class="he-ext-card-main">
                  <div class="he-ext-icon-box" title="${ext.builtin ? 'Helium built-in component extension' : ''}">
                    ${ext.id === 'ext-ubo' ? ICONS.ubo : ICONS.extensions}
                    ${ext.builtin ? `<span class="he-ext-helium-badge" title="Managed by Helium services">${HELIUM_BADGE_STAR}</span>` : ''}
                  </div>
                  <div class="he-row-text">
                    <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;">
                      <span class="he-row-label he-row-label--strong" style="font-size:14px;">${esc(ext.name)}</span>
                      <span class="he-row-sub" style="margin:0;">${esc(ext.version)}</span>
                    </div>
                    <div class="he-row-sub" style="margin-top:6px;">${esc(ext.desc)}</div>
                  </div>
                </div>
                <div class="he-ext-footer">
                  <div style="display:flex;gap:8px;">
                    <button type="button" class="he-btn he-btn--sm" data-ext-details="${esc(ext.id)}">Details</button>
                    ${ext.builtin ? '' : `<button type="button" class="he-btn he-btn--sm he-btn--danger" data-ext-remove="${esc(ext.id)}">Remove</button>`}
                  </div>
                  <button type="button" class="he-switch" role="switch" aria-checked="${ext.enabled}" aria-label="Enable ${esc(ext.name)}" data-ext-toggle="${esc(ext.id)}"></button>
                </div>
              </article>
            `).join('')}
          </div>
        </div>
      `;
      mainEl.querySelectorAll('[data-ext-toggle]').forEach((b) => {
        b.addEventListener('click', () => api.toggleExtension(b.dataset.extToggle));
      });
      mainEl.querySelectorAll('[data-ext-remove]').forEach((b) => {
        b.addEventListener('click', () => api.removeExtension(b.dataset.extRemove));
      });
      mainEl.querySelectorAll('[data-ext-details]').forEach((b) => {
        b.addEventListener('click', () => window.__heliumModal?.('ext-details', { extId: b.dataset.extDetails }));
      });
    }

    container.innerHTML = `
      <div class="he-shell">
        <header class="he-toolbar">
          <h1 class="he-toolbar-title">Extensions</h1>
          <div class="he-toolbar-center">
            <div class="he-search-wrap">
              ${ICONS.search}
              <input class="he-search-input" id="he-ext-search" placeholder="Search extensions" />
            </div>
          </div>
          <div class="he-toolbar-actions">
            <span style="font-size:13px;color:var(--he-muted);">Developer mode</span>
            <button type="button" class="he-switch" id="he-dev-mode-sw" role="switch" aria-checked="${Boolean(appState.developerMode)}" aria-label="Developer mode"></button>
          </div>
        </header>
        ${appState.developerMode ? `
          <div class="he-ext-devbar">
            <button type="button" class="he-btn he-btn--sm he-btn--neutral" id="he-ext-unpacked">Load unpacked</button>
            <button type="button" class="he-btn he-btn--sm he-btn--neutral" id="he-ext-zip">Load .zip</button>
            <button type="button" class="he-btn he-btn--sm he-btn--neutral" id="he-ext-update">Update</button>
          </div>
        ` : ''}
        <div class="he-body">
          <nav class="he-nav" aria-label="Extensions sections">
            <button type="button" class="he-nav-item is-active">${ICONS.extensions}<span>My extensions</span></button>
            <button type="button" class="he-nav-item" id="he-ext-shortcuts-link">${ICONS.keyboard}<span>Keyboard shortcuts</span></button>
          </nav>
          <main class="he-main" id="he-ext-main"></main>
        </div>
      </div>
    `;

    const mainEl = container.querySelector('#he-ext-main');
    container.querySelector('#he-ext-search').addEventListener('input', (e) => { query = e.target.value; renderGrid(mainEl); });
    container.querySelector('#he-dev-mode-sw').addEventListener('click', () => api.setDeveloperMode(!appState.developerMode));
    container.querySelector('#he-ext-shortcuts-link').addEventListener('click', () => api.navigate('helium://settings/system/shortcuts'));
    const unp = container.querySelector('#he-ext-unpacked');
    if (unp) unp.addEventListener('click', () => {
      if (api.manageExtension) api.manageExtension('import-directory').then((r) => { if (r) showToast('Extension loaded'); });
      else window.__heliumModal?.('load-unpacked');
    });
    const zipBtn = container.querySelector('#he-ext-zip');
    if (zipBtn) zipBtn.addEventListener('click', () => {
      api.manageExtension?.('import-zip').then((r) => { if (r) showToast('Extension imported from .zip'); });
    });
    const up = container.querySelector('#he-ext-update');
    if (up) up.addEventListener('click', () => { api.purgeUblockFilters?.(); showToast('Extensions & filters updated'); });
    renderGrid(mainEl);
  }

  function renderBookmarksApp(container, appState, api, showToast, faviconSvgForUrl) {
    ensureWebUiStyles();
    const folders = (appState.bookmarkFolders && appState.bookmarkFolders.length)
      ? appState.bookmarkFolders
      : [
          { id: 'bar', title: 'Bookmarks bar', parentId: null, builtIn: true },
          { id: 'other', title: 'Other bookmarks', parentId: null, builtIn: true },
        ];
    const bookmarks = appState.bookmarks || [];

    if (uiState.bmFolder !== 'all' && !folders.some((f) => f.id === uiState.bmFolder)) {
      uiState.bmFolder = 'bar';
    }

    function folderPathLabel(fld) {
      const chain = [];
      let cur = fld;
      const guard = new Set();
      while (cur && !guard.has(cur.id)) {
        guard.add(cur.id);
        chain.unshift(cur.title);
        cur = cur.parentId ? folders.find((x) => x.id === cur.parentId) : null;
      }
      return chain.join(' / ');
    }

    function folderBreadcrumbs(folderId) {
      const chain = [];
      let cur = folders.find((f) => f.id === folderId);
      const guard = new Set();
      while (cur && !guard.has(cur.id)) {
        guard.add(cur.id);
        chain.unshift(cur);
        cur = cur.parentId ? folders.find((x) => x.id === cur.parentId) : null;
      }
      return chain;
    }

    function openBookmarkEditor(existing, defaultFolderId) {
      showWebUiDialog({
        title: existing ? 'Edit bookmark' : 'Add bookmark',
        bodyHtml: `
          <div>
            <div class="he-row-label" style="margin-bottom:6px;">Name</div>
            <input class="he-input" id="dlg-bm-title" style="width:100%;" value="${esc(existing?.title || '')}" placeholder="e.g. Helium Browser" />
          </div>
          <div>
            <div class="he-row-label" style="margin-bottom:6px;">URL</div>
            <input class="he-input" id="dlg-bm-url" style="width:100%;" value="${esc(existing?.url || 'https://')}" placeholder="https://..." />
          </div>
          <div>
            <div class="he-row-label" style="margin-bottom:6px;">Folder</div>
            <select class="he-select" id="dlg-bm-folder" style="width:100%;">
              ${folders.map((f) => `<option value="${esc(f.id)}" ${(existing?.folder || defaultFolderId) === f.id ? 'selected' : ''}>${esc(folderPathLabel(f))}</option>`).join('')}
            </select>
          </div>
        `,
        footHtml: `<button type="button" class="he-btn he-btn--neutral" data-he-dlg-close>Cancel</button><button type="button" class="he-btn he-btn--primary" id="dlg-bm-save">Save</button>`,
        onMount(bd, close) {
          const titleInp = bd.querySelector('#dlg-bm-title');
          const urlInp = bd.querySelector('#dlg-bm-url');
          const fldSel = bd.querySelector('#dlg-bm-folder');
          titleInp.focus();
          bd.querySelector('#dlg-bm-save').addEventListener('click', () => {
            const title = titleInp.value.trim();
            const rawUrl = urlInp.value.trim();
            if (!rawUrl || !title) {
              if (!title) titleInp.classList.add('he-input--invalid');
              if (!rawUrl) urlInp.classList.add('he-input--invalid');
              return;
            }
            const nextFolder = fldSel.value || 'bar';
            if (existing) {
              api.updateBookmark?.(existing.id, { title, url: rawUrl, folder: nextFolder });
            } else {
              api.saveBookmark({ title, url: rawUrl, folder: nextFolder });
            }
            close();
          });
        },
      });
    }

    function openMoveBookmarkDialog(bm) {
      showWebUiDialog({
        title: `Move "${bm.title}"`,
        bodyHtml: `
          <div>
            <div class="he-row-label" style="margin-bottom:6px;">Destination folder</div>
            <select class="he-select" id="dlg-bm-move-folder" style="width:100%;">
              ${folders.map((f) => `<option value="${esc(f.id)}" ${bm.folder === f.id ? 'selected' : ''}>${esc(folderPathLabel(f))}</option>`).join('')}
            </select>
          </div>
        `,
        footHtml: `<button type="button" class="he-btn he-btn--neutral" data-he-dlg-close>Cancel</button><button type="button" class="he-btn he-btn--primary" id="dlg-bm-move-save">Move</button>`,
        onMount(bd, close) {
          bd.querySelector('#dlg-bm-move-save').addEventListener('click', () => {
            const dest = bd.querySelector('#dlg-bm-move-folder').value;
            api.updateBookmark?.(bm.id, { folder: dest });
            showToast('Moved bookmark');
            close();
          });
        },
      });
    }

    function openFolderDialog(mode, targetFolder, parentIdFallback) {
      showWebUiDialog({
        title: mode === 'rename' ? 'Rename folder' : 'New folder',
        bodyHtml: `
          <div>
            <div class="he-row-label" style="margin-bottom:6px;">Folder name</div>
            <input class="he-input" id="dlg-fld-name" style="width:100%;" value="${esc(mode === 'rename' ? targetFolder.title : '')}" placeholder="e.g. Research" />
          </div>
        `,
        footHtml: `<button type="button" class="he-btn he-btn--neutral" data-he-dlg-close>Cancel</button><button type="button" class="he-btn he-btn--primary" id="dlg-fld-save">${mode === 'rename' ? 'Rename' : 'Create'}</button>`,
        onMount(bd, close) {
          const inp = bd.querySelector('#dlg-fld-name');
          inp.focus();
          inp.select();
          const commit = async () => {
            const name = inp.value.trim();
            if (!name) { inp.classList.add('he-input--invalid'); return; }
            if (mode === 'rename') {
              await api.renameBookmarkFolder?.(targetFolder.id, name);
            } else {
              const parentId = parentIdFallback === 'all' ? 'other' : (parentIdFallback || 'other');
              uiState.bmExpanded.add(parentId);
              const created = await api.createBookmarkFolder?.(name, parentId);
              if (created?.id) uiState.bmFolder = created.id;
            }
            close();
          };
          bd.querySelector('#dlg-fld-save').addEventListener('click', commit);
          inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') commit(); });
        },
      });
    }

    function renderTree(navEl, mainEl) {
      function renderNode(fld, depth) {
        const children = folders.filter((f) => f.parentId === fld.id);
        const expanded = uiState.bmExpanded.has(fld.id);
        const active = !uiState.bmQuery.trim() && uiState.bmFolder === fld.id;
        return `
          <div class="he-bm-tree-item ${active ? 'is-active' : ''}" data-bm-select-folder="${esc(fld.id)}" style="padding-left:${8 + depth * 16}px;">
            ${children.length ? `
              <span class="he-bm-chevron" data-bm-toggle-exp="${esc(fld.id)}" title="${expanded ? 'Collapse' : 'Expand'}">
                ${expanded ? ICONS.chevronDown : ICONS.chevronRight}
              </span>
            ` : `<span class="he-bm-chevron" style="visibility:hidden;"></span>`}
            <span style="width:18px;height:18px;display:inline-flex;flex-shrink:0;">${ICONS.folder}</span>
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(fld.title)}</span>
          </div>
          ${expanded ? children.map((ch) => renderNode(ch, depth + 1)).join('') : ''}
        `;
      }

      const roots = folders.filter((f) => !f.parentId);
      navEl.innerHTML = `
        <div class="he-bm-tree-item ${!uiState.bmQuery.trim() && uiState.bmFolder === 'all' ? 'is-active' : ''}" data-bm-select-folder="all">
          <span class="he-bm-chevron" style="visibility:hidden;"></span>
          <span style="width:18px;height:18px;display:inline-flex;flex-shrink:0;">${ICONS.bookmarks}</span>
          <span>All bookmarks</span>
        </div>
        <div class="he-nav-sep" role="separator"></div>
        ${roots.map((r) => renderNode(r, 0)).join('')}
      `;
      navEl.querySelectorAll('[data-bm-toggle-exp]').forEach((chev) => {
        chev.addEventListener('click', (e) => {
          e.stopPropagation();
          const id = chev.dataset.bmToggleExp;
          if (uiState.bmExpanded.has(id)) uiState.bmExpanded.delete(id);
          else uiState.bmExpanded.add(id);
          renderTree(navEl, mainEl);
        });
      });
      navEl.querySelectorAll('[data-bm-select-folder]').forEach((row) => {
        row.addEventListener('click', () => {
          uiState.bmFolder = row.dataset.bmSelectFolder;
          uiState.bmQuery = '';
          const inp = container.querySelector('#he-bm-search');
          if (inp) inp.value = '';
          renderTree(navEl, mainEl);
          renderList(navEl, mainEl);
        });
      });
    }

    function renderList(navEl, mainEl) {
      const q = uiState.bmQuery.trim().toLowerCase();
      const activeFolder = folders.find((f) => f.id === uiState.bmFolder) || null;
      const subFolders = q ? [] : (uiState.bmFolder === 'all' ? [] : folders.filter((f) => f.parentId === uiState.bmFolder));
      const filtered = bookmarks.filter((b) =>
        (q || uiState.bmFolder === 'all' || b.folder === uiState.bmFolder) &&
        (!q || b.title.toLowerCase().includes(q) || b.url.toLowerCase().includes(q))
      );
      const crumbs = q || uiState.bmFolder === 'all' ? [] : folderBreadcrumbs(uiState.bmFolder);

      mainEl.innerHTML = `
        <div class="he-container">
          <section class="he-section">
            <div class="he-subpage-header" style="margin-bottom:10px;">
              <div class="he-bm-breadcrumbs">
                ${q ? `<span class="he-bm-crumb is-current">Search results for "${esc(uiState.bmQuery)}"</span>`
                  : uiState.bmFolder === 'all'
                    ? `<span class="he-bm-crumb is-current">All bookmarks</span>`
                    : crumbs.map((c, idx) => idx === crumbs.length - 1
                        ? `<span class="he-bm-crumb is-current">${esc(c.title)}</span>`
                        : `<button type="button" class="he-bm-crumb" data-bm-open-folder="${esc(c.id)}">${esc(c.title)}</button><span>/</span>`
                      ).join('')}
              </div>
              <div style="display:flex;gap:8px;align-items:center;">
                ${activeFolder && !activeFolder.builtIn && !q ? `
                  <button type="button" class="he-btn he-btn--sm he-btn--neutral" id="he-bm-rename-cur-folder">Rename folder</button>
                  <button type="button" class="he-btn he-btn--sm he-btn--danger" id="he-bm-delete-cur-folder">Delete folder</button>
                ` : ''}
              </div>
            </div>
            <div class="he-card">
              ${subFolders.map((sf) => `
                <div class="he-row he-row--compact">
                  <div class="he-row-start" style="cursor:pointer;" data-bm-open-folder="${esc(sf.id)}">
                    <span class="he-row-icon">${ICONS.folder}</span>
                    <div class="he-row-text">
                      <div class="he-row-label he-row-label--strong">${esc(sf.title)}</div>
                      <div class="he-row-sub">${bookmarks.filter((b) => b.folder === sf.id).length} items</div>
                    </div>
                  </div>
                  <div class="he-row-end">
                    <button type="button" class="he-btn he-btn--sm he-btn--neutral" data-bm-open-folder="${esc(sf.id)}">Open</button>
                    <button type="button" class="he-icon-btn" data-bm-rename-folder="${esc(sf.id)}" aria-label="Rename ${esc(sf.title)}" title="Rename folder">${ICONS.edit}</button>
                    <button type="button" class="he-icon-btn" data-bm-del-folder="${esc(sf.id)}" aria-label="Delete ${esc(sf.title)}" title="Delete folder">${ICONS.trash}</button>
                  </div>
                </div>
              `).join('')}
              ${filtered.map((b) => {
                const folderObj = folders.find((f) => f.id === b.folder);
                return `
                  <div class="he-row he-row--compact">
                    <div class="he-row-start" style="cursor:pointer;" data-bm-open="${esc(b.url)}">
                      <span class="he-row-icon">${faviconSvgForUrl ? faviconSvgForUrl(b.url) : ICONS.bookmarks}</span>
                      <div class="he-row-text">
                        <div class="he-row-label">${esc(b.title)}</div>
                        <div class="he-row-sub">${esc(hostOf(b.url) || b.url)}${(q || uiState.bmFolder === 'all') && folderObj ? ` &middot; ${esc(folderObj.title)}` : ''}</div>
                      </div>
                    </div>
                    <div class="he-row-end">
                      <button type="button" class="he-btn he-btn--sm he-btn--neutral" data-bm-edit="${esc(b.id)}">Edit</button>
                      <button type="button" class="he-btn he-btn--sm he-btn--neutral" data-bm-move="${esc(b.id)}">Move</button>
                      <button type="button" class="he-icon-btn" data-bm-del="${esc(b.id)}" aria-label="Remove ${esc(b.title)}" title="Remove">${ICONS.trash}</button>
                    </div>
                  </div>
                `;
              }).join('')}
              ${(!subFolders.length && !filtered.length) ? '<div class="he-row"><span class="he-row-sub">No bookmarks in this folder.</span></div>' : ''}
            </div>
          </section>
        </div>
      `;

      mainEl.querySelectorAll('[data-bm-open-folder]').forEach((el) => {
        el.addEventListener('click', () => {
          uiState.bmFolder = el.dataset.bmOpenFolder;
          uiState.bmExpanded.add(uiState.bmFolder);
          uiState.bmQuery = '';
          renderTree(navEl, mainEl);
          renderList(navEl, mainEl);
        });
      });
      mainEl.querySelectorAll('[data-bm-rename-folder]').forEach((el) => {
        el.addEventListener('click', () => {
          const fld = folders.find((f) => f.id === el.dataset.bmRenameFolder);
          if (fld) openFolderDialog('rename', fld);
        });
      });
      mainEl.querySelectorAll('[data-bm-del-folder]').forEach((el) => {
        el.addEventListener('click', () => {
          const fld = folders.find((f) => f.id === el.dataset.bmDelFolder);
          if (!fld) return;
          uiState.bmFolder = fld.parentId || 'other';
          api.removeBookmarkFolder?.(fld.id);
        });
      });
      mainEl.querySelector('#he-bm-rename-cur-folder')?.addEventListener('click', () => {
        if (activeFolder) openFolderDialog('rename', activeFolder);
      });
      mainEl.querySelector('#he-bm-delete-cur-folder')?.addEventListener('click', () => {
        if (!activeFolder) return;
        uiState.bmFolder = activeFolder.parentId || 'other';
        api.removeBookmarkFolder?.(activeFolder.id);
      });
      mainEl.querySelectorAll('[data-bm-open]').forEach((r) => r.addEventListener('click', () => api.createTab(r.dataset.bmOpen)));
      mainEl.querySelectorAll('[data-bm-edit]').forEach((b) => {
        b.addEventListener('click', () => {
          const bm = bookmarks.find((x) => x.id === b.dataset.bmEdit);
          if (bm) openBookmarkEditor(bm, uiState.bmFolder);
        });
      });
      mainEl.querySelectorAll('[data-bm-move]').forEach((b) => {
        b.addEventListener('click', () => {
          const bm = bookmarks.find((x) => x.id === b.dataset.bmMove);
          if (bm) openMoveBookmarkDialog(bm);
        });
      });
      mainEl.querySelectorAll('[data-bm-del]').forEach((b) => b.addEventListener('click', () => api.removeBookmark(b.dataset.bmDel)));
    }

    container.innerHTML = `
      <div class="he-shell">
        <header class="he-toolbar">
          <h1 class="he-toolbar-title">Bookmarks</h1>
          <div class="he-toolbar-center">
            <div class="he-search-wrap">
              ${ICONS.search}
              <input class="he-search-input" id="he-bm-search" placeholder="Search bookmarks" value="${esc(uiState.bmQuery)}" />
            </div>
          </div>
          <div class="he-toolbar-actions">
            <button type="button" class="he-btn he-btn--sm he-btn--neutral" id="he-bm-new-folder">New folder</button>
            <button type="button" class="he-btn he-btn--sm" id="he-bm-add">Add bookmark</button>
            <button type="button" class="he-btn he-btn--sm he-btn--neutral" data-open-modal="import-bookmarks">Import</button>
            <button type="button" class="he-btn he-btn--sm he-btn--neutral" id="he-bm-export">Export HTML</button>
          </div>
        </header>
        <div class="he-body">
          <nav class="he-nav" id="he-bm-nav" aria-label="Bookmark folders"></nav>
          <main class="he-main" id="he-bm-main"></main>
        </div>
      </div>
    `;

    const navEl = container.querySelector('#he-bm-nav');
    const mainEl = container.querySelector('#he-bm-main');
    container.querySelector('#he-bm-search').addEventListener('input', (e) => {
      uiState.bmQuery = e.target.value;
      renderTree(navEl, mainEl);
      renderList(navEl, mainEl);
    });
    container.querySelector('#he-bm-new-folder').addEventListener('click', () => {
      openFolderDialog('create', null, uiState.bmFolder);
    });
    container.querySelector('#he-bm-add').addEventListener('click', () => {
      openBookmarkEditor(null, uiState.bmFolder === 'all' ? 'bar' : uiState.bmFolder);
    });
    container.querySelectorAll('[data-open-modal]').forEach((b) => b.addEventListener('click', () => window.__heliumModal?.(b.dataset.openModal)));
    container.querySelector('#he-bm-export').addEventListener('click', () => {
      const rows = bookmarks.map((b) => `<DT><A HREF="${esc(b.url)}">${esc(b.title)}</A>`).join('\n');
      const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n${rows}\n</DL><p>`;
      const blob = new Blob([html], { type: 'text/html' });
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = href; a.download = 'helium-bookmarks.html'; a.click();
      setTimeout(() => URL.revokeObjectURL(href), 1500);
      showToast('Exported bookmarks HTML');
    });
    renderTree(navEl, mainEl);
    renderList(navEl, mainEl);
  }

  function formatDayHeading(ts) {
    const dt = new Date(ts);
    if (Number.isNaN(dt.getTime())) return 'Earlier';
    const now = new Date();
    const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diffDays = Math.round((startOf(now) - startOf(dt)) / 86_400_000);
    const full = dt.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: dt.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
    if (diffDays === 0) return `Today — ${full}`;
    if (diffDays === 1) return `Yesterday — ${full}`;
    return full;
  }

  function cleanHistoryTitle(h) {
    const raw = String(h?.title || '').trim();
    const url = String(h?.url || '').trim();
    const host = hostOf(url);
    if (!raw) return host || url || 'Untitled';
    const rawNorm = raw.replace(/^https?:\/\//i, '').replace(/^www\./i, '');
    const isUrlLike = /^https?:\/\//i.test(raw) || raw === url || (host && (rawNorm.startsWith(host + '/') || rawNorm.startsWith(host + '?') || rawNorm.startsWith(host + ':'))) || raw.length > 140;
    if (isUrlLike) {
      try {
        const u = new URL(url || raw);
        const hName = u.hostname.replace(/^www\./i, '');
        const seg = u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '').slice(0, 48) : '';
        return seg ? `${hName}${seg}` : hName;
      } catch {}
    }
    return raw;
  }

  function formatBytesHuman(n) {
    const b = Number(n);
    if (!Number.isFinite(b) || b <= 0) return '';
    if (b >= 1024 ** 3) return `${(b / (1024 ** 3)).toFixed(2)} GB`;
    if (b >= 1024 ** 2) return `${(b / (1024 ** 2)).toFixed(1)} MB`;
    if (b >= 1024) return `${Math.round(b / 1024)} KB`;
    return `${Math.round(b)} B`;
  }

  function renderHistoryApp(container, appState, api, showToast, faviconSvgForUrl) {
    ensureWebUiStyles();
    let query = '';
    let viewMode = 'date'; // 'date' | 'group'
    const selectedIds = new Set();
    const history = appState.history || [];

    function renderList(mainEl) {
      const q = query.trim().toLowerCase();
      const filtered = history.filter((h) => !q || String(h.title || '').toLowerCase().includes(q) || String(h.url || '').toLowerCase().includes(q));
      const bulkHtml = selectedIds.size ? `
        <div class="he-hist-bulkbar">
          <span style="font-size:13.5px;font-weight:560;">${selectedIds.size} selected</span>
          <div style="display:flex;gap:8px;">
            <button type="button" class="he-btn he-btn--sm he-btn--neutral" id="he-hist-unselect">Cancel</button>
            <button type="button" class="he-btn he-btn--sm he-btn--danger" id="he-hist-bulk-del">Delete</button>
          </div>
        </div>` : '';

      let sectionsHtml = '';
      if (!filtered.length) {
        sectionsHtml = `<section class="he-section"><div class="he-card"><div class="he-row"><span class="he-row-sub">${q ? 'No history entries match your search.' : 'Your browsing history is empty.'}</span></div></div></section>`;
      } else if (viewMode === 'group') {
        const bySite = new Map();
        for (const h of filtered) {
          const site = hostOf(h.url) || 'Other';
          if (!bySite.has(site)) bySite.set(site, []);
          bySite.get(site).push(h);
        }
        sectionsHtml = [...bySite.entries()].map(([site, items]) => `
          <section class="he-section">
            <h2 class="he-section-title">${esc(site)} <span style="opacity:.6;font-weight:450;">(${items.length})</span></h2>
            <div class="he-card">
              ${items.map((h) => {
                const checked = selectedIds.has(h.id);
                const tStr = new Date(h.visitedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                return `
                  <div class="he-hist-row ${checked ? 'is-selected' : ''}">
                    <input type="checkbox" class="he-hist-check" data-hist-check="${esc(h.id)}" ${checked ? 'checked' : ''} aria-label="Select history item" />
                    <span class="he-hist-time">${esc(tStr)}</span>
                    <button type="button" class="he-hist-link" data-hist-open="${esc(h.url)}" title="${esc(h.url)}">
                      <span class="he-row-icon">${faviconSvgForUrl ? faviconSvgForUrl(h.url) : ICONS.history}</span>
                      <span class="he-hist-title">${esc(cleanHistoryTitle(h))}</span>
                    </button>
                    <button type="button" class="he-icon-btn" data-hist-del="${esc(h.id)}" title="Remove from history" aria-label="Remove from history">${ICONS.close}</button>
                  </div>`;
              }).join('')}
            </div>
          </section>
        `).join('');
      } else {
        const byDay = new Map();
        for (const h of filtered) {
          const label = formatDayHeading(h.visitedAt);
          if (!byDay.has(label)) byDay.set(label, []);
          byDay.get(label).push(h);
        }
        sectionsHtml = [...byDay.entries()].map(([dayLabel, items]) => `
          <section class="he-section">
            <h2 class="he-section-title">${esc(dayLabel)}</h2>
            <div class="he-card">
              ${items.map((h) => {
                const checked = selectedIds.has(h.id);
                const tStr = new Date(h.visitedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                const host = hostOf(h.url) || '';
                return `
                  <div class="he-hist-row ${checked ? 'is-selected' : ''}">
                    <input type="checkbox" class="he-hist-check" data-hist-check="${esc(h.id)}" ${checked ? 'checked' : ''} aria-label="Select history item" />
                    <span class="he-hist-time">${esc(tStr)}</span>
                    <button type="button" class="he-hist-link" data-hist-open="${esc(h.url)}" title="${esc(h.url)}">
                      <span class="he-row-icon">${faviconSvgForUrl ? faviconSvgForUrl(h.url) : ICONS.history}</span>
                      <span class="he-hist-title">${esc(cleanHistoryTitle(h))}</span>
                      <span class="he-hist-host">${esc(host)}</span>
                    </button>
                    <button type="button" class="he-icon-btn" data-hist-del="${esc(h.id)}" title="Remove from history" aria-label="Remove from history">${ICONS.close}</button>
                  </div>`;
              }).join('')}
            </div>
          </section>
        `).join('');
      }

      mainEl.innerHTML = `<div class="he-container">${bulkHtml}${sectionsHtml}</div>`;
      mainEl.querySelectorAll('[data-hist-open]').forEach((r) => r.addEventListener('click', () => api.createTab(r.dataset.histOpen)));
      mainEl.querySelectorAll('[data-hist-del]').forEach((b) => b.addEventListener('click', () => { selectedIds.delete(b.dataset.histDel); api.removeHistoryItem(b.dataset.histDel); }));
      mainEl.querySelectorAll('[data-hist-check]').forEach((cb) => cb.addEventListener('change', () => {
        if (cb.checked) selectedIds.add(cb.dataset.histCheck);
        else selectedIds.delete(cb.dataset.histCheck);
        renderList(mainEl);
      }));
      mainEl.querySelector('#he-hist-unselect')?.addEventListener('click', () => { selectedIds.clear(); renderList(mainEl); });
      mainEl.querySelector('#he-hist-bulk-del')?.addEventListener('click', async () => {
        const ids = [...selectedIds];
        selectedIds.clear();
        for (const id of ids) await api.removeHistoryItem(id);
      });
    }

    container.innerHTML = `
      <div class="he-shell">
        <header class="he-toolbar">
          <h1 class="he-toolbar-title">History</h1>
          <div class="he-toolbar-center">
            <div class="he-search-wrap">
              ${ICONS.search}
              <input class="he-search-input" id="he-hist-search" placeholder="Search history" />
            </div>
          </div>
          <div class="he-toolbar-actions"></div>
        </header>
        <div class="he-body">
          <nav class="he-nav" aria-label="History sections">
            <button type="button" class="he-nav-item is-active" data-hist-view="date">${ICONS.history}<span>By date</span></button>
            <button type="button" class="he-nav-item" data-hist-view="group">${ICONS.globe || ICONS.history}<span>By group</span></button>
            <div class="he-nav-sep"></div>
            <button type="button" class="he-nav-item" id="he-hist-clear-link">${ICONS.trash}<span>Delete browsing data</span></button>
          </nav>
          <main class="he-main" id="he-hist-main"></main>
        </div>
      </div>
    `;

    const mainEl = container.querySelector('#he-hist-main');
    container.querySelector('#he-hist-search').addEventListener('input', (e) => { query = e.target.value; renderList(mainEl); });
    container.querySelectorAll('[data-hist-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        viewMode = btn.dataset.histView || 'date';
        container.querySelectorAll('[data-hist-view]').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderList(mainEl);
      });
    });
    container.querySelector('#he-hist-clear-link').addEventListener('click', () => window.__heliumModal?.('delete-data'));
    renderList(mainEl);
  }

  function renderDownloadsApp(container, appState, api, showToast) {
    ensureWebUiStyles();
    let query = '';
    const downloads = appState.downloads || [];

    function renderList(mainEl) {
      const q = query.trim().toLowerCase();
      const filtered = downloads.filter((d) => {
        const name = String(d.filename || d.fileName || '').toLowerCase();
        const url = String(d.url || '').toLowerCase();
        return !q || name.includes(q) || url.includes(q);
      });
      mainEl.innerHTML = `
        <div class="he-container">
          <section class="he-section">
            <h2 class="he-section-title">Downloads</h2>
            <div class="he-card">
              ${filtered.length ? filtered.map((d) => {
                const name = d.filename || d.fileName || 'Download';
                const st = String(d.state || '').toLowerCase();
                const isDone = st === 'completed' || st === 'complete';
                const isActive = st === 'downloading' || st === 'progressing' || st === 'in-progress' || st === 'paused';
                const isFailed = st === 'interrupted' || st === 'cancelled' || st === 'canceled';
                const sizeStr = d.size || formatBytesHuman(d.totalBytes || d.receivedBytes);
                const ts = d.updatedAt || d.completedAt || d.startedAt;
                const timeStr = d.time || (ts && !Number.isNaN(new Date(ts).getTime()) ? new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
                const statusStr = isDone ? '' : (st === 'paused' ? 'Paused' : isActive ? (d.totalBytes > 0 ? `Downloading ${Math.min(100, Math.round((Number(d.receivedBytes || 0) / Number(d.totalBytes)) * 100))}%` : 'Downloading…') : (st ? st[0].toUpperCase() + st.slice(1) : ''));
                const host = hostOf(d.url || '') || (d.url || '').slice(0, 60);
                const metaParts = [sizeStr, timeStr, host].filter(Boolean);
                return `
                  <div class="he-dl-row">
                    <div class="he-dl-start">
                      <span class="he-row-icon">${ICONS.file}</span>
                      <div class="he-dl-text">
                        <div class="he-dl-name" title="${esc(name)}">${esc(name)}</div>
                        <div class="he-dl-meta" title="${esc(d.url || '')}">
                          ${statusStr ? `<span class="${isFailed ? 'he-dl-status--warn' : ''}">${esc(statusStr)}</span>${metaParts.length ? ' &middot; ' : ''}` : ''}${esc(metaParts.join(' · '))}
                        </div>
                      </div>
                    </div>
                    <div class="he-row-end">
                      ${isDone ? `<button type="button" class="he-btn he-btn--sm he-btn--neutral" data-dl-open="${esc(d.id)}">Open</button>` : ''}
                      ${isDone ? `<button type="button" class="he-btn he-btn--sm he-btn--neutral" data-dl-show="${esc(d.id)}">Show in folder</button>` : ''}
                      ${isFailed ? `<button type="button" class="he-btn he-btn--sm he-btn--neutral" data-dl-retry="${esc(d.id)}">Retry</button>` : ''}
                      ${isActive ? `<button type="button" class="he-btn he-btn--sm he-btn--neutral" data-dl-act="${st === 'paused' ? 'resume' : 'pause'}" data-dl-id="${esc(d.id)}">${st === 'paused' ? 'Resume' : 'Pause'}</button><button type="button" class="he-btn he-btn--sm he-btn--danger" data-dl-act="cancel" data-dl-id="${esc(d.id)}">Cancel</button>` : ''}
                      ${d.url ? `<button type="button" class="he-btn he-btn--sm he-btn--neutral" data-dl-copy="${esc(d.url)}">Copy link</button>` : ''}
                      <button type="button" class="he-icon-btn" data-dl-del="${esc(d.id)}" title="Remove from list" aria-label="Remove download">${ICONS.close}</button>
                    </div>
                  </div>`;
              }).join('') : '<div class="he-row"><span class="he-row-sub">Files you download appear here.</span></div>'}
            </div>
          </section>
        </div>
      `;
      mainEl.querySelectorAll('[data-dl-open]').forEach((b) => b.addEventListener('click', () => api.openDownload?.(b.dataset.dlOpen)));
      mainEl.querySelectorAll('[data-dl-show]').forEach((b) => b.addEventListener('click', () => api.showDownload?.(b.dataset.dlShow)));
      mainEl.querySelectorAll('[data-dl-retry]').forEach((b) => b.addEventListener('click', () => api.retryDownload?.(b.dataset.dlRetry)));
      mainEl.querySelectorAll('[data-dl-act]').forEach((b) => b.addEventListener('click', () => api.downloadAction?.(b.dataset.dlId, b.dataset.dlAct)));
      mainEl.querySelectorAll('[data-dl-copy]').forEach((b) => b.addEventListener('click', () => { api.copyText(b.dataset.dlCopy); showToast('Download URL copied'); }));
      mainEl.querySelectorAll('[data-dl-del]').forEach((b) => b.addEventListener('click', () => api.removeDownloadRecord(b.dataset.dlDel)));
    }

    container.innerHTML = `
      <div class="he-shell">
        <header class="he-toolbar he-toolbar--no-nav">
          <h1 class="he-toolbar-title">Downloads</h1>
          <div class="he-toolbar-center">
            <div class="he-search-wrap">
              ${ICONS.search}
              <input class="he-search-input" id="he-dl-search" placeholder="Search downloads" />
            </div>
          </div>
          <div class="he-toolbar-actions">
            <button type="button" class="he-btn he-btn--sm he-btn--neutral" id="he-dl-clear">Clear all</button>
          </div>
        </header>
        <div class="he-body">
          <main class="he-main" id="he-dl-main"></main>
        </div>
      </div>
    `;

    const mainEl = container.querySelector('#he-dl-main');
    container.querySelector('#he-dl-search').addEventListener('input', (e) => { query = e.target.value; renderList(mainEl); });
    container.querySelector('#he-dl-clear').addEventListener('click', () => api.clearCompletedDownloads());
    renderList(mainEl);
  }

  function renderSidePanelBody(container, view, appState, api, showToast, faviconSvgForUrl) {
    ensureWebUiStyles();
    const ap = appState.settings.appearance;
    if (view === 'bookmarks') {
      const list = appState.bookmarks || [];
      container.innerHTML = `
        <div class="he-sp-wrap">
          <div class="he-sp-card" style="padding:4px 8px;">
            ${list.length ? list.map((b) => `
              <div class="he-sp-mini-row" style="cursor:pointer;justify-content:flex-start;gap:10px;" data-sp-open="${esc(b.url)}">
                <span class="he-row-icon" style="width:16px;height:16px;">${faviconSvgForUrl ? faviconSvgForUrl(b.url) : ICONS.bookmarks}</span>
                <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(b.title)}</span>
              </div>
            `).join('') : '<div class="he-row-sub">No bookmarks yet.</div>'}
          </div>
        </div>
      `;
      container.querySelectorAll('[data-sp-open]').forEach((r) => r.addEventListener('click', () => api.navigate(r.dataset.spOpen)));
      return;
    }
    if (view === 'history') {
      const list = appState.history || [];
      container.innerHTML = `
        <div class="he-sp-wrap">
          <div class="he-sp-card" style="padding:4px 8px;">
            ${list.length ? list.map((h) => `
              <div class="he-sp-mini-row" style="cursor:pointer;justify-content:flex-start;gap:10px;" data-sp-open="${esc(h.url)}">
                <span class="he-row-icon" style="width:16px;height:16px;">${faviconSvgForUrl ? faviconSvgForUrl(h.url) : ICONS.history}</span>
                <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(h.title)}</span>
              </div>
            `).join('') : '<div class="he-row-sub">History is empty.</div>'}
          </div>
        </div>
      `;
      container.querySelectorAll('[data-sp-open]').forEach((r) => r.addEventListener('click', () => api.navigate(r.dataset.spOpen)));
      return;
    }

    // Customize Helium side panel (matches side-panel-webui-customize.patch)
    const tb = appState.settings.toolbar || {};
    if (uiState.spSubView === 'toolbar') {
      container.innerHTML = `
        <div class="he-sp-wrap">
          <div class="he-sp-card">
            <div class="he-sp-heading" style="margin-bottom:8px;">
              <button type="button" class="he-icon-btn" id="he-sp-tb-back" aria-label="Back to Customize Helium" style="width:28px;height:28px;">${ICONS.arrowBack}</button>
              <span style="flex:1;">Customize toolbar</span>
              <button type="button" class="he-btn he-btn--sm he-btn--neutral" id="he-sp-reset-toolbar">Reset</button>
            </div>
            ${TOOLBAR_PREF_DEFS.map((item) => {
              const checked = tb[item.key] !== undefined ? Boolean(tb[item.key]) : (item.key !== 'showHome' && item.key !== 'showDownloads' && item.key !== 'showSplitView');
              return `
                <div class="he-sp-mini-row">
                  <span>${esc(item.label)}</span>
                  <button type="button" class="he-switch" role="switch" aria-checked="${checked}" data-sp-toolbar-key="${esc(item.key)}"></button>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
      container.querySelector('#he-sp-tb-back').addEventListener('click', () => {
        uiState.spSubView = 'main';
        renderSidePanelBody(container, view, appState, api, showToast, faviconSvgForUrl);
      });
      container.querySelector('#he-sp-reset-toolbar').addEventListener('click', () => api.resetToolbarDefaults?.());
      container.querySelectorAll('[data-sp-toolbar-key]').forEach((b) => {
        b.addEventListener('click', () => {
          const k = b.dataset.spToolbarKey;
          const cur = tb[k] !== undefined ? Boolean(tb[k]) : (k !== 'showHome' && k !== 'showDownloads' && k !== 'showSplitView');
          api.updateSetting('toolbar', k, !cur);
        });
      });
      return;
    }

    const layoutOpts = [
      { id: 'left', label: 'Left' },
      { id: 'right', label: 'Right' },
    ];
    const activeSide = ap.verticalSide === 'right' ? 'right' : 'left';
    const hasHue = ap.customHue !== null && ap.customHue !== undefined && ap.customHue !== '' && Number.isFinite(Number(ap.customHue));
    const hueVal = hasHue ? Number(ap.customHue) : 228;
    container.innerHTML = `
      <div class="he-sp-wrap">
        <div class="he-sp-card">
          <div class="he-sp-heading">
            <span>Appearance</span>
            <button type="button" class="he-btn he-btn--sm he-btn--neutral" id="he-sp-reset-theme">Reset to default</button>
          </div>
          <div class="he-sp-segmented">
            <button type="button" class="he-sp-seg-btn ${ap.theme === 'light' ? 'is-active' : ''}" data-sp-theme="light">Light</button>
            <button type="button" class="he-sp-seg-btn ${ap.theme === 'dark' ? 'is-active' : ''}" data-sp-theme="dark">Dark</button>
            <button type="button" class="he-sp-seg-btn ${(ap.theme === 'device' || ap.theme === 'system') ? 'is-active' : ''}" data-sp-theme="device">Device</button>
          </div>
          <div class="he-theme-swatches" style="margin-top:10px;" role="radiogroup" aria-label="Theme color swatches">
            ${THEME_SWATCHES.map((sw) => {
              const selected = sw.hue === null ? (!hasHue && ap.accent === sw.id) : (hasHue && Number(ap.customHue) === sw.hue);
              return `<button type="button" class="he-theme-swatch-btn ${selected ? 'is-selected' : ''}"
                style="background:${sw.bg};" title="${esc(sw.label)}" aria-label="${esc(sw.label)}"
                data-sp-swatch="${esc(sw.id)}" ${sw.hue !== null ? `data-sp-hue="${sw.hue}"` : ''}></button>`;
            }).join('')}
          </div>
          <div class="he-sp-mini-row" style="margin-top:8px;gap:8px;border-top:0;">
            <span>Custom hue</span>
            <input type="range" min="0" max="360" value="${hueVal}" class="he-hue-slider" id="he-sp-hue-slider" style="width:128px;" aria-label="Custom theme hue" />
          </div>
        </div>

        <div class="he-sp-card">
          <div class="he-sp-heading" style="margin-bottom:0;">
            <span>Toolbar</span>
            <div style="display:flex;gap:6px;">
              <button type="button" class="he-btn he-btn--sm he-btn--neutral" id="he-sp-open-toolbar">Customize</button>
              <button type="button" class="he-btn he-btn--sm he-btn--neutral" id="he-sp-reset-toolbar-inline">Reset</button>
            </div>
          </div>
        </div>

        <div class="he-sp-card">
          <div class="he-sp-heading"><span>Browser layout</span></div>
          <div class="he-layout-grid" style="grid-template-columns:1fr 1fr;padding:4px 0 6px;gap:10px;">
            ${layoutOpts.map((o) => renderLayoutPreviewCard(o, activeSide)).join('')}
          </div>
          <div class="he-sp-mini-row">
            <span>Frameless mode</span>
            <button type="button" class="he-switch" role="switch" aria-checked="${Boolean(ap.zen)}" data-sp-toggle="zen"></button>
          </div>
          ${ap.zen ? `
            <div class="he-sp-mini-row" style="padding-left:14px;">
              <span>Always show the sidebar</span>
              <button type="button" class="he-switch" role="switch" aria-checked="${Boolean(ap.zenSidebarPinned)}" data-sp-toggle="zenSidebarPinned"></button>
            </div>
            <div class="he-sp-mini-row" style="padding-left:14px;">
              <span>Always show the top bar</span>
              <button type="button" class="he-switch" role="switch" aria-checked="${Boolean(ap.zenTopPinned)}" data-sp-toggle="zenTopPinned"></button>
            </div>
          ` : ''}
          <div class="he-sp-mini-row">
            <span>Rounded frame</span>
            <button type="button" class="he-switch" role="switch" aria-checked="${Boolean(ap.roundedFrame)}" data-sp-toggle="roundedFrame"></button>
          </div>
          <div class="he-sp-mini-row">
            <span>Bookmarks bar</span>
            <button type="button" class="he-switch" role="switch" aria-checked="${Boolean(ap.bookmarksBar)}" data-sp-toggle="bookmarksBar"></button>
          </div>
        </div>

        <div class="he-sp-card">
          <div class="he-sp-heading">
            <span>Shortcuts</span>
            <button type="button" class="he-btn he-btn--sm" data-open-modal="add-ntp-tile">Add</button>
          </div>
          <div class="he-sp-mini-row" style="border-top:0;">
            <span>Show shortcuts</span>
            <button type="button" class="he-switch" role="switch" aria-checked="${ap.showShortcuts !== false}" data-sp-toggle="showShortcuts"></button>
          </div>
          ${ap.showShortcuts !== false ? `
            <div class="he-sp-mini-row" style="justify-content:flex-start;gap:12px;">
              <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                <input type="radio" name="he-sp-ntp-mode" ${ap.shortcutsMode !== 'most-visited' ? 'checked' : ''} data-sp-ntp-mode="custom" />
                <span>My shortcuts</span>
              </label>
              <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                <input type="radio" name="he-sp-ntp-mode" ${ap.shortcutsMode === 'most-visited' ? 'checked' : ''} data-sp-ntp-mode="most-visited" />
                <span>Most visited sites</span>
              </label>
            </div>
          ` : ''}
          <div style="display:flex;flex-direction:column;gap:4px;">
            ${(appState.ntpTiles || []).map((t) => `
              <div class="he-sp-mini-row">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(t.title)}</span>
                <button type="button" class="he-icon-btn" style="width:24px;height:24px;" data-sp-del-tile="${esc(t.url)}" aria-label="Remove">${ICONS.close}</button>
              </div>
            `).join('')}
          </div>
        </div>

        <button type="button" class="he-btn" id="he-sp-open-settings" style="width:100%;">Open full Settings</button>
      </div>
    `;

    container.querySelectorAll('[data-sp-theme]').forEach((b) => b.addEventListener('click', () => api.updateSetting('appearance', 'theme', b.dataset.spTheme)));
    container.querySelectorAll('[data-sp-swatch]').forEach((b) => {
      b.addEventListener('click', () => {
        if (b.dataset.spHue !== undefined && b.dataset.spHue !== '') {
          api.updateSetting('appearance', 'atmosphereTheme', 'off');
          api.updateSetting('appearance', 'customHue', Number(b.dataset.spHue));
        } else {
          api.updateSetting('appearance', 'atmosphereTheme', 'off');
          api.updateSetting('appearance', 'customHue', null);
          api.updateSetting('appearance', 'accent', b.dataset.spSwatch);
        }
      });
    });
    const spHue = container.querySelector('#he-sp-hue-slider');
    if (spHue) {
      spHue.addEventListener('input', () => {
        const h = Number(spHue.value);
        document.documentElement?.style.setProperty('--h-primary', `hsl(${h}, 68%, 48%)`);
        document.documentElement?.style.setProperty('--h-accent-soft', `hsla(${h}, 68%, 48%, 0.14)`);
      });
      spHue.addEventListener('change', () => api.updateSetting('appearance', 'customHue', Number(spHue.value)));
    }
    container.querySelector('#he-sp-reset-theme').addEventListener('click', () => {
      if (api.resetThemeDefaults) api.resetThemeDefaults();
      else api.updateSetting('appearance', 'customHue', null);
    });
    container.querySelector('#he-sp-open-toolbar').addEventListener('click', () => {
      uiState.spSubView = 'toolbar';
      renderSidePanelBody(container, view, appState, api, showToast, faviconSvgForUrl);
    });
    container.querySelector('#he-sp-reset-toolbar-inline').addEventListener('click', () => api.resetToolbarDefaults?.());
    container.querySelectorAll('[data-vertical-side-choice]').forEach((b) => b.addEventListener('click', () => api.updateSetting('appearance', 'verticalSide', b.dataset.verticalSideChoice === 'right' ? 'right' : 'left')));
    container.querySelectorAll('[data-sp-toggle]').forEach((b) => {
      b.addEventListener('click', () => {
        const k = b.dataset.spToggle;
        const cur = k === 'showShortcuts' ? (ap.showShortcuts !== false) : Boolean(ap[k]);
        api.updateSetting('appearance', k, !cur);
      });
    });
    container.querySelectorAll('[data-sp-ntp-mode]').forEach((r) => {
      r.addEventListener('change', () => api.updateSetting('appearance', 'shortcutsMode', r.dataset.spNtpMode));
    });
    container.querySelectorAll('[data-open-modal]').forEach((b) => b.addEventListener('click', () => window.__heliumModal?.(b.dataset.openModal)));
    container.querySelectorAll('[data-sp-del-tile]').forEach((b) => b.addEventListener('click', () => api.removeNtpTile(b.dataset.spDelTile)));
    container.querySelector('#he-sp-open-settings').addEventListener('click', () => api.createTab('helium://settings/appearance'));
  }

  try { if (typeof document !== 'undefined' && document.head) ensureWebUiStyles(); } catch {}

  return {
    HELIUM_LOGO,
    PROFILE_AVATARS,
    profileAvatarMarkup,
    renderIncognitoNtp,
    renderSettingsApp,
    renderExtensionsApp,
    renderBookmarksApp,
    renderHistoryApp,
    renderDownloadsApp,
    renderSidePanelBody,
  };
})();
