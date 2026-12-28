import type { ComponentType } from 'react';
import type { ParticipantStandingsEvent, ParticipantStateView } from '@synapse/shared';
import type { LiveOutcome } from '../hooks/useLiveSession';

type LiveSlide = Extract<ParticipantStateView, { status: 'live' }>['slide'];

export type LiveImage = NonNullable<LiveSlide['image']>;
export type LivePhase = ParticipantStateView['phase'];

interface SlideViewProps {
  readonly config: LiveSlide['config'];
  readonly phase: LivePhase;
  /** For the current slide; `null` when there are none. */
  readonly results: unknown;
}

export type PresenterProps = SlideViewProps;

export interface BigScreenProps extends SlideViewProps {
  readonly image: LiveImage | null;
  /** Grows when the connection returns: an image that failed to load is then asked for again. */
  readonly imageRetry?: number;
}

export interface AudienceProps extends BigScreenProps {
  /** My answer to this slide, `null` when there is none. */
  readonly answer: unknown;
  readonly respond: (payload: unknown) => Promise<LiveOutcome>;
  readonly sending: boolean;
  /** The answer on its way, `null` when none is. */
  readonly sentAnswer?: unknown;
  /** The server holds an answer to this slide that is not known here. */
  readonly answerRefused?: boolean;
  readonly feedback: unknown;
  /** My total and rank at the results; shown by the views of a scored type. */
  readonly standing?: ParticipantStandingsEvent | null;
}

export interface SlideLiveViews {
  readonly type: string;
  readonly BigScreen: ComponentType<BigScreenProps>;
  readonly Audience: ComponentType<AudienceProps>;
  readonly Presenter: ComponentType<PresenterProps>;
  /** Shown on the remote below the move buttons; without it the remote shows the title only. */
  readonly Remote?: ComponentType<PresenterProps>;
  /** The phone takes answers, so time, alerts and confirmation stay in view. */
  readonly answerable?: boolean;
  /** A short text for announcements and headings. */
  readonly title?: (config: LiveSlide['config']) => string;
}

export function defineSlideLiveViews(views: SlideLiveViews): SlideLiveViews {
  return views;
}
