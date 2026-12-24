<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { TableBubble } from '../state/table-bubble.svelte';
	import BubbleShell from './BubbleShell.svelte';

	/**
	 * A table surface's action bubble: `BubbleShell` wired to a `createTableBubble`
	 * controller. Shared by `TableHandles` (the row/column band) and
	 * `TableCellHandle` (merge/split), which differ in the name, the close and the
	 * buttons. See docs/details/editor-tables.md §The shared bubble.
	 */
	let {
		bubble,
		label,
		onclose,
		focusDocument,
		children
	}: {
		bubble: TableBubble;
		/** The toolbar's accessible name. */
		label: string;
		/** The SURFACE's close, which clears its own target before `bubble.close()`. */
		onclose: () => void;
		focusDocument: () => void;
		children: Snippet;
	} = $props();

	const placement = $derived(bubble.placement);
</script>

{#if placement}
	<BubbleShell
		bind:element={bubble.el}
		extraClass="tbl-bubble"
		id={bubble.ids.uid ?? undefined}
		tabindex={-1}
		{label}
		below={placement.below}
		left={placement.left}
		top={placement.top}
		unmeasured={placement.unmeasured}
		pointer="stop"
		onfocus={bubble.onFocusIn}
		onfocusout={bubble.onFocusOut}
		keys={{ container: bubble.el, close: onclose, focusDocument }}
	>
		{@render children()}
	</BubbleShell>
{/if}
