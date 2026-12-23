import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { WORKSPACE_IMAGE_QUOTA_BYTES } from '@synapse/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  ImageNotFoundError,
  PreparedCopyStaleError,
  StorageQuotaExceededError,
  UnsupportedImageError,
} from '../errors.js';
import { createImageStore, type ImageStore } from './image-store.js';
import { ImageService } from './image-service.js';
import type { ImagePipeline } from './image-pipeline.js';
import {
  ADA,
  AT,
  DAY_MS,
  WS1,
  WS2,
  createImageFixture,
  echoPipeline,
  imageIdOf,
  recordingLogger,
  sha256Of,
  useTempDirs,
} from './image-test-support.js';

const tempDir = useTempDirs();
const NOW = AT + 10 * DAY_MS;

function setup(
  options: { pipeline?: ImagePipeline; store?: (real: ImageStore) => ImageStore } = {},
) {
  const f = createImageFixture();
  const dataDir = tempDir();
  const realStore = createImageStore(dataDir);
  const store = options.store?.(realStore) ?? realStore;
  const log = recordingLogger();
  const pipeline = options.pipeline ?? echoPipeline();
  let counter = 100;
  const service = new ImageService(f.repository, store, pipeline, log.logger, {
    now: () => new Date(NOW),
    newId: () => imageIdOf((counter += 1)),
  });
  const filesOf = (workspaceId: string): string[] => {
    const folder = path.join(dataDir, 'images', workspaceId);
    return existsSync(folder) ? readdirSync(folder).sort() : [];
  };
  /** A stored file and its row in a workspace. */
  const seed = async (n: number, content: string, workspaceId = WS1) => {
    await realStore.write(workspaceId, imageIdOf(n), Buffer.from(content));
    return f.addImage({
      id: imageIdOf(n),
      workspaceId,
      sha256: sha256Of(content),
      bytes: content.length,
    });
  };
  return { f, service, store, realStore, log, pipeline, filesOf, seed };
}

const file = (text: string) => Buffer.from(text);

describe('ImageService.upload', () => {
  it('writes the file, then the row with every column', async () => {
    const s = setup();

    const image = await s.service.upload(WS1, ADA, file('hello'));

    expect(image).toEqual({ id: imageIdOf(101), width: 40, height: 30, bytes: 5, reused: false });
    expect(s.f.repository.find(WS1, imageIdOf(101))).toEqual({
      id: imageIdOf(101),
      workspaceId: WS1,
      sha256: sha256Of('hello'),
      width: 40,
      height: 30,
      bytes: 5,
      createdBy: ADA,
      createdAt: new Date(NOW),
    });
    expect(s.filesOf(WS1)).toEqual([`${imageIdOf(101)}.webp`]);
  });

  it('writes the file before it inserts the row', async () => {
    const order: string[] = [];
    const s = setup({
      store: (real) => ({
        ...real,
        write: async (...args) => {
          await real.write(...args);
          order.push(`write rows=${s.f.repository.listIds(WS1).length}`);
        },
      }),
    });

    await s.service.upload(WS1, ADA, file('hello'));

    expect(order).toEqual(['write rows=0']);
    expect(s.f.repository.listIds(WS1)).toHaveLength(1);
  });

  it('hands the decoding to the processing gate', async () => {
    const s = setup();
    const gate = vi.fn(<Result>(work: () => Promise<Result>) => work());

    await s.service.upload(WS1, ADA, file('hello'), gate);

    expect(gate).toHaveBeenCalledTimes(1);
  });

  it('reuses the row and file of the same bytes and restarts the grace period', async () => {
    const s = setup();
    const first = await s.service.upload(WS1, ADA, file('hello'));
    s.f.repository.touch(first.id, new Date(AT));

    const second = await s.service.upload(WS1, ADA, file('hello'));

    expect(second).toEqual({ ...first, reused: true });
    expect(s.f.repository.listIds(WS1)).toEqual([first.id]);
    expect(s.filesOf(WS1)).toEqual([`${first.id}.webp`]);
    expect(s.f.repository.find(WS1, first.id)?.createdAt).toEqual(new Date(NOW));
  });

  it('gives another workspace its own row and file', async () => {
    const s = setup();
    const first = await s.service.upload(WS1, ADA, file('hello'));

    const second = await s.service.upload(WS2, ADA, file('hello'));

    expect(second.id).not.toBe(first.id);
    expect(second.reused).toBe(false);
    expect(s.filesOf(WS2)).toEqual([`${second.id}.webp`]);
  });

  it('converges two concurrent uploads of the same file on one row and one file', async () => {
    const s = setup();

    const [a, b] = await Promise.all([
      s.service.upload(WS1, ADA, file('hello')),
      s.service.upload(WS1, ADA, file('hello')),
    ]);

    expect(a.id).toBe(b.id);
    expect([a.reused, b.reused].sort()).toEqual([false, true]);
    expect(s.f.repository.listIds(WS1)).toEqual([a.id]);
    expect(s.filesOf(WS1)).toEqual([`${a.id}.webp`]);
  });

  it('accepts an upload that fills the quota exactly', async () => {
    const s = setup();
    s.f.addImage({ id: imageIdOf(1), bytes: WORKSPACE_IMAGE_QUOTA_BYTES - 5 });

    const image = await s.service.upload(WS1, ADA, file('hello'));

    expect(image.reused).toBe(false);
  });

  it('refuses one byte over the quota, removes the file and keeps the rows', async () => {
    const s = setup();
    s.f.addImage({ id: imageIdOf(1), bytes: WORKSPACE_IMAGE_QUOTA_BYTES - 4 });

    await expect(s.service.upload(WS1, ADA, file('hello'))).rejects.toBeInstanceOf(
      StorageQuotaExceededError,
    );

    expect(s.f.repository.listIds(WS1)).toEqual([imageIdOf(1)]);
    expect(s.filesOf(WS1)).toEqual([]);
  });

  it('reuses a stored file at full quota without adding bytes', async () => {
    const s = setup();
    const first = await s.service.upload(WS1, ADA, file('hello'));
    s.f.addImage({ id: imageIdOf(2), bytes: WORKSPACE_IMAGE_QUOTA_BYTES - first.bytes });

    const again = await s.service.upload(WS1, ADA, file('hello'));

    expect(again.id).toBe(first.id);
  });

  it('counts the bytes of an orphan toward the quota', async () => {
    const s = setup();
    s.f.addImage({ id: imageIdOf(1), bytes: WORKSPACE_IMAGE_QUOTA_BYTES, createdAt: new Date(0) });

    await expect(s.service.upload(WS1, ADA, file('x'))).rejects.toBeInstanceOf(
      StorageQuotaExceededError,
    );
  });

  it('answers 415 and writes nothing when the pipeline refuses', async () => {
    const s = setup({
      pipeline: { process: () => Promise.reject(new UnsupportedImageError()) },
    });

    await expect(s.service.upload(WS1, ADA, file('x'))).rejects.toBeInstanceOf(
      UnsupportedImageError,
    );

    expect(s.filesOf(WS1)).toEqual([]);
    expect(s.f.repository.listIds(WS1)).toEqual([]);
  });

  it('maps any pipeline failure (a timeout, a decoder error) to the fixed error', async () => {
    const s = setup({
      pipeline: { process: () => Promise.reject(new Error('libvips says secret detail')) },
    });

    const error = await s.service
      .upload(WS1, ADA, file('x'))
      .catch((caught: unknown) => caught as Error);

    expect(error).toBeInstanceOf(UnsupportedImageError);
    expect(error.message).not.toContain('secret');
    expect(s.log.lines.join('')).not.toContain('secret');
  });

  it('lets a disk error through unchanged and writes no row', async () => {
    const full = Object.assign(new Error('no space'), { code: 'ENOSPC' });
    const s = setup({ store: (real) => ({ ...real, write: () => Promise.reject(full) }) });

    await expect(s.service.upload(WS1, ADA, file('x'))).rejects.toBe(full);

    expect(s.f.repository.listIds(WS1)).toEqual([]);
  });

  it('removes the file when the row insert fails', async () => {
    const s = setup();
    vi.spyOn(s.f.repository, 'transaction')
      .mockImplementationOnce((work) => work(s.f.repository))
      .mockImplementationOnce(() => {
        throw new Error('db down');
      });

    await expect(s.service.upload(WS1, ADA, file('x'))).rejects.toThrow('db down');

    expect(s.filesOf(WS1)).toEqual([]);
  });

  it('logs a failed removal with ids only and still answers the original error', async () => {
    const s = setup({
      store: (real) => ({ ...real, remove: () => Promise.reject(new Error('eperm /secret/path')) }),
    });
    s.f.addImage({ id: imageIdOf(1), bytes: WORKSPACE_IMAGE_QUOTA_BYTES });

    await expect(s.service.upload(WS1, ADA, file('x'))).rejects.toBeInstanceOf(
      StorageQuotaExceededError,
    );

    expect(s.log.entries('image_file_remove_failed')).toEqual([
      expect.objectContaining({ workspaceId: WS1, imageId: imageIdOf(101) }),
    ]);
    expect(s.log.lines.join('')).not.toContain('secret');
  });
});

describe('ImageService.read', () => {
  it('returns the stored bytes of an image of the workspace', async () => {
    const s = setup();
    await s.seed(1, 'stored');

    expect(await s.service.read(WS1, imageIdOf(1))).toEqual(file('stored'));
  });

  it.each(['abc', '..', '../../x', imageIdOf(77)])('answers not found for %j', async (imageId) => {
    const s = setup();

    await expect(s.service.read(WS1, imageId)).rejects.toBeInstanceOf(ImageNotFoundError);
  });

  it('answers not found for an image of another workspace', async () => {
    const s = setup();
    await s.seed(1, 'stored', WS2);

    await expect(s.service.read(WS1, imageIdOf(1))).rejects.toBeInstanceOf(ImageNotFoundError);
  });

  it('answers not found and warns with ids only when the file is missing', async () => {
    const s = setup();
    s.f.addImage({ id: imageIdOf(1) });

    await expect(s.service.read(WS1, imageIdOf(1))).rejects.toBeInstanceOf(ImageNotFoundError);

    expect(s.log.entries('image_file_missing')).toEqual([
      expect.objectContaining({ workspaceId: WS1, imageId: imageIdOf(1) }),
    ]);
    expect(Object.keys(s.log.entries('image_file_missing')[0] ?? {}).sort()).toEqual([
      'imageId',
      'level',
      'msg',
      'time',
      'workspaceId',
    ]);
  });
});

describe('ImageService.prepareCopy', () => {
  it('reuses a target row with the same bytes (restarting its grace) and copies the rest', async () => {
    const s = setup();
    await s.seed(1, 'aaa');
    await s.seed(2, 'bbbb');
    s.f.addImage({
      id: imageIdOf(3),
      workspaceId: WS2,
      sha256: sha256Of('aaa'),
      createdAt: new Date(0),
    });

    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(1), imageIdOf(2)], WS2, ADA);

    expect(prepared.reuses).toEqual([{ sourceImageId: imageIdOf(1), targetImageId: imageIdOf(3) }]);
    expect(prepared.newRows).toEqual([
      {
        sourceImageId: imageIdOf(2),
        id: imageIdOf(101),
        sha256: sha256Of('bbbb'),
        width: 40,
        height: 30,
        bytes: 4,
      },
    ]);
    expect(s.filesOf(WS2)).toEqual([`${imageIdOf(101)}.webp`]);
    expect(s.f.repository.find(WS2, imageIdOf(3))?.createdAt).toEqual(new Date(NOW));
  });

  it('copies the bytes of the source file', async () => {
    const s = setup();
    await s.seed(1, 'aaa');

    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(1)], WS2, ADA);

    expect(await s.realStore.read(WS2, prepared.newRows[0]?.id ?? '')).toEqual(file('aaa'));
  });

  it('treats a repeated id once', async () => {
    const s = setup();
    await s.seed(1, 'aaa');

    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(1), imageIdOf(1)], WS2, ADA);

    expect(prepared.newRows).toHaveLength(1);
  });

  it('plans nothing for no ids', async () => {
    const s = setup();

    const prepared = await s.service.prepareCopy(WS1, [], WS2, ADA);

    expect([prepared.reuses, prepared.newRows]).toEqual([[], []]);
  });

  it('throws not found for an unknown or foreign source id and writes nothing', async () => {
    const s = setup();
    await s.seed(1, 'aaa');
    await s.seed(2, 'bbb', WS2);

    await expect(
      s.service.prepareCopy(WS1, [imageIdOf(1), imageIdOf(2)], WS2, ADA),
    ).rejects.toBeInstanceOf(ImageNotFoundError);
    await expect(s.service.prepareCopy(WS1, [imageIdOf(55)], WS2, ADA)).rejects.toBeInstanceOf(
      ImageNotFoundError,
    );

    // Only the file seeded in WS2 itself: nothing was copied there.
    expect(s.filesOf(WS2)).toEqual([`${imageIdOf(2)}.webp`]);
  });

  it('refuses over quota before writing the first file', async () => {
    const s = setup();
    await s.seed(1, 'aaa');
    s.f.addImage({ id: imageIdOf(9), workspaceId: WS2, bytes: WORKSPACE_IMAGE_QUOTA_BYTES - 2 });

    await expect(s.service.prepareCopy(WS1, [imageIdOf(1)], WS2, ADA)).rejects.toBeInstanceOf(
      StorageQuotaExceededError,
    );

    expect(s.filesOf(WS2)).toEqual([]);
  });

  it('accepts new bytes that fill the quota exactly', async () => {
    const s = setup();
    await s.seed(1, 'aaa');
    s.f.addImage({ id: imageIdOf(9), workspaceId: WS2, bytes: WORKSPACE_IMAGE_QUOTA_BYTES - 3 });

    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(1)], WS2, ADA);

    expect(prepared.newRows).toHaveLength(1);
  });

  it('counts only the images without a target row toward the quota', async () => {
    const s = setup();
    await s.seed(1, 'aaa');
    s.f.addImage({
      id: imageIdOf(9),
      workspaceId: WS2,
      sha256: sha256Of('aaa'),
      bytes: WORKSPACE_IMAGE_QUOTA_BYTES,
    });

    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(1)], WS2, ADA);

    expect([prepared.reuses.length, prepared.newRows.length]).toEqual([1, 0]);
  });

  it('removes the files it wrote when a later source file is missing', async () => {
    const s = setup();
    await s.seed(1, 'aaa');
    s.f.addImage({ id: imageIdOf(2), sha256: sha256Of('bbb'), bytes: 3 });

    await expect(
      s.service.prepareCopy(WS1, [imageIdOf(1), imageIdOf(2)], WS2, ADA),
    ).rejects.toBeInstanceOf(ImageNotFoundError);

    expect(s.filesOf(WS2)).toEqual([]);
  });

  it('removes the files it wrote and rethrows the original error on an I/O failure', async () => {
    const eio = Object.assign(new Error('io'), { code: 'EIO' });
    let calls = 0;
    const s = setup({
      store: (real) => ({
        ...real,
        copy: (...args) => {
          calls += 1;
          return calls === 2 ? Promise.reject(eio) : real.copy(...args);
        },
      }),
    });
    await s.seed(1, 'aaa');
    await s.seed(2, 'bbb');

    await expect(s.service.prepareCopy(WS1, [imageIdOf(1), imageIdOf(2)], WS2, ADA)).rejects.toBe(
      eio,
    );

    expect(s.filesOf(WS2)).toEqual([]);
  });

  it('logs a removal that fails with ids only and still throws the original error', async () => {
    const s = setup({
      store: (real) => ({
        ...real,
        remove: () => Promise.reject(new Error('eperm /secret/path')),
      }),
    });
    await s.seed(1, 'aaa');
    s.f.addImage({ id: imageIdOf(2), sha256: sha256Of('bbb'), bytes: 3 });

    await expect(
      s.service.prepareCopy(WS1, [imageIdOf(1), imageIdOf(2)], WS2, ADA),
    ).rejects.toBeInstanceOf(ImageNotFoundError);

    expect(s.log.entries('image_file_remove_failed').length).toBeGreaterThan(0);
    expect(s.log.lines.join('')).not.toContain('secret');
  });
});

describe('PreparedCopy', () => {
  it('discard removes every file the call wrote', async () => {
    const s = setup();
    await s.seed(1, 'aaa');
    await s.seed(2, 'bbb');
    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(1), imageIdOf(2)], WS2, ADA);

    await prepared.discard();

    expect(s.filesOf(WS2)).toEqual([]);
  });

  it('release removes only the files whose rows were not inserted', async () => {
    const s = setup();
    await s.seed(1, 'aaa');
    await s.seed(2, 'bbb');
    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(1), imageIdOf(2)], WS2, ADA);
    const [first, second] = prepared.newRows;
    prepared.markInserted(first?.id ?? '');

    await prepared.release();

    expect(s.filesOf(WS2)).toEqual([`${first?.id}.webp`]);
    expect(second?.id).toBeDefined();
  });
});

describe('ImageService.insertPrepared', () => {
  it('inserts the planned rows and returns the source-to-target map', async () => {
    const s = setup();
    await s.seed(1, 'aaa');
    await s.seed(2, 'bbbb');
    s.f.addImage({ id: imageIdOf(3), workspaceId: WS2, sha256: sha256Of('aaa') });
    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(1), imageIdOf(2)], WS2, ADA);

    const map = s.f.repository.transaction((tx) => s.service.insertPrepared(tx, prepared));

    expect([...map]).toEqual([
      [imageIdOf(1), imageIdOf(3)],
      [imageIdOf(2), imageIdOf(101)],
    ]);
    expect(s.f.repository.find(WS2, imageIdOf(101))).toEqual({
      id: imageIdOf(101),
      workspaceId: WS2,
      sha256: sha256Of('bbbb'),
      width: 40,
      height: 30,
      bytes: 4,
      createdBy: ADA,
      createdAt: new Date(NOW),
    });
  });

  it('keeps the file of an inserted row when it is released after the commit', async () => {
    const s = setup();
    await s.seed(1, 'aaa');
    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(1)], WS2, ADA);
    s.f.repository.transaction((tx) => s.service.insertPrepared(tx, prepared));

    await prepared.release();

    expect(s.filesOf(WS2)).toEqual([`${imageIdOf(101)}.webp`]);
  });

  it('maps to a row that won the race, refreshes it and lets release drop the unused file', async () => {
    const s = setup();
    await s.seed(1, 'aaa');
    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(1)], WS2, ADA);
    s.f.addImage({
      id: imageIdOf(8),
      workspaceId: WS2,
      sha256: sha256Of('aaa'),
      createdAt: new Date(0),
    });

    const map = s.f.repository.transaction((tx) => s.service.insertPrepared(tx, prepared));
    await prepared.release();

    expect([...map]).toEqual([[imageIdOf(1), imageIdOf(8)]]);
    expect(s.f.repository.find(WS2, imageIdOf(8))?.createdAt).toEqual(new Date(NOW));
    expect(s.f.repository.listIds(WS2)).toEqual([imageIdOf(8)]);
    expect(s.filesOf(WS2)).toEqual([]);
  });

  it('throws stale and inserts nothing when a planned reuse row has vanished', async () => {
    const s = setup();
    await s.seed(1, 'aaa');
    await s.seed(2, 'bbb');
    s.f.addImage({ id: imageIdOf(3), workspaceId: WS2, sha256: sha256Of('aaa') });
    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(1), imageIdOf(2)], WS2, ADA);
    s.f.repository.deleteMany(WS2, [imageIdOf(3)]);

    expect(() =>
      s.f.repository.transaction((tx) => s.service.insertPrepared(tx, prepared)),
    ).toThrow(PreparedCopyStaleError);

    expect(s.f.repository.listIds(WS2)).toEqual([]);
  });

  it('rechecks the quota for the rows it inserts', async () => {
    const s = setup();
    await s.seed(1, 'aaa');
    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(1)], WS2, ADA);
    s.f.addImage({ id: imageIdOf(9), workspaceId: WS2, bytes: WORKSPACE_IMAGE_QUOTA_BYTES - 2 });

    expect(() =>
      s.f.repository.transaction((tx) => s.service.insertPrepared(tx, prepared)),
    ).toThrow(StorageQuotaExceededError);

    expect(s.f.repository.listIds(WS2)).toEqual([imageIdOf(9)]);
  });

  it('accepts rows that fill the quota exactly', async () => {
    const s = setup();
    await s.seed(1, 'aaa');
    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(1)], WS2, ADA);
    s.f.addImage({ id: imageIdOf(9), workspaceId: WS2, bytes: WORKSPACE_IMAGE_QUOTA_BYTES - 3 });

    const map = s.f.repository.transaction((tx) => s.service.insertPrepared(tx, prepared));

    expect(map.get(imageIdOf(1))).toBe(imageIdOf(101));
  });

  it('does not count a raced row toward the new bytes (no quota error at the limit)', async () => {
    const s = setup();
    await s.seed(1, 'aaa');
    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(1)], WS2, ADA);
    s.f.addImage({
      id: imageIdOf(8),
      workspaceId: WS2,
      sha256: sha256Of('aaa'),
      bytes: WORKSPACE_IMAGE_QUOTA_BYTES,
    });

    expect(() =>
      s.f.repository.transaction((tx) => s.service.insertPrepared(tx, prepared)),
    ).not.toThrow();
  });

  it('leaves the slides foreign key intact: a mapped id always names an existing row', async () => {
    const s = setup();
    await s.seed(1, 'aaa');
    const prepared = await s.service.prepareCopy(WS1, [imageIdOf(1)], WS2, ADA);

    const map = s.f.repository.transaction((tx) => s.service.insertPrepared(tx, prepared));

    expect(s.f.repository.find(WS2, map.get(imageIdOf(1)) ?? '')).toBeDefined();
  });
});
