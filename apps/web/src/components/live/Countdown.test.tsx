import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SERVER_NOW } from '../../test/liveFixtures';
import { Countdown } from './Countdown';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

type Options = Partial<Parameters<typeof Countdown>[0]>;

function countdown(milliseconds: number, options: Options = {}) {
  return (
    <Countdown
      phase="open"
      deadline={SERVER_NOW + milliseconds}
      serverNow={SERVER_NOW}
      receivedAt={performance.now()}
      {...options}
    />
  );
}

const advance = (milliseconds: number) => act(() => void vi.advanceTimersByTime(milliseconds));
const heard = () => screen.getByTestId('countdown-announcer').textContent;

describe('Countdown', () => {
  it.each([
    [65_000, '1:05'],
    [8_001, '0:09'],
    [600_000, '10:00'],
  ])('shows %i ms as %s', (milliseconds, text) => {
    render(countdown(milliseconds));

    expect(screen.getByText('Time left')).toBeInTheDocument();
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('counts from the server times even when the device clock is wrong', () => {
    vi.setSystemTime(SERVER_NOW + 5 * 60_000);
    render(countdown(20_000));
    expect(screen.getByText('0:20')).toBeInTheDocument();

    advance(10_000);

    expect(screen.getByText('0:10')).toBeInTheDocument();
    expect(heard()).toBe('10 seconds left');
  });

  it('subtracts the time since the state arrived', () => {
    const receivedAt = performance.now();
    advance(3000);

    render(countdown(20_000, { receivedAt }));

    expect(screen.getByText('0:17')).toBeInTheDocument();
  });

  it('announces 10, 5 and the end once each and stops at 0:00', () => {
    render(countdown(11_000));
    const spoken: string[] = [];

    for (let step = 0; step < 80; step += 1) {
      advance(200);
      const message = heard();
      if (message && message !== spoken.at(-1)) spoken.push(message);
    }

    expect(spoken).toEqual(['10 seconds left', '5 seconds left', 'Time is up']);
    expect(screen.getByText('0:00')).toBeInTheDocument();
    expect(screen.getAllByText('Time is up')).toHaveLength(2);
  });

  it.each([
    [8_000, '8 seconds left'],
    [5_000, '5 seconds left'],
    [1_000, '1 seconds left'],
    [10_000, '10 seconds left'],
    [0, 'Time is up'],
    [11_000, ''],
  ])('arriving with %i ms says "%s"', (milliseconds, message) => {
    render(countdown(milliseconds));

    expect(heard()).toBe(message);
  });

  it('does not repeat the warning when the same deadline arrives again', () => {
    const view = render(countdown(8_000));
    advance(1000);

    view.rerender(countdown(7_000, { deadline: SERVER_NOW + 8_000, serverNow: SERVER_NOW + 1000 }));

    expect(heard()).toBe('8 seconds left');
  });

  it('announces the warnings again for a new deadline', () => {
    const view = render(countdown(11_000));
    advance(11_000);
    expect(heard()).toBe('Time is up');

    view.rerender(
      countdown(11_000, { deadline: SERVER_NOW + 31_000, serverNow: SERVER_NOW + 20_000 }),
    );
    advance(1_000);
    expect(heard()).toBe('10 seconds left');
    advance(5_000);

    expect(heard()).toBe('5 seconds left');
  });

  it('shows the time and the end but says nothing when announcements are off', () => {
    render(countdown(11_000, { announce: false }));
    const spoken = new Set<string | null>();

    for (let step = 0; step < 60; step += 1) {
      advance(200);
      spoken.add(heard());
    }

    expect([...spoken]).toEqual(['']);
    expect(screen.getByText('Time is up')).toBeInTheDocument();
  });

  it.each([
    ['no deadline', { deadline: null }],
    ['phase closed', { phase: 'closed' }],
    ['phase idle', { phase: 'idle' }],
    ['phase results', { phase: 'results' }],
  ] as const)('shows nothing with %s', (_name, options) => {
    render(countdown(5_000, options));

    expect(screen.queryByText('Time left')).not.toBeInTheDocument();
    expect(heard()).toBe('');
  });
});
