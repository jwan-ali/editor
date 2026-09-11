/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import {
	computeHandles,
	plusButtonPosition,
	pointerToCell,
	targetBandRect,
	type HandlePosition
} from './table-handles';

function makeTable(rows: number, cols: number): HTMLTableElement {
	const table = document.createElement('table');
	for (let r = 0; r < rows; r++) {
		const tr = table.insertRow();
		for (let c = 0; c < cols; c++) tr.insertCell();
	}
	return table;
}

// jsdom has no layout: stub getBoundingClientRect per element, return undo.
function withRects(els: Element[], rects: DOMRect[]): () => void {
	const originals = els.map((el, i) => {
		const o = el.getBoundingClientRect.bind(el);
		el.getBoundingClientRect = () => rects[i];
		return { el, o };
	});
	return () =>
		originals.forEach(({ el, o }) => {
			el.getBoundingClientRect = o;
		});
}

const CELL_RECT = (x: number, y: number): DOMRect =>
	({ left: x, top: y, right: x + 50, bottom: y + 20, width: 50, height: 20 }) as DOMRect;
// A row spans the full 3-column width in the hit-test tables.
const ROW_RECT = (x: number, y: number): DOMRect =>
	({ left: x, top: y, right: x + 150, bottom: y + 20, width: 150, height: 20 }) as DOMRect;

describe('computeHandles', () => {
	const tableRect = CELL_RECT(100, 100);

	it('row handle anchors the table left edge, centered on the row', () => {
		const cell = { row: 2, col: 3, rect: CELL_RECT(150, 120) };
		const [row] = computeHandles([], cell, tableRect);
		expect(row.side).toBe('row');
		expect(row.index).toBe(2);
		expect(row.x).toBe(100); // table left edge
		expect(row.y).toBe(130); // cell vertical center
	});

	it('column handle anchors the table top edge, centered on the column', () => {
		const cell = { row: 2, col: 3, rect: CELL_RECT(150, 120) };
		const [, col] = computeHandles([], cell, tableRect);
		expect(col.side).toBe('column');
		expect(col.index).toBe(3);
		expect(col.x).toBe(175); // cell horizontal center
		expect(col.y).toBe(100); // table top edge
	});

	it('keeps the previous set while hovering the same band (hysteresis)', () => {
		const cell = { row: 2, col: 3, rect: CELL_RECT(150, 120) };
		const prev = computeHandles([], cell, tableRect);
		// Same row+column: the exact previous array object is reused so the
		// open bubble does not re-render while the pointer drifts.
		const again = computeHandles(prev, cell, tableRect);
		expect(again).toBe(prev);
	});

	it('recomputes when the pointer moves to a different band', () => {
		const cell1 = { row: 2, col: 3, rect: CELL_RECT(150, 120) };
		const cell2 = { row: 4, col: 1, rect: CELL_RECT(100, 160) };
		const prev = computeHandles([], cell1, tableRect);
		const next = computeHandles(prev, cell2, tableRect);
		expect(next[0].index).toBe(4);
		expect(next[1].index).toBe(1);
	});
});

describe('pointerToCell', () => {
	it('finds the cell under the pointer (1-based)', () => {
		const table = makeTable(3, 3);
		// Row 1: y 0-20, row 2: y 20-40; col 1: x 0-50, col 2: x 50-100 …
		// Rows are hit-tested first (y band), then cells (x band).
		const restore = withRects(
			[...table.rows, ...[...table.rows].flatMap((tr) => [...tr.cells])],
			[
				ROW_RECT(0, 0),
				ROW_RECT(0, 20),
				ROW_RECT(0, 40),
				CELL_RECT(0, 0),
				CELL_RECT(50, 0),
				CELL_RECT(100, 0),
				CELL_RECT(0, 20),
				CELL_RECT(50, 20),
				CELL_RECT(100, 20),
				CELL_RECT(0, 40),
				CELL_RECT(50, 40),
				CELL_RECT(100, 40)
			]
		);
		try {
			const cell = pointerToCell(table, 60, 30);
			expect(cell?.row).toBe(2);
			expect(cell?.col).toBe(2);
		} finally {
			restore();
		}
	});

	it('returns null when the pointer is below all rows', () => {
		const table = makeTable(2, 2);
		const restore = withRects(
			[...table.rows, ...[...table.rows].flatMap((tr) => [...tr.cells])],
			[
				ROW_RECT(0, 0),
				ROW_RECT(0, 20),
				CELL_RECT(0, 0),
				CELL_RECT(50, 0),
				CELL_RECT(0, 20),
				CELL_RECT(50, 20)
			]
		);
		try {
			expect(pointerToCell(table, 60, 100)).toBeNull();
		} finally {
			restore();
		}
	});
});

describe('targetBandRect', () => {
	it('row handle covers the full row rect', () => {
		const table = makeTable(2, 2);
		const restore = withRects([...table.rows], [CELL_RECT(0, 0), CELL_RECT(0, 20)]);
		try {
			const band = targetBandRect(
				{ side: 'row', index: 2, x: 0, y: 0, horizontal: true },
				table,
				CELL_RECT(0, 0)
			);
			expect(band).toEqual({ x: 0, y: 20, w: 50, h: 20 });
		} finally {
			restore();
		}
	});

	it('column handle spans the table height at the column x/width', () => {
		const table = makeTable(2, 2);
		const restore = withRects([...table.rows[0].cells], [CELL_RECT(0, 0), CELL_RECT(50, 0)]);
		try {
			// The table rect supplies y/height; the cell rect supplies x/width.
			const band = targetBandRect(
				{ side: 'column', index: 2, x: 0, y: 0, horizontal: false },
				table,
				CELL_RECT(0, 0)
			);
			expect(band).toEqual({ x: 50, y: 0, w: 50, h: 20 });
		} finally {
			restore();
		}
	});
});

describe('plusButtonPosition', () => {
	const tableRect = CELL_RECT(100, 100);

	it('row: sits left of the table at the row center', () => {
		const handle: HandlePosition = { side: 'row', index: 1, x: 100, y: 110, horizontal: true };
		const pos = plusButtonPosition(handle, tableRect, 800);
		expect(pos.x).toBe(86);
		expect(pos.y).toBe(110);
		expect(pos.below).toBe(false);
	});

	it('column: above the table top, flips below near the viewport top', () => {
		const top: HandlePosition = { side: 'column', index: 1, x: 130, y: 100, horizontal: false };
		expect(plusButtonPosition(top, tableRect, 800)).toMatchObject({ below: false, y: 86 });
		const low: HandlePosition = { side: 'column', index: 1, x: 130, y: 30, horizontal: false };
		const lowRect = CELL_RECT(100, 30);
		expect(plusButtonPosition(low, lowRect, 800)).toMatchObject({ below: true });
	});
});
