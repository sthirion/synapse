import {
  acceptInvitationResponse,
  invitationListResponse,
  invitationPreviewResponse,
  invitationResponse,
  invitationTokenSchema,
  type AcceptInvitationResponse,
  type InvitationListResponse,
  type InvitationPreviewResponse,
  type InvitationResponse,
  type InviteMemberRequest,
} from '@synapse/shared';
import { apiRequest } from './api';

const PUBLIC_PATH = '/api/invitations';
const INVITE_PATH_PATTERN = /^\/invite\/([^/?#]+)$/;

function invitationsPath(workspaceId: string): string {
  return `/api/workspaces/${encodeURIComponent(workspaceId)}/invitations`;
}

/** The page address of an invitation; the token must already have passed `invitationTokenSchema`. */
export function invitePath(token: string): string {
  return `/invite/${token}`;
}

/** The token when `path` is exactly `/invite/<token>` (no query, no hash) and the token is well formed. */
export function invitationTokenFromPath(path: string): string | null {
  const segment = INVITE_PATH_PATTERN.exec(path)?.[1];
  return segment !== undefined && invitationTokenSchema.safeParse(segment).success ? segment : null;
}

export async function fetchInvitations(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<InvitationListResponse> {
  const body = await apiRequest<unknown>(invitationsPath(workspaceId), signal ? { signal } : {});
  return invitationListResponse.parse(body);
}

export async function inviteMember(
  workspaceId: string,
  body: InviteMemberRequest,
): Promise<InvitationResponse> {
  return invitationResponse.parse(
    await apiRequest<unknown>(invitationsPath(workspaceId), { body }),
  );
}

export async function resendInvitation(
  workspaceId: string,
  invitationId: string,
): Promise<InvitationResponse> {
  return invitationResponse.parse(
    await apiRequest<unknown>(
      `${invitationsPath(workspaceId)}/${encodeURIComponent(invitationId)}/resend`,
      { method: 'POST' },
    ),
  );
}

export async function revokeInvitation(workspaceId: string, invitationId: string): Promise<void> {
  await apiRequest<unknown>(`${invitationsPath(workspaceId)}/${encodeURIComponent(invitationId)}`, {
    method: 'DELETE',
  });
}

export async function fetchInvitationPreview(
  token: string,
  signal?: AbortSignal,
): Promise<InvitationPreviewResponse> {
  const body = await apiRequest<unknown>(
    `${PUBLIC_PATH}/${encodeURIComponent(token)}`,
    signal ? { signal } : {},
  );
  return invitationPreviewResponse.parse(body);
}

export async function acceptInvitation(token: string): Promise<AcceptInvitationResponse> {
  return acceptInvitationResponse.parse(
    await apiRequest<unknown>(`${PUBLIC_PATH}/accept`, { body: { token } }),
  );
}

export async function declineInvitation(token: string): Promise<void> {
  await apiRequest<unknown>(`${PUBLIC_PATH}/decline`, { body: { token } });
}
