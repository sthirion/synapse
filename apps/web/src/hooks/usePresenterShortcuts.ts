import { useEffect, useRef, useState } from 'react';

export const SHORTCUTS_KEY = 'synapse.presenterShortcuts';

/** Controls that take no typing: the shortcuts work while one of them has the focus. */
const NOT_A_FIELD = new Set(['checkbox', 'radio', 'button', 'submit', 'reset']);

export interface ShortcutActions {
  readonly forward: () => void;
  readonly back: () => void;
  readonly blank: () => void;
}

function actionFor(key: string): keyof ShortcutActions | null {
  if (key === 'ArrowRight' || key === 'PageDown') return 'forward';
  if (key === 'ArrowLeft' || key === 'PageUp') return 'back';
  return key === 'b' || key === 'B' ? 'blank' : null;
}

function inField(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) return !NOT_A_FIELD.has(target.type);
  return (
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

function readEnabled(): boolean {
  try {
    return window.localStorage.getItem(SHORTCUTS_KEY) !== 'off';
  } catch {
    // Storage is blocked: the default applies.
    return true;
  }
}

/** Keys and clickers on the presenter view; the choice to use them is remembered in this browser. */
export function usePresenterShortcuts(actions: ShortcutActions) {
  const [enabled, setEnabled] = useState(readEnabled);
  const latest = useRef(actions);
  useEffect(() => {
    latest.current = actions;
  });

  useEffect(() => {
    if (!enabled) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
      const action = actionFor(event.key);
      if (!action || inField(event.target) || document.querySelector('dialog[open]')) return;
      // Also for a held key and on the first or last slide: the page never scrolls on these keys.
      event.preventDefault();
      if (!event.repeat) latest.current[action]();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [enabled]);

  function change(next: boolean) {
    setEnabled(next);
    try {
      window.localStorage.setItem(SHORTCUTS_KEY, next ? 'on' : 'off');
    } catch {
      // Storage is blocked or full: the choice lasts for this visit.
    }
  }

  return { enabled, setEnabled: change };
}
