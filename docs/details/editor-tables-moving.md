# Editor tables: moving a band

Reordering rows and columns, by drag or keyboard. The handles are in
[editor-tables-handles.md](editor-tables-handles.md).

## The gesture's transport

The gesture is `createBandDrag` (`state/band-drag.svelte.ts`). It owns the gesture's state
(`drag`, `dragTarget`, `dragging`, the suppressed click) and its methods (`arm`, `move`,
`release`, `cancel`, `abort`, `end`, `moveByKeyboard`), and touches the surface only through
callbacks. The exits it ends a move through (`dropHandles`, `resumeBand`, `focusDocument`,
`markStale`) stay in `state/table-band.svelte.ts` with the focus latch they respect. They are
passed as the real functions, because the teardown fence counts their call sites;
`state/band-drag.dom.test.ts` drives the store without a component.

A handle is two gestures over one button (click opens the bubble, drag reorders), and the drag
needs three exits: `pointerup`, `pointercancel` and `window` `blur`, since a release outside the
page reaches neither of the first two.

**Escape is the user's own exit** (`abort`). Nothing moves, and the click that the release still
fires on the captured handle is swallowed. Both handle kinds carry the kit's `data-no-swipe`, so
a sideways drag on a column handle does not swipe a host `Drawer` shut.

**A `pointercancel` is scoped to the gesture it cancels.** The listener is on the window, so it
sees every cancelled pointer on the page — a touch scroll, a host widget losing capture — and a
cancel with NOTHING armed is not this surface's gesture. The handler requires an armed `drag` with
a matching `pointerId` before it ends anything, and it releases the pointer's hover CLAIM
(`releasePointerClaim`) rather than only clearing the overlay: `hoveredTableEl` suppresses the
caret path, and a cancelled touch sends no further move to clear it.

**A failed move is REPORTED, and only the chunk load is a fault.** `moveBandTo` answers `false` for
a geometry refusal and REJECTS only when its `@tiptap/pm/tables` chunk cannot load, so
`commitDrop`'s catch is reachable. The keyboard move goes through the same `commitDrop`.

`arm` takes `setPointerCapture` on the button, which keeps every
move and the release addressed to the handle after the pointer leaves its 24px
hit box (and after a drop re-renders the band). The browser releases the capture
on up/cancel, so there is no matching release call to forget. `.tbl-handle`
carries `touch-action: none` for the same gesture: without it a touch drag is a
scroll as far as the browser is concerned, which claims the pointer and fires
`pointercancel` before `DRAG_THRESHOLD_PX` can be crossed.

**Window blur is a FOCUS exit too, so it releases the latch.** It is the one
teardown where the focused handle's `focusout` may never arrive, and
`clearHandles` refuses while `focusedHandleKey` is set — the teardown would be a
no-op in exactly the state it exists for, pinning every later band behind a
button that no longer has focus. `onWindowBlur` nulls the latch before the
guarded clear.

## Moving a band

**A band moves two ways, and both go through `moveBandTo`.** The drag on a handle and the four
band actions — `moveRowUp`/`moveRowDown`/`moveColumnLeft`/`moveColumnRight`, one-step wrappers
around it — dispatch `moveTableRow`/`moveTableColumn` from `prosemirror-tables`. tiptap's table
extension has no move command, so this is the one place the module needs that package. The four
actions are also the KEYBOARD path: the drag is pointer-only, so the band bubble is what makes
the capability reachable without one.

**Alt+Arrow on a focused handle is the direct keyboard path.** The handle button takes
`Alt+ArrowUp`/`Alt+ArrowDown` on a row handle and `Alt+ArrowLeft`/`Alt+ArrowRight` on a column
handle (exposed with `aria-keyshortcuts`), and dispatches the SAME `moveBandTo` the drag commits,
announcing the drag's own `messages.bandMoved`/`messages.actionFailed`. A destination outside the
grid is checked first: `moveBandTo` clamps and answers `true`, so without the bounds check the
first row's Move up would announce a move that did not happen. The edge therefore announces
`messages.bandEdge(side, 'start' | 'end')` and returns — the band preview is paint, so a silent
no-op is indistinguishable from a key that never arrived at the button.

**The keyboard move keeps the band, and keeps focus on it.** A move re-renders the handle set, so
`commitDrop`'s `keepBand` arm releases the focus latch (the old key is gone), rebuilds the set
around the selection with `syncHandlesFromCaret` and focuses the matching handle after `tick()`. A
pointer resting on a table owns the band, so that case takes the pointer teardown instead.

**The rebuild ignores `focusout`.** Chrome fires it on a focused button as the button is removed;
read as the user leaving, it dropped the rebuilt set and left focus on `<body>`. happy-dom does not
fire it, so the test emulates it.

**The dispatch is `pos`-based, not focus-based.** The insert/delete/header commands focus the
band's cell first (`focusCellAt`) because the chain method acts on the caret. A move names its
table position instead — the document position of a cell in the SOURCE band, handed to the
command's `pos` option — so there is no focus side-effect to undo, and the selection the command
leaves behind is the moved band.

**An off-grid destination is a NO-OP SUCCESS.** `source`/`target` are clamped to the grid, so
Move up on the first row and a drag above the table both return `true` and dispatch nothing. The
band is not stale, and announcing "Action could not be completed" for a user who found an edge
would be a lie that also tears the bubble down.

**The move commands are `async`, because the package is imported ON DEMAND.** `table-commands.ts`
is statically reachable from the eager barrel (`index.ts` → `menu-config.ts` → here), and a
static value import of a `@tiptap/*` package there would pull the whole tiptap graph into the
chunk every host page loads — the deferral `surface.dom.test.ts` fences. So the first move pays one
`import('@tiptap/pm/tables')` and every later one reuses it. `BandCommand` is therefore
`boolean | Promise<boolean>`, and the band bubble settles the promise through
`runSettled`, the ladder every other action uses.

**The DRAG is threshold-gated over the same button as the click.** A press arms it, 4px of
movement activates it (and closes an open band bubble, which would otherwise freeze the pointer
path), and the release commits. The drop band is the SAME `.tbl-preview` element the hover path
paints, written through `setPreview` — one overlay, one writer — and the hover path is held off
for the duration by the `bandDrag.active` guard at the top of `onPointerMove`.

**One POINTER owns a drag, and the `pointerId` is what says which.** The transport is
window-level (`pointermove`/`pointerup`/`pointercancel`), so without ownership every pointer
steers the drop band and every release commits it — and on a touchscreen a two-finger scroll is
two pointers, which made scrolling a table a way to reorder a row. `arm` records
`e.pointerId` and refuses a press from a DIFFERENT pointer while one is armed (the same pointer
re-arming is allowed, which is how a press whose release was lost recovers); `move`,
`release` and `cancel` ignore any other pointer's event rather than ending the
gesture — and, for `pointercancel`, an event that arrives with no gesture armed at all.

**A live drag is VISIBLE, and it is one flag.** Crossing the threshold sets `dragging`, which
adds `is-drop` to the preview and `is-dragging` to the carried handle. Without them the only
feedback was the same accent tint the hover path paints, so "over this band" and "this band is
moving here" looked identical — and the handle, which the pointer leaves on the first move,
collapsed from a band-length mark back to a tick because every other expanded state is
`:hover`/`:focus-visible`/`.is-open`. The styling is `.tbl-preview.is-drop` (dashed 2px, heavier
wash) and `.tbl-handle.is-dragging` (`grabbing`, and it is in the expansion `:is()` list).
`dragging` is the gesture's ONLY reactive edge: `drag` holds the geometry and stays plain, so
the class cannot outlive the press — `end` is the single reset and every exit path (release,
`pointercancel`, menus off, no table, editor gone) already runs it.

`dropTargetIndex` answers the band under the pointer. The row axis scans row RECTS, because a
row covered by a `rowspan` owns no cell of its own and the hit test would name the row its
COVERING cell starts in. The column axis takes the hit test and answers `null` for a gap between
cells, which keeps the previous target rather than snapping to an edge. A completed drop calls
`dropHandles()` — the buttons still name the pre-move indices — then reclaims focus, and announces
BOTH outcomes: `messages.bandMoved(side)` for a commit and `messages.actionFailed` for a refusal. A
release with no target at all (the pointer left every band) is a CANCEL — the band is torn down and
focus reclaimed with no failure sentence, because nothing was attempted. The
success half matters because "the row moved" cannot be observed with a screen reader.

**The DESTINATION is announced too, as it changes.** `is-drop` is a painted div, so the only way
to follow a reorder would otherwise be to see it. `move` calls `announce` with `messages.bandDropTarget(side, index)`
whenever `dragTarget` changes value, which debounces it by the compare rather than by a timer:
one sentence per band crossed, silent while the pointer moves inside one.

**A scroll or resize ENDS the drag**, before the overlay is torn down, so that the release is a
no-op rather than a failed move.

**The keyboard open's focus move is a CANCELLABLE frame.** The bubble's first row renders on the
state flush, so the move is a next-frame read; it goes through a `createRafCoalescer`
(`focusFrame`, `reschedule` = latest wins) rather than a bare `requestAnimationFrame`, and
`closeBubble` and teardown cancel it. Without that, a bubble closed in the same frame still landed
focus on the surface it had just dismissed.

**The click that ends a drag is suppressed.** `onHandleClick` refuses a click matching the
handle the drop just finished with (`suppressedClick`, consumed by `swallowsClick`), and the flag is cleared by the next
press — so a drag released off the button, which fires no click there, cannot swallow a later one.
A keyboard activation (`detail === 0`) is never that release, so it clears the flag and falls
through to the bubble instead of being swallowed by a previous drag.
