<script lang="ts">
	import { Table2 } from '@lucide/svelte';
	import type { Editor } from '@tiptap/core';
	import { contextMenuRegistry, editorMenus, type EditorMenusConfig } from '../editor-menus';
	import {
		caretCellInfo,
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
	// The hovered (or open) band, drawn as a translucent preview rectangle.
	let preview = $state<{ x: number; y: number; w: number; h: number } | null>(null);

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
	// contextMenuRegistry — same source ContextBubble resolves from), unknown
	// ids dropped silently like resolveMenuActions does.
	function bubbleActions(handle: HandlePosition) {
		const band = handle.side === 'row' ? ROW_BAND_IDS : COLUMN_BAND_IDS;
		return menus.enabled
			? menus.table.edit
					.filter((id) => band.includes(id))
					.map((id) => contextMenuRegistry[id])
					.filter((a) => Boolean(a))
			: [];
	}

	const showDeleteTable = $derived(menus.enabled && menus.table.edit.includes('deleteTable'));

	function onPointerMove(e: PointerEvent) {
		const editor = getEditor();
		if (!editor || openHandle) return; // frozen while the bubble is open
		// Window-level listener: skip the caret walk + rect reads when the
		// pointer is nowhere near the document.
		const containerEl = getContainerEl?.();
		if (containerEl && !containerEl.contains(e.target as Node)) return;
		const cell = caretCellInfo(editor);
		if (!cell) {
			handles = [];
			preview = null;
			return;
		}
		const info = pointerToCell(cell.tableEl, e.clientX, e.clientY);
		if (!info) return;
		const rect = cell.tableEl.getBoundingClientRect();
		handles = computeHandles(handles, info, rect);
		// Value-compare: targetBandRect builds a fresh object per move, and a
		// blind assignment would re-render the overlay on every pointermove
		// within the same band. Deliberately not rAF-coalesced (like the hover
		// tracker in doc-listeners.ts, this path is event-sequence-sensitive
		// and the browser already coalesces pointermove per frame).
		const band = targetBandRect(handles[0], cell.tableEl, rect);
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

	// (No pointerleave reset: handles hide only when the caret leaves the
	// table — the caretCellInfo check in onPointerMove owns that.)

	function onHandleClick(e: MouseEvent, handle: HandlePosition) {
		e.stopPropagation();
		openHandle = handle;
		openRect = (e.currentTarget as HTMLElement).getBoundingClientRect();
		const editor = getEditor();
		const cell = editor ? caretCellInfo(editor) : null;
		if (editor && cell)
			preview = targetBandRect(handle, cell.tableEl, cell.tableEl.getBoundingClientRect());
	}

	// Band-aware command dispatch: insert/delete target the handle's row or
	// column, not wherever the caret happens to sit. Keys are config ids from
	// editor-menus (not derivable from the command names); the property
	// accesses below fail to compile if a command is renamed, and unknown
	// dispatch ids fall through to the shared registry.
	const BAND_COMMANDS: Record<
		string,
		(editor: Editor, index: number, tableEl: HTMLTableElement) => void
	> = {
		addRowBefore: tableHandleCommands.addRowBefore,
		addRowAfter: tableHandleCommands.addRowAfter,
		addColumnBefore: tableHandleCommands.addColumnBefore,
		addColumnAfter: tableHandleCommands.addColumnAfter,
		deleteRow: tableHandleCommands.deleteRow,
		deleteColumn: tableHandleCommands.deleteColumn
	};

	function act(id: string) {
		const handle = openHandle;
		const editor = getEditor();
		const tableEl = editor ? caretCellInfo(editor)?.tableEl : undefined;
		const bandCommand = BAND_COMMANDS[id];
		if (handle && editor && tableEl && bandCommand) bandCommand(editor, handle.index, tableEl);
		else runAction(id);
		closeBubble();
		handles = [];
	}

	function closeBubble() {
		openHandle = null;
		openRect = null;
		preview = null;
	}

	function onDocPointerDown(e: PointerEvent) {
		if (!openHandle) return;
		const t = e.target as HTMLElement | null;
		if (t && (t.closest('.tbl-handle') || t.closest('.tbl-bubble'))) return;
		closeBubble();
	}

	function onWindowScrollOrResize() {
		closeBubble();
		handles = [];
	}
</script>

<!-- Declarative globals: capture-phase pointerdown (outside press closes the
     bubble) + scroll/resize (geometry goes stale → close). Svelte tears them
     down with the component; no manual add/remove pair to keep in sync. -->
<svelte:document onpointerdowncapture={onDocPointerDown} />
<svelte:window
	onpointermove={onPointerMove}
	onscrollcapture={onWindowScrollOrResize}
	onresize={onWindowScrollOrResize}
/>
{#if handles.length > 0}
	{#each handles as handle (handle.side)}
		<button
			type="button"
			class="tbl-handle"
			class:is-open={openHandle?.side === handle.side}
			style="left: {handle.x}px; top: {handle.y}px;"
			aria-label="{handle.side === 'row' ? 'Row' : 'Column'} {handle.index} actions"
			onclick={(e) => onHandleClick(e, handle)}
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
			class="ed-bubble tbl-bubble"
			class:below
			style="left: {openRect.left + openRect.width / 2}px; top: {below
				? openRect.top - 4
				: openRect.bottom + 4}px;"
			role="toolbar"
			aria-label="Table actions"
			tabindex="-1"
			onpointerdown={(e) => e.stopPropagation()}
		>
			{#each actions as a (a.id)}
				<button
					type="button"
					class="ed-cmb"
					class:ed-danger={a.id.startsWith('delete')}
					aria-label={a.label}
					data-tip={a.label}
					onclick={() => act(a.id)}
				>
					{#if a.icon}<a.icon class="ed-ic"></a.icon>{/if}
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
					<Table2 class="ed-ic"></Table2>
				</button>
			{/if}
		</div>
	{/if}
{/if}
