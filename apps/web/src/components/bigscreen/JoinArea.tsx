import { useTranslation } from 'react-i18next';
import { groupCode } from '../../services/joinCode';
import { QrCode } from './QrCode';

interface JoinAreaProps {
  readonly code: string;
  readonly locked: boolean;
}

/** How to join: the code, the address and the QR code of the page's own origin. */
export function JoinArea({ code, locked }: JoinAreaProps) {
  const { t } = useTranslation();
  const path = `/j/${code}`;
  return (
    <div className="bigscreen__join" data-fit>
      <p>{t('bigScreen.joinCode')}</p>
      <p className="bigscreen__code">{groupCode(code)}</p>
      <p>{t('bigScreen.joinAt')}</p>
      <p>{`${window.location.host}${path}`}</p>
      <QrCode
        className="bigscreen__qr"
        value={`${window.location.origin}${path}`}
        label={t('bigScreen.qrLabel')}
      />
      {locked ? <p>{t('bigScreen.locked')}</p> : null}
    </div>
  );
}
