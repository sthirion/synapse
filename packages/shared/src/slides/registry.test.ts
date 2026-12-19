import { describe, expect, it } from 'vitest';
import { z, ZodError } from 'zod';
import * as shared from '@synapse/shared';
import { createSlideRegistry, defineSlideType } from './registry.js';

const fixture = defineSlideType({
  type: 'fixture',
  configVersion: 1,
  config: z.object({ label: z.string(), size: z.number().int().default(1) }),
  response: z.object({ choice: z.number().int() }),
});

describe('createSlideRegistry', () => {
  it('returns an empty registry for an empty list', () => {
    expect(createSlideRegistry([]).types()).toEqual([]);
  });

  it('lists and looks up registered types', () => {
    const registry = createSlideRegistry([fixture]);
    expect(registry.types()).toEqual(['fixture']);
    expect(registry.get('fixture')).toBe(fixture);
  });

  it('returns undefined for an unknown type', () => {
    expect(createSlideRegistry([fixture]).get('unknown')).toBeUndefined();
  });

  it('throws an error naming a duplicate type', () => {
    const other = defineSlideType({
      type: 'fixture',
      configVersion: 2,
      config: z.object({ other: z.boolean() }),
      response: z.object({ other: z.string() }),
    });
    expect(() => createSlideRegistry([fixture, other])).toThrow(/fixture/);
  });

  it('keeps several types apart, each parsed by its own schema', () => {
    const second = defineSlideType({
      type: 'second',
      configVersion: 1,
      config: z.object({ title: z.string() }),
      response: z.object({ text: z.string() }),
    });
    const registry = createSlideRegistry([fixture, second]);
    expect(registry.types()).toEqual(['fixture', 'second']);
    expect(registry.parseResponse('second', { text: 'hi' })).toEqual({ text: 'hi' });
    expect(() => registry.parseResponse('second', { choice: 1 })).toThrow(ZodError);
    expect(registry.parseConfig('fixture', { label: 'a' })).toEqual({ label: 'a', size: 1 });
  });
});

describe('parseConfig', () => {
  const registry = createSlideRegistry([fixture]);

  it('returns the parsed value with defaults applied', () => {
    expect(registry.parseConfig('fixture', { label: 'a' })).toEqual({ label: 'a', size: 1 });
  });

  it('throws a ZodError for invalid data', () => {
    expect(() => registry.parseConfig('fixture', { label: 1 })).toThrow(ZodError);
  });

  it.each([null, undefined])('throws for %s', (value) => {
    expect(() => registry.parseConfig('fixture', value)).toThrow(ZodError);
  });

  it('throws an error naming an unknown type', () => {
    expect(() => registry.parseConfig('missing-type', { label: 'a' })).toThrow(/missing-type/);
  });
});

describe('parseResponse', () => {
  const registry = createSlideRegistry([fixture]);

  it('returns the parsed value', () => {
    expect(registry.parseResponse('fixture', { choice: 2 })).toEqual({ choice: 2 });
  });

  it.each([{ choice: 'one' }, null, undefined])('throws for %j', (value) => {
    expect(() => registry.parseResponse('fixture', value)).toThrow(ZodError);
  });

  it('throws an error naming an unknown type', () => {
    expect(() => registry.parseResponse('missing-type', { choice: 1 })).toThrow(/missing-type/);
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
  });
});
