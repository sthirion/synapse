import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { imageUploadResponse, type ImageUploadResponse } from '@synapse/shared';
import sharp from 'sharp';
import { expect } from 'vitest';
import {
  call,
  createLibraryWorld,
  errorOf,
  newLibrary,
  type Library,
  type Who,
  type World,
} from '../presentations/presentation-http-test-support.js';
import { PresentationCopyLimiter } from '../presentations/presentation-copy-limiter.js';
import { TEST_ORIGIN } from '../test-support.js';
import { createSharpPipeline, type ImagePipeline } from './image-pipeline.js';
import { ImageReferenceRegistry } from './image-references.js';
import { createImageStore, type ImageStore } from './image-store.js';
import { ImageUploadLimiter } from './image-upload-limiter.js';

/** Shared by the image integration specs only (excluded from the build). */
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

export interface Part {
  name: string;
  data: Buffer | string;
  /** Present for a file part. */
  filename?: string;
  type?: string;
}

/** A hand-built multipart body, so a test controls the exact shape. */
export function multipart(parts: Part[], boundary = 'synapse-spec-boundary') {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const disposition =
      part.filename === undefined
        ? `form-data; name="${part.name}"`
        : `form-data; name="${part.name}"; filename="${part.filename}"`;
    const type = part.type === undefined ? '' : `Content-Type: ${part.type}\r\n`;
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: ${disposition}\r\n${type}\r\n`));
    chunks.push(Buffer.isBuffer(part.data) ? part.data : Buffer.from(part.data));
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

export const filePart = (data: Buffer, filename = 'ignored.jpg', type = 'image/jpeg'): Part => ({
  name: 'file',
  data,
  filename,
  type,
});

export const solid = (width: number, height: number, channels: 3 | 4 = 3, red = 200) =>
  sharp({ create: { width, height, channels, background: { r: red, g: 40, b: 40, alpha: 0.5 } } });

/** A small PNG that differs per `n` in size and color, so each is a new image after the WebP step. */
export const pngOf = (n: number): Promise<Buffer> =>
  solid(10 + n, 16 + (n % 7), 3, (n * 53) % 256)
    .png()
    .toBuffer();

/** A JPEG of random pixels (big file) with an EXIF orientation and a GPS tag. */
export async function noisyJpegWithGps(
  width: number,
  height: number,
  orientation: number,
): Promise<Buffer> {
  return sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 90 })
    .withMetadata({ orientation })
    .withExifMerge({ IFD3: { GPSLatitudeRef: 'N' } })
    .toBuffer();
}

export async function animatedWebp(): Promise<Buffer> {
  const red = await solid(20, 20).raw().toBuffer();
  const blue = await sharp({ create: { width: 20, height: 20, channels: 3, background: 'blue' } })
    .raw()
    .toBuffer();
  const gif = await sharp(Buffer.concat([red, blue]), {
    raw: { width: 20, height: 40, channels: 3, pageHeight: 20 },
  })
    .gif({ delay: [100, 100], loop: 0 })
    .toBuffer();
  return sharp(gif, { animated: true }).webp().toBuffer();
}

export const sha256Hex = (bytes: Buffer): string =>
  createHash('sha256').update(bytes).digest('hex');

/** The pipeline the app gets: the real one, a stub a test installs, and a count of sharp calls. */
export interface SwitchablePipeline extends ImagePipeline {
  sharpCalls: number;
  /** Sizes of the inputs that reached the pipeline. */
  sizes: number[];
  use(process: ImagePipeline['process']): void;
  useReal(): void;
}

function switchablePipeline(): SwitchablePipeline {
  const factory = ((...args: Parameters<typeof sharp>) => {
    pipeline.sharpCalls += 1;
    return sharp(...args);
  }) as typeof sharp;
  const real = createSharpPipeline(factory);
  let impl: ImagePipeline['process'] = (input) => real.process(input);
  const pipeline: SwitchablePipeline = {
    sharpCalls: 0,
    sizes: [],
    process(input) {
      pipeline.sizes.push(input.length);
      return impl(input);
    },
    use(process) {
      impl = process;
    },
    useReal() {
      impl = (input) => real.process(input);
    },
  };
  return pipeline;
}

/** The real store with a replaceable `write` and a record of every `read`. */
export interface SwitchableStore extends ImageStore {
  readCalls: [string, string][];
  useWrite(write: ImageStore['write']): void;
  useRemove(remove: ImageStore['remove']): void;
  useCopy(copy: ImageStore['copy']): void;
  reset(): void;
}

function switchableStore(real: ImageStore): SwitchableStore {
  let write = real.write;
  let remove = real.remove;
  let copy = real.copy;
  const store: SwitchableStore = {
    ...real,
    readCalls: [],
    write: (...args) => write(...args),
    remove: (...args) => remove(...args),
    copy: (...args) => copy(...args),
    read(workspaceId, imageId) {
      store.readCalls.push([workspaceId, imageId]);
      return real.read(workspaceId, imageId);
    },
    useWrite(next) {
      write = next;
    },
    useRemove(next) {
      remove = next;
    },
    useCopy(next) {
      copy = next;
    },
    reset() {
      write = real.write;
      remove = real.remove;
      copy = real.copy;
      store.readCalls.length = 0;
    },
  };
  return store;
}

export interface ImageWorld {
  w: World;
  lib: Library;
  dataDir: string;
  /** The limiter's clock; advance it to expire the rolling hour. */
  clock: { now: number };
  limiter: ImageUploadLimiter | false;
  /** The duplicate and copy limiter on the same clock; `undefined` when off or the app default. */
  copyLimiter: CountingCopyLimiter | undefined;
  pipeline: SwitchablePipeline;
  store: SwitchableStore;
  /** The registry given to `createApp`; the cleanup job of a test is built on the same one. */
  registry: ImageReferenceRegistry;
  url: (workspaceId?: string) => string;
  upload: (
    who: Who | null,
    body: Buffer | string | undefined,
    options?: {
      workspaceId?: string;
      origin?: string | null;
      contentType?: string;
      headers?: Record<string, string>;
    },
  ) => Promise<Response>;
  uploadFile: (who: Who | null, file: Buffer, workspaceId?: string) => Promise<Response>;
  rowsOf: (workspaceId?: string) => ImageRowSql[];
  filesOf: (workspaceId?: string) => string[];
  /** Rows and files of a workspace, to prove a refused request changed nothing. */
  snapshot: (workspaceId?: string) => string;
  dispose: () => void;
}

export interface ImageRowSql {
  id: string;
  workspace_id: string;
  sha256: string;
  width: number;
  height: number;
  bytes: number;
  created_by: string | null;
  created_at: number;
}

/** The real copy limiter that also counts the requests it accepted (`counted`) and refused. */
export class CountingCopyLimiter extends PresentationCopyLimiter {
  counted = 0;
  refused = 0;

  override count(userId: string): void {
    try {
      super.count(userId);
    } catch (error) {
      this.refused += 1;
      throw error;
    }
    this.counted += 1;
  }
}

/** The real app with the real sharp pipeline, a limiter on a fake clock and its own `DATA_DIR`. */
export async function createImageWorld(
  options: { limiter?: boolean | 'app-default'; copyLimiter?: 'off' | 'on' | 'app-default' } = {},
): Promise<ImageWorld> {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'synapse-image-spec-'));
  const clock = { now: Date.now() };
  const copyMode = options.copyLimiter ?? 'off';
  const copyLimiter =
    copyMode === 'on' ? new CountingCopyLimiter({ now: () => clock.now }) : undefined;
  // 'app-default' gives `createApp` no limiter option at all; its own default applies.
  const appDefault = options.limiter === 'app-default';
  const limiter =
    options.limiter === false || appDefault
      ? false
      : new ImageUploadLimiter({ now: () => clock.now });
  const pipeline = switchablePipeline();
  const store = switchableStore(createImageStore(dataDir));
  const registry = new ImageReferenceRegistry();
  const w = await createLibraryWorld({
    dataDir,
    imageUploadLimiter: appDefault ? 'app-default' : limiter,
    presentationCopyLimiter: copyMode === 'app-default' ? 'app-default' : (copyLimiter ?? false),
    imagePipeline: pipeline,
    imageStore: store,
    imageReferences: registry,
  });
  const lib = await newLibrary(w);

  const url = (workspaceId = lib.id): string => `/api/workspaces/${workspaceId}/images`;
  const rowsOf = (workspaceId = lib.id): ImageRowSql[] =>
    w.h.queryAll<ImageRowSql>('SELECT * FROM images WHERE workspace_id = ?', workspaceId);
  const filesOf = (workspaceId = lib.id): string[] => {
    const folder = path.join(dataDir, 'images', workspaceId);
    return existsSync(folder) ? readdirSync(folder).sort() : [];
  };

  const upload: ImageWorld['upload'] = (who, body, opts = {}) => {
    const headers: Record<string, string> = { ...opts.headers };
    if (opts.origin !== null) headers['Origin'] = opts.origin ?? TEST_ORIGIN;
    if (who) headers['Cookie'] = w.people[who].cookie;
    if (opts.contentType) headers['Content-Type'] = opts.contentType;
    return w.h.send(url(opts.workspaceId), {
      method: 'POST',
      headers,
      ...(body === undefined
        ? {}
        : { body: typeof body === 'string' ? body : new Uint8Array(body) }),
    });
  };
  const uploadFile: ImageWorld['uploadFile'] = (who, file, workspaceId) => {
    const { body, contentType } = multipart([filePart(file)]);
    return upload(who, body, { contentType, ...(workspaceId ? { workspaceId } : {}) });
  };

  return {
    w,
    lib,
    dataDir,
    clock,
    limiter,
    copyLimiter,
    pipeline,
    store,
    registry,
    url,
    upload,
    uploadFile,
    rowsOf,
    filesOf,
    snapshot: (workspaceId = lib.id) =>
      JSON.stringify({ rows: rowsOf(workspaceId), files: filesOf(workspaceId) }),
    dispose: () => rmSync(dataDir, { recursive: true, force: true }),
  };
}

/** Asserts a `201` and returns the parsed `imageUploadResponse` image. */
export async function created(response: Response): Promise<ImageUploadResponse['image']> {
  expect(response.status).toBe(201);
  return imageUploadResponse.parse(await response.json()).image;
}

export async function expectError(response: Response, status: number, code: string): Promise<void> {
  expect([response.status, (await errorOf(response)).code]).toEqual([status, code]);
}

/** Inserts an image row of the given size with no file: a filler for quota tests. */
export function insertFiller(world: ImageWorld, bytes: number, workspaceId = world.lib.id): string {
  const id = randomUUID();
  world.w.h.sqlite
    .prepare(
      'INSERT INTO images (id, workspace_id, sha256, width, height, bytes, created_by, created_at) VALUES (?, ?, ?, 1, 1, ?, ?, ?)',
    )
    .run(
      id,
      workspaceId,
      randomBytes(32).toString('hex'),
      bytes,
      world.w.people.owner.id,
      world.clock.now,
    );
  return id;
}

export { call, newLibrary };
