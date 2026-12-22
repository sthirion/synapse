import { describe, expect, it } from 'vitest';
import {
  TEST_ORIGIN,
  createAuthHarness,
  flush,
  headersWithoutVolatile,
  sessionCookiePair,
} from '../test-support.js';

const UNKNOWN_TOKEN = 'u'.repeat(43);

describe('the answers for an invalid token (AC-16)', () => {
  it('have the same status, body and headers apart from X-Request-Id on preview, accept and decline', async () => {
    const h = createAuthHarness();
    const cookie = sessionCookiePair(await h.createVerifiedUser()) ?? '';
    const post = (path: string, withSession: boolean) =>
      h.post(path, { token: UNKNOWN_TOKEN }, withSession ? { headers: { Cookie: cookie } } : {});

    const answers = [
      await h.get(`/api/invitations/${UNKNOWN_TOKEN}`),
      await post('/api/invitations/accept', true),
      await post('/api/invitations/decline', false),
    ];

    expect(answers.map((response) => response.status)).toEqual([404, 404, 404]);
    const bodies = await Promise.all(answers.map((response) => response.text()));
    expect(new Set(bodies).size).toBe(1);
    const body = JSON.parse(bodies[0] ?? '{}') as { error: { code: string } };
    expect(body.error.code).toBe('invitation_not_found');
    const headers = answers.map((response) => headersWithoutVolatile(response));
    expect(headers[1]).toEqual(headers[0]);
    expect(headers[2]).toEqual(headers[0]);
    expect(answers[0]?.headers.get('cache-control')).toBeNull();
  });

  it('keeps no-store on a successful preview', async () => {
    const h = createAuthHarness();
    const cookie = sessionCookiePair(await h.createVerifiedUser()) ?? '';
    const workspace = h.workspaceService.create((await meId(h, cookie)) ?? '', 'Training team');
    const created = await h.post(
      `/api/workspaces/${workspace.id}/invitations`,
      { email: 'invitee@example.com', role: 'viewer' },
      { headers: { Cookie: cookie } },
    );
    expect(created.status).toBe(201);
    await flush();
    const link = h.mailsOf('invitee@example.com', 'workspace-invitation')[0]?.links[0] ?? '';

    const response = await h.get(`/api/invitations/${link.slice(`${TEST_ORIGIN}/invite/`.length)}`);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

async function meId(h: ReturnType<typeof createAuthHarness>, cookie: string): Promise<string> {
  const response = await h.get('/api/me', cookie);
  return ((await response.json()) as { user: { id: string } }).user.id;
}
