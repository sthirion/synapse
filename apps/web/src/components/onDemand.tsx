import { Suspense, type ComponentType, type ReactNode } from 'react';

let boundaries = 0;

/** A lazy page with its own fallback, so that the surrounding layout stays on screen while it loads. */
export function onDemand(Page: ComponentType, fallback: ReactNode) {
  // A boundary of its own per page: with a shared one, React keeps the previous page on screen
  // under the new URL until the next page has loaded.
  boundaries += 1;
  return (
    <Suspense key={boundaries} fallback={fallback}>
      <Page />
    </Suspense>
  );
}
