/**
 * @vitest-environment jsdom
 */
import { resolve } from "node:path";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { mount, unmount } from "svelte";
import type { Editor } from "@tiptap/core";
import { moveTableColumn, moveTableRow } from "@tiptap/pm/tables";
import TableHandles from "./TableHandles.svelte";
import { computeHandles, pointerToCell } from "../table-handles";
import { blankSourceComments } from "../testing/fence-blank";
import { editorMenus, type EditorMenusConfig } from "../menu-config";
import { readSource } from "../testing/read-source";

// The wiring over `table-handles.ts`, whose math is in `table-handles.dom.test.ts`: pointer move to
// handles, click to bubble, drag to reorder, bubble action to band command, with stubbed rects. The
// two move commands of `@tiptap/pm/tables` are replaced; the component owns the gesture.
vi.mock("@tiptap/pm/tables", () => ({
  moveTableRow: vi.fn(() => vi.fn(() => true)),
  moveTableColumn: vi.fn(() => vi.fn(() => true)),
}));

/** Minimal editor double: caretCellInfo reads selection.$from + view.nodeDOM;
 * the band commands drive view.posAtDOM + the chain. `cellRef.el = null`
 * simulates the caret leaving the table (nodeDOM yields no cell). */
function makeEditor(cellRef: { el: HTMLTableElement | null }, cellPos = 3) {
  const chain: Record<string, unknown> = {};
  for (const n of [
    "focus",
    "setTextSelection",
    "addRowBefore",
    "addRowAfter",
    "addColumnBefore",
    "addColumnAfter",
    "deleteRow",
    "deleteColumn",
    "deleteTable",
    "toggleHeaderRow",
    "toggleHeaderColumn",
  ])
    chain[n] = vi.fn(() => chain);
  (chain as Record<string, unknown>).run = vi.fn(() => true);
  const editor = {
    state: {
      // A transaction with nothing to repair, for the move path.
      tr: { docChanged: false, doc: { resolve: () => ({ depth: 0 }) }, mapping: { map: Number } },
      selection: {
        $from: {
          depth: 1,
          node: () => ({ type: { name: cellRef.el ? "tableCell" : "paragraph" } }),
          before: () => cellPos,
        },
      },
    },
    view: {
      nodeDOM: () => (cellRef.el ? cellRef.el.rows[0]!.cells[0] : null),
      posAtDOM: vi.fn(() => cellPos),
    },
    on: vi.fn(),
    off: vi.fn(),
    chain: () => chain,
    _chain: chain,
  };
  return { editor: editor as unknown as Editor, chain: editor._chain as Mount["chain"] };
}

function makeTable(rows: number, cols: number): HTMLTableElement {
  const table = document.createElement("table");
  for (let r = 0; r < rows; r++) {
    const tr = table.insertRow();
    for (let c = 0; c < cols; c++) tr.insertCell();
  }
  return table;
}

// jsdom has no layout: stub getBoundingClientRect per element, return undo.
function withRects(els: Element[], rects: DOMRect[]): () => void {
  const originals = els.map((el, i) => {
    const o = el.getBoundingClientRect.bind(el);
    el.getBoundingClientRect = () => rects[i]!;
    return { el, o };
  });
  return () =>
    originals.forEach(({ el, o }) => {
      el.getBoundingClientRect = o;
    });
}

const CELL_RECT = (x: number, y: number): DOMRect =>
  ({ left: x, top: y, right: x + 50, bottom: y + 20, width: 50, height: 20 }) as DOMRect;
const ROW_RECT = (x: number, y: number): DOMRect =>
  ({ left: x, top: y, right: x + 150, bottom: y + 20, width: 150, height: 20 }) as DOMRect;
// The table spans both rows: pointerToCell rejects points outside it.
const TABLE_RECT = {
  left: 0,
  top: 0,
  right: 150,
  bottom: 40,
  width: 150,
  height: 40,
} as DOMRect;

type Mount = {
  unmount: () => Promise<void>;
  /** The live-region seam `Editor.svelte` wires to `bubble.announce`. */
  announce: ReturnType<typeof vi.fn>;
  editor: Editor;
  chain: Record<string, ReturnType<typeof vi.fn>> & { run: ReturnType<typeof vi.fn> };
  component: { focusCaretHandle: () => boolean };
  /** Set `.el = null` to simulate the caret leaving the table. */
  cellRef: { el: HTMLTableElement | null };
};

/**
 * Mounts with a 2×3 table as the caret's context. `editor` is a prop, not a getter: the
 * subscription effect tracks it, so it re-runs when the async instance resolves.
 */
async function mountHandles(
  menus?: EditorMenusConfig,
  /** Put the table and the component in a container, as `Editor.svelte` does, for the cases
   * about what is INSIDE the editor and what is page. */
  wrap?: HTMLElement,
): Promise<Mount> {
  const table = makeTable(2, 3);
  if (wrap) document.body.append(wrap);
  (wrap ?? document.body).append(table);
  const restore = withRects(
    [table, ...table.rows, ...[...table.rows].flatMap((tr) => [...tr.cells])],
    [
      TABLE_RECT,
      ROW_RECT(0, 0),
      ROW_RECT(0, 20),
      CELL_RECT(0, 0),
      CELL_RECT(50, 0),
      CELL_RECT(100, 0),
      CELL_RECT(0, 20),
      CELL_RECT(50, 20),
      CELL_RECT(100, 20),
    ],
  );
  const announce = vi.fn();
  const cellRef: Mount["cellRef"] = { el: table };
  const { editor, chain } = makeEditor(cellRef);
  const props = {
    editor,
    announce,
    ...(menus ? { menus } : {}),
    ...(wrap ? { getContainerEl: () => wrap } : {}),
  };
  const instance = mount(TableHandles, { target: wrap ?? document.body, props });
  return {
    component: instance,
    unmount: async () => {
      await unmount(instance);
      restore();
      table.remove();
    },
    announce,
    editor,
    chain,
    cellRef,
  };
}

/** A pointer event dispatched AT an element (the button a drag starts on). */
function pointerAt(
  type: "pointerdown" | "pointermove" | "pointerup",
  x: number,
  y: number,
  target: Element,
  button = 0,
  /** Which pointer, for the multi-touch cases. Omitted everywhere else, which
   * is `undefined` on both sides of the owner check and therefore matches. */
  pointerId?: number,
) {
  const e = new Event(type, { bubbles: true }) as PointerEvent;
  Object.assign(e, { clientX: x, clientY: y, button });
  if (pointerId !== undefined) Object.assign(e, { pointerId });
  target.dispatchEvent(e);
}

function pointerMove(x: number, y: number) {
  window.dispatchEvent(
    Object.assign(new Event("pointermove", { bubbles: true }), { clientX: x, clientY: y }),
  );
}

/** Pointermove whose target is a specific element (real browsers target the
 * element under the pointer; a bare window dispatch targets window). */
function pointerMoveAt(x: number, y: number, target: Element) {
  const e = new Event("pointermove", { bubbles: true }) as PointerEvent;
  Object.defineProperty(e, "target", { value: target });
  Object.assign(e, { clientX: x, clientY: y });
  window.dispatchEvent(e);
}

/**
 * One animation frame. The preview under a handle's hover or focus is coalesced to a frame; the
 * pointer-move preview is not.
 */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function handleButtons(): HTMLButtonElement[] {
  return [...document.body.querySelectorAll<HTMLButtonElement>(".tbl-handle")];
}

function bubble(): HTMLDivElement | null {
  return document.body.querySelector<HTMLDivElement>(".tbl-bubble");
}

function bubbleButtons(): HTMLButtonElement[] {
  return [...document.body.querySelectorAll<HTMLButtonElement>(".tbl-bubble .ed-cmb")];
}

/** The component tracks bubble focus with focusin/focusout, which jsdom does
 * not synthesise from `.focus()` the way a browser does for a composed event. */
function bubbleFocused(): boolean {
  return document.body.contains(document.activeElement);
}

beforeEach(() => {
  document.body.replaceChildren();
  // The module-level `@tiptap/pm/tables` mocks keep their call history across
  // tests, and the drag arms assert on "not called".
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("TableHandles.svelte", () => {
  it("ignores a touch pointermove, which is a scroll rather than a hover", async () => {
    // A finger over a table emits a move per frame while the scroll listener clears the band, so
    // building one would be wasted layout.
    const m = await mountHandles();
    const cell = document.body.querySelector("td")!;
    const e = new Event("pointermove", { bubbles: true }) as PointerEvent;
    Object.defineProperty(e, "target", { value: cell });
    Object.assign(e, { clientX: 60, clientY: 30, pointerType: "touch" });
    window.dispatchEvent(e);
    await Promise.resolve();
    expect(handleButtons(), "no band for a finger").toHaveLength(0);
    expect(document.body.querySelector(".tbl-preview")).toBeNull();

    // The gate is about the pointer's type, not its position.
    pointerMove(60, 30);
    await Promise.resolve();
    expect(handleButtons()).toHaveLength(2);
    await m.unmount();
  });

  it("ignores a window `pointercancel` with no gesture armed", async () => {
    // The listener is on the window, so it sees every cancelled pointer of the page: a cancel with
    // no drag armed must not drop a band that came from the caret.
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    expect(handleButtons()).toHaveLength(2);

    window.dispatchEvent(new Event("pointercancel"));
    await Promise.resolve();

    expect(handleButtons(), "the band belongs to no cancelled gesture").toHaveLength(2);
    expect(document.body.querySelector(".tbl-preview")).not.toBeNull();
    await m.unmount();
  });

  it("pointermove over a cell renders two handles (row + column) and a preview band", async () => {
    const m = await mountHandles();
    pointerMove(60, 30); // inside row 2, col 2
    await Promise.resolve();
    const handles = handleButtons();
    expect(handles).toHaveLength(2);
    const labels = handles.map((h) => h.getAttribute("aria-label"));
    expect(labels[0]).toBe("Row 2 actions");
    expect(labels[1]).toBe("Column 2 actions");
    // The translucent band preview follows the hovered row.
    expect(document.body.querySelector(".tbl-preview")).not.toBeNull();
    await m.unmount();
  });

  it("renders no tooltip on the handles — the name is for assistive tech only", async () => {
    // No tip: it would paint over the preview band. `data-tip` is the module's only tooltip
    // channel.
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    const handles = handleButtons();
    expect(handles).toHaveLength(2);
    for (const handle of handles) {
      expect(handle.hasAttribute("data-tip"), "no tooltip anchor on a handle").toBe(false);
      expect(handle.getAttribute("aria-label")).toMatch(/^(Row|Column) \d+ actions$/);
      // No `aria-haspopup`: it has no `toolbar` value. `aria-expanded` and `aria-controls` are what
      // a toolbar popup can announce.
      expect(handle.getAttribute("aria-haspopup")).toBeNull();
    }
    await m.unmount();
  });

  it("drags a row handle onto another row and moves the band there", async () => {
    // The handle is two gestures over one button: CLICK opens the band
    // bubble, DRAG reorders. The threshold is what separates them, and the
    // drop band is the SAME `.tbl-preview` element the hover path paints.
    const m = await mountHandles();
    pointerMove(60, 30); // inside row 2, col 2
    await Promise.resolve();
    const row = handleButtons().find((b) => b.classList.contains("tbl-handle--row"))!;
    expect(row.getAttribute("aria-label")).toBe("Row 2 actions");

    // Press on the handle, then move 25px up into row 1: past the 4px
    // threshold, so this is a drag and not a click.
    pointerAt("pointerdown", 0, 30, row);
    pointerAt("pointermove", 0, 5, row);
    await Promise.resolve();
    // The drop band tracks the row under the pointer, not the source band.
    const band = document.body.querySelector<HTMLElement>(".tbl-preview")!;
    expect(band.style.top).toBe("0px");
    expect(band.style.height).toBe("20px");
    // The drop band is styled as a drop and not as the hover, and the carried handle alone is
    // marked, since the pointer has left it.
    expect(band.classList.contains("is-drop")).toBe(true);
    // The destination is announced, once per band crossed: the drop tint is a painted div.
    expect(m.announce).toHaveBeenCalledWith("Row 1");
    expect(row.classList.contains("is-dragging")).toBe(true);
    expect(
      handleButtons()
        .filter((b) => b.classList.contains("is-dragging"))
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Row 2 actions"]);

    pointerAt("pointerup", 0, 5, row);
    // The move command loads `@tiptap/pm/tables` on demand, so the drop settles
    // a promise rather than landing synchronously.
    await vi.waitFor(() => expect(moveTableRow).toHaveBeenCalledWith({ from: 1, to: 0, pos: 3 }));
    // The commit is confirmed aloud, since a successful drop cannot otherwise be perceived by a
    // screen reader.
    expect(handleButtons()).toHaveLength(0);
    // The destination first (the drag's own preview), then the outcome.
    expect(m.announce.mock.calls.map(([message]) => message)).toEqual(["Row 1", "Row moved."]);
    await m.unmount();
  });

  it("keeps the band when Tab moves focus from one handle to the other", async () => {
    // THE MUTATION: dropping the `relatedTarget` check in `onHandleFocusOut`. `focusout` of one
    // handle comes before the focus of the next, so dropping the set there would unmount the button
    // about to get focus. A removed element reports no focus events, so the latch could stay set
    // for good.
    const m = await mountHandles();
    pointerMove(60, 30); // inside row 2, col 2
    await Promise.resolve();
    const row = handleButtons().find((b) => b.classList.contains("tbl-handle--row"))!;
    const column = handleButtons().find((b) => b.classList.contains("tbl-handle--col"))!;

    row.focus();
    await Promise.resolve();
    expect(handleButtons()).toHaveLength(2);

    // Dispatched as a bubbling `focusout`: `blur` carries `relatedTarget` only in Chromium, and
    // Svelte delegates `focusout`.
    row.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: column }));
    column.focus();
    await Promise.resolve();

    expect(handleButtons()).toHaveLength(2);
    expect(document.activeElement).toBe(column);
    await m.unmount();
  });

  it("a scroll mid-drag ends the gesture instead of reporting a failure", async () => {
    // THE MUTATION: dropping `bandDrag.end()` from `onWindowScrollOrResize`. The release would then
    // announce a failure for a drag the scroll had already cancelled.
    const m = await mountHandles();
    pointerMove(60, 30); // inside row 2, col 2
    await Promise.resolve();
    const row = handleButtons().find((b) => b.classList.contains("tbl-handle--row"))!;
    pointerAt("pointerdown", 0, 30, row);
    pointerAt("pointermove", 0, 5, row); // past the threshold, over row 1
    await Promise.resolve();
    expect(m.announce).toHaveBeenCalledWith("Row 1");

    // The page scrolls under the drag. `scroll` at the window is the page
    // scroller, which is one of the two that can move the table.
    window.dispatchEvent(new Event("scroll"));
    await Promise.resolve();
    expect(handleButtons()).toHaveLength(0);

    // The release of a gesture the scroll already ended: no move, and no
    // failure sentence — the drag's own preview is the last thing said.
    window.dispatchEvent(
      Object.assign(new Event("pointerup", { bubbles: true }), { clientX: 5, clientY: 5 }),
    );
    await Promise.resolve();
    expect(moveTableRow).not.toHaveBeenCalled();
    expect(m.announce.mock.calls.map(([message]) => message)).toEqual(["Row 1"]);
    await m.unmount();
  });

  it("a second pointer cannot steer or commit the drag the first is holding", async () => {
    // THE MUTATION: dropping the `pointerId` comparison. The drag listens on the window, so any
    // pointer would move and commit the drop: a two-finger scroll could reorder a row.
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    const row = handleButtons().find((b) => b.classList.contains("tbl-handle--row"))!;

    // Finger 1 arms the drag on row 2.
    pointerAt("pointerdown", 0, 30, row, 0, 11);
    // Finger 2 drags up into row 1. It does not own the gesture, so neither the
    // drop band nor the carried mark may follow it.
    pointerAt("pointermove", 0, 5, row, 0, 22);
    await Promise.resolve();
    expect(document.body.querySelector(".tbl-preview")?.classList.contains("is-drop")).toBe(false);
    expect(row.classList.contains("is-dragging")).toBe(false);

    // Finger 1 crosses the threshold: a real drag, owned by pointer 11.
    pointerAt("pointermove", 0, 5, row, 0, 11);
    await Promise.resolve();
    expect(document.body.querySelector(".tbl-preview")?.classList.contains("is-drop")).toBe(true);

    // Finger 2 lifts FIRST. Its release must not commit the drop pointer 11 is
    // still positioning.
    pointerAt("pointerup", 0, 5, row, 0, 22);
    await Promise.resolve();
    expect(moveTableRow).not.toHaveBeenCalled();
    expect(moveTableColumn).not.toHaveBeenCalled();

    pointerAt("pointerup", 0, 5, row, 0, 11);
    await vi.waitFor(() => expect(moveTableRow).toHaveBeenCalledWith({ from: 1, to: 0, pos: 3 }));
    await m.unmount();
  });

  it("a press that never crosses the threshold stays a CLICK, not a move", async () => {
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    const row = handleButtons().find((b) => b.classList.contains("tbl-handle--row"))!;
    pointerAt("pointerdown", 0, 30, row);
    pointerAt("pointermove", 0, 31, row); // 1px: below the threshold
    // An armed press is not a drag, so nothing claims to be one yet — the
    // hover band keeps its own style and the handle is not marked as carried.
    expect(document.body.querySelector(".tbl-preview")?.classList.contains("is-drop")).toBe(false);
    expect(row.classList.contains("is-dragging")).toBe(false);
    pointerAt("pointerup", 0, 31, row);
    await Promise.resolve();
    expect(moveTableRow).not.toHaveBeenCalled();
    expect(moveTableColumn).not.toHaveBeenCalled();
    // …and the handle set is still there for the click that follows.
    expect(handleButtons()).toHaveLength(2);
    await m.unmount();
  });

  it("clears the overlay when the editor goes away under a resting pointer", async () => {
    // A missing editor tears the handles and the preview down: they are `position: fixed` and
    // nothing else would remove them. An open bubble keeps its own exit, because it freezes the
    // band on purpose.
    const table = makeTable(2, 3);
    document.body.append(table);
    const restore = withRects(
      [table, ...table.rows, ...[...table.rows].flatMap((tr) => [...tr.cells])],
      [
        TABLE_RECT,
        ROW_RECT(0, 0),
        ROW_RECT(0, 20),
        CELL_RECT(0, 0),
        CELL_RECT(50, 0),
        CELL_RECT(100, 0),
        CELL_RECT(0, 20),
        CELL_RECT(50, 20),
        CELL_RECT(100, 20),
      ],
    );
    const cellRef: Mount["cellRef"] = { el: table };
    const { editor } = makeEditor(cellRef);
    const instance = mount(TableHandles, {
      target: document.body,
      props: {
        editor,
        announce: vi.fn(),
      },
    });
    try {
      // `<svelte:window>` registers its listeners in an effect, so they are live only after a
      // flush.
      await Promise.resolve();
      pointerMove(60, 30);
      await Promise.resolve();
      expect(handleButtons()).toHaveLength(2);
      expect(document.body.querySelector(".tbl-preview")).not.toBeNull();

      // A destroyed instance must read as "no editor", although the prop still holds it.
      (editor as { isDestroyed?: boolean }).isDestroyed = true;
      pointerMove(61, 30);
      await Promise.resolve();
      expect(handleButtons()).toHaveLength(0);
      expect(document.body.querySelector(".tbl-preview")).toBeNull();
    } finally {
      await unmount(instance);
      restore();
      table.remove();
    }
  });

  it("renders handles for a move whose target is RETARGETED to the shadow host", async () => {
    // Inside a shadow root a window listener sees the HOST as `e.target`, so the container gate
    // reads the composed path. The dispatch is real, because a stubbed target never retargets.
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: "open" });
    const container = document.createElement("div");
    root.appendChild(container);
    const table = makeTable(2, 3);
    container.appendChild(table);
    const restore = withRects(
      [table, ...table.rows, ...[...table.rows].flatMap((tr) => [...tr.cells])],
      [
        TABLE_RECT,
        ROW_RECT(0, 0),
        ROW_RECT(0, 20),
        CELL_RECT(0, 0),
        CELL_RECT(50, 0),
        CELL_RECT(100, 0),
        CELL_RECT(0, 20),
        CELL_RECT(50, 20),
        CELL_RECT(100, 20),
      ],
    );
    const cellRef: Mount["cellRef"] = { el: table };
    const { editor } = makeEditor(cellRef);
    const instance = mount(TableHandles, {
      target: document.body,
      props: {
        editor,
        getContainerEl: () => container,
        announce: vi.fn(),
      },
    });
    try {
      await Promise.resolve();
      // Premise: the composed event's target at the window is the host.
      const seen: { target: EventTarget | null } = { target: null };
      const probe = (e: Event) => {
        seen.target = e.target;
      };
      window.addEventListener("pointermove", probe);
      table.rows[1]!.cells[1]!.dispatchEvent(
        Object.assign(new Event("pointermove", { bubbles: true, composed: true }), {
          clientX: 60,
          clientY: 30,
        }),
      );
      window.removeEventListener("pointermove", probe);
      expect(seen.target).toBe(host);
      expect(container.contains(seen.target as Node)).toBe(false);

      await Promise.resolve();
      // The handles are the component's own overlay, which mounts wherever
      // the component was mounted (here the body) — what matters is that
      // the gate let the move through at all.
      expect(handleButtons()).toHaveLength(2);
    } finally {
      await unmount(instance);
      restore();
      host.remove();
    }
  });

  it("keeps the handles mounted when the pointer travels ONTO one of them", async () => {
    // `Editor.svelte` renders `TableHandles` as a sibling of the container, so the gate also has to
    // accept the overlay, or the handles would unmount as the pointer reached them.
    const container = document.createElement("div");
    const table = makeTable(2, 3);
    container.appendChild(table);
    document.body.appendChild(container);
    const restore = withRects(
      [table, ...table.rows, ...[...table.rows].flatMap((tr) => [...tr.cells])],
      [
        TABLE_RECT,
        ROW_RECT(0, 0),
        ROW_RECT(0, 20),
        CELL_RECT(0, 0),
        CELL_RECT(50, 0),
        CELL_RECT(100, 0),
        CELL_RECT(0, 20),
        CELL_RECT(50, 20),
        CELL_RECT(100, 20),
      ],
    );
    const cellRef: Mount["cellRef"] = { el: table };
    const { editor } = makeEditor(cellRef);
    const instance = mount(TableHandles, {
      target: document.body,
      props: {
        editor,
        getContainerEl: () => container,
        announce: vi.fn(),
      },
    });
    try {
      await Promise.resolve();
      // Premise, or the case below is vacuous: the handle really is
      // outside the container, which is the topology under test.
      expect(container.contains(handleButtons()[0]!)).toBe(false);

      pointerMoveAt(60, 30, table.rows[1]!.cells[1]!);
      await Promise.resolve();
      expect(handleButtons()).toHaveLength(2);

      // A REAL composed dispatch from the handle button — the browser
      // targets the element under the pointer, and that is the value the
      // window listener reads.
      handleButtons()[0]!.dispatchEvent(
        Object.assign(new Event("pointermove", { bubbles: true, composed: true }), {
          clientX: -5,
          clientY: 30,
          buttons: 0,
        }),
      );
      await Promise.resolve();
      expect(handleButtons()).toHaveLength(2);
      expect(document.body.querySelector(".tbl-preview")).not.toBeNull();

      // The other half of the gate still has to work: a pointer on page
      // chrome outside BOTH the container and the overlay still drops.
      document.body.dispatchEvent(
        Object.assign(new Event("pointermove", { bubbles: true, composed: true }), {
          clientX: 900,
          clientY: 900,
          buttons: 0,
        }),
      );
      await Promise.resolve();
      expect(handleButtons()).toHaveLength(0);
    } finally {
      await unmount(instance);
      restore();
      container.remove();
    }
  });

  it("keeps a KEYBOARD-focused handle mounted when the pointer leaves the container", async () => {
    // A leave drops the handles with `clearHandles`, not `dropHandles`, so that a pointer move
    // cannot unmount the handle a keyboard user is on. `bubbleFocused` does not cover it: a handle
    // is a sibling of the bubble.
    const container = document.createElement("div");
    const table = makeTable(2, 3);
    container.appendChild(table);
    document.body.appendChild(container);
    const restore = withRects(
      [table, ...table.rows, ...[...table.rows].flatMap((tr) => [...tr.cells])],
      [
        TABLE_RECT,
        ROW_RECT(0, 0),
        ROW_RECT(0, 20),
        CELL_RECT(0, 0),
        CELL_RECT(50, 0),
        CELL_RECT(100, 0),
        CELL_RECT(0, 20),
        CELL_RECT(50, 20),
        CELL_RECT(100, 20),
      ],
    );
    const cellRef: Mount["cellRef"] = { el: table };
    const { editor } = makeEditor(cellRef);
    const instance = mount(TableHandles, {
      target: document.body,
      props: {
        editor,
        getContainerEl: () => container,
        announce: vi.fn(),
      },
    });
    try {
      await Promise.resolve();
      pointerMoveAt(60, 30, table.rows[1]!.cells[1]!);
      await Promise.resolve();
      expect(handleButtons()).toHaveLength(2);

      // Focus a handle, the way Tab would, and dispatch the focusin the
      // component's latch listens for (jsdom does not synthesise it from
      // `.focus()` the way a browser does).
      const handle = handleButtons()[0]!;
      handle.focus();
      handle.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      await Promise.resolve();
      expect(document.activeElement).toBe(handle);

      // The pointer leaves both the container and the overlay.
      document.body.dispatchEvent(
        Object.assign(new Event("pointermove", { bubbles: true, composed: true }), {
          clientX: 900,
          clientY: 900,
          buttons: 0,
        }),
      );
      await Promise.resolve();
      // Still mounted, still focused — the same state
      // `clearHandles()` exists to protect.
      expect(handleButtons()).toHaveLength(2);
      expect(document.activeElement).toBe(handle);

      // Without focus, the very same move DOES drop them: proves the guard
      // is what kept them above, not the event shape.
      handle.blur();
      handle.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await Promise.resolve();
      document.body.dispatchEvent(
        Object.assign(new Event("pointermove", { bubbles: true, composed: true }), {
          clientX: 900,
          clientY: 900,
          buttons: 0,
        }),
      );
      await Promise.resolve();
      expect(handleButtons()).toHaveLength(0);
    } finally {
      await unmount(instance);
      restore();
      container.remove();
    }
  });

  it("retargets and clears handles from editor selection updates", async () => {
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    expect(handleButtons()).toHaveLength(2);
    const selectionHandler = (m.editor.on as ReturnType<typeof vi.fn>).mock.calls.find(
      ([event]) => event === "selectionUpdate",
    )?.[1] as () => void;
    m.cellRef.el = null;
    selectionHandler();
    await Promise.resolve();
    expect(handleButtons()).toHaveLength(0);
    await m.unmount();
  });

  function pointerEventAt(type: string, target: Element): PointerEvent {
    const e = new Event(type, { bubbles: true }) as PointerEvent;
    // jsdom: target is a getter on the prototype; shadow it per instance.
    Object.defineProperty(e, "target", { value: target });
    return e;
  }

  it("pointer outside the table keeps handles until the caret leaves the table", async () => {
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    expect(handleButtons()).toHaveLength(2);
    // Below the table with the caret still in it, the handles stay: only a `null` from
    // `caretCellInfo` resets them.
    pointerMove(60, 5000);
    await Promise.resolve();
    expect(handleButtons()).toHaveLength(2);
    // The caret leaves the table (no cell under the selection): clears.
    m.cellRef.el = null;
    pointerMove(60, 5000);
    await Promise.resolve();
    expect(handleButtons()).toHaveLength(0);
    expect(document.body.querySelector(".tbl-preview")).toBeNull();
    await m.unmount();
  });

  it("computeHandles/pointerToCell agree with the component’s handle indices", async () => {
    const m = await mountHandles();
    const table = document.body.querySelector("table")!;
    pointerMove(120, 25); // row 2, col 3
    await Promise.resolve();
    const cell = pointerToCell(table, 120, 25);
    expect(cell).toEqual({ row: 2, col: 3, rect: CELL_RECT(100, 20) });
    const [row, col] = computeHandles([], cell!, CELL_RECT(0, 0));
    expect(row!.index).toBe(2);
    expect(col!.index).toBe(3);
    // And the buttons carry those indices.
    const labels = handleButtons().map((h) => h.getAttribute("aria-label"));
    expect(labels).toContain("Row 2 actions");
    expect(labels).toContain("Column 3 actions");
    await m.unmount();
  });

  it("handle click opens the toolbar bubble with the row actions", async () => {
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    const rowHandle = handleButtons()[0]!;
    rowHandle.click();
    await Promise.resolve();
    const b = bubble();
    expect(b).not.toBeNull();
    expect(b!.getAttribute("role")).toBe("toolbar");
    expect(rowHandle.getAttribute("aria-haspopup")).toBeNull();
    const ids = bubbleButtons().map((btn) => btn.getAttribute("aria-label"));
    expect(ids).toEqual([
      "Insert row above",
      "Insert row below",
      "Toggle header row",
      "Move row up",
      "Move row down",
      "Delete row",
      "Delete table",
    ]);
    await m.unmount();
  });

  it("band commands dispatch through the command wrappers with the handle index", async () => {
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    handleButtons()[0]!.click(); // row handle → index 2
    await Promise.resolve();
    const addAfter = bubbleButtons()[1]!;
    expect(addAfter.getAttribute("aria-label")).toBe("Insert row below");
    addAfter.click();
    await Promise.resolve();
    // The band-aware path: TABLE_BAND.addRowAfter.command(editor, 2, tableEl)
    expect(m.chain.addRowAfter).toHaveBeenCalledTimes(1);
    // Bubble closes after acting.
    expect(bubble()).toBeNull();
    await m.unmount();
  });

  it("header toggles dispatch band-aware (the handle's band, not the caret's)", async () => {
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    handleButtons()[0]!.click();
    await Promise.resolve();
    // 'Toggle header row' is a band command now: it focuses the handle's row and
    // toggles there instead of acting on wherever the caret sits.
    const header = bubbleButtons()[2]!;
    expect(header.getAttribute("aria-label")).toBe("Toggle header row");
    header.click();
    await Promise.resolve();
    expect(m.chain.toggleHeaderRow).toHaveBeenCalledTimes(1);
    expect(bubble()).toBeNull();
    await m.unmount();
  });

  it("delete-table dispatches band-aware (handle table, not caret table)", async () => {
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    handleButtons()[0]!.click();
    await Promise.resolve();
    const buttons = bubbleButtons();
    const del = buttons[buttons.length - 1]!;
    expect(del.getAttribute("aria-label")).toBe("Delete table");
    del.click();
    await Promise.resolve();
    expect(m.chain.deleteTable).toHaveBeenCalledTimes(1);
    expect(bubble()).toBeNull();
    await m.unmount();
  });

  it("an action that settles after unmount writes nothing", async () => {
    // THE MUTATION: dropping the teardown check after `act`'s `await`. A move still loading when
    // the editor unmounts would announce, and pull the caret into the remounted instance.
    const m = await mountHandles();
    vi.mocked(moveTableRow).mockClear();
    pointerMove(60, 30);
    await Promise.resolve();
    handleButtons()[0]!.click();
    await Promise.resolve();
    // A move is the async one.
    bubbleButtons()
      .find((button) => button.getAttribute("aria-label") === "Move row up")!
      .click();
    await m.unmount();
    m.announce.mockClear();
    await vi.waitFor(() => expect(moveTableRow, "the move ran").toHaveBeenCalled());
    await nextFrame();
    expect(m.announce, "a torn-down surface says nothing").not.toHaveBeenCalled();
  });

  it("a DECLINED band action still tears the bubble down, and says why", async () => {
    // A declined action still closes the bubble, clears the handles and hands the focus back. A
    // stale band is that path's normal `false`, produced here by deleting the row under the open
    // bubble. It is announced and logged. See docs/details/editor-announcements.md § "Every
    // dispatch surface that can decline says so, or says nothing at all".
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    const rowHandle = handleButtons()[0]!;
    rowHandle.click();
    await Promise.resolve();
    expect(bubble()).not.toBeNull();
    expect(rowHandle.getAttribute("aria-expanded")).toBe("true");

    // The band goes stale: the row the handle addressed is gone.
    const table = document.querySelector("table")!;
    table.deleteRow(1);

    // `console.error`: a decline goes through `reportDegradation`, which adds the `Editor: `
    // prefix.
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const buttons = bubbleButtons();
      const delRow = buttons.find((b) => b.getAttribute("aria-label") === "Delete row")!;
      expect(delRow, "the delete-row action is offered").toBeTruthy();
      delRow.click();
      // The command runs, then reports that the band is stale.
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(bubble(), "the bubble is gone").toBeNull();
      // Asserted on the live document: the buttons are unmounted, and a detached node keeps its
      // last attributes.
      expect(handleButtons(), "the handles are gone").toHaveLength(0);
      expect(warn, "the decline is logged").toHaveBeenCalled();
      // Announced too: in production the bubble would otherwise vanish without a word.
      expect(m.announce, "the decline reached the polite live region").toHaveBeenCalledWith(
        "Action could not be completed",
      );
    } finally {
      warn.mockRestore();
      await m.unmount();
    }
  });

  it("a pointerdown on a HANDLE is not treated as an outside press", async () => {
    // The document capture listener reads `composedElementFromEvent`: a raw `e.target` is the
    // shadow host, so every press on a handle would close the bubble.
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    const handle = handleButtons()[0]!;
    handle.click();
    await Promise.resolve();
    expect(bubble()).not.toBeNull();

    const e = new Event("pointerdown", { bubbles: true }) as PointerEvent;
    const foreign = document.createElement("div");
    document.body.append(foreign);
    Object.defineProperty(e, "target", { value: foreign });
    Object.defineProperty(e, "composedPath", { value: () => [handle, document.body] });
    document.dispatchEvent(e);
    await Promise.resolve();
    expect(bubble()).not.toBeNull();
    foreign.remove();
    await m.unmount();
  });

  it("reclaims document focus through the seam when Escape closes the bubble", async () => {
    // The reclaim goes through `focusDocument`, which reads the `editor` prop as every other editor
    // access does. See docs/details/editor-focus.md § "Reactivity: the accessor a surface hands
    // over".
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    handleButtons()[0]!.click();
    await Promise.resolve();
    expect(bubble()).not.toBeNull();
    // Escape in the bubble closes it and hands focus back to the document —
    // which is exactly the call `focusDocument` makes.
    bubble()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await Promise.resolve();
    expect(bubble()).toBeNull();
    expect(m.chain.focus).toHaveBeenCalled();
    await m.unmount();
  });

  /** An Escape aimed at `target`, as the browser dispatches it. */
  function pressEscape(target: Element, init: KeyboardEventInit = {}): KeyboardEvent {
    const e = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      ...init,
    });
    target.dispatchEvent(e);
    return e;
  }

  it("Escape on a clicked handle closes the bubble and claims the press", async () => {
    // A click leaves focus on the handle, outside the bubble: an unclaimed Escape would close a kit
    // dialog around the editor.
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    const handle = handleButtons()[0]!;
    handle.click();
    await Promise.resolve();
    expect(bubble()).not.toBeNull();
    const e = pressEscape(handle);
    await Promise.resolve();
    expect(bubble()).toBeNull();
    expect(e.defaultPrevented, "a dialog around the editor must not get it").toBe(true);
    // With nothing left to close, the press is the page's again.
    expect(pressEscape(handleButtons()[0] ?? document.body).defaultPrevented).toBe(false);
    await m.unmount();
  });

  it.each([
    ["a press from elsewhere on the page", {}],
    ["a composing press", { isComposing: true }],
  ])("Escape: leaves the bubble open for %s", async (_name, init) => {
    const wrap = document.createElement("div");
    wrap.className = "tiptap-wrap";
    const m = await mountHandles(undefined, wrap);
    const field = document.createElement("input");
    document.body.append(field);
    pointerMoveAt(60, 30, wrap.querySelectorAll("td")[4]!);
    await Promise.resolve();
    handleButtons()[0]!.click();
    await Promise.resolve();
    const e = pressEscape("isComposing" in init ? handleButtons()[0]! : field, init);
    await Promise.resolve();
    expect(e.defaultPrevented).toBe(false);
    expect(bubble()).not.toBeNull();
    field.remove();
    await m.unmount();
    wrap.remove();
  });

  it("Escape mid-drag cancels the reorder and claims the press", async () => {
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    const row = handleButtons().find((b) => b.classList.contains("tbl-handle--row"))!;
    pointerAt("pointerdown", 0, 30, row);
    pointerAt("pointermove", 0, 5, row);
    await Promise.resolve();
    const e = pressEscape(row);
    await Promise.resolve();
    expect(e.defaultPrevented).toBe(true);
    expect(row.classList.contains("is-dragging")).toBe(false);
    expect(document.body.querySelector(".tbl-preview")).toBeNull();
    pointerAt("pointerup", 0, 5, row);
    // The click the release fires is the drag's, not a request for the bubble.
    row.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    await Promise.resolve();
    expect(bubble()).toBeNull();
    expect(moveTableRow).not.toHaveBeenCalled();
    await m.unmount();
  });

  it("marks the handles as no place for a host drawer to start a swipe", async () => {
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    expect(handleButtons()).toHaveLength(2);
    expect(handleButtons().every((b) => b.hasAttribute("data-no-swipe"))).toBe(true);
    await m.unmount();
  });

  it("outside pointerdown closes the bubble; clicks inside it do not", async () => {
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    handleButtons()[0]!.click();
    await Promise.resolve();
    expect(bubble()).not.toBeNull();
    // A press on the bubble itself is ignored (closest('.tbl-bubble')).
    bubble()!.dispatchEvent(pointerEventAt("pointerdown", bubble()!));
    await Promise.resolve();
    expect(bubble()).not.toBeNull();
    // A press outside closes it.
    const outside = document.createElement("div");
    document.body.append(outside);
    outside.dispatchEvent(pointerEventAt("pointerdown", outside));
    await Promise.resolve();
    expect(bubble()).toBeNull();
    // Handles stay for re-aiming (only the bubble dies).
    expect(handleButtons()).toHaveLength(2);
    await m.unmount();
  });

  it("handles follow the hovered table, not just the caret’s table", async () => {
    // Caret sits in table A (2×2); the pointer hovers table B (2×3).
    const m = await mountHandles();
    const tableA = document.body.querySelector("table")!;
    const tableB = makeTable(2, 3);
    document.body.append(tableB);
    const restoreB = withRects(
      [tableB, ...tableB.rows, ...[...tableB.rows].flatMap((tr) => [...tr.cells])],
      [
        TABLE_RECT,
        ROW_RECT(0, 0),
        ROW_RECT(0, 20),
        CELL_RECT(0, 0),
        CELL_RECT(50, 0),
        CELL_RECT(100, 0),
        CELL_RECT(0, 20),
        CELL_RECT(50, 20),
        CELL_RECT(100, 20),
      ],
    );
    try {
      expect(tableA).not.toBe(tableB);
      // Caret context is table A (cellRef.el), pointer targets table B.
      const target = tableB.rows[0]!.cells[2]!;
      pointerMoveAt(120, 10, target); // table B row 1, col 3
      await Promise.resolve();
      // Column 3 exists only in table B — the handles belong to it.
      const labels = handleButtons().map((h) => h.getAttribute("aria-label"));
      expect(labels).toContain("Row 1 actions");
      expect(labels).toContain("Column 3 actions");
    } finally {
      restoreB();
      tableB.remove();
      await m.unmount();
    }
  });

  it("a caret update does not take the band from the table the pointer is over", async () => {
    // The band follows the HOVERED table, with the caret's table as the fallback
    // (docs/details/editor-tables-handles.md), so a keystroke must not move the handles off the table under
    // the pointer.
    const m = await mountHandles();
    const tableA = document.body.querySelector("table")!;
    const tableB = makeTable(2, 3);
    document.body.append(tableB);
    const restoreB = withRects(
      [tableB, ...tableB.rows, ...[...tableB.rows].flatMap((tr) => [...tr.cells])],
      [
        TABLE_RECT,
        ROW_RECT(0, 0),
        ROW_RECT(0, 20),
        CELL_RECT(0, 0),
        CELL_RECT(50, 0),
        CELL_RECT(100, 0),
        CELL_RECT(0, 20),
        CELL_RECT(50, 20),
        CELL_RECT(100, 20),
      ],
    );
    try {
      expect(tableA).not.toBe(tableB);
      // Caret context is table A (cellRef.el), pointer targets table B.
      pointerMoveAt(120, 10, tableB.rows[0]!.cells[2]!);
      await Promise.resolve();
      const selectionHandler = (m.editor.on as ReturnType<typeof vi.fn>).mock.calls.find(
        ([event]) => event === "selectionUpdate",
      )?.[1] as () => void;
      expect(selectionHandler).toBeTypeOf("function");
      // A keystroke in the caret's table.
      selectionHandler();
      await Promise.resolve();
      // Column 3 exists only in table B — the handles still belong to it.
      const labels = handleButtons().map((h) => h.getAttribute("aria-label"));
      expect(labels).toContain("Row 1 actions");
      expect(labels).toContain("Column 3 actions");
    } finally {
      restoreB();
      tableB.remove();
      await m.unmount();
    }
  });

  it("hovering the column handle previews the column band", async () => {
    const m = await mountHandles();
    pointerMove(60, 30); // row 2, col 2 — the move path previews the row band
    await Promise.resolve();
    const rowPreview = document.body.querySelector(".tbl-preview") as HTMLDivElement;
    expect(rowPreview.style.left).toBe("0px");
    expect(rowPreview.style.top).toBe("20px");
    // Hovering the column handle swaps the preview to its band…
    const colHandle = handleButtons()[1]!;
    expect(colHandle.getAttribute("aria-label")).toBe("Column 2 actions");
    colHandle.dispatchEvent(new Event("mouseenter", { bubbles: false }));
    await nextFrame();
    const colPreview = document.body.querySelector(".tbl-preview") as HTMLDivElement;
    expect(colPreview.style.left).toBe("50px");
    expect(colPreview.style.top).toBe("0px");
    expect(colPreview.style.width).toBe("50px");
    expect(colPreview.style.height).toBe("40px");
    // …and leaving it restores the row preview.
    colHandle.dispatchEvent(new Event("mouseleave", { bubbles: false }));
    await nextFrame();
    const restored = document.body.querySelector(".tbl-preview") as HTMLDivElement;
    expect(restored.style.left).toBe("0px");
    expect(restored.style.top).toBe("20px");
    await m.unmount();
  });

  it("clears the preview when the focused handle’s band no longer exists", async () => {
    // `targetBandRect` returns null for a handle whose row is gone, and every writer of the preview
    // must then clear it, the handle-focus one included.
    const m = await mountHandles();
    pointerMove(60, 30); // row 2, col 2
    await Promise.resolve();
    expect(document.body.querySelector(".tbl-preview")).not.toBeNull();

    const rowHandle = handleButtons()[0]!;
    expect(rowHandle.getAttribute("aria-label")).toBe("Row 2 actions");
    rowHandle.dispatchEvent(new Event("focus", { bubbles: false }));
    await nextFrame();
    expect(document.body.querySelector(".tbl-preview")).not.toBeNull();

    // Row 2 is deleted under the still-rendered handle, which claims index 2.
    document.querySelector("table")!.deleteRow(1);
    rowHandle.dispatchEvent(new Event("mouseenter", { bubbles: false }));
    await nextFrame();
    expect(document.body.querySelector(".tbl-preview")).toBeNull();
    await m.unmount();
  });

  it("window scroll/resize closes the bubble and hides everything", async () => {
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    handleButtons()[0]!.click();
    await Promise.resolve();
    expect(bubble()).not.toBeNull();
    window.dispatchEvent(new Event("scroll"));
    await Promise.resolve();
    expect(bubble()).toBeNull();
    expect(handleButtons()).toHaveLength(0);
    expect(document.body.querySelector(".tbl-preview")).toBeNull();
    await m.unmount();
  });

  it("keeps the handles mounted while a handle button holds keyboard focus", async () => {
    // The handles are tab stops, so the pointer path must not unmount the focused one.
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    const handle = handleButtons()[0]!;
    handle.focus();
    handle.dispatchEvent(new Event("focus", { bubbles: false }));
    document.body.append(document.createElement("p"));
    // `cellRef.el = null` walks the caret out of the table, which is what a
    // pointermove over non-table content resolves to.
    m.cellRef.el = null;
    pointerMove(500, 500);
    await Promise.resolve();
    expect(handleButtons()).toHaveLength(2);
    // …and the guard releases on focusout, dropping the stale handles the
    // focus-guard kept alive (nothing ever hovered a table here).
    handle.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await Promise.resolve();
    expect(handleButtons()).toHaveLength(0);
    await m.unmount();
  });

  it("Escape leads back to the text only from a handle the shortcut focused", async () => {
    const m = await mountHandles();
    expect(m.component.focusCaretHandle()).toBe(true);
    await nextFrame();
    const row = document.activeElement as HTMLElement;
    expect(row.dataset.handle).toBe("row-1");
    const back = pressEscape(row);
    expect(back.defaultPrevented, "a dialog around the editor must not get it").toBe(true);
    expect(m.chain.focus).toHaveBeenCalled();

    // Outside a table there is no handle to go to, and the press is left alone.
    m.cellRef.el = null;
    expect(m.component.focusCaretHandle()).toBe(false);
    await m.unmount();
  });

  it("a keyboard move leaves the band mounted with its handle focused", async () => {
    // A keyboard move re-renders the handles (the index is in their key), so the focus has to
    // follow the new button or `Alt+Arrow` would work once. The pointer rests on the table: there
    // the caret path yields, and a naive rebuild would keep the old set.
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    const handle = handleButtons()[0]!;
    handle.focus();
    handle.dispatchEvent(new Event("focus", { bubbles: false }));
    // Chrome fires `focusout` on a focused node as it is removed; this DOM does not.
    const remove = handle.remove.bind(handle);
    handle.remove = () => {
      handle.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      remove();
    };
    handle.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowUp",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    // The move settles a promise (the on-demand tables chunk), then a frame for
    // the rebuilt button.
    await Promise.resolve();
    await Promise.resolve();
    await nextFrame();
    // Row 2 to row 1: a new key, so the pressed button was replaced.
    expect(handle.isConnected).toBe(false);
    expect(handleButtons()).toHaveLength(2);
    expect(
      document.activeElement?.classList.contains("tbl-handle"),
      "focus is back on a handle, not on <body>",
    ).toBe(true);
    expect(m.announce).toHaveBeenCalled();
    await m.unmount();
  });

  it("releases the pointer claim when the pointer leaves the container, so blur can drop the band", async () => {
    // Every arm that tears the band down also resets `pointerOverTable`: a stale `true` makes
    // `onHandleFocusOut` skip `dropHandles`, leaving a frozen band.
    const container = document.createElement("div");
    const table = makeTable(2, 3);
    container.appendChild(table);
    document.body.appendChild(container);
    const restore = withRects(
      [table, ...table.rows, ...[...table.rows].flatMap((tr) => [...tr.cells])],
      [
        TABLE_RECT,
        ROW_RECT(0, 0),
        ROW_RECT(0, 20),
        CELL_RECT(0, 0),
        CELL_RECT(50, 0),
        CELL_RECT(100, 0),
        CELL_RECT(0, 20),
        CELL_RECT(50, 20),
        CELL_RECT(100, 20),
      ],
    );
    const cellRef: Mount["cellRef"] = { el: table };
    const { editor } = makeEditor(cellRef);
    const instance = mount(TableHandles, {
      target: document.body,
      props: {
        editor,
        getContainerEl: () => container,
        announce: vi.fn(),
      },
    });
    try {
      await Promise.resolve();
      // The move's target has to be INSIDE the container (a window-targeted
      // dispatch reads as "outside" and takes the leave arm instead).
      table.rows[1]!.cells[1]!.dispatchEvent(
        Object.assign(new Event("pointermove", { bubbles: true, composed: true }), {
          clientX: 60,
          clientY: 30,
        }),
      );
      await Promise.resolve();
      expect(handleButtons()).toHaveLength(2);
      const handle = handleButtons()[0]!;
      handle.focus();
      handle.dispatchEvent(new Event("focus", { bubbles: false }));
      // A move whose target is outside the container: the leave arm runs, and
      // `clearHandles` is a no-op while the handle holds focus.
      pointerMoveAt(600, 600, document.body);
      await Promise.resolve();
      expect(handleButtons().length, "the focused handle survives the leave").toBeGreaterThan(0);
      // Releasing focus must now drop the band: the pointer's claim went with
      // the pointer.
      handle.dispatchEvent(new Event("focusout", { bubbles: true }));
      await Promise.resolve();
      expect(handleButtons()).toHaveLength(0);
    } finally {
      await unmount(instance);
      restore();
      container.remove();
    }
  });

  it("keeps the FOCUSED handle mounted when the pointer crosses into another row", async () => {
    // A new handle set must not unmount the focused handle either: `syncHandlesFromCaret` and
    // `onPointerMove` go through the same guard as clearing.
    const m = await mountHandles();
    pointerMove(60, 30); // row 2, col 2
    await Promise.resolve();
    const row = handleButtons()[0]!;
    expect(row.getAttribute("aria-label")).toBe("Row 2 actions");
    row.focus();
    row.dispatchEvent(new Event("focus", { bubbles: false }));
    // The pointer crosses into row 1 while the caret stands on row 2's handle.
    pointerMove(60, 10);
    await Promise.resolve();
    expect(handleButtons()).toHaveLength(2);
    expect(document.activeElement).toBe(row);
    // Releasing the latch drops the band it had frozen instead of leaving it
    // pinned over a row the pointer has left.
    row.dispatchEvent(new Event("focusout", { bubbles: true }));
    await Promise.resolve();
    expect(handleButtons()).toHaveLength(0);
    // …and the next move rebuilds it from current geometry, not the frozen set.
    pointerMove(60, 10);
    await Promise.resolve();
    expect(handleButtons()[0]!.getAttribute("aria-label")).toBe("Row 1 actions");
    await m.unmount();
  });

  it("ignores a scroll from a scroller that cannot move the table", async () => {
    // `scroll` captures, so the window listener hears every scroller. Only the page and the
    // editor's own scroller tear the overlay down.
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    handleButtons()[0]!.click();
    await Promise.resolve();
    expect(bubble()).not.toBeNull();
    const panel = document.createElement("div");
    panel.style.overflowY = "auto";
    document.body.append(panel);
    panel.dispatchEvent(new Event("scroll"));
    await Promise.resolve();
    expect(bubble()).not.toBeNull();
    expect(handleButtons()).toHaveLength(2);
    // The page itself still closes it.
    window.dispatchEvent(new Event("scroll"));
    await Promise.resolve();
    expect(bubble()).toBeNull();
    await m.unmount();
  });

  it("closes when the editor’s own scroll container scrolls", async () => {
    // The include side of the gate: a table scrolling under the overlay makes
    // every fixed position in it stale, so that scroll has to close.
    const table = makeTable(2, 3);
    const scroller = document.createElement("div");
    scroller.append(table);
    document.body.append(scroller);
    const cellRef: Mount["cellRef"] = { el: table };
    const { editor } = makeEditor(cellRef);
    const instance = mount(TableHandles, {
      target: document.body,
      props: {
        editor,
        getContainerEl: () => scroller,
        announce: vi.fn(),
      },
    });
    const restore = withRects(
      [table, ...table.rows, ...[...table.rows].flatMap((tr) => [...tr.cells])],
      [
        TABLE_RECT,
        ROW_RECT(0, 0),
        ROW_RECT(0, 20),
        CELL_RECT(0, 0),
        CELL_RECT(50, 0),
        CELL_RECT(100, 0),
        CELL_RECT(0, 20),
        CELL_RECT(50, 20),
        CELL_RECT(100, 20),
      ],
    );
    try {
      await Promise.resolve();
      // Targeted at a cell, because the container gate rejects a window-target
      // move (the same reason a real browser targets the element under the
      // pointer).
      pointerMoveAt(60, 30, table.rows[1]!.cells[1]!);
      await Promise.resolve();
      expect(handleButtons()).toHaveLength(2);
      handleButtons()[0]!.click();
      await Promise.resolve();
      expect(bubble()).not.toBeNull();
      scroller.dispatchEvent(new Event("scroll"));
      await Promise.resolve();
      expect(bubble()).toBeNull();
      expect(handleButtons()).toHaveLength(0);
    } finally {
      await unmount(instance);
      restore();
      scroller.remove();
    }
  });

  it("points the handle at its bubble with aria-controls, and unwires on close", async () => {
    // `aria-expanded` says the handle owns a popup; `aria-controls` names it.
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    const handle = handleButtons()[0]!;
    handle.click();
    await Promise.resolve();
    expect(handle.getAttribute("aria-expanded")).toBe("true");
    expect(handle.getAttribute("aria-controls")).toBe(bubble()!.id);
    window.dispatchEvent(new Event("scroll"));
    await Promise.resolve();
    expect(handle.hasAttribute("aria-controls")).toBe(false);
    await m.unmount();
  });

  it("describes the handle band with the keyboard-reorder instruction", async () => {
    // The group carries the instruction as a DESCRIPTION. Both ids are asserted
    // to exist, so two `undefined` attributes cannot match each other.
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    const band = handleButtons()[0]!.parentElement!;
    expect(band.getAttribute("role")).toBe("group");
    const describedBy = band.getAttribute("aria-describedby");
    expect(describedBy, "the group names its instruction node").toBeTruthy();
    expect(document.getElementById(describedBy!)).not.toBeNull();
    expect(document.getElementById(describedBy!)!.textContent).toContain("Alt+Arrow");
    await m.unmount();
  });

  // A band whose config resolves to no buttons is a legitimate narrowing (`resolveBubbleButtons`).
  // The handle still renders, so the click has to be refused.
  describe("a band with no configured actions", () => {
    /** The default config narrowed to one band-less action, per
     * `table-handle-actions.ts`'s `resolveBubbleButtons` docstring. */
    const NO_BAND_ACTIONS: EditorMenusConfig = {
      ...editorMenus,
      table: { ...editorMenus.table, edit: ["mergeOrSplit"] },
    };

    it("refuses the click instead of announcing a bubble it will not render", async () => {
      const m = await mountHandles(NO_BAND_ACTIONS);
      pointerMove(60, 30);
      await Promise.resolve();
      expect(handleButtons()).toHaveLength(2);
      const rowHandle = handleButtons()[0]!;
      rowHandle.click();
      await Promise.resolve();
      // The whole point: no bubble, so nothing may claim to own one.
      expect(bubble()).toBeNull();
      expect(rowHandle.getAttribute("aria-expanded")).not.toBe("true");
      expect(rowHandle.hasAttribute("aria-controls")).toBe(false);
      // And no half-open overlay: the handles still follow the pointer, so a
      // move to the other row re-renders them rather than being ignored by the
      // `if (openHandle) return` gate an accepted-but-unrenderable open left.
      pointerMove(60, 10);
      await Promise.resolve();
      expect(handleButtons()).toHaveLength(2);
      await m.unmount();
    });
  });

  it("hands focus back to the document when a scroll dismissal unmounts the bubble", async () => {
    // A wheel scroll closes the bubble through `closeBubble()` and must hand the caret back, as the
    // keyboard paths do.
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    handleButtons()[0]!.click();
    await Promise.resolve();
    const action = bubbleButtons()[0]!;
    action.focus();
    bubble()!.dispatchEvent(new Event("focusin", { bubbles: true }));
    expect(bubbleFocused()).toBe(true);
    window.dispatchEvent(new Event("scroll"));
    await Promise.resolve();
    expect(bubble()).toBeNull();
    // `deferDocumentRefocus` reclaims one microtask later.
    await Promise.resolve();
    await Promise.resolve();
    expect(m.chain.focus).toHaveBeenCalled();
    await m.unmount();
  });

  // `is-below` and `top` are one decision: `.ed-bubble` is `translate(-50%, -100%)`, so `top` is
  // the bubble's bottom edge, and `.is-below` makes it the top edge. The composition is what is
  // asserted, so that the two arms cannot be swapped. See docs/details/editor-placement.md § "The
  // flip threshold and the epsilon".
  describe("bubble placement: below/top compose against the CSS transform", () => {
    /** The painted span of the bubble, derived the way the stylesheet does. */
    function paintedSpan(el: HTMLElement, height: number): { top: number; bottom: number } {
      const top = Number.parseFloat(el.style.top);
      return el.classList.contains("is-below")
        ? { top, bottom: top + height }
        : { top: top - height, bottom: top };
    }

    async function openAt(handleIndex: number, handleTop: number) {
      const m = await mountHandles();
      pointerMove(60, 30);
      await Promise.resolve();
      const handle = handleButtons()[handleIndex]!;
      // `openRect` is the handle button's own rect, read on click.
      const restore = withRects(
        [handle],
        [{ top: handleTop, bottom: handleTop + 24, left: 0, right: 24 } as DOMRect],
      );
      handle.click();
      await Promise.resolve();
      return {
        b: bubble()!,
        handleTop,
        restore,
        async done() {
          restore();
          await m.unmount();
        },
      };
    }

    it("places the bubble ABOVE the handle when there is room above", async () => {
      // Room above, so no flip: `top` is the bubble's bottom edge and must be above the handle.
      const { b, handleTop, done } = await openAt(0, 400);
      try {
        expect(b.classList.contains("is-below")).toBe(false);
        const span = paintedSpan(b, 210);
        expect(span.bottom).toBeLessThanOrEqual(handleTop);
        expect(span.top).toBeLessThan(handleTop);
      } finally {
        await done();
      }
    });

    it("the measure effect re-runs when the button SET changes, not only on open", () => {
      // A swapped `menus` changes the pill's size only. A shape fence, because a plain accessor
      // prop is not reactive here: the button set must reach the effect of `createBubbleSize`,
      // which reads it.
      const readCode = (...segments: string[]) =>
        blankSourceComments(readSource(resolve(import.meta.dirname, ...segments)));
      const controller = readCode("..", "state", "table-bubble.svelte.ts");
      expect(controller).toMatch(/contentKey: \(\) => opts\.contentKey\?\.\(\)/);
      const size = readCode("..", "state", "bubble-size.svelte.ts");
      expect(size).toMatch(/contentKey = \$derived\(opts\.contentKey\(\)\)/);
      expect(size).toMatch(/track\(contentKey\);[\s\S]*?followSize\(el,/);
      expect(readCode("..", "state", "table-surface.svelte.ts")).toMatch(
        /createTableBubble\(\{[^}]*\bcontentKey\b[^}]*\}\)/,
      );
      expect(readCode("..", "state", "table-band.svelte.ts")).toMatch(
        /createTableSurface\(options, \(\) => bubbleButtons\)/,
      );
    });

    it("places the bubble BELOW the handle when there is no room above", async () => {
      // Near the top the bubble flips: `top` is its top edge and must be below the handle.
      const { b, handleTop, done } = await openAt(0, 4);
      try {
        expect(b.classList.contains("is-below")).toBe(true);
        const span = paintedSpan(b, 210);
        expect(span.top).toBeGreaterThanOrEqual(handleTop + 24);
      } finally {
        await done();
      }
    });
  });
});

describe("the focus latch cannot outlive the buttons it describes", () => {
  // `blur` does not reliably fire when a focused element is removed, so every teardown goes through
  // `clearHandles()`, and `dropHandles` releases the latch. A SHAPE fence: once every removal is
  // focus-aware, the latched state cannot be reached from a test. It fails for a new
  // `dropHandles()` call on a teardown arm, or for a `dropHandles` without the release. See
  // docs/details/editor-tables-handles.md § "Handle set vs preview band".
  const strip = (src: string) =>
    src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/<!--[\s\S]*?-->/g, "");
  const componentCode = strip(
    readSource(resolve(import.meta.dirname, "..", "state", "table-band.svelte.ts")),
  );
  // The drag store ends a move through the component's callbacks, so both files are walked. The
  // function names are unique across the two.
  const dragCode = strip(
    readSource(resolve(import.meta.dirname, "..", "state", "band-drag.svelte.ts")),
  );
  const code = `${componentCode}\n${dragCode}`;

  function bodyOf(name: string): string {
    const start = code.indexOf(`function ${name}(`);
    expect(start, `${name} exists`).toBeGreaterThan(-1);
    const params = code.indexOf("(", start);
    let depth = 0;
    let close = -1;
    for (let i = params; i < code.length; i++) {
      if (code[i] === "(") depth++;
      else if (code[i] === ")" && --depth === 0) {
        close = i;
        break;
      }
    }
    expect(close, `${name}'s signature closes`).toBeGreaterThan(-1);
    let braces = 0;
    // Sliced from the declaration, so that `indexOf` cannot match an earlier occurrence.
    for (let i = code.indexOf("{", close); i < code.length; i++) {
      if (code[i] === "{") braces++;
      else if (code[i] === "}" && --braces === 0) return code.slice(start, i + 1);
    }
    throw new Error(`unterminated ${name} body`);
  }

  it("drops the latch inside dropHandles, where the buttons actually go away", () => {
    const drop = bodyOf("dropHandles");
    // With the handles cleared none can be focused, so the latch is released, after the clear.
    const cleared = drop.indexOf("handles = [];");
    expect(cleared, "the handles are cleared").toBeGreaterThan(-1);
    // The release is the key going to `null`.
    const released = drop.indexOf("focusedHandleKey = null;");
    expect(released, "the latch is released").toBeGreaterThan(cleared);
  });

  it("releases the latch on window blur, BEFORE the guarded clear", () => {
    // On window blur the handle's `focusout` may never arrive, and `clearHandles` refuses while
    // latched.
    const blur = bodyOf("onWindowBlur");
    const released = blur.indexOf("focusedHandleKey = null;");
    expect(released, "the latch is released").toBeGreaterThan(-1);
    expect(released, "and before the guarded clear").toBeLessThan(blur.indexOf("clearHandles();"));
  });

  it("routes EVERY teardown arm through the focus-aware clearHandles", () => {
    // `dropHandles` is the unguarded verb. The direct calls that may remain are inside
    // `clearHandles`, `onHandleFocusOut`, the drag's `release` abort and the two exits of a move
    // (`releaseAfterMove`, `resumeBand`), so they are counted. The declaration is excluded from the
    // count.
    const direct = code.match(/(?<!function )\bdropHandles\(\)/g) ?? [];
    expect(direct.length, "only the intended call sites remain").toBe(6);
    // The count means something only if the drag store is handed the real `dropHandles` and
    // `resumeBand`.
    expect(componentCode, "the drag is handed the real teardown").toMatch(
      /createBandDrag\(\{[\s\S]*?\bdropHandles,[\s\S]*?\bresumeBand,/,
    );
    // The keyboard move delegates to `commitDrop`, which has the catch. Its exit differs:
    // `resumeBand`, because reclaiming the caret would unmount the pressed button.
    expect(bodyOf("moveByKeyboard")).toContain("commitDrop(");
    expect(bodyOf("moveByKeyboard")).toContain("tableEl, true);");
    expect(bodyOf("onHandleFocusOut")).toContain("dropHandles();");
    expect(bodyOf("release")).toContain("dropHandles();");
    expect(bodyOf("release")).toContain("focusDocument();");
    expect(bodyOf("releaseAfterMove")).toContain("if (keepBand)");
    expect(bodyOf("releaseAfterMove")).toContain("dropHandles();");
    expect(bodyOf("releaseAfterMove")).toContain("focusDocument();");
    expect(bodyOf("resumeBand")).toContain("focusedHandleKey = null;");
    expect(bodyOf("resumeBand")).toContain("button.focus();");
    const clear = bodyOf("clearHandles");
    expect(clear).toContain("if (handleFocused()) return;");
    expect(clear).toContain("dropHandles();");
  });

  it("never calls dropHandles from a handler that could strand a focused button", () => {
    // The two arms by name: `onPointerMove`'s disabled branch and the handles/bubble effect.
    expect(bodyOf("onPointerMove")).not.toContain("dropHandles()");
    expect(code).not.toContain("untrack(dropHandles)");
    expect(code).toContain("untrack(clearHandles)");
  });
});
