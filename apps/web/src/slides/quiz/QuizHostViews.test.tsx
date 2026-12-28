import { screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// The big screen routes load these lazily; loaded up front so that `waitFor` does not time out.
import '../../pages/DisplayPage';
import '../../pages/ScreenPage';
import { DISPLAY_TOKEN, EXCHANGE, displaySlide } from '../../test/bigScreenFixtures';
import { installFetch, jsonResponse } from '../../test/fetchMock';
import { fakeIo, latestSocket, sockets } from '../../test/fakeSocket';
import { hostRoutes, hostSlide, openHost, stubWidth } from '../../test/hostFixtures';
import { SERVER_NOW, SESSION_ID, SLIDE_ONE } from '../../test/liveFixtures';
import { renderApp } from '../../test/renderApp';
import { ACME_ID } from '../../test/workspaceFixtures';

vi.mock('socket.io-client', () => ({
  io: (url: string, options: unknown) => fakeIo(url, options),
}));

const full = {
  title: 'Largest planet?',
  timeLimitSeconds: 20,
  options: [
    { id: 'j', text: 'Jupiter', correct: true },
    { id: 'm', text: 'Mars', correct: false },
  ],
};

const reduced = (phase: string) => ({
  title: full.title,
  multiple: false,
  options: full.options.map(({ id, text, correct }) => ({
    id,
    text,
    ...(phase === 'results' ? { correct } : {}),
  })),
});

type Phase = 'open' | 'closed' | 'results';

const slide = (config: Record<string, unknown>) => ({
  slide: { id: SLIDE_ONE, type: 'quiz', config, image: null, notes: '' },
});

const results = (value: unknown) =>
  latestSocket().send('results', { slideId: SLIDE_ONE, results: value });

const rows = () =>
  [...document.querySelectorAll('.quiz-option')].map((row) =>
    row.textContent.replace(/\s+/g, ' ').trim(),
  );
const bars = () =>
  [...document.querySelectorAll('.quiz-bar__fill')].map((bar) => bar.getAttribute('width'));

async function openScreen(screenKind: 'host' | 'display', phase: Phase) {
  if (screenKind === 'host') {
    hostRoutes();
    renderApp(`/w/${ACME_ID}/s/${SESSION_ID}/screen`);
  } else {
    installFetch({ [EXCHANGE]: () => jsonResponse(200, { sessionId: SESSION_ID }) });
    renderApp(`/display/${DISPLAY_TOKEN}`);
  }
  await vi.waitFor(() => latestSocket());
  const state =
    screenKind === 'host'
      ? hostSlide({ phase, extra: slide(full) })
      : displaySlide({ phase, extra: slide(reduced(phase)) });
  latestSocket().accept(state);
}

beforeEach(() => {
  sockets.length = 0;
});

describe.each(['host', 'display'] as const)('big screen of the %s (AC-6)', (kind) => {
  it.each(['open', 'closed'] as const)(
    'holds the answered count only, nothing per option, in %s',
    async (phase) => {
      await openScreen(kind, phase);

      results({ answered: 4, counts: { j: 3, m: 1 } });

      expect(screen.getByText('Answered: 4')).toBeInTheDocument();
      expect(rows()).toEqual(['A: Jupiter', 'B: Mars']);
      expect(bars()).toEqual([]);
      expect(document.body.innerHTML).not.toMatch(/correct|chosen|quiz-bar|quiz-mark/i);
    },
  );

  it('shows counts, bars and the correct mark at the reveal', async () => {
    await openScreen(kind, 'results');

    results({ answered: 4, counts: { j: 3, m: 1 } });

    expect(rows()).toEqual(['A: Jupiter Correct Chosen: 3', 'B: Mars Chosen: 1']);
    expect(bars()).toEqual(['75%', '25%']);
    expect(document.querySelectorAll('.quiz-mark__icon')).toHaveLength(1);
    expect(screen.getByText('Answered: 4')).toBeInTheDocument();
    const found = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
    expect(found.violations).toEqual([]);
  });
});

describe('big screen results (AC-6, AC-10)', () => {
  it('shows 0 and empty bars when nobody answered', async () => {
    await openScreen('display', 'results');

    results({ answered: 0, counts: { j: 0, m: 0 } });

    expect(rows()).toEqual(['A: Jupiter Correct Chosen: 0', 'B: Mars Chosen: 0']);
    expect(bars()).toEqual(['0%', '0%']);
  });

  it.each(['x', null, { counts: { j: 1 } }])('shows "-" without bars for %j', async (value) => {
    await openScreen('display', 'results');

    results(value);

    expect(screen.getByText('Answered: -')).toBeInTheDocument();
    expect(rows()).toEqual(['A: Jupiter Correct Chosen: -', 'B: Mars Chosen: -']);
    expect(bars()).toEqual([]);
  });

  it('shows "-" without a bar for the one option without a count', async () => {
    await openScreen('display', 'results');

    results({ answered: 2, counts: { j: 2 } });

    expect(rows()[1]).toBe('B: Mars Chosen: -');
    expect(bars()).toEqual(['100%']);
  });

  it('counts down without announcing', async () => {
    await openScreen('display', 'open');

    latestSocket().send(
      'state',
      displaySlide({
        seq: 3,
        phase: 'open',
        extra: { ...slide(reduced('open')), deadline: SERVER_NOW + 10_000 },
      }),
    );

    expect(screen.getByText('0:10')).toBeInTheDocument();
    expect(screen.getByTestId('countdown-announcer')).toBeEmptyDOMElement();
  });
});

describe.each(['present', 'remote'] as const)('the %s page (AC-8)', (page) => {
  async function open(phase: Phase = 'open', extra: Record<string, unknown> = {}) {
    stubWidth(page === 'present');
    await openHost({ page, state: hostSlide({ phase, extra: { ...slide(full), ...extra } }) });
  }

  it.each(['open', 'closed', 'results'] as const)(
    'shows "-" counts and the correct option in %s',
    async (phase) => {
      await open(phase);

      expect(rows()).toEqual(['A: Jupiter Correct Chosen: -', 'B: Mars Chosen: -']);
      expect(screen.getByRole('list', { name: 'Largest planet?' })).toBeInTheDocument();
    },
  );

  it('follows each results event while answers are open', async () => {
    await open();

    results({ answered: 0, counts: { j: 0, m: 0 } });
    expect(rows()[1]).toBe('B: Mars Chosen: 0');
    results({ answered: 1, counts: { j: 0, m: 1 } });

    expect(rows()[1]).toBe('B: Mars Chosen: 1');
  });

  it('announces the time left', async () => {
    await open('open', { deadline: SERVER_NOW + 10_000 });

    expect(screen.getByTestId('countdown-announcer')).toHaveTextContent('10 seconds left');
  });

  it.each(['closed', 'results'] as const)('shows no countdown in %s', async (phase) => {
    await open(phase, { deadline: SERVER_NOW + 10_000 });

    expect(screen.queryByText('Time left')).not.toBeInTheDocument();
  });
});

describe('letters and shapes (AC-9)', () => {
  const six = {
    ...full,
    options: [1, 2, 3, 4, 5, 6].map((n) => ({ id: String(n), text: `T${n}`, correct: n === 1 })),
  };

  it.each(['screen', 'present', 'remote'] as const)(
    'gives each of the six letters its shape on the %s page',
    async (page) => {
      const state = hostSlide({ extra: slide(six) });
      if (page === 'screen') {
        hostRoutes();
        renderApp(`/w/${ACME_ID}/s/${SESSION_ID}/screen`);
        await vi.waitFor(() => latestSocket());
        latestSocket().accept(state);
      } else {
        stubWidth(page === 'present');
        await openHost({ page, state });
      }

      expect(
        [...document.querySelectorAll('.quiz-option')].map((row) => [
          row.querySelector('.quiz-option__letter')!.textContent,
          row.querySelector('.quiz-shape')!.getAttribute('data-shape'),
        ]),
      ).toEqual([
        ['A', 'circle'],
        ['B', 'triangle'],
        ['C', 'square'],
        ['D', 'diamond'],
        ['E', 'star'],
        ['F', 'hexagon'],
      ]);
    },
  );
});

describe('remote order and content slides (AC-8)', () => {
  it('has the move buttons, then the title, then the options', async () => {
    stubWidth(false);
    await openHost({ page: 'remote', state: hostSlide({ extra: slide(full) }) });

    const next = screen.getByRole('button', { name: /next/i });
    const title = screen.getByRole('heading', { level: 2, name: 'Largest planet?' });
    const list = screen.getByRole('list', { name: 'Largest planet?' });
    expect(next.compareDocumentPosition(title)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(title.compareDocumentPosition(list)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(title).not.toHaveClass('remote__title');
  });

  it.each(['present', 'remote'] as const)(
    'shows no options or counts for a content slide on %s',
    async (page) => {
      stubWidth(page === 'present');
      await openHost({
        page,
        state: hostSlide({ phase: 'results', config: { title: 'Agenda', body: 'Hello' } }),
      });

      expect(screen.getByRole('heading', { level: 2, name: 'Agenda' })).toBeInTheDocument();
      expect(document.querySelector('.quiz-options')).toBeNull();
      expect(screen.queryByText(/Chosen:/)).not.toBeInTheDocument();
      if (page === 'remote') {
        const main = within(screen.getByRole('main'));
        expect(main.queryByText('Hello')).not.toBeInTheDocument();
      }
    },
  );
});
