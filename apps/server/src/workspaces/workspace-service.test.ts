import type SqliteConnection from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  CannotModifyOwnerError,
  CannotModifySelfError,
  ConfirmationMismatchError,
  ForbiddenError,
  MemberNotFoundError,
  OwnerCannotLeaveError,
  WorkspaceNotFoundError,
} from '../errors.js';
import { createDatabase } from '../db/database.js';
import { createTestDatabase } from '../test-support.js';
import {
  createWorkspaceRepository,
  type MemberRow,
  type WorkspaceRepository,
  type WorkspaceListRow,
} from './workspace-repository.js';
import {
  PERSONAL_WORKSPACE_NAME,
  WorkspaceService,
  compareMembers,
  compareWorkspaces,
  isUniqueConstraintError,
} from './workspace-service.js';

let sqlite: SqliteConnection.Database;
let repository: WorkspaceRepository;
let service: WorkspaceService;
let nextId: number;
let nextTime: number;

const AT = 1_700_000_000_000;

function addUser(id: string, displayName = `Name ${id}`): string {
  sqlite
    .prepare(
      'INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(id, `${id}@example.com`, displayName, AT, AT);
  return id;
}

function count(table: string, where = '1 = 1', ...parameters: unknown[]): number {
  const row = sqlite
    .prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE ${where}`)
    .get(...parameters) as { total: number };
  return row.total;
}

beforeEach(() => {
  const db = createTestDatabase();
  sqlite = db.sqlite;
  repository = createWorkspaceRepository(db.db);
  nextId = 0;
  nextTime = AT;
  service = new WorkspaceService(repository, {
    newId: () => {
      nextId += 1;
      return `00000000-0000-4000-8000-${String(nextId).padStart(12, '0')}`;
    },
    now: () => new Date((nextTime += 1000)),
  });
});

describe('ensurePersonalWorkspace', () => {
  it('creates a personal workspace named Personal with one owner membership', () => {
    const userId = addUser('u1');

    const workspace = service.ensurePersonalWorkspace(userId);

    expect(workspace).toMatchObject({
      name: PERSONAL_WORKSPACE_NAME,
      kind: 'personal',
      ownerUserId: userId,
    });
    expect(
      count(
        'memberships',
        "workspace_id = ? AND user_id = ? AND role = 'owner'",
        workspace.id,
        userId,
      ),
    ).toBe(1);
    expect(count('memberships')).toBe(1);
  });

  it('returns the existing workspace and creates nothing when called again', () => {
    const userId = addUser('u1');
    const first = service.ensurePersonalWorkspace(userId);

    const second = service.ensurePersonalWorkspace(userId);

    expect(second.id).toBe(first.id);
    expect(count('workspaces')).toBe(1);
    expect(count('memberships')).toBe(1);
  });

  it('re-reads and returns the winner when the insert hits the unique index', () => {
    const userId = addUser('u1');
    let inserted = false;
    const racing: WorkspaceRepository = {
      ...repository,
      findPersonalByOwner: (id) => (inserted ? repository.findPersonalByOwner(id) : undefined),
      insertWithOwner: (workspace) => {
        repository.insertWithOwner({ ...workspace, id: 'winner-workspace' });
        inserted = true;
        repository.insertWithOwner(workspace);
      },
    };

    const workspace = new WorkspaceService(racing).ensurePersonalWorkspace(userId);

    expect(workspace.id).toBe('winner-workspace');
    expect(count('workspaces')).toBe(1);
  });

  it('rethrows an error that is not a unique conflict even when a workspace exists', () => {
    const userId = addUser('u1');
    let inserted = false;
    const broken: WorkspaceRepository = {
      ...repository,
      findPersonalByOwner: (id) => (inserted ? repository.findPersonalByOwner(id) : undefined),
      insertWithOwner: (workspace) => {
        repository.insertWithOwner(workspace);
        inserted = true;
        throw new Error('disk full');
      },
    };

    expect(() => new WorkspaceService(broken).ensurePersonalWorkspace(userId)).toThrow('disk full');
  });

  it('rethrows a unique conflict when no workspace can be found afterwards', () => {
    const conflict = Object.assign(new Error('unique'), { code: 'SQLITE_CONSTRAINT_UNIQUE' });
    const broken: WorkspaceRepository = {
      ...repository,
      findPersonalByOwner: () => undefined,
      insertWithOwner: () => {
        throw conflict;
      },
    };

    expect(() => new WorkspaceService(broken).ensurePersonalWorkspace('u1')).toThrow(conflict);
  });

  it('leaves no workspace row when the membership insert fails', () => {
    const userId = addUser('u1');
    sqlite.exec(
      "CREATE TRIGGER fail_membership BEFORE INSERT ON memberships BEGIN SELECT RAISE(ABORT, 'no'); END",
    );

    expect(() => service.ensurePersonalWorkspace(userId)).toThrow();
    expect(count('workspaces')).toBe(0);
  });
});

describe('isUniqueConstraintError', () => {
  it('recognises the driver code, also on a wrapped cause', () => {
    const inner = Object.assign(new Error('x'), { code: 'SQLITE_CONSTRAINT_UNIQUE' });

    expect(isUniqueConstraintError(inner)).toBe(true);
    expect(isUniqueConstraintError(new Error('wrapped', { cause: inner }))).toBe(true);
  });

  it.each([
    ['another code', Object.assign(new Error('x'), { code: 'SQLITE_CONSTRAINT_CHECK' })],
    ['a plain error', new Error('x')],
    ['a non-error', 'SQLITE_CONSTRAINT_UNIQUE'],
  ])('refuses %s', (_name, error) => {
    expect(isUniqueConstraintError(error)).toBe(false);
  });
});

describe('backfillPersonalWorkspaces', () => {
  it('creates one for each user without one and leaves the others alone', () => {
    addUser('u1');
    addUser('u2');
    const u3 = addUser('u3');
    const existing = service.ensurePersonalWorkspace(u3);

    const created = service.backfillPersonalWorkspaces();

    expect(created).toBe(2);
    expect(count('workspaces', "kind = 'personal'")).toBe(3);
    expect(count('memberships', "role = 'owner'")).toBe(3);
    expect(repository.findPersonalByOwner(u3)?.id).toBe(existing.id);
  });

  it('creates nothing the second time', () => {
    addUser('u1');
    service.backfillPersonalWorkspaces();

    expect(service.backfillPersonalWorkspaces()).toBe(0);
    expect(count('workspaces')).toBe(1);
  });
});

describe('create', () => {
  it('creates an organization workspace with the caller as owner and one member', () => {
    const userId = addUser('u1', 'Ada');

    const summary = service.create(userId, 'Training team');

    expect(summary).toMatchObject({
      name: 'Training team',
      kind: 'organization',
      role: 'owner',
      memberCount: 1,
      owner: { id: userId, displayName: 'Ada' },
    });
    expect(count('memberships', "workspace_id = ? AND role = 'owner'", summary.id)).toBe(1);
  });

  it('serializes createdAt as an ISO 8601 UTC string', () => {
    const userId = addUser('u1');

    const summary = service.create(userId, 'Team');

    expect(summary.createdAt).toBe(new Date(AT + 1000).toISOString());
  });

  it('allows two organization workspaces with the same name and owner', () => {
    const userId = addUser('u1');
    service.create(userId, 'Same');
    service.create(userId, 'Same');

    expect(count('workspaces', "kind = 'organization'")).toBe(2);
  });
});

describe('listForUser', () => {
  it('heals a missing personal workspace and returns it with the caller as owner', () => {
    const userId = addUser('u1', 'Ada');

    const list = service.listForUser(userId);

    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: 'personal', role: 'owner', memberCount: 1 });
  });

  it('returns the same personal workspace id on repeated calls', () => {
    const userId = addUser('u1');

    expect(service.listForUser(userId)[0]?.id).toBe(service.listForUser(userId)[0]?.id);
  });

  it('lists the personal workspace first, then by name ignoring case, with the caller role', () => {
    const me = addUser('u1');
    const other = addUser('u2', 'Grace');
    service.create(me, 'beta');
    const alpha = service.create(other, 'Alpha');
    sqlite
      .prepare("INSERT INTO memberships VALUES (?, ?, 'viewer', ?, ?)")
      .run(alpha.id, me, AT, AT);

    const list = service.listForUser(me);

    expect(list.map((item) => [item.name, item.role])).toEqual([
      ['Personal', 'owner'],
      ['Alpha', 'viewer'],
      ['beta', 'owner'],
    ]);
    expect(list[1]).toMatchObject({ memberCount: 2, owner: { id: other, displayName: 'Grace' } });
  });

  it('does not list a workspace the caller is not a member of', () => {
    const me = addUser('u1');
    const other = addUser('u2');
    service.create(other, 'Secret');

    expect(service.listForUser(me).map((item) => item.name)).toEqual(['Personal']);
  });

  it('does not list a workspace after the membership row is deleted', () => {
    const me = addUser('u1');
    const other = addUser('u2');
    const shared = service.create(other, 'Alpha');
    sqlite
      .prepare("INSERT INTO memberships VALUES (?, ?, 'editor', ?, ?)")
      .run(shared.id, me, AT, AT);
    sqlite.prepare('DELETE FROM memberships WHERE user_id = ?').run(me);

    expect(service.listForUser(me).map((item) => item.name)).toEqual(['Personal']);
  });
});

const UUID = (n: number): string => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function addMember(workspaceId: string, userId: string, role: string, at = AT): void {
  sqlite
    .prepare('INSERT INTO memberships VALUES (?, ?, ?, ?, ?)')
    .run(workspaceId, userId, role, at, at);
}

const roleOf = (workspaceId: string, userId: string): string | undefined =>
  (
    sqlite
      .prepare('SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?')
      .get(workspaceId, userId) as { role: string } | undefined
  )?.role;

const contextOf = (summary: {
  id: string;
  name: string;
  kind: 'personal' | 'organization';
  owner: { id: string };
}) => ({
  id: summary.id,
  name: summary.name,
  kind: summary.kind,
  ownerUserId: summary.owner.id,
});

/** An organization workspace with owner O and an admin, an editor and a viewer. */
function organization() {
  const owner = addUser(UUID(1), 'Zoe');
  const admin = addUser(UUID(2), 'Alice');
  const editor = addUser(UUID(3), 'bob');
  const viewer = addUser(UUID(4), 'Carl');
  const summary = service.create(owner, 'Training team');
  addMember(summary.id, admin, 'admin');
  addMember(summary.id, editor, 'editor');
  addMember(summary.id, viewer, 'viewer');
  return { owner, admin, editor, viewer, summary, context: contextOf(summary) };
}

describe('deletionCheck', () => {
  /** An organization owned by `owner` with the given extra members. */
  function owned(owner: string, name: string, others: string[], at = AT): string {
    const id = service.create(owner, name).id;
    sqlite.prepare('UPDATE workspaces SET created_at = ? WHERE id = ?').run(at, id);
    for (const other of others) addMember(id, other, 'viewer');
    return id;
  }

  it('lists owned organizations with other members as blocking, ordered by name ignoring case', () => {
    const u = addUser(UUID(1));
    const m1 = addUser(UUID(2));
    const m2 = addUser(UUID(3));
    const beta = owned(u, 'beta', [m1, m2]);
    const alpha = owned(u, 'Alpha', [m1]);

    const result = service.deletionCheck(u);

    expect(result).toEqual({
      blocking: [
        { id: alpha, name: 'Alpha', memberCount: 2 },
        { id: beta, name: 'beta', memberCount: 3 },
      ],
      deletedWithAccount: [],
    });
  });

  it('lists an owned organization with only the owner as deleted with the account, ignoring invitations', () => {
    const u = addUser(UUID(1));
    const solo = owned(u, 'solo', []);
    sqlite
      .prepare(
        "INSERT INTO invitations (id, workspace_id, email, role, token_hash, invited_by_user_id, expires_at, created_at) VALUES ('i1', ?, 'x@example.com', 'viewer', 'h', ?, ?, ?)",
      )
      .run(solo, u, AT + 1000, AT);

    const result = service.deletionCheck(u);

    expect(result).toEqual({ blocking: [], deletedWithAccount: [{ id: solo, name: 'solo' }] });
  });

  it('ignores the personal workspace and workspaces the user does not own', () => {
    const u = addUser(UUID(1));
    const v = addUser(UUID(2));
    service.ensurePersonalWorkspace(u);
    owned(v, 'Gamma', [u]);

    const result = service.deletionCheck(u);

    expect(result).toEqual({ blocking: [], deletedWithAccount: [] });
  });

  it('does not list a workspace after ownership moved to another member', () => {
    const u = addUser(UUID(1));
    const v = addUser(UUID(2));
    const id = owned(u, 'Moved', [v]);
    sqlite.prepare('UPDATE workspaces SET owner_user_id = ? WHERE id = ?').run(v, id);
    sqlite
      .prepare("UPDATE memberships SET role = 'admin' WHERE workspace_id = ? AND user_id = ?")
      .run(id, u);

    expect(service.deletionCheck(u)).toEqual({ blocking: [], deletedWithAccount: [] });
  });

  it('orders ties by creation time then id and each list separately', () => {
    const u = addUser(UUID(1));
    const m = addUser(UUID(2));
    const late = owned(u, 'same', [m], AT + 10);
    const early = owned(u, 'SAME', [m], AT);
    const soloB = owned(u, 'b', []);
    const soloA = owned(u, 'a', []);

    const result = service.deletionCheck(u);

    expect(result.blocking.map((w) => w.id)).toEqual([early, late]);
    expect(result.deletedWithAccount.map((w) => w.id)).toEqual([soloA, soloB]);
  });

  it('creates nothing when the user has no personal workspace', () => {
    const u = addUser(UUID(1));

    service.deletionCheck(u);

    expect(count('workspaces')).toBe(0);
    expect(count('memberships')).toBe(0);
  });
});

describe('get', () => {
  it('returns the workspace with the caller role', () => {
    const { admin, summary } = organization();

    expect(service.get(admin, summary.id)).toMatchObject({
      id: summary.id,
      role: 'admin',
      memberCount: 4,
    });
  });

  it('throws WorkspaceNotFoundError for a user that is not a member', () => {
    const { summary } = organization();
    const outsider = addUser(UUID(9));

    expect(() => service.get(outsider, summary.id)).toThrow(WorkspaceNotFoundError);
  });
});

describe('rename', () => {
  it('stores the name and a new updated_at and returns the new name', () => {
    const { owner, summary } = organization();
    const stored = () =>
      sqlite.prepare('SELECT name, updated_at FROM workspaces WHERE id = ?').get(summary.id) as {
        name: string;
        updated_at: number;
      };
    const before = stored();

    const renamed = service.rename(owner, summary.id, 'New name');

    expect(renamed.name).toBe('New name');
    expect(stored().name).toBe('New name');
    expect(stored().updated_at).toBeGreaterThan(before.updated_at);
  });
});

describe('remove', () => {
  it('deletes the workspace, its memberships and its invitations for the exact name', () => {
    const { summary, context } = organization();
    sqlite
      .prepare(
        "INSERT INTO invitations (id, workspace_id, email, role, token_hash, expires_at, created_at) VALUES ('i1', ?, 'x@example.com', 'viewer', 'h1', ?, ?)",
      )
      .run(summary.id, AT, AT);

    service.remove(context, 'Training team');

    expect(count('workspaces', 'id = ?', summary.id)).toBe(0);
    expect(count('memberships', 'workspace_id = ?', summary.id)).toBe(0);
    expect(count('invitations')).toBe(0);
  });

  it.each([
    ['Training team', 1],
    ['wrong', 0],
  ])('reports a removal to onRemoved only when it happens (%s)', (confirm, calls) => {
    const { context } = organization();
    const removed: string[] = [];
    const notifying = new WorkspaceService(createWorkspaceRepository(createDatabase(sqlite)), {
      onRemoved: (id) => removed.push(id),
    });

    try {
      notifying.remove(context, confirm);
    } catch (error) {
      expect(error).toBeInstanceOf(ConfirmationMismatchError);
    }

    expect(removed).toHaveLength(calls);
  });

  it.each(['training team', 'Training team ', 'Training', ''])(
    'throws ConfirmationMismatchError for %j and deletes nothing',
    (confirm) => {
      const { summary, context } = organization();

      expect(() => service.remove(context, confirm)).toThrow(ConfirmationMismatchError);
      expect(count('workspaces', 'id = ?', summary.id)).toBe(1);
    },
  );
});

describe('leave', () => {
  it.each(['admin', 'editor', 'viewer'] as const)('removes the membership of an %s', (role) => {
    const org = organization();
    const userId = org[role];

    service.leave(org.context, userId, role);

    expect(roleOf(org.summary.id, userId)).toBeUndefined();
    expect(count('memberships', 'workspace_id = ?', org.summary.id)).toBe(3);
  });

  it('throws OwnerCannotLeaveError for the owner and keeps the membership', () => {
    const org = organization();

    expect(() => service.leave(org.context, org.owner, 'owner')).toThrow(OwnerCannotLeaveError);
    expect(roleOf(org.summary.id, org.owner)).toBe('owner');
  });

  it('throws ForbiddenError for a personal workspace', () => {
    const userId = addUser(UUID(1));
    const personal = service.ensurePersonalWorkspace(userId);

    expect(() =>
      service.leave(
        { id: personal.id, name: personal.name, kind: 'personal', ownerUserId: userId },
        userId,
        'owner',
      ),
    ).toThrow(ForbiddenError);
    expect(roleOf(personal.id, userId)).toBe('owner');
  });
});

describe('transfer', () => {
  it.each(['admin', 'editor', 'viewer'] as const)(
    'makes the %s the owner and the old owner an admin',
    (role) => {
      const org = organization();

      const result = service.transfer(org.context, org.owner, org[role]);

      expect(result).toMatchObject({ role: 'admin', owner: { id: org[role] } });
      expect(roleOf(org.summary.id, org[role])).toBe('owner');
      expect(roleOf(org.summary.id, org.owner)).toBe('admin');
      expect(count('memberships', "workspace_id = ? AND role = 'owner'", org.summary.id)).toBe(1);
      expect(
        (
          sqlite
            .prepare('SELECT owner_user_id AS id FROM workspaces WHERE id = ?')
            .get(org.summary.id) as { id: string }
        ).id,
      ).toBe(org[role]);
    },
  );

  it('throws MemberNotFoundError for a user that is no member, an existing one or unknown', () => {
    const org = organization();
    const outsider = addUser(UUID(9));

    expect(() => service.transfer(org.context, org.owner, outsider)).toThrow(MemberNotFoundError);
    expect(() => service.transfer(org.context, org.owner, UUID(99))).toThrow(MemberNotFoundError);
    expect(roleOf(org.summary.id, org.owner)).toBe('owner');
  });

  it('throws CannotModifySelfError when the target is the caller', () => {
    const org = organization();

    expect(() => service.transfer(org.context, org.owner, org.owner)).toThrow(
      CannotModifySelfError,
    );
    expect(roleOf(org.summary.id, org.owner)).toBe('owner');
  });

  it('changes nothing when the promotion fails after the demotion', () => {
    const org = organization();
    const failing: WorkspaceRepository = {
      ...repository,
      transaction: (work) =>
        repository.transaction((tx) =>
          work({
            ...tx,
            setMemberRole: (workspaceId, userId, role, at) => {
              if (role === 'owner') throw new Error('disk full');
              tx.setMemberRole(workspaceId, userId, role, at);
            },
          }),
        ),
    };

    expect(() =>
      new WorkspaceService(failing).transfer(org.context, org.owner, org.viewer),
    ).toThrow('disk full');
    expect(roleOf(org.summary.id, org.owner)).toBe('owner');
    expect(roleOf(org.summary.id, org.viewer)).toBe('viewer');
  });
});

describe('changeRole', () => {
  it('stores the new role and returns the member', () => {
    const org = organization();

    const member = service.changeRole(org.context, org.owner, org.viewer, 'editor');

    expect(member).toMatchObject({ userId: org.viewer, role: 'editor', displayName: 'Carl' });
    expect(roleOf(org.summary.id, org.viewer)).toBe('editor');
  });

  it('lets an admin change another admin', () => {
    const org = organization();
    const second = addUser(UUID(5));
    addMember(org.summary.id, second, 'admin');

    service.changeRole(org.context, org.admin, second, 'viewer');

    expect(roleOf(org.summary.id, second)).toBe('viewer');
  });

  it('writes nothing when the role is unchanged', () => {
    const org = organization();
    const before = sqlite.prepare('SELECT * FROM memberships WHERE user_id = ?').get(org.editor);

    const member = service.changeRole(org.context, org.owner, org.editor, 'editor');

    expect(member.role).toBe('editor');
    expect(sqlite.prepare('SELECT * FROM memberships WHERE user_id = ?').get(org.editor)).toEqual(
      before,
    );
  });

  it('throws CannotModifyOwnerError for the owner, also when the owner is the caller', () => {
    const org = organization();

    expect(() => service.changeRole(org.context, org.admin, org.owner, 'viewer')).toThrow(
      CannotModifyOwnerError,
    );
    expect(() => service.changeRole(org.context, org.owner, org.owner, 'viewer')).toThrow(
      CannotModifyOwnerError,
    );
  });

  it('throws CannotModifySelfError for the caller', () => {
    const org = organization();

    expect(() => service.changeRole(org.context, org.admin, org.admin, 'viewer')).toThrow(
      CannotModifySelfError,
    );
    expect(roleOf(org.summary.id, org.admin)).toBe('admin');
  });

  it.each([
    ['an unknown uuid', UUID(99)],
    ['not a uuid', 'abc'],
  ])('throws MemberNotFoundError for %s', (_name, target) => {
    const org = organization();

    expect(() => service.changeRole(org.context, org.owner, target, 'viewer')).toThrow(
      MemberNotFoundError,
    );
  });

  it('does not match the uppercase form of a member id', () => {
    const org = organization();
    const lettered = addUser('abcdefab-0000-4000-8000-000000000001');
    addMember(org.summary.id, lettered, 'viewer');

    expect(() =>
      service.changeRole(org.context, org.owner, lettered.toUpperCase(), 'editor'),
    ).toThrow(MemberNotFoundError);
    expect(roleOf(org.summary.id, lettered)).toBe('viewer');
  });

  it('throws MemberNotFoundError for a user of another workspace', () => {
    const org = organization();
    const outsider = addUser(UUID(9));
    service.ensurePersonalWorkspace(outsider);

    expect(() => service.changeRole(org.context, org.owner, outsider, 'viewer')).toThrow(
      MemberNotFoundError,
    );
  });
});

describe('removeMember', () => {
  it('deletes only that membership and returns the removed user id', () => {
    const org = organization();

    const removed = service.removeMember(org.context, org.admin, org.editor);

    expect(removed).toBe(org.editor);
    expect(roleOf(org.summary.id, org.editor)).toBeUndefined();
    expect(count('memberships', 'workspace_id = ?', org.summary.id)).toBe(3);
  });

  it('lets an admin remove another admin', () => {
    const org = organization();
    const second = addUser(UUID(5));
    addMember(org.summary.id, second, 'admin');

    const removed = service.removeMember(org.context, org.admin, second);

    expect(removed).toBe(second);
    expect(roleOf(org.summary.id, second)).toBeUndefined();
    expect(roleOf(org.summary.id, org.admin)).toBe('admin');
  });

  it('applies the not found, owner and self rules in that order', () => {
    const org = organization();

    expect(() => service.removeMember(org.context, org.admin, 'abc')).toThrow(MemberNotFoundError);
    expect(() => service.removeMember(org.context, org.owner, org.owner)).toThrow(
      CannotModifyOwnerError,
    );
    expect(() => service.removeMember(org.context, org.admin, org.admin)).toThrow(
      CannotModifySelfError,
    );
    expect(count('memberships', 'workspace_id = ?', org.summary.id)).toBe(4);
  });
});

describe('listMembers', () => {
  it('lists the owner first, then by display name ignoring case, with ISO joinedAt', () => {
    const org = organization();

    const members = service.listMembers(org.summary.id);

    expect(members.map((member) => member.displayName)).toEqual(['Zoe', 'Alice', 'bob', 'Carl']);
    expect(members[0]).toMatchObject({
      userId: org.owner,
      role: 'owner',
      email: `${org.owner}@example.com`,
    });
    expect(members[1]?.joinedAt).toBe(new Date(AT).toISOString());
  });

  it('does not list members of other workspaces', () => {
    const org = organization();
    const other = addUser(UUID(9));
    service.create(other, 'Other');

    expect(service.listMembers(org.summary.id)).toHaveLength(4);
  });
});

describe('compareMembers', () => {
  const member = (overrides: Partial<MemberRow>): MemberRow => ({
    userId: 'a',
    displayName: 'Sam',
    email: 'sam@example.com',
    role: 'viewer',
    joinedAt: new Date(AT),
    ...overrides,
  });

  it('puts the owner first whatever the name', () => {
    const owner = member({ displayName: 'Zed', role: 'owner' });
    const other = member({ displayName: 'Aaa' });

    expect([other, owner].sort(compareMembers)).toEqual([owner, other]);
  });

  it('breaks a name tie by join time, then user id', () => {
    const early = member({ userId: 'z', joinedAt: new Date(AT) });
    const late = member({ userId: 'a', joinedAt: new Date(AT + 1) });
    const lowId = member({ userId: 'a' });
    const highId = member({ userId: 'b' });

    expect([late, early].sort(compareMembers)).toEqual([early, late]);
    expect([highId, lowId].sort(compareMembers)).toEqual([lowId, highId]);
  });

  it('returns 0 for the same member', () => {
    expect(compareMembers(member({}), member({}))).toBe(0);
  });
});

describe('compareWorkspaces', () => {
  const row = (overrides: Partial<WorkspaceListRow>): WorkspaceListRow => ({
    id: 'a',
    name: 'Team',
    kind: 'organization',
    role: 'owner',
    memberCount: 1,
    ownerId: 'o',
    ownerDisplayName: 'O',
    createdAt: new Date(AT),
    ...overrides,
  });

  it('breaks a name tie by creation time, then id', () => {
    const early = row({ id: 'z', createdAt: new Date(AT) });
    const late = row({ id: 'a', createdAt: new Date(AT + 1) });
    const sameTimeLowId = row({ id: 'a' });
    const sameTimeHighId = row({ id: 'b' });

    expect([late, early].sort(compareWorkspaces)).toEqual([early, late]);
    expect([sameTimeHighId, sameTimeLowId].sort(compareWorkspaces)).toEqual([
      sameTimeLowId,
      sameTimeHighId,
    ]);
  });

  it('puts a personal workspace before an organization one whatever the name', () => {
    const personal = row({ kind: 'personal', name: 'Zed' });
    const organization = row({ name: 'Aaa' });

    expect([organization, personal].sort(compareWorkspaces)).toEqual([personal, organization]);
  });

  it('returns 0 for the same row', () => {
    expect(compareWorkspaces(row({}), row({}))).toBe(0);
  });
});
