import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from './ConfirmDialog';

interface HarnessProps {
  readonly pending?: boolean;
  readonly withField?: boolean;
  readonly onCancel?: () => void;
  readonly onSubmit?: () => void;
  readonly description?: string;
  /** Give the dialog a `returnFocusRef` that points at a button other than the one that opened it. */
  readonly withReturnTarget?: boolean;
}

/** Any caller: the children slot holds a text field or only plain text (the lists of story 22). */
function Harness({
  pending = false,
  withField = true,
  onCancel = () => undefined,
  onSubmit = () => undefined,
  description = 'This cannot be undone.',
  withReturnTarget = false,
}: HarnessProps) {
  const [open, setOpen] = useState(false);
  const returnTarget = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open it
      </button>
      <button ref={returnTarget} type="button">
        Behind the dialog
      </button>
      <ConfirmDialog
        open={open}
        title="Remove the workspace?"
        description={description || undefined}
        returnFocusRef={withReturnTarget ? returnTarget : undefined}
        confirmLabel="Remove"
        busyConfirmLabel="Removing..."
        cancelLabel="Keep it"
        pending={pending}
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
        onCancel={() => {
          onCancel();
          setOpen(false);
        }}
      >
        {withField ? (
          <label>
            Workspace name
            <input name="workspace" />
          </label>
        ) : (
          <p>Three decks will be removed.</p>
        )}
      </ConfirmDialog>
    </>
  );
}

async function openDialog(props: HarnessProps = {}) {
  const user = userEvent.setup();
  const view = render(<Harness {...props} />);
  await user.click(screen.getByRole('button', { name: 'Open it' }));
  return { user, ...view };
}

describe('ConfirmDialog', () => {
  it('is not shown while closed', () => {
    render(<Harness />);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens as a modal named by its title and described by its description', async () => {
    await openDialog();

    const dialog = screen.getByRole('dialog', { name: 'Remove the workspace?' });
    expect(dialog).toHaveAccessibleDescription('This cannot be undone.');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
  });

  it('has no aria-describedby without a description', async () => {
    await openDialog({ description: '' });

    const dialog = screen.getByRole('dialog', { name: 'Remove the workspace?' });
    expect(dialog).not.toHaveAttribute('aria-describedby');
  });

  it('returns focus to the returnFocusRef element, not the element active at opening', async () => {
    const { user } = await openDialog({ withReturnTarget: true });

    await user.keyboard('{Escape}');

    expect(screen.getByRole('button', { name: 'Behind the dialog' })).toHaveFocus();
  });

  it('returns focus to the returnFocusRef element when it is Cancel that closes, and the body was active', async () => {
    const user = userEvent.setup();
    render(<Harness withReturnTarget />);
    // Safari does not focus a clicked button: the opener click leaves the body active.
    expect(document.body).toHaveFocus();
    act(() => screen.getByRole('button', { name: 'Open it' }).click());

    await user.click(screen.getByRole('button', { name: 'Keep it' }));

    expect(screen.getByRole('button', { name: 'Behind the dialog' })).toHaveFocus();
  });

  it('falls back to the element active at opening without a returnFocusRef', async () => {
    const { user } = await openDialog();

    await user.keyboard('{Escape}');

    expect(screen.getByRole('button', { name: 'Open it' })).toHaveFocus();
  });

  it('moves focus to the first focusable element of the children slot', async () => {
    await openDialog();

    expect(screen.getByLabelText('Workspace name')).toHaveFocus();
  });

  it('moves focus to the cancel button when the slot has nothing focusable', async () => {
    await openDialog({ withField: false });

    expect(screen.getByRole('button', { name: 'Keep it' })).toHaveFocus();
  });

  it('orders the confirm button before the cancel button', async () => {
    await openDialog();

    const buttons = screen.getAllByRole('button').filter((button) => dialogContains(button));
    expect(buttons.map((button) => button.textContent)).toEqual(['Remove', 'Keep it']);
    expect(screen.getByRole('button', { name: 'Remove' })).toHaveAttribute('type', 'submit');
    expect(screen.getByRole('button', { name: 'Keep it' })).toHaveAttribute('type', 'button');
  });

  it('wraps Tab from the last control to the first', async () => {
    const { user } = await openDialog();
    screen.getByRole('button', { name: 'Keep it' }).focus();

    await user.tab();

    expect(screen.getByLabelText('Workspace name')).toHaveFocus();
  });

  it('wraps Shift+Tab from the first control to the last', async () => {
    const { user } = await openDialog();

    await user.tab({ shift: true });

    expect(screen.getByRole('button', { name: 'Keep it' })).toHaveFocus();
  });

  it('keeps Tab inside the dialog for a slot without controls', async () => {
    const { user } = await openDialog({ withField: false });

    await user.tab();
    expect(screen.getByRole('button', { name: 'Remove' })).toHaveFocus();
    await user.tab();

    expect(screen.getByRole('button', { name: 'Keep it' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Remove' })).toHaveFocus();
  });

  it('calls onCancel once on Escape, closes and returns focus to the opener', async () => {
    const onCancel = vi.fn();
    const { user } = await openDialog({ onCancel });

    await user.keyboard('{Escape}');

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open it' })).toHaveFocus();
  });

  it('prevents the native close on Escape', async () => {
    await openDialog();

    const notPrevented = fireEvent.keyDown(screen.getByLabelText('Workspace name'), {
      key: 'Escape',
    });

    expect(notPrevented).toBe(false);
  });

  it('calls onCancel and returns focus to the opener when Cancel is activated', async () => {
    const onCancel = vi.fn();
    const { user } = await openDialog({ onCancel });

    await user.click(screen.getByRole('button', { name: 'Keep it' }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Open it' })).toHaveFocus();
  });

  it('ignores a click on the backdrop', async () => {
    const onCancel = vi.fn();
    const { user } = await openDialog({ onCancel });

    await user.click(screen.getByRole('dialog'));

    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('submits through the confirm button and with Enter in a field', async () => {
    const onSubmit = vi.fn();
    const { user } = await openDialog({ onSubmit });

    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await user.type(screen.getByLabelText('Workspace name'), 'x{Enter}');

    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it('shows the busy label and ignores Escape and Cancel while pending', async () => {
    const onCancel = vi.fn();
    const { user, rerender } = await openDialog({ onCancel });

    rerender(<Harness pending onCancel={onCancel} />);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Keep it' }));

    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Removing...' })).toHaveAttribute(
      'aria-busy',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Keep it' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('still prevents the native close on Escape while pending', async () => {
    const { rerender } = await openDialog();
    rerender(<Harness pending />);

    const notPrevented = fireEvent.keyDown(screen.getByLabelText('Workspace name'), {
      key: 'Escape',
    });

    expect(notPrevented).toBe(false);
  });

  it('prevents the native cancel event', async () => {
    await openDialog();

    const notPrevented = fireEvent(
      screen.getByRole('dialog'),
      new Event('cancel', { cancelable: true }),
    );

    expect(notPrevented).toBe(false);
  });

  it('asks onCancel when the element closes natively while idle', async () => {
    const onCancel = vi.fn();
    await openDialog({ onCancel });

    const dialog = screen.getByRole<HTMLDialogElement>('dialog');
    act(() => dialog.close());

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Open it' })).toHaveFocus();
  });

  it('opens the dialog again when it closes natively while pending', async () => {
    const onCancel = vi.fn();
    const { rerender } = await openDialog({ onCancel });
    rerender(<Harness pending onCancel={onCancel} />);
    const dialog = screen.getByRole<HTMLDialogElement>('dialog');

    act(() => dialog.close());

    expect(onCancel).not.toHaveBeenCalled();
    expect(dialog.open).toBe(true);
  });
});

function dialogContains(element: HTMLElement): boolean {
  return element.closest('dialog') !== null;
}
