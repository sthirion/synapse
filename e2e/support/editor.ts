import { expect, type Locator, type Page, type Response } from '@playwright/test';
import { addSlideByApi, createPresentationByApi, updateSlideByApi } from './presentations';
import type { ApiActor } from './workspaces';

export interface SlideSeed {
  readonly title: string;
  readonly body?: string;
  readonly notes?: string;
}

export interface SeededPresentation {
  readonly id: string;
  /** The editor's path. */
  readonly path: string;
  readonly version: number;
  readonly slideIds: readonly string[];
}

/** A presentation with one content slide per seed, in order, created through the API. */
export async function seedPresentation(
  actor: ApiActor,
  workspaceId: string,
  seeds: readonly SlideSeed[],
  title = 'Quiz',
): Promise<SeededPresentation> {
  const created = await createPresentationByApi(actor, workspaceId, title);
  const { id } = created;
  let version = created.version;
  const slideIds: string[] = [];
  for (const [position, seed] of seeds.entries()) {
    let slideId = position === 0 ? created.slides[0]?.id : undefined;
    if (slideId === undefined) {
      const added = await addSlideByApi(actor, workspaceId, { id, version }, position);
      version = added.version;
      slideId = added.slide.id;
    }
    const updated = await updateSlideByApi(actor, workspaceId, { id, version }, slideId, {
      config: { title: seed.title, body: seed.body ?? '' },
      notes: seed.notes ?? '',
    });
    version = updated.version;
    slideIds.push(slideId);
  }
  return { id, path: `/w/${workspaceId}/p/${id}`, version, slideIds };
}

/** Resolves with the next answer to a `method` request whose path ends like `path`. */
export function responseTo(page: Page, method: string, path: RegExp): Promise<Response> {
  return page.waitForResponse(
    (response) =>
      response.request().method() === method && path.test(new URL(response.url()).pathname),
  );
}

export const PRESENTATION_PATH = /\/presentations\/[^/]+$/;
export const SLIDE_PATH = /\/slides\/[^/]+$/;
export const ORDER_PATH = /\/slide-order$/;

/**
 * Answers every slide save with `400 validation_failed` for one detail path, without reaching the
 * server. The editor holds over-limit text, so a real server does not refuse what it sends.
 */
export async function refuseSlideSaves(page: Page, path: string, message: string): Promise<void> {
  await page.route('**/presentations/*/slides/*', (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'validation_failed', message, details: [{ path, message }] },
          }),
        })
      : route.fallback(),
  );
}

/** The queue is empty and nothing failed. Wait for the write's response first. */
export async function expectSaved(page: Page): Promise<void> {
  await expect(page.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
}

export function slideEntries(page: Page): Locator {
  return page.getByRole('region', { name: 'Slides' }).getByRole('listitem');
}

/** The list shows exactly these slide titles, in this DOM order. */
export async function expectSlideOrder(page: Page, titles: readonly string[]): Promise<void> {
  await expect(slideEntries(page)).toHaveText(titles.map((title) => new RegExp(title)));
}

/** The select button of the slide in position `n` labelled `title`. */
export function slideButton(page: Page, n: number, title: string): Locator {
  return page
    .getByRole('region', { name: 'Slides' })
    .getByRole('button', { name: new RegExp(`^${n} ${title}`) });
}

export function control(page: Page, name: string): Locator {
  return page.getByRole('button', { name, exact: true });
}

export function field(page: Page, name: string): Locator {
  return page.getByRole('textbox', { name, exact: true });
}
