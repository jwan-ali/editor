// Reactive viewport tracking for the module's floating surfaces.
//
// ## Why this is a module
//
// Three surfaces need to know the viewport as REACTIVE state, because each one
// derives a clamped coordinate from it and a `$derived` cannot track a plain
// function call. `ContextBubble` and `TableHandles` each wrote the whole thing
// out: a `vw`/`vh` pair seeded from one `getViewport()` snapshot, a
// `window.resize` listener, a `listenOnVisualViewport` pair, a
// `createRafCoalescer` around the read, and an `AbortController` to release the
// two halves. Roughly forty lines, twice, and the two had already diverged —
// one tracked a `viewportH` and clamped Y against it, the other tracked only a
// width and let its flip correction own the vertical decision. That divergence
// is per-surface (it is a real UX difference) and it lived inside a block that
// was otherwise a copy.
//
// What is NOT here, and why:
//
//   - **The measurement.** Each surface measures itself for a different reason
//     and on a different trigger: `ContextBubble` re-measures on a content key
//     (card ↔ form ↔ action row) and on a ResizeObserver, `TableHandles`
//     re-measures when a bubble opens, and the tooltip re-clamps from
//     `TooltipOverlay`'s own effect. A shared trigger would be a shared
//     decision, so `measure` is a primitive the callers drive.
//   - **The per-surface clamp arithmetic.** `clampCenter` is already shared
//     (`placement.ts`), and the vertical rules genuinely differ.
//
// So this owns exactly one thing: the subscription, the snapshot, and the
// rAF-coalesced read that keeps them in step. Everything a surface decides about
// what to DO with the viewport stays at the surface.

import { listenOnVisualViewport } from '../menu-dom';
import { getViewport } from '../placement';
import { createRafCoalescer } from './raf-coalesce';

export function createViewportWatch() {
	// ONE snapshot per read, not two: `getViewport()` re-reads
	// `window.visualViewport` and re-rounds on every call, so reading `.width`
	// and `.height` separately could disagree mid keyboard-animation and hand a
	// surface a viewport no single moment had. Seeded eagerly so the first render
	// clamps against something finite — a `$derived` reading `0` would take the
	// "wider than the viewport" branch of every clamp and pin to the margin, and
	// the surface would jump once the first resize arrived.
	const initial = getViewport();
	let viewportWidth = $state(initial.width);
	let viewportHeight = $state(initial.height);

	// The ONE measure of this surface, and the ONE rAF for it.
	//
	// Coalesced because both inputs burst: a `resize` can fire several times in
	// a frame, and `visualViewport` fires again for every step of a mobile
	// keyboard animation. Both are re-reads of a viewport nobody can see change
	// twice within a frame, so the last one wins and the middle ones cost nothing.
	const coalescer = createRafCoalescer();
	// The visual-viewport half is `listenOnVisualViewport`, which owns the capture
	// AND the release from the same object — re-reading `window.visualViewport` at
	// teardown (minutes or navigations later) can target a different object and
	// the removals would silently miss. The controller joins the pair to a
	// `window.resize` listener, which needs no helper of its own.
	const listeners = new AbortController();
	const releaseViewport = listenOnVisualViewport(sync, undefined, listeners.signal);

	function sync() {
		coalescer.schedule(() => {
			const vp = getViewport();
			viewportWidth = vp.width;
			viewportHeight = vp.height;
		});
	}

	if (typeof window !== 'undefined') {
		window.addEventListener('resize', sync, { signal: listeners.signal });
	}

	return {
		get width() {
			return viewportWidth;
		},
		get height() {
			return viewportHeight;
		},
		/**
		 * Re-read the viewport NOW, outside the frame, for a caller that is about
		 * to position something and cannot wait for one.
		 *
		 * The tooltip is the case that needs it: it positions from an event
		 * handler on the very frame the pointer crossed a control, and a frame of
		 * latency there is a frame the pill is visibly stale. It cancels the
		 * pending frame rather than racing it, which is `cancel` and not
		 * `destroy` — the subscription survives, and the frame it cancels is one
		 * whose result is already in hand.
		 */
		readNow() {
			coalescer.cancel();
			const vp = getViewport();
			viewportWidth = vp.width;
			viewportHeight = vp.height;
			return vp;
		},
		destroy() {
			// Order matters only in that the coalescer's latch has to be set before
			// anything can schedule a frame, and `abort()` is synchronous — so it
			// releases both halves, and `releaseViewport` is then a no-op by its own
			// idempotence rather than a second mechanism.
			coalescer.destroy();
			listeners.abort();
			releaseViewport();
		}
	};
}

export type ViewportWatch = ReturnType<typeof createViewportWatch>;
