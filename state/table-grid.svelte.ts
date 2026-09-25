// Table size picker state — 10×10 Word-style grid.

import type { Editor } from '@tiptap/core';
import { handleEscape } from '../roving';

export const TABLE_GRID_SIZE = 10;
export const TABLE_GRID_CELLS = Array.from({ length: TABLE_GRID_SIZE }, (_, i) => i);

// Hoisted (not per keydown): the arrow→delta map never changes.
const GRID_STEP: Record<string, [number, number]> = {
	ArrowUp: [-1, 0],
	ArrowDown: [1, 0],
	ArrowLeft: [0, -1],
	ArrowRight: [0, 1]
};

export function createTableGridState(
	getEditor: () => Editor | null,
	closeMenu: () => void,
	getOpenTriggerEl: () => HTMLElement | null
) {
	let tableGridEl = $state<HTMLDivElement | null>(null);
	let tableHover = $state<{ rows: number; cols: number } | null>(null);

	function insertTableFromGrid() {
		const hover = tableHover;
		// Always clear the preview — even when there is no editor — so a
		// failed/early attempt never leaves a stale highlight.
		tableHover = null;
		const editor = getEditor();
		if (!editor || editor.isDestroyed || !hover) return;
		const { rows, cols } = hover;
		if (editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run() === false)
			return;
		closeMenu();
	}

	function tableGridKeys(e: KeyboardEvent) {
		if (handleEscape(e, closeMenu, getOpenTriggerEl())) return;
		if (e.key === 'Tab') {
			closeMenu();
			return;
		}
		if (e.key === 'Enter' || e.key === ' ') {
			// Native button activation already clicks: let it win on button
			// targets so Enter/Space doesn't insert twice (keydown insert +
			// queued native click after closeMenu unmounts the grid).
			const target = e.target as HTMLElement | null;
			if (target?.closest?.('button')) return;
			e.preventDefault();
			insertTableFromGrid();
			return;
		}
		if (
			(e.key === 'ArrowUp' ||
				e.key === 'ArrowDown' ||
				e.key === 'ArrowLeft' ||
				e.key === 'ArrowRight' ||
				e.key === 'Home' ||
				e.key === 'End') &&
			(e.ctrlKey || e.metaKey || e.altKey || e.shiftKey)
		)
			return;
		const [dr, dc] = GRID_STEP[e.key] ?? [0, 0];
		if (!dr && !dc) {
			// Spreadsheet parity with the other floating surfaces (Home/End):
			// jump to the first/last column of the current row. Without a
			// hover yet, anchor from 1×1.
			if (e.key === 'Home' || e.key === 'End') {
				e.preventDefault();
				const base = tableHover ?? { rows: 1, cols: 1 };
				const next = { rows: base.rows, cols: e.key === 'Home' ? 1 : TABLE_GRID_SIZE };
				tableHover = next;
				tableGridEl
					?.querySelector<HTMLButtonElement>(`[data-row="${next.rows}"][data-col="${next.cols}"]`)
					?.focus();
			}
			return;
		}
		e.preventDefault();
		const cell = (e.target as HTMLElement | null)?.closest?.('button') as HTMLElement | null;
		if (!cell) return;
		// Cells are 1-based (data-row/data-col). Clamped (not wrapped like menu
		// roving): a spatial grid that jumps from edge to edge on arrow keys
		// reads as a bug, not a shortcut. Non-cell targets carry no dataset —
		// without the guard the hover becomes {NaN, NaN} and clears the grid.
		const curR = Number(cell.dataset.row);
		const curC = Number(cell.dataset.col);
		if (!Number.isFinite(curR) || !Number.isFinite(curC)) return;
		const clampCell = (v: number) => Math.max(1, Math.min(TABLE_GRID_SIZE, v));
		const rr = dr !== 0 ? clampCell(curR + dr) : curR;
		const cc = dc !== 0 ? clampCell(curC + dc) : curC;
		tableHover = { rows: rr, cols: cc };
		tableGridEl?.querySelector<HTMLButtonElement>(`[data-row="${rr}"][data-col="${cc}"]`)?.focus();
	}

	return {
		get tableGridEl() {
			return tableGridEl;
		},
		set tableGridEl(v: HTMLDivElement | null) {
			tableGridEl = v;
		},
		get tableHover() {
			return tableHover;
		},
		set tableHover(v: { rows: number; cols: number } | null) {
			tableHover = v;
		},
		insertTableFromGrid,
		tableGridKeys
	};
}

export type TableGridState = ReturnType<typeof createTableGridState>;
