// Notion-style table handles — pure logic + commands. The math lives here
// rather than in the Svelte component so it is testable without a DOM.

import type { Editor } from "@tiptap/core";
import { bubbleFlipFor, rectMidX, rectMidY, TABLE_BUBBLE_HEIGHT_PX } from "./placement";

import { focusedChain } from "./menu-dom";
import { canHitTestFromPoint, elementFromPointFor, isDetached, selectElement } from "./menu-dom";

/**
 * `@tiptap/pm/tables`, loaded ON DEMAND, and the one reason the four move
 * commands are `async`.
 *
 * tiptap's table extension has no move-row/column command; prosemirror-tables
 * does (re-exported by `@tiptap/pm`, so this is not a new dependency). But this
 * file is statically reachable from the EAGER barrel — `index.ts` →
 * `editor-menus.ts` → here — and a static VALUE import of a `@tiptap/*` package
 * there would pull the whole tiptap graph into the chunk every host page loads,
 * which is precisely what the module defers behind `mount-editor`'s loader.
 * `surface.dom.test.ts` fences that graph, so the import is dynamic: the first move
 * pays one `import()`, and the band bubble already settles a promise result
 * (`settleActionResult`).
 */
let moveCommands: Promise<typeof import("@tiptap/pm/tables")> | null = null;
function loadMoveCommands(): Promise<typeof import("@tiptap/pm/tables")> {
  moveCommands ??= import("@tiptap/pm/tables");
  return moveCommands;
}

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
function asTableCell(dom: unknown): HTMLTableCellElement | null {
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
  /** Did the table have any `rowSpan`/`colSpan` above 1? Carried out of the
   * walk that resolves the logical column, so a caller that needs it a second
   * time on the SAME table does not pay for it again. Not a cache: it is a
   * value for THIS call, so a merge cannot make it stale. */
  readonly spanned: boolean;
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
  // skips the per-row `Set` walk entirely, carried on the result for the
  // callers that ask a second question about the same table.
  const spanned = hasSpans(tableEl);
  const indices = cellIndices(tableEl, rowEl, cellEl, rowIndex, spanned);
  if (!indices) return null;
  return {
    tableEl,
    cell: cellEl,
    row: indices.rowIndex + 1,
    col: indices.colIndex,
    rows: tableEl.rows.length,
    spanned,
    get cols() {
      return tableLogicalCols(tableEl);
    },
  };
}
/**
 * Which table axis a header action toggles, or `null` for any other id.
 *
 * DERIVED from {@link TABLE_BAND}'s own `side`, so it cannot name an id the band
 * record does not, and the two answers — "which bubble does this action belong
 * on" and "which axis is its pressed state" — are the same field read two ways.
 *
 * SINGLE home, beside `headerPressedState` (the thing it feeds) and `TABLE_BAND`
 * (the thing it reads): answering the axis question per surface lets a rename
 * or a third header-ish action land `aria-pressed` on the wrong axis, or drop
 * it, in ONE surface — no compile error, no test, and precisely the state
 * `headerPressedState` exists to prevent.
 *
 * Narrower than {@link bandSideOf} on purpose: `deleteRow` is a row-band action
 * but it has no `aria-pressed` axis, so this returns `null` for it and the caller
 * renders no attribute. That is why it is not simply `bandSideOf`.
 */
export function headerAxisFor(id: string): TableBandSide | null {
  const side = bandSideOf(id);
  return side && (id === "toggleHeaderRow" || id === "toggleHeaderColumn") ? side : null;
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
  /** The caller's `hasSpans` answer, when it already has one — `caretCellInfo`
   * walks the table to resolve the logical column and carries the result, and
   * this function needs the same answer. A parameter with a DEFAULT would be
   * evaluated before the `!tableEl` guard below, and a null table is a
   * documented input — `hasSpans(null)` throws. Resolved in the body. */
  spannedAnswer?: boolean,
): { row?: boolean; column?: boolean } {
  const none: { row?: boolean; column?: boolean } = {};
  if (!tableEl) return none;
  const spanned = spannedAnswer ?? hasSpans(tableEl);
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

/** The caret-scoped form of {@link headerPressedState}. Null outside a table, or
 * when the caret's cell cannot be located.
 *
 * **No production consumer since the selection bubble narrowed to
 * `mergeOrSplit`** (`SELECTION_TABLE_ACTION_IDS`): the header toggles are band
 * actions, so that bubble never renders one and `TableHandles` uses the
 * band-anchored `headerPressedState` above. Kept on the `internals` seam for a
 * host that rebuilds the bubble, with its tests. */
export function caretHeaderPressedState(
  editor: Editor,
): { row?: boolean; column?: boolean } | null {
  const info = caretCellInfo(editor);
  if (!info) return null;
  // `caretCellInfo` reports `row` AND `col` 1-based, matching
  // `cellAtLogicalColumn`'s column argument — no re-basing here. `info.spanned`
  // is the same table's answer to the question `headerPressedState` would
  // otherwise walk every cell to answer again.
  return headerPressedState(info.tableEl, info.row, info.col, info.spanned);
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

/**
 * How many bands `side` has — `rows.length`, or the first row's LOGICAL width, so a
 * spanning cell counts the bands it covers. Here rather than in the view because it
 * is the same colspan question `columnCell` answers, and `TableHandles` needs it
 * before `moveBandTo` clamps an out-of-range keyboard move.
 */
export function bandCount(tableEl: HTMLTableElement, side: HandleSide): number {
  if (side === "row") return tableEl.rows.length;
  const first = tableEl.rows[0];
  if (!first) return 0;
  let count = 0;
  for (const cell of Array.from(first.cells)) count += cell.colSpan || 1;
  return count;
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

// Band-aware when the handle supplies its index/table (focus the band
// first so the command hits the handle's row/column, not the caret's);
// caret-scoped when called without a band (keyboard table section).
// Every command returns whether it dispatched (false = stale band).

/**
 * WHERE a band command parks the caret before it runs — one axis, not two.
 *
 * A ROW command needs a cell in the target ROW; a COLUMN command needs a cell
 * in the target COLUMN. The other coordinate is the command's business, not
 * the focus's: the old shape asked for both and every caller hardcoded the
 * other one to `1`.
 *
 * **That hardcoded `1` was a bug, and it was silent.** A row whose FIRST
 * logical column is covered by a `rowspan` from an earlier row has no cell at
 * that coordinate — the covering cell lives in the row it starts in, so it is
 * not in this row's own cell list — and `cellAtLogicalColumn` correctly
 * answers "no such cell". `focusCellAt` then returned `false` and the command
 * DECLINED: "Action could not be completed", with the band bubble torn down.
 * The shape is one action away, because the module's own `mergeOrSplit`
 * produces exactly that `rowspan`.
 *
 * So the focus now names the AXIS, and the resolver below finds a cell that
 * actually exists on it. See `focusTargetCell`.
 */
type BandFocus =
  | { kind: "row"; row: number; exact?: boolean }
  | { kind: "column"; col: number; exact?: boolean };

/** The cell in a LOGICAL column to park the caret in, preferring one that does not span. See docs/details/editor-tables.md §Band focus. */
function columnCell(
  tableEl: HTMLTableElement,
  column: number,
  exact = false,
): HTMLTableCellElement | null {
  const occupied = occupiedColumnsByRow(tableEl);
  let spanning: HTMLTableCellElement | null = null;
  for (let index = 0; index < tableEl.rows.length; index++) {
    const cell = cellAtLogicalColumn(tableEl.rows[index]!, column, index, occupied[index]);
    if (!cell) continue;
    if ((cell.colSpan || 1) === 1) return cell;
    spanning ??= cell;
  }
  return exact ? null : spanning;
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

/**
 * An addressable cell for `focus`: one of the row's OWN cells (or the column's),
 * preferring one that does not span the axis, because `prosemirror-tables` acts
 * on the selected cell's whole rectangle. `exact` refuses a spanning cell; a row
 * with no cell of its own has none to give. See docs/details/editor-tables.md
 * §Band focus.
 */
function focusTargetCell(tableEl: HTMLTableElement, focus: BandFocus): HTMLTableCellElement | null {
  if (focus.kind === "row") {
    const cells = tableEl.rows[focus.row - 1]?.cells;
    if (!cells || cells.length === 0) return null;
    for (let i = 0; i < cells.length; i++) {
      if ((cells[i]!.rowSpan || 1) === 1) return cells[i]!;
    }
    return focus.exact ? null : cells[0]!;
  }
  return columnCell(tableEl, focus.col, focus.exact);
}

function focusCellAt(editor: Editor, focus: BandFocus, tableEl: HTMLTableElement): boolean {
  // The table element is required: a document-wide querySelector('table')
  // fallback would silently target the wrong table when the page hosts more
  // than one editor or table. Callers get it from caretCellInfo().
  const cell = focusTargetCell(tableEl, focus);
  if (!cell || isDetached(cell)) return false;
  // `selectElement` owns the posAtDOM + doc-size-bounds + chain tail, so this
  // is one line rather than a second spelling of it; `warn: false` because a
  // band deleted under an open bubble is a normal outcome here, not a broken
  // anchor.
  return selectElement(editor, cell, false);
}

/**
 * Run `run` band-aware when the caller supplies `index` + `tableEl`, else
 * caret-scoped. `focus` is read ONLY on the band path, and the six
 * row/column commands pass their own optional index straight through rather
 * than duplicating this function's caret-scoped branch.
 *
 * `focus` names the AXIS the command acts on — see {@link BandFocus} — and
 * the resolver finds the cell. It is a value no caller can leave unfilled: a
 * parameter with no meaning is dead code, which this module rejects.
 */
function bandCommand(
  editor: Editor,
  index: number | undefined,
  tableEl: HTMLTableElement | undefined,
  focus: BandFocus,
  run: (chain: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>,
): boolean {
  try {
    if (typeof index === "number" && tableEl) {
      if (!focusCellAt(editor, focus, tableEl)) return false;
      // Focus once (focusCellAt already focused): chain without a
      // second focus so the caret isn't yanked twice.
      return run(editor.chain()).run();
    }
    return run(focusedChain(editor)).run();
  } catch {
    return false;
  }
}

/**
 * Move the band at 1-based `from` to 1-based `to`, CLAMPED to the grid.
 *
 * A destination outside the grid is the one "cannot move further" case, and it
 * is deliberately a NO-OP SUCCESS rather than a decline: the band exists and
 * the action is live, so announcing "Action could not be completed" for the
 * first row's Move up would be a lie about a stale band — and it would tear
 * the bubble down for a user who merely found an edge.
 *
 * The table comes from `tableEl` when the caller has it (the drag and the band
 * actions both do) and from the caret otherwise. Dispatch goes through
 * `moveTableRow`/`moveTableColumn` with an explicit `pos` — the document
 * position of a cell in the SOURCE band — rather than focusing first: the
 * prosemirror command resolves the table from that pos, so there is no focus
 * side-effect to undo, and the selection it leaves is the moved band.
 *
 * **A refused move is `false`; only the chunk load rejects.** The two are
 * different faults for the caller: `false` is a decline (stale band, detached
 * cell) and the callers announce it as one, while a rejection is the one fault
 * worth a diagnostic and a host `onError` report. See `planBandMove`.
 */
/** The geometry half of {@link moveBandTo}: `null` for every refusal, `'noop'`
 * for a clamped destination on the source, else the 1-based pair and the
 * pre-move position. Split out so the CHUNK LOAD can sit outside the guard. */
function planBandMove(
  editor: Editor,
  side: TableBandSide,
  from: number,
  to: number,
  tableEl?: HTMLTableElement | null,
): { source: number; target: number; pos: number } | "noop" | null {
  try {
    if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
    const table = tableEl ?? caretCellInfo(editor)?.tableEl ?? null;
    if (!table) return null;
    const count = side === "row" ? table.rows.length : tableLogicalCols(table);
    if (count === 0) return null;
    const source = Math.min(Math.max(Math.round(from), 1), count);
    const target = Math.min(Math.max(Math.round(to), 1), count);
    if (source === target) return "noop";
    const cell = focusTargetCell(
      table,
      side === "row" ? { kind: "row", row: source } : { kind: "column", col: source },
    );
    if (!cell || isDetached(cell)) return null;
    // Read the pos BEFORE awaiting: the position is geometry of the pre-move
    // document, and the await is only the package arriving.
    return { source, target, pos: editor.view.posAtDOM(cell, 0) };
  } catch {
    return null;
  }
}

export async function moveBandTo(
  editor: Editor,
  side: TableBandSide,
  from: number,
  to: number,
  tableEl?: HTMLTableElement | null,
): Promise<boolean> {
  const plan = planBandMove(editor, side, from, to, tableEl);
  if (plan === "noop") return true;
  if (!plan) return false;
  // The chunk load is OUTSIDE the guard: it is the one failure a caller can NAME,
  // so it REJECTS and `commitDrop`'s catch reports it, while every geometry
  // answer stays the documented `false`. A blanket `try` here made that catch
  // unreachable and left a failed reorder with no diagnostic.
  const { moveTableRow, moveTableColumn } = await loadMoveCommands();
  try {
    const command =
      side === "row"
        ? moveTableRow({ from: plan.source - 1, to: plan.target - 1, pos: plan.pos })
        : moveTableColumn({ from: plan.source - 1, to: plan.target - 1, pos: plan.pos });
    return command(editor.state, (tr) => editor.view.dispatch(tr), editor.view);
  } catch {
    return false;
  }
}

/** One step along the axis, for the four band actions. The DRAG passes an
 * absolute destination to {@link moveBandTo}; these name the band and a delta. */
function moveBandBy(
  editor: Editor,
  side: TableBandSide,
  index: number | undefined,
  tableEl: HTMLTableElement | undefined,
  delta: number,
): Promise<boolean> {
  if (typeof index === "number") return moveBandTo(editor, side, index, index + delta, tableEl);
  const info = caretCellInfo(editor);
  if (!info) return Promise.resolve(false);
  const current = side === "row" ? info.row : info.col;
  return moveBandTo(editor, side, current, current + delta, info.tableEl);
}

export const tableHandleCommands = {
  toggleHeaderRow: (editor: Editor, row?: number, tableEl?: HTMLTableElement): boolean =>
    bandCommand(editor, row, tableEl, { kind: "row", row: row ?? 1 }, (c) => c.toggleHeaderRow()),
  toggleHeaderColumn: (editor: Editor, col?: number, tableEl?: HTMLTableElement): boolean =>
    bandCommand(editor, col, tableEl, { kind: "column", col: col ?? 1 }, (c) =>
      c.toggleHeaderColumn(),
    ),
  // Each of the six row/column commands is a bare delegation: `bandCommand`
  // owns the caret-scoped fallback (no index, or no table) inside its own
  // `try`, so a copy of that branch is a second implementation to drift.
  addRowBefore: (editor: Editor, row?: number, tableEl?: HTMLTableElement): boolean =>
    bandCommand(editor, row, tableEl, { kind: "row", row: row ?? 1 }, (c) => c.addRowBefore()),
  addRowAfter: (editor: Editor, row?: number, tableEl?: HTMLTableElement): boolean =>
    bandCommand(editor, row, tableEl, { kind: "row", row: row ?? 1 }, (c) => c.addRowAfter()),
  addColumnBefore: (editor: Editor, col?: number, tableEl?: HTMLTableElement): boolean =>
    bandCommand(editor, col, tableEl, { kind: "column", col: col ?? 1 }, (c) =>
      c.addColumnBefore(),
    ),
  addColumnAfter: (editor: Editor, col?: number, tableEl?: HTMLTableElement): boolean =>
    bandCommand(editor, col, tableEl, { kind: "column", col: col ?? 1 }, (c) => c.addColumnAfter()),
  deleteRow: (editor: Editor, row?: number, tableEl?: HTMLTableElement): boolean =>
    bandCommand(editor, row, tableEl, { kind: "row", row: row ?? 1, exact: true }, (c) =>
      c.deleteRow(),
    ),
  deleteColumn: (editor: Editor, col?: number, tableEl?: HTMLTableElement): boolean =>
    bandCommand(editor, col, tableEl, { kind: "column", col: col ?? 1, exact: true }, (c) =>
      c.deleteColumn(),
    ),
  // The four MOVE commands do not go through `bandCommand`: their destination
  // and the table position are the command's own inputs, not a chain method's,
  // so they dispatch through `moveBandTo` (see its docstring for why that is
  // `pos`-based rather than focus-based).
  moveRowUp: (editor: Editor, row?: number, tableEl?: HTMLTableElement): Promise<boolean> =>
    moveBandBy(editor, "row", row, tableEl, -1),
  moveRowDown: (editor: Editor, row?: number, tableEl?: HTMLTableElement): Promise<boolean> =>
    moveBandBy(editor, "row", row, tableEl, 1),
  moveColumnLeft: (editor: Editor, col?: number, tableEl?: HTMLTableElement): Promise<boolean> =>
    moveBandBy(editor, "column", col, tableEl, -1),
  moveColumnRight: (editor: Editor, col?: number, tableEl?: HTMLTableElement): Promise<boolean> =>
    moveBandBy(editor, "column", col, tableEl, 1),
  deleteTable: (editor: Editor, _index?: number, tableEl?: HTMLTableElement): boolean => {
    // Band-aware: focus the handle's table first so a multi-table page
    // deletes the handle's table, not the caret's. `focusCellAt` already
    // handles the empty-table case (it resolves the row's own first cell
    // and answers `null` for a missing row), so a separate probe here would
    // only feed a comment-only `if`.
    try {
      if (tableEl && !focusCellAt(editor, { kind: "row", row: 1 }, tableEl)) return false;
      return focusedChain(editor).deleteTable().run();
    } catch {
      return false;
    }
  },
};

export type TableBandSide = "row" | "column";

/**
 * Band membership: which configured action ids belong on the row vs column
 * bubble, and the command each one dispatches. ONE record for both, because the
 * band question has one answer and a list per consumer is four chances to answer
 * it three times. `mergeOrSplit` is band-less and reachable elsewhere — see
 * docs/details/editor-tables.md §Merge and split.
 *
 * It lives HERE rather than in a surface because `ContextBubble` reads it too,
 * and two answers to the axis question land `aria-pressed` on the wrong axis in
 * one surface with no compile error. The keys are `tableHandleCommands`' ids
 * (plus `mergeOrSplit`), so `satisfies` below makes a rename a COMPILE error.
 */
export const TABLE_BAND = {
  addRowBefore: { side: "row", command: tableHandleCommands.addRowBefore },
  addRowAfter: { side: "row", command: tableHandleCommands.addRowAfter },
  toggleHeaderRow: { side: "row", command: tableHandleCommands.toggleHeaderRow },
  moveRowUp: { side: "row", command: tableHandleCommands.moveRowUp },
  moveRowDown: { side: "row", command: tableHandleCommands.moveRowDown },
  deleteRow: { side: "row", command: tableHandleCommands.deleteRow },
  addColumnBefore: { side: "column", command: tableHandleCommands.addColumnBefore },
  addColumnAfter: { side: "column", command: tableHandleCommands.addColumnAfter },
  toggleHeaderColumn: { side: "column", command: tableHandleCommands.toggleHeaderColumn },
  moveColumnLeft: { side: "column", command: tableHandleCommands.moveColumnLeft },
  moveColumnRight: { side: "column", command: tableHandleCommands.moveColumnRight },
  deleteColumn: { side: "column", command: tableHandleCommands.deleteColumn },
  // Band-less: it acts on the CARET's table, which no handle names.
  //
  // **KEY ORDER IS THE MENU ORDER.** `editorMenus.table.edit` is
  // `Object.keys(TABLE_BAND)`, and the resolved list is what the bubble renders
  // top to bottom — so this record, not a list elsewhere, is where a row is
  // inserted. `mergeOrSplit` sits before `deleteTable` (merge/split the caret's
  // cells, then delete the table); moving it changes the UI, and
  // `editor-menus.test.ts` pins the order precisely so that is a visible
  // decision rather than an accident.
  mergeOrSplit: { side: null, command: mergeOrSplit },
  // Band-aware too (it focuses the handle's table first so a multi-table
  // page deletes the right one) but in no band, so it never appears in
  // `resolveBandActions`' answer.
  deleteTable: { side: null, command: tableHandleCommands.deleteTable },
} as const satisfies Record<string, { side: TableBandSide | null; command: BandCommand }>;

/**
 * The ONE band-less action the band bubble gives its own button slot. `TABLE_BAND`
 * has two `side: null` entries, and `mergeOrSplit` acts on the caret's table —
 * so "the first band-less id in key order" is not an answer.
 *
 * Typed as `keyof typeof TABLE_BAND`, so a rename fails to COMPILE here.
 */
export const DELETE_TABLE_BAND_ID: keyof typeof TABLE_BAND = "deleteTable";

/**
 * One band's command signature, named so {@link TABLE_BAND} can be
 * `satisfies`-checked against it — which is what makes a renamed or
 * re-signatured command fail to COMPILE, and leaves the read side the only cast.
 */
export type BandCommand = (
  editor: Editor,
  index: number | undefined,
  tableEl: HTMLTableElement | undefined,
) => boolean | Promise<boolean>;

/** The band an id belongs to, or `null` for a band-less or unknown one. */
export function bandSideOf(id: string): TableBandSide | null {
  return (
    (TABLE_BAND as Record<string, { side: TableBandSide | null } | undefined>)[id]?.side ?? null
  );
}

/**
 * The band COMMAND for an id, or `undefined` for a band-less or unknown one.
 *
 * The narrowing `TABLE_BAND` cannot express on its own: the id arrives from the
 * registry as a plain string, so the lookup needs one cast — and a cast at the
 * call site is a cast per caller. Here it sits beside {@link bandSideOf}, which
 * makes the same trade for the same reason. */
export function bandCommandOf(id: string): BandCommand | undefined {
  return (TABLE_BAND as Record<string, { command: BandCommand } | undefined>)[id]?.command;
}

/**
 * Which of the two actions the current selection supports: `'merge'` for a
 * multi-cell `CellSelection`, `'split'` for any other selection inside a
 * spanning cell, `null` for neither. ONE probe, shared by
 * {@link mergeOrSplitEnabled} and {@link mergeOrSplit}, so the button's state
 * cannot drift from its dispatch.
 *
 * The ORDER of the checks, and the absent "selection must be collapsed" gate,
 * are both deliberate — see docs/details/editor-tables.md §Merge and split.
 */
function mergeOrSplitArm(editor: Editor): "merge" | "split" | null {
  if (!editor.isActive("table")) return null;
  const { selection } = editor.state;
  // `unknown`, not `number`: the fields hold `ResolvedPos`es, and only their
  // IDENTITY is compared. A missing pair compares `undefined !== undefined`,
  // which is false — so a renamed field degrades to "no merge" rather than
  // claiming every selection merges.
  const cellSelection = selection as unknown as {
    $anchorCell?: unknown;
    $headCell?: unknown;
  };
  if ("$anchorCell" in cellSelection && cellSelection.$anchorCell !== cellSelection.$headCell)
    return "merge";
  const info = caretCellInfo(editor);
  // Any non-multi-cell selection reaches here — a caret, a text range, or a
  // single-cell CellSelection — so a missing cell just means "not a
  // splittable cell".
  if (!info) return null;
  // `info.cell` is the element `caretCellInfo` already resolved and
  // index-matched — no second walk of the row to find it again.
  const { colSpan, rowSpan } = info.cell;
  return colSpan > 1 || rowSpan > 1 ? "split" : null;
}

/**
 * Whether the smart merge/split action can do anything right now; the bubble
 * disables it where it is a no-op instead of swallowing the click.
 * {@link mergeOrSplitArm} answers it, so the probe cannot drift from the
 * dispatch.
 */
export function mergeOrSplitEnabled(editor: Editor): boolean {
  return mergeOrSplitArm(editor) !== null;
}

/** Whether the selection is a `CellSelection` (feature-checked, like `mergeOrSplitArm`). */
export function isCellSelection(editor: Editor): boolean {
  try {
    const selection = editor.state?.selection as unknown as object | undefined;
    return Boolean(selection) && "$anchorCell" in (selection as object);
  } catch {
    return false;
  }
}

type CellBox = { left: number; top: number; right: number; bottom: number };

/** What the cell handle acts on: the resolved arm and its box. */
export type CellActionTarget = { arm: "merge" | "split"; box: CellBox };

function boxOf(rect: { left: number; top: number; right: number; bottom: number }): CellBox {
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
}

/** The merge/split target of the selection (arm + box), or `null`. See docs/details/editor-tables.md. */
export function cellActionTarget(editor: Editor): CellActionTarget | null {
  try {
    const arm = mergeOrSplitArm(editor);
    if (!arm) return null;
    if (arm === "split") {
      const info = caretCellInfo(editor);
      return info ? { arm, box: boxOf(info.cell.getBoundingClientRect()) } : null;
    }
    const selection = editor.state.selection as unknown as {
      forEachCell?: (f: (node: unknown, pos: number) => void) => void;
    };
    if (typeof selection.forEachCell !== "function") return null;
    let box: CellBox | null = null;
    selection.forEachCell((_node, pos) => {
      const cell = asTableCell(editor.view.nodeDOM(pos));
      if (!cell) return;
      const rect = cell.getBoundingClientRect();
      box = box
        ? {
            left: Math.min(box.left, rect.left),
            top: Math.min(box.top, rect.top),
            right: Math.max(box.right, rect.right),
            bottom: Math.max(box.bottom, rect.bottom),
          }
        : boxOf(rect);
    });
    return box ? { arm, box } : null;
  } catch {
    return null;
  }
}

/** The split target of a HOVERED merged cell, or `null`. */
export function spanningCellTarget(cell: Element | null | undefined): CellActionTarget | null {
  const el = asTableCell(cell);
  if (!el) return null;
  if ((el.colSpan || 1) <= 1 && (el.rowSpan || 1) <= 1) return null;
  return { arm: "split", box: boxOf(el.getBoundingClientRect()) };
}

/** Merge if >1 cell selected, else split — the single smart action. */
export function mergeOrSplit(editor: Editor): boolean {
  const arm = mergeOrSplitArm(editor);
  if (arm === "merge") return focusedChain(editor).mergeCells().run();
  if (arm !== "split") return false;
  return focusedChain(editor).splitCell().run();
}
