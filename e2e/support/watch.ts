import type { Page } from '@playwright/test';

interface WatchingWindow extends Window {
  /** Per watched text, whether it was on the page; lost by a reload. */
  seenTexts?: Record<string, boolean>;
}

/**
 * Watches the page from now on, so that a state which is over before the check is still noticed.
 * The returned check says whether `text` was on the page at any time, and is `undefined` when the
 * page was reloaded since the watch started.
 */
export async function watchForText(
  page: Page,
  text: string,
): Promise<() => Promise<boolean | undefined>> {
  await page.evaluate((wanted) => {
    const texts = ((window as WatchingWindow).seenTexts ??= {});
    const look = () => {
      if (document.body.textContent?.includes(wanted)) texts[wanted] = true;
    };
    texts[wanted] = false;
    // `characterData` too: a banner that stays mounted only changes its text.
    new MutationObserver(look).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    look();
  }, text);
  return () => page.evaluate((wanted) => (window as WatchingWindow).seenTexts?.[wanted], text);
}
