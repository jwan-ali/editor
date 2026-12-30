<script lang="ts">
	import { TableCellsSplit } from '@lucide/svelte';
	import { onDestroy } from 'svelte';
	import { useLabels } from '../labels-context';
	import {
		createTableCellHandle,
		type TableCellHandleProps
	} from '../state/table-cell-handle.svelte';
	import TableBubble from './TableBubble.svelte';

	const { names, messages } = useLabels();
	const props: TableCellHandleProps = $props();
	const uid = $props.id();
	const handle = createTableCellHandle({
		getProps: () => props,
		messages,
		bubbleId: `ed-cellbubble-${uid}`
	});
	onDestroy(handle.destroy);
	const { bubble, focusDocument } = handle;
</script>

<svelte:document
	onpointerdowncapture={handle.onDocPointerDown}
	onkeydowncapture={handle.onDocKeyDown}
/>
<svelte:window
	onpointermove={handle.onPointerMove}
	onscrollcapture={handle.onScrollOrResize}
	onresize={handle.onScrollOrResize}
	onblur={handle.onWindowBlur}
/>
{#if handle.target}
	{const target = $derived(handle.target)}
	<!-- The 24px hit box sits inside the range's top-right corner; the mark is `::before`. No
	     `data-tip`: the bubble it opens is the labelled control. No `aria-haspopup`: that bubble
	     is a `role="toolbar"`, which `aria-expanded` and `aria-controls` announce. -->
	<button
		type="button"
		class={['tbl-handle tbl-handle--cell', bubble.isOpen && 'is-open']}
		data-cell-handle={target.arm}
		data-no-swipe
		style:left={`${target.box.right}px`}
		style:top={`${target.box.top}px`}
		aria-label={names.cellHandle[target.arm]}
		aria-expanded={bubble.isOpen}
		onclick={handle.onHandleClick}
		onfocus={handle.onHandleFocus}
		onfocusout={handle.onHandleFocusOut}
	></button>
	<!-- The registry label is state-independent ("Merge or split cells"); the handle knows which arm
	     applies, so the button names it. -->
	<TableBubble
		{bubble}
		label={names.cellActions}
		rows={handle.actions.map((action) => ({
			action: target.arm === 'split' ? { ...action, icon: TableCellsSplit } : action,
			label: names.cellAction[target.arm]
		}))}
		act={handle.act}
		onclose={bubble.close}
		{focusDocument}
	/>
{/if}
