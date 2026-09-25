/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { createTableGridState, TABLE_GRID_SIZE } from './table-grid.svelte';

describe('table-grid state', () => {
	it('TABLE_GRID_SIZE is 10', () => expect(TABLE_GRID_SIZE).toBe(10));

	it('insertTableFromGrid is no-op without editor or hover', () => {
		const s = createTableGridState(
			() => null,
			vi.fn(),
			() => null
		);
		expect(() => s.insertTableFromGrid()).not.toThrow();
	});

	it('insertTableFromGrid calls insertTable and closes menu', () => {
		const close = vi.fn();
		const insertTable = vi.fn(() => ({ run: vi.fn() }));
		const editor = {
			chain: () => ({ focus: () => ({ insertTable }) })
		} as unknown as import('@tiptap/core').Editor;
		const s = createTableGridState(
			() => editor,
			close,
			() => null
		);
		s.tableHover = { rows: 3, cols: 2 };
		s.insertTableFromGrid();
		expect(close).toHaveBeenCalled();
		expect(insertTable).toHaveBeenCalledWith({ rows: 3, cols: 2, withHeaderRow: true });
	});

	it('tableGridKeys Escape closes and refocuses trigger', () => {
		const close = vi.fn();
		const focus = vi.fn();
		const trigger = { focus } as unknown as HTMLElement;
		const s = createTableGridState(
			() => null,
			close,
			() => trigger
		);
		const e = new KeyboardEvent('keydown', { key: 'Escape' });
		s.tableGridKeys(e);
		expect(close).toHaveBeenCalled();
		expect(focus).toHaveBeenCalled();
	});

	it('tableGridKeys Enter inserts table', () => {
		const close = vi.fn();
		const insertTable = vi.fn(() => ({ run: vi.fn() }));
		const editor = {
			chain: () => ({ focus: () => ({ insertTable }) })
		} as unknown as import('@tiptap/core').Editor;
		const s = createTableGridState(
			() => editor,
			close,
			() => null
		);
		s.tableHover = { rows: 2, cols: 2 };
		s.tableGridKeys(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(insertTable).toHaveBeenCalled();
	});

	it('arrow keys move the hover one cell (clamped at the edges, not wrapped)', () => {
		const s = createTableGridState(
			() => null,
			vi.fn(),
			() => null
		);
		const container = document.createElement('div');
		// Build minimal button grid
		for (let r = 1; r <= 10; r++)
			for (let c = 1; c <= 10; c++) {
				const b = document.createElement('button');
				b.dataset.row = String(r);
				b.dataset.col = String(c);
				if (r === 1 && c === 1) b.id = 'cur';
				if (r === 10 && c === 10) b.id = 'edge';
				container.appendChild(b);
			}
		s.tableGridEl = container;
		const cur = container.querySelector('#cur') as HTMLElement;
		// jsdom: closest('button') on cur returns itself
		const e = new KeyboardEvent('keydown', { key: 'ArrowDown' });
		Object.defineProperty(e, 'target', { value: cur });
		s.tableGridKeys(e);
		expect(s.tableHover).toEqual({ rows: 2, cols: 1 });
		// At the far edge arrows clamp instead of wrapping to the far side.
		const edge = container.querySelector('#edge') as HTMLElement;
		const e2 = new KeyboardEvent('keydown', { key: 'ArrowRight' });
		Object.defineProperty(e2, 'target', { value: edge });
		s.tableGridKeys(e2);
		expect(s.tableHover).toEqual({ rows: 10, cols: 10 });
	});

	it('arrow keys from a target without cell data leave hover untouched', () => {
		const s = createTableGridState(
			() => null,
			vi.fn(),
			() => null
		);
		const e = new KeyboardEvent('keydown', { key: 'ArrowRight' });
		Object.defineProperty(e, 'target', { value: document.createElement('div') });
		expect(() => s.tableGridKeys(e)).not.toThrow();
		expect(s.tableHover).toBeNull();
	});

	it('arrow keys with a null target do not throw (guarded closest)', () => {
		const s = createTableGridState(
			() => null,
			vi.fn(),
			() => null
		);
		const e = new KeyboardEvent('keydown', { key: 'ArrowDown' });
		Object.defineProperty(e, 'target', { value: null });
		expect(() => s.tableGridKeys(e)).not.toThrow();
		expect(s.tableHover).toBeNull();
	});

	it('Home/End jump to the first/last column of the current row', () => {
		const s = createTableGridState(
			() => null,
			vi.fn(),
			() => null
		);
		s.tableHover = { rows: 3, cols: 5 };
		s.tableGridKeys(new KeyboardEvent('keydown', { key: 'Home' }));
		expect(s.tableHover).toEqual({ rows: 3, cols: 1 });
		s.tableGridKeys(new KeyboardEvent('keydown', { key: 'End' }));
		expect(s.tableHover).toEqual({ rows: 3, cols: TABLE_GRID_SIZE });
	});

	it('Home without a hover anchors from 1x1', () => {
		const s = createTableGridState(
			() => null,
			vi.fn(),
			() => null
		);
		s.tableGridKeys(new KeyboardEvent('keydown', { key: 'Home' }));
		expect(s.tableHover).toEqual({ rows: 1, cols: 1 });
	});

	it('Tab dismisses the grid without preventing the browser default', () => {
		const close = vi.fn();
		const s = createTableGridState(
			() => null,
			close,
			() => null
		);
		const e = new KeyboardEvent('keydown', { key: 'Tab', cancelable: true });
		s.tableGridKeys(e);
		expect(close).toHaveBeenCalledOnce();
		expect(e.defaultPrevented).toBe(false);
	});
});
