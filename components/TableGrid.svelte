<script lang="ts">
	import { onMount } from 'svelte';
	import type { TableGridState } from '../state/table-grid.svelte';
	import type { PanelState } from '../state/panel.svelte';
	import { TABLE_GRID_CELLS } from '../state/table-grid.svelte';

	let { panel, grid }: { panel: PanelState; grid: TableGridState } = $props();

	// Autofocus 1×1 so keyboard users can arrow immediately (roving tabindex
	// takes it from there) — but only when focus is already inside the grid
	// or the opener was keyboard-driven (trigger matches :focus-visible). A
	// mouse open keeps focus on the trigger instead of yanking it (same
	// contract as MenuPanel's conditional focus).
	onMount(() => {
		const root = grid.tableGridEl;
		if (!root) return;
		const active = document.activeElement as HTMLElement | null;
		const trigger = panel.openTriggerEl;
		let keyboardOpen: boolean;
		try {
			keyboardOpen = !!trigger && trigger === active && trigger.matches(':focus-visible');
		} catch {
			keyboardOpen = false;
		}
		if (root.contains(active) || keyboardOpen) {
			root.querySelector<HTMLButtonElement>('[data-row="1"][data-col="1"]')?.focus();
		}
	});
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
	<div class="ed-tgrid" role="group" aria-label="Table size">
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
					{@const isActive = grid.tableHover?.rows === rows && grid.tableHover?.cols === cols}
					<button
						type="button"
						class="ed-tcell"
						class:is-on={highlighted}
						data-row={rows}
						data-col={cols}
						tabindex={grid.tableHover === null && rows === 1 && cols === 1 ? 0 : isActive ? 0 : -1}
						aria-label={`${rows} by ${cols} table`}
						onmouseenter={() => (grid.tableHover = { rows, cols })}
						onfocus={() => (grid.tableHover = { rows, cols })}
						onclick={() => grid.insertTableFromGrid()}
					></button>
				{/each}
			</div>
		{/each}
	</div>
	<div class="ed-tgrid-lbl" aria-live="polite" aria-atomic="true">
		{#if grid.tableHover}
			Insert {grid.tableHover.rows} × {grid.tableHover.cols} table
		{:else}
			Choose table size
		{/if}
	</div>
</div>
