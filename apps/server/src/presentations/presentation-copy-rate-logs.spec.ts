import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  HOUR,
  createImageWorld,
  expectError,
  insertFiller,
  type ImageWorld,
} from '../images/image-spec-support.js';
import {
  logEntries,
  newLibrary,
  seedMany,
  seedPresentation,
  type Library,
} from './presentation-http-test-support.js';
import {
  QUOTA,
  copyTo,
  duplicate,
  duplicated,
  exhaustLimiter,
  fieldsOf,
  insertTwin,
  limiterOf,
  onCopy,
  seedSource,
  setRole,
  type Source,
} from './presentation-copy-spec-support.js';

let iw: ImageWorld;
let plain: ImageWorld;

beforeAll(async () => {
  iw = await createImageWorld({ copyLimiter: 'on' });
  // `createApp` gets no `presentationCopyLimiter` option here, so its own default applies.
  plain = await createImageWorld({ copyLimiter: 'app-default' });
}, 120_000);

afterAll(() => {
  iw.dispose();
  plain.dispose();
});

beforeEach(() => {
  iw.clock.now += 2 * HOUR;
  iw.store.reset();
});

describe('rate limit shared by duplicate and copy (AC-11)', () => {
  it('refuses the 31st request in an hour with 429 and Retry-After, then accepts one hour after the oldest', async () => {
    // Given
    const w1 = await newLibrary(iw.w);
    const w2 = await newLibrary(iw.w);
    const id = seedPresentation(w1, { title: 'Quiz' });
    for (let index = 0; index < 15; index += 1) {
      expect((await duplicate(w1, 'editor', id)).status).toBe(201);
      expect((await copyTo(w1, 'editor', id, w2.id)).status).toBe(201);
    }

    // When
    const refusedDuplicate = await duplicate(w1, 'editor', id);
    const refusedCopy = await copyTo(w1, 'editor', id, w2.id);
    iw.clock.now += 1500;
    const later = await duplicate(w1, 'editor', id);
    iw.clock.now += HOUR;
    const accepted = await duplicate(w1, 'editor', id);

    // Then
    await expectError(refusedDuplicate, 429, 'rate_limited');
    await expectError(refusedCopy, 429, 'rate_limited');
    expect(refusedDuplicate.headers.get('Retry-After')).toBe('3600');
    expect(refusedCopy.headers.get('Retry-After')).toBe('3600');
    expect([later.status, later.headers.get('Retry-After')]).toEqual([429, '3599']);
    expect(accepted.status).toBe(201);
  });

  it('leaves another user unaffected by the 30 requests of a user', async () => {
    // Given
    const w1 = await newLibrary(iw.w);
    const id = seedPresentation(w1, { title: 'Quiz' });
    exhaustLimiter(iw, 'editor');

    // When
    const other = await duplicate(w1, 'admin', id);
    const refused = await duplicate(w1, 'editor', id);

    // Then
    expect(other.status).toBe(201);
    expect(refused.status).toBe(429);
  });

  it('logs presentation_copy_limited with the request id and the user id only', async () => {
    // Given
    const w1 = await newLibrary(iw.w);
    const id = seedPresentation(w1, { title: 'Quiz' });
    exhaustLimiter(iw, 'editor');
    const before = logEntries(iw.w.h, 'presentation_copy_limited').length;

    // When
    const response = await duplicate(w1, 'editor', id);

    // Then
    expect(response.status).toBe(429);
    const entries = logEntries(iw.w.h, 'presentation_copy_limited').slice(before);
    expect(entries.map(fieldsOf)).toEqual([['requestId', 'userId']]);
    expect(entries[0]).toMatchObject({ userId: iw.w.people.editor.id });
  });

  describe('what is counted', () => {
    interface Ctx {
      w1: Library;
      w2: Library;
      source: Source;
    }
    const send =
      (ctx: Ctx, who: 'editor' | 'viewer' = 'editor') =>
      () =>
        copyTo(ctx.w1, who, ctx.source.id, ctx.w2.id);

    const cases: [string, number, (ctx: Ctx) => () => Promise<Response>][] = [
      ['201 on duplicate', 1, (ctx) => () => duplicate(ctx.w1, 'editor', ctx.source.id)],
      ['201 on copy', 1, (ctx) => send(ctx)],
      [
        '409 presentation_limit_reached',
        1,
        (ctx) => {
          seedMany(ctx.w2, 1000, (index) => ({ title: `Filler ${index}`, slides: 0 }));
          return send(ctx);
        },
      ],
      [
        '409 storage_quota_exceeded',
        1,
        (ctx) => {
          insertFiller(iw, QUOTA, ctx.w2.id);
          return send(ctx);
        },
      ],
      [
        '500 internal_error',
        1,
        (ctx) => {
          iw.store.useCopy(() => Promise.reject(new Error('disk full')));
          return send(ctx);
        },
      ],
      [
        '404 from the target recheck in the transaction',
        1,
        (ctx) => {
          onCopy(iw, {
            after: (call) => (call === 2 ? setRole(ctx.w2, 'editor', null) : undefined),
          });
          return send(ctx);
        },
      ],
      [
        '403 from the target recheck in the transaction',
        1,
        (ctx) => {
          onCopy(iw, {
            after: (call) => (call === 2 ? setRole(ctx.w2, 'editor', 'viewer') : undefined),
          });
          return send(ctx);
        },
      ],
      [
        '404 presentation_not_found',
        0,
        (ctx) => () => copyTo(ctx.w1, 'editor', '50000000-0000-4000-8000-000000000001', ctx.w2.id),
      ],
      ['403 from the source guard', 0, (ctx) => send(ctx, 'viewer')],
      [
        '400 validation_failed',
        0,
        (ctx) => () => copyTo(ctx.w1, 'editor', ctx.source.id, undefined),
      ],
      [
        '404 for an unknown target',
        0,
        (ctx) => () =>
          copyTo(ctx.w1, 'editor', ctx.source.id, '50000000-0000-4000-8000-000000000002'),
      ],
      [
        '403 from the target check before the limiter',
        0,
        (ctx) => {
          setRole(ctx.w2, 'editor', 'viewer');
          return send(ctx);
        },
      ],
      [
        '429 itself',
        0,
        (ctx) => {
          exhaustLimiter(iw, 'editor');
          return send(ctx);
        },
      ],
    ];

    it.each(cases)(
      'a request that ends with %s changes the count by %i',
      async (_label, delta, arrange) => {
        // Given
        const w1 = await newLibrary(iw.w);
        const w2 = await newLibrary(iw.w);
        const ctx = { w1, w2, source: await seedSource(iw, w1) };
        const request = arrange(ctx);
        const before = limiterOf(iw).counted;

        // When
        await request();

        // Then
        expect(limiterOf(iw).counted - before).toBe(delta);
      },
    );
  });

  it('applies the 30 per hour limit of the default limiter when createApp is given no presentationCopyLimiter', async () => {
    // Given
    const w1 = await newLibrary(plain.w);
    const id = seedPresentation(w1, { title: 'Quiz' });
    for (let index = 0; index < 30; index += 1) {
      expect((await duplicate(w1, 'admin', id)).status).toBe(201);
    }

    // When
    const refused = await duplicate(w1, 'admin', id);
    const other = await duplicate(w1, 'editor', id);

    // Then
    await expectError(refused, 429, 'rate_limited');
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(other.status).toBe(201);
  });
});

describe('logging and error bodies (AC-12)', () => {
  const TITLE = 'Secret Title 4242';

  it('logs one presentation_duplicated entry with ids only', async () => {
    // Given
    const w1 = await newLibrary(iw.w);
    const source = await seedSource(iw, w1, { title: TITLE });
    const from = iw.w.h.lines.length;

    // When
    const summary = await duplicated(await duplicate(w1, 'editor', source.id));

    // Then
    const entries = logEntries({ lines: iw.w.h.lines.slice(from) }, 'presentation_duplicated');
    expect(entries.map(fieldsOf)).toEqual([
      ['presentationId', 'requestId', 'sourcePresentationId', 'userId', 'workspaceId'],
    ]);
    expect(entries[0]).toMatchObject({
      userId: iw.w.people.editor.id,
      workspaceId: w1.id,
      sourcePresentationId: source.id,
      presentationId: summary.id,
    });
    expectNoContentInLog(from);
  });

  it.each([
    ['all new', 'new'],
    ['one reused', 'reused'],
    ['the same workspace', 'same'],
  ])(
    'logs one presentation_copied entry with ids and counts for a copy with images (%s)',
    async (_label, kind) => {
      // Given
      const w1 = await newLibrary(iw.w);
      const w2 = await newLibrary(iw.w);
      const source = await seedSource(iw, w1, { title: TITLE });
      if (kind === 'reused') await insertTwin(iw, w1, source.imageIds[0] ?? '', w2, true);
      const target = kind === 'same' ? w1 : w2;
      const from = iw.w.h.lines.length;

      // When
      const response = await copyTo(w1, 'editor', source.id, target.id);

      // Then
      expect(response.status).toBe(201);
      const entries = logEntries({ lines: iw.w.h.lines.slice(from) }, 'presentation_copied');
      expect(entries.map(fieldsOf)).toEqual([
        [
          'imagesCopied',
          'imagesReused',
          'presentationId',
          'requestId',
          'sourcePresentationId',
          'targetWorkspaceId',
          'userId',
          'workspaceId',
        ],
      ]);
      const counts = { new: [2, 0], reused: [1, 1], same: [0, 2] }[
        kind as 'new' | 'reused' | 'same'
      ];
      expect(entries[0]).toMatchObject({
        userId: iw.w.people.editor.id,
        workspaceId: w1.id,
        targetWorkspaceId: target.id,
        sourcePresentationId: source.id,
        imagesCopied: counts[0],
        imagesReused: counts[1],
      });
      expectNoContentInLog(from);
    },
  );

  it('echoes neither the target id nor body values in a 400 or 404 error body', async () => {
    // Given
    const w1 = await newLibrary(iw.w);
    const id = seedPresentation(w1, { title: TITLE });
    const unknownTarget = '60000000-0000-4000-8000-0000000000aa';

    // When
    const unknown = await copyTo(w1, 'editor', id, unknownTarget);
    const extra = await copyTo(w1, 'editor', id, undefined, {
      body: { targetWorkspaceId: w1.id, leaked: 'extra-secret-value' },
    });
    const malformed = await copyTo(w1, 'editor', id, undefined, {
      body: { targetWorkspaceId: 'malformed-secret-value' },
    });

    // Then
    expect(await unknown.text()).not.toContain(unknownTarget);
    await expectError(extra, 400, 'validation_failed');
    expect(await extra.text()).not.toContain('extra-secret-value');
    await expectError(malformed, 400, 'validation_failed');
    expect(await malformed.text()).not.toContain('malformed-secret-value');
  });

  /** No title, notes, alt text or file path in the log lines written since `from`. */
  function expectNoContentInLog(from: number): void {
    const text = iw.w.h.lines.slice(from).join('\n');
    for (const forbidden of [TITLE, 'Notes 0', 'Alt 0', iw.dataDir, '.webp']) {
      expect(text).not.toContain(forbidden);
    }
  }
});
