import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The big screen route loads this lazily; loaded up front so that `waitFor` does not time out.
import '../../pages/DisplayPage';
import { DISPLAY_TOKEN, EXCHANGE, displaySlide } from '../../test/bigScreenFixtures';
import { installFetch, jsonResponse } from '../../test/fetchMock';
import { fakeIo, latestSocket, sockets } from '../../test/fakeSocket';
import { hostSlide, openHost, stubWidth } from '../../test/hostFixtures';
import { IMAGE_ID, SESSION_ID, SLIDE_ONE } from '../../test/liveFixtures';
import { renderApp } from '../../test/renderApp';
import { slideLiveViews } from '../liveRegistry';
import { pollLiveViews } from './pollLiveViews';

vi.mock('socket.io-client', () => ({
  io: (url: string, options: unknown) => fakeIo(url, options),
}));

const { BigScreen, Presenter } = pollLiveViews;

const texts = ['One', '<b>Two</b>', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'];
const config = {
  title: ' <i>Where?</i> ',
  multiple: false,
  hideResults: false,
  options: texts.map((text, index) => ({ id: `o${index}`, text: ` ${text} ` })),
};
const hiding = { ...config, hideResults: true };

const picture = {
  url: `/api/live/sessions/${SESSION_ID}/images/${IMAGE_ID}`,
  width: 800,
  height: 600,
  alt: 'A map',
  decorative: false,
};

type Phase = 'open' | 'closed' | 'results';
const PHASES = ['open', 'closed', 'results'] as const;
// Ada chose the first two, Grace the second.
const votes = { answered: 2, counts: Object.fromEntries(texts.map((_, i) => [`o${i}`, 0])) };
votes.counts.o0 = 1;
votes.counts.o1 = 2;

const bigScreen = (shown: Record<string, unknown>, phase: Phase, results: unknown = votes) => (
  <BigScreen config={shown} phase={phase} results={results} image={picture} />
);
const presenter = (shown: Record<string, unknown>, phase: Phase, results: unknown = votes) => (
  <Presenter config={shown} phase={phase} results={results} />
);

const items = () => screen.queryAllByRole('listitem').map((item) => item.textContent);
const widths = () =>
  [...document.querySelectorAll('.quiz-bar__fill')].map((bar) => bar.getAttribute('width'));
const withRows = [
  'One  1 50%',
  '<b>Two</b>  2 100%',
  ...texts.slice(2).map((text) => `${text}  0 0%`),
];
const withWinner = withRows.with(1, '<b>Two</b>  Most votes 2 100%');
const rowsIn = (phase: Phase) => (phase === 'results' ? withWinner : withRows);

beforeEach(() => {
  sockets.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('poll live views', () => {
  it('is registered for the poll type, takes answers and has no remote list', () => {
    expect(slideLiveViews.get('poll')).toBe(pollLiveViews);
    expect(pollLiveViews.title?.(config)).toBe('<i>Where?</i>');
    expect(pollLiveViews.answerable).toBe(true);
    expect(pollLiveViews.Remote).toBeUndefined();
  });

  it.each(PHASES)('shows result rows on the big screen in %s (AC-8)', (phase) => {
    const { container } = render(bigScreen(config, phase));

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('<i>Where?</i>');
    expect(screen.getByRole('list')).toHaveAccessibleName('<i>Where?</i>');
    expect(items()).toEqual(rowsIn(phase));
    expect(widths().slice(0, 3)).toEqual(['50%', '100%', '0%']);
    expect(screen.getByText('Votes: 2')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'A map' })).toBeInTheDocument();
    expect(container.querySelector('b, i, button, [role="status"], [aria-live]')).toBeNull();
    for (const bar of container.querySelectorAll('.quiz-bar')) {
      expect(bar).toHaveAttribute('aria-hidden', 'true');
    }
  });

  it('shows 0, "0%" and empty bars without votes', () => {
    render(bigScreen(config, 'open', { answered: 0, counts: {} }));
    render(
      bigScreen({ ...config, options: [{ id: 'z', text: 'Z' }] }, 'open', {
        answered: 0,
        counts: { z: 0 },
      }),
    );

    expect(items().at(-1)).toBe('Z  0 0%');
    expect(widths()).toEqual(['0%']);
    expect(screen.getAllByText('Votes: 0')).toHaveLength(2);
  });

  it('rounds halves up to whole percent', () => {
    render(bigScreen(config, 'open', { answered: 200, counts: { o0: 29, o1: 1 } }));

    expect(items().slice(0, 2)).toEqual(['One  29 15%', '<b>Two</b>  1 1%']);
  });

  it.each(['open', 'closed'] as const)(
    'holds no trace of results when hidden in %s (AC-9)',
    (phase) => {
      const { container } = render(bigScreen(hiding, phase, { answered: 7, counts: { o0: 5 } }));

      expect(items()).toEqual(texts);
      expect(screen.getByText('Votes: 7')).toBeInTheDocument();
      expect(screen.getByRole('img', { name: 'A map' })).toBeInTheDocument();
      expect(container.querySelector('.quiz-bar, .poll-row__side')).toBeNull();
      expect(container.innerHTML).not.toContain('%');
      expect(container).not.toHaveTextContent('5');
    },
  );

  it('shows hidden results at the reveal', () => {
    render(bigScreen(hiding, 'results'));

    expect(items()).toEqual(withWinner);
  });

  it.each([
    [
      'marks every option that shares the most votes',
      { answered: 4, counts: { o0: 2, o2: 2, o3: 1 } },
      ['One', 'Three'],
    ],
    ['marks no option without votes', { answered: 0, counts: {} }, []],
    ['marks no option for unreadable results', 'x', []],
  ])('%s', (_name, results, marked) => {
    render(bigScreen(config, 'results', results));

    const top = screen.queryAllByText('Most votes').map((mark) => mark.closest('li'));
    expect(top.map((row) => row?.querySelector('.quiz-option__label')?.textContent)).toEqual(
      marked,
    );
  });

  it.each([undefined, 'false', null])('hides results when hideResults is %s (AC-15)', (value) => {
    render(bigScreen({ ...config, hideResults: value }, 'open'));

    expect(items()).toEqual(texts);
  });

  it.each(PHASES)('shows rows to the host in %s whatever hideResults is (AC-11)', (phase) => {
    render(presenter(hiding, phase));

    expect(items()).toEqual(rowsIn(phase));
  });

  it.each([
    ['big screen', bigScreen],
    ['presenter', presenter],
  ])('shows "-" without bars for unreadable results on the %s', (_name, view) => {
    render(view(config, 'open', 'x'));

    expect(items()).toEqual(texts.map((text) => `${text}  -`));
    expect(widths()).toEqual([]);
  });

  it('shows "-" for one missing count only', () => {
    render(presenter(config, 'open', { answered: 1, counts: { o0: 1 } }));

    expect(items().slice(0, 2)).toEqual(['One  1 100%', '<b>Two</b>  -']);
    expect(widths()).toEqual(['100%']);
  });

  it('shows counts without percentage and bar when answered is missing', () => {
    render(bigScreen(config, 'open', { counts: votes.counts }));

    expect(items().slice(0, 2)).toEqual(['One  1', '<b>Two</b>  2']);
    expect(widths()).toEqual([]);
    expect(screen.getByText('Votes: -')).toBeInTheDocument();
  });

  it.each([
    ['big screen', bigScreen],
    ['presenter', presenter],
  ])('leaves out a missing question and broken options on the %s', (_name, view) => {
    render(view({ options: [null, 3, { id: 'a' }, { text: 'Red' }] }, 'open', null));

    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(screen.getByRole('list')).not.toHaveAttribute('aria-labelledby');
    expect(items()).toHaveLength(1);
  });

  it.each([
    ['big screen', bigScreen],
    ['presenter', presenter],
  ])('leaves out options that are not a list on the %s', (_name, view) => {
    render(view({ title: 'Q', options: 'x' }, 'open', null));

    expect(screen.getByRole('heading', { name: 'Q' })).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });
});

describe('poll slide in a session', () => {
  const ofPoll = { type: 'poll', config };

  it('follows results on a display, with no axe violations', async () => {
    installFetch({ [EXCHANGE]: () => jsonResponse(200, { sessionId: SESSION_ID }) });
    renderApp(`/display/${DISPLAY_TOKEN}`);
    await vi.waitFor(() => latestSocket());
    latestSocket().accept(
      displaySlide({
        extra: { phase: 'open', slide: { id: SLIDE_ONE, ...ofPoll, image: picture } },
      }),
    );

    latestSocket().send('results', { slideId: SLIDE_ONE, results: votes });

    expect(items()).toEqual(withRows);
    const report = await axe.run(document.body, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(report.violations).toEqual([]);
  });

  it('shows rows and "Voting is closed" in the presenter view', async () => {
    stubWidth(true);
    const state = hostSlide({
      phase: 'closed',
      extra: { slide: { id: SLIDE_ONE, ...ofPoll, config: hiding, image: null, notes: '' } },
    });

    await openHost({ state });
    latestSocket().send('results', { slideId: SLIDE_ONE, results: votes });

    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(
      expect.arrayContaining(withRows),
    );
    expect(screen.getByText('Voting is closed', { selector: 'p' })).toBeInTheDocument();
  });

  it('shows the title and "Voting is open" on the remote, without options', async () => {
    stubWidth(false);
    const state = hostSlide({
      extra: {
        phase: 'open',
        slide: { id: SLIDE_ONE, ...ofPoll, image: null, notes: '' },
      },
    });

    await openHost({ page: 'remote', state });

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('<i>Where?</i>');
    expect(screen.queryByText('Seven')).not.toBeInTheDocument();
    expect(screen.getByText('Voting is open', { selector: 'p' })).toBeInTheDocument();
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
