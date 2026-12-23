<script lang="ts">
	import { Button } from '@ja/ui';
	import type { Component, Snippet } from 'svelte';
	import TipWrap from './TipWrap.svelte';

	/**
	 * A tip-wrapped icon button that carries a pressed state, shared by the
	 * toolbar's `toolButton` and the find bar's `findToggle`. It serves three
	 * shapes — toggle, disclosure, disabled proxy — because they share the proxy
	 * mirror; a plain `TipWrap`-wrapped button is a different contract
	 * (`BubbleButton` is not a merge candidate).
	 * See docs/details/editor-accessibility.md.
	 */
	let {
		/** The button's own class, which owns its size and hover treatment. */
		class: className,
		variant = 'ghost',
		/** Accessible name, and the proxy's. Stable across a `reason` appearing. */
		label,
		/** The tip. Defaults to the label. */
		tip = null,
		/** The `kbd` chip. */
		kbd = null,
		/** `undefined` means "not a toggle": no `aria-pressed`, no `is-on`. */
		pressed = undefined,
		/**
		 * A DISCLOSURE's state: `aria-expanded` INSTEAD of `aria-pressed` (a control
		 * carrying both has two answers to "is it on?"), with the same `is-on`
		 * class so the pixel state and the promise cannot disagree. `undefined`
		 * keeps the toggle contract. Forwarded to the disabled proxy with
		 * `ariaControls`, for the same reason `pressed` is.
		 */
		expanded = undefined,
		/**
		 * `aria-controls`: the id of the region this disclosure owns, allocated by the
		 * CALLER (`createFormIds`, so two editors on one page cannot collide).
		 * `aria-expanded` without it promises a region the reader cannot reach.
		 */
		ariaControls = undefined,
		/** Disabled — the button leaves the tab order and the proxy takes over. */
		disabled = false,
		/**
		 * The reason this control is unavailable, in the TIP and never in the name:
		 * WCAG 2.5.3 (Label in Name) — "Whole word (unavailable with regex)" breaks
		 * voice control and announces a label with no visible counterpart.
		 */
		reason = null,
		/**
		 * The glyph. Optional when `iconContent` is supplied.
		 *
		 * Aliased to `Icon` in the destructure: Svelte treats a lowercase tag as an
		 * HTML ELEMENT, so a lowercase binding rendered an empty unknown element and
		 * every control lost its glyph (`glyph-renders.dom.test.ts` asserts the `<svg>`).
		 * The PROP name stays `icon`, so no caller changes.
		 */
		icon: Icon = undefined,
		/** A glyph swap or a text child, rendered INSTEAD of `icon`. */
		iconContent = undefined,
		/** The `kbd` chip's sibling on the button itself — `aria-keyshortcuts`. */
		ariaKeyShortcuts = undefined,
		/**
		 * `aria-busy` on the disabled PROXY, for a control disabled because work is
		 * IN PROGRESS (the toolbar's uploading Image button). Must be `undefined`,
		 * never `false`: `TipWrap` renders the attribute verbatim, so `false` would
		 * stamp `aria-busy="false"` on every proxy in the module.
		 */
		busy = undefined,
		/** The glyph's own class — `.ed-ic-s` for the small toggles. */
		iconClass = 'ed-ic',
		onclick,
		onkeydown = undefined
	}: {
		class: string;
		/** The kit variant: `default` draws the bordered button. */
		variant?: 'ghost' | 'default';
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
		iconContent?: Snippet;
		ariaKeyShortcuts?: string;
		busy?: boolean | undefined;
		iconClass?: string;
		onclick: () => void;
		/**
		 * Forwarded to the WRAPPER (`TipWrap`), not to the inner button: the
		 * disabled state's control is the proxy span, and a disabled button
		 * dispatches no keydown. Escape only — Enter activates the button.
		 * See docs/details/editor-accessibility.md.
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
	{expanded}
	{ariaControls}
	{ariaKeyShortcuts}
	{busy}
	{onkeydown}
>
	<Button
		{variant}
		size="sm"
		type="button"
		class={(expanded !== undefined ? expanded : pressed === true) ? `${className} is-on` : className}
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
	</Button>
</TipWrap>
