import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  FOREIGN_ORIGIN,
  UNKNOWN_ID,
  errorOf,
  logEntries,
  seedPresentation,
  type Library,
} from '../presentations/presentation-http-test-support.js';
import { slideIdsOf, updateSlideRow } from '../presentations/presentation-slide-test-support.js';
import { MINUTE_MS, TEST_IP, onlyCookie, type AuthHarness } from '../test-support.js';
import {
  HOST_NAME,
  cookiePairOf,
  createHost,
  displayToken,
  exchange,
  failInserts,
  hostCall,
  join,
  joinRaw,
  joined,
  lockJoining,
  lookup,
  setParticipantStatus,
  startCall,
  startSession,
} from './live-spec-support.js';

const UNKNOWN_CODE = '000000';
const UNKNOWN_TOKEN = 'a'.repeat(43);

describe('limits on failed tries (AC-13)', () => {
  let lib: Library;
  let h: AuthHarness;
  let clock = Date.now();
  let ipCounter = 0;
  /** A new IP per test, so one test's failures never limit another. */
  const newIp = (): string => `198.51.100.${(ipCounter += 1)}`;

  beforeAll(async () => {
    lib = await createHost({ limits: 'on', now: () => clock, pickJoinCode: pickDistinct });
    h = lib.w.h;
  }, 120_000);

  let picked = 100_000;
  function pickDistinct(): string {
    return String((picked += 1));
  }

  const failLookups = async (ip: string, times: number): Promise<void> => {
    for (let n = 0; n < times; n += 1) {
      expect((await lookup(h, UNKNOWN_CODE, { ip })).status).toBe(404);
    }
  };
  const failExchanges = async (ip: string, times: number): Promise<void> => {
    for (let n = 0; n < times; n += 1) {
      expect((await exchange(h, UNKNOWN_TOKEN, { ip })).status).toBe(404);
    }
  };

  async function expectLimited(response: Response, retryAfter: string): Promise<void> {
    expect(response.status).toBe(429);
    expect((await errorOf(response)).code).toBe('rate_limited');
    expect(response.headers.get('Retry-After')).toBe(retryAfter);
    expect(response.headers.getSetCookie()).toEqual([]);
  }

  it('answers normally after 29 failed tries and 429 after the 30th', async () => {
    // Given
    const { code } = await startSession(lib);
    const ip = newIp();
    await failLookups(ip, 29);
    expect((await lookup(h, code, { ip })).status).toBe(200);

    // When
    await failLookups(ip, 1);

    // Then
    await expectLimited(await lookup(h, code, { ip }), '60');
    await expectLimited(await join(h, code, 'Ada', { ip }), '60');
  });

  it('counts failed lookups and joins together', async () => {
    // Given
    const { code } = await startSession(lib);
    const ip = newIp();
    await failLookups(ip, 15);
    for (let n = 0; n < 15; n += 1) {
      expect((await join(h, UNKNOWN_CODE, 'Ada', { ip })).status).toBe(404);
    }

    // When
    const response = await lookup(h, code, { ip });

    // Then
    await expectLimited(response, '60');
  });

  it('counts a path that is not a code', async () => {
    // Given
    const { code } = await startSession(lib);
    const ip = newIp();
    for (let n = 0; n < 30; n += 1) await lookup(h, 'abc', { ip });

    // When
    const response = await lookup(h, code, { ip });

    // Then
    expect(response.status).toBe(429);
  });

  it('counts no success, 400, 403 or 409', async () => {
    // Given
    const open = await startSession(lib);
    const locked = await startSession(lib);
    lockJoining(lib, locked.id);
    const gone = await joined(h, open.code, 'Gone');
    setParticipantStatus(lib, gone.id, 'removed');
    const ip = newIp();
    const statuses: number[] = [];
    for (let n = 0; n < 31; n += 1) {
      statuses.push((await join(h, open.code, `Person ${n}`, { ip })).status);
      statuses.push((await joinRaw(h, { code: open.code }, { ip })).status);
      statuses.push((await join(h, open.code, 'x', { ip, cookie: gone.cookie })).status);
      statuses.push((await join(h, locked.code, 'x', { ip })).status);
    }
    expect([...new Set(statuses)].sort()).toEqual([201, 400, 403, 409]);

    // When
    const response = await lookup(h, open.code, { ip });

    // Then
    expect(response.status).toBe(200);
  });

  it('refuses a returning participant of a limited IP, and validates the body before the limit', async () => {
    // Given
    const { code } = await startSession(lib);
    const { cookie } = await joined(h, code, 'Ada');
    const ip = newIp();
    await failLookups(ip, 30);

    // When
    const returning = await join(h, code, 'Ada', { ip, cookie });
    const unknown = await join(h, UNKNOWN_CODE, 'Ada', { ip });
    const invalid = await joinRaw(h, { code }, { ip });
    const foreign = await join(h, code, 'Ada', { ip, origin: FOREIGN_ORIGIN });

    // Then
    await expectLimited(returning, '60');
    await expectLimited(unknown, '60');
    expect(invalid.status).toBe(400);
    expect(foreign.status).toBe(403);
  });

  it('leaves another IP alone', async () => {
    // Given
    const { code } = await startSession(lib);
    await failLookups(newIp(), 30);

    // When
    const response = await lookup(h, code, { ip: newIp() });

    // Then
    expect(response.status).toBe(200);
  });

  it('counts in a rolling window, without the refused requests', async () => {
    // Given 15 failures at 0 s and 15 at 30 s
    const { code } = await startSession(lib);
    const ip = newIp();
    await failLookups(ip, 15);
    clock += MINUTE_MS / 2;
    await failLookups(ip, 15);
    clock += MINUTE_MS / 2 - 500;
    for (let n = 0; n < 30; n += 1) await lookup(h, UNKNOWN_CODE, { ip });
    await expectLimited(await lookup(h, code, { ip }), '1');

    // When the first 15 are 60 s old
    clock += 500;
    const response = await lookup(h, code, { ip });

    // Then
    expect(response.status).toBe(200);

    // When 15 more fail, with the 15 of 30 s still counted
    await failLookups(ip, 15);

    // Then
    await expectLimited(await lookup(h, code, { ip }), '30');
  });

  it('keeps display exchanges open for an IP that is limited for codes', async () => {
    // Given
    const { id } = await startSession(lib);
    const token = await displayToken(lib, id);
    const ip = newIp();
    await failLookups(ip, 30);

    // When
    const response = await exchange(h, token, { ip });

    // Then
    expect(response.status).toBe(200);
  });

  it('gives display exchanges their own limit of 30 failures', async () => {
    // Given
    const { id, code } = await startSession(lib);
    const token = await displayToken(lib, id);
    const ip = newIp();
    await failExchanges(ip, 29);
    for (let n = 0; n < 5; n += 1) await exchange(h, 'short', { ip });
    expect((await exchange(h, token, { ip })).status).toBe(200);

    // When
    await failExchanges(ip, 1);

    // Then
    await expectLimited(await exchange(h, token, { ip }), '60');
    expect((await exchange(h, 'short', { ip })).status).toBe(400);
    expect((await lookup(h, code, { ip })).status).toBe(200);
    expect((await exchange(h, token, { ip: newIp() })).status).toBe(200);
  });
});

describe('privacy and logs (AC-14)', () => {
  const TITLE = 'Zq Secret Plan';
  const NICKNAME = 'Zq-Nickname';
  const CODE = '918273';
  const AGENT = 'zq-agent/9.9';

  let lib: Library;
  let h: AuthHarness;
  let codes: string[] = [];
  let other = 200_000;

  beforeAll(async () => {
    lib = await createHost({
      limits: 'on',
      maxParticipants: 2,
      pickJoinCode: () => codes.shift() ?? String((other += 1)),
    });
    h = lib.w.h;
  }, 120_000);

  /** The session holding `CODE`; ended after its test, so the next one gets the code again. */
  let secretId: string | undefined;
  const startSecret = async () => {
    codes = [CODE];
    const session = await startSession(lib, 'owner', TITLE);
    secretId = session.id;
    expect(session.code).toBe(CODE);
    return session;
  };
  const endSession = (id: string) => hostCall(lib, 'owner', 'POST', `/sessions/${id}/end`);
  afterEach(async () => {
    codes = [];
    if (secretId) await endSession(secretId);
    secretId = undefined;
  });
  const client = { ip: TEST_IP, headers: { 'User-Agent': AGENT } };

  /** Searches the lines written since `from` for every value, in any case. */
  const leaked = (from: number, values: string[]): string[] => {
    const text = h.lines.slice(from).join('\n').toLowerCase();
    return values.filter((value) => text.includes(value.toLowerCase()));
  };

  it('logs only ids, status and timing over every route and a refused variant of each', async () => {
    // Given
    const from = h.lines.length;
    const session = await startSecret();

    // When
    const statuses: number[] = [];
    const record = async (call: Promise<Response>): Promise<Response> => {
      const response = await call;
      statuses.push(response.status);
      return response;
    };
    await record(startCall(lib, 'owner', session.presentationId));
    await record(hostCall(lib, 'owner', 'GET', '/sessions?status=active'));
    await record(hostCall(lib, 'owner', 'GET', '/sessions?status=zq'));
    await record(hostCall(lib, 'owner', 'GET', `/sessions/${session.id}`));
    await record(hostCall(lib, 'owner', 'GET', `/sessions/${UNKNOWN_ID}`));
    await record(lookup(h, CODE, client));
    await record(lookup(h, UNKNOWN_CODE, client));
    const response = await record(join(h, session.code, NICKNAME, client));
    const participant = onlyCookie(response).value;
    await record(join(h, session.code, NICKNAME, client));
    const linked = await record(
      hostCall(lib, 'owner', 'POST', `/sessions/${session.id}/display-link`),
    );
    const token = ((await linked.json()) as { url: string }).url.slice('/display/'.length);
    await record(exchange(h, token, client));
    await record(exchange(h, UNKNOWN_TOKEN, client));
    await record(endSession(UNKNOWN_ID));
    await record(endSession(session.id));
    await record(hostCall(lib, 'owner', 'POST', `/sessions/${session.id}/display-link`));

    // Then
    expect(statuses).toEqual([
      409, 200, 400, 200, 404, 200, 404, 201, 409, 200, 200, 404, 404, 200, 409,
    ]);
    expect(
      leaked(from, [
        TITLE,
        NICKNAME,
        CODE,
        token,
        participant,
        UNKNOWN_TOKEN,
        TEST_IP,
        AGENT,
        HOST_NAME,
        lib.w.people.owner.cookie.split('=')[1] ?? '',
        'synapse_p_',
        'synapse_d_',
      ]),
    ).toEqual([]);
    for (const event of ['session_started', 'participant_joined', 'display_joined']) {
      expect(logEntries({ lines: h.lines.slice(from) }, event)).toHaveLength(1);
    }
  });

  it.each([
    ['/api/live/codes/918273', '/api/live/codes/:code'],
    ['/api/live/codes/918/273', '/api/live/codes/:code'],
    ['/j/918273', '/j/:code'],
    ['/j/918/273', '/j/:code'],
    [`/display/${'Zq7'.repeat(14)}Z`, '/display/:token'],
    [`/display/${'Zq7'.repeat(7)}/${'Zq7'.repeat(7)}`, '/display/:token'],
  ])('logs the path %s as %s', async (requested, pattern) => {
    // Given
    const from = h.lines.length;

    // When
    await h.get(requested);

    // Then
    const entries = logEntries({ lines: h.lines.slice(from) }, 'request');
    expect(entries.map((entry) => entry['path'])).toEqual([pattern]);
    expect(leaked(from, ['918273', '918/273', 'Zq7Zq7'])).toEqual([]);
  });

  it('keeps nickname, title and code out of the log when storing a participant fails', async () => {
    // Given
    const session = await startSecret();
    const from = h.lines.length;
    const restore = failInserts(lib, 'participants');

    // When
    let response: Response;
    try {
      response = await join(h, session.code, NICKNAME, client);
    } finally {
      restore();
    }

    // Then
    expect(response.status).toBe(500);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await response.text()).not.toContain('zq-database-text');
    expect(leaked(from, [NICKNAME, TITLE, CODE, TEST_IP, AGENT])).toEqual([]);
  });

  it('puts no title, nickname, host name or database text in any error body', async () => {
    // Given
    const OTHER_HOST = 'Zq Other Host';
    const session = await startSecret();
    const seat = await joined(h, session.code, NICKNAME);
    const gone = await joined(h, session.code, 'Removed one');
    setParticipantStatus(lib, gone.id, 'removed');
    const empty = seedPresentation(lib, { title: TITLE, slides: 0 });
    const draft = seedPresentation(lib, { title: TITLE });
    updateSlideRow(lib, slideIdsOf(lib, draft)[0] ?? '', {
      config: '{"title":"","body":""}',
      ready: 0,
    });
    const ended = await startSession(lib, 'owner', TITLE);
    await endSession(ended.id);
    const theirs = await startSession(lib, 'owner', TITLE);
    h.sqlite
      .prepare(
        "INSERT INTO users (id, email, display_name, email_verified, created_at, updated_at) VALUES ('other', 'zq.other@example.com', ?, 1, 1, 1)",
      )
      .run(OTHER_HOST);
    h.sqlite.prepare("UPDATE sessions SET host_user_id = 'other' WHERE id = ?").run(theirs.id);
    const limited = { ip: '198.51.101.200' };
    for (let n = 0; n < 30; n += 1) await lookup(h, UNKNOWN_CODE, limited);

    // When
    const errors = [
      await startCall(lib, 'owner', session.presentationId),
      await startCall(lib, 'owner', empty),
      await startCall(lib, 'owner', draft),
      await startCall(lib, 'owner', UNKNOWN_ID),
      await startCall(lib, null, empty),
      await hostCall(lib, 'owner', 'GET', `/sessions/${UNKNOWN_ID}`),
      await hostCall(lib, 'owner', 'GET', `/sessions/${theirs.id}`),
      await hostCall(lib, 'owner', 'POST', `/sessions/${ended.id}/display-link`),
      await join(h, session.code, NICKNAME),
      await join(h, session.code, NICKNAME, { cookie: gone.cookie }),
      await join(h, UNKNOWN_CODE, NICKNAME),
      await joinRaw(h, { code: session.code, nickname: NICKNAME, [TITLE]: 1 }),
      await lookup(h, UNKNOWN_CODE, { cookie: seat.cookie }),
      await lookup(h, session.code, limited),
      await exchange(h, UNKNOWN_TOKEN),
    ];
    await joined(h, session.code, 'Second');
    errors.push(await join(h, session.code, 'Third'));
    lockJoining(lib, session.id);
    errors.push(await join(h, session.code, NICKNAME));
    const restore = failInserts(lib, 'sessions');
    try {
      errors.push(await startCall(lib, 'owner', seedPresentation(lib, { title: TITLE })));
    } finally {
      restore();
    }

    // Then
    const codesSeen: string[] = [];
    for (const response of errors) {
      codesSeen.push((await errorOf(response)).code);
      expect(response.headers.getSetCookie()).toEqual([]);
      const body = (await response.text()).toLowerCase();
      const secrets = [TITLE, NICKNAME, HOST_NAME, OTHER_HOST, CODE, 'zq-database-text', 'sqlite'];
      for (const secret of secrets) expect(body).not.toContain(secret.toLowerCase());
    }
    expect(codesSeen).toEqual([
      'session_already_active',
      'presentation_empty',
      'presentation_not_ready',
      'presentation_not_found',
      'unauthenticated',
      'session_not_found',
      'forbidden',
      'session_ended',
      'nickname_taken',
      'participant_removed',
      'session_not_found',
      'validation_failed',
      'session_not_found',
      'rate_limited',
      'session_not_found',
      'session_full',
      'joining_locked',
      'internal_error',
    ]);
  });

  it('adds Secure to both cookies when NODE_ENV is production', async () => {
    // Given
    const production = await createHost({ nodeEnv: 'production' });
    const session = await startSession(production);
    const token = await displayToken(production, session.id);

    // When
    const person = await join(production.w.h, session.code, 'Ada');
    const screen = await exchange(production.w.h, token);

    // Then
    expect(cookiePairOf(person)).toMatch(/^synapse_p_/);
    expect(onlyCookie(person).attributes.has('secure')).toBe(true);
    expect(onlyCookie(screen).attributes.has('secure')).toBe(true);
  }, 120_000);
});
