import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIo, latestSocket, sockets } from '../test/fakeSocket';
import { JOHN_ID, hostLobby, hostSlide, openHost, participants } from '../test/hostFixtures';

vi.mock('socket.io-client', () => ({
  io: (url: string, options: unknown) => fakeIo(url, options),
}));

beforeEach(() => {
  sockets.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

const remote = (state = hostSlide()) => openHost({ page: 'remote', state });
const button = (name: string) => screen.getByRole('button', { name });
const sent = () => latestSocket().emitted.map((item) => item.message);

describe('phone remote', () => {
  it('focuses "Next" after "Start"', async () => {
    const { user, socket } = await remote(hostLobby());

    await user.click(button('Start'));
    socket.send('state', hostSlide());

    expect(button('Next')).toHaveFocus();
  });

  it('hides the answer count on a slide that takes none', async () => {
    await remote();

    expect(screen.queryByText(/^Answers:/)).not.toBeInTheDocument();
  });

  it('shows position, title, numbers and the four buttons', async () => {
    await remote(hostSlide({ phase: 'open', notes: 'secret' }));
    latestSocket().send('participants', participants([JOHN_ID, 'John']));
    latestSocket().send('counts', { participants: 1, responses: 1 });

    expect(document.title).toBe('Remote: Team kick-off - Synapse');
    expect(screen.getByText('Slide 2 of 8')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Agenda' })).toBeInTheDocument();
    expect(screen.getByText('Participants: 1')).toBeInTheDocument();
    expect(screen.getByText('Answers: 1')).toBeInTheDocument();
    for (const name of ['Next', 'Previous', 'Close answers', 'Reveal results']) {
      expect(button(name)).toBeInTheDocument();
    }
    expect(screen.queryByText('secret')).not.toBeInTheDocument();
    expect(screen.queryByText('John')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'End session' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy display link' })).not.toBeInTheDocument();
  });

  it('shows only "Start" in the lobby', async () => {
    const { user } = await remote(hostLobby());

    expect(screen.getByText('Waiting to start')).toBeInTheDocument();
    expect(screen.getByText('Participants: -')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument();
    await user.click(button('Start'));
    expect(sent()).toEqual([{ cmd: 'start' }]);
  });

  it('names a slide without a title', async () => {
    await remote(hostSlide({ config: { body: 'x' } }));

    expect(screen.getByRole('heading', { level: 2, name: 'Untitled slide' })).toBeInTheDocument();
  });

  it('sends "closeAnswers" and explains a refusal', async () => {
    const { user } = await remote(hostSlide({ phase: 'open' }));

    await user.click(button('Close answers'));
    await latestSocket().emitted[0]!.reply({ ok: false, error: 'rate_limited' });

    expect(sent()).toEqual([{ cmd: 'closeAnswers' }]);
    expect(screen.getByRole('alert')).toHaveTextContent('Too many commands.');
  });

  it('has no keyboard shortcuts', async () => {
    await remote();

    await vi.waitFor(() => expect(button('Next')).toBeInTheDocument());
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }));

    expect(sent()).toEqual([]);
  });
});
