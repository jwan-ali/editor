// One home for the module's "run this later, once" idiom — the TIMEOUT
// counterpart to `raf-coalesce.ts`.
//
// `raf-coalesce.ts` owns frames; nothing owned timeouts, so roughly eight sites
// hand-rolled the same two lines — `if (timer !== undefined) clearTimeout(timer)`
// then reassign — and a few of them came in byte-identical PAIRS inside one
// file (the hover tracker's open and grace timers, the tooltip's delay, the
// find bar's debounce, the image picker's fallback/ceiling/focus-grace trio,
// `upload.ts`'s two fetch/ceiling timeouts). The pairs are the part worth
// removing: they are the same code written twice in the same scope, so a fix to
// one is a silent miss on the other.
//
// (`ContextBubble`'s measure and viewport passes are NOT in that list — they are
// FRAMES, and `raf-coalesce.ts` enumerates them as its own. The upload state's
// status fade is ONE timer that re-arms itself from its own callback, not a
// pair. Both were wrong here, and an audit following the pointer would have
// gone looking for timeouts that do not exist.)
//
// This is deliberately a HANDLE, not a coalescer. A timeout site does not
// collapse a burst — it replaces — so there is nothing to coalesce, and the
// only invariant worth having is that a `clear()` on an already-fired or
// never-armed timer is a no-op rather than a throw, and that `destroy()` is
// idempotent. That is also the structural difference from `raf-coalesce.ts`:
// that one carries a pending flag and a `destroyed` latch, because "at most
// once per frame" is a claim that has to be enforced, and this one has neither
// to enforce.
//
// A single shared handle would be wrong here: the sites are unrelated timers
// with unrelated lifetimes, so they each own one. What they share is the
// clearing discipline, which is what this type expresses.

type TimeoutHandle = {
	/** Arm `fn` after `ms`, replacing and clearing any pending call. */
	set: (fn: () => void, ms: number) => void;
	/** Drop the pending call. Safe when nothing is armed, and after firing. */
	clear: () => void;
	/** `clear()` + refuse all future arming. Idempotent — the teardown verb. */
	destroy: () => void;
	/** Whether a call is currently armed (test seam). */
	readonly pending: boolean;
};

export function createTimeout(): TimeoutHandle {
	let handle: ReturnType<typeof setTimeout> | undefined;
	let destroyed = false;
	// The clearing discipline, ONCE. `clear` and `destroy` are the same two
	// statements plus a latch, and the file's own header calls a byte-identical
	// pair inside one scope "the part worth removing" — which it then
	// reproduced here, one level down. A teardown that gained an extra line
	// (a second handle, a condition) would have to be written twice, and the
	// copy is the one that rots.
	const clear = () => {
		if (handle !== undefined) clearTimeout(handle);
		handle = undefined;
	};
	return {
		set(fn, ms) {
			if (destroyed) return;
			// Replace, never stack: an arming site that forgot to clear first
			// would end up running its callback N times, and for the hover
			// tracker that means a forced layout plus a fresh bubble identity
			// per `showDelay` for as long as the pointer rested there.
			clear();
			handle = setTimeout(() => {
				// Cleared here, not only by `clear()`: a fired timer is no
				// longer pending, and leaving the handle set would make the next
				// `set()` clear an already-fired id and report `pending` true.
				handle = undefined;
				if (destroyed) return;
				fn();
			}, ms);
		},
		clear,
		destroy() {
			destroyed = true;
			clear();
		},
		get pending() {
			return handle !== undefined;
		}
	};
}

/**
 * Start a promise nobody is waiting on, and make sure it cannot become an
 * unhandled rejection.
 *
 * The module's rule was `void p().catch(() => {})`, written out at ten sites in
 * six files — and the ten are the problem, not the fix. Each one is a `void`
 * (which reads as "I don't care about this value") chained to a `.catch(() => {})`
 * (which reads as "I checked and decided this is fine"), and a reader has to read
 * both halves to know the contract. Worse, the pair is not symmetric: the two
 * arms are independent, so dropping either one compiles, and `void p()` alone is
 * an unhandled rejection the moment `p` rejects.
 *
 * `defer.test.ts` fences that by COUNTING — a file's `void`s must not outnumber its
 * `.catch(`s — which is honest about not being able to see where a chain ends, but
 * it is satisfied by unrelated code: a file with one handled and one bare `void`
 * only fails because the counts happen to differ, and a site that writes
 * `.then(f)` with a handler further down reads as covered whichever way it goes.
 *
 * One function makes the balance unrepresentable. It is the counterpart to
 * `createTimeout`, which owns the TIMEOUT end of the same idea: both exist so a
 * site that wants "fire this and move on" says so once instead of restating the
 * pairing, and this one carries the guarantee in its type — there is no way to
 * spell it without the handler.
 *
 * The handler is deliberately empty. Every current caller is genuinely
 * best-effort: a focus attempt on a torn-down editor, an upload that outlived its
 * component, a menu that mounted into a detached node. Those are the module's
 * documented RECOVERABLE-BY-DESIGN cases, and `upload.ts` already says so where
 * its `uploadAndInsertFiles` can reject. Anything that needs to REPORT belongs in
 * a status row, not here — this function's contract is that the failure is
 * dropped, so a caller that needs to know must not use it.
 */
export function fireAndForget(promise: Promise<unknown>): void {
	promise.catch(() => {
		// Intentionally empty — see the docstring. A rejection here is a
		// recoverable-by-design teardown race, and the module's policy is to carry
		// on rather than log. The `void` is the assertion that this is
		// intentional rather than an oversight; without it the helper's own
		// `catch` would read as the whole story.
	});
}

/**
 * The module's ONE logging policy, from `docs/editor.md`'s "Repairs and
 * degradation":
 *
 * > Every swallowed `catch` needs a named benign cause, and "it threw" is not
 * > one. The judgement each time is whether the failure is RECOVERABLE-BY-DESIGN
 * > (the module's default) or DEGRADES-SILENTLY-AND-FOREVER (a panel that never
 * > focuses, a node stranded in the DOM, a listener never released). **Only the
 * > second earns a log, and a log in DEV only.**
 *
 * So this is DEV-only, always. Two reasons the two halves are load-bearing:
 *
 * - **DEV only**, because a failure on a hot path is a failure per keystroke.
 *   `callHostCallback` wraps `onUpdate`, "which is called on every commit", so a
 *   host handler that throws used to emit one unguarded `console.error` per
 *   keystroke in production, forever. That is not diagnostics; it is console spam
 *   that trains every reader to ignore the console, and it buries the first
 *   occurrence of the config mistake that caused it.
 * - **Only the second kind**, because the first is documented as best-effort and
 *   already reported through a surface the user can see: a failed mount renders
 *   the `role="alert"` Retry row, a failed upload writes the status row, a
 *   rejected document goes out through `onContentError`. Logging those again here
 *   would be a SECOND report of a thing that was reported.
 *
 * The `warnOnce` family in `editor-menus.ts` is the third answer to "how should
 * this module log", and it is DEV-gated too — hence this seam rather than a
 * fourth spelling.
 */
export function reportDegradation(label: string, error?: unknown): void {
	if (!import.meta.env.DEV) return;
	if (error === undefined) console.error(`Editor: ${label}`);
	else console.error(`Editor: ${label}`, error);
}

/**
 * Call a HOST callback, containing whatever it throws.
 *
 * A host-supplied handler is the one place the module calls out of its own
 * control, and a throw from it must not take down the editor: `onUpdate` is
 * called on every commit, `onError` on every failed upload, `onContentError` on
 * every rejected document. Three sites wrote the same five lines with one
 * string changed, and each reasoned separately about why the containment is
 * right — which is the shape `state/defer.ts`'s own header calls out as "the
 * same code written twice in the same scope, so a fix to one is a silent miss on
 * the other".
 *
 * So the containment lives here once, and each site names its own failure in
 * `label` — which is the part that genuinely differs, and the part a reader needs
 * to see in the log rather than infer.
 *
 * Not `fireAndForget`: that is for a PROMISE whose rejection is dropped, and its
 * contract is that the failure is never reported. This one reports — through
 * {@link reportDegradation}, so the module has ONE logging policy rather than a
 * per-site decision about `import.meta.env.DEV`.
 */
export function callHostCallback(label: string, callback: () => void): void {
	try {
		callback();
	} catch (error) {
		reportDegradation(`${label} failed.`, error);
	}
}

/**
 * The teardown LATCH every store in `state/` that holds a resource owns, as a
 * handle rather than as a bare `let destroyed` it re-declares and re-checks.
 *
 * Nine stores carried the same three statements — `let destroyed = false`, an
 * `if (destroyed) return` at each entry point, and `destroyed = true` in the
 * teardown — and the copies had already diverged in three ways that mattered:
 *
 *  - **idempotence.** Only `copy-flash.svelte.ts` guarded its `destroy()`
 *    against a second call. The other eight re-ran their bodies, which is why
 *    `hover.ts` could `clearTimers()` and then `destroy()` the two timers
 *    `clearTimers` had already cleared.
 *  - **presence.** `find.svelte.ts` had no boolean at all — it used `openEpoch`
 *    as its latch — so a reader scanning the family for the rule found nothing
 *    to check. `table-grid.svelte.ts` had a `destroy()` and no latch at all,
 *    which is worse: its `insertTableFromGrid` still reached
 *    `focusedChain(editor).insertTable(...)` after teardown.
 *  - **naming.** `destroyed: true` set at the TOP of a teardown makes the
 *    releases below it no-ops, and `panel.svelte.ts` has a long comment on why
 *    its own order is the only one that works. That reasoning belongs beside the
 *    mechanism, not re-derived per store.
 *
 * The handle is deliberately the SMALLEST thing that removes those three
 * differences and nothing else. It is not reactive: `destroyed` is read inside
 * imperative entry points and callbacks, never rendered, and making it `$state`
 * would put a proxy behind every one of those reads for no benefit. `close()`
 * returns whether it actually closed, so a caller that needs to release
 * *conditionally* on being first can say so instead of guessing.
 *
 * Order still belongs to the CALLER — see `panel.svelte.ts` for the case where
 * the latch has to be closed LAST, after a release that would otherwise be
 * refused. What this removes is the re-declaration, not the decision.
 */
export type Latch = {
	/** Whether teardown has happened. Read inside entry points and callbacks. */
	readonly closed: boolean;
	/**
	 * Refuse if already torn down; otherwise report that the caller may proceed.
	 *
	 * `if (!latch.guard()) return;` is the whole entry-point discipline, and it
	 * reads as the refusal it is rather than as a bare boolean test a reader has
	 * to interpret.
	 */
	guard(): boolean;
	/** Tear down. Idempotent; returns `true` only for the call that closed it. */
	close(): boolean;
};

export function createLatch(): Latch {
	let closed = false;
	return {
		get closed() {
			return closed;
		},
		guard() {
			return !closed;
		},
		close() {
			if (closed) return false;
			closed = true;
			return true;
		}
	};
}
