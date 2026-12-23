import { describe, expect, it } from 'vitest';
import { imageUrl, imageUrlSchema } from './image-url.js';
import {
  copyPresentationResponse,
  imageUploadResponse,
  presentationDetail,
  presentationDetailResponse,
  presentationListResponse,
  presentationSummary,
  presentationSummaryResponse,
  slide,
  slideMutationResponse,
  versionConflictMeta,
  versionResponse,
} from './responses.js';

const PRESENTATION_ID = 'b2c0a1d4-6f1c-4a7e-8c3d-123456789abc';
const USER_ID = '0193f0b2-6f1c-4a7e-8c3d-123456789abc';
const SLIDE_ID = '5e1a0b2c-6f1c-4a7e-8c3d-123456789abc';
const IMAGE_ID = '9f3d0b2c-6f1c-4a7e-8c3d-123456789abc';
const WORKSPACE_ID = '7a1b0b2c-6f1c-4a7e-8c3d-123456789abc';
const ISO = '2026-12-19T10:42:00.000Z';

const summaryExample = () => ({
  id: PRESENTATION_ID,
  title: 'Onboarding quiz',
  slideCount: 12,
  version: 42,
  createdAt: '2026-12-19T10:00:00.000Z',
  updatedAt: ISO,
  updatedBy: { id: USER_ID, displayName: 'Ada' },
  archivedAt: null,
});

const slideExample = () => ({
  id: SLIDE_ID,
  position: 0,
  type: 'content',
  configVersion: 1,
  config: { title: 'Welcome', body: '' },
  ready: true,
  issues: [],
  notes: 'Say hello',
  image: {
    id: IMAGE_ID,
    url: imageUrl(WORKSPACE_ID, IMAGE_ID),
    width: 1920,
    height: 1080,
    alt: 'Team photo',
    decorative: false,
  },
});

const parses = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe('imageUrl', () => {
  it('builds the same-origin image path', () => {
    expect(imageUrl(WORKSPACE_ID, IMAGE_ID)).toBe(
      `/api/workspaces/${WORKSPACE_ID}/images/${IMAGE_ID}`,
    );
  });
});

describe('imageUrlSchema', () => {
  it('accepts the helper output', () => {
    expect(parses(imageUrlSchema, imageUrl(WORKSPACE_ID, IMAGE_ID))).toBe(true);
  });

  it.each([
    ['an absolute URL', `https://evil.example/api/workspaces/${WORKSPACE_ID}/images/${IMAGE_ID}`],
    ['another path', `/api/workspaces/${WORKSPACE_ID}/files/${IMAGE_ID}`],
    ['a non-uuid workspace', `/api/workspaces/not-a-uuid/images/${IMAGE_ID}`],
    ['a non-uuid image', `/api/workspaces/${WORKSPACE_ID}/images/x`],
    ['a trailing path', `/api/workspaces/${WORKSPACE_ID}/images/${IMAGE_ID}/x`],
    ['a trailing newline', `/api/workspaces/${WORKSPACE_ID}/images/${IMAGE_ID}\n`],
    ['a prefix', `x/api/workspaces/${WORKSPACE_ID}/images/${IMAGE_ID}`],
    ['a query string', `/api/workspaces/${WORKSPACE_ID}/images/${IMAGE_ID}?x=1`],
  ])('refuses %s', (_name, url) => {
    expect(parses(imageUrlSchema, url)).toBe(false);
  });
});

describe('presentationSummary', () => {
  it('accepts the design example', () => {
    expect(presentationSummary.parse(summaryExample())).toEqual(summaryExample());
  });

  it('accepts a null updatedBy, an archivedAt timestamp, 0 and 100 slides', () => {
    const value = { ...summaryExample(), updatedBy: null, archivedAt: ISO, slideCount: 100 };
    expect(parses(presentationSummary, value)).toBe(true);
    expect(parses(presentationSummary, { ...value, slideCount: 0 })).toBe(true);
  });

  it.each([
    ['an extra key', { extra: 1 }],
    ['slideCount 101', { slideCount: 101 }],
    ['slideCount -1', { slideCount: -1 }],
    ['version 0', { version: 0 }],
    ['a fractional version', { version: 1.5 }],
    ['a non-uuid id', { id: 'x' }],
    ['a non-ISO timestamp', { createdAt: 'today' }],
    ['a non-ISO updatedAt', { updatedAt: 'today' }],
    ['a non-ISO archivedAt', { archivedAt: 'today' }],
    ['a wrong type title', { title: 5 }],
  ])('refuses %s', (_name, patch) => {
    expect(parses(presentationSummary, { ...summaryExample(), ...patch })).toBe(false);
  });

  it('refuses an extra key inside updatedBy', () => {
    const value = { ...summaryExample(), updatedBy: { id: USER_ID, displayName: 'A', x: 1 } };
    expect(parses(presentationSummary, value)).toBe(false);
  });
});

describe('slide', () => {
  it('accepts the design example', () => {
    expect(slide.parse(slideExample())).toEqual(slideExample());
  });

  it('accepts a null image and issues', () => {
    const value = {
      ...slideExample(),
      image: null,
      ready: false,
      issues: [{ path: 'title', code: 'title_or_body_required' }],
    };
    expect(parses(slide, value)).toBe(true);
  });

  it.each([
    ['an extra key', { extra: 1 }],
    ['position -1', { position: -1 }],
    ['an array config', { config: [] }],
    ['an issue with a message', { issues: [{ path: 'a', code: 'b', message: 'c' }] }],
    ['an absolute image url', { image: { ...slideExample().image, url: 'https://x.example/a' } }],
    ['an extra image key', { image: { ...slideExample().image, extra: 1 } }],
    ['configVersion 0', { configVersion: 0 }],
    ['image width 0', { image: { ...slideExample().image, width: 0 } }],
    ['image height 0', { image: { ...slideExample().image, height: 0 } }],
  ])('refuses %s', (_name, patch) => {
    expect(parses(slide, { ...slideExample(), ...patch })).toBe(false);
  });
});

describe('presentationDetail', () => {
  it('accepts a summary plus slides', () => {
    const value = { ...summaryExample(), slides: [slideExample()] };
    expect(presentationDetail.parse(value)).toEqual(value);
  });

  it.each([
    ['missing slides', summaryExample()],
    ['an extra key', { ...summaryExample(), slides: [], extra: 1 }],
    ['an invalid slide', { ...summaryExample(), slides: [{}] }],
  ])('refuses %s', (_name, value) => {
    expect(parses(presentationDetail, value)).toBe(false);
  });
});

describe('response envelopes', () => {
  const detail = { ...summaryExample(), slides: [slideExample()] };
  const cases: [string, { safeParse(value: unknown): { success: boolean } }, unknown, string][] = [
    [
      'presentationListResponse',
      presentationListResponse,
      { presentations: [summaryExample()], nextCursor: null },
      'presentations',
    ],
    [
      'presentationDetailResponse',
      presentationDetailResponse,
      { presentation: detail },
      'presentation',
    ],
    [
      'presentationSummaryResponse',
      presentationSummaryResponse,
      { presentation: summaryExample() },
      'presentation',
    ],
    [
      'slideMutationResponse',
      slideMutationResponse,
      { slide: slideExample(), version: 3 },
      'version',
    ],
    ['versionResponse', versionResponse, { version: 3 }, 'version'],
    [
      'copyPresentationResponse',
      copyPresentationResponse,
      { presentation: summaryExample(), workspaceId: WORKSPACE_ID },
      'workspaceId',
    ],
    [
      'imageUploadResponse',
      imageUploadResponse,
      { image: { id: IMAGE_ID, url: imageUrl(WORKSPACE_ID, IMAGE_ID), width: 10, height: 10 } },
      'image',
    ],
  ];

  it.each(cases)('%s accepts a valid body', (_name, schema, value) => {
    expect(parses(schema, value)).toBe(true);
  });

  it.each(cases)('%s refuses an extra key', (_name, schema, value) => {
    expect(parses(schema, { ...(value as object), extra: 1 })).toBe(false);
  });

  it.each(cases)('%s refuses a wrong type', (_name, schema, value, field) => {
    expect(parses(schema, { ...(value as object), [field]: 'wrong' })).toBe(false);
  });

  it('presentationListResponse accepts a cursor string and refuses a number', () => {
    const list = { presentations: [], nextCursor: 'abc' };
    expect(parses(presentationListResponse, list)).toBe(true);
    expect(parses(presentationListResponse, { ...list, nextCursor: 5 })).toBe(false);
  });

  it('versionResponse refuses version 0', () => {
    expect(parses(versionResponse, { version: 0 })).toBe(false);
  });

  it('imageUploadResponse refuses an extra image key and an absolute url', () => {
    const image = { id: IMAGE_ID, url: imageUrl(WORKSPACE_ID, IMAGE_ID), width: 1, height: 1 };
    expect(parses(imageUploadResponse, { image: { ...image, alt: 'x' } })).toBe(false);
    expect(parses(imageUploadResponse, { image: { ...image, url: 'https://x.example/i' } })).toBe(
      false,
    );
  });

  it('copyPresentationResponse refuses a non-uuid workspaceId', () => {
    expect(
      parses(copyPresentationResponse, { presentation: summaryExample(), workspaceId: 'x' }),
    ).toBe(false);
  });
});

describe('versionConflictMeta', () => {
  it.each([
    ['a null updatedBy', { currentVersion: 1, updatedBy: null, updatedAt: ISO }],
    ['a display name', { currentVersion: 43, updatedBy: 'Ada', updatedAt: ISO }],
  ])('accepts %s', (_name, value) => {
    expect(versionConflictMeta.parse(value)).toEqual(value);
  });

  it.each([
    ['version 0', { currentVersion: 0, updatedBy: 'Ada', updatedAt: ISO }],
    ['a non-ISO date', { currentVersion: 2, updatedBy: 'Ada', updatedAt: 'today' }],
    ['an extra key', { currentVersion: 2, updatedBy: null, updatedAt: ISO, x: 1 }],
    ['a missing updatedBy', { currentVersion: 2, updatedAt: ISO }],
  ])('refuses %s', (_name, value) => {
    expect(parses(versionConflictMeta, value)).toBe(false);
  });
});
