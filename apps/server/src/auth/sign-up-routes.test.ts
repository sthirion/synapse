import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';
import { createOutboxStore } from '../mail/outbox-transport.js';
import { createTestDatabase, createTestMail } from '../test-support.js';
import type { InvitationRepository } from '../workspaces/invitation-repository.js';
import { hashInvitationToken } from '../workspaces/invitation-token.js';
import type { AuthGateway } from './auth.js';
import { REFUSED_CODE_MAX } from './sign-up-gate.js';

const ORIGIN = 'http://localhost:3300';
const CODE = 'Example-Code-123';
const TOKEN = 't'.repeat(43);
const SIGN_UP = '/api/auth/sign-up/email';
const INVITE_CALLBACK = `/verify-email?next=%2Finvite%2F${TOKEN}`;
const VALID = {
  email: 'ada@example.com',
  password: 'correct horse battery',
  name: 'Ada',
  callbackURL: '/verify-email',
};

/** Knows one pending invitation: `TOKEN`, for the address of `VALID`. */
const invitationRepository = {
  findPendingByTokenHash: (tokenHash: string) =>
    tokenHash === hashInvitationToken(TOKEN) ? { email: VALID.email } : undefined,
} as unknown as InvitationRepository;

function harness(code?: string) {
  const lines: string[] = [];
  const logger = createLogger({ level: 'debug', write: (line) => lines.push(line) });
  const config = loadConfig({
    NODE_ENV: 'test',
    PUBLIC_ORIGIN: ORIGIN,
    STATIC_DIR: 'static-test',
    SIGNUP_CODE: code,
  });
  const handler = vi.fn<(request: Request) => Promise<Response>>(() =>
    Promise.resolve(new Response('{}')),
  );
  const outbox = createOutboxStore();
  const auth: AuthGateway = { handler, getSession: () => Promise.resolve(null) };
  const app = createApp({
    config,
    logger,
    db: createTestDatabase().db,
    mail: createTestMail(config, logger, outbox),
    outbox,
    auth,
    invitationRepository,
  });
  const signUp = (body: Record<string, unknown>) =>
    app.request(SIGN_UP, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const sentToLibrary = async (): Promise<unknown> =>
    (handler.mock.calls[0]?.[0] as Request).json();
  return { app, handler, lines, signUp, sentToLibrary };
}

describe('GET /api/sign-up-options', () => {
  it.each([
    [undefined, false],
    [CODE, true],
  ])('with the code %s answers codeRequired %s', async (code, codeRequired) => {
    const response = await harness(code).app.request('/api/sign-up-options');

    expect(await response.json()).toEqual({ codeRequired });
  });

  it('is not cached', async () => {
    const response = await harness(CODE).app.request('/api/sign-up-options');

    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });
});

describe('POST /api/auth/sign-up/email', () => {
  it.each([undefined, CODE])('never hands signUpCode to the library (code %s)', async (code) => {
    const { signUp, sentToLibrary } = harness(code);

    await signUp({ ...VALID, signUpCode: `  ${CODE} ` });

    expect(await sentToLibrary()).toEqual(VALID);
  });

  it('refuses a wrong code with one fixed body and without calling the library', async () => {
    const { signUp, handler } = harness(CODE);

    const response = await signUp({ ...VALID, signUpCode: 'wrong' });

    expect([response.status, await response.json(), handler.mock.calls.length]).toEqual([
      403,
      { error: { code: 'sign_up_code_invalid', message: 'Sign-up code is missing or invalid.' } },
      0,
    ]);
  });

  it('answers a code over 100 characters as validation_failed and counts nothing', async () => {
    const { signUp } = harness(CODE);
    for (let i = 0; i < REFUSED_CODE_MAX; i += 1) {
      await signUp({ ...VALID, signUpCode: 'x'.repeat(101) });
    }

    const response = await signUp({ ...VALID, signUpCode: CODE });

    expect(response.status).toBe(200);
  });

  it('answers the try after ten refusals as rate_limited with Retry-After', async () => {
    const { signUp } = harness(CODE);
    for (let i = 0; i < REFUSED_CODE_MAX; i += 1) await signUp(VALID);

    const response = await signUp({ ...VALID, signUpCode: CODE });

    const retryAfter = Number(response.headers.get('Retry-After'));
    expect(response.status).toBe(429);
    expect(retryAfter > 0 && retryAfter <= 900).toBe(true);
  });

  it('accepts a pending invitation for the address instead of the code', async () => {
    const { signUp, sentToLibrary } = harness(CODE);

    await signUp({ ...VALID, email: 'Ada@Example.com', callbackURL: INVITE_CALLBACK });

    expect(await sentToLibrary()).toEqual({ ...VALID, callbackURL: INVITE_CALLBACK });
  });

  it('refuses an invitation of another address', async () => {
    const { signUp } = harness(CODE);

    const response = await signUp({
      ...VALID,
      email: 'eve@example.com',
      callbackURL: INVITE_CALLBACK,
    });

    expect(response.status).toBe(403);
  });

  it('logs no code, address or token for accepted, refused and invited sign-ups', async () => {
    const { signUp, lines } = harness(CODE);

    await signUp({ ...VALID, signUpCode: CODE });
    await signUp({ ...VALID, signUpCode: 'submitted-wrong-code' });
    await signUp({ ...VALID, callbackURL: INVITE_CALLBACK });

    const log = lines.join('');
    expect(
      [CODE, 'submitted-wrong-code', VALID.email, TOKEN].filter((s) => log.includes(s)),
    ).toEqual([]);
  });

  it('logs none of them when the library call throws', async () => {
    const { signUp, handler, lines } = harness(CODE);
    handler.mockRejectedValue(new Error(`${CODE} ${VALID.email} ${TOKEN}`));

    await signUp({ ...VALID, signUpCode: CODE });

    const log = lines.join('');
    expect(log).toContain('auth_library_error');
    expect([CODE, VALID.email, TOKEN].filter((s) => log.includes(s))).toEqual([]);
  });
});
