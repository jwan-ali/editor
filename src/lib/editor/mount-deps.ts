// What the tiptap wiring takes from `Editor.svelte`, shared by the `mount-*` modules.

import type { MarkdownOfferState } from "./state/markdown-offer.svelte";
import type { Editor } from "@tiptap/core";
import type { EditorMenusConfig } from "./editor-menus";
import type { EditorHandle, EditorProps } from "./types";
import type { PanelState } from "./state/panel.svelte";
import type { ContextMenuState } from "./state/context-menu.svelte";
import type { ToolbarState } from "./state/toolbar.svelte";
import type { FindState } from "./state/find.svelte";
import { type EditorMessages } from "./messages.js";
import type { LabelsContext } from "./labels-context.js";

/** The id and ARIA state the host put on the editing surface. */
type EditorSurface = {
  id?: string;
  ariaLabel?: string;
  ariaLabelledby?: string;
  ariaDescribedby?: string | null;
  ariaInvalid?: EditorProps["aria-invalid"];
  required?: boolean;
  /** The element saying how to Tab out of the document; described in edit mode. */
  tabExitHintId?: string;
  shortcutsHintId?: string;
};

/** Everything the tiptap wiring needs from Editor.svelte. */
export type EditorInstanceDeps = {
  /** A Tab was kept in a code block or a table, or that moment has passed. */
  onTabStuck: (stuck: boolean) => void;
  initialValue: string;
  /** Read at mount and again by `sync`. */
  getSurface: () => EditorSurface;
  messages?: Readonly<EditorMessages>;
  /** The `labels` and messages for the parts drawn outside Svelte's tree. */
  getLabelsContext?: () => LabelsContext;
  getHints?: () => { placeholder?: string; emptyDocument?: string };
  /** The mode. `sync` applies a change to the live editor. */
  getReadonly: () => boolean;
  getDisabled: () => boolean;
  /** Live read (same getter idiom as the shell/hover states): the readonly
   * click fallback honors a swapped config without remounting. */
  getMenus: () => EditorMenusConfig;
  /** Live read of the host's own slash commands. */
  getSlashCommands?: () => EditorProps["slashCommands"];
  /** Live read: whether an uploader is configured. */
  canUploadImage?: () => boolean;
  containerEl: HTMLDivElement | undefined;
  /** Readonly anchors the find bar at the wrapper (it has no toolbar trigger). */
  wrapEl: HTMLDivElement | undefined;
  panel: PanelState;
  /** The selection/link/image bubble store (named `bubble` to avoid colliding
   * with the dispatch-target `ctx` vocabulary in actions.ts). */
  bubble: ContextMenuState;
  toolbar: ToolbarState;
  find: FindState;
  /** `at` is the drop point; a paste has none. */
  /** `skipped` counts the files that came with them and are not images. */
  onImageFiles: (files: File[], at?: number, skipped?: number) => void;
  /** `setValue` is about to replace the document. */
  onDocumentReplace?: () => void;
  /** Offers to convert a plain-text paste that looks like Markdown. */
  markdownOffer?: MarkdownOfferState;
  /** `EditorHandle.insertImage`, once the document is known to be editable. */
  insertImage?: (file: File, editor: Editor) => Promise<boolean>;
  /** The slash palette's Image row: see `slash-handlers.ts`. */
  pickImage?: (beforeUpload: () => boolean) => Promise<void>;
  /** Focus the row handle of the caret's table cell; `false` when there is none. */
  focusTableHandle?: () => boolean;
  /** False once the component has unmounted; aborts the async-load race. */
  isAlive: () => boolean;
  /** `sync` is leaving edit mode. */
  onLeaveEdit?: () => void;
  /** Live read of the host's change handler (same getter idiom as the
   * shell/hover states): presence is evaluated per transaction, so adding
   * a handler from `undefined` post-mount takes effect without remounting,
   * while an absent handler is never called. */
  getOnChange?: () => ((handle: EditorHandle) => void) | undefined;
  /** Live read of the host's quiet period (see `EditorProps.changeDebounceMs`).
   * Absent means 0 — the per-frame coalescing that predates the option. */
  getChangeDebounceMs?: () => number;
  getOnContentError?: () => ((message: string) => void) | undefined;
  /** A refused document locked the editor, or a later `setValue` unlocked it. */
  onLockChange?: (locked: boolean) => void;
  onReady?: (handle: EditorHandle) => void;
  showImageStatus: (message: string) => void;
};

type EditorMode = "edit" | "readonly" | "disabled";

export function editorMode(deps: EditorInstanceDeps): EditorMode {
  if (deps.getDisabled()) return "disabled";
  return deps.getReadonly() ? "readonly" : "edit";
}
