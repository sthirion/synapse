import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SLIDE_A,
  SLIDE_B,
  deferred,
  fakeEditorApi,
  presentation,
  slide,
} from '../test/editorFixtures';
import { apiErrorResponse, jsonResponse } from '../test/fetchMock';
import { QUIZ_ID } from '../test/presentationFixtures';
import { testConfig, testEditor } from '../test/testSlideType';
import { ACME_ID } from '../test/workspaceFixtures';
import { EditorStore } from './editorStore';

const testSlide = (id: string, config: Record<string, unknown> = testConfig('A', 'B', 'C')) =>
  slide(id, { type: 'test', config });

function setup(config?: Record<string, unknown>) {
  const detail = presentation([testSlide(SLIDE_A, config), testSlide(SLIDE_B)]);
  const api = fakeEditorApi(detail);
  const store = new EditorStore(detail, {
    workspaceId: ACME_ID,
    presentationId: QUIZ_ID,
    configLimits: () => testEditor.fields ?? {},
    onAccessError: vi.fn(),
    onLateAnswer: vi.fn(),
  });
  const localConfig = () => store.getSnapshot().slides.find((item) => item.id === SLIDE_A)?.config;
  return { api, store, config: localConfig };
}

const wait = (ms = 800) => vi.advanceTimersByTimeAsync(ms);
const options = (...texts: string[]) => testConfig(...texts).options;
const refusal =
  (...paths: string[]) =>
  () =>
    apiErrorResponse(
      400,
      'validation_failed',
      paths.map((path) => ({ path, message: 'no' })),
    );
const conflict = () => apiErrorResponse(409, 'version_conflict');

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('structured values (AC-1)', () => {
  it.each([
    ['timeLimitSeconds', 0],
    ['options', []],
    ['extra', false],
    ['extra', { shuffle: true, n: 2 }],
    ['options', options('B', 'A')],
  ])('sends %s as %j', async (name, value) => {
    const { api, store } = setup();

    store.setConfig(SLIDE_A, name, value);
    await wait();

    expect(api.calls.map((call) => call.body)).toEqual([
      { config: { ...testConfig('A', 'B', 'C'), [name]: value } },
    ]);
  });

  it.each([
    ['a network error', () => Promise.reject(new TypeError('offline'))],
    ['status 429', () => apiErrorResponse(429, 'rate_limited')],
    ['status 503', () => apiErrorResponse(503, 'internal_error')],
  ])('retries the same body after %s and sends the later change after it', async (_, reply) => {
    const { api, store } = setup();
    api.next(reply);
    store.setConfig(SLIDE_A, 'options', options('One'));
    await wait();

    store.setConfig(SLIDE_A, 'options', options('Two'));
    await wait();
    await wait(1000);

    expect(api.calls.map((call) => call.body)).toEqual(
      ['One', 'One', 'Two'].map((text) => ({
        config: { ...testConfig(), options: options(text) },
      })),
    );
  });

  it('sends the changes made within one pause as a single PATCH with the latest values', async () => {
    const { api, store } = setup();

    store.setConfig(SLIDE_A, 'options', options('One'));
    await wait(300);
    store.setConfig(SLIDE_A, 'options', options('Two'));
    await wait(300);
    store.setConfig(SLIDE_A, 'timeLimitSeconds', 0);
    await wait();

    expect(api.calls.map((call) => call.body)).toEqual([
      { config: { ...testConfig(), options: options('Two'), timeLimitSeconds: 0 } },
    ]);
  });
});

describe('server answers and nested edits (AC-2)', () => {
  const answer = (changes: Record<string, unknown>) =>
    jsonResponse(200, {
      slide: testSlide(SLIDE_A, { ...testConfig('server'), ...changes }),
      version: 42,
    });

  it('keeps the whole list of a focused option, and takes it on blur', async () => {
    const { api, store, config } = setup();
    const first = deferred();
    api.next(first.reply);
    store.setNotes(SLIDE_A, 'x');
    store.flush();
    store.focus(`${SLIDE_A}:config.options.1.text`);

    first.resolve(answer({ title: 'Server title' }));
    await wait(0);
    expect(config()).toMatchObject({ title: 'Server title', options: options('A', 'B', 'C') });
    store.blur(`${SLIDE_A}:config.options.1.text`);

    expect(config()?.options).toEqual(options('server'));
  });

  it('keeps an unsent change of the list over an older answer', async () => {
    const { api, store, config } = setup();
    const first = deferred();
    api.next(first.reply);
    store.setConfig(SLIDE_A, 'title', 'x');
    store.flush();
    store.setConfig(SLIDE_A, 'options', options('mine'));

    first.resolve(answer({}));
    await wait(0);

    expect(config()?.options).toEqual(options('mine'));
  });

  it.each(['options.1.text', 'missing.0.text'])(
    'adds no config key after focus and blur of %s',
    async (path) => {
      const { api, store } = setup();

      store.focus(`${SLIDE_A}:config.${path}`);
      store.blur(`${SLIDE_A}:config.${path}`);
      store.setConfig(SLIDE_A, 'title', 'New');
      await wait();

      const body = api.calls[0]?.body as { config: object };
      expect(Object.keys(body.config)).toEqual(['title', 'options', 'timeLimitSeconds']);
    },
  );
});

describe('limits inside lists (AC-3)', () => {
  it('holds the config over the limit in code points and still sends the notes', async () => {
    const { api, store } = setup();

    store.setConfig(SLIDE_A, 'options', options('A', '\u{1F600}'.repeat(11)));
    store.setNotes(SLIDE_A, 'sent');
    await wait();

    expect(api.calls.map((call) => call.body)).toEqual([{ notes: 'sent' }]);
    expect(store.getSnapshot().status).toBe('held');
  });

  it.each([
    ['shortened to the limit', options('A', '\u{1F600}'.repeat(10))],
    ['removed', options('A')],
  ])('saves once the long option is %s', async (_, next) => {
    const { api, store } = setup();
    store.setConfig(SLIDE_A, 'options', options('A', 'x'.repeat(11)));
    await wait();

    store.setConfig(SLIDE_A, 'options', next);
    await wait();

    expect(api.calls.map((call) => call.body)).toEqual([
      { config: { ...testConfig(), options: next } },
    ]);
  });

  it.each([undefined, 'text', [null], [{ text: 42 }]])(
    'does not hold a config with the options %j',
    async (value) => {
      const { api, store } = setup({ title: 'T', options: value });

      store.setConfig(SLIDE_A, 'title', 'New');
      await wait();

      expect(api.calls.map((call) => call.body)).toEqual([
        { config: { title: 'New', options: value } },
      ]);
    },
  );
});

describe('refused values (AC-5)', () => {
  it('remembers the paths below "config." only, until that field changes', async () => {
    const { api, store } = setup();
    api.next(refusal('config.options.1.text', 'config.title', 'config', 'notes'));
    store.setConfig(SLIDE_A, 'title', 'x');
    await wait();

    expect(store.refusedPaths(SLIDE_A)).toEqual(['options.1.text', 'title']);
    store.setConfig(SLIDE_A, 'options', options('other'));

    expect(store.refusedPaths(SLIDE_A)).toEqual(['title']);
    expect(store.getSnapshot().status).toBe('notSaved');
  });

  it('skips a field changed after the refused request was built', async () => {
    const { api, store } = setup();
    const first = deferred();
    api.next(first.reply);
    store.setConfig(SLIDE_A, 'title', 'x');
    store.flush();
    store.setConfig(SLIDE_A, 'options', options('B', 'A'));

    first.resolve(refusal('config.options.1.text', 'config.title')());
    await wait(0);

    expect(store.refusedPaths(SLIDE_A)).toEqual(['title']);
  });

  it('counts a change merged into a request that was not sent yet as part of it', async () => {
    const { api, store } = setup();
    const first = deferred();
    api.next(first.reply, refusal('config.options.0.text'));
    store.setNotes(SLIDE_B, 'x');
    store.flush();
    store.setConfig(SLIDE_A, 'title', 'x');
    store.flush();
    store.setConfig(SLIDE_A, 'options', options('new'));
    store.flush();

    first.resolve(jsonResponse(200, { slide: testSlide(SLIDE_B), version: 42 }));
    await wait(0);

    expect(store.refusedPaths(SLIDE_A)).toEqual(['options.0.text']);
  });

  it('forgets the refusals on reload', async () => {
    const { api, store } = setup();
    api.next(refusal('config.title'));
    store.setConfig(SLIDE_A, 'title', 'x');
    await wait();

    store.reload(presentation([testSlide(SLIDE_A)]));

    expect(store.refusedPaths(SLIDE_A)).toEqual([]);
  });
});

describe('unsaved nested texts (AC-6)', () => {
  const texts = (store: EditorStore) =>
    store
      .unsavedTexts()
      .map((text) => [text.field === 'config' ? text.path : text.field, text.value]);

  async function conflictAfter(next: unknown) {
    const context = setup();
    context.api.next(conflict);
    context.store.setConfig(SLIDE_A, 'options', next);
    await wait();
    return context;
  }

  it('lists changed and emptied texts, but no blank new option, mark or number', async () => {
    const [a, b, c] = options('A', 'B', 'C');

    const { store } = await conflictAfter([
      { ...a, text: '' },
      { ...b, correct: true },
      c,
      { id: 'd', text: '  ', correct: false },
    ]);

    expect(texts(store)).toEqual([['options.0.text', '']]);
  });

  it('lists the text of a new option with its position', async () => {
    const { store } = await conflictAfter([
      ...options('A', 'B', 'C'),
      { id: 'd', text: 'Rome', correct: false },
    ]);

    expect(store.unsavedTexts()).toMatchObject([{ item: 4, slide: 1, value: 'Rome' }]);
  });

  it('lists nothing for a missing text or one that is not a text', async () => {
    const { store } = await conflictAfter([{ id: 'a' }, { id: 'd', text: 42 }, null]);

    expect(store.unsavedTexts()).toEqual([]);
  });

  it('lists nothing for options that only moved', async () => {
    const [a, b, c] = options('A', 'B', 'C');

    const { store } = await conflictAfter([c, a, b]);

    expect(store.unsavedTexts()).toEqual([]);
  });

  it('marks the texts of a deleted slide', async () => {
    const { api, store } = setup();
    api.next(conflict);

    store.setConfig(SLIDE_A, 'options', options('A', 'Changed', 'C'));
    store.remove(SLIDE_A);
    await wait(0);

    expect(store.unsavedTexts()).toEqual([
      {
        field: 'config',
        path: 'options.1.text',
        item: 2,
        label: 'editor.unsaved.deleted.optionText',
        slideId: SLIDE_A,
        slide: 1,
        deleted: true,
        value: 'Changed',
      },
    ]);
  });
});
