import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HOUR,
  createImageWorld,
  expectError,
  pngOf,
  type ImageWorld,
} from './image-spec-support.js';
import { TEST_ORIGIN } from '../test-support.js';
import type { ProcessedImage } from './image-pipeline.js';
import { UPLOAD_MAX_PER_HOUR } from './image-upload-limiter.js';

let iw: ImageWorld;
const limiter = () => {
  if (!iw.limiter) throw new Error('limiter expected');
  return iw.limiter;
};

beforeAll(async () => {
  iw = await createImageWorld();
}, 120_000);

afterAll(() => iw.dispose());

beforeEach(() => {
  // Two hours later every counted upload of the previous test has left the rolling hour.
  iw.clock.now += 2 * HOUR;
  iw.pipeline.useReal();
  iw.pipeline.sizes.length = 0;
});

/** A pipeline whose calls wait until the test lets them go, to observe what runs at once. */
function latchedPipeline() {
  const waiting: (() => void)[] = [];
  const state = { running: 0, peak: 0, entered: 0 };
  iw.pipeline.use((input) => {
    state.entered += 1;
    state.running += 1;
    state.peak = Math.max(state.peak, state.running);
    return new Promise<ProcessedImage>((resolve) => {
      waiting.push(() => {
        state.running -= 1;
        resolve({ bytes: input, width: 4, height: 4 });
      });
    });
  });
  return {
    state,
    releaseOne: () => waiting.shift()?.(),
    releaseAll: () => {
      while (waiting.length > 0) waiting.shift()?.();
    },
  };
}

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('POST /images hourly limit (AC-9)', () => {
  it('answers the 31st upload of a user with 429 and a whole-second Retry-After before the body is read, and frees it an hour after the oldest', async () => {
    // Given
    const file = await pngOf(70);
    for (let i = 0; i < UPLOAD_MAX_PER_HOUR; i += 1) {
      expect((await iw.uploadFile('admin', file)).status).toBe(201);
    }
    iw.pipeline.sizes.length = 0;

    // When
    const refused = await iw.uploadFile('admin', file);

    // Then
    await expectError(refused, 429, 'rate_limited');
    expect(refused.headers.get('Retry-After')).toBe('3600');
    expect(iw.pipeline.sizes).toEqual([]);

    // And an hour after the oldest counted request the user is accepted again
    iw.clock.now += HOUR;
    expect((await iw.uploadFile('admin', file)).status).toBe(201);
  });

  it('leaves the 30 uploads of another user unaffected', async () => {
    // Given
    const file = await pngOf(71);
    for (let i = 0; i < UPLOAD_MAX_PER_HOUR; i += 1) await iw.uploadFile('admin', file);

    // When
    const other = await iw.uploadFile('editor', file);

    // Then
    expect(other.status).toBe(201);
  });
});

describe('POST /images default limiter of createApp (AC-9)', () => {
  let plain: ImageWorld;

  beforeAll(async () => {
    // `createApp` gets no `imageUploadLimiter` option here, so its own default applies.
    plain = await createImageWorld({ limiter: 'app-default' });
  }, 120_000);

  afterAll(() => plain.dispose());

  it('limits a user to 30 uploads an hour when createApp is given no imageUploadLimiter', async () => {
    // Given
    const file = await pngOf(75);
    for (let i = 0; i < UPLOAD_MAX_PER_HOUR; i += 1) {
      expect((await plain.uploadFile('admin', file)).status).toBe(201);
    }

    // When
    const refused = await plain.uploadFile('admin', file);

    // Then
    await expectError(refused, 429, 'rate_limited');
    expect((await plain.uploadFile('editor', file)).status).toBe(201);
  });
});

describe('POST /images in-flight and processing limits (AC-9)', () => {
  it('refuses a third in-flight upload with Retry-After 5 before the body is read and does not count it', async () => {
    // Given
    const latch = latchedPipeline();
    const file = await pngOf(72);
    const held = [iw.uploadFile('owner', file), iw.uploadFile('owner', await pngOf(73))];
    await vi.waitFor(() => expect(latch.state.entered).toBe(2));

    // When
    const third = await iw.uploadFile('owner', await pngOf(74));

    // Then
    expect([third.status, third.headers.get('Retry-After'), latch.state.entered]).toEqual([
      429,
      '5',
      2,
    ]);
    latch.releaseAll();
    await Promise.all(held);
    iw.pipeline.useReal();
    // 2 counted so far, the refused third was not: 28 more fit, the next one does not.
    for (let i = 0; i < UPLOAD_MAX_PER_HOUR - 2; i += 1) {
      expect((await iw.uploadFile('owner', file)).status).toBe(201);
    }
    await expectError(await iw.uploadFile('owner', file), 429, 'rate_limited');
  });

  it('runs at most two images in the pipeline at once and lets the third wait', async () => {
    // Given
    const latch = latchedPipeline();
    const calls = (['owner', 'admin', 'editor'] as const).map(async (who, index) =>
      iw.uploadFile(who, await pngOf(80 + index)),
    );
    await vi.waitFor(() => expect(latch.state.entered).toBe(2));
    await settle();

    // When
    const enteredWhileFull = latch.state.entered;
    latch.releaseOne();
    await vi.waitFor(() => expect(latch.state.entered).toBe(3));
    latch.releaseAll();
    const responses = await Promise.all(calls);

    // Then
    expect([enteredWhileFull, latch.state.peak]).toEqual([2, 2]);
    expect(responses.map((response) => response.status)).toEqual([201, 201, 201]);
  });

  it('answers 429 with Retry-After 5 after reading the body when all 10 global slots are taken, and still counts the upload', async () => {
    // Given
    const permits = Array.from({ length: 10 }, () => limiter().acquireGlobal());
    const file = await pngOf(90);

    // When
    const refused = await iw.uploadFile('editor', file);
    permits.forEach((permit) => permit.release());

    // Then
    expect([refused.status, refused.headers.get('Retry-After')]).toEqual([429, '5']);
    expect(iw.pipeline.sizes).toEqual([]);
    // The refused upload counts: 29 more fit and the 30th is refused for the hour.
    for (let i = 0; i < UPLOAD_MAX_PER_HOUR - 1; i += 1) {
      expect((await iw.uploadFile('editor', file)).status).toBe(201);
    }
    const hourly = await iw.uploadFile('editor', file);
    expect([hourly.status, hourly.headers.get('Retry-After')]).toEqual([429, '3600']);
  });

  it('does not take a global slot while the body is still arriving', async () => {
    // Given
    let release: () => void = () => undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            '--x\r\nContent-Disposition: form-data; name="file"; filename="a"\r\n\r\npart',
          ),
        );
        release = () => controller.close();
      },
    });

    // When
    const pending = iw.w.h.send(iw.url(), {
      method: 'POST',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: iw.w.people.editor.cookie,
        'Content-Type': 'multipart/form-data; boundary=x',
      },
      body,
      duplex: 'half',
    } as RequestInit);
    let slotsWhileSlow: number;
    try {
      await vi.waitFor(() => expect(limiter().inFlight(iw.w.people.editor.id)).toBe(1));
      slotsWhileSlow = limiter().globalSlotsHeld;
    } finally {
      release();
    }
    const response = await pending;

    // Then
    expect([slotsWhileSlow, response.status]).toEqual([0, 400]);
  });

  it('releases the per-user and global slots when the client aborts the body midway', async () => {
    // Given
    const boundary = 'abort-boundary';
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a"\r\n\r\npartial`,
          ),
        );
      },
      pull() {
        throw new Error('connection reset');
      },
    });
    const before = [limiter().inFlight(iw.w.people.editor.id), limiter().globalSlotsHeld];
    const rowsBefore = iw.rowsOf().length;

    // When
    const response = await iw.w.h.send(iw.url(), {
      method: 'POST',
      headers: {
        Origin: TEST_ORIGIN,
        Cookie: iw.w.people.editor.cookie,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      },
      body,
      duplex: 'half',
    } as RequestInit);

    // Then
    expect(response.status).toBe(400);
    expect([limiter().inFlight(iw.w.people.editor.id), limiter().globalSlotsHeld]).toEqual(before);
    expect(iw.rowsOf()).toHaveLength(rowsBefore);
  });

  it('releases every slot after a refused image and after a failed processing', async () => {
    // Given
    iw.pipeline.use(() => Promise.reject(new Error('timed out')));

    // When
    const refused = await iw.uploadFile('admin', Buffer.from('not an image'));
    const failed = await iw.uploadFile('admin', await pngOf(95));

    // Then
    expect([refused.status, failed.status]).toEqual([415, 415]);
    expect([limiter().inFlight(iw.w.people.admin.id), limiter().globalSlotsHeld]).toEqual([0, 0]);
    const latch = latchedPipeline();
    const two = [iw.uploadFile('editor', await pngOf(96)), iw.uploadFile('owner', await pngOf(97))];
    await vi.waitFor(() => expect(latch.state.entered).toBe(2));
    latch.releaseAll();
    expect((await Promise.all(two)).map((response) => response.status)).toEqual([201, 201]);
  });
});
