/** A live poll on every view, and what each of them shows. */
import {
  expect,
  type APIRequestContext,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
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

/** What names and describes the button through `aria-labelledby` and `aria-describedby`. */
export const nameAndDescription = (button: Locator) =>
  button.evaluate((element) =>
    ['aria-labelledby', 'aria-describedby']
      .flatMap((attribute) => element.getAttribute(attribute)?.split(' ') ?? [])
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' '),
  );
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

/** A hidden poll on a big screen: the options and the number of votes, and no trace of results. */
export async function expectHidden(
  page: Page,
  question: string,
  options: readonly string[],
  answered: number,
): Promise<void> {
  await expect(resultRows(page, question)).toHaveText([...options]);
  await expect(votes(page)).toHaveText(`Votes: ${answered}`);
  const slide = page.locator('.live-slide--poll');
  await expect(slide.locator('.poll-row, .quiz-bar, svg, progress, meter')).toHaveCount(0);
  // Neither as text nor in an attribute.
  expect(await slide.innerHTML()).not.toContain('%');
}
