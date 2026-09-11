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

	/** Human-readable name for aria-label/tooltips — hex codes read terribly. */
	function colorName(hex: string): string {
		return COLOR_NAMES[hex.toLowerCase()] ?? hex;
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
