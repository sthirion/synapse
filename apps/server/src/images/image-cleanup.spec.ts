import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  librarySnapshot,
  seedPresentation,
} from '../presentations/presentation-http-test-support.js';
import { logEntries } from '../test-support.js';
import { createImageCleanupJob, type ImageCleanupJob } from './image-cleanup-job.js';
import { createImageRepository } from './image-repository.js';
import { createImageStore } from './image-store.js';
import {
  DAY,
  HOUR,
  created,
  createImageWorld,
  newLibrary,
  pngOf,
  type ImageWorld,
} from './image-spec-support.js';

let iw: ImageWorld;
let job: ImageCleanupJob;
/** The clock of the job; far enough ahead that files written by the test count as old. */
const clock = { now: 0 };
let claims: (workspaceId: string, imageIds: readonly string[]) => ReadonlySet<string> = () =>
  new Set();
let color = 100;

beforeAll(async () => {
  iw = await createImageWorld({ limiter: false });
  // Registered on the registry given to createApp: the job below is built on the same instance.
  iw.registry.registerImageReferenceProvider({
    name: 'sessions',
    claimedImageIds: (workspaceId, imageIds) => claims(workspaceId, imageIds),
  });
  job = createImageCleanupJob({
    repository: createImageRepository(iw.w.h.db),
    store: iw.store,
    registry: iw.registry,
    logger: iw.w.h.logger,
    now: () => clock.now,
  });
}, 120_000);

afterAll(() => iw.dispose());

beforeEach(() => {
  clock.now = Date.now() + 3 * DAY;
  claims = () => new Set();
  iw.store.reset();
});

/** A new workspace and a helper that stores one new image in it, aged as given. */
async function workspaceWithImages() {
  const lib = await newLibrary(iw.w);
  const add = async (ageMs: number): Promise<string> => {
    color += 1;
    const image = await created(await iw.uploadFile('editor', await pngOf(color), lib.id));
    iw.w.h.sqlite
      .prepare('UPDATE images SET created_at = ? WHERE id = ?')
      .run(clock.now - ageMs, image.id);
    return image.id;
  };
  return { lib, add };
}

const rowIds = (workspaceId: string): string[] =>
  iw
    .rowsOf(workspaceId)
    .map((row) => row.id)
    .sort();
const fileIds = (workspaceId: string): string[] =>
  iw
    .filesOf(workspaceId)
    .map((name) => name.replace(/\.webp$/, ''))
    .sort();
const folderOf = (workspaceId: string): string => path.join(iw.dataDir, 'images', workspaceId);
const setMtime = (file: string, ageMs: number): void => {
  const at = new Date(clock.now - ageMs);
  utimesSync(file, at, at);
};

describe('image cleanup of orphans (AC-12, AC-13)', () => {
  it('keeps an image used by a slide of an archived presentation, a 23-hour-old image and an image claimed by a provider', async () => {
    // Given
    const { lib, add } = await workspaceWithImages();
    const used = await add(3 * DAY);
    const young = await add(23 * HOUR);
    const claimed = await add(3 * DAY);
    const presentation = seedPresentation(lib, {
      title: 'Archived',
      archivedAt: 1_700_000_000_000,
    });
    iw.w.h.sqlite
      .prepare('UPDATE slides SET image_id = ? WHERE presentation_id = ?')
      .run(used, presentation);
    claims = (_workspaceId, ids) => new Set(ids.filter((id) => id === claimed));

    // When
    await job.runOnce();

    // Then
    expect(rowIds(lib.id)).toEqual([used, young, claimed].sort());
    expect(fileIds(lib.id)).toEqual([used, young, claimed].sort());
  });

  it('deletes the row and then the file of an image unused for exactly 24 hours and changes no presentation or slide', async () => {
    // Given
    const { lib, add } = await workspaceWithImages();
    const orphan = await add(DAY);
    seedPresentation(lib, { title: 'Untouched', slides: 2 });
    const before = librarySnapshot(lib);

    // When
    const summary = await job.runOnce();

    // Then
    expect(rowIds(lib.id)).not.toContain(orphan);
    expect(fileIds(lib.id)).not.toContain(orphan);
    expect(librarySnapshot(lib)).toBe(before);
    expect(summary?.rowsDeleted).toBeGreaterThanOrEqual(1);
    const entry = logEntries(iw.w.h, 'image_cleanup_finished').at(-1) ?? {};
    expect(Object.keys(entry).sort()).toEqual(
      [
        'durationMs',
        'filesDeleted',
        'foldersDeleted',
        'level',
        'msg',
        'rowsDeleted',
        'time',
      ].sort(),
    );
  });

  it('keeps an image claimed through the provider registered on the createApp registry although no slide uses it', async () => {
    // Given
    const { lib, add } = await workspaceWithImages();
    const claimed = await add(5 * DAY);
    claims = (workspaceId, ids) => (workspaceId === lib.id ? new Set(ids) : new Set());

    // When
    await job.runOnce();

    // Then
    expect(rowIds(lib.id)).toEqual([claimed]);
  });

  it('deletes nothing and logs one image_cleanup_failed with the provider name only when a provider throws', async () => {
    // Given
    const { lib, add } = await workspaceWithImages();
    const orphan = await add(5 * DAY);
    claims = () => {
      throw new Error('provider detail secret-provider-detail');
    };
    const before = logEntries(iw.w.h, 'image_cleanup_failed').length;

    // When
    const summary = await job.runOnce();

    // Then
    expect(summary).toBeUndefined();
    expect(rowIds(lib.id)).toEqual([orphan]);
    expect(fileIds(lib.id)).toEqual([orphan]);
    const entries = logEntries(iw.w.h, 'image_cleanup_failed');
    expect(entries).toHaveLength(before + 1);
    expect(entries.at(-1)).toMatchObject({ level: 'error', name: 'sessions' });
    expect(Object.keys(entries.at(-1) ?? {}).sort()).toEqual(['level', 'msg', 'name', 'time']);
    expect(iw.w.h.lines.join('\n')).not.toContain('secret-provider-detail');
  });

  it('logs one warn with the ids for a file that cannot be deleted, goes on, and removes the stray file in the next run', async () => {
    // Given
    const { lib, add } = await workspaceWithImages();
    const stuck = await add(3 * DAY);
    const other = await add(3 * DAY);
    setMtime(path.join(folderOf(lib.id), `${stuck}.webp`), HOUR);
    const real = createImageStore(iw.dataDir);
    iw.store.useRemove((workspaceId, imageId) =>
      imageId === stuck
        ? Promise.reject(new Error('EBUSY secret-fs-detail'))
        : real.remove(workspaceId, imageId),
    );

    // When
    await job.runOnce();

    // Then
    expect(rowIds(lib.id)).toEqual([]);
    expect(fileIds(lib.id)).toEqual([stuck]);
    const warns = logEntries(iw.w.h, 'image_file_delete_failed').filter(
      (entry) => entry['imageId'] === stuck,
    );
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatchObject({ level: 'warn', workspaceId: lib.id, imageId: stuck });
    expect(iw.w.h.lines.join('\n')).not.toContain('secret-fs-detail');
    expect(existsSync(path.join(folderOf(lib.id), `${other}.webp`))).toBe(false);

    // When the stray file has grown 24 hours old
    iw.store.reset();
    clock.now += DAY;
    await job.runOnce();

    // Then
    expect(fileIds(lib.id)).toEqual([]);
  });
});

describe('image cleanup of stray files and folders (AC-14)', () => {
  it('deletes a stray <uuid>.webp and <uuid>.tmp 24 hours old and keeps younger ones', async () => {
    // Given
    const { lib, add } = await workspaceWithImages();
    const rowImage = await add(HOUR);
    const folder = folderOf(lib.id);
    const names = {
      oldWebp: `${randomUUID()}.webp`,
      oldTmp: `${randomUUID()}.tmp`,
      youngWebp: `${randomUUID()}.webp`,
      youngTmp: `${randomUUID()}.tmp`,
    };
    for (const name of Object.values(names)) writeFileSync(path.join(folder, name), 'stray');
    setMtime(path.join(folder, names.oldWebp), DAY);
    setMtime(path.join(folder, names.oldTmp), DAY + HOUR);
    setMtime(path.join(folder, names.youngWebp), HOUR);
    setMtime(path.join(folder, names.youngTmp), 2 * HOUR);

    // When
    await job.runOnce();

    // Then
    expect(iw.filesOf(lib.id)).toEqual(
      [names.youngTmp, names.youngWebp, `${rowImage}.webp`].sort(),
    );
  });

  it('removes the folder of a workspace that no longer exists with its contents', async () => {
    // Given
    const ghost = path.join(iw.dataDir, 'images', randomUUID());
    mkdirSync(ghost, { recursive: true });
    writeFileSync(path.join(ghost, `${randomUUID()}.webp`), 'bytes');

    // When
    const summary = await job.runOnce();

    // Then
    expect(existsSync(ghost)).toBe(false);
    expect(summary?.foldersDeleted).toBeGreaterThanOrEqual(1);
  });

  it('leaves foreign names and symbolic links untouched and never follows them', async () => {
    // Given
    const { lib, add } = await workspaceWithImages();
    await add(HOUR);
    const folder = folderOf(lib.id);
    const outside = path.join(iw.dataDir, 'outside-target');
    mkdirSync(outside, { recursive: true });
    const sentinel = path.join(outside, `${randomUUID()}.webp`);
    writeFileSync(sentinel, 'must survive');
    writeFileSync(path.join(folder, 'notes.txt'), 'notes');
    mkdirSync(path.join(folder, 'backup'));
    const rootLink = path.join(iw.dataDir, 'images', randomUUID());
    const folderLink = path.join(folder, `${randomUUID()}.webp`);
    makeLink(outside, rootLink);
    makeLink(outside, folderLink);
    setMtime(path.join(folder, 'notes.txt'), 5 * DAY);

    // When
    await job.runOnce();

    // Then
    expect(existsSync(path.join(folder, 'notes.txt'))).toBe(true);
    expect(existsSync(path.join(folder, 'backup'))).toBe(true);
    for (const link of [rootLink, folderLink]) expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(sentinel, 'utf8')).toBe('must survive');
  });
});

describe('image cleanup job (AC-15)', () => {
  it('exposes runOnce with an injectable clock and skips a run while another is running', async () => {
    // When
    const [first, second] = await Promise.all([job.runOnce(), job.runOnce()]);

    // Then
    expect([first === undefined, second === undefined].sort()).toEqual([false, true]);
  });
});

/** A directory link; a junction on Windows needs no administrator rights. Fails loudly. */
function makeLink(target: string, link: string): void {
  symlinkSync(target, link, 'junction');
}
