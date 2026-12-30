// Notion-style table handles: the geometry. It lives here rather than in the Svelte
// component so it is testable without one. The commands are in `table-commands.ts`.

import type { Editor } from "@tiptap/core";
import { bubbleFlipFor, rectMidX, rectMidY, TABLE_BUBBLE_HEIGHT_PX } from "./placement.js";

import { canHitTestFromPoint, elementFromPointFor } from "./menu-dom.js";

// Does the table bubble go below its handle? By its measured height, or before the first render by
// a constant.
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

type CellGeometry = {
  row: number;
  col: number;
  /** Viewport rect of the cell's DOM element. */
  rect: DOMRect;
  /** The named COLUMN's bounds when the cell spans; otherwise `rect` is them. */
  colRect?: { left: number; right: number };
  /** The named row's bounds when the cell spans several; otherwise `rect` has them. */
  rowRect?: { top: number; bottom: number };
};

/** The place of a row or a column on screen. */
export type BandRect = { x: number; y: number; w: number; h: number };

/** The handle of one side. Never by index: the array's order is not part of its type. */
export function handleFor(
  handles: readonly HandlePosition[],
  side: HandleSide,
): HandlePosition | null {
  return handles.find((handle) => handle.side === side) ?? null;
}

/**
 * The same place? `targetBandRect` returns a new object every time, and writing one unchanged would
 * render the overlay on every move.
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

/**
 * Does any cell span? Not cached: a merge changes the answer and keeps the element. See
 * docs/details/editor-tables.md.
 */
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

/** `dom` as a table cell, also one of another document, and without a DOM. */
export function asTableCell(dom: unknown): HTMLTableCellElement | null {
  if (typeof HTMLTableCellElement !== "undefined" && dom instanceof HTMLTableCellElement) {
    return dom;
  }
  const name = (dom as Element | null | undefined)?.nodeName;
  return name === "TD" || name === "TH" ? (dom as HTMLTableCellElement) : null;
}

/**
 * The columns of each row that are taken by cells reaching down from rows above it: the ONE
 * implementation. A cell in row `i` with `rowspan: r` covers the rows `i … i + r - 1`.
 *
 * `lastRow` ends the walk early, for a reader of a single row.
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
 * The same for every row. Exported for its table of hand-computed cases in
 * `table-handles.dom.test.ts`.
 */
export function occupiedColumnsByRow(table: HTMLTableElement | null): Set<number>[] {
  return walkOccupiedColumns(table);
}

/**
 * The same for one row. For several rows, walk once and pass the sets on. `table` is the caller's:
 * a second lookup could answer with another one.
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

/** The cell's logical column, from 1. `occupied` is its row's set, when the caller has it. */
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
 * Row and logical column of a cell. Without spans the column is the DOM index, and one `hasSpans`
 * answer covers the whole table.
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
  /** From {@link occupiedColumnsByRow}, for a caller that loops over the rows. */
  occupied?: ReadonlySet<number>,
): HTMLTableCellElement | null {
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

/** The table's logical column count: its widest row, with colspans. Walks every cell. */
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

/**
 * The caret's cell, row and table. Null also for an editor that cannot be read: an error thrown
 * here, inside a `$derived`, would blank the bubble.
 */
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
 * The caret's table, at the cost of the selection's depth. The pointer path asks on every move and
 * must not cache it. See docs/details/editor-tables.md.
 */
export function caretTableEl(editor: Editor): HTMLTableElement | null {
  return caretContext(editor)?.tableEl ?? null;
}

/** The caret's cell and its logical position, or null outside a table. */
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
/**
 * The pressed state of the header toggles for a row and a LOGICAL column, both from 1. A missing
 * entry means there is no such row or column, which is not `false`. See
 * docs/details/editor-tables.md.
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
      // Without spans the column is `cells[col - 1]`, one read per row.
      let allHeader = true;
      // No cell on ANY row means there is no such column. A single row without one may just be
      // covered from above.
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
 * The handles follow the cell under the pointer. `prev` is kept while row and column stay the same,
 * so a handle does not move while the user aims at it.
 */
export function computeHandles(
  prev: HandlePosition[],
  cell: CellGeometry,
  tableRect: DOMRect,
): HandlePosition[] {
  const rowHandle: HandlePosition = {
    side: "row",
    index: cell.row,
    x: tableRect.left,
    // The row's own middle: that of a tall merged cell is the border between two rows.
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
  // The places too, not only the indices: a row that moved or grew must take its handle along.
  // Exact, because a handle half a pixel off is off.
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
 * The cell under the pointer. A spanning cell answers with the column and the row under the
 * pointer, whose bounds are `colRect` and `rowRect`. `tableRect` saves a second layout read. See
 * docs/details/editor-tables.md §Hit testing.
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
  // A hit test that MISSES is an answer: the pointer is over a gap, a caption or a nested table.
  // The scan is for where there is none (jsdom).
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

/** {@link pointerToCell} from the cells' rects. */
function pointerToCellByScan(
  tableEl: HTMLTableElement,
  clientX: number,
  clientY: number,
): CellGeometry | null {
  // Hoisted out of the row loop, not just the cell loop: `hasSpans` is a
  // full-table walk of every cell's colspan/rowspan. One call, one answer.
  const spanned = hasSpans(tableEl);
  // Once for all rows.
  const occupiedByRow = spanned ? occupiedColumnsByRow(tableEl) : EMPTY_OCCUPIED_ROWS;
  for (let rowIdx = 0; rowIdx < tableEl.rows.length; rowIdx++) {
    const tr = tableEl.rows[rowIdx]!;
    const r = tr.getBoundingClientRect();
    if (clientY < r.top || clientY > r.bottom) continue;
    // Also out of the cell loop — the expensive part of the span math.
    const occupied = occupiedByRow[rowIdx] ?? EMPTY_OCCUPIED;
    // Counted along the way.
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

/**
 * The place of the whole row or column of a handle. `null` when it no longer exists: clear the
 * preview. A column is measured as a column, because a cell may span or be missing. See
 * docs/details/editor-tables.md §Hit testing.
 */
export function targetBandRect(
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
 * The row or column, from 1, that a drag at this point drops on. Outside the table it is the first
 * or the last. `null`, for a column only, means "keep the one you had": the pointer is over a gap
 * or a caption.
 *
 * Rows are found by their rects, because a row covered from above has no cell of its own to ask.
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
