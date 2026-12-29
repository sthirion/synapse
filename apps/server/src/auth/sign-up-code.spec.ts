import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { invitationResponse, workspaceResponse } from '@synapse/shared';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  CHANGE_EMAIL_PATH,
  NEW_EMAIL,
  NEW_PASSWORD,
  OTHER_EMAIL,
  REQUEST_RESET_PATH,
  RESEND_PATH,
  RESET_PASSWORD_PATH,
  SIGN_IN_PATH,
  SIGN_UP_PATH,
  TEST_EMAIL,
  TEST_ORIGIN,
  TEST_PASSWORD,
  TEST_START,
  changeEmailBody,
  createAuthHarness,
  createFileTestDatabase,
  createIpSource,
  forwardedFor,
  headersWithoutVolatile,
  hibpStub,
  logEntries,
  requestChangeEmail,
  requestResetToken,
  resendBody,
  resetRequestBody,
  sessionCookiePair,
  settleMails,
  trackHarnesses,
  waitForMails,
  withCookie,
  type AuthHarness,
  type AuthHarnessOptions,
} from '../test-support.js';
import { SignUpCodeLimiter } from './sign-up-gate.js';

const CODE = 'Example-Code-123';
const WRONG_CODE = 'submitted-wrong-code';
const OWNER_EMAIL = 'olive@example.com';
/** An entry of the bundled common list, long enough to pass the length rule. */
const COMMON_PASSWORD = 'passwordpassword';
const BREACHED_PASSWORD = 'breached-staple-Zk93-xx';
const WEEK_MS = 7 * 86_400_000;
const WINDOW_MS = 900_000;
const OPTIONS_PATH = '/api/sign-up-options';
const REFUSED_BODY = {
  error: { code: 'sign_up_code_invalid', message: 'Sign-up code is missing or invalid.' },
};

const track = trackHarnesses([CODE, WRONG_CODE, TEST_PASSWORD]);
const nextIp = createIpSource();

const codeHarness = (options: AuthHarnessOptions = {}): AuthHarness =>
  track(createAuthHarness({ signUpCode: CODE, ...options }));

const errorCode = async (response: Response): Promise<string> =>
  ((await response.clone().json()) as { error: { code: string } }).error.code;

const answerOf = async (response: Response): Promise<[number, string]> => [
  response.status,
  response.status === 200 ? '' : await errorCode(response),
];

const userCount = (h: AuthHarness, email: string): number =>
  h.queryAll('SELECT id FROM users WHERE email = ?', email).length;

const invitationCount = (h: AuthHarness): number => h.queryAll('SELECT id FROM invitations').length;

/** `count` sign-ups without a code from one IP; each must be refused. */
async function refuse(h: AuthHarness, ip: string, count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    const response = await h.signUp({}, forwardedFor(ip));
    expect(await answerOf(response)).toEqual([403, 'sign_up_code_invalid']);
  }
}

interface Clocked {
  h: AuthHarness;
  advance: (ms: number) => void;
}

function clocked(options: AuthHarnessOptions = {}): Clocked {
  let time = TEST_START;
  const h = codeHarness({ now: () => time, ...options });
  return {
    h,
    advance: (ms) => {
      time += ms;
    },
  };
}

interface Invited {
  token: string;
  /** The `callbackURL` of a sign-up from the invitation link. */
  callbackURL: string;
  id: string;
  workspacePath: string;
  owner: string;
}

const callbackFor = (token: string): string =>
  `/verify-email?next=${encodeURIComponent(`/invite/${token}`)}`;

/** An owner who signed up with the code invites `TEST_EMAIL` to a new organization workspace. */
async function invite(h: AuthHarness): Promise<Invited> {
  const signedUp = await h.signUp({ email: OWNER_EMAIL, signUpCode: CODE }, forwardedFor(nextIp()));
  expect(signedUp.status).toBe(200);
  const confirmed = await h.confirmEmail(OWNER_EMAIL, TEST_PASSWORD, forwardedFor(nextIp()));
  const owner = sessionCookiePair(confirmed) ?? '';
  const created = await h.post('/api/workspaces', { name: 'Team' }, withCookie(owner));
  const workspacePath = `/api/workspaces/${workspaceResponse.parse(await created.json()).workspace.id}`;
  const invited = await h.post(
    `${workspacePath}/invitations`,
    { email: TEST_EMAIL, role: 'editor' },
    withCookie(owner),
  );
  expect(invited.status).toBe(201);
  const { invitation } = invitationResponse.parse(await invited.json());
  const [mail] = await waitForMails(h, TEST_EMAIL, 'workspace-invitation', 1);
  const token = new URL(mail?.links[0] ?? '').pathname.split('/').at(-1) ?? '';
  return { token, callbackURL: callbackFor(token), id: invitation.id, workspacePath, owner };
}

describe('GET /api/sign-up-options (AC-001, AC-002)', () => {
  it.each([
    ['no SIGNUP_CODE', undefined, false],
    ['an empty SIGNUP_CODE', '', false],
    ['a SIGNUP_CODE', CODE, true],
  ])(
    'GET /api/sign-up-options without a session with %s answers codeRequired and no-store',
    async (_name, signUpCode, codeRequired) => {
      // Given
      const h = track(createAuthHarness(signUpCode === undefined ? {} : { signUpCode }));

      // When
      const response = await h.get(OPTIONS_PATH);

      // Then
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ codeRequired });
      expect(response.headers.get('Cache-Control')).toBe('no-store');
    },
  );
});

describe('open sign-up (AC-001)', () => {
  it('POST sign-up with a signUpCode on an open server creates the account, removes the field and counts nothing', async () => {
    // Given
    const limiter = new SignUpCodeLimiter();
    const record = vi.spyOn(limiter, 'record');
    const bodies: unknown[] = [];
    const h = track(
      createAuthHarness({
        signUpCodeLimiter: limiter,
        beforeLibrary: async (request) => void bodies.push(await request.clone().json()),
      }),
    );

    // When
    const response = await h.signUp({ signUpCode: WRONG_CODE });

    // Then
    expect(response.status).toBe(200);
    expect(userCount(h, TEST_EMAIL)).toBe(1);
    expect(h.mailsOf(TEST_EMAIL, 'verify-email')).toHaveLength(1);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toHaveProperty('signUpCode');
    expect(record).not.toHaveBeenCalled();
  });
});

describe('right code (AC-003)', () => {
  it('POST sign-up with the code and spaces around it creates the account and hides the field from the library', async () => {
    // Given
    const bodies: unknown[] = [];
    const h = codeHarness({
      beforeLibrary: async (request) => void bodies.push(await request.clone().json()),
    });

    // When
    const response = await h.signUp({ signUpCode: `  ${CODE} ` });

    // Then
    expect(response.status).toBe(200);
    expect(userCount(h, TEST_EMAIL)).toBe(1);
    expect(h.mailsOf(TEST_EMAIL, 'verify-email')).toHaveLength(1);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toHaveProperty('signUpCode');
  });
});

describe('refused sign-up (AC-004)', () => {
  it.each([
    ['a wrong code', { signUpCode: WRONG_CODE }],
    ['the code in another letter case', { signUpCode: CODE.toLowerCase() }],
    ['no code', {}],
    ['a blank code', { signUpCode: '   ' }],
    ['a code of 100 characters', { signUpCode: 'x'.repeat(100) }],
  ])(
    'POST sign-up with %s and a breached password answers 403 and does no other sign-up work',
    async (_name, extra) => {
      // Given
      const h = codeHarness({ hibp: { enabled: true, fetch: hibpStub([BREACHED_PASSWORD]) } });

      // When
      const response = await h.signUp({ password: BREACHED_PASSWORD, ...extra });
      await settleMails();

      // Then
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(REFUSED_BODY);
      expect(userCount(h, TEST_EMAIL)).toBe(0);
      expect(h.sent).toEqual([]);
      expect(h.hibpCalls).toEqual([]);
      expect(h.libraryCalls).toBe(0);
    },
  );

  it('POST sign-up with a wrong code and a common password answers sign_up_code_invalid, not password_rejected', async () => {
    // Given
    const h = codeHarness();

    // When
    const response = await h.signUp({ password: COMMON_PASSWORD, signUpCode: WRONG_CODE });

    // Then
    expect(await answerOf(response)).toEqual([403, 'sign_up_code_invalid']);
  });

  it('POST sign-up with the right code and a breached password looks it up and answers password_rejected', async () => {
    // Given
    const h = codeHarness({ hibp: { enabled: true, fetch: hibpStub([BREACHED_PASSWORD]) } });

    // When
    const response = await h.signUp({ password: BREACHED_PASSWORD, signUpCode: CODE });

    // Then
    expect(await answerOf(response)).toEqual([400, 'password_rejected']);
    expect(h.hibpCalls).toHaveLength(1);
  });

  it.each([
    ['a code of 101 characters', { signUpCode: 'x'.repeat(101) }, 'validation_failed'],
    ['a code that is not a string', { signUpCode: 123 }, 'validation_failed'],
    ['a password that is too short', { password: 'short' }, 'password_rejected'],
  ])('POST sign-up with %s answers 400 and counts no refusal', async (_name, extra, code) => {
    // Given
    const h = codeHarness();
    const ip = nextIp();
    await refuse(h, ip, 9);

    // When
    const response = await h.signUp(extra, forwardedFor(ip));

    // Then: the tenth refusal is still free
    expect(await answerOf(response)).toEqual([400, code]);
    await refuse(h, ip, 1);
  });

  it('POST sign-up from a foreign origin with a wrong code answers origin_rejected and counts no refusal', async () => {
    // Given
    const h = codeHarness();
    const ip = nextIp();
    await refuse(h, ip, 9);

    // When
    const response = await h.signUp(
      { signUpCode: WRONG_CODE },
      { ...forwardedFor(ip), origin: 'https://evil.example' },
    );

    // Then
    expect(await answerOf(response)).toEqual([403, 'origin_rejected']);
    await refuse(h, ip, 1);
  });
});

describe('no account disclosure (AC-005)', () => {
  it.each([
    ['a wrong code', { signUpCode: WRONG_CODE }],
    ['no code', {}],
  ])(
    'POST sign-up with %s answers the same for an existing and a new address and mails no notice',
    async (_name, extra) => {
      // Given
      const h = codeHarness();
      expect((await h.signUp({ signUpCode: CODE })).status).toBe(200);
      await settleMails();
      const mailed = h.sent.length;

      // When
      const existing = await h.signUp(extra);
      const unknown = await h.signUp({ ...extra, email: OTHER_EMAIL });
      await settleMails();

      // Then
      expect(existing.status).toBe(403);
      expect(unknown.status).toBe(403);
      expect(await existing.text()).toBe(await unknown.text());
      expect(headersWithoutVolatile(existing)).toEqual(headersWithoutVolatile(unknown));
      expect(h.sent).toHaveLength(mailed);
    },
  );

  it('POST sign-up with the right code for an existing address answers 200 {} and mails the notice', async () => {
    // Given
    const h = codeHarness();
    expect((await h.signUp({ signUpCode: CODE })).status).toBe(200);

    // When
    const response = await h.signUp({ signUpCode: CODE });
    await settleMails();

    // Then
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{}');
    expect(h.mailsOf(TEST_EMAIL, 'already-registered')).toHaveLength(1);
  });
});

describe('limit on refused codes (AC-006)', () => {
  it('POST sign-up after 10 refusals answers 429 with Retry-After 900, also with the right code', async () => {
    // Given
    const { h } = clocked();
    const ip = nextIp();
    await refuse(h, ip, 10);

    // When
    const response = await h.signUp({ signUpCode: CODE }, forwardedFor(ip));

    // Then
    expect(await answerOf(response)).toEqual([429, 'rate_limited']);
    expect(response.headers.get('Retry-After')).toBe('900');
    expect(userCount(h, TEST_EMAIL)).toBe(0);
    expect(h.libraryCalls).toBe(0);
  });

  it('POST sign-up 900 seconds after the refusals accepts the right code, and 429 tries did not extend the wait', async () => {
    // Given
    const { h, advance } = clocked();
    const ip = nextIp();
    await refuse(h, ip, 10);
    advance(WINDOW_MS - 1);
    // As many limited tries as the limit: had they been recorded, they would still fill the window.
    for (let i = 0; i < 10; i += 1) {
      const limited = await h.signUp({ signUpCode: CODE }, forwardedFor(ip));
      expect(limited.status).toBe(429);
      expect(limited.headers.get('Retry-After')).toBe('1');
    }

    // When
    advance(1);
    const response = await h.signUp({ signUpCode: CODE }, forwardedFor(ip));

    // Then
    expect(response.status).toBe(200);
    expect(userCount(h, TEST_EMAIL)).toBe(1);
  });

  it('POST sign-up has a rolling window: one slot is free when the oldest refusal leaves it', async () => {
    // Given
    const { h, advance } = clocked();
    const ip = nextIp();
    await refuse(h, ip, 1);
    advance(300_000);
    await refuse(h, ip, 9);
    advance(WINDOW_MS - 300_000);

    // When
    await refuse(h, ip, 1);
    const limited = await h.signUp({ signUpCode: CODE }, forwardedFor(ip));

    // Then
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('300');
  });

  it('POST sign-up with the right code does not reset the count', async () => {
    // Given
    const { h } = clocked();
    const ip = nextIp();
    await refuse(h, ip, 9);
    expect((await h.signUp({ signUpCode: CODE }, forwardedFor(ip))).status).toBe(200);
    await refuse(h, ip, 1);

    // When
    const response = await h.signUp({ signUpCode: CODE }, forwardedFor(ip));

    // Then
    expect(await answerOf(response)).toEqual([429, 'rate_limited']);
  });

  it('POST sign-up from another IP is not limited', async () => {
    // Given
    const { h } = clocked();
    await refuse(h, nextIp(), 10);

    // When
    const response = await h.signUp({ signUpCode: CODE }, forwardedFor(nextIp()));

    // Then
    expect(response.status).toBe(200);
  });

  it('POST sign-up through an invitation from a limited IP works within the library limit of 3', async () => {
    // Given
    const { h } = clocked({ limits: 'on' });
    const { callbackURL } = await invite(h);
    const ip = nextIp();
    await refuse(h, ip, 10);

    // When
    const answers: [number, string][] = [];
    for (let i = 0; i < 4; i += 1) {
      answers.push(await answerOf(await h.signUp({ callbackURL }, forwardedFor(ip))));
    }

    // Then
    expect(answers).toEqual([
      [200, ''],
      [200, ''],
      [200, ''],
      [429, 'rate_limited'],
    ]);
    expect(userCount(h, TEST_EMAIL)).toBe(1);
  });
});

describe('invitation instead of a code (AC-007)', () => {
  it('POST sign-up from an invitation link with the address in another case creates the account and keeps the invitation', async () => {
    // Given
    const h = codeHarness();
    const { callbackURL } = await invite(h);

    // When
    const response = await h.signUp({ email: 'Ada@Example.COM', callbackURL });
    await settleMails();

    // Then
    expect(response.status).toBe(200);
    expect(userCount(h, TEST_EMAIL)).toBe(1);
    const [mail] = h.mailsOf(TEST_EMAIL, 'verify-email');
    expect(new URL(mail?.links[0] ?? '').searchParams.get('callbackURL')).toBe(callbackURL);
    expect(invitationCount(h)).toBe(1);
  });

  it('POST sign-up with a valid invitation ignores a wrong code and never touches the counter', async () => {
    // Given
    const limiter = new SignUpCodeLimiter();
    const h = codeHarness({ signUpCodeLimiter: limiter });
    const { callbackURL } = await invite(h);
    const record = vi.spyOn(limiter, 'record');
    const read = vi.spyOn(limiter, 'waitMs');

    // When
    const response = await h.signUp({ callbackURL, signUpCode: WRONG_CODE });

    // Then
    expect(response.status).toBe(200);
    expect(userCount(h, TEST_EMAIL)).toBe(1);
    expect(record).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });
});

describe('unusable invitation (AC-008)', () => {
  interface Case {
    h: AuthHarness;
    invited: Invited;
    advance: (ms: number) => void;
  }
  type Spoil = (world: Case) => Promise<Record<string, unknown>>;

  const states: [string, Spoil][] = [
    [
      'expired',
      ({ invited, advance }) => {
        advance(WEEK_MS);
        return Promise.resolve({ callbackURL: invited.callbackURL });
      },
    ],
    [
      'revoked',
      async ({ h, invited }) => {
        const revoked = await h.send(`${invited.workspacePath}/invitations/${invited.id}`, {
          method: 'DELETE',
          headers: { Origin: TEST_ORIGIN, Cookie: invited.owner },
        });
        expect(revoked.ok).toBe(true);
        return { callbackURL: invited.callbackURL };
      },
    ],
    [
      'used by accepting it',
      async ({ h, invited }) => {
        await h.signUp({ callbackURL: invited.callbackURL }, forwardedFor(nextIp()));
        const cookie = sessionCookiePair(await h.confirmEmail(TEST_EMAIL)) ?? '';
        const accepted = await h.post(
          '/api/invitations/accept',
          { token: invited.token },
          withCookie(cookie),
        );
        expect(accepted.status).toBe(200);
        return { callbackURL: invited.callbackURL };
      },
    ],
    [
      'declined',
      async ({ h, invited }) => {
        const declined = await h.post('/api/invitations/decline', { token: invited.token });
        expect(declined.ok).toBe(true);
        return { callbackURL: invited.callbackURL };
      },
    ],
    [
      'replaced by a resend',
      async ({ h, invited }) => {
        const resent = await h.post(
          `${invited.workspacePath}/invitations/${invited.id}/resend`,
          undefined,
          withCookie(invited.owner),
        );
        expect(resent.ok).toBe(true);
        return { callbackURL: invited.callbackURL };
      },
    ],
    ['unknown', () => Promise.resolve({ callbackURL: callbackFor('u'.repeat(43)) })],
    [
      'for another address',
      ({ invited }) =>
        Promise.resolve({ callbackURL: invited.callbackURL, email: 'eve@example.com' }),
    ],
  ];

  it.each(states)(
    'POST sign-up with an invitation that is %s and no code answers the one 403 body and mails nothing',
    async (_name, spoil) => {
      // Given
      const { h, advance } = clocked();
      const overrides = await spoil({ h, invited: await invite(h), advance });
      await settleMails();
      const mailed = h.sent.length;
      const lookedUp = h.libraryCalls;

      // When
      const response = await h.signUp(overrides, forwardedFor(nextIp()));
      const plain = await h.signUp({}, forwardedFor(nextIp()));
      await settleMails();

      // Then
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(REFUSED_BODY);
      expect(headersWithoutVolatile(response)).toEqual(headersWithoutVolatile(plain));
      expect(h.sent).toHaveLength(mailed);
      expect(h.libraryCalls).toBe(lookedUp);
    },
  );

  it('POST sign-up with the right code after a refused invitation creates the account', async () => {
    // Given
    const h = codeHarness();
    const callbackURL = callbackFor('u'.repeat(43));
    expect((await h.signUp({ callbackURL })).status).toBe(403);

    // When
    const response = await h.signUp({ callbackURL, signUpCode: CODE });

    // Then
    expect(response.status).toBe(200);
    expect(userCount(h, TEST_EMAIL)).toBe(1);
  });

  it('POST sign-up with the corrected address and no code succeeds after a mistyped one', async () => {
    // Given
    const h = codeHarness();
    const { callbackURL } = await invite(h);
    expect((await h.signUp({ email: 'adaa@example.com', callbackURL })).status).toBe(403);

    // When
    const response = await h.signUp({ callbackURL });

    // Then
    expect(response.status).toBe(200);
    expect(userCount(h, TEST_EMAIL)).toBe(1);
  });
});

describe('existing accounts after a code is set (AC-009)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'synapse-sign-up-code-'));
  const open: { close: () => void }[] = [];

  afterAll(() => {
    for (const connection of open) connection.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Accounts made while sign-up was open, then a restart with a code on the same database file. */
  async function restarted(file: string): Promise<AuthHarness> {
    const before = createFileTestDatabase(path.join(dir, file));
    const first = track(createAuthHarness({ database: before }));
    await first.createVerifiedUser();
    expect((await first.signUp({ email: OTHER_EMAIL })).status).toBe(200);
    before.sqlite.close();

    const after = createFileTestDatabase(path.join(dir, file));
    open.push(after.sqlite);
    return codeHarness({ database: after });
  }

  it('POST sign-in, reset, resend and change-email work without a code', async () => {
    // Given
    const h = await restarted('flows.db');

    // When
    const signedIn = await h.signIn(TEST_EMAIL, TEST_PASSWORD);
    const cookie = sessionCookiePair(signedIn) ?? '';
    const resent = await h.post(RESEND_PATH, resendBody(OTHER_EMAIL));
    await waitForMails(h, OTHER_EMAIL, 'verify-email', 1);
    const change = await requestChangeEmail(h, cookie);
    const approved = await h.approveEmail(change.approve, cookie);
    await waitForMails(h, NEW_EMAIL, 'change-email-verify', 1);
    const changed = await h.get(change.verifyPath(), cookie);
    const token = await requestResetToken(h, NEW_EMAIL);
    const reset = await h.post(RESET_PASSWORD_PATH, { token, newPassword: NEW_PASSWORD });

    // Then
    expect([signedIn.status, resent.status, approved.status, reset.status]).toEqual([
      200, 200, 200, 200,
    ]);
    expect(changed.status).toBeLessThan(400);
    expect(userCount(h, NEW_EMAIL)).toBe(1);
  });

  it.each([
    ['sign-in', SIGN_IN_PATH, { email: TEST_EMAIL, password: TEST_PASSWORD }],
    ['request-password-reset', REQUEST_RESET_PATH, resetRequestBody(TEST_EMAIL)],
    ['reset-password', RESET_PASSWORD_PATH, { token: 'a'.repeat(24), newPassword: NEW_PASSWORD }],
    ['send-verification-email', RESEND_PATH, resendBody(TEST_EMAIL)],
    ['change-email', CHANGE_EMAIL_PATH, changeEmailBody()],
  ])('POST %s with a signUpCode answers 400 validation_failed', async (name, route, body) => {
    // Given
    const h = await restarted(`${name}.db`);
    const cookie = sessionCookiePair(await h.signIn(TEST_EMAIL, TEST_PASSWORD)) ?? '';

    // When
    const response = await h.post(route, { ...body, signUpCode: CODE }, withCookie(cookie));

    // Then
    expect(await answerOf(response)).toEqual([400, 'validation_failed']);
  });
});

describe('logs (AC-011)', () => {
  it('sign-ups answered 200, 400, 403 and 429 and an invited one leave no code, address or token in the logs', async () => {
    // Given
    const h = codeHarness();
    const { token, callbackURL } = await invite(h);
    const ip = nextIp();
    h.lines.length = 0;

    // When
    await h.signUp({ email: OTHER_EMAIL, signUpCode: CODE }, forwardedFor(nextIp()));
    await h.signUp({ callbackURL }, forwardedFor(nextIp()));
    await h.signUp({ signUpCode: 'x'.repeat(101) }, forwardedFor(ip));
    for (let i = 0; i < 10; i += 1) {
      await h.signUp({ signUpCode: WRONG_CODE }, forwardedFor(ip));
    }
    await h.signUp({ signUpCode: CODE }, forwardedFor(ip));

    // Then
    const statuses = logEntries(h, 'request')
      .filter((entry) => entry['path'] === SIGN_UP_PATH)
      .map((entry) => entry['status']);
    expect(statuses).toEqual([200, 200, 400, ...Array<number>(10).fill(403), 429]);
    const text = h.lines.join('\n').toLowerCase();
    for (const secret of [CODE, WRONG_CODE, 'x'.repeat(101), 'example.com', token]) {
      expect(text).not.toContain(secret.toLowerCase());
    }
  });

  it('a library error during an invited sign-up with a code is logged without code, address or token', async () => {
    // Given
    const library: { failure?: string } = {};
    const h = codeHarness({
      beforeLibrary: () => {
        if (library.failure !== undefined) throw new Error(library.failure);
      },
    });
    const { token, callbackURL } = await invite(h);
    library.failure = `${CODE} ${TEST_EMAIL} ${token}`;
    h.lines.length = 0;

    // When
    const response = await h.signUp({ callbackURL, signUpCode: CODE });

    // Then
    expect(response.status).toBe(500);
    expect(logEntries(h, 'auth_library_error')).toHaveLength(1);
    const text = h.lines.join('\n').toLowerCase();
    for (const secret of [CODE, TEST_EMAIL, token]) {
      expect(text).not.toContain(secret.toLowerCase());
    }
  });
});
