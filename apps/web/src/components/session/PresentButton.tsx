import { useTranslation } from 'react-i18next';
import type { Presenting } from '../../hooks/usePresent';

interface PresentButtonProps {
  /** Names the presentation where several buttons stand next to each other. */
  readonly title?: string;
  /** Set while this button's start is running. */
  readonly presenting: Presenting | null;
  readonly onPresent: (button: HTMLButtonElement) => void;
}

export function PresentButton({ title, presenting, onPresent }: PresentButtonProps) {
  const { t } = useTranslation();
  let label = t('sessions.present.button');
  if (presenting) {
    label = t(presenting.saving ? 'sessions.present.saving' : 'sessions.present.starting');
  }
  return (
    <button
      type="button"
      className="button button--primary"
      aria-label={
        title === undefined || presenting ? undefined : t('sessions.present.buttonLabel', { title })
      }
      aria-busy={presenting ? 'true' : undefined}
      aria-disabled={presenting ? 'true' : undefined}
      onClick={(event) => onPresent(event.currentTarget)}
    >
      {label}
    </button>
  );
}
