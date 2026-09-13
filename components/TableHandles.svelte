<script lang="ts">
	import {
		BetweenHorizontalEnd,
		BetweenHorizontalStart,
		BetweenVerticalEnd,
		BetweenVerticalStart,
		PanelLeft,
		PanelTop,
		Table2,
		Trash2
	} from '@lucide/svelte';
	import type { Component } from 'svelte';
	import type { Editor } from '@tiptap/core';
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
		runAction
	}: {
		getEditor: () => Editor | null;
		/** Registry action dispatch (same path ContextBubble uses). */
		runAction: (id: string) => void;
	} = $props();

	// Handles for the band the pointer is over; empty hides the whole overlay.
	let handles = $state<HandlePosition[]>([]);
	let openHandle = $state<HandlePosition | null>(null);
	let openRect = $state<DOMRect | null>(null);
	// The hovered (or open) band, drawn as a translucent preview rectangle.
	let preview = $state<{ x: number; y: number; w: number; h: number } | null>(null);

	// Rows stack vertically (arrows at top/bottom), columns horizontally.
	const ADD_ICONS = {
		row: { before: BetweenVerticalStart, after: BetweenVerticalEnd },
		column: { before: BetweenHorizontalStart, after: BetweenHorizontalEnd }
	} as const;

	type BubbleAction = { id: string; label: string; icon: Component };

	function bubbleActions(handle: HandlePosition): BubbleAction[] {
		if (handle.side === 'row') {
			return [
				{ id: 'addRowBefore', label: 'Insert row above', icon: ADD_ICONS.row.before },
				{ id: 'addRowAfter', label: 'Insert row below', icon: ADD_ICONS.row.after },
				{ id: 'toggleHeaderRow', label: 'Header row', icon: PanelTop },
				{ id: 'deleteRow', label: 'Delete row', icon: Trash2 }
			];
		}
		return [
			{ id: 'addColumnBefore', label: 'Insert column left', icon: ADD_ICONS.column.before },
			{ id: 'addColumnAfter', label: 'Insert column right', icon: ADD_ICONS.column.after },
			{ id: 'toggleHeaderColumn', label: 'Header column', icon: PanelLeft },
			{ id: 'deleteColumn', label: 'Delete column', icon: Trash2 }
		];
	}

	function onPointerMove(e: PointerEvent) {
		const editor = getEditor();
		if (!editor || openHandle) return; // frozen while the bubble is open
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
		preview = targetBandRect(handles[0], cell.tableEl, rect);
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

	function act(id: string) {
		// Band-aware dispatch: insert/delete must target the handle's row or
		// column, not wherever the caret happens to sit. Band actions go
		// straight to the command wrappers; the rest (header toggles,
		// delete-table) run through the shared registry dispatcher.
		const handle = openHandle;
		const editor = getEditor();
		const tableEl = editor ? caretCellInfo(editor)?.tableEl : undefined;
		if (editor && handle && tableEl) {
			const r = handle.index;
			if (id === 'addRowBefore') tableHandleCommands.addRowBefore(editor, r, tableEl);
			else if (id === 'addRowAfter') tableHandleCommands.addRowAfter(editor, r, tableEl);
			else if (id === 'addColumnBefore') tableHandleCommands.addColumnBefore(editor, r, tableEl);
			else if (id === 'addColumnAfter') tableHandleCommands.addColumnAfter(editor, r, tableEl);
			else if (id === 'deleteRow') tableHandleCommands.deleteRow(editor, r, tableEl);
			else if (id === 'deleteColumn') tableHandleCommands.deleteColumn(editor, r, tableEl);
			else runAction(id);
		} else {
			runAction(id);
		}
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
		preview = null;
	}

	$effect(() => {
		document.addEventListener('pointerdown', onDocPointerDown, true);
		window.addEventListener('scroll', onWindowScrollOrResize, true);
		window.addEventListener('resize', onWindowScrollOrResize);
		return () => {
			document.removeEventListener('pointerdown', onDocPointerDown, true);
			window.removeEventListener('scroll', onWindowScrollOrResize, true);
			window.removeEventListener('resize', onWindowScrollOrResize);
		};
	});
</script>

<svelte:window onpointermove={onPointerMove} />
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
					<a.icon class="ed-ic"></a.icon>
				</button>
			{/each}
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
		</div>
	{/if}
{/if}
