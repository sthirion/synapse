import { randomUUID } from 'node:crypto';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { displayStateView, hostStateView, participantStateView } from '@synapse/shared';
import { describe, expect, it } from 'vitest';
import { TEST_ORIGIN } from '../test-support.js';
import {
  TRANSPORTS,
  answeringSlide,
  createSession,
  registerSocketCleanup,
  type LiveServer,
  type LiveSession,
} from './socket-spec-support.js';

registerSocketCleanup();

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
}

/** The raw first request of a Socket.IO connection, with exactly the given headers. */
function firstRequest(
  t: LiveServer,
  transport: 'polling' | 'websocket',
  headers: Record<string, string>,
  requestPath = `/socket.io/?EIO=4&transport=${transport}`,
): Promise<Answer> {
  const upgrade =
    transport === 'websocket'
      ? {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        }
      : {};
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      host: '127.0.0.1',
      port: t.port,
      path: requestPath,
      headers: { ...upgrade, ...headers },
      agent: false,
    });
    request.on('upgrade', (response, socket) => {
      socket.destroy();
      resolve({ status: response.statusCode ?? 0, headers: response.headers });
    });
    request.on('response', (response) => {
      response.resume();
      resolve({ status: response.statusCode ?? 0, headers: response.headers });
    });
    request.on('error', reject);
    request.end();
  });
}

describe('one server for HTTP and sockets (AC-1, AC-2)', () => {
  it('AC-1 configures the socket server with the required limits and no extras', async () => {
    // Given
    const { t } = await createSession();

    // When
    const polling = await firstRequest(t, 'polling', { Origin: TEST_ORIGIN });
    const socket = await firstRequest(t, 'websocket', {
      Origin: TEST_ORIGIN,
      'Sec-WebSocket-Extensions': 'permessage-deflate',
    });
    const script = await firstRequest(t, 'polling', {}, '/socket.io/socket.io.js');
    const health = await fetch(`${t.url}/api/health`);

    // Then
    expect(t.io.engine.opts).toMatchObject({ maxHttpBufferSize: 16_384, perMessageDeflate: false });
    expect(t.io._opts.connectionStateRecovery).toBeUndefined();
    expect(polling.headers['access-control-allow-origin']).toBeUndefined();
    expect(socket.headers['sec-websocket-extensions']).toBeUndefined();
    expect(script.status).not.toBe(200);
    expect(health.status).toBe(200);
  });

  it.each(['/', '/other'])('AC-1 refuses the namespace %s', async (namespace) => {
    // Given
    const { t, session } = await createSession();

    // When
    const client = t.openAs(session, 'host', session.host.cookie, { namespace });

    // Then
    expect(await client.refusal()).toBeTruthy();
  });

  it.each([
    ['polling', TEST_ORIGIN, undefined, 200],
    ['websocket', TEST_ORIGIN, undefined, 101],
    ['polling', TEST_ORIGIN, 'cross-site', 200],
    ['polling', 'http://evil.example', undefined, 403],
    ['polling', 'null', 'same-origin', 403],
    ['websocket', 'http://evil.example', undefined, 400],
    ['websocket', 'null', undefined, 400],
    ['websocket', undefined, 'same-origin', 400],
    ['polling', undefined, undefined, 200],
    ['polling', undefined, 'same-origin', 200],
    ['polling', undefined, 'cross-site', 403],
    ['polling', undefined, 'same-site', 403],
    ['polling', undefined, 'none', 403],
  ] as const)(
    'AC-2 answers a %s connection with Origin %s and Sec-Fetch-Site %s with %i',
    async (transport, origin, site, status) => {
      // Given
      const { t } = await createSession();

      // When
      const answer = await firstRequest(t, transport, {
        ...(origin ? { Origin: origin } : {}),
        ...(site ? { 'Sec-Fetch-Site': site } : {}),
      });

      // Then
      expect(answer.status).toBe(status);
    },
  );
});

describe.each(TRANSPORTS)('a valid handshake over %s (AC-3)', (transport) => {
  it('gives each role one state with the current seq, and the list to host and display', async () => {
    // Given
    const { t, session } = await createSession();
    const person = await t.join(session, 'Ada');
    const screen = await t.displayCookie(session);

    // When
    const host = await t.hostClient(session, { transport });
    const display = await t.connected(session, 'display', screen, { transport });
    const phone = await t.connected(session, 'participant', person.cookie, { transport });
    await host.command({ cmd: 'setBanner', visible: false });
    await Promise.all([host, display, phone].map((client) => client.next('state')));

    // Then
    expect(host.all('state').map((view) => view['seq'])).toEqual([0, 1]);
    expect(display.all('state').map((view) => view['seq'])).toEqual([0, 1]);
    expect(phone.all('state').map((view) => view['seq'])).toEqual([0, 1]);
    expect(phone.all('participants')).toEqual([]);
    expect(hostStateView.safeParse(host.all('state')[0]).success).toBe(true);
    expect(displayStateView.safeParse(display.all('state')[0]).success).toBe(true);
    expect(participantStateView.safeParse(phone.all('state')[0]).success).toBe(true);
  });
});

type Setup = (t: LiveServer, session: LiveSession) => Promise<{ auth: unknown; cookie?: string }>;

const end = async (t: LiveServer, session: LiveSession): Promise<void> => {
  expect((await t.hostCall(session, 'end')).status).toBe(200);
};
const remove = (t: LiveServer, id: string): void => {
  t.sqlite.prepare("UPDATE participants SET status = 'removed' WHERE id = ?").run(id);
};
const hostAuth = (session: LiveSession) => ({ sessionId: session.id, role: 'host' });
const phoneAuth = (session: LiveSession) => ({ sessionId: session.id, role: 'participant' });
const screenAuth = (session: LiveSession) => ({ sessionId: session.id, role: 'display' });

const REFUSALS: [string, string, Setup][] = [
  [
    'auth has an extra field',
    'unauthorized',
    async (_t, s) => ({ auth: { ...hostAuth(s), extra: 1 }, cookie: s.host.cookie }),
  ],
  ['auth is empty', 'unauthorized', async (_t, s) => ({ auth: {}, cookie: s.host.cookie })],
  [
    'the session is unknown',
    'unauthorized',
    async (_t, s) => ({
      auth: { sessionId: randomUUID(), role: 'host' },
      cookie: s.host.cookie,
    }),
  ],
  ['the host is not signed in', 'unauthorized', async (_t, s) => ({ auth: hostAuth(s) })],
  [
    'a signed-in user is not a member',
    'unauthorized',
    async (t, s) => ({
      auth: hostAuth(s),
      cookie: (await t.signUp('other@example.com', 'Other')).cookie,
    }),
  ],
  ['the participant has no cookie', 'unauthorized', async (_t, s) => ({ auth: phoneAuth(s) })],
  ['the display has no cookie', 'unauthorized', async (_t, s) => ({ auth: screenAuth(s) })],
  [
    'the participant cookie belongs to another session',
    'unauthorized',
    async (t, s) => {
      const other = await t.startSession(s.host);
      const person = await t.join(other, 'Ada');
      const value = person.cookie.slice(person.cookie.indexOf('='));
      return { auth: phoneAuth(s), cookie: `synapse_p_${s.id}${value}` };
    },
  ],
  [
    'a participant token is used for the display role',
    'unauthorized',
    async (t, s) => {
      const person = await t.join(s, 'Ada');
      const value = person.cookie.slice(person.cookie.indexOf('='));
      return { auth: screenAuth(s), cookie: `synapse_d_${s.id}${value}` };
    },
  ],
  [
    'the display cookie holds a replaced token',
    'unauthorized',
    async (t, s) => {
      const cookie = await t.displayCookie(s);
      await t.hostCall(s, 'display-link');
      return { auth: screenAuth(s), cookie };
    },
  ],
  [
    'the credential is invalid and the session has ended',
    'unauthorized',
    async (t, s) => {
      await end(t, s);
      return { auth: phoneAuth(s), cookie: `synapse_p_${s.id}=nope` };
    },
  ],
  [
    'the host credential is valid and the session has ended',
    'session_ended',
    async (t, s) => {
      await end(t, s);
      return { auth: hostAuth(s), cookie: s.host.cookie };
    },
  ],
  [
    'the display credential is valid and the session has ended',
    'session_ended',
    async (t, s) => {
      const cookie = await t.displayCookie(s);
      await end(t, s);
      return { auth: screenAuth(s), cookie };
    },
  ],
  [
    'a removed participant and the session has ended',
    'session_ended',
    async (t, s) => {
      const person = await t.join(s, 'Ada');
      remove(t, person.id);
      await end(t, s);
      return { auth: phoneAuth(s), cookie: person.cookie };
    },
  ],
  [
    'a removed participant and the session is active',
    'participant_removed',
    async (t, s) => {
      const person = await t.join(s, 'Ada');
      remove(t, person.id);
      return { auth: phoneAuth(s), cookie: person.cookie };
    },
  ],
  [
    'the session is active but the manager does not hold it',
    'unavailable',
    async (t, s) => {
      t.live.manager.remove(s.id);
      return { auth: hostAuth(s), cookie: s.host.cookie };
    },
  ],
  [
    'an unexpected error happens in the check',
    'unavailable',
    async (t, s) => {
      t.sqlite.exec('DROP TABLE participants');
      return { auth: phoneAuth(s), cookie: `synapse_p_${s.id}=anything` };
    },
  ],
];

describe('a refused handshake (AC-3)', () => {
  it.each(REFUSALS)('when %s, answers %s only', async (_name, code, setup) => {
    // Given
    const { t, session } = await createSession();
    const { auth, cookie } = await setup(t, session);

    // When
    const client = t.open(auth, cookie ? { cookie } : {});

    // Then
    expect(await client.next('connect_error')).toEqual({ message: code, data: undefined });
    expect(client.all('state')).toEqual([]);
  });

  it.each([
    ['is not the host', 'owner'],
    ['is the host but now a viewer', 'viewer'],
  ])('answers a member who %s with unauthorized', async (_name, who) => {
    // Given
    const { t, host } = await createSession();
    const workspaceId = await t.organization(host);
    const member = await t.signUp('member@example.com', 'Member');
    t.addMember(workspaceId, member, 'admin');
    const session = await t.startSession(member, { workspaceId });
    if (who === 'viewer') {
      t.sqlite
        .prepare("UPDATE memberships SET role = 'viewer' WHERE workspace_id = ? AND user_id = ?")
        .run(workspaceId, member.id);
    }

    // When
    const client = t.open(hostAuth(session), {
      cookie: who === 'viewer' ? member.cookie : host.cookie,
    });

    // Then
    expect(await client.refusal()).toBe('unauthorized');
  });

  it('keeps every tab of one person connected with the same events', async () => {
    // Given
    const { t, session } = await createSession();
    const person = await t.join(session, 'Ada');
    const host = await t.hostClient(session);
    const first = await t.connected(session, 'participant', person.cookie);
    const second = await t.connected(session, 'participant', person.cookie);
    first.clear();
    second.clear();

    // When
    await host.command({ cmd: 'setBlank', blank: true });

    // Then
    expect(await first.next('state')).toMatchObject({ seq: 1, blank: true });
    expect(await second.next('state')).toMatchObject({ seq: 1, blank: true });
  });

  it('AC-3 connects 50 participants from one address', async () => {
    // Given
    const { t, session } = await createSession();
    const people = [];
    for (let index = 0; index < 50; index += 1) {
      people.push(await t.join(session, `Person ${index}`));
    }

    // When
    const phones = people.map((person) =>
      t.openAs(session, 'participant', person.cookie, {
        headers: { 'X-Forwarded-For': '203.0.113.7' },
        waitMs: 25_000,
      }),
    );
    const states = await Promise.all(phones.map((phone) => phone.next('state')));

    // Then
    expect(states.map((state) => (state['me'] as { id: string }).id)).toEqual(
      people.map((person) => person.id),
    );
    expect(phones.flatMap((phone) => phone.all('connect_error'))).toEqual([]);
  }, 30_000);

  it('does not extend the sign-in session of a host handshake', async () => {
    // Given
    const { t, host, session } = await createSession();
    const expiry = (): number =>
      (
        t.sqlite.prepare('SELECT expires_at FROM auth_sessions WHERE user_id = ?').get(host.id) as {
          expires_at: number;
        }
      ).expires_at;
    // Old enough that a normal read would refresh it.
    const perDay = expiry() > 1e12 ? 86_400_000 : 86_400;
    t.sqlite
      .prepare('UPDATE auth_sessions SET expires_at = expires_at - ? WHERE user_id = ?')
      .run(3 * perDay, host.id);
    const aged = expiry();

    // When
    await t.hostClient(session);
    const afterSocket = expiry();
    await t.request('GET', '/api/me', { cookie: host.cookie });

    // Then
    expect(afterSocket).toBe(aged);
    // The control: the same cookie over HTTP is extended.
    expect(expiry()).toBeGreaterThan(aged);
  });
});

describe.each(TRANSPORTS)('a change between check and join over %s (AC-4)', (transport) => {
  it.each([
    ['the session ends', 'host', 'ended'],
    ['the participant is removed', 'participant', 'removed'],
    ['the display link is replaced', 'display', null],
  ] as const)('when %s, the %s is told and disconnected', async (_name, role, event) => {
    // Given
    let change = (): void => {};
    const { t, session } = await createSession({ onAuthenticated: () => change() });
    const person = await t.join(session, 'Ada');
    const screen = await t.displayCookie(session);
    const cookies = { host: session.host.cookie, participant: person.cookie, display: screen };
    change = () => {
      if (role === 'host') t.live.repository.end(session.id, new Date(), 'host');
      if (role === 'participant') remove(t, person.id);
      if (role === 'display') t.live.repository.setDisplayTokenHash(session.id, 'replaced');
    };

    // When
    const client = t.openAs(session, role, cookies[role], { transport });
    await client.next('disconnect');

    // Then
    expect(client.names()).toEqual(event ? [event, 'disconnect'] : ['disconnect']);
    expect(client.all('disconnect')).toEqual(['io server disconnect']);
  });
});

describe('role views over the socket (AC-5)', () => {
  it('sends each role its own config, notes and next slide', async () => {
    // Given
    const { t, host } = await createSession();
    const imageId = t.addImage(host.workspaceId, host.id);
    const session = await t.startSession(host, {
      slides: [
        {
          type: 'content',
          config: { title: 'One', body: 'Body one' },
          notes: 'Notes one',
          imageId,
        },
        { type: 'content', config: { title: '  Two  ', body: '' } },
      ],
    });
    const room = await t.room(session);

    // When
    await room.host.command({ cmd: 'start' });
    const views = await Promise.all(room.clients.map((client) => client.next('state')));
    const slides = views.map((view) => view['slide'] as Record<string, unknown>);

    // Then
    expect(slides.map((slide) => slide['config'])).toEqual([
      { title: 'One', body: 'Body one' },
      { title: 'One', body: 'Body one' },
      { title: 'One' },
    ]);
    expect(slides.map((slide) => (slide['image'] as { url: string }).url)).toEqual(
      Array(3).fill(`/api/live/sessions/${session.id}/images/${imageId}`),
    );
    expect(views[0]?.['nextSlide']).toMatchObject({ title: 'Two' });
    expect(views[2]?.['me']).toEqual({ id: room.person.id, nickname: 'Ada', response: null });
    expect(JSON.stringify(views.slice(1))).not.toMatch(/Notes one|nextSlide/);
  });

  it('never sends a secret, the notes, the next slide or the join code where they must not go', async () => {
    // Given
    const { t, session } = await createSession({
      slides: [
        answeringSlide(),
        { type: 'content', config: { title: 'marker-next', body: '' }, notes: 'marker-notes' },
      ],
    });
    const room = await t.room(session);

    // When
    for (const cmd of ['start', 'closeAnswers', 'revealResults'] as const) {
      await room.host.command({ cmd });
      await Promise.all([room.display.next('state'), room.phone.next('state')]);
    }

    // Then
    expect(room.phone.all('state').map((view) => view['phase'])).toEqual([
      'open',
      'closed',
      'results',
    ]);
    expect(JSON.stringify([room.phone.log, room.display.log])).not.toMatch(/marker-|nextSlide/);
    expect(JSON.stringify(room.phone.log)).not.toContain(session.code);
  });
});
