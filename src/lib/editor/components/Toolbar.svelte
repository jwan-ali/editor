<script lang="ts">
	import type { WithEditor } from '../actions';
	import type { Component, Snippet } from 'svelte';
	import type { Editor } from '@tiptap/core';
	import {
		ChevronDown,
		Highlighter,
		Image as ImageIcon,
		ImageOff,
		Link,
		LoaderCircle,
		Minus,
		Palette,
		Redo2,
		Search,
		Table2,
		RemoveFormatting,
		Undo2
	} from '@lucide/svelte';
	import { menuPanelRole, type MenuId, type PanelState } from '../state/panel.svelte';
	import type { ToolbarState } from '../state/toolbar.svelte';
	import type { EditorNames } from '../names';
	import { SHORTCUTS, ariaShortcut, kbShortcut } from '../shortcuts';
	import {
		ROVE_BUTTON_SELECTOR,
		arrowAxis,
		focusEdge,
		isRovingNavKey,
		roveButtonsFromEvent
	} from '../roving';

	import { track } from '../state/track';
	import IconToggle from './IconToggle.svelte';
	import PanelTrigger from './PanelTrigger.svelte';

	import { composedElementFromEvent } from '../dom';
	import { focusedChain } from '../selection-commands';
	import { FORMATS, type FormatId } from '../formats';
	import { toolbarTabStop } from '../toolbar-tab-stop';
	import { useLabels } from '../labels-context';
	const { names, messages } = useLabels();

	// For the arrow keys and for `aria-orientation`.
	const TOOLBAR_ARROWS = 'horizontal' as const;
	let {
		panel,
		toolbar,
		withEditor,
		pickImage,
		canUploadImage = true,
		imageUploading,
		ready,
		disabled = false,
		element = $bindable<HTMLDivElement | null>(null)
	}: {
		panel: PanelState;
		toolbar: ToolbarState;
		withEditor: WithEditor;
		pickImage: () => void;
		/** `false` leaves the Image button out: there is nowhere to upload to. */
		canUploadImage?: boolean;
		imageUploading: boolean;
		/** False while the tiptap chunk loads: the bar renders but is inert,
		 * so pre-mount presses cannot hit the silent no-op in `withEditor`. */
		ready: boolean;
		/** The editor's `disabled`: the bar stays in view, inert. */
		disabled?: boolean;
		element?: HTMLDivElement | null;
	} = $props();

	/**
	 * A toolbar button's action, given only the chain step: the mounted editor, the refusal of a
	 * read-only document, the focus and `.run()` are all here, because a button that forgets one
	 * fails without a word. See docs/details/editor-accessibility.md.
	 */
	type ToolbarChain = ReturnType<Editor['chain']>;
	/**
	 * Typed to return the chain, so that a step which does not is a compile error and no dead
	 * button.
	 */
	function cmd(command: (chain: ToolbarChain) => ToolbarChain) {
		return () => withEditor((editor) => command(focusedChain(editor)).run(), { mutating: true });
	}

	/** One row per plain toggle: the bar renders each group from its list. */
	type Toggle = {
		id: keyof EditorNames['toolbarActions'];
		shortcut: keyof typeof SHORTCUTS;
		format: FormatId;
		action: () => void;
	};

	const toggle = (id: Toggle['id'], shortcut: Toggle['shortcut'], format: FormatId): Toggle => ({
		id,
		shortcut,
		format,
		action: cmd(FORMATS[format].toggle)
	});

	const MARKS = [
		toggle('bold', 'BOLD', 'bold'),
		toggle('italic', 'ITALIC', 'italic'),
		toggle('strike', 'STRIKE', 'strike'),
		toggle('inlineCode', 'CODE', 'code')
	];
	const BLOCKS = [
		toggle('blockquote', 'QUOTE', 'blockquote'),
		toggle('codeBlock', 'CODE_BLOCK', 'codeBlock')
	];
	const LISTS = [
		toggle('bulletList', 'BULLET', 'bulletList'),
		toggle('orderedList', 'ORDERED', 'orderedList'),
		toggle('taskList', 'TASK', 'taskList')
	];

	const undoAction = cmd((c) => c.undo());
	const redoAction = cmd((c) => c.redo());
	const horizontalRuleAction = cmd((c) => c.setHorizontalRule());
	const deleteAction = cmd((c) => c.deleteSelection());
	const clearMarksAction = cmd((c) => c.unsetAllMarks().clearNodes());

	// The tip only. The button's NAME stays `Image`, so that "click Image" keeps working.
	const imageTip = $derived(imageUploading ? messages.uploadingImage : undefined);

	// Formatted once: the toolbar renders on every caret move, and the platform does not change.
	type ShortcutId = keyof typeof SHORTCUTS;
	const shortcutText = $derived.by(() => {
		// The only dependency, read explicitly: it flips once, at mount.
		track(toolbar.platformReady);
		const labels: Partial<Record<ShortcutId, string>> = {};
		const aria: Partial<Record<ShortcutId, string>> = {};
		for (const id of Object.keys(SHORTCUTS) as ShortcutId[]) {
			labels[id] = kbShortcut(SHORTCUTS[id]);
			aria[id] = ariaShortcut(SHORTCUTS[id]);
		}
		return { labels, aria };
	});

	/** The display label for a shortcut row, or null when the control has none. */
	function shortcutLabel(id: ShortcutId | undefined): string | null {
		return id ? (shortcutText.labels[id] ?? null) : null;
	}

	/** The `aria-keyshortcuts` value for a shortcut row, or null when the
	 * control has none. */
	function shortcutAria(id: ShortcutId | undefined): string | null {
		return id ? (shortcutText.aria[id] ?? null) : null;
	}

	type ToolButtonArgs = {
		Icon: Component;
		/** Replaces the glyph's own class. */
		iconClass?: string;
		label: string;
		/** Only a `toggle` or a trigger can BE active. */
		active?: boolean;
		/** The eight always-live commands spelled `disabled: false`. */
		disabled?: boolean;
		/** WHY it is disabled — the tip + the proxy's description. */
		reason?: string | null;
		action: () => void;
		shortcut?: ShortcutId;
		toggle?: boolean;
		/** When it says more than the name. */
		tip?: string;
		/**
		 * Disabled because work is in progress. Announced on the proxy, the only element a screen
		 * reader can reach then.
		 */
		busy?: boolean;
	};

	// One tab stop for the whole bar, and the arrows inside it. LEFT and RIGHT only, as its
	// orientation says: up and down scroll the page.
	function toolbarKeys(e: KeyboardEvent) {
		if (!ready || disabled) {
			if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
				e.preventDefault();
				e.stopPropagation();
			}
			return;
		}
		if (!isRovingNavKey(e)) return;
		const root = e.currentTarget as HTMLElement | null;
		if (!root) return;
		// Home/End are axis-independent, so they are answered before the axis
		// test; the arrow mapping itself comes from the shared seam.
		if (e.key === 'Home' || e.key === 'End') {
			e.preventDefault();
			focusEdge(root, ROVE_BUTTON_SELECTOR, e.key === 'Home' ? 'first' : 'last');
			return;
		}
		const dir = arrowAxis(e, TOOLBAR_ARROWS);
		// Not a roving arrow FOR THIS AXIS: consumed by nobody, so the page keeps
		// its own response.
		if (dir === null) return;
		e.preventDefault();
		roveButtonsFromEvent(root, ROVE_BUTTON_SELECTOR, e, dir);
	}

	/** Bring a button that the keyboard reached into view: the bar scrolls sideways. */
	function toolbarScrollFocusedIntoView(e: FocusEvent) {
		// Also a disabled button's proxy. Composed: from inside a shadow root the target is the
		// HOST.
		const target = composedElementFromEvent(e)?.closest?.(ROVE_BUTTON_SELECTOR);
		if (!target || !element) return;
		// Never `scrollIntoView`, which would scroll the page.
		const box = element.getBoundingClientRect();
		const rect = target.getBoundingClientRect();
		if (rect.left < box.left) element.scrollLeft -= box.left - rect.left;
		else if (rect.right > box.right)
			// A button wider than the bar shows its start.
			element.scrollLeft += Math.min(rect.right - box.right, rect.left - box.left);
	}
</script>

<!-- One named object: two booleans side by side are easily swapped. -->
{#snippet toolButton({
	Icon,
	label,
	active = false,
	disabled = false,
	reason = null,
	action,
	shortcut,
	toggle,
	busy,
	tip,
	iconClass
}: ToolButtonArgs)}
	<IconToggle
		class="ed-tbb"
		{label}
		{tip}
		kbd={shortcutLabel(shortcut)}
		pressed={toggle ? active : undefined}
		{disabled}
		{reason}
		{busy}
		icon={Icon}
		{iconClass}
		ariaKeyShortcuts={shortcutAria(shortcut) ?? undefined}
		onclick={action}
	/>
{/snippet}

{#snippet toggles(list: Toggle[])}
	{#each list as item (item.id)}
		{@render toolButton({
			Icon: FORMATS[item.format].icon,
			label: names.toolbarActions[item.id],
			active: toolbar.tb[item.format],
			action: item.action,
			shortcut: item.shortcut,
			toggle: true
		})}
	{/each}
{/snippet}

{#snippet toolDropdown({
	name,
	label,
	// Defaulted for the same reason as `toolButton`'s pair: the triggers that
	// never show an active state were all spelling `active: false`.
	active = false,
	Icon,
	detail,
	extraClass = '',
	shortcut,
	accessibleLabel,
	haspopup = 'dialog'
}: {
	name: MenuId;
	label: string;
	active?: boolean;
	Icon: Component;
	/** What follows the glyph. */
	detail?: Snippet;
	/** Extra class beside `ed-trig` — `ed-trig--label` for the two triggers that show
	 * their current value. */
	extraClass?: string;
	shortcut?: ShortcutId;
	accessibleLabel?: string;
	/**
	 * The role of the panel it opens. A parameter, because a list with no items is no menu
	 * (`menuPanelRole`).
	 */
	haspopup?: 'dialog' | 'menu';
})}
	<!-- Says "(active)" for a trigger that toggles. One that shows a value names it instead, through
	     `accessibleLabel`. -->
	{const ariaLabel = $derived(accessibleLabel ?? (active ? messages.activeControl(label) : label))}
	<!-- Only the two lists are menus; every other panel is a dialog, the default. -->
	<PanelTrigger
		{panel}
		menuId={name}
		{label}
		{haspopup}
		accessibleLabel={ariaLabel}
		{active}
		class="ed-trig {extraClass}"
		keyshortcuts={shortcutAria(shortcut) ?? undefined}
		dataKbd={shortcutLabel(shortcut)}
	>
		<Icon class="ed-ic" aria-hidden="true" />{@render detail?.()}
	</PanelTrigger>
{/snippet}

<!-- Inert until the editor is there, because every action would do nothing. `aria-disabled` is for an
     engine without `inert`: the stylesheet then stops the pointer, and `toolbarKeys` the keyboard. -->
<div
	bind:this={element}
	class="ed-tb"
	role="toolbar"
	aria-label={names.toolbar}
	aria-orientation={TOOLBAR_ARROWS}
	aria-busy={ready ? undefined : true}
	aria-disabled={ready && !disabled ? undefined : 'true'}
	tabindex="-1"
	inert={!ready || disabled}
	onkeydown={toolbarKeys}
	onfocusin={toolbarScrollFocusedIntoView}
	{@attach toolbarTabStop}
>
	{#snippet chevron()}<ChevronDown class="ed-ic ed-ic--sm" aria-hidden="true" />{/snippet}
	{#snippet blockTypeDetail()}{toolbar.currentBlock.label}{@render chevron()}{/snippet}
	{@render toolButton({
		Icon: Undo2,
		label: names.toolbarActions.undo,
		disabled: !toolbar.tb.undo,
		reason: toolbar.tb.undo ? null : messages.nothingToUndo,
		action: undoAction,
		shortcut: 'UNDO'
	})}
	{@render toolButton({
		Icon: Redo2,
		label: names.toolbarActions.redo,
		disabled: !toolbar.tb.redo,
		reason: toolbar.tb.redo ? null : messages.nothingToRedo,
		action: redoAction,
		shortcut: 'REDO'
	})}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolDropdown({
		name: 'blockType',
		label: names.blockType,
		active: toolbar.tb.blockType !== 'paragraph',
		Icon: toolbar.currentBlock.icon,
		detail: blockTypeDetail,
		extraClass: 'ed-trig--label',
		accessibleLabel: `${names.blockType}: ${toolbar.currentBlock.label}`,
		haspopup: menuPanelRole(toolbar.blockTypeItems.length)
	})}
	{@render toggles(MARKS)}
	{@render toolDropdown({
		name: 'color',
		label: names.toolbarActions.textColor,
		active: toolbar.tb.color !== null,
		Icon: Palette
	})}
	{@render toolDropdown({
		name: 'highlight',
		label: names.toolbarActions.highlight,
		active: toolbar.tb.highlight !== null,
		Icon: Highlighter
	})}
	{@render toolDropdown({
		name: 'link',
		label: names.toolbarActions.link,
		active: toolbar.tb.link,
		Icon: Link,
		shortcut: 'LINK'
	})}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toggles(BLOCKS)}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolDropdown({
		name: 'align',
		label: names.align,
		active: toolbar.tb.align !== 'left',
		Icon: toolbar.currentAlign.icon,
		detail: chevron,
		extraClass: 'ed-trig--label',
		accessibleLabel: `${names.align}: ${toolbar.currentAlign.label}`,
		haspopup: menuPanelRole(toolbar.alignItems.length)
	})}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toggles(LISTS)}
	{@render toolDropdown({
		name: 'table',
		label: names.toolbarActions.insertTable,
		Icon: Table2
	})}
	{@render toolButton({
		Icon: Minus,
		label: names.toolbarActions.divider,
		action: horizontalRuleAction,
		shortcut: 'DIVIDER'
	})}
	<!-- The NAME stays "Image" while it uploads: the glyph, the tip and `aria-busy` carry the state. -->
	{#if canUploadImage}
		{@render toolButton({
			Icon: imageUploading ? LoaderCircle : ImageIcon,
			iconClass: imageUploading ? 'ed-ic ed-spin' : undefined,
			label: names.toolbarActions.image,
			tip: imageTip,
			disabled: imageUploading,
			action: pickImage,
			busy: imageUploading
		})}
	{/if}
	{@render toolButton({
		Icon: ImageOff,
		label: names.toolbarActions.removeImage,
		disabled: !toolbar.tb.image,
		reason: toolbar.tb.image ? null : messages.noImageSelected,
		action: deleteAction
	})}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton({
		Icon: RemoveFormatting,
		label: names.toolbarActions.clearFormatting,
		action: clearMarksAction
	})}
	{@render toolDropdown({
		name: 'find',
		label: names.toolbarActions.find,
		Icon: Search,
		shortcut: 'FIND'
	})}
</div>
