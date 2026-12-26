import { describe, expect, it } from 'vitest';
import { getVersionEntry, moveUnreleased } from './changelog.mjs';
import { changelog } from './test-repository.js';

describe('getVersionEntry', () => {
  it('returns the lines below the version heading, up to the next section', () => {
    const text = '## 1.1.0 - 2027-01-02\n\n### Added\n\n- A\n\n## 1.0.0\n\n- B\n';

    expect(getVersionEntry(text, '1.1.0')).toBe('### Added\n\n- A');
    expect(getVersionEntry(text, '1.0.0')).toBe('- B');
  });

  it('does not take the entry of a version that starts with the same text', () => {
    expect(getVersionEntry('## 1.0.10 - 2027-01-02\n\n- A\n', '1.0.1')).toBeNull();
  });

  it.each([
    ['no heading for the version', '## Unreleased\n\n- A\n'],
    ['an empty entry', '## 1.0.0 - 2027-01-02\n\n## 0.9.0\n\n- B\n'],
    ['only a sub-heading', '## 1.0.0\n\n### Added\n'],
  ])('returns null for %s', (_case, text) => {
    expect(getVersionEntry(text, '1.0.0')).toBeNull();
  });
});

describe('moveUnreleased', () => {
  it('moves the lines to a dated entry and leaves "Unreleased" empty', () => {
    const moved = moveUnreleased(changelog('1.2.3'), '1.3.0', '2027-01-15');

    expect(moved).toBe(
      '# Changelog\n\n## Unreleased\n\n## 1.3.0 - 2027-01-15\n\n- Quiz slides\n\n' +
        '## 1.2.3 - 2027-01-01\n\n- Earlier work\n',
    );
  });

  it('keeps CRLF line endings', () => {
    const moved = moveUnreleased(
      changelog('1.2.3').replaceAll('\n', '\r\n'),
      '1.3.0',
      '2027-01-15',
    );

    expect(moved).toContain('## Unreleased\r\n\r\n## 1.3.0 - 2027-01-15\r\n\r\n- Quiz slides\r\n');
    expect(moved.replaceAll('\r\n', '')).not.toContain('\n');
  });

  it('works when "Unreleased" is the only section', () => {
    expect(moveUnreleased('## Unreleased\n- A', '1.0.0', '2027-01-15')).toBe(
      '## Unreleased\n\n## 1.0.0 - 2027-01-15\n\n- A\n',
    );
  });

  it.each([
    ['there is no "Unreleased" heading', '## 1.2.3\n\n- A\n', 'has no "## Unreleased" heading'],
    ['"Unreleased" has only blank lines', changelog('1.2.3', ['', '  ']), 'is empty'],
    ['"Unreleased" has only sub-headings', changelog('1.2.3', ['### Added']), 'is empty'],
    ['the new version has an entry', changelog('1.3.0'), 'already has an entry for 1.3.0'],
  ])('refuses when %s', (_case, text, reason) => {
    expect(() => moveUnreleased(text, '1.3.0', '2027-01-15')).toThrow(reason);
  });
});
