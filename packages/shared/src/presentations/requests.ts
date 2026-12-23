import { z } from 'zod';
import {
  IMAGE_ALT_MAX_LENGTH,
  LIBRARY_CURSOR_MAX_LENGTH,
  MAX_SLIDES_PER_PRESENTATION,
  PRESENTATION_TITLE_MAX_LENGTH,
  SLIDE_NOTES_MAX_LENGTH,
  SLIDE_TYPE_MAX_LENGTH,
} from '../limits.js';
import { cleanedTextSchema, codePointLength } from '../text.js';

const CONTROL_CHARACTER = /\p{Cc}/u;

const noControlCharacters = (value: string) => !CONTROL_CHARACTER.test(value);

/** Trimmed, 1 to 120 code points (not UTF-16 units), no control characters. */
export const presentationTitleSchema = z
  .string()
  .trim()
  .refine((value) => codePointLength(value) >= 1, { message: 'Title is required.' })
  .refine((value) => codePointLength(value) <= PRESENTATION_TITLE_MAX_LENGTH, {
    message: `Title must be at most ${PRESENTATION_TITLE_MAX_LENGTH} characters.`,
  })
  .refine(noControlCharacters, { message: 'Title must not contain control characters.' });

const imageAltSchema = z
  .string()
  .trim()
  .refine((value) => codePointLength(value) <= IMAGE_ALT_MAX_LENGTH, {
    message: `Alt text must be at most ${IMAGE_ALT_MAX_LENGTH} characters.`,
  })
  .refine(noControlCharacters, { message: 'Alt text must not contain control characters.' });

export const createPresentationRequest = z.strictObject({
  title: presentationTitleSchema.optional(),
});
export type CreatePresentationRequest = z.infer<typeof createPresentationRequest>;

export const renamePresentationRequest = z.strictObject({ title: presentationTitleSchema });
export type RenamePresentationRequest = z.infer<typeof renamePresentationRequest>;

export const presentationSorts = ['updated', 'created', 'title'] as const;

export const listPresentationsQuery = z.strictObject({
  archived: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .default(false),
  q: z
    .string()
    .trim()
    .refine((value) => codePointLength(value) <= PRESENTATION_TITLE_MAX_LENGTH, {
      message: `Search must be at most ${PRESENTATION_TITLE_MAX_LENGTH} characters.`,
    })
    .transform((value) => (value === '' ? undefined : value))
    .optional(),
  sort: z.enum(presentationSorts).default('updated'),
  cursor: z.string().max(LIBRARY_CURSOR_MAX_LENGTH).optional(),
});
export type ListPresentationsQuery = z.infer<typeof listPresentationsQuery>;

export const addSlideRequest = z.strictObject({
  type: z.string().min(1).max(SLIDE_TYPE_MAX_LENGTH),
  position: z
    .number()
    .int()
    .min(0)
    .max(MAX_SLIDES_PER_PRESENTATION - 1)
    .optional(),
});
export type AddSlideRequest = z.infer<typeof addSlideRequest>;

export const updateSlideRequest = z
  .strictObject({
    config: z.json().optional(),
    notes: cleanedTextSchema(SLIDE_NOTES_MAX_LENGTH).optional(),
    imageId: z.uuid().nullable().optional(),
    imageAlt: imageAltSchema.optional(),
    imageDecorative: z.boolean().optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: 'At least one field is required.',
  });
export type UpdateSlideRequest = z.infer<typeof updateSlideRequest>;

export const reorderSlidesRequest = z.strictObject({
  slideIds: z
    .array(z.uuid())
    .min(1)
    .max(MAX_SLIDES_PER_PRESENTATION)
    .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, {
      message: 'Slide ids must not repeat.',
    }),
});
export type ReorderSlidesRequest = z.infer<typeof reorderSlidesRequest>;

export const copyPresentationRequest = z.strictObject({ targetWorkspaceId: z.uuid() });
export type CopyPresentationRequest = z.infer<typeof copyPresentationRequest>;
