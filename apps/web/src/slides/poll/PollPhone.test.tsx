import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIo, latestSocket, sockets } from '../../test/fakeSocket';
import { SESSION_ID, SLIDE_ONE, SLIDE_TWO, slideState } from '../../test/liveFixtures';
import { renderApp } from '../../test/renderApp';

vi.mock('socket.io-client', () => ({
  io: (url: string, options: unknown) => fakeIo(url, options),
}));

const options = [
  { id: 'a', text: 'Sea' },
  { id: 'b', text: 'City' },
  { id: 'c', text: 'Forest' },
];
const single = { title: 'Where next?', multiple: false, options };
const several = { ...single, multiple: true };

type Options = Parameters<typeof slideState>[0];

const poll = (given: Options = {}) =>
  slideState({ type: 'poll', config: single, phase: 'open', ...given });
const vote = (...optionIds: string[]) => ({ optionIds });

function join(state: unknown = poll()) {
  const user = userEvent.setup();
  renderApp(`/live/${SESSION_ID}`);
  latestSocket().accept(state);
  return user;
}

const next = (given: Options) => latestSocket().send('state', poll(given));
const reply = (index: number, ack: unknown) => latestSocket().emitted[index]!.reply(ack);
const ok = (index = 0) => reply(index, { ok: true });
const fail = (index = 0, error = 'rate_limited') => reply(index, { ok: false, error });
const sent = () => latestSocket().emitted.map(({ message }) => message);
const sentIds = () =>
  latestSocket().emitted.map(
    ({ message }) => (message as { payload: { optionIds: string[] } }).payload.optionIds,
  );
const results = (value: unknown) =>
  latestSocket().send('results', { slideId: SLIDE_ONE, results: value });

/** An option by its text; the name of the stored one also holds the mark. */
const option = (text: string) =>
  screen.getByRole('button', { name: new RegExp(`^${text}( Your vote)?$`) });
const pressed = () =>
  screen.queryAllByRole('button', { pressed: true }).map((button) => button.textContent.trim());
const marked = () =>
  options
    .map(({ text }) => text)
    .filter((text) => screen.queryByRole('button', { name: `${text} Your vote` }) !== null);
const voteButton = () => screen.getByRole('button', { name: /^(Vote|Change vote)$/ });
const group = () => screen.getByRole('group', { name: 'Where next?' });
const received = () => screen.queryByText('Vote received');
const rows = () => screen.queryAllByRole('listitem').map((item) => item.textContent);
const announced = () => screen.getByTestId('announcer').textContent;

beforeEach(() => {
  sockets.length = 0;
});

describe('single choice (AC-1, AC-3)', () => {
  it('sends the activated option once and has no vote button or hint', async () => {
    const user = join();

    await user.click(option('Sea'));
    await user.click(option('City'));

    expect(sent()).toEqual([{ slideId: SLIDE_ONE, payload: vote('a') }]);
    expect(screen.queryByRole('button', { name: /vote/i })).not.toBeInTheDocument();
    expect(screen.queryByText('You can choose more than one.')).not.toBeInTheDocument();
  });

  it('selects and locks while sending, keeping the mark on the stored vote', async () => {
    const user = join(poll({ response: vote('a') }));

    await user.click(option('City'));

    expect(pressed()).toEqual(['City']);
    expect(marked()).toEqual(['Sea']);
    for (const { text } of options) expect(option(text)).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Sending...')).toBeInTheDocument();
    expect(received()).not.toBeInTheDocument();
    expect(option('City')).toHaveFocus();
  });

  it('claims nothing before the ack or a state', async () => {
    const user = join();

    await user.click(option('Sea'));

    expect(marked()).toEqual([]);
    expect(received()).not.toBeInTheDocument();
  });

  it('marks only the new option after the ack and confirms in the status region', async () => {
    const user = join(poll({ response: vote('a') }));
    await user.click(option('City'));

    await ok();

    expect(pressed()).toEqual(['City Your vote']);
    expect(marked()).toEqual(['City']);
    // All the visible text is in the name (WCAG 2.5.3).
    expect(option('City')).toHaveAccessibleName('City Your vote');
    expect(option('Sea')).toHaveAccessibleName('Sea');
    expect(received()?.closest('[role="status"]')).not.toBeNull();
    expect(option('City')).not.toHaveAttribute('aria-disabled');
    expect(option('City')).toHaveFocus();
    expect(screen.queryByText('Answer received')).not.toBeInTheDocument();
  });

  it('sends nothing when the stored vote is activated again', async () => {
    const user = join(poll({ response: vote('a') }));

    await user.click(option('Sea'));

    expect(sent()).toEqual([]);
    expect(marked()).toEqual(['Sea']);
  });

  it.each(['open', 'closed'] as const)('shows a stored vote after a load in %s', (phase) => {
    join(poll({ phase, response: vote('b') }));

    expect(marked()).toEqual(['City']);
    expect(received()).toBeInTheDocument();
  });

  it('confirms an unreadable stored vote without a mark and takes another', async () => {
    const user = join(poll({ response: 'x' }));
    expect(received()).toBeInTheDocument();
    expect(marked()).toEqual([]);

    await user.click(option('Sea'));

    expect(sentIds()).toEqual([['a']]);
    expect(marked()).toEqual([]);
  });

  it('never sends on arrow keys and sends with Enter and Space', async () => {
    const user = join();
    option('Sea').focus();

    await user.keyboard('{ArrowDown}{ArrowRight}{ArrowUp}');
    expect(sent()).toEqual([]);
    await user.keyboard('{Enter}');
    await ok();
    await user.tab();
    await user.keyboard(' ');

    expect(sentIds()).toEqual([['a'], ['b']]);
  });
});

describe('several choices (AC-2)', () => {
  const start = (given: Options = {}) => join(poll({ config: several, ...given }));

  it('toggles without sending and sends the selection in config order', async () => {
    const user = start();

    await user.click(option('Forest'));
    await user.click(option('Sea'));
    await user.click(option('City'));
    await user.click(option('City'));
    expect(sent()).toEqual([]);
    await user.click(voteButton());

    expect(screen.getByText('You can choose more than one.')).toBeInTheDocument();
    expect(sentIds()).toEqual([['a', 'c']]);
    expect(voteButton()).toHaveAttribute('aria-disabled', 'true');
    expect(voteButton()).toHaveFocus();
  });

  it('sends nothing with an empty selection, also over a stored vote', async () => {
    const user = start({ response: vote('a') });
    await user.click(option('Sea'));

    await user.click(voteButton());

    expect(voteButton()).toHaveAttribute('aria-disabled', 'true');
    expect(sent()).toEqual([]);
    expect(marked()).toEqual(['Sea']);
  });

  it('enables "Change vote" only for a selection that differs from the stored vote', async () => {
    const user = start({ response: vote('a') });
    expect(voteButton()).toHaveTextContent('Change vote');
    expect(voteButton()).toHaveAttribute('aria-disabled', 'true');

    await user.click(option('City'));
    expect(voteButton()).not.toHaveAttribute('aria-disabled');
    await user.click(option('City'));

    expect(voteButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('reads "Change vote" after the ack and follows a newer stored vote', async () => {
    const user = start();
    await user.click(option('Sea'));
    await user.click(voteButton());

    await ok();
    expect(voteButton()).toHaveTextContent('Change vote');
    next({ seq: 3, config: several, response: vote('b') });

    expect(marked()).toEqual(['City']);
    expect(option('City')).toHaveAttribute('aria-pressed', 'true');
    expect(option('Sea')).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps an unsent selection over an open state and drops it when voting closes', async () => {
    const user = start({ response: vote('a') });
    await user.click(option('City'));

    next({ seq: 3, config: several, response: vote('a') });
    expect(option('City')).toHaveAttribute('aria-pressed', 'true');
    next({ seq: 4, config: several, phase: 'closed', response: vote('a') });

    expect(option('City')).toHaveAttribute('aria-pressed', 'false');
    expect(option('Sea')).toHaveAttribute('aria-pressed', 'true');
    expect(sent()).toEqual([]);
  });
});

describe('a failed vote (AC-4)', () => {
  it('returns a single choice to the stored vote and shows only the alert', async () => {
    const user = join(poll({ response: vote('a') }));
    await user.click(option('City'));

    await fail();

    expect(screen.getByRole('alert')).toHaveTextContent('Too many attempts.');
    expect(marked()).toEqual(['Sea']);
    expect(option('Sea')).toHaveAttribute('aria-pressed', 'true');
    expect(option('City')).toHaveAttribute('aria-pressed', 'false');
    expect(option('City')).not.toHaveAttribute('aria-disabled');
    expect(option('City')).toHaveFocus();
    expect(received()).not.toBeInTheDocument();
  });

  it('resends the stored vote while the alert shows, which then goes', async () => {
    const user = join(poll({ response: vote('a') }));
    await user.click(option('City'));
    await fail();

    await user.click(option('Sea'));

    expect(sentIds()).toEqual([['b'], ['a']]);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps a failed selection of several, and sends it even when it equals the stored vote', async () => {
    const user = join(poll({ config: several, response: vote('a') }));
    await user.click(option('City'));
    await user.click(voteButton());
    await fail();
    expect(option('City')).toHaveAttribute('aria-pressed', 'true');

    await user.click(option('City'));
    await user.click(voteButton());

    expect(sentIds()).toEqual([['a', 'b'], ['a']]);
  });

  it('keeps a pending selection of several over a slide change and back, then its failure', async () => {
    const given = { config: several, response: vote('a') };
    const user = join(poll(given));
    await user.click(option('City'));
    await user.click(voteButton());
    next({ seq: 3, config: several, slideId: SLIDE_TWO });
    next({ seq: 4, ...given });

    await fail();

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(option('Sea')).toHaveAttribute('aria-pressed', 'true');
    expect(option('City')).toHaveAttribute('aria-pressed', 'true');
    expect(marked()).toEqual(['Sea']);
  });

  it('marks nothing after a failed first vote', async () => {
    const user = join();
    await user.click(option('Sea'));

    await fail();

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(marked()).toEqual([]);
    expect(pressed()).toEqual([]);
  });

  it('keeps the alert while a state still holds the old vote', async () => {
    const user = join(poll({ response: vote('a') }));
    await user.click(option('City'));
    await fail();

    next({ seq: 3, response: vote('a') });

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(received()).not.toBeInTheDocument();
  });

  it('drops the alert when a state holds the attempted vote', async () => {
    const user = join(poll({ response: vote('a') }));
    await user.click(option('City'));
    await fail();

    next({ seq: 3, response: vote('b') });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(marked()).toEqual(['City']);
    expect(received()).toBeInTheDocument();
  });

  it('stays locked while a state holds the old vote', async () => {
    const user = join(poll({ response: vote('a') }));
    await user.click(option('City'));

    next({ seq: 3, response: vote('a') });

    expect(screen.getByText('Sending...')).toBeInTheDocument();
    expect(option('Sea')).toHaveAttribute('aria-disabled', 'true');
  });

  it('ends sending on a state with the attempted vote and ignores a later failure', async () => {
    const user = join(poll({ response: vote('a') }));
    await user.click(option('City'));

    next({ seq: 3, response: vote('b') });
    expect(screen.queryByText('Sending...')).not.toBeInTheDocument();
    await fail();

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(marked()).toEqual(['City']);
  });

  it('shows no alert and no lock for a late failure of an earlier slide', async () => {
    const quiz = { type: 'quiz', config: single };
    const user = join(poll(quiz));
    await user.click(screen.getByRole('button', { name: 'A: Sea' }));
    next({ seq: 3, slideId: SLIDE_TWO });

    await fail();

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(option('Sea')).not.toHaveAttribute('aria-disabled');
  });
});

describe('the control in use (AC-14)', () => {
  afterEach(() => {
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it.each([
    ['an option', single, ['City'], () => option('City')],
    ['the vote button', several, ['City', 'Vote'], () => voteButton()],
  ])('scrolls %s out from under the confirmation', async (_name, config, clicks, control) => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const user = join(poll({ config }));
    for (const name of clicks) await user.click(option(name));
    scroll.mockClear();

    await ok();

    expect(scroll.mock.contexts).toContain(control());
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
  });
});

describe('closed voting (AC-5)', () => {
  it('shows the question, locked options, the mark and "Voting is closed" once announced', () => {
    join(poll({ config: several, response: vote('a') }));

    next({ seq: 3, config: several, phase: 'closed', response: vote('a') });

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Where next?');
    expect(marked()).toEqual(['Sea']);
    expect(option('City')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('button', { name: /^(Vote|Change vote)$/ })).not.toBeInTheDocument();
    expect(screen.getByText('Voting is closed', { selector: '.live-dock p' })).toBeInTheDocument();
    expect(announced()).toBe('Voting is closed');
    expect(screen.queryByText(/Answers are closed/)).not.toBeInTheDocument();
  });

  it('moves the focus from the vote button to the options group', async () => {
    const user = join(poll({ config: several }));
    await user.click(option('Sea'));
    voteButton().focus();

    next({ seq: 3, config: several, phase: 'closed' });

    expect(group()).toHaveFocus();
    expect(pressed()).toEqual([]);
  });

  it('leaves the focus on an option', () => {
    join();
    option('City').focus();

    next({ seq: 3, phase: 'closed' });

    expect(option('City')).toHaveFocus();
  });

  it('keeps only the earlier vote when the change arrives too late', async () => {
    const user = join(poll({ response: vote('a') }));
    await user.click(option('City'));
    next({ seq: 3, phase: 'closed', response: vote('a') });

    await fail(0, 'answers_closed');

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Answers are closed, so this answer was not counted.',
    );
    expect(pressed()).toEqual(['Sea Your vote']);
    expect(marked()).toEqual(['Sea']);
  });
});

describe('results (AC-7)', () => {
  const reveal = (response: unknown = vote('a')) =>
    next({ seq: 3, phase: 'results', response: response as never });

  it('shows rows with marks, the total and no option buttons', () => {
    join(poll({ response: vote('a') }));
    reveal();

    results({ answered: 2, counts: { a: 2, b: 0, c: 0 } });

    expect(rows()).toEqual(['Sea Your vote Most votes 2 100%', 'City  0 0%', 'Forest  0 0%']);
    expect(screen.getByText('Votes: 2')).toBeInTheDocument();
    expect(screen.queryByRole('button', { pressed: false })).not.toBeInTheDocument();
    expect(announced()).toBe('Results are in');
  });

  it('shows "-" without bars until the results arrive, and marks nothing without a vote', () => {
    join();

    reveal(null);

    expect(rows()).toEqual(['Sea  -', 'City  -', 'Forest  -']);
    expect(screen.getByText('Votes: -')).toBeInTheDocument();
    expect(document.querySelector('.quiz-bar')).toBeNull();
    expect(screen.queryByText('Your vote')).not.toBeInTheDocument();
  });

  it('formats counts of a thousand and more', () => {
    join();
    reveal(null);

    results({ answered: 1200, counts: { a: 1200, b: 0, c: 0 } });

    expect(screen.getByText('Votes: 1,200')).toBeInTheDocument();
    expect(rows()[0]).toBe('Sea  Most votes 1,200 100%');
  });

  it('follows later numbers without announcing them', () => {
    join();
    reveal(null);
    results({ answered: 2, counts: { a: 1, b: 1, c: 0 } });

    results({ answered: 1, counts: { a: 1, b: 0, c: 0 } });

    expect(screen.getByText('Votes: 1')).toBeInTheDocument();
    expect(rows()[1]).toBe('City  0 0%');
    expect(announced()).toBe('Results are in');
  });

  it.each([
    ['an option', () => option('City')],
    ['the vote button', () => voteButton()],
  ])('moves the focus from %s to the results', (_name, control) => {
    join(poll({ config: several }));
    control().focus();

    next({ seq: 3, config: several, phase: 'results' });

    expect(group()).toHaveFocus();
    expect(within(group()).getByRole('list')).toBeInTheDocument();
  });
});

describe('texts and damaged configs (AC-13, AC-15)', () => {
  it('announces "Voting is open" for a new poll', () => {
    join(slideState({ type: 'content', seq: 1 }));

    next({ seq: 2 });

    expect(announced()).toContain('Voting is open');
    expect(announced()).not.toContain('Answers are open');
  });

  it('shows markup as text', () => {
    join(poll({ config: { ...single, options: [{ id: 'a', text: '<b>Sea</b>' }] } }));

    expect(option('<b>Sea</b>')).toBeInTheDocument();
    expect(document.querySelector('b')).toBeNull();
  });

  it.each([undefined, 'true'])('treats multiple %s as single choice', async (multiple) => {
    const user = join(poll({ config: { ...single, multiple } }));

    await user.click(option('Sea'));

    expect(sentIds()).toEqual([['a']]);
  });

  it.each([undefined, 'x', []])('offers no vote button with options %s', (damaged) => {
    join(poll({ config: { multiple: true, title: ' ', options: damaged } }));

    expect(screen.queryByRole('button', { name: /vote/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
  });

  it.each(['open', 'closed', 'results'] as const)('has no axe violations in %s', async (phase) => {
    join(poll({ config: several, phase, response: vote('a') }));

    const report = await axe.run(document.body, {
      rules: { 'color-contrast': { enabled: false } },
    });

    expect(report.violations).toEqual([]);
  });
});
