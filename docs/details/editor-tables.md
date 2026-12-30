# Editor tables: the handle band, logical columns, and the size grid

Table geometry uses logical columns across colspans, so merged cells do not make
pointer, caret, header, or focus math drift. Four files carry it:
`table-handles.ts` (pure geometry + the band walk), `table-commands.ts` (the commands), `components/TableHandles.svelte`
(pointer choreography) and `components/TableGrid.svelte` + `state/table-grid.svelte.ts`
(the size picker). The two bubble-opening surfaces are built on one store,
`state/table-surface.svelte.ts` (see [the shared surface](#the-shared-surface)), and the band's
reorder gesture is its own store, `state/band-drag.svelte.ts` (see
[the gesture's transport](#the-gestures-transport)).

| File                                               | What it owns                                                                                                                                           |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/lib/editor/table-handles.ts`                  | Logical-column geometry, the band walk, the handle set's identity test                                                                                 |
| `src/lib/editor/table-commands.ts`                 | The band commands, `TABLE_BAND`, the band moves, merge and split                                                                                       |
| `src/lib/editor/state/table-band.svelte.ts`        | Pointer choreography: the handle set, the preview band, the band's target and its bubble's buttons                                                     |
| `src/lib/editor/components/TableHandles.svelte`    | The handle buttons, the preview and the bubble's rows                                                                                                  |
| `src/lib/editor/state/table-cell-handle.svelte.ts` | The merge/split handle: its target, hover + selection sources, focus latch, dispatch (see §Merge and split)                                            |
| `src/lib/editor/components/TableCellHandle.svelte` | That handle's view: the button and its one-button bubble                                                                                               |
| `src/lib/editor/state/band-drag.svelte.ts`         | The reorder gesture: arm, threshold, drop band, commit, the click that follows, the keyboard move                                                      |
| `src/lib/editor/state/table-surface.svelte.ts`     | What both surfaces share: the props, the editor and focus seam, the bubble, the event gates, the editor subscription, the outcome report, the teardown |
| `src/lib/editor/state/table-bubble.svelte.ts`      | The bubble both surfaces open: rect, measured size and flip, `aria-controls`, focus latch, document Escape, close-time refocus                         |
| `src/lib/editor/components/TableBubble.svelte`     | That bubble's view: `BubbleShell` wired to the controller, and the buttons, shared by both surfaces                                                    |
| `src/lib/editor/components/TableGrid.svelte`       | The size picker's view: the 10×10 grid, the typed size form, the two cursors, the pointer-only announcement                                            |
| `src/lib/editor/state/table-grid.svelte.ts`        | The size picker's state: the cursor, the keydown arms, the insert, the teardown latch                                                                  |

## The shared surface

`TableHandles` and `TableCellHandle` take the same props (`TableSurfaceProps`; the cell handle adds
`runAction`) and used to wire them up separately. `createTableSurface`
(`state/table-surface.svelte.ts`) does it once, and each store is built on it:

- **The props arrive as `getProps`**, and are read at each use, so a swapped `menus` or a late
  `editor` is seen. The `menus` default lives here.
- **`listen(handlers)`** subscribes to the live editor for an `$effect`. It wants both `on` and
  `off`, because a handler that cannot be removed would call into an unmounted overlay.
- **`containsEvent` and `isForeignScroll`** are the pointer and scroll gates.
- **`report(ok, declined)`** announces an action's outcome, and logs a refusal.
- **`destroy()`** closes the `alive` latch, which every async continuation asks before it writes, and
  releases the bubble.

What differs stays in each store: which target it names, when its pointer rules rebuild it, and what
a press or a focus move means to it.

## The shared bubble

`createTableBubble` (`state/table-bubble.svelte.ts`) owns the part of a table bubble that
`TableHandles` and `TableCellHandle` each used to write out: the trigger's rect, the measured
width and flip, the `aria-controls` wiring (released on close and teardown), the focus latch
(`bubbleFocusLatchPair`), the document-level Escape (`onDocKeyDown`), the next-frame keyboard focus move, and the refocus-if-the-bubble-held-
focus close. It returns a `placement` — `{ below, top, left, unmeasured }`, or `null` while
closed — which `components/TableBubble.svelte` hands to `BubbleShell`, so the `below`/`top` pairing
against the CSS transform is decided in one place.

`TableBubble` is the view both surfaces render: it takes the controller, a label, the surface's
close and its buttons as `TableBubbleRow`s, and holds the `BubbleShell` and `BubbleButton` wiring
once.

Each surface has a store of its own for whatever names its OWN target: `createTableBand` holds the
band's `openHandle`, `openTableEl` and preview, and `createTableCellHandle` the cell handle's target
and hover cell. The components only render.

**`bubbleButtons` is passed in, not derived there.** A `$derived` that reads state it does not
own does not belong in another module, and the button set derives from `openHandle`. The
controller takes it as `contentKey`, through the surface, read inside its measure effect, so a host swapping
`menus.table.edit` re-measures; the effect also wraps the measure in `observeSize`, because a
label or icon swap resizes the pill without changing its ids. `TableHandles.dom.test.ts` holds
the chain as a shape fence: the store supplies the key, the surface passes it on, and the controller
reads it.

`close()` is not free when already closed (it cancels the focus frame and releases the
trigger), so the per-keystroke and per-scroll callers keep their `isOpen` guard.

`scrollMovesContainer` (`menu-dom.ts`) answers "does this scroll move the container?" for both
surfaces' window listeners.

## The gesture's transport

The gesture is `createBandDrag` (`state/band-drag.svelte.ts`). It owns the gesture's state
(`drag`, `dragTarget`, `dragging`, the suppressed click) and its methods — `arm`, `move`,
`release`, `cancel`, `abort`, `end`, `moveByKeyboard` — and touches the surface only through callbacks:
it closes the band bubble, paints the preview, announces, and ends a move through the handle
set's own exits (`dropHandles`, `resumeBand`, `focusDocument`, `markStale`), which stay in
`state/table-band.svelte.ts` with the focus latch they have to respect. Those exits are passed in as
the real functions, not wrapped, because the teardown fence counts their call sites across
both files; `announce` is passed as a closure because it is a host prop. The module's tests
(`state/band-drag.dom.test.ts`) drive it without a component.

The names below are the store's, not the component's.

A handle is two gestures over one button (click opens the band bubble, drag
reorders the band), and the drag needs three exits. The pointer transport
supplies two — `pointerup` and `pointercancel` — and `window` `blur` is the
third: a release that lands outside the page never reaches `pointerup` and no
`pointercancel` follows it, so the armed gesture outlives its input. `drag`
stays non-null, `onPointerMove`'s first branch (`if (drag)`) keeps the hover
path frozen, and the drop band stays painted until a press with the same
`pointerId`. `onWindowBlur` ends it.

**Escape is the user's own exit** (`abort`). Nothing moves, and the click that the release still
fires on the captured handle is swallowed. Both handle kinds carry the kit's `data-no-swipe`, so
a sideways drag on a column handle does not swipe a host `Drawer` shut.

**A `pointercancel` is scoped to the gesture it cancels.** The listener is on the window, so it
sees every cancelled pointer on the page — a touch scroll, a host widget losing capture — and a
cancel with NOTHING armed is not this surface's gesture. The handler requires an armed `drag` with
a matching `pointerId` before it ends anything, and it releases the pointer's hover CLAIM
(`releasePointerClaim`) rather than only clearing the overlay: `hoveredTableEl` suppresses the
caret path, and a cancelled touch sends no further move to clear it.

**A failed move is REPORTED, and only the chunk load is a fault.** `moveBandTo`
answers `false` for every geometry refusal (a stale band, a detached cell) and
REJECTS only when its `@tiptap/pm/tables` chunk cannot load — the one failure a
caller can name. The plan (indices, source cell, pre-move position) is computed
outside that await and folds to `false`; the chunk load does not, so `commitDrop`'s
catch is reachable rather than decorative. The keyboard move delegates to that
same `commitDrop` instead of repeating its body: the repeat had no catch, so a
chunk failure there was swallowed by `fireAndForget` with nothing announced. A
`false` outcome announces the failure sentence and leaves a DEV breadcrumb, since
the rejection arm above cannot speak for it.

`arm` takes `setPointerCapture` on the button, which keeps every
move and the release addressed to the handle after the pointer leaves its 24px
hit box (and after a drop re-renders the band). The browser releases the capture
on up/cancel, so there is no matching release call to forget. `.tbl-handle`
carries `touch-action: none` for the same gesture: without it a touch drag is a
scroll as far as the browser is concerned, which claims the pointer and fires
`pointercancel` before `DRAG_THRESHOLD_PX` can be crossed.

**A touch move is a SCROLL, not a hover.** `onPointerMove` returns early for
`pointerType === 'touch'`, AFTER the drag branch — a handle drag is armed on the
handle's own `pointerdown`, so it still needs its moves. A finger over a table
emits a move per frame while the capture `scroll` listener clears the band for
the same frame, so the hover path rebuilt the set and the preview dozens of
times a second (two forced layouts apiece) for geometry the scroll discarded. A
touch TAP is served by the caret path (`selectionUpdate` →
`syncHandlesFromCaret`). `state/hover.ts` bails on touch for the same reason.

**Window blur is a FOCUS exit too, so it releases the latch.** It is the one
teardown where the focused handle's `focusout` may never arrive, and
`clearHandles` refuses while `focusedHandleKey` is set — the teardown would be a
no-op in exactly the state it exists for, pinning every later band behind a
button that no longer has focus. `onWindowBlur` nulls the latch before the
guarded clear.

**The preview asks for the ROW handle BY SIDE, not by index.** `computeHandles`
returns the pair row-first, but `HandlePosition[]` does not carry that order, so
`handles[0]` at the two preview writers was one reordering away from painting
the column band behind a row handle. `handleFor(handles, 'row')` is the one
lookup, and `sameBandRect` is the one value-compare for the overlay — beside
`BandRect`, so a fifth field cannot be silently uncompared.

## The grid sets the panel's width

The panel is as wide as its widest part. The typed size form under the grid has `width: 0;
min-width: 100%`, so it adds nothing to that width: it fills the grid's and wraps, with Insert on
a row of its own. A translation with longer words adds a row instead of widening the panel and
leaving space beside the grid.

## The grid's keyboard path, and why the cursor is truncated

Tab from a cell advances into the typed size form. Closing the panel on that Tab
made the form unreachable from the keyboard: focus-on-open lands on cell (1,1),
the form follows the grid in DOM order, and `tableGrid.keys` returned early for
fields only. Anywhere else in the panel Tab is the shared dismissal — the fields
return early, so the submit button is the last stop and closes the slot.

**Only a CELL is a cursor.** `Home`/`End` resolve the focused cell through
`button.ed-tcell`, not `button`: the typed-size form's fields, steppers and submit
button share the panel with the grid, and a key landing on one of them used to fall
through to the hover cursor below — reading its missing `data-row` as "no cursor yet"
and moving focus out of the form and into the grid. A non-cell button now returns
before the jump, because the control owns its own Home/End.

`clampCell` truncates as well as clamps. `TableGrid`'s tab stop is
`cellIndex === activeCellIndex`, so a fractional cursor (`setHover(3.7, 2)`) matches no cell at all and the
grid silently loses its single tab stop.

## `hasSpans` gates every per-row walk

`headerPressedState` asked `cellAtLogicalColumn` once PER ROW, each of which builds its
own `occupied` `Set`, so the column check was O(rows² × cells) — 7,200 cell visits on a
30×8 table and 20,000 on 50×8, counted, for a table with no merged cells anywhere, and it
re-ran per keystroke because the bubble's `headerState` derived depends on
`bubble.current`. One `hasSpans` answer for the whole column now decides between
`cells[col - 1]` (O(rows), no allocation) and the per-row walk: 270 and 450.

**`hasSpans` is deliberately NOT memoised on the element.** A merge changes the cell
count, and `spanned` flips false→true when the user merges cells with no change to the
table element's identity — so an identity-keyed cache goes stale silently and feeds wrong
logical columns into `cellIndices`: a wrong handle, not a slow one. Threading it as a
parameter to `pointerToCell` was rejected too: that has one production caller and it is
the pointer path, which by construction does not know the answer. The accounting is in
this section so the next reader does not re-derive it.

**The scan is not the dominant term on that path.** Every pointer move over a table
already forces a synchronous layout — `tableRect` in `onPointerMove`, then
`cell.getBoundingClientRect()` and `targetBandRect`'s row rect — plus
`cellAtLogicalColumn` → `occupiedColumnsBeforeRow`, which is the same kind of walk. A few
dozen `colSpan`/`rowSpan` property reads next to a forced layout is not the cost that
matters. If the pointer path ever stops forcing layout, the scan is worth revisiting —
and with a merge-aware invalidation strategy, not an identity-keyed one.

`caretCellInfo` is the other per-keystroke / per-dispatch walk: it returns the resolved
`cell` (both callers were re-deriving it) and exposes `cols` as a **lazy** getter, since it
is a full-table walk that no production caller reads. It does still have three independent
callers per frame (the handles' selection sync, the bubble's header state, the bubble's
merge/split probe) and each walks the same document — that one is a real remaining
duplication, left alone because a shared memo has to be keyed on document identity, which
changes on every keystroke anyway.

**`TableHandles`' pointer path is the fourth caller, and it is the one that could NOT be
memoised — which is why the answer got cheaper instead of cached.** It wants "which table
is the caret in" as the fallback for a move whose target carries no `<table>`, and it must
re-derive it every move: that signal is what owns the handle reset, so a cached element
would leave the handles mounted after the caret walked out. `caretTableEl` is the
resolution — the `$from` depth walk, `nodeDOM` and the two `closest` calls of
`caretCellInfo` at O(selection depth), with the rows×cells `hasSpans` scan and the column
index left behind. On a pointer resting over ordinary text that was a whole-table walk per
`pointermove` at 60–120 Hz, handed to `pointerToCell` — which walks `hasSpans` a second
time — and usually discarded because the hit test missed. **Liveness is read BEFORE the
cached element, never instead of it.**

## The span walk resolves columns against the CALLER's table

`occupiedColumnsBeforeRow` takes two things it could derive and does not, because a
derived answer would be a second, independent answer to a question the caller has already
answered:

- **`table` is the caller's table**, not `row.closest('table')`. A re-derived table is a
  second answer to "which table are we resolving columns against", and nothing forced
  the two to agree — so a caller holding table A's element could have the span walk
  silently walk table B. Every caller already has the element in hand, so the parameter
  is free and the disagreement becomes inexpressible. `null` degrades to "no occupied
  columns".
- **`rowIndex` is a parameter**, not a lookup. Both callers already have it, and deriving
  it here would cost an `[...table.rows]` spread plus an `indexOf` on every call — the
  exact allocation the scan path exists to eliminate.

`cellAtLogicalColumn` holds the same rule from the other side: ONE `closest('table')` and
one "no table" answer for the whole call.

## `occupiedColumnsByRow` is the ONE answer

There was a second implementation — a per-row replay that walked the rows above the one
asked about — and **the two disagreed**. The replay advanced its cursor against the
TARGET row's occupied set rather than the current row's, so a row whose predecessor's
rowspan shifted it sideways was placed at the wrong grid column. The staircase that
exposed it is `row0: A(rowspan 2) | row1: B(rowspan 2) | row2: C`: A occupies column 0 in
rows 0-1, so B is pushed to column 1 in row 1 and B's own rowspan claims column 1 in
row 2 — and the replay answered `{0}` for row 2's occupied set, where the answer is `{1}`.

**The consequences were user-visible.** `cellAtLogicalColumn` could not find the cell that
was in the column; `pointerToCell` put the COLUMN HANDLE on the wrong column; and
`focusCellAt` — which the band commands go through — returned false, so `deleteRow`,
`addRowBefore`, `addRowAfter` and `toggleHeaderRow` on that row declined with "Action
could not be completed". `caretCellInfo` reported the wrong column, so
`aria-pressed` was announced for the wrong one.

**A second spelling of an answer is a shared definition not yet written**, and this one
was written twice and drifted — the same argument the module makes about every other
duplicated definition. So there is now ONE walk (`walkOccupiedColumns`), and
`occupiedColumnsByRow` and `occupiedColumnsBeforeRow` are two VIEWS of it: the first
answers for every row in one pass, the second for one row, bounded by the same
`lastRow` parameter.

**The increment is what makes the walk correct.** A row `index` is covered from above when
`index + rowSpan - 1 >= rowIndex`, which is the `lastRow >= index` expiry test. Carrying
each contributing row as a `{ columns, lastRow }` pair and expiring the ones whose
`lastRow` has passed reproduces the per-row answer exactly, in one pass.

**The cursor walk uses the set as of the row being read, not a set that grows as that row
contributes** — and the two are equivalent, because a row's own contributions are always
added at columns BELOW the cursor it has already passed, so they can never trigger the
`while (occupied.has(column))` skip.

**The fence is a TRUTH TABLE, not an equivalence test.** A fence against a second
implementation is only worth anything while the second implementation exists; with one
implementation, an equivalence test is tautological. So `table-handles.dom.test.ts` asserts
the HAND-COMPUTED occupied set for every row of four layouts — including the staircase
above, and including the leading-rowspan, trailing-rowspan and colspan shapes — and the
per-row reader is checked against the batched one for the shape a caller that mixes the
two would hit.

The cost that motivated the split is gone with it: `pointerToCellByScan` reads the sets
ONCE for the whole table rather than per row, so the scan path is O(rows × cells) rather
than O(rows² × cells).

`occupiedColumnsByRow` is exported for its truth-table test, not for a host. Same trade
`resetGrammarMemo` makes.

## Hit testing

`table-handles.pointerToCell` prefers `elementFromPoint` (one rect) and falls back to the
rect scan only when **no hit test exists at all** (`canHitTestFromPoint` in `menu-dom.ts`).
A hit test that runs and misses — a `border-spacing` gap, a `<caption>`, tiptap's
`.tableWrapper`, or a NESTED table where the hit is the inner `td` and
`indexOf(tableEl.rows, rowEl)` is `-1` — reports "no cell" instead of scanning every cell,
because that scan is a forced layout plus rows×cells rect reads on a per-`pointermove`
path.

`canHitTestFromPoint` is load-bearing because "null because nothing was there" and "null
because nothing could look" are different answers that callers act on differently. It used
to be a bare `typeof document.elementFromPoint === 'function'` — the one root
`elementFromPointFor` does NOT prefer. A host polyfilling
`ShadowRoot.prototype.elementFromPoint` alone therefore got a working hit test two lines up
and still paid a forced layout plus rows×cells rect reads on every `pointermove`, to return
the same "no cell".

The rect scan hoists the per-row `occupied`-column set out of the cell loop, skips the span
walk entirely when the table has no `rowSpan`/`colSpan`, and takes an optional pre-read
`tableRect` so the caller does not pay a second forced layout for a rect it already had.

**A hit inside a merged cell resolves to the column under the pointer, not to the span's
first column.** `logicalColumnIndexWith` answers where the CELL starts — right for the cell,
wrong for the handle: with two header columns merged it produced one handle anywhere inside
the span, drawn at the merged cell's midpoint (`rectMidX(cell.rect)`, i.e. the internal
boundary) while naming column 1, so it visibly belonged to neither column and `column 2` had
no handle at all until the pointer reached a row where it owned a cell.

`pointerToCell` therefore resolves the covered column whose band contains `clientX`
(`columnAtX`, nearest-centre when stale layout puts the pointer in no band) and carries that
column's bounds as `CellGeometry.colRect`. Three answers move together: `computeHandles`
centres the handle on `colRect`, `targetBandRect` bands the same column, and the command
dispatches on the same index — so the button, the hover band and the insert/delete cannot
name different columns. Bounds come from the first row that owns the column with a
NON-spanning cell (`columnBoundsWith`): a real table keeps columns aligned across rows, so one
such row is authoritative. When every row merges the column, the bounds are an even slice of
the spanning cell — the one case where the width is a guess, and the honest fallback.

`columnCell` remains the addressable-cell resolver for band focus; `targetBandRect` no longer
uses it, because a cell is not a column band.

**The row axis resolves the same way, and it did not.** `pointerToCell` named a `rowspan` cell's
START row while `computeHandles` drew the row handle at the whole cell's vertical midpoint — on the
border between two covered rows, belonging to neither — so the lower rows of a tall merged cell
could not be addressed from it at all. `cellHit` is now the ONE function both hit tests (the
`elementFromPoint` path and the rect scan) answer through: a `colspan` cell names the column under
`clientX` (`colRect`), a `rowspan` cell names the row under `clientY` (`rowAtY`, bounds from the
`<tr>`'s own rect, which exists for a row whose cells are all covered) and carries `rowRect`, and
`computeHandles` centres the row handle on it. The scan path cannot hit a covered row's area (no
cell of that row lives there); only the hit-test path can, which is the production one.

## Band focus: park the caret where the band is ONE band wide

`prosemirror-tables` acts on the SELECTED CELL'S WHOLE RECTANGLE, so where a band command parks the
caret decides what it acts on. Measured against the real commands on `A(rowspan 2) | B / C`: from
`A`, `deleteRow` removed rows 1 AND 2 (data loss under a handle that says "Row 1") and `addRowAfter`
inserted after the span's end; from `B`, `deleteRow` removed row 1 and shrank `A`, and `addRowAfter`
inserted right after row 1. Columns behave the same with a `colspan` cell.

`focusTargetCell` therefore prefers a cell that does not span the command's axis (`rowSpan === 1`
for a row, `colSpan === 1` for a column), and falls back to a spanning one for commands that remove
nothing (insert, header toggle). **`exact` is what makes delete safe**: `deleteRow` and
`deleteColumn` pass it, and with no non-spanning cell on the axis they DECLINE ("Action could not be
completed") instead of silently deleting every band the span covers. A row whose cells are all
covered from above has no cell of its own, so every row command on it declines — a limit of the
caret-based commands (`prosemirror-tables` offers no row-addressed delete), not of the focus. The
move commands do not use `exact`: they take the source cell's position and
`moveTableRow`/`moveTableColumn` refuse a move that crosses a merged cell on their own (announced as
a decline).

`selectElement` then puts the caret in the first text block of that cell. `posAtDOM(cell, 0)` is the
spot before the cell's paragraph, and ProseMirror warns about a text cursor there.

## `headerPressedState` answers in three states

It returns `{ row?, column? }` with each entry possibly ABSENT, and absent is not `false`:
it means the axis is not addressable (a column past the grid, an empty or detached table),
and the component then renders no `aria-pressed` attribute at all. The row half always
honoured that; the column half did not, because a resolved-null cell fell through the
`cell?.tagName !== 'TH'` test as "not a header" — so a column that does not exist announced
`aria-pressed="false"`, the exact opposite of the truth.

The two paths resolve a missing cell by different expressions (`cells[col - 1]` on the
unmerged fast path, `cellAtLogicalColumn` on the spanned walk), so the guard has to hold on
both and is tested on both, including a rowspan case where the fast path must NOT fire.

**The generalisable half: a "did this apply?" walk over a grid needs an explicit
addressable check, because `null` and a negative answer are the same value in JavaScript
and only one of them is a finding.** See
[editor-accessibility.md](editor-accessibility.md#aria-pressed-needs-a-visible-class) for
the CSS half.

`headerPressedState` reads the band a handle owns. The selection bubble needs no caret-scoped
form: the header toggles are band actions, so it never renders one (`resolveSelectionTableActions`).

## Handle set vs preview band

**`TableHandles` has two writers of the handle set and one writer of the preview band**, and
each keeps its one discipline:

- `prev` into `computeHandles` — so its hysteresis fast path survives a same-cell
  keystroke rather than taking the "no previous set" branch every time. **The identity
  test is on the OUTPUT, not on the indices alone**: `computeHandles` compares the four
  `x`/`y` values it just computed as well as `row`/`col`, so a cell that moved or grew
  under an unchanged index produces a new set. It did not once, and the two surfaces the
  caller positions from those inputs desynced — `.tbl-handle` from the returned array,
  `.tbl-preview` from `targetBandRect`, which re-reads the row's own rect on the next
  line. So a row that grew (typing inside the cell the caret is in: every keystroke is a
  `selectionUpdate`, both rects re-read, index unchanged) left the band tracking it and
  the handles frozen at their old `position: fixed` coordinates, with `onHandleClick`
  reading the bubble's rect off the stale button. Same shape when an image above the table
  finishes loading.
- `setPreview`, which owns the `preview` value-compare — so a fresh `targetBandRect` object
  does not invalidate the overlay for geometry that did not move.

**The identity test compares the RECTS EXACTLY, and that is a correctness invariant
rather than a rounding preference.** `computeHandles` tests `prevRow.x === rowHandle.x`
and the rest with `!==`, not with `REPOSITION_EPSILON_PX`. The epsilon is a per-FRAME
scroll threshold used by surfaces that re-clamp a floating element; here it would be a
correctness bug, because a half-pixel drift still puts the handle button a half-pixel off
the row it names — and the caller pays for a new array only when something actually
moved, so there is nothing to buy with a tolerance. A rounding preference would be
"close enough to not bother the reader"; this is "the button is where it says it is".

**The band follows the HOVERED table, with the caret's table as the fallback.**
`handlesTableEl` is the table the handles and their preview belong to, and it is chosen per
pointer move: the pointer's own table wins, and the caret's table is the fallback for a
move whose target carries no table (a synthetic window-target dispatch, or the pointer
resting on non-table content). That is what makes a multi-table document work — the
handles belong to the table under the pointer, not to whichever table the caret was last
in. `caretTableEl` is the fallback's source, and it is read for LIVENESS, not for
identity: see the `hasSpans` section above.

**The POINTER owns the band, and the caret path yields.** The band table was written by
BOTH paths — the pointer path with the hovered table, and the caret path with the CARET's
table on every `selectionUpdate` — and the caret path therefore took the band away from
the table the pointer was on: one keystroke moved the handles (and the band bubble they
open) onto the caret's table, and they stayed there until the next pointermove. The
handle click then read `handlesTableEl` and opened the bubble against the caret's table
rather than the one under the pointer.

So the two tables are TWO fields now: `hoveredTableEl` is the pointer's table, written
ONLY by the pointer path and refreshed on every move — including the moves that find no
table, which is what RELEASES it — and `handlesTableEl` is the band. The caret path
returns early while `hoveredTableEl` is set, and the pointer path owns the band outright.
The pointer's claim is released when the pointer leaves the editor, so a keyboard user
who moved the mouse off the editor and then typed still gets the handles.

**`bandLiveForPointer` is the LIVENESS half of that claim, and EVERY teardown arm on
`onPointerMove` resets it.** It is not the same question as `hoveredTableEl`: that one says whose
table owns the band and is written on every move, while this one says the pointer produced the band
on a CELL HIT, which is what lets `onHandleFocusOut` drop a band the pointer has left. Hence it is
written below `pointerToCell`, not above it — a geometry miss must not claim liveness. Three arms
resolve "no table"; the two that tear the band down for another reason — the editor going away,
the pointer leaving the container — release it as well, because `onHandleFocusOut` reads it to
decide whether the band may be dropped. A stale `true` there is invisible while the pointer is the
actor and strands the focused band the moment a keyboard user tabs off it, which is the same
failure shape as the focus latch itself.

**A band command focuses a CELL ON ITS OWN AXIS, and the axis is named.**
`table-commands.ts`'s `bandCommand` used to ask for both focus coordinates, and every
caller hardcoded the other one to `1` — which is not addressable in a row whose FIRST
logical column is covered by a `rowspan` from an earlier row. The covering cell lives in
the row it starts in, so it is not in that row's own cell list, and
`cellAtLogicalColumn` correctly answered "no such cell"; `focusCellAt` then returned
`false` and the command DECLINED, with "Action could not be completed" and the band
bubble torn down.

The shape is one action away, because the module's own `mergeOrSplit` produces exactly
that `rowspan`. So the focus now names the AXIS — `{ side: 'row' }` or
`{ side: 'column' }` — and the resolver finds a cell that exists on it: a row command
takes the row's own first cell (the cells that START in that row, so it is always a real
cell of it), and a column command takes the first row that HAS an addressable cell at
that logical column. The column band preview measures the same cell, so the preview and
the command agree about which column they are talking about.

**The fence is a TRUTH TABLE over the table SHAPES.** Every row that owns a cell must
accept every row command, and every column of the grid must accept every column command,
across the leading-rowspan, trailing-rowspan, colspan and RAGGED shapes. A fence that
checks ONE row of ONE table checks that row of that table — and the defect it replaces
was invisible to every fence, because the occupied-set walk above was already correct
and the failure was in the FOCUS.

**A hovered or focused handle button previews ITS OWN band.** The pointer-move path only
ever previews the hovered cell's ROW band, so the column band could never be previewed
without `previewHandleBand` — it resolves the band for the handle the button represents.
Leaving the button restores the row preview, and moving back over the cells recomputes it
anyway.

**That hover/focus preview is coalesced to one frame; the pointer-move preview is not.** The
difference is the intermediate state. Moving from one handle button to another fires
`mouseleave` on the first and `mouseenter` on the second in the SAME frame, and each used to
re-read the table's rect and repaint the band — two forced layouts for one frame, with the
row band visible for a paint in between. `createRafCoalescer().reschedule` keeps only the
last request, which is the only band anyone can see. The pointer-move path derives its band
from the pointer's position, where a frame of lag is a band trailing the cursor, so it stays
synchronous. The frame-time callback re-reads `handlesTableEl` rather than closing over it —
the handles can be dropped between the event and the frame (docs/details/editor-audit-lessons.md
§22). `components/TableHandles.dom.test.ts` awaits a frame for the hover path and a microtask for
the move path, which is the difference made visible.

The preview band had FOUR writers, each carrying its own copy of that compare, and the
copies were not equivalent. `previewHandleBand` (handle hover/focus) had the opposite
`null` polarity — it skipped an unresolvable band instead of clearing it, so a keyboard user
who tabbed onto a handle and then deleted that row kept a translucent band painted over
nothing — and `onHandleClick` had no compare at all. A `null` band is a real answer
(`targetBandRect` returns one for a deleted row or a column past the grid), so the polarity
is a decision, and it is made once: **clear**. `BandRect` is exported from
`table-handles.ts` so the component's writer does not restate the four-field shape.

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

**Every teardown arm on the pointer path calls `clearHandles()`, and there is now one more
of them.** `onPointerMove` had a single exit covering two conditions — `if (!ed ||
openHandle) return;` — and the `!ed` half was the only arm on the path with NO teardown:
`handles` and `preview` stayed mounted at frozen `position: fixed` coordinates over
arbitrary content, and nothing left removed them, because the `selectionUpdate`
subscription returns early on `!ed` too and a window scroll or resize is not guaranteed.
The two conditions are genuinely different and the split is the fix: `openHandle` is a
deliberate FREEZE (a band is open, so the hover preview must not be re-derived under it),
while `!ed` is a teardown like `!handlesEnabled()`, off-container, and no hovered-or-caret
table. Reachable when the editor is rebuilt while the pointer rests on a table.

**A scroll closes the overlay only when it can move the table, and the band is FROZEN while a
handle holds focus.** Both are the same question asked of the two writers: may this state change
unmount the button the user is standing on? `scroll` does not bubble but it DOES capture, so the
window listener saw every scroller in the document — the panels, the `/` palette's list, the
toolbar's own horizontal overflow — and `clearHandles()` tore the overlay down while the table had
not moved; `scrollMovesContainer` (`menu-dom.ts`) therefore accepts the page (a non-element target) and the
editor's own container only. And `handleFocused` was consulted by `clearHandles` but NOT by the
two writers that replace the set: the `{#each}` keys on the handle's side+index, so a pointermove
into another row (or a find-step into one) destroyed the focused button, dropped focus to
`<body>` and — because a REMOVED element need not fire focus events — left the latch true forever,
which made every later `clearHandles` a no-op. `replaceHandles` refuses a replacement that drops
the focused key or moves the band to another table, marks the band stale, and
`onHandleFocusOut` drops it, so a pin cannot outlive the focus that justified it.

**And a focus move may not drop the set while focus is moving INSIDE it.** Tab is the one gesture
where leaving and entering are one move: the browser reports the handle it is leaving _before_
focusing the next one, so an unconditional drop unmounted the button that was about to receive
focus — focus fell to `<body>`, the next Tab restarted at the top of the page, and because a
removed element need not fire focus events, the next `focus` re-set `handleFocused` on a button
that no longer existed: the latch true forever, `clearHandles` a permanent no-op.
`onHandleFocusOut` therefore asks `relatedTarget` first and returns when focus is landing on the
overlay's own chrome (`isOverlayChrome`, the same predicate every other arm uses) — the band is
still the one being used, so nothing is stale about it, and the sibling's `focus` re-takes the
latch from there.

**The listener is `focusout`, not `blur`, and the difference is the shipped desktop build.**
`relatedTarget` is defined for `focusin`/`focusout`; `blur` carries it in Chromium but not in
WebKit, which is the engine Tauri renders in on macOS and Linux. On `blur` the guard therefore read
`undefined`, `isOverlayChrome(null)` was false, and the protection above was a no-op exactly where
the desktop app runs it. `focusout` bubbles, but the handler is bound on the button itself and the
button has no children, so no descendant event can reach it; the tests dispatch it with
`bubbles: true` because Svelte delegates the event to the root. The size picker's roving cursor
follows the same rule for the same reason: `TableGrid` clears it from `onfocusoutcapture`, not from
`blur`, so the guard that keeps an intra-grid move from dropping the tab stop also works in WebKit.

**The band bubble re-measures when the button SET changes, not only when it opens.** The
measure effect's dependencies were the open handle, the rect and the bubble element, and none
of those move when a host swaps `menus.table.edit` — `menus` is a live swappable prop and
`bubbleButtons` is a `$derived` over it. So the measured width kept the old value
(`clampCenter` then clamped a pill the bubble no longer had) and the measured flip kept a
decision made for the old height. The effect (now in `createTableBubble`, see
[the shared bubble](#the-shared-bubble)) reads the `contentKey` the surface passes —
`bubbleButtons` — and wraps the measure in `observeSize`; `ContextBubble` solves the same
problem with `observeSize` + a `contentKey`, and the observer is there because a label or icon
swap can change the pill's size without changing its ids, which no dependency list can see.
The anchor is read at CALL time inside the observer callback, because the observer outlives the
frame that armed it.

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

## The focus latch freezes the SET, not the anchors

`clearHandles` refuses while a handle holds focus, because unmounting the focused
button drops focus to `<body>`. Three teardown arms — the container/table
ResizeObserver, the window scroll/resize, and `menus` emptying — route through it,
and a refused call used to lose the refusal entirely: the buttons stayed mounted at
viewport coordinates the table had left, and `onHandleFocusOut` has nothing to act
on unless `handlesStale` is set (it drops the band only in that case). Those arms
now record the refusal before the call, so a layout shift under a focused handle
ends at the next blur instead of painting a band over new layout.

**The bubble's latch is released by the CLOSE, not by the unmount.** `closeBubble`
reads `bubble.focused` (that read is what decides whether the close hands the caret
back) and then clears it, because the `{#if openHandle …}` subtree unmounts on the
same write and a removed focused node fires no `focusout`. Left set, a keyboard close —
Escape from inside the bubble — stranded the latch for the rest of the component's
life, so every later close took the `refocusIfSlotFree` branch, including one whose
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
`bandEdgeMessage(side, 'start' | 'end')` and returns — the band preview is paint, so a silent
no-op is indistinguishable from a key that never arrived at the button.

**The keyboard move keeps the band, and keeps focus on it.** A move re-renders the handle set
(the index is part of the element key), so the button that was pressed is unmounted — and the
pointer path's teardown (`dropHandles` + `focusDocument`) then sent focus to `<body>`, which let
`Alt+Arrow` move a band exactly one place and made the handles vanish after it. `commitDrop`'s
`keepBand` arm hands the exit to `resumeBand` instead: the focus latch is released (a rebuilt set
never contains the old key, so `replaceHandles` would otherwise refuse it as stale),
`syncHandlesFromCaret` rebuilds the set around the band the selection now sits in, and the
matching handle is focused after `tick()` so the next press has a target. A pointer resting on a
table owns the band and the caret path yields to it, so that case falls back to the pointer
teardown.

**The rebuild ignores `focusout`.** Chrome fires it on a focused button as the button is removed;
read as the user leaving, it dropped the rebuilt set and left focus on `<body>`. happy-dom does not
fire it, so the test emulates it.

**Layout shifts re-anchor the overlay.** The bubble's rect is captured when a handle is clicked, and the
handle positions come from the pointer/selection event that produced them — so a host section
expanding above the editor, a lazy image, or a font swap used to leave the band and the open
bubble at coordinates the table had already left. `reanchorOverlay` is driven by a
`ResizeObserver` on the table and the container plus a captured `load`, compares the table's rect
against the cached `handlesTableRect` with the module's `REPOSITION_EPSILON_PX` tolerance, re-reads
the trigger's rect for an open bubble (`bubble.reanchor()`) and repaints the preview; with no bubble open it drops the
band through `clearHandles`, which keeps a focused handle mounted.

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
success half is not decoration — "the row stopped being where it was" is unobservable to a
screen-reader user, and the failure half always had a sentence.

**The DESTINATION is announced too, as it changes.** `is-drop` is a painted div, so the only way
to perform a reorder was to see it — a screen-reader user could start the gesture and learn
nothing until it ended. `move` calls `announce` with `bandDropTargetMessage(side, index)`
whenever `dragTarget` changes value, which debounces it by the compare rather than by a timer:
one sentence per band crossed, silent while the pointer moves inside one.

**A scroll or resize ENDS the drag.** `onWindowScrollOrResize` used to tear the overlay down and
leave the gesture armed: `dropHandles()` nulls `handlesTableEl` while `drag.activated` stayed
true, so the release took the `!tableEl` branch and announced `messages.actionFailed` for a drag
the scroll had already cancelled — and `dragging` stayed set until some later `pointermove`
cleared it. `end()` now runs before the teardown, so no arm below can observe an armed
gesture against a table that is no longer mounted, and the release is a no-op instead of a
failed move.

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

## Action resolution (`table-handle-actions.ts`)

The band's ACTION RESOLUTION — the registry walk, the band filter and the unknown-id
ledger — as pure functions of `(menus, handle)`. About 90 lines out of the module's
largest component, none of it testable before without a table, a pointer and a DOM.

**The `$derived` deliberately stays in `state/table-band.svelte.ts`.** A derivation that read
`openHandle` through a getter INTO that module went stale, so the bubble rendered with its
`deleteTable` button and none of its row actions, with no log and a symptom
indistinguishable from an unknown action id. The rule is that a `$derived` reading state it
does not own does not belong in another module; `menus` is still passed as a getter because
it is a host PROP, which is a different argument.

So the resolver stayed put and the `$derived` came home to the state it derives from. What
moved out of the component is the part with no browser in it — the registry walk, the band
filter, the unknown-id ledger — and that is the part that could not be unit-tested in place.

The row/column bubbles list the band's actions from `edit`, filtered by
`addRow*/toggleHeaderRow/deleteRow` vs
`addColumn*/toggleHeaderColumn/deleteColumn`; `deleteTable` renders only when configured.

**A band with no actions cannot be OPENED, and that is a question the click guard asks
directly.** `resolveBubbleButtons` answers `null` for a band whose config resolves to no
buttons, which a host reaches legitimately — `menus.table.edit` narrowed to a band-LESS
action (`mergeOrSplit`) leaves both bands empty, and the resolver's own docstring names
that config. The template already gated the bubble on the answer, but `onHandleClick` set
`openHandle` unconditionally, so the handle announced `aria-expanded="true"` with nothing
for `aria-controls` to name and — because `onPointerMove` returns early on `openHandle` —
the whole overlay froze until an outside press or a scroll. The guard therefore calls
`resolveBubbleButtons(menus, handle)` rather than reading the `$derived`, which at that
moment still holds the PREVIOUS handle's answer. The subscription effect carries the other
half, because a host that swaps the `menus` prop under an already-open bubble reaches the
same dangling state from the other side.

## The band decline is a NORMAL answer, and it still tears the bubble down

`command(ed, handle.index, tableEl)` answers `false` for a stale band — a row deleted under
an open bubble — and that is this path's **documented normal answer**, not an exceptional failure.
So the decline is a user-facing outcome and is handled like one: it is ANNOUNCED ("Action could not
be completed", the same wording `ContextBubble` uses for its own declines, so the two dispatch
surfaces cannot each invent a phrasing for one failure), it is REPORTED through the module's one
reporting seam (a DEV console line, plus `onEditorError` handlers in production — the seam gates its
own console, so the call site is not gated), and it runs the same teardown the success path runs.

**The teardown is three calls, and every outcome runs all three.** `teardownBandBubble` closes the
bubble, clears the handles and returns focus to the document. `act` calls it once, before it looks
at the outcome, so a decline cannot skip it.

**The synchronous `focusDocument` is not redundant with the bubble's DEFERRED reclaim.** That one
queues only when the BUBBLE held focus, and this action is dispatched from a handle button, so
`bubble.focused` is false and the synchronous call is the only reclaim. Both go through
`focusEditor`, so there is one policy and the deferred one is a no-op safety net rather than a
second differently-behaving implementation.

**A decline that skipped the teardown would leave nothing findable behind.** A bubble left mounted over a band the user can no
longer act on keeps `aria-expanded="true"` and an `aria-controls` id nobody can reach — and only an
outside press, a scroll or a `selectionUpdate` recovers it. The user-facing half of the same rule
is in
[editor-accessibility.md](editor-accessibility.md#every-dispatch-surface-that-can-decline-says-so-or-says-nothing-at-all).

**A SYNCHRONOUS throw from the command is a decline too.** `runSettled` contains it, reports it and
answers `false`.

**The band decline is ALSO reported.** `runSettled` reports a throw or a rejection, not a plain
`false`, so a stale band would otherwise leave no diagnostic trace at all. The report is UNGATED at
the call — the seam keeps the console DEV-only and forwards to `onEditorError` in production, so
an `if (DEV)` wrapper there silenced exactly the breadcrumb
`onEditorError` exists for. The user-facing half is the shared announcement, which is not
a diagnostic.

**An ASYNC band action hands the surface back BEFORE it awaits.** `act`'s move arm waits on
`runSettled`, which never rejects but does not promise to SETTLE, and `openHandle` stays set while
it is pending — `onPointerMove` returns early on that field, so a host thenable that never called
back froze the overlay: no hover, no preview, no drag, no way to dismiss it. The teardown therefore
runs before the await (`handle`, `ed` and `tableEl` are captured, so it takes nothing the command
needs), and a decline still reaches `announce` on the far side. Every other async surface in the
module has a ceiling (`UPLOAD_FETCH_TIMEOUT_MS`, `PICKER_CEILING_MS`); a host's promise cannot be
given one, so this path stops WAITING instead of timing out.

## The size grid

`components/TableGrid.svelte` + `state/table-grid.svelte.ts`. The grid is a plain `group` of
buttons (not `grid`/`gridcell` — the role hid button semantics, and the flat-layout
`display:contents` rows drop from some AT trees).

**The grid keeps TWO cursors, and so does the INSERT.** `insertTableFromGrid` takes the cell
the click came from rather than reading the shared pointer preview. Enter/Space is delegated
to native button activation, so a keyboard user's click lands on the FOCUSED button — reading
`tableGrid.hover` inserted whatever the resting pointer was over, which is the exact failure the
Home/End rule exists to prevent, and preferring the component's `roving` cursor instead
would break the mirror case (a mouse click after the pointer roamed). The event's own cell is
the only input that is right for both.

**A failed insert is ANNOUNCED, and the store's answer is what says so.**
`insertTableFromGrid` returns whether the document changed; both `TableGrid` call sites (a
cell click and the typed submit) announce `messages.actionFailed` on `false`. It used to
return nothing, so a press with no live editor — or a readonly document — cleared the
preview, left the panel open and said nothing at all.

`Home`/`End` reads the keyboard cursor: `tableGrid.hover` is a preview written by `onmouseenter`
with no focus involved, and the roving `tabindex` is driven from `TableGrid.svelte`'s own
focus-only `roving` field. Driving either from the hover let a resting pointer move the tab
stop out from under the focused cell (`Shift+Tab` then left the grid) and send `End` to a row
the keyboard user never navigated to. They fall back to the preview row only when the key
lands on no cell at all, which is the nothing-focused-yet case where it is the only cursor
that exists.

Every cell carries an `aria-label` of "Insert 3 by 4 table", and the **arrow** path adds no
live region, because the cell's own label speaks when focus lands and a region saying the same
sentence would make every arrow press speak twice. The consequence was that a **pointer**
move announced nothing at all, so the panel carries an always-mounted region fed from
`onmouseenter` **only** — "hover announces, arrows do not" is a property of the code rather
than a hope that two paths do not collide. The visible label strip is `aria-hidden` and the
region is the accessible copy; the region holds the built sentence (`hoverMessage`, the
`LiveRegion`'s message) rather than a second copy of the hovered coordinates, so the strip and
the region cannot name different sizes. That sentence is the cell's own `aria-label` string from
`TABLE_GRID_LABELS`, not a second template literal — one wording, one edit.

**Leaving the grid clears BOTH pointer-owned pieces of state, and the visual half was missing.**
`onmouseleave` cleared the region only, so `tableGrid.hover` — the lit cells, the visible "Insert 7 ×
2 table" strip, and the tab stop that prefers `roving ?? tableGrid.hover` — outlived the pointer: the
strip contradicted the typed form's `Insert 3 × 3` button, and `Shift+Tab` re-entered the grid on
a cell nothing pointed at. `clearHover()` is the store's own verb for that polarity
(`TableHandles.setPreview` states it: a `null` cursor means "nothing is hovered", and the honest
response is to CLEAR rather than keep the last rect).

The region is gated on `(hover: hover) and (pointer: fine)`, read live
(`MediaQuery` from `svelte/reactivity`). Touch
exploration synthesizes `mouseenter` while a screen reader walks the grid, so an ungated region
would repeat every cell's own name under the reader's finger; on a coarse pointer the cell label
is the whole announcement, which is the same assumption the arrow path already makes.
A hybrid device can lose its fine pointer while it rests on a cell, and the sentence goes with it. See [editor-accessibility.md](editor-accessibility.md).

This paragraph used to assert the opposite about the same panel six lines apart — "the grid
deliberately has NO live region" and "the panel carries an always-mounted region" — which
left a reader concluding the panel is silent on hover, the opposite of what ships. Both halves
are now scoped by which INPUT they describe, because that is the axis the split is actually
on: `TableGrid.svelte` renders exactly one `LiveRegion`, and what it excludes is the message
being empty, not the region being absent.

**The preview and the tab stop are read once per ROW, not once per cell.** The highlight is
`r < tableGrid.hover.rows` hoisted into two `{const}`s on each of the ten row blocks, and the tab
stop is one flat cell index (`(rows - 1) * 10 + (cols - 1)`) derived from `roving ?? tableGrid.hover`
and split into a row and a column `{const}` per row — so a cell compares two plain numbers to
decide `tabindex`. Reading `tableGrid.hover` (and, before the hoist, `activeCellIndex`, which folds it
in) in each cell's `highlighted`/`isActive`/`tabindex` expression cost roughly 800 reads of a
`$state.raw` signal per pointer move; the two cursors, the highlight and the tab-stop rule are
otherwise unchanged.

**The grid is not the only way to choose a size.** Every cell is a real button, so picking 9×3 from
the keyboard is up to six arrow presses with "Insert 4 by 3 table" spoken at each — correct, but a
maze. Below the label strip the panel therefore carries a form: Rows and Columns fields plus a
submit button, submitting through the same `insertTableFromGrid({ rows, cols })` cursor argument
the click path uses, so the clamp, the command, the close and the preview reset stay one path
rather than a second insert.

**The submit button names the size it inserts** — "Insert 4 × 3", from the same clamped
`typedSize` the submit dispatches. A bare "Insert" while the strip above named the HOVERED
rectangle left one panel showing two sizes with nothing saying which one the button used: hover
7×2, press Insert, get 3×3. Each affordance now describes itself and neither can contradict the
other.

`tableGrid.keys` returns early on an `INPUT`/`TEXTAREA`/`SELECT` target — a field owns its arrows
(the caret), Enter (its form) and Tab (leaving it) — while Escape still belongs to the panel.
Values clamp to `1 … TABLE_GRID_SIZE`, and an empty field means 1, not 0. The fields are typed
`number | null` because that is what `bind:value` on a number input produces for the empty case.

**The form is `novalidate`, and the clamp lands on the FIELD.** A native `rangeOverflow` blocked
the submit and popped a UA bubble on a custom floating panel: pressing Insert with 25 in a field
did nothing, while the button beside it already named the clamped "Insert 10 × 10". `clampTyped`
writes the clamp back on `change` and before the insert, so the field, the label and the command
describe one table; `min`/`max` stay as an affordance (spinners, AT range), not as the gate. The
typed default stays 3×3 while the grid's cursor starts at 1×1 — the cursor is where keyboard ENTRY
begins, the fields are a size to insert.

The grid's arrow math is clamped at the edges, not wrapped — a spatial grid that wraps reads
as a bug, unlike menu roving. `clampCell` is `wrapIndex`'s counterpart and carries the same
non-finite rule: `Math.min(10, NaN)` is `NaN` and the `Math.max` does not rescue it, so an
unfinite preview row became a `[data-row="NaN"]` selector that matched nothing.

**The store's latch guards EVERY exported writer, not only the mutating one.**
`state/table-grid.svelte.ts` holds a `createLatch()` and every entry point it returns
refuses after teardown: `setHover`, `clearHover`, `insertTableFromGrid`, `tableGrid.keys`
and the `set gridEl` setter. The one that matters most is `insertTableFromGrid`: it is
the only editor-MUTATING call in the state layer, so it dispatches through
`withEditor(…, { mutating: true })` rather than running
`focusedChain(editor).insertTable(...)` directly. Both refusals then land on the same `false`
arm — the latch stops a keydown landing after teardown, and the declaration stops a write to a
non-editable document. Without them a table appears after the editor went away or in view
mode: nothing throws, nothing warns. That is reachable rather than theoretical, because the
panel slot tears down asynchronously and a keydown in the frame after the unmount is
ordinary.

`destroy()` runs the resets FIRST and closes the latch LAST, and the order is load-bearing:
`clearHover` is the mechanism doing the releasing, and it reads the latch — so it has to
run while the store is still live. `surface.dom.test.ts` fences the SHAPE of the guard,
because a behavioural test would have to win a race to observe it.

**The `set hover` setter routes through the two verbs rather than assigning.**
The equality compare is part of the value, not part of the writer: `$state.raw` compares
with `===`, so a direct assignment accepts an equal-valued replacement and still
invalidates the signal, re-evaluating `highlighted`/`isActive`/`tabindex` across all 100
cells for a value that had not changed. The setter therefore delegates to `setHover` /
`clearHover`, so the compare lives in one place and a future caller of the setter cannot
bypass it.

## The size panel's text is host-reachable

`tableCell` existed because it was "the one string in the module a host could not
reach" — while the `Rows`/`Columns` labels, the `Insert R × C` submit and the
`Choose table size` strip beside it were literals in the template. All four now
live in `names.ts` and arrive through `labels` (`labels.tableRows`,
`tableColumns`, `tableInsert`, `tableSizeHint`, `tablePreview`), so the panel
translates as one unit. `tableSizeForm` is the same treatment for the FORM's own name, the
last hard-coded surface name in the panel. `tablePreview` is the strip's visible sentence and
`tableCell` the cells' accessible one for the same button, so the pair is what
keeps a translated grid from announcing one language and painting another. The find bar's control names stay English by contrast, and
[editor-find-replace.md](editor-find-replace.md#the-store-is-two-subjects-and-the-panels-text-is-one-policy)
records why that is a decision rather than an omission.

## Decomposition candidates

- `state/table-band.svelte.ts` no longer has an obvious next extraction: the bubble's
  placement and focus lifecycle left for `state/table-bubble.svelte.ts` (shared with
  `TableCellHandle`), the wiring both have in common for `state/table-surface.svelte.ts`, and the
  reorder gesture for `state/band-drag.svelte.ts`. What
  remains — the handle set, its focus latch, the pointer and caret paths that write
  it — is one subject, and the drag borrows its exits from it rather than the other
  way round.
- `state/find.svelte.ts` is two subjects: the session/command ladder, and the
  pattern-verdict records (`patternErrorInput`, `regexToggleRefusal`,
  `verdictDescribes`, `refusalDescribes`, `isInvalidRegex`, `isPatternTooLong`),
  which are pure and editor-free.

## Refused: two grid decisions

**A delegated pointer handler.** The 100 cells carry 100 real `mouseenter` listeners because Svelte does not
delegate `mouseenter`. One delegated `pointerover` would collapse them, and it is
refused: `TableGrid.dom.test.ts` fences the hoisted `onmouseenter={onCellEnter}`
spelling, and the listeners are not the cost — the 100-node render is, and that is
answered by the per-row `{const}` hoisting instead.

**The typed form stays BELOW the grid.** Moving it above would put the cheap path
first in reading order for a screen-reader user, and it is refused because the
grid is the panel's affordance and the fields are the alternative: a full form
above the grid pushes the primary control down for every sighted user, and the
reverse complaint (100 buttons after the fields) is what we would trade for it.
The mitigation is that cells are roving `-1`, so Tab leaves the grid immediately
and form-navigation reaches the fields without walking it.

## A performance budget for the band

The band is the module's hottest pointer path (one table-rect read per
`pointermove`, plus a handle-set compare). The geometry has tests but no measured
budget; naming one here — handle sets rebuilt per second of pointer movement — is
what would let the next optimisation be judged rather than guessed.

## Irregular tables

A stored, pasted or host-inserted table can have overlapping spans, a short row or a row span past
the last row. `table-repair.ts` makes it a rectangle without moving a cell: a span that runs into
another is narrowed, a long row span is cut, and a short row gets empty cells at its end.

prosemirror-tables' own repair is not enough. It counts an overlap twice, which leaves the table
irregular so that `addRowBefore` and `toggleHeaderRow` throw, and it pads the start of some rows,
which moves their text to another column. So this repair runs ahead of it: when the table is
edited (`appendTransaction`), before something is pasted into it (`handlePaste`), on a pasted
table (`transformPasted`), and before a table command or a row or column move. `changed` copies
prosemirror-tables' walk; if the two disagree, its repair reaches a table first.

- **A load does not run it** ([editor-safe-content.md](editor-safe-content.md)).
- **A command runs on a transaction of its own after the repair.** prosemirror-tables maps
  positions through every step of its transaction, so with the repair's inserts in front of it,
  adding a column or splitting a cell throws `Position … out of range`. Its steps are then added
  to the caller's transaction, which keeps `chain()` and one-step undo working.
- **A command that declines on the stored table, and `can()`, change nothing.** One that declines
  only once the table is repaired, or a move the library refuses, leaves the repair.
- **`editor.commands.keyboardShortcut("Tab")` is no test of the last cell.** tiptap replays a
  multi-step edit wrongly there; dispatch a `keydown` on `view.dom`.

## Merge and split

`mergeOrSplit` merges only on a multi-cell `CellSelection`. Every other selection — a
collapsed caret, a text range inside one cell, a _single-cell_ `CellSelection` — is a
candidate for the split arm, which splits the cell that wraps the selection's `$from`
whenever that cell has a `colSpan`/`rowSpan` above 1. Both functions compare
`$anchorCell !== $headCell`, and both must: one testing key presence and the other the
comparison lets a single-cell selection dispatch `mergeCells` from a button the probe
reported as disabled). `mergeOrSplitEnabled` mirrors the probe without touching the document
so the bubble disables the action there instead of swallowing the click. A selection whose
cell cannot be located reads as "unavailable", not "available".

**There is deliberately no "selection must be collapsed" gate.** Requiring `from === to`
before the split arm looked like a way to distinguish merge from split, but step 2 above
already does that — and `splitCell` itself splits the wrapping cell of a `TextSelection`
(`cellWrapping(sel.$from)`) and accepts a single-cell `CellSelection`
(`$anchorCell.pos === $headCell.pos`). So the gate only ever refused the one case a user
gets by selecting the merged cell's content: they had named the cell, and the button went
grey.

**The split-cell guard is the second half of one probe, and the ORDER of the checks is
the decision.** `mergeOrSplitArm` answers `'merge'`, `'split'` or `null`:

| Order | Check                                                    | Why it is there                                                                    |
| ----- | -------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 1     | `editor.isActive('table')`                               | A node probe would miss a nested table, where `isActive` walks the ancestor chain. |
| 2     | multi-cell `CellSelection` (`$anchorCell !== $headCell`) | The only case that merges, and it returns before the spanning-cell read.           |
| 3     | the cell's `colSpan`/`rowSpan`                           | A split needs a cell that actually spans — any selection shape may split.          |

One probe serves both callers — `mergeOrSplitEnabled` (is the button live) and
`mergeOrSplit` (what does it dispatch) — because a comment is not a coupling, and one
answer cannot drift from the other. `mergeCells` is feature-checked rather than imported:
reading the `CellSelection` shape keeps the module free of `@tiptap/pm/tables`.

**Merge/split is ON DEMAND: a cell handle, not a pill.** It used to be a row in the selection
bubble, which therefore opened by itself over every `CellSelection` the moment a drag across cells
ended, and again after every merge (the merged cell stays selected, so the Split pill popped up).
`TableCellHandle.svelte` replaces that with the row/column handles' contract: a small `.tbl-handle`
(`.tbl-handle--cell`) at the top-right corner of the cell range the action acts on; click opens a
one-button bubble (`Merge cells` / `Split cell`, named by arm because the registry label stays
state-independent), `Mod+Shift+M` stays the pointer-free path, and `Alt+Shift+T` still opens the
table group on request, where there is something to merge or split (`tableMenu` on the target — see
[editor-bubbles.md](editor-bubbles.md#the-action-row-is-one-list)).

It is a SEPARATE component from `TableHandles` on purpose: those handles are band-keyed (side +
index) and carry a drag, a focus latch and the band preview, none of which applies to a handle that
names a cell range. They share the chrome classes and the rule that a handle holding focus is never
unmounted from under it (`stale` defers the replacement to `focusout`), and both are built on
[the shared surface](#the-shared-surface). `TableHandles`' chrome
selector excludes `.tbl-handle--cell`, so a press on the cell handle closes an open band bubble and
a hover over it is not a band hover; the cell handle identifies its own chrome by element (the
handle class, or `bubbleEl.contains`), not by class.

**Two sources, one probe each.** The SELECTION source is `cellActionTarget`: `mergeOrSplitArm` says
which action and the same read says where — a multi-cell `CellSelection` boxes the UNION of its
cells' rects (the range the merge will fuse), any other selection in a merged cell boxes that cell,
so the label, the position and the dispatch cannot name different cells. The POINTER source is
`spanningCellTarget(hoveredCell)`: a merged cell under the mouse shows the handle with no selection
at all. The selection wins when it has a target; geometry is read only when the hovered cell
CHANGES. A hover target is a cell the user never selected, so the action first puts the caret in it
(`selectElement`), and `mergeOrSplit` splits THAT cell. A finger is a scroll, not a hover — a tap
places the caret and the selection source serves it.

**The selection bubble no longer carries the group at all.** `CellSelection` is refused by
`bubble.refresh` (`isCellSelection`, before the two layout reads), `ContextBubble` has no
automatic `tableActions`, and the empty-merged-cell arm (`mergeOrSplitAtEmptyCell`,
`emptySpanningCellRect`, `cellAnchored`) is gone — its job, making the split pointer-reachable for a
cell with nothing to select, is the hover source's. Formatting a multi-cell selection is still the
keyboard shortcuts' job; it never had a pill that worked across cells.

**The scroll/resize policy is the band's, minus the focus pin:** a scroll that can move the table
closes the bubble and re-anchors the handle to where the cell now is (rAF-coalesced); a
`selectionUpdate` closes an open bubble and recomputes; a `transaction` that leaves the selection
alone (undoing a merge) recomputes on the next frame, never while the bubble is open (an open
bubble freezes its handle). The texts are host-reachable (`labels.cellActions`, `labels.cellHandle`,
`labels.cellAction`, defaults in `names.ts`).

`Mod+Shift+M` dispatches the same `mergeOrSplit` from `mount-editor.ts`'s keydown, so the action
is reachable without any selection anywhere. It is not an `extensions.ts` keymap row because
that module cannot statically reach this one, and it is not advertised in `SHORTCUTS` (no
toolbar button carries it) — see [editor-keyboard.md](editor-keyboard.md#mount-keyboardts-keydown).

## Band dispatch

A band bubble only ever holds actions from `TABLE_BAND`, so `act` in `state/table-band.svelte.ts` has
two cases: with its table still there, an action runs on the band (`command(editor, index, tableEl)`);
without it, the action declines, which is announced and logged. It never falls back to the caret,
which would run the action on the wrong row. A branch for ids outside `TABLE_BAND` used to go through
the shared registry; no such id could reach it, and it is gone with the `runAction` prop it needed.
