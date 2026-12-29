import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The big screen routes load these lazily. Loading them up front keeps a slow first import, as in a
// full run, out of the time limit of `waitFor`.
import '../pages/DisplayPage';
import '../pages/ScreenPage';
import { createRoutes } from '../routes';
import { DISPLAY_TOKEN, EXCHANGE, displayLobby, displaySlide } from '../test/bigScreenFixtures';
import {
  apiErrorResponse,
  installFetch,
  jsonResponse,
  ok,
  pending,
  signedInAs,
  signedInPerson,
  signedOut,
  type Handler,
} from '../test/fetchMock';
import { fakeIo, latestSocket, sockets } from '../test/fakeSocket';
import {
  ACTIVE,
  END,
  JOHN_ID,
  LINK,
  READ,
  hostLobby,
  hostRoutes,
  hostSlide,
  noActiveSessions,
  participants,
  stubWidth,
} from '../test/hostFixtures';
import { SERVER_NOW, SESSION_ID, SLIDE_ONE, lobbyState, slideState } from '../test/liveFixtures';
import { fixtureRoutes } from '../test/liveViewsFixture';
import { SLIDE_A, fakeEditorApi, image, presentation, slide } from '../test/editorFixtures';
import { QUIZ_ID, listPath, pageResponse, summary } from '../test/presentationFixtures';
import { renderApp } from '../test/renderApp';
import {
  ACME_ID,
  ADA_ID,
  BOB_ID,
  OTHER_ID,
  INVITATION_1,
  TOKEN,
  ada,
  invitation,
  listResponse,
  member,
  membersResponse,
  personal,
  workspace,
  workspaceResponse,
} from '../test/workspaceFixtures';
import { en, type Translation } from './en';
import { i18n } from './index';

vi.mock('socket.io-client', () => ({
  io: (url: string, options: unknown) => fakeIo(url, options),
}));

const OPEN = '⟦';
const CLOSE = '⟧';

function wrapLeaves<T extends object>(node: T): T {
  const wrapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    wrapped[key] =
      typeof value === 'string' ? `${OPEN}${value}${CLOSE}` : wrapLeaves(value as object);
  }
  return wrapped as T;
}

function Boom(): never {
  throw new Error('boom');
}

const pseudo: Translation = wrapLeaves(en);

function isWrapped(text: string): boolean {
  return text.startsWith(OPEN) && text.endsWith(CLOSE);
}

/** Every visible text node, aria-label and title that is not wrapped. */
function unwrappedTexts(): string[] {
  const found: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node.textContent ?? '').trim();
    if (text && !isWrapped(text)) found.push(`text: ${text}`);
  }
  for (const element of document.body.querySelectorAll('[aria-label]')) {
    const label = element.getAttribute('aria-label') ?? '';
    if (!isWrapped(label)) found.push(`aria-label: ${label}`);
  }
  if (!isWrapped(document.title)) found.push(`title: ${document.title}`);
  return found;
}

beforeEach(async () => {
  i18n.addResourceBundle('pseudo', 'translation', pseudo, true, true);
  await i18n.changeLanguage('pseudo');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await i18n.changeLanguage('en');
  i18n.removeResourceBundle('pseudo', 'translation');
});

/** `userData` is what the pages show from the session and the countdown digits. */
function unwrappedBesides(...userData: string[]): string[] {
  return unwrappedTexts().filter((text) => !userData.some((data) => text === `text: ${data}`));
}

const marked = (text: string) => `${OPEN}${text}${CLOSE}`;

describe('join and live strings come from the English file', () => {
  const lookup = 'GET /api/live/codes/482913';
  const found =
    (extra: Record<string, unknown>): Handler =>
    () =>
      jsonResponse(200, { sessionId: SESSION_ID, title: 'Kick-off', ...extra });

  beforeEach(() => {
    sockets.length = 0;
    window.localStorage.clear();
  });

  it.each([
    ['form', found({ joinable: true }), en.live.join.hint],
    ['locked', found({ joinable: false, reason: 'locked' }), en.live.lookup.locked],
    ['full', found({ joinable: false, reason: 'full' }), en.live.lookup.full],
    ['unknown', () => apiErrorResponse(404, 'session_not_found'), en.live.lookup.notFound],
    ['limited', () => apiErrorResponse(429, 'rate_limited'), en.authErrors.rateLimited],
    ['failed', () => apiErrorResponse(500, 'internal_error'), en.live.lookup.failed],
    ['pending', pending, en.live.lookup.loading],
  ])('wraps /j/:code: %s', async (_name, handler, text) => {
    installFetch({ 'GET /api/me': signedOut, [lookup]: handler });

    renderApp({ pathname: '/j/482913', state: { rejoin: true } });
    await screen.findByText(marked(text));

    expect(unwrappedBesides('Kick-off')).toEqual([]);
  });

  it('wraps the join field errors, the submitting button and the removed screen', async () => {
    const user = userEvent.setup();
    installFetch({
      'GET /api/me': signedOut,
      [lookup]: found({ joinable: true }),
      'POST /api/live/join': () => apiErrorResponse(403, 'participant_removed'),
    });
    renderApp('/j/482913');
    const submit = await screen.findByRole('button', { name: marked(en.live.join.submit) });

    await user.click(submit);
    expect(unwrappedBesides('Kick-off')).toEqual([]);
    await user.type(screen.getByRole('textbox'), 'Ada');
    await user.click(submit);
    await screen.findByRole('heading', { name: marked(en.live.removed) });

    expect(unwrappedBesides()).toEqual([]);
  });

  it.each([
    ['connecting', () => undefined],
    ['lobby', () => latestSocket().accept(lobbyState())],
    [
      'slide with countdown',
      () => latestSocket().accept(slideState({ phase: 'open', deadline: SERVER_NOW })),
    ],
    [
      'closed slide with an answer',
      () => latestSocket().accept(slideState({ phase: 'closed', response: 'x' })),
    ],
    ['results', () => latestSocket().accept(slideState({ phase: 'results' }))],
    [
      'reconnecting and out of date',
      () => {
        latestSocket().accept(slideState({ type: 'x' }));
        latestSocket().drop();
      },
    ],
    ['removed', () => latestSocket().refuse('participant_removed')],
    ['ended', () => latestSocket().refuse('session_ended')],
    ['not joined', () => latestSocket().refuse('unauthorized')],
  ])('wraps /live/:sessionId: %s', (_name, arrange) => {
    renderApp(`/live/${SESSION_ID}`);

    arrange();

    expect(unwrappedBesides('Team kick-off', 'Ada', 'Welcome', '0:00')).toEqual([]);
  });

  it('wraps the quiz texts on a phone, from hint to result', async () => {
    const config = {
      title: 'Welcome',
      multiple: true,
      options: [{ id: 'a', text: 'Kick-off', correct: true }],
    };
    const quiz = (
      seq: number,
      phase: 'open' | 'results',
      response: { optionIds: string[] } | null,
    ) => slideState({ seq, type: 'quiz', config, phase, response });
    renderApp(`/live/${SESSION_ID}`);
    latestSocket().accept(quiz(2, 'open', null));
    const user = userEvent.setup();
    const data = ['Team kick-off', 'Welcome', 'Kick-off', 'A', ':'];

    await user.click(screen.getByRole('button', { name: marked(en.live.quiz.submit) }));
    expect(unwrappedBesides(...data)).toEqual([]);
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: marked(en.live.quiz.submit) }));
    expect(unwrappedBesides(...data)).toEqual([]);
    latestSocket().send('state', quiz(3, 'results', { optionIds: ['a'] }));
    latestSocket().send('feedback', {
      slideId: SLIDE_ONE,
      feedback: { correct: false, points: 0 },
    });

    expect(document.querySelector('.quiz-result')).toHaveTextContent(
      marked(en.live.quiz.notCorrect),
    );
    expect(unwrappedBesides(...data)).toEqual([]);
  });

  it('wraps the poll texts on a phone, from hint to results', async () => {
    const config = { title: 'Welcome', multiple: true, options: [{ id: 'a', text: 'Kick-off' }] };
    const poll = (
      seq: number,
      phase: 'open' | 'closed' | 'results',
      response: { optionIds: string[] } | null,
    ) => slideState({ seq, type: 'poll', config, phase, response });
    const data = ['Team kick-off', 'Welcome', 'Kick-off'];
    const shows = (...texts: string[]) => {
      for (const text of texts) expect(screen.getAllByText(marked(text))[0]).toBeInTheDocument();
      expect(unwrappedBesides(...data)).toEqual([]);
    };
    const stored = { optionIds: ['a'] };
    const user = userEvent.setup();
    renderApp(`/live/${SESSION_ID}`);
    latestSocket().accept(slideState({ seq: 1 }));

    latestSocket().send('state', poll(2, 'open', null));
    shows(en.live.poll.open, en.live.poll.hint, en.live.poll.vote);
    await user.click(screen.getByRole('button', { name: 'Kick-off' }));
    await user.click(screen.getByRole('button', { name: marked(en.live.poll.vote) }));
    shows(en.live.quiz.sending);
    await latestSocket().emitted[0]!.reply({ ok: true });
    shows(en.live.poll.change, en.live.poll.yourVote, en.live.poll.received);
    latestSocket().send('state', poll(3, 'closed', stored));
    shows(en.live.poll.closed);
    latestSocket().send('state', poll(4, 'results', stored));
    latestSocket().send('results', {
      slideId: SLIDE_ONE,
      results: { answered: 1, counts: { a: 1 } },
    });

    shows(en.live.poll.yourVote, en.live.poll.votes.replace('{{n}}', marked('1')), '1', '100%');
  });

  it.each([
    ['answers_closed', en.live.answer.closed],
    ['not_current_slide', en.live.answer.moved],
    ['already_answered', en.live.answer.already],
    ['invalid_response', en.live.answer.invalid],
    ['rate_limited', en.live.answer.rateLimited],
    ['forbidden', en.live.answer.failed],
  ])('wraps the answer alert for %s', async (error, text) => {
    renderApp(`/live/${SESSION_ID}`, fixtureRoutes);
    latestSocket().accept(slideState({ type: 'fixture', phase: 'open' }));

    await userEvent.setup().click(screen.getByRole('button', { name: 'Choose A' }));
    await latestSocket().emitted[0]!.reply({ ok: false, error });

    expect(screen.getByRole('alert')).toHaveTextContent(marked(text));
    // The fixture view's own texts are not the app's.
    const view = 'view:{"answer":null,"sending":false,"results":null,"feedback":null}';
    expect(unwrappedBesides('Team kick-off', 'Choose A', view)).toEqual([]);
  });
});

describe('shell strings come from the English file', () => {
  it.each([
    '/',
    '/join',
    '/join/123456',
    '/signin',
    '/signup',
    '/signup/check-email',
    '/verify-email?error=TOKEN_EXPIRED',
    '/verify-email?error=INVALID_TOKEN',
    '/forgot-password',
    '/reset-password?token=abc',
    '/reset-password',
    '/nope',
  ])('wraps every text, aria-label and the title on %s', async (path) => {
    renderApp(path);
    await screen.findByRole('heading', { level: 1 });

    expect(unwrappedTexts()).toEqual([]);
  });

  it('wraps the signed-in menu; only the display name is user data', async () => {
    const user = userEvent.setup();
    installFetch({ 'GET /api/me': signedInAs('Ada') });
    renderApp('/join');

    await user.click(await screen.findByRole('button', { name: 'Ada' }));

    expect(unwrappedTexts()).toEqual(['text: Ada']);
  });

  it('wraps the sign-up validation messages', async () => {
    const user = userEvent.setup();
    renderApp('/signup');

    await user.click(
      await screen.findByRole('button', { name: `${OPEN}${en.signUp.submit}${CLOSE}` }),
    );

    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
    expect(unwrappedTexts()).toEqual([]);
  });

  it('wraps the sign-up code field with each of its messages', async () => {
    const user = userEvent.setup();
    installFetch({
      'GET /api/me': signedOut,
      'GET /api/sign-up-options': () => jsonResponse(200, { codeRequired: true }),
      'POST /api/auth/sign-up/email': () => apiErrorResponse(403, 'sign_up_code_invalid'),
    });
    renderApp('/signup');
    const code = await screen.findByLabelText(marked(en.signUp.codeLabel));
    const press = () => user.click(screen.getByRole('button', { name: marked(en.signUp.submit) }));

    await press();
    expect(screen.getByText(marked(en.authErrors.signUpCodeRequired))).toBeVisible();
    expect(unwrappedTexts()).toEqual([]);

    await user.click(code);
    await user.paste('x'.repeat(101));
    await press();
    expect(screen.getByText(marked(en.authErrors.signUpCodeTooLong))).toBeVisible();

    await user.clear(code);
    await user.type(code, 'wrong-code-123');
    await user.type(screen.getByLabelText(marked(en.signUp.emailLabel)), 'ada@example.com');
    await user.type(screen.getByLabelText(marked(en.signUp.nameLabel)), 'Ada');
    await user.type(
      screen.getByLabelText(marked(en.signUp.passwordLabel)),
      'correct horse battery',
    );
    await press();
    expect(await screen.findByText(marked(en.authErrors.signUpCodeInvalid))).toBeVisible();
    expect(unwrappedTexts()).toEqual([]);
  });

  it('wraps the forgot-password validation message and the neutral result', async () => {
    const user = userEvent.setup();
    installFetch({ 'GET /api/me': signedOut, 'POST /api/auth/request-password-reset': ok });
    renderApp('/forgot-password');
    const submit = await screen.findByRole('button', {
      name: `${OPEN}${en.forgotPassword.submit}${CLOSE}`,
    });

    await user.click(submit);
    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
    expect(unwrappedTexts()).toEqual([]);
    await user.type(screen.getByRole('textbox'), 'ada@example.com');
    await user.click(submit);

    expect(await screen.findByRole('status')).toHaveTextContent(
      `${OPEN}${en.forgotPassword.sent}${CLOSE}`,
    );
    expect(unwrappedTexts()).toEqual([]);
  });

  it('wraps the reset-password validation message', async () => {
    const user = userEvent.setup();
    installFetch({ 'GET /api/me': signedOut });
    renderApp('/reset-password?token=abc');

    await user.click(
      await screen.findByRole('button', { name: `${OPEN}${en.resetPassword.submit}${CLOSE}` }),
    );

    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
    expect(unwrappedTexts()).toEqual([]);
  });

  it('wraps the sign-in page with the password-reset message', async () => {
    installFetch({ 'GET /api/me': signedOut });
    renderApp({ pathname: '/signin', state: { passwordReset: true } });

    await screen.findByRole('textbox');
    expect(screen.getByRole('status')).toHaveTextContent(
      `${OPEN}${en.signIn.passwordReset}${CLOSE}`,
    );
    expect(unwrappedTexts()).toEqual([]);
  });

  it('wraps the account page with a link result and the delete dialog open', async () => {
    const user = userEvent.setup();
    installFetch({ 'GET /api/me': signedInAs('Ada') });
    renderApp('/account?error=TOKEN_EXPIRED');
    await screen.findByRole('heading', { level: 1 });

    await user.click(
      screen.getByRole('button', { name: `${OPEN}${en.account.delete.open}${CLOSE}` }),
    );

    expect(screen.getByRole('dialog')).toBeVisible();
    expect(unwrappedTexts()).toEqual(['text: Ada']);
  });

  it('wraps the account validation and failure messages', async () => {
    const user = userEvent.setup();
    installFetch({ 'GET /api/me': signedInAs('Ada') });
    renderApp('/account');
    await screen.findByRole('heading', { level: 1 });

    await user.click(
      screen.getByRole('button', { name: `${OPEN}${en.account.password.submit}${CLOSE}` }),
    );
    await user.click(
      screen.getByRole('button', { name: `${OPEN}${en.account.email.submit}${CLOSE}` }),
    );

    expect(screen.getAllByRole('alert').length).toBeGreaterThan(1);
    expect(unwrappedTexts()).toEqual(['text: Ada']);
  });

  describe('workspace pages', () => {
    const wrapped = (text: string) => `${OPEN}${text}${CLOSE}`;
    /** Workspace names, display names and emails are user data and stay as they are. */
    const USER_DATA = new Set(['Acme', 'Ada', 'Zeta']);
    function unwrappedBesidesUserData(): string[] {
      return unwrappedTexts().filter((entry) => !USER_DATA.has(entry.replace(/^text: /, '')));
    }

    function installWorkspaces(
      overrides: Readonly<Record<string, Handler>> = {},
      role: 'owner' | 'viewer' = 'owner',
    ) {
      installFetch({
        'GET /api/me': signedInAs('Ada'),
        [`GET ${listPath(ACME_ID)}`]: pageResponse([]),
        [ACTIVE]: noActiveSessions,
        'GET /api/workspaces': listResponse(
          personal,
          workspace({ role }),
          workspace({ id: OTHER_ID, name: 'Zeta' }),
        ),
        [`GET /api/workspaces/${ACME_ID}`]: workspaceResponse(workspace({ role })),
        [`GET /api/workspaces/${ACME_ID}/members`]: membersResponse(ada, member()),
        [`GET /api/workspaces/${OTHER_ID}`]: () => apiErrorResponse(404, 'workspace_not_found'),
        ...overrides,
      });
    }

    /** The edited line is split around `<time>`: it is checked as a whole. */
    function unwrappedBesidesCards(): string[] {
      const lines = [...document.querySelectorAll('.presentation-card__when')];
      expect(lines.length).toBeGreaterThan(0);
      const parts = new Set<string>();
      for (const line of lines) {
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.parentElement === line) parts.add(`text: ${(node.textContent ?? '').trim()}`);
        }
        expect(line.textContent.startsWith(OPEN) && line.textContent.endsWith(CLOSE)).toBe(true);
      }
      return unwrappedBesidesUserData().filter(
        (entry) => !parts.has(entry) && entry !== 'text: Quiz',
      );
    }

    const actionsLabel = () => wrapped(en.presentations.actions.label).replace('{{title}}', 'Quiz');

    it.each([
      ['library', '', 'sort=updated', ['rename', 'copy'] as const],
      ['archive', '/archive', 'archived=true&sort=updated', ['delete'] as const],
    ])('wraps the %s cards, actions and dialogs', async (_label, suffix, query, dialogs) => {
      const user = userEvent.setup();
      const card = summary({ archivedAt: suffix ? '2030-01-02T00:00:00.000Z' : null });
      installWorkspaces({ [`GET ${listPath(ACME_ID, query)}`]: pageResponse([card], 'c1') });
      renderApp(`/w/${ACME_ID}${suffix}`);
      await within(screen.getByRole('main')).findByRole('link', { name: 'Quiz' });

      for (const action of dialogs) {
        await user.click(screen.getByRole('button', { name: actionsLabel() }));
        await user.click(
          screen.getByRole('button', { name: wrapped(en.presentations.actions[action]) }),
        );
        expect(screen.getByRole('dialog')).toBeVisible();
        if (action === 'copy') await screen.findAllByRole('radio');
        expect(unwrappedBesidesCards()).toEqual([]);
        await user.keyboard('{Escape}');
      }
    });

    it('wraps the workspace home page and the open switcher', async () => {
      const user = userEvent.setup();
      installWorkspaces();
      renderApp(`/w/${ACME_ID}`);
      await screen.findByText(wrapped(en.presentations.list.empty));

      await user.click(screen.getByRole('button', { name: 'Acme' }));
      await screen.findByRole('link', { name: new RegExp(`^${wrapped(en.workspace.personal)}`) });

      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    it('wraps the owner settings with the transfer and delete dialogs', async () => {
      const user = userEvent.setup();
      installWorkspaces();
      renderApp(`/w/${ACME_ID}/settings`);
      const select = await screen.findByLabelText(wrapped(en.settings.transfer.selectLabel));
      await user.selectOptions(select, BOB_ID);

      await user.click(screen.getByRole('button', { name: wrapped(en.settings.transfer.submit) }));
      expect(screen.getByRole('dialog')).toBeVisible();
      expect(unwrappedBesidesUserData()).toEqual([]);
      await user.keyboard('{Escape}');
      await user.click(screen.getByRole('button', { name: wrapped(en.settings.delete.open) }));
      await user.click(screen.getByRole('button', { name: wrapped(en.settings.delete.confirm) }));

      expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    it('wraps the read-only settings', async () => {
      installWorkspaces({}, 'viewer');
      renderApp(`/w/${ACME_ID}/settings`);

      expect(await screen.findByText(wrapped(en.settings.ownerOnly))).toBeInTheDocument();
      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    it('wraps the create page with its validation message', async () => {
      const user = userEvent.setup();
      installWorkspaces();
      renderApp('/workspaces/new');

      await user.click(
        await screen.findByRole('button', { name: wrapped(en.createWorkspace.submit) }),
      );

      expect(screen.getByRole('alert')).toHaveTextContent(wrapped(en.workspace.nameRequired));
      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    it('wraps the workspace not-found page', async () => {
      installWorkspaces();
      renderApp(`/w/${OTHER_ID}`);

      await screen.findByRole('heading', {
        level: 1,
        name: wrapped(en.workspace.notFound.heading),
      });

      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    it('wraps the page-not-found content below a workspace', async () => {
      installWorkspaces();
      renderApp(`/w/${ACME_ID}/unknown`);

      await screen.findByRole('heading', { level: 1, name: wrapped(en.notFound.heading) });

      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    it('wraps the access notice', async () => {
      installWorkspaces({
        [`GET /api/workspaces/${ACME_ID}/members`]: () =>
          apiErrorResponse(404, 'workspace_not_found'),
      });
      renderApp(`/w/${ACME_ID}/settings`);

      await waitFor(() =>
        expect(screen.getByText(wrapped(en.workspace.accessChanged))).toBeInTheDocument(),
      );
      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    it('wraps the workspace loading text', async () => {
      installWorkspaces({ [`GET /api/workspaces/${ACME_ID}`]: pending });
      renderApp(`/w/${ACME_ID}`);

      expect(await screen.findByText(wrapped(en.workspace.loading))).toBeInTheDocument();
      expect(unwrappedBesidesUserData().filter((entry) => !entry.startsWith('title:'))).toEqual([]);
    });

    it('wraps the workspace load error and its retry button', async () => {
      installWorkspaces({
        [`GET /api/workspaces/${ACME_ID}`]: () => apiErrorResponse(500, 'internal_error'),
      });
      renderApp(`/w/${ACME_ID}`);

      expect(await screen.findByText(wrapped(en.workspace.loadError))).toBeInTheDocument();
      expect(unwrappedBesidesUserData().filter((entry) => !entry.startsWith('title:'))).toEqual([]);
    });

    it('wraps the switcher loading text', async () => {
      const user = userEvent.setup();
      installWorkspaces({ 'GET /api/workspaces': pending });
      renderApp(`/w/${ACME_ID}`);
      await screen.findByText(wrapped(en.presentations.list.empty));

      await user.click(screen.getByRole('button', { name: 'Acme' }));

      expect(await screen.findByText(wrapped(en.switcher.loading))).toBeInTheDocument();
      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    it('wraps the switcher error and its retry button', async () => {
      const user = userEvent.setup();
      installWorkspaces({ 'GET /api/workspaces': () => apiErrorResponse(500, 'internal_error') });
      renderApp(`/w/${ACME_ID}`);
      await screen.findByText(wrapped(en.presentations.list.empty));

      await user.click(screen.getByRole('button', { name: 'Acme' }));

      expect(await screen.findByText(wrapped(en.switcher.error))).toBeInTheDocument();
      expect(unwrappedBesidesUserData()).toEqual([]);
    });
  });

  describe('members and invitation pages', () => {
    const wrapped = (text: string) => `${OPEN}${text}${CLOSE}`;
    const USER_DATA = new Set([
      'Acme',
      'Ada',
      'Bob',
      'ada@example.com',
      'bob@example.com',
      'newbie@example.com',
      'invited@example.com',
    ]);
    function unwrappedBesidesUserData(): string[] {
      return unwrappedTexts().filter((entry) => !USER_DATA.has(entry.replace(/^text: /, '')));
    }

    function installMembers(role: 'owner' | 'viewer') {
      installFetch({
        'GET /api/me': signedInPerson(role === 'owner' ? ada : member()),
        'GET /api/workspaces': listResponse(personal, workspace({ role })),
        [`GET /api/workspaces/${ACME_ID}`]: workspaceResponse(workspace({ role })),
        [`GET /api/workspaces/${ACME_ID}/members`]: membersResponse(ada, member()),
        [`GET /api/workspaces/${ACME_ID}/invitations`]: () =>
          jsonResponse(200, {
            invitations: [
              invitation({ id: INVITATION_1 }),
              invitation({
                id: INVITATION_1.replace(/1$/, '2'),
                email: 'second@example.com',
                invitedBy: null,
              }),
            ],
          }),
      });
      USER_DATA.add('second@example.com');
    }

    it('wraps the owner view with the remove, revoke and leave dialogs', async () => {
      const user = userEvent.setup();
      installMembers('owner');
      renderApp(`/w/${ACME_ID}/members`);
      await screen.findByRole('heading', { level: 1, name: wrapped(en.members.heading) });
      await screen.findByText('newbie@example.com');

      expect(unwrappedBesidesUserData()).toEqual([]);
      await user.click(
        screen.getByRole('button', {
          name: wrapped(en.members.remove.label).replace('{{name}}', 'Bob'),
        }),
      );
      expect(screen.getByRole('dialog')).toBeVisible();
      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    it('wraps the invite validation message', async () => {
      const user = userEvent.setup();
      installMembers('owner');
      renderApp(`/w/${ACME_ID}/members`);
      await screen.findByText('newbie@example.com');

      await user.click(screen.getByRole('button', { name: wrapped(en.members.invite.submit) }));

      expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    it('wraps the viewer view with the leave dialog', async () => {
      const user = userEvent.setup();
      installMembers('viewer');
      renderApp(`/w/${ACME_ID}/members`);
      await screen.findByRole('heading', { level: 1, name: wrapped(en.members.heading) });
      await screen.findByText('ada@example.com');

      await user.click(screen.getByRole('button', { name: wrapped(en.members.leave.open) }));

      expect(screen.getByRole('dialog')).toBeVisible();
      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    it('wraps the owner text that replaces the leave button', async () => {
      installMembers('owner');
      renderApp(`/w/${ACME_ID}/members`);

      expect(
        await screen.findByText(new RegExp(en.members.leave.ownerText.slice(0, 20))),
      ).toBeInTheDocument();
      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    const preview = {
      workspaceName: 'Acme',
      inviterName: 'Ada',
      role: 'editor',
      email: 'invited@example.com',
      expiresAt: '2030-02-15T12:00:00.000Z',
    };
    function installInvite(
      who: 'out' | 'match' | 'other',
      previewHandler: Handler = () => jsonResponse(200, preview),
      extra: Record<string, Handler> = {},
    ) {
      installFetch({
        'GET /api/me':
          who === 'out'
            ? signedOut
            : signedInPerson(
                who === 'match'
                  ? { userId: 'u', email: 'invited@example.com', displayName: 'Ada' }
                  : ada,
              ),
        [`GET /api/invitations/${TOKEN}`]: previewHandler,
        ...extra,
      });
    }

    it.each([
      ['signed out', 'out', en.invitation.signIn],
      ['signed in with the invited email', 'match', en.invitation.join],
      ['signed in with another email', 'other', en.invitation.signOut],
    ] as const)('wraps the invitation page %s', async (_label, who, control) => {
      installInvite(who);
      renderApp(`/invite/${TOKEN}`);

      await screen.findByText(wrapped(control));

      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    it('wraps the decline dialog and the declined result', async () => {
      const user = userEvent.setup();
      installInvite('out', undefined, {
        'POST /api/invitations/decline': () => new Response(null, { status: 204 }),
      });
      renderApp(`/invite/${TOKEN}`);
      await user.click(await screen.findByRole('button', { name: wrapped(en.invitation.decline) }));
      expect(unwrappedBesidesUserData()).toEqual([]);

      await user.click(screen.getByRole('button', { name: wrapped(en.invitation.declineConfirm) }));

      await screen.findByRole('status');
      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    it.each([
      [
        'the invalid link',
        () => apiErrorResponse(404, 'invitation_not_found'),
        en.invitation.invalid.heading,
      ],
      ['a load failure', () => apiErrorResponse(500, 'internal_error'), en.invitation.loadError],
      ['the rate limit', () => apiErrorResponse(429, 'rate_limited'), en.invitation.rateLimited],
    ])('wraps %s', async (_label, handler, text) => {
      installInvite('out', handler);
      renderApp(`/invite/${TOKEN}`);

      await screen.findByText(wrapped(text));

      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    it('wraps the invalid page for a malformed token', async () => {
      installInvite('out');
      renderApp('/invite/short');

      await screen.findByText(wrapped(en.invitation.invalid.heading));

      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    it('wraps the verify-first message', async () => {
      const user = userEvent.setup();
      installInvite('match', undefined, {
        'POST /api/invitations/accept': () => apiErrorResponse(403, 'email_not_verified'),
      });
      renderApp(`/invite/${TOKEN}`);

      await user.click(await screen.findByRole('button', { name: wrapped(en.invitation.join) }));

      await screen.findByText(wrapped(en.invitation.verifyFirst));
      expect(unwrappedBesidesUserData()).toEqual([]);
    });
  });

  describe('presentation editor', () => {
    const wrapped = (text: string) => `${OPEN}${text}${CLOSE}`;
    const EDITOR_PATH = `/w/${ACME_ID}/p/${QUIZ_ID}`;
    /** Names, the presentation title and slide texts are user data; bare numbers are positions. */
    const USER_DATA = new Set(['Acme', 'Ada', 'Quiz', 'Slide A', 'Slide B', 'Slide C', 'Draft']);
    function unwrappedBesidesUserData(): string[] {
      return unwrappedTexts().filter((entry) => {
        const text = entry.replace(/^text: /, '');
        return !USER_DATA.has(text) && !/^\d+$/.test(text);
      });
    }
    const slidesList = () => screen.findByRole('region', { name: wrapped(en.editor.list.label) });

    it('wraps the editor in edit mode, with an image upload error', async () => {
      const api = fakeEditorApi(presentation([slide(SLIDE_A, { image: image() })]));
      api.upload(() => apiErrorResponse(500, 'internal_error'));
      const user = userEvent.setup();
      renderApp(EDITOR_PATH);
      await slidesList();
      expect(unwrappedBesidesUserData()).toEqual([]);

      await user.upload(
        document.querySelector<HTMLInputElement>('input[type="file"]')!,
        new File(['x'], 'a.png', { type: 'image/png' }),
      );

      await screen.findByText(wrapped(en.editor.image.failed));
      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    it('wraps the read-only editor', async () => {
      fakeEditorApi(presentation(), { role: 'viewer' });
      renderApp(EDITOR_PATH);

      await screen.findByText(wrapped(en.editor.readOnly.viewer));

      expect(unwrappedBesidesUserData()).toEqual([]);
    });

    it('wraps the conflict dialog', async () => {
      const api = fakeEditorApi();
      api.next(() =>
        apiErrorResponse(409, 'version_conflict', [
          {
            path: '',
            message: 'x',
            meta: { currentVersion: 50, updatedBy: null, updatedAt: '2030-03-04T12:00:00.000Z' },
          },
        ]),
      );
      const user = userEvent.setup();
      renderApp(EDITOR_PATH);
      await slidesList();

      await user.type(
        screen.getByRole('textbox', { name: wrapped(en.editor.content.body) }),
        'Draft',
      );
      await screen.findByRole('alertdialog', {}, { timeout: 3000 });

      expect(unwrappedBesidesUserData()).toEqual([]);
    });
  });

  describe('host pages, strip and Present', () => {
    const userData = [
      'Acme',
      'Ada',
      'Quiz',
      'Team kick-off',
      'John',
      'Agenda',
      'Wrap-up',
      'Welcome',
    ];
    /** Besides user data: numbers, the join code, key-free digits of countdown and options. */
    const rest = () =>
      unwrappedBesides(...userData, '482 913', `${window.location.host}/j/482913`).filter(
        (text) => !/^text: \d+$/.test(text),
      );
    const host = (page: 'present' | 'remote', routes: Record<string, Handler> = {}) => {
      hostRoutes(routes);
      renderApp(`/w/${ACME_ID}/s/${SESSION_ID}/${page}`);
    };
    const connected = async (page: 'present' | 'remote') => {
      host(page);
      await waitFor(() => expect(sockets.length).toBeGreaterThan(0));
    };

    beforeEach(() => {
      sockets.length = 0;
      stubWidth(true);
    });

    it.each(['present', 'remote'] as const)('wraps the states of the %s page', async (page) => {
      await connected(page);
      expect(rest()).toEqual([]);

      latestSocket().accept(hostLobby());
      expect(rest()).toEqual([]);
      latestSocket().send(
        'state',
        hostSlide({ phase: 'open', extra: { joinLocked: true, blank: true } }),
      );
      latestSocket().send('participants', participants([JOHN_ID, 'John', 'removed']));
      expect(rest()).toEqual([]);
      latestSocket().send('state', hostSlide({ seq: 3, index: 7, config: {}, nextTitle: null }));
      latestSocket().drop();

      expect(rest()).toEqual([]);
    });

    it.each(['link', 'end'] as const)('wraps the %s dialog and its failure', async (kind) => {
      const user = userEvent.setup();
      host('present', {
        [LINK]: () => apiErrorResponse(500, 'internal_error'),
        [END]: () => apiErrorResponse(500, 'internal_error'),
      });
      await waitFor(() => expect(sockets.length).toBeGreaterThan(0));
      latestSocket().accept(hostSlide());
      const open = kind === 'link' ? en.sessions.host.copyLink : en.sessions.end.confirm;
      const confirm = kind === 'link' ? en.sessions.link.confirm : en.sessions.end.confirm;
      const failed = kind === 'link' ? en.sessions.link.failed : en.sessions.end.failed;

      await user.click(screen.getByRole('button', { name: marked(open) }));
      await user.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: marked(confirm) }),
      );
      await screen.findByText(marked(failed));

      expect(rest()).toEqual([]);
    });

    it.each([
      [404, 'session_not_found', en.sessions.host.notFound],
      [403, 'forbidden', en.sessions.host.notHost],
      [500, 'internal_error', en.sessions.host.loadError],
    ])('wraps the screen of %i %s', async (status, code, heading) => {
      host('present', { [READ]: () => apiErrorResponse(status, code) });

      await screen.findByRole('heading', { name: marked(heading) });

      expect(rest()).toEqual([]);
    });

    it('wraps the dialog of slides that are not ready', async () => {
      const user = userEvent.setup();
      hostRoutes({
        [`GET ${listPath(ACME_ID)}`]: pageResponse([summary()]),
        [`POST /api/workspaces/${ACME_ID}/presentations/${QUIZ_ID}/sessions`]: () =>
          apiErrorResponse(409, 'presentation_not_ready', [
            { path: 'slides', message: 'x', meta: { slideId: SLIDE_A, position: 0 } },
          ]),
      });
      renderApp(`/w/${ACME_ID}`);
      const label = marked(en.sessions.present.buttonLabel).replace('{{title}}', 'Quiz');

      await user.click(await screen.findByRole('button', { name: label }));
      await screen.findByRole('dialog');

      document.querySelector('.presentation-card__when')?.remove();
      expect(rest()).toEqual([]);
    });

    it('wraps the field for a link the clipboard refused', async () => {
      const user = userEvent.setup();
      vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('no'));
      host('present', {
        [LINK]: () => jsonResponse(200, { url: `/display/${'d'.repeat(43)}` }),
      });
      await waitFor(() => expect(sockets.length).toBeGreaterThan(0));
      latestSocket().accept(hostSlide());

      await user.click(screen.getByRole('button', { name: marked(en.sessions.host.copyLink) }));
      await user.click(screen.getByRole('button', { name: marked(en.sessions.link.confirm) }));
      await screen.findByRole('textbox', { name: marked(en.sessions.link.copyThis) });

      expect(rest()).toEqual([]);
    });

    it('wraps the screen of a refused connection', async () => {
      await connected('present');

      latestSocket().refuse('unauthorized');
      await screen.findByRole('heading', { name: marked(en.sessions.host.connectError) });

      expect(rest()).toEqual([]);
    });

    it.each(['host_absent', 'max_duration'] as const)('wraps the ended %s', async (reason) => {
      await connected('present');

      latestSocket().send('ended', { reason });

      expect(screen.getByText(marked(en.sessions.host.reason[reason]))).toBeInTheDocument();
      expect(rest()).toEqual([]);
    });

    it.each([
      ['invalid_command', en.sessions.command.invalid],
      ['rate_limited', en.sessions.command.rateLimited],
      ['forbidden', en.sessions.command.forbidden],
      ['nonsense', en.presentationErrors.generic],
    ])('wraps the alert for %s', async (error, text) => {
      const user = userEvent.setup();
      await connected('remote');
      latestSocket().accept(hostSlide());

      await user.click(screen.getByRole('button', { name: marked(en.sessions.host.next) }));
      await latestSocket().emitted[0]!.reply({ ok: false, error });

      expect(screen.getByRole('alert')).toHaveTextContent(marked(text));
      expect(rest()).toEqual([]);
    });

    it('wraps the narrow notice', async () => {
      stubWidth(false);
      host('present');

      await screen.findByRole('link', { name: marked(en.sessions.narrow.openRemote) });

      expect(rest()).toEqual([]);
    });

    it('wraps the strip and the dialog of a running session', async () => {
      const user = userEvent.setup();
      hostRoutes({
        [`GET ${listPath(ACME_ID)}`]: pageResponse([summary()]),
        [ACTIVE]: () =>
          jsonResponse(200, {
            sessions: [
              {
                id: SESSION_ID,
                title: 'Quiz',
                startedAt: '2030-01-01T00:00:00.000Z',
                joinCode: '482913',
                status: 'live',
                hostUserId: ADA_ID,
                hostName: null,
                participantCount: 2,
              },
            ],
          }),
        [`POST /api/workspaces/${ACME_ID}/presentations/${QUIZ_ID}/sessions`]: () =>
          apiErrorResponse(409, 'session_already_active', [
            { path: 'session', message: 'x', meta: { sessionId: SESSION_ID } },
          ]),
      });
      renderApp(`/w/${ACME_ID}`);
      const label = marked(en.sessions.present.buttonLabel).replace('{{title}}', 'Quiz');

      await user.click(await screen.findByRole('button', { name: label }));
      await screen.findByRole('dialog');

      // The edited line of a card is split around `<time>`; the library tests cover it.
      const card = document.querySelector('.presentation-card__when');
      card?.remove();
      expect(rest()).toEqual([]);
    });
  });

  describe('standings', () => {
    const data = ['Team kick-off', 'Ada', 'Welcome', 'Kick-off', 'Agenda', 'Hello', 'A', ':'];
    const rest = () =>
      unwrappedBesides(...data, '482 913', `${window.location.host}/j/482913`).filter(
        (text) => !/^text: \d+$/.test(text),
      );
    const results = { phase: 'results' } as const;

    beforeEach(() => {
      sockets.length = 0;
    });

    it('wraps the leaderboard and podium of the big screen', async () => {
      installFetch({ [EXCHANGE]: () => jsonResponse(200, { sessionId: SESSION_ID }) });
      renderApp(`/display/${DISPLAY_TOKEN}`);
      await waitFor(() => expect(sockets.length).toBeGreaterThan(0));

      latestSocket().accept(displaySlide({ ...results, extra: { standings: 'leaderboard' } }));
      expect(rest()).toEqual([]);
      latestSocket().send('standings', { view: 'leaderboard', entries: [] });
      expect(rest()).toEqual([]);
      latestSocket().send(
        'state',
        displaySlide({ seq: 3, ...results, extra: { standings: 'podium' } }),
      );
      latestSocket().send('standings', {
        view: 'podium',
        entries: [{ rank: 1, nickname: 'Ada', total: 2 }],
      });

      expect(rest()).toEqual([]);
    });

    it('wraps total, rank and their announcement on a phone', () => {
      renderApp(`/live/${SESSION_ID}`);
      const config = { title: 'Welcome', options: [{ id: 'a', text: 'Kick-off' }] };
      latestSocket().accept(slideState({ type: 'quiz', config, ...results }));

      latestSocket().send('standings', { total: 1200, rank: 2, players: 4 });

      expect(screen.getByTestId('standing-announcer')).not.toBeEmptyDOMElement();
      expect(rest()).toEqual([]);
    });

    it.each(['present', 'remote'] as const)('wraps the controls of the %s page', async (page) => {
      stubWidth(true);
      hostRoutes();
      renderApp(`/w/${ACME_ID}/s/${SESSION_ID}/${page}`);
      await waitFor(() => expect(sockets.length).toBeGreaterThan(0));

      for (const [seq, standings] of [
        [2, 'hidden'],
        [3, 'leaderboard'],
        [4, 'podium'],
      ] as const) {
        const extra = { standings, allowedStandings: ['leaderboard', 'podium'] };
        const state = hostSlide({ seq, ...results, extra });
        if (seq === 2) latestSocket().accept(state);
        else latestSocket().send('state', state);
        expect(
          unwrappedBesides(...data, 'Wrap-up', 'Acme', '482 913').filter(
            (text) => !/^text: \d+$/.test(text),
          ),
        ).toEqual([]);
      }
    });
  });

  describe('big screen', () => {
    const userData = ['Team kick-off', 'Ada', 'Agenda', 'Hello', '482 913', '0:00'];
    const rest = () => unwrappedBesides(...userData, `${window.location.host}/j/482913`);

    beforeEach(() => {
      sockets.length = 0;
      Object.defineProperty(document, 'fullscreenEnabled', {
        configurable: true,
        get: () => true,
      });
      Object.defineProperty(document.documentElement, 'requestFullscreen', {
        configurable: true,
        value: () => Promise.reject(new TypeError('refused')),
      });
    });

    afterEach(() => {
      Reflect.deleteProperty(document, 'fullscreenEnabled');
      Reflect.deleteProperty(document.documentElement, 'requestFullscreen');
    });

    async function open() {
      installFetch({ [EXCHANGE]: () => jsonResponse(200, { sessionId: SESSION_ID }) });
      renderApp(`/display/${DISPLAY_TOKEN}`);
      await waitFor(() => expect(sockets.length).toBeGreaterThan(0));
    }

    it('wraps connecting, the lobby, a slide, blank and reconnecting', async () => {
      await open();
      expect(rest()).toEqual([]);

      latestSocket().accept(displayLobby({ joinLocked: true }));
      latestSocket().send('participants', { count: 0, list: [] });
      expect(rest()).toEqual([]);
      latestSocket().send('participants', {
        count: 41,
        list: Array.from({ length: 41 }, () => ({ nickname: 'Ada' })),
      });
      expect(rest()).toEqual([]);
      await userEvent
        .setup()
        .click(screen.getByRole('button', { name: marked(en.bigScreen.fullScreen) }));
      latestSocket().send(
        'state',
        displaySlide({ phase: 'open', extra: { deadline: SERVER_NOW } }),
      );
      latestSocket().drop();
      expect(rest()).toEqual([]);
      latestSocket().send('state', displaySlide({ seq: 3, extra: { blank: true } }));
      expect(rest()).toEqual([]);
    });

    it('wraps the result rows of a poll', async () => {
      const config = { title: 'Agenda', options: [{ id: 'a', text: 'Hello' }] };
      await open();
      latestSocket().accept(
        displaySlide({
          phase: 'results',
          extra: { slide: { id: SLIDE_ONE, type: 'poll', config, image: null } },
        }),
      );

      latestSocket().send('results', {
        slideId: SLIDE_ONE,
        results: { answered: 1, counts: { a: 1 } },
      });

      expect(screen.getByRole('listitem')).toHaveTextContent(`${marked('1')} ${marked('100%')}`);
      expect(rest()).toEqual([]);
    });

    it.each([
      ['ended', () => latestSocket().refuse('session_ended')],
      ['refused display', () => latestSocket().refuse('unauthorized')],
      ['out of date', () => latestSocket().send('state', {})],
    ])('wraps the %s screen', async (_name, arrange) => {
      await open();

      arrange();

      expect(rest()).toEqual([]);
    });

    it.each([
      ['opening', pending, en.bigScreen.opening],
      ['limited', () => apiErrorResponse(429, 'rate_limited'), en.bigScreen.rateLimited],
      ['failed', () => apiErrorResponse(500, 'internal_error'), en.bigScreen.failed],
    ])('wraps the %s exchange', async (_name, handler, text) => {
      installFetch({ [EXCHANGE]: handler });

      renderApp(`/display/${DISPLAY_TOKEN}`);
      await screen.findByRole('heading', { name: marked(text) });

      expect(rest()).toEqual([]);
    });

    it('wraps the refused host screen', async () => {
      installFetch({ 'GET /api/me': signedInAs('Ada') });

      renderApp(`/w/${ACME_ID}/s/nope/screen`);
      await screen.findByRole('heading', { name: marked(en.bigScreen.refused.heading) });

      expect(rest()).toEqual([]);
    });
  });

  it('wraps the landing page with the deletion message', async () => {
    renderApp({ pathname: '/', state: { accountDeleted: true } });

    expect(await screen.findByRole('status')).toHaveTextContent(
      `${OPEN}${en.landing.accountDeleted}${CLOSE}`,
    );
    expect(unwrappedTexts()).toEqual([]);
  });

  it('wraps the session error', async () => {
    installFetch({ 'GET /api/me': () => apiErrorResponse(500, 'internal_error') });
    renderApp('/verify-email');

    await screen.findByRole('alert');

    expect(unwrappedTexts()).toEqual([]);
  });

  it('wraps the join validation error', async () => {
    const user = userEvent.setup();
    renderApp('/join');

    await user.click(screen.getByRole('button', { name: `${OPEN}${en.join.submit}${CLOSE}` }));

    expect(screen.getByRole('alert')).toHaveTextContent(`${OPEN}${en.join.codeError}${CLOSE}`);
    expect(unwrappedTexts()).toEqual([]);
  });

  it('wraps the error page', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderApp('/', createRoutes([{ path: '/', element: <Boom /> }]));

    expect(
      screen.getByRole('heading', { name: `${OPEN}${en.error.heading}${CLOSE}` }),
    ).toBeInTheDocument();
    expect(unwrappedTexts()).toEqual([]);
  });

  it('detects an unwrapped text so the check is not vacuous', () => {
    document.body.innerHTML = '<p>plain</p>';

    expect(unwrappedTexts()).toContain('text: plain');
  });
});

describe('English file', () => {
  it('keeps the wording of story 5 for the shell', () => {
    expect(en.landing.heading).toBe('Interactive presentations, live');
    expect(en.join.title).toBe('Join a session - Synapse');
    expect(en.notFound.title).toBe('Page not found - Synapse');
  });
});
