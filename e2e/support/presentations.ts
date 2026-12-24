import { randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Locator, type Page } from '@playwright/test';
import {
  imageUploadResponse,
  presentationDetailResponse,
  presentationSummaryResponse,
  slideMutationResponse,
  type ImageUploadResponse,
  type PresentationDetail,
  type PresentationSummary,
  type SlideMutationResponse,
  type UpdateSlideRequest,
} from '@synapse/shared';
import { callApi, MultipartBody, type ApiActor } from './workspaces';

function fixtureImage(name: string): string {
  return fileURLToPath(new URL(`../fixtures/images/${name}`, import.meta.url));
}

export const LANDSCAPE_IMAGE = fixtureImage('landscape.jpg');
export const SQUARE_IMAGE = fixtureImage('square.png');

const IMAGE_TYPES: Readonly<Record<string, string>> = { '.jpg': 'image/jpeg', '.png': 'image/png' };

/** A presentation and the version the next write must name in `If-Match`. */
export interface Versioned {
  readonly id: string;
  readonly version: number;
}

function routeOf(workspaceId: string, presentationId?: string): string {
  const list = `/api/workspaces/${workspaceId}/presentations`;
  return presentationId === undefined ? list : `${list}/${presentationId}`;
}

function ifMatch(presentation: Versioned): Readonly<Record<string, string>> {
  return { 'If-Match': String(presentation.version) };
}

/** A title with a random marker, so no test finds another test's presentation by its title. */
export function uniquePresentationTitle(prefix = 'Deck'): string {
  return `${prefix} ${randomBytes(4).toString('hex')}`;
}

/** Creates a presentation titled `title`, with its one default slide, through the API. */
export async function createPresentationByApi(
  actor: ApiActor,
  workspaceId: string,
  title: string,
): Promise<PresentationDetail> {
  return presentationDetailResponse.parse(
    await callApi(actor, 'POST', routeOf(workspaceId), { title }),
  ).presentation;
}

/** Adds a `content` slide at `position` (default: the end). */
export async function addSlideByApi(
  actor: ApiActor,
  workspaceId: string,
  presentation: Versioned,
  position?: number,
): Promise<SlideMutationResponse> {
  return slideMutationResponse.parse(
    await callApi(
      actor,
      'POST',
      `${routeOf(workspaceId, presentation.id)}/slides`,
      { type: 'content', ...(position === undefined ? {} : { position }) },
      ifMatch(presentation),
    ),
  );
}

export async function updateSlideByApi(
  actor: ApiActor,
  workspaceId: string,
  presentation: Versioned,
  slideId: string,
  changes: UpdateSlideRequest,
): Promise<SlideMutationResponse> {
  return slideMutationResponse.parse(
    await callApi(
      actor,
      'PATCH',
      `${routeOf(workspaceId, presentation.id)}/slides/${slideId}`,
      changes,
      ifMatch(presentation),
    ),
  );
}

/** Uploads the file at `filePath` to the workspace; no slide uses it yet. */
export async function uploadImageByApi(
  actor: ApiActor,
  workspaceId: string,
  filePath: string,
): Promise<ImageUploadResponse['image']> {
  const file = {
    name: path.basename(filePath),
    mimeType: IMAGE_TYPES[path.extname(filePath)] ?? 'application/octet-stream',
    buffer: await readFile(filePath),
  };
  const answer = await callApi(
    actor,
    'POST',
    `/api/workspaces/${workspaceId}/images`,
    new MultipartBody({ file }),
  );
  return imageUploadResponse.parse(answer).image;
}

/** Renames behind the page's back, so the version the page holds is no longer current. */
export async function renameByApi(
  actor: ApiActor,
  workspaceId: string,
  presentation: Versioned,
  title: string,
): Promise<PresentationSummary> {
  const answer = await callApi(
    actor,
    'PATCH',
    routeOf(workspaceId, presentation.id),
    { title },
    ifMatch(presentation),
  );
  return presentationSummaryResponse.parse(answer).presentation;
}

export async function archivePresentationByApi(
  actor: ApiActor,
  workspaceId: string,
  presentationId: string,
): Promise<void> {
  presentationSummaryResponse.parse(
    await callApi(actor, 'POST', `${routeOf(workspaceId, presentationId)}/archive`),
  );
}

export async function restoreByApi(
  actor: ApiActor,
  workspaceId: string,
  presentationId: string,
): Promise<void> {
  presentationSummaryResponse.parse(
    await callApi(actor, 'POST', `${routeOf(workspaceId, presentationId)}/restore`),
  );
}

export async function deleteByApi(
  actor: ApiActor,
  workspaceId: string,
  presentationId: string,
): Promise<void> {
  await callApi(actor, 'DELETE', routeOf(workspaceId, presentationId));
}

/** The card whose heading is exactly `title`. */
export function card(page: Page, title: string): Locator {
  return page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { level: 2, name: title, exact: true }) });
}

export function actionsButton(page: Page, title: string): Locator {
  return page.getByRole('button', { name: `Actions for ${title}`, exact: true });
}

/** Opens the card's actions panel and chooses `action`. */
export async function chooseAction(page: Page, title: string, action: string): Promise<void> {
  await actionsButton(page, title).click();
  await card(page, title).getByRole('button', { name: action, exact: true }).click();
}

export function announced(page: Page, text: string): Locator {
  return page.getByRole('status').filter({ hasText: text });
}

export function alerted(page: Page, text: string): Locator {
  return page.getByRole('alert').filter({ hasText: text });
}

export function workspaceLink(page: Page, name: 'Library' | 'Archive'): Locator {
  return page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name });
}

export function pageHeading(page: Page, name: 'Presentations' | 'Archive'): Locator {
  return page.getByRole('heading', { level: 1, name, exact: true });
}

/** The image has arrived and was decoded. */
export async function expectImageLoaded(image: Locator): Promise<void> {
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBeGreaterThan(0);
}

/** The `.webp` files the server holds for the workspace, in this run's data folder. */
export function storedImages(workspaceId: string): string[] {
  const dataDir = process.env.E2E_DATA_DIR;
  if (!dataDir) throw new Error('E2E_DATA_DIR is not set.');
  return readdirSync(path.join(dataDir, 'images', workspaceId)).filter((file) =>
    file.endsWith('.webp'),
  );
}
