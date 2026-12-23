import { describe, expect, it } from 'vitest';
import { ConfigIssue } from './config-issue.js';

describe('ConfigIssue', () => {
  it('accepts a path and a code', () => {
    const issue = { path: 'title', code: 'x' };
    expect(ConfigIssue.parse(issue)).toEqual(issue);
  });

  it('accepts an empty path', () => {
    expect(ConfigIssue.safeParse({ path: '', code: 'x' }).success).toBe(true);
  });

  it.each([
    ['an extra key', { path: 'title', code: 'x', message: 'm' }],
    ['an empty code', { path: 'title', code: '' }],
    ['a missing path', { code: 'x' }],
  ])('refuses %s', (_name, value) => {
    expect(ConfigIssue.safeParse(value).success).toBe(false);
  });
});
