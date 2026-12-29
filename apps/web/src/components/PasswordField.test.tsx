import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { PasswordField } from './PasswordField';

function Harness({ mode, error }: { readonly mode: 'new' | 'current'; readonly error?: string }) {
  const [value, setValue] = useState('');
  return (
    <PasswordField
      mode={mode}
      label="Password"
      name="password"
      value={value}
      onChange={setValue}
      error={error}
    />
  );
}

describe('PasswordField in new-password mode', () => {
  it('states the rule before any typing and describes the input with rule and count', () => {
    render(<Harness mode="new" />);

    const input = screen.getByLabelText('Password');
    expect(screen.getByText('Use 15 to 128 characters.')).toBeVisible();
    expect(input).toHaveAttribute('autocomplete', 'new-password');
    expect(input).toHaveAccessibleDescription('Use 15 to 128 characters. 0 characters');
  });

  it.each([
    ['one ASCII character', 'a', '1 character'],
    ['ASCII', 'hello', '5 characters'],
    ['15 emoji', '😀'.repeat(15), '15 characters'],
    ['a combining mark pair', 'e\u0301', '1 character'],
    ['a compatibility ligature', 'ﬁ', '2 characters'],
  ])('counts %s', async (_label, value, expected) => {
    const user = userEvent.setup();
    render(<Harness mode="new" />);

    await user.click(screen.getByLabelText('Password'));
    await user.paste(value);

    expect(screen.getByText(expected)).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveValue(value);
  });

  it('does not make the count a live region', () => {
    render(<Harness mode="new" />);

    expect(screen.getByText('0 characters')).not.toHaveAttribute('aria-live');
    expect(screen.getByText('0 characters').closest('[aria-live]')).toBeNull();
  });

  it('sets no maxLength so a long paste is kept for the length message', async () => {
    const user = userEvent.setup();
    render(<Harness mode="new" />);

    await user.click(screen.getByLabelText('Password'));
    await user.paste('a'.repeat(200));

    expect(screen.getByLabelText('Password')).not.toHaveAttribute('maxlength');
    expect(screen.getByLabelText('Password')).toHaveValue('a'.repeat(200));
  });

  it('adds the error to the description and marks the input invalid', () => {
    render(<Harness mode="new" error="Too short" />);

    const input = screen.getByLabelText('Password');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Use 15 to 128 characters. 0 characters Too short');
    expect(screen.getByRole('alert')).toHaveTextContent('Too short');
  });

  it('is not invalid without an error', () => {
    render(<Harness mode="new" />);

    expect(screen.getByLabelText('Password')).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('PasswordField show and hide', () => {
  it('toggles the input type and aria-pressed, keeping focus on the toggle and the value', async () => {
    const user = userEvent.setup();
    render(<Harness mode="new" />);
    await user.type(screen.getByLabelText('Password'), 'secret');
    const toggle = screen.getByRole('button', { name: 'Show password' });
    expect(toggle).toHaveAttribute('type', 'button');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');

    await user.click(toggle);

    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(toggle).toHaveFocus();
    expect(screen.getByLabelText('Password')).toHaveValue('secret');
  });

  it.each(['{Enter}', ' '])('toggles from the keyboard with %j and back again', async (key) => {
    const user = userEvent.setup();
    render(<Harness mode="new" />);
    const toggle = screen.getByRole('button', { name: 'Show password' });
    toggle.focus();

    await user.keyboard(key);
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text');
    await user.keyboard(key);

    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
  });
});

describe('PasswordField in current-password mode', () => {
  it('uses current-password, keeps the toggle and shows neither rule nor count', () => {
    render(<Harness mode="current" />);

    const input = screen.getByLabelText('Password');
    expect(input).toHaveAttribute('autocomplete', 'current-password');
    expect(screen.getByRole('button', { name: 'Show password' })).toBeInTheDocument();
    expect(screen.queryByText('Use 15 to 128 characters.')).not.toBeInTheDocument();
    expect(screen.queryByText(/characters?$/)).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-describedby');
  });
});

describe('PasswordField shown as text', () => {
  it('keeps the password away from spell checking and keyboard rewriting', async () => {
    const user = userEvent.setup();
    render(<Harness mode="current" />);

    await user.click(screen.getByRole('button', { name: /show/i }));

    const input = screen.getByLabelText('Password');
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveAttribute('spellcheck', 'false');
    expect(input).toHaveAttribute('autocapitalize', 'none');
    expect(input).toHaveAttribute('autocorrect', 'off');
  });
});
