import type { Component } from 'svelte';
import type { Editor } from '@tiptap/core';
import { mergeOrSplit } from './table-handles';
import { isSafeHref, openInNewTab } from './link-url';
import { copyText } from './clipboard';
import { PALETTE_IDS, type PaletteId } from './constants';
import { deleteImageAtElement, editorMount, focusedChain, selectElement } from './menu-dom';
import {
	ArrowUpRight,
	Bold,
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	ChevronUp,
	Code,
	Copy,
	Eraser,
	Italic,
	Link as LinkIcon,
	PanelLeft,
	PanelTop,
	Pencil,
	TableCellsMerge,
	Strikethrough,
	Table2,
	Trash2,
	Unlink
} from '@lucide/svelte';

// Global configuration for the editor's context menus. Each target type
// (what the pointer/caret is over) maps to a trigger event and the action
// set per mode — edit menus get mutating actions, readonly menus only
// consuming ones (open/copy). Tweak this file, and every editor instance
// follows. See docs/details/editor-context-menus.md.
//
// Widened (not `typeof editorMenus`): hosts pass custom `menus` objects and
// the `as const` literal type would reject any differing action set at
// svelte-check time.
type MenuSectionConfig = {
	event: 'hover' | 'selection' | 'handle' | 'click';
	edit: readonly string[];
	readonly: readonly string[];
};

/**
 * The three "may THIS trigger open THIS section's bubble?" gates, in one home
 * because the module spelled them out at seven call sites across three files,
 * in four different spellings — including two byte-identical guards 22 lines
 * apart inside `TableHandles.svelte`, one of which null-checked the section
 * with `!menus.table` and the other with `menus.table?.`. Each takes the
 * possibly-absent SECTION rather than a whole config, so "not configured" is a
 * decision each of the three states on purpose rather than an emergent
 * difference between two spellings of the same check.
 *
 * They are three predicates and not one because the three questions are
 * genuinely different, and collapsing them would change behaviour: `press` is
 * the union the pointer/click/tap paths want, `hover` is the narrower one the
 * pointer-resting path wants (a `click` section must NOT arm on hover), and
 * `handle` is the table row/column band. A section declaring `'selection'`
 * opens on none of them — that is the text bubble, which is caret-driven and
 * never resolved from a target element.
 *
 * May a PRESS (pointer, click, tap) open this section's bubble?
 *
 * A section that is not configured at all is NOT a denial here, and that
 * asymmetry with `sectionOpensOnHover` is deliberate: the press path is
 * additive — a tap or click that finds a link opens the bubble for it — so an
 * absent section must not silently turn a working click into a dead one. The
 * hover path is strict about absence because there the section is what ARMS
 * the timer; no section, nothing to arm. A real `EditorMenusConfig` always
 * carries all four sections, so the two only diverge for a partial config.
 */
export function sectionOpensOnPress(section: MenuSectionConfig | undefined): boolean {
	if (!section) return true;
	return section.event === 'hover' || section.event === 'click';
}

/** Narrower than {@link sectionOpensOnPress}: the pointer-resting open path
 * arms only for a `hover` section, so a host that moved a section to `click`
 * does not also get the hover bubble. */
export function sectionOpensOnHover(section: MenuSectionConfig | undefined): boolean {
	return section?.event === 'hover';
}

/** The table row/column band handles (`TableHandles.svelte`). */
export function sectionOpensOnHandle(section: MenuSectionConfig | undefined): boolean {
	return section?.event === 'handle';
}

/**
 * Whether the table band handles are ENABLED — the whole predicate, not one half.
 *
 * `TableHandles` and `Editor.svelte` each asked this as two conjuncts, and the
 * second was spelled differently at each: `sectionOpensOnHandle(menus.table)`
 * against a hand-written `menus.table?.event === 'handle'`. So the surface
 * mounted on one answer and the component gated itself on another — which is
 * invisible until a host's config moves between the two, and the failure mode is
 * an empty set of handles with no error, or handles that render on a surface
 * whose own gate refuses them.
 *
 * `TableHandles` argues in its own comment that the composite test "is a POLICY
 * rather than an incidental condition… so the two halves have to stay together
 * at every arm". A policy with two arms needs one home for the whole thing, and
 * this is it — the same shape as `sectionOpensOnPress`, which exists because the
 * hover and click arms had drifted apart the same way.
 */
export function menusEnableTableHandles(menus: EditorMenusConfig): boolean {
	return menus.enabled && sectionOpensOnHandle(menus.table);
}

export type EditorMenusConfig = {
	enabled: boolean;
	showDelay: number;
	link: MenuSectionConfig;
	image: MenuSectionConfig;
	table: MenuSectionConfig;
	text: MenuSectionConfig;
};

/**
 * The action ids that render as a TOGGLE — the ones whose button carries
 * `aria-pressed` and whose pressed state the surface must track.
 *
 * ## Why this needs a home of its own
 *
 * It is structurally the same question as {@link COPY_ACTION_IDS}, and it is the
 * reason that one exists: a rule spelled in two places fails SILENTLY, not
 * loudly. The copy half has two consumers that must agree
 * (`context-menu.svelte.ts#runMenuAction`'s `keepOpen` and `ContextBubble`'s
 * flash predicate), and when they disagree the bubble closes with no Check icon
 * while `announce('Copied')` still fires.
 *
 * The toggle half had one consumer, `ContextBubble#bubblePressed`, which spelled
 * the set as a hand-written chain of string comparisons in the middle of a
 * component:
 *
 * ```ts
 * if (id !== 'bold' && id !== 'italic' && id !== 'strike' && id !== 'code') return undefined;
 * ```
 *
 * That list was invisible to every fence in the module and unreachable by a host:
 * `registerContextAction` is the documented extension point, so a host
 * registering its own toggle action got a button that rendered, dispatched, and
 * announced itself as a plain action — with no pressed state at all, and no
 * warning. So the two halves are the same shape of rule and one is now a record
 * beside the other, which is what makes a fifth kind of action a one-line change
 * rather than a component edit.
 *
 * `aria-pressed` is NOT how this is enforced at the DOM: `a11y.test.ts` fences
 * that every control rendering `aria-pressed` also renders `class:is-on`,
 * because no stylesheet keys off the attribute. This list decides WHICH controls
 * are in that set; the fence decides the attribute is visible.
 *
 * A host that registers a toggle action adds its id here **and** to
 * `editorMenus.text.edit` — which SPREADS this array, so the second half of that
 * instruction cannot be forgotten. It used to be spelled a second time there as
 * four literals, which meant the documented extension step ("add its id here")
 * produced a toggle the selection bubble would never render.
 *
 * Declared ABOVE `editorMenus` for exactly that reason: a set the default config
 * depends on has to exist before it.
 */
export const TOGGLE_ACTION_IDS: readonly string[] = ['bold', 'italic', 'strike', 'code'];

export function isToggleAction(id: string): boolean {
	return TOGGLE_ACTION_IDS.includes(id);
}

/**
 * The action ids whose `run` REFUSES an unsafe target URL, and which therefore
 * render disabled while the target's href/src is not `isSafeHref`.
 *
 * The third member of the family {@link COPY_ACTION_IDS} and
 * {@link TOGGLE_ACTION_IDS} opened, for the same reason: it is a set of ids
 * that THREE places must agree about (the bubble's `disabled` attribute, its
 * tip, and the click guard), and where disagreement is silent.
 *
 * It matters here because `copy` is the easy one to forget. `open` and `copy`
 * BOTH gate on `isSafeHref` in the registry — copying a `javascript:` or
 * `data:text/html` href to the clipboard executes nothing in-app but hands the
 * user something that will elsewhere — so the rendered `disabled` has to cover
 * both or the card shows a live button that silently refuses. The set existed
 * only inside `ContextBubble#isActionDisabled` as a bare `if (id === 'open')`,
 * which is how `copy` came to be missed: the guard refused, the attribute did
 * not, and nothing logged the difference.
 *
 * The ids NOT in here are the point of the list as much as the ones that are.
 * `editLink` and `removeLink` are NOT href-gated — they are how a user fixes or
 * deletes an unsafe link, so they must stay live while one is selected. An
 * earlier version of the card computed one flag from `isActionDisabled('open')`
 * and applied it to every action in the loop, which disabled exactly those two.
 *
 * **Declared above `editorMenus` and SPREAD into it**, rather than sitting ~600
 * lines below as documentation the default config happens to agree with. It was
 * spelled a second time as `link.readonly` and `image.readonly`, and a
 * `readonly` bubble that rendered a live Open on an unsafe href is the exact
 * defect this set documents — reached by editing one list and not the other.
 * `editor-menus.test.ts` now asserts the config and the set are the same array.
 */
export const HREF_GATED_ACTION_IDS: readonly string[] = ['open', 'copy'];

export function isHrefGatedAction(id: string): boolean {
	return HREF_GATED_ACTION_IDS.includes(id);
}

export const editorMenus = {
	enabled: true,
	/** Hover trigger delay, ms — hover is the default link/image trigger. */
	showDelay: 350,
	link: {
		event: 'hover',
		edit: ['open', 'copy', 'editLink', 'removeLink'],
		// The SAME array, not a second spelling: see `HREF_GATED_ACTION_IDS`.
		readonly: HREF_GATED_ACTION_IDS
	},
	image: {
		event: 'hover',
		edit: ['open', 'copy', 'editImage', 'removeImage'],
		readonly: HREF_GATED_ACTION_IDS
	},
	table: {
		// `handle`: the Notion-style row/column handles (TableHandles.svelte)
		// own the table UX — no caret-triggered bubble. When a handle selects
		// a band, the bubble shows that band's actions from `edit` below,
		// filtered against the ROW_BAND_IDS / COLUMN_BAND_IDS lists in
		// `TableHandles.svelte` (`resolveBandActions`).
		//
		// It said "see ContextBubble" and there is no band filter in that
		// component at all — it renders a flat action list. The band filter, and
		// therefore the reason `mergeOrSplit` appears in this `edit` list but
		// never in a row/column band, lives entirely in the handles file.
		event: 'handle',
		edit: [
			'addRowBefore',
			'addRowAfter',
			'toggleHeaderRow',
			'deleteRow',
			'addColumnBefore',
			'addColumnAfter',
			'toggleHeaderColumn',
			'deleteColumn',
			'mergeOrSplit',
			'deleteTable'
		],
		readonly: []
	},
	text: {
		// `selection`: the bubble menu over a non-empty text selection. The
		// readonly view has no toolbar, so its bubble carries just Copy — the
		// only action that makes sense over a read-only selection.
		event: 'selection',
		// The four toggles are `TOGGLE_ACTION_IDS` SPREAD, not re-spelled, so
		// adding one to the set adds it here. They were the same four literals
		// twice, and the set's own docstring tells a host to add its toggle id
		// there — a documented extension step that produced a toggle the bubble
		// would never render.
		edit: [...TOGGLE_ACTION_IDS, 'bubbleLink', 'color', 'highlight', 'clear', 'copyText'],
		readonly: ['copyText']
	}
} as const satisfies EditorMenusConfig;

// Prevent host mutation (`editorMenus.enabled = false`) leaking across
// instances. Note the failure mode is a THROW, not a silent no-op: the module
// is ESM (strict mode), so assigning to a frozen property raises
// `TypeError: Cannot assign to read only property`. That is the desired
// outcome — a host that tries it learns immediately — but it means "my config
// did not take" debugs should start here, not in the consumer. Deep-frozen
// recursively so a new section/array can't slip in unfrozen.
function deepFreeze<T>(value: T): T {
	if (value && typeof value === 'object' && !Object.isFrozen(value)) {
		for (const key of Object.keys(value)) {
			deepFreeze((value as Record<string, unknown>)[key]);
		}
		Object.freeze(value);
	}
	return value;
}

deepFreeze(editorMenus);

export type MenuTargetType = 'link' | 'image' | 'table' | 'text';

// An action either runs itself against the editor (`run`), needs component
// state to act (`hook` — implemented by the editor component), or renders as
// a swatch palette (`palette`) instead of a button.
// `run` gets the menu target only when the menu has a real anchor element
// (hovered link/image, text selection). Caret-driven dispatches — the table
// handle bubble's header toggles and delete-table — act through the editor
// alone, so `el`/`href`/`src` are optional.
export type ContextMenuActionCtx = {
	editor: Editor;
	type: MenuTargetType;
	el?: HTMLElement;
	href?: string;
	src?: string;
};

export type ContextMenuAction = {
	id: string;
	label: string;
	icon?: Component;
	run?: (ctx: ContextMenuActionCtx) => void | boolean | Promise<boolean>;
	hook?: 'editLink' | 'bubbleLink' | 'editImage';
	/**
	 * Render this action as a trigger for one of the four palette panels.
	 *
	 * All FOUR, not the two the type used to allow. It said
	 * `'color' | 'highlight'` while `PALETTE_IDS` — the tuple this module's own
	 * vocabulary is built from — also contains `ctxColor`/`ctxHighlight`, and the
	 * runtime check right below rejected anything but the first two. So a host
	 * registering a *bubble* palette action, which is the case a context action
	 * most obviously is, was refused by both the type and the guard, and the
	 * bubble's own render ladder only matched the two toolbar names. The pair is
	 * not a coincidence: the `ctx*` ids exist because a bubble must not displace
	 * the panel-slot toolbar form, so an action rendered IN a bubble has to open
	 * the `ctx*` one.
	 *
	 * `PaletteId` is the derived type, so a fifth palette fails to compile here,
	 * fails the guard, and — because the bubble's ladder is keyed off the same
	 * record below — is reported at render time rather than silently rendering no
	 * trigger.
	 */
	palette?: PaletteId;
	/** Destructive action: renders with danger styling + a preceding divider. */
	danger?: boolean;
	/** Non-mutating action: still dispatches on a non-editable (readonly)
	 * editor. The built-in `open`/`copy`/`copyText` set this; a host
	 * registering custom read-only actions (e.g. its own copy variant) must
	 * set it too, or the readonly guard in actions.ts drops them. */
	readonlySafe?: boolean;
};

/**
 * "May this action run on a non-editable editor?" — ONE definition of the
 * readonly gate.
 *
 * It had three copies that each derived the answer independently, and the two
 * shapes of that derivation are not the same question: `runContextAction` and
 * `runMenuAction` test the live editor at DISPATCH time, while
 * `resolveMenuActions` filters a list at RENDER time and additionally warns per
 * dropped id. So all three are needed and none is redundant — but a fourth
 * spelling is a fourth place to forget the flag, and the failure is quiet in the
 * dispatch halves: an action dropped where nothing is rendered looks identical
 * to an action that was never registered.
 *
 * Kept beside the field it reads, per the same rule as the palette vocabulary:
 * a predicate that has to be imported from a second module to check a second
 * module's type is one refactor away from being wrong in one of them.
 */
export function actionAllowedInReadonly(action: Pick<ContextMenuAction, 'readonlySafe'>): boolean {
	return action.readonlySafe === true;
}

// The copy actions dispatch through `copyText` (./clipboard) — the same helper
// `$lib/editor/pure` exports for host copy buttons, so the async Clipboard API
// + shadow-root-safe execCommand fallback lives in one place.

// Link/image actions act on the hovered element via the DOM→caret helpers in
// menu-dom.ts (selectElement / deleteImageAtElement + the shared editorMount).

/**
 * The action registry. **Exported for this module's own tests, which need an
 * observation point** — they assert what a built-in id resolves to, that an
 * entry is frozen, and that a stack unwinds in registration order, none of which
 * is reachable through `lookupContextAction` alone.
 *
 * So the export is real but the EXPOSURE is not: it is on no barrel, and the
 * comment twenty lines below states the policy it sits next to — "only the
 * entries are sealed". An export is a second way in that the policy did not
 * acknowledge, and a host that reached it could assign over a sealed map and
 * change every later instance. `surface.test.ts` fences it off both barrels, so
 * "not on any barrel" is checked rather than asserted here.
 */
export const contextMenuRegistry: Record<string, ContextMenuAction> = {
	open: {
		id: 'open',
		label: 'Open',
		icon: ArrowUpRight,
		readonlySafe: true,
		run: ({ editor, href, src }) => {
			const url = href ?? src;
			// Unsafe hrefs render disabled in the bubble — but a programmatic
			// dispatch (or a stale anchor) must not silently no-op either.
			// Return false so callers can tell reject from success.
			if (!isSafeHref(url)) return false;
			openInNewTab(url, editorMount(editor));
			return true;
		}
	},
	copy: {
		id: 'copy',
		label: 'Copy URL',
		icon: Copy,
		readonlySafe: true,
		run: ({ editor, href, src }) => {
			const url = href ?? src;
			// Same gate as `open` above. This one is `readonlySafe`, so it
			// dispatches over legacy stored content that predates
			// `hasSafeContentAttributes` — without this a `javascript:` or
			// `data:text/html` href reaches the clipboard. Nothing executes
			// in-app, but the user only has to paste it somewhere that does.
			if (!isSafeHref(url)) return false;
			return copyText(url, editorMount(editor));
		}
	},
	copyText: {
		id: 'copyText',
		label: 'Copy',
		icon: Copy,
		readonlySafe: true,
		run: ({ editor }) => {
			const { from, to, empty } = editor.state.selection;
			if (empty) return false;
			return copyText(editor.state.doc.textBetween(from, to, ' '), editorMount(editor));
		}
	},
	editLink: { id: 'editLink', label: 'Edit', icon: Pencil, hook: 'editLink' },
	removeLink: {
		id: 'removeLink',
		label: 'Remove',
		icon: Unlink,
		danger: true,
		run: ({ editor, el }) => {
			if (!el) return false;
			// Guarded: a detached anchor must not clear the caret's link.
			if (!selectElement(editor, el)) return false;
			return focusedChain(editor).extendMarkRange('link').unsetLink().run();
		}
	},
	editImage: { id: 'editImage', label: 'Edit alt text', icon: Pencil, hook: 'editImage' },
	removeImage: {
		id: 'removeImage',
		label: 'Remove',
		icon: Trash2,
		danger: true,
		run: ({ editor, el }) => {
			if (!el) return false;
			return deleteImageAtElement(editor, el);
		}
	},
	addRowBefore: {
		id: 'addRowBefore',
		label: 'Insert row above',
		icon: ChevronUp,
		run: ({ editor }) => focusedChain(editor).addRowBefore().run()
	},
	addRowAfter: {
		id: 'addRowAfter',
		label: 'Insert row below',
		icon: ChevronDown,
		run: ({ editor }) => focusedChain(editor).addRowAfter().run()
	},
	addColumnBefore: {
		id: 'addColumnBefore',
		label: 'Insert column left',
		icon: ChevronLeft,
		run: ({ editor }) => focusedChain(editor).addColumnBefore().run()
	},
	addColumnAfter: {
		id: 'addColumnAfter',
		label: 'Insert column right',
		icon: ChevronRight,
		run: ({ editor }) => focusedChain(editor).addColumnAfter().run()
	},
	deleteRow: {
		id: 'deleteRow',
		label: 'Delete row',
		icon: Trash2,
		danger: true,
		run: ({ editor }) => focusedChain(editor).deleteRow().run()
	},
	deleteColumn: {
		id: 'deleteColumn',
		label: 'Delete column',
		icon: Trash2,
		danger: true,
		run: ({ editor }) => focusedChain(editor).deleteColumn().run()
	},
	deleteTable: {
		id: 'deleteTable',
		label: 'Delete table',
		icon: Table2,
		danger: true,
		run: ({ editor }) => focusedChain(editor).deleteTable().run()
	},
	toggleHeaderRow: {
		id: 'toggleHeaderRow',
		label: 'Toggle header row',
		icon: PanelTop,
		run: ({ editor }) => focusedChain(editor).toggleHeaderRow().run()
	},
	toggleHeaderColumn: {
		id: 'toggleHeaderColumn',
		label: 'Toggle header column',
		icon: PanelLeft,
		run: ({ editor }) => focusedChain(editor).toggleHeaderColumn().run()
	},
	// One smart action: merges when several cells are selected, splits a
	// merged cell otherwise (see mergeOrSplit in table-handles.ts). The label
	// stays state-independent on purpose — the bubble cannot know the
	// selection shape without a layout read; the action picks correctly.
	mergeOrSplit: {
		id: 'mergeOrSplit',
		label: 'Merge or split cells',
		icon: TableCellsMerge,
		run: ({ editor }) => mergeOrSplit(editor)
	},
	bold: {
		id: 'bold',
		label: 'Bold',
		icon: Bold,
		run: ({ editor }) => focusedChain(editor).toggleBold().run()
	},
	italic: {
		id: 'italic',
		label: 'Italic',
		icon: Italic,
		run: ({ editor }) => focusedChain(editor).toggleItalic().run()
	},
	strike: {
		id: 'strike',
		label: 'Strikethrough',
		icon: Strikethrough,
		run: ({ editor }) => focusedChain(editor).toggleStrike().run()
	},
	code: {
		id: 'code',
		label: 'Inline code',
		icon: Code,
		run: ({ editor }) => focusedChain(editor).toggleCode().run()
	},
	bubbleLink: { id: 'bubbleLink', label: 'Link', icon: LinkIcon, hook: 'bubbleLink' },
	color: { id: 'color', label: 'Text color', palette: 'color' },
	highlight: { id: 'highlight', label: 'Highlight', palette: 'highlight' },
	clear: {
		id: 'clear',
		label: 'Clear formatting',
		icon: Eraser,
		// Marks-only (not clearNodes): the bubble acts on a text selection
		// where unwrapping blocks/headings would surprise; the toolbar's
		// "Clear marks and nodes" is the full reset. Labels differ on purpose.
		run: ({ editor }) => focusedChain(editor).unsetAllMarks().run()
	}
};
Object.setPrototypeOf(contextMenuRegistry, null);

export function resolveMenuActions(
	type: MenuTargetType,
	isReadonly: boolean,
	menus: EditorMenusConfig = editorMenus
): ContextMenuAction[] {
	const actions: ContextMenuAction[] = [];
	const seen = new Set<string>();
	// A host config missing a whole section (or a list) degrades to an empty
	// menu instead of throwing on `undefined[mode]` — DEV-warned so the gap
	// is findable.
	//
	// Every warn in this function is `warnOnce`, and the reason is uniform rather
	// than per-site taste: THIS function runs at RENDER time, inside a `$derived`
	// that re-evaluates on every `contextMenu` write — which the caret rewrites on
	// every keystroke. A bare `console.warn` here fires once per caret move, so one
	// config typo produces a flood that buries the first occurrence and trains a
	// reader to skip the console. Three of the four were bare; only the unknown-id
	// one had the note explaining why it could not be.
	//
	// Keys are per FAULT, not per call site: two different bad section names, or two
	// different unknown ids, still each report once.
	const section = menus[type] as MenuSectionConfig | undefined;
	if (!section) {
		warnOnce(`missing-section:${type}`, missingContextMenuWarning('section', type));
		return actions;
	}
	const mode = isReadonly ? 'readonly' : 'edit';
	// `Array.isArray`, not `!ids`. The `!ids` guard covered a MISSING list and
	// nothing else, and the two ways it misses are both reachable from a plain-JS
	// host config (which nothing type-checks): `edit: 'copy'` iterated CHARACTERS,
	// emitting four bogus `unknown-action:` warnings for 'c'/'o'/'p'/'y' and an empty
	// menu, and `edit: {}` threw a `TypeError` from inside the caller's `$derived` —
	// blanking the menu, which is exactly what these guards exist to prevent. The
	// existing comment already claimed the behaviour ("a host config missing a
	// whole section (or a list) degrades to an empty menu instead of throwing"), so
	// the cast was the gap rather than the claim.
	const ids = section[mode] as readonly string[] | undefined;
	if (!Array.isArray(ids)) {
		warnOnce(`missing-list:${type}.${mode}`, missingContextMenuWarning('list', type, mode));
		return actions;
	}
	for (const id of ids) {
		if (seen.has(id)) continue;
		seen.add(id);
		const action = lookupContextAction(id);
		if (action && isReadonly && !actionAllowedInReadonly(action)) {
			warnOnce(`readonly-unsafe:${id}`, readonlyUnsafeActionWarning(id));
			continue;
		}
		if (action) actions.push(action);
		// A config typo must not silently render a shorter menu: dev-warn so
		// the missing action is found, while production keeps rendering.
		//
		// The key is the action
		// id, so a config naming TWO bad ids still reports both.
		else warnOnce(`unknown-action:${id}`, unknownContextActionWarning(id));
	}
	return actions;
}

// Built-in actions are frozen so a host cannot mutate them in place and leak
// the change across instances (`contextMenuRegistry.open.label = '…'` throws
// in strict mode instead of silently retitling every editor). Custom actions
// go through `registerContextAction` below, which freezes on add; removal is
// via `unregisterContextAction`. The registry map itself stays extensible so
// registration keeps working — only the entries are sealed.
for (const action of Object.values(contextMenuRegistry)) Object.freeze(action);
const builtInActions = new Map(Object.entries(contextMenuRegistry));

/**
 * Resolve a config action id against the registry.
 *
 * `Object.hasOwn` rather than a bare `registry[id]` truthiness test, so a
 * prototype key (`toString`, `constructor`) can never resolve to an action.
 * Four call sites spelled this themselves — `resolveMenuActions`, the dispatch
 * surface, and the table-handle band's resolver — which is how the same lookup
 * ended up with two different miss behaviours.
 *
 * The counts and the shape here are the CURRENT tree, and both were stale: it
 * said five sites and named "the band's two resolvers", describing a tree from
 * before `resolveBandActions` and `bubbleButtons` were merged into one. A reader
 * auditing the claim hunts for a second resolver that does not exist, which is
 * the 16th pass's cost of a rotted count.
 */
export function lookupContextAction(id: string): ContextMenuAction | undefined {
	return Object.hasOwn(contextMenuRegistry, id) ? contextMenuRegistry[id] : undefined;
}

/**
 * The DEV warning for a host config that names a section or a mode list the
 * module does not have. One builder for both, because they are one fault — the
 * config is incomplete — and the only difference is which half of the path is
 * missing. They were two inline literals beside the two exported builders below,
 * so the file's own convention ("a literal spelled here would have the dispatch
 * surface and the menu resolver report the same mistake in two dialects") was
 * broken in the one file that states it.
 *
 * MODULE-LOCAL, unlike its three siblings below: those are consumed by
 * `actions.ts` and `TableHandles.svelte`, so a shared string there is what stops
 * one fault being reported in two dialects. This one has both call sites in this
 * file, and the fence below is what keeps it that way — an `export` with no
 * cross-file reader is a second spelling waiting to happen, which is how it was
 * already reading as part of a four-name family of which it was the only member
 * with no external consumer.
 */
function missingContextMenuWarning(what: 'section' | 'list', type: string, mode?: string): string {
	return mode === undefined
		? `Editor: missing context-menu ${what} "${type}" — empty menu.`
		: `Editor: missing context-menu ${what} "${type}.${mode}" — empty menu.`;
}

/**
 * The DEV warning for a config id the registry does not know, so a typo cannot
 * silently render a shorter menu. One string: the menu resolver and the
 * table-handle band resolver each spelled their own copy of it.
 */
export function unknownContextActionWarning(id: string): string {
	return `Editor: unknown context-menu action "${id}" — dropped.`;
}

/**
 * The DEV warning for a readonly config naming an action the registry will not
 * dispatch read-only.
 *
 * A builder rather than an inline literal because the file states the rule
 * elsewhere and broke it here: an inline literal in the resolver is the same
 * duplication `unknownContextActionWarning` above exists to kill, and a
 * `stringContaining` assertion in the tests would defend the divergence rather
 * than catch it.
 *
 * MODULE-LOCAL, like `missingContextMenuWarning`: both call sites are in this
 * file, so there is no cross-file consumer that would justify an `export` — and an
 * export with no reader is the second spelling waiting to happen.
 */
function readonlyUnsafeActionWarning(id: string): string {
	return `Editor: readonly context-menu action "${id}" is not readonly-safe — dropped.`;
}

/**
 * The DEV warning for a dispatch that carried an anchor but no `type`. The
 * dispatch still runs, with an anchor-derived fallback (`href` → link, `src` →
 * image, else table) so a click never silently no-ops — this only says that a
 * new call site has not named its target type yet.
 *
 * Its siblings, so both dispatch surfaces report the same mistake in one
 * dialect — an inline literal in `actions.ts` is the duplication
 * `unknownContextActionWarning` above exists to kill, and a `stringContaining`
 * assertion in `actions.test.ts` would defend it.
 */
export function missingContextTypeWarning(id: string): string {
	return `Editor: context action "${id}" ran with an anchor but no type — supply ctx.type.`;
}

/**
 * A DEV-only "say this once" ledger, keyed by whatever the caller passes.
 *
 * The module's own rule for a warning is "one resolution, one warning" — which is
 * a REQUIREMENT on any site reached more than once, not a nicety, and nothing
 * enforced it. `resolveMenuActions` runs inside a `$derived` on every
 * `contextMenu` write, so a host typo in `menus[type].edit` warned once per caret
 * move: hundreds of identical console lines for one fault, which trains a reader
 * to skip the warning that matters and buries the first occurrence under the
 * scrollback. Two of the three emitters had a ledger (`TableHandles`) or sat on a
 * once-per-click path (`runContextAction`); only the render-time one did not, and
 * it is the one with the multiplier.
 *
 * Three shapes of "warn in DEV, once" is three chances to disagree about whether
 * to latch, so this is the shape: `warnOnce(key, message)` — a plain `Set`, DEV
 * only, never in production. The key is the caller's own identity (an action id, a
 * prop name), because "once" has to mean once per FAULT and the fault is whatever
 * the site considers distinct.
 *
 * A plain `Set` rather than a Svelte-reactive one on purpose — this is read from
 * `TableHandles`' `bubbleButtons` `$derived`, and a reactive collection read there
 * would make the derived self-invalidating on its own write. Same reasoning as
 * that file's `warnedTableActionIds`, which this replaces.
 */
const warnedOnce = new Set<string>();

/** Report `message` in DEV, at most once per `key`. No-op in production. */
export function warnOnce(key: string, message: string): void {
	if (!import.meta.env.DEV) return;
	if (warnedOnce.has(key)) return;
	warnedOnce.add(key);
	console.warn(message);
}

/**
 * Reset the ledger. TEST-ONLY, like `resetPlatformMemo`: a test that asserts
 * "warns exactly once" across two cases needs the first case's key not to
 * suppress the second, and there is no production reason to want it. Not on any
 * barrel — `surface.test.ts` pins that absence for `resetPlatformMemo` and this
 * is the same shape of footgun, so it is checked there too.
 */
export function resetWarnOnceLedger(): void {
	warnedOnce.clear();
}

/**
 * The log for a context action that threw, or whose returned promise rejected.
 *
 * One string for both dispatch surfaces (`actions.ts`'s `runContextAction` and
 * `runMenuAction` here). The SYNCHRONOUS throw was already logged twice over,
 * with two different phrasings; the ASYNCHRONOUS rejection was folded to
 * `false` on both paths with no log at all — so a host-registered async action
 * (an upload, a copy) that rejected vanished with no breadcrumb, while the
 * documented return contract (`false` means the action declined) made it look
 * deliberate. The distinction matters: a rejecting promise is a fault, not a
 * decline, and only a fault should be logged.
 */
export function contextActionFailedMessage(id: string): string {
	return `Editor: context action "${id}" failed.`;
}

/**
 * The action ids that copy to the clipboard and flash a confirmation.
 *
 * SINGLE home, and it has to be: the bubble STAYS OPEN for exactly these ids
 * (`context-menu.svelte.ts#runMenuAction`), and `ContextBubble` flashes its
 * Check icon only for them. Spelling the rule in both places fails SILENTLY, not
 * loudly: add or rename a copy id in one file only and the bubble closes, the
 * flash never appears, and `announce('Copied')` still fires — the user hears a
 * confirmation for an action with no feedback and there is no log line.
 *
 * A host that registers its own copy-ish action adds its id here.
 */
export const COPY_ACTION_IDS: readonly string[] = ['copy', 'copyText'];

export function isCopyAction(id: string): boolean {
	return COPY_ACTION_IDS.includes(id);
}

/**
 * Register a custom context-menu action (host extension point). The entry is
 * frozen on add so later mutation cannot leak across instances. Re-registering
 * an id replaces it (the previous entry is dropped, not merged). Built-in ids
 * can be overridden the same way — prefer a new id unless replacing
 * deliberately. Throws when `action.id` is missing or the action has no
 * implementation.
 *
 * The returned disposer is safe to call in ANY order, any number of times, and
 * a disposer that has already been superseded still does its job — see
 * {@link registrationStack}.
 */
export function registerContextAction(action: ContextMenuAction): () => void {
	if (!action || typeof action.id !== 'string' || !action.id) {
		throw new Error('Editor: registerContextAction needs an action with a string id.');
	}
	if (typeof action.label !== 'string' || !action.label.trim()) {
		throw new Error('Editor: registerContextAction needs a non-empty label.');
	}
	const implementations = [action.run, action.hook, action.palette].filter(
		(value) => value !== undefined
	);
	if (implementations.length !== 1) {
		throw new Error('Editor: registerContextAction needs exactly one run, hook, or palette.');
	}
	if (action.run !== undefined && typeof action.run !== 'function') {
		throw new Error('Editor: registerContextAction run must be a function.');
	}
	if (
		action.hook !== undefined &&
		action.hook !== 'editLink' &&
		action.hook !== 'bubbleLink' &&
		action.hook !== 'editImage'
	) {
		throw new Error('Editor: registerContextAction has an unknown hook.');
	}
	// Checked against the TUPLE, not a name list: a fifth palette is then one
	// edit rather than three, and the list cannot name one the tuple does not
	// have (which is what made a `Extract<…, 'color' | 'highlight'>` type plus a
	// two-value guard the wrong shape — `Extract` silently excluded a new id
	// without erroring, which is the 12th pass's `GROUP_ORDER` finding one file
	// over).
	if (
		action.palette !== undefined &&
		!(PALETTE_IDS as readonly string[]).includes(action.palette)
	) {
		throw new Error(`Editor: registerContextAction has an unknown palette "${action.palette}".`);
	}
	// ONE stack per id, and the registry entry is always its TOP.
	//
	// The single captured `previous` this replaced could be abandoned. Two
	// registrations of one id, disposed in registration order — the normal
	// teardown order for two hosts, or one host effect re-running:
	//   A registers `open` → previous = builtIn, installs A1, disposer dA
	//   B registers `open` → previous = A1,   installs B1, disposer dB
	//   dA() → the entry is B1, not A1 → gave up SILENTLY, taking `builtIn` with it
	//   dB() → restores its own `previous`, i.e. A1
	// After both hosts are gone the Open action is a dead callback, permanently
	// overriding the built-in, with no error and no log. The guard that stopped
	// A clobbering B is exactly what lost the built-in.
	//
	// A stack fixes it in the same shape: removing a superseded registration
	// leaves the top (still B) in place, and emptying the stack falls back to
	// `builtInActions`. Disposal order stops mattering — LIFO, FIFO and
	// interleaved all converge, and a double-dispose is a no-op because the
	// entry is no longer on the stack.
	const stack = registrationStack(action.id);
	const installed = Object.freeze({ ...action });
	stack.push(installed);
	contextMenuRegistry[action.id] = installed;
	return () => {
		// Re-read the stack from the map rather than closing over the array. A
		// captured reference survives `unregisterContextAction` deleting the
		// entry, and a disposer would then splice a stack nothing owns any more
		// and restore a top that the explicit call was asked to remove.
		const live = registrationStacks.get(action.id);
		if (!live) return;
		const at = live.indexOf(installed);
		if (at < 0) return;
		live.splice(at, 1);
		// The registry follows the new top, whoever that is. This is what keeps a
		// MIDDLE removal from disturbing a newer registration, and what lets the
		// last removal see an empty stack and reach the built-in.
		const top = live[live.length - 1];
		if (top) {
			contextMenuRegistry[action.id] = top;
			return;
		}
		registrationStacks.delete(action.id);
		const builtIn = builtInActions.get(action.id);
		if (builtIn) contextMenuRegistry[action.id] = builtIn;
		else delete contextMenuRegistry[action.id];
	};
}

/** Live registrations per id, oldest first. Module-private bookkeeping for
 * `registerContextAction`'s disposer chain; the id's stack is created on demand
 * and deleted again when it empties, so it holds nothing for a module that never
 * registers anything. */
const registrationStacks = new Map<string, ContextMenuAction[]>();

function registrationStack(id: string): ContextMenuAction[] {
	let stack = registrationStacks.get(id);
	if (!stack) {
		stack = [];
		registrationStacks.set(id, stack);
	}
	return stack;
}

/** Remove a previously registered action. Built-in entries are restored.
 *
 * Resets the id's registration STACK as well as the entry: a pending disposer
 * for a superseded registration would otherwise find itself still on the stack
 * and restore a top that this call was asked to remove. */
export function unregisterContextAction(id: string): void {
	registrationStacks.delete(id);
	const builtIn = builtInActions.get(id);
	if (builtIn) contextMenuRegistry[id] = builtIn;
	else delete contextMenuRegistry[id];
}
