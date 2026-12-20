import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  THEME_STORAGE_KEY,
  applyTheme,
  isTheme,
  nextTheme,
  readStoredTheme,
  writeStoredTheme,
} from './theme';

const BLOCKED_STORAGE = {
  getItem: () => {
    throw new Error('blocked');
  },
  setItem: () => {
    throw new Error('blocked');
  },
};

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

describe('nextTheme', () => {
  it('cycles system, light, dark and back to system', () => {
    expect(nextTheme('system')).toBe('light');
    expect(nextTheme('light')).toBe('dark');
    expect(nextTheme('dark')).toBe('system');
  });
});

describe('isTheme', () => {
  it.each(['system', 'light', 'dark'])('accepts %s', (value) => {
    expect(isTheme(value)).toBe(true);
  });

  it.each(['blue', '', 'Dark', null, undefined, 1])('rejects %s', (value) => {
    expect(isTheme(value)).toBe(false);
  });
});

describe('readStoredTheme', () => {
  it.each(['system', 'light', 'dark'] as const)('returns the saved %s', (theme) => {
    localStorage.setItem(THEME_STORAGE_KEY, theme);

    expect(readStoredTheme()).toBe(theme);
  });

  it('returns system when nothing is saved', () => {
    expect(readStoredTheme()).toBe('system');
  });

  it.each(['blue', ''])('returns system for the invalid saved value "%s"', (value) => {
    localStorage.setItem(THEME_STORAGE_KEY, value);

    expect(readStoredTheme()).toBe('system');
  });

  it('returns system without throwing when storage is blocked', () => {
    vi.stubGlobal('localStorage', BLOCKED_STORAGE);

    expect(readStoredTheme()).toBe('system');
  });
});

describe('writeStoredTheme', () => {
  it('saves the theme under the synapse.theme key', () => {
    const saved = writeStoredTheme('dark');

    expect(saved).toBe(true);
    expect(localStorage.getItem('synapse.theme')).toBe('dark');
  });

  it('reports false without throwing when storage is blocked', () => {
    vi.stubGlobal('localStorage', BLOCKED_STORAGE);

    expect(writeStoredTheme('dark')).toBe(false);
  });
});

describe('applyTheme', () => {
  it.each(['light', 'dark'] as const)('sets data-theme to %s', (theme) => {
    applyTheme(theme);

    expect(document.documentElement).toHaveAttribute('data-theme', theme);
  });

  it('removes data-theme for system', () => {
    document.documentElement.setAttribute('data-theme', 'dark');

    applyTheme('system');

    expect(document.documentElement).not.toHaveAttribute('data-theme');
  });
});
