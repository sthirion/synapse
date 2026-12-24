import { StyleInjector } from '@dnd-kit/dom';

// The server's `default-src 'self'` refuses the `<style>` elements dnd-kit would inject, so nothing
// is registered here. `styles/editor.css` holds copies of the drag rules, including the drag-time
// cursor and text-selection rules of the Cursor and PreventSelection plugins. Recheck them on a
// dnd-kit upgrade.
StyleInjector.prototype.register = () => () => undefined;
