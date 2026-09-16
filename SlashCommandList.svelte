<script lang="ts">
	import type { SlashCommandPopupState } from './slash-command.svelte.ts';
	// tokens.css only: all styling here is scoped; the editor's shared
	// chrome (editor.css) is imported by Editor.svelte, not this popup.
	import './tokens.css';

	let { state }: { state: SlashCommandPopupState } = $props();

	// The popup is a fixed-height list (max-height + overflow-y-auto); without
	// this, arrow keys can move the active item out of view on short viewports.
	let listEl: HTMLDivElement;
	$effect(() => {
		// Reading (and using) the index is the tracked dependency; the guard
		// never fires in practice (the index is always >= 0).
		const { selectedIndex } = state;
		if (selectedIndex >= 0) {
			listEl?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
		}
	});
</script>

<!-- `onmousedown` preventDefault keeps focus in the editor so the suggestion
	stays active while the user clicks through the list. -->
<div class="sc-pop" bind:this={listEl}>
	{#each state.items as item, i (item.title)}
		<button
			type="button"
			class="sc-item {i === state.selectedIndex ? 'is-active' : ''}"
			onmouseenter={() => (state.selectedIndex = i)}
			onmousedown={(e) => e.preventDefault()}
			onclick={() => state.onSelect(i)}
		>
			{#if item.icon}
				<item.icon class="sc-ic"></item.icon>
			{/if}
			<span class="sc-txt">
				<span class="sc-title">{item.title}</span>
				<span class="sc-desc">{item.description}</span>
			</span>
		</button>
	{/each}
</div>

<style>
	.sc-pop {
		width: 16rem;
		max-height: 24rem;
		overflow-y: auto;
		border-radius: 0.5rem;
		border: 1px solid var(--ed-border, #e5e5e5);
		background: var(--ed-popover-bg, #fff);
		color: var(--ed-popover-fg, #171717);
		box-shadow: var(--ed-shadow-pop, 0 10px 15px -3px rgb(0 0 0 / 0.1));
		padding: 0.25rem;
	}
	.sc-item {
		display: flex;
		width: 100%;
		align-items: center;
		gap: 0.625rem;
		border-radius: 0.375rem;
		padding: 0.375rem 0.5rem;
		text-align: left;
		font-size: 0.875rem;
		color: inherit;
		background: transparent;
		border: none;
		cursor: pointer;
		transition: background-color 120ms;
	}
	.sc-item.is-active {
		background: var(--ed-accent-bg, #f5f5f5);
		color: var(--ed-accent-fg, #171717);
	}
	.sc-item:focus-visible {
		outline: 2px solid var(--ed-ring, #a3a3a3);
		outline-offset: -2px;
	}
	/* Icon size is :global under the popup: the class sits on a lucide <svg>
	   root, which never receives this component's scope class. */
	.sc-pop :global(.sc-ic) {
		width: 1rem;
		height: 1rem;
		flex-shrink: 0;
		color: var(--ed-muted-fg);
	}
	.sc-txt {
		min-width: 0;
		display: block;
	}
	.sc-title {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: 500;
	}
	.sc-desc {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.75rem;
		color: var(--ed-muted-fg, #737373);
	}
</style>
