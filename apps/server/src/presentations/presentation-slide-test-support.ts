import { randomUUID } from 'node:crypto';
import {
  presentationDetailResponse,
  slideMutationResponse,
  versionResponse,
  type Slide,
} from '@synapse/shared';
import { expect } from 'vitest';
import {
  callLibrary,
  slideRows,
  type CallOptions,
  type Library,
  type Who,
} from './presentation-http-test-support.js';

/** Shared by the slide integration specs only (excluded from the build). */
const IMAGE_AT = 1_700_000_000_000;

/** An `images` row of a workspace, inserted directly (no upload exists yet). */
export function seedImage(lib: Library, width = 640, height = 480): string {
  const id = randomUUID();
  lib.w.h.sqlite
    .prepare(
      'INSERT INTO images (id, workspace_id, sha256, width, height, bytes, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      id,
      lib.id,
      randomUUID().replaceAll('-', '').padEnd(64, '0'),
      width,
      height,
      1234,
      null,
      IMAGE_AT,
    );
  return id;
}

/** The slide ids of a presentation in position order, read from the database. */
export const slideIdsOf = (lib: Library, presentationId: string): string[] =>
  slideRows(lib, presentationId).map((row) => row.id);

/** Positions of the stored slides, in position order. */
export const positionsOf = (lib: Library, presentationId: string): number[] =>
  slideRows(lib, presentationId).map((row) => row.position);

export const slideCall = (
  lib: Library,
  who: Who | null,
  method: string,
  presentationId: string,
  suffix: string,
  options: CallOptions = {},
): Promise<Response> => callLibrary(lib, who, method, `/${presentationId}${suffix}`, options);

/** Reads the presentation through the API as the owner. */
export async function readSlides(lib: Library, presentationId: string): Promise<Slide[]> {
  const response = await callLibrary(lib, 'owner', 'GET', `/${presentationId}`);
  expect(response.status).toBe(200);
  return presentationDetailResponse.parse(await response.json()).presentation.slides;
}

export async function mutationOf(response: Response, status: number) {
  expect(response.status).toBe(status);
  return slideMutationResponse.parse(await response.json());
}

export async function versionOf(response: Response) {
  expect(response.status).toBe(200);
  return versionResponse.parse(await response.json()).version;
}

/** Sets stored columns of one slide directly. */
export function updateSlideRow(
  lib: Library,
  slideId: string,
  columns: Record<string, string | number | null>,
): void {
  const names = Object.keys(columns);
  lib.w.h.sqlite
    .prepare(`UPDATE slides SET ${names.map((name) => `${name} = ?`).join(', ')} WHERE id = ?`)
    .run(...Object.values(columns), slideId);
}
