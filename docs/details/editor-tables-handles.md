# Editor tables: the row and column handles

The handle set, the preview band and the band bubble. The shared surface and the cell grid are in
[editor-tables.md](editor-tables.md).

## Handle set vs preview band

**`TableHandles` has two writers of the handle set and one writer of the preview band**, and
each keeps its one discipline:

- `prev` into `computeHandles`, so that a same-cell keystroke returns the identical array. **The
  identity test is on the OUTPUT**: the four `x`/`y` values as well as `row`/`col`, or a cell that
  grew under an unchanged index would leave the handles behind the preview band.
- `setPreview`, which owns the `preview` value-compare — so a fresh `targetBandRect` object
  does not invalidate the overlay for geometry that did not move.

**The identity test compares the RECTS EXACTLY.** `REPOSITION_EPSILON_PX` is a threshold for
re-clamping floating surfaces; here a tolerance would leave a handle off the row it names, and a
new array is made only when something moved.

**The band follows the HOVERED table, with the caret's table as the fallback.**
`handlesTableEl` is the table the handles and their preview belong to, and it is chosen per
pointer move: the pointer's own table wins, and the caret's table is the fallback for a
move whose target carries no table (a synthetic window-target dispatch, or the pointer
resting on non-table content). That is what makes a multi-table document work — the
handles belong to the table under the pointer, not to whichever table the caret was last
in. `caretTableEl` is the fallback's source, and it is read for LIVENESS, not for
identity: see [The cell grid](editor-tables.md#the-cell-grid).

**The POINTER owns the band, and the caret path yields.** `hoveredTableEl` is the pointer's table,
written only by the pointer path and refreshed on every move, including one that finds no table,
which releases it. `handlesTableEl` is the band. The caret path returns early while
`hoveredTableEl` is set, or one keystroke would move the handles off the table under the pointer.
The claim is released when the pointer leaves the editor.

**`bandLiveForPointer` says the pointer produced the band on a CELL HIT**, which lets
`onHandleFocusOut` drop a band the pointer has left. It is written below `pointerToCell`, and every
teardown arm of `onPointerMove` resets it, or a focused band is stranded when a keyboard user tabs
off it.

**A hovered or focused handle button previews ITS OWN band.** The pointer-move path only
ever previews the hovered cell's ROW band, so the column band could never be previewed
without `previewHandleBand` — it resolves the band for the handle the button represents.
Leaving the button restores the row preview, and moving back over the cells recomputes it
anyway.

**That hover/focus preview is coalesced to one frame; the pointer-move preview is not.** Moving
between two handle buttons fires `mouseleave` and `mouseenter` in one frame, and only the last
band can be seen, while a frame of lag on pointer moves would trail the cursor. The frame-time
callback re-reads `handlesTableEl`, since the handles can be dropped in between
([editor-audit-lessons.md](editor-audit-lessons.md) §22).

`setPreview` is the one writer of the band. A `null` band is a real answer (a deleted row, a column
past the grid) and it CLEARS the preview.

`onSelectionUpdate` fires per keystroke inside a table, so that path is hot rather than
incidental. There is deliberately no behavioural test for the churn, and the reason is worth
stating: the template's `{#each}` is keyed, so the DOM nodes are reused either way and the
only real cost is derived invalidation, which jsdom cannot observe. The POLARITY is
different — it is observable (a band painted over a deleted row), so it is asserted in
`components/TableHandles.dom.test.ts`. The precondition — that `computeHandles` returns the IDENTICAL array for
an unchanged cell, so a `$state.raw` write of it is a no-op — is pinned in
`table-handles.dom.test.ts`.

**The handle's PAINT is a pseudo-element, because the mark and the hit target are different
shapes.** At rest the handle draws a small rounded rectangle whose centre sits ON the table
border — half over the cell, half outside it — and hovering, focusing or leaving its band
bubble open THICKENS it and runs it the length of the band: a bigger rectangle, never the
square the hit box is, because a full square read as a second control rather than as a grip
on a band. The button itself paints nothing and stays wholly outside the table, so the idle
mark's few px of overhang is the only overlap with cell content, and the hit target stays the
WCAG 2.5.8 square a thin mark cannot be. There is no grip glyph in the mark: a few-px-wide
rectangle has no room for one, so the button's only content is its `aria-label`.

Three arms keep the states honest, one per environment that cannot hover or cannot paint a
background: `(pointer: coarse)` paints the whole box (no hover to grow the mark with);
`forced-colors` repaints the mark in `Canvas` / `CanvasText`, because a background on a
`::before` is exactly what the adjustment erases; and the `prefers-reduced-motion` blanket
names `::before` explicitly, since `transition-*` is not inherited and the wrap's `*` would
leave the size transition at full duration.

Handles materialise from `syncHandlesFromCaret` as well as from pointer movement, so the
table UI is reachable with no pointer involved — and the handle buttons are ordinary tab
stops with a keyboard path of their own. A handle therefore exists only while the pointer
rests on a table band, but nothing about it is pointer-only.

**Every teardown arm on the pointer path calls `clearHandles()`**, `!ed` included. An open band
(`openHandle`) is a deliberate FREEZE instead.

**A scroll closes the overlay only when it can move the table**: `scrollMovesContainer` accepts the
page and the editor's own container, since the window's capture listener sees every scroller.

**While a handle holds focus the set is not replaced by one without it.** The `{#each}` keys on
side and index, so a replacement would destroy the focused button, drop focus to `<body>` and,
since a removed element need not fire focus events, leave the latch set for good. `replaceHandles`
refuses, marks the band stale, and `onHandleFocusOut` drops it.

**And a focus move may not drop the set while focus is moving INSIDE it.** Tab is the one gesture
where leaving and entering are one move: the browser reports the handle it is leaving _before_
focusing the next one, so an unconditional drop would unmount the button about to receive focus and
leave the latch set for good.
`onHandleFocusOut` therefore asks `relatedTarget` first and returns when focus is landing on the
overlay's own chrome (`isOverlayChrome`, the same predicate every other arm uses) — the band is
still the one being used, so nothing is stale about it, and the sibling's `focus` re-takes the
latch from there.

**The listener is `focusout`, not `blur`**: `relatedTarget` is defined for `focusout`, and WebKit
does not carry it on `blur`. Svelte delegates the event, so tests dispatch it with
`bubbles: true`. `TableGrid` clears its roving cursor from `onfocusoutcapture` for the same reason.

**The band bubble measures again when the button SET changes, not only when it opens**, through its
[`contentKey`](editor-tables.md#the-shared-bubble).

`deleteTable` focuses the handle's table first, so multi-table pages delete the right one.

**`TABLE_BAND` is ONE record for the band question, and it lives beside the commands it
names.** The band question — which configured action ids belong on the row bubble and
which on the column bubble — has one answer, so a list per consumer is four chances to
answer it three times. Each entry holds its `label`, its `icon`, the `side`
(which is the band, with `deleteTable` and `mergeOrSplit` as the band-less entries) and the
`command`, so `contextMenuRegistry` builds its table rows from the record instead of listing the
actions again. It lives in `table-commands.ts` rather than in `TableHandles.svelte`
because `ContextBubble` — the other surface that renders these actions and their
`aria-pressed` — reads it too. `headerAxisFor` is derived from the same record rather
than naming the two header ids again.

**KEY ORDER IS THE MENU ORDER.** `editorMenus.table.edit` is `Object.keys(TABLE_BAND)`,
and the resolved list is what the bubble renders top to bottom — so this record, not a
list elsewhere, is where a row is inserted. `mergeOrSplit` sits before `deleteTable`
(merge/split the caret's cells, then delete the table); moving it changes the UI, and
`menu-resolve.test.ts` pins the order precisely so that is a visible decision rather than
an accident.

**The band DISPATCH reads the same record, so a band action cannot lose its band.** The
command each id dispatches lives on `TABLE_BAND` beside its `side`, and the band store
calls that command directly — so insert/delete/header-toggle act on the handle's row or
column rather than on whatever the caret happens to sit in. The registry's form of a table action is the same `command` called without a band, which acts on
the caret's row or column.
A second list of band ids — one per consumer — would mean a new band action had to be
added to every one of them, and an action missing from one of them would dispatch
through the shared registry instead, against whatever the caret happened to be in.

**A touch move is a SCROLL, not a hover.** `onPointerMove` returns early for
`pointerType === 'touch'`, AFTER the drag branch — a handle drag is armed on the
handle's own `pointerdown`, so it still needs its moves. A finger over a table
emits a move per frame while the capture `scroll` listener clears the band for
the same frame, so the hover path rebuilt the set and the preview dozens of
times a second (two forced layouts apiece) for geometry the scroll discarded. A
touch TAP is served by the caret path (`selectionUpdate` →
`syncHandlesFromCaret`). `state/hover.ts` bails on touch for the same reason.

**The preview asks for the ROW handle BY SIDE, not by index.** `computeHandles`
returns the pair row-first, but `HandlePosition[]` does not carry that order, so
`handles[0]` would be one reordering away from painting
the column band behind a row handle. `handleFor(handles, 'row')` is the one
lookup, and `sameFields` is the one value-compare for the overlay — beside
`BandRect`, so a fifth field cannot be silently uncompared.

## The focus latch freezes the SET, not the anchors

`clearHandles` refuses while a handle holds focus. The arms that route through it (the resize
observer, window scroll and resize, `menus` emptying) record the refusal, so `onHandleFocusOut`
drops a band that a layout shift has made stale.

**The bubble's latch is released by the CLOSE, not by the unmount.** `closeBubble`
reads `bubble.focused` (that read is what decides whether the close hands the caret
back) and then clears it, because the `{#if openHandle …}` subtree unmounts on the
same write and a removed focused node fires no `focusout`. Left set, a keyboard close —
Escape from inside the bubble — stranded the latch for the rest of the component's
life, so every later close took the `deferDocumentRefocus` branch, including one whose
focus had never been in the bubble. Same rule `dropHandles` follows for
`focusedHandleKey`.

What the latch cannot do is _re-anchor_: the geometry is derived from a cell rect,
and no arm on those paths has one. Recomputing it would mean a second copy of
`computeHandles`' arithmetic, so a frozen band stays frozen until the pointer or
the caret recomputes it — and a keyboard user's band is dropped rather than moved.

## Reaching the handles from the keyboard

The handles render after the document, so Tab order puts them behind it, and Tab inside a table
moves between cells ([Escape first](editor-keyboard.md#escape-then-tab-leaves-the-document) to
leave). `Alt+Shift+T` is the way in: `mount-editor.ts` asks `openTableMenu` first
(merge/split) and then `TableHandles.focusCaretHandle`, which drops any pointer's claim, rebuilds
the set around the caret (a scroll may have dropped it) and focuses the row handle. Tab reaches
the column handle; Enter opens the band bubble.

**Escape returns to the text only after that shortcut.** A clicked handle leaves an idle Escape to
the host, so it can close a dialog around the editor. Someone who got there by shortcut needs a
way back that does not close the dialog.

The `T` also matches on `code` when `key` is not a letter: macOS Option types a symbol.

**Layout shifts re-anchor the overlay.** `reanchorOverlay` is driven by a `ResizeObserver` on the
table and the container and a captured `load`. It compares the table's rect with
`handlesTableRect` within `REPOSITION_EPSILON_PX`, re-reads an open bubble's trigger
(`bubble.reanchor()`) and repaints the preview; with no bubble open it drops the band through
`clearHandles`.

## Action resolution (`table-handle-actions.ts`)

The band's action resolution (the registry walk, the band filter and the unknown-id ledger) is pure
functions of `(menus, handle)`, testable without a table or a DOM. The `$derived` over it stays in
`state/table-band.svelte.ts`: a derivation reading `openHandle` through a getter from another
module goes stale. `menus` is a getter because it is a host prop.

The row/column bubbles list the band's actions from `edit`, filtered by
`addRow*/toggleHeaderRow/deleteRow` vs
`addColumn*/toggleHeaderColumn/deleteColumn`; `deleteTable` renders only when configured.

**A band with no actions cannot be OPENED.** `resolveBubbleButtons` answers `null` when the config
leaves a band empty (`table.edit` narrowed to `mergeOrSplit`), and `onHandleClick` asks it
directly, since the `$derived` still holds the previous handle's answer. Otherwise the handle would
claim `aria-expanded` over nothing and freeze the overlay. The subscription effect covers a host
swapping `menus` under an open bubble.

## The band decline is a NORMAL answer, and it still tears the bubble down

`command(ed, handle.index, tableEl)` answers `false` for a stale band — a row deleted under
an open bubble — and that is this path's **documented normal answer**, not an exceptional failure.
So the decline is a user-facing outcome and is handled like one: it is ANNOUNCED ("Action could not
be completed", the same wording `ContextBubble` uses for its own declines, so the two dispatch
surfaces cannot each invent a phrasing for one failure), it is REPORTED through the module's one
reporting seam (a DEV console line, plus `onEditorError` handlers in production — the seam gates its
own console, so the call site is not gated), and it runs the same teardown the success path runs.

**The teardown is three calls, and every outcome runs all three.** `teardownBandBubble` closes the
bubble, clears the handles and returns focus to the document. `act` calls it before looking at the
outcome.

**The synchronous `focusDocument` is not redundant with the bubble's DEFERRED reclaim.** That one
queues only when the BUBBLE held focus, and this action is dispatched from a handle button, so
`bubble.focused` is false and the synchronous call is the only reclaim. Both go through
`focusEditor`, so there is one policy and the deferred one is a no-op safety net rather than a
second differently-behaving implementation.

A bubble left mounted over a dead band would keep `aria-expanded` and an `aria-controls` nobody
can use. See
[editor-announcements.md](editor-announcements.md#every-dispatch-surface-that-can-decline-says-so-or-says-nothing-at-all).

**A SYNCHRONOUS throw from the command is a decline too**: `runSettled` contains it, reports it and
answers `false`. It does not report a plain `false`, so the decline is reported separately, not
gated on DEV, since the seam forwards it to `onEditorError` in production.

**An ASYNC band action hands the surface back BEFORE it awaits.** A host promise may never settle,
and `openHandle` would keep the overlay frozen. `handle`, `ed` and `tableEl` are captured first,
and a decline is still announced afterwards.

## Band dispatch

A band bubble only ever holds actions from `TABLE_BAND`, so `act` in `state/table-band.svelte.ts` has
two cases: with its table still there, an action runs on the band (`command(editor, index, tableEl)`);
without it, the action declines, which is announced and logged. It never falls back to the caret,
which would run the action on the wrong row.

## Open questions

The band is the module's hottest pointer path (one table-rect read per
`pointermove`, plus a handle-set compare). The geometry has tests but no measured
budget; naming one here — handle sets rebuilt per second of pointer movement — is
what would let the next optimisation be judged rather than guessed.
