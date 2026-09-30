<script lang="ts">
	import type { TooltipState } from '../state/tooltip.svelte';
	let { tooltip }: { tooltip: TooltipState } = $props();

	let tipEl: HTMLDivElement | null = $state(null);
	// Post-render re-clamp: the state's pre-render width is an estimate —
	// correct the center from the measured pill once it mounts. The state's
	// 0.5px guard makes the second run a no-op, so this settles in one frame.
	//
	// `tipKey` is the "which tip" identity, primitive so it compares by value:
	// a reposition rewrites `tooltip.tip` with a new `x` for the SAME tip, and
	// that must not read as "a different tip".
	const tipKey = $derived(
		tooltip.tip ? `${tooltip.tip.label}\u0000${tooltip.tip.kbd ?? ''}` : null
	);
	$effect(() => {
		// Depend on the key alone. `tooltip.tip` is replaced with a fresh
		// object on every clamp correction, so reading it here would add a
		// second, object-identity dependency the effect does not actually mean
		// — the dependency list should say "a different tip", not "the tip
		// object moved". The `{#if tooltip.tip}` below already unmounts
		// `tipEl` when there is nothing to clamp, so `el` alone is the guard.
		void tipKey;
		const el = tipEl;
		if (el) tooltip.reclampTip(el.offsetWidth);
	});
</script>

{#if tooltip.tip}
	<div
		bind:this={tipEl}
		id={tooltip.tipId}
		class="ed-tip"
		class:is-below={tooltip.tip.below}
		role="tooltip"
		style="left: {tooltip.tip.x}px; top: {tooltip.tip.y}px;"
	>
		{tooltip.tip.label}{#if tooltip.tip.kbd}<kbd class="ed-tip-kbd">{tooltip.tip.kbd}</kbd>{/if}
	</div>
{/if}
