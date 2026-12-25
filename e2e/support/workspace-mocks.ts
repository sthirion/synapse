import { randomUUID } from 'node:crypto';
import type { Page, Route } from '@playwright/test';
import {
  ApiError,
  deletionCheckResponse,
  invitationListResponse,
  invitationPreviewResponse,
  invitationSummary,
  memberListResponse,
  memberSummary,
  meResponse,
  presentationListResponse,
  sessionListResponse,
  workspaceListResponse,
  workspaceResponse,
  workspaceSummary,
  type ApiErrorCode,
  type DeletionCheckResponse,
  type InvitationPreviewResponse,
  type InvitationSummary,
  type MemberSummary,
  type WorkspaceKind,
  type WorkspaceRole,
  type WorkspaceSummary,
} from '@synapse/shared';

/** A workspace name of 80 code points with no space. */
export const LONG_WORKSPACE_NAME = 'W'.repeat(80);
const DISPLAY_NAME_LENGTH = 50;
const EMAIL_LOCAL_LENGTH = 242;
const FIXED_TIME = '2026-01-01T00:00:00.000Z';
const FAR_FUTURE = '2099-01-01T00:00:00.000Z';

/** A display name of 50 characters with no space; every letter gives another name. */
export function longDisplayName(letter: string): string {
  return letter.repeat(DISPLAY_NAME_LENGTH);
}

/** An email of 254 characters (242 letters + `@example.com`); every letter gives another address. */
export function longEmail(letter: string): string {
  return `${letter.repeat(EMAIL_LOCAL_LENGTH)}@example.com`;
}

export interface MockPerson {
  readonly id: string;
  readonly displayName: string;
  readonly email: string;
}

export function mockPerson(letter: string): MockPerson {
  return {
    id: randomUUID(),
    displayName: longDisplayName(letter),
    email: longEmail(letter.toLowerCase()),
  };
}

export function mockWorkspace(options: {
  readonly name: string;
  readonly role: WorkspaceRole;
  readonly owner: MockPerson;
  readonly kind?: WorkspaceKind;
  readonly memberCount?: number;
}): WorkspaceSummary {
  return workspaceSummary.parse({
    id: randomUUID(),
    name: options.name,
    kind: options.kind ?? 'organization',
    role: options.role,
    memberCount: options.memberCount ?? 3,
    owner: { id: options.owner.id, displayName: options.owner.displayName },
    createdAt: FIXED_TIME,
  });
}

export function mockMember(person: MockPerson, role: WorkspaceRole): MemberSummary {
  return memberSummary.parse({
    userId: person.id,
    displayName: person.displayName,
    email: person.email,
    role,
    joinedAt: FIXED_TIME,
  });
}

export function mockInvitation(email: string, invitedBy: MockPerson): InvitationSummary {
  return invitationSummary.parse({
    id: randomUUID(),
    email,
    role: 'editor',
    invitedBy: { id: invitedBy.id, displayName: invitedBy.displayName },
    createdAt: FIXED_TIME,
    expiresAt: FAR_FUTURE,
  });
}

export function mockPreview(
  overrides: Partial<InvitationPreviewResponse>,
): InvitationPreviewResponse {
  return invitationPreviewResponse.parse({
    workspaceName: LONG_WORKSPACE_NAME,
    inviterName: longDisplayName('I'),
    role: 'editor',
    email: longEmail('e'),
    expiresAt: FAR_FUTURE,
    ...overrides,
  });
}

export function mockDeletionCheck(check: DeletionCheckResponse): DeletionCheckResponse {
  return deletionCheckResponse.parse(check);
}

/** What the mocked server knows; anything left out answers empty. */
export interface MockWorld {
  /** The signed-in user, or `null` for a visitor (`/api/me` answers 401). */
  readonly user: MockPerson | null;
  readonly workspaces?: readonly WorkspaceSummary[];
  readonly members?: readonly MemberSummary[];
  readonly invitations?: readonly InvitationSummary[];
  /** The invitation preview for `token`; `null` answers `404 invitation_not_found`. */
  readonly preview?: { readonly token: string; readonly body: InvitationPreviewResponse | null };
  readonly deletionCheck?: DeletionCheckResponse;
}

export function sendJson(route: Route, status: number, body: unknown): Promise<void> {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

function sendError(route: Route, status: number, code: ApiErrorCode): Promise<void> {
  return sendJson(route, status, ApiError.parse({ error: { code, message: 'Mocked answer.' } }));
}

/**
 * Answers the workspace API from `world`. Every other `/api/` request is answered 501 and listed in
 * the returned array, so a test can prove that nothing reached the real server (which would answer
 * 401 and end the session).
 */
export async function installWorld(page: Page, world: MockWorld): Promise<string[]> {
  const unmocked: string[] = [];
  const workspaces = world.workspaces ?? [];

  // Registered first, so it has the lowest priority: only requests no other route took reach it.
  await page.route('**/api/**', (route) => {
    const { pathname } = new URL(route.request().url());
    unmocked.push(`${route.request().method()} ${pathname}`);
    return sendError(route, 501, 'internal_error');
  });

  await page.route('**/api/me', (route) => {
    if (!world.user) return sendError(route, 401, 'unauthenticated');
    return sendJson(
      route,
      200,
      meResponse.parse({
        user: {
          id: world.user.id,
          email: world.user.email,
          displayName: world.user.displayName,
          emailVerified: true,
        },
        sessionExpiresAt: FAR_FUTURE,
      }),
    );
  });
  await page.route('**/api/me/deletion-check', (route) =>
    sendJson(
      route,
      200,
      world.deletionCheck ?? mockDeletionCheck({ blocking: [], deletedWithAccount: [] }),
    ),
  );
  await page.route('**/api/workspaces', (route) =>
    route.request().method() === 'GET'
      ? sendJson(route, 200, workspaceListResponse.parse({ workspaces }))
      : route.fallback(),
  );
  await page.route('**/api/workspaces/*', (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const id = new URL(route.request().url()).pathname.split('/').at(-1);
    const workspace = workspaces.find((item) => item.id === id);
    return workspace
      ? sendJson(route, 200, workspaceResponse.parse({ workspace }))
      : sendError(route, 404, 'workspace_not_found');
  });
  await page.route('**/api/workspaces/*/members', (route) =>
    route.request().method() === 'GET'
      ? sendJson(route, 200, memberListResponse.parse({ members: world.members ?? [] }))
      : route.fallback(),
  );
  await page.route('**/api/workspaces/*/invitations', (route) =>
    route.request().method() === 'GET'
      ? sendJson(route, 200, invitationListResponse.parse({ invitations: world.invitations ?? [] }))
      : route.fallback(),
  );
  // A predicate, not a glob: the list is requested with a query string.
  await page.route(
    (url) => /^\/api\/workspaces\/[^/]+\/presentations$/.test(url.pathname),
    (route) =>
      route.request().method() === 'GET'
        ? sendJson(
            route,
            200,
            presentationListResponse.parse({ presentations: [], nextCursor: null }),
          )
        : route.fallback(),
  );
  await page.route(
    (url) =>
      /^\/api\/workspaces\/[^/]+\/sessions$/.test(url.pathname) && url.search === '?status=active',
    (route) =>
      route.request().method() === 'GET'
        ? sendJson(route, 200, sessionListResponse.parse({ sessions: [] }))
        : route.fallback(),
  );
  await page.route('**/api/invitations/*', (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const token = new URL(route.request().url()).pathname.split('/').at(-1);
    const { preview } = world;
    return preview?.token === token && preview.body
      ? sendJson(route, 200, invitationPreviewResponse.parse(preview.body))
      : sendError(route, 404, 'invitation_not_found');
  });
  await page.route('**/api/invitations/decline', (route) =>
    route.request().method() === 'POST' ? route.fulfill({ status: 204 }) : route.fallback(),
  );
  return unmocked;
}
