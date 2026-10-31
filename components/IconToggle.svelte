<script lang="ts">
	import type { Component } from 'svelte';
	import TipWrap from './TipWrap.svelte';

	/**
	 * A tip-wrapped icon button that carries a pressed state, shared by the
	 * toolbar's `toolButton` and the find bar's `findToggle` — one contract in
	 * two shapes, so a third toggle surface cannot arrive already-missing it.
	 *
	 * The class is a PARAMETER because the two callers style their buttons
	 * differently; the shared half is the proxy, the pressed mirror, the single
	 * source for the label, and the "reason in the tip" rule.
	 *
	 * It serves THREE shapes — toggle, disclosure and disabled proxy — because
	 * they share this proxy mirror; a plain `TipWrap`-wrapped button is a
	 * different contract, and `BubbleButton` is not a merge candidate.
	 * See docs/details/editor-accessibility.md.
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
		/**
		 * A DISCLOSURE's state: `aria-expanded` instead of `aria-pressed`, and the
		 * same `is-on` class the pressed toggle gets, so the pixel state and the
		 * promise cannot disagree.
		 *
		 * Setting it SUPPRESSES `aria-pressed` entirely rather than adding a second
		 * state attribute: a control carrying both has two answers to "is it on?".
		 * `undefined` (the default) keeps the toggle contract byte for byte.
		 *
		 * `pressed` is NOT forwarded to the disabled proxy — `TipWrap` mirrors
		 * `pressed` only — and neither is `expanded`, which is why a DISCLOSURE must
		 * not be rendered `disabled`: the proxy would be the only element AT can
		 * reach, and it would carry no `aria-expanded`/`aria-controls` at all. No
		 * caller does that today; forwarding the pair through `TipWrap` is the
		 * change to make if one ever needs to.
		 * See docs/details/editor-accessibility.md.
		 */
		expanded = undefined,
		/**
		 * `aria-controls`: the id of the region this disclosure owns.
		 *
		 * A parameter rather than something inferred, because the id is the CALLER's
		 * to allocate (each surface's `createFormIds`, so two editors on one page
		 * cannot collide) and because `aria-expanded` without it promises a region
		 * the reader has no way to reach — the pairing is the pattern, and half of
		 * it is worse than none.
		 */
		ariaControls = undefined,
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
		 * it is what makes the buttons render at all. Svelte treats a lowercase
		 * tag as an HTML ELEMENT, so a lowercase binding produced
		 * `<icon aria-hidden="true" class="ed-ic"></icon>` in the DOM: an unknown
		 * element with no children, which is an empty square. Every control using
		 * this component lost its glyph, and nothing failed — the button still had
		 * its `aria-label` and its tooltip.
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
		 * would put `aria-busy="false"` on EVERY proxy this component makes —
		 * every disabled control in the toolbar and the find bar — and contradict
		 * `TipWrap`'s own contract ("undefined … renders no attribute").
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
		/** A disclosure's state — `aria-expanded` instead of `aria-pressed`. */
		expanded?: boolean;
		/** `aria-controls`: the region this disclosure owns. */
		ariaControls?: string | undefined;
		disabled?: boolean;
		reason?: string | null;
		icon?: Component;
		iconContent?: import('svelte').Snippet;
		ariaKeyShortcuts?: string;
		busy?: boolean | undefined;
		iconClass?: string;
		onclick: () => void;
		/**
		 * Forwarded to the WRAPPER (`TipWrap`), for a control that needs a KEY the
		 * button cannot be relied on to answer itself — `ImageForm`'s Cancel, where
		 * Escape has to close the FORM and nothing else. Escape on a control inside
		 * a bubble otherwise reaches the BUBBLE's own keydown, whose
		 * `isTypingTarget` guard does not cover a button, so one press dismissed
		 * the form AND reclaimed the caret. `FormShell`'s `actions` docstring calls
		 * that handler load-bearing, and this is the prop it needed to reach a
		 * `TipWrap`-wrapped button through.
		 *
		 * **The WRAPPER, not the button.** The two states have different controls:
		 * the enabled state has a real `<button>`, and the disabled state has the
		 * wrapper as a focusable proxy with the button `disabled` and
		 * `aria-hidden` — and a disabled button dispatches no keydown at all. A
		 * handler bound to the button therefore fires in one state and not the
		 * other, and the state where it does not fire is the one where the control
		 * is still a TAB STOP. `LinkForm`'s "Open link" button is the same shape
		 * and binds its handler the same way.
		 *
		 * **Escape, not Enter.** Enter's activation of a `<button>` is the DEFAULT
		 * ACTION of the keydown, so a handler that cancelled it cancels the click:
		 * `findInputKeys`' Replace button carried `if (e.key === 'Enter')
		 * e.preventDefault()` — justified by keeping the replace FIELD's handler
		 * "out of it", except that the field is a SIBLING and could never have seen
		 * the keydown — and `find.replaceCurrent()` could not run from the keyboard
		 * on the one control whose tooltip advertises `Enter`. A caller that wants
		 * Enter to do nothing takes the button out of the tab order (`disabled`),
		 * which is a different, inspectable thing than swallowing a keystroke.
		 *
		 * See docs/details/editor-accessibility.md §"A `<button>`'s Enter
		 * activation IS the keydown's default action".
		 */
		onkeydown?: (e: KeyboardEvent) => void;
	} = $props();

	const tipText = $derived(reason ?? tip ?? label);
	/**
	 * The state the PROXY mirrors.
	 *
	 * A disclosure is not a toggle, so its proxy must not carry `aria-pressed`
	 * — the button announces `aria-expanded`, and a proxy announcing "pressed"
	 * beside it is a control with two answers to "is it on?".
	 *
	 * `undefined` when `expanded` is set, which is exactly what `TipWrap`
	 * renders as "no `aria-pressed` attribute" — the same expression the
	 * button's own `aria-pressed` uses, so the two halves cannot disagree.
	 */
	const proxyPressed = $derived(expanded === undefined ? pressed : undefined);

	// A DISCLOSURE cannot be rendered `disabled`: `TipWrap`'s proxy mirrors
	// `pressed` and not `expanded`, so the only element AT can reach would lose
	// `aria-expanded`/`aria-controls`. Warned in DEV rather than documented as a
	// hole, so the first caller that tries it finds out at mount.
	let warnedDisabledDisclosure = false;
	$effect(() => {
		const conflicting = expanded !== undefined && disabled;
		if (!import.meta.env.DEV || warnedDisabledDisclosure || !conflicting) return;
		warnedDisabledDisclosure = true;
		console.warn(
			'Editor: IconToggle rendered a disclosure with `disabled` — the disabled proxy cannot carry `aria-expanded`/`aria-controls`, so the expanded state would be lost. Drop `expanded` or keep the control enabled.'
		);
	});
</script>

<!-- `reason` goes in TWICE on purpose: as the tip (what a sighted user sees on
     hover) and as the proxy's `aria-description` (what AT hears immediately,
     because the tip's `aria-describedby` only exists while the tooltip shows).
     `TipWrap` drops it when it would restate the name. -->
<TipWrap
	tip={tipText}
	{kbd}
	{disabled}
	{label}
	description={reason ?? undefined}
	pressed={proxyPressed}
	{busy}
	{onkeydown}
>
	<button
		type="button"
		class={className}
		class:is-on={expanded !== undefined ? expanded : pressed === true}
		{disabled}
		aria-label={label}
		aria-pressed={expanded === undefined ? pressed : undefined}
		aria-expanded={expanded}
		aria-controls={ariaControls}
		aria-keyshortcuts={ariaKeyShortcuts}
		{onclick}
	>
		{#if iconContent}{@render iconContent()}{:else if Icon}<Icon
				class={iconClass}
				aria-hidden="true"
			/>{/if}
	</button>
</TipWrap>
