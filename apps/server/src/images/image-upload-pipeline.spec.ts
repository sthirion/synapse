import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { WORKSPACE_IMAGE_QUOTA_BYTES, imageUrl } from '@synapse/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { errorOf } from '../presentations/presentation-http-test-support.js';
import { logEntries } from '../test-support.js';
import { createSharpPipeline } from './image-pipeline.js';
import { createImageStore } from './image-store.js';
import {
  DAY,
  animatedWebp,
  call,
  created,
  createImageWorld,
  expectError,
  insertFiller,
  newLibrary,
  noisyJpegWithGps,
  pngOf,
  sha256Hex,
  solid,
  type ImageWorld,
} from './image-spec-support.js';

let iw: ImageWorld;

beforeAll(async () => {
  // No limiter: the default of the harness (`imageUploadLimiter: false`).
  iw = await createImageWorld({ limiter: false });
}, 120_000);

afterAll(() => iw.dispose());

beforeEach(() => {
  iw.pipeline.useReal();
  iw.pipeline.sizes.length = 0;
  iw.pipeline.sharpCalls = 0;
  iw.store.reset();
});

const serve = async (imageId: string, workspaceId = iw.lib.id): Promise<Buffer> => {
  const response = await call(iw.w, 'viewer', 'GET', `${iw.url(workspaceId)}/${imageId}`);
  expect(response.status).toBe(200);
  return Buffer.from(await response.arrayBuffer());
};

describe('POST /images pipeline (AC-5)', () => {
  it('stores a rotated JPEG with GPS as upright WebP without EXIF, XMP or GPS data and fills the row', async () => {
    // Given
    const jpeg = await noisyJpegWithGps(1400, 1000, 6);
    const raw = await sharp(jpeg).metadata();
    expect([raw.width, raw.height, raw.orientation, raw.exif === undefined]).toEqual([
      1400,
      1000,
      6,
      false,
    ]);

    // When
    const image = await created(await iw.uploadFile('editor', jpeg));

    // Then
    expect([image.width, image.height]).toEqual([1000, 1400]);
    expect(image.url).toBe(imageUrl(iw.lib.id, image.id));
    const stored = await serve(image.id);
    const meta = await sharp(stored).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 1000, 1400]);
    expect([meta.exif, meta.xmp, meta.orientation]).toEqual([undefined, undefined, undefined]);
    const row = iw.rowsOf().find((candidate) => candidate.id === image.id);
    expect(row).toMatchObject({
      workspace_id: iw.lib.id,
      sha256: sha256Hex(stored),
      width: 1000,
      height: 1400,
      bytes: stored.length,
      created_by: iw.w.people.editor.id,
    });
    expect(Math.abs((row?.created_at ?? 0) - Date.now())).toBeLessThan(DAY);
  });

  it('stores a PNG with transparency as WebP at its own size with an alpha channel', async () => {
    // Given
    const png = await solid(400, 300, 4, 11).png().toBuffer();

    // When
    const image = await created(await iw.uploadFile('editor', png));

    // Then
    const meta = await sharp(await serve(image.id)).metadata();
    expect([image.width, image.height, meta.width, meta.height, meta.hasAlpha]).toEqual([
      400,
      300,
      400,
      300,
      true,
    ]);
  });

  it('stores a single-frame WebP under 1,920 px at its own size', async () => {
    // Given
    const webp = await solid(120, 80, 3, 12).webp().toBuffer();

    // When
    const image = await created(await iw.uploadFile('editor', webp));

    // Then
    const stored = await sharp(await serve(image.id)).metadata();
    expect([image.width, image.height, stored.format, stored.width, stored.height]).toEqual([
      120,
      80,
      'webp',
      120,
      80,
    ]);
    const onDisk = readFileSync(path.join(iw.dataDir, 'images', iw.lib.id, `${image.id}.webp`));
    expect((await sharp(onDisk).metadata()).format).toBe('webp');
  });

  it('resizes a 4,000 x 2,000 PNG to 1,920 x 960 in the file, the row and the response', async () => {
    // Given
    const png = await solid(4000, 2000, 3, 13).png().toBuffer();

    // When
    const image = await created(await iw.uploadFile('editor', png));

    // Then
    const meta = await sharp(await serve(image.id)).metadata();
    const row = iw.rowsOf().find((candidate) => candidate.id === image.id);
    expect([image.width, image.height, meta.width, meta.height, row?.width, row?.height]).toEqual([
      1920, 960, 1920, 960, 1920, 960,
    ]);
  });

  it('answers 415 when the processing times out, writes nothing and leaves the workspace usable', async () => {
    // Given
    iw.pipeline.use(() =>
      Promise.reject(new Error('timed out after 10 seconds: secret-timeout-detail')),
    );
    const before = iw.snapshot();

    // When
    const response = await iw.uploadFile('editor', await pngOf(14));

    // Then
    await expectError(response, 415, 'unsupported_image');
    expect(iw.snapshot()).toBe(before);
    expect(await response.clone().text()).not.toContain('secret-timeout-detail');
    expect(iw.w.h.lines.join('\n')).not.toContain('secret-timeout-detail');
    iw.pipeline.useReal();
    await created(await iw.uploadFile('editor', await pngOf(14)));
  });

  it('creates the workspace folder on the first upload and writes the file before the row', async () => {
    // Given
    const fresh = await newLibrary(iw.w);
    expect(iw.filesOf(fresh.id)).toEqual([]);
    const seen: { fileExists: boolean; rowExists: boolean; tempLeft: boolean }[] = [];
    iw.store.useWrite(async (workspaceId, imageId, bytes) => {
      await createImageStore(iw.dataDir).write(workspaceId, imageId, bytes);
      const files = iw.filesOf(workspaceId);
      seen.push({
        fileExists: files.includes(`${imageId}.webp`),
        rowExists: iw.rowsOf(workspaceId).some((row) => row.id === imageId),
        tempLeft: files.some((name) => name.endsWith('.tmp')),
      });
    });

    // When
    const image = await created(await iw.uploadFile('editor', await pngOf(15), fresh.id));

    // Then
    expect(seen).toEqual([{ fileExists: true, rowExists: false, tempLeft: false }]);
    expect(iw.filesOf(fresh.id)).toEqual([`${image.id}.webp`]);
    expect(iw.rowsOf(fresh.id)).toHaveLength(1);
  });
});

describe('POST /images refused images (AC-6)', () => {
  const tiff = () => solid(10, 10).tiff().toBuffer();
  const refused: [string, () => Promise<Buffer>, boolean][] = [
    ['a text file named photo.jpg', () => Promise.resolve(Buffer.from('just some text')), false],
    ['an empty file', () => Promise.resolve(Buffer.alloc(0)), false],
    [
      'a GIF',
      () => Promise.resolve(Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1')),
      false,
    ],
    [
      'an SVG',
      () => Promise.resolve(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')),
      false,
    ],
    ['a TIFF', tiff, false],
    [
      'an AVIF image',
      () => Promise.resolve(Buffer.from('\0\0\0\x1cftypavifmif1', 'latin1')),
      false,
    ],
    [
      'a HEIF image',
      () => Promise.resolve(Buffer.from('\0\0\0\x18ftypheic\0\0\0\0', 'latin1')),
      false,
    ],
    [
      'a truncated JPEG',
      async () => {
        const jpeg = await noisyJpegWithGps(600, 400, 1);
        return jpeg.subarray(0, Math.floor(jpeg.length / 2));
      },
      true,
    ],
    ['an animated WebP', animatedWebp, true],
    ['an 8,000 x 5,001 PNG', () => solid(8000, 5001).png().toBuffer(), true],
  ];

  it.each(refused)(
    '%s answers 415 unsupported_image and writes no file or row',
    async (name, make, decoderMayRun) => {
      // Given
      const before = iw.snapshot();
      const file = await make();

      // When
      const response = await iw.uploadFile('editor', file);

      // Then
      await expectError(response, 415, 'unsupported_image');
      expect(iw.snapshot()).toBe(before);
      if (!decoderMayRun)
        expect({ name, sharpCalls: iw.pipeline.sharpCalls }).toEqual({ name, sharpCalls: 0 });
    },
  );

  it('accepts a JPEG, a PNG and a WebP, the three types of ACCEPTED_IMAGE_TYPES', async () => {
    // Given
    const files = [
      await solid(30, 20, 3, 21).jpeg().toBuffer(),
      await solid(30, 20, 3, 22).png().toBuffer(),
      await solid(30, 20, 3, 23).webp().toBuffer(),
    ];

    // When
    const responses = [];
    for (const file of files) responses.push(await iw.uploadFile('editor', file));

    // Then
    expect(responses.map((response) => response.status)).toEqual([201, 201, 201]);
  });
});

describe('POST /images reuse (AC-7)', () => {
  it('returns the same image for the same file, with one row, one file and a refreshed created_at', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    const file = await pngOf(31);
    const first = await created(await iw.uploadFile('editor', file, lib.id));
    iw.w.h.sqlite
      .prepare('UPDATE images SET created_at = ? WHERE id = ?')
      .run(Date.now() - 25 * 3_600_000, first.id);

    // When
    const second = await created(await iw.uploadFile('editor', file, lib.id));

    // Then
    expect(second).toEqual(first);
    expect(iw.rowsOf(lib.id)).toHaveLength(1);
    expect(iw.filesOf(lib.id)).toEqual([`${first.id}.webp`]);
    expect(Date.now() - (iw.rowsOf(lib.id)[0]?.created_at ?? 0)).toBeLessThan(DAY);
  });

  it('gives another workspace its own row and file with a different id', async () => {
    // Given
    const file = await pngOf(32);
    const inFirst = await created(await iw.uploadFile('editor', file));
    const other = await newLibrary(iw.w);

    // When
    const inOther = await created(await iw.uploadFile('owner', file, other.id));

    // Then
    expect(inOther.id).not.toBe(inFirst.id);
    expect(iw.filesOf(other.id)).toEqual([`${inOther.id}.webp`]);
  });

  it('converges two concurrent uploads of the same file on one row and one file', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    const file = await pngOf(33);
    // Both uploads must have finished processing before either one inserts its row.
    const real = createSharpPipeline();
    let entered = 0;
    let openGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    iw.pipeline.use(async (input) => {
      entered += 1;
      if (entered === 2) openGate();
      await gate;
      return real.process(input);
    });

    // When
    const [a, b] = await Promise.all([
      iw.uploadFile('editor', file, lib.id),
      iw.uploadFile('owner', file, lib.id),
    ]);

    // Then
    const first = await created(a);
    expect(await created(b)).toEqual(first);
    expect(entered).toBe(2);
    expect(iw.rowsOf(lib.id)).toHaveLength(1);
    // No second .webp and no .tmp is left behind.
    expect(iw.filesOf(lib.id)).toEqual([`${first.id}.webp`]);
  });

  it('answers 201 with the existing id for a stored file when the workspace is at its quota', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    const file = await pngOf(34);
    const first = await created(await iw.uploadFile('editor', file, lib.id));
    const used = iw.rowsOf(lib.id).reduce((sum, row) => sum + row.bytes, 0);
    insertFiller(iw, WORKSPACE_IMAGE_QUOTA_BYTES - used, lib.id);

    // When
    const again = await created(await iw.uploadFile('editor', file, lib.id));

    // Then
    expect(again.id).toBe(first.id);
  });
});

describe('POST /images storage quota (AC-8)', () => {
  const storedSize = async (png: Buffer): Promise<number> =>
    (await createSharpPipeline().process(png)).bytes.length;

  it('accepts a file that makes the sum exactly 209,715,200 bytes', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    const png = await pngOf(41);
    insertFiller(iw, WORKSPACE_IMAGE_QUOTA_BYTES - (await storedSize(png)), lib.id);

    // When
    const response = await iw.uploadFile('editor', png, lib.id);

    // Then
    await created(response);
  });

  it('answers 409 storage_quota_exceeded for one byte more and leaves rows and files unchanged', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    const png = await pngOf(42);
    insertFiller(iw, WORKSPACE_IMAGE_QUOTA_BYTES - (await storedSize(png)) + 1, lib.id);
    const before = iw.snapshot(lib.id);

    // When
    const response = await iw.uploadFile('editor', png, lib.id);

    // Then
    await expectError(response, 409, 'storage_quota_exceeded');
    expect(iw.snapshot(lib.id)).toBe(before);
  });

  it('lets only one of two concurrent uploads in when there is room for one', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    const [first, second] = [await pngOf(43), await pngOf(44)];
    const room = Math.max(await storedSize(first), await storedSize(second));
    insertFiller(iw, WORKSPACE_IMAGE_QUOTA_BYTES - room, lib.id);

    // When
    const responses = await Promise.all([
      iw.uploadFile('editor', first, lib.id),
      iw.uploadFile('owner', second, lib.id),
    ]);

    // Then
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(iw.rowsOf(lib.id)).toHaveLength(2);
    expect(iw.filesOf(lib.id)).toHaveLength(1);
  });
});

describe('GET /images/:imageId (AC-11)', () => {
  it('serves the stored bytes with the fixed headers', async () => {
    // Given
    const image = await created(await iw.uploadFile('editor', await pngOf(51)));

    // When
    const response = await call(iw.w, 'viewer', 'GET', `${iw.url()}/${image.id}`);

    // Then
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes).toEqual(
      readFileSync(path.join(iw.dataDir, 'images', iw.lib.id, `${image.id}.webp`)),
    );
    expect([
      response.headers.get('Content-Type'),
      response.headers.get('Content-Length'),
      response.headers.get('Cache-Control'),
      response.headers.get('X-Content-Type-Options'),
    ]).toEqual([
      'image/webp',
      String(bytes.length),
      'private, max-age=31536000, immutable',
      'nosniff',
    ]);
  });

  it('answers 404 image_not_found for the image of another workspace of the caller, an unknown UUID and malformed ids, reading no file', async () => {
    // Given
    const other = await newLibrary(iw.w);
    const foreign = await created(await iw.uploadFile('owner', await pngOf(52), other.id));
    mkdirSync(path.join(iw.dataDir, 'images'), { recursive: true });
    writeFileSync(path.join(iw.dataDir, 'images', 'outside.webp'), 'must never be served');
    iw.store.reset();

    // When
    const ids = [
      foreign.id,
      '20000000-0000-4000-8000-0000000000fe',
      'abc',
      '..%2F..',
      '..%2Foutside',
    ];
    const answers = [];
    for (const id of ids) answers.push(await call(iw.w, 'owner', 'GET', `${iw.url()}/${id}`));

    // Then
    for (const answer of answers) await expectError(answer, 404, 'image_not_found');
    expect(iw.store.readCalls).toEqual([]);
  });

  it('answers 404 and one warn image_file_missing with workspaceId and imageId only when the file is gone', async () => {
    // Given
    const image = await created(await iw.uploadFile('editor', await pngOf(53)));
    rmSync(path.join(iw.dataDir, 'images', iw.lib.id, `${image.id}.webp`));
    const before = logEntries(iw.w.h, 'image_file_missing').length;

    // When
    const response = await call(iw.w, 'viewer', 'GET', `${iw.url()}/${image.id}`);

    // Then
    await expectError(response, 404, 'image_not_found');
    const entries = logEntries(iw.w.h, 'image_file_missing');
    expect(entries).toHaveLength(before + 1);
    expect(Object.keys(entries.at(-1) ?? {}).sort()).toEqual(
      ['imageId', 'level', 'msg', 'time', 'workspaceId'].sort(),
    );
  });
});

describe('POST /images errors and logs (AC-17)', () => {
  it('answers 500 internal_error for a disk error and leaves no file or row', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    // A file where the workspace folder belongs: the store cannot write, like a disk error.
    // That no temp file survives a failed write or rename is proved by the unit tests in
    // image-store.test.ts; here no folder exists, so only the 500 and the empty tables are visible.
    mkdirSync(path.join(iw.dataDir, 'images'), { recursive: true });
    writeFileSync(path.join(iw.dataDir, 'images', lib.id), 'not a folder');

    // When
    const response = await iw.uploadFile('editor', await pngOf(61), lib.id);

    // Then
    await expectError(response, 500, 'internal_error');
    expect(iw.rowsOf(lib.id)).toEqual([]);
    expect(await response.clone().text()).not.toMatch(/ENOTDIR|EEXIST|images/);
  });

  it('logs image_uploaded once with ids and counts only, and nothing of the file or its EXIF', async () => {
    // Given
    const jpeg = await noisyJpegWithGps(300, 200, 6);
    const before = logEntries(iw.w.h, 'image_uploaded').length;

    // When
    const image = await created(await iw.uploadFile('editor', jpeg));

    // Then
    const entries = logEntries(iw.w.h, 'image_uploaded');
    expect(entries).toHaveLength(before + 1);
    const entry = entries.at(-1) ?? {};
    expect(Object.keys(entry).sort()).toEqual(
      [
        'bytes',
        'imageId',
        'level',
        'msg',
        'requestId',
        'reused',
        'time',
        'userId',
        'workspaceId',
      ].sort(),
    );
    expect(entry).toMatchObject({ imageId: image.id, workspaceId: iw.lib.id, reused: false });
    expect(iw.w.h.lines.join('\n')).not.toMatch(/ignored\.jpg|image\/jpeg|GPSLatitude/);
  });

  it('keeps the decoder message out of the refusal body and the log', async () => {
    // When
    const response = await iw.uploadFile(
      'editor',
      Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('not a jpeg body')]),
    );

    // Then
    const error = await errorOf(response);
    expect([response.status, error.code]).toEqual([415, 'unsupported_image']);
    expect(JSON.stringify(error)).not.toMatch(/Input|buffer|corrupt|vips|jpeg/i);
    expect(iw.w.h.lines.join('\n')).not.toMatch(/vips|Input buffer|corrupt/i);
  });

  it('serves more than 30 uploads of one user when the limiter is off (default imageUploadLimiter false)', async () => {
    // Given
    const file = await pngOf(62);

    // When
    const statuses = [];
    for (let i = 0; i < 32; i += 1) statuses.push((await iw.uploadFile('editor', file)).status);

    // Then
    expect(new Set(statuses)).toEqual(new Set([201]));
  });
});
