interface SubmitButtonProps {
  readonly pending: boolean;
  readonly label: string;
  readonly busyLabel: string;
  /** `danger` is for destructive actions such as deleting an account. */
  readonly variant?: 'primary' | 'danger';
}

/** Not `disabled` while busy: that would drop keyboard focus. The form helper ignores a second submit. */
export function SubmitButton({
  pending,
  label,
  busyLabel,
  variant = 'primary',
}: SubmitButtonProps) {
  return (
    <button
      type="submit"
      className={variant === 'danger' ? 'button button--danger' : 'button button--primary'}
      aria-busy={pending ? 'true' : undefined}
      aria-disabled={pending ? 'true' : undefined}
    >
      {pending ? busyLabel : label}
    </button>
  );
}
