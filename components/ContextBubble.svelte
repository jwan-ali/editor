<script lang="ts">
	import type { Editor } from '@tiptap/core';
	import { Highlighter, Palette } from '@lucide/svelte';
	import type { ContextMenuStore } from '../state/context-menu.svelte';
	import type { PanelState } from '../state/panel.svelte';
	import { editorMenus, resolveMenuActions, type EditorMenusConfig } from '../editor-menus';
	import LinkForm from './LinkForm.svelte';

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

	/** Gap between the bubble and its anchor when it sits above (px); the
	 * below case anchors flush and lets the flip transform own the space. */
	const BUBBLE_GAP_PX = 8;

	// Derived at component scope (not {@const} in the {#if}) so the
	// top-level snippets below can read them; $derived caches per change.
	const actions = $derived(
		ctx.contextMenu ? resolveMenuActions(ctx.contextMenu.type, readonly, menus) : []
	);
	const isLink = $derived(ctx.contextMenu?.type === 'link');

	// Preview card, link branch: shows where a link goes before you act on it.
	// Guarded on readonly — the Edit affordance exists only in edit mode.
	// 'accumulate': a draft already typed into the form survives re-opening
	// (falls back to the hovered link's href), matching the other paths.
	function openEditForm() {
		if (readonly) return;
		void ctx.openLinkForm(ctx.contextMenu?.href ?? '', 'accumulate');
	}

	// LinkForm's Escape/Cancel/Apply routes here instead of panel.closeMenu,
	// which does not apply to the bubble.
	function closeEditForm() {
		ctx.contextLinkOpen = false;
		withEditor((ed) => ed.chain().focus().run());
	}
</script>

{#snippet editForm()}
	<!-- stopPropagation keeps the bubble's pointerdown-preventDefault
	     from stealing focus while typing in the shared form. -->
	<div
		class="ed-bubble-form"
		role="group"
		aria-label="Edit link"
		onpointerdown={(e) => e.stopPropagation()}
	>
		<LinkForm
			{panel}
			bind:linkUrl={ctx.contextLinkUrl}
			bind:linkInput={ctx.contextLinkInput}
			hasLink={isLink}
			href={ctx.contextMenu?.href ?? ''}
			compact
			{withEditor}
			onclose={closeEditForm}
		/>
	</div>
{/snippet}

{#snippet linkPreviewCard()}
	<!-- Preview card: the URL first (the information you hover for), then
	     labeled actions. -->
	<div class="ed-linkcard">
		<div class="ed-linkcard-url">
			<a href={ctx.contextMenu?.href ?? '#'} target="_blank" rel="noopener">
				{ctx.contextMenu?.href}
			</a>
		</div>
		<div class="ed-linkcard-actions">
			{#each actions as action (action.id)}
				{#if action.id !== 'editLink'}
					<button type="button" class="ed-linkcard-act" onclick={() => ctx.runMenuAction(action)}>
						{#if action.icon}<action.icon class="ed-ic"></action.icon>{/if}
						<span>{action.label}</span>
					</button>
				{/if}
			{/each}
			{#if !readonly}
				<button type="button" class="ed-linkcard-act" onclick={openEditForm}>
					<span>Edit</span>
				</button>
			{/if}
		</div>
	</div>
{/snippet}

{#snippet actionRow()}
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
{/snippet}

{#if ctx.contextMenu && actions.length > 0}
	<div
		bind:this={ctx.contextMenuEl}
		class="ed-bubble"
		class:below={ctx.contextMenu.below}
		class:ed-bubble--card={isLink && !ctx.contextLinkOpen}
		style="left: {ctx.contextMenu.x}px; top: {ctx.contextMenu.y -
			(ctx.contextMenu.below ? 0 : BUBBLE_GAP_PX)}px;"
		role="toolbar"
		aria-label="Editor actions"
		tabindex="-1"
		onpointerdown={(e) => e.preventDefault()}
	>
		{#if (ctx.contextMenu.type === 'text' || ctx.contextMenu.type === 'link') && ctx.contextLinkOpen}
			{@render editForm()}
		{:else if isLink}
			{@render linkPreviewCard()}
		{:else}
			{@render actionRow()}
		{/if}
	</div>
{/if}
