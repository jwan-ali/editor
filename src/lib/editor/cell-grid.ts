// A table as the grid the browser lays out: which cell covers each row and column. Rows and columns
// are counted from 1, as the handles count them. See docs/details/editor-tables.md §The cell grid.

/** Where a cell starts. */
export type CellPlace = { row: number; col: number };

export type CellGrid = {
  rows: number;
  cols: number;
  /** `null` for a cell of another table, such as one nested in this one. */
  placeOf: (cell: HTMLTableCellElement) => CellPlace | null;
  /** The cells that cover a column, from the top, each once. Empty when there is no such column. */
  column: (col: number) => HTMLTableCellElement[];
};

/** Not cached: a merge changes the answer and keeps the element. */
export function readCellGrid(tableEl: HTMLTableElement): CellGrid {
  const covering: HTMLTableCellElement[][] = Array.from(tableEl.rows, () => []);
  const places = new Map<HTMLTableCellElement, CellPlace>();
  let cols = 0;
  covering.forEach((covered, rowIndex) => {
    let start = 0;
    for (const cell of tableEl.rows[rowIndex]!.cells) {
      // Past what a cell above already covers.
      while (covered[start]) start++;
      places.set(cell, { row: rowIndex + 1, col: start + 1 });
      const end = start + (cell.colSpan || 1);
      for (const row of covering.slice(rowIndex, rowIndex + (cell.rowSpan || 1))) {
        for (let col = start; col < end; col++) row[col] ??= cell;
      }
      start = end;
    }
    cols = Math.max(cols, covered.length);
  });
  return {
    rows: covering.length,
    cols,
    placeOf: (cell) => places.get(cell) ?? null,
    column: (col) => [...new Set(covering.flatMap((row) => row[col - 1] ?? []))],
  };
}
