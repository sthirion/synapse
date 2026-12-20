import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { THEME_ATTRIBUTE, THEME_STORAGE_KEY, THEMES } from './services/theme';

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scriptSource = readFileSync(resolve(webRoot, 'public/theme-init.js'), 'utf8');
const indexHtml = readFileSync(resolve(webRoot, 'index.html'), 'utf8');

function runThemeInit() {
  new Function(scriptSource)();
}

function reset() {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
}

beforeEach(reset);
afterEach(() => {
  vi.unstubAllGlobals();
  reset();
});

describe('theme-init.js', () => {
  it.each(['light', 'dark'])('sets data-theme for the saved %s theme', (theme) => {
    localStorage.setItem('synapse.theme', theme);

    runThemeInit();

    expect(document.documentElement).toHaveAttribute('data-theme', theme);
  });

  it.each([['system'], ['blue'], [''], [null]])('sets nothing for the saved value %j', (value) => {
    if (value !== null) localStorage.setItem('synapse.theme', value);

    runThemeInit();

    expect(document.documentElement).not.toHaveAttribute('data-theme');
  });

  it('sets nothing and throws nothing when storage is blocked', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });

    expect(runThemeInit).not.toThrow();
    expect(document.documentElement).not.toHaveAttribute('data-theme');
  });

  it('uses the same key, attribute and values as the TypeScript constants', () => {
    expect(scriptSource).toContain(`'${THEME_STORAGE_KEY}'`);
    expect(scriptSource).toContain(`'${THEME_ATTRIBUTE}'`);
    for (const theme of THEMES.filter((value) => value !== 'system')) {
      expect(scriptSource).toContain(`'${theme}'`);
    }
  });
});

describe('index.html', () => {
  it('loads /theme-init.js as a blocking classic script inside head', () => {
    const head = /<head>([\s\S]*)<\/head>/.exec(indexHtml)?.[1] ?? '';

    expect(head).toContain('<script src="/theme-init.js"></script>');
  });

  it('keeps the static lang="en" and the title before JavaScript runs', () => {
    expect(indexHtml).toContain('<html lang="en">');
    expect(indexHtml).toContain('<title>Synapse</title>');
  });
});
