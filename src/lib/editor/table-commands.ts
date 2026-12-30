// The table commands: band-aware edits and moves, and the smart merge/split.
// The geometry they aim with is `table-handles.ts`.

import type { Component } from "svelte";
import type { Editor } from "@tiptap/core";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  PanelLeft,
  PanelTop,
  Table2,
  TableCellsMerge,
  Trash2,
} from "@lucide/svelte";
import { focusedChain, isDetached, selectElement } from "./menu-dom.js";
import {
  asTableCell,
  bandCount,
  caretCellInfo,
  cellAtLogicalColumn,
  occupiedColumnsByRow,
  type HandleSide,
} from "./table-handles.js";
import { retryable } from "./retryable.js";
import { repairTableAround } from "./table-repair.js";

/**
 * Loaded ON DEMAND, which is why the four moves are `async`: tiptap has no command for them, and a
 * static import would put tiptap into every page. `surface.dom.test.ts` checks it.
 */
const loadMoveCommands = retryable(() => import("@tiptap/pm/tables"));

// On the band it is given, else on the caret's row or column. Every command returns whether it ran;
// `false` is a band that is gone.

/**
 * The row or the column a command acts on. Only one of the two: a cell at a fixed place in it may
 * not exist, when one from another row covers it. See `focusTargetCell`.
 */
type BandFocus = { side: HandleSide; index: number; exact?: boolean };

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

/**
 * A cell of that row or column, best one that does not span it, because the command acts on the
 * whole of the cell. `exact` refuses a spanning one. See docs/details/editor-tables.md §Band focus.
 */
function focusTargetCell(tableEl: HTMLTableElement, focus: BandFocus): HTMLTableCellElement | null {
  if (focus.side === "row") {
    const cells = tableEl.rows[focus.index - 1]?.cells;
    if (!cells || cells.length === 0) return null;
    for (let i = 0; i < cells.length; i++) {
      if ((cells[i]!.rowSpan || 1) === 1) return cells[i]!;
    }
    return focus.exact ? null : cells[0]!;
  }
  return columnCell(tableEl, focus.index, focus.exact);
}

function focusCellAt(editor: Editor, focus: BandFocus, tableEl: HTMLTableElement): boolean {
  // The table is the caller's: looking one up could find another editor's.
  const cell = focusTargetCell(tableEl, focus);
  if (!cell || isDetached(cell)) return false;
  // `warn: false`: a band that was deleted under an open bubble is normal.
  return selectElement(editor, cell, false);
}

/** Run a command on the band, or on the caret when there is none. */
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
 * Move the row or column at `from` to `to`, both from 1. A destination past the edge does nothing
 * and SUCCEEDS: the band is there, it just cannot go further.
 *
 * `false` is a refusal, such as a band that is gone. Only a failed load of the commands rejects.
 * See `planBandMove`.
 */
/**
 * What {@link moveBandTo} will do: `null` for a refusal, `'noop'` for a move that ends where it
 * starts.
 */
function planBandMove(
  editor: Editor,
  side: HandleSide,
  from: number,
  to: number,
  tableEl?: HTMLTableElement | null,
): { source: number; target: number; pos: number } | "noop" | null {
  try {
    if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
    const table = tableEl ?? caretCellInfo(editor)?.tableEl ?? null;
    if (!table) return null;
    const count = bandCount(table, side);
    if (count === 0) return null;
    const source = Math.min(Math.max(Math.round(from), 1), count);
    const target = Math.min(Math.max(Math.round(to), 1), count);
    if (source === target) return "noop";
    const cell = focusTargetCell(table, { side, index: source });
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
  side: HandleSide,
  from: number,
  to: number,
  tableEl?: HTMLTableElement | null,
): Promise<boolean> {
  const plan = planBandMove(editor, side, from, to, tableEl);
  if (plan === "noop") return true;
  if (!plan) return false;
  // Not caught: `commitDrop` reports it.
  const { moveTableRow, moveTableColumn } = await loadMoveCommands();
  try {
    // The move reads the grid, so an irregular table is repaired first.
    const repair = editor.state.tr;
    repairTableAround(repair, plan.pos);
    if (repair.docChanged) editor.view.dispatch(repair);
    const pos = repair.mapping.map(plan.pos);
    const command =
      side === "row"
        ? moveTableRow({ from: plan.source - 1, to: plan.target - 1, pos })
        : moveTableColumn({ from: plan.source - 1, to: plan.target - 1, pos });
    return command(editor.state, (tr) => editor.view.dispatch(tr), editor.view);
  } catch {
    return false;
  }
}

/** One step along the axis, for the four band actions. The DRAG passes an
 * absolute destination to {@link moveBandTo}; these name the band and a delta. */
function moveBandBy(
  editor: Editor,
  side: HandleSide,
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

/** A chain command on one band. `exact` refuses a band only a spanning cell occupies. */
const edit = (
  side: HandleSide,
  label: string,
  icon: Component,
  run: (chain: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>,
  exact = false,
) => ({
  side,
  label,
  icon,
  command: (editor: Editor, index?: number, tableEl?: HTMLTableElement): boolean =>
    bandCommand(editor, index, tableEl, { side, index: index ?? 1, exact }, run),
});

/** A one-step move. It dispatches by document position, so it skips `bandCommand`. */
const move = (side: HandleSide, label: string, icon: Component, delta: 1 | -1) => ({
  side,
  label,
  icon,
  command: (editor: Editor, index?: number, tableEl?: HTMLTableElement): Promise<boolean> =>
    moveBandBy(editor, side, index, tableEl, delta),
});

/** Focuses the handle's table first, so a page with several tables deletes the right one. */
function deleteTable(editor: Editor, _index?: number, tableEl?: HTMLTableElement): boolean {
  try {
    if (tableEl && !focusCellAt(editor, { side: "row", index: 1 }, tableEl)) return false;
    return focusedChain(editor).deleteTable().run();
  } catch {
    return false;
  }
}

/**
 * Every table action: its name, its icon, its band and its command.
 *
 * **KEY ORDER IS THE MENU ORDER.** `menu-config.test.ts` pins it.
 */
export const TABLE_BAND = {
  addRowBefore: edit("row", "Insert row above", ChevronUp, (c) => c.addRowBefore()),
  addRowAfter: edit("row", "Insert row below", ChevronDown, (c) => c.addRowAfter()),
  toggleHeaderRow: edit("row", "Toggle header row", PanelTop, (c) => c.toggleHeaderRow()),
  moveRowUp: move("row", "Move row up", ArrowUp, -1),
  moveRowDown: move("row", "Move row down", ArrowDown, 1),
  deleteRow: { ...edit("row", "Delete row", Trash2, (c) => c.deleteRow(), true), danger: true },
  addColumnBefore: edit("column", "Insert column left", ChevronLeft, (c) => c.addColumnBefore()),
  addColumnAfter: edit("column", "Insert column right", ChevronRight, (c) => c.addColumnAfter()),
  toggleHeaderColumn: edit("column", "Toggle header column", PanelLeft, (c) =>
    c.toggleHeaderColumn(),
  ),
  moveColumnLeft: move("column", "Move column left", ArrowLeft, -1),
  moveColumnRight: move("column", "Move column right", ArrowRight, 1),
  deleteColumn: {
    ...edit("column", "Delete column", Trash2, (c) => c.deleteColumn(), true),
    danger: true,
  },
  // Neither belongs to a band. The merge name covers both halves, because the bubble cannot
  // tell which one applies without a layout read.
  mergeOrSplit: {
    side: null,
    label: "Merge or split cells",
    icon: TableCellsMerge,
    command: mergeOrSplit,
  },
  deleteTable: {
    side: null,
    label: "Delete table",
    icon: Table2,
    command: deleteTable,
    danger: true,
  },
} satisfies Record<string, TableAction>;

/**
 * The one action without a band that the band's bubble shows. Typed, so that a rename does not
 * compile.
 */
export const DELETE_TABLE_BAND_ID: keyof typeof TABLE_BAND = "deleteTable";

type BandCommand = (
  editor: Editor,
  index?: number,
  tableEl?: HTMLTableElement,
) => boolean | Promise<boolean>;

export type TableAction = {
  side: HandleSide | null;
  label: string;
  icon: Component;
  command: BandCommand;
  danger?: boolean;
};

/** The band an id belongs to, or `null` for a band-less or unknown one. */
export function bandSideOf(id: string): HandleSide | null {
  return (TABLE_BAND as Record<string, { side: HandleSide | null } | undefined>)[id]?.side ?? null;
}

/** The command of an action, or `undefined` for one without a band. The cast is here, once. */
export function bandCommandOf(id: string): BandCommand | undefined {
  return (TABLE_BAND as Record<string, { command: BandCommand } | undefined>)[id]?.command;
}

/**
 * The axis whose `aria-pressed` this action shows, for the two header toggles; `null` for every
 * other. From {@link TABLE_BAND}, so that it cannot name an action the menu does not have.
 */
export function headerAxisFor(id: string): HandleSide | null {
  const side = bandSideOf(id);
  return side && (id === "toggleHeaderRow" || id === "toggleHeaderColumn") ? side : null;
}

/**
 * What merge-or-split would do now: merge several selected cells, split a spanning one, or nothing.
 * The button and the command both ask here. See docs/details/editor-tables.md §Merge and split.
 */
function mergeOrSplitArm(editor: Editor): "merge" | "split" | null {
  if (!editor.isActive("table")) return null;
  const { selection } = editor.state;
  // Compared by identity only. Without these fields it answers "no merge".
  const cellSelection = selection as unknown as {
    $anchorCell?: unknown;
    $headCell?: unknown;
  };
  if ("$anchorCell" in cellSelection && cellSelection.$anchorCell !== cellSelection.$headCell)
    return "merge";
  const info = caretCellInfo(editor);
  if (!info) return null;
  // `info.cell` is the element `caretCellInfo` already resolved and
  // index-matched — no second walk of the row to find it again.
  const { colSpan, rowSpan } = info.cell;
  return colSpan > 1 || rowSpan > 1 ? "split" : null;
}

/** Whether merge-or-split can do anything here. */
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
