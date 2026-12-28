import { describe, expect, it, vi } from 'vitest';
import {
  createClientKit,
  createDataDir,
  registerRestartCleanup,
  serverEnv,
} from './restart-spec-support.js';
import { spawnServer, type Child } from './server-process-spec-support.js';
import { OK, refused, slide, type ResponseRow } from './socket-responses-spec-support.js';
import { TEST_HOST, freePort } from '../test-support.js';

/**
 * Stored scores and answer times over a restart of the server process. A spy cannot see the child's
 * `score` calls, so a stored score is changed to a value `score` never returns: it has to stay.
 * The process loads `@synapse/shared` from its `dist`, so build before this spec.
 */

registerRestartCleanup();
/** A child compiles the sources on start, which is slow on a shared runner. */
vi.setConfig({ testTimeout: 180_000 });

const LIMIT = 3_600_000;
const DOWNTIME = 600_000;
/** Never what `score` returns for a choice used here. */
const CHANGED_SCORE = 42;

/** A live scored slide with Ada and Grace joined, on a server process that can be replaced. */
async function scoredProcess() {
  const dataDir = createDataDir();
  let port = 0;
  const kit = createClientKit(() => `http://${TEST_HOST}:${port}`, dataDir);
  let child: Child;

  async function start(): Promise<void> {
    port = await freePort();
    child = spawnServer(serverEnv(dataDir, port));
    await child.printed('"server_started"');
  }

  async function kill(): Promise<void> {
    child.process.kill('SIGKILL');
    await child.exit;
  }

  await start();
  const user = await kit.signUp();
  const session = await kit.startSession(user, [slide('scored', LIMIT)]);
  const ada = await kit.join(session, 'Zqada');
  const grace = await kit.join(session, 'Zqgrace');
  const host = await kit.connected(session, 'host', user.cookie);
  expect(await host.command({ cmd: 'start' })).toEqual(OK);
  const slideId = (host.all('state').at(-1) as { slide: { id: string } }).slide.id;

  const phone = (cookie: string) => kit.connected(session, 'participant', cookie);
  const respond = async (cookie: string, choice: number) =>
    (await phone(cookie)).respond(slideId, { choice });
  const rowOf = (participantId: string): ResponseRow | undefined =>
    kit.sqlite().prepare('SELECT * FROM responses WHERE participant_id = ?').get(participantId) as
      ResponseRow | undefined;
  const deadline = (): number => Number(kit.storedState(session.id)['deadline']);
  const setScore = (score: number | null): void =>
    void kit.sqlite().prepare('UPDATE responses SET score = ?').run(score);

  return {
    ...kit,
    user,
    session,
    ada,
    grace,
    host,
    slideId,
    start,
    kill,
    phone,
    respond,
    rowOf,
    deadline,
    setScore,
    output: () => child.output(),
  };
}

describe('a restart of the server process (story 100 AC-5)', () => {
  it('counts the answer time from the original opening and keeps what was stored', async () => {
    // Given
    const w = await scoredProcess();
    expect(await w.respond(w.ada.cookie, 1)).toEqual(OK);
    w.setScore(CHANGED_SCORE);
    const stored = w.rowOf(w.ada.id);
    await w.kill();
    // The slide opened this much earlier, as after a long stop.
    const state = w.storedState(w.session.id);
    const deadline = w.deadline() - DOWNTIME;
    w.setState(w.session.id, { ...state, deadline });

    // When
    await w.start();
    const ack = await w.respond(w.grace.cookie, 2);

    // Then
    expect(ack).toStrictEqual(OK);
    const own = w.rowOf(w.grace.id);
    expect(own?.score).toBe(200);
    expect(own?.response_ms).toBe((own?.updated_at ?? 0) - (deadline - LIMIT));
    expect(own?.response_ms).toBeGreaterThanOrEqual(DOWNTIME);
    expect(w.rowOf(w.ada.id)).toEqual(stored);
    expect(stored).toMatchObject({ score: CHANGED_SCORE, response_ms: expect.any(Number) });
  });

  it('refuses an answer when the deadline passed while the server was down', async () => {
    // Given
    const w = await scoredProcess();
    await w.kill();
    w.setState(w.session.id, { ...w.storedState(w.session.id), deadline: Date.now() - 1 });

    // When
    await w.start();
    const ack = await w.respond(w.ada.cookie, 1);

    // Then
    expect(ack).toEqual(refused('answers_closed'));
    expect(w.rowOf(w.ada.id)).toBeUndefined();
  });

  it('builds the feedback of a reconnecting participant from the stored score (AC-6)', async () => {
    // Given: the results are shown, then the stored score is changed
    const w = await scoredProcess();
    expect(await w.respond(w.ada.cookie, 1)).toEqual(OK);
    expect(await w.host.command({ cmd: 'revealResults' })).toEqual(OK);
    w.setScore(CHANGED_SCORE);
    await w.kill();

    // When
    await w.start();
    const phone = await w.phone(w.ada.cookie);

    // Then
    expect(await phone.next('feedback')).toEqual({
      slideId: w.slideId,
      feedback: { correct: true, choice: 1, score: CHANGED_SCORE },
    });
    expect(w.rowOf(w.ada.id)?.score).toBe(CHANGED_SCORE);
    expect(w.output()).not.toMatch(/Zqada|Zqgrace/);
  });
});

describe('a session that was active before the update (story 100 AC-7)', () => {
  it('is restored, takes answers and does not score the earlier answer', async () => {
    // Given: the database as `0004_flashy_bulldozer` left it, with an unscored answer
    const w = await scoredProcess();
    expect(await w.respond(w.ada.cookie, 1)).toEqual(OK);
    await w.kill();
    w.setScore(null);
    w.sqlite().exec('ALTER TABLE responses DROP COLUMN response_ms');
    w.sqlite().exec(
      'DELETE FROM __drizzle_migrations WHERE created_at = (SELECT MAX(created_at) FROM __drizzle_migrations)',
    );
    const earlier = w.rowOf(w.ada.id);

    // When
    await w.start();
    const ack = await w.respond(w.grace.cookie, 2);

    // Then
    expect(ack).toEqual(OK);
    expect(w.rowOf(w.grace.id)).toMatchObject({ score: 200, response_ms: expect.any(Number) });
    expect(w.rowOf(w.ada.id)).toEqual({ ...earlier, response_ms: null });
    const host = await w.connected(w.session, 'host', w.user.cookie);
    expect(await host.command({ cmd: 'revealResults' })).toEqual(OK);
    const phone = await w.phone(w.ada.cookie);
    expect(await phone.next('feedback')).toMatchObject({ feedback: { score: null } });
    expect(w.rowOf(w.ada.id)?.score).toBeNull();
  });
});
