import type { Locator, Page } from '@playwright/test';
import {
  presentationDetailResponse,
  presentationSummaryResponse,
  type PresentationSummary,
} from '@synapse/shared';
import { callApi, type ApiActor } from './workspaces';

function routeOf(workspaceId: string, presentationId?: string): string {
  const list = `/api/workspaces/${workspaceId}/presentations`;
  return presentationId === undefined ? list : `${list}/${presentationId}`;
}

/** Creates a presentation titled `title` through the API. */
export async function createByApi(
  actor: ApiActor,
  workspaceId: string,
  title: string,
): Promise<{ readonly id: string; readonly version: number }> {
  const { presentation } = presentationDetailResponse.parse(
    await callApi(actor, 'POST', routeOf(workspaceId), { title }),
  );
  return { id: presentation.id, version: presentation.version };
}

/** Renames behind the page's back, so the version the page holds is no longer current. */
export async function renameByApi(
  actor: ApiActor,
  workspaceId: string,
  presentation: { readonly id: string; readonly version: number },
  title: string,
): Promise<PresentationSummary> {
  const route = routeOf(workspaceId, presentation.id);
  const answer = await callApi(
    actor,
    'PATCH',
    route,
    { title },
    { 'If-Match': String(presentation.version) },
  );
  return presentationSummaryResponse.parse(answer).presentation;
}

export async function archiveByApi(
  actor: ApiActor,
  workspaceId: string,
  presentationId: string,
): Promise<void> {
  await callApi(actor, 'POST', `${routeOf(workspaceId, presentationId)}/archive`);
}

export async function restoreByApi(
  actor: ApiActor,
  workspaceId: string,
  presentationId: string,
): Promise<void> {
  await callApi(actor, 'POST', `${routeOf(workspaceId, presentationId)}/restore`);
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

export function pageHeading(page: Page, name: 'Presentations' | 'Archive'): Locator {
  return page.getByRole('heading', { level: 1, name, exact: true });
}
