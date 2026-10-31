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
	import { isSafeCssColor } from '../constants';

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
	// `||`, not `??`: `''` is not a colour, and left as itself it became a
	// nameless fill-less swatch while the clear control said one was applied.
	// `isSafeCssColor` is a RENDER-time gate, not a second parse-time one: the
	// value is document content that reaches this component as an inline
	// `style="--sw: {c}"`, and the parse-time gate in `extensions.ts` only covers
	// documents that went through it. A `setJSON` on the internals seam, or a host
	// that owns the tiptap instance, can put arbitrary text in `current` — so an
	// unusable value degrades to "no colour" (which the clear control already
	// represents) instead of landing in a style attribute.
	const cur = $derived(current && isSafeCssColor(current) ? current.toLowerCase() || null : null);
	const none = $derived(cur === null);

	/**
	 * The swatches to RENDER: the palette, plus the current colour when the
	 * palette does not offer it.
	 *
	 * A RETIRED hex — one the palette no longer carries, or one a document
	 * brought with it — used to leave the radiogroup with NO checked radio at
	 * all: every swatch reported `aria-checked="false"` while a colour really
	 * was applied to the text, so a screen-reader user was told "not selected"
	 * about a selection that existed. The fallback the component used to carry
	 * — the first swatch taking the tab stop — fixed the KEYBOARD path and not
	 * the ANNOUNCEMENT, and it also put the "on" highlight on a swatch that was
	 * not the applied colour.
	 *
	 * So the applied colour is rendered as a swatch of its own. It is then the
	 * checked radio, the tab stop, and the one the group announces — and its
	 * name falls back to the hex, which is the same answer the component
	 * already gives a colour it has no name for.
	 */
	const swatches = $derived.by(() => {
		// Lowercased and de-duplicated, because the `{#each}` key is the VALUE: a
		// palette entry that differs from another only in case is one colour but
		// two keys (Svelte throws `each_key_duplicate`), and before that two radios
		// in one group reported as checked.
		const base = [...new Set(colors.map((c) => c.toLowerCase()))];
		if (cur === null) return base;
		return base.includes(cur) ? base : [...base, cur];
	});

	// One value for the clear button's name and its tip. A `{@const}` cannot
	// reach here (it must be an immediate child of a block, and the root is a
	// plain element), and the two attributes are identical: the same string
	// written twice is the shape that lets a rename leave one describing a
	// control that is not there. The swatch row above has the same pairing
	// and does it with `{@const}` inside its `{#each}`.
	const CLEAR_LABEL = 'None';
</script>

<!--
	Roving arrows/Home/End are NOT handled here, and that is CORRECT rather
	than merely delegated. This component only ever renders inside PalettePanel's
	PanelShell, whose keydown is the panel's own `panelKeys` — and
	`PANEL_ROVE_SELECTOR` already covers `.ed-sw` and `.ed-clear` alongside
	`.ed-item`. A local handler would run first and the event would still bubble,
	so every arrow press would move focus twice.

	The deferral is paired with `arrows="both"` on the `PanelShell` call, because
	`role="radiogroup"` on a `flex-wrap` row is horizontal by layout: under the
	`'vertical'` default ArrowLeft/ArrowRight were neither consumed nor acted on
	while Up/Down stepped sideways along the strip. Enter/Space activate natively.
-->
<!-- No `tabindex` on the radiogroup: nothing ever focuses the container
     (`focusPanelOnOpen` targets a child swatch, `panelKeys` roves `.ed-sw`/`.ed-clear`),
     and per ARIA a radiogroup's tab stop belongs to the checked radio, which
     each swatch already provides. -->
<div class="ed-pal" role="radiogroup" aria-label={groupLabel}>
	<!-- `role="none"`, which is what this element is FOR: a radiogroup owns
	     `radio` (or nested `radiogroup`) elements, and a plain wrapper between
	     the two stops that enumeration. No CSS change — the attribute has no box
	     of its own. See docs/details/editor-accessibility.md §"`role="none"`
	     exists for the wrapper between a group and its members". -->
	<div class="ed-pal-grid" role="none">
		{#each swatches as c (c)}
			<!-- `colorName` was evaluated twice per swatch per render (once for
			     `aria-label`, once for `data-tip`), so 14 swatches allocated 28
			     lowercased strings on every render of a panel that sits open behind
			     live caret movement. Computed once. -->
			{@const name = colorName(c)}
			{@const isChecked = cur === c.toLowerCase()}
			<button
				type="button"
				class="ed-sw"
				class:is-on={isChecked}
				style="--sw: {c};"
				role="radio"
				aria-checked={isChecked}
				tabindex={isChecked ? 0 : -1}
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
		class:is-on={none}
		role="radio"
		aria-checked={none}
		tabindex={none ? 0 : -1}
		aria-label={CLEAR_LABEL}
		data-tip={CLEAR_LABEL}
		onclick={() => pick(null)}
	>
		<Ban class="ed-ic" aria-hidden="true"></Ban>
		None
	</button>
</div>
