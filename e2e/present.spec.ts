import { randomUUID } from 'node:crypto';
import type { Page, Route } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import {
  control,
  field,
  responseTo,
  seedPresentation,
  slideButton,
  SLIDE_PATH,
} from './support/editor';
import { DESKTOP, MIN_TAP_TARGET, PHONE, TABLET } from './support/layout';
import { startSessionByApi } from './support/live';
import { expectAccessibleState, LONG_TITLE } from './support/phone';
import {
  alerted,
  archivePresentationByApi,
  card,
  deleteByApi,
  SQUARE_IMAGE,
} from './support/presentations';
import {
  ACTIVE_SESSIONS_ROUTE,
  listedSession,
  mockActiveSessions,
  PRESENTER_URL,
  refuseAsRunning,
  signedInHost,
  START_ROUTE,
} from './support/sessions';
import { sendJson } from './support/workspace-mocks';
import { addMember, apiActorOf, callApi, ownerWithWorkspace } from './support/workspaces';

const NOT_SAVED = 'Your latest changes are not saved, so the session was not started.';
const EMPTY = 'This presentation has no slides. Add a slide first.';
const NARROW_EDITOR = 'Editing needs a screen at least 768 pixels wide.';
const LONG_HOST_NAME = 'H'.repeat(50);
const EMPTY_SLIDE = { title: '', body: '' };

const present = (page: Page, title: string) =>
  page.getByRole('button', { name: `Present ${title}`, exact: true });
const strip = (page: Page) => page.getByRole('region', { name: 'Active sessions' });
const notReady = (page: Page) => page.getByRole('dialog', { name: 'Some slides are not ready' });
const running = (page: Page) =>
  page.getByRole('dialog', { name: 'This presentation is already running' });

/** Counts the start requests the page sends. */
function startRequests(page: Page): string[] {
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && START_ROUTE.test(request.url())) sent.push(request.url());
  });
  return sent;
}

/** Holds the matching requests until `release` is called. */
async function hold(page: Page, url: string | RegExp, method: string) {
  const held: Route[] = [];
  await page.route(url, (route) => {
    if (route.request().method() !== method) return route.fallback();
    held.push(route);
  });
  return {
    async received() {
      await expect.poll(() => held.length).toBeGreaterThan(0);
    },
    async release() {
      for (const route of held) await route.continue();
      await page.unroute(url);
    },
  };
}

async function expectTallEnough(page: Page, name: string): Promise<void> {
  const box = await control(page, name).boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(MIN_TAP_TARGET);
}

for (const [label, viewport] of [
  ['320 px', PHONE],
  ['1280 px', DESKTOP],
] as const) {
  test.describe(`Present from the library at ${label} @TEST`, () => {
    test.use({ viewport });

    test('host starts a session from a card with a long title', async ({
      page,
      request,
      baseURL,
    }) => {
      // Given
      const host = await signedInHost(page, request, baseURL);
      await seedPresentation(host.api, host.workspaceId, [{ title: 'Alpha' }], LONG_TITLE);
      await page.goto(host.library);
      const button = present(page, LONG_TITLE);
      await expect(button).toHaveText('Present');
      await expectAccessibleState(page);
      await expectTallEnough(page, `Present ${LONG_TITLE}`);
      const sent = startRequests(page);

      // When
      await button.click();

      // Then
      await expect(page).toHaveURL(PRESENTER_URL);
      expect(sent).toHaveLength(1);
    });

    test('host is offered to return to the running session and sees it in the strip', async ({
      page,
      request,
      baseURL,
    }) => {
      // Given
      const host = await signedInHost(page, request, baseURL);
      const deck = await seedPresentation(
        host.api,
        host.workspaceId,
        [{ title: 'Alpha' }],
        'Running quiz',
      );
      const session = await startSessionByApi(host.api, host.workspaceId, deck.id);
      await page.goto(host.library);

      // Then: the strip
      await expect(strip(page).getByText('0 participants')).toBeVisible();
      await expect(strip(page).getByText(/^Hosted by /)).toBeVisible();
      const back = strip(page).getByRole('link', { name: 'Return to session Running quiz' });
      await expect(back).toHaveAttribute('href', `/w/${host.workspaceId}/s/${session.id}/present`);
      await expectAccessibleState(page);

      // When
      await present(page, 'Running quiz').click();

      // Then
      await expect(running(page)).toBeVisible();
      await expectAccessibleState(page);

      // When
      await running(page).getByRole('button', { name: 'Return to session' }).click();

      // Then
      await expect(page).toHaveURL(new RegExp(`/s/${session.id}/present$`));
    });

    test('only the own one of two running sessions offers a way back', async ({
      page,
      request,
      baseURL,
      newClientContext,
    }) => {
      // Given
      const owner = await ownerWithWorkspace(page, request, baseURL);
      const editor = await addMember({ ...owner, outbox: request, newClientContext }, 'editor');
      const actors = [
        [owner.api, 'Own quiz'],
        [apiActorOf(editor.page, baseURL), 'Other quiz'],
      ] as const;
      for (const [actor, title] of actors) {
        const deck = await seedPresentation(actor, owner.workspace.id, [{ title: 'Alpha' }], title);
        await startSessionByApi(actor, owner.workspace.id, deck.id);
      }

      // When
      await page.goto(`/w/${owner.workspace.id}`);

      // Then
      await expect(strip(page).getByRole('listitem')).toHaveCount(2);
      await expect(strip(page).getByText(`Hosted by ${editor.displayName}`)).toBeVisible();
      await expect(strip(page).getByRole('link')).toHaveCount(1);
      await expect(
        strip(page).getByRole('link', { name: 'Return to session Own quiz' }),
      ).toBeVisible();
      await expectAccessibleState(page);
    });

    test('host picks a slide that is not ready and edits it', async ({
      page,
      request,
      baseURL,
    }) => {
      // Given
      const host = await signedInHost(page, request, baseURL);
      const deck = await seedPresentation(
        host.api,
        host.workspaceId,
        [{ title: 'Alpha' }, EMPTY_SLIDE, { title: 'Gamma' }, EMPTY_SLIDE],
        'Draft quiz',
      );
      await page.goto(host.library);

      // When
      await present(page, 'Draft quiz').click();

      // Then
      await expect(notReady(page).getByRole('link')).toHaveText(['Slide 2', 'Slide 4']);
      await expectAccessibleState(page);

      // When
      await notReady(page).getByRole('link', { name: 'Slide 4' }).click();

      // Then
      await expect(page).toHaveURL(new RegExp(`/p/${deck.id}\\?slide=${deck.slideIds[3] ?? ''}$`));
      await expect(slideButton(page, 4, 'Untitled slide')).toHaveAttribute('aria-current', 'true');
      await expect(strip(page)).toHaveCount(0);
    });
  });
}

test.describe('Present is refused @TEST', () => {
  test.use({ viewport: PHONE });

  test('host of a presentation without slides is told to add one', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const host = await signedInHost(page, request, baseURL);
    const deck = await seedPresentation(
      host.api,
      host.workspaceId,
      [{ title: 'Alpha' }],
      'Empty quiz',
    );
    await callApi(
      host.api,
      'DELETE',
      `/api/workspaces/${host.workspaceId}/presentations/${deck.id}/slides/${deck.slideIds[0] ?? ''}`,
      undefined,
      { 'If-Match': String(deck.version) },
    );
    await page.goto(host.library);

    // When
    await present(page, 'Empty quiz').click();

    // Then
    await expect(alerted(page, EMPTY)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${host.library}$`));
    await expectAccessibleState(page);
  });

  test('host is told why a start failed, and a deleted card disappears', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const host = await signedInHost(page, request, baseURL);
    const deck = await seedPresentation(
      host.api,
      host.workspaceId,
      [{ title: 'Alpha' }],
      'Gone quiz',
    );
    await page.goto(host.library);
    await page.route(START_ROUTE, (route) => route.abort());

    // When the network fails
    await present(page, 'Gone quiz').click();

    // Then
    await expect(alerted(page, 'Something went wrong. Try again.')).toBeVisible();

    // When the presentation was deleted meanwhile
    await page.unroute(START_ROUTE);
    await archivePresentationByApi(host.api, host.workspaceId, deck.id);
    await deleteByApi(host.api, host.workspaceId, deck.id);
    await present(page, 'Gone quiz').click();

    // Then
    await expect(alerted(page, 'This presentation no longer exists.')).toBeVisible();
    await expect(card(page, 'Gone quiz')).toHaveCount(0);
  });

  test('host is told that the earlier session has just ended', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const host = await signedInHost(page, request, baseURL);
    await seedPresentation(host.api, host.workspaceId, [{ title: 'Alpha' }], 'Old session');
    await refuseAsRunning(page, randomUUID());
    await page.goto(host.library);

    // When
    await present(page, 'Old session').click();

    // Then
    await expect(
      alerted(page, 'The earlier session has just ended. Choose Present again.'),
    ).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('member sees that a host with a long name is running it', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const host = await signedInHost(page, request, baseURL);
    await seedPresentation(host.api, host.workspaceId, [{ title: 'Alpha' }], 'Taken quiz');
    const other = listedSession({ title: LONG_TITLE, hostName: LONG_HOST_NAME });
    await mockActiveSessions(page, [other]);
    await refuseAsRunning(page, other.id);
    await page.goto(host.library);
    await expect(strip(page).getByText(`Hosted by ${LONG_HOST_NAME}`)).toBeVisible();
    await expect(strip(page).getByText('1 participant')).toBeVisible();
    await expect(strip(page).getByRole('link')).toHaveCount(0);
    await expectAccessibleState(page);

    // When
    await present(page, 'Taken quiz').click();

    // Then
    await expect(running(page)).toContainText(
      `${LONG_HOST_NAME} is running this presentation. You can start it when that session has ended.`,
    );
    await expect(running(page).getByRole('button')).toHaveText(['Close']);
    await expectAccessibleState(page);
  });

  test('host can retry the active sessions that could not load', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const host = await signedInHost(page, request, baseURL);
    await seedPresentation(host.api, host.workspaceId, [{ title: 'Alpha' }], 'Listed quiz');
    await page.route(ACTIVE_SESSIONS_ROUTE, (route) =>
      sendJson(route, 500, { error: { code: 'internal_error', message: 'Mocked answer.' } }),
    );

    // When
    await page.goto(host.library);

    // Then
    await expect(strip(page).getByText('We could not load the active sessions.')).toBeVisible();
    await expect(card(page, 'Listed quiz')).toBeVisible();
    await expectAccessibleState(page);

    // When
    await page.unroute(ACTIVE_SESSIONS_ROUTE);
    await strip(page).getByRole('button', { name: 'Try again' }).click();

    // Then: no active session, no strip
    await expect(strip(page)).toHaveCount(0);
  });

  test('second choice while starting sends nothing', async ({ page, request, baseURL }) => {
    // Given
    const host = await signedInHost(page, request, baseURL);
    await seedPresentation(host.api, host.workspaceId, [{ title: 'Alpha' }], 'Slow quiz');
    await page.goto(host.library);
    const sent = startRequests(page);
    const start = await hold(page, START_ROUTE, 'POST');

    // When
    await present(page, 'Slow quiz').click();
    await start.received();
    await control(page, 'Starting...').press('Enter');

    // Then
    await expect(control(page, 'Starting...')).toHaveAttribute('aria-disabled', 'true');
    await expectAccessibleState(page);

    // When
    await start.release();

    // Then
    await expect(page).toHaveURL(PRESENTER_URL);
    expect(sent).toHaveLength(1);
  });
});

test.describe('Roles and the running session @TEST', () => {
  test('another editor and a viewer see it without a way to control it', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given
    const owner = await ownerWithWorkspace(page, request, baseURL);
    const deck = await seedPresentation(
      owner.api,
      owner.workspace.id,
      [{ title: 'Alpha' }],
      'Team quiz',
    );
    await startSessionByApi(owner.api, owner.workspace.id, deck.id);
    const invite = { ...owner, outbox: request, newClientContext };
    const editor = await addMember(invite, 'editor');
    const viewer = await addMember(invite, 'viewer');
    const library = `/w/${owner.workspace.id}`;

    // When the other editor chooses Present
    await editor.page.goto(library);
    await expect(strip(editor.page).getByText(/^Hosted by /)).toBeVisible();
    await expect(strip(editor.page).getByRole('link')).toHaveCount(0);
    await present(editor.page, 'Team quiz').click();

    // Then
    await expect(running(editor.page)).toContainText('is running this presentation.');
    await expect(running(editor.page).getByRole('button')).toHaveText(['Close']);

    // When the viewer opens the library and the editor
    await viewer.page.goto(library);

    // Then
    await expect(strip(viewer.page).getByText('Team quiz')).toBeVisible();
    await expect(strip(viewer.page).getByRole('link')).toHaveCount(0);
    await expect(card(viewer.page, 'Team quiz')).toBeVisible();
    await expect(viewer.page.getByRole('button', { name: /^Present/ })).toHaveCount(0);
    await viewer.page.goto(deck.path);
    await expect(viewer.page.getByRole('heading', { level: 1, name: 'Team quiz' })).toBeVisible();
    await expect(viewer.page.getByRole('button', { name: /^Present/ })).toHaveCount(0);
  });

  test('strip picks up a new session when the window gets the focus', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const host = await signedInHost(page, request, baseURL);
    const deck = await seedPresentation(
      host.api,
      host.workspaceId,
      [{ title: 'Alpha' }],
      'Later quiz',
    );
    const listed = page.waitForResponse((response) => ACTIVE_SESSIONS_ROUTE.test(response.url()));
    await page.goto(host.library);
    await listed;
    await expect(card(page, 'Later quiz')).toBeVisible();
    await expect(strip(page)).toHaveCount(0);
    await startSessionByApi(host.api, host.workspaceId, deck.id);

    // When
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));

    // Then
    await expect(strip(page).getByText('Later quiz')).toBeVisible();
  });
});

for (const [label, viewport] of [
  ['320 px', PHONE],
  ['767 px', { width: 767, height: 800 }],
  ['768 px', TABLET],
] as const) {
  test.describe(`Present in the editor at ${label} @TEST`, () => {
    test.use({ viewport });

    test('host starts a session from the editor bar', async ({ page, request, baseURL }) => {
      // Given
      const host = await signedInHost(page, request, baseURL);
      const deck = await seedPresentation(host.api, host.workspaceId, [{ title: 'Alpha' }]);
      await page.goto(deck.path);
      await expect(control(page, 'Present')).toBeVisible();
      await expectAccessibleState(page);
      await expectTallEnough(page, 'Present');

      // When
      await control(page, 'Present').click();

      // Then
      await expect(page).toHaveURL(PRESENTER_URL);
    });
  });
}

for (const [width, narrow] of [
  [767, true],
  [768, false],
] as const) {
  test.describe(`Editor opened from a not-ready link at ${width} px @TEST`, () => {
    test.use({ viewport: { width, height: 900 } });

    test('selects the slide named in the URL', async ({ page, request, baseURL }) => {
      // Given
      const host = await signedInHost(page, request, baseURL);
      const deck = await seedPresentation(host.api, host.workspaceId, [
        { title: 'Alpha' },
        EMPTY_SLIDE,
      ]);
      await page.goto(host.library);
      await present(page, 'Quiz').click();

      // When
      await notReady(page).getByRole('link', { name: 'Slide 2' }).click();

      // Then
      await expect(page).toHaveURL(new RegExp(`\\?slide=${deck.slideIds[1] ?? ''}$`));
      await expect(slideButton(page, 2, 'Untitled slide')).toHaveAttribute('aria-current', 'true');
      await expect(page.getByText(NARROW_EDITOR)).toHaveCount(narrow ? 1 : 0);
      await expectAccessibleState(page);
    });
  });
}

test.describe('Present in the editor @TEST', () => {
  test('unknown slide in the URL selects the first slide', async ({ page, request, baseURL }) => {
    // Given
    const host = await signedInHost(page, request, baseURL);
    const deck = await seedPresentation(host.api, host.workspaceId, [
      { title: 'Alpha' },
      { title: 'Beta' },
    ]);

    // When
    await page.goto(`${deck.path}?slide=${randomUUID()}`);

    // Then
    await expect(slideButton(page, 1, 'Alpha')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  });

  test('not-ready link selects the slide and focuses its entry', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const host = await signedInHost(page, request, baseURL);
    const deck = await seedPresentation(host.api, host.workspaceId, [
      { title: 'Alpha' },
      { title: 'Beta' },
      EMPTY_SLIDE,
    ]);
    await page.goto(deck.path);
    await control(page, 'Present').click();

    // When
    await notReady(page).getByRole('link', { name: 'Slide 3' }).click();

    // Then
    await expect(notReady(page)).toBeHidden();
    await expect(slideButton(page, 3, 'Untitled slide')).toBeFocused();
    await expect(slideButton(page, 3, 'Untitled slide')).toHaveAttribute('aria-current', 'true');
  });

  test('unsaved edit is saved before the session starts', async ({ page, request, baseURL }) => {
    // Given
    const host = await signedInHost(page, request, baseURL);
    const deck = await seedPresentation(host.api, host.workspaceId, [{ title: 'Alpha' }]);
    await page.goto(deck.path);
    const sent = startRequests(page);
    const save = await hold(page, /\/slides\/[^/]+$/, 'PATCH');
    await field(page, 'Title').last().fill('Changed');

    // When
    await control(page, 'Present').click();
    await save.received();

    // Then
    await expect(control(page, 'Saving...')).toBeVisible();
    expect(sent).toHaveLength(0);

    // When
    const saved = responseTo(page, 'PATCH', SLIDE_PATH);
    await save.release();
    expect((await saved).status()).toBe(200);

    // Then
    await expect(page).toHaveURL(PRESENTER_URL);
    expect(sent).toHaveLength(1);
    // The lobby names the first slide, so the title reached the server before the session started.
    await expect(page.getByRole('main').getByText('Changed', { exact: true })).toBeVisible();
  });

  test('running image upload is saved on the slide before the start request', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const host = await signedInHost(page, request, baseURL);
    const deck = await seedPresentation(host.api, host.workspaceId, [{ title: 'Alpha' }]);
    await page.goto(deck.path);
    const sent = startRequests(page);
    const upload = await hold(page, /\/images$/, 'POST');
    await page.getByLabel('Add image').setInputFiles(SQUARE_IMAGE);
    await upload.received();

    // When
    await control(page, 'Present').click();

    // Then
    await expect(control(page, 'Saving...')).toBeVisible();
    expect(sent).toHaveLength(0);

    // When
    const attached = responseTo(page, 'PATCH', SLIDE_PATH);
    await upload.release();
    expect((await attached).status()).toBe(200);

    // Then: the image has no alt text yet, so the server calls the slide not ready
    await expect(notReady(page).getByRole('link')).toHaveText(['Slide 1']);
    expect(sent).toHaveLength(1);
  });

  test('changes that cannot be saved start no session', async ({ page, request, baseURL }) => {
    // Given
    await page.clock.install();
    const host = await signedInHost(page, request, baseURL);
    const deck = await seedPresentation(host.api, host.workspaceId, [{ title: 'Alpha' }]);
    await page.goto(deck.path);
    const sent = startRequests(page);
    const save = await hold(page, /\/slides\/[^/]+$/, 'PATCH');
    await field(page, 'Title').last().fill('Changed');
    await control(page, 'Present').click();
    await expect(control(page, 'Saving...')).toBeVisible();
    await expectAccessibleState(page);

    // When
    await page.clock.runFor(5_000);

    // Then
    await expect(alerted(page, NOT_SAVED)).toBeVisible();
    await expect(control(page, 'Present')).toBeVisible();
    expect(sent).toHaveLength(0);
    await expectAccessibleState(page);
    await save.release();
  });
});
