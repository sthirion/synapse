import { randomUUID } from 'node:crypto';
import type { LiveAck } from '@synapse/shared';
import { describe, expect, it } from 'vitest';
import { slideRegistry } from '../slides/registry.js';
import {
  SLOW_MS,
  createWorld,
  registerRestartCleanup,
  type World,
} from './restart-spec-support.js';
import { OK, until } from './socket-responses-spec-support.js';
import {
  pastTimer,
  type LiveSession,
  type Participant,
  type TestClient,
} from './socket-spec-support.js';

/** Story 106 AC-5: 500 answers over real sockets, on the real quiz type and a database file. */

registerRestartCleanup();

const PLAYERS = 500;
/** Joins and connects at a time: clients and server share one process. */
const GROUP = 25;
const SECOND_ANSWERS = 10;
const MAX_SPREAD_MS = 2000;
const LIMIT_SECONDS = 60;
/** Longer than a `results` window, so the last one has been sent. */
const PAST_WINDOW_MS = 300;
/**
 * The setup is 500 HTTP joins and 501 sockets in one process, next to the other spec files on a
 * shared CI runner.
 */
const LOAD_TIMEOUT_MS = 180_000;

const options = [true, false, false].map((correct, index) => ({
  id: randomUUID(),
  text: `Option ${index}`,
  correct,
}));

interface ResultsMessage {
  results: { answered: number; counts: Record<string, number> };
}

interface Row {
  participant_id: string;
  payload: string;
  score: number;
  response_ms: number;
  submitted_at: number;
}

async function inGroups<Item, Result>(
  items: readonly Item[],
  run: (item: Item) => Promise<Result>,
): Promise<Result[]> {
  const results: Result[] = [];
  for (let from = 0; from < items.length; from += GROUP) {
    results.push(...(await Promise.all(items.slice(from, from + GROUP).map(run))));
  }
  return results;
}

/** An answer the server cannot store gets no ack, so a missing one is counted instead of awaited. */
async function acked(answer: Promise<LiveAck>): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const missing = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve('no_ack'), SLOW_MS);
  });
  const received = answer.then((ack) => (ack.ok ? 'ok' : ack.error));
  return Promise.race([received, missing]).finally(() => clearTimeout(timer));
}

const tally = (values: readonly string[]): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
};

/** A live quiz question that the host and every participant have received as open. */
async function openQuestion(w: World) {
  await w.start({ slideRegistry });
  const user = await w.signUp();
  const session: LiveSession = await w.startSession(user, [
    {
      type: 'quiz',
      config: { title: 'Load question', options, timeLimitSeconds: LIMIT_SECONDS },
    },
  ]);
  const people: Participant[] = await inGroups(
    Array.from({ length: PLAYERS }, (_, index) => `Player ${index}`),
    (nickname) => w.join(session, nickname),
  );
  const host = await w.connected(session, 'host', user.cookie);
  const phones: TestClient[] = await inGroups(people, (person) =>
    w.connected(session, 'participant', person.cookie),
  );
  expect(await host.command({ cmd: 'start' })).toEqual(OK);
  const states = await Promise.all(phones.map((phone) => phone.next('state')));
  expect(states.filter((state) => state['phase'] === 'open')).toHaveLength(PLAYERS);
  const slideId = (states[0]?.['slide'] as { id: string }).id;
  return { session, people, host, phones, slideId };
}

describe('a full quiz question (story 106 AC-5)', () => {
  it(
    'stores and scores 500 answers received within 2 seconds and refuses second ones',
    async () => {
      // Given
      const w = createWorld();
      const { people, host, phones, slideId } = await openQuestion(w);
      const chosen = people.map((_, index) => options[index % options.length]!.id);
      const storedRows = (): Row[] =>
        w
          .sqlite()
          .prepare(
            'SELECT participant_id, payload, score, response_ms, submitted_at FROM responses WHERE slide_id = ? ORDER BY participant_id',
          )
          .all(slideId) as Row[];

      // When
      const acks = await Promise.all(
        phones.map((phone, index) => acked(phone.respond(slideId, { optionIds: [chosen[index]] }))),
      );

      // Then
      expect(tally(acks), 'refused or missing acks').toEqual({ ok: PLAYERS });
      const rows = storedRows();
      expect(rows).toHaveLength(PLAYERS);
      expect(
        Object.fromEntries(
          rows.map((row) => [row.participant_id, JSON.parse(row.payload) as unknown]),
        ),
      ).toEqual(
        Object.fromEntries(
          people.map((person, index) => [person.id, { optionIds: [chosen[index]] }]),
        ),
      );
      const right = JSON.stringify({ optionIds: [options[0]!.id] });
      expect(rows.map((row) => row.score)).toEqual(
        rows.map((row) =>
          row.payload === right
            ? Math.round(1000 - (500 * row.response_ms) / (LIMIT_SECONDS * 1000))
            : 0,
        ),
      );
      const times = rows.map((row) => row.submitted_at);
      const spread = Math.max(...times) - Math.min(...times);
      console.info(`spread ${spread} ms for ${PLAYERS} answers`);
      // Soft: a slow load says nothing about the answers, so the checks below still run.
      expect
        .soft(spread, `spread ${spread} ms, at most ${MAX_SPREAD_MS} ms`)
        .toBeLessThanOrEqual(MAX_SPREAD_MS);

      await until<ResultsMessage>(host, 'results', ({ results }) => results.answered === PLAYERS);
      await pastTimer(PAST_WINDOW_MS);
      const expected = { answered: PLAYERS, counts: tally(chosen) };
      expect(host.all<ResultsMessage>('results').at(-1)?.results).toEqual(expected);

      // Negative: another option from 10 who already answered changes nothing.
      const again = await Promise.all(
        phones
          .slice(0, SECOND_ANSWERS)
          .map((phone, index) =>
            acked(
              phone.respond(slideId, { optionIds: [options[(index + 1) % options.length]!.id] }),
            ),
          ),
      );
      await pastTimer(PAST_WINDOW_MS);

      expect(tally(again)).toEqual({ already_answered: SECOND_ANSWERS });
      expect(storedRows()).toEqual(rows);
      expect(host.all<ResultsMessage>('results').at(-1)?.results).toEqual(expected);
      expect(w.entries().filter((entry) => entry['level'] === 'error')).toEqual([]);
    },
    LOAD_TIMEOUT_MS,
  );
});
