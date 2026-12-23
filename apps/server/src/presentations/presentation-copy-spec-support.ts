import { randomUUID } from 'node:crypto';
import {
  WORKSPACE_IMAGE_QUOTA_BYTES,
  copyPresentationResponse,
  presentationSummaryResponse,
} from '@synapse/shared';
import { expect } from 'vitest';
import {
  CountingCopyLimiter,
  created,
  pngOf,
  type ImageWorld,
} from '../images/image-spec-support.js';
import { createImageStore, type ImageStore } from '../images/image-store.js';
import {
  callLibrary,
  librarySnapshot,
  seedPresentation,
  slideRows,
  type CallOptions,
  type Library,
  type SlideRow,
  type Who,
} from './presentation-http-test-support.js';

/** Shared by the duplicate and copy integration specs only (excluded from the build). */
export const ARCHIVED_AT = 1_700_100_000_000;
export const QUOTA = WORKSPACE_IMAGE_QUOTA_BYTES;

export type Role = 'owner' | 'admin' | 'editor' | 'viewer';

/** A seeded presentation with real image files in its workspace. */
export interface Source {
  id: string;
  lib: Library;
  slideIds: string[];
  imageIds: string[];
}

export interface SourceOptions {
  title?: string;
  /** Number of slides (default 3). */
  slides?: number;
  /** Slides 0..n-1 get a distinct, really uploaded image (default 2). */
  images?: number;
  archived?: boolean;
  version?: number;
}

let imageCounter = 200;

/** Uploads a new, distinct image through the API and returns its id. */
export async function uploadImage(
  iw: ImageWorld,
  lib: Library,
  who: Who = 'owner',
): Promise<string> {
  imageCounter += 1;
  const response = await iw.uploadFile(who, await pngOf(imageCounter), lib.id);
  return (await created(response)).id;
}

/** A presentation with notes, settings, `ready` flags and images that exist as files. */
export async function seedSource(
  iw: ImageWorld,
  lib: Library,
  options: SourceOptions = {},
  uploader: Who = 'owner',
): Promise<Source> {
  const slides = options.slides ?? 3;
  const imageCount = options.images ?? 2;
  const id = seedPresentation(lib, {
    title: options.title ?? 'Quiz',
    slides,
    ...(options.version === undefined ? {} : { version: options.version }),
    ...(options.archived ? { archivedAt: ARCHIVED_AT } : {}),
  });
  const imageIds: string[] = [];
  for (let index = 0; index < imageCount; index += 1) {
    imageIds.push(await uploadImage(iw, lib, uploader));
  }
  const slideIds = slideRows(lib, id).map((row) => row.id);
  const update = lib.w.h.sqlite.prepare(
    'UPDATE slides SET image_id = ?, image_alt = ?, notes = ?, ready = ? WHERE id = ?',
  );
  slideIds.forEach((slideId, index) => {
    const imageId = imageIds[index] ?? null;
    update.run(
      imageId,
      imageId === null ? '' : `Alt ${index}`,
      `Notes ${index}`,
      index === slides - 1 ? 0 : 1,
      slideId,
    );
  });
  lib.w.h.sqlite
    .prepare('UPDATE presentations SET settings = ? WHERE id = ?')
    .run('{"theme":"night"}', id);
  return { id, lib, slideIds, imageIds };
}

/**
 * An image row in `toLib` with the same `sha256` as `imageId` of `fromLib` (a twin that a copy
 * reuses); with `withFile` its file exists too. Returns the id of the twin.
 */
export async function insertTwin(
  iw: ImageWorld,
  fromLib: Library,
  imageId: string,
  toLib: Library,
  withFile = false,
): Promise<string> {
  const row = iw.rowsOf(fromLib.id).find((candidate) => candidate.id === imageId);
  if (!row) throw new Error('the source image row is missing');
  const id = randomUUID();
  if (withFile) {
    const bytes = await createImageStore(iw.dataDir).read(fromLib.id, imageId);
    if (!bytes) throw new Error('the source image file is missing');
    await createImageStore(iw.dataDir).write(toLib.id, id, bytes);
  }
  iw.w.h.sqlite
    .prepare(
      'INSERT INTO images (id, workspace_id, sha256, width, height, bytes, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      id,
      toLib.id,
      row.sha256,
      row.width,
      row.height,
      row.bytes,
      iw.w.people.owner.id,
      iw.clock.now,
    );
  return id;
}

/** The summed `bytes` of the given image rows of a workspace. */
export const bytesOf = (iw: ImageWorld, lib: Library, imageIds: readonly string[]): number =>
  iw
    .rowsOf(lib.id)
    .filter((row) => imageIds.includes(row.id))
    .reduce((sum, row) => sum + row.bytes, 0);

/** The names of the fields of a log entry, without time, level and msg. */
export const fieldsOf = (entry: Record<string, unknown>): string[] =>
  Object.keys(entry)
    .filter((key) => !['time', 'level', 'msg'].includes(key))
    .sort();

export const duplicate = (
  lib: Library,
  who: Who | null,
  presentationId: string,
  options: CallOptions = {},
): Promise<Response> => callLibrary(lib, who, 'POST', `/${presentationId}/duplicate`, options);

export const copyTo = (
  lib: Library,
  who: Who | null,
  presentationId: string,
  targetWorkspaceId: string | undefined,
  options: CallOptions = {},
): Promise<Response> =>
  callLibrary(lib, who, 'POST', `/${presentationId}/copy`, {
    ...(targetWorkspaceId === undefined ? {} : { body: { targetWorkspaceId } }),
    ...options,
  });

/** Asserts a `201` and returns the summary parsed with the #26 schema. */
export async function duplicated(response: Response) {
  expect(response.status).toBe(201);
  return presentationSummaryResponse.parse(await response.json()).presentation;
}

/** Asserts a `201` and returns the body parsed with the #26 schema. */
export async function copied(response: Response) {
  expect(response.status).toBe(201);
  return copyPresentationResponse.parse(await response.json());
}

/** Sets a person's role in a workspace, or removes the membership with `null`. */
export function setRole(lib: Library, who: Who, role: Role | null): void {
  const { sqlite } = lib.w.h;
  const userId = lib.w.people[who].id;
  if (role === null) {
    sqlite
      .prepare('DELETE FROM memberships WHERE workspace_id = ? AND user_id = ?')
      .run(lib.id, userId);
    return;
  }
  sqlite
    .prepare('UPDATE memberships SET role = ? WHERE workspace_id = ? AND user_id = ?')
    .run(role, lib.id, userId);
}

/** Presentation, slide and image rows and image files of a workspace, to prove nothing changed. */
export const stateOf = (iw: ImageWorld, lib: Library): string =>
  JSON.stringify({ library: librarySnapshot(lib), images: iw.snapshot(lib.id) });

/** The stored columns of slides that a copy must carry over (ids and timestamps excluded). */
export const slideShape = (
  rows: readonly SlideRow[],
  mapImage: (imageId: string | null) => string | null = (imageId) => imageId,
) =>
  rows.map((row) => ({
    position: row.position,
    type: row.type,
    config: row.config,
    config_version: row.config_version,
    ready: row.ready,
    notes: row.notes,
    image_id: mapImage(row.image_id),
    image_alt: row.image_alt,
    image_decorative: row.image_decorative,
  }));

/** Every image row of the workspace has its file and no other file is there (no stray or temp file). */
export function expectFilesMatchRows(iw: ImageWorld, lib: Library): void {
  const wanted = iw
    .rowsOf(lib.id)
    .map((row) => `${row.id}.webp`)
    .sort();
  expect(iw.filesOf(lib.id)).toEqual(wanted);
}

export function limiterOf(iw: ImageWorld): CountingCopyLimiter {
  if (!iw.copyLimiter) throw new Error('a world with copyLimiter "on" is expected');
  return iw.copyLimiter;
}

/** Counts 30 requests of a person, so the next one is refused with `429`. */
export function exhaustLimiter(iw: ImageWorld, who: Who): void {
  const limiter = limiterOf(iw);
  for (let index = 0; index < 30; index += 1) limiter.count(iw.w.people[who].id);
}

export type CopyArgs = Parameters<ImageStore['copy']>;

export interface CopyHooks {
  /** Runs before the real copy of the n-th file (1-based). */
  before?: (call: number, args: CopyArgs) => void | Promise<void>;
  /** Runs after it, still inside `prepareCopy` (so before the write transaction). */
  after?: (call: number, args: CopyArgs, copied: boolean) => void | Promise<void>;
}

/** Wraps the store's `copy` with hooks and counts its calls. */
export function onCopy(iw: ImageWorld, hooks: CopyHooks = {}): { calls: () => number } {
  const real = createImageStore(iw.dataDir);
  let calls = 0;
  iw.store.useCopy(async (...args) => {
    calls += 1;
    const call = calls;
    await hooks.before?.(call, args);
    const copiedFile = await real.copy(...args);
    await hooks.after?.(call, args, copiedFile);
    return copiedFile;
  });
  return { calls: () => calls };
}

/** A gate that holds every `copy` of the store until `open()`; `entered()` counts the held ones. */
export function gateCopies(iw: ImageWorld): { open: () => void; entered: () => number } {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  let entered = 0;
  onCopy(iw, {
    before: async () => {
      entered += 1;
      await opened;
    },
  });
  return { open, entered: () => entered };
}
