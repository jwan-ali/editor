<script module lang="ts">
	// No module state: shortcut labels format per instance (see below) through
	// the lazy platform sniff, so SSR never bakes the server's platform into
	// client HTML.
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
	import { ariaShortcut, isPlatformReady, kbShortcut } from '../state/toolbar.svelte';
	import { ROVE_BUTTON_SELECTOR, focusEdge, roveFocus } from '../roving';
	import TipWrap from './TipWrap.svelte';

	let {
		panel,
		toolbar,
		withEditor,
		pickImage,
		imageUploading,
		ready,
		element = $bindable<HTMLDivElement | null>(null)
	}: {
		panel: PanelState;
		toolbar: ToolbarState;
		/** Dispatch + read seam (mirrors `actions.withEditor`: void → boolean, value → value|false). */
		withEditor: <T>(fn: (editor: Editor) => T) => T | boolean;
		pickImage: () => void;
		imageUploading: boolean;
		/** False while the tiptap chunk loads: the bar renders but is inert,
		 * so pre-mount presses cannot hit the silent no-op in `withEditor`. */
		ready: boolean;
		element?: HTMLDivElement | null;
	} = $props();

	// Shortcut display labels, formatted lazily on first read per instance
	// (not once at module load): the platform sniff must not bake the SSR
	// host's platform into client HTML — same getter idiom as BLOCK_TYPES'
	// `shortcut` getters. Each label formats once and caches: the platform
	// cannot change without a reload, and the toolbar re-renders on every
	// caret move. `keys` doubles as the `aria-keyshortcuts` source via
	// `ariaShortcut`.
	// Plain record (not Map): no reactivity is needed — the platform cannot
	// change without a reload — and this keeps the module free of extra imports.
	const labelCache: Record<string, string> = {};
	let cachedPlatformReady = false;
	function memoShortcut(key: string, keys: readonly string[]): string {
		const ready = isPlatformReady();
		if (ready !== cachedPlatformReady) {
			for (const cacheKey of Object.keys(labelCache)) delete labelCache[cacheKey];
			cachedPlatformReady = ready;
		}
		if (!ready) return 'Ctrl+' + keys.join('+');
		return (labelCache[key] ??= kbShortcut(keys));
	}
	// Single source for both halves of a shortcut: the memoized display label
	// (`K.X`) and the `aria-keyshortcuts` value (`KEYS.X`) that `toolButton`
	// receives. They used to be written out twice per button with no type or
	// lint link, so changing the binding drifted the visible label away from
	// what the button announced. Same shape as `BLOCK_TYPES[].keys` +
	// `.shortcut`.
	const KEYS = {
		UNDO: ['Z'],
		REDO: ['Shift', 'Z'],
		BOLD: ['B'],
		ITALIC: ['I'],
		STRIKE: ['Shift', 'S'],
		CODE: ['E'],
		LINK: ['K'],
		QUOTE: ['Shift', 'B'],
		CODE_BLOCK: ['Alt', 'C'],
		BULLET: ['Shift', '8'],
		ORDERED: ['Shift', '7'],
		TASK: ['Shift', '9'],
		DIVIDER: ['Alt', '-'],
		FIND: ['F']
	} as const satisfies Record<string, readonly string[]>;
	const K = {
		get UNDO() {
			return memoShortcut('UNDO', KEYS.UNDO);
		},
		get REDO() {
			return memoShortcut('REDO', KEYS.REDO);
		},
		get BOLD() {
			return memoShortcut('BOLD', KEYS.BOLD);
		},
		get ITALIC() {
			return memoShortcut('ITALIC', KEYS.ITALIC);
		},
		get STRIKE() {
			return memoShortcut('STRIKE', KEYS.STRIKE);
		},
		get CODE() {
			return memoShortcut('CODE', KEYS.CODE);
		},
		get LINK() {
			return memoShortcut('LINK', KEYS.LINK);
		},
		get QUOTE() {
			return memoShortcut('QUOTE', KEYS.QUOTE);
		},
		get CODE_BLOCK() {
			return memoShortcut('CODE_BLOCK', KEYS.CODE_BLOCK);
		},
		get BULLET() {
			return memoShortcut('BULLET', KEYS.BULLET);
		},
		get ORDERED() {
			return memoShortcut('ORDERED', KEYS.ORDERED);
		},
		get TASK() {
			return memoShortcut('TASK', KEYS.TASK);
		},
		get DIVIDER() {
			return memoShortcut('DIVIDER', KEYS.DIVIDER);
		},
		get FIND() {
			return memoShortcut('FIND', KEYS.FIND);
		}
	};

	// APG toolbar contract: arrows move among the buttons (every button stays
	// Tab-reachable too — a single-tab-stop roving tabindex would strand
	// pointer-first users). Disabled actions are reached via their TipWrap
	// proxy spans (ROVE_BUTTON_SELECTOR) so their tips stay discoverable.
	// Home/End jump to first/last; other keys (Enter /
	// Space activate natively) pass through.
	function toolbarKeys(e: KeyboardEvent) {
		if (
			e.key !== 'ArrowRight' &&
			e.key !== 'ArrowLeft' &&
			e.key !== 'ArrowDown' &&
			e.key !== 'ArrowUp' &&
			e.key !== 'Home' &&
			e.key !== 'End'
		) {
			return;
		}
		if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
		const root = e.currentTarget as HTMLElement | null;
		if (!root) return;
		e.preventDefault();
		if (e.key === 'Home' || e.key === 'End') {
			// Same filtered set as the arrow path (disabled/hidden skipped,
			// TipWrap proxies included).
			focusEdge(root, ROVE_BUTTON_SELECTOR, e.key === 'Home' ? 'first' : 'last');
			return;
		}
		const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
		roveFocus(root, ROVE_BUTTON_SELECTOR, document.activeElement, dir as 1 | -1);
	}
</script>

{#snippet toolButton(
	Icon: Component,
	label: string,
	active: boolean,
	disabled: boolean,
	action: () => void,
	shortcut?: string,
	toggle?: boolean,
	keys?: readonly string[]
)}
	<!-- Disabled proxy lives in TipWrap (shared wrapper so keyboard users
	     still reach the tip + label when the inner button leaves tab order). -->
	<TipWrap tip={label} kbd={shortcut || null} {disabled} {label}>
		<button
			type="button"
			class="ed-tbb"
			class:is-on={active}
			{disabled}
			aria-label={label}
			aria-pressed={toggle ? active : undefined}
			aria-keyshortcuts={keys ? ariaShortcut(keys) : undefined}
			onclick={action}
		>
			<Icon class="ed-ic" aria-hidden="true"></Icon>
		</button>
	</TipWrap>
{/snippet}

{#snippet toolDropdown(
	name: MenuId,
	label: string,
	active: boolean,
	children: Snippet,
	extraClass = '',
	shortcut = '',
	keys?: readonly string[],
	accessibleLabel?: string
)}
	<!-- Only blockType/align render role="menu" (MenuPanel); color/highlight
	     (PalettePanel), link (LinkForm wrapper), find (FindPanel) and table
	     (TableGrid root) all render role="dialog" — the table's inner grid is
	     a group, but the popup root carrying the label is the dialog. -->
	{@const isDialog = name !== 'blockType' && name !== 'align'}
	<button
		type="button"
		use:panel.triggerAction={name}
		class="ed-trig {extraClass}"
		class:is-on={active || panel.openMenu === name}
		aria-label={accessibleLabel ?? label}
		aria-expanded={panel.openMenu === name}
		aria-haspopup={isDialog ? 'dialog' : 'menu'}
		aria-keyshortcuts={keys ? ariaShortcut(keys) : undefined}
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
	bind:this={element}
	class="ed-tb"
	role="toolbar"
	aria-label="Formatting"
	aria-orientation="horizontal"
	tabindex="-1"
	inert={!ready}
	onkeydown={toolbarKeys}
	onfocusin={(e) => {
		// Horizontal scroller: a keyboard-focused trigger can hide under
		// overflow — keep it in view without scrolling the page. The selector
		// must include the TipWrap disabled proxy (`span.ed-tbc[tabindex="0"]`),
		// not just buttons: disabled Undo/Redo/Remove-image are exactly the
		// controls that overflow, and they are the ones Tab lands on.
		const t = e.target as HTMLElement | null;
		t?.closest?.('button, .ed-tbc[tabindex="0"]')?.scrollIntoView?.({
			inline: 'nearest',
			block: 'nearest'
		});
	}}
>
	{#snippet blockTypeChildren()}<toolbar.currentBlock.icon class="ed-ic" aria-hidden="true"
		></toolbar.currentBlock.icon>{toolbar.currentBlock.label}<ChevronDown
			class="ed-ic-s"
			aria-hidden="true"
		></ChevronDown>{/snippet}
	{#snippet textColorChildren()}<Palette class="ed-ic" aria-hidden="true"></Palette>{/snippet}
	{#snippet highlightChildren()}<Highlighter class="ed-ic" aria-hidden="true"
		></Highlighter>{/snippet}
	{#snippet linkChildren()}<Link class="ed-ic" aria-hidden="true"></Link>{/snippet}
	{#snippet alignChildren()}<toolbar.currentAlign.icon class="ed-ic" aria-hidden="true"
		></toolbar.currentAlign.icon><ChevronDown class="ed-ic-s" aria-hidden="true"
		></ChevronDown>{/snippet}
	{#snippet findChildren()}<Search class="ed-ic" aria-hidden="true"></Search>{/snippet}
	{#snippet tableChildren()}<Table2 class="ed-ic" aria-hidden="true"></Table2>{/snippet}
	{@render toolButton(
		Undo2,
		'Undo',
		false,
		!toolbar.tb.undo,
		() => withEditor((e) => e.chain().focus().undo().run()),
		K.UNDO,
		undefined,
		KEYS.UNDO
	)}
	{@render toolButton(
		Redo2,
		'Redo',
		false,
		!toolbar.tb.redo,
		() => withEditor((e) => e.chain().focus().redo().run()),
		K.REDO,
		undefined,
		KEYS.REDO
	)}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolDropdown(
		'blockType',
		'Block type',
		toolbar.tb.blockType !== 'paragraph',
		blockTypeChildren,
		'ed-trig--lbl',
		'',
		undefined,
		`Block type: ${toolbar.currentBlock.label}`
	)}
	{@render toolButton(
		Bold,
		'Bold',
		toolbar.tb.bold,
		false,
		() => withEditor((e) => e.chain().focus().toggleBold().run()),
		K.BOLD,
		true,
		KEYS.BOLD
	)}
	{@render toolButton(
		Italic,
		'Italic',
		toolbar.tb.italic,
		false,
		() => withEditor((e) => e.chain().focus().toggleItalic().run()),
		K.ITALIC,
		true,
		KEYS.ITALIC
	)}
	{@render toolButton(
		Strikethrough,
		'Strikethrough',
		toolbar.tb.strike,
		false,
		() => withEditor((e) => e.chain().focus().toggleStrike().run()),
		K.STRIKE,
		true,
		KEYS.STRIKE
	)}
	{@render toolButton(
		Code,
		'Inline code',
		toolbar.tb.code,
		false,
		() => withEditor((e) => e.chain().focus().toggleCode().run()),
		K.CODE,
		true,
		KEYS.CODE
	)}
	{@render toolDropdown(
		'color',
		'Text color',
		toolbar.tb.color !== null,
		textColorChildren,
		'',
		'',
		undefined,
		toolbar.tb.color ? 'Text color (active)' : 'Text color'
	)}
	{@render toolDropdown(
		'highlight',
		'Highlight',
		toolbar.tb.highlight !== null,
		highlightChildren,
		'',
		'',
		undefined,
		toolbar.tb.highlight ? 'Highlight (active)' : 'Highlight'
	)}
	{@render toolDropdown(
		'link',
		'Link',
		toolbar.tb.link,
		linkChildren,
		'',
		K.LINK,
		KEYS.LINK,
		toolbar.tb.link ? 'Link (active)' : 'Link'
	)}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton(
		Quote,
		'Blockquote',
		toolbar.tb.quote,
		false,
		() => withEditor((e) => e.chain().focus().toggleBlockquote().run()),
		K.QUOTE,
		true,
		KEYS.QUOTE
	)}
	{@render toolButton(
		SquareCode,
		'Code block',
		toolbar.tb.codeBlock,
		false,
		() => withEditor((e) => e.chain().focus().toggleCodeBlock().run()),
		K.CODE_BLOCK,
		true,
		KEYS.CODE_BLOCK
	)}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolDropdown(
		'align',
		'Align text',
		toolbar.tb.align !== 'left',
		alignChildren,
		'ed-trig--lbl',
		'',
		undefined,
		`Align text: ${toolbar.currentAlign.label}`
	)}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton(
		List,
		'Bullet list',
		toolbar.tb.bulletList,
		false,
		() => withEditor((e) => e.chain().focus().toggleBulletList().run()),
		K.BULLET,
		true,
		KEYS.BULLET
	)}
	{@render toolButton(
		ListOrdered,
		'Numbered list',
		toolbar.tb.orderedList,
		false,
		() => withEditor((e) => e.chain().focus().toggleOrderedList().run()),
		K.ORDERED,
		true,
		KEYS.ORDERED
	)}
	{@render toolButton(
		ListChecks,
		'Task list',
		toolbar.tb.taskList,
		false,
		() => withEditor((e) => e.chain().focus().toggleTaskList().run()),
		K.TASK,
		true,
		KEYS.TASK
	)}
	{@render toolDropdown('table', 'Insert table', false, tableChildren)}
	{@render toolButton(
		Minus,
		'Divider',
		false,
		false,
		() => withEditor((e) => e.chain().focus().setHorizontalRule().run()),
		K.DIVIDER,
		undefined,
		KEYS.DIVIDER
	)}
	<!-- Shared wrapper (see TipWrap) so the uploading state stays
	     keyboard-reachable with its tip while the inner button is disabled. -->
	<TipWrap
		tip={imageUploading ? 'Uploading image…' : 'Image'}
		disabled={imageUploading}
		label={imageUploading ? 'Uploading image…' : 'Image'}
	>
		<button
			type="button"
			class="ed-tbb"
			disabled={imageUploading}
			aria-label={imageUploading ? 'Uploading image…' : 'Image'}
			aria-busy={imageUploading}
			onclick={pickImage}
		>
			{#if imageUploading}
				<LoaderCircle class="ed-ic ed-spin" aria-hidden="true" />
			{:else}
				<ImageIcon class="ed-ic" aria-hidden="true" />
			{/if}
		</button>
	</TipWrap>
	{@render toolButton(ImageOff, 'Remove image', false, !toolbar.tb.image, () =>
		withEditor((e) => e.chain().focus().deleteSelection().run())
	)}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton(RemoveFormatting, 'Clear marks and nodes', false, false, () =>
		withEditor((e) => e.chain().focus().unsetAllMarks().clearNodes().run())
	)}
	{@render toolDropdown('find', 'Find & replace', false, findChildren, '', K.FIND, KEYS.FIND)}
</div>
