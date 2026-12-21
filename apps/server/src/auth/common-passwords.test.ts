import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COMMON_PASSWORDS_URL } from './password-policy.js';

const lines = readFileSync(COMMON_PASSWORDS_URL, 'utf8').split(/\r?\n/);
const header = lines.filter((line) => line.startsWith('#'));
const entries = lines.filter((line) => line !== '' && !line.startsWith('#'));

describe('common-passwords.txt', () => {
  it('starts with comment lines only, before any entry', () => {
    const firstEntry = lines.findIndex((line) => line !== '' && !line.startsWith('#'));
    expect(lines.slice(0, firstEntry).every((line) => line === '' || line.startsWith('#'))).toBe(
      true,
    );
    expect(lines[0]?.startsWith('#')).toBe(true);
  });

  it('names the source URL, the licence and the filter rule in the header', () => {
    const text = header.join('\n');
    expect(text).toMatch(/https:\/\/github\.com\/danielmiessler\/SecLists\//);
    expect(text).toMatch(/Licence: MIT/);
    expect(text).toMatch(/Filter rule: .*15 or more code points/);
  });

  it('holds a real list, not a stub', () => {
    expect(entries.length).toBeGreaterThan(5000);
  });

  it('has only entries of 15 or more code points', () => {
    const tooShort = entries.filter((entry) => [...entry].length < 15);
    expect(tooShort).toEqual([]);
  });

  it('has no entry with leading or trailing whitespace', () => {
    expect(entries.filter((entry) => entry !== entry.trim())).toEqual([]);
  });
});
