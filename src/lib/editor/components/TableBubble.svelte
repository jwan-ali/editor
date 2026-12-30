<script lang="ts">
	import { fireAndForget } from '../state/defer';
	import type { TableBubble } from '../state/table-bubble.svelte';
	import type { TableBubbleRow } from '../state/table-surface.svelte';
	import BubbleButton from './BubbleButton.svelte';
	import BubbleShell from './BubbleShell.svelte';

	/**
	 * A table surface's action bubble: `BubbleShell` wired to a `createTableBubble`
	 * controller. Shared by `TableHandles` (the row/column band) and
	 * `TableCellHandle` (merge/split), which differ in the name, the close and the
	 * buttons. No `TipWrap` around a button: this surface never disables one (see the
	 * `.ed-tbc` rule in `editor-chrome.css`). See docs/details/editor-tables.md §The
	 * shared bubble.
	 */
	let {
		bubble,
		label,
		rows,
		act,
		onclose,
		focusDocument
	}: {
		bubble: TableBubble;
		/** The toolbar's accessible name. */
		label: string;
		rows: readonly TableBubbleRow[];
		act: (id: string) => Promise<void>;
		/** The SURFACE's close, which clears its own target before `bubble.close()`. */
		onclose: () => void;
		focusDocument: () => void;
	} = $props();

	const placement = $derived(bubble.placement);
</script>

{#if placement}
	<BubbleShell
		bind:element={bubble.el}
		extraClass="tbl-bubble"
		id={bubble.id}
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
		{#each rows as { action, label: name, pressed, divided } (action.id)}
			{#if divided}<span class="ed-sep" aria-hidden="true"></span>{/if}
			<BubbleButton
				{action}
				label={name}
				{pressed}
				dataTip={name}
				onclick={() => fireAndForget(act(action.id))}
			/>
		{/each}
	</BubbleShell>
{/if}
