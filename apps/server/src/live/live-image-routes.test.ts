import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.js';
import type { AuthGateway } from '../auth/auth.js';
import { ImageNotFoundError } from '../errors.js';
import type { AppEnv } from '../middleware.js';
import { ADA, GRACE, WORKSPACE_ID } from '../presentations/presentation-test-support.js';
import { hashSecretToken } from '../secret-token.js';
import { createWorkspaceRepository } from '../workspaces/workspace-repository.js';
import { JoinService } from './join-service.js';
import { registerLiveImageRoutes } from './live-image-routes.js';
import { createRuntimeFixture } from './live-runtime-test-support.js';

const DISPLAY_TOKEN = 'display-token';
const HOST_COOKIE = 'synapse.session_token=x';

function world({ signedInAs = ADA as string } = {}) {
  const f = createRuntimeFixture();
  const { sqlite, sessionId, repository } = f;
  sqlite
    .prepare('INSERT OR REPLACE INTO memberships VALUES (?, ?, ?, 1, 1)')
    .run(WORKSPACE_ID, ADA, 'owner');
  const imageId = f.addImage();
  repository.insertImages(sessionId, [imageId]);
  repository.setDisplayTokenHash(sessionId, hashSecretToken(DISPLAY_TOKEN));
  const ada = f.addParticipant('Ada');
  const getSession = vi.fn<AuthGateway['getSession']>((headers) =>
    Promise.resolve(
      headers.get('cookie')?.includes(HOST_COOKIE)
        ? {
            user: { id: signedInAs, email: 'e', displayName: 'n', emailVerified: true },
            session: { id: 's', userId: signedInAs, expiresAt: new Date(Date.now() + 60_000) },
            headers: new Headers(),
          }
        : null,
    ),
  );
  const read = vi.fn(() => Promise.resolve(Buffer.from('webp')));
  const app = new Hono<AppEnv>();
  registerLiveImageRoutes(app as App, {
    access: {
      auth: { getSession },
      memberships: createWorkspaceRepository(f.db),
      repository,
    },
    images: { read },
  });
  const cookies = {
    host: HOST_COOKIE,
    participant: `synapse_p_${sessionId}=${ada.token}`,
    display: `synapse_d_${sessionId}=${DISPLAY_TOKEN}`,
  };
  const get = (cookie?: string, path: { session?: string; image?: string } = {}) =>
    app.request(
      `/api/live/sessions/${path.session ?? sessionId}/images/${path.image ?? imageId}`,
      cookie ? { headers: { Cookie: cookie } } : {},
    );
  return { ...f, ada, imageId, cookies, get, getSession, read };
}

/** A real participant of a second active session. */
function otherParticipant(w: ReturnType<typeof world>): { sessionId: string; token: string } {
  const session = w.sessions.start(WORKSPACE_ID, ADA, w.addPresentation());
  const join = new JoinService({ repository: w.repository, maxParticipants: 500 });
  const { token } = join.join({ code: session.joinCode ?? '', nickname: 'Bob' }, () => undefined);
  if (!token) throw new Error('no token');
  return { sessionId: session.id, token };
}

const refused = async (response: Response) => ({
  status: response.status,
  cache: response.headers.get('cache-control'),
  body: await response.text(),
});

const REFUSAL = {
  status: 404,
  cache: 'no-store',
  body: '{"error":{"code":"image_not_found","message":"Image not found."}}',
};

describe('GET /api/live/sessions/:sessionId/images/:imageId', () => {
  it.each(['host', 'participant', 'display'] as const)('serves the %s', async (role) => {
    const w = world();

    const response = await w.get(w.cookies[role]);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('webp');
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'content-type': 'image/webp',
      'content-length': '4',
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    });
    expect(w.read).toHaveBeenCalledWith(WORKSPACE_ID, w.imageId);
  });

  it('accepts one valid credential beside an invalid one', async () => {
    const w = world();
    w.repository.setParticipantStatus(w.ada.id, 'removed', new Date());

    const response = await w.get(`${w.cookies.participant}; ${w.cookies.display}`);

    expect(response.status).toBe(200);
  });

  it('never extends the sign-in session of the host', async () => {
    const w = world();

    await w.get(w.cookies.host);

    expect(w.getSession.mock.calls[0]?.[1]).toEqual({ disableRefresh: true });
  });

  it.each<[string, (w: ReturnType<typeof world>) => Promise<Response> | Response]>([
    ['a session id that is no UUID', (w) => w.get(w.cookies.host, { session: 'x' })],
    ['an image id that is no UUID', (w) => w.get(w.cookies.host, { image: 'x' })],
    ['an unknown session', (w) => w.get(w.cookies.host, { session: randomUUID() })],
    ['no cookie', (w) => w.get()],
    ['an image outside the snapshot', (w) => w.get(w.cookies.host, { image: w.addImage() })],
    [
      'an ended session',
      (w) => {
        w.repository.end(w.sessionId, new Date(), 'host');
        return w.get(w.cookies.host);
      },
    ],
    [
      'a removed participant',
      (w) => {
        w.repository.setParticipantStatus(w.ada.id, 'removed', new Date());
        return w.get(w.cookies.participant);
      },
    ],
    [
      'a replaced display link',
      (w) => {
        w.repository.setDisplayTokenHash(w.sessionId, 'new');
        return w.get(w.cookies.display);
      },
    ],
    [
      'the participant cookie of another session',
      (w) => {
        const other = otherParticipant(w);
        return w.get(`synapse_p_${other.sessionId}=${other.token}`);
      },
    ],
    [
      'the token of another session under this cookie name',
      (w) => w.get(`synapse_p_${w.sessionId}=${otherParticipant(w).token}`),
    ],
    [
      'a host without session.run',
      (w) => {
        w.sqlite.prepare("UPDATE memberships SET role = 'viewer' WHERE user_id = ?").run(ADA);
        return w.get(w.cookies.host);
      },
    ],
    [
      'a host removed from the workspace',
      (w) => {
        w.sqlite.prepare('DELETE FROM memberships WHERE user_id = ?').run(ADA);
        return w.get(w.cookies.host);
      },
    ],
    [
      'an owner who is not the host',
      (w) => {
        w.sqlite.prepare('UPDATE sessions SET host_user_id = ?').run(GRACE);
        return w.get(w.cookies.host);
      },
    ],
    [
      'a missing file',
      (w) => {
        w.read.mockRejectedValueOnce(new ImageNotFoundError());
        return w.get(w.cookies.host);
      },
    ],
  ])('refuses %s like every other case', async (_name, send) => {
    const w = world();

    const response = await send(w);

    expect(await refused(response)).toEqual(REFUSAL);
  });
});
