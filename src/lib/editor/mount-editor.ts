// Editor instance wiring — extracted from Editor.svelte's onMount so the
// component shell owns only props/state/teardown and this module owns the
// tiptap lifecycle: the deferred dynamic imports (the ~200KB tiptap graph
// never loads at startup), the Editor constructor, the editor-event wiring
// (choreography delegated to the state stores, no $effects), the
// Escape/Ctrl+F keydown, and the `onready` handoff.
//
// The splitting line is deliberate: everything that needs component $state
// (upload spinner, status messages) stays in Editor.svelte and is injected as
// callbacks; everything tiptap-shaped lives here. See docs/editor.md.

import { abortRuns } from "./run-signal.js";
import { claimEscape } from "@ja/ui";
import { DEV } from "esm-env";
import { untrack } from "svelte";
import type { MarkdownOfferState } from "./state/markdown-offer.svelte";
import type { Editor, EditorOptions } from "@tiptap/core";
import type { Node as ProseNode } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import type { EditorMenusConfig } from "./editor-menus";
import { setSlashImageHandler } from "./slash-handlers";
import { isPaletteMenu } from "./state/panel.svelte";
import { setFindRegexValidator } from "./find-regex";
import type { EditorHandle, EditorProps } from "./types";
import type { PanelState } from "./state/panel.svelte";
import type { ContextMenuState } from "./state/context-menu.svelte";
import type { ToolbarState } from "./state/toolbar.svelte";
import type { FindState } from "./state/find.svelte";
import { createRafCoalescer } from "./state/raf-coalesce";
import { callHostCallback, fireAndForget, reportDegradation } from "./state/defer";
import { createUpdateDelivery } from "./state/update-delivery";
import { repairPastedSlice } from "./paste-guard";
import { cleanPastedHtml, countRefusedImages, isOfficeHtml } from "./paste-cleanup";
import { reseatCaret } from "./reseat-caret";
import { createStoredDocument, isBlankDocument } from "./stored-document";
import { CODE_LANG_MENU_CLASS, EDITOR_OWNER_ATTR, UPDATE_DEBOUNCE_MAX_MS } from "./constants";
import { CONTENTEDITABLE_SELECTOR, isComposing, TEXT_FIELD_SELECTOR } from "./roving";
import { liveEditor } from "./panel-focus";
import { createTabExit } from "./tab-exit";
import {
  asElement,
  closestEditorWrap,
  composedElementFromEvent,
  enclosingModal,
  resolveBubbleTarget,
  type BubbleTarget,
} from "./menu-dom";
import { sectionOpensOnPress, warnUnreachableMenus } from "./editor-menus";
import { mergeOrSplit } from "./table-handles";
import { DEFAULT_MESSAGES, type EditorMessages } from "./messages.js";
import type { LabelsContext } from "./labels-context.js";

/**
 * The READONLY editor that owns the PAGE-CHROME Ctrl+F.
 *
 * Readonly binds on `document`, so two readonly editors on one page would both
 * answer a single Ctrl+F. The arbitration is one slot, and it is STICKY: the
 * first instance whose listener sees a chrome press keeps it, so the user's
 * muscle memory lands on the same editor every time. The teardown releases it
 * (`lastReadonlyEditor === editor`), and the claim test below refuses a DEAD
 * owner — a host that destroys the editor without running the module's
 * teardown would otherwise leave the slot occupied by an editor that can never
 * answer again, and every later editor on the page would be refused.
 *
 * Module scope is LOAD-BEARING, not a leak: the arbitration is a question
 * about the PAGE, and a per-instance slot would answer "every readonly editor
 * owns the chrome press" instead — which is the defect the slot exists to
 * prevent.
 */
let lastReadonlyEditor: Editor | null = null;
let editorOwnerUid = 0;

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
type EditorInstanceDeps = {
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

/** Image files in a paste/drop payload. Every image in the payload is queued
 * for sequential insert (one lock for the whole batch, so files in the same
 * paste don't trip the single-flight guard against each other). A concurrent
 * upload from another surface still reports via UPLOAD_IN_FLIGHT_MESSAGE.
 * Empty `file.type` is accepted (same contract as the picker in upload.ts:
 * some OS/browser combos report no MIME for legitimate images — the server
 * sniffs; the client check is UX-only). */
function imageFiles(list: FileList | null | undefined): File[] {
  return [...(list ?? [])].filter((f) => !f.type || f.type.toLowerCase().startsWith("image/"));
}

/** Mixed clipboard (images + text/html): uploading the images must not eat
 * the text. Returns true when the payload also carries text, so callers can
 * queue the upload yet let the default paste/drop insert the text.
 *
 * **Two failures, two answers, and neither of them is "no text".**
 *
 *  - The PARSER failed (`DOMParser` present but `parseFromString` threw): the
 *    regex branch answers instead, which is exactly why that branch exists —
 *    so the answer does not depend on the parser being PRESENT. The old code
 *    wrapped the whole body in one `try`, so a parser that threw skipped the
 *    fallback entirely and the answer became "no text".
 *  - The PAYLOAD could not be READ (`getData` threw): the answer is "has
 *    text", so `takeImagePayload` returns false and ProseMirror's default
 *    paste runs. The opposite answer is the one that LOSES DATA: a
 *    mixed image+text paste answered "no text" looks images-only, the
 *    default paste is suppressed, and the text the user pasted is dropped
 *    with no record outside a DEV breadcrumb.
 */
function hasTextPayload(data: DataTransfer | null | undefined): boolean {
  if (!data) return false;
  try {
    const plain = data.getData?.("text/plain") ?? "";
    if (plain && plain.trim()) return true;
    const html = data.getData?.("text/html") ?? "";
    if (!html || !html.trim()) return false;
    if (typeof DOMParser !== "undefined") {
      try {
        const body = new DOMParser().parseFromString(html, "text/html").body;
        // ONE read on the root. `textContent` is TRANSITIVE — the aggregate of
        // the whole subtree — so a per-node descent could only ever re-derive
        // the answer the first read already had, and a depth cap defends the
        // wrong axis: the cheap way to make this payload expensive is BREADTH
        // (N shallow reps, N reads), not depth. `mount-editor.dom.test.ts` pins the
        // read count at 1.
        return Boolean(body.textContent?.trim());
      } catch (error) {
        // NAMED cause: the parser is present but unusable (an older webview,
        // a polyfill that throws). RECOVERABLE — the regex branch below
        // answers without the parser, which is the whole reason it exists.
        if (DEV) {
          console.warn("Editor: could not parse the pasted HTML; falling back.", error);
        }
      }
    }
    return /\S/.test(html.replace(/<img\b[^>]*>/gi, "").replace(/<[^>]+>/g, ""));
  } catch (error) {
    // NAMED cause: the clipboard refused to hand over its payload. The answer
    // is "has text" — the safe direction, because the consequence of the other
    // one is silent data loss.
    if (DEV) {
      console.warn("Editor: could not read the pasted payload.", error);
    }
    return true;
  }
}

/** Hand a paste/drop payload's images to the host, once, and answer tiptap's
 * "did I handle this" question.
 *
 * The clipboard contract for BOTH `handlePaste` and `handleDrop`, which are
 * otherwise ten-line twins differing only in which `DataTransfer` property they
 * read and whether a within-document move short-circuits. Two hand-copies of
 * the mixed-payload rule meant a fix to one side would be silent data loss in
 * one direction only.
 *
 * Returns true when this call consumed the event (images only), false when the
 * default paste/drop should run — no images, or a mixed payload. */
function takeImagePayload(
  data: DataTransfer | null | undefined,
  deps: EditorInstanceDeps,
  at?: number,
): boolean {
  const images = imageFiles(data?.files);
  if (!images[0]) return false;
  const text = hasTextPayload(data);
  // Office's bitmap is a picture of the text being pasted, not a second thing.
  if (text && isOffice(data)) return false;
  // The WHOLE batch, at once: one upload lock for the batch is the point.
  // `callHostCallback`, like every other host callback in this file: this is
  // third-party code by definition, and a host handler written `async` would
  // have its rejection escape as an unhandled rejection. `onchange` and
  // `oncontenterror` are both guarded; this one was the odd member out.
  const skipped = (data?.files.length ?? 0) - images.length;
  callHostCallback("image-files handler", () => deps.onImageFiles(images, at, skipped));
  return !text;
}

function isOffice(data: DataTransfer | null | undefined): boolean {
  try {
    return isOfficeHtml(data?.getData?.("text/html") ?? "");
  } catch {
    // Named cause: an unreadable clipboard, which `hasTextPayload` has already reported.
    return false;
  }
}

/** Say so when a paste is about to leave images behind. */
function reportRefusedImages(data: DataTransfer | null, deps: EditorInstanceDeps): void {
  if (!data) return;
  // Image files on the clipboard are the images and upload, Office's bitmap aside.
  if (imageFiles(data.files).length && !(isOffice(data) && hasTextPayload(data))) return;
  const count = countRefusedImages(cleanPastedHtml(data.getData?.("text/html") ?? ""));
  if (count) deps.showImageStatus((deps.messages ?? DEFAULT_MESSAGES).imagesDropped(count));
}

/** Surface a corrupt-content message to the host callback, else a breadcrumb. */
function reportContentError(message: string, onError?: (message: string) => void): void {
  callHostCallback("content-error handler", () => {
    if (onError) onError(message);
    else console.warn(`Editor: ${message}`);
  });
}

function currentChangeHandler(
  deps: EditorInstanceDeps,
): ((handle: EditorHandle) => void) | undefined {
  return deps.getOnChange?.();
}

/**
 * The host's quiet period, clamped to something a timer can honour.
 *
 * `0` is the answer for "no debounce" AND for every unusable input (`NaN`,
 * `Infinity`, a negative), because the fallback has to be the behaviour that
 * already existed rather than a longer silence nobody asked for.
 */
function updateDebounceMs(deps: EditorInstanceDeps): number {
  const raw = deps.getChangeDebounceMs?.() ?? 0;
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(Math.floor(raw), UPDATE_DEBOUNCE_MAX_MS);
}

function currentContentErrorHandler(
  deps: EditorInstanceDeps,
): ((message: string) => void) | undefined {
  return deps.getOnContentError?.();
}

/**
 * The link/image bubble a PRESS should open, or null when there is none.
 *
 * One resolver for the three press paths (`pointerup` on touch, `handleClick`,
 * and the ContextMenu key) plus the selection fallback. It reads the COMPOSED
 * target, not `event.target`: inside a shadow root the raw target is
 * retargeted to the shadow HOST, so `closest(...)` never matched and the whole
 * tiptap click path is inert in that topology.
 *
 * `scoped` says whether to require the target to sit inside this editor's
 * container. It must be set for a listener bound to `document`/`window` (the
 * ContextMenu key in readonly), whose target can be anywhere on the page; it
 * is redundant for the two tiptap `editorProps` handlers, which only ever fire
 * for events inside the view.
 *
 * `requirePressSection` is the config gate, and it is deliberately OFF for the
 * keyboard path: a section a host restricted to `hover`/`click` is still
 * reachable via the ContextMenu key, and a bubble reachable only by hovering
 * would leave a keyboard user with no route to it at all.
 */
function pressBubbleTarget(
  event: Event,
  deps: EditorInstanceDeps,
  opts: { scoped: boolean; requirePressSection: boolean },
  /** The config the caller ALREADY read, when it read one.
   *
   * Optional because two of the three press paths have no config in hand; the
   * ContextMenu key does, because it has to check `menus.enabled` itself before
   * it is willing to swallow the browser's own menu with `preventDefault()`.
   *
   * It exists because the hazard is not a race but a DISAGREEMENT: the natural
   * Svelte implementation of a computed config — `getMenus: () => menus` over a
   * `$derived` — is exactly the case where two reads would differ. A seam its
   * own callers re-read is not a seam.
   */
  menusConfig?: EditorMenusConfig,
): BubbleTarget | null {
  // `enabled` belongs here rather than at each caller: all three press paths
  // want it. ONE read when the caller has none, and the two decisions both read
  // THAT.
  const menus = menusConfig ?? deps.getMenus();
  if (!menus.enabled) return null;
  const target = resolveBubbleTarget(
    composedElementFromEvent(event),
    opts.scoped ? deps.containerEl : null,
  );
  if (!target) return null;
  if (opts.requirePressSection && !sectionOpensOnPress(menus[target.type])) return null;
  return target;
}

/** A tiptap `editorProps` press: already scoped to the view by tiptap, so only
 * the pointer config decides whether it opens. */
const PRESS_IN_VIEW = { scoped: false, requirePressSection: true } as const;

/** The ContextMenu key: bound to `document`, so its target can be anywhere on
 * the page, and the pointer config must not close off the keyboard route. */
const PRESS_ANYWHERE = { scoped: true, requirePressSection: false } as const;

type EditorMode = "edit" | "readonly" | "disabled";

function editorMode(deps: EditorInstanceDeps): EditorMode {
  if (deps.getDisabled()) return "disabled";
  return deps.getReadonly() ? "readonly" : "edit";
}

/** Every attribute of the surface the module decides. `locked` is a refused document. */
function surfaceAttributes(deps: EditorInstanceDeps, locked: boolean): Record<string, string> {
  const surface = deps.getSurface();
  const { id, ariaLabel, ariaLabelledby, ariaDescribedby, ariaInvalid, required } = surface;
  const mode = editorMode(deps);
  const attributes: Record<string, string> = {
    "aria-multiline": "true",
    // `||` for the label, not `??`. Per the accessible-name computation an
    // EMPTY `aria-label` contributes nothing AND suppresses the name the
    // content would otherwise supply, so a host that passes `aria-label=""`
    // got a surface with no accessible name at all. The `aria-labelledby` arm
    // collapses "absent" to the same literal, so the empty string takes the
    // same route.
    "aria-label":
      ariaLabelledby || !ariaLabel ? (deps.messages ?? DEFAULT_MESSAGES).editorLabel : ariaLabel,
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

/** The paste/drop/click contract and the content wiring, extracted from
 * `wireEditorInstance` so the constructor call reads as one line and the
 * editorProps behavior is visible (and testable via editorStub.opts) on its
 * own. Only the fields the module sets are typed; the rest keep tiptap's
 * defaults. */
function buildEditorOptions(
  deps: EditorInstanceDeps,
  extensions: EditorOptions["extensions"],
  updates: ReturnType<typeof createUpdateDelivery>,
  stored: ReturnType<typeof createStoredDocument>,
  handle: EditorHandle,
): Partial<EditorOptions> {
  const { initialValue, containerEl } = deps;
  const viewing = () => editorMode(deps) !== "edit";
  const bubble = deps.bubble;
  // The element the bubble has CLAIMED: the press that opened it, whose
  // `click` must not also activate the link.
  //
  // **The claim is consumed by the CLICK, not by the mouseup.** Two facts
  // force that, and the first one is the reason the guard used to be dead:
  //
  //  1. ProseMirror delivers the `handleClick` prop from its MOUSEUP
  //     handler — `MouseDown.up()` → `handleSingleClick` →
  //     `view.someProp('handleClick', …)` — and there is NO `click`
  //     listener anywhere in prosemirror-view. So a `preventDefault()`
  //     inside `handleClick` lands on the MOUSEUP, and the mouseup's
  //     default action is not link activation. The navigation is the
  //     CLICK's default action, and only a `preventDefault()` on the click
  //     cancels it — so the guard belongs in the `click` DOM handler below.
  //  2. A keyboard activation dispatches a `click` with NO mouseup at all,
  //     so the `handleClick` prop never sees one. The `detail === 0` test
  //     that was in it could therefore never be true, and the arm it
  //     guarded was unreachable.
  //
  // **The slot is cleared by a NEW GESTURE, never by a timer.** A microtask
  // reset is not "soon enough": HTML performs a microtask checkpoint whenever
  // the JS stack empties after a listener callback returns, and the
  // compatibility `click` is a SEPARATE dispatch, so the reset always ran
  // BEFORE the click and the guard was dead in every browser. A
  // `pointerdown` is the one signal that is (a) guaranteed to precede the
  // click it invalidates and (b) independent of whether the browser puts the
  // two dispatches in one task or two, which is not specified.
  let claimedEl: HTMLElement | null = null;
  const tabExit = createTabExit(deps.onTabStuck);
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
      handleDOMEvents: {
        // Before every keymap, and without preventing Tab: see `tab-exit.ts`.
        keydown: (view: EditorView, event: KeyboardEvent) => tabExit.keydown(view, event),
        blur: () => {
          tabExit.reset();
          return false;
        },
        pointerdown: () => {
          tabExit.reset();
          // A new gesture invalidates the previous press's claim (see
          // the `claimedEl` declaration). This is also the ONLY thing
          // that clears a claim whose click never arrived, so it
          // doubles as the teardown for the pointercancel /
          // element-removed cases a timer would otherwise have
          // covered.
          claimedEl = null;
          return false;
        },
        pointerup: (_view: unknown, event: Event) => {
          if (viewing() || (event as PointerEvent).pointerType !== "touch") return false;
          const target = pressBubbleTarget(event, deps, PRESS_IN_VIEW);
          if (!target) return false;
          // Best-effort only — the click guard below is what actually
          // stops the navigation.
          event.preventDefault();
          claimedEl = target.el;
          bubble.openContextMenu(target.type, target.el);
          return true;
        },
        click: (_view: unknown, event: MouseEvent) => {
          // Disabled: the surface is not editable, so a link would be followed.
          if (deps.getDisabled()) {
            event.preventDefault();
            return true;
          }
          // The CLICK is the event whose default action is the link
          // navigation, so this is where the guard belongs — the
          // `handleClick` prop cannot do it, because ProseMirror
          // delivers that from its MOUSEUP handler (see the
          // `claimedEl` declaration).
          //
          // Two ways in:
          //
          //  - a pointer click whose press the bubble CLAIMED (the
          //    touch path above, or the mouseup below): swallow it, or
          //    the link is followed and the bubble — with whatever
          //    the user had typed into it — is discarded.
          //  - a KEYBOARD activation (`detail === 0`), which
          //    dispatches a click with no mouseup: the `handleClick`
          //    prop never sees it. In READONLY the bubble is the only
          //    link affordance, and a keyboard activation used to
          //    navigate away instead of opening it.
          const target = pressBubbleTarget(event, deps, PRESS_IN_VIEW);
          if (!target) return false;
          const claimed = claimedEl;
          const keyboard = event.detail === 0;
          if (claimed) {
            // Only the claimed element's click is ours: a click
            // elsewhere in the same frame must dispatch normally.
            if (target.el !== claimed) return false;
          } else if (keyboard) {
            // No claim and a keyboard activation: only READONLY
            // opens a bubble here. In EDIT the click is left
            // exactly as it was — the editor owns the document, and
            // swallowing it would change behaviour this fix is not
            // about.
            if (!deps.getReadonly()) return false;
          } else {
            // A pointer click nothing claimed: the browser's.
            return false;
          }
          if (!claimed) bubble.openContextMenu(target.type, target.el);
          claimedEl = null;
          event.preventDefault();
          return true;
        },
      },
      handleClick: (_view: unknown, _pos: unknown, event: MouseEvent) => {
        // Delivered from ProseMirror's MOUSEUP handler (see the
        // `claimedEl` declaration), so this is a POINTER press: a
        // keyboard activation dispatches a `click` with no mouseup,
        // and the `click` DOM handler above is where that case lives.
        //
        // The claim the touch path left: this press is the one the tap
        // claimed, so the bubble is ALREADY open and the pending click
        // is the `click` handler's to swallow.
        if (claimedEl) {
          const guarded = claimedEl;
          if (pressBubbleTarget(event, deps, PRESS_IN_VIEW)?.el !== guarded) return false;
          return true;
        }
        // In EDIT mode a mouse press does not open the bubble: there the
        // bubble is a hover/touch affordance and the press belongs to
        // the caret.
        if (!deps.getReadonly()) return false;
        const target = pressBubbleTarget(event, deps, PRESS_IN_VIEW);
        if (!target) return false;
        // The claim outlives this handler on purpose: the navigation
        // is the CLICK's default action, so the guard is the click
        // handler's, and it needs to know which element was claimed.
        claimedEl = target.el;
        bubble.openContextMenu(target.type, target.el);
        return true;
      },
      transformPastedHTML: cleanPastedHtml,
      transformPasted: repairPastedSlice,
      handlePaste: (_view: unknown, event: ClipboardEvent) => {
        if (viewing()) return false;
        reportRefusedImages(event.clipboardData, deps);
        const taken = takeImagePayload(event.clipboardData, deps);
        if (!taken) deps.markdownOffer?.paste(event.clipboardData);
        return taken;
      },
      handleDrop: (view: unknown, event: DragEvent, _slice: unknown, moved: boolean) => {
        // `moved`: tiptap reports a drag WITHIN the document as a drop
        // too, and re-uploading the moved slice's files would be wrong.
        if (viewing() || moved) return false;
        const data = event.dataTransfer;
        // Consumed, or the browser opens the file and leaves the page.
        if (data?.files.length && !imageFiles(data.files).length && !hasTextPayload(data)) {
          deps.showImageStatus((deps.messages ?? DEFAULT_MESSAGES).notAnImage);
          return true;
        }
        const point = { left: event.clientX, top: event.clientY };
        const at = (view as Partial<EditorView> | undefined)?.posAtCoords?.(point)?.pos;
        return takeImagePayload(data, deps, at);
      },
    },
    onUpdate: ({ editor: ed }: { editor: Editor }) => {
      reseatCaret(ed);
      // Coalesced to one frame: a handler that serializes walks the WHOLE
      // document, and a burst of transactions (an IME composition, a
      // multi-step command) would pay that walk per step while only the
      // LAST state is observable to the host.
      //
      // Read live, when the callback runs: the host may attach or detach
      // the handler between the transaction and the delivery, and the
      // contract is that presence is not snapshotted at mount.
      const deliver = () => {
        const fn = currentChangeHandler(deps);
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

/**
 * The bubble target under the caret, or `null` when there is none to read.
 *
 * Named cause, DEV-only breadcrumb: `domAtPos` throws on a detached or
 * destroyed VIEW, and `resolveBubbleTarget` reads `containerEl` off a DOM that
 * may have gone with it. Both are recoverable-by-design — the caller falls
 * through to `bubble.refreshContextMenu()`, which is the correct answer for a
 * text bubble.
 *
 * It still earns a log, because the caller has ALREADY eaten the native menu by
 * the time this returns null (`e.preventDefault()` on the ContextMenu key runs
 * page-wide before the target is resolved). So the recovery is not free: the
 * user gets no browser menu at all, and the only trace is a null return in a
 * function whose other null answer — "the caret is on ordinary text" — is
 * entirely normal.
 */
function contextTargetAtSelection(
  ed: Editor,
  containerEl: HTMLDivElement | undefined,
): BubbleTarget | null {
  try {
    // A selected image is a node selection, and `domAtPos` answers with its parent.
    const { from, node: selected } = ed.state.selection as { from: number; node?: ProseNode };
    const node =
      selected?.type.name === "image"
        ? (ed.view.nodeDOM(from) as Node)
        : ed.view.domAtPos(from).node;
    // `asElement`, not `instanceof Element` — see `menu-dom.ts`'s note on
    // realms. In a cross-document editor the test was false for an
    // ordinary image node, so the fallback resolved the context target to
    // the PARAGRAPH and the ContextMenu key over an image opened nothing.
    const element = asElement(node) ?? node.parentElement;
    return resolveBubbleTarget(element, containerEl);
  } catch (error) {
    if (DEV) {
      console.warn("Editor: could not resolve a context target at the caret.", error);
    }
    return null;
  }
}

/** `Alt+Shift+T`. macOS Option types a symbol in `key`, so there `code` answers. */
function isTableKey(e: KeyboardEvent): boolean {
  if (typeof e.key !== "string") return false;
  return (
    e.key.toLowerCase() === "t" || (e.code === "KeyT" && !e.ctrlKey && !/^[a-z]$/i.test(e.key))
  );
}

/**
 * Whether the press landed in a text field. The three modifier-combo
 * branches below (Ctrl+K, Alt+Shift+T, Ctrl+F) plus the ContextMenu key
 * and the portal keydown bridge all need this half of the typing guard.
 * It tests the composed target, not `e.target` — this listener is
 * bound to the wrapper in edit mode but to `document` in readonly, and for
 * the latter the target is retargeted to the shadow HOST inside a shadow
 * root, so `e.target.closest(...)` never matches.
 *
 * ONE local, and all five sites below call it rather than re-deriving the
 * two lines. A seam its own callers duplicate is not a seam.
 *
 * It takes the RESOLVED TARGET rather than the event: three of the five call
 * sites already had the composed element in hand, and each was re-walking
 * `composedElementFromEvent` — a `composedPath()` walk — to ask this
 * question a second time.
 */
function inTextField(target: Element | null | undefined): boolean {
  return Boolean(target?.closest?.(TEXT_FIELD_SELECTOR));
}

/**
 * Whether this Escape is aimed at a floating surface that owns its OWN Escape.
 *
 * The surfaces — the panel slot, the selection bubble, and the forms inside
 * them — each close themselves and reclaim focus, and the editor's Escape arm
 * must not double-close them: Escape in the bubble's link form is meant to
 * dismiss the FORM, not to tear the whole bubble down.
 *
 * **`e.defaultPrevented` cannot answer that question, and the reason is the
 * framework's DELEGATION.** Svelte 5 delegates `keydown` — it is in the
 * framework's `DELEGATED_EVENTS` alongside `focusin`/`focusout`/`pointerdown`
 * — so every `onkeydown` in this module is dispatched from ONE root listener
 * on the app's mount target, which is ABOVE `.tiptap-wrap`, the element this
 * module's own listener is bound to. Native propagation runs
 * `input → … → .tiptap-wrap → app root`, so THIS listener runs FIRST, and
 * `defaultPrevented` is still `false` when the Escape arm reads it: the
 * surfaces' `preventDefault()` has not happened yet, and by the time it does
 * the editor has already closed them.
 *
 * The module had already recorded this shape for `pointerdown`
 * (`BubbleShell.svelte`'s `pointer` prop) without carrying it to `keydown`.
 *
 * So the ownership question is answered from the DOM instead: is the key aimed
 * at a surface that owns its own Escape? The surfaces are the panel's element
 * and the bubble's element, and both are DOM DESCENDANTS of `.tiptap-wrap` —
 * `position: fixed` moves a box, not a node — so `contains` is the answer.
 */
function escapeOwnedByFloatingSurface(
  e: KeyboardEvent,
  surfaces: readonly (HTMLElement | null | undefined)[],
): boolean {
  const t = composedElementFromEvent(e);
  if (!t) return false;
  return surfaces.some((el) => el?.contains(t));
}

/**
 * "Is this the Cmd/Ctrl chord for `key`, with no other modifier down?"
 *
 * One function for the modifier half of all three bindings, because the POLICY
 * is worth stating once in a form that reads at a glance: a binding with
 * `shiftKey` or `altKey` is a DIFFERENT shortcut and must be registered as one
 * (Ctrl+Shift+F and Ctrl+Alt+F belong to other commands; `Ctrl+Alt+T` is a
 * host convention on some systems).
 *
 * Both accepted modifiers are correct and neither is canonical: macOS binds
 * Cmd, everything else Ctrl, and browsers deliver whichever the platform uses.
 * `key` is compared case-insensitively because the arming layout puts Shift on
 * the physical key, so an uppercase `e.key` is a Shift+K — already excluded by
 * the modifier test, but the lowercase form is what makes the comparison
 * robust to a webview that reports it uppercased.
 */
function isModCombo(e: KeyboardEvent, key: string): boolean {
  return (
    (e.metaKey || e.ctrlKey) &&
    !e.shiftKey &&
    !e.altKey &&
    // `e.key` is typed non-optional, but this is a RAW DOM listener and a
    // synthetic event (or a non-browser host) can carry `key: undefined`.
    // `toLowerCase()` on that is a `TypeError` thrown inside the
    // listener, which escapes to `window.onerror` with no report — so the
    // guard reads the string rather than trusting the type.
    typeof e.key === "string" &&
    e.key.toLowerCase() === key
  );
}

/**
 * What the keydown handler needs, NAMED.
 *
 * The handler used to be a closure inside `wireEditorInstance`, so its
 * dependencies were whatever that function happened to have in scope — and it
 * was 145 lines of five bindings, two scoping regimes (document vs wrapper)
 * and the readonly arbitration, all reading each other's locals. Naming the
 * set makes it legible, and the handler a MODULE-LEVEL function rather than
 * the interior of a 500-line closure.
 */
type EditorKeydownCtx = {
  deps: EditorInstanceDeps;
  editor: Editor;
  bubble: ContextMenuState;
  panel: PanelState;
  readonly: boolean;
  containerEl: HTMLDivElement | undefined;
  wrapEl: HTMLDivElement | undefined;
  /**
   * Open the find bar. Anchored to the toolbar trigger in edit mode and to
   * the wrapper in readonly, which has no trigger — and a closure rather
   * than a flag, because the anchor is a READ of live state.
   */
  openFindBar: () => void;
};

function createEditorKeydown(ctx: EditorKeydownCtx): (e: KeyboardEvent) => void {
  return (e: KeyboardEvent) => {
    // An IME owns every keystroke while it is composing, including the ones
    // below that call `preventDefault()`. This listener is on `document` (in
    // readonly) or the wrapper, NOT on the ProseMirror view, so the
    // `inOrNearComposition` early return upstream does not apply — and
    // `inTextField()` is no substitute, because the editor's own
    // `contenteditable` is deliberately exempt from it.
    if (isComposing(e)) return;
    // `e.shiftKey` on the `F10` half, because `Shift+F10` is the
    // Windows/Linux convention for this menu and is what a keyboard user on
    // those platforms actually presses. The dedicated `ContextMenu` key
    // covers macOS and the numeric keypad's contextual-menu key on Windows,
    // which is a different key with a different `key` value.
    const contextKey =
      e.key === "ContextMenu" || (e.key === "F10" && (e.shiftKey || e.location === 3));
    if (contextKey) {
      // The offer is what is new at the caret, so this key goes to it first.
      if (ctx.deps.markdownOffer?.focus()) {
        e.preventDefault();
        return;
      }
      // ONE read, and the decision made against THAT. `getMenus` is a live
      // swappable getter (`types.ts` documents the swap as taking effect
      // without a remount), and `pressBubbleTarget` reads it again for its
      // own `enabled` gate — so the decision here and the gate there must be
      // made against the same config. `pressBubbleTarget`'s docstring names
      // this exact split as the hazard it exists to prevent.
      const menus = ctx.deps.getMenus();
      if (!menus.enabled) return;
      const target = composedElementFromEvent(e);
      if (inTextField(target)) return;
      // **In readonly this listener is on `document`, so the key can come
      // from anywhere on the page**, and the two guards above only cover
      // text fields and a FOREIGN contenteditable. A press on a plain
      // button, a header link or any page chrome passed both, and then
      // `pressBubbleTarget`'s container scoping correctly returned null —
      // so the `?? contextTargetAtSelection(editor)` fallback read the
      // editor's ABANDONED caret and opened its bubble in the middle of
      // the document, while `preventDefault()` below ate the native
      // context menu page-wide. Chrome is only chrome when it is not ours;
      // in edit mode the listener is the wrapper, so everything that
      // reaches here IS ours and this is the inert no-op it looks like.
      if (ctx.readonly && target && !ctx.containerEl?.contains(target)) return;
      const editable = target?.closest?.(CONTENTEDITABLE_SELECTOR);
      if (editable && !ctx.containerEl?.contains(editable)) return;
      // No press-section gate here — see `pressBubbleTarget`: the keyboard
      // route to a bubble must not be closed off by the pointer config.
      const contextTarget =
        pressBubbleTarget(e, ctx.deps, PRESS_ANYWHERE, menus) ??
        contextTargetAtSelection(ctx.editor, ctx.containerEl);
      const inTable =
        !contextTarget && typeof ctx.editor.isActive === "function" && ctx.editor.isActive("table");
      const tableMenu = inTable && ctx.bubble.openTableMenu();
      if (inTable && !tableMenu && ctx.editor.state.selection.empty) return;
      e.preventDefault();
      if (contextTarget) ctx.bubble.openContextMenu(contextTarget.type, contextTarget.el);
      else if (!tableMenu) ctx.bubble.refreshContextMenu();
      // Fire-and-forget: the focus lands after a `tick`, so a rejection here
      // can only come from a torn-down tick or a host callback inside
      // `focusContextMenu`. The bubble's own guards already bail in those
      // cases, and there is no status row to put a focus failure into — the
      // cost of logging would be a console line on every teardown race.
      fireAndForget(ctx.bubble.focusContextMenu());
      return;
    }
    if (!ctx.readonly && ctx.editor.isEditable !== false && isModCombo(e, "k")) {
      if (inTextField(composedElementFromEvent(e))) return;
      e.preventDefault();
      ctx.panel.openMenuForced("link", ctx.panel.getTrigger("link"));
      return;
    }
    // `Mod+Shift+M` — merge the selected cells or split the caret's merged cell.
    // A raw-DOM arm: `extensions.ts` cannot statically reach `table-handles`.
    // See docs/details/editor-tables.md §Merge and split.
    if (
      !ctx.readonly &&
      (e.metaKey || e.ctrlKey) &&
      e.shiftKey &&
      !e.altKey &&
      typeof e.key === "string" &&
      e.key.toLowerCase() === "m"
    ) {
      // Same typing guard as Ctrl+K above: the wrapper contains the find bar
      // and the link form.
      if (inTextField(composedElementFromEvent(e))) return;
      try {
        // Only a dispatch that did something owns the key: outside a table, or
        // in an unmerged cell, the press falls through to the browser (and to
        // the host page's own binding).
        if (mergeOrSplit(ctx.editor)) e.preventDefault();
      } catch (error) {
        // NAMED cause: a teardown between the keydown and this dispatch leaves
        // `isActive` on a destroyed instance. RECOVERABLE: the shortcut is a
        // no-op then, and there is no status row to report it through.
        if (DEV) console.warn("Editor: merge/split shortcut threw.", error);
      }
      return;
    }
    if (
      !ctx.readonly &&
      ctx.editor.isEditable !== false &&
      e.altKey &&
      e.shiftKey &&
      isTableKey(e)
    ) {
      // Same guard as Ctrl+K above. In edit mode this listener is bound to
      // the wrapper, which CONTAINS the find bar and the link form, so
      // without it `Alt+Shift+T` typed into the find input opened the table
      // bubble mid-query. (The editor's own document is intentionally NOT
      // exempt here — unlike Ctrl+F, this branch has no document-side
      // handling to defer to.)
      if (inTextField(composedElementFromEvent(e))) return;
      if (ctx.bubble.openTableMenu()) {
        e.preventDefault();
        // Same fire-and-forget contract as the ContextMenu-key branch
        // above, and for the same reason: a focus failure has no status
        // row, and the bubble's guards already handle the torn-down case.
        fireAndForget(ctx.bubble.focusContextMenu());
        return;
      }
      // Nothing to merge or split: go to the handle that opens the row actions.
      if (ctx.deps.focusTableHandle?.()) {
        e.preventDefault();
        return;
      }
    }
    if (e.key === "Escape") {
      // Owned by floating surfaces first: a prevented press is already spent. Not in the
      // text, where ProseMirror prevents every Escape; the slash popup, the one surface
      // that answers from there, stops propagation instead.
      const inText = composedElementFromEvent(e)?.closest?.(CONTENTEDITABLE_SELECTOR);
      if (e.defaultPrevented && !inText) return;
      // …and the `defaultPrevented` check alone cannot SEE them, because
      // Svelte 5 delegates `keydown` and dispatches the surfaces' handlers
      // from the app root — ABOVE this listener — so they run after it and
      // `defaultPrevented` is still false here. The ownership question is
      // therefore answered from the DOM: is the key aimed at a surface that
      // owns its own Escape? See `escapeOwnedByFloatingSurface`.
      if (escapeOwnedByFloatingSurface(e, [ctx.panel.openPanelEl, ctx.bubble.contextMenuEl])) {
        return;
      }
      const offer = ctx.deps.markdownOffer;
      if (offer?.current) {
        e.preventDefault();
        claimEscape(e);
        if (offer.contains(composedElementFromEvent(e))) offer.dismissAndRefocus();
        else offer.dismiss();
        return;
      }
      // Scoped in readonly, because THIS listener is on `document` there
      // (the `keydownTarget` arm below) and so the key can arrive from
      // anywhere on the page. The ContextMenu branch guards with the same
      // `!containerEl?.contains(target)` test, and Ctrl+F with its own
      // two-arbitration block; Escape had neither, so a knowledge-base
      // page's own `<dialog>`, filter input or header link had its Escape
      // silently tear down this editor's find bar, link bubble and panel
      // slot. In EDIT mode the listener is the wrapper, so everything that
      // reaches here IS ours and this is the inert no-op it looks like.
      if (ctx.readonly) {
        const t = composedElementFromEvent(e);
        if (t && !ctx.containerEl?.contains(t)) return;
      }
      // bubble.close() (not a raw null): palettes and the shared link form
      // are subordinates that must die with the bubble.
      // Consumed only when there is something to close, so an idle Escape still
      // reaches the host (a Dialog around the editor).
      if (ctx.panel.openMenu || ctx.bubble.contextMenu) {
        e.preventDefault();
        claimEscape(e);
      }
      ctx.bubble.close();
      ctx.panel.closeMenu();
    }
    // Plain Ctrl/Cmd+F only: Ctrl+Shift+F / Ctrl+Alt+F belong to other
    // commands (IDE-style project search, locale input) and must keep
    // their native behavior.
    if (isModCombo(e, "f")) {
      // Never hijack browser find from another input: form fields and
      // foreign contenteditables keep their native find. The editor's own
      // document is exempt — it is contenteditable too, and matching it
      // here made Ctrl+F unreachable with the caret in the text. That
      // exemption is why the second check below exists rather than a call
      // to `isTypingTarget`; the selector lists themselves are shared with
      // it (see roving.ts) so the FLAVORS cannot drift.
      const t = composedElementFromEvent(e);
      if (inTextField(t)) return;
      const foreignEditable = t?.closest?.(CONTENTEDITABLE_SELECTOR) as HTMLElement | null;
      if (foreignEditable && !ctx.containerEl?.contains(foreignEditable)) return;
      const modal = enclosingModal(t);
      if (modal && ctx.containerEl && !modal.contains(ctx.containerEl)) return;
      // Readonly binds on `document` (shortcuts must work wherever focus
      // sits), so two readonly editors on one page would both answer a
      // single Ctrl+F. A press inside another editor's wrap belongs to
      // that instance — ignore it here (body/chrome focus still opens
      // this editor's bar; the other instance ignores us symmetrically).
      //
      // NO `try` around this, which the module's rule about swallowed catches
      // earns twice over. `closestEditorWrap` has its own internal catch and
      // cannot throw, and its body did the OPPOSITE of the two guarded lines
      // above it: those only claim ownership for a chrome press
      // (`!otherWrap`), while the catch claimed it unconditionally, so the one
      // input that could not happen was also the one that would have let two
      // editors both own the key.
      if (ctx.readonly) {
        const otherWrap = closestEditorWrap(t);
        // `otherWrap !== ctx.wrapEl`, NOT `otherWrap && ctx.wrapEl &&
        // otherWrap !== ctx.wrapEl`. The `ctx.wrapEl &&` conjunct made the
        // whole check conditional on the host supplying a wrapper: a host
        // that wires the instance through `internals` with no `.tiptap-wrap`
        // of its own has `wrapEl === undefined`, so the guard read as
        // false and BOTH readonly editors opened their find bar — the
        // exact defect the slot above exists to prevent.
        //
        // The bare comparison is right for a host with no wrap either: a
        // press inside SOME `.tiptap-wrap` when this instance owns none
        // belongs to another editor, and this one must ignore it.
        if (otherWrap && otherWrap !== ctx.wrapEl) return;
        // A chrome press. The slot decides, and a DEAD owner is not an
        // owner — the claim test refuses it rather than refusing this
        // editor forever.
        if (!otherWrap) {
          const owner = liveEditor(lastReadonlyEditor);
          if (owner && owner !== ctx.editor) return;
          lastReadonlyEditor = ctx.editor;
        }
      }
      e.preventDefault();
      ctx.openFindBar();
    }
  };
}

export async function wireEditorInstance(deps: EditorInstanceDeps): Promise<EditorInstance | null> {
  // Local alias `bubble` avoids colliding with the dispatch-target `ctx`
  // vocabulary in actions.ts.
  const { containerEl, wrapEl, panel, toolbar, find } = deps;
  const bubble = deps.bubble;
  // DEV-only, once per wire: report a section whose own `event` can never open it
  // (known ids that became unreachable). HERE rather than in a resolver, because
  // the fault is precisely that nothing ever resolves that section — every other
  // config warning the module makes is inside a resolver and cannot see this one.
  // See `warnUnreachableMenus` for the reading of `menus.enabled`.
  warnUnreachableMenus(deps.getMenus());

  // Fail fast: no container means no editor — skip the ~200KB chunk load.
  if (!deps.isAlive() || !containerEl) return null;

  const [{ Editor, Extension }, { createClientExtensions }, { createSearchRegex }, history, state] =
    await Promise.all([
      import("@tiptap/core"),
      import("./extensions"),
      // The extension's OWN regex compiler — the find bar's gate. It is a
      // dynamic import for the same reason the other two are: a static
      // `@tiptap/*` value import would put the graph in the eager host
      // barrel. The chunk is the SAME one `extensions.ts` loads, so this
      // costs no bytes.
      import("@tiptap/extension-find-and-replace"),
      // Already in the graph with the undo extension; Convert needs `closeHistory`.
      import("@tiptap/pm/history"),
      import("@tiptap/pm/state"),
    ]);

  // The find bar's regex gate is the engine that will COMPILE the pattern,
  // not the platform's: regex-mode terms are compiled with RE2JS, and an
  // unsupported pattern there produces an empty result set rather than an
  // error. A local `new RegExp(term)` check answered a different question,
  // in both directions. See `find-regex.ts`.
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
    onSlashCommandFailed: () => panel.announce((deps.messages ?? DEFAULT_MESSAGES).actionFailed),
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
      reportContentError(message, currentContentErrorHandler(deps));
    },
    onLockChange: (locked) => {
      applySurface();
      redrawNodeViews();
      if (locked) {
        panel.closeMenu();
        bubble.close();
      }
      deps.onLockChange?.(locked);
    },
  });
  /** Writes only: reads stay open, so a host can still save from its `onDestroy`. */
  const alive = () => !tornDown && deps.isAlive() && liveEditor(editor) !== null;
  let tornDown = false;
  // True inside `setValue`: its handlers run before the document is swapped, so an image
  // they asked for would land in the incoming one.
  let replacing = false;
  const handle: EditorHandle = {
    getValue: () => {
      if (stored.held !== null) return stored.held;
      return isBlankDocument(editor.state.doc) ? "" : JSON.stringify(editor.getJSON());
    },
    getMarkdown: () => editor.getMarkdown(),
    setValue: (json) => {
      if (!alive()) return;
      const outer = replacing;
      replacing = true;
      try {
        // Uploads end first: a host that holds its save during one hears `false` while the
        // outgoing document can still be read. `untrack`: a caller's effect must not subscribe.
        untrack(() => deps.onDocumentReplace?.());
        if (!alive()) return;
        // Then report the outgoing edit.
        untrack(updates.flush);
        if (!alive()) return;
        // Last before the load, so it also reaches a run the handlers above started.
        untrack(() => abortRuns(editor));
        if (!alive()) return;
        // All of it: loading runs host callbacks and reads props.
        untrack(() => {
          deps.markdownOffer?.dismiss();
          // These act on the old document, and would write its content into the new one.
          panel.closeIfMenu("link");
          bubble.dropDocument();
          stored.load(editor, json ?? "");
        });
      } finally {
        replacing = outer;
      }
    },
    insertImage: (file) => {
      const editable = alive() && editorMode(deps) === "edit" && stored.held === null;
      if (!editable || replacing || !deps.insertImage) return Promise.resolve(false);
      // `untrack`: a caller's effect must not subscribe to the upload state.
      return untrack(() => deps.insertImage!(file, editor));
    },
    isEmpty: () => stored.held === null && isBlankDocument(editor.state.doc),
    focus: () => {
      if (!alive() || deps.getDisabled()) return;
      // tiptap's command does not focus a surface that is not editable.
      if (editor.isEditable) editor.commands.focus();
      else editor.view.dom.focus();
    },
  };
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
    deps.onLockChange?.(true);
  }
  const editorOwnerId = `ed-editor-${++editorOwnerUid}`;
  const viewDom = editor.view.dom as HTMLElement | undefined;
  let ownerStamped = false;
  try {
    if (viewDom && typeof viewDom.setAttribute === "function") {
      viewDom.setAttribute(EDITOR_OWNER_ATTR, editorOwnerId);
      ownerStamped = true;
    }
  } catch (error) {
    // Best-effort — a host with a frozen or proxied `view.dom` loses the
    // stamp, not the editor. Which is why the READ below fails CLOSED:
    // `ownerStamped` is what makes "the attribute is absent" mean "not mine"
    // rather than "anyone's".
    if (DEV) {
      console.warn("Editor: could not stamp the editor owner attribute.", error);
    }
  }

  // Task checkboxes outside edit mode: tiptap renders native inputs that stay
  // keyboard-focusable when non-editable (Space toggles-then-reverts — a
  // confusing flash with no state change). Disable them instead: out of
  // tab order, announced dimmed, no flash. Content can arrive later via
  // programmatic setValue, so a childList observer covers replacements; edit
  // mode never installs it (`redrawNodeViews` hands it fresh, enabled boxes).
  // containerEl is defined here (the !containerEl early-return above guards it).
  let taskObserver: MutationObserver | null = null;
  const unwatchTaskBoxes = () => {
    taskObserver?.disconnect();
    taskObserver = null;
  };
  const watchTaskBoxes = () => {
    unwatchTaskBoxes();
    if (mode === "edit" || typeof MutationObserver === "undefined" || !containerEl) return;
    const mountRoot: HTMLDivElement = containerEl;
    const disableTaskBoxes = () => {
      try {
        for (const box of mountRoot.querySelectorAll(
          'ul[data-type="taskList"] input[type="checkbox"]',
        )) {
          (box as HTMLInputElement).disabled = true;
        }
      } catch {
        // Detached root — nothing to disable.
      }
    };
    disableTaskBoxes();
    taskObserver = new MutationObserver(disableTaskBoxes);
    taskObserver.observe(mountRoot, { childList: true, subtree: true });
  };
  watchTaskBoxes();

  // The component can unmount in the gap between construction and wiring:
  // a dead host must not keep a live editor (or fire onready into it).
  if (!deps.isAlive()) {
    // The checkbox observer was installed before this guard — release it
    // on the same path, or it outlives the abandoned editor.
    unwatchTaskBoxes();
    try {
      editor.destroy();
    } catch {
      // Best-effort teardown of an unmounted instance.
    }
    return null;
  }

  if (deps.pickImage) setSlashImageHandler(editor, deps.pickImage);
  const detachMarkdownOffer = deps.markdownOffer?.attach(editor, history.closeHistory);

  // One shared rAF for bubble + toolbar refreshes: selectionUpdate always
  // arrives on a transaction in tiptap, so separate deferreds would schedule
  // two frames (two coordsAtPos + mark-probe passes) per keystroke. Uses the
  // module's `createRafCoalescer` like every other per-frame site; hand-rolling
  // the same pending-flag + cancel pair here is what it exists to prevent. The
  // states' own `*Deferred` helpers stay for rewiring (see internals); the mount
  // path coalesces here so both reads land in the same frame.
  const refreshCoalescer = createRafCoalescer();
  function scheduleUiRefresh() {
    refreshCoalescer.schedule(() => {
      // FIRST, so a consumer that depends on it re-reads against the frame the
      // rest of this block is about to produce — see `caret-tick.svelte.ts`.
      bubble.bumpCaretTick();
      bubble.refreshContextMenu();
      if (!deps.getReadonly()) toolbar.refreshToolbar();
    });
  }
  editor.on("transaction", scheduleUiRefresh);
  editor.on("selectionUpdate", () => {
    // Clears the `outside` reason ONLY. A drag inside the editor is
    // released by `pointerup`, and a `selectionUpdate` mid-drag must not cancel
    // it — which a plain boolean setter could not have expressed.
    bubble.clearSelectionBlock("outside");
    scheduleUiRefresh();
  });
  // blur keeps the immediate read — it can fire without a transaction.
  editor.on("transaction", () => {
    if (!deps.getReadonly()) find.syncFindState();
  });
  editor.on("blur", ({ event }) => {
    if (deps.getReadonly()) return;
    // A focus move INSIDE the editable DOM is not the editor losing
    // focus. The code block's scroll container is `tabindex="0"` so a
    // keyboard user can scroll it, and Chrome focuses that <pre> on a
    // press inside the block before returning focus to the editable
    // root. Reading that intermediate blur as an outside press armed
    // the selection block for the rest of the drag; the next
    // `selectionUpdate` clears that reason, so the selection bubble
    // opened mid-drag instead of on release. Only a focus target
    // outside the editable DOM — or no target at all, which is how a
    // blur to the page arrives — ends the session.
    const next = asElement((event as FocusEvent).relatedTarget);
    if (next && editor.view.dom.contains(next)) return;
    // Nor is focus going into the bubble: a failed action hands it back to its button.
    if (next && bubble.contextMenuEl?.contains(next)) return;
    // Opening a bubble palette is exempt: its trigger's press is
    // preventDefault'd by the bubble, so focus should never leave.
    if (
      isPaletteMenu(panel.openMenu) ||
      bubble.contextLinkOpen ||
      bubble.contextImageAltOpen ||
      bubble.shouldKeepOpenOnBlur
    )
      return;
    // bubble.close() (not a raw null): subordinates die with the bubble.
    bubble.close();
    bubble.blockSelectionMenu("outside");
  });

  function openFindBar() {
    // The toolbar trigger anchors edit mode; wrapEl covers readonly (no
    // trigger) and the degenerate null — an unanchored panel would render
    // at the viewport default instead of near the editor.
    find.open(deps.getReadonly() ? wrapEl : (panel.getFindTrigger() ?? wrapEl));
  }

  // The listeners depend on the mode, so `sync` replaces them as a set.
  // ONE `AbortController` for the set. A hand-written add/remove pair has to
  // repeat an option verbatim: `pointerdown`/`focusin` on `document` and the
  // portal `keydown` are all capture-phase, so `true` appears in the add AND in
  // the remove for each. A signal makes the two halves the same statement.
  let listeners: AbortController | null = null;
  const bindListeners = () => {
    listeners?.abort();
    listeners = new AbortController();
    const { signal } = listeners;
    const readonly = deps.getReadonly();
    if (!readonly && lastReadonlyEditor === editor) lastReadonlyEditor = null;
    if (!readonly) {
      // A file dropped on the editor's chrome would open in the browser and leave the page.
      const refuseFiles = (e: DragEvent) => {
        if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "none";
      };
      wrapEl?.addEventListener("dragover", refuseFiles as EventListener, { signal });
    }
    if (mode === "disabled") return;
    // Readonly shortcuts must work wherever focus sits → document; while
    // editing, the wrapper covers the toolbar + panels + document (the
    // container alone misses toolbar/panel focus). Union-typed target loses
    // the mapped `keydown` overload, hence the EventListener casts.
    // containerEl is defined here: the !containerEl early-return above guards it.
    const keydownTarget: Document | HTMLDivElement = readonly
      ? document
      : ((wrapEl ?? containerEl) as HTMLDivElement);
    // The keydown handler, built from the named set. The factory is
    // module-level, so the five bindings it owns are readable on their own
    // rather than as the interior of this function — and it is built HERE,
    // after the instance exists, because it reads the editor.
    const editorKeydown = createEditorKeydown({
      deps,
      editor,
      bubble,
      panel,
      readonly,
      containerEl,
      wrapEl,
      openFindBar,
    });
    keydownTarget.addEventListener("keydown", editorKeydown as EventListener, { signal });
    if (!readonly) {
      const flushWhenHidden = () => {
        if (document.visibilityState === "hidden") updates.flush();
      };
      document.addEventListener("visibilitychange", flushWhenHidden, { signal });
      window.addEventListener("pagehide", updates.flush, { signal });
    }
    // `const` inside the `if`, not a `let` outside it: the signal owns the
    // removal.
    if (readonly) {
      const rememberReadonlyOwner = (event: Event) => {
        if (closestEditorWrap(composedElementFromEvent(event)) === wrapEl) {
          lastReadonlyEditor = editor;
        }
      };
      document.addEventListener("pointerdown", rememberReadonlyOwner, { capture: true, signal });
      document.addEventListener("focusin", rememberReadonlyOwner, { capture: true, signal });
      const claimReadonlyEscape = (e: KeyboardEvent) => {
        if (e.key !== "Escape" || !(panel.openMenu || bubble.contextMenu)) return;
        const t = composedElementFromEvent(e);
        if (t && containerEl?.contains(t)) claimEscape(e);
      };
      document.addEventListener("keydown", claimReadonlyEscape, { capture: true, signal });
    }
    // Body-portalled surfaces (the code-block language menu renders at
    // document.body, outside the wrapper) never see the wrapper listener.
    // The slash popup keeps DOM focus in the editor so it is already covered;
    // this bridge covers the language menu only: Ctrl+F there re-opens the
    // editor find instead of falling through to browser find. Escape stays
    // owned by the menu itself (its shared floating-menu contract refocuses
    // the trigger); edit mode is the only mode with the menu, so readonly
    // (document-bound above) needs no bridge. Removed on teardown below.
    // `const` inside the `if`, for the same reason as `rememberReadonlyOwner`
    // above: the signal owns the removal.
    //
    // `ownerStamped` is part of the guard because whether the stamp LANDED
    // decides whether this bridge can work at all: an editor that could not stamp
    // would install a document listener whose every invocation is a guaranteed
    // no-op, since the read below fails closed. Best-effort at the write,
    // fail-closed at the read.
    if (!readonly && ownerStamped) {
      const portalKeydown = (e: KeyboardEvent) => {
        if (!isModCombo(e, "f")) return;
        const t = composedElementFromEvent(e);
        const menu = t?.closest?.(`.${CODE_LANG_MENU_CLASS}`) as HTMLElement | null;
        if (!menu) return;
        const owner = menu.getAttribute(EDITOR_OWNER_ATTR);
        // FAIL CLOSED, and the asymmetry with the write above is the whole
        // point. The stamp is best-effort (`ownerStamped`), so "the attribute is
        // absent" is a reachable state with two very different meanings: this
        // editor never stamped (the attribute is missing because nothing wrote
        // it) or SOME OTHER editor stamped and the value did not survive.
        // Failing open would let every mounted editor's bridge claim Ctrl+F
        // from that menu, so two editors on one page both opened a find bar.
        //
        // The cost of failing closed here is the mirror image and much cheaper:
        // an editor that could not stamp simply does not bridge Ctrl+F out of a
        // portalled menu. The user gets the browser's own find, and nothing
        // happens twice.
        if (owner !== editorOwnerId) return;
        if (inTextField(t)) return;
        e.preventDefault();
        e.stopPropagation();
        openFindBar();
      };
      document.addEventListener("keydown", portalKeydown as EventListener, {
        capture: true,
        signal,
      });
    }
  };
  bindListeners();

  const codeBlockNames = () => deps.getLabelsContext?.().labels()?.codeBlock;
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
        untrack(() => deps.onLeaveEdit?.());
        untrack(() => abortRuns(editor));
      }
      if (!alive()) return;
      untrack(updates.flush);
      if (!alive()) return;
      panel.closeMenu();
      bubble.close();
      deps.markdownOffer?.dismiss();
      mode = next;
    }
    applySurface();
    if (!changed) return;
    redrawNodeViews();
    // The slash popup leaves on the next transaction of a document that is not editable.
    editor.view.dispatch(editor.state.tr);
    if (mode === "disabled") editor.view.dom.blur();
    bindListeners();
    watchTaskBoxes();
    if (mode !== "readonly") toolbar.refreshToolbar();
  };
  const teardown = () => {
    if (tornDown) return;
    tornDown = true;
    updates.flush();
    untrack(() => abortRuns(editor));
    updates.destroy();
    refreshCoalescer.destroy();
    unwatchTaskBoxes();
    setSlashImageHandler(editor, null);
    detachMarkdownOffer?.();
    // Releases every listener of the current mode in one statement. `abort()` is
    // synchronous and idempotent, and it cannot miss a listener the way a
    // hand-written removal can.
    listeners?.abort();
    if (lastReadonlyEditor === editor) lastReadonlyEditor = null;
    // Guarded, like the abandoned-instance teardown above: the same call on
    // the same kind of object, and a throw here would abort the rest of the
    // host's teardown (`Editor.svelte` fans out to the whole state graph from
    // here). One policy, both sites.
    try {
      editor.destroy();
    } catch {
      // Best-effort teardown of an instance the host already tore down.
    }
  };
  // `callHostCallback`, like every other host callback in this file: a throw
  // from the handoff is a DEGRADATION, not a failed mount. This one used to
  // tear the editor down and rethrow, so `Editor.svelte`'s `.catch` reported
  // "failed to load the editor bundle" and rendered the Retry row over an
  // editor that had mounted fine — the host's own handler was the only broken
  // part, and the reported cause pointed at the wrong one. See
  // `types.ts#onready` and docs/details/editor-shell.md §The one logging policy.
  callHostCallback("onready handler", () => deps.onReady?.(handle));

  return { editor, handle, sync, flush: updates.flush, teardown };
}
