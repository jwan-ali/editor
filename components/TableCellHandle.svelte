<script lang="ts">
	import { TableCellsSplit } from '@lucide/svelte';
	import type { Editor } from '@tiptap/core';
	import { onDestroy, untrack } from 'svelte';
	import {
		editorMenus,
		menusEnableTableHandles,
		resolveSelectionTableActions,
		type ContextMenuAction,
		type EditorMenusConfig
	} from '../editor-menus';
	import {
		asElement,
		composedElementFromEvent,
		eventInsideContainer,
		isDetached,
		observeSize,
		selectElement,
		setAriaControls
	} from '../menu-dom';
	import {
		ACTION_FAILED_MESSAGE,
		BAND_ACTION_DONE_MESSAGE,
		CELL_ACTION_LABELS,
		CELL_ACTIONS_LABEL,
		CELL_HANDLE_LABELS
	} from '../constants';
	import type { EditorLabels } from '../types';
	import { createFormIds } from '../state/form-ids.svelte';
	import { createRegistryVersion } from '../state/registry-version.svelte';
	import { track } from '../state/track';
	import { makeEditorSeam, refocusIfSlotFree } from '../panel-focus';
	import { runSettled } from '../actions';
	import { BUBBLE_ROVE_SELECTOR, bubbleFocusLatchPair, focusEdge } from '../roving';
	import { clampCenter, rectMidX, TABLE_BUBBLE_OFFSET_PX } from '../placement';
	import { createViewportWatch } from '../state/viewport-watch.svelte';
	import { createLatch, fireAndForget, reportDegradation } from '../state/defer';
	import { createRafCoalescer } from '../state/raf-coalesce';
	import {
		cellActionTarget,
		spanningCellTarget,
		tableBubbleFlipsBelow,
		type CellActionTarget
	} from '../table-handles';
	import BubbleButton from './BubbleButton.svelte';
	import BubbleShell from './BubbleShell.svelte';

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

	const registry = createRegistryVersion();
	onDestroy(registry.destroy);
	const viewport = createViewportWatch();
	onDestroy(viewport.destroy);
	const alive = createLatch();
	onDestroy(() => alive.close());

	const actions = $derived.by(() => {
		track(registry.version);
		return resolveSelectionTableActions(menus);
	});
	const enabled = $derived(menusEnableTableHandles(menus) && actions.length > 0);

	let target = $state.raw<CellActionTarget | null>(null);
	let open = $state(false);
	let openRect = $state.raw<DOMRect | null>(null);
	let bubbleEl: HTMLDivElement | null = $state(null);
	let bubbleWidth = $state(0);
	let measuredBelow: boolean | null = $state(null);

	// The pointer's source of a target; the selection's is read fresh and wins.
	let hoverCell: HTMLTableCellElement | null = null;
	let hoverTarget: CellActionTarget | null = null;

	// Focus latch: a replacement that would unmount the focused button waits (`stale`).
	let handleFocused = false;
	let stale = false;
	let bubbleFocused = false;

	const ids = createFormIds('ed-cellbubble');
	let releaseTrigger: () => void = () => {};
	function setTrigger(el: HTMLElement | null) {
		releaseTrigger();
		releaseTrigger = setAriaControls(el, ids.uid);
	}
	onDestroy(() => setTrigger(null));

	const focusFrame = createRafCoalescer();
	onDestroy(() => focusFrame.destroy());
	const refreshFrame = createRafCoalescer();
	onDestroy(() => refreshFrame.destroy());

	const HANDLE_SELECTOR = '.tbl-handle--cell';
	function isOwnChrome(el: Element | null | undefined): boolean {
		return Boolean(el?.closest?.(HANDLE_SELECTOR) || (el && bubbleEl?.contains(el)));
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
		if (open || sameTarget(target, next)) return;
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
			if (open) closeBubble();
			refresh();
		};
		// Coalesced: typing fires one per key.
		const onTransaction = () => {
			if (!open) refreshFrame.reschedule(refresh);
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
		if (open) closeBubble();
		setTarget(null);
	}

	function onPointerMove(e: PointerEvent) {
		// A finger is a scroll, not a hover; an open bubble freezes the surface.
		if (!enabled || open || e.pointerType === 'touch') return;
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

	function scrollMovesTheTable(e: Event): boolean {
		const el = asElement(e.target);
		if (!el) return true;
		const root = document.scrollingElement ?? document.documentElement;
		if (el === root || el === document.documentElement) return true;
		const owner = getContainerEl?.();
		return Boolean(owner && eventInsideContainer(owner, e));
	}

	function onScrollOrResize(e: Event) {
		if (e.type === 'scroll' && !scrollMovesTheTable(e)) return;
		if (open) closeBubble();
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
		if (stale && !open) refresh();
	}

	function closeBubble() {
		focusFrame.cancel();
		// Read, then release: a removed focused node fires no `focusout`.
		const refocus = bubbleFocused;
		bubbleFocused = false;
		open = false;
		openRect = null;
		bubbleWidth = 0;
		measuredBelow = null;
		setTrigger(null);
		if (refocus) {
			refocusIfSlotFree({
				getEditor: activeEditor,
				getOccupied: () => (open ? 'tbl' : null)
			});
		}
	}

	function onDocPointerDown(e: PointerEvent) {
		if (!open) return;
		if (isOwnChrome(composedElementFromEvent(e))) return;
		closeBubble();
	}

	function onHandleClick(e: MouseEvent) {
		e.stopPropagation();
		if (open) {
			closeBubble();
			return;
		}
		if (!target || actions.length === 0) return;
		const button = e.currentTarget as HTMLElement;
		openRect = button.getBoundingClientRect();
		open = true;
		setTrigger(button);
		// `detail === 0` is a keyboard activation: focus the bubble next frame.
		if (e.detail === 0) {
			focusFrame.reschedule(() => focusEdge(bubbleEl, BUBBLE_ROVE_SELECTOR, 'first'));
		}
	}

	const { onFocusIn: onBubbleFocusIn, onFocusOut: onBubbleFocusOut } = bubbleFocusLatchPair(
		() => bubbleEl,
		(v: boolean) => (bubbleFocused = v)
	);

	/** A hover target is selected first, so the action splits THAT cell. Teardown precedes the await. */
	async function act(action: ContextMenuAction) {
		const ed = activeEditor();
		const cell = hoverCell;
		if (ed && !cellActionTarget(ed) && cell && !isDetached(cell)) {
			selectElement(ed, cell, false);
		}
		const outcome = runSettled(action.id, () => runAction(action.id));
		closeBubble();
		const ok = await outcome;
		if (!alive.guard()) return;
		if (!ok) {
			reportDegradation(`cell action "${action.id}" declined.`);
			announce(ACTION_FAILED_MESSAGE);
			focusDocument();
			return;
		}
		announce(BAND_ACTION_DONE_MESSAGE);
		focusDocument();
	}

	function measureBubble(el: HTMLDivElement, anchor: DOMRect) {
		const rect = el.getBoundingClientRect();
		bubbleWidth = rect.width;
		measuredBelow = tableBubbleFlipsBelow(anchor, rect.height > 0 ? rect.height : undefined);
	}
	$effect(() => {
		const el = bubbleEl;
		if (!open || !openRect || !el) {
			measuredBelow = null;
			return;
		}
		measureBubble(el, openRect);
		return observeSize(el, () => {
			if (openRect) measureBubble(el, openRect);
		});
	});
	const bubbleLeft = $derived.by(() => {
		if (!openRect || bubbleWidth <= 0) return openRect ? rectMidX(openRect) : 0;
		return clampCenter(rectMidX(openRect), bubbleWidth, viewport.width);
	});

	const handleLabel = $derived(
		target ? (labels?.cellHandle?.[target.arm] ?? CELL_HANDLE_LABELS[target.arm]) : ''
	);
	const actionLabel = (arm: 'merge' | 'split', fallback: string) =>
		labels?.cellAction?.[arm] ?? CELL_ACTION_LABELS[arm] ?? fallback;
</script>

<svelte:document onpointerdowncapture={onDocPointerDown} />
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
		class:is-open={open}
		data-cell-handle={target.arm}
		style:left={`${target.box.right}px`}
		style:top={`${target.box.top}px`}
		aria-label={handleLabel}
		aria-expanded={open}
		onclick={onHandleClick}
		onfocus={() => (handleFocused = true)}
		onfocusout={onHandleFocusOut}
	></button>
	{#if open && openRect}
		{@const arm = target.arm}
		{@const placedBelow = measuredBelow ?? tableBubbleFlipsBelow(openRect)}
		<BubbleShell
			bind:element={bubbleEl}
			extraClass="tbl-bubble"
			id={ids.uid ?? undefined}
			tabindex={-1}
			label={labels?.cellActions ?? CELL_ACTIONS_LABEL}
			below={placedBelow}
			left={bubbleLeft}
			top={placedBelow
				? openRect.bottom + TABLE_BUBBLE_OFFSET_PX
				: openRect.top - TABLE_BUBBLE_OFFSET_PX}
			unmeasured={measuredBelow === null}
			pointer="stop"
			onfocus={onBubbleFocusIn}
			onfocusout={onBubbleFocusOut}
			keys={{ container: bubbleEl, close: () => closeBubble(), focusDocument }}
		>
			{#each actions as a (a.id)}
				<!-- The registry label is state-independent ("Merge or split cells");
				     the handle knows which arm applies, so the button names it. -->
				{@const label = actionLabel(arm, a.label)}
				<BubbleButton
					action={{ ...a, label, icon: arm === 'split' ? TableCellsSplit : a.icon }}
					{label}
					dataTip={label}
					onclick={() => fireAndForget(act(a))}
				/>
			{/each}
		</BubbleShell>
	{/if}
{/if}
