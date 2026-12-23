// Scroll the find bar's CURRENT match into view.
//
// Extracted from `find.svelte.ts` because it is a self-contained VIEW concern:
// it reads the extension's result set and ProseMirror's coordinates, and it
// writes nothing the store reports. The state module keeps the search itself;
// this keeps the geometry, the reduced-motion read and the one pending frame.
//
// Everything here is reachable through `createFindState`, which supplies the
// editor/container getters; this module owns no lifecycle of its own beyond the
// coalescer. See docs/details/editor-find-replace.md.

import type { Editor } from "@tiptap/core";
import { chromeHeightPx, getViewport, rectMidY } from "../placement";
import { isSameLiveEditor, liveEditor } from "../panel-focus";
import { createRafCoalescer } from "./raf-coalesce";

/** The part of the extension's storage this module reads.
 *
 * NOT exported: it names this module's own `getStorage` option, and the store
 * that supplies one reads the storage through `state/find.svelte.ts` rather than
 * by naming the shape. */
type FindScrollStorage = {
  currentIndex?: number | null;
  results: Array<{ from: number; to: number }>;
};

/** Sub-pixel slack for the "does this box scroll" test: layout rounds, so the
 * comparison is true for a box that is not actually scrollable. */
const SCROLL_EPSILON_PX = 1;

export function createFindScroller(opts: {
  getEditor: () => Editor | null;
  getContainerEl: () => HTMLElement | null | undefined;
  getReadonly: () => boolean;
  getStorage: () => FindScrollStorage | null;
  /** Stacked sticky chrome above the document, for the readonly window fallback. */
  getHeaderHeight?: () => number;
}) {
  const { getEditor, getContainerEl, getReadonly, getStorage, getHeaderHeight = () => 0 } = opts;

  // Latest-wins, not coalesce-then-run: a second call in the same frame must
  // scroll to the NEW match, so the pending frame is replaced.
  const coalescer = createRafCoalescer();

  /** The current match, or null — the one place the index/result pair is read. */
  function currentMatch(s: FindScrollStorage | null) {
    if (!s) return null;
    const index = s.currentIndex;
    if (index == null) return null;
    return s.results[index] ?? null;
  }

  /**
   * Reduced motion AT THE MOMENT OF THE SCROLL.
   *
   * Read here rather than captured when the scroller was created, because it
   * is a setting the user can change without a reload and the scroller lives
   * as long as the editor does — a construction-time read froze the answer
   * for the surface's whole lifetime. What it is NOT is a per-frame read: the
   * coalescer already guarantees one frame, and a find navigation is a
   * user-initiated press, so `matchMedia` allocates once per navigation.
   */
  function scrollBehavior(): ScrollBehavior {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "smooth";
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  }

  function scrollContainerTo(containerEl: HTMLElement, mid: number, behavior: ScrollBehavior) {
    const scrollerMid = containerEl.getBoundingClientRect().top + containerEl.clientHeight / 2;
    containerEl.scrollTo({ top: containerEl.scrollTop + mid - scrollerMid, behavior });
  }

  function scrollToCurrentMatch() {
    const containerEl = getContainerEl();
    // `liveEditor` rather than a null check: a trailing frame can land after
    // editor teardown, when the instance is non-null but dead.
    const editor = liveEditor(getEditor());
    if (!containerEl || !editor) return;
    if (!currentMatch(getStorage())) return;

    // Source from storage + `coordsAtPos` rather than the decoration's DOM:
    // no coupling to the extension's class names, and no layout flush.
    coalescer.reschedule(() => {
      // Re-read inside the frame: a keystroke between schedule and run must
      // scroll to the new match, not the captured one.
      const fresh = currentMatch(getStorage());
      if (!fresh) return;
      // The identity check covers a REMOUNT during the frame (the load-failure
      // Retry path builds a new Editor): scrolling the old instance's document
      // would scroll a detached node.
      if (!isSameLiveEditor(getEditor, editor)) return;
      let top: number;
      let bottom: number;
      try {
        const maxPos = editor.state.doc.content.size;
        const from = Math.max(0, Math.min(fresh.from, maxPos));
        ({ top, bottom } = editor.view.coordsAtPos(from));
      } catch {
        // `coordsAtPos` reads layout and throws for a position the document no
        // longer has — the expected result of typing while the frame was
        // pending. Scrolling is a convenience; the match stays selected.
        return;
      }
      const mid = rectMidY(top, bottom);
      const behavior = scrollBehavior();
      // Both modes target the editor's own scroller whenever it actually
      // scrolls; only a readonly editor in a non-scrolling container has to
      // move the window.
      if (
        !getReadonly() ||
        containerEl.scrollHeight > containerEl.clientHeight + SCROLL_EPSILON_PX
      ) {
        scrollContainerTo(containerEl, mid, behavior);
        return;
      }
      // Centre the match in the area below the sticky chrome (`chromeHeightPx`
      // is the shared normalization — the panel's own offset uses the same).
      const headerH = chromeHeightPx(getHeaderHeight());
      const visibleH = Math.max(0, getViewport().height - headerH);
      window.scrollTo({
        top: Math.max(0, window.scrollY + mid - headerH - visibleH / 2),
        behavior,
      });
    });
  }

  return {
    scrollToCurrentMatch,
    /** Drop a pending frame but stay usable — the bar can be reopened. */
    cancel: () => coalescer.cancel(),
    /** Permanent, for the store's own teardown. */
    destroy: () => coalescer.destroy(),
  };
}
