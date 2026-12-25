import type { ComponentType } from 'react';
import type { ParticipantStateView } from '@synapse/shared';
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
  readonly feedback: unknown;
}

export interface SlideLiveViews {
  readonly type: string;
  readonly BigScreen: ComponentType<BigScreenProps>;
  readonly Audience: ComponentType<AudienceProps>;
  readonly Presenter: ComponentType<PresenterProps>;
  /** A short text for announcements and headings. */
  readonly title?: (config: LiveSlide['config']) => string;
}

export function defineSlideLiveViews(views: SlideLiveViews): SlideLiveViews {
  return views;
}
