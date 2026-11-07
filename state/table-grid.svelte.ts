// Table size picker state — 10×10 Word-style grid.

import type { Editor } from '@tiptap/core';
import { handleEscape, isNavKey, isRovingNavKey } from '../roving';
import { liveEditor } from '../panel-focus';

import { focusedChain } from '../menu-dom';
import { createLatch, reportDegradation } from './defer';
export const TABLE_GRID_SIZE = 10;
export const TABLE_GRID_CELLS = Array.from({ length: TABLE_GRID_SIZE }, (_, i) => i);

// Hoisted (not per keydown): the arrow→delta map never changes.
const GRID_STEP: Record<string, [number, number]> = {
	ArrowUp: [-1, 0],
	ArrowDown: [1, 0],
	ArrowLeft: [0, -1],
	ArrowRight: [0, 1]
};

// The "not an arrow key" answer. Hoisted with the map so a non-arrow keydown
// does not allocate a fresh tuple on every press.
const NO_STEP: [number, number] = [0, 0];

// 1-based cell index → 1-based cell index. Clamped, never wrapped (see the
// arrow branch): a spatial grid that jumps edge to edge reads as a bug.
//
// The non-finite guard is the same rule `roving.ts`'s `wrapIndex` states
// ("`-1` on empty/non-finite, never a bogus `0`"), and without it `clampCell(NaN)`
// is `NaN` — `Math.min(10, NaN)` is `NaN` and the `Math.max` does not save it —
// so the two `querySelector` calls below become `[data-row="NaN"]` and match
// nothing.
//
// The guard stays for the two reasons that are actually load-bearing:
// `createTableGridState` is on the `internals` seam, so a rewiring host's own
// cursor driver can pass anything; and matching `wrapIndex`'s rule is what keeps
// the two clamps one rule rather than two that agree by hand.
export function clampCell(v: number): number {
	if (!Number.isFinite(v)) return 1;
	// Truncated, not only clamped: a fractional cursor fails every cell's
	// `tabindex` compare, leaving the grid with no tab stop at all.
	return Math.max(1, Math.min(TABLE_GRID_SIZE, Math.trunc(v)));
}

/**
 * The address ONE cell, in the selector shape the grid's markup uses.
 *
 * Three sites build this string — the two keydown arms and `TableGrid`'s
 * focus-on-open — and a third that hard-codes `1,1` cannot be built from the
 * same expression the other two use.
 *
 * Exported because `TableGrid.svelte` needs it for its first-cell focus, and a
 * selector re-derived there is a selector that can drift from this one.
 */
export function gridCellSelector(rows: number, cols: number): string {
	return `[data-row="${rows}"][data-col="${cols}"]`;
}

/** Focus the cell at `rows`/`cols`, if the grid is bound. */
function focusCell(el: HTMLElement | null, rows: number, cols: number): void {
	el?.querySelector<HTMLButtonElement>(gridCellSelector(rows, cols))?.focus();
}

export function createTableGridState(
	getEditor: () => Editor | null,
	/** Scoped closer: closes the slot ONLY while this grid still owns it.
	 * A keydown can land in the frame after a panel swap (Svelte unmounts the
	 * displaced panel asynchronously), and an unscoped `closeMenu` would shut
	 * whatever panel took the slot. The shell wires `() => panel.closeIfMenu('table')`. */
	closeMenu: () => void,
	/**
	 * **Scoped to THIS grid's panel, and the shell has to wire it that way.**
	 *
	 * `handleEscape` closes and then focuses the trigger it is given,
	 * unconditionally. A getter answering for the CURRENT slot would therefore
	 * yank focus onto the panel that just REPLACED this grid, in exactly the
	 * frame the scoped closer exists to protect against: the close is refused
	 * (rightly) and the focus lands on the wrong panel's button anyway.
	 *
	 * `panelKeys` solves the same race at its own end by capturing the owner
	 * before acting; this is the other half of that answer.
	 */
	getOpenTriggerEl: () => HTMLElement | null
) {
	let tableGridEl = $state<HTMLDivElement | null>(null);
	// `$state.raw`, not `$state`: the preview is only ever replaced wholesale
	// (a fresh `{ rows, cols }` from the grid component or a hover reset) and
	// never mutated field-wise. The NaN guard on `row`/`col` below is another
	// reason not to hand a proxy to a value the grid may reject.
	let tableHover = $state.raw<{ rows: number; cols: number } | null>(null);
	// Teardown latch, the one the other stores in this directory carry, and
	// EVERY exported writer below is guarded by it. Without it, a keydown
	// landing after teardown would reach `focusedChain(editor).insertTable(...)`
	// and write a table into the document: nothing throws, nothing warns, and
	// the symptom is a table that appeared after the editor went away.
	//
	// Reachable rather than theoretical: `TableGrid`'s cells are buttons and the
	// panel slot tears down asynchronously, so a keydown in the frame after the
	// unmount is ordinary. `surface.test.ts` fences the SHAPE, because a
	// behavioural test would have to win a race to observe it.
	const latch = createLatch();

	/**
	 * The cursor writer for `tableHover`, and the compare is load-bearing.
	 *
	 * `$state.raw` compares with `===`, so replacing the object with an equal
	 * one still invalidates the signal — and `TableGrid.svelte` reads
	 * `tableHover` in `highlighted`, `isActive` and `tabindex` for all 100
	 * cells. There are two writers per cursor move: this store's keydown arm,
	 * and the target cell's own `onfocus`, which `focusCell` triggers
	 * synchronously by calling `.focus()`. Each wrote a FRESH literal with the
	 * same values, so every arrow press invalidated twice.
	 *
	 * The CELL is also a writer, and a components-only reading misses it:
	 * `TableGrid.svelte` calls `grid.setHover(rows, cols)` from the cell's
	 * `onmouseenter`. `onfocus` has to re-enter the guard because `focusCell`
	 * fires it after the store already moved; `mouseenter` has no such reason
	 * at all, so its only effect for a pointer that returns to the cell it just
	 * left — across the `.ed-tgrid-lbl` strip, or within the cell's own box —
	 * was to re-invalidate all 100 cells for an equal value.
	 *
	 * The exported `set tableHover` setter is a THIRD writer and delegates to
	 * `setHover`/`clearHover`, so the compare lives in one place and a future
	 * caller of the setter cannot bypass it.
	 *
	 * `TableHandles#setPreview` owns the same compare for the sibling
	 * `$state.raw` field, which is why this is that shape and not a new idea.
	 */
	function setHover(rows: number, cols: number) {
		if (!latch.guard()) return;
		// Clamped HERE, the single writer, rather than at each of the four call
		// sites: the cursor is the store's value, and an out-of-range one indexes
		// a cell that does not exist.
		const nextRows = clampCell(rows);
		const nextCols = clampCell(cols);
		if (tableHover && tableHover.rows === nextRows && tableHover.cols === nextCols) return;
		tableHover = { rows: nextRows, cols: nextCols };
	}

	/** Clear the cursor. A dedicated verb rather than `setHover(0, 0)`: a
	 * reset to null is not a cursor position, and routing it through the
	 * compare would invite a caller to "clear" by passing a value.
	 *
	 * Latched like `setHover`, so the family's invariant is uniform rather than
	 * "most members". To be precise about the cost: there is NO observable
	 * consequence — the write is only ever `null` and `tableHover` is
	 * `$state.raw`, so re-assigning `null` over `null` invalidates nothing — so
	 * `surface.test.ts` fences this one on SHAPE.
	 *
	 * The ordering constraint `destroy()` documents is unaffected — the guard
	 * reads the latch, and `destroy()` calls this BEFORE `latch.close()`, so its
	 * own release still runs. That ordering is what the guard makes
	 * load-bearing, and the fence asserts both together. */
	function clearHover() {
		if (!latch.guard()) return;
		tableHover = null;
	}

	/**
	 * Insert the table for `cursor`, or for the pointer preview when the caller
	 * names no cell.
	 *
	 * The parameter settles a question the two-cursor rule already answers
	 * everywhere ELSE. `TableGrid.svelte`'s `onclick` sits inside the cell's own
	 * loop, so it knows exactly which cell the user activated — and for a
	 * keyboard user that is the FOCUSED cell, because Enter/Space is delegated
	 * to native button activation and the click therefore lands on the focused
	 * button rather than on whatever the resting pointer happens to be over.
	 * Reading the shared `tableHover` instead meant a keyboard user on cell
	 * (1,1) with the pointer wandering over (7,1) inserted a 7×1 table: the tab
	 * stop and the focus ring were on (1,1) and the insertion ignored them.
	 * Preferring the component's `roving` instead would break the mirror case — a
	 * mouse click after the pointer roamed — so the cell the event actually came
	 * from is the only input that is right in both.
	 *
	 * The keydown arm in `tableGridKeys` below passes nothing, and correctly so:
	 * it only runs when focus is on no button at all, so there is no focused cell
	 * and the preview IS the cursor.
	 */
	function insertTableFromGrid(cursor: { rows: number; cols: number } | null = null) {
		// Before the preview is read, and the one place the latch is load-bearing:
		// this is the only editor-MUTATING call in the state layer, so a
		// post-teardown keydown would insert a table rather than merely write a
		// stale highlight.
		if (!latch.guard()) return;
		const hover = cursor ?? tableHover;
		// Always clear the preview — even when there is no editor — so a
		// failed/early attempt never leaves a stale highlight.
		clearHover();
		const editor = liveEditor(getEditor());
		// A press that reaches here has already had its preview cleared, and this
		// panel has no status row — so a missing editor was a silently dead click
		// on a panel that stayed open. `hover` alone stays silent: no cursor is a
		// legitimate no-op (a keydown on the panel's own chrome).
		if (!editor) {
			reportDegradation('table insert failed — no live editor.');
			return;
		}
		if (!hover) return;
		// Clamped, like both arms in `tableGridKeys`, and this is the no-cursor
		// arm — reachable from the keydown handler below, where the event target is
		// not a cell. Passing `NaN` straight through is what `clampCell` is for,
		// because the other arm's cost of it is a `[data-row="NaN"]` selector that
		// matches nothing, whereas here it would reach `insertTable` as the actual
		// ARGUMENTS.
		const rows = clampCell(hover.rows);
		const cols = clampCell(hover.cols);
		// The one editor-mutating `.run()` in the state layer, and it is guarded
		// above: a throw here escapes through Svelte's event dispatch with
		// the panel already open and the preview gone.
		try {
			if (focusedChain(editor).insertTable({ rows, cols, withHeaderRow: true }).run() === false)
				return;
		} catch (error) {
			reportDegradation('table insert failed.', error);
			return;
		}
		closeMenu();
	}

	/**
	 * The elements whose keystrokes belong to the field, not to the panel —
	 * `TableGrid`'s typed size form is the only one today. `tagName` is uppercase
	 * for HTML elements, which is what the test matches.
	 */
	const INPUT_TAG = /^(INPUT|TEXTAREA|SELECT)$/;

	function tableGridKeys(e: KeyboardEvent) {
		if (!latch.guard()) return;
		// `getOpenTriggerEl` is SCOPED to this panel (see its parameter note), so a
		// keydown landing after the slot changed hands gets `null` and
		// `handleEscape`'s unconditional `trigger?.focus()` focuses nothing.
		if (handleEscape(e, closeMenu, getOpenTriggerEl())) return;
		// A FIELD in the panel owns every other key: the arrows move the caret
		// inside the size inputs, Enter submits their form, and Tab leaves them.
		// The navigation below is for the grid's BUTTONS, and stealing a key from a
		// number input makes the typed path unusable.
		//
		// The TAG, not `closest('input, …')`: a keydown lands on the FOCUSED
		// element, which is the field itself, so an ancestor walk would only add a
		// selector to keep in step with the markup.
		// ONE normalized target: a keydown lands on the FOCUSED element, and every
		// branch below asks about that same node.
		const target = e.target as HTMLElement | null;
		if (INPUT_TAG.test(target?.tagName ?? '')) return;
		if (e.key === 'Tab') {
			// A cell's Tab advances into the typed form — closing here made the
			// panel's keyboard alternative unreachable. Anywhere else in the panel
			// it is the shared dismissal, and the fields return above.
			if (!target?.closest?.('button.ed-tcell')) closeMenu();
			return;
		}
		if (e.key === 'Enter' || e.key === ' ') {
			// Native button activation already clicks: let it win on button
			// targets so Enter/Space doesn't insert twice (keydown insert +
			// queued native click after closeMenu unmounts the grid).
			if (target?.closest?.('button')) return;
			e.preventDefault();
			insertTableFromGrid();
			return;
		}
		// `isRovingNavKey`, the shared key-set + modifier exemption. This grid
		// needs its own CLAMPED math (a spatial grid that wraps reads as a bug,
		// unlike menu roving) so it cannot call `handleMenuKeys` — but the
		// question "is this a navigation key we own?" must still have one answer.
		// Enumerating the keys by hand here, against roving's prefix match, is how
		// a future navigation key would get the exemption in every panel and be
		// silently stolen here.
		if (isNavKey(e) && !isRovingNavKey(e)) return;
		const [dr, dc] = GRID_STEP[e.key] ?? NO_STEP;
		// The focused cell, read once: `Home`/`End` and the arrow path below
		// both want it, and spelling this expression twice in one function is
		// how they would drift.
		// The CELL, not any button: the panel's typed-size form has its own
		// controls, and a key landing on one must not be read as a grid cursor.
		const cell = target?.closest?.('button.ed-tcell') as HTMLElement | null;
		if (!dr && !dc) {
			// Spreadsheet parity with the other floating surfaces (Home/End):
			// jump to the first/last column of the current row. The row comes
			// from the FOCUSED cell, so a pointer resting on cell (7,1) while
			// the keyboard sat on (3,3) sends `End` to row 3, not to a row the
			// keyboard user never navigated to (the preview is written by
			// `onmouseenter`, with no focus involved). Only when the key landed
			// on no cell at all — nothing focused yet, so the preview is the
			// only cursor that exists — does the hover row stand in.
			if (e.key === 'Home' || e.key === 'End') {
				// A BUTTON that is not a cell owns its own Home/End: falling through
				// to the hover cursor below would read its missing `data-row` as "no
				// cursor yet" and move focus out of the typed form into the grid.
				if (!cell && target?.closest?.('button')) return;
				const focusedRow = cell ? Number(cell.dataset.row) : Number.NaN;
				const row = Number.isFinite(focusedRow)
					? clampCell(focusedRow)
					: clampCell(tableHover?.rows ?? 1);
				e.preventDefault();
				const nextCols = e.key === 'Home' ? 1 : TABLE_GRID_SIZE;
				setHover(row, nextCols);
				focusCell(tableGridEl, row, nextCols);
			}
			return;
		}
		// Nothing to move: do NOT consume the key. `preventDefault()` belongs
		// BELOW the guard, because a keydown handler that swallows a key it did
		// not act on takes it away from the browser (and to any other listener)
		// for nothing — the same defect `handleMenuKeys` had, where a null
		// container meant the arrows reported "handled" having moved no focus.
		// The `Home`/`End` branch above is the right model: it has a defined
		// answer for the no-cell case, so it can consume unconditionally, and
		// this one does not, so it must not.
		if (!cell) return;
		// Cells are 1-based (data-row/data-col). Clamped (not wrapped like menu
		// roving): a spatial grid that jumps from edge to edge on arrow keys
		// reads as a bug, not a shortcut. Non-cell targets carry no dataset —
		// without the guard the hover becomes {NaN, NaN} and clears the grid.
		const curR = Number(cell.dataset.row);
		const curC = Number(cell.dataset.col);
		if (!Number.isFinite(curR) || !Number.isFinite(curC)) return;
		e.preventDefault();
		const rr = dr !== 0 ? clampCell(curR + dr) : curR;
		const cc = dc !== 0 ? clampCell(curC + dc) : curC;
		setHover(rr, cc);
		focusCell(tableGridEl, rr, cc);
	}

	return {
		get tableGridEl() {
			return tableGridEl;
		},
		set tableGridEl(v: HTMLDivElement | null) {
			// The teardown guard every sibling entry point carries, and
			// `destroy()` orders it to matter: it nulls the field and THEN closes
			// the latch, so a `bind:this` unmount write landing between those two
			// statements must be refused like every other writer. A bound element
			// surviving teardown is a detached node the store still believes it
			// owns — which `tableGridKeys` and `focusCell` then operate on.
			if (!latch.guard()) return;
			tableGridEl = v;
		},
		get tableHover() {
			return tableHover;
		},
		set tableHover(v: { rows: number; cols: number } | null) {
			// Routed through the two verbs rather than assigned, because the
			// EQUALITY COMPARE is part of the value, not part of the writer. A
			// direct `tableHover = v` accepts an equal-valued replacement, and
			// `$state.raw` compares with `===`, so the write still invalidates the
			// signal and re-evaluates `highlighted`/`isActive`/`tabindex` across
			// every one of the grid's 100 cells for a value that had not changed.
			// `setHover`'s docstring calls that compare load-bearing.
			if (v === null) clearHover();
			else setHover(v.rows, v.cols);
		},
		setHover,
		clearHover,
		insertTableFromGrid,
		tableGridKeys,
		/**
		 * Release the preview and the bound element, then REFUSE every entry
		 * point above. The shell's `destroy()` fans out to
		 * toolbar/bubble/tooltip/find/panel, so a member with a hand-written reset
		 * here is the one state in `state/` with no disposer, and the moment it
		 * grows a timer the shell has no place to release it with no compile-time
		 * signal.
		 *
		 * LAST is the latch, and the order is the same one `panel.svelte.ts`
		 * records: the resets above must run while the store is still live,
		 * because `clearHover` is the mechanism doing the releasing.
		 */
		destroy() {
			clearHover();
			tableGridEl = null;
			latch.close();
		}
	};
}

export type TableGridState = ReturnType<typeof createTableGridState>;
