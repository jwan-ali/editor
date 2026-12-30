<script lang="ts">
	import { Button } from '@ja/ui';
	import type { Snippet } from 'svelte';
	import type { PanelState } from '../state/panel.svelte';
	import type { MenuId } from '../state/panel.svelte';

	/**
	 * The button that opens a panel. It registers itself with the panel, so that the focus can come
	 * back; says whether the panel is open; and names the role the panel really has (`haspopup`).
	 *
	 * `class` is the caller's, because the bubble's arrow keys find their buttons by class.
	 */
	let {
		panel,
		menuId,
		label,
		/** `'menu'` only when the panel really is one: see `menuPanelRole`. */
		haspopup = 'dialog',
		class: className,
		/** Extra state beyond "the slot holds this id" — the toolbar's own
		 * active/toggled look, which is a different question from `aria-expanded`. */
		active = false,
		/** The caller's, because it knows the platform. */
		keyshortcuts,
		dataKbd,
		/** For a name that differs from the tip. */
		accessibleLabel,
		/**
		 * The tip, or `null` for none: inside a `TipWrap` this button's own would win, and hide why
		 * it is disabled.
		 */
		dataTip = undefined,
		/**
		 * Really `disabled`, so out of the tab order. Why is for the caller to say, in a `TipWrap`.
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
		// `null` too, which the shortcut helpers return.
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
	/** A mark that is on and a panel that is open look the same. */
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
