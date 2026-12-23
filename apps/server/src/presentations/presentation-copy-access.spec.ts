import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  HOUR,
  createImageWorld,
  expectError,
  insertFiller,
  type ImageWorld,
} from '../images/image-spec-support.js';
import {
  FOREIGN_ORIGIN,
  UNKNOWN_ID,
  call,
  callLibrary,
  ifMatch,
  newLibrary,
  personalLibrary,
  presentationCount,
  presentationRow,
  seedMany,
  seedPresentation,
  type Library,
  type Who,
} from './presentation-http-test-support.js';
import {
  QUOTA,
  copied,
  copyTo,
  duplicate,
  duplicated,
  exhaustLimiter,
  limiterOf,
  onCopy,
  seedSource,
  setRole,
  stateOf,
} from './presentation-copy-spec-support.js';

let iw: ImageWorld;

beforeAll(async () => {
  iw = await createImageWorld({ copyLimiter: 'on' });
}, 120_000);

afterAll(() => iw.dispose());

beforeEach(() => {
  // Two hours later every request counted by a previous test has left the rolling hour.
  iw.clock.now += 2 * HOUR;
  iw.store.reset();
});

/** Fills a library with archived-free filler presentations until it holds `total`. */
function fillTo(lib: Library, total: number): void {
  seedMany(lib, total - presentationCount(lib), (index) => ({
    title: `Filler ${index}`,
    slides: 0,
  }));
}

describe('source workspace roles (AC-1)', () => {
  it.each(['owner', 'admin', 'editor'] as const)(
    'POST duplicate as %s of an organization workspace returns 201',
    async (who) => {
      // Given
      const lib = await newLibrary(iw.w);
      const id = seedPresentation(lib, { title: 'Quiz' });

      // When
      const response = await duplicate(lib, who, id);

      // Then
      expect((await duplicated(response)).title).toBe('Copy of Quiz');
    },
  );

  it('POST duplicate as owner of a personal workspace returns 201', async () => {
    // Given
    const lib = personalLibrary(iw.w, 'admin');
    const id = seedPresentation(lib, { title: 'Quiz' });

    // When
    const response = await duplicate(lib, 'admin', id);

    // Then
    expect((await duplicated(response)).title).toBe('Copy of Quiz');
  });

  it.each(['owner', 'admin', 'editor'] as const)(
    'POST copy as %s of an organization workspace to their personal workspace returns 201',
    async (who) => {
      // Given
      const lib = await newLibrary(iw.w);
      const target = personalLibrary(iw.w, who);
      const id = seedPresentation(lib, { title: 'Quiz' });

      // When
      const response = await copyTo(lib, who, id, target.id);

      // Then
      expect((await copied(response)).workspaceId).toBe(target.id);
    },
  );

  it('POST copy as owner of a personal workspace to an organization workspace returns 201', async () => {
    // Given
    const lib = personalLibrary(iw.w, 'owner');
    const target = await newLibrary(iw.w);
    const id = seedPresentation(lib, { title: 'Quiz' });

    // When
    const response = await copyTo(lib, 'owner', id, target.id);

    // Then
    expect((await copied(response)).workspaceId).toBe(target.id);
  });

  describe('as a viewer of the source', () => {
    const cases: [string, (lib: Library, w2: Library, id: string) => Promise<Response>][] = [
      ['duplicate of an unknown presentation', (lib) => duplicate(lib, 'viewer', UNKNOWN_ID)],
      ['duplicate of an existing presentation', (lib, _w2, id) => duplicate(lib, 'viewer', id)],
      ['copy with an invalid body', (lib, _w2, id) => copyTo(lib, 'viewer', id, undefined)],
      [
        'copy with an unknown target',
        (lib, _w2, id) => copyTo(lib, 'viewer', id, 'f0000000-0000-4000-8000-000000000001'),
      ],
      ['copy of an unknown presentation', (lib, w2) => copyTo(lib, 'viewer', UNKNOWN_ID, w2.id)],
      ['copy of an existing presentation', (lib, w2, id) => copyTo(lib, 'viewer', id, w2.id)],
    ];

    it.each(cases)(
      'POST %s returns 403, creates nothing and does not consume the rate limit',
      async (_label, send) => {
        // Given
        const lib = await newLibrary(iw.w);
        const w2 = await newLibrary(iw.w);
        const { id } = await seedSource(iw, lib);
        const copy = onCopy(iw);
        const before = [stateOf(iw, lib), stateOf(iw, w2), limiterOf(iw).counted];

        // When
        const response = await send(lib, w2, id);

        // Then
        await expectError(response, 403, 'forbidden');
        expect([stateOf(iw, lib), stateOf(iw, w2), limiterOf(iw).counted]).toEqual(before);
        expect(copy.calls()).toBe(0);
      },
    );
  });

  describe('without access to the source workspace or a session', () => {
    it.each([
      ['a non-member', 'outsider' as Who | null, 'workspace'],
      ['an unknown source workspace id', 'editor' as Who | null, UNKNOWN_ID],
      ['a malformed source workspace id', 'editor' as Who | null, 'abc'],
    ])('POST duplicate and copy as %s answer 404 workspace_not_found', async (_label, who, ws) => {
      // Given
      const lib = await newLibrary(iw.w);
      const id = seedPresentation(lib, { title: 'Quiz' });
      const workspaceId = ws === 'workspace' ? lib.id : ws;
      const base = `/api/workspaces/${workspaceId}/presentations/${id}`;

      // When
      const duplicateResponse = await call(iw.w, who, 'POST', `${base}/duplicate`);
      const copyResponse = await call(iw.w, who, 'POST', `${base}/copy`, {
        body: { targetWorkspaceId: lib.id },
      });

      // Then
      await expectError(duplicateResponse, 404, 'workspace_not_found');
      await expectError(copyResponse, 404, 'workspace_not_found');
      expect(presentationCount(lib)).toBe(1);
    });

    it('POST duplicate and copy without a session return 401', async () => {
      // Given
      const lib = await newLibrary(iw.w);
      const id = seedPresentation(lib, { title: 'Quiz' });

      // When
      const duplicateResponse = await duplicate(lib, null, id);
      const copyResponse = await copyTo(lib, null, id, lib.id);

      // Then
      await expectError(duplicateResponse, 401, 'unauthenticated');
      await expectError(copyResponse, 401, 'unauthenticated');
      expect(presentationCount(lib)).toBe(1);
    });

    it('POST duplicate and copy from another origin return 403 origin_rejected', async () => {
      // Given
      const lib = await newLibrary(iw.w);
      const id = seedPresentation(lib, { title: 'Quiz' });

      // When
      const duplicateResponse = await duplicate(lib, 'editor', id, { origin: FOREIGN_ORIGIN });
      const copyResponse = await copyTo(lib, 'editor', id, lib.id, { origin: FOREIGN_ORIGIN });

      // Then
      await expectError(duplicateResponse, 403, 'origin_rejected');
      await expectError(copyResponse, 403, 'origin_rejected');
      expect(presentationCount(lib)).toBe(1);
    });
  });
});

describe('target workspace roles (AC-2)', () => {
  const allowed: [string, Who, () => Promise<Library> | Library][] = [
    ['owner of an organization workspace', 'owner', () => newLibrary(iw.w)],
    ['admin of an organization workspace', 'admin', () => newLibrary(iw.w)],
    ['editor of an organization workspace', 'editor', () => newLibrary(iw.w)],
    ['owner of their own personal workspace', 'editor', () => personalLibrary(iw.w, 'editor')],
  ];

  it.each(allowed)(
    'POST copy as %s of the target returns 201 and the copy lives in the target only',
    async (_label, who, makeTarget) => {
      // Given
      const lib = await newLibrary(iw.w);
      const target = await makeTarget();
      const id = seedPresentation(lib, { title: 'Quiz' });

      // When
      const body = await copied(await copyTo(lib, who, id, target.id));

      // Then
      expect(presentationRow(target, body.presentation.id)?.workspace_id).toBe(target.id);
      expect(presentationRow(lib, body.presentation.id)?.workspace_id).toBe(target.id);
      expect(presentationCount(lib)).toBe(1);
    },
  );

  it('POST copy to a workspace where the caller is a viewer returns 403 and creates nothing', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    const target = await newLibrary(iw.w);
    setRole(target, 'editor', 'viewer');
    const { id } = await seedSource(iw, lib);
    const copy = onCopy(iw);
    const before = [stateOf(iw, target), limiterOf(iw).counted];

    // When
    const response = await copyTo(lib, 'editor', id, target.id);

    // Then
    await expectError(response, 403, 'forbidden');
    expect([stateOf(iw, target), limiterOf(iw).counted]).toEqual(before);
    expect(copy.calls()).toBe(0);
  });

  it.each([
    ['a workspace the caller is not a member of', 'member removed'],
    ['an unknown workspace id', 'unknown'],
    ["another user's personal workspace", 'personal'],
  ])(
    'POST copy to %s returns the same 404 workspace_not_found body as for an unknown id',
    async (_label, kind) => {
      // Given
      const lib = await newLibrary(iw.w);
      const { id } = await seedSource(iw, lib);
      const unknown = 'e0000000-0000-4000-8000-0000000000aa';
      let target: Library | undefined;
      if (kind === 'member removed') {
        target = await newLibrary(iw.w);
        setRole(target, 'editor', null);
      } else if (kind === 'personal') {
        target = personalLibrary(iw.w, 'admin');
      }
      const targetId = target?.id ?? unknown;
      const targetCountBefore = target ? presentationCount(target) : 0;
      const copy = onCopy(iw);
      const before = [stateOf(iw, lib), limiterOf(iw).counted];
      const reference = await copyTo(lib, 'editor', id, 'e0000000-0000-4000-8000-0000000000bb');

      // When
      const response = await copyTo(lib, 'editor', id, targetId);

      // Then
      await expectError(response, 404, 'workspace_not_found');
      const referenceText = await reference.text();
      const text = await response.text();
      expect(text).toBe(referenceText);
      expect(text).not.toContain(targetId);
      expect([stateOf(iw, lib), limiterOf(iw).counted]).toEqual(before);
      expect(copy.calls()).toBe(0);
      if (target) expect(presentationCount(target)).toBe(targetCountBefore);
    },
  );
});

describe('order of checks on duplicate (AC-3)', () => {
  it('answers 403 origin_rejected before 401 and the workspace check', async () => {
    // Given
    const path = `/api/workspaces/${UNKNOWN_ID}/presentations/abc/duplicate`;

    // When
    const response = await call(iw.w, null, 'POST', path, { origin: FOREIGN_ORIGIN });

    // Then
    await expectError(response, 403, 'origin_rejected');
  });

  it('answers 401 before 404 workspace_not_found', async () => {
    // Given
    const path = `/api/workspaces/${UNKNOWN_ID}/presentations/abc/duplicate`;

    // When
    const response = await call(iw.w, null, 'POST', path);

    // Then
    await expectError(response, 401, 'unauthenticated');
  });

  it('answers 404 workspace_not_found for a non-member before the presentation check', async () => {
    // Given
    const lib = await newLibrary(iw.w);

    // When
    const response = await duplicate(lib, 'outsider', UNKNOWN_ID);

    // Then
    await expectError(response, 404, 'workspace_not_found');
  });

  it('answers 403 forbidden for a viewer before the presentation check', async () => {
    // Given
    const lib = await newLibrary(iw.w);

    // When
    const response = await duplicate(lib, 'viewer', UNKNOWN_ID);

    // Then
    await expectError(response, 403, 'forbidden');
  });

  it('answers 404 presentation_not_found before the rate limit and does not count it', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    exhaustLimiter(iw, 'editor');
    const refusedBefore = limiterOf(iw).refused;

    // When
    const response = await duplicate(lib, 'editor', UNKNOWN_ID);

    // Then
    await expectError(response, 404, 'presentation_not_found');
    expect(limiterOf(iw).refused).toBe(refusedBefore);
  });

  it('answers 429 rate_limited before the presentation limit', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    const id = seedPresentation(lib, { title: 'Quiz' });
    fillTo(lib, 1000);
    exhaustLimiter(iw, 'editor');

    // When
    const response = await duplicate(lib, 'editor', id);

    // Then
    await expectError(response, 429, 'rate_limited');
    expect(presentationCount(lib)).toBe(1000);
  });

  it('answers 409 presentation_limit_reached when only the limit fails', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    const id = seedPresentation(lib, { title: 'Quiz' });
    fillTo(lib, 1000);

    // When
    const response = await duplicate(lib, 'editor', id);

    // Then
    await expectError(response, 409, 'presentation_limit_reached');
  });
});

describe('order of checks on copy (AC-3)', () => {
  it('answers 403 origin_rejected before 401, the workspace check and the body', async () => {
    // Given
    const path = `/api/workspaces/${UNKNOWN_ID}/presentations/abc/copy`;

    // When
    const response = await call(iw.w, null, 'POST', path, { origin: FOREIGN_ORIGIN, body: {} });

    // Then
    await expectError(response, 403, 'origin_rejected');
  });

  it('answers 401 before 404 workspace_not_found and the body', async () => {
    // Given
    const path = `/api/workspaces/${UNKNOWN_ID}/presentations/abc/copy`;

    // When
    const response = await call(iw.w, null, 'POST', path, { body: {} });

    // Then
    await expectError(response, 401, 'unauthenticated');
  });

  it('answers 404 workspace_not_found for a non-member of the source before the body check', async () => {
    // Given
    const lib = await newLibrary(iw.w);

    // When
    const response = await copyTo(lib, 'outsider', UNKNOWN_ID, undefined, { body: {} });

    // Then
    await expectError(response, 404, 'workspace_not_found');
  });

  it('answers 403 forbidden for a source viewer before the body check', async () => {
    // Given
    const lib = await newLibrary(iw.w);

    // When
    const response = await copyTo(lib, 'viewer', UNKNOWN_ID, undefined, { body: {} });

    // Then
    await expectError(response, 403, 'forbidden');
  });

  it('answers 400 validation_failed for an invalid body before the target check', async () => {
    // Given
    const lib = await newLibrary(iw.w);

    // When
    const response = await copyTo(lib, 'editor', UNKNOWN_ID, undefined, {
      body: { targetWorkspaceId: 'not-a-uuid' },
    });

    // Then
    await expectError(response, 400, 'validation_failed');
  });

  it('answers 404 workspace_not_found for an unknown target before the presentation check', async () => {
    // Given
    const lib = await newLibrary(iw.w);

    // When
    const response = await copyTo(lib, 'editor', UNKNOWN_ID, UNKNOWN_ID);

    // Then
    await expectError(response, 404, 'workspace_not_found');
  });

  it('answers 403 forbidden for a target viewer before the presentation check', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    const target = await newLibrary(iw.w);
    setRole(target, 'editor', 'viewer');

    // When
    const response = await copyTo(lib, 'editor', UNKNOWN_ID, target.id);

    // Then
    await expectError(response, 403, 'forbidden');
  });

  it('answers 404 presentation_not_found before the rate limit and does not count it', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    exhaustLimiter(iw, 'editor');
    const refusedBefore = limiterOf(iw).refused;

    // When
    const response = await copyTo(lib, 'editor', UNKNOWN_ID, lib.id);

    // Then
    await expectError(response, 404, 'presentation_not_found');
    expect(limiterOf(iw).refused).toBe(refusedBefore);
  });

  it('answers 429 rate_limited before the target presentation limit', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    const target = await newLibrary(iw.w);
    fillTo(target, 1000);
    const id = seedPresentation(lib, { title: 'Quiz' });
    exhaustLimiter(iw, 'editor');

    // When
    const response = await copyTo(lib, 'editor', id, target.id);

    // Then
    await expectError(response, 429, 'rate_limited');
  });

  it('answers 409 presentation_limit_reached before the storage quota and writes no file', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    const target = await newLibrary(iw.w);
    const { id } = await seedSource(iw, lib);
    fillTo(target, 1000);
    insertFiller(iw, QUOTA, target.id);
    const copy = onCopy(iw);

    // When
    const response = await copyTo(lib, 'editor', id, target.id);

    // Then
    await expectError(response, 409, 'presentation_limit_reached');
    expect([copy.calls(), iw.filesOf(target.id)]).toEqual([0, []]);
  });

  it('answers 409 storage_quota_exceeded when only the quota fails', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    const target = await newLibrary(iw.w);
    const { id } = await seedSource(iw, lib);
    insertFiller(iw, QUOTA, target.id);

    // When
    const response = await copyTo(lib, 'editor', id, target.id);

    // Then
    await expectError(response, 409, 'storage_quota_exceeded');
    expect([presentationCount(target), iw.filesOf(target.id)]).toEqual([0, []]);
  });
});

describe('request body and If-Match are ignored (AC-3)', () => {
  const extras: [
    string,
    { body?: unknown; contentType?: string; headers?: Record<string, string> },
  ][] = [
    ['a valid JSON body', { body: { title: 'Ignored' } }],
    ['an invalid JSON body', { body: '{not json', contentType: 'application/json' }],
    ['a text/plain body', { body: 'hello', contentType: 'text/plain' }],
    ['If-Match "abc"', { headers: { 'If-Match': '"abc"' } }],
    ['If-Match 999', { headers: ifMatch(999) }],
  ];

  it.each(extras)('POST duplicate with %s returns 201', async (_label, extra) => {
    // Given
    const lib = await newLibrary(iw.w);
    const id = seedPresentation(lib, { title: 'Quiz' });

    // When
    const response = await duplicate(lib, 'editor', id, extra);

    // Then
    expect((await duplicated(response)).title).toBe('Copy of Quiz');
  });

  it('POST copy with If-Match 1 while the source is at version 5 returns 201', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    const id = seedPresentation(lib, { title: 'Quiz', version: 5 });

    // When
    const response = await copyTo(lib, 'editor', id, lib.id, { headers: ifMatch(1) });

    // Then
    expect((await copied(response)).presentation.title).toBe('Quiz');
  });
});

describe('the source lookup is scoped to the workspace (AC-4)', () => {
  it('POST duplicate and copy of a presentation of another workspace return 404 presentation_not_found', async () => {
    // Given
    const a = await newLibrary(iw.w);
    const b = await newLibrary(iw.w);
    const foreign = seedPresentation(b, { title: 'Foreign' });
    const before = [stateOf(iw, a), stateOf(iw, b), limiterOf(iw).counted];

    // When
    const duplicateResponse = await duplicate(a, 'editor', foreign);
    const copyToB = await copyTo(a, 'editor', foreign, b.id);
    const copyToA = await copyTo(a, 'editor', foreign, a.id);

    // Then
    await expectError(duplicateResponse, 404, 'presentation_not_found');
    await expectError(copyToB, 404, 'presentation_not_found');
    await expectError(copyToA, 404, 'presentation_not_found');
    expect([stateOf(iw, a), stateOf(iw, b), limiterOf(iw).counted]).toEqual(before);
  });

  it.each([
    ['an unknown UUID', UNKNOWN_ID],
    ['a malformed id', 'abc'],
  ])(
    'POST duplicate and copy with %s return 404 presentation_not_found, never 400',
    async (_label, id) => {
      // Given
      const lib = await newLibrary(iw.w);

      // When
      const duplicateResponse = await duplicate(lib, 'editor', id);
      const copyResponse = await copyTo(lib, 'editor', id, lib.id);

      // Then
      await expectError(duplicateResponse, 404, 'presentation_not_found');
      await expectError(copyResponse, 404, 'presentation_not_found');
    },
  );
});

describe('the body of a duplicate is not read before the guard (AC-1)', () => {
  it('POST duplicate as a viewer with an invalid JSON body returns 403', async () => {
    // Given
    const lib = await newLibrary(iw.w);
    const id = seedPresentation(lib, { title: 'Quiz' });

    // When
    const response = await callLibrary(lib, 'viewer', 'POST', `/${id}/duplicate`, {
      body: '{not json',
    });

    // Then
    await expectError(response, 403, 'forbidden');
  });
});
