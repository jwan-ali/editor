// The transaction counter the floating surfaces depend on.
//
// WHY IT EXISTS. Two `$derived`s in `ContextBubble.svelte` read the EDITOR — not
// Svelte state: `tableActions` asks `editor.isActive('table')`, and `headerState`
// asks `caretHeaderPressedState(editor)`, which walks the caret row's cells.
// Neither is a reactive read, and nothing in Svelte's graph changes when the
// caret does, so neither recomputes when the caret moves.
//
// It is a COUNTER rather than a version object or a re-read of the editor
// because none of these consumers need the value — they need to be INVALIDATED,
// and a `$state` number read inside a `$derived` is exactly that with no
// per-consumer re-derivation logic.
//
// It is bumped from the editor's own rAF-coalesced per-transaction refresh
// (`mount-editor.ts`'s `scheduleUiRefresh`), which is the same frame in which the
// toolbar and the bubble re-read the document. So a consumer that depends on this
// cannot be showing a frame the rest of the chrome has already passed.
//
// See docs/details/editor-bubbles.md §The caret tick.

/** How many times the editor's caret-affecting state has been re-read. */
export type CaretTick = number;

export function createCaretTick() {
	let tick: CaretTick = $state(0);

	return {
		get tick(): CaretTick {
			return tick;
		},
		/**
		 * Record that the editor moved. Cheap and unconditional: the alternative —
		 * a compare against the previous selection — is a second copy of the change
		 * detection `refreshContextMenu` and `readToolbar` already perform, and a
		 * missed bump is a stale bubble, which is the failure this exists to remove.
		 */
		bump(): void {
			tick++;
		},
		/** Teardown. The counter is plain `$state` with no timer or observer, so
		 * there is nothing to release — the method exists so the store matches the
		 * shape every other store in this family has, and so a future field with a
		 * resource has an obvious home. */
		destroy(): void {
			tick = 0;
		}
	};
}

export type CaretTickState = ReturnType<typeof createCaretTick>;
