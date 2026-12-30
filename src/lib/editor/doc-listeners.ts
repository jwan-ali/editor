// What the editor listens to on the window and the document, for as long as it is mounted.

import { composedElementFromEvent } from "./menu-dom";
import type { BubbleState } from "./state/bubble.svelte";
import { followAnchor } from "./state/follow-anchor";
import type { PanelState } from "./state/panel.svelte";
import type { TooltipState } from "./state/tooltip.svelte";

/** Called before the editor itself has loaded: the toolbar's panels already work then. Returns the
 * teardown. */
export function attachDocListeners({
  panel,
  bubble,
  tooltip,
}: {
  panel: PanelState;
  bubble: BubbleState;
  tooltip: TooltipState;
}): () => void {
  // The tip floats outside the surface it describes: the pointer on it has left nothing.
  const onPointerMove = (e: PointerEvent) => {
    if (!tooltip.holds(e)) bubble.onWindowPointerMove(e, panel.openPanelEl);
  };
  const onPointerDown = (e: PointerEvent) => {
    if (tooltip.holds(e)) return;
    tooltip.onDocPointerDown(e);
    const { openPanelEl, openTriggerEl } = panel;
    if (openPanelEl) {
      // A press in the open panel, or on the button that toggles it, is the panel's own.
      const target = composedElementFromEvent(e);
      if (openPanelEl.contains(target) || openTriggerEl?.contains(target)) return;
      panel.closeMenu();
    }
    bubble.onDocPointerDown(e);
  };
  const onPointerUp = () => bubble.onDocPointerUp();

  const releaseFollow = followAnchor(() => {
    bubble.reposition();
    panel.repositionPanels();
    tooltip.hideTip();
  });

  const listeners = new AbortController();
  const { signal } = listeners;
  window.addEventListener("pointermove", onPointerMove, { passive: true, signal });
  document.addEventListener("pointerdown", onPointerDown, { passive: true, signal });
  document.addEventListener("pointerup", onPointerUp, { capture: true, signal });
  document.addEventListener("pointercancel", onPointerUp, { capture: true, signal });
  document.addEventListener("pointerover", tooltip.onDocPointerOver, { signal });
  // Captured, so that the tip claims Escape before a kit dialog around the editor reads it. It
  // prevents nothing, and a panel under the tip closes on the same press.
  document.addEventListener("keydown", tooltip.onDocKeyDown, { capture: true, signal });
  document.addEventListener("focusin", tooltip.onDocFocusIn, { signal });
  document.addEventListener("focusout", tooltip.onDocFocusOut, { signal });

  return () => {
    releaseFollow();
    listeners.abort();
  };
}
