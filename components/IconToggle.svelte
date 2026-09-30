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
	 * same row that produced the label. The find bar's version was written first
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
	 * other is left to remember it. The find bar's half is fixed here, and the fix
	 * is a shared component rather than a patch, so a THIRD toggle surface cannot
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
		/** The glyph. */
		icon: Icon,
		/** The glyph's own class — `.ed-ic-s` for the small toggles. */
		iconClass = 'ed-ic',
		onclick
	}: {
		class: string;
		label: string;
		tip?: string | null;
		kbd?: string | null;
		pressed?: boolean;
		disabled?: boolean;
		reason?: string | null;
		icon: Component;
		iconClass?: string;
		onclick: () => void;
	} = $props();

	const tipText = $derived(reason ?? tip ?? label);
</script>

<TipWrap tip={tipText} {kbd} {disabled} {label} {pressed}>
	<button
		type="button"
		class={className}
		class:is-on={pressed === true}
		{disabled}
		aria-label={label}
		aria-pressed={pressed}
		{onclick}
	>
		<Icon class={iconClass} aria-hidden="true"></Icon>
	</button>
</TipWrap>
