// Shared viewport math for the editor's floating surfaces — the clamp /
// flip / gap arithmetic five sites had been re-deriving by hand. Deliberately
// a primitive, not a positioning engine: each surface keeps its own anchoring
// and thresholds (they are per-surface UX decisions — see docs/editor.md);
// only the arithmetic below is shared. All functions take plain rects so
// tests need no layout engine.

/** Horizontal margin every floating surface keeps from the viewport edge. */
export const VIEWPORT_MARGIN_PX = 8;

/** Standard gap between a surface and its anchor when attached (12px panels, 4px menus). */
export type AnchorGap = 4 | 12;

/**
 * Clamp a horizontally-anchored left coordinate into the viewport.
 * `left` is the unclamped anchor x (panel's left edge / menu's right edge).
 * When the surface is wider than the viewport the CSS `max-width` shrink
 * (see .ed-panel) is the real guard — here we pin to the margin so the math
 * never returns a negative or NaN coordinate. Non-finite inputs fall back to
 * the margin instead of producing `NaNpx` (which would hide the surface).
 */
export function clampLeft(left: number, width: number, viewportWidth: number): number {
	if (!Number.isFinite(left) || !Number.isFinite(width) || !Number.isFinite(viewportWidth)) {
		return VIEWPORT_MARGIN_PX;
	}
	if (width + VIEWPORT_MARGIN_PX * 2 >= viewportWidth) return VIEWPORT_MARGIN_PX;
	return Math.max(VIEWPORT_MARGIN_PX, Math.min(left, viewportWidth - width - VIEWPORT_MARGIN_PX));
}

/**
 * Vertical attach/flip decision shared by the menu-style surfaces:
 * prefer below the anchor at `gap`; flip above when the surface would spill
 * past the viewport bottom (keeping the same margin). Returns the top
 * coordinate.
 */
export function attachBelowOrFlipAbove(
	rect: { top: number; bottom: number },
	height: number,
	viewportHeight: number,
	gap: AnchorGap
): number {
	if (
		!Number.isFinite(rect.top) ||
		!Number.isFinite(rect.bottom) ||
		!Number.isFinite(height) ||
		!Number.isFinite(viewportHeight)
	) {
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
	if (!Number.isFinite(rect.top) || !Number.isFinite(rect.bottom) || !Number.isFinite(flip)) {
		return { y: VIEWPORT_MARGIN_PX, below: false };
	}
	const below = rect.top < flip;
	return { y: below ? rect.bottom : rect.top, below };
}

/** Viewport snapshot — single read site for placement math (injection seam for tests). */
export function getViewport(): { width: number; height: number } {
	if (typeof window === 'undefined') return { width: 1024, height: 768 };
	return { width: window.innerWidth, height: window.innerHeight };
}

/**
 * TableHandles' bubble flip: keep the bubble above the handle unless the
 * remaining viewport below the handle can fit it. `below` flips the bubble's
 * transform instead of recomputing y, so the anchor y is stable.
 */
export function bubbleFlipFor(
	openRect: { bottom: number },
	bubbleHeight: number,
	viewportHeight: number = getViewport().height
): boolean {
	if (
		!Number.isFinite(openRect.bottom) ||
		!Number.isFinite(bubbleHeight) ||
		!Number.isFinite(viewportHeight)
	) {
		return false;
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

// ── Named constants for magic numbers the polish list flagged ────────────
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
/** Slash popup: stacking above editor chrome (editor.css panels use z-index < 50).
 * String (not number) on purpose: assigned straight to `popup.style.zIndex`. */
export const SLASH_POPUP_Z_INDEX = '50';
