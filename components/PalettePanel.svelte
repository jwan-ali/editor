<script lang="ts">
	import type { PanelState } from '../state/panel.svelte';
	import PanelShell from './PanelShell.svelte';
	import Swatches from './Swatches.svelte';
	import { focusPanelOnOpen } from '../panel-focus';

	let {
		panel,
		label,
		colors,
		current,
		pick
	}: {
		panel: PanelState;
		label: string;
		colors: readonly string[];
		current: string | null;
		pick: (hex: string | null) => void;
	} = $props();

	let rootEl: HTMLDivElement | null = $state(null);
	// Focus the checked swatch on a KEYBOARD open so keyboard users can arrow
	// immediately (roving arrows in Swatches take it from there). Shared
	// conditional contract via focusPanelOnOpen — a mouse open keeps focus on
	// the trigger — and it falls back to the first tabbable swatch for retired
	// hexes (Swatches guarantees one).
	$effect(() => {
		// Track the palette identity: the panel element persists while the
		// slot swaps color ↔ highlight, and the focus must follow.
		void label;
		if (!rootEl) return;
		const checked = rootEl.querySelector('[aria-checked="true"]');
		const selector = checked
			? '[aria-checked="true"]'
			: '.ed-sw[tabindex="0"], .ed-clear[tabindex="0"]';
		focusPanelOnOpen(rootEl, panel.openTriggerEl, selector);
	});
</script>

<PanelShell {panel} role="dialog" {label} extraClass="ed-panel--pal" bind:element={rootEl}>
	<Swatches {colors} {current} {pick} groupLabel="{label} options" />
</PanelShell>
