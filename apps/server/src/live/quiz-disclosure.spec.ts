import { randomUUID } from 'node:crypto';
import type { ControlCommand, LiveRole } from '@synapse/shared';
import { describe, expect, it, vi } from 'vitest';
import { slideRegistry } from '../slides/registry.js';
import { createWorld, registerRestartCleanup } from './restart-spec-support.js';
import { OK, contentSlide } from './socket-responses-spec-support.js';
import { pastTimer, type SlideSeed, type TestClient } from './socket-spec-support.js';

/** Story 106 AC-6: no key `correct` reaches a phone or a display before the reveal. */

registerRestartCleanup();
// Each test records a whole quiz: some 25 waits of PAST_WINDOW_MS, a server restart and new sockets
// for every reconnect, which is longer than the default timeout.
vi.setConfig({ testTimeout: 60_000 });

/** Longer than a `counts`, `results` or `standings` window, so a due event has been sent. */
const PAST_WINDOW_MS = 300;

type Viewer = 'answering participant' | 'silent participant' | 'display' | 'host';

interface Message {
  role: Viewer;
  event: string;
  /** `lobby`, or the phase of the last `state` this socket received. */
  stage: string;
  payload: unknown;
}

/** The dotted path of every key `correct`, at any depth. */
function correctPaths(value: unknown, path: string[] = []): string[] {
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) => [
    ...(key === 'correct' ? [[...path, key].join('.')] : []),
    ...correctPaths(child, [...path, key]),
  ]);
}

/** `role event stage path` for every key found. */
const findings = (messages: Message[]): string[] =>
  messages.flatMap(({ role, event, stage, payload }) =>
    correctPaths(payload).map((path) => `${role} ${event} ${stage} ${path}`),
  );

/**
 * A `state` is sent before the `feedback`, `results` and `standings` it belongs to, also on connect
 * and at the reveal, so a message belongs to the phase of the last `state` before it.
 */
function messagesOf(role: Viewer, client: TestClient): Message[] {
  let stage = 'before the first state';
  return client.log.map(({ name, payload }) => {
    if (name === 'state') {
      const { status, phase } = payload as { status: string; phase: string };
      stage = status === 'lobby' ? 'lobby' : phase;
    }
    return { role, event: name, stage, payload };
  });
}

const question = (title: string): { seed: SlideSeed; optionIds: string[] } => {
  const options = [true, false].map((correct) => ({
    id: randomUUID(),
    text: `A correct or a wrong answer ${String(correct)}`,
    correct,
  }));
  return {
    seed: { type: 'quiz', config: { title, options, timeLimitSeconds: 120 } },
    optionIds: options.map(({ id }) => id),
  };
};

/**
 * Runs content, question, content, question with every message and HTTP answer of the audience
 * recorded from the lobby on: reveal and leaderboard of the first question, returns to unrevealed
 * questions, reconnects and a restart.
 */
async function recordQuiz() {
  const w = createWorld();
  await w.start({ slideRegistry });
  const user = await w.signUp();
  const first = question('Which answer is correct?');
  const second = question('Is this correct too?');
  const session = await w.startSession(user, [contentSlide, first.seed, contentSlide, second.seed]);

  const http: { call: string; body: unknown }[] = [];
  async function call(
    name: string,
    status: number,
    ...request: Parameters<typeof w.request>
  ): Promise<string> {
    const response = await w.request(...request);
    expect(response.status).toBe(status);
    http.push({ call: name, body: (await response.json()) as unknown });
    return response.headers.getSetCookie()[0]?.split(';')[0] ?? '';
  }
  const lookup = () => call('code lookup', 200, 'GET', `/api/live/codes/${session.code}`);
  const join = (nickname: string) =>
    call('join', 201, 'POST', '/api/live/join', { body: { code: session.code, nickname } });
  async function exchange(): Promise<string> {
    const link = await w.hostCall(session, 'display-link');
    expect(link.status).toBe(200);
    const token = ((await link.json()) as { url: string }).url.slice('/display/'.length);
    return call('display exchange', 200, 'POST', '/api/live/display', { body: { token } });
  }

  await lookup();
  const cookies = {
    'answering participant': await join('Ada'),
    'silent participant': await join('Grace'),
    display: await exchange(),
    host: user.cookie,
  };

  const sockets: { role: Viewer; client: TestClient }[] = [];
  async function connect(role: Viewer): Promise<TestClient> {
    const liveRole: LiveRole = role === 'host' || role === 'display' ? role : 'participant';
    const client = await w.connected(session, liveRole, cookies[role]);
    sockets.push({ role, client });
    return client;
  }
  /** New sockets for all four; returns the host's and the answering participant's. */
  async function connectAll() {
    const host = await connect('host');
    const phone = await connect('answering participant');
    await connect('silent participant');
    await connect('display');
    return { host, phone };
  }

  let { host, phone } = await connectAll();

  /** Waits until everything sent so far has arrived at every open socket. */
  async function quiet(): Promise<void> {
    await pastTimer(PAST_WINDOW_MS);
    const open = sockets.filter(({ client }) => client.socket.connected);
    const before = open.map(({ client }) => client.all('state').length);
    const visible = !w.storedState(session.id)['bannerVisible'];
    expect(await host.command({ cmd: 'setBanner', visible })).toEqual(OK);
    for (const [index, { client }] of open.entries()) {
      while (client.all('state').length <= (before[index] ?? 0)) await client.next('state');
    }
  }
  async function run(...commands: ControlCommand[]): Promise<void> {
    for (const command of commands) {
      expect(await host.command(command)).toEqual(OK);
      await quiet();
    }
  }
  async function answer(optionIds: string[]): Promise<void> {
    const { slide } = phone.all<{ slide: { id: string } }>('state').at(-1)!;
    expect(await phone.respond(slide.id, { optionIds: optionIds.slice(0, 1) })).toEqual(OK);
    await quiet();
  }
  const reconnect = async (): Promise<void> => {
    ({ host, phone } = await connectAll());
    await quiet();
  };

  await quiet();
  await run({ cmd: 'start' }, { cmd: 'next' });
  await lookup();
  await answer(first.optionIds);
  await reconnect();
  await run({ cmd: 'next' }, { cmd: 'prev' }, { cmd: 'closeAnswers' });
  await reconnect();
  await run({ cmd: 'next' }, { cmd: 'prev' });
  await run({ cmd: 'revealResults' }, { cmd: 'showStandings', view: 'leaderboard' });
  await reconnect();
  await run({ cmd: 'next' });
  await reconnect();
  await run({ cmd: 'next' }, { cmd: 'prev' }, { cmd: 'next' });

  await w.stop();
  await w.start({ slideRegistry });
  await reconnect();
  await lookup();
  await join('Linus');
  // A new display link drops the displays that are connected.
  cookies.display = await exchange();
  await connect('display');
  await answer(second.optionIds);
  await reconnect();
  await run({ cmd: 'closeAnswers' });
  await reconnect();
  await run({ cmd: 'revealResults' });

  const messages = sockets.flatMap(({ role, client }) => messagesOf(role, client));
  return {
    http,
    audience: messages.filter(({ role }) => role !== 'host'),
    host: messages.filter(({ role }) => role === 'host'),
  };
}

describe('the correct options before the reveal (story 106 AC-6)', () => {
  it('sends phones and displays no key correct outside phase results', async () => {
    // Given, When
    const { audience, http } = await recordQuiz();

    // Then
    const seen = new Set(audience.map(({ role, event, stage }) => `${role} ${event} ${stage}`));
    const phases = ['lobby', 'idle', 'open', 'closed', 'results'];
    expect([...seen]).toEqual(
      expect.arrayContaining([
        ...['answering participant', 'silent participant', 'display'].flatMap((role) =>
          phases.map((stage) => `${role} state ${stage}`),
        ),
        'answering participant ack open',
        'answering participant standings results',
        'display results open',
        'display results closed',
        'display standings results',
      ]),
    );
    expect(http.map(({ call }) => call)).toEqual([
      'code lookup',
      'join',
      'join',
      'display exchange',
      'code lookup',
      'code lookup',
      'join',
      'display exchange',
    ]);
    expect(findings(audience.filter(({ stage }) => stage !== 'results'))).toEqual([]);
    expect(http.flatMap(({ call, body }) => correctPaths(body, [call]))).toEqual([]);
  });

  it('finds the key in phase results and in the host state of an open question', async () => {
    // Given
    const { audience, host } = await recordQuiz();

    // When
    const revealed = findings(audience.filter(({ stage }) => stage === 'results'));
    const hostOpen = findings(
      host.filter(({ event, stage }) => event === 'state' && stage === 'open'),
    );

    // Then
    expect(revealed).toEqual(
      expect.arrayContaining([
        'answering participant state results slide.config.options.0.correct',
        'silent participant state results slide.config.options.0.correct',
        'display state results slide.config.options.0.correct',
        'answering participant feedback results feedback.correct',
      ]),
    );
    expect(hostOpen).toContain('host state open slide.config.options.0.correct');
  });
});
