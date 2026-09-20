<script lang="ts">
	import type { PanelState } from '../state/panel.svelte';
	import Swatches from './Swatches.svelte';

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

	let rootEl: HTMLDivElement | null = null;
	// Focus the checked swatch on open so keyboard users can arrow
	// immediately (roving arrows in Swatches take it from there). Same
	// conditional contract as MenuPanel/TableGrid: only when focus is
	// already inside the panel or the opener was keyboard-driven — a mouse
	// open keeps focus on the trigger instead of yanking it.
	$effect(() => {
		if (!rootEl) return;
		// Track the palette identity: the panel element persists while the
		// slot swaps color ↔ highlight, and the focus must follow.
		void label;
		const checked = rootEl.querySelector<HTMLButtonElement>('[aria-checked="true"]');
		if (!checked) return;
		if (rootEl.contains(document.activeElement)) {
			checked.focus();
			return;
		}
		const trigger = panel.openTriggerEl;
		try {
			if (trigger && trigger === document.activeElement && trigger.matches(':focus-visible')) {
				checked.focus();
			}
		} catch {
			// matches() can throw in jsdom — mouse-open path keeps focus.
		}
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
