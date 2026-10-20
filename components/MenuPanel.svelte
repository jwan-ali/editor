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

	// The tab stops are roving (`-1` on every row, `0` on the active one), the
	// same shape `code-block-highlight.ts` and `SlashCommandList.svelte` use:
	// a `role="menu"` is ONE tab stop, so the rows cannot each be one. Tab from
	// the trigger dismisses the panel rather than walking the rows
	// (`panelKeys` → `handleMenuKeys`), which is only deterministic when the
	// container is not a queue of tab stops being torn down in the same keydown.
	//
	// Focus-on-open is `PanelShell`'s now (`focusSelector` + `focusKey`), because
	// the shell already owns the node as a `$bindable` — this file does NOT keep a
	// second `rootEl` binding purely to hand it over, and queried the current row
	// by CLASS where `PalettePanel` queried it by ATTRIBUTE.
	//
	// `focusKey` is the panel identity. Not load-bearing from either shipped call
	// site — they render the two menus in separate `{#if}` blocks, so a
	// blockType↔align swap destroys this component and creates another. It is
	// passed because a direct consumer keeping one instance mounted across a slot
	// swap should get the refocus, and because `PalettePanel` IS one block whose
	// palette changes in place, so there the key does real work. The comment this
	// replaces argued the opposite — that the element persisted — and was wrong.
	//
	// The selector names the ONE element that is the panel's current row.
	//
	// It used to be a LIST — `'.ed-item.is-on, .ed-item[tabindex="0"]'` — with
	// the comment claiming it "falls back to the roving tab stop when nothing is
	// checked (an `activeKey` the item list does not contain). Both siblings
	// have one." Two halves of that claim were false:
	//
	//  - The two alternatives are the SAME element. `class:is-on={active}` and
	//    `tabindex={active ? 0 : -1}` are both derived from the one `active`
	//    flag, so a button that has one has the other.
	//  - The fallback cannot fire. When the `activeKey` is not in the list, NO
	//    row is active, so no row carries `is-on` and no row carries
	//    `tabindex="0"` — the selector matches nothing, and `focusPanelOnOpen`
	//    returns false, leaving a `role="menu"` panel with no tab stop.
	//
	// The siblings DO have a real fallback, which is what the comment meant:
	// `PalettePanel` names `.ed-sw[tabindex="0"]` (and `Swatches` guarantees
	// one, `isFallback` and all), and `TableGrid` names a concrete cell. This
	// panel has no such guarantee — `MenuPanel`'s items are a plain list with
	// no roving-tab-stop invariant of their own.
	//
	// So the honest selector is the ONE that always resolves, and the claim is
	// stated as it actually holds. A caller whose `activeKey` is not in the
	// list gets no focus rather than a wrong one.
	const FOCUS_SELECTOR = '.ed-item.is-on';
</script>

<!-- The role spread across popups is deliberate — see
     docs/details/editor-accessibility.md. A populated list is role="menu" (a pure
     command list); the empty state is role="dialog", because a menu may only
     contain menuitems and its empty state is a status. One shell, one role
     expression: rendering the whole panel in each branch gives the
     chrome (class, label, bind, positioning) two homes.

     The live region is a SIBLING of the panel, not a child of it, and both
     halves of that are load-bearing. Inside, it is an illegal direct child of
     `role="menu"` — a menu owns only menuitems, the exact rule
     `SlashCommandList.svelte` states verbatim and honours by sitting its
     `.sc-live` beside the menu rather than in it. It went unnoticed here
     because the region is EMPTY whenever the menu is populated, and an empty
     span is invisible in every sense a review can see.

     The obvious repair — gating the region on the same expression the role is
     — breaks the other rule, and the test that pins it is why this is written
     down: a live region and its text mounting in the same frame announce
     NOTHING, and `items` CAN go populated → empty while the panel stays
     mounted (`MenuPanel.svelte.test.ts` drives exactly that swap). Gating
     would put the region and "No options" into the accessibility tree in the
     same frame — the always-mounted rule broken, and the original bug back.

     So the region stays mounted unconditionally and only its BODY is
     conditional, and it moves out of the element that carries the role. Being a
     sibling costs nothing: `.ed-sr-only` is a 1px `position: absolute` box, and
     `PanelShell` positions and sizes off its own `use:panel.panelAction` box,
     which is unchanged.

     **What the always-mounted rule does NOT cover here, stated so the next reader
     does not credit it with more.** This region lives and dies with the PANEL, so
     an empty catalog opened by KEYBOARD — the case the rule is most often cited
     for — still announces nothing, because the region and its text enter the tree
     together. Closing that means hoisting the region to the editor shell, which is
     a different decision (one shared region for every panel) rather than a repair
     of this one. What IS repaired here, and fenced by
     `MenuPanel.svelte.test.ts`, is the swap: `items` CAN go populated -> empty
     while the panel stays mounted, and that is the case this structure exists
     for. Reachability of the un-hoisted case is low — `blockTypeItems` and
     `alignItems` are module constants — so the gap is documented rather than
     restructured. -->
<LiveRegion message={items.length === 0 ? 'No options' : ''} />
<PanelShell
	{panel}
	role={menuPanelRole(items.length)}
	{label}
	extraClass="ed-panel--menu"
	focusSelector={FOCUS_SELECTOR}
	focusKey={label}
>
	{#if items.length === 0}
		<div class="ed-item-lbl ed-item--empty" aria-hidden="true">No options</div>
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
