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
import { pollLiveViews } from './pollLiveViews';

vi.mock('socket.io-client', () => ({
  io: (url: string, options: unknown) => fakeIo(url, options),
}));

const { Audience, BigScreen, Presenter } = pollLiveViews;

const texts = ['One', '<b>Two</b>', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'];
const config = {
  title: ' <i>Where?</i> ',
  multiple: false,
  options: texts.map((text, index) => ({ id: `o${index}`, text: ` ${text} ` })),
};

const picture = {
  url: `/api/live/sessions/${SESSION_ID}/images/${IMAGE_ID}`,
  width: 800,
  height: 600,
  alt: 'A map',
  decorative: false,
};

type Phase = 'open' | 'closed' | 'results';
const results = { answered: 3, counts: { o0: 3 } };

const views = {
  phone: (shown: Record<string, unknown>, phase: Phase) => (
    <Audience
      config={shown}
      phase={phase}
      results={results}
      image={picture}
      answer={null}
      respond={() => Promise.resolve({ ok: true })}
      sending={false}
      feedback={null}
    />
  ),
  'big screen': (shown: Record<string, unknown>, phase: Phase) => (
    <BigScreen config={shown} phase={phase} results={results} image={picture} />
  ),
  presenter: (shown: Record<string, unknown>, phase: Phase) => (
    <Presenter config={shown} phase={phase} results={results} />
  ),
};

const items = () => screen.queryAllByRole('listitem').map((item) => item.textContent);
const ofPoll = { type: 'poll', config };

beforeEach(() => {
  sockets.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('poll live views (AC-8)', () => {
  it('is registered for the poll type, with no way to answer and no remote list', () => {
    expect(slideLiveViews.get('poll')).toBe(pollLiveViews);
    expect(pollLiveViews.title?.(config)).toBe('<i>Where?</i>');
    expect(pollLiveViews.answerable).toBeUndefined();
    expect(pollLiveViews.Remote).toBeUndefined();
  });

  it.each(
    Object.keys(views).flatMap((name) =>
      (['open', 'closed', 'results'] as const).map(
        (phase) => [name as keyof typeof views, phase] as const,
      ),
    ),
  )('shows all 8 options on the %s in phase %s as plain text only', (name, phase) => {
    const { container } = render(views[name](config, phase));

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('<i>Where?</i>');
    expect(screen.getByRole('list')).toHaveAccessibleName('<i>Where?</i>');
    expect(items()).toEqual(texts);
    expect(container.querySelector('b, i, button, input, svg, progress')).toBeNull();
    expect(container).not.toHaveTextContent('3');
  });

  it('shows no image on the phone', () => {
    render(views.phone(config, 'open'));

    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it.each(Object.entries(views))(
    'leaves out options that are not a list on the %s',
    (_name, view) => {
      render(view({ title: 'Q', options: 'x' }, 'open'));

      expect(screen.getByRole('heading', { name: 'Q' })).toBeInTheDocument();
      expect(screen.queryByRole('list')).not.toBeInTheDocument();
    },
  );

  it.each(Object.entries(views))(
    'leaves out a missing question and broken entries on the %s',
    (_name, view) => {
      render(view({ options: [null, 3, { id: 'a' }, { text: 'Red' }] }, 'open'));

      expect(screen.queryByRole('heading')).not.toBeInTheDocument();
      expect(screen.getByRole('list')).not.toHaveAttribute('aria-labelledby');
      expect(items()).toEqual(['Red']);
    },
  );
});

describe('poll slide in a session (AC-8)', () => {
  it.each(['open', 'closed', 'results'] as const)(
    'shows the slide on a phone in phase %s without a vote control or console error',
    (phase) => {
      const error = vi.spyOn(console, 'error');
      renderApp(`/live/${SESSION_ID}`);

      latestSocket().accept(slideState({ ...ofPoll, phase }));

      expect(items()).toEqual(texts);
      expect(screen.getByRole('main').querySelector('input, [data-answer-control]')).toBeNull();
      expect(error).not.toHaveBeenCalled();
    },
  );

  it('announces "Answers are open" on a phone until voting exists', () => {
    renderApp(`/live/${SESSION_ID}`);
    latestSocket().accept(slideState({ type: 'content', seq: 2 }));

    latestSocket().send('state', slideState({ ...ofPoll, seq: 3, phase: 'open' }));

    expect(
      screen
        .getAllByRole('status')
        .map((node) => node.textContent)
        .join(' '),
    ).toContain('Answers are open');
  });

  it('shows the image on the big screen of a display, with no axe violations', async () => {
    installFetch({ [EXCHANGE]: () => jsonResponse(200, { sessionId: SESSION_ID }) });
    renderApp(`/display/${DISPLAY_TOKEN}`);
    await vi.waitFor(() => latestSocket());

    latestSocket().accept(
      displaySlide({ extra: { slide: { id: SLIDE_ONE, ...ofPoll, image: picture } } }),
    );

    expect(screen.getByRole('img', { name: 'A map' })).toHaveAttribute('src', picture.url);
    expect(items()).toEqual(texts);
    const report = await axe.run(document.body, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(report.violations).toEqual([]);
  });

  it('shows the question as the title of the remote', async () => {
    stubWidth(false);
    const state = hostSlide({
      extra: { slide: { id: SLIDE_ONE, ...ofPoll, image: null, notes: '' } },
    });

    await openHost({ page: 'remote', state });

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('<i>Where?</i>');
    expect(screen.queryByText('Seven')).not.toBeInTheDocument();
  });
});

describe('start without crypto.randomUUID (AC-1)', () => {
  it('loads the registries and makes poll option ids', async () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) });
    vi.resetModules();

    await import('../registry');
    await import('../liveRegistry');
    const { createPollOption } = await import('@synapse/shared');

    expect(createPollOption().id).toMatch(/^[0-9a-f-]{36}$/);
  });
});
