import { z } from 'zod';
import { emailSchema } from '../auth/fields.js';
import { assignableRoles } from './permissions.js';

export const WORKSPACE_NAME_MAX_LENGTH = 80;
export const INVITATION_TOKEN_LENGTH = 43;

const CONTROL_CHARACTER = /\p{Cc}/u;
const BASE64URL_TOKEN = /^[A-Za-z0-9_-]+$/;

/** Trimmed, 1 to 80 code points (not UTF-16 units), no control characters. */
export const workspaceNameSchema = z
  .string()
  .trim()
  .refine((value) => [...value].length >= 1, { message: 'Workspace name is required.' })
  .refine((value) => [...value].length <= WORKSPACE_NAME_MAX_LENGTH, {
    message: `Workspace name must be at most ${WORKSPACE_NAME_MAX_LENGTH} characters.`,
  })
  .refine((value) => !CONTROL_CHARACTER.test(value), {
    message: 'Workspace name must not contain control characters.',
  });

export const invitationTokenSchema = z
  .string()
  .length(INVITATION_TOKEN_LENGTH)
  .regex(BASE64URL_TOKEN, { message: 'Invalid token.' });

const assignableRoleSchema = z.enum(assignableRoles);

export const createWorkspaceRequest = z.strictObject({ name: workspaceNameSchema });
export type CreateWorkspaceRequest = z.infer<typeof createWorkspaceRequest>;

export const renameWorkspaceRequest = z.strictObject({ name: workspaceNameSchema });
export type RenameWorkspaceRequest = z.infer<typeof renameWorkspaceRequest>;

export const deleteWorkspaceRequest = z.strictObject({ confirmName: workspaceNameSchema });
export type DeleteWorkspaceRequest = z.infer<typeof deleteWorkspaceRequest>;

export const transferOwnershipRequest = z.strictObject({ userId: z.uuid() });
export type TransferOwnershipRequest = z.infer<typeof transferOwnershipRequest>;

export const inviteMemberRequest = z.strictObject({
  email: emailSchema,
  role: assignableRoleSchema,
});
export type InviteMemberRequest = z.infer<typeof inviteMemberRequest>;

export const changeRoleRequest = z.strictObject({ role: assignableRoleSchema });
export type ChangeRoleRequest = z.infer<typeof changeRoleRequest>;

export const acceptInvitationRequest = z.strictObject({ token: invitationTokenSchema });
export type AcceptInvitationRequest = z.infer<typeof acceptInvitationRequest>;

export const declineInvitationRequest = z.strictObject({ token: invitationTokenSchema });
export type DeclineInvitationRequest = z.infer<typeof declineInvitationRequest>;
