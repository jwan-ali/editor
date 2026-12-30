<script lang="ts">
	import type { TooltipState } from '../state/tooltip.svelte';
	import { track } from '../state/track';
	let { tooltip }: { tooltip: TooltipState } = $props();

	let tipEl: HTMLDivElement | null = $state(null);
	// Centre the tip again once its real width is known. The key says WHICH tip it is, so that a
	// move of the same tip does not count as a new one.
	const tipKey = $derived(
		tooltip.tip ? `${tooltip.tip.label}\u0000${tooltip.tip.kbd ?? ''}` : null
	);
	$effect(() => {
		// Runs for a new tip and when the pill mounts (`tipEl`). Not for `tooltip.tip` itself,
		// which `reclampTip` replaces: the store reads it untracked.
		track(tipKey);
		const el = tipEl;
		if (el) tooltip.reclampTip(el.offsetWidth);
	});
</script>

{#if tooltip.tip}
	<!-- A press on the tip keeps focus and the selection where they are. -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div
		bind:this={tipEl}
		id={tooltip.tipId}
		class={['ed-tip', tooltip.tip.below && 'is-below']}
		role="tooltip"
		onmousedown={(e) => e.preventDefault()}
		style:left={`${tooltip.tip.x}px`}
		style:top={`${tooltip.tip.y}px`}
	>
		{tooltip.tip.label}{#if tooltip.tip.kbd}<kbd class="ed-tip-kbd">{tooltip.tip.kbd}</kbd>{/if}
	</div>
{/if}
