<script lang="ts">
	import { onMount } from 'svelte';
	import { Check } from '@lucide/svelte';
	import type { Component } from 'svelte';
	import type { Editor } from '@tiptap/core';
	import type { PanelState } from '../state/panel.svelte';
	import { ariaShortcut } from '../state/toolbar.svelte';
	import { focusPanelOnOpen } from '../panel-focus';
	import PanelShell from './PanelShell.svelte';

	type MenuItem = {
		key: string;
		label: string;
		icon: Component;
		shortcut?: string;
		/** Machine-readable shortcut for `aria-keyshortcuts` (see `ariaShortcut`). */
		keys?: readonly string[];
		action: (e: Editor) => void;
	};

	let {
		panel,
		items,
		activeKey,
		withEditor,
		label = 'Formatting options'
	}: {
		panel: PanelState;
		items: readonly MenuItem[];
		activeKey: string;
		/** Dispatch + read seam (mirrors `actions.withEditor`: void → boolean, value → value|false). */
		withEditor: <T>(fn: (editor: Editor) => T) => T | boolean;
		/** Dialog/menu label — block type vs align (the empty state reads it). */
		label?: string;
	} = $props();

	let rootEl: HTMLDivElement | null = $state(null);
	// Focus the active row on open so keyboard users land on the current
	// value (roving arrows take it from there). onMount, not $effect: the
	// panel unmounts on close so this can never re-run, and the effect's only
	// reads (`rootEl`, `panel.openTriggerEl`) are both settled by mount.
	// Shared conditional contract via focusPanelOnOpen (same as
	// PalettePanel/TableGrid). PalettePanel keeps an $effect because it also
	// tracks `label` for the color↔highlight swap.
	onMount(() => {
		focusPanelOnOpen(rootEl, panel.openTriggerEl, '.ed-item.is-on');
	});
</script>

<!-- role="menu" (not dialog): pure command list. The role spread across
     popups is deliberate — see docs/editor.md, "Accessibility conventions".
     Empty state renders as a dialog (not a menu containing a status — a
     menu may only contain menuitems, same rule as the slash popup). -->
{#if items.length === 0}
	<PanelShell {panel} role="dialog" {label} extraClass="ed-panel--menu" bind:element={rootEl}>
		<div class="ed-item-lbl ed-item--empty" role="status">No options</div>
	</PanelShell>
{:else}
	<PanelShell {panel} role="menu" {label} extraClass="ed-panel--menu" bind:element={rootEl}>
		{#each items as item (item.key)}
			{@const active = item.key === activeKey}
			<button
				type="button"
				role="menuitemradio"
				aria-checked={active}
				aria-keyshortcuts={item.keys ? ariaShortcut(item.keys) : undefined}
				class="ed-item"
				class:is-on={active}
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
				{#if item.shortcut}
					<!-- aria-hidden: the kbd text would otherwise pollute the
					     accessible name ("Heading 1 ⌘Alt1"); the key binding
					     is exposed via aria-keyshortcuts on the button. -->
					<kbd aria-hidden="true" class="ed-kbd">{item.shortcut}</kbd>
				{/if}
			</button>
		{/each}
	</PanelShell>
{/if}
