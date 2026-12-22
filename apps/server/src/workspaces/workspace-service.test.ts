import type SqliteConnection from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase } from '../test-support.js';
import {
  createWorkspaceRepository,
  type WorkspaceRepository,
  type WorkspaceListRow,
} from './workspace-repository.js';
import {
  PERSONAL_WORKSPACE_NAME,
  WorkspaceService,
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
