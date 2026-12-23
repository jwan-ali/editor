/**
 */
import { describe, expect, expectTypeOf, it } from "vitest";
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  blankLineComments,
  blankSourceComments,
  moduleSources as walkModule,
  relativeSpecifiers,
} from "./testing/fence-blank";
import * as publicSurface from "./index";
import * as internals from "./internals";
// The type-only re-exports, imported so this file COMPILES against them: an
// `export type` produces no runtime key, so the key-set test below cannot see
// one, and this import is the pin. `PinnedTypes` keeps the list honest from the
// other end. See docs/details/editor-testing.md.
import type {
  BubbleTarget,
  BandCommand,
  BandRect,
  CellGeometry,
  CodeBlockNodeView,
  CodeBlockViewProps,
  ContextMenuIdentity,
  ContextMenuState,
  ContextMenuTarget,
  EditorActions,
  EditorShellState,
  FindState,
  GroupedLanguageRow,
  HandlePosition,
  HandleSide,
  HoverTracker,
  LanguageMenu,
  LanguageMenuRow,
  LanguageOption,
  MenuId,
  PaletteId,
  PaletteConfig,
  PanelState,
  RunContextActionCtx,
  SlashCommandItem,
  SlashCommandPopupState,
  TableBandSide,
  TableGridState,
  ToolbarState,
  TooltipState,
  UploadLockPhase,
  UploadOutcome,
  UploadState,
  ViewportWatch,
  WithEditor,
} from "./internals";
import * as pure from "./pure";
import { readSource } from "./testing/read-source";

/**
 * The module's PUBLISHED CONTRACT, pinned: the exact key set of all three
 * entry points, not just that they resolve.
 *
 * Both directions matter. A rename or a removal in `internals.ts` breaks every
 * rewiring host while no in-repo import fails — the barrel's only importer is
 * this file's namespace import. And a surface that quietly WIDENED is
 * indistinguishable from an intentional addition, so `docs/editor.md`'s
 * "Public surface" list can silently stop matching.
 *
 * Regenerating after an intentional change means updating that list in the same
 * change. See docs/details/editor-public-surface.md.
 */

/** The documented public surface, from docs/editor.md § "Public surface". */
const PUBLIC_SURFACE = [
  "default",
  "Editor",
  "normalizeUrl",
  "openInNewTab",
  "isSafeHref",
  // The render/open gate that refuses `file:` — the narrower half of the pair
  // above, on the barrel because a host rendering its own anchor needs it.
  "isRenderableHref",
  "applyLink",
  "SAFE_PROTOCOLS",
  "FILE_PROTOCOL",
  "safeFilenameBase",
  "MAX_FILENAME_BYTES",
  "downloadMarkdownFile",
  "markdownFilename",
  "REVOKE_OBJECT_URL_MS",
  "copyText",
  "COPY_FLASH_MS",
  "pickImageFile",
  "uploadImageFile",
  "uploadAndInsertImage",
  "MAX_IMAGE_BYTES",
  "MAX_IMAGE_MB",
  // The shared superlinear-shape ceiling. On the barrel because two modules
  // bound a regex with it (`link-url.ts`'s two URL shapes, `extensions.ts`'s
  // markdown fence probe) and a host writing its own content probe needs the
  // same number, not a third copy of it.
  "MAX_SHAPE_TEST_LENGTH",
  "UPLOAD_NOT_CONFIGURED_MESSAGE",
  "UPLOAD_IN_FLIGHT_MESSAGE",
  "PICKER_OPEN_MESSAGE",
  "IMAGE_INSERTED_MESSAGE",
  "IMAGE_INSERT_FAILED_MESSAGE",
  "IMAGE_UPLOAD_TIMEOUT_MESSAGE",
  "IMAGE_UPLOAD_FAILED_MESSAGE",
  "IMAGE_UPLOAD_BAD_RESPONSE_MESSAGE",
  "imageTooLargeMessage",
  "imageUploadHttpMessage",
  "imagesInsertedMessage",
  "NON_IMAGE_MESSAGE",
  "SVG_NOT_SUPPORTED_MESSAGE",
  "UNSUPPORTED_IMAGE_MESSAGE",
  "UPLOADING_IMAGE_MESSAGE",
  "UPLOADING_IMAGE_ROW_LABEL",
  "IMAGE_COMMAND_TITLE",
  "isSafeCssColor",
  "IMAGE_STATUS_MS",
  "TEXT_COLORS",
  "HIGHLIGHT_COLORS",
  "COLOR_NAMES",
  // A host composing its own form surface needs the same no-autocorrect
  // contract the module's own inputs use, and hand-copying the four
  // attributes is exactly the drift `constants.ts` prevents. On the barrel
  // because `constants.ts` is tiptap-free and these are too.
  "PLAIN_TEXT_INPUT_ATTRS",
  "PROSE_INPUT_ATTRS",
  "createClientExtensions",
  "createExportExtensions",
  "createImportExtensions",
  "editorMenus",
  "resolveMenuActions",
  "registerContextAction",
  "unregisterContextAction",
  "COPY_ACTION_IDS",
  "isCopyAction",
  // The toggle contract, and the same argument as the two above it: a host
  // registering its own toggle action gets no pressed state until its id is
  // here. Paired on the barrel so the pair is discoverable as a pair — the
  // module's only "a host adds its own id" lists.
  "TOGGLE_ACTION_IDS",
  "isToggleAction",
  // The third of the trio, same argument again: a host action that refuses an
  // unsafe target URL renders a LIVE button that then silently does nothing
  // until its id is here. `copy` is the built-in that proves it — it gates on
  // `isSafeHref` exactly as `open` does.
  "HREF_GATED_ACTION_IDS",
  "isHrefGatedAction",
  "buildLanguageOptions",
  "compareLanguageLabels",
  "GROUP_ORDER",
];

/**
 * The `internals.ts` rewiring seams a host is told it can rely on: the SUBSET
 * the docs name as the reason the seam exists, each with the reason it is on
 * the list. Not an exhaustive key pin — the exhaustiveness is asserted
 * separately, by the key-set test below.
 * See docs/details/editor-public-surface.md.
 */
const REWIRING_SEAMS = [
  "createEditorShellState",
  "createPanelState",
  // The palette vocabulary travels with the factory: `PALETTE_IDS` is the
  // source `PaletteId`/`MenuId` derive from (a fifth palette is a COMPILE
  // error), and the two predicates answer "is this a palette" / "is it the
  // bubble's subordinate one".
  "PALETTE_IDS",
  "isPaletteMenu",
  "isCtxPaletteMenu",
  "createFindState",
  "createContextMenuState",
  "createTooltipState",
  "createTableGridState",
  "createUploadState",
  "createHoverTracker",
  "createToolbarState",
  "createFormIds",
  "createRafCoalescer",
  "createTimeout",
  // The two factories with no other route to a host: `createViewportWatch` is
  // reactive state both floating surfaces depend on, and `createCopyFlash` is
  // the timer behind the bubble's copy confirmation (`clear()`/`value` for a
  // host adding a second copy affordance).
  "createViewportWatch",
  "createCopyFlash",
  // The tiptap wiring and the window/document listener bundle: the two entry
  // points a host needs when it replaces `Editor.svelte` rather than restyling
  // it.
  "wireEditorInstance",
  "attachDocListeners",
  // Liveness / focus vocabulary. `focusEditor` is the synchronous reclaim
  // seam every keyboard close has to use (the deferred half self-suppresses
  // while the closing surface is still mounted).
  "liveEditor",
  "isSameLiveEditor",
  "focusPanelOnOpen",
  "focusEditor",
  "deferDocumentRefocus",
  "escapeToClose",
  // The accessor half of the same liveness seam: the rule that decides which
  // accessor wins (`liveEditor(editor ?? getEditor())`), on no barrel. See
  // the derived `panel-focus` check below.
  "resolveActiveEditor",
  // The composition of the two above — `focusEditor(resolveActiveEditor(...))`,
  // so a host replacing either floating surface gets the same binding.
  "makeFocusDocument",
  // That composition TOGETHER — the pair both surfaces build in one call, so a
  // rewiring host does not re-derive which editor a surface was given.
  "makeEditorSeam",
  // The "…unless something already took the surface" half, which every reclaim
  // site would otherwise spell for itself.
  "refocusIfSlotFree",
  "withEditor",
  "runContextAction",
  "applyTextColor",
  "applyHighlight",
  "createEditorActions",
  "clampLeft",
  "clampCenter",
  "flipAboveBelow",
  "getViewport",
  "REPOSITION_EPSILON_PX",
  "wrapIndex",
  "roveFocus",
  "handleMenuKeys",
  // The bubble trio.
  "handleBubbleKeys",
  "isRovingNavKey",
  "isNavKey",
  "bubbleFocusLatch",
  // The rest of the roving surface, which the derived `roving` check above
  // now makes exhaustive — each is called by code this seam exists to hand a
  // host.
  "bubbleFocusIn",
  "bubbleFocusLatchPair",
  "handleDismissKeys",
  "arrowAxis",
  "roveButtonsFromEvent",
  "isComposing",
  "composedActiveElement",
  "composedElementFromEvent",
  "elementFromPointFor",
  "setAriaControls",
  "resolveBubbleTarget",
  "editorMount",
  "mountFromElement",
  "caretCellInfo",
  "caretTableEl",
  "cellAtLogicalColumn",
  "mergeOrSplit",
  "mergeOrSplitEnabled",
  "cellActionTarget",
  "isCellSelection",
  "spanningCellTarget",
  "headerPressedState",
  "caretHeaderPressedState",
  "safeHrefOrNull",
  "isSafeImageSource",
  "isStorableImageSource",
  "acquireUploadLock",
  "releaseUploadLock",
  "uploadLockRefusedMessage",
  "kbShortcut",
  "ariaShortcut",
  // The slash-palette handler registry. `docs/editor.md` names
  // `slash-handlers` its canonical home. ALL SIX of them: the progress
  // pair was missing from this list AND from the seam, and
  // `mount-editor.ts` deep-imports it — the exact situation the seam's own
  // comment rejects. A list read from the module's own exports cannot go
  // stale the same way.
  "setSlashErrorHandler",
  "setSlashUploadHandler",
  "setSlashProgressHandler",
  "getSlashErrorHandler",
  "getSlashUploadHandler",
  "getSlashProgressHandler",
  // The link mark, moved off the public barrel: it statically pulls
  // `@tiptap/extension-link` → `@tiptap/core`, and a host that only wanted a
  // URL helper or a message constant should not pay for that.
  "SafeLink",
];

/**
 * The rest of the rewiring surface, and why this file has two lists.
 *
 * `REWIRING_SEAMS` is the hand-curated one: each name carries a comment
 * saying why a host needs it. Exhaustiveness is asserted separately, by the
 * key-set test below, and these two lists are what satisfy it: one for the
 * VALUE re-exports, one for the TYPE-only ones. A name added to `internals.ts`
 * has to be added to one of them — the moment someone decides whether it
 * belongs on a host-facing surface at all. A name REMOVED has to be deleted
 * from the list too, so the removal fails a test instead of passing silently.
 *
 * **These lists pin; they do not DERIVE, so they cannot see an omission** —
 * which is why five of the modules re-exported below are additionally fenced
 * by deriving their expected set from the module itself (`menu-dom`,
 * `panel-focus`, `editor-menus`, `table-handles`, `roving`). Their entries here
 * are the pin that catches a REMOVAL.
 * See docs/details/editor-public-surface.md.
 */
const ALSO_PINNED = [
  // Table-handle and slash-palette mechanics, for a host building its own surface
  // against the same registry and suggestion graph.
  "computeHandles",
  "pointerToCell",
  "targetBandRect",
  // The MOVE half: an absolute band reorder and the drop hit test, so a host
  // rendering its own drag grips does not have to re-derive either.
  "moveBandTo",
  "dropTargetIndex",
  "tableHandleCommands",
  "tableBubbleFlipsBelow",
  // The band vocabulary that says WHICH of those commands live on the row band,
  // the column band, or neither — the record that maps a command id to a band.
  "TABLE_BAND",
  "bandSideOf",
  // The command half of the same vocabulary: the one narrowing lookup over
  // `TABLE_BAND`, so a host dispatching a band id does not re-derive the cast.
  "bandCommandOf",
  // How many bands a side has, colspan-aware: the answer the keyboard move's
  // edge needs before `moveBandTo` clamps an out-of-range target.
  "bandCount",
  "headerAxisFor",
  "buildLanguageMenu",
  "createCodeBlockNodeView",
  "ensureExtraGrammars",
  "refreshCodeBlockDecorations",
  "registerLanguageGrammar",
  "slashCommands",
  "filterCommands",
  "setSelectedIndex",
  // `editor-menus.ts`'s predicate vocabulary, which reached NO rewire surface
  // while this barrel re-exported every module that CONSUMES it. Only the
  // names the PUBLIC barrel does not already carry are re-exported here.
  "actionAllowedInReadonly",
  "bandActionDeclinedMessage",
  "contextActionFailedMessage",
  "lookupContextAction",
  "lookupOrWarn",
  "menusEnableTableHandles",
  "missingContextTypeWarning",
  // The MEMOIZED resolver, over the public `resolveMenuActions`: a rewiring
  // host's own bubble derives inside a `$derived` whose invalidation edge is a
  // whole `ContextMenuTarget` object.
  "resolveMenuActionsMemo",
  // The memo's SELECTION-scoped sibling: the filter and its identity cache in one
  // place, shared with the bubble so the two cannot diverge.
  "resolveSelectionTableActions",
  // The code-block half of that rule: a host rebuilding the selection bubble
  // would otherwise re-spell "only the copy actions apply inside a code block".
  "resolveCodeBlockSelectionActions",
  // One rect comparison for the four surfaces that ask it — a host re-anchoring
  // its own overlay needs the same tolerance, not a fifth hand-written walk.
  "sameRectWithin",
  // …and its reactive EDGE, which the memo cannot be for a `$derived`: the
  // registry version the memo reads is a plain module counter, so a host
  // registering an action while its own row is open has to be told.
  "onRegistryChange",
  "sectionOpensOnHandle",
  "sectionOpensOnHover",
  "sectionActionIds",
  // With `sectionActionIds`, because it is what `sectionActionIds` calls: a
  // repeated id is an `each_key_duplicate` throw in any keyed list it renders.
  "uniqueActionIds",
  "sectionOpensOnPress",
  "unknownContextActionWarning",
  // The THIRD config warning, and the one no resolver can produce: a section
  // whose `event` its own target type never asks for is never resolved, so
  // nothing else in the module ever notices it. The call site is the wiring
  // (`wireEditorInstance`), which is why a rewiring host needs the predicate
  // rather than the call.
  "warnUnreachableMenus",
  // The config's ONE numeric field and its normalizer. A host that owns the
  // hover wiring hands `showDelay` to its own timer, where a non-finite value
  // is `setTimeout(…, 0)` — the bubble opens on contact. The default travels
  // beside it so that host's fallback cannot become a second opinion.
  "hoverShowDelayMs",
  "DEFAULT_SHOW_DELAY_MS",
  "SELECTION_TABLE_ACTION_IDS",
  // Menu DOM helpers, and the count is asserted rather than the word "ALL" being
  // trusted: a fence pins what IS there and cannot see what is missing.
  "selectElement",
  "selectImageElement",
  "deleteImageAtElement",
  "isDetached",
  "canHitTestFromPoint",
  "eventInsideContainer",
  "scrollMovesContainer",
  "isContainingShadowHost",
  "listenOnVisualViewport",
  "clickTransientAnchor",
  "observeSize",
  // Pairs with 'cellAtLogicalColumn': the batched form of the per-row `occupied`
  // set it otherwise rebuilds from scratch, and the difference between
  // O(rows x cells) and O(rows^2 x cells) for a host re-deriving geometry.
  "occupiedColumnsByRow",
  // The by-side handle lookup and the band-rect value compare. `computeHandles`
  // returns a pair whose ORDER is not in the type, so a host drawing its own
  // band needs the by-side question; the preview writer needs the compare.
  "handleFor",
  "sameBandRect",
  "lastResortMount",
  "closestEditorWrap",
  "syncPortalTheme",
  "anchorVisibleInContainer",
  "attachBelowOrFlipAbove",
  "bubbleFlipFor",
  "emptyDoc",
  // Roving/keyboard vocabulary beyond `handleMenuKeys` and the `liveEditor` family
  // (both pinned above) — the selectors the roving functions match on, so a
  // host's markup roves the same way.
  "focusEdge",
  // The focus-chain seam, so a rewiring host's own commands spell the focus
  // policy the way the module's call sites now do. `focusedChainIfFocused`
  // answers "should this async command take focus at all".
  "focusedChain",
  "focusedChainIfFocused",
  "handleEscape",
  "isTypingTarget",
  "ROVE_BUTTON_SELECTOR",
  "BUBBLE_ROVE_SELECTOR",
  "BUBBLE_CARD_ROVE_SELECTOR",
  "TEXT_FIELD_SELECTOR",
  "CONTENTEDITABLE_SELECTOR",
  // Placement arithmetic plus the thresholds it compares against, so a host
  // positioning its own surface matches the module's own geometry.
  "VIEWPORT_MARGIN_PX",
  "PANEL_GAP_PX",
  "BUBBLE_GAP_PX",
  "TABLE_BUBBLE_HEIGHT_PX",
  "TABLE_BUBBLE_OFFSET_PX",
  "CONTEXT_MENU_FLIP_PX",
  "TOOLTIP_FLIP_PX",
  "TOOLTIP_GAP_PX",
  "TOOLTIP_MAX_WIDTH_PX",
  "READONLY_FIND_GAP_PX",
  "CODE_LANG_MENU_GAP_PX",
  "PANEL_UNANCHORED_TOP_OFFSET_PX",
  "PANEL_UNANCHORED_BREAKPOINT_PX",
  "PANEL_UNANCHORED_MARGIN_WIDE_PX",
  "PANEL_UNANCHORED_MARGIN_NARROW_PX",
  "SLASH_POPUP_Z_INDEX",
  "MOUNT_WAIT_FRAMES",
  // The wall-clock bound on one mount-wait iteration, beside the frame
  // budget it modifies: a host running the spin itself needs both.
  "MOUNT_WAIT_SLICE_MS",
  // Press-to-drag tolerance, so a host's own grips use the module's number.
  "DRAG_THRESHOLD_PX",
  "TOOLTIP_EST_BASE_PX",
  "TOOLTIP_EST_PER_CHAR_PX",
  "TOOLTIP_EST_KBD_BASE_PX",
  "TOOLTIP_EST_KBD_PER_CHAR_PX",
  // Timing and limit constants, so a host reimplementing a surface inherits the
  // module's timings rather than inventing near-misses.
  "HOVER_CLOSE_GRACE_MS",
  "TOOLTIP_DELAY_MS",
  "TOUCH_FOCUS_QUIET_MS",
  "COPY_FLASH_MS",
  "DELETE_TABLE_BAND_ID",
  "FIND_DEBOUNCE_MS",
  "FIND_SEED_MAX_CHARS",
  "FALLBACK_CANCEL_MS",
  "FOCUS_GRACE_MS",
  "PICKER_CEILING_MS",
  "UPLOAD_FETCH_TIMEOUT_MS",
  "MAX_ALT_LENGTH",
  "MAX_CONTENT_WALK_DEPTH",
  "TABLE_GRID_SIZE",
  "TABLE_GRID_CELLS",
  // Upload-lock, content-audit and URL helpers. The lock is pinned as a group
  // deliberately: a host reaching for one of these is reimplementing the
  // single-flight guard, and half a lease is worse than none.
  "setUploadLockPhase",
  "isUploadInFlight",
  "getUploadLockPhase",
  "abortUploadLock",
  "isImageUploadingRow",
  "sanitizeImageAlt",
  "isHttpOrRootRelativeUrl",
  "markdownDestination",
  "markdownTitle",
  "markdownAlt",
  "hasSafeContentAttributes",
  "SAFE_CODE_LANGUAGE_RE",
  "isSafeHref",
  "normalizeUrl",
  "openInNewTab",
  "isPlatformReady",
  "markPlatformKnown",
  "isPromiseResult",
  "sameContextTarget",
  "resetGrammarMemo",
  "SlashCommand",
];
/**
 * The type-only half. A `export type { … } from` produces NO runtime key, so
 * the key-set test above cannot see these — `Object.keys` on the namespace
 * omits every one of them, and a rename would slip through a suite that is
 * otherwise exhaustive.
 *
 * So they are pinned at COMPILE time instead: this tuple names each one, and
 * `expectTypeOf` below uses it, which means `pnpm check` fails if the barrel
 * drops or renames any of them.
 */

/**
 * The menu-DOM surface a rewiring host gets, cross-checked against what
 * `menu-dom.ts` actually exports.
 *
 * The pin list above can only fail when a name is REMOVED from it, so the
 * expected set is derived from the module and diffed: an export that never
 * reaches the barrel is the thing that fails.
 *
 * `DELIBERATELY_PRIVATE` is the exemption list, and it is checked to be exactly
 * what it claims. See docs/details/editor-testing.md.
 */
describe("the internals barrel carries the whole menu-DOM surface", () => {
  // `captureVisualViewport` exists only so `listenOnVisualViewport` can call
  // it — a two-name seam split for one internal call.
  //
  // `asElement` / `asNode` are private for a stronger reason: they answer a
  // question about THIS module's own DOM reads, and a rewiring host has its
  // own elements in its own realm, where `instanceof` already works.
  //
  // `pressIsForEditor` / `enclosingModal` are how the editor's OWN listeners decide whose
  // key press it is; no host has asked for them, and publishing is hard to take back.
  const DELIBERATELY_PRIVATE = [
    "captureVisualViewport",
    "asElement",
    "asNode",
    "pressIsForEditor",
    "enclosingModal",
  ];

  it("re-exports every menu-dom export except the documented ones", () => {
    const source = readSource(join(__dirname, "menu-dom.ts"));
    const exported = [
      ...source.matchAll(/^export (?:const|function|async function|type) (\w+)/gm),
    ].map((m) => m[1]);
    // `type` exports are erased at runtime, so they are checked by
    // `PinnedTypes` instead; only the value surface is diffed here.
    const values = exported.filter(
      (name) => !new RegExp(`^export type ${name}\\b`, "m").test(source),
    );
    expect(values.length).toBeGreaterThan(10);
    // Comments are blanked BEFORE the block is located and split, for the same
    // reason the sibling derivations below do it: these blocks carry an
    // explanatory comment per entry, so a `{@link …}` brace or a comment's own
    // comma would otherwise be read as a name.
    const barrel = blankSourceComments(readSource(join(__dirname, "internals.ts")));
    // The block is located by its SPECIFIER and read only UP TO it. The earlier
    // version sliced from the block's opening `export {` to the END of the
    // barrel, so a name carried by any LATER re-export statement satisfied it —
    // a reader wider than the construct it claims to read, which reports
    // coverage it never checked. Every sibling derivation in this file bounds
    // its block the same way.
    const SPECIFIER = "} from './menu-dom';";
    const specifierAt = barrel.indexOf(SPECIFIER);
    expect(specifierAt, "the menu-dom block exists").toBeGreaterThan(-1);
    const carried = barrel
      .slice(barrel.lastIndexOf("export {", specifierAt), specifierAt)
      .replace("export {", "")
      .split(",")
      .map((n) => n.trim())
      .filter(Boolean);
    const missing = values.filter(
      (name) => !DELIBERATELY_PRIVATE.includes(name!) && !carried.includes(name!),
    );
    expect(missing).toEqual([]);
    // …and the block carries nothing extra, so a rename on one side cannot
    // leave a stale name behind that merely looks like coverage.
    expect(carried.filter((name) => !values.includes(name))).toEqual([]);
    // Non-vacuity: the reader found the block it names, and the documented
    // omissions really are omitted — a reader that read an EMPTY block would
    // satisfy the diff above for the wrong reason and report every private
    // name as a gap instead.
    expect(carried.length, "the reader read the block").toBeGreaterThan(10);
    expect(carried, "the documented omissions are omitted").not.toContain("asElement");
  });

  it("keeps the mutable registry off both barrels", () => {
    // `contextMenuRegistry` is the one mutable map in the module, and its own
    // policy comment says only its ENTRIES are sealed. It stays exported for this
    // repo's tests, which need somewhere to observe registration order and the
    // freeze — so the check that matters is that no host can reach it, which
    // means it must not be re-exported from either barrel. A host that did reach
    // it could assign over a sealed map and change every later instance.
    for (const barrel of ["index.ts", "internals.ts"]) {
      expect(readSource(join(__dirname, barrel))).not.toContain("contextMenuRegistry");
    }
  });

  it("names every deliberate omission, and says which", () => {
    // The exemption list is the one place a further gap could be introduced
    // silently, so its contents are asserted rather than trusted.
    expect(DELIBERATELY_PRIVATE).toEqual([
      "captureVisualViewport",
      "asElement",
      "asNode",
      "pressIsForEditor",
      "enclosingModal",
    ]);
    const source = readSource(join(__dirname, "menu-dom.ts"));
    for (const name of DELIBERATELY_PRIVATE) {
      expect(source).toContain(`function ${name}(`);
    }
  });

  /**
   * No bare `instanceof` against a DOM constructor outside `menu-dom.ts`.
   *
   * `instanceof` compares against ONE realm's constructor, so for a node in an
   * `<iframe>` (or a second `window` in a test) it is false for a perfectly
   * ordinary element. The module supports that topology — `table-handles.ts`
   * calls a cross-realm table cell a supported case — and the failure is
   * SILENT rather than a throw, which is what makes it worth a fence.
   *
   * THE MUTATION: reintroducing `event.target instanceof Node` in
   * `code-block-highlight.ts` fails this. Comments are stripped, so the two
   * sites that NAME `instanceof` in prose do not trip it.
   * See docs/details/editor-focus.md.
   */
  it("routes DOM identity checks through the realm-safe accessors", () => {
    // `menu-dom.ts` is the DEFINITION of the accessors, so it necessarily
    // contains the pattern it teaches against — and its docstring quotes it
    // as the anti-pattern.
    const offenders = walkModule([".ts", ".svelte"])
      .filter((entry) => !entry.rel.endsWith("menu-dom.ts"))
      .flatMap((entry) =>
        blankSourceComments(entry.source)
          .split("\n")
          .map((line, i) => ({ rel: entry.rel, line: i + 1, text: line }))
          .filter((row) =>
            /instanceof\s+(Node|Element|HTMLElement|HTMLInputElement)\b/.test(row.text),
          )
          .map((row) => `${row.rel}:${row.line}`),
      );
    expect(offenders).toEqual([]);
  });

  /**
   * A doc path in a comment is a CLAIM that the file exists.
   *
   * `extensions.ts`'s DEV-only `droppedTextAlignWarning` pointed a host
   * developer at a doc that has never existed, and it was invisible to every
   * other fence: it is prose about a path, not a use of one.
   *
   * **The fence reads comments too, and that is the point** — a reader that
   * skipped comments would let the fix re-introduce the defect through the
   * paragraph explaining it. See docs/details/editor-testing.md.
   */
  it("every docs/ path a source comment names exists on disk", () => {
    // `src/lib/editor` → the repo's `docs/` directory, which is the only
    // place a module comment points at. Derived from this file's own
    // location rather than `process.cwd()`, which depends on where the
    // runner was invoked.
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
    const offenders = walkModule([".ts", ".svelte"])
      .flatMap((entry) =>
        [...entry.source.matchAll(/docs\/[A-Za-z0-9/._-]+\.md/g)].map((m) => ({
          rel: entry.rel,
          index: m.index,
          path: m[0],
        })),
      )
      .filter((row) => !existsSync(join(repoRoot, row.path)))
      .map((row) => `${row.rel} → ${row.path}`);
    expect(offenders).toEqual([]);
  });

  /**
   * The other half of the docs-path rule, in the one place it is most
   * expensive: **fences**.
   *
   * `mount-editor.dom.test.ts` carried four `:NNN` coordinates in the comment
   * above its readonly-Escape case, every one already wrong.
   *
   * **The reader must NOT blank comments** — the coordinate IS in a comment,
   * so blanking them first makes the reader unable to see its own subject.
   * §17's rule is "blank comments before matching a REGULE"; here the thing
   * under test is prose itself, so prose is the input.
   *
   * Only the `:NNN` shorthand that names a LINE rather than a symbol is
   * forbidden. See docs/details/editor-testing.md.
   *
   * **The scope covers the TEST files as well as the module's own sources**,
   * because the defect it exists for was in a test file and the walker skips
   * those by design. The one exclusion is THIS file, derived from its own
   * path rather than named — a fence's reader test has to spell the shape it
   * exists for, so the file the reader lives in cannot be policed by it.
   */
  it("no source or test COMMENT points at a bare line number", () => {
    // A KNOWN AMBIGUITY, recorded rather than papered over: a JSON PROPERTY
    // has exactly the same shape as a bare path-and-line pointer, and no
    // character-level rule separates them — so the resolution is at the
    // WRITER's end. See docs/details/editor-audit-lessons.md.
    //
    // The TEST files are walked too, and that is the point of the title's
    // second half: the defect this fence exists for was in one
    // (`mount-editor.dom.test.ts` carried four `:NNN` coordinates, every one
    // already wrong), so a fence that stopped at the module's own sources
    // could not see the thing it was written for. The walker skips `*.test.ts`
    // by DESIGN — a fence asserts a property of the MODULE's source — so the
    // test tree is walked here, explicitly, and the exclusion is this ONE
    // file (see {@link testFileSources}).
    const offenders = [
      ...walkModule([".ts", ".svelte"]).flatMap((entry) =>
        bareLinePointers(entry.rel, entry.source),
      ),
      ...testFileSources().flatMap((entry) => bareLinePointers(entry.rel, entry.source)),
    ];
    expect(offenders).toEqual([]);
    // Non-vacuity: the reader still catches the shape it exists for. Written
    // inline rather than by mutating a real comment, because a source edit that
    // adds a violation is not something a reviewer can read as a test.
    expect(
      ["// see `shell.svelte`:806", "// (see 806)", "// at `Toolbar.svelte`:120"].filter((l) =>
        /['"`(]\s*:\d{2,4}\b/.test(l),
      ),
      "the reader stopped seeing a bare line-number pointer",
    ).toHaveLength(2);
    // The reader sees it in a TEST file too — the half the fence did not cover
    // before, and the half its title claims. The shape is a QUOTED number
    // with no file in front of it (`(see 806)` is not one: the reader keys on
    // the quoted `:NNN`, which is why the counter-example above is not
    // counted).
    expect(
      bareLinePointers("some.test.ts", "// see `:806`"),
      "the reader reads test files",
    ).toHaveLength(1);
    // And the walk really reaches the test tree: the exclusion is this ONE
    // file, not the tree.
    const walked = testFileSources().map((entry) => entry.rel);
    expect(walked.length, "the test tree is walked").toBeGreaterThan(1);
    expect(walked, "and other test files are in it").toContain("editor-menus.test.ts");
    expect(walked, "while this file — whose reader test names the shapes — is not").not.toContain(
      relative(MODULE_ROOT, THIS_FILE),
    );
  });

  /**
   * The same derivation for `panel-focus.ts`, which the check above did not
   * cover.
   *
   * "ALL of them" over a hand-written list cannot see an omission, and
   * `panel-focus.ts` had the same gap for the same reason: the barrel block
   * and its comment were written when the set had six members, a seventh
   * arrived, and neither was updated.
   *
   * It is a second copy of the IDEA, not of the list: the expected set comes
   * from `panel-focus.ts` on every run, so a future export that forgets the
   * barrel fails the moment it is written.
   */
  it("re-exports every panel-focus export", () => {
    const source = readSource(join(__dirname, "panel-focus.ts"));
    const values = [...source.matchAll(/^export (?:const|function|async function) (\w+)/gm)].map(
      (m) => m[1],
    );
    expect(values.length).toBeGreaterThan(5);
    const barrel = readSource(join(__dirname, "internals.ts"));
    // The block is the `export { … } from './panel-focus'` statement, found by
    // its specifier rather than by a line range, so reformatting cannot make
    // it read the wrong statement.
    const block = /export\s*\{([^}]*)\}\s*from\s*'\.\/panel-focus'/.exec(barrel);
    expect(block).not.toBeNull();
    const carried = (block?.[1] ?? "")
      .split(",")
      .map((n) => n.trim())
      .filter(Boolean);
    expect(values.filter((name) => !carried.includes(name!))).toEqual([]);
    // …and the block carries nothing extra, so a rename on one side cannot
    // leave a stale name behind that merely looks like coverage.
    expect(carried.filter((name) => !values.includes(name))).toEqual([]);
  });

  /**
   * The fourth derivation, for `editor-menus.ts` — and the one that mattered
   * most, because its absence is invisible from every other module.
   *
   * THIRTEEN of the module's twenty-four value exports reached NO rewire
   * surface at all, while this barrel re-exported every module that CONSUMES
   * them — including `wireEditorInstance`, re-exported precisely so a host can
   * replace `Editor.svelte` wholesale, whose contract takes the press gate
   * (`sectionOpensOnPress(menus[target.type])`) as an input. Such a host had
   * to deep-import `../editor-menus`: the path this file's own header calls
   * out to retire.
   *
   * The omission list is DERIVED rather than listed: a name is off the seam for
   * exactly TWO reasons, and a third reason arriving is the thing to catch. The
   * complement has to be exactly their union.
   * See docs/details/editor-testing.md.
   */
  it("re-exports the editor-menus predicates, minus the deliberate omissions", () => {
    const LEDGER_SEAMS = ["warnOnce", "resetWarnOnceLedger", "contextMenuRegistry"];
    const source = readSource(join(__dirname, "editor-menus.ts"));
    const values = [
      ...source.matchAll(/^export (?:const|function|async function|type) (\w+)/gm),
    ].map((m) => m[1]);
    const valueOnly = values.filter(
      (name) => !new RegExp(`^export type ${name}\\b`, "m").test(source),
    );
    expect(valueOnly.length).toBeGreaterThan(20);
    const barrel = readSource(join(__dirname, "internals.ts"));
    // The block is located by its SPECIFIER and then walked back to the `export
    // {` that opens it — not by a single non-greedy `export { … } from` match,
    // which on a barrel with thirty such statements spans from the FIRST one to
    // the last and reads as though every name between them were carried.
    const SPECIFIER = "} from './editor-menus';";
    const specifierAt = barrel.indexOf(SPECIFIER);
    expect(specifierAt, "the editor-menus block exists").toBeGreaterThan(-1);
    // Comment lines are dropped before the comma split: these blocks are
    // heavily commented, and a comment's own commas would otherwise parse as
    // names — which then fail the `valueOnly` membership test and make a
    // correct barrel look like it carries entries that do not exist.
    const namesIn = (text: string): string[] =>
      text
        .split("\n")
        .filter((line) => !line.trim().startsWith("//"))
        .join("\n")
        .replace("export {", "")
        .split(",")
        .map((n) => n.trim())
        .filter(Boolean);
    const carried = namesIn(barrel.slice(barrel.lastIndexOf("export {", specifierAt), specifierAt));
    // …and the block carries nothing extra, so a rename on one side cannot leave
    // a stale name behind that merely looks like coverage.
    expect(carried.filter((name) => !valueOnly.includes(name))).toEqual([]);
    const publicNames = (() => {
      // Specifier-anchored for the same reason as above — `index.ts` has the
      // same many-statement shape, and a non-greedy match from the first
      // `export {` to this specifier would read as though every name in
      // between were carried.
      const pub = readSource(join(__dirname, "index.ts"));
      const at = pub.indexOf(SPECIFIER);
      expect(at, "index.ts re-exports editor-menus").toBeGreaterThan(-1);
      return namesIn(pub.slice(pub.lastIndexOf("export {", at), at));
    })();
    expect(valueOnly.filter((name) => !carried.includes(name!)).sort()).toEqual(
      // Intersected with `valueOnly` because the public block also carries the
      // TYPE re-exports on a neighbouring statement, and a name outside this
      // module's value surface cannot be an omission from it.
      [...new Set([...LEDGER_SEAMS, ...publicNames.filter((n) => valueOnly.includes(n))])].sort(),
    );
    // The three ledger names are named here so a reader does not have to open
    // `internals.ts` to learn what was withheld and why.
    for (const name of LEDGER_SEAMS) expect(valueOnly).toContain(name);
  });

  /**
   * The third derivation, for `table-handles.ts`, and the module's largest
   * remaining hole.
   *
   * The barrel shipped `tableHandleCommands`, `computeHandles`, `pointerToCell`
   * and `targetBandRect` while leaving out the entire BAND half — `TABLE_BAND`,
   * `bandSideOf`, `headerAxisFor` — which is the record that maps a command id
   * to the row band, the column band, or neither. Both of the module's own
   * floating surfaces import it across a file boundary, so every existing check
   * passed: the consumers were inside the tree, and neither `menu-dom.ts` nor
   * `panel-focus.ts` — the two modules whose exhaustiveness is checked —
   * mentions `table-handles.ts` at all.
   *
   * That is the shape this file exists to prevent, one level up from a
   * hand-written pin list: the omission was a whole HALF of a module the pin
   * list had entries for. A list that names some things cannot see an
   * unmentioned category, so the expected set has to come from the module on
   * every run.
   */
  it("re-exports every table-handles export", () => {
    const source = readSource(join(__dirname, "table-handles.ts"));
    const values = [
      ...source.matchAll(/^export (?:const|function|async function|class) (\w+)/gm),
    ].map((m) => m[1]);
    // The module exports 21 names — 15 values and 6 types — so this floor is
    // below the true count rather than at it: the point is that a reader that
    // quietly stopped matching `export const` fails here instead of passing a
    // vacuous empty diff. Asserting the exact number would make every future
    // export a test edit, which is the pin-list maintenance this derivation
    // exists to remove.
    expect(values.length).toBeGreaterThan(10);
    const barrel = readSource(join(__dirname, "internals.ts"));
    const block = /export\s*\{([^}]*)\}\s*from\s*'\.\/table-handles'/.exec(barrel);
    expect(block).not.toBeNull();
    // STRIP COMMENTS BEFORE SPLITTING, or the list is read off prose rather than
    // off names. This block carries an explanatory comment per group, and those
    // contain commas and identifier-shaped words — so a naive `split(',')`
    // produced fragments that swallowed real names. It is the same defect one
    // level down: a fence that reads an APPROXIMATION of the construct reports
    // a false gap, and the natural response to a false gap is to trust the next
    // one.
    //
    // `blankLineComments` is the module's own reader for exactly this, and it
    // preserves newlines, so a name that shared a line with a comment would still
    // be found by the per-line filter below.
    const carried = blankLineComments(block?.[1] ?? "")
      .split("\n")
      .flatMap((line) => line.split(","))
      .map((n) => n.trim())
      .filter(Boolean);
    // The two lists are compared LIKE WITH LIKE. `values` is the module's VALUE
    // surface (`export type` is erased, so those names are not in it), while the
    // barrel block also carries `type X` spellings for the erased ones. So the
    // block is partitioned: a bare name must be a real value export, and a
    // `type` name is asserted by `PinnedTypes` instead. Diffing the union
    // against the values alone would report every type as "carried but not
    // exported" — a false gap produced by comparing two different
    // vocabularies, which is exactly what a reader should not do.
    const typeSpelled = new Set(
      carried.filter((n) => /^type\s+/.test(n)).map((n) => n.replace(/^type\s+/, "")),
    );
    const carriedValues = carried.filter((n) => !/^type\s+/.test(n));
    expect(values.filter((name) => !carriedValues.includes(name!))).toEqual([]);
    expect(carriedValues.filter((name) => !values.includes(name))).toEqual([]);
    // The erased half is not unchecked for being invisible here: every name the
    // block spells as `type` must be a real type export of the module, which is
    // what stops a typo'd `type Bandcommand` from looking like coverage.
    const moduleTypes = [
      ...readSource(join(__dirname, "table-handles.ts")).matchAll(/^export type (\w+)/gm),
    ].map((m) => m[1]);
    expect([...typeSpelled].filter((name) => !moduleTypes.includes(name))).toEqual([]);
  });

  /**
   * The fifth derivation, for `roving.ts` — the module the four above could not
   * see at all, and the one whose barrel block was the most confidently wrong.
   *
   * `internals.ts` carried a hand-picked subset whose comment claimed it had
   * added the missing BUBBLE symbols, and six more were still missing — each
   * called by a component the seam exists to let a host replace. A comment
   * claiming a subset is complete, plus a pin list that only fails on removal,
   * is the shape this file keeps documenting and then repeating — so the
   * expected set is read from `roving.ts` on every run instead.
   *
   * `MenuKeysOptions` is the one type in the module and is deliberately NOT
   * exported (its docstring says why), so the value surface is the whole
   * surface; the floor below is what keeps a reader that quietly stopped
   * matching `export function` from reporting a vacuous empty diff.
   */
  it("re-exports every roving export", () => {
    const source = readSource(join(__dirname, "roving.ts"));
    const values = [...source.matchAll(/^export (?:const|function|async function) (\w+)/gm)].map(
      (m) => m[1],
    );
    expect(values.length).toBeGreaterThan(15);
    // The barrel is read with its COMMENTS blanked, not just the captured block:
    // these blocks carry an explanatory comment per entry, so `[^}]*` stops at
    // the first `}` — and a `{@link …}` inside a comment is a brace. Blanking
    // first also means the name split below cannot read an identifier-shaped
    // word out of prose, which is the defect the table-handles check above
    // documents at length.
    const barrel = blankSourceComments(readSource(join(__dirname, "internals.ts")));
    const block = /export\s*\{([^}]*)\}\s*from\s*'\.\/roving'/.exec(barrel);
    expect(block, "the roving block exists").not.toBeNull();
    const carried = (block?.[1] ?? "")
      .split("\n")
      .flatMap((line) => line.split(","))
      .map((n) => n.trim())
      .filter(Boolean);
    expect(values.filter((name) => !carried.includes(name!))).toEqual([]);
    // …and the block carries nothing extra, so a rename on one side cannot
    // leave a stale name behind that merely looks like coverage.
    expect(carried.filter((name) => !values.includes(name))).toEqual([]);
  });
});

type PinnedTypes = [
  BubbleTarget,
  BandCommand,
  BandRect,
  CellGeometry,
  CodeBlockNodeView,
  CodeBlockViewProps,
  ContextMenuIdentity,
  ContextMenuState,
  ContextMenuTarget,
  EditorActions,
  EditorShellState,
  FindState,
  GroupedLanguageRow,
  HandlePosition,
  HandleSide,
  HoverTracker,
  LanguageMenu,
  LanguageMenuRow,
  LanguageOption,
  MenuId,
  PaletteId,
  PaletteConfig,
  PanelState,
  RunContextActionCtx,
  SlashCommandItem,
  SlashCommandPopupState,
  TableBandSide,
  TableGridState,
  ToolbarState,
  TooltipState,
  UploadLockPhase,
  UploadOutcome,
  UploadState,
  ViewportWatch,
  WithEditor,
];

describe("editor public surface", () => {
  it("exports exactly the documented set — no additions, no removals", () => {
    expect(Object.keys(publicSurface).sort()).toEqual([...PUBLIC_SURFACE].sort());
  });

  it("keeps every export callable or defined (a rename cannot leave a hole)", () => {
    // The key-set assertion above is the real fence; this one exists to give
    // a named failure per export if a value is ever `undefined` (which
    // `toEqual` on a key list cannot see). Narrowed through a record because
    // the namespace has no index signature.
    const surface = publicSurface as unknown as Record<string, unknown>;
    for (const name of PUBLIC_SURFACE) {
      expect(surface[name], name).toBeDefined();
    }
  });

  it("does not leak the server tree into the client barrel", () => {
    // `$lib/editor/server/*` has no barrel by intent — server code must
    // never reach a client chunk. Any name that smells like the docx/markdown
    // converters appearing here would be that leak.
    for (const name of Object.keys(publicSurface)) {
      expect(name, name).not.toMatch(/docx|toJson|pageContentTo|wordConvert/i);
    }
  });
});

describe("internals rewiring seam", () => {
  it("resolves every documented rewire seam", () => {
    for (const name of REWIRING_SEAMS) {
      expect(internals, name).toHaveProperty(name);
    }
  });

  it("pins the WHOLE value surface — every re-export is a deliberate, guarded name", () => {
    // The key-set assertion `PUBLIC_SURFACE` gets above, applied here.
    //
    // This barrel is the module's largest surface and its only in-repo
    // importer is THIS test file, which uses a namespace — so nothing in the
    // repo can regress it: not a type check, not a bundler-graph property,
    // and not `REWIRING_SEAMS`, which is not an exhaustive key pin.
    //
    // Why the pin matters even though nothing in-repo uses the seam: the
    // barrel exists so a HOST can rewire the editor, and the pin is the only
    // record of what that surface currently is.
    //
    // The two lists together are the contract, so a removal is caught in
    // either direction: a pinned name that is gone fails the loop above, and
    // a name re-exported but unpinned fails here. Type-only re-exports have
    // no runtime key and are pinned by `PinnedTypes` below instead.
    expect(Object.keys(internals).sort()).toEqual(
      [...new Set([...REWIRING_SEAMS, ...ALSO_PINNED])].sort(),
    );
  });

  it("pins the type-only surface, which has no runtime key to compare", () => {
    // `Object.keys` on the namespace omits every `export type`, so the
    // key-set above is blind to a third of the barrel. This is the other
    // tool: the tuple names each one and this uses it, so `pnpm check` fails
    // if the barrel drops or renames any of them. The length assertion is
    // the runtime half — it catches a name being deleted from the tuple
    // itself, which is the only edit that would otherwise make this vacuous.
    expectTypeOf<PinnedTypes["length"]>().toEqualTypeOf<35>();
  });

  it("keeps every seam defined (a rename cannot leave a hole behind)", () => {
    const surface = internals as unknown as Record<string, unknown>;
    for (const name of [...REWIRING_SEAMS, ...ALSO_PINNED]) {
      expect(surface[name], name).toBeDefined();
    }
  });

  it("does not expose the test-only platform reset", () => {
    // `resetPlatformMemo` drops the memoized platform so a TEST can re-sniff
    // after mocking `navigator`. On the rewiring surface it is a footgun: a
    // host calling it flips every toolbar on the page back to neutral
    // `Ctrl`/`Control` labels with no way back, and there is no production
    // reason to want that.
    expect(internals).not.toHaveProperty("resetPlatformMemo");
  });

  it("does not expose the test-only warn-once reset", () => {
    // Same trade, second instance. `resetWarnOnceLedger` clears the DEV warning
    // ledger, which is exactly what a TEST needs between cases and exactly what a
    // host has no reason to want: clearing it re-arms every suppressed warning, so
    // a host that found the loop and called this on purpose would put the console
    // flood back. The ledger itself (`warnOnce`) IS a seam and is pinned below —
    // the reset is not, and the two are exported from the same module, so this has
    // to be a name-level assertion rather than a comment.
    expect(internals).not.toHaveProperty("resetWarnOnceLedger");
    expect(internals).not.toHaveProperty("warnedOnce");
  });

  it("exposes the grammar-memo reset on the seam but not the barrel", () => {
    // Its sibling, with the same trade: the grammar memo is a module
    // singleton, so a test suite needs a way to reset it — and a host has no
    // production reason to un-register the module's grammars and re-issue
    // three dynamic imports on the next code block.
    expect(internals).toHaveProperty("resetGrammarMemo");
    expect(publicSurface).not.toHaveProperty("resetGrammarMemo");
  });

  it("keeps the tiptap-backed link mark OFF the public barrel", () => {
    // The inverse of the rewiring-seam pin, and the load-bearing one: the
    // public barrel is imported by every host, so a value export that
    // reaches `@tiptap/*` puts the package in the eager chunk for all of
    // them. A host composing its own extension set gets `SafeLink` from
    // `internals` (asserted above).
    expect(publicSurface).not.toHaveProperty("SafeLink");
    expect(internals).toHaveProperty("SafeLink");
  });

  it("reaches the *Deferred refresh seam structurally, and the pair stays a pair", () => {
    // The two per-keystroke coalescing helpers have NO production caller —
    // `mount-editor.ts` coalesces `transaction`/`selectionUpdate` through its
    // own shared frame so the bubble and toolbar reads land together. They
    // are the rewire seam for a host that replaces the shell, and they are
    // reachable ONLY through the factory return types: nothing else in the
    // repo references the exposure lines, so deleting one is silent, and
    // `REWIRING_SEAMS` above cannot see a store member at all.
    const toolbar: Record<string, unknown> = internals.createToolbarState(() => null);
    const bubble: Record<string, unknown> = internals.createContextMenuState({
      getEditor: () => null,
      getContainerEl: () => null,
      getReadonly: () => false,
      getOpenMenu: () => null,
    });
    for (const [store, name] of [
      [toolbar, "refreshToolbarDeferred"],
      [bubble, "refreshContextMenuDeferred"],
    ] as const) {
      expect(typeof store[name], name).toBe("function");
      // …and its immediate sibling, or a host that swaps one for the other
      // has no seam to reach.
      expect(typeof store[name.replace("Deferred", "")], name.replace("Deferred", "")).toBe(
        "function",
      );
    }
    // Both are covered by their own state tests; neither may leave a queued
    // frame behind on teardown.
    (toolbar.destroy as () => void)();
    (bubble.destroy as () => void)();
  });

  it("does not re-export the runtime language catalog (barrel owns it)", () => {
    // The comment above the block says the runtime catalog stays in
    // `index.ts` and only the TYPES come through here. Pin that, so a host
    // following the docs gets a clear answer either way.
    expect(internals).not.toHaveProperty("buildLanguageOptions");
    expect(internals).not.toHaveProperty("GROUP_ORDER");
  });
});

describe("pure entry point", () => {
  /**
   * Helpers on `pure` that are deliberately NOT on the client barrel, with the
   * reason each is server-only. `pure` is described in docs/editor.md as the
   * path for "an SSR `load`, download buttons, a copy button, a
   * `Content-Disposition` header" — so a `Content-Disposition` builder is a
   * legitimate member of `pure` that has no business in a client chunk.
   */
  const PURE_SERVER_ONLY = new Set(["docxContentDisposition"]);

  it("reaches every editor-facing helper from the barrel too", () => {
    // A consumer who lands on the wrong entry point should still succeed:
    // everything on `pure` is either on the barrel, or one of the
    // server-only helpers above. (This is NOT a strict subset relationship —
    // asserting one is wrong.)
    for (const name of Object.keys(pure)) {
      if (PURE_SERVER_ONLY.has(name)) continue;
      expect(publicSurface, name).toHaveProperty(name);
    }
  });

  it("does not put the server-only header builder on the client barrel", () => {
    // The inverse direction IS a real invariant: nothing server-shaped
    // belongs in a client chunk.
    for (const name of PURE_SERVER_ONLY) {
      expect(publicSurface, name).not.toHaveProperty(name);
    }
  });
});

/**
 * The eager-graph fence: no static VALUE import of `@tiptap/*` anywhere in the
 * module's client tree.
 *
 * The module defers the whole tiptap graph behind dynamic `import()`s
 * (`mount-editor.ts`'s loader, `extensions.ts`'s factories) so the editor's
 * chrome can paint before ~300 kB of JS arrives. That deferral is only as good
 * as the absence of a static value import: `index.ts` re-exports the extension
 * factories, so it sits in the EAGER host barrel, and one static value import
 * puts the package one hop from it.
 *
 * `import type` is free (erased at build) and is the overwhelming majority of
 * the module's `@tiptap/*` imports, so the assertion is specifically about
 * *value* imports. Textual, by design: the failure it guards is a bundler-graph
 * property, and a graph-level test would need the built output.
 *
 * The FOUR files that MUST keep a static value import are named below, with
 * the documented reason each is allowed it — and whether it reaches the EAGER
 * host barrel (`index.ts`) or only the rewiring seam (`internals.ts`):
 *
 *   - `safe-link.ts` — a tiptap Mark, reachable only through the rewiring
 *     seam, which documents that seam's eager cost.
 *   - `slash-command.svelte.ts` — a tiptap Extension BY DEFINITION, reached
 *     only through `extensions.ts`'s dynamic import.
 *   - `code-block-highlight.ts` — a configured Extension value, reached only
 *     through `extensions.ts`'s dynamic import.
 *   - `code-block-decorations.ts` — the ProseMirror plugin that extension
 *     installs, reached only through `code-block-highlight.ts`.
 *
 * **Which is why the fence below is GRAPH-level and not file-scoped.** The
 * file-scoped half still runs (it is the cheap, direct statement of the rule),
 * but the half that catches the regression is the second one: it walks the
 * static import graph FROM the barrel and asks whether any reachable file
 * binds a `@tiptap/*` VALUE. An allow-list of filenames cannot answer that
 * question — see docs/details/editor-audit-lessons.md.
 */
describe("eager tiptap graph", () => {
  // MODULE-RELATIVE, not a bare basename. A basename allow-list exempts any
  // file with that name anywhere under the tree, so a new
  // `state/code-block-highlight.ts` would inherit the exemption the root file
  // earns by being the documented rewire.
  const ALLOWED_STATIC_VALUE_IMPORTS = new Set([
    "safe-link.ts",
    "slash-command.svelte.ts",
    "code-block-highlight.ts",
    "code-block-decorations.ts",
  ]);

  it("has no static value import of @tiptap/* outside the four documented files", () => {
    // `import type … from 'x'` and `import { type A } from 'x'` are erased;
    // a bare `import { A } from 'x'` is not. Matching the clause (rather
    // than the whole statement) is what tells them apart.
    const offenders: string[] = [];
    for (const file of moduleFiles()) {
      const rel = relative(__dirname, file);
      if (ALLOWED_STATIC_VALUE_IMPORTS.has(rel)) continue;
      for (const clause of valueImportClauses(file)) {
        offenders.push(`${rel}: ${clause}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the EAGER BARREL reaches no @tiptap/* value, transitively", () => {
    // The half the file-scoped check above cannot be. An allow-list of
    // filenames says "this file may import a tiptap value"; it cannot say
    // "no file the barrel can REACH may import one" — and that is the
    // question the bundle actually asks.
    //
    // **NO allow-list here, and that is the difference between the two
    // fences.** The allow-list above is about the CLIENT TREE: a file on the
    // `internals` rewiring seam may import a tiptap value, because that seam
    // documents its eager cost. The eager BARREL is what every host page
    // loads, and for it the rule is absolute: not one file in its static
    // closure may bind a `@tiptap/*` value. So the four files the allow-list
    // above names must all be UNREACHABLE from the barrel, and the
    // non-vacuity case below asserts exactly that.
    //
    // The walk is over the STATIC import graph, and a dynamic `import()` is
    // an edge that does NOT count — the whole deferral rests on those being
    // dynamic, and `extensions.ts` reads `@tiptap/core` through `loadCore()`,
    // which is `import('@tiptap/core')`.
    const offenders: string[] = [];
    for (const rel of staticallyReachableFrom("index.ts")) {
      for (const clause of valueImportClauses(join(__dirname, rel))) {
        offenders.push(`${rel}: ${clause}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the eager-barrel walk is not vacuous, and it finds the graph it claims to", () => {
    // Two non-vacuity obligations, and the second one is the load-bearing
    // half: a walk that returns nothing would pass the fence above for the
    // wrong reason.
    //
    // The first: the barrel's own static graph is not empty, and it INCLUDES
    // `extensions.ts` — so the walk is reaching the module it needs to.
    const reachable = staticallyReachableFrom("index.ts");
    expect(reachable.size).toBeGreaterThan(10);
    expect(reachable.has("extensions.ts")).toBe(true);
    expect(reachable.has("code-block-language.ts")).toBe(true);
    // The second: the walk really does follow a STATIC edge and not a
    // dynamic one. `code-block-highlight.ts` is reachable from
    // `extensions.ts` only through `import('./code-block-highlight')` — a
    // dynamic import — so it must NOT be in the barrel's static graph. If it
    // were, the walk is treating dynamic imports as static and the fence
    // above is checking a graph the bundler never builds.
    expect(reachable.has("code-block-highlight.ts")).toBe(false);
  });

  it("no file the eager barrel can reach is on the tiptap-value allow-list", () => {
    // The claim the fence above rests on, stated as its own case so a reader
    // does not have to derive it.
    //
    // The allow-list above says "these four may import a tiptap value" —
    // true, because they live on the `internals` rewiring seam, which
    // documents its eager cost. The fence above says "nothing the eager
    // barrel can reach may import one" — and the two are only compatible if
    // the four are UNREACHABLE from the barrel. If one of them ever became
    // reachable, the absolute rule would be failing and the allow-list would
    // be quietly excusing it.
    //
    // This is the module's own lesson in a new place: a rule stated once and
    // IMPLEMENTED twice drifts — here the two are checked against each other
    // rather than each being trusted.
    const reachable = staticallyReachableFrom("index.ts");
    const overlap = [...ALLOWED_STATIC_VALUE_IMPORTS].filter((rel) => reachable.has(rel));
    expect(overlap).toEqual([]);
  });

  it("sees every import form the rule is about, including a bare side-effect one", () => {
    // The fence's own coverage. It could not fail on a side-effect import at
    // all: the clause pattern needs a `from`, so `import '@tiptap/pm/view';`
    // was not enumerated — the most value-heavy form, and the one someone is
    // most likely to add because it reads as inert. Asserted against
    // synthetic sources so the answer does not depend on the module happening
    // to contain one.
    expect(
      tiptapValueClauses(
        [
          `import '@tiptap/pm/view';`,
          `import type { Editor } from '@tiptap/core';`,
          `import { type A, B } from '@tiptap/pm/model';`,
          `export * from '@tiptap/pm/state';`,
          `export { default } from '@tiptap/pm/table';`,
          `import { Node } from '@tiptap/pm/model';`,
          `import { waitFor } from './roving';`,
          `const p = import('@tiptap/pm/view');`,
        ].join("\n"),
      ),
    ).toEqual([
      "side-effect import of '@tiptap/pm/view'",
      "{ type A, B } from '@tiptap/pm/model'",
      // `export *` and `export { default }` re-export the binding, so they are
      // values too — reported by the `from` clause rather than the side-effect
      // branch, which is why they read differently.
      "*",
      "{ default } from '@tiptap/pm/table'",
      "{ Node } from '@tiptap/pm/model'",
    ]);
  });
});

/**
 * Every `.ts` / `.svelte` file in the CLIENT tree — the shared walker
 * (`fence-blank.ts`), which settles the `server/` policy for the whole module.
 * This fence excludes the server tree: the rule is about the client bundle's
 * static import graph, and the Word converter is Node and imports `@tiptap/*`
 * values on purpose.
 */
function moduleFiles(): string[] {
  return walkModule([".ts", ".svelte"], { includeServer: false }).map((f) => f.path);
}

/**
 * The module's own directory, and this file's own path.
 *
 * Derived from where THIS file lives rather than from the runner's working
 * directory: a fence that reads the tree has to read the tree the module is in
 * whatever directory the runner was started from.
 */
const MODULE_ROOT = resolve(import.meta.dirname);
const THIS_FILE = fileURLToPath(import.meta.url);

/**
 * The bare `:NNN` pointers in a source, one per line.
 *
 * **The reader does NOT blank comments** — the coordinate IS in a comment, so
 * blanking them first makes the reader unable to see its own subject. §17's
 * rule is "blank comments before matching a REGULE"; here the thing under test
 * is prose itself, so prose is the input.
 *
 * Only the BARE shorthand is reported: a `file.ext:NNN` in the same line is the
 * legitimate form, because it names a file as well as a line and a reader can
 * follow it.
 */
function bareLinePointers(rel: string, source: string): string[] {
  return source
    .split("\n")
    .map((line, i) => ({ rel, line: i + 1, text: line }))
    .filter((row) => /['"`(]\s*:\d{2,4}\b/.test(row.text))
    .filter((row) => !/\.[A-Za-z0-9]+\s*:\d+/.test(row.text))
    .map((row) => `${row.rel}:${row.line} → ${row.text.trim()}`);
}

/**
 * The module's TEST files — which the walker excludes by design, because a
 * fence asserts a property of the MODULE's source rather than of its tests.
 *
 * A TEST file is module source in the sense that matters for the `:NNN` rule:
 * it is the most likely place for a coordinate to be written down, and the
 * defect that rule exists for was in one. So the test tree is walked here,
 * explicitly, and the ONE exclusion is this file.
 *
 * **The exclusion is DERIVED, not named.** A fence's reader test has to spell
 * the shape it exists for — the `:NNN` mutation above is written inline, as a
 * string literal — so the file the reader lives in cannot be policed by it.
 * Comparing paths rather than a hard-coded name means the exclusion follows
 * the file if it is ever renamed or moved, and it cannot be widened by editing
 * a list: every OTHER test file is walked.
 */
function testFileSources(): { rel: string; source: string }[] {
  const out: { rel: string; source: string }[] = [];
  for (const entry of readdirSync(MODULE_ROOT, { recursive: true })) {
    const rel = String(entry);
    if (!rel.endsWith(".test.ts")) continue;
    const path = resolve(MODULE_ROOT, rel);
    if (path === THIS_FILE) continue;
    out.push({ rel, source: readSource(path) });
  }
  return out;
}

/**
 * Every module-relative file reachable from `entry` through STATIC imports.
 *
 * The graph the bundler builds for the eager barrel, walked over the SOURCE
 * rather than over the built output — the build is not available to a unit
 * test, and the property being fenced is a property of the source's import
 * statements.
 *
 * What counts as an edge: a STATIC `import … from './x'` / `export … from
 * './x'`, and a bare side-effect `import './x'`. A DYNAMIC `import('./x')` is
 * NOT an edge — the whole deferral rests on those being dynamic, and a walk
 * that counted them would report a graph the bundler never builds.
 *
 * The dynamic form is excluded by construction, not by a heuristic: the
 * patterns match `import`/`export` STATEMENTS, and `import(` is a call
 * expression, so the statement patterns never match it.
 *
 * A relative specifier is resolved against the importing file's directory and
 * then given the extension it was written with; a specifier naming a directory
 * resolves to that directory's `index.ts`; a specifier naming nothing
 * resolvable is dropped.
 */
function staticallyReachableFrom(entry: string): Set<string> {
  const root = resolve(__dirname);
  const seen = new Set<string>();
  const queue: string[] = [entry];
  while (queue.length) {
    const rel = queue.shift() as string;
    if (seen.has(rel)) continue;
    seen.add(rel);
    const path = join(root, rel);
    if (!existsSync(path)) continue;
    for (const dep of staticRelativeSpecifiers(readSource(path))) {
      const resolved = resolveRelativeModule(root, dirname(rel), dep);
      if (resolved && !seen.has(resolved)) queue.push(resolved);
    }
  }
  return seen;
}

/** The relative specifiers a source file imports STATICALLY. */
function staticRelativeSpecifiers(source: string): string[] {
  const out: string[] = [];
  // `import … from '…'` / `export … from '…'`. The leading `import`/`export`
  // at statement position is what excludes the DYNAMIC form: `import(` is a
  // call expression, and none of these patterns match it.
  for (const [, , specifier] of source.matchAll(
    /(?:^|\n)\s*(?:import|export)\s+([\s\S]*?)\s*from\s*['"](\.[^'"]+)['"]/g,
  )) {
    out.push(specifier!);
  }
  // The bare side-effect form: `import './x.css';`.
  for (const [, , specifier] of source.matchAll(/(?:^|\n)\s*import\s+(['"])(\.[^'"]+)\1\s*;?/g)) {
    out.push(specifier!);
  }
  return out;
}

/**
 * Resolve one relative specifier to a module-relative file, or `null` when it
 * names nothing the walker can read.
 *
 * A specifier is written the way a bundler reads it: `./x` means the file
 * `x` in the same directory, with the extension it was written with (the
 * module writes `./safe-content` and `./Editor.svelte` both). A directory
 * resolves to its `index.ts`.
 */
function resolveRelativeModule(root: string, fromDir: string, specifier: string): string | null {
  const base = resolve(root, fromDir, specifier);
  const candidates = [base, `${base}.ts`, `${base}.svelte`, join(base, "index.ts")];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return relative(root, candidate);
    }
  }
  return null;
}

/** The `from '…'` clauses of every import in a file that bind a VALUE from
 * `@tiptap/*` — i.e. skip clauses whose every specifier is `type`-only. */
function valueImportClauses(file: string): string[] {
  return tiptapValueClauses(readSource(file));
}

function tiptapValueClauses(source: string): string[] {
  const out: string[] = [];
  // A bare side-effect import (`import '@tiptap/pm/view';`) first. The clause
  // pattern below requires a `from`, so a statement without one was not even
  // ENUMERATED — and that form is the most value-heavy of all, since it exists
  // to pull a whole module for its side effects, and it looks inert.
  for (const [, , specifier] of source.matchAll(/(?:^|\n)\s*import\s+(['"])([^'"]+)\1\s*;?/g)) {
    if (specifier!.startsWith("@tiptap/")) out.push(`side-effect import of '${specifier}'`);
  }
  // `import … from '…'` / `export … from '…'`, single- or multi-line.
  const statements = source.matchAll(
    /(?:^|\n)\s*(?:import|export)\s+([\s\S]*?)\s*from\s*['"]([^'"]+)['"]/g,
  );
  for (const [, clause, specifier] of statements) {
    if (!specifier!.startsWith("@tiptap/")) continue;
    // A clause that STARTS with a quote is the side-effect form above, and its
    // `from` is the next statement's — letting it through here merged two
    // statements into one clause and reported a name that exists nowhere.
    if (/^['"`]/.test(clause!.trim())) continue;
    // Brace part only: a default import or bare namespace is a value by
    // definition; inside braces, every specifier must be `type`-prefixed for
    // the clause to be erased.
    // `import type { A } from 'x'` puts `type` BEFORE the brace;
    // `import { type A } from 'x'` puts it inside. Both are erased, so
    // handle each in its own place.
    const clauseWithoutLeadingType = clause!.replace(/^type\s+/, "");
    if (clauseWithoutLeadingType !== clause) continue;
    const braces = clause.match(/\{([\s\S]*)\}/);
    if (!braces) {
      out.push(clause.trim());
      continue;
    }
    const specifiers = braces[1]!
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const allTypes = specifiers.every((s) => s === "type" || s.startsWith("type "));
    if (!allTypes) out.push(`${clause.trim()} from '${specifier}'`);
  }
  return out;
}

/**
 * The last unfenced half of the portability contract: a RELATIVE path that
 * escapes the tree.
 *
 * `eslint.config.js` restricts `$lib`, `$app` and `$env`, and
 * `no-restricted-imports` cannot see a dynamic `import()` at all. Neither can
 * express a path that is not a restricted ALIAS but escapes anyway:
 * `../../server/db` reaches the same host code as `$lib/server/db` while matching
 * no pattern, and it additionally dodges Vite's dep optimizer, so it is strictly
 * worse than the alias form rather than equally bad.
 *
 * `docs/editor.md` recorded this as the fence's "remaining gap" and asserted a
 * complement — "`surface.dom.test.ts`, which resolves every barrel". The complement did
 * not exist: importing a barrel proves the barrel RESOLVES, which says nothing
 * about what it REACHES.
 *
 * Two deliberate scope decisions — `server/` IS scanned here, and the TEST files
 * are walked too — are recorded in docs/details/editor-testing.md.
 */
describe("every bind:this target in Editor.svelte is $state", () => {
  // THE MUTATION: `let containerEl: HTMLDivElement | undefined;` (dropping the
  // `$state`) fails the `containerEl` row.
  //
  // A `bind:this` assignment WRITES the variable. Behind `$state` that write is
  // a signal write, so an `$effect` that READS one of these tracks the binding;
  // on a plain `let` there is no signal behind it, the compiler emits
  // `non_reactive_update`, and the effect is subscribed to nothing the binding
  // changes — it runs once on mount and never again.
  // `Editor.svelte` has an effect that measures the scroll container and wires
  // `scroll` + `observeSize` against it, keyed on `ready`; if the container were
  // ever made conditional the effect would never re-arm and the listeners would
  // point at a detached node.
  //
  // A SHAPE fence because the failure is a compiler warning the module
  // deliberately suppresses elsewhere, and "no warning appeared" is not
  // something a behavioural test can read.
  //
  // It is currently correct by ACCIDENT: the two divs are unconditional, so the
  // bindings never change. `toolbarEl` has always been `$state`, so the three
  // element bindings in this component use one model rather than two; the fence
  // is what keeps it that way, because the accidental correctness is invisible
  // and the regression would be too.
  const src = readSource(join(__dirname, "Editor.svelte"));

  for (const name of ["wrapEl", "containerEl", "toolbarEl"]) {
    it(`${name} is reactive`, () => {
      const decl = new RegExp(`\\blet\\s+${name}\\b[^;]*;`).exec(src);
      expect(decl, `${name} is declared`).toBeTruthy();
      expect(decl![0], `${name} must be $state`).toMatch(/\$state/);
    });
  }
});

describe("no relative import escapes the module", () => {
  const ROOT = resolve(process.cwd(), "src/lib/editor");

  it("finds no specifier resolving outside src/lib/editor", () => {
    const escapes: string[] = [];
    for (const { rel, source } of walkModule([".ts", ".svelte"], { includeServer: true })) {
      for (const { spec } of relativeSpecifiers(source)) {
        const abs = resolve(dirname(join(ROOT, rel)), spec);
        if (!abs.startsWith(ROOT)) escapes.push(`${rel} -> '${spec}'`);
      }
    }
    // …and the tests, which `walkModule` skips by design.
    for (const file of readdirSync(ROOT, { recursive: true })) {
      const rel = String(file);
      if (!rel.endsWith(".test.ts")) continue;
      // This file skips ITSELF, and that is not a hole: the reader test below
      // has to name `'../../server/db'` and `import(`../../server/db`)` as
      // string literals to prove the reader sees them, and a reader that
      // cannot tell a string literal from a use is a reader that cannot
      // police anything — the same reason `fence-blank.ts` exists. Every other
      // test file is still walked.
      //
      // The exclusion is DERIVED (this file's own path) rather than a
      // hard-coded name, so it follows the file and cannot be widened by
      // editing a list — the same rule the `:NNN` fence above uses.
      if (resolve(ROOT, rel) === THIS_FILE) continue;
      const source = readSource(join(ROOT, rel));
      for (const { spec } of relativeSpecifiers(source)) {
        const abs = resolve(dirname(join(ROOT, rel)), spec);
        if (!abs.startsWith(ROOT)) escapes.push(`${rel} -> '${spec}'`);
      }
    }
    expect(escapes).toEqual([]);
  });

  it("resolves every relative specifier it reads", () => {
    // A specifier that does not resolve is a typo, and it would make the fence
    // above pass for the wrong reason if the path happened to stay inside the
    // tree. This is what makes the escape check's `[]` mean "inside" rather
    // than "unreadable".
    const missing: string[] = [];
    for (const { rel, source } of walkModule([".ts", ".svelte"], { includeServer: true })) {
      for (const { spec } of relativeSpecifiers(source)) {
        const abs = resolve(dirname(join(ROOT, rel)), spec);
        // This module writes extensionless (`from './panel-focus'`), so a
        // bare path that only resolves once the extension is supplied is
        // normal, not a typo.
        if (!existsSync(abs) && !existsSync(`${abs}.ts`)) missing.push(`${rel} -> '${spec}'`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("reads the escaping forms, not just the static one", () => {
    // The instrument, on the exact inputs the shape of the gap requires: a
    // dynamic import with a template-literal specifier (the form that also
    // dodges `no-restricted-imports` entirely) and a `vi.mock` specifier,
    // which is not an import statement at all.
    const src = [
      "import { db } from '$lib/server/db';",
      "import { x } from '../../server/db';",
      'import styles from "./x.css";',
      "const m = await import('$lib/server/db');",
      "const n = await import(`../../server/db`);",
      "vi.mock('../../server/db', () => ({}));",
    ].join("\n");
    const specs = [...relativeSpecifiers(src)].map((r) => r.spec);
    expect(specs).toContain("../../server/db");
    expect(specs).toContain("./x.css");
    expect(specs).not.toContain("$lib/server/db"); // the alias rule's job, not this one
    // A comment that NAMES the path is not a use of it — the blanker's whole
    // reason for existing, asserted where it now matters.
    expect([...relativeSpecifiers("// import x from '../../server/db';")]).toHaveLength(0);
  });
});

/**
 * No host application's name in the module's shipped client tree.
 *
 * The portability contract is about more than `$lib`: anything naming the app this
 * module was copied FROM is a leak, because the whole point is that a ported host
 * is not WebLARS. An extension `name` is part of the PUBLIC surface — it shows up in
 * a host's `editor.extensions` array and is not configurable.
 *
 * Derived from a NAMESPACE list rather than a single string, because the honest
 * version of "does not name the host app" outlives any one spelling of the app.
 */
describe("no host application name reaches the client tree", () => {
  // Each entry with the thing it was added for. `Server`-side files are excluded
  // by `includeServer: false`, which is right for a different reason: the Word
  // importer legitimately knows about WebLARS' uploads directory.
  const HOST_NAMES = ["weblars"];
  /**
   * Comments out, in BOTH grammars. `blankSourceComments` handles a `.ts`
   * file's line and block comments; a `.svelte` file's markup comments are
   * `<!-- -->` and are not JS, so a fence that used only the former read
   * `Editor.svelte`'s own prose as a leak. A comment that NAMES a banned
   * construct is not a use of it — which is the same reason `fence-blank.ts`
   * exists.
   */
  const withoutComments = (source: string) =>
    blankSourceComments(source).replace(/<!--[\s\S]*?-->/g, (b) => b.replace(/[^\n]/g, " "));

  it("finds no host name", () => {
    const offenders: string[] = [];
    for (const { rel, source } of walkModule([".ts", ".svelte"], { includeServer: false })) {
      for (const raw of withoutComments(source).split("\n")) {
        if (new RegExp(HOST_NAMES.join("|"), "i").test(raw))
          offenders.push(`${rel}  ${raw.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

/**
 * The focus reclaim goes through the module's own seam.
 *
 * `panel-focus.ts#focusEditor` carries the module's stated policy: the reclaim
 * is "the ONE place in the module that must not scroll the caret back into
 * view", implemented as `focusedChain(target, false)`. Every call site that
 * hands focus back goes through it — `ContextBubble.focusDocument`,
 * `TableHandles.focusDocument`, `deferDocumentRefocus`.
 *
 * A source fence rather than a behavioural test, and the reason is specific:
 * the reclaim is reachable only from the upload row's handlers, which render
 * only while an upload status exists. Asserting on `focusEditor` directly would
 * pass whether or not the COMPONENT calls it. What the bug was is a call site
 * using the wrong seam, so the instrument has to read the call site.
 */
describe("the focus reclaim uses the module seam, not a raw DOM focus", () => {
  /** `Editor.svelte`'s reclaim, as code with comments and markup stripped. */
  function editorScript(): string {
    const file = walkModule([".svelte"], { includeServer: false }).find(
      (f) => f.rel === "Editor.svelte",
    );
    expect(file, "Editor.svelte is walked").toBeTruthy();
    const body = /<script[^>]*>([\s\S]*?)<\/script>/.exec(file!.source)?.[1] ?? "";
    return blankSourceComments(body).replace(/<!--[\s\S]*?-->/g, (b) => b.replace(/[^\n]/g, " "));
  }

  /** One client `.svelte` file's `<script>`, comments and markup stripped. */
  function fileSource(rel: string): string {
    const file = walkModule([".svelte"], { includeServer: false }).find((f) => f.rel === rel);
    expect(file, `${rel} is walked`).toBeTruthy();
    const body = /<script[^>]*>([\s\S]*?)<\/script>/.exec(file!.source)?.[1] ?? "";
    return blankSourceComments(body).replace(/<!--[\s\S]*?-->/g, (b) => b.replace(/[^\n]/g, " "));
  }

  /**
   * The body of the first `$effect(` whose block mentions `needle`, brace-matched.
   *
   * Brace matching rather than a regex, because the body NESTS — an `if` arm with
   * its own braces — and a `[\s\S]*?` fence stops at the first `}`, which is the
   * approximation `docs/details/editor-audit-lessons.md` names: a fence that
   * reads a prefix of the construct cannot fail when the construct breaks.
   * Comments are blanked before this runs, so a brace inside prose is a space and
   * a brace inside a string is the only remaining hazard, which the sites that
   * use this do not have.
   */
  function effectBodyMentioning(code: string, needle: string): string {
    for (let from = 0; ;) {
      const start = code.indexOf("$effect(", from);
      if (start === -1) return "";
      from = start + 1;
      const open = code.indexOf("{", start);
      if (open === -1) return "";
      let depth = 0;
      for (let i = open; i < code.length; i++) {
        if (code[i] === "{") depth++;
        else if (code[i] === "}" && --depth === 0) {
          const body = code.slice(open + 1, i);
          if (body.includes(needle)) return body;
          break;
        }
      }
    }
  }

  /** `state/focus-reclaim.ts`, where the reclaim itself now lives, comments stripped. */
  function reclaimSource(): string {
    const file = walkModule([".ts"], { includeServer: false }).find(
      (f) => f.rel === "state/focus-reclaim.ts",
    );
    expect(file, "state/focus-reclaim.ts is walked").toBeTruthy();
    return blankSourceComments(file!.source);
  }

  it("neither Editor.svelte nor its reclaim has a raw .focus() call", () => {
    const offenders: string[] = [];
    for (const [rel, code] of [
      ["Editor.svelte", editorScript()],
      ["state/focus-reclaim.ts", reclaimSource()],
    ] as const) {
      for (const [i, raw] of code.split("\n").entries()) {
        // A bare DOM focus: `x.focus()`, `x?.focus()`, `(x ?? y).focus()`.
        // `focusEditor(...)` and `focusPanelOnOpen(...)` are seams, not DOM. The
        // store's own method is called `focus` but takes an argument or a
        // definition, never `.focus()` on an element.
        if (/\.\s*focus\s*\(\s*\)/.test(raw)) offenders.push(`${rel}:${i + 1}: ${raw.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("TableHandles' teardown arm does not read the state it tears down", () => {
    // The same class of claim as the one above: a call site using the wrong
    // discipline, with no user-visible symptom, so the instrument has to read
    // the call site. `TableHandles`' effect called `dropHandles()` bare, and
    // `dropHandles` READS `openHandle` (to decide whether to close the bubble)
    // while `closeBubble` WRITES it — so the effect subscribed to state it
    // then mutated, and Svelte scheduled a second run to settle. The value
    // converges, so nothing was observably wrong; it is fenced because it is
    // the one place in the file that breaks the rule the module states.
    //
    // Brace-matched body, and the arm's CONDITION deliberately unnamed. The
    // claim is about the TEARDOWN, and that condition can gain a second clause,
    // so a fence anchored on the literal condition would be a fence about a
    // spelling rather than about the discipline, which is the thing it exists
    // to catch.
    //
    // The verb is `clearHandles`, not `dropHandles`: `clearHandles` reads state
    // and calls `dropHandles`, so it still must not be tracked — which is why
    // the assertion names the verb actually called rather than a shape either
    // edit could satisfy.
    const body = effectBodyMentioning(fileSource("components/TableHandles.svelte"), "clearHandles");
    expect(body, "the teardown lives in an $effect").not.toBe("");
    expect(body).toContain("untrack(clearHandles)");
    // Every remaining mention, after the untracked call is removed, must be
    // gone: a bare `clearHandles();` or `dropHandles();` anywhere in the effect
    // is the defect.
    const stripped = body.replace(/\buntrack\(\s*clearHandles\s*\)/g, "");
    expect(stripped).not.toContain("clearHandles");
    expect(stripped).not.toContain("dropHandles");
  });

  it("TableHandles' effect closes an open bubble whose band has no buttons", () => {
    // The same dangling `aria-expanded` reached the other way round: the click
    // guard (`onHandleClick`) refuses a band that resolves to no buttons, but a
    // host that SWAPS the `menus` prop under an already-open bubble unmounts it
    // through the template gate while `openHandle` stays set. Behaviourally that
    // needs a live prop swap, which `mount()` cannot express in a plain test
    // file (`menus` is a host prop read as a value, so mutating its fields is
    // invisible to a `$derived`), so this is a SHAPE fence and says so: it
    // asserts the guard exists, which is what a behavioural test would have
    // exercised.
    const body = effectBodyMentioning(fileSource("components/TableHandles.svelte"), "clearHandles");
    expect(body, "the teardown lives in an $effect").not.toBe("");
    expect(body).toMatch(/openHandle\s*&&\s*!\s*bubbleButtons/);
  });

  it("the reclaim goes through focusEditor, and Editor.svelte uses the reclaim", () => {
    // The positive half, so the fence above cannot be satisfied by deleting
    // the reclaim instead of routing it. Two facts now, because the call and its
    // caller are in two files: the store focuses through the seam with the live
    // editor, and the component takes its reclaim from that store.
    expect(reclaimSource()).toMatch(/focusEditor\(\s*deps\.getEditor\(\)\s*\)/);
    const code = editorScript();
    expect(code).toMatch(/createFocusReclaim\(\{[\s\S]*?getEditor[\s\S]*?\}\)/);
    expect(code, "both reclaim callers go through it").toMatch(/focusReclaim\.reclaim\(\)/);
    expect(code).toMatch(/focusReclaim\.focus\(true\)/);
  });

  it("every mount-read prop in Editor.svelte is dev-warned", () => {
    // DERIVED from the guard table's own keys, which is the point: a fence
    // enumerating the prop names would have been satisfied by the version
    // that was missing two; reading the keys off the declaration cannot be.
    //
    // So the rule it states is the one the module actually holds: a prop the
    // shell reads ONCE is snapshotted, and a snapshotted prop is dev-warned.
    //
    // The table is ONE record per prop — its snapshot, its live value and
    // its message — and the once-only latch lives inside the guard rather
    // than in a second record beside it. The shape this replaces kept three
    // parallel structures for one fact, and a fifth mount-read prop had to
    // be added to all three with nothing checking that they agreed.
    const code = editorScript();
    const table = /createMountOnlyGuard\(\{([\s\S]*?)\n\t\}\);/.exec(code)?.[1];
    expect(table, "Editor.svelte has a mount-prop guard table").toBeTruthy();
    const keys = [...table!.matchAll(/^\t\t([A-Za-z]\w*):\s*\{/gm)].map((m) => m[1]!);
    expect(keys.length, "the table names its props").toBeGreaterThan(0);
    for (const key of keys) {
      const row = new RegExp(`\\t\\t${key}:\\s*\\{([\\s\\S]*?)\\n\\t\\t\\},?`, "m").exec(
        table!,
      )?.[1];
      expect(row, `${key} has a row`).toBeTruthy();
      // The snapshot, the live value and the message are all required: a row
      // with no snapshot has nothing to compare against, and a row with no
      // live value can never see a change.
      expect(row!, `${key} is snapshotted`).toMatch(/snapshot:/);
      expect(row!, `${key} reads its live value`).toMatch(/live:\s*\(\)\s*=>/);
      // The prop name is what the WARNING has to name, so a renamed row
      // whose message does not mention the prop is the defect. The WHOLE
      // literal is captured, quotes included: the messages are backtick
      // strings that name the prop in backticks, so a lazy capture
      // stopped at the prop's own backtick and read as empty.
      const message = /message:\s*('[^']*'|"[^"]*"|`[^`]*`)/.exec(row!)?.[1] ?? "";
      expect(message, `${key} is named in its warning`).toContain(key);
    }
    // …and the guard is actually CHECKED, from an effect: a table nobody
    // reads warns about nothing.
    expect(code, "the guard is checked from an effect").toMatch(
      /\$effect\(\(\)\s*=>\s*mountOnlyGuard\.check\(\)\)/,
    );
    // The comparison is against the snapshot, and it is a `!==` — a snapshot
    // read eagerly from the same prop the effect reads can never differ, and
    // that is the shape a "warned" flag nobody reads looks like.
    const guard = walkModule(".ts").find((f) => f.rel === "state/mount-props.ts");
    expect(guard, "the guard module is walked").toBeTruthy();
    expect(guard!.source, "the guard compares the live value against its snapshot").toMatch(
      /prop\.live\(\)\s*!==\s*prop\.snapshot/,
    );
  });
});

/**
 * A reactive collection is a per-site decision, not a module-wide rule — but each
 * site has to be a DECISION, and the two this fence names are the ones where the
 * answer is "no", for the same documented reason.
 */
describe("scratch state uses a plain collection, with the disable that says so", () => {
  it("the slash palette’s catalog cache is a plain Map", () => {
    // A `SvelteMap` here is justified by "the lint rule is about the type, not
    // the intent" — which is the reasoning `state/panel.svelte.ts` (on
    // `triggerEls`) and `state/toolbar.svelte.ts` (on `activeAligns`) give for
    // the OPPOSITE answer, and both of those took a plain `Map` plus an
    // explicit `eslint-disable`. This cache is read from `items()` inside the
    // suggestion plugin's update on the palette's PER-KEYSTROKE path, so the
    // reactive version built a source per catalog row for nothing — and its
    // writes go through Svelte's rune-aware `set()`, which throws
    // `state_unsafe_mutation` inside an active reaction.
    //
    // Narrow on purpose: `state/upload.svelte.ts`'s lease map IS read by a
    // `$derived` and is correctly a `SvelteMap`, so "no reactive collections"
    // would be the wrong fence. This asserts the one site's answer.
    const file = walkModule([".ts"], { includeServer: false }).find(
      (f) => f.rel === "slash-command.svelte.ts",
    );
    expect(file, "slash-command.svelte.ts is walked").toBeTruthy();
    expect(file!.source, "it imports no reactive collection").not.toContain(
      "from 'svelte/reactivity'",
    );
    expect(file!.source, "and the disable that documents the decision").toContain(
      "// eslint-disable-next-line svelte/prefer-svelte-reactivity",
    );
  });

  it("the neutral shortcut label is spelled in exactly one module", () => {
    // `Toolbar`'s `memoShortcut` answered "what does a label look like before the
    // platform is known" with a local `'Ctrl+' + keys.join('+')` — which
    // `kbShortcut`'s default formatter already answers, and which sat BEFORE the
    // call, so it also overrode the `formatter` seam `kbShortcut` documents for
    // the whole pre-mount window. One question, two answers.
    //
    // Derived by scanning the module rather than listing the sites: a fence that
    // enumerates cannot see the fourth.
    const offenders: string[] = [];
    for (const { rel, source } of walkModule([".ts", ".svelte"], { includeServer: false })) {
      if (rel === "state/toolbar.svelte.ts") continue;
      const code = blankSourceComments(source).replace(/<!--[\s\S]*?-->/g, (b) =>
        b.replace(/[^\n]/g, " "),
      );
      if (code.includes("'Ctrl+'")) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
    // …and the home still spells it, twice on one ternary.
    const home = walkModule([".ts"], { includeServer: false }).find(
      (f) => f.rel === "state/toolbar.svelte.ts",
    );
    expect(home, "state/toolbar.svelte.ts is walked").toBeTruthy();
    expect(blankSourceComments(home!.source)).toContain("'Ctrl+'");
  });
});

/**
 * Every store in `state/` that exposes a `destroy()` refuses work afterwards
 * through a MECHANISM it owns, not through a caller remembering.
 *
 * This is a SHAPE fence and it is deliberately one. The claim — "a post-teardown
 * call is inert" — has no observable consequence for most of these members:
 * `tableGrid.setHover`, `insertTableFromGrid`, the `tableHover` setter and the
 * `editLink` continuation are all reachable only after a component that would
 * have unmounted first, so a behavioural test would be green either way. That
 * is the case this module's own rule names: **a rule with no observable
 * consequence needs a fence on its SHAPE, or it should not be claimed.**
 *
 * The failure it protects against is silent in the worst way. A post-teardown
 * `insertTableFromGrid` reaches `focusedChain(editor).insertTable(...)` and
 * mutates a document; a post-teardown `openLinkForm` continuation focuses an
 * input on a destroyed store; a post-destroy `setPanelHooks` pushes into
 * registries nothing will dispatch. None of them throws.
 *
 * The two members named here as EXEMPT are named with their reasons, because a
 * bare "every store" rule would be satisfied by deleting `destroy()` from a
 * store rather than by making it refuse.
 */
describe("every teardown-owning store in state/ refuses work after destroy()", () => {
  /** A store that exposes `destroy()` and has to refuse behind it. */
  function storeRequiresLatch(rel: string, { withLatch }: { withLatch: boolean }) {
    const file = walkModule([".ts"], { includeServer: false }).find((f) => f.rel === rel);
    expect(file, `${rel} is walked`).toBeTruthy();
    const body = blankSourceComments(file!.source);
    expect(body, `${rel} exposes a destroy()`).toMatch(/\bdestroy\s*\(\s*\)\s*\{/);
    if (withLatch) {
      // The MECHANISM, and it is the SHARED one rather than a bare
      // `let destroyed`: nine stores re-declared the same three statements
      // and the copies diverged in ways that mattered — idempotence,
      // presence, and one store with a `destroy()` and no latch at all while
      // its editor-mutating member still reached the editor afterwards.
      //
      // A store with no latch at all cannot satisfy this by adding an
      // `if (destroyed) return` to the one member that happens to be
      // exercised, which is what a per-site fence would have checked.
      expect(body, `${rel} uses the shared latch`).toMatch(/const\s+latch\s*=\s*createLatch\(\);/);
      expect(body, `${rel} has no re-declared local latch`).not.toMatch(
        /\blet\s+destroyed\s*=\s*(?:false|true)/,
      );
      // …and destroy() is what CLOSES it, which is the half a reader
      // spot-checks a declaration for and a caller never sees.
      const destroyBody = /destroy\s*\(\s*\)\s*\{([\s\S]*?)\n\t{1,2}\}/.exec(body)?.[1] ?? "";
      expect(destroyBody, `${rel}'s destroy() closes the latch`).toMatch(/\blatch\.close\(\)/);
    }
  }

  /**
   * `shell` is exempt from the latch half and not from the rest: it is a
   * fan-out over six child stores that each latch themselves, so its own
   * flag would be a second mechanism guarding the same teardown, and the
   * parity argument that puts a latch in the other nine does not apply to a
   * store that holds nothing of its own.
   */
  it("table-grid latches, and shell delegates to children that do", () => {
    storeRequiresLatch("state/table-grid.svelte.ts", { withLatch: true });

    const shell = walkModule([".ts"], { includeServer: false }).find(
      (f) => f.rel === "state/shell.svelte.ts",
    );
    const shellBody = blankSourceComments(shell!.source);
    // It has no field of its own to release, so what it must do is call the
    // children's own teardown verbs — all six, by name.
    for (const child of ["tableGrid", "toolbar", "bubble", "tooltip", "find", "panel"]) {
      expect(shellBody, `shell.destroy() disposes ${child}`).toMatch(
        new RegExp(`${child}\\.destroy\\(\\)`),
      );
    }
  });

  it("table-grid guards EVERY exported writer, not most of them", () => {
    // The fence above proves the latch EXISTS and that `destroy()` closes it.
    // It does not prove any individual member consults it.
    //
    // A SHAPE fence, and it has to be — the write is only ever `null`, and
    // `$state.raw` compares with `===`, so re-assigning `null` over `null`
    // invalidates nothing. There is no observable consequence to test; this is
    // the module's own rule ("a rule with no observable consequence needs a
    // fence on its SHAPE, or it should not be claimed"). The value of the
    // guard is that the family's invariant is uniform, so a future writer is
    // guarded by construction rather than by a reader noticing the member that
    // was missing.
    //
    // The ordering constraint is the other half and the reason this is not a
    // per-site `expect`: `destroy()` calls `clearHover()` BEFORE
    // `latch.close()`, so its own release must still run. The guard inside
    // `clearHover` is what makes that ordering load-bearing, and asserting
    // both together is what stops someone "fixing" it the other way round.
    const file = walkModule([".ts"], { includeServer: false }).find(
      (f) => f.rel === "state/table-grid.svelte.ts",
    );
    const body = blankSourceComments(file!.source);

    // Every function whose body ASSIGNS `tableHover` must consult the latch
    // first. Read per function body rather than as a whole-file count, so one
    // guarded member cannot cover an unguarded neighbour.
    //
    // The two members are `setHover` and `clearHover`; `insertTableFromGrid`
    // is not one because it releases through `clearHover` rather than
    // assigning, and it guards itself on its own account (it is the only
    // editor-MUTATING call in the state layer).
    const writers = [...body.matchAll(/function\s+(\w+)\s*\([^)]*\)\s*\{([\s\S]*?)\n\t\}/g)]
      .filter(([, , fnBody]) => /\btableHover\s*=/.test(fnBody ?? ""))
      .map(([, name, fnBody]) => ({ name: name as string, fnBody: fnBody as string }));
    expect(writers.map((w) => w.name).sort(), "the writers of tableHover").toEqual([
      "clearHover",
      "setHover",
    ]);
    for (const { name, fnBody } of writers) {
      expect(fnBody, `${name} consults the latch`).toMatch(/latch\.guard\(\)/);
    }

    // The public setter is a writer too, and it is not a `function`. It
    // DELEGATES to `setHover`/`clearHover` rather than assigning directly,
    // because the equality compare is part of the VALUE rather than of the
    // writer — `$state.raw` compares with `===`, so an equal-valued
    // assignment through the setter still invalidated every one of the grid's
    // cells. Asserting the delegation is what keeps the compare from
    // drifting out of the setter a second time; the latch is then inherited
    // from both callees rather than spelled a fourth time.
    expect(body, "the tableHover setter delegates rather than assigning").toMatch(
      /set\s+tableHover\s*\([^)]*\)\s*\{[^}]*clearHover\(\)[^}]*setHover\(/,
    );
    expect(body, "and never assigns the raw field directly from the setter").not.toMatch(
      /set\s+tableHover\s*\([^)]*\)\s*\{\s*if\s*\(!latch\.guard\(\)\)\s*return;\s*tableHover\s*=/,
    );

    // …and `destroy()` releases through `clearHover` while still live.
    const destroyBody = /destroy\s*\(\s*\)\s*\{([\s\S]*?)\n\t{1,2}\}/.exec(body)?.[1] ?? "";
    expect(destroyBody, "destroy() releases via clearHover").toMatch(/\bclearHover\(\)/);
    expect(
      destroyBody.indexOf("clearHover()"),
      "clearHover runs before latch.close(), or destroy() releases nothing",
    ).toBeLessThan(destroyBody.indexOf("latch.close()"));
  });

  it("context-menu guards EVERY public accessor, not the bindable ones", () => {
    // `editor-shell.md` states the rule flatly — "every public accessor latches,
    // including the bindable ones" — and `context-menu.svelte.ts` had that
    // shape for HALF the class: the four `bind:this` setters consulted the
    // latch, and the public accessors did not. The omission was invisible
    // precisely BECAUSE its siblings refused.
    //
    // A SHAPE fence, for the reason the `table-grid` one above is: the writes
    // are `$state` values already sitting at their post-teardown values, so
    // re-assigning them invalidates nothing observable. The value is that the
    // family's invariant is UNIFORM, so the next accessor added is guarded by
    // construction rather than by a reader noticing the member that was missed.
    //
    // The set is DERIVED from the accessors themselves, never enumerated: an
    // enumeration is satisfied by the members that happen to be on it today,
    // which is how this defect survived next to four correct neighbours.
    const file = walkModule([".ts"], { includeServer: false }).find(
      (f) => f.rel === "state/context-menu.svelte.ts",
    );
    const body = blankSourceComments(file!.source);

    const setters = [
      ...body.matchAll(/\n\t\tset\s+(\w+)\s*\([^)]*\)\s*\{([\s\S]*?)\n\t\t\},/g),
    ].map(([, name, fnBody]) => ({ name: name as string, fnBody: fnBody as string }));
    expect(setters.length, "the setter accessors this fence reads").toBeGreaterThan(4);
    // The subordinate forms' state lives in its own stores, so the bubble's
    // setters for it DELEGATE. The fence follows the delegation rather than
    // accepting it: the delegate's setter is the one that consults a latch,
    // and a delegation with no guard behind it would be exactly the defect
    // this fence exists for. Both form stores are walked for the same reason
    // `link-form.svelte.ts` was: a second delegate is the same situation, not
    // an exemption.
    const formBodies = new Map(
      [
        ["link", "state/link-form.svelte.ts"],
        ["imageAlt", "state/image-alt-form.svelte.ts"],
      ].map(([target, rel]) => {
        const file = walkModule([".ts"], { includeServer: false }).find((f) => f.rel === rel);
        expect(file, `the ${target} form store is walked`).toBeTruthy();
        return [target, blankSourceComments(file!.source)] as const;
      }),
    );
    const linkBody = formBodies.get("link")!;
    for (const { name, fnBody } of setters) {
      const delegation = /^\s*(link|imageAlt)\.(\w+)\s*=\s*v;\s*$/.exec(fnBody);
      if (delegation) {
        // Match the DELEGATED setter's name, not the accessor's: the image
        // form's store names its fields `open` / `alt` / `input`, while the
        // bubble exposes them as `contextImageAlt…`.
        const [, target, field] = delegation;
        const delegated = new RegExp(
          `set\\s+${field}\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\n\\t\\t\\},`,
        ).exec(formBodies.get(target!)!)?.[1];
        expect(delegated, `the delegated set ${name} exists`).toBeTruthy();
        expect(delegated!, `the delegated set ${name} consults the latch`).toMatch(
          /latch\.guard\(\)/,
        );
        continue;
      }
      expect(fnBody, `set ${name} consults the latch`).toMatch(/latch\.guard\(\)/);
    }

    // The three public WRITERS, which are not setters. Same claim, same shape:
    // each is driven from outside the store (`mount-editor.ts`'s selection
    // listener, and a rewiring host through the `internals` seam) and both
    // outlive it.
    for (const name of ["blockSelectionMenu", "clearSelectionBlock"]) {
      const fnBody = new RegExp(
        `\\n\\t\\t${name}\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\n\\t\\t\\},`,
      ).exec(body)?.[1];
      expect(fnBody, `${name} is a writer this fence reads`).toBeDefined();
      expect(fnBody, `${name} consults the latch`).toMatch(/latch\.guard\(\)/);
    }
    // `adoptLinkMirror` is exposed as an arrow delegating to the file-local
    // function, so its guard has to be IN the delegate — asserting the local
    // one's absence would pass on a delegate that calls it unguarded.
    //
    // The link form's mirror lives in its own store now, so the delegate is
    // one hop further out, and the fence follows it: the LINK store's verb is
    // the guarded one, and a delegation with no guard behind it would be
    // exactly the defect this fence exists for.
    const delegate = /\n\t\tadoptLinkMirror:\s*\([^)]*\)\s*=>\s*\{([\s\S]*?)\n\t\t\},/.exec(
      body,
    )?.[1];
    expect(delegate, "the adoptLinkMirror delegate this fence reads").toBeDefined();
    if (/^\s*link\.adoptLinkMirror\([\s\S]*?\);\s*$/.test(delegate ?? "")) {
      // The link store's verb is a FUNCTION DECLARATION, not an object
      // member, so the pattern cannot assume the arrow form — and the return
      // type in the declaration means it cannot assume `)\s*\{` either.
      const linkDelegate = /function adoptLinkMirror[^{]*\{([\s\S]*?)\n\t\}/.exec(linkBody)?.[1];
      expect(linkDelegate, "the link store adoptLinkMirror this fence reads").toBeDefined();
      expect(linkDelegate, "the link store adoptLinkMirror consults the latch").toMatch(
        /latch\.guard\(\)/,
      );
    } else {
      expect(delegate, "the adoptLinkMirror delegate consults the latch").toMatch(
        /latch\.guard\(\)/,
      );
    }

    // …and `destroy()` closes the latch, LAST, after the funnel's own final
    // write — asserted here because this fence is what makes the guards
    // load-bearing, and a reader who "tidied" the ordering would strand
    // `contextMenu` and the anchor node the call exists to release.
    const destroyBody = /destroy\s*\(\s*\)\s*\{([\s\S]*?)\n\t{1,2}\}/.exec(body)?.[1] ?? "";
    expect(destroyBody, "destroy() closes the latch").toMatch(/latch\.close\(\)/);
    expect(
      destroyBody.indexOf("latch.close()"),
      "latch.close() runs last, or destroy() strands the funnel writes",
    ).toBeGreaterThan(destroyBody.indexOf("setMenu(null)"));
  });

  /**
   * The shared action ladder reports through the one DEV-gated seam.
   *
   * `settleActionResult` is what every dispatch surface delegates to — the
   * bubble's store does so deliberately, "shared string and all, so both
   * dispatch surfaces and both timings report in one dialect". Meanwhile
   * `state/context-menu.svelte.ts#runMenuAction` routes its own SYNCHRONOUS
   * catch through `reportDegradation`. So one fault was DEV-only on one path
   * and always-on on the other.
   *
   * Scoped to this function deliberately: the module's real rule is a judgement
   * per site, and a mechanical fence cannot make that judgement.
   * See docs/details/editor-testing.md.
   *
   * The composed string is pinned behaviourally in `actions.dom.test.ts`, which
   * asserts `Editor: ` + `contextActionFailedMessage(id)` rather than the bare
   * builder — so dropping either half fails there.
   */
  it("settleActionResult never logs a fault directly", () => {
    const file = walkModule([".ts"], { includeServer: false }).find((f) => f.rel === "actions.ts");
    const body = blankSourceComments(file!.source);
    const fn = /export function settleActionResult\([\s\S]*?\n\}/.exec(body)?.[0];
    expect(fn, "the shared ladder this fence reads").toBeDefined();
    // Every report inside it goes through the seam — three arms: the `onOk`
    // wrap, the uninspectable-value guard, and the rejection handler. The
    // count is the fence; the mutation that breaks it is re-adding a fourth
    // arm — a trailing `.catch` on the `.then` chain, whose `from` clause
    // would report the same fault a second time with the same string, inside
    // the module's one reporting seam.
    expect(fn!.match(/reportDegradation\(/g) ?? [], "reports through the seam").toHaveLength(3);
    // …and not one through a bare console call.
    expect(fn, "no direct console call in the ladder").not.toMatch(/\bconsole\.\w+\(/);
    // The unreachable arm itself, so a "helpful" restore of it fails here.
    expect(fn, "no trailing catch on the settled chain").not.toMatch(/\)\s*\.catch\(/);
  });

  it("the fault-message builder carries no prefix, because the seam adds it", () => {
    // The other half of the same change, and the half a rename would undo: the
    // prefix is `reportDegradation`'s contract, so the builder carries none.
    const file = walkModule([".ts"], { includeServer: false }).find(
      (f) => f.rel === "editor-menus.ts",
    );
    const body = blankSourceComments(file!.source);
    const fn =
      /export function contextActionFailedMessage\([^)]*\)[^{]*\{\s*\n?\s*return ([^;]+);/.exec(
        body,
      )?.[1];
    expect(fn, "the message builder this fence reads").toBeDefined();
    expect(fn, "the seam owns the Editor: prefix, not the message").not.toMatch(/Editor:/);
  });

  it("the stores that hold their own resources all use the one latch", () => {
    for (const rel of [
      "state/context-menu.svelte.ts",
      "state/toolbar.svelte.ts",
      "state/upload.svelte.ts",
      "state/tooltip.svelte.ts",
      "state/panel.svelte.ts",
      "state/copy-flash.svelte.ts",
      "state/hover.ts",
      // `find.svelte.ts` is here because the latch's own docstring names
      // find as one of the three defects it was introduced for: it used
      // `openEpoch` in the latch's place, which guards ONE continuation
      // rather than the entry points, so every exported handler still ran
      // after `destroy()`. Invisible in-repo only because `Editor.svelte`
      // tears the instance down before the shell; a rewiring host using the
      // `internals` seam owns the instance and gets a live find store.
      "state/find.svelte.ts",
    ]) {
      storeRequiresLatch(rel, { withLatch: true });
    }
  });
});

describe("FormShell hands both rows the same Escape handler", () => {
  /**
   * BOTH comment syntaxes: a `.svelte` file's prose is mostly in HTML comments,
   * and one of them quotes the very expression this fence bans, because
   * explaining WHY a form stopped building the handler is worth a paragraph. A
   * reader that counted prose would report the fix as the offence, so the
   * instrument has to read the construct.
   * See docs/details/editor-audit-lessons.md.
   */
  const code = (source: string) =>
    blankSourceComments(source).replace(/<!--[\s\S]*?-->/g, (b) => b.replace(/[^\n]/g, " "));

  /**
   * `escapeToClose` is the handler every form's controls bind, and its
   * `stopPropagation` half is the whole point: Escape inside a field must not
   * ALSO reach `PanelShell`'s panel keydown and close the panel behind the form.
   *
   * The shell builds it for its own action row, and both field-owning forms
   * bind it for their inputs — so a form that dropped the `stopPropagation`
   * would close its dialog AND the panel with one keypress, with nothing
   * failing.
   *
   * The instrument is the SHAPE — `escapeToClose` has one caller — because the
   * behavioural half is already covered by each form's own Escape test, and a
   * fourth caller rebuilding it is a regression no behavioural test would see:
   * the form it was added to would still work.
   */
  it("has exactly one construction site, and hands it to both snippets", () => {
    const files = walkModule([".ts", ".svelte"], { includeServer: false });
    const callers: string[] = [];
    for (const { rel, source } of files) {
      // `internals.ts` re-exports it for a rewiring host, and `panel-focus.ts`
      // defines it; neither constructs one.
      if (rel === "internals.ts" || rel === "panel-focus.ts") continue;
      if (/escapeToClose\s*\(/.test(code(source))) callers.push(rel);
    }
    expect(callers, "only the shell builds an Escape handler").toEqual([
      "components/FormShell.svelte",
    ]);

    const shell = walkModule([".svelte"], { includeServer: false }).find(
      (f) => f.rel === "components/FormShell.svelte",
    );
    const shellCode = code(shell!.source);
    // Both rows receive it, from ONE handler binding — not a re-derived
    // second one, which is what the identity shim this removed existed for.
    expect(shellCode).toMatch(/\{@render\s+children\(closeOnEscape\)\}/);
    expect(shellCode).toMatch(/\{@render\s+actions\(closeOnEscape\)\}/);
    // And the type makes ignoring the parameter visible, so a form cannot
    // silently take a `Snippet` with no handler to bind.
    expect(shellCode).toMatch(/children:\s*Snippet<\[onEscape: \(e: KeyboardEvent\) => void\]>/);
    expect(shellCode).toMatch(/actions:\s*Snippet<\[onEscape: \(e: KeyboardEvent\) => void\]>/);
  });

  it("every FormShell caller binds the field row's handler", () => {
    // The other direction: the shell offers the handler, so a caller that
    // passes implicit children is taking the `children` snippet WITHOUT one.
    // That compiles and works — the extra argument is ignored — which is
    // exactly why it has to be checked.
    for (const { rel, source } of walkModule([".svelte"], { includeServer: false })) {
      const src = code(source);
      if (!/<FormShell\b/.test(src)) continue;
      expect(src, `${rel} binds the field row's Escape handler`).toMatch(
        /\{#snippet\s+children\(onEscape\)/,
      );
    }
  });
});

/**
 * The two epoch guards — the supersede ticket for the shared link form and for
 * the find bar — both REFUSE their pending continuation at teardown, by bumping
 * the counter rather than by depending on a flag some other function clears.
 *
 * Also a SHAPE fence: bumping the epoch in `destroy()` has NO observable
 * consequence today, because `destroy()` also clears `contextLinkOpen`, and the
 * continuation's `if (!contextLinkOpen)` check catches it. A behavioural test is
 * green with or without the bump — verified by mutation.
 *
 * So the bump is a decoupling, not a fix: it removes a dependency of "this form
 * may not focus itself after teardown" on the field list of a function that has
 * nothing to do with focus. That is only worth having if it is pinned, because
 * the next edit to `closeSubordinateForms` is exactly when it would silently stop
 * mattering and nobody would notice it was gone.
 */
describe("an epoch guard is bumped on teardown, not left to a flag someone else clears", () => {
  function destroyBodyOf(rel: string): string {
    const file = walkModule([".ts"], { includeServer: false }).find((f) => f.rel === rel);
    expect(file, `${rel} is walked`).toBeTruthy();
    return blankSourceComments(file!.source);
  }

  it("find's destroy() bumps openEpoch", () => {
    const body = destroyBodyOf("state/find.svelte.ts");
    expect(body).toMatch(/\bopenEpoch\+\+\s*;/);
  });

  it("the link form's teardown bumps linkFormEpoch", () => {
    // The link form's state — and the epoch with it — lives in its own
    // store, so the fence reads THAT file. The bump is in `beginTeardown`,
    // which is the verb the bubble's own teardown calls FIRST.
    const body = destroyBodyOf("state/link-form.svelte.ts");
    expect(body).toMatch(/\blinkFormEpoch\+\+\s*;/);
    // The POSITIVE half, so the fence above cannot be satisfied by an
    // increment somewhere unrelated in the file — the teardown is the only
    // place that may take one, and `openLinkForm` is the only other writer.
    // Both SPELLINGS count: `++linkFormEpoch` (a ticket taken) and
    // `linkFormEpoch++` (an invalidation), because a reader checking one
    // form would miss the other.
    const writes = [...body.matchAll(/(?:\+\+linkFormEpoch\b|\blinkFormEpoch\+\+)/g)];
    expect(writes, "linkFormEpoch is written in exactly two places").toHaveLength(2);
    expect(body, "one bump is in openLinkForm, one in the teardown").toMatch(
      /const epoch = \+\+linkFormEpoch;[\s\S]*function beginTeardown[\s\S]*?linkFormEpoch\+\+;/,
    );
  });
});
