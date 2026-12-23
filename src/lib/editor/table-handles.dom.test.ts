/**
 * @vitest-environment jsdom
 */
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { moveTableColumn, moveTableRow } from "@tiptap/pm/tables";
import {
  caretCellInfo,
  caretHeaderPressedState,
  caretTableEl,
  cellAtLogicalColumn,
  computeHandles,
  dropTargetIndex,
  headerPressedState,
  cellActionTarget,
  isCellSelection,
  mergeOrSplit,
  mergeOrSplitEnabled,
  moveBandTo,
  occupiedColumnsByRow,
  pointerToCell,
  tableBubbleFlipsBelow,
  spanningCellTarget,
  tableHandleCommands,
  targetBandRect,
} from "./table-handles";
import { TABLE_BUBBLE_HEIGHT_PX } from "./placement";
import type { Editor } from "@tiptap/core";
import { readSource } from "./testing/read-source";

function makeTable(rows: number, cols: number): HTMLTableElement {
  const table = document.createElement("table");
  for (let r = 0; r < rows; r++) {
    const tr = table.insertRow();
    for (let c = 0; c < cols; c++) tr.insertCell();
  }
  return table;
}

// jsdom has no layout: stub getBoundingClientRect per element, return undo.
function withRects(els: Element[], rects: DOMRect[]): () => void {
  const originals = els.map((el, i) => {
    const o = el.getBoundingClientRect.bind(el);
    el.getBoundingClientRect = () => rects[i]!;
    return { el, o };
  });
  return () =>
    originals.forEach(({ el, o }) => {
      el.getBoundingClientRect = o;
    });
}

const CELL_RECT = (x: number, y: number): DOMRect =>
  ({ left: x, top: y, right: x + 50, bottom: y + 20, width: 50, height: 20 }) as DOMRect;
// A row spans the full 3-column width in the hit-test tables.
const ROW_RECT = (x: number, y: number): DOMRect =>
  ({ left: x, top: y, right: x + 150, bottom: y + 20, width: 150, height: 20 }) as DOMRect;

describe("computeHandles", () => {
  const tableRect = CELL_RECT(100, 100);

  it("row handle anchors the table left edge, centered on the row", () => {
    const cell = { row: 2, col: 3, rect: CELL_RECT(150, 120) };
    const [row] = computeHandles([], cell, tableRect);
    expect(row!.side).toBe("row");
    expect(row!.index).toBe(2);
    expect(row!.x).toBe(100); // table left edge
    expect(row!.y).toBe(130); // cell vertical center
  });

  it("column handle anchors the table top edge, centered on the column", () => {
    const cell = { row: 2, col: 3, rect: CELL_RECT(150, 120) };
    const [, col] = computeHandles([], cell, tableRect);
    expect(col!.side).toBe("column");
    expect(col!.index).toBe(3);
    expect(col!.x).toBe(175); // cell horizontal center
    expect(col!.y).toBe(100); // table top edge
  });

  it("centres the column handle on the COLUMN when the cell spans", () => {
    // `colRect` is the hit test's answer to which half of the merge the
    // pointer is in; the cell's own midpoint is the span's boundary.
    const cell = {
      row: 1,
      col: 2,
      rect: { left: 0, right: 100, top: 0, bottom: 20, width: 100, height: 20 } as DOMRect,
      colRect: { left: 50, right: 100 },
    };
    const [, col] = computeHandles([], cell, tableRect);
    expect(col!.index).toBe(2);
    expect(col!.x).toBe(75);
  });

  it("keeps the previous set while hovering the same band (hysteresis)", () => {
    const cell = { row: 2, col: 3, rect: CELL_RECT(150, 120) };
    const prev = computeHandles([], cell, tableRect);
    // Same row+column: the exact previous array object is reused so the
    // open bubble does not re-render while the pointer drifts.
    const again = computeHandles(prev, cell, tableRect);
    expect(again).toBe(prev);
  });

  it("recomputes when the pointer moves to a different band", () => {
    const cell1 = { row: 2, col: 3, rect: CELL_RECT(150, 120) };
    const cell2 = { row: 4, col: 1, rect: CELL_RECT(100, 160) };
    const prev = computeHandles([], cell1, tableRect);
    const next = computeHandles(prev, cell2, tableRect);
    expect(next[0]!.index).toBe(4);
    expect(next[1]!.index).toBe(1);
  });

  it("recomputes when the CELL MOVES without changing row/column", () => {
    // The caller positions TWO surfaces from this array's inputs: the
    // `.tbl-handle` buttons from these x/y, and the `.tbl-preview` band from
    // `targetBandRect`, which re-reads the row's own rect. Same cell, moved
    // 40px down (an image above the table finished loading): the band
    // followed, the handles did not. See
    // docs/details/editor-tables.md §Handle set vs preview band.
    const before = { row: 2, col: 3, rect: CELL_RECT(150, 120) };
    const after = { row: 2, col: 3, rect: CELL_RECT(150, 160) };
    const prev = computeHandles([], before, tableRect);
    const next = computeHandles(prev, after, tableRect);
    expect(next).not.toBe(prev);
    expect(next[0]!.y).toBe(170); // the NEW cell vertical center
    expect(next[1]!.x).toBe(175); // column midpoint moved with it
  });

  it("recomputes when the CELL RESIZES without changing row/column", () => {
    // The keyboard-only twin of the case above, with no pointer and no
    // scroll/resize event anywhere in it: type inside the cell the caret is
    // in, the row grows, every keystroke is a `selectionUpdate`, both rects
    // are re-read (which is the only reason the caller pays for them).
    const prev = computeHandles([], { row: 2, col: 3, rect: CELL_RECT(150, 120) }, tableRect);
    const grown = {
      row: 2,
      col: 3,
      rect: { ...CELL_RECT(150, 120), bottom: 220, height: 100 } as DOMRect,
    };
    const next = computeHandles(prev, grown, tableRect);
    expect(next).not.toBe(prev);
    expect(next[0]!.y).toBe(170); // midpoint of 120…220
  });

  it("still reuses the array when NOTHING moved", () => {
    // The non-vacuity half of the two cases above: a geometry test that always
    // recomputes would satisfy both of them and reintroduce the re-render the
    // identity optimisation exists to prevent.
    const cell = { row: 2, col: 3, rect: CELL_RECT(150, 120) };
    const prev = computeHandles([], cell, tableRect);
    expect(computeHandles(prev, cell, tableRect)).toBe(prev);
    expect(computeHandles(computeHandles(prev, cell, tableRect), cell, tableRect)).toBe(prev);
  });

  it("recomputes when only the TABLE rect changes", () => {
    // The other half of the geometry. The four coordinates come from two
    // different rects — `row.x` and `col.y` from `tableRect`, `row.y` and
    // `col.x` from the cell — so holding the cell fixed and moving the table
    // is the only way to reach those two.
    const cell = { row: 2, col: 3, rect: CELL_RECT(150, 120) };
    const prev = computeHandles([], cell, tableRect);
    const next = computeHandles(prev, cell, CELL_RECT(100, 180));
    expect(next).not.toBe(prev);
    expect(next[0]!.x).toBe(100); // table left edge, unchanged here…
    expect(next[0]!.y).toBe(130); // …but the cell midpoint is what moved it on
    expect(next[1]!.y).toBe(180); // the TABLE top edge is the column's anchor
  });
});

describe("pointerToCell", () => {
  it("finds the cell under the pointer (1-based)", () => {
    const table = makeTable(3, 3);
    // Row 1: y 0-20, row 2: y 20-40; col 1: x 0-50, col 2: x 50-100 …
    // Rows are hit-tested first (y band), then cells (x band).
    const restore = withRects(
      [...table.rows, ...[...table.rows].flatMap((tr) => [...tr.cells])],
      [
        ROW_RECT(0, 0),
        ROW_RECT(0, 20),
        ROW_RECT(0, 40),
        CELL_RECT(0, 0),
        CELL_RECT(50, 0),
        CELL_RECT(100, 0),
        CELL_RECT(0, 20),
        CELL_RECT(50, 20),
        CELL_RECT(100, 20),
        CELL_RECT(0, 40),
        CELL_RECT(50, 40),
        CELL_RECT(100, 40),
      ],
    );
    try {
      const cell = pointerToCell(table, 60, 30);
      expect(cell?.row).toBe(2);
      expect(cell?.col).toBe(2);
    } finally {
      restore();
    }
  });

  it("keeps logical columns when elementFromPoint hits a colspan cell", () => {
    const table = document.createElement("table");
    const row = table.insertRow();
    const first = row.insertCell();
    first.colSpan = 2;
    const target = row.insertCell();
    document.body.append(table);
    const tableRect = CELL_RECT(0, 0);
    const originalTableRect = table.getBoundingClientRect.bind(table);
    const originalElementFromPoint = document.elementFromPoint;
    table.getBoundingClientRect = () => ({ ...tableRect, right: 150, bottom: 20 });
    document.elementFromPoint = vi.fn(() => target);
    try {
      const cell = pointerToCell(table, 120, 10);
      expect(cell?.col).toBe(3);
    } finally {
      table.getBoundingClientRect = originalTableRect;
      document.elementFromPoint = originalElementFromPoint;
      table.remove();
    }
  });

  it("resolves a merged cell to the column under the pointer", () => {
    // The reported dead end: a 2-column header merge answered "column 1"
    // anywhere inside it, drew its handle on the span midpoint and left the
    // other column unreachable from that row. The body row still owns each
    // column alone, so it supplies the real bounds.
    const table = document.createElement("table");
    const header = table.insertRow();
    const merged = header.insertCell();
    merged.colSpan = 2;
    const body = table.insertRow();
    const left = body.insertCell();
    body.insertCell();
    const rect = (l: number, r: number, t: number, b: number): DOMRect =>
      ({ left: l, right: r, top: t, bottom: b, width: r - l, height: b - t }) as DOMRect;
    const restore = withRects(
      [header, body, merged, left, body.cells[1]!],
      [
        rect(0, 100, 0, 20),
        rect(0, 100, 20, 40),
        rect(0, 100, 0, 20),
        rect(0, 50, 20, 40),
        rect(50, 100, 20, 40),
      ],
    );
    try {
      expect(pointerToCell(table, 25, 10)?.col).toBe(1);
      const second = pointerToCell(table, 75, 10);
      expect(second?.col).toBe(2);
      expect(second?.colRect).toEqual({ left: 50, right: 100 });
    } finally {
      restore();
    }
  });

  it("keeps logical columns when a previous row spans cells", () => {
    const table = document.createElement("table");
    const firstRow = table.insertRow();
    const spanning = firstRow.insertCell();
    spanning.rowSpan = 2;
    firstRow.insertCell();
    firstRow.insertCell();
    const secondRow = table.insertRow();
    const second = secondRow.insertCell();
    const third = secondRow.insertCell();
    document.body.append(table);
    const originalElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = vi.fn(() => second);
    const originalTableRect = table.getBoundingClientRect.bind(table);
    table.getBoundingClientRect = () => ({ ...CELL_RECT(0, 0), right: 150, bottom: 40 });
    try {
      expect(pointerToCell(table, 60, 30)?.col).toBe(2);
      expect(cellAtLogicalColumn(secondRow, 2)).toBe(second);
      expect(cellAtLogicalColumn(secondRow, 3)).toBe(third);
    } finally {
      table.getBoundingClientRect = originalTableRect;
      document.elementFromPoint = originalElementFromPoint;
      table.remove();
    }
  });

  it("does not scan every cell when a working hit test misses", () => {
    // The scan would fire in the NORMAL case: a `border-spacing` gap, a
    // `<caption>`, tiptap's `.tableWrapper`, or a NESTED table (the hit is the
    // inner `td`, so `indexOf(tableEl.rows, rowEl)` is -1). Each of those is a
    // forced layout plus rows×cells `getBoundingClientRect` reads on a
    // per-`pointermove` path — to return "no cell", which is what the hit test
    // already said. See docs/details/editor-tables.md §Hit testing.
    const table = makeTable(3, 3);
    // Give every cell a rect that WOULD match, so a scan would find one and
    // the assertion below can only pass if no scan happened.
    const restore = withRects(
      [...table.rows, ...[...table.rows].flatMap((tr) => [...tr.cells])],
      [0, 1, 2].flatMap(() => [0, 1, 2].map(() => CELL_RECT(0, 0))),
    );
    const originalElementFromPoint = document.elementFromPoint;
    // A hit test that exists and hits the table's own chrome, not a cell.
    document.elementFromPoint = vi.fn(() => document.createElement("div"));
    try {
      expect(pointerToCell(table, 10, 10)).toBeNull();
    } finally {
      document.elementFromPoint = originalElementFromPoint;
      restore();
      table.remove();
    }
  });

  it("returns null when the pointer is below all rows", () => {
    const table = makeTable(2, 2);
    const restore = withRects(
      [...table.rows, ...[...table.rows].flatMap((tr) => [...tr.cells])],
      [
        ROW_RECT(0, 0),
        ROW_RECT(0, 20),
        CELL_RECT(0, 0),
        CELL_RECT(50, 0),
        CELL_RECT(0, 20),
        CELL_RECT(50, 20),
      ],
    );
    try {
      expect(pointerToCell(table, 60, 100)).toBeNull();
    } finally {
      restore();
    }
  });

  it("returns null when pointer is left of all cells", () => {
    const table = makeTable(1, 2);
    const restore = withRects(
      [...table.rows, ...[...table.rows].flatMap((tr) => [...tr.cells])],
      [ROW_RECT(0, 0), CELL_RECT(0, 0), CELL_RECT(50, 0)],
    );
    try {
      expect(pointerToCell(table, -10, 10)).toBeNull();
    } finally {
      restore();
    }
  });
});

describe("targetBandRect", () => {
  it("row handle covers the full row rect", () => {
    const table = makeTable(2, 2);
    const restore = withRects([...table.rows], [CELL_RECT(0, 0), CELL_RECT(0, 20)]);
    try {
      const band = targetBandRect({ side: "row", index: 2 }, table, CELL_RECT(0, 0));
      expect(band).toEqual({ x: 0, y: 20, w: 50, h: 20 });
    } finally {
      restore();
    }
  });

  it("column handle spans the table height at the column x/width", () => {
    const table = makeTable(2, 2);
    const restore = withRects([...table.rows[0]!.cells], [CELL_RECT(0, 0), CELL_RECT(50, 0)]);
    try {
      // The table rect supplies y/height; the cell rect supplies x/width.
      const band = targetBandRect({ side: "column", index: 2 }, table, CELL_RECT(0, 0));
      expect(band).toEqual({ x: 50, y: 0, w: 50, h: 20 });
    } finally {
      restore();
    }
  });

  it("returns null for out-of-range row", () => {
    const table = makeTable(1, 1);
    expect(targetBandRect({ side: "row", index: 99 }, table, CELL_RECT(0, 0))).toBeNull();
  });

  it("returns null for out-of-range column", () => {
    const table = makeTable(1, 1);
    expect(targetBandRect({ side: "column", index: 99 }, table, CELL_RECT(0, 0))).toBeNull();
  });

  it("narrows a merged column to the column asked for", () => {
    // A column band is a COLUMN's, so a merged header cell must not make the
    // band for column 2 cover column 1 as well.
    const table = document.createElement("table");
    const merged = table.insertRow().insertCell();
    merged.colSpan = 2;
    const body = table.insertRow();
    body.insertCell();
    body.insertCell();
    const rect = (l: number, r: number, t: number, b: number): DOMRect =>
      ({ left: l, right: r, top: t, bottom: b, width: r - l, height: b - t }) as DOMRect;
    const restore = withRects(
      [merged, body.cells[0]!, body.cells[1]!],
      [rect(0, 100, 0, 20), rect(0, 50, 20, 40), rect(50, 100, 20, 40)],
    );
    try {
      const band = targetBandRect({ side: "column", index: 2 }, table, rect(0, 100, 0, 40));
      expect(band).toEqual({ x: 50, y: 0, w: 50, h: 40 });
    } finally {
      restore();
    }
  });
});

describe("caretTableEl", () => {
  // The cheap liveness half, split out because `TableHandles`' pointer path
  // needs it on EVERY `pointermove` and must not pay `caretCellInfo`'s
  // rows×cells `hasSpans` scan for an answer it throws away.
  function mockFrom(depth: number, names: Record<number, string>) {
    return {
      depth,
      node: (d: number) => ({ type: { name: names[d] ?? "paragraph" } }),
      before: (d: number) => d,
    };
  }

  it("answers the same liveness question as caretCellInfo, without the table walk", () => {
    const table = makeTable(5, 5);
    document.body.append(table);
    const cell = table.rows[0]!.cells[0];
    let cellReads = 0;
    for (const row of table.rows) {
      const cells = row.cells;
      Object.defineProperty(row, "cells", {
        configurable: true,
        get() {
          cellReads++;
          return cells;
        },
      });
    }
    const inside: unknown = {
      state: { selection: { $from: mockFrom(1, { 1: "tableCell" }) } },
      view: { nodeDOM: () => cell },
    };
    expect(caretTableEl(inside as never)).toBe(table);
    // Zero: it resolves the element and stops. `caretCellInfo` on the same
    // editor reads every row's cells to decide its fast path.
    expect(cellReads).toBe(0);
    expect(caretCellInfo(inside as never)?.tableEl).toBe(table);
    expect(cellReads).toBeGreaterThan(0);

    // The two agree on "not in a table", which is the whole contract the
    // pointer path depends on for its handle reset.
    const outside: unknown = {
      state: { selection: { $from: mockFrom(1, { 1: "paragraph" }) } },
      view: { nodeDOM: () => null },
    };
    expect(caretTableEl(outside as never)).toBeNull();
    expect(caretCellInfo(outside as never)).toBeNull();
    // And on a torn-down / stub-thin editor, which must be a null rather than
    // a throw through a `$derived`.
    expect(caretTableEl({ isDestroyed: true, state: { selection: {} } } as never)).toBeNull();
    expect(caretTableEl({} as never)).toBeNull();
    table.remove();
  });
});

describe("caretCellInfo", () => {
  function mockFrom(depth: number, nodeNames: Record<number, string>) {
    return {
      depth,
      node: (d: number) => ({ type: { name: nodeNames[d] ?? "paragraph" } }),
      before: (d: number) => d,
    };
  }

  it("returns null when the caret is outside any table", () => {
    const editor: unknown = {
      state: { selection: { $from: mockFrom(1, { 0: "doc", 1: "paragraph" }) } },
      view: { nodeDOM: () => null },
    };
    expect(caretCellInfo(editor as never)).toBeNull();
  });

  it("finds the table, row and column for a tableCell", () => {
    const table = makeTable(2, 3);
    document.body.append(table);
    const cell = table.rows[1]!.cells[2]!;
    const rowEl = cell.closest("tr")!;
    const tableEl = cell.closest("table")!;
    expect([...tableEl.rows].indexOf(rowEl as HTMLTableRowElement)).toBe(1);
    const editor: unknown = {
      state: { selection: { $from: mockFrom(2, { 2: "tableCell" }) } },
      view: { nodeDOM: () => cell },
    };
    const info = caretCellInfo(editor as never);
    expect(info).not.toBeNull();
    expect(info!.row).toBe(2);
    expect(info!.col).toBe(3);
    expect(info!.rows).toBe(2);
    expect(info!.cols).toBe(3);
    expect(info!.tableEl).toBe(tableEl);
    table.remove();
  });

  it("also matches tableHeader cells", () => {
    const table = document.createElement("table");
    const tr = table.insertRow();
    const th = document.createElement("th");
    tr.append(th);
    document.body.append(table);
    const editor: unknown = {
      state: { selection: { $from: mockFrom(1, { 1: "tableHeader" }) } },
      view: { nodeDOM: () => th },
    };
    const info = caretCellInfo(editor as never);
    expect(info).not.toBeNull();
    expect(info!.col).toBe(1);
    table.remove();
  });

  it("returns null when nodeDOM yields no cell", () => {
    const editor: unknown = {
      state: { selection: { $from: mockFrom(1, { 1: "tableCell" }) } },
      view: { nodeDOM: () => null },
    };
    expect(caretCellInfo(editor as never)).toBeNull();
  });

  it("returns null when the cell is detached from a table", () => {
    const cell = document.createElement("td");
    const editor: unknown = {
      state: { selection: { $from: mockFrom(1, { 1: "tableCell" }) } },
      view: { nodeDOM: () => cell },
    };
    expect(caretCellInfo(editor as never)).toBeNull();
  });
});

describe("tableHandleCommands", () => {
  function makeChain(): Record<string, ReturnType<typeof vi.fn>> & {
    run: ReturnType<typeof vi.fn>;
  } {
    const chain: Record<string, unknown> = {};
    const run = vi.fn(() => true);
    for (const name of [
      "focus",
      "setTextSelection",
      "toggleHeaderRow",
      "toggleHeaderColumn",
      "addRowBefore",
      "addRowAfter",
      "addColumnBefore",
      "addColumnAfter",
      "deleteRow",
      "deleteColumn",
      "deleteTable",
    ]) {
      (chain as Record<string, unknown>)[name] = vi.fn(() => chain);
    }
    (chain as Record<string, unknown>).run = run;
    return chain as never;
  }

  function makeEditorForCommand(table: HTMLTableElement, posAtDOM: number | null = 3) {
    const chain = makeChain();
    return {
      view: { posAtDOM: vi.fn(() => posAtDOM) },
      chain: vi.fn(() => chain),
      _chain: chain,
    } as unknown as {
      view: { posAtDOM: ReturnType<typeof vi.fn> };
      chain: ReturnType<typeof vi.fn>;
      _chain: typeof chain;
    };
  }

  it("toggleHeaderRow / toggleHeaderColumn run without focusing a band", () => {
    for (const name of ["toggleHeaderRow", "toggleHeaderColumn"] as const) {
      const chain = makeChain();
      const editor = { chain: () => chain } as never;
      (tableHandleCommands[name] as (e: unknown) => void)(editor);
      expect((chain.focus as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
      expect((chain[name] as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
      expect((chain.run as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
    }
  });

  it("deleteTable runs without a band", () => {
    const chain = makeChain();
    const editor = { chain: () => chain } as never;
    tableHandleCommands.deleteTable(editor);
    expect((chain.deleteTable as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });

  it("header toggles focus the handle band when one is supplied", () => {
    const table = makeTable(3, 3);
    document.body.append(table);
    try {
      const rowEditor = makeEditorForCommand(table, 10);
      tableHandleCommands.toggleHeaderRow(rowEditor as never, 2, table);
      expect(rowEditor.view.posAtDOM).toHaveBeenCalled();
      expect((rowEditor._chain.toggleHeaderRow as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
        1,
      );
      const colEditor = makeEditorForCommand(table, 10);
      tableHandleCommands.toggleHeaderColumn(colEditor as never, 3, table);
      expect(colEditor.view.posAtDOM).toHaveBeenCalled();
      expect(
        (colEditor._chain.toggleHeaderColumn as ReturnType<typeof vi.fn>).mock.calls.length,
      ).toBe(1);
    } finally {
      table.remove();
    }
  });

  it("header toggles no-op when the handle band does not exist", () => {
    const table = makeTable(1, 1);
    const editor = makeEditorForCommand(table, 10);
    tableHandleCommands.toggleHeaderRow(editor as never, 99, table);
    expect(
      (editor._chain.toggleHeaderRow as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBe(0);
  });

  it("band commands focus the target cell then run the tiptap command", () => {
    const table = makeTable(2, 2);
    document.body.append(table);
    const editor = makeEditorForCommand(table, 10);
    tableHandleCommands.addRowBefore(editor as never, 1, table);
    expect(editor.view.posAtDOM).toHaveBeenCalled();
    expect(
      (editor._chain.focus as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBeGreaterThanOrEqual(1);
    expect((editor._chain.addRowBefore as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
    table.remove();
  });

  it("band commands no-op when the indexed cell does not exist", () => {
    const table = makeTable(1, 1);
    const editor = makeEditorForCommand(table, 10);
    tableHandleCommands.addRowAfter(editor as never, 99, table);
    expect(
      (editor._chain.addRowAfter as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBe(0);
  });

  it("band commands no-op when posAtDOM returns non-number", () => {
    const table = makeTable(1, 1);
    const editor = makeEditorForCommand(table, null as unknown as number);
    tableHandleCommands.deleteColumn(editor as never, 1, table);
    expect(
      (editor._chain.deleteColumn as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBe(0);
  });

  it("covers all band commands (addColumnBefore/After, deleteRow)", () => {
    const table = makeTable(2, 2);
    document.body.append(table);
    for (const tc of [
      { method: "addColumnBefore", col: 1 },
      { method: "addColumnAfter", col: 2 },
      { method: "deleteRow", col: 1 },
    ] as const) {
      const editor = makeEditorForCommand(table, 3);
      const fn = tableHandleCommands[tc.method] as unknown as (
        e: unknown,
        idx: number,
        t: HTMLTableElement,
      ) => void;
      fn(editor as never, tc.col, table);
      expect(
        (editor._chain as unknown as Record<string, ReturnType<typeof vi.fn>>)[tc.method]!.mock
          .calls.length,
      ).toBe(1);
    }
    table.remove();
  });

  it("band commands stop when the target cell cannot be selected", () => {
    const table = makeTable(2, 2);
    document.body.append(table);
    const editor = makeEditorForCommand(table, 10);
    (editor._chain.run as ReturnType<typeof vi.fn>).mockReturnValue(false);
    expect(tableHandleCommands.addRowBefore(editor as never, 1, table)).toBe(false);
    expect(editor._chain.addRowBefore).not.toHaveBeenCalled();
    table.remove();
  });

  /**
   * THE TRUTH TABLE, and the fence that would have caught the hardcoded
   * focus column.
   *
   * A fence that checks ONE row of ONE table checks that row of that table.
   * The defect this replaces was a focus coordinate hardcoded to `1` — a
   * coordinate that is not addressable in a row whose first logical column is
   * covered by a rowspan from above — so every band command on such a row
   * declined with "Action could not be completed" and tore the band bubble
   * down. The shape is one action away, because the module's own
   * `mergeOrSplit` produces exactly that rowspan.
   *
   * So the fence is a TRUTH TABLE over the table SHAPES: every row that owns
   * a cell must accept every row command, and every column of the grid must
   * accept every column command. The shapes are the ones the module's own
   * `occupiedColumnsByRow` truth table already names — leading rowspan,
   * trailing rowspan, colspan — plus the RAGGED table, whose first row is
   * narrower than the grid.
   */
  it("every band command succeeds on every row and column of every table shape", () => {
    /** The table's logical column count: the widest row, colspans summed. */
    function logicalCols(table: HTMLTableElement): number {
      let widest = 0;
      for (const row of table.rows) {
        let width = 0;
        for (const cell of row.cells) width += cell.colSpan || 1;
        if (width > widest) widest = width;
      }
      return widest;
    }

    /** row0: A(rowspan 2) | B — A covers row 1's FIRST column. */
    function leadingRowspan(): HTMLTableElement {
      const table = document.createElement("table");
      const first = table.insertRow();
      first.insertCell().rowSpan = 2;
      first.insertCell();
      const second = table.insertRow();
      second.insertCell();
      second.insertCell();
      return table;
    }

    /** row0: A(rowspan 3) | B — A covers the first column of rows 1 and 2. */
    function trailingRowspan(): HTMLTableElement {
      const table = document.createElement("table");
      const first = table.insertRow();
      first.insertCell().rowSpan = 3;
      first.insertCell();
      table.insertRow().insertCell();
      table.insertRow().insertCell();
      return table;
    }

    /** row0: A(colspan 2) | B — a wide first row over a 2-column grid. */
    function colspan(): HTMLTableElement {
      const table = document.createElement("table");
      const first = table.insertRow();
      first.insertCell().colSpan = 2;
      const second = table.insertRow();
      second.insertCell();
      second.insertCell();
      return table;
    }

    /** RAGGED: the first row is narrower than the grid. */
    function ragged(): HTMLTableElement {
      const table = document.createElement("table");
      const first = table.insertRow();
      first.insertCell();
      first.insertCell();
      const second = table.insertRow();
      second.insertCell();
      second.insertCell();
      second.insertCell();
      return table;
    }

    const shapes: { name: string; build: () => HTMLTableElement }[] = [
      { name: "plain", build: () => makeTable(3, 3) },
      { name: "leading rowspan", build: leadingRowspan },
      { name: "trailing rowspan", build: trailingRowspan },
      { name: "colspan", build: colspan },
      { name: "ragged", build: ragged },
    ];

    const rowCommands = ["addRowBefore", "addRowAfter", "toggleHeaderRow", "deleteRow"] as const;
    const columnCommands = [
      "addColumnBefore",
      "addColumnAfter",
      "toggleHeaderColumn",
      "deleteColumn",
    ] as const;

    for (const { name, build } of shapes) {
      const table = build();
      document.body.append(table);
      const cols = logicalCols(table);
      for (let row = 1; row <= table.rows.length; row++) {
        // A row whose cells are ALL covered by rowspans from above owns
        // no cell, so there is nothing to park the caret in and the
        // command has no target. No handle is ever placed on such a row
        // (a handle comes from a CELL), so it is unreachable in the UI.
        if (table.rows[row - 1]!.cells.length === 0) continue;
        for (const command of rowCommands) {
          const editor = makeEditorForCommand(table, 10);
          const ok = tableHandleCommands[command](editor as never, row, table);
          expect(ok, `${name} row ${row} ${command}`).toBe(true);
          expect(
            (editor._chain as unknown as Record<string, ReturnType<typeof vi.fn>>)[command]!.mock
              .calls.length,
            `${name} row ${row} ${command} dispatched`,
          ).toBe(1);
        }
      }
      for (let col = 1; col <= cols; col++) {
        for (const command of columnCommands) {
          const editor = makeEditorForCommand(table, 10);
          const ok = tableHandleCommands[command](editor as never, col, table);
          expect(ok, `${name} col ${col} ${command}`).toBe(true);
          expect(
            (editor._chain as unknown as Record<string, ReturnType<typeof vi.fn>>)[command]!.mock
              .calls.length,
            `${name} col ${col} ${command} dispatched`,
          ).toBe(1);
        }
      }
      table.remove();
    }
  });
});

describe("mergeOrSplit", () => {
  /**
   * A real merged (colspan) cell in the DOM plus a `$from`/`view` that
   * resolve to it, so `caretCellInfo` can actually answer for a collapsed
   * caret. Without this the split path can never be reached, and an assertion
   * that passes only because a tautological `from === to` returned `true`
   * when the probe gave up pins nothing.
   */
  function mergedCellContext(colSpan = 2) {
    const table = document.createElement("table");
    const cell = table.insertRow().insertCell();
    cell.colSpan = colSpan;
    cell.textContent = "x";
    document.body.append(table);
    return {
      $from: {
        depth: 1,
        node: (depth: number) => ({ type: { name: depth === 1 ? "tableCell" : "doc" } }),
        before: () => 0,
      },
      nodeDOM: () => cell,
      cleanup: () => table.remove(),
    };
  }

  function makeMergeEditor(
    inTable: boolean,
    from: number,
    to: number,
    chain: Record<string, ReturnType<typeof vi.fn>> & { run: ReturnType<typeof vi.fn> } = (() => {
      const c: Record<string, unknown> = {};
      for (const n of ["focus", "mergeCells", "splitCell"]) (c[n] as unknown) = vi.fn(() => c);
      (c as Record<string, unknown>).run = vi.fn(() => true);
      return c as unknown as Record<string, ReturnType<typeof vi.fn>> & {
        run: ReturnType<typeof vi.fn>;
      };
    })(),
    cellSelection = from !== to,
  ) {
    const selection: unknown =
      cellSelection && from !== to ? { from, to, $anchorCell: {} } : { from, to };
    const editor: unknown = {
      state: { selection },
      isActive: (name: string) => inTable && name === "table",
      chain: () => chain,
      _chain: chain,
    };
    return { editor: editor as never, chain };
  }

  it("returns false outside a table", () => {
    const { editor, chain } = makeMergeEditor(false, 0, 0);
    expect(mergeOrSplit(editor)).toBe(false);
    expect((chain.mergeCells as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);
    expect((chain.splitCell as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);
  });

  it("merge when selection spans cells inside a table", () => {
    const { editor, chain } = makeMergeEditor(true, 0, 5);
    expect(mergeOrSplit(editor)).toBe(true);
    expect((chain.mergeCells as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });

  it("splits over a text selection inside a merged cell", () => {
    // The selection a user actually makes: they select the CONTENT of the
    // merged cell, which is a TextSelection (`from !== to`). A collapsed
    // caret is the only case the old `from === to` gate let through, so the
    // button was greyed out over precisely the cell they had chosen to
    // split. `splitCell` itself splits the cell wrapping `$from` for any
    // non-multi-cell selection, so there was never anything to guard.
    const cell = mergedCellContext();
    const { editor, chain } = makeMergeEditor(true, 2, 6, undefined, false);
    const withContext = editor as unknown as Record<string, unknown>;
    withContext.state = { selection: { from: 2, to: 6, $from: cell.$from } };
    withContext.view = { nodeDOM: cell.nodeDOM };
    expect(mergeOrSplit(editor)).toBe(true);
    expect((chain.splitCell as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
    expect((chain.mergeCells as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);
    cell.cleanup();
  });

  it("does not split over a text selection in a cell that does not span", () => {
    const cell = mergedCellContext(1);
    const { editor, chain } = makeMergeEditor(true, 2, 6, undefined, false);
    const withContext = editor as unknown as Record<string, unknown>;
    withContext.state = { selection: { from: 2, to: 6, $from: cell.$from } };
    withContext.view = { nodeDOM: cell.nodeDOM };
    expect(mergeOrSplit(editor)).toBe(false);
    expect((chain.splitCell as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);
    cell.cleanup();
  });

  it("split when a collapsed caret sits in a merged cell", () => {
    const cell = mergedCellContext();
    const { editor, chain } = makeMergeEditor(true, 2, 2);
    const withContext = editor as unknown as Record<string, unknown>;
    withContext.state = { selection: { from: 2, to: 2, $from: cell.$from } };
    withContext.view = { nodeDOM: cell.nodeDOM };
    expect(mergeOrSplit(editor)).toBe(true);
    expect((chain.splitCell as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
    cell.cleanup();
  });

  it("detects nested tables via isActive rather than the top-level node", () => {
    // A table inside a blockquote (or any wrapper) is still a table:
    // isActive walks the ancestor chain where node(1) saw only the wrapper.
    const { editor, chain } = makeMergeEditor(true, 0, 5);
    expect(mergeOrSplit(editor)).toBe(true);
    expect((chain.mergeCells as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });
});

describe("cellActionTarget", () => {
  /** A real cell in a real table, so `caretContext`'s `closest` walk resolves. */
  function cellContext(opts: { text?: string; colSpan?: number; rowSpan?: number } = {}) {
    const { text = "", colSpan = 2, rowSpan = 1 } = opts;
    const table = document.createElement("table");
    const cell = table.insertRow().insertCell();
    cell.colSpan = colSpan;
    cell.rowSpan = rowSpan;
    cell.textContent = text;
    cell.getBoundingClientRect = () =>
      ({ top: 40, bottom: 90, left: 100, right: 300, width: 200, height: 50 }) as DOMRect;
    document.body.append(table);
    const editor = {
      isActive: () => true,
      state: {
        selection: {
          from: 2,
          to: 2,
          $from: {
            depth: 1,
            node: (depth: number) => ({ type: { name: depth === 1 ? "tableCell" : "doc" } }),
            before: () => 0,
          },
        },
      },
      view: { nodeDOM: () => cell },
    } as never;
    return { editor, cell, cleanup: () => table.remove() };
  }

  it("is the split arm, boxed on the cell, for a caret in a merged cell", () => {
    const { editor, cleanup } = cellContext();
    expect(cellActionTarget(editor)).toEqual({
      arm: "split",
      box: { left: 100, top: 40, right: 300, bottom: 90 },
    });
    cleanup();
  });

  it("does not care whether the merged cell has text — the handle is on demand", () => {
    // The auto-opening pill had to refuse a cell with text (it would have followed
    // the caret through every keystroke). A handle is one small button, so it can
    // name the cell whatever it holds.
    const { editor, cleanup } = cellContext({ text: "x" });
    expect(cellActionTarget(editor)?.arm).toBe("split");
    cleanup();
  });

  it("is null in a cell that does not span", () => {
    const { editor, cleanup } = cellContext({ colSpan: 1 });
    expect(cellActionTarget(editor)).toBeNull();
    cleanup();
  });

  it("is null outside a table", () => {
    expect(
      cellActionTarget({
        isActive: () => false,
        state: { selection: { from: 0, to: 0 } },
      } as never),
    ).toBeNull();
  });

  it("is the merge arm, boxed on the UNION of the selected cells", () => {
    const table = document.createElement("table");
    const row = table.insertRow();
    const a = row.insertCell();
    const b = row.insertCell();
    a.getBoundingClientRect = () =>
      ({ left: 0, top: 10, right: 50, bottom: 30, width: 50, height: 20 }) as DOMRect;
    b.getBoundingClientRect = () =>
      ({ left: 50, top: 10, right: 120, bottom: 45, width: 70, height: 35 }) as DOMRect;
    const dom = new Map([
      [1, a],
      [5, b],
    ]);
    const editor = {
      isActive: () => true,
      state: {
        selection: {
          $anchorCell: { pos: 1 },
          $headCell: { pos: 5 },
          forEachCell: (f: (n: unknown, pos: number) => void) => {
            f({}, 1);
            f({}, 5);
          },
        },
      },
      view: { nodeDOM: (pos: number) => dom.get(pos) },
    } as never;
    expect(cellActionTarget(editor)).toEqual({
      arm: "merge",
      box: { left: 0, top: 10, right: 120, bottom: 45 },
    });
  });

  it("never throws on a torn-down editor", () => {
    const editor = {
      isActive: () => {
        throw new Error("destroyed");
      },
    } as never;
    expect(cellActionTarget(editor)).toBeNull();
  });
});

describe("spanningCellTarget", () => {
  it("answers the split arm for a merged cell and null for any other element", () => {
    const table = document.createElement("table");
    const row = table.insertRow();
    const merged = row.insertCell();
    merged.rowSpan = 2;
    merged.getBoundingClientRect = () =>
      ({ left: 1, top: 2, right: 3, bottom: 4, width: 2, height: 2 }) as DOMRect;
    const plain = row.insertCell();
    expect(spanningCellTarget(merged)).toEqual({
      arm: "split",
      box: { left: 1, top: 2, right: 3, bottom: 4 },
    });
    expect(spanningCellTarget(plain)).toBeNull();
    expect(spanningCellTarget(null)).toBeNull();
    expect(spanningCellTarget(document.createElement("div"))).toBeNull();
  });
});

describe("isCellSelection", () => {
  it("reads the CellSelection shape, and nothing else", () => {
    const withSelection = (selection: object) => ({ state: { selection } }) as never;
    expect(isCellSelection(withSelection({ $anchorCell: {}, $headCell: {} }))).toBe(true);
    expect(isCellSelection(withSelection({ from: 1, to: 2 }))).toBe(false);
    expect(isCellSelection({} as never)).toBe(false);
  });
});

describe("band focus prefers a cell that does not span its axis", () => {
  // `prosemirror-tables` acts on the selected cell's whole RECTANGLE, so the caret
  // goes where the band is one band wide. Verified against the real commands:
  // from the rowspan cell `deleteRow` removed two rows, from its neighbour one.
  function chainEditor() {
    const run = vi.fn(() => true);
    const calls: Record<string, ReturnType<typeof vi.fn>> = {};
    const chain: Record<string, unknown> = { run };
    for (const name of [
      "focus",
      "setTextSelection",
      "deleteRow",
      "deleteColumn",
      "addRowAfter",
      "addColumnBefore",
    ]) {
      calls[name] = vi.fn(() => chain);
      chain[name] = calls[name];
    }
    const posAtDOM = vi.fn(() => 3);
    return {
      editor: { view: { posAtDOM }, chain: () => chain } as never,
      calls,
      posAtDOM,
    };
  }

  /** row 0: A(rowspan 2) | B ; row 1: C */
  function rowspanTable() {
    const table = document.createElement("table");
    const r0 = table.insertRow();
    const a = r0.insertCell();
    a.rowSpan = 2;
    const b = r0.insertCell();
    const c = table.insertRow().insertCell();
    document.body.append(table);
    return { table, a, b, c };
  }

  it("deleteRow parks the caret in the non-spanning cell of the row", () => {
    const { table, a, b } = rowspanTable();
    const { editor, calls, posAtDOM } = chainEditor();
    expect(tableHandleCommands.deleteRow(editor, 1, table)).toBe(true);
    const focused = (posAtDOM.mock.calls as unknown as unknown[][])[0]![0];
    expect(focused).toBe(b);
    expect(focused).not.toBe(a);
    expect(calls.deleteRow).toHaveBeenCalledTimes(1);
    table.remove();
  });

  it("deleteRow DECLINES when every cell in the row spans rows", () => {
    const table = document.createElement("table");
    const cell = table.insertRow().insertCell();
    cell.rowSpan = 2;
    table.insertRow();
    document.body.append(table);
    const { editor, calls } = chainEditor();
    // Acting from the spanning cell would delete the whole span, not the row named.
    expect(tableHandleCommands.deleteRow(editor, 1, table)).toBe(false);
    expect(calls.deleteRow).not.toHaveBeenCalled();
    table.remove();
  });

  it("a non-destructive row command still falls back to the spanning cell", () => {
    const table = document.createElement("table");
    const cell = table.insertRow().insertCell();
    cell.rowSpan = 2;
    table.insertRow();
    document.body.append(table);
    const { editor, calls, posAtDOM } = chainEditor();
    expect(tableHandleCommands.addRowAfter(editor, 1, table)).toBe(true);
    expect((posAtDOM.mock.calls as unknown as unknown[][])[0]![0]).toBe(cell);
    expect(calls.addRowAfter).toHaveBeenCalledTimes(1);
    table.remove();
  });

  it("deleteColumn parks the caret in a cell that does not span columns", () => {
    // row 0: A(colspan 2) | B ; row 1: C | D | E — column 1 is A in row 0, C in row 1.
    const table = document.createElement("table");
    const r0 = table.insertRow();
    const a = r0.insertCell();
    a.colSpan = 2;
    r0.insertCell();
    const r1 = table.insertRow();
    const c = r1.insertCell();
    r1.insertCell();
    r1.insertCell();
    document.body.append(table);
    const { editor, calls, posAtDOM } = chainEditor();
    expect(tableHandleCommands.deleteColumn(editor, 1, table)).toBe(true);
    const focused = (posAtDOM.mock.calls as unknown as unknown[][])[0]![0];
    expect(focused).toBe(c);
    expect(focused).not.toBe(a);
    expect(calls.deleteColumn).toHaveBeenCalledTimes(1);
    table.remove();
  });

  it("deleteColumn DECLINES when only a spanning cell is in the column", () => {
    const table = document.createElement("table");
    const only = table.insertRow().insertCell();
    only.colSpan = 2;
    document.body.append(table);
    const { editor, calls } = chainEditor();
    expect(tableHandleCommands.deleteColumn(editor, 1, table)).toBe(false);
    expect(calls.deleteColumn).not.toHaveBeenCalled();
    // …while a command that does not remove anything still reaches the cell.
    expect(tableHandleCommands.addColumnBefore(editor, 1, table)).toBe(true);
    table.remove();
  });
});

describe("pointerToCell across a rowspan", () => {
  it("names the ROW under the pointer, with the bounds of that row", () => {
    // row 0: A(rowspan 2) | B ; row 1: C. The pointer is over A's LOWER half.
    const table = document.createElement("table");
    const r0 = table.insertRow();
    const a = r0.insertCell();
    a.rowSpan = 2;
    r0.insertCell();
    const r1 = table.insertRow();
    r1.insertCell();
    document.body.append(table);
    const rect = (left: number, top: number, right: number, bottom: number) =>
      ({ left, top, right, bottom, width: right - left, height: bottom - top }) as DOMRect;
    const restore = withRects(
      [table, r0, r1, a],
      [rect(0, 0, 100, 40), rect(0, 0, 100, 20), rect(0, 20, 100, 40), rect(0, 0, 50, 40)],
    );
    const originalElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = vi.fn(() => a);
    try {
      const hit = pointerToCell(table, 25, 30);
      expect(hit?.row).toBe(2);
      expect(hit?.rowRect).toEqual({ top: 20, bottom: 40 });
      // …and the upper half is still row 1.
      const upper = pointerToCell(table, 25, 10);
      expect(upper?.row).toBe(1);
      expect(upper?.rowRect).toEqual({ top: 0, bottom: 20 });
      // The handle is centred on THAT row, not on the whole merged cell.
      const handles = computeHandles([], hit!, rect(0, 0, 100, 40));
      expect(handles.find((h) => h.side === "row")).toMatchObject({ index: 2, y: 30 });
    } finally {
      document.elementFromPoint = originalElementFromPoint;
      restore();
      table.remove();
    }
  });
});

describe("mergeOrSplitEnabled", () => {
  function makeEnabledEditor(
    inTable: boolean,
    from: number,
    to: number,
    cellSelection = from !== to,
  ) {
    const selection: unknown =
      cellSelection && from !== to ? { from, to, $anchorCell: {} } : { from, to };
    return {
      state: { selection },
      isActive: (name: string) => inTable && name === "table",
    } as never;
  }

  it("is false outside a table", () => {
    expect(mergeOrSplitEnabled(makeEnabledEditor(false, 0, 0))).toBe(false);
  });

  it("is true for a multi-cell CellSelection", () => {
    expect(mergeOrSplitEnabled(makeEnabledEditor(true, 0, 5))).toBe(true);
  });

  it("is true for a text range inside a merged cell", () => {
    // Selecting the content of a merged cell is the obvious way to say
    // "this cell" — and it is a TextSelection, not a CellSelection. The
    // probe used to require a collapsed caret, which disabled the button on
    // the one selection the user had already made.
    const table = document.createElement("table");
    const merged = table.insertRow().insertCell();
    merged.colSpan = 2;
    merged.textContent = "x";
    document.body.append(table);
    const editor = {
      state: {
        selection: {
          from: 2,
          to: 6,
          $from: {
            depth: 1,
            node: (depth: number) => ({ type: { name: depth === 1 ? "tableCell" : "doc" } }),
            before: () => 0,
          },
        },
      },
      isActive: (name: string) => name === "table",
      view: { nodeDOM: () => merged },
    } as never;
    expect(mergeOrSplitEnabled(editor)).toBe(true);
    table.remove();
  });

  it("is false for a text range whose cell cannot be resolved", () => {
    // No `$from` on the double, so `caretCellInfo` gives up — and giving up
    // is "nothing to do", not "available".
    expect(mergeOrSplitEnabled(makeEnabledEditor(true, 0, 5, false))).toBe(false);
  });

  it("is false for a single-cell CellSelection (not mergeable)", () => {
    // `$anchorCell === $headCell` is present-but-single. `mergeOrSplit`
    // compares the two the same way, so the button's disabled state and
    // its dispatch always agree.
    const single = {
      state: { selection: { from: 1, to: 1, $anchorCell: 0, $headCell: 0 } },
      isActive: (name: string) => name === "table",
    } as never;
    expect(mergeOrSplitEnabled(single)).toBe(false);
  });

  it("uses logical columns when probing a colspan cell", () => {
    const table = document.createElement("table");
    const row = table.insertRow();
    const merged = row.insertCell();
    merged.colSpan = 2;
    document.body.append(table);
    const editor = {
      state: {
        selection: {
          from: 2,
          to: 2,
          $from: {
            depth: 1,
            node: (depth: number) => ({ type: { name: depth === 1 ? "tableCell" : "doc" } }),
            before: () => 0,
          },
        },
      },
      isActive: (name: string) => name === "table",
      view: { nodeDOM: () => merged },
    } as never;
    expect(mergeOrSplitEnabled(editor)).toBe(true);
    table.remove();
  });

  it("is true for a collapsed caret in a splittable cell", () => {
    const table = document.createElement("table");
    const merged = table.insertRow().insertCell();
    merged.colSpan = 2;
    document.body.append(table);
    const editor = {
      state: {
        selection: {
          from: 2,
          to: 2,
          $from: {
            depth: 1,
            node: (depth: number) => ({ type: { name: depth === 1 ? "tableCell" : "doc" } }),
            before: () => 0,
          },
        },
      },
      isActive: (name: string) => name === "table",
      view: { nodeDOM: () => merged },
    } as never;
    expect(mergeOrSplitEnabled(editor)).toBe(true);
    table.remove();
  });

  it("is false for a collapsed caret that resolves to no cell", () => {
    // A caret the probe cannot place must read as "nothing to do", not
    // "available" — that inverted answer is what the tautological
    // `from === to` returned when `caretCellInfo` gave up.
    expect(mergeOrSplitEnabled(makeEnabledEditor(true, 2, 2))).toBe(false);
  });
});
describe("tableBubbleFlipsBelow", () => {
  it("flips below only when the bubble would not fit above the handle", () => {
    // The `openRect` / `bubbleHeight` pair is the load-bearing argument
    // (docs/editor.md) — pin both directions, plus the constant fallback
    // that a taller custom menu overrides.
    const high = TABLE_BUBBLE_HEIGHT_PX;
    // A handle near the top: no room above, so it sits below.
    expect(tableBubbleFlipsBelow({ top: 20, bottom: 40 })).toBe(true);
    // A handle with the viewport's height of room above: sits above.
    expect(tableBubbleFlipsBelow({ top: 600, bottom: 620 })).toBe(false);
    // A measured height wins over the constant: at a handle with 292px of
    // room above and 440px below, the 210px constant fits above (no flip),
    // but a 350px custom-menu bubble does not.
    const mid = { top: 300, bottom: 320 };
    expect(tableBubbleFlipsBelow(mid)).toBe(false);
    expect(tableBubbleFlipsBelow(mid, 350)).toBe(true);
    expect(tableBubbleFlipsBelow(mid, 10)).toBe(false);
    // A nullish measurement means "not measured yet" and falls back to the
    // constant. A literal 0 is NOT nullish, so it is taken at face value
    // (a zero-height bubble trivially fits above) — harmless, because every
    // caller passes `undefined` rather than 0 when the height is unusable.
    const nearTop = { top: 20, bottom: 40 };
    expect(tableBubbleFlipsBelow(nearTop, null)).toBe(tableBubbleFlipsBelow(nearTop));
    expect(tableBubbleFlipsBelow(nearTop, undefined)).toBe(true);
    expect(high).toBeGreaterThan(0);
  });
});

describe("headerPressedState", () => {
  // The `aria-pressed` state of the two header toggles, and the walk behind
  // it. This is the only place a header toggle's state is computed, so a
  // wrong answer here is a toggle that announces the opposite of the truth.
  //
  // It carries a `hasSpans` fast path — without merged cells a logical column
  // is just the DOM index — and both paths are pinned below, because the fast
  // path firing on a MERGED table is exactly the bug the gate exists to avoid.
  // See docs/details/editor-tables.md §`headerPressedState` answers in three
  // states.

  it("reads row and column header state on an unmerged table", () => {
    const table = makeTable(3, 3);
    // Row 1 all header, columns 1 and 2 all header, column 3 not.
    for (let c = 0; c < 3; c++) table.rows[0]!.cells[c]!.replaceWith(document.createElement("th"));
    for (let r = 0; r < 3; r++) {
      table.rows[r]!.cells[0]!.replaceWith(document.createElement("th"));
      table.rows[r]!.cells[1]!.replaceWith(document.createElement("th"));
    }
    expect(headerPressedState(table, 1, 1)).toEqual({ row: true, column: true });
    expect(headerPressedState(table, 2, 1)).toEqual({ row: false, column: true });
    expect(headerPressedState(table, 1, 3)).toEqual({ row: true, column: false });
    expect(headerPressedState(table, 2, 3)).toEqual({ row: false, column: false });
  });

  it("omits the attribute for an unaddressable row or column", () => {
    const table = makeTable(2, 2);
    // Per-field, and "unaddressable" is NOT "false" — the docstring makes
    // that distinction, and a component reading a missing key must not
    // render `aria-pressed="false"`. An addressable axis still answers.
    expect(headerPressedState(table, 0, 1).row).toBeUndefined();
    expect(headerPressedState(table, 9, 1).row).toBeUndefined();
    expect(headerPressedState(table, 1, 0).column).toBeUndefined();
    // A column PAST the grid: the missing cell falls through the
    // `cell?.tagName !== 'TH'` test as "not a header", so a non-existent
    // column would announce `aria-pressed="false"`. The row half has always
    // answered `undefined` here; both halves agree now.
    expect(headerPressedState(table, 1, 99).column).toBeUndefined();
    // Row 1 column 1 of an all-`td` table: addressable, and not a header.
    expect(headerPressedState(table, 1, 1)).toEqual({ row: false, column: false });
    // No table at all.
    expect(headerPressedState(null as never, 1, 1)).toEqual({});
  });

  it("caretHeaderPressedState walks the table ONCE, not once per question", () => {
    // The intra-chain duplicate, and it is NOT the cross-caller `caretCellInfo`
    // duplication the doc declines (three independent callers, each needing its
    // own memo keyed on document identity). This is one call chain, one table,
    // one question: `caretCellInfo` walks every cell to resolve the logical
    // column, and `headerPressedState` must not walk every cell AGAIN.
    //
    // Counted, not estimated: instrumenting `row.cells` is the only way to see
    // a module-private `hasSpans`, and 4x4 gives a small enough number to pin
    // exactly — 4 from `hasSpans` (one `cells` per row), 1 from `cellIndices`'
    // unmerged path, 2 from the row half's `cells.length` + `cells[i]`, and 2
    // from the column half before it breaks on the first non-header row. A
    // SECOND `hasSpans` makes it 13, not 9 — and the cost scales with
    // rows × cells on a per-keystroke path.
    const table = makeTable(4, 4);
    document.body.appendChild(table);
    const cell = table.rows[0]!.cells[0];
    let cellReads = 0;
    for (const row of table.rows) {
      const cells = row.cells;
      Object.defineProperty(row, "cells", {
        configurable: true,
        get() {
          cellReads++;
          return cells;
        },
      });
    }
    const editor = {
      isDestroyed: false,
      state: {
        selection: {
          $from: {
            depth: 1,
            node: () => ({ type: { name: "tableCell" } }),
            before: () => 1,
          },
        },
      },
      view: { nodeDOM: () => cell },
    } as never;
    expect(caretHeaderPressedState(editor)).toEqual({ row: false, column: false });
    expect(cellReads).toBe(9);
  });

  it("still resolves a logical column across a rowspan (fast path must not fire)", () => {
    // A rowspan on row 1 pushes every later row's cells to the RIGHT, so a
    // DOM index and a logical column diverge from row 2 onward:
    //   row 1:  A(rowspan 2)  B  C        → logical 1, 2, 3
    //   row 2:       D          E          → logical 2, 3
    // The unmerged fast path would read `rows[r].cells[1]` on row 2 and get
    // E instead of D, so logical column 2 — a header on both rows — would
    // read as NOT a header. Only the `cellAtLogicalColumn` walk is right.
    const table = document.createElement("table");
    const first = table.insertRow();
    const spanning = first.insertCell();
    spanning.rowSpan = 2;
    const b = first.insertCell();
    first.insertCell();
    const second = table.insertRow();
    const d = second.insertCell();
    second.insertCell();
    // Column 2 is a header on both rows; column 3 is not.
    // `replaceWith` returns the NEW node and detaches the old one, so the
    // replacement is what the walk must find.
    b.replaceWith(document.createElement("th"));
    const dHeader = document.createElement("th");
    d.replaceWith(dHeader);

    expect(headerPressedState(table, 1, 2).column).toBe(true);
    expect(headerPressedState(table, 1, 3).column).toBe(false);
    // Sanity: the walk agrees with the direct lookup it now depends on.
    expect(cellAtLogicalColumn(second, 2, 1)).toBe(dHeader);
  });

  it("keeps the column answer when a row is fully covered by a rowspan", () => {
    // `cellAtLogicalColumn` returns null both for a logical column PAST the
    // grid (real evidence the column does not exist) and for a row that is
    // FULLY covered by rowspans from above. Breaking on the second kind
    // dropped the whole `column` answer on any table with a vertical merge, so
    // the column toggle rendered NO `aria-pressed` at all: the attribute is
    // omitted, not set false.
    //
    // The shape is chosen so "skip" and "stop" DISAGREE: the covered row sits
    // BETWEEN a header row and a `td` row, so stopping at it would answer
    // `true` and skipping it reaches the `td` that makes the answer `false`.
    const table = document.createElement("table");
    //   row 1:  A(rowSpan 2)  B          → logical 1, 2
    //   row 2:       D                    → logical 2      (column 1 COVERED)
    //   row 3:  E          F             → logical 1, 2
    const first = table.insertRow();
    const second = table.insertRow();
    const third = table.insertRow();
    const th1 = document.createElement("th");
    th1.rowSpan = 2;
    first.appendChild(th1);
    first.insertCell();
    second.insertCell();
    const e = third.insertCell();
    third.insertCell();

    // The covered row is the precondition, asserted directly: this is the
    // `null` that is evidence of nothing.
    expect(cellAtLogicalColumn(second, 1, 1)).toBeNull();
    expect(cellAtLogicalColumn(third, 1, 2)).toBe(e);

    // E is a `td`, so the column is NOT all-header even though row 1 is a
    // header. Stopping at the covered row 2 would answer `true`.
    expect(headerPressedState(table, 1, 1).column).toBe(false);

    // …and with E promoted, the same table answers `true`: the covered row
    // contributes nothing in either direction, it just does not end the walk.
    e.replaceWith(document.createElement("th"));
    expect(headerPressedState(table, 1, 1).column).toBe(true);

    // The genuinely-absent column is still omitted, so the guard is not
    // "always answer".
    expect(headerPressedState(table, 1, 99).column).toBeUndefined();
  });

  it("omits the attribute for an unaddressable column on a SPANNED table too", () => {
    // The fast path and the `cellAtLogicalColumn` walk resolve a missing cell
    // by two different expressions, so "unaddressable" has to hold on both —
    // otherwise the guard only ever covers unmerged tables. `cellAtLogicalColumn`
    // returns null for a logical column past the grid exactly as
    // `cells[col - 1]` does.
    const table = document.createElement("table");
    const first = table.insertRow();
    first.insertCell().rowSpan = 2;
    first.insertCell();
    first.insertCell();
    table.insertRow().insertCell();
    table.insertRow().insertCell();
    // `hasSpans` is module-private, so the spanned branch is engaged by
    // asserting the answer only the walk can give: a DOM index and a logical
    // column diverge from row 2 onward here, so a `false` here means the walk
    // ran (the fast path would have read row 1's cell either way).
    expect(headerPressedState(table, 1, 99).column).toBeUndefined();
    // …and an addressable one still answers, so the guard is not simply
    // suppressing the whole axis.
    expect(headerPressedState(table, 1, 2).column).toBe(false);
    expect(cellAtLogicalColumn(table.rows[1]!, 2, 1)).toBe(table.rows[1]!.cells[0]);
  });

  it("survives a table detached mid-read", () => {
    const table = makeTable(2, 2);
    expect(() => headerPressedState(table, 1, 1)).not.toThrow();
    table.remove();
    expect(() => headerPressedState(table, 1, 1)).not.toThrow();
  });

  /**
   * The occupied-column walk, against a HAND-COMPUTED truth table.
   *
   * This used to be an equivalence test: the batched walk against the
   * per-row replay. That fence was checking two implementations against each
   * other, and the two DISAGREED — the replay advanced its cursor against the
   * TARGET row's occupied set rather than the current row's, so a row whose
   * predecessor's rowspan shifted it sideways resolved to the wrong grid
   * column. The layouts below are the ones that produce that shape; none of
   * them is in the old fixture set, which is why the fence stayed green.
   *
   * A fence against a second implementation is only worth anything while the
   * second implementation exists. There is now ONE walk, so the fence has to
   * be against something the walk cannot derive: the truth table, written
   * out by hand from the HTML table layout rules.
   *
   * THE MUTATION: advancing the cursor against the growing set rather than
   * the row's own (the old replay's bug) makes the staircase row 3 answer
   * `{0}` instead of `{1}`.
   */
  it("the occupied-column walk matches the hand-computed truth table", () => {
    // The staircase: row 1's cell is pushed sideways by row 0's rowspan,
    // and ITS OWN rowspan reaches row 2. A per-row replay that tracks only
    // the target row's occupancy places row 1's cell at column 0 and
    // answers `{0}` for row 2 — the browser puts it at column 1.
    const staircase = document.createElement("table");
    const s1 = staircase.insertRow();
    s1.insertCell().rowSpan = 2;
    const s2 = staircase.insertRow();
    s2.insertCell().rowSpan = 2;
    staircase.insertRow().insertCell();

    // A leading rowspan that shifts the whole grid right by one.
    const leading = document.createElement("table");
    const l1 = leading.insertRow();
    l1.insertCell().rowSpan = 2;
    l1.insertCell();
    l1.insertCell();
    leading.insertRow().insertCell();
    leading.insertRow().insertCell();

    // A rowspan reaching the LAST row, so the expiry has to fire.
    const trailing = document.createElement("table");
    const t1 = trailing.insertRow();
    t1.insertCell().rowSpan = 3;
    t1.insertCell();
    trailing.insertRow().insertCell();
    trailing.insertRow().insertCell();

    // A colspan changes the cursor arithmetic, not just the set.
    const wide = document.createElement("table");
    const w1 = wide.insertRow();
    const wideCell = w1.insertCell();
    wideCell.colSpan = 2;
    w1.insertCell();
    const w2 = wide.insertRow();
    w2.insertCell().rowSpan = 2;
    w2.insertCell();
    wide.insertRow().insertCell();

    // Hand-computed: every row's set of logical columns claimed by a
    // rowspan reaching into it.
    const cases: { table: HTMLTableElement; expected: number[][] }[] = [
      {
        table: staircase,
        // row 1: A(rowspan 2) claims col 0.
        // row 2: A still claims col 0; B is pushed to col 1 and its
        //         rowspan 2 claims col 1 in row 2.
        // row 3: only B's rowspan reaches here, claiming col 1.
        expected: [[], [0], [1]],
      },
      {
        table: leading,
        // row 1: A(rowspan 2) claims col 0.
        // row 2: A's rowspan still covers it → col 0.
        // row 3: A's rowspan has expired → nothing claimed.
        expected: [[], [0], []],
      },
      {
        table: trailing,
        // row 1: A(rowspan 3) claims col 0.
        // row 2: A's rowspan still covers it → col 0.
        // row 3: A's rowspan still covers it → col 0.
        expected: [[], [0], [0]],
      },
      {
        table: wide,
        // row 1: the colspan-2 cell claims nothing (rowspan 1).
        // row 2: C(rowspan 2) claims col 0 — it is the first cell of
        //         row 2, so the cursor has not moved past anything.
        // row 3: C's rowspan still covers it → col 0.
        expected: [[], [], [0]],
      },
    ];

    for (const { table, expected } of cases) {
      const actual = occupiedColumnsByRow(table).map((set) => [...set].sort((a, b) => a - b));
      expect(actual, table.outerHTML).toEqual(expected);
    }
  });

  it("the staircase resolves the cell that a per-row replay could not find", () => {
    // The user-visible consequence, not the set: the cell in the third row
    // sits in logical column 1, and the walk has to say so — the old replay
    // said column 2, which put the COLUMN HANDLE on the wrong column and
    // made every band command on that row decline.
    const table = document.createElement("table");
    const first = table.insertRow();
    first.insertCell().rowSpan = 2;
    const second = table.insertRow();
    second.insertCell().rowSpan = 2;
    const third = table.insertRow();
    const target = third.insertCell();
    document.body.appendChild(table);

    const rows = table.rows;
    expect(cellAtLogicalColumn(rows[2]!, 1, 2)).toBe(target);
    expect(cellAtLogicalColumn(rows[2]!, 2, 2)).toBeNull();
    expect(cellAtLogicalColumn(rows[1]!, 2, 1)).toBe(rows[1]!.cells[0]);
    table.remove();
  });

  it("the hoisted occupied sets agree with the per-row read on every layout", () => {
    // The hoisted sets and the single-row read are now ONE implementation, so
    // this cannot fail on a disagreement between them — it CAN fail on the
    // single-row read returning a set the hoisted walk does not have, which
    // is the shape a caller that mixes the two would hit.
    const layouts: (() => HTMLTableElement)[] = [
      () => makeTable(3, 3),
      () => {
        // row 1: A(rowspan 2) B C → row 2 shifts right by one
        const table = document.createElement("table");
        const r1 = table.insertRow();
        r1.insertCell().rowSpan = 2;
        r1.insertCell();
        r1.insertCell();
        table.insertRow().insertCell();
        table.insertRow().insertCell();
        return table;
      },
      () => {
        // A rowspan that reaches the LAST row, so the deep rows are the
        // ones whose sets the incremental version has to expire correctly.
        const table = document.createElement("table");
        const r1 = table.insertRow();
        r1.insertCell().rowSpan = 3;
        r1.insertCell();
        table.insertRow().insertCell();
        table.insertRow().insertCell();
        return table;
      },
      () => {
        // A colspan changes the cursor arithmetic, not just the set.
        const table = document.createElement("table");
        const r1 = table.insertRow();
        const wide = r1.insertCell();
        wide.colSpan = 2;
        r1.insertCell();
        const r2 = table.insertRow();
        r2.insertCell().rowSpan = 2;
        r2.insertCell();
        table.insertRow().insertCell();
        return table;
      },
    ];

    for (const build of layouts) {
      const table = build();
      const hoisted = occupiedColumnsByRow(table);
      expect(hoisted.length, "one set per row").toBe(table.rows.length);
      for (let i = 0; i < table.rows.length; i++) {
        for (let col = 1; col <= table.rows[i]!.cells.length + 3; col++) {
          // The 3-arg form replays from scratch — the behaviour the hoist
          // replaced — so this pair is the whole claim.
          expect(
            cellAtLogicalColumn(table.rows[i]!, col, i, hoisted[i]),
            `row ${i + 1} col ${col} (hoisted)`,
          ).toBe(cellAtLogicalColumn(table.rows[i]!, col, i));
        }
      }
    }
  });

  it("the spanned column walk is not quadratic in rows", () => {
    // A CONSTRUCT fence rather than a timing one, because jsdom's own DOM cost
    // dominates a wall-clock measurement and would make the number
    // meaningless. What matters is that the per-row `occupied` sets are built
    // ONCE for the column, not once per row.
    //
    // THE MUTATION: dropping the 4th argument from the `cellAtLogicalColumn`
    // call on the spanned branch fails this.
    const src = readSource(resolve(import.meta.dirname, "table-handles.ts"));
    const fnStart = src.indexOf("function headerPressedState(");
    expect(fnStart, "headerPressedState exists").toBeGreaterThan(-1);
    const body = src.slice(fnStart, src.indexOf("\nexport ", fnStart + 10));
    expect(body).toContain("occupiedColumnsByRow(tableEl)");
    expect(body, "the hoisted set is passed through").toMatch(
      /cellAtLogicalColumn\(tableEl\.rows\[i\]!?, col, i, occupiedByRow\[i\]\)/,
    );
  });

  it("caretHeaderPressedState reads null outside a table", () => {
    // The keyboard-table half of the bubble: null (render no attribute) when
    // the caret's cell cannot be located, rather than a throw or a false.
    const outsideTable = {
      isDestroyed: false,
      state: {
        selection: {
          $from: { depth: 0, node: () => ({ type: { name: "doc" } }) },
        },
      },
    };
    expect(caretHeaderPressedState(outsideTable as never)).toBeNull();
    // A destroyed editor is the other half of the same contract.
    expect(
      caretHeaderPressedState({ isDestroyed: true, state: { selection: {} } } as never),
    ).toBeNull();
  });
});

/**
 * "Is this mergeable?" and "merge" must answer the same question.
 *
 * `mergeOrSplitEnabled` decides whether the bubble's Merge-or-split button is
 * enabled; `mergeOrSplit` is what a click on it dispatches. They carried
 * byte-identical copies of the `$anchorCell !== $headCell` test, and a comment
 * stating they "must match exactly" was the only thing keeping them aligned.
 * Nothing checked it: each was tested separately, and no test asserted the pair.
 *
 * The two failure modes are both silent and both user-visible: a button that
 * dispatches a no-op, or a working action rendered disabled. See
 * docs/details/editor-tables.md §Merge and split.
 */
describe("mergeOrSplit and mergeOrSplitEnabled agree", () => {
  /** An editor whose selection is a multi-cell or single-cell CellSelection. */
  function makeSelectionEditor(cells: { from: number; to: number; anchor: number; head: number }) {
    // A chainable double in the module's own idiom (see `mergedCellContext`):
    // every command returns the chain, and `run()` is the terminal. `focus`
    // is present because `focusedChain` opens with it.
    const chain: Record<string, unknown> = {};
    for (const name of ["focus", "mergeCells", "splitCell"]) {
      chain[name] = vi.fn(() => chain);
    }
    chain.run = vi.fn(() => true);
    return {
      chain: chain as Record<string, ReturnType<typeof vi.fn>>,
      editor: {
        isActive: (name: string) => name === "table",
        chain: () => chain,
        state: {
          selection: {
            from: cells.from,
            to: cells.to,
            $anchorCell: cells.anchor,
            $headCell: cells.head,
          },
        },
        view: { nodeDOM: () => null },
      } as unknown as Editor,
    };
  }

  it("a single-cell CellSelection never merges", () => {
    // The lockstep case: `$anchorCell === $headCell` with a non-collapsed
    // selection. `mergeCells()` on it is a no-op, so the probe must not report
    // a merge and the dispatch must not fire. A single cell CAN split when it
    // spans — `splitCell` accepts it (`$anchorCell.pos === $headCell.pos`) —
    // but this double answers no DOM and no `$from`, so there is no cell to
    // split and the enabled answer stays false; the split arm has its own
    // DOM-backed coverage above.
    const { editor, chain } = makeSelectionEditor({ from: 1, to: 3, anchor: 2, head: 2 });
    expect(mergeOrSplitEnabled(editor)).toBe(false);
    // And the dispatch agrees — this is the assertion neither side had.
    expect(mergeOrSplit(editor)).toBe(false);
    // `mergeCells()` returns the chain and `.run()` is the terminal, so the
    // spy that proves the dispatch happened is `mergeCells` itself.
    expect(chain.mergeCells).not.toHaveBeenCalled();
    expect(chain.splitCell).not.toHaveBeenCalled();
  });

  it("a multi-cell CellSelection is enabled and merges", () => {
    const { editor, chain } = makeSelectionEditor({ from: 1, to: 5, anchor: 1, head: 3 });
    expect(mergeOrSplitEnabled(editor)).toBe(true);
    expect(mergeOrSplit(editor)).toBe(true);
    expect(chain.mergeCells).toHaveBeenCalledTimes(1);
    expect(chain.run).toHaveBeenCalledTimes(1);
  });

  it("neither side is a table", () => {
    const { editor, chain } = makeSelectionEditor({ from: 0, to: 0, anchor: 0, head: 0 });
    (editor as unknown as { isActive: (n: string) => boolean }).isActive = () => false;
    expect(mergeOrSplitEnabled(editor)).toBe(false);
    expect(mergeOrSplit(editor)).toBe(false);
    expect(chain.mergeCells).not.toHaveBeenCalled();
  });
});

// The MOVE commands are `prosemirror-tables`' own. What this module owns is the
// CLAMP, the 1-based band index → 0-based `from`/`to` conversion, and which
// cell's position resolves the table — so those are what is asserted, with the
// package's command factories replaced.
vi.mock("@tiptap/pm/tables", () => ({
  moveTableRow: vi.fn(() => vi.fn(() => true)),
  moveTableColumn: vi.fn(() => vi.fn(() => true)),
}));

describe("dropTargetIndex", () => {
  const TABLE = { left: 0, top: 0, right: 150, bottom: 60, width: 150, height: 60 } as DOMRect;

  function setup() {
    // The file's earlier tables are still in the body in some suites, so the
    // table under test is RETURNED rather than queried back out.
    const table = makeTable(3, 3);
    document.body.append(table);
    const restore = withRects(
      [table, ...table.rows, ...[...table.rows].flatMap((tr) => [...tr.cells])],
      [
        TABLE,
        ROW_RECT(0, 0),
        ROW_RECT(0, 20),
        ROW_RECT(0, 40),
        CELL_RECT(0, 0),
        CELL_RECT(50, 0),
        CELL_RECT(100, 0),
        CELL_RECT(0, 20),
        CELL_RECT(50, 20),
        CELL_RECT(100, 20),
        CELL_RECT(0, 40),
        CELL_RECT(50, 40),
        CELL_RECT(100, 40),
      ],
    );
    return {
      table,
      done: () => {
        restore();
        table.remove();
      },
    };
  }

  it("names the row the pointer is over, clamped to the table", () => {
    const { table, done } = setup();
    try {
      expect(dropTargetIndex("row", table, 10, 30)).toBe(2);
      // Above the first row and below the last both name a REAL row: a drag
      // has to be able to aim at an edge, not fall off the grid.
      expect(dropTargetIndex("row", table, 10, -20)).toBe(1);
      expect(dropTargetIndex("row", table, 10, 200)).toBe(3);
    } finally {
      done();
    }
  });

  it("names the column the pointer is over, clamped to the grid", () => {
    const { table, done } = setup();
    try {
      expect(dropTargetIndex("column", table, 60, 30)).toBe(2);
      expect(dropTargetIndex("column", table, -20, 30)).toBe(1);
      expect(dropTargetIndex("column", table, 300, 30)).toBe(3);
    } finally {
      done();
    }
  });

  it("scans ROW rects, so a rowspan-covered row is addressed as itself", () => {
    // The shape `pointerToCell` gets wrong for a drop: the spanning cell
    // STARTS in row 1, so the hit test reports row 1 for a pointer over row
    // 2's band. A drop target has to be the band under the pointer.
    const table = document.createElement("table");
    const first = table.insertRow();
    const spanning = first.insertCell();
    spanning.rowSpan = 2;
    first.insertCell();
    const second = table.insertRow();
    second.insertCell();
    const third = table.insertRow();
    third.insertCell();
    third.insertCell();
    document.body.append(table);
    // The TABLE's own rect is part of the answer: without it the clamp against
    // a zero-height table answers "last row" for every point.
    const restore = withRects(
      [table, ...table.rows],
      [
        { left: 0, top: 0, right: 150, bottom: 60, width: 150, height: 60 } as DOMRect,
        ROW_RECT(0, 0),
        ROW_RECT(0, 20),
        ROW_RECT(0, 40),
      ],
    );
    try {
      expect(dropTargetIndex("row", table, 10, 25)).toBe(2);
    } finally {
      restore();
      table.remove();
    }
  });

  it("answers null for a column gap inside the table", () => {
    // Two cells with a 10px gap: the pointer is inside the table but over no
    // cell, which is "keep the target you had", not an edge.
    const table = makeTable(1, 2);
    document.body.append(table);
    const restore = withRects(
      [table, ...table.rows, ...table.rows[0]!.cells],
      [
        { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 } as DOMRect,
        ROW_RECT(0, 0),
        { left: 0, top: 0, right: 40, bottom: 20, width: 40, height: 20 } as DOMRect,
        { left: 50, top: 0, right: 100, bottom: 20, width: 50, height: 20 } as DOMRect,
      ],
    );
    try {
      expect(dropTargetIndex("column", table, 45, 10)).toBeNull();
    } finally {
      restore();
      table.remove();
    }
  });
});

describe("moveBandTo", () => {
  // The command is async because the package it dispatches through is loaded on
  // demand — see `loadMoveCommands`. Every arm below awaits it.
  function makeMoveEditor(pos = 7) {
    const dispatch = vi.fn();
    return {
      state: {},
      view: { posAtDOM: vi.fn(() => pos), dispatch },
      _dispatch: dispatch,
    };
  }

  beforeEach(() => vi.clearAllMocks());

  it("converts 1-based band indices to 0-based from/to and resolves the source pos", async () => {
    const table = makeTable(3, 3);
    document.body.append(table);
    const editor = makeMoveEditor(7);
    try {
      expect(await moveBandTo(editor as never, "row", 3, 1, table)).toBe(true);
      expect(moveTableRow).toHaveBeenCalledWith({ from: 2, to: 0, pos: 7 });
      expect(moveTableColumn).not.toHaveBeenCalled();
    } finally {
      table.remove();
    }
  });

  it("reports a refused dispatch", async () => {
    vi.mocked(moveTableRow).mockReturnValueOnce(() => false);
    const table = makeTable(2, 2);
    document.body.append(table);
    try {
      expect(await moveBandTo(makeMoveEditor() as never, "row", 1, 2, table)).toBe(false);
    } finally {
      table.remove();
    }
  });

  it("moves a column through moveTableColumn", async () => {
    const table = makeTable(2, 3);
    document.body.append(table);
    const editor = makeMoveEditor(11);
    try {
      expect(await moveBandTo(editor as never, "column", 1, 3, table)).toBe(true);
      expect(moveTableColumn).toHaveBeenCalledWith({ from: 0, to: 2, pos: 11 });
      expect(moveTableRow).not.toHaveBeenCalled();
    } finally {
      table.remove();
    }
  });

  it("clamps a move past an edge to a no-op SUCCESS", async () => {
    // The band exists and the action is live, so "cannot move further" must
    // not read as a stale band (which the bubble announces and tears down on).
    const table = makeTable(3, 3);
    document.body.append(table);
    const editor = makeMoveEditor();
    try {
      expect(await moveBandTo(editor as never, "row", 1, 0, table)).toBe(true);
      expect(await moveBandTo(editor as never, "row", 3, 4, table)).toBe(true);
      expect(await moveBandTo(editor as never, "column", 1, -1, table)).toBe(true);
      expect(moveTableRow).not.toHaveBeenCalled();
      expect(moveTableColumn).not.toHaveBeenCalled();
    } finally {
      table.remove();
    }
  });

  it("refuses without a table", async () => {
    const editor = { state: {}, view: { posAtDOM: vi.fn(), dispatch: vi.fn() } };
    expect(await moveBandTo(editor as never, "row", 1, 2, null)).toBe(false);
  });

  it("the four band actions step one band along their own axis", async () => {
    const table = makeTable(3, 3);
    document.body.append(table);
    const editor = makeMoveEditor(5);
    try {
      await tableHandleCommands.moveRowDown(editor as never, 2, table);
      expect(moveTableRow).toHaveBeenLastCalledWith({ from: 1, to: 2, pos: 5 });
      await tableHandleCommands.moveRowUp(editor as never, 2, table);
      expect(moveTableRow).toHaveBeenLastCalledWith({ from: 1, to: 0, pos: 5 });
      await tableHandleCommands.moveColumnRight(editor as never, 2, table);
      expect(moveTableColumn).toHaveBeenLastCalledWith({ from: 1, to: 2, pos: 5 });
      await tableHandleCommands.moveColumnLeft(editor as never, 2, table);
      expect(moveTableColumn).toHaveBeenLastCalledWith({ from: 1, to: 0, pos: 5 });
    } finally {
      table.remove();
    }
  });

  it("resolves the band from the caret when no handle index arrives", async () => {
    const table = makeTable(2, 2);
    document.body.append(table);
    const cell = table.rows[0]!.cells[0];
    const dispatch = vi.fn();
    const editor = {
      state: {
        selection: {
          $from: {
            depth: 1,
            node: () => ({ type: { name: "tableCell" } }),
            before: () => 3,
          },
        },
      },
      view: { nodeDOM: () => cell, posAtDOM: () => 9, dispatch },
    };
    try {
      expect(await tableHandleCommands.moveRowDown(editor as never)).toBe(true);
      expect(moveTableRow).toHaveBeenCalledWith({ from: 0, to: 1, pos: 9 });
    } finally {
      table.remove();
    }
  });
});
