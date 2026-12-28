import { slideTypeDefinitions } from '@synapse/shared';
import { describe, expect, it } from 'vitest';
import { content } from './content/contentEditor';
import type { SlideEditorModule } from './defineSlideEditor';
import { pollEditor } from './poll/pollEditor';
import { quizEditor } from './quiz/quizEditor';
import { createSlideEditorRegistry, slideEditors } from './registry';

const other: SlideEditorModule = { ...content, type: 'other' };
const definitions = [{ type: 'other' }, { type: 'content' }];

describe('createSlideEditorRegistry', () => {
  it('lists the modules in the order of the shared types and finds them by type', () => {
    const registry = createSlideEditorRegistry([content, other], definitions);

    expect(registry.list()).toEqual([other, content]);
    expect(registry.get('other')).toBe(other);
    expect(registry.get('missing')).toBeUndefined();
  });

  it.each([
    ['a duplicate module', [content, content, other], 'Duplicate slide editor: content'],
    [
      'a module of an unknown type',
      [content, other, { ...content, type: 'quiz' }],
      'Slide editor for an unknown slide type: quiz',
    ],
    ['a missing module', [content], 'No slide editor for slide type: other'],
  ])('rejects %s', (_label, modules, message) => {
    expect(() => createSlideEditorRegistry(modules, definitions)).toThrow(message);
  });

  it.each([
    ['a text without unsaved labels', { 'options.*.text': 80 }],
    [
      'labels on the title, which has its own',
      {
        title: {
          max: 80,
          unsavedLabel: 'editor.unsaved.optionText',
          deletedLabel: 'editor.unsaved.deleted.optionText',
        },
      },
    ],
  ] as const)('rejects %s', (_label, fields) => {
    const module: SlideEditorModule = { ...content, fields };

    expect(() => createSlideEditorRegistry([module], [{ type: 'content' }])).toThrow(
      'Invalid field rule of slide editor content',
    );
  });

  it('ships exactly one editor for every shared slide type', () => {
    expect(slideEditors.list().map((module) => module.type)).toEqual(
      slideTypeDefinitions.map((definition) => definition.type),
    );
    expect(slideEditors.list()).toEqual([content, quizEditor, pollEditor]);
  });
});
