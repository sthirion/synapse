interface FormAlertProps {
  readonly message: string | undefined;
  /** Changes on every failed submit so the alert is announced again. */
  readonly alertKey: number;
}

export function FormAlert({ message, alertKey }: FormAlertProps) {
  if (!message) return null;
  return (
    <p key={alertKey} role="alert" className="form__error">
      {message}
    </p>
  );
}
