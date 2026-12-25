import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIo, latestSocket, sockets } from '../test/fakeSocket';
import { hostSlide, openHost, stubWidth } from '../test/hostFixtures';
import { SERVER_NOW, SESSION_ID, SLIDE_ONE, SLIDE_TWO } from '../test/liveFixtures';

vi.mock('socket.io-client', () => ({
  io: (url: string, options: unknown) => fakeIo(url, options),
}));

/** Adds a slide type whose presenter view shows what it was given; `content` shows no results. */
vi.mock('../slides/liveRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../slides/liveRegistry')>();
  const { contentLiveViews } = await import('../slides/content/contentLiveViews');
  const { defineSlideLiveViews } = await import('../slides/defineSlideLiveViews');
  const fixture = defineSlideLiveViews({
    type: 'fixture',
    Audience: () => null,
    BigScreen: () => null,
    Presenter: ({ results }) => <p>{`results:${JSON.stringify(results)}`}</p>,
  });
  return {
    ...actual,
    slideLiveViews: actual.createSlideLiveViewRegistry(
      [contentLiveViews, fixture],
      [{ type: 'content' }, { type: 'fixture' }],
    ),
  };
});

const OUT_OF_DATE = 'This page is out of date. Reload it to continue.';

const ofType = (type: string) => ({
  slide: { id: SLIDE_ONE, type, config: {}, image: null, notes: '' },
});

beforeEach(() => {
  sockets.length = 0;
  stubWidth(true);
});

describe('results in the presenter view', () => {
  const open = () => openHost({ state: hostSlide({ phase: 'results', extra: ofType('fixture') }) });

  it('passes null when there are none', async () => {
    await open();

    expect(screen.getByText('results:null')).toBeInTheDocument();
  });

  it('passes the results of the current slide', async () => {
    await open();

    latestSocket().send('results', { slideId: SLIDE_ONE, results: { a: 1 } });

    expect(screen.getByText('results:{"a":1}')).toBeInTheDocument();
  });

  it('does not show the results of another slide', async () => {
    await open();

    latestSocket().send('results', { slideId: SLIDE_TWO, results: { b: 2 } });

    expect(screen.getByText('results:null')).toBeInTheDocument();
  });
});

describe.each(['present', 'remote'] as const)('the %s page', (page) => {
  it('counts down on an open slide with a deadline', async () => {
    await openHost({
      page,
      state: hostSlide({ phase: 'open', extra: { deadline: SERVER_NOW + 30_000 } }),
    });

    expect(screen.getByText('Time left')).toBeInTheDocument();
    expect(screen.getByText('0:30')).toBeInTheDocument();
  });

  it('says that it is out of date after a state it cannot read', async () => {
    await openHost({ page });
    expect(screen.queryByText(OUT_OF_DATE)).not.toBeInTheDocument();

    latestSocket().send('state', { ...hostSlide({ seq: 3 }), unknown: true });

    expect(screen.getByText(OUT_OF_DATE)).toBeInTheDocument();
  });

  it('says that it is out of date for an unknown slide type', async () => {
    await openHost({ page, state: hostSlide({ extra: ofType('x') }) });

    expect(screen.getByText(OUT_OF_DATE)).toBeInTheDocument();
  });
});

describe('the slide image', () => {
  it('has an empty alt when it is decorative', async () => {
    const image = {
      url: `/api/live/sessions/${SESSION_ID}/images/66666666-6666-4666-8666-666666666661`,
      width: 10,
      height: 10,
      alt: 'Ornament',
      decorative: true,
    };

    await openHost({ state: hostSlide({ image }) });

    expect(document.querySelector('img')).toHaveAttribute('alt', '');
  });
});
