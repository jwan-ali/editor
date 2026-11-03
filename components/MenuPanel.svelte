<script lang="ts">
	import { Check } from '@lucide/svelte';
	import type { Component } from 'svelte';
	import type { Editor } from '@tiptap/core';
	import { runSettled, type WithEditor } from '../actions';
	import {
		PANEL_CHECKED_SELECTOR,
		menuPanelRole,
		panelFocusKey,
		type MenuId,
		type PanelState
	} from '../state/panel.svelte';
	import { MENU_EMPTY_MESSAGE } from '../constants';
	import { contextActionFailedMessage } from '../editor-menus';
	import { fireAndForget } from '../state/defer';
	import PanelShell from './PanelShell.svelte';

	type MenuItem = {
		key: string;
		label: string;
		icon: Component;
		/** No shortcut field, and the absence is the rule: the keymap binds no
		 * block-type/align chord (`Alt+1..9` is the browser's own tab switch), and a
		 * row may advertise only what is bound. See docs/details/editor-keyboard.md. */
		/** The command's RESULT is kept, and `false` is a REFUSAL — readonly, a
		 * torn-down chain, a command that declined. `runItem` is the surface that
		 * turns it into "do not close + announce", and typing this `void`
		 * discarded it, so a press that did nothing closed the panel as if it had
		 * worked. The toolbar's `cmd` returns `.run()` for the same reason. */
		action: (e: Editor) => boolean | void;
	};

	let {
		panel,
		menuId,
		items,
		activeKey,
		withEditor,
		label
	}: {
		panel: PanelState;
		/** The slot this menu OWNS, so its close can be scoped. A panel that cannot
		 * name itself can only call `closeMenu()`, which closes whatever holds the
		 * slot by the time an async dispatch settles — the shape `panelKeys` and
		 * `TableGrid` already refuse. The id is known at the `PanelSwitch` entry. */
		menuId: MenuId;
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
	// The selector names the ONE element that is the panel's current row by the
	// `aria-checked={active}` it writes — the same attribute `PalettePanel` keys
	// its focus target on (see `PANEL_CHECKED_SELECTOR`). `class:is-on` and
	// `tabindex={active ? 0 : -1}` are derived from that same flag, so a button
	// that has one has the other.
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
	// The empty-state sentence is `MENU_EMPTY_MESSAGE` (constants.ts): the live
	// region's message and the visible text below are one value, so a re-word
	// cannot reach only one of them.
	const FOCUS_SELECTOR_ACTIVE = PANEL_CHECKED_SELECTOR;
	const FOCUS_SELECTOR_FIRST = '.ed-item';
	/** The empty state, which is the only thing rendered for an empty catalog —
	 * without it a keyboard open matched nothing, so focus stayed on the trigger
	 * (outside the element whose keydown handles the arrows, Escape and Tab) and
	 * the panel was unreachable from the keyboard. */
	const FOCUS_SELECTOR_EMPTY = '.ed-item--empty';
	const focusSelector = $derived.by(() => {
		if (items.some((item) => item.key === activeKey)) return FOCUS_SELECTOR_ACTIVE;
		return items.length > 0 ? FOCUS_SELECTOR_FIRST : FOCUS_SELECTOR_EMPTY;
	});

	/** One row's dispatch, through the shared ladder: the menu closes on SUCCESS
	 * only, and a failure is announced rather than swallowed — `withEditor` folds a
	 * throw and a readonly refusal into `false`, which is indistinguishable from
	 * success once the menu is already gone. `runSettled` is the seam (never a
	 * direct `settleActionResult`, which a source fence forbids outside `actions.ts`)
	 * and `await` is what narrows its `boolean | Promise<boolean>`: the narrowing
	 * helper is deliberately not reachable from a dispatch site. See
	 * docs/details/editor-context-menus.md. */
	async function runItem(item: MenuItem) {
		// Both halves are scoped: the close by `menuId`, the announcement by
		// `openEpoch` — through `announceIfOpen`, the one statement of that rule.
		const epoch = panel.openEpoch;
		const ok = await runSettled(item.key, () => withEditor(item.action));
		// SCOPED, because the continuation outlives the press: by the time the
		// result settles the slot may belong to another panel, and an unscoped
		// close would shut that one. See `menuId`.
		if (ok) panel.closeIfMenu(menuId);
		else panel.announceIfOpen(epoch, contextActionFailedMessage(item.key));
	}

	/** The empty catalog, announced through the SHELL's always-mounted region (a
	 * region inside this panel could not speak for one that OPENED empty).
	 *
	 * Gated on the SLOT rather than latched per mount. The region lives in
	 * `Editor.svelte` and outlives this panel, so a sentence queued by a panel
	 * that has since been displaced would be spoken for its REPLACEMENT.
	 * Reading `openMenu` makes "this panel owns the slot" the condition for the
	 * announce.
	 *
	 * The GATE alone is not enough, which is what the returned retire is for: a
	 * re-run of this effect does not cancel the repaint the previous run armed
	 * (`announce` blanks, then writes on a `0`-tick timer), so a catalog that
	 * fills inside that window would still say "No options" for a panel that is
	 * no longer empty. The cleanup retires this run's own sentence — scoped by
	 * ticket in `live-message`, so it cannot cancel one another surface armed.
	 *
	 * A POPULATED panel stays out of the channel entirely: `panel.announce('')`
	 * clears `liveMessage` and cancels its repaint before it early-returns, so
	 * announcing `''` here would wipe messages the panel family had just queued. */
	$effect(() => {
		if (panel.openMenu !== menuId || items.length > 0) return;
		return panel.announce(MENU_EMPTY_MESSAGE);
	});
</script>

<!-- The role spread across popups is deliberate — see
     docs/details/editor-accessibility.md. A populated list is role="menu" (a pure
     command list); the empty state is role="dialog", because a menu may only
     contain menuitems and its empty state is a status. One shell, one role
     expression: rendering the whole panel in each branch gives the
     chrome (class, label, bind, positioning) two homes.

     ANNOUNCEMENT is the SHELL's, not this panel's: `panel.announce` above writes
     to the always-mounted region `Editor.svelte` renders, so a panel that opens
     already empty is announced too (a region mounted here could not be). The
     visible text below stays ordinary content — not `aria-hidden` — so a reader
     who explores the dialog finds it as well. -->
<PanelShell
	{panel}
	role={menuPanelRole(items.length)}
	{label}
	extraClass="ed-panel--menu"
	{focusSelector}
	focusKey={panelFocusKey(panel.openMenu, label)}
>
	{#if items.length === 0}
		<!-- NOT `aria-hidden`. The always-mounted region above covers the
		     populated → empty swap, but a panel that opens ALREADY empty
		     announces nothing (the region and its text enter the tree in the
		     same frame — see the comment on the region), so hiding this text
		     as well left a labelled dialog with no readable content. Exposing
		     it cannot double-announce: this element is not a live region, so
		     its appearance says nothing on its own. -->
		<!-- `tabindex="-1"` so the shared focus-on-open contract can put focus IN
		     the panel for an empty catalog; nothing is claimed about it being a
		     control. -->
		<div class="ed-item-lbl ed-item--empty" tabindex="-1">{MENU_EMPTY_MESSAGE}</div>
	{:else}
		{#each items as item (item.key)}
			{@const active = item.key === activeKey}
			<!-- Roving tabindex (see the `tabindex` line below): a `role="menu"`
			     is a single tab stop, so the rows must not each be one. -->
			<button
				type="button"
				role="menuitemradio"
				aria-checked={active}
				class="ed-item"
				class:is-on={active}
				tabindex={active ? 0 : -1}
				onclick={() => fireAndForget(runItem(item))}
			>
				<span aria-hidden="true" class="ed-ic-wrap"
					><item.icon class="ed-ic ed-dim"></item.icon></span
				>
				<span class="ed-item-lbl">{item.label}</span>
				{#if active}
					<span aria-hidden="true" class="ed-ic-wrap"><Check class="ed-ic"></Check></span>
				{:else}
					<span class="ed-ic ed-ic-sp" aria-hidden="true"></span>
				{/if}
			</button>
		{/each}
	{/if}
</PanelShell>
