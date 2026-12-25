import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiErrorResponse, jsonResponse } from '../test/fetchMock';
import { SLIDE_B, SLIDE_C, deferred, fakeEditorApi } from '../test/editorFixtures';
import { sessionBody } from '../test/hostFixtures';
import { SESSION_ID } from '../test/liveFixtures';
import { QUIZ_ID } from '../test/presentationFixtures';
import { renderApp } from '../test/renderApp';
import { ACME_ID } from '../test/workspaceFixtures';

const PATH = `/w/${ACME_ID}/p/${QUIZ_ID}`;
const START_URL = `/api/workspaces/${ACME_ID}/presentations/${QUIZ_ID}/sessions`;
const NOT_SAVED = 'Your latest changes are not saved, so the session was not started.';

afterEach(() => {
  vi.useRealTimers();
});

/** The editor API with a start route of its own; `order` logs writes and starts. */
function install(
  start: () => Response = () => jsonResponse(201, sessionBody('lobby')),
  role: 'editor' | 'viewer' = 'editor',
) {
  const api = fakeEditorApi(undefined, { role });
  const order: string[] = [];
  const editorFetch = api.fetchMock;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>((input, init) => {
      const url = String(input);
      if (url === START_URL) {
        order.push('start');
        return Promise.resolve(start());
      }
      if (url.includes('/sessions')) return new Promise<Response>(() => undefined);
      if (init?.method && init.method !== 'GET') order.push(init.method);
      return editorFetch(input, init);
    }),
  );
  return { api, order };
}

async function open(search = '') {
  const user = userEvent.setup();
  const rendered = renderApp(`${PATH}${search}`);
  await screen.findByRole('region', { name: 'Slides' });
  return { user, ...rendered };
}

const present = () => screen.getByRole('button', { name: 'Present' });
const entry = (name: RegExp) =>
  within(screen.getByRole('region', { name: 'Slides' })).getByRole('button', { name });
const body = () => screen.getByRole('textbox', { name: 'Body' });
const PRESENTER = `/w/${ACME_ID}/s/${SESSION_ID}/present`;

describe('Present in the editor', () => {
  it('starts at once when everything is saved', async () => {
    const { order } = install();
    const { user, router } = await open();

    await user.click(present());

    await waitFor(() => expect(router.state.location.pathname).toBe(PRESENTER));
    expect(order).toEqual(['start']);
  });

  it('saves an unsaved edit before the start request', async () => {
    const { order } = install();
    const { user, router } = await open();

    await user.type(body(), 'x');
    await user.click(present());

    await waitFor(() => expect(router.state.location.pathname).toBe(PRESENTER));
    expect(order).toEqual(['PATCH', 'start']);
  });

  it('waits for a running upload and the slide change after it', async () => {
    const { api, order } = install();
    const upload = deferred();
    api.upload(upload.reply);
    const { user, router } = await open();
    await user.upload(
      document.querySelector<HTMLInputElement>('input[type="file"]')!,
      new File(['x'], 'a.png', { type: 'image/png' }),
    );

    await user.click(present());
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeInTheDocument();
    expect(order).toEqual(['POST']);
    upload.resolve(
      jsonResponse(201, {
        image: {
          id: '66666666-6666-4666-8666-666666666662',
          url: `/api/workspaces/${ACME_ID}/images/66666666-6666-4666-8666-666666666662`,
          width: 1,
          height: 1,
        },
      }),
    );

    await waitFor(() => expect(router.state.location.pathname).toBe(PRESENTER));
    expect(order).toEqual(['POST', 'PATCH', 'start']);
  });

  it('does not start when an upload fails', async () => {
    const { api, order } = install();
    const upload = deferred();
    api.upload(upload.reply);
    const { user } = await open();
    await user.upload(
      document.querySelector<HTMLInputElement>('input[type="file"]')!,
      new File(['x'], 'a.png', { type: 'image/png' }),
    );

    await user.click(present());
    upload.resolve(apiErrorResponse(500, 'internal_error'));

    expect(await screen.findByText(NOT_SAVED)).toBeInTheDocument();
    expect(order).not.toContain('start');
  });

  it('gives up after 5 seconds without an answer', async () => {
    const { api, order } = install();
    api.next(deferred().reply);
    await open();
    vi.useFakeTimers();

    fireEvent.change(body(), { target: { value: 'x' } });
    fireEvent.click(present());
    await act(() => vi.advanceTimersByTimeAsync(4999));
    expect(screen.queryByText(NOT_SAVED)).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(1));

    expect(screen.getByText(NOT_SAVED)).toBeInTheDocument();
    expect(order).not.toContain('start');
  });

  it('does not start when saving has stopped', async () => {
    const { api, order } = install();
    api.next(() => apiErrorResponse(400, 'validation_failed'));
    const { user } = await open();

    await user.type(body(), 'x');
    await user.click(present());

    expect(await screen.findByText(NOT_SAVED)).toBeInTheDocument();
    expect(order).not.toContain('start');
  });

  it('does not start while a change is held back', async () => {
    const { order } = install();
    await open();

    fireEvent.change(screen.getByRole('textbox', { name: 'Presentation title' }), {
      target: { value: 'x'.repeat(121) },
    });
    fireEvent.click(present());

    expect(await screen.findByText(NOT_SAVED)).toBeInTheDocument();
    expect(order).not.toContain('start');
  });

  it('is not offered to a viewer', async () => {
    install(undefined, 'viewer');
    await open();

    expect(screen.queryByRole('button', { name: 'Present' })).not.toBeInTheDocument();
  });

  it('selects and focuses the slide of a not-ready link', async () => {
    install(() =>
      apiErrorResponse(409, 'presentation_not_ready', [
        { path: 'slides', message: 'not_ready', meta: { slideId: SLIDE_C, position: 2 } },
      ]),
    );
    const { user, router } = await open();

    await user.click(present());
    await user.click(await screen.findByRole('link', { name: 'Slide 3' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(entry(/Slide C/)).toHaveAttribute('aria-current', 'true');
    expect(entry(/Slide C/)).toHaveFocus();
    expect(router.state.location.pathname).toBe(PATH);
  });

  it('opens with the slide of "?slide=" selected', async () => {
    install();
    await open(`?slide=${SLIDE_B}`);

    expect(entry(/Slide B/)).toHaveAttribute('aria-current', 'true');
  });

  it('selects the first slide for an unknown "?slide="', async () => {
    install();
    await open('?slide=nope');

    expect(entry(/Slide A/)).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
