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
	 * documents. The boundary is a bespoke `class` and per-row data, not "has a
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
	 *
	 * **And `BubbleButton` is not a merge candidate, which was audited and
	 * refused.** Eight of its eleven props overlap this one's, and the argument
	 * for collapsing the two is the one this module keeps making correctly: "a
	 * rule stated once and IMPLEMENTED twice drifts". It was measured against the
	 * four axes they differ on, and all four are load-bearing rather than
	 * incidental — `BubbleButton` renders NO `TipWrap` wrapper (its `TableHandles`
	 * caller must not have one, and `.ed-tbc` is an inline-flex box between the
	 * bubble's row and the button), it carries `class:ed-danger` from the action
	 * registry, it falls back to `action.icon` and then a caller-supplied
	 * `fallbackIcon`, and it owns its tooltip through `data-tip` instead of a
	 * wrapper. Absorbing them means four more props AND a `wrapper?: boolean`
	 * escape hatch — the "component with eleven boolean props" trap this very
	 * paragraph rejects, in the component it is written in.
	 *
	 * What the duplication actually risks is DRIFT in the `aria-pressed` /
	 * `class:is-on` pairing, and `a11y.test.ts` already fences that: its
	 * PROPAGATOR set is DERIVED from the source rather than typed out, so both
	 * components are covered for free and a third would be too. The cost is
	 * ~110 lines of near-identical markup, which is a real but bounded price for
	 * two components that each do one thing, and the refusal is recorded here
	 * because a reader who finds the two will ask.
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
		 * `aria-pressed` says "this is one of two buttons and it is currently the
		 * one pressed"; `aria-expanded` says "this shows and hides the region I
		 * name". A fold is the second thing — the find bar's replace row is not the
		 * pressed member of a set, it is a panel — and announced as the first it is
		 * announced as something the reader cannot navigate to. Supplying this
		 * therefore SUPPRESSES `aria-pressed` entirely rather than adding a second
		 * state attribute, because a control carrying both is a control whose
		 * "is it on?" question has two answers.
		 *
		 * `undefined` (the default) keeps the toggle contract byte for byte, which
		 * is what the three real toggles rely on.
		 *
		 * Not mirrored onto the disabled PROXY — `TipWrap` mirrors `pressed` only,
		 * and this component will not claim a pairing it does not render. So a
		 * disclosure must not disable its trigger; nothing does.
		 *
		 * **Which is why `pressed` is NOT forwarded to the proxy when `expanded`
		 * is set.** It used to be forwarded unconditionally, and `TipWrap`
		 * renders `aria-pressed={disabled ? pressed : undefined}` — so a
		 * disclosure that was ALSO disabled would put `aria-pressed="true"` on
		 * the proxy while the button beside it announced `aria-expanded`.
		 * Two answers to "is it on?" from one control.
		 *
		 * No shipped caller passes both props, so the contradiction is latent
		 * rather than live — but it is REACHABLE, and the fix is one expression
		 * below. A disclosure is not a toggle, so its proxy announces
		 * `aria-expanded` and never `aria-pressed`.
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
		 * Forwarded to the inner button, for a control that needs a KEY the button
		 * cannot be relied on to answer itself — `ImageForm`'s Cancel, where Escape
		 * has to close the FORM and nothing else. Escape on a control inside a
		 * bubble otherwise reaches the BUBBLE's own keydown, whose `isTypingTarget`
		 * guard does not cover a button, so one press dismissed the form AND
		 * reclaimed the caret. `FormShell`'s `actions` docstring calls that handler
		 * load-bearing, and this is the prop it needed to reach a `TipWrap`-wrapped
		 * button through.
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
</script>

<TipWrap tip={tipText} {kbd} {disabled} {label} pressed={proxyPressed} {busy}>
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
		{onkeydown}
	>
		{#if iconContent}{@render iconContent()}{:else if Icon}<Icon
				class={iconClass}
				aria-hidden="true"
			/>{/if}
	</button>
</TipWrap>
