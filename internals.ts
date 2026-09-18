// Internal seams for the editor module — re-exported separately from the
// public `index.ts` so hosts only commit to the narrow surface there.
//
// These are the pieces a host needs to *rewire* the editor (custom shell
// state, a second panel host, custom keyboard math) and the ones the module's
// own tests drive. They are stable within the module but not part of the
// drop-in contract: breaking changes here do not count as public-surface
// changes. Import from `$lib/editor/internals` explicitly.

// --- State (for a host that wants to rewire) ---
export {
	createPanelState,
	type PanelState,
	type MenuId,
	type PaletteId
} from './state/panel.svelte';
export { createToolbarState, type ToolbarState } from './state/toolbar.svelte';
export { createFindState, type FindState } from './state/find.svelte';
export { createContextMenuState, type ContextMenuStore } from './state/context-menu.svelte';
export { createTooltipState, type TooltipState } from './state/tooltip.svelte';
export { createTableGridState, TABLE_GRID_SIZE, TABLE_GRID_CELLS } from './state/table-grid.svelte';
export { createEditorShellState, type EditorShellState } from './state/shell.svelte';
export { createEditorActions, runContextAction, applyTextColor, applyHighlight } from './actions';

// --- Slash palette (for a host that wants to rewire the command list) ---
export {
	slashCommands,
	filterCommands,
	type SlashCommandItem,
	type SlashCommandPopupState
} from './slash-command.svelte';

// --- Placement / a11y primitives ---
export { wrapIndex, roveFocus, handleMenuKeys, handleEscape } from './roving';
export {
	clampLeft,
	attachBelowOrFlipAbove,
	flipAboveBelow,
	bubbleFlipFor,
	anchorVisibleInContainer,
	getViewport,
	TABLE_BUBBLE_HEIGHT_PX,
	CONTEXT_MENU_FLIP_PX,
	TOOLTIP_FLIP_PX,
	HOVER_CLOSE_GRACE_MS,
	TOOLTIP_DELAY_MS,
	SLASH_POPUP_Z_INDEX
} from './placement';
