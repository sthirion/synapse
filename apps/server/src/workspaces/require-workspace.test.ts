import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import { mapError } from '../errors.js';
import type { AppEnv } from '../middleware.js';
import { requireWorkspace } from './require-workspace.js';
import type { MembershipRow } from './workspace-repository.js';

const USER_ID = '00000000-0000-4000-8000-0000000000a1';

let lookups: [string, string][];
let membership: MembershipRow | undefined;
let handled: number;
let app: Hono<AppEnv>;

const row = (overrides: Partial<MembershipRow>): MembershipRow => ({
  id: 'w1',
  name: 'Team',
  kind: 'organization',
  ownerUserId: 'owner-1',
  role: 'viewer',
  ...overrides,
});

function build(action: Parameters<typeof requireWorkspace>[0]): void {
  app = new Hono<AppEnv>();
  app.onError((error, c) => {
    const mapped = mapError(error);
    return c.json(mapped.body, mapped.status);
  });
  app.use('*', async (c, next) => {
    c.set('user', { id: USER_ID, email: 'a@example.com', displayName: 'A', emailVerified: true });
    c.set('workspaceLookup', {
      findMembership: (workspaceId, userId) => {
        lookups.push([workspaceId, userId]);
        return membership;
      },
    });
    await next();
  });
  app.get('/w/:workspaceId', requireWorkspace(action), (c) => {
    handled += 1;
    return c.json({ workspace: c.get('workspace'), role: c.get('role') });
  });
}

beforeEach(() => {
  lookups = [];
  membership = undefined;
  handled = 0;
});

describe('requireWorkspace', () => {
  it('answers 404 workspace_not_found without running the handler when there is no membership', async () => {
    build('workspace.view');

    const response = await app.request('/w/abc');
    const json = (await response.json()) as { error: { code: string } };

    expect(response.status).toBe(404);
    expect(json.error.code).toBe('workspace_not_found');
    expect(handled).toBe(0);
  });

  it('looks the membership up with the path id as given and the signed-in user', async () => {
    build('workspace.view');

    await app.request('/w/ABC-Upper');

    expect(lookups).toEqual([['ABC-Upper', USER_ID]]);
  });

  it('sets workspace and role for an allowed role and runs the handler', async () => {
    build('members.view');
    membership = row({ role: 'viewer' });

    const response = await app.request('/w/w1');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      workspace: { id: 'w1', name: 'Team', kind: 'organization', ownerUserId: 'owner-1' },
      role: 'viewer',
    });
  });

  it('answers 403 forbidden without running the handler when the role may not do the action', async () => {
    build('members.manage');
    membership = row({ role: 'editor' });

    const response = await app.request('/w/w1');
    const json = (await response.json()) as { error: { code: string } };

    expect(response.status).toBe(403);
    expect(json.error.code).toBe('forbidden');
    expect(handled).toBe(0);
  });

  it('allows an admin to manage members', async () => {
    build('members.manage');
    membership = row({ role: 'admin' });

    expect((await app.request('/w/w1')).status).toBe(200);
  });

  it('refuses a management action on a personal workspace even for its owner', async () => {
    build('workspace.rename');
    membership = row({ kind: 'personal', role: 'owner' });

    expect((await app.request('/w/w1')).status).toBe(403);
  });

  it('allows a read action on a personal workspace for its owner', async () => {
    build('workspace.view');
    membership = row({ kind: 'personal', role: 'owner' });

    expect((await app.request('/w/w1')).status).toBe(200);
  });
});
