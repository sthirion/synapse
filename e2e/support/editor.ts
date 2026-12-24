import { expect, type Locator, type Page, type Response } from '@playwright/test';
import { presentationDetailResponse, slideMutationResponse } from '@synapse/shared';
import { createByApi } from './presentations';
import { callApi, type ApiActor } from './workspaces';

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
  const { id } = await createByApi(actor, workspaceId, title);
  const route = `/api/workspaces/${workspaceId}/presentations/${id}`;
  const { presentation } = presentationDetailResponse.parse(await callApi(actor, 'GET', route));
  let version = presentation.version;
  const slideIds: string[] = [];
  for (const [position, seed] of seeds.entries()) {
    let slideId = position === 0 ? presentation.slides[0]?.id : undefined;
    if (slideId === undefined) {
      const added = slideMutationResponse.parse(
        await callApi(
          actor,
          'POST',
          `${route}/slides`,
          { type: 'content', position },
          { 'If-Match': String(version) },
        ),
      );
      version = added.version;
      slideId = added.slide.id;
    }
    const updated = slideMutationResponse.parse(
      await callApi(
        actor,
        'PATCH',
        `${route}/slides/${slideId}`,
        { config: { title: seed.title, body: seed.body ?? '' }, notes: seed.notes ?? '' },
        { 'If-Match': String(version) },
      ),
    );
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
