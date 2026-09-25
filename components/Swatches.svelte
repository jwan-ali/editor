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
	import { roveFocus } from '../roving';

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
	// Retired hex (current not in the palette, non-null) would leave every
	// radio tabindex=-1 with no tab stop — fall back to the first swatch so
	// keyboard users can still enter the radiogroup.
	const curInList = $derived(cur !== null && colors.some((c) => c.toLowerCase() === cur));

	// Roving radiogroup: arrows move among the swatches (the roving tabindex
	// alone leaves keyboard users stuck after tabbing in). Home/End jump;
	// Enter/Space activate natively.
	function swatchKeys(e: KeyboardEvent) {
		if (
			e.key !== 'ArrowRight' &&
			e.key !== 'ArrowLeft' &&
			e.key !== 'ArrowDown' &&
			e.key !== 'ArrowUp' &&
			e.key !== 'Home' &&
			e.key !== 'End'
		) {
			return;
		}
		if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
		const root = e.currentTarget as HTMLElement | null;
		if (!root) return;
		e.preventDefault();
		if (e.key === 'Home' || e.key === 'End') {
			const items = [...root.querySelectorAll<HTMLElement>('.ed-sw, .ed-clear')];
			if (!items.length) return;
			items[e.key === 'Home' ? 0 : items.length - 1]?.focus();
			return;
		}
		const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
		roveFocus(root, '.ed-sw, .ed-clear', document.activeElement, dir as 1 | -1);
	}
</script>

<div class="ed-pal" role="radiogroup" aria-label={groupLabel} tabindex="-1" onkeydown={swatchKeys}>
	<div class="ed-pal-grid">
		{#each colors as c, idx (c)}
			{@const isChecked = cur === c.toLowerCase()}
			{@const isFallback = cur !== null && !curInList && idx === 0}
			<button
				type="button"
				class="ed-sw"
				class:is-on={isChecked}
				style="--sw: {c};"
				role="radio"
				aria-checked={isChecked}
				tabindex={isChecked || isFallback ? 0 : -1}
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
		aria-checked={current === null}
		tabindex={current === null ? 0 : -1}
		aria-label="None"
		data-tip="None"
		onclick={() => pick(null)}
	>
		<Ban class="ed-ic" aria-hidden="true"></Ban>
		None
	</button>
</div>
