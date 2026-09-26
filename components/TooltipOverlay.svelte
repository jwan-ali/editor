<script lang="ts">
	import type { TooltipState } from '../state/tooltip.svelte';
	let { tooltip }: { tooltip: TooltipState } = $props();

	let tipEl: HTMLDivElement | null = $state(null);
	// Post-render re-clamp: the state's pre-render width is an estimate —
	// correct the center from the measured pill once it mounts. The state's
	// 0.5px guard makes the second run a no-op, so this settles in one frame.
	//
	// The dependency is a primitive KEY, not `tooltip.tip`. Reading the object
	// re-triggered this effect on every clamp (reclampTip replaces the
	// reference with a new `x`), so each clamp re-ran `offsetWidth` — a
	// forced layout inside the clamp loop.
	const tipKey = $derived(
		tooltip.tip ? `${tooltip.tip.label}\u0000${tooltip.tip.kbd ?? ''}` : null
	);
	$effect(() => {
		void tipKey;
		const el = tipEl;
		if (el && tooltip.tip) tooltip.reclampTip(el.offsetWidth);
	});
</script>

{#if tooltip.tip}
	<div
		bind:this={tipEl}
		id={tooltip.tipId}
		class="ed-tip"
		class:below={tooltip.tip.below}
		role="tooltip"
		style="left: {tooltip.tip.x}px; top: {tooltip.tip.y}px;"
	>
		{tooltip.tip.label}{#if tooltip.tip.kbd}<kbd class="ed-tip-kbd">{tooltip.tip.kbd}</kbd>{/if}
	</div>
{/if}
