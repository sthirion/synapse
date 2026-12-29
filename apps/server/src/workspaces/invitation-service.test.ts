import type SqliteConnection from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import type { WorkspaceContext } from '../middleware.js';
import {
  AlreadyMemberError,
  EmailNotVerifiedError,
  InvitationEmailMismatchError,
  InvitationNotFoundError,
  RateLimitedError,
  TooManyInvitationsError,
} from '../errors.js';
import { createTestDatabase } from '../test-support.js';
import {
  InvitationLimiter,
  INVITE_ADDRESS_MAX,
  INVITE_WORKSPACE_MAX,
} from './invitation-limits.js';
import type { InvitationMail } from './invitation-mailer.js';
import { createInvitationRepository, type InvitationRepository } from './invitation-repository.js';
import {
  INVITATION_LIFETIME_MS,
  InvitationService,
  MAX_PENDING_INVITATIONS,
} from './invitation-service.js';
import { hashInvitationToken } from './invitation-token.js';
import { createWorkspaceRepository } from './workspace-repository.js';
import { WorkspaceService } from './workspace-service.js';

const AT = 1_700_000_000_000;
const ADA = 'ada@example.com';
const UNKNOWN_TOKEN = 'u'.repeat(43);

let sqlite: SqliteConnection.Database;
let repository: InvitationRepository;
let service: InvitationService;
let limiter: InvitationLimiter;
let sent: InvitationMail[];
let current: number;
let nextId: number;
let workspace: WorkspaceContext;
let otherWorkspace: WorkspaceContext;

const idOf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function addUser(id: string, displayName: string, email: string, verified = true): string {
  sqlite
    .prepare(
      'INSERT INTO users (id, email, display_name, email_verified, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(id, email, displayName, verified ? 1 : 0, AT, AT);
  return id;
}

const OWNER = { id: 'owner', displayName: 'Grace' };
const ADMIN = { id: 'admin', displayName: 'Linus' };

function build(repo: InvitationRepository = repository): InvitationService {
  return new InvitationService(
    repo,
    { send: (mail) => void sent.push(mail) },
    {
      limiter,
      newId: () => idOf((nextId += 1)),
      now: () => new Date(current),
    },
  );
}

function rows(where = '1 = 1'): Record<string, unknown>[] {
  return sqlite.prepare(`SELECT * FROM invitations WHERE ${where}`).all() as Record<
    string,
    unknown
  >[];
}

function seedInvitation(email: string, ws: WorkspaceContext, expiresAt: number, createdAt = AT) {
  repository.insert({
    id: idOf((nextId += 1)),
    workspaceId: ws.id,
    email,
    role: 'viewer',
    tokenHash: hashInvitationToken(`seed-${email}-${ws.id}`),
    invitedByUserId: OWNER.id,
    expiresAt: new Date(expiresAt),
    createdAt: new Date(createdAt),
  });
}

function addMember(userId: string, ws: WorkspaceContext, role: 'admin' | 'editor' | 'viewer') {
  sqlite
    .prepare(
      'INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(ws.id, userId, role, AT, AT);
}

describe('InvitationService.isPendingFor', () => {
  /** Invites Ada through the service and returns the mailed token. */
  function invitedToken(): string {
    service.invite(workspace, OWNER, ADA, 'viewer');
    return sent[sent.length - 1]!.token;
  }

  it('is true for a pending invitation and the address in any letter case, and keeps it', () => {
    const token = invitedToken();

    expect(service.isPendingFor(token, ' Ada@Example.com ')).toBe(true);
    expect(rows()).toHaveLength(1);
  });

  it('is false for another address', () => {
    expect(service.isPendingFor(invitedToken(), 'eve@example.com')).toBe(false);
  });

  it('is false for an expired invitation', () => {
    const token = invitedToken();
    current += INVITATION_LIFETIME_MS;

    expect(service.isPendingFor(token, ADA)).toBe(false);
  });

  it('is false for a revoked invitation', () => {
    const token = invitedToken();
    service.revoke(workspace, rows()[0]!['id'] as string);

    expect(service.isPendingFor(token, ADA)).toBe(false);
  });

  it('is false for a used (accepted) invitation', () => {
    const token = invitedToken();
    addUser('ada-user', 'Ada', ADA);
    service.accept(token, {
      id: 'ada-user',
      email: ADA,
      emailVerified: true,
      displayName: 'Ada',
    });

    expect(service.isPendingFor(token, ADA)).toBe(false);
  });

  it('is false for a replaced token', () => {
    const token = invitedToken();
    service.resend(workspace, OWNER, rows()[0]!['id'] as string);

    expect(service.isPendingFor(token, ADA)).toBe(false);
  });

  it.each([UNKNOWN_TOKEN, 'short'])('is false for the token %s', (token) => {
    invitedToken();

    expect(service.isPendingFor(token, ADA)).toBe(false);
  });
});

beforeEach(() => {
  const { db, sqlite: connection } = createTestDatabase();
  sqlite = connection;
  repository = createInvitationRepository(db);
  current = AT;
  nextId = 100;
  sent = [];
  limiter = new InvitationLimiter({ now: () => current });
  addUser(OWNER.id, OWNER.displayName, 'grace@example.com');
  addUser(ADMIN.id, ADMIN.displayName, 'linus@example.com');
  const workspaces = new WorkspaceService(createWorkspaceRepository(db), {
    newId: (() => {
      let n = 0;
      return () => idOf((n += 1));
    })(),
    now: () => new Date(AT),
  });
  const first = workspaces.create(OWNER.id, 'Training team');
  const second = workspaces.create(OWNER.id, 'Other team');
  workspace = { id: first.id, name: first.name, kind: 'organization', ownerUserId: OWNER.id };
  otherWorkspace = {
    id: second.id,
    name: second.name,
    kind: 'organization',
    ownerUserId: OWNER.id,
  };
  addMember(ADMIN.id, workspace, 'admin');
  service = build();
});

describe('invite', () => {
  it('returns the summary with the inviter, the creation time and a 7-day expiry', () => {
    const summary = service.invite(workspace, OWNER, ADA, 'editor');

    expect(summary).toEqual({
      id: idOf(101),
      email: ADA,
      role: 'editor',
      invitedBy: { id: OWNER.id, displayName: 'Grace' },
      createdAt: new Date(AT).toISOString(),
      expiresAt: new Date(AT + INVITATION_LIFETIME_MS).toISOString(),
    });
  });

  it('stores one row with the inviter and the hash of the mailed token', () => {
    service.invite(workspace, OWNER, ADA, 'editor');

    const [row] = rows();
    expect(rows()).toHaveLength(1);
    expect(row).toMatchObject({ email: ADA, role: 'editor', invited_by_user_id: OWNER.id });
    expect(row?.['token_hash']).toBe(hashInvitationToken(sent[0]?.token ?? ''));
  });

  it('never stores the token in any column', () => {
    service.invite(workspace, OWNER, ADA, 'editor');

    const token = sent[0]?.token ?? '';
    expect(token).toHaveLength(43);
    expect(JSON.stringify(rows())).not.toContain(token);
  });

  it('mails the address with the workspace, inviter, role and expiry', () => {
    service.invite(workspace, OWNER, ADA, 'viewer');

    expect(sent).toEqual([
      {
        to: ADA,
        inviterId: OWNER.id,
        inviterName: 'Grace',
        workspaceName: 'Training team',
        role: 'viewer',
        token: sent[0]?.token,
        expiresAt: new Date(AT + INVITATION_LIFETIME_MS),
      },
    ]);
  });

  it('refuses a member of any role, ignoring the case of the stored address', () => {
    addUser('bob', 'Bob', 'Bob@Example.com');
    addMember('bob', workspace, 'viewer');

    expect(() => service.invite(workspace, OWNER, 'bob@example.com', 'editor')).toThrow(
      AlreadyMemberError,
    );
    expect(rows()).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('refuses the owner and the caller themselves', () => {
    expect(() => service.invite(workspace, OWNER, 'grace@example.com', 'admin')).toThrow(
      AlreadyMemberError,
    );
    expect(() => service.invite(workspace, ADMIN, 'linus@example.com', 'admin')).toThrow(
      AlreadyMemberError,
    );
  });

  it('invites a registered user who is not a member', () => {
    addUser('carol', 'Carol', 'carol@example.com');

    expect(service.invite(workspace, OWNER, 'carol@example.com', 'editor').email).toBe(
      'carol@example.com',
    );
  });

  it('leaves a pending invitation for a member untouched when it refuses', () => {
    service.invite(workspace, OWNER, ADA, 'viewer');
    const before = rows();
    addUser('ada', 'Ada', ADA);
    addMember('ada', workspace, 'editor');

    expect(() => service.invite(workspace, OWNER, ADA, 'admin')).toThrow(AlreadyMemberError);
    expect(rows()).toEqual(before);
  });

  it('replaces the pending invitation of the address with a new id, role, inviter and token', () => {
    service.invite(workspace, OWNER, ADA, 'viewer');
    current += 1000;

    const second = service.invite(workspace, ADMIN, ADA, 'admin');

    const [row, ...others] = rows();
    expect(others).toHaveLength(0);
    expect(row).toMatchObject({ id: second.id, role: 'admin', invited_by_user_id: ADMIN.id });
    expect(row?.['token_hash']).toBe(hashInvitationToken(sent[1]?.token ?? ''));
    expect(sent[0]?.token).not.toBe(sent[1]?.token);
    expect(second.createdAt).toBe(new Date(AT + 1000).toISOString());
  });

  it('keeps the first invitation when the insert of the second fails', () => {
    service.invite(workspace, OWNER, ADA, 'viewer');
    const before = rows();
    const failing: InvitationRepository = {
      ...repository,
      transaction: (work) =>
        repository.transaction((tx) =>
          work({
            ...tx,
            insert: () => {
              throw new Error('insert failed');
            },
          }),
        ),
    };

    expect(() => build(failing).invite(workspace, ADMIN, ADA, 'admin')).toThrow('insert failed');
    expect(rows()).toEqual(before);
    expect(sent).toHaveLength(1);
  });

  it('keeps the first invitation when the re-invite is refused by the address limit', () => {
    for (let i = 0; i < INVITE_ADDRESS_MAX; i += 1) service.invite(workspace, OWNER, ADA, 'viewer');
    const before = rows();

    expect(() => service.invite(workspace, OWNER, ADA, 'admin')).toThrow(RateLimitedError);
    expect(rows()).toEqual(before);
    expect(sent).toHaveLength(INVITE_ADDRESS_MAX);
  });

  describe('the pending cap', () => {
    function seed(pending: number, expired = 0): void {
      for (let i = 0; i < pending; i += 1)
        seedInvitation(`p${i}@example.com`, workspace, AT + 1000);
      for (let i = 0; i < expired; i += 1)
        seedInvitation(`e${i}@example.com`, workspace, AT - 1000);
    }

    it('refuses the 101st with nothing written or mailed', () => {
      seed(MAX_PENDING_INVITATIONS);

      expect(() => service.invite(workspace, OWNER, 'new@example.com', 'viewer')).toThrow(
        TooManyInvitationsError,
      );
      expect(rows()).toHaveLength(MAX_PENDING_INVITATIONS);
      expect(sent).toHaveLength(0);
    });

    it('allows replacing one of the 100', () => {
      seed(MAX_PENDING_INVITATIONS);

      service.invite(workspace, OWNER, 'p0@example.com', 'admin');

      expect(rows()).toHaveLength(MAX_PENDING_INVITATIONS);
    });

    it('allows the 100th and prunes expired rows first', () => {
      seed(99, 5);

      service.invite(workspace, OWNER, 'new@example.com', 'viewer');

      expect(rows()).toHaveLength(100);
      expect(rows("email LIKE 'e%'")).toHaveLength(0);
    });

    it('does not count the invitations of another workspace', () => {
      for (let i = 0; i < MAX_PENDING_INVITATIONS; i += 1) {
        seedInvitation(`p${i}@example.com`, otherWorkspace, AT + 1000);
      }

      expect(service.invite(workspace, OWNER, 'new@example.com', 'viewer').email).toBe(
        'new@example.com',
      );
    });
  });

  describe('rate limits', () => {
    it('refuses the 21st in a workspace with the wait until the oldest leaves', () => {
      for (let i = 0; i < INVITE_WORKSPACE_MAX; i += 1) {
        service.invite(workspace, OWNER, `a${i}@example.com`, 'viewer');
      }
      current += 60_000;

      const attempt = (): unknown => service.invite(workspace, OWNER, 'new@example.com', 'viewer');

      expect(attempt).toThrow(RateLimitedError);
      expect(() => attempt()).toThrow(expect.objectContaining({ retryAfterSeconds: 3540 }));
      expect(rows()).toHaveLength(INVITE_WORKSPACE_MAX);
      expect(sent).toHaveLength(INVITE_WORKSPACE_MAX);
    });

    it('does not affect another workspace', () => {
      for (let i = 0; i < INVITE_WORKSPACE_MAX; i += 1) {
        service.invite(workspace, OWNER, `a${i}@example.com`, 'viewer');
      }

      expect(service.invite(otherWorkspace, OWNER, 'new@example.com', 'viewer').email).toBe(
        'new@example.com',
      );
    });

    it('refuses the 4th for one address but not another address or workspace', () => {
      for (let i = 0; i < INVITE_ADDRESS_MAX; i += 1)
        service.invite(workspace, OWNER, ADA, 'viewer');

      expect(() => service.invite(workspace, OWNER, ADA, 'viewer')).toThrow(RateLimitedError);
      expect(service.invite(workspace, OWNER, 'grace2@example.com', 'viewer').email).toBe(
        'grace2@example.com',
      );
      expect(service.invite(otherWorkspace, OWNER, ADA, 'viewer').email).toBe(ADA);
    });

    it('serves the next invite once the window has passed', () => {
      for (let i = 0; i < INVITE_ADDRESS_MAX; i += 1)
        service.invite(workspace, OWNER, ADA, 'viewer');
      current += 3_600_000;

      expect(service.invite(workspace, OWNER, ADA, 'viewer').email).toBe(ADA);
    });

    it('uses no slot for an already_member refusal and then serves the 20th invite', () => {
      for (let i = 0; i < INVITE_WORKSPACE_MAX - 1; i += 1) {
        service.invite(workspace, OWNER, `a${i}@example.com`, 'viewer');
      }
      expect(() => service.invite(workspace, OWNER, 'grace@example.com', 'viewer')).toThrow(
        AlreadyMemberError,
      );

      expect(service.invite(workspace, OWNER, 'last@example.com', 'viewer').email).toBe(
        'last@example.com',
      );
    });

    it('uses no slot for a too_many_invitations refusal and then serves the 20th invite', () => {
      for (let i = 0; i < INVITE_WORKSPACE_MAX - 1; i += 1) {
        service.invite(workspace, OWNER, `a${i}@example.com`, 'viewer');
      }
      for (let i = 0; i < MAX_PENDING_INVITATIONS - (INVITE_WORKSPACE_MAX - 1); i += 1) {
        seedInvitation(`q${i}@example.com`, workspace, AT + 1000);
      }
      expect(() => service.invite(workspace, OWNER, 'new@example.com', 'viewer')).toThrow(
        TooManyInvitationsError,
      );
      sqlite.prepare("DELETE FROM invitations WHERE email LIKE 'q%'").run();

      expect(service.invite(workspace, OWNER, 'last@example.com', 'viewer').email).toBe(
        'last@example.com',
      );
    });

    it('uses no slot for a per-address 429 and then serves the 20th invite', () => {
      for (let i = 0; i < INVITE_ADDRESS_MAX; i += 1)
        service.invite(workspace, OWNER, ADA, 'viewer');
      for (let i = 0; i < INVITE_WORKSPACE_MAX - INVITE_ADDRESS_MAX - 1; i += 1) {
        service.invite(workspace, OWNER, `a${i}@example.com`, 'viewer');
      }
      // 19 slots used; two refused attempts must not take the 20th.
      expect(() => service.invite(workspace, OWNER, ADA, 'viewer')).toThrow(RateLimitedError);
      expect(() => service.invite(workspace, OWNER, ADA, 'viewer')).toThrow(RateLimitedError);

      expect(service.invite(workspace, OWNER, 'last@example.com', 'viewer').email).toBe(
        'last@example.com',
      );
      expect(() => service.invite(workspace, OWNER, 'over@example.com', 'viewer')).toThrow(
        RateLimitedError,
      );
    });

    it('records no slot when the write fails', () => {
      const failing: InvitationRepository = {
        ...repository,
        transaction: (work) =>
          repository.transaction((tx) =>
            work({
              ...tx,
              insert: () => {
                throw new Error('insert failed');
              },
            }),
          ),
      };
      for (let i = 0; i < INVITE_ADDRESS_MAX + 1; i += 1) {
        expect(() => build(failing).invite(workspace, OWNER, ADA, 'viewer')).toThrow(
          'insert failed',
        );
      }

      expect(service.invite(workspace, OWNER, ADA, 'viewer').email).toBe(ADA);
    });

    it('checks the member rule, then the cap, then the limits', () => {
      for (let i = 0; i < MAX_PENDING_INVITATIONS; i += 1) {
        seedInvitation(`p${i}@example.com`, workspace, AT + 1000);
      }
      for (let i = 0; i < INVITE_WORKSPACE_MAX; i += 1) limiter.record(workspace.id, `x${i}@e.io`);

      expect(() => service.invite(workspace, OWNER, 'grace@example.com', 'viewer')).toThrow(
        AlreadyMemberError,
      );
      expect(() => service.invite(workspace, OWNER, 'new@example.com', 'viewer')).toThrow(
        TooManyInvitationsError,
      );
      expect(() => service.invite(workspace, OWNER, 'p0@example.com', 'viewer')).toThrow(
        RateLimitedError,
      );
    });
  });
});

describe('list', () => {
  it('orders newest first with ties by id and leaves out expired rows, deleting them', () => {
    seedInvitation('old@example.com', workspace, AT + 5000, AT - 5000);
    seedInvitation('tie-b@example.com', workspace, AT + 5000, AT);
    seedInvitation('tie-a@example.com', workspace, AT + 5000, AT);
    seedInvitation('newest@example.com', workspace, AT + 5000, AT + 1000);
    seedInvitation('gone@example.com', workspace, AT - 1, AT - 9000);

    const emails = service.list(workspace.id).map((item) => item.email);

    expect(emails).toEqual([
      'newest@example.com',
      'tie-b@example.com',
      'tie-a@example.com',
      'old@example.com',
    ]);
    expect(rows("email = 'gone@example.com'")).toHaveLength(0);
  });

  it('lists an invitation whose inviter was deleted with invitedBy null', () => {
    seedInvitation(ADA, workspace, AT + 5000);
    sqlite.prepare('UPDATE invitations SET invited_by_user_id = NULL').run();

    expect(service.list(workspace.id)).toEqual([expect.objectContaining({ invitedBy: null })]);
  });

  it('never lists another workspace and has no token field', () => {
    seedInvitation(ADA, otherWorkspace, AT + 5000);
    seedInvitation('bob@example.com', workspace, AT + 5000);

    const items = service.list(workspace.id);

    expect(items.map((item) => item.email)).toEqual(['bob@example.com']);
    expect(Object.keys(items[0] ?? {}).sort()).toEqual([
      'createdAt',
      'email',
      'expiresAt',
      'id',
      'invitedBy',
      'role',
    ]);
  });

  it('returns an empty list for a workspace without invitations', () => {
    expect(service.list(workspace.id)).toEqual([]);
  });
});

describe('resend', () => {
  it('keeps id, email, role and createdAt and gives a new token, inviter and expiry', () => {
    const created = service.invite(workspace, OWNER, ADA, 'editor');
    current += 10_000;

    const resent = service.resend(workspace, ADMIN, created.id);

    expect(resent).toEqual({
      ...created,
      invitedBy: { id: ADMIN.id, displayName: 'Linus' },
      expiresAt: new Date(AT + 10_000 + INVITATION_LIFETIME_MS).toISOString(),
    });
    expect(rows()[0]?.['token_hash']).toBe(hashInvitationToken(sent[1]?.token ?? ''));
    expect(sent[1]).toMatchObject({ to: ADA, role: 'editor', inviterId: ADMIN.id });
    expect(sent[1]?.token).not.toBe(sent[0]?.token);
  });

  it('stops the old token from working', () => {
    const created = service.invite(workspace, OWNER, ADA, 'editor');
    const oldToken = sent[0]?.token ?? '';

    service.resend(workspace, OWNER, created.id);

    expect(() => service.preview(oldToken)).toThrow(InvitationNotFoundError);
    expect(service.preview(sent[1]?.token ?? '').email).toBe(ADA);
  });

  it.each([
    ['an unknown id', idOf(999)],
    ['a non-UUID id', 'abc'],
  ])('answers invitation_not_found for %s', (_label, id) => {
    expect(() => service.resend(workspace, OWNER, id)).toThrow(InvitationNotFoundError);
    expect(sent).toHaveLength(0);
  });

  it('answers invitation_not_found for an expired invitation and another workspace', () => {
    seedInvitation('exp@example.com', workspace, AT - 1);
    const expiredId = idOf(nextId);
    seedInvitation('other@example.com', otherWorkspace, AT + 5000);
    const otherId = idOf(nextId);

    expect(() => service.resend(workspace, OWNER, expiredId)).toThrow(InvitationNotFoundError);
    expect(() => service.resend(workspace, OWNER, otherId)).toThrow(InvitationNotFoundError);
  });

  it('answers 404 before it checks the limits', () => {
    for (let i = 0; i < INVITE_WORKSPACE_MAX; i += 1) limiter.record(workspace.id, `x${i}@e.io`);

    expect(() => service.resend(workspace, OWNER, idOf(999))).toThrow(InvitationNotFoundError);
  });

  it('counts against both limits and writes nothing when refused', () => {
    const created = service.invite(workspace, OWNER, ADA, 'editor');
    service.resend(workspace, OWNER, created.id);
    service.resend(workspace, OWNER, created.id);
    const before = rows();

    expect(() => service.resend(workspace, OWNER, created.id)).toThrow(RateLimitedError);
    expect(rows()).toEqual(before);
    expect(sent).toHaveLength(3);
  });
});

describe('revoke', () => {
  it('deletes the invitation so its token stops working, without mail', () => {
    const created = service.invite(workspace, OWNER, ADA, 'editor');
    const token = sent[0]?.token ?? '';

    const id = service.revoke(workspace, created.id);

    expect(id).toBe(created.id);
    expect(rows()).toHaveLength(0);
    expect(() => service.preview(token)).toThrow(InvitationNotFoundError);
    expect(sent).toHaveLength(1);
  });

  it.each([
    ['an unknown id', idOf(999)],
    ['a non-UUID id', 'abc'],
  ])('answers invitation_not_found for %s', (_label, id) => {
    expect(() => service.revoke(workspace, id)).toThrow(InvitationNotFoundError);
  });

  it('does not delete the invitation of another workspace', () => {
    seedInvitation(ADA, otherWorkspace, AT + 5000);

    expect(() => service.revoke(workspace, idOf(nextId))).toThrow(InvitationNotFoundError);
    expect(rows()).toHaveLength(1);
  });

  it('answers invitation_not_found for an expired invitation', () => {
    seedInvitation(ADA, workspace, AT - 1);

    expect(() => service.revoke(workspace, idOf(nextId))).toThrow(InvitationNotFoundError);
  });
});

describe('preview', () => {
  it('returns the workspace, inviter, role, email and expiry and changes nothing', () => {
    service.invite(workspace, OWNER, ADA, 'editor');
    const before = rows();

    const preview = service.preview(sent[0]?.token ?? '');

    expect(preview).toEqual({
      workspaceName: 'Training team',
      inviterName: 'Grace',
      role: 'editor',
      email: ADA,
      expiresAt: new Date(AT + INVITATION_LIFETIME_MS).toISOString(),
    });
    expect(rows()).toEqual(before);
  });

  it('returns a null inviter name when the inviter was deleted', () => {
    service.invite(workspace, OWNER, ADA, 'editor');
    sqlite.prepare('UPDATE invitations SET invited_by_user_id = NULL').run();

    expect(service.preview(sent[0]?.token ?? '').inviterName).toBeNull();
  });

  it('serves a token until the instant it expires', () => {
    service.invite(workspace, OWNER, ADA, 'editor');
    const token = sent[0]?.token ?? '';

    current = AT + INVITATION_LIFETIME_MS - 1;
    expect(service.preview(token).email).toBe(ADA);
    current = AT + INVITATION_LIFETIME_MS;
    expect(() => service.preview(token)).toThrow(InvitationNotFoundError);
  });

  it.each([
    ['unknown', UNKNOWN_TOKEN],
    ['42 characters', 'a'.repeat(42)],
    ['44 characters', 'a'.repeat(44)],
    ['holding plus', `${'a'.repeat(42)}+`],
    ['holding slash', `${'a'.repeat(42)}/`],
    ['holding equals', `${'a'.repeat(42)}=`],
    ['empty', ''],
  ])('answers invitation_not_found for a %s token', (_label, token) => {
    expect(() => service.preview(token)).toThrow(InvitationNotFoundError);
  });
});

describe('accept', () => {
  const user = (overrides: Partial<Parameters<InvitationService['accept']>[1]> = {}) => ({
    id: 'ada',
    email: ADA,
    displayName: 'Ada',
    emailVerified: true,
    ...overrides,
  });

  beforeEach(() => {
    addUser('ada', 'Ada', ADA);
  });

  it('adds the membership with the invited role and deletes the invitation', () => {
    const created = service.invite(workspace, OWNER, ADA, 'editor');

    const result = service.accept(sent[0]?.token ?? '', user());

    expect(result).toEqual({ workspaceId: workspace.id, invitationId: created.id });
    expect(
      sqlite
        .prepare('SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?')
        .get(workspace.id, 'ada'),
    ).toEqual({ role: 'editor' });
    expect(rows()).toHaveLength(0);
  });

  it('compares the addresses in lower case', () => {
    service.invite(workspace, OWNER, ADA, 'editor');

    expect(
      service.accept(sent[0]?.token ?? '', user({ email: 'Ada@Example.com' })).workspaceId,
    ).toBe(workspace.id);
  });

  it('keeps the role of a user who is already a member and still uses up the invitation', () => {
    service.invite(workspace, OWNER, ADA, 'admin');
    addMember('ada', workspace, 'viewer');

    service.accept(sent[0]?.token ?? '', user());

    expect(sqlite.prepare('SELECT role FROM memberships WHERE user_id = ?').all('ada')).toEqual([
      { role: 'viewer' },
    ]);
    expect(rows()).toHaveLength(0);
  });

  it('answers email_not_verified before the mismatch and keeps the invitation', () => {
    service.invite(workspace, OWNER, ADA, 'editor');

    expect(() =>
      service.accept(
        sent[0]?.token ?? '',
        user({ emailVerified: false, email: 'other@example.com' }),
      ),
    ).toThrow(EmailNotVerifiedError);
    expect(rows()).toHaveLength(1);
  });

  it('refuses another address and keeps the invitation without a membership', () => {
    service.invite(workspace, OWNER, ADA, 'editor');

    expect(() =>
      service.accept(sent[0]?.token ?? '', user({ email: 'other@example.com' })),
    ).toThrow(InvitationEmailMismatchError);
    expect(rows()).toHaveLength(1);
    expect(sqlite.prepare('SELECT * FROM memberships WHERE user_id = ?').all('ada')).toEqual([]);
  });

  it('answers invitation_not_found before the user rules', () => {
    expect(() => service.accept(UNKNOWN_TOKEN, user({ emailVerified: false }))).toThrow(
      InvitationNotFoundError,
    );
  });

  it('keeps the invitation and adds no membership when the insert fails', () => {
    service.invite(workspace, OWNER, ADA, 'editor');
    const failing: InvitationRepository = {
      ...repository,
      transaction: (work) =>
        repository.transaction((tx) =>
          work({
            ...tx,
            insertMembership: () => {
              throw new Error('insert failed');
            },
          }),
        ),
    };

    expect(() => build(failing).accept(sent[0]?.token ?? '', user())).toThrow('insert failed');
    expect(rows()).toHaveLength(1);
    expect(sqlite.prepare('SELECT * FROM memberships WHERE user_id = ?').all('ada')).toEqual([]);
  });

  it('cannot be used twice', () => {
    service.invite(workspace, OWNER, ADA, 'editor');
    const token = sent[0]?.token ?? '';
    service.accept(token, user());

    expect(() => service.accept(token, user())).toThrow(InvitationNotFoundError);
  });
});

describe('decline', () => {
  it('deletes the invitation without any membership change or mail', () => {
    const created = service.invite(workspace, OWNER, ADA, 'editor');
    const token = sent[0]?.token ?? '';
    const membersBefore = sqlite.prepare('SELECT COUNT(*) AS n FROM memberships').get();

    const result = service.decline(token);

    expect(result).toEqual({ workspaceId: workspace.id, invitationId: created.id });
    expect(rows()).toHaveLength(0);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM memberships').get()).toEqual(membersBefore);
    expect(sent).toHaveLength(1);
    expect(() => service.decline(token)).toThrow(InvitationNotFoundError);
  });

  it('answers invitation_not_found for an unknown or malformed token', () => {
    expect(() => service.decline(UNKNOWN_TOKEN)).toThrow(InvitationNotFoundError);
    expect(() => service.decline('short')).toThrow(InvitationNotFoundError);
  });
});
