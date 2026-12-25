import '../zod-config';
import {
  displayLinkResponse,
  sessionListResponse,
  sessionResponse,
  type SessionListResponse,
  type SessionResponse,
} from '@synapse/shared';
import { apiRequest } from './api';

export type HostSessionSummary = SessionResponse['session'];
export type ActiveSession = SessionListResponse['sessions'][number];

const workspacePath = (workspaceId: string) => `/api/workspaces/${encodeURIComponent(workspaceId)}`;

const sessionPath = (workspaceId: string, sessionId: string) =>
  `${workspacePath(workspaceId)}/sessions/${encodeURIComponent(sessionId)}`;

export async function startSession(
  workspaceId: string,
  presentationId: string,
): Promise<HostSessionSummary> {
  const path = `${workspacePath(workspaceId)}/presentations/${encodeURIComponent(presentationId)}/sessions`;
  return sessionResponse.parse(await apiRequest<unknown>(path, { body: {} })).session;
}

export async function fetchActiveSessions(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<ActiveSession[]> {
  const path = `${workspacePath(workspaceId)}/sessions?status=active`;
  return sessionListResponse.parse(await apiRequest<unknown>(path, signal ? { signal } : {}))
    .sessions;
}

export async function fetchSession(
  workspaceId: string,
  sessionId: string,
  signal?: AbortSignal,
): Promise<HostSessionSummary> {
  const path = sessionPath(workspaceId, sessionId);
  return sessionResponse.parse(await apiRequest<unknown>(path, signal ? { signal } : {})).session;
}

export async function endSession(workspaceId: string, sessionId: string): Promise<void> {
  const path = `${sessionPath(workspaceId, sessionId)}/end`;
  sessionResponse.parse(await apiRequest<unknown>(path, { body: {} }));
}

/** The path of a new display link; an earlier link stops working. */
export async function createDisplayLink(workspaceId: string, sessionId: string): Promise<string> {
  const path = `${sessionPath(workspaceId, sessionId)}/display-link`;
  return displayLinkResponse.parse(await apiRequest<unknown>(path, { body: {} })).url;
}
