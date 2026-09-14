// Notion-style table handles — pure logic + commands. The Svelte component
// (TableHandles.svelte) renders whatever state `computeHandles` returns;
// keeping the math here makes it testable without a DOM.

import type { Editor } from '@tiptap/core';
import {
	bubbleFlipFor,
	TABLE_BUBBLE_HEIGHT_PX,
	TABLE_COLUMN_FLIP_PX,
	TABLE_HANDLE_GUTTER_PX
} from './placement';

// Re-exported for TableHandles.svelte: the bubble's flip decision lives with
// the other placement math, and the component shouldn't import placement.ts
// directly (its positioning is otherwise DOM-template work).
export const tableBubbleFlipsBelow = (openRect: { bottom: number }): boolean =>
	bubbleFlipFor(openRect, TABLE_BUBBLE_HEIGHT_PX);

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

/** Find the table node + the cell the caret sits in. Returns null outside tables. */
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
	for (let depth = $from.depth; depth >= 0; depth--) {
		const node = $from.node(depth); // tiptap's schema: regular cells are `tableCell`, header cells are
		// `tableHeader` (not `tableHeaderCell` — that name matches nothing).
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
	const rowChanged = prev[0]?.side === 'row' && prev[0].index === cell.row;
	const colChanged = prev[1]?.side === 'column' && prev[1].index === cell.col;
	if (prev.length === 2 && rowChanged && colChanged) return prev;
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

/** Legacy loop-based hit test — kept for jsdom tests that stub getBoundingClientRect per cell. */
export function pointerToCellByScan(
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

/**
 * Where the "+ insert" button goes when a handle is hovered: row handles get
 * a plus centered above-left of the row start; column handles get one above
 * the column. Flipped below when the table touches the viewport top.
 */
export function plusButtonPosition(
	handle: HandlePosition,
	tableRect: DOMRect,
	_viewportHeight: number
): { x: number; y: number; below: boolean } {
	if (handle.side === 'row') {
		return { x: tableRect.left - TABLE_HANDLE_GUTTER_PX, y: handle.y, below: false };
	}
	const below = tableRect.top < TABLE_COLUMN_FLIP_PX;
	return {
		x: handle.x,
		y: below ? tableRect.bottom + TABLE_HANDLE_GUTTER_PX : tableRect.top - TABLE_HANDLE_GUTTER_PX,
		below
	};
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
	if (!cell) return false;
	const pos = editor.view.posAtDOM(cell, 0);
	if (typeof pos !== 'number') return false;
	editor.chain().focus().setTextSelection(pos).run();
	return true;
}

export const tableHandleCommands = {
	toggleHeaderRow: (editor: Editor) => editor.chain().focus().toggleHeaderRow().run(),
	toggleHeaderColumn: (editor: Editor) => editor.chain().focus().toggleHeaderColumn().run(),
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

/** Merge if >1 cell selected, else split — the single smart action. */
export function mergeOrSplit(editor: Editor): boolean {
	const { selection } = editor.state;
	if (
		selection.$from.node(1)?.type.name === 'table' ||
		selection.$to.node(1)?.type.name === 'table'
	) {
		// Inside a table; merge when the selection spans cells, split otherwise.
		if (selection.from !== selection.to) return editor.chain().focus().mergeCells().run();
		return editor.chain().focus().splitCell().run();
	}
	return false;
}
