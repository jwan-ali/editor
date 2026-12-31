/**
 */
import { describe, expect, it, vi } from "vitest";
import { resolve } from "node:path";
import { createTableGridState, TABLE_GRID_SIZE } from "./table-grid.svelte";
import { readSource } from "../testing/read-source";

describe("table-grid state", () => {
  it("TABLE_GRID_SIZE is 10", () => expect(TABLE_GRID_SIZE).toBe(10));

  it("the grid dimension matches its CSS twin (--ed-tgrid-size in tokens.css)", () => {
    // The size lives in TS and in CSS; this keeps them equal. Resolved from the package root, since
    // Vite rewrites `import.meta.url`.
    const css = readSource(resolve(process.cwd(), "src/lib/editor/tokens.css"));
    const match = /--ed-tgrid-size:\s*(\d+)/.exec(css);
    expect(match?.[1]).toBe(String(TABLE_GRID_SIZE));
  });

  it("insertTableFromGrid is no-op without editor or hover", () => {
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    expect(() => s.insertTableFromGrid()).not.toThrow();
  });

  it("insertTableFromGrid calls insertTable and closes menu", () => {
    const close = vi.fn();
    const insertTable = vi.fn(() => ({ run: vi.fn() }));
    const editor = {
      chain: () => ({ focus: () => ({ insertTable }) }),
    } as unknown as import("@tiptap/core").Editor;
    const s = createTableGridState(
      () => editor,
      close,
      () => null,
    );
    s.hover = { rows: 3, cols: 2 };
    s.insertTableFromGrid();
    expect(close).toHaveBeenCalled();
    expect(insertTable).toHaveBeenCalledWith({ rows: 3, cols: 2, withHeaderRow: true });
  });

  it("insertTableFromGrid refuses a readonly document", () => {
    // The dispatch declares `mutating`, so `withEditor`'s readonly refusal lands
    // on the same `false` arm as a dead editor: no write, panel stays open.
    const close = vi.fn();
    const insertTable = vi.fn(() => ({ run: vi.fn() }));
    const editor = {
      isEditable: false,
      chain: () => ({ focus: () => ({ insertTable }) }),
    } as unknown as import("@tiptap/core").Editor;
    const s = createTableGridState(
      () => editor,
      close,
      () => null,
    );
    s.hover = { rows: 3, cols: 2 };
    s.insertTableFromGrid();
    expect(insertTable).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it("a stale Escape refocuses NOTHING, because the trigger getter is scoped", () => {
    // A keydown arriving after the slot changed hands must not yank focus onto the replacing panel.
    // `shell.ts` scopes it, being what knows this grid's menu id.
    let openMenu: string | null = "find"; // the grid no longer owns the slot
    let openTriggerEl: HTMLElement | null = null;
    const foreign = document.createElement("button");
    openTriggerEl = foreign;
    const scopedTrigger = () => (openMenu === "table" ? openTriggerEl : null);

    const close = vi.fn(() => {
      // `closeIfMenu('table')` refuses while the grid does not own the slot.
      if (openMenu !== "table") return;
      openMenu = null;
    });
    const s = createTableGridState(() => null, close, scopedTrigger);
    s.keys(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(close, "the scoped closer refused").toHaveBeenCalled();
    expect(openMenu, "and left the other panel alone").toBe("find");
    expect(
      document.activeElement,
      "focus must not land on the panel that replaced this one",
    ).not.toBe(foreign);

    // …and the accept direction: while the grid DOES own the slot, Escape closes
    // it and returns focus to its own trigger (audit lesson §3).
    const own = document.createElement("button");
    document.body.appendChild(own);
    openMenu = "table";
    openTriggerEl = own;
    const s2 = createTableGridState(() => null, close, scopedTrigger);
    s2.keys(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(openMenu).toBe(null);
    expect(document.activeElement).toBe(own);
    own.remove();
  });

  it("keys Escape closes and refocuses trigger", () => {
    const close = vi.fn();
    const focus = vi.fn();
    const trigger = { focus } as unknown as HTMLElement;
    const s = createTableGridState(
      () => null,
      close,
      () => trigger,
    );
    const e = new KeyboardEvent("keydown", { key: "Escape" });
    s.keys(e);
    expect(close).toHaveBeenCalled();
    expect(focus).toHaveBeenCalled();
  });

  it("keys Enter inserts table", () => {
    const close = vi.fn();
    const insertTable = vi.fn(() => ({ run: vi.fn() }));
    const editor = {
      chain: () => ({ focus: () => ({ insertTable }) }),
    } as unknown as import("@tiptap/core").Editor;
    const s = createTableGridState(
      () => editor,
      close,
      () => null,
    );
    s.hover = { rows: 2, cols: 2 };
    s.keys(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(insertTable).toHaveBeenCalled();
  });

  it("arrow keys move the hover one cell (clamped at the edges, not wrapped)", () => {
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    const container = document.createElement("div");
    for (let r = 1; r <= 10; r++)
      for (let c = 1; c <= 10; c++) {
        const b = document.createElement("button");
        b.className = "ed-tcell";
        b.dataset.row = String(r);
        b.dataset.col = String(c);
        if (r === 1 && c === 1) b.id = "cur";
        if (r === 10 && c === 10) b.id = "edge";
        container.appendChild(b);
      }
    s.gridEl = container;
    const cur = container.querySelector("#cur") as HTMLElement;
    // jsdom: closest('button') on cur returns itself
    const e = new KeyboardEvent("keydown", { key: "ArrowDown" });
    Object.defineProperty(e, "target", { value: cur });
    s.keys(e);
    expect(s.hover).toEqual({ rows: 2, cols: 1 });
    // At the far edge arrows clamp instead of wrapping to the far side.
    const edge = container.querySelector("#edge") as HTMLElement;
    const e2 = new KeyboardEvent("keydown", { key: "ArrowRight" });
    Object.defineProperty(e2, "target", { value: edge });
    s.keys(e2);
    expect(s.hover).toEqual({ rows: 10, cols: 10 });
  });

  it("defers to a FIELD in the panel, so the typed size form is usable", () => {
    // Keys from the typed form's inputs belong to them: arrows change the number and Enter submits.
    const close = vi.fn();
    const insertTable = vi.fn(() => ({ run: vi.fn() }));
    const editor = {
      chain: () => ({ focus: () => ({ insertTable }) }),
    } as unknown as import("@tiptap/core").Editor;
    const s = createTableGridState(
      () => editor,
      close,
      () => null,
    );
    s.hover = { rows: 2, cols: 2 };
    for (const key of ["ArrowDown", "Enter", "Tab"]) {
      const input = document.createElement("input");
      const e = new KeyboardEvent("keydown", { key, cancelable: true });
      Object.defineProperty(e, "target", { value: input });
      s.keys(e);
      expect(e.defaultPrevented, key).toBe(false);
      expect(insertTable, key).not.toHaveBeenCalled();
      // The grid cursor and the panel both stay where they were.
      expect(s.hover, key).toEqual({ rows: 2, cols: 2 });
      expect(close, key).not.toHaveBeenCalled();
    }
  });

  it("arrow keys from a target without cell data leave hover untouched", () => {
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    const e = new KeyboardEvent("keydown", { key: "ArrowRight" });
    Object.defineProperty(e, "target", { value: document.createElement("div") });
    expect(() => s.keys(e)).not.toThrow();
    expect(s.hover).toBeNull();
  });

  it("arrow keys with a null target do not throw (guarded closest)", () => {
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    const e = new KeyboardEvent("keydown", { key: "ArrowDown" });
    Object.defineProperty(e, "target", { value: null });
    expect(() => s.keys(e)).not.toThrow();
    expect(s.hover).toBeNull();
  });

  it("an arrow key with no cell under it is NOT consumed", () => {
    // A key that moves nothing is not consumed.
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    for (const key of ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"]) {
      const e = new KeyboardEvent("keydown", { key, cancelable: true });
      Object.defineProperty(e, "target", { value: document.createElement("div") });
      s.keys(e);
      expect(e.defaultPrevented, key).toBe(false);
    }
    expect(s.hover).toBeNull();
  });

  it("an arrow key that DOES move a cell is consumed", () => {
    // The other direction, so the assertion above is not satisfied by a
    // handler that simply never prevents anything.
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    const container = document.createElement("div");
    const b = document.createElement("button");
    b.className = "ed-tcell";
    b.dataset.row = "2";
    b.dataset.col = "2";
    container.appendChild(b);
    s.gridEl = container;
    const e = new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true });
    Object.defineProperty(e, "target", { value: b });
    s.keys(e);
    expect(e.defaultPrevented).toBe(true);
    expect(s.hover).toEqual({ rows: 3, cols: 2 });
  });

  it('a non-finite preview row does not become a [data-row="NaN"] query', () => {
    // `clampCell(NaN)` is `NaN`, and the public `tableGrid.hover` setter can put one there.
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    s.hover = { rows: Number.NaN, cols: Number.NaN };
    s.keys(new KeyboardEvent("keydown", { key: "End" }));
    expect(s.hover).toEqual({ rows: 1, cols: TABLE_GRID_SIZE });
  });

  it("Home/End follow KEYBOARD focus, not a mouse hover on another row", () => {
    // `End` reads the focused cell, not the pointer's preview row.
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    s.hover = { rows: 3, cols: 5 };
    const cell = document.createElement("button");
    cell.dataset.row = "3";
    cell.dataset.col = "5";
    s.keys(new KeyboardEvent("keydown", { key: "End" }));
    // Sanity: no target → falls back to the preview row.
    expect(s.hover).toEqual({ rows: 3, cols: TABLE_GRID_SIZE });
    // Now a pointer parks the preview on row 7 while focus stays on row 3.
    s.hover = { rows: 7, cols: 1 };
    s.keys(new KeyboardEvent("keydown", { key: "Home" }));
    expect(s.hover).toEqual({ rows: 7, cols: 1 });
    // The focused cell is the authority when the event lands on one.
    Object.defineProperty(cell, "closest", { value: () => cell });
    const keyed = new KeyboardEvent("keydown", { key: "Home" });
    Object.defineProperty(keyed, "target", { value: cell });
    s.keys(keyed);
    expect(s.hover).toEqual({ rows: 3, cols: 1 });
  });

  it("Home/End on the typed-size form do not jump focus into the grid", () => {
    // The typed form's submit button is a `button` without `data-row` and must not move the grid
    // cursor.
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    s.hover = { rows: 3, cols: 5 };
    const container = document.createElement("div");
    const cell = document.createElement("button");
    cell.className = "ed-tcell";
    cell.dataset.row = "3";
    cell.dataset.col = "5";
    const submit = document.createElement("button");
    submit.type = "submit";
    container.append(cell, submit);
    s.gridEl = container;
    const e = new KeyboardEvent("keydown", { key: "End", cancelable: true });
    Object.defineProperty(e, "target", { value: submit });
    s.keys(e);
    expect(e.defaultPrevented).toBe(false);
    expect(s.hover).toEqual({ rows: 3, cols: 5 });
  });

  it("Home/End jump to the first/last column of the current row", () => {
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    s.hover = { rows: 3, cols: 5 };
    s.keys(new KeyboardEvent("keydown", { key: "Home" }));
    expect(s.hover).toEqual({ rows: 3, cols: 1 });
    s.keys(new KeyboardEvent("keydown", { key: "End" }));
    expect(s.hover).toEqual({ rows: 3, cols: TABLE_GRID_SIZE });
  });

  it("Home without a hover anchors from 1x1", () => {
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    s.keys(new KeyboardEvent("keydown", { key: "Home" }));
    expect(s.hover).toEqual({ rows: 1, cols: 1 });
  });

  it("Tab dismisses the grid without preventing the browser default", () => {
    const close = vi.fn();
    const s = createTableGridState(
      () => null,
      close,
      () => null,
    );
    const e = new KeyboardEvent("keydown", { key: "Tab", cancelable: true });
    s.keys(e);
    expect(close).toHaveBeenCalledOnce();
    expect(e.defaultPrevented).toBe(false);
  });

  it("destroy releases the preview and the bound element", () => {
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    s.hover = { rows: 3, cols: 4 };
    s.gridEl = document.createElement("div");
    s.destroy();
    expect(s.hover).toBeNull();
    expect(s.gridEl).toBeNull();
  });
});

/**
 * One keypress writes the cursor twice (`focusCell`, then the cell's `onfocus`). `$state.raw`
 * compares by identity, so an equal second write would re-evaluate all 100 cells.
 */
describe("tableHover writes once per cursor move", () => {
  function makeState() {
    const grid = document.createElement("div");
    document.body.append(grid);
    const state = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    return { grid, state };
  }

  it("a repeated cursor at the same cell does not replace the object", () => {
    const t = makeState();
    try {
      t.state.setHover(3, 4);
      const first = t.state.hover;
      expect(first).toEqual({ rows: 3, cols: 4 });
      // The second write is what the cell's `onfocus` performs on the way
      // out of `focusCell`; identity proves it changed nothing.
      t.state.setHover(3, 4);
      expect(t.state.hover, "no replacement → no invalidation").toBe(first);
      // A genuine move still replaces.
      t.state.setHover(3, 5);
      expect(t.state.hover).not.toBe(first);
    } finally {
      t.grid.remove();
    }
  });

  it("the clear path still writes, so a reset is not swallowed by the compare", () => {
    // The non-vacuity half: a compare that also skipped the reset would
    // strand the hover highlight.
    const t = makeState();
    try {
      t.state.setHover(2, 2);
      expect(t.state.hover).not.toBe(null);
      t.state.clearHover();
      expect(t.state.hover).toBe(null);
    } finally {
      t.grid.remove();
    }
  });

  it("a fractional cursor is truncated, so the grid keeps a tab stop", () => {
    // A non-integer cursor matches no cell, which makes the grid unreachable.
    const t = makeState();
    try {
      t.state.setHover(3.7, 2.4);
      expect(t.state.hover).toEqual({ rows: 3, cols: 2 });
    } finally {
      t.grid.remove();
    }
  });
});

describe("table-grid refuses every entry point after destroy()", () => {
  /**
   * `chain` is a function, as `focusedChain` needs: a plain object would throw inside the caught
   * call, and the test would pass with or without the latch.
   */
  function makeLiveState() {
    const run = vi.fn(() => true);
    const insertTable = vi.fn(() => ({ run }));
    const chainable = {
      focus: vi.fn(() => chainable),
      insertTable,
      run,
    };
    const chain = vi.fn(() => chainable);
    const editor = {
      chain,
      isDestroyed: false,
      isFocused: true,
      isEditable: true,
      state: { selection: { from: 1, to: 1, empty: true } },
    };
    const state = createTableGridState(
      () => editor as never,
      vi.fn(),
      () => null,
    );
    return { state, run, insertTable, chainable };
  }

  it("does not insert a table into a torn-down editor", () => {
    // `insertTableFromGrid` mutates the document, so a keydown after teardown must not reach it.
    const { state, run } = makeLiveState();
    state.destroy();
    state.insertTableFromGrid({ rows: 3, cols: 4 });
    expect(run, "no editor mutation after teardown").not.toHaveBeenCalled();
  });

  it("a `bind:this` write after destroy() does not re-adopt the element", () => {
    // The `gridEl` setter is latched: Svelte's unmount write lands after `destroy()` has nulled the
    // field.
    const { state } = makeLiveState();
    const grid = document.createElement("div");
    state.gridEl = grid;
    expect(state.gridEl).toBe(grid);

    state.destroy();
    const unmountWrite = document.createElement("div");
    state.gridEl = unmountWrite;
    expect(state.gridEl, "the bound element stays released after teardown").toBeNull();

    // Non-vacuity in the other direction: the setter is not simply inert, it
    // refuses only AFTER teardown.
    const live = makeLiveState().state;
    live.gridEl = unmountWrite;
    expect(live.gridEl).toBe(unmountWrite);
    live.destroy();
  });

  it("a keydown after destroy() moves no cursor and inserts nothing", () => {
    const { state, run, insertTable } = makeLiveState();
    const grid = document.createElement("div");
    const cell = document.createElement("button");
    cell.dataset.row = "2";
    cell.dataset.col = "2";
    grid.append(cell);
    document.body.append(grid);
    try {
      state.destroy();
      const ev = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true });
      cell.dispatchEvent(ev);
      expect(state.hover, "no preview written").toBe(null);
      expect(ev.defaultPrevented, "the key is not consumed either").toBe(false);
      expect(insertTable).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();

      // Enter on a non-button target takes the other insert arm; it has to
      // be equally inert.
      const bare = new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
      grid.dispatchEvent(bare);
      expect(bare.defaultPrevented).toBe(false);
      expect(run).not.toHaveBeenCalled();
    } finally {
      grid.remove();
    }
  });

  it("destroy() releases the preview and the bound element BEFORE latching", () => {
    // The latch is closed last, or `clearHover` would refuse to release the preview.
    const grid = document.createElement("div");
    document.body.append(grid);
    const state = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    try {
      state.setHover(5, 6);
      expect(state.hover).not.toBe(null);
      state.gridEl = document.createElement("div");
      state.destroy();
      expect(state.hover, "preview released").toBe(null);
      expect(state.gridEl, "element released").toBe(null);
    } finally {
      grid.remove();
    }
  });
});

/** The grid cursor's writers use `setHover`'s compare and the latch, and its consumers clamp. */
describe("the table-grid cursor", () => {
  function harness() {
    const close = vi.fn();
    // Typed as a one-argument spy so `mock.calls[0][0]` is the insert shape
    // rather than a zero-length tuple.
    const insertTable = vi.fn((_args: unknown) => ({ run: vi.fn(() => true) }));
    const editor = {
      chain: () => ({ focus: () => ({ insertTable }) }),
    } as unknown as import("@tiptap/core").Editor;
    const s = createTableGridState(
      () => editor,
      close,
      () => null,
    );
    return { s, insertTable, close };
  }

  it("destroy() releases the preview through clearHover, while the store is live", () => {
    // The same order, on behaviour.
    const { s } = harness();
    s.setHover(3, 4);
    expect(s.hover).toEqual({ rows: 3, cols: 4 });
    s.destroy();
    expect(s.hover, "the preview was released").toBeNull();
  });

  it("an equal-valued write through the public setter is a no-op, like setHover", () => {
    // The setter skips an equal value, observed as object identity.
    const { s } = harness();
    s.setHover(3, 4);
    const before = s.hover;
    // A fresh literal with the same rows and cols — exactly what a caller
    // writing `state.hover = { rows: t.rowIndex, cols: t.colIndex }`
    // produces on every pointer move.
    s.hover = { rows: 3, cols: 4 };
    expect(s.hover, "the signal was invalidated for an equal value").toBe(before);

    // A genuinely different value still lands, and `null` still clears.
    s.hover = { rows: 3, cols: 5 };
    expect(s.hover).toEqual({ rows: 3, cols: 5 });
    s.hover = null;
    expect(s.hover).toBeNull();
  });

  it("insertTableFromGrid clamps a non-finite cursor before ProseMirror sees it", () => {
    // The arm without a focused cell clamps too.
    const { s, insertTable } = harness();
    s.hover = { rows: Number.NaN, cols: Number.NaN };
    s.insertTableFromGrid();
    expect(insertTable).toHaveBeenCalled();
    expect(insertTable.mock.calls[0]![0], "clamped to the 1×1 default").toEqual({
      rows: 1,
      cols: 1,
      withHeaderRow: true,
    });
  });

  it("an in-range cursor is passed through unchanged", () => {
    // Non-vacuity for the clamp.
    const { s, insertTable } = harness();
    s.insertTableFromGrid({ rows: 7, cols: 3 });
    expect(insertTable.mock.calls[0]![0]).toEqual({
      rows: 7,
      cols: 3,
      withHeaderRow: true,
    });
  });

  it("an out-of-range cursor is clamped to the grid, not passed through", () => {
    const { s, insertTable } = harness();
    s.insertTableFromGrid({ rows: 99, cols: -4 });
    expect(insertTable.mock.calls[0]![0]).toMatchObject({ rows: TABLE_GRID_SIZE, cols: 1 });
  });
});
