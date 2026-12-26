/**
 */
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, tick, unmount } from "svelte";
import TableGrid from "./TableGrid.svelte";
import { createPanelState } from "../state/panel.svelte";
import { createTableGridState, TABLE_GRID_SIZE } from "../state/table-grid.svelte";
import type { ComponentProps } from "svelte";
import { readSource } from "../testing/read-source";

/**
 * `TableGrid` carries real component-local logic: the two-cursor `tabindex`
 * expression (focus-only `roving` vs hover-only `tableHover`) and the memoized
 * label table.
 *
 * The behavior under test is the contract in `docs/details/editor-tables.md`
 * §"The size grid": a pointer resting on a cell must not move the tab stop out
 * from under the focused one, and `Home`/`End` must follow the KEYBOARD cursor,
 * not the hover preview.
 */

const mounted: unknown[] = [];
const origMatchMedia = window.matchMedia;
afterEach(async () => {
  while (mounted.length) await unmount(mounted.pop() as never);
  document.body.replaceChildren();
  window.matchMedia = origMatchMedia;
});

async function mountGrid(
  /**
   * Stubs the hover-capability query, or `null` to leave the environment's own
   * answer in place. It is read ONCE, in the component's init, so the stub has
   * to be installed before `mount`.
   */
  finePointer: boolean | null = null,
) {
  if (finePointer !== null) {
    window.matchMedia = ((query: string) => ({
      matches: finePointer,
      media: query,
      // The kit's `Input` watches reduced motion through the same function.
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
  }
  const panel = createPanelState({ getReadonly: () => false });
  const close = vi.fn();
  const insertTable = vi.fn(() => ({ run: vi.fn() }));
  const editor = {
    // `liveEditor` reads `isDestroyed` before any command, so the double
    // needs it — without it the dispatch is refused before `insertTable`.
    isDestroyed: false,
    chain: () => ({ focus: () => ({ insertTable }) }),
  } as unknown as import("@tiptap/core").Editor;
  const grid = createTableGridState(
    () => editor,
    close as unknown as () => void,
    () => null,
  );
  const trigger = document.createElement("button");
  document.body.appendChild(trigger);
  panel.toggleMenu("table", trigger);
  const instance = mount(TableGrid, {
    target: document.body,
    props: { panel, grid } as ComponentProps<typeof TableGrid>,
  });
  mounted.push(instance);
  await tick();
  return { panel, grid, close, insertTable, instance };
}

const cells = (): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>(".ed-tcell")];
const tabStops = (): HTMLElement[] => cells().filter((c) => c.getAttribute("tabindex") === "0");
const cell = (row: number, col: number): HTMLElement =>
  document.body.querySelector<HTMLElement>(`[data-row="${row}"][data-col="${col}"]`)!;

/**
 * Dispatch on the FOCUSED element, not the panel. The keydown originates on the
 * focused `<button>` and bubbles to `PanelShell`'s handler, which is what lets
 * `tableGridKeys` read the focused cell off `e.target` — a synthetic dispatch
 * on the panel root has no cell to read, so `Home`/`End` would fall back to the
 * hover row and the test would pass for the wrong reason.
 */
function press(key: string, init: KeyboardEventInit = {}) {
  const target =
    (document.activeElement as HTMLElement | null)?.closest?.(".ed-tcell") ??
    (document.activeElement as HTMLElement | null) ??
    (document.body.querySelector(".ed-panel") as HTMLElement);
  const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
}

describe("the typed size form", () => {
  function fields(form: HTMLFormElement): HTMLInputElement[] {
    return [...form.querySelectorAll<HTMLInputElement>(".ed-tsize-input")];
  }
  async function setValue(input: HTMLInputElement, value: string) {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
  }
  async function submit(form: HTMLFormElement) {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await tick();
  }

  it("inserts the size in the fields, through the same command path as a cell", async () => {
    const { insertTable } = await mountGrid();
    const form = document.body.querySelector<HTMLFormElement>(".ed-tsize");
    expect(form, "the typed alternative is rendered beside the grid").not.toBeNull();
    const [rows, cols] = fields(form!);
    await setValue(rows!, "4");
    await setValue(cols!, "3");
    await submit(form!);
    expect(insertTable).toHaveBeenCalledWith({ rows: 4, cols: 3, withHeaderRow: true });
  });

  it("names the size it inserts, so it cannot contradict the hover preview", async () => {
    // The panel used to show TWO sizes without saying which one this button
    // used: the strip named the hovered rectangle ("Insert 7 × 2 table")
    // while the button, labelled just "Insert", inserted the fields' 3×3.
    await mountGrid();
    const form = document.body.querySelector<HTMLFormElement>(".ed-tsize")!;
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submit.textContent?.trim()).toBe("Insert 3 × 3");
    const [rows, cols] = fields(form);
    await setValue(rows!, "4");
    await setValue(cols!, "3");
    expect(submit.textContent?.trim()).toBe("Insert 4 × 3");

    // The strip keeps describing the GRID — a different affordance — and the
    // button's own name now says which size THIS action uses.
    cell(7, 2).dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    expect(document.body.querySelector(".ed-tgrid-label")?.textContent?.trim()).toBe(
      "Insert 7 × 2 table",
    );
    expect(submit.textContent?.trim()).toBe("Insert 4 × 3");
  });

  it("inserts the size its label names, not the highlighted one", async () => {
    const { insertTable } = await mountGrid();
    cell(7, 2).dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    await submit(document.body.querySelector<HTMLFormElement>(".ed-tsize")!);
    expect(insertTable).toHaveBeenCalledWith({ rows: 3, cols: 3, withHeaderRow: true });
  });

  it("clamps out-of-range and empty fields instead of inserting them", async () => {
    const { insertTable } = await mountGrid();
    const form = document.body.querySelector<HTMLFormElement>(".ed-tsize")!;
    const [rows, cols] = fields(form);
    await setValue(rows!, "99");
    await setValue(cols!, "");
    await submit(form);
    // The grid's own maximum, and the empty field's minimum — never `99` or `0`.
    expect(insertTable).toHaveBeenCalledWith({
      rows: TABLE_GRID_SIZE,
      cols: 1,
      withHeaderRow: true,
    });
  });
});

describe("the grid is not a keyboard dead end", () => {
  it("a cell's Tab advances into the typed form instead of closing", async () => {
    const { close } = await mountGrid();
    cell(1, 1).focus();
    press("Tab");
    await tick();
    expect(close, "Tab from a cell leaves the panel open").not.toHaveBeenCalled();
  });

  it("Tab from the form's submit button is the panel dismissal", async () => {
    const { close } = await mountGrid();
    const submit = document.body.querySelector<HTMLButtonElement>(
      '.ed-tsize button[type="submit"]',
    )!;
    submit.focus();
    press("Tab");
    await tick();
    expect(close, "the last control in the panel still dismisses").toHaveBeenCalled();
  });
});

describe("the typed size form on a narrow screen", () => {
  // A shape fence: happy-dom does no layout, so the overflow cannot be measured here.
  const css = readSource(resolve(import.meta.dirname, "../editor-floating-panels.css"));

  it("wraps inside the grid's width, with the Insert button on its own row", () => {
    expect(css).toMatch(/\.ed-tsize \{[^}]*width: 0;\s*min-width: 100%;\s*flex-wrap: wrap;/);
    expect(css).toMatch(/\.ed-tsize \.ed-btn \{[^}]*flex: 1 0 100%;/);
  });
});

describe("TableGrid cell handlers are hoisted, not per-cell closures", () => {
  // THE MUTATION THIS GUARDS: putting the three handlers back inline as arrows
  // over `{rows, cols}`. `mouseenter` is NOT in Svelte 5's `DELEGATED_EVENTS`,
  // so each of the 100 cells would get a real listener attached through an
  // effect keyed on the inline closure — and one hover re-renders all 100 cells.
  // A shape fence, because the cost is not observable from a test.
  const src = readSource(resolve(import.meta.dirname, "TableGrid.svelte"));
  it("binds the three hoisted handlers by name", () => {
    expect(src).toMatch(/onmouseenter=\{onCellEnter\}/);
    expect(src).toMatch(/onfocus=\{onCellFocus\}/);
    expect(src).toMatch(/onclick=\{onCellClick\}/);
  });
  it("declares none of them inline on a cell", () => {
    expect(src).not.toMatch(/onmouseenter=\{\(\)/);
    expect(src).not.toMatch(/onfocus=\{\(\)/);
    expect(src).not.toMatch(/onclick=\{\(\)/);
  });
  it("reads the coordinates off the element the markup already carries", () => {
    // `data-row`/`data-col` are on the cell for the CSS grid's own hit
    // testing, so this is not a new channel — and the mutation that breaks
    // the hoisting is going back to closing over `{rows, cols}`.
    expect(src).toMatch(/data-row=\{rows\}/);
    expect(src).toMatch(/data-col=\{cols\}/);
    expect(src).toMatch(/dataset\.row/);
    expect(src).toMatch(/dataset\.col/);
  });
});

describe("TableGrid", () => {
  it("renders a full grid with a verb in every cell name", async () => {
    await mountGrid();
    const all = cells();
    expect(all).toHaveLength(TABLE_GRID_SIZE * TABLE_GRID_SIZE);
    // The verb is IN the accessible name and there is deliberately no live
    // region beside it, so one focus move announces once.
    expect(all[0]!.getAttribute("aria-label")).toBe("Insert 1 by 1 table");
    const last = all[all.length - 1]!;
    expect(last.getAttribute("aria-label")).toBe(
      `Insert ${TABLE_GRID_SIZE} by ${TABLE_GRID_SIZE} table`,
    );
  });

  it("starts with exactly one tab stop and no roving cursor", async () => {
    // Nothing focused yet and no hover: 1×1 is the initial tab stop, which is
    // also where `focusPanelOnOpen` aims a keyboard open.
    await mountGrid();
    const stops = tabStops();
    expect(stops).toHaveLength(1);
    expect(stops[0]).toBe(cell(1, 1));
  });

  it("a pointer sweep moves the highlight and the tab stop together", async () => {
    const { grid } = await mountGrid();
    cell(3, 4).dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
    await tick();
    expect(cell(3, 4).classList.contains("is-on")).toBe(true);
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(cell(3, 4));
    expect(grid.tableHover).toEqual({ rows: 3, cols: 4 });
  });

  it("focusing a cell takes the tab stop from the hover, not the other way round", async () => {
    // The whole point of the two cursors. Hover (4,4) first, then keyboard to
    // (7,7): the tab stop must follow FOCUS, or Shift+Tab re-enters the grid
    // on a cell nothing points at.
    const { grid } = await mountGrid();
    cell(4, 4).dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    expect(tabStops()[0]).toBe(cell(4, 4));
    cell(7, 7).focus();
    await tick();
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(cell(7, 7));
    // `onfocus` deliberately moves BOTH cursors: the preview must not keep
    // pointing at a row the keyboard user has left, or the highlighted
    // "Insert N × M" label would disagree with the focused cell's own name.
    expect(grid.tableHover).toEqual({ rows: 7, cols: 7 });
  });

  it("a resting pointer does not steal the tab stop back from the focused cell", async () => {
    // The regression this component's contract exists for: hover driving
    // `tabindex` moved the tab stop out from under the focused cell.
    const { grid } = await mountGrid();
    cell(2, 2).focus();
    await tick();
    expect(tabStops()[0]).toBe(cell(2, 2));
    // The pointer wanders over a different row entirely.
    cell(9, 1).dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(cell(2, 2));
    // …while the visible preview does follow the pointer.
    expect(grid.tableHover).toEqual({ rows: 9, cols: 1 });
  });

  it("clears the roving cursor on blur so the tab stop falls back to the highlight", async () => {
    // Without the `onfocusoutcapture` counterpart, `roving` outlives focus: the
    // visible highlight and the tab stop then disagree, and there is no live
    // region to correct it.
    await mountGrid();
    cell(3, 3).focus();
    await tick();
    expect(tabStops()[0]).toBe(cell(3, 3));
    // The pointer wanders, then focus leaves the group entirely. The panel's
    // label strip is `aria-hidden` and not focusable, so a real focusable
    // control outside the grid models it — what matters is that focus crossed
    // the container boundary.
    cell(9, 1).dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();
    await tick();
    // The roving cursor is gone, so the tab stop tracks the hover again.
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(cell(9, 1));
  });

  it("clears the roving cursor for a blur whose relatedTarget is no node", async () => {
    // `FocusEvent.relatedTarget` is not guaranteed to BE a node: a focus lost
    // to another browsing context arrives as a `Window`. `contains` on that
    // THROWS out of the handler, which left `roving` set with the grid
    // blurred — the state the `onfocusoutcapture` guard exists to prevent, and
    // silently, because the throw is inside an event dispatch. `asNode`
    // answers `null` for it.
    await mountGrid();
    cell(4, 4).focus();
    await tick();
    expect(tabStops()[0]).toBe(cell(4, 4));
    // The pointer wanders, so the fallback the cleared cursor falls back TO is
    // distinguishable from the cursor itself.
    cell(9, 1).dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    const e = new FocusEvent("focusout");
    Object.defineProperty(e, "relatedTarget", { value: window });
    expect(() => cell(4, 4).dispatchEvent(e)).not.toThrow();
    await tick();
    // The roving cursor is gone, so the tab stop tracks the hover again.
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(cell(9, 1));
  });

  it("keeps the tab stop while focus moves WITHIN the grid", async () => {
    // The capture-phase `onfocusout` must not fire on an intra-grid move, or every
    // arrow press would drop the roving cursor and reset the tab stop.
    const { grid } = await mountGrid();
    expect(grid.tableHover).toBeNull();
    cell(1, 1).focus();
    await tick();
    cell(2, 2).focus();
    await tick();
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(cell(2, 2));
    expect(grid.tableHover).toEqual({ rows: 2, cols: 2 });
  });

  it("arrow keys CLAMP at the edges rather than wrapping", async () => {
    // A spatial grid that jumps edge-to-edge reads as a bug, unlike menu
    // roving — the reason this grid has its own math.
    const { grid } = await mountGrid();
    cell(1, 1).focus();
    await tick();
    press("ArrowUp");
    press("ArrowLeft");
    await tick();
    expect(grid.tableHover).toEqual({ rows: 1, cols: 1 });
    expect(document.activeElement).toBe(cell(1, 1));

    cell(TABLE_GRID_SIZE, TABLE_GRID_SIZE).focus();
    await tick();
    press("ArrowDown");
    press("ArrowRight");
    await tick();
    expect(grid.tableHover).toEqual({ rows: TABLE_GRID_SIZE, cols: TABLE_GRID_SIZE });
  });

  it("Home/End follow the focused row, not the hover preview", async () => {
    // The keyboard user never navigated to the hovered row, so End must not
    // jump there.
    const { grid } = await mountGrid();
    cell(2, 2).focus();
    await tick();
    cell(8, 1).dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    press("End");
    await tick();
    expect(grid.tableHover).toEqual({ rows: 2, cols: TABLE_GRID_SIZE });
    expect(document.activeElement).toBe(cell(2, TABLE_GRID_SIZE));
    press("Home");
    await tick();
    expect(grid.tableHover).toEqual({ rows: 2, cols: 1 });
  });

  it("a modified navigation key is left to the browser", async () => {
    const { grid } = await mountGrid();
    cell(3, 3).focus();
    await tick();
    const e = press("ArrowDown", { metaKey: true });
    await tick();
    expect(e.defaultPrevented).toBe(false);
    expect(grid.tableHover).toEqual({ rows: 3, cols: 3 });
  });

  it("clicking a cell inserts that size and closes the panel", async () => {
    const { insertTable, close } = await mountGrid();
    // Hover first, the way a real click is preceded — and note the assertion
    // below is about the CLICKED cell, not this one.
    cell(3, 5).dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    cell(3, 5).click();
    await tick();
    expect(insertTable).toHaveBeenCalledWith({ rows: 3, cols: 5, withHeaderRow: true });
    expect(close).toHaveBeenCalled();
  });

  it("inserts the cell the click came from, not the one the pointer is resting on", async () => {
    // The two-cursor rule the module states — and the one `tableGridKeys`'s
    // Home/End already honours by reading the FOCUSED row: the insert reads
    // the CLICKED cell, not the shared `tableHover`, which is the pointer's
    // value.
    //
    // `tableGridKeys` delegates Enter/Space to NATIVE button activation, and
    // jsdom does not synthesise a click from a keypress on a `<button>`, so the
    // click is dispatched on the focused cell here — the state delegation
    // produces, and the state under test.
    const { insertTable, grid } = await mountGrid();
    cell(1, 1).focus();
    await tick();
    // Pointer wanders off the focused cell.
    cell(7, 1).dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    expect(grid.tableHover).toEqual({ rows: 7, cols: 1 });
    // The activation a native Enter produces: a click on the FOCUSED cell.
    cell(1, 1).click();
    await tick();
    expect(insertTable).toHaveBeenCalledWith({ rows: 1, cols: 1, withHeaderRow: true });
  });

  it("a mouse click after the pointer roamed still inserts the clicked cell", async () => {
    // The mirror case: the insert reads the event's cell rather than
    // preferring the component's `roving` cursor, so a pointer user who
    // focuses one cell and then moves to another gets the one they click.
    const { insertTable } = await mountGrid();
    cell(2, 2).focus();
    await tick();
    cell(4, 6).dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    cell(4, 6).click();
    await tick();
    expect(insertTable).toHaveBeenCalledWith({ rows: 4, cols: 6, withHeaderRow: true });
  });

  it("names the panel for assistive tech", async () => {
    await mountGrid();
    const shell = document.body.querySelector(".ed-panel");
    expect(shell?.getAttribute("aria-label")).toBe("Insert table");
  });
});

/**
 * The pointer arm must use `setHover`, like the focus arm two lines below it.
 *
 * `setHover`'s compare exists because `tableHover` is `$state.raw`: replacing
 * the object with an EQUAL one still invalidates, and the template reads it
 * four times per cell across 100 cells. `onfocus` has to re-enter the guard;
 * `mouseenter` has no such reason, so a pointer that leaves and re-enters the
 * cell it was just on re-evaluates all 100 cells for an unchanged value.
 *
 * Asserted as a SHAPE, because the consequence is a wasted render rather than a
 * wrong one: what is observable is the WRITE, and that is what is pinned.
 */
describe("the hover announcement follows the pointer capability", () => {
  const region = (): HTMLElement | null =>
    document.body.querySelector<HTMLElement>('.ed-sr-only[aria-live="polite"]');

  it("speaks the hovered size on a hover-capable pointer", async () => {
    // A pointer move changes no focus, so without the region a screen-reader
    // user hears nothing while the highlight moves.
    await mountGrid(true);
    expect(region()?.textContent).toBe("");
    cell(4, 6).dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    expect(region()?.textContent).toBe("Insert 4 by 6 table");
  });

  it("clears the sentence when the pointer leaves, so coming back speaks again", async () => {
    // THE MUTATION THIS GUARDS: dropping the grid's `onmouseleave`. The region
    // then keeps describing the last cell crossed while the pointer is
    // elsewhere — and because `announceHover` compares against the string it
    // already holds, leaving and re-entering the SAME cell wrote an equal
    // message and announced nothing, so the second entry was silent about a
    // cell the user had just come back to.
    await mountGrid(true);
    cell(4, 6).dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    expect(region()?.textContent).toBe("Insert 4 by 6 table");

    const gridEl = document.body.querySelector<HTMLElement>(".ed-tgrid");
    expect(gridEl, "the grid container is what the leave is bound to").not.toBeNull();
    gridEl!.dispatchEvent(new MouseEvent("mouseleave"));
    await tick();
    expect(region()?.textContent, "nothing is under the pointer any more").toBe("");

    cell(4, 6).dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    expect(region()?.textContent, "the same cell is announced on re-entry").toBe(
      "Insert 4 by 6 table",
    );
  });

  it("stays silent on a touch-first device, where explore-by-touch already names the cell", async () => {
    // Touch exploration synthesizes `mouseenter`, so announcing from here as
    // well would repeat the cell's own `aria-label` under the reader's finger.
    await mountGrid(false);
    cell(4, 6).dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    expect(region()?.textContent).toBe("");
  });
});

describe("the pointer arm goes through setHover", () => {
  it("no cell assigns tableHover through the raw setter", async () => {
    await mountGrid();
    const src = readSource(resolve(process.cwd(), "src/lib/editor/components/TableGrid.svelte"));
    // Comments stripped, so prose about the setter is not the construct.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/<!--[\s\S]*?-->/g, "");
    // The exported SETTER is the hazard: it bypasses the compare. Reading
    // `grid.tableHover` (the getter) is fine, so only assignments count.
    expect(code, "no component assigns grid.tableHover directly").not.toMatch(
      /grid\.tableHover\s*=(?!=)/,
    );
    expect(code, "the hover path uses setHover").toMatch(/grid\.setHover\(\s*rows,\s*cols\s*\)/);
  });

  it("re-entering the same cell leaves the preview value untouched", async () => {
    const { grid } = await mountGrid();
    cell(3, 3).dispatchEvent(new MouseEvent("mouseenter"));
    await tick();
    const first = grid.tableHover;
    expect(first).toEqual({ rows: 3, cols: 3 });

    // Leave (over the label strip) and come back to the same cell.
    cell(3, 3).dispatchEvent(new MouseEvent("mouseenter"));
    await tick();

    // `setHover`'s compare means the object is IDENTICAL, so the 100 cells
    // that read it are not invalidated. Identity is the observable proxy for
    // "nothing re-rendered", because `$state.raw` compares with `===`.
    expect(grid.tableHover, "the very same object — no re-invalidation").toBe(first);
  });
});
