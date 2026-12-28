import { UnknownSlideTypeError } from '@synapse/shared';
import { describe, expect, it } from 'vitest';
import { slideRegistry } from './registry.js';

describe('slideRegistry', () => {
  it('holds the content, quiz and poll types', () => {
    expect(slideRegistry.types()).toEqual(['content', 'quiz', 'poll']);
  });

  it('parses a content draft', () => {
    expect(slideRegistry.parseDraft('content', 1, { title: 'Hi' })).toEqual({
      config: { title: 'Hi', body: '' },
      configVersion: 1,
      ready: true,
      issues: [],
    });
  });

  it('refuses a type that is not built in', () => {
    expect(() => slideRegistry.parseDraft('quiz-choice', 1, {})).toThrow(UnknownSlideTypeError);
  });
});
