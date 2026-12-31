# Editor tables: the size grid

`components/TableGrid.svelte` + `state/table-grid.svelte.ts`. What a screen reader hears is in
[editor-announcements.md](editor-announcements.md).

## The grid sets the panel's width

The panel is as wide as its widest part. The typed size form under the grid has `width: 0;
min-width: 100%`, so it adds nothing to that width: it fills the grid's and wraps, with Insert on
a row of its own. A translation with longer words adds a row instead of widening the panel and
leaving space beside the grid.

## The grid's keyboard path, and why the cursor is truncated

Tab from a cell advances into the typed size form, which follows the grid. Anywhere else in the
panel Tab is the shared dismissal; the fields return early, so the submit button is the last stop.

**Only a CELL is a cursor.** `Home`/`End` resolve the focused cell through `button.ed-tcell`; the
form's fields, steppers and submit own their own keys.

`clampCell` truncates as well as clamps. `TableGrid`'s tab stop is
`cellIndex === activeCellIndex`, so a fractional cursor (`setHover(3.7, 2)`) matches no cell at all and the
grid silently loses its single tab stop.

## The size grid

The grid is a plain `group` of buttons, not `grid`/`gridcell`, which would hide button semantics.

**The grid keeps TWO cursors, and so does the INSERT.** `insertTableFromGrid` takes the cell the
click came from. A keyboard Enter clicks the FOCUSED button, so reading the pointer preview would
insert what the mouse rests on, and reading the `roving` cursor would break a mouse click.

**A failed insert is ANNOUNCED**: `insertTableFromGrid` returns whether the document changed, and
both call sites say `messages.actionFailed` on `false`.

`tableGrid.hover` is a preview written by `onmouseenter`, and the roving `tabindex` comes from
`TableGrid.svelte`'s focus-only `roving` field. Driving the tab stop or `End` from the hover would
let a resting pointer move them. The preview row is the fallback only when no cell is focused.

Every cell carries an `aria-label` of "Insert 3 by 4 table", and the **arrow** path adds no
live region, because the cell's own label speaks when focus lands and a region saying the same
sentence would make every arrow press speak twice. A **pointer** move gets no focus announcement, so the panel carries an always-mounted region fed from
`onmouseenter` **only** — "hover announces, arrows do not" is a property of the code rather
than a hope that two paths do not collide. The visible label strip is `aria-hidden` and the
region is the accessible copy; the region holds the built sentence (`hoverMessage`, the
`LiveRegion`'s message) rather than a second copy of the hovered coordinates, so the strip and
the region cannot name different sizes. That sentence is the cell's own `aria-label` string from
`names.tableCell`, not a second template literal.

**Leaving the grid clears BOTH pointer-owned things**, the region and `tableGrid.hover`
(`clearHover()`), or the lit cells and the tab stop would outlive the pointer.

The region is gated on `(hover: hover) and (pointer: fine)`, read live
(`MediaQuery` from `svelte/reactivity`). Touch
exploration synthesizes `mouseenter` while a screen reader walks the grid, so an ungated region
would repeat every cell's own name under the reader's finger; on a coarse pointer the cell label
is the whole announcement, which is the same assumption the arrow path already makes.
A hybrid device can lose its fine pointer while it rests on a cell, and the sentence goes with it. See [editor-announcements.md](editor-announcements.md).

**The preview and the tab stop are read once per ROW**, hoisted into `{const}`s, so that each cell
compares plain numbers instead of reading a signal on every pointer move.

**The grid is not the only way to choose a size.** A form below the label strip takes Rows and
Columns and submits through the same `insertTableFromGrid({ rows, cols })`. **The submit button
names the size it inserts** ("Insert 4 × 3", from the clamped `typedSize`), so it cannot contradict
the hover strip.

`tableGrid.keys` returns early on an `INPUT`/`TEXTAREA`/`SELECT` target — a field owns its arrows
(the caret), Enter (its form) and Tab (leaving it) — while Escape still belongs to the panel.
Values clamp to `1 … TABLE_GRID_SIZE`, and an empty field means 1, not 0. The fields are typed
`number | null` because that is what `bind:value` on a number input produces for the empty case.

**The form is `novalidate`, and the clamp lands on the FIELD** (`clampTyped`, on `change` and
before the insert): a native range error would block the submit on a floating panel. `min`/`max`
stay for spinners and AT. The fields default to 3×3, while the grid's cursor starts at 1×1.

The grid's arrow math is clamped at the edges, not wrapped — a spatial grid that wraps reads
as a bug, unlike menu roving. `clampCell` is `wrapIndex`'s counterpart and carries the same
non-finite rule: `Math.min(10, NaN)` is `NaN` and the `Math.max` does not rescue it, so an
unfinite preview row became a `[data-row="NaN"]` selector that matched nothing.

**Every entry point of the store refuses after teardown** (`latch.whileOpen`). It matters most for
`insertTableFromGrid`, which changes the document: the panel goes away asynchronously, and a key in
the frame after it would add a table once the editor has gone. It also dispatches through
`withEditor(…, { mutating: true })`, which refuses a document that is not editable.

**The `set hover` setter delegates to `setHover` / `clearHover`**: `$state.raw` compares with
`===`, so assigning an equal value would invalidate all 100 cells.

## The size panel's text is host-reachable

The `Rows`/`Columns` labels, the submit, the strip, the form's name and the cells' names live in
`names.ts` and arrive through `labels` (`tableRows`, `tableColumns`, `tableInsert`,
`tableSizeHint`, `tableSizeForm`, `tablePreview`, `tableCell`), so the panel translates as one.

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
