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
import { editorMenus, type EditorMenusConfig } from "../editor-menus";
import { readSource } from "../testing/read-source";

// The component is thin glue over table-handles.ts (whose math is pinned in
// table-handles.dom.test.ts): pointermove → computeHandles → handle buttons, a
// handle click opens the bubble, a handle DRAG reorders the band, and a bubble
// action dispatches band commands to the command wrappers (with the handle's
// index) while the rest go through the runAction registry path. These tests pin
// that wiring with stubbed rects, the same idiom as the table-handles tests.
//
// `@tiptap/pm/tables` is the MOVE dispatch, and what the component owns is the
// gesture — press, threshold, drop target, teardown — so its two commands are
// replaced and asserted on.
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
  runAction: ReturnType<typeof vi.fn>;
  /** The live-region seam `Editor.svelte` wires to `bubble.announce`. */
  announce: ReturnType<typeof vi.fn>;
  editor: Editor;
  chain: Record<string, ReturnType<typeof vi.fn>> & { run: ReturnType<typeof vi.fn> };
  component: { focusCaretHandle: () => boolean };
  /** Set `.el = null` to simulate the caret leaving the table. */
  cellRef: { el: HTMLTableElement | null };
};

/** Mount the component with a 2×3 table as the caret's cell context.
 *
 * `editor` is the component's ONE editor input (there is no getter prop beside
 * it), and it is what the subscription effect tracks — a bare accessor would
 * not re-run when the async tiptap instance resolves. `menus` overrides the
 * menu config, for the arms that are about the CONFIG rather than the pointer. */
async function mountHandles(
  menus?: EditorMenusConfig,
  /** The registry dispatcher's answer, for the cases about a HOST action's
   * lifetime rather than about which arm dispatched. */
  runActionImpl?: (id: string) => boolean | void | Promise<boolean>,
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
  const runAction = vi.fn(runActionImpl);
  const announce = vi.fn();
  const cellRef: Mount["cellRef"] = { el: table };
  const { editor, chain } = makeEditor(cellRef);
  const props = {
    editor,
    runAction,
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
    runAction,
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

/** One animation frame. The handle HOVER/FOCUS preview is coalesced to a frame
 * (a leave+enter pair in one frame used to repaint the band twice, with the
 * intermediate band visible for a paint), so its write lands here rather than
 * in the same microtask. The pointer-move preview is not coalesced and is still
 * synchronous. */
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
    // A finger over a table emits a move per frame while the capture `scroll`
    // listener clears the band for the same frame, so the hover path rebuilt
    // the set and the preview dozens of times a second — two forced layouts
    // apiece — for geometry the scroll discarded.
    const m = await mountHandles();
    const cell = document.body.querySelector("td")!;
    const e = new Event("pointermove", { bubbles: true }) as PointerEvent;
    Object.defineProperty(e, "target", { value: cell });
    Object.assign(e, { clientX: 60, clientY: 30, pointerType: "touch" });
    window.dispatchEvent(e);
    await Promise.resolve();
    expect(handleButtons(), "no band for a finger").toHaveLength(0);
    expect(document.body.querySelector(".tbl-preview")).toBeNull();

    // A mouse move at the SAME point still builds one, so the gate is about the
    // pointer's TYPE and not about where it is.
    pointerMove(60, 30);
    await Promise.resolve();
    expect(handleButtons()).toHaveLength(2);
    await m.unmount();
  });

  it("ignores a window `pointercancel` with no gesture armed", async () => {
    // The listener is on the WINDOW, so it sees every cancelled pointer on the
    // page — a touch scroll, a host widget losing capture. The guard used to
    // read `if (drag && …)`, so the no-drag case fell through to
    // `clearHandles()` and dropped a caret-derived band on a cancel that had
    // nothing to do with this surface (and left the hover claim set, which
    // suppresses the caret path afterward).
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
    // The handle sits under the pointer at the band's own edge, so a tip would
    // paint over the preview band the same hover just started. `data-tip` is the
    // module's whole tooltip channel (the store finds its anchor with
    // `closest('[data-tip]')`), so its absence here — rather than a CSS override —
    // is what keeps the surface label-free.
    const m = await mountHandles();
    pointerMove(60, 30);
    await Promise.resolve();
    const handles = handleButtons();
    expect(handles).toHaveLength(2);
    for (const handle of handles) {
      expect(handle.hasAttribute("data-tip"), "no tooltip anchor on a handle").toBe(false);
      // The accessible NAME stays: it is how the control is announced.
      expect(handle.getAttribute("aria-label")).toMatch(/^(Row|Column) \d+ actions$/);
      // The popup promise, deliberately WITHOUT `aria-haspopup`: the bubble is a
      // `role="toolbar"`, and `aria-haspopup` has no `toolbar` value — `dialog`
      // would promise a role the surface does not render. `aria-expanded` +
      // `aria-controls` is the pair a toolbar popup can honestly announce.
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
    // …and it is STYLED as a drop, not as the hover hint: the tint alone did
    // not distinguish "you are over this band" from "this band is moving
    // here", which is the whole feedback a drag has. The carried handle is
    // marked too — the pointer left it on the first move, so `:hover` alone
    // could not keep it looking held — and only that one.
    expect(band.classList.contains("is-drop")).toBe(true);
    // …and the destination is ANNOUNCED as it changes. The drop tint is the
    // only feedback the gesture has, and it is a painted div, so without a
    // live-region sentence a screen-reader user can start a reorder and never
    // learn where it is aimed — only where it ended up. One sentence per band
    // crossed, so it reads as a position rather than a stream.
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
    // 1-based handle index 2 → 0-based from 1; target row 1 → to 0. The moved
    // DOM invalidates the mounted band, so the overlay goes away — and the
    // commit is CONFIRMED: a successful drop is otherwise unobservable to a
    // screen-reader user, who never sees the row change place.
    expect(handleButtons()).toHaveLength(0);
    // The destination first (the drag's own preview), then the outcome.
    expect(m.announce.mock.calls.map(([message]) => message)).toEqual(["Row 1", "Row moved."]);
    await m.unmount();
  });

  it("keeps the band when Tab moves focus from one handle to the other", async () => {
    // THE MUTATION THIS GUARDS: dropping the `relatedTarget` check in
    // `onHandleFocusOut`. Tab is the one gesture where `focusout` and `focus`
    // are ONE move — the browser reports the handle it is leaving BEFORE
    // focusing the next one — so an unconditional drop unmounts the button
    // that is about to receive focus. The button then vanishes under the
    // focus ring (focus to `<body>`, and the next Tab restarts at the top of
    // the page), and because a REMOVED element does not reliably fire focus
    // events, the `handleFocused` latch can stay true for the rest of the
    // component's life — which makes `clearHandles` a permanent no-op.
    const m = await mountHandles();
    pointerMove(60, 30); // inside row 2, col 2
    await Promise.resolve();
    const row = handleButtons().find((b) => b.classList.contains("tbl-handle--row"))!;
    const column = handleButtons().find((b) => b.classList.contains("tbl-handle--col"))!;

    row.focus();
    await Promise.resolve();
    expect(handleButtons()).toHaveLength(2);

    // The browser's Tab: the focusout names where focus is going, then the
    // next handle takes it. Dispatched as `focusout`, not `blur`: `blur`
    // carries `relatedTarget` in Chromium only, so the handler listens for
    // the bubbling event whose `relatedTarget` every engine defines — and
    // `bubbles: true`, because Svelte DELEGATES `focusout` to the root and a
    // non-bubbling dispatch would never reach the listener (a real browser
    // always bubbles it).
    row.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: column }));
    column.focus();
    await Promise.resolve();

    expect(handleButtons()).toHaveLength(2);
    expect(document.activeElement).toBe(column);
    await m.unmount();
  });

  it("a scroll mid-drag ends the gesture instead of reporting a failure", async () => {
    // THE MUTATION THIS GUARDS: dropping `bandDrag.end()` from
    // `onWindowScrollOrResize`. A scroll (or a resize) tears the overlay down
    // while the gesture was still armed, so `handlesTableEl` went null with
    // `drag.activated` true — and the eventual release took the null-table
    // branch and announced "Action could not be completed" for a drag the
    // scroll had already cancelled, which reads to the user as a failed move.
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
    // THE MUTATION THIS GUARDS: dropping `pointerId` from the drag record (or
    // the comparison in the drag's `move`/`release`). The transport is
    // WINDOW-level, so without ownership EVERY pointer moves the drop band and
    // every `pointerup` commits it — and on a touchscreen a two-finger scroll
    // is two pointers, so scrolling a table could reorder a row.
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
    // The defect: `onPointerMove` had ONE exit for two conditions —
    // `if (!ed || openHandle) return;` — and the `!ed` half was the only
    // teardown-free arm on the path. `handles` and `preview` stayed mounted at
    // frozen `position: fixed` coordinates over arbitrary content, and nothing
    // left removed them: the `selectionUpdate` subscription returns early on
    // `!ed` too, and a scroll or resize is not guaranteed.
    //
    // Reachable through the `internals` seam, where a host owns the tiptap
    // instance, tears it down and rebuilds it while the pointer rests on a
    // table. `openHandle` keeps its own exit: freezing while a band is open is
    // deliberate, and the two must not be collapsed back into one `return`.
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
        runAction: vi.fn(),
        announce: vi.fn(),
      },
    });
    try {
      // `<svelte:window>` registers its listeners in an effect, so the window
      // the handler is live in is the one after a flush — the same reason
      // `mountHandles` is `async` and every caller awaits it.
      await Promise.resolve();
      pointerMove(60, 30);
      await Promise.resolve();
      expect(handleButtons()).toHaveLength(2);
      expect(document.body.querySelector(".tbl-preview")).not.toBeNull();

      // The host tears the instance down under a resting pointer. `isDestroyed`
      // is how that reads through the component's liveness seam (`liveEditor`) —
      // the prop still holds the object, and a destroyed instance must read as
      // "no editor" rather than as a state snapshot.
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
    // The container gate is a `window`-bound listener, so inside a shadow
    // root `e.target` arrives as the shadow HOST. The container is inside
    // that root, so the gate's bare `contains(e.target)` was false for every
    // in-editor move and `dropHandles()` ran on all of them — the handles
    // simply never appeared in this topology, silently.
    //
    // The real dispatch (rather than `pointerMoveAt`, which defines `target`
    // by hand) is the point: retargeting is the browser's doing, and a
    // stubbed target is a value a window listener never sees.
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
        runAction: vi.fn(),
        getContainerEl: () => container,
        announce: vi.fn(),
      },
    });
    try {
      // `<svelte:window>` registers its listeners in an effect, so the
      // window in which the handler is live is the one after a flush — the
      // same reason `mountHandles` is `async` and every caller awaits it.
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
    // The shipped wiring, and the reason the gate needed the overlay half:
    // `Editor.svelte` renders `TableHandles` as a SIBLING of the
    // `.tiptap-editor` div it binds as `getContainerEl`, so `container
    // .contains(handleButton)` is false for every handle. A gate that only
    // asked "is the pointer inside the container" therefore answered NO for
    // the handles themselves, ran `dropHandles()`, and unmounted the button
    // the pointer was reaching — a click never landed, so the row/column
    // bubble was unopenable by mouse (and by tap, which shares this
    // handler on `onpointerdown`).
    //
    // The container is a real element holding only the table, and the
    // component is mounted on the body, exactly as the two are arranged in
    // `Editor.svelte`.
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
        runAction: vi.fn(),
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
    // The gate above has to use `clearHandles()`, not `dropHandles()`.
    //
    // This arm is a LEAVE action, and it was the one pointer-teardown arm of
    // the five that skipped the `handleFocused` guard the other four route
    // through — so it unmounted the button a keyboard user was standing on.
    // Handles materialise from `syncHandlesFromCaret`, so no pointer is needed
    // to get one: caret in a table, Tab onto the row handle, then move the
    // mouse anywhere off `.tiptap-editor` and focus drops to `<body>`, with
    // the next Tab restarting from the top of the document.
    //
    // The bubble's `deferDocumentRefocus` reclaim does not save it:
    // `bubbleFocused` is driven by the BUBBLE's own focusin/focusout, and a
    // handle is the bubble's SIBLING, not a descendant.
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
        runAction: vi.fn(),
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
    // Pointer wanders below the table while the caret is still inside:
    // handles persist on purpose (no pointerleave reset — the component
    // comment pins that; only caretCellInfo's null owns the reset).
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
    // The band-aware path: tableHandleCommands.addRowAfter(editor, 2, tableEl)
    // — it must NOT fall through to the registry dispatcher.
    expect(m.chain.addRowAfter).toHaveBeenCalledTimes(1);
    expect(m.runAction).not.toHaveBeenCalled();
    // Bubble closes after acting.
    expect(bubble()).toBeNull();
    await m.unmount();
  });

  it("header toggles dispatch band-aware (handle band, not registry); delete-table stays registry", async () => {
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
    expect(m.runAction).not.toHaveBeenCalled();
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
    expect(m.runAction).not.toHaveBeenCalledWith("deleteTable");
    expect(bubble()).toBeNull();
    await m.unmount();
  });

  it("a host action that settles after unmount writes nothing", async () => {
    // THE MUTATION THIS GUARDS: `act`'s teardown after its `await`. `act` is
    // floated with `fireAndForget`, so its continuation outlives the component:
    // a clipboard permission prompt or a slow host action that refuses after the
    // editor unmounted used to run `decline()` → `announce` + `closeBubble` +
    // `clearHandles` + `focusDocument` — and `focusDocument` resolves the LIVE
    // `editor` prop, so on a remount it pulled the caret into an instance this
    // continuation was never talking to.
    let settle!: (ok: boolean) => void;
    const pending = new Promise<boolean>((resolve) => (settle = resolve));
    const m = await mountHandles(undefined, () => pending);
    pointerMove(60, 30);
    await Promise.resolve();
    handleButtons()[0]!.click();
    await Promise.resolve();
    // 'Delete table' is the registry arm, not a band command.
    const buttons = bubbleButtons();
    buttons[buttons.length - 1]!.click();
    await Promise.resolve();
    await m.unmount();
    m.announce.mockClear();
    settle(false);
    await Promise.resolve();
    await Promise.resolve();
    expect(m.announce, "a torn-down surface says nothing").not.toHaveBeenCalled();
  });

  it("a DECLINED band action still tears the bubble down, and says why", async () => {
    // The regression. `act` had two dispatch arms and both `return`ed on a
    // decline BEFORE `closeBubble()` / `clearHandles()` / `focusDocument()`.
    //
    // The band arm was the worse of the two, because `false` is that path's
    // DOCUMENTED NORMAL answer — "false = stale band". So pressing a row action
    // on a band deleted under the open bubble left the bubble mounted,
    // `aria-expanded="true"` on the trigger, `aria-controls` still pointing at
    // it, `focusDocument()` skipped, and — the band path never reaches
    // `settleActionResult` — no log and no failure message at all. Only an
    // outside press, a scroll or a `selectionUpdate` recovered it.
    //
    // The stale band is produced the same way the sibling tests produce a stale
    // caret: delete the row out from under the open bubble between the click
    // that opens it and the click that acts on it.
    //
    // A declining branch is a USER-FACING outcome: the bar announces it, and
    // the DEV log is a developer-facing second copy. See
    // docs/details/editor-accessibility.md § "Every dispatch surface that can
    // decline says so, or says nothing at all".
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

    // `console.error`, not `warn`: the decline goes through
    // `reportDegradation`, the module's ONE reporting seam, which prefixes
    // `Editor: ` and DEV-gates. The message it carries deliberately has no
    // prefix of its own, because the seam adds it.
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

      // The teardown ran: no stranded bubble…
      expect(bubble(), "the bubble is gone").toBeNull();
      // …and no stranded handle bar. Asserted on the LIVE document rather
      // than on `rowHandle`'s attributes, because `clearHandles()` unmounts
      // these buttons — reading an attribute off the detached node would
      // report whatever it last had, which is true of the broken code too.
      expect(handleButtons(), "the handles are gone").toHaveLength(0);
      // And it is discoverable — the one thing the old shape could not offer.
      expect(warn, "the decline is logged").toHaveBeenCalled();
      // …and ANNOUNCED, which is the half the DEV log cannot do. The log is a
      // breadcrumb for a developer; in production the user got a bubble that
      // vanished with no word at all, on a path whose `false` is the DOCUMENTED
      // NORMAL answer for a stale band. `ContextBubble#runBubbleAction` has
      // always announced its declines, and this is the one dispatch path that
      // could not reach that ladder.
      expect(m.announce, "the decline reached the polite live region").toHaveBeenCalledWith(
        "Action could not be completed",
      );
    } finally {
      warn.mockRestore();
      await m.unmount();
    }
  });

  it("a pointerdown on a HANDLE is not treated as an outside press", async () => {
    // The document-level capture listener must go through
    // `composedElementFromEvent`. A raw `e.target` is retargeted to the
    // shadow HOST for an editor inside a shadow root, so `closest()` never
    // matched and every press on a handle closed the bubble it was aiming.
    // Simulated here by giving the event a `composedPath()` whose first
    // element is the handle while `target` is a foreign ancestor.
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
    // The reclaim goes through `focusDocument`, which reads `activeEditor()`
    // like every other editor touchpoint in the file. A bare accessor read
    // would be the trap this covers: the subscription effect is armed from the
    // `editor` prop, so a close reached with the prop resolved must hand focus
    // back rather than dropping it on `<body>`.
    // See docs/details/editor-focus.md § "Reactivity: the accessor a surface
    // hands over".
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
    // A mouse click leaves focus on the handle, outside the bubble: unclaimed, the press
    // closed a kit dialog around the editor and left the bubble to die with it.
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
    const m = await mountHandles(undefined, undefined, wrap);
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
    // The two writers of the band table, and the policy that settles them.
    //
    // The pointer is over table B; the caret is in table A. A selection
    // update — a keystroke — used to rewrite the band table with the CARET's
    // table, so the handles jumped to A while the pointer was still on B and
    // stayed there until the next pointermove. The handle click then opened
    // the band bubble against A, not the table under the pointer.
    //
    // The policy is stated in docs/details/editor-tables.md: "the band
    // follows the HOVERED table, with the caret's table as the fallback".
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
    // The polarity contract. `targetBandRect` returns null for a handle
    // whose row is gone (deleted, or an index past the grid), and every
    // writer must treat that as "clear the preview". The handle-focus
    // writer that SKIPS a null band keeps painting the previous row's
    // rect, so a keyboard user who tabbed onto a handle and then deleted
    // that row was left with a translucent band over nothing.
    const m = await mountHandles();
    pointerMove(60, 30); // row 2, col 2
    await Promise.resolve();
    expect(document.body.querySelector(".tbl-preview")).not.toBeNull();

    const rowHandle = handleButtons()[0]!;
    expect(rowHandle.getAttribute("aria-label")).toBe("Row 2 actions");
    rowHandle.dispatchEvent(new Event("focus", { bubbles: false }));
    await nextFrame();
    expect(document.body.querySelector(".tbl-preview")).not.toBeNull();

    // Delete row 2 underneath the still-rendered handle. The handle set is
    // not recomputed here, so the handle still claims index 2 while
    // `targetBandRect` can no longer resolve it.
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
    // The regression: the handle buttons are ordinary tab stops, so the
    // pointer path's `clearHandles()` could unmount the focused one and drop
    // focus to <body> with nothing to fall back to. Tab onto a handle, then
    // move the pointer somewhere that is not a table.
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
    // The regression: a move re-renders the handle set (the index is part of
    // the element key), so the button that was pressed is unmounted — and the
    // pointer's teardown then reclaimed the caret, which left `Alt+Arrow`
    // working exactly once and the handles gone after it.
    //
    // The pointer is left RESTING on the table here on purpose: that is the
    // case the caret path yields to, and the one where a naive rebuild would
    // keep the pre-move set.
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
    // The latch: `pointerOverTable` is reset by the two arms that resolve "no
    // table", but the arms that tear the band down for another reason — the
    // editor going away, the pointer leaving the container — left it `true`. A
    // stale `true` makes `onHandleFocusOut` skip `dropHandles`, so the frozen band
    // stayed after the keyboard user tabbed off it.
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
        runAction: vi.fn(),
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
    // The latch guarded clearing, not REPLACEMENT. `syncHandlesFromCaret` and
    // `onPointerMove` wrote `handles = computeHandles(...)` directly, so a new
    // set that dropped the focused handle's `{#each}` key unmounted the button
    // the keyboard user was standing on — focus to `<body>`, and (because
    // `blur` need not fire for a removed element) a latch stuck true forever,
    // which made every later `clearHandles` a no-op.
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
    // `scroll` does not bubble but it DOES capture, so the window listener saw
    // every scroller in the document — a panel, the `/` palette's list, the
    // toolbar's own horizontal overflow — and tore the overlay down while the
    // table had not moved. Only the page and the editor's own scroller count.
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
        runAction: vi.fn(),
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
    // The group carries the instruction as a DESCRIPTION, and the id is
    // allocated post-mount by `createFormIds` — so this is the assertion that
    // fails when that allocation is read once at init instead of derived: both
    // attributes then render `undefined` and a fence comparing them to each
    // other would pass on the tautology.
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

  // A band whose config resolves to NO buttons is the one `resolveBubbleButtons`
  // documents as a legitimate host narrowing (`menus.table.edit` carrying only a
  // band-LESS action, so neither band has a row). The handle still renders —
  // `menus.table.event` is still `handle` — so the click has to be REFUSED.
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
    // The keyboard paths (Escape, a band action) already reclaim focus; a
    // wheel scroll or a scrollbar drag went through the same `closeBubble()`
    // and left the caret on <body> with the bubble gone.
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

  // `below` and `top` are ONE placement decision split across a prop and a
  // style, and the stylesheet is what says which edge of the bubble `top`
  // names: `.ed-bubble` is `translate(-50%, -100%)` (so `top` is the bubble's
  // BOTTOM edge — it hangs upward) and `.ed-bubble.is-below` is
  // `translate(-50%, 0)` (so `top` is the TOP edge — it hangs downward).
  // `.tbl-bubble` overrides only z-index/padding, so the pairing is inherited.
  //
  // `placement.dom.test.ts` pins `bubbleFlipFor` and `TableHandles.dom.test.ts` pins
  // the flip flag, but nothing pinned the COMPOSITION — and the two arms were
  // swapped, so the flip achieved the opposite of its purpose: with `below`
  // the bubble's top edge sat 4px above the handle and covered the table band
  // its own actions target, and without it the bubble hung up from a point
  // below the handle. `ContextBubble` is the reference pairing (below ⇒
  // `anchor.y + gap`, i.e. below the anchor). See
  // docs/details/editor-placement.md § "The flip threshold and the epsilon".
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
      // Room above (viewport is 768 in jsdom, bubble constant is 210), so
      // `bubbleFlipFor` returns false. Not-below means `top` names the
      // bubble's BOTTOM edge, which must land above the handle's top edge —
      // never below it.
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
      // The defect: the effect's dependencies were `{openHandle, openRect,
      // bubbleEl}`, and none of those move when `menus` — a live swappable
      // prop (`types.ts`) — resolves to a different button set through the
      // `bubbleButtons` `$derived`. So `bubbleWidth` kept the OLD width
      // (`clampCenter` then clamps a pill the bubble no longer has) and
      // `measuredBelow` kept a flip decision made for the old height.
      // `ContextBubble` already solves this with `observeSize` + `contentKey`.
      //
      // **A shape fence, deliberately.** The behavioural version needs a
      // `$state`-backed `menus` in the harness, and a plain accessor prop is
      // not reactive in the way a host's computed config is — so a test written
      // that way would fence the stub rather than the component, which is the
      // trap `audit-lessons §16` names. The construct here is readable from the
      // source and is what the rule is actually about; the mutation that breaks
      // it is deleting the `contentKey` read or the `observeSize` wrapper.
      //
      // The effect lives in the shared controller now, so the fence is a PAIR:
      // the controller reads the key inside its effect, and this component is
      // the one that hands it the button set. Either half alone is satisfied
      // by a surface that never passes a key.
      const readCode = (...segments: string[]) =>
        blankSourceComments(readSource(resolve(import.meta.dirname, ...segments)));
      const controller = readCode("..", "state", "table-bubble.svelte.ts");
      expect(controller).toMatch(/track\(opts\.contentKey\?\.\(\)\);/);
      expect(controller).toMatch(/observeSize\(node, \(\) => \{/);
      expect(controller).toMatch(/if \(rect\) measure\(node, rect\)/);
      expect(readCode("TableHandles.svelte")).toMatch(/contentKey:\s*\(\)\s*=>\s*bubbleButtons/);
    });

    it("places the bubble BELOW the handle when there is no room above", async () => {
      // Near the top of the viewport: `bubbleFlipFor` flips to below.
      // Below means `top` names the bubble's TOP edge, which must land below
      // the handle's bottom edge — never above it.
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
  // `handleFocused` was reset by exactly ONE event — `onblur` on a handle button
  // — and `blur` does not reliably fire when the focused element is REMOVED. Any
  // route that emptied `handles` while a handle held focus therefore left the
  // latch true for the rest of the component's life: `clearHandles()` became a
  // permanent no-op, stale handles stayed mounted at frozen `position: fixed`
  // coordinates, and every later pointer teardown was refused.
  //
  // This is a SHAPE fence, and that is the point rather than a compromise. The
  // behavioural consequence is only reachable THROUGH the defect: once every
  // removal route is focus-aware, the focused button is never removed, so no
  // test can drive the component into the latched state and then observe the
  // latch release. A behavioural test here would either pass against the broken
  // code or be unreachable against the fixed code — the module's own rule is
  // that a rule with no observable consequence needs a fence on its SHAPE.
  //
  // The mutation that must fail this: reintroducing a `dropHandles()` call on
  // either teardown arm, or deleting the release from `dropHandles`. See
  // docs/details/editor-tables.md § "Handle set vs preview band".
  // Comments stripped first, so prose naming a call cannot satisfy the match.
  const strip = (src: string) =>
    src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/<!--[\s\S]*?-->/g, "");
  const componentCode = strip(readSource(resolve(import.meta.dirname, "TableHandles.svelte")));
  // The reorder gesture lives in its own store and ends a move through callbacks
  // the component hands it, so the teardown discipline spans BOTH files: the
  // walked text is their concatenation. The function names are unique across the
  // pair, which is what lets `bodyOf` stay a single lookup.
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
    // Sliced FROM the declaration, not from 0: a slice that includes
    // everything before the function makes every `indexOf` inside it able
    // to match an earlier occurrence elsewhere in the file, which is how a
    // position assertion ends up comparing two unrelated lines.
    for (let i = code.indexOf("{", close); i < code.length; i++) {
      if (code[i] === "{") braces++;
      else if (code[i] === "}" && --braces === 0) return code.slice(start, i + 1);
    }
    throw new Error(`unterminated ${name} body`);
  }

  it("drops the latch inside dropHandles, where the buttons actually go away", () => {
    const drop = bodyOf("dropHandles");
    // After the handles are cleared there is by construction no button to be
    // focused, so the latch must not survive. Paren-matched on `handles = []`
    // rather than merely present: a release written BEFORE the clear would be
    // re-set by nothing but would also be the wrong order conceptually, and
    // the ordering is what a reader has to be able to trust.
    const cleared = drop.indexOf("handles = [];");
    expect(cleared, "the handles are cleared").toBeGreaterThan(-1);
    // The latch is the KEY now (`handleFocused` is derived from it), so the
    // release is the key going to `null` — the same invariant, one field.
    const released = drop.indexOf("focusedHandleKey = null;");
    expect(released, "the latch is released").toBeGreaterThan(cleared);
  });

  it("releases the latch on window blur, BEFORE the guarded clear", () => {
    // Window blur is the one exit where the focused handle's own `focusout`
    // may never arrive (app switch, a native dialog), and `clearHandles`
    // refuses while the latch is set — so without this release the teardown is
    // a no-op in exactly the state it exists for.
    const blur = bodyOf("onWindowBlur");
    const released = blur.indexOf("focusedHandleKey = null;");
    expect(released, "the latch is released").toBeGreaterThan(-1);
    expect(released, "and before the guarded clear").toBeLessThan(blur.indexOf("clearHandles();"));
  });

  it("routes EVERY teardown arm through the focus-aware clearHandles", () => {
    // The direct `dropHandles()` calls are what stranded the latch; `dropHandles`
    // is the low-level verb and `clearHandles` is the guarded one. Every arm
    // that removes handles on a pointer/effect path must name the guarded one.
    //
    // Counted rather than pattern-matched per arm, because the count IS the
    // claim: the direct calls that remain must all be inside `clearHandles`
    // itself, inside `onHandleFocusOut` (which has just been told focus left, so
    // the guard would refuse anyway — and whose second arm exists for exactly
    // that: it releases a band frozen under the latch), on the drag's
    // `release` abort (no editor, no table, no target: there is nothing to move), and on
    // the move's two exits in `releaseAfterMove`/`resumeBand`. A completed move
    // renames the buttons, so the stale set must go rather than be pinned by
    // the latch — and each exit answers the focus question for its own input
    // (the pointer reclaims the caret, the keyboard refocuses the handle).
    //
    // The DECLARATION matches the same pattern; excluding it keeps the number an
    // assertion about the discipline rather than about the spelling.
    const direct = code.match(/(?<!function )\bdropHandles\(\)/g) ?? [];
    expect(direct.length, "only the intended call sites remain").toBe(6);
    // The count only means something if the drag's exits ARE these verbs: a
    // store handed `clearHandles` (or a lambda around something else) would
    // escape the count while still tearing handles down. So the wiring is read
    // too — the component passes the real `dropHandles` and `resumeBand`.
    expect(componentCode, "the drag is handed the real teardown").toMatch(
      /createBandDrag\(\{[\s\S]*?\bdropHandles,[\s\S]*?\bresumeBand,/,
    );
    // The keyboard MOVE delegates to `commitDrop` rather than repeating its
    // body: the repeat had no catch, so a chunk failure on that path was
    // swallowed with nothing announced. What it does NOT share is the exit —
    // `keepBand` hands the band to `resumeBand`, because reclaiming the caret
    // there unmounted the button the user had just pressed.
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
    // Belt to the count above: the two arms the audit named, by name.
    // `onPointerMove`'s disabled branch and the handles/bubble effect arm.
    expect(bodyOf("onPointerMove")).not.toContain("dropHandles()");
    expect(code).not.toContain("untrack(dropHandles)");
    expect(code).toContain("untrack(clearHandles)");
  });
});
