<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { panelIsDialog, type PanelState } from '../state/panel.svelte';
	import { createFormIds } from '../state/form-ids.svelte';
	import { asNode, isContainingShadowHost, setAriaControls } from '../menu-dom';
	import { focusPanelOnOpen } from '../panel-focus';
	import { track } from '../state/track';

	// Shared floating-panel chrome: one home for the `ed-panel` wrapper
	// across MenuPanel / PalettePanel / TableGrid / the toolbar link form
	// (`use:panel` positioning + keydown + role/label/tabindex). Content
	// renders via the children snippet so each panel keeps its own semantics.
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
		 * The arrow axis the shared panel keys consume. `'vertical'` (default) for
		 * a list-shaped panel; `'both'` for a two-dimensional one.
		 *
		 * A prop, not a constant, because the axis is a property of THIS surface's
		 * content: the swatch palettes are a `flex-wrap` row with `role="menu"`, so
		 * the vertical default left Left/Right unconsumed while Up/Down stepped
		 * sideways — the inverse of ARIA's spatial mapping. Only read when
		 * `onkeydown` is omitted.
		 */
		arrows?: 'vertical' | 'both' | 'horizontal';
		/**
		 * Where the "current" row is inside this panel, for focus-on-open.
		 *
		 * Omit it and the panel does NOT move focus on open — a mouse open must
		 * leave focus on the trigger, and `focusPanelOnOpen` is what distinguishes
		 * the two by testing `:focus-visible` on the trigger. Naming the selector
		 * is therefore how a panel declares that it is keyboard-reachable at all,
		 * so the decision belongs to the panel and not to the shell.
		 *
		 * The find bar is the exception: it takes its field on EVERY open (mouse
		 * included) after its seed → apply → tick pipeline, from its own store.
		 */
		focusSelector?: string;
		/**
		 * Re-run the open-focus when this changes, so a slot swap that keeps the
		 * element mounted still moves focus.
		 *
		 * Supplied by the caller, because only the caller knows what identifies
		 * its contents.
		 */
		focusKey?: unknown;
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
	// `panelAction` silently wired nothing. The RETURNED release is this run's
	// cleanup, so a slot swap cannot leave the previous trigger with a stale
	// token or strip the one its replacement just wrote.
	$effect(() => {
		const release = setAriaControls(panel.openTriggerEl, ids.uid);
		return release;
	});

	/**
	 * Focus the current row when the panel opens to the KEYBOARD.
	 *
	 * The shell is where it belongs because the shell is what OWNS the node:
	 * `element` is already a `$bindable` here, so each caller was declaring a
	 * second `let rootEl = $state(null)` purely to hand the node to this helper.
	 *
	 * `focusKey` is read, not derived: only a caller knows what identifies its
	 * contents, and the two that needed a swap re-run passed their `label`.
	 */
	$effect(() => {
		if (!focusSelector) return;
		track(focusKey);
		const el = element;
		if (!el) return;
		// `untrack`: `focusPanelOnOpen` reads `panel.openTriggerEl`, a read inside
		// an effect is a dependency, and `element` + `focusKey` are what re-run it.
		untrack(() => focusPanelOnOpen(el, panel.openTriggerEl, focusSelector));
	});
	/**
	 * Re-adopt the element after a slot change that kept it mounted (same
	 * component as the previous slot), where `use:panel.panelAction` does not
	 * re-run. See editor-shell.md §"Write protection". The identity check keeps
	 * the mount run from paying a second layout read.
	 *
	 * `untrack` on the guard, and it is load-bearing: `adoptPanelEl` WRITES
	 * `panel.openPanelEl`, so reading that field here made the effect depend on a
	 * value it writes — every adoption re-invalidated itself and re-ran once more
	 * only to hit the guard. The two reads that should re-run it are the slot
	 * (`openMenu`) and the node (`element`).
	 */
	$effect(() => {
		const id = panel.openMenu;
		const el = element;
		if (!id || !el) return;
		if (untrack(() => panel.openPanelEl) === el) return;
		panel.adoptPanelEl(el);
	});

	/**
	 * The shared panel keys, bound to THIS surface's axis.
	 *
	 * A named function rather than an inline arrow in the markup: it keeps the
	 * axis out of the template, where `panel.panelKeys(e, arrows)` reads as an
	 * expression rather than as the prop contract it is, and gives the binding a
	 * name the reasoning can point at. Not for listener churn — Svelte attaches a
	 * handler once per element and calls the current function at dispatch, so an
	 * inline arrow is not re-wrapped on a re-render.
	 */
	function panelKeys(e: KeyboardEvent) {
		panel.panelKeys(e, arrows);
	}

	/**
	 * A DIALOG closes when focus moves OUT of it. Its Tab is native (see
	 * `PANEL_TRAITS`), so leaving is the moment the panel stops being reachable;
	 * without this, Tab walked into the page behind an open dialog.
	 *
	 * `relatedTarget` null is focus going nowhere (a window blur, a click on the
	 * panel's own padding), not a Tab out, so only a move to another NODE closes.
	 *
	 * Scoped by the ELEMENT as well as the slot. `closeIfMenu(panel.openMenu)`
	 * alone asks "is a dialog open" rather than "is THIS the dialog that is
	 * open", so a displaced panel's late `focusout` could shut its REPLACEMENT —
	 * the unscoped continuation every other close in the module avoids
	 * (`closeIfOpen(epoch, id)`, `announceIfOpen`, the band's `closeBubble`).
	 * `untrack` because `openPanelEl` is written by the adoption effect above and
	 * a read here is not a reason to re-run this handler.
	 */
	function onFocusOut(e: FocusEvent) {
		const owner = panel.openMenu;
		if (!owner || !element || !panelIsDialog(owner)) return;
		if (untrack(() => panel.openPanelEl) !== element) return;
		const next = asNode(e.relatedTarget);
		if (!next || element.contains(next) || isContainingShadowHost(next, element)) return;
		panel.closeIfMenu(owner);
	}
</script>

<div
	bind:this={element}
	class="ed-panel ui-raised-fields {extraClass}"
	{role}
	aria-label={label}
	id={ids.uid ?? undefined}
	tabindex="-1"
	use:panel.panelAction
	onkeydown={onkeydown ?? panelKeys}
	onfocusout={onFocusOut}
>
	{@render children()}
</div>
