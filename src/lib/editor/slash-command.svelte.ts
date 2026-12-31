// The "/" command palette, on top of `@tiptap/suggestion`: typing "/" at the start of a line opens
// it. `SlashCommandList.svelte` is mounted by hand and reads one `$state` object, so a keystroke
// filters the list without mounting it again.
//
// Imported with the editor, never by the page. See docs/details/editor-slash-commands.md.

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
import { asElement } from "./dom.js";
import { syncPortalTheme } from "./editor-dom.js";
import { focusedChain } from "./selection-commands.js";
import { liveEditor } from "./panel-focus.js";
import { isRovingNavKey, wrapIndex } from "./roving.js";
import { SLASH_POPUP_Z_INDEX } from "./placement.js";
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
  command: (props: { editor: Editor; range: Range; pickImage?: PickImage }) => void;
};

/**
 * Pick an image and upload it. `beforeUpload` runs once a file is chosen, and `false` drops the
 * file. Settles when the upload is over.
 */
export type PickImage = (beforeUpload: () => boolean) => Promise<void>;

const slashCommandKey = new PluginKey("slashCommand");

/** Delete the typed query. False when its range is no longer valid: do not run the command then. */
function deleteSlashQuery(editor: Editor, range: Range): boolean {
  try {
    return focusedChain(editor).deleteRange(range).run();
  } catch {
    return false;
  }
}

/**
 * Delete the query, and run the command only if that worked. A stale range means the document moved
 * under the popup, and the command would change other text. See
 * docs/details/editor-slash-commands.md §"The block commands".
 */
function runBlockCommand(editor: Editor, range: Range, run: () => void): void {
  if (!deleteSlashQuery(editor, range)) return;
  try {
    run();
  } catch {
    // Stale doc — nothing to do.
  }
}

/** Sets the block and never removes it, also when it is chosen twice. */
function ensureHeading(editor: Editor, range: Range, level: 1 | 2 | 3 | 4): void {
  runBlockCommand(editor, range, () => {
    const ok = focusedChain(editor).setHeading({ level }).run();
    if (!ok) focusedChain(editor).toggleHeading({ level }).run();
  });
}

function ensureToggle(editor: Editor, range: Range, format: FormatId): void {
  // Read before the query goes. A dead editor deletes nothing either.
  const isActive = liveEditor(editor)?.isActive(format) ?? false;
  runBlockCommand(editor, range, () => {
    if (!isActive) FORMATS[format].toggle(focusedChain(editor)).run();
  });
}

/** Rows and columns of the table this inserts, and what its description says. */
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
    command: ({ editor, range, pickImage }) => {
      if (!liveEditor(editor)) return;
      if (!pickImage) {
        console.error(UPLOAD_NOT_CONFIGURED_HINT);
        return;
      }
      fireAndForget(pickImage(() => !!liveEditor(editor) && deleteSlashQuery(editor, range)));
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
 * A host's `slashCommands` as rows. An entry that cannot be used is dropped with a warning, so it
 * does not take the menu down.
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
        const outcome = runSettled(action.id, () => action.run({ editor, signal }), { signal });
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
 * The rows that match `query`: a title that starts with it, then one that contains it, then a
 * description or keyword. A repeated object is one row, because Svelte throws on a repeated key.
 * See docs/details/editor-slash-commands.md §The filter.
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

/** What the popup shows, shared by the plugin and the list. */
export type SlashCommandPopupState = {
  items: SlashCommandItem[];
  selectedIndex: number;
  onSelect: (index: number) => void;
  /** While an image is being picked and uploaded: its row cannot be chosen again. */
  uploading?: boolean;
  /**
   * The row the KEYBOARD is on, which the live region announces. A hover moves only
   * `selectedIndex`.
   */
  announcedIndex?: number;
};

/**
 * Is this the built-in Image row, during an upload? By `name`, which a host's rows do not have:
 * they come out of `$state` as proxies and never compare equal. See
 * docs/details/editor-slash-commands.md §"The unavailable row".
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

/**
 * Move the keyboard's row, past the one that is uploading. When no row can be chosen it stays: the
 * index is written only for a row that can. See docs/details/editor-slash-commands.md §"The
 * unavailable row".
 */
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

const selectable = (state: SlashCommandPopupState) => (_item: SlashCommandItem, index: number) =>
  !isImageUploadingRow(state, index);

function firstSelectable(state: SlashCommandPopupState): number {
  return Math.max(0, state.items.findIndex(selectable(state)));
}

function lastSelectable(state: SlashCommandPopupState): number {
  const last = state.items.findLastIndex(selectable(state));
  return last < 0 ? Math.max(0, state.items.length - 1) : last;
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
  /** The host's picker, for the Image row. */
  pickImage?: PickImage;
  /** Whether that is busy. It outlives the popup: opened again, it has to show it. */
  isUploading?: () => boolean;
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
          props.command({ editor, range, pickImage: this.options.pickImage });
        },
        items: ({ query }) => filterCommands(currentCatalog(), query),
        render: () => {
          const { getLabelsContext, isUploading } = this.options;
          // `$state` survives from one open to the next; the component and its props do not.
          let props: SuggestionProps<SlashCommandItem> | undefined;
          let component: ReturnType<typeof mount> | undefined;
          let removeFloating: (() => void) | undefined;
          let lastQuery = "";

          const state = $state<SlashCommandPopupState>({
            items: [],
            selectedIndex: 0,
            get uploading() {
              return isUploading?.() ?? false;
            },
            announcedIndex: 0,
            onSelect: (index) => {
              const items = props?.items ?? [];
              if (index < 0 || index >= items.length) return;
              if (isImageUploadingRow(state, index)) return;
              props?.command(items[index]);
            },
          });

          /**
           * Mount the list, once, and only when its items are there: an empty first render would
           * announce "no results". See docs/details/editor-slash-commands.md.
           */
          function mountPopup(): void {
            if (component || !props) return;
            // The plugin attaches the element, and the component is mounted into it afterwards.
            const el = document.createElement("div");
            // Puts the element in the scope of `tokens.css`, which declares the `--ed-z-slash` used
            // below.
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
              setSelectedIndex(state, firstSelectable(state));
              lastQuery = suggestionProps.query;
              if (!suggestionProps.loading) mountPopup();
            },
            onUpdate: (suggestionProps) => {
              props = suggestionProps;
              // The plugin empties the list while it resolves it. Publishing that would announce
              // "no matching commands" before every result.
              if (suggestionProps.loading) return;
              state.items = suggestionProps.items;
              // A new query starts at the top.
              if (suggestionProps.query !== lastQuery) {
                lastQuery = suggestionProps.query;
                setSelectedIndex(state, firstSelectable(state));
              } else if (
                state.selectedIndex >= state.items.length ||
                isImageUploadingRow(state, state.selectedIndex)
              ) {
                setSelectedIndex(state, firstSelectable(state));
              }
              // Here the items have arrived.
              if (!suggestionProps.loading) mountPopup();
            },
            onExit: () => {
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
              // The plugin leaves Escape to us, and the editor's own handler would only close
              // bubbles.
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                claimEscape(event);
                exitSuggestion(view, slashCommandKey);
                return true;
              }
              if (!state.items.length) return false;
              // Cmd+Tab and the like are the browser's. Shift is tested where it matters.
              const modified = event.ctrlKey || event.metaKey || event.altKey;
              // Tab and Enter choose the row. With nothing to choose the popup closes and the key
              // goes on: a Tab swallowed for nothing would trap the keyboard.
              const commitSelection = () => {
                if (isImageUploadingRow(state, state.selectedIndex)) {
                  exitSuggestion(view, slashCommandKey);
                  return true;
                }
                event.preventDefault();
                state.onSelect(state.selectedIndex);
                return true;
              };
              const plain = !modified && !event.shiftKey;
              // Shift+Tab stays the browser's.
              if (event.key === "Tab" && !plain) {
                exitSuggestion(view, slashCommandKey);
                return true;
              }
              // BEFORE the roving test, which does not know Enter. Shift+Enter is a line break. See
              // docs/details/editor-slash-commands.md §"The keyboard contract".
              if (event.key === "Tab" || (event.key === "Enter" && plain)) return commitSelection();
              if (!isRovingNavKey(event)) return false;
              if (event.key === "ArrowDown") stepSelectable(state, 1);
              else if (event.key === "ArrowUp") stepSelectable(state, -1);
              else if (event.key === "Home") setSelectedIndex(state, firstSelectable(state));
              else if (event.key === "End") setSelectedIndex(state, lastSelectable(state));
              else return false;
              event.preventDefault();
              return true;
            },
          };
        },
      }),
    ];
  },
});
