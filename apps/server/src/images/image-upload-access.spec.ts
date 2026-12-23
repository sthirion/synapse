import { IMAGE_MAX_BYTES, WORKSPACE_IMAGE_QUOTA_BYTES, imageUrl } from '@synapse/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_ORIGIN } from '../test-support.js';
import {
  FOREIGN_ORIGIN,
  errorOf,
  personalLibrary,
} from '../presentations/presentation-http-test-support.js';
import { IMAGE_UPLOAD_BODY_LIMIT } from './image-routes.js';
import {
  HOUR,
  call,
  created,
  createImageWorld,
  expectError,
  filePart,
  insertFiller,
  multipart,
  newLibrary,
  noisyJpegWithGps,
  pngOf,
  type ImageWorld,
} from './image-spec-support.js';
import { UPLOAD_MAX_PER_HOUR } from './image-upload-limiter.js';

let iw: ImageWorld;
const limiter = () => {
  if (!iw.limiter) throw new Error('limiter expected');
  return iw.limiter;
};
const idOf = (who: Parameters<typeof call>[1]) => (who ? iw.w.people[who].id : '');

beforeAll(async () => {
  iw = await createImageWorld();
}, 120_000);

afterAll(() => iw.dispose());

afterEach(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  // Two hours later every counted upload of the previous test has left the rolling hour.
  iw.clock.now += 2 * HOUR;
  iw.pipeline.useReal();
  iw.pipeline.sizes.length = 0;
  iw.pipeline.sharpCalls = 0;
});

const UNKNOWN_WORKSPACE = '00000000-0000-4000-8000-0000000000ee';
const UNKNOWN_IMAGE = '20000000-0000-4000-8000-0000000000ff';

/** Holds `count` in-flight slots of a user and returns the release function. */
function holdInFlight(userId: string, count = 2): () => void {
  const permits = Array.from({ length: count }, () => limiter().begin(userId));
  return () => permits.forEach((permit) => permit.release());
}

function fillHour(userId: string): void {
  for (let i = 0; i < UPLOAD_MAX_PER_HOUR; i += 1) limiter().begin(userId).release();
}

describe('POST /images authorization (AC-1)', () => {
  it.each([
    ['owner of an organization workspace', 'owner'],
    ['admin of an organization workspace', 'admin'],
    ['editor of an organization workspace', 'editor'],
  ] as const)('with the %s returns 201 and stores one row and one file', async (_name, who) => {
    // Given
    const file = await pngOf(30 + who.length);

    // When
    const image = await created(await iw.uploadFile(who, file));

    // Then
    expect(image.url).toBe(imageUrl(iw.lib.id, image.id));
    expect(iw.rowsOf().map((row) => row.id)).toContain(image.id);
    expect(iw.filesOf()).toContain(`${image.id}.webp`);
  });

  it('with the owner of a personal workspace returns 201', async () => {
    // Given
    const personal = personalLibrary(iw.w, 'owner');

    // When
    const response = await iw.uploadFile('owner', await pngOf(77), personal.id);

    // Then
    const image = await created(response);
    expect(iw.filesOf(personal.id)).toEqual([`${image.id}.webp`]);
  });

  it.each(['owner', 'admin', 'editor', 'viewer'] as const)(
    'GET with a %s returns 200 with the stored bytes',
    async (who) => {
      // Given
      const image = await created(await iw.uploadFile('editor', await pngOf(91)));

      // When
      const response = await call(iw.w, who, 'GET', `${iw.url()}/${image.id}`);

      // Then
      expect(response.status).toBe(200);
      expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
    },
  );

  it('with a viewer returns 403, writes nothing and consumes no rate limit, even for a 6 MB non-multipart body', async () => {
    // Given
    const before = iw.snapshot();
    const begin = vi.spyOn(limiter(), 'begin');

    // When
    const response = await iw.upload('viewer', Buffer.alloc(6_000_000, 1), {
      contentType: 'application/json',
    });

    // Then
    await expectError(response, 403, 'forbidden');
    expect([iw.snapshot(), begin.mock.calls.length, limiter().inFlight(idOf('viewer'))]).toEqual([
      before,
      0,
      0,
    ]);
  });

  it.each([
    ['a non-member', 'outsider', undefined],
    ['an unknown workspace id', 'editor', UNKNOWN_WORKSPACE],
    ['a malformed workspace id', 'editor', 'not-a-uuid'],
  ] as const)('POST and GET for %s return 404 workspace_not_found', async (_name, who, id) => {
    // Given
    const workspaceId = id ?? iw.lib.id;

    // When
    const post = await iw.uploadFile(who, await pngOf(5), workspaceId);
    const get = await call(iw.w, who, 'GET', `${iw.url(workspaceId)}/${UNKNOWN_IMAGE}`);

    // Then
    await expectError(post, 404, 'workspace_not_found');
    await expectError(get, 404, 'workspace_not_found');
  });

  it('without a session returns 401 unauthenticated on both routes', async () => {
    // When
    const post = await iw.uploadFile(null, await pngOf(6));
    const get = await call(iw.w, null, 'GET', `${iw.url()}/${UNKNOWN_IMAGE}`);

    // Then
    await expectError(post, 401, 'unauthenticated');
    await expectError(get, 401, 'unauthenticated');
  });

  it('from another origin returns 403 origin_rejected', async () => {
    // Given
    const { body, contentType } = multipart([filePart(await pngOf(7))]);

    // When
    const response = await iw.upload('editor', body, { contentType, origin: FOREIGN_ORIGIN });

    // Then
    await expectError(response, 403, 'origin_rejected');
  });
});

describe('POST /images order of checks (AC-2)', () => {
  it('a foreign origin without a session answers origin_rejected before unauthenticated', async () => {
    // When
    const response = await iw.upload(null, Buffer.from('x'), { origin: FOREIGN_ORIGIN });

    // Then
    await expectError(response, 403, 'origin_rejected');
  });

  it('no session and an unknown workspace answer unauthenticated before workspace_not_found', async () => {
    // When
    const response = await iw.uploadFile(null, await pngOf(8), UNKNOWN_WORKSPACE);

    // Then
    await expectError(response, 401, 'unauthenticated');
  });

  it('a non-member with a 6 MB body answers workspace_not_found, not forbidden or too large', async () => {
    // When
    const response = await iw.upload('outsider', Buffer.alloc(6_000_000), {
      contentType: 'application/json',
    });

    // Then
    await expectError(response, 404, 'workspace_not_found');
  });

  it('a viewer with two uploads in flight answers forbidden before rate_limited', async () => {
    // Given
    const release = holdInFlight(idOf('viewer'));

    // When
    const response = await iw.uploadFile('viewer', await pngOf(9));
    release();

    // Then
    await expectError(response, 403, 'forbidden');
  });

  it('two uploads in flight and 30 counted answer the in-flight refusal (Retry-After 5), not counted', async () => {
    // Given
    const user = idOf('owner');
    for (let i = 2; i < UPLOAD_MAX_PER_HOUR; i += 1) limiter().begin(user).release();
    const release = holdInFlight(user);

    // When
    const response = await iw.uploadFile('owner', await pngOf(10));
    release();

    // Then
    expect([response.status, response.headers.get('Retry-After')]).toEqual([429, '5']);
  });

  it('30 counted uploads and an oversized Content-Length answer rate_limited before payload_too_large', async () => {
    // Given
    fillHour(idOf('editor'));
    const { body, contentType } = multipart([filePart(await pngOf(11))]);

    // When
    const response = await iw.upload('editor', body, {
      contentType,
      headers: { 'Content-Length': String(IMAGE_UPLOAD_BODY_LIMIT + 1) },
    });

    // Then
    await expectError(response, 429, 'rate_limited');
    expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(5);
  });

  it('an oversized Content-Length with a non-multipart body answers payload_too_large before validation_failed', async () => {
    // When
    const response = await iw.upload('admin', Buffer.from('{}'), {
      contentType: 'application/json',
      headers: { 'Content-Length': String(IMAGE_UPLOAD_BODY_LIMIT + 1) },
    });

    // Then
    await expectError(response, 413, 'payload_too_large');
  });

  it('an oversized file part with a second part answers validation_failed before payload_too_large', async () => {
    // Given
    const big = Buffer.alloc(IMAGE_MAX_BYTES + 1, 1);
    const { body, contentType } = multipart([filePart(big), { name: 'x', data: 'y' }]);

    // When
    const response = await iw.upload('editor', body, { contentType });

    // Then
    await expectError(response, 400, 'validation_failed');
  });

  it('an oversized file part with all global slots taken answers payload_too_large before rate_limited', async () => {
    // Given
    const permits = Array.from({ length: 10 }, () => limiter().acquireGlobal());

    // When
    const response = await iw.uploadFile('editor', Buffer.alloc(IMAGE_MAX_BYTES + 1, 1));
    permits.forEach((permit) => permit.release());

    // Then
    await expectError(response, 413, 'payload_too_large');
  });

  it('an unsupported file with all global slots taken answers rate_limited (Retry-After 5) before unsupported_image', async () => {
    // Given
    const permits = Array.from({ length: 10 }, () => limiter().acquireGlobal());

    // When
    const response = await iw.uploadFile('editor', Buffer.from('plain text'));
    permits.forEach((permit) => permit.release());

    // Then
    expect([response.status, response.headers.get('Retry-After')]).toEqual([429, '5']);
    expect(iw.pipeline.sharpCalls).toBe(0);
  });

  it('an unsupported file in a workspace at its quota answers unsupported_image before storage_quota_exceeded', async () => {
    // Given
    const full = await newLibrary(iw.w);
    insertFiller(iw, WORKSPACE_IMAGE_QUOTA_BYTES, full.id);
    const before = iw.snapshot(full.id);

    // When
    const response = await iw.uploadFile('editor', Buffer.from('<svg/>'), full.id);

    // Then
    await expectError(response, 415, 'unsupported_image');
    expect(iw.snapshot(full.id)).toBe(before);
  });

  it('GET answers 401 before workspace_not_found and workspace_not_found before image_not_found', async () => {
    // When
    const anonymous = await call(
      iw.w,
      null,
      'GET',
      `${iw.url(UNKNOWN_WORKSPACE)}/${UNKNOWN_IMAGE}`,
    );
    const outsider = await call(iw.w, 'outsider', 'GET', `${iw.url()}/${UNKNOWN_IMAGE}`);
    const member = await call(iw.w, 'viewer', 'GET', `${iw.url()}/${UNKNOWN_IMAGE}`);

    // Then
    await expectError(anonymous, 401, 'unauthenticated');
    await expectError(outsider, 404, 'workspace_not_found');
    await expectError(member, 404, 'image_not_found');
  });
});

describe('POST /images body limits (AC-3)', () => {
  it('102,401 bytes of JSON to another workspace route answer 413', async () => {
    // When
    const response = await call(
      iw.w,
      'editor',
      'POST',
      `/api/workspaces/${iw.lib.id}/presentations`,
      {
        body: JSON.stringify({ title: 'x'.repeat(102_401) }),
      },
    );

    // Then
    expect(response.status).toBe(413);
  });

  it('102,401 bytes to a path that only starts like the upload route answer 413', async () => {
    // When
    const response = await call(iw.w, 'editor', 'POST', `${iw.url()}/extra`, {
      body: 'x'.repeat(102_401),
      contentType: 'text/plain',
    });

    // Then
    expect(response.status).toBe(413);
  });

  it('a multipart upload over 102,400 bytes is not refused by the global limit', async () => {
    // Given
    const jpeg = await noisyJpegWithGps(1200, 900, 1);
    expect(jpeg.length).toBeGreaterThan(102_400);

    // When
    const response = await iw.uploadFile('editor', jpeg);

    // Then
    await created(response);
  });

  it('a Content-Length over 5,308,416 answers 413 without the body reaching the pipeline', async () => {
    // Given
    const { body, contentType } = multipart([filePart(await pngOf(12))]);

    // When
    const response = await iw.upload('editor', body, {
      contentType,
      headers: { 'Content-Length': String(IMAGE_UPLOAD_BODY_LIMIT + 1) },
    });

    // Then
    await expectError(response, 413, 'payload_too_large');
    expect(iw.pipeline.sizes).toEqual([]);
  });

  it('a streamed body over the limit answers 413 and the server stops pulling at the limit', async () => {
    // Given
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

    // When
    const response = await iw.w.h.send(iw.url(), {
      method: 'POST',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: iw.w.people.editor.cookie,
        'Content-Type': 'multipart/form-data; boundary=x',
      },
      body: stream,
      duplex: 'half',
    } as RequestInit);

    // Then
    expect(response.status).toBe(413);
    expect(pulled).toBeLessThan(total);
  });

  it('a file part of exactly 5,242,880 bytes reaches decoding', async () => {
    // Given
    const file = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff]),
      Buffer.alloc(IMAGE_MAX_BYTES - 3),
    ]);

    // When
    const response = await iw.uploadFile('editor', file);

    // Then
    await expectError(response, 415, 'unsupported_image');
    expect(iw.pipeline.sizes).toEqual([IMAGE_MAX_BYTES]);
  });

  it('a file part of 5,242,881 bytes inside the route limit answers 413', async () => {
    // When
    const response = await iw.uploadFile('editor', Buffer.alloc(IMAGE_MAX_BYTES + 1, 2));

    // Then
    await expectError(response, 413, 'payload_too_large');
    expect(iw.pipeline.sizes).toEqual([]);
  });
});

describe('POST /images multipart shape (AC-4)', () => {
  const SECRET_NAME = 'secret-part-name';
  const SECRET_VALUE = 'secret-part-value';
  const MULTIPART = 'multipart/form-data; boundary=synapse-spec-boundary';
  const shapes: [string, () => Promise<Response>][] = [
    [
      'a JSON body',
      () =>
        iw.upload('editor', `{"${SECRET_NAME}":"${SECRET_VALUE}"}`, {
          contentType: 'application/json',
        }),
    ],
    ['an empty body', () => iw.upload('editor', undefined, { contentType: MULTIPART })],
    ['no content type', () => iw.upload('editor', undefined)],
    [
      'malformed multipart',
      () => iw.upload('editor', `garbage ${SECRET_VALUE}`, { contentType: MULTIPART }),
    ],
    [
      'multipart without a file part',
      async () => {
        const { body, contentType } = multipart([{ name: SECRET_NAME, data: SECRET_VALUE }]);
        return iw.upload('editor', body, { contentType });
      },
    ],
    [
      'a file part that is a text field',
      async () => {
        const { body, contentType } = multipart([{ name: 'file', data: SECRET_VALUE }]);
        return iw.upload('editor', body, { contentType });
      },
    ],
    [
      'two file parts',
      async () => {
        const { body, contentType } = multipart([
          filePart(await pngOf(13)),
          filePart(await pngOf(14)),
        ]);
        return iw.upload('editor', body, { contentType });
      },
    ],
    [
      'a file part plus another part',
      async () => {
        const { body, contentType } = multipart([
          filePart(await pngOf(15)),
          { name: SECRET_NAME, data: SECRET_VALUE },
        ]);
        return iw.upload('editor', body, { contentType });
      },
    ],
  ];

  it.each(shapes)(
    '%s answers 400 validation_failed with detail path file and echoes nothing',
    async (_name, send) => {
      // Given
      const before = iw.snapshot();

      // When
      const response = await send();

      // Then
      const error = await errorOf(response);
      expect(response.status).toBe(400);
      expect(error.code).toBe('validation_failed');
      expect(error.details?.map((detail) => detail.path)).toEqual(['file']);
      expect(JSON.stringify(error)).not.toMatch(/secret-part|garbage/);
      expect([iw.snapshot(), iw.pipeline.sizes]).toEqual([before, []]);
    },
  );

  it('ignores the client file name and declared content type: they are neither stored nor logged', async () => {
    // Given
    const { body, contentType } = multipart([
      filePart(await pngOf(16), '../../evil-name.svg', 'text/x-evil'),
    ]);

    // When
    const response = await iw.upload('editor', body, { contentType });

    // Then
    await created(response);
    expect(iw.w.h.lines.join('\n')).not.toMatch(/evil-name|text\/x-evil/);
    expect(iw.filesOf().every((name) => /^[0-9a-f-]{36}\.webp$/.test(name))).toBe(true);
  });
});
