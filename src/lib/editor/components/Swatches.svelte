<script module lang="ts">
	import { COLOR_NAMES } from '../constants';

	// The names of the palette's colours. A Map, so that `constructor` finds nothing.
	const NAMED: ReadonlyMap<string, string> = new Map(Object.entries(COLOR_NAMES));
</script>

<script lang="ts">
	import { Ban } from '@lucide/svelte';
	import {
		isSafeCssColor,
		SWATCH_CLEAR_LABEL as CLEAR_LABEL
	} from '../constants';
	import { useLabels } from '../labels-context';
	import type { ColorLabelId } from '../types';
	const { labels, messages } = useLabels();
	const clearLabel = $derived(labels()?.colors?.none || CLEAR_LABEL);
	/** "Light red" is `labels.colors.lightRed`. */
	const colorId = (name: string) =>
		name.toLowerCase().replace(/ (\w)/, (_, letter: string) => letter.toUpperCase()) as ColorLabelId;

	let {
		colors,
		current,
		pick,
		groupLabel
	}: {
		colors: readonly string[];
		current: string | null;
		pick: (hex: string | null) => void;
		/** The group's name for a screen reader. */
		groupLabel: string;
	} = $props();

	/** Human-readable name for aria-label/tooltips — hex codes read terribly. */
	function colorName(hex: string): string {
		// A sentence containing the hex, not the bare hex: this is announced.
		const name = NAMED.get(hex.toLowerCase());
		if (!name) return messages.customColor(hex);
		return labels()?.colors?.[colorId(name)] || name;
	}

	/**
	 * Trimmed, checked and in lower case, or `null` for no usable colour. It goes into a `style`,
	 * and a host's own action can set any text.
	 */
	function normalizeColor(value: string | null | undefined): string | null {
		const color = (value ?? '').trim().toLowerCase();
		return isSafeCssColor(color) ? color : null;
	}
	const cur = $derived(normalizeColor(current));
	const none = $derived(cur === null);

	/** The palette as rows. `value` keeps the caller's spelling for `pick`. */
	const paletteSwatches = $derived.by(() => {
		// Scratch.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const seen = new Set<string>();
		const rows: { value: string; hex: string; name: string }[] = [];
		for (const value of colors) {
			// The same normalization `current` gets: case/padding cannot produce a
			// second swatch or a duplicate `{#each}` key, and every entry is gated.
			const hex = normalizeColor(value);
			if (hex === null) continue;
			if (seen.has(hex)) continue;
			seen.add(hex);
			rows.push({ value, hex, name: colorName(hex) });
		}
		return rows;
	});

	/**
	 * The current colour when the palette lacks it: shown as one more swatch, so that something is
	 * marked.
	 */
	const retired = $derived(
		cur !== null && !paletteSwatches.some((row) => row.hex === cur)
			? { value: cur, hex: cur, name: colorName(cur) }
			: null
	);

	// The clear button's name and its tip.
</script>

<!-- No keys here: `panelKeys` of the panel around it moves among the swatches, and a second handler
     would move twice. `arrows="both"`, because the row wraps. -->
<!-- A `menu` and no radio group, because a pick closes the panel. -->
<!-- No `tabindex`: a menu's tab stop is one of its items. -->
<div class="ed-pal" role="menu" aria-label={groupLabel}>
	<!-- `role="none"`, so that the wrapper does not come between the menu and its items. See
	     docs/details/editor-accessibility.md §"`role="none"` exists for the wrapper between a group
	     and its members". -->
	<div class="ed-pal-grid" role="none">
		{#snippet swatch(row: { value: string; hex: string; name: string }, checked: boolean)}
			<button
				type="button"
				class={['ed-sw', checked && 'is-on']}
				style="--sw: {row.hex};"
				role="menuitemradio"
				aria-checked={checked}
				tabindex={checked ? 0 : -1}
				aria-label={row.name}
				data-tip={row.name}
				onclick={() => pick(row.value)}
			></button>
		{/snippet}
		{#each paletteSwatches as row (row.hex)}
			{@render swatch(row, row.hex === cur)}
		{/each}
		{#if retired}
			{@render swatch(retired, true)}
		{/if}
	</div>
	<span class="ed-sep ed-sep--lg" aria-hidden="true"></span>
	<button
		type="button"
		class={['ed-clear', none && 'is-on']}
		role="menuitemradio"
		aria-checked={none}
		tabindex={none ? 0 : -1}
		aria-label={clearLabel}
		data-tip={clearLabel}
		onclick={() => pick(null)}
	>
		<Ban class="ed-ic" aria-hidden="true"></Ban>
		{clearLabel}
	</button>
</div>
