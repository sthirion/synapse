import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';
import type { MailMessage, MailService } from '../mail/types.js';
import { createTestDatabase } from '../test-support.js';
import {
  ALLOWED_AUTH_ROUTES,
  buildChangeEmailUrl,
  buildResetUrl,
  buildVerificationUrl,
  createAuthGateway,
  createAuthOptions,
  createLibraryLogger,
  createMailCallbacks,
  hashPasswordNfkc,
  requestTypeOf,
  verificationCallbackOf,
  verifyPasswordNfkc,
  type Auth,
} from './auth.js';
import { EMAIL_SEND_MAX, EmailSendLimiter } from './limits.js';
import type { PasswordPolicy } from './password-policy.js';

const ORIGIN = 'http://localhost:3300';
const SECRET = 'auth-test-secret-0123456789-abcdefghijkl';
const USER = { id: 'user-1', email: 'ada@example.com', name: 'Ada' };

function captureLogger() {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({
    level: 'debug',
    write: (line) => lines.push(JSON.parse(line) as Record<string, unknown>),
  });
  return { logger, lines };
}

function configFor(nodeEnv: 'development' | 'test' | 'production' = 'test') {
  const smtp =
    nodeEnv === 'production'
      ? {
          MAIL_TRANSPORT: 'smtp',
          MAIL_FROM: 'no-reply@example.com',
          SMTP_HOST: 'smtp.example.com',
          SMTP_PORT: '587',
          SMTP_SECURE: 'false',
          SMTP_USER: 'u',
          SMTP_PASSWORD: 'p',
        }
      : {};
  const dataDir = nodeEnv === 'production' ? { DATA_DIR: '/srv/data' } : {};
  return loadConfig({
    NODE_ENV: nodeEnv,
    PUBLIC_ORIGIN: ORIGIN,
    AUTH_SECRET: SECRET,
    ...smtp,
    ...dataDir,
  });
}

const stubPolicy: PasswordPolicy = { check: () => Promise.resolve(undefined) };

function stubMail(send: MailService['send'] = () => Promise.resolve()) {
  const sent: MailMessage[] = [];
  const mail: MailService = {
    send: (message) => {
      sent.push(message);
      return send(message);
    },
  };
  return { mail, sent };
}

function options(nodeEnv: 'development' | 'test' | 'production' = 'test') {
  const { logger } = captureLogger();
  return createAuthOptions(
    configFor(nodeEnv),
    createTestDatabase().db,
    stubMail().mail,
    logger,
    stubPolicy,
  );
}

describe('createAuthOptions', () => {
  it('sets the base URL, path, secret and the one trusted origin', () => {
    const result = options();
    expect(result).toMatchObject({
      baseURL: ORIGIN,
      basePath: '/api/auth',
      secret: SECRET,
      trustedOrigins: [ORIGIN],
    });
  });

  it('enables change-email and delete-user', () => {
    const { user } = options();
    expect(user?.changeEmail?.enabled).toBe(true);
    expect(user?.deleteUser?.enabled).toBe(true);
  });

  it('wires changeEmail.sendChangeEmailConfirmation to the approve mail', async () => {
    const { mail, sent } = stubMail();
    const result = createAuthOptions(
      configFor(),
      createTestDatabase().db,
      mail,
      captureLogger().logger,
      stubPolicy,
    );

    await result.user?.changeEmail?.sendChangeEmailConfirmation?.({
      user: { ...USER, emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
      newEmail: 'new@example.com',
      url: 'ignored',
      token: 'tok.en',
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'change-email-approve', to: 'ada@example.com' });
  });

  it('wires deleteUser.afterDelete to the account-deleted mail', async () => {
    const { mail, sent } = stubMail();
    const result = createAuthOptions(
      configFor(),
      createTestDatabase().db,
      mail,
      captureLogger().logger,
      stubPolicy,
    );

    await result.user?.deleteUser?.afterDelete?.({
      ...USER,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'account-deleted', to: 'ada@example.com' });
  });

  it.each([
    ['reports the deleted user id', false],
    ['still sends the mail when the cleanup throws', true],
  ])('afterDelete %s', async (_name, fails) => {
    const { logger, lines } = captureLogger();
    const { mail, sent } = stubMail();
    const onUserDeleted = vi.fn(() => {
      if (fails) throw new Error('cleanup');
    });
    const result = createAuthOptions(
      configFor(),
      createTestDatabase().db,
      mail,
      logger,
      stubPolicy,
      { onUserDeleted },
    );

    await result.user?.deleteUser?.afterDelete?.({
      ...USER,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    expect(onUserDeleted).toHaveBeenCalledWith('user-1');
    expect(sent).toHaveLength(1);
    expect(lines.filter((line) => line['msg'] === 'account_cleanup_failed')).toHaveLength(
      fails ? 1 : 0,
    );
  });

  it('passes the email send limiter and the request id to the approve mail callback', async () => {
    const { logger, lines } = captureLogger();
    const { mail, sent } = stubMail();
    const result = createAuthOptions(
      configFor(),
      createTestDatabase().db,
      mail,
      logger,
      stubPolicy,
      { emailSendLimiter: new EmailSendLimiter() },
    );
    const data = {
      user: { ...USER, emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
      newEmail: 'new@example.com',
      url: 'ignored',
      token: 'tok.en',
    };
    const request = new Request(ORIGIN, { headers: { 'X-Request-Id': 'req-1' } });

    for (let i = 0; i <= EMAIL_SEND_MAX; i += 1) {
      await result.user?.changeEmail?.sendChangeEmailConfirmation?.(data, request);
    }

    expect(sent).toHaveLength(EMAIL_SEND_MAX);
    expect(lines).toEqual([
      expect.objectContaining({
        msg: 'email_send_limited',
        route: 'change-email',
        requestId: 'req-1',
      }),
    ]);
  });

  it('passes the email send limiter to the change-email verify mail callback', async () => {
    const { logger, lines } = captureLogger();
    const { mail, sent } = stubMail();
    const result = createAuthOptions(
      configFor(),
      createTestDatabase().db,
      mail,
      logger,
      stubPolicy,
      { emailSendLimiter: new EmailSendLimiter() },
    );
    const data = {
      user: { ...USER, emailVerified: false, createdAt: new Date(), updatedAt: new Date() },
      url: 'ignored',
      token: `h.${Buffer.from('{"requestType":"change-email-verification"}').toString('base64url')}.s`,
    };

    for (let i = 0; i <= EMAIL_SEND_MAX; i += 1) {
      await result.emailVerification?.sendVerificationEmail?.(data);
    }

    expect(sent).toHaveLength(EMAIL_SEND_MAX);
    expect(sent[0]).toMatchObject({ kind: 'change-email-verify' });
    expect(lines).toEqual([expect.objectContaining({ msg: 'email_send_limited' })]);
  });

  it('does not set the delete-account verification mail, so a correct password deletes at once', () => {
    expect(options().user?.deleteUser?.sendDeleteAccountVerification).toBeUndefined();
  });

  it('maps the display name and hashes verification identifiers', () => {
    const result = options();
    expect(result.user?.fields).toEqual({ name: 'displayName' });
    expect(result.verification?.storeIdentifier).toBe('hashed');
  });

  it('requires a verified email and uses library length bounds that never reject shared-schema passwords', () => {
    const { emailAndPassword } = options();
    expect(emailAndPassword).toMatchObject({
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 1,
      maxPasswordLength: 1024,
    });
    expect(emailAndPassword?.password?.hash).toBe(hashPasswordNfkc);
    expect(emailAndPassword?.password?.verify).toBe(verifyPasswordNfkc);
    expect(emailAndPassword?.onExistingUserSignUp).toBeTypeOf('function');
  });

  it('sends verification mail on sign-up and sign-in and signs in after verification for 24 hours', () => {
    expect(options().emailVerification).toMatchObject({
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: 86_400,
    });
  });

  it('sets reset tokens to 30 minutes, revokes sessions on reset and wires the reset mail', async () => {
    const { logger } = captureLogger();
    const { mail, sent } = stubMail();
    const result = createAuthOptions(
      configFor(),
      createTestDatabase().db,
      mail,
      logger,
      stubPolicy,
    );

    expect(result.emailAndPassword).toMatchObject({
      resetPasswordTokenExpiresIn: 1800,
      revokeSessionsOnPasswordReset: true,
    });
    await result.emailAndPassword?.sendResetPassword?.({
      user: { ...USER, emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
      url: 'ignored',
      token: 'rEs3t',
    });
    expect(sent[0]).toMatchObject({ kind: 'reset-password', to: 'ada@example.com' });
  });

  it('keeps sessions 30 days, refreshes after a day and disables the cookie cache', () => {
    expect(options().session).toEqual({
      expiresIn: 2_592_000,
      updateAge: 86_400,
      cookieCache: { enabled: false },
    });
  });

  it.each([
    ['production', true],
    ['test', false],
    ['development', false],
  ] as const)('sets the secure cookie flag for %s to %s', (nodeEnv, secure) => {
    expect(options(nodeEnv).advanced?.useSecureCookies).toBe(secure);
  });

  it('sets the cookie prefix, attributes, IP header and uuid ids', () => {
    expect(options().advanced).toMatchObject({
      cookiePrefix: 'synapse',
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax' },
      ipAddress: { ipAddressHeaders: ['x-forwarded-for'] },
      database: { generateId: 'uuid' },
    });
  });

  it('registers the password hook, built from the given policy, before every endpoint', async () => {
    const { logger } = captureLogger();
    const rejecting: PasswordPolicy = { check: () => Promise.resolve('common') };
    const result = createAuthOptions(
      configFor(),
      createTestDatabase().db,
      stubMail().mail,
      logger,
      rejecting,
    );
    const before = result.hooks?.before as unknown as (ctx: unknown) => Promise<unknown>;

    const error = await before({
      path: '/sign-up/email',
      body: { password: 'whatever-it-is-123' },
      headers: new Headers(),
      context: {},
    }).catch((thrown: unknown) => thrown);

    expect(error).toMatchObject({ statusCode: 400, body: { code: 'PASSWORD_REJECTED_COMMON' } });
  });

  it('turns the library limiter on with database storage and the story rules by default', () => {
    expect(options().rateLimit).toEqual({
      enabled: true,
      storage: 'database',
      window: 10,
      max: 100,
      customRules: {
        '/sign-in/email': { window: 60, max: 5 },
        '/sign-up/email': { window: 60, max: 3 },
        '/send-verification-email': { window: 60, max: 3 },
        '/request-password-reset': { window: 60, max: 3 },
        '/reset-password': { window: 60, max: 5 },
        '/change-email': { window: 60, max: 3 },
        '/change-password': { window: 60, max: 5 },
        '/delete-user': { window: 60, max: 5 },
      },
    });
  });

  it.each(['production', 'development'] as const)('keeps the limiter on in %s', (nodeEnv) => {
    expect(options(nodeEnv).rateLimit?.enabled).toBe(true);
  });

  it('turns the library limiter off only when the test seam asks', () => {
    const { logger } = captureLogger();
    const result = createAuthOptions(
      configFor(),
      createTestDatabase().db,
      stubMail().mail,
      logger,
      stubPolicy,
      { rateLimitEnabled: false },
    );

    expect(result.rateLimit?.enabled).toBe(false);
  });

  it('turns telemetry off', () => {
    expect(options().telemetry).toEqual({ enabled: false });
  });

  it('carries the library logger: warn level, and warn lines reach the app logger as auth_library_log', () => {
    const { logger, lines } = captureLogger();
    const result = createAuthOptions(
      configFor(),
      createTestDatabase().db,
      stubMail().mail,
      logger,
      stubPolicy,
    );

    result.logger?.log?.('warn', 'text with ada@example.com');

    expect(result.logger?.level).toBe('warn');
    expect(lines).toEqual([expect.objectContaining({ level: 'warn', msg: 'auth_library_log' })]);
    expect(JSON.stringify(lines)).not.toContain('ada@example.com');
  });

  it('wires emailVerification.sendVerificationEmail to the verify-email mail callback', async () => {
    const { logger } = captureLogger();
    const { mail, sent } = stubMail();
    const result = createAuthOptions(
      configFor(),
      createTestDatabase().db,
      mail,
      logger,
      stubPolicy,
    );

    await result.emailVerification?.sendVerificationEmail?.({
      user: { ...USER, emailVerified: false, createdAt: new Date(), updatedAt: new Date() },
      url: 'ignored',
      token: 'tok.en',
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'verify-email', to: 'ada@example.com' });
    expect(sent[0]?.text).toContain('token=tok.en&callbackURL=%2Fverify-email');
  });
});

describe('ALLOWED_AUTH_ROUTES', () => {
  it('lists exactly the twelve routes', () => {
    expect(ALLOWED_AUTH_ROUTES.map((route) => `${route.method} ${route.path}`)).toEqual([
      'POST /api/auth/sign-up/email',
      'POST /api/auth/sign-in/email',
      'POST /api/auth/sign-out',
      'POST /api/auth/send-verification-email',
      'GET /api/auth/verify-email',
      'POST /api/auth/request-password-reset',
      'GET /api/auth/reset-password/:token',
      'POST /api/auth/reset-password',
      'POST /api/auth/change-password',
      'POST /api/auth/update-user',
      'POST /api/auth/change-email',
      'POST /api/auth/delete-user',
    ]);
  });
});

describe('password hashing', () => {
  it('stores a hash that is neither the password nor its NFKC form', async () => {
    const hash = await hashPasswordNfkc('ﬁsh and chips please 123');
    expect(hash).not.toContain('ﬁsh');
    expect(hash).not.toContain('fish and chips');
  });

  it('verifies a password spelled with a ligature against its plain spelling', async () => {
    const hash = await hashPasswordNfkc('ﬁsh and chips please 123');
    expect(await verifyPasswordNfkc({ hash, password: 'fish and chips please 123' })).toBe(true);
  });

  it('verifies the plain spelling against a hash made from the ligature spelling and back', async () => {
    const hash = await hashPasswordNfkc('fish and chips please 123');
    expect(await verifyPasswordNfkc({ hash, password: 'ﬁsh and chips please 123' })).toBe(true);
  });

  it('rejects a different password', async () => {
    const hash = await hashPasswordNfkc('correct horse battery');
    expect(await verifyPasswordNfkc({ hash, password: 'correct horse batterz' })).toBe(false);
  });
});

describe('buildVerificationUrl', () => {
  it('builds the fixed link with the token and the encoded callback', () => {
    expect(buildVerificationUrl(ORIGIN, 'a.b-c_d')).toBe(
      `${ORIGIN}/api/auth/verify-email?token=a.b-c_d&callbackURL=%2Fverify-email`,
    );
  });

  it('encodes a token with reserved characters', () => {
    expect(buildVerificationUrl(ORIGIN, 'a&b=c')).toContain('token=a%26b%3Dc&');
  });
});

describe('buildResetUrl', () => {
  it('builds the fixed link with the token in the path and the encoded callback', () => {
    expect(buildResetUrl(ORIGIN, 'aB3dE')).toBe(
      `${ORIGIN}/api/auth/reset-password/aB3dE?callbackURL=%2Freset-password`,
    );
  });

  it('encodes a token with reserved characters', () => {
    expect(buildResetUrl(ORIGIN, 'a/b?c')).toContain('/reset-password/a%2Fb%3Fc?');
  });
});

describe('buildChangeEmailUrl', () => {
  it('builds the link with the token and the encoded callback', () => {
    expect(buildChangeEmailUrl(ORIGIN, 'a.b', '/account?email=approved')).toBe(
      `${ORIGIN}/api/auth/verify-email?token=a.b&callbackURL=%2Faccount%3Femail%3Dapproved`,
    );
  });
});

describe('requestTypeOf', () => {
  const token = (claims: unknown) =>
    `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

  it('reads the requestType claim', () => {
    expect(requestTypeOf(token({ requestType: 'change-email-verification' }))).toBe(
      'change-email-verification',
    );
  });

  it.each([
    ['a token without the claim', token({ email: 'a@b.io' })],
    ['a claim that is not a string', token({ requestType: 5 })],
    ['a null payload', token(null)],
    ['a token with two parts', 'a.b'],
    ['a token with an empty payload', 'a..c'],
    ['a payload that is not JSON', `a.${Buffer.from('nope').toString('base64url')}.c`],
    ['an empty string', ''],
  ])('returns nothing for %s', (_, value) => {
    expect(requestTypeOf(value)).toBeUndefined();
  });
});

describe('change-email mail callbacks', () => {
  const approveToken = `h.${Buffer.from('{"requestType":"change-email-confirmation"}').toString('base64url')}.s`;
  const verifyToken = `h.${Buffer.from('{"requestType":"change-email-verification"}').toString('base64url')}.s`;
  const NEW_USER = { ...USER, email: 'new@example.com' };

  it('sendChangeEmailConfirmation sends change-email-approve to the current address with the approve link', async () => {
    const { logger } = captureLogger();
    const { mail, sent } = stubMail();

    await createMailCallbacks(configFor(), mail, logger).sendChangeEmailConfirmation({
      user: USER,
      token: approveToken,
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'ada@example.com', kind: 'change-email-approve' });
    expect(sent[0]?.text).toContain(
      `${ORIGIN}/api/auth/verify-email?token=${approveToken}&callbackURL=%2Faccount%3Femail%3Dapproved`,
    );
  });

  it('sendVerificationEmail sends change-email-verify to the new address for a change-email token', async () => {
    const { logger } = captureLogger();
    const { mail, sent } = stubMail();

    await createMailCallbacks(configFor(), mail, logger).sendVerificationEmail({
      user: NEW_USER,
      token: verifyToken,
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'new@example.com', kind: 'change-email-verify' });
    expect(sent[0]?.text).toContain(
      `token=${verifyToken}&callbackURL=%2Faccount%3Femail%3Dchanged`,
    );
  });

  it('afterDelete sends one account-deleted mail without a link', async () => {
    const { logger } = captureLogger();
    const { mail, sent } = stubMail();

    await createMailCallbacks(configFor(), mail, logger).afterDelete(USER);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: 'ada@example.com',
      kind: 'account-deleted',
      userId: 'user-1',
    });
    expect(sent[0]?.text).not.toContain('http');
  });

  it('afterDelete leaves a failing send as a warning with kind and userId only', async () => {
    const { logger, lines } = captureLogger();
    const { mail } = stubMail(() => Promise.reject(new Error('smtp said ada@example.com')));

    await createMailCallbacks(configFor(), mail, logger).afterDelete(USER);
    await vi.waitFor(() => expect(lines).toHaveLength(1));

    expect(lines[0]).toMatchObject({ msg: 'mail_send_failed', kind: 'account-deleted' });
    expect(JSON.stringify(lines)).not.toContain('ada@example.com');
  });

  it.each([
    [
      'approve mail',
      (callbacks: ReturnType<typeof createMailCallbacks>) =>
        callbacks.sendChangeEmailConfirmation({ user: USER, token: approveToken }),
    ],
    [
      'verify mail',
      (callbacks: ReturnType<typeof createMailCallbacks>) =>
        callbacks.sendVerificationEmail({ user: USER, token: verifyToken }),
    ],
  ])(
    'sends no %s after the recipient used three in the hour and logs only the route',
    async (_, run) => {
      const { logger, lines } = captureLogger();
      const { mail, sent } = stubMail();
      const limiter = new EmailSendLimiter();
      const callbacks = createMailCallbacks(configFor(), mail, logger, limiter);
      for (let i = 0; i < EMAIL_SEND_MAX; i += 1) await run(callbacks);

      await run(callbacks);

      expect(sent).toHaveLength(EMAIL_SEND_MAX);
      expect(lines).toEqual([
        expect.objectContaining({
          level: 'info',
          msg: 'email_send_limited',
          route: 'change-email',
        }),
      ]);
      expect(JSON.stringify(lines)).not.toContain('ada@example.com');
    },
  );

  it.each([
    ['a missing request', undefined],
    ['an unsafe request id', new Request(ORIGIN, { headers: { 'X-Request-Id': 'bad id!' } })],
    ['no request id header', new Request(ORIGIN)],
  ])('leaves requestId out of the limited line for %s', async (_, request) => {
    const { logger, lines } = captureLogger();
    const { mail } = stubMail();
    const callbacks = createMailCallbacks(configFor(), mail, logger, new EmailSendLimiter());
    for (let i = 0; i <= EMAIL_SEND_MAX; i += 1) {
      await callbacks.sendChangeEmailConfirmation({ user: USER, token: approveToken }, request);
    }

    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toHaveProperty('requestId');
  });

  it('does not count a sign-up verification mail against the change-email limit', async () => {
    const { logger } = captureLogger();
    const { mail, sent } = stubMail();
    const limiter = new EmailSendLimiter();
    const callbacks = createMailCallbacks(configFor(), mail, logger, limiter);
    for (let i = 0; i < EMAIL_SEND_MAX; i += 1) {
      await callbacks.sendVerificationEmail({ user: USER, token: 'tok.en' });
    }
    await callbacks.sendChangeEmailConfirmation({ user: USER, token: 'tok.en' });

    expect(sent).toHaveLength(EMAIL_SEND_MAX + 1);
  });
});

describe('every mail a caller can trigger is limited per recipient', () => {
  const kinds = [
    ['sendVerificationEmail', 'sign-in/email'],
    ['sendResetPassword', 'request-password-reset'],
    ['onExistingUserSignUp', 'sign-up/email'],
  ] as const;

  it.each(kinds)('%s sends three mails an hour and logs the held one', async (name, route) => {
    const { logger, lines } = captureLogger();
    const { mail, sent } = stubMail();
    const callbacks = createMailCallbacks(configFor(), mail, logger, new EmailSendLimiter());
    const request = new Request(`http://localhost/api/auth/${route}`);

    for (let i = 0; i < EMAIL_SEND_MAX + 1; i += 1) {
      await callbacks[name]({ user: USER, token: 'tok.en' }, request);
    }

    expect(sent).toHaveLength(EMAIL_SEND_MAX);
    expect(lines).toEqual([expect.objectContaining({ msg: 'email_send_limited', route })]);
  });
});

describe('createLibraryLogger', () => {
  it('logs warn and error without any library text', () => {
    const { logger, lines } = captureLogger();
    const library = createLibraryLogger(logger);
    library.log?.('warn', 'User not found for ada@example.com');
    library.log?.('error', 'Failed for ada@example.com', new Error('ada@example.com'));
    expect(lines).toEqual([
      expect.objectContaining({ level: 'warn', msg: 'auth_library_log' }),
      expect.objectContaining({ level: 'error', msg: 'auth_library_log' }),
    ]);
    expect(JSON.stringify(lines)).not.toContain('ada@example.com');
    expect(Object.keys(lines[0] ?? {})).toEqual(['time', 'level', 'msg']);
  });

  it.each(['info', 'debug'] as const)('drops %s messages', (level) => {
    const { logger, lines } = captureLogger();
    createLibraryLogger(logger).log?.(level, 'Sign-up attempt for existing email: ada@example.com');
    expect(lines).toEqual([]);
  });

  it('asks the library for warn and above only', () => {
    expect(createLibraryLogger(captureLogger().logger).level).toBe('warn');
  });
});

describe('mail callbacks', () => {
  it('sendVerificationEmail starts one verify-email send with the link and returns', async () => {
    const { logger } = captureLogger();
    const { mail, sent } = stubMail();
    const callbacks = createMailCallbacks(configFor(), mail, logger);

    await callbacks.sendVerificationEmail({ user: USER, token: 'tok.en' });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: 'ada@example.com',
      kind: 'verify-email',
      userId: 'user-1',
    });
    expect(sent[0]?.text).toContain(
      `${ORIGIN}/api/auth/verify-email?token=tok.en&callbackURL=%2Fverify-email`,
    );
    // The name was typed by whoever signed up with this address, so the mail leaves it out.
    expect(sent[0]?.text).toContain('Hi,');
    expect(sent[0]?.text).not.toContain('Ada,');
  });

  it('does not wait for a send that never finishes', async () => {
    const { logger } = captureLogger();
    const { mail } = stubMail(() => new Promise<void>(() => undefined));
    const callbacks = createMailCallbacks(configFor(), mail, logger);

    const outcome = await Promise.race([
      callbacks.sendVerificationEmail({ user: USER, token: 't' }).then(() => 'returned'),
      new Promise((resolve) => setTimeout(() => resolve('waited'), 200)),
    ]);

    expect(outcome).toBe('returned');
  });

  it('sendResetPassword does not wait for a send that never finishes', async () => {
    const { logger } = captureLogger();
    const { mail } = stubMail(() => new Promise<void>(() => undefined));
    const callbacks = createMailCallbacks(configFor(), mail, logger);

    const outcome = await Promise.race([
      callbacks.sendResetPassword({ user: USER, token: 't' }).then(() => 'returned'),
      new Promise((resolve) => setTimeout(() => resolve('waited'), 200)),
    ]);

    expect(outcome).toBe('returned');
  });

  it('sendResetPassword starts one reset-password send with the fixed link, not the library url', async () => {
    const { logger } = captureLogger();
    const { mail, sent } = stubMail();

    await createMailCallbacks(configFor(), mail, logger).sendResetPassword({
      user: USER,
      token: 'rEs3t',
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: 'ada@example.com',
      kind: 'reset-password',
      userId: 'user-1',
    });
    expect(sent[0]?.text).toContain(
      `${ORIGIN}/api/auth/reset-password/rEs3t?callbackURL=%2Freset-password`,
    );
    expect(sent[0]?.text).toContain('Hi Ada,');
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('smtp said ada@example.com'))],
    [
      'throws',
      () => {
        throw new Error('smtp said ada@example.com');
      },
    ],
  ])(
    'a reset send that %s leaves the callback resolved and logs only kind and userId',
    async (_, send) => {
      const { logger, lines } = captureLogger();
      const { mail } = stubMail(send);

      await createMailCallbacks(configFor(), mail, logger).sendResetPassword({
        user: USER,
        token: 'rEs3t',
      });
      await vi.waitFor(() => expect(lines).toHaveLength(1));

      expect(lines[0]).toEqual({
        time: expect.any(String) as unknown,
        level: 'warn',
        msg: 'mail_send_failed',
        kind: 'reset-password',
        userId: 'user-1',
      });
      expect(JSON.stringify(lines)).not.toContain('rEs3t');
    },
  );

  it('onExistingUserSignUp sends one already-registered mail with the sign-in and reset links', async () => {
    const { logger } = captureLogger();
    const { mail, sent } = stubMail();

    await createMailCallbacks(configFor(), mail, logger).onExistingUserSignUp({ user: USER });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'ada@example.com', kind: 'already-registered' });
    expect(sent[0]?.text).toContain(`${ORIGIN}/signin`);
    expect(sent[0]?.text).toContain(`${ORIGIN}/forgot-password`);
    expect(sent[0]?.text).not.toContain('verify-email');
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('smtp said ada@example.com'))],
    [
      'throws',
      () => {
        throw new Error('smtp said ada@example.com');
      },
    ],
  ])(
    'a send that %s leaves the callback resolved and logs only kind and userId',
    async (_, send) => {
      const { logger, lines } = captureLogger();
      const { mail } = stubMail(send);

      await createMailCallbacks(configFor(), mail, logger).sendVerificationEmail({
        user: USER,
        token: 't',
      });
      await vi.waitFor(() => expect(lines).toHaveLength(1));

      expect(lines[0]).toEqual({
        time: expect.any(String) as unknown,
        level: 'warn',
        msg: 'mail_send_failed',
        kind: 'verify-email',
        userId: 'user-1',
      });
    },
  );
});

describe('createAuthGateway', () => {
  function authWith(getSession: unknown): Auth {
    return {
      handler: vi.fn(),
      api: { getSession },
    } as unknown as Auth;
  }

  it('maps a session to the app user and session and keeps the response headers', async () => {
    const expiresAt = new Date('2027-01-19T10:00:00.000Z');
    const headers = new Headers({ 'Set-Cookie': 'a=b' });
    const getSession = vi.fn().mockResolvedValue({
      headers,
      response: {
        user: { id: 'u1', email: 'ada@example.com', name: 'Ada', emailVerified: true },
        session: { id: 's1', userId: 'u1', expiresAt: expiresAt.toISOString(), token: 'secret' },
      },
    });
    const request = new Headers({ cookie: 'x=y' });

    const found = await createAuthGateway(authWith(getSession)).getSession(request);

    expect(getSession).toHaveBeenCalledWith({ headers: request, returnHeaders: true });
    expect(found).toEqual({
      user: { id: 'u1', email: 'ada@example.com', displayName: 'Ada', emailVerified: true },
      session: { id: 's1', userId: 'u1', expiresAt },
      headers,
    });
  });

  it('returns null when there is no session', async () => {
    const getSession = vi.fn().mockResolvedValue({ headers: new Headers(), response: null });
    expect(await createAuthGateway(authWith(getSession)).getSession(new Headers())).toBeNull();
  });

  it('passes requests to the library handler', async () => {
    const handler = vi.fn().mockResolvedValue(new Response('ok'));
    const auth = { handler, api: {} } as unknown as Auth;
    const request = new Request(`${ORIGIN}/api/auth/x`);

    const response = await createAuthGateway(auth).handler(request);

    expect(handler).toHaveBeenCalledWith(request);
    expect(await response.text()).toBe('ok');
  });
});

const INVITE_TOKEN = 'q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7k8l9z0x1c';
const INVITE_CALLBACK = `/verify-email?next=%2Finvite%2F${INVITE_TOKEN}`;
const libraryUrlFor = (callback: string): string =>
  `${ORIGIN}/api/auth/verify-email?token=tok.en&callbackURL=${encodeURIComponent(callback)}`;

describe('verification callback of the invite flow', () => {
  it('buildVerificationUrl encodes an invite callback once', () => {
    const link = buildVerificationUrl(ORIGIN, 'tok.en', INVITE_CALLBACK);

    expect(link).toBe(
      `${ORIGIN}/api/auth/verify-email?token=tok.en&callbackURL=${encodeURIComponent(INVITE_CALLBACK)}`,
    );
    expect(new URL(link).searchParams.getAll('callbackURL')).toEqual([INVITE_CALLBACK]);
  });

  it('verificationCallbackOf reads an invite callback from the library url', () => {
    expect(verificationCallbackOf(libraryUrlFor(INVITE_CALLBACK))).toBe(INVITE_CALLBACK);
  });

  it.each([
    ['the library default', libraryUrlFor('/')],
    ['the plain callback', libraryUrlFor('/verify-email')],
    ['no url', undefined],
    ['an unparsable url', 'not a url'],
    ['no callbackURL', `${ORIGIN}/api/auth/verify-email?token=tok.en`],
    [
      'two callbackURL parameters',
      `${libraryUrlFor(INVITE_CALLBACK)}&callbackURL=${encodeURIComponent(INVITE_CALLBACK)}`,
    ],
    ['a 44-character token', libraryUrlFor(`${INVITE_CALLBACK}x`)],
    ['a change-email callback', libraryUrlFor('/account?email=changed')],
  ])('verificationCallbackOf gives the plain callback for %s', (_label, url) => {
    expect(verificationCallbackOf(url)).toBe('/verify-email');
  });

  it('sendVerificationEmail puts the invite callback into the only link of the mail', async () => {
    const { logger } = captureLogger();
    const { mail, sent } = stubMail();

    await createMailCallbacks(configFor(), mail, logger).sendVerificationEmail({
      user: USER,
      token: 'tok.en',
      url: libraryUrlFor(INVITE_CALLBACK),
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain(
      `${ORIGIN}/api/auth/verify-email?token=tok.en&callbackURL=${encodeURIComponent(INVITE_CALLBACK)}`,
    );
    const links = (sent[0]?.text ?? '').match(/https?:\/\/\S+/g) ?? [];
    expect(links).toHaveLength(1);
    expect(sent[0]?.html.match(/href="/g)).toHaveLength(1);
    expect(new URL(links[0] ?? '').searchParams.getAll('callbackURL')).toEqual([INVITE_CALLBACK]);
  });

  it('sendVerificationEmail still sends the mail with the plain callback for a bad url', async () => {
    const { logger } = captureLogger();
    const { mail, sent } = stubMail();

    await createMailCallbacks(configFor(), mail, logger).sendVerificationEmail({
      user: USER,
      token: 'tok.en',
      url: libraryUrlFor('/'),
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain('callbackURL=%2Fverify-email\n');
  });
});
