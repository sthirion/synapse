/** The Synapse mark: two nerve endings that form an S, and the signal crossing the gap. */
export function LogoMark() {
  return (
    <svg className="logo-mark" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <path d="M47 15H28A8.5 8.5 0 0 0 22 29.5M17 49H36A8.5 8.5 0 0 0 42 34.5" />
      <circle cx="47" cy="15" r="6.5" />
      <circle cx="17" cy="49" r="6.5" />
      <circle className="logo-mark__signal" cx="32" cy="32" r="4.8" />
    </svg>
  );
}
