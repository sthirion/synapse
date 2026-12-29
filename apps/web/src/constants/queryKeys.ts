import type { PresentationSort } from '../services/presentations';

export interface PresentationListKey {
  readonly archived: boolean;
  readonly q: string;
  readonly sort: PresentationSort;
}

export const QUERY_KEYS = {
  /** Prefix of every list of the workspace. */
  presentations: (workspaceId: string) => ['presentations', workspaceId] as const,
  presentationList: (workspaceId: string, list: PresentationListKey) =>
    ['presentations', workspaceId, list] as const,
  presentation: (workspaceId: string, presentationId: string) =>
    ['presentation', workspaceId, presentationId] as const,
  activeSessions: (workspaceId: string) => ['active-sessions', workspaceId] as const,
  /** `read` counts the reads of one visit, so an earlier answer is never shown again. */
  hostSession: (workspaceId: string, sessionId: string, read: number) =>
    ['host-session', workspaceId, sessionId, read] as const,
  me: ['me'],
  signUpOptions: ['sign-up-options'],
  liveCode: (code: string) => ['live-code', code] as const,
  /** Holds a secret; the cache is in memory only and drops it with the page. */
  display: (token: string) => ['display', token] as const,
  /** One key per dialog opening, so a check is never reused from an earlier opening. */
  deletionCheck: (opening: number) => ['deletion-check', opening] as const,
  workspaces: ['workspaces'],
  workspace: (id: string) => ['workspace', id] as const,
  members: (id: string) => ['members', id] as const,
  invitations: (id: string) => ['invitations', id] as const,
  invitation: (token: string) => ['invitation', token] as const,
} as const;
