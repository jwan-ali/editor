// Notion-style table handles — pure logic + commands. The Svelte component
// (TableHandles.svelte) renders whatever state `computeHandles` returns;
// keeping the math here makes it testable without a DOM.

import type { Editor } from '@tiptap/core';
import { bubbleFlipFor, TABLE_BUBBLE_HEIGHT_PX } from './placement';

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

/** Find the table node + the cell the caret sits in. Returns null outside tables.
 * Note: geometry assumes a uniform grid — merged cells (via mergeOrSplit)
 * shift row/column indices and band rects. Handles stay usable but may
 * misalign until the merge is split. */
export function caretCellInfo(editor: Editor): {
	tableEl: HTMLTableElement;
	/** 1-based */
	row: number;
	/** 1-based */
	col: number;
	rows: number;
	cols: number;
} | null {
	const $from = editor.state.selection.$from;
	// tiptap's schema: regular cells are `tableCell`, header cells are
	// `tableHeader` (not `tableHeaderCell` — that name matches nothing).
	for (let depth = $from.depth; depth >= 0; depth--) {
		const node = $from.node(depth);
		if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') {
			const cellDom = editor.view.nodeDOM($from.before(depth));
			const cellEl = cellDom instanceof HTMLTableCellElement ? cellDom : null;
			const rowEl = cellEl?.closest('tr');
			const tableEl = cellEl?.closest('table');
			if (!cellEl || !rowEl || !tableEl) return null;
			const rowIndex = [...tableEl.rows].indexOf(rowEl);
			const colIndex = [...rowEl.cells].indexOf(cellEl);
			if (rowIndex < 0 || colIndex < 0) return null;
			return {
				tableEl,
				row: rowIndex + 1,
				col: colIndex + 1,
				rows: tableEl.rows.length,
				cols: rowEl.cells.length
			};
		}
	}
	return null;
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
	const rowSame = prev[0]?.side === 'row' && prev[0].index === cell.row;
	const colSame = prev[1]?.side === 'column' && prev[1].index === cell.col;
	if (prev.length === 2 && rowSame && colSame) return prev;
	return [
		{
			side: 'row',
			index: cell.row,
			x: tableRect.left,
			y: cell.rect.top + cell.rect.height / 2,
			horizontal: true
		},
		{
			side: 'column',
			index: cell.col,
			x: cell.rect.left + cell.rect.width / 2,
			y: tableRect.top,
			horizontal: false
		}
	];
}

/**
 * Row/column under the pointer — uses elementFromPoint so only the hit cell's
 * rect is read on every pointermove (the old loop touched every cell).
 * Falls back to the scan when elementFromPoint is unavailable or yields no
 * cell (jsdom tests stub per-cell rects rather than layout).
 */
export function pointerToCell(
	tableEl: HTMLTableElement,
	clientX: number,
	clientY: number
): CellGeometry | null {
	const tr = tableEl.getBoundingClientRect();
	const hasLayout = tr.width !== 0 || tr.height !== 0 || tr.top !== 0 || tr.left !== 0;
	if (
		hasLayout &&
		(clientX < tr.left || clientX > tr.right || clientY < tr.top || clientY > tr.bottom)
	)
		return null;
	const el =
		typeof document.elementFromPoint === 'function'
			? document.elementFromPoint(clientX, clientY)
			: null;
	const cell = (el as HTMLElement | null)?.closest?.('td,th') as HTMLTableCellElement | null;
	if (cell && tableEl.contains(cell)) {
		const rowEl = cell.closest('tr');
		if (rowEl) {
			const rowIdx = [...tableEl.rows].indexOf(rowEl as HTMLTableRowElement);
			const colIdx = [...rowEl.cells].indexOf(cell);
			if (rowIdx >= 0 && colIdx >= 0)
				return { row: rowIdx + 1, col: colIdx + 1, rect: cell.getBoundingClientRect() };
		}
	}
	// jsdom / no-layout fallback: scan rows and cells by rect (the old path).
	return pointerToCellByScan(tableEl, clientX, clientY);
}

/** Legacy loop-based hit test — jsdom fallback for pointerToCell's
 * elementFromPoint fast path (internal; use pointerToCell). */
function pointerToCellByScan(
	tableEl: HTMLTableElement,
	clientX: number,
	clientY: number
): CellGeometry | null {
	for (const [rowIdx, tr] of [...tableEl.rows].entries()) {
		const r = tr.getBoundingClientRect();
		if (clientY < r.top || clientY > r.bottom) continue;
		for (const [colIdx, cell] of [...tr.cells].entries()) {
			const c = cell.getBoundingClientRect();
			if (clientX >= c.left && clientX <= c.right) {
				return { row: rowIdx + 1, col: colIdx + 1, rect: c };
			}
		}
	}
	return null;
}

/** Rect of the whole row/column band the handle targets (for hover preview). */
export function targetBandRect(
	handle: HandlePosition,
	tableEl: HTMLTableElement,
	tableRect: DOMRect
): { x: number; y: number; w: number; h: number } | null {
	if (handle.side === 'row') {
		const tr = tableEl.rows[handle.index - 1];
		if (!tr) return null;
		const r = tr.getBoundingClientRect();
		return { x: r.left, y: r.top, w: r.width, h: r.height };
	}
	const firstRow = tableEl.rows[0];
	const cell = firstRow?.cells[handle.index - 1];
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
// Each takes the editor + the 1-based index the handle represents, moves the
// caret into that band first, then runs the tiptap command (the commands act
// on the caret's current row/column).

function focusCellAt(editor: Editor, row: number, col: number, tableEl: HTMLTableElement): boolean {
	// The table element is required: a document-wide querySelector('table')
	// fallback would silently target the wrong table when the page hosts more
	// than one editor or table. Callers get it from caretCellInfo().
	const cell = tableEl.rows[row - 1]?.cells[col - 1];
	if (!cell || !cell.isConnected) return false;
	let pos: number;
	try {
		pos = editor.view.posAtDOM(cell, 0);
	} catch {
		return false;
	}
	if (typeof pos !== 'number') return false;
	editor.chain().focus().setTextSelection(pos).run();
	return true;
}

export const tableHandleCommands = {
	toggleHeaderRow: (editor: Editor, row?: number, tableEl?: HTMLTableElement) => {
		// Band-aware when the handle supplies its row/table: focus the band
		// first so the toggle hits the handle's row, not the caret's.
		// Caret-scoped when called without a band (keyboard table section).
		if (typeof row === 'number' && tableEl) {
			if (focusCellAt(editor, row, 1, tableEl)) editor.chain().focus().toggleHeaderRow().run();
			return;
		}
		editor.chain().focus().toggleHeaderRow().run();
	},
	toggleHeaderColumn: (editor: Editor, col?: number, tableEl?: HTMLTableElement) => {
		if (typeof col === 'number' && tableEl) {
			if (focusCellAt(editor, 1, col, tableEl)) editor.chain().focus().toggleHeaderColumn().run();
			return;
		}
		editor.chain().focus().toggleHeaderColumn().run();
	},
	addRowBefore: (editor: Editor, row: number, tableEl: HTMLTableElement) => {
		if (focusCellAt(editor, row, 1, tableEl)) editor.chain().focus().addRowBefore().run();
	},
	addRowAfter: (editor: Editor, row: number, tableEl: HTMLTableElement) => {
		if (focusCellAt(editor, row, 1, tableEl)) editor.chain().focus().addRowAfter().run();
	},
	addColumnBefore: (editor: Editor, col: number, tableEl: HTMLTableElement) => {
		if (focusCellAt(editor, 1, col, tableEl)) editor.chain().focus().addColumnBefore().run();
	},
	addColumnAfter: (editor: Editor, col: number, tableEl: HTMLTableElement) => {
		if (focusCellAt(editor, 1, col, tableEl)) editor.chain().focus().addColumnAfter().run();
	},
	deleteRow: (editor: Editor, row: number, tableEl: HTMLTableElement) => {
		if (focusCellAt(editor, row, 1, tableEl)) editor.chain().focus().deleteRow().run();
	},
	deleteColumn: (editor: Editor, col: number, tableEl: HTMLTableElement) => {
		if (focusCellAt(editor, 1, col, tableEl)) editor.chain().focus().deleteColumn().run();
	},
	deleteTable: (editor: Editor) => editor.chain().focus().deleteTable().run()
};

/**
 * Whether the smart merge/split action can do anything right now: a
 * multi-cell CellSelection merges, a collapsed caret in a table splits.
 * A text selection inside a single cell is a no-op for both — the bubble
 * disables the action there instead of swallowing the click. Same probes
 * as `mergeOrSplit`, without touching the document.
 */
export function mergeOrSplitEnabled(editor: Editor): boolean {
	if (!editor.isActive('table')) return false;
	const { selection } = editor.state;
	const isCellSelection = '$anchorCell' in (selection as unknown as Record<string, unknown>);
	if (isCellSelection) return true;
	return selection.from === selection.to;
}

/** Merge if >1 cell selected, else split — the single smart action. */
export function mergeOrSplit(editor: Editor): boolean {
	// isActive walks the whole ancestor chain; the old node(1) probe only
	// matched tables sitting directly under the doc and missed tables nested
	// inside blockquotes or other wrappers.
	if (!editor.isActive('table')) return false;
	const { selection } = editor.state;
	// Merge only on a multi-cell CellSelection (has $anchorCell): a text
	// selection inside a single cell (from !== to) is a confusing no-op for
	// mergeCells. Feature-check keeps this import-free (no @tiptap/pm/tables).
	const isCellSelection = '$anchorCell' in (selection as unknown as Record<string, unknown>);
	if (isCellSelection) return editor.chain().focus().mergeCells().run();
	if (selection.from !== selection.to) return false;
	return editor.chain().focus().splitCell().run();
}
