import { useState } from 'react';
import { useMatch } from 'react-router';
import { useMediaQuery } from './useMediaQuery';

export const SIDE_MENU_QUERY = '(min-width: 64rem)';

/**
 * Whether the header is a menu beside the page: on a wide window, in a workspace, but not while
 * presenting. It starts collapsed in the editor, where the slide needs the room; the host's own
 * choice is kept for the editor and for the other pages apart.
 */
export function useSideMenu() {
  const wide = useMediaQuery(SIDE_MENU_QUERY);
  const inWorkspace = useMatch('/w/:workspaceId/*') !== null;
  const presenting = useMatch('/w/:workspaceId/s/:sessionId/*') !== null;
  const editing = useMatch('/w/:workspaceId/p/:presentationId') !== null;
  const [collapsedIn, setCollapsedIn] = useState({ editor: true, pages: false });

  const place = editing ? 'editor' : 'pages';
  const side = wide && inWorkspace && !presenting;
  return {
    side,
    collapsed: side && collapsedIn[place],
    toggle: () => setCollapsedIn((current) => ({ ...current, [place]: !current[place] })),
  };
}
