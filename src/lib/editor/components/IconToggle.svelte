<script lang="ts">
	import { Button } from '@ja/ui';
	import type { Component, Snippet } from 'svelte';
	import TipWrap from './TipWrap.svelte';

	/**
	 * An icon button with a tip and a state: a toggle, a disclosure (`expanded`), or a disabled one
	 * that a proxy speaks for. See docs/details/editor-names-and-tips.md.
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
		/** Makes it a DISCLOSURE: `aria-expanded` INSTEAD of `aria-pressed`, with the same look. */
		expanded = undefined,
		/** The id of what it opens. From `$props.id()`, so that two editors do not collide. */
		ariaControls = undefined,
		/** Disabled — the button leaves the tab order and the proxy takes over. */
		disabled = false,
		/**
		 * Why it is unavailable. For the tip and never the name: voice control matches the visible
		 * label.
		 */
		reason = null,
		/**
		 * The glyph, unless `iconContent` is given. Bound to a capital letter, because Svelte takes
		 * a lowercase tag for an HTML element.
		 */
		icon: Icon = undefined,
		/** A text child, rendered INSTEAD of `icon`. */
		iconContent = undefined,
		/** The `kbd` chip's sibling on the button itself — `aria-keyshortcuts`. */
		ariaKeyShortcuts = undefined,
		/**
		 * Work in progress, announced by the proxy. `undefined` and never `false`, which would
		 * render `aria-busy="false"`.
		 */
		busy = undefined,
		/** The glyph's own class — `.ed-ic--sm` for the small toggles. */
		iconClass = 'ed-ic',
		onclick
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
	} = $props();

	const tipText = $derived(reason ?? tip ?? label);
	/** A disclosure's proxy must not say "pressed" as well. */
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
>
	<Button
		{variant}
		size="sm"
		type="button"
		class={[className, (expanded ?? pressed) && 'is-on']}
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
