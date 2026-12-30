// The message under the toolbar while an image uploads and after: what it says, and when it
// fades. See docs/details/editor-upload.md §`state/upload.svelte.ts`.

import { IMAGE_STATUS_MS, IMAGE_STATUS_ROW_CLASS } from "../constants";
import { composedActiveElement } from "../menu-dom";
import { createLatch, createTimeout } from "./defer";

export type ImageStatusKind = "error" | "success" | "notice";

/** What keeps a row up: each reason ends only its own hold. */
type HoldReason = "focus" | "pointer";

/** Composed, because inside a shadow root `document.activeElement` is the host. */
function rowHasFocus(): boolean {
  try {
    return Boolean(composedActiveElement()?.closest?.(`.${IMAGE_STATUS_ROW_CLASS}`));
  } catch {
    // A document that cannot be read cannot keep the row up forever either.
    return false;
  }
}

export function createUploadStatus(opts: {
  /** A pending Retry: its row never fades, because the fade would drop the files with it. */
  hasRetry: () => boolean;
  /** The row has been up long enough. */
  onExpire: () => void;
}) {
  const latch = createLatch();
  let row = $state.raw<{ message: string; kind: ImageStatusKind } | null>(null);
  const fade = createTimeout();
  const repaint = createTimeout();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- read imperatively
  const holds = new Set<HoldReason>();

  /** Single-shot. A held row stays, because clearing it would drop focus from Retry or Dismiss
   * to `<body>` (WCAG 2.2.1); `resume` arms the fade again. */
  function armFade() {
    fade.set(() => {
      if (holds.size === 0 && !rowHasFocus()) opts.onExpire();
    }, IMAGE_STATUS_MS);
  }

  function write(message: string, kind: ImageStatusKind = "error") {
    if (!latch.guard()) return;
    repaint.clear();
    if (row?.message === message && row.kind === kind && holds.size === 0) {
      // A live region speaks a change, so a repeated sentence leaves the tree for one task. Not
      // while the row is held: that would unmount it under the focus or the pointer.
      row = null;
      repaint.set(() => (row = { message, kind }), 0);
    } else {
      row = { message, kind };
    }
    if (!opts.hasRetry() && holds.size === 0) armFade();
  }

  /** Only the message: an upload that is still running keeps its progress. */
  function hide() {
    repaint.clear();
    row = null;
  }

  function clear() {
    holds.clear();
    fade.clear();
    hide();
  }

  return {
    get message() {
      return row?.message ?? null;
    },
    /** `null` without a row: an absent row has no urgency. */
    get kind(): ImageStatusKind | null {
      return row?.kind ?? null;
    },
    write,
    hide,
    clear,
    /** Keep the current row until it is dismissed or replaced. */
    keep: () => fade.clear(),
    pause(reason: HoldReason = "focus") {
      if (!latch.guard()) return;
      holds.add(reason);
      fade.clear();
    },
    resume(reason: HoldReason = "focus") {
      if (!latch.guard()) return;
      holds.delete(reason);
      if (holds.size === 0 && row && !opts.hasRetry() && !fade.pending) armFade();
    },
    /** For a row that unmounted: no `pointerleave` or `focusout` is coming for it. */
    releaseHolds: () => holds.clear(),
    destroy() {
      latch.close();
      clear();
      fade.destroy();
      repaint.destroy();
    },
  };
}
