import { createHash } from 'node:crypto';
import { displaySessionResponse, joinSessionResponse } from '@synapse/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  FOREIGN_ORIGIN,
  errorOf,
  type Library,
} from '../presentations/presentation-http-test-support.js';
import { onlyCookie, type AuthHarness } from '../test-support.js';
import {
  createHost,
  displayToken,
  exchange,
  hostCall,
  join,
  joinRaw,
  joined,
  liveRows,
  lockJoining,
  lookup,
  lookupBody,
  setParticipantStatus,
  startSession,
} from './live-spec-support.js';

/** The cap of this file's app, set through `SESSION_MAX_PARTICIPANTS`. */
const CAP = 2;

let lib: Library;
let h: AuthHarness;

beforeAll(async () => {
  lib = await createHost({ maxParticipants: CAP });
  h = lib.w.h;
}, 120_000);

const end = (id: string) => hostCall(lib, 'owner', 'POST', `/sessions/${id}/end`);
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const fill = async (code: string): Promise<void> => {
  await joined(h, code, 'Filler one');
  await joined(h, code, 'Filler two');
};

async function expectRefusal(response: Response, status: number, code: string): Promise<void> {
  expect(response.status).toBe(status);
  expect((await errorOf(response)).code).toBe(code);
  expect(response.headers.getSetCookie()).toEqual([]);
}

describe('GET /api/live/codes/:code (AC-8)', () => {
  it.each([
    { label: 'open', locked: false, full: false, answer: { joinable: true } },
    { label: 'locked', locked: true, full: false, answer: { joinable: false, reason: 'locked' } },
    { label: 'full', locked: false, full: true, answer: { joinable: false, reason: 'full' } },
    {
      label: 'locked and full',
      locked: true,
      full: true,
      answer: { joinable: false, reason: 'locked' },
    },
  ])('answers a new person for a session that is $label', async ({ locked, full, answer }) => {
    // Given
    const { id, code } = await startSession(lib, 'owner', 'Looked up');
    if (full) await fill(code);
    if (locked) lockJoining(lib, id);

    // When
    const response = await lookup(h, code);

    // Then
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await lookupBody(response)).toEqual({ sessionId: id, title: 'Looked up', ...answer });
  });

  it('finds a code written with spaces', async () => {
    // Given
    const { id, code } = await startSession(lib);

    // When
    const response = await lookup(h, ` ${code.slice(0, 3)} ${code.slice(3)} `);

    // Then
    expect((await lookupBody(response)).sessionId).toBe(id);
  });

  it('answers joinable to an active participant of a locked and full session', async () => {
    // Given
    const { id, code } = await startSession(lib);
    const { cookie } = await joined(h, code, 'Seated');
    await joined(h, code, 'Other');
    lockJoining(lib, id);

    // When
    const body = await lookupBody(await lookup(h, code, { cookie }));

    // Then
    expect(body.joinable).toBe(true);
  });

  it('ignores the cookie of a removed participant', async () => {
    // Given
    const { id, code } = await startSession(lib);
    const seat = await joined(h, code, 'Removed');
    setParticipantStatus(lib, seat.id, 'removed');
    lockJoining(lib, id);

    // When
    const body = await lookupBody(await lookup(h, code, { cookie: seat.cookie }));

    // Then
    expect(body).toMatchObject({ joinable: false, reason: 'locked' });
  });

  it('answers the same 404 body for an unknown code, an ended code and text that is no code', async () => {
    // Given
    const ended = await startSession(lib);
    await end(ended.id);
    const unused = '000000';
    expect(h.queryAll('SELECT id FROM sessions WHERE join_code = ?', unused)).toEqual([]);

    // When
    const responses = await Promise.all(
      [unused, ended.code, 'abc', '12345', '1234567'].map((code) => lookup(h, code)),
    );

    // Then
    const bodies = await Promise.all(responses.map((response) => response.text()));
    expect(responses.map((response) => response.status)).toEqual([404, 404, 404, 404, 404]);
    expect(new Set(bodies).size).toBe(1);
    expect(bodies[0]).toContain('session_not_found');
  });
});

describe('POST /api/live/join (AC-9)', () => {
  it.each(['lobby', 'live'])(
    'in a %s session answers 201, stores an active participant and sets the cookie',
    async (status) => {
      // Given
      const { id, code } = await startSession(lib);
      h.sqlite.prepare('UPDATE sessions SET status = ? WHERE id = ?').run(status, id);

      // When
      const response = await join(h, `${code.slice(0, 3)} ${code.slice(3)}`, '  Ada  ');

      // Then
      expect(response.status).toBe(201);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      const text = await response.clone().text();
      const body = joinSessionResponse.parse(await response.json());
      expect(body).toMatchObject({ sessionId: id, participant: { nickname: 'Ada' } });

      const cookie = onlyCookie(response);
      expect(cookie.name).toBe(`synapse_p_${id}`);
      expect(Buffer.from(cookie.value, 'base64url')).toHaveLength(32);
      expect(cookie.value).toMatch(/^[\w-]{43}$/);
      expect(Object.fromEntries(cookie.attributes)).toEqual({
        'max-age': '32400',
        path: '/',
        httponly: '',
        samesite: 'Lax',
      });
      expect(text).not.toContain(cookie.value);

      const rows = h.queryAll<Record<string, unknown>>(
        'SELECT * FROM participants WHERE session_id = ?',
        id,
      );
      expect(rows).toHaveLength(1);
      // The columns of #34 and no other: no IP address, no user agent.
      expect(Object.keys(rows[0] ?? {}).sort()).toEqual([
        'id',
        'joined_at',
        'nickname',
        'nickname_key',
        'removed_at',
        'session_id',
        'status',
        'token_hash',
      ]);
      expect(rows[0]).toMatchObject({
        id: body.participant.id,
        nickname: 'Ada',
        status: 'active',
        token_hash: sha256(cookie.value),
      });
    },
  );

  it('returns the same seat to the same browser in a locked and full session', async () => {
    // Given
    const { id, code } = await startSession(lib);
    const seat = await joined(h, code, 'Ada');
    await joined(h, code, 'Other');
    lockJoining(lib, id);
    const before = liveRows(lib);

    // When
    const response = await join(h, code, 'Grace', { cookie: seat.cookie });

    // Then
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({
      sessionId: id,
      participant: { id: seat.id, nickname: 'Ada' },
    });
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(liveRows(lib)).toBe(before);
  });

  it('joins a browser as a new person when its cookie belongs to another session', async () => {
    // Given
    const first = await startSession(lib);
    const second = await startSession(lib);
    const seat = await joined(h, first.code, 'Ada');
    setParticipantStatus(lib, seat.id, 'removed');
    const token = seat.cookie.split('=')[1] ?? '';

    // When
    const responses = [
      await join(h, second.code, 'Ada', { cookie: seat.cookie }),
      await join(h, second.code, 'Grace', { cookie: `synapse_p_${second.id}=${token}` }),
    ];

    // Then
    expect(responses.map((response) => response.status)).toEqual([201, 201]);
  });

  it.each([
    { label: 'a nickname of 25 characters', body: { nickname: 'a'.repeat(25) } },
    { label: 'an empty nickname', body: { nickname: '   ' } },
    { label: 'a control character', body: { nickname: 'a\u0007b' } },
    { label: 'a code of 5 digits', body: { code: '12345' } },
    { label: 'an extra key', body: { extra: true } },
  ])('with $label answers 400 and sets no cookie', async ({ body }) => {
    // Given
    const { code } = await startSession(lib);
    const before = liveRows(lib);

    // When
    const response = await joinRaw(h, { code, nickname: 'Ada', ...body });

    // Then
    await expectRefusal(response, 400, 'validation_failed');
    expect(liveRows(lib)).toBe(before);
  });
});

describe('join refused (AC-10)', () => {
  it.each([
    { label: 'foreign', origin: FOREIGN_ORIGIN },
    { label: 'missing', origin: null },
  ])('with a $label Origin answers 403 before the body is read', async ({ origin }) => {
    // Given
    const before = liveRows(lib);

    // When
    const response = await joinRaw(h, { nonsense: true }, { origin });

    // Then
    await expectRefusal(response, 403, 'origin_rejected');
    expect(liveRows(lib)).toBe(before);
  });

  it('for the code of an ended session answers 404 session_not_found', async () => {
    // Given
    const { id, code } = await startSession(lib);
    await end(id);
    const before = liveRows(lib);

    // When
    const response = await join(h, code, 'Ada');

    // Then
    await expectRefusal(response, 404, 'session_not_found');
    expect(liveRows(lib)).toBe(before);
  });

  it.each([
    {
      label: 'a removed participant’s cookie in a locked and full session',
      removed: true,
      locked: true,
      full: true,
      nickname: 'Ada',
      status: 403,
      code: 'participant_removed',
    },
    {
      label: 'a locked and full session',
      locked: true,
      full: true,
      nickname: 'filler one',
      status: 409,
      code: 'joining_locked',
    },
    {
      label: 'a full session and a taken nickname',
      full: true,
      nickname: 'filler one',
      status: 409,
      code: 'session_full',
    },
    {
      label: 'the nickname of a removed participant in another case',
      nickname: 'GONE',
      status: 409,
      code: 'nickname_taken',
    },
  ])(
    'with $label answers $status $code and stores nothing',
    async ({ removed, locked, full, nickname, status, code }) => {
      // Given
      const session = await startSession(lib);
      const gone = await joined(h, session.code, 'Gone');
      setParticipantStatus(lib, gone.id, 'removed');
      if (full) await fill(session.code);
      if (locked) lockJoining(lib, session.id);
      const before = liveRows(lib);

      // When
      const response = await join(
        h,
        session.code,
        nickname,
        removed ? { cookie: gone.cookie } : {},
      );

      // Then
      await expectRefusal(response, status, code);
      expect(liveRows(lib)).toBe(before);
    },
  );

  it('gives one of two simultaneous joins with the same nickname key 201', async () => {
    // Given
    const { id, code } = await startSession(lib);

    // When
    const responses = await Promise.all([join(h, code, 'Ada'), join(h, code, 'ADA')]);

    // Then
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    const loser = responses.find((response) => response.status === 409) as Response;
    expect((await errorOf(loser)).code).toBe('nickname_taken');
    expect(h.queryAll('SELECT id FROM participants WHERE session_id = ?', id)).toHaveLength(1);
  });

  it('returns a restored participant to the same seat', async () => {
    // Given
    const { code } = await startSession(lib);
    const seat = await joined(h, code, 'Ada');
    setParticipantStatus(lib, seat.id, 'removed');
    expect((await join(h, code, 'Ada', { cookie: seat.cookie })).status).toBe(403);
    setParticipantStatus(lib, seat.id, 'active');

    // When
    const response = await join(h, code, 'Ada', { cookie: seat.cookie });

    // Then
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ participant: { id: seat.id } });
  });
});

describe('look-alike nicknames', () => {
  /** U+00E9, and the same letter as `e`, a zero-width space and a combining acute accent. */
  const COMPOSED = '\u00e9';
  const LOOK_ALIKE = 'e\u200b\u0301';
  /** The key that was stored for `LOOK_ALIKE` before the key was normalized again. */
  const OLD_KEY = 'e\u0301';

  const storedKey = (participantId: string): string | undefined =>
    h.queryAll<{ nickname_key: string }>(
      'SELECT nickname_key FROM participants WHERE id = ?',
      participantId,
    )[0]?.nickname_key;

  const seatWithOldKey = async (code: string) => {
    const seat = await joined(h, code, LOOK_ALIKE);
    h.sqlite.prepare('UPDATE participants SET nickname_key = ? WHERE id = ?').run(OLD_KEY, seat.id);
    return seat;
  };

  it.each([
    { label: 'the composed spelling first', first: COMPOSED, second: LOOK_ALIKE },
    { label: 'the look-alike first', first: LOOK_ALIKE, second: COMPOSED },
  ])('with $label answers 409 nickname_taken and stores nothing', async ({ first, second }) => {
    // Given
    const { code } = await startSession(lib);
    await joined(h, code, first);
    const before = liveRows(lib);

    // When
    const response = await join(h, code, second);

    // Then
    await expectRefusal(response, 409, 'nickname_taken');
    expect(liveRows(lib)).toBe(before);
  });

  it('refuses the look-alike of a removed participant’s nickname and stores nothing', async () => {
    // Given
    const { code } = await startSession(lib);
    setParticipantStatus(lib, (await joined(h, code, COMPOSED)).id, 'removed');
    const before = liveRows(lib);

    // When
    const response = await join(h, code, LOOK_ALIKE);

    // Then
    await expectRefusal(response, 409, 'nickname_taken');
    expect(liveRows(lib)).toBe(before);
  });

  it('accepts a nickname that differs in a visible mark', async () => {
    // Given
    const { code } = await startSession(lib);
    await joined(h, code, COMPOSED);

    // When
    const response = await join(h, code, 'e');

    // Then
    expect(response.status).toBe(201);
    expect(joinSessionResponse.parse(await response.json()).participant.nickname).toBe('e');
  });

  it('accepts the look-alike in another session and returns it as typed', async () => {
    // Given
    const first = await startSession(lib);
    const second = await startSession(lib);
    await joined(h, first.code, COMPOSED);

    // When
    const response = await join(h, second.code, LOOK_ALIKE);

    // Then
    expect(response.status).toBe(201);
    expect(joinSessionResponse.parse(await response.json()).participant.nickname).toBe(LOOK_ALIKE);
  });

  it('returns a participant with an old key to the same seat and keeps the key', async () => {
    // Given
    const { code } = await startSession(lib);
    const seat = await seatWithOldKey(code);

    // When
    const response = await join(h, code, COMPOSED, { cookie: seat.cookie });

    // Then
    expect(response.status).toBe(200);
    expect(joinSessionResponse.parse(await response.json()).participant).toEqual({
      id: seat.id,
      nickname: LOOK_ALIKE,
    });
    expect(storedKey(seat.id)).toBe(OLD_KEY);
  });

  it('accepts the composed spelling while another participant holds an old key', async () => {
    // Given
    const { code } = await startSession(lib);
    await seatWithOldKey(code);

    // When
    const response = await join(h, code, COMPOSED);

    // Then
    expect(response.status).toBe(201);
  });
});

describe('capacity (AC-11)', () => {
  it('does not count removed participants', async () => {
    // Given
    const { code } = await startSession(lib);
    await joined(h, code, 'Active');
    setParticipantStatus(lib, (await joined(h, code, 'Removed')).id, 'removed');

    // When
    const last = await join(h, code, 'Last');
    const next = await join(h, code, 'Next');

    // Then
    expect(last.status).toBe(201);
    await expectRefusal(next, 409, 'session_full');
  });

  it('gives exactly one of two simultaneous joins the last place', async () => {
    // Given
    const { id, code } = await startSession(lib);
    await joined(h, code, 'First');

    // When
    const responses = await Promise.all([join(h, code, 'Left'), join(h, code, 'Right')]);

    // Then
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    const loser = responses.find((response) => response.status === 409) as Response;
    expect((await errorOf(loser)).code).toBe('session_full');
    expect(h.queryAll('SELECT id FROM participants WHERE session_id = ?', id)).toHaveLength(CAP);
  });
});

describe('POST /api/live/display (AC-12)', () => {
  it('lets several browsers exchange the current token and sets the display cookie', async () => {
    // Given
    const { id } = await startSession(lib);
    const token = await displayToken(lib, id);

    // When
    const responses = [await exchange(h, token), await exchange(h, token)];

    // Then
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(displaySessionResponse.parse(await response.json())).toEqual({ sessionId: id });
      const cookie = onlyCookie(response);
      expect([cookie.name, cookie.value]).toEqual([`synapse_d_${id}`, token]);
      expect(Object.fromEntries(cookie.attributes)).toEqual({
        'max-age': '32400',
        path: '/',
        httponly: '',
        samesite: 'Lax',
      });
    }
  });

  it('answers the same 404 for an unknown, a replaced and an ended session’s token', async () => {
    // Given
    const replacedSession = await startSession(lib);
    const replaced = await displayToken(lib, replacedSession.id);
    await displayToken(lib, replacedSession.id);
    const endedSession = await startSession(lib);
    const ended = await displayToken(lib, endedSession.id);
    await end(endedSession.id);

    // When
    const responses = [
      await exchange(h, 'a'.repeat(43)),
      await exchange(h, replaced),
      await exchange(h, ended),
    ];

    // Then
    const bodies = await Promise.all(responses.map((response) => response.clone().text()));
    for (const response of responses) await expectRefusal(response, 404, 'session_not_found');
    expect(new Set(bodies).size).toBe(1);
  });

  it.each(['a'.repeat(42), 'a'.repeat(44), `${'a'.repeat(42)}!`])(
    'with a token of the wrong shape (%s) answers 400',
    async (token) => {
      await expectRefusal(await exchange(h, token), 400, 'validation_failed');
    },
  );

  it.each([
    { label: 'foreign', origin: FOREIGN_ORIGIN },
    { label: 'missing', origin: null },
  ])('with a $label Origin answers 403 and sets no cookie', async ({ origin }) => {
    // Given
    const { id } = await startSession(lib);
    const token = await displayToken(lib, id);

    // When
    const response = await exchange(h, token, { origin });

    // Then
    await expectRefusal(response, 403, 'origin_rejected');
  });
});
