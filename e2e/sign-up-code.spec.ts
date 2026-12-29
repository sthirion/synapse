import { randomBytes } from 'node:crypto';
import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { confirmFromLink, newHostIdentity, userMenuButton, type Host } from './helpers/host';
import { uniqueEmail } from './helpers/identity';
import { countMessages, waitForMailLink } from './helpers/outbox';
import { PHONE } from './support/layout';
import type { OwnServer } from './support/own-server';
import { expectAccessibleState, FONTS, setFont } from './support/phone';
import { createWorkspace, inviteByApi, neverIssuedToken } from './support/workspaces';

const OPTIONS_PATH = '/api/sign-up-options';
const SIGN_UP_PATH = '/api/auth/sign-up/email';
const HINT = 'The host of this site gives out this code.';
const REFUSED = 'A valid sign-up code is needed. Check the code and try again.';
const EMPTY = 'Enter the sign-up code.';
const TOO_LONG = 'Sign-up code must be at most 100 characters.';
const RATE_LIMITED = 'Too many attempts. Try again later.';
/** The server's limit on refused codes per client address. */
const REFUSAL_LIMIT = 10;

/** A code made for this run; none is stored in the repository. */
const newCode = () => `Code-${randomBytes(12).toString('hex')}`;

const codeField = (page: Page) => page.getByLabel('Sign-up code', { exact: true });
const createAccount = (page: Page) => page.getByRole('button', { name: 'Create account' });

async function startWithCode(server: OwnServer): Promise<string> {
  const code = newCode();
  await server.start({ signUpCode: code });
  return code;
}

/** Opens the sign-up page and waits until the form has the answer about the code. */
async function openSignUp(page: Page, path = '/signup'): Promise<void> {
  const options = page.waitForResponse((response) => response.url().endsWith(OPTIONS_PATH));
  await page.goto(path);
  await options;
}

async function fillAccount(page: Page, host: Host): Promise<void> {
  await page.getByLabel('Email').fill(host.email);
  await page.getByLabel('Display name').fill(host.displayName);
  await page.getByLabel('Password', { exact: true }).fill(host.password);
}

async function expectAccountKept(page: Page, host: Host): Promise<void> {
  await expect(page.getByLabel('Email')).toHaveValue(host.email);
  await expect(page.getByLabel('Display name')).toHaveValue(host.displayName);
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue(host.password);
}

/** The code field is the marked, focused and announced source of the refusal. */
async function expectRefused(page: Page): Promise<void> {
  const field = codeField(page);
  await expect(page.getByRole('alert')).toHaveText(REFUSED);
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAccessibleDescription(`${REFUSED} ${HINT}`);
}

function countSignUpRequests(page: Page): () => number {
  let sent = 0;
  page.on('request', (request) => {
    if (request.url().endsWith(SIGN_UP_PATH)) sent += 1;
  });
  return () => sent;
}

/** A sign-up by API from the context's own client address. */
function signUpByApi(context: BrowserContext, baseURL: string, host: Host, signUpCode: string) {
  return context.request.post(SIGN_UP_PATH, {
    headers: { Origin: baseURL },
    data: {
      email: host.email,
      name: host.displayName,
      password: host.password,
      callbackURL: '/verify-email',
      signUpCode,
    },
  });
}

async function expectAccessibleInBothFonts(page: Page): Promise<void> {
  for (const font of FONTS) {
    await setFont(page, font);
    await expectAccessibleState(page);
  }
  await setFont(page, null);
}

test.describe('Sign-up with a code @TEST', () => {
  test('a visitor gets a required code field and the form holds back an empty or too long code', async ({
    ownServer,
    newClientContext,
  }) => {
    // Given
    await startWithCode(ownServer);
    const page = await (await newClientContext({ baseURL: ownServer.baseURL })).newPage();
    const sent = countSignUpRequests(page);
    const answer = page.waitForResponse((response) => response.url().endsWith(OPTIONS_PATH));

    // When
    await page.goto('/signup');
    const options = await answer;
    await fillAccount(page, newHostIdentity());

    // Then
    expect(await options.json()).toEqual({ codeRequired: true });
    expect(options.headers()['cache-control']).toBe('no-store');
    await expect(codeField(page)).toHaveAttribute('required', '');
    await expect(codeField(page)).toHaveAccessibleDescription(HINT);
    const password = await page.getByLabel('Password', { exact: true }).boundingBox();
    const code = await codeField(page).boundingBox();
    expect(code?.y).toBeGreaterThan(password?.y ?? Number.POSITIVE_INFINITY);

    // When
    await codeField(page).fill('   ');
    await createAccount(page).click();

    // Then
    await expect(page.getByRole('alert')).toHaveText(EMPTY);
    await expect(codeField(page)).toBeFocused();

    // When
    await codeField(page).fill('x'.repeat(101));
    await createAccount(page).click();

    // Then
    await expect(page.getByRole('alert')).toHaveText(TOO_LONG);
    expect(sent()).toBe(0);
  });

  test('a keyboard user is refused, told again on the next refusal and accepted with the code', async ({
    ownServer,
    newClientContext,
  }) => {
    // Given
    const code = await startWithCode(ownServer);
    const context = await newClientContext({ baseURL: ownServer.baseURL, viewport: PHONE });
    const page = await context.newPage();
    const host = newHostIdentity();
    await openSignUp(page);
    await page.getByLabel('Email').focus();
    await page.keyboard.type(host.email);
    await page.keyboard.press('Tab');
    await page.keyboard.type(host.displayName);
    await page.keyboard.press('Tab');
    await page.keyboard.type(host.password);
    // Past the password's show button.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(codeField(page)).toBeFocused();
    await page.keyboard.type(newCode());

    // When
    await page.keyboard.press('Enter');

    // Then
    await expectRefused(page);
    await expectAccountKept(page, host);
    expect(await countMessages(context.request, host.email)).toBe(0);

    // When
    await page.getByRole('alert').evaluate((alert) => alert.setAttribute('data-first', ''));
    await page.keyboard.press('Shift+Tab');
    await expect(codeField(page)).not.toBeFocused();
    await page.keyboard.press('Tab');
    await expect(codeField(page)).toBeFocused();
    await page.keyboard.press('Enter');

    // Then
    // A new alert element is what makes a screen reader announce the same text again.
    await expect(page.locator('[role="alert"]:not([data-first])')).toHaveText(REFUSED);
    await expectRefused(page);

    // When
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(`  ${code}  `);
    await page.keyboard.press('Enter');

    // Then
    await expect(page).toHaveURL(/\/signup\/check-email$/);
    await waitForMailLink(context.request, host.email, 'verify-email');
  });

  test('the page stays accessible at 320 px with the code field and each of its messages', async ({
    ownServer,
    newClientContext,
  }) => {
    // Given
    await startWithCode(ownServer);
    const context = await newClientContext({ baseURL: ownServer.baseURL, viewport: PHONE });
    const page = await context.newPage();
    await openSignUp(page);
    await expect(codeField(page)).toBeVisible();

    // When / Then
    await expectAccessibleInBothFonts(page);

    // When
    await fillAccount(page, newHostIdentity());
    await codeField(page).fill(newCode());
    await createAccount(page).click();

    // Then
    await expectRefused(page);
    await expectAccessibleInBothFonts(page);

    // When
    await codeField(page).fill('x'.repeat(101));
    await createAccount(page).click();

    // Then
    await expect(page.getByRole('alert')).toHaveText(TOO_LONG);
    await expectAccessibleInBothFonts(page);
  });

  test('a visitor over the refusal limit is told to try later and no field is marked', async ({
    ownServer,
    newClientContext,
  }) => {
    // Given
    const code = await startWithCode(ownServer);
    const context = await newClientContext({ baseURL: ownServer.baseURL, viewport: PHONE });
    for (let index = 0; index < REFUSAL_LIMIT; index += 1) {
      const refusal = await signUpByApi(context, ownServer.baseURL, newHostIdentity(), newCode());
      expect(refusal.status()).toBe(403);
    }
    const page = await context.newPage();
    const host = newHostIdentity();
    await openSignUp(page);
    await fillAccount(page, host);
    await codeField(page).fill(code);

    // When
    await createAccount(page).click();

    // Then
    await expect(page.getByRole('alert')).toHaveText(RATE_LIMITED);
    await expect(page.locator('[aria-invalid="true"]')).toHaveCount(0);
    await expectAccountKept(page, host);
    await expect(codeField(page)).toHaveValue(code);
    await expectAccessibleInBothFonts(page);
  });

  test('an invited person signs up from the link without a code and returns to the invitation', async ({
    ownServer,
    newClientContext,
  }) => {
    // Given
    const code = await startWithCode(ownServer);
    const ownerContext = await newClientContext({ baseURL: ownServer.baseURL });
    const ownerPage = await ownerContext.newPage();
    const owner = newHostIdentity();
    await openSignUp(ownerPage);
    await fillAccount(ownerPage, owner);
    await codeField(ownerPage).fill(code);
    await createAccount(ownerPage).click();
    await expect(ownerPage).toHaveURL(/\/signup\/check-email$/);
    const ownerLink = await waitForMailLink(ownerContext.request, owner.email, 'verify-email');
    await confirmFromLink(ownerPage, ownerLink, owner.password);
    await expect(userMenuButton(ownerPage, owner.displayName)).toBeVisible();
    const api = { request: ownerContext.request, baseURL: ownServer.baseURL };
    const workspace = await createWorkspace(api);
    const invitee = newHostIdentity();
    await inviteByApi(api, workspace.id, invitee.email, 'editor');
    const context = await newClientContext({ baseURL: ownServer.baseURL });
    const invitation = await waitForMailLink(
      context.request,
      invitee.email,
      'workspace-invitation',
    );
    const page = await context.newPage();
    await page.goto(invitation);
    const answer = page.waitForResponse((response) => response.url().endsWith(OPTIONS_PATH));
    await page.getByRole('main').getByRole('link', { name: 'Create account' }).click();
    expect(await (await answer).json()).toEqual({ codeRequired: true });

    // When
    await expect(page.getByLabel('Email')).toHaveValue(invitee.email);
    await fillAccount(page, { ...invitee, email: invitee.email.toUpperCase() });
    await expect(codeField(page)).toHaveCount(0);
    await createAccount(page).click();

    // Then
    await expect(page).toHaveURL(/\/signup\/check-email$/);
    const link = await waitForMailLink(context.request, invitee.email, 'verify-email');
    await confirmFromLink(page, link, invitee.password);
    await expect(
      page.getByRole('heading', { level: 1, name: `Join ${workspace.name}` }),
    ).toBeVisible();
  });

  test('a refused invitation link asks for an optional code and accepts it', async ({
    ownServer,
    newClientContext,
  }) => {
    // Given
    const code = await startWithCode(ownServer);
    const context = await newClientContext({ baseURL: ownServer.baseURL });
    const page = await context.newPage();
    const host = newHostIdentity();
    await openSignUp(page, `/signup?next=${encodeURIComponent(`/invite/${neverIssuedToken()}`)}`);
    await fillAccount(page, host);
    await expect(codeField(page)).toHaveCount(0);

    // When
    await createAccount(page).click();

    // Then
    await expectRefused(page);
    await expectAccountKept(page, host);
    await expect(codeField(page)).not.toHaveAttribute('required');
    await expect(codeField(page)).not.toHaveAttribute('aria-required');

    // When
    await codeField(page).fill(code);
    await createAccount(page).click();

    // Then
    await expect(page).toHaveURL(/\/signup\/check-email$/);
  });

  test('an invited person who mistyped the address corrects it and leaves the code empty', async ({
    ownServer,
    newClientContext,
  }) => {
    // Given
    const code = await startWithCode(ownServer);
    const ownerContext = await newClientContext({ baseURL: ownServer.baseURL });
    const owner = newHostIdentity();
    await signUpByApi(ownerContext, ownServer.baseURL, owner, code);
    const ownerPage = await ownerContext.newPage();
    const ownerLink = await waitForMailLink(ownerContext.request, owner.email, 'verify-email');
    await confirmFromLink(ownerPage, ownerLink, owner.password);
    await expect(userMenuButton(ownerPage, owner.displayName)).toBeVisible();
    const api = { request: ownerContext.request, baseURL: ownServer.baseURL };
    const workspace = await createWorkspace(api);
    const invitee = newHostIdentity();
    await inviteByApi(api, workspace.id, invitee.email, 'editor');
    const context = await newClientContext({ baseURL: ownServer.baseURL });
    const invitation = await waitForMailLink(
      context.request,
      invitee.email,
      'workspace-invitation',
    );
    const token = new URL(invitation).pathname.split('/').at(-1) ?? '';
    const page = await context.newPage();
    await openSignUp(page, `/signup?next=${encodeURIComponent(`/invite/${token}`)}`);
    await fillAccount(page, { ...invitee, email: uniqueEmail() });
    await createAccount(page).click();
    await expectRefused(page);

    // When
    await page.getByLabel('Email').fill(invitee.email);
    await createAccount(page).click();

    // Then
    await expect(page).toHaveURL(/\/signup\/check-email$/);
    await waitForMailLink(context.request, invitee.email, 'verify-email');
  });

  const failures = [
    { name: 'a network error', answer: null },
    { name: 'an error status', answer: { status: 500, json: {} } },
    { name: 'an unexpected body', answer: { status: 200, json: { required: 'yes' } } },
  ] as const;

  for (const failure of failures) {
    test(`a visitor can still sign up when the options request ends in ${failure.name}`, async ({
      ownServer,
      newClientContext,
    }) => {
      // Given
      const code = await startWithCode(ownServer);
      const context = await newClientContext({ baseURL: ownServer.baseURL });
      const page = await context.newPage();
      await page.route(`**${OPTIONS_PATH}`, (route) =>
        failure.answer ? route.fulfill(failure.answer) : route.abort(),
      );
      const settled = page.waitForEvent(failure.answer ? 'requestfinished' : 'requestfailed', (r) =>
        r.url().endsWith(OPTIONS_PATH),
      );
      await page.goto('/signup');
      await settled;
      await fillAccount(page, newHostIdentity());
      await expect(codeField(page)).toHaveCount(0);
      await expect(page.getByRole('alert')).toHaveCount(0);

      // When
      await createAccount(page).click();

      // Then
      await expectRefused(page);

      // When
      await codeField(page).fill(code);
      await createAccount(page).click();

      // Then
      await expect(page).toHaveURL(/\/signup\/check-email$/);
    });
  }

  test('a late answer adds the code field without moving the focus or clearing the input', async ({
    ownServer,
    newClientContext,
  }) => {
    // Given
    await startWithCode(ownServer);
    const context = await newClientContext({ baseURL: ownServer.baseURL });
    const page = await context.newPage();
    const host = newHostIdentity();
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    await page.route(`**${OPTIONS_PATH}`, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto('/signup');
    await fillAccount(page, host);
    await expect(codeField(page)).toHaveCount(0);

    // When
    release();

    // Then
    await expect(codeField(page)).toBeVisible();
    await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
    await expectAccountKept(page, host);
  });
});

test.describe('Open sign-up in the rest of the suite @TEST', () => {
  test('the shared server needs no code', async ({ page, request }) => {
    // Given
    const answer = page.waitForResponse((response) => response.url().endsWith(OPTIONS_PATH));

    // When
    await page.goto('/signup');
    await answer;

    // Then
    expect(await (await request.get(OPTIONS_PATH)).json()).toEqual({ codeRequired: false });
    await expect(codeField(page)).toHaveCount(0);
  });

  test('a separate server stays open when the shell sets a code', async ({
    ownServer,
    newClientContext,
  }) => {
    // Given
    const before = process.env.SIGNUP_CODE;
    process.env.SIGNUP_CODE = newCode();

    // When
    try {
      await ownServer.start();
    } finally {
      if (before === undefined) delete process.env.SIGNUP_CODE;
      else process.env.SIGNUP_CODE = before;
    }

    // Then
    const context = await newClientContext({ baseURL: ownServer.baseURL });
    expect(await (await context.request.get(OPTIONS_PATH)).json()).toEqual({ codeRequired: false });
  });
});
