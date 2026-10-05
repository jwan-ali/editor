<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { PanelState } from '../state/panel.svelte';
	import { createFormIds } from '../state/form-ids.svelte';
	import { setAriaControls } from '../menu-dom';
	import { focusPanelOnOpen } from '../panel-focus';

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
		 * a list-shaped panel; `'both'` for a surface that is genuinely
		 * two-dimensional.
		 *
		 * It is a prop rather than a constant in `panel.svelte.ts` because the
		 * axis is a property of THIS surface's content and sits beside its `role`
		 * for that reason. The swatch palettes are the case that needs it: they
		 * are a `flex-wrap` row carrying `role="radiogroup"`, so under the
		 * vertical default ArrowLeft/ArrowRight were neither consumed nor acted
		 * on while Up/Down stepped sideways along the strip — the inverse of the
		 * spatial mapping ARIA expects, and a radiogroup that a keyboard user
		 * cannot traverse in its own orientation.
		 *
		 * Only read when `onkeydown` is omitted; a caller supplying its own
		 * handler owns its own axis.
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
		 */
		focusSelector?: string;
		/**
		 * Re-run the open-focus when this changes, so a slot swap that keeps the
		 * element mounted still moves focus.
		 *
		 * The two callers that needed this passed their panel's `label` and
		 * `void`ed it in an `$effect`; a third (`TableGrid`) used `onMount`,
		 * which cannot re-run at all. One dependency, supplied by the caller
		 * because only the caller knows what identifies its contents.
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
	// `panelAction` silently wired nothing. `setAriaControls` returns the
	// ownership-checked release, which matters because the effect re-runs when
	// the slot swaps to a different trigger: the previous one must not keep a
	// stale token, and must not strip the one its replacement just wrote.
	$effect(() => setAriaControls(panel.openTriggerEl, ids.uid));

	/**
	 * Focus the current row when the panel opens to the KEYBOARD.
	 *
	 * It lived in three panels, each re-declaring its own `rootEl` binding and
	 * its own `$effect`, and the two `$effect` copies had already disagreed about
	 * how "the current row" is found — `PalettePanel` queried the ATTRIBUTE
	 * (`[aria-checked="true"]`), `MenuPanel` the CLASS (`.ed-item.is-on`) — in a
	 * pair whose comments both describe them as the same contract. Two answers to
	 * one question, in the components a reader would check first.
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
		void focusKey;
		if (!element) return;
		focusPanelOnOpen(element, panel.openTriggerEl, focusSelector);
	});
	/**
	 * The shared panel keys, bound to THIS surface's axis.
	 *
	 * A named function rather than an inline arrow in the markup: an inline
	 * closure is a new identity on every render, and this element's keydown
	 * handler changing identity each time is exactly the churn the shell's DOM
	 * bindings are written to avoid. It also keeps the axis out of the template,
	 * where `panel.panelKeys(e, arrows)` reads as an expression rather than as
	 * the prop contract it is.
	 */
	function panelKeys(e: KeyboardEvent) {
		panel.panelKeys(e, arrows);
	}
</script>

<div
	bind:this={element}
	class="ed-panel {extraClass}"
	{role}
	aria-label={label}
	id={ids.uid ?? undefined}
	tabindex="-1"
	use:panel.panelAction
	onkeydown={onkeydown ?? panelKeys}
>
	{@render children()}
</div>
