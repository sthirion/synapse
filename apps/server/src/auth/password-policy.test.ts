import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';
import type { HibpClient } from './hibp-client.js';
import {
  COMMON_PASSWORDS_URL,
  createConfiguredPasswordPolicy,
  createPasswordPolicy,
  loadCommonPasswords,
  passwordCore,
  passwordKey,
} from './password-policy.js';

const COMMON_ENTRY = 'iloveyouforevermore';
const CLEAN = 'quiet-harbour-Tz58-lantern';

function policyWith(isBreached: HibpClient['isBreached'] = () => Promise.resolve(false)) {
  const hibp = { isBreached: vi.fn(isBreached) };
  const policy = createPasswordPolicy({
    commonPasswords: [COMMON_ENTRY, 'Sunshine Girl Forever1', 'qwertyuiopasdfgh2020'],
    hibp,
  });
  return { policy, hibp };
}

describe('passwordKey and passwordCore', () => {
  it.each([
    ['Hello World', 'helloworld', 'helloworld'],
    ['  A\tB\nC  ', 'abc', 'abc'],
    ['ABC2024!!', 'abc2024!!', 'abc'],
    ['abc 2024 !!', 'abc2024!!', 'abc'],
    ['\uFF21\uFF22\uFF23-12', 'abc-12', 'abc'],
    ['12345 6789', '123456789', ''],
    ['!!!', '!!!', ''],
    ['a1b2', 'a1b2', 'a1b'],
    ['', '', ''],
  ])('%j -> key %j, core %j', (input, key, core) => {
    expect(passwordKey(input)).toBe(key);
    expect(passwordCore(input)).toBe(core);
  });
});

describe('PasswordPolicy length', () => {
  it.each([
    ['empty', '', 'too_short'],
    ['14 ASCII', 'x'.repeat(14), 'too_short'],
    ['14 emoji', '😀'.repeat(14), 'too_short'],
    ['13 letters and a composing pair (14 after NFKC)', `${'x'.repeat(13)}e\u0301`, 'too_short'],
    [
      '12 letters and a non-composing pair (14 code points, 13 graphemes)',
      `${'x'.repeat(12)}q\u0301`,
      'too_short',
    ],
    ['129 ASCII', 'x'.repeat(129), 'too_long'],
    ['129 emoji', '😀'.repeat(129), 'too_long'],
    ['65 ligatures (130 after NFKC)', '\uFB01'.repeat(65), 'too_long'],
    ['5 ffi ligatures plus 0 (15 after NFKC expansion)', '\uFB03'.repeat(5), undefined],
  ])('%s -> %s', async (_name, password, expected) => {
    const { policy } = policyWith();
    expect(await policy.check(password)).toBe(expected);
  });

  it.each([
    ['15 ASCII', 'quiet-harbour-Tz58'.slice(0, 15)],
    ['15 emoji (30 UTF-16 units)', '😀'.repeat(15)],
    ['128 emoji (256 UTF-16 units)', '😀'.repeat(128)],
    ['128 ASCII', `${'q'.repeat(127)}!`],
    [
      '13 letters and a non-composing pair (15 code points, 14 graphemes)',
      `${'x'.repeat(13)}q\u0301`,
    ],
  ])('accepts %s', async (_name, password) => {
    const { policy } = policyWith();
    expect(await policy.check(password)).toBeUndefined();
  });

  it('makes no HIBP call for a length rejection', async () => {
    const { policy, hibp } = policyWith();
    await policy.check('short');
    await policy.check('x'.repeat(129));
    expect(hibp.isBreached).not.toHaveBeenCalled();
  });
});

describe('PasswordPolicy common list', () => {
  it.each([
    ['the entry', COMMON_ENTRY],
    ['the entry in upper case', COMMON_ENTRY.toUpperCase()],
    ['the entry with spaces inserted', 'i love you forever more'],
    ['the entry with a year and symbols', `${COMMON_ENTRY}2024!!`],
    ['the entry upper case with a trailing year', `${COMMON_ENTRY.toUpperCase()}2024!!`],
    ['an entry that itself ends in a digit, bare', 'Sunshine Girl Forever'],
    ['an entry with its digits changed', 'sunshinegirlforever99'],
    ['a full-width form of the entry', 'ｉｌｏｖｅｙｏｕｆｏｒｅｖｅｒｍｏｒｅ'],
  ])('rejects %s as common', async (_name, password) => {
    const { policy } = policyWith();
    expect(await policy.check(password)).toBe('common');
  });

  it('accepts a password that only contains an entry', async () => {
    const { policy } = policyWith();
    expect(await policy.check(`my-${COMMON_ENTRY}-is-here`)).toBeUndefined();
  });

  it('never matches an empty core', async () => {
    const { policy } = createPolicyWithEntries(['1234567890123456']);
    expect(await policy.check('9999999999999999')).toBeUndefined();
  });

  it('still matches a numeric entry by key', async () => {
    const { policy } = createPolicyWithEntries(['1234567890123456']);
    expect(await policy.check('1234 5678 9012 3456')).toBe('common');
  });

  it('makes no HIBP call for a common password', async () => {
    const { policy, hibp } = policyWith();
    await policy.check(COMMON_ENTRY);
    expect(hibp.isBreached).not.toHaveBeenCalled();
  });

  it('returns too_short before common', async () => {
    const policy = createPasswordPolicy({ commonPasswords: ['short'] });
    expect(await policy.check('short')).toBe('too_short');
  });
});

function createPolicyWithEntries(entries: string[]) {
  const hibp = { isBreached: vi.fn(() => Promise.resolve(false)) };
  return { policy: createPasswordPolicy({ commonPasswords: entries, hibp }), hibp };
}

describe('PasswordPolicy context words', () => {
  const context = { email: 'ada.lovelace@example.com', displayName: 'Ada Lovelace' };

  it.each([
    ['display name with a year', 'Ada Lovelace 1815!!!'],
    ['the email in upper case', 'ADA.LOVELACE@EXAMPLE.COM'],
    ['the email local part with digits and symbols', 'ada.lovelace-1815!!!!'],
    ['the display name with spaces', 'a d a l o v e l a c e 2 0 2 6'],
  ])('rejects %s', async (_name, password) => {
    const { policy } = policyWith();
    expect(await policy.check(password, context)).toBe('common');
  });

  it.each(['Synapse 2026 !!!!!!', 'synapse         ', 'SYNAPSE-1234567-2026!'])(
    'rejects the product word without any context: %j',
    async (password) => {
      const { policy } = policyWith();
      expect(await policy.check(password)).toBe('common');
    },
  );

  it('does not use the account words when no context is given', async () => {
    const { policy } = policyWith();
    expect(await policy.check('Ada Lovelace 1815!!!')).toBeUndefined();
  });

  it('accepts a password that contains a context word without equalling it', async () => {
    const { policy } = policyWith();
    expect(await policy.check('synapse rocks on stage', context)).toBeUndefined();
  });

  it('adds only the key of a context word whose core is empty', async () => {
    const { policy } = policyWith();
    const withDigitsName = { email: 'x@example.com', displayName: '007' };
    expect(await policy.check('9999999999999999', withDigitsName)).toBeUndefined();
  });

  it('ignores an email without an @ for the local part', async () => {
    const { policy } = policyWith();
    const email = 'longlocalpartname';
    expect(await policy.check('longlocalpartnam', { email })).toBeUndefined();
    expect(await policy.check('longlocalpartname', { email })).toBe('common');
  });

  it('uses the text before the last @ as the local part', async () => {
    const { policy } = policyWith();
    expect(await policy.check('a@b-and-more1234', { email: 'a@b-and-more1234@example.com' })).toBe(
      'common',
    );
  });
});

describe('PasswordPolicy breach step', () => {
  it('makes exactly one HIBP call with the NFKC form for a clean password', async () => {
    const { policy, hibp } = policyWith();
    const password = `${CLEAN}\uFB01`;

    const result = await policy.check(password);

    expect(result).toBeUndefined();
    expect(hibp.isBreached).toHaveBeenCalledTimes(1);
    expect(hibp.isBreached).toHaveBeenCalledWith(password.normalize('NFKC'));
  });

  it('returns breached when HIBP reports a hit', async () => {
    const { policy } = policyWith(() => Promise.resolve(true));
    expect(await policy.check(CLEAN)).toBe('breached');
  });

  it('makes no call when HIBP is disabled', async () => {
    const policy = createPasswordPolicy({ commonPasswords: [COMMON_ENTRY] });
    expect(await policy.check(CLEAN)).toBeUndefined();
  });
});

describe('loadCommonPasswords', () => {
  it('reads the bundled list without comments or empty lines', () => {
    const entries = loadCommonPasswords();
    expect(entries.length).toBeGreaterThan(1000);
    expect(entries.every((entry) => entry !== '' && !entry.startsWith('#'))).toBe(true);
  });

  it('throws when the file is missing', () => {
    expect(() =>
      loadCommonPasswords(new URL('./missing-list.txt', COMMON_PASSWORDS_URL)),
    ).toThrow();
  });

  it('rejects the bundled entries, with a trailing year, as common', async () => {
    const entries = loadCommonPasswords();
    const policy = createPasswordPolicy({ commonPasswords: entries });
    const [first = ''] = entries;
    expect(await policy.check(`${first.toUpperCase()}2024!!`)).toBe('common');
  });
});

describe('createConfiguredPasswordPolicy', () => {
  const logger = createLogger({ level: 'debug', write: () => undefined });
  const configFor = (hibp: 'true' | 'false') =>
    loadConfig({ NODE_ENV: 'test', HIBP_ENABLED: hibp, AUTH_SECRET: 'x'.repeat(40) });

  it('calls the injected fetch once for a clean password when HIBP is enabled', async () => {
    const fetchStub = vi.fn(() => Promise.resolve(new Response('', { status: 200 })));
    const policy = createConfiguredPasswordPolicy({
      config: configFor('true'),
      logger,
      commonPasswords: [],
      fetch: fetchStub as unknown as typeof fetch,
    });

    expect(await policy.check(CLEAN)).toBeUndefined();

    const sha = createHash('sha1').update(CLEAN, 'utf8').digest('hex').toUpperCase();
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(fetchStub.mock.calls[0]?.[0]).toBe(
      `https://api.pwnedpasswords.com/range/${sha.slice(0, 5)}`,
    );
  });

  it('never calls fetch when HIBP is disabled', async () => {
    const fetchStub = vi.fn(() => Promise.resolve(new Response('', { status: 200 })));
    const policy = createConfiguredPasswordPolicy({
      config: configFor('false'),
      logger,
      commonPasswords: [],
      fetch: fetchStub as unknown as typeof fetch,
    });

    expect(await policy.check(CLEAN)).toBeUndefined();
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('passes the timeout to the client', async () => {
    vi.useFakeTimers();
    try {
      const fetchStub = vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      );
      const policy = createConfiguredPasswordPolicy({
        config: configFor('true'),
        logger,
        commonPasswords: [],
        fetch: fetchStub as unknown as typeof fetch,
        timeoutMs: 30,
      });

      const pending = policy.check(CLEAN);
      await vi.advanceTimersByTimeAsync(30);

      expect(await pending).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('loads the bundled list by default', async () => {
    const policy = createConfiguredPasswordPolicy({ config: configFor('false'), logger });
    const [first = ''] = loadCommonPasswords();
    expect(await policy.check(first)).toBe('common');
  });
});
