import { describe, expect, it, vi } from 'vitest';
import { ApiError, meResponse, passwordRejectedError } from '@synapse/shared';
import { z } from 'zod';
import { createApp, type CreateAppOptions } from '../app.js';
import { PasswordRejectedError, ValidationError } from '../errors.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';
import { createOutboxStore } from '../mail/outbox-transport.js';
import { createTestDatabase, createTestMail, headersWithoutVolatile } from '../test-support.js';
import type { AuthGateway, SessionLookup } from './auth.js';
import {
  assertNewEmailDiffers,
  callbackMatchesRequestType,
  changeEmailRedirectFor,
  findAllowedRoute,
  inviteRedirectFor,
  lengthReasonOf,
  parseAuthBody,
  parseResetLink,
  parseVerifyQuery,
  resetLinkToken,
  resetRedirectFor,
  retryAfterSeconds,
  rewriteLibraryError,
  verifyErrorLocation,
} from './auth-routes.js';
import { EMAIL_SEND_MAX, SIGN_IN_LOCK_MS, SIGN_IN_MAX_FAILURES, SignInThrottle } from './limits.js';

const ORIGIN = 'http://localhost:3300';
const PASSWORD = 'correct horse battery staple';
const JSON_TYPE = 'application/json';
const SIGN_UP = '/api/auth/sign-up/email';
const SIGN_IN = '/api/auth/sign-in/email';
const SIGN_OUT = '/api/auth/sign-out';
const RESEND = '/api/auth/send-verification-email';
const VERIFY = '/api/auth/verify-email';
const REQUEST_RESET = '/api/auth/request-password-reset';
const RESET = '/api/auth/reset-password';
const RESET_LINK = `${RESET}/tok3n?callbackURL=%2Freset-password`;
const CHANGE_PASSWORD = '/api/auth/change-password';
const UPDATE_USER = '/api/auth/update-user';
const CHANGE_EMAIL = '/api/auth/change-email';
const DELETE_USER = '/api/auth/delete-user';

const validSignUp = {
  email: ' Ada@Example.COM ',
  password: PASSWORD,
  name: ' Ada ',
  callbackURL: '/verify-email',
};

function failureDetails(run: () => unknown): { path: string; message: string }[] {
  try {
    run();
  } catch (error) {
    if (error instanceof ValidationError) return error.details;
    throw error;
  }
  throw new Error('did not throw');
}

describe('findAllowedRoute', () => {
  it.each([
    ['POST', SIGN_UP],
    ['POST', SIGN_IN],
    ['POST', SIGN_OUT],
    ['POST', RESEND],
    ['GET', VERIFY],
    ['POST', REQUEST_RESET],
    ['POST', RESET],
    ['POST', CHANGE_PASSWORD],
    ['POST', UPDATE_USER],
    ['POST', CHANGE_EMAIL],
    ['POST', DELETE_USER],
  ])('allows %s %s', (method, path) => {
    expect(findAllowedRoute(method, path)).toEqual({ method, path });
  });

  it('allows GET of the reset link with one segment and names the pattern route', () => {
    expect(findAllowedRoute('GET', `${RESET}/tok3n`)).toEqual({
      method: 'GET',
      path: `${RESET}/:token`,
    });
  });

  it.each([
    ['GET', RESET],
    ['GET', `${RESET}/`],
    ['GET', `${RESET}/a/b`],
    ['POST', `${RESET}/tok3n`],
    ['GET', REQUEST_RESET],
    ['POST', '/api/auth/forget-password'],
    ['GET', '/api/auth/Reset-Password/tok3n'],
    ['GET', `${RESET}x/tok3n`],
    ['GET', CHANGE_PASSWORD],
    ['POST', '/api/auth/Change-Password'],
  ])('does not allow %s %s', (method, path) => {
    expect(findAllowedRoute(method, path)).toBeUndefined();
  });

  it.each([
    ['GET', '/api/auth/get-session'],
    ['GET', '/api/auth/ok'],
    ['GET', '/api/auth/list-sessions'],
    ['POST', `${UPDATE_USER}/`],
    ['GET', `${DELETE_USER}/callback`],
    ['POST', '/api/auth/set-password'],
    ['POST', '/api/auth/revoke-sessions'],
    ['POST', '/api/auth/sign-in/social'],
    ['GET', SIGN_IN],
    ['POST', `${SIGN_OUT}/`],
    ['POST', '/api/auth/Sign-Out'],
    ['POST', '/api/auth/sign-in%2Femail'],
    ['GET', '/api/auth'],
    ['HEAD', VERIFY],
    ['POST', VERIFY],
    ['GET', `${VERIFY}/`],
    ['PUT', SIGN_UP],
  ])('does not allow %s %s', (method, path) => {
    expect(findAllowedRoute(method, path)).toBeUndefined();
  });
});

describe('lengthReasonOf', () => {
  const issue = (path: (string | number)[], reason: unknown, code: 'custom' | 'invalid_type') =>
    ({ code, path, message: 'm', params: { reason } }) as unknown as z.core.$ZodIssue;

  it('returns the reason of a single custom issue on the password field', () => {
    const error = new z.ZodError([issue(['password'], 'too_long', 'custom')]);
    expect(lengthReasonOf(error)).toBe('too_long');
  });

  it('returns the reason of a single custom issue on the named field', () => {
    const error = new z.ZodError([issue(['newPassword'], 'too_short', 'custom')]);
    expect(lengthReasonOf(error, 'newPassword')).toBe('too_short');
    expect(lengthReasonOf(error)).toBeUndefined();
  });

  it.each([
    ['another field', issue(['name'], 'too_short', 'custom')],
    ['a nested password path', issue(['password', 0], 'too_short', 'custom')],
    ['a non-custom issue', issue(['password'], 'too_short', 'invalid_type')],
    ['an unknown reason', issue(['password'], 'common', 'custom')],
  ])('returns nothing for %s', (_, single) => {
    expect(lengthReasonOf(new z.ZodError([single]))).toBeUndefined();
  });

  it('returns nothing when another issue comes with it', () => {
    const error = new z.ZodError([
      issue(['password'], 'too_short', 'custom'),
      issue(['email'], undefined, 'custom'),
    ]);
    expect(lengthReasonOf(error)).toBeUndefined();
  });
});

describe('resetLinkToken', () => {
  it('returns the one segment after the prefix', () => {
    expect(resetLinkToken(`${RESET}/abc`)).toBe('abc');
  });

  it.each([RESET, `${RESET}/`, `${RESET}/a/b`, '/api/auth/other/abc'])(
    'returns nothing for %s',
    (path) => {
      expect(resetLinkToken(path)).toBeUndefined();
    },
  );
});

describe('parseResetLink', () => {
  const query = (token: string, text: string) => parseResetLink(token, new URLSearchParams(text));

  it('returns the token for the fixed callback', () => {
    expect(query('abc_DEF-1', 'callbackURL=%2Freset-password')).toEqual({ token: 'abc_DEF-1' });
  });

  it('accepts a token of 256 characters and rejects 257', () => {
    expect(query('a'.repeat(256), 'callbackURL=%2Freset-password')).toBeDefined();
    expect(query('a'.repeat(257), 'callbackURL=%2Freset-password')).toBeUndefined();
  });

  it.each([
    ['no callbackURL', ''],
    ['a repeated callbackURL', 'callbackURL=%2Freset-password&callbackURL=%2Freset-password'],
    ['another callbackURL', 'callbackURL=%2Faccount'],
    ['an absolute callbackURL', 'callbackURL=https%3A%2F%2Fevil.example'],
    ['a protocol-relative callbackURL', 'callbackURL=%2F%2Fevil.example'],
  ])('rejects %s', (_, text) => {
    expect(query('abc', text)).toBeUndefined();
  });

  it.each(['', 'a%2Fb', 'a b', 'a.b', 'a%00b'])('rejects the token %j', (token) => {
    expect(query(token, 'callbackURL=%2Freset-password')).toBeUndefined();
  });
});

describe('resetRedirectFor', () => {
  const ERROR = '/reset-password?error=INVALID_TOKEN';

  it.each([
    [`${ORIGIN}/reset-password?token=T1`, '/reset-password?token=T1'],
    ['/reset-password?token=T1', '/reset-password?token=T1'],
    [`${ORIGIN}/reset-password?error=INVALID_TOKEN`, ERROR],
  ])('rewrites %s to the relative %s', (location, expected) => {
    expect(resetRedirectFor(location, 'T1', ORIGIN)).toBe(expected);
  });

  it.each([
    ['no Location', null],
    ['a foreign origin', 'https://evil.example/reset-password?token=T1'],
    ['another path', `${ORIGIN}/account?token=T1`],
    ['another token', `${ORIGIN}/reset-password?token=OTHER`],
    ['an extra parameter', `${ORIGIN}/reset-password?token=T1&x=1`],
    ['another error code', `${ORIGIN}/reset-password?error=OTHER`],
    ['no parameter', `${ORIGIN}/reset-password`],
    ['an unparseable value', 'http://'],
  ])('answers the error redirect for %s', (_, location) => {
    expect(resetRedirectFor(location, 'T1', ORIGIN)).toBe(ERROR);
  });
});

describe('parseAuthBody', () => {
  const resetBody = (overrides: Record<string, unknown> = {}) =>
    JSON.stringify({ newPassword: PASSWORD, token: 'tok3n', ...overrides });

  it('returns the parsed reset-password body', () => {
    expect(parseAuthBody(RESET, JSON_TYPE, resetBody())).toEqual({
      newPassword: PASSWORD,
      token: 'tok3n',
    });
  });

  it('returns the parsed request-password-reset body with the email normalized', () => {
    const body = JSON.stringify({ email: ' ADA@Example.com ', redirectTo: '/reset-password' });
    expect(parseAuthBody(REQUEST_RESET, JSON_TYPE, body)).toEqual({
      email: 'ada@example.com',
      redirectTo: '/reset-password',
    });
  });

  it.each([
    ['14 code points', 'a'.repeat(14), 'too_short'],
    ['129 code points', 'a'.repeat(129), 'too_long'],
  ])(
    'answers a reset whose only failure is the length (%s) as password_rejected on newPassword',
    (_, newPassword, reason) => {
      let thrown: unknown;
      try {
        parseAuthBody(RESET, JSON_TYPE, resetBody({ newPassword }));
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(PasswordRejectedError);
      expect((thrown as PasswordRejectedError).details).toEqual([
        { path: 'newPassword', message: reason },
      ]);
    },
  );

  it('keeps validation_failed when the reset token is missing as well', () => {
    const body = JSON.stringify({ newPassword: 'a'.repeat(14) });
    expect(failureDetails(() => parseAuthBody(RESET, JSON_TYPE, body)).map((d) => d.path)).toEqual([
      'newPassword',
      'token',
    ]);
  });

  it.each([
    ['an empty token', { token: '' }, ['token']],
    ['a 257-character token', { token: 'a'.repeat(257) }, ['token']],
    ['an extra field', { extra: 1 }, ['']],
    ['a missing newPassword', { newPassword: undefined }, ['newPassword']],
    ['a non-string newPassword', { newPassword: 12345678901234 }, ['newPassword']],
  ])('rejects a reset with %s as validation_failed naming the field', (_, overrides, paths) => {
    const details = failureDetails(() => parseAuthBody(RESET, JSON_TYPE, resetBody(overrides)));
    expect(details.map((d) => d.path)).toEqual(paths);
  });

  it.each([['https://evil.example/x'], ['//evil'], [undefined]])(
    'rejects the request-password-reset redirectTo %s',
    (redirectTo) => {
      const body = JSON.stringify({ email: 'a@b.io', redirectTo });
      expect(
        failureDetails(() => parseAuthBody(REQUEST_RESET, JSON_TYPE, body)).map((d) => d.path),
      ).toEqual(['redirectTo']);
    },
  );

  it('returns the parsed values: email trimmed and lowercased, name trimmed, password unchanged', () => {
    const body = JSON.stringify({ ...validSignUp, password: ` ${PASSWORD} ` });
    expect(parseAuthBody(SIGN_UP, JSON_TYPE, body)).toEqual({
      email: 'ada@example.com',
      password: ` ${PASSWORD} `,
      name: 'Ada',
      callbackURL: '/verify-email',
    });
  });

  it('accepts a Content-Type with a charset and any case', () => {
    const body = JSON.stringify({ email: 'a@b.io', password: 'x' });
    expect(parseAuthBody(SIGN_IN, 'Application/JSON; charset=utf-8', body)).toEqual({
      email: 'a@b.io',
      password: 'x',
    });
  });

  it('accepts a resend body', () => {
    const body = JSON.stringify({ email: 'A@b.io', callbackURL: '/verify-email' });
    expect(parseAuthBody(RESEND, JSON_TYPE, body)).toEqual({
      email: 'a@b.io',
      callbackURL: '/verify-email',
    });
  });

  it.each([
    ['14 code points', 'a'.repeat(14), 'too_short'],
    ['129 code points', 'a'.repeat(129), 'too_long'],
    ['13 letters and a composing pair', `${'a'.repeat(13)}e\u0301`, 'too_short'],
    ['the empty string', '', 'too_short'],
  ])(
    'answers a sign-up whose only failure is the length (%s) as password_rejected',
    (_, password, reason) => {
      const body = JSON.stringify({ ...validSignUp, password });
      let thrown: unknown;
      try {
        parseAuthBody(SIGN_UP, JSON_TYPE, body);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(PasswordRejectedError);
      expect((thrown as PasswordRejectedError).details).toEqual([
        { path: 'password', message: reason },
      ]);
    },
  );

  it('keeps validation_failed when the length issue comes with another failing field', () => {
    const body = JSON.stringify({
      ...validSignUp,
      email: 'not-an-email',
      password: 'a'.repeat(14),
    });
    expect(
      failureDetails(() => parseAuthBody(SIGN_UP, JSON_TYPE, body)).map((d) => d.path),
    ).toEqual(['email', 'password']);
  });

  it('keeps validation_failed for a sign-in password of 129 code points', () => {
    const body = JSON.stringify({ email: 'a@b.io', password: 'a'.repeat(129) });
    expect(
      failureDetails(() => parseAuthBody(SIGN_IN, JSON_TYPE, body)).map((d) => d.path),
    ).toEqual(['password']);
  });

  it('keeps validation_failed when the password is not a string', () => {
    const body = JSON.stringify({ ...validSignUp, password: 12345678901234 });
    expect(
      failureDetails(() => parseAuthBody(SIGN_UP, JSON_TYPE, body)).map((d) => d.path),
    ).toEqual(['password']);
  });

  it('keeps validation_failed when the password is missing', () => {
    const body = JSON.stringify({ ...validSignUp, password: undefined });
    expect(
      failureDetails(() => parseAuthBody(SIGN_UP, JSON_TYPE, body)).map((d) => d.path),
    ).toEqual(['password']);
  });

  it('reports one detail per failing field and one with an empty path for an unknown key', () => {
    const body = JSON.stringify({ ...validSignUp, password: 'a'.repeat(14), image: 'x' });
    expect(failureDetails(() => parseAuthBody(SIGN_UP, JSON_TYPE, body))).toEqual([
      { path: 'password', message: 'Password must be at least 15 characters.' },
      { path: '', message: 'Unrecognized field.' },
    ]);
  });

  it('does not echo the submitted values', () => {
    const body = JSON.stringify({ email: 'not-an-email-SECRETVALUE', password: 5, junk: 'LEAKED' });
    const text = JSON.stringify(failureDetails(() => parseAuthBody(SIGN_IN, JSON_TYPE, body)));
    expect(text).not.toContain('SECRETVALUE');
    expect(text).not.toContain('LEAKED');
    expect(text).not.toContain('junk');
  });

  it.each([
    [
      'a foreign callbackURL',
      { ...validSignUp, callbackURL: 'https://evil.example/' },
      'callbackURL',
    ],
    ['a missing callbackURL', { ...validSignUp, callbackURL: undefined }, 'callbackURL'],
    ['an empty name', { ...validSignUp, name: '   ' }, 'name'],
    ['an invalid email', { ...validSignUp, email: 'nope' }, 'email'],
  ])('rejects %s', (_, body, path) => {
    const details = failureDetails(() => parseAuthBody(SIGN_UP, JSON_TYPE, JSON.stringify(body)));
    expect(details.map((detail) => detail.path)).toEqual([path]);
  });

  it('rejects an empty sign-in password and 129 characters, accepts 1 and 128', () => {
    const attempt = (password: string) =>
      parseAuthBody(SIGN_IN, JSON_TYPE, JSON.stringify({ email: 'a@b.io', password }));
    expect(failureDetails(() => attempt('')).map((d) => d.path)).toEqual(['password']);
    expect(failureDetails(() => attempt('a'.repeat(129))).map((d) => d.path)).toEqual(['password']);
    expect(attempt('a')).toMatchObject({ password: 'a' });
    expect(attempt('a'.repeat(128))).toMatchObject({ password: 'a'.repeat(128) });
  });

  it('accepts a short sign-in password: it is checked, not rejected', () => {
    const body = JSON.stringify({ email: 'a@b.io', password: 'abc' });
    expect(parseAuthBody(SIGN_IN, JSON_TYPE, body)).toEqual({ email: 'a@b.io', password: 'abc' });
  });

  it('rejects the library-only sign-in keys', () => {
    const body = JSON.stringify({ email: 'a@b.io', password: 'x', rememberMe: false });
    expect(failureDetails(() => parseAuthBody(SIGN_IN, JSON_TYPE, body))).toEqual([
      { path: '', message: 'Unrecognized field.' },
    ]);
  });

  it.each([
    ['invalid JSON', JSON_TYPE, '{"email":'],
    ['an empty body', JSON_TYPE, ''],
    ['JSON null', JSON_TYPE, 'null'],
    ['text/plain', 'text/plain', JSON.stringify(validSignUp)],
    ['a form body', 'application/x-www-form-urlencoded', 'email=ada%40example.com'],
    ['no Content-Type', undefined, JSON.stringify(validSignUp)],
  ])('rejects %s with a whole-body detail', (_, contentType, body) => {
    const details = failureDetails(() => parseAuthBody(SIGN_UP, contentType, body));
    expect(details.map((detail) => detail.path)).toEqual(['']);
  });

  it.each(['', '  ', '{}', ' {} '])('accepts the sign-out body %j', (body) => {
    expect(parseAuthBody(SIGN_OUT, JSON_TYPE, body)).toEqual({});
  });

  it('accepts a sign-out body without a Content-Type only when it is empty', () => {
    expect(parseAuthBody(SIGN_OUT, undefined, '')).toEqual({});
    expect(
      failureDetails(() => parseAuthBody(SIGN_OUT, undefined, '{}')).map((d) => d.path),
    ).toEqual(['']);
  });

  it.each(['{"callbackURL":"/x"}', '{"disableRedirect":true}', '{"state":"s"}', '[]', '"x"'])(
    'rejects the sign-out body %s',
    (body) => {
      expect(failureDetails(() => parseAuthBody(SIGN_OUT, JSON_TYPE, body)).length).toBeGreaterThan(
        0,
      );
    },
  );

  it('throws not found for a path without a schema', () => {
    expect(() => parseAuthBody('/api/auth/set-password', JSON_TYPE, '{}')).toThrow('Not found.');
  });
});

describe('parseAuthBody for the account routes', () => {
  it.each([
    ['too short', 'short', 'too_short'],
    ['too long (129 code points)', 'a'.repeat(129), 'too_long'],
  ])(
    'maps a %s newPassword on change-password to password_rejected on newPassword',
    (_, newPassword, reason) => {
      const body = { currentPassword: 'x', newPassword, revokeOtherSessions: true };
      let thrown: unknown;
      try {
        parseAuthBody(CHANGE_PASSWORD, JSON_TYPE, JSON.stringify(body));
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(PasswordRejectedError);
      expect((thrown as PasswordRejectedError).details).toEqual([
        { path: 'newPassword', message: reason },
      ]);
    },
  );

  it('trims the display name of update-user', () => {
    expect(parseAuthBody(UPDATE_USER, JSON_TYPE, '{"name":"  Grace  "}')).toEqual({
      name: 'Grace',
    });
  });

  it('does not echo the name of an unknown field', () => {
    const details = failureDetails(() =>
      parseAuthBody(UPDATE_USER, JSON_TYPE, '{"name":"G","secretKey":1}'),
    );
    expect(JSON.stringify(details)).not.toContain('secretKey');
  });

  it('normalizes newEmail on change-email', () => {
    expect(
      parseAuthBody(CHANGE_EMAIL, JSON_TYPE, `{"newEmail":" A@B.io ","callbackURL":"${CHANGED}"}`),
    ).toEqual({ newEmail: 'a@b.io', callbackURL: CHANGED });
  });

  it('rejects an empty password on delete-user', () => {
    expect(() => parseAuthBody(DELETE_USER, JSON_TYPE, '{"password":""}')).toThrow(ValidationError);
  });
});

describe('callbackMatchesRequestType', () => {
  it.each([
    ['/verify-email', undefined, true],
    ['/verify-email', 'change-email-confirmation', false],
    ['/verify-email', 'change-email-verification', false],
    [APPROVED, 'change-email-confirmation', true],
    [APPROVED, undefined, false],
    [APPROVED, 'change-email-verification', false],
    [CHANGED, 'change-email-verification', true],
    [CHANGED, 'change-email-confirmation', false],
    [CHANGED, undefined, false],
    ['/account', undefined, false],
  ])('pairs %s with %s as %s', (callback, requestType, expected) => {
    expect(callbackMatchesRequestType(callback, requestType)).toBe(expected);
  });
});

describe('verifyErrorLocation', () => {
  it('uses the sign-up page for the sign-up callback', () => {
    expect(verifyErrorLocation('/verify-email', 'INVALID_TOKEN')).toBe(
      '/verify-email?error=INVALID_TOKEN',
    );
  });

  it('uses the account page for a change-email callback', () => {
    expect(verifyErrorLocation(APPROVED, 'INVALID_TOKEN')).toBe('/account?error=INVALID_TOKEN');
  });
});

describe('assertNewEmailDiffers', () => {
  it('throws a validation failure on newEmail for the same address in another case', () => {
    expect(
      failureDetails(() => assertNewEmailDiffers({ newEmail: ' ADA@x.io ' }, 'ada@X.io')),
    ).toEqual([{ path: 'newEmail', message: 'Must differ from the current email.' }]);
  });

  it('accepts another address', () => {
    expect(() => assertNewEmailDiffers({ newEmail: 'b@x.io' }, 'a@x.io')).not.toThrow();
  });

  it('ignores a body without a string newEmail', () => {
    expect(() => assertNewEmailDiffers({}, 'a@x.io')).not.toThrow();
  });
});

describe('changeEmailRedirectFor', () => {
  const redirect = (location: string | null) => changeEmailRedirectFor(location, APPROVED, ORIGIN);

  it.each([
    [APPROVED, APPROVED],
    [`${ORIGIN}${APPROVED}`, APPROVED],
    [`${APPROVED}&error=TOKEN_EXPIRED`, '/account?error=TOKEN_EXPIRED'],
    ['/account?error=INVALID_USER', '/account?error=INVALID_USER'],
    ['/account?error=OTHER', '/account?error=INVALID_TOKEN'],
    ['/account', '/account?error=INVALID_TOKEN'],
    ['/account?email=changed', '/account?error=INVALID_TOKEN'],
    ['/other?error=TOKEN_EXPIRED', '/account?error=INVALID_TOKEN'],
    ['https://evil.example/account?email=approved', '/account?error=INVALID_TOKEN'],
    [null, '/account?error=INVALID_TOKEN'],
  ])('turns the library location %s into %s', (location, expected) => {
    expect(redirect(location)).toBe(expected);
  });

  it('refuses a location that is not a URL', () => {
    expect(changeEmailRedirectFor('http://', APPROVED, ORIGIN)).toBe(
      '/account?error=INVALID_TOKEN',
    );
  });
});

describe('parseVerifyQuery', () => {
  const query = (text: string) => parseVerifyQuery(new URLSearchParams(text));

  it('returns the token for the fixed callback', () => {
    expect(query('token=abc.def&callbackURL=%2Fverify-email')).toEqual({
      token: 'abc.def',
      callback: '/verify-email',
    });
  });

  it.each(['/account?email=approved', '/account?email=changed'])(
    'returns the change-email callback %s',
    (callback) => {
      expect(query(`token=t&callbackURL=${encodeURIComponent(callback)}`)).toEqual({
        token: 't',
        callback,
      });
    },
  );

  it('ignores unrelated parameters', () => {
    expect(query('token=t&callbackURL=%2Fverify-email&x=1')).toEqual({
      token: 't',
      callback: '/verify-email',
    });
  });

  it('accepts a token of 2048 characters and rejects 2049', () => {
    expect(query(`token=${'a'.repeat(2048)}&callbackURL=%2Fverify-email`)).toBeDefined();
    expect(query(`token=${'a'.repeat(2049)}&callbackURL=%2Fverify-email`)).toBeUndefined();
  });

  it.each([
    ['no token', 'callbackURL=%2Fverify-email'],
    ['an empty token', 'token=&callbackURL=%2Fverify-email'],
    ['a repeated token', 'token=a&token=b&callbackURL=%2Fverify-email'],
    ['no callbackURL', 'token=a'],
    ['a repeated callbackURL', 'token=a&callbackURL=%2Fverify-email&callbackURL=%2Fverify-email'],
    ['another callbackURL', 'token=a&callbackURL=%2Faccount'],
    ['an absolute callbackURL', 'token=a&callbackURL=https%3A%2F%2Fevil.example%2F'],
    ['a protocol-relative callbackURL', 'token=a&callbackURL=%2F%2Fevil.example'],
    ['a callbackURL with a query', 'token=a&callbackURL=%2Fverify-email%3Fx%3D1'],
  ])('rejects %s', (_, text) => {
    expect(query(text)).toBeUndefined();
  });
});

describe('rewriteLibraryError', () => {
  const message = (status: number, code: string, text: string) => ({
    status,
    body: { error: { code, message: text } },
    mapped: true,
  });

  it.each([CHANGE_PASSWORD, DELETE_USER])(
    'maps 400 INVALID_PASSWORD on %s to invalid_current_password',
    (path) => {
      expect(rewriteLibraryError(400, 'INVALID_PASSWORD', 'password', path)).toEqual(
        message(400, 'invalid_current_password', 'Current password is incorrect.'),
      );
    },
  );

  it.each([SIGN_UP, SIGN_IN, RESET, undefined])(
    'keeps 400 INVALID_PASSWORD on %s as validation_failed',
    (path) => {
      expect(rewriteLibraryError(400, 'INVALID_PASSWORD', 'password', path)).toMatchObject({
        status: 400,
        body: { error: { code: 'validation_failed' } },
      });
    },
  );

  it('maps 409 OWNS_SHARED_WORKSPACES on delete-user to owns_shared_workspaces without details', () => {
    const result = rewriteLibraryError(409, 'OWNS_SHARED_WORKSPACES', 'password', DELETE_USER);

    expect(result).toEqual(
      message(
        409,
        'owns_shared_workspaces',
        'Transfer ownership or delete your shared workspaces first.',
      ),
    );
  });

  it.each([
    [409, 'SOMETHING_ELSE', DELETE_USER],
    [409, undefined, DELETE_USER],
    [409, 'OWNS_SHARED_WORKSPACES', CHANGE_PASSWORD],
    [409, 'OWNS_SHARED_WORKSPACES', undefined],
    [400, 'OWNS_SHARED_WORKSPACES', DELETE_USER],
  ])('keeps %i %s on %s unmapped as a 500', (status, code, path) => {
    expect(rewriteLibraryError(status, code, 'password', path)).toMatchObject({
      status: 500,
      mapped: false,
    });
  });

  it('does not map a 401 INVALID_PASSWORD to the current password answer', () => {
    expect(rewriteLibraryError(401, 'INVALID_PASSWORD', 'password', DELETE_USER)).toMatchObject({
      status: 500,
      mapped: false,
    });
  });

  it('maps 401 UNAUTHORIZED to unauthenticated', () => {
    expect(rewriteLibraryError(401, 'UNAUTHORIZED', 'password', CHANGE_EMAIL)).toEqual(
      message(401, 'unauthenticated', 'Authentication required.'),
    );
  });

  it('does not match a 401 on its message, only on the code', () => {
    expect(rewriteLibraryError(401, undefined, 'password', CHANGE_EMAIL)).toMatchObject({
      status: 500,
      mapped: false,
    });
  });

  it.each([
    [
      401,
      'INVALID_EMAIL_OR_PASSWORD',
      message(401, 'invalid_credentials', 'Invalid email or password.'),
    ],
    [403, 'EMAIL_NOT_VERIFIED', message(403, 'email_not_verified', 'Email address not verified.')],
    [403, 'INVALID_ORIGIN', message(403, 'origin_rejected', 'Origin not allowed.')],
    [403, 'INVALID_CALLBACK_URL', message(403, 'origin_rejected', 'Origin not allowed.')],
    [403, 'MISSING_OR_NULL_ORIGIN', message(403, 'origin_rejected', 'Origin not allowed.')],
    [429, 'RATE_LIMITED', message(429, 'rate_limited', 'Too many requests.')],
    [429, undefined, message(429, 'rate_limited', 'Too many requests.')],
  ])('maps %i %s', (status, code, expected) => {
    expect(rewriteLibraryError(status, code)).toEqual(expected);
  });

  it.each([
    ['PASSWORD_REJECTED_TOO_SHORT', 'too_short'],
    ['PASSWORD_REJECTED_TOO_LONG', 'too_long'],
    ['PASSWORD_REJECTED_COMMON', 'common'],
    ['PASSWORD_REJECTED_BREACHED', 'breached'],
  ])('maps 400 %s to password_rejected with reason %s on the password field', (code, reason) => {
    expect(rewriteLibraryError(400, code)).toEqual({
      status: 400,
      body: {
        error: {
          code: 'password_rejected',
          message: 'Password is not allowed.',
          details: [{ path: 'password', message: reason }],
        },
      },
      mapped: true,
    });
  });

  it('names the newPassword field when asked', () => {
    const result = rewriteLibraryError(400, 'PASSWORD_REJECTED_BREACHED', 'newPassword');
    expect(passwordRejectedError.parse(result.body).error.details).toEqual([
      { path: 'newPassword', message: 'breached' },
    ]);
  });

  it.each(['INVALID_TOKEN', 'USER_NOT_FOUND'])(
    'maps 400 %s on the reset route to invalid_token',
    (code) => {
      expect(rewriteLibraryError(400, code, 'newPassword', RESET)).toEqual(
        message(400, 'invalid_token', 'The reset link is invalid or has expired.'),
      );
    },
  );

  it.each([VERIFY, RESEND, undefined])(
    'answers 400 INVALID_TOKEN on %s as an unmapped internal error, not the reset wording',
    (path) => {
      expect(rewriteLibraryError(400, 'INVALID_TOKEN', 'password', path)).toMatchObject({
        status: 500,
        mapped: false,
      });
    },
  );

  it.each([
    [401, 'INVALID_TOKEN'],
    [404, 'USER_NOT_FOUND'],
  ])('answers %i %s as an unmapped internal error', (status, code) => {
    expect(rewriteLibraryError(status, code, 'newPassword', RESET)).toMatchObject({
      status: 500,
      mapped: false,
    });
  });

  it.each([
    [400, 'PASSWORD_REJECTED_WEAK'],
    [422, 'PASSWORD_REJECTED_COMMON'],
    [403, 'PASSWORD_REJECTED_TOO_SHORT'],
  ])('answers %i %s as an unmapped internal error', (status, code) => {
    expect(rewriteLibraryError(status, code)).toMatchObject({
      status: 500,
      mapped: false,
    });
  });

  it.each([
    'INVALID_EMAIL',
    'INVALID_PASSWORD',
    'PASSWORD_TOO_SHORT',
    'PASSWORD_TOO_LONG',
    'VALIDATION_ERROR',
  ])('maps 400 %s to validation_failed with empty details', (code) => {
    expect(rewriteLibraryError(400, code)).toEqual({
      status: 400,
      body: { error: { code: 'validation_failed', message: 'Request is invalid.', details: [] } },
      mapped: true,
    });
  });

  it.each([
    [400, 'SOMETHING_NEW'],
    [400, undefined],
    [401, 'SESSION_EXPIRED'],
    [403, 'INVALID_EMAIL'],
    [500, 'INVALID_EMAIL_OR_PASSWORD'],
    [422, 'USER_ALREADY_EXISTS'],
    [404, 'NOT_FOUND'],
  ])('answers %i %s as an unmapped internal error', (status, code) => {
    expect(rewriteLibraryError(status, code)).toEqual({
      status: 500,
      body: { error: { code: 'internal_error', message: 'An unexpected error occurred.' } },
      mapped: false,
    });
  });
});

interface Harness {
  app: ReturnType<typeof createApp>;
  handler: ReturnType<typeof vi.fn<(request: Request) => Promise<Response>>>;
  getSession: ReturnType<typeof vi.fn<(headers: Headers) => Promise<SessionLookup | null>>>;
  lines: Record<string, unknown>[];
}

function harness(
  limiters: Pick<CreateAppOptions, 'emailSendLimiter' | 'signInThrottle'> = {},
): Harness {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({
    level: 'debug',
    write: (line) => lines.push(JSON.parse(line) as Record<string, unknown>),
  });
  const config = loadConfig({ NODE_ENV: 'test', PUBLIC_ORIGIN: ORIGIN, STATIC_DIR: 'static-test' });
  const handler = vi.fn<(request: Request) => Promise<Response>>(() =>
    Promise.resolve(new Response('{}')),
  );
  const getSession = vi.fn<(headers: Headers) => Promise<SessionLookup | null>>(() =>
    Promise.resolve(null),
  );
  const outbox = createOutboxStore();
  const gateway: AuthGateway = { handler, getSession };
  const app = createApp({
    config,
    logger,
    db: createTestDatabase().db,
    mail: createTestMail(config, logger, outbox),
    outbox,
    auth: gateway,
    ...limiters,
  });
  return { app, handler, getSession, lines };
}

function post(
  app: Harness['app'],
  path: string,
  body: string,
  headers: Record<string, string> = {},
) {
  return app.request(path, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': JSON_TYPE, ...headers },
    body,
  });
}

async function readError(response: Response) {
  return ApiError.parse(await response.json());
}

describe('the /api/auth mount', () => {
  it.each([
    ['GET', '/api/auth/get-session'],
    ['GET', '/api/auth/ok'],
    ['GET', '/api/auth/list-sessions'],
    ['POST', `${UPDATE_USER}/`],
    ['GET', `${DELETE_USER}/callback`],
    ['POST', '/api/auth/set-password'],
    ['POST', '/api/auth/sign-in/social'],
    ['GET', SIGN_IN],
    ['POST', `${SIGN_OUT}/`],
    ['POST', '/api/auth/Sign-Out'],
    ['POST', '/api/auth/sign-in%2Femail'],
    ['GET', '/api/auth'],
    ['HEAD', VERIFY],
    ['POST', VERIFY],
  ])('answers %s %s as not_found without calling the library', async (method, path) => {
    const { app, handler } = harness();

    const response = await app.request(path, {
      method,
      headers: { Origin: ORIGIN },
      body: undefined,
    });

    expect(response.status).toBe(404);
    // A HEAD response has no body to read.
    if (method !== 'HEAD') expect((await readError(response)).error.code).toBe('not_found');
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([SIGN_UP, SIGN_IN, SIGN_OUT, RESEND, VERIFY, '/api/auth/get-session'])(
    'answers POST %s without the right Origin as origin_rejected before anything else',
    async (path) => {
      const { app, handler } = harness();

      const response = await app.request(path, { method: 'POST', body: '{}' });

      expect(response.status).toBe(403);
      expect((await readError(response)).error.code).toBe('origin_rejected');
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it('forwards a valid sign-up as a new JSON body built from the parsed values only', async () => {
    const { app, handler } = harness();

    await post(app, SIGN_UP, JSON.stringify(validSignUp), { Cookie: 'a=b' });

    const request = handler.mock.calls[0]?.[0] as Request;
    expect(request.method).toBe('POST');
    expect(request.url).toBe(`${ORIGIN}${SIGN_UP}`);
    expect(request.headers.get('content-type')).toBe(JSON_TYPE);
    expect(request.headers.get('origin')).toBe(ORIGIN);
    expect(request.headers.get('cookie')).toBe('a=b');
    expect(await request.json()).toEqual({
      email: 'ada@example.com',
      password: PASSWORD,
      name: 'Ada',
      callbackURL: '/verify-email',
    });
  });

  it('forwards sign-out with an empty body as {}', async () => {
    const { app, handler } = harness();

    const response = await app.request(SIGN_OUT, { method: 'POST', headers: { Origin: ORIGIN } });

    expect(response.status).toBe(200);
    expect(await (handler.mock.calls[0]?.[0] as Request).json()).toEqual({});
  });

  it('answers a failing body with validation_failed and details, without calling the library', async () => {
    const { app, handler } = harness();

    const response = await post(app, SIGN_UP, JSON.stringify({ ...validSignUp, email: 'nope' }));

    expect(response.status).toBe(400);
    const body = await readError(response);
    expect(body.error).toMatchObject({ code: 'validation_failed' });
    expect(body.error.details?.map((detail) => detail.path)).toEqual(['email']);
    expect(handler).not.toHaveBeenCalled();
  });

  it('answers a body that is not JSON with validation_failed', async () => {
    const { app, handler } = harness();

    const response = await post(app, SIGN_UP, '{"email":', {});

    expect(response.status).toBe(400);
    expect((await readError(response)).error.details).toEqual([
      { path: '', message: 'Body must be valid JSON.' },
    ]);
    expect(handler).not.toHaveBeenCalled();
  });

  it('answers a body over 100 KB as payload_too_large', async () => {
    const { app, handler } = harness();

    const response = await post(app, SIGN_UP, `{"x":"${'a'.repeat(102_500)}"}`);

    expect(response.status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
  });

  it('replaces a POST success body with {} and keeps every header', async () => {
    const { app, handler } = harness();
    const library = new Response(JSON.stringify({ token: 'SESSIONTOKEN', user: { id: 'u' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'X-Library': 'kept' },
    });
    library.headers.append('Set-Cookie', 'synapse.session_token=abc; Path=/');
    library.headers.append('Set-Cookie', 'other=1; Path=/');
    handler.mockResolvedValueOnce(library);

    const response = await post(app, SIGN_IN, JSON.stringify({ email: 'a@b.io', password: 'x' }));

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{}');
    expect(response.headers.get('x-library')).toBe('kept');
    expect(response.headers.getSetCookie()).toEqual([
      'synapse.session_token=abc; Path=/',
      'other=1; Path=/',
    ]);
  });

  it.each([
    [401, 'INVALID_EMAIL_OR_PASSWORD'],
    [403, 'EMAIL_NOT_VERIFIED'],
    [400, 'VALIDATION_ERROR'],
    [403, 'INVALID_ORIGIN'],
  ])('writes no auth_library_error line for the mapped error %i %s', async (status, code) => {
    const { app, handler, lines } = harness();
    handler.mockResolvedValueOnce(new Response(JSON.stringify({ code }), { status }));

    await post(app, SIGN_IN, JSON.stringify({ email: 'a@b.io', password: 'x' }));

    expect(lines.filter((line) => line['msg'] === 'auth_library_error')).toEqual([]);
  });

  it('rewrites a library 429 with only a Retry-After header: keeps it, Set-Cookie and nothing else', async () => {
    const { app, handler, lines } = harness();
    const library = new Response(
      JSON.stringify({ code: 'RATE_LIMITED', message: 'Too many ada@b.io' }),
      {
        status: 429,
        headers: { 'Retry-After': '7', 'X-Library': 'dropped' },
      },
    );
    library.headers.append('Set-Cookie', 'c=1');
    handler.mockResolvedValueOnce(library);

    const response = await post(app, SIGN_IN, JSON.stringify({ email: 'a@b.io', password: 'x' }));

    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('7');
    expect(response.headers.get('x-library')).toBeNull();
    expect(response.headers.getSetCookie()).toEqual(['c=1']);
    expect(await readError(response)).toEqual({
      error: { code: 'rate_limited', message: 'Too many requests.' },
    });
    expect(lines.filter((line) => line['msg'] === 'auth_library_error')).toEqual([]);
  });

  it('turns the real library 429 (X-Retry-After, body without code) into rate_limited with Retry-After', async () => {
    const { app, handler, lines } = harness();
    handler.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Too many requests. Please try again later.' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'X-Retry-After': '42' },
      }),
    );

    const response = await post(app, SIGN_IN, JSON.stringify({ email: 'a@b.io', password: 'x' }));

    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('42');
    expect(response.headers.get('x-retry-after')).toBeNull();
    expect(ApiError.parse(await response.json())).toEqual({
      error: { code: 'rate_limited', message: 'Too many requests.' },
    });
    // Start-up lines carry no request id; the request log is the only line of this request.
    expect(lines.filter((line) => 'requestId' in line).map((line) => line['msg'])).toEqual([
      'request',
    ]);
  });

  it.each([
    ['missing', undefined, '60'],
    ['0', '0', '60'],
    ['-1', '-1', '60'],
    ['1.5', '1.5', '60'],
    ['abc', 'abc', '60'],
    ['3601', '3601', '60'],
    ['1', '1', '1'],
    ['3600', '3600', '3600'],
  ])('answers Retry-After for an X-Retry-After that is %s', async (_, value, expected) => {
    const { app, handler } = harness();
    handler.mockResolvedValueOnce(
      new Response('{}', {
        status: 429,
        headers: value === undefined ? {} : { 'X-Retry-After': value },
      }),
    );

    const response = await post(app, SIGN_IN, JSON.stringify({ email: 'a@b.io', password: 'x' }));

    expect(response.headers.get('retry-after')).toBe(expected);
  });

  it('answers an unmapped library code as internal_error and logs the code without text', async () => {
    const { app, handler, lines } = harness();
    handler.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'SOMETHING_NEW', message: 'secret ada@example.com' }), {
        status: 400,
      }),
    );

    const response = await post(app, SIGN_IN, JSON.stringify({ email: 'a@b.io', password: 'x' }));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: 'internal_error', message: 'An unexpected error occurred.' },
    });
    const logged = lines.filter((line) => line['msg'] === 'auth_library_error');
    expect(logged).toEqual([
      expect.objectContaining({
        level: 'error',
        requestId: expect.any(String) as unknown,
        status: 400,
        libraryCode: 'SOMETHING_NEW',
      }),
    ]);
    expect(JSON.stringify(lines)).not.toContain('ada@example.com');
  });

  it('does not log a library code that is not a plain code', async () => {
    const { app, handler, lines } = harness();
    handler.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'has spaces ada@example.com' }), { status: 400 }),
    );

    await post(app, SIGN_IN, JSON.stringify({ email: 'a@b.io', password: 'x' }));

    expect(JSON.stringify(lines)).not.toContain('ada@example.com');
  });

  it('answers a thrown library exception as internal_error and logs only its name', async () => {
    const { app, handler, lines } = harness();
    handler.mockRejectedValueOnce(new TypeError('boom ada@example.com'));

    const response = await post(app, SIGN_IN, JSON.stringify({ email: 'a@b.io', password: 'x' }));

    expect(response.status).toBe(500);
    expect((await readError(response)).error.code).toBe('internal_error');
    expect(lines.filter((line) => line['msg'] === 'auth_library_error')).toEqual([
      expect.objectContaining({ status: 500, libraryCode: 'THROWN', errorName: 'TypeError' }),
    ]);
    expect(JSON.stringify(lines)).not.toContain('ada@example.com');
  });
});

describe('the email send limiter on the resend route', () => {
  const resendBody = (email: string) => JSON.stringify({ email, callbackURL: '/verify-email' });

  it('forwards 3 requests and answers the 4th with 200 {} without calling the library', async () => {
    const { app, handler } = harness();
    for (let i = 0; i < EMAIL_SEND_MAX; i += 1) await post(app, RESEND, resendBody('a@b.io'));
    handler.mockClear();

    const response = await post(app, RESEND, resendBody('a@b.io'));

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{}');
    expect(handler).not.toHaveBeenCalled();
  });

  it('answers the refused request exactly like a forwarded one (status, body, headers)', async () => {
    const { app, handler } = harness();
    handler.mockImplementation(() => Promise.resolve(new Response('{}')));
    const answers: Response[] = [];
    for (let i = 0; i <= EMAIL_SEND_MAX; i += 1) {
      answers.push(await post(app, RESEND, resendBody('a@b.io')));
    }

    const [first, refused] = [answers[0] as Response, answers[EMAIL_SEND_MAX] as Response];
    expect(refused.status).toBe(first.status);
    expect(await refused.text()).toBe(await first.text());
    expect(headersWithoutVolatile(refused)).toEqual(headersWithoutVolatile(first));
  });

  it('shares the counter between spellings of one address and not with another address', async () => {
    const { app, handler } = harness();
    for (const email of ['host@example.com', 'HOST@example.com', 'host@example.com']) {
      await post(app, RESEND, resendBody(email));
    }
    handler.mockClear();

    await post(app, RESEND, resendBody('Host@Example.com'));
    expect(handler).not.toHaveBeenCalled();

    await post(app, RESEND, resendBody('other@example.com'));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('logs one email_send_limited line with the request id and route only', async () => {
    const { app, lines } = harness();
    for (let i = 0; i <= EMAIL_SEND_MAX; i += 1) await post(app, RESEND, resendBody('a@b.io'));

    const logged = lines.filter((line) => line['msg'] === 'email_send_limited');

    expect(logged).toEqual([
      {
        time: expect.any(String) as unknown,
        level: 'info',
        msg: 'email_send_limited',
        requestId: expect.any(String) as unknown,
        route: 'send-verification-email',
      },
    ]);
    expect(JSON.stringify(lines)).not.toContain('a@b.io');
  });

  it('does not count a request whose body fails validation', async () => {
    const { app, handler } = harness();
    for (let i = 0; i < 5; i += 1) await post(app, RESEND, '{"email":"nope"}');

    await post(app, RESEND, resendBody('a@b.io'));

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('does not limit sign-up or sign-in requests with the same email', async () => {
    const { app, handler } = harness();
    for (let i = 0; i < EMAIL_SEND_MAX + 2; i += 1) {
      await post(app, SIGN_IN, JSON.stringify({ email: 'a@b.io', password: 'x' }));
      await post(app, SIGN_UP, JSON.stringify({ ...validSignUp, email: 'a@b.io' }));
    }

    expect(handler).toHaveBeenCalledTimes((EMAIL_SEND_MAX + 2) * 2);
  });

  it('does not use up a slot for a request the origin check rejects', async () => {
    const { app, handler } = harness();
    for (let i = 0; i < EMAIL_SEND_MAX + 1; i += 1) {
      await post(app, RESEND, resendBody('a@b.io'), { Origin: 'http://evil.example' });
    }

    await post(app, RESEND, resendBody('a@b.io'));

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('uses up a slot for a forwarded request even when the library answers 429', async () => {
    const { app, handler } = harness();
    handler.mockImplementation(() => Promise.resolve(new Response('{}', { status: 429 })));
    for (let i = 0; i < EMAIL_SEND_MAX; i += 1) await post(app, RESEND, resendBody('a@b.io'));
    handler.mockClear();

    const response = await post(app, RESEND, resendBody('a@b.io'));

    expect(handler).not.toHaveBeenCalled();
    expect(response.status).toBe(200);
  });

  it('does not limit when the limiter is turned off', async () => {
    const { app, handler } = harness({ emailSendLimiter: false });
    for (let i = 0; i < EMAIL_SEND_MAX + 2; i += 1) await post(app, RESEND, resendBody('a@b.io'));

    expect(handler).toHaveBeenCalledTimes(EMAIL_SEND_MAX + 2);
  });
});

describe('the email send limiter on the request-password-reset route', () => {
  const requestBody = (email: string) => JSON.stringify({ email, redirectTo: '/reset-password' });

  it('forwards 3 requests and answers the 4th with 200 {} without calling the library', async () => {
    const { app, handler } = harness();
    for (let i = 0; i < EMAIL_SEND_MAX; i += 1) {
      await post(app, REQUEST_RESET, requestBody('a@b.io'));
    }
    handler.mockClear();

    const response = await post(app, REQUEST_RESET, requestBody('A@B.io'));

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{}');
    expect(handler).not.toHaveBeenCalled();
  });

  it('logs email_send_limited with the route name and without the address', async () => {
    const { app, lines } = harness();
    for (let i = 0; i <= EMAIL_SEND_MAX; i += 1) {
      await post(app, REQUEST_RESET, requestBody('a@b.io'));
    }

    const logged = lines.filter((line) => line['msg'] === 'email_send_limited');

    expect(logged).toEqual([expect.objectContaining({ route: 'request-password-reset' })]);
    expect(JSON.stringify(lines)).not.toContain('a@b.io');
  });

  it('does not limit another email', async () => {
    const { app, handler } = harness();
    for (let i = 0; i < EMAIL_SEND_MAX; i += 1) {
      await post(app, REQUEST_RESET, requestBody('a@b.io'));
    }
    handler.mockClear();

    await post(app, REQUEST_RESET, requestBody('other@b.io'));

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('replaces the library success body with {}', async () => {
    const { app, handler } = harness();
    handler.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: true, message: 'If this email exists' })),
    );

    const response = await post(app, REQUEST_RESET, requestBody('a@b.io'));

    expect(await response.text()).toBe('{}');
  });

  it('does not limit POST /reset-password by email', async () => {
    const { app, handler } = harness();
    for (let i = 0; i < EMAIL_SEND_MAX + 2; i += 1) {
      await post(app, RESET, JSON.stringify({ newPassword: PASSWORD, token: 'tok3n' }));
    }

    expect(handler).toHaveBeenCalledTimes(EMAIL_SEND_MAX + 2);
  });

  it('answers a reset-password library 400 INVALID_TOKEN as invalid_token without an error log', async () => {
    const { app, handler, lines } = harness();
    handler.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'INVALID_TOKEN', message: 'Invalid token' }), {
        status: 400,
      }),
    );

    const response = await post(
      app,
      RESET,
      JSON.stringify({ newPassword: PASSWORD, token: 'tok3n' }),
    );

    expect(response.status).toBe(400);
    expect(await readError(response)).toEqual({
      error: { code: 'invalid_token', message: 'The reset link is invalid or has expired.' },
    });
    expect(lines.filter((line) => line['msg'] === 'auth_library_error')).toEqual([]);
  });

  it('names newPassword in a rejected reset password', async () => {
    const { app, handler } = harness();
    handler.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'PASSWORD_REJECTED_COMMON' }), { status: 400 }),
    );

    const response = await post(
      app,
      RESET,
      JSON.stringify({ newPassword: PASSWORD, token: 'tok3n' }),
    );

    expect((await readError(response)).error.details).toEqual([
      { path: 'newPassword', message: 'common' },
    ]);
  });

  it('forwards only the parsed reset body, without the query string', async () => {
    const { app, handler } = harness();

    await post(
      app,
      `${RESET}?token=fromquery`,
      JSON.stringify({ newPassword: PASSWORD, token: 'tok3n' }),
    );

    const request = handler.mock.calls[0]?.[0] as Request;
    expect(request.url).toBe(`${ORIGIN}${RESET}`);
    expect(await request.json()).toEqual({ newPassword: PASSWORD, token: 'tok3n' });
  });
});

describe('GET /api/auth/reset-password/:token', () => {
  it('forwards only the token and the fixed callback and answers a relative token redirect without cookies', async () => {
    const { app, handler } = harness();
    const library = new Response(null, {
      status: 302,
      headers: { Location: `${ORIGIN}/reset-password?token=tok3n` },
    });
    library.headers.append('Set-Cookie', 'x=1');
    handler.mockResolvedValueOnce(library);

    const response = await app.request(`${RESET_LINK}&junk=1`, { headers: { Cookie: 'z=1' } });

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/reset-password?token=tok3n');
    expect(response.headers.getSetCookie()).toEqual([]);
    const request = handler.mock.calls[0]?.[0] as Request;
    expect(request.method).toBe('GET');
    expect(request.url).toBe(`${ORIGIN}${RESET_LINK}`);
  });

  it('answers the library error redirect as the relative error redirect', async () => {
    const { app, handler } = harness();
    handler.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: `${ORIGIN}/reset-password?error=INVALID_TOKEN` },
      }),
    );

    const response = await app.request(RESET_LINK);

    expect(response.headers.get('location')).toBe('/reset-password?error=INVALID_TOKEN');
  });

  it('replaces a library redirect to another place with the error redirect', async () => {
    const { app, handler } = harness();
    handler.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { Location: 'https://evil.example/' } }),
    );

    const response = await app.request(RESET_LINK);

    expect(response.headers.get('location')).toBe('/reset-password?error=INVALID_TOKEN');
  });

  it.each([
    ['no callbackURL', `${RESET}/tok3n`],
    ['a repeated callbackURL', `${RESET_LINK}&callbackURL=%2Freset-password`],
    ['a foreign callbackURL', `${RESET}/tok3n?callbackURL=https%3A%2F%2Fevil.example`],
    ['a token of 257 characters', `${RESET}/${'a'.repeat(257)}?callbackURL=%2Freset-password`],
    ['a token with an encoded slash', `${RESET}/a%2Fb?callbackURL=%2Freset-password`],
  ])('redirects %s to the error page without calling the library', async (_, path) => {
    const { app, handler } = harness();

    const response = await app.request(path);

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/reset-password?error=INVALID_TOKEN');
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([RESET, `${RESET}/`, `${RESET}/a/b`])(
    'answers GET %s as not_found without calling the library',
    async (path) => {
      const { app, handler } = harness();

      const response = await app.request(path);

      expect(response.status).toBe(404);
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it('answers a library failure status like any other error', async () => {
    const { app, handler } = harness();
    handler.mockResolvedValueOnce(new Response(JSON.stringify({ code: 'X_Y' }), { status: 500 }));

    const response = await app.request(RESET_LINK);

    expect(response.status).toBe(500);
    expect((await readError(response)).error.code).toBe('internal_error');
  });
});

describe('the sign-in throttle on the sign-in route', () => {
  const body = JSON.stringify({ email: 'a@b.io', password: 'x' });
  const wrongPassword = () =>
    new Response(JSON.stringify({ code: 'INVALID_EMAIL_OR_PASSWORD' }), { status: 401 });

  function throttled() {
    let time = 1_000_000;
    const setup = harness({ signInThrottle: new SignInThrottle({ now: () => time }) });
    setup.handler.mockImplementation(() => Promise.resolve(wrongPassword()));
    return { ...setup, advance: (ms: number) => (time += ms) };
  }

  async function failTimes(setup: ReturnType<typeof throttled>, times: number) {
    for (let i = 0; i < times; i += 1) await post(setup.app, SIGN_IN, body);
  }

  it('answers a locked sign-in like a wrong password without calling the library', async () => {
    const setup = throttled();
    const wrong = await post(setup.app, SIGN_IN, body);
    await failTimes(setup, SIGN_IN_MAX_FAILURES - 1);
    setup.handler.mockClear();

    const locked = await post(setup.app, SIGN_IN, body);

    expect(setup.handler).not.toHaveBeenCalled();
    expect(locked.status).toBe(401);
    expect(await locked.text()).toBe(await wrong.text());
    expect(headersWithoutVolatile(locked)).toEqual(headersWithoutVolatile(wrong));
  });

  it('logs sign_in_locked once, on the failure that starts the lockout, with the request id only', async () => {
    const setup = throttled();
    await failTimes(setup, SIGN_IN_MAX_FAILURES + 3);

    const logged = setup.lines.filter((line) => line['msg'] === 'sign_in_locked');

    expect(logged).toEqual([
      {
        time: expect.any(String) as unknown,
        level: 'info',
        msg: 'sign_in_locked',
        requestId: expect.any(String) as unknown,
      },
    ]);
  });

  it('does not lock after 9 failures', async () => {
    const setup = throttled();
    await failTimes(setup, SIGN_IN_MAX_FAILURES - 1);
    setup.handler.mockClear();

    await post(setup.app, SIGN_IN, body);

    expect(setup.handler).toHaveBeenCalledTimes(1);
  });

  it('allows the sign-in again once the lockout is over', async () => {
    const setup = throttled();
    await failTimes(setup, SIGN_IN_MAX_FAILURES);
    setup.advance(SIGN_IN_LOCK_MS);
    setup.handler.mockClear();

    await post(setup.app, SIGN_IN, body);

    expect(setup.handler).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a 200', () => new Response('{}', { status: 200 })],
    [
      'a 403 email_not_verified',
      () => new Response(JSON.stringify({ code: 'EMAIL_NOT_VERIFIED' }), { status: 403 }),
    ],
  ])('resets the count on %s', async (_, answer) => {
    const setup = throttled();
    await failTimes(setup, SIGN_IN_MAX_FAILURES - 1);
    setup.handler.mockImplementationOnce(() => Promise.resolve(answer()));
    await post(setup.app, SIGN_IN, body);
    setup.handler.mockImplementation(() => Promise.resolve(wrongPassword()));
    await failTimes(setup, SIGN_IN_MAX_FAILURES - 1);
    setup.handler.mockClear();

    await post(setup.app, SIGN_IN, body);

    expect(setup.handler).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a 429', () => new Response('{}', { status: 429 })],
    ['a 500', () => new Response('{}', { status: 500 })],
    ['a 400', () => new Response(JSON.stringify({ code: 'VALIDATION_ERROR' }), { status: 400 })],
    [
      'a 401 with another code',
      () => new Response(JSON.stringify({ code: 'SOMETHING_ELSE' }), { status: 401 }),
    ],
  ])('does not count %s', async (_, answer) => {
    const setup = throttled();
    await failTimes(setup, SIGN_IN_MAX_FAILURES - 2);
    setup.handler.mockImplementationOnce(() => Promise.resolve(answer()));
    await post(setup.app, SIGN_IN, body);
    await post(setup.app, SIGN_IN, body);
    setup.handler.mockClear();

    await post(setup.app, SIGN_IN, body);

    expect(setup.handler).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a 429', () => new Response('{}', { status: 429 })],
    ['a 500', () => new Response('{}', { status: 500 })],
    ['a 400', () => new Response(JSON.stringify({ code: 'VALIDATION_ERROR' }), { status: 400 })],
    [
      'a 403 with another code',
      () => new Response(JSON.stringify({ code: 'INVALID_ORIGIN' }), { status: 403 }),
    ],
  ])('does not reset the count on %s', async (_, answer) => {
    const setup = throttled();
    await failTimes(setup, SIGN_IN_MAX_FAILURES - 1);
    setup.handler.mockImplementationOnce(() => Promise.resolve(answer()));
    await post(setup.app, SIGN_IN, body);
    await post(setup.app, SIGN_IN, body);
    setup.handler.mockClear();

    await post(setup.app, SIGN_IN, body);

    expect(setup.handler).not.toHaveBeenCalled();
  });

  it('answers a locked email with an invalid body as validation_failed', async () => {
    const setup = throttled();
    await failTimes(setup, SIGN_IN_MAX_FAILURES);

    const response = await post(setup.app, SIGN_IN, '{"email":"a@b.io"}');

    expect(response.status).toBe(400);
  });

  describe('with concurrent sign-ins', () => {
    function gated() {
      const setup = throttled();
      const gates: (() => void)[] = [];
      setup.handler.mockImplementation(
        () =>
          new Promise<Response>((resolve) => {
            gates.push(() => resolve(wrongPassword()));
          }),
      );
      return { ...setup, gates };
    }

    it('lets at most 10 of 20 concurrent wrong passwords reach the library and logs one lockout', async () => {
      const setup = gated();
      const requests = Array.from({ length: 20 }, () => post(setup.app, SIGN_IN, body));
      await vi.waitFor(() => expect(setup.gates).toHaveLength(SIGN_IN_MAX_FAILURES));

      setup.gates.forEach((open) => open());
      const answers = await Promise.all(requests);

      expect(setup.handler).toHaveBeenCalledTimes(SIGN_IN_MAX_FAILURES);
      expect(answers.every((answer) => answer.status === 401)).toBe(true);
      expect(setup.lines.filter((line) => line['msg'] === 'sign_in_locked')).toHaveLength(1);
    });

    it.each([
      ['a 400', () => new Response(JSON.stringify({ code: 'VALIDATION_ERROR' }), { status: 400 })],
      ['a 429', () => new Response('{}', { status: 429 })],
      ['a 500', () => new Response('{}', { status: 500 })],
      ['a thrown error', () => Promise.reject(new Error('boom'))],
    ])('gives the reservation back after %s', async (_, answer) => {
      const setup = throttled();
      setup.handler.mockImplementation(() => Promise.resolve(answer()));
      for (let i = 0; i < SIGN_IN_MAX_FAILURES + 2; i += 1) await post(setup.app, SIGN_IN, body);

      expect(setup.handler).toHaveBeenCalledTimes(SIGN_IN_MAX_FAILURES + 2);
    });
  });

  it('does not count a body that fails validation', async () => {
    const setup = throttled();
    await failTimes(setup, SIGN_IN_MAX_FAILURES - 1);
    await post(setup.app, SIGN_IN, '{"email":"a@b.io"}');
    setup.handler.mockClear();

    await post(setup.app, SIGN_IN, body);

    expect(setup.handler).toHaveBeenCalledTimes(1);
  });

  it('locks only the failing email', async () => {
    const setup = throttled();
    await failTimes(setup, SIGN_IN_MAX_FAILURES);
    setup.handler.mockClear();

    await post(setup.app, SIGN_IN, JSON.stringify({ email: 'other@b.io', password: 'x' }));

    expect(setup.handler).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the throttle is turned off', async () => {
    const setup = harness({ signInThrottle: false });
    setup.handler.mockImplementation(() => Promise.resolve(wrongPassword()));
    for (let i = 0; i < SIGN_IN_MAX_FAILURES + 2; i += 1) await post(setup.app, SIGN_IN, body);

    expect(setup.handler).toHaveBeenCalledTimes(SIGN_IN_MAX_FAILURES + 2);
    expect(setup.lines.filter((line) => line['msg'] === 'sign_in_locked')).toEqual([]);
  });

  it('writes no email into any log line', async () => {
    const setup = throttled();
    await failTimes(setup, SIGN_IN_MAX_FAILURES + 1);

    expect(JSON.stringify(setup.lines)).not.toContain('a@b.io');
  });
});

describe('retryAfterSeconds', () => {
  it('prefers X-Retry-After over Retry-After', () => {
    expect(retryAfterSeconds(new Headers({ 'X-Retry-After': '5', 'Retry-After': '9' }))).toBe('5');
  });
});

describe('GET /api/auth/verify-email', () => {
  const link = `${VERIFY}?token=tok.en&callbackURL=%2Fverify-email`;

  it('forwards only the token and the fixed callback and passes the redirect and cookie through', async () => {
    const { app, handler } = harness();
    const library = new Response(null, { status: 302, headers: { Location: '/verify-email' } });
    library.headers.append('Set-Cookie', 'synapse.session_token=abc; Path=/');
    handler.mockResolvedValueOnce(library);

    const response = await app.request(`${link}&junk=1`, { headers: { Cookie: 'z=1' } });

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/verify-email');
    expect(response.headers.getSetCookie()).toEqual(['synapse.session_token=abc; Path=/']);
    const request = handler.mock.calls[0]?.[0] as Request;
    expect(request.method).toBe('GET');
    expect(request.url).toBe(`${ORIGIN}${link}`);
  });

  it.each(['TOKEN_EXPIRED', 'INVALID_TOKEN', 'USER_NOT_FOUND'])(
    'passes the %s error redirect through',
    async (code) => {
      const { app, handler } = harness();
      handler.mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { Location: `/verify-email?error=${code}` } }),
      );

      const response = await app.request(link);

      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe(`/verify-email?error=${code}`);
    },
  );

  it.each([
    'https://evil.example/',
    '//evil.example',
    '/account',
    '/verify-email?error=OTHER',
    '/verify-email?error=INVALID_USER',
  ])('replaces the library redirect to %s with the invalid token redirect', async (location) => {
    const { app, handler } = harness();
    handler.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { Location: location } }),
    );

    const response = await app.request(link);

    expect(response.headers.get('location')).toBe('/verify-email?error=INVALID_TOKEN');
  });

  it('replaces a library redirect without a Location', async () => {
    const { app, handler } = harness();
    handler.mockResolvedValueOnce(new Response(null, { status: 302 }));

    const response = await app.request(link);

    expect(response.headers.get('location')).toBe('/verify-email?error=INVALID_TOKEN');
  });

  it.each([
    ['no token', `${VERIFY}?callbackURL=%2Fverify-email`],
    ['an empty token', `${VERIFY}?token=&callbackURL=%2Fverify-email`],
    ['a repeated token', `${VERIFY}?token=a&token=b&callbackURL=%2Fverify-email`],
    ['a long token', `${VERIFY}?token=${'a'.repeat(2049)}&callbackURL=%2Fverify-email`],
    ['no callbackURL', `${VERIFY}?token=a`],
    ['a foreign callbackURL', `${VERIFY}?token=a&callbackURL=https%3A%2F%2Fevil.example%2F`],
  ])('redirects %s to the invalid token page without calling the library', async (_, path) => {
    const { app, handler } = harness();

    const response = await app.request(path);

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/verify-email?error=INVALID_TOKEN');
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(handler).not.toHaveBeenCalled();
  });

  it('passes a non-redirect 2xx library answer through as it is (current behaviour)', async () => {
    const { app, handler } = harness();
    handler.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const response = await app.request(link);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: true });
  });

  it('rewrites a library failure status like any other error', async () => {
    const { app, handler } = harness();
    handler.mockResolvedValueOnce(new Response(JSON.stringify({ code: 'X_Y' }), { status: 500 }));

    const response = await app.request(link);

    expect(response.status).toBe(500);
    expect((await readError(response)).error.code).toBe('internal_error');
  });
});

function tokenWith(claims: Record<string, unknown>): string {
  return `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
}
const APPROVE_TOKEN = tokenWith({ requestType: 'change-email-confirmation' });
const VERIFY_TOKEN = tokenWith({ requestType: 'change-email-verification' });
const SIGN_UP_TOKEN = tokenWith({ email: 'a@b.io' });
const APPROVED = '/account?email=approved';
const CHANGED = '/account?email=changed';

function changeLink(token: string, callback: string): string {
  return `${VERIFY}?token=${token}&callbackURL=${encodeURIComponent(callback)}`;
}

describe('GET /api/auth/verify-email with change-email links', () => {
  it.each([
    [APPROVE_TOKEN, APPROVED],
    [VERIFY_TOKEN, CHANGED],
  ])(
    'forwards a token with its own callback and sends the browser to the callback',
    async (token, callback) => {
      const { app, handler } = harness();
      const library = new Response(null, { status: 302, headers: { Location: callback } });
      library.headers.append('Set-Cookie', 'synapse.session_token=abc; Path=/');
      handler.mockResolvedValueOnce(library);

      const response = await app.request(changeLink(token, callback));

      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe(callback);
      expect(response.headers.getSetCookie()).toEqual(['synapse.session_token=abc; Path=/']);
      expect((handler.mock.calls[0]?.[0] as Request).url).toBe(
        `${ORIGIN}${changeLink(token, callback)}`,
      );
    },
  );

  it.each([
    [
      'an approve token with the verify callback',
      APPROVE_TOKEN,
      CHANGED,
      '/account?error=INVALID_TOKEN',
    ],
    [
      'a verify token with the approve callback',
      VERIFY_TOKEN,
      APPROVED,
      '/account?error=INVALID_TOKEN',
    ],
    [
      'a sign-up token with the approve callback',
      SIGN_UP_TOKEN,
      APPROVED,
      '/account?error=INVALID_TOKEN',
    ],
    [
      'a sign-up token with the verify callback',
      SIGN_UP_TOKEN,
      CHANGED,
      '/account?error=INVALID_TOKEN',
    ],
    [
      'an unreadable token with the verify callback',
      'abc',
      CHANGED,
      '/account?error=INVALID_TOKEN',
    ],
    [
      'an approve token with the sign-up callback',
      APPROVE_TOKEN,
      '/verify-email',
      '/verify-email?error=INVALID_TOKEN',
    ],
    [
      'a verify token with the sign-up callback',
      VERIFY_TOKEN,
      '/verify-email',
      '/verify-email?error=INVALID_TOKEN',
    ],
  ])('refuses %s without calling the library', async (_, token, callback, location) => {
    const { app, handler } = harness();

    const response = await app.request(changeLink(token, callback));

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(location);
    expect(handler).not.toHaveBeenCalled();
  });

  it.each(['TOKEN_EXPIRED', 'INVALID_TOKEN', 'USER_NOT_FOUND', 'INVALID_USER'])(
    'turns the library error %s into /account?error=%s',
    async (code) => {
      const { app, handler } = harness();
      handler.mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { Location: `${APPROVED}&error=${code}` } }),
      );

      const response = await app.request(changeLink(APPROVE_TOKEN, APPROVED));

      expect(response.headers.get('location')).toBe(`/account?error=${code}`);
    },
  );

  it('redirects to the account error page when the library throws, without a JSON error', async () => {
    const { app, handler } = harness();
    handler.mockRejectedValueOnce(new Error('UNIQUE constraint failed: users.email'));

    const response = await app.request(changeLink(VERIFY_TOKEN, CHANGED));

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/account?error=INVALID_TOKEN');
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('logs one auth_library_error and redirects when the library answers with a 500', async () => {
    const { app, handler, lines } = harness();
    handler.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'FAILED_TO_UPDATE_USER' }), { status: 500 }),
    );

    const response = await app.request(changeLink(VERIFY_TOKEN, CHANGED));

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/account?error=INVALID_TOKEN');
    expect(lines.filter((line) => line['msg'] === 'auth_library_error')).toEqual([
      {
        time: expect.any(String) as unknown,
        level: 'error',
        msg: 'auth_library_error',
        requestId: expect.any(String) as unknown,
        status: 500,
        libraryCode: 'FAILED_TO_UPDATE_USER',
      },
    ]);
  });

  it('does not log a second time when the library threw', async () => {
    const { app, handler, lines } = harness();
    handler.mockRejectedValueOnce(new Error('boom'));

    await app.request(changeLink(VERIFY_TOKEN, CHANGED));

    expect(lines.filter((line) => line['msg'] === 'auth_library_error')).toHaveLength(1);
  });

  it('does not log when the library redirects', async () => {
    const { app, handler, lines } = harness();
    handler.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { Location: CHANGED } }),
    );

    await app.request(changeLink(VERIFY_TOKEN, CHANGED));

    expect(lines.filter((line) => line['msg'] === 'auth_library_error')).toEqual([]);
  });

  it('forwards the request id to the library on a link', async () => {
    const { app, handler } = harness();
    handler.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { Location: CHANGED } }),
    );

    const response = await app.request(changeLink(VERIFY_TOKEN, CHANGED), {
      headers: { 'X-Request-Id': 'req-123' },
    });

    expect((handler.mock.calls[0]?.[0] as Request).headers.get('X-Request-Id')).toBe('req-123');
    expect(response.headers.get('X-Request-Id')).toBe('req-123');
  });

  it.each([
    ['a repeated callbackURL', 'callbackURL=%2Fverify-email&callbackURL=%2Fverify-email'],
    ['no callbackURL', ''],
  ])(
    'sends a change-email token with %s to /account?error=INVALID_TOKEN without calling the library',
    async (_, callbacks) => {
      for (const token of [APPROVE_TOKEN, VERIFY_TOKEN]) {
        const { app, handler } = harness();

        const response = await app.request(`${VERIFY}?token=${token}&${callbacks}`);

        expect(response.status).toBe(302);
        expect(response.headers.get('location')).toBe('/account?error=INVALID_TOKEN');
        expect(handler).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    ['a repeated callbackURL', 'callbackURL=%2Fverify-email&callbackURL=%2Fverify-email'],
    ['no callbackURL', ''],
  ])(
    'keeps sending a sign-up, unreadable or claimless token with %s to /verify-email?error=INVALID_TOKEN',
    async (_, callbacks) => {
      for (const token of [SIGN_UP_TOKEN, 'abc']) {
        const { app, handler } = harness();

        const response = await app.request(`${VERIFY}?token=${token}&${callbacks}`);

        expect(response.headers.get('location')).toBe('/verify-email?error=INVALID_TOKEN');
        expect(handler).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    ['no token', `${VERIFY}?callbackURL=${encodeURIComponent(APPROVED)}`],
    ['a repeated token', `${VERIFY}?token=a&token=b&callbackURL=${encodeURIComponent(APPROVED)}`],
    [
      'a long token',
      `${VERIFY}?token=${'a'.repeat(2049)}&callbackURL=${encodeURIComponent(CHANGED)}`,
    ],
  ])('sends %s to the account error page without calling the library', async (_, path) => {
    const { app, handler } = harness();

    const response = await app.request(path);

    expect(response.headers.get('location')).toBe('/account?error=INVALID_TOKEN');
    expect(handler).not.toHaveBeenCalled();
  });

  it('keeps no Location of the library when it is a foreign one', async () => {
    const { app, handler } = harness();
    handler.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { Location: 'https://evil.example/account' } }),
    );

    const response = await app.request(changeLink(APPROVE_TOKEN, APPROVED));

    expect(response.headers.get('location')).toBe('/account?error=INVALID_TOKEN');
  });
});

describe('the account routes', () => {
  const signedIn: SessionLookup = {
    user: { id: 'u1', email: 'ada@example.com', displayName: 'Ada', emailVerified: true },
    session: { id: 's1', userId: 'u1', expiresAt: new Date('2027-01-19T10:00:00.000Z') },
    headers: new Headers(),
  };
  const validBodies: [string, unknown][] = [
    [
      CHANGE_PASSWORD,
      { currentPassword: 'old one', newPassword: PASSWORD, revokeOtherSessions: true },
    ],
    [UPDATE_USER, { name: 'Grace' }],
    [CHANGE_EMAIL, { newEmail: 'new@example.com', callbackURL: CHANGED }],
    [DELETE_USER, { password: 'old one' }],
  ];

  it.each(validBodies)(
    'answers %s with unauthenticated and no library call without a session',
    async (path, body) => {
      const { app, handler } = harness();

      const response = await post(app, path, JSON.stringify(body));

      expect(response.status).toBe(401);
      expect(await readError(response)).toEqual({
        error: { code: 'unauthenticated', message: 'Authentication required.' },
      });
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it.each(validBodies)(
    'answers %s without a session before it validates the body',
    async (path) => {
      const { app } = harness();

      const response = await post(app, path, 'not json');

      expect(response.status).toBe(401);
    },
  );

  it.each(validBodies)('forwards %s with a session and answers {}', async (path, body) => {
    const { app, handler, getSession } = harness();
    getSession.mockResolvedValue(signedIn);

    const response = await post(app, path, JSON.stringify(body));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});
    expect(await (handler.mock.calls[0]?.[0] as Request).json()).toEqual(body);
  });

  it.each([['ada@example.com'], [' ADA@Example.com ']])(
    'refuses change-email to the current address %s on newEmail without calling the library',
    async (newEmail) => {
      const { app, handler, getSession } = harness();
      getSession.mockResolvedValue(signedIn);

      const response = await post(
        app,
        CHANGE_EMAIL,
        JSON.stringify({ newEmail, callbackURL: CHANGED }),
      );

      expect(response.status).toBe(400);
      const error = await readError(response);
      expect(error.error.code).toBe('validation_failed');
      expect(error.error.details?.[0]?.path).toBe('newEmail');
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it('answers a short newPassword on change-password as password_rejected too_short', async () => {
    const { app, handler, getSession } = harness();
    getSession.mockResolvedValue(signedIn);

    const response = await post(
      app,
      CHANGE_PASSWORD,
      JSON.stringify({ currentPassword: 'old', newPassword: 'short', revokeOtherSessions: true }),
    );

    expect(response.status).toBe(400);
    expect(passwordRejectedError.parse(await response.json()).error.details).toEqual([
      { path: 'newPassword', message: 'too_short' },
    ]);
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([
    [UPDATE_USER, { name: 'Grace', email: 'x@example.com' }],
    [UPDATE_USER, {}],
    [DELETE_USER, { password: 'x', userId: 'u2' }],
    [CHANGE_PASSWORD, { currentPassword: 'x', newPassword: PASSWORD, revokeOtherSessions: false }],
    [CHANGE_EMAIL, { newEmail: 'new@example.com', callbackURL: '/other' }],
  ])('refuses the body of %s that the strict schema does not allow', async (path, body) => {
    const { app, handler, getSession } = harness();
    getSession.mockResolvedValue(signedIn);

    const response = await post(app, path, JSON.stringify(body));

    const json: unknown = await response.json();
    expect(response.status).toBe(400);
    expect(ApiError.parse(json).error.code).toBe('validation_failed');
    expect(JSON.stringify(json)).not.toContain('userId');
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([CHANGE_PASSWORD, DELETE_USER])(
    'answers a library INVALID_PASSWORD on %s as invalid_current_password',
    async (path) => {
      const { app, handler, getSession, lines } = harness();
      getSession.mockResolvedValue(signedIn);
      handler.mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 'INVALID_PASSWORD' }), { status: 400 }),
      );
      const body =
        path === DELETE_USER
          ? { password: 'x' }
          : { currentPassword: 'x', newPassword: PASSWORD, revokeOtherSessions: true };

      const response = await post(app, path, JSON.stringify(body));

      expect(response.status).toBe(400);
      expect(await readError(response)).toEqual({
        error: { code: 'invalid_current_password', message: 'Current password is incorrect.' },
      });
      expect(lines.filter((line) => line['msg'] === 'auth_library_error')).toEqual([]);
    },
  );
});

describe('GET /api/me', () => {
  const found: SessionLookup = {
    user: { id: 'u1', email: 'ada@example.com', displayName: 'Ada', emailVerified: true },
    session: { id: 's1', userId: 'u1', expiresAt: new Date('2027-01-19T10:00:00.000Z') },
    headers: new Headers(),
  };

  it('returns the user and the session expiry with no-store', async () => {
    const { app, getSession } = harness();
    getSession.mockResolvedValueOnce(found);

    const response = await app.request('/api/me', { headers: { Cookie: 'x=y' } });

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(meResponse.parse(await response.json())).toEqual({
      user: { id: 'u1', email: 'ada@example.com', displayName: 'Ada', emailVerified: true },
      sessionExpiresAt: '2027-01-19T10:00:00.000Z',
    });
    expect((getSession.mock.calls[0]?.[0] as Headers).get('cookie')).toBe('x=y');
  });

  it('answers unauthenticated with no-store when there is no session', async () => {
    const { app } = harness();

    const response = await app.request('/api/me');

    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await readError(response)).toEqual({
      error: { code: 'unauthenticated', message: 'Authentication required.' },
    });
  });

  it('appends the refreshed session cookie', async () => {
    const { app, getSession } = harness();
    getSession.mockResolvedValueOnce({
      ...found,
      headers: new Headers([['Set-Cookie', 'synapse.session_token=new; Path=/']]),
    });

    const response = await app.request('/api/me');

    expect(response.headers.getSetCookie()).toEqual(['synapse.session_token=new; Path=/']);
  });
});

const INVITE_T = 'q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7k8l9z0x1c';
const INVITE_C = `/verify-email?next=%2Finvite%2F${INVITE_T}`;
const INVITE_NEXT = `%2Finvite%2F${INVITE_T}`;
const inviteLink = (token: string, callback = INVITE_C): string => changeLink(token, callback);

describe('the invite callback helpers', () => {
  it.each([
    [undefined, true],
    ['change-email-confirmation', false],
    ['change-email-verification', false],
  ])('pairs the invite callback with the claim %s as %s', (requestType, expected) => {
    expect(callbackMatchesRequestType(INVITE_C, requestType)).toBe(expected);
  });

  it('keeps next after the error parameter for an invite callback', () => {
    expect(verifyErrorLocation(INVITE_C, 'TOKEN_EXPIRED')).toBe(
      `/verify-email?error=TOKEN_EXPIRED&next=${INVITE_NEXT}`,
    );
  });

  it('parseVerifyQuery returns an invite callback as given', () => {
    const query = parseVerifyQuery(
      new URLSearchParams(`token=t&callbackURL=${encodeURIComponent(INVITE_C)}`),
    );

    expect(query).toEqual({ token: 't', callback: INVITE_C });
  });

  it.each([
    ['a 44-character token', `${INVITE_C}x`],
    ['a double encoded one', INVITE_C.replace(/%2F/g, '%252F')],
    ['an extra parameter', `${INVITE_C}&x=1`],
  ])('parseVerifyQuery refuses an invite callback with %s', (_label, callback) => {
    const search = new URLSearchParams(`token=t&callbackURL=${encodeURIComponent(callback)}`);

    expect(parseVerifyQuery(search)).toBeUndefined();
  });

  it.each([
    [INVITE_C, INVITE_C],
    [`${ORIGIN}${INVITE_C}`, INVITE_C],
    [`${INVITE_C}&error=TOKEN_EXPIRED`, `/verify-email?error=TOKEN_EXPIRED&next=${INVITE_NEXT}`],
    [
      '/verify-email?error=USER_NOT_FOUND',
      `/verify-email?error=USER_NOT_FOUND&next=${INVITE_NEXT}`,
    ],
    ['/verify-email?error=OTHER', `/verify-email?error=INVALID_TOKEN&next=${INVITE_NEXT}`],
    ['/verify-email', `/verify-email?error=INVALID_TOKEN&next=${INVITE_NEXT}`],
    ['/account?error=TOKEN_EXPIRED', `/verify-email?error=INVALID_TOKEN&next=${INVITE_NEXT}`],
    [
      'https://evil.example/verify-email?error=TOKEN_EXPIRED',
      `/verify-email?error=INVALID_TOKEN&next=${INVITE_NEXT}`,
    ],
    ['http://', `/verify-email?error=INVALID_TOKEN&next=${INVITE_NEXT}`],
    [null, `/verify-email?error=INVALID_TOKEN&next=${INVITE_NEXT}`],
  ])('turns the library location %s into %s', (location, expected) => {
    expect(inviteRedirectFor(location, INVITE_C, ORIGIN)).toBe(expected);
  });
});

describe('GET /api/auth/verify-email with an invite callback', () => {
  it('forwards the exact callback and redirects to it with the cookie', async () => {
    const { app, handler } = harness();
    const library = new Response(null, { status: 302, headers: { Location: INVITE_C } });
    library.headers.append('Set-Cookie', 'synapse.session_token=abc; Path=/');
    handler.mockResolvedValueOnce(library);

    const response = await app.request(inviteLink(SIGN_UP_TOKEN));

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(INVITE_C);
    expect(response.headers.getSetCookie()).toEqual(['synapse.session_token=abc; Path=/']);
    const request = handler.mock.calls[0]?.[0] as Request;
    expect(new URL(request.url).searchParams.getAll('callbackURL')).toEqual([INVITE_C]);
  });

  it.each(['TOKEN_EXPIRED', 'INVALID_TOKEN', 'USER_NOT_FOUND'])(
    'keeps next on the %s error redirect',
    async (code) => {
      const { app, handler } = harness();
      handler.mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { Location: `${INVITE_C}&error=${code}` } }),
      );

      const response = await app.request(inviteLink(SIGN_UP_TOKEN));

      expect(response.headers.get('location')).toBe(
        `/verify-email?error=${code}&next=${INVITE_NEXT}`,
      );
    },
  );

  it('sends a library redirect elsewhere to the invalid token page with next', async () => {
    const { app, handler } = harness();
    handler.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { Location: 'https://evil.example/' } }),
    );

    const response = await app.request(inviteLink(SIGN_UP_TOKEN));

    expect(response.headers.get('location')).toBe(
      `/verify-email?error=INVALID_TOKEN&next=${INVITE_NEXT}`,
    );
  });

  it.each([APPROVE_TOKEN, VERIFY_TOKEN])(
    'refuses a change-email token without calling the library or going to /account',
    async (token) => {
      const { app, handler } = harness();

      const response = await app.request(inviteLink(token));

      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe(
        `/verify-email?error=INVALID_TOKEN&next=${INVITE_NEXT}`,
      );
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['no token', `${VERIFY}?callbackURL=${encodeURIComponent(INVITE_C)}`],
    ['two tokens', `${VERIFY}?token=a&token=b&callbackURL=${encodeURIComponent(INVITE_C)}`],
    [
      'a token over 2048 characters',
      `${VERIFY}?token=${'a'.repeat(2049)}&callbackURL=${encodeURIComponent(INVITE_C)}`,
    ],
  ])('keeps next when %s is refused before the library', async (_label, path) => {
    const { app, handler } = harness();

    const response = await app.request(path);

    expect(response.headers.get('location')).toBe(
      `/verify-email?error=INVALID_TOKEN&next=${INVITE_NEXT}`,
    );
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([
    ['a 44-character token', `${INVITE_C}x`],
    ['double encoding', INVITE_C.replace(/%2F/g, '%252F')],
    ['an extra parameter', `${INVITE_C}&x=1`],
  ])('treats %s as an unknown callback without next', async (_label, callback) => {
    const { app, handler } = harness();

    const response = await app.request(inviteLink(SIGN_UP_TOKEN, callback));

    expect(response.headers.get('location')).toBe('/verify-email?error=INVALID_TOKEN');
    expect(handler).not.toHaveBeenCalled();
  });

  it('treats two callbackURL parameters as an unknown callback without next', async () => {
    const { app, handler } = harness();
    const encoded = encodeURIComponent(INVITE_C);

    const response = await app.request(
      `${VERIFY}?token=${SIGN_UP_TOKEN}&callbackURL=${encoded}&callbackURL=${encoded}`,
    );

    expect(response.headers.get('location')).toBe('/verify-email?error=INVALID_TOKEN');
    expect(handler).not.toHaveBeenCalled();
  });

  it('answers a non-redirect library answer as for the plain callback', async () => {
    const { app, handler } = harness();
    handler.mockResolvedValueOnce(new Response(JSON.stringify({ code: 'X_Y' }), { status: 500 }));

    const response = await app.request(inviteLink(SIGN_UP_TOKEN));

    expect(response.status).toBe(500);
    expect((await readError(response)).error.code).toBe('internal_error');
  });
});
