import { content } from './content.js';
import { poll } from './poll.js';
import { quiz } from './quiz.js';
import type { AnySlideTypeDefinition } from './registry.js';

/** The built-in slide types, in registration order. */
export const slideTypeDefinitions: readonly AnySlideTypeDefinition[] = [content, quiz, poll];
