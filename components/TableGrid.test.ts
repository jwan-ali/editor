/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import TableGrid from './TableGrid.svelte';
import { createPanelState } from '../state/panel.svelte';
import { createTableGridState, TABLE_GRID_SIZE } from '../state/table-grid.svelte';
import type { ComponentProps } from 'svelte';

/**
 * `TableGrid` was the one untested component carrying real component-local
 * logic: the two-cursor `tabindex` expression (focus-only `roving` vs
 * hover-only `tableHover`) and the memoized label table. `Editor.svelte`
 * imports it, so it was "covered" by the import — but the panel is never opened
 * in `Editor.mount.test.ts`, so it rendered nothing.
 *
 * The behavior under test is the contract in `docs/editor.md`: a pointer resting
 * on a cell must not move the tab stop out from under the focused one (that sent
 * Shift+Tab out of the grid), and `Home`/`End` must follow the KEYBOARD cursor,
 * not the hover preview.
 */

const mounted: unknown[] = [];
afterEach(async () => {
	while (mounted.length) await unmount(mounted.pop() as never);
	document.body.replaceChildren();
});

async function mountGrid() {
	const panel = createPanelState({ getReadonly: () => false });
	const close = vi.fn();
	const insertTable = vi.fn(() => ({ run: vi.fn() }));
	const editor = {
		// `liveEditor` reads `isDestroyed` before any command, so the double
		// needs it — without it the dispatch is refused before `insertTable`.
		isDestroyed: false,
		chain: () => ({ focus: () => ({ insertTable }) })
	} as unknown as import('@tiptap/core').Editor;
	const grid = createTableGridState(
		() => editor,
		close as unknown as () => void,
		() => null
	);
	const trigger = document.createElement('button');
	document.body.appendChild(trigger);
	panel.toggleMenu('table', trigger);
	const instance = mount(TableGrid, {
		target: document.body,
		props: { panel, grid } as ComponentProps<typeof TableGrid>
	});
	mounted.push(instance);
	await tick();
	return { panel, grid, close, insertTable, instance };
}

const cells = (): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>('.ed-tcell')];
const tabStops = (): HTMLElement[] => cells().filter((c) => c.getAttribute('tabindex') === '0');
const cell = (row: number, col: number): HTMLElement =>
	document.body.querySelector<HTMLElement>(`[data-row="${row}"][data-col="${col}"]`)!;

/**
 * Dispatch on the FOCUSED element, not the panel. The keydown originates on the
 * focused `<button>` and bubbles to `PanelShell`'s handler, which is what lets
 * `tableGridKeys` read the focused cell off `e.target` — a synthetic dispatch
 * on the panel root has no cell to read, so `Home`/`End` would fall back to the
 * hover row and the test would pass for the wrong reason.
 */
function press(key: string, init: KeyboardEventInit = {}) {
	const target =
		(document.activeElement as HTMLElement | null)?.closest?.('.ed-tcell') ??
		(document.activeElement as HTMLElement | null) ??
		(document.body.querySelector('.ed-panel') as HTMLElement);
	const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
	target.dispatchEvent(e);
	return e;
}

describe('TableGrid', () => {
	it('renders a full grid with a verb in every cell name', async () => {
		await mountGrid();
		const all = cells();
		expect(all).toHaveLength(TABLE_GRID_SIZE * TABLE_GRID_SIZE);
		// The verb is IN the accessible name and there is deliberately no live
		// region beside it, so one focus move announces once.
		expect(all[0].getAttribute('aria-label')).toBe('Insert 1 by 1 table');
		const last = all[all.length - 1];
		expect(last.getAttribute('aria-label')).toBe(
			`Insert ${TABLE_GRID_SIZE} by ${TABLE_GRID_SIZE} table`
		);
	});

	it('starts with exactly one tab stop and no roving cursor', async () => {
		// Nothing focused yet and no hover: 1×1 is the initial tab stop, which is
		// also where `focusPanelOnOpen` aims a keyboard open.
		await mountGrid();
		const stops = tabStops();
		expect(stops).toHaveLength(1);
		expect(stops[0]).toBe(cell(1, 1));
	});

	it('a pointer sweep moves the highlight and the tab stop together', async () => {
		const { grid } = await mountGrid();
		cell(3, 4).dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
		await tick();
		expect(cell(3, 4).classList.contains('is-on')).toBe(true);
		expect(tabStops()).toHaveLength(1);
		expect(tabStops()[0]).toBe(cell(3, 4));
		expect(grid.tableHover).toEqual({ rows: 3, cols: 4 });
	});

	it('focusing a cell takes the tab stop from the hover, not the other way round', async () => {
		// The whole point of the two cursors. Hover (4,4) first, then keyboard to
		// (7,7): the tab stop must follow FOCUS, or Shift+Tab re-enters the grid
		// on a cell nothing points at.
		const { grid } = await mountGrid();
		cell(4, 4).dispatchEvent(new MouseEvent('mouseenter'));
		await tick();
		expect(tabStops()[0]).toBe(cell(4, 4));
		cell(7, 7).focus();
		await tick();
		expect(tabStops()).toHaveLength(1);
		expect(tabStops()[0]).toBe(cell(7, 7));
		// `onfocus` deliberately moves BOTH cursors: the preview must not keep
		// pointing at a row the keyboard user has left, or the highlighted
		// "Insert N × M" label would disagree with the focused cell's own name.
		expect(grid.tableHover).toEqual({ rows: 7, cols: 7 });
	});

	it('a resting pointer does not steal the tab stop back from the focused cell', async () => {
		// The regression this component's contract exists for: hover driving
		// `tabindex` moved the tab stop out from under the focused cell.
		const { grid } = await mountGrid();
		cell(2, 2).focus();
		await tick();
		expect(tabStops()[0]).toBe(cell(2, 2));
		// The pointer wanders over a different row entirely.
		cell(9, 1).dispatchEvent(new MouseEvent('mouseenter'));
		await tick();
		expect(tabStops()).toHaveLength(1);
		expect(tabStops()[0]).toBe(cell(2, 2));
		// …while the visible preview does follow the pointer.
		expect(grid.tableHover).toEqual({ rows: 9, cols: 1 });
	});

	it('clears the roving cursor on blur so the tab stop falls back to the highlight', async () => {
		// Without the `onblurcapture` counterpart, `roving` outlived focus: arrow
		// to 3×3, click the label strip, and the visible highlight said 7×1 while
		// the tab stop stayed on 3×3. There is no live region to correct it.
		await mountGrid();
		cell(3, 3).focus();
		await tick();
		expect(tabStops()[0]).toBe(cell(3, 3));
		// The pointer wanders, then focus leaves the group entirely. The panel's
		// label strip is `aria-hidden` and not focusable, so the "clicked the
		// label strip" case is modelled with a real focusable control outside the
		// grid — what matters is that focus crossed the container boundary.
		cell(9, 1).dispatchEvent(new MouseEvent('mouseenter'));
		await tick();
		const outside = document.createElement('button');
		document.body.appendChild(outside);
		outside.focus();
		await tick();
		// The roving cursor is gone, so the tab stop tracks the hover again.
		expect(tabStops()).toHaveLength(1);
		expect(tabStops()[0]).toBe(cell(9, 1));
	});

	it('keeps the tab stop while focus moves WITHIN the grid', async () => {
		// The capture-phase `onblur` must not fire on an intra-grid move, or every
		// arrow press would drop the roving cursor and reset the tab stop.
		const { grid } = await mountGrid();
		expect(grid.tableHover).toBeNull();
		cell(1, 1).focus();
		await tick();
		cell(2, 2).focus();
		await tick();
		expect(tabStops()).toHaveLength(1);
		expect(tabStops()[0]).toBe(cell(2, 2));
		expect(grid.tableHover).toEqual({ rows: 2, cols: 2 });
	});

	it('arrow keys CLAMP at the edges rather than wrapping', async () => {
		// A spatial grid that jumps edge-to-edge reads as a bug, unlike menu
		// roving — the reason this grid has its own math.
		const { grid } = await mountGrid();
		cell(1, 1).focus();
		await tick();
		press('ArrowUp');
		press('ArrowLeft');
		await tick();
		expect(grid.tableHover).toEqual({ rows: 1, cols: 1 });
		expect(document.activeElement).toBe(cell(1, 1));

		cell(TABLE_GRID_SIZE, TABLE_GRID_SIZE).focus();
		await tick();
		press('ArrowDown');
		press('ArrowRight');
		await tick();
		expect(grid.tableHover).toEqual({ rows: TABLE_GRID_SIZE, cols: TABLE_GRID_SIZE });
	});

	it('Home/End follow the focused row, not the hover preview', async () => {
		// The keyboard user never navigated to the hovered row, so End must not
		// jump there.
		const { grid } = await mountGrid();
		cell(2, 2).focus();
		await tick();
		cell(8, 1).dispatchEvent(new MouseEvent('mouseenter'));
		await tick();
		press('End');
		await tick();
		expect(grid.tableHover).toEqual({ rows: 2, cols: TABLE_GRID_SIZE });
		expect(document.activeElement).toBe(cell(2, TABLE_GRID_SIZE));
		press('Home');
		await tick();
		expect(grid.tableHover).toEqual({ rows: 2, cols: 1 });
	});

	it('a modified navigation key is left to the browser', async () => {
		const { grid } = await mountGrid();
		cell(3, 3).focus();
		await tick();
		const e = press('ArrowDown', { metaKey: true });
		await tick();
		expect(e.defaultPrevented).toBe(false);
		expect(grid.tableHover).toEqual({ rows: 3, cols: 3 });
	});

	it('clicking a cell inserts that size and closes the panel', async () => {
		const { insertTable, close } = await mountGrid();
		// Hover first, the way a real click is preceded — and note the assertion
		// below is about the CLICKED cell, not this one.
		cell(3, 5).dispatchEvent(new MouseEvent('mouseenter'));
		await tick();
		cell(3, 5).click();
		await tick();
		expect(insertTable).toHaveBeenCalledWith({ rows: 3, cols: 5, withHeaderRow: true });
		expect(close).toHaveBeenCalled();
	});

	it('inserts the cell the click came from, not the one the pointer is resting on', async () => {
		// The two-cursor rule the module states — and the one `tableGridKeys`'s
		// Home/End already honours by reading the FOCUSED row. The insert read
		// the shared `tableHover` instead, which is the pointer's value: a
		// keyboard user focused on (1,1) with the pointer wandering over (7,1)
		// inserted a 7×1 table while the tab stop and focus ring were still on
		// (1,1).
		//
		// `tableGridKeys` delegates Enter/Space to NATIVE button activation, so in
		// a browser the click lands on the focused button. jsdom does not
		// synthesise a click from a keypress on a `<button>`, so the click is
		// dispatched on the focused cell here — which is the state that
		// delegation produces, and the state under test.
		const { insertTable, grid } = await mountGrid();
		cell(1, 1).focus();
		await tick();
		// Pointer wanders off the focused cell.
		cell(7, 1).dispatchEvent(new MouseEvent('mouseenter'));
		await tick();
		expect(grid.tableHover).toEqual({ rows: 7, cols: 1 });
		// The activation a native Enter produces: a click on the FOCUSED cell.
		cell(1, 1).click();
		await tick();
		expect(insertTable).toHaveBeenCalledWith({ rows: 1, cols: 1, withHeaderRow: true });
	});

	it('a mouse click after the pointer roamed still inserts the clicked cell', async () => {
		// The mirror case, and the reason the fix reads the event's cell rather
		// than preferring the component's `roving` cursor: a pointer user who
		// focuses one cell and then moves to another must get the one they click.
		const { insertTable } = await mountGrid();
		cell(2, 2).focus();
		await tick();
		cell(4, 6).dispatchEvent(new MouseEvent('mouseenter'));
		await tick();
		cell(4, 6).click();
		await tick();
		expect(insertTable).toHaveBeenCalledWith({ rows: 4, cols: 6, withHeaderRow: true });
	});

	it('names the panel for assistive tech', async () => {
		await mountGrid();
		const shell = document.body.querySelector('.ed-panel');
		expect(shell?.getAttribute('aria-label')).toBe('Insert table');
	});
});
