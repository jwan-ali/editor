<script lang="ts">
	import type { SlashCommandPopupState } from './slash-command.svelte.ts';

	let { state }: { state: SlashCommandPopupState } = $props();
</script>

<!-- `onmousedown` preventDefault keeps focus in the editor so the suggestion
	stays active while the user clicks through the list. -->
<div
	class="w-64 overflow-hidden rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg"
>
	{#each state.items as item, i (item.title)}
		<button
			type="button"
			class="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors {i ===
			state.selectedIndex
				? 'bg-accent text-accent-foreground'
				: ''}"
			onmouseenter={() => (state.selectedIndex = i)}
			onmousedown={(e) => e.preventDefault()}
			onclick={() => state.onSelect(i)}
		>
			{#if item.icon}
				<item.icon class="size-4 shrink-0 text-muted-foreground"></item.icon>
			{/if}
			<span class="min-w-0">
				<span class="block truncate text-sm font-medium">{item.title}</span>
				<span class="block truncate text-xs text-muted-foreground">{item.description}</span>
			</span>
		</button>
	{/each}
</div>
