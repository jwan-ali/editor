// The image bubble's alt-text form. The bubble store decides when it closes.

import { tick } from "svelte";
import type { Editor } from "@tiptap/core";
import type { BubbleTargetType } from "../menu-config";
import { selectImageElement } from "../selection-commands";
import { createLatch, fireAndForget } from "./defer";

export function createImageAltFormState(opts: { getReadonly: () => boolean }) {
  const latch = createLatch();

  let open = $state(false);
  let alt = $state("");
  let input = $state<HTMLInputElement | null>(null);

  /** Selects the bubble's image, fills in its alt text and focuses the field. `false` when there is
   * no image to change. */
  function openForm(editor: Editor, target: { type: BubbleTargetType; el: HTMLElement }): boolean {
    if (opts.getReadonly() || target.type !== "image") return false;
    // Without focusing the image: the form takes the focus.
    if (!selectImageElement(editor, target.el, true, false)) return false;
    try {
      const stored: unknown = editor.getAttributes("image").alt;
      alt = typeof stored === "string" ? stored : "";
    } catch {
      return false; // torn down since the selection: no image to describe
    }
    open = true;
    fireAndForget(
      tick().then(() => {
        if (open) input?.focus();
      }),
    );
    return true;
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
    openForm: latch.whileOpen(openForm, false),
    close() {
      open = false;
    },
    destroy() {
      input = null;
      alt = "";
      latch.close();
    },
  };
}

export type ImageAltFormState = ReturnType<typeof createImageAltFormState>;
