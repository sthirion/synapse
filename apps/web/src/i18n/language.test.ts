import { describe, expect, it } from 'vitest';
import { resolveLanguage } from './language';

describe('resolveLanguage', () => {
  it.each([[['fr-BE', 'nl']], [['de']], [[]], [['']]])('falls back to en for %j', (languages) => {
    expect(resolveLanguage(languages)).toBe('en');
  });

  it.each([[['en-GB']], [['en-US', 'fr']], [['EN']], [['fr', 'en-US']]])(
    'resolves %j to en',
    (languages) => {
      expect(resolveLanguage(languages)).toBe('en');
    },
  );

  it('falls back to en without throwing when the browser reports no languages', () => {
    expect(resolveLanguage(undefined)).toBe('en');
    expect(resolveLanguage(null)).toBe('en');
  });
});

describe('document language', () => {
  it('sets <html lang="en"> when the i18n setup loads', () => {
    expect(document.documentElement.lang).toBe('en');
  });
});
