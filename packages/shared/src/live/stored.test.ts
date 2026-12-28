import { describe, expect, it } from 'vitest';
import { sessionContentSnapshot, sessionState } from './stored.js';

const ID = '3f0c7a52-6f0e-4c39-9d5b-2a1f7f0f9b11';

const state = {
  seq: 0,
  slideIndex: -1,
  phase: 'idle',
  deadline: null,
  joinLocked: false,
  bannerVisible: true,
  blank: false,
  standings: 'hidden',
  slideStates: {},
};
const slide = {
  id: ID,
  type: 'content',
  configVersion: 1,
  config: { title: 'Hello', body: '' },
  notes: '',
  image: null,
};
const snapshot = { presentationTitle: 'Team day', slides: [slide] };

describe('sessionState', () => {
  it.each([
    ['a new state', state],
    [
      'visited slides',
      { ...state, slideIndex: 1, slideStates: { [ID]: { phase: 'results', deadline: 5 } } },
    ],
  ])('accepts %s', (_name, value) => {
    expect(sessionState.parse(value)).toEqual(value);
  });

  it('reads a state stored without standings as hidden', () => {
    const older: Record<string, unknown> = { ...state };
    delete older['standings'];

    expect(sessionState.parse(older).standings).toBe('hidden');
  });

  it.each([
    ['an unknown standings view', { ...state, standings: 'table' }],
    ['a null standings view', { ...state, standings: null }],
    ['an unknown phase', { ...state, phase: 'paused' }],
    [
      'an unknown phase in slideStates',
      { ...state, slideStates: { [ID]: { phase: 'paused', deadline: null } } },
    ],
    [
      'a slideStates key that is no id',
      { ...state, slideStates: { x: { phase: 'idle', deadline: null } } },
    ],
    ['slideIndex -2', { ...state, slideIndex: -2 }],
    ['an extra key', { ...state, extra: 1 }],
  ])('refuses %s', (_name, value) => {
    expect(sessionState.safeParse(value).success).toBe(false);
  });
});

describe('sessionContentSnapshot', () => {
  it.each([
    ['a slide without an image', snapshot],
    [
      'a slide with an image',
      {
        ...snapshot,
        slides: [{ ...slide, image: { id: ID, width: 1, height: 1, alt: 'a', decorative: false } }],
      },
    ],
  ])('accepts %s', (_name, value) => {
    expect(sessionContentSnapshot.parse(value)).toEqual(value);
  });

  it.each([
    ['a slide without config', { ...snapshot, slides: [{ ...slide, config: undefined }] }],
    ['a slide with ready', { ...snapshot, slides: [{ ...slide, ready: true }] }],
    ['an extra top-level key', { ...snapshot, version: 1 }],
    ['a missing title', { slides: [slide] }],
  ])('refuses %s', (_name, value) => {
    expect(sessionContentSnapshot.safeParse(value).success).toBe(false);
  });
});
