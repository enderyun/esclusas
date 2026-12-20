/**
 * Synchronous pre-paint theme bootstrap.
 *
 * Loaded as an external classic script in <head> (strict CSP compatible:
 * script-src 'self', zero inline code, zero Trusted Types sinks) so an
 * explicit user choice applies before first paint without flashing the
 * opposite scheme. When no choice is stored, data-theme stays unset and
 * the page follows the browser/OS color-scheme preference automatically.
 */
(() => {
  try {
    const saved = localStorage.getItem('esclusas-theme');
    if (saved === 'light' || saved === 'dark') {
      document.documentElement.dataset.theme = saved;
    }
  } catch {
    // Ignore storage access errors in restricted browsing contexts.
  }
})();
