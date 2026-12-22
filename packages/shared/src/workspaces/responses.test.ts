import { describe, expect, it } from 'vitest';
import {
  acceptInvitationResponse,
  deletionCheckResponse,
  invitationListResponse,
  invitationPreviewResponse,
  invitationResponse,
  invitationSummary,
  memberListResponse,
  memberResponse,
  memberSummary,
  workspaceListResponse,
  workspaceResponse,
  workspaceSummary,
} from './responses.js';

const ID = '6f1c2a7e-0000-4000-8000-000000000001';
const OTHER_ID = '0193f0b2-0000-4000-8000-000000000002';
const AT = '2026-12-19T10:00:00.000Z';

const workspace = {
  id: ID,
  name: 'Training team',
  kind: 'organization',
  role: 'admin',
  memberCount: 4,
  owner: { id: OTHER_ID, displayName: 'Ada' },
  createdAt: AT,
};
const member = {
  userId: OTHER_ID,
  displayName: 'Ada',
  email: 'ada@example.com',
  role: 'owner',
  joinedAt: AT,
};
const invitation = {
  id: ID,
  email: 'grace@example.com',
  role: 'editor',
  invitedBy: { id: OTHER_ID, displayName: 'Ada' },
  createdAt: AT,
  expiresAt: AT,
};
const preview = {
  workspaceName: 'Training team',
  inviterName: null,
  role: 'viewer',
  email: 'grace@example.com',
  expiresAt: AT,
};

describe.each([
  ['workspaceSummary', workspaceSummary, workspace],
  ['workspaceResponse', workspaceResponse, { workspace }],
  ['workspaceListResponse', workspaceListResponse, { workspaces: [workspace] }],
  ['memberSummary', memberSummary, member],
  ['memberResponse', memberResponse, { member }],
  ['memberListResponse', memberListResponse, { members: [member] }],
  ['invitationSummary', invitationSummary, invitation],
  ['invitationResponse', invitationResponse, { invitation }],
  ['invitationListResponse', invitationListResponse, { invitations: [invitation] }],
  ['invitationPreviewResponse', invitationPreviewResponse, preview],
  ['acceptInvitationResponse', acceptInvitationResponse, { workspaceId: ID }],
  [
    'deletionCheckResponse',
    deletionCheckResponse,
    {
      blocking: [{ id: ID, name: 'Shared', memberCount: 3 }],
      deletedWithAccount: [{ id: OTHER_ID, name: 'Solo' }],
    },
  ],
] as const)('%s', (_name, schema, payload) => {
  it('parses a valid payload', () => {
    expect(schema.safeParse(payload).success).toBe(true);
  });
});

describe('workspaceSummary negatives', () => {
  it.each([
    ['a role outside the enum', { ...workspace, role: 'guest' }],
    ['a kind outside the enum', { ...workspace, kind: 'team' }],
    ['memberCount 0', { ...workspace, memberCount: 0 }],
    ['a fractional memberCount', { ...workspace, memberCount: 1.5 }],
    ['a non-ISO createdAt', { ...workspace, createdAt: 'yesterday' }],
    ['an id that is not a UUID', { ...workspace, id: 'abc' }],
    ['a missing owner', { ...workspace, owner: undefined }],
  ])('rejects %s', (_name, value) => {
    expect(workspaceSummary.safeParse(value).success).toBe(false);
  });
});

describe('invitationSummary', () => {
  it('accepts a null invitedBy', () => {
    expect(invitationSummary.safeParse({ ...invitation, invitedBy: null }).success).toBe(true);
  });

  it('rejects a missing invitedBy', () => {
    const rest = Object.fromEntries(Object.entries(invitation).filter(([k]) => k !== 'invitedBy'));

    expect(invitationSummary.safeParse(rest).success).toBe(false);
  });

  it('rejects the owner role', () => {
    expect(invitationSummary.safeParse({ ...invitation, role: 'owner' }).success).toBe(false);
  });

  it('rejects a non-ISO expiresAt', () => {
    expect(invitationSummary.safeParse({ ...invitation, expiresAt: 'next week' }).success).toBe(
      false,
    );
  });
});

describe('deletionCheckResponse negatives', () => {
  it('rejects a blocking workspace with memberCount 0', () => {
    const value = {
      blocking: [{ id: ID, name: 'Shared', memberCount: 0 }],
      deletedWithAccount: [],
    };

    expect(deletionCheckResponse.safeParse(value).success).toBe(false);
  });
});

describe('invitationPreviewResponse', () => {
  it('rejects the owner role', () => {
    expect(invitationPreviewResponse.safeParse({ ...preview, role: 'owner' }).success).toBe(false);
  });

  it('rejects a missing inviterName', () => {
    const rest = Object.fromEntries(Object.entries(preview).filter(([k]) => k !== 'inviterName'));

    expect(invitationPreviewResponse.safeParse(rest).success).toBe(false);
  });
});

describe('memberSummary', () => {
  it('rejects an unknown role', () => {
    expect(memberSummary.safeParse({ ...member, role: 'guest' }).success).toBe(false);
  });
});
