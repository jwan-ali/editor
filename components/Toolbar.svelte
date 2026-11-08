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
	import type { EditorLabels, ToolbarActionLabelId } from '../types';
	import { SHORTCUTS, ariaShortcut, kbShortcut } from '../state/toolbar.svelte';
	import {
		ROVE_BUTTON_SELECTOR,
		arrowAxis,
		focusEdge,
		isRovingNavKey,
		roveButtonsFromEvent
	} from '../roving';

	import {
		ALIGN_LABEL,
		BLOCK_TYPE_LABEL,
		PALETTE_LABELS,
		UPLOADING_IMAGE_MESSAGE
	} from '../constants';
	import { track } from '../state/track';
	import IconToggle from './IconToggle.svelte';
	import PanelTrigger from './PanelTrigger.svelte';

	import { focusedChain } from '../menu-dom';

	// The bar's axis, named once so `toolbarKeys` and the container's
	// `aria-orientation` below are visibly the same decision rather than two that
	// happen to agree today.
	const TOOLBAR_ARROWS = 'horizontal' as const;
	let {
		panel,
		toolbar,
		withEditor,
		pickImage,
		imageUploading,
		ready,
		label = 'Editor toolbar',
		labels,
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
		/** The toolbar's accessible name (`HostProps.labels.toolbar`). A prop
		 * rather than a constant because two editors on one page are otherwise
		 * two identically-named toolbars, and because a localised host cannot
		 * reach a literal here. */
		label?: string;
		/**
		 * The two SURFACE names this bar composes into a trigger name
		 * (`blockType`, `align`). Control names stay at their sites — see
		 * `EditorLabels`' boundary note — but a trigger that owns a panel carries
		 * that panel's name, so the host override has to reach it too.
		 */
		labels?: EditorLabels;
		element?: HTMLDivElement | null;
	} = $props();

	/**
	 * A toolbar button's action, as a bare tiptap command.
	 *
	 * Four policies are welded into that one expression: `withEditor` (drops the
	 * press before the editor mounts), its `{ mutating: true }` (refuses the
	 * press on a non-editable document), `focusedChain` (the focus policy), and
	 * `.run()` (the only place the chain is committed). Any of the four can be
	 * dropped at one site and the button still compiles and fails silently, so
	 * the set is stated once here rather than per call site — which is how the
	 * readonly half was missing from all twenty-two commands at once, inert only
	 * because the bar is not rendered in view mode.
	 *
	 * `cmd` takes the chain STEP rather than a finished closure, so a call site
	 * cannot smuggle in its own `.run()`. See docs/details/editor-accessibility.md.
	 */
	type ToolbarChain = ReturnType<Editor['chain']>;
	/**
	 * The callback returns the chain, and the TYPE says so.
	 *
	 * With an `unknown` return the compiler accepted anything, and the `as
	 * ToolbarChain` cast laundered it: a call site that returned a non-chain
	 * (`cmd((c) => { c.toggleBold(); })`, or any command whose return type
	 * changed) type-checked, passed `svelte-check` and `lint`, and then threw
	 * `… .run is not a function` INSIDE the click handler — with no status row,
	 * so the button silently did nothing and the only trace was a console line.
	 * Typing the return removes the cast and makes a bad call site a compile
	 * error.
	 */
	function cmd(command: (chain: ToolbarChain) => ToolbarChain) {
		return () => withEditor((editor) => command(focusedChain(editor)).run(), { mutating: true });
	}

	/**
	 * The toolbar's ACTIONS, built ONCE per instance rather than per render.
	 *
	 * They are hoisted for ONE reason: `cmd` welds three policies into one
	 * expression (see docs/details/editor-accessibility.md), and thirteen inline
	 * copies in the template are thirteen places to spell the triple differently.
	 * `cmd` closes over `withEditor` and `focusedChain`, both stable for the
	 * instance's life, so building them here costs nothing.
	 *
	 * This block used to claim a second reason — that a handler written in the
	 * TEMPLATE cost "twenty-six allocations per keystroke". It does not: Svelte
	 * compiles an event prop to a listener attached ONCE at element creation
	 * whose body calls the current handler at dispatch, so a template arrow is
	 * never rebuilt on a caret tick. The per-render allocation that does exist is
	 * the `{@render}` argument object, a getter re-read once per field — so
	 * tabulating the twenty-two call sites would save a few dozen nursery
	 * objects per keystroke while costing the bar the shape where every control
	 * is one readable line. Refused on that basis, per `docs/editor.md`'s rule
	 * that a refused finding's accounting belongs in the docstring.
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

	// The Image button's NAME is `'Image'` and stays that way while it uploads.
	//
	// It used to swap to `UPLOADING_IMAGE_MESSAGE` (`'Uploading image…'`), which
	// made a transient STATE the control's identity: the name changed twice per
	// upload, voice control's "click Image" stopped matching, and the state was
	// already carried twice over (`aria-busy` on the disabled proxy, and the
	// tip). The rule the rest of the module states for a disabled or busy
	// control — "the reason rides in the TIP, never in the name" — applies to a
	// status sentence for the same reason; the slash palette's sibling constant
	// already keeps the noun (`'Image (uploading…)'`).
	const imageTip = $derived(imageUploading ? UPLOADING_IMAGE_MESSAGE : undefined);

	// The two SURFACE names, from the host's `labels` — the SAME defaults
	// `PanelSwitch` passes the panels these triggers open, so the trigger and the
	// panel it owns (including the composed `"<name>: <value>"` label) read one
	// source. Before this the bar hard-coded them and a host renaming
	// `labels.blockType` renamed the dialog while its trigger stayed English.
	const blockTypeLabel = $derived(labels?.blockType ?? BLOCK_TYPE_LABEL);
	const alignLabel = $derived(labels?.align ?? ALIGN_LABEL);

	// The bar's CONTROL names, from the host's `labels.toolbarActions` — the half
	// of the seam the two SURFACE keys above never covered, which is why a host
	// could rename the block-type dialog and still get `Bold` in English beside
	// it. Read during render, so a post-mount `labels` swap reaches the buttons
	// like every other optional prop.
	const act = (id: ToolbarActionLabelId, fallback: string): string =>
		labels?.toolbarActions?.[id] ?? fallback;

	// Shortcut text, formatted ONCE per platform state rather than per render.
	// The toolbar re-renders on every caret tick, and a per-render `kbShortcut`
	// call allocated three times over for a value that cannot change until the
	// platform does. One `$derived` over THIS editor's `platformReady` flag is the
	// whole memo; the formatter itself still answers the neutral (`Ctrl+…`) form
	// for the pre-mount window, so a label is spelled in exactly one place.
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

	/**
	 * The glyph slot of a toolbar control: a single `Component` OR `iconContent`,
	 * never neither and never both.
	 *
	 * Two independent optional properties made a call site with neither compile
	 * and render a blank button, and one with both silently prefer the snippet.
	 * The union is what the Image control already meant: it passes `iconContent`
	 * (the spinner swap) and nothing else.
	 */
	type ToolIconSlot =
		{ Icon: Component; iconContent?: never } | { iconContent: Snippet; Icon?: never };

	/**
	 * `toolButton`'s arguments as ONE named object rather than nine positional
	 * parameters — see the snippet's header for the call site that motivated it.
	 *
	 * Defaulted fields are documented as such here, next to the type, so the
	 * snippet below is destructuring only. A defaulted field is one the plain
	 * commands used to spell as `active: false` at nine sites to prove it.
	 */
	type ToolButtonArgs = ToolIconSlot & {
		label: string;
		/** Only a `toggle` or a trigger can BE active. */
		active?: boolean;
		/** The eight always-live commands spelled `disabled: false`. */
		disabled?: boolean;
		action: () => void;
		shortcut?: ShortcutId;
		toggle?: boolean;
		/** The tip when it says more than the name — the Image button's upload
		 * state. Omitted (not passed as `undefined`) everywhere else, so the tip
		 * still defaults to the label in `IconToggle`. */
		tip?: string;
		/**
		 * `aria-busy` on the disabled proxy, for a control that is disabled because
		 * work is IN PROGRESS rather than because it is unavailable. The Image button
		 * is the only one that sets it, and it is a parameter rather than something
		 * `toolButton` infers: the proxy is the only element AT can see once the
		 * inner button leaves the tab order, so a busy state announced on the inner
		 * button describes an element nothing can reach.
		 */
		busy?: boolean;
	};

	// APG toolbar contract: arrows move among the buttons (every button stays
	// Tab-reachable too — a single-tab-stop roving tabindex would strand
	// pointer-first users). Disabled actions are reached via their TipWrap
	// proxy spans (ROVE_BUTTON_SELECTOR) so their tips stay discoverable.
	// Home/End jump to first/last; other keys (Enter /
	// Space activate natively) pass through.
	//
	// LEFT/RIGHT only, matching the `aria-orientation="horizontal"` the container
	// declares: ArrowUp/ArrowDown must not move HORIZONTALLY, and consuming them
	// would take page scrolling away from a keyboard user with focus in the bar.
	// That matters here because the editor sits inside a tall scrollable card.
	// The axis is not spelled here: `arrowAxis` is the one mapping, so the axis
	// this consumes and the axis the container declares cannot drift apart.
	function toolbarKeys(e: KeyboardEvent) {
		if (!ready) {
			if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
				e.preventDefault();
				e.stopPropagation();
			}
			return;
		}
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
		// its own response.
		if (dir === null) return;
		e.preventDefault();
		// `roveButtonsFromEvent`, which owns BOTH the item filter and the origin
		// rule. Spelling the origin here —
		// `(e.target as Element | null) ?? composedActiveElement()` — is
		// byte-identical to `handleMenuKeys` in `roving.ts`, and a comment citing
		// that file does not make them one. Two copies of the origin rule, and the
		// comment described behaviour the operator did not have: at a shadow
		// boundary `e.target` is the retargeted HOST (non-null), so the composed
		// fallback never ran and every arrow press landed first/last instead of
		// advancing. One call, one rule.
		roveButtonsFromEvent(root, ROVE_BUTTON_SELECTOR, e, dir);
	}

	/**
	 * Horizontal scroller: a keyboard-focused trigger can hide under overflow —
	 * keep it in view without scrolling the page.
	 *
	 * A named function because the body carries the reason for its selector, and
	 * because `toolbarKeys` above is the same shape — NOT for listener churn:
	 * Svelte attaches a handler once, when the element is created, and calls the
	 * current function at dispatch time, so an inline arrow here would not have
	 * been re-wrapped on each caret tick.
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
		const target = (e.target as HTMLElement | null)?.closest?.(ROVE_BUTTON_SELECTOR);
		if (!target || !element) return;
		// Container scroll MATH, not `scrollIntoView`. The docstring above claimed
		// "without scrolling the page", and `scrollIntoView` scrolls every
		// scrollable ancestor — on a host page it can nudge the viewport, which is
		// the one thing `placement.ts#scrollItemIntoContainer` names as forbidden
		// for every floating surface. That helper is the same three rect
		// comparisons on `scrollTop`; the bar scrolls HORIZONTALLY, so this is the
		// horizontal form rather than a second copy of a different rule.
		const box = element.getBoundingClientRect();
		const rect = target.getBoundingClientRect();
		if (rect.left < box.left) element.scrollLeft -= box.left - rect.left;
		else if (rect.right > box.right)
			// The `min` is the oversized-item rule: a trigger wider than the bar is
			// aligned to the bar's LEFT (where the user reads from) rather than
			// scrolled past its own start — the same choice `scrollItemIntoContainer`
			// makes vertically.
			element.scrollLeft += Math.min(rect.right - box.right, rect.left - box.left);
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
	// Defaulted, not required: only a `toggle` or a trigger can BE active, and
	// the plain commands said `active: false` at nine call sites to prove it.
	// `disabled` is the same shape — the eight always-live commands spelled
	// `disabled: false`, which is the default they wanted anyway.
	active = false,
	disabled = false,
	action,
	shortcut,
	toggle,
	busy,
	/** The tip when it says more than the name — the Image button's upload
	 * state. Omitted (not passed as `undefined`) everywhere else, so the tip
	 * still defaults to the label in `IconToggle`. */
	tip,
	iconContent
}: ToolButtonArgs)}
	<!-- `IconToggle`, not a hand-written `TipWrap` + button: the part a
	     hand-written block re-spells is the MIRROR — `class:is-on` beside
	     `aria-pressed`, written by hand at every site, which is the one thing
	     that has to agree BY CONSTRUCTION. `IconToggle` is that one place now.

	     `busy` is the Image button's `aria-busy` on the disabled PROXY — it is a
	     `TipWrap` prop, so it forwards through `IconToggle` rather than becoming
	     a tenth thing this component has to know about: it is the same proxy
	     contract, one level down. -->
	<IconToggle
		class="ed-tbb"
		{label}
		{tip}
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
	// Defaulted for the same reason as `toolButton`'s pair: the triggers that
	// never show an active state were all spelling `active: false`.
	active = false,
	children,
	extraClass = '',
	shortcut,
	accessibleLabel,
	haspopup = 'dialog'
}: {
	name: MenuId;
	label: string;
	active?: boolean;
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
	<!-- The "(active)" convention, ONCE. Three triggers appended it by hand
	     (`Text color (active)`, `Highlight (active)`, `Link (active)`) while the
	     two MenuPanel triggers instead name their CURRENT value (`Align text:
	     center`) — so a fourth toggling trigger could miss it, and a translated
	     label would have had to reproduce the suffix. A caller that needs the
	     value-name form still passes `accessibleLabel` explicitly. -->
	{@const ariaLabel = accessibleLabel ?? (active ? `${label} (active)` : label)}
	<!-- `PanelTrigger` owns the `triggerAction` / `aria-expanded` / `toggleMenu`
	     quadruple and the `haspopup` promise; this snippet supplies the name, the
	     class, the shortcut pair and the glyph. -->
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
		accessibleLabel={ariaLabel}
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
     and the a11y tree while loading.

     `aria-disabled` is the FALLBACK for the engines where `inert` is ignored
     (it is a comparatively new attribute, and this module still supports older
     webviews — see `pickImageFile`'s ceiling timer). There, the bar stayed
     fully live: enabled-looking controls whose presses reached `withEditor` and
     vanished. A disabled CONTAINER is the honest announcement: the stylesheet's
     `.ed-tb[aria-disabled='true'] > *` rule sends POINTER presses to the bar, and
     `toolbarKeys` swallows Enter/Space for the keyboard path `inert` cannot cover. -->
<div
	bind:this={element}
	class="ed-tb"
	role="toolbar"
	aria-label={label}
	aria-orientation={TOOLBAR_ARROWS}
	aria-busy={ready ? undefined : true}
	aria-disabled={ready ? undefined : 'true'}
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
		label: act('undo', 'Undo'),
		disabled: !toolbar.tb.undo,
		action: undoAction,
		shortcut: 'UNDO'
	})}
	{@render toolButton({
		Icon: Redo2,
		label: act('redo', 'Redo'),
		disabled: !toolbar.tb.redo,
		action: redoAction,
		shortcut: 'REDO'
	})}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolDropdown({
		name: 'blockType',
		label: blockTypeLabel,
		active: toolbar.tb.blockType !== 'paragraph',
		children: blockTypeChildren,
		extraClass: 'ed-trig--lbl',
		accessibleLabel: `${blockTypeLabel}: ${toolbar.currentBlock.label}`,
		haspopup: ARIA_HASPOPUP(toolbar.blockTypeItems.length)
	})}
	{@render toolButton({
		Icon: Bold,
		label: act('bold', 'Bold'),
		active: toolbar.tb.bold,
		action: boldAction,
		shortcut: 'BOLD',
		toggle: true
	})}
	{@render toolButton({
		Icon: Italic,
		label: act('italic', 'Italic'),
		active: toolbar.tb.italic,
		action: italicAction,
		shortcut: 'ITALIC',
		toggle: true
	})}
	{@render toolButton({
		Icon: Strikethrough,
		label: act('strike', 'Strikethrough'),
		active: toolbar.tb.strike,
		action: strikeAction,
		shortcut: 'STRIKE',
		toggle: true
	})}
	{@render toolButton({
		Icon: Code,
		label: act('inlineCode', 'Inline code'),
		active: toolbar.tb.code,
		action: codeAction,
		shortcut: 'CODE',
		toggle: true
	})}
	{@render toolDropdown({
		name: 'color',
		label: act('textColor', PALETTE_LABELS.color),
		active: toolbar.tb.color !== null,
		children: textColorChildren
	})}
	{@render toolDropdown({
		name: 'highlight',
		label: act('highlight', PALETTE_LABELS.highlight),
		active: toolbar.tb.highlight !== null,
		children: highlightChildren
	})}
	{@render toolDropdown({
		name: 'link',
		label: act('link', 'Link'),
		active: toolbar.tb.link,
		children: linkChildren,
		shortcut: 'LINK'
	})}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton({
		Icon: Quote,
		label: act('blockquote', 'Blockquote'),
		active: toolbar.tb.quote,
		action: quoteAction,
		shortcut: 'QUOTE',
		toggle: true
	})}
	{@render toolButton({
		Icon: SquareCode,
		label: act('codeBlock', 'Code block'),
		active: toolbar.tb.codeBlock,
		action: codeBlockAction,
		shortcut: 'CODE_BLOCK',
		toggle: true
	})}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolDropdown({
		name: 'align',
		label: alignLabel,
		active: toolbar.tb.align !== 'left',
		children: alignChildren,
		extraClass: 'ed-trig--lbl',
		accessibleLabel: `${alignLabel}: ${toolbar.currentAlign.label}`,
		haspopup: ARIA_HASPOPUP(toolbar.alignItems.length)
	})}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton({
		Icon: List,
		label: act('bulletList', 'Bullet list'),
		active: toolbar.tb.bulletList,
		action: bulletListAction,
		shortcut: 'BULLET',
		toggle: true
	})}
	{@render toolButton({
		Icon: ListOrdered,
		label: act('orderedList', 'Numbered list'),
		active: toolbar.tb.orderedList,
		action: orderedListAction,
		shortcut: 'ORDERED',
		toggle: true
	})}
	{@render toolButton({
		Icon: ListChecks,
		label: act('taskList', 'Task list'),
		active: toolbar.tb.taskList,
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
		label: act('insertTable', 'Insert table'),
		children: tableChildren,
		shortcut: 'TABLE'
	})}
	{@render toolButton({
		Icon: Minus,
		label: act('divider', 'Divider'),
		action: horizontalRuleAction,
		shortcut: 'DIVIDER'
	})}
	<!-- Shared wrapper (see TipWrap) so the uploading state stays
	     keyboard-reachable with its tip while the inner button is disabled. The
	     button itself is the shared `toolButton`, like every other control here:
	     the only things that make this one different are the glyph
	     (`iconContent`) and the busy TIP. The NAME stays "Image" — `imageTip`
	     above states why — so the tip and the name are two parameters here
	     rather than one string reused for both. -->
	{#snippet imageIcon()}
		{#if imageUploading}
			<LoaderCircle class="ed-ic ed-spin" aria-hidden="true" />
		{:else}
			<ImageIcon class="ed-ic" aria-hidden="true" />
		{/if}
	{/snippet}
	{@render toolButton({
		label: act('image', 'Image'),
		tip: imageTip,
		disabled: imageUploading,
		action: pickImage,
		busy: imageUploading,
		iconContent: imageIcon
	})}
	{@render toolButton({
		Icon: ImageOff,
		label: act('removeImage', 'Remove image'),
		disabled: !toolbar.tb.image,
		action: deleteAction
	})}
	<span aria-hidden="true" class="ed-sep"></span>
	{@render toolButton({
		Icon: RemoveFormatting,
		label: act('clearFormatting', 'Clear marks and nodes'),
		action: clearMarksAction
	})}
	{@render toolDropdown({
		name: 'find',
		label: act('find', 'Find & replace'),
		children: findChildren,
		shortcut: 'FIND'
	})}
</div>
