import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'theme.css'), 'utf8');

const TEXT_MINIMUM = 4.5;
const NON_TEXT_MINIMUM = 3;

type Tokens = Readonly<Record<string, string>>;

function tokensOf(selector: string): Tokens {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const block = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1];
  if (block === undefined) throw new Error(`No block for ${selector} in theme.css`);
  const tokens: Record<string, string> = {};
  for (const match of block.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    tokens[match[1] as string] = (match[2] as string).trim();
  }
  return tokens;
}

function channel(value: number): number {
  const scaled = value / 255;
  return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`Not a 6-digit hex colour: ${hex}`);
  const [red, green, blue] = [1, 3, 5].map((start) =>
    channel(parseInt(hex.slice(start, start + 2), 16)),
  );
  return 0.2126 * (red as number) + 0.7152 * (green as number) + 0.0722 * (blue as number);
}

function contrastRatio(first: string, second: string): number {
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return ((lighter as number) + 0.05) / ((darker as number) + 0.05);
}

const THEMES: readonly (readonly [string, Tokens])[] = [
  ['light', tokensOf(':root')],
  ['dark (data-theme)', tokensOf(":root[data-theme='dark']")],
  ['dark (system scheme)', tokensOf(":root:not([data-theme='light'])")],
];

// [foreground token, background token, minimum]
const PAIRS: readonly (readonly [string, string, number])[] = [
  ['--color-text', '--color-background', TEXT_MINIMUM],
  ['--color-primary-text', '--color-primary', TEXT_MINIMUM],
  ['--color-primary', '--color-background', TEXT_MINIMUM],
  ['--color-error', '--color-background', TEXT_MINIMUM],
  ['--color-danger-text', '--color-danger', TEXT_MINIMUM],
  ['--color-danger', '--color-background', NON_TEXT_MINIMUM],
  ['--color-border', '--color-background', NON_TEXT_MINIMUM],
  ['--color-focus', '--color-background', NON_TEXT_MINIMUM],
  ['--color-text', '--color-surface', TEXT_MINIMUM],
  ['--color-muted', '--color-surface', TEXT_MINIMUM],
  ['--color-muted', '--color-background', TEXT_MINIMUM],
  ['--color-primary', '--color-surface', TEXT_MINIMUM],
  ['--color-primary', '--color-tint', TEXT_MINIMUM],
  ['--color-error', '--color-surface', TEXT_MINIMUM],
  ['--color-success', '--color-background', NON_TEXT_MINIMUM],
  ['--color-border', '--color-surface', NON_TEXT_MINIMUM],
  ['--color-focus', '--color-surface', NON_TEXT_MINIMUM],
  ['--color-live-text', '--color-live', TEXT_MINIMUM],
  ['--color-text', '--color-sheet', TEXT_MINIMUM],
  ['--color-muted', '--color-sheet', TEXT_MINIMUM],
  ['--color-error', '--color-sheet', TEXT_MINIMUM],
  ['--color-primary', '--color-sheet', TEXT_MINIMUM],
  ['--color-text', '--color-tint', TEXT_MINIMUM],
];

describe('contrastRatio', () => {
  it('is 21 for black on white and 1 for identical colours', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#777777')).toBeCloseTo(1, 5);
  });

  it('detects a pair below 4.5:1', () => {
    expect(contrastRatio('#999999', '#ffffff')).toBeLessThan(TEXT_MINIMUM);
  });
});

describe('theme.css tokens', () => {
  describe.each(THEMES)('%s theme', (themeName, tokens) => {
    it.each(PAIRS)('%s on %s is at least %d:1', (foreground, background, minimum) => {
      const ratio = contrastRatio(tokens[foreground] as string, tokens[background] as string);

      expect(
        ratio,
        `${foreground} on ${background} in the ${themeName} theme is ${ratio.toFixed(2)}:1, needs ${minimum}:1`,
      ).toBeGreaterThanOrEqual(minimum);
    });
  });

  it('keeps the system-dark block equal to the explicit dark block', () => {
    const [, explicitDark] = THEMES[1] as readonly [string, Tokens];
    const [, systemDark] = THEMES[2] as readonly [string, Tokens];

    expect(systemDark).toEqual(explicitDark);
  });

  it('declares the colour tokens in every theme', () => {
    for (const [, tokens] of THEMES) {
      for (const [foreground, background] of PAIRS) {
        expect(tokens[foreground]).toBeDefined();
        expect(tokens[background]).toBeDefined();
      }
    }
  });
});
