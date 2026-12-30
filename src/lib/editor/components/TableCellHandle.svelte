<script lang="ts">
	import { TableCellsSplit } from '@lucide/svelte';
	import type { Editor } from '@tiptap/core';
	import { onDestroy } from 'svelte';
	import { editorMenus, type EditorMenusConfig } from '../editor-menus';
	import { useLabels } from '../labels-context';
	import { makeEditorSeam } from '../panel-focus';
	import { fireAndForget } from '../state/defer';
	import { createTableCellHandle } from '../state/table-cell-handle.svelte';
	import BubbleButton from './BubbleButton.svelte';
	import TableBubble from './TableBubble.svelte';

	const { names, messages } = useLabels();

	let {
		editor = null,
		runAction,
		menus = editorMenus,
		getContainerEl,
		announce
	}: {
		editor?: Editor | null;
		runAction: (id: string) => void | boolean | Promise<boolean>;
		menus?: EditorMenusConfig;
		getContainerEl?: () => HTMLElement | null | undefined;
		announce: (message: string) => void;
	} = $props();

	const { activeEditor, focusDocument } = makeEditorSeam(() => editor);

	const uid = $props.id();
	const handle = createTableCellHandle({
		bubbleId: `ed-cellbubble-${uid}`,
		getMenus: () => menus,
		messages,
		activeEditor,
		focusDocument,
		runAction: (id) => runAction(id),
		getContainerEl: () => getContainerEl?.(),
		announce: (message) => announce(message)
	});
	onDestroy(handle.destroy);
	const { bubble } = handle;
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
	<TableBubble
		{bubble}
		label={names.cellActions}
		onclose={bubble.close}
		{focusDocument}
	>
		{#each handle.actions as a (a.id)}
			<!-- The registry label is state-independent ("Merge or split cells");
			     the handle knows which arm applies, so the button names it. -->
			{const label = $derived(names.cellAction[target.arm])}
			<BubbleButton
				action={{ ...a, label, icon: target.arm === 'split' ? TableCellsSplit : a.icon }}
				{label}
				dataTip={label}
				onclick={() => fireAndForget(handle.act(a.id))}
			/>
		{/each}
	</TableBubble>
{/if}
