// The table commands: band-aware edits and moves, and the smart merge/split.
// The geometry they aim with is `table-handles.ts`.

import type { Editor } from "@tiptap/core";
import { focusedChain, isDetached, selectElement } from "./menu-dom.js";
import {
  asTableCell,
  bandCount,
  caretCellInfo,
  cellAtLogicalColumn,
  occupiedColumnsByRow,
  type HandleSide,
} from "./table-handles.js";
import { repairTableAround } from "./table-repair.js";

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
 * An addressable cell for `focus`: one of the row's OWN cells (or the column's),
 * preferring one that does not span the axis, because `prosemirror-tables` acts
 * on the selected cell's whole rectangle. `exact` refuses a spanning cell; a row
 * with no cell of its own has none to give. See docs/details/editor-tables.md
 * §Band focus.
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
 * worth a diagnostic and a host `onEditorError` report. See `planBandMove`.
 */
/** The geometry half of {@link moveBandTo}: `null` for every refusal, `'noop'`
 * for a clamped destination on the source, else the 1-based pair and the
 * pre-move position. Split out so the CHUNK LOAD can sit outside the guard. */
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
  // The chunk load is OUTSIDE the guard: it is the one failure a caller can NAME,
  // so it REJECTS and `commitDrop`'s catch reports it, while every geometry
  // answer stays the documented `false`. A blanket `try` here made that catch
  // unreachable and left a failed reorder with no diagnostic.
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
const editBand =
  (
    side: HandleSide,
    run: (chain: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>,
    exact = false,
  ) =>
  (editor: Editor, index?: number, tableEl?: HTMLTableElement): boolean =>
    bandCommand(editor, index, tableEl, { side, index: index ?? 1, exact }, run);

/** A one-step move. It dispatches by document position, so it skips `bandCommand`. */
const moveBand =
  (side: HandleSide, delta: 1 | -1) =>
  (editor: Editor, index?: number, tableEl?: HTMLTableElement): Promise<boolean> =>
    moveBandBy(editor, side, index, tableEl, delta);

export const tableHandleCommands = {
  toggleHeaderRow: editBand("row", (c) => c.toggleHeaderRow()),
  toggleHeaderColumn: editBand("column", (c) => c.toggleHeaderColumn()),
  addRowBefore: editBand("row", (c) => c.addRowBefore()),
  addRowAfter: editBand("row", (c) => c.addRowAfter()),
  addColumnBefore: editBand("column", (c) => c.addColumnBefore()),
  addColumnAfter: editBand("column", (c) => c.addColumnAfter()),
  deleteRow: editBand("row", (c) => c.deleteRow(), true),
  deleteColumn: editBand("column", (c) => c.deleteColumn(), true),
  moveRowUp: moveBand("row", -1),
  moveRowDown: moveBand("row", 1),
  moveColumnLeft: moveBand("column", -1),
  moveColumnRight: moveBand("column", 1),
  deleteTable: (editor: Editor, _index?: number, tableEl?: HTMLTableElement): boolean => {
    // Band-aware: focus the handle's table first so a multi-table page
    // deletes the handle's table, not the caret's. `focusCellAt` already
    // handles the empty-table case (it resolves the row's own first cell
    // and answers `null` for a missing row), so a separate probe here would
    // only feed a comment-only `if`.
    try {
      if (tableEl && !focusCellAt(editor, { side: "row", index: 1 }, tableEl)) return false;
      return focusedChain(editor).deleteTable().run();
    } catch {
      return false;
    }
  },
};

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
} as const satisfies Record<string, { side: HandleSide | null; command: BandCommand }>;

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
export function bandSideOf(id: string): HandleSide | null {
  return (TABLE_BAND as Record<string, { side: HandleSide | null } | undefined>)[id]?.side ?? null;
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
export function headerAxisFor(id: string): HandleSide | null {
  const side = bandSideOf(id);
  return side && (id === "toggleHeaderRow" || id === "toggleHeaderColumn") ? side : null;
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
