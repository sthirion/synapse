import { describe, expect, it } from 'vitest';
import { testEditor } from '../test/testSlideType';
import { fieldValues, matchField, sameJson, topField } from './fieldPaths';

const fields = testEditor.fields ?? {};

describe('matchField', () => {
  it.each([
    ['title', 'title'],
    ['options', 'options'],
    ['options.0.text', 'options.*.text'],
    ['options.12.text', 'options.*.text'],
  ])('matches %s to %s', (path, pattern) => {
    expect(matchField(fields, path)).toBe(pattern);
  });

  it.each([
    'options.1.other',
    'options.x.text',
    'options.01.text',
    'options.-1.text',
    'options.1',
    'constructor',
    '__proto__',
    'options.__proto__.text',
    '',
  ])('matches no declared field for "%s"', (path) => {
    expect(matchField(fields, path)).toBeUndefined();
  });

  it('names the top-level field of a path', () => {
    expect(topField('options.1.text')).toBe('options');
  });
});

describe('fieldValues', () => {
  it('matches list items by id, and by position without one', () => {
    const local = { options: [{ id: 'b', text: 'B' }, { text: 'second' }] };
    const saved = { options: [{ text: 'A' }, { id: 'b', text: 'old B' }] };

    const found = fieldValues('options.*.text', local, saved);

    expect(found).toEqual([
      { path: 'options.0.text', value: 'B', saved: 'old B', item: 1 },
      { path: 'options.1.text', value: 'second', saved: 'old B', item: 2 },
    ]);
  });

  it.each([{}, { options: 'text' }, { options: null }, null])('finds nothing in %j', (config) => {
    expect(fieldValues('options.*.text', config)).toEqual([]);
  });
});

describe('sameJson', () => {
  it('ignores the order of keys but not of list items', () => {
    expect(sameJson({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
    expect(sameJson([1, 2], [2, 1])).toBe(false);
  });

  it.each([
    [{ a: 1 }, { a: 1, b: 2 }],
    [{ a: 1 }, { b: 1 }],
    [[1], { 0: 1 }],
    [null, {}],
    [0, false],
  ])('tells %j from %j', (a, b) => {
    expect(sameJson(a, b)).toBe(false);
  });
});
