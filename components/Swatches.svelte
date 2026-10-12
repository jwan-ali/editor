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
		groupLabel
	}: {
		colors: readonly string[];
		current: string | null;
		pick: (hex: string | null) => void;
		/** Accessible name for the radiogroup. Required: it IS the group's
		 * name, and the sole caller builds it from the palette's own label —
		 * a generic default here would be what a screen reader announces. */
		groupLabel: string;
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

	// One value for the clear button's name and its tip. A `{@const}` cannot
	// reach here (it must be an immediate child of a block, and the root is a
	// plain element), and the two attributes are identical: the same string
	// written twice is the shape that lets a rename leave one describing a
	// control that is not there. The swatch row above has the same pairing
	// and does it with `{@const}` inside its `{#each}`.
	const CLEAR_LABEL = 'None';
</script>

<!--
	Roving arrows/Home/End are NOT handled here, and that is now CORRECT rather
	than merely delegated. This component only ever renders inside PalettePanel's
	PanelShell, whose keydown is the panel's own `panelKeys` — and
	`PANEL_ROVE_SELECTOR` already covers `.ed-sw` and `.ed-clear` alongside
	`.ed-item`. A local handler would run first and the event would still bubble,
	so every arrow press would move focus twice.

	True while leaving the axis to `PanelShell`'s default was wrong, though: this
	is a `role="radiogroup"` on a `flex-wrap` row, so it is horizontal by layout,
	and under the `'vertical'` default ArrowLeft/ArrowRight were neither consumed
	nor acted on while Up/Down stepped sideways along the strip. The deferral is
	now paired with `arrows="both"` on the `PanelShell` call, so the axis this
	comment defers is the axis the surface actually has.
	Enter/Space activate natively.
-->
<!-- No `tabindex` on the radiogroup: nothing ever focuses the container
     (`focusPanelOnOpen` targets a child swatch, `panelKeys` roves `.ed-sw`/`.ed-clear`),
     and per ARIA a radiogroup's tab stop belongs to the checked radio, which
     each swatch already provides. The old `tabindex="-1"` was unreachable. -->
<div class="ed-pal" role="radiogroup" aria-label={groupLabel}>
	<!-- `role="none"`, which is what this element is FOR. A radiogroup owns
	     `radio` (or nested `radiogroup`) elements, and this plain wrapper sat
	     between the two — browsers resolve it by descending, so the practical
	     impact was small, but it is the one ARIA-shape hole in the module and
	     the reason `a11y.test.ts` (which pins roles, names and tip pairings) does
	     not catch it: the roles themselves were all correct, only their NESTING
	     was not. No CSS change — the attribute has no box of its own. -->
	<div class="ed-pal-grid" role="none">
		{#each colors as c, idx (c)}
			<!-- `colorName` was evaluated twice per swatch per render (once for
			     `aria-label`, once for `data-tip`), so 14 swatches allocated 28
			     lowercased strings on every render of a panel that sits open behind
			     live caret movement. Computed once. -->
			{@const name = colorName(c)}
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
				aria-label={name}
				data-tip={name}
				onclick={() => pick(c)}
			></button>
		{/each}
	</div>
	<span class="ed-sep ed-sep--lg" aria-hidden="true"></span>
	<button
		type="button"
		class="ed-clear"
		class:is-on={current === null}
		role="radio"
		aria-checked={current === null}
		tabindex={current === null ? 0 : -1}
		aria-label={CLEAR_LABEL}
		data-tip={CLEAR_LABEL}
		onclick={() => pick(null)}
	>
		<Ban class="ed-ic" aria-hidden="true"></Ban>
		None
	</button>
</div>
