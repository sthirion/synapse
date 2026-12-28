/** A live poll on every view, and what each of them shows. */
import {
  expect,
  type APIRequestContext,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import { expectNonTextContrast } from './accessibility';
import { FULL_HD, prepareVenue } from './bigscreen';
import { PHONE } from './layout';
import { hostSession, joinThroughUi, type HostedSession } from './live';
import { seedPollDeck, type PollSeed } from './poll';

export const PRESENTER = { width: 1024, height: 768 };
export const YOUR_VOTE = 'Your vote';

type NewClientContext = (options?: {
  viewport: { width: number; height: number };
}) => Promise<BrowserContext>;

interface PollStart {
  readonly context: BrowserContext;
  readonly request: APIRequestContext;
  readonly baseURL: string | undefined;
  readonly newClientContext: NewClientContext;
  readonly polls: readonly PollSeed[];
}

/** A session in the lobby, with the host's big screen and a display link open. */
export async function startPoll({ polls, newClientContext, ...options }: PollStart) {
  const session = await hostSession({
    ...options,
    title: 'Poll round',
    seedDeck: (api, workspaceId, title) => seedPollDeck(api, workspaceId, polls, title),
  });
  const hostScreen = await options.context.newPage();
  await hostScreen.setViewportSize(FULL_HD);
  await hostScreen.goto(session.screenPath);
  const venue = await prepareVenue(session, () => newClientContext({ viewport: FULL_HD }));
  await venue.page.goto(venue.path);
  return { session, screens: [hostScreen, venue.page] };
}

/** From the lobby over the intro slide to the first poll. */
export async function openPoll(session: HostedSession): Promise<void> {
  await session.command({ cmd: 'start' });
  await session.command({ cmd: 'next' });
}

/** Records the `optionIds` of every `respond` the page sends, over either transport. */
function watchVotes(page: Page, sent: string[][]): void {
  const read = (data: string) => {
    for (const packet of data.split('\u001e')) {
      const start = packet.indexOf('["respond",');
      if (start < 0) continue;
      const [, body] = JSON.parse(packet.slice(start)) as [
        string,
        { payload: { optionIds: string[] } },
      ];
      sent.push(body.payload.optionIds);
    }
  };
  page.on('websocket', (socket) => socket.on('framesent', ({ payload }) => read(String(payload))));
  page.on('request', (request) => read(request.postData() ?? ''));
}

/** A participant on a 320 px phone, joined through the pages, with the votes it sends. */
export async function joinVoter(
  code: string,
  newClientContext: NewClientContext,
  nickname: string,
) {
  const context = await newClientContext();
  const page = await context.newPage();
  await page.setViewportSize(PHONE);
  const sent: string[][] = [];
  watchVotes(page, sent);
  await joinThroughUi(page, code, nickname);
  return { context, page, sent };
}

/** An option button; its stored-vote mark may be part of its name. */
export const choice = (page: Page, text: string) =>
  page.getByRole('button', {
    name: new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}( ${YOUR_VOTE})?$`),
  });

/** The options of my stored vote, and no other, say so at the end of their name. */
export async function expectMarked(page: Page, marked: readonly Locator[]): Promise<void> {
  await expect(page.getByRole('main').getByText(YOUR_VOTE, { exact: true })).toHaveCount(
    marked.length,
  );
  for (const option of marked) {
    await expect(option).toHaveAccessibleName(new RegExp(` ${YOUR_VOTE}$`));
  }
}

export const closedText = (page: Page) => page.locator('.live-dock').getByText('Voting is closed');
export const voteReceived = (page: Page) =>
  page.getByRole('status').filter({ hasText: 'Vote received' });
export const announcer = (page: Page) => page.getByTestId('announcer');
export const votes = (page: Page) => page.locator('.quiz-answered');
export const resultRows = (page: Page, question: string) =>
  page.getByRole('list', { name: question, exact: true }).getByRole('listitem');

/** One row per option in config order with its count, percentage and bar length. */
export async function expectRows(
  page: Page,
  question: string,
  options: readonly string[],
  counts: readonly number[],
  answered: number,
): Promise<void> {
  const percents = counts.map((count) =>
    answered === 0 ? 0 : Math.round((count * 100) / answered),
  );
  await expect(resultRows(page, question).locator('.quiz-option__label')).toHaveText([...options]);
  await expect(page.locator('.poll-row__count')).toHaveText(counts.map(String));
  await expect(page.locator('.poll-row__percent')).toHaveText(percents.map((n) => `${n}%`));
  const bars = page.locator('.quiz-bar__fill');
  await expect(bars).toHaveCount(options.length);
  for (const [index, count] of counts.entries()) {
    const share = answered === 0 ? 0 : (count / answered) * 100;
    await expect
      .poll(async () => Number.parseFloat((await bars.nth(index).getAttribute('width')) ?? ''))
      .toBeCloseTo(share, 3);
  }
}

/** Option borders, selection marks and bars in both themes, at least 3:1 (WCAG 1.4.11). */
export async function expectPollContrast(page: Page): Promise<void> {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expectNonTextContrast(page.locator('.quiz-option'), 'borderTopColor');
    if ((await page.locator('.poll-choice__check').count()) > 0) {
      await expectNonTextContrast(page.locator('.poll-choice__check rect'), 'stroke');
    }
    if ((await page.locator('.quiz-bar').count()) > 0) {
      await expectNonTextContrast(page.locator('.quiz-bar'), 'borderTopColor');
      await expectNonTextContrast(page.locator('.quiz-bar__fill'), 'fill');
    }
  }
}

/** Every part that draws a count, a share or a bar, or states one to assistive technology. */
const RESULT_PARTS =
  '.poll-row, .poll-row__count, .poll-row__percent, .quiz-bar, .quiz-bar__fill, progress, meter, ' +
  '[role="progressbar"], [role="meter"], [aria-valuenow], [aria-valuetext]';

/** No accessible name, description or tooltip in or on `root` holds a digit, so none a count. */
async function expectNoDigitAttributes(root: Locator): Promise<void> {
  await expect
    .poll(() =>
      root.evaluate((element) => {
        const names = ['aria-label', 'aria-description', 'title'];
        return [element, ...element.querySelectorAll('*')]
          .flatMap((part) => names.map((name) => part.getAttribute(name) ?? ''))
          .filter((value) => /\d/.test(value));
      }),
    )
    .toEqual([]);
}

/** A hidden poll on a big screen: the options and the number of votes, and no trace of results. */
export async function expectHidden(
  page: Page,
  question: string,
  options: readonly string[],
  answered: number,
): Promise<void> {
  await expect(resultRows(page, question)).toHaveText([...options]);
  await expect(votes(page)).toHaveText(`Votes: ${answered}`);
  // The whole page, hidden parts included.
  await expect(page.locator(RESULT_PARTS)).toHaveCount(0);
  await expect(page.locator('.live-slide--poll svg')).toHaveCount(0);
  await expectNoDigitAttributes(page.locator('.live-slide--poll'));
  // Neither as text nor in an attribute.
  expect(await page.content()).not.toContain('%');
}

/**
 * A phone before the reveal: no bar, count or percentage. The question and options of the poll must
 * hold no digit, so that any digit would be a count.
 */
export async function expectNoResults(page: Page): Promise<void> {
  await expect(page.locator(RESULT_PARTS)).toHaveCount(0);
  // All of the page's content but the announcement, which numbers the slides.
  await expect
    .poll(() =>
      page.getByRole('main').evaluate((main) => {
        const copy = main.cloneNode(true) as HTMLElement;
        copy.querySelector('[data-testid="announcer"]')?.remove();
        return copy.textContent;
      }),
    )
    .not.toMatch(/[\d%]/);
  await expectNoDigitAttributes(page.getByRole('main'));
}

/** A phone after the reveal: the rows of these options, and no other, are marked as my vote. */
export async function expectOwnRows(
  page: Page,
  question: string,
  mine: readonly string[],
): Promise<void> {
  const marked = resultRows(page, question).filter({ hasText: YOUR_VOTE });
  await expect(marked.locator('.quiz-option__label')).toHaveText([...mine]);
}
