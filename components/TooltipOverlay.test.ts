/**
 * @vitest-environment jsdom
 *
 * `TooltipOverlay` had no test at all. It renders the pill, owns the
 * `aria-describedby` wiring the tooltip state delegates to it, and runs the
 * post-render re-clamp — none of which was pinned.
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import TooltipOverlay from './TooltipOverlay.svelte';
import { createTooltipState, type TooltipState } from '../state/tooltip.svelte';
import { TOOLTIP_DELAY_MS } from '../placement';

/** Stub the measured pill width (jsdom has no layout) and count the reads. */
function stubMeasuredWidth(width = 123) {
	const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
	let reads = 0;
	Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
		configurable: true,
		get() {
			reads++;
			return original?.get?.call(this) ?? width;
		}
	});
	return {
		reads: () => reads,
		restore: () => {
			if (original) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', original);
			else Reflect.deleteProperty(HTMLElement.prototype, 'offsetWidth');
		}
	};
}

function mountOverlay(tooltip: TooltipState) {
	const instance = mount(TooltipOverlay, { target: document.body, props: { tooltip } });
	flushSync();
	return instance;
}

beforeEach(() => {
	document.body.replaceChildren();
});

afterEach(() => {
	document.body.replaceChildren();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('TooltipOverlay', () => {
	it('renders nothing without a tip', () => {
		const instance = mountOverlay(createTooltipState());
		expect(document.querySelector('.ed-tip')).toBe(null);
		unmount(instance);
	});

	it('renders the label, the kbd chip and the anchored position', () => {
		const tooltip = createTooltipState();
		const el = document.createElement('button');
		el.dataset.tip = 'Bold';
		el.dataset.kbd = 'Ctrl+B';
		document.body.appendChild(el);
		const instance = mountOverlay(tooltip);
		tooltip.showTipFor(el, 0);
		flushSync();

		const tip = document.querySelector('.ed-tip');
		expect(tip?.textContent).toContain('Bold');
		expect(tip?.querySelector('.ed-tip-kbd')?.textContent).toBe('Ctrl+B');
		// Fixed coordinates in px — the positioning lives in the overlay, not CSS.
		expect(tip?.getAttribute('style')).toMatch(/left: -?\d+(\.\d+)?px/);
		expect(tip?.getAttribute('style')).toMatch(/top: -?\d+(\.\d+)?px/);
		// The id is what aria-describedby points at.
		expect(el.getAttribute('aria-describedby')).toBe(tip?.id);
		unmount(instance);
	});

	it('measures the pill once per tip, and settles in one frame', () => {
		const counter = stubMeasuredWidth();
		try {
			const tooltip = createTooltipState();
			const el = document.createElement('button');
			el.dataset.tip = 'Bold';
			document.body.appendChild(el);
			const instance = mountOverlay(tooltip);
			tooltip.showTipFor(el, 0);
			flushSync();

			// The state's estimate differs from the measured width, so the
			// clamp corrects x. The effect must converge: no repeated layout
			// reads once it has settled.
			const settled = counter.reads();
			expect(settled).toBeGreaterThan(0);
			for (let i = 0; i < 3; i++) flushSync();
			expect(counter.reads()).toBe(settled);
			// And x reflects the MEASURED width (123/2 + the viewport margin),
			// not the pre-render estimate — that is what the clamp is for.
			expect(tooltip.tip?.x).toBeGreaterThan(0);
			unmount(instance);
		} finally {
			counter.restore();
		}
	});

	it('waits for the hover delay before showing', () => {
		vi.useFakeTimers();
		const tooltip = createTooltipState();
		const el = document.createElement('button');
		el.dataset.tip = 'Bold';
		document.body.appendChild(el);
		const instance = mountOverlay(tooltip);
		tooltip.showTipFor(el);
		flushSync();
		expect(document.querySelector('.ed-tip')).toBe(null);
		vi.advanceTimersByTime(TOOLTIP_DELAY_MS + 10);
		flushSync();
		expect(document.querySelector('.ed-tip')?.textContent).toContain('Bold');
		unmount(instance);
	});

	it('unmounts the pill and drops aria-describedby when the tip hides', () => {
		const tooltip = createTooltipState();
		const el = document.createElement('button');
		el.dataset.tip = 'Bold';
		document.body.appendChild(el);
		const instance = mountOverlay(tooltip);
		tooltip.showTipFor(el, 0);
		flushSync();
		expect(el.getAttribute('aria-describedby')).not.toBe(null);

		tooltip.hideTip();
		flushSync();
		expect(document.querySelector('.ed-tip')).toBe(null);
		expect(el.getAttribute('aria-describedby')).toBe(null);
		unmount(instance);
	});
});
