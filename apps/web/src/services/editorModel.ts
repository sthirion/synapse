import {
  IMAGE_ALT_MAX_LENGTH,
  PRESENTATION_TITLE_MAX_LENGTH,
  SLIDE_NOTES_MAX_LENGTH,
  codePointLength,
  type ConfigIssue,
  type Slide,
} from '@synapse/shared';
import type { FieldRules } from '../slides/defineSlideEditor';
import { fieldValues } from './fieldPaths';

export interface SlideImage {
  readonly id: string;
  readonly url: string;
}

/** A slide as the host sees it: the server's slide with the local changes on top. */
export interface EditorSlide {
  readonly id: string;
  readonly type: string;
  readonly configVersion: number;
  readonly config: Readonly<Record<string, unknown>>;
  readonly ready: boolean;
  readonly issues: readonly ConfigIssue[];
  readonly notes: string;
  readonly image: SlideImage | null;
  readonly imageAlt: string;
  readonly imageDecorative: boolean;
}

export function toEditorSlide(slide: Slide): EditorSlide {
  return {
    id: slide.id,
    type: slide.type,
    configVersion: slide.configVersion,
    config: slide.config,
    ready: slide.ready,
    issues: slide.issues,
    notes: slide.notes,
    image: slide.image ? { id: slide.image.id, url: slide.image.url } : null,
    imageAlt: slide.image?.alt ?? '',
    imageDecorative: slide.image?.decorative ?? false,
  };
}

export function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export type TitleProblem = 'required' | 'tooLong' | null;

/** The presentation title is measured after trimming, as the server does. */
export function titleProblem(title: string): TitleProblem {
  const length = codePointLength(title.trim());
  if (length === 0) return 'required';
  return length > PRESENTATION_TITLE_MAX_LENGTH ? 'tooLong' : null;
}

export function notesTooLong(notes: string): boolean {
  return codePointLength(notes) > SLIDE_NOTES_MAX_LENGTH;
}

export function altTooLong(alt: string): boolean {
  return codePointLength(alt.trim()) > IMAGE_ALT_MAX_LENGTH;
}

/** The paths of the config texts that are over their limit. */
export function overLimitPaths(
  config: Readonly<Record<string, unknown>>,
  fields: FieldRules,
): Set<string> {
  return new Set(
    Object.entries(fields).flatMap(([pattern, rule]) => {
      if (rule === null) return [];
      const max = typeof rule === 'number' ? rule : rule.max;
      return fieldValues(pattern, config)
        .filter(({ value }) => codePointLength(textOf(value)) > max)
        .map(({ path }) => path);
    }),
  );
}
