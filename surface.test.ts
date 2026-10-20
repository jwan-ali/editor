/**
 * @vitest-environment jsdom
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	blankLineComments,
	blankSourceComments,
	moduleSources as walkModule,
	relativeSpecifiers
} from './fence-blank';
import * as publicSurface from './index';
import * as internals from './internals';
// The type-only re-exports, imported so this file COMPILES against them. The
// import is the pin: a name dropped or renamed in `internals.ts` fails
// `pnpm check` here, which the runtime key-set test below cannot do because
// `export type` produces no runtime key. `PinnedTypes` then keeps the list
// honest from the other end.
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
	WithEditor
} from './internals';
import * as pure from './pure';

/**
 * The module's PUBLISHED CONTRACT, pinned.
 *
 * `index.ts` calls itself "the one host import" and `internals.ts` says breaking
 * changes there do not count as public-surface changes — but before this file
 * existed, BOTH were imported by zero tests. That is the most consequential
 * gap in the module's fences, for two reasons:
 *
 *  1. A rewiring host's entire contract is the *name list*. Rename or delete
 *     one re-export in `internals.ts` and every consumer that rewires the
 *     shell, the panel, the tooltip, find, the table grid or the upload state
 *     breaks — with no in-repo failure, because nothing in the repo imports
 *     those names. `pnpm check` catches a typo in a SOURCE file; it cannot
 *     catch a binding that was simply removed.
 *  2. Nothing objected when the public surface quietly WIDENED either — a new
 *     internal exported from `index.ts` looks identical to an intentional
 *     addition, and the docs' "Public surface" list silently stops matching.
 *
 * So this asserts the exact key set of all three entry points, not just that
 * they resolve. Regenerating after an intentional change means updating
 * `docs/editor.md`'s "Public surface" section in the same change (CLAUDE.md's
 * documentation-maintenance rule).
 */

/** The documented public surface, from docs/editor.md § "Public surface". */
const PUBLIC_SURFACE = [
	// --- Component & its contract ---
	'default',
	'Editor',
	// --- Link / URL helpers ---
	'normalizeUrl',
	'openInNewTab',
	'isSafeHref',
	'applyLink',
	'SAFE_PROTOCOLS',
	'FILE_PROTOCOL',
	// --- Filename / markdown / clipboard ---
	'safeFilenameBase',
	'MAX_FILENAME_BYTES',
	'downloadMarkdownFile',
	'markdownFilename',
	'REVOKE_OBJECT_URL_MS',
	'copyText',
	'COPY_FLASH_MS',
	// --- Upload ---
	'pickImageFile',
	'uploadImageFile',
	'uploadAndInsertImage',
	// --- Constants / palette ---
	'MAX_IMAGE_BYTES',
	'MAX_IMAGE_MB',
	// The shared superlinear-shape ceiling. On the barrel because two modules
	// bound a regex with it (`link-url.ts`'s two URL shapes, `extensions.ts`'s
	// markdown fence probe) and a host writing its own content probe needs the
	// same number, not a third copy of it.
	'MAX_SHAPE_TEST_LENGTH',
	'DEFAULT_WEBLARS_UPLOAD_URL',
	'UPLOAD_NOT_CONFIGURED_MESSAGE',
	'UPLOAD_IN_FLIGHT_MESSAGE',
	'PICKER_OPEN_MESSAGE',
	'IMAGE_INSERTED_MESSAGE',
	'IMAGE_INSERT_FAILED_MESSAGE',
	'IMAGE_UPLOAD_TIMEOUT_MESSAGE',
	'IMAGE_UPLOAD_FAILED_MESSAGE',
	'IMAGE_UPLOAD_BAD_RESPONSE_MESSAGE',
	'imageTooLargeMessage',
	'imageUploadHttpMessage',
	'imagesInsertedMessage',
	'NON_IMAGE_MESSAGE',
	'SVG_NOT_SUPPORTED_MESSAGE',
	'UNSUPPORTED_IMAGE_MESSAGE',
	'UPLOADING_IMAGE_MESSAGE',
	'UPLOADING_IMAGE_ROW_LABEL',
	'IMAGE_COMMAND_TITLE',
	'isSafeCssColor',
	'IMAGE_STATUS_MS',
	'TEXT_COLORS',
	'HIGHLIGHT_COLORS',
	'COLOR_NAMES',
	// --- Form-field attribute blocks ---
	// A host composing its own form surface needs the same no-autocorrect
	// contract the module's own inputs use, and hand-copying the four
	// attributes is exactly the drift `constants.ts` now prevents. On the
	// barrel because `constants.ts` is tiptap-free and these are too.
	'PLAIN_TEXT_INPUT_ATTRS',
	'PROSE_INPUT_ATTRS',
	// --- Extension sets ---
	'createClientExtensions',
	'createExportExtensions',
	'createImportExtensions',
	// --- Config / menus ---
	'editorMenus',
	'resolveMenuActions',
	'registerContextAction',
	'unregisterContextAction',
	'COPY_ACTION_IDS',
	'isCopyAction',
	// The toggle contract, and the same argument as the two above it: a host
	// registering its own toggle action gets no pressed state until its id is
	// here. Paired on the barrel so the pair is discoverable as a pair — the
	// module's only "a host adds its own id" lists.
	'TOGGLE_ACTION_IDS',
	'isToggleAction',
	// The third of the trio, same argument again: a host action that refuses an
	// unsafe target URL renders a LIVE button that then silently does nothing
	// until its id is here. `copy` is the built-in that proved it — it gates on
	// `isSafeHref` exactly as `open` does, and a `=== 'open'` test missed it.
	'HREF_GATED_ACTION_IDS',
	'isHrefGatedAction',
	// --- Language catalog ---
	'buildLanguageOptions',
	'compareLanguageLabels',
	'GROUP_ORDER'
];

/**
 * The `internals.ts` rewiring seams a host is told it can rely on. Not an
 * exhaustive key pin (that list is ~135 names and churns with every refactor);
 * this is the SUBSET the docs name as the reason the seam exists, plus the
 * three bubble-roving symbols that were missing from it and whose absence
 * pushed a rewiring host into the unsupported `../roving` deep import.
 */
const REWIRING_SEAMS = [
	// State factories — the whole graph.
	'createEditorShellState',
	'createPanelState',
	// The palette vocabulary travels with the factory. `PALETTE_IDS` is the
	// source `PaletteId`/`MenuId` are derived from — the thing that makes a fifth
	// palette a COMPILE error — and the two predicates are how a caller asks
	// "is this a palette" / "is it the bubble's subordinate one". They were
	// reachable only by deep import, including from the module's own
	// `mount-editor.ts` and `Editor.svelte`, so a host replacing either had to
	// deep-import a path this file calls unsupported.
	'PALETTE_IDS',
	'isPaletteMenu',
	'isCtxPaletteMenu',
	'createFindState',
	'createContextMenuState',
	'createTooltipState',
	'createTableGridState',
	'createUploadState',
	'createHoverTracker',
	'createToolbarState',
	'createFormIds',
	'createRafCoalescer',
	'createTimeout',
	// The two factories that had no route to a host at all. `createViewportWatch`
	// is reactive state both of the module's own floating surfaces depend on, and
	// `createCopyFlash` is the timer behind the selection bubble's copy
	// confirmation — with `clear()`/`value` on it for a host adding a second copy
	// affordance, which is the shape that got hand-written twice before it was
	// extracted. Neither had a supported route to a host, which meant a host
	// replacing either surface had to hand-roll the subscription pair or the
	// `setTimeout` + `$state` the module already de-duplicated once.
	'createViewportWatch',
	'createCopyFlash',
	// The tiptap wiring and the window/document listener bundle: the two entry
	// points a host needs when it replaces `Editor.svelte` rather than restyling
	// it. They were reachable only by a deep import `index.ts` calls unsupported,
	// which left "rewrite the shell" as the one host job with no supported route.
	'wireEditorInstance',
	'attachDocListeners',
	// Liveness / focus vocabulary. `focusEditor` is the synchronous reclaim
	// seam every keyboard close has to use (the deferred half self-suppresses
	// while the closing surface is still mounted).
	'liveEditor',
	'isSameLiveEditor',
	'focusPanelOnOpen',
	'focusEditor',
	'deferDocumentRefocus',
	'escapeToClose',
	// The accessor half of the same liveness seam: `liveEditor(editor ??
	// getEditor())`, folded into one `activeEditor()` in both `ContextBubble` and
	// `TableHandles`. It was on `panel-focus.ts` and on NO barrel, so a host
	// replacing either floating surface had to deep-import to reach the rule that
	// decides which accessor wins — see the derived `panel-focus` check below.
	'resolveActiveEditor',
	// The composition of the two above, for a host replacing either floating
	// surface: both wrote `focusEditor(resolveActiveEditor(...))` by hand, under
	// comments in each naming the duplication rather than closing it.
	'makeFocusDocument',
	// That composition TOGETHER — the pair both surfaces now build in one call,
	// so a rewiring host gets the same binding rather than re-deriving which
	// editor a surface was given. Pinned here for the same reason as the two
	// halves: a host replacing `ContextBubble` or `TableHandles` would otherwise
	// have to deep-import `../panel-focus` for it, which is the omission the
	// derived check above exists to catch.
	'makeEditorSeam',
	// The "…unless something already took the surface" half every reclaim site
	// spelled for itself — four of them, each over its own slot probe.
	'refocusIfSlotFree',
	// Dispatch surface.
	'withEditor',
	'runContextAction',
	'applyTextColor',
	'applyHighlight',
	'createEditorActions',
	// Floating-surface math + roving.
	'clampLeft',
	'clampCenter',
	'flipAboveBelow',
	'getViewport',
	'REPOSITION_EPSILON_PX',
	'wrapIndex',
	'roveFocus',
	'handleMenuKeys',
	// The bubble trio: all three were absent from this seam.
	'handleBubbleKeys',
	'isRovingNavKey',
	'isNavKey',
	'bubbleFocusLatch',
	// The rest of the roving surface, which the derived `roving` check above
	// now makes exhaustive — these six were the gap that check was written for,
	// and each is called by code this seam exists to hand a host: the pair both
	// bubbles bind, the toolbar's key→direction mapping and its
	// already-collected-set rove, the dismiss policy, the setting half of the
	// bubble focus latch, and the IME guard `mount-editor`/`panel-focus` read.
	'bubbleFocusIn',
	'bubbleFocusLatchPair',
	'handleDismissKeys',
	'arrowAxis',
	'roveButtonsFromEvent',
	'isComposing',
	// DOM seams.
	'composedActiveElement',
	'composedElementFromEvent',
	'elementFromPointFor',
	'setAriaControls',
	'resolveBubbleTarget',
	'editorMount',
	'mountFromElement',
	// Table geometry + the header-toggle state walk.
	'caretCellInfo',
	'caretTableEl',
	'cellAtLogicalColumn',
	'mergeOrSplit',
	'mergeOrSplitEnabled',
	'headerPressedState',
	'caretHeaderPressedState',
	// The two-step href gate and the image-shape gate.
	'safeHrefOrNull',
	'isSafeImageSource',
	'isStorableImageSource',
	// Upload lease.
	'acquireUploadLock',
	'releaseUploadLock',
	'uploadLockRefusedMessage',
	// Platform-aware shortcut formatting.
	'kbShortcut',
	'ariaShortcut',
	// The slash-palette handler registry. `docs/editor.md` names
	// `slash-handlers` its canonical home; it sat on NO barrel, so a host could
	// only reach it by the deep import the same doc calls unsupported.
	'setSlashErrorHandler',
	'setSlashUploadHandler',
	'getSlashErrorHandler',
	'getSlashUploadHandler',
	// The link mark, moved off the public barrel: it statically pulls
	// `@tiptap/extension-link` → `@tiptap/core`, and a host that only wanted a
	// URL helper or a message constant should not pay for that.
	'SafeLink'
];

/**
 * The rest of the rewiring surface, and why this file has two lists.
 *
 * `REWIRING_SEAMS` above is the hand-curated one: each name carries a comment
 * saying WHY a host needs it, and it grew one entry per real gap (a helper that
 * was reachable only by a deep import the same docs call unsupported). It is
 * also, historically, NOT exhaustive — and an unlisted re-export in this barrel
 * is invisible to every check in the repo, because the barrel's only importer
 * is the namespace import at the top of this file.
 *
 * Exhaustiveness is asserted separately (the key-set test below), and the two
 * lists below are what satisfy it: one for the VALUE re-exports, one for the
 * TYPE-only ones. A name added to `internals.ts` has to be added to one of
 * them, which is the moment someone decides whether it belongs on a host-facing
 * surface at all. A name REMOVED has to be deleted from the list too, which is
 * the point: the removal then fails a test instead of passing silently.
 *
 * **These lists pin; they do not DERIVE, so they cannot see an omission** — which
 * is why five of the modules re-exported below are additionally fenced by
 * deriving their expected set from the module itself (`menu-dom`, `panel-focus`,
 * `editor-menus`, `table-handles`, `roving`). The roving block is the case that
 * proved the difference: its list said it had added the three missing bubble
 * symbols and six more were still missing. So the roving names are
 * exhaustiveness-checked by that derivation, and their entries in these lists
 * are the pin that catches a REMOVAL.
 */
const ALSO_PINNED = [
	// Table-handle and slash-palette mechanics, for a host building its own surface
	// against the same registry and suggestion graph.
	'computeHandles',
	'pointerToCell',
	'targetBandRect',
	'tableHandleCommands',
	'tableBubbleFlipsBelow',
	// The band vocabulary that says WHICH of those commands live on the row band,
	// the column band, or neither. The command list without it is the majority of
	// the module and none of its structure: a host building its own table surface
	// had to read the module's source to learn that `deleteTable` is in no band
	// while `addRowBefore` is a row-band command.
	'TABLE_BAND',
	'bandSideOf',
	'headerAxisFor',
	'buildLanguageMenu',
	'createCodeBlockNodeView',
	'ensureExtraGrammars',
	'refreshCodeBlockDecorations',
	'registerLanguageGrammar',
	'slashCommands',
	'filterCommands',
	'setSelectedIndex',
	// `editor-menus.ts`' predicate vocabulary, which reached NO rewire surface
	// while this barrel re-exported every module that CONSUMES it. The gap was
	// invisible because `wireEditorInstance` — re-exported here precisely so a host
	// can replace `Editor.svelte` wholesale — takes the press gate as part of its
	// contract, so such a host had to deep-import `../editor-menus`: the path this
	// file's own header calls out to retire. `menusEnableTableHandles` is the
	// clearest case, since `editor-menus.ts` documents it as existing BECAUSE
	// "`TableHandles` and `Editor.svelte` each asked this as two conjuncts".
	//
	// Only the names the PUBLIC barrel does not already carry are re-exported onto
	// this seam, so this list is the same set: `editorMenus`, the three id lists,
	// their `is*Action` predicates and `registerContextAction` are deliberately
	// left on `index.ts` alone.
	'actionAllowedInReadonly',
	'bandActionDeclinedMessage',
	'contextActionFailedMessage',
	'lookupContextAction',
	'lookupOrWarn',
	'menusEnableTableHandles',
	'missingContextTypeWarning',
	// The MEMOIZED resolver, over the public `resolveMenuActions`: a rewiring host's
	// own bubble derives inside a `$derived` whose invalidation edge is a whole
	// `ContextMenuTarget` object, so it pays the same per-keystroke registry walk
	// this one exists to remove.
	'resolveMenuActionsMemo',
	'sectionOpensOnHandle',
	'sectionOpensOnHover',
	'sectionActionIds',
	// With `sectionActionIds`, because it is what `sectionActionIds` calls: a
	// rewiring host that walks a config list itself needs the repeat-removal, and
	// a repeated id is an `each_key_duplicate` throw in any keyed list it renders.
	'uniqueActionIds',
	'sectionOpensOnPress',
	'unknownContextActionWarning',
	// Menu DOM helpers, and the count is asserted rather than the word "ALL" being
	// trusted: this comment claimed all of them and the list was four short. A
	// fence pins what IS there and cannot see what is missing.
	//
	// The four that were absent are the four a rewiring host needs most and the
	// four its own surface would silently re-implement: the hit-test AVAILABILITY
	// half (`canHitTestFromPoint`, whose docstring is explicit that a caller needs
	// it to tell "no hit test exists" from "the hit test ran and missed"), the
	// shadow-safe pointer gate, the viewport listener pair, and the transient-anchor
	// mount. A host that cannot reach them deep-imports the module, which the
	// barrel's own header says is unsupported.
	'selectElement',
	'selectImageElement',
	'deleteImageAtElement',
	'isDetached',
	'canHitTestFromPoint',
	'eventInsideContainer',
	'listenOnVisualViewport',
	'clickTransientAnchor',
	'observeSize',
	// Pairs with 'cellAtLogicalColumn': the batched form of the per-row `occupied`
	// set it otherwise rebuilds from scratch, and the difference between
	// O(rows x cells) and O(rows^2 x cells) for a host re-deriving geometry.
	'occupiedColumnsByRow',
	'lastResortMount',
	'closestEditorWrap',
	'syncPortalTheme',
	'anchorVisibleInContainer',
	'attachBelowOrFlipAbove',
	'bubbleFlipFor',
	'emptyDoc',
	// Roving/keyboard vocabulary beyond `handleMenuKeys` and the `liveEditor` family
	// (both pinned above) — the selectors the roving functions match on, so a
	// host's markup roves the same way. The rest of this module's surface is
	// covered by the DERIVED `roving` check below rather than by these entries.
	'focusEdge',
	// The focus-chain seam, so a rewiring host's own commands spell the focus
	// policy the way the module's 61 call sites now do instead of re-adopting
	// tiptap's implicit `scrollIntoView: true` by writing `chain().focus()`.
	// `focusedChainIfFocused` is the third policy and was on no barrel: it answers
	// "should this async command take focus at all", which is a different question
	// from `focusedChain`'s and was only reachable by deep import.
	'focusedChain',
	'focusedChainIfFocused',
	'handleEscape',
	'isTypingTarget',
	'ROVE_BUTTON_SELECTOR',
	'BUBBLE_ROVE_SELECTOR',
	'BUBBLE_CARD_ROVE_SELECTOR',
	'TEXT_FIELD_SELECTOR',
	'CONTENTEDITABLE_SELECTOR',
	// Placement arithmetic plus the thresholds it compares against, so a host
	// positioning its own surface matches the module's own geometry.
	'VIEWPORT_MARGIN_PX',
	'PANEL_GAP_PX',
	'BUBBLE_GAP_PX',
	'TABLE_BUBBLE_HEIGHT_PX',
	'TABLE_BUBBLE_OFFSET_PX',
	'CONTEXT_MENU_FLIP_PX',
	'TOOLTIP_FLIP_PX',
	'TOOLTIP_GAP_PX',
	'TOOLTIP_MAX_WIDTH_PX',
	'READONLY_FIND_GAP_PX',
	'CODE_LANG_MENU_GAP_PX',
	'PANEL_UNANCHORED_TOP_OFFSET_PX',
	'PANEL_UNANCHORED_BREAKPOINT_PX',
	'PANEL_UNANCHORED_MARGIN_WIDE_PX',
	'PANEL_UNANCHORED_MARGIN_NARROW_PX',
	'SLASH_POPUP_Z_INDEX',
	'MOUNT_WAIT_FRAMES',
	'TOOLTIP_EST_BASE_PX',
	'TOOLTIP_EST_PER_CHAR_PX',
	'TOOLTIP_EST_KBD_BASE_PX',
	'TOOLTIP_EST_KBD_PER_CHAR_PX',
	// Timing and limit constants, so a host reimplementing a surface inherits the
	// module's timings rather than inventing near-misses.
	'HOVER_CLOSE_GRACE_MS',
	'TOOLTIP_DELAY_MS',
	'TOUCH_FOCUS_QUIET_MS',
	'COPY_FLASH_MS',
	'DELETE_TABLE_BAND_ID',
	'FIND_DEBOUNCE_MS',
	'FIND_SEED_MAX_CHARS',
	'FALLBACK_CANCEL_MS',
	'FOCUS_GRACE_MS',
	'PICKER_CEILING_MS',
	'UPLOAD_FETCH_TIMEOUT_MS',
	'MAX_ALT_LENGTH',
	'MAX_STATUS_REARMS',
	'MAX_CONTENT_WALK_DEPTH',
	'TABLE_GRID_SIZE',
	'TABLE_GRID_CELLS',
	// Upload-lock, content-audit and URL helpers. The lock is pinned as a group
	// deliberately: a host reaching for one of these is reimplementing the
	// single-flight guard, and half a lease is worse than none.
	'setUploadLockPhase',
	'isUploadInFlight',
	'getUploadLockPhase',
	'abortUploadLock',
	'isImageUploadingRow',
	'sanitizeImageAlt',
	'isHttpOrRootRelativeUrl',
	'markdownDestination',
	'markdownTitle',
	'markdownAlt',
	'hasSafeContentAttributes',
	'SAFE_CODE_LANGUAGE_RE',
	'isSafeHref',
	'normalizeUrl',
	'openInNewTab',
	'isPlatformReady',
	'markPlatformReady',
	'isPromiseResult',
	'sameContextTarget',
	'resetGrammarMemo',
	// The remainder of the barrel, pinned for exhaustiveness only.
	'SlashCommand'
];
/**
 * The type-only half. A `export type { … } from` produces NO runtime key, so
 * the key-set test above cannot see these — `Object.keys` on the namespace
 * omits every one of them, and a rename would slip through a suite that is
 * otherwise exhaustive.
 *
 * So they are pinned at COMPILE time instead: this tuple names each one, and
 * `expectTypeOf` below uses it, which means `pnpm check` fails if the barrel
 * drops or renames any of them. Same guarantee, different tool — the one that
 * actually governs types.
 */

/**
 * The menu-DOM surface a rewiring host gets, cross-checked against what
 * `menu-dom.ts` actually exports.
 *
 * The pin list above can only fail when a name is REMOVED from it. It said "ALL
 * of them" over a list four short, and stayed green, because a fence that
 * enumerates cannot see an omission, which is the reason this check exists: it
 * derives the expected set from the module and diffs it, so an
 * export that never reaches the barrel is the thing that fails.
 *
 * `DELIBERATELY_PRIVATE` is the exemption list, and it is checked to be exactly
 * what it claims — one name, which exists only so `listenOnVisualViewport` can
 * call it. Adding a second omission to it should be a deliberate edit here.
 */
describe('the internals barrel carries the whole menu-DOM surface', () => {
	// `captureVisualViewport` exists only so `listenOnVisualViewport` can call
	// it — a two-name seam split for one internal call.
	//
	// `asElement` / `asNode` are the realm-safe node accessors. They are private
	// for a stronger reason than the first: they are the answer to a question
	// about THIS module's own DOM reads, and a rewiring host has its own
	// elements in its own realm, where `instanceof` already works. Exporting them
	// would invite a host to route its own event handling through a helper whose
	// contract is "the node the module was handed", which is not a general-purpose
	// element resolver.
	const DELIBERATELY_PRIVATE = ['captureVisualViewport', 'asElement', 'asNode'];

	it('re-exports every menu-dom export except the documented ones', () => {
		const source = readFileSync(join(__dirname, 'menu-dom.ts'), 'utf8');
		const exported = [
			...source.matchAll(/^export (?:const|function|async function|type) (\w+)/gm)
		].map((m) => m[1]);
		// `type` exports are erased at runtime, so they are checked by
		// `PinnedTypes` instead; only the value surface is diffed here.
		const values = exported.filter(
			(name) => !new RegExp(`^export type ${name}\\b`, 'm').test(source)
		);
		expect(values.length).toBeGreaterThan(10);
		const barrel = readFileSync(join(__dirname, 'internals.ts'), 'utf8');
		const fromMenuDom = barrel
			.split("} from './menu-dom';")[0]
			.split("} from './menu-dom';")[0]
			.slice(barrel.lastIndexOf('export {', barrel.indexOf("} from './menu-dom';") - 1));
		const missing = values.filter(
			(name) =>
				!DELIBERATELY_PRIVATE.includes(name) && !new RegExp(`\\b${name}\\b`).test(fromMenuDom)
		);
		expect(missing).toEqual([]);
	});

	it('keeps the mutable registry off both barrels', () => {
		// `contextMenuRegistry` is the one mutable map in the module, and its own
		// policy comment says only its ENTRIES are sealed. It stays exported for this
		// repo's tests, which need somewhere to observe registration order and the
		// freeze — so the check that matters is that no host can reach it, which
		// means it must not be re-exported from either barrel. A host that did reach
		// it could assign over a sealed map and change every later instance.
		for (const barrel of ['index.ts', 'internals.ts']) {
			expect(readFileSync(join(__dirname, barrel), 'utf8')).not.toContain('contextMenuRegistry');
		}
	});

	it('names every deliberate omission, and says which', () => {
		// The exemption list is the one place a further gap could be introduced
		// silently, so its contents are asserted rather than trusted.
		expect(DELIBERATELY_PRIVATE).toEqual(['captureVisualViewport', 'asElement', 'asNode']);
		const source = readFileSync(join(__dirname, 'menu-dom.ts'), 'utf8');
		for (const name of DELIBERATELY_PRIVATE) {
			expect(source).toContain(`function ${name}(`);
		}
	});

	/**
	 * No bare `instanceof` against a DOM constructor outside `menu-dom.ts`.
	 *
	 * `asElement`/`asNode` exist for one reason, and `menu-dom.ts`'s docstring
	 * names three bugs it already prevented: `instanceof` compares against ONE
	 * realm's constructor, so for a node in an `<iframe>` (or a second `window`
	 * in a test) it is false for a perfectly ordinary element. The module
	 * supports that topology — `table-handles.ts` calls a cross-realm table cell
	 * a supported case.
	 *
	 * The failure is always SILENT rather than a throw, which is what makes it
	 * worth a fence: three sites had drifted (`code-block-highlight.ts`'s
	 * `onWindowChange` and `stopEvent`, `mount-editor.ts`'s
	 * `contextTargetAtSelection`), each answering with a wrong value — a menu
	 * repositioned while its own list scrolled, a trigger press swallowed as
	 * editor input, a context target resolved to the paragraph. `roving.ts` even
	 * carried a comment saying `asNode` while a sibling in the same file used
	 * `instanceof`.
	 *
	 * THE MUTATION: reintroducing `event.target instanceof Node` in
	 * `code-block-highlight.ts` fails this. Comments are stripped, so the two
	 * sites that NAME `instanceof` in prose (`roving.ts`, and `menu-dom.ts`'s
	 * own docstring) do not trip it.
	 */
	it('routes DOM identity checks through the realm-safe accessors', () => {
		// `menu-dom.ts` is the DEFINITION of the accessors, so it necessarily
		// contains the pattern it teaches against — and its docstring quotes it
		// as the anti-pattern.
		const offenders = walkModule(['.ts', '.svelte'])
			.filter((entry) => !entry.rel.endsWith('menu-dom.ts'))
			.flatMap((entry) =>
				blankSourceComments(entry.source)
					.split('\n')
					.map((line, i) => ({ rel: entry.rel, line: i + 1, text: line }))
					.filter((row) =>
						/instanceof\s+(Node|Element|HTMLElement|HTMLInputElement)\b/.test(row.text)
					)
					.map((row) => `${row.rel}:${row.line}`)
			);
		expect(offenders).toEqual([]);
	});

	/**
	 * A doc path in a comment is a CLAIM that the file exists — §14's class,
	 * caught the day after its principle was written down.
	 *
	 * `extensions.ts`'s DEV-only `droppedTextAlignWarning` pointed a host
	 * developer at `docs/details/editor-content-safety.md`, which has never
	 * existed; the content-safety doc is `editor-urls-and-content.md`. It is
	 * invisible to every other fence because it is prose about a path, and it is
	 * a STRING a runtime warning hands to a user, not a comment.
	 *
	 * **The fence reads comments too, and that is the point** — §17 is a fence
	 * reading prose passing against its own comment, so a reader that skipped
	 * comments would let the fix re-introduce the defect through the paragraph
	 * explaining it.
	 */
	it('every docs/ path a source comment names exists on disk', () => {
		// `src/lib/editor` → the repo's `docs/` directory, which is the only
		// place a module comment points at. Derived from this file's own
		// location rather than `process.cwd()`, which depends on where the
		// runner was invoked.
		const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
		const offenders = walkModule(['.ts', '.svelte'])
			.flatMap((entry) =>
				[...entry.source.matchAll(/docs\/[A-Za-z0-9/._-]+\.md/g)].map((m) => ({
					rel: entry.rel,
					index: m.index,
					path: m[0]
				}))
			)
			.filter((row) => !existsSync(join(repoRoot, row.path)))
			.map((row) => `${row.rel} → ${row.path}`);
		expect(offenders).toEqual([]);
	});

	/**
	 * The other half of §14, in the one place it is most expensive: **fences**.
	 *
	 * `mount-editor.test.ts` carried four `:NNN` coordinates in the comment above
	 * its readonly-Escape case, every one already wrong — the source had moved
	 * and said "the `keydownTarget` arm below" instead. §14's prescribed repair
	 * is "delete the number and the coordinate, name the SYMBOL instead", and it
	 * had been applied to the source while the TEST kept them.
	 *
	 * **The reader must NOT blank comments** — the coordinate IS in a comment, so
	 * blanking them first makes the reader unable to see its own subject (§4, and
	 * the same shape §17 fixed in the opposite direction). §17's rule is "blank
	 * comments before matching a REGULE, because a rule's own comment quotes it";
	 * here the thing under test is prose itself, so prose is the input.
	 *
	 * Only the `:NNN` shorthand that names a LINE rather than a symbol is
	 * forbidden: a `file.ts:12` form is the legitimate "and the change is over
	 * there", which this audit did not find to be stale.
	 */
	it('no source or test COMMENT points at a bare line number', () => {
		// A KNOWN AMBIGUITY, recorded rather than papered over. The reader keys on
		// `['"\`](…)` immediately before `:NNN`, which is a bare `path`:123 pointer.
		// A JSON PROPERTY has exactly the same shape — `"content":42` is a quote,
		// a colon and a number — and a comment that quotes a malformed node to
		// explain a gate trips it. Tightening the pattern to tell them apart was
		// tried and does not work: `` `foo`:123 `` has a word character before its
		// quote too, so a "is this a closing quote" heuristic rejects the pointer
		// form along with the property form. They are the same shape, which means
		// no character-level rule separates them.
		//
		// So the resolution is at the WRITER's end, and that is the honest place
		// for it: a comment that needs a JSON example writes the value without the
		// `"key":NNN` shape. The alternative — widening the reader to skip quoted
		// keys — would exempt every future offender, because the offender and the
		// legitimate case are indistinguishable.
		const offenders = walkModule(['.ts', '.svelte']).flatMap((entry) =>
			entry.source
				.split('\n')
				.map((line, i) => ({ rel: entry.rel, line: i + 1, text: line }))
				.filter((row) => /['"`(]\s*:\d{2,4}\b/.test(row.text))
				// A `file.ext:NNN` in the same line is the legitimate form; this
				// reader keys on the BARE shorthand only.
				.filter((row) => !/\.[A-Za-z0-9]+\s*:\d+/.test(row.text))
				.map((row) => `${row.rel}:${row.line} → ${row.text.trim()}`)
		);
		expect(offenders).toEqual([]);
		// Non-vacuity: the reader still catches the shape it exists for. Written
		// inline rather than by mutating a real comment, because a source edit that
		// adds a violation is not something a reviewer can read as a test.
		expect(
			['// see `shell.svelte`:806', '// (see 806)', '// at `Toolbar.svelte`:120'].filter((l) =>
				/['"`(]\s*:\d{2,4}\b/.test(l)
			),
			'the reader stopped seeing a bare line-number pointer'
		).toHaveLength(2);
	});

	/**
	 * The same derivation for `panel-focus.ts`, which the check above did not
	 * cover.
	 *
	 * The menu-dom fence derives its expected set from the module and diffs it,
	 * precisely because "ALL of them" over a hand-written list cannot see an
	 * omission — that list was four short and stayed green. `panel-focus.ts` had
	 * the same gap for the same reason: the barrel block and its comment were
	 * written when the set had six members, a seventh (`resolveActiveEditor`)
	 * arrived, and neither was updated. The comment still said "All SIX exports"
	 * with seven on the next line.
	 *
	 * Nothing about that omission is detectable from `menu-dom.ts`, so the
	 * derivation has to be a second one. It is a second copy of the IDEA, not of
	 * the list: the expected set comes from `panel-focus.ts` on every run, so a
	 * future export that forgets the barrel fails the moment it is written.
	 */
	it('re-exports every panel-focus export', () => {
		const source = readFileSync(join(__dirname, 'panel-focus.ts'), 'utf8');
		const values = [...source.matchAll(/^export (?:const|function|async function) (\w+)/gm)].map(
			(m) => m[1]
		);
		expect(values.length).toBeGreaterThan(5);
		const barrel = readFileSync(join(__dirname, 'internals.ts'), 'utf8');
		// The block is the `export { … } from './panel-focus'` statement, found by
		// its specifier rather than by a line range, so reformatting cannot make
		// it read the wrong statement.
		const block = /export\s*\{([^}]*)\}\s*from\s*'\.\/panel-focus'/.exec(barrel);
		expect(block).not.toBeNull();
		const carried = (block?.[1] ?? '')
			.split(',')
			.map((n) => n.trim())
			.filter(Boolean);
		expect(values.filter((name) => !carried.includes(name))).toEqual([]);
		// …and the block carries nothing extra, so a rename on one side cannot
		// leave a stale name behind that merely looks like coverage.
		expect(carried.filter((name) => !values.includes(name))).toEqual([]);
	});

	/**
	 * The fourth derivation, for `editor-menus.ts` — and the one that mattered
	 * most, because its absence is invisible from every other module.
	 *
	 * `menu-dom.ts` and `panel-focus.ts` are fenced above, each by deriving its
	 * expected set from the module and diffing. `editor-menus.ts` had no such
	 * derivation, and the gap it was hiding is the whole finding: THIRTEEN of the
	 * module's twenty-four value exports reached NO rewire surface at all, while
	 * this barrel re-exported every module that CONSUMES them — including
	 * `wireEditorInstance`, re-exported precisely so a host can replace
	 * `Editor.svelte` wholesale, whose contract takes the press gate
	 * (`sectionOpensOnPress(menus[target.type])`) as an input.
	 *
	 * So such a host had to deep-import `../editor-menus`: the path this file's
	 * own header calls out to retire ("`index.ts`'s header calls a deep import of
	 * this module unsupported while `internals.ts` is where a rewiring host is
	 * pointed, so a host had no supported route to either"). Nothing could see it,
	 * because a fence that enumerates cannot see an omission — which is the
	 * reason the other two are derived rather than listed.
	 *
	 * The omission list is DERIVED rather than listed: a name is off the seam for
	 * exactly TWO reasons, and a third reason arriving is the thing to catch. The
	 * complement has to be exactly their union.
	 */
	it('re-exports the editor-menus predicates, minus the deliberate omissions', () => {
		const LEDGER_SEAMS = ['warnOnce', 'resetWarnOnceLedger', 'contextMenuRegistry'];
		const source = readFileSync(join(__dirname, 'editor-menus.ts'), 'utf8');
		const values = [
			...source.matchAll(/^export (?:const|function|async function|type) (\w+)/gm)
		].map((m) => m[1]);
		const valueOnly = values.filter(
			(name) => !new RegExp(`^export type ${name}\\b`, 'm').test(source)
		);
		expect(valueOnly.length).toBeGreaterThan(20);
		const barrel = readFileSync(join(__dirname, 'internals.ts'), 'utf8');
		// The block is located by its SPECIFIER and then walked back to the `export
		// {` that opens it — not by a single non-greedy `export { … } from` match,
		// which on a barrel with thirty such statements spans from the FIRST one to
		// the last and reads as though every name between them were carried.
		const SPECIFIER = "} from './editor-menus';";
		const specifierAt = barrel.indexOf(SPECIFIER);
		expect(specifierAt, 'the editor-menus block exists').toBeGreaterThan(-1);
		// Comment lines are dropped before the comma split: these blocks are
		// heavily commented, and a comment's own commas would otherwise parse as
		// names — which then fail the `valueOnly` membership test and make a
		// correct barrel look like it carries entries that do not exist.
		const namesIn = (text: string): string[] =>
			text
				.split('\n')
				.filter((line) => !line.trim().startsWith('//'))
				.join('\n')
				.replace('export {', '')
				.split(',')
				.map((n) => n.trim())
				.filter(Boolean);
		const carried = namesIn(barrel.slice(barrel.lastIndexOf('export {', specifierAt), specifierAt));
		// …and the block carries nothing extra, so a rename on one side cannot leave
		// a stale name behind that merely looks like coverage.
		expect(carried.filter((name) => !valueOnly.includes(name))).toEqual([]);
		const publicNames = (() => {
			// Specifier-anchored for the same reason as above — `index.ts` has the
			// same many-statement shape, and a non-greedy match from the first
			// `export {` to this specifier would read as though every name in
			// between were carried.
			const pub = readFileSync(join(__dirname, 'index.ts'), 'utf8');
			const at = pub.indexOf(SPECIFIER);
			expect(at, 'index.ts re-exports editor-menus').toBeGreaterThan(-1);
			return namesIn(pub.slice(pub.lastIndexOf('export {', at), at));
		})();
		expect(valueOnly.filter((name) => !carried.includes(name)).sort()).toEqual(
			// Intersected with `valueOnly` because the public block also carries the
			// TYPE re-exports on a neighbouring statement, and a name outside this
			// module's value surface cannot be an omission from it.
			[...new Set([...LEDGER_SEAMS, ...publicNames.filter((n) => valueOnly.includes(n))])].sort()
		);
		// The three ledger names are named here so a reader does not have to open
		// `internals.ts` to learn what was withheld and why.
		for (const name of LEDGER_SEAMS) expect(valueOnly).toContain(name);
	});

	/**
	 * The third derivation, for `table-handles.ts`, and the module's largest
	 * remaining hole until now.
	 *
	 * The barrel shipped `tableHandleCommands`, `computeHandles`, `pointerToCell`
	 * and `targetBandRect` while leaving out the entire BAND half — `TABLE_BAND`,
	 * `bandSideOf`, `headerAxisFor` — which is the record that maps a command id to
	 * the row band, the column band, or neither. Both of the module's own floating
	 * surfaces import it across a file boundary, so every existing check passed:
	 * the consumers were inside the tree, and neither `menu-dom.ts` nor
	 * `panel-focus.ts` — the two modules whose exhaustiveness is checked — mentions
	 * `table-handles.ts` at all.
	 *
	 * That is the shape this file exists to prevent, one level up from a
	 * hand-written pin list: the omission was not a name someone forgot to type,
	 * it was a whole HALF of a module the pin list had entries for. A list that
	 * names some things cannot see an unmentioned category, so the expected set has
	 * to come from the module on every run.
	 */
	it('re-exports every table-handles export', () => {
		const source = readFileSync(join(__dirname, 'table-handles.ts'), 'utf8');
		const values = [
			...source.matchAll(/^export (?:const|function|async function|class) (\w+)/gm)
		].map((m) => m[1]);
		// The module exports 21 names — 15 values and 6 types — so this floor is
		// below the true count rather than at it: the point is that a reader that
		// quietly stopped matching `export const` fails here instead of passing a
		// vacuous empty diff. Asserting the exact number would make every future
		// export a test edit, which is the pin-list maintenance this derivation
		// exists to remove.
		expect(values.length).toBeGreaterThan(10);
		const barrel = readFileSync(join(__dirname, 'internals.ts'), 'utf8');
		const block = /export\s*\{([^}]*)\}\s*from\s*'\.\/table-handles'/.exec(barrel);
		expect(block).not.toBeNull();
		// STRIP COMMENTS BEFORE SPLITTING, or the list is read off prose rather than
		// off names. This block carries an explanatory comment per group, and those
		// contain commas and identifier-shaped words — so a naive `split(',')`
		// produced fragments like "…there is how a whole-table walk per pointer event
		// got in.\n\tcaretTableEl", and three real names then read as absent. It is
		// the same defect one level down: a fence that reads an APPROXIMATION of the
		// construct reports a false gap, and the natural response to a false gap is
		// to trust the next one.
		//
		// `blankLineComments` is the module's own reader for exactly this, and it
		// preserves newlines, so a name that shared a line with a comment would still
		// be found by the per-line filter below.
		const carried = blankLineComments(block?.[1] ?? '')
			.split('\n')
			.flatMap((line) => line.split(','))
			.map((n) => n.trim())
			.filter(Boolean);
		// The two lists are compared LIKE WITH LIKE. `values` is the module's VALUE
		// surface (`export type` is erased, so those names are not in it), while the
		// barrel block also carries `type X` spellings for the six erased ones. So
		// the block is partitioned: a bare name must be a real value export, and a
		// `type` name is asserted by `PinnedTypes` instead. Diffing the union against
		// the values alone would report all six types as "carried but not exported" —
		// a false gap produced by comparing two different vocabularies, which is
		// exactly what a reader should not do.
		const typeSpelled = new Set(
			carried.filter((n) => /^type\s+/.test(n)).map((n) => n.replace(/^type\s+/, ''))
		);
		const carriedValues = carried.filter((n) => !/^type\s+/.test(n));
		expect(values.filter((name) => !carriedValues.includes(name))).toEqual([]);
		expect(carriedValues.filter((name) => !values.includes(name))).toEqual([]);
		// The erased half is not unchecked for being invisible here: every name the
		// block spells as `type` must be a real type export of the module, which is
		// what stops a typo'd `type Bandcommand` from looking like coverage.
		const moduleTypes = [
			...readFileSync(join(__dirname, 'table-handles.ts'), 'utf8').matchAll(/^export type (\w+)/gm)
		].map((m) => m[1]);
		expect([...typeSpelled].filter((name) => !moduleTypes.includes(name))).toEqual([]);
	});

	/**
	 * The fifth derivation, for `roving.ts` — the module the four above could not
	 * see at all, and the one whose barrel block was the most confidently wrong.
	 *
	 * `internals.ts` carried a hand-picked subset with a comment saying it had
	 * added the three missing BUBBLE symbols "so a host rewiring either bubble
	 * component … was not pushed into the unsupported `../roving` deep import".
	 * Six more were still missing, and every one of them is called by a component
	 * the seam exists to let a host replace: `bubbleFocusLatchPair` (both bubbles),
	 * `arrowAxis` + `roveButtonsFromEvent` (Toolbar's arrow handler),
	 * `handleDismissKeys` (Toolbar's dismiss arm) and `bubbleFocusIn`. A comment
	 * claiming a subset is complete, plus a pin list that only fails on removal,
	 * is the shape this file keeps documenting and then repeating — so the
	 * expected set is read from `roving.ts` on every run instead.
	 *
	 * `MenuKeysOptions` is the one type in the module and is deliberately NOT
	 * exported (its docstring says why), so the value surface is the whole
	 * surface; the floor below is what keeps a reader that quietly stopped
	 * matching `export function` from reporting a vacuous empty diff.
	 */
	it('re-exports every roving export', () => {
		const source = readFileSync(join(__dirname, 'roving.ts'), 'utf8');
		const values = [...source.matchAll(/^export (?:const|function|async function) (\w+)/gm)].map(
			(m) => m[1]
		);
		expect(values.length).toBeGreaterThan(15);
		// The barrel is read with its COMMENTS blanked, not just the captured block:
		// these blocks carry an explanatory comment per entry, so `[^}]*` stops at
		// the first `}` — and a `{@link …}` inside a comment is a brace. Blanking
		// first also means the name split below cannot read an identifier-shaped
		// word out of prose, which is the defect the table-handles check above
		// documents at length.
		const barrel = blankSourceComments(readFileSync(join(__dirname, 'internals.ts'), 'utf8'));
		const block = /export\s*\{([^}]*)\}\s*from\s*'\.\/roving'/.exec(barrel);
		expect(block, 'the roving block exists').not.toBeNull();
		const carried = (block?.[1] ?? '')
			.split('\n')
			.flatMap((line) => line.split(','))
			.map((n) => n.trim())
			.filter(Boolean);
		expect(values.filter((name) => !carried.includes(name))).toEqual([]);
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
	WithEditor
];

describe('editor public surface', () => {
	it('exports exactly the documented set — no additions, no removals', () => {
		expect(Object.keys(publicSurface).sort()).toEqual([...PUBLIC_SURFACE].sort());
	});

	it('keeps every export callable or defined (a rename cannot leave a hole)', () => {
		// The key-set assertion above is the real fence; this one exists to give
		// a named failure per export if a value is ever `undefined` (which
		// `toEqual` on a key list cannot see). Narrowed through a record because
		// the namespace has no index signature.
		const surface = publicSurface as unknown as Record<string, unknown>;
		for (const name of PUBLIC_SURFACE) {
			expect(surface[name], name).toBeDefined();
		}
	});

	it('does not leak the server tree into the client barrel', () => {
		// `$lib/editor/server/*` has no barrel by intent — server code must
		// never reach a client chunk. Any name that smells like the docx/markdown
		// converters appearing here would be that leak.
		for (const name of Object.keys(publicSurface)) {
			expect(name, name).not.toMatch(/docx|toJson|pageContentTo|wordConvert/i);
		}
	});
});

describe('internals rewiring seam', () => {
	it('resolves every documented rewire seam', () => {
		for (const name of REWIRING_SEAMS) {
			expect(internals, name).toHaveProperty(name);
		}
	});

	it('pins the WHOLE value surface — every re-export is a deliberate, guarded name', () => {
		// The key-set assertion `PUBLIC_SURFACE` gets above, applied here.
		//
		// This barrel is the module's largest surface (the most re-exports of
		// any file in it) and its only in-repo importer is THIS test file, which
		// uses a namespace. So nothing in the repo can regress it: not a type
		// check, not a bundler-graph property, and not `REWIRING_SEAMS`, which
		// its own header called "NOT an exhaustive key pin". An unpinned
		// re-export could be renamed or deleted and every check here would still
		// pass.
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
			[...new Set([...REWIRING_SEAMS, ...ALSO_PINNED])].sort()
		);
	});

	it('pins the type-only surface, which has no runtime key to compare', () => {
		// `Object.keys` on the namespace omits every `export type`, so the
		// key-set above is blind to a third of the barrel. This is the other
		// tool: the tuple names each one and this uses it, so `pnpm check` fails
		// if the barrel drops or renames any of them. The length assertion is
		// the runtime half — it catches a name being deleted from the tuple
		// itself, which is the only edit that would otherwise make this vacuous.
		expectTypeOf<PinnedTypes['length']>().toEqualTypeOf<35>();
	});

	it('keeps every seam defined (a rename cannot leave a hole behind)', () => {
		const surface = internals as unknown as Record<string, unknown>;
		for (const name of [...REWIRING_SEAMS, ...ALSO_PINNED]) {
			expect(surface[name], name).toBeDefined();
		}
	});

	it('does not expose the test-only platform reset', () => {
		// `resetPlatformMemo` drops the memoized platform so a TEST can re-sniff
		// after mocking `navigator`. On the rewiring surface it is a footgun: a
		// host calling it flips every toolbar on the page back to neutral
		// `Ctrl`/`Control` labels with no way back, and there is no production
		// reason to want that.
		expect(internals).not.toHaveProperty('resetPlatformMemo');
	});

	it('does not expose the test-only warn-once reset', () => {
		// Same trade, second instance. `resetWarnOnceLedger` clears the DEV warning
		// ledger, which is exactly what a TEST needs between cases and exactly what a
		// host has no reason to want: clearing it re-arms every suppressed warning, so
		// a host that found the loop and called this on purpose would put the console
		// flood back. The ledger itself (`warnOnce`) IS a seam and is pinned below —
		// the reset is not, and the two are exported from the same module, so this has
		// to be a name-level assertion rather than a comment.
		expect(internals).not.toHaveProperty('resetWarnOnceLedger');
		expect(internals).not.toHaveProperty('warnedOnce');
	});

	it('exposes the grammar-memo reset on the seam but not the barrel', () => {
		// Its sibling, with the same trade: the grammar memo is a module
		// singleton, so a test suite needs a way to reset it — and a host has no
		// production reason to un-register the module's grammars and re-issue
		// three dynamic imports on the next code block.
		expect(internals).toHaveProperty('resetGrammarMemo');
		expect(publicSurface).not.toHaveProperty('resetGrammarMemo');
	});

	it('keeps the tiptap-backed link mark OFF the public barrel', () => {
		// The inverse of the rewiring-seam pin, and the load-bearing one: the
		// public barrel is imported by every host, so a value export that
		// reaches `@tiptap/*` puts the package in the eager chunk for all of
		// them. `SafeLink` is the one that was there. A host composing its own
		// extension set gets it from `internals` (asserted above).
		expect(publicSurface).not.toHaveProperty('SafeLink');
		expect(internals).toHaveProperty('SafeLink');
	});

	it('reaches the *Deferred refresh seam structurally, and the pair stays a pair', () => {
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
			getOpenMenu: () => null
		});
		for (const [store, name] of [
			[toolbar, 'refreshToolbarDeferred'],
			[bubble, 'refreshContextMenuDeferred']
		] as const) {
			expect(typeof store[name], name).toBe('function');
			// …and its immediate sibling, or a host that swaps one for the other
			// has no seam to reach.
			expect(typeof store[name.replace('Deferred', '')], name.replace('Deferred', '')).toBe(
				'function'
			);
		}
		// Both are covered by their own state tests; neither may leave a queued
		// frame behind on teardown.
		(toolbar.destroy as () => void)();
		(bubble.destroy as () => void)();
	});

	it('does not re-export the runtime language catalog (barrel owns it)', () => {
		// The comment above the block says the runtime catalog stays in
		// `index.ts` and only the TYPES come through here. Pin that, so a host
		// following the docs gets a clear answer either way.
		expect(internals).not.toHaveProperty('buildLanguageOptions');
		expect(internals).not.toHaveProperty('GROUP_ORDER');
	});
});

describe('pure entry point', () => {
	/**
	 * Helpers on `pure` that are deliberately NOT on the client barrel, with the
	 * reason each is server-only. `pure` is described in docs/editor.md as the
	 * path for "an SSR `load`, download buttons, a copy button, a
	 * `Content-Disposition` header" — so a `Content-Disposition` builder is a
	 * legitimate member of `pure` that has no business in a client chunk.
	 */
	const PURE_SERVER_ONLY = new Set(['docxContentDisposition']);

	it('reaches every editor-facing helper from the barrel too', () => {
		// A consumer who lands on the wrong entry point should still succeed:
		// everything on `pure` is either on the barrel, or one of the
		// server-only helpers above. (This is NOT a strict subset relationship —
		// asserting one is wrong.)
		for (const name of Object.keys(pure)) {
			if (PURE_SERVER_ONLY.has(name)) continue;
			expect(publicSurface, name).toHaveProperty(name);
		}
	});

	it('does not put the server-only header builder on the client barrel', () => {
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
 * (`mount-editor.ts`'s loader, `extensions.ts`' factories) so the editor's chrome
 * can paint before ~300 kB of JS arrives. That deferral is only as good as the
 * absence of a static value import: `index.ts` re-exports the extension
 * factories, so it sits in the EAGER host barrel, and one static
 * `import { Extension } from '@tiptap/core'` in `extensions.ts` put the package
 * one hop from it — the built client carried a 6 kB barrel chunk statically
 * importing a 305 kB `@tiptap/core` chunk, and every editor page paid the graph
 * up front. Nothing failed; the deferral was simply gone.
 *
 * `import type` is free (erased at build) and is the overwhelming majority of
 * the module's `@tiptap/*` imports, so the assertion is specifically about
 * *value* imports. Textual, by design: the failure it guards is a bundler-graph
 * property, and a graph-level test would need the built output.
 *
 * The THREE files that MUST keep a static value import are named, with the
 * documented reason each is allowed it — and, importantly, whether it reaches
 * the EAGER host barrel (`index.ts`) or only the rewiring seam (`internals.ts`):
 *
 *   - `safe-link.ts` — a tiptap Mark. Re-exporting `SafeLink` from
 *   `index.ts` makes the barrel pull `@tiptap/extension-link` eagerly
 *     (a 305 kB `@tiptap/core` chunk, one hop from a 6 kB barrel). It moved to
 *     `internals.ts`, so it reaches only the rewiring seam, which documents
 *     that seam's eager cost; `pure` and the barrel are both clear of it.
 *   - `slash-command.svelte.ts` — a tiptap Extension BY DEFINITION. Reached only
 *     through `extensions.ts`'s dynamic `import('./slash-command.svelte')`, so
 *     it is never in the eager graph.
 *   - `code-block-highlight.ts` — a configured Extension value. Same story:
 *     `extensions.ts` imports it dynamically. It is however re-exported
 *     statically by `internals.ts` (whose header documents that seam's eager
 *     cost), which is why `internals` is not a light entry point and `pure` is.
 *
 * `code-block-language.ts` was a FOURTH entry and no longer is. It imported
 * `mergeAttributes` as a value, and it is imported STATICALLY by
 * `extensions.ts` — which `index.ts` re-exports the factories of. So the
 * allow-list, which is FILE-scoped, could not see the thing that mattered: the
 * file was TRANSITIVELY reachable from the eager host barrel, and the built
 * client carried a 6 kB barrel chunk statically importing a 305 kB
 * `@tiptap/core` chunk (91.6 kB gzip on every editor page, before the editor's
 * own chrome could paint). The merge is INJECTED now — the pattern
 * `extensions.ts` already used for `safeImage` and `safeTableCell` — so the
 * file is `import type`-only against `@tiptap/core` and off the eager graph
 * entirely.
 *
 * **Which is why the fence below is GRAPH-level and not file-scoped.** The
 * file-scoped half still runs (it is the cheap, direct statement of the rule),
 * but the half that catches the regression above is the second one: it walks
 * the static import graph FROM the barrel and asks whether any reachable file
 * binds a `@tiptap/*` VALUE. An allow-list of filenames cannot answer that
 * question, which is the module's own lesson — *"a fence that walks an
 * ENUMERATED list has checked the list, not the space"* — in a new place.
 */
describe('eager tiptap graph', () => {
	// MODULE-RELATIVE, not a bare basename. A basename allow-list exempts any
	// file with that name anywhere under the tree, so a new
	// `state/code-block-highlight.ts` would inherit the exemption the root file
	// earns by being the documented rewire.
	const ALLOWED_STATIC_VALUE_IMPORTS = new Set([
		'safe-link.ts',
		'slash-command.svelte.ts',
		'code-block-highlight.ts'
	]);

	it('has no static value import of @tiptap/* outside the three documented files', () => {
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

	it('the EAGER BARREL reaches no @tiptap/* value, transitively', () => {
		// The half the file-scoped check above cannot be. An allow-list of
		// filenames says "this file may import a tiptap value"; it cannot say
		// "no file the barrel can REACH may import one" — and that is the
		// question the bundle actually asks.
		//
		// The regression this fence exists for: `code-block-language.ts` was
		// allow-listed, imported `mergeAttributes` as a value, and was imported
		// STATICALLY by `extensions.ts` — which `index.ts` re-exports the
		// factories of. The built client carried a 6 kB barrel chunk statically
		// importing a 305 kB `@tiptap/core` chunk (91.6 kB gzip), fetched before
		// the editor's own chrome could paint. The file-scoped fence was GREEN
		// the whole time: the file was on the list, and the list is exactly what
		// the fence consulted.
		//
		// **NO allow-list here, and that is the difference between the two
		// fences.** The allow-list above is about the CLIENT TREE: a file on the
		// `internals` rewiring seam may import a tiptap value, because that seam
		// documents its eager cost. The eager BARREL is a different thing — it
		// is what every host page loads — and for it the rule is absolute: not
		// one file in its static closure may bind a `@tiptap/*` value. So the
		// three files the allow-list above names must all be UNREACHABLE from
		// the barrel, and the non-vacuity case below asserts exactly that.
		//
		// The walk is over the STATIC import graph, and a dynamic `import()` is
		// an edge that does NOT count — the whole deferral rests on those being
		// dynamic, and `extensions.ts` reads `@tiptap/core` through `loadCore()`,
		// which is `import('@tiptap/core')`.
		const offenders: string[] = [];
		for (const rel of staticallyReachableFrom('index.ts')) {
			for (const clause of valueImportClauses(join(__dirname, rel))) {
				offenders.push(`${rel}: ${clause}`);
			}
		}
		expect(offenders).toEqual([]);
	});

	it('the eager-barrel walk is not vacuous, and it finds the graph it claims to', () => {
		// Two non-vacuity obligations, and the second one is the load-bearing
		// half: a walk that returns nothing would pass the fence above for the
		// wrong reason.
		//
		// The first: the barrel's own static graph is not empty, and it INCLUDES
		// the file whose value import used to drag the tiptap chunk in — so the
		// walk is reaching the module it needs to.
		const reachable = staticallyReachableFrom('index.ts');
		expect(reachable.size).toBeGreaterThan(10);
		expect(reachable.has('extensions.ts')).toBe(true);
		expect(reachable.has('code-block-language.ts')).toBe(true);
		// The second: the walk really does follow a STATIC edge and not a
		// dynamic one. `code-block-highlight.ts` is reachable from
		// `extensions.ts` only through `import('./code-block-highlight')` — a
		// dynamic import — so it must NOT be in the barrel's static graph. If it
		// were, the walk is treating dynamic imports as static and the fence
		// above is checking a graph the bundler never builds.
		expect(reachable.has('code-block-highlight.ts')).toBe(false);
	});

	it('no file the eager barrel can reach is on the tiptap-value allow-list', () => {
		// The claim the fence above rests on, stated as its own case so a reader
		// does not have to derive it.
		//
		// The allow-list above says "these three may import a tiptap value" —
		// true, because they live on the `internals` rewiring seam, which
		// documents its eager cost. The fence above says "nothing the eager
		// barrel can reach may import one" — and the two are only compatible if
		// the three are UNREACHABLE from the barrel. If one of them ever became
		// reachable, the absolute rule would be failing and the allow-list would
		// be quietly excusing it.
		//
		// This is the module's own lesson in a new place: *"a rule stated once
		// and IMPLEMENTED twice drifts"* — here the rule is stated as an
		// allow-list and as an absolute, and the two are checked against each
		// other rather than each being trusted.
		const reachable = staticallyReachableFrom('index.ts');
		const overlap = [...ALLOWED_STATIC_VALUE_IMPORTS].filter((rel) => reachable.has(rel));
		expect(overlap).toEqual([]);
	});

	it('sees every import form the rule is about, including a bare side-effect one', () => {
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
					`const p = import('@tiptap/pm/view');`
				].join('\n')
			)
		).toEqual([
			"side-effect import of '@tiptap/pm/view'",
			"{ type A, B } from '@tiptap/pm/model'",
			// `export *` and `export { default }` re-export the binding, so they are
			// values too — reported by the `from` clause rather than the side-effect
			// branch, which is why they read differently.
			'*',
			"{ default } from '@tiptap/pm/table'",
			"{ Node } from '@tiptap/pm/model'"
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
	return walkModule(['.ts', '.svelte'], { includeServer: false }).map((f) => f.path);
}

/**
 * Every module-relative file reachable from `entry` through STATIC imports.
 *
 * The graph the bundler builds for the eager barrel, walked over the SOURCE
 * rather than over the built output — the build is not available to a unit
 * test, and the property being fenced is a property of the source's import
 * statements.
 *
 * ## What counts as an edge
 *
 * A STATIC `import … from './x'` / `export … from './x'`, and a bare
 * side-effect `import './x'`. A DYNAMIC `import('./x')` is NOT an edge: the
 * whole deferral rests on those being dynamic, and a walk that counted them
 * would report a graph the bundler never builds — `extensions.ts` reads
 * `@tiptap/core` through `loadCore()`, which is `import('@tiptap/core')`, and
 * `code-block-highlight.ts` is reached only through
 * `import('./code-block-highlight')`.
 *
 * The dynamic form is excluded by construction, not by a heuristic: the
 * patterns below match `import`/`export` STATEMENTS (which require a `from`
 * clause or a bare specifier at statement position), and `import(` is a
 * call expression — the `(` is not a statement start, so the statement
 * patterns never match it.
 *
 * ## The resolution
 *
 * A relative specifier is resolved against the importing file's directory and
 * then given the extension it was written with. A specifier that names a
 * directory resolves to that directory's `index.ts`. A specifier naming a
 * `.svelte` file resolves to it directly. A specifier that names nothing
 * resolvable is dropped — the module has no barrel-less directories, and a
 * missing one is a broken import rather than a graph edge.
 *
 * The walk is over the CLIENT tree only (`server/` excluded), because the rule
 * is about the client bundle: the Word converter is Node and imports
 * `@tiptap/*` values on purpose.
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
		for (const dep of staticRelativeSpecifiers(readFileSync(path, 'utf8'))) {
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
		/(?:^|\n)\s*(?:import|export)\s+([\s\S]*?)\s*from\s*['"](\.[^'"]+)['"]/g
	)) {
		out.push(specifier);
	}
	// The bare side-effect form: `import './x.css';`.
	for (const [, , specifier] of source.matchAll(/(?:^|\n)\s*import\s+(['"])(\.[^'"]+)\1\s*;?/g)) {
		out.push(specifier);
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
	const candidates = [base, `${base}.ts`, `${base}.svelte`, join(base, 'index.ts')];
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
	return tiptapValueClauses(readFileSync(file, 'utf8'));
}

function tiptapValueClauses(source: string): string[] {
	const out: string[] = [];
	// A bare side-effect import (`import '@tiptap/pm/view';`) first. The clause
	// pattern below requires a `from`, so a statement without one was not even
	// ENUMERATED — and that form is the most value-heavy of all, since it exists
	// to pull a whole module for its side effects. `import '@tiptap/pm/view'` is
	// also the canonical line someone adds next, precisely because it looks inert.
	for (const [, , specifier] of source.matchAll(/(?:^|\n)\s*import\s+(['"])([^'"]+)\1\s*;?/g)) {
		if (specifier.startsWith('@tiptap/')) out.push(`side-effect import of '${specifier}'`);
	}
	// `import … from '…'` / `export … from '…'`, single- or multi-line.
	const statements = source.matchAll(
		/(?:^|\n)\s*(?:import|export)\s+([\s\S]*?)\s*from\s*['"]([^'"]+)['"]/g
	);
	for (const [, clause, specifier] of statements) {
		if (!specifier.startsWith('@tiptap/')) continue;
		// A clause that STARTS with a quote is the side-effect form above, and its
		// `from` is the next statement's — letting it through here merged two
		// statements into one clause and reported a name that exists nowhere.
		if (/^['"`]/.test(clause.trim())) continue;
		// Brace part only: a default import or bare namespace is a value by
		// definition; inside braces, every specifier must be `type`-prefixed for
		// the clause to be erased.
		// `import type { A } from 'x'` puts `type` BEFORE the brace;
		// `import { type A } from 'x'` puts it inside. Both are erased, so
		// handle each in its own place.
		const clauseWithoutLeadingType = clause.replace(/^type\s+/, '');
		if (clauseWithoutLeadingType !== clause) continue;
		const braces = clause.match(/\{([\s\S]*)\}/);
		if (!braces) {
			out.push(clause.trim());
			continue;
		}
		const specifiers = braces[1]
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
		const allTypes = specifiers.every((s) => s === 'type' || s.startsWith('type '));
		if (!allTypes) out.push(`${clause.trim()} from '${specifier}'`);
	}
	return out;
}

/**
 * The last unfenced half of the portability contract: a RELATIVE path that
 * escapes the tree.
 *
 * `eslint.config.js` restricts `$lib`, `$app` and `$env`, and
 * `no-restricted-imports` cannot see a dynamic `import()` at all — hence the
 * separate `no-restricted-syntax` rule on `ImportExpression > Literal`. Neither
 * can express a path that is not a restricted ALIAS but escapes anyway:
 * `../../server/db` reaches the same host code as `$lib/server/db` while matching
 * no pattern, and it additionally dodges Vite's dep optimizer, so it is strictly
 * worse than the alias form rather than equally bad.
 *
 * `docs/editor.md` recorded this as the fence's "remaining gap" and asserted a
 * complement — "`surface.test.ts`, which resolves every barrel". The complement did
 * not exist: importing a barrel proves the barrel RESOLVES, which says nothing
 * about what it REACHES, and no test in the module read a single import specifier.
 * Documented and unfenced at the same time.
 *
 * ## Two deliberate scope decisions
 *
 * **`server/` IS scanned** (`includeServer: true` at this call site), unlike the
 * tiptap client-graph fence above it. That rule is browser-shaped — the Word
 * converter is Node and imports tiptap values on purpose — whereas this one is a
 * PORTABILITY rule: the server tree reaching out of the module is exactly as much
 * a break as a component doing it, and `server/word/convert.test.ts` is where a
 * `$lib` import is most tempting to add, since the host helpers it needs are
 * injected for exactly that reason.
 *
 * **The TEST files are walked too**, which `moduleSources` deliberately excludes.
 * A test is module source in the sense that matters here: it is the most likely
 * place for a host import to appear, `eslint.config.js` exempts tests from the
 * static rule, and a fence that skipped them would stop noticing the moment
 * someone wrote a helper that spelled it.
 */
describe('every bind:this target in Editor.svelte is $state', () => {
	// THE MUTATION: `let containerEl: HTMLDivElement | undefined;` (dropping the
	// `$state`) fails the `containerEl` row.
	//
	// A `bind:this` assignment is NOT a Svelte signal write, so on a plain `let`
	// the compiler emits `non_reactive_update` and any `$effect` that READS one of
	// these has no dependency on it — it runs once on mount and never again.
	// `Editor.svelte` has an effect that measures the scroll container and wires
	// `scroll` + `observeSize` against it, keyed on `ready`; if the container were
	// ever made conditional the effect would never re-arm, the listeners would
	// point at a detached node, and `observeSize`'s `extraTargets` — the argument
	// the surrounding comment calls "load-bearing" — would register zero.
	//
	// It is currently correct by ACCIDENT: the two divs are unconditional, so the
	// bindings never change. `toolbarEl` has always been `$state`, so the three
	// element bindings in this component use one model rather than two; the fence
	// is what keeps it that way, because the accidental correctness is invisible
	// and the regression would be too.
	//
	// A SHAPE fence because the failure is a compiler warning the module
	// deliberately suppresses elsewhere (`SlashCommandList.svelte:47` for the one
	// site where it is safe), and "no warning appeared" is not something a
	// behavioural test can read.
	const src = readFileSync(join(__dirname, 'Editor.svelte'), 'utf8');

	for (const name of ['wrapEl', 'containerEl', 'toolbarEl']) {
		it(`${name} is reactive`, () => {
			const decl = new RegExp(`\\blet\\s+${name}\\b[^;]*;`).exec(src);
			expect(decl, `${name} is declared`).toBeTruthy();
			expect(decl![0], `${name} must be $state`).toMatch(/\$state/);
		});
	}
});

describe('no relative import escapes the module', () => {
	const ROOT = resolve(process.cwd(), 'src/lib/editor');

	it('finds no specifier resolving outside src/lib/editor', () => {
		const escapes: string[] = [];
		for (const { rel, source } of walkModule(['.ts', '.svelte'], { includeServer: true })) {
			for (const { spec } of relativeSpecifiers(source)) {
				const abs = resolve(dirname(join(ROOT, rel)), spec);
				if (!abs.startsWith(ROOT)) escapes.push(`${rel} -> '${spec}'`);
			}
		}
		// …and the tests, which `walkModule` skips by design.
		for (const file of readdirSync(ROOT, { recursive: true })) {
			const rel = String(file);
			if (!rel.endsWith('.test.ts')) continue;
			// This file skips ITSELF, and that is not a hole: the reader test below
			// has to name `'../../server/db'` and `import(`../../server/db`)` as
			// string literals to prove the reader sees them, and a reader that
			// cannot tell a string literal from a use is a reader that cannot
			// police anything — the same reason `fence-blank.ts` exists. Every other
			// test file is still walked, and this one is walked by every OTHER fence.
			if (rel === 'surface.test.ts') continue;
			const source = readFileSync(join(ROOT, rel), 'utf8');
			for (const { spec } of relativeSpecifiers(source)) {
				const abs = resolve(dirname(join(ROOT, rel)), spec);
				if (!abs.startsWith(ROOT)) escapes.push(`${rel} -> '${spec}'`);
			}
		}
		expect(escapes).toEqual([]);
	});

	it('resolves every relative specifier it reads', () => {
		// A specifier that does not resolve is a typo, and it would make the fence
		// above pass for the wrong reason if the path happened to stay inside the
		// tree. This is what makes the escape check's `[]` mean "inside" rather
		// than "unreadable".
		const missing: string[] = [];
		for (const { rel, source } of walkModule(['.ts', '.svelte'], { includeServer: true })) {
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

	it('reads the escaping forms, not just the static one', () => {
		// The instrument, on the exact inputs the shape of the gap requires: a
		// dynamic import with a template-literal specifier (the form that also
		// dodges `no-restricted-imports` entirely) and a `vi.mock` specifier,
		// which is not an import statement at all.
		const src = [
			"import { db } from '$lib/server/db';",
			"import { x } from '../../server/db';",
			'import styles from "./x.css";',
			"const m = await import('$lib/server/db');",
			'const n = await import(`../../server/db`);',
			"vi.mock('../../server/db', () => ({}));"
		].join('\n');
		const specs = [...relativeSpecifiers(src)].map((r) => r.spec);
		expect(specs).toContain('../../server/db');
		expect(specs).toContain('./x.css');
		expect(specs).not.toContain('$lib/server/db'); // the alias rule's job, not this one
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
 * is not WebLARS. Two of them were live. `extensions.ts` named two tiptap
 * extensions `weblarsEditorKeymap` / `weblarsTaskListKeymap`, which is worse than a
 * comment because an extension `name` is part of the PUBLIC surface — it shows up in
 * a host's `editor.extensions` array and is not configurable, so unlike
 * `DEFAULT_WEBLARS_UPLOAD_URL` there was no way to override it. And
 * `link-url.ts`'s docstring used `weblars.com` as its bare-domain example.
 *
 * `DEFAULT_WEBLARS_UPLOAD_URL` is deliberately NOT this rule: it is a WebLARS
 * default the editor ignores unless a host passes `uploadUrl`, and `constants.ts`
 * already argues that distinction at length. This fence is about names that reach
 * the host unasked.
 *
 * Derived from a NAMESPACE list rather than a single string, because the honest
 * version of "does not name the host app" outlives any one spelling of the app —
 * but the list is short and each entry names the leak it exists for, which is the
 * difference between an exemption list and a blacklist nobody updates.
 */
describe('no host application name reaches the client tree', () => {
	// Each entry with the thing it was added for. `Server`-side files are excluded
	// by `includeServer: false`, which is right for a different reason: the Word
	// importer legitimately knows about WebLARS' uploads directory.
	const HOST_NAMES = ['weblars'];
	/**
	 * Comments out, in BOTH grammars. `blankSourceComments` handles a `.ts`
	 * file's `//` and `/* *\/`; a `.svelte` file's markup comments are `<!-- -->`
	 * and are not JS, so a fence that used only the former read `Editor.svelte`'s
	 * own prose about "WebLARS passes 112 on edit pages" as a leak. A comment that
	 * NAMES a banned construct is not a use of it — which is the same reason
	 * `fence-blank.ts` exists, and the reason this needs the second grammar rather
	 * than a narrower rule.
	 */
	const withoutComments = (source: string) =>
		blankSourceComments(source).replace(/<!--[\s\S]*?-->/g, (b) => b.replace(/[^\n]/g, ' '));

	it('finds no host name outside the documented default', () => {
		const offenders: string[] = [];
		for (const { rel, source } of walkModule(['.ts', '.svelte'], { includeServer: false })) {
			for (const raw of withoutComments(source).split('\n')) {
				const line = raw.trim();
				const at = raw.search(new RegExp(HOST_NAMES.join('|'), 'i'));
				if (at === -1) continue;
				// The one documented exception, matched on the DECLARATION and the
				// BARREL RE-EXPORT rather than on the word — so renaming the constant
				// closes the exemption instead of silently widening the fence, and a
				// third mention elsewhere is still reported.
				//
				// The test is against the whole line, not the slice from the match: the
				// match starts mid-identifier (inside `DEFAULT_WEBLARS_UPLOAD_URL`,
				// at `WEBLARS`), so a slice-based test can never see the name it is
				// exempting. That is the same class of defect as the fences that
				// matched a line containing a seam rather than the seam's own argument.
				if (/^(?:export const )?DEFAULT_WEBLARS_UPLOAD_URL\b/.test(line)) continue;
				offenders.push(`${rel}  ${line}`);
			}
		}
		expect(offenders).toEqual([]);
	});

	it('does not let the exception grow silently', () => {
		// The fence above would pass just as happily if the default were removed
		// AND a second leak opened, so the exception is pinned to its own shape:
		// exactly one `DEFAULT_WEBLARS_UPLOAD_URL` declaration, in `constants.ts`,
		// and every other mention of it is the barrel re-export.
		const declarations = walkModule(['.ts', '.svelte'], { includeServer: false }).filter((f) =>
			/export const DEFAULT_WEBLARS_UPLOAD_URL\b/.test(f.source)
		);
		expect(declarations.map((d) => d.rel)).toEqual(['constants.ts']);
		const mentioned = walkModule(['.ts', '.svelte'], { includeServer: false }).filter((f) =>
			withoutComments(f.source).includes('DEFAULT_WEBLARS_UPLOAD_URL')
		);
		expect(mentioned.map((m) => m.rel).sort()).toEqual(['constants.ts', 'index.ts']);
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
 * `Editor.svelte#focusEditorSurface` did not. It reached around the seam for
 * `containerEl.querySelector('.tiptap').focus()`, which takes the BROWSER
 * default for scrolling, so every upload-row dismiss (retry / cancel / dismiss)
 * on a long article jumped the page to the caret. The other two reclaims were
 * already correct, so this was the third spelling of one seam.
 *
 * A source fence rather than a behavioural test, and the reason is specific:
 * the reclaim is reachable only from the upload row's handlers, which render
 * only while an upload status exists. Asserting on `focusEditor` directly would
 * pass whether or not the COMPONENT calls it — it would not have caught this.
 * What the bug was is a call site using the wrong seam, so the instrument has to
 * read the call site.
 */
describe('the focus reclaim uses the module seam, not a raw DOM focus', () => {
	/** `Editor.svelte`'s reclaim, as code with comments and markup stripped. */
	function editorScript(): string {
		const file = walkModule(['.svelte'], { includeServer: false }).find(
			(f) => f.rel === 'Editor.svelte'
		);
		expect(file, 'Editor.svelte is walked').toBeTruthy();
		const body = /<script[^>]*>([\s\S]*?)<\/script>/.exec(file!.source)?.[1] ?? '';
		return blankSourceComments(body).replace(/<!--[\s\S]*?-->/g, (b) => b.replace(/[^\n]/g, ' '));
	}

	/** One client `.svelte` file's `<script>`, comments and markup stripped. */
	function fileSource(rel: string): string {
		const file = walkModule(['.svelte'], { includeServer: false }).find((f) => f.rel === rel);
		expect(file, `${rel} is walked`).toBeTruthy();
		const body = /<script[^>]*>([\s\S]*?)<\/script>/.exec(file!.source)?.[1] ?? '';
		return blankSourceComments(body).replace(/<!--[\s\S]*?-->/g, (b) => b.replace(/[^\n]/g, ' '));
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
			const start = code.indexOf('$effect(', from);
			if (start === -1) return '';
			from = start + 1;
			const open = code.indexOf('{', start);
			if (open === -1) return '';
			let depth = 0;
			for (let i = open; i < code.length; i++) {
				if (code[i] === '{') depth++;
				else if (code[i] === '}' && --depth === 0) {
					const body = code.slice(open + 1, i);
					if (body.includes(needle)) return body;
					break;
				}
			}
		}
	}

	it('Editor.svelte has no raw .focus() call in its script', () => {
		const offenders: string[] = [];
		for (const [i, raw] of editorScript().split('\n').entries()) {
			// A bare DOM focus: `x.focus()`, `x?.focus()`, `(x ?? y).focus()`.
			// `focusEditor(...)` and `focusPanelOnOpen(...)` are seams, not DOM.
			if (/\.\s*focus\s*\(\s*\)/.test(raw)) offenders.push(`Editor.svelte:${i + 1}: ${raw.trim()}`);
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
		// claim is about the TEARDOWN, and that condition has since gained a second
		// clause (an open bubble whose band resolved to no buttons) — so a fence
		// anchored on the literal `if (!handlesEnabled()) {` was a fence about a
		// spelling rather than about the discipline, which is the thing it exists
		// to catch, and it failed on a correct edit.
		//
		// The verb is `clearHandles`, not `dropHandles`: the audit found this arm
		// and `onPointerMove`'s disabled branch were the two pointer-teardown arms
		// bypassing the `handleFocused` guard, so they could unmount a handle
		// button that was holding focus. The DISCIPLINE this fence exists for is
		// unchanged by that — `clearHandles` reads state and calls `dropHandles`,
		// so it still must not be tracked — which is why the assertion names the
		// verb actually called rather than a shape either edit could satisfy.
		const body = effectBodyMentioning(fileSource('components/TableHandles.svelte'), 'clearHandles');
		expect(body, 'the teardown lives in an $effect').not.toBe('');
		expect(body).toContain('untrack(clearHandles)');
		// Every remaining mention, after the untracked call is removed, must be
		// gone: a bare `clearHandles();` or `dropHandles();` anywhere in the effect
		// is the defect.
		const stripped = body.replace(/\buntrack\(\s*clearHandles\s*\)/g, '');
		expect(stripped).not.toContain('clearHandles');
		expect(stripped).not.toContain('dropHandles');
	});

	it("TableHandles' effect closes an open bubble whose band has no buttons", () => {
		// The same dangling `aria-expanded` reached the other way round: the click
		// guard (`onHandleClick`) refuses a band that resolves to no buttons, but a
		// host that SWAPS the `menus` prop under an already-open bubble unmounts it
		// through the template gate while `openHandle` stays set. Behaviourally that
		// needs a live prop swap, which `mount()` cannot express in a plain test
		// file (`menus` is a host prop read as a value, so mutating its fields is
		// invisible to a `$derived` — which is itself the answer to "why not test
		// it here"), so this is a SHAPE fence and says so: it asserts the guard
		// exists, which is what a behavioural test would have exercised.
		const body = effectBodyMentioning(fileSource('components/TableHandles.svelte'), 'clearHandles');
		expect(body, 'the teardown lives in an $effect').not.toBe('');
		expect(body).toMatch(/openHandle\s*&&\s*!\s*bubbleButtons/);
	});

	it('Editor.svelte reclaims through focusEditor', () => {
		// The positive half, so the fence above cannot be satisfied by deleting
		// the reclaim instead of routing it.
		expect(editorScript()).toMatch(/focusEditor\(\s*instance\?\.editor/);
	});

	it('every mount-read prop in Editor.svelte is dev-warned', () => {
		// DERIVED from the snapshot's own keys, which is the point: the pair
		// `ariaLabel`/`ariaLabelledby` is read once when `buildEditorOptions` writes
		// `editorProps.attributes`, and it sat in neither the snapshot nor the
		// warning effect — so a host resolving a label from async data got a
		// surface still announcing the `'Rich text editor'` fallback with nothing
		// anywhere saying so. A fence enumerating the four names would have been
		// satisfied by the version that was missing two; reading the keys off the
		// declaration cannot be.
		//
		// So the rule it states is the one the module actually holds: a prop the
		// shell reads ONCE is snapshotted, and a snapshotted prop is dev-warned.
		const code = editorScript();
		const snapshot = /const\s+mountSnapshot\s*=\s*\{([\s\S]*?)\n\t\};/.exec(code)?.[1];
		expect(snapshot, 'Editor.svelte has a mount snapshot').toBeTruthy();
		const keys = [...snapshot!.matchAll(/^\s*([A-Za-z]\w*)\s*:/gm)].map((m) => m[1]!);
		expect(keys.length, 'the snapshot names its props').toBeGreaterThan(0);
		// The prop name is what the WARNING has to name, so a renamed snapshot key
		// that no warning reads is the defect.
		for (const key of keys) {
			expect(code, `${key} is dev-warned when it changes after mount`).toContain(
				`warned.${key} = true`
			);
		}
		// …and the two halves are compared as EQUAL, so an `!==` that can never be
		// true (a snapshot read eagerly from the same prop the effect reads) is
		// caught: that is the shape a "warned" flag nobody reads looks like.
		for (const key of keys) {
			expect(code, `${key} is compared against its snapshot`).toMatch(
				new RegExp(`!==\\s*mountSnapshot\\.${key}\\b`)
			);
		}
	});
});

/**
 * A reactive collection is a per-site decision, not a module-wide rule — but each
 * site has to be a DECISION, and the two this fence names are the ones where the
 * answer is "no", for the same documented reason.
 */
describe('scratch state uses a plain collection, with the disable that says so', () => {
	it('the slash palette’s catalog cache is a plain Map', () => {
		// A `SvelteMap` here was justified by "the lint rule is about the type, not
		// the intent" — which is the reasoning `state/panel.svelte.ts` (on
		// `triggerEls`) and `state/toolbar.svelte.ts` (on `activeAligns`) give for
		// the OPPOSITE answer, and both of those took a plain `Map` plus an
		// explicit `eslint-disable`. This cache is read from `items()` inside the
		// suggestion plugin's update on the palette's PER-KEYSTROKE path, so the
		// reactive version built a source per catalog row for nothing — and its
		// writes go through Svelte's rune-aware `set()`, which throws
		// `state_unsafe_mutation` inside an active reaction
		// (`table-handle-actions.svelte.ts` is the site that learned that).
		//
		// Narrow on purpose: `state/upload.svelte.ts`'s lease map IS read by a
		// `$derived` and is correctly a `SvelteMap`, so "no reactive collections"
		// would be the wrong fence. This asserts the one site's answer.
		const file = walkModule(['.ts'], { includeServer: false }).find(
			(f) => f.rel === 'slash-command.svelte.ts'
		);
		expect(file, 'slash-command.svelte.ts is walked').toBeTruthy();
		expect(file!.source, 'it imports no reactive collection').not.toContain(
			"from 'svelte/reactivity'"
		);
		expect(file!.source, 'and the disable that documents the decision').toContain(
			'// eslint-disable-next-line svelte/prefer-svelte-reactivity'
		);
	});

	it('the neutral shortcut label is spelled in exactly one module', () => {
		// `Toolbar`'s `memoShortcut` answered "what does a label look like before the
		// platform is known" with a local `'Ctrl+' + keys.join('+')` — which
		// `kbShortcut`'s default formatter already answers, and which sat BEFORE the
		// call, so it also overrode the `formatter` seam `kbShortcut` documents for
		// the whole pre-mount window. One question, two answers, and the copy was
		// the one that ran first.
		//
		// Derived by scanning the module rather than listing the sites: a fence that
		// enumerates cannot see the fourth, which is exactly how the copy arrived.
		const offenders: string[] = [];
		for (const { rel, source } of walkModule(['.ts', '.svelte'], { includeServer: false })) {
			if (rel === 'state/toolbar.svelte.ts') continue;
			const code = blankSourceComments(source).replace(/<!--[\s\S]*?-->/g, (b) =>
				b.replace(/[^\n]/g, ' ')
			);
			if (code.includes("'Ctrl+'")) offenders.push(rel);
		}
		expect(offenders).toEqual([]);
		// …and the home still spells it, twice on one ternary.
		const home = walkModule(['.ts'], { includeServer: false }).find(
			(f) => f.rel === 'state/toolbar.svelte.ts'
		);
		expect(home, 'state/toolbar.svelte.ts is walked').toBeTruthy();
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
describe('every teardown-owning store in state/ refuses work after destroy()', () => {
	/** A store that exposes `destroy()` and has to refuse behind it. */
	function storeRequiresLatch(rel: string, { withLatch }: { withLatch: boolean }) {
		const file = walkModule(['.ts'], { includeServer: false }).find((f) => f.rel === rel);
		expect(file, `${rel} is walked`).toBeTruthy();
		const body = blankSourceComments(file!.source);
		expect(body, `${rel} exposes a destroy()`).toMatch(/\bdestroy\s*\(\s*\)\s*\{/);
		if (withLatch) {
			// The MECHANISM, and it is the SHARED one rather than a bare
			// `let destroyed`: nine stores re-declared the same three statements
			// and the copies had already diverged in three ways that mattered —
			// idempotence (`hover.ts` cleared timers `destroy()` then cleared
			// again), presence (`find.svelte.ts` had no boolean, using its epoch
			// instead, so the rule was invisible at the declaration), and
			// `table-grid.svelte.ts`, which had a `destroy()` and no latch at all
			// while `insertTableFromGrid` still reached the editor afterwards.
			//
			// A store with no latch at all cannot satisfy this by adding an
			// `if (destroyed) return` to the one member that happens to be
			// exercised, which is what a per-site fence would have checked.
			expect(body, `${rel} uses the shared latch`).toMatch(/const\s+latch\s*=\s*createLatch\(\);/);
			expect(body, `${rel} has no re-declared local latch`).not.toMatch(
				/\blet\s+destroyed\s*=\s*(?:false|true)/
			);
			// …and destroy() is what CLOSES it, which is the half a reader
			// spot-checks a declaration for and a caller never sees.
			const destroyBody = /destroy\s*\(\s*\)\s*\{([\s\S]*?)\n\t{1,2}\}/.exec(body)?.[1] ?? '';
			expect(destroyBody, `${rel}'s destroy() closes the latch`).toMatch(/\blatch\.close\(\)/);
		}
	}

	/**
	 * `table-grid` and `shell` are the two that were MISSING one, and both are
	 * fixed. `shell` is exempt from the latch half and not from the rest: it is
	 * a fan-out over six child stores that each latch themselves, so its own
	 * flag would be a second mechanism guarding the same teardown, and the
	 * parity argument that puts a latch in the other nine does not apply to a
	 * store that holds nothing of its own.
	 */
	it('table-grid latches, and shell delegates to children that do', () => {
		storeRequiresLatch('state/table-grid.svelte.ts', { withLatch: true });

		const shell = walkModule(['.ts'], { includeServer: false }).find(
			(f) => f.rel === 'state/shell.svelte.ts'
		);
		const shellBody = blankSourceComments(shell!.source);
		// It has no field of its own to release, so what it must do is call the
		// children's own teardown verbs — all six, by name.
		for (const child of ['tableGrid', 'toolbar', 'bubble', 'tooltip', 'find', 'panel']) {
			expect(shellBody, `shell.destroy() disposes ${child}`).toMatch(
				new RegExp(`${child}\\.destroy\\(\\)`)
			);
		}
	});

	it('table-grid guards EVERY exported writer, not most of them', () => {
		// The fence above proves the latch EXISTS and that `destroy()` closes it.
		// It does not prove any individual member consults it, and one did not:
		// `clearHover` was the only exported writer in the file with no guard,
		// while `setHover`, the public `tableHover` setter and
		// `insertTableFromGrid` all had one.
		//
		// A SHAPE fence, and it has to be — the write is only ever `null`, and
		// `$state.raw` compares with `===`, so re-assigning `null` over `null`
		// invalidates nothing. There is no observable consequence to test; this is
		// the module's own rule ("a rule with no observable consequence needs a
		// fence on its SHAPE, or it should not be claimed"). The value of the
		// guard is that the family's invariant is uniform, so a future
		// `clearHover` that gains a second field is guarded by construction rather
		// than by a reader noticing the one member that was missing.
		//
		// The ordering constraint is the other half and the reason this is not a
		// per-site `expect`: `destroy()` calls `clearHover()` BEFORE
		// `latch.close()`, so its own release must still run. The guard inside
		// `clearHover` is what makes that ordering load-bearing, and asserting
		// both together is what stops someone "fixing" it the other way round.
		const file = walkModule(['.ts'], { includeServer: false }).find(
			(f) => f.rel === 'state/table-grid.svelte.ts'
		);
		const body = blankSourceComments(file!.source);

		// Every function whose body ASSIGNS `tableHover` must consult the latch
		// first. Read per function body rather than as a whole-file count, so one
		// guarded member cannot cover an unguarded neighbour — which is exactly
		// how `clearHover` survived next to a guarded `setHover`.
		//
		// The two members are `setHover` and `clearHover`; `insertTableFromGrid`
		// is not one because it releases through `clearHover` rather than
		// assigning, and it guards itself on its own account (it is the only
		// editor-MUTATING call in the state layer).
		const writers = [...body.matchAll(/function\s+(\w+)\s*\([^)]*\)\s*\{([\s\S]*?)\n\t\}/g)]
			.filter(([, , fnBody]) => /\btableHover\s*=/.test(fnBody ?? ''))
			.map(([, name, fnBody]) => ({ name: name as string, fnBody: fnBody as string }));
		expect(writers.map((w) => w.name).sort(), 'the writers of tableHover').toEqual([
			'clearHover',
			'setHover'
		]);
		for (const { name, fnBody } of writers) {
			expect(fnBody, `${name} consults the latch`).toMatch(/latch\.guard\(\)/);
		}

		// The public setter is a writer too, and it is not a `function`. It now
		// DELEGATES to `setHover`/`clearHover` rather than assigning directly,
		// because the equality compare is part of the VALUE rather than of the
		// writer — `$state.raw` compares with `===`, so an equal-valued
		// assignment through the setter still invalidated every one of the grid's
		// 100 cells. Asserting the delegation is what keeps the compare from
		// drifting out of the setter a second time; the latch is then inherited
		// from both callees rather than spelled a fourth time.
		expect(body, 'the tableHover setter delegates rather than assigning').toMatch(
			/set\s+tableHover\s*\([^)]*\)\s*\{[^}]*clearHover\(\)[^}]*setHover\(/
		);
		expect(body, 'and never assigns the raw field directly from the setter').not.toMatch(
			/set\s+tableHover\s*\([^)]*\)\s*\{\s*if\s*\(!latch\.guard\(\)\)\s*return;\s*tableHover\s*=/
		);

		// …and `destroy()` releases through `clearHover` while still live.
		const destroyBody = /destroy\s*\(\s*\)\s*\{([\s\S]*?)\n\t{1,2}\}/.exec(body)?.[1] ?? '';
		expect(destroyBody, 'destroy() releases via clearHover').toMatch(/\bclearHover\(\)/);
		expect(
			destroyBody.indexOf('clearHover()'),
			'clearHover runs before latch.close(), or destroy() releases nothing'
		).toBeLessThan(destroyBody.indexOf('latch.close()'));
	});

	it('context-menu guards EVERY public accessor, not the bindable ones', () => {
		// `editor-shell.md` states the rule flatly — "every public accessor latches,
		// including the bindable ones" — and `context-menu.svelte.ts` had exactly
		// that shape for HALF the class: the four `bind:this` setters consulted the
		// latch, and `contextLinkOpen`, `contextLinkUrl`, `contextLinkText`,
		// `contextImageAltOpen`, `contextImageAlt`, `bubbleFocused`,
		// `blockSelectionMenu`, `clearSelectionBlock` and `adoptLinkMirror` did
		// not. The omission was invisible precisely BECAUSE its siblings refused —
		// which is the only reason a reader could notice it at all.
		//
		// A SHAPE fence, for the reason the `table-grid` one above is: the writes
		// are `$state` values already sitting at their post-teardown values, so
		// re-assigning them invalidates nothing observable. The value is that the
		// family's invariant is UNIFORM, so the next accessor added is guarded by
		// construction rather than by a reader noticing the member that was missed.
		//
		// The set is DERIVED from the accessors themselves, never enumerated (§21):
		// an enumeration is satisfied by the members that happen to be on it today,
		// which is how this defect survived next to four correct neighbours.
		const file = walkModule(['.ts'], { includeServer: false }).find(
			(f) => f.rel === 'state/context-menu.svelte.ts'
		);
		const body = blankSourceComments(file!.source);

		const setters = [
			...body.matchAll(/\n\t\tset\s+(\w+)\s*\([^)]*\)\s*\{([\s\S]*?)\n\t\t\},/g)
		].map(([, name, fnBody]) => ({ name: name as string, fnBody: fnBody as string }));
		expect(setters.length, 'the setter accessors this fence reads').toBeGreaterThan(4);
		for (const { name, fnBody } of setters) {
			expect(fnBody, `set ${name} consults the latch`).toMatch(/latch\.guard\(\)/);
		}

		// The three public WRITERS, which are not setters. Same claim, same shape:
		// each is driven from outside the store (`mount-editor.ts`'s selection
		// listener, and a rewiring host through the `internals` seam) and both
		// outlive it.
		for (const name of ['blockSelectionMenu', 'clearSelectionBlock']) {
			const fnBody = new RegExp(
				`\\n\\t\\t${name}\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\n\\t\\t\\},`
			).exec(body)?.[1];
			expect(fnBody, `${name} is a writer this fence reads`).toBeDefined();
			expect(fnBody, `${name} consults the latch`).toMatch(/latch\.guard\(\)/);
		}
		// `adoptLinkMirror` is exposed as an arrow delegating to the file-local
		// function, so its guard has to be IN the delegate — asserting the local
		// one's absence would pass on a delegate that calls it unguarded.
		const delegate = /\n\t\tadoptLinkMirror:\s*\([^)]*\)\s*=>\s*\{([\s\S]*?)\n\t\t\},/.exec(
			body
		)?.[1];
		expect(delegate, 'the adoptLinkMirror delegate this fence reads').toBeDefined();
		expect(delegate, 'the adoptLinkMirror delegate consults the latch').toMatch(/latch\.guard\(\)/);

		// …and `destroy()` closes the latch, LAST, after the funnel's own final
		// write — asserted here because this fence is what makes the guards
		// load-bearing, and a reader who "tidied" the ordering would strand
		// `contextMenu` and the anchor node the call exists to release.
		const destroyBody = /destroy\s*\(\s*\)\s*\{([\s\S]*?)\n\t{1,2}\}/.exec(body)?.[1] ?? '';
		expect(destroyBody, 'destroy() closes the latch').toMatch(/latch\.close\(\)/);
		expect(
			destroyBody.indexOf('latch.close()'),
			'latch.close() runs last, or destroy() strands the funnel writes'
		).toBeGreaterThan(destroyBody.indexOf('setMenu(null)'));
	});

	/**
	 * The shared action ladder reports through the one DEV-gated seam.
	 *
	 * `settleActionResult` is what every dispatch surface delegates to — the
	 * bubble's store does so deliberately, "shared string and all, so both
	 * dispatch surfaces and both timings report in one dialect" — and all five of
	 * its call sites wrote `console.error` directly. Meanwhile
	 * `state/context-menu.svelte.ts#runMenuAction` routes its own SYNCHRONOUS
	 * catch through `reportDegradation`. So one fault was DEV-only on one path
	 * and always-on on the other, and `defer.ts`'s header names the production
	 * cost: "a host handler that throws used to emit one unguarded `console.error`
	 * per keystroke in production … that is not diagnostics but noise that trains
	 * every reader to ignore the console".
	 *
	 * **Scoped to this function deliberately.** A blanket "no `console` in a
	 * `catch`" fence was written first and found seventeen hits across
	 * `menu-dom.ts`, `mount-editor.ts`, `upload.ts` and `server/word/export.ts` —
	 * every one of which is either already `import.meta.env.DEV`-gated, or a
	 * server-side report, or a fault the module's policy explicitly says earns a
	 * log ("DEGRADES-SILENTLY-AND-FOREVER … only the second earns a log"). That
	 * is §12 exactly: a reader that fires on correct code is grounds for
	 * distrusting the next one, and §13 — the thing a fence names is usually the
	 * thing a later correct edit changes. The module's real rule is a judgement
	 * per site, and a mechanical fence cannot make that judgement, so it must not
	 * pretend to. This one names the construct that actually had the defect.
	 *
	 * The composed string is pinned behaviourally in `actions.test.ts`, which
	 * asserts `Editor: ` + `contextActionFailedMessage(id)` rather than the bare
	 * builder — so dropping either half fails there.
	 */
	it('settleActionResult never logs a fault directly', () => {
		const file = walkModule(['.ts'], { includeServer: false }).find((f) => f.rel === 'actions.ts');
		const body = blankSourceComments(file!.source);
		const fn = /export function settleActionResult\([\s\S]*?\n\}/.exec(body)?.[0];
		expect(fn, 'the shared ladder this fence reads').toBeDefined();
		// Every report inside it goes through the seam — three arms: the `onOk`
		// wrap, the uninspectable-value guard, and the rejection handler. There
		// was a FOURTH, a trailing `.catch` on the `.then` chain, justified in the
		// docstring as "not redundant with the rejection arm" — which is backwards:
		// `finish` wraps `onOk`, so it cannot throw, and the arm was unreachable.
		// Had it ever fired it would have logged the same fault a second time with
		// the same string, inside the module's one reporting seam. The count is the
		// fence; the mutation that breaks it is re-adding that arm.
		expect(fn!.match(/reportDegradation\(/g) ?? [], 'reports through the seam').toHaveLength(3);
		// …and not one through a bare console call.
		expect(fn, 'no direct console call in the ladder').not.toMatch(/\bconsole\.\w+\(/);
		// The unreachable arm itself, so a "helpful" restore of it fails here.
		expect(fn, 'no trailing catch on the settled chain').not.toMatch(/\)\s*\.catch\(/);
	});

	it('the fault-message builder carries no prefix, because the seam adds it', () => {
		// The other half of the same change, and the half a rename would undo: the
		// prefix is `reportDegradation`'s contract. The builder used to supply it,
		// because every caller wrote `console.error` itself.
		const file = walkModule(['.ts'], { includeServer: false }).find(
			(f) => f.rel === 'editor-menus.ts'
		);
		const body = blankSourceComments(file!.source);
		const fn =
			/export function contextActionFailedMessage\([^)]*\)[^{]*\{\s*\n?\s*return ([^;]+);/.exec(
				body
			)?.[1];
		expect(fn, 'the message builder this fence reads').toBeDefined();
		expect(fn, 'the seam owns the Editor: prefix, not the message').not.toMatch(/Editor:/);
	});

	it('the stores that hold their own resources all use the one latch', () => {
		for (const rel of [
			'state/context-menu.svelte.ts',
			'state/toolbar.svelte.ts',
			'state/upload.svelte.ts',
			'state/tooltip.svelte.ts',
			'state/panel.svelte.ts',
			'state/copy-flash.svelte.ts',
			'state/hover.ts',
			// Was MISSING from this list while the latch's own docstring named
			// find as one of the three defects it was introduced for — the list
			// asserted "these seven are clean" and said nothing about the eight
			// others, which is §7's fence-cannot-see-an-omission.
			//
			// The defect it let through: `find.svelte.ts` used `openEpoch` in the
			// latch's place, which guards ONE continuation (`afterOpened`) rather
			// than the entry points. Every exported handler still ran after
			// `destroy()` and still reached the editor through `findCommands()`.
			// Invisible in-repo only because `Editor.svelte` happens to tear the
			// instance down before the shell; a rewiring host using the
			// `internals` seam owns the instance and gets a live find store.
			'state/find.svelte.ts'
		]) {
			storeRequiresLatch(rel, { withLatch: true });
		}
	});
});

/**
 * The two epoch guards — the supersede ticket for the shared link form and for
 * the find bar — both REFUSE their pending continuation at teardown, by bumping
 * the counter rather than by depending on a flag some other function clears.
 *
 * Also a SHAPE fence, and the honest reason is the one `find.svelte.ts`'s own
 * comment gives: bumping the epoch in `destroy()` has NO observable consequence
 * today, because `destroy()` also clears `contextLinkOpen` through
 * `setMenu(null)` → `closeSubordinateForms()`, and the continuation's
 * `if (!contextLinkOpen)` check catches it. A behavioural test is green with or
 * without the bump — verified by mutation.
 *
 * So the bump is a decoupling, not a fix: it removes a dependency of "this form
 * may not focus itself after teardown" on the field list of a function that has
 * nothing to do with focus. That is only worth having if it is pinned, because
 * the next edit to `closeSubordinateForms` is exactly when it would silently stop
 * mattering and nobody would notice it was gone.
 */
describe('FormShell hands both rows the same Escape handler', () => {
	/**
	 * BOTH comment syntaxes. `blankSourceComments` handles JS comments, but a
	 * `.svelte` file's prose is mostly in HTML comments — and one of them quotes
	 * the very expression this fence bans, because explaining WHY a form stopped
	 * building the handler is worth a paragraph. A reader that counted prose would
	 * report the fix as the offence, so the instrument has to read the construct:
	 * prose about a construct is not the construct.
	 */
	const code = (source: string) =>
		blankSourceComments(source).replace(/<!--[\s\S]*?-->/g, (b) => b.replace(/[^\n]/g, ' '));

	/**
	 * `escapeToClose` is the handler every form's controls bind, and its
	 * `stopPropagation` half is the whole point: Escape inside a field must not
	 * ALSO reach `PanelShell`'s panel keydown and close the panel behind the form.
	 *
	 * The shell built it for its own action row, and both field-owning forms
	 * rebuilt it for their inputs — `ImageForm` inline, `LinkForm` as a local
	 * `closeOnEscape`. So the rule had two implementations and three call sites,
	 * and a form that dropped the `stopPropagation` would close its dialog AND the
	 * panel with one keypress, with nothing failing.
	 *
	 * The instrument is the SHAPE — `escapeToClose` has one caller — because the
	 * behavioural half is already covered by each form's own Escape test, and a
	 * fourth caller rebuilding it is a regression no behavioural test would see:
	 * the form it was added to would still work.
	 */
	it('has exactly one construction site, and hands it to both snippets', () => {
		const files = walkModule(['.ts', '.svelte'], { includeServer: false });
		const callers: string[] = [];
		for (const { rel, source } of files) {
			// `internals.ts` re-exports it for a rewiring host, and `panel-focus.ts`
			// defines it; neither constructs one.
			if (rel === 'internals.ts' || rel === 'panel-focus.ts') continue;
			if (/escapeToClose\s*\(/.test(code(source))) callers.push(rel);
		}
		expect(callers, 'only the shell builds an Escape handler').toEqual([
			'components/FormShell.svelte'
		]);

		const shell = walkModule(['.svelte'], { includeServer: false }).find(
			(f) => f.rel === 'components/FormShell.svelte'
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
		for (const { rel, source } of walkModule(['.svelte'], { includeServer: false })) {
			const src = code(source);
			if (!/<FormShell\b/.test(src)) continue;
			expect(src, `${rel} binds the field row's Escape handler`).toMatch(
				/\{#snippet\s+children\(onEscape\)/
			);
		}
	});
});

describe('an epoch guard is bumped on teardown, not left to a flag someone else clears', () => {
	function destroyBodyOf(rel: string): string {
		const file = walkModule(['.ts'], { includeServer: false }).find((f) => f.rel === rel);
		expect(file, `${rel} is walked`).toBeTruthy();
		return blankSourceComments(file!.source);
	}

	it("find's destroy() bumps openEpoch", () => {
		const body = destroyBodyOf('state/find.svelte.ts');
		expect(body).toMatch(/\bopenEpoch\+\+\s*;/);
	});

	it("the link form's destroy() bumps linkFormEpoch", () => {
		const body = destroyBodyOf('state/context-menu.svelte.ts');
		expect(body).toMatch(/\blinkFormEpoch\+\+\s*;/);
		// The POSITIVE half, so the fence above cannot be satisfied by an
		// increment somewhere unrelated in the file — `destroy()` is the only
		// place that may take one, and `openLinkForm` is the only other writer.
		// Both SPELLINGS count: `++linkFormEpoch` (a ticket taken) and
		// `linkFormEpoch++` (an invalidation), because a reader checking one
		// form would miss the other, which is the composed-selector mistake
		// `panel.svelte.ts`'s header records.
		const writes = [...body.matchAll(/(?:\+\+linkFormEpoch\b|\blinkFormEpoch\+\+)/g)];
		expect(writes, 'linkFormEpoch is written in exactly two places').toHaveLength(2);
		expect(body, 'one bump is in openLinkForm, one in destroy').toMatch(
			/const epoch = \+\+linkFormEpoch;[\s\S]*destroy\s*\(\s*\)\s*\{[\s\S]*?linkFormEpoch\+\+;/
		);
	});
});
