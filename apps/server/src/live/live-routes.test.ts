import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { describeUnexpected, mapError } from '../errors.js';
import { createLogger } from '../logger.js';
import type { AppEnv } from '../middleware.js';
import { ADA, WORKSPACE_ID } from '../presentations/presentation-test-support.js';
import { JoinService } from './join-service.js';
import { FailedTryLimiter } from './limits.js';
import { registerLiveRoutes } from './live-routes.js';
import { createLiveFixture } from './live-test-support.js';

function setup({ secureCookies = false } = {}) {
  const f = createLiveFixture();
  const session = f.sessions.start(WORKSPACE_ID, ADA, f.addPresentation());
  const lines: string[] = [];
  const onParticipantJoined = vi.fn();
  const app = new Hono<AppEnv>();
  app.onError((error, c) => {
    const mapped = mapError(error);
    return c.json(mapped.body, mapped.status);
  });
  registerLiveRoutes(app, {
    service: new JoinService({ repository: f.repository, maxParticipants: 500 }),
    logger: createLogger({ level: 'debug', write: (line) => lines.push(line) }),
    secureCookies,
    onParticipantJoined,
    joinLimiter: new FailedTryLimiter(),
    displayLimiter: new FailedTryLimiter(),
  });
  const code = session.joinCode ?? '';
  const post = (path: string, body: unknown, cookie?: string) =>
    app.request(path, {
      method: 'POST',
      headers: cookie ? { Cookie: cookie } : {},
      body: JSON.stringify(body),
    });
  const join = (body: unknown = { code, nickname: 'Ada' }, cookie?: string) =>
    post('/api/live/join', body, cookie);
  const lookup = (value = code) => app.request(`/api/live/codes/${value}`);
  const displayToken = () =>
    f.sessions.createDisplayLink(WORKSPACE_ID, ADA, session.id).slice('/display/'.length);
  const exchange = (token: string) => post('/api/live/display', { token });
  const failTimes = async (times: number, attempt: () => Response | Promise<Response>) => {
    for (let n = 0; n < times; n += 1) await attempt();
  };
  return {
    session,
    lines,
    code,
    join,
    lookup,
    displayToken,
    exchange,
    failTimes,
    onParticipantJoined,
  };
}

const cookieOf = (response: Response): string => response.headers.getSetCookie()[0] ?? '';

describe('a stored state that is not JSON (AC-10)', () => {
  it.each(['lookup', 'join'] as const)('keeps it out of the log of a %s', async (route) => {
    const f = createLiveFixture();
    const session = f.sessions.start(WORKSPACE_ID, ADA, f.addPresentation());
    f.sqlite.prepare("UPDATE sessions SET state = 'zq-marker'").run();
    const logged: string[] = [];
    const app = new Hono<AppEnv>();
    // As the app logs an unexpected error.
    app.onError((error, c) => {
      logged.push(JSON.stringify(describeUnexpected(error)));
      const mapped = mapError(error);
      return c.json(mapped.body, mapped.status);
    });
    registerLiveRoutes(app, {
      service: new JoinService({ repository: f.repository, maxParticipants: 500 }),
      logger: createLogger({ level: 'debug', write: (line) => logged.push(line) }),
      secureCookies: false,
    });
    const code = session.joinCode ?? '';

    const response = await (route === 'lookup'
      ? app.request(`/api/live/codes/${code}`)
      : app.request('/api/live/join', {
          method: 'POST',
          body: JSON.stringify({ code, nickname: 'Ada' }),
        }));

    expect(response.status).toBe(500);
    expect(logged).toEqual(['{"name":"SyntaxError"}']);
  });
});

describe('join route', () => {
  it('answers 201 with the participant cookie and no-store', async () => {
    const { session, join } = setup();

    const response = await join();

    expect(response.status).toBe(201);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(cookieOf(response)).toMatch(new RegExp(`^synapse_p_${session.id}=[\\w-]{43};`));
  });

  it('answers 200 without a cookie when the browser returns', async () => {
    const { join, code } = setup();
    const cookie = cookieOf(await join()).split(';')[0] ?? '';

    const response = await join({ code, nickname: 'Grace' }, cookie);

    expect(response.status).toBe(200);
    expect(cookieOf(response)).toBe('');
  });

  it('reports a new participant once, not a return or a refusal', async () => {
    const { session, join, code, onParticipantJoined } = setup();
    const cookie = cookieOf(await join()).split(';')[0] ?? '';

    await join({ code, nickname: 'Ada' }, cookie);
    await join({ code, nickname: 'Ada' });

    expect(onParticipantJoined.mock.calls).toEqual([[session.id]]);
  });

  it('logs ids only', async () => {
    const { join, lines, code } = setup();

    const response = await join();

    const token = cookieOf(response).split(/[=;]/)[1] ?? '';
    const text = lines.join('');
    expect(text).toContain('participant_joined');
    expect(text).not.toContain('Ada');
    expect(text).not.toContain(code);
    expect(text).not.toContain(token);
  });

  it('validates the body before the limit and does not count it', async () => {
    const { join, failTimes } = setup();
    await failTimes(30, () => join({ code: '999999', nickname: 'Ada' }));

    const invalid = await join({ code: 'x', nickname: 'Ada' });
    const limited = await join({ code: '999999', nickname: 'Ada' });

    expect(invalid.status).toBe(400);
    expect(limited.status).toBe(429);
  });
});

describe('lookup route', () => {
  it('shares the limit with joins and refuses even a valid code', async () => {
    const { join, lookup, failTimes } = setup();
    await failTimes(15, () => lookup('999999'));
    await failTimes(15, () => join({ code: '999999', nickname: 'Ada' }));

    expect((await lookup()).status).toBe(429);
  });

  it('answers 200 with no-store, and no-store is absent on a 404', async () => {
    const { lookup } = setup();

    expect((await lookup()).headers.get('Cache-Control')).toBe('no-store');
    expect((await lookup('999999')).headers.get('Cache-Control')).toBeNull();
  });
});

describe('display route', () => {
  it('sets the display cookie with the token', async () => {
    const { session, displayToken, exchange } = setup({ secureCookies: true });
    const token = displayToken();

    const response = await exchange(token);

    expect(await response.json()).toEqual({ sessionId: session.id });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(cookieOf(response)).toContain(`synapse_d_${session.id}=${token};`);
    expect(cookieOf(response)).toContain('Secure');
  });

  it('is not blocked by failed lookups', async () => {
    const { lookup, displayToken, exchange, failTimes } = setup();
    await failTimes(30, () => lookup('999999'));

    expect((await exchange(displayToken())).status).toBe(200);
  });

  it('has its own limit, which leaves lookups open', async () => {
    const { lookup, displayToken, exchange, failTimes } = setup();
    await failTimes(30, () => exchange('a'.repeat(43)));

    expect((await exchange(displayToken())).status).toBe(429);
    expect((await lookup()).status).toBe(200);
  });
});
