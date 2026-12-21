import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, type Mock } from 'vitest';
import { installFetch, requestsBesidesSession, signedOut } from '../test/fetchMock';
import { renderApp } from '../test/renderApp';

const ERROR_TEXT = 'Enter the 6-digit session code.';
let fetchMock: Mock<typeof fetch>;

beforeEach(() => {
  fetchMock = installFetch({ 'GET /api/me': signedOut });
});

async function submit(value: string) {
  const user = userEvent.setup();
  const field = screen.getByLabelText('Session code');
  await user.clear(field);
  if (value) await user.type(field, value);
  await user.click(screen.getByRole('button', { name: 'Join' }));
  return user;
}

describe('JoinPage prefill', () => {
  it('prefills the code from the URL with a numeric text input and no error', () => {
    renderApp('/join/123456');

    const field = screen.getByLabelText('Session code');
    expect(field).toHaveValue('123456');
    expect(field).toHaveAttribute('inputmode', 'numeric');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each(['/join', '/join/'])('leaves the field empty for %s', (path) => {
    renderApp(path);

    expect(screen.getByLabelText('Session code')).toHaveValue('');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows an invalid URL code verbatim without validating it yet', () => {
    renderApp('/join/12ab');

    expect(screen.getByLabelText('Session code')).toHaveValue('12ab');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('renders markup in the URL code as plain text', () => {
    const { container } = renderApp('/join/%3Cb%3Ex%3C%2Fb%3E');

    expect(screen.getByLabelText('Session code')).toHaveValue('<b>x</b>');
    expect(container.querySelector('b')).toBeNull();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('has one h1 and the page title', () => {
    renderApp('/join');

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Join a session' })).toBeInTheDocument();
    expect(document.title).toBe('Join a session - Synapse');
  });
});

describe('JoinPage validation', () => {
  it.each(['123456', ' 123456 '])(
    'accepts %j: no error, not invalid, no request',
    async (value) => {
      const { router } = renderApp('/join');

      await submit(value);

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByLabelText('Session code')).not.toHaveAttribute('aria-invalid');
      expect(router.state.location.pathname).toBe('/join');
      expect(requestsBesidesSession(fetchMock)).toEqual([]);
    },
  );

  it.each(['', '12345', '1234567', '12a456', '123 456', '１２３４５６'])(
    'rejects %j with an alert, aria-invalid, description and focus',
    async (value) => {
      renderApp('/join');

      await submit(value);

      const alert = screen.getByRole('alert');
      const field = screen.getByLabelText('Session code');
      expect(alert).toHaveTextContent(ERROR_TEXT);
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(field).toHaveAccessibleDescription(ERROR_TEXT);
      expect(field).toHaveFocus();
      expect(requestsBesidesSession(fetchMock)).toEqual([]);
    },
  );

  it('validates a prefilled invalid code on submit', async () => {
    const user = userEvent.setup();
    renderApp('/join/12ab');

    await user.click(screen.getByRole('button', { name: 'Join' }));

    expect(screen.getByRole('alert')).toHaveTextContent(ERROR_TEXT);
  });

  it('clears the error and aria-invalid after a valid resubmit', async () => {
    renderApp('/join');
    await submit('12');

    await submit('654321');

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Session code')).not.toHaveAttribute('aria-invalid');
  });

  it('keeps the error while editing without submitting', async () => {
    renderApp('/join');
    const user = await submit('12');

    await user.type(screen.getByLabelText('Session code'), '3456');

    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('submits when Enter is pressed in the field', async () => {
    const user = userEvent.setup();
    renderApp('/join');

    await user.type(screen.getByLabelText('Session code'), '12{Enter}');

    expect(screen.getByRole('alert')).toHaveTextContent(ERROR_TEXT);
  });

  it('announces a repeated failure by replacing the alert element', async () => {
    renderApp('/join');
    const user = await submit('12');
    const first = screen.getByRole('alert');

    await user.click(screen.getByRole('button', { name: 'Join' }));

    expect(screen.getByRole('alert')).not.toBe(first);
  });
});
