<script lang="ts">
	import { TableCellsSplit } from '@lucide/svelte';
	import type { Editor } from '@tiptap/core';
	import { onDestroy, untrack } from 'svelte';
	import {
		editorMenus,
		menusEnableTableHandles,
		resolveSelectionTableActions,
		type MenuAction,
		type EditorMenusConfig
	} from '../editor-menus';
	import {
		asElement,
		composedElementFromEvent,
		eventInsideContainer,
		isDetached,
		scrollMovesContainer,
		selectElement
	} from '../menu-dom';
	import {
		CELL_ACTION_LABELS,
		CELL_ACTIONS_LABEL,
		CELL_HANDLE_LABELS
	} from '../constants';
	import type { EditorLabels } from '../types';
	import { createTableBubble } from '../state/table-bubble.svelte';
	import { track } from '../state/track';
	import { makeEditorSeam } from '../panel-focus';
	import { runSettled } from '../actions';
	import { createLatch, fireAndForget, reportDegradation } from '../state/defer';
	import { createRafCoalescer } from '../state/raf-coalesce';
	import { cellActionTarget, spanningCellTarget, type CellActionTarget } from '../table-handles';
	import BubbleButton from './BubbleButton.svelte';
	import TableBubble from './TableBubble.svelte';
	import { menuActionLabel, useLabels } from '../labels-context';
	const { labels: hostLabels, messages } = useLabels();
	const nameOf = (action: MenuAction) => menuActionLabel(action, hostLabels());

	// The merge/split handle, on demand. See docs/details/editor-tables.md §Merge and split.
	let {
		editor = null,
		runAction,
		menus = editorMenus,
		labels,
		getContainerEl,
		announce
	}: {
		editor?: Editor | null;
		runAction: (id: string) => void | boolean | Promise<boolean>;
		menus?: EditorMenusConfig;
		labels?: EditorLabels;
		getContainerEl?: () => HTMLElement | null | undefined;
		announce: (message: string) => void;
	} = $props();

	const { activeEditor, focusDocument } = makeEditorSeam(() => editor);

	const bubble = createTableBubble({ idPrefix: 'ed-cellbubble', getEditor: activeEditor });
	onDestroy(bubble.destroy);
	const alive = createLatch();
	onDestroy(() => alive.close());

	const actions = $derived(resolveSelectionTableActions(menus));
	const enabled = $derived(menusEnableTableHandles(menus) && actions.length > 0);

	let target = $state.raw<CellActionTarget | null>(null);

	// The pointer's source of a target; the selection's is read fresh and wins.
	let hoverCell: HTMLTableCellElement | null = null;
	let hoverTarget: CellActionTarget | null = null;

	// Focus latch: a replacement that would unmount the focused button waits (`stale`).
	let handleFocused = false;
	let stale = false;

	const refreshFrame = createRafCoalescer();
	onDestroy(() => refreshFrame.destroy());

	// The handle, and a tooltip: a press on a bubble button's tip is not a press elsewhere.
	const HANDLE_SELECTOR = '.tbl-handle--cell, .ed-tip';
	function isOwnChrome(el: Element | null | undefined): boolean {
		return Boolean(el?.closest?.(HANDLE_SELECTOR) || (el && bubble.el?.contains(el)));
	}

	function sameTarget(a: CellActionTarget | null, b: CellActionTarget | null): boolean {
		if (a === b) return true;
		if (!a || !b) return false;
		return (
			a.arm === b.arm &&
			a.box.left === b.box.left &&
			a.box.top === b.box.top &&
			a.box.right === b.box.right &&
			a.box.bottom === b.box.bottom
		);
	}

	function setTarget(next: CellActionTarget | null) {
		// An open bubble freezes its handle.
		if (bubble.isOpen || sameTarget(target, next)) return;
		if (handleFocused && target) {
			stale = true;
			return;
		}
		stale = false;
		target = next;
	}

	function refresh() {
		if (!enabled) {
			setTarget(null);
			return;
		}
		const ed = activeEditor();
		setTarget((ed ? cellActionTarget(ed) : null) ?? hoverTarget);
	}

	$effect(() => {
		if (!enabled) {
			untrack(untrackedClose);
			return;
		}
		const ed = activeEditor();
		if (!ed || typeof ed.on !== 'function' || typeof ed.off !== 'function') return;
		const onSelection = () => {
			if (bubble.isOpen) bubble.close();
			refresh();
		};
		// Coalesced: typing fires one per key.
		const onTransaction = () => {
			if (!bubble.isOpen) refreshFrame.reschedule(refresh);
		};
		ed.on('selectionUpdate', onSelection);
		ed.on('transaction', onTransaction);
		untrack(refresh);
		return () => {
			ed.off('selectionUpdate', onSelection);
			ed.off('transaction', onTransaction);
		};
	});

	function untrackedClose() {
		if (bubble.isOpen) bubble.close();
		setTarget(null);
	}

	function onPointerMove(e: PointerEvent) {
		// A finger is a scroll, not a hover; an open bubble freezes the surface.
		if (!enabled || bubble.isOpen || e.pointerType === 'touch') return;
		const el = composedElementFromEvent(e);
		if (el?.closest?.(HANDLE_SELECTOR)) return;
		const container = getContainerEl?.();
		const inside = !container || eventInsideContainer(container, e);
		const cell = inside ? asElement(el)?.closest('td,th') : null;
		const next = (cell as HTMLTableCellElement | null) ?? null;
		if (next === hoverCell) return;
		hoverCell = next;
		hoverTarget = next ? spanningCellTarget(next) : null;
		refresh();
	}

	function onScrollOrResize(e: Event) {
		if (e.type === 'scroll' && !scrollMovesContainer(e, getContainerEl?.())) return;
		if (bubble.isOpen) bubble.close();
		refreshFrame.reschedule(() => {
			hoverTarget = hoverCell && !isDetached(hoverCell) ? spanningCellTarget(hoverCell) : null;
			refresh();
		});
	}

	function onWindowBlur() {
		handleFocused = false;
	}

	function onHandleFocusOut(e: FocusEvent) {
		handleFocused = false;
		if (isOwnChrome(asElement(e.relatedTarget))) return;
		if (stale && !bubble.isOpen) refresh();
	}

	function onDocPointerDown(e: PointerEvent) {
		if (!bubble.isOpen) return;
		if (isOwnChrome(composedElementFromEvent(e))) return;
		bubble.close();
	}

	function onDocKeyDown(e: KeyboardEvent) {
		bubble.onDocKeyDown(e, getContainerEl?.(), bubble.close);
	}

	function onHandleClick(e: MouseEvent) {
		e.stopPropagation();
		if (bubble.isOpen) {
			bubble.close();
			return;
		}
		if (!target || actions.length === 0) return;
		// `detail === 0` is a keyboard activation: focus the bubble next frame.
		bubble.open(e.currentTarget as HTMLElement, e.detail === 0);
	}

	/** A hover target is selected first, so the action splits THAT cell. Teardown precedes the await. */
	async function act(action: MenuAction) {
		const ed = activeEditor();
		const cell = hoverCell;
		if (ed && !cellActionTarget(ed) && cell && !isDetached(cell)) {
			selectElement(ed, cell, false);
		}
		const outcome = runSettled(action.id, () => runAction(action.id));
		bubble.close();
		const ok = await outcome;
		if (!alive.guard()) return;
		if (!ok) {
			reportDegradation(`cell action "${action.id}" declined.`);
			announce(messages.actionFailed);
			focusDocument();
			return;
		}
		announce(messages.tableUpdated);
		focusDocument();
	}

	const handleLabel = $derived(
		target ? (labels?.cellHandle?.[target.arm] ?? CELL_HANDLE_LABELS[target.arm]) : ''
	);
	const actionLabel = (arm: 'merge' | 'split', fallback: string) =>
		labels?.cellAction?.[arm] ?? CELL_ACTION_LABELS[arm] ?? fallback;
</script>

<svelte:document
	onpointerdowncapture={onDocPointerDown}
	onkeydowncapture={onDocKeyDown}
/>
<svelte:window
	onpointermove={onPointerMove}
	onscrollcapture={onScrollOrResize}
	onresize={onScrollOrResize}
	onblur={onWindowBlur}
/>
{#if enabled && target}
	<!-- Anchored to the top-right corner of the cell range, INSIDE it (the box is the
	     24px hit target; the mark is `::before`). No `data-tip`, for the reason the
	     row/column handles carry none: the bubble it opens is the labelled control.
	     Deliberately NO `aria-haspopup` — the bubble is a `role="toolbar"`, so
	     `aria-expanded` + `aria-controls` is the pair it can honestly announce. -->
	<button
		type="button"
		class="tbl-handle tbl-handle--cell"
		class:is-open={bubble.isOpen}
		data-cell-handle={target.arm}
		data-no-swipe
		style:left={`${target.box.right}px`}
		style:top={`${target.box.top}px`}
		aria-label={handleLabel}
		aria-expanded={bubble.isOpen}
		onclick={onHandleClick}
		onfocus={() => (handleFocused = true)}
		onfocusout={onHandleFocusOut}
	></button>
	{@const arm = target.arm}
	<TableBubble
		{bubble}
		label={labels?.cellActions ?? CELL_ACTIONS_LABEL}
		onclose={bubble.close}
		{focusDocument}
	>
		{#each actions as a (a.id)}
			<!-- The registry label is state-independent ("Merge or split cells");
			     the handle knows which arm applies, so the button names it. -->
			{@const label = actionLabel(arm, nameOf(a))}
			<BubbleButton
				action={{ ...a, label, icon: arm === 'split' ? TableCellsSplit : a.icon }}
				{label}
				dataTip={label}
				onclick={() => fireAndForget(act(a))}
			/>
		{/each}
	</TableBubble>
{/if}
