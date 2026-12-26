// Markdown has no merged cells, so the Word import puts them back from the converter's HTML.
// A table is changed only when its rows and cell texts line up with the original; otherwise
// it stays as imported, with every cell. See docs/details/editor-docx.md §Merged cells.

import type { JSONContent } from "@tiptap/core";
import { isSafeTableSpan } from "../../safe-content.js";
import { isImageLinkCaption } from "../to-json.js";

/** A larger merged area is left alone: the check below is work per covered cell. */
const MAX_GRID_CELLS = 50_000;

type Cell = { colspan: number; rowspan: number; text: string };

/** What survives the trip through Markdown: letters and digits. */
const essence = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, "");

/** The rows of each table in the converter's HTML, or `null` when one table holds another. */
function htmlTables(html: string, decode: (text: string) => string): Cell[][][] | null {
  const tables: Cell[][][] = [];
  let rows: Cell[][] | null = null;
  let open: { cell: Cell; from: number } | null = null;
  // The converter escapes `<` and `>` in text and attributes, so a tag ends at the first `>`.
  for (const match of html.matchAll(/<(\/?)(table|tr|td|th)\b([^>]*)>/g)) {
    const [tag, closing, name, attrs] = match;
    if (name === "table") {
      if (!closing && rows) return null;
      if (closing) rows = null;
      else tables.push((rows = []));
    } else if (name === "tr") {
      if (!closing) rows?.push([]);
    } else if (!closing) {
      const span = (key: string) => Number(new RegExp(`\\b${key}="(\\d+)"`).exec(attrs!)?.[1] ?? 1);
      const cell = { colspan: span("colspan"), rowspan: span("rowspan"), text: "" };
      rows?.at(-1)?.push(cell);
      open = { cell, from: match.index + tag.length };
    } else if (open) {
      const inner = html.slice(open.from, match.index).replace(/<[^>]*>/g, " ");
      open.cell.text = essence(decode(inner));
      open = null;
    }
  }
  return tables;
}

/** Drops the rows with no cell of their own, which Markdown does not carry. */
function withoutCoveredRows(rows: Cell[][]): Cell[][] {
  return rows.flatMap((row, at) => {
    if (row.length === 0) return [];
    return [
      row.map((cell) => ({
        ...cell,
        rowspan: cell.rowspan - rows.slice(at, at + cell.rowspan).filter((r) => !r.length).length,
      })),
    ];
  });
}

/** Whether the spans fill a rectangle with no gap and no overlap. */
function fillsGrid(rows: Cell[][]): boolean {
  const cells = rows.flat();
  if (!cells.every((c) => isSafeTableSpan(c.colspan) && isSafeTableSpan(c.rowspan))) return false;
  const area = cells.reduce((sum, c) => sum + c.colspan * c.rowspan, 0);
  if (area > MAX_GRID_CELLS) return false;
  const taken = rows.map(() => new Set<number>());
  for (const [r, row] of rows.entries()) {
    let column = 0;
    for (const { colspan, rowspan } of row) {
      while (taken[r]!.has(column)) column++;
      if (r + rowspan > rows.length) return false;
      for (let y = r; y < r + rowspan; y++)
        for (let x = column; x < column + colspan; x++) {
          if (taken[y]!.has(x)) return false;
          taken[y]!.add(x);
        }
      column += colspan;
    }
  }
  const width = taken[0]?.size ?? 0;
  return taken.every((row) => row.size === width && [...row].every((x) => x < width));
}

function textOf(node: JSONContent): string {
  const children = node.content ?? [];
  return (node.text ?? "").concat(
    ...children.map((child, i) =>
      isImageLinkCaption(child, children[i - 1]) ? " " : ` ${textOf(child)}`,
    ),
  );
}

/** Padding the Markdown table needed: nothing but empty paragraphs. */
const isBlank = (cell: JSONContent) =>
  (cell.content ?? []).every((block) => block.type === "paragraph" && !block.content?.length);

function restore(table: JSONContent, original: Cell[][]): void {
  const rows = withoutCoveredRows(original);
  const imported = table.content ?? [];
  const linesUp =
    imported.length === rows.length &&
    rows.every((row, r) => {
      const cells = imported[r]!.content ?? [];
      return (
        cells.length >= row.length &&
        row.every((cell, c) => essence(textOf(cells[c]!)) === cell.text) &&
        cells.slice(row.length).every(isBlank)
      );
    });
  if (!linesUp || !fillsGrid(rows)) return;
  for (const [r, row] of rows.entries()) {
    imported[r]!.content = row.map(({ colspan, rowspan }, c) => {
      const cell = imported[r]!.content![c]!;
      return { ...cell, attrs: { ...cell.attrs, colspan, rowspan } };
    });
  }
}

const tablesIn = (node: JSONContent): JSONContent[] =>
  node.type === "table" ? [node] : (node.content ?? []).flatMap(tablesIn);

/** `content`, a stored string, with the merged cells of `html`'s tables put back. */
export function restoreMergedCells(
  content: string,
  html: string,
  decode: (text: string) => string,
): string {
  if (!content || !/\b(?:col|row)span="/.test(html)) return content;
  const originals = htmlTables(html, decode);
  const doc = JSON.parse(content) as JSONContent;
  const tables = tablesIn(doc);
  // Matched by position, so a table that went missing would shift the rest.
  if (!originals || originals.length !== tables.length) return content;
  for (const [i, table] of tables.entries()) restore(table, originals[i]!);
  return JSON.stringify(doc);
}
