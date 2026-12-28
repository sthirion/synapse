import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { expectFocusContrastInBothSchemes, expectNonTextContrast } from './support/accessibility';
import {
  expectBigScreenState,
  expectNoScroll,
  expectNoSideOverflow,
  expectTextSizes,
  expectUncut,
  qrCode,
} from './support/bigscreen';
import { tabTo } from './support/keyboard';
import { hasHorizontalOverflow } from './support/layout';
import {
  expectPhoneReady,
  expectTapTargets,
  expectUncovered,
  FONTS,
  scrollTo,
  setFont,
} from './support/phone';
import { expectImageLoaded, SQUARE_IMAGE } from './support/presentations';
import { choice, joinVoter, openPoll, startPoll, voteReceived, votes } from './support/poll-views';
import { alert, goOffline, goOnline, NOT_SENT } from './support/quiz-views';
import { ordinaryText } from './support/text';

const ALT = 'A red square';
const IMAGE = { path: SQUARE_IMAGE, alt: ALT };
const SCHEMES = ['light', 'dark'] as const;
const EIGHT = [1, 2, 3, 4, 5, 6, 7, 8];
const MIN_IMAGE_HEIGHT = 240;

/** What reaches past either side of the phone, or clips its own content. */
async function cutParts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const cut: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>('body *')) {
      if (element.closest('.visually-hidden, svg, script, style, noscript')) continue;
      if (!element.checkVisibility()) continue;
      const box = element.getBoundingClientRect();
      const name = `${element.tagName}.${element.className.toString()}`;
      if (box.left < -0.5 || box.right > width + 0.5) cut.push(`${name} leaves the page`);
      const { overflowX, overflowY } = getComputedStyle(element);
      const inline = element.clientWidth === 0;
      if (!inline && element.scrollWidth > element.clientWidth) {
        cut.push(`${name} is wider than its box (${overflowX})`);
      }
      if (overflowY === 'hidden' && element.scrollHeight > element.clientHeight) {
        cut.push(`${name} is taller than its box`);
      }
    }
    return cut;
  });
}

/** AC-14 on the phone, in the default and in a wide font: no sideways scroll, nothing cut off. */
async function expectPhoneFits(page: Page): Promise<void> {
  for (const font of FONTS) {
    await setFont(page, font);
    await expect.poll(() => cutParts(page), font ?? 'system-ui').toEqual([]);
    expect(await hasHorizontalOverflow(page), font ?? 'system-ui').toBe(false);
    await expectTapTargets(page);
  }
  await setFont(page, null);
}

/** Option borders, selection marks, bars and the focus indicator in both themes (AC-14). */
async function expectPollContrast(page: Page): Promise<void> {
  for (const colorScheme of SCHEMES) {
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

/** Every text of the slide view is inside the screen, uncut and at least 32 px. */
async function expectScreenFits(screen: Page): Promise<void> {
  await expect(qrCode(screen)).toBeVisible();
  for (const font of FONTS) {
    await setFont(screen, font);
    await test.step(font ?? 'system-ui', async () => {
      await expectUncut(
        screen.locator(
          '.live-slide--poll h2, .quiz-option, .quiz-option__label, .poll-row__count, ' +
            '.poll-row__percent, .quiz-answered',
        ),
      );
      await expectNoSideOverflow(
        screen.locator(
          '.live-slide--poll h2, .quiz-options, .quiz-option, .quiz-option__label, ' +
            '.quiz-answered',
        ),
      );
      await expectTextSizes(screen);
      await expectNoScroll(screen);
    });
  }
  await setFont(screen, null);
}

test.describe('Live poll layout @TEST', () => {
  test('a 320 px phone keeps the longest texts, the alert and the confirmation in view', async ({
    context,
    request,
    baseURL,
    newClientContext,
  }) => {
    test.slow();

    // Given a single and a multiple-choice poll with the longest texts without spaces
    const long = {
      question: 'W'.repeat(200),
      options: EIGHT.map((n) => `${'W'.repeat(99)}${n}`),
    };
    const { session } = await startPoll({
      context,
      request,
      baseURL,
      newClientContext,
      polls: [long, { ...long, multiple: true }],
    });
    const { context: phoneContext, page: phone } = await joinVoter(
      session.code,
      newClientContext,
      'Ada',
    );
    const last = choice(phone, long.options[7] ?? '');
    const first = choice(phone, long.options[0] ?? '');
    const dock = phone.locator('.live-dock');
    const notSent = alert(phone, NOT_SENT);

    // When the poll opens
    await openPoll(session);
    await expect(last).toBeVisible();

    // Then it fits
    await expectPhoneFits(phone);
    await expectPhoneReady(phone);

    // When Ada uses the last option while disconnected
    await goOffline(phoneContext, phone);
    await tabTo(phone, last);
    await phone.keyboard.press('Enter');

    // Then the alert is in the viewport and does not cover the option
    await expect(notSent).toBeInViewport({ ratio: 1 });
    await expect(last).toBeFocused();
    await expectUncovered(last, dock);
    for (const end of ['top', 'bottom'] as const) {
      await scrollTo(phone, end);
      await expect(notSent).toBeInViewport({ ratio: 1 });
    }
    await expectPhoneFits(phone);
    await expectPhoneReady(phone);

    // When she is back, at the top of the page, and the focused option is activated
    await goOnline(phoneContext, phone);
    await scrollTo(phone, 'top');
    await last.press('Enter');

    // Then the confirmation is in view wherever she scrolls, and does not cover the option
    await expect(voteReceived(phone)).toHaveText('Vote received');
    await expect(voteReceived(phone)).toBeInViewport({ ratio: 1 });
    await expectUncovered(last, dock);
    for (const end of ['top', 'bottom'] as const) {
      await scrollTo(phone, end);
      await expect(voteReceived(phone)).toBeInViewport({ ratio: 1 });
    }
    await expectPhoneFits(phone);
    await expectPollContrast(phone);
    await expectFocusContrastInBothSchemes(phone);

    // When voting closes, and when the results show
    await session.command({ cmd: 'closeAnswers' });
    await expect(dock.getByText('Voting is closed')).toBeVisible();
    await expectPhoneFits(phone);
    await expectPhoneReady(phone);
    await session.command({ cmd: 'revealResults' });
    await expect(phone.locator('.poll-row')).toHaveCount(8);

    // Then
    await expectPhoneFits(phone);
    await expectPhoneReady(phone);
    await expectPollContrast(phone);

    // When the multiple-choice poll opens and Ada votes while disconnected
    await session.command({ cmd: 'next' });
    const vote = phone.getByRole('button', { name: 'Vote', exact: true });
    await expect(vote).toBeVisible();
    await first.click();
    await goOffline(phoneContext, phone);
    await tabTo(phone, vote);
    await phone.keyboard.press('Enter');

    // Then the alert is in view and the button is not covered
    await expect(notSent).toBeInViewport({ ratio: 1 });
    await expect(vote).toBeFocused();
    await expectUncovered(vote, dock);
    await expectPhoneFits(phone);

    // When she is back, at the top of the page, and votes
    await goOnline(phoneContext, phone);
    await scrollTo(phone, 'top');
    await vote.press('Enter');

    // Then the confirmation is in view and the button is not covered
    const change = phone.getByRole('button', { name: 'Change vote', exact: true });
    await expect(voteReceived(phone)).toBeInViewport({ ratio: 1 });
    await expect(change).toBeFocused();
    await expectUncovered(change, dock);
    await expectPhoneFits(phone);
    await expectPhoneReady(phone);
    session.close();
  });

  test('the big screens show the longest texts uncut and readable in every phase', async ({
    context,
    request,
    baseURL,
    newClientContext,
  }) => {
    test.setTimeout(240_000);

    // Given 200 and 8 times 100 characters, results shown and hidden, with and without an image
    const long = {
      question: ordinaryText(200, 0),
      options: EIGHT.map((n) => ordinaryText(100, n)),
    };
    const variants = [
      { hideResults: false, image: IMAGE },
      { hideResults: false },
      { hideResults: true, image: IMAGE },
      { hideResults: true },
    ];
    const { session, screens } = await startPoll({
      context,
      request,
      baseURL,
      newClientContext,
      polls: variants.map((variant) => ({ ...long, ...variant })),
    });
    const { page: phone } = await joinVoter(session.code, newClientContext, 'Ada');
    await openPoll(session);

    for (const [index, { hideResults }] of variants.entries()) {
      if (index > 0) await session.command({ cmd: 'next' });
      await test.step(`poll ${index + 1}`, async () => {
        // When the participant has voted, so that the widest numbers show
        await choice(phone, long.options[0] ?? '').click();
        await expect(voteReceived(phone)).toHaveText('Vote received');

        for (const command of [null, 'closeAnswers', 'revealResults'] as const) {
          if (command) await session.command({ cmd: command });
          const rows = hideResults && command !== 'revealResults' ? 0 : 8;

          // Then every text of both screens fits
          for (const screen of screens) {
            await expect(votes(screen)).toHaveText('Votes: 1');
            await expect(screen.locator('.quiz-option')).toHaveCount(8);
            await expect(screen.locator('.poll-row')).toHaveCount(rows);
            await expectScreenFits(screen);
          }
        }
        // Axe, both themes and the non-text contrast, once per poll on the last phase.
        for (const screen of screens) {
          await expectBigScreenState(screen);
          await expectPollContrast(screen);
        }
      });
    }
    session.close();
  });

  test('a short poll keeps its image at least 240 px high', async ({
    context,
    request,
    baseURL,
    newClientContext,
  }) => {
    test.slow();

    // Given a short question, two short options and an image
    const { session, screens } = await startPoll({
      context,
      request,
      baseURL,
      newClientContext,
      polls: [{ question: 'Tea or coffee?', options: ['Tea', 'Coffee'], image: IMAGE }],
    });
    await openPoll(session);

    for (const command of [null, 'closeAnswers', 'revealResults'] as const) {
      // When the host moves on to the next phase
      if (command) await session.command({ cmd: command });

      // Then both big screens show the image large enough
      for (const screen of screens) {
        const image = screen.getByRole('img', { name: ALT });
        await expectImageLoaded(image);
        for (const font of FONTS) {
          await setFont(screen, font);
          await expect
            .poll(async () => (await image.boundingBox())?.height ?? 0)
            .toBeGreaterThanOrEqual(MIN_IMAGE_HEIGHT);
        }
        await setFont(screen, null);
        await expectScreenFits(screen);
        await expectBigScreenState(screen);
      }
    }
    session.close();
  });
});
