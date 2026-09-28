// Tooltip singleton — delegated `data-tip` / `data-kbd` overlay.
import { composedElementFromEvent } from '../menu-dom';
import {
	clampCenter,
	getViewport,
	REPOSITION_EPSILON_PX,
	TOOLTIP_DELAY_MS,
	TOOLTIP_EST_BASE_PX,
	TOOLTIP_EST_KBD_BASE_PX,
	TOOLTIP_EST_KBD_PER_CHAR_PX,
	TOOLTIP_EST_PER_CHAR_PX,
	TOOLTIP_FLIP_PX,
	TOOLTIP_GAP_PX,
	TOOLTIP_MAX_WIDTH_PX,
	TOUCH_FOCUS_QUIET_MS
} from '../placement';
import { createTimeout } from './defer';

let tooltipUid = 0;

export function createTooltipState(
	opts: { getRootEl?: () => HTMLElement | null | undefined } = {}
) {
	// `$state.raw`, not `$state`: replaced wholesale (a fresh literal in
	// `showTipFor`, a spread in the sub-pixel x nudge) and never mutated
	// field-wise. `TooltipOverlay` reads it inside an `{#if}` and keys off the
	// reference, which still changes on every replacement.
	let tip = $state.raw<{
		label: string;
		kbd: string | null;
		x: number;
		y: number;
		below: boolean;
	} | null>(null);
	// `createTimeout` — see `state/defer.ts`. The delay here is either the hover
	// delay or the touch-quiet window, and both were armed by writing an id and
	// disarmed by clearing it and writing `undefined` back, in three places.
	const tipTimer = createTimeout();
	let destroyed = false;
	let tipTarget: HTMLElement | null = null;
	// Touch-tap focus must not flash a tip after the tap already activated
	// the control: a tap fires pointerdown → focus, and the focus path shows
	// immediately (delay 0). Remember the last touch pointerdown so focus
	// within the tap window stays silent. Mouse/keyboard unaffected.
	let lastTouchPointerDown = 0;

	const TIP_ID = `ed-tip-${++tooltipUid}`;
	const originalDescribedBy = new WeakMap<HTMLElement, string | null>();

	function ownsTarget(el: HTMLElement): boolean {
		const root = opts.getRootEl?.();
		if (!root) return true;
		try {
			return root === el || root.contains(el);
		} catch {
			return false;
		}
	}

	function setDescribedBy(el: HTMLElement) {
		try {
			if (!originalDescribedBy.has(el))
				originalDescribedBy.set(el, el.getAttribute('aria-describedby'));
			// Array, not a Set: this runs inside a DOM helper called from
			// pointerover/focusin, never from a render, so a reactive Set proxy
			// would buy nothing — and the list is 1–3 tokens.
			const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
			if (!ids.includes(TIP_ID)) ids.push(TIP_ID);
			el.setAttribute('aria-describedby', ids.join(' '));
		} catch {
			return;
		}
	}

	function clearDescribedBy(el: HTMLElement | null) {
		if (!el) return;
		try {
			const original = originalDescribedBy.get(el);
			if (original === undefined) return;
			if (original) el.setAttribute('aria-describedby', original);
			else el.removeAttribute('aria-describedby');
			originalDescribedBy.delete(el);
		} catch {
			return;
		}
	}

	// `data-tip` often sits on a wrapper span (Toolbar's `.ed-tbc`, the
	// find toggles) because `disabled` suppresses pointer events on the
	// button itself — but AT focuses the inner button, never the span, so a
	// describedby on the wrapper alone is invisible. Link the inner button
	// too; both links clear together.
	let tipExtra: HTMLElement | null = null;

	function linkTarget(el: HTMLElement) {
		setDescribedBy(el);
		tipExtra =
			el.tagName === 'BUTTON'
				? null
				: ((el.querySelector?.('button') as HTMLElement | null) ?? null);
		if (tipExtra) setDescribedBy(tipExtra);
	}

	function unlinkTarget(el: HTMLElement | null) {
		clearDescribedBy(el);
		clearDescribedBy(tipExtra);
		tipExtra = null;
	}

	function placeTip(el: HTMLElement) {
		if (!el.isConnected) return;
		const rect = el.getBoundingClientRect();
		const below = rect.top < TOOLTIP_FLIP_PX;
		// Centered x, clamped so the pill never runs off-screen. Width is
		// unknown pre-render — estimate from the label + kbd chip lengths
		// (capped at the CSS max-width 20rem); the overlay re-clamps from
		// the measured width on the next frame. Weights live in placement.ts.
		const label = el.dataset.tip ?? '';
		const kbd = el.dataset.kbd ?? '';
		const estWidth = Math.min(
			TOOLTIP_MAX_WIDTH_PX,
			TOOLTIP_EST_BASE_PX +
				label.length * TOOLTIP_EST_PER_CHAR_PX +
				(kbd ? TOOLTIP_EST_KBD_BASE_PX + kbd.length * TOOLTIP_EST_KBD_PER_CHAR_PX : 0)
		);
		tip = {
			label,
			kbd: el.dataset.kbd ?? null,
			x: clampCenter(rect.left + rect.width / 2, estWidth, getViewport().width),
			y: below ? rect.bottom + TOOLTIP_GAP_PX : rect.top - TOOLTIP_GAP_PX,
			below
		};
		linkTarget(el);
	}

	/** Post-render correction: the overlay reports its measured width and
	 * the center re-clamps through the same primitive (no-op when the
	 * estimate already landed). Called from TooltipOverlay's effect. */
	function reclampTip(measuredWidth: number) {
		const current = tip;
		const target = tipTarget;
		if (!current || !target || !target.isConnected) return;
		if (!Number.isFinite(measuredWidth) || measuredWidth <= 0) return;
		const rect = target.getBoundingClientRect();
		const width = Math.min(measuredWidth, TOOLTIP_MAX_WIDTH_PX);
		const x = clampCenter(rect.left + rect.width / 2, width, getViewport().width);
		// `REPOSITION_EPSILON_PX` (placement.ts): a re-clamp that lands within
		// half a pixel of the current value must not replace the object, or
		// every resize/scroll frame re-renders the pill for nothing.
		if (Math.abs(x - current.x) > REPOSITION_EPSILON_PX) tip = { ...current, x };
	}

	function showTipFor(el: HTMLElement, delay: number = TOOLTIP_DELAY_MS) {
		if (destroyed || !ownsTarget(el)) return;
		// Empty labels (a bare data-tip="" or a kbd-only marker) would render
		// an empty bubble — skip them instead of flashing chrome. Inert
		// ancestors (pre-mount toolbar) never show tips.
		if (!(el.dataset.tip ?? '').trim()) return;
		if (typeof el.closest === 'function' && el.closest('[inert]')) return;
		// Unlink the previous target when switching: otherwise it keeps
		// aria-describedby pointing at a gone/foreign tip.
		if (tipTarget && tipTarget !== el) unlinkTarget(tipTarget);
		tipTarget = el;
		// Replace, never stack: a pointer that crosses two controls inside one
		// delay window would otherwise show the second tip on top of the first.
		tipTimer.clear();
		if (delay <= 0) {
			placeTip(el);
			return;
		}
		tipTimer.set(() => {
			if (!tipTarget || !tipTarget.isConnected) return;
			placeTip(tipTarget);
		}, delay);
	}

	function hideTip() {
		tipTimer.clear();
		unlinkTarget(tipTarget);
		tipTarget = null;
		tip = null;
	}

	function onDocPointerOver(e: PointerEvent) {
		// Touch has no hover: a tap can otherwise schedule a tip that fires
		// after the tap already activated the control.
		if ((e as PointerEvent).pointerType === 'touch') {
			hideTip();
			return;
		}
		const el = composedElementFromEvent(e)?.closest?.('[data-tip]') as HTMLElement | null;
		if (el === tipTarget) return;
		hideTip();
		if (el) showTipFor(el);
	}

	function onDocPointerDown(e: PointerEvent) {
		if ((e as PointerEvent).pointerType === 'touch') lastTouchPointerDown = Date.now();
		hideTip();
	}

	function onDocFocusIn(e: FocusEvent) {
		// A tap that just activated a control must not flash its tooltip on
		// the focus that follows, so focus inside the quiet window is silent.
		if (Date.now() - lastTouchPointerDown < TOUCH_FOCUS_QUIET_MS) return;
		const el = composedElementFromEvent(e)?.closest?.('[data-tip]') as HTMLElement | null;
		if (!el || el === tipTarget) return;
		// Keyboard focus shows immediately (hover keeps the delay): waiting
		// 450ms after Tab leaves keyboard users without feedback, and the
		// old path showed the previous target until the new delay elapsed.
		hideTip();
		showTipFor(el, 0);
	}

	function onDocFocusOut(e: FocusEvent) {
		if (tipTarget?.contains(composedElementFromEvent(e) as Node)) hideTip();
	}

	function destroy() {
		// Latch like the other timer-owning states (toolbar, bubble, upload):
		// a `showTipFor` reaching a destroyed tooltip would otherwise re-arm
		// the timer and re-attach `aria-describedby` to a dead component.
		// `createTooltipState` is an `internals` rewire seam, where the
		// teardown order is the host's problem, not ours.
		destroyed = true;
		hideTip();
		tipTimer.destroy();
	}

	return {
		get tip() {
			return tip;
		},
		get tipId() {
			return TIP_ID;
		},
		/**
		 * The rewire seam for a host whose own controls carry `data-tip`. In this
		 * module the two internal call sites (the document `pointerover` handler
		 * and the focus path) are the only callers, so nothing in the repo reaches
		 * it by name — but `TooltipOverlay` is a component a host can replace, and
		 * a replacement that wants the module's ownership scoping, the
		 * `data-ed-theme` clone and the 500 ms touch-quiet window would have to
		 * re-derive all three.
		 */
		showTipFor,
		hideTip,
		reclampTip,
		onDocPointerOver,
		onDocPointerDown,
		onDocFocusIn,
		onDocFocusOut,
		destroy
	};
}

export type TooltipState = ReturnType<typeof createTooltipState>;
