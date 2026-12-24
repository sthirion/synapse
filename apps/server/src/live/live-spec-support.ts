import { codeLookupResponse, joinSessionResponse, sessionResponse } from '@synapse/shared';
import { expect } from 'vitest';
import {
  call,
  seedPresentation,
  type CallOptions,
  type Library,
  type Who,
  type World,
} from '../presentations/presentation-http-test-support.js';
import {
  TEST_ORIGIN,
  TEST_PASSWORD,
  createAuthHarness,
  sessionCookiePair,
  type AuthHarness,
  type AuthHarnessOptions,
} from '../test-support.js';

/** Shared by the live session integration specs only (excluded from the build). */
export const HOST_NAME = 'Zq Hostname';

/**
 * The real app with one verified user, as the owner of a personal workspace. Unlike
 * `createLibraryWorld` it keeps the caller's clock, cap and limit options.
 */
export async function createHost(options: AuthHarnessOptions = {}): Promise<Library> {
  const h = createAuthHarness(options);
  const email = 'zq.host@example.com';
  const cookie = sessionCookiePair(await h.createVerifiedUser(email, TEST_PASSWORD, HOST_NAME));
  const id = h.queryAll<{ id: string }>('SELECT id FROM users WHERE email = ?', email)[0]?.id;
  const workspaceId = h.queryAll<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_user_id = ? AND kind = 'personal'",
    id,
  )[0]?.id;
  if (!cookie || !id || !workspaceId) throw new Error('host setup failed');
  // Only `owner` exists here.
  const people = { owner: { email, name: HOST_NAME, cookie, id } } as World['people'];
  return {
    w: { h, people },
    id: workspaceId,
    base: `/api/workspaces/${workspaceId}/presentations`,
    idOf: String,
  };
}

/** A call under `/api/workspaces/:workspaceId`; a `POST` sends `{}` unless a body is given. */
export const hostCall = (
  lib: Library,
  who: Who | null,
  method: string,
  suffix: string,
  options: CallOptions = {},
): Promise<Response> =>
  call(lib.w, who, method, `/api/workspaces/${lib.id}${suffix}`, {
    ...(method === 'POST' && !('body' in options) ? { body: {} } : {}),
    ...options,
  });

export const startCall = (
  lib: Library,
  who: Who | null,
  presentationId: string,
  options: CallOptions = {},
): Promise<Response> =>
  hostCall(lib, who, 'POST', `/presentations/${presentationId}/sessions`, options);

export interface Started {
  id: string;
  code: string;
  presentationId: string;
}

/** Seeds a ready presentation and starts it through the API. */
export async function startSession(
  lib: Library,
  who: Who = 'owner',
  title = 'Team quiz',
): Promise<Started> {
  const presentationId = seedPresentation(lib, { title });
  const response = await startCall(lib, who, presentationId);
  expect(response.status).toBe(201);
  const { session } = sessionResponse.parse(await response.json());
  return { id: session.id, code: session.joinCode ?? '', presentationId };
}

export interface PublicOptions {
  cookie?: string;
  ip?: string;
  /** `null` sends no Origin header. */
  origin?: string | null;
  headers?: Record<string, string>;
}

function publicHeaders({ cookie, ip, headers }: PublicOptions): Record<string, string> {
  return {
    ...headers,
    ...(cookie ? { Cookie: cookie } : {}),
    ...(ip ? { 'X-Forwarded-For': ip } : {}),
  };
}

export const lookup = (
  h: AuthHarness,
  code: string,
  options: PublicOptions = {},
): Promise<Response> =>
  h.send(`/api/live/codes/${encodeURIComponent(code)}`, { headers: publicHeaders(options) });

const publicPost = (
  h: AuthHarness,
  path: string,
  body: unknown,
  options: PublicOptions,
): Promise<Response> =>
  h.post(path, body, {
    origin: options.origin === undefined ? TEST_ORIGIN : options.origin,
    headers: publicHeaders(options),
  });

export const join = (
  h: AuthHarness,
  code: string,
  nickname: string,
  options: PublicOptions = {},
): Promise<Response> => publicPost(h, '/api/live/join', { code, nickname }, options);

export const joinRaw = (
  h: AuthHarness,
  body: unknown,
  options: PublicOptions = {},
): Promise<Response> => publicPost(h, '/api/live/join', body, options);

export const exchange = (
  h: AuthHarness,
  token: string,
  options: PublicOptions = {},
): Promise<Response> => publicPost(h, '/api/live/display', { token }, options);

export const cookiePairOf = (response: Response): string =>
  response.headers.getSetCookie()[0]?.split(';')[0] ?? '';

export interface Joined {
  id: string;
  cookie: string;
}

/** Joins through the API and returns the participant id and the browser's cookie. */
export async function joined(h: AuthHarness, code: string, nickname: string): Promise<Joined> {
  const response = await join(h, code, nickname);
  expect(response.status).toBe(201);
  const body = joinSessionResponse.parse(await response.json());
  return { id: body.participant.id, cookie: cookiePairOf(response) };
}

export async function lookupBody(response: Response) {
  expect(response.status).toBe(200);
  return codeLookupResponse.parse(await response.json());
}

export async function displayToken(
  lib: Library,
  sessionId: string,
  who: Who = 'owner',
): Promise<string> {
  const response = await hostCall(lib, who, 'POST', `/sessions/${sessionId}/display-link`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { url: string }).url.slice('/display/'.length);
}

export interface SessionDbRow {
  id: string;
  workspace_id: string;
  presentation_id: string | null;
  host_user_id: string | null;
  mode: string;
  status: string;
  join_code: string | null;
  title: string;
  content_snapshot: string;
  state: string;
  display_token_hash: string | null;
  started_at: number;
  ended_at: number | null;
  ended_reason: string | null;
}

export const sessionRow = (lib: Library, id: string): SessionDbRow | undefined =>
  lib.w.h.queryAll<SessionDbRow>('SELECT * FROM sessions WHERE id = ?', id)[0];

/** Every row the live routes can write, to prove that a refused request changed nothing. */
export const liveRows = (lib: Library): string =>
  JSON.stringify(
    ['sessions', 'session_images', 'participants'].map((table) =>
      lib.w.h.queryAll(`SELECT * FROM ${table} ORDER BY 1, 2`),
    ),
  );

/** No route locks joining or removes a participant before #36, so the specs write the rows. */
export function lockJoining(lib: Library, sessionId: string): void {
  lib.w.h.sqlite
    .prepare(
      "UPDATE sessions SET state = json_set(state, '$.joinLocked', json('true')) WHERE id = ?",
    )
    .run(sessionId);
}

export function setParticipantStatus(
  lib: Library,
  participantId: string,
  status: 'active' | 'removed',
): void {
  lib.w.h.sqlite
    .prepare('UPDATE participants SET status = ? WHERE id = ?')
    .run(status, participantId);
}

/** Makes every insert into a table fail with a database message that must not leak. */
export function failInserts(lib: Library, table: string): () => void {
  lib.w.h.sqlite.exec(
    `CREATE TRIGGER zq_fail BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'zq-database-text'); END`,
  );
  return () => lib.w.h.sqlite.exec('DROP TRIGGER zq_fail');
}
