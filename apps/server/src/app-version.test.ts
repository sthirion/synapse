import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getAppVersion, parseAppVersion } from './app-version.js';

describe('parseAppVersion', () => {
  it('returns a MAJOR.MINOR.PATCH version', () => {
    expect(parseAppVersion('{"version":"1.2.3"}')).toBe('1.2.3');
  });

  it.each(['{}', '{"version":1}', '{"version":"1.2"}', '{"version":"1.2.3-beta"}', 'null'])(
    'throws for %s',
    (text) => {
      expect(() => parseAppVersion(text)).toThrow();
    },
  );
});

describe('getAppVersion', () => {
  it('returns the version of apps/server/package.json', () => {
    const packageJson = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    expect(getAppVersion()).toBe(packageJson.version);
  });

  it('returns the same value on repeated calls', () => {
    expect(getAppVersion()).toBe(getAppVersion());
  });
});
