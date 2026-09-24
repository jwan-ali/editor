<script lang="ts">
	import { Table2 } from '@lucide/svelte';
	import type { Editor } from '@tiptap/core';
	import { SvelteSet } from 'svelte/reactivity';
	import { contextMenuRegistry, editorMenus, type EditorMenusConfig } from '../editor-menus';
	import { handleMenuKeys } from '../roving';
	import { clampLeft, getViewport, TABLE_BUBBLE_OFFSET_PX } from '../placement';
	import {
		caretCellInfo,
		cellAtLogicalColumn,
		computeHandles,
		pointerToCell,
		tableBubbleFlipsBelow,
		tableHandleCommands,
		targetBandRect,
		type HandlePosition
	} from '../table-handles';

	let {
		getEditor,
		runAction,
		menus = editorMenus,
		getContainerEl
	}: {
		getEditor: () => Editor | null;
		/** Registry action dispatch (same path ContextBubble uses). */
		runAction: (id: string) => void;
		/** Menu config — the bubble lists the band's actions from menus.table.edit. */
		menus?: EditorMenusConfig;
		/** The editor's scroll container. When supplied, pointer moves outside it
		 * skip the caret/geometry work entirely (the handles only matter over the
		 * document); omitted — as in tests — no gating happens. */
		getContainerEl?: () => HTMLElement | null | undefined;
	} = $props();

	// Handles for the band the pointer is over; empty hides the whole overlay.
	let handles = $state<HandlePosition[]>([]);
	let openHandle = $state<HandlePosition | null>(null);
	let openRect = $state<DOMRect | null>(null);
	let bubbleWidth = $state(0);
	let viewportWidth = $state(getViewport().width);
	const bubbleLeft = $derived.by(() => {
		if (!openRect || bubbleWidth <= 0) return openRect ? openRect.left + openRect.width / 2 : 0;
		return (
			clampLeft(openRect.left + openRect.width / 2 - bubbleWidth / 2, bubbleWidth, viewportWidth) +
			bubbleWidth / 2
		);
	});
	// The hovered (or open) band, drawn as a translucent preview rectangle.
	let preview = $state<{ x: number; y: number; w: number; h: number } | null>(null);
	// The table the handles (and their preview) currently belong to. Handles
	// follow the hovered table, not just the caret's, so multi-table
	// documents work: the pointer's own table wins, the caret's table is the
	// fallback for moves whose target carries no table.
	let handlesTableEl = $state<HTMLTableElement | null>(null);
	// The table the open bubble acts on — captured on handle click, when the
	// click target is the overlay button (not the table) and the source can
	// no longer be re-derived from the event.
	let openTableEl: HTMLTableElement | null = null;

	// Band membership: which configured action ids belong on the row vs column
	// bubble. Everything else in menus.table.edit (mergeOrSplit, etc.) stays
	// reachable through the selection-bubble path.
	const ROW_BAND_IDS = ['addRowBefore', 'addRowAfter', 'toggleHeaderRow', 'deleteRow'];
	const COLUMN_BAND_IDS = [
		'addColumnBefore',
		'addColumnAfter',
		'toggleHeaderColumn',
		'deleteColumn'
	];

	// Registry-driven (labels/icons/config all come from menus.table.edit via
	// contextMenuRegistry — same source ContextBubble resolves from).
	// Unknown ids warn in DEV like resolveMenuActions does (once per id — this
	// runs per render); ids outside the row/column band are intentionally
	// excluded, not unknown. Everything else in menus.table.edit (mergeOrSplit,
	// etc.) stays reachable through the selection-bubble path.
	const warnedTableActionIds = new SvelteSet<string>();
	function bubbleActions(handle: HandlePosition) {
		const band = handle.side === 'row' ? ROW_BAND_IDS : COLUMN_BAND_IDS;
		if (!menus.enabled || !menus.table || menus.table.event !== 'handle') return [];
		const actions = [];
		for (const id of menus.table.edit) {
			if (!band.includes(id)) continue;
			const action = Object.hasOwn(contextMenuRegistry, id) ? contextMenuRegistry[id] : undefined;
			if (action) actions.push(action);
			else if (import.meta.env.DEV && !warnedTableActionIds.has(id)) {
				warnedTableActionIds.add(id);
				console.warn(`Editor: unknown context-menu action "${id}" — dropped.`);
			}
		}
		return actions;
	}

	const showDeleteTable = $derived(
		menus.enabled && menus.table?.event === 'handle' && menus.table.edit.includes('deleteTable')
	);

	function onPointerMove(e: PointerEvent) {
		const editor = getEditor();
		if (!editor || openHandle) return; // frozen while the bubble is open
		const target = e.target as Element | null;
		// Pointer over the overlay chrome is not a document hover: leave
		// handles and preview untouched (this also keeps a handle-button hover
		// preview from being reset by the move events the hover itself fires).
		if (target?.closest?.('.tbl-handle, .tbl-bubble')) return;
		// Window-level listener: skip the caret walk + rect reads when the
		// pointer is nowhere near the document.
		const containerEl = getContainerEl?.();
		if (containerEl && target instanceof Node && !containerEl.contains(target)) return;
		// The hovered table wins; the caret's table is the fallback for moves
		// whose target carries no table (a synthetic window-target dispatch,
		// or the pointer resting on non-table content).
		const hovered =
			target instanceof Element ? (target.closest('table') as HTMLTableElement | null) : null;
		const tableEl = hovered ?? caretCellInfo(editor)?.tableEl ?? null;
		if (!tableEl) {
			handles = [];
			preview = null;
			handlesTableEl = null;
			return;
		}
		const info = pointerToCell(tableEl, e.clientX, e.clientY);
		if (!info) return;
		const rect = tableEl.getBoundingClientRect();
		// Hysteresis is per table: crossing into another table recomputes
		// even when the row/column indices coincide with the previous set
		// (computeHandles alone would return the stale positions).
		const freshTable = handlesTableEl !== tableEl;
		handlesTableEl = tableEl;
		handles = computeHandles(freshTable ? [] : handles, info, rect);
		// Value-compare: targetBandRect builds a fresh object per move, and a
		// blind assignment would re-render the overlay on every pointermove
		// within the same band. Deliberately not rAF-coalesced (like the hover
		// tracker in doc-listeners.ts, this path is event-sequence-sensitive
		// and the browser already coalesces pointermove per frame).
		const band = targetBandRect(handles[0], tableEl, rect);
		if (
			!band ||
			!preview ||
			preview.x !== band.x ||
			preview.y !== band.y ||
			preview.w !== band.w ||
			preview.h !== band.h
		) {
			preview = band;
		}
	}

	// (No pointerleave reset: handles persist while the caret is still inside
	// a table — the null-table branch in onPointerMove owns the reset.)

	// Preview the band a handle button represents while it is hovered or
	// keyboard-focused: the move path above only ever previews the row band
	// (the hovered cell's row), so without this the column band could never
	// be previewed. Leaving the button restores the row preview; moving back
	// over the cells recomputes it anyway.
	function previewHandleBand(handle: HandlePosition) {
		const tableEl = handlesTableEl;
		if (!tableEl) return;
		const band = targetBandRect(handle, tableEl, tableEl.getBoundingClientRect());
		if (band) preview = band;
	}

	function resetHandlePreview() {
		const tableEl = handlesTableEl;
		if (openHandle || !tableEl) return;
		const row = handles.find((h) => h.side === 'row');
		if (row) preview = targetBandRect(row, tableEl, tableEl.getBoundingClientRect());
	}

	function onHandleClick(e: MouseEvent, handle: HandlePosition) {
		e.stopPropagation();
		openHandle = handle;
		openTableEl = handlesTableEl;
		openRect = (e.currentTarget as HTMLElement).getBoundingClientRect();
		if (e.detail === 0) {
			requestAnimationFrame(() => bubbleEl?.querySelector<HTMLElement>('.ed-cmb')?.focus());
		}
		const tableEl = openTableEl;
		if (tableEl) preview = targetBandRect(handle, tableEl, tableEl.getBoundingClientRect());
	}

	// Band-aware command dispatch: insert/delete/header-toggles target the
	// handle's row or column, not wherever the caret happens to sit. Keys are
	// config ids from editor-menus (not derivable from the command names);
	// the property accesses below fail to compile if a command is renamed,
	// and unknown dispatch ids fall through to the shared registry.
	// deleteTable is band-aware too (focuses the handle's table first so a
	// multi-table page deletes the right one).
	const BAND_COMMANDS: Record<
		string,
		(editor: Editor, index: number | undefined, tableEl: HTMLTableElement | undefined) => boolean
	> = {
		addRowBefore: tableHandleCommands.addRowBefore,
		addRowAfter: tableHandleCommands.addRowAfter,
		addColumnBefore: tableHandleCommands.addColumnBefore,
		addColumnAfter: tableHandleCommands.addColumnAfter,
		deleteRow: tableHandleCommands.deleteRow,
		deleteColumn: tableHandleCommands.deleteColumn,
		toggleHeaderRow: tableHandleCommands.toggleHeaderRow,
		toggleHeaderColumn: tableHandleCommands.toggleHeaderColumn,
		deleteTable: tableHandleCommands.deleteTable
	};

	function act(id: string) {
		const handle = openHandle;
		const editor = getEditor();
		const tableEl = openTableEl ?? (editor ? caretCellInfo(editor)?.tableEl : undefined);
		const bandCommand = BAND_COMMANDS[id];
		if (editor && tableEl && bandCommand) bandCommand(editor, handle?.index, tableEl);
		else runAction(id);
		closeBubble();
		handles = [];
		// Focus returns to the document: the bubble unmounts on act and focus
		// must not be dropped on body.
		getEditor()?.chain().focus().run();
	}

	// Header toggles are band-scoped (not caret-scoped): pressed state comes
	// from the band's DOM (all-TH row / column), not editor.isActive, which
	// probes the caret. Falls back to undefined (no aria-pressed) when the
	// table is gone.
	function headerPressed(id: string): boolean | undefined {
		const tableEl = openTableEl;
		const handle = openHandle;
		if (!tableEl || !handle) return undefined;
		try {
			if (id === 'toggleHeaderRow' && handle.side === 'row') {
				const rowEl = tableEl.rows[handle.index - 1];
				if (!rowEl || rowEl.cells.length === 0) return undefined;
				return [...rowEl.cells].every((c) => c.tagName === 'TH');
			}
			if (id === 'toggleHeaderColumn' && handle.side === 'column') {
				const rows = [...tableEl.rows];
				if (!rows.length) return undefined;
				return rows.every((r) => cellAtLogicalColumn(r, handle.index)?.tagName === 'TH');
			}
		} catch {
			return undefined;
		}
		return undefined;
	}

	function bubbleKeys(e: KeyboardEvent, bubbleEl: HTMLElement | null) {
		// Shared floating-menu contract (same as ContextBubble): Escape closes
		// + refocuses, Tab dismisses, both arrow axes rove, Home/End jump.
		const wasEscape = e.key === 'Escape';
		const consumed = handleMenuKeys(e, {
			container: bubbleEl,
			itemSelector: '.ed-cmb',
			close: () => closeBubble(),
			trigger: null,
			arrows: 'both'
		});
		if (consumed && wasEscape) getEditor()?.chain().focus().run();
	}

	function closeBubble() {
		openHandle = null;
		openTableEl = null;
		openRect = null;
		bubbleWidth = 0;
		preview = null;
		measuredBelow = null;
	}

	function onDocPointerDown(e: PointerEvent) {
		if (!openHandle) return;
		const t = e.target as HTMLElement | null;
		if (t && (t.closest('.tbl-handle') || t.closest('.tbl-bubble'))) return;
		closeBubble();
	}

	// Measured flip correction: the constant assumes ~210px; custom menus
	// make the bubble taller and mis-flip near the viewport bottom. After
	// render, re-decide from the real height. Hidden until the measurement
	// settles so the first frame does not flash in the wrong place and jump.
	let bubbleEl: HTMLDivElement | null = $state(null);
	let measuredBelow: boolean | null = $state(null);
	$effect(() => {
		if (!openHandle || !openRect || !bubbleEl) {
			measuredBelow = null;
			return;
		}
		const rect = bubbleEl.getBoundingClientRect();
		bubbleWidth = rect.width;
		const h = rect.height;
		// Zero height (jsdom/no layout): settle on the constant flip so the
		// bubble still renders instead of staying hidden.
		measuredBelow = tableBubbleFlipsBelow(openRect, h > 0 ? h : undefined);
	});

	function onWindowScrollOrResize() {
		viewportWidth = getViewport().width;
		// Any scroll/resize moves the table under the fixed-position handles:
		// drop the open bubble (its anchor rect is stale) and the handles
		// themselves (their x/y are stale too). The next pointermove
		// recomputes them from the fresh geometry.
		closeBubble();
		handles = [];
		handlesTableEl = null;
		preview = null;
	}
</script>

<!-- Declarative globals: capture-phase pointerdown (outside press closes the
     bubble) + scroll/resize (geometry goes stale → close). Svelte tears them
     down with the component; no manual add/remove pair to keep in sync. -->
<svelte:document onpointerdowncapture={onDocPointerDown} />
<svelte:window
	onpointermove={onPointerMove}
	onpointerdown={onPointerMove}
	onscrollcapture={onWindowScrollOrResize}
	onresize={onWindowScrollOrResize}
/>
{#if handles.length > 0}
	{#each handles as handle (handle.side + '-' + handle.index)}
		<button
			type="button"
			class="tbl-handle"
			class:tbl-handle--row={handle.side === 'row'}
			class:tbl-handle--col={handle.side === 'column'}
			class:is-open={openHandle?.side === handle.side}
			style="left: {handle.x}px; top: {handle.y}px;"
			aria-label="{handle.side === 'row' ? 'Row' : 'Column'} {handle.index} actions"
			aria-expanded={openHandle?.side === handle.side}
			data-tip="{handle.side === 'row' ? 'Row' : 'Column'} {handle.index} actions"
			onclick={(e) => onHandleClick(e, handle)}
			onmouseenter={() => previewHandleBand(handle)}
			onmouseleave={resetHandlePreview}
			onfocus={() => previewHandleBand(handle)}
			onblur={resetHandlePreview}
		>
			<span class="tbl-handle-dots" aria-hidden="true">⋮⋮</span>
		</button>
	{/each}
	{#if preview}
		<div
			class="tbl-preview"
			style="left: {preview.x}px; top: {preview.y}px; width: {preview.w}px; height: {preview.h}px;"
			aria-hidden="true"
		></div>
	{/if}
	{#if openHandle && openRect}
		{@const actions = bubbleActions(openHandle)}
		{@const below = tableBubbleFlipsBelow(openRect)}
		<div
			bind:this={bubbleEl}
			class="ed-bubble tbl-bubble"
			class:below={measuredBelow ?? below}
			style="left: {bubbleLeft}px; top: {(measuredBelow ?? below)
				? openRect.top - TABLE_BUBBLE_OFFSET_PX
				: openRect.bottom + TABLE_BUBBLE_OFFSET_PX}px;{measuredBelow === null
				? ' visibility: hidden; pointer-events: none;'
				: ''}"
			role="toolbar"
			aria-label="Table actions"
			aria-hidden={measuredBelow === null ? true : undefined}
			inert={measuredBelow === null ? true : undefined}
			aria-orientation="horizontal"
			tabindex="-1"
			onpointerdown={(e) => e.stopPropagation()}
			onkeydown={(e) => bubbleKeys(e, e.currentTarget)}
		>
			{#each actions as a (a.id)}
				<button
					type="button"
					class="ed-cmb"
					class:ed-danger={a.danger}
					aria-label={a.label}
					aria-pressed={headerPressed(a.id)}
					data-tip={a.label}
					onclick={() => act(a.id)}
				>
					{#if a.icon}<a.icon class="ed-ic" aria-hidden="true"></a.icon>{/if}
				</button>
			{/each}
			{#if showDeleteTable}
				<span class="ed-sep" aria-hidden="true"></span>
				<button
					type="button"
					class="ed-cmb ed-danger"
					aria-label="Delete table"
					data-tip="Delete table"
					onclick={() => act('deleteTable')}
				>
					<Table2 class="ed-ic" aria-hidden="true"></Table2>
				</button>
			{/if}
		</div>
	{/if}
{/if}
