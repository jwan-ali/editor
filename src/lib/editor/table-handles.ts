// Notion-style table handles: the geometry. It lives here rather than in the Svelte
// component so it is testable without one. The commands are in `table-commands.ts`.

import type { Editor } from "@tiptap/core";
import { bubbleFlipFor, rectMidX, rectMidY, TABLE_BUBBLE_HEIGHT_PX } from "./placement.js";

import { canHitTestFromPoint, elementFromPointFor, isDetached } from "./menu-dom.js";

// Re-exported for TableHandles.svelte: the bubble's flip decision lives with
// the other placement math. Measured height wins when the caller has it —
// taller bubbles from custom menus mis-flip against the constant — and the
// constant is the fallback before the first render.
export const tableBubbleFlipsBelow = (
  openRect: { bottom: number; top?: number },
  measuredHeight: number | null = null,
): boolean => bubbleFlipFor(openRect, measuredHeight ?? TABLE_BUBBLE_HEIGHT_PX);

export type HandleSide = "row" | "column";

export type HandlePosition = {
  side: HandleSide;
  /** 1-based row or column index the handle targets. */
  index: number;
  /** Viewport x/y of the handle's anchor point — a row handle's is the row's
   * left edge, a column handle's is the column's top. */
  x: number;
  y: number;
};

export type CellGeometry = {
  row: number;
  col: number;
  /** Viewport rect of the cell's DOM element. */
  rect: DOMRect;
  /** The named COLUMN's bounds when the cell spans; otherwise `rect` is them. */
  colRect?: { left: number; right: number };
  /** The named ROW's bounds when the cell spans rows; otherwise `rect` is them.
   * The row-axis twin of `colRect`: a `rowspan` cell must resolve to the row
   * under the pointer, not to the row it starts in. */
  rowRect?: { top: number; bottom: number };
};

/** Viewport rect of a row/column band, as `targetBandRect` returns it.
 *
 * Named so the component's single preview writer does not restate the shape at
 * its own declaration — a second spelling of the four-field literal is what
 * lets the writer and the producer drift apart. */
export type BandRect = { x: number; y: number; w: number; h: number };

/** The handle that carries `side`, or `null` when the set does not have one.
 *
 * **Ask by SIDE, never by array index.** `computeHandles` returns the row handle
 * first and the column handle second, but `HandlePosition[]` does not carry that
 * order — so a consumer reading `handles[0]` to mean "the row band" is one
 * reordering away from painting the column band behind a row handle, with no
 * type error and no test.
 */
export function handleFor(
  handles: readonly HandlePosition[],
  side: HandleSide,
): HandlePosition | null {
  return handles.find((handle) => handle.side === side) ?? null;
}

/** Whether two band rects describe the same band.
 *
 * The writer of the preview overlay needs this because `targetBandRect` builds
 * a fresh object per call and the overlay is `$state.raw` — a blind assignment
 * re-renders the whole overlay subtree on every `pointermove`. Beside the type,
 * so a fifth field on `BandRect` is compared in one place rather than in a
 * hand-written chain that silently does not mention it.
 */
export function sameBandRect(a: BandRect | null, b: BandRect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

/** Shared empty set for tables with no merged cells — `hasSpans` lets the
 * hot scan path skip the span walk entirely in the common case. */
const EMPTY_OCCUPIED: ReadonlySet<number> = new Set<number>();
/** The empty row-list form of {@link EMPTY_OCCUPIED}, for the unspanned branch
 * of `headerPressedState`, which reads no set at all. */
const EMPTY_OCCUPIED_ROWS: readonly ReadonlySet<number>[] = [];

/** Whether any cell in the table spans, i.e. whether the logical-column walk
 * can differ from the DOM index at all. Deliberately NOT cached — a merge flips
 * the answer with no change to the table element's identity, so an
 * identity-keyed cache would feed wrong logical columns into `cellIndices`: a
 * wrong handle, not a slow one. See docs/details/editor-tables.md. */
function hasSpans(tableEl: HTMLTableElement): boolean {
  for (let i = 0; i < tableEl.rows.length; i++) {
    const cells = tableEl.rows[i]!.cells;
    for (let j = 0; j < cells.length; j++) {
      const cell = cells[j]!;
      if ((cell.colSpan || 1) > 1 || (cell.rowSpan || 1) > 1) return true;
    }
  }
  return false;
}

/** Narrow an unknown node to a table cell. `HTMLTableCellElement` is
 * referenced through `typeof` so the check is a plain `false` outside a DOM
 * realm (a server import, a worker) rather than a `ReferenceError`; the
 * `nodeName` fallback is what a cross-realm cell (an iframe document, or
 * jsdom's separate window) actually needs, and it is the only thing that
 * justifies the assertion of the full cell interface. */
export function asTableCell(dom: unknown): HTMLTableCellElement | null {
  if (typeof HTMLTableCellElement !== "undefined" && dom instanceof HTMLTableCellElement) {
    return dom;
  }
  const name = (dom as Element | null | undefined)?.nodeName;
  return name === "TD" || name === "TH" ? (dom as HTMLTableCellElement) : null;
}

/**
 * EVERY row's occupied-column set, in one walk.
 *
 * **The ONE implementation of this answer.** There used to be a second one —
 * a per-row replay that walked the rows above the one asked about — and the
 * two disagreed: the replay advanced its cursor against the TARGET row's
 * occupied set rather than the current row's, so a row whose predecessor's
 * rowspan shifted it sideways was placed at the wrong grid column. The
 * staircase that exposed it is `row0: A(rowspan 2) | row1: B(rowspan 2) |
 * row2: C`, whose row-2 occupied set is `{1}` (B claims column 1 there) and
 * not `{0}`. A second spelling of an answer is a shared definition not yet
 * written, and this one was written twice and drifted.
 *
 * The walk carries each contributing row as a `{ columns, lastRow }` pair and
 * expires the ones whose `lastRow` has passed. A cell in row `i` with
 * `rowspan: r` covers rows `i … i + r - 1`, so it reaches row `index` exactly
 * while `lastRow >= index` — which is the expiry test below.
 *
 * `lastRow` bounds the walk to the rows up to and including it, so the
 * single-row reader does not pay for the whole table.
 */
function walkOccupiedColumns(
  table: HTMLTableElement | null,
  lastRow = Number.POSITIVE_INFINITY,
): Set<number>[] {
  if (!table) return [];
  const rows = table.rows;
  const out: Set<number>[] = [];
  // Rows above the current one whose rowspan reaches into it.
  let pending: { columns: number[]; lastRow: number }[] = [];
  for (let index = 0; index < rows.length && index <= lastRow; index++) {
    pending = pending.filter((entry) => entry.lastRow >= index);
    const occupied = new Set<number>();
    for (const entry of pending) for (const column of entry.columns) occupied.add(column);
    out.push(occupied);
    let column = 0;
    for (const cell of rows[index]!.cells) {
      while (occupied.has(column)) column++;
      const rowSpan = cell.rowSpan || 1;
      const colSpan = cell.colSpan || 1;
      if (rowSpan > 1) {
        const columns: number[] = [];
        for (let offset = 0; offset < colSpan; offset++) columns.push(column + offset);
        pending.push({ columns, lastRow: index + rowSpan - 1 });
      }
      column += colSpan;
    }
  }
  return out;
}

/**
 * EVERY row's occupied-column set, in one walk.
 *
 * Exported for its truth-table test, not for a host: `table-handles.dom.test.ts`
 * walks real rowspan/colspan tables through this and asserts the HAND-COMPUTED
 * occupied set for every row. See docs/details/editor-tables.md.
 */
export function occupiedColumnsByRow(table: HTMLTableElement | null): Set<number>[] {
  return walkOccupiedColumns(table);
}

/**
 * Logical columns already claimed by `rowSpan` cells in rows BEFORE `row`.
 *
 * A THIN VIEW of {@link walkOccupiedColumns}, not a second walk: it reads the
 * one implementation's answer for the row asked about. A caller that needs
 * several rows' sets pays for one walk and threads them (see
 * `pointerToCellByScan`), because calling this per row was O(rows² × cells).
 *
 * `rowIndex` is a parameter, not something to look up: every caller already
 * has it, and deriving it here meant an `[...table.rows]` spread plus an
 * `indexOf` on every call.
 *
 * `table` is the CALLER's table, not `row.closest('table')` — a re-derived
 * table is a second, independent answer to "which table are we resolving
 * columns against", and nothing forced the two to agree.
 */
function occupiedColumnsBeforeRow(table: HTMLTableElement | null, rowIndex: number): Set<number> {
  if (rowIndex < 0) return new Set<number>();
  return walkOccupiedColumns(table, rowIndex)[rowIndex] ?? new Set<number>();
}

function logicalColumnIndexWith(
  occupied: ReadonlySet<number>,
  row: HTMLTableRowElement,
  cell: HTMLTableCellElement,
): number {
  let column = 0;
  for (const current of row.cells) {
    while (occupied.has(column)) column++;
    if (current === cell) return column + 1;
    column += current.colSpan || 1;
  }
  return -1;
}

/**
 * The cell's 1-based logical column, resolved against the ONE occupied-column
 * walk.
 *
 * `occupied` is the row's occupied set, threaded in by the caller that already
 * has it — `pointerToCellByScan` walks every row of a table in one pass and
 * pays for the sets once, and `cellIndices` asks the same question per cell.
 * A caller with no set in hand reads it from the walk.
 */
function logicalColumnIndex(
  table: HTMLTableElement | null,
  row: HTMLTableRowElement,
  cell: HTMLTableCellElement,
  rowIndex: number,
  occupied?: ReadonlySet<number>,
): number {
  return logicalColumnIndexWith(occupied ?? occupiedColumnsBeforeRow(table, rowIndex), row, cell);
}

/**
 * `(rowIndex, logicalColumnIndex)` for a cell, taking the `hasSpans` answer
 * ONCE for the whole table.
 *
 * The span walk costs a `Set` plus a rows×cells walk, and without merged cells
 * it can only ever produce the identity mapping — so one `hasSpans` walk
 * replaces it, and a caller that needs several cells from the same table
 * (`headerPressedState` asks one question per row) gets O(rows) instead of
 * O(rows² × cells). See docs/details/editor-tables.md.
 */
function cellIndices(
  tableEl: HTMLTableElement,
  row: HTMLTableRowElement,
  cell: HTMLTableCellElement,
  rowIndex: number,
  spanned: boolean,
  occupied?: ReadonlySet<number>,
): { rowIndex: number; colIndex: number } | null {
  if (rowIndex < 0) return null;
  if (!spanned) {
    // No merged cells: logical column === DOM index + 1, exactly.
    const col = Array.prototype.indexOf.call(row.cells, cell);
    return col < 0 ? null : { rowIndex, colIndex: col + 1 };
  }
  const colIndex = logicalColumnIndex(tableEl, row, cell, rowIndex, occupied);
  return colIndex < 0 ? null : { rowIndex, colIndex };
}

export function cellAtLogicalColumn(
  row: HTMLTableRowElement,
  column: number,
  rowIndex?: number,
  /** Pre-built by {@link occupiedColumnsByRow}. A caller looping over a
   * table's rows pays for the sets once rather than once per lookup — the
   * difference between O(rows × cells) and O(rows² × cells). */
  occupied?: ReadonlySet<number>,
): HTMLTableCellElement | null {
  // ONE `closest('table')`, and one "no table" answer: a re-derived table is a
  // second, independent answer to which table we resolve columns against, and
  // nothing forced the two to agree.
  const table = row.closest("table");
  const index = rowIndex ?? Array.prototype.indexOf.call(table?.rows ?? [], row);
  const occupiedColumns = occupied ?? occupiedColumnsBeforeRow(table, index);
  let currentColumn = 0;
  for (const cell of row.cells) {
    while (occupiedColumns.has(currentColumn)) currentColumn++;
    const span = cell.colSpan || 1;
    if (column > currentColumn && column <= currentColumn + span) return cell;
    currentColumn += span;
  }
  return null;
}

/** The table's logical column count: the widest row once colspans are summed,
 * so a merged cell does not make the grid read narrower than it renders.
 *
 * A full rows×cells walk, which is why `caretCellInfo` below exposes it as a
 * LAZY getter: no hot-path caller reads it. */
function tableLogicalCols(tableEl: HTMLTableElement): number {
  let cols = 0;
  for (let r = 0; r < tableEl.rows.length; r++) {
    const cells = tableEl.rows[r]!.cells;
    let width = 0;
    for (let c = 0; c < cells.length; c++) width += cells[c]!.colSpan || 1;
    if (width > cols) cols = width;
  }
  return cols;
}

/** The caret's cell / row / table, resolved from the selection — the part
 * `caretCellInfo` and `caretTableEl` share. One `$from` walk, one `nodeDOM`
 * read, two `closest` calls; no index work and no `hasSpans`.
 *
 * Every read of `editor.state.selection` is guarded, because each caller
 * treats a null return as "no caret in a table" rather than an error: a
 * partially-stubbed editor must get that same null, not a TypeError through a
 * `$derived` — which Svelte reports as a swallowed console error and which
 * would blank the whole bubble. */
function caretContext(editor: Editor): {
  cellEl: HTMLTableCellElement;
  rowEl: HTMLTableRowElement;
  tableEl: HTMLTableElement;
} | null {
  let $from: {
    depth: number;
    node: (d: number) => { type: { name: string } };
    before: (d: number) => number;
  };
  try {
    $from = editor.state?.selection?.$from as typeof $from;
  } catch {
    return null;
  }
  if (!$from || typeof $from.node !== "function") return null;
  // tiptap's schema: regular cells are `tableCell`, header cells are
  // `tableHeader` (not `tableHeaderCell` — that name matches nothing).
  for (let depth = $from.depth; depth >= 0; depth--) {
    const node = $from.node(depth);
    if (node.type.name === "tableCell" || node.type.name === "tableHeader") {
      let cellDom: unknown;
      try {
        cellDom = editor.view.nodeDOM($from.before(depth));
      } catch {
        return null;
      }
      const cellEl = asTableCell(cellDom);
      const rowEl = cellEl?.closest("tr");
      const tableEl = cellEl?.closest("table");
      if (!cellEl || !rowEl || !tableEl) return null;
      return { cellEl, rowEl, tableEl };
    }
  }
  return null;
}

/**
 * The table element the caret is in, or `null` — the CHEAP half of
 * {@link caretCellInfo}, at O(selection depth) instead of O(rows × cells).
 *
 * The pointer path needs exactly this on every `pointermove`, and it may NOT
 * cache the answer: "the caret left the table" is the one signal that owns the
 * handle reset, so a cached element would let the handles survive the caret.
 * The answer had to get cheaper rather than cached. See
 * docs/details/editor-tables.md.
 */
export function caretTableEl(editor: Editor): HTMLTableElement | null {
  return caretContext(editor)?.tableEl ?? null;
}

/** Find the table node + the cell the caret sits in. Returns null outside tables.
 * Note: geometry uses logical column spans for merged cells; a nonuniform
 * grid can still have ambiguous DOM geometry until the merge is split. */
export function caretCellInfo(editor: Editor): {
  tableEl: HTMLTableElement;
  /** The cell the caret is in — the element every caller actually wanted,
   * returned so they stop re-deriving it. */
  cell: HTMLTableCellElement;
  /** 1-based */
  row: number;
  /** 1-based */
  col: number;
  rows: number;
  /** Lazy: a full table walk. No production caller reads it on a hot path. */
  readonly cols: number;
} | null {
  const context = caretContext(editor);
  if (!context) return null;
  const { cellEl, rowEl, tableEl } = context;
  // Index loops over the LIVE collections: this runs on every rAF-coalesced
  // bubble refresh and from the handle hover path, so it allocates nothing.
  const rowIndex = Array.prototype.indexOf.call(tableEl.rows, rowEl);
  // One `hasSpans` walk for the whole table, so the common unmerged case
  // skips the per-row `Set` walk entirely.
  const indices = cellIndices(tableEl, rowEl, cellEl, rowIndex, hasSpans(tableEl));
  if (!indices) return null;
  return {
    tableEl,
    cell: cellEl,
    row: indices.rowIndex + 1,
    col: indices.colIndex,
    rows: tableEl.rows.length,
    get cols() {
      return tableLogicalCols(tableEl);
    },
  };
}
/** Whether the given 1-based row / logical column are header rows/columns —
 * i.e. the `aria-pressed` state of `toggleHeaderRow` / `toggleHeaderColumn`.
 *
 * SINGLE home for the rule: `TableHandles` reads it for a band handle and
 * `ContextBubble` for the keyboard table section, and both need the same
 * answer.
 *
 * `row` and `col` are 1-based; `col` is a LOGICAL column, so a merged cell
 * resolves the same way `cellAtLogicalColumn` does everywhere else. A missing
 * entry means "don't render the attribute" — the row/column is not addressable
 * (empty table, detached DOM), which is deliberately distinct from `false`.
 * See docs/details/editor-tables.md.
 */
export function headerPressedState(
  tableEl: HTMLTableElement,
  row: number,
  col: number,
): { row?: boolean; column?: boolean } {
  const none: { row?: boolean; column?: boolean } = {};
  if (!tableEl) return none;
  const spanned = hasSpans(tableEl);
  try {
    const rowEl = row > 0 ? tableEl.rows[row - 1] : null;
    if (rowEl && rowEl.cells.length > 0) {
      let allHeader = true;
      for (let i = 0; i < rowEl.cells.length; i++) {
        if (rowEl.cells[i]!.tagName !== "TH") {
          allHeader = false;
          break;
        }
      }
      none.row = allHeader;
    }
    if (col > 0 && tableEl.rows.length > 0) {
      // ONE `hasSpans` walk decides the whole column — supplied by the
      // caller, which has already walked the table. Without spans, logical
      // column `col` IS `cells[col - 1]`, so the question is one `tagName`
      // read per row: O(rows), no allocation.
      let allHeader = true;
      // "Unaddressable" is a third answer, not `false` — see the docstring.
      // A `col` past the grid width resolves no cell on ANY row, and
      // treating that as "this column is not a header" announces the
      // opposite of the truth to a screen reader. And "resolves no cell" is
      // not evidence of that on its own: `cellAtLogicalColumn` also returns
      // null when a row is FULLY COVERED by rowspans from above, and that
      // row says nothing about whether the column exists. So the
      // discriminator is "did ANY row resolve a cell", counted from the
      // SAME walk rather than from a second one.
      let resolved = 0;
      // The SPANNED branch's per-row `occupied` sets, built ONCE for the whole
      // column rather than one lookup at a time.
      const occupiedByRow = spanned ? occupiedColumnsByRow(tableEl) : EMPTY_OCCUPIED_ROWS;
      for (let i = 0; i < tableEl.rows.length; i++) {
        const cell = spanned
          ? cellAtLogicalColumn(tableEl.rows[i]!, col, i, occupiedByRow[i])
          : (tableEl.rows[i]!.cells[col - 1] ?? null);
        if (!cell) continue;
        resolved++;
        if (cell.tagName !== "TH") {
          allHeader = false;
          break;
        }
      }
      if (resolved > 0) none.column = allHeader;
    }
  } catch {
    // Table gone mid-read — leave the entries off.
    return {};
  }
  return none;
}

/**
 * Notion's rule: the handle set follows the cell the pointer is over, with
 * hysteresis — the previous set survives until the pointer crosses into a
 * different row or column. `prev` keeps handle-flip flops from killing the
 * button while it is being aimed at.
 */
export function computeHandles(
  prev: HandlePosition[],
  cell: CellGeometry,
  tableRect: DOMRect,
): HandlePosition[] {
  // Destructured, not indexed: naming the two halves answers "is a third
  // handle possible?" by construction — the row handle and the column handle
  // are the two, and the type says so.
  const rowHandle: HandlePosition = {
    side: "row",
    index: cell.row,
    x: tableRect.left,
    // `rectMidY`, not `cell.rect.top + cell.rect.height / 2` inlined: the
    // module-wide fence for "what is this rect's midpoint" bans three
    // spellings, and `rectMidY` takes the EDGE pair — a `CellGeometry.rect`
    // is a full `DOMRect`, so `top`/`bottom` are both present.
    //
    // The ROW's bounds when the cell spans rows (`rowRect`), for the reason the
    // column handle uses `colRect`: a tall merged cell's midpoint is the border
    // between two of the rows it covers, so the handle sat on neither.
    y: rectMidY((cell.rowRect ?? cell.rect).top, (cell.rowRect ?? cell.rect).bottom),
  };
  const colHandle: HandlePosition = {
    side: "column",
    index: cell.col,
    // The COLUMN's centre, not a spanning cell's midpoint.
    x: rectMidX(cell.colRect ?? cell.rect),
    y: tableRect.top,
  };
  const next: HandlePosition[] = [rowHandle, colHandle];
  // Order-independent: look up by side so any prev order/length still
  // hits the hysteresis fast path instead of thrashing.
  const prevRow = prev.find((h) => h.side === "row");
  const prevCol = prev.find((h) => h.side === "column");
  // **Geometry is part of the identity test, not just the indices.** This array
  // positions the `.tbl-handle` buttons, while `targetBandRect` — which the
  // component calls on the very next line, with the SAME rects — positions the
  // `.tbl-preview` band. A row that MOVED or RESIZED with the cell's index
  // unchanged would leave the band tracking it and the handles frozen at their
  // old `position: fixed` coordinates: the handle no longer sits on the row it
  // names, and `onHandleClick` reads `openRect` off that stale button.
  //
  // `!==` rather than an epsilon, deliberately: this is exact-rect comparison,
  // not a reposition decision. `REPOSITION_EPSILON_PX` is a per-FRAME scroll
  // threshold and this is a correctness invariant — a half-pixel drift still
  // puts the button a half-pixel off its row, and the caller only pays for the
  // array when something actually moved. See docs/details/editor-tables.md.
  if (
    prevRow?.index === cell.row &&
    prevCol?.index === cell.col &&
    prev.length === 2 &&
    prevRow.x === rowHandle.x &&
    prevRow.y === rowHandle.y &&
    prevCol.x === colHandle.x &&
    prevCol.y === colHandle.y
  )
    return prev;
  return next;
}

/**
 * Row/column under the pointer — elementFromPoint reads the hit cell's rect;
 * the rect scan runs ONLY when no hit test exists at all (jsdom). A spanning
 * cell resolves to the column under the pointer and carries its bounds as
 * `colRect`. `tableRect` is an optional pre-read rect, to avoid a second layout.
 * See docs/details/editor-tables.md §Hit testing.
 */
export function pointerToCell(
  tableEl: HTMLTableElement,
  clientX: number,
  clientY: number,
  tableRect?: DOMRect,
): CellGeometry | null {
  const rect = tableRect ?? tableEl.getBoundingClientRect();
  const hasLayout = rect.width !== 0 || rect.height !== 0 || rect.top !== 0 || rect.left !== 0;
  if (
    hasLayout &&
    (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom)
  )
    return null;
  // Shadow-DOM-safe hit test via the shared seam — `document.elementFromPoint`
  // retargets to the host for shadow content, so the table's own root is
  // preferred. The seam is the single home and is what `menu-dom.dom.test.ts`
  // stubs; an inline copy here is how the two would drift.
  const el = elementFromPointFor(tableEl, clientX, clientY);
  const cell = asTableCell(el?.closest("td,th"));
  if (cell && tableEl.contains(cell)) {
    const rowEl = cell.closest("tr");
    if (rowEl) {
      // Index loop over the live collection: no `[...tableEl.rows]` copy per
      // pointermove for one index lookup.
      const indices = cellIndices(
        tableEl,
        rowEl,
        cell,
        Array.prototype.indexOf.call(tableEl.rows, rowEl),
        hasSpans(tableEl),
      );
      if (indices) {
        return cellHit(
          tableEl,
          cell,
          indices.rowIndex,
          indices.colIndex,
          cell.getBoundingClientRect(),
          clientX,
          clientY,
        );
      }
    }
  }
  // Scan fallback — for jsdom, which has no `elementFromPoint` at all, and so
  // is genuinely the "no hit test available" case. Gated on AVAILABILITY, not
  // on the hit test having missed: a working hit test that misses means the
  // pointer is on the table's own chrome (a `border-spacing` gap, a
  // `<caption>`, the `.tableWrapper` tiptap wraps tables in) or inside a
  // NESTED table (where `rowEl` is the inner row and `indexOf` is -1), and
  // scanning every cell for that is a forced layout plus rows×cells rect
  // reads on a per-`pointermove` path — to return "no cell", which is the
  // honest answer anyway.
  //
  // Availability comes from the SEAM, resolved the same way the hit test
  // above resolves one: `document.elementFromPoint` is the one root the seam
  // does not prefer.
  if (canHitTestFromPoint(tableEl)) return null;
  return pointerToCellByScan(tableEl, clientX, clientY);
}

/** The geometry for a hit on `cell`: a spanning cell names the band under the pointer on BOTH axes. See docs/details/editor-tables.md §Hit testing. */
function cellHit(
  tableEl: HTMLTableElement,
  cell: HTMLTableCellElement,
  rowIndex: number,
  firstColumn: number,
  rect: DOMRect,
  clientX: number,
  clientY: number,
  occupiedByRow?: readonly ReadonlySet<number>[],
): CellGeometry {
  let row = rowIndex;
  let rowRect: { top: number; bottom: number } | undefined;
  if ((cell.rowSpan || 1) > 1) {
    const hit = rowAtY(tableEl, clientY, rowIndex, cell.rowSpan || 1);
    row = hit.index;
    rowRect = hit.bounds;
  }
  const colSpan = cell.colSpan || 1;
  if (colSpan === 1) {
    return rowRect
      ? { row: row + 1, col: firstColumn, rect, rowRect }
      : { row: row + 1, col: firstColumn, rect };
  }
  const sets = occupiedByRow ?? occupiedColumnsByRow(tableEl);
  const col = columnAtX(tableEl, clientX, firstColumn, colSpan, sets);
  const geometry: CellGeometry = {
    row: row + 1,
    col,
    rect,
    colRect: columnBoundsWith(tableEl, col, sets) ?? undefined,
  };
  if (rowRect) geometry.rowRect = rowRect;
  return geometry;
}

/** The covered row under `clientY` inside a rowspan cell — `columnAtX`'s twin. */
function rowAtY(
  tableEl: HTMLTableElement,
  clientY: number,
  first: number,
  span: number,
): { index: number; bounds: { top: number; bottom: number } } {
  let nearest = first;
  let bounds = { top: 0, bottom: 0 };
  let distance = Number.POSITIVE_INFINITY;
  const last = Math.min(first + span, tableEl.rows.length) - 1;
  for (let index = first; index <= last; index++) {
    const r = tableEl.rows[index]!.getBoundingClientRect();
    if (clientY >= r.top && clientY <= r.bottom) {
      return { index, bounds: { top: r.top, bottom: r.bottom } };
    }
    const mid = rectMidY(r.top, r.bottom);
    if (Math.abs(clientY - mid) < distance) {
      distance = Math.abs(clientY - mid);
      nearest = index;
      bounds = { top: r.top, bottom: r.bottom };
    }
  }
  return { index: nearest, bounds };
}

/** Rect-scan hit test — the `pointerToCell` fallback for an environment with no
 * `elementFromPoint` (jsdom, where tests stub per-cell rects rather than
 * layout; internal, use `pointerToCell`).
 *
 * Both quadratic factors are out: the per-row `occupied` set is computed ONCE
 * per row and threaded through every cell in it, and the logical column is
 * accumulated in the same walk rather than re-derived per candidate cell. */
function pointerToCellByScan(
  tableEl: HTMLTableElement,
  clientX: number,
  clientY: number,
): CellGeometry | null {
  // Hoisted out of the row loop, not just the cell loop: `hasSpans` is a
  // full-table walk of every cell's colspan/rowspan. One call, one answer.
  const spanned = hasSpans(tableEl);
  // The occupied sets for EVERY row, read once. Asking per row replayed the
  // rows above it — O(rows² × cells) on a table with merged cells, on a
  // pointermove.
  const occupiedByRow = spanned ? occupiedColumnsByRow(tableEl) : EMPTY_OCCUPIED_ROWS;
  for (let rowIdx = 0; rowIdx < tableEl.rows.length; rowIdx++) {
    const tr = tableEl.rows[rowIdx]!;
    const r = tr.getBoundingClientRect();
    if (clientY < r.top || clientY > r.bottom) continue;
    // Also out of the cell loop — the expensive part of the span math.
    const occupied = occupiedByRow[rowIdx] ?? EMPTY_OCCUPIED;
    // The logical column is ACCUMULATED as the loop goes, not asked for per
    // hit: asking per hit would re-walk `row.cells` from index 0 to find the
    // cell the loop already has.
    let column = 0;
    for (const cell of tr.cells) {
      while (occupied.has(column)) column++;
      const logicalColumn = column + 1; // 1-BASED, as `logicalColumnIndex` is
      const c = cell.getBoundingClientRect();
      if (clientX >= c.left && clientX <= c.right) {
        return cellHit(
          tableEl,
          cell,
          rowIdx,
          logicalColumn,
          c,
          clientX,
          clientY,
          spanned ? occupiedByRow : undefined,
        );
      }
      column += cell.colSpan || 1;
    }
  }
  return null;
}

/** Rect of the whole row/column band the handle targets (for hover preview).
 *
 * `null` is a real answer, not a failure: a handle whose row was deleted, or a
 * column index past the grid, has no rect. Every caller must treat it as
 * "clear the preview" — see `TableHandles.svelte`'s `setPreview`.
 *
 * The COLUMN half measures the COLUMN (`columnBounds`), not a cell: a ragged
 * table has no cell at that index in the first row, and a merged cell would
 * report its whole span as one band. See §Hit testing. */
export function targetBandRect(
  // `Pick`, not the whole handle: this reads the axis and the index and nothing
  // else, and the DRAG path has no anchor point to give — it paints a drop band
  // from a bare target index.
  handle: Pick<HandlePosition, "side" | "index">,
  tableEl: HTMLTableElement,
  tableRect: DOMRect,
): BandRect | null {
  if (handle.side === "row") {
    const rowEl = tableEl.rows[handle.index - 1];
    if (!rowEl) return null;
    const r = rowEl.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }
  const band = columnBounds(tableEl, handle.index);
  if (!band) return null;
  return {
    x: band.left,
    y: tableRect.top,
    w: band.right - band.left,
    h: tableRect.height,
  };
}

/** How many bands `side` has: rows, or LOGICAL columns, so a spanning cell counts
 * every band it covers. */
export function bandCount(tableEl: HTMLTableElement, side: HandleSide): number {
  return side === "row" ? tableEl.rows.length : tableLogicalCols(tableEl);
}

/**
 * The 1-based row/column a DRAG over `tableEl` at `(clientX, clientY)` is
 * dropping on — clamped to the table, so a pointer above/beside it names the
 * first band and one past the end names the last.
 *
 * `null` is a real answer for the column axis only: the pointer is inside the
 * table horizontally but over no cell (a `border-spacing` gap, a `<caption>`),
 * where the honest reply is "keep the target you had" rather than snapping to
 * an edge. The row axis always answers, because it scans the row RECTS instead
 * of asking a cell: a row covered by a `rowspan` from above owns no cell of its
 * own, and `pointerToCell` would report the row the covering cell STARTS in —
 * the wrong drop target for a pointer over the row's middle.
 *
 * The row scan reads every row's rect per move. A drag is user-paced and the
 * row set is exactly what the answer is computed against, so this is not the
 * per-frame hot path the hover band is.
 */
export function dropTargetIndex(
  side: HandleSide,
  tableEl: HTMLTableElement,
  clientX: number,
  clientY: number,
  tableRect?: DOMRect,
): number | null {
  const rect = tableRect ?? tableEl.getBoundingClientRect();
  if (side === "row") {
    const rows = tableEl.rows.length;
    if (rows === 0) return null;
    if (clientY <= rect.top) return 1;
    if (clientY >= rect.bottom) return rows;
    for (let index = 0; index < rows; index++) {
      if (clientY <= tableEl.rows[index]!.getBoundingClientRect().bottom) return index + 1;
    }
    return rows;
  }
  const cols = tableLogicalCols(tableEl);
  if (cols === 0) return null;
  if (clientX <= rect.left) return 1;
  if (clientX >= rect.right) return cols;
  const cell = pointerToCell(tableEl, clientX, clientY, rect);
  return cell ? Math.min(cell.col, cols) : null;
}

/** One logical column's viewport bounds: a real cell's, or a slice of the
 * spanning cell that starts it. See docs/details/editor-tables.md §Hit testing. */
function columnBoundsWith(
  tableEl: HTMLTableElement,
  column: number,
  occupiedByRow: readonly ReadonlySet<number>[],
): { left: number; right: number } | null {
  let spanning: { cell: HTMLTableCellElement; start: number } | null = null;
  for (let index = 0; index < tableEl.rows.length; index++) {
    const row = tableEl.rows[index]!;
    const cell = cellAtLogicalColumn(row, column, index, occupiedByRow[index]);
    if (!cell) continue;
    const span = cell.colSpan || 1;
    if (span === 1) {
      const rect = cell.getBoundingClientRect();
      return { left: rect.left, right: rect.right };
    }
    spanning ??= {
      cell,
      start: logicalColumnIndex(tableEl, row, cell, index, occupiedByRow[index]),
    };
  }
  if (!spanning) return null;
  const rect = spanning.cell.getBoundingClientRect();
  const width = rect.width / (spanning.cell.colSpan || 1);
  const offset = column - spanning.start;
  return { left: rect.left + width * offset, right: rect.left + width * (offset + 1) };
}

/** {@link columnBoundsWith} with the table's occupied sets taken once. */
function columnBounds(tableEl: HTMLTableElement, column: number) {
  return columnBoundsWith(tableEl, column, occupiedColumnsByRow(tableEl));
}

/** The covered column under `clientX`, inside a cell that spans several. */
function columnAtX(
  tableEl: HTMLTableElement,
  clientX: number,
  first: number,
  span: number,
  occupiedByRow: readonly ReadonlySet<number>[],
): number {
  let nearest = first;
  let distance = Number.POSITIVE_INFINITY;
  for (let column = first; column < first + span; column++) {
    const band = columnBoundsWith(tableEl, column, occupiedByRow);
    if (!band) continue;
    if (clientX >= band.left && clientX <= band.right) return column;
    const mid = rectMidX(band);
    if (Math.abs(clientX - mid) < distance) {
      distance = Math.abs(clientX - mid);
      nearest = column;
    }
  }
  return nearest;
}
