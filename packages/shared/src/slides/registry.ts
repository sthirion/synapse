import type { z } from 'zod';
import type { ConfigIssue } from './config-issue.js';
import {
  resolveSlideLive,
  type ResolvedSlideLiveDefinition,
  type SlideLiveDefinition,
} from './live.js';

export interface SlideTypeDefinition<
  TType extends string,
  TDraft extends z.ZodTypeAny,
  TConfig extends z.ZodTypeAny,
  TResponse extends z.ZodTypeAny | null,
> {
  /** Unique slide type name, for example 'quiz-choice'. */
  type: TType;
  /** Positive integer, bumped when the config changes shape. */
  configVersion: number;
  /** Enforced on every save (shapes, maximum lengths). */
  draftConfig: TDraft;
  /**
   * The complete config: the slide is ready when the draft value also parses. A custom issue's
   * message is the stable issue code; the registry never copies other messages.
   */
  config: TConfig;
  defaultConfig: () => z.output<TDraft>;
  /** Upgrades a stored config from an older version to the current one. */
  migrateConfig?: (fromVersion: number, config: unknown) => unknown;
  /** Schema for responses.payload, or null for types without audience answers. */
  response: TResponse;
  /** Behaviour in a live session; without it the slide takes no answers and shows phones nothing. */
  live?: SlideLiveDefinition<
    z.output<TConfig>,
    TResponse extends z.ZodTypeAny ? z.output<TResponse> : never,
    unknown,
    unknown
  >;
}

export type AnySlideTypeDefinition = SlideTypeDefinition<
  string,
  z.ZodTypeAny,
  z.ZodTypeAny,
  z.ZodTypeAny | null
>;

export function defineSlideType<
  T extends string,
  D extends z.ZodTypeAny,
  C extends z.ZodTypeAny,
  R extends z.ZodTypeAny | null,
>(definition: SlideTypeDefinition<T, D, C, R>): SlideTypeDefinition<T, D, C, R> {
  return definition;
}

export class UnknownSlideTypeError extends Error {
  readonly slideType: string;

  constructor(type: string) {
    super(`Unknown slide type: ${type}`);
    this.name = 'UnknownSlideTypeError';
    this.slideType = type;
  }
}

export interface ParsedDraft {
  config: unknown;
  configVersion: number;
  ready: boolean;
  issues: ConfigIssue[];
}

export interface SlideRegistry {
  types(): string[];
  get(type: string): AnySlideTypeDefinition | undefined;
  /**
   * Migrates an older config, parses it with the draft schema and reports readiness. Throws
   * `UnknownSlideTypeError`, an `Error` for an unusable version, or a `ZodError` for a bad draft.
   */
  parseDraft(type: string, version: number, config: unknown): ParsedDraft;
  /** Throws on an unknown type, a type without responses or an invalid payload. */
  parseResponse(type: string, payload: unknown): unknown;
  /** The live definition of a type, or the safe default; throws `UnknownSlideTypeError`. */
  live(type: string): ResolvedSlideLiveDefinition;
}

function toIssue(issue: z.core.$ZodIssue): ConfigIssue {
  return {
    path: issue.path.map(String).join('.'),
    code: issue.code === 'custom' ? issue.message : issue.code,
  };
}

export function createSlideRegistry(definitions: readonly AnySlideTypeDefinition[]): SlideRegistry {
  const byType = new Map<string, AnySlideTypeDefinition>();
  for (const definition of definitions) {
    const { type } = definition;
    if (byType.has(type)) {
      throw new Error(`Duplicate slide type: ${type}`);
    }
    if (!Number.isInteger(definition.configVersion) || definition.configVersion < 1) {
      throw new Error(`Slide type ${type} needs a positive integer configVersion.`);
    }
    if (!definition.draftConfig.safeParse(definition.defaultConfig()).success) {
      throw new Error(`Slide type ${type} has a defaultConfig that fails its draftConfig.`);
    }
    if (
      definition.live?.acceptsResponses &&
      (definition.response === null || !definition.live.createAggregator)
    ) {
      throw new Error(
        `Slide type ${type} accepts responses, so it needs a response schema and createAggregator.`,
      );
    }
    byType.set(type, definition);
  }

  const requireDefinition = (type: string): AnySlideTypeDefinition => {
    const definition = byType.get(type);
    if (!definition) {
      throw new UnknownSlideTypeError(type);
    }
    return definition;
  };

  return {
    types: () => [...byType.keys()],
    get: (type) => byType.get(type),
    parseDraft(type, version, config) {
      const definition = requireDefinition(type);
      const current = definition.configVersion;
      if (!Number.isInteger(version) || version < 1 || version > current) {
        throw new Error(
          `Slide type ${type} cannot read config version ${version} (current ${current}).`,
        );
      }
      let input = config;
      if (version < current) {
        if (!definition.migrateConfig) {
          throw new Error(
            `Slide type ${type} cannot migrate config version ${version} to ${current}.`,
          );
        }
        input = definition.migrateConfig(version, config);
      }
      const draft: unknown = definition.draftConfig.parse(input);
      const complete = definition.config.safeParse(draft);
      return {
        config: draft,
        configVersion: current,
        ready: complete.success,
        issues: complete.success ? [] : complete.error.issues.map(toIssue),
      };
    },
    parseResponse(type, payload) {
      const { response } = requireDefinition(type);
      if (response === null) {
        throw new Error(`Slide type ${type} has no audience responses.`);
      }
      return response.parse(payload);
    },
    live: (type) => resolveSlideLive(requireDefinition(type).live),
  };
}
