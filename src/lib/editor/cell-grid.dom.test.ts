/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from "vitest";
import { readCellGrid } from "./cell-grid";

/** A table from its rows: `"A2x1"` is cell A over two rows and one column, `"A"` a plain one. */
function build(...rows: string[][]) {
  const table = document.createElement("table");
  for (const names of rows) {
    const row = table.insertRow();
    for (const name of names) {
      const [, text, rowSpan = "1", colSpan = "1"] = /^(\w)(?:(\d)x(\d))?$/.exec(name)!;
      const cell = row.insertCell();
      cell.textContent = text!;
      cell.rowSpan = Number(rowSpan);
      cell.colSpan = Number(colSpan);
    }
  }
  return table;
}

function read(table: HTMLTableElement) {
  const grid = readCellGrid(table);
  const columns = Array.from({ length: grid.cols }, (_, i) =>
    grid
      .column(i + 1)
      .map((cell) => cell.textContent)
      .join(""),
  );
  const places = Object.fromEntries(
    [...table.querySelectorAll("td")].map((cell) => {
      const place = grid.placeOf(cell)!;
      return [cell.textContent, `${place.row},${place.col}`];
    }),
  );
  return { size: `${grid.rows}x${grid.cols}`, columns, places };
}

// Every answer below is worked out by hand from how a browser lays the table out.
describe("readCellGrid", () => {
  it("counts a plain table by its cells", () => {
    expect(read(build(["A", "B", "C"], ["D", "E", "F"]))).toEqual({
      size: "2x3",
      columns: ["AD", "BE", "CF"],
      places: { A: "1,1", B: "1,2", C: "1,3", D: "2,1", E: "2,2", F: "2,3" },
    });
  });

  it("pushes a row sideways past a cell that reaches into it", () => {
    expect(read(build(["A2x1", "B", "C"], ["D", "E"], ["F", "G", "H"]))).toEqual({
      size: "3x3",
      columns: ["AF", "BDG", "CEH"],
      places: {
        A: "1,1",
        B: "1,2",
        C: "1,3",
        D: "2,2",
        E: "2,3",
        F: "3,1",
        G: "3,2",
        H: "3,3",
      },
    });
  });

  it("follows a staircase, where the pushed cell itself reaches further down", () => {
    // B is pushed to column 2 by A, and covers column 2 of the last row. So C is in column 1.
    expect(read(build(["A2x1"], ["B2x1"], ["C"]))).toEqual({
      size: "3x2",
      columns: ["AC", "B"],
      places: { A: "1,1", B: "2,2", C: "3,1" },
    });
  });

  it("counts a wide cell in each column it covers", () => {
    expect(read(build(["A1x2", "B"], ["C2x1", "D", "E"], ["F", "G"]))).toEqual({
      size: "3x3",
      columns: ["AC", "ADF", "BEG"],
      places: { A: "1,1", B: "1,3", C: "2,1", D: "2,2", E: "2,3", F: "3,2", G: "3,3" },
    });
  });

  it("keeps a row that is covered from above, and a span past the last row", () => {
    expect(read(build(["A9x1", "B9x1"], []))).toEqual({
      size: "2x2",
      columns: ["A", "B"],
      places: { A: "1,1", B: "1,2" },
    });
  });

  it("knows nothing of a nested table's cells, or of a column past the last", () => {
    const table = build(["A"]);
    const inner = build(["B"]);
    table.rows[0]!.cells[0]!.append(inner);
    const grid = readCellGrid(table);
    expect(grid.placeOf(inner.rows[0]!.cells[0]!)).toBeNull();
    expect(grid.column(2)).toEqual([]);
    expect(grid.column(0)).toEqual([]);
  });
});
