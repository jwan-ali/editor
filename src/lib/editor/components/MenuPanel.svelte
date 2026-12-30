<script lang="ts">
	import { Check } from '@lucide/svelte';
	import type { Component } from 'svelte';
	import type { Editor } from '@tiptap/core';
	import { runSettled, type WithEditor } from '../actions';
	import {
		listPanelFocusSelector,
		menuPanelRole,
		panelFocusKey,
		type MenuId,
		type PanelState
	} from '../state/panel.svelte';
	import { contextActionFailedMessage } from '../menu-actions';
	import { fireAndForget, reportDegradation } from '../state/defer';
	import PanelShell from './PanelShell.svelte';
	import { useLabels } from '../labels-context';
	const { messages } = useLabels();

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
	// same shape `CodeLanguageMenu.svelte` and `SlashCommandList.svelte` use:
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
	// its focus target on (see `PANEL_CHECKED_SELECTOR`). `is-on` and
	// `tabindex={active ? 0 : -1}` are derived from that same flag, so a button
	// that has one has the other.
	//
	// Focus-on-open: the checked row, else the first, else the empty state. The
	// policy and both fallbacks are `state/panel.svelte.ts`'s —
	// `listPanelFocusSelector` — because this and `PalettePanel` are two panels of
	// one kind. See docs/details/editor-focus.md.
	const focusSelector = $derived(
		listPanelFocusSelector(
			items.some((item) => item.key === activeKey),
			items.length
		)
	);

	/** One row's dispatch, through the shared ladder: the menu closes on SUCCESS
	 * only, and a failure is announced with the user sentence plus reported as a
	 * DEV breadcrumb — `withEditor` folds a throw and a readonly refusal into
	 * `false`, which is indistinguishable from success once the menu is gone. `runSettled` is the seam (never a
	 * direct `settleActionResult`, which a source fence forbids outside `actions.ts`)
	 * and `await` is what narrows its `boolean | Promise<boolean>`: the narrowing
	 * helper is deliberately not reachable from a dispatch site. See
	 * docs/details/editor-context-menus.md. */
	async function runItem(item: MenuItem) {
		// Both halves are scoped by the SAME ticket: the close by `menuId` and
		// `openEpoch` (`closeIfOpen`), the announcement by `openEpoch`
		// (`announceIfOpen`). The id alone is not enough for the close — a reopen
		// of this same menu while the action settles passes the id check, which is
		// exactly the surface a stale continuation must not shut.
		const epoch = panel.openEpoch;
		const ok = await runSettled(item.key, () => withEditor(item.action, { mutating: true }));
		if (ok) panel.closeIfOpen(epoch, menuId);
		else {
			panel.announceIfOpen(epoch, messages.actionFailed);
			reportDegradation(contextActionFailedMessage(item.key));
		}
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
		return panel.announce(messages.menuEmpty);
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
		<div class="ed-item-label ed-item--empty" tabindex="-1">{messages.menuEmpty}</div>
	{:else}
		{#each items as item (item.key)}
			{const active = $derived(item.key === activeKey)}
			<!-- Roving tabindex (see the `tabindex` line below): a `role="menu"`
			     is a single tab stop, so the rows must not each be one. -->
			<button
				type="button"
				role="menuitemradio"
				aria-checked={active}
				class={['ed-item', active && 'is-on']}
				tabindex={active ? 0 : -1}
				onclick={() => fireAndForget(runItem(item))}
			>
				<span aria-hidden="true" class="ed-ic-wrap"
					><item.icon class="ed-ic ed-dim"></item.icon></span
				>
				<span class="ed-item-label">{item.label}</span>
				{#if active}
					<span aria-hidden="true" class="ed-ic-wrap"><Check class="ed-ic"></Check></span>
				{:else}
					<!-- Holds the checkmark's place, so every row stays aligned. -->
					<span class="ed-ic" aria-hidden="true"></span>
				{/if}
			</button>
		{/each}
	{/if}
</PanelShell>
