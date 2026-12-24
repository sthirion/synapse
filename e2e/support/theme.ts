import type { Page } from '@playwright/test';

export const THEME_KEY = 'synapse.theme';

export const DARK_BACKGROUND = 'rgb(18, 18, 18)';
export const LIGHT_BACKGROUND = 'rgb(255, 255, 255)';

export interface ThemeState {
  readonly name: string;
  /** Value saved under `synapse.theme`; absent means no saved choice (System). */
  readonly saved?: 'light' | 'dark';
  readonly scheme: 'light' | 'dark';
}

/** The four states AC-5 names: explicit Light, explicit Dark, System with each colour scheme. */
export const THEME_STATES: readonly ThemeState[] = [
  { name: 'explicit Light', saved: 'light', scheme: 'dark' },
  { name: 'explicit Dark', saved: 'dark', scheme: 'light' },
  { name: 'System with a light scheme', scheme: 'light' },
  { name: 'System with a dark scheme', scheme: 'dark' },
];

/** Saves a raw value under the theme key before any page script runs. */
export async function saveRawTheme(page: Page, value: string): Promise<void> {
  await page.addInitScript(
    ([key, stored]) => {
      // Only seed once, so a reload keeps whatever the visitor chose afterwards.
      if (!globalThis.sessionStorage.getItem('e2e-seeded')) {
        globalThis.localStorage.setItem(key, stored);
        globalThis.sessionStorage.setItem('e2e-seeded', '1');
      }
    },
    [THEME_KEY, value],
  );
}

export async function applyThemeState(page: Page, state: ThemeState): Promise<void> {
  await page.emulateMedia({ colorScheme: state.scheme });
  if (state.saved) await saveRawTheme(page, state.saved);
}

export async function savedTheme(page: Page): Promise<string | null> {
  return page.evaluate((key) => globalThis.localStorage.getItem(key), THEME_KEY);
}

/**
 * Switches an already open tab to another theme state: the next navigation or reload shows it.
 * `applyThemeState` only seeds the first page of a tab.
 */
export async function switchThemeState(page: Page, state: ThemeState): Promise<void> {
  await page.emulateMedia({ colorScheme: state.scheme });
  await page.evaluate(
    ([key, saved]) => {
      if (saved) globalThis.localStorage.setItem(key, saved);
      else globalThis.localStorage.removeItem(key);
    },
    [THEME_KEY, state.saved ?? ''] as const,
  );
}
