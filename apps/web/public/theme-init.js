// Runs from <head> before first paint, so an explicit theme never flashes the other one.
// Keep the key and values in step with src/services/theme.ts (a unit test checks it).
(function () {
  try {
    var theme = globalThis.localStorage.getItem('synapse.theme');
    if (theme === 'light' || theme === 'dark') {
      globalThis.document.documentElement.setAttribute('data-theme', theme);
    }
  } catch {
    // Storage blocked: System applies, and the stylesheet follows the colour scheme.
  }
})();
