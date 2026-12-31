<script lang="ts">
	import { Check } from '@lucide/svelte';
	import type { MenuAction } from '../menu-actions';
	import { isRenderableHref } from '../link-url';
	import type { BubbleRow } from '../state/bubble-view.svelte';
	import TipWrap from './TipWrap.svelte';

	// The link preview card: the URL first, then the labelled actions. A disabled action's reason
	// rides in the tip and never in the name, and the name stays stable across the copy flash. See
	// docs/details/editor-names-and-tips.md §"An accessible name and the tip that describes it".
	let {
		href,
		rows,
		onaction
	}: {
		href: string;
		rows: readonly BubbleRow[];
		onaction: (action: MenuAction) => void;
	} = $props();

	/** DERIVED, never a prop beside the `href` it is a function of: the two could disagree, and the
	 * disagreement is an anchor with an arbitrary scheme. */
	const safe = $derived(isRenderableHref(href));
</script>

<div class="ed-linkcard">
	<!-- The full href sits in `title`, so an ellipsis-truncated URL still reveals itself. -->
	<div class="ed-linkcard-url">
		{#if safe}
			<a {href} target="_blank" rel="noopener noreferrer" title={href}>{href}</a>
		{:else}
			<span title={href}>{href}</span>
		{/if}
	</div>
	<div class="ed-linkcard-actions">
		{#each rows as { action, label, pressed, disabled, reason, copied } (action.id)}
			<TipWrap tip={reason ?? label} {label} description={reason ?? undefined} {disabled} {pressed}>
				<button
					type="button"
					class={['ed-linkcard-act', action.danger && 'ed-danger', pressed && 'is-on']}
					aria-pressed={pressed}
					{disabled}
					aria-label={label}
					onclick={() => onaction(action)}
				>
					{#if action.icon}<action.icon class="ed-ic" aria-hidden="true" />{/if}
					<span>{label}</span>
					{#if copied}<Check class="ed-ic ed-copy-check" aria-hidden="true" />{/if}
				</button>
			</TipWrap>
		{/each}
	</div>
</div>
