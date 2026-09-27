<script lang="ts">
	import { Check } from '@lucide/svelte';
	import type { Component } from 'svelte';
	import type { Editor } from '@tiptap/core';
	import type { WithEditor } from '../actions';
	import type { PanelState } from '../state/panel.svelte';
	import { ariaShortcut, kbShortcut } from '../state/toolbar.svelte';
	import { focusPanelOnOpen } from '../panel-focus';
	import PanelShell from './PanelShell.svelte';

	type MenuItem = {
		key: string;
		label: string;
		icon: Component;
		/**
		 * The shortcut's machine-readable key list, and the ONLY shortcut field.
		 * Both the visible `aria-hidden` `kbd` chip and `aria-keyshortcuts` are
		 * derived from it below, so a row cannot announce a binding its chip
		 * does not show.
		 *
		 * A separate display `shortcut` sat beside this until now, and `Toolbar`
		 * had to be rebuilt around one `SHORTCUTS` row precisely because that
		 * parallel pair could drift — the same invariant the toolbar's own
		 * `SHORTCUTS` table carries. One field makes it inexpressible here.
		 */
		keys?: readonly string[];
		action: (e: Editor) => void;
	};

	let {
		panel,
		items,
		activeKey,
		withEditor,
		label
	}: {
		panel: PanelState;
		items: readonly MenuItem[];
		activeKey: string;
		withEditor: WithEditor;
		/** Dialog/menu label — block type vs align (the empty state reads it).
		 * Required: both call sites name the panel, and a generic default would
		 * be the accessible name a screen reader announces. */
		label: string;
	} = $props();

	let rootEl: HTMLDivElement | null = $state(null);
	// Focus the active row on open so keyboard users land on the current value
	// (roving arrows take it from there). Shared conditional contract via
	// focusPanelOnOpen (same as PalettePanel/TableGrid), and the same `$effect`
	// keyed on `label`.
	//
	// The premise used to be stated as "the panel element PERSISTS while the
	// slot swaps blockType ↔ align, so an `onMount` here would leave the swap
	// without a refocus". That is NOT what `Editor.svelte` does — it renders the
	// two menus in two separate `{#if}` blocks, so a blockType↔align swap
	// destroys one component and creates the other, and the element never
	// persists. The `void label` dependency is therefore copied insurance
	// rather than load-bearing here.
	//
	// It is kept deliberately. `PalettePanel` IS one block whose `palette` prop
	// genuinely changes in place, so its version of this effect does real work,
	// and a direct consumer of `MenuPanel` that keeps one instance mounted
	// across a slot swap should get the refocus too. The comment was corrected
	// rather than the code removed because the two components are meant to
	// behave alike, and the reason the effect exists at all is the
	// "same event, two mechanisms was the drift" note below.
	//
	// The tab stops are roving (`-1` on every row, `0` on the active one), the
	// same shape `code-block-highlight.ts` and `SlashCommandList.svelte` use:
	// a `role="menu"` is ONE tab stop, so the rows cannot each be one. Tab from
	// the trigger dismisses the panel rather than walking the rows
	// (`panelKeys` → `handleMenuKeys`), which is only deterministic when the
	// container is not a queue of tab stops being torn down in the same keydown.
	$effect(() => {
		// Track the panel identity so the focus follows the swap.
		void label;
		if (!rootEl) return;
		// Fallback to the roving tab stop when nothing is checked (an activeKey
		// the item list does not contain). Both siblings have one.
		focusPanelOnOpen(rootEl, panel.openTriggerEl, '.ed-item.is-on, .ed-item[tabindex="0"]');
	});
</script>

<!-- The role spread across popups is deliberate — see docs/editor.md,
     "Accessibility conventions". A populated list is role="menu" (a pure
     command list); the empty state is role="dialog", because a menu may only
     contain menuitems and its empty state is a status. One shell, one role
     expression: the two branches used to render the whole panel twice, so the
     chrome (class, label, bind, positioning) had two homes. -->
<PanelShell
	{panel}
	role={items.length === 0 ? 'dialog' : 'menu'}
	{label}
	extraClass="ed-panel--menu"
	bind:element={rootEl}
>
	{#if items.length === 0}
		<div class="ed-item-lbl ed-item--empty" role="status">No options</div>
	{:else}
		{#each items as item (item.key)}
			{@const active = item.key === activeKey}
			<!-- Roving tabindex (see the `tabindex` line below): a `role="menu"`
			     is a single tab stop, so the rows must not each be one. -->
			<button
				type="button"
				role="menuitemradio"
				aria-checked={active}
				aria-keyshortcuts={item.keys ? ariaShortcut(item.keys) : undefined}
				class="ed-item"
				class:is-on={active}
				tabindex={active ? 0 : -1}
				onclick={() => {
					panel.closeMenu();
					withEditor(item.action);
				}}
			>
				<span aria-hidden="true" class="ed-ic-wrap"
					><item.icon class="ed-ic ed-dim"></item.icon></span
				>
				<span class="ed-item-lbl">{item.label}</span>
				{#if active}
					<span aria-hidden="true" class="ed-ic-wrap"><Check class="ed-ic"></Check></span>
				{:else}
					<span class="ed-ic-sp" aria-hidden="true"></span>
				{/if}
				{#if item.keys}
					<!-- aria-hidden: the kbd text would otherwise pollute the
					     accessible name ("Heading 1 ⌘Alt1"); the key binding
					     is exposed via aria-keyshortcuts on the button.
					     `kbShortcut` is the same platform-aware formatter the
					     toolbar's own labels use, so a row here and a button
					     there cannot spell one binding two ways. -->
					<kbd aria-hidden="true" class="ed-kbd">{kbShortcut(item.keys)}</kbd>
				{/if}
			</button>
		{/each}
	{/if}
</PanelShell>
