<script lang="ts">
	import {
		PALETTE_PANEL_FOCUS_SELECTOR,
		panelFocusKey,
		type PanelState
	} from '../state/panel.svelte';
	import PanelShell from './PanelShell.svelte';
	import Swatches from './Swatches.svelte';

	let {
		panel,
		label,
		groupLabel,
		colors,
		current,
		pick
	}: {
		panel: PanelState;
		label: string;
		/** The swatch menu's accessible name, WHOLE — `labels.paletteGroup`'s resolved
		 * value. Required: a default here would keep the first palette's name across the
		 * `ctxColor` ↔ `ctxHighlight` swap on ONE instance (`focusKey`), and a second
		 * fallback skipped the host's own override. */
		groupLabel: string;
		colors: readonly string[];
		current: string | null;
		pick: (hex: string | null) => void;
	} = $props();

	// The checked swatch, else the roving tab stop `Swatches` guarantees — one
	// policy, owned beside `PANEL_CHECKED_SELECTOR` (docs/details/editor-focus.md).
	const FOCUS_SELECTOR = PALETTE_PANEL_FOCUS_SELECTOR;
</script>

<!-- `arrows="both"`: a `flex-wrap` ROW of menuitemradios, so the roving
     axis is horizontal and must be navigable on BOTH axes — the vertical default
     left Left/Right inert while Up/Down stepped sideways along the strip. See
     `PanelShell`'s `arrows`.
     `focusKey` is the panel identity, and here it is load-bearing rather than
     insurance: `ctxColor` ↔ `ctxHighlight` swap in place on the SAME slot, so
     the element persists across the swap and the focus has to be re-driven. This
     component is the reason `focusKey` is a prop at all. -->
<PanelShell
	{panel}
	role="dialog"
	{label}
	extraClass="ed-panel--pal"
	arrows="both"
	focusSelector={FOCUS_SELECTOR}
	focusKey={panelFocusKey(panel.openMenu, label)}
>
	<Swatches {colors} {current} {pick} {groupLabel} />
</PanelShell>
