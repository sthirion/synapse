import { afterEach, describe, expect, it, vi } from 'vitest';
import { jsonResponse } from '../test/fetchMock';
import { NEW_IMAGE_ID, SLIDE_A, imagePath, slide } from '../test/editorFixtures';
import {
  addSlide,
  deleteSlide,
  duplicateSlide,
  reorderSlides,
  updateSlide,
  uploadImage,
} from './slides';

const BASE = '/api/workspaces/w%2F1/presentations/p%3F2';
const mutation = { slide: slide(SLIDE_A), version: 8 };
const uploaded = { id: NEW_IMAGE_ID, url: imagePath(NEW_IMAGE_ID), width: 10, height: 10 };

function respond(body: unknown) {
  const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(200, body));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('slide client', () => {
  it.each([
    [
      'addSlide',
      () => addSlide('w/1', 'p?2', { type: 'content', position: 1 }, 7),
      mutation,
      'POST',
      `${BASE}/slides`,
      '{"type":"content","position":1}',
    ],
    [
      'updateSlide',
      () => updateSlide('w/1', 'p?2', 's#3', { notes: 'n' }, 7),
      mutation,
      'PATCH',
      `${BASE}/slides/s%233`,
      '{"notes":"n"}',
    ],
    [
      'deleteSlide',
      () => deleteSlide('w/1', 'p?2', 's#3', 7),
      { version: 8 },
      'DELETE',
      `${BASE}/slides/s%233`,
      undefined,
    ],
    [
      'duplicateSlide',
      () => duplicateSlide('w/1', 'p?2', 's#3', 7),
      mutation,
      'POST',
      `${BASE}/slides/s%233/duplicate`,
      undefined,
    ],
    [
      'reorderSlides',
      () => reorderSlides('w/1', 'p?2', ['b', 'a'], 7),
      { version: 8 },
      'PUT',
      `${BASE}/slide-order`,
      '{"slideIds":["b","a"]}',
    ],
  ])(
    '%s sends an encoded path with If-Match and returns the parsed answer',
    async (_name, call, answer, method, path, body) => {
      const fetchMock = respond(answer);

      await expect(call()).resolves.toEqual(answer);

      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe(path);
      expect(init?.method).toBe(method);
      expect(init?.body).toBe(body);
      expect((init?.headers as Record<string, string>)['If-Match']).toBe('7');
    },
  );

  it('uploads the file as FormData without setting a Content-Type', async () => {
    const fetchMock = respond({ image: uploaded });
    const file = new File(['x'], 'a.png', { type: 'image/png' });

    await expect(uploadImage('w/1', file)).resolves.toEqual(uploaded);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/workspaces/w%2F1/images');
    expect(init?.method).toBe('POST');
    expect((init?.body as FormData).get('file')).toEqual(file);
    expect(init?.headers).toEqual({ Accept: 'application/json' });
  });

  it.each([
    ['addSlide', () => addSlide('w', 'p', { type: 'content' }, 1)],
    ['deleteSlide', () => deleteSlide('w', 'p', 's', 1)],
    ['uploadImage', () => uploadImage('w', new File(['x'], 'a.png'))],
  ])('%s rejects an answer that does not match the contract', async (_name, call) => {
    respond({ unexpected: true });

    await expect(call()).rejects.toThrow();
  });
});
