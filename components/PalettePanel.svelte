<script lang="ts">
	import type { PanelState } from '../state/panel.svelte';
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
	// Focus the checked swatch on open so keyboard users can arrow
	// immediately (roving arrows in Swatches take it from there). Shared
	// conditional contract via focusPanelOnOpen — falls back to the first
	// tabbable swatch for retired hexes (Swatches guarantees one).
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

<div
	bind:this={rootEl}
	class="ed-panel ed-panel--pal"
	role="dialog"
	aria-label={label}
	tabindex="-1"
	use:panel.panelAction
	onkeydown={panel.panelKeys}
>
	<Swatches {colors} {current} {pick} groupLabel="{label} options" />
</div>
