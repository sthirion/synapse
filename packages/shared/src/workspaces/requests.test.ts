import { describe, expect, it } from 'vitest';
import {
  acceptInvitationRequest,
  changeRoleRequest,
  createWorkspaceRequest,
  declineInvitationRequest,
  deleteWorkspaceRequest,
  invitationTokenSchema,
  inviteMemberRequest,
  renameWorkspaceRequest,
  transferOwnershipRequest,
  workspaceNameSchema,
} from './requests.js';

const TOKEN = 'A'.repeat(43);
const USER_ID = '0193f0b2-6f1c-4a7e-8c3d-123456789abc';

describe('workspaceNameSchema', () => {
  it.each([
    ['one character', 'a', 'a'],
    ['80 code points', 'x'.repeat(80), 'x'.repeat(80)],
    ['80 emoji (160 UTF-16 units)', '😀'.repeat(80), '😀'.repeat(80)],
    ['surrounding whitespace', '  Team  ', 'Team'],
  ])('accepts %s', (_name, input, expected) => {
    expect(workspaceNameSchema.parse(input)).toBe(expected);
  });

  it.each([
    ['an empty string', ''],
    ['81 code points', 'x'.repeat(81)],
    ['81 emoji', '😀'.repeat(81)],
    ['whitespace only', '   '],
    ['a bell character', 'Team\u0007'],
    ['a newline', 'Te\nam'],
    ['a number', 42],
    ['null', null],
  ])('rejects %s', (_name, input) => {
    expect(workspaceNameSchema.safeParse(input).success).toBe(false);
  });
});

describe('invitationTokenSchema', () => {
  it('accepts 43 base64url characters', () => {
    expect(invitationTokenSchema.safeParse(`${'a-_'.repeat(14)}Z`).success).toBe(true);
  });

  it.each([
    ['42 characters', 'A'.repeat(42)],
    ['44 characters', 'A'.repeat(44)],
    ['a plus', `${'A'.repeat(42)}+`],
    ['a slash', `${'A'.repeat(42)}/`],
    ['an equals sign', `${'A'.repeat(42)}=`],
  ])('rejects %s', (_name, token) => {
    expect(invitationTokenSchema.safeParse(token).success).toBe(false);
  });
});

const VALID: [
  string,
  { safeParse: (v: unknown) => { success: boolean } },
  Record<string, unknown>,
][] = [
  ['createWorkspaceRequest', createWorkspaceRequest, { name: 'Team' }],
  ['renameWorkspaceRequest', renameWorkspaceRequest, { name: 'Team' }],
  ['deleteWorkspaceRequest', deleteWorkspaceRequest, { confirmName: 'Team' }],
  ['transferOwnershipRequest', transferOwnershipRequest, { userId: USER_ID }],
  ['inviteMemberRequest', inviteMemberRequest, { email: 'ada@example.com', role: 'editor' }],
  ['changeRoleRequest', changeRoleRequest, { role: 'viewer' }],
  ['acceptInvitationRequest', acceptInvitationRequest, { token: TOKEN }],
  ['declineInvitationRequest', declineInvitationRequest, { token: TOKEN }],
];

describe.each(VALID)('%s', (_name, schema, body) => {
  it('parses a valid body', () => {
    expect(schema.safeParse(body).success).toBe(true);
  });

  it('rejects an unknown key', () => {
    expect(schema.safeParse({ ...body, extra: 1 }).success).toBe(false);
  });

  it.each(Object.keys(body))('rejects a body without %s', (field) => {
    const rest = Object.fromEntries(Object.entries(body).filter(([key]) => key !== field));

    expect(schema.safeParse(rest).success).toBe(false);
  });
});

describe('inviteMemberRequest', () => {
  it('trims and lowercases the email', () => {
    const parsed = inviteMemberRequest.parse({ email: '  Ada@Example.COM ', role: 'admin' });

    expect(parsed.email).toBe('ada@example.com');
  });

  it('rejects the owner role', () => {
    expect(inviteMemberRequest.safeParse({ email: 'ada@example.com', role: 'owner' }).success).toBe(
      false,
    );
  });
});

describe('changeRoleRequest', () => {
  it('rejects the owner role', () => {
    expect(changeRoleRequest.safeParse({ role: 'owner' }).success).toBe(false);
  });
});

describe('transferOwnershipRequest', () => {
  it('rejects a user id that is not a UUID', () => {
    expect(transferOwnershipRequest.safeParse({ userId: 'abc' }).success).toBe(false);
  });
});

describe('invitation token requests', () => {
  it.each([
    ['accept', acceptInvitationRequest],
    ['decline', declineInvitationRequest],
  ])('%s rejects a malformed token', (_name, schema) => {
    expect(schema.safeParse({ token: 'A'.repeat(44) }).success).toBe(false);
  });
});
