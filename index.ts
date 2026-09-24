// Public import surface for the editor module — the one host import.
//
// Hosts should reach for `src/lib/editor/index.ts` (aliased as `$lib/editor`
// inside the app), not for individual modules under `state/` / `components/` /
// `server/`. Internal wires (`mount-editor`, `doc-listeners`, etc.) are NOT
// re-exported here and remain importable only via deep imports within the
// module itself; the rewire seams live in `internals.ts`.
//
// For a portable consumer the set is safe: Editor.svelte is the only
// DOM-bearing import; everything else is a constant/helper/type or a
// `helpers`-injected server conversion.

// --- Component & its contract ---
export { default } from './Editor.svelte';
export { default as Editor } from './Editor.svelte';
export type { EditorFns, HostProps } from './types';

// --- Client utilities (directly tied to a mounted editor) ---
// Note: importing this barrel pulls `@tiptap/extension-link` (via SafeLink)
// even for `safeFilenameBase`-only consumers — tree-shaking drops the
// unused component code, but a size-sensitive host can deep-import
// `./filename` instead, or import the tiptap-free subset from `./pure`
// (filename + markdown-download helpers, no tiptap/Svelte/DOM at import time).
// `link-url` itself stays light (its protocol lists live in `./constants`),
// but the barrel as a whole still pulls the extension via `SafeLink` below.
export { normalizeUrl, openInNewTab, isSafeHref, applyLink } from './link-url';
export { SAFE_PROTOCOLS, FILE_PROTOCOL, SafeLink } from './safe-link';
export { safeFilenameBase, MAX_FILENAME_BASE } from './filename';
export { downloadMarkdownFile, markdownFilename, REVOKE_OBJECT_URL_MS } from './export-markdown';
export { pickImageFile, uploadImageFile, uploadAndInsertImage } from './upload';
export type { UploadResult } from './upload';

// --- Constants / palette (no side-effects) ---
// Where constants live: upload/size/palette in `./constants`, viewport math
// + flip/timeout thresholds in `./placement` (via `internals`), picker
// timing in `./upload` (via `internals`), grid size in `state/table-grid`
// (via `internals`). This barrel holds only the host-facing subset.
export {
	MAX_IMAGE_BYTES,
	MAX_IMAGE_MB,
	DEFAULT_WEBLARS_UPLOAD_URL,
	UPLOAD_NOT_CONFIGURED_MESSAGE,
	UPLOAD_IN_FLIGHT_MESSAGE,
	PICKER_OPEN_MESSAGE,
	IMAGE_INSERTED_MESSAGE,
	imagesInsertedMessage,
	SVG_NOT_SUPPORTED_MESSAGE,
	IMAGE_STATUS_MS,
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
export {
	editorMenus,
	resolveMenuActions,
	registerContextAction,
	unregisterContextAction
} from './editor-menus';
export type { EditorMenusConfig, ContextMenuAction, MenuTargetType } from './editor-menus';

// --- Language catalog (canonical home — `internals.ts` re-exports it as a
// rewiring alias; import from here for new code) ---
export { buildLanguageOptions, compareLanguageLabels, GROUP_ORDER } from './code-languages';
export type { LanguageOption, GroupedLanguageRow } from './code-languages';

// Internal seams (state factories, placement/roving math, dispatch actions)
// live in `internals.ts` — stable within the module, not part of the drop-in
// contract. Import from `$lib/editor/internals` when rewiring.

// CSS side-effects live in the component imports (Editor.svelte already
// pulls tokens.css + editor.css); the barrel re-exports types/runtime only.
// The styles are NOT re-imported here so bundlers that resolve the barrel
// alone do not inject global CSS twice.
