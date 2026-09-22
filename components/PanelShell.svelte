<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { PanelState } from '../state/panel.svelte';

	// Shared floating-panel chrome: one home for the `ed-panel` wrapper
	// triplicated across MenuPanel / PalettePanel / TableGrid / the toolbar
	// link form in Editor.svelte (`use:panel` positioning + panelKeys +
	// role/label/tabindex). Content renders via the children snippet so each
	// panel keeps its own semantics.
	let {
		panel,
		role = 'dialog',
		label,
		extraClass = '',
		children
	}: {
		panel: PanelState;
		role?: 'dialog' | 'menu';
		label: string;
		extraClass?: string;
		children: Snippet;
	} = $props();

	let rootEl: HTMLDivElement | null = $state(null);

	export function getRootEl(): HTMLDivElement | null {
		return rootEl;
	}
</script>

<div
	bind:this={rootEl}
	class="ed-panel {extraClass}"
	{role}
	aria-label={label}
	tabindex="-1"
	use:panel.panelAction
	onkeydown={panel.panelKeys}
>
	{@render children()}
</div>
