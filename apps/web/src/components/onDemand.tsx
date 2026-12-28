import { Suspense, type ComponentType, type ReactNode } from 'react';

/** A lazy page with its own fallback, so that the surrounding layout stays on screen while it loads. */
export function onDemand(Page: ComponentType, fallback: ReactNode) {
  return (
    <Suspense fallback={fallback}>
      <Page />
    </Suspense>
  );
}
