<script lang="ts">
	import type { Component } from 'svelte';
	import TipWrap from './TipWrap.svelte';

	/**
	 * A tip-wrapped icon button that carries a pressed state.
	 *
	 * ## Why it exists
	 *
	 * The toolbar's `toolButton` and the find bar's `findToggle` are the same
	 * contract in two shapes: a `TipWrap` proxy, a button whose class flips on
	 * the pressed state, `aria-pressed` on BOTH, and a `kbd` chip derived from the
	 * same row that produced the label. The find bar's version came first
	 * and the toolbar's second, and the difference that mattered — MIRRORING
	 * `pressed` onto the proxy — arrived in the toolbar's comment as a thing the
	 * find bar's version had dropped:
	 *
	 * > "`pressed` is forwarded so the proxy MIRRORS a toggle's on/off state:
	 * > when the inner button disables, it leaves the tab order and the proxy
	 * > becomes the focusable element, so without the mirror a disabled
	 * > toggle's state would be announced by nothing. `FindPanel` and
	 * > `ContextBubble` both pass it; this one computed it and dropped it."
	 *
	 * That is the module's own recurring shape: one surface learns a rule and the
	 * other is left to remember it. The find bar's half belongs here, in a shared
	 * component rather than a patch, so a THIRD toggle surface cannot
	 * arrive already-missing it.
	 *
	 * ## Why the class is a parameter
	 *
	 * The two callers style their buttons differently — the toolbar's are square
	 * icon buttons (`.ed-tbb`), the find bar's are wide toggles (`.ed-ftgl`) — and
	 * both classes carry their own `:hover`, `.is-on` and `:focus-visible` rules,
	 * including the forced-colors fallbacks. So the class is a parameter and the
	 * shared half is everything else: the proxy, the pressed mirror, the single
	 * source for the label, and the "reason in the tip" rule.
	 *
	 * ## What the fences cover here
	 *
	 * `a11y.test.ts` fences the two properties this component depends on: that a
	 * control rendering `aria-pressed` also renders `class:is-on` (no stylesheet
	 * keys off the attribute), and that a class the markup uses is defined in a
	 * module stylesheet. Both read this file's markup, so both now cover every
	 * caller at once — which is the other reason the chrome belongs in one place
	 * rather than in a snippet each caller re-spells.
	 *
	 * ## Why it also absorbs `Toolbar` and `FindPanel`
	 *
	 * The class being a PARAMETER is what let those two in: the toolbar's buttons
	 * are `.ed-tbb` square icon buttons and the find bar's are `.ed-ftgl`/ghost
	 * toggles, each with its own `:hover` / `.is-on` / `:focus-visible` rules
	 * including the forced-colors fallbacks — so neither could just reuse the
	 * other's markup. What they each re-spelled instead was the MIRROR: the
	 * `class:is-on` and `aria-pressed` pair, written by hand at every site, which
	 * is the one thing that has to agree by construction.
	 *
	 * So this widened to take `iconContent` (a glyph swap, or a text child), an
	 * `ariaKeyShortcuts`, and an optional `icon` — the three things the callers
	 * needed that the original four did not model.
	 *
	 * ## What it does NOT absorb, and why the line moved
	 *
	 * It is deliberately NOT widened to absorb every `TipWrap`-wrapped button in
	 * the module: a component that takes eleven optional props to cover six call
	 * sites is the "component with eleven boolean props" trap `BubbleShell`
	 * documents. The boundary is `onkeydown` and a bespoke `class`, not "has a
	 * text child".
	 *
	 * This paragraph used to exclude "the sites that carry a TEXT CHILD and no
	 * pressed state (the link card's actions, find's Replace / Replace all) as a
	 * different contract rather than a variant of this one", and BOTH halves of
	 * that were already false **inside the same file**: `FindPanel`'s `stepper`
	 * uses this with no `pressed` at all — which is the documented "not a toggle"
	 * mode — and `FindPanel`'s Close button uses its `iconContent` snippet, which
	 * is exactly how a text child is supplied. The exclusion had been overtaken by
	 * the component it was describing. Find's Replace / Replace all now come
	 * through here too.
	 *
	 * The link card's actions stay bespoke for the real reason: they need the
	 * per-action `disabled(action.id)` predicate and the `copied(action.id)` flash
	 * glyph INSIDE the button, which is per-row data this component has no channel
	 * for.
	 */
	let {
		/** The button's own class, which owns its size and hover treatment. */
		class: className,
		/** Accessible name, and the proxy's. Stable across a `reason` appearing. */
		label,
		/** The tip. Defaults to the label. */
		tip = null,
		/** The `kbd` chip. */
		kbd = null,
		/** `undefined` means "not a toggle": no `aria-pressed`, no `is-on`. */
		pressed = undefined,
		/** Disabled — the button leaves the tab order and the proxy takes over. */
		disabled = false,
		/**
		 * The reason this control is unavailable, in the TIP and never in the name.
		 * WCAG 2.5.3 (Label in Name): naming a button "Whole word (unavailable
		 * with regex)" breaks voice control ("click Whole word" no longer matches)
		 * and announces a label with no visible counterpart. Each of the three
		 * surfaces that has a disabled control had to learn this separately, and
		 * now gets it from here.
		 */
		reason = null,
		/**
		 * The glyph. Optional when `iconContent` is supplied.
		 *
		 * Aliased to `Icon` in the destructure below — that is NOT a style choice,
		 * it is the whole reason the buttons render at all. Svelte treats a
		 * lowercase tag as an HTML ELEMENT, so `<icon>` produced
		 * `<icon aria-hidden="true" class="ed-ic"></icon>` in the DOM: an unknown
		 * element with no children, which is an empty square. Every control using
		 * this component lost its glyph, and nothing failed — the button still had
		 * its `aria-label` and its tooltip, so both the a11y fence and the tooltip
		 * tests passed while every icon in the toolbar and the find bar was blank.
		 *
		 * Capitalising the binding is what makes Svelte compile the reference as a
		 * component. The PROP name stays `icon`, so no caller changes; and
		 * `glyph-renders.test.ts` asserts an `<svg>` is actually in the DOM, which
		 * is the positive half a per-site arrangement could not have satisfied.
		 */
		icon: Icon = undefined,
		/** A glyph swap or a text child, rendered INSTEAD of `icon`. */
		iconContent = undefined,
		/** The `kbd` chip's sibling on the button itself — `aria-keyshortcuts`. */
		ariaKeyShortcuts = undefined,
		/**
		 * `aria-busy` on the disabled PROXY — a control disabled because work is IN
		 * PROGRESS rather than unavailable (the toolbar's Image button while
		 * uploading). It is a `TipWrap` prop, forwarded rather than re-modelled:
		 * the proxy is the only element AT can see once the inner button leaves
		 * the tab order, so a busy state announced on the inner button describes
		 * an element nothing can reach.
		 *
		 * `undefined`, NOT `false`, and the default is load-bearing rather than
		 * cosmetic: `TipWrap` renders `aria-busy` verbatim, so a `false` default
		 * put `aria-busy="false"` on EVERY proxy this component makes — which is
		 * every disabled control in the toolbar and the find bar. That
		 * contradicted `TipWrap`'s own contract ("undefined … renders no
		 * attribute") and is precisely why the default has to be the tri-state.
		 */
		busy = undefined,
		/** The glyph's own class — `.ed-ic-s` for the small toggles. */
		iconClass = 'ed-ic',
		onclick,
		onkeydown = undefined
	}: {
		class: string;
		label: string;
		tip?: string | null;
		kbd?: string | null;
		pressed?: boolean;
		disabled?: boolean;
		reason?: string | null;
		icon?: Component;
		iconContent?: import('svelte').Snippet;
		ariaKeyShortcuts?: string;
		busy?: boolean | undefined;
		iconClass?: string;
		onclick: () => void;
		/**
		 * Forwarded to the inner button.
		 *
		 * Exists for `FindPanel`'s Replace / Replace all, which are the module's
		 * only text-child buttons with a load-bearing key handler: Enter inside the
		 * REPLACE FIELD is a replace, and `findInputKeys` handles it — but the
		 * button has to carry it too, or focusing the button and pressing Enter
		 * fires a `click` with no `preventDefault` to keep the field's handler out
		 * of it.
		 */
		onkeydown?: (e: KeyboardEvent) => void;
	} = $props();

	const tipText = $derived(reason ?? tip ?? label);
</script>

<TipWrap tip={tipText} {kbd} {disabled} {label} {pressed} {busy}>
	<button
		type="button"
		class={className}
		class:is-on={pressed === true}
		{disabled}
		aria-label={label}
		aria-pressed={pressed}
		aria-keyshortcuts={ariaKeyShortcuts}
		{onclick}
		{onkeydown}
	>
		{#if iconContent}{@render iconContent()}{:else if Icon}<Icon
				class={iconClass}
				aria-hidden="true"
			/>{/if}
	</button>
</TipWrap>
