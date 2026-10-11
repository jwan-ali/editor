<script lang="ts">
	import type { Component } from 'svelte';
	import type { ContextMenuAction } from '../editor-menus';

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
		/**
		 * Aliases, and they are the reason these buttons render a glyph at all.
		 *
		 * Svelte treats a lowercase tag as an HTML ELEMENT, so a bare `<icon>` or
		 * `<fallbackIcon>` produced an unknown empty element rather than the
		 * component the prop holds — a blank button that still carried its
		 * `aria-label` and its tooltip, so every existing fence passed while the
		 * icon was invisible. Capitalising the binding is what makes Svelte compile
		 * it as a component; the PROP names are unchanged, so no caller changes.
		 * `action.icon` in the next arm is written dotted and was always correct.
		 */
		icon: Icon = undefined,
		fallbackIcon: FallbackIcon = undefined,
		iconClass = '',
		dataTip = undefined,
		class: className = 'ed-cmb',
		onclick
	}: {
		action: Pick<ContextMenuAction, 'id' | 'label' | 'danger' | 'icon'>;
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
		/**
		 * The button's class, defaulting to `ed-cmb`.
		 *
		 * A PARAMETER, not a fixed value, and the reason is functional rather than
		 * cosmetic: `roving.ts`'s `BUBBLE_ROVE_SELECTOR` keys this module's
		 * arrow-key navigation on `.ed-cmb` / `.ed-linkcard-act` / `.ed-tbc`, so a
		 * control that needs to be part of that set has to carry the matching
		 * class. With the class hardcoded, `ContextBubble`'s link-card action
		 * buttons had to hand-write their whole button (12 lines) rather than use
		 * this component — and the palette trigger had to STEAL `ed-cmb` to join
		 * the roving set, so a dropdown trigger was styled as an action button as
		 * a side effect of being keyboard-reachable.
		 *
		 * `IconToggle` already takes its class the same way, for the same reason.
		 */
		class?: string;
		onclick: () => void;
	} = $props();
</script>

<!-- `class:is-on` is load-bearing, not decoration: NO stylesheet keys off
     `aria-pressed`, so without it a `pressed` toggle announces its state to
     assistive tech and shows nothing to everyone else. `a11y.test.ts` fences
     both halves of that pair module-wide. -->
<button
	type="button"
	class={className}
	class:is-on={pressed === true}
	class:ed-danger={action.danger}
	aria-label={label}
	aria-pressed={pressed}
	data-tip={dataTip}
	{disabled}
	{onclick}
>
	{#if Icon}
		<Icon class="ed-ic {iconClass}" aria-hidden="true" />
	{:else if action.icon}
		<action.icon class="ed-ic {iconClass}" aria-hidden="true"></action.icon>
	{:else if FallbackIcon}
		<FallbackIcon class="ed-ic {iconClass}" aria-hidden="true" />
	{/if}
</button>
