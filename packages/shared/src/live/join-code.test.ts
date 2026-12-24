import { describe, expect, it } from 'vitest';
import { joinCodeSchema } from './join-code.js';

describe('joinCodeSchema', () => {
  it.each([
    ['482 913', '482913'],
    [' 482913 ', '482913'],
    ['004213', '004213'],
  ])('reads "%s" as %s', (input, code) => {
    expect(joinCodeSchema.parse(input)).toBe(code);
  });

  it.each([
    ['5 digits', '48291'],
    ['7 digits', '4829133'],
    ['letters', 'abcdef'],
    ['a hyphen', '482-913'],
    ['full-width digits', '４８２９１３'],
    ['Arabic-Indic digits', '٤٨٢٩١٣'],
    ['an empty string', ''],
    ['a number', 482913],
  ])('refuses %s', (_name, input) => {
    expect(joinCodeSchema.safeParse(input).success).toBe(false);
  });
});
