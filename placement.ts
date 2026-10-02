// Shared viewport math for the editor's floating surfaces — the clamp /
// flip / gap arithmetic five sites had been re-deriving by hand. Deliberately
// a primitive, not a positioning engine: each surface keeps its own anchoring
// and thresholds (they are per-surface UX decisions — see docs/editor.md);
// only the arithmetic below is shared. All functions take plain rects so
// tests need no layout engine.

/** Horizontal margin every floating surface keeps from the viewport edge.
 * Single source of truth for the same number in CSS: `--ed-viewport-margin`
 * in `tokens.css` — keep the two in sync (pinned by `placement.test.ts`). */
export const VIEWPORT_MARGIN_PX = 8;

/**
 * "Are all of these finite?", for the six placement guards below.
 *
 * The file is where the module's whole viewport contract is visible, and it
 * spelled the same predicate fifteen times across five guards, each time
 * re-listing its own operands. The FALLBACKS are genuinely per-surface — a
 * margin, a centre point, a flip, the layout viewport — and they stayed. The
 * predicate is one question, so it is one function.
 *
 * Named `allFinite` rather than `isFinite` so a call site cannot be misread as
 * the single-argument builtin it shadows, and it is spread rather than a
 * fixed-arity function because the guards genuinely differ in how many operands
 * they check.
 */
const allFinite = (...values: number[]): boolean => values.every(Number.isFinite);

/**
 * Clamp a horizontally-anchored left coordinate into the viewport.
 * `left` is the unclamped anchor x (panel's left edge / menu's right edge).
 * When the surface is wider than the viewport the CSS `max-width` shrink
 * (see .ed-panel) is the real guard — here we pin to the margin so the math
 * never returns a negative or NaN coordinate. Non-finite inputs fall back to
 * the margin instead of producing `NaNpx` (which would hide the surface).
 */
export function clampLeft(left: number, width: number, viewportWidth: number): number {
	if (!allFinite(left, width, viewportWidth)) {
		return VIEWPORT_MARGIN_PX;
	}
	if (width + VIEWPORT_MARGIN_PX * 2 >= viewportWidth) return VIEWPORT_MARGIN_PX;
	return Math.max(VIEWPORT_MARGIN_PX, Math.min(left, viewportWidth - width - VIEWPORT_MARGIN_PX));
}

/**
 * The horizontal midpoint of a rect — the anchor every centred floating surface
 * hangs from, and the input `clampCenter` below exists to clamp.
 *
 * **Two spellings of one question, which agreed only because the rects were
 * complete.** `left + width / 2` (six sites) and `(left + right) / 2` (one) are
 * the same number whenever `right === left + width`, so for every `DOMRect` this
 * is a tidiness change with no behaviour in it. It is NOT the same number for a
 * rect carrying only the edges, and one caller in this module passes exactly
 * that: `placeAtSelectionGeometry` builds its geometry from tiptap's
 * `coordsAtPos`, whose `{ top, bottom, left, right }` has no `width`, and its
 * test stub mirrors that shape. Writing it as `left + width / 2` there produced
 * `NaN` — which `sameContextMenu`'s `x` comparison read as "the position
 * changed", so a no-op transaction replaced the whole context target and
 * re-rendered the bubble. `(left + right) / 2` was not a tidier spelling at that
 * site; it was the only one that worked.
 *
 * So this takes EITHER edge pair and derives the missing half. `width` when it is
 * there, `right` when it is not — the two forms agree for a complete rect, and
 * only one of them is available for each of the two shapes the module actually
 * passes. That is the extraction's actual content: the seven sites were not
 * seven copies of one question, they were seven sites spanning two rect shapes,
 * and a helper that picked one spelling would have silently broken half of them.
 *
 * `Number.isFinite` rather than a truthiness test, so `width: 0` is honoured as
 * the rect's real (degenerate) width rather than falling through to the edge
 * pair — a zero-width rect and a rect with no width are different things, and
 * only the second is missing data.
 *
 * Deliberately NOT defensive about a non-finite RESULT, unlike the clamps above:
 * a `NaN` midpoint passed to `clampCenter` already collapses to the margin by
 * that function's own contract, so a guard here would be a second answer to a
 * question the caller has already delegated.
 */
export function rectMidX(rect: { left: number; width?: number; right?: number }): number {
	if (Number.isFinite(rect.width)) return rect.left + (rect.width as number) / 2;
	// The edge pair, with `right` absent meaning the rect has only a left edge —
	// which is the degenerate case, and its midpoint is that edge. Falling back to
	// `left` rather than `NaN` keeps a position comparable with the previous
	// frame's, which is what `sameContextMenu` depends on.
	const right = rect.right;
	return Number.isFinite(right) ? (rect.left + (right as number)) / 2 : rect.left;
}

/** The vertical midpoint of a range's two edges — see {@link rectMidX}. */
export function rectMidY(top: number, bottom: number): number {
	return top + (bottom - top) / 2;
}

/**
 * The CENTER x for a surface that is positioned by its midpoint (the tooltip,
 * the selection bubble, the table-handle bubble: all three render the anchor
 * centered via `translate(-50%)`).
 *
 * A `clampLeft` round-trip in one expression, and it was written out at four
 * call sites across three files. `clampLeft` is a LEFT-edge clamp, so a centred
 * surface has to convert, clamp, and convert back, and doing the conversion here
 * means every surface gets the same answer for the same inputs.
 *
 * **The too-wide case PINS rather than centres, and this docstring used to claim
 * the opposite.** A surface wider than the viewport cannot fit with a margin at
 * both edges, so something has to give. `clampLeft` puts the left edge on the
 * margin, the round-trip turns that into a centre of `margin + width / 2`, and
 * the rendered left edge is back on the margin — the surface hangs off the
 * right, which is a decision, not an accident, and the same one every
 * `.ed-panel` / `.ed-bubble` surface makes for the same input. (The alternative
 * — centring on the viewport — overflows BOTH edges equally, which keeps the same
 * amount of surface visible at each edge but loses the aligned left margin. The
 * text said the pinned form "pushes half the surface off the right edge" as
 * though centring avoided that; it moves the overflow rather than removing it.)
 * The branch is unreachable in practice — the CSS `max-width` guards mean no
 * surface reaches this width — and `placement.test.ts` pins the pinned value so
 * it stays a decision rather than drifting back into an accident.
 *
 * The non-finite contract is `clampLeft`'s, because `NaNpx` would silently hide
 * the surface, and it is what the callers were relying on when they hand-wrote
 * the round-trip. It answers with the SAME pin rather than with a bare margin: a
 * bare margin read as a centre puts the left edge at `margin - width / 2`, which
 * is off-screen — a different answer to "I cannot measure this" than the branch
 * below gives for the same question, on the same surface.
 */
export function clampCenter(centerX: number, width: number, viewportWidth: number): number {
	// ONLY `width` is load-bearing, and the other two terms were not carrying
	// their weight. Worked through:
	//
	//   - `centerX` non-finite: `clampLeft(NaN, …)` already returns the margin, so
	//     the round trip gives `margin + width / 2` — the same answer the guard
	//     returns.
	//   - `viewportWidth` non-finite: `clampLeft(…, NaN)` likewise returns the
	//     margin, for the same reason.
	//   - `width` non-finite: the guard returns `margin`, and WITHOUT it the
	//     round trip computes `margin + NaN / 2` = `NaN`. Different.
	//
	// So the two redundant terms agreed with the guard only because `clampLeft`
	// carries the SAME fallback — the answers are coupled by a repeated condition
	// rather than by the single `clampLeft` call the note above credits, which
	// means changing `clampLeft`'s fallback silently changes this one too. Narrowing
	// the guard to the term that decides it is what makes that coupling visible
	// rather than incidental; the parity is a property of `clampLeft`, not of a
	// duplicated list.
	if (!allFinite(width)) return VIEWPORT_MARGIN_PX;
	return clampLeft(centerX - width / 2, width, viewportWidth) + width / 2;
}

/**
 * Vertical attach/flip decision shared by the menu-style surfaces:
 * prefer below the anchor at `gap`; flip above when the surface would spill
 * past the viewport bottom (keeping the same margin). Returns the top
 * coordinate. `gap` is finite-checked alongside the rect and the viewport:
 * a non-finite gap produces `rect.bottom + NaN` on the first line, and
 * `Math.max(margin, NaN)` is `NaN` — which renders as `top: NaNpx` and
 * silently hides the surface, the one outcome every helper here promises it
 * cannot produce.
 */
export function attachBelowOrFlipAbove(
	rect: { top: number; bottom: number },
	height: number,
	viewportHeight: number,
	gap: number
): number {
	if (!allFinite(rect.top, rect.bottom, height, viewportHeight, gap)) {
		return VIEWPORT_MARGIN_PX;
	}
	const below = rect.bottom + gap;
	if (below + height <= viewportHeight - VIEWPORT_MARGIN_PX) return below;
	return Math.max(VIEWPORT_MARGIN_PX, rect.top - height - gap);
}

/**
 * The selection/context bubble's rule: sit above the anchor, flip below when
 * the anchor is nearer the top than `flip` px. `y` is the bubble's bottom
 * edge (above) or top edge (below) — the template subtracts the bubble's own
 * height for the `below` case via CSS transform. Non-finite inputs fall back
 * to the viewport margin (same contract as clampLeft/attachBelowOrFlipAbove)
 * instead of producing `NaNpx`, which would hide the surface.
 */
export function flipAboveBelow(
	rect: { top: number; bottom: number },
	flip: number
): { y: number; below: boolean } {
	if (!allFinite(rect.top, rect.bottom, flip)) {
		return { y: VIEWPORT_MARGIN_PX, below: false };
	}
	const below = rect.top < flip;
	return { y: below ? rect.bottom : rect.top, below };
}

/** The viewport `getViewport` reports when there is no `window` (SSR, and any
 * test that has not stubbed one). A conventional desktop viewport, and only a
 * fallback: no surface positions during SSR, so the numbers exist to keep the
 * math finite — which is the property callers actually depend on, and which
 * the non-finite branches above and below are there to guarantee. Named so a
 * reader does not have to wonder whether the pair is load-bearing. */
const SSR_VIEWPORT_FALLBACK = { width: 1024, height: 768 } as const;

/** A dimension a viewport can be positioned against. `0` and negatives are
 * rejected alongside `NaN`/`Infinity`: all four describe a viewport that is not
 * measurable yet, and every clamp in this module treats a smaller viewport as
 * "the surface does not fit", which for a 0-sized one means "it fits nowhere" —
 * see the `getViewport` note. */
function isUsableViewportSize(size: number): boolean {
	return Number.isFinite(size) && size > 0;
}

/** Viewport snapshot — single read site for placement math (injection seam for tests). */
export function getViewport(): { width: number; height: number } {
	if (typeof window === 'undefined') return { ...SSR_VIEWPORT_FALLBACK };
	// visualViewport tracks the keyboard-shrunk / pinch-zoomed viewport on
	// mobile; fall back to the layout viewport where unavailable (SSR, older
	// webviews). Values are rounded — fractional viewports would produce
	// sub-pixel fixed coordinates that shimmer on scroll.
	//
	// POSITIVE, not merely finite: a webview that has not laid out yet reports
	// `{0, 0}`, and `Number.isFinite(0)` is `true`, so the finite check alone
	// takes it. A 0-wide viewport makes every clamp collapse to the margin
	// (`clampLeft` → 8, `clampCenter` → margin + width/2, `attachBelowOrFlipAbove`
	// → the top of the screen) and stops `bubbleFlipFor` flipping at all, so
	// every floating surface in the module jumps into the corner. The layout
	// viewport is the right fallback for a viewport that does not exist yet.
	const vv = window.visualViewport;
	if (vv && isUsableViewportSize(vv.width) && isUsableViewportSize(vv.height)) {
		return { width: Math.round(vv.width), height: Math.round(vv.height) };
	}
	// Rounded like the visualViewport path above — fractional layout
	// viewports (pinch-zoom) would otherwise produce sub-pixel fixed
	// coordinates that shimmer on scroll.
	return { width: Math.round(window.innerWidth), height: Math.round(window.innerHeight) };
}

/**
 * TableHandles' bubble flip: keep the bubble above the handle unless the
 * remaining viewport below the handle can fit it. `below` flips the bubble's
 * transform instead of recomputing y, so the anchor y is stable.
 */
export function bubbleFlipFor(
	openRect: { bottom: number; top?: number },
	bubbleHeight: number,
	viewportHeight: number = getViewport().height
): boolean {
	if (!allFinite(openRect.bottom, bubbleHeight, viewportHeight)) {
		return false;
	}
	const top = openRect.top;
	if (typeof top === 'number' && Number.isFinite(top)) {
		const above = top - VIEWPORT_MARGIN_PX;
		const below = viewportHeight - VIEWPORT_MARGIN_PX - openRect.bottom;
		if (above >= bubbleHeight) return false;
		if (below >= bubbleHeight) return true;
		return above >= below ? false : true;
	}
	return openRect.bottom + bubbleHeight > viewportHeight;
}

/**
 * The selection bubble's reposition rule: keep the bubble attached only while the
 * anchor is visible in BOTH the viewport and the editor container (clipping
 * ancestors make the viewport check alone insufficient — see
 * repositionContextMenu). Shared so the container check can't drift between
 * surfaces.
 */
export function anchorVisibleInContainer(
	box: { top: number; bottom: number; left: number; right: number },
	containerRect: { top: number; bottom: number; left: number; right: number } | null | undefined,
	viewport: { width: number; height: number } = getViewport()
): boolean {
	if (!containerRect) return false;
	return (
		box.bottom > 0 &&
		box.top < viewport.height &&
		box.right > 0 &&
		box.left < viewport.width &&
		box.bottom > containerRect.top &&
		box.top < containerRect.bottom &&
		box.right > containerRect.left &&
		box.left < containerRect.right
	);
}

/**
 * Scroll `container` just far enough to bring `item` fully into view, and
 * report whether it had to.
 *
 * Never `scrollIntoView()`: that scrolls EVERY scrollable ancestor, so a
 * keyboard step through a floating row would also yank the page (and, on a host
 * page, whatever else scrolls). Both floating row lists — the slash palette and
 * the code-language menu — need "keep the active row visible WITHOUT moving the
 * page", and they had each written it: one against `offsetTop`/`offsetHeight`,
 * one against `getBoundingClientRect`, with different behaviour when the row is
 * taller than the container. The rect form is the one both want — it is the
 * only one that works when the container is not the row's offset parent — and
 * it costs the two rects a caller already had.
 *
 * A row taller than the container is aligned to the container's TOP rather
 * than its bottom: bottom-aligning would scroll the row's beginning, which is
 * where the user's eye is, out of view.
 */
export function scrollItemIntoContainer(container: HTMLElement, item: HTMLElement): boolean {
	try {
		const box = container.getBoundingClientRect();
		const rect = item.getBoundingClientRect();
		if (rect.top < box.top) {
			container.scrollTop -= box.top - rect.top;
			return true;
		}
		if (rect.bottom > box.bottom) {
			container.scrollTop += Math.min(rect.bottom - box.bottom, rect.top - box.top);
			return true;
		}
		return false;
	} catch {
		// A detached list (closed between the state change and this read) — the
		// caller has nothing left to keep in view.
		return false;
	}
}

// ── Named constants for the numeric UX contracts ───────────────────────────
// (Numbers stay asserted in the tests that pin their behavior.)

/** TableHandles: assumed bubble height used for the below-flip decision. */
export const TABLE_BUBBLE_HEIGHT_PX = 210;
/** Context menu bubble: flip threshold (per-surface UX decision). */
export const CONTEXT_MENU_FLIP_PX = 140;
/** Tooltip: flip threshold. */
export const TOOLTIP_FLIP_PX = 70;
/** Ctx hover menus: grace period before closing when the pointer leaves menu+anchor. */
export const HOVER_CLOSE_GRACE_MS = 120;
/** Tooltip: hover delay before showing. */
export const TOOLTIP_DELAY_MS = 450;
/** Tooltip: how long after a touch pointerdown a resulting focus is silenced,
 * so a tap that just activated a control does not flash its tooltip. */
export const TOUCH_FOCUS_QUIET_MS = 500;
/** Slash popup: stacking above editor chrome (see --ed-z-* in tokens.css).
 * A `var()` expression (not a bare number) so a re-skinned host follows its
 * own `--ed-z-slash` — falls back to 50, the bubble tier. Assigned straight
 * to `popup.style.zIndex`.
 * Stacking scale, bottom to top: toolbar (20) → selection bubble + slash popup (50) →
 * table handles + table bubble (60) → toolbar panels (70) → tooltip (90).
 * The slash popup ties the bubble instead of floating above everything: it is
 * caret-anchored inside the document, while handles/panels anchor to chrome
 * the popup must never cover. */
export const SLASH_POPUP_Z_INDEX = 'var(--ed-z-slash, 50)';
/** Frames Editor.svelte's `focusEditorSurface` will spin waiting for the async
 * tiptap mount to resolve before focusing the surface anyway. ~2s at 60fps: long
 * enough to cover a slow chunk load on a cold cache, short enough that a mount
 * that never lands (a failed import) still hands focus back promptly. A frame
 * budget, not a deadline, so it is unaffected by a background tab's throttled
 * rAF — the loop also exits as soon as `ready`/`loadFailed` flips. */
export const MOUNT_WAIT_FRAMES = 120;

// ── Floating-surface geometry (single home for panel/tooltip/bubble gaps) ──
// Per-surface thresholds stay local; only the shared arithmetic constants
// live here so a gap tweak cannot drift between surfaces.

/** Vertical gap between a toolbar panel and its trigger. */
export const PANEL_GAP_PX = 12;
/** Top offset for an unanchored panel open (sticky chrome + toolbar height). */
export const PANEL_UNANCHORED_TOP_OFFSET_PX = 56;
/** Viewport-width breakpoint for the unanchored panel margin. */
export const PANEL_UNANCHORED_BREAKPOINT_PX = 480;
/** Unanchored panel margin: wide viewports vs narrow. */
export const PANEL_UNANCHORED_MARGIN_WIDE_PX = 16;
export const PANEL_UNANCHORED_MARGIN_NARROW_PX = 8;
/** Readonly find-bar gap to the anchor / sticky chrome. */
export const READONLY_FIND_GAP_PX = 16;
/** Gap between the selection/context bubble and its anchor. */
export const BUBBLE_GAP_PX = 8;
/** Offset between a table-handle bubble and its handle rect. */
export const TABLE_BUBBLE_OFFSET_PX = 4;
/** Gap between a code block's language menu and its trigger. */
export const CODE_LANG_MENU_GAP_PX = 4;
/** Gap between the tooltip pill and its target. */
export const TOOLTIP_GAP_PX = 6;
/** Tooltip width estimate cap (matches the CSS max-width 20rem). */
export const TOOLTIP_MAX_WIDTH_PX = 320;
/** Tooltip width estimate weights (label + kbd chip lengths). */
export const TOOLTIP_EST_BASE_PX = 24;
export const TOOLTIP_EST_PER_CHAR_PX = 7;
export const TOOLTIP_EST_KBD_BASE_PX = 8;
export const TOOLTIP_EST_KBD_PER_CHAR_PX = 6;
/** Sub-pixel tolerance for "this surface did not actually move".
 *
 * The one rule for both floating targets that re-derive their position on
 * every scroll/resize frame — the tooltip's re-clamp (`tooltip.svelte.ts`) and
 * the context bubble's reposition (`context-menu.svelte.ts`). Both hold the
 * surface in a single replace-whole signal, so a frame that recomputes the
 * same coordinates would otherwise allocate a new object and invalidate
 * everything derived from it for a sub-pixel difference nobody can see.
 *
 * Half a pixel is the natural threshold: it is the coarsest movement the
 * compositor still rounds away. */
export const REPOSITION_EPSILON_PX = 0.5;
// `COPY_FLASH_MS` is NOT re-exported here. It is a copy-UI duration that lives
// with the clipboard helper it belongs to, and this module is geometry — a
// re-export here would add a fifth import path, so a host could pick a
// different one after an edit to any of them. The four are the owner
// (`./clipboard`), `pure.ts`, `internals.ts` and the public barrel
// (`index.ts`); all four are deliberate, and `surface.test.ts` pins the barrel
// and `pure` copies. `internals.ts` is there so a host rewiring the floating
// surfaces has one place to look; `index.ts` is there because the module's
// public-surface list names it there.
