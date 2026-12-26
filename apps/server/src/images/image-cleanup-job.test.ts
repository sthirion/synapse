import {
  existsSync,
  mkdirSync,
  readdirSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CLEANUP_FIRST_RUN_DELAY_MS,
  CLEANUP_INTERVAL_MS,
  createImageCleanupJob,
} from './image-cleanup-job.js';
import { ImageReferenceRegistry } from './image-references.js';
import { createImageStore, type ImageStore } from './image-store.js';
import {
  AT,
  DAY_MS,
  HOUR_MS,
  WS1,
  WS2,
  createImageFixture,
  imageIdOf,
  recordingLogger,
  sha256Of,
  useTempDirs,
} from './image-test-support.js';

const tempDir = useTempDirs();
const NOW = AT + 30 * DAY_MS;
const OLD = new Date(NOW - DAY_MS);
const YOUNG = new Date(NOW - DAY_MS + 1);
const MISSING_WORKSPACE = '00000000-0000-4000-8000-0000000000dd';

afterEach(() => {
  vi.useRealTimers();
});

function setup(options: { store?: (real: ImageStore) => ImageStore } = {}) {
  const f = createImageFixture();
  const dataDir = tempDir();
  const root = path.join(dataDir, 'images');
  const realStore = createImageStore(dataDir);
  const log = recordingLogger();
  const registry = new ImageReferenceRegistry();
  const job = createImageCleanupJob({
    repository: f.repository,
    store: options.store?.(realStore) ?? realStore,
    registry,
    logger: log.logger,
    now: () => NOW,
  });
  const fileOf = (workspaceId: string, imageId: string) =>
    path.join(root, workspaceId, `${imageId}.webp`);
  /** An image row and its file (the file as old as the row unless told otherwise). */
  const seed = async (n: number, createdAt: Date, workspaceId = WS1) => {
    await realStore.write(workspaceId, imageIdOf(n), Buffer.from(`img${n}`));
    utimesSync(fileOf(workspaceId, imageIdOf(n)), createdAt, createdAt);
    return f.addImage({
      id: imageIdOf(n),
      workspaceId,
      sha256: sha256Of(`img${n}`),
      createdAt,
    });
  };
  const exists = (workspaceId: string, imageId: string) => existsSync(fileOf(workspaceId, imageId));
  const rows = () => f.repository.listIds(WS1).sort();
  return { f, root, realStore, log, registry, job, seed, exists, rows, fileOf };
}

describe('image cleanup: orphaned images', () => {
  it('keeps images used by a slide of an active or archived presentation, young ones and claimed ones', async () => {
    const s = setup();
    for (const n of [1, 2, 3, 4]) await s.seed(n, n === 3 ? YOUNG : OLD);
    s.f.addSlideUsing(imageIdOf(1));
    s.f.addSlideUsing(imageIdOf(2), WS1, true);
    s.registry.registerImageReferenceProvider({
      name: 'sessions',
      claimedImageIds: (_workspace, ids) => new Set(ids.filter((id) => id === imageIdOf(4))),
    });

    await s.job.runOnce();

    expect(s.rows()).toEqual([1, 2, 3, 4].map(imageIdOf));
    expect([1, 2, 3, 4].map((n) => s.exists(WS1, imageIdOf(n)))).toEqual([true, true, true, true]);
  });

  it('deletes the row and the file of an unused image exactly 24 hours old', async () => {
    const s = setup();
    await s.seed(1, OLD);

    const summary = await s.job.runOnce();

    expect(s.rows()).toEqual([]);
    expect(s.exists(WS1, imageIdOf(1))).toBe(false);
    expect(summary).toMatchObject({ rowsDeleted: 1, filesDeleted: 1, foldersDeleted: 0 });
  });

  it('keeps an unused image one millisecond younger than 24 hours', async () => {
    const s = setup();
    await s.seed(1, YOUNG);

    await s.job.runOnce();

    expect(s.rows()).toEqual([imageIdOf(1)]);
  });

  it('never changes presentations or slides', async () => {
    const s = setup();
    await s.seed(1, OLD);
    await s.seed(2, OLD);
    s.f.addSlideUsing(imageIdOf(2));
    const dump = () => [
      s.f.sqlite.prepare('SELECT * FROM presentations ORDER BY id').all(),
      s.f.sqlite.prepare('SELECT * FROM slides ORDER BY id').all(),
    ];
    const before = dump();

    await s.job.runOnce();

    expect(dump()).toEqual(before);
  });

  it('honours a provider that claims an orphan, per workspace', async () => {
    const s = setup();
    await s.seed(1, OLD);
    await s.seed(2, OLD, WS2);
    const asked: string[] = [];
    s.registry.registerImageReferenceProvider({
      name: 'sessions',
      claimedImageIds: (workspaceId, ids) => {
        asked.push(workspaceId);
        return new Set(workspaceId === WS1 ? ids : []);
      },
    });

    await s.job.runOnce();

    expect(s.rows()).toEqual([imageIdOf(1)]);
    expect(s.f.repository.listIds(WS2)).toEqual([]);
    expect(asked.sort()).toEqual([WS1, WS2].sort());
  });

  it('deletes nothing and logs the provider name only when a provider throws', async () => {
    const s = setup();
    await s.seed(1, OLD);
    s.registry.registerImageReferenceProvider({
      name: 'sessions',
      claimedImageIds: () => {
        throw new Error('secret detail');
      },
    });

    const summary = await s.job.runOnce();

    expect(summary).toBeUndefined();
    expect(s.rows()).toEqual([imageIdOf(1)]);
    expect(s.exists(WS1, imageIdOf(1))).toBe(true);
    expect(s.log.entries('image_cleanup_failed')).toEqual([
      expect.objectContaining({ level: 'error', name: 'sessions' }),
    ]);
    expect(Object.keys(s.log.entries('image_cleanup_failed')[0] ?? {}).sort()).toEqual([
      'level',
      'msg',
      'name',
      'time',
    ]);
    expect(s.log.entries('image_cleanup_finished')).toEqual([]);
    expect(s.log.lines.join('')).not.toContain('secret');
  });

  it('deletes nothing in the whole run when a provider throws for the second workspace', async () => {
    const s = setup();
    await s.seed(1, OLD);
    await s.seed(2, OLD, WS2);
    let asked = 0;
    s.registry.registerImageReferenceProvider({
      name: 'sessions',
      claimedImageIds: () => {
        asked += 1;
        if (asked === 2) throw new Error('second workspace');
        return new Set();
      },
    });

    const summary = await s.job.runOnce();

    expect(summary).toBeUndefined();
    expect(asked).toBe(2);
    expect([s.rows(), s.f.repository.listIds(WS2)]).toEqual([[imageIdOf(1)], [imageIdOf(2)]]);
    expect([s.exists(WS1, imageIdOf(1)), s.exists(WS2, imageIdOf(2))]).toEqual([true, true]);
  });

  it('warns with the ids when a file cannot be deleted, goes on, and the next run removes it', async () => {
    let failFor: string | undefined = imageIdOf(1);
    const s = setup({
      store: (real) => ({
        ...real,
        remove: (workspaceId, imageId) =>
          imageId === failFor
            ? Promise.reject(new Error('eperm /secret/path'))
            : real.remove(workspaceId, imageId),
      }),
    });
    await s.seed(1, OLD);
    await s.seed(2, OLD);
    // A file written later than its row's grace limit is not yet a stray file either.
    utimesSync(s.fileOf(WS1, imageIdOf(1)), YOUNG, YOUNG);

    await s.job.runOnce();

    expect(s.rows()).toEqual([]);
    expect(s.exists(WS1, imageIdOf(1))).toBe(true);
    expect(s.exists(WS1, imageIdOf(2))).toBe(false);
    expect(s.log.entries('image_file_delete_failed')).toEqual([
      expect.objectContaining({ level: 'warn', workspaceId: WS1, imageId: imageIdOf(1) }),
    ]);
    expect(s.log.lines.join('')).not.toContain('secret');

    failFor = undefined;
    utimesSync(s.fileOf(WS1, imageIdOf(1)), OLD, OLD);
    await s.job.runOnce();

    expect(s.exists(WS1, imageIdOf(1))).toBe(false);
  });

  it('logs one info summary with counts only', async () => {
    const s = setup();
    await s.seed(1, OLD);

    await s.job.runOnce();

    const [entry, ...rest] = s.log.entries('image_cleanup_finished');
    expect(rest).toEqual([]);
    expect(Object.keys(entry ?? {}).sort()).toEqual(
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
    expect(entry).toMatchObject({
      level: 'info',
      rowsDeleted: 1,
      filesDeleted: 1,
      foldersDeleted: 0,
    });
  });

  it('measures the duration with the injected clock', async () => {
    const f = createImageFixture();
    const times = [NOW, NOW + 250];
    const log = recordingLogger();
    const job = createImageCleanupJob({
      repository: f.repository,
      store: createImageStore(tempDir()),
      registry: new ImageReferenceRegistry(),
      logger: log.logger,
      now: () => times.shift() ?? NOW + 250,
    });

    const summary = await job.runOnce();

    expect(summary?.durationMs).toBe(250);
  });

  it('logs an unexpected failure by error type and gives no summary', async () => {
    const s = setup({
      store: (real) => ({
        ...real,
        listWorkspaceFolders: () => Promise.reject(new TypeError('secret path /x')),
      }),
    });

    const summary = await s.job.runOnce();

    expect(summary).toBeUndefined();
    expect(s.log.entries('image_cleanup_failed')).toEqual([
      expect.objectContaining({ level: 'error', errorName: 'TypeError' }),
    ]);
    expect(s.log.lines.join('')).not.toContain('secret');
  });
});

describe('image cleanup: stray files and folders', () => {
  it('deletes an old <uuid>.webp and <uuid>.tmp without a row and keeps a younger one', async () => {
    const s = setup();
    const folder = path.join(s.root, WS1);
    mkdirSync(folder, { recursive: true });
    const put = (name: string, at: Date) => {
      writeFileSync(path.join(folder, name), 'x');
      utimesSync(path.join(folder, name), at, at);
    };
    put(`${imageIdOf(1)}.webp`, OLD);
    put(`${imageIdOf(2)}.tmp`, OLD);
    put(`${imageIdOf(3)}.webp`, YOUNG);
    put(`${imageIdOf(4)}.tmp`, YOUNG);

    const summary = await s.job.runOnce();

    expect(readdirSync(folder).sort()).toEqual([`${imageIdOf(3)}.webp`, `${imageIdOf(4)}.tmp`]);
    expect(summary?.filesDeleted).toBe(2);
  });

  it('keeps an old file whose row exists', async () => {
    const s = setup();
    await s.realStore.write(WS1, imageIdOf(1), Buffer.from('x'));
    utimesSync(s.fileOf(WS1, imageIdOf(1)), OLD, OLD);
    s.f.addImage({ id: imageIdOf(1), createdAt: YOUNG });

    await s.job.runOnce();

    expect(s.exists(WS1, imageIdOf(1))).toBe(true);
  });

  it('removes the folder and files of a workspace that no longer exists', async () => {
    const s = setup();
    await s.realStore.write(MISSING_WORKSPACE, imageIdOf(1), Buffer.from('x'));

    const summary = await s.job.runOnce();

    expect(existsSync(path.join(s.root, MISSING_WORKSPACE))).toBe(false);
    expect(summary?.foldersDeleted).toBe(1);
  });

  it('leaves foreign names alone: files and folders in the root and in a workspace folder', async () => {
    const s = setup();
    mkdirSync(path.join(s.root, WS1, 'inner'), { recursive: true });
    mkdirSync(path.join(s.root, 'backup'), { recursive: true });
    writeFileSync(path.join(s.root, 'notes.txt'), 'x');
    writeFileSync(path.join(s.root, WS1, 'notes.txt'), 'x');
    writeFileSync(path.join(s.root, WS1, `${imageIdOf(1)}.png`), 'x');
    for (const target of [
      path.join(s.root, 'notes.txt'),
      path.join(s.root, WS1, 'notes.txt'),
      path.join(s.root, WS1, `${imageIdOf(1)}.png`),
    ]) {
      utimesSync(target, OLD, OLD);
    }

    await s.job.runOnce();

    expect(readdirSync(s.root).sort()).toEqual(['backup', 'notes.txt', WS1].sort());
    expect(readdirSync(path.join(s.root, WS1)).sort()).toEqual(
      ['inner', 'notes.txt', `${imageIdOf(1)}.png`].sort(),
    );
  });

  it('neither follows nor deletes a symbolic link in the root or in a workspace folder', async () => {
    const s = setup();
    const outside = tempDir();
    writeFileSync(path.join(outside, `${imageIdOf(1)}.webp`), 'x');
    utimesSync(path.join(outside, `${imageIdOf(1)}.webp`), OLD, OLD);
    mkdirSync(path.join(s.root, WS1), { recursive: true });
    try {
      symlinkSync(outside, path.join(s.root, MISSING_WORKSPACE), 'junction');
      symlinkSync(outside, path.join(s.root, WS1, imageIdOf(2)), 'junction');
    } catch {
      return; // the platform does not allow links here
    }

    await s.job.runOnce();

    expect(existsSync(path.join(outside, `${imageIdOf(1)}.webp`))).toBe(true);
    expect(readdirSync(s.root).sort()).toEqual([MISSING_WORKSPACE, WS1].sort());
    expect(readdirSync(path.join(s.root, WS1))).toEqual([imageIdOf(2)]);
  });

  it('warns and goes on when a stray folder cannot be removed', async () => {
    const s = setup({
      store: (real) => ({
        ...real,
        removeFolder: () => Promise.reject(new Error('busy /secret/path')),
      }),
    });
    await s.realStore.write(MISSING_WORKSPACE, imageIdOf(1), Buffer.from('x'));

    const summary = await s.job.runOnce();

    expect(summary?.foldersDeleted).toBe(0);
    expect(s.log.entries('image_folder_delete_failed')).toEqual([
      expect.objectContaining({ level: 'warn', workspaceId: MISSING_WORKSPACE }),
    ]);
    expect(s.log.lines.join('')).not.toContain('secret');
  });

  it('warns and goes on when a stray file cannot be removed', async () => {
    const s = setup({
      store: (real) => ({
        ...real,
        removeStoredFile: () => Promise.reject(new Error('busy /secret/path')),
      }),
    });
    mkdirSync(path.join(s.root, WS1), { recursive: true });
    const stray = path.join(s.root, WS1, `${imageIdOf(1)}.tmp`);
    writeFileSync(stray, 'x');
    utimesSync(stray, OLD, OLD);

    const summary = await s.job.runOnce();

    expect(summary?.filesDeleted).toBe(0);
    expect(s.log.entries('image_file_delete_failed')).toEqual([
      expect.objectContaining({ level: 'warn', workspaceId: WS1 }),
    ]);
  });
});

/** A promise that settles when `open` is called; the test's latch inside a step. */
function latch() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

describe('image cleanup: lifecycle', () => {
  it('skips a run that is due while one is still going', async () => {
    const gate = latch();
    const s = setup({
      store: (real) => ({
        ...real,
        listWorkspaceFolders: async () => {
          await gate.opened;
          return real.listWorkspaceFolders();
        },
      }),
    });

    const first = s.job.runOnce();
    const second = await s.job.runOnce();
    gate.open();

    expect(second).toBeUndefined();
    expect(await first).toBeDefined();
    expect(await s.job.runOnce()).toBeDefined();
  });

  it('starts no run after stop', async () => {
    const s = setup();

    await s.job.stop();

    expect(await s.job.runOnce()).toBeUndefined();
  });

  it('waits in stop for the pass to return, leaving the database open until then', async () => {
    const gate = latch();
    const s = setup({
      store: (real) => ({
        ...real,
        listWorkspaceFolders: async () => {
          await gate.opened;
          return real.listWorkspaceFolders();
        },
      }),
    });
    const pass = s.job.runOnce();
    let stopped = false;

    const stopping = s.job.stop().then(() => {
      stopped = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const openBefore = s.f.sqlite.open;
    const stoppedBefore = stopped;
    gate.open();
    await stopping;
    await pass;

    expect([openBefore, stoppedBefore, stopped]).toEqual([true, false, true]);
    expect(s.log.entries('image_cleanup_failed')).toEqual([]);
  });

  it('reports whether a pass is in flight', async () => {
    const gate = latch();
    const s = setup({
      store: (real) => ({
        ...real,
        listWorkspaceFolders: async () => {
          await gate.opened;
          return real.listWorkspaceFolders();
        },
      }),
    });
    const before = s.job.isRunning();

    const pass = s.job.runOnce();
    const during = s.job.isRunning();
    gate.open();
    await pass;

    expect([before, during, s.job.isRunning()]).toEqual([false, true, false]);
  });

  it('does not remove the folder of a deleted workspace when stopped before that step', async () => {
    const gate = latch();
    const reached = latch();
    const s = setup({
      store: (real) => ({
        ...real,
        listWorkspaceFolders: async () => {
          reached.open();
          await gate.opened;
          return real.listWorkspaceFolders();
        },
      }),
    });
    await s.realStore.write(MISSING_WORKSPACE, imageIdOf(1), Buffer.from('x'));
    const pass = s.job.runOnce();
    await reached.opened;

    const stopping = s.job.stop();
    gate.open();
    await stopping;
    await pass;

    expect(existsSync(path.join(s.root, MISSING_WORKSPACE))).toBe(true);
    expect(s.log.entries('image_cleanup_failed')).toEqual([]);
  });

  it('checks the stop flag before each file deletion, after the rows are committed', async () => {
    const gate = latch();
    const reached = latch();
    const s = setup({
      store: (real) => ({
        ...real,
        remove: async (workspaceId, imageId) => {
          reached.open();
          await gate.opened;
          await real.remove(workspaceId, imageId);
        },
      }),
    });
    await s.seed(1, OLD);
    await s.seed(2, OLD);
    await s.seed(3, OLD, WS2);
    const pass = s.job.runOnce();
    await reached.opened;

    const stopping = s.job.stop();
    gate.open();
    await stopping;
    await pass;

    const deleted = [
      s.exists(WS1, imageIdOf(1)),
      s.exists(WS1, imageIdOf(2)),
      s.exists(WS2, imageIdOf(3)),
    ].filter((present) => !present);
    // The step in progress finished; the next files were not started (the next pass removes them).
    expect(deleted).toHaveLength(1);
    // The rows of all workspaces were deleted in one transaction before any file.
    expect([s.rows(), s.f.repository.listIds(WS2)]).toEqual([[], []]);
    expect(s.log.entries('image_cleanup_failed')).toEqual([]);
  });

  it('checks the stop flag before each stray file deletion', async () => {
    const gate = latch();
    const reached = latch();
    const s = setup({
      store: (real) => ({
        ...real,
        removeStoredFile: async (workspaceId, name) => {
          reached.open();
          await gate.opened;
          return real.removeStoredFile(workspaceId, name);
        },
      }),
    });
    const folder = path.join(s.root, WS1);
    mkdirSync(folder, { recursive: true });
    for (const n of [1, 2, 3]) {
      const stray = path.join(folder, `${imageIdOf(n)}.tmp`);
      writeFileSync(stray, 'x');
      utimesSync(stray, OLD, OLD);
    }
    const pass = s.job.runOnce();
    await reached.opened;

    const stopping = s.job.stop();
    gate.open();
    await stopping;
    await pass;

    // The deletion in progress finished; the next strays were not started.
    expect(readdirSync(folder)).toHaveLength(2);
    expect(s.log.entries('image_cleanup_failed')).toEqual([]);
  });

  it('runs one minute after start and then every hour, on unref timers', async () => {
    vi.useFakeTimers();
    // A real folder read can outlast the faked hour, and the job then skips the second run.
    const s = setup({
      store: (real) => ({ ...real, listWorkspaceFolders: () => Promise.resolve([]) }),
    });
    const listing = vi.spyOn(s.f.repository, 'listWorkspaceIds');

    s.job.start();
    await vi.advanceTimersByTimeAsync(CLEANUP_FIRST_RUN_DELAY_MS - 1);
    const beforeFirst = listing.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1);
    const afterFirst = listing.mock.calls.length;
    await vi.advanceTimersByTimeAsync(CLEANUP_INTERVAL_MS - 1);
    const beforeSecond = listing.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1);
    const afterSecond = listing.mock.calls.length;
    await s.job.stop();

    expect([beforeFirst, afterFirst, beforeSecond, afterSecond]).toEqual([0, 1, 1, 2]);
  });

  it('creates unref timers', () => {
    vi.useFakeTimers();
    const s = setup();
    const unref = vi.spyOn(globalThis, 'setTimeout');

    s.job.start();

    const timer = unref.mock.results[0]?.value as { hasRef(): boolean };
    expect(timer.hasRef()).toBe(false);
  });

  it('starts only once when start is called twice', async () => {
    vi.useFakeTimers();
    const s = setup();
    const listing = vi.spyOn(s.f.repository, 'listWorkspaceIds');

    s.job.start();
    s.job.start();
    await vi.advanceTimersByTimeAsync(CLEANUP_FIRST_RUN_DELAY_MS);
    await s.job.stop();

    expect(listing).toHaveBeenCalledTimes(1);
  });

  it('runs no more after stop clears the timers', async () => {
    vi.useFakeTimers();
    const s = setup();
    const listing = vi.spyOn(s.f.repository, 'listWorkspaceIds');
    s.job.start();

    await s.job.stop();
    await vi.advanceTimersByTimeAsync(CLEANUP_FIRST_RUN_DELAY_MS + 2 * CLEANUP_INTERVAL_MS);

    expect(listing).not.toHaveBeenCalled();
  });

  it('does not start again after stop', async () => {
    vi.useFakeTimers();
    const s = setup();
    const listing = vi.spyOn(s.f.repository, 'listWorkspaceIds');
    await s.job.stop();

    s.job.start();
    await vi.advanceTimersByTimeAsync(HOUR_MS);

    expect(listing).not.toHaveBeenCalled();
  });
});
