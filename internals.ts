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
export {
	createEditorShellState,
	type EditorShellState,
	// The value type of `shell.palettes`. A host building its own palette panel
	// has to describe one to type its own prop — and `PanelSwitch.svelte:8`
	// deep-imports this file for it today, which is the exact deep import this
	// barrel exists to retire.
	type PaletteConfig
} from './state/shell.svelte';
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
export {
	createUploadState,
	type UploadState,
	// The return type of `uploadAndInsertFiles` / `uploadAndInsert`. A host
	// calling either needs to name the outcome to type its own handler, and the
	// three values ('done' | 'refused' | 'abandoned') are a contract, not an
	// implementation detail — so they belong beside the factory.
	type UploadOutcome
} from './state/upload.svelte';
export { createHoverTracker, type HoverTracker } from './state/hover';
// The per-frame and per-timer helpers, for a host replacing the shell with its
// own surfaces: both are the module's single answer to "collapse a burst" and
// "run this later, once", and both carry a teardown verb that a hand-rolled
// equivalent has to re-derive.
export { createRafCoalescer } from './state/raf-coalesce';
export { createTimeout } from './state/defer';
// The reactive viewport, for a host building its own floating surface. It was
// absent while both of the module's own bubbles depend on it, which is the one
// gap `surface.test.ts` could not see: the two consumers are inside the tree, so
// every liveness and mount check passed. `createViewportWatch` and its return
// type travel together because a host that stores the watch in typed state needs
// the type to name — the same pairing every other factory on this barrel has, and
// the reason `ViewportWatch` was a dead export until now.
export { createViewportWatch, type ViewportWatch } from './state/viewport-watch.svelte';
// The copy-flash timer, beside the other two "show it briefly, then retire it"
// helpers. `ContextBubble`'s copy buttons are its only in-tree caller today —
// `Editor.svelte`'s readonly copy bar it was originally extracted from is gone —
// but it is on THIS seam rather than left to a re-skinner, because a second copy
// affordance is exactly the shape that got hand-written twice already, and
// `clear()` / `value` (which have no in-tree caller) are the two members such a
// surface needs: retire early without retiring the store, and read the envelope
// without an identity test. See `state/copy-flash.svelte.ts`.
export { createCopyFlash } from './state/copy-flash.svelte';
// The tiptap wiring itself, for a host that replaces `Editor.svelte` wholesale
// rather than restyling it. `index.ts`'s header calls a deep import of this
// module unsupported while `internals.ts` is where a rewiring host is pointed, so
// a host had no supported route to either — and these two are the ones whose
// absence is a rewrite rather than a reskin.
export { wireEditorInstance } from './mount-editor';
export { attachDocListeners } from './doc-listeners';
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
	// The BAND vocabulary, which was the half of this module most conspicuously
	// absent: `tableHandleCommands` shipped without the record that says which of
	// its ids live on the row band, which on the column band, and which on
	// neither. Both floating surfaces reach for it cross-file — `TableHandles`
	// walks `TABLE_BAND` to build its bubble and `bandSideOf` to fill it, and
	// `ContextBubble` reads `headerAxisFor` to give the header toggles their
	// `aria-pressed` — so a host building its own table surface had exactly the
	// command list and none of the structure that says what to do with it, and
	// would re-derive the mapping by reading the module's source.
	//
	// `BandRect` and `TableBandSide` travel with them because `bandSideOf` and
	// `headerAxisFor` return the latter and `targetBandRect` accepts the former:
	// a host that cannot name those cannot type its own wrappers around them.
	DELETE_TABLE_BAND_ID,
	TABLE_BAND,
	bandSideOf,
	headerAxisFor,
	// The whole-table form of `cellAtLogicalColumn`'s per-row `occupied` set.
	// A host re-deriving logical-column geometry across a table's rows needs
	// the batched answer, not the per-row replay — and the batched answer is
	// what makes that O(rows × cells) rather than O(rows² × cells).
	occupiedColumnsByRow,
	type BandCommand,
	type BandRect,
	type HandlePosition,
	type HandleSide,
	type CellGeometry,
	type TableBandSide
} from './table-handles';
// `isDetached` / `composedElementFromEvent` / `elementFromPointFor` /
// `composedActiveElement` are here too: they were missing from an otherwise
// complete list, and they are the four a host rewiring a portal, a pointer
// path or a focus path needs most — its own tooltip, its own hit test, its own
// shadow-safe mount, and the focus read that is correct inside a shadow root.
// `surface.test.ts` therefore derives this block and diffs it: a fence that
// says "ALL of them" over a list is the shape that cannot see an omission.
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
	// The one ResizeObserver idiom: guard, observe, and an idempotent release
	// bound to the same observer. A host writing its own floating surface needs
	// the same pair, and splitting the two statements is what let three of the
	// module's four sites drift on the identity re-check.
	observeSize,
	// The last-resort mount, beside `mountFromElement` and `editorMount`: those
	// two answer "where does this belong", and this one answers "…and if even
	// that fails". Five sites had that third question written out as a `??`
	// against `document.body` plus a re-check of the result, in two spellings —
	// and the re-check is the half that is easy to drop, because it reads as
	// defensive rather than as the SSR arm it actually is.
	lastResortMount,
	setAriaControls,
	resolveBubbleTarget,
	closestEditorWrap,
	// All THREE focus policies. `focusedChainIfFocused` is here for the same
	// reason as the other two: a host that replaces a surface needs the rule that
	// decides whether an async command takes focus at all, and it was reachable
	// only by deep import — which is the path this barrel exists to retire.
	focusedChain,
	focusedChainIfFocused
} from './menu-dom';

// --- Code-block language menu (for a host that re-skins the picker) ---
// The grouped-rows memo is self-invalidating: its change key is the registered
// grammar set, so a late registration — the background powershell / dockerfile /
// nginx grammars, or a host's own via `registerLanguageGrammar` — recomputes the
// rows on the next read. That is why the ONE manual seam, `resetGrammarMemo`,
// is test-only: production has nothing to invalidate by hand.
export {
	buildLanguageMenu,
	createCodeBlockNodeView,
	ensureExtraGrammars,
	registerLanguageGrammar,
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
// `SafeLink` is a tiptap `Mark`, so on the PUBLIC barrel every host — and
// every editor page, through that barrel — would statically pull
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
	// Carried because a host rendering stored JSON itself needs to know what the
	// audit will accept for `codeBlock.language` — the value reaches a class
	// attribute and a markdown fence delimiter, so a host that skips the gate is
	// making the choice this predicate makes.
	SAFE_CODE_LANGUAGE_RE,
	emptyDoc
} from './safe-content';

// --- Panel chrome (for a host that re-skins floating panels) ---
// EVERY export, not two: `escapeToClose` is the Escape handler every
// shared form control wires (LinkForm, ImageForm), `isSameLiveEditor` is
// this module's single home for the "same live editor" identity guard that
// both state stores read, and `focusEditor` is the synchronous half of
// `deferDocumentRefocus` — the one every keyboard close has to use, since
// the deferred half self-suppresses while the closing surface is still
// mounted. `resolveActiveEditor` is the accessor half of the same seam (the
// prop-then-getter rule `ContextBubble` and `TableHandles` both read through),
// so a host replacing either surface has it here rather than re-deriving it.
// A rewiring host had to deep-import `../panel-focus` for them —
// the unsupported path this file exists to retire.
//
// "EVERY", not a number: a count is only right on the day it is written, and
// and the seventh (`resolveActiveEditor`) arrived without it, which is how the
// omission survived. `surface.test.ts` derives the expected set from
// `panel-focus.ts` and diffs it against this block — a fence that enumerates a
// list cannot see an omission, so the list is derived rather than counted.
// `makeFocusDocument` is the composition of `resolveActiveEditor` and
// `focusEditor`, for a host replacing either floating surface: both wrote
// `focusEditor(resolveActiveEditor(...))` by hand, under comments in each naming
// the duplication rather than closing it. See `panel-focus.ts`.
//
// `refocusIfSlotFree` is the "…unless something already took the surface"
// half every keyboard/pointer reclaim had to spell for itself — four sites,
// each re-deriving the same guard over its own slot probe. It is exported so a
// rewiring host closing its own surface gets the same cancellation rule rather
// than a fifth spelling. See `panel-focus.ts#refocusIfSlotFree`.
//
// `makeEditorSeam` is that composition TOGETHER — the pair both surfaces now
// build in one call, so a rewiring host gets the same binding rather than
// re-deriving "the editor this surface was given" (and cannot resolve the
// `editor ?? getEditor()` precedence differently for one of them). Both of its
// arguments are getters, because `editor` is a prop and a prop read at component
// top level is the value at mount. See `panel-focus.ts#makeEditorSeam`.
//
// (Inside the block, not above it: `surface.test.ts` derives this block's members
// by splitting on commas, so a comment between two entries would be read as part
// of the preceding name.)
export {
	focusPanelOnOpen,
	focusEditor,
	deferDocumentRefocus,
	escapeToClose,
	isSameLiveEditor,
	liveEditor,
	resolveActiveEditor,
	makeFocusDocument,
	makeEditorSeam,
	refocusIfSlotFree
} from './panel-focus';

// --- Placement / a11y primitives ---
// The WHOLE roving surface, and "whole" is DERIVED rather than declared:
// `surface.test.ts` reads this module's actual exports on every run and diffs
// them against this block, so a new export that forgets the seam fails the
// moment it is written.
//
// The hand-written subset it replaced said it was adding the missing bubble
// symbols "so a host rewiring either bubble component … was not pushed into the
// unsupported `../roving` deep import" — and left SIX more unreachable, every
// one of them called by code this seam exists to hand a host:
// `bubbleFocusLatchPair` (both bubbles), `arrowAxis` + `roveButtonsFromEvent`
// and `handleDismissKeys` (Toolbar's own arrow and dismiss arms), `isComposing`
// (`mount-editor.ts` and `panel-focus.ts`, both re-exported above) and
// `bubbleFocusIn`, whose own docstring is about the inline `onfocus` spelling
// callers kept re-deriving. A "subset" here is the shape the file's lesson
// names: a fence that walks an ENUMERATED list has checked the list, not the
// space.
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
	handleBubbleKeys,
	isRovingNavKey,
	isNavKey,
	bubbleFocusLatch,
	bubbleFocusIn,
	bubbleFocusLatchPair,
	handleEscape,
	handleDismissKeys,
	isTypingTarget,
	isComposing,
	// The ONE key→direction mapping, plus {@link roveButtonsFromEvent} for a
	// caller that already holds the collected set. A host rebuilding a toolbar
	// needs both to keep the axis it DECLARES (`aria-orientation`) and the axis
	// it CONSUMES from drifting apart, which is what the toolbar shipped.
	arrowAxis,
	roveButtonsFromEvent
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
// duration, and that block is geometry. Its single home is `./clipboard`; this
// file is the rewire seam, so a host replacing the floating surfaces has ONE
// place to look.
export { COPY_FLASH_MS } from './clipboard';

/**
 * `editor-menus.ts`' predicate vocabulary, which was on NO rewire surface at all
 * while this barrel re-exported the modules that CONSUME it.
 *
 * The gap was invisible because `internals.ts` re-exports `wireEditorInstance`
 * precisely so a host can replace `Editor.svelte` wholesale, and
 * `wireEditorInstance`'s contract includes the press gate
 * (`sectionOpensOnPress(menus[target.type])`). Such a host therefore had to
 * deep-import `../editor-menus` — the path this file's own header calls out to
 * retire ("`index.ts`'s header calls a deep import of this module unsupported
 * while `internals.ts` is where a rewiring host is pointed, so a host had no
 * supported route to either"). The same applied to `menusEnableTableHandles`,
 * which `editor-menus.ts` documents as existing BECAUSE "`TableHandles` and
 * `Editor.svelte` each asked this as two conjuncts", and which
 * `table-handle-actions.svelte.ts` depends on.
 *
 * `panel-focus.ts` and `menu-dom.ts` are fenced as complete by CHECK
 * (`surface.test.ts` derives their expected sets and diffs); this block is the
 * third such derivation, added for the same reason.
 *
 * `warnOnce` / `resetWarnOnceLedger` are deliberately NOT here, for the reason
 * `resetPlatformMemo` is withheld: `resetWarnOnceLedger` is a test seam that
 * exists so a test asserting "warns exactly once" can clear the ledger between
 * cases, and exposing it lets a host suppress every config-typo warning. The
 * fence below names both so the omission is a checked decision rather than an
 * accident.
 *
 * Deliberately NOT re-listed here either: `editorMenus`, `registerContextAction`,
 * `unregisterContextAction`, the three id lists and their `is*Action` predicates.
 * All of those are on the PUBLIC barrel already, and this file's job is the
 * names a host cannot get there — duplicating the supported API onto the seam is
 * how a host ends up with two import paths to check a surface against one.
 */
export {
	actionAllowedInReadonly,
	bandActionDeclinedMessage,
	contextActionFailedMessage,
	lookupContextAction,
	lookupOrWarn,
	menusEnableTableHandles,
	missingContextTypeWarning,
	resolveMenuActionsMemo,
	// The guarded "which ids does this section carry" answer. Carried because
	// `table-handle-actions.svelte.ts` had NO shape guard of its own and asked
	// this question directly, so a partial host config threw inside a `$derived`.
	// Anything re-deriving a menu from a host config reads it here instead.
	//
	// `sectionActionIds` de-duplicates through `uniqueActionIds`, which is
	// exported for the same reason: a rewiring host that walks a config list itself
	// needs the repeat-removal, because a repeated id is an `each_key_duplicate`
	// throw in any keyed list it renders — the table handle bubble, which is why
	// this pair exists at all.
	sectionActionIds,
	sectionOpensOnHandle,
	sectionOpensOnHover,
	sectionOpensOnPress,
	uniqueActionIds,
	unknownContextActionWarning
} from './editor-menus';
