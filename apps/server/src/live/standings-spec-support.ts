import { randomUUID } from 'node:crypto';
import { createSlideRegistry, type SlideRegistry } from '@synapse/shared';
import type Database from 'better-sqlite3';
import { expect } from 'vitest';
import { answeringType, scoredRegistry } from '../../test/fixtures/slide-types.js';
import { OK, contentSlide, liveRoom, slide } from './socket-responses-spec-support.js';
import { createLiveServer, type SlideSeed, type TestClient } from './socket-spec-support.js';

/** Shared by the standings specs (excluded from the build). */

export const NAMES = ['Ada', 'Linus', 'Grace', 'Ken'];

/** Two scored slides followed by a slide without scores. */
export const SLIDES: SlideSeed[] = [slide('scored'), slide('scored'), contentSlide];

export function seedResponse(
  sqlite: Database.Database,
  sessionId: string,
  slideId: string,
  participantId: string,
  score: number | null,
  responseMs: number | null,
): void {
  sqlite
    .prepare(
      `INSERT INTO responses (id, session_id, slide_id, participant_id, payload, score, response_ms, submitted_at, updated_at)
       VALUES (?, ?, ?, ?, '{"choice":1}', ?, ?, 1, 1)`,
    )
    .run(randomUUID(), sessionId, slideId, participantId, score, responseMs);
}

export function slideIdsOf(sqlite: Database.Database, sessionId: string): string[] {
  const row = sqlite
    .prepare('SELECT content_snapshot AS content FROM sessions WHERE id = ?')
    .get(sessionId) as { content: string };
  return (JSON.parse(row.content) as { slides: { id: string }[] }).slides.map(({ id }) => id);
}

export const participantId = (
  sqlite: Database.Database,
  sessionId: string,
  nickname: string,
): string =>
  (
    sqlite
      .prepare('SELECT id FROM participants WHERE session_id = ? AND nickname = ?')
      .get(sessionId, nickname) as { id: string }
  ).id;

/** The answers of the AC-4 example on the first two slides; Ken gave none. */
export function seedExample(sqlite: Database.Database, sessionId: string): void {
  const [first = '', second = ''] = slideIdsOf(sqlite, sessionId);
  const answers: [string, [number, number], [number, number]][] = [
    ['Ada', [900, 2000], [600, 8000]],
    ['Linus', [700, 6000], [500, 9000]],
    ['Grace', [600, 4000], [600, 4000]],
  ];
  for (const [name, one, two] of answers) {
    const id = participantId(sqlite, sessionId, name);
    seedResponse(sqlite, sessionId, first, id, ...one);
    seedResponse(sqlite, sessionId, second, id, ...two);
  }
}

export const entry = (rank: number, nickname: string, total: number) => ({ rank, nickname, total });

/** The staff entries of the example with both slides revealed. */
export const EXAMPLE_ENTRIES = [
  entry(1, 'Ada', 1500),
  entry(2, 'Grace', 1200),
  entry(2, 'Linus', 1200),
  entry(4, 'Ken', 0),
];

/** A scored slide, then one of `type`, which takes answers and can be revealed but has no scores. */
export const unscoredSlides = (type: 'answering' | 'shared'): SlideSeed[] => [
  slide('scored'),
  slide(type),
];

/** Moves to the second of the `unscoredSlides` and reveals it. */
export const REVEAL_UNSCORED = [{ cmd: 'goTo', index: 1 }, { cmd: 'revealResults' }] as const;

/** Makes only the totals query fail (it alone reads `response_ms`) until the result is called. */
export function breakTotalsQuery(sqlite: Database.Database): () => void {
  sqlite.exec('ALTER TABLE responses RENAME COLUMN response_ms TO zq_response_ms');
  return () =>
    void sqlite.exec('ALTER TABLE responses RENAME COLUMN zq_response_ms TO response_ms');
}

/** A started session on the first scored slide with a host, a display and four participants. */
export async function standingsRoom({
  slides = SLIDES,
  names = NAMES,
  registry = scoredRegistry,
}: {
  slides?: SlideSeed[];
  names?: string[];
  registry?: SlideRegistry;
} = {}) {
  const room = await liveRoom(slides, { names, app: { slideRegistry: registry } });
  const sqlite = room.t.sqlite;
  const run = async (...commands: Parameters<TestClient['command']>[0][]): Promise<void> => {
    for (const command of commands) expect(await room.host.command(command)).toEqual(OK);
  };
  /** Runs the commands, waits until everything they sent has arrived, and forgets it. */
  const given = async (...commands: Parameters<TestClient['command']>[0][]): Promise<void> => {
    await run(...commands);
    await room.quiet();
    room.clear();
  };
  return {
    ...room,
    run,
    given,
    sqlite,
    staff: [room.host, room.display],
    idOf: (name: string) => participantId(sqlite, room.session.id, name),
    seedExample: () => seedExample(sqlite, room.session.id),
  };
}

/** The first scored slide revealed and left, the second one current and revealed. */
export const BOTH_REVEALED = [
  { cmd: 'revealResults' },
  { cmd: 'next' },
  { cmd: 'revealResults' },
] as const;

/** A scored type that can stop being readable, as `registry.live` then throws. */
export function unreadableRegistry() {
  const registry = createSlideRegistry([
    ...scoredRegistry
      .types()
      .filter((type) => type !== 'graded')
      .map((type) => scoredRegistry.get(type)!),
    answeringType('graded', { score: (_config, { choice }) => choice * 100 }),
  ]);
  let unreadable = false;
  return {
    registry: {
      ...registry,
      live: (type: string) => {
        if (unreadable && type === 'graded') throw new Error('marker-unreadable');
        return registry.live(type);
      },
    } satisfies SlideRegistry,
    breakType: (): void => {
      unreadable = true;
    },
  };
}

/** A started server whose session is still in the lobby, with a connected host. */
export async function lobby() {
  const t = await createLiveServer({ app: { slideRegistry: scoredRegistry } });
  const user = await t.signUp();
  const session = await t.startSession(user, { slides: SLIDES });
  const host = await t.hostClient(session);
  host.clear();
  return { t, session, host };
}
