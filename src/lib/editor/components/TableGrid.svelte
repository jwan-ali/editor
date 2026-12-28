<script module lang="ts">
	// Module scope so the label table below is built once per module, not once
	// per mount (this panel mounts on every open of the table menu). The size
	// constants ride along here because the labels derive from them, and
	// Svelte forbids re-declaring a module binding in the instance script —
	// which can still read both.
	import {
		TABLE_GRID_CELLS,
		TABLE_GRID_SIZE,
		clampCell,
		gridCellSelector
	} from '../state/table-grid.svelte';
	import { tableGridCellLabel } from '../constants';

	/** The cell labels, built on FIRST USE: a module-level table cost 100
	 * sentences on every editor mount, including readonly pages where this panel
	 * cannot open. The verb is in the label; the live region announces the SAME
	 * sentence for a HOVER only, so one focus move speaks one name. */
	let cachedGridLabels: string[][] | null = null;
	function tableGridLabels(): string[][] {
		cachedGridLabels ??= TABLE_GRID_CELLS.map((r) =>
			TABLE_GRID_CELLS.map((c) => tableGridCellLabel(r + 1, c + 1))
		);
		return cachedGridLabels;
	}
</script>

<script lang="ts">
	import { Button, Input } from '@ja/ui';
	import { asNode, isContainingShadowHost } from '../menu-dom';
	import {
		BUTTON_PROPS,
		TABLE_COLUMNS_LABEL,
		TABLE_GRID_GROUP_LABEL,
		TABLE_PANEL_LABEL,
		TABLE_ROWS_LABEL,
		TABLE_SIZE_FORM_LABEL,
		TABLE_SIZE_HINT,
		tableInsertLabel,
		tablePreviewLabel
	} from '../constants';
	import { callHostValue } from '../state/defer';
	import type { TableGridState } from '../state/table-grid.svelte';
	import type { PanelState } from '../state/panel.svelte';
	import LiveRegion from './LiveRegion.svelte';
	import PanelShell from './PanelShell.svelte';
	import { useLabels } from '../labels-context';
	const { messages } = useLabels();

	let {
		panel,
		grid,
		label = TABLE_PANEL_LABEL,
		groupLabel = TABLE_GRID_GROUP_LABEL,
		formLabel = TABLE_SIZE_FORM_LABEL,
		cellLabel,
		rowsLabel = TABLE_ROWS_LABEL,
		columnsLabel = TABLE_COLUMNS_LABEL,
		sizeHint = TABLE_SIZE_HINT,
		insertLabel = tableInsertLabel,
		previewLabel = tablePreviewLabel
	}: {
		panel: PanelState;
		grid: TableGridState;
		/** The dialog's accessible name (`EditorProps.labels.table`). */
		label?: string;
		/** A cell's accessible name (`EditorProps.labels.tableCell`). Defaults to the
		 * English `Insert R by C table` sentence built at module scope. */
		cellLabel?: (rows: number, cols: number) => string;
		/** The pointer strip's sentence (`labels.tablePreview`) — the visible twin of
		 * `cellLabel`, so a host translating one has to reach both. */
		previewLabel?: (rows: number, cols: number) => string;
		/** The typed form's labels (`labels.tableRows`/`tableColumns`/`tableInsert`):
		 * each names a control in this same panel, so `tableCell`'s host-reach
		 * argument covers them too. */
		rowsLabel?: string;
		columnsLabel?: string;
		insertLabel?: (rows: number, cols: number) => string;
		/** The strip's text while nothing is hovered (`labels.tableSizeHint`). */
		sizeHint?: string;
		/** The grid's `role="group"` name (`EditorProps.labels.tableSize`). The
		 * dialog and the group a reader steps into are two names, so a host
		 * translating the panel names both. */
		groupLabel?: string;
		/** The typed form's name (`EditorProps.labels.tableSizeForm`). */
		formLabel?: string;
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

	/** The tab stop as ONE flat cell index: each cell compares two numbers rather
	 * than re-deriving a cursor. `roving` wins over the hover; a hover seeds the
	 * stop only before a cell has focus. `0` is the initial value (and the
	 * keyboard-open target). */
	const activeCellIndex = $derived.by(() => {
		const cursor = roving ?? grid.tableHover;
		return cursor ? (cursor.rows - 1) * TABLE_GRID_SIZE + (cursor.cols - 1) : 0;
	});
	// The tab stop as a coordinate PAIR, derived once per change rather than
	// twice per ROW: the ten row blocks below compare these against plain
	// numbers, so a pointer move re-reads one signal and does one division
	// instead of ten of each.
	const activeRow = $derived(Math.floor(activeCellIndex / TABLE_GRID_SIZE));
	const activeCol = $derived(activeCellIndex % TABLE_GRID_SIZE);

	/** Cell names: the module-scope English table, or the host's `cellLabel`
	 * built once per labels change rather than once per cell per render. */
	const cellLabels = $derived.by(() => {
		if (!cellLabel) return tableGridLabels();
		// A host label function is a HOST CALLBACK, so it gets the containment
		// rule: a throw reports through `onError` and falls back to the built-in
		// sentence rather than taking the render down with it.
		return TABLE_GRID_CELLS.map((r) =>
			TABLE_GRID_CELLS.map((c, col) =>
				callHostValue(
					'labels.tableCell',
					() => cellLabel(r + 1, col + 1),
					tableGridLabels()[r]![col]!,
					// The callback is the latch's ANCHOR — see `callHostValue`.
					cellLabel
				)
			)
		);
	});

	/** The hover-capability query, read LIVE: on a coarse pointer `announceHover`
	 * writes nothing, and `matches` follows a hybrid device gaining or losing a
	 * fine pointer. A PLAIN `let`, not `$state`: nothing renders from it, and the
	 * effect below has no reactive input. */
	let hoverMedia: MediaQueryList | null = null;

	/**
	 * The cell the region has ANNOUNCED — a memo of what has been spoken, not a
	 * third cursor: pointer-only, compared in `announceHover` so a sentence is
	 * never repeated, cleared where what was said stops being true.
	 */
	let spokenHover = $state.raw<{ rows: number; cols: number } | null>(null);
	/** The sentence is DERIVED from that cell, so a `cellLabel` swap re-renders it:
	 * a stored string kept the previous language while every `aria-label` above had
	 * already moved. */
	const hoverMessage = $derived(
		spokenHover ? cellLabels[spokenHover.rows - 1]![spokenHover.cols - 1]! : ''
	);
	/** The strip's text: `sizeHint` while nothing is hovered, else `previewLabel`
	 * with the same contained fallback `cellLabels` uses. */
	const previewText = $derived.by(() => {
		const hover = grid.tableHover;
		if (!hover) return sizeHint;
		return callHostValue(
			'labels.tablePreview',
			() => previewLabel(hover.rows, hover.cols),
			tablePreviewLabel(hover.rows, hover.cols),
			previewLabel
		);
	});
	// A hybrid device can gain or lose its fine pointer MID-HOVER, and nothing else
	// clears the region until the pointer moves again — so the clear rides `change`.
	const clearHoverMessage = () => {
		if (spokenHover) spokenHover = null;
	};
	/** The hover subscription: released with the query it attached to, and tolerant
	 * of a `matchMedia` stub that offers neither listener shape. */
	$effect(() => {
		if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
		const mq = window.matchMedia('(hover: hover) and (pointer: fine)');
		hoverMedia = mq;
		if (typeof mq.addEventListener === 'function') {
			const listeners = new AbortController();
			mq.addEventListener('change', clearHoverMessage, { signal: listeners.signal });
			return () => {
				listeners.abort();
				hoverMedia = null;
			};
		}
		if (typeof mq.addListener === 'function') {
			mq.addListener(clearHoverMessage);
			return () => {
				mq.removeListener(clearHoverMessage);
				hoverMedia = null;
			};
		}
		return () => {
			hoverMedia = null;
		};
	});

	function announceHover(rows: number, cols: number) {
		if (hoverMedia && !hoverMedia.matches) return;
		// The COMPARE is load-bearing, as in `grid.setHover`: an equal write invalidates.
		if (spokenHover?.rows === rows && spokenHover.cols === cols) return;
		spokenHover = { rows, cols };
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
	/** The cell an event came from, or `null` when its coordinates are unusable.
	 * `null` rather than a `1,1` fallback: a missing `data-row`/`data-col` is
	 * markup drift, and defaulting it would produce a silently wrong insert or tab
	 * stop. `clampCell` owns "a bad number becomes 1". */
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

	/** The pointer left the GRID, so both pointer-owned pieces of state go with
	 * it: the region's sentence (a re-entry to the same cell writes an equal
	 * string the compare would drop) and the lit cells / strip / roving stop.
	 * `mouseleave` does not bubble, so this is exit from the grid only. */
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
	type SizeField = 'rows' | 'cols';
	let typed = $state<Record<SizeField, number | null>>({ rows: 3, cols: 3 });

	/**
	 * The store's clamp, with the FIELD's coercion in front of it.
	 *
	 * `Number(null)` is 0 and `Number(undefined)` is NaN, and `clampCell` answers
	 * `1` for both — a field's empty value is a size of 1, not an error. This used
	 * to be a second implementation of the same 1..`TABLE_GRID_SIZE` clamp, which
	 * is the shape that drifts: the cursor and the typed form must not disagree
	 * about what a usable size is.
	 */
	const clampSize = (value: number | null): number => clampCell(Number(value));

	/**
	 * What the button inserts, and what its LABEL says — one value for both. A
	 * button that names its own size cannot contradict the strip above the grid:
	 * the strip describes the grid, this describes the form.
	 */
	const typedSize = $derived({ rows: clampSize(typed.rows), cols: clampSize(typed.cols) });

	/** The submit label, CONTAINED like `cellLabels`: `labels.tableInsert` is a
	 * host callback read during render, so a throw falls back to the module's own
	 * sentence rather than taking the panel's render down. */
	const insertLabelText = $derived(
		callHostValue(
			'labels.tableInsert',
			() => insertLabel(typedSize.rows, typedSize.cols),
			tableInsertLabel(typedSize.rows, typedSize.cols),
			insertLabel
		)
	);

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
		onfocusoutcapture={(e) => {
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
			const grid = asNode(e.currentTarget);
			// The shadow-root half: a delegated focusout retargets `relatedTarget`.
			if (next && (grid?.contains(next) || isContainingShadowHost(next, grid))) return;
			roving = null;
			// The announcement goes with the keyboard cursor: it describes a cell
			// the keyboard has left, and a pointer re-entry to that same cell would
			// be dropped by `announceHover`'s compare. `grid.clearHover()` is
			// deliberately NOT called — the pointer may still be over the grid, and
			// its preview is then still true.
			clearHoverMessage();
		}}
	>
		{#each TABLE_GRID_CELLS as r (r)}
			{@const rowLabels = cellLabels[r]!}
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
	<div class="ed-tgrid-label" aria-hidden="true">
		{previewText}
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
		role="group"
		aria-label={formLabel}
		novalidate
		onsubmit={(e) => {
			e.preventDefault();
			e.stopPropagation();
			insertTyped();
		}}
	>
		{@render sizeField('rows', rowsLabel)}
		<span aria-hidden="true">×</span>
		{@render sizeField('cols', columnsLabel)}
		<!-- The size in the name, not a bare "Insert": see `typedSize`. -->
		<Button {...BUTTON_PROPS.compactPrimary} type="submit">
			{insertLabelText}
		</Button>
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
