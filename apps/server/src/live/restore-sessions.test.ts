import { createSlideRegistry, defineSlideType, type SlideRegistry } from '@synapse/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  answeringType,
  countingAggregator,
  fixtureDefinitions,
  fixtureRegistry,
} from '../../test/fixtures/slide-types.js';
import { createAuthSessionRepository } from '../auth/auth-session-repository.js';
import { createWorkspaceRepository } from '../workspaces/workspace-repository.js';
import { createRuntimeFixture, fakeClient, payloadsOf } from './live-runtime-test-support.js';
import { restoreSessions } from './restore-sessions.js';
import { SessionManager } from './session-manager.js';
import { HOST_ABSENT_LIMIT_MS, MAX_SESSION_DURATION_MS, checkSessions } from './session-limits.js';

const START = new Date('2026-12-24T10:00:00.000Z').getTime();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
});

/** A session on its second slide (answering, 30 seconds), then a process without it. */
function world() {
  const f = createRuntimeFixture();
  const { sqlite, sessionId, repository, responses, logger } = f;
  const ada = f.addParticipant('Ada');
  const manager = new SessionManager();
  const slideId = f.slideIds[1] ?? '';

  const openSlide = () => {
    f.runtime.execute({ cmd: 'start' });
    f.runtime.execute({ cmd: 'next' });
  };
  const restore = (registry: SlideRegistry = fixtureRegistry) => {
    f.runtime.dispose();
    restoreSessions({
      repository,
      responses,
      registry,
      logger,
      manager,
      now: () => Date.now(),
    });
  };
  /** What a client of the restored session would be sent. */
  const restoredRuntime = () => {
    const runtime = manager.existingRuntime(sessionId);
    if (!runtime) throw new Error('not restored');
    return runtime;
  };
  const connect = (identity: Parameters<typeof fakeClient>[0] = { role: 'host', userId: 'u' }) => {
    const client = fakeClient(identity);
    restoredRuntime().join(client);
    return client;
  };
  const answer = (participantId: string, choice: number, at = START) =>
    responses.save([
      {
        sessionId,
        slideId,
        participantId,
        payload: { choice },
        score: null,
        responseMs: null,
        submittedAt: at,
        updatedAt: at,
      },
    ]);
  const column = (name: string) =>
    sqlite.prepare(`SELECT ${name} FROM sessions WHERE id = ?`).pluck().get(sessionId);
  const set = (name: string, value: string | number) =>
    sqlite.prepare(`UPDATE sessions SET ${name} = ? WHERE id = ?`).run(value, sessionId);
  return {
    ...f,
    ada,
    manager,
    slideId,
    openSlide,
    restore,
    restoredRuntime,
    connect,
    answer,
    column,
    set,
  };
}

describe('restoreSessions (AC-4)', () => {
  it('holds an active session with the stored state, so nothing is sent differently', () => {
    const w = world();
    w.openSlide();
    w.answer(w.ada.id, 1);
    const stored = w.storedState();

    w.restore();
    const state = payloadsOf(
      w.connect({ role: 'participant', participantId: w.ada.id, nickname: 'Ada' }),
      'state',
    )[0];

    expect(state).toMatchObject({
      status: 'live',
      seq: stored.seq,
      phase: 'open',
      deadline: stored.deadline,
      me: { response: { choice: 1 } },
    });
  });

  it('keeps the phase of a slide the host left before the restart', () => {
    const w = world();
    w.openSlide();
    w.runtime.execute({ cmd: 'revealResults' });
    w.runtime.execute({ cmd: 'next' });

    w.restore();
    w.restoredRuntime().execute({ cmd: 'prev' });

    expect(w.storedState()).toMatchObject({ slideIndex: 1, phase: 'results' });
  });

  it('restores the stored deadline when the host returns to an open slide', () => {
    const w = world();
    w.openSlide();
    const { deadline } = w.storedState();
    w.runtime.execute({ cmd: 'next' });

    w.restore();
    w.restoredRuntime().execute({ cmd: 'prev' });

    expect(w.storedState()).toMatchObject({ slideIndex: 1, phase: 'open', deadline });
  });

  it('counts the stored answers of active participants only, and again after a restore', () => {
    const w = world();
    w.openSlide();
    const bob = w.addParticipant('Bob');
    w.answer(w.ada.id, 1);
    w.answer(bob.id, 2);
    w.repository.setParticipantStatus(bob.id, 'removed', new Date(START));

    w.restore();
    const host = w.connect();
    const before = payloadsOf(host, 'results').at(-1);
    w.restoredRuntime().execute({ cmd: 'restoreParticipant', participantId: bob.id });
    vi.advanceTimersByTime(1000);

    expect(before?.results).toEqual({ votes: { 1: 1 }, total: 1 });
    expect(payloadsOf(host, 'results').at(-1)?.results).toEqual({
      votes: { 1: 1, 2: 1 },
      total: 2,
    });
  });

  it('adds answers by submission time, then by id', () => {
    const w = world();
    w.openSlide();
    const bob = w.addParticipant('Bob');
    const cid = w.addParticipant('Cid');
    w.answer(w.ada.id, 1, START + 1);
    w.answer(bob.id, 2, START);
    w.answer(cid.id, 3, START);
    const setId = w.sqlite.prepare('UPDATE responses SET id = ? WHERE participant_id = ?');
    setId.run('b', bob.id);
    setId.run('a', cid.id);

    const order = w.responses.listForSlide(w.sessionId, w.slideId).map((row) => row.participantId);

    expect(order).toEqual([cid.id, bob.id, w.ada.id]);
  });

  it('does not touch an ended session', () => {
    const w = world();
    w.repository.end(w.sessionId, new Date(START), 'host');
    const before = w.sqlite.prepare('SELECT * FROM sessions').all();

    w.restore();

    expect(w.manager.all()).toEqual([]);
    expect(w.sqlite.prepare('SELECT * FROM sessions').all()).toEqual(before);
  });

  it('logs one summary with counts and the duration', () => {
    const w = world();

    w.restore();

    expect(w.logger.info).toHaveBeenCalledWith('live_sessions_restored', {
      restored: 1,
      ended: 0,
      failed: 0,
      durationMs: 0,
    });
  });

  it('throws when the sessions cannot be read', () => {
    const w = world();
    w.sqlite.exec('ALTER TABLE sessions RENAME TO gone');

    expect(() => w.restore()).toThrow();
  });
});

describe('time that passed while the server was down (AC-5)', () => {
  it('closes an expired slide before anyone connects and refuses answers', () => {
    const w = world();
    w.openSlide();
    const { seq } = w.storedState();
    vi.setSystemTime(START + 30_000);

    w.restore();
    const acks: unknown[] = [];
    w.restoredRuntime().respond(w.ada.id, { slideId: w.slideId, payload: { choice: 1 } }, (ack) =>
      acks.push(ack),
    );

    expect(w.storedState()).toMatchObject({ phase: 'closed', deadline: null, seq: seq + 1 });
    expect(acks).toEqual([{ ok: false, error: 'answers_closed' }]);
  });

  it('closes a slide at the same deadline when that is still ahead', () => {
    const w = world();
    w.openSlide();
    vi.setSystemTime(START + 10_000);
    w.restore();

    vi.advanceTimersByTime(19_999);
    const before = w.storedState().phase;
    vi.advanceTimersByTime(1);

    expect([before, w.storedState().phase]).toEqual(['open', 'closed']);
  });

  it('tries to close again every second while the write fails', () => {
    const w = world();
    w.openSlide();
    vi.setSystemTime(START + 30_000);
    const repair = w.failStateWrites();

    w.restore();
    const failed = w.storedState().phase;
    repair();
    vi.advanceTimersByTime(1000);

    expect([failed, w.storedState().phase]).toEqual(['open', 'closed']);
    expect(w.logger.error).toHaveBeenCalledWith('live_deadline_failed', {
      sessionId: w.sessionId,
      reason: 'SQLITE_CONSTRAINT_TRIGGER',
    });
  });

  it('ends a session that is 8 hours old instead of restoring it', () => {
    const w = world();
    vi.setSystemTime(START + MAX_SESSION_DURATION_MS);
    w.set('started_at', START);

    w.restore();

    expect([w.column('status'), w.column('ended_reason'), w.column('ended_at')]).toEqual([
      'ended',
      'max_duration',
      START + MAX_SESSION_DURATION_MS,
    ]);
    expect(w.manager.all()).toEqual([]);
  });

  it('does not hold an old session whose ending cannot be written', () => {
    const w = world();
    vi.setSystemTime(START + MAX_SESSION_DURATION_MS);
    w.set('started_at', START);
    w.sqlite.exec(
      "CREATE TRIGGER zq_end BEFORE UPDATE OF status ON sessions BEGIN SELECT RAISE(ABORT, 'zq'); END",
    );

    w.restore();

    expect(w.manager.all()).toEqual([]);
    expect(w.logger.error).toHaveBeenCalledWith('live_restore_failed', {
      sessionId: w.sessionId,
      reason: 'SQLITE_CONSTRAINT_TRIGGER',
    });
  });

  it('ends a restored session without a host account after 30 minutes (AC-10)', () => {
    const w = world();
    w.sqlite.prepare('UPDATE sessions SET host_user_id = NULL').run();
    w.restore();
    vi.setSystemTime(START + HOST_ABSENT_LIMIT_MS);

    checkSessions({
      auth: { getSession: () => Promise.resolve(null) },
      authSessions: createAuthSessionRepository(w.db),
      memberships: createWorkspaceRepository(w.db),
      repository: w.repository,
      manager: w.manager,
      logger: w.logger,
      now: () => Date.now(),
    });

    expect([w.column('status'), w.column('ended_reason')]).toEqual(['ended', 'host_absent']);
  });

  it('gives the host of a younger session 30 minutes from the restore', () => {
    const w = world();
    vi.setSystemTime(START + 2 * HOST_ABSENT_LIMIT_MS);

    w.restore();

    expect(w.manager.hostAbsentSince(w.sessionId)).toBe(START + 2 * HOST_ABSENT_LIMIT_MS);
  });
});

/** The answering type at version 2; its migration marks the config. */
function migrated(migrate?: (from: number, config: unknown) => unknown): SlideRegistry {
  return createSlideRegistry([
    ...fixtureDefinitions.filter((definition) => definition.type !== 'answering'),
    defineSlideType({
      ...answeringType('answering'),
      configVersion: 2,
      ...(migrate ? { migrateConfig: migrate } : {}),
    }),
  ]);
}

describe('sessions that cannot be restored (AC-6)', () => {
  it('upgrades an older config in memory only', () => {
    const w = world();
    w.openSlide();
    const stored = w.column('content_snapshot');

    w.restore(migrated((_from, config) => ({ ...(config as object), title: 'Upgraded' })));
    const state = payloadsOf(w.connect(), 'state')[0] as { slide: { config: { title: string } } };

    expect(state.slide.config.title).toBe('Upgraded');
    expect(w.column('content_snapshot')).toBe(stored);
  });

  const withFirstSlide = (content: string, change: object): string => {
    const parsed = JSON.parse(content) as { slides: object[] };
    parsed.slides[0] = { ...parsed.slides[0], ...change };
    return JSON.stringify(parsed);
  };

  it.each<[string, string, (stored: string) => string, string]>([
    ['a state that is not JSON', 'state', () => 'zq-marker', 'SyntaxError'],
    ['a state that fails its schema', 'state', () => '{"seq":"zq-marker"}', 'ZodError'],
    ['a snapshot that is not JSON', 'content_snapshot', () => 'zq-marker', 'SyntaxError'],
    ['a snapshot that fails its schema', 'content_snapshot', () => '{}', 'ZodError'],
    [
      'an unknown slide type',
      'content_snapshot',
      (stored) => withFirstSlide(stored, { type: 'zq-marker' }),
      'UnknownSlideTypeError',
    ],
    [
      'a newer config version',
      'content_snapshot',
      (stored) => withFirstSlide(stored, { configVersion: 9 }),
      'NewerConfigVersion',
    ],
    [
      'a config that fails the complete schema',
      'content_snapshot',
      (stored) => withFirstSlide(stored, { config: { title: 5 } }),
      'InvalidSlideConfig',
    ],
    [
      'a slide index outside the snapshot',
      'state',
      (stored) => JSON.stringify({ ...(JSON.parse(stored) as object), slideIndex: 3 }),
      'InvalidSlideIndex',
    ],
  ])('skips %s, logging the id and a reason only', (_name, name, damage, reason) => {
    const w = world();
    w.openSlide();
    w.set(name, damage(w.column(name) as string));

    w.restore();

    expect(w.manager.all()).toEqual([]);
    expect(w.logger.error).toHaveBeenCalledWith('live_restore_failed', {
      sessionId: w.sessionId,
      reason,
    });
  });

  it('skips a config that has no migration', () => {
    const w = world();

    w.restore(migrated());

    expect(w.logger.error).toHaveBeenCalledWith('live_restore_failed', {
      sessionId: w.sessionId,
      reason: 'MissingConfigMigration',
    });
  });

  it('restores the others when one is broken', () => {
    const w = world();
    const other = w.sessions.start(
      w.repository.findAccess(w.sessionId)?.workspaceId ?? '',
      '00000000-0000-4000-8000-0000000000c1',
      w.addPresentation(),
    );
    w.set('state', 'broken');

    w.restore();

    expect(w.manager.all().map((session) => session.sessionId)).toEqual([other.id]);
  });

  it.each<[string, string, number]>([
    ['a lobby session on a slide', 'lobby', 0],
    ['a live session without a slide', 'live', -1],
  ])('skips %s', (_name, status, slideIndex) => {
    const w = world();
    w.set('status', status);
    w.set('state', JSON.stringify({ ...w.storedState(), slideIndex }));

    w.restore();

    expect(w.logger.error).toHaveBeenCalledWith('live_restore_failed', {
      sessionId: w.sessionId,
      reason: 'InvalidSlideIndex',
    });
  });

  it('skips a session whose config migration throws', () => {
    const w = world();

    w.restore(
      migrated(() => {
        throw new RangeError('zq-marker');
      }),
    );

    expect(w.manager.all()).toEqual([]);
    expect(w.logger.error).toHaveBeenCalledWith('live_restore_failed', {
      sessionId: w.sessionId,
      reason: 'RangeError',
    });
  });

  it.each([
    ['before', false],
    ['after', true],
  ])('leaves out an answer the aggregator throws for %s recording it', (_when, records) => {
    const w = world();
    w.openSlide();
    const bob = w.addParticipant('Bob');
    const cid = w.addParticipant('Cid');
    w.answer(w.ada.id, 1);
    w.answer(bob.id, 13);
    w.answer(cid.id, 2);
    const registry = createSlideRegistry([
      ...fixtureDefinitions.filter((definition) => definition.type !== 'answering'),
      answeringType('answering', {
        createAggregator: () => {
          const inner = countingAggregator();
          return {
            ...inner,
            add: (id, response) => {
              if (records || response.choice !== 13) inner.add(id, response);
              if (response.choice === 13) throw new Error('zq-marker');
            },
          };
        },
      }),
    ]);

    w.restore(registry);
    const logged = vi.mocked(w.logger.error).mock.calls.slice();
    const host = w.connect();

    expect(logged).toEqual([
      ['live_aggregator_failed', { sessionId: w.sessionId, reason: 'Error' }],
    ]);
    expect(payloadsOf(host, 'results').at(-1)?.results).toEqual({
      votes: { 1: 1, 2: 1 },
      total: 2,
    });
  });
});
