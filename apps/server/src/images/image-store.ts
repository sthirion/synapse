import { randomUUID } from 'node:crypto';
import { accessSync, constants, mkdirSync } from 'node:fs';
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STORED_FILE_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|tmp)$/i;

export const IMAGES_FOLDER = 'images';
export const IMAGE_EXTENSION = '.webp';
export const TEMP_EXTENSION = '.tmp';

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/** True for the names the server writes into a workspace folder: `<uuid>.webp` and `<uuid>.tmp`. */
export function isStoredFileName(name: string): boolean {
  return STORED_FILE_PATTERN.test(name);
}

/** What `lstat` says about an entry: a symbolic link or anything else is `other` and never touched. */
export interface StoreEntry {
  name: string;
  kind: 'file' | 'directory' | 'other';
  mtimeMs: number;
}

/** The only code that touches the image files under `DATA_DIR/images`. */
export interface ImageStore {
  /** Creates `DATA_DIR/images` and proves it is writable; throws when it is not. */
  ensureReady(): void;
  /** Writes to `<uuid>.tmp` in the workspace folder, then renames to `<imageId>.webp`. */
  write(workspaceId: string, imageId: string, bytes: Buffer): Promise<void>;
  /** The stored bytes, or `undefined` when the id is malformed or the file is missing. */
  read(workspaceId: string, imageId: string): Promise<Buffer | undefined>;
  /** Copies a stored file into another workspace under a new id; false when the source is missing. */
  copy(
    sourceWorkspaceId: string,
    sourceImageId: string,
    targetWorkspaceId: string,
    targetImageId: string,
  ): Promise<boolean>;
  /** Removes the file; a file that is already gone is not an error. */
  remove(workspaceId: string, imageId: string): Promise<void>;
  /** The entries of `DATA_DIR/images`, as `lstat` reports them. */
  listWorkspaceFolders(): Promise<StoreEntry[]>;
  /** The entries of one workspace folder; empty when it does not exist. */
  listFolder(workspaceId: string): Promise<StoreEntry[]>;
  /** Removes a regular file named `<uuid>.webp` or `<uuid>.tmp`; anything else is left alone. */
  removeStoredFile(workspaceId: string, fileName: string): Promise<boolean>;
  /** Removes the regular files of a real folder, then the folder; other entries stay (and so does it). */
  removeFolder(workspaceId: string): Promise<boolean>;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export function createImageStore(dataDir: string): ImageStore {
  const root = path.join(dataDir, IMAGES_FOLDER);

  /** Paths come from ids checked here, never from client text. */
  const folderOf = (workspaceId: string): string => {
    if (!isUuid(workspaceId)) throw new Error('Invalid workspace id for a stored image.');
    return path.join(root, workspaceId);
  };
  const fileOf = (workspaceId: string, imageId: string): string => {
    if (!isUuid(imageId)) throw new Error('Invalid image id for a stored image.');
    return path.join(folderOf(workspaceId), `${imageId}${IMAGE_EXTENSION}`);
  };

  const removeQuietly = async (file: string): Promise<void> => {
    try {
      await unlink(file);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  };

  const writeAtomically = async (
    workspaceId: string,
    imageId: string,
    bytes: Buffer,
  ): Promise<void> => {
    const target = fileOf(workspaceId, imageId);
    const temp = path.join(path.dirname(target), `${randomUUID()}${TEMP_EXTENSION}`);
    await mkdir(path.dirname(target), { recursive: true });
    try {
      await writeFile(temp, bytes, { flag: 'wx' });
      await rename(temp, target);
    } catch (error) {
      // Best effort: the original error is the one to report; a stray temp file is cleaned later.
      await removeQuietly(temp).catch(() => undefined);
      throw error;
    }
  };

  const entriesOf = async (folder: string): Promise<StoreEntry[]> => {
    let names: string[];
    try {
      names = await readdir(folder);
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
    const entries: StoreEntry[] = [];
    for (const name of names) {
      try {
        const info = await lstat(path.join(folder, name));
        const kind = info.isFile() ? 'file' : info.isDirectory() ? 'directory' : 'other';
        entries.push({ name, kind, mtimeMs: info.mtimeMs });
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    }
    return entries;
  };

  const isRegularFile = async (file: string): Promise<boolean> => {
    try {
      return (await lstat(file)).isFile();
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  };

  return {
    ensureReady() {
      mkdirSync(root, { recursive: true });
      accessSync(root, constants.R_OK | constants.W_OK);
    },

    write: writeAtomically,

    async read(workspaceId, imageId) {
      if (!isUuid(workspaceId) || !isUuid(imageId)) return undefined;
      try {
        return await readFile(fileOf(workspaceId, imageId));
      } catch (error) {
        if (isMissing(error)) return undefined;
        throw error;
      }
    },

    async copy(sourceWorkspaceId, sourceImageId, targetWorkspaceId, targetImageId) {
      let bytes: Buffer;
      try {
        bytes = await readFile(fileOf(sourceWorkspaceId, sourceImageId));
      } catch (error) {
        if (isMissing(error)) return false;
        throw error;
      }
      await writeAtomically(targetWorkspaceId, targetImageId, bytes);
      return true;
    },

    remove: (workspaceId, imageId) => removeQuietly(fileOf(workspaceId, imageId)),

    listWorkspaceFolders: () => entriesOf(root),

    listFolder: (workspaceId) => entriesOf(folderOf(workspaceId)),

    async removeStoredFile(workspaceId, fileName) {
      if (!isStoredFileName(fileName)) return false;
      const file = path.join(folderOf(workspaceId), fileName);
      if (!(await isRegularFile(file))) return false;
      await removeQuietly(file);
      return true;
    },

    async removeFolder(workspaceId) {
      const folder = folderOf(workspaceId);
      let info;
      try {
        info = await lstat(folder);
      } catch (error) {
        if (isMissing(error)) return false;
        throw error;
      }
      if (!info.isDirectory()) return false;
      for (const entry of await entriesOf(folder)) {
        // Foreign names stay; rmdir then fails on the non-empty folder and the job logs a warning.
        if (entry.kind === 'file' && isStoredFileName(entry.name))
          await removeQuietly(path.join(folder, entry.name));
      }
      await rmdir(folder);
      return true;
    },
  };
}
