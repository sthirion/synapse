import type { ReactNode } from 'react';
import { LogoMark } from '../LogoMark';

interface StageProps {
  /** Shows the large mark above the content, for a screen that is a heading and a few controls. */
  readonly art?: boolean;
  readonly children: ReactNode;
}

/** The dark, glowing page of the audience; `phone.css` also restyles the app header around it. */
export function Stage({ art = false, children }: StageProps) {
  return (
    <div className={art ? 'stage stage--art' : 'stage'}>
      {art ? (
        <div className="stage__art" aria-hidden="true">
          <LogoMark />
        </div>
      ) : null}
      {children}
    </div>
  );
}
