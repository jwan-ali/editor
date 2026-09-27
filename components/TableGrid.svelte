<script module lang="ts">
	// Module scope so the label table below is built once per module, not once
	// per mount (this panel mounts on every open of the table menu). The size
	// constants ride along here because the labels derive from them, and
	// Svelte forbids re-declaring a module binding in the instance script —
	// which can still read both.
	import { TABLE_GRID_CELLS, TABLE_GRID_SIZE } from '../state/table-grid.svelte';

	/**
	 * Pre-built `aria-label` strings, one per cell. A diagonal pointer sweep
	 * fires ~10 `mouseenter` events, each re-rendering all 100 cells — building
	 * 100 template literals per event (~1000 per sweep) for a value that never
	 * changes.
	 */
	const TABLE_GRID_LABELS: string[][] = TABLE_GRID_CELLS.map((r) =>
		TABLE_GRID_CELLS.map((c) => `${r + 1} by ${c + 1} table`)
	);
</script>

<script lang="ts">
	import { onMount } from 'svelte';
	import type { TableGridState } from '../state/table-grid.svelte';
	import type { PanelState } from '../state/panel.svelte';
	import PanelShell from './PanelShell.svelte';
	import { focusPanelOnOpen } from '../panel-focus';

	let { panel, grid }: { panel: PanelState; grid: TableGridState } = $props();

	// Screen-reader announcement tracks keyboard focus only — mouse hover
	// updates the visual preview every cell, which would spam the live region
	// on every pointer move. Focus (Tab/arrow keys) sets both the preview and
	// the announcement; hover sets the preview alone.
	//
	// `tableHover` is deliberately NOT the roving cursor, though the template
	// below reads it for `tabindex`: it is a replace-only preview, and letting
	// a mouse hover drive `tabindex` moved the tab stop out from under the
	// focused cell (Shift+Tab then exited the grid) and fed the Home/End row
	// in `tableGridKeys`. `roving` is the focus-only cursor, written from
	// `onfocus` alongside the announcement.
	let announced: { rows: number; cols: number } | null = $state(null);
	let roving: { rows: number; cols: number } | null = $state(null);

	// Autofocus 1×1 on a KEYBOARD open so keyboard users can arrow
	// immediately (roving tabindex takes it from there) — the shared
	// conditional contract via focusPanelOnOpen (same as MenuPanel): a mouse
	// open keeps focus on the trigger. Stated as "on open" this read as an
	// unconditional promise the helper does not keep.
	onMount(() => {
		focusPanelOnOpen(grid.tableGridEl, panel.openTriggerEl, '[data-row="1"][data-col="1"]');
	});
</script>

<PanelShell
	{panel}
	role="dialog"
	label="Insert table"
	extraClass="ed-panel--table"
	onkeydown={grid.tableGridKeys}
	bind:element={grid.tableGridEl}
>
	<div
		class="ed-tgrid"
		style:--ed-tgrid-size={TABLE_GRID_SIZE}
		role="group"
		aria-label="Table size"
	>
		{#each TABLE_GRID_CELLS as r (r)}
			<!-- Plain layout row (not role="row"): the cells are buttons, not
			     gridcells — a gridcell role on a <button> hides its button
			     semantics from AT, and display:contents rows (needed for the
			     flat 10-column CSS grid) are dropped from some AT trees. -->
			<div class="ed-tgrid-row">
				{#each TABLE_GRID_CELLS as c (c)}
					{@const rows = r + 1}
					{@const cols = c + 1}
					{@const highlighted =
						grid.tableHover !== null && r < grid.tableHover.rows && c < grid.tableHover.cols}
					{@const isActive =
						(roving ?? grid.tableHover)?.rows === rows &&
						(roving ?? grid.tableHover)?.cols === cols}
					<button
						type="button"
						class="ed-tcell"
						class:is-on={highlighted}
						data-row={rows}
						data-col={cols}
						tabindex={roving === null && grid.tableHover === null && rows === 1 && cols === 1
							? 0
							: isActive
								? 0
								: -1}
						aria-label={TABLE_GRID_LABELS[r][c]}
						onmouseenter={() => (grid.tableHover = { rows, cols })}
						onfocus={() => {
							roving = { rows, cols };
							grid.tableHover = { rows, cols };
							announced = { rows, cols };
						}}
						onclick={() => grid.insertTableFromGrid()}
					></button>
				{/each}
			</div>
		{/each}
	</div>
	<div class="ed-tgrid-lbl" aria-hidden="true">
		{#if grid.tableHover}
			Insert {grid.tableHover.rows} × {grid.tableHover.cols} table
		{:else}
			Choose table size
		{/if}
	</div>
	<!-- Keyboard-only live region (see above): mouse hover never lands here. -->
	<span class="ed-sr-only" aria-live="polite" aria-atomic="true">
		{#if announced}Insert {announced.rows} by {announced.cols} table{/if}
	</span>
</PanelShell>
