<script lang="ts">
	import { PANEL_CHECKED_SELECTOR, panelFocusKey, type PanelState } from '../state/panel.svelte';
	import { paletteGroupLabel } from '../constants';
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
		/** The swatch menu's accessible name, WHOLE (`labels.paletteGroup`'s
		 * resolved value). Optional, for a caller that mounts this panel on its
		 * own; defaulted at the use site rather than as a prop default because
		 * `ctxColor` ↔ `ctxHighlight` swap in place on ONE mounted instance (see
		 * `focusKey` below), and a default would keep the first palette's name. */
		groupLabel?: string;
		colors: readonly string[];
		current: string | null;
		pick: (hex: string | null) => void;
	} = $props();

	/**
	 * Where the current swatch is, as ONE selector for both halves.
	 *
	 * A runtime `querySelector` for `'[aria-checked="true"]'` followed by a
	 * conditional fallback is the same question `MenuPanel` answered by CLASS
	 * (`.ed-item.is-on`), in a pair whose comments both called the behaviour "the
	 * same contract". Two answers, and the divergence was invisible because both
	 * happened to work.
	 *
	 * A selector LIST settles it: the checked swatch is found by the attribute
	 * `Swatches` already writes (so it is the same value the roving tab stop
	 * moves to), and if the current hex is one `Swatches` no longer offers —
	 * a retired colour — there is no checked swatch and the list falls through
	 * to the roving tab stop it guarantees. `Swatches` is the component that
	 * owns that guarantee, which is why the fallback names its classes rather
	 * than counting rows.
	 */
	const FOCUS_SELECTOR = `${PANEL_CHECKED_SELECTOR}, .ed-sw[tabindex="0"], .ed-clear[tabindex="0"]`;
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
	<Swatches {colors} {current} {pick} groupLabel={groupLabel ?? paletteGroupLabel(label)} />
</PanelShell>
