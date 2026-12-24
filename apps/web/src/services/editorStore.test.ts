import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  IMAGE_ID,
  NEW_IMAGE_ID,
  NEW_SLIDE,
  SLIDE_A,
  SLIDE_B,
  SLIDE_C,
  deferred,
  fakeEditorApi,
  image,
  presentation,
  slide,
} from '../test/editorFixtures';
import { apiErrorResponse, jsonResponse } from '../test/fetchMock';
import { QUIZ_ID, summary } from '../test/presentationFixtures';
import { ACME_ID } from '../test/workspaceFixtures';
import { EditorStore } from './editorStore';

const PATCH_A = `PATCH /slides/${SLIDE_A}`;
const PATCH_B = `PATCH /slides/${SLIDE_B}`;
const conflictMeta = {
  currentVersion: 50,
  updatedBy: 'Bob',
  updatedAt: '2030-01-01T10:00:00.000Z',
};

let onAccessError: Mock;
let onLateAnswer: Mock<() => void>;

function setup(detail = presentation()) {
  const api = fakeEditorApi(detail);
  onAccessError = vi.fn();
  onLateAnswer = vi.fn();
  const store = new EditorStore(detail, {
    workspaceId: ACME_ID,
    presentationId: QUIZ_ID,
    configLimits: () => ({ title: 150, body: 1000 }),
    onAccessError,
    onLateAnswer,
  });
  const state = () => store.getSnapshot();
  const find = (id: string) => state().slides.find((item) => item.id === id);
  const order = () => state().slides.map((item) => item.id);
  return { api, store, state, find, order };
}

const wait = (ms = 800) => vi.advanceTimersByTimeAsync(ms);
const error = (status: number, code: string) => () => apiErrorResponse(status, code);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('debounce and merge (AC-4)', () => {
  it('sends nothing at 799 ms and one PATCH with the whole config at 800 ms', async () => {
    const { api, store, state } = setup();
    expect(state().status).toBe('idle');

    store.setConfig(SLIDE_A, 'title', 'Welcome');
    await wait(799);
    expect(api.calls).toHaveLength(0);
    await wait(1);

    expect(api.calls[0]).toMatchObject({
      method: 'PATCH',
      path: `/slides/${SLIDE_A}`,
      ifMatch: '41',
      body: { config: { title: 'Welcome', body: '' } },
    });
    expect(api.calls).toHaveLength(1);
    expect(state().status).toBe('saved');
  });

  it('merges the edited fields of one slide into one request', async () => {
    const { api, store } = setup();

    store.setConfig(SLIDE_A, 'title', 'W');
    await wait(500);
    store.setNotes(SLIDE_A, 'Say hello');
    await wait(799);
    expect(api.calls).toHaveLength(0);
    await wait(1);

    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]?.body).toEqual({ config: { title: 'W', body: '' }, notes: 'Say hello' });
  });

  it('sends two slides in the order they were first edited', async () => {
    const { api, store } = setup();

    store.setNotes(SLIDE_A, 'a');
    await wait(100);
    store.setNotes(SLIDE_B, 'b');
    await wait(100);
    store.setNotes(SLIDE_A, 'a2');
    await wait(700);
    expect(api.calls).toHaveLength(0);
    await wait(100);

    expect(api.sent()).toEqual([PATCH_A, PATCH_B]);
    expect(api.calls.map((call) => call.ifMatch)).toEqual(['41', '42']);
  });

  it('shows "saving" until the answer and no second request starts before it', async () => {
    const { api, store, state } = setup();
    const first = deferred();
    api.next(first.reply);
    store.setNotes(SLIDE_A, 'a');
    await wait();
    expect(state().status).toBe('saving');

    store.setNotes(SLIDE_B, 'b');
    await wait();
    expect(api.calls).toHaveLength(1);
    first.resolve(jsonResponse(200, { slide: slide(SLIDE_A, { notes: 'a' }), version: 60 }));
    await wait(0);

    expect(api.calls[1]?.ifMatch).toBe('60');
  });

  it('holds a config over its limit, with its other fields, but sends the notes', async () => {
    const { api, store, state } = setup();

    store.setConfig(SLIDE_A, 'title', '\u{1F600}'.repeat(151));
    store.setConfig(SLIDE_A, 'body', 'kept back');
    store.setNotes(SLIDE_A, 'sent');
    await wait();

    expect(api.calls.map((call) => call.body)).toEqual([{ notes: 'sent' }]);
    expect(state().status).toBe('held');
    expect(state().pending).toBe(true);

    store.setConfig(SLIDE_A, 'title', '\u{1F600}'.repeat(150));
    await wait();
    expect(api.calls[1]?.body).toEqual({
      config: { title: '\u{1F600}'.repeat(150), body: 'kept back' },
    });
  });

  it('sends 2,000 astral code points of notes and holds 2,001', async () => {
    const { api, store, state } = setup();

    store.setNotes(SLIDE_A, '\u{1F600}'.repeat(2001));
    await wait();
    expect(api.calls).toHaveLength(0);
    expect(state().status).toBe('held');
    store.setNotes(SLIDE_A, '\u{1F600}'.repeat(2000));
    await wait();

    expect(api.calls).toHaveLength(1);
  });
});

describe('presentation title (AC-11)', () => {
  it('renames with the trimmed title and chains the version of the answer', async () => {
    const { api, store } = setup();

    store.setTitle('  Onboarding  ');
    await wait();
    store.setNotes(SLIDE_A, 'x');
    await wait();

    expect(api.calls[0]).toMatchObject({ path: '', ifMatch: '41', body: { title: 'Onboarding' } });
    expect(api.calls[1]?.ifMatch).toBe('42');
  });

  it('sends 120 code points after trimming and holds 121', async () => {
    const { api, store, state } = setup();

    store.setTitle(`${'\u{1F600}'.repeat(121)}`);
    await wait();
    expect(api.calls).toHaveLength(0);
    expect(state().status).toBe('held');
    store.setTitle(`  ${'\u{1F600}'.repeat(120)}  `);
    await wait();

    expect(api.calls[0]?.body).toEqual({ title: '\u{1F600}'.repeat(120) });
  });

  it('holds an empty title and shows the saved one again on blur', async () => {
    const { api, store, state } = setup();
    store.focus('title');

    store.setTitle('   ');
    await wait();
    expect(state().status).toBe('held');
    store.blur('title');

    expect(state().title).toBe('Quiz');
    expect(state().pending).toBe(false);
    expect(api.calls).toHaveLength(0);
  });

  it('shows the message of the rename mapper after 400 validation_failed', async () => {
    const { api, store, state } = setup();
    api.next(() => apiErrorResponse(400, 'validation_failed', [{ path: 'title', message: 'x' }]));

    store.setTitle('a\tb');
    await wait();

    expect(state().stop).toEqual({ kind: 'failed', titleError: 'presentationErrors.checkTitle' });
    expect(state().status).toBe('notSaved');
  });
});

describe('structural operations (AC-5)', () => {
  it('flushes pending text first and chains versions in order', async () => {
    const { api, store } = setup();

    store.setNotes(SLIDE_A, 'x');
    store.move(SLIDE_B, 0);
    store.remove(SLIDE_C);
    await wait(0);

    expect(api.sent()).toEqual([PATCH_A, 'PUT /slide-order', `DELETE /slides/${SLIDE_C}`]);
    expect(api.calls.map((call) => call.ifMatch)).toEqual(['41', '42', '43']);
  });

  it('computes the add position when it is sent', async () => {
    const { api, store, order } = setup();

    store.remove(SLIDE_A);
    const added = store.add('content', SLIDE_B);
    await wait(0);

    expect(api.calls[1]).toMatchObject({ method: 'POST', body: { type: 'content', position: 1 } });
    await expect(added).resolves.toBe(NEW_SLIDE);
    expect(order()).toEqual([SLIDE_B, NEW_SLIDE, SLIDE_C]);
  });

  it('adds at the end when the anchor is gone', async () => {
    const { api, store, order } = setup();

    store.remove(SLIDE_A);
    void store.add('content', SLIDE_A);
    await wait(0);

    expect(api.calls[1]?.body).toEqual({ type: 'content', position: 2 });
    expect(order()).toEqual([SLIDE_B, SLIDE_C, NEW_SLIDE]);
  });

  it('inserts a duplicate right after its original', async () => {
    const { store, order } = setup();

    void store.duplicate(SLIDE_A);
    await wait(0);

    expect(order()).toEqual([SLIDE_A, NEW_SLIDE, SLIDE_B, SLIDE_C]);
  });

  it('keeps a slide whose delete is still queued in the reorder, and merges reorders', async () => {
    const { api, store } = setup();
    const first = deferred();
    api.next(first.reply);
    store.setNotes(SLIDE_A, 'x');
    store.flush();

    store.move(SLIDE_C, 1);
    store.move(SLIDE_C, 0);
    store.remove(SLIDE_B);
    first.resolve(jsonResponse(200, { slide: slide(SLIDE_A), version: 42 }));
    await wait(0);

    expect(api.sent()).toEqual([PATCH_A, 'PUT /slide-order', `DELETE /slides/${SLIDE_B}`]);
    expect(api.calls[1]?.body).toEqual({ slideIds: [SLIDE_C, SLIDE_A, SLIDE_B] });
  });

  it('drops a reorder that changes nothing', async () => {
    const { api, store, state } = setup();
    const first = deferred();
    api.next(first.reply);
    store.setNotes(SLIDE_A, 'x');
    store.flush();

    store.move(SLIDE_A, 1);
    store.move(SLIDE_A, 0);
    first.resolve(jsonResponse(200, { slide: slide(SLIDE_A), version: 42 }));
    await wait(0);

    expect(api.sent()).toEqual([PATCH_A]);
    expect(state().status).toBe('saved');
  });

  it('refuses a move onto the same position', () => {
    const { store } = setup();

    expect(store.move(SLIDE_A, 0)).toBe(false);
    expect(store.getSnapshot().pending).toBe(false);
  });
});

describe('reconciliation (AC-6)', () => {
  const withImage = () => presentation([slide(SLIDE_A, { image: image() }), slide(SLIDE_B)]);

  it('keeps a focused field and takes the server value on blur', async () => {
    const { store, find } = setup(withImage());
    store.focus(`${SLIDE_A}:imageAlt`);

    store.setImageAlt(SLIDE_A, 'Team ');
    await wait();
    expect(find(SLIDE_A)?.imageAlt).toBe('Team ');
    store.blur(`${SLIDE_A}:imageAlt`);

    expect(find(SLIDE_A)?.imageAlt).toBe('Team');
  });

  it('replaces ready and issues from the response', async () => {
    const { api, store, find } = setup();
    const issues = [{ path: 'title', code: 'title_or_body_required' }];
    api.next(() =>
      jsonResponse(200, { slide: slide(SLIDE_A, { ready: false, issues }), version: 42 }),
    );

    store.setConfig(SLIDE_A, 'title', '');
    await wait();

    expect(find(SLIDE_A)).toMatchObject({ ready: false, issues });
  });

  it('does not bring back a removed image with an older answer', async () => {
    const { api, store, find } = setup(withImage());
    const first = deferred();
    api.next(first.reply);
    store.setConfig(SLIDE_A, 'body', 'x');
    store.flush();

    store.removeImage(SLIDE_A);
    first.resolve(jsonResponse(200, { slide: slide(SLIDE_A, { image: image() }), version: 42 }));
    await wait(0);

    expect(find(SLIDE_A)?.image).toBeNull();
    expect(api.calls[1]).toMatchObject({ body: { imageId: null }, ifMatch: '42' });
  });

  it('keeps a ticked "decorative" and a moved order over an older answer', async () => {
    const { api, store, find, order } = setup(withImage());
    const first = deferred();
    api.next(first.reply);
    store.setConfig(SLIDE_A, 'body', 'x');
    store.flush();

    store.setDecorative(SLIDE_A, true);
    store.move(SLIDE_A, 1);
    first.resolve(jsonResponse(200, { slide: slide(SLIDE_A, { image: image() }), version: 42 }));
    await wait(0);

    expect(find(SLIDE_A)?.imageDecorative).toBe(true);
    expect(order()).toEqual([SLIDE_B, SLIDE_A]);
  });

  it('ignores the answer for a slide deleted meanwhile, except its version', async () => {
    const { api, store, order } = setup();
    const first = deferred();
    api.next(first.reply);
    store.setNotes(SLIDE_A, 'x');
    store.flush();

    store.remove(SLIDE_A);
    first.resolve(jsonResponse(200, { slide: slide(SLIDE_A, { notes: 'x' }), version: 77 }));
    await wait(0);

    expect(order()).toEqual([SLIDE_B, SLIDE_C]);
    expect(api.calls[1]).toMatchObject({ method: 'DELETE', ifMatch: '77' });
  });
});

describe('failures that retry (AC-7)', () => {
  it('waits 1, 2, 4, 8, 16, 30 and 30 seconds with the same If-Match, then resets', async () => {
    const { api, store, state } = setup();
    const down = () => Promise.reject(new TypeError('offline'));
    api.next(down, down, down, down, down, down, down);
    store.setNotes(SLIDE_A, 'x');
    await wait();

    for (const [index, seconds] of [1, 2, 4, 8, 16, 30, 30].entries()) {
      expect(state().status).toBe('retrying');
      await wait(seconds * 1000 - 1);
      expect(api.calls).toHaveLength(index + 1);
      await wait(1);
      expect(api.calls).toHaveLength(index + 2);
    }
    expect(new Set(api.calls.map((call) => call.ifMatch))).toEqual(new Set(['41']));
    expect(state().status).toBe('saved');

    api.next(down);
    store.setNotes(SLIDE_A, 'y');
    await wait();
    await wait(1000);
    expect(state().status).toBe('saved');
  });

  it.each([500, 503])('retries a %i', async (status) => {
    const { api, store } = setup();
    api.next(error(status, 'internal_error'));
    store.setNotes(SLIDE_A, 'x');
    await wait();

    await wait(1000);

    expect(api.calls).toHaveLength(2);
  });

  it('waits for Retry-After and then continues the backoff', async () => {
    const { api, store } = setup();
    api.next(
      () => apiErrorResponse(429, 'rate_limited', undefined, { 'Retry-After': '45' }),
      error(429, 'rate_limited'),
    );
    store.setNotes(SLIDE_A, 'x');
    await wait();

    await wait(44_999);
    expect(api.calls).toHaveLength(1);
    await wait(1);
    expect(api.calls).toHaveLength(2);
    await wait(2000);
    expect(api.calls).toHaveLength(3);
  });

  it('retries at once when the browser is online again, and queues new edits behind', async () => {
    const { api, store } = setup();
    api.next(error(500, 'internal_error'));
    store.setNotes(SLIDE_A, 'x');
    await wait();
    store.setNotes(SLIDE_A, 'xy');
    await wait();
    expect(api.calls).toHaveLength(1);

    store.online();
    await wait(0);

    expect(api.calls.map((call) => call.body)).toEqual([
      { notes: 'x' },
      { notes: 'x' },
      { notes: 'xy' },
    ]);
  });
});

describe('failures that stop the queue (AC-8)', () => {
  async function failWith(reply: () => Response) {
    const context = setup();
    context.api.next(reply);
    context.store.setNotes(SLIDE_A, 'x');
    context.store.setNotes(SLIDE_B, 'y');
    await wait();
    // Later edits stay local.
    context.store.setNotes(SLIDE_C, 'z');
    await wait(60_000);
    expect(context.api.calls).toHaveLength(1);
    expect(context.state().pending).toBe(true);
    expect(context.state().status).toBe('notSaved');
    return context;
  }

  it('stops on a version conflict and keeps its meta', async () => {
    const { state } = await failWith(() =>
      apiErrorResponse(409, 'version_conflict', [{ path: '', message: 'x', meta: conflictMeta }]),
    );

    expect(state().stop).toEqual({ kind: 'conflict', meta: conflictMeta });
  });

  it.each([
    [400, 'validation_failed'],
    [400, 'unknown_slide_type'],
    [404, 'slide_not_found'],
    [404, 'image_not_found'],
    [413, 'payload_too_large'],
    [428, 'version_required'],
    [403, 'origin_rejected'],
    [409, 'version_conflict'],
  ])('stops with the failure notice on %i %s', async (status, code) => {
    const { state } = await failWith(error(status, code));

    expect(state().stop).toEqual({ kind: 'failed', titleError: null });
    expect(onAccessError).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'unauthenticated', 'session'],
    [403, 'forbidden', 'access'],
    [404, 'workspace_not_found', 'access'],
  ])('stops and reports %i %s', async (status, code, kind) => {
    const { state } = await failWith(error(status, code));

    expect(state().stop).toEqual({ kind });
    expect(onAccessError).toHaveBeenCalledOnce();
  });

  it('stops when the presentation was deleted', async () => {
    const { state } = await failWith(error(404, 'presentation_not_found'));

    expect(state().stop).toEqual({ kind: 'gone' });
  });

  it('stops on a success body that fails its schema', async () => {
    const { state } = await failWith(() => jsonResponse(200, { slide: null }));

    expect(state().stop).toEqual({ kind: 'failed', titleError: null });
  });

  it('drops an add at the slide limit and goes on with the same version', async () => {
    const { api, store, state } = setup();
    api.next(error(409, 'slide_limit_reached'));

    const added = store.add('content', null);
    store.setNotes(SLIDE_A, 'x');
    store.flush();
    await wait(0);

    await expect(added).resolves.toBeNull();
    expect(state().limitReached).toBe(true);
    expect(api.calls.map((call) => call.ifMatch)).toEqual(['41', '41']);
    expect(state().status).toBe('saved');
  });
});

describe('image upload', () => {
  const png = () => new File(['x'], 'a.png', { type: 'image/png' });

  it('queues the image id for the slide and resets alt text and decorative', async () => {
    const detail = presentation([
      slide(SLIDE_A, { image: image(IMAGE_ID, { alt: 'old', decorative: true }) }),
    ]);
    const { api, store, find } = setup(detail);

    await store.upload(SLIDE_A, png());
    await wait(0);

    expect(find(SLIDE_A)).toMatchObject({ imageAlt: '', imageDecorative: false });
    expect(api.calls[1]).toMatchObject({ body: { imageId: NEW_IMAGE_ID }, ifMatch: '41' });
    expect((api.calls[0]?.init?.body as FormData).get('file')).toBeInstanceOf(File);
    expect(api.calls[0]?.ifMatch).toBeUndefined();
  });

  it('drops the image of a slide deleted meanwhile', async () => {
    const { api, store } = setup();
    const upload = deferred();
    api.upload(upload.reply);
    const done = store.upload(SLIDE_A, png());

    store.remove(SLIDE_A);
    upload.resolve(
      jsonResponse(201, {
        image: { id: NEW_IMAGE_ID, url: image(NEW_IMAGE_ID).url, width: 1, height: 1 },
      }),
    );
    await done;

    expect(api.sent()).toEqual(['POST /images', `DELETE /slides/${SLIDE_A}`]);
  });

  it('queues nothing when the answer is the current image', async () => {
    const detail = presentation([slide(SLIDE_A, { image: image(NEW_IMAGE_ID) })]);
    const { api, store } = setup(detail);

    await store.upload(SLIDE_A, png());

    expect(api.sent()).toEqual(['POST /images']);
  });
});

describe('reload and dispose', () => {
  it('replaces the queue and ignores timers of the old state', async () => {
    const { api, store, state } = setup();
    store.setNotes(SLIDE_A, 'x');

    store.reload(presentation([slide(SLIDE_B)], { version: 90 }));
    await wait(5000);

    expect(api.calls).toHaveLength(0);
    expect(state()).toMatchObject({ pending: false, status: 'idle' });
  });

  it('reports an answer that arrives after the editor was left', async () => {
    const { api, store } = setup();
    const first = deferred();
    api.next(first.reply);
    store.setNotes(SLIDE_A, 'x');
    store.flush();

    store.dispose();
    first.resolve(jsonResponse(200, { slide: slide(SLIDE_A), version: 42 }));
    await wait(0);

    expect(onLateAnswer).toHaveBeenCalledOnce();
  });
});

describe('unsaved text', () => {
  it('lists every unsaved value with its slide number', async () => {
    const detail = presentation([slide(SLIDE_A), slide(SLIDE_B, { image: image() })]);
    const { api, store } = setup(detail);
    api.next(error(400, 'validation_failed'));

    store.setTitle('New name');
    store.setConfig(SLIDE_A, 'body', 'Draft');
    store.setNotes(SLIDE_B, 'note');
    store.setImageAlt(SLIDE_B, 'alt');
    store.flush();
    await wait(0);

    expect(store.unsavedTexts()).toEqual([
      { field: 'title', value: 'New name' },
      { field: 'body', slideId: SLIDE_A, slide: 1, value: 'Draft' },
      { field: 'notes', slideId: SLIDE_B, slide: 2, value: 'note' },
      { field: 'imageAlt', slideId: SLIDE_B, slide: 2, value: 'alt' },
    ]);
  });
});

describe('local changes over later events', () => {
  it('ignores the removal of a slide it does not have', () => {
    const { api, store, state } = setup();

    store.remove(NEW_SLIDE);

    expect(state().pending).toBe(false);
    expect(api.calls).toHaveLength(0);
  });

  it('keeps the alt text empty when blurred before a replaced image is saved', async () => {
    const detail = presentation([slide(SLIDE_A, { image: image(IMAGE_ID, { alt: 'old' }) })]);
    const { api, store, find } = setup(detail);
    api.next(deferred().reply);
    store.focus(`${SLIDE_A}:imageAlt`);
    await store.upload(SLIDE_A, new File(['x'], 'a.png', { type: 'image/png' }));

    store.blur(`${SLIDE_A}:imageAlt`);

    expect(find(SLIDE_A)?.imageAlt).toBe('');
  });

  it('takes the trimmed title of the answer on blur', async () => {
    const { api, store, state } = setup();
    api.next(() => jsonResponse(200, { presentation: summary({ title: 'New', version: 42 }) }));
    store.focus('title');
    store.setTitle('  New  ');
    await wait();
    expect(state().title).toBe('  New  ');

    store.blur('title');

    expect(state().title).toBe('New');
  });

  it('keeps pending notes over the answer to an older save', async () => {
    const { api, store, find } = setup();
    const first = deferred();
    api.next(first.reply);
    store.setNotes(SLIDE_A, 'x');
    store.flush();
    store.setNotes(SLIDE_A, 'xy');

    first.resolve(jsonResponse(200, { slide: slide(SLIDE_A, { notes: 'x' }), version: 42 }));
    await wait(0);

    expect(find(SLIDE_A)?.notes).toBe('xy');
  });
});
