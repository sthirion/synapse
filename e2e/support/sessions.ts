import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { ApiError, sessionListResponse, type SessionListResponse } from '@synapse/shared';
import { createSignedInHost } from '../helpers/host';
import { sendJson } from './workspace-mocks';
import { apiActorOf, personalWorkspaceId, type ApiActor } from './workspaces';

/** A new host signed in on `page`, with the personal workspace and its library's path. */
export async function signedInHost(
  page: Page,
  request: APIRequestContext,
  baseURL: string | undefined,
): Promise<{ readonly api: ApiActor; readonly workspaceId: string; readonly library: string }> {
  await createSignedInHost(page, request);
  const api = apiActorOf(page, baseURL);
  const workspaceId = await personalWorkspaceId(api);
  return { api, workspaceId, library: `/w/${workspaceId}` };
}

/** Matches the start request of any presentation. */
export const START_ROUTE = /\/api\/workspaces\/[^/]+\/presentations\/[^/]+\/sessions$/;
/** Matches the list of active sessions. */
export const ACTIVE_SESSIONS_ROUTE = /\/api\/workspaces\/[^/]+\/sessions\?status=active$/;

/** Answers the start request with `409 session_already_active` for `sessionId`. */
export function refuseAsRunning(page: Page, sessionId: string): Promise<void> {
  return page.route(START_ROUTE, (route) =>
    sendJson(
      route,
      409,
      ApiError.parse({
        error: {
          code: 'session_already_active',
          message: 'Mocked answer.',
          details: [{ path: 'session', message: 'already_active', meta: { sessionId } }],
        },
      }),
    ),
  );
}

type ListedSession = SessionListResponse['sessions'][number];

/** An active session of somebody else. */
export function listedSession(overrides: Partial<ListedSession> = {}): ListedSession {
  return {
    id: randomUUID(),
    title: 'Somebody else',
    startedAt: new Date().toISOString(),
    status: 'lobby',
    joinCode: '482913',
    hostUserId: randomUUID(),
    hostName: 'Ada',
    participantCount: 1,
    ...overrides,
  };
}

export function mockActiveSessions(page: Page, sessions: readonly ListedSession[]): Promise<void> {
  return page.route(ACTIVE_SESSIONS_ROUTE, (route) =>
    sendJson(route, 200, sessionListResponse.parse({ sessions })),
  );
}

export function presenterHeading(page: Page, name: string): Locator {
  return page.getByRole('heading', { level: 1, name, exact: true });
}

/** The page's one announcement of slide, phase and connection. */
export const announcer = (page: Page) => page.getByTestId('announcer');

export const PRESENTER_URL = /\/w\/[0-9a-f-]{36}\/s\/[0-9a-f-]{36}\/present$/;
