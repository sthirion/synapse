import { content } from './content.js';
import type { AnySlideTypeDefinition } from './registry.js';

/** The built-in slide types, in registration order. */
export const slideTypeDefinitions: readonly AnySlideTypeDefinition[] = [content];
