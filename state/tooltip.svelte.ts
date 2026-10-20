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

	function setDescribedBy(el: HTMLElement, tipLabel: string, hasKbd: boolean) {
		try {
			// **A description that RESTATES the name is not a description.** This is the
			// inverse half of the rule `editor-accessibility.md` states: WCAG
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
			//
			// **The tip's TEXT, not the element's own `data-tip`.** That was the
			// half that let the duplicate survive: `TipWrap` SPLITS the two strings
			// across two elements — `data-tip` on the `.ed-tbc` wrapper, the
			// accessible name on the inner `<button>` — so the button's OWN
			// `data-tip` is `null`, the guard never fired for it, and every enabled
			// `IconToggle` (which backs the whole toolbar and the find bar's
			// toggles) got an `aria-describedby` pointing at a tooltip whose text
			// was exactly its own name. The comparison is against the text the
			// TOOLTIP renders, which is the same string for both elements.
			//
			// The `kbd` chip is why the comparison is not a plain equality: the
			// tooltip renders the label AND the shortcut, so a tip whose LABEL
			// matches the name still carries information the name does not, and
			// describing it is the point. Only a tip that is the name and nothing
			// else is the redundancy.
			const name = accessibleNameOf(el);
			if (name !== null && !hasKbd && name === tipLabel) return;

			// **An element that is not in the accessibility tree cannot be
			// described.** Two shapes reach here, and both are wrong to carry a
			// global `aria-*`:
			//
			//  - `role="none"` / `role="presentation"`. `TipWrap` renders the
			//    ENABLED wrapper with `role="none"` on purpose — an element with no
			//    role is `generic`, and a generic box in the path stops a
			//    composite widget's own enumeration (the module's own reason for
			//    using `role="none"` at all). But a global `aria-*` attribute makes
			//    the PRESENTATIONAL ROLE CONFLICT RESOLUTION apply, and the
			//    browser then exposes the element with its implicit role — which is
			//    the `generic` box the role was there to remove.
			//  - `aria-hidden="true"`. The attribute excludes the element (and its
			//    subtree) from the tree, so a description on it is inert at best.
			//
			// Neither loses anything: the description reaches AT through the
			// CONTROL — the inner button, or the disabled proxy that IS the
			// control — and that is where the announcement is wanted.
			if (!isExposedToAt(el)) return;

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

	/**
	 * The element's accessible NAME, for the "does this description restate the
	 * name?" comparison.
	 *
	 * `aria-label` first — it is what every control in this module names itself
	 * with — and the trimmed text content as the fallback, because a control
	 * that names itself with its own text is the other way a description can
	 * duplicate a name. `null` when the element has neither, which is a
	 * different answer from an empty one: there is no name to restate, so any
	 * description adds something.
	 */
	function accessibleNameOf(el: HTMLElement): string | null {
		const label = el.getAttribute('aria-label');
		if (label != null) {
			const trimmed = label.trim();
			return trimmed === '' ? null : trimmed;
		}
		const text = (el.textContent ?? '').trim();
		return text === '' ? null : text;
	}

	/**
	 * Whether the element is in the accessibility tree — i.e. whether a
	 * description on it reaches anybody.
	 *
	 * `role="none"` / `role="presentation"` and `aria-hidden="true"` are the two
	 * ways an element is excluded, and both are handled by the caller refusing
	 * to attach a global `aria-*` to them. See `setDescribedBy`'s note for why
	 * the presentational role is the more interesting of the two.
	 *
	 * The `aria-hidden` arm is an ANCESTOR test (`closest`), because
	 * `aria-hidden="true"` removes the whole SUBTREE — which is what
	 * `TipWrap`'s disabled state does to the wrapped button. `role="none"` is
	 * not: it removes only the element's OWN semantics, so a descendant of a
	 * `role="none"` element is still in the tree and still needs its
	 * description.
	 */
	function isExposedToAt(el: HTMLElement): boolean {
		const role = el.getAttribute('role');
		if (role === 'none' || role === 'presentation') return false;
		try {
			if (el.closest?.('[aria-hidden="true"]') != null) return false;
		} catch {
			// `closest` can throw under a partial DOM polyfill. The SAFE
			// direction here is the one the rest of the module takes for a
			// `closest` it could not run: treat the element as hidden, so no
			// description is attached to a subtree that may not be in the tree.
			// The cost is a missing description on a control nobody can reach
			// anyway — the opposite of the cost of attaching one that IS
			// announced.
			return false;
		}
		return true;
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

	/**
	 * Attach the tooltip as a DESCRIPTION of the target, and of the control
	 * inside it when the target is a wrapper.
	 *
	 * The tip's TEXT is threaded through rather than read off each element,
	 * because `TipWrap` splits the pair across two elements: the `data-tip` is
	 * on the wrapper and the accessible name is on the inner button. Reading
	 * each element's own `data-tip` is what let the "a description that
	 * restates the name is not a description" guard miss the enabled case
	 * entirely — the button's own `data-tip` is `null`, so the comparison never
	 * fired and every toolbar button announced its name twice. See
	 * `setDescribedBy`.
	 */
	function linkTarget(el: HTMLElement, tipLabel: string, hasKbd: boolean) {
		setDescribedBy(el, tipLabel, hasKbd);
		tipExtra =
			el.tagName === 'BUTTON'
				? null
				: ((el.querySelector?.('button') as HTMLElement | null) ?? null);
		if (tipExtra) setDescribedBy(tipExtra, tipLabel, hasKbd);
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
		//
		// **The `dataset` read is guarded, and `tipTargetFrom` is why.** Its
		// `closest('[data-tip]')` result is CAST to `HTMLElement`, and a match need
		// not be one: a `math` element carries `data-tip` and has no `dataset` at
		// all, and neither does any `Element` reached from another realm — so
		// `el.dataset.tip` is a `TypeError` thrown straight out of a
		// `pointerover`/`focusin` handler, with no status row and no log. The two
		// `aria-describedby` helpers above are try/caught against exactly this and
		// name the cause; this read was the one the same handler reached without
		// it, as was the empty-label gate in `showTipFor`.
		let label: string;
		let kbd: string | undefined;
		try {
			label = el.dataset.tip ?? '';
			kbd = el.dataset.kbd;
		} catch {
			// Benign by design: a target whose attributes cannot be read has no
			// label to show, so the tip simply does not appear for it. Recoverable —
			// the next pointer event over a readable target shows that one — and no
			// log, because what is lost is a hover hint and nothing else.
			//
			// Deliberately NOT `hideTip()`: nothing here says the tip that is
			// already open is wrong, only that this one cannot be placed, and
			// hiding would retire a valid tip for an unrelated element's sake.
			return;
		}
		const estWidth = Math.min(
			TOOLTIP_MAX_WIDTH_PX,
			TOOLTIP_EST_BASE_PX +
				label.length * TOOLTIP_EST_PER_CHAR_PX +
				(kbd ? TOOLTIP_EST_KBD_BASE_PX + kbd.length * TOOLTIP_EST_KBD_PER_CHAR_PX : 0)
		);
		tip = {
			label,
			kbd: kbd ?? null,
			x: clampCenter(rectMidX(rect), estWidth, getViewport().width),
			y: below ? rect.bottom + TOOLTIP_GAP_PX : rect.top - TOOLTIP_GAP_PX,
			below
		};
		// The tip's own text, threaded into the description gate. `label` is the
		// rendered tip text and `kbd` is the chip beside it, and the two together
		// are what the reader hears — so the "does this restate the name?"
		// comparison has to see both.
		linkTarget(el, label, Boolean(kbd));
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
		// The same guarded `dataset` read `placeTip` documents below, and on the
		// SAME handler path — which is why it is guarded here too: guarding only
		// the function that consumes the attributes would leave the throw on the
		// line above it. `tipTargetFrom` casts its `closest('[data-tip]')` result to
		// `HTMLElement`, and a match need not be one (a `math` element carries
		// `data-tip` and has no `dataset`), so the read is a `TypeError` on the
		// `pointerover`/`focusin` path.
		let label: string;
		try {
			label = el.dataset.tip ?? '';
		} catch {
			// Benign by design: an unreadable target has no label, so there is no
			// tip to show for it. Recoverable — the next pointer event over a
			// readable target shows that one — and no log, because what is lost is
			// a hover hint and nothing else.
			return;
		}
		// Empty labels (a bare data-tip="" or a kbd-only marker) would render
		// an empty bubble — skip them instead of flashing chrome. Inert
		// ancestors (pre-mount toolbar) never show tips.
		if (!label.trim()) return;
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
