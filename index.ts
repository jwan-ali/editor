// Barrel — public surface of $lib/editor. Consumers should import from
// '$lib/editor' rather than reaching into sub-paths.

export { default as Editor, type EditorFns } from './Editor.svelte';
export { TEXT_COLORS, HIGHLIGHT_COLORS, MAX_IMAGE_BYTES, IMAGE_UPLOAD_URL } from './constants';
export { uploadImageFile, type UploadResult } from './upload';
export { SafeLink } from './safe-link';
export { editorMenus, resolveMenuActions, contextMenuRegistry } from './editor-menus';
export type { MenuTargetType, MenuTarget, ContextMenuAction } from './editor-menus';
export { markdownFilename, downloadMarkdownFile } from './export-markdown';
export { safeFilenameBase } from './filename';
export { SlashCommand, slashCommands, slashCommandKey } from './slash-command.svelte';
export type { SlashCommandItem, SlashCommandPopupState } from './slash-command.svelte';
export { CodeBlockHighlight } from './code-block-highlight';
export {
	createClientExtensions,
	createImportExtensions,
	createExportExtensions
} from './extensions';
export type { ClientExtensionOpts } from './extensions';
