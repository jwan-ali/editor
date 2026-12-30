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
		/** No shortcut: the keymap binds none for these rows. */
		/** `false` is a REFUSAL: `runItem` then keeps the panel open and says so. */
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
		/** The slot this menu owns, so that it closes only itself. */
		menuId: MenuId;
		items: readonly MenuItem[];
		activeKey: string;
		withEditor: WithEditor;
		/** The panel's name. */
		label: string;
	} = $props();

	// A menu is one tab stop, so only the current row is in the tab order. On open the focus goes
	// to the current row, else the first, else the empty state; `PanelShell` moves it. See
	// docs/details/editor-focus.md.
	const focusSelector = $derived(
		listPanelFocusSelector(
			items.some((item) => item.key === activeKey),
			items.length
		)
	);

	/**
	 * Run a row. The menu closes only when that worked, and says so when it did not. See
	 * docs/details/editor-context-menus.md.
	 */
	async function runItem(item: MenuItem) {
		// By the epoch too: the same menu may have been opened again in the meantime.
		const epoch = panel.openEpoch;
		const ok = await runSettled(item.key, () => withEditor(item.action, { mutating: true }));
		if (ok) panel.closeIfOpen(epoch, menuId);
		else {
			panel.announceIfOpen(epoch, messages.actionFailed);
			reportDegradation(contextActionFailedMessage(item.key));
		}
	}

	/**
	 * Says that the menu is empty, through the shell's region, which is there before the panel.
	 * Only while this panel holds the slot, and taken back if rows arrive before it is spoken.
	 * Never with `''`, which would wipe what another panel is about to say.
	 */
	$effect(() => {
		if (panel.openMenu !== menuId || items.length > 0) return;
		return panel.announce(messages.menuEmpty);
	});
</script>

<!-- A menu with rows, and a dialog without: a menu may hold nothing but its items. See
     docs/details/editor-accessibility.md. -->
<PanelShell
	{panel}
	role={menuPanelRole(items.length)}
	{label}
	extraClass="ed-panel--menu"
	{focusSelector}
	focusKey={panelFocusKey(panel.openMenu, label)}
>
	{#if items.length === 0}
		<!-- Not hidden from a screen reader, which would find an empty dialog. It is no live region,
		     so nothing is said twice. -->
		<!-- Focusable, so that an empty panel can take the focus. -->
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
