// Notion-style table handles — pure logic + commands. The Svelte component
// (TableHandles.svelte) renders whatever state `computeHandles` returns;
// keeping the math here makes it testable without a DOM.

import type { Editor } from '@tiptap/core';
import { bubbleFlipFor, rectMidX, rectMidY, TABLE_BUBBLE_HEIGHT_PX } from './placement';

import { focusedChain } from './menu-dom';
import { canHitTestFromPoint, elementFromPointFor, isDetached, selectElement } from './menu-dom';

// Re-exported for TableHandles.svelte: the bubble's flip decision lives with
// the other placement math, and the component shouldn't import placement.ts
// directly (its positioning is otherwise DOM-template work). Measured height
// wins when the caller has it (taller bubbles from custom menus mis-flip
// against the constant); the constant is the fallback before first render.
export const tableBubbleFlipsBelow = (
	openRect: { bottom: number; top?: number },
	measuredHeight: number | null = null
): boolean => bubbleFlipFor(openRect, measuredHeight ?? TABLE_BUBBLE_HEIGHT_PX);

export type HandleSide = 'row' | 'column';

export type HandlePosition = {
	side: HandleSide;
	/** 1-based row or column index the handle targets. */
	index: number;
	/** Viewport x/y of the handle's anchor point. */
	x: number;
	y: number;
	/** Row: anchor is the row's left edge; Column: anchor is the column's top. */
	horizontal: boolean;
};

export type CellGeometry = {
	row: number;
	col: number;
	/** Viewport rect of the cell's DOM element. */
	rect: DOMRect;
};

/** Viewport rect of a row/column band, as `targetBandRect` returns it.
 *
 * Named so the component's single preview writer (`TableHandles.svelte`'s
 * `setPreview`) does not restate the shape at its own declaration — a second
 * spelling of a four-field object literal is the thing that lets the writer
 * and the producer drift apart. */
export type BandRect = { x: number; y: number; w: number; h: number };

/** Shared empty set for tables with no merged cells — `hasSpans` lets the
 * hot scan path skip the span walk entirely in the common case. */
const EMPTY_OCCUPIED: ReadonlySet<number> = new Set<number>();
/** The empty row-list form of {@link EMPTY_OCCUPIED}, for the unspanned branch of
 * `headerPressedState` — which reads no set at all, so the sentinel only has to
 * be right, not cheap. */
const EMPTY_OCCUPIED_ROWS: readonly ReadonlySet<number>[] = [];

/** Whether any cell in the table spans, i.e. whether the logical-column walk
 * can differ from the DOM index at all. Cheap pre-check over the live
 * `HTMLCollection`, so the scan path stays O(cells) for unmerged tables.
 *
 * **Called on the per-`pointermove` path, and deliberately NOT cached.** An audit
 * flagged this as the module's perf invariant unmet — it is a rows×cells walk at
 * 60–120 Hz, and this file has removed the same scan twice for the same reason
 * (`pointerToCellByScan` called it per row, making the UNMERGED case O(rows ×
 * cells) per move; `caretCellInfo` was split so the pointer path would not carry
 * the cell scan at all). Two things were measured before declining the fix:
 *
 *  - **It is not the dominant term on that path.** Every pointer move over a table
 *    already forces a synchronous layout — `tableRect` in `onPointerMove`, then
 *    `cell.getBoundingClientRect()` and `targetBandRect`'s row rect — plus
 *    `cellAtLogicalColumn` → `occupiedColumnsBeforeRow`, which is the SAME kind of
 *    walk. A few dozen `colSpan`/`rowSpan` property reads next to a forced layout
 *    is not the cost that matters.
 *  - **There is no correct cache for it.** `spanned` flips false→true when the
 *    user merges cells, with NO change to the table element's identity, so a cache
 *    keyed on `handlesTableEl` goes stale silently and feeds wrong logical columns
 *    into `cellIndices` — a wrong handle, not a slow one. Threading it as a
 *    parameter was rejected too: `pointerToCell` has one production caller, and
 *    it is the pointer path, which by construction does not know the answer. A
 *    parameter no caller can fill is dead code, which this module rejects
 *    elsewhere.
 *
 * So the honest position is that this scan stays, and the next reader does not
 * have to re-derive the accounting to know it was considered. If the pointer path
 * ever stops forcing layout, revisit it then — and with a merge-aware invalidation
 * strategy, not an identity-keyed one.
 */
function hasSpans(tableEl: HTMLTableElement): boolean {
	for (let i = 0; i < tableEl.rows.length; i++) {
		const cells = tableEl.rows[i].cells;
		for (let j = 0; j < cells.length; j++) {
			const cell = cells[j];
			if ((cell.colSpan || 1) > 1 || (cell.rowSpan || 1) > 1) return true;
		}
	}
	return false;
}

/** Narrow an unknown node to a table cell. `HTMLTableCellElement` is
 * referenced through `typeof` so the check is a plain `false` outside a DOM
 * realm (a server import, a worker) rather than a `ReferenceError`; the
 * `nodeName` fallback is what a cross-realm cell (an iframe document, or
 * jsdom's separate window) actually needs, and it is the only thing that
 * justifies the assertion of the full cell interface. */
function asTableCell(dom: unknown): HTMLTableCellElement | null {
	if (typeof HTMLTableCellElement !== 'undefined' && dom instanceof HTMLTableCellElement) {
		return dom;
	}
	const name = (dom as Element | null | undefined)?.nodeName;
	return name === 'TD' || name === 'TH' ? (dom as HTMLTableCellElement) : null;
}

/** Logical columns already claimed by `rowSpan` cells in rows BEFORE `row`.
 *
 * `rowIndex` is a parameter, not something to look up: both callers already
 * have it (the hot `pointerToCellByScan` loop, and `logicalColumnIndex`'s
 * caller `caretCellInfo`), and deriving it here meant the `[...table.rows]`
 * spread + `indexOf` on every call — the exact allocation
 * `pointerToCellByScan`'s own comment says it exists to eliminate, and it is
 * left behind in the one function both of them call.
 *
 * `table` is the CALLER's table, not `row.closest('table')`. That re-derivation
 * was a second, independent answer to "which table are we resolving columns
 * against", and nothing forced the two to agree: `cellIndices` already took the
 * table as a parameter and then ignored it, so a caller holding table A's
 * element could have the span walk silently walk table B. Every caller here
 * already has the element in hand, so the parameter is free and the disagreement
 * becomes inexpressible. `null` (no table) degrades to "no occupied columns",
 * which is what a failed lookup produced before. */
function occupiedColumnsBeforeRow(
	table: HTMLTableElement | null,
	row: HTMLTableRowElement,
	rowIndex: number
): Set<number> {
	const occupied = new Set<number>();
	if (rowIndex < 0) return occupied;
	const rows = table?.rows;
	if (!rows) return occupied;
	for (let index = 0; index < rowIndex; index++) {
		let column = 0;
		for (const cell of rows[index].cells) {
			while (occupied.has(column)) column++;
			const rowSpan = cell.rowSpan || 1;
			if (rowSpan > rowIndex - index) {
				for (let offset = 0; offset < (cell.colSpan || 1); offset++) {
					occupied.add(column + offset);
				}
			}
			column += cell.colSpan || 1;
		}
	}
	return occupied;
}

/**
 * EVERY row's occupied-column set, in one walk.
 *
 * `occupiedColumnsBeforeRow` is correct but answers from scratch: each call
 * replays every row above the one asked about. Calling it per row — as
 * `headerPressedState` did on its spanned path — is therefore O(rows² × cells),
 * which is the cost that function's own comment claims to have cut. The
 * numbers quoted there (7,200 cell visits on a 30×8 table, "now 270 and 450")
 * were measured on a table with NO merged cells anywhere, so they describe the
 * unspanned branch only; the branch the comment was written about still paid
 * the quadratic, per keystroke, because the bubble's `headerState` derived
 * re-runs on every selection refresh.
 *
 * **Incremental, and the increment is what makes it equivalent.** A row `index`
 * is covered from above when `index + rowSpan - 1 >= rowIndex`, which is the
 * `rowSpan > rowIndex - index` test the per-row version spells. Carrying each
 * contributing row as a `{ columns, lastRow }` pair and expiring the ones whose
 * `lastRow` has passed reproduces that exactly, in one pass.
 *
 * The cursor walk uses the set as of the row being read, not a set that grows
 * as that row contributes — and the two are equivalent, because a row's own
 * contributions are always added at columns BELOW the cursor it has already
 * passed, so they can never trigger the `while (occupied.has(column))` skip.
 *
 * **Exported for its equivalence test, not for a host.** `headerPressedState`'s
 * optimisation is only safe if this agrees with `occupiedColumnsBeforeRow` on
 * every layout, and that claim is not checkable from the outside unless both are
 * reachable — so the test walks real rowspan/colspan tables through both and
 * asserts the same cell comes back. Same trade `resetGrammarMemo` makes.
 */
export function occupiedColumnsByRow(table: HTMLTableElement | null): Set<number>[] {
	if (!table) return [];
	const rows = table.rows;
	const out: Set<number>[] = [];
	// Rows above the current one whose rowspan reaches into it.
	let pending: { columns: number[]; lastRow: number }[] = [];
	for (let index = 0; index < rows.length; index++) {
		pending = pending.filter((entry) => entry.lastRow >= index);
		const occupied = new Set<number>();
		for (const entry of pending) for (const column of entry.columns) occupied.add(column);
		out.push(occupied);
		let column = 0;
		for (const cell of rows[index].cells) {
			while (occupied.has(column)) column++;
			const rowSpan = cell.rowSpan || 1;
			const colSpan = cell.colSpan || 1;
			if (rowSpan > 1) {
				const columns: number[] = [];
				for (let offset = 0; offset < colSpan; offset++) columns.push(column + offset);
				pending.push({ columns, lastRow: index + rowSpan - 1 });
			}
			column += colSpan;
		}
	}
	return out;
}

function logicalColumnIndexWith(
	occupied: ReadonlySet<number>,
	row: HTMLTableRowElement,
	cell: HTMLTableCellElement
): number {
	let column = 0;
	for (const current of row.cells) {
		while (occupied.has(column)) column++;
		if (current === cell) return column + 1;
		column += current.colSpan || 1;
	}
	return -1;
}

function logicalColumnIndex(
	table: HTMLTableElement | null,
	row: HTMLTableRowElement,
	cell: HTMLTableCellElement,
	rowIndex: number
): number {
	return logicalColumnIndexWith(occupiedColumnsBeforeRow(table, row, rowIndex), row, cell);
}

/**
 * `(rowIndex, logicalColumnIndex)` for a cell, taking the `hasSpans` answer
 * ONCE for the whole table.
 *
 * The span walk is what makes a logical column differ from the DOM index, and
 * it costs a `Set` plus a rows×cells walk. Without merged cells it can only
 * ever produce the identity mapping, so one `hasSpans` walk (allocation-free,
 * and short-circuiting on the first spanning cell) replaces it. Callers that
 * need several cells from the same table — `headerPressedState` asks one
 * question per row — pass the flag in and get O(rows) instead of O(rows² ×
 * cells).
 *
 * `hasSpans` is not memoised on the element on purpose: a merge changes the
 * cell count, and a stale cache here would silently mis-resolve which cell a
 * header toggle acts on. One linear scan per question is not worth that class
 * of bug.
 */
function cellIndices(
	tableEl: HTMLTableElement,
	row: HTMLTableRowElement,
	cell: HTMLTableCellElement,
	rowIndex: number,
	spanned: boolean
): { rowIndex: number; colIndex: number } | null {
	if (rowIndex < 0) return null;
	if (!spanned) {
		// No merged cells: logical column === DOM index + 1, exactly.
		const col = Array.prototype.indexOf.call(row.cells, cell);
		return col < 0 ? null : { rowIndex, colIndex: col + 1 };
	}
	const colIndex = logicalColumnIndex(tableEl, row, cell, rowIndex);
	return colIndex < 0 ? null : { rowIndex, colIndex };
}

export function cellAtLogicalColumn(
	row: HTMLTableRowElement,
	column: number,
	rowIndex?: number,
	/** Pre-built by {@link occupiedColumnsByRow}. Supplied by a caller that is
	 * already looping over a table's rows, so it pays for the sets once rather
	 * than once per lookup — which is the difference between O(rows × cells) and
	 * O(rows² × cells) on a table with merged cells. */
	occupied?: ReadonlySet<number>
): HTMLTableCellElement | null {
	// ONE `closest('table')`, and one "no table" answer. These were two calls,
	// and they disagreed: the first fell back to `[]`, the second to `null`. That
	// is the exact shape `occupiedColumnsBeforeRow`'s own docstring argues
	// against — "a re-derived table is a second, independent answer to which table
	// are we resolving columns against" — so the local is not tidiness, it is the
	// invariant. `row.closest` walks ancestors, so calling it twice for one
	// question is also the more expensive spelling.
	const table = row.closest('table');
	const index = rowIndex ?? Array.prototype.indexOf.call(table?.rows ?? [], row);
	const occupiedColumns = occupied ?? occupiedColumnsBeforeRow(table, row, index);
	let currentColumn = 0;
	for (const cell of row.cells) {
		while (occupiedColumns.has(currentColumn)) currentColumn++;
		const span = cell.colSpan || 1;
		if (column > currentColumn && column <= currentColumn + span) return cell;
		currentColumn += span;
	}
	return null;
}

/** The table's logical column count: the widest row once colspans are summed,
 * so a merged cell does not make the grid read narrower than it renders.
 *
 * A full rows×cells walk, which is why `caretCellInfo` below exposes it as a
 * LAZY getter: no hot-path caller reads it, and running it on every
 * rAF-coalesced bubble refresh and every `pointermove` is the cost that made it
 * lazy in the first place. */
function tableLogicalCols(tableEl: HTMLTableElement): number {
	let cols = 0;
	for (let r = 0; r < tableEl.rows.length; r++) {
		const cells = tableEl.rows[r].cells;
		let width = 0;
		for (let c = 0; c < cells.length; c++) width += cells[c].colSpan || 1;
		if (width > cols) cols = width;
	}
	return cols;
}

/** The caret's cell / row / table, resolved from the selection — the part
 * `caretCellInfo` and `caretTableEl` share. One `$from` walk, one `nodeDOM`
 * read, two `closest` calls; no index work and no `hasSpans`.
 *
 * Every read of `editor.state.selection` is guarded: this is the shared entry
 * for the caret-scoped probes, and each caller treats a null return as "no
 * caret in a table" rather than an error. A host that hands this a
 * partially-stubbed editor (or a `state` that has already been torn down
 * mid-destroy) must get that same null, not a TypeError through a
 * `$derived` — which Svelte reports as a swallowed console error and which
 * would blank the whole bubble. */
function caretContext(editor: Editor): {
	cellEl: HTMLTableCellElement;
	rowEl: HTMLTableRowElement;
	tableEl: HTMLTableElement;
} | null {
	let $from: {
		depth: number;
		node: (d: number) => { type: { name: string } };
		before: (d: number) => number;
	};
	try {
		$from = editor.state?.selection?.$from as typeof $from;
	} catch {
		return null;
	}
	if (!$from || typeof $from.node !== 'function') return null;
	// tiptap's schema: regular cells are `tableCell`, header cells are
	// `tableHeader` (not `tableHeaderCell` — that name matches nothing).
	for (let depth = $from.depth; depth >= 0; depth--) {
		const node = $from.node(depth);
		if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') {
			let cellDom: unknown;
			try {
				cellDom = editor.view.nodeDOM($from.before(depth));
			} catch {
				return null;
			}
			const cellEl = asTableCell(cellDom);
			const rowEl = cellEl?.closest('tr');
			const tableEl = cellEl?.closest('table');
			if (!cellEl || !rowEl || !tableEl) return null;
			return { cellEl, rowEl, tableEl };
		}
	}
	return null;
}

/**
 * The table element the caret is in, or `null` — the CHEAP half of
 * {@link caretCellInfo}.
 *
 * Split out because `TableHandles`' pointer path needs exactly this, on every
 * `pointermove`, and `caretCellInfo` puts a full `hasSpans` scan (every row ×
 * every cell) on top of it. The move path is not allowed to use
 * `caretCellInfo`'s answer as a cache — it has to keep re-deriving, because
 * "the caret left the table" is the one signal that owns the handle reset, and
 * a cached element would make the handles survive the caret. So the answer had
 * to get cheaper rather than cached: this is the liveness read, and it is
 * O(depth), not O(rows × cells).
 */
export function caretTableEl(editor: Editor): HTMLTableElement | null {
	return caretContext(editor)?.tableEl ?? null;
}

/** Find the table node + the cell the caret sits in. Returns null outside tables.
 * Note: geometry uses logical column spans for merged cells; a nonuniform
 * grid can still have ambiguous DOM geometry until the merge is split. */
export function caretCellInfo(editor: Editor): {
	tableEl: HTMLTableElement;
	/** The cell the caret is in — the element every caller actually wanted.
	 * Returned so they stop re-deriving it (`mergeOrSplitEnabled` walked the
	 * row a second time for its `colSpan`; `TableHandles` walked it for a rect). */
	cell: HTMLTableCellElement;
	/** 1-based */
	row: number;
	/** 1-based */
	col: number;
	rows: number;
	/** Did the table have any `rowSpan`/`colSpan` above 1? The walk
	 * `caretCellInfo` already performs to resolve the logical column, carried
	 * out so a caller that needs it a second time on the SAME table does not
	 * pay for it again — `headerPressedState` is the one that does, and it is
	 * on a per-keystroke path (the bubble's `headerState` derived depends on
	 * `contextMenu`, which the selection refresh replaces every keystroke).
	 * Still not a cache: it is a value for THIS call, not a fact about the
	 * element, so a merge cannot make it stale. */
	readonly spanned: boolean;
	/** Lazy: a full table walk. No production caller reads it on a hot path. */
	readonly cols: number;
} | null {
	const context = caretContext(editor);
	if (!context) return null;
	const { cellEl, rowEl, tableEl } = context;
	// Index loops over the LIVE collections. This runs on every rAF-coalesced
	// bubble refresh (via mergeOrSplitEnabled) and from the handle hover path,
	// so it allocates nothing: no `[...rows]` / `[...cells]` spread per call,
	// which is what copying the collections to index them would cost.
	const rowIndex = Array.prototype.indexOf.call(tableEl.rows, rowEl);
	// One `hasSpans` walk for the whole table, so the common unmerged case
	// skips the per-row `Set` walk entirely. Read once and carried on the
	// result, because the callers that go on to ask a second question about the
	// same table (`headerPressedState`) would otherwise walk every cell again.
	const spanned = hasSpans(tableEl);
	const indices = cellIndices(tableEl, rowEl, cellEl, rowIndex, spanned);
	if (!indices) return null;
	return {
		tableEl,
		cell: cellEl,
		row: indices.rowIndex + 1,
		col: indices.colIndex,
		rows: tableEl.rows.length,
		spanned,
		get cols() {
			return tableLogicalCols(tableEl);
		}
	};
}
/**
 * Which table axis a header action toggles, or `null` for any other id.
 *
 * DERIVED from {@link TABLE_BAND}'s own `side`, so it cannot name an id the band
 * record does not, and the two answers — "which bubble does this action belong
 * on" and "which axis is its pressed state" — are the same field read two ways.
 *
 * SINGLE home, beside `headerPressedState` (the thing it feeds) and `TABLE_BAND`
 * (the thing it reads). The module was answering this in three places — here, and
 * a hand-written `id → .row / .column` chain in each of `ContextBubble` and
 * `TableHandles` — and the drift was invisible: a rename or a third header-ish
 * action landed `aria-pressed` on the wrong axis, or dropped it, in one surface
 * and not the other. A duplicated definition is a shared definition that has not
 * been written yet.
 *
 * Narrower than {@link bandSideOf} on purpose: `deleteRow` is a row-band action
 * but it has no `aria-pressed` axis, so this returns `null` for it and the caller
 * renders no attribute. That is why it is not simply `bandSideOf`.
 */
export function headerAxisFor(id: string): TableBandSide | null {
	const side = bandSideOf(id);
	return side && (id === 'toggleHeaderRow' || id === 'toggleHeaderColumn') ? side : null;
}

/** Whether the given 1-based row / logical column are header rows/columns —
 * i.e. the `aria-pressed` state of `toggleHeaderRow` / `toggleHeaderColumn`.
 *
 * SINGLE home for the rule. It had two implementations: `TableHandles` read
 * the DOM directly for a band handle, and `ContextBubble` had none at all
 * (its keyboard table section rendered both actions with no pressed state,
 * so a screen-reader user could not tell whether the row WAS a header).
 *
 * `row` and `col` are 1-based; `col` is a LOGICAL column, so a merged cell
 * resolves the same way `cellAtLogicalColumn` does everywhere else. A missing
 * entry means "don't render the attribute" — the row/column is not addressable
 * (empty table, detached DOM), which is deliberately distinct from `false`.
 */
export function headerPressedState(
	tableEl: HTMLTableElement,
	row: number,
	col: number,
	/** The caller's `hasSpans` answer, when it already has one. `caretCellInfo`
	 * walks the table to resolve the logical column and carries the result, and
	 * this function needs the same answer — passing it through turns two full
	 * rows×cells walks per call into one. Omit it and it is derived here, so a
	 * caller with no prior walk (the band handle) pays nothing extra.
	 *
	 * A parameter with a DEFAULT would be evaluated before the `!tableEl` guard
	 * below, and a null table is a documented input (empty table, detached DOM)
	 * — `hasSpans(null)` throws. Resolved in the body instead. */
	spannedAnswer?: boolean
): { row?: boolean; column?: boolean } {
	const none: { row?: boolean; column?: boolean } = {};
	if (!tableEl) return none;
	const spanned = spannedAnswer ?? hasSpans(tableEl);
	try {
		const rowEl = row > 0 ? tableEl.rows[row - 1] : null;
		if (rowEl && rowEl.cells.length > 0) {
			let allHeader = true;
			for (let i = 0; i < rowEl.cells.length; i++) {
				if (rowEl.cells[i].tagName !== 'TH') {
					allHeader = false;
					break;
				}
			}
			none.row = allHeader;
		}
		if (col > 0 && tableEl.rows.length > 0) {
			// ONE `hasSpans` walk decides the whole column — supplied by the
			// caller, which has already walked the table. The per-row
			// `cellAtLogicalColumn` call below is O(rows × cells) on its own —
			// it builds a fresh `occupied` `Set` per row — so the loop was
			// O(rows² × cells): 7,200 cell visits on a 30×8 table and 20,000 on
			// 50×8, for a table with no merged cells anywhere (counted, not
			// estimated). It also re-ran per keystroke, because the bubble's
			// `headerState` derived depends on `contextMenu`, which the selection
			// refresh replaces every time. Now 270 and 450.
			//
			// Without spans, logical column `col` IS `cells[col - 1]`, so the
			// question is one `tagName` read per row: O(rows), no allocation.
			let allHeader = true;
			// "Unaddressable" is a third answer, not `false` — see the docstring.
			// A `col` past the grid width resolves no cell on ANY row, and
			// treating that as "this column is not a header" rendered
			// `aria-pressed="false"` on a column that does not exist, announcing
			// the opposite of the truth to a screen reader. The row half above
			// has always got this right; this is where it was missing.
			//
			// "Resolves no cell" is NOT evidence of that on its own, and conflating
			// the two `null`s was a second, quieter version of the same defect:
			// `cellAtLogicalColumn` ALSO returns null when a row is FULLY COVERED by
			// rowspans from above — its `while (occupied.has(currentColumn))` walk
			// runs off the end of the row. That row says nothing about whether the
			// column exists, so breaking on it dropped the whole `column` answer on
			// any table with a vertical merge: a 2x2 whose first cell spans two rows
			// lost `aria-pressed` entirely from the column toggle (the attribute is
			// omitted, not set to false), so AT announced nothing about a column
			// that is both addressable and entirely header.
			//
			// So the discriminator is "did ANY row resolve a cell", counted from
			// the SAME walk rather than from a second one: `tableLogicalCols` would
			// answer it directly but is a full rows×cells pass, and the walk above
			// is the cost this function's own comment records having cut from
			// O(rows² × cells) to one pass. A row that resolves nothing — covered
			// from above, or short — is skipped rather than disqualifying.
			let resolved = 0;
			// The SPANNED branch's per-row `occupied` sets, built ONCE for the whole
			// column rather than one lookup at a time. `pointerToCellByScan` already
			// hoisted its own; this is the same hoist for the other per-row caller,
			// and the comment above's O(rows × cells) claim describes the unspanned
			// branch only — the one this replaces was O(rows² × cells) and ran on
			// every keystroke.
			const occupiedByRow = spanned ? occupiedColumnsByRow(tableEl) : EMPTY_OCCUPIED_ROWS;
			for (let i = 0; i < tableEl.rows.length; i++) {
				const cell = spanned
					? cellAtLogicalColumn(tableEl.rows[i], col, i, occupiedByRow[i])
					: (tableEl.rows[i].cells[col - 1] ?? null);
				if (!cell) continue;
				resolved++;
				if (cell.tagName !== 'TH') {
					allHeader = false;
					break;
				}
			}
			if (resolved > 0) none.column = allHeader;
		}
	} catch {
		// Table gone mid-read — leave the entries off.
		return {};
	}
	return none;
}

/** The caret-scoped form of {@link headerPressedState}, for the selection
 * bubble's keyboard table section (its actions act on the caret's row and
 * column, since a bubble has no handle to scope them to). Null outside a
 * table, or when the caret's cell cannot be located. */
export function caretHeaderPressedState(
	editor: Editor
): { row?: boolean; column?: boolean } | null {
	const info = caretCellInfo(editor);
	if (!info) return null;
	// `caretCellInfo` reports `row` AND `col` 1-based, matching
	// `cellAtLogicalColumn`'s column argument — no re-basing here. `info.spanned`
	// is the same table's answer to the question `headerPressedState` would
	// otherwise walk every cell to answer again, and this runs per keystroke
	// (the bubble's `headerState` derived depends on `contextMenu`).
	return headerPressedState(info.tableEl, info.row, info.col, info.spanned);
}

/**
 * Notion's rule: the handle set follows the cell the pointer is over, with
 * hysteresis — the previous set survives until the pointer crosses into a
 * different row or column. `prev` keeps handle-flip flops from killing the
 * button while it is being aimed at.
 */
export function computeHandles(
	prev: HandlePosition[],
	cell: CellGeometry,
	tableRect: DOMRect
): HandlePosition[] {
	// Destructured, not indexed. The four `next[0]!` / `next[1]!` assertions below
	// stood in for structure — they silenced a real narrowing question ("is a
	// third handle possible?") with a non-null assertion rather than an answer,
	// against an array literal that was built three lines above and could not
	// change length. Naming the two halves answers the question by construction:
	// the row handle and the column handle are the two, and the type says so.
	const rowHandle: HandlePosition = {
		side: 'row',
		index: cell.row,
		x: tableRect.left,
		// `rectMidY`, not `cell.rect.top + cell.rect.height / 2` inlined: the
		// module-wide fence for "what is this rect's midpoint" bans three
		// spellings and its own non-vacuity test asserts those three — so the
		// fourth shape, `top + height / 2`, matched none of the arms, the fence
		// walked this file, and reported zero offenders while this line was
		// live. `rectMidY` takes the EDGE pair, and a `CellGeometry.rect` is a
		// full `DOMRect`, so `top`/`bottom` are both present.
		y: rectMidY(cell.rect.top, cell.rect.bottom),
		horizontal: true
	};
	const colHandle: HandlePosition = {
		side: 'column',
		index: cell.col,
		x: rectMidX(cell.rect),
		y: tableRect.top,
		horizontal: false
	};
	const next: HandlePosition[] = [rowHandle, colHandle];
	// Order-independent: look up by side so any prev order/length still
	// hits the hysteresis fast path instead of thrashing.
	const prevRow = prev.find((h) => h.side === 'row');
	const prevCol = prev.find((h) => h.side === 'column');
	// **Geometry is part of the identity test, not just the indices.** It was not,
	// and the cost was a desync between two things that are supposed to name the
	// same row: this array positions the `.tbl-handle` buttons, while
	// `targetBandRect` — which the component calls on the very next line, with the
	// SAME rects — positions the `.tbl-preview` band, and it re-reads the row's own
	// `getBoundingClientRect()` rather than trusting anything computed here. So a
	// row that MOVED or RESIZED with the cell's index unchanged left the band
	// tracking it and the handles frozen at their old `position: fixed`
	// coordinates: the handle no longer sat on the row it names, and
	// `onHandleClick` read `openRect` off that stale button, so the bubble anchored
	// to the wrong place.
	//
	// Reachable with no pointer involved and no scroll or resize event — the paths
	// the caller already re-measures on. Type inside the cell the caret is in and
	// the row grows: every keystroke is a `selectionUpdate`, both rects are re-read
	// (which is the only reason the caller pays for them), and the index test
	// passed. Same shape when an image ABOVE the table finishes loading and the
	// whole table shifts down under a resting pointer.
	//
	// `!==` rather than an epsilon, deliberately: this is exact-rect comparison, not
	// a reposition decision. `REPOSITION_EPSILON_PX` is a per-FRAME scroll
	// threshold and this is a correctness invariant — a half-pixel drift still puts
	// the button a half-pixel off its row, and the caller only pays for the array
	// when something actually moved.
	if (
		prevRow?.index === cell.row &&
		prevCol?.index === cell.col &&
		prev.length === 2 &&
		prevRow.x === rowHandle.x &&
		prevRow.y === rowHandle.y &&
		prevCol.x === colHandle.x &&
		prevCol.y === colHandle.y
	)
		return prev;
	return next;
}

/**
 * Row/column under the pointer — uses elementFromPoint so only the hit cell's
 * rect is read on every pointermove; a scan instead would touch every cell.
 * Falls back to a rect scan ONLY when no hit test exists at all (jsdom, which
 * has no `elementFromPoint`); a hit test that runs and misses reports no cell.
 *
 * `tableRect` is an optional pre-read rect: the caller usually just read it
 * (for the band preview) in the same event, and re-reading costs a forced
 * layout on a per-`pointermove` path.
 */
export function pointerToCell(
	tableEl: HTMLTableElement,
	clientX: number,
	clientY: number,
	tableRect?: DOMRect
): CellGeometry | null {
	const rect = tableRect ?? tableEl.getBoundingClientRect();
	const hasLayout = rect.width !== 0 || rect.height !== 0 || rect.top !== 0 || rect.left !== 0;
	if (
		hasLayout &&
		(clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom)
	)
		return null;
	// Shadow-DOM-safe hit test via the shared seam — `document.elementFromPoint`
	// retargets to the host for shadow content, so the table's own root is
	// preferred. The shared one is the single home and is what
	// `menu-dom.test.ts` stubs; an inline copy here minus its SSR guard is how
	// the two would drift.
	const el = elementFromPointFor(tableEl, clientX, clientY);
	const cell = asTableCell(el?.closest('td,th'));
	if (cell && tableEl.contains(cell)) {
		const rowEl = cell.closest('tr');
		if (rowEl) {
			// Index loop over the live collection — the spread copied the whole
			// row list on every pointermove for one index lookup.
			const indices = cellIndices(
				tableEl,
				rowEl,
				cell,
				Array.prototype.indexOf.call(tableEl.rows, rowEl),
				hasSpans(tableEl)
			);
			if (indices)
				return {
					row: indices.rowIndex + 1,
					col: indices.colIndex,
					rect: cell.getBoundingClientRect()
				};
		}
	}
	// Scan fallback — for jsdom, which has no `elementFromPoint` at all, and so
	// is genuinely the "no hit test available" case. Gated on AVAILABILITY, not
	// on the hit test having missed: a working hit test that misses means the
	// pointer is on the table's own chrome (a `border-spacing` gap, a
	// `<caption>`, the `.tableWrapper` tiptap wraps tables in) or inside a
	// NESTED table (where `rowEl` is the inner row and `indexOf` is -1), and
	// scanning every cell for that is a forced layout plus rows×cells rect
	// reads on a per-`pointermove` path — to return "no cell", which is the
	// honest answer anyway.
	//
	// Availability comes from the SEAM, resolved the same way the hit test
	// above resolves one. Reading `document.elementFromPoint`
	// directly is the one root the seam does not prefer: a host
	// polyfilling `ShadowRoot.prototype.elementFromPoint` alone has a working
	// hit test two lines up and still paid the whole rect scan per move.
	if (canHitTestFromPoint(tableEl)) return null;
	return pointerToCellByScan(tableEl, clientX, clientY);
}

/** Legacy loop-based hit test — the `pointerToCell` fallback for an
 * environment with no `elementFromPoint` (jsdom, where tests stub per-cell
 * rects rather than layout; internal, use `pointerToCell`).
 *
 * Both quadratic factors are out. The per-row `occupied` set is computed ONCE
 * per row and threaded through every cell in it, and the logical column is
 * accumulated in the same walk rather than re-derived per candidate cell — so
 * calling `logicalColumnIndex` per cell (which re-walked every prior row,
 * re-copied `table.rows`, AND re-walked `row.cells` from index 0) made this
 * O(rows² × cells²) on every window `pointermove` over the table. */
function pointerToCellByScan(
	tableEl: HTMLTableElement,
	clientX: number,
	clientY: number
): CellGeometry | null {
	// Hoisted out of the row loop, not just the cell loop: `hasSpans` is a
	// full-table walk of every cell's colspan/rowspan, so calling it per row
	// made even the UNMERGED case O(rows x cells) on every window
	// `pointermove` — the cost this function's own comment says the per-row
	// `occupied` set exists to avoid. One call, one answer.
	const spanned = hasSpans(tableEl);
	for (let rowIdx = 0; rowIdx < tableEl.rows.length; rowIdx++) {
		const tr = tableEl.rows[rowIdx];
		const r = tr.getBoundingClientRect();
		if (clientY < r.top || clientY > r.bottom) continue;
		// Also out of the cell loop — the expensive part of the span math.
		const occupied = spanned ? occupiedColumnsBeforeRow(tableEl, tr, rowIdx) : EMPTY_OCCUPIED;
		// The logical column is ACCUMULATED as the loop goes, not asked for per
		// hit. `logicalColumnIndexWith(occupied, tr, cell)` re-walked `row.cells`
		// from index 0 looking for the cell the loop had just handed it, so the
		// LAST cell of a thirty-column row cost 465 iterations where 30 would do.
		// Hoisting `occupied` above removed the `rows²`; this removes the
		// `cells²`, which is the half that was left.
		let column = 0;
		for (const cell of tr.cells) {
			while (occupied.has(column)) column++;
			const logicalColumn = column + 1; // 1-BASED, as `logicalColumnIndex` is
			const c = cell.getBoundingClientRect();
			if (clientX >= c.left && clientX <= c.right) {
				return { row: rowIdx + 1, col: logicalColumn, rect: c };
			}
			column += cell.colSpan || 1;
		}
	}
	return null;
}

/** Rect of the whole row/column band the handle targets (for hover preview).
 *
 * `null` is a real answer, not a failure: a handle whose row was deleted, or a
 * column index past the grid, has no rect. Every caller must treat it as
 * "clear the preview" — see `TableHandles.svelte`'s `setPreview`. */
export function targetBandRect(
	handle: HandlePosition,
	tableEl: HTMLTableElement,
	tableRect: DOMRect
): BandRect | null {
	if (handle.side === 'row') {
		const rowEl = tableEl.rows[handle.index - 1];
		if (!rowEl) return null;
		const r = rowEl.getBoundingClientRect();
		return { x: r.left, y: r.top, w: r.width, h: r.height };
	}
	const firstRow = tableEl.rows[0];
	const cell = firstRow ? cellAtLogicalColumn(firstRow, handle.index) : null;
	if (!cell) return null;
	const c = cell.getBoundingClientRect();
	return {
		x: c.left,
		y: tableRect.top,
		w: c.width,
		h: tableRect.height
	};
}

// ── Command wrappers ─────────────────────────────────────────────────
// Band-aware when the handle supplies its index/table (focus the band
// first so the command hits the handle's row/column, not the caret's);
// caret-scoped when called without a band (keyboard table section).
// Every command returns whether it dispatched (false = stale band).

function focusCellAt(editor: Editor, row: number, col: number, tableEl: HTMLTableElement): boolean {
	// The table element is required: a document-wide querySelector('table')
	// fallback would silently target the wrong table when the page hosts more
	// than one editor or table. Callers get it from caretCellInfo().
	const rowEl = tableEl.rows[row - 1];
	const cell = rowEl ? cellAtLogicalColumn(rowEl, col, row - 1) : null;
	if (!cell || isDetached(cell)) return false;
	// `selectElement` owns the posAtDOM + doc-size-bounds + chain tail, so this
	// is one line rather than a second spelling of it; `warn: false` because a
	// band deleted under an open bubble is a normal outcome here, not a broken
	// anchor.
	return selectElement(editor, cell, false);
}

/**
 * Run `run` band-aware when the caller supplies `index` + `tableEl`, else
 * caret-scoped. `focusRow`/`focusCol` may be `undefined`: they are read ONLY
 * on the band path, and the six row/column commands each pass their own
 * optional index straight through rather than duplicating this function's
 * caret-scoped branch. Each of those six opening with its own 7-line copy of
 * it is how the two drift.
 *
 * The two focus arguments are NUMBERS and nothing else. They took
 * `number | ((idx: number) => number)`, and all eight callers pass a number or
 * `undefined`, so the function arm was unreachable — a parameter no caller can
 * fill is dead code, which `hasSpans`'s docstring states as this module's own
 * rule. Removing it also removes the only way the band path could have computed
 * a coordinate the caller never supplied.
 */
function bandCommand(
	editor: Editor,
	index: number | undefined,
	tableEl: HTMLTableElement | undefined,
	focusRow: number | undefined,
	focusCol: number | undefined,
	run: (chain: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>
): boolean {
	try {
		if (typeof index === 'number' && tableEl) {
			if (focusRow === undefined || focusCol === undefined) return false;
			if (!focusCellAt(editor, focusRow, focusCol, tableEl)) return false;
			// Focus once (focusCellAt already focused): chain without a
			// second focus so the caret isn't yanked twice.
			return run(editor.chain()).run();
		}
		return run(focusedChain(editor)).run();
	} catch {
		return false;
	}
}

export const tableHandleCommands = {
	toggleHeaderRow: (editor: Editor, row?: number, tableEl?: HTMLTableElement): boolean =>
		bandCommand(editor, row, tableEl, row ?? 1, 1, (c) => c.toggleHeaderRow()),
	toggleHeaderColumn: (editor: Editor, col?: number, tableEl?: HTMLTableElement): boolean =>
		bandCommand(editor, col, tableEl, 1, col ?? 1, (c) => c.toggleHeaderColumn()),
	// Each of the six row/column commands is a bare delegation: `bandCommand`
	// already contains the caret-scoped fallback (no index, or no table) in its
	// own `try`, so the six copies of that branch were re-executing its
	// else-path with a second implementation to drift.
	addRowBefore: (editor: Editor, row?: number, tableEl?: HTMLTableElement): boolean =>
		bandCommand(editor, row, tableEl, row, 1, (c) => c.addRowBefore()),
	addRowAfter: (editor: Editor, row?: number, tableEl?: HTMLTableElement): boolean =>
		bandCommand(editor, row, tableEl, row, 1, (c) => c.addRowAfter()),
	addColumnBefore: (editor: Editor, col?: number, tableEl?: HTMLTableElement): boolean =>
		bandCommand(editor, col, tableEl, 1, col, (c) => c.addColumnBefore()),
	addColumnAfter: (editor: Editor, col?: number, tableEl?: HTMLTableElement): boolean =>
		bandCommand(editor, col, tableEl, 1, col, (c) => c.addColumnAfter()),
	deleteRow: (editor: Editor, row?: number, tableEl?: HTMLTableElement): boolean =>
		bandCommand(editor, row, tableEl, row, 1, (c) => c.deleteRow()),
	deleteColumn: (editor: Editor, col?: number, tableEl?: HTMLTableElement): boolean =>
		bandCommand(editor, col, tableEl, 1, col, (c) => c.deleteColumn()),
	deleteTable: (editor: Editor, _index?: number, tableEl?: HTMLTableElement): boolean => {
		// Band-aware: focus the handle's table first so a multi-table page
		// deletes the handle's table, not the caret's. `focusCellAt` already
		// handles the empty-table case (it re-reads `rows[row - 1]` and
		// returns false for a missing cell), so a separate probe here would only
		// feed a comment-only `if`.
		try {
			if (tableEl && !focusCellAt(editor, 1, 1, tableEl)) return false;
			return focusedChain(editor).deleteTable().run();
		} catch {
			return false;
		}
	}
};

export type TableBandSide = 'row' | 'column';

/**
 * Band membership: which configured action ids belong on the row vs column
 * bubble, and the command each one dispatches. ONE record for both, and
 * everything else in `menus.table.edit` (mergeOrSplit, etc.) stays reachable
 * through the selection-bubble path.
 *
 * ONE record, because the band question has one answer and a list per consumer
 * is four chances to answer it three times: `ROW_BAND_IDS` and `COLUMN_BAND_IDS`
 * name the eight band ids, `menus.table.edit.includes('deleteTable')` plus
 * `resolveTableAction('deleteTable')` name the ninth twice more inside the
 * derived that resolves the bubble, and `BAND_COMMANDS` names all nine again as
 * its keys. `deleteTable` is in NO band, which is the whole reason it needs its
 * own arm — so its three spellings are the visible symptom of the duplication,
 * not of the special case.
 *
 * The `side` is what the band is, and `deleteTable` is the band-less one, which is
 * the shape the consumer wants: "give me the actions for this side, and separately
 * the delete-table action if the host configured it". `command` is `null` for an
 * id with no band-aware command, which then dispatches through the shared registry
 * instead.
 *
 * ## Why it lives HERE and not in the component
 *
 * It was component-local to `TableHandles.svelte`, which meant `ContextBubble` —
 * the other surface that renders these actions and their `aria-pressed` — could not
 * read it. So the axis question got answered a second and third time as a
 * hand-written `id → .row / .column` chain in each component, beside
 * {@link headerAxisFor}, which is derived from this record rather than naming
 * the two ids again. Answer the axis question per surface and a rename or a third
 * header action lands `aria-pressed` on the wrong axis, or drops it, in ONE
 * surface: no compile error, no test, and precisely the state
 * `headerPressedState` exists to prevent.
 *
 * The keys are the same nine ids `tableHandleCommands` exports, so
 * `satisfies` below is what makes a command rename a COMPILE error rather than a
 * missing band.
 */
export const TABLE_BAND = {
	addRowBefore: { side: 'row', command: tableHandleCommands.addRowBefore },
	addRowAfter: { side: 'row', command: tableHandleCommands.addRowAfter },
	toggleHeaderRow: { side: 'row', command: tableHandleCommands.toggleHeaderRow },
	deleteRow: { side: 'row', command: tableHandleCommands.deleteRow },
	addColumnBefore: { side: 'column', command: tableHandleCommands.addColumnBefore },
	addColumnAfter: { side: 'column', command: tableHandleCommands.addColumnAfter },
	toggleHeaderColumn: { side: 'column', command: tableHandleCommands.toggleHeaderColumn },
	deleteColumn: { side: 'column', command: tableHandleCommands.deleteColumn },
	// Also band-less, and reachable only through the selection bubble: it acts on
	// the CARET's table (merge two cells, or split one), so there is no row or
	// column a handle could name.
	//
	// It was the one id `menus.table.edit` spelled as a LITERAL beside the spread,
	// because it had no `TABLE_BAND` entry to derive from. Giving it one removes
	// the literal and the drift it invited: a rename of the command or the id now
	// fails the `satisfies` below, and `menus.table.edit` is `Object.keys` of this
	// record and nothing else.
	//
	// **KEY ORDER IS THE MENU ORDER.** `editorMenus.table.edit` is
	// `Object.keys(TABLE_BAND)`, and the resolved list is what the bubble renders
	// top to bottom — so this record, not a list elsewhere, is where a row is
	// inserted. `mergeOrSplit` sits before `deleteTable` because that is where the
	// menu has always put it (merge/split the caret's cells, then delete the
	// table); moving it changes the UI, and `editor-menus.test.ts` pins the order
	// precisely so that is a visible decision rather than an accident.
	mergeOrSplit: { side: null, command: mergeOrSplit },
	// Band-aware too (it focuses the handle's table first so a multi-table
	// page deletes the right one) but in no band, so it never appears in
	// `resolveBandActions`' answer.
	deleteTable: { side: null, command: tableHandleCommands.deleteTable }
} as const satisfies Record<string, { side: TableBandSide | null; command: BandCommand }>;

/**
 * The ONE band-less action the band bubble gives its own button slot.
 *
 * `TABLE_BAND` has more than one `side: null` entry now — `deleteTable` and
 * `mergeOrSplit` — so "the first band-less id in key order" is not an answer, and
 * `resolveBubbleButtons` used exactly that. It resolved `mergeOrSplit` into the
 * Delete-table slot, which is the wrong control for a different command: it acts
 * on the caret's table, and the band bubble has no caret.
 *
 * Typed as `keyof typeof TABLE_BAND`, so deleting or renaming the key fails to
 * COMPILE here rather than silently resolving to `undefined` at runtime — which is
 * the same trade the `satisfies` on `TABLE_BAND` makes for the command side.
 */
export const DELETE_TABLE_BAND_ID: keyof typeof TABLE_BAND = 'deleteTable';

/**
 * One band's command signature, named so {@link TABLE_BAND} can be
 * `satisfies`-checked against it — which is what makes a renamed or
 * re-signatured command fail to COMPILE, and leaves the read side the only cast.
 */
export type BandCommand = (
	editor: Editor,
	index: number | undefined,
	tableEl: HTMLTableElement | undefined
) => boolean;

/** The band an id belongs to, or `null` for a band-less or unknown one. */
export function bandSideOf(id: string): TableBandSide | null {
	return (
		(TABLE_BAND as Record<string, { side: TableBandSide | null } | undefined>)[id]?.side ?? null
	);
}

/**
 * Which of the two actions the current selection supports: `'merge'` for a
 * multi-cell `CellSelection`, `'split'` for a collapsed caret in a spanning
 * cell, `null` for neither.
 *
 * ONE probe, shared by {@link mergeOrSplitEnabled} (which asks "is the button
 * live") and {@link mergeOrSplit} (which asks "what does it dispatch"), because
 * those two carried byte-identical copies of the same three questions —
 * `isActive('table')`, the `$anchorCell`/`$headCell` comparison that only exists
 * on a `CellSelection`, and the spanning-cell read — under a comment stating they
 * "must match exactly". A comment is not a coupling, and `mergeOrSplit` then
 * called `mergeOrSplitEnabled` anyway, so the enabled-ness question was answered
 * three times per dispatch.
 *
 * The answers disagree only in the ORDER the checks run, and this fixes that
 * order in one place: table first (a node probe would miss a nested table where
 * `isActive` walks the ancestor chain), then the multi-cell selection — which is
 * the only case that merges, and returns before the spanning-cell read — then a
 * collapsed caret, then the cell's spans. `mergeCells` is feature-checked rather
 * than imported: reading the `CellSelection` shape keeps this module free of
 * `@tiptap/pm/tables`.
 */
function mergeOrSplitArm(editor: Editor): 'merge' | 'split' | null {
	if (!editor.isActive('table')) return null;
	const { selection } = editor.state;
	const cellSelection = selection as unknown as { $anchorCell?: number; $headCell?: number };
	if ('$anchorCell' in cellSelection && cellSelection.$anchorCell !== cellSelection.$headCell)
		return 'merge';
	if (selection.from !== selection.to) return null;
	const info = caretCellInfo(editor);
	// Reached only with a collapsed caret, so a missing cell just means
	// "not a splittable cell" — the `from === to` test here used to be a
	// tautology (the guard above already returned when they differed).
	if (!info) return null;
	// `info.cell` is the element `caretCellInfo` already resolved and
	// index-matched — no second walk of the row to find it again.
	const { colSpan, rowSpan } = info.cell;
	return colSpan > 1 || rowSpan > 1 ? 'split' : null;
}

/**
 * Whether the smart merge/split action can do anything right now: a
 * multi-cell CellSelection merges, a collapsed caret in a table splits.
 * A text selection inside a single cell is a no-op for both — the bubble
 * disables the action there instead of swallowing the click.
 *
 * {@link mergeOrSplitArm} answers it, so the probe cannot drift from the dispatch
 * (the pair is fenced by `table-handles.test.ts`, and this is the stronger
 * reason it no longer can).
 */
export function mergeOrSplitEnabled(editor: Editor): boolean {
	return mergeOrSplitArm(editor) !== null;
}

/** Merge if >1 cell selected, else split — the single smart action. */
export function mergeOrSplit(editor: Editor): boolean {
	const arm = mergeOrSplitArm(editor);
	if (arm === 'merge') return focusedChain(editor).mergeCells().run();
	if (arm !== 'split') return false;
	return focusedChain(editor).splitCell().run();
}
