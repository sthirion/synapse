import { useTranslation } from 'react-i18next';
import { Outlet } from 'react-router';
import { useFullScreen } from '../../hooks/useFullScreen';

/**
 * The frame of both big-screen pages, without the app header. The full-screen button lives here, so
 * every state has it, final and error screens included.
 */
export function BigScreenShell() {
  const { t } = useTranslation();
  const { supported, active, idle, refused, toggle } = useFullScreen();

  return (
    <main className={idle ? 'bigscreen bigscreen--idle' : 'bigscreen'}>
      <div className="bigscreen__content">
        <Outlet />
      </div>
      {/* Kept without a button too: "Reconnecting..." sits in this space, clear of the slide. */}
      <div className="bigscreen__controls">
        {supported ? (
          <div className="bigscreen__controls-row" hidden={idle}>
            {refused ? (
              <p role="alert" className="bigscreen__refused">
                {t('bigScreen.fullScreenRefused')}
              </p>
            ) : null}
            <button type="button" className="bigscreen__full-screen" onClick={() => void toggle()}>
              {t(active ? 'bigScreen.exitFullScreen' : 'bigScreen.fullScreen')}
            </button>
          </div>
        ) : null}
      </div>
    </main>
  );
}
