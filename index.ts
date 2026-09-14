// Public import surface for the editor module — the one host import.
//
// Hosts should reach for `src/lib/editor/index.ts` (aliased as `$lib/editor`
// inside the app), not for individual modules under `state/` / `components/` /
// `server/`. Internal wires (`mount-editor`, `doc-listeners`, etc.) are NOT
// re-exported here and remain importable only via deep imports within the
// module itself.
//
// For a portable consumer the set is safe: Editor.svelte is the only
// DOM-bearing import; everything else is a constant/helper/type or a
// `helpers`-injected server conversion.

// --- Component & its contract ---
export { default } from './Editor.svelte';
export { default as Editor } from './Editor.svelte';
export type { EditorFns, HostProps } from './types';

// --- Client utilities (directly tied to a mounted editor) ---
export { normalizeUrl } from './link-url';
export { SAFE_PROTOCOLS, SafeLink } from './safe-link';
export { safeFilenameBase } from './filename';
export { downloadMarkdownFile, markdownFilename } from './export-markdown';
export { pickImageFile, uploadImageFile, uploadAndInsertImage } from './upload';
export type { UploadResult } from './upload';

// --- Constants / palette (no side-effects) ---
export {
	MAX_IMAGE_BYTES,
	DEFAULT_WEBLARS_UPLOAD_URL,
	IMAGE_UPLOAD_URL,
	TEXT_COLORS,
	HIGHLIGHT_COLORS,
	COLOR_NAMES
} from './constants';
export type { SwatchHex } from './constants';

// --- Extension sets (client+server) ---
export {
	createClientExtensions,
	createExportExtensions,
	createImportExtensions
} from './extensions';
export type { ClientExtensionOpts } from './extensions';

// --- Config / menus ---
export { editorMenus, resolveMenuActions, contextMenuRegistry } from './editor-menus';
export type { EditorMenusConfig, ContextMenuAction, MenuTargetType } from './editor-menus';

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
	TABLE_HANDLE_GUTTER_PX,
	TABLE_COLUMN_FLIP_PX,
	CONTEXT_MENU_FLIP_PX,
	TOOLTIP_FLIP_PX,
	HOVER_CLOSE_GRACE_MS,
	TOOLTIP_DELAY_MS,
	SLASH_POPUP_Z_INDEX
} from './placement';

// --- Language catalog ---
export { buildLanguageOptions } from './code-languages';
export type { LanguageOption } from './code-languages';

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

// CSS side-effects live in the component imports (Editor.svelte already
// pulls tokens.css + editor.css); the barrel re-exports types/runtime only.
// The styles are NOT re-imported here so bundlers that resolve the barrel
// alone do not inject global CSS twice.
