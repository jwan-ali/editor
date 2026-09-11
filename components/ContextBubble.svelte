<script lang="ts">
	import type { Editor } from '@tiptap/core';
	import { Highlighter, Palette } from '@lucide/svelte';
	import type { ContextMenuStore } from '../state/context-menu.svelte';
	import type { PanelState } from '../state/panel.svelte';
	import { editorMenus, resolveMenuActions, type EditorMenusConfig } from '../editor-menus';

	let {
		ctx,
		panel,
		readonly,
		withEditor,
		menus = editorMenus
	}: {
		ctx: ContextMenuStore;
		panel: PanelState;
		readonly: boolean;
		withEditor: (fn: (editor: Editor) => void) => void;
		menus?: EditorMenusConfig;
	} = $props();

	function applyContextLink() {
		withEditor((editor) => {
			const url = ctx.contextLinkUrl.trim();
			if (url) editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
			else editor.chain().focus().extendMarkRange('link').unsetLink().run();
		});
		ctx.contextLinkOpen = false;
	}
</script>

{#if ctx.contextMenu}
	{@const actions = resolveMenuActions(ctx.contextMenu.type, readonly, menus)}
	{#if actions.length > 0}
		<div
			bind:this={ctx.contextMenuEl}
			class="ed-bubble"
			class:below={ctx.contextMenu.below}
			style="left: {ctx.contextMenu.x}px; top: {ctx.contextMenu.y -
				(ctx.contextMenu.below ? 0 : 8)}px;"
			role="toolbar"
			aria-label="Editor actions"
			tabindex="-1"
			onpointerdown={(e) => e.preventDefault()}
		>
			{#if (ctx.contextMenu.type === 'text' || ctx.contextMenu.type === 'link') && ctx.contextLinkOpen}
				<form
					class="ed-form ed-form--ctx"
					onsubmit={(e) => {
						e.preventDefault();
						applyContextLink();
					}}
				>
					<input
						bind:this={ctx.contextLinkInput}
						bind:value={ctx.contextLinkUrl}
						placeholder="https://…"
						aria-label="Link URL"
						class="ed-in"
						onpointerdown={(e) => e.stopPropagation()}
						onkeydown={(e) => {
							if (e.key === 'Escape') {
								e.stopPropagation();
								ctx.contextLinkOpen = false;
								withEditor((ed) => ed.chain().focus().run());
							}
						}}
					/>
					<button type="submit" class="ed-btn ed-btn--sm ed-btn--outline">Apply</button>
					<button
						type="button"
						class="ed-btn ed-btn--sm ed-btn--outline"
						onclick={() => {
							ctx.contextLinkOpen = false;
							withEditor((ed) => ed.chain().focus().run());
						}}>Cancel</button
					>
				</form>
			{:else}
				<div class="ed-row">
					{#each actions as action (action.id)}
						{#if action.id.startsWith('delete') || action.id.startsWith('remove')}
							<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
						{/if}
						{#if action.palette === 'color'}
							<button
								type="button"
								use:panel.triggerAction={'ctxColor'}
								class="ed-cmb"
								class:is-active={panel.openMenu === 'ctxColor'}
								aria-label="Text color"
								aria-expanded={panel.openMenu === 'ctxColor'}
								aria-haspopup="menu"
								data-tip="Text color"
								onclick={(e) => panel.toggleMenu('ctxColor', e.currentTarget)}
							>
								<Palette class="ed-ic"></Palette>
							</button>
						{:else if action.palette === 'highlight'}
							<button
								type="button"
								use:panel.triggerAction={'ctxHighlight'}
								class="ed-cmb"
								class:is-active={panel.openMenu === 'ctxHighlight'}
								aria-label="Highlight"
								aria-expanded={panel.openMenu === 'ctxHighlight'}
								aria-haspopup="menu"
								data-tip="Highlight"
								onclick={(e) => panel.toggleMenu('ctxHighlight', e.currentTarget)}
							>
								<Highlighter class="ed-ic"></Highlighter>
							</button>
						{:else}
							<button
								type="button"
								class="ed-cmb"
								aria-label={action.label}
								data-tip={action.label}
								onclick={() => ctx.runMenuAction(action)}
							>
								{#if action.icon}<action.icon class="ed-ic"></action.icon>{/if}
							</button>
						{/if}
					{/each}
				</div>
			{/if}
		</div>
	{/if}
{/if}
