// The "Looks like Markdown" offer: which paste it is about, and what Convert does.
// See docs/details/editor-markdown.md §Pasting Markdown.

import type { Editor } from "@tiptap/core";
import type { Selection, Transaction } from "@tiptap/pm/state";
import { hostLabel, MARKDOWN_OFFER_LABELS } from "../constants";
import { markdownFromClipboard, markdownSlice, pastedRange } from "../markdown-paste";
import type { EditorLabels, MarkdownOfferLabelId } from "../types";
import { reportDegradation } from "./defer";
import { createLiveMessage } from "./live-message.svelte";

export type MarkdownOffer = {
  /** The clipboard's text: the document lost its blank lines. */
  text: string;
  from: number;
  to: number;
  /** Where the paste left the caret; moving it withdraws the offer. */
  selection: Selection;
  /** Convert could not do it: the offer stays, to say so. */
  failed?: boolean;
};

type CloseHistory = (tr: Transaction) => Transaction;

export function createMarkdownOfferState(opts: { getLabels: () => EditorLabels | undefined }) {
  let current = $state.raw<MarkdownOffer | null>(null);
  const live = createLiveMessage();
  let editor: Editor | null = null;
  let closeHistory: CloseHistory | null = null;
  /** The text of the paste being handled, until its transaction arrives. */
  let pending: string | null = null;
  let element: HTMLElement | null = null;

  const name = (id: MarkdownOfferLabelId) =>
    hostLabel(opts.getLabels()?.markdownOffer, MARKDOWN_OFFER_LABELS, id);

  function onTransaction({
    transaction,
    appendedTransactions = [],
  }: {
    transaction: Transaction;
    appendedTransactions?: Transaction[];
  }) {
    if (!editor) return;
    if (pending !== null && transaction.getMeta("paste") && transaction.docChanged) {
      const range = pastedRange(transaction, appendedTransactions);
      current = range && { ...range, text: pending, selection: editor.state.selection };
      pending = null;
      if (current) live.announce(name("announcement"));
      return;
    }
    if (!current) return;
    const changed = transaction.docChanged || appendedTransactions.some((tr) => tr.docChanged);
    if (changed || !editor.state.selection.eq(current.selection)) current = null;
  }

  /** Give the caret back after a press on one of the offer's buttons. */
  function refocus() {
    editor?.commands.focus();
  }

  function dismiss() {
    current = null;
    pending = null;
  }

  return {
    get current() {
      return current;
    },
    get liveMessage() {
      return live.message;
    },
    name,
    /** Follow `next`'s transactions. Returns the undo. */
    attach(next: Editor, close: CloseHistory) {
      editor = next;
      closeHistory = close;
      next.on("transaction", onTransaction);
      return () => {
        next.off("transaction", onTransaction);
        dismiss();
        editor = null;
      };
    },
    /** A paste is about to run its default handling. */
    paste(data: DataTransfer | null | undefined) {
      pending = null;
      if (!editor?.isEditable) return;
      const caret = editor.state.selection.$from;
      // Code takes its text literally.
      if (caret.parent.type.spec.code || caret.marks().some((mark) => mark.type.spec.code)) return;
      pending = markdownFromClipboard(data);
      // The paste dispatches within this event; anything later is not it.
      if (pending !== null) queueMicrotask(() => (pending = null));
    },
    dismiss,
    dismissAndRefocus() {
      dismiss();
      refocus();
    },
    /** Replace the pasted text with what it says, as one undo step. */
    convert() {
      const offer = current;
      if (!offer || !editor?.isEditable || !closeHistory) return;
      current = null;
      try {
        const slice = markdownSlice(editor, offer.text, offer);
        const tr = editor.state.tr.replaceRange(offer.from, offer.to, slice).scrollIntoView();
        editor.view.dispatch(closeHistory(tr));
        // Or typing straight away would join the same undo step.
        editor.view.dispatch(closeHistory(editor.state.tr));
        live.announce(name("converted"));
      } catch (error) {
        current = { ...offer, failed: true };
        live.announce(name("failed"));
        reportDegradation("could not convert pasted Markdown.", error);
      }
      refocus();
    },
    /** The offer's element, for the keyboard route into it. */
    setElement(next: HTMLElement | null) {
      element = next;
    },
    contains(node: Node | null) {
      return Boolean(node && element?.contains(node));
    },
    /** Move focus to the first button. `false` when there is no offer to go to. */
    focus() {
      const button = current ? element?.querySelector("button") : null;
      button?.focus();
      return Boolean(button);
    },
    destroy() {
      dismiss();
      live.destroy();
    },
  };
}

export type MarkdownOfferState = ReturnType<typeof createMarkdownOfferState>;
