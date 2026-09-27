<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { PanelState } from '../state/panel.svelte';
	import { createFormIds } from '../state/form-ids.svelte';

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

	// Instance-scoped id, so the opening trigger can point `aria-controls` at
	// this panel. Hydration-safe: null until mount, so the attribute is simply
	// omitted on the server and the first client render. Two editors on one page
	// cannot collide.
	const ids = createFormIds('ed-panel');

	// `aria-expanded` on the trigger says it owns a popup; `aria-controls` is
	// what NAMES it, and it has to be written from here — this is the only place
	// that holds both the panel's id and the trigger that opened it, so all the
	// trigger families (toolbar dropdowns, the bubble's ctx palettes, the table
	// grid's) get the pair from one implementation.
	//
	// An effect, not a read at mount: `createFormIds` allocates in `onMount`, so
	// the id does not exist yet when the element first renders — reading it in
	// `panelAction` silently wired nothing. The ownership check on teardown
	// matters because the effect re-runs when the slot swaps to a different
	// trigger, and the previous one must not keep a stale token.
	$effect(() => {
		const trigger = panel.openTriggerEl;
		const id = ids.uid;
		if (!trigger || !id) return;
		trigger.setAttribute('aria-controls', id);
		return () => {
			if (trigger.getAttribute('aria-controls') === id) {
				trigger.removeAttribute('aria-controls');
			}
		};
	});
</script>

<div
	bind:this={element}
	class="ed-panel {extraClass}"
	{role}
	aria-label={label}
	id={ids.uid ?? undefined}
	tabindex="-1"
	use:panel.panelAction
	onkeydown={onkeydown ?? panel.panelKeys}
>
	{@render children()}
</div>
