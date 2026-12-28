import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIo, latestSocket, sockets } from '../../test/fakeSocket';
import { SERVER_NOW, SESSION_ID, SLIDE_ONE, SLIDE_TWO, slideState } from '../../test/liveFixtures';
import { renderApp } from '../../test/renderApp';

vi.mock('socket.io-client', () => ({
  io: (url: string, options: unknown) => fakeIo(url, options),
}));

const config = {
  title: 'Largest planet?',
  multiple: false,
  options: [
    { id: 'j', text: 'Jupiter' },
    { id: 'm', text: 'Mars' },
  ],
};
const several = { ...config, title: 'Which colours?', multiple: true };
const revealedConfig = {
  ...config,
  options: [
    { id: 'j', text: 'Jupiter', correct: true },
    { id: 'm', text: 'Mars', correct: false },
  ],
};

type Options = Parameters<typeof slideState>[0];

const quiz = (options: Options = {}) =>
  slideState({ type: 'quiz', config, phase: 'open', ...options });

function join(state: unknown = quiz()) {
  const user = userEvent.setup();
  renderApp(`/live/${SESSION_ID}`);
  latestSocket().accept(state);
  return user;
}

const next = (options: Options) => latestSocket().send('state', quiz(options));
const feedback = (value: unknown, slideId = SLIDE_ONE) =>
  latestSocket().send('feedback', { slideId, feedback: value });
const reply = (index: number, ack: unknown) => latestSocket().emitted[index]!.reply(ack);
const sent = () => latestSocket().emitted.map(({ message }) => message);

const option = (name: string) => screen.getByRole('button', { name });
const jupiter = () => option('A: Jupiter');
const mars = () => option('B: Mars');
const box = (name: string) => screen.getByRole('checkbox', { name });
const submit = () => screen.getByRole('button', { name: 'Submit answer' });
const result = () => document.querySelector('.quiz-result')!.textContent;

async function violations() {
  const found = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  return found.violations;
}

beforeEach(() => {
  sockets.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

describe('one correct option (AC-1)', () => {
  it('sends the tapped option once and has no submit button', async () => {
    const user = join();

    await user.click(jupiter());
    await user.click(mars());

    expect(sent()).toEqual([{ slideId: SLIDE_ONE, payload: { optionIds: ['j'] } }]);
    expect(screen.queryByRole('button', { name: 'Submit answer' })).not.toBeInTheDocument();
  });

  it('locks the options, marks the chosen one and says it is sending', async () => {
    const user = join();

    await user.click(jupiter());

    expect(jupiter()).toHaveAttribute('aria-disabled', 'true');
    expect(mars()).toHaveAttribute('aria-disabled', 'true');
    expect(jupiter()).toHaveAccessibleDescription('Your answer');
    expect(mars()).toHaveAccessibleDescription('');
    expect(screen.getByText('Sending...')).toBeInTheDocument();
    expect(screen.queryByText('Answer received')).not.toBeInTheDocument();
  });

  it('removes the mark and allows another try after a refusal', async () => {
    const user = join();
    await user.click(jupiter());

    await reply(0, { ok: false, error: 'rate_limited' });

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Too many attempts. Wait a moment and try again.',
    );
    expect(jupiter()).toHaveAccessibleDescription('');
    expect(jupiter()).not.toHaveAttribute('aria-disabled');
    await user.click(mars());
    expect(sent()).toHaveLength(2);
  });

  it.each(['closed', 'results'] as const)(
    'sends nothing and alerts nothing in %s',
    async (phase) => {
      const user = join(quiz({ phase }));

      await user.click(jupiter());

      expect(jupiter()).toHaveAttribute('aria-disabled', 'true');
      expect(sent()).toEqual([]);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    },
  );
});

describe('several correct options (AC-2)', () => {
  const open = () => join(quiz({ config: several }));

  it('shows checkboxes, the hint and a submit button, and sends nothing on selection', async () => {
    const user = open();

    await user.click(box('A: Jupiter'));

    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    expect(screen.getByText('Select one or more options, then submit.')).toBeInTheDocument();
    expect(box('A: Jupiter')).toBeChecked();
    expect(submit()).toBeInTheDocument();
    expect(sent()).toEqual([]);
  });

  it('submits exactly the selected ids, in config order', async () => {
    const user = open();
    await user.click(box('B: Mars'));
    await user.click(box('A: Jupiter'));

    await user.click(submit());
    await user.click(submit());

    expect(sent()).toEqual([{ slideId: SLIDE_ONE, payload: { optionIds: ['j', 'm'] } }]);
    expect(box('B: Mars')).toHaveAccessibleDescription('Your answer');
  });

  it('leaves out an option that was selected and then deselected', async () => {
    const user = open();
    await user.click(box('A: Jupiter'));
    await user.click(box('B: Mars'));

    await user.click(box('A: Jupiter'));
    expect(box('A: Jupiter')).not.toBeChecked();
    await user.click(submit());

    expect(sent()).toEqual([{ slideId: SLIDE_ONE, payload: { optionIds: ['m'] } }]);
  });

  it('asks for a selection, until one is made', async () => {
    const user = open();

    await user.click(submit());

    expect(screen.getByRole('alert')).toHaveTextContent('Select at least one option.');
    expect(sent()).toEqual([]);
    await user.click(box('A: Jupiter'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the selection when sending fails', async () => {
    const user = open();
    await user.click(box('A: Jupiter'));
    await user.click(submit());

    await reply(0, { ok: false, error: 'rate_limited' });

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(box('A: Jupiter')).toBeChecked();
    expect(box('A: Jupiter')).toHaveAccessibleDescription('');
    await user.click(submit());
    expect(sent()).toHaveLength(2);
  });

  it('marks nothing when answers close over an unsent selection', async () => {
    const user = open();
    await user.click(box('A: Jupiter'));

    next({ seq: 3, config: several, phase: 'closed' });
    await user.click(submit());

    expect(sent()).toEqual([]);
    expect(box('A: Jupiter')).not.toBeChecked();
    expect(box('A: Jupiter')).toHaveAccessibleDescription('');
    expect(box('A: Jupiter')).toHaveAttribute('aria-disabled', 'true');
    expect(submit()).toHaveAttribute('aria-disabled', 'true');
  });

  it('has no axe violations while answering', async () => {
    const user = open();
    await user.click(submit());

    expect(await violations()).toEqual([]);
  });
});

describe('confirmation (AC-3)', () => {
  it('confirms after the ack, in a live region that was there before', async () => {
    const user = join();
    await user.click(jupiter());
    const region = screen
      .getAllByRole('status')
      .find((node) => node.textContent === '' && !node.className);

    await reply(0, { ok: true });

    expect(region).toHaveTextContent('Answer received');
    expect(screen.getAllByText('Answer received')).toHaveLength(1);
    expect(jupiter()).toHaveAccessibleDescription('Your answer');
    expect(jupiter()).toHaveAttribute('aria-disabled', 'true');
  });

  it.each(['open', 'closed'] as const)('shows a stored answer again in %s', (phase) => {
    join(quiz({ phase, response: { optionIds: ['j'] } }));

    expect(screen.getByText('Answer received')).toBeInTheDocument();
    expect(jupiter()).toHaveAccessibleDescription('Your answer');
    expect(jupiter()).toHaveAttribute('aria-disabled', 'true');
  });

  it('locks without a mark on already_answered, until a state brings the answer', async () => {
    const user = join();
    await user.click(mars());

    await reply(0, { ok: false, error: 'already_answered' });

    expect(screen.getByRole('alert')).toHaveTextContent('You already answered this slide.');
    expect(mars()).toHaveAttribute('aria-disabled', 'true');
    expect(mars()).toHaveAccessibleDescription('');
    expect(screen.queryByText('Answer received')).not.toBeInTheDocument();
    next({ seq: 3, response: { optionIds: ['j'] } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(jupiter()).toHaveAccessibleDescription('Your answer');
  });

  it('removes the alert when the state shows that the answer was stored', async () => {
    const user = join();
    await user.click(jupiter());
    await reply(0, { nonsense: true });
    expect(screen.getByRole('alert')).toBeInTheDocument();

    next({ seq: 3, response: { optionIds: ['j'] } });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Answer received')).toBeInTheDocument();
  });

  it('shows no alert for a failure that arrives after the stored answer', async () => {
    const user = join();
    await user.click(jupiter());
    next({ seq: 3, response: { optionIds: ['j'] } });
    expect(screen.queryByText('Sending...')).not.toBeInTheDocument();

    await reply(0, { ok: false, error: 'rate_limited' });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Answer received')).toBeInTheDocument();
  });

  it.each(['first', 'second'])(
    'does not confirm a different answer when its %s attempt finds an earlier one',
    async (attempt) => {
      vi.useFakeTimers();
      join();
      await act(async () => jupiter().click());
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      await act(async () => mars().click());
      if (attempt === 'second') await act(() => vi.advanceTimersByTimeAsync(5000));

      await reply(latestSocket().emitted.length - 1, { ok: false, error: 'already_answered' });

      expect(screen.getByRole('alert')).toHaveTextContent('You already answered this slide.');
      expect(mars()).toHaveAccessibleDescription('');
      expect(mars()).toHaveAttribute('aria-disabled', 'true');
      expect(screen.queryByText('Answer received')).not.toBeInTheDocument();
    },
  );

  it('confirms the same answer whose second attempt finds the first one stored', async () => {
    vi.useFakeTimers();
    join();
    await act(async () => jupiter().click());
    await act(() => vi.advanceTimersByTimeAsync(5000));

    await reply(1, { ok: false, error: 'already_answered' });

    expect(screen.getByText('Answer received')).toBeInTheDocument();
  });

  it('keeps the stored answer a state showed when the second attempt finds it', async () => {
    vi.useFakeTimers();
    join();
    await act(async () => jupiter().click());
    await act(() => vi.advanceTimersByTimeAsync(5000));
    next({ seq: 3, response: { optionIds: ['m'] } });

    await reply(1, { ok: false, error: 'already_answered' });

    expect(mars()).toHaveAccessibleDescription('Your answer');
    expect(jupiter()).toHaveAccessibleDescription('');
  });
});

describe('an earlier slide (AC-4)', () => {
  const slideTwo = (seq: number): Options => ({ seq, slideId: SLIDE_TWO, index: 1 });

  it('does not block the next question', async () => {
    const user = join();
    await user.click(jupiter());

    next(slideTwo(3));
    await user.click(mars());

    expect(sent()).toHaveLength(2);
  });

  it.each([{ ok: true }, { ok: false, error: 'rate_limited' }])(
    'changes nothing on the next slide when it finishes with %j',
    async (ack) => {
      const user = join();
      await user.click(jupiter());
      next(slideTwo(3));
      await user.click(mars());

      await reply(0, ack);

      expect(screen.getByText('Sending...')).toBeInTheDocument();
      expect(mars()).toHaveAccessibleDescription('Your answer');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByText('Answer received')).not.toBeInTheDocument();
    },
  );

  it.each([false, true])(
    'is still sending after a return, when the next one was answered: %s',
    async (answersNext) => {
      const user = join();
      await user.click(jupiter());
      next(slideTwo(3));
      if (answersNext) {
        await user.click(mars());
        await reply(1, { ok: true });
      }

      next({ seq: 4 });

      expect(screen.getByText('Sending...')).toBeInTheDocument();
      expect(jupiter()).toHaveAccessibleDescription('Your answer');
      expect(mars()).toHaveAttribute('aria-disabled', 'true');
      await reply(0, { ok: true });
      expect(screen.getByText('Answer received')).toBeInTheDocument();
      expect(jupiter()).toHaveAccessibleDescription('Your answer');
    },
  );

  it('locks only the slide that was refused', async () => {
    const user = join();
    await user.click(jupiter());
    await reply(0, { ok: false, error: 'already_answered' });

    next(slideTwo(3));
    await user.click(mars());

    expect(sent()).toHaveLength(2);
    next({ seq: 4 });
    expect(jupiter()).toHaveAttribute('aria-disabled', 'true');
    await user.click(jupiter());
    expect(sent()).toHaveLength(2);
  });

  it('keeps the selection of several options over a return', async () => {
    const user = join(quiz({ config: several }));
    await user.click(box('B: Mars'));
    await user.click(submit());
    next({ ...slideTwo(3), config: several });
    next({ seq: 4, config: several });

    await reply(0, { ok: false, error: 'rate_limited' });

    expect(box('B: Mars')).toBeChecked();
  });

  it('keeps sending over a phase change of the same slide', async () => {
    const user = join();
    await user.click(jupiter());

    next({ seq: 3, phase: 'closed' });

    expect(screen.getByText('Sending...')).toBeInTheDocument();
  });
});

describe('time (AC-5)', () => {
  it('shows the closed alert and no confirmation for an answer after the time', async () => {
    const user = join(quiz({ deadline: SERVER_NOW }));
    expect(screen.getByText('0:00')).toBeInTheDocument();

    await user.click(jupiter());
    await reply(0, { ok: false, error: 'answers_closed' });

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Answers are closed, so this answer was not counted.',
    );
    expect(screen.queryByText('Answer received')).not.toBeInTheDocument();
  });
});

describe('reveal (AC-7)', () => {
  const reveal = (response: { optionIds: string[] } | null) =>
    quiz({ seq: 3, phase: 'results', config: revealedConfig, response });
  const mine = { optionIds: ['j'] };

  it.each([
    [{ correct: true, points: 875 }, 'Correct875 points'],
    [{ correct: false, points: 0 }, 'Not correct0 points'],
    [{ correct: true, points: 1000 }, 'Correct1,000 points'],
    [{ correct: true, points: 1 }, 'Correct1 point'],
  ])('shows the result for feedback %j', (value, text) => {
    join(reveal(mine));

    feedback(value);

    expect(result()).toBe(text);
  });

  it('shows the result of the stored answer after already_answered', async () => {
    const user = join();
    await user.click(mars());
    await reply(0, { ok: false, error: 'already_answered' });
    next({ seq: 3, response: mine });

    latestSocket().send('state', { ...reveal(mine), seq: 4 });
    feedback({ correct: true, points: 875 });

    expect(result()).toBe('Correct875 points');
  });

  it('shows the result when already_answered arrives after the stored answer', async () => {
    const user = join();
    await user.click(mars());
    next({ seq: 3, response: mine });
    await reply(0, { ok: false, error: 'already_answered' });

    latestSocket().send('state', { ...reveal(mine), seq: 4 });
    feedback({ correct: true, points: 875 });

    expect(result()).toBe('Correct875 points');
  });

  it('keeps the result when already_answered arrives after the reveal', async () => {
    const user = join();
    await user.click(mars());
    latestSocket().send('state', reveal(mine));
    feedback({ correct: true, points: 875 });

    await reply(0, { ok: false, error: 'already_answered' });

    expect(result()).toBe('Correct875 points');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    ['the answer is pending', null],
    ['already_answered', { ok: false, error: 'already_answered' }],
  ])('claims no missed answer at the reveal while %s', async (_name, ack) => {
    const user = join();
    await user.click(mars());
    if (ack) await reply(0, ack);

    latestSocket().send('state', reveal(null));

    expect(result()).toBe('');
  });

  it.each([{ correct: true }, { correct: true, points: -1 }, { correct: 'yes', points: 875 }])(
    'shows no result for unreadable feedback %j',
    (value) => {
      join(reveal(mine));

      feedback(value);

      expect(result()).toBe('');
    },
  );

  it('shows only "Results are in" until readable feedback arrives', () => {
    join(reveal(mine));

    expect(result()).toBe('');
    expect(screen.getByText('Results are in', { selector: 'p:not([role])' })).toBeInTheDocument();
  });

  it('says that I did not answer', () => {
    join(reveal(null));

    expect(result()).toBe('You did not answer0 points');
  });

  it('announces the result in a live region without moving the focus', () => {
    join(quiz({ response: mine }));
    mars().focus();
    const region = document.querySelector('.quiz-result')!;

    latestSocket().send('state', reveal(mine));
    feedback({ correct: true, points: 875 });

    expect(region).toHaveAttribute('role', 'status');
    expect(region).toHaveTextContent('875 points');
    expect(mars()).toHaveFocus();
  });

  it('marks the correct option and mine, which may be the same', () => {
    join(reveal(mine));

    expect(jupiter()).toHaveAccessibleDescription('Your answer Correct');
    expect(mars()).toHaveAccessibleDescription('');
    expect(jupiter()).toHaveAttribute('aria-disabled', 'true');
  });

  it('keeps the marks out of the button, whose name would not hold them', () => {
    join(reveal(mine));

    expect(jupiter()).toBeEmptyDOMElement();
  });

  it.each(['open', 'closed'] as const)('shows no result or correct mark in %s', (phase) => {
    join(quiz({ phase, config: revealedConfig, response: mine }));
    feedback({ correct: true, points: 875 });

    expect(result()).toBe('');
    expect(screen.queryByText('Correct')).not.toBeInTheDocument();
  });

  it('does not show the feedback of another slide', () => {
    join(reveal(mine));

    feedback({ correct: true, points: 875 }, SLIDE_TWO);

    expect(result()).toBe('');
  });

  it('shows the same result after a return to the question', () => {
    join(reveal(mine));
    feedback({ correct: true, points: 875 });
    next({ seq: 4, slideId: SLIDE_TWO, index: 1 });

    latestSocket().send('state', { ...reveal(mine), seq: 5 });

    expect(result()).toBe('Correct875 points');
  });
});

describe('keyboard focus (AC-10)', () => {
  it.each([
    ['confirmed', { ok: true }],
    ['refused', { ok: false, error: 'rate_limited' }],
  ])('stays on a single answer that is sent and %s, closed and revealed', async (_name, ack) => {
    const user = join();
    jupiter().focus();

    await user.keyboard('{Enter}');
    expect(jupiter()).toHaveFocus();
    await reply(0, ack);
    expect(jupiter()).toHaveFocus();
    next({ seq: 3, phase: 'closed' });
    expect(jupiter()).toHaveFocus();
    next({ seq: 4, phase: 'results', config: revealedConfig });
    expect(jupiter()).toHaveFocus();
  });

  it('answers several options with the keyboard and stays on submit', async () => {
    const user = join(quiz({ config: several }));

    await user.tab();
    while (document.activeElement !== box('A: Jupiter')) await user.tab();
    await user.keyboard(' ');
    await user.tab();
    await user.keyboard(' ');
    await user.tab();
    await user.keyboard('{Enter}');
    await reply(0, { ok: true });

    expect(sent()).toEqual([{ slideId: SLIDE_ONE, payload: { optionIds: ['j', 'm'] } }]);
    expect(screen.getByText('Answer received')).toBeInTheDocument();
    expect(submit()).toHaveFocus();
    next({ seq: 3, phase: 'results', config: several });
    expect(submit()).toHaveFocus();
  });

  it.each([
    ['a new alert', { ok: false, error: 'rate_limited' }],
    ['the confirmation', { ok: true }],
  ])('scrolls the used control out from under %s', async (_name, ack) => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const user = join();
    await user.click(jupiter());
    scroll.mockClear();

    await reply(0, ack);

    expect(scroll.mock.contexts).toContain(jupiter());
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
  });
});

describe('unreadable values and names (AC-9, AC-10)', () => {
  it('names the list by the question', () => {
    join();

    expect(screen.getByRole('list', { name: 'Largest planet?' })).toBeInTheDocument();
  });

  it('leaves out a blank question', () => {
    join(quiz({ config: { ...config, title: '  ' } }));

    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
    expect(jupiter()).toBeInTheDocument();
  });

  it('has no submit button without a list of options', () => {
    join(quiz({ config: { title: 'Q', multiple: true, options: 'x' } }));

    expect(screen.getByRole('heading', { level: 2, name: 'Q' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit answer' })).not.toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it.each<NonNullable<Parameters<typeof slideState>[0]>['response']>([{}, 'x', { optionIds: 3 }])(
    'confirms and locks for an answer %j',
    (response) => {
      join(quiz({ response }));

      expect(screen.getByText('Answer received')).toBeInTheDocument();
      expect(jupiter()).toHaveAttribute('aria-disabled', 'true');
      expect(screen.queryByText('Your answer')).not.toBeInTheDocument();
    },
  );

  it('gives each of the six letters its shape', () => {
    const options = [1, 2, 3, 4, 5, 6].map((n) => ({ id: String(n), text: `T${n}` }));

    join(quiz({ config: { ...config, options } }));

    expect(
      [...document.querySelectorAll('.quiz-choice')].map((choice) => [
        choice.querySelector('.quiz-option__letter')!.textContent,
        choice.querySelector('.quiz-shape')!.getAttribute('data-shape'),
      ]),
    ).toEqual([
      ['A', 'circle'],
      ['B', 'triangle'],
      ['C', 'square'],
      ['D', 'diamond'],
      ['E', 'star'],
      ['F', 'hexagon'],
    ]);
  });

  it('keeps the letter of the config position, each with its own shape', () => {
    const options = [
      { id: '0', text: ' ' },
      ...[1, 2, 3, 4, 5].map((n) => ({ id: String(n), text: `T${n}` })),
    ];
    join(quiz({ config: { ...config, options } }));

    expect(
      screen.getAllByRole('button').filter((node) => node.matches('.quiz-choice__control')),
    ).toEqual(['B: T1', 'C: T2', 'D: T3', 'E: T4', 'F: T5'].map((name) => option(name)));
    const shapes = [...document.querySelectorAll('.quiz-shape')];
    expect(new Set(shapes.map((shape) => shape.getAttribute('data-shape'))).size).toBe(5);
    expect(shapes.every((shape) => shape.getAttribute('aria-hidden') === 'true')).toBe(true);
  });
});
