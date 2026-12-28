import { sessionResponse } from '@synapse/shared';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  FOREIGN_ORIGIN,
  UNKNOWN_ID,
  callLibrary,
  createLibraryWorld,
  errorOf,
  ifMatch,
  newLibrary,
  seedPresentation,
  type CallOptions,
  type Library,
  type Who,
  type World,
} from '../presentations/presentation-http-test-support.js';
import {
  seedImage,
  slideCall,
  slideIdsOf,
  updateSlideRow,
} from '../presentations/presentation-slide-test-support.js';
import { pickJoinCode } from './join-code.js';
import {
  createHost,
  failInserts,
  hostCall,
  liveRows,
  sessionRow,
  startCall,
  startSession,
} from './live-spec-support.js';
import { SessionManager } from './session-manager.js';

let world: World;
const manager = new SessionManager();
/** Codes the next starts pick, in order; random ones when empty. */
let picks: string[] = [];
let pickCount = 0;

beforeAll(async () => {
  world = await createLibraryWorld({
    sessionManager: manager,
    pickJoinCode: () => {
      pickCount += 1;
      return picks.shift() ?? pickJoinCode();
    },
  });
}, 120_000);

beforeEach(() => {
  picks = [];
  pickCount = 0;
});

const imageRows = (lib: Library, sessionId: string) =>
  lib.w.h.queryAll<{ image_id: string }>(
    'SELECT image_id FROM session_images WHERE session_id = ? ORDER BY image_id',
    sessionId,
  );

const sessionCount = (lib: Library): number =>
  lib.w.h.queryAll<{ n: number }>(
    'SELECT COUNT(*) AS n FROM sessions WHERE workspace_id = ?',
    lib.id,
  )[0]?.n ?? Number.NaN;

const startedSessionOf = async (response: Response) => {
  expect(response.status).toBe(201);
  return sessionResponse.parse(await response.json()).session;
};

describe('POST .../presentations/:presentationId/sessions (AC-1)', () => {
  it.each(['owner', 'admin', 'editor'] as const)(
    'by the %s answers 201 with a lobby session hosted by the caller',
    async (who) => {
      // Given
      const lib = await newLibrary(world);
      const presentationId = seedPresentation(lib, { title: 'Started' });

      // When
      const response = await startCall(lib, who, presentationId);

      // Then
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      const session = await startedSessionOf(response);
      expect(session).toMatchObject({ title: 'Started', status: 'lobby' });
      expect(session.joinCode).toMatch(/^\d{6}$/);
      expect(sessionRow(lib, session.id)).toMatchObject({
        workspace_id: lib.id,
        presentation_id: presentationId,
        host_user_id: world.people[who].id,
        mode: 'live',
        status: 'lobby',
        join_code: session.joinCode,
        started_at: Date.parse(session.startedAt),
        display_token_hash: null,
        ended_at: null,
      });
      expect(manager.get(session.id)).toMatchObject({
        sessionId: session.id,
        workspaceId: lib.id,
      });
    },
  );

  it('stores the snapshot in slide order, one row per distinct image and the initial state', async () => {
    // Given
    const lib = await newLibrary(world);
    const presentationId = seedPresentation(lib, { title: 'Pictures', slides: 3 });
    const slideIds = slideIdsOf(lib, presentationId);
    const shared = seedImage(lib);
    const other = seedImage(lib);
    [shared, shared, other].forEach((imageId, index) => {
      updateSlideRow(lib, slideIds[index] ?? '', { image_id: imageId, image_decorative: 1 });
    });

    // When
    const session = await startedSessionOf(await startCall(lib, 'editor', presentationId));

    // Then
    const row = sessionRow(lib, session.id);
    const snapshot = JSON.parse(row?.content_snapshot ?? '{}') as {
      presentationTitle: string;
      slides: { id: string; image: { id: string } }[];
    };
    expect(snapshot.presentationTitle).toBe('Pictures');
    expect(snapshot.slides.map((slide) => slide.id)).toEqual(slideIds);
    expect(snapshot.slides.map((slide) => slide.image.id)).toEqual([shared, shared, other]);
    expect(JSON.parse(row?.state ?? '{}')).toEqual({
      seq: 0,
      slideIndex: -1,
      phase: 'idle',
      deadline: null,
      joinLocked: false,
      bannerVisible: true,
      blank: false,
      standings: 'hidden',
      slideStates: {},
    });
    expect(imageRows(lib, session.id).map((image) => image.image_id)).toEqual(
      [shared, other].sort(),
    );
  });

  it('records startedAt from the clock at the time of the start', async () => {
    // Given
    const at = Date.parse('2026-12-24T17:00:00.000Z');
    const lib = await createHost({ now: () => at });
    const presentationId = seedPresentation(lib, { title: 'Clock' });

    // When
    const session = await startedSessionOf(await startCall(lib, 'owner', presentationId));

    // Then
    expect(session.startedAt).toBe('2026-12-24T17:00:00.000Z');
  });

  const changes: [string, (lib: Library, id: string) => Promise<Response[]>][] = [
    [
      'edited',
      async (lib, id) => [
        await slideCall(lib, 'editor', 'PATCH', id, `/slides/${slideIdsOf(lib, id)[0]}`, {
          body: { config: { title: 'Changed', body: '' } },
          headers: ifMatch(1),
        }),
      ],
    ],
    [
      'renamed',
      async (lib, id) => [
        await callLibrary(lib, 'editor', 'PATCH', `/${id}`, {
          body: { title: 'Renamed' },
          headers: ifMatch(1),
        }),
      ],
    ],
    ['archived', async (lib, id) => [await callLibrary(lib, 'editor', 'POST', `/${id}/archive`)]],
    [
      'deleted',
      async (lib, id) => [
        await callLibrary(lib, 'editor', 'POST', `/${id}/archive`),
        await callLibrary(lib, 'editor', 'DELETE', `/${id}`),
      ],
    ],
  ];

  it.each(changes)(
    'keeps title, snapshot and status when the presentation is %s afterwards',
    async (_change, apply) => {
      // Given
      const lib = await newLibrary(world);
      const { id, presentationId } = await startSession(lib, 'editor', 'Original');
      const before = sessionRow(lib, id);

      // When
      const responses = await apply(lib, presentationId);

      // Then
      expect(responses.every((response) => response.ok)).toBe(true);
      expect(sessionRow(lib, id)).toMatchObject({
        status: 'lobby',
        title: 'Original',
        content_snapshot: before?.content_snapshot,
        join_code: before?.join_code,
      });
      const read = await hostCall(lib, 'editor', 'GET', `/sessions/${id}`);
      expect(await read.json()).toMatchObject({ session: { title: 'Original', status: 'lobby' } });
    },
  );

  it.each(['session_images', 'sessions'])(
    'answers 500 internal_error and stores nothing when the insert into %s fails',
    async (table) => {
      // Given
      const lib = await newLibrary(world);
      const presentationId = seedPresentation(lib, { title: 'Zq Secret Plan' });
      updateSlideRow(lib, slideIdsOf(lib, presentationId)[0] ?? '', {
        image_id: seedImage(lib),
        image_decorative: 1,
      });
      const before = liveRows(lib);
      const loggedBefore = world.h.lines.length;
      picks = ['918273'];
      const added: string[] = [];
      const add = manager.add.bind(manager);
      manager.add = (session) => {
        added.push(session.sessionId);
        add(session);
      };
      const restore = failInserts(lib, table);

      // When
      let response: Response;
      try {
        response = await startCall(lib, 'owner', presentationId);
      } finally {
        restore();
        manager.add = add;
      }

      // Then
      expect(response.status).toBe(500);
      expect(await errorOf(response)).toEqual({
        code: 'internal_error',
        message: 'An unexpected error occurred.',
      });
      expect(liveRows(lib)).toBe(before);
      expect(added).toEqual([]);
      const logged = world.h.lines.slice(loggedBefore).join('\n');
      expect(logged).toContain('unhandled_error');
      expect(logged).not.toContain('918273');
      expect(logged.toLowerCase()).not.toContain('zq secret plan');
    },
  );
});

describe('join code (AC-2)', () => {
  it('keeps leading zeros and picks again when an active session holds the code', async () => {
    // Given
    const lib = await newLibrary(world);
    picks = ['000042'];
    const first = await startSession(lib);
    picks = ['000042', '000043'];

    // When
    const second = await startSession(lib);

    // Then
    expect(first.code).toBe('000042');
    expect(second.code).toBe('000043');
  });

  it('uses the code of an ended session again', async () => {
    // Given
    const lib = await newLibrary(world);
    picks = ['000077'];
    const first = await startSession(lib);
    expect((await hostCall(lib, 'owner', 'POST', `/sessions/${first.id}/end`)).status).toBe(200);
    picks = ['000077'];

    // When
    const second = await startSession(lib);

    // Then
    expect(second.code).toBe('000077');
  });

  it('starts with the 20th pick after 19 taken ones', async () => {
    // Given
    const lib = await newLibrary(world);
    picks = ['000111'];
    await startSession(lib);
    picks = [...Array<string>(19).fill('000111'), '000112'];

    // When
    const second = await startSession(lib);

    // Then
    expect(second.code).toBe('000112');
  });

  it('answers 500 internal_error after 20 taken picks, stores nothing and logs no code or title', async () => {
    // Given
    const lib = await newLibrary(world);
    picks = ['918274'];
    await startSession(lib);
    picks = Array<string>(21).fill('918274');
    pickCount = 0;
    const presentationId = seedPresentation(lib, { title: 'Zq Secret Plan' });
    const before = liveRows(lib);
    const loggedBefore = world.h.lines.length;

    // When
    const response = await startCall(lib, 'owner', presentationId);

    // Then
    expect(response.status).toBe(500);
    expect((await errorOf(response)).code).toBe('internal_error');
    expect(pickCount).toBe(20);
    expect(liveRows(lib)).toBe(before);
    const logged = world.h.lines.slice(loggedBefore).join('\n');
    expect(logged).not.toContain('918274');
    expect(logged.toLowerCase()).not.toContain('zq secret plan');
  });
});

describe('start refused (AC-3)', () => {
  interface Refusal {
    label: string;
    who?: Who | null;
    options?: CallOptions;
    presentation?: 'unknown' | 'malformed' | 'other-workspace' | 'empty';
    workspace?: 'unknown';
    status: number;
    code: string;
  }

  const bad = { body: { extra: 1 } };
  const foreign = { origin: FOREIGN_ORIGIN };
  const refusals: Refusal[] = [
    { label: 'a foreign Origin', options: foreign, status: 403, code: 'origin_rejected' },
    { label: 'a missing Origin', options: { origin: null }, status: 403, code: 'origin_rejected' },
    {
      label: 'a foreign Origin and no sign-in',
      who: null,
      options: foreign,
      status: 403,
      code: 'origin_rejected',
    },
    { label: 'no sign-in', who: null, status: 401, code: 'unauthenticated' },
    {
      label: 'no sign-in and an unknown workspace',
      who: null,
      workspace: 'unknown',
      status: 401,
      code: 'unauthenticated',
    },
    { label: 'a non-member', who: 'outsider', status: 404, code: 'workspace_not_found' },
    {
      label: 'an unknown workspace',
      workspace: 'unknown',
      status: 404,
      code: 'workspace_not_found',
    },
    {
      label: 'a non-member with an invalid body',
      who: 'outsider',
      options: bad,
      status: 404,
      code: 'workspace_not_found',
    },
    { label: 'a viewer', who: 'viewer', status: 403, code: 'forbidden' },
    {
      label: 'a viewer with an invalid body',
      who: 'viewer',
      options: bad,
      status: 403,
      code: 'forbidden',
    },
    { label: 'an extra body key', options: bad, status: 400, code: 'validation_failed' },
    { label: 'no body', options: { body: undefined }, status: 400, code: 'validation_failed' },
    { label: 'invalid JSON', options: { body: '{' }, status: 400, code: 'validation_failed' },
    { label: 'an array body', options: { body: [] }, status: 400, code: 'validation_failed' },
    { label: 'a null body', options: { body: 'null' }, status: 400, code: 'validation_failed' },
    {
      label: 'an invalid body and an unknown presentation',
      options: bad,
      presentation: 'unknown',
      status: 400,
      code: 'validation_failed',
    },
    {
      label: 'an unknown presentation',
      presentation: 'unknown',
      status: 404,
      code: 'presentation_not_found',
    },
    {
      label: 'a malformed presentation id',
      presentation: 'malformed',
      status: 404,
      code: 'presentation_not_found',
    },
    {
      label: 'a presentation of another workspace with an active session',
      presentation: 'other-workspace',
      status: 404,
      code: 'presentation_not_found',
    },
    {
      label: 'a presentation without slides',
      presentation: 'empty',
      status: 409,
      code: 'presentation_empty',
    },
  ];

  it.each(refusals)(
    'with $label answers $status $code and stores nothing',
    async ({ who = 'editor', options, presentation, workspace, status, code }) => {
      // Given
      const lib = await newLibrary(world);
      const ids = {
        unknown: () => UNKNOWN_ID,
        malformed: () => 'not-an-id',
        'other-workspace': async () => (await startSession(await newLibrary(world))).presentationId,
        empty: () => seedPresentation(lib, { title: 'Empty', slides: 0 }),
      };
      const presentationId = presentation
        ? await ids[presentation]()
        : seedPresentation(lib, { title: 'Refused' });
      const target = workspace ? { ...lib, id: UNKNOWN_ID } : lib;
      const before = liveRows(lib);

      // When
      const response = await startCall(target, who, presentationId, options);

      // Then
      expect(response.status).toBe(status);
      expect((await errorOf(response)).code).toBe(code);
      expect(liveRows(lib)).toBe(before);
    },
  );

  it.each([
    { label: 'still ready', change: () => {} },
    {
      label: 'left without slides',
      change: (lib: Library, id: string) => {
        lib.w.h.sqlite.prepare('DELETE FROM slides WHERE presentation_id = ?').run(id);
      },
    },
    {
      label: 'no longer ready',
      change: (lib: Library, id: string) => {
        updateSlideRow(lib, slideIdsOf(lib, id)[0] ?? '', { ready: 0 });
      },
    },
  ])(
    'with a colleague’s active session and the presentation $label answers 409 session_already_active',
    async ({ change }) => {
      // Given
      const lib = await newLibrary(world);
      const { id, presentationId } = await startSession(lib, 'admin');
      change(lib, presentationId);
      const before = liveRows(lib);

      // When
      const response = await startCall(lib, 'editor', presentationId);

      // Then
      expect(response.status).toBe(409);
      const error = await errorOf(response);
      expect(error.code).toBe('session_already_active');
      expect(error.details?.map((detail) => detail.meta)).toEqual([{ sessionId: id }]);
      expect(liveRows(lib)).toBe(before);
    },
  );

  it('with slides that are not ready lists each one with its position, in order', async () => {
    // Given
    const lib = await newLibrary(world);
    const presentationId = seedPresentation(lib, { title: 'Draft', slides: 3 });
    const slideIds = slideIdsOf(lib, presentationId);
    for (const slideId of [slideIds[2], slideIds[0]]) {
      updateSlideRow(lib, slideId ?? '', { config: '{"title":"","body":""}', ready: 0 });
    }

    // When
    const response = await startCall(lib, 'editor', presentationId);

    // Then
    expect(response.status).toBe(409);
    const error = await errorOf(response);
    expect(error.code).toBe('presentation_not_ready');
    expect(error.details?.map((detail) => detail.meta)).toEqual([
      { slideId: slideIds[0], position: 0 },
      { slideId: slideIds[2], position: 2 },
    ]);
    expect(sessionCount(lib)).toBe(0);
  });

  it('gives one of two simultaneous starts 201 and the other 409 with its id', async () => {
    // Given
    const lib = await newLibrary(world);
    const presentationId = seedPresentation(lib, { title: 'Race' });

    // When
    const responses = await Promise.all([
      startCall(lib, 'editor', presentationId),
      startCall(lib, 'admin', presentationId),
    ]);

    // Then
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    const winner = responses.find((response) => response.status === 201);
    const loser = responses.find((response) => response.status === 409);
    const { session } = sessionResponse.parse(await winner?.json());
    const error = await errorOf(loser as Response);
    expect(error.code).toBe('session_already_active');
    expect(error.details?.[0]?.meta).toEqual({ sessionId: session.id });
    expect(sessionCount(lib)).toBe(1);
  });

  it('starts again with 201 once the earlier session has ended', async () => {
    // Given
    const lib = await newLibrary(world);
    const { id, presentationId } = await startSession(lib);
    await hostCall(lib, 'owner', 'POST', `/sessions/${id}/end`);

    // When
    const response = await startCall(lib, 'owner', presentationId);

    // Then
    expect(response.status).toBe(201);
  });
});
