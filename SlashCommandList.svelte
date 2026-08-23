<script lang="ts">
	import type { SlashCommandPopupState } from './slash-command.svelte.ts';

	let { state }: { state: SlashCommandPopupState } = $props();
</script>

<!-- `onmousedown` preventDefault keeps focus in the editor so the suggestion
	stays active while the user clicks through the list. -->
<div class="sc-pop">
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
	/* The suggestion plugin mounts this popup on document.body — outside the
	   editor's `.tiptap-wrap` scope — so the token palette is duplicated here
	   verbatim from Editor.svelte. Keep the two in sync. */
	.sc-pop {
		--ed-border: #e5e5e5;
		--ed-accent-bg: #f5f5f5;
		--ed-accent-fg: #171717;
		--ed-muted-fg: #737373;
		--ed-ring: #a3a3a3;
		--ed-popover-bg: #ffffff;
		--ed-popover-fg: #0a0a0a;
	}
	/* Dark mode: triggered by the `.dark` class on `<html>`, set
	   synchronously by app.html and maintained by mode-watcher.
	   See Editor.svelte's design-token comment for rationale. */
	:global(html.dark) .sc-pop {
		--ed-border: rgb(255 255 255 / 0.14);
		--ed-accent-bg: #303030;
		--ed-accent-fg: #fafafa;
		--ed-muted-fg: #a3a3a3;
		--ed-ring: rgb(255 255 255 / 0.45);
		--ed-popover-bg: #202020;
		--ed-popover-fg: #ededed;
	}
	.sc-pop {
		width: 16rem;
		overflow: hidden;
		border-radius: 0.5rem;
		border: 1px solid var(--ed-border, #e5e5e5);
		background: var(--ed-popover-bg, #fff);
		color: var(--ed-popover-fg, #171717);
		box-shadow:
			0 10px 15px -3px rgb(0 0 0 / 0.1),
			0 4px 6px -4px rgb(0 0 0 / 0.1);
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
