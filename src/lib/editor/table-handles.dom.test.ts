/**
 * @vitest-environment jsdom
 */
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { moveTableColumn, moveTableRow } from "@tiptap/pm/tables";
import {
  cellActionTarget,
  isCellSelection,
  mergeOrSplit,
  mergeOrSplitEnabled,
  moveBandTo,
  spanningCellTarget,
  TABLE_BAND,
} from "./table-commands";
import {
  caretCellInfo,
  caretTableEl,
  computeHandles,
  dropTargetIndex,
  headerPressedState,
  pointerToCell,
  tableBubbleFlipsBelow,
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
    // The handles and the preview band are positioned from the same rects: a table that moved must
    // move both. See docs/details/editor-tables-handles.md §Handle set vs preview band.
    const before = { row: 2, col: 3, rect: CELL_RECT(150, 120) };
    const after = { row: 2, col: 3, rect: CELL_RECT(150, 160) };
    const prev = computeHandles([], before, tableRect);
    const next = computeHandles(prev, after, tableRect);
    expect(next).not.toBe(prev);
    expect(next[0]!.y).toBe(170); // the NEW cell vertical center
    expect(next[1]!.x).toBe(175); // column midpoint moved with it
  });

  it("recomputes when the CELL RESIZES without changing row/column", () => {
    // The same from the keyboard: typing grows the row, and each `selectionUpdate` re-reads both
    // rects.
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
    // Unchanged geometry keeps the same array.
    const cell = { row: 2, col: 3, rect: CELL_RECT(150, 120) };
    const prev = computeHandles([], cell, tableRect);
    expect(computeHandles(prev, cell, tableRect)).toBe(prev);
    expect(computeHandles(computeHandles(prev, cell, tableRect), cell, tableRect)).toBe(prev);
  });

  it("recomputes when only the TABLE rect changes", () => {
    // `row.x` and `col.y` come from the table's rect, so only moving the table reaches them.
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
    // A merged header cell must not hide a column: the body rows give each column its own bounds.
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
    } finally {
      table.getBoundingClientRect = originalTableRect;
      document.elementFromPoint = originalElementFromPoint;
      table.remove();
    }
  });

  it("does not scan every cell when a working hit test misses", () => {
    // A hit on the table's own chrome or a nested table is "no cell", with no rect scan on every
    // `pointermove`. See docs/details/editor-tables.md §Hit testing.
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
    // A column band under a merged header covers its own column only.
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
  // The cheap half, for every `pointermove`: it must not pay the cell walk of `caretCellInfo`.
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
    // It resolves the element and reads no cells.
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

describe("TABLE_BAND", () => {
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
      (TABLE_BAND[name].command as (e: unknown) => void)(editor);
      expect((chain.focus as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
      expect((chain[name] as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
      expect((chain.run as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
    }
  });

  it("deleteTable runs without a band", () => {
    const chain = makeChain();
    const editor = { chain: () => chain } as never;
    TABLE_BAND.deleteTable.command(editor);
    expect((chain.deleteTable as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });

  it("header toggles focus the handle band when one is supplied", () => {
    const table = makeTable(3, 3);
    document.body.append(table);
    try {
      const rowEditor = makeEditorForCommand(table, 10);
      TABLE_BAND.toggleHeaderRow.command(rowEditor as never, 2, table);
      expect(rowEditor.view.posAtDOM).toHaveBeenCalled();
      expect((rowEditor._chain.toggleHeaderRow as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
        1,
      );
      const colEditor = makeEditorForCommand(table, 10);
      TABLE_BAND.toggleHeaderColumn.command(colEditor as never, 3, table);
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
    TABLE_BAND.toggleHeaderRow.command(editor as never, 99, table);
    expect(
      (editor._chain.toggleHeaderRow as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBe(0);
  });

  it("band commands focus the target cell then run the tiptap command", () => {
    const table = makeTable(2, 2);
    document.body.append(table);
    const editor = makeEditorForCommand(table, 10);
    TABLE_BAND.addRowBefore.command(editor as never, 1, table);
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
    TABLE_BAND.addRowAfter.command(editor as never, 99, table);
    expect(
      (editor._chain.addRowAfter as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBe(0);
  });

  it("band commands no-op when posAtDOM returns non-number", () => {
    const table = makeTable(1, 1);
    const editor = makeEditorForCommand(table, null as unknown as number);
    TABLE_BAND.deleteColumn.command(editor as never, 1, table);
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
      const fn = TABLE_BAND[tc.method].command as unknown as (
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
    expect(TABLE_BAND.addRowBefore.command(editor as never, 1, table)).toBe(false);
    expect(editor._chain.addRowBefore).not.toHaveBeenCalled();
    table.remove();
  });

  /**
   * Every row that owns a cell accepts every row command, and every grid column every column
   * command, over the table shapes: leading rowspan, trailing rowspan, colspan and ragged. A
   * rowspan from above, which `mergeOrSplit` produces, leaves a row without an addressable column
   * 1.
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
        // A row covered entirely by rowspans owns no cell, and no handle is ever placed on it.
        if (table.rows[row - 1]!.cells.length === 0) continue;
        for (const command of rowCommands) {
          const editor = makeEditorForCommand(table, 10);
          const ok = TABLE_BAND[command].command(editor as never, row, table);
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
          const ok = TABLE_BAND[command].command(editor as never, col, table);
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
   * A real merged cell plus a `$from` and view that resolve to it, or the probe would give up and
   * the split path would never be reached.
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
    // A user selects the CONTENT of a merged cell, a TextSelection, and `splitCell` splits the cell
    // around `$from`, so the button is enabled.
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
    // A handle is one small button, so it may name a cell whatever it holds.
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
  // `prosemirror-tables` acts on the whole rectangle of the selected cell, so the caret goes where
  // the band is one band wide.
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
    expect(TABLE_BAND.deleteRow.command(editor, 1, table)).toBe(true);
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
    expect(TABLE_BAND.deleteRow.command(editor, 1, table)).toBe(false);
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
    expect(TABLE_BAND.addRowAfter.command(editor, 1, table)).toBe(true);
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
    expect(TABLE_BAND.deleteColumn.command(editor, 1, table)).toBe(true);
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
    expect(TABLE_BAND.deleteColumn.command(editor, 1, table)).toBe(false);
    expect(calls.deleteColumn).not.toHaveBeenCalled();
    // …while a command that does not remove anything still reaches the cell.
    expect(TABLE_BAND.addColumnBefore.command(editor, 1, table)).toBe(true);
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
    // A TextSelection inside a merged cell enables the button.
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
    // Without `$from` the probe gives up, which means "nothing to do".
    expect(mergeOrSplitEnabled(makeEnabledEditor(true, 0, 5, false))).toBe(false);
  });

  it("is false for a single-cell CellSelection (not mergeable)", () => {
    // `$anchorCell === $headCell` is a single cell. The probe and the dispatch compare alike.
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
    // A caret the probe cannot place is "nothing to do".
    expect(mergeOrSplitEnabled(makeEnabledEditor(true, 2, 2))).toBe(false);
  });
});
describe("tableBubbleFlipsBelow", () => {
  it("flips below only when the bubble would not fit above the handle", () => {
    // Both flip directions, the constant fallback and a measured height over it.
    const high = TABLE_BUBBLE_HEIGHT_PX;
    // A handle near the top: no room above, so it sits below.
    expect(tableBubbleFlipsBelow({ top: 20, bottom: 40 })).toBe(true);
    // A handle with the viewport's height of room above: sits above.
    expect(tableBubbleFlipsBelow({ top: 600, bottom: 620 })).toBe(false);
    // With 292px above, the 210px constant fits and a 350px custom menu does not.
    const mid = { top: 300, bottom: 320 };
    expect(tableBubbleFlipsBelow(mid)).toBe(false);
    expect(tableBubbleFlipsBelow(mid, 350)).toBe(true);
    expect(tableBubbleFlipsBelow(mid, 10)).toBe(false);
    // A nullish height means unmeasured and takes the constant; a literal 0 is taken at its value.
    const nearTop = { top: 20, bottom: 40 };
    expect(tableBubbleFlipsBelow(nearTop, null)).toBe(tableBubbleFlipsBelow(nearTop));
    expect(tableBubbleFlipsBelow(nearTop, undefined)).toBe(true);
    expect(high).toBeGreaterThan(0);
  });
});

describe("headerPressedState", () => {
  // The `aria-pressed` of the header toggles is computed only here. See
  // docs/details/editor-tables.md §`headerPressedState` answers in three states.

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
    // An unaddressable axis is absent, not `false`, while the other still answers.
    expect(headerPressedState(table, 0, 1).row).toBeUndefined();
    expect(headerPressedState(table, 9, 1).row).toBeUndefined();
    expect(headerPressedState(table, 1, 0).column).toBeUndefined();
    // A column past the grid is absent, as a row is.
    expect(headerPressedState(table, 1, 99).column).toBeUndefined();
    // Row 1 column 1 of an all-`td` table: addressable, and not a header.
    expect(headerPressedState(table, 1, 1)).toEqual({ row: false, column: false });
    // No table at all.
    expect(headerPressedState(null as never, 1, 1)).toEqual({});
  });

  it("still resolves a logical column across a rowspan", () => {
    // A rowspan shifts later rows' DOM indexes from their logical columns, so the column walk must
    // count the grid.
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
  });

  it("keeps the column answer when a row is fully covered by a rowspan", () => {
    // A row covered from above has no cell in that column and must not end the walk. It sits
    // between a header row and a `td` row, so that skipping and stopping disagree.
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

    // E is a `td`, so the column is not all headers.
    expect(headerPressedState(table, 1, 1).column).toBe(false);

    // With E promoted the answer is `true`.
    e.replaceWith(document.createElement("th"));
    expect(headerPressedState(table, 1, 1).column).toBe(true);

    // An absent column is still omitted.
    expect(headerPressedState(table, 1, 99).column).toBeUndefined();
  });

  it("omits the attribute for an unaddressable column on a SPANNED table too", () => {
    const table = document.createElement("table");
    const first = table.insertRow();
    first.insertCell().rowSpan = 2;
    first.insertCell();
    first.insertCell();
    table.insertRow().insertCell();
    table.insertRow().insertCell();
    expect(headerPressedState(table, 1, 99).column).toBeUndefined();
    // …and an addressable one still answers, so the guard is not simply
    // suppressing the whole axis.
    expect(headerPressedState(table, 1, 2).column).toBe(false);
  });

  it("survives a table detached mid-read", () => {
    const table = makeTable(2, 2);
    expect(() => headerPressedState(table, 1, 1)).not.toThrow();
    table.remove();
    expect(() => headerPressedState(table, 1, 1)).not.toThrow();
  });
});

/**
 * `mergeOrSplitEnabled` and `mergeOrSplit` must answer the same question, or the button dispatches
 * nothing or a working action reads as disabled. See docs/details/editor-tables.md §Merge and
 * split.
 */
describe("mergeOrSplit and mergeOrSplitEnabled agree", () => {
  /** An editor whose selection is a multi-cell or single-cell CellSelection. */
  function makeSelectionEditor(cells: { from: number; to: number; anchor: number; head: number }) {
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
    // A single cell with a non-collapsed selection: no merge, no dispatch. This double has no
    // `$from`, so no split either.
    const { editor, chain } = makeSelectionEditor({ from: 1, to: 3, anchor: 2, head: 2 });
    expect(mergeOrSplitEnabled(editor)).toBe(false);
    // And the dispatch agrees.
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

// The move commands are `prosemirror-tables`' own. Asserted here: the clamp, the 1-based to 0-based
// conversion and which cell resolves the table.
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
      // Past an edge names the edge row, so a drag can aim there.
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
    // A drop target is the band under the pointer, where `pointerToCell` would answer the spanning
    // cell's first row.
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
    // Between cells the previous target stays.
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
    // A transaction with nothing to repair; see `table-repair.dom.test.ts` for the repair.
    const tr = {
      docChanged: false,
      doc: { resolve: () => ({ depth: 0 }) },
      mapping: { map: Number },
    };
    return {
      state: { tr },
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
    // "Cannot move further" must not read as a stale band.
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
      await TABLE_BAND.moveRowDown.command(editor as never, 2, table);
      expect(moveTableRow).toHaveBeenLastCalledWith({ from: 1, to: 2, pos: 5 });
      await TABLE_BAND.moveRowUp.command(editor as never, 2, table);
      expect(moveTableRow).toHaveBeenLastCalledWith({ from: 1, to: 0, pos: 5 });
      await TABLE_BAND.moveColumnRight.command(editor as never, 2, table);
      expect(moveTableColumn).toHaveBeenLastCalledWith({ from: 1, to: 2, pos: 5 });
      await TABLE_BAND.moveColumnLeft.command(editor as never, 2, table);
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
        // Nothing to repair.
        tr: { docChanged: false, doc: { resolve: () => ({ depth: 0 }) }, mapping: { map: Number } },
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
      expect(await TABLE_BAND.moveRowDown.command(editor as never)).toBe(true);
      expect(moveTableRow).toHaveBeenCalledWith({ from: 0, to: 1, pos: 9 });
    } finally {
      table.remove();
    }
  });
});
