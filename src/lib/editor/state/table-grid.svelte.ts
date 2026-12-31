// The grid that picks a new table's size: which cell the pointer or the focus is on, and its keys.

import type { Editor } from "@tiptap/core";
import { withEditor } from "../actions";
import { focusedChain } from "../selection-commands";
import { liveEditor } from "../panel-focus";
import { handleEscape, isRovingNavKey } from "../roving";
import { createLatch, reportDegradation } from "./defer";

export const TABLE_GRID_SIZE = 10;
export const TABLE_GRID_CELLS = Array.from({ length: TABLE_GRID_SIZE }, (_, i) => i);

const GRID_STEP: Record<string, readonly [number, number]> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
};

/** The typed size form inside the panel. */
const INPUT_TAG = /^(INPUT|TEXTAREA|SELECT)$/;

/** A whole number from 1 to the grid's size; 1 for anything that is no number. It never wraps:
 * jumping from edge to edge reads as a bug in a grid. */
export function clampCell(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.max(1, Math.min(TABLE_GRID_SIZE, Math.trunc(v)));
}

export function gridCellSelector(rows: number, cols: number): string {
  return `[data-row="${rows}"][data-col="${cols}"]`;
}

export function createTableGridState(
  getEditor: () => Editor | null,
  /** Closes the grid's panel, and no other that has taken its place: a key can still arrive in the
   * frame after a switch. */
  closeMenu: () => void,
  /** The grid's own trigger, or `null` once another panel is open. */
  getOpenTriggerEl: () => HTMLElement | null,
) {
  const latch = createLatch();
  let gridEl = $state<HTMLDivElement | null>(null);
  /** Replaced whole, and only by a different cell: every one of the 100 cells reads it. */
  let hover = $state.raw<{ rows: number; cols: number } | null>(null);

  function setHover(rows: number, cols: number) {
    const next = { rows: clampCell(rows), cols: clampCell(cols) };
    if (hover?.rows !== next.rows || hover.cols !== next.cols) hover = next;
  }

  function clearHover() {
    hover = null;
  }

  /** Inserts a table of the size of `cell`, or of the highlighted one, and closes the panel.
   * Answers whether the document changed. */
  function insertTableFromGrid(cell: { rows: number; cols: number } | null = null): boolean {
    const size = cell ?? hover;
    clearHover();
    const editor = liveEditor(getEditor());
    if (!editor) {
      reportDegradation("table insert failed — no live editor.");
      return false;
    }
    if (!size) return false;
    const rows = clampCell(size.rows);
    const cols = clampCell(size.cols);
    const inserted = withEditor(
      editor,
      (live) => focusedChain(live).insertTable({ rows, cols, withHeaderRow: true }).run(),
      { mutating: true },
    );
    if (!inserted) return false;
    closeMenu();
    return true;
  }

  function keys(e: KeyboardEvent) {
    if (handleEscape(e, closeMenu, getOpenTriggerEl())) return;
    const target = e.target as HTMLElement | null;
    // A field keeps its keys: the arrows move its caret and Enter submits its form.
    if (INPUT_TAG.test(target?.tagName ?? "")) return;
    const button = target?.closest?.("button");
    const cell = target?.closest?.<HTMLElement>("button.ed-tcell");
    if (e.key === "Tab") {
      // From a cell it goes on to the size form.
      if (!cell) closeMenu();
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      // On a button the browser clicks it, and this would insert a second table.
      if (button) return;
      e.preventDefault();
      insertTableFromGrid();
      return;
    }
    if (!isRovingNavKey(e)) return;
    const row = Number(cell?.dataset.row);
    const col = Number(cell?.dataset.col);
    const step = GRID_STEP[e.key];
    let next: [number, number];
    if (step) {
      // Without a cell to move from, the key is not the grid's.
      if (!Number.isFinite(row) || !Number.isFinite(col)) return;
      next = [clampCell(row + step[0]), clampCell(col + step[1])];
    } else {
      // Home and End stay in the focused row; the pointer's row only counts when nothing has focus.
      if (!cell && button) return;
      const from = Number.isFinite(row) ? row : (hover?.rows ?? 1);
      next = [clampCell(from), e.key === "Home" ? 1 : TABLE_GRID_SIZE];
    }
    e.preventDefault();
    setHover(...next);
    gridEl?.querySelector<HTMLButtonElement>(gridCellSelector(...next))?.focus();
  }

  return {
    get gridEl() {
      return gridEl;
    },
    set gridEl(v: HTMLDivElement | null) {
      if (!latch.guard()) return;
      gridEl = v;
    },
    get hover() {
      return hover;
    },
    set hover(v: { rows: number; cols: number } | null) {
      if (!latch.guard()) return;
      if (v) setHover(v.rows, v.cols);
      else clearHover();
    },
    setHover: latch.whileOpen(setHover),
    clearHover: latch.whileOpen(clearHover),
    insertTableFromGrid: latch.whileOpen(insertTableFromGrid, false),
    keys: latch.whileOpen(keys),
    destroy() {
      clearHover();
      gridEl = null;
      latch.close();
    },
  };
}

export type TableGridState = ReturnType<typeof createTableGridState>;
