/**
 */
import { describe, expect, it, vi } from "vitest";
import { resolve } from "node:path";
import { createTableGridState, TABLE_GRID_SIZE } from "./table-grid.svelte";
import { readSource } from "../testing/read-source";

describe("table-grid state", () => {
  it("TABLE_GRID_SIZE is 10", () => expect(TABLE_GRID_SIZE).toBe(10));

  it("the grid dimension matches its CSS twin (--ed-tgrid-size in tokens.css)", () => {
    // Two homes by necessity (the cell loop builds from the constant, the
    // `repeat()` needs a CSS length) — this test is the sync pin, the same
    // shape placement.dom.test.ts uses for `--ed-viewport-margin`. Resolved from
    // the package root (Vite rewrites `import.meta.url` under the test
    // transform, so a relative read is unreliable).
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
    s.tableHover = { rows: 3, cols: 2 };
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
    s.tableHover = { rows: 3, cols: 2 };
    s.insertTableFromGrid();
    expect(insertTable).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it("a stale Escape refocuses NOTHING, because the trigger getter is scoped", () => {
    // The defect: `handleEscape` closes and then focuses the trigger it is given,
    // unconditionally, while `getOpenTriggerEl` answered for the CURRENT slot. A
    // keydown landing in the frame after the slot changed hands therefore closed
    // nothing and then yanked focus onto the panel that had REPLACED this grid.
    //
    // The scoping lives at the WIRING site (`shell.svelte.ts`), which is the only
    // place that knows which menu id this grid is — the same reason `panelKeys`
    // captures its owner inside `panel.svelte.ts`.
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
    s.tableGridKeys(new KeyboardEvent("keydown", { key: "Escape" }));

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
    s2.tableGridKeys(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(openMenu).toBe(null);
    expect(document.activeElement).toBe(own);
    own.remove();
  });

  it("tableGridKeys Escape closes and refocuses trigger", () => {
    const close = vi.fn();
    const focus = vi.fn();
    const trigger = { focus } as unknown as HTMLElement;
    const s = createTableGridState(
      () => null,
      close,
      () => trigger,
    );
    const e = new KeyboardEvent("keydown", { key: "Escape" });
    s.tableGridKeys(e);
    expect(close).toHaveBeenCalled();
    expect(focus).toHaveBeenCalled();
  });

  it("tableGridKeys Enter inserts table", () => {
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
    s.tableHover = { rows: 2, cols: 2 };
    s.tableGridKeys(new KeyboardEvent("keydown", { key: "Enter" }));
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
    s.tableGridEl = container;
    const cur = container.querySelector("#cur") as HTMLElement;
    // jsdom: closest('button') on cur returns itself
    const e = new KeyboardEvent("keydown", { key: "ArrowDown" });
    Object.defineProperty(e, "target", { value: cur });
    s.tableGridKeys(e);
    expect(s.tableHover).toEqual({ rows: 2, cols: 1 });
    // At the far edge arrows clamp instead of wrapping to the far side.
    const edge = container.querySelector("#edge") as HTMLElement;
    const e2 = new KeyboardEvent("keydown", { key: "ArrowRight" });
    Object.defineProperty(e2, "target", { value: edge });
    s.tableGridKeys(e2);
    expect(s.tableHover).toEqual({ rows: 10, cols: 10 });
  });

  it("defers to a FIELD in the panel, so the typed size form is usable", () => {
    // `isNavKey` would otherwise steal ArrowUp/Down from a number input —
    // moving the grid cursor instead of the field's value — and Enter would
    // insert a table instead of submitting the form.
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
    s.tableHover = { rows: 2, cols: 2 };
    for (const key of ["ArrowDown", "Enter", "Tab"]) {
      const input = document.createElement("input");
      const e = new KeyboardEvent("keydown", { key, cancelable: true });
      Object.defineProperty(e, "target", { value: input });
      s.tableGridKeys(e);
      expect(e.defaultPrevented, key).toBe(false);
      expect(insertTable, key).not.toHaveBeenCalled();
      // The grid cursor and the panel both stay where they were.
      expect(s.tableHover, key).toEqual({ rows: 2, cols: 2 });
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
    expect(() => s.tableGridKeys(e)).not.toThrow();
    expect(s.tableHover).toBeNull();
  });

  it("arrow keys with a null target do not throw (guarded closest)", () => {
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    const e = new KeyboardEvent("keydown", { key: "ArrowDown" });
    Object.defineProperty(e, "target", { value: null });
    expect(() => s.tableGridKeys(e)).not.toThrow();
    expect(s.tableHover).toBeNull();
  });

  it("an arrow key with no cell under it is NOT consumed", () => {
    // A handler that consumes a key it did not act on takes it from the browser
    // and from every other listener for nothing. A `preventDefault()` above the
    // `if (!cell)` guard swallows a keydown landing between cells (a displaced
    // panel's unmount, a press on the panel's own chrome) having moved nothing.
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    for (const key of ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"]) {
      const e = new KeyboardEvent("keydown", { key, cancelable: true });
      Object.defineProperty(e, "target", { value: document.createElement("div") });
      s.tableGridKeys(e);
      expect(e.defaultPrevented, key).toBe(false);
    }
    expect(s.tableHover).toBeNull();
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
    s.tableGridEl = container;
    const e = new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true });
    Object.defineProperty(e, "target", { value: b });
    s.tableGridKeys(e);
    expect(e.defaultPrevented).toBe(true);
    expect(s.tableHover).toEqual({ rows: 3, cols: 2 });
  });

  it('a non-finite preview row does not become a [data-row="NaN"] query', () => {
    // `clampCell(NaN)` is `NaN` — `Math.min(10, NaN)` is `NaN` and the `Math.max`
    // does not rescue it — so `Home`/`End` built a selector no cell matches and
    // moved focus nowhere. Reachable through the public `tableHover` setter, the
    // one path that can hand `clampCell` a non-number.
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    s.tableHover = { rows: Number.NaN, cols: Number.NaN };
    s.tableGridKeys(new KeyboardEvent("keydown", { key: "End" }));
    expect(s.tableHover).toEqual({ rows: 1, cols: TABLE_GRID_SIZE });
  });

  it("Home/End follow KEYBOARD focus, not a mouse hover on another row", () => {
    // `tableHover` is a preview written by `onmouseenter` with no focus
    // involved. Reading it here meant a pointer resting on row 7 while the
    // keyboard sat on row 3 sent `End` to row 7 — a row the keyboard user
    // never navigated to, and (via the template's `tabindex`) a migrated
    // tab stop.
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    s.tableHover = { rows: 3, cols: 5 };
    const cell = document.createElement("button");
    cell.dataset.row = "3";
    cell.dataset.col = "5";
    s.tableGridKeys(new KeyboardEvent("keydown", { key: "End" }));
    // Sanity: no target → falls back to the preview row.
    expect(s.tableHover).toEqual({ rows: 3, cols: TABLE_GRID_SIZE });
    // Now a pointer parks the preview on row 7 while focus stays on row 3.
    s.tableHover = { rows: 7, cols: 1 };
    s.tableGridKeys(new KeyboardEvent("keydown", { key: "Home" }));
    expect(s.tableHover).toEqual({ rows: 7, cols: 1 });
    // The focused cell is the authority when the event lands on one.
    Object.defineProperty(cell, "closest", { value: () => cell });
    const keyed = new KeyboardEvent("keydown", { key: "Home" });
    Object.defineProperty(keyed, "target", { value: cell });
    s.tableGridKeys(keyed);
    expect(s.tableHover).toEqual({ rows: 3, cols: 1 });
  });

  it("Home/End on the typed-size form do not jump focus into the grid", () => {
    // The panel's typed form lives inside the same surface, so its submit
    // button is a `button` with no `data-row`. Reading `closest('button')`
    // treated that as "no cursor yet" and fell through to the hover row:
    // `preventDefault()` plus a `focusCell()` that yanked the user out of
    // the field they were in.
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    s.tableHover = { rows: 3, cols: 5 };
    const container = document.createElement("div");
    const cell = document.createElement("button");
    cell.className = "ed-tcell";
    cell.dataset.row = "3";
    cell.dataset.col = "5";
    const submit = document.createElement("button");
    submit.type = "submit";
    container.append(cell, submit);
    s.tableGridEl = container;
    const e = new KeyboardEvent("keydown", { key: "End", cancelable: true });
    Object.defineProperty(e, "target", { value: submit });
    s.tableGridKeys(e);
    expect(e.defaultPrevented).toBe(false);
    expect(s.tableHover).toEqual({ rows: 3, cols: 5 });
  });

  it("Home/End jump to the first/last column of the current row", () => {
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    s.tableHover = { rows: 3, cols: 5 };
    s.tableGridKeys(new KeyboardEvent("keydown", { key: "Home" }));
    expect(s.tableHover).toEqual({ rows: 3, cols: 1 });
    s.tableGridKeys(new KeyboardEvent("keydown", { key: "End" }));
    expect(s.tableHover).toEqual({ rows: 3, cols: TABLE_GRID_SIZE });
  });

  it("Home without a hover anchors from 1x1", () => {
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    s.tableGridKeys(new KeyboardEvent("keydown", { key: "Home" }));
    expect(s.tableHover).toEqual({ rows: 1, cols: 1 });
  });

  it("Tab dismisses the grid without preventing the browser default", () => {
    const close = vi.fn();
    const s = createTableGridState(
      () => null,
      close,
      () => null,
    );
    const e = new KeyboardEvent("keydown", { key: "Tab", cancelable: true });
    s.tableGridKeys(e);
    expect(close).toHaveBeenCalledOnce();
    expect(e.defaultPrevented).toBe(false);
  });

  it("destroy releases the preview and the bound element", () => {
    // Hand-writing `tableGrid.tableHover = null` in the shell's `destroy()` gives
    // this state no disposer of its own — so a timer here has nowhere to be
    // released, and nothing says so until it leaks at runtime.
    const s = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    s.tableHover = { rows: 3, cols: 4 };
    s.tableGridEl = document.createElement("div");
    s.destroy();
    expect(s.tableHover).toBeNull();
    expect(s.tableGridEl).toBeNull();
  });
});

/**
 * `tableHover` is written once per keypress by the store AND once more by the
 * cell's own `onfocus`, because `focusCell` focuses the cell synchronously and
 * jsdom (like a browser) fires `focus` for it. Two writes of two DIFFERENT
 * object literals with the same values — and `tableHover` is `$state.raw`, whose
 * `equals` is `===`, so each write invalidates the signal and re-evaluates
 * `highlighted` / `isActive` / `tabindex` for all 100 cells.
 *
 * The fix is a single writer that skips an equal value, so the second call is
 * a no-op. Observable as object IDENTITY, which is what the signal compares.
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
      const first = t.state.tableHover;
      expect(first).toEqual({ rows: 3, cols: 4 });
      // The second write is what the cell's `onfocus` performs on the way
      // out of `focusCell`; identity proves it changed nothing.
      t.state.setHover(3, 4);
      expect(t.state.tableHover, "no replacement → no invalidation").toBe(first);
      // A genuine move still replaces.
      t.state.setHover(3, 5);
      expect(t.state.tableHover).not.toBe(first);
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
      expect(t.state.tableHover).not.toBe(null);
      t.state.clearHover();
      expect(t.state.tableHover).toBe(null);
    } finally {
      t.grid.remove();
    }
  });

  it("a fractional cursor is truncated, so the grid keeps a tab stop", () => {
    // A non-integer cursor fails every cell's `tabindex === activeCellIndex`
    // compare, i.e. the grid becomes unreachable from the keyboard. The
    // setter is on the `internals` seam, so this is reachable.
    const t = makeState();
    try {
      t.state.setHover(3.7, 2.4);
      expect(t.state.tableHover).toEqual({ rows: 3, cols: 2 });
    } finally {
      t.grid.remove();
    }
  });
});

describe("table-grid refuses every entry point after destroy()", () => {
  /**
   * A state whose `getEditor` returns a live editor whose `insertTable` is
   * observable, so the mutation this fence exists for is countable.
   *
   * The double has to satisfy `focusedChain` (`menu-dom.ts`), which is
   * `editor.chain().focus(undefined, {...})` — so `chain` is a FUNCTION whose
   * result is chainable. Modelling it as a plain `chain: { insertTable }` object
   * throws inside `insertTableFromGrid`, the call site catches it, and the test
   * passes with or without the latch.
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
    // THE behaviour the latch was added for. `insertTableFromGrid` is the
    // only editor-MUTATING call in the state layer, so a keydown landing in
    // the frame after teardown wrote a real table into the document — no
    // throw, no warning, just a table that appeared after the editor went
    // away. Reachable rather than theoretical: the cells are buttons and the
    // panel slot unmounts asynchronously.
    const { state, run } = makeLiveState();
    state.destroy();
    state.insertTableFromGrid({ rows: 3, cols: 4 });
    expect(run, "no editor mutation after teardown").not.toHaveBeenCalled();
  });

  it("a `bind:this` write after destroy() does not re-adopt the element", () => {
    // The one entry point that was missing the guard. `set tableGridEl` wrote
    // straight through, and `destroy()` nulls the field BEFORE closing the latch
    // — so Svelte's unmount write, which lands in that window, handed the store
    // a DETACHED node it then believed it owned: `tableGridKeys` and `focusCell`
    // both operate on `tableGridEl`, and the keydown path above reaches them.
    const { state } = makeLiveState();
    const grid = document.createElement("div");
    state.tableGridEl = grid;
    expect(state.tableGridEl).toBe(grid);

    state.destroy();
    const unmountWrite = document.createElement("div");
    state.tableGridEl = unmountWrite;
    expect(state.tableGridEl, "the bound element stays released after teardown").toBeNull();

    // Non-vacuity in the other direction: the setter is not simply inert, it
    // refuses only AFTER teardown.
    const live = makeLiveState().state;
    live.tableGridEl = unmountWrite;
    expect(live.tableGridEl).toBe(unmountWrite);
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
      expect(state.tableHover, "no preview written").toBe(null);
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
    // The order is load-bearing: `clearHover` is the mechanism doing the
    // releasing, so the latch has to be set last or the store would refuse
    // to clean up after itself. Without the ordering this is a store whose
    // `destroy()` leaves its preview highlight on screen.
    const grid = document.createElement("div");
    document.body.append(grid);
    const state = createTableGridState(
      () => null,
      vi.fn(),
      () => null,
    );
    try {
      state.setHover(5, 6);
      expect(state.tableHover).not.toBe(null);
      state.tableGridEl = document.createElement("div");
      state.destroy();
      expect(state.tableHover, "preview released").toBe(null);
      expect(state.tableGridEl, "element released").toBe(null);
    } finally {
      grid.remove();
    }
  });
});

/**
 * Three properties of the grid's cursor, all of which had a hole at the same
 * place: a writer that skipped `setHover`'s compare, a writer that skipped the
 * teardown latch, and a consumer that skipped the clamp its own docstring says
 * every path needs.
 */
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
    // The ORDERING half of the latch rule, which is behavioural and does not
    // need a shape fence: `destroy()` closes the latch LAST, so if a guard
    // were added to `clearHover` ahead of it the release would go inert and
    // the preview would outlive the store.
    //
    // The GUARD itself is fenced on SHAPE in `surface.dom.test.ts`, and this file
    // cannot test it: `clearHover` writes only `null` and `tableHover` is
    // `$state.raw`, so re-assigning `null` over `null` invalidates nothing —
    // there is no observable consequence either way. That is the module's own
    // rule for a rule with no observable consequence.
    const { s } = harness();
    s.setHover(3, 4);
    expect(s.tableHover).toEqual({ rows: 3, cols: 4 });
    s.destroy();
    expect(s.tableHover, "the preview was released").toBeNull();
  });

  it("an equal-valued write through the public setter is a no-op, like setHover", () => {
    // The setter was the one writer of `tableHover` without the equality
    // compare, and `$state.raw` compares with `===`, so an equal-valued
    // replacement still invalidated the signal — re-evaluating
    // `highlighted`/`isActive`/`tabindex` across all 100 cells for a value
    // that had not moved. The observable consequence is object IDENTITY, so
    // this is behavioural.
    const { s } = harness();
    s.setHover(3, 4);
    const before = s.tableHover;
    // A fresh literal with the same rows and cols — exactly what a caller
    // writing `state.tableHover = { rows: t.rowIndex, cols: t.colIndex }`
    // produces on every pointer move.
    s.tableHover = { rows: 3, cols: 4 };
    expect(s.tableHover, "the signal was invalidated for an equal value").toBe(before);

    // A genuinely different value still lands, and `null` still clears.
    s.tableHover = { rows: 3, cols: 5 };
    expect(s.tableHover).toEqual({ rows: 3, cols: 5 });
    s.tableHover = null;
    expect(s.tableHover).toBeNull();
  });

  it("insertTableFromGrid clamps a non-finite cursor before ProseMirror sees it", () => {
    // `clampCell`'s docstring names the public `tableHover` setter as the one
    // path that can hand this a non-number, and `tableGridKeys` clamps both of
    // its sources. The no-cursor arm — reachable from the keydown handler,
    // where the event target is not a cell — did not, so `NaN` reached
    // `insertTable` as the actual arguments.
    const { s, insertTable } = harness();
    s.tableHover = { rows: Number.NaN, cols: Number.NaN };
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
