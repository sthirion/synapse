import { describe, expect, it } from 'vitest';
import { liveImageUrl } from './image-url.js';
import { displayStateView, hostStateView, participantStateView } from './views.js';

const ID = '3f0c7a52-6f0e-4c39-9d5b-2a1f7f0f9b11';

const common = {
  seq: 13,
  serverNow: 1_798_106_400_000,
  title: 'Team day',
  slideCount: 2,
  joinLocked: false,
  bannerVisible: true,
  blank: false,
  standings: 'hidden',
};
const lobby = {
  ...common,
  status: 'lobby',
  slideIndex: -1,
  phase: 'idle',
  deadline: null,
  slide: null,
};
const slide = {
  id: ID,
  type: 'content',
  config: { title: 'Hello' },
  image: {
    url: liveImageUrl(ID, ID),
    width: 10,
    height: 10,
    alt: '',
    decorative: true,
  },
};
const live = {
  ...common,
  status: 'live',
  slideIndex: 0,
  phase: 'open',
  deadline: 1_798_106_460_000,
  slide,
};

const nextSlide = { id: ID, type: 'content', title: 'Next' };
const me = { id: ID, nickname: 'Ada', response: null };

describe('hostStateView next slide', () => {
  it('accepts a next slide without a title', () => {
    const view = {
      ...lobby,
      joinCode: '482913',
      nextSlide: { ...nextSlide, title: null },
      allowedStandings: [],
    };

    expect(hostStateView.safeParse(view).success).toBe(true);
  });
});

const roles = {
  host: {
    schema: hostStateView,
    lobby: { ...lobby, joinCode: '482913', nextSlide, allowedStandings: [] },
    live: {
      ...live,
      slide: { ...slide, notes: 'n' },
      joinCode: '482913',
      nextSlide: null,
      allowedStandings: ['leaderboard', 'podium'],
    },
  },
  display: {
    schema: displayStateView,
    lobby: { ...lobby, joinCode: '482913' },
    live: { ...live, joinCode: '482913' },
  },
  participant: {
    schema: participantStateView,
    lobby: { ...lobby, me },
    live: { ...live, me: { ...me, response: { choice: 1 } } },
  },
};

const allRoles = ['host', 'display', 'participant'] as const;

describe.each(allRoles)('%s state view', (role) => {
  const { schema, lobby: lobbyView, live: liveView } = roles[role];

  it('accepts a lobby view', () => {
    expect(schema.parse(lobbyView)).toEqual(lobbyView);
  });

  it.each(['idle', 'open', 'closed', 'results'])('accepts a live view in phase %s', (phase) => {
    const view = { ...liveView, phase };

    expect(schema.parse(view)).toEqual(view);
  });

  it('accepts a live view without an image and without a deadline', () => {
    const view = { ...liveView, deadline: null, slide: { ...liveView.slide, image: null } };

    expect(schema.parse(view)).toEqual(view);
  });

  it.each([
    ['status ended', { ...liveView, status: 'ended' }],
    ['a lobby with an open phase', { ...lobbyView, phase: 'open' }],
    ['a lobby with a deadline', { ...lobbyView, deadline: 1 }],
    ['a lobby with a slide', { ...lobbyView, slide: liveView.slide }],
    ['a lobby at slide 0', { ...lobbyView, slideIndex: 0 }],
    ['a live view without a slide', { ...liveView, slide: null }],
    ['a live view at slide -1', { ...liveView, slideIndex: -1 }],
    ['an unknown phase', { ...liveView, phase: 'paused' }],
    ['an extra key', { ...liveView, extra: 1 }],
    ['a missing seq', { ...liveView, seq: undefined }],
    [
      'an absolute image URL',
      {
        ...liveView,
        slide: {
          ...liveView.slide,
          image: { ...slide.image, url: `https://x.test${slide.image.url}` },
        },
      },
    ],
  ])('refuses %s', (_name, view) => {
    expect(schema.safeParse(view).success).toBe(false);
  });
});

describe('fields of another role', () => {
  const { host, display, participant } = roles;
  const withNotes = <View extends { slide: object }>(view: View) => ({
    ...view,
    slide: { ...view.slide, notes: 'n' },
  });

  it.each([
    ['me on a host view', host.schema, { ...host.live, me }],
    [
      'joinCode on a participant view',
      participant.schema,
      { ...participant.live, joinCode: '482913' },
    ],
    ['me on a host lobby', host.schema, { ...host.lobby, me }],
    [
      'allowedStandings on a display view',
      display.schema,
      { ...display.live, allowedStandings: [] },
    ],
    [
      'allowedStandings on a participant view',
      participant.schema,
      { ...participant.live, allowedStandings: [] },
    ],
    ['hidden as an allowed view', host.schema, { ...host.live, allowedStandings: ['hidden'] }],
    [
      'a host view without allowedStandings',
      host.schema,
      { ...host.live, allowedStandings: undefined },
    ],
    ['a view without standings', display.schema, { ...display.live, standings: undefined }],
    ['nextSlide on a display lobby', display.schema, { ...display.lobby, nextSlide }],
    ['me on a display lobby', display.schema, { ...display.lobby, me }],
    [
      'a valid joinCode on a participant lobby',
      participant.schema,
      { ...participant.lobby, joinCode: '482913' },
    ],
    ['notes on a participant view', participant.schema, withNotes(participant.live)],
    ['nextSlide on a participant view', participant.schema, { ...participant.live, nextSlide }],
    ['notes on a display view', display.schema, withNotes(display.live)],
    ['nextSlide on a display view', display.schema, { ...display.live, nextSlide }],
    ['me on a display view', display.schema, { ...display.live, me }],
  ])('refuses %s', (_name, schema, view) => {
    expect(schema.safeParse(view).success).toBe(false);
  });
});

describe('extra keys in nested objects', () => {
  const { host, display, participant } = roles;
  const withImageKey = <View extends { slide: { image: object } }>(view: View) => ({
    ...view,
    slide: { ...view.slide, image: { ...view.slide.image, a: 1 } },
  });

  it.each([
    ['slide.image on a host view', host.schema, withImageKey(host.live)],
    ['slide.image on a display view', display.schema, withImageKey(display.live)],
    ['slide.image on a participant view', participant.schema, withImageKey(participant.live)],
    ['nextSlide on a host view', host.schema, { ...host.lobby, nextSlide: { ...nextSlide, a: 1 } }],
    [
      'me on a participant lobby',
      participant.schema,
      { ...participant.lobby, me: { ...me, a: 1 } },
    ],
    [
      'me on a live participant view',
      participant.schema,
      { ...participant.live, me: { ...me, a: 1 } },
    ],
  ])('refuses one in %s', (_name, schema, view) => {
    expect(schema.safeParse(view).success).toBe(false);
  });
});

describe('a missing join code', () => {
  const { host, display } = roles;

  it.each([
    ['a host lobby', host.schema, { ...host.lobby, joinCode: undefined }],
    ['a live host view', host.schema, { ...host.live, joinCode: undefined }],
    ['a display lobby', display.schema, { ...display.lobby, joinCode: undefined }],
    ['a live display view', display.schema, { ...display.live, joinCode: undefined }],
  ])('refuses %s', (_name, schema, view) => {
    expect(schema.safeParse(view).success).toBe(false);
  });
});
