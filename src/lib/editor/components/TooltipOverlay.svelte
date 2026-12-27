<script lang="ts">
	import type { TooltipState } from '../state/tooltip.svelte';
	import { track } from '../state/track';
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
		//
		// `reclampTip` READS `tip` (and writes it), and it is called
		// synchronously from this body — so left to itself it would put `tip`
		// on this same dependency list. The store `untrack`s its own body, so
		// `tip` is not a dependency. That is load-bearing for the SAME-tip
		// re-show path (`showTipFor` replacing `tip` for an unchanged `tipKey`),
		// which would otherwise re-measure; it is NOT what keeps this effect
		// from re-running on its own correcting write, because Svelte 5 skips
		// that anyway. Do not "simplify" the `untrack` away at either end: the
		// store owns the decision, and `TooltipOverlay`'s own `untrack` would
		// not cover a second caller.
		//
		// The list is therefore `{ tipKey, tipEl }` — and `tipEl` is not spare.
		// It is the `$state` behind `bind:this`, so this effect runs again when
		// the pill MOUNTS, which is the re-clamp this file exists for, and when
		// it unmounts (`el` is null, and the `if` is the guard). Reading only
		// the key would leave the first paint on the estimate.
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
		class="ed-tip"
		class:is-below={tooltip.tip.below}
		role="tooltip"
		onmousedown={(e) => e.preventDefault()}
		style:left={`${tooltip.tip.x}px`}
		style:top={`${tooltip.tip.y}px`}
	>
		{tooltip.tip.label}{#if tooltip.tip.kbd}<kbd class="ed-tip-kbd">{tooltip.tip.kbd}</kbd>{/if}
	</div>
{/if}
