<script module lang="ts">
	import { COLOR_NAMES } from '../constants';

	// COLOR_NAMES is exhaustive over the palette hexes (a missing name is a
	// compile error there); documents can still reference retired hexes, so the
	// lookup runs through a widened string-keyed view and falls back to the hex.
	// Invariant — module scope: one instance per app, not per component.
	const NAMED: Readonly<Record<string, string>> = COLOR_NAMES;
</script>

<script lang="ts">
	import { Ban } from '@lucide/svelte';

	let {
		colors,
		current,
		pick,
		groupLabel = 'Colors'
	}: {
		colors: readonly string[];
		current: string | null;
		pick: (hex: string | null) => void;
		groupLabel?: string;
	} = $props();

	/** Human-readable name for aria-label/tooltips — hex codes read terribly. */
	function colorName(hex: string): string {
		return NAMED[hex.toLowerCase()] ?? hex;
	}

	// Stored colors can arrive in any case (pasted HTML, older documents);
	// the palette hexes are lowercase, so compare lowered like colorName does.
	const cur = $derived(current?.toLowerCase() ?? null);
</script>

<div class="ed-pal" role="radiogroup" aria-label={groupLabel}>
	<div class="ed-pal-grid">
		{#each colors as c (c)}
			<button
				type="button"
				class="ed-sw"
				class:is-on={cur === c}
				style="--sw: {c};"
				role="radio"
				aria-checked={cur === c}
				tabindex={cur === c ? 0 : -1}
				aria-label={colorName(c)}
				data-tip={colorName(c)}
				onclick={() => pick(c)}
			></button>
		{/each}
	</div>
	<span class="ed-vsep" aria-hidden="true"></span>
	<button
		type="button"
		class="ed-clear"
		role="radio"
		aria-checked={current == null}
		tabindex={current == null ? 0 : -1}
		aria-label="No color"
		data-tip="None"
		onclick={() => pick(null)}
	>
		<Ban class="ed-ic"></Ban>
		None
	</button>
</div>
