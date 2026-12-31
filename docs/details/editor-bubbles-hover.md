# Editor bubbles: hover and tooltips

`state/hover.ts`, `state/tooltip.svelte.ts` and `components/TooltipOverlay.svelte`. Targets and the
bubble slot are in [editor-bubbles.md](editor-bubbles.md).

## The hover tracker (`state/hover.ts`)

**After a SUCCESSFUL fire the target is kept**, so a pointer resting on a link does not re-fire
`openMenu` on every `showDelay`. **Every ABORTED fire releases it** (one `abort()` closure), or the
next move over the same link would find it already tracked and hover-open would be dead until the
pointer left.

`hover.dom.test.ts` covers this with the form opened DURING the delay; with it open beforehand no
timer is armed and the test cannot fail.

**The grace-close hit test is coalesced; the window `pointermove` is not.** The `pointermove` guards
are cheap, while `elementFromPoint` forces layout, so the probe is queued once per frame and only
while a link or image bubble is open. A frame of latency is free before a 120 ms grace timer.

**The probe asks the composed element first, and hit-tests only for the NEGATIVE answer.** An
element already known to be on the card needs no layout read; "outside" needs the hit test, where
z-order and shadow retargeting decide. `clearTimers` cancels the pending frame.

**The composed element is resolved at SCHEDULE time**: `composedPath()` is empty once dispatch ends
([editor-audit-lessons.md](editor-audit-lessons.md) §22). Tests need a real composed event handled
during dispatch, and a rAF stub, since sinon's fake rAF never fires under `advanceTimersByTime`.

**The fire-time `elementFromPoint` hit-tests through `getContainerEl()`**, never the
ambient document: inside a shadow root the ambient lookup returns the shadow _host_,
which the link does not contain, so `el.contains(under)` is false and both callers invert
their decision — hover-open suppressed and a grace close armed on the bubble the pointer
is sitting on.

**The cheap container gate answers only the OPEN half.** `onWindowPointerMove` runs a
cheap reject FIRST, because this listener is on `window` and `composedPath()` + two
`closest` walks per event is real money for a pointer over the host's own chrome. The
gate returns early for a pointer outside the container — but only after `clearHover()`,
and it must still run **`graceCloseHoverMenu`**. A hover-opened bubble is open precisely
because the pointer IS on the card, so a move off the card is the clearest possible "not
on it" signal; returning first stranded the bubble until a click, Escape or scroll.

## Tooltips

Tooltips link via `aria-describedby` (unique `ed-tip-N` ids) — including the inner button
when `data-tip` sits on a disabled wrapper span — and show immediately on keyboard focus
(hover keeps the delay). Touch taps never schedule a tip (touch `pointerover` hides
instead) and tap-driven focus stays silent for 500 ms, so a tap that just activated a
control does not flash its tooltip afterwards.

**Tooltip ownership is scoped to the editor wrapper**: foreign `data-tip` targets are
ignored, and the previous target's pre-existing `aria-describedby` tokens are preserved
while the temporary token is removed. `state/tooltip.svelte.ts` keeps the
`TOUCH_FOCUS_QUIET_MS` quiet window (the constant itself lives in `placement.ts`, with
the other geometry numbers) and `TooltipOverlay` re-clamps after render (the first
measurement happens before the tip has a size).

**A description that restates the name is not added.** See
[editor-names-and-tips.md](editor-names-and-tips.md#the-tooltips-description-must-not-restate-the-name).

**The post-render re-clamp is `untrack`ed, and the effect depends on `tipKey` ALONE.** `tipKey` (the
label and the `kbd` chip, as a primitive) says which tip is shown, so a reposition of the same tip
does not count as a change. `reclampTip` reads and writes `tip`, so the store `untrack`s its own
body; otherwise every re-resolve of the same control would force a second layout read. It belongs
in the store, so that a second caller cannot forget it.
