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
		/**
		 * The swatch menu's whole accessible name, `labels.paletteGroup`'s resolved value. Required:
		 * `ctxColor` and `ctxHighlight` swap on ONE instance, so a default here would keep the first
		 * palette's name.
		 */
		groupLabel: string;
		colors: readonly string[];
		current: string | null;
		pick: (hex: string | null) => void;
	} = $props();
</script>

<!-- `arrows="both"`: a wrapping row of radios has to be navigable on both axes. `focusKey` is
     load-bearing: `ctxColor` and `ctxHighlight` swap in place on the same slot, so the element
     persists and the focus has to be driven again. -->
<PanelShell
	{panel}
	role="dialog"
	{label}
	extraClass="ed-panel--pal"
	arrows="both"
	focusSelector={PALETTE_PANEL_FOCUS_SELECTOR}
	focusKey={panelFocusKey(panel.openMenu, label)}
>
	<Swatches {colors} {current} {pick} {groupLabel} />
</PanelShell>
