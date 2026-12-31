# Editor tables: cells, logical columns and merge

Table geometry uses logical columns across colspans, so merged cells do not make pointer, caret,
header or focus math drift. The handles and their band are in
[editor-tables-handles.md](editor-tables-handles.md), moving a band in
[editor-tables-moving.md](editor-tables-moving.md) and the size picker in
[editor-tables-size-grid.md](editor-tables-size-grid.md).

| File                                               | What it owns                                                                                                                                           |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/lib/editor/cell-grid.ts`                      | Where each cell stands and what covers each column (see §The cell grid)                                                                                |
| `src/lib/editor/table-handles.ts`                  | The geometry of the handles and bands, the handle set's identity test                                                                                  |
| `src/lib/editor/table-commands.ts`                 | The band commands, `TABLE_BAND`, the band moves, merge and split                                                                                       |
| `src/lib/editor/state/table-band.svelte.ts`        | Pointer choreography: the handle set, the preview band, the band's target and its bubble's buttons                                                     |
| `src/lib/editor/components/TableHandles.svelte`    | The handle buttons, the preview and the bubble's rows                                                                                                  |
| `src/lib/editor/state/table-cell-handle.svelte.ts` | The merge/split handle: its target, hover + selection sources, focus latch, dispatch (see §Merge and split)                                            |
| `src/lib/editor/components/TableCellHandle.svelte` | That handle's view: the button and its one-button bubble                                                                                               |
| `src/lib/editor/state/band-drag.svelte.ts`         | The reorder gesture: arm, threshold, drop band, commit, the click that follows, the keyboard move                                                      |
| `src/lib/editor/state/table-surface.svelte.ts`     | What both surfaces share: the props, the editor and focus seam, the bubble, the event gates, the editor subscription, the outcome report, the teardown |
| `src/lib/editor/state/table-bubble.svelte.ts`      | The bubble both surfaces open: rect, flip, `aria-controls`, focus latch, document Escape, close-time refocus                                           |
| `src/lib/editor/components/TableBubble.svelte`     | That bubble's view: `BubbleShell` wired to the controller, and the buttons, shared by both surfaces                                                    |
| `src/lib/editor/components/TableGrid.svelte`       | The size picker's view: the 10×10 grid, the typed size form, the two cursors, the pointer-only announcement                                            |
| `src/lib/editor/state/table-grid.svelte.ts`        | The size picker's state: the cursor, the keydown arms, the insert, the teardown latch                                                                  |

## The shared surface

`TableHandles` and `TableCellHandle` take the same props (`TableSurfaceProps`; the cell handle adds
`runAction`), wired once by `createTableSurface` (`state/table-surface.svelte.ts`):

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

`createTableBubble` (`state/table-bubble.svelte.ts`) owns what both table bubbles do: the trigger's
rect, the measured width and flip, the `aria-controls` wiring (released on close and teardown),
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
controller takes it as `contentKey`, through the surface, so a host swapping `menus.table.edit`
measures the bubble again. `TableHandles.dom.test.ts` holds the chain as a shape fence.

The size itself is `createBubbleSize` (`state/bubble-size.svelte.ts`), which the text bubble uses too:
it follows the element's size once a frame while the bubble is open, since a label can resize the pill
without changing its ids, and keeps the bubble's centre far enough from both edges of the screen.
What stays with each bubble is its vertical rule: a table bubble flips to the other side of its
trigger, and the text bubble is clamped.

`close()` is not free when already closed (it cancels the focus frame and releases the
trigger), so the per-keystroke and per-scroll callers keep their `isOpen` guard.

`scrollMovesContainer` (`dom.ts`) answers "does this scroll move the container?" for both
surfaces' window listeners.

## The cell grid

`cell-grid.ts#readCellGrid(tableEl)` answers every question about rows and columns, in one pass over
the table: how many there are, where a cell starts, and which cells cover a column. A `rowspan` or
`colspan` makes a cell's DOM index differ from the column it stands in, and this is the one place
that knows it. Rows and columns are counted from 1, as the handles count them.

One function answers both because two would disagree on a staircase such as
`row 1: A(rowspan 2) | row 2: B(rowspan 2) | row 3: C`, where C stands in column 1.
`cell-grid.dom.test.ts` checks layouts worked out by hand: a second implementation would be no
check.

**It is not cached on the element.** A merge changes the answer and keeps the element, so a cache
keyed by the element would go stale without a word. It is also not the dominant cost: every pointer
move over a table already forces a layout.

**The pointer path asks for the caret's table first, with `caretTableEl`,** which costs only the
depth of the selection. It is the fallback for a move whose target has no `<table>`, and it must be
read again on every move: it decides when the handles reset, so a kept element would leave them
mounted after the caret walked out. **Liveness is read BEFORE the cached element, never instead of
it.**

## Hit testing

`table-handles.pointerToCell` prefers `elementFromPoint` (one rect) and falls back to the
rect scan only when **no hit test exists at all** (`canHitTestFromPoint` in `dom.ts`).
A hit test that runs and misses — a `border-spacing` gap, a `<caption>`, tiptap's
`.tableWrapper`, or a NESTED table where the hit is the inner `td` and
`indexOf(tableEl.rows, rowEl)` is `-1` — reports "no cell" instead of scanning every cell,
because that scan is a forced layout plus rows×cells rect reads on a per-`pointermove`
path.

"Null because nothing was there" and "null because nothing could look" are different answers, so
`canHitTestFromPoint` asks every root `elementFromPointFor` would use, a shadow root included.

`pointerToCell` takes an optional pre-read `tableRect`, so the caller does not pay a second forced
layout for a rect it already had.

**A hit inside a merged cell resolves to the row or column under the pointer, not to the span's
first.** `cellHit` is the one function both paths answer through: a `colspan` cell names the column
under `clientX` (`colRect`), and a `rowspan` cell the row under `clientY` (`rowRect`, from the
`<tr>`). `computeHandles` centres the handle on that rect, `targetBandRect` bands it and the command
dispatches on the same index. Column bounds come from the first row that owns the column with a
NON-spanning cell (`columnBounds`); when every row merges it, they are an even slice of the
spanning cell.

## Band focus: park the caret where the band is ONE band wide

`prosemirror-tables` acts on the SELECTED CELL'S WHOLE RECTANGLE, so where a band command parks the
caret decides what it acts on. On `A(rowspan 2) | B / C`, `deleteRow` from `A` removes both rows,
and from `B` removes row 1 and shrinks `A`.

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

**A command focuses a cell ON ITS OWN AXIS** (`{ side: 'row' }` or `{ side: 'column' }`): a row
command takes a cell that starts in the row, and a column command the first row with an
addressable cell in that column. Asking for both coordinates would fail in a row whose first column
is covered by a `rowspan`, which `mergeOrSplit` produces. The fence is a truth table over the table
shapes: every row that owns a cell accepts every row command, and every column every column
command.

## `headerPressedState` answers in three states

It returns `{ row?, column? }`, and an ABSENT entry is not `false`: the axis is not addressable (a
column past the grid, an empty or detached table), and no `aria-pressed` is rendered.

**A "did this apply?" walk over a grid needs an explicit addressable check**, or a missing cell
reads as a negative answer. See
[editor-names-and-tips.md](editor-names-and-tips.md#aria-pressed-needs-a-visible-class) for the
CSS half.

`headerPressedState` reads the band a handle owns. The selection bubble needs no caret-scoped
form: the header toggles are band actions, so it never renders one (`resolveSelectionTableActions`).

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

**There is deliberately no "selection must be collapsed" gate**: `splitCell` splits the cell around
a `TextSelection`, so selecting a merged cell's content has to leave the button enabled.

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

**Merge/split is ON DEMAND: a cell handle, not a pill.** `TableCellHandle.svelte` shows a small
`.tbl-handle` (`.tbl-handle--cell`) at the top-right corner of the cell range the action acts on.
A click opens a one-button bubble (`Merge cells` / `Split cell`, named by arm while the registry
label stays state-independent), `Mod+Shift+M` is the pointer-free path, and `Alt+Shift+T` opens the
table group where there is something to merge or split (`tableMenu` on the target; see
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

**The selection bubble does not carry the group.** `bubble.refresh` refuses a `CellSelection`
(`isCellSelection`, before the two layout reads), and formatting a multi-cell selection is the
keyboard shortcuts' job.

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
