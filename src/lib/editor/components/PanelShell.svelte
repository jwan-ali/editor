<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { panelIsDialog, type PanelState } from '../state/panel.svelte';
	import { fadeOnClose } from '../fade-on-close';
	import { asNode, isContainingShadowHost, setAriaControls } from '../menu-dom';
	import { focusPanelOnOpen } from '../panel-focus';
	import { track } from '../state/track';

	// The frame of every toolbar panel: its place, role, name, keys and focus.
	let {
		panel,
		role = 'dialog',
		label,
		extraClass = '',
		arrows = 'vertical',
		onkeydown,
		focusSelector,
		focusKey,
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
		/**
		 * The arrows its keys use: `both` for a palette, whose swatches wrap. Not read when
		 * `onkeydown` is given.
		 */
		arrows?: 'vertical' | 'both' | 'horizontal';
		/**
		 * What gets the focus on open, from the keyboard only. Without it nothing does. The find
		 * bar takes its field on every open, from its own store.
		 */
		focusSelector?: string;
		/** Focus again when this changes: a swap can keep the element. */
		focusKey?: unknown;
		/** Two-way element binding so owners needing the node (focus,
		 * grid state) keep it without a second wrapper. */
		element?: HTMLDivElement | null;
		children: Snippet;
	} = $props();

	const uid = $props.id();
	const id = `ed-panel-${uid}`;

	// Point the trigger's `aria-controls` at this panel. The release is the effect's cleanup.
	$effect(() => {
		const release = setAriaControls(panel.openTriggerEl, id);
		return release;
	});

	$effect(() => {
		if (!focusSelector) return;
		track(focusKey);
		const el = element;
		if (!el) return;
		// `untrack`: `focusPanelOnOpen` reads `panel.openTriggerEl`, a read inside
		// an effect is a dependency, and `element` + `focusKey` are what re-run it.
		untrack(() => focusPanelOnOpen(el, panel.openTriggerEl, focusSelector));
	});
	function panelKeys(e: KeyboardEvent) {
		panel.panelKeys(e, arrows);
	}

	/**
	 * A DIALOG closes when the focus leaves it, or Tab would walk the page behind it. `null` is no
	 * leaving: the window lost its focus, or the padding was pressed. Only while THIS panel holds
	 * the slot, because a displaced one reports late.
	 */
	function onFocusOut(e: FocusEvent) {
		const owner = panel.openMenu;
		if (!owner || !element || !panelIsDialog(owner)) return;
		if (panel.openPanelEl !== element) return;
		const next = asNode(e.relatedTarget);
		if (!next || element.contains(next) || isContainingShadowHost(next, element)) return;
		panel.closeIfMenu(owner);
	}
</script>

<div
	bind:this={element}
	class={['ed-panel ui-raised-fields', extraClass]}
	{role}
	aria-label={label}
	{id}
	tabindex="-1"
	{@attach panel.panelAttachment}
	{@attach fadeOnClose}
	onkeydown={onkeydown ?? panelKeys}
	onfocusout={onFocusOut}
>
	{@render children()}
</div>
