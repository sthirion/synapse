/** How large a part of the answers chose an option; its numbers stand beside it as text. */
export function ShareBar({
  count,
  answered,
}: {
  readonly count: number;
  readonly answered: number;
}) {
  const share = answered === 0 ? 0 : Math.min(count / answered, 1);
  return (
    <svg className="quiz-bar" aria-hidden="true">
      <rect className="quiz-bar__fill" width={`${share * 100}%`} height="100%" />
    </svg>
  );
}
