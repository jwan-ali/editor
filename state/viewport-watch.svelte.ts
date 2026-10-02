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

	function sync() {
		coalescer.schedule(() => {
			const vp = getViewport();
			viewportWidth = vp.width;
			viewportHeight = vp.height;
		});
	}

	// The subscription, opened at CONSTRUCTION — and an earlier version of this
	// file moved it into an `$effect.root`, with a `flushSync()` to keep
	// "constructed ⇒ subscribed" true. **Both halves of that were reverted**, and
	// the reason is the most expensive lesson this file has:
	//
	//  - `$effect.root` creates a DETACHED root, so it did not fix the leak it was
	//    aimed at. A rewiring host that forgot `destroy()` still leaked; the only
	//    thing it changed was WHEN the listeners opened.
	//  - The `flushSync()` crashed the app. Both surfaces construct this store
	//    during RENDER, so the factory runs inside the effect mounting them, so
	//    the scheduler is already mid-flush — and `flushSync()` there re-enters
	//    the traversal it is already inside. The page died on mount with
	//    `RangeError: Maximum call stack size exceeded` from `get_adjustments`,
	//    on the KB page, before any editor interaction.
	//  - And the fence written for it was VACUOUS: mutating `flushSync` back in
	//    passed every test, because a test that constructs the factory at top level
	//    is never inside a flush. The crash needed a component tree each mounting
	//    during one flush, which no unit test in this file can express.
	//
	// So the claimed defect — a rewiring host forgetting `destroy()` — is
	// SPECULATIVE and not reachable from the shipped wiring, where both callers
	// pass it to `onDestroy`. The module's own rule is not to churn on a claim you
	// cannot observe; this one cost a mount-time crash to learn.
	//
	// The shape fence below is what remains, and it is honest about being a SHAPE
	// fence: it cannot see whether a `flushSync` here would recurse, only that one
	// is present.
	//
	// The visual-viewport half is `listenOnVisualViewport`, which owns the capture
	// AND the release from the same object — re-reading `window.visualViewport` at
	// teardown (minutes or navigations later) can target a different object and
	// the removals would silently miss. The controller joins the pair to a
	// `window.resize` listener, which needs no helper of its own.
	const listeners = new AbortController();
	const releaseViewport = listenOnVisualViewport(sync, undefined, listeners.signal);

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
		// This used to carry a `readNow()` escape hatch — "re-read NOW, for a
		// caller that is about to position something and cannot wait for one" —
		// under a docstring naming `tooltip.svelte.ts` as the consumer that needs
		// it. That file never imports this module; it calls `getViewport()`
		// directly at two sites. So the seam had zero production callers, zero
		// tests, and a justification that named a non-existent caller.
		//
		// It is the exact shape this module has been removing: an exposed,
		// unfenced entry whose rationale cannot be checked (`find.svelte.ts`
		// `flushFindTerm`, `context-menu.svelte.ts`
		// `refreshContextMenuDeferred`). Removing it also removed the reason this
		// file had no test file — see `viewport-watch.test.ts`, which now covers
		// the subscription, the one-snapshot-per-frame read, and the release.
		destroy() {
			// Order matters only in that the coalescer's latch has to be set
			// before anything can schedule a frame, and `abort()` is synchronous
			// — so it releases both halves: `abort()` drops the listener pair, and
			// the coalescer refuses anything already queued. `releaseViewport`
			// is then a no-op by its own idempotence rather than a second
			// mechanism.
			coalescer.destroy();
			listeners.abort();
			releaseViewport();
		}
	};
}

export type ViewportWatch = ReturnType<typeof createViewportWatch>;
