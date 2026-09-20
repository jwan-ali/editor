<script module lang="ts">
	import { kbShortcut } from '../state/toolbar.svelte';

	// Shortcut labels are platform-invariant per session: format once at
	// module load (same idiom as BLOCK_TYPES' `shortcut` fields) instead of
	// per toolbar instance — the rAF-coalesced refresh redraws the toolbar
	// on every keystroke while it is visible.
	const K_UNDO = kbShortcut(['Z']);
	const K_REDO = kbShortcut(['Shift', 'Z']);
	const K_BOLD = kbShortcut(['B']);
	const K_ITALIC = kbShortcut(['I']);
	const K_STRIKE = kbShortcut(['Shift', 'S']);
	const K_CODE = kbShortcut(['E']);
	const K_LINK = kbShortcut(['K']);
	const K_QUOTE = kbShortcut(['Shift', 'B']);
	const K_CODE_BLOCK = kbShortcut(['Alt', 'C']);
	const K_BULLET = kbShortcut(['Shift', '8']);
	const K_ORDERED = kbShortcut(['Shift', '7']);
	const K_DIVIDER = kbShortcut(['Alt', '-']);
	const K_FIND = kbShortcut(['F']);
</script>

<script lang="ts">
	import type { Editor } from '@tiptap/core';
	import type { Component, Snippet } from 'svelte';
	import {
		Bold,
		ChevronDown,
		Code,
		Highlighter,
		Image as ImageIcon,
		ImageOff,
		Italic,
		Link,
		List,
		ListChecks,
		ListOrdered,
		LoaderCircle,
		Minus,
		Palette,
		Quote,
		Redo2,
		Search,
		SquareCode,
		Strikethrough,
		Table2,
		RemoveFormatting,
		Undo2
	} from '@lucide/svelte';
	import type { MenuId, PanelState } from '../state/panel.svelte';
	import type { ToolbarState } from '../state/toolbar.svelte';

	let {
		panel,
		toolbar,
		withEditor,
		pickImage,
		imageUploading,
		ready
	}: {
		panel: PanelState;
		toolbar: ToolbarState;
		withEditor: (fn: (editor: Editor) => void) => void;
		pickImage: () => void;
		imageUploading: boolean;
		/** False while the tiptap chunk loads: the bar renders but is inert,
		 * so pre-mount presses cannot hit the silent no-op in `withEditor`. */
		ready: boolean;
	} = $props();
</script>

{#snippet toolButton(
	Icon: Component,
	label: string,
	active: boolean,
	disabled: boolean,
	action: () => void,
	shortcut?: string,
	toggle?: boolean
)}
	<span class="ed-tbc" data-tip={label} data-kbd={shortcut || null}>
		<button
			type="button"
			class="ed-tbb"
			class:is-on={active}
			{disabled}
			aria-label={label}
			aria-pressed={toggle ? active : undefined}
			onclick={action}
		>
			<Icon class="ed-ic"></Icon>
		</button>
	</span>
{/snippet}

{#snippet toolDropdown(
	name: MenuId,
	label: string,
	active: boolean,
	children: Snippet,
	extraClass = '',
	shortcut = ''
)}
	{@const isDialog = name !== 'blockType' && name !== 'align'}
	<button
		type="button"
		use:panel.triggerAction={name}
		class="ed-trig {extraClass}"
		class:is-on={active || panel.openMenu === name}
		aria-label={label}
		aria-expanded={panel.openMenu === name}
		aria-haspopup={isDialog ? 'dialog' : 'menu'}
		data-tip={label}
		data-kbd={shortcut || null}
		onclick={(e) => panel.toggleMenu(name, e.currentTarget)}
	>
		{@render children()}
	</button>
{/snippet}

<!-- Inert until the editor mounts (see `ready`): every action routes
     through withEditor, which is a silent no-op without an instance, so an
     enabled-looking bar would swallow clicks. `inert` (not per-button
     disabled) keeps this to one attribute and drops the bar from tab order
     and the a11y tree while loading; unsupported browsers degrade to the
     old no-op behavior. -->
<div
	class="ed-tb"
	role="toolbar"
	aria-label="Formatting"
	inert={!ready}
	onfocusin={(e) => {
		// Horizontal scroller: a keyboard-focused trigger can hide under
		// overflow — keep it in view without scrolling the page.
		const t = e.target as HTMLElement | null;
		t?.closest?.('button')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
	}}
>
	{#snippet blockTypeChildren()}<toolbar.currentBlock.icon class="ed-ic"
		></toolbar.currentBlock.icon>{toolbar.currentBlock.label}<ChevronDown class="ed-ic-s"
		></ChevronDown>{/snippet}
	{#snippet textColorChildren()}<Palette class="ed-ic"></Palette>{/snippet}
	{#snippet highlightChildren()}<Highlighter class="ed-ic"></Highlighter>{/snippet}
	{#snippet linkChildren()}<Link class="ed-ic"></Link>{/snippet}
	{#snippet alignChildren()}<toolbar.currentAlign.icon class="ed-ic"
		></toolbar.currentAlign.icon><ChevronDown class="ed-ic-s"></ChevronDown>{/snippet}
	{#snippet findChildren()}<Search class="ed-ic"></Search>{/snippet}
	{#snippet tableChildren()}<Table2 class="ed-ic"></Table2>{/snippet}
	{@render toolButton(
		Undo2,
		'Undo',
		false,
		!toolbar.tb.undo,
		() => withEditor((e) => e.chain().focus().undo().run()),
		K_UNDO
	)}
	{@render toolButton(
		Redo2,
		'Redo',
		false,
		!toolbar.tb.redo,
		() => withEditor((e) => e.chain().focus().redo().run()),
		K_REDO
	)}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolDropdown(
		'blockType',
		'Block type',
		toolbar.tb.blockType !== 'paragraph',
		blockTypeChildren,
		'ed-trig--lbl'
	)}
	{@render toolButton(
		Bold,
		'Bold',
		toolbar.tb.bold,
		false,
		() => withEditor((e) => e.chain().focus().toggleBold().run()),
		K_BOLD,
		true
	)}
	{@render toolButton(
		Italic,
		'Italic',
		toolbar.tb.italic,
		false,
		() => withEditor((e) => e.chain().focus().toggleItalic().run()),
		K_ITALIC,
		true
	)}
	{@render toolButton(
		Strikethrough,
		'Strikethrough',
		toolbar.tb.strike,
		false,
		() => withEditor((e) => e.chain().focus().toggleStrike().run()),
		K_STRIKE,
		true
	)}
	{@render toolButton(
		Code,
		'Inline code',
		toolbar.tb.code,
		false,
		() => withEditor((e) => e.chain().focus().toggleCode().run()),
		K_CODE,
		true
	)}
	{@render toolDropdown('color', 'Text color', toolbar.tb.color !== null, textColorChildren)}
	{@render toolDropdown('highlight', 'Highlight', toolbar.tb.highlight !== null, highlightChildren)}
	{@render toolDropdown('link', 'Link', toolbar.tb.link, linkChildren, '', K_LINK)}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton(
		Quote,
		'Blockquote',
		toolbar.tb.quote,
		false,
		() => withEditor((e) => e.chain().focus().toggleBlockquote().run()),
		K_QUOTE,
		true
	)}
	{@render toolButton(
		SquareCode,
		'Code block',
		toolbar.tb.codeBlock,
		false,
		() => withEditor((e) => e.chain().focus().toggleCodeBlock().run()),
		K_CODE_BLOCK,
		true
	)}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolDropdown(
		'align',
		'Align text',
		toolbar.tb.align !== 'left',
		alignChildren,
		'ed-trig--lbl'
	)}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton(
		List,
		'Bullet list',
		toolbar.tb.bulletList,
		false,
		() => withEditor((e) => e.chain().focus().toggleBulletList().run()),
		K_BULLET,
		true
	)}
	{@render toolButton(
		ListOrdered,
		'Numbered list',
		toolbar.tb.orderedList,
		false,
		() => withEditor((e) => e.chain().focus().toggleOrderedList().run()),
		K_ORDERED,
		true
	)}
	{@render toolButton(
		ListChecks,
		'Task list',
		toolbar.tb.taskList,
		false,
		() => withEditor((e) => e.chain().focus().toggleTaskList().run()),
		undefined,
		true
	)}
	{@render toolDropdown('table', 'Insert table', false, tableChildren)}
	{@render toolButton(
		Minus,
		'Divider',
		false,
		false,
		() => withEditor((e) => e.chain().focus().setHorizontalRule().run()),
		K_DIVIDER
	)}
	<span class="ed-tbc" data-tip={imageUploading ? 'Uploading image…' : 'Image'}>
		<button
			type="button"
			class="ed-tbb"
			disabled={imageUploading}
			aria-label={imageUploading ? 'Uploading image' : 'Image'}
			aria-busy={imageUploading}
			onclick={pickImage}
		>
			{#if imageUploading}
				<LoaderCircle class="ed-ic ed-spin" />
			{:else}
				<ImageIcon class="ed-ic" />
			{/if}
		</button>
	</span>
	{@render toolButton(ImageOff, 'Delete image', toolbar.tb.image, false, () =>
		withEditor((e) => e.chain().focus().deleteSelection().run())
	)}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton(RemoveFormatting, 'Clear marks and nodes', false, false, () =>
		withEditor((e) => e.chain().focus().unsetAllMarks().clearNodes().run())
	)}
	{@render toolDropdown('find', 'Find & replace', false, findChildren, '', K_FIND)}
</div>
