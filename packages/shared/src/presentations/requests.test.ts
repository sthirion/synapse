import { describe, expect, it } from 'vitest';
import {
  addSlideRequest,
  copyPresentationRequest,
  createPresentationRequest,
  listPresentationsQuery,
  presentationTitleSchema,
  renamePresentationRequest,
  reorderSlidesRequest,
  updateSlideRequest,
} from './requests.js';

const ID_A = '0193f0b2-6f1c-4a7e-8c3d-123456789abc';
const ID_B = '0193f0b2-6f1c-4a7e-8c3d-123456789abd';
const ok = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe('presentationTitleSchema', () => {
  it.each([
    ['surrounding whitespace', '  Quiz  ', 'Quiz'],
    ['1 code point', 'a', 'a'],
    ['120 code points', 'x'.repeat(120), 'x'.repeat(120)],
    ['120 emoji (240 UTF-16 units)', '😀'.repeat(120), '😀'.repeat(120)],
  ])('accepts %s', (_name, input, expected) => {
    expect(presentationTitleSchema.parse(input)).toBe(expected);
  });

  it.each([
    ['an empty string', ''],
    ['only spaces', '   '],
    ['121 code points', 'x'.repeat(121)],
    ['121 emoji', '😀'.repeat(121)],
    ['a control character', 'A\u0007B'],
    ['a newline', 'A\nB'],
    ['a number', 1],
  ])('refuses %s', (_name, input) => {
    expect(ok(presentationTitleSchema, input)).toBe(false);
  });
});

describe('createPresentationRequest', () => {
  it('accepts an empty body', () => {
    expect(createPresentationRequest.parse({})).toEqual({});
  });

  it('trims the title', () => {
    expect(createPresentationRequest.parse({ title: ' Hi ' })).toEqual({ title: 'Hi' });
  });

  it.each([
    ['an unknown key', { x: 1 }],
    ['a blank title', { title: '  ' }],
    ['a wrong type', { title: 5 }],
  ])('refuses %s', (_name, body) => {
    expect(ok(createPresentationRequest, body)).toBe(false);
  });
});

describe('renamePresentationRequest', () => {
  it('accepts a title', () => {
    expect(renamePresentationRequest.parse({ title: 'New' })).toEqual({ title: 'New' });
  });

  it.each([
    ['an empty body', {}],
    ['a blank title', { title: ' ' }],
    ['an unknown key', { title: 'a', x: 1 }],
    ['121 code points', { title: 'x'.repeat(121) }],
  ])('refuses %s', (_name, body) => {
    expect(ok(renamePresentationRequest, body)).toBe(false);
  });
});

describe('listPresentationsQuery', () => {
  it('applies the defaults', () => {
    expect(listPresentationsQuery.parse({})).toEqual({ archived: false, sort: 'updated' });
  });

  it('treats a blank q as absent', () => {
    const parsed = listPresentationsQuery.parse({ q: '   ' });
    expect(parsed.q).toBeUndefined();
    expect(parsed).toMatchObject({ archived: false, sort: 'updated' });
  });

  it('trims q and parses the other parameters', () => {
    expect(
      listPresentationsQuery.parse({ archived: 'true', q: ' ab ', sort: 'title', cursor: 'c' }),
    ).toEqual({ archived: true, q: 'ab', sort: 'title', cursor: 'c' });
  });

  it('parses archived false and the created and title sorts', () => {
    expect(listPresentationsQuery.parse({ archived: 'false' }).archived).toBe(false);
    expect(listPresentationsQuery.parse({ sort: 'created' }).sort).toBe('created');
    expect(listPresentationsQuery.parse({ sort: 'title' }).sort).toBe('title');
  });

  it('accepts q of 120 emoji and a cursor of 200 characters', () => {
    expect(ok(listPresentationsQuery, { q: '😀'.repeat(120), cursor: 'c'.repeat(200) })).toBe(true);
  });

  it.each([
    ['archived yes', { archived: 'yes' }],
    ['sort name', { sort: 'name' }],
    ['q of 121 code points', { q: 'x'.repeat(121) }],
    ['a cursor of 201 characters', { cursor: 'c'.repeat(201) }],
    ['an unknown parameter', { page: '2' }],
  ])('refuses %s', (_name, query) => {
    expect(ok(listPresentationsQuery, query)).toBe(false);
  });
});

describe('addSlideRequest', () => {
  it.each([
    ['position 99', { type: 'content', position: 99 }],
    ['position 0', { type: 'content', position: 0 }],
    ['no position', { type: 'content' }],
    ['a type of 50 characters', { type: 't'.repeat(50) }],
  ])('accepts %s', (_name, body) => {
    expect(ok(addSlideRequest, body)).toBe(true);
  });

  it.each([
    ['position 100', { type: 'content', position: 100 }],
    ['position -1', { type: 'content', position: -1 }],
    ['a fractional position', { type: 'content', position: 1.5 }],
    ['an empty type', { type: '' }],
    ['a type of 51 characters', { type: 't'.repeat(51) }],
    ['a missing type', {}],
    ['an unknown key', { type: 'content', x: 1 }],
  ])('refuses %s', (_name, body) => {
    expect(ok(addSlideRequest, body)).toBe(false);
  });
});

describe('updateSlideRequest', () => {
  it.each([
    ['notes of 2,000 code points', { notes: 'n'.repeat(2000) }],
    ['notes of 2,000 emoji', { notes: '😀'.repeat(2000) }],
    ['a null imageId', { imageId: null }],
    ['a uuid imageId', { imageId: ID_A }],
    ['imageAlt of 250 code points', { imageAlt: 'a'.repeat(250) }],
    ['an empty imageAlt', { imageAlt: '' }],
    ['imageDecorative', { imageDecorative: true }],
    ['any JSON config', { config: { title: 'x' } }],
    ['a null config (refused later by parseDraft)', { config: null }],
  ])('accepts %s', (_name, body) => {
    expect(ok(updateSlideRequest, body)).toBe(true);
  });

  it.each([
    ['an empty body', {}],
    ['notes of 2,001 code points', { notes: 'n'.repeat(2001) }],
    ['an imageId that is not a uuid', { imageId: 'not-a-uuid' }],
    ['imageAlt of 251 code points', { imageAlt: 'a'.repeat(251) }],
    ['an imageAlt with a control character', { imageAlt: 'a\u0007b' }],
    ['a string imageDecorative', { imageDecorative: 'true' }],
    ['a numeric notes', { notes: 1 }],
    ['an unknown key', { notes: 'a', x: 1 }],
  ])('refuses %s', (_name, body) => {
    expect(ok(updateSlideRequest, body)).toBe(false);
  });

  it('cleans notes like content text and keeps whitespace', () => {
    expect(updateSlideRequest.parse({ notes: ' a\r\nb\u0000 ' })).toEqual({ notes: ' a\nb ' });
  });

  it('counts note length after cleaning', () => {
    expect(ok(updateSlideRequest, { notes: `${'n'.repeat(2000)}\u0000\u0000` })).toBe(true);
  });

  it('trims imageAlt', () => {
    expect(updateSlideRequest.parse({ imageAlt: '  Team  ' })).toEqual({ imageAlt: 'Team' });
  });
});

describe('reorderSlidesRequest', () => {
  const uuid = (n: number) => `0193f0b2-6f1c-4a7e-8c3d-${String(n).padStart(12, '0')}`;

  it.each([
    ['one id', [ID_A]],
    ['100 ids', Array.from({ length: 100 }, (_, n) => uuid(n))],
  ])('accepts %s', (_name, slideIds) => {
    expect(ok(reorderSlidesRequest, { slideIds })).toBe(true);
  });

  it.each([
    ['no ids', []],
    ['101 ids', Array.from({ length: 101 }, (_, n) => uuid(n))],
    ['a repeated id', [ID_A, ID_A]],
    ['a repeated id in another case', [ID_A, ID_A.toUpperCase()]],
    ['a non-uuid id', [ID_A, 'x']],
  ])('refuses %s', (_name, slideIds) => {
    expect(ok(reorderSlidesRequest, { slideIds })).toBe(false);
  });

  it('refuses an unknown key', () => {
    expect(ok(reorderSlidesRequest, { slideIds: [ID_A, ID_B], x: 1 })).toBe(false);
  });
});

describe('copyPresentationRequest', () => {
  it('accepts a workspace uuid', () => {
    expect(ok(copyPresentationRequest, { targetWorkspaceId: ID_A })).toBe(true);
  });

  it.each([
    ['a non-uuid', { targetWorkspaceId: 'x' }],
    ['a missing id', {}],
    ['an unknown key', { targetWorkspaceId: ID_A, x: 1 }],
  ])('refuses %s', (_name, body) => {
    expect(ok(copyPresentationRequest, body)).toBe(false);
  });
});
