import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  joinSessionResponse,
  sessionResponse,
  type LiveAck,
  type SlideRegistry,
} from '@synapse/shared';
import { io as connectClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fixtureRegistry } from '../../test/fixtures/slide-types.js';
import { startServer } from '../server.js';
import {
  SIGN_UP_PATH,
  TEST_AUTH_SECRET,
  TEST_EMAIL,
  TEST_HOST,
  TEST_NAME,
  TEST_PASSWORD,
  freePort,
  sessionCookiePair,
} from '../test-support.js';

let dataDir: string;
let server: Server | undefined;
const sockets: Socket[] = [];

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'synapse-answers-'));
});

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  if (server?.listening) await new Promise((resolve) => server?.close(resolve));
  server = undefined;
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** The real server with a signed-in host and an empty presentation. */
async function start(slideRegistry?: SlideRegistry) {
  const port = await freePort();
  const origin = `http://${TEST_HOST}:${port}`;
  server = (await startServer({
    env: {
      NODE_ENV: 'test',
      PORT: String(port),
      HOST: TEST_HOST,
      PUBLIC_ORIGIN: origin,
      AUTH_SECRET: TEST_AUTH_SECRET,
      STATIC_DIR: dataDir,
      DB_PATH: path.join(dataDir, 'synapse.db'),
      DATA_DIR: dataDir,
    },
    write: () => {},
    ...(slideRegistry ? { slideRegistry } : {}),
  })) as Server;

  const send = (
    method: string,
    requestPath: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Response> =>
    fetch(`${origin}${requestPath}`, {
      method,
      headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  await send('POST', SIGN_UP_PATH, {
    email: TEST_EMAIL,
    password: TEST_PASSWORD,
    name: TEST_NAME,
    callbackURL: '/verify-email',
  });
  const outbox = await (await fetch(`${origin}/api/dev/outbox?to=${TEST_EMAIL}`)).text();
  const link = /https?:\/\/[^"\\\s]*verify-email\?[^"\\\s]*/.exec(outbox)?.[0];
  if (!link) throw new Error('no verification link');
  const Cookie =
    sessionCookiePair(
      await fetch(new URL('/api/auth/verify-email', link), {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: new URL(link).searchParams.get('token'),
          password: TEST_PASSWORD,
        }),
      }),
    ) ?? '';

  const { workspaces } = (await (
    await send('GET', '/api/workspaces', undefined, { Cookie })
  ).json()) as { workspaces: { id: string }[] };
  const base = `/api/workspaces/${workspaces[0]?.id}/presentations`;
  const created = await send('POST', base, { title: 'Quiz' }, { Cookie });
  expect(created.status).toBe(201);
  const { presentation } = (await created.json()) as { presentation: { id: string } };
  const presentationPath = `${base}/${presentation.id}`;

  const addSlide = async (type: string): Promise<Response> => {
    const current = await send('GET', presentationPath, undefined, { Cookie });
    return send(
      'POST',
      `${presentationPath}/slides`,
      { type, position: 0 },
      { Cookie, 'If-Match': current.headers.get('etag') ?? '' },
    );
  };

  const open = (sessionId: string, role: string, cookie: string): Socket => {
    const socket = connectClient(`${origin}/live`, {
      reconnection: false,
      forceNew: true,
      transports: ['websocket'],
      auth: { sessionId, role },
      extraHeaders: { Origin: origin, Cookie: cookie },
    });
    sockets.push(socket);
    return socket;
  };

  /** The slide a new presentation starts with has no title yet, so it blocks a session start. */
  const removeFirstContentSlide = async (): Promise<void> => {
    const current = await send('GET', presentationPath, undefined, { Cookie });
    const { presentation: detail } = (await current.json()) as {
      presentation: { slides: { id: string; type: string }[] };
    };
    const first = detail.slides.find((entry) => entry.type === 'content');
    const removed = await send('DELETE', `${presentationPath}/slides/${first?.id}`, undefined, {
      Cookie,
      'If-Match': current.headers.get('etag') ?? '',
    });
    expect(removed.status).toBe(200);
  };

  return { send, addSlide, removeFirstContentSlide, open, presentationPath, Cookie };
}

const nextEvent = <Value>(socket: Socket, event: string): Promise<Value> =>
  new Promise((resolve) => socket.once(event, resolve));

describe('slide types of the real server (AC-12)', () => {
  it('creates, starts and answers a fixture slide with the given registry', async () => {
    // Given
    const t = await start(fixtureRegistry);
    const added = await t.addSlide('graded');
    await t.removeFirstContentSlide();
    const started = await t.send(
      'POST',
      `${t.presentationPath}/sessions`,
      {},
      {
        Cookie: t.Cookie,
      },
    );
    const { session } = sessionResponse.parse(await started.json());
    const joined = await t.send('POST', '/api/live/join', {
      code: session.joinCode,
      nickname: 'Ada',
    });
    const { participant } = joinSessionResponse.parse(await joined.json());
    const host = t.open(session.id, 'host', t.Cookie);
    await nextEvent(host, 'state');
    const phone = t.open(
      session.id,
      'participant',
      joined.headers.getSetCookie()[0]?.split(';')[0] ?? '',
    );
    await nextEvent(phone, 'state');

    // When
    const opened = nextEvent<{ slide: { id: string; type: string } }>(phone, 'state');
    host.emit('control', { cmd: 'start' });
    const { slide } = await opened;
    const ack = await new Promise<LiveAck>((resolve) =>
      phone.emit('respond', { slideId: slide.id, payload: { choice: 1 } }, resolve),
    );

    // Then
    expect([added.status, started.status]).toEqual([201, 201]);
    expect(participant.nickname).toBe('Ada');
    expect(slide.type).toBe('graded');
    expect(ack).toEqual({ ok: true });
  });

  it.each(['answering', 'changeable', 'graded', 'shared', 'broken'])(
    'refuses the fixture type %s as unknown without a registry',
    async (type) => {
      // Given
      const t = await start();

      // When
      const content = await t.addSlide('content');
      const fixture = await t.addSlide(type);

      // Then
      expect(content.status).toBe(201);
      expect(fixture.status).toBe(400);
      expect(await fixture.json()).toMatchObject({ error: { code: 'unknown_slide_type' } });
    },
  );
});
