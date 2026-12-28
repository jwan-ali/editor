/// <reference types="@tiptap/starter-kit" preserve="true" />
/// <reference types="@tiptap/extension-table" preserve="true" />
/// <reference types="@tiptap/extension-task-list" preserve="true" />
/// <reference types="@tiptap/extension-text-align" preserve="true" />
/// <reference types="@tiptap/extension-text-style" preserve="true" />
/// <reference types="@tiptap/extension-color" preserve="true" />
/// <reference types="@tiptap/extension-highlight" preserve="true" />
/// <reference types="@tiptap/extension-image" preserve="true" />
/// <reference types="@tiptap/markdown" preserve="true" />
// Without these a consumer's `editor` knows only core commands; `preserve` keeps them in `dist`.

// Shared editor types — split from Editor.svelte so hosts that only need the
// types don't have to import from the component file. They reach consumers
// through the module's barrel (`index.ts`), NOT through `Editor.svelte`: that
// file has no `<script module>` re-export, and its `let { … } = $props()` is
// typed as EditorProps (kept structurally in sync — see that type's doc) to avoid
// a circular runtime import.

import type { Editor } from "@tiptap/core";
import type { Component } from "svelte";
import type { HTMLAttributes } from "svelte/elements";
import type { ContextMenuAction, EditorMenusConfig } from "./editor-menus.js";
import type { UploadProgress, UploadResult } from "./upload.js";
import type { EditorMessages } from "./messages.js";
// Type-only (erased): the id unions below are `keyof typeof` the label objects.
import type {
  FIND_CONTROL_LABELS,
  IMAGE_FORM_LABELS,
  IMAGE_STATUS_LABELS,
  MARKDOWN_OFFER_LABELS,
  LINK_FORM_LABELS,
  TOOLBAR_ACTION_LABELS,
} from "./constants.js";

/** A host's own row in the slash menu, passed to one editor through its `slashCommands` prop. */
export type SlashCommandAction = {
  id: string;
  label: string;
  /** Shown under the label, and searched. */
  description?: string;
  /** More words that find it. */
  keywords?: string[];
  icon?: Component;
  /** Runs after the `/…` text is gone; `false` means failed. Check `signal` after an `await`. */
  run: (ctx: { editor: Editor; signal: AbortSignal }) => void | boolean | Promise<void | boolean>;
};

/** The handle `onready` and `onchange` pass to the host. After unmount the getters still return
 * the final document, `setValue` and `focus` are silent no-ops, and `insertImage` resolves
 * `false`. */
export type EditorHandle = {
  /** Stored-document JSON, `''` for one blank paragraph. While a refused string holds the
   * editor locked, that string, unchanged. */
  getValue: () => string;
  /** One-way serialization (tiptap markdown): the form's markdown tab is a read-only view. */
  getMarkdown: () => string;
  /** Replace the document. A string that cannot be loaded unchanged locks the editor over an
   * empty document and surfaces via `oncontenterror` (never throws); the next one that loads
   * unlocks it. Empty/whitespace-only input clears to an empty doc silently (the
   * symmetric inverse of `getValue() === ''`) — it is not corruption.
   * The replacement applies with `emitUpdate: false`, so `onchange` does
   * NOT fire for it: a programmatic restore never flips the host's dirty
   * flag. It cancels uploads in progress, reporting `onuploadingchange(false)`, then runs a
   * pending `onchange`, both for the OUTGOING document and from inside this call, so change the
   * record they save to after `setValue` returns. It also drops a pending Retry, and closes the
   * link and image forms with their drafts.
   * Undo and redo start over, so neither reaches the previous document. Identical content is
   * loaded again too: the caret moves and undo is cleared. */
  setValue: (json: string | null) => void;
  /** `true` when `getValue()` is `''`, without serializing the document. */
  isEmpty: () => boolean;
  /** Move focus to the document. No-op while disabled. */
  focus: () => void;
  /** Upload `file` and insert it at the caret, with the toolbar button's limits, status row and
   * Retry. `true` once it is in the document, `false` otherwise (a later Retry does not change
   * that). `setValue`, `readonly`, `disabled` and unmount cancel it. Never rejects. */
  insertImage: (file: File) => Promise<boolean>;
};

/**
 * A formatting-toolbar control's name, as `EditorLabels.toolbarActions` keys
 * it — derived from the label record, like the two id unions below.
 */
export type ToolbarActionLabelId = keyof typeof TOOLBAR_ACTION_LABELS;

/** A find-bar control's name, as `EditorLabels.findControls` keys it. */
export type FindControlLabelId = keyof typeof FIND_CONTROL_LABELS;

/** A status-row control's name, as `EditorLabels.imageStatusActions` keys it. */
export type ImageStatusLabelId = keyof typeof IMAGE_STATUS_LABELS;

/** A string of the Markdown paste offer, as `EditorLabels.markdownOffer` keys it. */
export type MarkdownOfferLabelId = keyof typeof MARKDOWN_OFFER_LABELS;

/** A link-form control's name, as `EditorLabels.linkFormControls` keys it. */
export type LinkFormLabelId = keyof typeof LINK_FORM_LABELS;

/** An alt-text form control's name, as `EditorLabels.imageFormControls` keys it. */
export type ImageFormLabelId = keyof typeof IMAGE_FORM_LABELS;

/** A built-in bubble or table menu button, as `EditorLabels.menuActions` keys it. */
export type MenuActionLabelId =
  | "open"
  | "copy"
  | "copyText"
  | "editLink"
  | "removeLink"
  | "editImage"
  | "removeImage"
  | "addRowBefore"
  | "addRowAfter"
  | "addColumnBefore"
  | "addColumnAfter"
  | "moveRowUp"
  | "moveRowDown"
  | "moveColumnLeft"
  | "moveColumnRight"
  | "deleteRow"
  | "deleteColumn"
  | "deleteTable"
  | "toggleHeaderRow"
  | "toggleHeaderColumn"
  | "mergeOrSplit"
  | "bold"
  | "italic"
  | "strike"
  | "code"
  | "bubbleLink"
  | "color"
  | "highlight"
  | "clear";

export type CommandLabelId =
  | "paragraph"
  | "heading1"
  | "heading2"
  | "heading3"
  | "heading4"
  | "bulletList"
  | "numberedList"
  | "taskList"
  | "blockquote"
  | "codeBlock"
  | "table"
  | "image"
  | "divider";

type BlockTypeLabelId = "paragraph" | "heading1" | "heading2" | "heading3" | "heading4";
type AlignmentLabelId = "left" | "center" | "right" | "justify";

type Hue =
  | "Red"
  | "Orange"
  | "Amber"
  | "Yellow"
  | "Green"
  | "Emerald"
  | "Teal"
  | "Blue"
  | "Indigo"
  | "Violet"
  | "Purple"
  | "Pink"
  | "Rose"
  | "Gray";
/** A swatch, and `none` for the button that clears the colour. */
export type ColorLabelId = Lowercase<Hue> | `light${Hue}` | "none";

/** The code block and its language picker. Language names stay as they are. */
type CodeBlockLabelId =
  | "codeBlock"
  | "language"
  | "auto"
  | "plainText"
  | "general"
  | "web"
  | "data"
  | "ops"
  | "other";

/**
 * The module's own accessible NAMES, as host overrides — the strings a screen-reader
 * user navigates by, and the ones that must differ when a page carries two editors.
 * Every field is optional and falls back to today's English. Deliberately NOT every
 * user-facing string: status sentences and error copy stay at their sites pending a
 * message catalogue, because a partial translation is worse than a uniform one.
 * Keep the object (and each function field) IDENTITY-STABLE, like `menus`:
 * `TableGrid` builds 100 cell names from `tableCell` in one `$derived`.
 * See docs/details/editor-accessibility.md §"Two editors on one page".
 */
export type EditorLabels = {
  /** Announced while the editor's code loads. */
  loading?: string;
  /** Shown if it fails to load, beside the `retry` button. */
  loadFailed?: string;
  retry?: string;
  /** The hint under a scrolling document. */
  moreBelow?: string;
  /** An empty document that cannot be edited. */
  emptyDocument?: string;
  /** The editing surface's description: how to Tab out of it. */
  tabExitHint?: string;
  /** In the same description, while menus are on: the Shift+F10 sentence. */
  menuShortcutHint?: string;
  /** And, while tables have their menu: the Alt+Shift+T sentence. */
  tableShortcutHint?: string;
  /** The formatting toolbar's `aria-label`. */
  toolbar?: string;
  /** The bar's CONTROL names, keyed by control. The two SURFACE keys below
   * cover only the triggers that own a panel, so before this the trigger said
   * `Bold` in English beside a translated `blockType` menu. */
  toolbarActions?: Partial<Record<ToolbarActionLabelId, string>>;
  /** The block-type menu's `aria-label`. */
  blockType?: string;
  /** The alignment menu's `aria-label`. */
  align?: string;
  /** The find/replace dialog's `aria-label`. */
  find?: string;
  /** The find bar's field labels, placeholders, toggles, steppers and
   * replace/undo verbs. Defaults from `FIND_CONTROL_LABELS`. */
  findControls?: Partial<Record<FindControlLabelId, string>>;
  /** The status row's Retry / Cancel / Dismiss names and its three tips. */
  imageStatusActions?: Partial<Record<ImageStatusLabelId, string>>;
  /** The "Looks like Markdown" offer after a plain-text paste. */
  markdownOffer?: Partial<Record<MarkdownOfferLabelId, string>>;
  /** The table-size panel's `aria-label`. */
  table?: string;
  /** The size grid's `role="group"` label, inside that panel. Separate from
   * `table`: the dialog and the grid it contains are two names, and the grid's
   * was the one string in the module a host could not reach. */
  tableSize?: string;
  /** The typed size FORM's name, inside that panel (`labels.tableSizeForm`). */
  tableSizeForm?: string;
  /** The toolbar link form's dialog label. */
  link?: string;
  /** The selection bubble's four surfaces: its action row (`role="toolbar"`),
   * its link preview, and the two forms it can show — each form's surface name
   * and its field-group name. The bubble is the module's most-used floating
   * surface, so it is the one place an untranslatable name is most visible. */
  bubbleActions?: string;
  linkPreview?: string;
  linkForm?: string;
  linkFormGroup?: string;
  /** The link form's field labels, placeholders and its Cancel / Open / Remove /
   * Apply verbs. Defaults from `LINK_FORM_LABELS`. */
  linkFormControls?: Partial<Record<LinkFormLabelId, string>>;
  imageForm?: string;
  imageFormGroup?: string;
  /** A palette's swatch-menu name, WHOLE: it receives the palette's own name
   * and returns the menu's label. A function, and no separate suffix field,
   * because the name and the module's " options" noun have to be replaced
   * together — a suffix left in English survives a translated
   * `toolbarActions.textColor` and is the partial translation this seam exists
   * to remove. Defaults to `paletteGroupLabel(name)`. */
  paletteGroup?: (name: string) => string;
  /** The alt-text form's label, placeholder, empty-alt hint and its Cancel /
   * Save verbs. Defaults from `IMAGE_FORM_LABELS`. */
  imageFormControls?: Partial<Record<ImageFormLabelId, string>>;
  /** The table band's `role="group"` label. */
  tableControls?: string;
  /** The table band's action bubble label. */
  tableActions?: string;
  /** The cell handle's bubble label. Defaults to `Cell actions`. */
  cellActions?: string;
  /** The cell handle's accessible name per arm, and its one action's name.
   * Default to `Selected cells actions` / `Merged cell actions` and
   * `Merge cells` / `Split cell`. */
  cellHandle?: Partial<Record<"merge" | "split", string>>;
  cellAction?: Partial<Record<"merge" | "split", string>>;
  /** A row handle's accessible name. Defaults to `Row N actions`. */
  rowHandle?: (index: number) => string;
  /** A column handle's accessible name. Defaults to `Column N actions`. */
  columnHandle?: (index: number) => string;
  /** A table-size cell's accessible name. Defaults to `Insert R by C table`. */
  tableCell?: (rows: number, cols: number) => string;
  /** The typed size form's controls. Default to `Rows` / `Columns` /
   * `Insert R × C` / `Choose table size`. */
  tableRows?: string;
  tableColumns?: string;
  tableInsert?: (rows: number, cols: number) => string;
  tableSizeHint?: string;
  /** The size grid's pointer strip — the visible twin of `tableCell`'s sentence. */
  tablePreview?: (rows: number, cols: number) => string;
  /** A handle's `aria-roledescription`, the role DESCRIPTION beside its name
   * (`rowHandle`): without it a translated name is followed by an English role. */
  rowHandleRole?: string;
  columnHandleRole?: string;
  /** Built-in bubble and table buttons; a host's own action keeps its label. */
  menuActions?: Partial<Record<MenuActionLabelId, string>>;
  /** Built-in slash commands. `keywords` replaces the extra search words. */
  commands?: Partial<
    Record<CommandLabelId, { label?: string; description?: string; keywords?: string[] }>
  >;
  blockTypes?: Partial<Record<BlockTypeLabelId, string>>;
  alignments?: Partial<Record<AlignmentLabelId, string>>;
  colors?: Partial<Record<ColorLabelId, string>>;
  codeBlock?: Partial<Record<CodeBlockLabelId, string>>;
  /** Status and error sentences. Those with a number or a name in them are functions. */
  messages?: Partial<EditorMessages>;
};

/** Props of `Editor.svelte`. Kept structurally in sync with its `$props()` destructure.
 *
 * Every field is optional BY CONSTRUCTION: the reverse-direction check
 * (`Editor.svelte#assertPropsCovered`) only bites for names the type DECLARES, so
 * all-optional is what makes the check possible. A required host prop is therefore
 * not expressible here without replacing that mechanism. */
export type EditorProps = {
  /** Any `data-*` attribute, such as `data-testid`, goes on the editor's outer element. */
  [key: `data-${string}`]: unknown;
  /** Focus entered the editor: the text, the toolbar or one of its menus. */
  onfocus?: (editor: EditorHandle) => void;
  /** Focus left the editor as a whole, after any pending `onchange`. The toolbar, the menus,
   * another window and the file picker do not count; nor does unmount. */
  onblur?: (editor: EditorHandle) => void;
  /** Focus the start of the document once, when the editor has loaded, unless something else
   * has focus by then. Nothing when disabled. */
  autofocus?: boolean;
  /** Read once at mount: later changes are ignored — drive post-mount updates via
   * `EditorHandle.setValue`. `null` is an empty document. */
  initialValue?: string | null;
  /** A view of the document: no toolbar or table handles, links open or copy, find still
   * works. Switching cancels uploads and delivers a pending `onchange`; undo and caret stay. */
  readonly?: boolean;
  /** Nothing can be edited, focused or opened, the toolbar is greyed out and `name` is not
   * submitted. Switching cancels uploads and delivers a pending `onchange`. A surrounding
   * `<fieldset disabled>` does the same. */
  disabled?: boolean;
  /** `id` of the editing surface. */
  id?: string;
  /** Adds `getValue()` under this name to the surrounding form's data, when that is collected.
   * Until the editor has loaded it adds `initialValue` unchanged. An image still uploading is
   * not in it: block the submit while `onuploadingchange` says `true`. */
  name?: string;
  /** `aria-required` on the surface. No browser validation: check `isEmpty()`. */
  required?: boolean;
  "aria-describedby"?: string | null;
  "aria-invalid"?: HTMLAttributes<HTMLElement>["aria-invalid"];
  /** Extra class on the wrapper. */
  class?: string;
  /** The surface's accessible name. An EMPTY string counts as absent. */
  "aria-label"?: string;
  /** Wins over `aria-label` when present. */
  "aria-labelledby"?: string;
  /** The editor is wired: hands over the read/write surface for its document.
   * **A throw from this handler is CONTAINED** like every other host callback —
   * reported through `onEditorError` plus the DEV console, and the editor stays mounted:
   * it is a host coding error, not a failed mount. */
  onready?: (editor: EditorHandle) => void;
  /** Fires on doc-change transactions (not selection-only), at most once per frame. Nothing is
   * serialized unless the handler asks the handle for it. Read live, and NOT fired for
   * programmatic `setValue` restores, so a dirty flag tracks user edits only. A pending call runs
   * at once on unmount, before `setValue` and when the page is hidden or closed, so a save must
   * be able to outlive the page (`keepalive`). */
  onchange?: (editor: EditorHandle) => void;
  /** Quiet period before `onchange`, in ms. `0` (default) keeps the per-frame
   * coalescing. Set it for an expensive handler or a large document; clamped to
   * `0 … UPDATE_DEBOUNCE_MAX_MS`, non-finite and negative values treated as `0`. */
  changeDebounceMs?: number;
  /** The find bar opened or closed while `readonly`. */
  onfindopenchange?: (open: boolean) => void;
  /** A refused `initialValue` or `setValue` string: the editor shows an empty, locked
   * document and hands the message here; omit to fall back to a console.warn
   * breadcrumb. `getMarkdown()` is `''` while locked, so do not save it then. */
  oncontenterror?: (message: string) => void;
  /** An image upload started (`true`) or ended, the file dialog excluded. `getValue()` lacks
   * the image until it ends, so hold a save while `true`. Unmount, `setValue`, `readonly` and
   * `disabled` cancel it, and report `false` before the pending `onchange`, while `getValue()`
   * still returns the outgoing document. */
  onuploadingchange?: (uploading: boolean) => void;
  /** Override image upload. Receives the upload-session signal (the built-in fetch
   * aborts on teardown; a late result is dropped). Settle after an abort, with
   * `{ aborted: true }` or by rejecting. The editor stops waiting on an abort, or after 30 s
   * without progress. See docs/details/editor-upload.md §"The transport split". */
  uploadImage?: (
    file: File,
    signal?: AbortSignal,
    /** The progress channel: supplying it is what makes the row show a real bar.
     * Optional and third so every two-argument host still satisfies the type. */
    onProgress?: (p: UploadProgress) => void,
  ) => Promise<UploadResult>;
  /** Upload endpoint for the default uploader (ignored when `uploadImage` is
   * provided; with neither, the editor warns instead of POSTing). The value is the
   * HOST's to validate — it goes straight to the transport. */
  uploadUrl?: string;
  /**
   * Accessible-name overrides for the module's own surfaces. Read live, like
   * every other optional prop here, and every field defaults to today's
   * English — a host that passes none renders byte-identical markup.
   * See `EditorLabels`.
   */
  labels?: EditorLabels;
  /**
   * Your own buttons for this editor's text, link and image menus, after the built-in ones.
   * Pass a new array to change them.
   */
  actions?: ContextMenuAction[];
  /**
   * Your own commands for this editor's slash menu, after the built-in ones. Pass a new array
   * to change them; an open menu follows on the next keystroke.
   */
  slashCommands?: SlashCommandAction[];
  /** The empty editor's hint while it can be edited. Default: the slash-menu hint. */
  placeholder?: string;
  /**
   * The largest image accepted, in bytes. Default 5 MB. The Word import and export keep
   * 5 MB per image whatever this says.
   */
  maxImageBytes?: number;
  /** Context-menu config, read live. **Keep the object STABLE between renders**: the
   * action resolver's memo is keyed on its IDENTITY (`memoByMenus` in
   * `editor-menus.ts`), so an inline literal misses the memo on every keystroke that
   * re-derives a bubble's action row. Swap it for a meaningful change, not for
   * re-serialising the same config. */
  menus?: EditorMenusConfig;
  /** App chrome height for the sticky toolbar offset and the readonly find-bar clamp
   * (default 0). WebLARS passes its stacked sticky sum. LIVE, not mount-only: the
   * shell and the find bar read it through a getter at placement time. */
  headerHeight?: number;
  /** Cap for the edit-mode document scroller: `undefined` (default) keeps the CSS
   * clamp, `null` disables it, a string sets one, a NUMBER is pixels (an inline
   * `max-height: 12` would be invalid). An unusable value is treated as `undefined`
   * and DEV-warned. Readonly ignores it. See `placement.ts#resolveContentCap`. */
  contentMaxHeight?: string | number | null;
};
