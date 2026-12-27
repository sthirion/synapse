import { expect, vi } from 'vitest';
import { RESPONSE_FLUSH_MS, ResponseQueue } from './response-queue.js';
import {
  WAIT_MS,
  createSession,
  pastTimer,
  type HarnessOptions,
  type LiveServer,
  type Participant,
  type SlideSeed,
  type TestClient,
  type Transport,
} from './socket-spec-support.js';

/** Shared by the answer, results and feedback specs (excluded from the build). */

export const OK = { ok: true };
export const refused = (error: string) => ({ ok: false, error });

/** Longer than a `counts` or `results` window, so a due event has been sent. */
const PAST_WINDOW_MS = 300;
const HELD_MS = 600_000;

export const slide = (type: SlideSeed['type'], limitMs?: number): SlideSeed => ({
  type,
  config: {
    title: 'Quiz',
    correct: 1,
    secret: 'marker-secret',
    ...(limitMs ? { limitMs } : {}),
  },
  notes: 'marker-notes',
});

export const contentSlide: SlideSeed = { type: 'content', config: { title: 'Text', body: '' } };

export interface ResultsMessage {
  slideId: string;
  results: { votes: Record<string, number>; total: number };
}

export interface StateMessage {
  seq: number;
  phase: string;
  slide: { id: string } | null;
  me: { response: unknown };
}

export interface ResponseRow {
  participant_id: string;
  slide_id: string;
  session_id: string;
  payload: unknown;
  score: number | null;
  submitted_at: number;
  updated_at: number;
  response_ms: number | null;
}

export function storedResponses(t: LiveServer): ResponseRow[] {
  return (
    t.sqlite
      .prepare('SELECT * FROM responses ORDER BY submitted_at, participant_id')
      .all() as (Omit<ResponseRow, 'payload'> & { payload: string })[]
  ).map((row) => ({ ...row, payload: JSON.parse(row.payload) as unknown }));
}

/** The next payload of the event that matches; earlier ones are skipped. */
export async function until<Value>(
  client: TestClient,
  name: string,
  matches: (value: Value) => boolean,
): Promise<Value> {
  let value = await client.next<Value>(name);
  while (!matches(value)) value = await client.next<Value>(name);
  return value;
}

export const totalOf = (client: TestClient, total: number): Promise<ResultsMessage> =>
  until<ResultsMessage>(client, 'results', (message) => message.results.total === total);

/**
 * Lets due throttled events go out, then changes the state: whatever was sent to a client before
 * has arrived when its new `state` has. It runs a command, so it also stores waiting answers.
 */
export async function settle(
  t: LiveServer,
  sessionId: string,
  host: TestClient,
  others: TestClient[],
): Promise<void> {
  await pastTimer(PAST_WINDOW_MS);
  // A removed participant's socket is gone by now and gets nothing more.
  const clients = [host, ...others.filter((client) => client.socket.connected)];
  const before = clients.map((client) => client.all('state').length);
  const visible = !t.storedState(sessionId)['bannerVisible'];
  expect(await host.command({ cmd: 'setBanner', visible })).toEqual(OK);
  for (const [index, client] of clients.entries()) {
    while (client.all('state').length <= (before[index] ?? 0)) await client.next('state');
  }
}

/**
 * A started session on its first slide with a host, a display and the connected participants. All
 * events up to here are forgotten.
 */
export async function liveRoom(
  slides: SlideSeed[],
  {
    names = ['Ada'],
    transport = 'websocket',
    ...options
  }: HarnessOptions & { names?: string[]; transport?: Transport } = {},
) {
  const { t, host: user, session } = await createSession({ ...options, slides });
  const people: Participant[] = [];
  for (const name of names) people.push(await t.join(session, name));
  const screen = await t.displayCookie(session);
  const host = await t.hostClient(session, { transport });
  const display = await t.connected(session, 'display', screen, { transport });
  const phones: TestClient[] = [];
  for (const person of people) {
    phones.push(await t.connected(session, 'participant', person.cookie, { transport }));
  }
  expect(await host.command({ cmd: 'start' })).toEqual(OK);
  const slideId = (host.all('state').at(-1) as unknown as StateMessage).slide?.id ?? '';
  const clients = [host, display, ...phones];
  const quiet = () => settle(t, session.id, host, [display, ...phones]);
  await quiet();
  const clear = (): void => clients.forEach((client) => client.clear());
  clear();
  const [ada, grace, alan] = people as [Participant, Participant, Participant];
  const [phone, gracePhone] = phones as [TestClient, TestClient];
  return {
    t,
    user,
    session,
    screen,
    host,
    display,
    phone,
    gracePhone,
    phones,
    clients,
    ada,
    grace,
    alan,
    slideId,
    quiet,
    clear,
  };
}

/**
 * Keeps accepted answers waiting: the 25 ms batch timer is set far ahead, so only what has to store
 * them first does. Undone by `vi.restoreAllMocks`.
 */
export function holdAnswers() {
  const real = globalThis.setTimeout;
  /** The batch timers that were set, so a test can see them cleared. */
  const timers: unknown[] = [];
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
    handler: (...args: unknown[]) => void,
    ms?: number,
    ...rest: unknown[]
  ) => {
    const timer = real(handler, ms === RESPONSE_FLUSH_MS ? HELD_MS : ms, ...rest);
    if (ms === RESPONSE_FLUSH_MS) timers.push(timer);
    return timer;
  }) as unknown as typeof setTimeout);
  const accept = vi.spyOn(ResponseQueue.prototype, 'accept');
  const find = vi.spyOn(ResponseQueue.prototype, 'find');
  const reached = (spy: { mock: { calls: unknown[] } }, count: number) =>
    vi.waitFor(() => expect(spy.mock.calls.length).toBeGreaterThanOrEqual(count), {
      timeout: WAIT_MS,
    });
  return {
    timers,
    /** Resolves once the server has accepted this many answers. */
    accepted: (count = 1) => reached(accept, count),
    /** Resolves once this many answers were compared with the waiting ones. */
    checked: (count: number) => reached(find, count),
  };
}

/** Makes storing this participant's answer fail until the returned function is called. */
export function failAnswerWrites(
  t: LiveServer,
  participantId: string,
  operation: 'INSERT' | 'UPDATE' = 'INSERT',
): () => void {
  // An upsert fires the insert trigger too, so an update is failed by its own trigger only.
  t.sqlite.exec(
    `CREATE TRIGGER zq_fail_answer BEFORE ${operation} ON responses WHEN NEW.participant_id = '${participantId}' BEGIN SELECT RAISE(ABORT, 'marker-database-text'); END`,
  );
  return () => void t.sqlite.exec('DROP TRIGGER zq_fail_answer');
}
