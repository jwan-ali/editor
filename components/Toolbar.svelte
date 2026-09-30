<script module lang="ts">
	// The shortcut table is module scope so `shortcuts.test.ts` can read the
	// SAME record the buttons render their `kbd` chip and `aria-keyshortcuts`
	// from. It was instance scope, which is right for the memoized label cache
	// below and wrong for this: a fence handed its own copy of the table would
	// be asserting against a literal it typed out, so a rename that moved a
	// row would leave the test green and the button announcing the old binding.
	// Exported rather than duplicated for that reason — see the fence, which
	// presses every row and checks the document.
	//
	// One row per toolbar shortcut. BOTH halves of a shortcut — the memoized
	// display label and the `aria-keyshortcuts` value the button announces —
	// are derived from the same `keys` array by the `toolButton`/`toolDropdown`
	// snippets, so a binding cannot drift from the label shown for it.
	//
	// This replaced a `KEYS` record paired with a parallel `K` object of
	// getters, passed as two separate positional arguments at 14 call sites.
	// Nothing linked the two, so renaming a key in one was silent and the
	// button then showed the wrong `kbd` next to a wrong `aria-keyshortcuts`.
	// The paired shape the old comment claimed to mirror, `BLOCK_TYPES[].keys`,
	// is itself gone: those rows advertised `Alt+0..4`, which nothing bound, so
	// a row may carry `keys` only once the keymap actually registers it.
	export const SHORTCUTS = {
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
		TABLE: ['Alt', 'Shift', 'T'],
		FIND: ['F']
	} as const satisfies Record<string, readonly string[]>;
</script>

<script lang="ts">
	import type { WithEditor } from '../actions';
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
	import { menuPanelHasPopup, type MenuId, type PanelState } from '../state/panel.svelte';
	import type { ToolbarState } from '../state/toolbar.svelte';
	import { ariaShortcut, isPlatformReady, kbShortcut } from '../state/toolbar.svelte';
	import { ROVE_BUTTON_SELECTOR, focusEdge, isRovingNavKey, roveFocus } from '../roving';
	import { composedActiveElement } from '../menu-dom';
	import { UPLOADING_IMAGE_MESSAGE } from '../constants';
	import TipWrap from './TipWrap.svelte';

	import { focusedChain } from '../menu-dom';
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
		withEditor: WithEditor;
		pickImage: () => void;
		imageUploading: boolean;
		/** False while the tiptap chunk loads: the bar renders but is inert,
		 * so pre-mount presses cannot hit the silent no-op in `withEditor`. */
		ready: boolean;
		element?: HTMLDivElement | null;
	} = $props();

	// One label feeds all three of the Image button's attributes (tip,
	// TipWrap `label`, `aria-label`). They were three copies of the same
	// ternary in a 20-line block, and the string is announced, so a host
	// re-skin that touched one would desync the other two.
	const imageLabel = $derived(imageUploading ? UPLOADING_IMAGE_MESSAGE : 'Image');

	// Shortcut display labels, formatted lazily on first read per instance
	// and never at module load: the platform sniff must not bake the SSR
	// host's platform into client HTML — same getter idiom as BLOCK_TYPES'
	// `shortcut` getters. (It is also why this file has no other module-scope
	// state.) Each label formats once and caches: the platform cannot
	// change without a reload, and the toolbar re-renders on every caret
	// move. Plain record (not Map): no reactivity is needed.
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
	type ShortcutId = keyof typeof SHORTCUTS;

	/** The display label for a shortcut row, or null when the control has none. */
	function shortcutLabel(id: ShortcutId | undefined): string | null {
		return id ? memoShortcut(id, SHORTCUTS[id]) : null;
	}

	// APG toolbar contract: arrows move among the buttons (every button stays
	// Tab-reachable too — a single-tab-stop roving tabindex would strand
	// pointer-first users). Disabled actions are reached via their TipWrap
	// proxy spans (ROVE_BUTTON_SELECTOR) so their tips stay discoverable.
	// Home/End jump to first/last; other keys (Enter /
	// Space activate natively) pass through.
	function toolbarKeys(e: KeyboardEvent) {
		// `isRovingNavKey`, the shared key-set + modifier exemption from
		// `roving.ts` — this file already delegates the roving math itself
		// (`focusEdge` + `roveFocus`), and hand-rolling the key list next to
		// that is how the two drift. The old enumeration named the four arrows
		// and both Home/End explicitly.
		if (!isRovingNavKey(e)) return;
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
		// Composed, not `document.activeElement` — see `handleMenuKeys` in
		// roving.ts: inside a shadow root the ambient read is the shadow HOST,
		// so every arrow press would land first/last instead of advancing.
		const from = (e.target as Element | null) ?? composedActiveElement();
		roveFocus(root, ROVE_BUTTON_SELECTOR, from, dir as 1 | -1);
	}
</script>

{#snippet toolButton(
	Icon: Component | undefined,
	label: string,
	active: boolean,
	disabled: boolean,
	action: () => void,
	shortcut?: ShortcutId,
	toggle?: boolean,
	// `aria-busy` on the disabled proxy, for a control that is disabled because
	// work is IN PROGRESS rather than because it is unavailable. The Image button
	// is the only one that sets it, and it is a parameter rather than something
	// `toolButton` infers: the proxy is the only element AT can see once the
	// inner button leaves the tab order, so a busy state announced on the inner
	// button describes an element nothing can reach.
	busy?: boolean,
	// The icon, when it is not a single Component. The Image button is the only
	// control that swaps its glyph (a spinner while uploading), and it used to be
	// a hand-copied `TipWrap` + `.ed-tbb` + `aria-label` block for that reason —
	// a second home for the whole button contract, in the one file where that
	// contract is most worth having in one place. A snippet keeps the swap and
	// the sharing; the alternative (a `busy` prop on `toolButton` and a special
	// case for the Image icon) puts the uploader's state into a snippet that has
	// nothing to do with uploading.
	iconContent?: Snippet
)}
	<!-- Disabled proxy lives in TipWrap (shared wrapper so keyboard users
	     still reach the tip + label when the inner button leaves tab order).
	     `pressed` is forwarded so the proxy MIRRORS a toggle's on/off state:
	     when the inner button disables, it leaves the tab order and the proxy
	     becomes the focusable element, so without the mirror a disabled
	     toggle's state would be announced by nothing. `FindPanel` and
	     `ContextBubble` both pass it; this one computed it and dropped it. -->
	<TipWrap
		tip={label}
		kbd={shortcutLabel(shortcut)}
		{disabled}
		{label}
		{busy}
		pressed={toggle ? active : undefined}
	>
		<button
			type="button"
			class="ed-tbb"
			class:is-on={active}
			{disabled}
			aria-label={label}
			aria-pressed={toggle ? active : undefined}
			aria-keyshortcuts={shortcut ? ariaShortcut(SHORTCUTS[shortcut]) : undefined}
			onclick={action}
		>
			{#if iconContent}{@render iconContent()}{:else if Icon}<Icon class="ed-ic" aria-hidden="true"
				></Icon>{/if}
		</button>
	</TipWrap>
{/snippet}

{#snippet toolDropdown(
	name: MenuId,
	label: string,
	active: boolean,
	children: Snippet,
	extraClass = '',
	shortcut?: ShortcutId,
	accessibleLabel?: string,
	// The `aria-haspopup` this trigger promises, which must be the role the
	// panel it opens actually renders. A PARAMETER rather than a name list
	// inside: the panel derives its own role from its DATA (see
	// `menuPanelRole`), and a name list here could not know an item count — so
	// the two would agree only while both catalogs are constants. `undefined`
	// means `dialog`, the role every non-MenuPanel popup renders.
	haspopup: 'dialog' | 'menu' = 'dialog'
)}
	<!-- Only blockType/align render role="menu" (MenuPanel); color/highlight
	     (PalettePanel), link (LinkForm wrapper), find (FindPanel) and table
	     (TableGrid root) all render role="dialog" — the table's inner grid is
	     a group, but the popup root carrying the label is the dialog. Those two
	     pass the default, and the two `MenuPanel` triggers below pass
	     `menuPanelHasPopup(<its own item count>)`, so the promise and the panel
	     cannot disagree. -->
	<button
		type="button"
		use:panel.triggerAction={name}
		class="ed-trig {extraClass}"
		class:is-on={active || panel.openMenu === name}
		aria-label={accessibleLabel ?? label}
		aria-expanded={panel.openMenu === name}
		aria-haspopup={haspopup}
		aria-keyshortcuts={shortcut ? ariaShortcut(SHORTCUTS[shortcut]) : undefined}
		data-tip={label}
		data-kbd={shortcutLabel(shortcut)}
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
		// The imported selector, not a literal copy: a change to TipWrap's
		// class or tabindex would otherwise keep the arrow roving working
		// while the scroll-into-view silently stopped matching — the two
		// halves of one contract drifting, which this file refuses to allow
		// everywhere else (one `SHORTCUTS` row feeds both the kbd chip and
		// `aria-keyshortcuts`).
		t?.closest?.(ROVE_BUTTON_SELECTOR)?.scrollIntoView?.({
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
		() => withEditor((e) => focusedChain(e).undo().run()),
		'UNDO'
	)}
	{@render toolButton(
		Redo2,
		'Redo',
		false,
		!toolbar.tb.redo,
		() => withEditor((e) => focusedChain(e).redo().run()),
		'REDO'
	)}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolDropdown(
		'blockType',
		'Block type',
		toolbar.tb.blockType !== 'paragraph',
		blockTypeChildren,
		'ed-trig--lbl',
		undefined,
		`Block type: ${toolbar.currentBlock.label}`,
		menuPanelHasPopup(toolbar.blockTypeItems.length)
	)}
	{@render toolButton(
		Bold,
		'Bold',
		toolbar.tb.bold,
		false,
		() => withEditor((e) => focusedChain(e).toggleBold().run()),
		'BOLD',
		true
	)}
	{@render toolButton(
		Italic,
		'Italic',
		toolbar.tb.italic,
		false,
		() => withEditor((e) => focusedChain(e).toggleItalic().run()),
		'ITALIC',
		true
	)}
	{@render toolButton(
		Strikethrough,
		'Strikethrough',
		toolbar.tb.strike,
		false,
		() => withEditor((e) => focusedChain(e).toggleStrike().run()),
		'STRIKE',
		true
	)}
	{@render toolButton(
		Code,
		'Inline code',
		toolbar.tb.code,
		false,
		() => withEditor((e) => focusedChain(e).toggleCode().run()),
		'CODE',
		true
	)}
	{@render toolDropdown(
		'color',
		'Text color',
		toolbar.tb.color !== null,
		textColorChildren,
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
		undefined,
		toolbar.tb.highlight ? 'Highlight (active)' : 'Highlight'
	)}
	{@render toolDropdown(
		'link',
		'Link',
		toolbar.tb.link,
		linkChildren,
		'',
		'LINK',
		toolbar.tb.link ? 'Link (active)' : 'Link'
	)}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton(
		Quote,
		'Blockquote',
		toolbar.tb.quote,
		false,
		() => withEditor((e) => focusedChain(e).toggleBlockquote().run()),
		'QUOTE',
		true
	)}
	{@render toolButton(
		SquareCode,
		'Code block',
		toolbar.tb.codeBlock,
		false,
		() => withEditor((e) => focusedChain(e).toggleCodeBlock().run()),
		'CODE_BLOCK',
		true
	)}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolDropdown(
		'align',
		'Align text',
		toolbar.tb.align !== 'left',
		alignChildren,
		'ed-trig--lbl',
		undefined,
		`Align text: ${toolbar.currentAlign.label}`,
		menuPanelHasPopup(toolbar.alignItems.length)
	)}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton(
		List,
		'Bullet list',
		toolbar.tb.bulletList,
		false,
		() => withEditor((e) => focusedChain(e).toggleBulletList().run()),
		'BULLET',
		true
	)}
	{@render toolButton(
		ListOrdered,
		'Numbered list',
		toolbar.tb.orderedList,
		false,
		() => withEditor((e) => focusedChain(e).toggleOrderedList().run()),
		'ORDERED',
		true
	)}
	{@render toolButton(
		ListChecks,
		'Task list',
		toolbar.tb.taskList,
		false,
		() => withEditor((e) => focusedChain(e).toggleTaskList().run()),
		'TASK',
		true
	)}
	<!-- `Alt+Shift+T` (wired in mount-editor's keydown) reaches the same panel
	     from the document, so it belongs in SHORTCUTS like every other
	     registered binding — it was the one keymap row the record did not
	     know about, which is the drift the record exists to prevent. -->
	{@render toolDropdown('table', 'Insert table', false, tableChildren, '', 'TABLE')}
	{@render toolButton(
		Minus,
		'Divider',
		false,
		false,
		() => withEditor((e) => focusedChain(e).setHorizontalRule().run()),
		'DIVIDER'
	)}
	<!-- Shared wrapper (see TipWrap) so the uploading state stays
	     keyboard-reachable with its tip while the inner button is disabled. The
	     button itself is the shared `toolButton`, like every other control here:
	     the only thing that makes this one different is the glyph, and that is
	     what the `iconContent` parameter is for. `imageLabel` above is the single
	     source for the tip, the TipWrap label and the announced name, so the
	     "Uploading image…" string cannot reach one attribute and miss another. -->
	{#snippet imageIcon()}
		{#if imageUploading}
			<LoaderCircle class="ed-ic ed-spin" aria-hidden="true" />
		{:else}
			<ImageIcon class="ed-ic" aria-hidden="true" />
		{/if}
	{/snippet}
	{@render toolButton(
		undefined,
		imageLabel,
		false,
		imageUploading,
		pickImage,
		undefined,
		false,
		imageUploading,
		imageIcon
	)}
	{@render toolButton(ImageOff, 'Remove image', false, !toolbar.tb.image, () =>
		withEditor((e) => focusedChain(e).deleteSelection().run())
	)}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton(RemoveFormatting, 'Clear marks and nodes', false, false, () =>
		withEditor((e) => focusedChain(e).unsetAllMarks().clearNodes().run())
	)}
	{@render toolDropdown('find', 'Find & replace', false, findChildren, '', 'FIND')}
</div>
