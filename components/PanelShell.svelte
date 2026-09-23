<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { PanelState } from '../state/panel.svelte';

	// Shared floating-panel chrome: one home for the `ed-panel` wrapper
	// across MenuPanel / PalettePanel / TableGrid / the toolbar link form
	// (`use:panel` positioning + keydown + role/label/tabindex). Content
	// renders via the children snippet so each panel keeps its own semantics.
	let {
		panel,
		role = 'dialog',
		label,
		extraClass = '',
		onkeydown,
		element = $bindable<HTMLDivElement | null>(null),
		children
	}: {
		panel: PanelState;
		role?: 'dialog' | 'menu';
		label: string;
		extraClass?: string;
		/** Keydown contract — defaults to the shared panel keys (TableGrid
		 * passes its grid math instead). */
		onkeydown?: (e: KeyboardEvent) => void;
		/** Two-way element binding so owners needing the node (focus,
		 * grid state) keep it without a second wrapper. */
		element?: HTMLDivElement | null;
		children: Snippet;
	} = $props();
</script>

<div
	bind:this={element}
	class="ed-panel {extraClass}"
	{role}
	aria-label={label}
	tabindex="-1"
	use:panel.panelAction
	onkeydown={onkeydown ?? panel.panelKeys}
>
	{@render children()}
</div>
