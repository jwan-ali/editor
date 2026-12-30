<script lang="ts">
	import { Button } from '@ja/ui';
	import type { Snippet } from 'svelte';
	import type { PanelState } from '../state/panel.svelte';
	import type { MenuId } from '../state/panel.svelte';

	/**
	 * The button that opens a panel. One implementation of the FOUR-part
	 * contract every trigger in the module has to satisfy together:
	 *
	 *  - `panel.triggerAttachment`, which registers the element in the slot's
	 *    trigger map so `focusPanelOnOpen` can hand focus BACK to it on Escape,
	 *    and so `PanelShell`'s effect can write `aria-controls`;
	 *  - `aria-expanded`, which is the promise the trigger makes about a popup;
	 *  - `onclick={panel.toggleMenu}`, so opening one panel closes any other;
	 *  - `haspopup`, which must be the role the panel it opens ACTUALLY renders.
	 *
	 * `class` is a parameter rather than fixed, because `roving.ts`'s
	 * `BUBBLE_ROVE_SELECTOR` keys arrow-key navigation on `.ed-cmb` /
	 * `.ed-linkcard-act` / `.ed-tbc` — a trigger that borrowed a class to join
	 * that set was styling itself by accident.
	 */
	let {
		panel,
		menuId,
		label,
		/** The role this trigger PROMISES. Defaults to `dialog`, which every
		 * non-`MenuPanel` popup renders. Pass `'menu'` only where the panel's own
		 * role is computed — see `Toolbar.svelte`'s `menuPanelRole`. */
		haspopup = 'dialog',
		class: className,
		/** Extra state beyond "the slot holds this id" — the toolbar's own
		 * active/toggled look, which is a different question from `aria-expanded`. */
		active = false,
		/** `aria-keyshortcuts`, spelled by the caller because only it knows the
		 * platform; `data-kbd` likewise, so the tooltip can show the shortcut
		 * without the trigger hard-coding the platform sniff. */
		keyshortcuts,
		dataKbd,
		/** `data-tip` defaults to `label` — the tooltip text and the accessible
		 * name are the same string in every current trigger, and a caller that
		 * needs them to differ passes `accessibleLabel` instead. */
		accessibleLabel,
		/**
		 * Override the tooltip text, or `null` to render no `data-tip` at all.
		 *
		 * `null` is for the ONE caller that wraps this trigger in a `TipWrap`
		 * (`ContextBubble`'s palette rows): the delegated tooltip resolves the
		 * nearest `[data-tip]` by hit-test, so two of them in one tree means the
		 * hoverable inner button wins and the wrapper's tip — the one carrying the
		 * disabled REASON — is dead text. Same contract as `BubbleButton`'s
		 * `dataTip`; every other trigger keeps the default and needs no wrapper.
		 */
		dataTip = undefined,
		/**
		 * Unavailable. A real `disabled` attribute, so the trigger leaves the tab
		 * order and stops opening its panel — the same contract `IconToggle` and
		 * `BubbleButton` give their rows, and the same half of it a disabled row
		 * announces: the name, and that it is unavailable.
		 *
		 * It is a prop because the bubble's action row has ONE predicate for both
		 * shapes of row, and `menus` is a host prop that explicitly invites
		 * host-registered palette ids.
		 *
		 * NO reason channel, and that is a decision rather than an omission: a
		 * trigger's tooltip is its visible label (see `accessibleLabel`), so the
		 * "why" cannot go there without changing what the user sees, and this
		 * component renders one button rather than a `TipWrap` proxy. The one
		 * caller that DOES have a sentence (`LinkPreviewCard`, which knows the
		 * href is unsafe) renders it in its own row's tip.
		 */
		disabled = false,
		children
	}: {
		panel: PanelState;
		menuId: MenuId;
		/** Visible/label text, also the tooltip unless `accessibleLabel` differs. */
		label: string;
		haspopup?: 'dialog' | 'menu';
		class: string;
		active?: boolean;
		// `null` as well as `undefined`, because the shortcut helpers return
		// `null` for "no shortcut" and an attribute drops both — typing it
		// `undefined`-only would force every caller to convert, which is how a
		// component ends up growing a `?? undefined` at each call site.
		keyshortcuts?: string | null;
		dataKbd?: string | null;
		accessibleLabel?: string;
		dataTip?: string | null;
		disabled?: boolean;
		children: Snippet;
	} = $props();

	/** Derived, so only a new id re-registers the button and not every prop change. */
	const register = $derived(panel.triggerAttachment(menuId));
	const expanded = $derived(panel.openMenu === menuId);
	/**
	 * The PIXEL state, named rather than spelled inline: a toggled mark and an
	 * open panel are the same lit appearance, while `aria-pressed` and
	 * `aria-expanded` stay separate because they are different promises. One
	 * class, one name — the next state that must look different has an
	 * expression to change instead of a boolean to reinterpret.
	 */
	const lit = $derived(active || expanded);
	/** `undefined` keeps the attribute off; `null` explicitly hands the tooltip
	 * to a wrapper that owns it. */
	const tip = $derived(dataTip === null ? null : (dataTip ?? label));
</script>

<Button
	variant="ghost"
	size="sm"
	type="button"
	{@attach register}
	class={[className, lit && 'is-on']}
	{disabled}
	aria-label={accessibleLabel ?? label}
	aria-expanded={expanded}
	aria-haspopup={haspopup}
	aria-keyshortcuts={keyshortcuts}
	data-tip={tip}
	data-kbd={dataKbd}
	onclick={(e) => panel.toggleMenu(menuId, e.currentTarget)}
>
	{@render children()}
</Button>
