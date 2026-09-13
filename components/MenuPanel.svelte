<script lang="ts">
	import { Check } from '@lucide/svelte';
	import type { Component } from 'svelte';
	import type { Editor } from '@tiptap/core';
	import type { PanelState, MenuId } from '../state/panel.svelte';

	type MenuItem = {
		key: string;
		label: string;
		icon: Component;
		shortcut?: string;
		action: (e: Editor) => void;
	};

	let {
		panel,
		id,
		items,
		activeKey,
		withEditor
	}: {
		panel: PanelState;
		id: MenuId;
		items: readonly MenuItem[];
		activeKey: string;
		withEditor: (fn: (editor: Editor) => void) => void;
	} = $props();
</script>

<!-- role="menu" (not dialog): pure command list. The role spread across
	     popups is deliberate — see docs/editor.md, "Accessibility conventions". -->
<div
	class="ed-panel ed-panel--menu"
	role="menu"
	tabindex="-1"
	use:panel.panelAction={id}
	onkeydown={panel.panelKeys}
>
	{#each items as item (item.key)}
		{@const active = item.key === activeKey}
		<button
			type="button"
			role="menuitem"
			class="ed-item"
			class:is-on={active}
			onclick={() => {
				panel.closeMenu();
				withEditor(item.action);
			}}
		>
			<item.icon class="ed-ic ed-dim"></item.icon>
			<span class="ed-item-lbl">{item.label}</span>
			{#if active}
				<Check class="ed-ic"></Check>
			{:else}
				<span class="ed-ic-sp" aria-hidden="true"></span>
			{/if}
			{#if item.shortcut}
				<kbd class="ed-kbd">{item.shortcut}</kbd>
			{/if}
		</button>
	{/each}
</div>
