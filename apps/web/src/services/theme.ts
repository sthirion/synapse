/** Must match `public/theme-init.js`, which runs before first paint (a unit test checks it). */
export const THEME_STORAGE_KEY = 'synapse.theme';
export const THEME_ATTRIBUTE = 'data-theme';

export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

export function isTheme(value: unknown): value is Theme {
  return THEMES.some((theme) => theme === value);
}

export function nextTheme(theme: Theme): Theme {
  const index = THEMES.indexOf(theme);
  return THEMES[(index + 1) % THEMES.length] ?? 'system';
}

/** The saved theme; System for a missing or invalid value and when storage throws. */
export function readStoredTheme(): Theme {
  try {
    const stored = globalThis.localStorage.getItem(THEME_STORAGE_KEY);
    return isTheme(stored) ? stored : 'system';
  } catch {
    return 'system';
  }
}

/** Returns false when the choice could not be saved (storage blocked). */
export function writeStoredTheme(theme: Theme): boolean {
  try {
    globalThis.localStorage.setItem(THEME_STORAGE_KEY, theme);
    return true;
  } catch {
    return false;
  }
}

/** System sets no attribute: `theme.css` follows `prefers-color-scheme` for it. */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  if (theme === 'system') {
    root.removeAttribute(THEME_ATTRIBUTE);
  } else {
    root.setAttribute(THEME_ATTRIBUTE, theme);
  }
}
