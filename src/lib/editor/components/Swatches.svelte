<script module lang="ts">
	import { COLOR_NAMES } from '../constants';

	// COLOR_NAMES is exhaustive over the palette hexes; documents can still hold
	// retired ones, so the lookup is a widened string-keyed view and falls back to
	// a NAME. A Map, not the record: `constructor` must not answer from
	// `Object.prototype`. Module scope — one instance per app, not per component.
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
	const clearLabel = $derived(labels()?.colors?.none ?? CLEAR_LABEL);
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
		/** Accessible name for the swatch menu. Required: it IS the menu's
		 * name, and the sole caller builds it from the palette's own label —
		 * a generic default here would be what a screen reader announces. */
		groupLabel: string;
	} = $props();

	/** Human-readable name for aria-label/tooltips — hex codes read terribly. */
	function colorName(hex: string): string {
		// A sentence containing the hex, not the bare hex: this is announced.
		const name = NAMED.get(hex.toLowerCase());
		if (!name) return messages.customColor(hex);
		return labels()?.colors?.[colorId(name)] ?? name;
	}

	// Stored colors can arrive in any case (pasted HTML, older documents) and
	// padded (a host palette typed by hand); the palette hexes are lowercase, so
	// compare lowered like colorName does. `isSafeCssColor` is a RENDER-time
	// gate, not a second parse-time one: the
	// value is document content that reaches this component as an inline
	// `style="--sw: {c}"`, and the parse-time gate in `extensions.ts` only covers
	// documents that went through it. A `setValue` on the internals seam, or a host
	// that owns the tiptap instance, can put arbitrary text in `current` — so an
	// unusable value degrades to "no colour" (which the clear control already
	// represents) instead of landing in a style attribute.
	/**
	 * Trim, gate, lowercase — ONE normalization. The gate trims its own copy, so an
	 * untrimmed `" red "` passed it and then reached both the `style` and the
	 * `{#each}` key, making a second swatch beside `red`. `null` (not `''`) keeps
	 * "no colour" the clear control's answer.
	 */
	function normalizeColor(value: string | null | undefined): string | null {
		const color = (value ?? '').trim().toLowerCase();
		return isSafeCssColor(color) ? color : null;
	}
	const cur = $derived(normalizeColor(current));
	const none = $derived(cur === null);

	/**
	 * The swatches to RENDER, one row per colour: the palette, plus the applied
	 * colour when the palette does not offer it.
	 *
	 * The `{ value, hex, name }` row is built HERE rather than in the template
	 * because the palette is static and the row used to lowercase and look up its
	 * name on every render. `value` keeps the caller's spelling for `pick`, so a
	 * palette supplied in upper case round-trips unchanged, and every entry goes
	 * through `normalizeColor` because it reaches an inline `style="--sw: …"`.
	 *
	 * `checked` stays OUT of the row: it is the only field that depends on `cur`.
	 */
	const paletteSwatches = $derived.by(() => {
		// Function-local scratch built and discarded inside one evaluation, read by
		// no template, `$derived` or effect — a `SvelteSet` would build a source per
		// key for nothing (same call as `ContextBubble`'s merged-row dedupe).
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

	/** The applied colour when the palette does not carry it, else `null` — the
	 * retired hex that would otherwise leave NO checked row, rendered after the
	 * palette as the checked radio and tab stop. */
	const retired = $derived(
		cur !== null && !paletteSwatches.some((row) => row.hex === cur)
			? { value: cur, hex: cur, name: colorName(cur) }
			: null
	);

	// One value for the clear button's name and its tip: a `{@const}` cannot
	// reach here (the root is a plain element), and the two attributes are
	// identical — the same string written twice is the shape that lets a rename
	// leave one describing a control that is not there. The swatch row above
	// does the same, inside its snippet.
	// The STRING lives in `constants.ts` with the module's other user-facing
	// text (imported under this local name so the markup keeps one identifier).
</script>

<!--
	Roving arrows/Home/End are NOT handled here, and that is CORRECT rather
	than merely delegated. This component only ever renders inside PalettePanel's
	PanelShell, whose keydown is the panel's own `panelKeys` — and
	`PANEL_ROVE_SELECTOR` already covers `.ed-sw` and `.ed-clear` alongside
	`.ed-item`. A local handler would run first and the event would still bubble,
	so every arrow press would move focus twice.

	The deferral is paired with `arrows="both"` on the `PanelShell` call, because
	`role="menu"` on a `flex-wrap` row is horizontal by layout: under the
	`'vertical'` default ArrowLeft/ArrowRight were neither consumed nor acted on
	while Up/Down stepped sideways along the strip. Enter/Space activate natively.
-->
<!-- `role="menu"` with `menuitemradio` rows, not `radiogroup`/`radio`: a pick
     CLOSES the panel — the `menu` model `MenuPanel` uses — while a radio group
     promises a selection that persists. `aria-checked` and the roving stop hold. -->
<!-- No `tabindex` on the menu: nothing ever focuses the container
     (`focusPanelOnOpen` targets a child swatch, `panelKeys` roves `.ed-sw`/`.ed-clear`),
     and per ARIA a menu's tab stop belongs to a member row, which each swatch
     already provides. -->
<div class="ed-pal" role="menu" aria-label={groupLabel}>
	<!-- `role="none"`, which is what this element is FOR: a menu owns
	     `menuitem*` elements, and a plain wrapper between the two stops that
	     enumeration. No CSS change — the attribute has no box of its own. See
	     docs/details/editor-accessibility.md §"`role="none"` exists for the
	     wrapper between a group and its members". -->
	<div class="ed-pal-grid" role="none">
		{#snippet swatch(row: { value: string; hex: string; name: string }, checked: boolean)}
			<button
				type="button"
				class="ed-sw"
				class:is-on={checked}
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
		class="ed-clear"
		class:is-on={none}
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
