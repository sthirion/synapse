import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  UNKNOWN_ID,
  callLibrary,
  createLibraryWorld,
  errorOf,
  ifMatch,
  librarySnapshot,
  logEntries,
  newLibrary,
  seedPresentation,
  type Library,
  type World,
} from './presentation-http-test-support.js';
import { PresentationService } from './presentation-service.js';
import {
  mutationOf,
  seedImage,
  slideCall,
  slideIdsOf,
  updateSlideRow,
  versionOf,
} from './presentation-slide-test-support.js';

let world: World;

beforeAll(async () => {
  world = await createLibraryWorld();
}, 120_000);

afterEach(() => {
  vi.restoreAllMocks();
});

function seed(lib: Library, slides = 3) {
  const presentationId = seedPresentation(lib, { title: 'Logged', version: 1, slides });
  return { presentationId, slideIds: slideIdsOf(lib, presentationId) };
}

const SUCCESS_EVENTS = [
  'slide_added',
  'slide_updated',
  'slide_deleted',
  'slide_duplicated',
  'slides_reordered',
];

const slideEvents = (presentationId: string) =>
  SUCCESS_EVENTS.flatMap((event) => logEntries(world.h, event)).filter(
    (entry) => entry['presentationId'] === presentationId,
  );

describe('slide success logs (AC-12)', () => {
  it('writes one info entry per operation with only ids and never config, notes or alt text', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = seed(lib);
    const imageId = seedImage(lib);
    const secrets = ['zq-config-title-41', 'zq-notes-text-42', 'zq-alt-text-43'];

    // When
    const added = await mutationOf(
      await slideCall(lib, 'editor', 'POST', presentationId, '/slides', {
        body: { type: 'content' },
        headers: ifMatch(1),
      }),
      201,
    );
    const updated = await mutationOf(
      await slideCall(lib, 'editor', 'PATCH', presentationId, `/slides/${added.slide.id}`, {
        body: {
          config: { title: secrets[0], body: '' },
          notes: secrets[1],
          imageId,
          imageAlt: secrets[2],
        },
        headers: ifMatch(2),
      }),
      200,
    );
    const duplicated = await mutationOf(
      await slideCall(
        lib,
        'editor',
        'POST',
        presentationId,
        `/slides/${added.slide.id}/duplicate`,
        {
          headers: ifMatch(3),
        },
      ),
      201,
    );
    await versionOf(
      await slideCall(lib, 'editor', 'PUT', presentationId, '/slide-order', {
        body: { slideIds: [...slideIdsOf(lib, presentationId)].reverse() },
        headers: ifMatch(4),
      }),
    );
    await versionOf(
      await slideCall(lib, 'editor', 'DELETE', presentationId, `/slides/${slideIds[0]}`, {
        headers: ifMatch(5),
      }),
    );

    // Then
    const expected: [string, string | undefined][] = [
      ['slide_added', added.slide.id],
      ['slide_updated', updated.slide.id],
      ['slide_duplicated', duplicated.slide.id],
      ['slides_reordered', undefined],
      ['slide_deleted', slideIds[0]],
    ];
    for (const [event, slideId] of expected) {
      const entries = logEntries(world.h, event).filter(
        (entry) => entry['presentationId'] === presentationId,
      );
      expect(entries).toHaveLength(1);
      const keys = ['level', 'msg', 'presentationId', 'requestId', 'time', 'userId', 'workspaceId'];
      expect(Object.keys(entries[0] ?? {}).sort()).toEqual(
        (slideId === undefined ? keys : [...keys, 'slideId']).sort(),
      );
      expect(entries[0]).toMatchObject({
        level: 'info',
        userId: world.people.editor.id,
        workspaceId: lib.id,
        ...(slideId === undefined ? {} : { slideId }),
      });
    }
    const text = world.h.lines.join('\n').toLowerCase();
    for (const secret of secrets) expect(text).not.toContain(secret);
  });

  it.each([
    {
      label: 'a draft config failure',
      run: (lib: Library, p: string, s: string[]) =>
        slideCall(lib, 'editor', 'PATCH', p, `/slides/${s[0]}`, {
          body: { config: { title: 'zq-leak-title-51'.repeat(20), extra: 'zq-leak-key-52' } },
          headers: ifMatch(1),
        }),
      secrets: ['zq-leak-title-51', 'zq-leak-key-52'],
    },
    {
      label: 'an unknown slide type',
      run: (lib: Library, p: string) =>
        slideCall(lib, 'editor', 'POST', p, '/slides', {
          body: { type: 'zq-leak-type-53' },
          headers: ifMatch(1),
        }),
      secrets: ['zq-leak-type-53'],
    },
    {
      label: 'an unknown image id',
      run: (lib: Library, p: string, s: string[]) =>
        slideCall(lib, 'editor', 'PATCH', p, `/slides/${s[0]}`, {
          body: { imageId: '6f1c2d3e-aaaa-4bbb-8ccc-0123456789ab', notes: 'zq-leak-notes-54' },
          headers: ifMatch(1),
        }),
      secrets: ['6f1c2d3e-aaaa-4bbb-8ccc-0123456789ab', 'zq-leak-notes-54'],
    },
    {
      label: 'a wrong reorder set',
      run: (lib: Library, p: string, s: string[]) =>
        slideCall(lib, 'editor', 'PUT', p, '/slide-order', {
          body: { slideIds: [s[0], s[1], '7a1c2d3e-bbbb-4ccc-8ddd-0123456789cd'] },
          headers: ifMatch(1),
        }),
      secrets: ['7a1c2d3e-bbbb-4ccc-8ddd-0123456789cd'],
    },
    {
      label: 'an unknown slide id',
      run: (lib: Library, p: string) =>
        slideCall(lib, 'editor', 'PATCH', p, `/slides/${UNKNOWN_ID}`, {
          body: { notes: 'zq-leak-notes-55', imageAlt: 'zq-leak-alt-56' },
          headers: ifMatch(1),
        }),
      secrets: ['zq-leak-notes-55', 'zq-leak-alt-56'],
    },
  ])(
    'a refused request with $label writes no slide entry and leaks nothing into the body or log',
    async ({ run, secrets }) => {
      // Given
      const lib = await newLibrary(world);
      const { presentationId, slideIds } = seed(lib);
      const before = librarySnapshot(lib);

      // When
      const response = await run(lib, presentationId, slideIds);

      // Then
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
      const body = JSON.stringify(await errorOf(response)).toLowerCase();
      const text = world.h.lines.join('\n').toLowerCase();
      for (const secret of secrets) {
        expect(body).not.toContain(secret);
        expect(text).not.toContain(secret);
      }
      expect(slideEvents(presentationId)).toEqual([]);
      expect(librarySnapshot(lib)).toBe(before);
    },
  );

  it('a stale or missing If-Match writes no slide entry', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId } = seed(lib);

    // When
    await slideCall(lib, 'editor', 'POST', presentationId, '/slides', {
      body: { type: 'content' },
      headers: ifMatch(9),
    });
    await slideCall(lib, 'editor', 'POST', presentationId, '/slides', {
      body: { type: 'content' },
    });

    // Then
    expect(slideEvents(presentationId)).toEqual([]);
  });

  it('answers 500 internal_error without the stored type when a slide cannot be read, and rolls back', async () => {
    // Given
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = seed(lib);
    updateSlideRow(lib, slideIds[0] ?? '', { type: 'zq-stored-type-61' });
    const before = librarySnapshot(lib);

    // When
    const response = await slideCall(
      lib,
      'editor',
      'PATCH',
      presentationId,
      `/slides/${slideIds[0]}`,
      {
        body: { notes: 'x' },
        headers: ifMatch(1),
      },
    );

    // Then
    expect(response.status).toBe(500);
    expect(await errorOf(response)).toEqual({
      code: 'internal_error',
      message: 'An unexpected error occurred.',
    });
    expect(world.h.lines.join('\n').toLowerCase()).not.toContain('zq-stored-type-61');
    expect(librarySnapshot(lib)).toBe(before);
  });
});

describe('snapshot is not reachable over HTTP (AC-11)', () => {
  it('no slide route calls snapshot()', async () => {
    // Given
    const spy = vi.spyOn(PresentationService.prototype, 'snapshot');
    const lib = await newLibrary(world);
    const { presentationId, slideIds } = seed(lib);

    // When
    const added = await mutationOf(
      await slideCall(lib, 'editor', 'POST', presentationId, '/slides', {
        body: { type: 'content' },
        headers: ifMatch(1),
      }),
      201,
    );
    await slideCall(lib, 'editor', 'PATCH', presentationId, `/slides/${slideIds[0]}`, {
      body: { notes: 'n' },
      headers: ifMatch(2),
    });
    await slideCall(lib, 'editor', 'POST', presentationId, `/slides/${slideIds[0]}/duplicate`, {
      headers: ifMatch(3),
    });
    await slideCall(lib, 'editor', 'PUT', presentationId, '/slide-order', {
      body: { slideIds: [...slideIdsOf(lib, presentationId)].reverse() },
      headers: ifMatch(4),
    });
    await slideCall(lib, 'editor', 'DELETE', presentationId, `/slides/${added.slide.id}`, {
      headers: ifMatch(5),
    });
    await callLibrary(lib, 'owner', 'GET', `/${presentationId}`);

    // Then
    expect(spy).not.toHaveBeenCalled();
  });

  it.each(['/snapshot', '/slides', '/slide-order'])(
    'GET %s under a presentation answers no snapshot data',
    async (suffix) => {
      // Given
      const lib = await newLibrary(world);
      const { presentationId } = seed(lib);

      // When
      const response = await slideCall(lib, 'owner', 'GET', presentationId, suffix);

      // Then
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await response.text()).not.toContain(presentationId);
    },
  );
});
