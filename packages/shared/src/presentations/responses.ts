import { z } from 'zod';
import { MAX_SLIDES_PER_PRESENTATION } from '../limits.js';
import { ConfigIssue } from '../slides/config-issue.js';
import { imageUrlSchema } from './image-url.js';

const id = z.uuid();
const timestamp = z.iso.datetime();
const version = z.number().int().min(1);
const dimension = z.number().int().min(1);

export const presentationSummary = z.strictObject({
  id,
  title: z.string(),
  slideCount: z.number().int().min(0).max(MAX_SLIDES_PER_PRESENTATION),
  version,
  createdAt: timestamp,
  updatedAt: timestamp,
  updatedBy: z.strictObject({ id, displayName: z.string() }).nullable(),
  archivedAt: timestamp.nullable(),
});
export type PresentationSummary = z.infer<typeof presentationSummary>;

export const slide = z.strictObject({
  id,
  position: z.number().int().min(0),
  type: z.string(),
  configVersion: version,
  config: z.record(z.string(), z.unknown()),
  ready: z.boolean(),
  issues: z.array(ConfigIssue),
  notes: z.string(),
  image: z
    .strictObject({
      id,
      url: imageUrlSchema,
      width: dimension,
      height: dimension,
      alt: z.string(),
      decorative: z.boolean(),
    })
    .nullable(),
});
export type Slide = z.infer<typeof slide>;

export const presentationDetail = presentationSummary.extend({ slides: z.array(slide) });
export type PresentationDetail = z.infer<typeof presentationDetail>;

export const presentationListResponse = z.strictObject({
  presentations: z.array(presentationSummary),
  nextCursor: z.string().nullable(),
});
export type PresentationListResponse = z.infer<typeof presentationListResponse>;

export const presentationDetailResponse = z.strictObject({ presentation: presentationDetail });
export type PresentationDetailResponse = z.infer<typeof presentationDetailResponse>;

export const presentationSummaryResponse = z.strictObject({ presentation: presentationSummary });
export type PresentationSummaryResponse = z.infer<typeof presentationSummaryResponse>;

export const slideMutationResponse = z.strictObject({ slide, version });
export type SlideMutationResponse = z.infer<typeof slideMutationResponse>;

export const versionResponse = z.strictObject({ version });
export type VersionResponse = z.infer<typeof versionResponse>;

export const copyPresentationResponse = z.strictObject({
  presentation: presentationSummary,
  workspaceId: id,
});
export type CopyPresentationResponse = z.infer<typeof copyPresentationResponse>;

export const imageUploadResponse = z.strictObject({
  image: z.strictObject({ id, url: imageUrlSchema, width: dimension, height: dimension }),
});
export type ImageUploadResponse = z.infer<typeof imageUploadResponse>;

/** The `meta` of the `version_conflict` error detail. */
export const versionConflictMeta = z.strictObject({
  currentVersion: version,
  updatedBy: z.string().nullable(),
  updatedAt: timestamp,
});
export type VersionConflictMeta = z.infer<typeof versionConflictMeta>;
