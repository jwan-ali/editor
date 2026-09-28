/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createTableGridState, TABLE_GRID_SIZE } from './table-grid.svelte';

describe('table-grid state', () => {
	it('TABLE_GRID_SIZE is 10', () => expect(TABLE_GRID_SIZE).toBe(10));

	it('the grid dimension matches its CSS twin (--ed-tgrid-size in tokens.css)', () => {
		// Two homes by necessity (the cell loop builds from the constant, the
		// `repeat()` needs a CSS length) — this test is the sync pin, the same
		// shape placement.test.ts uses for `--ed-viewport-margin`. Resolved from
		// the package root (Vite rewrites `import.meta.url` under the test
		// transform, so a relative read is unreliable).
		const css = readFileSync(resolve(process.cwd(), 'src/lib/editor/tokens.css'), 'utf8');
		const match = /--ed-tgrid-size:\s*(\d+)/.exec(css);
		expect(match?.[1]).toBe(String(TABLE_GRID_SIZE));
	});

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

	it('an arrow key with no cell under it is NOT consumed', () => {
		// A handler that consumes a key it did not act on takes it from the
		// browser and from every other listener for nothing. `preventDefault()`
		// used to sit ABOVE the `if (!cell)` guard, so a keydown landing between
		// cells (a displaced panel's unmount, a press on the panel's own chrome)
		// was swallowed having moved nothing — the defect `handleMenuKeys` was
		// fixed for one file over.
		const s = createTableGridState(
			() => null,
			vi.fn(),
			() => null
		);
		for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight']) {
			const e = new KeyboardEvent('keydown', { key, cancelable: true });
			Object.defineProperty(e, 'target', { value: document.createElement('div') });
			s.tableGridKeys(e);
			expect(e.defaultPrevented, key).toBe(false);
		}
		expect(s.tableHover).toBeNull();
	});

	it('an arrow key that DOES move a cell is consumed', () => {
		// The other direction, so the assertion above is not satisfied by a
		// handler that simply never prevents anything.
		const s = createTableGridState(
			() => null,
			vi.fn(),
			() => null
		);
		const container = document.createElement('div');
		const b = document.createElement('button');
		b.dataset.row = '2';
		b.dataset.col = '2';
		container.appendChild(b);
		s.tableGridEl = container;
		const e = new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true });
		Object.defineProperty(e, 'target', { value: b });
		s.tableGridKeys(e);
		expect(e.defaultPrevented).toBe(true);
		expect(s.tableHover).toEqual({ rows: 3, cols: 2 });
	});

	it('a non-finite preview row does not become a [data-row="NaN"] query', () => {
		// `clampCell(NaN)` was `NaN` — `Math.min(10, NaN)` is `NaN` and the
		// `Math.max` does not rescue it — so `Home`/`End` built a selector no
		// cell matches and moved focus nowhere. Reachable through the public
		// `tableHover` setter, which is the one path that can hand `clampCell` a
		// non-number. Same rule as roving's `wrapIndex`: non-finite clamps, it
		// never passes through.
		const s = createTableGridState(
			() => null,
			vi.fn(),
			() => null
		);
		s.tableHover = { rows: Number.NaN, cols: Number.NaN };
		s.tableGridKeys(new KeyboardEvent('keydown', { key: 'End' }));
		expect(s.tableHover).toEqual({ rows: 1, cols: TABLE_GRID_SIZE });
	});

	it('Home/End follow KEYBOARD focus, not a mouse hover on another row', () => {
		// `tableHover` is a preview written by `onmouseenter` with no focus
		// involved. Reading it here meant a pointer resting on row 7 while the
		// keyboard sat on row 3 sent `End` to row 7 — a row the keyboard user
		// never navigated to, and (via the template's `tabindex`) a migrated
		// tab stop.
		const s = createTableGridState(
			() => null,
			vi.fn(),
			() => null
		);
		s.tableHover = { rows: 3, cols: 5 };
		const cell = document.createElement('button');
		cell.dataset.row = '3';
		cell.dataset.col = '5';
		s.tableGridKeys(new KeyboardEvent('keydown', { key: 'End' }));
		// Sanity: no target → falls back to the preview row.
		expect(s.tableHover).toEqual({ rows: 3, cols: TABLE_GRID_SIZE });
		// Now a pointer parks the preview on row 7 while focus stays on row 3.
		s.tableHover = { rows: 7, cols: 1 };
		s.tableGridKeys(new KeyboardEvent('keydown', { key: 'Home' }));
		expect(s.tableHover).toEqual({ rows: 7, cols: 1 });
		// The focused cell is the authority when the event lands on one.
		Object.defineProperty(cell, 'closest', { value: () => cell });
		const keyed = new KeyboardEvent('keydown', { key: 'Home' });
		Object.defineProperty(keyed, 'target', { value: cell });
		s.tableGridKeys(keyed);
		expect(s.tableHover).toEqual({ rows: 3, cols: 1 });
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

	it('destroy releases the preview and the bound element', () => {
		// The shell's `destroy()` used to hand-write `tableGrid.tableHover = null`
		// because this was the one state in `state/` with no disposer — so a
		// future timer here would have had nowhere to be released, and nothing
		// would have said so until it leaked at runtime.
		const s = createTableGridState(
			() => null,
			vi.fn(),
			() => null
		);
		s.tableHover = { rows: 3, cols: 4 };
		s.tableGridEl = document.createElement('div');
		s.destroy();
		expect(s.tableHover).toBeNull();
		expect(s.tableGridEl).toBeNull();
	});
});
