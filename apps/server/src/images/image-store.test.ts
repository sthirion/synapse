import {
  existsSync,
  mkdirSync,
  readdirSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { createImageStore, isStoredFileName, isUuid } from './image-store.js';
import { WS1, WS2, imageIdOf, useTempDirs } from './image-test-support.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, writeFile: vi.fn(actual.writeFile) };
});

const tempDir = useTempDirs();
const bytes = Buffer.from('webp bytes');

function setup() {
  const dataDir = tempDir();
  const root = path.join(dataDir, 'images');
  return { dataDir, root, store: createImageStore(dataDir) };
}

/** A symbolic link, or undefined when the platform does not allow creating one. */
function tryLink(target: string, link: string): boolean {
  try {
    symlinkSync(target, link, 'junction');
    return true;
  } catch {
    return false;
  }
}

describe('name checks', () => {
  it('knows UUIDs and the stored file names', () => {
    expect([
      isUuid(WS1),
      isUuid('abc'),
      isUuid('..'),
      isStoredFileName(`${WS1}.webp`),
      isStoredFileName(`${WS1}.tmp`),
      isStoredFileName(`${WS1}.png`),
      isStoredFileName('notes.txt'),
      isStoredFileName(`../${WS1}.webp`),
    ]).toEqual([true, false, false, true, true, false, false, false]);
  });
});

describe('ensureReady', () => {
  it('creates DATA_DIR/images', () => {
    const { store, root } = setup();

    store.ensureReady();

    expect(existsSync(root)).toBe(true);
  });

  it('throws when the folder cannot be created', () => {
    const dataDir = tempDir();
    writeFileSync(path.join(dataDir, 'images'), 'a file where the folder should be');

    expect(() => createImageStore(dataDir).ensureReady()).toThrow();
  });
});

describe('write and read', () => {
  it('stores <imageId>.webp in the workspace folder and creates the folder', async () => {
    const { store, root } = setup();

    await store.write(WS1, imageIdOf(1), bytes);

    expect(readdirSync(path.join(root, WS1))).toEqual([`${imageIdOf(1)}.webp`]);
  });

  it('leaves no temp file behind after a write', async () => {
    const { store, root } = setup();

    await store.write(WS1, imageIdOf(1), bytes);

    expect(readdirSync(path.join(root, WS1)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('reads the stored bytes back', async () => {
    const { store } = setup();
    await store.write(WS1, imageIdOf(1), bytes);

    expect(await store.read(WS1, imageIdOf(1))).toEqual(bytes);
  });

  it('answers undefined for a missing file', async () => {
    const { store } = setup();

    expect(await store.read(WS1, imageIdOf(9))).toBeUndefined();
  });

  it.each(['abc', '../../etc/passwd', '..%2F..', ''])(
    'answers undefined for the malformed image id %j without reading anything',
    async (imageId) => {
      const { store } = setup();

      expect(await store.read(WS1, imageId)).toBeUndefined();
    },
  );

  it('refuses to write under a malformed image id or workspace id', async () => {
    const { store } = setup();

    await expect(store.write(WS1, '../x', bytes)).rejects.toThrow();
    await expect(store.write('..', imageIdOf(1), bytes)).rejects.toThrow();
  });

  it('writes the bytes first to <uuid>.tmp in the target folder, exclusively', async () => {
    const { store, root } = setup();
    vi.mocked(writeFile).mockClear();

    await store.write(WS1, imageIdOf(1), bytes);

    const [temp, written, options] = vi.mocked(writeFile).mock.calls[0] ?? [];
    expect([path.dirname(String(temp)), written, options]).toEqual([
      path.join(root, WS1),
      bytes,
      { flag: 'wx' },
    ]);
    expect(path.basename(String(temp))).toMatch(/^[0-9a-f-]{36}\.tmp$/);
  });

  it('removes its temp file and rethrows when the rename fails', async () => {
    const { store, root } = setup();
    mkdirSync(path.join(root, WS1, `${imageIdOf(1)}.webp`), { recursive: true });

    await expect(store.write(WS1, imageIdOf(1), bytes)).rejects.toThrow();

    expect(readdirSync(path.join(root, WS1)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});

describe('copy', () => {
  it('copies a file into another workspace under a new id', async () => {
    const { store } = setup();
    await store.write(WS1, imageIdOf(1), bytes);

    const copied = await store.copy(WS1, imageIdOf(1), WS2, imageIdOf(2));

    expect([copied, await store.read(WS2, imageIdOf(2))]).toEqual([true, bytes]);
  });

  it('answers false when the source file is missing and writes nothing', async () => {
    const { store, root } = setup();

    const copied = await store.copy(WS1, imageIdOf(1), WS2, imageIdOf(2));

    expect([copied, existsSync(path.join(root, WS2))]).toEqual([false, false]);
  });
});

describe('remove', () => {
  it('deletes the file', async () => {
    const { store } = setup();
    await store.write(WS1, imageIdOf(1), bytes);

    await store.remove(WS1, imageIdOf(1));

    expect(await store.read(WS1, imageIdOf(1))).toBeUndefined();
  });

  it('is not an error when the file is already gone', async () => {
    const { store } = setup();

    await expect(store.remove(WS1, imageIdOf(1))).resolves.toBeUndefined();
  });
});

describe('listing', () => {
  it('reports files, folders and symbolic links by lstat', async () => {
    const { store, root, dataDir } = setup();
    mkdirSync(path.join(root, 'folder'), { recursive: true });
    writeFileSync(path.join(root, 'file.txt'), 'x');
    const outside = path.join(dataDir, 'outside');
    mkdirSync(outside);
    const linked = tryLink(outside, path.join(root, 'link'));

    const kinds = Object.fromEntries(
      (await store.listWorkspaceFolders()).map((entry) => [entry.name, entry.kind]),
    );

    expect(kinds).toEqual({
      folder: 'directory',
      'file.txt': 'file',
      ...(linked ? { link: 'other' } : {}),
    });
  });

  it('lists nothing for a folder that does not exist', async () => {
    const { store } = setup();

    expect(await store.listFolder(WS1)).toEqual([]);
    expect(await store.listWorkspaceFolders()).toEqual([]);
  });

  it('reports the modification time of a file', async () => {
    const { store, root } = setup();
    await store.write(WS1, imageIdOf(1), bytes);
    const file = path.join(root, WS1, `${imageIdOf(1)}.webp`);
    utimesSync(file, new Date(1_000_000), new Date(1_000_000));

    const [entry] = await store.listFolder(WS1);

    expect(entry?.mtimeMs).toBe(1_000_000);
  });
});

describe('removeStoredFile', () => {
  it('removes a <uuid>.webp and a <uuid>.tmp', async () => {
    const { store, root } = setup();
    mkdirSync(path.join(root, WS1), { recursive: true });
    writeFileSync(path.join(root, WS1, `${imageIdOf(1)}.webp`), 'x');
    writeFileSync(path.join(root, WS1, `${imageIdOf(2)}.tmp`), 'x');

    const results = [
      await store.removeStoredFile(WS1, `${imageIdOf(1)}.webp`),
      await store.removeStoredFile(WS1, `${imageIdOf(2)}.tmp`),
    ];

    expect([results, readdirSync(path.join(root, WS1))]).toEqual([[true, true], []]);
  });

  it('leaves a name of another form alone', async () => {
    const { store, root } = setup();
    mkdirSync(path.join(root, WS1), { recursive: true });
    writeFileSync(path.join(root, WS1, 'notes.txt'), 'x');

    const removed = await store.removeStoredFile(WS1, 'notes.txt');

    expect([removed, existsSync(path.join(root, WS1, 'notes.txt'))]).toEqual([false, true]);
  });

  it('does not delete a folder named like a stored file', async () => {
    const { store, root } = setup();
    const folder = path.join(root, WS1, `${imageIdOf(1)}.webp`);
    mkdirSync(folder, { recursive: true });

    const removed = await store.removeStoredFile(WS1, `${imageIdOf(1)}.webp`);

    expect([removed, existsSync(folder)]).toEqual([false, true]);
  });

  it('answers false for a file that does not exist', async () => {
    const { store } = setup();

    expect(await store.removeStoredFile(WS1, `${imageIdOf(1)}.webp`)).toBe(false);
  });
});

describe('removeFolder', () => {
  it('removes a real folder and its files', async () => {
    const { store, root } = setup();
    await store.write(WS1, imageIdOf(1), bytes);

    const removed = await store.removeFolder(WS1);

    expect([removed, existsSync(path.join(root, WS1))]).toEqual([true, false]);
  });

  it('answers false for a folder that does not exist', async () => {
    const { store } = setup();

    expect(await store.removeFolder(WS1)).toBe(false);
  });

  it('does not follow a link that stands in for the folder', async () => {
    const { store, root, dataDir } = setup();
    const outside = path.join(dataDir, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'keep.txt'), 'x');
    mkdirSync(root, { recursive: true });
    if (!tryLink(outside, path.join(root, WS1))) return;

    const removed = await store.removeFolder(WS1);

    expect([removed, existsSync(path.join(outside, 'keep.txt'))]).toEqual([false, true]);
  });

  it('removes stored file names only and keeps the folder when a foreign file is in it', async () => {
    const { store, root } = setup();
    await store.write(WS1, imageIdOf(1), bytes);
    writeFileSync(path.join(root, WS1, `${imageIdOf(2)}.tmp`), 'x');
    writeFileSync(path.join(root, WS1, 'notes.txt'), 'x');

    await expect(store.removeFolder(WS1)).rejects.toThrow();

    expect(readdirSync(path.join(root, WS1))).toEqual(['notes.txt']);
  });

  it('keeps a folder that holds a subfolder (the removal of the folder fails)', async () => {
    const { store, root } = setup();
    mkdirSync(path.join(root, WS1, 'inner'), { recursive: true });

    await expect(store.removeFolder(WS1)).rejects.toThrow();
    expect(existsSync(path.join(root, WS1, 'inner'))).toBe(true);
  });
});
