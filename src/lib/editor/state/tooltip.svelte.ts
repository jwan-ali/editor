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
  // `$state.raw`, not `$state`: replaced wholesale (a fresh literal in
  // `showTipFor`, a spread in the sub-pixel x nudge) and never mutated
  // field-wise. `TooltipOverlay` reads it inside an `{#if}` and keys off the
  // reference, which still changes on every replacement.
  let tip = $state.raw<{
    label: string;
    kbd: string | null;
    x: number;
    y: number;
    below: boolean;
  } | null>(null);
  // `createTimeout` — see `state/defer.ts`. The delay here is either the hover
  // delay or the touch-quiet window, and both are armed and disarmed through
  // this one handle rather than by writing an id and clearing it by hand.
  const tipTimer = createTimeout();
  const latch = createLatch();
  let tipTarget: HTMLElement | null = null;
  // Touch-tap focus must not flash a tip after the tap already activated
  // the control: a tap fires pointerdown → focus, and the focus path shows
  // immediately (delay 0). Remember the last touch pointerdown so focus
  // within the tap window stays silent. Mouse/keyboard unaffected.
  let lastTouchPointerDown = 0;

  const TIP_ID = `ed-tip-${++tooltipUid}`;

  function ownsTarget(el: HTMLElement): boolean {
    const root = opts.getRootEl?.();
    if (!root) return true;
    try {
      return root === el || root.contains(el);
    } catch {
      // Benign by construction: `contains` on a node from a torn-down tree
      // (or a different realm, which this module supports) throws. Failing
      // to prove ownership means NOT owning it, which is the answer the
      // caller acts on safely — and a throw here would escape a
      // pointerover handler with nothing to report it.
      return false;
    }
  }

  function setDescribedBy(el: HTMLElement, tipLabel: string, hasKbd: boolean) {
    try {
      // **A description that RESTATES the name is not a description.** The
      // comparison is against the TIP's TEXT, not the element's own
      // `data-tip`: `TipWrap` splits the pair across two elements — the tip on
      // the `.ed-tbc` wrapper, the accessible name on the inner `<button>` —
      // so the button's own `data-tip` is `null` and a guard that read it
      // would never fire for the enabled control.
      //
      // The `kbd` chip is why the comparison is not a plain equality: the
      // tooltip renders the label AND the shortcut, so a tip whose LABEL
      // matches the name still carries information the name does not.
      //
      // See docs/details/editor-accessibility.md §"An accessible name and the
      // tip that describes it are ONE value, never two writes of one string".
      const name = accessibleNameOf(el);
      if (name !== null && !hasKbd && name === tipLabel) return;

      // **An element that is not in the accessibility tree cannot be
      // described.** Two shapes reach here, and both are wrong to carry a
      // global `aria-*`:
      //
      //  - `role="none"` / `role="presentation"`. `TipWrap` renders the
      //    ENABLED wrapper with `role="none"` on purpose — an element with no
      //    role is `generic`, and a generic box in the path stops a
      //    composite widget's own enumeration (the module's own reason for
      //    using `role="none"` at all). But a global `aria-*` attribute makes
      //    the PRESENTATIONAL ROLE CONFLICT RESOLUTION apply, and the
      //    browser then exposes the element with its implicit role — which is
      //    the `generic` box the role was there to remove.
      //  - `aria-hidden="true"`, which `isExposedToAt` tests as an ANCESTOR
      //    attribute (the subtree goes with it).
      //
      // Neither loses anything: the description reaches AT through the
      // CONTROL — the inner button, or the disabled proxy that IS the
      // control — and that is where the announcement is wanted.
      if (!isExposedToAt(el)) return;

      // Array, not a Set: this runs inside a DOM helper called from
      // pointerover/focusin, never from a render, so a reactive Set proxy
      // would buy nothing — and the list is 1–3 tokens.
      const ids = (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
      if (!ids.includes(TIP_ID)) ids.push(TIP_ID);
      el.setAttribute("aria-describedby", ids.join(" "));
    } catch {
      // Benign by design: the target was detached between the event and
      // this write (a tooltip racing its own teardown, or a host removing a
      // toolbar button). Recoverable-by-design — the tip still shows for the
      // next hover — so no log; what it costs is only the describedby link
      // for an element nobody is looking at any more. A failure here would
      // otherwise escape a `pointerover`/`focusin` handler.
      return;
    }
  }

  /**
   * The element's accessible NAME, for the "does this description restate the
   * name?" comparison.
   *
   * `aria-label` first — it is what every control in this module names itself
   * with — and the trimmed text content as the fallback, because a control
   * that names itself with its own text is the other way a description can
   * duplicate a name. `null` when the element has neither, which is a
   * different answer from an empty one: there is no name to restate, so any
   * description adds something.
   */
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
   * Whether the element is in the accessibility tree — i.e. whether a
   * description on it reaches anybody.
   *
   * `role="none"` / `role="presentation"` and `aria-hidden="true"` are the two
   * ways an element is excluded, and both are handled by the caller refusing
   * to attach a global `aria-*` to them. See `setDescribedBy`'s note for why
   * the presentational role is the more interesting of the two.
   *
   * The `aria-hidden` arm is an ANCESTOR test (`closest`), because
   * `aria-hidden="true"` removes the whole SUBTREE — which is what
   * `TipWrap`'s disabled state does to the wrapped button. `role="none"` is
   * not: it removes only the element's OWN semantics, so a descendant of a
   * `role="none"` element is still in the tree and still needs its
   * description.
   */
  function isExposedToAt(el: HTMLElement): boolean {
    const role = el.getAttribute("role");
    if (role === "none" || role === "presentation") return false;
    try {
      if (el.closest?.('[aria-hidden="true"]') != null) return false;
    } catch {
      // `closest` can throw under a partial DOM polyfill. The SAFE
      // direction here is the one the rest of the module takes for a
      // `closest` it could not run: treat the element as hidden, so no
      // description is attached to a subtree that may not be in the tree.
      // The cost is a missing description on a control nobody can reach
      // anyway — the opposite of the cost of attaching one that IS
      // announced.
      return false;
    }
    return true;
  }

  /** Release THIS surface's token only — the ownership-checked discipline of
   * `menu-dom.ts#setAriaControls`; a snapshot restore reverted descriptions
   * added meanwhile (a host attribute, a second editor's tip). */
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

  // `data-tip` often sits on a wrapper span (Toolbar's `.ed-tbc`, the
  // find toggles) because `disabled` suppresses pointer events on the
  // button itself — but AT focuses the inner button, never the span, so a
  // describedby on the wrapper alone is invisible. Link the inner button
  // too; both links clear together.
  let tipExtra: HTMLElement | null = null;

  /**
   * Attach the tooltip as a DESCRIPTION of the target, and of the control
   * inside it when the target is a wrapper.
   *
   * The tip's TEXT is threaded through rather than read off each element,
   * because `TipWrap` splits the pair across two elements: the `data-tip` is
   * on the wrapper and the accessible name is on the inner button. See
   * `setDescribedBy`.
   */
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
    // Centered x, clamped so the pill never runs off-screen. Width is
    // unknown pre-render — estimate from the label + kbd chip lengths
    // (capped at `TOOLTIP_MAX_WIDTH_PX`); the overlay re-clamps from
    // the measured width on the next frame. Weights live in placement.ts.
    //
    // **The `dataset` read is guarded, and `tipTargetFrom` is why.** Its
    // `closest('[data-tip]')` result is CAST to `HTMLElement`, and a match need
    // not be one: a `math` element carries `data-tip` and has no `dataset` at
    // all, and neither does any `Element` reached from another realm — so
    // `el.dataset.tip` is a `TypeError` thrown straight out of a
    // `pointerover`/`focusin` handler, with no status row and no log.
    let label: string;
    let kbd: string | undefined;
    try {
      label = el.dataset.tip ?? "";
      kbd = el.dataset.kbd;
    } catch {
      // Benign by design: a target whose attributes cannot be read has no
      // label to show, so the tip simply does not appear for it. Recoverable —
      // the next pointer event over a readable target shows that one — and no
      // log, because what is lost is a hover hint and nothing else.
      //
      // Deliberately NOT `hideTip()`: nothing here says the tip that is
      // already open is wrong, only that this one cannot be placed, and
      // hiding would retire a valid tip for an unrelated element's sake.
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
    // The tip's own text, threaded into the description gate. `label` is the
    // rendered tip text and `kbd` is the chip beside it, and the two together
    // are what the reader hears — so the "does this restate the name?"
    // comparison has to see both.
    linkTarget(el, label, Boolean(kbd));
  }

  /** Post-render correction: the overlay reports its measured width and
   * the center re-clamps through the same primitive (no-op when the
   * estimate already landed). Called from TooltipOverlay's effect.
   *
   * **The whole body is `untrack`ed, and that is the contract rather than a
   * detail.** The one production caller is `TooltipOverlay`'s post-render
   * effect, whose dependency list is deliberately `tipKey` ALONE — "a
   * different tip", not "the tip object moved". Nothing here may widen it: a
   * synchronous call in an effect body contributes its OWN reads to the
   * dependency set, so the `const current = tip` below would join `tip` to a
   * set whose only member is meant to be the primitive key.
   *
   * The observable cost of widening it is a write from OUTSIDE the effect:
   * `showTipFor` replaces `tip` with a fresh object for the same
   * (label, kbd) pair, which leaves `tipKey` unchanged, so `tip` on the list
   * is the only reason that re-show would re-measure a pill whose text and
   * size had not moved. `retargetTip` reaches it on every pointer move that
   * re-resolves to the same control. Measured in `TooltipOverlay.dom.test.ts`:
   * 2 reads untracked, 1 tracked.
   *
   * The `untrack` belongs HERE rather than at the call site because this
   * function owns the decision "I read `tip`, but my caller must not depend
   * on it" — spelled as a call-site `untrack` it is a detail of one
   * component, and a second caller would have to rediscover it. Writing
   * `tip` inside an `untrack` is still a real write; only the READ is
   * de-tracked, which is what was wanted. */
  function reclampTip(measuredWidth: number) {
    untrack(() => {
      const current = tip;
      const target = tipTarget;
      if (!current || !target || isDetached(target)) return;
      if (!Number.isFinite(measuredWidth) || measuredWidth <= 0) return;
      const rect = target.getBoundingClientRect();
      const width = Math.min(measuredWidth, TOOLTIP_MAX_WIDTH_PX);
      const x = clampCenter(rectMidX(rect), width, getViewport().width);
      // `REPOSITION_EPSILON_PX` (placement.ts): a re-clamp that lands within
      // half a pixel of the current value must not replace the object, or
      // every resize/scroll frame re-rendering the pill for nothing.
      if (Math.abs(x - current.x) > REPOSITION_EPSILON_PX) tip = { ...current, x };
    });
  }

  function showTipFor(el: HTMLElement, delay: number = TOOLTIP_DELAY_MS) {
    if (!latch.guard() || !ownsTarget(el)) return;
    // The same guarded `dataset` read `placeTip` documents below, and on the
    // SAME handler path — which is why it is guarded here too: guarding only
    // the function that consumes the attributes would leave the throw on the
    // line above it.
    let label: string;
    try {
      label = el.dataset.tip ?? "";
    } catch {
      // Benign by design: an unreadable target has no label, so there is no
      // tip to show for it. Recoverable — the next pointer event over a
      // readable target shows that one — and no log, because what is lost is
      // a hover hint and nothing else.
      return;
    }
    // Empty labels (a bare data-tip="" or a kbd-only marker) would render
    // an empty bubble — skip them instead of flashing chrome. Inert
    // ancestors (pre-mount toolbar) never show tips.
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
   * The `[data-tip]` ancestor of whatever the event happened on, or `null`.
   *
   * The composed `closest()` walk is the whole reason this is a function: inside
   * a shadow root the ambient read would return the shadow HOST, which carries no
   * `data-tip`, and both the hover and the focus path would silently stop finding
   * tips. Written out in both, that is how one of them gains a fix
   * the other did not.
   */
  function tipTargetFrom(e: Event): HTMLElement | null {
    return composedElementFromEvent(e)?.closest?.("[data-tip]") as HTMLElement | null;
  }

  /**
   * Move the tip to `el`, or hide it when there is nothing to point at.
   *
   * `hideOnNull` is a real difference between the two callers, not a
   * convenience:
   *
   *   - pointerover with no `[data-tip]` under it means the pointer left every
   *     tip-bearing element, so the tip must go. The hover path gets this for
   *     free: `el === tipTarget` compares two nullables, so null-vs-target fell
   *     through to the hide.
   *   - focusin with no `[data-tip]` under it means focus moved to something
   *     that simply has no tip, which says nothing about whether the visible one
   *     is still the right answer.
   *
   * So the difference is a named argument at the call site rather than two
   * functions that happen to diverge.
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
   * Escape dismisses the visible tip.
   *
   * No `preventDefault` and no `stopPropagation`: an open panel or menu behind the tip
   * still gets its own Escape arm. The press IS claimed from the kit, as the kit's own
   * tooltip does, so a dialog or drawer around the editor takes the next one. The claim
   * has to come before that dialog's `document` listener, which may be the older one,
   * so `doc-listeners.ts` binds this one in the capture phase.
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
    // Keyboard focus shows immediately (hover keeps the delay): waiting 450ms
    // after Tab leaves keyboard users without feedback — and showing the
    // previous target until the new delay elapsed reads as the tooltip being
    // stuck.
    retargetTip(tipTargetFrom(e), 0, false);
  }

  function onDocFocusOut(e: FocusEvent) {
    // **`relatedTarget`, not the event's own target.** This handler is bound on
    // `document`, so a `focusout` reaching it bubbles from a descendant of
    // whatever is losing focus — which makes a test on the target true for
    // every event that can arrive here. `relatedTarget` is where focus moved
    // TO, the one thing that tells "roving between two controls in this
    // target" from "focus genuinely left it"; it is the same read
    // `bubbleFocusLatch` and `ImageStatusRow.onStatusFocusOut` make.
    //
    // `asNode`, not `instanceof Node`: a cross-realm node fails the constructor
    // test, and a `null` (focus going nowhere, or to browser chrome) is a real
    // departure rather than an unreadable one. The `contains` is guarded
    // because a foreign-realm argument can throw, and this runs inside a
    // document-level event handler with no status row to report into.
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
    // Latch like the other timer-owning states (toolbar, bubble, upload):
    // a `showTipFor` reaching a destroyed tooltip would otherwise re-arm
    // the timer and re-attach `aria-describedby` to a dead component.
    // `createTooltipState` is an `internals` rewire seam, where the
    // teardown order is the host's problem, not ours.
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
    /**
     * The rewire seam for a host whose own controls carry `data-tip`. In this
     * module the two internal call sites (the document `pointerover` handler
     * and the focus path) are the only callers, so nothing in the repo reaches
     * it by name — but `TooltipOverlay` is a component a host can replace, and
     * a replacement that wants the module's ownership scoping, the
     * `data-theme` clone and the 500 ms touch-quiet window would have to
     * re-derive all three.
     */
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
