import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { apiErrorResponse, bodiesSentTo, installFetch, ok, signedOut } from '../test/fetchMock';
import { renderApp } from '../test/renderApp';

const APPROVE = 'POST /api/auth/approve-email-change';
const NEW_EMAIL = 'ada.new@example.com';
const TOKEN = `h.${Buffer.from(JSON.stringify({ updateTo: NEW_EMAIL })).toString('base64url')}.s`;
const PATH = `/account/confirm-email?token=${TOKEN}`;
const BUTTON = { name: 'Change email address' };

describe('ConfirmEmailChangePage', () => {
  it('names the new address, keeps the token out of the address bar and sends nothing by itself', async () => {
    const fetchMock = installFetch({ 'GET /api/me': signedOut, [APPROVE]: ok });
    const { router } = renderApp(PATH);

    expect(screen.getByText(new RegExp(NEW_EMAIL))).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(bodiesSentTo(fetchMock, APPROVE)).toEqual([]);
  });

  it('approves on the button and says where the next link went', async () => {
    const fetchMock = installFetch({ 'GET /api/me': signedOut, [APPROVE]: ok });
    const user = userEvent.setup();
    renderApp(PATH);

    await user.click(screen.getByRole('button', BUTTON));

    expect(await screen.findByRole('status')).toHaveTextContent('Change approved.');
    expect(bodiesSentTo(fetchMock, APPROVE)).toEqual([{ token: TOKEN }]);
  });

  it('explains a refused link', async () => {
    installFetch({
      'GET /api/me': signedOut,
      [APPROVE]: () => apiErrorResponse(400, 'invalid_token'),
    });
    const user = userEvent.setup();
    renderApp(PATH);

    await user.click(screen.getByRole('button', BUTTON));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'This link cannot be used' }),
    ).toBeInTheDocument();
  });

  it('keeps the button after a rate limit', async () => {
    installFetch({
      'GET /api/me': signedOut,
      [APPROVE]: () => apiErrorResponse(429, 'rate_limited'),
    });
    const user = userEvent.setup();
    renderApp(PATH);

    await user.click(screen.getByRole('button', BUTTON));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', BUTTON)).toBeInTheDocument();
  });

  it.each(['/account/confirm-email', '/account/confirm-email?token=abc'])(
    'says the link cannot be used for %s',
    (path) => {
      installFetch({ 'GET /api/me': signedOut });
      renderApp(path);

      expect(
        screen.getByRole('heading', { level: 1, name: 'This link cannot be used' }),
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', BUTTON)).not.toBeInTheDocument();
    },
  );
});
