import { mkdtempSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IMAGE_MAX_BYTES, imageUploadResponse, imageUrl } from '@synapse/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  FOREIGN_ORIGIN,
  call,
  createLibraryWorld,
  errorOf,
  newLibrary,
  type Library,
  type Who,
  type World,
} from '../presentations/presentation-http-test-support.js';
import { logEntries } from '../test-support.js';
import { UnsupportedImageError } from '../errors.js';
import type { ImagePipeline, ProcessedImage } from './image-pipeline.js';
import { ImageReferenceRegistry } from './image-references.js';
import { IMAGE_UPLOAD_BODY_LIMIT } from './image-routes.js';
import { ImageUploadLimiter } from './image-upload-limiter.js';
import { imageIdOf } from './image-test-support.js';

let dataDir: string;
let world: World;
let lib: Library;
const limiter = new ImageUploadLimiter();
const pipeline = {
  mode: 'echo' as 'echo' | 'refuse' | 'fail' | 'hold',
  sizes: [] as number[],
  held: [] as (() => void)[],
  running: 0,
  peak: 0,
};

const stub: ImagePipeline = {
  async process(input): Promise<ProcessedImage> {
    pipeline.sizes.push(input.length);
    pipeline.running += 1;
    pipeline.peak = Math.max(pipeline.peak, pipeline.running);
    try {
      if (pipeline.mode === 'refuse') throw new UnsupportedImageError();
      if (pipeline.mode === 'fail') throw new Error('decoder detail: secret-decoder-message');
      if (pipeline.mode === 'hold')
        await new Promise<void>((resolve) => pipeline.held.push(resolve));
      return { bytes: input, width: 40, height: 30 };
    } finally {
      pipeline.running -= 1;
    }
  },
};

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'synapse-routes-'));
  world = await createLibraryWorld({
    dataDir,
    imageUploadLimiter: limiter,
    imagePipeline: stub,
    imageReferences: new ImageReferenceRegistry(),
  });
  lib = await newLibrary(world);
}, 60_000);

afterAll(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

const url = (workspaceId = lib.id) => `/api/workspaces/${workspaceId}/images`;
let counter = 0;
/** Distinct bytes per call, so each upload is a new image. */
const uniqueBytes = (size = 64): Buffer => {
  counter += 1;
  return Buffer.concat([Buffer.from(`image-${counter}-`), Buffer.alloc(size, 7)]);
};

function formWith(
  parts: [string, Buffer | string][],
  fileName = 'photo-secret-name.jpg',
): FormData {
  const form = new FormData();
  for (const [name, value] of parts) {
    if (typeof value === 'string') form.append(name, value);
    else form.append(name, new Blob([new Uint8Array(value)], { type: 'image/jpeg' }), fileName);
  }
  return form;
}

function upload(
  who: Who | null,
  body: BodyInit | undefined,
  options: { workspaceId?: string; origin?: string | null; headers?: Record<string, string> } = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.origin !== null) headers['Origin'] = options.origin ?? 'http://localhost:3300';
  if (who) headers['Cookie'] = world.people[who].cookie;
  return world.h.send(url(options.workspaceId), {
    method: 'POST',
    headers,
    ...(body === undefined ? {} : { body }),
  });
}

const uploadFile = (who: Who | null, file: Buffer = uniqueBytes()) =>
  upload(who, formWith([['file', file]]));

const rowsOf = (workspaceId = lib.id) =>
  world.h.queryAll<{ id: string; bytes: number }>(
    'SELECT id, bytes FROM images WHERE workspace_id = ?',
    workspaceId,
  );

const filesOf = (workspaceId = lib.id): string[] => {
  const folder = path.join(dataDir, 'images', workspaceId);
  return existsSync(folder) ? readdirSync(folder) : [];
};

describe('POST /images: authorization', () => {
  it.each(['owner', 'admin', 'editor'] as const)('lets an %s upload', async (who) => {
    const response = await uploadFile(who);

    expect(response.status).toBe(201);
    const body = imageUploadResponse.parse(await response.json());
    expect(body.image.url).toBe(imageUrl(lib.id, body.image.id));
    expect([body.image.width, body.image.height]).toEqual([40, 30]);
    expect(filesOf()).toContain(`${body.image.id}.webp`);
  });

  it('lets the owner of a personal workspace upload', async () => {
    const personal = world.h.queryAll<{ id: string }>(
      "SELECT id FROM workspaces WHERE owner_user_id = ? AND kind = 'personal'",
      world.people.owner.id,
    )[0]?.id;

    const response = await upload('owner', formWith([['file', uniqueBytes()]]), {
      workspaceId: personal ?? '',
    });

    expect(response.status).toBe(201);
  });

  it('refuses a viewer with 403, writes nothing and consumes no rate limit', async () => {
    const rowsBefore = rowsOf().length;
    const filesBefore = filesOf().length;

    const response = await upload('viewer', Buffer.alloc(6_000_000), {
      headers: { 'Content-Type': 'application/json' },
    });

    expect((await errorOf(response)).code).toBe('forbidden');
    expect([rowsOf().length, filesOf().length]).toEqual([rowsBefore, filesBefore]);
    expect(limiter.inFlight(world.people.viewer.id)).toBe(0);
  });

  it('answers 404 workspace_not_found for a non-member and for unknown or malformed ids', async () => {
    const answers = await Promise.all([
      uploadFile('outsider'),
      upload('editor', formWith([['file', uniqueBytes()]]), {
        workspaceId: '00000000-0000-4000-8000-0000000000ee',
      }),
      upload('editor', formWith([['file', uniqueBytes()]]), { workspaceId: 'not-a-uuid' }),
    ]);

    expect(answers.map((r) => r.status)).toEqual([404, 404, 404]);
    expect((await Promise.all(answers.map((r) => errorOf(r)))).map((error) => error.code)).toEqual([
      'workspace_not_found',
      'workspace_not_found',
      'workspace_not_found',
    ]);
  });

  it('answers 401 without a session', async () => {
    const response = await uploadFile(null);

    expect((await errorOf(response)).code).toBe('unauthenticated');
  });

  it('answers 403 origin_rejected for another origin, before the session check', async () => {
    const response = await upload(null, formWith([['file', uniqueBytes()]]), {
      origin: FOREIGN_ORIGIN,
    });

    expect((await errorOf(response)).code).toBe('origin_rejected');
  });
});

describe('POST /images: body limits', () => {
  it('skips the global 102,400-byte limit for the upload route', async () => {
    const response = await uploadFile('editor', uniqueBytes(300_000));

    expect(response.status).toBe(201);
  });

  it('keeps the 102,400-byte limit on another workspace route', async () => {
    const response = await call(
      world,
      'editor',
      'POST',
      `/api/workspaces/${lib.id}/presentations`,
      {
        body: JSON.stringify({ title: 'x'.repeat(102_401) }),
      },
    );

    expect(response.status).toBe(413);
  });

  it('keeps the global limit for a path that only starts like the upload route', async () => {
    const response = await call(world, 'editor', 'POST', `${url()}/extra`, {
      body: 'x'.repeat(102_401),
      contentType: 'text/plain',
    });

    expect(response.status).toBe(413);
  });

  it('refuses a Content-Length over the route limit with 413 without parsing', async () => {
    pipeline.sizes.length = 0;

    const response = await upload('editor', formWith([['file', uniqueBytes()]]), {
      headers: { 'Content-Length': String(IMAGE_UPLOAD_BODY_LIMIT + 1) },
    });

    expect((await errorOf(response)).code).toBe('payload_too_large');
    expect(pipeline.sizes).toEqual([]);
  });

  it('refuses a streamed body over the limit and stops reading at the limit', async () => {
    let pulled = 0;
    const total = IMAGE_UPLOAD_BODY_LIMIT * 4;
    const chunk = new Uint8Array(65_536);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= total) return controller.close();
        pulled += chunk.length;
        controller.enqueue(chunk);
      },
    });

    const response = await world.h.send(url(), {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:3300',
        Cookie: world.people.editor.cookie,
        'Content-Type': 'multipart/form-data; boundary=x',
      },
      body: stream,
      duplex: 'half',
    } as RequestInit);

    expect(response.status).toBe(413);
    expect(pulled).toBeLessThan(total);
  });

  it('hands a file part of exactly 5,242,880 bytes to decoding', async () => {
    pipeline.sizes.length = 0;
    const file = Buffer.alloc(IMAGE_MAX_BYTES, 1);

    const response = await uploadFile('editor', file);

    expect([response.status, pipeline.sizes]).toEqual([201, [IMAGE_MAX_BYTES]]);
  });

  it('refuses a file part of 5,242,881 bytes inside the route limit with 413', async () => {
    pipeline.sizes.length = 0;

    const response = await uploadFile('editor', Buffer.alloc(IMAGE_MAX_BYTES + 1, 2));

    expect([response.status, pipeline.sizes]).toEqual([413, []]);
  });
});

describe('POST /images: multipart shape', () => {
  const bad: [string, () => Promise<Response>][] = [
    [
      'a JSON body',
      () => upload('editor', '{"file":1}', { headers: { 'Content-Type': 'application/json' } }),
    ],
    [
      'an empty body',
      () =>
        upload('editor', undefined, {
          headers: { 'Content-Type': 'multipart/form-data; boundary=x' },
        }),
    ],
    ['no content type', () => upload('editor', undefined)],
    [
      'malformed multipart',
      () =>
        upload('editor', 'garbage without boundaries', {
          headers: { 'Content-Type': 'multipart/form-data; boundary=x' },
        }),
    ],
    ['no file part', () => upload('editor', formWith([['other', Buffer.from('x')]]))],
    ['a file part that is a text field', () => upload('editor', formWith([['file', 'text']]))],
    [
      'two file parts',
      () =>
        upload(
          'editor',
          formWith([
            ['file', uniqueBytes()],
            ['file', uniqueBytes()],
          ]),
        ),
    ],
    [
      'a file part plus another part',
      () =>
        upload(
          'editor',
          formWith([
            ['file', uniqueBytes()],
            ['extra-part-name', 'extra-part-value'],
          ]),
        ),
    ],
  ];

  it.each(bad)('refuses %s with 400 and detail path file', async (_name, send) => {
    pipeline.sizes.length = 0;

    const response = await send();
    const error = await errorOf(response);

    expect(response.status).toBe(400);
    expect(error.code).toBe('validation_failed');
    expect(error.details?.map((detail) => detail.path)).toEqual(['file']);
    expect(JSON.stringify(error)).not.toMatch(/extra-part|garbage|text/);
    expect(pipeline.sizes).toEqual([]);
  });

  it('ignores the client file name and declared content type', async () => {
    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(uniqueBytes())], { type: 'text/x-evil' }),
      '../../evil.svg',
    );

    const response = await upload('editor', form);

    expect(response.status).toBe(201);
  });
});

describe('POST /images: errors and logging', () => {
  it('maps a pipeline refusal to 415 unsupported_image and writes nothing', async () => {
    pipeline.mode = 'refuse';
    const rowsBefore = rowsOf().length;
    const filesBefore = filesOf().length;

    const response = await uploadFile('editor');
    pipeline.mode = 'echo';

    expect([response.status, (await errorOf(response)).code]).toEqual([415, 'unsupported_image']);
    expect([rowsOf().length, filesOf().length]).toEqual([rowsBefore, filesBefore]);
    expect([limiter.inFlight(world.people.editor.id), limiter.globalSlotsHeld]).toEqual([0, 0]);
  });

  it('treats a body that breaks off mid-stream as a quiet outcome: no error log, slots released', async () => {
    const boundary = 'x-abort-boundary';
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a"\r\n\r\npartial`,
          ),
        );
      },
      pull() {
        throw new Error('connection reset secret-abort');
      },
    });
    const errorsBefore = logEntries(world.h, 'unhandled_error').length;

    const response = await world.h.send(url(), {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:3300',
        Cookie: world.people.editor.cookie,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      },
      body,
      duplex: 'half',
    } as RequestInit);

    expect(response.status).toBe(400);
    expect(logEntries(world.h, 'unhandled_error')).toHaveLength(errorsBefore);
    expect([limiter.inFlight(world.people.editor.id), limiter.globalSlotsHeld]).toEqual([0, 0]);
  });

  it('still answers 500 and logs an unexpected failure of the handler itself', async () => {
    const errorsBefore = logEntries(world.h, 'unhandled_error').length;
    const acquire = vi.spyOn(limiter, 'acquireGlobal').mockImplementation(() => {
      throw new Error('boom');
    });

    const response = await uploadFile('editor');
    acquire.mockRestore();

    expect([response.status, logEntries(world.h, 'unhandled_error').length]).toEqual([
      500,
      errorsBefore + 1,
    ]);
  });

  it('keeps a decoder message out of the body and the log', async () => {
    pipeline.mode = 'fail';

    const response = await uploadFile('editor');
    pipeline.mode = 'echo';

    expect(response.status).toBe(415);
    expect(await response.clone().text()).not.toContain('secret-decoder-message');
    expect(world.h.lines.join('\n')).not.toContain('secret-decoder-message');
  });

  it('logs image_uploaded with ids and counts only', async () => {
    const before = logEntries(world.h, 'image_uploaded').length;

    const response = await uploadFile('editor', uniqueBytes());
    const imageId = imageUploadResponse.parse(await response.json()).image.id;

    const entries = logEntries(world.h, 'image_uploaded');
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
    expect(entry).toMatchObject({
      userId: world.people.editor.id,
      workspaceId: lib.id,
      imageId,
      reused: false,
    });
    expect(world.h.lines.join('\n')).not.toMatch(/photo-secret-name|image\/jpeg/);
  });

  it('answers 201 with the same image for the same file again and logs reused', async () => {
    const file = uniqueBytes();
    const first = imageUploadResponse.parse(await (await uploadFile('editor', file)).json());

    const secondResponse = await uploadFile('editor', file);
    const second = imageUploadResponse.parse(await secondResponse.json());

    expect([secondResponse.status, second]).toEqual([201, first]);
    expect(logEntries(world.h, 'image_uploaded').at(-1)).toMatchObject({ reused: true });
  });
});

describe('POST /images: rate limits', () => {
  it('answers 429 with a whole-second Retry-After when the user has 30 counted uploads', async () => {
    const user = world.people.admin.id;
    // Earlier tests may have counted an upload of this user already: fill up to the limit.
    for (let i = 0; i < 30; i += 1) {
      try {
        limiter.begin(user).release();
      } catch {
        break;
      }
    }

    const response = await uploadFile('admin');

    expect(response.status).toBe(429);
    expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(Number.isInteger(Number(response.headers.get('Retry-After')))).toBe(true);
    expect((await errorOf(response)).code).toBe('rate_limited');
  });

  it('refuses a third in-flight upload with Retry-After 5 before the body is read', async () => {
    const user = world.people.owner.id;
    const held = [limiter.begin(user), limiter.begin(user)];
    pipeline.sizes.length = 0;

    const response = await uploadFile('owner');
    held.forEach((permit) => permit.release());

    expect([response.status, response.headers.get('Retry-After'), pipeline.sizes]).toEqual([
      429,
      '5',
      [],
    ]);
  });

  it('answers 429 with Retry-After 5 when all global slots are held, after reading the body', async () => {
    const permits = Array.from({ length: 10 }, () => limiter.acquireGlobal());
    const user = world.people.editor.id;
    const begin = vi.spyOn(limiter, 'begin');

    const response = await uploadFile('editor');
    const heldAfter = limiter.globalSlotsHeld;
    const counted = begin.mock.calls.filter(([id]) => id === user).length;
    begin.mockRestore();
    permits.forEach((permit) => permit.release());

    // Counted toward the 30 per hour (never refunded), in-flight slot released, global slots untouched.
    expect([
      response.status,
      response.headers.get('Retry-After'),
      counted,
      limiter.inFlight(user),
      heldAfter,
    ]).toEqual([429, '5', 1, 0, 10]);
  });

  it('processes at most two images at once', async () => {
    pipeline.mode = 'hold';
    pipeline.peak = 0;
    pipeline.held.length = 0;
    const calls = (['owner', 'admin', 'editor'] as const).map((who) => {
      // A fresh in-flight count per user: earlier tests may have used up admin's hour.
      return uploadFile(who);
    });
    // Wait on the condition (two held), not on a fixed number of ticks: parsing speed varies.
    await vi.waitFor(() => expect(pipeline.held.length).toBe(2), { timeout: 10_000 });
    const heldWhileWaiting = pipeline.held.length;
    pipeline.mode = 'echo';
    // Release until every call has settled: the third upload only starts once a slot frees up.
    const settled = Promise.all(calls);
    let done = false;
    void settled.then(() => {
      done = true;
    });
    while (!done) {
      while (pipeline.held.length > 0) pipeline.held.shift()?.();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    await settled;

    expect(heldWhileWaiting).toBe(2);
    expect(pipeline.peak).toBeLessThanOrEqual(2);
  });
});

describe('GET /images/:imageId', () => {
  async function stored(): Promise<{ id: string; bytes: Buffer }> {
    const bytes = uniqueBytes();
    const response = await uploadFile('editor', bytes);
    return { id: imageUploadResponse.parse(await response.json()).image.id, bytes };
  }

  it.each(['owner', 'admin', 'editor', 'viewer'] as const)(
    'serves the stored bytes with the fixed headers to a %s',
    async (who) => {
      const image = await stored();

      const response = await call(world, who, 'GET', `${url()}/${image.id}`);

      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(image.bytes);
      expect(response.headers.get('Content-Type')).toBe('image/webp');
      expect(response.headers.get('Content-Length')).toBe(String(image.bytes.length));
      expect(response.headers.get('Cache-Control')).toBe('private, max-age=31536000, immutable');
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    },
  );

  it('answers 404 image_not_found for an unknown, foreign or malformed image id', async () => {
    const other = await newLibrary(world);
    const foreign = await upload('owner', formWith([['file', uniqueBytes()]]), {
      workspaceId: other.id,
    });
    const foreignId = imageUploadResponse.parse(await foreign.json()).image.id;

    const answers = await Promise.all(
      [imageIdOf(77), foreignId, 'abc', '..%2F..'].map((id) =>
        call(world, 'viewer', 'GET', `${url()}/${id}`),
      ),
    );

    expect(answers.map((r) => r.status)).toEqual([404, 404, 404, 404]);
    expect((await Promise.all(answers.map(errorOf))).map((e) => e.code)).toEqual([
      'image_not_found',
      'image_not_found',
      'image_not_found',
      'image_not_found',
    ]);
  });

  it('answers 404 workspace_not_found, not image_not_found, to a non-member', async () => {
    const response = await call(world, 'outsider', 'GET', `${url()}/${imageIdOf(77)}`);

    expect((await errorOf(response)).code).toBe('workspace_not_found');
  });

  it('answers 401 without a session', async () => {
    const response = await call(world, null, 'GET', `${url()}/${imageIdOf(77)}`);

    expect(response.status).toBe(401);
  });

  it('answers 404 and warns with ids only when the file is gone', async () => {
    const image = await stored();
    rmSync(path.join(dataDir, 'images', lib.id, `${image.id}.webp`));

    const response = await call(world, 'viewer', 'GET', `${url()}/${image.id}`);

    expect([response.status, (await errorOf(response)).code]).toEqual([404, 'image_not_found']);
    const warn = logEntries(world.h, 'image_file_missing').at(-1);
    expect(warn).toMatchObject({ level: 'warn', workspaceId: lib.id, imageId: image.id });
    expect(Object.keys(warn ?? {}).sort()).toEqual(
      ['imageId', 'level', 'msg', 'time', 'workspaceId'].sort(),
    );
  });
});
