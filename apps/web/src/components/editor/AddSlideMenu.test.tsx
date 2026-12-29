import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import '../../i18n';
import { AddSlideMenu } from './AddSlideMenu';

function open() {
  const onAdd = vi.fn();
  render(
    <>
      <AddSlideMenu adding={false} full={false} hintId="hint" onAdd={onAdd} />
      <button type="button">Elsewhere</button>
    </>,
  );
  const button = screen.getByRole('button', { name: 'Add slide' });
  return { user: userEvent.setup(), onAdd, button };
}

const poll = () => screen.queryByRole('button', { name: 'Poll' });

describe('AddSlideMenu', () => {
  it('adds the chosen type, closes and returns the focus to the button', async () => {
    const { user, onAdd, button } = open();
    expect(button).toHaveAttribute('aria-expanded', 'false');

    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await user.click(poll() as HTMLElement);

    expect(onAdd).toHaveBeenCalledExactlyOnceWith('poll', button);
    expect(poll()).toBeNull();
    expect(button).toHaveFocus();
  });

  it('closes with Escape and keeps the focus on the button', async () => {
    const { user, onAdd, button } = open();
    await user.click(button);
    await user.tab();

    await user.keyboard('{Escape}');

    expect(poll()).toBeNull();
    expect(button).toHaveFocus();
    expect(onAdd).not.toHaveBeenCalled();
  });

  it('closes on a press outside', async () => {
    const { user, button } = open();
    await user.click(button);

    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));

    expect(poll()).toBeNull();
  });

  it('closes when the focus moves past its last type', async () => {
    const { user, button } = open();
    await user.click(button);

    for (let index = 0; index < 4; index += 1) await user.tab();

    expect(screen.getByRole('button', { name: 'Elsewhere' })).toHaveFocus();
    expect(poll()).toBeNull();
  });

  it.each([
    ['below', 100, false],
    ['above', 700, true],
  ])('opens %s the button when there is room', async (_, top, above) => {
    const { user, button } = open();
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, top, 200, 40));

    await user.click(button);

    expect(poll()?.closest('ul')?.classList.contains('slide-add__types--above')).toBe(above);
  });
});
