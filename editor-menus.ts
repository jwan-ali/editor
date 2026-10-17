import type { Component } from 'svelte';
import type { Editor } from '@tiptap/core';
import { mergeOrSplit, TABLE_BAND } from './table-handles';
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
 * The second member of the family {@link COPY_ACTION_IDS} opened: a rule spelled
 * in two places fails SILENTLY, and `registerContextAction` is a documented
 * extension point, so a host registering its own toggle must not get a button
 * that renders and dispatches with no pressed state. This list decides WHICH
 * controls are in that set; `a11y.test.ts` decides the attribute is visible by
 * fencing that every `aria-pressed` also renders `class:is-on` (no stylesheet
 * keys off the attribute).
 *
 * A host adds its id here **and** to `editorMenus.text.edit` — which SPREADS
 * this array, so the second half cannot be forgotten. Spell it a second time
 * there as four literals and the documented extension step produces a toggle
 * the selection bubble never renders.
 *
 * Declared ABOVE `editorMenus` for that reason: a set the default config
 * depends on has to exist before it.
 */
export const TOGGLE_ACTION_IDS = freezeIdList(['bold', 'italic', 'strike', 'code']);

export function isToggleAction(id: string): boolean {
	return TOGGLE_ACTION_IDS.includes(id);
}

/**
 * The action ids whose `run` REFUSES an unsafe target URL, and which therefore
 * render disabled while the target's href/src is not `isSafeHref`.
 *
 * The third member of the family {@link COPY_ACTION_IDS} and
 * {@link TOGGLE_ACTION_IDS}: a set of ids that THREE places must agree about
 * (the bubble's `disabled` attribute, its tip, and the click guard), where
 * disagreement is silent — a guard that refuses while the attribute stays live
 * is a live button that silently refuses. `copy` belongs here for the same
 * reason as `open`: copying a `javascript:` href to the clipboard executes
 * nothing in-app but hands the user something that will elsewhere.
 *
 * The ids NOT in here are the point of the list as much as the ones that are.
 * `editLink` and `removeLink` are NOT href-gated — they are how a user fixes or
 * deletes an unsafe link, so they must stay live while one is selected. **The
 * flag is per-action, never computed once from `isActionDisabled('open')` and
 * applied to every action in the loop** — a loop-invariant expression
 * over-gates everything, and here it disables exactly the two actions that
 * recover.
 *
 * **Declared above `editorMenus` and SPREAD into it**, rather than sitting far
 * below as documentation the default config happens to agree with. Spell it a
 * second time as `link.readonly` and `image.readonly` and a `readonly` bubble
 * renders a live Open on an unsafe href. `editor-menus.test.ts` asserts the
 * config and the set are the same array.
 */
export const HREF_GATED_ACTION_IDS = freezeIdList(['open', 'copy']);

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
		// The table action ids, DERIVED from `TABLE_BAND` rather than written out.
		// They were two lists that had to agree: `resolveBandActions`
		// (`table-handle-actions.svelte.ts`) INTERSECTS this list with
		// `TABLE_BAND`, so a new band key that never reached here renders nothing
		// — and reports nothing either, because `resolveMenuActions`' `warnOnce`
		// never fires for an id that IS in the registry and merely absent from
		// this configuration. The `satisfies` on `TABLE_BAND` fences it against
		// `tableHandleCommands`, and nothing fenced it against this list; there
		// was no test on `TABLE_BAND` at all.
		//
		// The two band-less ids are IN `TABLE_BAND` too (`deleteTable`,
		// `mergeOrSplit`, both `side: null`), so the derivation has no literal left
		// to keep in step — which is what let this list drift in the first place.
		//
		// The SPREAD is the same idiom the four text toggles below use, and for the
		// same reason: adding to the set adds it here.
		edit: [...Object.keys(TABLE_BAND)],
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

/**
 * The three id-list extension points, frozen EXPLICITLY and at their own
 * declarations.
 *
 * `deepFreeze` reaches the lists by ALIASING, not by intent, and that is how it
 * froze exactly one of three siblings. `editorMenus.link.readonly` and
 * `editorMenus.image.readonly` are the `HREF_GATED_ACTION_IDS` array itself (a
 * deliberate alias — its docstring argues for exactly that), so the recursive
 * walk reaches and freezes it. `text.edit` is a SPREAD COPY, so
 * `TOGGLE_ACTION_IDS` is never reached, and `COPY_ACTION_IDS` is declared after
 * `deepFreeze` runs and referenced from nowhere in the config. Verified by
 * replaying the aliasing:
 *
 * ```
 * HREF_GATED frozen: true
 * TOGGLE    frozen: false
 * COPY      frozen: false
 * ```
 *
 * All three are documented host extension points on the same surface — the
 * barrel groups them as "the module's only 'a host adds its own id' lists", and
 * `TOGGLE_ACTION_IDS`' own docstring instructs hosts to add ids to it. So a host
 * following the documented step got `TypeError: Cannot add property` on one
 * sibling and silent success on the other two, for no stated reason.
 *
 * The fix is `freezeIdList` at all three declarations, which makes the policy
 * the same for all three and states it once, instead of leaving it to be an
 * accident of which layout modifier the caller passed. Unconditional, like
 * `deepFreeze`: the throw is the documented, desired outcome (a host that mutates
 * one of these learns immediately rather than leaking the change across
 * instances), and a list that threw only in DEV would be a third answer.
 *
 * `Object.freeze` and not `deepFreeze`: these are flat string arrays, so the
 * recursive walk has nothing to add, and reaching for the deep version here is
 * what made the policy invisible in the first place.
 */
function freezeIdList<T extends readonly string[]>(ids: T): T {
	Object.freeze(ids);
	return ids;
}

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
	 * All FOUR, because `PALETTE_IDS` — the tuple this module's own
	 * vocabulary is built from — also contains `ctxColor`/`ctxHighlight`, and a
	 * runtime check right below rejects anything but the first two. So a host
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

/**
 * {@link resolveMenuActions}, memoised on everything that can change its answer.
 *
 * Every caller derives this inside a `$derived` whose invalidation edge is a
 * whole `ContextMenuTarget` OBJECT — `bubble.contextMenu` is one `$state.raw`
 * signal, and for a text selection the caret rewrites it on every keystroke.
 * Svelte cannot track a sub-field of a raw signal, so reading `.type` off it
 * registers the whole object: the memo key differs every keystroke even though
 * the real inputs never do. The array plus the `Set` plus ~10 registry lookups
 * were therefore re-derived per keystroke to produce a byte-identical answer —
 * on the one path the module documents as "the only things that run on every
 * keystroke".
 *
 * There are FOUR inputs, and two of them are the ones a key built from
 * arguments misses. The third: the answer is read out of `contextMenuRegistry`,
 * which `registerContextAction` mutates at RUNTIME. A host that overrides
 * `editLink` or `open` after a bubble has already rendered once got the
 * pre-registration array back from this cache — and then `runMenuAction`'s
 * identity check failed and ran the STALE `action.run`, so the override was not
 * merely not rendered, it was unreachable. Hence {@link registryVersion} in the
 * key and {@link writeRegistryEntry} as the only writer. The fourth:
 * `menus[type][mode]`, whose CONTENTS the outer key covered only by identity.
 * Hence {@link sameIdList} against a stored copy.
 *
 * `menus` is the outer key, compared by IDENTITY — the only correct comparison
 * for a host config object, and no deep compare. A `WeakMap` rather than a flat
 * `Map` so a host's config is collectable the moment the surface drops it; the
 * previous single slot retained a config + its actions for the module's
 * lifetime. It was ALSO one slot shared by every instance, so a page with two
 * editors on different `menus` objects missed on every call and got none of the
 * saving — a cache that only helps when there is exactly one caller.
 *
 * The inner map is bounded by the `(type × isReadonly)` pair count, not by
 * version count: a stale entry is OVERWRITTEN rather than left beside a new key,
 * so a host that registers and unregisters in a loop cannot grow it.
 *
 * Not exported as a separate name for callers to remember: this is the function
 * every surface should call, so the cache is part of it rather than an optional
 * second thing to get right. `resolveMenuActions` below is the uncached spelling
 * and is what this wraps.
 */
export function resolveMenuActionsMemo(
	type: MenuTargetType,
	isReadonly: boolean,
	menus: EditorMenusConfig = editorMenus
): readonly ContextMenuAction[] {
	let byTarget = memoByMenus.get(menus);
	if (!byTarget) {
		byTarget = new Map();
		memoByMenus.set(menus, byTarget);
	}
	const key = `${type}:${isReadonly}`;
	// **The key covers the list's CONTENTS, not just the container's identity.**
	// `resolveMenuActions` reads `menus[type][mode]`, and a host config whose
	// object is stable while that array is mutated in place — `push` an action
	// when a feature is enabled, the ordinary way to do it from plain JS — got
	// a permanently stale array back. That is the §18 shape again: the key
	// covered every input the function took as a parameter and missed the one it
	// read out of the object behind them. `editorMenus` itself is safe only
	// because `deepFreeze` seals the arrays by aliasing; a host config gets no
	// such treatment and `types.ts` documents `menus` as a live swappable prop.
	//
	// Compared element-wise against a stored COPY rather than by identity,
	// because an in-place mutation keeps the identity — and rather than by a
	// string fingerprint, because joining allocates on the keystroke path this
	// cache exists to protect. The list is a handful of ids, so the walk is
	// cheaper than the ~10 registry lookups it guards.
	const sourceIds = configuredIdList(
		menus[type] as MenuSectionConfig | undefined,
		isReadonly ? 'readonly' : 'edit'
	);
	const hit = byTarget.get(key);
	if (hit && hit.version === registryVersion && sameIdList(hit.sourceIds, sourceIds)) {
		return hit.actions;
	}
	// FROZEN before it enters the cache. The memo hands the SAME array to every
	// caller for a given `(menus, type, isReadonly)`, and `ContextBubble.svelte`
	// binds the result straight into a `$derived` — so a consumer that sorted or
	// pushed into it corrupted the cache for every other surface on the page, with
	// no error and no way to trace it back here. `Object.freeze` is the cheap
	// containment: a mutating consumer now throws in strict mode (every module in
	// this repo) rather than silently rewriting another surface's menu.
	//
	// The `.map((a) => Object.freeze(a))` this used to carry is gone, because
	// every value reachable from here is ALREADY frozen: built-ins are frozen at
	// registration (`deepFreeze` at the built-in table), host-registered ones at
	// `registerContextAction`, and
	// the disposer path restores `builtInActions.get(id)`. The extra map
	// described a risk the module had already closed, at a cost paid on every
	// cache miss.
	const actions = Object.freeze(resolveMenuActions(type, isReadonly, menus));
	byTarget.set(key, {
		version: registryVersion,
		sourceIds: sourceIds ? [...sourceIds] : null,
		actions
	});
	return actions;
}

/** Element-wise equality over two id lists, with `null` meaning "no list
 * configured". Short-circuits on identity first, which is the only case the
 * built-in frozen config can take. */
function sameIdList(a: readonly string[] | null, b: readonly string[] | null): boolean {
	if (a === b) return true;
	if (!a || !b || a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}

type RegistryMemoEntry = {
	version: number;
	/** A COPY of the configured list this entry was resolved from — the host
	 * keeps mutating the original, so the entry cannot hold a reference to it. */
	sourceIds: readonly string[] | null;
	actions: readonly ContextMenuAction[];
};
const memoByMenus = new WeakMap<EditorMenusConfig, Map<string, RegistryMemoEntry>>();

/** Bumped by every {@link writeRegistryEntry}, so {@link resolveMenuActionsMemo}
 * cannot serve a resolution built against a superseded registry entry. */
let registryVersion = 0;

/** The ONLY writer to `contextMenuRegistry` after the built-in table is sealed.
 *
 * Funnelling the six assignments and deletes that registration, its disposer and
 * `unregisterContextAction` used to spell through this ONE function is what
 * makes `registryVersion` a fact rather than a promise: a new write site is a
 * new call here, not a cache that silently forgets to invalidate. */
function writeRegistryEntry(id: string, action: ContextMenuAction | undefined): void {
	if (action) contextMenuRegistry[id] = action;
	else delete contextMenuRegistry[id];
	registryVersion++;
}

/**
 * A section's action-id list for `mode`, or `null` when the config does not
 * carry a usable one.
 *
 * `Array.isArray`, not `!ids`. The `!ids` guard covered a MISSING list and
 * nothing else, and the two ways it misses are both reachable from a plain-JS
 * host config (which nothing type-checks): `edit: 'copy'` iterated CHARACTERS,
 * emitting four bogus `unknown-action:` warnings for 'c'/'o'/'p'/'y' and an empty
 * menu, and `edit: {}` threw a `TypeError` from inside the caller's `$derived` —
 * blanking the menu, which is exactly what these guards exist to prevent. The
 * existing comment already claimed the behaviour ("a host config missing a
 * whole section (or a list) degrades to an empty menu instead of throwing"), so
 * the cast was the gap rather than the claim.
 *
 * The returned list is DE-DUPLICATED by `uniqueActionIds` below, for the same
 * reason this function exists at all rather than being written out per resolver.
 *
 * Exported because the table band's resolver asks the identical question of the
 * identical config and had NO guard: `{ enabled: true, table: { event: 'handle' } }`
 * passed its enablement check and then threw `TypeError: undefined is not
 * iterable` from inside `TableHandles`' own `$derived`, which blanked the bubble
 * and took the click handler down with it. Two resolvers of one config, two
 * answers; this is the one answer.
 */
export function sectionActionIds(
	section: MenuSectionConfig | undefined,
	mode: 'edit' | 'readonly',
	type: MenuTargetType
): readonly string[] | null {
	if (!section) return null;
	const ids = configuredIdList(section, mode);
	if (!ids) {
		warnOnce(`missing-list:${type}.${mode}`, missingContextMenuWarning('list', type, mode));
		return null;
	}
	return uniqueActionIds(ids);
}

/**
 * The RAW configured id list for `mode`, or `null` when `section` is absent or
 * the list is not an array.
 *
 * **This is the ONE place that knows which key holds the list**, and it exists
 * because {@link resolveMenuActionsMemo} has to read that key to build its cache
 * key. `resolveMenuActions` reads it too, indirectly through
 * {@link sectionActionIds}. A second spelling of "where do the ids live" is how
 * the memo's key came to cover the container's IDENTITY and not the container's
 * CONTENTS — the defect this audit lesson §18 records for this very function's
 * predecessor, reached from the other direction.
 *
 * Raw, not deduplicated: the memo fingerprints what the HOST can mutate, which
 * is the list itself. `uniqueActionIds` normalises it for the resolvers. Both
 * readers are in this file, so it is NOT exported — a name on the barrel is a
 * second way to spell an answer, and `sectionActionIds` is the public one.
 */
function configuredIdList(
	section: MenuSectionConfig | undefined,
	mode: 'edit' | 'readonly'
): readonly string[] | null {
	const ids = section?.[mode] as readonly string[] | undefined;
	return Array.isArray(ids) ? ids : null;
}

/**
 * `ids` with repeats removed, first occurrence winning.
 *
 * **A duplicate id is not a cosmetic defect, so the dedupe lives here rather
 * than in each resolver.** `TableHandles.svelte` renders the handle bubble's
 * band as `{#each … as a (a.id)}`, and Svelte THROWS `each_key_duplicate` on a
 * repeated key — which takes down the whole component, in production as well as
 * in dev, not just the bubble. The `Array.isArray` guard above exists because
 * `menus` is a plain-JS host config that nothing type-checks; a repeated entry
 * is the SAME class of input, reached by a typo rather than by a missing field,
 * and it arrives at two resolvers. So this is the one place the list is
 * normalised, for both of them.
 *
 * **Why `unique.length === ids.length ? ids : unique` and not a bare map.** The
 * un-duplicated case is the only one that ever ships, and this function runs at
 * RENDER time inside `$derived`s that re-evaluate on every caret write. Returning
 * the ORIGINAL array keeps the config object referentially intact on that path,
 * so a caller memoising on it does not miss. The `Set` is allocated either way —
 * which is not a regression, it is the same `Set` `resolveMenuActions` used to
 * build on every call before this moved here.
 */
export function uniqueActionIds(ids: readonly string[]): readonly string[] {
	const seen = new Set<string>();
	const unique: string[] = [];
	for (const id of ids) {
		if (seen.has(id)) continue;
		seen.add(id);
		unique.push(id);
	}
	return unique.length === ids.length ? ids : unique;
}

export function resolveMenuActions(
	type: MenuTargetType,
	isReadonly: boolean,
	menus: EditorMenusConfig = editorMenus
): ContextMenuAction[] {
	const actions: ContextMenuAction[] = [];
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
	// The `Array.isArray` guard — and the whole reason for it — lives in
	// `sectionActionIds` above, which owns the answer for both resolvers of this
	// config. This paragraph used to be a verbatim copy of that function's, which
	// is the module's own doctrine applied to prose: a rule stated once in a
	// comment and a second time at the call site is a rule that can drift, and a
	// reader auditing `resolveMenuActions` was pointed at a guard that was not in
	// it. The repeat-removal is there too now, for the same reason and for the
	// same reason it was a one-line `seen` here rather than the `each_key_duplicate`
	// throw it prevented.
	const ids = sectionActionIds(section, mode, type);
	if (!ids) return actions;
	for (const id of ids) {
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
 * No count is written beside this: one did, it was wrong within a few changes,
 * and a reader auditing it hunted for a second resolver that does not exist. A
 * count beside a "these are all of them" claim has to be re-derived every time a
 * site moves. See docs/details/editor-audit-lessons.md.
 */
export function lookupContextAction(id: string): ContextMenuAction | undefined {
	return Object.hasOwn(contextMenuRegistry, id) ? contextMenuRegistry[id] : undefined;
}

/**
 * The ONE "resolve an id, and if it is unknown warn once" ladder.
 *
 * It was written out three times — here in `resolveMenuActions`, again in
 * `actions.ts#runContextAction`, and again in
 * `table-handle-actions.svelte.ts` — and the two halves that MUST agree are the
 * ledger key (`unknown-action:${id}`) and the miss value. The keys agreed by
 * hand, deliberately: `TableHandles.svelte`'s own comment records that a ledger
 * keyed on the bare id, duplicated per site, reports one typo once per site, and
 * "'warn once' has to mean once, or the three sites disagree about what the
 * warning was". But the LADDER carrying that key was the thing that was
 * triplicated, and the three already disagreed on the miss value (`false` /
 * no push at all / `null`). A change to the key or to
 * `lookupContextAction`'s own-prototype rule reached one or two of them.
 *
 * {@link lookupContextAction} stays exported for callers that legitimately do
 * not want the warning (the `resolveMenuActions` loop, which reports a
 * readonly-unsafe action as well and so has its own branch). This is the
 * warned form.
 */
export function lookupOrWarn(id: string): ContextMenuAction | null {
	const action = lookupContextAction(id);
	if (action) return action;
	warnOnce(`unknown-action:${id}`, unknownContextActionWarning(id));
	return null;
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
 * The module's rule for a warning is "one resolution, one warning", which is a
 * REQUIREMENT on any site reached more than once: `resolveMenuActions` runs inside
 * a `$derived` on every `contextMenu` write, so a host typo warned once per caret
 * move — hundreds of identical lines for one fault, which trains a reader to skip
 * the warning that matters. The key is the caller's own identity, because "once"
 * has to mean once per FAULT.
 *
 * A plain `Set` rather than a Svelte-reactive one on purpose: this is read from
 * `TableHandles`' `bubbleButtons` `$derived`, and a reactive collection read there
 * would make the derived self-invalidating on its own write.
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
	// **NO `Editor:` prefix**, and that is load-bearing since the reports moved to
	// `state/defer.ts`'s `reportDegradation`, which adds it. The prefix used to be
	// here because every caller wrote `console.error(contextActionFailedMessage(id),
	// error)` directly; routing them through the seam left the string carrying a
	// prefix the seam supplies, and every report became "Editor: Editor: …".
	//
	// **The prefix is part of the SEAM's contract, not this message's.** It is the
	// `defer.ts` header's job ("Every swallowed `catch` needs a named benign
	// cause"), and a future fourth reporter that forgets to add it is a different
	// bug from this one; `surface.test.ts`'s swallow fence reads the seam.
	return `context action "${id}" failed.`;
}

/**
 * The band arm's decline, which is a FAULT-shaped silence rather than a decline.
 *
 * `TableHandles.svelte#act` has two dispatch arms and only one of them reaches
 * `settleActionResult`. The band arm returns `false` for "this band no longer
 * exists" (`table-handles.ts`), which is the documented NORMAL answer on that
 * path — so it short-circuited before the ladder, before any log, and before the
 * bubble's own teardown. The result was a mounted bubble over a band the user can
 * no longer act on, `aria-expanded` still true, focus not reclaimed, and nothing
 * anywhere recording why.
 *
 * Separate from {@link contextActionFailedMessage} because that one reports an
 * action that threw or rejected — third-party code misbehaving — while this
 * reports the SURFACE's own band going stale underneath it. Collapsing them would
 * make a host's broken action indistinguishable from the editor noticing a deleted
 * row.
 *
 * **No `Editor:` prefix, for the reason {@link contextActionFailedMessage} dropped
 * its own:** `state/defer.ts#reportDegradation` adds it, and it is the seam every
 * report is supposed to go through. This string still reached a bare
 * `console.warn` at its one DEV-guarded call site, so the prefix happened to be
 * right — which is exactly how it would have survived the obvious follow-up
 * ("route this through the seam too") and started printing `Editor: Editor: …`.
 */
export function bandActionDeclinedMessage(id: string): string {
	return `table band action "${id}" declined — the band is stale; the bubble was torn down.`;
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
export const COPY_ACTION_IDS = freezeIdList(['copy', 'copyText']);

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
	// without erroring while the predicate beside it still type-checked).
	if (
		action.palette !== undefined &&
		!(PALETTE_IDS as readonly string[]).includes(action.palette)
	) {
		throw new Error(`Editor: registerContextAction has an unknown palette "${action.palette}".`);
	}
	// ONE stack per id, and the registry entry is always its TOP.
	//
	// A single captured `previous` cannot be abandoned safely. Two registrations
	// of one id, disposed in registration order — the normal teardown order for
	// two hosts, or one host effect re-running:
	// A registers `open` → previous = builtIn, installs A1, disposer dA
	// B registers `open` → previous = A1,   installs B1, disposer dB
	// dA() → the entry is B1, not A1 → must give up, or it clobbers B
	// dB() → restores its own `previous`, i.e. A1
	// After both hosts are gone the Open action is a dead callback, permanently
	// overriding the built-in, with no error and no log. **The guard that stops A
	// clobbering B is exactly what loses the built-in.**
	//
	// A stack fixes it in the same shape: removing a superseded registration
	// leaves the top (still B) in place, and emptying the stack falls back to
	// `builtInActions`. Disposal order stops mattering — LIFO, FIFO and
	// interleaved all converge, and a double-dispose is a no-op because the
	// entry is no longer on the stack.
	const stack = registrationStack(action.id);
	const installed = Object.freeze({ ...action });
	stack.push(installed);
	writeRegistryEntry(action.id, installed);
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
			writeRegistryEntry(action.id, top);
			return;
		}
		registrationStacks.delete(action.id);
		writeRegistryEntry(action.id, builtInActions.get(action.id));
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
	writeRegistryEntry(id, builtInActions.get(id));
}
