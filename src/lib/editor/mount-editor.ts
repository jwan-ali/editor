// Builds the Tiptap editor: the deferred imports, the options, its events and the `onready` call.
// What needs component state arrives as the stores. The host's handle is in `mount-handle.ts`, the
// DOM listeners are in `mount-listeners.ts`. See docs/editor.md.

import { abortRuns } from "./run-signal.js";
import { DEV } from "esm-env";
import { untrack } from "svelte";
import type { Editor, EditorOptions } from "@tiptap/core";
import { setSlashImageHandler } from "./slash-handlers";
import { isPaletteMenu } from "./state/panel.svelte";
import { setFindRegexValidator } from "./find-regex";
import type { EditorHandle } from "./types";
import { createRafCoalescer } from "./state/raf-coalesce";
import { callHostCallback, reportDegradation } from "./state/defer";
import { createUpdateDelivery } from "./state/update-delivery";
import { reseatCaret } from "./reseat-caret";
import { createStoredDocument } from "./stored-document";
import { EDITOR_OWNER_ATTR, UPDATE_DEBOUNCE_MAX_MS } from "./constants";
import { liveEditor } from "./panel-focus";
import { asElement } from "./menu-dom";
import { warnUnreachableMenus } from "./menu-config";
import { editorMode, type EditorInstanceDeps } from "./mount-deps.js";
import { createPressHandlers } from "./mount-pointer.js";
import { createClipboardHandlers } from "./mount-paste.js";
import { createTaskBoxLock } from "./mount-task-boxes.js";
import { createEditorHandle } from "./mount-handle.js";
import { createModeListeners } from "./mount-listeners.js";

let editorOwnerUid = 0;

/** Mark the view DOM as this editor's, for its portalled menu to name. `null` when the stamp did
 * not land: a host with a frozen or proxied `view.dom` loses the stamp, not the editor. */
function stampOwner(editor: Editor): string | null {
  const id = `ed-editor-${++editorOwnerUid}`;
  const viewDom = editor.view.dom as HTMLElement | undefined;
  try {
    if (typeof viewDom?.setAttribute !== "function") return null;
    viewDom.setAttribute(EDITOR_OWNER_ATTR, id);
    return id;
  } catch (error) {
    if (DEV) console.warn("Editor: could not stamp the editor owner attribute.", error);
    return null;
  }
}

/** The created editor plus everything teardown needs for it. */
export type EditorInstance = {
  editor: Editor;
  handle: EditorHandle;
  /** Apply the current mode and surface attributes. */
  sync: () => void;
  /** Deliver a waiting `onchange` now. */
  flush: () => void;
  /** Unbinds keydown, clears the slash handler, destroys the editor. */
  teardown: () => void;
};

/** Surface a corrupt-content message to the host callback, else a breadcrumb. */
function reportContentError(message: string, onError?: (message: string) => void): void {
  callHostCallback("content-error handler", () => {
    if (onError) onError(message);
    else console.warn(`Editor: ${message}`);
  });
}

/** The host's quiet period. Anything unusable is 0, no delay. */
function updateDebounceMs(deps: EditorInstanceDeps): number {
  const raw = deps.getChangeDebounceMs();
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(Math.floor(raw), UPDATE_DEBOUNCE_MAX_MS);
}

/** Every attribute of the surface the module decides. `locked` is a refused document. */
function surfaceAttributes(deps: EditorInstanceDeps, locked: boolean): Record<string, string> {
  const surface = deps.getSurface();
  const { id, ariaLabel, ariaLabelledby, ariaDescribedby, ariaInvalid, required } = surface;
  const mode = editorMode(deps);
  const attributes: Record<string, string> = {
    "aria-multiline": "true",
    // `||`: an empty `aria-label` would leave the editor without a name.
    "aria-label": ariaLabelledby || !ariaLabel ? deps.messages.editorLabel : ariaLabel,
  };
  if (ariaLabelledby) attributes["aria-labelledby"] = ariaLabelledby;
  if (id) attributes.id = id;
  const hints = mode === "edit" && !locked ? [surface.shortcutsHintId, surface.tabExitHintId] : [];
  const describedBy = [ariaDescribedby, ...hints].filter(Boolean).join(" ");
  if (describedBy) attributes["aria-describedby"] = describedBy;
  if (ariaInvalid && ariaInvalid !== "false") attributes["aria-invalid"] = String(ariaInvalid);
  if (required) attributes["aria-required"] = "true";
  if (deps.getReadonly() || locked) attributes["aria-readonly"] = "true";
  if (mode === "disabled") attributes["aria-disabled"] = "true";
  // Not editable, so tiptap adds none: a keyboard user has to reach the document.
  if (mode === "readonly") attributes.tabindex = "0";
  return attributes;
}

/** The editor's options, apart from the wiring so that a test can read them. */
function buildEditorOptions(
  deps: EditorInstanceDeps,
  extensions: EditorOptions["extensions"],
  updates: ReturnType<typeof createUpdateDelivery>,
  stored: ReturnType<typeof createStoredDocument>,
  handle: EditorHandle,
): Partial<EditorOptions> {
  const { initialValue, containerEl } = deps;
  return {
    element: containerEl,
    extensions,
    contentType: "json",
    ...stored.options(initialValue),
    // Markdown-style paste rules delete characters (`__init__`, `2 * 3 * 4`). Typing keeps them.
    enablePasteRules: ["link"],
    enableContentCheck: true,
    editorProps: {
      attributes: surfaceAttributes(deps, false),
      ...createPressHandlers(deps),
      ...createClipboardHandlers(deps),
    },
    onUpdate: ({ editor: ed }: { editor: Editor }) => {
      reseatCaret(ed);
      // Once per frame: a handler that serializes walks the whole document. The handler is read
      // when it runs, because the host may swap it.
      const deliver = () => {
        const fn = deps.getOnChange();
        // A delivery still queued when a refusal emptied the document.
        if (!fn || stored.held !== null) return;
        callHostCallback("onchange handler", () => fn(handle));
      };
      // A quiet period REPLACES the frame coalescing rather than stacking on it.
      updates.queue(deliver, updateDebounceMs(deps));
    },
    // Stored content is checked before it gets here (`stored-document.ts`), so this is
    // a later insert that tiptap refused. Without a handler tiptap throws.
    onContentError: ({ error }: { error: Error }) => {
      reportDegradation("content failed schema validation.", error);
    },
  };
}

/** Editor events to the stores. Returns the release of what they schedule. */
function wireEditorEvents(deps: EditorInstanceDeps, editor: Editor): () => void {
  const { bubble, find, panel, toolbar } = deps;
  // One frame for the bubble and the toolbar.
  const refreshCoalescer = createRafCoalescer();
  function scheduleUiRefresh() {
    refreshCoalescer.schedule(() => {
      // FIRST, so a consumer that depends on it re-reads against the frame the
      // rest of this block is about to produce — see `caret-tick.svelte.ts`.
      bubble.bumpCaretTick();
      bubble.refresh();
      if (!deps.getReadonly()) toolbar.refreshToolbar();
    });
  }
  editor.on("transaction", scheduleUiRefresh);
  editor.on("selectionUpdate", () => {
    // Only this reason: a drag inside the editor ends with its `pointerup`.
    bubble.clearSelectionBlock("outside");
    scheduleUiRefresh();
  });
  // blur keeps the immediate read — it can fire without a transaction.
  editor.on("transaction", () => {
    if (!deps.getReadonly()) find.sync();
  });
  editor.on("blur", ({ event }) => {
    if (deps.getReadonly()) return;
    // The focus moving INSIDE the editor is no blur. Chrome focuses a code block's scroller on a
    // press, and the bubble would open in the middle of the drag.
    const next = asElement((event as FocusEvent).relatedTarget);
    if (next && editor.view.dom.contains(next)) return;
    // Nor is focus going into the bubble: a failed action hands it back to its button.
    if (next && bubble.el?.contains(next)) return;
    // Opening a bubble palette is exempt: its trigger's press is
    // preventDefault'd by the bubble, so focus should never leave.
    if (
      isPaletteMenu(panel.openMenu) ||
      bubble.link.open ||
      bubble.imageAlt.open ||
      bubble.shouldKeepOpenOnBlur
    )
      return;
    // bubble.close() (not a raw null): subordinates die with the bubble.
    bubble.close();
    bubble.blockSelectionMenu("outside");
  });
  return refreshCoalescer.destroy;
}

export async function wireEditorInstance(deps: EditorInstanceDeps): Promise<EditorInstance | null> {
  const { bubble, containerEl, panel, toolbar } = deps;
  // DEV: names a menu that nothing can open. Here, because no resolver ever looks at one.
  warnUnreachableMenus(deps.getMenus());

  // Fail fast: no container means no editor — skip the ~200KB chunk load.
  if (!deps.isAlive() || !containerEl) return null;

  const [{ Editor, Extension }, { createClientExtensions }, { createSearchRegex }, history, state] =
    await Promise.all([
      import("@tiptap/core"),
      import("./extensions"),
      // Its regex compiler. The same chunk `extensions.ts` loads, and dynamic for the same reason.
      import("@tiptap/extension-find-and-replace"),
      // Already in the graph with the undo extension; Convert needs `closeHistory`.
      import("@tiptap/pm/history"),
      import("@tiptap/pm/state"),
    ]);

  // The find bar asks the engine that will run the pattern: RE2JS and `RegExp` accept different
  // ones. See `find-regex.ts`.
  setFindRegexValidator(
    (term, caseSensitive) =>
      createSearchRegex(term, { useRegex: true, caseSensitive, wholeWord: false }) !== null,
  );

  if (!deps.isAlive() || !containerEl) return null;

  const extensions = await createClientExtensions({
    // Always: the mode can change, and the popup only opens on an editable document.
    withSlash: true,
    getHints: deps.getHints,
    getSlashCommands: deps.getSlashCommands,
    getLabelsContext: deps.getLabelsContext,
    canUploadImage: deps.canUploadImage,
    // The menu is gone by then, so the failure goes to a region that is always mounted.
    onSlashCommandFailed: () => panel.announce(deps.messages.actionFailed),
  });
  if (!deps.isAlive()) return null;

  const updates = createUpdateDelivery();
  let mode = editorMode(deps);
  const stored = createStoredDocument({
    editable: () => editorMode(deps) === "edit",
    onRefused: (message, fault) => {
      // The host's sentence has no room for the cause. It logs once in production too.
      if (fault) {
        reportDegradation("stored content could not be loaded.", fault);
        if (!DEV) console.error("Editor: stored content could not be loaded.", fault);
      }
      reportContentError(message, deps.getOnContentError());
    },
    onLockChange: (locked) => {
      applySurface();
      redrawNodeViews();
      if (locked) {
        panel.closeMenu();
        bubble.close();
      }
      deps.onLockChange(locked);
    },
  });
  const alive = () => !tornDown && deps.isAlive() && liveEditor(editor) !== null;
  let tornDown = false;
  const handle = createEditorHandle({ deps, getEditor: () => editor, stored, updates, alive });
  const editorOptions = buildEditorOptions(
    deps,
    [...extensions, stored.lockExtension(Extension, state.Plugin)],
    updates,
    stored,
    handle,
  );
  // A throw is not logged here: `Editor.svelte`'s `.catch` reports the failed mount.
  const editor: Editor = new Editor(editorOptions);

  /** Editability and attributes in one `setOptions`, which re-reads both. */
  function applySurface(): void {
    editor.setOptions({
      editable: editorMode(deps) === "edit" && stored.held === null,
      editorProps: {
        ...editor.options.editorProps,
        attributes: { role: "textbox", ...surfaceAttributes(deps, stored.held !== null) },
      },
    });
  }
  /** Node views read editability when built (the language menu, task checkboxes). */
  function redrawNodeViews(): void {
    editor.createNodeViews();
  }
  if (stored.held !== null) {
    applySurface();
    deps.onLockChange(true);
  }
  const ownerId = stampOwner(editor);

  const taskBoxes = createTaskBoxLock(containerEl, () => mode !== "edit");
  taskBoxes.sync();

  // The component can unmount in the gap between construction and wiring:
  // a dead host must not keep a live editor (or fire onready into it).
  if (!deps.isAlive()) {
    // The checkbox observer was installed before this guard — release it
    // on the same path, or it outlives the abandoned editor.
    taskBoxes.release();
    try {
      editor.destroy();
    } catch {
      // Best-effort teardown of an unmounted instance.
    }
    return null;
  }

  setSlashImageHandler(editor, deps.uploads.pickImage);
  const detachMarkdownOffer = deps.markdownOffer.attach(editor, history.closeHistory);

  const releaseEvents = wireEditorEvents(deps, editor);

  const listeners = createModeListeners({ deps, editor, ownerId, flush: updates.flush });
  listeners.bind(mode);

  const codeBlockNames = () => deps.getLabelsContext().labels()?.codeBlock;
  let drawnNames = untrack(codeBlockNames);
  const sync = () => {
    if (!alive()) return;
    // A node view draws its own text, so a new wording takes a redraw.
    const names = codeBlockNames();
    if (names !== drawnNames) {
      drawnNames = names;
      redrawNodeViews();
    }
    const next = editorMode(deps);
    const changed = next !== mode;
    if (changed) {
      // Uploads end before the pending change is delivered, as in `setValue`. Both belong to
      // the mode being left, and either handler may unmount us.
      if (mode === "edit") {
        untrack(deps.uploads.abandonUploads);
        untrack(() => abortRuns(editor));
      }
      if (!alive()) return;
      untrack(updates.flush);
      if (!alive()) return;
      panel.closeMenu();
      bubble.close();
      deps.markdownOffer.dismiss();
      mode = next;
    }
    applySurface();
    if (!changed) return;
    redrawNodeViews();
    // The slash popup leaves on the next transaction of a document that is not editable.
    editor.view.dispatch(editor.state.tr);
    if (mode === "disabled") editor.view.dom.blur();
    listeners.bind(mode);
    taskBoxes.sync();
    if (mode !== "readonly") toolbar.refreshToolbar();
  };
  const teardown = () => {
    if (tornDown) return;
    tornDown = true;
    updates.flush();
    untrack(() => abortRuns(editor));
    updates.destroy();
    releaseEvents();
    taskBoxes.release();
    setSlashImageHandler(editor, null);
    detachMarkdownOffer?.();
    listeners.release();
    // A throw here would stop the rest of the teardown.
    try {
      editor.destroy();
    } catch {
      // Best-effort teardown of an instance the host already tore down.
    }
  };
  // A throw from the host's handler is not a failed mount.
  callHostCallback("onready handler", () => deps.onReady(handle));

  return { editor, handle, sync, flush: updates.flush, teardown };
}
