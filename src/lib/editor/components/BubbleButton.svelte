<script lang="ts">
	import { Button } from '@ja/ui';
	import type { Component } from 'svelte';
	import type { MenuAction } from '../editor-menus';

	// The `.ed-cmb` toggle button shared by BOTH floating surfaces — the
	// selection/link/image bubble (`ContextBubble`) and the table handle bubble
	// (`TableHandles`). The state attributes and the icon branch are the part
	// that has to agree, so they live here once.
	//
	// Deliberately ONLY the button. The two callers differ in their WRAPPER and
	// that difference is not accidental: `ContextBubble` wraps every button in
	// `TipWrap` because it can render a disabled action, and `TableHandles`
	// deliberately does not (it never disables, and `.ed-tbc` is an `inline-flex`
	// box that would sit between the bubble's flex row and the button).
	// `editor-chrome.css` states that decision at the `.ed-tbc` rule, so the
	// wrapper stays with the caller and only the chrome is shared.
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
		onclick
	}: {
		action: Pick<MenuAction, 'id' | 'label' | 'danger' | 'icon'>;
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
     assistive tech and shows nothing to everyone else. `a11y.dom.test.ts` fences
     both halves of that pair module-wide. -->
<Button
	variant="ghost"
	size="sm"
	type="button"
	class={['ed-cmb', pressed === true && 'is-on', action.danger && 'ed-danger'].filter(Boolean).join(' ')}
	aria-label={label}
	aria-pressed={pressed}
	data-tip={dataTip}
	{disabled}
	{onclick}
>
	{#if Icon}
		<Icon class="ed-ic {iconClass}" aria-hidden="true" />
	{:else if typeof action.icon === 'function'}
		<!-- Guarded, because this prop is host data: a JS host that passes a
		     string id (or any non-component) would otherwise throw inside the
		     render and take the whole floating surface with it. A dropped glyph
		     is the failure the module can afford. -->
		<action.icon class="ed-ic {iconClass}" aria-hidden="true"></action.icon>
	{:else if FallbackIcon}
		<FallbackIcon class="ed-ic {iconClass}" aria-hidden="true" />
	{:else}
		<span class="ed-cmb-text">{label}</span>
	{/if}
</Button>
