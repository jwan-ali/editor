<script lang="ts">
	import { Dialog } from '@ja/ui';
	import Editor from '../Editor.svelte';
	import type { ContextMenuAction } from '../menu-actions';

	// An editor in the kit's Dialog, with actions that open a second dialog over it.
	let {
		initialValue,
		onready,
		onclose,
		/** Mount the editor only on `showEditor()`, once the dialog is already open. */
		late = false
	}: { initialValue: string; onready: () => void; onclose: () => void; late?: boolean } = $props();

	let open = $state(true);
	// svelte-ignore state_referenced_locally
	let shown = $state(!late);
	let asking = $state(false);
	const actions: ContextMenuAction[] = [
		{ id: 'ask', label: 'Ask', menu: 'text', run: () => void (asking = true) },
		{
			id: 'askLater',
			label: 'Ask later',
			menu: 'text',
			run: async () => {
				// Two frames, so it opens after any focus the editor deferred.
				await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
				asking = true;
			}
		},
		{ id: 'fail', label: 'Fail', menu: 'text', run: () => false },
		{ id: 'keep', label: 'Keep', menu: 'text', copies: true, run: () => true }
	];

	export function showEditor() {
		shown = true;
	}
	export function isAsking() {
		return asking;
	}
</script>

<Dialog bind:open title="Document" {onclose}>
	{#if shown}
		<Editor {initialValue} {actions} {onready} />
	{/if}
</Dialog>
<Dialog bind:open={asking} title="Question"><input aria-label="Answer" /></Dialog>
