<script lang="ts">
	import type { Component } from 'svelte';

	// The `.ed-cmb` toggle button shared by BOTH floating surfaces — the
	// selection/link/image bubble (`ContextBubble`) and the table handle bubble
	// (`TableHandles`). It was two snippets whose shared core was verbatim, and
	// that duplication had already cost the module once: the handle bubble
	// shipped `aria-pressed` with no `class:is-on` while this button's twin had
	// it, so the handle bubble's two header toggles announced "pressed" to a
	// screen reader while rendering pixel-identical to their neighbours. The
	// state attributes and the icon branch are the part that has to agree, so
	// they live here once.
	//
	// Deliberately ONLY the button. The two callers differ in their WRAPPER and
	// that difference is not accidental: `ContextBubble` wraps every button in
	// `TipWrap` because it can render a disabled action, and `TableHandles`
	// deliberately does not (it never disables, and `.ed-tbc` is an
	// `inline-flex` box that would sit between the bubble's flex row and the
	// button). `editor-chrome.css` states that decision at the `.ed-tbc` rule, so
	// the wrapper stays with the caller and only the chrome is shared.
	let {
		action,
		label,
		pressed = undefined,
		disabled = false,
		icon = undefined,
		fallbackIcon = undefined,
		iconClass = '',
		dataTip = undefined,
		onclick
	}: {
		action: { id: string; label: string; danger?: boolean; icon?: Component };
		/**
		 * Accessible name. Both callers pass `action.label`, but it stays a
		 * separate prop because the copy-confirmation contract needs the name to
		 * stay STABLE across the flash while the label styling changes — see
		 * `ContextBubble`'s `bubbleButton`.
		 */
		label: string;
		/** `undefined` means "not a toggle" and renders no `aria-pressed`. */
		pressed?: boolean;
		disabled?: boolean;
		/** Rendered INSTEAD of `action.icon` — the copy confirmation's check. */
		icon?: Component;
		/** Used only when neither `icon` nor `action.icon` is present. */
		fallbackIcon?: Component;
		iconClass?: string;
		/**
		 * `data-tip` for the delegated tooltip overlay, when this surface owns
		 * the tooltip. `ContextBubble` leaves it unset because its `TipWrap`
		 * wrapper carries the tip — setting it here as well would render the
		 * tooltip twice, once per hovered element. `TableHandles` has no wrapper
		 * and passes it, which is also why it is allowed to skip `TipWrap`.
		 */
		dataTip?: string;
		onclick: () => void;
	} = $props();
</script>

<!-- `class:is-on` is load-bearing, not decoration: NO stylesheet keys off
     `aria-pressed`, so without it a `pressed` toggle announces its state to
     assistive tech and shows nothing to everyone else. `a11y.test.ts` fences
     both halves of that pair module-wide. -->
<button
	type="button"
	class="ed-cmb"
	class:is-on={pressed === true}
	class:ed-danger={action.danger}
	aria-label={label}
	aria-pressed={pressed}
	data-tip={dataTip}
	{disabled}
	{onclick}
>
	{#if icon}
		<icon class="ed-ic {iconClass}" aria-hidden="true"></icon>
	{:else if action.icon}
		<action.icon class="ed-ic {iconClass}" aria-hidden="true"></action.icon>
	{:else if fallbackIcon}
		<fallbackIcon class="ed-ic {iconClass}" aria-hidden="true"></fallbackIcon>
	{/if}
</button>
