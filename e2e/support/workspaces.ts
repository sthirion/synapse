import { randomBytes } from 'node:crypto';
import { expect, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import {
  acceptInvitationResponse,
  workspaceListResponse,
  workspaceResponse,
  type AssignableRole,
} from '@synapse/shared';
import { createSignedInHost, newHostIdentity, type Host } from '../helpers/host';
import { waitForMailLink } from '../helpers/outbox';

/** The request methods that change something on the server. */
export const WRITE_METHODS: ReadonlySet<string> = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

/** A signed-in browser context's API access: its request context and the origin the server expects. */
export interface ApiActor {
  readonly request: APIRequestContext;
  readonly baseURL: string;
}

export interface WorkspaceRef {
  readonly id: string;
  readonly name: string;
}

/** What `addMember` needs: the owner's API access, the workspace and the suite's helpers. */
export interface WorkspaceOwner {
  readonly api: ApiActor;
  readonly workspace: WorkspaceRef;
  /** Any request context for the dev outbox (the test's `request` fixture). */
  readonly outbox: APIRequestContext;
  /** The `newClientContext` fixture: a browser context with its own random client IP. */
  readonly newClientContext: () => Promise<BrowserContext>;
}

/** A host who joined a workspace: the identity and the signed-in context and page. */
export interface Member extends Host {
  readonly context: BrowserContext;
  readonly page: Page;
}

/** A helper call that got an unexpected status: the message names the route, the status and the error code. */
export class ApiCallError extends Error {
  readonly route: string;
  readonly status: number;
  readonly code: string;

  constructor(method: string, route: string, status: number, code: string) {
    super(`${method} ${route} answered ${status} with error code "${code}".`);
    this.name = 'ApiCallError';
    this.route = route;
    this.status = status;
    this.code = code;
  }
}

/** The API access of the host signed in on `page`'s context. */
export function apiActorOf(page: Page, baseURL: string | undefined): ApiActor {
  if (!baseURL) throw new Error('The project has no baseURL.');
  return { request: page.request, baseURL };
}

/** Matches `/w/<uuid>` at the end of a URL. */
export const WORKSPACE_HOME_URL = /\/w\/[0-9a-f-]{36}$/;

/** The workspace id of the current `/w/<id>...` URL. */
export function workspaceIdOf(page: Page): string {
  const id = /\/w\/([0-9a-f-]{36})/.exec(new URL(page.url()).pathname)?.[1];
  if (!id) throw new Error('The page is not on a workspace URL.');
  return id;
}

/** Opens the header's switcher, checks the role it shows for the current workspace and closes it. */
export async function expectRoleInSwitcher(
  page: Page,
  workspaceName: string,
  role: string,
): Promise<void> {
  const banner = page.getByRole('banner');
  const button = banner.getByRole('button', { name: workspaceName, exact: true });
  await button.click();
  await expect(banner.getByRole('listitem').filter({ hasText: workspaceName })).toContainText(role);
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
}

/** A workspace name with a random marker, so no test finds another test's workspace by name. */
export function uniqueWorkspaceName(prefix = 'Team'): string {
  return `${prefix} ${randomBytes(4).toString('hex')}`;
}

/** A 43-character token that was never issued (32 random bytes, base64url). */
export function neverIssuedToken(): string {
  return randomBytes(32).toString('base64url');
}

/** A `multipart/form-data` body for `callApi`; any other body is sent as JSON. */
export class MultipartBody {
  constructor(
    readonly parts: Readonly<
      Record<string, { readonly name: string; readonly mimeType: string; readonly buffer: Buffer }>
    >,
  ) {}
}

function bodyOptions(body: unknown) {
  if (body === undefined) return {};
  return body instanceof MultipartBody ? { multipart: { ...body.parts } } : { data: body };
}

/** One API call as `actor`; a status outside 2xx throws `ApiCallError`. A `204` gives `undefined`. */
export async function callApi(
  actor: ApiActor,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  route: string,
  body?: unknown,
  headers: Readonly<Record<string, string>> = {},
): Promise<unknown> {
  const response = await actor.request.fetch(route, {
    method,
    headers: { ...headers, Origin: actor.baseURL },
    ...bodyOptions(body),
  });
  const parsed: unknown = await response.json().catch(() => undefined);
  if (!response.ok()) {
    const code = (parsed as { error?: { code?: unknown } } | undefined)?.error?.code;
    throw new ApiCallError(method, route, response.status(), typeof code === 'string' ? code : '-');
  }
  return parsed;
}

/** `POST /api/workspaces`: the signed-in actor creates an organization workspace and owns it. */
export async function createWorkspace(
  owner: ApiActor,
  name: string = uniqueWorkspaceName(),
): Promise<WorkspaceRef> {
  const { workspace } = workspaceResponse.parse(
    await callApi(owner, 'POST', '/api/workspaces', { name }),
  );
  return { id: workspace.id, name: workspace.name };
}

/** A new host, signed in on `page`, with a new organization workspace. */
export async function ownerWithWorkspace(
  page: Page,
  request: APIRequestContext,
  baseURL: string | undefined,
): Promise<{ readonly api: ApiActor; readonly workspace: WorkspaceRef }> {
  await createSignedInHost(page, request);
  const api = apiActorOf(page, baseURL);
  return { api, workspace: await createWorkspace(api) };
}

/** `POST /api/workspaces/:id/invitations` as the owner or an admin. Sends one `workspace-invitation` mail. */
export async function inviteByApi(
  owner: ApiActor,
  workspaceId: string,
  email: string,
  role: AssignableRole,
): Promise<void> {
  await callApi(owner, 'POST', `/api/workspaces/${workspaceId}/invitations`, { email, role });
}

/** The id of the actor's personal workspace. */
export async function personalWorkspaceId(actor: ApiActor): Promise<string> {
  const { workspaces } = workspaceListResponse.parse(
    await callApi(actor, 'GET', '/api/workspaces'),
  );
  const personal = workspaces.find((workspace) => workspace.kind === 'personal');
  if (!personal) throw new Error('The workspace list has no personal workspace.');
  return personal.id;
}

/**
 * Adds a new member with `role`: the owner invites a fresh address by API, the new host signs up in
 * a browser context of its own (own client IP), opens the verification link and accepts the
 * invitation. Sends 2 mails (`workspace-invitation`, then `verify-email`), each read at once.
 * The invitation goes first, so a refused invitation fails before any account is created.
 */
export async function addMember(owner: WorkspaceOwner, role: AssignableRole): Promise<Member> {
  const identity = newHostIdentity();
  await inviteByApi(owner.api, owner.workspace.id, identity.email, role);
  const invitationLink = await waitForMailLink(
    owner.outbox,
    identity.email,
    'workspace-invitation',
  );
  const token = new URL(invitationLink).pathname.split('/').at(-1) ?? '';

  const context = await owner.newClientContext();
  const page = await context.newPage();
  await createSignedInHost(page, owner.outbox, identity);
  acceptInvitationResponse.parse(
    await callApi(
      { request: context.request, baseURL: owner.api.baseURL },
      'POST',
      '/api/invitations/accept',
      { token },
    ),
  );
  return { ...identity, context, page };
}
