// Public import surface for the editor module — the one host import.
//
// Hosts should reach for `src/lib/editor/index.ts` (aliased as `$lib/editor`
// inside the app), not for individual modules under `state/` / `components/` /
// `server/`. The supported rewiring seam is `$lib/editor/internals`; other
// deep imports (e.g. `mount-editor`, `doc-listeners`) are unsupported and may
// break without notice. Internal wires are NOT re-exported here.
//
// For a portable consumer the set is safe: Editor.svelte is the only
// DOM-bearing import; everything else is a constant/helper/type or a
// `helpers`-injected server conversion.
//
// **This barrel pulls no tiptap package at load time.** Both routes that used
// to break that are closed: the extension factories read
// `@tiptap/core` through their own `import()` (`extensions.ts`'s `loadCore`),
// and `SafeLink` moved to `internals.ts` — a host composing its OWN extension
// set is rewiring the editor, which is what that seam is for, and every host
// that just wants `normalizeUrl` or a message constant now gets it for free.
// A bundler-graph regression here is silent (nothing throws, the code still
// works), so `surface.test.ts` fences both halves: no static value import of
// `@tiptap/*` outside three named files, and `SafeLink` absent from this
// surface.

// --- Component & its contract ---
export { default } from './Editor.svelte';
export { default as Editor } from './Editor.svelte';
export type { EditorFns, HostProps } from './types';

// --- Client utilities (directly tied to a mounted editor) ---
// Light path: `link-url` itself stays light — its protocol lists live in
// `./constants` and every `@tiptap` import in it is `import type`.
export { normalizeUrl, openInNewTab, isSafeHref, applyLink } from './link-url';
// Import `SAFE_PROTOCOLS` and `FILE_PROTOCOL` from here (or `./constants` for
// new code), not via `safe-link`, which is tiptap-backed and lives on
// `internals` along with `SafeLink` itself.
export { SAFE_PROTOCOLS, FILE_PROTOCOL } from './constants';
export { safeFilenameBase, MAX_FILENAME_BYTES } from './filename';
export { downloadMarkdownFile, markdownFilename, REVOKE_OBJECT_URL_MS } from './export-markdown';
// `copyText` / `COPY_FLASH_MS` are re-exported here AND on `./pure`. They are
// on `pure` so a size-sensitive or non-editor consumer can reach them without
// pulling this barrel, but they are DOM-free at import time (no tiptap, no
// Svelte — `clipboard.ts` imports nothing but the `composedActiveElement`
// helper), so there is no cost to ALSO having them on the host-facing barrel,
// and docs/editor.md's public-surface list names them here. A host should not
// have to know which of the two entry points owns a helper it is told it can
// import.
export { copyText, COPY_FLASH_MS } from './clipboard';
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
	IMAGE_INSERT_FAILED_MESSAGE,
	IMAGE_UPLOAD_TIMEOUT_MESSAGE,
	IMAGE_UPLOAD_FAILED_MESSAGE,
	IMAGE_UPLOAD_BAD_RESPONSE_MESSAGE,
	imageTooLargeMessage,
	imageUploadHttpMessage,
	imagesInsertedMessage,
	NON_IMAGE_MESSAGE,
	SVG_NOT_SUPPORTED_MESSAGE,
	UNSUPPORTED_IMAGE_MESSAGE,
	UPLOADING_IMAGE_MESSAGE,
	UPLOADING_IMAGE_ROW_LABEL,
	IMAGE_COMMAND_TITLE,
	isSafeCssColor,
	IMAGE_STATUS_MS,
	TEXT_COLORS,
	HIGHLIGHT_COLORS,
	COLOR_NAMES,
	// Form-field attribute blocks. A host building its own image/link/find
	// surface needs the same no-autocorrect contract the module's own inputs
	// use; `PROSE_INPUT_ATTRS` is the alt-text variant (spellcheck on).
	PLAIN_TEXT_INPUT_ATTRS,
	PROSE_INPUT_ATTRS,
	// The shared superlinear-shape ceiling — see its docstring. On the barrel
	// because a host gating its own content probe against host-supplied text
	// needs the same bound this module uses, and a third copy of `2048` is the
	// thing the constant's own comment is about.
	MAX_SHAPE_TEST_LENGTH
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
	unregisterContextAction,
	// The copy-confirmation contract. A host that registers its own copy-ish
	// action must add its id here or the bubble will close with no visual
	// confirmation while still announcing "Copied" — see the docstring.
	COPY_ACTION_IDS,
	isCopyAction,
	// The toggle contract, and the same argument: a host-registered toggle action
	// renders with no `aria-pressed` and no pressed styling until its id is here.
	TOGGLE_ACTION_IDS,
	isToggleAction,
	// The unsafe-target contract, and the same argument a third time: a host
	// action whose `run` refuses a `javascript:`/`data:` target URL renders a
	// LIVE button that then silently does nothing until its id is here. `copy`
	// is the built-in that made the case — it gates on `isSafeHref` exactly as
	// `open` does, and a `=== 'open'` test missed it, which is how the link card
	// came to disable every action on an unsafe href.
	//
	// These three records are the module's only "a host adds its own id" lists,
	// and they sit together so the trio is discoverable as a trio.
	HREF_GATED_ACTION_IDS,
	isHrefGatedAction
} from './editor-menus';
export type { EditorMenusConfig, ContextMenuAction, MenuTargetType } from './editor-menus';

// --- Language catalog (canonical home) ---
// `internals.ts` re-exports the catalog's TYPES for rewiring hosts, not its
// runtime symbols — a host following a "re-exported here too" comment would go
// looking for `buildLanguageOptions` in `internals` and not find it. The runtime
// catalog is here only.
export { buildLanguageOptions, compareLanguageLabels, GROUP_ORDER } from './code-languages';
export type { LanguageOption, GroupedLanguageRow } from './code-languages';

// Internal seams (state factories, placement/roving math, dispatch actions)
// live in `internals.ts` — stable within the module, not part of the drop-in
// contract. Import from `$lib/editor/internals` when rewiring.

// CSS side-effects live in the component imports (Editor.svelte already
// pulls tokens.css + editor.css); the barrel re-exports types/runtime only.
// The styles are NOT re-imported here so bundlers that resolve the barrel
// alone do not inject global CSS twice.
