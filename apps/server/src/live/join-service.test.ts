import { describe, expect, it } from 'vitest';
import {
  JoiningLockedError,
  NicknameTakenError,
  ParticipantRemovedError,
  SessionFullError,
  SessionNotFoundError,
} from '../errors.js';
import { ADA, WORKSPACE_ID, countOf, rowOf } from '../presentations/presentation-test-support.js';
import { hashSecretToken } from '../secret-token.js';
import { JoinService, type ParticipantTokenReader } from './join-service.js';
import { createLiveFixture } from './live-test-support.js';

const NEW_BROWSER: ParticipantTokenReader = () => undefined;

function setup(maxParticipants = 500) {
  const f = createLiveFixture();
  const session = f.sessions.start(WORKSPACE_ID, ADA, f.addPresentation());
  const joins = new JoinService({ repository: f.repository, maxParticipants });
  const code = session.joinCode ?? '';
  const join = (nickname: string, tokenOf = NEW_BROWSER) => joins.join({ code, nickname }, tokenOf);
  /** Joins and returns a browser that holds the new cookie. */
  const seated = (nickname: string): ParticipantTokenReader => {
    const { token } = join(nickname);
    return (sessionId) => (sessionId === session.id ? token : undefined);
  };
  const lock = () =>
    f.sqlite.exec("UPDATE sessions SET state = json_set(state, '$.joinLocked', json('true'))");
  const remove = (nickname: string) =>
    f.sqlite.prepare("UPDATE participants SET status = 'removed' WHERE nickname = ?").run(nickname);
  return { f, session, joins, code, join, seated, lock, remove };
}

describe('JoinService.lookup', () => {
  it.each(['abc', '999999', '12345'])('answers session_not_found for %s', (text) => {
    const { joins } = setup();

    expect(() => joins.lookup(text, NEW_BROWSER)).toThrow(SessionNotFoundError);
  });

  it('answers session_not_found for the code of an ended session', () => {
    const { f, joins, session, code } = setup();
    f.sessions.end(WORKSPACE_ID, ADA, session.id);

    expect(() => joins.lookup(code, NEW_BROWSER)).toThrow(SessionNotFoundError);
  });

  it('finds a code typed with spaces', () => {
    const { joins, session, code } = setup();

    const answer = joins.lookup(`${code.slice(0, 3)} ${code.slice(3)}`, NEW_BROWSER);

    expect(answer).toEqual({ sessionId: session.id, title: 'Team quiz', joinable: true });
  });

  it('says full when the last place is taken', () => {
    const { joins, join, code } = setup(1);
    join('Ada');

    expect(joins.lookup(code, NEW_BROWSER)).toMatchObject({ joinable: false, reason: 'full' });
  });

  it('says locked when the session is locked and full', () => {
    const { joins, join, lock, code } = setup(1);
    join('Ada');
    lock();

    expect(joins.lookup(code, NEW_BROWSER)).toMatchObject({ joinable: false, reason: 'locked' });
  });

  it('is joinable for an active participant even when locked and full', () => {
    const { joins, seated, lock, code } = setup(1);
    const browser = seated('Ada');
    lock();

    expect(joins.lookup(code, browser)).toMatchObject({ joinable: true });
  });

  it('ignores the cookie of a removed participant', () => {
    const { joins, seated, lock, remove, code } = setup();
    const browser = seated('Ada');
    remove('Ada');
    lock();

    expect(joins.lookup(code, browser)).toMatchObject({ joinable: false, reason: 'locked' });
  });
});

describe('JoinService.join', () => {
  it('stores an active participant with the hash of the token only', () => {
    const { f, join, session } = setup();

    const { body, token } = join('Ada');

    expect(body).toEqual({
      sessionId: session.id,
      participant: { id: body.participant.id, nickname: 'Ada' },
    });
    expect(rowOf(f.sqlite, 'SELECT nickname_key, status, token_hash FROM participants')).toEqual({
      nickname_key: 'ada',
      status: 'active',
      token_hash: hashSecretToken(token ?? ''),
    });
  });

  it('returns the same seat to the same browser, without a new token or row', () => {
    const { f, join, lock } = setup(1);
    const first = join('Ada');
    lock();

    const again = join('Grace', () => first.token);

    expect(again.token).toBeUndefined();
    expect(again.body.participant).toEqual({ id: first.body.participant.id, nickname: 'Ada' });
    expect(countOf(f.sqlite, 'participants')).toBe(1);
  });

  it('joins a browser with an unknown token as a new person', () => {
    const { f, join } = setup();
    join('Ada');

    const result = join('Grace', () => 'not-a-token-of-this-session');

    expect(result.token).toBeDefined();
    expect(countOf(f.sqlite, 'participants')).toBe(2);
  });

  it('refuses a removed participant before looking at the lock', () => {
    const { join, seated, lock, remove } = setup();
    const browser = seated('Ada');
    remove('Ada');
    lock();

    expect(() => join('Grace', browser)).toThrow(ParticipantRemovedError);
  });

  it('refuses a locked session before looking at the capacity', () => {
    const { join, lock } = setup(1);
    join('Ada');
    lock();

    expect(() => join('Grace')).toThrow(JoiningLockedError);
  });

  it('refuses a full session before looking at the nickname', () => {
    const { join } = setup(1);
    join('Ada');

    expect(() => join('Ada')).toThrow(SessionFullError);
  });

  it('admits the last place and refuses the next; removed participants do not count', () => {
    const { join, remove } = setup(2);
    join('Ada');
    join('Gone');
    remove('Gone');

    expect(join('Grace').token).toBeDefined();
    expect(() => join('Linus')).toThrow(SessionFullError);
  });

  it('refuses the nickname of a removed participant in another case', () => {
    const { f, join, remove } = setup();
    join('Ada');
    remove('Ada');

    expect(() => join('ADA')).toThrow(NicknameTakenError);
    expect(countOf(f.sqlite, 'participants')).toBe(1);
  });

  it('refuses a look-alike of the nickname of a removed participant', () => {
    const { f, join, remove } = setup();
    join('\u00E9');
    remove('\u00E9');

    expect(() => join('e\u200B\u0301')).toThrow(NicknameTakenError);
    expect(countOf(f.sqlite, 'participants')).toBe(1);
  });

  /** A participant whose key was stored before keys were normalized a second time. */
  function withOldKey() {
    const context = setup();
    const first = context.join('\u00E9');
    context.f.sqlite.prepare('UPDATE participants SET nickname_key = ?').run('e\u0301');
    return { ...context, first };
  }

  it('returns a participant with an old key to the same seat and leaves the key', () => {
    const { f, join, first } = withOldKey();

    const again = join('\u00E9', () => first.token);

    expect(again.body.participant).toEqual({ id: first.body.participant.id, nickname: '\u00E9' });
    expect(again.token).toBeUndefined();
    expect(rowOf(f.sqlite, 'SELECT nickname_key FROM participants')).toEqual({
      nickname_key: 'e\u0301',
    });
  });

  it('does not reserve the composed spelling for an old key', () => {
    const { f, join } = withOldKey();

    const result = join('\u00E9');

    expect(result.token).toBeDefined();
    expect(countOf(f.sqlite, 'participants')).toBe(2);
  });

  it('refuses an unknown code', () => {
    const { joins } = setup();

    expect(() => joins.join({ code: '999999', nickname: 'Ada' }, NEW_BROWSER)).toThrow(
      SessionNotFoundError,
    );
  });
});

describe('JoinService.join with two active sessions', () => {
  /** Session A (from `setup`) holds Ada and, with a maximum of 1, is full. */
  function twoSessions() {
    const a = setup(1);
    const b = a.f.sessions.start(WORKSPACE_ID, ADA, a.f.addPresentation());
    const first = a.join('Ada');
    const joinB = (nickname: string, tokenOf = NEW_BROWSER) =>
      a.joins.join({ code: b.joinCode ?? '', nickname }, tokenOf);
    return { first, b, joinB };
  }

  it('counts places and nicknames per session', () => {
    const { b, joinB } = twoSessions();

    const result = joinB('Ada');

    expect(result.body).toMatchObject({ sessionId: b.id, participant: { nickname: 'Ada' } });
    expect(result.token).toBeDefined();
  });

  it('joins a browser holding the token of another session as a new person', () => {
    const { first, joinB } = twoSessions();

    const result = joinB('Grace', () => first.token);

    expect(result.body.participant.id).not.toBe(first.body.participant.id);
    expect(result.body.participant.nickname).toBe('Grace');
    expect(result.token).toBeDefined();
    expect(result.token).not.toBe(first.token);
  });
});

describe('JoinService.exchangeDisplayToken', () => {
  const tokenOf = (url: string) => url.slice('/display/'.length);

  it('answers the session of the current token only', () => {
    const { f, joins, session } = setup();
    const old = tokenOf(f.sessions.createDisplayLink(WORKSPACE_ID, ADA, session.id));
    const current = tokenOf(f.sessions.createDisplayLink(WORKSPACE_ID, ADA, session.id));

    expect(joins.exchangeDisplayToken(current)).toBe(session.id);
    expect(() => joins.exchangeDisplayToken(old)).toThrow(SessionNotFoundError);
  });

  it('refuses the token of an ended session', () => {
    const { f, joins, session } = setup();
    const token = tokenOf(f.sessions.createDisplayLink(WORKSPACE_ID, ADA, session.id));
    f.sessions.end(WORKSPACE_ID, ADA, session.id);

    expect(() => joins.exchangeDisplayToken(token)).toThrow(SessionNotFoundError);
  });
});
