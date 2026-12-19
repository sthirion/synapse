import type { z } from 'zod';

export interface SlideTypeDefinition<
  TType extends string,
  TConfig extends z.ZodTypeAny,
  TResponse extends z.ZodTypeAny,
> {
  /** Unique slide type name, for example 'quiz-choice'. */
  type: TType;
  /** Bumped when the config schema changes shape. */
  configVersion: number;
  /** Schema for slides.config. */
  config: TConfig;
  /** Schema for responses.payload. */
  response: TResponse;
}

type AnySlideTypeDefinition = SlideTypeDefinition<string, z.ZodTypeAny, z.ZodTypeAny>;

export function defineSlideType<T extends string, C extends z.ZodTypeAny, R extends z.ZodTypeAny>(
  definition: SlideTypeDefinition<T, C, R>,
): SlideTypeDefinition<T, C, R> {
  return definition;
}

export interface SlideRegistry {
  types(): string[];
  get(type: string): AnySlideTypeDefinition | undefined;
  /** Throws on an unknown type or an invalid config. */
  parseConfig(type: string, config: unknown): unknown;
  /** Throws on an unknown type or an invalid payload. */
  parseResponse(type: string, payload: unknown): unknown;
}

export function createSlideRegistry(definitions: AnySlideTypeDefinition[]): SlideRegistry {
  const byType = new Map<string, AnySlideTypeDefinition>();
  for (const definition of definitions) {
    if (byType.has(definition.type)) {
      throw new Error(`Duplicate slide type: ${definition.type}`);
    }
    byType.set(definition.type, definition);
  }

  const requireDefinition = (type: string): AnySlideTypeDefinition => {
    const definition = byType.get(type);
    if (!definition) {
      throw new Error(`Unknown slide type: ${type}`);
    }
    return definition;
  };

  return {
    types: () => [...byType.keys()],
    get: (type) => byType.get(type),
    parseConfig: (type, config) => requireDefinition(type).config.parse(config),
    parseResponse: (type, payload) => requireDefinition(type).response.parse(payload),
  };
}
