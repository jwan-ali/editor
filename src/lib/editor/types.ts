// Shared editor types — split from Editor.svelte so hosts that only need the
// types don't have to import from the component file. They reach consumers
// through the module's barrel (`index.ts`), NOT through `Editor.svelte`: that
// file has no `<script module>` re-export, and its `let { … } = $props()` is
// typed as HostProps (kept structurally in sync — see that type's doc) to avoid
// a circular runtime import.

import type { EditorMenusConfig } from "./editor-menus";
import type { UploadProgress, UploadResult } from "./upload";
// Type-only (erased): the id unions below are `keyof typeof` the label objects.
import type {
  FIND_CONTROL_LABELS,
  IMAGE_FORM_LABELS,
  IMAGE_STATUS_LABELS,
  LINK_FORM_LABELS,
  TOOLBAR_ACTION_LABELS,
} from "./constants";

/** Editor API handed to the host via `onReady`. After unmount the getters still return the
 * final document, and `setJSON` is a silent no-op. */
export type EditorFns = {
  /** Stored-document JSON, `''` for one blank paragraph. While a refused string holds the
   * editor locked, that string, unchanged. */
  getJSON: () => string;
  /** One-way serialization (tiptap markdown): the form's markdown tab is a read-only view. */
  getMarkdown: () => string;
  /** Replace the document. A string that cannot be loaded unchanged locks the editor over an
   * empty document and surfaces via `onContentError` (never throws); the next one that loads
   * unlocks it. Empty/whitespace-only input clears to an empty doc silently (the
   * symmetric inverse of `getJSON() === ''`) — it is not corruption.
   * The replacement applies with `emitUpdate: false`, so `onUpdate` does
   * NOT fire for it: a programmatic restore never flips the host's dirty
   * flag. A pending `onUpdate` for the OUTGOING document runs first, from inside this
   * call, so change the record it saves to after `setJSON` returns. It also cancels uploads in
   * progress and drops a pending Retry. Undo still returns to the previous document (it is a normal
   * undoable transaction, just without the update event). */
  setJSON: (json: string) => void;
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

/** A link-form control's name, as `EditorLabels.linkFormControls` keys it. */
export type LinkFormLabelId = keyof typeof LINK_FORM_LABELS;

/** An alt-text form control's name, as `EditorLabels.imageFormControls` keys it. */
export type ImageFormLabelId = keyof typeof IMAGE_FORM_LABELS;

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
};

/** Props of `Editor.svelte`. Kept structurally in sync with its `$props()` destructure.
 *
 * Every field is optional BY CONSTRUCTION: the reverse-direction check
 * (`Editor.svelte#assertPropsCovered`) only bites for names the type DECLARES, so
 * all-optional is what makes the check possible. A required host prop is therefore
 * not expressible here without replacing that mechanism. */
export type HostProps = {
  /** Read once at mount: later changes are ignored — drive post-mount updates via
   * `EditorFns.setJSON`. */
  initialValue?: string;
  /** Read once at mount: the instance is created editable or not, and the keydown is
   * bound at that moment. Flipping it afterwards does nothing — remount with
   * `{#key readonly}` if the mode can change. */
  readonly?: boolean;
  /** Read once at mount: it becomes the surface's `aria-label`, written when the
   * instance is constructed, so a later change is a no-op (DEV-warned) — remount, or
   * write the attribute yourself. An EMPTY string contributes nothing and suppresses
   * the name the content would supply, so the mount path treats it as absent. */
  ariaLabel?: string;
  /** Read once at mount, like `ariaLabel`: the surface's `aria-labelledby`, which
   * wins over `ariaLabel` when present. DEV-warns on a post-mount change. */
  ariaLabelledby?: string;
  /** The editor is wired: hands over the read/write surface for its document.
   * **A throw from this handler is CONTAINED** like every other host callback —
   * reported through `onError` plus the DEV console, and the editor stays mounted:
   * it is a host coding error, not a failed mount. */
  onReady?: (fns: EditorFns) => void;
  /** Fires on every doc-change transaction (not selection-only). The markdown
   * serialization runs per call, so keep the handler cheap; omit it when you only
   * need the document at submit time — absence skips serialization. Read live, and
   * NOT fired for programmatic `setJSON` restores, so a dirty flag tracks user edits
   * only. A pending call runs at once on unmount, before `setJSON` and when the page is
   * hidden or closed, so a save must be able to outlive the page (`keepalive`). */
  onUpdate?: (markdown: string) => void;
  /** Quiet period before `onUpdate`, in ms. `0` (default) keeps the per-frame
   * coalescing — at most one full-document pass per frame. Set it for an expensive
   * handler or a large document; clamped to `0 … UPDATE_DEBOUNCE_MAX_MS`, non-finite
   * and negative values treated as `0`. */
  onUpdateDebounceMs?: number;
  onFindOpen?: (open: boolean) => void;
  /** The module's non-user-facing failures — the class that degrades silently and
   * forever (a detached anchor, a thrown band command or host callback). `message`
   * is unprefixed; `error` is the caught value when there was one. Read LIVE and
   * delivered to EVERY mounted editor's handler, so two editors sharing one hear a
   * fault twice; a throw from it is swallowed. Not `onContentError`, which is about
   * the DOCUMENT. See docs/details/editor-public-surface.md §`onError`. */
  onError?: (message: string, error?: unknown) => void;
  /** A refused `initialValue` or `setJSON` string: the editor shows an empty, locked
   * document and hands the message here; omit to fall back to a console.warn
   * breadcrumb. `getMarkdown()` is `''` while locked, so do not save it then. */
  onContentError?: (message: string) => void;
  /** An image upload started (`true`) or ended, the file dialog excluded. `getJSON()` lacks
   * the image until it ends, so hold a save while `true`. Also `false` on unmount. */
  onUploadingChange?: (uploading: boolean) => void;
  /** Override image upload. Receives the upload-session signal (the built-in fetch
   * aborts on teardown; a late result is dropped). Settle after an abort, with
   * `{ ok: false }` or by rejecting. The editor stops waiting after 30 s without
   * progress. See docs/details/editor-upload.md §"The transport split". */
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
