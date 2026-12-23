import { DEV } from "esm-env";
import type { Component } from "svelte";
import type { Editor } from "@tiptap/core";
import { mergeOrSplit, TABLE_BAND, tableHandleCommands } from "./table-handles";
import { isRenderableHref, openInNewTab } from "./link-url";
import { reportDegradation } from "./state/defer";
import { copyText } from "./clipboard";
import { PALETTE_IDS, PALETTE_LABELS, type PaletteId } from "./constants";
import { deleteImageAtElement, editorMount, focusedChain, selectElement } from "./menu-dom";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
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
  Unlink,
} from "@lucide/svelte";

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
  event: "hover" | "selection" | "handle" | "click";
  edit: readonly string[];
  readonly: readonly string[];
};

/**
 * The three "may THIS trigger open THIS section's bubble?" gates, in one home
 * because "not configured" is a decision each of the three states takes on
 * purpose rather than an emergent difference between two spellings of the same
 * check.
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
  return section.event === "hover" || section.event === "click";
}

/** Narrower than {@link sectionOpensOnPress}: the pointer-resting open path
 * arms only for a `hover` section, so a host that moved a section to `click`
 * does not also get the hover bubble. */
export function sectionOpensOnHover(section: MenuSectionConfig | undefined): boolean {
  return section?.event === "hover";
}

/** The table row/column band handles (`TableHandles.svelte`). */
export function sectionOpensOnHandle(section: MenuSectionConfig | undefined): boolean {
  return section?.event === "handle";
}

/**
 * Whether the table band handles are ENABLED — the whole predicate, not one half.
 *
 * The composite test is a POLICY rather than an incidental condition, so the two
 * halves have to stay together at every arm: a host that moves
 * `menus.table.event` to `'click'` wants the handles to disappear entirely, not
 * merely to stop opening bubbles. `menus.enabled` is the half most likely to be
 * dropped — it is the global switch, and a surface that forgets it still works
 * in a test whose config leaves menus enabled. So the whole policy is ONE
 * function. See docs/details/editor-context-menus.md.
 */
export function menusEnableTableHandles(menus: EditorMenusConfig): boolean {
  return menus.enabled && sectionOpensOnHandle(menus.table);
}

/** The four sections, in the config's own order. NOT exported: this is a walk
 * over the type, and a second module holding a copy of it would be a second
 * answer to "which sections does the config have". */
const MENU_TARGET_TYPES = [
  "link",
  "image",
  "table",
  "text",
] as const satisfies readonly MenuTargetType[];

/**
 * Can this section's own `event` open it AT ALL?
 *
 * The module has three opener gates plus the caret-driven selection path, and
 * each target type consults only SOME of them: link/image open on a press or a
 * hover ({@link sectionOpensOnPress}), text opens on the selection alone (`
 * 'selection'`, read by the bubble state's refresh), table opens on the band
 * handles alone ({@link sectionOpensOnHandle}). A section whose `event` names a
 * trigger its own type never asks for is a section that never opens.
 */
function sectionCanOpen(type: MenuTargetType, section: MenuSectionConfig): boolean {
  if (type === "text") return section.event === "selection";
  if (type === "table") return sectionOpensOnHandle(section);
  return sectionOpensOnPress(section);
}

/** Whether a section names any action at all — the only case where a section
 * that never opens is a fault rather than an empty one. */
function sectionNamesActions(section: MenuSectionConfig): boolean {
  return [section.edit, section.readonly].some((list) => Array.isArray(list) && list.length > 0);
}

/**
 * The DEV warning for a section that names actions its own `event` can never
 * open. One builder, because the fault is one fault: the host's trigger and the
 * section's type disagree.
 *
 * The expected vocabulary is spelled out in the message rather than left to the
 * reader, since "unreachable" alone does not say which value would have worked —
 * and the two vocabularies differ by type (`text` is caret-driven, so `'hover'`
 * is not a slower way to open it, it is no way at all).
 */
function unreachableSectionWarning(type: MenuTargetType, event: string): string {
  const expected =
    type === "text" ? "'selection'" : type === "table" ? "'handle'" : "'hover' or 'click'";
  return `Editor: context-menu section "${type}" is set to event "${event}", which never opens it — ${type} opens on ${expected}; its actions are unreachable.`;
}

/**
 * Report a configured section that can never open, once per section.
 *
 * The module already reports the other two ways a configured action disappears:
 * `unknownContextActionWarning` for an id the registry does not have, and
 * `missingContextMenuWarning` for a section or mode list that is absent. Both of
 * those run inside a RESOLVER, which is what makes this the third case and the
 * one neither can see — a section that never opens is never resolved, so nothing
 * ever asks it anything. The host sees a bubble that simply does not appear.
 * `menus.text.event: 'hover'` is the shape: the text bubble is caret-driven, and
 * the press/hover paths only ever resolve a link/image target.
 *
 * Which is why the CALL is not in a resolver either: this has to be asked from a
 * path that runs for every config, whatever it says. `wireEditorInstance` (see
 * mount-editor.ts) is where a host's config first meets the module, so one call
 * there covers the shipped component and a rewiring host alike.
 *
 * `menus.enabled: false` is deliberately NOT reported: turning the whole surface
 * off is the documented global switch, so a config that keeps its id lists and
 * disables the menus is doing exactly what it says. DEV-only and once per fault,
 * through `warnOnce`.
 */
export function warnUnreachableMenus(menus: EditorMenusConfig): void {
  if (!menus.enabled) return;
  for (const type of MENU_TARGET_TYPES) {
    // Read through the same optional lookup every resolver uses: a partial
    // config is `missingContextMenuWarning`'s fault, not this one's.
    const section = menus[type] as MenuSectionConfig | undefined;
    if (!section || !sectionNamesActions(section)) continue;
    if (sectionCanOpen(type, section)) continue;
    warnOnce(`unreachable-section:${type}`, unreachableSectionWarning(type, String(section.event)));
  }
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
 * The table actions the SELECTION bubble (`ContextBubble`) keeps.
 *
 * ONE: `mergeOrSplit`, the only entry in `TABLE_BAND` that acts on the
 * SELECTION rather than on a band. Everything else there is a BAND action —
 * insert or delete a row/column, toggle a header — addressed by a handle, and
 * `TableHandles` renders that menu where those handles are. The selection
 * bubble used to list the whole section, which made it a second and larger copy
 * of the band menu beside a table that already has one.
 *
 * A HOST-SUPPLIED action for the selection bubble goes in `menus.text.edit`:
 * that section applies to a text selection inside a table too, so the escape
 * hatch already exists and this list stays about the built-ins, whose meaning
 * (selection vs band) the module is the one that decides.
 */
export const SELECTION_TABLE_ACTION_IDS: readonly string[] = Object.freeze(["mergeOrSplit"]);

/** The hover-open delay the shipped config uses, and the fallback for a host
 * config that names no usable one. */
export const DEFAULT_SHOW_DELAY_MS = 350;

/**
 * The hover-open delay, made safe to hand to a timer.
 *
 * `showDelay` reaches `setTimeout` through `createTimeout` (`state/hover.ts`),
 * and a `setTimeout` delay that is not a finite, non-negative number is
 * coerced to `0` — so a host config with `showDelay: undefined`, `NaN`, a
 * numeric STRING, or a negative value did not merely look odd, it opened the
 * bubble the instant the pointer touched a link, on every pointermove.
 *
 * `enabled` and the section `event`s are plain booleans/strings whose
 * `undefined` is falsy in the safe direction; this is the one numeric field,
 * which is why it gets the one normalizer. Explicit validation rather than a
 * `??` default: `NaN ?? 350` is `NaN`.
 */
export function hoverShowDelayMs(menus: Pick<EditorMenusConfig, "showDelay">): number {
  const ms = menus.showDelay;
  return Number.isFinite(ms) && ms >= 0 ? ms : DEFAULT_SHOW_DELAY_MS;
}

/**
 * The action ids that render as a TOGGLE — the ones whose button carries
 * `aria-pressed` and whose pressed state the surface must track.
 *
 * A rule spelled in two places fails SILENTLY, and `registerContextAction` is a
 * documented extension point, so a host registering its own toggle must not get
 * a button that renders and dispatches with no pressed state. This list decides
 * WHICH controls are in that set; `a11y.dom.test.ts` decides the attribute is
 * visible by fencing that every `aria-pressed` also renders `class:is-on` (no
 * stylesheet keys off the attribute).
 *
 * A host adds its id here **and** to `editorMenus.text.edit` — which SPREADS
 * this array, so the second half cannot be forgotten. Spell it a second time
 * there as four literals and the documented extension step produces a toggle
 * the selection bubble never renders.
 *
 * Declared ABOVE `editorMenus` for that reason: a set the default config
 * depends on has to exist before it.
 */
export const TOGGLE_ACTION_IDS = freezeIdList(["bold", "italic", "strike", "code"]);

export function isToggleAction(id: string): boolean {
  return TOGGLE_ACTION_IDS.includes(id);
}

/**
 * The action ids whose `run` REFUSES an unsafe target URL, and which therefore
 * render disabled while the target's href/src is not `isRenderableHref`.
 *
 * A set of ids that THREE places must agree about (the bubble's `disabled`
 * attribute, its tip, and the click guard), where disagreement is silent — a
 * guard that refuses while the attribute stays live is a live button that
 * silently refuses. `copy` belongs here for the same reason as `open`: copying
 * a `javascript:` href to the clipboard executes nothing in-app but hands the
 * user something that will elsewhere.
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
export const HREF_GATED_ACTION_IDS = freezeIdList(["open", "copy"]);

export function isHrefGatedAction(id: string): boolean {
  return HREF_GATED_ACTION_IDS.includes(id);
}

export const editorMenus = {
  enabled: true,
  /** Hover trigger delay, ms — hover is the default link/image trigger. */
  showDelay: DEFAULT_SHOW_DELAY_MS,
  link: {
    event: "hover",
    edit: ["open", "copy", "editLink", "removeLink"],
    // The SAME array, not a second spelling: see `HREF_GATED_ACTION_IDS`.
    readonly: HREF_GATED_ACTION_IDS,
  },
  image: {
    event: "hover",
    edit: ["open", "copy", "editImage", "removeImage"],
    readonly: HREF_GATED_ACTION_IDS,
  },
  table: {
    // `handle`: the Notion-style row/column handles (TableHandles.svelte)
    // own the table UX — no caret-triggered bubble. When a handle selects
    // a band, the bubble shows that band's actions from `edit` below,
    // filtered by `bandSideOf` in `table-handle-actions.svelte.ts`. The band
    // filter — and therefore the reason `mergeOrSplit` appears in this `edit`
    // list but never in a row/column band — lives entirely in the handles
    // file.
    event: "handle",
    // The table action ids, DERIVED from `TABLE_BAND` rather than written out:
    // `resolveBandActions` INTERSECTS this list with `TABLE_BAND`, so a band
    // key that never reached here would render nothing AND report nothing
    // (`resolveMenuActions`' `warnOnce` never fires for an id that IS in the
    // registry and merely absent from this configuration). The two band-less
    // ids are IN `TABLE_BAND` too (`deleteTable`, `mergeOrSplit`, both
    // `side: null`), so the derivation has no literal left to keep in step.
    //
    // KEY ORDER IS THE MENU ORDER: the resolved ids are what the bubble
    // renders top to bottom, so `TABLE_BAND` is where a row is inserted, and
    // reordering it changes the UI. See docs/details/editor-context-menus.md.
    edit: [...Object.keys(TABLE_BAND)],
    readonly: [],
  },
  text: {
    // `selection`: the bubble menu over a non-empty text selection. The
    // readonly view has no toolbar, so its bubble carries just Copy — the
    // only action that makes sense over a read-only selection.
    //
    // INSIDE A CODE BLOCK the edit list narrows to the copy actions too
    // (`resolveCodeBlockSelectionActions`): a code block holds no marks and
    // no link, so the formatting rows would be dead controls there.
    event: "selection",
    // The four toggles are `TOGGLE_ACTION_IDS` SPREAD, not re-spelled, so
    // adding one to the set adds it here.
    edit: [...TOGGLE_ACTION_IDS, "bubbleLink", "color", "highlight", "clear", "copyText"],
    readonly: ["copyText"],
  },
} as const satisfies EditorMenusConfig;

// Prevent host mutation (`editorMenus.enabled = false`) leaking across
// instances. Note the failure mode is a THROW, not a silent no-op: the module
// is ESM (strict mode), so assigning to a frozen property raises
// `TypeError: Cannot assign to read only property`. That is the desired
// outcome — a host that tries it learns immediately — but it means "my config
// did not take" debugs should start here, not in the consumer. Deep-frozen
// recursively so a new section/array can't slip in unfrozen.
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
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
 * `deepFreeze` reaches the lists by ALIASING, not by intent, so the policy
 * cannot be left to which layout modifier the caller passed: `link.readonly`
 * and `image.readonly` ARE the `HREF_GATED_ACTION_IDS` array, while
 * `text.edit` is a SPREAD COPY. All three are documented host extension points
 * on the same surface, so they get the same policy — `freezeIdList` at each
 * declaration.
 *
 * The freeze is unconditional, like `deepFreeze`: the throw is the documented,
 * desired outcome (a host that mutates one of these learns immediately rather
 * than leaking the change across instances), and a list that threw only in DEV
 * would be a third answer.
 *
 * `Object.freeze` and not `deepFreeze`: these are flat string arrays, so the
 * recursive walk has nothing to add.
 *
 * The RETURN TYPE is `Readonly<T>`, not `T`: `Object.freeze` returns a
 * readonly value, and a signature that says otherwise hands a host a MUTABLE
 * type for a frozen array. `HREF_GATED_ACTION_IDS.push('evil')` compiled
 * cleanly and then threw `TypeError: Cannot add property evil, object is not
 * extensible` at runtime — the "learn immediately" outcome the docstring
 * wants, reached through a compile-time hole instead of a compile error.
 */
function freezeIdList<T extends readonly string[]>(ids: T): Readonly<T> {
  Object.freeze(ids);
  return ids;
}

export type MenuTargetType = "link" | "image" | "table" | "text";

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
  hook?: "editLink" | "bubbleLink" | "editImage";
  /**
   * Render this action as a trigger for one of the four palette panels.
   *
   * All FOUR, because `PALETTE_IDS` — the tuple this module's own vocabulary is
   * built from — also contains `ctxColor`/`ctxHighlight`: the `ctx*` ids exist
   * because a bubble must not displace the panel-slot toolbar form, so an action
   * rendered IN a bubble has to open the `ctx*` one.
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
 * The three copies of this question are not redundant: `runContextAction` and
 * `runMenuAction` test the live editor at DISPATCH time, while
 * `resolveMenuActions` filters a list at RENDER time and additionally warns per
 * dropped id. But a fourth spelling is a fourth place to forget the flag, and
 * the failure is quiet in the dispatch halves: an action dropped where nothing
 * is rendered looks identical to an action that was never registered.
 *
 * Kept beside the field it reads, per the same rule as the palette vocabulary:
 * a predicate that has to be imported from a second module to check a second
 * module's type is one refactor away from being wrong in one of them.
 */
export function actionAllowedInReadonly(action: Pick<ContextMenuAction, "readonlySafe">): boolean {
  return action.readonlySafe === true;
}

/**
 * The action registry. **Exported for this module's own tests, which need an
 * observation point** — they assert what a built-in id resolves to, that an
 * entry is frozen, and that a stack unwinds in registration order, none of which
 * is reachable through `lookupContextAction` alone.
 *
 * The EXPOSURE is the thing to watch: the export is on no barrel, and only the
 * ENTRIES are sealed — a host that reached the map could assign over it and
 * change every later instance. `surface.dom.test.ts` fences it off both barrels, so
 * "not on any barrel" is checked rather than asserted here.
 */
export const contextMenuRegistry: Record<string, ContextMenuAction> = {
  open: {
    id: "open",
    label: "Open",
    icon: ArrowUpRight,
    readonlySafe: true,
    run: ({ editor, href, src }) => {
      const url = href ?? src;
      // Unsafe hrefs render disabled in the bubble — but a programmatic
      // dispatch (or a stale anchor) must not silently no-op either.
      // Return false so callers can tell reject from success.
      if (!isRenderableHref(url)) return false;
      openInNewTab(url, editorMount(editor));
      return true;
    },
  },
  copy: {
    id: "copy",
    label: "Copy URL",
    icon: Copy,
    readonlySafe: true,
    run: ({ editor, href, src }) => {
      const url = href ?? src;
      // Same gate as `open` above: without it a `javascript:` or
      // `data:text/html` href reaches the clipboard. Nothing executes
      // in-app, but the user only has to paste it somewhere that does.
      if (!isRenderableHref(url)) return false;
      return copyText(url, editorMount(editor));
    },
  },
  copyText: {
    id: "copyText",
    label: "Copy",
    icon: Copy,
    readonlySafe: true,
    run: ({ editor }) => {
      const { from, to, empty } = editor.state.selection;
      if (empty) return false;
      return copyText(editor.state.doc.textBetween(from, to, " "), editorMount(editor));
    },
  },
  editLink: { id: "editLink", label: "Edit", icon: Pencil, hook: "editLink" },
  removeLink: {
    id: "removeLink",
    label: "Remove",
    icon: Unlink,
    danger: true,
    run: ({ editor, el }) => {
      if (!el) return false;
      // Guarded: a detached anchor must not clear the caret's link.
      if (!selectElement(editor, el)) return false;
      return focusedChain(editor).extendMarkRange("link").unsetLink().run();
    },
  },
  editImage: { id: "editImage", label: "Edit alt text", icon: Pencil, hook: "editImage" },
  removeImage: {
    id: "removeImage",
    label: "Remove",
    icon: Trash2,
    danger: true,
    run: ({ editor, el }) => {
      if (!el) return false;
      return deleteImageAtElement(editor, el);
    },
  },
  addRowBefore: {
    id: "addRowBefore",
    label: "Insert row above",
    icon: ChevronUp,
    run: ({ editor }) => focusedChain(editor).addRowBefore().run(),
  },
  addRowAfter: {
    id: "addRowAfter",
    label: "Insert row below",
    icon: ChevronDown,
    run: ({ editor }) => focusedChain(editor).addRowAfter().run(),
  },
  addColumnBefore: {
    id: "addColumnBefore",
    label: "Insert column left",
    icon: ChevronLeft,
    run: ({ editor }) => focusedChain(editor).addColumnBefore().run(),
  },
  addColumnAfter: {
    id: "addColumnAfter",
    label: "Insert column right",
    icon: ChevronRight,
    run: ({ editor }) => focusedChain(editor).addColumnAfter().run(),
  },
  // The four MOVE actions. The row/column bubble dispatches `TABLE_BAND`'s
  // command (which names the band); these registry `run`s are the caret-scoped
  // form, for a host that dispatches the id outside a band — `moveBandBy`
  // resolves the band from the caret when no index arrives.
  moveRowUp: {
    id: "moveRowUp",
    label: "Move row up",
    icon: ArrowUp,
    run: ({ editor }) => tableHandleCommands.moveRowUp(editor),
  },
  moveRowDown: {
    id: "moveRowDown",
    label: "Move row down",
    icon: ArrowDown,
    run: ({ editor }) => tableHandleCommands.moveRowDown(editor),
  },
  moveColumnLeft: {
    id: "moveColumnLeft",
    label: "Move column left",
    icon: ArrowLeft,
    run: ({ editor }) => tableHandleCommands.moveColumnLeft(editor),
  },
  moveColumnRight: {
    id: "moveColumnRight",
    label: "Move column right",
    icon: ArrowRight,
    run: ({ editor }) => tableHandleCommands.moveColumnRight(editor),
  },
  deleteRow: {
    id: "deleteRow",
    label: "Delete row",
    icon: Trash2,
    danger: true,
    run: ({ editor }) => focusedChain(editor).deleteRow().run(),
  },
  deleteColumn: {
    id: "deleteColumn",
    label: "Delete column",
    icon: Trash2,
    danger: true,
    run: ({ editor }) => focusedChain(editor).deleteColumn().run(),
  },
  deleteTable: {
    id: "deleteTable",
    label: "Delete table",
    icon: Table2,
    danger: true,
    run: ({ editor }) => focusedChain(editor).deleteTable().run(),
  },
  toggleHeaderRow: {
    id: "toggleHeaderRow",
    label: "Toggle header row",
    icon: PanelTop,
    run: ({ editor }) => focusedChain(editor).toggleHeaderRow().run(),
  },
  toggleHeaderColumn: {
    id: "toggleHeaderColumn",
    label: "Toggle header column",
    icon: PanelLeft,
    run: ({ editor }) => focusedChain(editor).toggleHeaderColumn().run(),
  },
  // One smart action: merges when several cells are selected, splits a
  // merged cell otherwise (see mergeOrSplit in table-handles.ts). The label
  // stays state-independent on purpose — the bubble cannot know the
  // selection shape without a layout read; the action picks correctly.
  mergeOrSplit: {
    id: "mergeOrSplit",
    label: "Merge or split cells",
    icon: TableCellsMerge,
    run: ({ editor }) => mergeOrSplit(editor),
  },
  bold: {
    id: "bold",
    label: "Bold",
    icon: Bold,
    run: ({ editor }) => focusedChain(editor).toggleBold().run(),
  },
  italic: {
    id: "italic",
    label: "Italic",
    icon: Italic,
    run: ({ editor }) => focusedChain(editor).toggleItalic().run(),
  },
  strike: {
    id: "strike",
    label: "Strikethrough",
    icon: Strikethrough,
    run: ({ editor }) => focusedChain(editor).toggleStrike().run(),
  },
  code: {
    id: "code",
    label: "Inline code",
    icon: Code,
    run: ({ editor }) => focusedChain(editor).toggleCode().run(),
  },
  bubbleLink: { id: "bubbleLink", label: "Link", icon: LinkIcon, hook: "bubbleLink" },
  color: { id: "color", label: PALETTE_LABELS.color, palette: "color" },
  highlight: { id: "highlight", label: PALETTE_LABELS.highlight, palette: "highlight" },
  clear: {
    id: "clear",
    label: "Clear formatting",
    icon: Eraser,
    // Marks-only (not clearNodes): the bubble acts on a text selection
    // where unwrapping blocks/headings would surprise; the toolbar's
    // "Clear marks and nodes" is the full reset. Labels differ on purpose.
    run: ({ editor }) => focusedChain(editor).unsetAllMarks().run(),
  },
};
Object.setPrototypeOf(contextMenuRegistry, null);

/**
 * {@link resolveMenuActions}, memoised on everything that can change its answer.
 *
 * Every caller derives this inside a `$derived` whose invalidation edge is a
 * whole `ContextMenuTarget` OBJECT — Svelte cannot track a sub-field of a raw
 * signal, so the memo key differs every keystroke even though the real inputs
 * never do. The answer was therefore re-derived per keystroke to produce a
 * byte-identical array, on the one path the module documents as the only one
 * that runs on every keystroke.
 *
 * The key has FOUR inputs, and two of them are the ones a key built from
 * arguments misses: the registry's runtime version (`registryVersion`) and the
 * CONTENTS of `menus[type][mode]`. `menus` is the outer key, compared by
 * IDENTITY — the only correct comparison for a host config object, and no deep
 * compare. The inner map is bounded by the `(type × isReadonly)` pair count, so
 * a stale entry is overwritten rather than left beside a new key.
 *
 * See docs/details/editor-context-menus.md.
 */
export function resolveMenuActionsMemo(
  type: MenuTargetType,
  isReadonly: boolean,
  menus: EditorMenusConfig = editorMenus,
): readonly ContextMenuAction[] {
  let byTarget = memoByMenus.get(menus);
  // A NEW identity, which is either a legitimate swap (a feature flag, a
  // different surface) or the inline-literal mistake `HostProps.menus`
  // documents. Only the second keeps happening, and it is what the warning
  // below looks for.
  const newIdentity = !byTarget;
  if (!byTarget) {
    byTarget = new Map();
    memoByMenus.set(menus, byTarget);
  }
  const key = `${type}:${isReadonly}`;
  // The key covers the list's CONTENTS, not just the container's identity: a
  // host config whose object is stable while that array is mutated in place
  // would otherwise get a permanently stale array back. Compared element-wise
  // against a stored COPY, because an in-place mutation keeps the identity.
  const sourceIds = configuredIdList(
    menus[type] as MenuSectionConfig | undefined,
    isReadonly ? "readonly" : "edit",
  );
  const hit = byTarget.get(key);
  if (hit && hit.version === registryVersion && sameIdList(hit.sourceIds, sourceIds)) {
    return hit.actions;
  }
  // FROZEN before it enters the cache. The memo hands the SAME array to every
  // caller for a given `(menus, type, isReadonly)`, and a consumer that sorted
  // or pushed into it would corrupt the cache for every other surface on the
  // page, with no error and no way to trace it back here. `Object.freeze` is
  // the cheap containment: a mutating consumer throws in strict mode rather
  // than silently rewriting another surface's menu.
  const actions = Object.freeze(resolveMenuActions(type, isReadonly, menus));
  byTarget.set(key, {
    version: registryVersion,
    sourceIds: sourceIds ? [...sourceIds] : null,
    actions,
  });
  noteMenusIdentity(key, actions, newIdentity);
  return actions;
}

/** What the identity-churn warning compares against — NOT a cache. */
let lastResolution: { key: string; ids: string } | null = null;
/** Consecutive new identities that resolved to the SAME answers. See below. */
let churnRepeats = 0;
/** DEV-only, once per page: a host that fixes its literal does not need the
 * warning again, and one that does not need it repeated every keystroke. */
let warnedMenusChurn = false;

/**
 * Warn, in DEV, after the SAME answer has arrived under NEW object identities
 * several times in a row.
 *
 * That is the fingerprint of an inline literal in a host template — the mistake
 * `HostProps.menus` documents at length, and one whose failure is invisible: the
 * memo misses on every call (allocating a fresh WeakMap entry each render too),
 * so the bubble re-derives an identical array per caret tick while everything
 * still LOOKS correct.
 *
 * A REPEAT COUNT, not a single miss. One new object that resolves to the same
 * actions is ordinary — a host swapping a copy in behind a feature flag, two
 * editors with their own configs, or a test exercising the memo — and warning on
 * that would fire on correct code. A render loop produces the pattern several
 * times a second, which is what the threshold keys on.
 */
function noteMenusIdentity(
  key: string,
  actions: readonly ContextMenuAction[],
  newIdentity: boolean,
): void {
  const ids = actions.map((action) => action.id).join("|");
  const repeated = newIdentity && lastResolution?.key === key && lastResolution.ids === ids;
  churnRepeats = repeated ? churnRepeats + 1 : 0;
  if (churnRepeats >= MENUS_CHURN_WARN_AFTER && !warnedMenusChurn) {
    warnedMenusChurn = true;
    reportDegradation(
      "the `menus` prop keeps arriving as a NEW object that resolves to the same actions — hoist it out of the template; the action memo is keyed on its identity.",
    );
  }
  lastResolution = { key, ids };
}

/** Consecutive repeats before the DEV warning above. Three is enough to tell a
 * render loop from a one-off swap, and small enough to catch it on first use. */
const MENUS_CHURN_WARN_AFTER = 3;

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

/** Subscribers told that the registry changed. See {@link onRegistryChange}. */
const registryListeners = new Set<() => void>();

/**
 * Be told when the context-menu registry changes, from inside a rune scope.
 *
 * `registryVersion` above is enough for the MEMO, which re-reads it on every
 * call — but not for the `$derived`s that call the memo. They track runes, and a
 * plain module `let` is not one, so a host registering (or unregistering) an
 * action while a bubble was open rendered the OLD row set: nothing re-ran the
 * derived, and for a link/image bubble nothing else invalidates it either (a
 * text bubble happened to self-heal because the caret rewrites `contextMenu`
 * every transaction).
 *
 * This module cannot own a `$state` — it is a plain `.ts`, and putting runes in
 * one is the shape `panel.svelte.ts` documents a refusal of. So the CHANGE is
 * published here and the reactive tick stays with the component that renders:
 * subscribe in an `onMount` and `void tick` inside the derived. The returned
 * disposer is the subscription's whole teardown.
 */
export function onRegistryChange(listener: () => void): () => void {
  registryListeners.add(listener);
  return () => {
    registryListeners.delete(listener);
  };
}

/** The ONLY writer to `contextMenuRegistry` after the built-in table is sealed.
 *
 * Funnelling every assignment and delete through this ONE function is what makes
 * `registryVersion` a fact rather than a promise: a new write site is a new call
 * here, not a cache that silently forgets to invalidate. */
function writeRegistryEntry(id: string, action: ContextMenuAction | undefined): void {
  if (action) contextMenuRegistry[id] = action;
  else delete contextMenuRegistry[id];
  registryVersion++;
  // Snapshot, for the reason `panel.svelte.ts#dispatchHooks` gives: a listener
  // that (un)subscribes another would otherwise mutate the set mid-iteration.
  for (const listener of [...registryListeners]) {
    try {
      listener();
    } catch {
      // A subscriber is a component's rune write. One that throws must not
      // stop the rest, and this runs on a host-facing registration call with
      // no status row to report into.
    }
  }
}

/**
 * A section's action-id list for `mode`, or `null` when the config does not
 * carry a usable one.
 *
 * `Array.isArray`, not `!ids`. The `!ids` guard covered a MISSING list and
 * nothing else, and the two ways it misses are both reachable from a plain-JS
 * host config (which nothing type-checks): `edit: 'copy'` iterated CHARACTERS,
 * emitting four bogus `unknown-action:` warnings and an empty menu, and
 * `edit: {}` threw a `TypeError` from inside the caller's `$derived` — blanking
 * the menu, which is exactly what these guards exist to prevent.
 *
 * The returned list is DE-DUPLICATED by `uniqueActionIds` below, for the same
 * reason this function exists at all rather than being written out per resolver.
 *
 * Exported because the table band's resolver asks the identical question of the
 * identical config, so the two cannot disagree about whether a repeat is legal.
 */
export function sectionActionIds(
  section: MenuSectionConfig | undefined,
  mode: "edit" | "readonly",
  type: MenuTargetType,
): readonly string[] | null {
  if (!section) return null;
  const ids = configuredIdList(section, mode);
  if (!ids) {
    warnOnce(`missing-list:${type}.${mode}`, missingContextMenuWarning("list", type, mode));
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
 * key. A second spelling of "where do the ids live" is how the memo's key came
 * to cover the container's IDENTITY and not the container's CONTENTS.
 *
 * Raw, not deduplicated: the memo fingerprints what the HOST can mutate, which
 * is the list itself. `uniqueActionIds` normalises it for the resolvers. Both
 * readers are in this file, so it is NOT exported — a name on the barrel is a
 * second way to spell an answer, and `sectionActionIds` is the public one.
 */
function configuredIdList(
  section: MenuSectionConfig | undefined,
  mode: "edit" | "readonly",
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
 * so a caller memoising on it does not miss.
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

/**
 * The selection-scoped table list, memoized beside the resolver it filters (the
 * bubble used to hand-roll the same `{ menus, version }` cache, so a fix could
 * reach one path and miss the other). Frozen: the value is shared.
 */
const selectionTableMemo = new WeakMap<EditorMenusConfig, RegistryMemoEntry>();

export function resolveSelectionTableActions(
  menus: EditorMenusConfig = editorMenus,
): readonly ContextMenuAction[] {
  // The SAME contents fingerprint `resolveMenuActionsMemo` reads, for the same
  // reason: `menus` is the outer key and it is compared by IDENTITY, so a host
  // that edits `menus.table.edit` IN PLACE keeps that key. Delegating to the
  // memoized resolver was not enough on its own — the outer entry was a cache
  // in front of it, keyed only on `version`, so it handed back the previous
  // filtered array for the life of the config. `sourceIds` is stored as a COPY
  // because the host keeps mutating the original.
  const sourceIds = configuredIdList(menus.table as MenuSectionConfig | undefined, "edit");
  const hit = selectionTableMemo.get(menus);
  if (hit && hit.version === registryVersion && sameIdList(hit.sourceIds, sourceIds))
    return hit.actions;
  // FROZEN: the value is shared by every consumer of the bubble, so a mutating
  // one would poison the cache silently.
  const actions = Object.freeze(
    resolveMenuActionsMemo("table", false, menus).filter((action) =>
      SELECTION_TABLE_ACTION_IDS.includes(action.id),
    ),
  );
  selectionTableMemo.set(menus, {
    version: registryVersion,
    sourceIds: sourceIds ? [...sourceIds] : null,
    actions,
  });
  return actions;
}

/**
 * The text selection bubble's rows INSIDE A CODE BLOCK, memoized beside the
 * resolver it filters.
 *
 * A code block's text can carry neither marks nor a link, so Bold/Italic/…
 * would be dead controls there and `bubbleLink` would write a mark the node
 * cannot hold. Only the copy actions are meaningful over that selection, and
 * this is the one rule both the render (`ContextBubble.actions`) and the open
 * gate (`bubbleActionRowVisible`) read.
 *
 * Keyed like `resolveSelectionTableActions`: `menus` by identity, the id list
 * by CONTENTS, and the registry by version. The inner map is keyed by mode
 * because one config can back an edit and a readonly editor on the same page.
 * Frozen, because the array is shared by every caller for that pair.
 */
const codeBlockSelectionMemo = new WeakMap<EditorMenusConfig, Map<boolean, RegistryMemoEntry>>();

export function resolveCodeBlockSelectionActions(
  menus: EditorMenusConfig = editorMenus,
  isReadonly = false,
): readonly ContextMenuAction[] {
  const sourceIds = configuredIdList(
    menus.text as MenuSectionConfig | undefined,
    isReadonly ? "readonly" : "edit",
  );
  let byMode = codeBlockSelectionMemo.get(menus);
  if (!byMode) {
    byMode = new Map();
    codeBlockSelectionMemo.set(menus, byMode);
  }
  const hit = byMode.get(isReadonly);
  if (hit && hit.version === registryVersion && sameIdList(hit.sourceIds, sourceIds))
    return hit.actions;
  const actions = Object.freeze(
    resolveMenuActionsMemo("text", isReadonly, menus).filter((action) => isCopyAction(action.id)),
  );
  byMode.set(isReadonly, {
    version: registryVersion,
    sourceIds: sourceIds ? [...sourceIds] : null,
    actions,
  });
  return actions;
}

export function resolveMenuActions(
  type: MenuTargetType,
  isReadonly: boolean,
  menus: EditorMenusConfig = editorMenus,
): ContextMenuAction[] {
  const actions: ContextMenuAction[] = [];
  // A host config missing a whole section (or a list) degrades to an empty
  // menu instead of throwing on `undefined[mode]` — DEV-warned so the gap
  // is findable.
  //
  // Every warn in this function is `warnOnce`: THIS function runs at RENDER
  // time, inside a `$derived` that re-evaluates on every `contextMenu` write —
  // which the caret rewrites on every keystroke. A bare `console.warn` here
  // fires once per caret move, so one config typo produces a flood that buries
  // the first occurrence and trains a reader to skip the console. Keys are per
  // FAULT, not per call site: two different bad section names, or two different
  // unknown ids, still each report once.
  const section = menus[type] as MenuSectionConfig | undefined;
  if (!section) {
    warnOnce(`missing-section:${type}`, missingContextMenuWarning("section", type));
    return actions;
  }
  const mode = isReadonly ? "readonly" : "edit";
  // The `Array.isArray` guard and the repeat-removal live in
  // `sectionActionIds` above, which owns the answer for both resolvers of this
  // config — a rule stated once, not a second copy that can drift.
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
    // the missing action is found, while production keeps rendering. The key
    // is the action id, so a config naming TWO bad ids still reports both.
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
 * The two halves that MUST agree are the ledger key (`unknown-action:${id}`) and
 * the miss value, so one typo is reported once rather than once per site. The
 * key is shared deliberately — a ledger keyed on the bare id, duplicated per
 * site, reports one typo once per site, and "'warn once' has to mean once".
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
 * missing.
 *
 * MODULE-LOCAL, unlike its three siblings below: those are consumed by
 * `actions.ts` and `TableHandles.svelte`, so a shared string there is what stops
 * one fault being reported in two dialects. This one has both call sites in this
 * file, and an `export` with no cross-file reader is a second spelling waiting
 * to happen.
 */
function missingContextMenuWarning(what: "section" | "list", type: string, mode?: string): string {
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
 * A builder rather than an inline literal: the file states the rule elsewhere,
 * and an inline literal in the resolver is the same duplication
 * `unknownContextActionWarning` above exists to kill.
 *
 * MODULE-LOCAL, like `missingContextMenuWarning`: both call sites are in this
 * file, so there is no cross-file consumer that would justify an `export` — and
 * an export with no reader is the second spelling waiting to happen.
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
 * `unknownContextActionWarning` above exists to kill.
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
  if (!DEV) return;
  if (warnedOnce.has(key)) return;
  warnedOnce.add(key);
  console.warn(message);
}

/**
 * Reset the ledger. TEST-ONLY, like `resetPlatformMemo`: a test that asserts
 * "warns exactly once" across two cases needs the first case's key not to
 * suppress the second, and there is no production reason to want it. Not on any
 * barrel — `surface.dom.test.ts` pins that absence.
 */
export function resetWarnOnceLedger(): void {
  warnedOnce.clear();
}

/**
 * The log for a context action that threw, or whose returned promise rejected.
 *
 * One string for both dispatch surfaces (`actions.ts`'s `runContextAction` and
 * `runMenuAction` here). A REJECTION is a fault, not a decline, and only a fault
 * should be logged: folding one to `false` with no log made the failure look
 * deliberate, because the documented return contract says `false` means the
 * action declined.
 */
export function contextActionFailedMessage(id: string): string {
  // **NO `Editor:` prefix**, and that is load-bearing since the reports moved to
  // `state/defer.ts`'s `reportDegradation`, which adds it. The prefix is part of
  // the SEAM's contract, not this message's — it is the `defer.ts` header's job
  // ("Every swallowed `catch` needs a named benign cause"), and a future fourth
  // reporter that forgets to add it is a different bug from this one;
  // `surface.dom.test.ts`'s swallow fence reads the seam.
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
 * **No `Editor:` prefix, for the reason {@link contextActionFailedMessage} drops
 * its own:** `state/defer.ts#reportDegradation` adds it, and it is the seam every
 * report is supposed to go through.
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
export const COPY_ACTION_IDS = freezeIdList(["copy", "copyText"]);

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
  if (!action || typeof action.id !== "string" || !action.id) {
    throw new Error("Editor: registerContextAction needs an action with a string id.");
  }
  if (typeof action.label !== "string" || !action.label.trim()) {
    throw new Error("Editor: registerContextAction needs a non-empty label.");
  }
  const implementations = [action.run, action.hook, action.palette].filter(
    (value) => value !== undefined,
  );
  if (implementations.length !== 1) {
    throw new Error("Editor: registerContextAction needs exactly one run, hook, or palette.");
  }
  if (action.run !== undefined && typeof action.run !== "function") {
    throw new Error("Editor: registerContextAction run must be a function.");
  }
  if (
    action.hook !== undefined &&
    action.hook !== "editLink" &&
    action.hook !== "bubbleLink" &&
    action.hook !== "editImage"
  ) {
    throw new Error("Editor: registerContextAction has an unknown hook.");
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
  // A single captured `previous` cannot be abandoned safely: two registrations
  // of one id disposed in registration order leave the FIRST host's action
  // installed forever, silently — the guard that stops A clobbering B is
  // exactly what loses the built-in. A stack fixes it in the same shape:
  // removing a superseded registration leaves the top (still B) in place, and
  // emptying the stack falls back to `builtInActions`. Disposal order stops
  // mattering — LIFO, FIFO and interleaved all converge, and a double-dispose
  // is a no-op because the entry is no longer on the stack.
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
