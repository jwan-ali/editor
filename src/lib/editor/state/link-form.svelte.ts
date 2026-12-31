// The link form, which the bubble and the toolbar's link panel both show, and the URL of the open
// link, which the bubble's card shows. The bubble store decides when the form closes.
//
// That URL has two sources, the anchor element and the document's link mark, which can disagree.
// See docs/details/editor-bubbles-actions.md §"`link.href` has TWO SOURCES".

import { tick } from "svelte";
import type { Editor } from "@tiptap/core";
import type { BubbleTargetType } from "../menu-config";
import { isNodeActive } from "../node-active";
import { isSameLiveEditor, liveEditor } from "../panel-focus";
import { boundedSelectionText } from "../selection-text";
import { createLatch, fireAndForget, reportDegradation } from "./defer";

/** What a draft was typed for: the link it edits, or the range it will replace. */
type DraftTarget = { anchor: HTMLElement | null; from: number | null; to: number | null };

export function createLinkFormState(opts: {
  getEditor: () => Editor | null;
  getReadonly: () => boolean;
  /** The open bubble. */
  getTarget: () => { type: BubbleTargetType; el: HTMLElement } | null;
  /** Closes the bubble before the panel shows the form, so that it is never open twice. */
  onBeforeOpen?: () => void;
  /** After the panel's form closed: hands the focus back to the document. */
  onAfterClose?: () => void;
}) {
  const latch = createLatch();

  let open = $state(false);
  /** Whether there is a link to change, so the form offers to remove it. */
  let hasLink = $state(false);
  let href = $state("");
  let url = $state("");
  let text = $state("");
  let input = $state<HTMLInputElement | null>(null);
  let textInput = $state<HTMLInputElement | null>(null);

  let draftTarget: DraftTarget | null = null;
  /** One per open: a second one must not be seeded by the first. */
  let openEpoch = 0;

  /** Both at once, because they answer one question. */
  function writeMirror(nextHref: string, nextHasLink: boolean) {
    href = nextHref;
    hasLink = nextHasLink;
  }

  /** The stored address of a link that is rendered without one, or `""`. */
  function storedHref(el: HTMLElement): string {
    try {
      const editor = liveEditor(opts.getEditor());
      const mark = editor?.state.doc
        .nodeAt(editor.view.posAtDOM(el, 0))
        ?.marks.find((m) => m.type.name === "link");
      return typeof mark?.attrs.href === "string" ? mark.attrs.href : "";
    } catch {
      return ""; // `posAtDOM` throws for an element outside the view
    }
  }

  /** Takes the URL from the link's element, or `fallback` without one, and returns it. When there
   * is neither, the URL is left as it is rather than cleared. */
  function syncHrefFromAnchor(
    el: HTMLElement | null | undefined,
    fallback?: string,
  ): string | undefined {
    const shown = el?.getAttribute("href");
    const next = shown === "" ? storedHref(el!) : (shown ?? fallback);
    if (next !== undefined) href = next;
    return next;
  }

  /** The address of the link at the selection, or `""`. */
  function markHref(editor: Editor | null | undefined): string {
    try {
      return editor?.getAttributes("link").href || "";
    } catch (error) {
      reportDegradation("link mark read failed — link form seeds unchanged.", error);
      return "";
    }
  }

  function currentDraftTarget(editor: Editor | null): DraftTarget {
    const target = opts.getTarget();
    if (target?.type === "link") return { anchor: target.el, from: null, to: null };
    try {
      const { from, to } = editor?.state.selection ?? {};
      return { anchor: null, from: from ?? null, to: to ?? null };
    } catch {
      return { anchor: null, from: null, to: null }; // torn down: no draft to keep
    }
  }

  function selectedText(editor: Editor | null): string {
    try {
      return editor ? boundedSelectionText(editor) : "";
    } catch {
      return ""; // torn down: the field opens empty
    }
  }

  /** The text field for a new link without a text, else the URL field. */
  function firstField(editor: Editor | null): HTMLInputElement | null {
    try {
      const empty = editor?.state.selection.empty ?? true;
      return empty && !text && !isNodeActive(editor, "link") ? textInput : input;
    } catch {
      return input; // torn down between the check and this read: either field will do
    }
  }

  /**
   * Opens the form and focuses its first field. `replace` starts from `seedHref` and the selected
   * text, for a new link; `accumulate` keeps what was typed for the same target before. Resolves to
   * whether this open is the one on screen.
   */
  async function openForm(
    seedHref: string,
    mode: "replace" | "accumulate" = "replace",
  ): Promise<boolean> {
    if (opts.getReadonly()) return false;
    const epoch = ++openEpoch;
    const editor = liveEditor(opts.getEditor());
    const target = currentDraftTarget(editor);
    const keepDraft =
      mode === "accumulate" &&
      draftTarget?.anchor === target.anchor &&
      draftTarget.from === target.from &&
      draftTarget.to === target.to;
    // The mark before the seed, for both fields: it is what the next Apply writes over.
    const resolved = markHref(editor) || seedHref;
    open = true;
    writeMirror(resolved, Boolean(resolved) || isNodeActive(editor, "link"));
    draftTarget = target;
    url = (keepDraft && url) || resolved;
    text = (keepDraft && text) || selectedText(editor);
    await tick();
    // Closed, opened again or on a new editor by now: this open has nothing left to focus.
    if (epoch !== openEpoch || !open || !isSameLiveEditor(opts.getEditor, editor)) return false;
    firstField(editor)?.focus();
    return true;
  }

  /** Not the URL: the toolbar's form owns that while it is open. */
  function closeFlags() {
    open = false;
    hasLink = false;
  }

  /** Back from the form to the card, which shows what the document holds now. */
  function closeToCard() {
    const editor = liveEditor(opts.getEditor());
    const current = markHref(editor);
    writeMirror(current, Boolean(current) || isNodeActive(editor, "link"));
    open = false;
  }

  /** The draft belongs to a document: the next open starts from the new one. */
  function forgetDraft() {
    draftTarget = null;
  }

  return {
    /** The URL of the link the bubble or the form is on. */
    get href() {
      return href;
    },
    get hasLink() {
      return hasLink;
    },
    get open() {
      return open;
    },
    set open(v: boolean) {
      if (!latch.guard()) return;
      open = v;
    },
    get url() {
      return url;
    },
    set url(v: string) {
      if (!latch.guard()) return;
      url = v;
    },
    get text() {
      return text;
    },
    set text(v: string) {
      if (!latch.guard()) return;
      text = v;
    },
    get input() {
      return input;
    },
    set input(v: HTMLInputElement | null) {
      if (!latch.guard()) return;
      input = v;
    },
    get textInput() {
      return textInput;
    },
    set textInput(v: HTMLInputElement | null) {
      if (!latch.guard()) return;
      textInput = v;
    },
    markHref,
    syncHrefFromAnchor: latch.whileOpen(syncHrefFromAnchor, undefined),
    /** For a bubble without a link, and once the form knows the mark. */
    setMirrorHref: latch.whileOpen((next: string) => {
      href = next;
    }),
    /** What to show: the URL, or the open bubble's own until it is known. Never `undefined`. */
    resolveDisplayHref: (bubbleHref: string | undefined) => href || bubbleHref || "",
    openForm: latch.whileOpen(openForm, Promise.resolve(false)),
    closeToCard: latch.whileOpen(closeToCard),
    /** What the bubble's end takes with it. What was typed stays for the next open. */
    close() {
      closeFlags();
      href = "";
    },
    /** For the toolbar's panel, which shows this form too. */
    panelHooks: {
      onOpen: (id: string) => {
        if (id !== "link") return;
        // First, because closing the bubble closes the form.
        opts.onBeforeOpen?.();
        if (latch.guard()) fireAndForget(openForm("", "accumulate"));
      },
      onClose: latch.whileOpen((id: string) => {
        if (id !== "link") return;
        closeFlags();
        opts.onAfterClose?.();
      }),
    },
    forgetDraft,
    destroy() {
      openEpoch++;
      forgetDraft();
      input = null;
      textInput = null;
      url = "";
      text = "";
      latch.close();
    },
  };
}

export type LinkFormState = ReturnType<typeof createLinkFormState>;
