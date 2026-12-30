// Slash ("/") command extension for the KB Tiptap editor.
//
// A custom Tiptap extension built on the `@tiptap/suggestion` utility: typing
// "/" at the start of a line opens a filtered command palette (arrow keys +
// Enter to pick, Esc to dismiss, click to run). The popup itself is a Svelte
// component mounted imperatively via `mount()` from 'svelte'; the suggestion
// plugin manages its floating position through `SuggestionProps.mount`.
//
// The reactive popup state is a `$state` object (this is a `.svelte.ts` module
// on purpose — plain `.ts` files do not get the runes transform), and the
// `SlashCommandList.svelte` component reads it as a prop, so every keystroke
// filters the list without re-mounting the popup.
//
// The extension is imported dynamically (with the rest of the editor) so the
// TipTap graph never enters the initial or SSR bundle.
//
// See docs/details/editor-slash-commands.md.

import { labelsContextMap, type LabelsContext } from "./labels-context.js";
import type { CommandLabelId, EditorLabels } from "./types.js";
import { claimEscape } from "@ja/ui";
import { Extension, type Editor, type Range } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion, { exitSuggestion, type SuggestionProps } from "@tiptap/suggestion";
import { mount, unmount, type Component } from "svelte";
import { Image as ImageIcon, Minus, Table2, Text } from "@lucide/svelte";
import SlashCommandList from "./components/SlashCommandList.svelte";
import { runSettled } from "./actions.js";
import { runSignal } from "./run-signal.js";
import { UPLOAD_NOT_CONFIGURED_HINT } from "./constants.js";
import { FORMATS, type FormatId } from "./formats.js";
import { HEADINGS } from "./headings.js";
import { hostEntries } from "./host-entries.js";
import { asElement, syncPortalTheme } from "./menu-dom.js";
import { liveEditor } from "./panel-focus.js";
import { isRovingNavKey, wrapIndex } from "./roving.js";
import { SLASH_POPUP_Z_INDEX } from "./placement.js";
import { getSlashImageHandler } from "./slash-handlers.js";

import { focusedChain } from "./menu-dom.js";
import { isUploadInFlight } from "./upload-lock.js";
import { fireAndForget } from "./state/defer.js";
import type { SlashCommandAction } from "./types.js";

export type SlashCommandItem = {
  /** A built-in row's key in `labels.commands`. A host's rows have none. */
  name?: CommandLabelId;
  title: string;
  /** `""` for a host command without one: the row then has no second line. */
  description: string;
  keywords?: string[];
  icon?: Component;
  command: (props: { editor: Editor; range: Range }) => void;
};

const slashCommandKey = new PluginKey("slashCommand");

/** Delete the slash query, tolerating a stale range (popup outlived an edit).
 * Returns false when the range cannot be applied — callers must not run
 * their block command on the wrong text. */
function deleteSlashQuery(editor: Editor, range: Range): boolean {
  try {
    return focusedChain(editor).deleteRange(range).run();
  } catch {
    return false;
  }
}

/**
 * The one shape every non-toggling block command shares: delete the `/query`
 * text, and only run the block command if that actually happened.
 *
 * The guard is load-bearing — a stale range means the document moved under the
 * popup, and running the block command anyway edits whatever text now occupies
 * those coordinates. Paragraph, Table and Divider each spelled the same four
 * lines inline while `ensureHeading`/`ensureToggle` encapsulated them, so a
 * change to the rule would have reached three of the five block commands and
 * missed the other two with no compile error and no test.
 *
 * The `try`/`catch` is part of the same unit: "the command threw because the doc
 * is stale" and "the query delete failed because the doc is stale" are one
 * recoverable condition, and the popup is already closing by then, so there is
 * nowhere to report either.
 *
 * See docs/details/editor-slash-commands.md §"The block commands".
 */
function runBlockCommand(editor: Editor, range: Range, run: () => void): void {
  if (!deleteSlashQuery(editor, range)) return;
  try {
    run();
  } catch {
    // Stale doc — nothing to do.
  }
}

/** Explicit block insert (not a toggle): re-invoking the same slash item
 * must ensure the block, never remove it. Headings use `setHeading`;
 * list/quote/code have toggle-only APIs, so an already-active node keeps
 * its type (query deleted only). */
function ensureHeading(editor: Editor, range: Range, level: 1 | 2 | 3 | 4): void {
  if (!deleteSlashQuery(editor, range)) return;
  try {
    const ok = focusedChain(editor).setHeading({ level }).run();
    if (!ok) focusedChain(editor).toggleHeading({ level }).run();
  } catch {
    // Stale doc — nothing to do.
  }
}

function ensureToggle(editor: Editor, range: Range, format: FormatId): void {
  let isActive = false;
  try {
    isActive = editor.isActive(format);
  } catch {
    // Dead editor — treat as inactive (query delete still guarded below).
  }
  if (isActive) {
    deleteSlashQuery(editor, range);
    return;
  }
  if (!deleteSlashQuery(editor, range)) return;
  try {
    FORMATS[format].toggle(focusedChain(editor)).run();
  } catch {
    // Stale doc — nothing to do.
  }
}

/** Rows × columns for the slash palette's Table row. A constant because the
 * row's visible description and the command it runs must agree; they were the
 * same number written twice. */
const SLASH_TABLE_SIZE = 3;

/** What the palette adds to each heading: its description and search words. */
const HEADING_TEXT = {
  heading1: { description: "Large section heading", keywords: ["h1", "title"] },
  heading2: { description: "Section heading", keywords: ["h2", "subtitle"] },
  heading3: { description: "Subsection heading", keywords: ["h3"] },
  heading4: { description: "Minor heading", keywords: ["h4"] },
};

const formatRow = (
  name: CommandLabelId,
  format: FormatId,
  description: string,
  keywords: string[],
): SlashCommandItem => ({
  name,
  title: FORMATS[format].label,
  description,
  keywords,
  icon: FORMATS[format].icon,
  command: ({ editor, range }) => ensureToggle(editor, range, format),
});

export const slashCommands: SlashCommandItem[] = [
  {
    name: "paragraph",
    title: "Paragraph",
    description: "Plain text block",
    keywords: ["text", "normal", "body"],
    icon: Text,
    command: ({ editor, range }) => {
      runBlockCommand(editor, range, () => focusedChain(editor).setParagraph().run());
    },
  },
  ...HEADINGS.map(({ key, label, icon, attrs }) => ({
    name: key,
    title: label,
    ...HEADING_TEXT[key],
    icon,
    command: ({ editor, range }: { editor: Editor; range: Range }) =>
      ensureHeading(editor, range, attrs.level),
  })),
  formatRow("bulletList", "bulletList", "Unordered list", ["ul", "list", "unordered"]),
  formatRow("numberedList", "orderedList", "Ordered list", ["ol", "list", "ordered"]),
  formatRow("taskList", "taskList", "Checklist with checkboxes", ["todo", "checklist"]),
  formatRow("blockquote", "blockquote", "Quote or callout", ["quote"]),
  formatRow("codeBlock", "codeBlock", "Monospace code block", ["pre", "fenced", "snippet"]),
  {
    name: "table",
    title: "Table",
    // The size is named once and used for BOTH the label and the command, so
    // changing what the command inserts cannot leave the row promising a
    // different table.
    description: `Insert a ${SLASH_TABLE_SIZE}×${SLASH_TABLE_SIZE} table`,
    keywords: ["grid", "cells"],
    icon: Table2,
    command: ({ editor, range }) => {
      runBlockCommand(editor, range, () =>
        focusedChain(editor)
          .insertTable({ rows: SLASH_TABLE_SIZE, cols: SLASH_TABLE_SIZE, withHeaderRow: true })
          .run(),
      );
    },
  },
  {
    name: "image",
    title: "Image",
    description: "Insert an image from your device",
    keywords: ["picture", "photo", "upload", "img"],
    icon: ImageIcon,
    command: ({ editor, range }) => {
      if (!liveEditor(editor)) return;
      const pick = getSlashImageHandler(editor);
      if (!pick) {
        console.error(UPLOAD_NOT_CONFIGURED_HINT);
        return;
      }
      const popupState = popupStates.get(editor) ?? null;
      setPopupUploading(editor, true, popupState);
      const settled = pick(() => !!liveEditor(editor) && deleteSlashQuery(editor, range));
      // Read back rather than `false`: a refused pick leaves the other upload running.
      fireAndForget(
        settled.finally(() => setPopupUploading(editor, isUploadInFlight(editor), popupState)),
      );
    },
  },
  {
    name: "divider",
    title: "Divider",
    description: "Horizontal rule",
    keywords: ["hr", "line", "separator"],
    icon: Minus,
    command: ({ editor, range }) => {
      runBlockCommand(editor, range, () => focusedChain(editor).setHorizontalRule().run());
    },
  },
];

/** A built-in row in the host's words. */
function renamed(item: SlashCommandItem, names: EditorLabels["commands"]): SlashCommandItem {
  const own = item.name ? names?.[item.name] : undefined;
  if (!own) return item;
  return {
    ...item,
    title: own.label || item.title,
    description: own.description ?? item.description,
    keywords: own.keywords ?? item.keywords,
  };
}

/**
 * A host's `slashCommands` as catalog rows. A plain-JS host can pass anything, and one bad entry
 * must not take the menu down, so an unusable one is dropped with a warning.
 */
function hostCommandRows(
  list: readonly SlashCommandAction[],
  onFailed: (() => void) | undefined,
): SlashCommandItem[] {
  const usable = hostEntries(list, { noun: "slash command", needs: "an id, a label and a run" });
  return [...usable.values()].map((action) => ({
    title: action.label,
    description: typeof action.description === "string" ? action.description : "",
    keywords: Array.isArray(action.keywords)
      ? action.keywords.filter((word) => typeof word === "string")
      : undefined,
    icon: action.icon,
    command: ({ editor, range }) => {
      runBlockCommand(editor, range, () => {
        const signal = runSignal(editor);
        const outcome = runSettled(action.id, () => action.run({ editor, signal }), signal);
        fireAndForget(
          Promise.resolve(outcome).then((ok) => {
            // An aborted run has nothing to tell the user: its document is gone or locked.
            if (!ok && !signal.aborted) onFailed?.();
          }),
        );
      });
    },
  }));
}

/**
 * The rows that match `query`, best first: a title that starts with it, then a title that
 * contains it, then a description or keyword. Catalog order within a rank, and for a blank
 * query. A repeated object is one row: the list is keyed by object, and Svelte throws on a
 * repeated key. See docs/details/editor-slash-commands.md §The filter.
 */
export function filterCommands(items: SlashCommandItem[], query: string): SlashCommandItem[] {
  const q = searchable(query);
  const rows = [...new Set(items)];
  if (!q) return rows;
  return rows
    .map((item) => ({ item, rank: matchRank(item, q) }))
    .filter(({ rank }) => rank > 0)
    .sort((a, b) => b.rank - a.rank)
    .map(({ item }) => item);
}

function matchRank(item: SlashCommandItem, q: string): number {
  const title = searchable(item.title);
  if (title.startsWith(q)) return 3;
  if (title.includes(q)) return 2;
  return [item.description, ...(item.keywords ?? [])].some((text) => searchable(text).includes(q))
    ? 1
    : 0;
}

/** Without case, diacritics or repeated spaces, so `cafe` finds `Café`. */
const searchable = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

/** Live popup state shared by the suggestion renderer and the list component.
 * `uploading` flips while the Image pick+upload is in flight (see
 * `isImageUploadingRow`); `announcedIndex` tracks the keyboard selection for
 * the live region while `selectedIndex` also follows hover. */
export type SlashCommandPopupState = {
  items: SlashCommandItem[];
  selectedIndex: number;
  onSelect: (index: number) => void;
  /** True while the Image pick+upload is in flight — the list disables the
   * Image row so a second press cannot spam the picker. Optional so
   * test-constructed states without it keep working. */
  uploading?: boolean;
  /** Keyboard-driven selection announced via the live region. Hover updates
   * `selectedIndex` (visual highlight) only — otherwise mouse browsing
   * would spam screen-reader announcements on every row. Optional so
   * test-constructed states keep working; readers fall back to
   * `selectedIndex` when absent. */
  announcedIndex?: number;
};

/**
 * Whether the row is the built-in Image command while an upload runs: it is shown, but
 * cannot be chosen. Matched by `name`, which a host's rows do not have; the rows come out of
 * `$state` as proxies, so comparing objects would never match.
 * See docs/details/editor-slash-commands.md §"The unavailable row".
 */
export function isImageUploadingRow(
  state: Pick<SlashCommandPopupState, "items" | "uploading">,
  index: number,
): boolean {
  return state.uploading === true && state.items[index]?.name === "image";
}

/** Keep keyboard + live-region indices together — one setter so a future
 * update cannot move `selectedIndex` without `announcedIndex`. */
export function setSelectedIndex(state: SlashCommandPopupState, index: number): void {
  state.selectedIndex = index;
  state.announcedIndex = index;
}

/** Advance the keyboard selection, skipping the uploading row.
 *
 *  **The final `setSelectedIndex` is inside the loop, not after it.** A loop that
 *  sets unconditionally parks the highlight on whatever index the last iteration
 *  landed on — which, when EVERY row is unavailable, is an uploading row that
 *  `Enter`/`Tab` then refuse. Reachable from a host that narrows the catalog to
 *  the image command alone (`addOptions` takes any list), with the popup open across the upload: the palette
 *  would be keyboard-dead with the highlight visibly resting on the one row it
 *  could not run.
 *
 *  `selectedIndex` starts on a selectable row (`onStart`/`onUpdate` both clamp to
 *  `firstSelectable`), so leaving it untouched is a real answer — "nowhere to go"
 *  — rather than a silent reset to something unusable.
 *
 *  See docs/details/editor-slash-commands.md §"The unavailable row". */
function stepSelectable(state: SlashCommandPopupState, dir: 1 | -1): void {
  if (!state.items.length) return;
  let next = state.selectedIndex;
  for (let i = 0; i < state.items.length; i++) {
    next = wrapIndex(next, state.items.length, dir);
    if (next < 0) return;
    if (!isImageUploadingRow(state, next)) {
      setSelectedIndex(state, next);
      return;
    }
  }
}

function firstSelectable(state: SlashCommandPopupState): number {
  for (let i = 0; i < state.items.length; i++) {
    if (!isImageUploadingRow(state, i)) return i;
  }
  return 0;
}

function lastSelectable(state: SlashCommandPopupState): number {
  for (let i = state.items.length - 1; i >= 0; i--) {
    if (!isImageUploadingRow(state, i)) return i;
  }
  return Math.max(0, state.items.length - 1);
}

// Latest live popup per editor so the module-level Image command can flip
// the list's uploading flag without threading popup state through the
// suggestion plugin's command args. Set in onStart, cleared in onExit;
// WeakMap so a leaked popup never pins a dead editor.
//
// Two structures coexist on purpose, and their lifetimes differ. `upload-lock`
// (`isUploadInFlight`) is the source of truth and spans popup open/close,
// because the upload outlives the popup: pick → select → popup closes → upload
// lands. `state.uploading` is only this popup's while-open mirror, seeded from
// the lock in onStart so a reopen mid-upload shows the spinner rather than a
// live Image row that would hit the single-flight guard.
const popupStates = new WeakMap<Editor, SlashCommandPopupState>();

function setPopupUploading(
  editor: Editor,
  uploading: boolean,
  expected: SlashCommandPopupState | null,
): void {
  const s = popupStates.get(editor);
  if (s !== expected) return;
  if (s) s.uploading = uploading;
}

type SlashCommandOptions = {
  commands: SlashCommandItem[];
  /** This editor's own commands, shown after `commands`. */
  getHostCommands?: () => readonly SlashCommandAction[] | undefined;
  onHostCommandFailed?: () => void;
  /** The host's wording for the built-in rows and the popup. */
  getLabelsContext?: () => LabelsContext;
  /** `false` leaves the Image row out. */
  canUploadImage?: () => boolean;
};

export const SlashCommand = Extension.create<SlashCommandOptions>({
  name: "slashCommand",

  addOptions() {
    return { commands: slashCommands };
  },

  onBlur({ editor, event }) {
    const next = asElement(event.relatedTarget);
    if (!next || next.closest(".sc-portal")) return;
    if (!slashCommandKey.getState(editor.state)?.active) return;
    exitSuggestion(editor.view, slashCommandKey);
  },

  addProseMirrorPlugins() {
    // Rebuilt only for a new array: rows are keyed by identity, and the filter's cache by the
    // list's. Held per editor, because a row reports its failure to the editor it ran in.
    let host: readonly SlashCommandAction[] | undefined;
    let images = true;
    let names: EditorLabels["commands"];
    let catalog = this.options.commands;
    const currentCatalog = (): SlashCommandItem[] => {
      const next = this.options.getHostCommands?.();
      const nextImages = this.options.canUploadImage?.() ?? true;
      const nextNames = this.options.getLabelsContext?.().labels()?.commands;
      if (next !== host || nextImages !== images || nextNames !== names) {
        host = next;
        images = nextImages;
        names = nextNames;
        const offered = images
          ? this.options.commands
          : this.options.commands.filter((item) => item.name !== "image");
        const builtIn = names ? offered.map((item) => renamed(item, names)) : offered;
        catalog = Array.isArray(next)
          ? [...builtIn, ...hostCommandRows(next, this.options.onHostCommandFailed)]
          : builtIn;
      }
      return catalog;
    };
    return [
      Suggestion<SlashCommandItem>({
        editor: this.editor,
        pluginKey: slashCommandKey,
        char: "/",
        startOfLine: true,
        allowSpaces: true,
        command: ({ editor, range, props }) => {
          props.command({ editor, range });
        },
        items: ({ query }) => filterCommands(currentCatalog(), query),
        render: () => {
          const getLabelsContext = this.options.getLabelsContext;
          // Rendered once per editor; the object below runs per popup
          // open/close, so the mounted component and props must reset in
          // onStart/onExit while the `$state` survives across opens. The popup ELEMENT
          // is not retained: `mountPopup` creates it, hands it to the plugin's own
          // `mount` (which appends it) and to `mount()`, and `removeFloating` plus
          // `component` are what `onExit` needs to put it back.
          let props: SuggestionProps<SlashCommandItem> | undefined;
          let component: ReturnType<typeof mount> | undefined;
          let removeFloating: (() => void) | undefined;
          let lastQuery = "";

          const state = $state<SlashCommandPopupState>({
            items: [],
            selectedIndex: 0,
            uploading: false,
            announcedIndex: 0,
            onSelect: (index) => {
              const items = props?.items ?? [];
              if (index < 0 || index >= items.length) return;
              if (isImageUploadingRow(state, index)) return;
              props?.command(items[index]);
            },
          });

          /**
           * Create the floating element and mount the list — ONCE, and only once there
           * is something to show.
           *
           * The mount is DEFERRED until the item list has settled: `@tiptap/suggestion`
           * fills `items` only after its own `await items(...)`, and mounting on the
           * first call painted `.sc-empty` for a palette with thirteen matches and fed
           * that false sentence to the always-mounted live region — two announcements
           * per keystroke, the first one wrong. Gating on `loading` is the EXACT
           * question: `!loading` is true exactly when the list has settled. See
           * docs/details/editor-slash-commands.md.
           */
          function mountPopup(): void {
            if (component || !props) return;
            // The plugin appends the element to document.body and floats it at
            // the caret — mount the Svelte component after so its effects run
            // against a connected element.
            const el = document.createElement("div");
            // The class is what puts the popup INSIDE the
            // `tokens.css` custom-property scope: the z-index
            // below is a `var(--ed-z-slash)`, and the token is
            // declared on `.tiptap-wrap, .sc-pop, …` —
            // the unclassed wrapper was the popup's PARENT of
            // `.sc-pop`, so the var() never resolved and every
            // host's own `--ed-z-slash` was silently ignored
            // (the fallback 50 always won). A class beats an
            // inline fallback here because the z-index stays
            // inline: the wrapper is created before the Svelte
            // component's scoped CSS is attached to the document.
            el.className = "sc-portal";
            el.style.zIndex = SLASH_POPUP_Z_INDEX;
            // Per-instance dark theme: the popup sits on body,
            // outside the wrap's [data-theme] subtree.
            try {
              syncPortalTheme(props.editor.view.dom as Element | null, el);
            } catch {
              // Detached view — light fallback.
            }
            removeFloating = props.mount(el);
            component = mount(SlashCommandList, {
              target: el,
              props: { popup: state },
              context: labelsContextMap(getLabelsContext?.()),
            });
          }

          return {
            onStart: (suggestionProps) => {
              props = suggestionProps;
              state.items = suggestionProps.items;
              state.uploading = isUploadInFlight(suggestionProps.editor);
              setSelectedIndex(state, firstSelectable(state));
              // Sync (not reset): a pick+upload outlives the popup —
              // reopening mid-upload must show the spinner instead
              // of a live Image row that hits the single-flight
              // guard. The lock (`isUploadInFlight`) stays the
              // source of truth; this flag is only its UI mirror,
              // which is why the two structures coexist.
              popupStates.set(suggestionProps.editor, state);
              lastQuery = suggestionProps.query;
              // Deferred while the item list is still resolving — see
              // `mountPopup`. Nothing is rendered in the meantime, so
              // there is no frame in which the popup exists empty.
              if (!suggestionProps.loading) mountPopup();
            },
            onUpdate: (suggestionProps) => {
              props = suggestionProps;
              // The plugin empties the list while it resolves it. Publishing that
              // announced "no matching commands" before every result.
              if (suggestionProps.loading) return;
              state.items = suggestionProps.items;
              // Reset on query change: a narrowed list must not
              // keep a stale mid-list index. Clamp otherwise.
              // Both indices move together here (the query change
              // is keyboard-driven); hover never touches
              // announcedIndex.
              if (suggestionProps.query !== lastQuery) {
                lastQuery = suggestionProps.query;
                setSelectedIndex(state, firstSelectable(state));
              } else if (
                state.selectedIndex >= state.items.length ||
                isImageUploadingRow(state, state.selectedIndex)
              ) {
                setSelectedIndex(state, firstSelectable(state));
              }
              // The settling edge: `onStart` deferred the mount, and
              // this is where the list becomes paintable. `items` is
              // written ABOVE, so the first painted frame already
              // holds the settled list rather than an empty one
              // repainted a tick later.
              if (!suggestionProps.loading) mountPopup();
            },
            onExit: () => {
              if (props?.editor) popupStates.delete(props.editor);
              // Reset the flag so a reopen never inherits a stale
              // spinner from a torn-down pick+upload.
              state.uploading = false;
              state.items = [];
              setSelectedIndex(state, 0);
              removeFloating?.();
              removeFloating = undefined;
              if (component) {
                unmount(component);
                component = undefined;
              }
              props = undefined;
            },
            onKeyDown: ({ event, view }) => {
              // Explicit dismiss: the suggestion plugin leaves Escape to
              // the renderer — without this the palette stays open while
              // the editor's own Escape handler closes bubbles/panels.
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                claimEscape(event);
                exitSuggestion(view, slashCommandKey);
                return true;
              }
              if (!state.items.length) return false;
              // Modified Tab/Enter belong to the browser/host:
              // Cmd+Tab (background tab / app switcher) and
              // Shift+Enter (soft line break) must not be swallowed.
              // Same rule the arrow/Home/End branches below apply —
              // `shiftKey` is EXCLUDED here on purpose (it selects the
              // Tab branch's Shift+Tab dismissal and nothing else), so
              // the Enter branch tests it separately.
              const modified = event.ctrlKey || event.metaKey || event.altKey;
              // Tab and Enter COMMIT the active row, and the commit is ONE rule,
              // so it is written once: this arm and the Enter arm below are the
              // same consequence behind two KEY TESTS, and two byte-identical
              // bodies are two places for the rule to change.
              //
              // Dismiss rather than consume when there is nothing to select.
              // `firstSelectable`/`lastSelectable` answer `0`/`length - 1`
              // when EVERY row is uploading, so `selectedIndex` can rest on a
              // row this rule refuses to run. Consuming the key there is worse
              // than the arrow case `stepSelectable` handles: Tab is what MOVES
              // FOCUS, so `preventDefault` with no selection traps the
              // keyboard in the palette — and for Enter it is a silent no-op,
              // because `@tiptap/suggestion` forwards the key and does nothing
              // with a `false`, so returning true would select nothing.
              // No `event` parameter: both committing arms run on the SAME
              // keydown, so closing over it is what makes this body literally
              // the body the two arms used to spell out.
              const commitSelection = () => {
                if (isImageUploadingRow(state, state.selectedIndex)) {
                  exitSuggestion(view, slashCommandKey);
                  return true;
                }
                event.preventDefault();
                state.onSelect(state.selectedIndex);
                return true;
              };
              // Plain Tab selects the active item (like Enter):
              // without this the key falls through to the editor
              // (focus jump) with the palette still open. Shift+Tab
              // is left to the browser (reverse tab-out) — hijacking
              // it would trap keyboard users in the palette.
              if (event.key === "Tab" && !event.shiftKey && !modified) {
                return commitSelection();
              }
              if (event.key === "Tab" && (event.shiftKey || modified)) {
                exitSuggestion(view, slashCommandKey);
                return true;
              }
              // Enter selects, and it is handled BEFORE the roving gate
              // below rather than after it. `isRovingNavKey` is `Home` /
              // `End` / `Arrow*` with no modifier (`roving.ts`), so an
              // Enter that reached that guard returned false and this
              // arm was unreachable: the palette closed and
              // ProseMirror's `baseKeymap` split the block instead.
              // `@tiptap/suggestion` has no Enter fallback (it forwards
              // every non-Escape key here and does nothing with a
              // `false`), so nothing else ran the command. Order is the
              // whole fix; the key set below is unchanged.
              //
              // Shift+Enter stays out: a soft line break is not a
              // selection, so it falls through to the editor as a plain
              // newline.
              //
              // See docs/details/editor-slash-commands.md §"The keyboard
              // contract".
              if (event.key === "Enter" && !modified && !event.shiftKey) {
                return commitSelection();
              }
              // `isRovingNavKey`, the SHARED modifier exemption, not a local
              // three-way test. The module-wide rule is that a modified
              // navigation key belongs to the browser or the OS —
              // Shift+Arrow extends a text selection, Ctrl+Arrow moves by
              // word, Alt+Arrow by line. Both halves are shared so this
              // module's one answer to "is this a navigation key we own?"
              // cannot drift from the toolbar's, the table grid's, or a
              // future panel's.
              if (!isRovingNavKey(event)) return false;
              if (event.key === "ArrowDown") {
                event.preventDefault();
                stepSelectable(state, 1);
                return true;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                stepSelectable(state, -1);
                return true;
              }
              if (event.key === "Home") {
                event.preventDefault();
                setSelectedIndex(state, firstSelectable(state));
                return true;
              }
              if (event.key === "End") {
                event.preventDefault();
                setSelectedIndex(state, lastSelectable(state));
                return true;
              }
              return false;
            },
          };
        },
      }),
    ];
  },
});
