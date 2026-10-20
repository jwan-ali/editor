<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { PanelState } from '../state/panel.svelte';
	import type { MenuId } from '../state/panel.svelte';

	/**
	 * The button that opens a panel. One implementation of the FOUR-part
	 * contract every trigger in the module has to satisfy together:
	 *
	 *  - `use:panel.triggerAction`, which registers the element in the slot's
	 *    trigger map so `focusPanelOnOpen` can hand focus BACK to it on Escape,
	 *    and so `PanelShell`'s effect can write `aria-controls`;
	 *  - `aria-expanded`, which is the promise the trigger makes about a popup;
	 *  - `onclick={panel.toggleMenu}`, so opening one panel closes any other;
	 *  - `haspopup`, which must be the role the panel it opens ACTUALLY renders;
	 *  - `disabled`, which is a row state like any other and therefore has to be a
	 *    prop the caller's own predicate answers, not a per-site decision.
	 *
	 * It existed as two hand-written blocks — `Toolbar.svelte`'s `toolDropdown`
	 * and `ContextBubble.svelte`'s `paletteTrigger` — and they had already
	 * drifted on the fourth item. The toolbar took `haspopup` as a PARAMETER,
	 * with a comment explaining why a name list could not work: the panel derives
	 * its own role from its DATA (`menuPanelRole(items.length)`), so the two
	 * would agree only while both catalogs are constants. The bubble hardcoded
	 * `aria-haspopup="dialog"` — correct only because its palettes happen to
	 * render `PalettePanel`, and nothing connected those two facts. A promise the
	 * two spellings cannot check is the kind this module keeps removing.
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
		 * role is computed — see `Toolbar.svelte`'s `ARIA_HASPOPUP`. */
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
		 * Unavailable. A real `disabled` attribute, so the trigger leaves the tab
		 * order and stops opening its panel — the same contract `IconToggle` and
		 * `BubbleButton` give their rows, and the same half of it a disabled row
		 * announces: the name, and that it is unavailable.
		 *
		 * It is a prop because the bubble's action row has ONE predicate for both
		 * shapes of row: a registry action declaring a `palette` rendered a bare
		 * trigger with no guard at all while its twin one branch down was disabled
		 * through `TipWrap`. Safe only while every palette id answers `false`, which
		 * `menus` being a host prop makes a configuration rather than a law.
		 *
		 * NO reason channel, and that is a decision rather than an omission: a
		 * trigger's tooltip is its visible label (see `accessibleLabel`), so the
		 * "why" cannot go there without changing what the user sees, and this
		 * component renders one button rather than a `TipWrap` proxy — whose
		 * accessible NAME comes from the tip, which is the other place it would
		 * have to go. The predicate that answers "unavailable" here is
		 * `isActionDisabled`, a boolean: it has no sentence to give, and the one
		 * caller that DOES have one (`LinkPreviewCard`, which knows the href is
		 * unsafe) renders it in its own row's tip.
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
		disabled?: boolean;
		children: Snippet;
	} = $props();

	const expanded = $derived(panel.openMenu === menuId);
</script>

<button
	type="button"
	use:panel.triggerAction={menuId}
	class={className}
	class:is-on={active || expanded}
	{disabled}
	aria-label={accessibleLabel ?? label}
	aria-expanded={expanded}
	aria-haspopup={haspopup}
	aria-keyshortcuts={keyshortcuts}
	data-tip={label}
	data-kbd={dataKbd}
	onclick={(e) => panel.toggleMenu(menuId, e.currentTarget)}
>
	{@render children()}
</button>
