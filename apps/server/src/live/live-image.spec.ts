import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createImageCleanupJob } from '../images/image-cleanup-job.js';
import { ImageReferenceRegistry } from '../images/image-references.js';
import { createImageRepository } from '../images/image-repository.js';
import { createImageStore } from '../images/image-store.js';
import { createDatabase } from '../db/database.js';
import { createLogger } from '../logger.js';
import { createSessionImageReferenceProvider } from './image-references.js';
import {
  createWorld,
  registerRestartCleanup,
  type SeededImage,
  type World,
} from './restart-spec-support.js';
import type { LiveSession } from './socket-spec-support.js';

registerRestartCleanup();
vi.setConfig({ testTimeout: 60_000 });

const NOT_FOUND = { error: { code: 'image_not_found', message: 'Image not found.' } };

const imagePath = (sessionId: string, imageId: string): string =>
  `/api/live/sessions/${sessionId}/images/${imageId}`;

/** An organization session with one image, hosted by an editor who is not the owner. */
async function room() {
  const w = createWorld();
  await w.start();
  const owner = await w.signUp();
  const workspaceId = await w.organization(owner);
  const host = await w.signUp('host@example.com', 'Host');
  w.addMember(workspaceId, host.id, 'editor');
  const image = w.addImage(workspaceId, host.id);
  const session = await w.startSession(
    host,
    [{ type: 'content', config: { title: 'One', body: '' }, imageId: image.id }],
    { workspaceId },
  );
  const ada = await w.join(session, 'Ada');
  const display = await w.displayLink(session);
  const get = (cookie: string | undefined, sessionId = session.id, imageId = image.id) =>
    w.request('GET', imagePath(sessionId, imageId), cookie ? { cookie } : {});
  return { w, owner, host, workspaceId, image, session, ada, display, get };
}

type Room = Awaited<ReturnType<typeof room>>;

async function expectImage(response: Response, image: SeededImage): Promise<void> {
  expect(response.status).toBe(200);
  expect(Object.fromEntries(response.headers)).toMatchObject({
    'content-type': 'image/webp',
    'content-length': String(image.bytes.length),
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, max-age=31536000, immutable',
  });
  expect(Buffer.from(await response.arrayBuffer())).toEqual(image.bytes);
}

async function expectRefused(response: Response): Promise<void> {
  expect(response.status).toBe(404);
  expect(response.headers.get('cache-control')).toBe('no-store');
  // The exact text, so no refusal can be told from another.
  expect(await response.text()).toBe(JSON.stringify(NOT_FOUND));
}

const removeParticipant = (w: World, id: string, status = 'removed'): unknown =>
  w.sqlite().prepare('UPDATE participants SET status = ? WHERE id = ?').run(status, id);

describe('GET /api/live/sessions/:sessionId/images/:imageId (AC-8)', () => {
  it.each<[string, (r: Room) => string]>([
    ['host', (r) => r.host.cookie],
    ['active participant', (r) => r.ada.cookie],
    ['display', (r) => r.display.cookie],
  ])('gives the %s the image with the headers of the editor route', async (_name, cookie) => {
    // Given
    const r = await room();

    // When
    const response = await r.get(cookie(r));

    // Then
    await expectImage(response, r.image);
  });

  it('accepts one valid credential whatever else is sent', async () => {
    // Given: a removed participant's cookie beside the current display cookie
    const r = await room();
    removeParticipant(r.w, r.ada.id);

    // When
    const response = await r.get(`${r.ada.cookie}; ${r.display.cookie}; ${r.owner.cookie}`);

    // Then
    await expectImage(response, r.image);
  });

  it.each<[string, (r: Room) => unknown]>([
    [
      'the image was removed from the presentation',
      (r) => r.w.sqlite().prepare('UPDATE slides SET image_id = NULL, image_decorative = 0').run(),
    ],
    [
      'the presentation was deleted',
      async (r) => {
        const url = `/api/workspaces/${r.workspaceId}/presentations/${r.session.presentationId}`;
        const { cookie } = r.owner;
        const archived = await r.w.request('POST', `${url}/archive`, { cookie });
        expect(archived.status).toBe(200);
        const response = await r.w.request('DELETE', url, { cookie });
        expect(response.status).toBe(204);
      },
    ],
  ])('still serves it after %s', async (_name, change) => {
    // Given
    const r = await room();

    // When
    await change(r);

    // Then
    await expectImage(await r.get(r.ada.cookie), r.image);
  });

  it('gives it to a participant who was removed and then restored', async () => {
    // Given
    const r = await room();
    removeParticipant(r.w, r.ada.id);
    await expectRefused(await r.get(r.ada.cookie));

    // When
    removeParticipant(r.w, r.ada.id, 'active');

    // Then
    await expectImage(await r.get(r.ada.cookie), r.image);
  });

  it('serves it for a session that is not held after a restart (AC-6)', async () => {
    // Given
    const r = await room();
    await r.w.stop();
    r.w.sqlite().prepare("UPDATE sessions SET state = 'not json'").run();

    // When
    await r.w.start();

    // Then
    expect(r.w.entries('live_restore_failed')).toHaveLength(1);
    await expectImage(await r.get(r.ada.cookie), r.image);
    await expectRefused(await r.get(undefined));
  });

  it('answers 200 to 50 participants asking at once from one address', async () => {
    // Given
    const r = await room();
    const cookies: string[] = [];
    for (let index = 0; index < 50; index += 1) {
      cookies.push((await r.w.join(r.session, `Guest ${index}`)).cookie);
    }

    // When
    const responses = await Promise.all(
      cookies.map((cookie) =>
        r.w.request('GET', imagePath(r.session.id, r.image.id), { cookie, ip: '203.0.113.7' }),
      ),
    );

    // Then
    expect(new Set(cookies).size).toBe(50);
    expect(responses.map((response) => response.status)).toEqual(Array(50).fill(200));
    await Promise.all(responses.map((response) => response.arrayBuffer()));
  });
});

describe('refused live images (AC-9)', () => {
  type Ask = (r: Room) => Promise<Response>;

  const changed =
    (sql: string, cookie: (r: Room) => string, ...values: ((r: Room) => string)[]): Ask =>
    (r) => {
      r.w
        .sqlite()
        .prepare(sql)
        .run(...values.map((value) => value(r)));
      return r.get(cookie(r));
    };

  it.each<[string, Ask]>([
    ['a session id that is not a UUID', (r) => r.get(r.host.cookie, 'nope')],
    ['an image id that is not a UUID', (r) => r.get(r.host.cookie, r.session.id, 'nope')],
    ['an unknown session', (r) => r.get(r.host.cookie, randomUUID())],
    [
      'an ended session and its host',
      async (r) => {
        expect((await r.w.hostCall(r.session, 'end')).status).toBe(200);
        return r.get(r.host.cookie);
      },
    ],
    ['no cookie at all', (r) => r.get(undefined)],
    ['the workspace owner who is not the host', (r) => r.get(r.owner.cookie)],
    [
      'a host who signed out',
      async (r) => {
        const { cookie } = r.host;
        const signedOut = await r.w.request('POST', '/api/auth/sign-out', { cookie, body: {} });
        expect(signedOut.status).toBe(200);
        return r.get(cookie);
      },
    ],
    [
      'a host whose sign-in session has expired',
      (r) => {
        const expired = r.w
          .sqlite()
          .prepare('UPDATE auth_sessions SET expires_at = ? WHERE user_id = ?')
          .run(Date.now() - 1, r.host.id);
        expect(expired.changes).toBe(1);
        return r.get(r.host.cookie);
      },
    ],
    [
      'a host whose role lost session.run',
      changed(
        "UPDATE memberships SET role = 'viewer' WHERE user_id = ?",
        (r) => r.host.cookie,
        (r) => r.host.id,
      ),
    ],
    [
      'a host who was removed from the workspace',
      changed(
        'DELETE FROM memberships WHERE user_id = ?',
        (r) => r.host.cookie,
        (r) => r.host.id,
      ),
    ],
    [
      'a removed participant',
      (r) => {
        removeParticipant(r.w, r.ada.id);
        return r.get(r.ada.cookie);
      },
    ],
    [
      'a display cookie of a replaced link',
      async (r) => {
        await r.w.displayLink(r.session);
        return r.get(r.display.cookie);
      },
    ],
    [
      'a participant cookie of another session',
      async (r) => {
        const other: LiveSession = await r.w.startSession(r.host, [
          { type: 'content', config: { title: 'Other', body: '' } },
        ]);
        const person = await r.w.join(other, 'Grace');
        const renamed = person.cookie.replace(other.id, r.session.id);
        return r.get(`${person.cookie}; ${renamed}`);
      },
    ],
    [
      'a display cookie of another session',
      async (r) => {
        const other: LiveSession = await r.w.startSession(r.host, [
          { type: 'content', config: { title: 'Other', body: '' } },
        ]);
        const screen = await r.w.displayLink(other);
        const renamed = screen.cookie.replace(other.id, r.session.id);
        return r.get(`${screen.cookie}; ${renamed}`);
      },
    ],
    [
      'an image of the same workspace that is not in the snapshot',
      (r) => r.get(r.host.cookie, r.session.id, r.w.addImage(r.workspaceId, r.host.id).id),
    ],
    [
      'an image whose file is missing',
      (r) => {
        rmSync(r.image.file);
        return r.get(r.host.cookie);
      },
    ],
  ])('answers the one 404 for %s', async (_name, ask) => {
    // Given
    const r = await room();

    // When
    const response = await ask(r);

    // Then
    await expectRefused(response);
  });

  it('logs a missing file once', async () => {
    // Given
    const r = await room();
    rmSync(r.image.file);

    // When
    await expectRefused(await r.get(r.host.cookie));

    // Then
    expect(r.w.entries('image_file_missing')).toEqual([
      expect.objectContaining({ level: 'warn', imageId: r.image.id }),
    ]);
  });
});

describe('images after an automatic ending (AC-10)', () => {
  it('keeps the row and file through the image cleanup, and stops serving them', async () => {
    // Given: ended by the 8-hour limit at a restart, with no slide using the image any more
    const r = await room();
    await r.w.stop();
    r.w.sqlite().prepare('UPDATE sessions SET started_at = 1').run();
    r.w.sqlite().prepare('UPDATE slides SET image_id = NULL, image_decorative = 0').run();
    await r.w.start();
    expect(r.w.row(r.session.id)?.ended_reason).toBe('max_duration');
    const db = createDatabase(r.w.sqlite());
    const registry = new ImageReferenceRegistry();
    registry.registerImageReferenceProvider(createSessionImageReferenceProvider(db));
    const unused = r.w.addImage(r.workspaceId, r.host.id);

    // When
    await createImageCleanupJob({
      repository: createImageRepository(db),
      store: createImageStore(r.w.dataDir),
      registry,
      logger: createLogger({ level: 'error', write: () => undefined }),
    }).runOnce();

    // Then: the unused image proves that the run deletes what nothing claims
    expect(existsSync(unused.file)).toBe(false);
    expect(existsSync(r.image.file)).toBe(true);
    expect(r.w.sqlite().prepare('SELECT id FROM images').pluck().all()).toEqual([r.image.id]);
    await expectRefused(await r.get(r.ada.cookie));
  });
});
