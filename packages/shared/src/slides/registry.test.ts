import { describe, expect, it, vi } from 'vitest';
import { z, ZodError } from 'zod';
import * as shared from '@synapse/shared';
import {
  createSlideRegistry,
  defineSlideType,
  UnknownSlideTypeError,
  type AnySlideTypeDefinition,
} from './registry.js';

const fixtureDraft = z.strictObject({ label: z.string().max(5).default('') });
const fixtureReady = fixtureDraft.refine((value) => value.label !== '', {
  path: ['label'],
  message: 'label_required',
});

function fixtureDefinition(
  overrides: Partial<AnySlideTypeDefinition> = {},
): AnySlideTypeDefinition {
  return defineSlideType({
    type: 'fixture',
    configVersion: 1,
    draftConfig: fixtureDraft,
    config: fixtureReady,
    defaultConfig: () => ({ label: '' }),
    response: z.object({ choice: z.number().int() }),
    ...overrides,
  });
}

const fixture = fixtureDefinition();

describe('createSlideRegistry', () => {
  it('returns an empty registry for an empty list', () => {
    expect(createSlideRegistry([]).types()).toEqual([]);
  });

  it('lists types in registration order and looks them up', () => {
    const second = fixtureDefinition({ type: 'a-type' });
    const registry = createSlideRegistry([fixture, second]);
    expect(registry.types()).toEqual(['fixture', 'a-type']);
    expect(registry.get('fixture')).toBe(fixture);
  });

  it('returns undefined for an unknown type', () => {
    expect(createSlideRegistry([fixture]).get('unknown')).toBeUndefined();
  });

  it('has no parseConfig member', () => {
    expect('parseConfig' in createSlideRegistry([fixture])).toBe(false);
  });

  it('throws an error naming a duplicate type', () => {
    expect(() => createSlideRegistry([fixture, fixtureDefinition()])).toThrow(/fixture/);
  });

  it.each([0, -1, 1.5, Number.NaN])('throws naming the type for configVersion %s', (version) => {
    expect(() => createSlideRegistry([fixtureDefinition({ configVersion: version })])).toThrow(
      /fixture/,
    );
  });

  it('throws naming the type when defaultConfig fails its own draft schema', () => {
    const bad = fixtureDefinition({ defaultConfig: () => ({ label: 'far too long' }) });
    expect(() => createSlideRegistry([bad])).toThrow(/fixture/);
  });
});

describe('parseDraft', () => {
  const registry = createSlideRegistry([fixture]);

  it('returns ready with no issues for a complete config', () => {
    expect(registry.parseDraft('fixture', 1, { label: 'a' })).toEqual({
      config: { label: 'a' },
      configVersion: 1,
      ready: true,
      issues: [],
    });
  });

  it('returns not ready with a coded issue for an incomplete draft', () => {
    expect(registry.parseDraft('fixture', 1, {})).toEqual({
      config: { label: '' },
      configVersion: 1,
      ready: false,
      issues: [{ path: 'label', code: 'label_required' }],
    });
  });

  it('uses the Zod issue code, never its message, for a non-custom issue', () => {
    const typed = fixtureDefinition({
      type: 'typed',
      draftConfig: z.looseObject({}),
      config: z.strictObject({ secret: z.string() }),
      defaultConfig: () => ({}),
    });
    const result = createSlideRegistry([typed]).parseDraft('typed', 1, { secret: 42 });
    expect(result.issues).toEqual([{ path: 'secret', code: 'invalid_type' }]);
  });

  it('holds only path and code in each issue and none of the config text', () => {
    const result = registry.parseDraft('fixture', 1, {});
    expect(Object.keys(result.issues[0] ?? {}).sort()).toEqual(['code', 'path']);
    const typed = fixtureDefinition({
      type: 'typed',
      draftConfig: z.looseObject({}),
      config: z.strictObject({ secret: z.string().max(3) }),
      defaultConfig: () => ({}),
    });
    const leaked = createSlideRegistry([typed]).parseDraft('typed', 1, {
      secret: 'hunter2hunter2',
    });
    expect(JSON.stringify(leaked.issues)).not.toContain('hunter2');
  });

  it('joins nested paths with dots', () => {
    const nested = fixtureDefinition({
      type: 'nested',
      draftConfig: z.looseObject({}),
      config: z.object({ options: z.array(z.object({ text: z.string() })) }),
      defaultConfig: () => ({}),
    });
    const result = createSlideRegistry([nested]).parseDraft('nested', 1, {
      options: [{ text: 1 }],
    });
    expect(result.issues).toEqual([{ path: 'options.0.text', code: 'invalid_type' }]);
  });

  it('throws UnknownSlideTypeError naming an unknown type', () => {
    const attempt = () => registry.parseDraft('missing-type', 1, {});
    expect(attempt).toThrow(UnknownSlideTypeError);
    expect(attempt).toThrow(/missing-type/);
  });

  it.each([
    ['a wrong type', { label: 1 }, 'label'],
    ['over the maximum', { label: 'too long' }, 'label'],
  ])('throws a ZodError naming the field for %s', (_name, config, field) => {
    try {
      registry.parseDraft('fixture', 1, config);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ZodError);
      expect((error as ZodError).issues[0]?.path).toEqual([field]);
    }
  });

  it.each([
    ['an unknown key', { label: 'x', z: 1 }],
    ['null', null],
  ])('throws a ZodError for %s', (_name, config) => {
    expect(() => registry.parseDraft('fixture', 1, config)).toThrow(ZodError);
  });
});

describe('parseDraft migration', () => {
  const migrateConfig = vi.fn((_from: number, config: unknown) => {
    const old = config as { name: string };
    return { label: old.name };
  });
  const v2 = fixtureDefinition({ configVersion: 2, migrateConfig });
  const registry = createSlideRegistry([v2]);

  it('migrates an older config once and reports the current version', () => {
    migrateConfig.mockClear();
    const old = { name: 'abc' };
    const result = registry.parseDraft('fixture', 1, old);
    expect(migrateConfig).toHaveBeenCalledTimes(1);
    expect(migrateConfig).toHaveBeenCalledWith(1, old);
    expect(result).toMatchObject({ config: { label: 'abc' }, configVersion: 2, ready: true });
  });

  it('does not migrate a config at the current version', () => {
    migrateConfig.mockClear();
    registry.parseDraft('fixture', 2, { label: 'a' });
    expect(migrateConfig).not.toHaveBeenCalled();
  });

  it('throws naming the type and versions for a future version', () => {
    expect(() => registry.parseDraft('fixture', 3, {})).toThrow(/fixture.*3.*2/);
  });

  it('throws naming the type and versions for an older version without migrateConfig', () => {
    const noMigration = createSlideRegistry([fixtureDefinition({ configVersion: 2 })]);
    expect(() => noMigration.parseDraft('fixture', 1, {})).toThrow(/fixture.*1.*2/);
  });

  it.each([0, 1.5])('throws for the unusable version %s', (version) => {
    expect(() => registry.parseDraft('fixture', version, {})).toThrow(/fixture/);
  });

  it('throws a ZodError when the migration result fails the draft schema', () => {
    const bad = fixtureDefinition({ configVersion: 2, migrateConfig: () => ({ label: 5 }) });
    expect(() => createSlideRegistry([bad]).parseDraft('fixture', 1, {})).toThrow(ZodError);
  });
});

describe('parseResponse', () => {
  const noResponse = fixtureDefinition({ type: 'quiet', response: null });
  const registry = createSlideRegistry([fixture, noResponse]);

  it('returns the parsed value', () => {
    expect(registry.parseResponse('fixture', { choice: 2 })).toEqual({ choice: 2 });
  });

  it.each([{ choice: 'one' }, null, undefined])('throws a ZodError for %j', (value) => {
    expect(() => registry.parseResponse('fixture', value)).toThrow(ZodError);
  });

  it('throws naming a type without responses', () => {
    expect(() => registry.parseResponse('quiet', {})).toThrow(/quiet/);
  });

  it('throws naming an unknown type', () => {
    expect(() => registry.parseResponse('missing-type', { choice: 1 })).toThrow(/missing-type/);
  });
});

describe('UnknownSlideTypeError', () => {
  it('names the type', () => {
    const error = new UnknownSlideTypeError('x-type');
    expect(error.slideType).toBe('x-type');
    expect(error.name).toBe('UnknownSlideTypeError');
    expect(error).toBeInstanceOf(Error);
  });
});

describe('package entry', () => {
  it('exports the contract by package name', () => {
    expect(shared.ApiError).toBeDefined();
    expect(shared.ApiErrorCode).toBeDefined();
    expect(shared.ApiErrorDetail).toBeDefined();
    expect(shared.HealthResponse).toBeDefined();
    expect(shared.defineSlideType).toBeTypeOf('function');
    expect(shared.createSlideRegistry).toBeTypeOf('function');
    expect(new shared.UnknownSlideTypeError('x')).toBeInstanceOf(Error);
    expect(shared.content.type).toBe('content');
    expect(shared.slideTypeDefinitions).toEqual([shared.content, shared.quiz, shared.poll]);
    expect(shared.ConfigIssue).toBeDefined();
    expect(shared.imageUrl).toBeTypeOf('function');
  });

  it.each([
    'presentationTitleSchema',
    'createPresentationRequest',
    'renamePresentationRequest',
    'listPresentationsQuery',
    'addSlideRequest',
    'updateSlideRequest',
    'reorderSlidesRequest',
    'copyPresentationRequest',
    'presentationSummary',
    'slide',
    'presentationDetail',
    'presentationListResponse',
    'presentationDetailResponse',
    'presentationSummaryResponse',
    'slideMutationResponse',
    'versionResponse',
    'copyPresentationResponse',
    'imageUploadResponse',
    'versionConflictMeta',
  ])('exports the schema %s', (name) => {
    expect((shared as Record<string, unknown>)[name]).toBeInstanceOf(z.ZodType);
  });

  it('exports the limit constants with their values', () => {
    expect({
      PRESENTATION_TITLE_MAX_LENGTH: shared.PRESENTATION_TITLE_MAX_LENGTH,
      CONTENT_TITLE_MAX_LENGTH: shared.CONTENT_TITLE_MAX_LENGTH,
      CONTENT_BODY_MAX_LENGTH: shared.CONTENT_BODY_MAX_LENGTH,
      SLIDE_NOTES_MAX_LENGTH: shared.SLIDE_NOTES_MAX_LENGTH,
      IMAGE_ALT_MAX_LENGTH: shared.IMAGE_ALT_MAX_LENGTH,
      MAX_SLIDES_PER_PRESENTATION: shared.MAX_SLIDES_PER_PRESENTATION,
      MAX_PRESENTATIONS_PER_WORKSPACE: shared.MAX_PRESENTATIONS_PER_WORKSPACE,
      LIBRARY_PAGE_SIZE: shared.LIBRARY_PAGE_SIZE,
      IMAGE_MAX_BYTES: shared.IMAGE_MAX_BYTES,
      WORKSPACE_IMAGE_QUOTA_BYTES: shared.WORKSPACE_IMAGE_QUOTA_BYTES,
      IMAGE_MAX_DIMENSION: shared.IMAGE_MAX_DIMENSION,
    }).toEqual({
      PRESENTATION_TITLE_MAX_LENGTH: 120,
      CONTENT_TITLE_MAX_LENGTH: 150,
      CONTENT_BODY_MAX_LENGTH: 1000,
      SLIDE_NOTES_MAX_LENGTH: 2000,
      IMAGE_ALT_MAX_LENGTH: 250,
      MAX_SLIDES_PER_PRESENTATION: 100,
      MAX_PRESENTATIONS_PER_WORKSPACE: 1000,
      LIBRARY_PAGE_SIZE: 50,
      IMAGE_MAX_BYTES: 5_242_880,
      WORKSPACE_IMAGE_QUOTA_BYTES: 209_715_200,
      IMAGE_MAX_DIMENSION: 1920,
    });
    expect(shared.ACCEPTED_IMAGE_TYPES).toEqual(['image/jpeg', 'image/png', 'image/webp']);
  });
});
