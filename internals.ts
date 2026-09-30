// Internal seams for the editor module — re-exported separately from the
// public `index.ts` so hosts only commit to the narrow surface there.
//
// These are the pieces a host needs to *rewire* the editor (custom shell
// state, a second panel host, custom keyboard math) and the ones the module's
// own tests drive. They are stable within the module but not part of the
// drop-in contract: breaking changes here do not count as public-surface
// changes. Import from `$lib/editor/internals` explicitly.
//
// **This barrel is NOT light — `pure` is.** Two of the blocks below re-export
// from modules that hold the module's heaviest static dependencies:
// `code-block-highlight` (lowlight + every `common` grammar) and
// `slash-command.svelte` (`@tiptap/core` + `@tiptap/suggestion` +
// `SlashCommandList.svelte`). Both are re-exported as *values*, so a host
// importing `$lib/editor/internals` synchronously pulls the tiptap suggestion
// graph and the lowlight grammar set — measured in the built client as a
// ~300 kB `@tiptap/core` chunk plus a ~170 kB lowlight chunk. That is
// deliberate: a host reaching this seam is one composing its own extension set
// and shell, which loads the whole graph anyway. A size-sensitive or
// non-editor consumer wants `$lib/editor/pure`, which reaches none of it.
// (`surface.test.ts` pins which files may hold a static `@tiptap/*` value
// import, and why.)

// --- State (for a host that wants to rewire) ---
// `createFormIds` belongs here and did not: every form surface in the module
// (LinkForm, ImageForm, PanelShell, TableHandles) allocates its DOM ids through
// it, so a host rewiring ANY of them needed it and had to deep-import
// `state/form-ids.svelte` instead. It is the module's hydration-safe id
// allocator (null until `onMount`, so the attribute is omitted on the server
// rather than rendered as `id="undefined"`), so a hand-rolled replacement is
// exactly the kind of thing that silently breaks a second co-mounted editor.
export { createFormIds } from './state/form-ids.svelte';
// The whole-graph factory, for a host replacing `Editor.svelte` with its own
// shell. Its return type rides along so the seam is nameable without
// instantiating it — the same `XState = ReturnType<typeof createXState>`
// convention every other state module here follows.
export { createEditorShellState, type EditorShellState } from './state/shell.svelte';
export {
	createPanelState,
	// The palette VOCABULARY, not just the factory. `PALETTE_IDS` is the single
	// source both `PaletteId` and `MenuId` are derived from — the reason a fifth
	// palette fails to compile rather than silently never rendering — and the two
	// predicates are the only way to ask "is this menu a palette" and "is it one
	// of the bubble's subordinate ones". All three were reachable only by deep
	// import, INCLUDING from the module's own files (`mount-editor.ts` and
	// `Editor.svelte` both deep-import `isPaletteMenu`), so a host replacing
	// either — the exact scenario this seam exists for — had to do the same.
	PALETTE_IDS,
	isPaletteMenu,
	isCtxPaletteMenu,
	type PanelState,
	type MenuId,
	type PaletteId
} from './state/panel.svelte';
export { createToolbarState, type ToolbarState } from './state/toolbar.svelte';
// `kbShortcut` (display labels) + `ariaShortcut` (aria-keyshortcuts values)
// share the lazy platform sniff — import both from here when rewiring.
//
// `resetPlatformMemo` is deliberately NOT re-exported: it is a TEST seam (drop
// the memo so a test can re-sniff after mocking `navigator`), and on the
// rewiring surface it is a footgun — a host calling it flips every toolbar on
// the page back to neutral `Ctrl`/`Control` labels with no way to recover, and
// there is no production reason to want that (the platform cannot change without
// a page reload). Tests import it from `./state/toolbar.svelte` directly, which
// is where it belongs.
export {
	kbShortcut,
	ariaShortcut,
	isPlatformReady,
	markPlatformReady
} from './state/toolbar.svelte';
export {
	createFindState,
	FIND_DEBOUNCE_MS,
	FIND_SEED_MAX_CHARS,
	type FindState
} from './state/find.svelte';
// Both names: the store AND the bubble descriptor. `createHoverTracker` below
// takes a `getMenu: () => ContextMenuTarget | null`, so re-exporting only the
// store left this seam unusable without a deep import of the state module.
export {
	createContextMenuState,
	sameContextTarget,
	type ContextMenuState,
	type ContextMenuTarget,
	type ContextMenuIdentity
} from './state/context-menu.svelte';
export { createTooltipState, type TooltipState } from './state/tooltip.svelte';
export {
	createTableGridState,
	TABLE_GRID_SIZE,
	TABLE_GRID_CELLS,
	type TableGridState
} from './state/table-grid.svelte';
export { createUploadState, type UploadState } from './state/upload.svelte';
export { createHoverTracker, type HoverTracker } from './state/hover';
// The per-frame and per-timer helpers, for a host replacing the shell with its
// own surfaces: both are the module's single answer to "collapse a burst" and
// "run this later, once", and both carry a teardown verb that a hand-rolled
// equivalent has to re-derive.
export { createRafCoalescer } from './state/raf-coalesce';
export { createTimeout } from './state/defer';
export {
	createEditorActions,
	withEditor,
	runContextAction,
	isPromiseResult,
	applyTextColor,
	applyHighlight
} from './actions';
// `RunContextActionCtx` and `WithEditor` are here because `runContextAction` is
// a rewire seam: without them a host cannot name the type of the `ctx` it is
// about to pass, and `WithEditor` is what a host-supplied `menus` config has to
// type its `withEditor` field against.
export type { EditorActions, RunContextActionCtx, WithEditor } from './actions';

// --- Table + DOM helpers (for a host that re-skins table UX) ---
export {
	computeHandles,
	pointerToCell,
	targetBandRect,
	caretCellInfo,
	// The cheap liveness half of `caretCellInfo` — which table the caret is in,
	// without the rows×cells `hasSpans` scan. A per-`pointermove` path wants
	// exactly this, and reaching for `caretCellInfo` there is how a whole-table
	// walk per pointer event got in.
	caretTableEl,
	cellAtLogicalColumn,
	mergeOrSplit,
	mergeOrSplitEnabled,
	// The header-toggle `aria-pressed` walk, shared by the two bubbles (the
	// band-scoped and caret-scoped forms). A host rendering its own table
	// actions needs it to give those toggles a state at all.
	headerPressedState,
	caretHeaderPressedState,
	tableHandleCommands,
	tableBubbleFlipsBelow,
	type HandlePosition,
	type HandleSide,
	type CellGeometry
} from './table-handles';
// `isDetached` / `composedElementFromEvent` / `elementFromPointFor` /
// `composedActiveElement` are here too: they were missing from an otherwise
// complete list, and they are the four a host rewiring a portal, a pointer
// path or a focus path needs most — its own tooltip, its own hit test, its own
// shadow-safe mount, and the focus read that is correct inside a shadow root.
// A second round found four more missing, and `surface.test.ts` had been
// claiming "ALL of them" the whole time.
export {
	editorMount,
	mountFromElement,
	syncPortalTheme,
	selectElement,
	selectImageElement,
	deleteImageAtElement,
	isDetached,
	composedElementFromEvent,
	composedActiveElement,
	elementFromPointFor,
	// The four a host that builds its OWN floating surface needs and had to
	// deep-import (which `index.ts`'s header calls unsupported). `canHitTestFromPoint`
	// first: it is the availability half of `elementFromPointFor`, and without it
	// a caller cannot tell "this engine has no hit test" from "nothing was there" —
	// so a host polyfilling only `ShadowRoot.prototype.elementFromPoint` paid a
	// forced layout plus a rect scan on every `pointermove` to get the same answer.
	canHitTestFromPoint,
	// The shadow-safe pointer gate for a listener bound to `window`, where
	// `e.target` is retargeted to the shadow host.
	eventInsideContainer,
	// The viewport listener pair, which owns the capture so add and remove cannot
	// drift onto two different `VisualViewport`s. `captureVisualViewport` is
	// deliberately NOT here: it exists to be called by this helper, and a host that
	// needs the pair needs the helper.
	listenOnVisualViewport,
	// The shadow-safe mount for a transient anchor (open-in-new-tab, copy).
	clickTransientAnchor,
	setAriaControls,
	resolveBubbleTarget,
	closestEditorWrap,
	focusedChain
} from './menu-dom';

// --- Code-block language menu (for a host that re-skins the picker) ---
// The grouped-rows memo is self-invalidating: its change key is the registered
// grammar set, so a late `lowlight.register` (the background powershell /
// dockerfile / nginx grammars) recomputes the rows on the next read. No manual
// invalidation seam is needed — and none is exported.
export {
	buildLanguageMenu,
	createCodeBlockNodeView,
	ensureExtraGrammars,
	refreshCodeBlockDecorations,
	// Test-only, like `resetPlatformMemo` above and for the same reason: the
	// grammar memo is a module singleton, so a host has no way to make a
	// late-registration or failure assertion without resetting it. Exposed on
	// the SEAM (so a test suite importing `internals` can reach it) and
	// deliberately absent from the public barrel.
	resetGrammarMemo,
	type LanguageMenu,
	type LanguageMenuRow,
	type CodeBlockViewProps,
	type CodeBlockNodeView
} from './code-block-highlight';
// `buildLanguageOptions`/`GROUP_ORDER` are canonical in the public barrel
// (`index.ts`) — import from `$lib/editor`, not from here. Only the types
// re-export here (for rewiring hosts that already import state from this
// module); the runtime catalog stays in the barrel.
export type { LanguageOption, GroupedLanguageRow } from './code-languages';
// The two menu-DOM TYPES, which are pins like any other: `BubbleTarget` is what
// `resolveBubbleTarget` returns, so a host typing its own bubble's anchor
// variable needs it, and `surface.test.ts` compiles against it to catch a rename.
export type { BubbleTarget } from './menu-dom';

export {
	acquireUploadLock,
	setUploadLockPhase,
	releaseUploadLock,
	isUploadInFlight,
	getUploadLockPhase,
	abortUploadLock,
	// The refused-acquisition message builder. Two call sites each deriving the
	// same pick-vs-upload ternary independently, with their own import of the
	// two message constants, is the duplication this removes — so it belongs on
	// the seam a host rewiring the picker can reach.
	uploadLockRefusedMessage,
	type UploadLockPhase
} from './upload-lock';

// --- Upload timing (for hosts/tests pinning the picker contract) ---
export {
	FALLBACK_CANCEL_MS,
	FOCUS_GRACE_MS,
	PICKER_CEILING_MS,
	UPLOAD_FETCH_TIMEOUT_MS,
	MAX_ALT_LENGTH,
	MAX_STATUS_REARMS,
	sanitizeImageAlt
} from './upload';

// --- Slash palette (for a host that wants to rewire the command list) ---
// `SlashCommand` is here because a host composing its own extension set cannot
// add the palette without it, and `internals` is the supported seam.
//
// The handler registry is a dependencies-free module of its own
// (`slash-handlers.ts`) but it is re-exported HERE too: `docs/editor.md` calls it
// the "canonical home" for `setSlashErrorHandler` / `setSlashUploadHandler`, and
// a canonical home a host may only reach by the deep import the same doc calls
// unsupported is not a home. Nothing is lost by having it on two surfaces — it
// pulls no tiptap value — and `surface.test.ts` pins that it is here, so the
// two stay in step. Note the honest limit of the split: the block below already
// statically pulls the whole suggestion graph, so routing the registry through
// `slash-handlers` is a win in MODULE HYGIENE, not in bytes. A host that needs
// the registry also needs the palette — see this file's header. The barrel
// split that actually saves bytes is `pure`, not this.
export {
	setSlashErrorHandler,
	setSlashUploadHandler,
	getSlashErrorHandler,
	getSlashUploadHandler
} from './slash-handlers';
export {
	SlashCommand,
	slashCommands,
	filterCommands,
	isImageUploadingRow,
	setSelectedIndex,
	type SlashCommandItem,
	type SlashCommandPopupState
} from './slash-command.svelte';

// --- Link mark (for a host composing its own extension set) ---
// `SafeLink` used to sit on the PUBLIC barrel, which meant every host — and
// every editor page, through that barrel — statically pulled
// `@tiptap/extension-link` and with it `@tiptap/core`, defeating the deferred
// graph `mount-editor.ts` exists to provide. It belongs here for the same
// reason `SlashCommand` does: only a host building its OWN extension set needs
// the mark, and that is rewiring, which is what this seam is for. A host that
// wants just the protocol allowlist takes `SAFE_PROTOCOLS` / `FILE_PROTOCOL`
// from the barrel — those are plain constants in the tiptap-free
// `constants.ts`, and that is the pair new code should reach for.
export { SafeLink } from './safe-link';

// --- URL gates (for a host with a custom image/link path) ---
// `uploadAndInsertImage` (public) takes a host `upload` callback and its
// returned URL is validated, but `isHttpOrRootRelativeUrl` / `safeHrefOrNull`
// were on NO re-export surface — so a host writing that callback had no
// supported way to validate a URL and had to deep-import `link-url`, which
// `index.ts` calls "unsupported and may break without notice".
export {
	isSafeHref,
	isHttpOrRootRelativeUrl,
	safeHrefOrNull,
	normalizeUrl,
	openInNewTab,
	markdownDestination,
	markdownTitle,
	markdownAlt
} from './link-url';
// The IMAGE half of the same seam, and it was missing. This block is titled "for
// a host with a custom image/link path", but the two image-source gates and the
// stored-content audit all live in `safe-content.ts` and were on no re-export
// surface — so a host writing a custom image path had the LINK validator and
// nothing for images, and the natural next step was a deep import of a module
// `index.ts` calls unsupported. `isSafeImageSource` (render: shape + inert
// `data:`) and `isStorableImageSource` (audit/parse: shape only, because inline
// base64 is never persisted) are the pair `extensions.ts` uses, and the split
// between them is the whole point — read the docstrings before picking one.
export {
	isSafeImageSource,
	isStorableImageSource,
	hasSafeContentAttributes,
	MAX_CONTENT_WALK_DEPTH,
	emptyDoc
} from './safe-content';

// --- Panel chrome (for a host that re-skins floating panels) ---
// All SIX exports, not two: `escapeToClose` is the Escape handler every
// shared form control wires (LinkForm, ImageForm), `isSameLiveEditor` is
// this module's single home for the "same live editor" identity guard that
// both state stores read, and `focusEditor` is the synchronous half of
// `deferDocumentRefocus` — the one every keyboard close has to use, since
// the deferred half self-suppresses while the closing surface is still
// mounted. A rewiring host had to deep-import `../panel-focus` for them —
// the unsupported path this file exists to retire.
export {
	focusPanelOnOpen,
	focusEditor,
	deferDocumentRefocus,
	escapeToClose,
	isSameLiveEditor,
	liveEditor
} from './panel-focus';

// --- Placement / a11y primitives ---
export {
	ROVE_BUTTON_SELECTOR,
	BUBBLE_ROVE_SELECTOR,
	BUBBLE_CARD_ROVE_SELECTOR,
	TEXT_FIELD_SELECTOR,
	CONTENTEDITABLE_SELECTOR,
	wrapIndex,
	roveFocus,
	focusEdge,
	handleMenuKeys,
	// The bubble variant, and the two helpers the two bubbles need to honour
	// the rest of the shared bubble contract. All three were MISSING here even
	// though `handleMenuKeys` was re-exported directly above — so a host
	// rewiring either bubble component, which is the exact scenario this seam
	// exists to serve, was pushed into the unsupported `../roving` deep import
	// for three symbols the module already owns.
	handleBubbleKeys,
	isRovingNavKey,
	isNavKey,
	bubbleFocusLatch,
	handleEscape,
	isTypingTarget
} from './roving';
export {
	clampLeft,
	clampCenter,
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
	TOUCH_FOCUS_QUIET_MS,
	MOUNT_WAIT_FRAMES,
	SLASH_POPUP_Z_INDEX,
	PANEL_GAP_PX,
	PANEL_UNANCHORED_TOP_OFFSET_PX,
	PANEL_UNANCHORED_BREAKPOINT_PX,
	PANEL_UNANCHORED_MARGIN_WIDE_PX,
	PANEL_UNANCHORED_MARGIN_NARROW_PX,
	READONLY_FIND_GAP_PX,
	BUBBLE_GAP_PX,
	TABLE_BUBBLE_OFFSET_PX,
	TOOLTIP_GAP_PX,
	TOOLTIP_MAX_WIDTH_PX,
	TOOLTIP_EST_BASE_PX,
	TOOLTIP_EST_PER_CHAR_PX,
	TOOLTIP_EST_KBD_BASE_PX,
	TOOLTIP_EST_KBD_PER_CHAR_PX,
	CODE_LANG_MENU_GAP_PX,
	REPOSITION_EPSILON_PX
} from './placement';
// `COPY_FLASH_MS` is NOT in the `placement` block above: it is a copy-UI
// duration, and that block is geometry. Its single home is `./clipboard`.
// It has FOUR deliberate import paths — this file, `pure.ts`, `index.ts` and
// the owner — all four named in the module's public-surface section, and
// `surface.test.ts` pins the barrel and `pure` copies. This file is the rewire
// seam: a host replacing the floating surfaces has ONE place to look. (The
// step that removed the `placement` re-export is why the count is four and not
// five; the placement block's comment says the same thing.)
export { COPY_FLASH_MS } from './clipboard';
