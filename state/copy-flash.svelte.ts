import { COPY_FLASH_MS } from '../clipboard';
import { createLatch, createTimeout } from './defer';

/**
 * A CONFIRMATION FLASH: a keyed payload shown for a fixed window, then retired.
 *
 * It began as two surfaces' worth of hand-written state — `ContextBubble`'s copy
 * / copy-link buttons, and a copy-markdown confirmation bar in `Editor.svelte`'s
 * readonly view that has since been removed from the shell. Only the bubble
 * survives, so this is a ONE-surface store today, and the second one is the reason
 * it is a store rather than three local `$state` fields: `state/defer.ts`'s header
 * names "the same code written twice in the same scope, so a fix to one is a
 * silent miss on the other", and the `removeEventListener` half of that lesson is
 * why a timer handle is worth retiring at all. `internals.ts` re-exports it so a
 * host building a second copy affordance reuses the window rather than
 * hand-rolling another one — which is also why it stays on that seam with a single
 * in-tree caller.
 *
 * ## What is shared, and what deliberately is not
 *
 * Shared: the window, its retirement, the rule that re-flashing REPLACES rather
 * than stacks, and the `destroy()` latch. Not shared: the PAYLOAD, and the test
 * for whether the live flash still belongs to what the reader is looking at.
 *
 * That split is the point rather than a limitation. The payload is the anchor
 * identity (a link's href, an image's src, or a selection range), because a flash
 * must not survive the user scrolling to a different target — a copy confirmation
 * on the wrong link is worse than no confirmation. Collapsing it into a fixed
 * shape would mean inventing a field only one caller reads, which is the same
 * "component with eleven boolean props" trap `BubbleShell` documents, so a second
 * surface with no anchor to track would pass a different `T` rather than a
 * second shape.
 *
 * ## Members with no production caller
 *
 * `clear()` and `value` have none today — `ContextBubble` reads `valueFor` and
 * writes `flash`. They are kept because a second copy affordance (the bar that
 * used to live in `Editor.svelte`) needs exactly these two: retire early without
 * retiring the store, and read the envelope without an identity test. Recorded
 * here rather than deleted, because an unmentioned extra export on the `internals`
 * seam is the "exposed, unfenced entry" shape `viewport-watch.svelte.ts` removed
 * its own `readNow()` for; a named one with a stated reason is not.
 *
 * ## `$state.raw`
 *
 * The whole envelope is `raw`, because `ContextBubble` reads it on its hottest
 * render path (once per copy action, per render) and a proxy would cost a `get`
 * trap each time. The envelope is replaced wholesale and never field-written, so
 * there is nothing to gain from per-field tracking.
 *
 * `createTimeout` rather than a bare `setTimeout` is the module's rule and is what
 * lets {@link destroy} LATCH permanently — a flash armed by a copy that resolves
 * after teardown must not write back into a dead component.
 */
export function createCopyFlash<T>() {
	/** The live flash's envelope, or `null`. Replaced wholesale, never field-written. */
	let live = $state.raw<{ key: string; value: T } | null>(null);
	const timer = createTimeout();
	/**
	 * The store's OWN latch, because `createTimeout`'s is not enough on its own.
	 * `timer.destroy()` refuses to arm again, but `flash()` writes `live` BEFORE it
	 * calls `set()` — so a post-teardown flash left the store reporting a
	 * confirmation with no window behind it, which is the "reported live, retired
	 * forever" shape rather than a silent one. The latch is here so `destroy()`
	 * closes the whole store, not just its timer.
	 */
	const latch = createLatch();

	function flash(key: string, value: T) {
		if (!latch.guard()) return;
		// REPLACE, not coalesce: the second value's retirement is the one the user
		// waits out, so two independent windows would let the first expire and
		// retire the second — the confirmation vanishing early.
		timer.clear();
		live = { key, value };
		timer.set(() => {
			live = null;
		}, COPY_FLASH_MS);
	}

	function clear() {
		// Same guard as `flash()`, and for the same uniformity argument
		// `table-grid.svelte.ts` records: this write has no observable consequence
		// after teardown (`destroy()` already set `live` to `null`, and `$state.raw`
		// compares with `===`, so re-assigning `null` invalidates nothing) — which is
		// exactly why it would have survived without a behavioural test. Breaking
		// that uniformity here would mean one store in the family where the
		// post-destroy path is quietly different.
		if (!latch.guard()) return;
		timer.clear();
		live = null;
	}

	return {
		flash,
		clear,
		/** The live envelope, or `null`. Read the whole thing, then narrow. */
		get value() {
			return live;
		},
		/**
		 * The live payload IF it still belongs to what the reader is looking at,
		 * else `null`.
		 *
		 * This is the rule the module says is a CORRECTNESS rule, not a
		 * convenience — "a copy confirmation on the wrong link is worse than no
		 * confirmation" — and it was being spelled at each consumer:
		 * `ContextBubble.copiedFor` re-wrote it as three checks (key, then the
		 * anchor element, then the anchor's "extra" identity), and
		 * `Editor.svelte` read the value and compared nothing. So the question
		 * had three answers, and the one living here — the copy structurally
		 * incapable of drifting — was the one with ZERO production callers,
		 * while the two that shipped could each be fixed independently of it.
		 *
		 * Hence a store-owned predicate with the surface-specific part supplied as
		 * a callback: the key test and the null test live here once, and each
		 * caller contributes only what only it knows (its anchor element and its
		 * own identity). A surface with a single action and no anchor omits the
		 * callback — which is why it is optional rather than a field every
		 * payload would have to carry.
		 *
		 * `T` is expected to be non-nullable: `null` is this method's own "no
		 * live flash" answer, so a payload that could legitimately BE null could
		 * not be told apart from "nothing is showing".
		 */
		valueFor: (key: string, identity?: (value: T) => boolean): T | null => {
			if (live === null || live.key !== key) return null;
			if (identity && !identity(live.value)) return null;
			return live.value;
		},
		/**
		 * Permanent. Not `cancel()`: this belongs on a real teardown, and the
		 * difference is the module's "pick the verb, not just the helper" rule — a
		 * `cancel()` here would let a later `flash()` re-arm a timer whose owning
		 * component is gone.
		 */
		destroy() {
			// `close()` IS the idempotence guard, and reports whether it was the
			// call that closed — so a second `destroy()` releases nothing.
			if (!latch.close()) return;
			timer.destroy();
			// The state goes too, not just the timer: a store reporting a live
			// confirmation with nothing left to retire it is the one shape a teardown
			// must not leave behind.
			live = null;
		}
	};
}
