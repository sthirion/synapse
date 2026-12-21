import { describe, expect, it } from 'vitest';
import { ApiError } from '@synapse/shared';
import {
  OTHER_EMAIL,
  OTHER_PASSWORD,
  TEST_EMAIL,
  TEST_NAME,
  TEST_PASSWORD,
  UPDATE_USER_PATH,
  adaWithSession as adaWithSessionIn,
  meUserOf,
  trackHarnesses,
  withCookie,
  type AuthHarness,
} from './test-support.js';

const UNKNOWN_KEY = 'secretFieldNameXyz';

// AC-016: no address in any log line or body of any test here.
const track = trackHarnesses([TEST_EMAIL, OTHER_EMAIL, TEST_PASSWORD, OTHER_PASSWORD, UNKNOWN_KEY]);

const adaWithSession = () => adaWithSessionIn(track);

const rename = (h: AuthHarness, cookie: string, body: unknown) =>
  h.post(UPDATE_USER_PATH, body, withCookie(cookie));

const meBody = meUserOf;

describe('POST /api/auth/update-user changes the display name (AC-004)', () => {
  it('with a padded name returns 200 {} and GET /api/me shows the trimmed name', async () => {
    // Given
    const { h, cookie } = await adaWithSession();

    // When
    const response = await rename(h, cookie, { name: '  Grace  ' });

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    expect((await meBody(h, cookie)).displayName).toBe('Grace');
  });

  it('keeps the email and emailVerified of the account', async () => {
    // Given
    const { h, cookie } = await adaWithSession();

    // When
    await rename(h, cookie, { name: 'Grace' });

    // Then
    expect(await meBody(h, cookie)).toMatchObject({ email: TEST_EMAIL, emailVerified: true });
  });

  it('with exactly 50 code points (100 UTF-16 units) is accepted', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    const name = '\u{1F600}'.repeat(50);

    // When
    const response = await rename(h, cookie, { name });

    // Then
    expect(response.status).toBe(200);
    expect((await meBody(h, cookie)).displayName).toBe(name);
  });

  it('changes only the caller\u2019s account', async () => {
    // Given
    const { h, cookie } = await adaWithSession();
    await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Hopper');

    // When
    await rename(h, cookie, { name: 'Grace' });

    // Then
    const names = h.queryAll<{ email: string; display_name: string }>(
      'SELECT email, display_name FROM users ORDER BY email',
    );
    expect(names.map((row) => row.display_name)).toEqual(['Grace', 'Hopper']);
  });

  it.each<[string, unknown]>([
    ['an email', { name: 'Grace', email: OTHER_EMAIL }],
    ['an image', { name: 'Grace', image: 'https://example.com/a.png' }],
    ['emailVerified', { name: 'Grace', emailVerified: false }],
    ['an id', { name: 'Grace', id: 'someone-else' }],
    ['a displayName', { name: 'Grace', displayName: 'Other' }],
    ['an unknown key', { name: 'Grace', [UNKNOWN_KEY]: 1 }],
    ['no name', { email: OTHER_EMAIL }],
    ['an empty object', {}],
    ['an empty name', { name: '' }],
    ['a blank name', { name: '   ' }],
    ['51 code points', { name: '\u{1F600}'.repeat(51) }],
    ['a control character', { name: 'Gr\u0007ace' }],
    ['a newline', { name: 'Gr\nace' }],
    ['a number', { name: 42 }],
    ['null', { name: null }],
    ['an array', { name: ['Grace'] }],
  ])('with %s returns 400 validation_failed and keeps the old name', async (_name, body) => {
    // Given
    const { h, cookie } = await adaWithSession();
    const calls = h.libraryCalls;

    // When
    const response = await rename(h, cookie, body);

    // Then
    expect(response.status).toBe(400);
    expect(ApiError.parse(await response.json()).error.code).toBe('validation_failed');
    expect(h.libraryCalls).toBe(calls);
    expect(await meBody(h, cookie)).toMatchObject({ displayName: TEST_NAME, email: TEST_EMAIL });
  });

  it('with an extra field says "Unrecognized field." and echoes no key name', async () => {
    // Given
    const { h, cookie } = await adaWithSession();

    // When
    const response = await rename(h, cookie, { name: 'Grace', [UNKNOWN_KEY]: 1, image: 'x' });

    // Then
    const text = await response.text();
    expect(text).not.toContain(UNKNOWN_KEY);
    expect(text).not.toContain('image');
    expect(ApiError.parse(JSON.parse(text)).error.details).toEqual([
      { path: '', message: 'Unrecognized field.' },
    ]);
  });

  it('with a body that is not JSON returns 400 validation_failed', async () => {
    // Given
    const { h, cookie } = await adaWithSession();

    // When
    const response = await rename(h, cookie, '{"name": ');

    // Then
    expect(response.status).toBe(400);
    expect(ApiError.parse(await response.json()).error.code).toBe('validation_failed');
  });
});
