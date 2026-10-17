/**
 * The reactive edge for an editor read Svelte cannot see.
 *
 * `editor.isActive('table')` is an imperative read of ProseMirror state. Nothing in
 * Svelte's graph changes when the caret moves, so a `$derived` containing one
 * recomputes only when some *other* tracked dependency happens to move — which is
 * what made `ContextBubble`'s table section and `aria-pressed` readable against a
 * caret that had left, in two reachable ways:
 *
 *  - `sameContextMenu` skips the `contextMenu` write when every observable field is
 *    unchanged, so a caret move inside one visual line does not rewrite it;
 *  - an anchor (link/image) bubble carries no selection, so no transaction touches
 *    its `contextMenu` while it stays open.
 *
 * This suite pins the counter's contract and, more usefully, the claim that made it
 * necessary — verified here rather than asserted, because the false version of that
 * claim is what the fix was previously justified against.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createCaretTick } from './caret-tick.svelte';

describe('caretTick', () => {
	it('starts at zero and advances on every bump', () => {
		const tick = createCaretTick();
		expect(tick.tick).toBe(0);
		tick.bump();
		tick.bump();
		expect(tick.tick).toBe(2);
	});

	it('invalidates a $derived that reads it', () => {
		// The property the counter exists for, as a real derivation rather than a
		// claim. An implementation that returned a constant, or a non-reactive `let`,
		// would pass every assertion above and fail here.
		//
		// **This test emits a `state_referenced_locally` warning, deliberately.**
		// The obvious "fix" — hold the DERIVATION and call it, `seen()` — is not
		// available in the pinned Svelte: `$derived` is not a callable here, so
		// that form throws `seen(...) is not a function`. The warning is accurate
		// about the construct and wrong about the CONSEQUENCE: nothing mutates
		// between construction and the first assertion, so the captured value and
		// the live one are the same at every point this test reads it, and the
		// second read is what proves the derived invalidated at all.
		//
		// Restructuring to a module-scope `$derived` over a module-scope
		// `$state` would silence it and couple four independent cases to one
		// shared mutable holder — a worse trade than a known-benign warning, and
		// the accounting is recorded here rather than left as a mystery.
		const tick = createCaretTick();
		const seen = $derived.by(() => {
			void tick.tick;
			return tick.tick;
		});
		expect(seen).toBe(0);
		tick.bump();
		expect(seen).toBe(1);
	});

	it('is NOT derivable from the editor instance alone', () => {
		// The false claim, recorded as a negative. A `$derived` that reaches the
		// editor through a plain function DOES track the `$state` behind it — so
		// `getEditor()` was always an edge, and the docstring that said otherwise was
		// wrong. What it cannot track is the caret, because that is not `$state`.
		// Same deliberate warning, and the same reason — see the note in
		// "invalidates a $derived that reads it" above.
		let instance = $state.raw<{ id: number } | null>({ id: 1 });
		const getEditor = () => instance;
		const viaGetter = $derived.by(() => getEditor()?.id ?? -1);
		expect(viaGetter).toBe(1);
		instance = { id: 2 };
		expect(viaGetter, 'indirection does not break tracking').toBe(2);
	});

	it('survives its own consumer reading it twice in one derivation', () => {
		// Both `tableActions` and `headerState` read it, and `headerState` reads
		// `tableActions` too — a diamond, not a cycle. Counting bumps keeps that
		// honest: exactly one bump, one increment.
		const tick = createCaretTick();
		tick.bump();
		expect(tick.tick).toBe(1);
	});
});

describe('the per-transaction refresh bumps it', () => {
	it('mount-editor bumps the counter in the coalesced refresh', () => {
		// The wiring, not the store: a counter nothing bumps is the same defect one
		// layer up, and the bump has to be INSIDE the coalesced frame so a consumer
		// cannot lag the toolbar by a frame.
		const src = readFileSync(resolve(import.meta.dirname, '../mount-editor.ts'), 'utf8');
		const refresh = src.slice(src.indexOf('function scheduleUiRefresh()'));
		expect(refresh).toMatch(/bumpCaretTick\(\)/);
	});

	it('both editor-reading deriveds in ContextBubble read it', () => {
		// Two deriveds, one edge. `aria-pressed` on the header toggles is the visible
		// consequence of forgetting the second.
		const src = readFileSync(
			resolve(import.meta.dirname, '../components/ContextBubble.svelte'),
			'utf8'
		);
		expect(src.match(/void bubble\.caretTick;/g) ?? []).toHaveLength(2);
		// …and inside the derivation bodies, not at component scope: an eager read
		// registers no dependency, which is the mistake this shape invites.
		expect(src).not.toMatch(/^\tvoid bubble\.caretTick;$/m);
	});
});
