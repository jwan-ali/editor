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
	 * 100 template literals per event for a value that never changes.
	 *
	 * The verb is IN the label, and the live region alongside it announces the
	 * SAME sentence for a HOVER only: a keyboard move speaks the cell's own
	 * label, and a region announcing it too would make every arrow press speak
	 * twice. One focus move announces one name.
	 */
	const TABLE_GRID_LABELS: string[][] = TABLE_GRID_CELLS.map((r) =>
		TABLE_GRID_CELLS.map((c) => `Insert ${r + 1} by ${c + 1} table`)
	);
</script>

<script lang="ts">
	import type { TableGridState } from '../state/table-grid.svelte';
	import type { PanelState } from '../state/panel.svelte';
	import LiveRegion from './LiveRegion.svelte';
	import PanelShell from './PanelShell.svelte';

	let { panel, grid }: { panel: PanelState; grid: TableGridState } = $props();

	// TWO cursors, and neither is the live-region announcement: the cell's own
	// `aria-label` carries that — see the module block. `roving` is focus-only,
	// written from `onfocus`; `tableHover` is a replace-only pointer preview.
	// The template reads `tableHover` for `tabindex`'s initial value only:
	// driving the tab stop from hover moves it out from under the focused cell
	// (Shift+Tab then exits the grid) and feeds the Home/End row in
	// `tableGridKeys`.
	//
	// `$state.raw`, not `$state`: a plain object literal that is REPLACED
	// wholesale and never mutated, and this panel renders 100 cells whose
	// per-cell expression reads it up to four times — roughly 400 proxy `get`
	// traps per `mouseenter`. The state module's own `tableHover` is already
	// `raw` for the same reason; keeping a component-local mirror of the same
	// value is how the two drift.
	let roving: { rows: number; cols: number } | null = $state.raw(null);

	/**
	 * What a HOVER has selected, for the pointer-only announcement below.
	 *
	 * Separate from `roving` and from `grid.tableHover` on purpose: `roving` is
	 * focus-only (written from `onfocus`, cleared on `onblurcapture`) and
	 * `tableHover` is a replace-only pointer preview. A third field that only
	 * ever holds "the pointer is on this cell" is what lets the announcement be
	 * fired from the pointer path and NOT from the focus path — the whole
	 * difference between announcing a hover and double-announcing a keyboard
	 * arrow press.
	 *
	 * `null` means "no hover", and it is the initial and cleared state: a region
	 * that mounts with a message announces nothing.
	 */
	let hoverAnnouncement = $state.raw<{ rows: number; cols: number } | null>(null);

	/**
	 * The live region, ALWAYS MOUNTED and empty when there is nothing to say.
	 *
	 * A region that mounts with its text announces nothing, because the region
	 * and the string enter the accessibility tree in the same frame. The
	 * consequence for this panel is specific: each cell already carries "Insert
	 * 3 by 4 table" as its `aria-label`, and a region announcing the same
	 * sentence would make every ARROW press speak twice.
	 *
	 * So the two are separated by EVENT, not by content. A keyboard move changes
	 * focus, and the cell's own label speaks — nothing is added. A pointer move
	 * changes no focus at all, so without a region a screen-reader user driving
	 * an explore tool or a touch screen hears nothing while the highlight moves
	 * under the pointer. This region is written from `onmouseenter` ONLY, which
	 * is what makes "hover announces, arrows do not" a property of the code
	 * rather than a hope about the two paths not colliding.
	 */
	function announceHover(rows: number, cols: number) {
		// The COMPARE, and it is the same one `grid.setHover` and
		// `TableHandles#setPreview` both make: this is a `$state.raw` envelope,
		// and a raw write invalidates the whole signal — so assigning a fresh
		// object for a value that did not change re-evaluates the live region's
		// message for nothing.
		if (hoverAnnouncement?.rows === rows && hoverAnnouncement.cols === cols) return;
		hoverAnnouncement = { rows, cols };
	}

	/**
	 * The three cell handlers, HOISTED and reading `data-row`/`data-col`.
	 *
	 * `mouseenter` is **not** in Svelte 5's `DELEGATED_EVENTS` (it is excluded
	 * alongside `mouseleave`), so it is a real listener rather than a delegated
	 * one.
	 *
	 * Hoisting is for the READER, not for the render: Svelte attaches a handler
	 * once, when the cell is created, and calls the current function at dispatch
	 * (`$.event`/`$.delegated` sit outside any render effect), so an inline arrow
	 * per cell would not have re-bound or re-run anything on a pointer move. What
	 * made these three worth naming is their docstrings and the shared
	 * `data-row`/`data-col` read in `cellCoords`.
	 *
	 * The cell's coordinates are already on the element as `data-row`/`data-col`
	 * for the CSS grid's own hit-testing, so reading them back is not a new
	 * channel — it is the one already in the DOM.
	 */
	function cellCoords(e: Event): { rows: number; cols: number } {
		const el = (e.currentTarget ?? e.target) as HTMLElement | null;
		return { rows: Number(el?.dataset.row) || 1, cols: Number(el?.dataset.col) || 1 };
	}

	function onCellEnter(e: Event) {
		// `setHover`, like the focus arm below: the compare is what keeps an
		// equal-valued re-entry from re-evaluating all 100 cells. Nothing forces
		// this arm the way it forces `onfocus` (which `focusCell` fires after the
		// store already moved), so assigning through the raw setter is pure cost
		// — and the pointer leaves and re-enters the same cell constantly, across
		// the `.ed-tgrid-lbl` strip below the grid and within the cell's own box.
		const { rows, cols } = cellCoords(e);
		grid.setHover(rows, cols);
		announceHover(rows, cols);
	}

	function onCellFocus(e: Event) {
		const { rows, cols } = cellCoords(e);
		roving = { rows, cols };
		// `setHover`, not the raw setter: `focusCell` focuses the target cell,
		// which fires this handler, so the store's keydown arm has ALREADY moved
		// the cursor to here. Assigning through the setter would write a second,
		// equal-but-distinct literal — and `tableHover` is `$state.raw`, so it
		// would invalidate again and re-evaluate every cell's
		// `highlighted`/`isActive`/`tabindex`.
		grid.setHover(rows, cols);
	}

	function onCellClick(e: Event) {
		const { rows, cols } = cellCoords(e);
		grid.insertTableFromGrid({ rows, cols });
	}

	/**
	 * The TYPED alternative the grid does not give: two fields and a button.
	 *
	 * The grid is a pointer/arrow affordance — every cell is a real button, so
	 * choosing 9×3 from the keyboard is up to six arrow presses with the full
	 * "Insert 4 by 3 table" sentence spoken at each stop. These fields make the
	 * same choice two tabs and a number. Both paths end at
	 * `insertTableFromGrid`'s cursor argument, so the clamp, the command, the
	 * close and the preview reset stay ONE path rather than a second insert.
	 */
	let typedRows = $state<number | undefined>(3);
	let typedCols = $state<number | undefined>(3);

	function clampSize(value: number | undefined): number {
		// `Number(undefined)` is NaN; `clampCell` is the store's grid-specific
		// clamp (it answers `1` for non-finite) and reusing it would read as a
		// cursor rule. A field's empty value is a size of 1, not an error.
		const size = Math.trunc(Number(value));
		if (!Number.isFinite(size)) return 1;
		return Math.min(TABLE_GRID_SIZE, Math.max(1, size));
	}

	function insertTyped() {
		grid.insertTableFromGrid({ rows: clampSize(typedRows), cols: clampSize(typedCols) });
	}

	// Autofocus 1×1 on a KEYBOARD open so keyboard users can arrow immediately
	// (roving tabindex takes it from there) — the shared conditional contract
	// via focusPanelOnOpen: a mouse open keeps focus on the trigger. Stated as
	// "on open" would read as an unconditional promise the helper does not
	// keep.
	//
	// It is `PanelShell`'s `focusSelector` now, and the `onMount` it replaces is
	// the reason this component could not behave like its two siblings: an
	// `onMount` cannot re-run, so this panel — the one whose slot swap keeps the
	// element mounted — is the odd one out by mechanism rather than by policy.
	// No `focusKey` here, because the grid has no contents identity to swap.
	const FOCUS_SELECTOR = gridCellSelector(1, 1);
</script>

<PanelShell
	{panel}
	role="dialog"
	label="Insert table"
	extraClass="ed-panel--table"
	onkeydown={grid.tableGridKeys}
	focusSelector={FOCUS_SELECTOR}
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
			// arrowing to 3×3 and then clicking the label strip would leave the
			// visible highlight and the "Insert N × M" label on 7×1 while the roving
			// `tabindex="0"` stayed on 3×3 — so Shift+Tab re-enters the grid on a
			// cell nothing points at. Capture phase so intra-grid moves (which
			// also fire `blur` on the cell being left) do not clear it.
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
						onmouseenter={onCellEnter}
						onfocus={onCellFocus}
						onclick={onCellClick}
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
	<!-- A FORM, so Enter in either field submits on its own. The wrapper's
	     `onkeydown` defers to fields (`tableGridKeys`), which is what keeps an
	     arrow inside a number input moving the caret instead of the grid cursor. -->
	<form
		class="ed-tsize"
		aria-label="Insert a table by size"
		onsubmit={(e) => {
			e.preventDefault();
			insertTyped();
		}}
	>
		<label class="ed-tsize-field">
			Rows
			<input
				class="ed-tsize-input"
				type="number"
				inputmode="numeric"
				min="1"
				max={TABLE_GRID_SIZE}
				bind:value={typedRows}
			/>
		</label>
		<span aria-hidden="true">×</span>
		<label class="ed-tsize-field">
			Columns
			<input
				class="ed-tsize-input"
				type="number"
				inputmode="numeric"
				min="1"
				max={TABLE_GRID_SIZE}
				bind:value={typedCols}
			/>
		</label>
		<button class="ed-btn ed-btn--xs" type="submit">Insert</button>
	</form>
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
	<LiveRegion
		message={hoverAnnouncement
			? `Insert ${hoverAnnouncement.rows} by ${hoverAnnouncement.cols} table`
			: ''}
	/>
</PanelShell>
