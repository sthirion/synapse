import type { PresentationSummary } from '@synapse/shared';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { Presenting } from '../hooks/usePresent';
import { relativeTime } from '../services/relativeTime';
import { CardActions, type CardAction } from './CardActions';
import { PresentButton } from './session/PresentButton';

/** Stands for the `<time>` element inside the translated sentence; titles and names cannot hold it. */
const TIME_MARK = '\u0001';

interface PresentationCardProps {
  readonly workspaceId: string;
  readonly presentation: PresentationSummary;
  readonly archived: boolean;
  /** Empty for a viewer: no actions menu at all. */
  readonly actions: readonly CardAction[];
  readonly busy: boolean;
  readonly onChoose: (
    action: CardAction,
    presentation: PresentationSummary,
    button: HTMLButtonElement,
  ) => void;
  /** Absent in the archive and without `session.run`: no "Present" button. */
  readonly onPresent?: ((id: string, button: HTMLButtonElement) => void) | undefined;
  readonly presenting?: Presenting | null;
}

export function PresentationCard({
  workspaceId,
  presentation,
  archived,
  actions,
  busy,
  onChoose,
  onPresent,
  presenting = null,
}: PresentationCardProps) {
  const { t } = useTranslation();
  const { id, title, slideCount, updatedBy } = presentation;
  const at = (archived ? presentation.archivedAt : null) ?? presentation.updatedAt;
  const date = new Date(at);
  const { unit, value } = relativeTime(date, new Date());

  let line: string;
  if (archived) {
    line = t('presentations.card.archived', { time: TIME_MARK });
  } else if (updatedBy) {
    line = t('presentations.card.editedBy', { time: TIME_MARK, name: updatedBy.displayName });
  } else {
    line = t('presentations.card.editedByFormer', { time: TIME_MARK });
  }
  const [before, after] = line.split(TIME_MARK);

  return (
    <li className="presentation-card" data-presentation-id={id}>
      <h2 className="presentation-card__title">
        <Link to={`/w/${workspaceId}/p/${encodeURIComponent(id)}`}>{title}</Link>
      </h2>
      <p className="presentation-card__detail">
        {t('presentations.card.slides', { count: slideCount })}
      </p>
      <p className="presentation-card__detail presentation-card__when">
        {before}
        <time dateTime={at}>
          {t(`presentations.card.relative.${unit}`, { value })}
          <span className="visually-hidden">{t('presentations.card.absolute', { date })}</span>
        </time>
        {after}
      </p>
      {onPresent ? (
        <PresentButton
          title={title}
          presenting={presenting}
          onPresent={(button) => onPresent(id, button)}
        />
      ) : null}
      {actions.length > 0 ? (
        <CardActions
          title={title}
          actions={actions}
          busy={busy}
          onChoose={(action, button) => onChoose(action, presentation, button)}
        />
      ) : null}
    </li>
  );
}
