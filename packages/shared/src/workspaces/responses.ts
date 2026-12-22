import { z } from 'zod';
import { assignableRoles, workspaceKinds, workspaceRoles } from './permissions.js';

const id = z.uuid();
const timestamp = z.iso.datetime();
const workspaceRole = z.enum(workspaceRoles);
const assignableRole = z.enum(assignableRoles);
const person = z.strictObject({ id, displayName: z.string() });

export const workspaceSummary = z.strictObject({
  id,
  name: z.string(),
  kind: z.enum(workspaceKinds),
  role: workspaceRole,
  memberCount: z.number().int().min(1),
  owner: person,
  createdAt: timestamp,
});
export type WorkspaceSummary = z.infer<typeof workspaceSummary>;

export const workspaceResponse = z.strictObject({ workspace: workspaceSummary });
export type WorkspaceResponse = z.infer<typeof workspaceResponse>;

export const workspaceListResponse = z.strictObject({ workspaces: z.array(workspaceSummary) });
export type WorkspaceListResponse = z.infer<typeof workspaceListResponse>;

export const memberSummary = z.strictObject({
  userId: id,
  displayName: z.string(),
  email: z.string(),
  role: workspaceRole,
  joinedAt: timestamp,
});
export type MemberSummary = z.infer<typeof memberSummary>;

export const memberResponse = z.strictObject({ member: memberSummary });
export type MemberResponse = z.infer<typeof memberResponse>;

export const memberListResponse = z.strictObject({ members: z.array(memberSummary) });
export type MemberListResponse = z.infer<typeof memberListResponse>;

export const invitationSummary = z.strictObject({
  id,
  email: z.string(),
  role: assignableRole,
  invitedBy: person.nullable(),
  createdAt: timestamp,
  expiresAt: timestamp,
});
export type InvitationSummary = z.infer<typeof invitationSummary>;

export const invitationResponse = z.strictObject({ invitation: invitationSummary });
export type InvitationResponse = z.infer<typeof invitationResponse>;

export const invitationListResponse = z.strictObject({ invitations: z.array(invitationSummary) });
export type InvitationListResponse = z.infer<typeof invitationListResponse>;

export const invitationPreviewResponse = z.strictObject({
  workspaceName: z.string(),
  inviterName: z.string().nullable(),
  role: assignableRole,
  email: z.string(),
  expiresAt: timestamp,
});
export type InvitationPreviewResponse = z.infer<typeof invitationPreviewResponse>;

export const acceptInvitationResponse = z.strictObject({ workspaceId: id });
export type AcceptInvitationResponse = z.infer<typeof acceptInvitationResponse>;

export const deletionCheckResponse = z.strictObject({
  blocking: z.array(z.strictObject({ id, name: z.string(), memberCount: z.number().int().min(1) })),
  deletedWithAccount: z.array(z.strictObject({ id, name: z.string() })),
});
export type DeletionCheckResponse = z.infer<typeof deletionCheckResponse>;
