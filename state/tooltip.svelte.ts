// Tooltip singleton — delegated `data-tip` / `data-kbd` overlay.
import { untrack } from 'svelte';
import { composedElementFromEvent, isDetached } from '../menu-dom';
import {
	clampCenter,
	getViewport,
	rectMidX,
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
import { createLatch, createTimeout } from './defer';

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
	const latch = createLatch();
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
			// Benign by construction: `contains` on a node from a torn-down tree
			// (or a different realm, which this module supports) throws. Failing
			// to prove ownership means NOT owning it, which is the answer the
			// caller acts on safely — and a throw here would escape a
			// pointerover handler with nothing to report it.
			return false;
		}
	}

	function setDescribedBy(el: HTMLElement) {
		try {
			// **A description that RESTATES the name is not a description.** This is
			// the inverse half of the rule `editor-accessibility.md` states: WCAG
			// 2.5.3 requires a description to AT LEAST INCLUDE the visible label,
			// and a description identical to the accessible name adds nothing while
			// costing a screen-reader user a second reading of the same words.
			//
			// It happened here because `TipWrap` renders a disabled proxy that
			// carries BOTH `aria-label={label ?? tip}` and `data-tip={tip}`, and
			// `IconToggle` defaults `tip` to its `label`. With no `reason` — the
			// common case — the two were the same string, so every disabled toolbar
			// button, every find stepper, the find toggles and the replace chevron
			// announced its name twice. The module had already fixed this twice
			// elsewhere (`LinkForm.svelte` supplies a deliberately distinct
			// 'Open link — unavailable until the URL is valid'), but the no-`reason`
			// default path still shipped the duplicate, and
			// `components/a11y.test.ts`'s `DELIBERATE_SPLITS` registers the prop
			// pair as intentional, so the fence could not see the runtime result.
			//
			// The check is HERE rather than in `TipWrap` because it is a property of
			// the ELEMENT, not of the component: any surface that pairs a `data-tip`
			// with an equal accessible name gets the same fix, and a caller that
			// genuinely needs the same string in both is describing nothing either.
			const label = el.getAttribute('aria-label');
			const tip = el.getAttribute('data-tip');
			if (label !== null && label === tip) return;

			if (!originalDescribedBy.has(el))
				originalDescribedBy.set(el, el.getAttribute('aria-describedby'));
			// Array, not a Set: this runs inside a DOM helper called from
			// pointerover/focusin, never from a render, so a reactive Set proxy
			// would buy nothing — and the list is 1–3 tokens.
			const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
			if (!ids.includes(TIP_ID)) ids.push(TIP_ID);
			el.setAttribute('aria-describedby', ids.join(' '));
		} catch {
			// Benign by design: the target was detached between the event and
			// this write (a tooltip racing its own teardown, or a host removing a
			// toolbar button). Recoverable-by-design — the tip still shows for the
			// next hover — so no log; what it costs is only the describedby link
			// for an element nobody is looking at any more. A failure here would
			// otherwise escape a `pointerover`/`focusin` handler.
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
			// Benign by design, and the same cause as the set above: the element
			// went away under a stale reference. DEGRADES-SILENTLY-AND-FOREVER
			// is the case that earns a log, and this is not it — the `WeakMap`
			// entry dies with the key, so nothing is stranded and no focus is
			// stranded with it. Leaving it would leave a detached node's
			// `aria-describedby` unrestored, which costs nothing because nothing
			// will ever read it again.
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
		if (isDetached(el)) return;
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
			x: clampCenter(rectMidX(rect), estWidth, getViewport().width),
			y: below ? rect.bottom + TOOLTIP_GAP_PX : rect.top - TOOLTIP_GAP_PX,
			below
		};
		linkTarget(el);
	}

	/** Post-render correction: the overlay reports its measured width and
	 * the center re-clamps through the same primitive (no-op when the
	 * estimate already landed). Called from TooltipOverlay's effect.
	 *
	 * **The whole body is `untrack`ed, and that is the contract rather than a
	 * detail.** The one production caller is `TooltipOverlay`'s post-render
	 * effect, whose dependency list is deliberately `tipKey` ALONE — "a
	 * different tip", not "the tip object moved". Nothing here may widen it:
	 * a synchronous call in an effect body contributes its OWN reads to the
	 * dependency set, so the `const current = tip` below would join `tip` to a
	 * set whose only member is meant to be the primitive key.
	 *
	 * What that costs without the `untrack` is NOT a self-inflicted re-run —
	 * Svelte 5 does not re-run an effect from a write the effect itself made,
	 * so the correcting `tip = {...current, x}` never re-armed anything, and a
	 * test asserting only "the read count stopped growing" was green against
	 * the untracked version. The observable cost is a write from OUTSIDE the
	 * effect: `showTipFor` replaces `tip` with a fresh object for the same
	 * (label, kbd) pair, which leaves `tipKey` unchanged, so `tip` on the list
	 * is the only reason that re-show would re-measure a pill whose text and
	 * size had not moved. `retargetTip` reaches it on every pointer move that
	 * re-resolves to the same control. Measured in
	 * `TooltipOverlay.test.ts`: 2 reads untracked, 1 tracked.
	 *
	 * The `untrack` belongs HERE rather than at the call site because this
	 * function owns the decision "I read `tip`, but my caller must not depend
	 * on it" — spelled as a call-site `untrack` it is a detail of one
	 * component, and a second caller would have to rediscover it. Writing
	 * `tip` inside an `untrack` is still a real write; only the READ is
	 * de-tracked, which is what was wanted. */
	function reclampTip(measuredWidth: number) {
		untrack(() => {
			const current = tip;
			const target = tipTarget;
			if (!current || !target || isDetached(target)) return;
			if (!Number.isFinite(measuredWidth) || measuredWidth <= 0) return;
			const rect = target.getBoundingClientRect();
			const width = Math.min(measuredWidth, TOOLTIP_MAX_WIDTH_PX);
			const x = clampCenter(rectMidX(rect), width, getViewport().width);
			// `REPOSITION_EPSILON_PX` (placement.ts): a re-clamp that lands within
			// half a pixel of the current value must not replace the object, or
			// every resize/scroll frame re-rendering the pill for nothing.
			if (Math.abs(x - current.x) > REPOSITION_EPSILON_PX) tip = { ...current, x };
		});
	}

	function showTipFor(el: HTMLElement, delay: number = TOOLTIP_DELAY_MS) {
		if (!latch.guard() || !ownsTarget(el)) return;
		// Empty labels (a bare data-tip="" or a kbd-only marker) would render
		// an empty bubble — skip them instead of flashing chrome. Inert
		// ancestors (pre-mount toolbar) never show tips.
		if (!(el.dataset.tip ?? '').trim()) return;
		if (typeof el.closest === 'function' && el.closest('[inert]')) return;
		// Unlink the previous target when switching: otherwise it holds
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
			if (!tipTarget || isDetached(tipTarget)) return;
			placeTip(tipTarget);
		}, delay);
	}

	function hideTip() {
		tipTimer.clear();
		unlinkTarget(tipTarget);
		tipTarget = null;
		tip = null;
	}

	/**
	 * The `[data-tip]` ancestor of whatever the event happened on, or `null`.
	 *
	 * The composed `closest()` walk is the whole reason this is a function: inside
	 * a shadow root the ambient read would return the shadow HOST, which carries no
	 * `data-tip`, and both the hover and the focus path would silently stop finding
	 * tips. Written out in both, that is how one of them gains a fix
	 * the other did not.
	 */
	function tipTargetFrom(e: Event): HTMLElement | null {
		return composedElementFromEvent(e)?.closest?.('[data-tip]') as HTMLElement | null;
	}

	/**
	 * Move the tip to `el`, or hide it when there is nothing to point at.
	 *
	 * `hideOnNull` is a real difference between the two callers, not a
	 * convenience, and the first version of this function erased it and shipped a
	 * regression: it returned early on a null target, so a `pointerover` on a
	 * non-tip element stopped HIDING an open tip. The two genuinely differ —
	 *
	 *   - pointerover with no `[data-tip]` under it means the pointer left every
	 *     tip-bearing element, so the tip must go. The hover path gets this for
	 *     free: `el === tipTarget` compares two nullables, so null-vs-target fell
	 *     through to the hide.
	 *   - focusin with no `[data-tip]` under it means focus moved to something
	 *     that simply has no tip, which says nothing about whether the visible one
	 *     is still the right answer.
	 *
	 * So the difference is a named argument at the call site rather than two
	 * functions that happen to diverge — which is what let the focus path's
	 * `!el ||` grow where the hover path's did not.
	 */
	function retargetTip(el: HTMLElement | null, delay: number, hideOnNull: boolean): void {
		// The load-bearing line: it keeps a pointer crossing WITHIN one control from
		// restarting the delay, and it makes null-vs-null a no-op in both callers.
		if (el === tipTarget) return;
		if (!el && !hideOnNull) return;
		hideTip();
		if (el) showTipFor(el, delay);
	}

	function onDocPointerOver(e: PointerEvent) {
		// Touch has no hover: a tap can otherwise schedule a tip that fires
		// after the tap already activated the control.
		if ((e as PointerEvent).pointerType === 'touch') {
			hideTip();
			return;
		}
		retargetTip(tipTargetFrom(e), TOOLTIP_DELAY_MS, true);
	}

	function onDocPointerDown(e: PointerEvent) {
		if ((e as PointerEvent).pointerType === 'touch') lastTouchPointerDown = Date.now();
		hideTip();
	}

	function onDocFocusIn(e: FocusEvent) {
		// A tap that just activated a control must not flash its tooltip on
		// the focus that follows, so focus inside the quiet window is silent.
		if (Date.now() - lastTouchPointerDown < TOUCH_FOCUS_QUIET_MS) return;
		// Keyboard focus shows immediately (hover keeps the delay): waiting 450ms
		// after Tab leaves keyboard users without feedback — and showing the
		// previous target until the new delay elapsed reads as the tooltip being
		// stuck.
		retargetTip(tipTargetFrom(e), 0, false);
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
		latch.close();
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
