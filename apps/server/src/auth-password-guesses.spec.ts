import { describe, expect, it } from 'vitest';
import { ApiError } from '@synapse/shared';
import { SIGN_IN_MAX_FAILURES } from './auth/limits.js';
import {
  CHANGE_PASSWORD_PATH,
  TEST_EMAIL,
  TEST_PASSWORD,
  createAuthHarness,
  sessionCookiePair,
  trackHarnesses,
} from './test-support.js';

const track = trackHarnesses([TEST_PASSWORD]);
const WRONG = 'not-the-password-of-ada';
const NEXT = 'another long passphrase of ada';

const codeOf = async (response: Response) => ApiError.parse(await response.json()).error.code;

describe('guessing the password on the confirm step', () => {
  it('locks the address like sign-in does: the right password is then refused too', async () => {
    // Given
    const h = track(createAuthHarness({ limits: 'on' }));
    await h.signUp();
    for (let attempt = 0; attempt < SIGN_IN_MAX_FAILURES; attempt += 1) {
      expect((await h.confirmEmail(TEST_EMAIL, WRONG)).status).toBe(401);
    }

    // When
    const response = await h.confirmEmail(TEST_EMAIL);

    // Then
    expect(response.status).toBe(401);
    expect(await codeOf(response)).toBe('invalid_credentials');
    expect(response.headers.getSetCookie()).toEqual([]);
  });
});

describe('guessing the current password with a session', () => {
  const change = (currentPassword: string) => ({
    currentPassword,
    newPassword: NEXT,
    revokeOtherSessions: true,
  });

  it('locks the account after the allowed wrong tries, also for the right password', async () => {
    // Given
    const h = track(createAuthHarness({ limits: 'on' }));
    const cookie = sessionCookiePair(await h.createVerifiedUser()) ?? '';
    const post = (password: string, ip: number) =>
      h.post(CHANGE_PASSWORD_PATH, change(password), {
        headers: { Cookie: cookie, 'X-Forwarded-For': `203.0.113.${ip}` },
      });
    for (let attempt = 0; attempt < SIGN_IN_MAX_FAILURES; attempt += 1) {
      expect((await post(WRONG, attempt)).status).toBe(400);
    }

    // When
    const response = await post(TEST_PASSWORD, 200);

    // Then
    expect(response.status).toBe(400);
    expect(await codeOf(response)).toBe('invalid_current_password');
    expect((await h.signIn(TEST_EMAIL, TEST_PASSWORD)).status).toBe(200);
  });
});
