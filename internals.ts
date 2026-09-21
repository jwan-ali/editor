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
// `kbShortcut` (display labels) + `ariaShortcut` (aria-keyshortcuts values)
// share the lazy platform sniff — import both from here when rewiring.
export { kbShortcut, ariaShortcut, resetPlatformMemo } from './state/toolbar.svelte';
export { createFindState, FIND_DEBOUNCE_MS, type FindState } from './state/find.svelte';
export { createContextMenuState, type ContextMenuStore } from './state/context-menu.svelte';
export { createTooltipState, type TooltipState } from './state/tooltip.svelte';
export { createTableGridState, TABLE_GRID_SIZE, TABLE_GRID_CELLS } from './state/table-grid.svelte';
export { createUploadState, type UploadState } from './state/upload.svelte';
export { createHoverTracker, type HoverTracker } from './state/hover.svelte';
export { createEditorActions, runContextAction, applyTextColor, applyHighlight } from './actions';

// --- Table + DOM helpers (for a host that re-skins table UX) ---
export {
	computeHandles,
	pointerToCell,
	targetBandRect,
	caretCellInfo,
	mergeOrSplit,
	mergeOrSplitEnabled,
	tableHandleCommands,
	tableBubbleFlipsBelow,
	type HandlePosition,
	type HandleSide,
	type CellGeometry
} from './table-handles';
export { selectElement, deleteImageAtElement } from './menu-dom';

// --- Code-block language menu (for a host that re-skins the picker) ---
export {
	buildLanguageMenu,
	createCodeBlockNodeView,
	ensureExtraGrammars,
	invalidateLanguageMenuMemo,
	type LanguageMenu,
	type LanguageMenuRow,
	type CodeBlockViewProps,
	type CodeBlockNodeView
} from './code-block-highlight';
// `buildLanguageOptions`/`GROUP_ORDER` are canonical in the public barrel
// (`index.ts`); re-exported here as a rewiring alias so existing
// `internals` deep-imports keep working — import from the barrel for new code.
/** @deprecated Import from `$lib/editor` instead — this alias stays only for existing `internals` deep-imports. */
export {
	buildLanguageOptions,
	compareLanguageLabels,
	GROUP_ORDER,
	type LanguageOption,
	type GroupedLanguageRow
} from './code-languages';

// --- Upload timing (for hosts/tests pinning the picker contract) ---
export { FALLBACK_CANCEL_MS, FOCUS_GRACE_MS, PICKER_CEILING_MS } from './upload';

// --- Slash palette (for a host that wants to rewire the command list) ---
export {
	slashCommands,
	filterCommands,
	isSlashUploadInFlight,
	type SlashCommandItem,
	type SlashCommandPopupState
} from './slash-command.svelte';

// --- Placement / a11y primitives ---
export { wrapIndex, roveFocus, focusEdge, handleMenuKeys, handleEscape } from './roving';
export {
	clampLeft,
	attachBelowOrFlipAbove,
	flipAboveBelow,
	bubbleFlipFor,
	anchorVisibleInContainer,
	getViewport,
	VIEWPORT_MARGIN_PX,
	TABLE_BUBBLE_HEIGHT_PX,
	CONTEXT_MENU_FLIP_PX,
	TOOLTIP_FLIP_PX,
	HOVER_CLOSE_GRACE_MS,
	TOOLTIP_DELAY_MS,
	SLASH_POPUP_Z_INDEX
} from './placement';
