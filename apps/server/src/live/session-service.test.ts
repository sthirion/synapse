import { sessionContentSnapshot, sessionResponse, sessionState } from '@synapse/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  ForbiddenError,
  PresentationEmptyError,
  PresentationNotFoundError,
  PresentationNotReadyError,
  SessionAlreadyActiveError,
  SessionEndedError,
  SessionNotFoundError,
} from '../errors.js';
import {
  ADA,
  GRACE,
  OTHER_WORKSPACE_ID,
  WORKSPACE_ID,
  countOf,
  rowOf,
} from '../presentations/presentation-test-support.js';
import { hashSecretToken } from '../secret-token.js';
import { JoinCodeUnavailableError } from './join-code.js';
import { STARTED_AT, createLiveFixture, type LiveFixture } from './live-test-support.js';

interface StoredSession {
  host_user_id: string;
  mode: string;
  status: string;
  join_code: string | null;
  content_snapshot: string;
  state: string;
  ended_at: number | null;
  ended_reason: string | null;
  display_token_hash: string | null;
}

const stored = (f: LiveFixture, id: string): StoredSession =>
  rowOf<StoredSession>(f.sqlite, 'SELECT * FROM sessions WHERE id = ?', id);

const start = (f: LiveFixture, presentationId = f.addPresentation()) =>
  f.sessions.start(WORKSPACE_ID, ADA, presentationId);

function thrownBy(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error('nothing was thrown');
}

describe('SessionService.start', () => {
  it('answers a lobby session with the title, start time and join code', () => {
    const f = createLiveFixture();

    const session = start(f);

    expect(sessionResponse.parse({ session }).session).toMatchObject({
      title: 'Team quiz',
      status: 'lobby',
      joinCode: '000001',
      startedAt: STARTED_AT.toISOString(),
    });
  });

  it('stores the host, the live mode and the initial state', () => {
    const f = createLiveFixture();

    const row = stored(f, start(f).id);

    expect(row).toMatchObject({ host_user_id: ADA, mode: 'live', status: 'lobby' });
    expect(sessionState.parse(JSON.parse(row.state))).toEqual({
      seq: 0,
      slideIndex: -1,
      phase: 'idle',
      deadline: null,
      joinLocked: false,
      bannerVisible: true,
      blank: false,
      standings: 'hidden',
      slideStates: {},
    });
  });

  it('stores the strict snapshot with the slides in order', () => {
    const f = createLiveFixture();

    const row = stored(f, start(f, f.addPresentation(['One', 'Two'])).id);

    const snapshot = sessionContentSnapshot.parse(JSON.parse(row.content_snapshot));
    expect(snapshot.presentationTitle).toBe('Team quiz');
    expect(snapshot.slides.map((slide) => slide.config['title'])).toEqual(['One', 'Two']);
  });

  it('stores every field of a slide, with its notes and image', () => {
    const f = createLiveFixture();
    const image = f.addImage();
    const presentationId = f.addPresentation(['One'], [image]);
    const { version, slides } = f.service.get(WORKSPACE_ID, presentationId);
    const slideId = slides[0]?.id ?? '';
    f.service.updateSlide(WORKSPACE_ID, { id: ADA }, presentationId, version, slideId, {
      notes: 'Say hello',
    });

    const row = stored(f, start(f, presentationId).id);

    expect(sessionContentSnapshot.parse(JSON.parse(row.content_snapshot)).slides).toEqual([
      {
        id: slideId,
        type: 'content',
        configVersion: 1,
        config: { title: 'One', body: '' },
        notes: 'Say hello',
        image: { id: image, width: 40, height: 30, alt: '', decorative: true },
      },
    ]);
  });

  it('stores one image row per distinct image', () => {
    const f = createLiveFixture();
    const image = f.addImage();

    const { id } = start(f, f.addPresentation(['One', 'Two'], [image, image]));

    expect(countOf(f.sqlite, 'session_images', 'session_id = ? AND image_id = ?', id, image)).toBe(
      1,
    );
  });

  it('registers the session in the manager', () => {
    const f = createLiveFixture();

    const { id } = start(f);

    expect(f.manager.get(id)).toEqual({
      sessionId: id,
      workspaceId: WORKSPACE_ID,
      hostUserId: ADA,
    });
  });

  it('refuses a presentation of another workspace', () => {
    const f = createLiveFixture();
    const presentationId = f.addPresentation();

    expect(() => f.sessions.start(OTHER_WORKSPACE_ID, ADA, presentationId)).toThrow(
      PresentationNotFoundError,
    );
  });

  it('refuses a second active session and names the first, whoever hosts it', () => {
    const f = createLiveFixture();
    const presentationId = f.addPresentation();
    const first = f.sessions.start(WORKSPACE_ID, GRACE, presentationId);

    const error = thrownBy(() => start(f, presentationId));

    expect(error).toBeInstanceOf(SessionAlreadyActiveError);
    expect((error as SessionAlreadyActiveError).details).toEqual([
      { path: 'session', message: 'already_active', meta: { sessionId: first.id } },
    ]);
    expect(countOf(f.sqlite, 'sessions')).toBe(1);
  });

  it('starts again after the earlier session has ended', () => {
    const f = createLiveFixture();
    const presentationId = f.addPresentation();
    f.sessions.end(WORKSPACE_ID, ADA, start(f, presentationId).id);

    expect(start(f, presentationId).status).toBe('lobby');
  });

  it('refuses a presentation without slides', () => {
    const f = createLiveFixture();

    expect(() => start(f, f.addPresentation([]))).toThrow(PresentationEmptyError);
    expect(countOf(f.sqlite, 'sessions')).toBe(0);
  });

  it('names the active session before it finds that the slides are gone', () => {
    const f = createLiveFixture();
    const presentationId = f.addPresentation();
    start(f, presentationId);
    const { version, slides } = f.service.get(WORKSPACE_ID, presentationId);
    f.service.deleteSlide(WORKSPACE_ID, { id: ADA }, presentationId, version, slides[0]?.id ?? '');

    expect(() => start(f, presentationId)).toThrow(SessionAlreadyActiveError);
  });

  it('names every slide that is not ready with its 0-based position', () => {
    const f = createLiveFixture();
    const presentationId = f.addPresentation(['One', '', '']);
    const ids = f.service.get(WORKSPACE_ID, presentationId).slides.map((slide) => slide.id);

    const error = thrownBy(() => start(f, presentationId));

    expect(error).toBeInstanceOf(PresentationNotReadyError);
    expect((error as PresentationNotReadyError).details.map((detail) => detail.meta)).toEqual([
      { slideId: ids[1], position: 1 },
      { slideId: ids[2], position: 2 },
    ]);
  });

  it('picks again when the code belongs to an active session', () => {
    const picks = ['000042', '000042', '000043'];
    const f = createLiveFixture({ pickCode: () => picks.shift() ?? '' });
    start(f);

    expect(start(f).joinCode).toBe('000043');
  });

  it('uses the code of an ended session again', () => {
    const f = createLiveFixture({ pickCode: () => '000042' });
    f.sessions.end(WORKSPACE_ID, ADA, start(f).id);

    expect(start(f).joinCode).toBe('000042');
  });

  it('stores nothing and registers nothing when no code is free', () => {
    let ids = 0;
    const f = createLiveFixture({
      pickCode: () => '000042',
      newId: () => `session-${(ids += 1)}`,
    });
    start(f);
    const presentationId = f.addPresentation();

    expect(() => start(f, presentationId)).toThrow(JoinCodeUnavailableError);
    expect(countOf(f.sqlite, 'sessions')).toBe(1);
    expect(f.manager.get('session-2')).toBeUndefined();
  });

  it('rolls the session back when storing an image row fails', () => {
    const f = createLiveFixture({ newId: () => 'the-session' });
    const presentationId = f.addPresentation(['One'], [f.addImage()]);
    f.sqlite.exec(
      "CREATE TRIGGER fail_images BEFORE INSERT ON session_images BEGIN SELECT RAISE(ABORT, 'boom'); END",
    );

    expect(() => start(f, presentationId)).toThrow('boom');
    expect(countOf(f.sqlite, 'sessions')).toBe(0);
    expect(f.manager.get('the-session')).toBeUndefined();
  });
});

describe('SessionService.listActive', () => {
  it('counts active participants only and leaves ended sessions out', () => {
    const f = createLiveFixture();
    const ended = start(f);
    f.sessions.end(WORKSPACE_ID, ADA, ended.id);
    const { id } = start(f);
    const add = f.sqlite.prepare(
      'INSERT INTO participants (id, session_id, nickname, nickname_key, token_hash, status, joined_at) VALUES (?, ?, ?, ?, ?, ?, 1)',
    );
    add.run('p1', id, 'a', 'a', 'h1', 'active');
    add.run('p2', id, 'b', 'b', 'h2', 'removed');

    const list = f.sessions.listActive(WORKSPACE_ID);

    expect(list.map((s) => [s.id, s.participantCount, s.hostName])).toEqual([[id, 1, 'Ada']]);
  });

  it('orders newest first, then by id', () => {
    const times = [1000, 2000, 2000];
    const ids = ['c', 'b', 'a'];
    const f = createLiveFixture({
      now: () => new Date(times.shift() ?? 0),
      newId: () => ids.shift() ?? '',
    });
    start(f);
    start(f);
    start(f);

    expect(f.sessions.listActive(WORKSPACE_ID).map((s) => s.id)).toEqual(['a', 'b', 'c']);
  });

  it('gives null host fields once the host is gone', () => {
    const f = createLiveFixture();
    start(f);
    f.sqlite.exec('UPDATE sessions SET host_user_id = NULL');

    expect(f.sessions.listActive(WORKSPACE_ID)[0]).toMatchObject({
      hostUserId: null,
      hostName: null,
    });
  });
});

describe('SessionService host rules', () => {
  it.each([
    ['an unknown id', WORKSPACE_ID, 'nope'],
    ['another workspace', OTHER_WORKSPACE_ID, undefined],
  ])('answers session_not_found for %s', (_name, workspaceId, sessionId) => {
    const f = createLiveFixture();
    const { id } = start(f);

    expect(() => f.sessions.get(workspaceId, ADA, sessionId ?? id)).toThrow(SessionNotFoundError);
  });

  it.each(['get', 'end', 'createDisplayLink'] as const)(
    '%s is refused for anyone but the host',
    (method) => {
      const f = createLiveFixture();
      const { id } = start(f);

      expect(() => f.sessions[method](WORKSPACE_ID, GRACE, id)).toThrow(ForbiddenError);
      expect(stored(f, id)).toMatchObject({ status: 'lobby', display_token_hash: null });
    },
  );

  it('ends a session: no code, end time, reason host, gone from the manager', () => {
    const f = createLiveFixture();
    const { id } = start(f);

    const result = f.sessions.end(WORKSPACE_ID, ADA, id);

    expect(result).toMatchObject({ ended: true, session: { status: 'ended', joinCode: null } });
    expect(stored(f, id)).toMatchObject({
      status: 'ended',
      join_code: null,
      ended_at: STARTED_AT.getTime(),
      ended_reason: 'host',
    });
    expect(f.manager.get(id)).toBeUndefined();
  });

  it('leaves another active session as it is when one is ended', () => {
    const f = createLiveFixture();
    const first = start(f);
    const other = start(f);

    f.sessions.end(WORKSPACE_ID, ADA, first.id);

    expect(stored(f, other.id)).toMatchObject({
      status: 'lobby',
      join_code: other.joinCode,
      ended_at: null,
    });
  });

  it('leaves an ended session unchanged when it is ended again', () => {
    let at = 1000;
    const f = createLiveFixture({ now: () => new Date((at += 1000)) });
    const { id } = start(f);
    f.sessions.end(WORKSPACE_ID, ADA, id);
    const before = stored(f, id);

    const result = f.sessions.end(WORKSPACE_ID, ADA, id);

    expect(result.ended).toBe(false);
    expect(stored(f, id)).toEqual(before);
  });

  it('stores only the hash of a display token, replacing the previous one', () => {
    const f = createLiveFixture();
    const { id } = start(f);
    const first = f.sessions.createDisplayLink(WORKSPACE_ID, ADA, id);

    const second = f.sessions.createDisplayLink(WORKSPACE_ID, ADA, id);

    expect(second).toMatch(/^\/display\/[A-Za-z0-9_-]{43}$/);
    expect(second).not.toBe(first);
    expect(stored(f, id).display_token_hash).toBe(
      hashSecretToken(second.slice('/display/'.length)),
    );
  });

  it('tells the manager about an end and a new display link, but not about a refusal', () => {
    const f = createLiveFixture();
    const { id } = start(f);
    const displays = vi.spyOn(f.manager, 'disconnectDisplays');
    const ended = vi.spyOn(f.manager, 'end');

    expect(() => f.sessions.createDisplayLink(WORKSPACE_ID, GRACE, id)).toThrow(ForbiddenError);
    const afterRefusal = displays.mock.calls.length;
    f.sessions.createDisplayLink(WORKSPACE_ID, ADA, id);
    f.sessions.end(WORKSPACE_ID, ADA, id);
    f.sessions.end(WORKSPACE_ID, ADA, id);

    expect(afterRefusal).toBe(0);
    expect(displays.mock.calls).toEqual([[id]]);
    expect(ended.mock.calls).toEqual([[id]]);
  });

  it('refuses a display link for an ended session', () => {
    const f = createLiveFixture();
    const { id } = start(f);
    f.sessions.createDisplayLink(WORKSPACE_ID, ADA, id);
    f.sessions.end(WORKSPACE_ID, ADA, id);
    const hash = stored(f, id).display_token_hash;

    expect(() => f.sessions.createDisplayLink(WORKSPACE_ID, ADA, id)).toThrow(SessionEndedError);
    expect(stored(f, id).display_token_hash).toBe(hash);
  });
});
