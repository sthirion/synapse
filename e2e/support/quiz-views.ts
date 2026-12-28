/** The quiz as phones and big screens show it, for the journeys that act on those pages. */
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { watchForProblems } from './console';
import { PHONE } from './layout';
import { joinThroughUi } from './live';

export const RECEIVED = 'Answer received';
export const NOT_SENT = 'Your answer was not sent. Try again.';

/** A participant on a 320 px phone in a context of their own, joined through the pages. */
export async function joinPhone(
  code: string,
  newClientContext: () => Promise<BrowserContext>,
  nickname: string,
) {
  const context = await newClientContext();
  const page = await context.newPage();
  await page.setViewportSize(PHONE);
  const problems = await watchForProblems(page);
  await joinThroughUi(page, code, nickname);
  return { context, page, problems };
}

export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
export const checkbox = (page: Page, name: string) =>
  page.getByRole('checkbox', { name, exact: true });
export const heading = (page: Page, name: string) =>
  page.getByRole('heading', { level: 2, name, exact: true });
export const received = (page: Page) => page.getByRole('status').filter({ hasText: RECEIVED });
export const result = (page: Page) => page.locator('.quiz-result p');
export const alert = (page: Page, text: string) =>
  page.getByRole('alert').filter({ hasText: text });
/** "Answered: n" of a big screen. */
export const answered = (page: Page) => page.locator('.quiz-answered');
/** My total and rank on a phone. */
export const ownStanding = (page: Page) => page.locator('.own-standing p');
/** The entries of the leaderboard or podium on a big screen. */
export const standingEntries = (page: Page) => page.locator('.standings__entry');
export const reconnecting = (page: Page) =>
  page.locator('.live-banner').filter({ hasText: 'Reconnecting...' });

export async function goOffline(context: BrowserContext, page: Page): Promise<void> {
  await context.setOffline(true);
  await expect(reconnecting(page)).toBeVisible();
}

export async function goOnline(context: BrowserContext, page: Page): Promise<void> {
  await context.setOffline(false);
  await expect(reconnecting(page)).toHaveCount(0);
}

export const pointsText = (points: number) =>
  `${points.toLocaleString('en-US')} ${points === 1 ? 'point' : 'points'}`;

/** The text of a big screen's entry. */
export const entryText = (rank: number, nickname: string, total: number) =>
  `${rank} ${nickname} ${pointsText(total)}`;

export const standingTexts = (total: number, rank: number, players: number) => [
  `Total: ${pointsText(total)}`,
  `Rank ${rank} of ${players}`,
];

/** The phone says "Correct" with 500 to 1000 points; returns them. */
export async function correctPoints(page: Page): Promise<number> {
  await expect(result(page)).toHaveText(['Correct', /^[\d,]+ points$/]);
  const points = Number((await result(page).nth(1).innerText()).replace(/\D/g, ''));
  expect(points).toBeGreaterThanOrEqual(500);
  expect(points).toBeLessThanOrEqual(1000);
  return points;
}
