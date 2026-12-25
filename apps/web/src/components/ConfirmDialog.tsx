import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type SubmitEvent,
} from 'react';
import { SubmitButton } from './SubmitButton';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableIn(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE)];
}

interface ConfirmDialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly description?: string;
  /** Fields or lists shown between the description and the buttons. */
  readonly children?: ReactNode;
  /** Without it there is no confirm button: the dialog only informs and closes. */
  readonly confirmLabel?: string;
  readonly busyConfirmLabel?: string;
  readonly cancelLabel: string;
  /** A request is running: the confirm button is busy; Escape and Cancel do nothing. */
  readonly pending: boolean;
  /** The confirm button is natively disabled (the caller's submit handler must refuse as well). */
  readonly confirmDisabled?: boolean;
  /** Look of the confirm button; `primary` for actions that destroy nothing. */
  readonly variant?: 'primary' | 'danger';
  readonly onSubmit?: (event: SubmitEvent<HTMLFormElement>) => void;
  /** Escape and Cancel; the caller sets `open` to false. The `open` prop is the only source of truth. */
  readonly onCancel: () => void;
  /** Gets focus when the dialog closes. Without it the focused element at opening is used (`<body>` in Safari after a mouse click). */
  readonly returnFocusRef?: RefObject<HTMLElement | null>;
}

/** A modal confirmation or short form: native `<dialog>`, own Tab trap, focus returns to the opener. */
export function ConfirmDialog({
  open,
  title,
  description,
  children,
  confirmLabel,
  busyConfirmLabel,
  cancelLabel,
  pending,
  confirmDisabled = false,
  variant = 'danger',
  onSubmit,
  onCancel,
  returnFocusRef,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (dialog.open) return;
      opener.current =
        returnFocusRef?.current ??
        (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      dialog.showModal();
      const first = slotRef.current ? focusableIn(slotRef.current)[0] : undefined;
      (first ?? cancelRef.current)?.focus();
    } else if (opener.current) {
      if (dialog.open) dialog.close();
      opener.current.focus();
      opener.current = null;
    }
  }, [open, returnFocusRef]);

  function handleKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key === 'Escape') {
      // Stops the native close; `open` stays the only source of truth.
      event.preventDefault();
      if (!pending) onCancel();
      return;
    }
    if (event.key !== 'Tab') return;
    const items = focusableIn(event.currentTarget);
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === event.currentTarget)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  // Safety net: the element closed although the prop says open (a second native cancel, for example).
  function handleClose() {
    if (!open) return;
    if (pending) dialogRef.current?.showModal();
    else onCancel();
  }

  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onKeyDown={handleKeyDown}
      onCancel={(event) => event.preventDefault()}
      onClose={handleClose}
    >
      <form noValidate className="form" onSubmit={onSubmit}>
        <h2 id={titleId}>{title}</h2>
        {description ? <p id={descriptionId}>{description}</p> : null}
        <div ref={slotRef} className="confirm-dialog__slot">
          {children}
        </div>
        <div className="confirm-dialog__actions">
          {confirmLabel === undefined ? null : (
            <SubmitButton
              pending={pending}
              label={confirmLabel}
              busyLabel={busyConfirmLabel ?? confirmLabel}
              variant={variant}
              disabled={confirmDisabled}
            />
          )}
          <button
            ref={cancelRef}
            type="button"
            className="button button--secondary"
            aria-disabled={pending ? 'true' : undefined}
            onClick={() => {
              if (!pending) onCancel();
            }}
          >
            {cancelLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}
