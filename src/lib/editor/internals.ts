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
// graph and the lowlight grammar set. That is deliberate: a host reaching this
// seam is one composing its own extension set and shell, which loads the whole
// graph anyway. A size-sensitive or non-editor consumer wants
// `$lib/editor/pure`, which reaches none of it.
//
// See docs/details/editor-public-surface.md.

// State (for a host that wants to rewire). `createFormIds` is the module's
// hydration-safe id allocator (null until `onMount`, so the attribute is
// omitted on the server rather than rendered as `id="undefined"`), and every
// form surface in the module allocates its DOM ids through it — so a host
// rewiring ANY of them needs it, and a hand-rolled replacement is exactly the
// kind of thing that silently breaks a second co-mounted editor.
export { createFormIds } from "./state/form-ids.svelte";
// The whole-graph factory, for a host replacing `Editor.svelte` with its own
// shell. Its return type rides along so the seam is nameable without
// instantiating it — the same `XState = ReturnType<typeof createXState>`
// convention every other state module here follows.
export {
  createEditorShellState,
  type EditorShellState,
  // The value type of `shell.palettes`. A host building its own palette panel
  // has to describe one to type its own prop.
  type PaletteConfig,
} from "./state/shell.svelte";
export {
  createPanelState,
  // The palette VOCABULARY, not just the factory. `PALETTE_IDS` is the single
  // source both `PaletteId` and `MenuId` are derived from — the reason a fifth
  // palette fails to compile rather than silently never rendering — and the two
  // predicates are the only way to ask "is this menu a palette" and "is it one
  // of the bubble's subordinate ones".
  PALETTE_IDS,
  isPaletteMenu,
  isCtxPaletteMenu,
  type PanelState,
  type MenuId,
  type PaletteId,
} from "./state/panel.svelte";
export { createToolbarState, type ToolbarState } from "./state/toolbar.svelte";
// `kbShortcut` (display labels) + `ariaShortcut` (aria-keyshortcuts values)
// share the lazy platform sniff — import both from here when rewiring.
//
// `resetPlatformMemo` is deliberately NOT re-exported: it is a TEST seam (drop
// the memo so a test can re-sniff after mocking `navigator`), and on the
// rewiring surface it is a footgun — a host calling it flips every toolbar on
// the page back to neutral `Ctrl`/`Control` labels with no way to recover.
// Tests import it from `./state/toolbar.svelte` directly, which is where it
// belongs.
export {
  kbShortcut,
  ariaShortcut,
  isPlatformReady,
  markPlatformKnown,
} from "./state/toolbar.svelte";
export {
  createFindState,
  FIND_DEBOUNCE_MS,
  FIND_SEED_MAX_CHARS,
  type FindState,
} from "./state/find.svelte";
// Both names: the store AND the bubble descriptor. `createHoverTracker` below
// takes a `getMenu: () => ContextMenuTarget | null`, so re-exporting only the
// store left this seam unusable without a deep import of the state module.
export {
  createContextMenuState,
  sameContextTarget,
  type ContextMenuState,
  type ContextMenuTarget,
  type ContextMenuIdentity,
} from "./state/context-menu.svelte";
export { createTooltipState, type TooltipState } from "./state/tooltip.svelte";
export {
  createTableGridState,
  TABLE_GRID_SIZE,
  TABLE_GRID_CELLS,
  type TableGridState,
} from "./state/table-grid.svelte";
export {
  createUploadState,
  type UploadState,
  // The return type of `uploadAndInsertFiles` / `uploadAndInsert`. A host
  // calling either needs to name the outcome to type its own handler, and the
  // three values ('done' | 'refused' | 'abandoned') are a contract, not an
  // implementation detail.
  type UploadOutcome,
} from "./state/upload.svelte";
export { createHoverTracker, type HoverTracker } from "./state/hover";
// The per-frame and per-timer helpers, for a host replacing the shell with its
// own surfaces: both are the module's single answer to "collapse a burst" and
// "run this later, once", and both carry a teardown verb a hand-rolled
// equivalent has to re-derive.
export { createRafCoalescer } from "./state/raf-coalesce";
export { createTimeout } from "./state/defer";
// The reactive viewport, for a host building its own floating surface — the
// module's own bubbles depend on it. `createViewportWatch` and its return type
// travel together because a host that stores the watch in typed state needs the
// type to name.
export { createViewportWatch, type ViewportWatch } from "./state/viewport-watch.svelte";
// The copy-flash timer, beside the other two "show it briefly, then retire it"
// helpers. It is on THIS seam rather than left to a re-skinner, because a second
// copy affordance is exactly the shape that got hand-written twice already, and
// `clear()` / `value` are the two members such a surface needs: retire early
// without retiring the store, and read the envelope without an identity test.
// See `state/copy-flash.svelte.ts`.
export { createCopyFlash } from "./state/copy-flash.svelte";
// The tiptap wiring itself, for a host that replaces `Editor.svelte` wholesale
// rather than restyling it — the two whose absence is a rewrite rather than a
// reskin.
export { wireEditorInstance } from "./mount-editor";
export { attachDocListeners } from "./doc-listeners";
export {
  createEditorActions,
  withEditor,
  runContextAction,
  isPromiseResult,
  applyTextColor,
  applyHighlight,
} from "./actions";
// `RunContextActionCtx` and `WithEditor` are here because `runContextAction` is
// a rewire seam: without them a host cannot name the type of the `ctx` it is
// about to pass, and `WithEditor` is what a host-supplied `menus` config has to
// type its `withEditor` field against.
export type { EditorActions, RunContextActionCtx, WithEditor } from "./actions";

// --- Table + DOM helpers (for a host that re-skins table UX) ---
export {
  computeHandles,
  pointerToCell,
  targetBandRect,
  caretCellInfo,
  // The cheap liveness half of `caretCellInfo` — which table the caret is in,
  // without the rows×cells `hasSpans` scan. A per-`pointermove` path wants
  // exactly this.
  caretTableEl,
  cellAtLogicalColumn,
  mergeOrSplit,
  // The cell handle's targets (see editor-tables.md §Merge and split): where the
  // selection's merge/split lives, and the box of a hovered merged cell.
  cellActionTarget,
  isCellSelection,
  spanningCellTarget,
  mergeOrSplitEnabled,
  // The header-toggle `aria-pressed` walk, shared by the two bubbles (the
  // band-scoped and caret-scoped forms). A host rendering its own table
  // actions needs it to give those toggles a state at all.
  headerPressedState,
  caretHeaderPressedState,
  tableHandleCommands,
  // The MOVE half: an absolute band reorder (the drag path and the four band
  // actions' one-step wrappers), and the hit test that turns a pointer position
  // into the band a drop lands on. A host that renders its own drag grips needs
  // both halves — the target and the dispatch.
  moveBandTo,
  dropTargetIndex,
  tableBubbleFlipsBelow,
  // The BAND vocabulary: the record that says which of the command ids live
  // on the row band, which on the column band, and which on neither. Both
  // floating surfaces reach for it cross-file — `TableHandles` walks
  // `TABLE_BAND` to build its bubble and `bandSideOf` to fill it, and
  // `ContextBubble` reads `headerAxisFor` to give the header toggles their
  // `aria-pressed`. `bandCommandOf` is the command half of `bandSideOf`: one
  // narrowing lookup, so a host dispatching a band id does not re-derive the
  // cast the record cannot express on its own.
  //
  // `BandRect` and `TableBandSide` travel with them because `bandSideOf` and
  // `headerAxisFor` return the latter and `targetBandRect` accepts the former:
  // a host that cannot name those cannot type its own wrappers around them.
  DELETE_TABLE_BAND_ID,
  TABLE_BAND,
  bandSideOf,
  bandCommandOf,
  bandCount,
  headerAxisFor,
  // The whole-table form of `cellAtLogicalColumn`'s per-row `occupied` set.
  // A host re-deriving logical-column geometry across a table's rows needs
  // the batched answer, not the per-row replay — and the batched answer is
  // what makes that O(rows × cells) rather than O(rows² × cells).
  occupiedColumnsByRow,
  // The two answers the component's preview and focus paths share: WHICH handle
  // carries a side (`computeHandles` returns a pair, and the order is not part
  // of the type), and whether two band rects describe the same band.
  handleFor,
  sameBandRect,
  type BandCommand,
  type BandRect,
  type HandlePosition,
  type HandleSide,
  type CellGeometry,
  type TableBandSide,
} from "./table-handles";
// `isDetached` / `composedElementFromEvent` / `elementFromPointFor` /
// `composedActiveElement` are here too: they are the four a host rewiring a
// portal, a pointer path or a focus path needs most — its own tooltip, its own
// hit test, its own shadow-safe mount, and the focus read that is correct
// inside a shadow root. `surface.dom.test.ts` therefore derives this block and
// diffs it: a fence that says "ALL of them" over a list is the shape that
// cannot see an omission.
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
  // The four a host that builds its OWN floating surface needs and would
  // otherwise deep-import (which `index.ts`'s header calls unsupported).
  // `canHitTestFromPoint` first: it is the availability half of
  // `elementFromPointFor`, and without it a caller cannot tell "this engine
  // has no hit test" from "nothing was there".
  canHitTestFromPoint,
  // The shadow-safe pointer gate for a listener bound to `window`, where
  // `e.target` is retargeted to the shadow host.
  eventInsideContainer,
  // Its scroll-side sibling: which scrolls move a container's client rect.
  scrollMovesContainer,
  isContainingShadowHost,
  // The viewport listener pair, which owns the capture so add and remove cannot
  // drift onto two different `VisualViewport`s. `captureVisualViewport` is
  // deliberately NOT here: it exists to be called by this helper, and a host
  // that needs the pair needs the helper.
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
  // that fails". The re-check of its own result is the half that is easy to
  // drop, because it reads as defensive rather than as the SSR arm it is.
  lastResortMount,
  setAriaControls,
  resolveBubbleTarget,
  closestEditorWrap,
  // All THREE focus policies. `focusedChainIfFocused` is here for the same
  // reason as the other two: a host that replaces a surface needs the rule
  // that decides whether an async command takes focus at all.
  focusedChain,
  focusedChainIfFocused,
} from "./menu-dom";

// Code-block language menu (for a host that re-skins the picker). The
// grouped-rows memo is self-invalidating: its change key is the registered
// grammar set, so a late registration — the background powershell / dockerfile /
// nginx grammars, or a host's own via `registerLanguageGrammar` — recomputes the
// rows on the next read. That is why the ONE manual seam, `resetGrammarMemo`,
// is test-only: production has nothing to invalidate by hand. See
// docs/details/editor-code-blocks.md.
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
  type CodeBlockNodeView,
} from "./code-block-highlight";
// `buildLanguageOptions`/`GROUP_ORDER` are canonical in the public barrel
// (`index.ts`) — import from `$lib/editor`, not from here. Only the types
// re-export here; the runtime catalog stays in the barrel.
export type { LanguageOption, GroupedLanguageRow } from "./code-languages";
// The two menu-DOM TYPES, which are pins like any other: `BubbleTarget` is what
// `resolveBubbleTarget` returns, so a host typing its own bubble's anchor
// variable needs it, and `surface.dom.test.ts` compiles against it to catch a
// rename.
export type { BubbleTarget } from "./menu-dom";

export {
  acquireUploadLock,
  setUploadLockPhase,
  releaseUploadLock,
  isUploadInFlight,
  getUploadLockPhase,
  abortUploadLock,
  // The refused-acquisition message builder. Two call sites each deriving the
  // same pick-vs-upload ternary independently is the duplication this removes
  // — so it belongs on the seam a host rewiring the picker can reach.
  uploadLockRefusedMessage,
  type UploadLockPhase,
} from "./upload-lock";

// Upload timing (for hosts/tests pinning the picker contract).
export {
  FALLBACK_CANCEL_MS,
  FOCUS_GRACE_MS,
  PICKER_CEILING_MS,
  UPLOAD_FETCH_TIMEOUT_MS,
  MAX_ALT_LENGTH,
  sanitizeImageAlt,
} from "./upload";

// Slash palette (for a host that wants to rewire the command list).
// `SlashCommand` is here because a host composing its own extension set cannot
// add the palette without it, and `internals` is the supported seam.
//
// The handler registry is a dependencies-free module of its own
// (`slash-handlers.ts`) but it is re-exported HERE too: `docs/editor.md` calls it
// the "canonical home" for the slash handler registry, and a canonical home a
// host may only reach by the deep import the same doc calls unsupported is not
// a home. Nothing is lost by having it on two surfaces — it pulls no tiptap
// value. Note the honest limit of the split: the block below
// already statically pulls the whole suggestion graph, so routing the registry
// through `slash-handlers` is a win in MODULE HYGIENE, not in bytes. The barrel
// split that actually saves bytes is `pure`, not this.
//
// ALL SIX of the registry's functions, and the list is the module's OWN
// export list rather than a hand-written subset: the progress pair
// (`setSlashProgressHandler` / `getSlashProgressHandler`) was missing, and
// `mount-editor.ts` deep-imports them — which is the exact situation this
// block's own comment rejects. `surface.dom.test.ts` pins the list, so the
// omission was invisible to the fence: the fence read the four names it was
// given, not the six the module has.
export {
  setSlashErrorHandler,
  setSlashUploadHandler,
  setSlashProgressHandler,
  getSlashErrorHandler,
  getSlashUploadHandler,
  getSlashProgressHandler,
} from "./slash-handlers";
export {
  SlashCommand,
  slashCommands,
  filterCommands,
  isImageUploadingRow,
  setSelectedIndex,
  type SlashCommandItem,
  type SlashCommandPopupState,
} from "./slash-command.svelte";

// Link mark (for a host composing its own extension set). `SafeLink` is a
// tiptap `Mark`, so on the PUBLIC barrel every host — and every editor page,
// through that barrel — would statically pull `@tiptap/extension-link` and
// with it `@tiptap/core`, defeating the deferred graph `mount-editor.ts`
// exists to provide. It belongs here for the same reason `SlashCommand` does:
// only a host building its OWN extension set needs the mark, and that is
// rewiring, which is what this seam is for. A host that wants just the
// protocol allowlist takes `SAFE_PROTOCOLS` / `FILE_PROTOCOL` from the barrel
// — those are plain constants in the tiptap-free `constants.ts`, and that is
// the pair new code should reach for.
export { SafeLink } from "./safe-link";

// URL gates (for a host with a custom image/link path). `uploadAndInsertImage`
// (public) takes a host `upload` callback and its returned URL is validated —
// but the GATES themselves are not on the PUBLIC barrel, so a host writing
// that callback has no supported way to validate a URL of its own. They are on
// this rewiring seam, which is where a host composing its own shell looks.
export {
  isSafeHref,
  isHttpOrRootRelativeUrl,
  safeHrefOrNull,
  normalizeUrl,
  openInNewTab,
  markdownDestination,
  markdownTitle,
  markdownAlt,
} from "./link-url";
// The IMAGE half of the same seam. The two image-source gates and the
// stored-content audit all live in `safe-content.ts`, so they are here too:
// `isSafeImageSource` (render: shape + inert `data:`) and
// `isStorableImageSource` (audit/parse: shape only, because inline base64 is
// never persisted) are the pair `extensions.ts` uses, and the split between
// them is the whole point — read the docstrings before picking one.
//
// `hasSafeContentAttributes` answers `true` for the content it INSPECTED, and
// it stops walking at `MAX_CONTENT_WALK_DEPTH` (100). Nothing past that depth
// is verdict-bearing, so a host reading it as "this stored document is fully
// audited" is trusting a stronger claim than the predicate makes; the render
// gates get away with it because they run on the node they are about to mount.
// `MAX_CONTENT_WALK_DEPTH` is exported beside it for this reason — treat a
// deeper subtree as unverified, not as clean.
export {
  isSafeImageSource,
  isStorableImageSource,
  hasSafeContentAttributes,
  MAX_CONTENT_WALK_DEPTH,
  // Carried because a host rendering stored JSON itself needs to know what the
  // audit will accept for `codeBlock.language` — the value reaches a class
  // attribute and a markdown fence delimiter, so a host that skips the gate
  // is making the choice this predicate makes.
  SAFE_CODE_LANGUAGE_RE,
  emptyDoc,
} from "./safe-content";

// Panel chrome (for a host that re-skins floating panels). EVERY export, not
// two: `escapeToClose` is the Escape handler every shared form control wires
// (LinkForm, ImageForm), `isSameLiveEditor` is this module's single home for
// the "same live editor" identity guard that both state stores read, and
// `focusEditor` is the synchronous half of `deferDocumentRefocus` — the one
// every keyboard close has to use, since the deferred half self-suppresses
// while the closing surface is still mounted.
//
// "EVERY", not a number: a count is only right on the day it is written.
// `surface.dom.test.ts` derives the expected set from `panel-focus.ts` and diffs it
// against this block — a fence that enumerates a list cannot see an omission,
// so the list is derived rather than counted.
//
// `makeFocusDocument` and `makeEditorSeam` are the compositions a host
// replacing either floating surface builds, and `refocusIfSlotFree` is the
// "…unless something already took the surface" half every keyboard/pointer
// reclaim had to spell for itself. See `panel-focus.ts`.
//
// (Inside the block, not above it: `surface.dom.test.ts` derives this block's
// members by splitting on commas, so a comment between two entries would be
// read as part of the preceding name.)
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
  refocusIfSlotFree,
} from "./panel-focus";

// Placement / a11y primitives. The WHOLE roving surface, and "whole" is
// DERIVED rather than declared: `surface.dom.test.ts` reads this module's actual
// exports on every run and diffs them against this block, so a new export that
// forgets the seam fails the moment it is written. A "subset" here is the shape
// the file's lesson names: a fence that walks an ENUMERATED list has checked
// the list, not the space.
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
  // it CONSUMES from drifting apart.
  arrowAxis,
  roveButtonsFromEvent,
} from "./roving";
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
  // The wall-clock half of the same wait: a host replacing `Editor.svelte`
  // runs the spin for itself, and a frame-only iteration parks the
  // continuation in a background tab (rAF is paused there).
  MOUNT_WAIT_SLICE_MS,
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
  REPOSITION_EPSILON_PX,
  // The press-to-drag tolerance of a table handle, beside the geometry it
  // moves. A host rendering its own grips must not re-invent the number.
  DRAG_THRESHOLD_PX,
  sameRectWithin,
} from "./placement";
// `COPY_FLASH_MS` is NOT in the `placement` block above: it is a copy-UI
// duration, and that block is geometry. Its single home is `./clipboard`; this
// file is the rewire seam, so a host replacing the floating surfaces has ONE
// place to look.
export { COPY_FLASH_MS } from "./clipboard";

/**
 * `editor-menus.ts`'s predicate vocabulary, on the rewire surface alongside the
 * modules that CONSUME it.
 *
 * The block is fenced as complete by CHECK: `surface.dom.test.ts` derives the
 * expected set from `editor-menus.ts` and diffs it, exactly as it does for
 * `panel-focus.ts` and `menu-dom.ts`.
 *
 * `warnOnce` / `resetWarnOnceLedger` are deliberately NOT here, for the reason
 * `resetPlatformMemo` is withheld: `resetWarnOnceLedger` is a test seam that
 * exists so a test asserting "warns exactly once" can clear the ledger between
 * cases, and exposing it lets a host suppress every config-typo warning.
 *
 * Deliberately NOT re-listed here either: `editorMenus`, `registerContextAction`,
 * `unregisterContextAction`, the three id lists and their `is*Action` predicates
 * are all on the PUBLIC barrel already, and this file's job is the names a host
 * cannot get there.
 */
export {
  actionAllowedInReadonly,
  bandActionDeclinedMessage,
  contextActionFailedMessage,
  lookupContextAction,
  lookupOrWarn,
  menusEnableTableHandles,
  missingContextTypeWarning,
  // The reactive edge for a host REGISTRATION, and the peer of
  // `resolveMenuActionsMemo` for the reason that name is here: a host rendering
  // its own action row derives it inside a `$derived`, and the memo's
  // `registryVersion` is a plain module counter — invisible to a rune — so a
  // registration or unregister made while that row is open would render the
  // previous set, or keep rendering a row that is gone.
  onRegistryChange,
  resolveMenuActionsMemo,
  // The guarded "which ids does this section carry" answer. Carried because
  // `table-handle-actions.svelte.ts` had NO shape guard of its own and asked
  // this question directly, so a partial host config threw inside a
  // `$derived`.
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
  unknownContextActionWarning,
  // The third config fault, beside the two warnings above it: a section whose
  // own `event` can never open it. On the rewire surface because its CALL SITE
  // is the wiring — `wireEditorInstance` is where a host's config first meets
  // the module, and a host replacing `Editor.svelte` wholesale supplies its own
  // call (there is no resolver that can report this one: a section that never
  // opens is never resolved).
  warnUnreachableMenus,
  // The one NUMERIC field in the config, and its normalizer. A host that owns
  // the hover wiring (rather than letting `state/hover.ts` do it) hands the
  // delay to its own timer, and `setTimeout(fn, NaN)` is `0` — the bubble opens
  // on contact. `DEFAULT_SHOW_DELAY_MS` is carried beside it so that host's
  // fallback is the same 350ms rather than a second opinion.
  hoverShowDelayMs,
  DEFAULT_SHOW_DELAY_MS,
  // The rule a host rebuilding `ContextBubble` has to re-implement otherwise:
  // which of the table actions belong to the SELECTION bubble, and which are
  // band actions the handles own.
  SELECTION_TABLE_ACTION_IDS,
  resolveSelectionTableActions,
  // The same rule for a code-block selection: the formatting rows cannot
  // apply there, so the bubble carries only the copy actions.
  resolveCodeBlockSelectionActions,
} from "./editor-menus";
