// Makes a table a rectangle without moving a cell: overlapping spans, short rows, row spans past
// the end. prosemirror-tables' own repair counts an overlap twice and pads the start of a row.
// See docs/details/editor-tables.md §Irregular tables.

import type { AnyExtension, Command, RawCommands } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import type { EditorState, Plugin, Transaction } from "@tiptap/pm/state";

/** Handed in, so that this file imports no `@tiptap` value. */
type ProseMirrorState = { EditorState: typeof EditorState; Plugin: typeof Plugin };

/** A row's cells to narrow, by index, and the cells to append to it. */
type RowFix = { spans: Map<number, Record<string, unknown>>; added: Node[] };

/** One entry per row, or `null` for a table that is already a rectangle. */
function rowFixes(table: Node): RowFix[] | null {
  const taken: boolean[][] = Array.from({ length: table.childCount }, () => []);
  const fixes: RowFix[] = [];
  table.forEach((row, _offset, r) => {
    const spans: RowFix["spans"] = new Map();
    let col = 0;
    row.forEach((cell, _at, index) => {
      const { colspan, rowspan, colwidth } = cell.attrs;
      while (taken[r]![col]) col++;
      let across = 1;
      while (across < colspan && !taken[r]![col + across]) across++;
      const down = Math.min(rowspan, table.childCount - r);
      for (let y = r; y < r + down; y++)
        for (let x = col; x < col + across; x++) taken[y]![x] = true;
      if (across !== colspan || down !== rowspan) {
        const widths = (colwidth as number[] | null)?.slice(0, across);
        spans.set(index, {
          ...cell.attrs,
          colspan: across,
          rowspan: down,
          colwidth: widths?.some((width) => width > 0) ? widths : null,
        });
      }
      col += across;
    });
    fixes.push({ spans, added: [] });
  });
  const width = Math.max(0, ...taken.map((row) => row.length));
  fixes.forEach(({ added }, r) => {
    const type = table.child(r).lastChild?.type ?? table.type.schema.nodes.tableCell!;
    let missing = width - taken[r]!.filter(Boolean).length;
    while (missing-- > 0) added.push(type.createAndFill()!);
  });
  return fixes.some(({ spans, added }) => spans.size || added.length) ? fixes : null;
}

/** `table` itself when there is nothing to repair. */
export function regularTable(table: Node): Node {
  const fixes = rowFixes(table);
  if (!fixes) return table;
  let rows = table.content;
  fixes.forEach(({ spans, added }, r) => {
    const row = table.child(r);
    let cells = row.content;
    for (const [index, attrs] of spans) {
      const cell = row.child(index);
      cells = cells.replaceChild(index, cell.type.create(attrs, cell.content, cell.marks));
    }
    for (const cell of added) cells = cells.addToEnd(cell);
    rows = rows.replaceChild(r, row.copy(cells));
  });
  return table.copy(rows);
}

/** The same repair as steps, so the selection stays in its cell. */
function repairAt(tr: Transaction, tablePos: number): void {
  const table = tr.doc.nodeAt(tablePos)!;
  const fixes = rowFixes(table);
  if (!fixes) return;
  const rows: { row: Node; start: number }[] = [];
  table.forEach((row, offset) => rows.push({ row, start: tablePos + 1 + offset }));
  // Last row first: what a row gains moves only what follows it.
  for (let r = rows.length - 1; r >= 0; r--) {
    const { row, start } = rows[r]!;
    const { spans, added } = fixes[r]!;
    if (added.length) tr.insert(start + row.nodeSize - 1, added);
    row.forEach((_cell, offset, index) => {
      const attrs = spans.get(index);
      if (attrs) tr.setNodeMarkup(start + 1 + offset, null, attrs);
    });
  }
}

/** Repairs the innermost table around `pos`, if there is one. */
export function repairTableAround(tr: Transaction, pos: number): void {
  const $pos = tr.doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).type.spec.tableRole === "table") return repairAt(tr, $pos.before(depth));
  }
}

/** prosemirror-tables' `changedDescendants`, so that no table reaches its repair before this one. */
function changed(old: Node, cur: Node, offset: number, found: (n: Node, pos: number) => void) {
  outer: for (let i = 0, j = 0; i < cur.childCount; i++) {
    const child = cur.child(i);
    for (let scan = j; scan < Math.min(old.childCount, i + 3); scan++) {
      if (old.child(scan) !== child) continue;
      j = scan + 1;
      offset += child.nodeSize;
      continue outer;
    }
    found(child, offset);
    if (j < old.childCount && old.child(j).sameMarkup(child))
      changed(old.child(j), child, offset + 1, found);
    else child.nodesBetween(0, child.content.size, found, offset + 1);
    offset += child.nodeSize;
  }
}

/** The table commands that read the grid, and throw on some irregular ones. */
const GRID_COMMANDS = [
  "addColumnBefore",
  "addColumnAfter",
  "deleteColumn",
  "addRowBefore",
  "addRowAfter",
  "deleteRow",
  "mergeCells",
  "splitCell",
  "mergeOrSplit",
  "toggleHeaderColumn",
  "toggleHeaderRow",
  "toggleHeaderCell",
  "setCellAttribute",
] as const;

function repairingFirst(command: (...args: unknown[]) => Command, states: typeof EditorState) {
  return (...args: unknown[]): Command =>
    (props) => {
      const run = command(...args);
      if (!props.dispatch) return run(props);
      // A command that declines changes nothing.
      if (!run({ ...props, dispatch: undefined })) return false;
      const steps = props.tr.steps.length;
      repairTableAround(props.tr, props.tr.selection.from);
      if (props.tr.steps.length === steps) return run(props);
      // prosemirror-tables maps positions through every step of its transaction, so the command
      // gets a fresh one, and its steps are added to this one.
      let result: Transaction | undefined;
      const state = states.create({ doc: props.tr.doc, selection: props.tr.selection });
      const done = run({
        ...props,
        state,
        dispatch: (tr: unknown) => (result = tr as Transaction),
      });
      if (!result) return done;
      for (const step of result.steps) props.tr.step(step);
      props.tr.setSelection(result.selection.getBookmark().resolve(props.tr.doc));
      return done;
    };
}

/**
 * The Table extension with the repair ahead of prosemirror-tables: on edit, on paste into a table
 * and before a command. A load is not an edit; `edDocumentLock` refuses what is appended to one.
 */
export function withTableRepair(table: AnyExtension, pm: ProseMirrorState): AnyExtension {
  return table.extend({
    addCommands() {
      const commands = { ...(this.parent?.() as Record<string, unknown>) };
      for (const name of GRID_COMMANDS)
        commands[name] = repairingFirst(
          commands[name] as (...args: unknown[]) => Command,
          pm.EditorState,
        );
      return commands as Partial<RawCommands>;
    },
    addProseMirrorPlugins() {
      const repair = new pm.Plugin({
        appendTransaction: (transactions, oldState, state) => {
          if (!transactions.some((transaction) => transaction.docChanged)) return null;
          const tables: number[] = [];
          changed(oldState.doc, state.doc, 0, (node, pos) => {
            if (node.type.spec.tableRole === "table") tables.push(pos);
          });
          const tr = state.tr;
          // Last first, so the earlier positions still hold.
          for (const pos of tables.reverse()) repairAt(tr, pos);
          return tr.docChanged ? tr : null;
        },
        props: {
          // Pasting cells reads the grid before anything is appended.
          handlePaste: (view) => {
            const tr = view.state.tr;
            repairTableAround(tr, view.state.selection.from);
            if (tr.docChanged) view.dispatch(tr);
            return false;
          },
        },
      });
      // Ahead of `tableEditing`, which the parent adds.
      return [repair, ...(this.parent?.() ?? [])];
    },
  });
}
