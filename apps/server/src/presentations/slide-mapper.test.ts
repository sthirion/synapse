import {
  createSlideRegistry,
  defineSlideType,
  imageUrl,
  slideTypeDefinitions,
} from '@synapse/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { slideRegistry } from '../slides/registry.js';
import type { SlideDbRow } from './presentation-repository.js';
import { IMAGE_ALT_ISSUE, toSlide } from './slide-mapper.js';

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const IMAGE_ID = '22222222-2222-4222-8222-222222222222';

function row(overrides: Partial<SlideDbRow> = {}): SlideDbRow {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    position: 2,
    type: 'content',
    config: { title: 'Hello', body: '' },
    configVersion: 1,
    notes: 'say hi',
    imageId: null,
    imageAlt: '',
    imageDecorative: false,
    imageWidth: null,
    imageHeight: null,
    ...overrides,
  };
}

const withImage = (overrides: Partial<SlideDbRow> = {}) =>
  row({ imageId: IMAGE_ID, imageWidth: 640, imageHeight: 480, ...overrides });

describe('toSlide', () => {
  it('maps a ready slide without an image', () => {
    expect(toSlide(row(), WORKSPACE_ID, slideRegistry)).toEqual({
      id: '33333333-3333-4333-8333-333333333333',
      position: 2,
      type: 'content',
      configVersion: 1,
      config: { title: 'Hello', body: '' },
      ready: true,
      issues: [],
      notes: 'say hi',
      image: null,
    });
  });

  it('reports an empty content slide as not ready with its issue', () => {
    const slide = toSlide(row({ config: { title: '', body: '' } }), WORKSPACE_ID, slideRegistry);

    expect(slide.ready).toBe(false);
    expect(slide.issues).toEqual([{ path: 'title', code: 'title_or_body_required' }]);
  });

  it('maps an image with its url, size, alt and decorative flag', () => {
    const slide = toSlide(withImage({ imageAlt: 'A cat' }), WORKSPACE_ID, slideRegistry);

    expect(slide.image).toEqual({
      id: IMAGE_ID,
      url: imageUrl(WORKSPACE_ID, IMAGE_ID),
      width: 640,
      height: 480,
      alt: 'A cat',
      decorative: false,
    });
    expect(slide.ready).toBe(true);
  });

  it('makes a slide with an undescribed, non-decorative image not ready, after the type issues', () => {
    const slide = toSlide(
      withImage({ imageAlt: '   ', config: { title: '', body: '' } }),
      WORKSPACE_ID,
      slideRegistry,
    );

    expect(slide.ready).toBe(false);
    expect(slide.issues).toEqual([
      { path: 'title', code: 'title_or_body_required' },
      IMAGE_ALT_ISSUE,
    ]);
  });

  it('adds only the image alt issue when the rest of the slide is ready', () => {
    const slide = toSlide(withImage(), WORKSPACE_ID, slideRegistry);

    expect(slide.issues).toEqual([{ path: 'imageAlt', code: 'image_alt_required' }]);
    expect(slide.ready).toBe(false);
  });

  it('keeps a decorative image with empty alt text ready', () => {
    const slide = toSlide(withImage({ imageDecorative: true }), WORKSPACE_ID, slideRegistry);

    expect(slide.ready).toBe(true);
    expect(slide.issues).toEqual([]);
    expect(slide.image?.decorative).toBe(true);
  });

  it('maps to no image, and no alt issue, when the image row is missing', () => {
    const slide = toSlide(row({ imageId: IMAGE_ID }), WORKSPACE_ID, slideRegistry);

    expect(slide.image).toBeNull();
    expect(slide.ready).toBe(true);
    expect(slide.issues).toEqual([]);
  });

  it('migrates an older config in the result', () => {
    const [content] = slideTypeDefinitions;
    if (!content) throw new Error('no slide types');
    const registry = createSlideRegistry([
      defineSlideType({
        ...content,
        configVersion: 2,
        draftConfig: z.object({ heading: z.string() }),
        config: z.object({ heading: z.string().min(1) }),
        defaultConfig: () => ({ heading: '' }),
        migrateConfig: (_from, config) => ({ heading: (config as { title: string }).title }),
      }),
    ]);

    const slide = toSlide(
      row({ config: { title: 'Old' }, configVersion: 1 }),
      WORKSPACE_ID,
      registry,
    );

    expect(slide.configVersion).toBe(2);
    expect(slide.config).toEqual({ heading: 'Old' });
  });

  it('throws for a stored config the registry rejects', () => {
    expect(() => toSlide(row({ type: 'nope' }), WORKSPACE_ID, slideRegistry)).toThrow();
  });
});
