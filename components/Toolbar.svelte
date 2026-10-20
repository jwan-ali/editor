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
	// Do not mirror `BLOCK_TYPES[].keys` here: those rows advertised `Alt+0..4`,
	// which nothing bound, so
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
	import type { Editor } from '@tiptap/core';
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
	import { ARIA_HASPOPUP, type MenuId, type PanelState } from '../state/panel.svelte';
	import type { ToolbarState } from '../state/toolbar.svelte';
	import { ariaShortcut, kbShortcut } from '../state/toolbar.svelte';
	import {
		ROVE_BUTTON_SELECTOR,
		arrowAxis,
		focusEdge,
		isRovingNavKey,
		roveButtonsFromEvent
	} from '../roving';

	// The bar's axis, named once so `toolbarKeys` and the container's
	// `aria-orientation` below are visibly the same decision rather than two that
	// happen to agree today.
	const TOOLBAR_ARROWS = 'horizontal' as const;
	import { UPLOADING_IMAGE_MESSAGE } from '../constants';
	import IconToggle from './IconToggle.svelte';
	import PanelTrigger from './PanelTrigger.svelte';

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

	/**
	 * A toolbar button's action, as a bare tiptap command.
	 *
	 * Fourteen buttons in this file each wrote the whole composition —
	 * `action: () => withEditor((e) => focusedChain(e).toggleBold().run())` — and
	 * the repetition was not harmless tidiness. Three policies are welded into that
	 * one expression:
	 *
	 *   - `withEditor`, which drops the press while the editor has not mounted (the
	 *     silent no-op `ready` exists to make visible);
	 *   - `focusedChain`, whose whole job is to make the module's focus policy
	 *     greppable rather than a property of one line;
	 *   - `.run()`, the only place the chain is committed.
	 *
	 * Any of the three can be dropped at one site and the button still compiles,
	 * still type-checks, and fails silently in the way that policy prevents. A bare
	 * `chain()` loses the focus policy; a missing `.run()` builds a chain and
	 * discards it; dropping `withEditor` runs a command against a null editor.
	 * Restating the triple fourteen times is fourteen chances to spell one of them
	 * differently, which is the "a duplicated definition is a shared definition
	 * that has not been written yet" rule in its most literal form.
	 *
	 * `cmd` takes the chain step rather than a finished closure, so a call site
	 * cannot smuggle its own `.run()` in the middle of the chain:
	 * `cmd((c) => c.toggleBold())`. That also makes the multi-command case
	 * (`unsetAllMarks().clearNodes()`) read as the chain it is instead of as two
	 * nested callbacks.
	 *
	 * `ToolbarChain` is `ReturnType<Editor['chain']>`, derived the way
	 * `menu-dom.ts`'s `focusedChain` derives its own return type, because tiptap
	 * does not export a `Chain` type by that name — `Editor['chain']` is the one
	 * spelling that cannot go stale against a tiptap upgrade, and the alternative
	 * (hand-writing the chain's shape) is exactly the duplication this helper
	 * removes one level down. `WithEditor` is generic, so `Parameters<WithEditor>`
	 * cannot reach the editor type: the concrete `Editor` is imported instead.
	 */
	type ToolbarChain = ReturnType<Editor['chain']>;
	function cmd(command: (chain: ToolbarChain) => unknown) {
		return () => withEditor((editor) => (command(focusedChain(editor)) as ToolbarChain).run());
	}

	/**
	 * The toolbar's ACTIONS, built ONCE per instance rather than per render.
	 *
	 * The thirteen `cmd((c) => c.undo())` calls were written in the TEMPLATE, so
	 * every caret tick — the toolbar re-renders on each one — allocated the
	 * inner arrow AND the closure `cmd` returns, for each of the thirteen. That
	 * is twenty-six short-lived allocations per keystroke for a set of handlers
	 * that never change.
	 *
	 * They are hoisted because they CAN be: `cmd` closes over `withEditor` and
	 * `focusedChain`, both of which are stable for the instance's life. The
	 * toolbar's own rules say the same about the other identities in this file —
	 * `PanelShell`'s "an inline closure is a new identity on every render" note
	 * and `toolbarKeys` being "a named function rather than an inline arrow" —
	 * and this was the one place the rule did not reach.
	 *
	 * `aria-keyshortcuts` and the visible `kbd` chip read the same `SHORTCUTS`
	 * table, so the two are one fact — and one memo answers both.
	 */
	const undoAction = cmd((c) => c.undo());
	const redoAction = cmd((c) => c.redo());
	const boldAction = cmd((c) => c.toggleBold());
	const italicAction = cmd((c) => c.toggleItalic());
	const strikeAction = cmd((c) => c.toggleStrike());
	const codeAction = cmd((c) => c.toggleCode());
	const quoteAction = cmd((c) => c.toggleBlockquote());
	const codeBlockAction = cmd((c) => c.toggleCodeBlock());
	const bulletListAction = cmd((c) => c.toggleBulletList());
	const orderedListAction = cmd((c) => c.toggleOrderedList());
	const taskListAction = cmd((c) => c.toggleTaskList());
	const horizontalRuleAction = cmd((c) => c.setHorizontalRule());
	const deleteAction = cmd((c) => c.deleteSelection());
	const clearMarksAction = cmd((c) => c.unsetAllMarks().clearNodes());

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
	/**
	 * The `aria-keyshortcuts` values, cached the SAME way.
	 *
	 * `ariaShortcut` is the machine-readable TWIN of `kbShortcut` — the same
	 * `SHORTCUTS` table, the same platform, one answer in display form and one
	 * in machine form — and the display half was memoized while this half was
	 * not. So fifteen shortcut-bearing controls each called it on every render,
	 * and each call allocated three times over (`keys.map(…)`, the `[mod,
	 * …parts]` array, and the `join`).
	 *
	 * The toolbar re-renders on every caret tick, so that is roughly seventy
	 * short-lived allocations per keystroke for a value that cannot change
	 * until the platform does.
	 */
	const ariaCache: Record<string, string> = {};
	let cachedPlatformReady = false;
	function memoShortcut(key: string, keys: readonly string[]): string {
		// THIS editor's flag, not a page-level one: with the signal at module scope
		// a second editor on the page invalidated this toolbar's cached labels.
		const ready = toolbar.platformReady;
		if (ready !== cachedPlatformReady) {
			for (const cacheKey of Object.keys(labelCache)) delete labelCache[cacheKey];
			for (const cacheKey of Object.keys(ariaCache)) delete ariaCache[cacheKey];
			cachedPlatformReady = ready;
		}
		// NOT cached while the platform is unknown, and NOT answered here either:
		// `kbShortcut`'s default formatter already reads the platform flag and
		// returns the neutral label until `markPlatformReady`, so a local
		// `'Ctrl+' + keys.join('+')` was a SECOND answer to one question — and the
		// worse one, because it ran before the formatter and so overrode the
		// `formatter` seam `kbShortcut` documents for the whole pre-mount window.
		// Delegating makes the formatter the only place a label is spelled.
		if (!ready) return kbShortcut(keys);
		return (labelCache[key] ??= kbShortcut(keys));
	}
	/**
	 * The machine-readable twin, cached on the same terms.
	 *
	 * `ariaShortcut` reads the same platform flag `kbShortcut` does — the
	 * `Meta` vs `Control` choice — so the SAME cache-invalidation applies, and
	 * the two are cleared together above. A separate cache with its own
	 * invalidation would be a second answer to "is the platform known yet".
	 */
	function memoAriaShortcut(key: string, keys: readonly string[]): string {
		const ready = toolbar.platformReady;
		if (!ready) return ariaShortcut(keys);
		return (ariaCache[key] ??= ariaShortcut(keys));
	}
	type ShortcutId = keyof typeof SHORTCUTS;

	/** The display label for a shortcut row, or null when the control has none. */
	function shortcutLabel(id: ShortcutId | undefined): string | null {
		return id ? memoShortcut(id, SHORTCUTS[id]) : null;
	}

	/** The `aria-keyshortcuts` value for a shortcut row, or null when the
	 * control has none. */
	function shortcutAria(id: ShortcutId | undefined): string | null {
		return id ? memoAriaShortcut(id, SHORTCUTS[id]) : null;
	}

	// APG toolbar contract: arrows move among the buttons (every button stays
	// Tab-reachable too — a single-tab-stop roving tabindex would strand
	// pointer-first users). Disabled actions are reached via their TipWrap
	// proxy spans (ROVE_BUTTON_SELECTOR) so their tips stay discoverable.
	// Home/End jump to first/last; other keys (Enter /
	// Space activate natively) pass through.
	//
	// LEFT/RIGHT only, matching the `aria-orientation="horizontal"` the container
	// declares. It used to `preventDefault()` all four arrows and step ±1 in DOM
	// order, which made ArrowUp/ArrowDown move HORIZONTALLY and — being consumed
	// — took page scrolling away from a keyboard user with focus in the bar. That
	// matters here because the editor sits inside a tall scrollable card. The
	// axis is not spelled here: `arrowAxis` is the one mapping, so the axis this
	// consumes and the axis the container declares cannot drift apart.
	function toolbarKeys(e: KeyboardEvent) {
		// `isRovingNavKey`, the shared key-set + modifier exemption from
		// `roving.ts` — this file already delegates the roving math itself
		// (`focusEdge` + `roveFocus`), and hand-rolling the key list next to
		// that is how the two drift. An enumeration naming the arrows
		// and both Home/End explicitly.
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
		// its own response. `preventDefault()` used to sit ABOVE this test.
		if (dir === null) return;
		e.preventDefault();
		// `roveButtonsFromEvent`, which owns BOTH the item filter and the origin
		// rule. Spelling the origin here —
		// `(e.target as Element | null) ?? composedActiveElement()` — is
		// byte-identical to `handleMenuKeys` in `roving.ts`, and a comment citing
		// that file does not make them one. Two
		// copies of the origin rule, and the comment described behaviour the
		// operator did not have: at a shadow boundary `e.target` is the retargeted
		// HOST (non-null), so the composed fallback never ran and every arrow press
		// landed first/last instead of advancing. One call, one rule.
		roveButtonsFromEvent(root, ROVE_BUTTON_SELECTOR, e, dir);
	}

	/**
	 * Horizontal scroller: a keyboard-focused trigger can hide under overflow —
	 * keep it in view without scrolling the page.
	 *
	 * A named function, not an inline arrow, for the reason `PanelShell.svelte`
	 * states for its own bindings and `ContextBubble.svelte` states for
	 * `bubbleFocusIn`: an inline closure is a NEW IDENTITY on every render, and
	 * this bar re-renders on every caret tick — so Svelte rewrapped the DOM
	 * listener each time, on the one element whose whole job is to own listeners.
	 * `toolbarKeys` immediately above is hoisted for exactly this.
	 */
	function toolbarScrollFocusedIntoView(e: FocusEvent) {
		// The imported selector, not a literal copy: a change to TipWrap's class
		// or tabindex would otherwise keep the arrow roving working while the
		// scroll-into-view silently stopped matching — the two halves of one
		// contract drifting, which this file refuses to allow everywhere else (one
		// `SHORTCUTS` row feeds both the kbd chip and `aria-keyshortcuts`).
		//
		// It must include the TipWrap disabled proxy
		// (`span.ed-tbc[tabindex="0"]`), not just buttons: disabled
		// Undo/Redo/Remove-image are exactly the controls that overflow, and they
		// are the ones Tab lands on.
		const t = e.target as HTMLElement | null;
		t?.closest?.(ROVE_BUTTON_SELECTOR)?.scrollIntoView?.({
			inline: 'nearest',
			block: 'nearest'
		});
	}
</script>

<!--
	NINE POSITIONAL PARAMETERS became one named object, for the same reason
	`IconToggle` takes its class as a parameter: the Image button's call site was
	`toolButton(undefined, imageLabel, false, imageUploading, pickImage, undefined,
	false, imageUploading, imageIcon)` — two `undefined` placeholders to reach
	slots 7 and 8, which are BOTH booleans sitting next to each other. Swapping
	`toggle` and `busy` compiles, reads plausibly, and the failure is "the spinner
	proxy stops mirroring its busy state" with nothing to catch it.

	An object does not make that mistake impossible — a reader can still put
	`toggle` where `busy` belongs — but it makes the INTENT legible at the call
	site, and it is the only form where skipping an optional (`shortcut`) does not
	mean writing `undefined` in its place.
-->
{#snippet toolButton({
	Icon,
	label,
	active,
	disabled,
	action,
	shortcut,
	toggle,
	busy,
	iconContent
}: {
	Icon?: Component;
	label: string;
	active: boolean;
	disabled: boolean;
	action: () => void;
	shortcut?: ShortcutId;
	toggle?: boolean;
	/**
	 * `aria-busy` on the disabled proxy, for a control that is disabled because
	 * work is IN PROGRESS rather than because it is unavailable. The Image button
	 * is the only one that sets it, and it is a parameter rather than something
	 * `toolButton` infers: the proxy is the only element AT can see once the
	 * inner button leaves the tab order, so a busy state announced on the inner
	 * button describes an element nothing can reach.
	 */
	busy?: boolean;
	/**
	 * The icon, when it is not a single Component. The Image button is the only
	 * control that swaps its glyph (a spinner while uploading), and a hand-copied
	 * `TipWrap` + `.ed-tbb` + `aria-label` block for it would be
	 * a second home for the whole button contract, in the one file where that
	 * contract is most worth having in one place. A snippet keeps the swap and
	 * the sharing; the alternative (a `busy` prop on `toolButton` and a special
	 * case for the Image icon) puts the uploader's state into a snippet that has
	 * nothing to do with uploading.
	 */
	iconContent?: Snippet;
})}
	<!-- `IconToggle`, not a hand-written `TipWrap` + button. This block WAS a
	     second home for the whole button contract, in the one file where that
	     contract is most worth having in one place — and the part it re-spelled
	     is the MIRROR: `class:is-on` beside `aria-pressed`, written by hand at
	     every site, which is the one thing that has to agree BY CONSTRUCTION.
	     `IconToggle` is that one place now.

	     `busy` is the Image button's `aria-busy` on the disabled PROXY — it is a
	     `TipWrap` prop, so it forwards through `IconToggle` rather than becoming
	     a tenth thing this component has to know about: it is the same proxy
	     contract, one level down. -->
	<IconToggle
		class="ed-tbb"
		{label}
		kbd={shortcutLabel(shortcut)}
		pressed={toggle ? active : undefined}
		{disabled}
		{busy}
		{iconContent}
		icon={Icon}
		ariaKeyShortcuts={shortcutAria(shortcut) ?? undefined}
		onclick={action}
	/>
{/snippet}

<!-- Same reason as `toolButton`: an object, so the three ADJACENT optionals
     (`extraClass`, `shortcut`, `accessibleLabel`) are named at the call site
     rather than reached by position. `toolDropdown('table', 'Insert table', false,
     tableChildren, '', 'TABLE')` has to spell an empty string to reach `shortcut`,
     and the empty string is not obviously "no modifier class" at a glance. -->
{#snippet toolDropdown({
	name,
	label,
	active,
	children,
	extraClass = '',
	shortcut,
	accessibleLabel,
	haspopup = 'dialog'
}: {
	name: MenuId;
	label: string;
	active: boolean;
	children: Snippet;
	/** Extra class beside `ed-trig` — `ed-trig--lbl` for the two triggers whose
	 * children already carry visible text. */
	extraClass?: string;
	shortcut?: ShortcutId;
	accessibleLabel?: string;
	/**
	 * The `aria-haspopup` this trigger promises, which must be the role the panel
	 * it opens actually renders. A PARAMETER rather than a name list inside: the
	 * panel derives its own role from its DATA (see `menuPanelRole`), and a name
	 * list here could not know an item count — so the two would agree only while
	 * both catalogs are constants. Defaults to `dialog`, the role every
	 * non-MenuPanel popup renders.
	 */
	haspopup?: 'dialog' | 'menu';
})}
	<!-- `PanelTrigger` owns the `triggerAction` / `aria-expanded` / `toggleMenu`
	     quadruple and the `haspopup` promise; this snippet supplies the name, the
	     class, the shortcut pair and the glyph. The bubble's own trigger rendered
	     the same four attributes separately and had already drifted on
	     `haspopup` — the toolbar parameterised it, the bubble hardcoded it. -->
	<!-- Only blockType/align render role="menu" (MenuPanel); color/highlight
	     (PalettePanel), link (LinkForm wrapper), find (FindPanel) and table
	     (TableGrid root) all render role="dialog" — the table's inner grid is
	     a group, but the popup root carrying the label is the dialog. Those two
	     pass the default, and the two `MenuPanel` triggers below pass
	     `ARIA_HASPOPUP(<its own item count>)`, so the promise and the panel
	     cannot disagree. -->
	<PanelTrigger
		{panel}
		menuId={name}
		{label}
		{haspopup}
		{accessibleLabel}
		{active}
		class="ed-trig {extraClass}"
		keyshortcuts={shortcutAria(shortcut) ?? undefined}
		dataKbd={shortcutLabel(shortcut)}
	>
		{@render children()}
	</PanelTrigger>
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
	onfocusin={toolbarScrollFocusedIntoView}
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
	{@render toolButton({
		Icon: Undo2,
		label: 'Undo',
		active: false,
		disabled: !toolbar.tb.undo,
		action: undoAction,
		shortcut: 'UNDO'
	})}
	{@render toolButton({
		Icon: Redo2,
		label: 'Redo',
		active: false,
		disabled: !toolbar.tb.redo,
		action: redoAction,
		shortcut: 'REDO'
	})}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolDropdown({
		name: 'blockType',
		label: 'Block type',
		active: toolbar.tb.blockType !== 'paragraph',
		children: blockTypeChildren,
		extraClass: 'ed-trig--lbl',
		accessibleLabel: `Block type: ${toolbar.currentBlock.label}`,
		haspopup: ARIA_HASPOPUP(toolbar.blockTypeItems.length)
	})}
	{@render toolButton({
		Icon: Bold,
		label: 'Bold',
		active: toolbar.tb.bold,
		disabled: false,
		action: boldAction,
		shortcut: 'BOLD',
		toggle: true
	})}
	{@render toolButton({
		Icon: Italic,
		label: 'Italic',
		active: toolbar.tb.italic,
		disabled: false,
		action: italicAction,
		shortcut: 'ITALIC',
		toggle: true
	})}
	{@render toolButton({
		Icon: Strikethrough,
		label: 'Strikethrough',
		active: toolbar.tb.strike,
		disabled: false,
		action: strikeAction,
		shortcut: 'STRIKE',
		toggle: true
	})}
	{@render toolButton({
		Icon: Code,
		label: 'Inline code',
		active: toolbar.tb.code,
		disabled: false,
		action: codeAction,
		shortcut: 'CODE',
		toggle: true
	})}
	{@render toolDropdown({
		name: 'color',
		label: 'Text color',
		active: toolbar.tb.color !== null,
		children: textColorChildren,
		accessibleLabel: toolbar.tb.color ? 'Text color (active)' : 'Text color'
	})}
	{@render toolDropdown({
		name: 'highlight',
		label: 'Highlight',
		active: toolbar.tb.highlight !== null,
		children: highlightChildren,
		accessibleLabel: toolbar.tb.highlight ? 'Highlight (active)' : 'Highlight'
	})}
	{@render toolDropdown({
		name: 'link',
		label: 'Link',
		active: toolbar.tb.link,
		children: linkChildren,
		shortcut: 'LINK',
		accessibleLabel: toolbar.tb.link ? 'Link (active)' : 'Link'
	})}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton({
		Icon: Quote,
		label: 'Blockquote',
		active: toolbar.tb.quote,
		disabled: false,
		action: quoteAction,
		shortcut: 'QUOTE',
		toggle: true
	})}
	{@render toolButton({
		Icon: SquareCode,
		label: 'Code block',
		active: toolbar.tb.codeBlock,
		disabled: false,
		action: codeBlockAction,
		shortcut: 'CODE_BLOCK',
		toggle: true
	})}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolDropdown({
		name: 'align',
		label: 'Align text',
		active: toolbar.tb.align !== 'left',
		children: alignChildren,
		extraClass: 'ed-trig--lbl',
		accessibleLabel: `Align text: ${toolbar.currentAlign.label}`,
		haspopup: ARIA_HASPOPUP(toolbar.alignItems.length)
	})}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton({
		Icon: List,
		label: 'Bullet list',
		active: toolbar.tb.bulletList,
		disabled: false,
		action: bulletListAction,
		shortcut: 'BULLET',
		toggle: true
	})}
	{@render toolButton({
		Icon: ListOrdered,
		label: 'Numbered list',
		active: toolbar.tb.orderedList,
		disabled: false,
		action: orderedListAction,
		shortcut: 'ORDERED',
		toggle: true
	})}
	{@render toolButton({
		Icon: ListChecks,
		label: 'Task list',
		active: toolbar.tb.taskList,
		disabled: false,
		action: taskListAction,
		shortcut: 'TASK',
		toggle: true
	})}
	<!-- `Alt+Shift+T` (wired in mount-editor's keydown) reaches the same panel
	     from the document, so it belongs in SHORTCUTS like every other
	     registered binding — it was the one keymap row the record did not
	     know about, which is the drift the record exists to prevent. -->
	{@render toolDropdown({
		name: 'table',
		label: 'Insert table',
		active: false,
		children: tableChildren,
		shortcut: 'TABLE'
	})}
	{@render toolButton({
		Icon: Minus,
		label: 'Divider',
		active: false,
		disabled: false,
		action: horizontalRuleAction,
		shortcut: 'DIVIDER'
	})}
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
	{@render toolButton({
		Icon: undefined,
		label: imageLabel,
		active: false,
		disabled: imageUploading,
		action: pickImage,
		toggle: false,
		busy: imageUploading,
		iconContent: imageIcon
	})}
	{@render toolButton({
		Icon: ImageOff,
		label: 'Remove image',
		active: false,
		disabled: !toolbar.tb.image,
		action: deleteAction
	})}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton({
		Icon: RemoveFormatting,
		label: 'Clear marks and nodes',
		active: false,
		disabled: false,
		action: clearMarksAction
	})}
	{@render toolDropdown({
		name: 'find',
		label: 'Find & replace',
		active: false,
		children: findChildren,
		shortcut: 'FIND'
	})}
</div>
