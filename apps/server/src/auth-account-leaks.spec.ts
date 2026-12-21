import { describe, expect, it } from 'vitest';
import { ApiError } from '@synapse/shared';
import {
  CHANGE_EMAIL_PATH,
  CHANGE_PASSWORD_PATH,
  DELETE_USER_PATH,
  NEW_EMAIL,
  NEW_PASSWORD,
  OTHER_EMAIL,
  OTHER_PASSWORD,
  TEST_EMAIL,
  TEST_PASSWORD,
  UPDATE_USER_PATH,
  WRONG_PASSWORD,
  changeEmailBody,
  changeEmailLinkOf,
  changePasswordBody,
  createAuthHarness,
  logEntries,
  requestChangeEmail,
  sessionCookiePair,
  settleMails,
  trackHarnesses,
  validAccountBody,
  waitForMails,
  withCookie,
} from './test-support.js';

const NEW_NAME = 'Grace Brewster Hopper';
const BOB_NAME = 'Bob-Distinct-Name';
const LIBRARY_CODES = ['INVALID_PASSWORD', 'UNAUTHORIZED', 'INVALID_TOKEN', 'USER_NOT_FOUND'];

// AC-016: the guard of every test here also covers the values below.
const track = trackHarnesses([
  TEST_EMAIL,
  OTHER_EMAIL,
  NEW_EMAIL,
  TEST_PASSWORD,
  WRONG_PASSWORD,
  NEW_PASSWORD,
  OTHER_PASSWORD,
  NEW_NAME,
  BOB_NAME,
]);

/** The cookie value in both its encoded and decoded forms, as it could appear in a log. */
const cookieValues = (cookie: string): string[] => {
  const value = cookie.slice(cookie.indexOf('=') + 1);
  return [value, decodeURIComponent(value), decodeURIComponent(value).split('.')[0] ?? ''];
};

describe('a full account flow leaves no secret in logs or bodies (AC-016)', () => {
  async function runFlow() {
    const h = track(createAuthHarness());
    const cookie = sessionCookiePair(await h.createVerifiedUser()) ?? '';
    await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, BOB_NAME);
    const secrets = [...cookieValues(cookie)];

    await h.post(CHANGE_PASSWORD_PATH, changePasswordBody(WRONG_PASSWORD), withCookie(cookie));
    const changed = await h.post(
      CHANGE_PASSWORD_PATH,
      changePasswordBody(TEST_PASSWORD, NEW_PASSWORD),
      withCookie(cookie),
    );
    const fresh = sessionCookiePair(changed) ?? '';
    secrets.push(...cookieValues(fresh));
    await h.post(UPDATE_USER_PATH, { name: NEW_NAME }, withCookie(fresh));
    await h.post(UPDATE_USER_PATH, { name: NEW_NAME, email: OTHER_EMAIL }, withCookie(fresh));
    await h.post(CHANGE_EMAIL_PATH, changeEmailBody(OTHER_EMAIL), withCookie(fresh));
    const { approve, verifyPath } = await requestChangeEmail(h, fresh);
    await h.get(approve.path);
    await waitForMails(h, NEW_EMAIL, 'change-email-verify', 1);
    const verify = changeEmailLinkOf(h, NEW_EMAIL, 'change-email-verify');
    await h.get(verifyPath());
    secrets.push(approve.token, verify.token, approve.url, verify.url);
    await h.post(DELETE_USER_PATH, { password: WRONG_PASSWORD }, withCookie(fresh));
    const deleted = await h.post(DELETE_USER_PATH, { password: NEW_PASSWORD }, withCookie(fresh));
    await settleMails();
    return { h, secrets, deleted };
  }

  it('logs no password, address, display name, change-email token or link, or session token', async () => {
    // Given
    const { h, secrets, deleted } = await runFlow();

    // When
    const text = h.lines.join('\n').toLowerCase();

    // Then
    expect(deleted.status).toBe(200);
    for (const secret of [
      TEST_EMAIL,
      OTHER_EMAIL,
      NEW_EMAIL,
      NEW_NAME,
      BOB_NAME,
      TEST_PASSWORD,
      WRONG_PASSWORD,
      NEW_PASSWORD,
      OTHER_PASSWORD,
      ...secrets,
    ]) {
      expect(text).not.toContain(secret.toLowerCase());
    }
  });

  it('puts no token, password, library code or other account data in any response body', async () => {
    // Given
    const { h, secrets } = await runFlow();

    // When
    const text = h.bodies.join('\n');

    // Then
    for (const secret of [
      ...secrets,
      TEST_PASSWORD,
      WRONG_PASSWORD,
      NEW_PASSWORD,
      OTHER_PASSWORD,
      NEW_NAME,
      BOB_NAME,
      ...LIBRARY_CODES,
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it('logs no auth_library_error and no library text for the refusals of the flow', async () => {
    // Given
    const { h } = await runFlow();

    // When
    const failures = logEntries(h, 'auth_library_error');
    const libraryText = logEntries(h, 'auth_library_log');

    // Then
    expect(failures).toEqual([]);
    expect(libraryText).toEqual([]);
  });

  it('answers each failure of the flow with an ApiError that holds only a code, a message and field paths', async () => {
    // Given
    const { h } = await runFlow();

    // When
    const errors = h.bodies
      .filter((body) => body.includes('"error"'))
      .map((body) => {
        const json: unknown = JSON.parse(body);
        ApiError.parse(json);
        return (json as { error: Record<string, unknown> }).error;
      });

    // Then
    expect(errors.length).toBeGreaterThan(0);
    for (const error of errors) {
      expect(Object.keys(error).sort()).toEqual(
        error['details'] ? ['code', 'details', 'message'] : ['code', 'message'],
      );
    }
  });
});

describe('an unmapped library failure on an account route (AC-016)', () => {
  it.each([CHANGE_PASSWORD_PATH, UPDATE_USER_PATH, CHANGE_EMAIL_PATH, DELETE_USER_PATH])(
    'POST %s answers 500 internal_error and logs one auth_library_error with the request id, status and code only',
    async (path) => {
      // Given
      const failing: { path?: string } = {};
      const h = track(
        createAuthHarness({
          beforeLibrary: (request) => {
            if (new URL(request.url).pathname === failing.path) {
              throw new Error(`database is down for ${TEST_EMAIL} ${TEST_PASSWORD}`);
            }
          },
        }),
      );
      const cookie = sessionCookiePair(await h.createVerifiedUser()) ?? '';
      failing.path = path;

      // When
      const response = await h.post(path, validAccountBody(path), withCookie(cookie));
      await settleMails();

      // Then
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({
        error: { code: 'internal_error', message: 'An unexpected error occurred.' },
      });
      const failures = logEntries(h, 'auth_library_error');
      expect(failures).toHaveLength(1);
      expect(failures[0]).toEqual({
        time: expect.any(String) as unknown,
        level: 'error',
        msg: 'auth_library_error',
        requestId: response.headers.get('X-Request-Id'),
        status: 500,
        libraryCode: 'THROWN',
        errorName: 'Error',
      });
    },
  );
});

describe('a library failure on a change-email link (AC-016)', () => {
  it('is logged once with the request id, status and code only and redirects to /account?error=INVALID_TOKEN', async () => {
    // Given
    let breakVerify = false;
    const h = track(
      createAuthHarness({
        beforeLibrary: (request) => {
          if (breakVerify && request.url.includes('/verify-email')) {
            throw new Error(`database is down for ${TEST_EMAIL}`);
          }
        },
      }),
    );
    const cookie = sessionCookiePair(await h.createVerifiedUser()) ?? '';
    const { approve } = await requestChangeEmail(h, cookie);
    breakVerify = true;

    // When
    const response = await h.get(approve.path);

    // Then
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/account?error=INVALID_TOKEN');
    const failures = logEntries(h, 'auth_library_error');
    expect(failures).toHaveLength(1);
    const { time, level, requestId, status, libraryCode, msg, errorName, ...rest } =
      failures[0] ?? {};
    expect(typeof time).toBe('string');
    expect([level, msg, status, libraryCode, errorName]).toEqual([
      'error',
      'auth_library_error',
      500,
      'THROWN',
      'Error',
    ]);
    expect(requestId).toBe(response.headers.get('X-Request-Id'));
    expect(rest).toEqual({});
  });
});
