import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HOUR,
  createImageWorld,
  expectError,
  insertFiller,
  type ImageWorld,
} from '../images/image-spec-support.js';
import { createImageStore } from '../images/image-store.js';
import { TEST_ORIGIN } from '../test-support.js';
import {
  UNKNOWN_ID,
  logEntries,
  newLibrary,
  presentationCount,
  seedMany,
  slideRows,
  type Library,
} from './presentation-http-test-support.js';
import {
  QUOTA,
  copied,
  copyTo,
  exhaustLimiter,
  expectFilesMatchRows,
  fieldsOf,
  insertTwin,
  limiterOf,
  onCopy,
  seedSource,
  setRole,
  stateOf,
  type Source,
} from './presentation-copy-spec-support.js';

let iw: ImageWorld;

beforeAll(async () => {
  iw = await createImageWorld({ copyLimiter: 'on' });
}, 120_000);

afterAll(() => iw.dispose());

beforeEach(() => {
  iw.clock.now += 2 * HOUR;
  iw.store.reset();
});

interface Pair {
  w1: Library;
  w2: Library;
  source: Source;
}

async function pair(options: Parameters<typeof seedSource>[2] = {}): Promise<Pair> {
  const w1 = await newLibrary(iw.w);
  const w2 = await newLibrary(iw.w);
  return { w1, w2, source: await seedSource(iw, w1, { title: 'Quiz', ...options }) };
}

/** Nothing of a refused or failed copy is left in the target: rows, files, no temp file. */
function expectTargetUntouched(w2: Library, before: string): void {
  expect(stateOf(iw, w2)).toBe(before);
  expectFilesMatchRows(iw, w2);
}

const copyingCalls = (): number => limiterOf(iw).counted;

describe('target recheck inside the write transaction (AC-2)', () => {
  const changes: [string, (w2: Library) => void, number, string][] = [
    [
      'the caller is removed from the target',
      (w2) => setRole(w2, 'editor', null),
      404,
      'workspace_not_found',
    ],
    [
      'the target is deleted',
      (w2) => {
        w2.w.h.sqlite.prepare('DELETE FROM workspaces WHERE id = ?').run(w2.id);
      },
      404,
      'workspace_not_found',
    ],
    [
      'the role of the caller is lowered to viewer',
      (w2) => setRole(w2, 'editor', 'viewer'),
      403,
      'forbidden',
    ],
  ];

  it.each(changes)(
    'POST copy answers as expected when %s after the files were copied, rolls back, removes the files and counts the request',
    async (_label, change, status, code) => {
      // Given
      const { w1, w2, source } = await pair();
      const before = stateOf(iw, w2);
      const counted = copyingCalls();
      onCopy(iw, { after: (call) => (call === 2 ? change(w2) : undefined) });

      // When
      const response = await copyTo(w1, 'editor', source.id, w2.id);

      // Then
      await expectError(response, status, code);
      expect(copyingCalls()).toBe(counted + 1);
      expect(iw.filesOf(w2.id)).toEqual([]);
      expectTargetUntouched(w2, before);
      expect(presentationCount(w2)).toBe(0);
    },
  );
});

describe('stale or missing images are retried once (AC-8)', () => {
  it('copies on the second attempt when a reused target image vanished, counting one request', async () => {
    // Given
    const { w1, w2, source } = await pair();
    const twin = await insertTwin(iw, w1, source.imageIds[0] ?? '', w2);
    const counted = copyingCalls();
    const spy = onCopy(iw, {
      after: (call) => {
        if (call === 1) w2.w.h.sqlite.prepare('DELETE FROM images WHERE id = ?').run(twin);
      },
    });

    // When
    const body = await copied(await copyTo(w1, 'editor', source.id, w2.id));

    // Then
    expect(spy.calls()).toBe(3);
    expect(copyingCalls()).toBe(counted + 1);
    expect(iw.rowsOf(w2.id)).toHaveLength(2);
    expect(slideRows(w2, body.presentation.id)[0]?.image_id).not.toBe(twin);
    expectFilesMatchRows(iw, w2);
    expect(presentationCount(w2)).toBe(1);
  });

  it('answers 500 internal_error and leaves no row or file when the same stale failure repeats, and logs ids only', async () => {
    // Given
    const { w1, w2, source } = await pair();
    const twin = await insertTwin(iw, w1, source.imageIds[0] ?? '', w2);
    const counted = copyingCalls();
    let current = twin;
    onCopy(iw, {
      after: async () => {
        w2.w.h.sqlite.prepare('DELETE FROM images WHERE id = ?').run(current);
        current = await insertTwin(iw, w1, source.imageIds[0] ?? '', w2);
      },
    });
    const logFrom = iw.w.h.lines.length;

    // When
    const response = await copyTo(w1, 'editor', source.id, w2.id);

    // Then
    await expectError(response, 500, 'internal_error');
    expect(copyingCalls()).toBe(counted + 1);
    expect(presentationCount(w2)).toBe(0);
    expect(iw.rowsOf(w2.id).map((row) => row.id)).toEqual([current]);
    expect(iw.filesOf(w2.id)).toEqual([]);
    const lines = iw.w.h.lines.slice(logFrom).join('\n');
    for (const secret of ['Quiz', 'Notes 0', 'Alt 0', iw.dataDir, '.webp']) {
      expect(lines).not.toContain(secret);
    }
    expect(logEntries({ lines: iw.w.h.lines.slice(logFrom) }, 'presentation_copied')).toEqual([]);
  });

  async function removeSourceFileOnce(source: Source, restoreOnCall: number | null) {
    const imageId = source.imageIds[0] ?? '';
    const real = createImageStore(iw.dataDir);
    const bytes = await real.read(source.lib.id, imageId);
    if (!bytes) throw new Error('the source file is missing');
    return {
      before: async (call: number) => {
        if (call === 1) await real.remove(source.lib.id, imageId);
        if (restoreOnCall !== null && call === restoreOnCall) {
          await real.write(source.lib.id, imageId, bytes);
        }
      },
    };
  }

  it('copies on the second attempt when a source file vanished after the first read', async () => {
    // Given
    const { w2, source } = await pair();
    const counted = copyingCalls();
    onCopy(iw, await removeSourceFileOnce(source, 2));

    // When
    const body = await copied(await copyTo(source.lib, 'editor', source.id, w2.id));

    // Then
    expect(copyingCalls()).toBe(counted + 1);
    expect(iw.rowsOf(w2.id)).toHaveLength(2);
    expect(slideRows(w2, body.presentation.id)[0]?.image_id).not.toBeNull();
    expectFilesMatchRows(iw, w2);
  });

  it('answers 500 internal_error, never 404 image_not_found, when the source file stays missing', async () => {
    // Given
    const { w2, source } = await pair();
    const before = stateOf(iw, w2);
    const counted = copyingCalls();
    onCopy(iw, await removeSourceFileOnce(source, null));

    // When
    const response = await copyTo(source.lib, 'editor', source.id, w2.id);

    // Then
    await expectError(response, 500, 'internal_error');
    expect(copyingCalls()).toBe(counted + 1);
    expectTargetUntouched(w2, before);
  });
});

describe('failures of prepareCopy and insertPrepared (AC-8, AC-9)', () => {
  it('answers 500 and removes the files already written when a later file cannot be copied', async () => {
    // Given
    const { w1, w2, source } = await pair();
    const before = stateOf(iw, w2);
    const counted = copyingCalls();
    iw.store.useCopy(async (...args) => {
      const real = createImageStore(iw.dataDir);
      if (args[1] === source.imageIds[1]) throw new Error('disk full');
      return real.copy(...args);
    });

    // When
    const response = await copyTo(w1, 'editor', source.id, w2.id);

    // Then
    await expectError(response, 500, 'internal_error');
    expect(copyingCalls()).toBe(counted + 1);
    expectTargetUntouched(w2, before);
  });

  it('answers 409 storage_quota_exceeded, rolls back and removes the files when the quota fills after prepareCopy', async () => {
    // Given
    const { w1, w2, source } = await pair();
    onCopy(iw, { after: (call) => (call === 2 ? void insertFiller(iw, QUOTA, w2.id) : undefined) });

    // When
    const response = await copyTo(w1, 'editor', source.id, w2.id);

    // Then
    await expectError(response, 409, 'storage_quota_exceeded');
    expect(iw.filesOf(w2.id)).toEqual([]);
    expect(presentationCount(w2)).toBe(0);
    expect(iw.rowsOf(w2.id)).toHaveLength(1);
  });

  it('uses the image another upload stored in the meantime and removes the unused file', async () => {
    // Given
    const { w1, w2, source } = await pair();
    let winner = '';
    onCopy(iw, {
      after: async (call) => {
        if (call === 2) winner = await insertTwin(iw, w1, source.imageIds[1] ?? '', w2, true);
      },
    });

    // When
    const body = await copied(await copyTo(w1, 'editor', source.id, w2.id));

    // Then
    expect(slideRows(w2, body.presentation.id)[1]?.image_id).toBe(winner);
    expect(iw.rowsOf(w2.id)).toHaveLength(2);
    expectFilesMatchRows(iw, w2);
  });

  it('keeps the answer and logs only ids when the release removes an unused file and fails', async () => {
    // Given
    const { w1, w2, source } = await pair();
    onCopy(iw, {
      after: async (call) => {
        if (call === 2) await insertTwin(iw, w1, source.imageIds[1] ?? '', w2, true);
      },
    });
    iw.store.useRemove(() => Promise.reject(new Error('unlink failed')));
    const logFrom = iw.w.h.lines.length;

    // When
    const response = await copyTo(w1, 'editor', source.id, w2.id);

    // Then
    expect(response.status).toBe(201);
    const warned = logEntries({ lines: iw.w.h.lines.slice(logFrom) }, 'image_file_remove_failed');
    expect(warned.map(fieldsOf)).toEqual([['imageId', 'workspaceId']]);
    expect(warned[0]).toMatchObject({ workspaceId: w2.id });
    expect(logEntries(iw.w.h, 'presentation_copy_cleanup_failed')).toEqual([]);
  });

  it('keeps the original answer and logs only ids when the discard after a rollback fails', async () => {
    // Given
    const { w1, w2, source } = await pair();
    onCopy(iw, { after: (call) => (call === 2 ? void insertFiller(iw, QUOTA, w2.id) : undefined) });
    iw.store.useRemove(() => Promise.reject(new Error('unlink failed')));
    const logFrom = iw.w.h.lines.length;

    // When
    const response = await copyTo(w1, 'editor', source.id, w2.id);

    // Then
    await expectError(response, 409, 'storage_quota_exceeded');
    const warned = logEntries({ lines: iw.w.h.lines.slice(logFrom) }, 'image_file_remove_failed');
    expect(warned.map(fieldsOf)).toEqual([
      ['imageId', 'workspaceId'],
      ['imageId', 'workspaceId'],
    ]);
  });
});

describe('a refused copy leaves the target as before (AC-9)', () => {
  /** Each entry arranges its situation and returns the request to send. */
  const refusals: [string, number, string, (p: Pair) => () => Promise<Response>][] = [
    [
      '403',
      403,
      'forbidden',
      (p) => {
        setRole(p.w2, 'editor', 'viewer');
        return () => copyTo(p.w1, 'editor', p.source.id, p.w2.id);
      },
    ],
    [
      '404 for an unknown target',
      404,
      'workspace_not_found',
      (p) => () => copyTo(p.w1, 'editor', p.source.id, UNKNOWN_ID),
    ],
    [
      '404 for an unknown presentation',
      404,
      'presentation_not_found',
      (p) => () => copyTo(p.w1, 'editor', UNKNOWN_ID, p.w2.id),
    ],
    [
      '409 presentation_limit_reached',
      409,
      'presentation_limit_reached',
      (p) => {
        seedMany(p.w2, 1000, (index) => ({ title: `Filler ${index}`, slides: 0 }));
        return () => copyTo(p.w1, 'editor', p.source.id, p.w2.id);
      },
    ],
    [
      '409 storage_quota_exceeded',
      409,
      'storage_quota_exceeded',
      (p) => {
        insertFiller(iw, QUOTA, p.w2.id);
        return () => copyTo(p.w1, 'editor', p.source.id, p.w2.id);
      },
    ],
    [
      '429',
      429,
      'rate_limited',
      (p) => {
        exhaustLimiter(iw, 'editor');
        return () => copyTo(p.w1, 'editor', p.source.id, p.w2.id);
      },
    ],
    [
      '500',
      500,
      'internal_error',
      (p) => {
        iw.store.useCopy(() => Promise.reject(new Error('disk full')));
        return () => copyTo(p.w1, 'editor', p.source.id, p.w2.id);
      },
    ],
  ];

  it.each(refusals)(
    'after a %s no row, file or temp file of the copy is added',
    async (_label, status, code, arrange) => {
      // Given
      const p = await pair();
      const send = arrange(p);
      const before = stateOf(iw, p.w2);

      // When
      const response = await send();

      // Then
      await expectError(response, status, code);
      expect(stateOf(iw, p.w2)).toBe(before);
      expect(iw.filesOf(p.w2.id).filter((name) => name.endsWith('.tmp'))).toEqual([]);
      expect(iw.filesOf(p.w2.id)).toEqual([]);
    },
  );
});

describe('a client that disconnects during the copy (AC-8)', () => {
  it('still commits the copy and releases the files', async () => {
    // Given
    const { w1, w2, source } = await pair();
    const controller = new AbortController();
    onCopy(iw, { before: (call) => (call === 1 ? controller.abort() : undefined) });

    // When
    const pending = iw.w.h
      .send(`/api/workspaces/${w1.id}/presentations/${source.id}/copy`, {
        method: 'POST',
        headers: {
          Origin: TEST_ORIGIN,
          Cookie: iw.w.people.editor.cookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ targetWorkspaceId: w2.id }),
        signal: controller.signal,
      })
      .catch(() => undefined);
    await pending;

    // Then
    await vi.waitFor(() => expect(presentationCount(w2)).toBe(1));
    expect(iw.rowsOf(w2.id)).toHaveLength(2);
    expectFilesMatchRows(iw, w2);
  });
});
