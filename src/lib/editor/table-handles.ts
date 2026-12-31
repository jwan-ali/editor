// Notion-style table handles: the geometry. It lives here rather than in the Svelte
// component so it is testable without one. The commands are in `table-commands.ts`.

import type { Editor } from "@tiptap/core";
import { readCellGrid, type CellGrid, type CellPlace } from "./cell-grid.js";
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

/** The same place? `targetBandRect` returns a new object on every move. */
export function sameBandRect(a: BandRect | null, b: BandRect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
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
 * The caret's cell and table. Null also for an editor that cannot be read: an error thrown here,
 * inside a `$derived`, would blank the bubble.
 */
function caretContext(
  editor: Editor,
): { cell: HTMLTableCellElement; tableEl: HTMLTableElement } | null {
  try {
    const $from = editor.state?.selection?.$from;
    if (typeof $from?.node !== "function") return null;
    for (let depth = $from.depth; depth >= 0; depth--) {
      const { name } = $from.node(depth).type;
      if (name !== "tableCell" && name !== "tableHeader") continue;
      const cell = asTableCell(editor.view.nodeDOM($from.before(depth)));
      const tableEl = cell?.closest("table");
      return cell && tableEl ? { cell, tableEl } : null;
    }
  } catch {
    // The view is gone.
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

/** The caret's cell and where it is. */
export function caretCellInfo(
  editor: Editor,
): (CellPlace & { tableEl: HTMLTableElement; cell: HTMLTableCellElement; rows: number }) | null {
  const context = caretContext(editor);
  if (!context) return null;
  const { cell, tableEl } = context;
  const grid = readCellGrid(tableEl);
  const place = grid.placeOf(cell);
  return place && { tableEl, cell, ...place, rows: grid.rows };
}

/**
 * The pressed state of the header toggles for a row and a column. A missing entry means there is no
 * such row or column, which is not `false`. See docs/details/editor-tables.md.
 */
export function headerPressedState(
  tableEl: HTMLTableElement,
  row: number,
  col: number,
): { row?: boolean; column?: boolean } {
  if (!tableEl) return {};
  const allHeaders = (cells: HTMLTableCellElement[]) =>
    cells.length > 0 ? cells.every((cell) => cell.tagName === "TH") : undefined;
  return {
    row: allHeaders([...(tableEl.rows[row - 1]?.cells ?? [])]),
    column: allHeaders(readCellGrid(tableEl).column(col)),
  };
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
  const hit = asTableCell(el?.closest("td,th"));
  const grid = readCellGrid(tableEl);
  if (hit && grid.placeOf(hit)) return cellHit(tableEl, grid, hit, clientX, clientY);
  // A hit test that MISSES is an answer: the pointer is over a gap, a caption or a nested table.
  // The scan is for where there is none (jsdom).
  if (canHitTestFromPoint(tableEl)) return null;
  const within = (at: number, from: number, to: number) => at >= from && at <= to;
  for (const rowEl of tableEl.rows) {
    const r = rowEl.getBoundingClientRect();
    if (!within(clientY, r.top, r.bottom)) continue;
    for (const cell of rowEl.cells) {
      const c = cell.getBoundingClientRect();
      if (within(clientX, c.left, c.right)) return cellHit(tableEl, grid, cell, clientX, clientY);
    }
  }
  return null;
}

/** A spanning cell names the band under the pointer on BOTH axes. See
 * docs/details/editor-tables.md §Hit testing. */
function cellHit(
  tableEl: HTMLTableElement,
  grid: CellGrid,
  cell: HTMLTableCellElement,
  clientX: number,
  clientY: number,
): CellGeometry {
  const { row, col } = grid.placeOf(cell)!;
  const hit: CellGeometry = { row, col, rect: cell.getBoundingClientRect() };
  if ((cell.rowSpan || 1) > 1) {
    hit.row = nearestBand(row, cell.rowSpan, clientY, (index) => {
      const rect = tableEl.rows[index - 1]?.getBoundingClientRect();
      return rect && [rect.top, rect.bottom];
    });
    const { top, bottom } = tableEl.rows[hit.row - 1]!.getBoundingClientRect();
    hit.rowRect = { top, bottom };
  }
  if ((cell.colSpan || 1) > 1) {
    hit.col = nearestBand(col, cell.colSpan, clientX, (index) => {
      const bounds = columnBounds(grid, index);
      return bounds && [bounds.left, bounds.right];
    });
    hit.colRect = columnBounds(grid, hit.col) ?? undefined;
  }
  return hit;
}

/** Which of `span` bands from `first` holds `at`, or else has its middle closest. */
function nearestBand(
  first: number,
  span: number,
  at: number,
  bounds: (index: number) => readonly [from: number, to: number] | null | undefined,
): number {
  let nearest = first;
  let distance = Number.POSITIVE_INFINITY;
  for (let index = first; index < first + span; index++) {
    const band = bounds(index);
    if (!band) continue;
    const [from, to] = band;
    if (at >= from && at <= to) return index;
    const away = Math.abs(at - (from + to) / 2);
    if (away >= distance) continue;
    distance = away;
    nearest = index;
  }
  return nearest;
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
  const band = columnBounds(readCellGrid(tableEl), handle.index);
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
  return side === "row" ? tableEl.rows.length : readCellGrid(tableEl).cols;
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
  const { cols } = readCellGrid(tableEl);
  if (cols === 0) return null;
  if (clientX <= rect.left) return 1;
  if (clientX >= rect.right) return cols;
  const cell = pointerToCell(tableEl, clientX, clientY, rect);
  return cell ? Math.min(cell.col, cols) : null;
}

/** One column's viewport bounds: those of a cell of that column alone, or a slice of one that spans
 * it. See docs/details/editor-tables.md §Hit testing. */
function columnBounds(grid: CellGrid, col: number): { left: number; right: number } | null {
  const cells = grid.column(col);
  const cell = cells.find((candidate) => (candidate.colSpan || 1) === 1) ?? cells[0];
  if (!cell) return null;
  const rect = cell.getBoundingClientRect();
  const width = rect.width / (cell.colSpan || 1);
  const left = rect.left + width * (col - grid.placeOf(cell)!.col);
  return { left, right: left + width };
}
