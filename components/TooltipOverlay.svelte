<script lang="ts">
	import type { TooltipState } from '../state/tooltip.svelte';
	let { tooltip }: { tooltip: TooltipState } = $props();
</script>

{#if tooltip.tip}
	<div
		id={tooltip.tipId}
		class="ed-tip"
		class:below={tooltip.tip.below}
		role="tooltip"
		style="left: {tooltip.tip.x}px; top: {tooltip.tip.y}px;"
	>
		{tooltip.tip.label}{#if tooltip.tip.kbd}<kbd class="ed-tip-kbd">{tooltip.tip.kbd}</kbd>{/if}
	</div>
{/if}
