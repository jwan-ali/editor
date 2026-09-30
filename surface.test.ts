/**
 * @vitest-environment jsdom
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { moduleSources as walkModule } from './fence-blank';
import * as publicSurface from './index';
import * as internals from './internals';
// The type-only re-exports, imported so this file COMPILES against them. The
// import is the pin: a name dropped or renamed in `internals.ts` fails
// `pnpm check` here, which the runtime key-set test below cannot do because
// `export type` produces no runtime key. `PinnedTypes` then keeps the list
// honest from the other end.
import type {
	BubbleTarget,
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
	PanelState,
	RunContextActionCtx,
	SlashCommandItem,
	SlashCommandPopupState,
	TableGridState,
	ToolbarState,
	TooltipState,
	UploadLockPhase,
	UploadState,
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
	// Liveness / focus vocabulary. `focusEditor` is the synchronous reclaim
	// seam every keyboard close has to use (the deferred half self-suppresses
	// while the closing surface is still mounted).
	'liveEditor',
	'isSameLiveEditor',
	'focusPanelOnOpen',
	'focusEditor',
	'deferDocumentRefocus',
	'escapeToClose',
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
 */
const ALSO_PINNED = [
	// Table-handle and slash-palette mechanics, for a host building its own surface
	// against the same registry and suggestion graph.
	'computeHandles',
	'pointerToCell',
	'targetBandRect',
	'tableHandleCommands',
	'tableBubbleFlipsBelow',
	'buildLanguageMenu',
	'createCodeBlockNodeView',
	'ensureExtraGrammars',
	'refreshCodeBlockDecorations',
	'slashCommands',
	'filterCommands',
	'setSelectedIndex',
	// Menu DOM helpers, and the count is asserted rather than the word "ALL" being
	// trusted: this comment claimed all of them and the list was four short, which
	// is the 12th/13th-pass lesson — a fence pins what IS there and cannot see
	// what is missing.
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
	'closestEditorWrap',
	'syncPortalTheme',
	'anchorVisibleInContainer',
	'attachBelowOrFlipAbove',
	'bubbleFlipFor',
	'emptyDoc',
	// Roving/keyboard vocabulary beyond `handleMenuKeys` and the `liveEditor` family
	// (both pinned above) — the selectors the roving functions match on, so a
	// host's markup roves the same way.
	'focusEdge',
	// The focus-chain seam, so a rewiring host's own commands spell the focus
	// policy the way the module's 61 call sites now do instead of re-adopting
	// tiptap's implicit `scrollIntoView: true` by writing `chain().focus()`.
	'focusedChain',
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
 * enumerates cannot see an omission — the 12th pass's shape, and the reason this
 * check exists: it derives the expected set from the module and diffs it, so an
 * export that never reaches the barrel is the thing that fails.
 *
 * `DELIBERATELY_PRIVATE` is the exemption list, and it is checked to be exactly
 * what it claims — one name, which exists only so `listenOnVisualViewport` can
 * call it. Adding a second omission to it should be a deliberate edit here.
 */
describe('the internals barrel carries the whole menu-DOM surface', () => {
	const DELIBERATELY_PRIVATE = ['captureVisualViewport'];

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

	it('has exactly one deliberate omission, and says which', () => {
		// The exemption list is the one place a second gap could be introduced
		// silently, so its size is asserted rather than trusted.
		expect(DELIBERATELY_PRIVATE).toEqual(['captureVisualViewport']);
		const source = readFileSync(join(__dirname, 'menu-dom.ts'), 'utf8');
		for (const name of DELIBERATELY_PRIVATE) {
			expect(source).toContain(`function ${name}(`);
		}
	});
});

type PinnedTypes = [
	BubbleTarget,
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
	PanelState,
	RunContextActionCtx,
	SlashCommandItem,
	SlashCommandPopupState,
	TableGridState,
	ToolbarState,
	TooltipState,
	UploadLockPhase,
	UploadState,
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
		expectTypeOf<PinnedTypes['length']>().toEqualTypeOf<29>();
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
		// an earlier version of this test asserted one and was wrong.)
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
 * The three files that MUST keep a static value import are named, with the
 * documented reason each is allowed it — and, importantly, whether it reaches
 * the EAGER host barrel (`index.ts`) or only the rewiring seam (`internals.ts`):
 *
 *   - `safe-link.ts` — a tiptap Mark. `SafeLink` used to be re-exported by
 *     `index.ts`, which made the barrel pull `@tiptap/extension-link` eagerly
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
