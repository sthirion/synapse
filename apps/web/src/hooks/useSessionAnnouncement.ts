import { useState } from 'react';
import type { HostStateView, ParticipantStateView } from '@synapse/shared';
import { useTranslation } from 'react-i18next';
import { liveTexts } from '../slides/defineSlideLiveViews';
import type { SlideLiveViewRegistry } from '../slides/liveRegistry';

type AnnouncedState = ParticipantStateView | HostStateView;

interface Announced {
  readonly state: AnnouncedState | null;
  readonly reconnecting: boolean;
  readonly slideId: string | null;
  readonly phase: ParticipantStateView['phase'];
  readonly message: string;
}

const NOTHING: Announced = {
  state: null,
  reconnecting: false,
  slideId: null,
  phase: 'idle',
  message: '',
};

/** The text of the polite live region: only what changed since it was last written. */
export function useSessionAnnouncement(
  state: AnnouncedState | null,
  reconnecting: boolean,
  views: SlideLiveViewRegistry,
): string {
  const { t } = useTranslation();
  const [announced, setAnnounced] = useState(NOTHING);
  if (announced.state === state && announced.reconnecting === reconnecting) {
    return announced.message;
  }

  const parts: string[] = [];
  const connectionChanged = announced.reconnecting !== reconnecting;
  if (connectionChanged) {
    parts.push(t(reconnecting ? 'live.reconnecting' : 'live.connectedAgain'));
  }
  const slide = state?.status === 'live' ? state.slide : null;
  const slideId = state ? (slide?.id ?? null) : announced.slideId;
  const phase = state ? state.phase : announced.phase;
  const slideChanged = slideId !== announced.slideId;
  const phaseChanged = phase !== announced.phase;
  if (state?.status === 'live' && slide && slideChanged) {
    const title = views.get(slide.type)?.title?.(slide.config);
    const position = { n: state.slideIndex + 1, total: state.slideCount };
    parts.push(
      title ? t('live.slideWithTitle', { ...position, title }) : t('live.slide', position),
    );
    if (phase === 'open') parts.push(t(liveTexts(views.get(slide.type)).open));
  } else if (slide && phaseChanged && phase !== 'idle') {
    const texts = liveTexts(views.get(slide.type));
    parts.push(t(phase === 'results' ? 'live.phase.results' : texts[phase]));
  }

  const changed = connectionChanged || slideChanged || phaseChanged;
  const message = changed ? parts.join('. ') : announced.message;
  setAnnounced({ state, reconnecting, slideId, phase, message });
  return message;
}
