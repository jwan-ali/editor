<script lang="ts">
	import { Ban } from '@lucide/svelte';
	import { COLOR_NAMES } from '../constants';

	let {
		colors,
		current,
		pick
	}: {
		colors: readonly string[];
		current: string | null;
		pick: (hex: string | null) => void;
	} = $props();

	// COLOR_NAMES is exhaustive over the palette hexes (a missing name is a
	// compile error there); documents can still reference retired hexes, so the
	// lookup runs through a widened string-keyed view and falls back to the hex.
	const NAMED: Readonly<Record<string, string>> = COLOR_NAMES;

	/** Human-readable name for aria-label/tooltips — hex codes read terribly. */
	function colorName(hex: string): string {
		return NAMED[hex.toLowerCase()] ?? hex;
	}
</script>

<div class="ed-pal">
	<div class="ed-pal-grid">
		{#each colors as c (c)}
			<button
				type="button"
				class="ed-sw"
				class:is-on={current === c}
				style="background-color: {c};"
				aria-label={colorName(c)}
				aria-pressed={current === c}
				data-tip={colorName(c)}
				onclick={() => pick(c)}
			></button>
		{/each}
	</div>
	<span class="ed-vsep" aria-hidden="true"></span>
	<button type="button" class="ed-clear" onclick={() => pick(null)}>
		<Ban class="ed-ic"></Ban>
		None
	</button>
</div>
