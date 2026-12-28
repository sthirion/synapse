import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { content } from './content.js';
import { slideTypeDefinitions } from './definitions.js';
import { poll } from './poll.js';
import { quiz } from './quiz.js';
import { createSlideRegistry } from './registry.js';

const registry = createSlideRegistry([content]);
const parse = (config: unknown) => registry.parseDraft('content', 1, config);
const NOT_READY = [{ path: 'title', code: 'title_or_body_required' }];

function failingPaths(config: unknown): unknown[] {
  try {
    parse(config);
  } catch (error) {
    return (error as ZodError).issues.map((issue) => issue.path[0]);
  }
  return [];
}

describe('content definition', () => {
  it('has the documented identity', () => {
    expect(content.type).toBe('content');
    expect(content.configVersion).toBe(1);
    expect(content.response).toBeNull();
    expect(content.defaultConfig()).toEqual({ title: '', body: '' });
  });

  it('is the first built-in slide type, followed by quiz and poll', () => {
    expect(slideTypeDefinitions).toEqual([content, quiz, poll]);
  });
});

describe('content readiness', () => {
  it.each([
    ['empty strings', { title: '', body: '' }],
    ['an empty object', {}],
    ['spaces and line breaks only', { title: '  \n ', body: ' \r\n  ' }],
  ])('is a draft, not ready, for %s', (_name, config) => {
    const result = parse(config);
    expect(result.ready).toBe(false);
    expect(result.issues).toEqual(NOT_READY);
  });

  it.each([
    ['a title only', { title: 'Hi', body: '' }, { title: 'Hi', body: '' }],
    ['a body only', { title: '', body: 'Text' }, { title: '', body: 'Text' }],
  ])('is ready with %s', (_name, config, expected) => {
    expect(parse(config)).toEqual({
      config: expected,
      configVersion: 1,
      ready: true,
      issues: [],
    });
  });

  it('defaults the empty fields of an empty object to empty strings', () => {
    expect(parse({}).config).toEqual({ title: '', body: '' });
  });
});

describe('content limits', () => {
  it('accepts a 150 code point title and a 1,000 code point body', () => {
    const result = parse({ title: 'a'.repeat(150), body: 'b'.repeat(1000) });
    expect(result.ready).toBe(true);
    expect(result.config).toEqual({ title: 'a'.repeat(150), body: 'b'.repeat(1000) });
  });

  it('accepts a title of 150 emoji', () => {
    const result = parse({ title: '😀'.repeat(150) });
    expect(result.ready).toBe(true);
    expect(result.config).toEqual({ title: '😀'.repeat(150), body: '' });
  });

  it('refuses a title of 151 code points, naming title', () => {
    expect(failingPaths({ title: 'a'.repeat(151) })).toEqual(['title']);
  });

  it('refuses a body of 1,001 code points, naming body', () => {
    expect(failingPaths({ body: 'b'.repeat(1001) })).toEqual(['body']);
  });

  it('refuses a title of 151 emoji', () => {
    expect(failingPaths({ title: '😀'.repeat(151) })).toEqual(['title']);
  });

  it.each([
    ['a non-string title', { title: 1 }],
    ['a null body', { body: null }],
    ['an unknown key', { title: '', body: '', x: 1 }],
    ['null', null],
  ])('refuses %s', (_name, config) => {
    expect(() => parse(config)).toThrow(ZodError);
  });
});

describe('content text cleaning', () => {
  it('removes control characters and normalises line breaks', () => {
    const result = parse({ title: 'A\u0000B\u0007\tC', body: 'a\r\nb\rc\nd' });
    expect(result.config).toEqual({ title: 'ABC', body: 'a\nb\nc\nd' });
  });

  it('counts the length after cleaning', () => {
    const result = parse({ title: `${'a'.repeat(150)}${'\u0000'.repeat(10)}` });
    expect(result.config).toEqual({ title: 'a'.repeat(150), body: '' });
  });

  it('counts a CRLF as one character', () => {
    expect(parse({ body: `${'a\r\n'.repeat(500)}` }).ready).toBe(true);
  });

  it('keeps surrounding spaces as typed', () => {
    const result = parse({ title: '  Hi  ' });
    expect(result.config).toEqual({ title: '  Hi  ', body: '' });
    expect(result.ready).toBe(true);
  });
});
