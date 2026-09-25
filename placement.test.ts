/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
	anchorVisibleInContainer,
	attachBelowOrFlipAbove,
	bubbleFlipFor,
	clampLeft,
	flipAboveBelow,
	HOVER_CLOSE_GRACE_MS,
	SLASH_POPUP_Z_INDEX,
	TABLE_BUBBLE_HEIGHT_PX,
	TOOLTIP_DELAY_MS,
	VIEWPORT_MARGIN_PX
} from './placement';

describe('clampLeft', () => {
	it('keeps an on-viewport left untouched', () => {
		expect(clampLeft(100, 200, 1024)).toBe(100);
	});

	it('clamps the right edge to the margin', () => {
		// 1024 - 200 - 8 = 816 is the largest accepted left.
		expect(clampLeft(900, 200, 1024)).toBe(816);
	});

	it('clamps to the left margin', () => {
		expect(clampLeft(-50, 200, 1024)).toBe(8);
	});

	it('never goes negative on an absurd width', () => {
		expect(clampLeft(0, 5000, 100)).toBe(8);
	});

	it('falls back to the margin on non-finite inputs (never NaNpx)', () => {
		expect(clampLeft(NaN, 200, 1024)).toBe(8);
		expect(clampLeft(100, NaN, 1024)).toBe(8);
		expect(clampLeft(100, 200, NaN)).toBe(8);
		expect(clampLeft(Infinity, 200, 1024)).toBe(8);
		expect(attachBelowOrFlipAbove({ top: NaN, bottom: 140 }, 50, 800, 12)).toBe(8);
	});
});

describe('attachBelowOrFlipAbove', () => {
	it('attaches below at the gap when it fits', () => {
		// anchor 100..140, height 50, viewport 800: below = 152, 152+50=202 ≤ 792.
		expect(attachBelowOrFlipAbove({ top: 100, bottom: 140 }, 50, 800, 12)).toBe(152);
		expect(attachBelowOrFlipAbove({ top: 100, bottom: 140 }, 50, 800, 4)).toBe(144);
	});

	it('flips above when below would spill past the bottom margin', () => {
		// anchor 720..760, height 50: below 764+50=814 > 792 → flip from rect.top: 720-50-4=666.
		expect(attachBelowOrFlipAbove({ top: 720, bottom: 760 }, 50, 800, 4)).toBe(666);
	});

	it('never flips above past the top margin', () => {
		// anchor at the very top, tall surface: flip target is negative → 8.
		expect(attachBelowOrFlipAbove({ top: 0, bottom: 770 }, 600, 800, 4)).toBe(8);
	});
});

describe('flipAboveBelow', () => {
	it('sits above (y = rect.top) when the anchor clears the flip threshold', () => {
		expect(flipAboveBelow({ top: 200, bottom: 240 }, 140)).toEqual({ y: 200, below: false });
	});

	it('flips below (y = rect.bottom) when the anchor is nearer the top', () => {
		expect(flipAboveBelow({ top: 100, bottom: 130 }, 140)).toEqual({ y: 130, below: true });
	});

	it('flips exactly at the threshold', () => {
		expect(flipAboveBelow({ top: 140, bottom: 170 }, 140).below).toBe(false);
		expect(flipAboveBelow({ top: 139, bottom: 170 }, 140).below).toBe(true);
	});

	it('falls back to the margin on non-finite inputs (never NaNpx)', () => {
		expect(flipAboveBelow({ top: NaN, bottom: 240 }, 140).y).toBe(8);
		expect(flipAboveBelow({ top: 200, bottom: NaN }, 140).y).toBe(8);
		expect(flipAboveBelow({ top: 200, bottom: 240 }, NaN).y).toBe(8);
	});
});

describe('bubbleFlipFor', () => {
	it('stays above while the bubble fits below the handle', () => {
		window.resizeTo(800, 800);
		expect(bubbleFlipFor({ bottom: 400 }, 210)).toBe(false);
	});

	it('flips below when the remaining viewport cannot fit the bubble', () => {
		window.resizeTo(800, 800);
		expect(bubbleFlipFor({ bottom: 700 }, 210)).toBe(true);
	});

	it('places a top-edge handle below when above would clip', () => {
		window.resizeTo(800, 800);
		expect(bubbleFlipFor({ top: 20, bottom: 100 }, 210, 800)).toBe(true);
	});

	it('stays above when that side has room even if below does not', () => {
		expect(bubbleFlipFor({ top: 650, bottom: 700 }, 210, 800)).toBe(false);
	});

	it('never flips on non-finite inputs (never NaNpx)', () => {
		expect(bubbleFlipFor({ bottom: NaN }, 210)).toBe(false);
		expect(bubbleFlipFor({ bottom: 700 }, NaN)).toBe(false);
	});
});

describe('anchorVisibleInContainer', () => {
	const container = () => ({ top: 100, bottom: 700, left: 50, right: 1200 });

	it('accepts a box inside both viewport and container', () => {
		expect(
			anchorVisibleInContainer({ top: 200, bottom: 300, left: 100, right: 400 }, container())
		).toBe(true);
	});

	it('rejects a box outside the container even while in the viewport', () => {
		// The scrolled-out-of-the-card case: viewport-visible, container-clipped.
		expect(
			anchorVisibleInContainer({ top: 20, bottom: 60, left: 100, right: 400 }, container())
		).toBe(false);
	});

	it('rejects a box outside the viewport', () => {
		expect(
			anchorVisibleInContainer({ top: 900, bottom: 950, left: 100, right: 400 }, container())
		).toBe(false);
	});

	it('rejects when there is no container rect', () => {
		expect(anchorVisibleInContainer({ top: 200, bottom: 300, left: 100, right: 400 }, null)).toBe(
			false
		);
	});
});

describe('magic numbers are pinned, not drifted', () => {
	it('table bubble flip height', () => expect(TABLE_BUBBLE_HEIGHT_PX).toBe(210));
	it('hover close grace', () => expect(HOVER_CLOSE_GRACE_MS).toBe(120));
	it('tooltip delay', () => expect(TOOLTIP_DELAY_MS).toBe(450));
	it('slash popup stacking', () => expect(SLASH_POPUP_Z_INDEX).toBe('var(--ed-z-slash, 50)'));
	it('viewport margin matches the CSS twin (--ed-viewport-margin in tokens.css)', () => {
		// Two homes by necessity (TS math + CSS clamp) — this test is the
		// sync pin: changing one without the other fails here. Resolved from
		// the package root (Vite rewrites `import.meta.url` to an http-ish
		// URL under the test transform, so a relative read is unreliable).
		const css = readFileSync(resolve(process.cwd(), 'src/lib/editor/tokens.css'), 'utf8');
		const match = /--ed-viewport-margin:\s*(\d+)px/.exec(css);
		expect(match?.[1]).toBe(String(VIEWPORT_MARGIN_PX));
	});
});
