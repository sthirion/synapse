import { slideTypeDefinitions, type AnySlideTypeDefinition } from '@synapse/shared';
import { content } from './content/contentEditor';
import type { SlideEditorModule } from './defineSlideEditor';
import { pollEditor } from './poll/pollEditor';
import { quizEditor } from './quiz/quizEditor';

export interface SlideEditorRegistry {
  get(type: string): SlideEditorModule | undefined;
  /** In the order of the shared slide types. */
  list(): readonly SlideEditorModule[];
}

export function createSlideEditorRegistry(
  modules: readonly SlideEditorModule[],
  definitions: readonly Pick<AnySlideTypeDefinition, 'type'>[] = slideTypeDefinitions,
): SlideEditorRegistry {
  const byType = new Map<string, SlideEditorModule>();
  for (const module of modules) {
    if (byType.has(module.type)) throw new Error(`Duplicate slide editor: ${module.type}`);
    if (!definitions.some((definition) => definition.type === module.type)) {
      throw new Error(`Slide editor for an unknown slide type: ${module.type}`);
    }
    for (const [path, rule] of Object.entries(module.fields ?? {})) {
      // Unsaved `title` and `body` have built-in labels; any other text brings its own.
      if (rule !== null && (typeof rule === 'number') !== (path === 'title' || path === 'body')) {
        throw new Error(`Invalid field rule of slide editor ${module.type}: ${path}`);
      }
    }
    byType.set(module.type, module);
  }
  const ordered = definitions.map(({ type }) => {
    const module = byType.get(type);
    if (!module) throw new Error(`No slide editor for slide type: ${type}`);
    return module;
  });
  return { get: (type) => byType.get(type), list: () => ordered };
}

export const slideEditors = createSlideEditorRegistry([content, quizEditor, pollEditor]);
