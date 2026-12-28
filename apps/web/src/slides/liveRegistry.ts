import { slideTypeDefinitions, type AnySlideTypeDefinition } from '@synapse/shared';
import { contentLiveViews } from './content/contentLiveViews';
import type { SlideLiveViews } from './defineSlideLiveViews';
import { pollLiveViews } from './poll/pollLiveViews';
import { quizLiveViews } from './quiz/quizLiveViews';

export interface SlideLiveViewRegistry {
  get(type: string): SlideLiveViews | undefined;
}

export function createSlideLiveViewRegistry(
  modules: readonly SlideLiveViews[],
  definitions: readonly Pick<AnySlideTypeDefinition, 'type'>[] = slideTypeDefinitions,
): SlideLiveViewRegistry {
  const byType = new Map<string, SlideLiveViews>();
  for (const module of modules) {
    if (byType.has(module.type)) throw new Error(`Duplicate slide live views: ${module.type}`);
    if (!definitions.some((definition) => definition.type === module.type)) {
      throw new Error(`Slide live views for an unknown slide type: ${module.type}`);
    }
    byType.set(module.type, module);
  }
  for (const { type } of definitions) {
    if (!byType.has(type)) throw new Error(`No slide live views for slide type: ${type}`);
  }
  return { get: (type) => byType.get(type) };
}

export const slideLiveViews = createSlideLiveViewRegistry([
  contentLiveViews,
  quizLiveViews,
  pollLiveViews,
]);
