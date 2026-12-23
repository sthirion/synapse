import { randomUUID } from 'node:crypto';
import { workspaceResponse } from '@synapse/shared';
import { expect } from 'vitest';
import {
  TEST_ORIGIN,
  TEST_PASSWORD,
  createAuthHarness,
  logEntries,
  sessionCookiePair,
  type AuthHarness,
  type AuthHarnessOptions,
} from '../test-support.js';
import { toTitleSearch } from './presentation-text.js';

/** Shared by the presentation library integration specs only (excluded from the build). */
export type Who = 'owner' | 'admin' | 'editor' | 'viewer' | 'outsider';

export interface Person {
  email: string;
  name: string;
  cookie: string;
  id: string;
}

export interface World {
  h: AuthHarness;
  people: Record<Who, Person>;
}

/** A workspace whose library a test works on. */
export interface Library {
  w: World;
  id: string;
  base: string;
  /** Presentation ids that sort by `n` and never collide with another library's. */
  idOf: (n: number) => string;
}

const PEOPLE: Record<Who, { email: string; name: string }> = {
  owner: { email: 'olive.owner@example.com', name: 'Olive Owner' },
  admin: { email: 'zoe.admin@example.com', name: 'Zoe Admin' },
  editor: { email: 'adam.editor@example.com', name: 'Adam Editor' },
  viewer: { email: 'bella.viewer@example.com', name: 'Bella Viewer' },
  outsider: { email: 'oscar.outsider@example.com', name: 'Oscar Outsider' },
};

export const FOREIGN_ORIGIN = 'http://evil.example';
export const UNKNOWN_ID = '20000000-0000-4000-8000-0000000000ff';
const MEMBERSHIP_AT = 1_700_000_000_000;

/**
 * The real app on an in-memory database with one verified user per role. Users are created once
 * (sign-up hashing is slow). The injected clock advances one second per use, so every write gets a
 * strictly newer `updatedAt`.
 */
export async function createLibraryWorld(options: AuthHarnessOptions = {}): Promise<World> {
  let clock = Date.now();
  const h = createAuthHarness({ ...options, now: () => (clock += 1000) });
  const people = {} as Record<Who, Person>;
  for (const [who, { email, name }] of Object.entries(PEOPLE) as [Who, (typeof PEOPLE)[Who]][]) {
    const cookie = sessionCookiePair(await h.createVerifiedUser(email, TEST_PASSWORD, name)) ?? '';
    const id = h.queryAll<{ id: string }>('SELECT id FROM users WHERE email = ?', email)[0]?.id;
    if (!cookie || !id) throw new Error('world setup failed');
    people[who] = { email, name, cookie, id };
  }
  return { h, people };
}

let counter = 0;

/** An organization workspace owned by `owner` with one admin, one editor and one viewer. */
export async function newLibrary(w: World): Promise<Library> {
  counter += 1;
  const created = await call(w, 'owner', 'POST', '/api/workspaces', {
    body: { name: `Library Team ${counter}` },
  });
  expect(created.status).toBe(201);
  const id = workspaceResponse.parse(await created.json()).workspace.id;
  const insert = w.h.sqlite.prepare(
    'INSERT INTO memberships (workspace_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  );
  insert.run(id, w.people.admin.id, 'admin', MEMBERSHIP_AT + 1, MEMBERSHIP_AT);
  insert.run(id, w.people.editor.id, 'editor', MEMBERSHIP_AT + 2, MEMBERSHIP_AT);
  insert.run(id, w.people.viewer.id, 'viewer', MEMBERSHIP_AT + 3, MEMBERSHIP_AT);
  return { w, id, base: `/api/workspaces/${id}/presentations`, idOf: idMaker() };
}

/** The personal workspace of a person (the owner by default). */
export function personalLibrary(w: World, who: Who = 'owner'): Library {
  const id = w.h.queryAll<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_user_id = ? AND kind = 'personal'",
    w.people[who].id,
  )[0]?.id;
  if (!id) throw new Error('no personal workspace');
  return { w, id, base: `/api/workspaces/${id}/presentations`, idOf: idMaker() };
}

export interface CallOptions {
  /** Sent as JSON, or as is when it is a string. */
  body?: unknown;
  contentType?: string;
  headers?: Record<string, string>;
  /** `null` sends no Origin header. */
  origin?: string | null;
}

export function call(
  w: World,
  who: Who | null,
  method: string,
  path: string,
  options: CallOptions = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.origin !== null) headers['Origin'] = options.origin ?? TEST_ORIGIN;
  if (who) headers['Cookie'] = w.people[who].cookie;
  const { body } = options;
  if (body !== undefined) headers['Content-Type'] = options.contentType ?? 'application/json';
  return w.h.send(path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
}

/** A call under a library's `/presentations` path; `suffix` is for example `/<id>/archive`. */
export const callLibrary = (
  lib: Library,
  who: Who | null,
  method: string,
  suffix = '',
  options: CallOptions = {},
): Promise<Response> => call(lib.w, who, method, `${lib.base}${suffix}`, options);

export interface ErrorBody {
  code: string;
  message: string;
  details?: { path: string; message: string; meta?: Record<string, unknown> }[];
}

export const errorOf = async (response: Response): Promise<ErrorBody> =>
  ((await response.clone().json()) as { error: ErrorBody }).error;

export const ifMatch = (version: number | string): Record<string, string> => ({
  'If-Match': String(version),
});

let idNamespace = 0;

/** A presentation id maker: valid UUIDs that sort by `n`, unique to one library. */
function idMaker(): (n: number) => string {
  idNamespace += 1;
  const namespace = idNamespace.toString(16).padStart(4, '0');
  return (n) => `30000000-${namespace}-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

export interface SeedOptions {
  id?: string;
  title: string;
  titleSearch?: string;
  createdAt?: number;
  updatedAt?: number;
  archivedAt?: number | null;
  version?: number;
  /** Number of content slides to insert (default 1). */
  slides?: number;
  /** A user id, or `null` for a deleted editor. Defaults to the owner. */
  updatedBy?: string | null;
}

const SEED_AT = 1_700_000_000_000;

/** Inserts a presentation and its slides directly: fast seeding for list, search and limit tests. */
export function seedPresentation(lib: Library, options: SeedOptions): string {
  const { sqlite } = lib.w.h;
  const id = options.id ?? randomUUID();
  const owner = lib.w.people.owner.id;
  const updatedBy = options.updatedBy === undefined ? owner : options.updatedBy;
  sqlite
    .prepare(
      `INSERT INTO presentations (id, workspace_id, title, title_search, settings, version, created_by, updated_by, created_at, updated_at, archived_at)
       VALUES (?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      lib.id,
      options.title,
      options.titleSearch ?? toTitleSearch(options.title),
      options.version ?? 1,
      owner,
      updatedBy,
      options.createdAt ?? SEED_AT,
      options.updatedAt ?? SEED_AT,
      options.archivedAt ?? null,
    );
  const insertSlide = sqlite.prepare(
    `INSERT INTO slides (id, presentation_id, position, type, config, config_version, ready, notes, image_id, image_alt, image_decorative, created_at, updated_at)
     VALUES (?, ?, ?, 'content', ?, 1, 1, '', NULL, '', 0, ?, ?)`,
  );
  for (let position = 0; position < (options.slides ?? 1); position += 1) {
    insertSlide.run(
      randomUUID(),
      id,
      position,
      JSON.stringify({ title: `Slide ${position}`, body: '' }),
      SEED_AT,
      SEED_AT,
    );
  }
  return id;
}

/** Inserts many presentations in one transaction. */
export function seedMany(lib: Library, count: number, make: (index: number) => SeedOptions): void {
  lib.w.h.sqlite.transaction(() => {
    for (let index = 0; index < count; index += 1) seedPresentation(lib, make(index));
  })();
}

export interface PresentationRow {
  id: string;
  workspace_id: string;
  title: string;
  title_search: string;
  settings: string;
  version: number;
  created_by: string | null;
  updated_by: string | null;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
}

export interface SlideRow {
  id: string;
  presentation_id: string;
  position: number;
  type: string;
  config: string;
  config_version: number;
  ready: number;
  notes: string;
  image_id: string | null;
  image_alt: string;
  image_decorative: number;
  created_at: number;
  updated_at: number;
}

export const presentationRow = (lib: Library, id: string): PresentationRow | undefined =>
  lib.w.h.queryAll<PresentationRow>('SELECT * FROM presentations WHERE id = ?', id)[0];

export const slideRows = (lib: Library, presentationId: string): SlideRow[] =>
  lib.w.h.queryAll<SlideRow>(
    'SELECT * FROM slides WHERE presentation_id = ? ORDER BY position',
    presentationId,
  );

export const presentationCount = (lib: Library): number =>
  lib.w.h.queryAll<{ n: number }>(
    'SELECT COUNT(*) AS n FROM presentations WHERE workspace_id = ?',
    lib.id,
  )[0]?.n ?? Number.NaN;

/** Every presentation and slide row of a workspace, to prove that a refused request changed nothing. */
export const librarySnapshot = (lib: Library): string =>
  JSON.stringify({
    presentations: lib.w.h.queryAll(
      'SELECT * FROM presentations WHERE workspace_id = ? ORDER BY id',
      lib.id,
    ),
    slides: lib.w.h.queryAll(
      'SELECT s.* FROM slides s JOIN presentations p ON p.id = s.presentation_id WHERE p.workspace_id = ? ORDER BY s.id',
      lib.id,
    ),
  });

/** Creates a presentation through the API as `who` and returns its id. */
export async function createViaApi(
  lib: Library,
  title = 'Created quiz',
  who: Who = 'owner',
): Promise<string> {
  const response = await callLibrary(lib, who, 'POST', '', { body: { title } });
  expect(response.status).toBe(201);
  return ((await response.json()) as { presentation: { id: string } }).presentation.id;
}

export { logEntries };
