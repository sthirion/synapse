import { createContext, useContext } from 'react';

/** The place in the app header where a wide screen shows the workspace navigation. */
export const HeaderSlotContext = createContext<HTMLElement | null>(null);

export function useHeaderSlot(): HTMLElement | null {
  return useContext(HeaderSlotContext);
}
