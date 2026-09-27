/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import * as publicSurface from './index';
import * as internals from './internals';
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
	'SafeLink',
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
	'createFindState',
	'createContextMenuState',
	'createTooltipState',
	'createTableGridState',
	'createUploadState',
	'createHoverTracker',
	'createToolbarState',
	'createFormIds',
	// Liveness / focus vocabulary.
	'liveEditor',
	'isSameLiveEditor',
	'focusPanelOnOpen',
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
	'flipAboveBelow',
	'getViewport',
	'REPOSITION_EPSILON_PX',
	'wrapIndex',
	'roveFocus',
	'handleMenuKeys',
	// The bubble trio: all three were absent from this seam.
	'handleBubbleKeys',
	'isRovingNavKey',
	'bubbleFocusLatch',
	// DOM seams.
	'composedActiveElement',
	'composedElementFromEvent',
	'elementFromPointFor',
	'editorMount',
	'mountFromElement',
	// Table geometry + the header-toggle state walk.
	'caretCellInfo',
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
	'ariaShortcut'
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

	it('does not expose the test-only platform reset', () => {
		// `resetPlatformMemo` drops the memoized platform so a TEST can re-sniff
		// after mocking `navigator`. On the rewiring surface it is a footgun: a
		// host calling it flips every toolbar on the page back to neutral
		// `Ctrl`/`Control` labels with no way back, and there is no production
		// reason to want that.
		expect(internals).not.toHaveProperty('resetPlatformMemo');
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
