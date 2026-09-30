<script module lang="ts">
	// Module scope so the label table below is built once per module, not once
	// per mount (this panel mounts on every open of the table menu). The size
	// constants ride along here because the labels derive from them, and
	// Svelte forbids re-declaring a module binding in the instance script —
	// which can still read both.
	import { TABLE_GRID_CELLS, TABLE_GRID_SIZE, gridCellSelector } from '../state/table-grid.svelte';

	/**
	 * Pre-built `aria-label` strings, one per cell. A diagonal pointer sweep
	 * fires ~10 `mouseenter` events, each re-rendering all 100 cells — building
	 * 100 template literals per event (~1000 per sweep) for a value that never
	 * changes.
	 *
	 * The verb is IN the label, and there is deliberately no live region
	 * alongside it. A cell named "3 by 4 table" with a polite region also
	 * announcing "Insert 3 by 4 table" makes every arrow press speak twice. One
	 * focus move announces one name; hover still says nothing, because a
	 * button's label is only spoken when focus lands on it.
	 */
	const TABLE_GRID_LABELS: string[][] = TABLE_GRID_CELLS.map((r) =>
		TABLE_GRID_CELLS.map((c) => `Insert ${r + 1} by ${c + 1} table`)
	);
</script>

<script lang="ts">
	import { onMount } from 'svelte';
	import type { TableGridState } from '../state/table-grid.svelte';
	import type { PanelState } from '../state/panel.svelte';
	import PanelShell from './PanelShell.svelte';
	import { focusPanelOnOpen } from '../panel-focus';

	let { panel, grid }: { panel: PanelState; grid: TableGridState } = $props();

	// Two cursors, and neither is the live-region announcement any more (the
	// cell's own `aria-label` carries it — see the module block). `roving` is
	// focus-only, written from `onfocus`; `tableHover` is a replace-only
	// pointer preview. The template reads `tableHover` for `tabindex`'s
	// initial value only: driving the tab stop from hover moved it out from
	// under the focused cell (Shift+Tab then exited the grid) and fed the
	// Home/End row in `tableGridKeys`.
	//
	// `$state.raw`, not `$state`: a plain object literal that is REPLACED
	// wholesale and never mutated, and this panel renders 100 cells whose
	// per-cell expression reads it up to four times
	// (`(roving ?? grid.tableHover)?.rows === rows && …?.cols === cols`) —
	// roughly 400 proxy `get` traps per `mouseenter`, on a panel the module
	// block above says re-renders all 100 cells per pointer move. The state
	// module's own `tableHover` is already `raw` for the same reason; this was
	// the same value as a component-local mirror and had drifted.
	let roving: { rows: number; cols: number } | null = $state.raw(null);

	/**
	 * What a HOVER has selected, for the pointer-only announcement below.
	 *
	 * Separate from `roving` and from `grid.tableHover` on purpose, and the reason
	 * is the module block above: `roving` is focus-only (written from `onfocus`,
	 * cleared on `onblurcapture`) and `tableHover` is a replace-only pointer
	 * preview. A third field that only ever holds "the pointer is on this cell" is
	 * what lets the announcement be fired from the pointer path and NOT from the
	 * focus path — which is the whole difference between announcing a hover and
	 * double-announcing a keyboard arrow press.
	 *
	 * `null` means "no hover", and it is the initial and cleared state: a region
	 * that mounts with a message announces nothing, and the first pointer move
	 * after the panel opens is a real hover worth announcing.
	 */
	let hoverAnnouncement = $state.raw<{ rows: number; cols: number } | null>(null);

	/**
	 * The live region, ALWAYS MOUNTED and empty when there is nothing to say.
	 *
	 * The module states the rule four times for good reason, and this is a fifth
	 * site: a region that mounts with its text announces nothing, because the
	 * region and the string enter the accessibility tree in the same frame. The
	 * consequence for this panel is specific and was the reason the panel shipped
	 * with no live region at all: each cell already carries "Insert 3 by 4 table"
	 * as its `aria-label`, and a region announcing the same sentence would make
	 * every ARROW press speak twice.
	 *
	 * So the two are separated by EVENT, not by content. A keyboard move changes
	 * focus, and the cell's own label speaks — nothing is added. A pointer move
	 * changes no focus at all, so without a region a screen-reader user driving an
	 * explore tool or a touch screen hears nothing while the highlight moves under
	 * the pointer. This region is written from `onmouseenter` ONLY, which is what
	 * makes "hover announces, arrows do not" a property of the code rather than a
	 * hope about the two paths not colliding.
	 */
	function announceHover(rows: number, cols: number) {
		hoverAnnouncement = { rows, cols };
	}

	// Autofocus 1×1 on a KEYBOARD open so keyboard users can arrow
	// immediately (roving tabindex takes it from there) — the shared
	// conditional contract via focusPanelOnOpen (same as MenuPanel): a mouse
	// open keeps focus on the trigger. Stated as "on open" this read as an
	// unconditional promise the helper does not keep.
	onMount(() => {
		focusPanelOnOpen(grid.tableGridEl, panel.openTriggerEl, gridCellSelector(1, 1));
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
		onblurcapture={(e) => {
			// `roving` is focus-ONLY (the module block's two-cursor rule), so it
			// needs an `onblur` counterpart or it outlives focus. Without this,
			// arrowing to 3×3 and then clicking the label strip left the visible
			// highlight and the "Insert N × M" label on 7×1 while the roving
			// `tabindex="0"` stayed on 3×3 — so Shift+Tab re-entered the grid on a
			// cell nothing pointed at, and the panel has no live region to correct
			// it. Capture phase so intra-grid moves (which also fire `blur` on the
			// cell being left) do not clear it.
			const next = e.relatedTarget as Node | null;
			if (next && e.currentTarget.contains(next)) return;
			roving = null;
		}}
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
						onmouseenter={() => {
							grid.tableHover = { rows, cols };
							announceHover(rows, cols);
						}}
						onfocus={() => {
							roving = { rows, cols };
							grid.tableHover = { rows, cols };
						}}
						onclick={() => grid.insertTableFromGrid({ rows, cols })}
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
	<!-- The pointer-only announcement, sibling of the label strip and always
	     mounted. `aria-live="polite"` + `aria-atomic` because the whole string is
	     the fact — a reader that announced only the changed word would say "4 by
	     4" with no subject, which is worse than saying nothing.

	     SIBLING of `.ed-tgrid` rather than a child: the grid is `role="group"`
	     and a live region inside it would be announced as part of the group on
	     every traversal, not only on change.

	     `aria-hidden` is NOT used — that is the visible label strip's job, and
	     this one is the accessible copy. The visible strip carries the same
	     sentence, so the two agree by construction: both read `grid.tableHover`
	     and this one adds nothing of its own. -->
	<span class="ed-sr-only" aria-live="polite" aria-atomic="true"
		>{#if hoverAnnouncement}Insert {hoverAnnouncement.rows} by {hoverAnnouncement.cols} table{/if}</span
	>
</PanelShell>
