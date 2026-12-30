// The IMAGE bubble's ALT-TEXT form — the state behind the one surface that opens
// it, extracted from `context-menu.svelte.ts` for the same reason its sibling
// `link-form.svelte.ts` was: the bubble owns a floating surface and a geometry,
// and this owns a form, a draft, and the field it focuses.
//
// It is a CHILD of the bubble store: the bubble drives its lifecycle (the funnel
// closes it whenever the bubble dies, the `editImage` hook opens it), and the form
// reads nothing back from the bubble. The asymmetry with the link form is
// deliberate — the link form needs its host target (`getContextTarget`) to decide
// whether it edits an anchor or a range; this one acts on the image the selection
// was just moved to, which the opener captures before opening.
//
// No epoch, unlike the link form: the open is synchronous (there is no `await`
// before the flags are written), so there is no window in which a second open can
// be superseded mid-seed. What it does need is the teardown latch — the draft is
// what the user typed, a close keeps it on purpose, and a TEARDOWN must not leave
// it reachable on a store whose handlers survive.

import { tick } from "svelte";
import type { Editor } from "@tiptap/core";
import type { BubbleTargetType } from "../editor-menus";
import { selectImageElement } from "../menu-dom";
import { createLatch, fireAndForget } from "./defer";

/** The minimum the form needs about the bubble's target.
 *
 * A STRUCTURAL type, not an import of `ContextMenuTarget`: the bubble store is
 * this store's parent, and a runtime import back would be a cycle. The shape is
 * honest about what the opener asks — "is this an image, and on which element". */
type ImageAltTarget = {
  type: BubbleTargetType;
  el: HTMLElement;
};

export function createImageAltFormState(opts: {
  /** The form is an EDIT operation: never in view mode. */
  getReadonly: () => boolean;
}) {
  const latch = createLatch();

  /** Whether the form is showing. Named `open` rather than `contextImageAltOpen`
   * so the store reads as its own concern; the bubble store's accessors keep the
   * longer name the components bind. */
  let open = $state(false);
  /** The DRAFT the form binds to. A close keeps it (a re-open on the same image
   * should show what was typed); only teardown clears it. */
  let alt = $state("");
  /** The bound field. Guarded like every `bind:this` in this family: teardown
   * nulls it and THEN closes the latch, so an unmount write landing between
   * those two statements was accepted, leaving the store believing it owns a
   * node that is no longer in the document. */
  let input = $state<HTMLInputElement | null>(null);

  /**
   * Open the form on `menu`'s image: park the selection on it, seed the draft
   * from the document, and focus the field once the surface renders.
   *
   * Returns `false` for every decline — readonly, not an image, an element that
   * is not in the document, a torn-down editor — so the hook can report the
   * truth instead of a form that never appeared.
   */
  function openForm(editor: Editor, menu: ImageAltTarget): boolean {
    if (!latch.guard()) return false;
    if (opts.getReadonly() || menu.type !== "image") return false;
    // Unfocused: the form takes focus below.
    if (!selectImageElement(editor, menu.el, true, false)) return false;
    let next: string;
    try {
      const attrs = editor.getAttributes("image");
      next = typeof attrs.alt === "string" ? attrs.alt : "";
    } catch {
      // Editor torn down between the liveness check and the read: there is
      // no image to retitle, so the action declines rather than opening an
      // alt form seeded from nothing.
      return false;
    }
    alt = next;
    open = true;
    // `tick()` rejects when any $effect throws, so the trailing catch keeps a
    // torn-down tick off the unhandled-rejection path — every sibling async
    // continuation in the bubble store does the same.
    fireAndForget(
      tick().then(() => {
        // Re-read the flag: the form may have closed across the tick.
        if (open) input?.focus();
      }),
    );
    return true;
  }

  /** Close the form. The draft is deliberately KEPT — see the header. */
  function close(): void {
    open = false;
  }

  /**
   * Release the draft and the bound node, WITHOUT touching the flag.
   *
   * The flag is the funnel's (`closeSubordinateForms` → `close`), which runs
   * later in the bubble's teardown; this is the half that must happen first,
   * before anything can observe the store, for the same reason the link form's
   * `beginTeardown` bumps its epoch first.
   */
  function beginTeardown(): void {
    input = null;
    alt = "";
  }

  return {
    get open() {
      return open;
    },
    set open(v: boolean) {
      if (!latch.guard()) return;
      open = v;
    },
    get alt() {
      return alt;
    },
    set alt(v: string) {
      if (!latch.guard()) return;
      alt = v;
    },
    get input() {
      return input;
    },
    set input(v: HTMLInputElement | null) {
      if (!latch.guard()) return;
      input = v;
    },
    openForm,
    close,
    beginTeardown,
    /** The teardown latch, closed LAST — after the bubble's funnel has run its
     * `close()`, because a closed latch would refuse it. */
    destroy() {
      latch.close();
    },
  };
}
