interface SubmitButtonProps {
  readonly pending: boolean;
  readonly label: string;
  readonly busyLabel: string;
}

/** Not `disabled` while busy: that would drop keyboard focus. The form helper ignores a second submit. */
export function SubmitButton({ pending, label, busyLabel }: SubmitButtonProps) {
  return (
    <button
      type="submit"
      className="button button--primary"
      aria-busy={pending ? 'true' : undefined}
      aria-disabled={pending ? 'true' : undefined}
    >
      {pending ? busyLabel : label}
    </button>
  );
}
