<script lang="ts">
	import type { TableGridState } from '../state/table-grid.svelte';
	import type { PanelState } from '../state/panel.svelte';
	import { TABLE_GRID_CELLS } from '../state/table-grid.svelte';

	let { panel, grid }: { panel: PanelState; grid: TableGridState } = $props();
</script>

<div
	bind:this={grid.tableGridEl}
	class="ed-panel ed-panel--table"
	role="dialog"
	aria-label="Insert table"
	tabindex="-1"
	use:panel.panelAction
	onkeydown={grid.tableGridKeys}
>
	<div class="ed-tgrid" role="grid" aria-label="Table size">
		{#each TABLE_GRID_CELLS as r (r)}
			<!-- Row wrapper for the ARIA grid pattern (grid > row > gridcell).
			     display:contents keeps the flat 10-col CSS grid layout. -->
			<div role="row" aria-rowindex={r + 1} style="display: contents">
				{#each TABLE_GRID_CELLS as c (c)}
					{@const rows = r + 1}
					{@const cols = c + 1}
					<button
						type="button"
						class="ed-tcell"
						class:is-on={grid.tableHover !== null &&
							r < grid.tableHover.rows &&
							c < grid.tableHover.cols}
						data-row={rows}
						data-col={cols}
						role="gridcell"
						aria-label={`${rows} by ${cols} table`}
						onmouseenter={() => (grid.tableHover = { rows, cols })}
						onfocus={() => (grid.tableHover = { rows, cols })}
						onclick={() => grid.insertTableFromGrid()}
					></button>
				{/each}
			</div>
		{/each}
	</div>
	<div class="ed-tgrid-lbl" aria-live="polite">
		{#if grid.tableHover}
			Insert {grid.tableHover.rows} × {grid.tableHover.cols} table
		{:else}
			Choose a size…
		{/if}
	</div>
</div>
