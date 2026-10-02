const { systemPreferences } = require('electron');

function showWindow(window, settings = {}) {
  const animate = settings.accessibility?.reduceMotionOverride !== 'on' && !systemPreferences.getAnimationSettings().prefersReducedMotion;
  if (!animate) { window.show(); return; }
  window.setOpacity(0);
  window.show();
  const start = performance.now();
  const timer = setInterval(() => {
    if (window.isDestroyed()) { clearInterval(timer); return; }
    const progress = Math.min(1, (performance.now() - start) / 140);
    window.setOpacity(1 - (1 - progress) ** 3);
    if (progress === 1) clearInterval(timer);
  }, 16);
  window.once('closed', () => clearInterval(timer));
}

module.exports = { showWindow };
