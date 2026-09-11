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
	import type { PanelState } from '../state/panel.svelte';
	import type { ToolbarState } from '../state/toolbar.svelte';

	let {
		panel,
		toolbar,
		readonly: _readonly = false,
		withEditor,
		pickImage,
		imageUploading,
		kbShortcut
	}: {
		panel: PanelState;
		toolbar: ToolbarState;
		readonly?: boolean;
		withEditor: (fn: (editor: Editor) => void) => void;
		pickImage: () => void;
		imageUploading: boolean;
		kbShortcut: (keys: string[]) => string;
	} = $props();
</script>

{#snippet toolButton(
	Icon: Component,
	label: string,
	active: boolean,
	disabled: boolean,
	action: () => void,
	shortcut?: string
)}
	<span class="ed-tbc" data-tip={label} data-kbd={shortcut || null}>
		<button
			type="button"
			class="ed-tbb"
			class:is-on={active}
			{disabled}
			aria-label={label}
			aria-pressed={active}
			onclick={action}
		>
			<Icon class="ed-ic"></Icon>
		</button>
	</span>
{/snippet}

{#snippet toolDropdown(
	name: PanelState['openMenu'] extends infer T ? T : never,
	label: string,
	active: boolean,
	children: Snippet,
	extraClass = '',
	shortcut = ''
)}
	<!-- Svelte's use: expects `(node, params)`; cast to avoid overload mismatch for triggerAction -->
	<button
		type="button"
		use:panel.triggerAction={name as never}
		class="ed-trig {extraClass}"
		class:is-on={active || panel.openMenu === name}
		aria-expanded={panel.openMenu === name}
		aria-haspopup="menu"
		data-tip={label}
		data-kbd={shortcut || null}
		onclick={(e) => panel.toggleMenu(name as never, e.currentTarget)}
	>
		{@render children()}
	</button>
{/snippet}

<div class="ed-tb">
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
		kbShortcut(['Z'])
	)}
	{@render toolButton(
		Redo2,
		'Redo',
		false,
		!toolbar.tb.redo,
		() => withEditor((e) => e.chain().focus().redo().run()),
		kbShortcut(['Shift', 'Z'])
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
		kbShortcut(['B'])
	)}
	{@render toolButton(
		Italic,
		'Italic',
		toolbar.tb.italic,
		false,
		() => withEditor((e) => e.chain().focus().toggleItalic().run()),
		kbShortcut(['I'])
	)}
	{@render toolButton(
		Strikethrough,
		'Strikethrough',
		toolbar.tb.strike,
		false,
		() => withEditor((e) => e.chain().focus().toggleStrike().run()),
		kbShortcut(['Shift', 'S'])
	)}
	{@render toolButton(
		Code,
		'Inline code',
		toolbar.tb.code,
		false,
		() => withEditor((e) => e.chain().focus().toggleCode().run()),
		kbShortcut(['E'])
	)}
	{@render toolDropdown('color', 'Text color', toolbar.tb.color !== null, textColorChildren)}
	{@render toolDropdown('highlight', 'Highlight', toolbar.tb.highlight !== null, highlightChildren)}
	{@render toolDropdown('link', 'Link', toolbar.tb.link, linkChildren, '', kbShortcut(['K']))}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton(
		Quote,
		'Blockquote',
		toolbar.tb.quote,
		false,
		() => withEditor((e) => e.chain().focus().toggleBlockquote().run()),
		kbShortcut(['Shift', 'B'])
	)}
	{@render toolButton(
		SquareCode,
		'Code block',
		toolbar.tb.codeBlock,
		false,
		() => withEditor((e) => e.chain().focus().toggleCodeBlock().run()),
		kbShortcut(['Alt', 'C'])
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
		kbShortcut(['Shift', '8'])
	)}
	{@render toolButton(
		ListOrdered,
		'Numbered list',
		toolbar.tb.orderedList,
		false,
		() => withEditor((e) => e.chain().focus().toggleOrderedList().run()),
		kbShortcut(['Shift', '7'])
	)}
	{@render toolButton(ListChecks, 'Task list', toolbar.tb.taskList, false, () =>
		withEditor((e) => e.chain().focus().toggleTaskList().run())
	)}
	{@render toolDropdown('table', 'Insert table', panel.openMenu === 'table', tableChildren)}
	{@render toolButton(
		Minus,
		'Divider',
		false,
		false,
		() => withEditor((e) => e.chain().focus().setHorizontalRule().run()),
		kbShortcut(['Alt', '-'])
	)}
	{@render toolButton(ImageIcon, 'Image', false, imageUploading, pickImage)}
	{@render toolButton(ImageOff, 'Remove image', toolbar.tb.image, false, () =>
		withEditor((e) => e.chain().focus().deleteSelection().run())
	)}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton(RemoveFormatting, 'Clear formatting', false, false, () =>
		withEditor((e) => e.chain().focus().unsetAllMarks().clearNodes().run())
	)}
	{@render toolDropdown(
		'find',
		'Find & replace',
		panel.openMenu === 'find',
		findChildren,
		'',
		kbShortcut(['F'])
	)}
</div>
