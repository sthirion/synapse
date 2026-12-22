import { describe, expect, it } from 'vitest';
import {
  DELETE_USER_PATH,
  OTHER_EMAIL,
  OTHER_PASSWORD,
  TEST_EMAIL,
  TEST_PASSWORD,
  sessionCookiePair,
  trackHarnesses,
  withCookie,
  createAuthHarness,
  type AuthHarness,
} from '../test-support.js';

// AC-15: no address in any log line or body of any test here.
const track = trackHarnesses([TEST_EMAIL, OTHER_EMAIL, TEST_PASSWORD, OTHER_PASSWORD]);

const NOW = 1_700_000_000_000;

interface Scenario {
  h: AuthHarness;
  cookieA: string;
  a: string;
  b: string;
}

const userId = (h: AuthHarness, email: string): string =>
  h.queryAll<{ id: string }>('SELECT id FROM users WHERE email = ?', email)[0]?.id ?? '';

/**
 * A owns a personal workspace and W1 (member B, pending invitation), is an editor in B's W2 and sent
 * a pending invitation in W2.
 */
async function scenario(): Promise<Scenario> {
  const h = track(createAuthHarness());
  const cookieA = sessionCookiePair(await h.createVerifiedUser()) ?? '';
  await h.createVerifiedUser(OTHER_EMAIL, OTHER_PASSWORD, 'Grace');
  const a = userId(h, TEST_EMAIL);
  const b = userId(h, OTHER_EMAIL);
  const run = (sql: string, ...parameters: unknown[]) => h.sqlite.prepare(sql).run(...parameters);
  const workspace = (id: string, owner: string) =>
    run(
      "INSERT INTO workspaces (id, name, kind, owner_user_id, created_at, updated_at) VALUES (?, ?, 'organization', ?, ?, ?)",
      id,
      id,
      owner,
      NOW,
      NOW,
    );
  const member = (ws: string, user: string, role: string) =>
    run(
      'INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      ws,
      user,
      role,
      NOW,
      NOW,
    );
  const invite = (id: string, ws: string, invitedBy: string) =>
    run(
      "INSERT INTO invitations (id, workspace_id, email, role, token_hash, invited_by_user_id, expires_at, created_at) VALUES (?, ?, ?, 'viewer', ?, ?, ?, ?)",
      id,
      ws,
      `${id}@example.com`,
      `hash-${id}`,
      invitedBy,
      NOW,
      NOW,
    );
  workspace('w1', a);
  member('w1', a, 'owner');
  member('w1', b, 'viewer');
  invite('inv-w1', 'w1', a);
  workspace('w2', b);
  member('w2', b, 'owner');
  member('w2', a, 'editor');
  invite('inv-w2', 'w2', a);
  return { h, cookieA, a, b };
}

const ids = (h: AuthHarness, sql: string): string[] =>
  h
    .queryAll<{ id: string }>(sql)
    .map((row) => row.id)
    .sort();

async function deleteA(how: string, s: Scenario): Promise<void> {
  if (how === 'directly') {
    s.h.sqlite.prepare('DELETE FROM users WHERE id = ?').run(s.a);
    return;
  }
  // A owns W1 with member B, which blocks the deletion (409); B leaves first so W1 goes with A.
  s.h.sqlite.prepare("DELETE FROM memberships WHERE workspace_id = 'w1' AND user_id = ?").run(s.b);
  const response = await s.h.post(
    DELETE_USER_PATH,
    { password: TEST_PASSWORD },
    withCookie(s.cookieA),
  );
  expect(response.status).toBe(200);
}

describe('user deletion cascade (AC-6)', () => {
  it.each(['directly', 'through POST /api/auth/delete-user'])(
    'AC-6 deleting the owner %s removes owned workspaces, memberships and invitations of W1',
    async (how) => {
      // Given
      const s = await scenario();
      const personalOfA = ids(
        s.h,
        `SELECT id FROM workspaces WHERE owner_user_id = '${s.a}' AND kind = 'personal'`,
      );
      expect(personalOfA).toHaveLength(1);

      // When
      await deleteA(how, s);

      // Then
      expect(ids(s.h, `SELECT id FROM workspaces WHERE owner_user_id = '${s.a}'`)).toEqual([]);
      expect(ids(s.h, "SELECT id FROM workspaces WHERE id = 'w1'")).toEqual([]);
      expect(
        ids(s.h, "SELECT workspace_id AS id FROM memberships WHERE workspace_id = 'w1'"),
      ).toEqual([]);
      expect(ids(s.h, "SELECT id FROM invitations WHERE workspace_id = 'w1'")).toEqual([]);
      expect(
        ids(
          s.h,
          `SELECT workspace_id AS id FROM memberships WHERE workspace_id = '${personalOfA[0]}'`,
        ),
      ).toEqual([]);
    },
  );

  it.each(['directly', 'through POST /api/auth/delete-user'])(
    'AC-6 deleting a member %s removes the membership, nulls the invitation sender and leaves W2 and B unchanged',
    async (how) => {
      // Given
      const s = await scenario();
      const personalOfB = ids(
        s.h,
        `SELECT id FROM workspaces WHERE owner_user_id = '${s.b}' AND kind = 'personal'`,
      );

      // When
      await deleteA(how, s);

      // Then
      expect(
        s.h.queryAll<{ user_id: string; role: string }>(
          "SELECT user_id, role FROM memberships WHERE workspace_id = 'w2'",
        ),
      ).toEqual([{ user_id: s.b, role: 'owner' }]);
      expect(
        s.h.queryAll<{ id: string; invited_by_user_id: string | null }>(
          "SELECT id, invited_by_user_id FROM invitations WHERE workspace_id = 'w2'",
        ),
      ).toEqual([{ id: 'inv-w2', invited_by_user_id: null }]);
      expect(ids(s.h, "SELECT id FROM workspaces WHERE id = 'w2'")).toEqual(['w2']);
      expect(ids(s.h, `SELECT id FROM workspaces WHERE owner_user_id = '${s.b}'`)).toEqual(
        ['w2', ...personalOfB].sort(),
      );
      expect(
        ids(s.h, `SELECT workspace_id AS id FROM memberships WHERE user_id = '${s.b}'`),
      ).toEqual(['w2', ...personalOfB].sort());
    },
  );
});
