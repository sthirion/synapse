import {
  createSlideRegistry,
  defineSlideType,
  sessionContentSnapshot,
  slideTypeDefinitions,
  type SessionState,
} from '@synapse/shared';
import { vi } from 'vitest';
import { z } from 'zod';
import type { Logger } from '../logger.js';
import { ADA, WORKSPACE_ID } from '../presentations/presentation-test-support.js';
import { JoinService } from './join-service.js';
import { createLiveFixture } from './live-test-support.js';
import {
  SessionRuntime,
  type ClientIdentity,
  type LiveClient,
  type ServerEvent,
} from './session-runtime.js';

/** Shared by the live engine tests only: a started session with fixture slide types. */
const fixtureConfig = z.looseObject({
  title: z.unknown().optional(),
  limitMs: z.number().optional(),
});

const answering = defineSlideType({
  type: 'answering',
  configVersion: 1,
  draftConfig: fixtureConfig,
  config: fixtureConfig,
  defaultConfig: () => ({}),
  response: z.strictObject({ choice: z.number() }),
  live: {
    acceptsResponses: true,
    allowAnswerChange: false,
    timeLimitMs: ({ limitMs }) => limitMs ?? null,
    // The secret of the config never appears in either copy.
    audienceConfig: ({ title }, phase) => ({ title, phase }),
    displayConfig: ({ title }, phase) => ({ title, phase, big: true }),
    createAggregator: () => ({ add: () => {}, remove: () => {}, results: () => null }),
  },
});

const broken = defineSlideType({
  type: 'broken',
  configVersion: 1,
  draftConfig: fixtureConfig,
  config: fixtureConfig,
  defaultConfig: () => ({}),
  response: null,
  live: {
    acceptsResponses: false,
    allowAnswerChange: false,
    audienceConfig: () => {
      throw new Error('marker-slide-text');
    },
  },
});

export const fixtureRegistry = createSlideRegistry([...slideTypeDefinitions, answering, broken]);

export interface FixtureSlide {
  type: 'content' | 'answering' | 'broken';
  config?: Record<string, unknown>;
  notes?: string;
}

export interface FakeClient extends LiveClient {
  events: [ServerEvent, Record<string, unknown>][];
  disconnected: boolean;
}

export function fakeClient(identity: ClientIdentity): FakeClient {
  const client: FakeClient = {
    identity,
    events: [],
    disconnected: false,
    send: (event, payload) => void client.events.push([event, { ...payload }]),
    disconnect: () => {
      client.disconnected = true;
    },
  };
  return client;
}

export const payloadsOf = (client: FakeClient, event: ServerEvent): Record<string, unknown>[] =>
  client.events.filter(([name]) => name === event).map(([, payload]) => payload);

export function silentLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

export const THREE_SLIDES: FixtureSlide[] = [
  { type: 'content', config: { title: 'One', body: 'Body one' }, notes: 'Notes one' },
  { type: 'answering', config: { title: 'Two', secret: 'marker-secret', limitMs: 30_000 } },
  { type: 'content', config: { title: 'Three', body: '' } },
];

/** Uses the real clock of the test, so call `vi.useFakeTimers` first where time matters. */
export function createRuntimeFixture(slides: FixtureSlide[] = THREE_SLIDES) {
  const live = createLiveFixture({ now: () => new Date() });
  const { sqlite, repository, manager, sessions } = live;
  const presentationId = live.addPresentation(slides.map((_, index) => `Slide ${index}`));
  const session = sessions.start(WORKSPACE_ID, ADA, presentationId);
  const sessionId = session.id;

  const row = repository.findRuntime(sessionId);
  if (!row) throw new Error('no session');
  const content = sessionContentSnapshot.parse({
    ...row.contentSnapshot,
    slides: row.contentSnapshot.slides.map((slide, index) => ({
      ...slide,
      type: slides[index]?.type,
      config: slides[index]?.config ?? {},
      notes: slides[index]?.notes ?? '',
    })),
  });
  sqlite
    .prepare('UPDATE sessions SET content_snapshot = ? WHERE id = ?')
    .run(JSON.stringify(content), sessionId);

  const logger = silentLogger();
  const onEnded = vi.fn(() => manager.remove(sessionId));
  const createRuntime = (): SessionRuntime => {
    const current = repository.findRuntime(sessionId);
    if (!current) throw new Error('no active session');
    return new SessionRuntime(current, {
      repository,
      registry: fixtureRegistry,
      logger,
      now: () => Date.now(),
      onEnded,
    });
  };
  const runtime = createRuntime();

  const join = new JoinService({ repository, maxParticipants: 500 });
  const addParticipant = (nickname: string): { id: string; token: string } => {
    const result = join.join({ code: session.joinCode ?? '', nickname }, () => undefined);
    return { id: result.body.participant.id, token: result.token ?? '' };
  };

  const connect = (identity: ClientIdentity): FakeClient => {
    const client = fakeClient(identity);
    runtime.join(client);
    return client;
  };
  const connectHost = (): FakeClient => connect({ role: 'host', userId: ADA });
  const connectDisplay = (): FakeClient => connect({ role: 'display' });
  const connectParticipant = (participantId: string, nickname = 'Ada'): FakeClient =>
    connect({ role: 'participant', participantId, nickname });

  const storedState = (): SessionState => {
    const stored = sqlite.prepare('SELECT state FROM sessions WHERE id = ?').get(sessionId) as {
      state: string;
    };
    return JSON.parse(stored.state) as SessionState;
  };

  /** Makes every write of a state fail until the returned function is called. */
  const failStateWrites = (): (() => void) => {
    sqlite.exec(
      "CREATE TRIGGER zq_fail BEFORE UPDATE OF state ON sessions BEGIN SELECT RAISE(ABORT, 'zq'); END",
    );
    return () => void sqlite.exec('DROP TRIGGER zq_fail');
  };

  return {
    ...live,
    session,
    sessionId,
    slideIds: content.slides.map((slide) => slide.id),
    runtime,
    createRuntime,
    logger,
    onEnded,
    addParticipant,
    connect,
    connectHost,
    connectDisplay,
    connectParticipant,
    storedState,
    failStateWrites,
  };
}
