import type { InvitationSummary, MemberSummary, WorkspaceSummary } from '@synapse/shared';
import { jsonResponse, type Handler } from './fetchMock';

export const PERSONAL_ID = '11111111-1111-4111-8111-111111111111';
export const ACME_ID = '22222222-2222-4222-8222-222222222222';
export const OTHER_ID = '33333333-3333-4333-8333-333333333333';
export const ADA_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const BOB_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

export const LAST_WORKSPACE_KEY = 'synapse.lastWorkspaceId';

export function workspace(overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
  return {
    id: ACME_ID,
    name: 'Acme',
    kind: 'organization',
    role: 'owner',
    memberCount: 2,
    owner: { id: ADA_ID, displayName: 'Ada' },
    createdAt: '2030-01-01T00:00:00.000Z',
    ...overrides,
  };
}

export const personal = workspace({
  id: PERSONAL_ID,
  name: 'Ada personal',
  kind: 'personal',
  memberCount: 1,
});

export function member(overrides: Partial<MemberSummary> = {}): MemberSummary {
  return {
    userId: BOB_ID,
    displayName: 'Bob',
    email: 'bob@example.com',
    role: 'editor',
    joinedAt: '2030-01-01T00:00:00.000Z',
    ...overrides,
  };
}

export const ada = member({
  userId: ADA_ID,
  displayName: 'Ada',
  email: 'ada@example.com',
  role: 'owner',
});

export function listResponse(...workspaces: WorkspaceSummary[]): Handler {
  return () => jsonResponse(200, { workspaces });
}

export function workspaceResponse(summary: WorkspaceSummary): Handler {
  return () => jsonResponse(200, { workspace: summary });
}

export function membersResponse(...members: MemberSummary[]): Handler {
  return () => jsonResponse(200, { members });
}

export const CAROL_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
export const DAN_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
export const INVITATION_1 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
export const INVITATION_2 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2';

export function invitation(overrides: Partial<InvitationSummary> = {}): InvitationSummary {
  return {
    id: INVITATION_1,
    email: 'newbie@example.com',
    role: 'editor',
    invitedBy: { id: ADA_ID, displayName: 'Ada' },
    createdAt: '2030-01-01T00:00:00.000Z',
    expiresAt: '2030-01-15T12:00:00.000Z',
    ...overrides,
  };
}

/** A well-formed 43-character invitation token. */
export const TOKEN = 'T'.repeat(43);
