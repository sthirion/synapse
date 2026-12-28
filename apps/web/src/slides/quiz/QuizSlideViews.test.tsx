import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The big screen route loads this lazily; loaded up front so that `waitFor` does not time out.
import '../../pages/DisplayPage';
import { DISPLAY_TOKEN, EXCHANGE, displaySlide } from '../../test/bigScreenFixtures';
import { installFetch, jsonResponse } from '../../test/fetchMock';
import { fakeIo, latestSocket, sockets } from '../../test/fakeSocket';
import { hostSlide, openHost, stubWidth } from '../../test/hostFixtures';
import { IMAGE_ID, SESSION_ID, SLIDE_ONE, slideState } from '../../test/liveFixtures';
import { renderApp } from '../../test/renderApp';
import { slideLiveViews } from '../liveRegistry';
import { quizLiveViews } from './quizLiveViews';

vi.mock('socket.io-client', () => ({
  io: (url: string, options: unknown) => fakeIo(url, options),
}));

const { Audience, BigScreen, Presenter } = quizLiveViews;

const config = {
  title: ' Which colour? ',
  multiple: false,
  options: [
    { id: 'a', text: ' Red ', correct: true },
    { id: 'b', text: '<b>Green</b>', correct: false },
  ],
};

const picture = {
  url: `/api/live/sessions/${SESSION_ID}/images/${IMAGE_ID}`,
  width: 800,
  height: 600,
  alt: 'A rainbow',
  decorative: false,
};

type Phase = 'open' | 'closed' | 'results';

const views = {
  phone: (shown: Record<string, unknown>, phase: Phase = 'open') => (
    <Audience
      config={shown}
      phase={phase}
      results={null}
      image={picture}
      answer={null}
      respond={() => Promise.resolve({ ok: true })}
      sending={false}
      sentAnswer={null}
      answerRefused={false}
      feedback={null}
    />
  ),
  'big screen': (shown: Record<string, unknown>, phase: Phase = 'open') => (
    <BigScreen config={shown} phase={phase} results={null} image={null} />
  ),
  presenter: (shown: Record<string, unknown>, phase: Phase = 'open') => (
    <Presenter config={shown} phase={phase} results={null} />
  ),
};

/** The "A: text" of every option shown. */
const items = () =>
  [...document.querySelectorAll('.quiz-option__label')].map((label) => label.textContent);

beforeEach(() => {
  sockets.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('quiz live views (AC-10)', () => {
  it('is registered for the quiz type', () => {
    expect(slideLiveViews.get('quiz')).toBe(quizLiveViews);
    expect(quizLiveViews.title?.(config)).toBe('Which colour?');
  });

  it.each(Object.entries(views))(
    'shows question and options on the %s as plain text',
    (_name, view) => {
      const { container } = render(view(config));

      expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Which colour?');
      expect(items()).toEqual(['A: Red', 'B: <b>Green</b>']);
      expect(container.querySelector('b, img')).toBeNull();
    },
  );

  it.each(['big screen', 'presenter'] as const)('offers no way to answer on the %s', (name) => {
    const { container } = render(views[name](config));

    expect(container.querySelector('button, input')).toBeNull();
  });

  it.each(Object.entries(views))(
    'leaves out what an unreadable config lacks on the %s',
    (_name, view) => {
      render(view({ options: 'x' }));

      expect(screen.queryByRole('heading')).not.toBeInTheDocument();
      expect(screen.queryByRole('list')).not.toBeInTheDocument();
    },
  );

  it.each([
    ['big screen', 'closed'],
    ['big screen', 'results'],
    ['presenter', 'closed'],
    ['presenter', 'results'],
  ] as const)('shows the same options on the %s in phase %s', (name, phase) => {
    render(views[name](config, phase));

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Which colour?');
    expect(items()).toEqual(['A: Red', 'B: <b>Green</b>']);
  });

  it('keeps the question when options are not a list, and skips broken entries', () => {
    render(views.presenter({ title: 'Q', options: [null, 3, { id: 'a' }, { text: 'Red' }] }));

    expect(screen.getByRole('heading', { name: 'Q' })).toBeInTheDocument();
    expect(items()).toEqual(['D: Red']);
  });
});

const ofQuiz = { type: 'quiz', config, image: null };

describe('quiz slide in a session (AC-10)', () => {
  it.each(['open', 'closed', 'results'] as const)(
    'shows the slide on a phone in phase %s without a console error',
    (phase) => {
      const error = vi.spyOn(console, 'error');
      renderApp(`/live/${SESSION_ID}`);

      latestSocket().accept(slideState({ type: 'quiz', config, phase }));

      expect(items()).toEqual(['A: Red', 'B: <b>Green</b>']);
      expect(error).not.toHaveBeenCalled();
    },
  );

  it('shows the image on the big screen of a display, with no axe violations', async () => {
    installFetch({ [EXCHANGE]: () => jsonResponse(200, { sessionId: SESSION_ID }) });
    renderApp(`/display/${DISPLAY_TOKEN}`);
    await vi.waitFor(() => latestSocket());

    latestSocket().accept(
      displaySlide({ extra: { slide: { id: SLIDE_ONE, ...ofQuiz, image: picture } } }),
    );

    expect(screen.getByRole('img', { name: 'A rainbow' })).toHaveAttribute('src', picture.url);
    expect(items()).toEqual(['A: Red', 'B: <b>Green</b>']);
    const results = await axe.run(document.body, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });

  it('shows the question as the title of the remote', async () => {
    stubWidth(false);
    const state = hostSlide({
      extra: { slide: { id: SLIDE_ONE, ...ofQuiz, notes: '' } },
    });

    await openHost({ page: 'remote', state });

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Which colour?');
  });
});

describe('start without crypto.randomUUID (AC-1)', () => {
  it('loads the pages and makes option ids', async () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) });
    vi.resetModules();

    await import('../../components/bigscreen/BigScreenSession');
    const { createQuizOption } = await import('@synapse/shared');

    expect(createQuizOption().id).toMatch(/^[0-9a-f-]{36}$/);
  });
});
