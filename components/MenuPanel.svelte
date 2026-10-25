<script lang="ts">
	import { Check } from '@lucide/svelte';
	import type { Component } from 'svelte';
	import type { Editor } from '@tiptap/core';
	import type { WithEditor } from '../actions';
	import { menuPanelRole, type PanelState } from '../state/panel.svelte';
	import { ariaShortcut, kbShortcut } from '../state/toolbar.svelte';
	import LiveRegion from './LiveRegion.svelte';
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

	// The tab stops are roving (`-1` on every row, `0` on the active one), the
	// same shape `code-block-highlight.ts` and `SlashCommandList.svelte` use:
	// a `role="menu"` is ONE tab stop, so the rows cannot each be one. Tab from
	// the trigger dismisses the panel rather than walking the rows
	// (`panelKeys` → `handleMenuKeys`), which is only deterministic when the
	// container is not a queue of tab stops being torn down in the same keydown.
	//
	// Focus-on-open is `PanelShell`'s now (`focusSelector` + `focusKey`), because
	// the shell already owns the node as a `$bindable` — this file does NOT keep a
	// second `rootEl` binding purely to hand it over.
	//
	// `focusKey` is the panel identity, passed because a consumer keeping one
	// instance mounted across a slot swap should get the refocus, and because
	// `PalettePanel` IS one block whose palette changes in place.
	//
	// The selector names the ONE element that is the panel's current row:
	// `class:is-on={active}` and `tabindex={active ? 0 : -1}` are both derived
	// from the one `active` flag, so a button that has one has the other.
	//
	// What an UNKNOWN `activeKey` gets is the FIRST row, and it used to get no
	// focus at all — which read as "better than a wrong row" and was worse. The
	// panel's keydown lives on the panel element, so a keyboard open that focused
	// nothing left focus on the trigger, outside it: the menu was open and none of
	// its keys reached it, and the only way in was to Tab, which the menu treats
	// as a dismissal. This is reachable without a malformed host config — a
	// toolbar trigger whose own active state is momentarily unknown (a `menus`
	// prop swapped mid-open) passes an empty `activeKey` against a populated list.
	// A first row is not a claim about which one is current: `aria-checked` and
	// the roving tab stop still say nothing is, and the row is only where focus
	// starts (`handleMenuKeys` roves from there).
	// ONE copy of the empty-state sentence: it is the live region's message and
	// the visible text below, and two literals are how a re-word reaches one of
	// them — the announced sentence and the readable one then disagree, which is
	// invisible to every test that reads only the DOM text.
	const EMPTY_MESSAGE = 'No options';
	const FOCUS_SELECTOR_ACTIVE = '.ed-item.is-on';
	const FOCUS_SELECTOR_FIRST = '.ed-item';
	const focusSelector = $derived(
		items.some((item) => item.key === activeKey) ? FOCUS_SELECTOR_ACTIVE : FOCUS_SELECTOR_FIRST
	);
</script>

<!-- The role spread across popups is deliberate — see
     docs/details/editor-accessibility.md. A populated list is role="menu" (a pure
     command list); the empty state is role="dialog", because a menu may only
     contain menuitems and its empty state is a status. One shell, one role
     expression: rendering the whole panel in each branch gives the
     chrome (class, label, bind, positioning) two homes.

     The live region is a SIBLING of the panel, not a child of it, and both
     halves of that are load-bearing. Inside, it is an illegal direct child of
     `role="menu"`; and gating the region on the same expression the role uses
     would put the region and "No options" into the accessibility tree in the
     same frame, which announces NOTHING. So the region stays mounted
     unconditionally and only its BODY is conditional.

     What the always-mounted rule does NOT cover here, stated so the next reader
     does not credit it with more: this region lives and dies with the PANEL, so
     an empty catalog opened by KEYBOARD still announces nothing, because the
     region and its text enter the tree together. Closing that means hoisting the
     region to the editor shell — a different decision rather than a repair of
     this one. What IS repaired here, and fenced by `MenuPanel.svelte.test.ts`,
     is the swap: `items` CAN go populated -> empty while the panel stays mounted.
     The opened-empty case is covered from the other side: the visible text below
     is ordinary content (not `aria-hidden`), so a reader who explores the dialog
     finds it even though nothing announced it. -->
<LiveRegion message={items.length === 0 ? EMPTY_MESSAGE : ''} />
<PanelShell
	{panel}
	role={menuPanelRole(items.length)}
	{label}
	extraClass="ed-panel--menu"
	{focusSelector}
	focusKey={label}
>
	{#if items.length === 0}
		<!-- NOT `aria-hidden`. The always-mounted region above covers the
		     populated → empty swap, but a panel that opens ALREADY empty
		     announces nothing (the region and its text enter the tree in the
		     same frame — see the comment on the region), so hiding this text
		     as well left a labelled dialog with no readable content. Exposing
		     it cannot double-announce: this element is not a live region, so
		     its appearance says nothing on its own. -->
		<div class="ed-item-lbl ed-item--empty">{EMPTY_MESSAGE}</div>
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
