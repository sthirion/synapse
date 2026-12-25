import { create } from 'qrcode';
import { memo, useMemo } from 'react';

/** Modules of white around the code that scanners need. */
const QUIET_ZONE = 4;

interface QrCodeProps {
  readonly value: string;
  readonly label: string;
  readonly className: string;
}

/** Dark on white in both themes; drawn as SVG elements, which the content security policy allows. */
export const QrCode = memo(function QrCode({ value, label, className }: QrCodeProps) {
  const { size, path } = useMemo(() => {
    const { modules } = create(value, { errorCorrectionLevel: 'M' });
    let dark = '';
    for (let index = 0; index < modules.data.length; index += 1) {
      if (!modules.data[index]) continue;
      const x = (index % modules.size) + QUIET_ZONE;
      const y = Math.floor(index / modules.size) + QUIET_ZONE;
      dark += `M${x} ${y}h1v1h-1z`;
    }
    return { size: modules.size + 2 * QUIET_ZONE, path: dark };
  }, [value]);

  return (
    <svg
      className={className}
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
});
QrCode.displayName = 'QrCode';
