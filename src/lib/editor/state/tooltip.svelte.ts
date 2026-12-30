import { claimEscape } from "@ja/ui";
// Tooltip singleton — delegated `data-tip` / `data-kbd` overlay.
import { untrack } from "svelte";
import { asNode, composedElementFromEvent, isContainingShadowHost, isDetached } from "../menu-dom";
import {
  clampCenter,
  getViewport,
  rectMidX,
  REPOSITION_EPSILON_PX,
  TOOLTIP_DELAY_MS,
  TOOLTIP_EST_BASE_PX,
  TOOLTIP_EST_KBD_BASE_PX,
  TOOLTIP_EST_KBD_PER_CHAR_PX,
  TOOLTIP_EST_PER_CHAR_PX,
  TOOLTIP_FLIP_PX,
  TOOLTIP_GAP_PX,
  TOOLTIP_MAX_WIDTH_PX,
  TOUCH_FOCUS_QUIET_MS,
} from "../placement";
import { createLatch, createTimeout } from "./defer";

let tooltipUid = 0;

export function createTooltipState(
  opts: { getRootEl?: () => HTMLElement | null | undefined } = {},
) {
  let tip = $state.raw<{
    label: string;
    kbd: string | null;
    x: number;
    y: number;
    below: boolean;
  } | null>(null);
  const tipTimer = createTimeout();
  const latch = createLatch();
  let tipTarget: HTMLElement | null = null;
  // A tap focuses what it pressed, and must not show a tip for it.
  let lastTouchPointerDown = 0;

  const TIP_ID = `ed-tip-${++tooltipUid}`;

  function ownsTarget(el: HTMLElement): boolean {
    const root = opts.getRootEl?.();
    if (!root) return true;
    try {
      return root === el || root.contains(el);
    } catch {
      // `contains` can throw for a node of another tree. That one is not ours.
      return false;
    }
  }

  function setDescribedBy(el: HTMLElement, tipLabel: string, hasKbd: boolean) {
    try {
      // A description that repeats the name is none. Compared with the TIP's text, because
      // `TipWrap` has the tip on its wrapper and the name on the button inside. With a shortcut
      // beside it, the tip does add something. See docs/details/editor-accessibility.md.
      const name = accessibleNameOf(el);
      if (name !== null && !hasKbd && name === tipLabel) return;

      // Nothing to describe outside the accessibility tree. An `aria-*` on a `role="none"` wrapper
      // would even bring that box back into it. The control inside gets the description.
      if (!isExposedToAt(el)) return;

      const ids = (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
      if (!ids.includes(TIP_ID)) ids.push(TIP_ID);
      el.setAttribute("aria-describedby", ids.join(" "));
    } catch {
      // Harmless: the target was removed in between. The next hover shows its tip.
      return;
    }
  }

  /** The name to compare a description with: `aria-label`, else the text, else null. */
  function accessibleNameOf(el: HTMLElement): string | null {
    const label = el.getAttribute("aria-label");
    if (label != null) {
      const trimmed = label.trim();
      return trimmed === "" ? null : trimmed;
    }
    const text = (el.textContent ?? "").trim();
    return text === "" ? null : text;
  }

  /**
   * Does a description on it reach anybody? `aria-hidden` hides everything below it, `role="none"`
   * only the element itself.
   */
  function isExposedToAt(el: HTMLElement): boolean {
    const role = el.getAttribute("role");
    if (role === "none" || role === "presentation") return false;
    try {
      if (el.closest?.('[aria-hidden="true"]') != null) return false;
    } catch {
      // Counts as hidden: a missing description costs less than a wrong one.
      return false;
    }
    return true;
  }

  /** Removes only this tip's own token: the host, or another editor, may have added theirs. */
  function clearDescribedBy(el: HTMLElement | null) {
    if (!el) return;
    try {
      const current = el.getAttribute("aria-describedby");
      if (current === null) return;
      const ids = current.split(/\s+/).filter(Boolean);
      if (!ids.includes(TIP_ID)) return;
      const rest = ids.filter((id) => id !== TIP_ID);
      if (rest.length) el.setAttribute("aria-describedby", rest.join(" "));
      else el.removeAttribute("aria-describedby");
    } catch {
      // Same cause as the set above; a detached node's token costs nothing.
      return;
    }
  }

  // The button inside a wrapper with the tip: that is what a screen reader focuses. A disabled
  // button takes no pointer, hence the wrapper.
  let tipExtra: HTMLElement | null = null;

  /** Describe the target with the tip, and the control inside it when the target is a wrapper. */
  function linkTarget(el: HTMLElement, tipLabel: string, hasKbd: boolean) {
    setDescribedBy(el, tipLabel, hasKbd);
    tipExtra =
      el.tagName === "BUTTON"
        ? null
        : ((el.querySelector?.("button") as HTMLElement | null) ?? null);
    if (tipExtra) setDescribedBy(tipExtra, tipLabel, hasKbd);
  }

  function unlinkTarget(el: HTMLElement | null) {
    clearDescribedBy(el);
    clearDescribedBy(tipExtra);
    tipExtra = null;
  }

  function placeTip(el: HTMLElement) {
    if (isDetached(el)) return;
    const rect = el.getBoundingClientRect();
    const below = rect.top < TOOLTIP_FLIP_PX;
    // The width is estimated and corrected after the first render. Guarded, because a target need
    // not be an `HTMLElement`: MathML has no `dataset`.
    let label: string;
    let kbd: string | undefined;
    try {
      label = el.dataset.tip ?? "";
      kbd = el.dataset.kbd;
    } catch {
      // Harmless: it has no label to show. The tip that is open stays.
      return;
    }
    const estWidth = Math.min(
      TOOLTIP_MAX_WIDTH_PX,
      TOOLTIP_EST_BASE_PX +
        label.length * TOOLTIP_EST_PER_CHAR_PX +
        (kbd ? TOOLTIP_EST_KBD_BASE_PX + kbd.length * TOOLTIP_EST_KBD_PER_CHAR_PX : 0),
    );
    tip = {
      label,
      kbd: kbd ?? null,
      x: clampCenter(rectMidX(rect), estWidth, getViewport().width),
      y: below ? rect.bottom + TOOLTIP_GAP_PX : rect.top - TOOLTIP_GAP_PX,
      below,
    };
    linkTarget(el, label, Boolean(kbd));
  }

  /**
   * Correct the position from the measured width.
   *
   * `untrack`ed, because the overlay calls it from an effect that follows only WHICH tip is shown.
   * Reading `tip` here would run it for every move too.
   */
  function reclampTip(measuredWidth: number) {
    untrack(() => {
      const current = tip;
      const target = tipTarget;
      if (!current || !target || isDetached(target)) return;
      if (!Number.isFinite(measuredWidth) || measuredWidth <= 0) return;
      const rect = target.getBoundingClientRect();
      const width = Math.min(measuredWidth, TOOLTIP_MAX_WIDTH_PX);
      const x = clampCenter(rectMidX(rect), width, getViewport().width);
      if (Math.abs(x - current.x) > REPOSITION_EPSILON_PX) tip = { ...current, x };
    });
  }

  function showTipFor(el: HTMLElement, delay: number = TOOLTIP_DELAY_MS) {
    if (!latch.guard() || !ownsTarget(el)) return;
    let label: string;
    try {
      label = el.dataset.tip ?? "";
    } catch {
      // A detached target has no tip to show.
      return;
    }
    // An empty bubble is no tip.
    if (!label.trim()) return;
    if (typeof el.closest === "function" && el.closest("[inert]")) return;
    // Unlink the previous target when switching: otherwise it holds
    // aria-describedby pointing at a gone/foreign tip.
    if (tipTarget && tipTarget !== el) unlinkTarget(tipTarget);
    tipTarget = el;
    // Replace, never stack: a pointer that crosses two controls inside one
    // delay window would otherwise show the second tip on top of the first.
    tipTimer.clear();
    if (delay <= 0) {
      placeTip(el);
      return;
    }
    tipTimer.set(() => {
      if (!tipTarget || isDetached(tipTarget)) return;
      placeTip(tipTarget);
    }, delay);
  }

  function hideTip() {
    tipTimer.clear();
    unlinkTarget(tipTarget);
    tipTarget = null;
    tip = null;
  }

  /**
   * The element with a tip that the event happened on. Composed: from inside a shadow root the
   * target is the HOST.
   */
  function tipTargetFrom(e: Event): HTMLElement | null {
    return composedElementFromEvent(e)?.closest?.("[data-tip]") as HTMLElement | null;
  }

  /**
   * Move the tip to `el`. With nothing there, a pointer that left hides it (`hideOnNull`), while a
   * focus that moved to something without a tip says nothing about the open one.
   */
  function retargetTip(el: HTMLElement | null, delay: number, hideOnNull: boolean): void {
    // The load-bearing line: it keeps a pointer crossing WITHIN one control from
    // restarting the delay, and it makes null-vs-null a no-op in both callers.
    if (el === tipTarget) return;
    if (!el && !hideOnNull) return;
    hideTip();
    if (el) showTipFor(el, delay);
  }

  /** Whether the event is on the tip itself, or on the strip bridging it to its control. */
  function holds(e: Event): boolean {
    return composedElementFromEvent(e)?.closest?.(`#${TIP_ID}`) != null;
  }

  function onDocPointerOver(e: PointerEvent) {
    // Touch has no hover: a tap can otherwise schedule a tip that fires
    // after the tap already activated the control.
    if ((e as PointerEvent).pointerType === "touch") {
      hideTip();
      return;
    }
    // The tip stays up with the pointer on it (WCAG 1.4.13).
    if (holds(e)) return;
    retargetTip(tipTargetFrom(e), TOOLTIP_DELAY_MS, true);
  }

  function onDocPointerDown(e: PointerEvent) {
    if ((e as PointerEvent).pointerType === "touch") lastTouchPointerDown = Date.now();
    hideTip();
  }

  /**
   * Escape hides the tip and prevents nothing, so a panel below still closes on it. The press is
   * claimed from the kit, so a dialog around the editor waits for the next one; for that,
   * `doc-listeners.ts` binds this in the capture phase.
   */
  function onDocKeyDown(e: KeyboardEvent) {
    if (e.key !== "Escape" || !tip) return;
    claimEscape(e);
    hideTip();
  }

  function onDocFocusIn(e: FocusEvent) {
    // A tap that just activated a control must not flash its tooltip on
    // the focus that follows, so focus inside the quiet window is silent.
    if (Date.now() - lastTouchPointerDown < TOUCH_FOCUS_QUIET_MS) return;
    // At once: a keyboard user should not wait for the hover delay.
    retargetTip(tipTargetFrom(e), 0, false);
  }

  function onDocFocusOut(e: FocusEvent) {
    // Where the focus went, not the event's own target, which is always inside. `null` is a real
    // departure, and `contains` can throw for a node of another document.
    if (!tipTarget) return;
    const next = asNode(e.relatedTarget);
    let inside = false;
    if (next) {
      try {
        inside = tipTarget.contains(next) || isContainingShadowHost(next, tipTarget);
      } catch {
        // Unreadable containment: treat it as a departure, which is the
        // recoverable answer — the tip hides and the next hover re-shows it.
        inside = false;
      }
    }
    if (inside) return;
    // Deferred: Chrome also fires `focusout` while Svelte is removing the
    // focused control, and state may not be written inside that teardown.
    const leaving = tipTarget;
    queueMicrotask(() => {
      if (latch.guard() && tipTarget === leaving) hideTip();
    });
  }

  function destroy() {
    latch.close();
    hideTip();
    tipTimer.destroy();
  }

  return {
    get tip() {
      return tip;
    },
    get tipId() {
      return TIP_ID;
    },
    /** For the tests. */
    showTipFor,
    hideTip,
    holds,
    reclampTip,
    onDocPointerOver,
    onDocPointerDown,
    onDocKeyDown,
    onDocFocusIn,
    onDocFocusOut,
    destroy,
  };
}

export type TooltipState = ReturnType<typeof createTooltipState>;
