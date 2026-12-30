<script lang="ts">
	import { Button, Input } from '@ja/ui';
	import {
		TABLE_GRID_CELLS,
		TABLE_GRID_SIZE,
		clampCell,
		gridCellSelector
	} from '../state/table-grid.svelte';
	import { asNode, isContainingShadowHost } from '../menu-dom';
	import { MediaQuery } from 'svelte/reactivity';
	import { BUTTON_PROPS } from '../constants';
	import type { TableGridState } from '../state/table-grid.svelte';
	import type { PanelState } from '../state/panel.svelte';
	import LiveRegion from './LiveRegion.svelte';
	import PanelShell from './PanelShell.svelte';
	import { useLabels } from '../labels-context';
	const { names, messages } = useLabels();

	let {
		panel,
		grid
	}: {
		panel: PanelState;
		grid: TableGridState;
	} = $props();

	// The cell the keyboard is on. The pointer's preview is `tableGrid.hover`, and neither is
	// announced: each cell has its own label.
	let roving = $state.raw<{ rows: number; cols: number } | null>(null);

	/** The tab stop as one number. A focused cell wins over a hovered one. */
	const activeCellIndex = $derived.by(() => {
		const cursor = roving ?? grid.hover;
		return cursor ? (cursor.rows - 1) * TABLE_GRID_SIZE + (cursor.cols - 1) : 0;
	});
	// Once per change rather than once per row.
	const activeRow = $derived(Math.floor(activeCellIndex / TABLE_GRID_SIZE));
	const activeCol = $derived(activeCellIndex % TABLE_GRID_SIZE);

	/** Built once per `labels` change rather than once per cell per render. */
	const cellLabels = $derived.by(() => {
		const cellName = names.tableCell;
		return TABLE_GRID_CELLS.map((r) => TABLE_GRID_CELLS.map((c) => cellName(r + 1, c + 1)));
	});

	/** Read live, because a hybrid device can gain or lose its fine pointer. */
	const finePointer = new MediaQuery('(hover: hover) and (pointer: fine)', true);

	/** What the region last said, so that nothing is said twice. */
	let spokenHover = $state.raw<{ rows: number; cols: number } | null>(null);
	/** Derived, so that it follows a change of language. */
	const hoverMessage = $derived(
		spokenHover && finePointer.current ? cellLabels[spokenHover.rows - 1]![spokenHover.cols - 1]! : ''
	);
	/** The strip's text. */
	const previewText = $derived(
		grid.hover
			? names.tablePreview(grid.hover.rows, grid.hover.cols)
			: names.tableSizeHint
	);
	const clearHoverMessage = () => {
		if (spokenHover) spokenHover = null;
	};
	function announceHover(rows: number, cols: number) {
		if (!finePointer.current) return;
		// The COMPARE is load-bearing, as in `grid.setHover`: an equal write invalidates.
		if (spokenHover?.rows === rows && spokenHover.cols === cols) return;
		spokenHover = { rows, cols };
	}

	/**
	 * The cell an event came from. `null`, not a default, when it cannot be read: a guess would
	 * insert the wrong table.
	 */
	function cellCoords(e: Event): { rows: number; cols: number } | null {
		const el = (e.currentTarget ?? e.target) as HTMLElement | null;
		const rows = Number(el?.dataset.row);
		const cols = Number(el?.dataset.col);
		// BOTH bounds: a coordinate past the grid indexes a label row that does not
		// exist, so drift here must refuse rather than throw inside the handler.
		if (
			!Number.isFinite(rows) ||
			!Number.isFinite(cols) ||
			rows < 1 ||
			cols < 1 ||
			rows > TABLE_GRID_SIZE ||
			cols > TABLE_GRID_SIZE
		)
			return null;
		return { rows, cols };
	}

	function onCellEnter(e: Event) {
		// `setHover`, not the raw setter: an equal-valued re-entry still invalidates.
		const coords = cellCoords(e);
		if (!coords) return;
		const { rows, cols } = coords;
		grid.setHover(rows, cols);
		announceHover(rows, cols);
	}

	/** Only leaving the GRID clears the preview, because `mouseleave` does not bubble. */
	function onGridLeave() {
		clearHoverMessage();
		grid.clearHover();
	}

	function onCellFocus(e: Event) {
		const coords = cellCoords(e);
		if (!coords) return;
		const { rows, cols } = coords;
		roving = { rows, cols };
		// `setHover`, not the raw setter: `focusCell` has ALREADY moved the cursor
		// here, and an equal-but-distinct literal still invalidates.
		grid.setHover(rows, cols);
		// A keyboard move is not a hover; the cell's own `aria-label` speaks it.
		clearHoverMessage();
	}

	/** The store answers whether the document changed; `false` is announced here
	 * because this panel is the only surface that knows the press happened. */
	function announceInsert(inserted: boolean) {
		if (!inserted) panel.announce(messages.actionFailed);
	}

	function onCellClick(e: Event) {
		const coords = cellCoords(e);
		if (!coords) return;
		announceInsert(grid.insertTableFromGrid(coords));
	}

	/**
	 * The size as numbers: 9 × 3 takes six arrow presses in the grid. Both ways end in
	 * `insertTableFromGrid`. `null` is what Svelte gives for an empty number field.
	 */
	// 3×3 while the GRID's cursor starts at 1×1 (keyboard ENTRY begins there;
	// these fields are a size to INSERT). The clamp below must not differ.
	type SizeField = 'rows' | 'cols';
	let typed = $state<Record<SizeField, number | null>>({ rows: 3, cols: 3 });

	/** An empty field is 1. */
	const clampSize = (value: number | null): number => clampCell(Number(value));

	/** For the button's label and for what it inserts. */
	const typedSize = $derived({ rows: clampSize(typed.rows), cols: clampSize(typed.cols) });

	/** Normalize one field IN PLACE: the form is `novalidate`, so the clamp has to
	 * reach the INPUT as well as the command. `clampSize` stays the one clamp. */
	function clampTyped(field: SizeField) {
		typed[field] = clampSize(typed[field]);
	}

	function insertTyped() {
		clampTyped('rows');
		clampTyped('cols');
		announceInsert(grid.insertTableFromGrid(typedSize));
	}

	// The first cell, for a panel opened from the keyboard.
	const FOCUS_SELECTOR = gridCellSelector(1, 1);
</script>

<!-- The typed form's one field, twice: the two differ only in which binding and
     label they take, and the pair used to be nine lines written out each. -->
{#snippet sizeField(field: SizeField, label: string)}
	<label class="ed-tsize-field">
		{label}
		<Input
			class="ed-tsize-input"
			type="number"
			inputmode="numeric"
			min="1"
			max={TABLE_GRID_SIZE}
			bind:value={
				() => typed[field] ?? undefined,
				(v) => (typed[field] = typeof v === 'number' ? v : null)
			}
			onchange={() => clampTyped(field)}
		/>
	</label>
{/snippet}

<PanelShell
	{panel}
	role="dialog"
	label={names.table}
	extraClass="ed-panel--table"
	onkeydown={grid.keys}
	focusSelector={FOCUS_SELECTOR}
	bind:element={grid.gridEl}
>
	<div
		class="ed-tgrid"
		style:--ed-tgrid-size={TABLE_GRID_SIZE}
		role="group"
		aria-label={names.tableSize}
		onmouseleave={onGridLeave}
		onfocusoutcapture={(e) => {
			// Cleared when the focus leaves the grid, or the tab stop would stay on a cell nothing
			// points at. Captured, because a move between two cells blurs one too. `asNode`: a lost
			// focus can report a window, and `contains` would throw.
			const next = asNode(e.relatedTarget);
			const grid = asNode(e.currentTarget);
			// The shadow-root half: a delegated focusout retargets `relatedTarget`.
			if (next && (grid?.contains(next) || isContainingShadowHost(next, grid))) return;
			roving = null;
			// Not the preview, since the pointer may still be over the grid.
			clearHoverMessage();
		}}
	>
		{#each TABLE_GRID_CELLS as r (r)}
			{const rowLabels = $derived(cellLabels[r]!)}
			<!-- Read once per ROW: a cell comparing for itself would cost 600 reads per move. -->
			{const rowInPreview = $derived(grid.hover !== null && r < grid.hover.rows)}
			{const previewCols = $derived(grid.hover?.cols ?? 0)}
			<!-- No `role="row"`: the cells are buttons, and a grid's roles would hide that. -->
			<div class="ed-tgrid-row">
				{#each TABLE_GRID_CELLS as c (c)}
					{const rows = $derived(r + 1)}
					{const cols = $derived(c + 1)}
					<button
						type="button"
						class={['ed-tcell', rowInPreview && c < previewCols && 'is-on']}
						data-row={rows}
						data-col={cols}
						tabindex={r === activeRow && c === activeCol ? 0 : -1}
						aria-label={rowLabels[c]}
						onmouseenter={onCellEnter}
						onfocus={onCellFocus}
						onclick={onCellClick}
					></button>
				{/each}
			</div>
		{/each}
	</div>
	<div class="ed-tgrid-label" aria-hidden="true">
		{previewText}
	</div>
	<!-- A FORM, so that Enter submits. It stops the event, because the editor may sit in the host's
	     own form: see docs/details/editor-shell.md §"The form boundary". `novalidate`, because a
	     number that is too large is reduced and not refused. -->
	<form
		class="ed-tsize"
		role="group"
		aria-label={names.tableSizeForm}
		novalidate
		onsubmit={(e) => {
			e.preventDefault();
			e.stopPropagation();
			insertTyped();
		}}
	>
		{@render sizeField('rows', names.tableRows)}
		<span aria-hidden="true">×</span>
		{@render sizeField('cols', names.tableColumns)}
		<!-- The size in the name, not a bare "Insert": see `typedSize`. -->
		<Button {...BUTTON_PROPS.compactPrimary} type="submit">
			{names.tableInsert(typedSize.rows, typedSize.cols)}
		</Button>
	</form>
	<!-- For the pointer, outside the grid's group so that it is read only when it changes. It says
	     what the strip above shows. -->
	<LiveRegion message={hoverMessage} />
</PanelShell>
