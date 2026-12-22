import {
  memberListResponse,
  memberResponse,
  type ChangeRoleRequest,
  type MemberResponse,
  workspaceListResponse,
  workspaceResponse,
  type CreateWorkspaceRequest,
  type DeleteWorkspaceRequest,
  type MemberListResponse,
  type RenameWorkspaceRequest,
  type TransferOwnershipRequest,
  type WorkspaceListResponse,
  type WorkspaceResponse,
} from '@synapse/shared';
import type { FormErrors } from '../hooks/useFormSubmit';
import { ApiRequestError, apiRequest } from './api';
import { mapUnauthenticated } from './session';

function workspacePath(id: string): string {
  return `/api/workspaces/${encodeURIComponent(id)}`;
}

export async function fetchWorkspaces(signal?: AbortSignal): Promise<WorkspaceListResponse> {
  const body = await apiRequest<unknown>('/api/workspaces', signal ? { signal } : {});
  return workspaceListResponse.parse(body);
}

export async function fetchWorkspace(id: string, signal?: AbortSignal): Promise<WorkspaceResponse> {
  const body = await apiRequest<unknown>(workspacePath(id), signal ? { signal } : {});
  return workspaceResponse.parse(body);
}

export async function fetchMembers(id: string, signal?: AbortSignal): Promise<MemberListResponse> {
  const body = await apiRequest<unknown>(`${workspacePath(id)}/members`, signal ? { signal } : {});
  return memberListResponse.parse(body);
}

export async function changeMemberRole(
  id: string,
  userId: string,
  body: ChangeRoleRequest,
): Promise<MemberResponse> {
  return memberResponse.parse(
    await apiRequest<unknown>(`${workspacePath(id)}/members/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      body,
    }),
  );
}

export async function removeMember(id: string, userId: string): Promise<void> {
  await apiRequest<unknown>(`${workspacePath(id)}/members/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
  });
}

export async function leaveWorkspace(id: string): Promise<void> {
  await apiRequest<unknown>(`${workspacePath(id)}/leave`, { method: 'POST' });
}

export async function createWorkspace(body: CreateWorkspaceRequest): Promise<WorkspaceResponse> {
  return workspaceResponse.parse(await apiRequest<unknown>('/api/workspaces', { body }));
}

export async function renameWorkspace(
  id: string,
  body: RenameWorkspaceRequest,
): Promise<WorkspaceResponse> {
  return workspaceResponse.parse(
    await apiRequest<unknown>(workspacePath(id), { method: 'PATCH', body }),
  );
}

export async function transferOwnership(
  id: string,
  body: TransferOwnershipRequest,
): Promise<WorkspaceResponse> {
  return workspaceResponse.parse(
    await apiRequest<unknown>(`${workspacePath(id)}/transfer`, { body }),
  );
}

export async function deleteWorkspace(id: string, body: DeleteWorkspaceRequest): Promise<void> {
  await apiRequest<unknown>(workspacePath(id), { method: 'DELETE', body });
}

/**
 * The host's role or membership changed: `403 forbidden` or `404 workspace_not_found` from a workspace call.
 * Other codes (`cannot_modify_owner`, `origin_rejected`, `member_not_found`) are ordinary failures.
 */
export function isAccessChange(error: unknown): error is ApiRequestError {
  return (
    error instanceof ApiRequestError &&
    ((error.status === 403 && error.code === 'forbidden') ||
      (error.status === 404 && error.code === 'workspace_not_found'))
  );
}

/** No form message for an access change (the layout shows the notice) or a `401` (the redirect is the feedback). */
export function mapWorkspaceAccessError<Field extends string>(
  error: ApiRequestError,
): FormErrors<Field> | undefined {
  return isAccessChange(error) ? { fields: {} } : mapUnauthenticated<Field>(error);
}

export function isWorkspaceNotFound(error: unknown): error is ApiRequestError {
  return (
    error instanceof ApiRequestError && error.status === 404 && error.code === 'workspace_not_found'
  );
}

// Keyed by identity: error objects must never be reused or shared between requests.
const reportedErrors = new WeakSet<object>();

/**
 * Reports a refused list query once per error object. A cached error survives the remount an access
 * change causes; reporting it again would raise the notice and remount forever.
 */
export function reportAccessChangeOnce(report: (error: unknown) => void, error: unknown): void {
  if (!isAccessChange(error) || reportedErrors.has(error)) return;
  reportedErrors.add(error);
  report(error);
}
