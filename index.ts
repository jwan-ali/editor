// Convenience barrel for $lib/editor. Importing deep paths like
// '$lib/editor/Editor.svelte' or '$lib/editor/server/to-json' is the norm in
// this codebase and keeps those imports off the barrel's static graph (the
// slash popup and its ~40 lucide icons), so both styles are fine — don't add
// new exports here unless a consumer actually wants them.

export { default as Editor, type EditorFns } from './Editor.svelte';
export { TEXT_COLORS, HIGHLIGHT_COLORS, MAX_IMAGE_BYTES, IMAGE_UPLOAD_URL } from './constants';
export { uploadImageFile, pickImageFile, type UploadResult } from './upload';
export { SafeLink } from './safe-link';
export { editorMenus, resolveMenuActions, contextMenuRegistry } from './editor-menus';
export type {
	MenuTargetType,
	MenuTarget,
	ContextMenuAction,
	EditorMenusConfig
} from './editor-menus';
export { markdownFilename, downloadMarkdownFile } from './export-markdown';
export { safeFilenameBase } from './filename';
export {
	SlashCommand,
	slashCommands,
	slashCommandKey,
	setSlashErrorHandler
} from './slash-command.svelte';
export type { SlashCommandItem, SlashCommandPopupState } from './slash-command.svelte';
export { CodeBlockHighlight } from './code-block-highlight';
export {
	createClientExtensions,
	createImportExtensions,
	createExportExtensions
} from './extensions';
export type { ClientExtensionOpts } from './extensions';
export { createPanelState } from './state/panel.svelte';
export type { MenuId, PanelState } from './state/panel.svelte';
export { createToolbarState, BLOCK_TYPES, ALIGN_OPTIONS } from './state/toolbar.svelte';
export type { ToolbarState, BlockTypeKey, AlignKey } from './state/toolbar.svelte';
export { createFindState } from './state/find.svelte';
export type { FindState } from './state/find.svelte';
export { createContextMenuState } from './state/context-menu.svelte';
export type { ContextMenuState, ContextMenuStore } from './state/context-menu.svelte';
export { createTooltipState } from './state/tooltip.svelte';
export type { TooltipState } from './state/tooltip.svelte';
export { createTableGridState, TABLE_GRID_SIZE, TABLE_GRID_CELLS } from './state/table-grid.svelte';
export type { TableGridState } from './state/table-grid.svelte';
export { default as Toolbar } from './components/Toolbar.svelte';
export { default as FindPanel } from './components/FindPanel.svelte';
export { default as LinkPanel } from './components/LinkPanel.svelte';
export { default as TableGrid } from './components/TableGrid.svelte';
export { default as ContextBubble } from './components/ContextBubble.svelte';
export { default as Swatches } from './components/Swatches.svelte';
export { default as MenuPanel } from './components/MenuPanel.svelte';
export { default as PalettePanel } from './components/PalettePanel.svelte';
export { wrapIndex, roveFocus, handleEscape } from './roving';
export { default as TooltipOverlay } from './components/TooltipOverlay.svelte';
