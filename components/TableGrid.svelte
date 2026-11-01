<script module lang="ts">
	// Module scope so the label table below is built once per module, not once
	// per mount (this panel mounts on every open of the table menu). The size
	// constants ride along here because the labels derive from them, and
	// Svelte forbids re-declaring a module binding in the instance script —
	// which can still read both.
	import { TABLE_GRID_CELLS, TABLE_GRID_SIZE, gridCellSelector } from '../state/table-grid.svelte';

	/**
	 * Pre-built `aria-label` strings, one per cell. A diagonal pointer sweep
	 * fires ~10 `mouseenter` events, each re-evaluating all 100 cells — building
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
	import { asNode } from '../menu-dom';
	import { BUTTON_CLASS, TABLE_SIZE_FORM_LABEL } from '../constants';
	import { callHostValue } from '../state/defer';
	import type { TableGridState } from '../state/table-grid.svelte';
	import type { PanelState } from '../state/panel.svelte';
	import LiveRegion from './LiveRegion.svelte';
	import PanelShell from './PanelShell.svelte';

	let {
		panel,
		grid,
		label = 'Insert table',
		groupLabel = 'Table size',
		cellLabel
	}: {
		panel: PanelState;
		grid: TableGridState;
		/** The dialog's accessible name (`HostProps.labels.table`). */
		label?: string;
		/** A cell's accessible name (`HostProps.labels.tableCell`). Defaults to the
		 * English `Insert R by C table` sentence built at module scope. */
		cellLabel?: (rows: number, cols: number) => string;
		/** The grid's `role="group"` name (`HostProps.labels.tableSize`). The
		 * dialog and the group a reader steps into are two names, so a host
		 * translating the panel names both. */
		groupLabel?: string;
	} = $props();

	// TWO cursors, and neither is the live-region announcement: the cell's own
	// `aria-label` carries that — see the module block. `roving` is focus-only,
	// written from `onfocus`; `tableHover` is a replace-only pointer preview.
	// The template reads `tableHover` for the preview and for the tab stop's
	// base value only.
	//
	// `$state.raw`, not `$state`: a plain object literal that is REPLACED
	// wholesale and never mutated, and this panel renders 100 cells. `raw` keeps
	// the two cursor objects out of a deep proxy; the cell count is handled
	// below (the template reads the store through two per-ROW `{@const}`s
	// instead of once per cell).
	let roving = $state.raw<{ rows: number; cols: number } | null>(null);

	/**
	 * The tab stop as ONE flat cell index, not a coordinate pair.
	 *
	 * Every cell compares two numbers (`cellIndex === activeCellIndex`) instead
	 * of a cell's own `rows`/`cols` against up to four `tableHover` reads — the
	 * expression this replaces re-derived `(roving ?? tableHover)?.rows` and
	 * `…?.cols` twice per cell, plus `highlighted`'s own reads of the same
	 * signal: roughly 800 reads across the grid for one pointer move.
	 *
	 * `0` when neither cursor exists: the 1×1 cell is the initial tab stop, and
	 * it is also where `focusPanelOnOpen` aims a keyboard open. `roving` wins
	 * over the hover in the same expression: once a cell holds focus, a pointer
	 * move cannot take the tab stop out from under it. BEFORE any cell has
	 * focus (`roving === null`) a hover DOES seed the stop — deliberate, so
	 * Shift+Tab re-enters on the cell the pointer is over — and
	 * `onblurcapture` returns the stop to `0` when focus leaves the grid.
	 */
	const activeCellIndex = $derived.by(() => {
		const cursor = roving ?? grid.tableHover;
		return cursor ? (cursor.rows - 1) * TABLE_GRID_SIZE + (cursor.cols - 1) : 0;
	});

	/** Cell names: the module-scope English table, or the host's `cellLabel`
	 * built once per labels change rather than once per cell per render. */
	const cellLabels = $derived.by(() => {
		if (!cellLabel) return TABLE_GRID_LABELS;
		// A host label function is a HOST CALLBACK, so it gets the containment
		// rule: a throw reports through `onError` and falls back to the built-in
		// sentence rather than taking the render down with it.
		return TABLE_GRID_CELLS.map((r) =>
			TABLE_GRID_CELLS.map((c, col) =>
				callHostValue(
					'labels.tableCell',
					() => cellLabel(r + 1, col + 1),
					TABLE_GRID_LABELS[r][col]
				)
			)
		);
	});

	/** The hover-capability query, built once per mount and read LIVE: on a coarse
	 * pointer `announceHover` writes NOTHING — the cell's own `aria-label` is the
	 * whole announcement, spoken by touch exploration's own focus — and `matches`
	 * follows a hybrid device gaining or losing a fine pointer. */
	const hoverMedia =
		typeof window === 'undefined' || typeof window.matchMedia !== 'function'
			? null
			: window.matchMedia('(hover: hover) and (pointer: fine)');

	/**
	 * The live region's message IS the state — there is no separate copy of the
	 * hovered coordinates here.
	 *
	 * The field exists to separate the pointer path from the focus path: a
	 * keyboard move changes focus, and the cell's own label speaks, so nothing
	 * may be written from `onfocus`. Storing the sentence rather than a
	 * `{ rows, cols }` envelope also removes a second source of truth for the
	 * hovered cell — the region would otherwise hold a duplicate of
	 * `grid.tableHover`, and the two could only disagree in the direction that
	 * announces the wrong size.
	 *
	 * It is a plain `$state` string, not `$state.raw`: the equality compare
	 * below already prevents a re-render for an unchanged message, and the
	 * region's text is a single primitive.
	 */
	let hoverMessage = $state('');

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
	 * a mouse hears nothing while the highlight moves under the pointer. This
	 * region is written from `onmouseenter` ONLY (and
	 * only on a hover-capable pointer, see `announcesHover`), which is what
	 * makes "hover announces, arrows do not" a property of the code rather than
	 * a hope about the two paths not colliding.
	 */
	function announceHover(rows: number, cols: number) {
		if (hoverMedia && !hoverMedia.matches) return;
		// This and the cell's `aria-label` are one sentence, from one table.
		const message = cellLabels[rows - 1][cols - 1];
		// The COMPARE is load-bearing for the same reason `grid.setHover`'s is:
		// the pointer leaves and re-enters a cell constantly — across the
		// `.ed-tgrid-lbl` strip below the grid, and within the cell's own box —
		// and an equal write would invalidate the region for nothing.
		if (message === hoverMessage) return;
		hoverMessage = message;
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
	/**
	 * The cell an event came from, or `null` when the element carries no usable
	 * coordinates.
	 *
	 * `null` rather than a `1,1` fallback: a missing or renamed `data-row`/
	 * `data-col` is markup drift, and defaulting it to the first cell turns that
	 * drift into a silently wrong insert (a click) or a silently wrong tab stop
	 * (a focus). `clampCell` is where "a bad number becomes 1" belongs; this
	 * reader's only job is to say which cell was hit.
	 */
	function cellCoords(e: Event): { rows: number; cols: number } | null {
		const el = (e.currentTarget ?? e.target) as HTMLElement | null;
		const rows = Number(el?.dataset.row);
		const cols = Number(el?.dataset.col);
		if (!Number.isFinite(rows) || !Number.isFinite(cols) || rows < 1 || cols < 1) return null;
		return { rows, cols };
	}

	function onCellEnter(e: Event) {
		// `setHover`, like the focus arm below: the compare is what keeps an
		// equal-valued re-entry from invalidating the preview. Nothing forces
		// this arm the way it forces `onfocus` (which `focusCell` fires after the
		// store already moved), so assigning through the raw setter is pure cost
		// — and the pointer leaves and re-enters the same cell constantly.
		const coords = cellCoords(e);
		if (!coords) return;
		const { rows, cols } = coords;
		grid.setHover(rows, cols);
		announceHover(rows, cols);
	}

	/**
	 * The pointer left the GRID — so both pointer-owned pieces of state go with it.
	 *
	 * The REGION half, or it keeps a sentence for a cell the pointer left, and a
	 * re-entry to the SAME cell writes an equal string the compare drops.
	 *
	 * The `clearHover()` half, or the lit cells, the "Insert 7 × 2 table" strip
	 * and the roving tab stop all outlive the pointer — the strip contradicts the
	 * `Insert 3 × 3` button beside it, and Shift+Tab re-enters on a cell nothing
	 * points at. `TableHandles.setPreview` states the module's polarity: a `null`
	 * cursor means "nothing is hovered", and the honest response is to CLEAR.
	 *
	 * `mouseleave` does not bubble, so this fires on exit from the grid only.
	 */
	function onGridLeave() {
		hoverMessage = '';
		grid.clearHover();
	}

	function onCellFocus(e: Event) {
		const coords = cellCoords(e);
		if (!coords) return;
		const { rows, cols } = coords;
		roving = { rows, cols };
		// `setHover`, not the raw setter: `focusCell` focuses the target cell,
		// which fires this handler, so the store's keydown arm has ALREADY moved
		// the cursor to here. Assigning through the setter would write a second,
		// equal-but-distinct literal — and an equal write still invalidates.
		grid.setHover(rows, cols);
	}

	function onCellClick(e: Event) {
		const coords = cellCoords(e);
		if (!coords) return;
		grid.insertTableFromGrid(coords);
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
	 *
	 * `null` is the EMPTY field, not `undefined`: `bind:value` on an
	 * `<input type="number">` yields `null` for an empty value, and typing it as
	 * `number | undefined` made the declared type disagree with the runtime one
	 * (the clamp only happened to handle both).
	 */
	// 3×3 while the GRID's cursor starts at 1×1 (keyboard ENTRY begins there;
	// these fields are a size to INSERT). The clamp below must not differ.
	let typedRows = $state<number | null>(3);
	let typedCols = $state<number | null>(3);

	function clampSize(value: number | null): number {
		// `Number(null)` is 0 and `Number(undefined)` is NaN; `clampCell` is the
		// store's grid-specific clamp (it answers `1` for non-finite) and reusing
		// it would read as a cursor rule. A field's empty value is a size of 1,
		// not an error.
		const size = Math.trunc(Number(value));
		if (!Number.isFinite(size)) return 1;
		return Math.min(TABLE_GRID_SIZE, Math.max(1, size));
	}

	/**
	 * What the button inserts, and what its LABEL says — one value for both.
	 *
	 * The label used to be a bare "Insert" while the strip above the fields named
	 * the size the POINTER was previewing ("Insert 7 × 2 table"): hovering the
	 * grid and then pressing this button inserted the fields' 3×3, so the panel
	 * contradicted itself about the result of an action. A button that names its
	 * own size cannot: the strip describes the grid, this describes the form, and
	 * each one is true.
	 */
	const typedSize = $derived({ rows: clampSize(typedRows), cols: clampSize(typedCols) });

	/**
	 * Normalize one field IN PLACE.
	 *
	 * The form is `novalidate` (see the form's note), so the browser no longer
	 * refuses an out-of-range number — which means the clamp has to reach the
	 * INPUT as well as the command, or the field keeps a size the Insert button
	 * has already clamped. `clampSize` stays the one clamp.
	 */
	function clampTyped(field: 'rows' | 'cols') {
		if (field === 'rows') typedRows = clampSize(typedRows);
		else typedCols = clampSize(typedCols);
	}

	function insertTyped() {
		clampTyped('rows');
		clampTyped('cols');
		grid.insertTableFromGrid(typedSize);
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
	{label}
	extraClass="ed-panel--table"
	onkeydown={grid.tableGridKeys}
	focusSelector={FOCUS_SELECTOR}
	bind:element={grid.tableGridEl}
>
	<div
		class="ed-tgrid"
		style:--ed-tgrid-size={TABLE_GRID_SIZE}
		role="group"
		aria-label={groupLabel}
		onmouseleave={onGridLeave}
		onblurcapture={(e) => {
			// `roving` is focus-ONLY (the two-cursor rule), so it needs an
			// `onblur` counterpart or it outlives focus. Without this, arrowing to
			// 3×3 and then clicking the label strip would leave the visible
			// highlight and the "Insert N × M" label on 7×1 while the roving
			// `tabindex="0"` stayed on 3×3 — so Shift+Tab re-enters the grid on a
			// cell nothing points at. Capture phase so intra-grid moves (which
			// also fire `blur` on the cell being left) do not clear it.
			//
			// `asNode`, not a cast: `relatedTarget` is not guaranteed to BE a node
			// (a focus lost to another browsing context arrives as a `Window`), and
			// `contains` on anything that is not one THROWS out of the handler,
			// leaving `roving` set with the grid blurred — the exact state this
			// guard exists to prevent. `asNode` answers `null` for it, and for a
			// node from another realm, which is the read every other focus site in
			// the module makes. See `menu-dom.ts`.
			const next = asNode(e.relatedTarget);
			if (next && e.currentTarget.contains(next)) return;
			roving = null;
			// The announcement goes with the keyboard cursor: it describes a cell
			// the keyboard has left, and a pointer re-entry to that same cell would
			// be dropped by `announceHover`'s compare. `grid.clearHover()` is
			// deliberately NOT called — the pointer may still be over the grid, and
			// its preview is then still true.
			hoverMessage = '';
		}}
	>
		{#each TABLE_GRID_CELLS as r (r)}
			{@const rowLabels = cellLabels[r]}
			<!-- The tab stop as plain numbers, hoisted PER ROW like the preview
			     reads below: `activeCellIndex` folds in `tableHover`, so a pointer
			     move over a freshly-opened grid changed it and all 100 cells re-read
			     the signal. Ten row blocks read it; the cells compare two numbers. -->
			{@const activeRow = Math.floor(activeCellIndex / TABLE_GRID_SIZE)}
			{@const activeCol = activeCellIndex % TABLE_GRID_SIZE}
			<!-- The two per-ROW reads of the preview. Hoisting them is the whole
			     difference between ~30 raw-signal reads per pointer move and ~600:
			     the cells below compare against these plain numbers, so only the
			     ten row blocks re-read `tableHover`. -->
			{@const rowInPreview = grid.tableHover !== null && r < grid.tableHover.rows}
			{@const previewCols = grid.tableHover?.cols ?? 0}
			<!-- Plain layout row (not role="row"): the cells are buttons, not
			     gridcells — a gridcell role on a <button> hides its button
			     semantics from AT, and display:contents rows (needed for the
			     flat 10-column CSS grid) are dropped from some AT trees. -->
			<div class="ed-tgrid-row">
				{#each TABLE_GRID_CELLS as c (c)}
					{@const rows = r + 1}
					{@const cols = c + 1}
					<button
						type="button"
						class="ed-tcell"
						class:is-on={rowInPreview && c < previewCols}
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
	<div class="ed-tgrid-lbl" aria-hidden="true">
		{#if grid.tableHover}
			Insert {grid.tableHover.rows} × {grid.tableHover.cols} table
		{:else}
			Choose table size
		{/if}
	</div>
	<!-- A FORM, so Enter in either field submits on its own. The wrapper's
	     `onkeydown` defers to fields (`tableGridKeys`), which is what keeps an
	     arrow inside a number input moving the caret instead of the grid cursor.

     `stopPropagation` for the same reason `FormShell` states: the editor is
     rendered inside the host's own `<form>`, so a nested form's submit
     bubbles into the host's handler. See docs/details/editor-shell.md §"The
     form boundary".

     `novalidate` because the CLAMP is this form's answer, not the browser's: a
     native `rangeOverflow` blocked the submit and popped a UA bubble on a custom
     floating panel, so pressing Insert with 25 in the field did nothing while the
     button's own label said "Insert 10 × 10". The `min`/`max` attributes stay
     as an affordance (spinners, AT range); `clampTyped` is what makes them true. -->
	<form
		class="ed-tsize"
		aria-label={TABLE_SIZE_FORM_LABEL}
		novalidate
		onsubmit={(e) => {
			e.preventDefault();
			e.stopPropagation();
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
				onchange={() => clampTyped('rows')}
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
				onchange={() => clampTyped('cols')}
			/>
		</label>
		<!-- The size in the name, not a bare "Insert": see `typedSize`. -->
		<button class={BUTTON_CLASS.primaryXs} type="submit">
			Insert {typedSize.rows} × {typedSize.cols}
		</button>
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
	     sentence for the same pointer, so the two agree by construction: both
	     read the same hover, and this one adds nothing of its own. -->
	<LiveRegion message={hoverMessage} />
</PanelShell>
