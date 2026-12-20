/**
 * Progressive copy-to-clipboard button for attribution snippets.
 *
 * Uses native Invoker Commands (`command="--copy"`) when supported and falls
 * back to a single delegated click listener otherwise, without inline styles
 * or DOM XSS sinks (strict CSP and Trusted Types compatible).
 */

const timers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

function showStatus(wrap: HTMLElement, message: string): void {
  const tip = wrap.querySelector<HTMLElement>('[data-copy-tip]');
  if (!tip) return;
  const previous = timers.get(wrap);
  if (previous !== undefined) clearTimeout(previous);
  // Alternate a trailing NBSP so VoiceOver re-announces repeated identical copies.
  tip.textContent = tip.textContent === message ? `${message}\u00A0` : message;
  wrap.classList.add('is-copied');
  timers.set(
    wrap,
    setTimeout(() => {
      wrap.classList.remove('is-copied');
      tip.textContent = '';
      timers.delete(wrap);
    }, 2000),
  );
}

async function copyTarget(target: HTMLElement, source: HTMLElement | null): Promise<void> {
  const wrap = source?.closest<HTMLElement>('[data-copy-wrap]');
  const text = target.textContent?.trim() ?? '';
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    if (wrap) showStatus(wrap, 'Copiado');
  } catch {
    if (wrap) showStatus(wrap, 'No se pudo copiar');
  }
}

function initCopyButtons(): void {
  const buttons = document.querySelectorAll<HTMLButtonElement>('[data-copy-button]');
  if (buttons.length === 0) return;

  if ('CommandEvent' in window) {
    const targets = new Set<HTMLElement>();
    for (const button of buttons) {
      const id = button.getAttribute('commandfor');
      const target = id ? document.getElementById(id) : null;
      if (target) targets.add(target);
    }
    for (const target of targets) {
      target.addEventListener('command', (event) => {
        const commandEvent = event as Event & { command?: string; source?: HTMLElement | null };
        if (commandEvent.command === '--copy') {
          void copyTarget(target, commandEvent.source ?? null);
        }
      });
    }
    return;
  }

  document.addEventListener('click', (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>('[data-copy-button][command="--copy"]');
    if (!button) return;
    const id = button.getAttribute('commandfor');
    const target = id ? document.getElementById(id) : null;
    if (target) void copyTarget(target, button);
  });
}

initCopyButtons();
