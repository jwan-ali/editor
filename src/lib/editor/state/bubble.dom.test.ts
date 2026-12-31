/**
 */
import { createCaretTick } from "./caret-tick.svelte";
import { existsSync, readdirSync } from "node:fs";
import { blankSourceComments } from "../testing/fence-blank";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createBubbleState } from "./bubble.svelte";
import type { MenuId } from "./panel.svelte";
import { editorMenus } from "../menu-config";
import { readSource } from "../testing/read-source";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { applyLink } from "../link-commands";
import { SafeLink } from "../safe-link";

/**
 * A pointermove on a node inside the container, handled by a window listener DURING the dispatch:
 * `composedPath()` exists only then.
 */
function dispatchPointerMove(node: Node, handle: (e: PointerEvent) => void) {
  const capture = (e: Event) => handle(e as PointerEvent);
  window.addEventListener("pointermove", capture, { once: true });
  const e = new Event("pointermove", { bubbles: true, composed: true }) as PointerEvent;
  Object.defineProperty(e, "clientX", { value: 0 });
  Object.defineProperty(e, "clientY", { value: 0 });
  Object.defineProperty(e, "buttons", { value: 0 });
  node.dispatchEvent(e);
  window.removeEventListener("pointermove", capture);
}

function makeState(overrides: Record<string, unknown> = {}) {
  return createBubbleState({
    getEditor: () => null,
    getContainerEl: () => document.createElement("div"),
    getReadonly: () => false,
    getOpenMenu: () => null,
    getMenus: () => editorMenus,
    caretTick: createCaretTick(),
    closeOrphanPalettes: () => {},
    ...overrides,
  });
}

describe("context-menu state", () => {
  it("openContextMenu sets type and position", () => {
    const s = makeState();
    const el = document.createElement("a");
    el.setAttribute("href", "https://example.com");
    // jsdom returns a 0 rect, so the placement depends on MENU_ABOVE_FLIP_PX
    s.open("link", el);
    expect(s.current?.type).toBe("link");
    expect(s.current?.href).toBe("https://example.com");
    expect(s.current?.el).toBe(el);
  });

  it("openTableMenu declines a host config with no `edit` list instead of throwing", () => {
    // A host may configure a section without a list: opening must not throw after the native menu
    // has been eaten.
    const s = makeState({
      getMenus: () => ({ enabled: true, table: { event: "handle" } }),
    });
    expect(() => s.openTableMenu()).not.toThrow();
    expect(s.openTableMenu()).toBe(false);
    expect(s.current).toBeNull();
  });

  it("openTableMenu declines a non-array `edit` list too", () => {
    // The sibling shape of the same fault. `configuredIdList` is the ONE place
    // that knows the list must be an array.
    for (const edit of [null, undefined, "deleteRow", 7, {}]) {
      const s = makeState({
        getMenus: () => ({ enabled: true, table: { event: "handle", edit } }),
      });
      expect(() => s.openTableMenu(), String(edit)).not.toThrow();
      expect(s.openTableMenu(), String(edit)).toBe(false);
    }
  });

  it("openTableMenu declines when the editor throws from isActive", () => {
    // `isActive` throws on a destroyed instance, and this runs from a raw keydown, so the probe is
    // guarded.
    const s = makeState({
      getEditor: () =>
        ({
          isActive: () => {
            throw new Error("destroyed");
          },
        }) as unknown as Editor,
      getMenus: () => ({ enabled: true, table: { event: "handle", edit: ["mergeOrSplit"] } }),
    });
    expect(() => s.openTableMenu()).not.toThrow();
    expect(s.openTableMenu()).toBe(false);
    expect(s.current).toBeNull();
  });

  // An armed hover open must not replace a bubble that opened after it.
  it("an armed hover open does not replace a bubble that opened after it", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    });
    try {
      const container = document.createElement("div");
      document.body.appendChild(container);
      const link = document.createElement("a");
      link.setAttribute("href", "https://example.com");
      container.appendChild(link);
      const s = makeState({
        getContainerEl: () => container,
        getMenus: () => editorMenus,
      });
      // The pointer rests on the link: the hover arms for it.
      dispatchPointerMove(link, (e) => s.onWindowPointerMove(e, null));
      // A text bubble opens for a DIFFERENT element before the timer fires.
      const other = document.createElement("div");
      container.appendChild(other);
      s.open("text", other);
      expect(s.current?.type).toBe("text");
      vi.advanceTimersByTime(editorMenus.showDelay + 100);
      expect(s.current?.type, "the armed hover must not take the newer bubble over").toBe("text");
      s.destroy();
    } finally {
      vi.useRealTimers();
      document.body.replaceChildren();
    }
  });

  it("openContextMenu captures image src", () => {
    const s = makeState();
    const el = document.createElement("img");
    el.setAttribute("src", "/uploads/x.png");
    s.open("image", el);
    expect(s.current?.src).toBe("/uploads/x.png");
  });

  it("destroy is safe with no timers armed", () => {
    const s = makeState();
    expect(() => s.destroy()).not.toThrow();
  });

  it("destroy releases the bubble, its anchor and both form flags", () => {
    // `destroy()` clears the menu and the anchor node, since the returned handlers stay reachable.
    const s = makeState();
    const el = document.createElement("a");
    el.setAttribute("href", "https://example.com");
    s.open("link", el);
    s.link.open = true;
    s.imageAlt.open = true;
    // The four nodes `bind:this` would own, bound so that the assertions are not vacuous: a host
    // without a component runs no unmount teardown.
    s.el = document.createElement("div");
    s.link.input = document.createElement("input");
    s.link.textInput = document.createElement("input");
    s.imageAlt.input = document.createElement("input");
    // And the three typed drafts: a close keeps them, for `accumulate` mode, but a teardown
    // releases them. Each is written first.
    s.link.url = "https://draft.example";
    s.link.text = "Draft label";
    s.imageAlt.alt = "Draft alt text";
    s.destroy();
    expect(s.current).toBeNull();
    expect(s.el).toBeNull();
    expect(s.link.input).toBeNull();
    expect(s.link.textInput).toBeNull();
    expect(s.imageAlt.input).toBeNull();
    expect(s.link.open).toBe(false);
    expect(s.imageAlt.open).toBe(false);
    expect(s.link.hasLink).toBe(false);
    expect(s.link.url, "a typed URL does not outlive the form").toBe("");
    expect(s.link.text, "nor does a typed label").toBe("");
    expect(s.imageAlt.alt, "nor does a typed alt text").toBe("");
    // A late geometry refresh must be inert, not a live write.
    expect(() => s.reposition()).not.toThrow();
    expect(s.current).toBeNull();
  });

  it("a CLOSE keeps the drafts (the non-vacuity half of destroy releasing them)", () => {
    // `close()` keeps the drafts; only teardown releases them.
    const s = makeState();
    s.link.url = "https://draft.example";
    s.link.text = "Draft label";
    s.imageAlt.alt = "Draft alt text";
    s.close();
    expect(s.link.url, "a close keeps what the user typed").toBe("https://draft.example");
    expect(s.link.text).toBe("Draft label");
    expect(s.imageAlt.alt).toBe("Draft alt text");
    s.destroy();
  });

  it("refuses to open after destroy — the funnel and the openers latch", () => {
    // After `destroy()` no call may bring the store back: `setMenu` and each opener, which write
    // before reaching it, are latched.
    const s = makeState();
    const el = document.createElement("a");
    el.setAttribute("href", "https://example.com");
    s.destroy();

    s.open("link", el);
    expect(s.current).toBeNull();

    s.openTableMenu();
    expect(s.current).toBeNull();

    expect(s.openTableMenu()).toBe(false);

    // The four entry points the latch of `setMenu` does not cover: they write fields, or pay layout
    // reads, before reaching it.
    const anchor = document.createElement("a");
    anchor.setAttribute("href", "https://example.com");
    s.open("link", anchor);
    expect(() => {
      s.refresh();
      s.reposition();
      s.onDocPointerDown(new PointerEvent("pointerdown", { bubbles: true }));
      s.onDocPointerUp();
    }).not.toThrow();
    expect(s.current, "the funnel never re-opened it").toBeNull();

    // The form flags are written directly, not through the funnel.
    s.link.openForm("https://example.com");
    expect(s.link.open).toBe(false);
    expect(s.link.hasLink).toBe(false);
    expect(s.link.url).toBe("");
  });

  it("hands focus back to the document when a close strands it", async () => {
    // Every close path that goes through `setMenu(null)` hands the caret back; the Escape path does
    // so itself.
    const focus = vi.fn();
    const chain = vi.fn(() => ({ focus: () => ({ run: focus }) }));
    const editor = { isDestroyed: false, chain } as never;
    const s = makeState({ getEditor: () => editor });
    s.open("link", document.createElement("a"));
    s.focused = true;
    s.close();
    // `deferDocumentRefocus` defers one microtask.
    await Promise.resolve();
    await Promise.resolve();
    expect(focus).toHaveBeenCalled();
  });

  it("does not reclaim focus on a close that never held it", async () => {
    const focus = vi.fn();
    const chain = vi.fn(() => ({ focus: () => ({ run: focus }) }));
    const editor = { isDestroyed: false, chain } as never;
    const s = makeState({ getEditor: () => editor });
    s.open("link", document.createElement("a"));
    // Mouse-driven: the user never tabbed into the bubble.
    s.focused = false;
    s.close();
    await Promise.resolve();
    await Promise.resolve();
    expect(focus).not.toHaveBeenCalled();
  });

  it("does not reclaim focus when a bubble re-opened in the microtask", async () => {
    const focus = vi.fn();
    const chain = vi.fn(() => ({ focus: () => ({ run: focus }) }));
    const editor = { isDestroyed: false, chain } as never;
    const s = makeState({ getEditor: () => editor });
    s.open("link", document.createElement("a"));
    s.focused = true;
    s.close();
    // Re-open on another link before the deferred refocus runs.
    s.open("link", document.createElement("a"));
    await Promise.resolve();
    await Promise.resolve();
    expect(focus).not.toHaveBeenCalled();
  });

  it("repositionContextMenu is no-op when no menu", () => {
    const s = makeState();
    expect(() => s.reposition()).not.toThrow();
  });

  it("onDocPointerDown suppresses selection when clicking outside", () => {
    const s = makeState();
    const outside = document.createElement("div");
    document.body.appendChild(outside);
    s.clearSelectionBlock("outside");
    s.onDocPointerDown({ target: outside } as unknown as PointerEvent);
    expect(s.selectionBlocked).toBe("outside");
    outside.remove();
  });

  it("waits for pointer release before opening a text-selection bubble", () => {
    const container = document.createElement("div");
    const target = document.createElement("p");
    container.append(target);
    const editor = {
      isDestroyed: false,
      state: { selection: { from: 0, to: 4, empty: false } },
      view: {
        coordsAtPos: () => ({ top: 10, bottom: 26, left: 0, right: 40 }),
      },
    } as never;
    const s = makeState({ getEditor: () => editor, getContainerEl: () => container });
    s.onDocPointerDown({ target } as unknown as PointerEvent);
    s.refresh();
    expect(s.current).toBeNull();
    s.onDocPointerUp();
    expect(s.current?.type).toBe("text");
  });

  it("setters round-trip", () => {
    const s = makeState();
    s.link.url = "https://a";
    expect(s.link.url).toBe("https://a");
    s.link.open = true;
    expect(s.link.open).toBe(true);
  });

  describe("refreshContextMenu identity churn", () => {
    // `contextMenu` is one `$state.raw` signal and every replacement
    // invalidates the bubble's `actions`/`tableActions` deriveds (two arrays
    // + two `Set`s + the registry lookup) and `contentKey`, plus a re-render
    // that re-probes `isActive` per mark toggle. So a refresh that produces
    // an indistinguishable target must not write — and a refresh whose
    // SELECTION moved must, or the toggles go stale.

    /**
     * The rect `placeAtSelection` builds from the two `coordsAtPos` reads decides above or below,
     * so the two rects differ.
     */
    function bubbleYFor(fromRect: DOMRectLike, toRect: DOMRectLike): number | undefined {
      const container = document.createElement("div");
      const editor = {
        isDestroyed: false,
        state: { selection: { from: 0, to: 4, empty: false }, doc: { nodesBetween: () => {} } },
        view: {
          coordsAtPos: ((pos: number) => (pos === 0 ? fromRect : toRect)) as never,
        },
      };
      const s = makeState({ getEditor: () => editor, getContainerEl: () => container });
      s.refresh();
      return s.current?.y;
    }
    type DOMRectLike = { top: number; bottom: number; left: number; right: number };

    it("anchors below the selection near the top of the viewport", () => {
      // top 20 < the 140px flip threshold ⇒ below, anchored to `bottom`.
      expect(
        bubbleYFor(
          { top: 20, bottom: 60, left: 0, right: 40 },
          { top: 20, bottom: 60, left: 0, right: 90 },
        ),
      ).toBe(60);
    });

    it("anchors above the selection further down", () => {
      // top 300 > threshold ⇒ above, anchored to `top`.
      expect(
        bubbleYFor(
          { top: 300, bottom: 340, left: 0, right: 40 },
          { top: 300, bottom: 340, left: 0, right: 90 },
        ),
      ).toBe(300);
    });

    it("unions the two rects, so a multi-line selection uses the outer edges", () => {
      // A selection over two lines: the bubble encloses both.
      expect(
        bubbleYFor(
          { top: 200, bottom: 220, left: 0, right: 40 },
          { top: 220, bottom: 260, left: 0, right: 90 },
        ),
      ).toBe(200);
      // And the bottom is the MAX of the two bottoms, not the min: near the
      // top of the viewport the flip anchors to it.
      expect(
        bubbleYFor(
          { top: 40, bottom: 60, left: 0, right: 40 },
          { top: 60, bottom: 100, left: 0, right: 90 },
        ),
      ).toBe(100);
    });

    function selectionEditor(from: number, to: number) {
      return {
        isDestroyed: false,
        state: {
          selection: { from, to, empty: from === to },
          doc: { nodesBetween: () => {} },
        },
        view: { coordsAtPos: () => ({ top: 10, bottom: 26, left: 0, right: 40 }) },
        isActive: () => false,
      } as never;
    }

    it("leaves an open link bubble anchored when the selection placement fails", () => {
      // The text openers clear the anchor before the fallible `placeAtSelection`, so a throw must
      // not leave an open link bubble without one: it would neither move nor close.
      const container = document.createElement("div");
      const editor = {
        isDestroyed: false,
        state: {
          selection: { from: 0, to: 4, empty: false },
          doc: { nodesBetween: () => {} },
        },
        view: {
          coordsAtPos: () => {
            throw new Error("detached view");
          },
        },
        isActive: () => false,
      } as never;
      // Real rects: a zero-sized box reads as clipped.
      container.getBoundingClientRect = () =>
        ({ top: 0, left: 0, right: 500, bottom: 500, width: 500, height: 500 }) as DOMRect;
      const s = makeState({ getEditor: () => editor, getContainerEl: () => container });
      const link = document.createElement("a");
      link.setAttribute("href", "https://example.com");
      link.getBoundingClientRect = () =>
        ({ top: 20, left: 10, right: 90, bottom: 36, width: 80, height: 16 }) as DOMRect;
      document.body.append(link);
      s.open("link", link);
      const open = s.current;
      expect(open?.type).toBe("link");

      // The selection menu cannot be placed, so it does not open — and the
      // link bubble behind it is untouched rather than orphaned.
      s.refresh();
      expect(s.current).toBe(open);

      // The observable consequence: repositioning still knows its anchor, so
      // a scroll moves the bubble and a detached anchor still closes it.
      s.reposition();
      expect(s.current).toBe(open);
      link.remove();
      s.reposition();
      expect(s.current).toBeNull();
    });

    it("repositioning an ELEMENT bubble reads the anchor rect ONCE per frame", () => {
      // One read of the anchor and one of the container per frame: both are forced layouts, on
      // every scroll. Counted per element.
      const container = document.createElement("div");
      container.getBoundingClientRect = () =>
        ({ top: 0, left: 0, right: 500, bottom: 500, width: 500, height: 500 }) as DOMRect;
      let containerReads = 0;
      const originalContainerRect = container.getBoundingClientRect;
      container.getBoundingClientRect = (() => {
        containerReads++;
        return originalContainerRect.call(container);
      }) as never;

      let anchorReads = 0;
      const anchor = document.createElement("a");
      anchor.setAttribute("href", "https://example.com");
      anchor.getBoundingClientRect = (() => {
        anchorReads++;
        return { top: 40, left: 10, right: 90, bottom: 56, width: 80, height: 16 } as DOMRect;
      }) as never;
      // Attached, since a detached anchor closes before any read.
      document.body.append(container);
      container.append(anchor);

      const s = makeState({ getContainerEl: () => container });
      s.open("link", anchor);
      anchorReads = 0;
      containerReads = 0;

      s.reposition();
      // ONE anchor read for two decisions (visible? where?), and ONE
      // container read for the clipping test.
      expect(anchorReads, "the anchor rect is taken once and shared").toBe(1);
      expect(containerReads, "and the container rect once").toBe(1);

      // The non-vacuity half: a bubble that actually MOVES still reads once.
      anchor.getBoundingClientRect = (() => {
        anchorReads++;
        return { top: 90, left: 10, right: 90, bottom: 106, width: 80, height: 16 } as DOMRect;
      }) as never;
      anchorReads = 0;
      const beforeMove = s.current?.y;
      s.reposition();
      expect(anchorReads, "a real move does not re-read either").toBe(1);
      // The placement follows the one read. A relation, because which edge `y` names depends on the
      // flip.
      expect(s.current?.y).not.toBe(beforeMove);
      expect(s.current?.y).toBeGreaterThan((beforeMove ?? 0) + 40);
      container.remove();
    });

    it("repositioning a text bubble reads the selection coords ONCE per frame", () => {
      // `repositionContextMenu` runs once per scroll frame, and `coordsAtPos` forces layout: one
      // read per position.
      const container = document.createElement("div");
      container.getBoundingClientRect = () =>
        ({ top: 0, left: 0, right: 500, bottom: 500, width: 500, height: 500 }) as DOMRect;
      const reads = new Map<number, number>();
      const editor = {
        isDestroyed: false,
        state: { selection: { from: 7, to: 19, empty: false }, doc: { nodesBetween: () => {} } },
        view: {
          coordsAtPos: ((pos: number) => {
            reads.set(pos, (reads.get(pos) ?? 0) + 1);
            return { top: 100, bottom: 116, left: 10, right: 90 };
          }) as never,
        },
        isActive: () => false,
      } as never;
      const s = makeState({ getEditor: () => editor, getContainerEl: () => container });
      s.refresh();
      reads.clear();

      s.reposition();
      expect(reads.size).toBe(2);
      expect(reads.get(7)).toBe(1);
      expect(reads.get(19)).toBe(1);
    });

    /** A selection over the table, in either shape: a `CellSelection` (it carries
     * the `$anchorCell`/`$headCell` pair) or a plain text range. */
    function tableEditor(cells: boolean) {
      const coords = vi.fn(() => ({ top: 40, bottom: 60, left: 100, right: 300 }));
      const editor = {
        isDestroyed: false,
        state: {
          selection: {
            from: 3,
            to: 9,
            empty: false,
            ...(cells ? { $anchorCell: 1, $headCell: 2 } : {}),
          },
          doc: { nodesBetween: () => {} },
        },
        view: { coordsAtPos: coords },
        isActive: (name: string) => name === "table",
      };
      return { editor: editor as never, coords };
    }

    function container() {
      const el = document.createElement("div");
      el.getBoundingClientRect = () =>
        ({ top: 0, left: 0, right: 500, bottom: 500, width: 500, height: 500 }) as DOMRect;
      return el;
    }

    it("does not open the automatic bubble over a CellSelection", () => {
      // A cell selection opens no formatting pill: the merge/split handle is the surface for it.
      const { editor, coords } = tableEditor(true);
      const s = makeState({ getEditor: () => editor, getContainerEl: container });
      s.refresh();
      expect(s.current).toBeNull();
      // Refused BEFORE the two layout reads, not after.
      expect(coords).not.toHaveBeenCalled();
    });

    it("still opens it over a text range inside a cell (the control)", () => {
      const { editor } = tableEditor(false);
      const s = makeState({ getEditor: () => editor, getContainerEl: container });
      s.refresh();
      expect(s.current?.type).toBe("text");
      expect(s.current?.tableMenu).toBeUndefined();
    });

    it("closes an open text bubble when the selection becomes a CellSelection", () => {
      const text = tableEditor(false);
      const cells = tableEditor(true);
      let current = text.editor;
      const s = makeState({ getEditor: () => current, getContainerEl: container });
      s.refresh();
      expect(s.current?.type).toBe("text");
      current = cells.editor;
      s.refresh();
      expect(s.current).toBeNull();
    });

    it("a link bubble repositions without reading the selection at all", () => {
      // An element anchor needs no `coordsAtPos` at all.
      const container = document.createElement("div");
      container.getBoundingClientRect = () =>
        ({ top: 0, left: 0, right: 500, bottom: 500, width: 500, height: 500 }) as DOMRect;
      let reads = 0;
      const editor = {
        isDestroyed: false,
        state: { selection: { from: 0, to: 0, empty: true }, doc: { nodesBetween: () => {} } },
        view: {
          coordsAtPos: () => {
            reads++;
            return { top: 0, bottom: 0, left: 0, right: 0 };
          },
        },
        isActive: () => false,
      } as never;
      const s = makeState({ getEditor: () => editor, getContainerEl: () => container });
      const link = document.createElement("a");
      link.setAttribute("href", "https://example.com");
      link.getBoundingClientRect = () =>
        ({ top: 20, left: 10, right: 90, bottom: 36, width: 80, height: 16 }) as DOMRect;
      document.body.append(link);
      s.open("link", link);
      reads = 0;

      s.reposition();
      expect(reads).toBe(0);
      expect(s.current?.type).toBe("link");
      link.remove();
    });

    it("does not replace the target when nothing observable changed", () => {
      const container = document.createElement("div");
      const editor = selectionEditor(0, 4);
      const s = makeState({ getEditor: () => editor, getContainerEl: () => container });
      s.refresh();
      const first = s.current;
      expect(first?.type).toBe("text");

      // An identical refresh writes nothing.
      s.refresh();
      expect(s.current).toBe(first);
    });

    it("skips both layout reads when the selection range is unchanged", () => {
      // An unchanged range skips the layout reads, not only the write.
      const container = document.createElement("div");
      let reads = 0;
      const editor = {
        isDestroyed: false,
        state: { selection: { from: 0, to: 4, empty: false }, doc: { nodesBetween: () => {} } },
        view: {
          coordsAtPos: () => {
            reads++;
            return { top: 10, bottom: 26, left: 0, right: 40 };
          },
        },
        isActive: () => false,
      } as never;
      const s = makeState({ getEditor: () => editor, getContainerEl: () => container });
      s.refresh();
      const first = s.current;
      expect(reads, "the first placement reads both edges").toBe(2);

      s.refresh();
      expect(reads, "no second pair of coordsAtPos").toBe(2);
      expect(s.current).toBe(first);
    });

    it("replaces the target when the selection range moves", () => {
      const container = document.createElement("div");
      let from = 0;
      let to = 4;
      const editor = {
        isDestroyed: false,
        get state() {
          return {
            selection: { from, to, empty: false },
            doc: { nodesBetween: () => {} },
          };
        },
        view: { coordsAtPos: () => ({ top: 10, bottom: 26, left: 0, right: 40 }) },
        isActive: () => false,
      } as never;
      const s = makeState({ getEditor: () => editor, getContainerEl: () => container });
      s.refresh();
      const first = s.current;

      // A moved range must write, even with identical rects: the toggles are probed on render.
      from = 1;
      to = 5;
      s.refresh();
      expect(s.current).not.toBe(first);
      expect(s.current?.selFrom).toBe(1);
      expect(s.current?.selTo).toBe(5);
    });
  });

  it("runMenuAction closes the menu before running (anchor spread survives)", () => {
    let seenType: string | undefined;
    const s = makeState({
      getEditor: () => ({ chain: () => ({}) }) as never,
    });
    const el = document.createElement("a");
    el.setAttribute("href", "https://example.com");
    s.open("link", el);
    s.runAction({
      id: "removeLink",
      label: "Remove",
      run: (ctx) => {
        seenType = ctx.type;
      },
    });
    expect(seenType).toBe("link");
    expect(s.current).toBe(null);
  });

  it("does not run a custom mutating action in readonly mode", () => {
    const run = vi.fn();
    const s = makeState({
      getEditor: () => ({ isEditable: false, chain: () => ({}) }) as never,
    });
    const el = document.createElement("a");
    el.setAttribute("href", "https://example.com");
    s.open("link", el);
    s.runAction({ id: "custom-mutate", label: "Mutate", run });
    expect(run).not.toHaveBeenCalled();
  });
  it("runMenuAction keeps the menu open for copy (inline Copied feedback)", () => {
    const s = makeState({
      getEditor: () => ({ chain: () => ({}) }) as never,
    });
    const el = document.createElement("a");
    el.setAttribute("href", "https://example.com");
    s.open("link", el);
    s.runAction({ id: "copy", label: "Copy URL", copies: true, run: () => {} });
    expect(s.current?.type).toBe("link");
  });

  it("an action with no implementation declines instead of reporting success", () => {
    // A menu entry with no `run`, hook or palette declines, instead of counting as success.
    const s = makeState({ getEditor: () => ({ chain: () => ({}) }) as never });
    const el = document.createElement("a");
    el.setAttribute("href", "https://example.com");
    s.open("link", el);
    expect(s.current).not.toBe(null);

    const result = s.runAction({ id: "no-implementation", label: "Does nothing" });
    expect(result).toBe(false);
    // A "success" would close the bubble.
    expect(s.current, "a decline must not close the bubble").not.toBe(null);
  });

  it("closing the menu fires closeOrphanPalettes and resets the link form", () => {
    const closeOrphanPalettes = vi.fn();
    const s = makeState({ closeOrphanPalettes });
    s.link.open = true;
    s.close();
    expect(closeOrphanPalettes).toHaveBeenCalledOnce();
    expect(s.link.open).toBe(false);
  });

  it("replacing a target closes subordinate palettes", () => {
    const closeOrphanPalettes = vi.fn();
    const s = makeState({ closeOrphanPalettes });
    s.open("link", document.createElement("a"));
    s.open("image", document.createElement("img"));
    expect(closeOrphanPalettes).toHaveBeenCalledOnce();
  });

  it("a null write on a fully-closed state is a no-op (idempotent close)", () => {
    const closeOrphanPalettes = vi.fn();
    const s = makeState({ closeOrphanPalettes });
    const el = document.createElement("a");
    s.open("link", el);
    s.close(); // real close: choreography fires
    s.close(); // already closed: no-op
    expect(closeOrphanPalettes).toHaveBeenCalledOnce();
  });

  // The toolbar's link form opens with `contextMenu` already null, so a null write still resets the
  // form flag.
  it("a null write still resets the link form when only the form is open", () => {
    const s = makeState();
    s.link.open = true;
    s.close(); // contextMenu was already null; the form flag must clear
    expect(s.link.open).toBe(false);
  });

  it("opens the image alt form on the anchored image", async () => {
    const chain: Record<string, ReturnType<typeof vi.fn>> = {};
    chain.focus = vi.fn(() => chain);
    chain.setNodeSelection = vi.fn(() => ({ run: vi.fn(() => true) }));
    const editor = {
      isDestroyed: false,
      state: { doc: { nodeAt: () => ({ type: { name: "image" } }) } },
      view: { posAtDOM: vi.fn(() => 3) },
      chain: () => chain,
      getAttributes: () => ({ alt: "Network diagram" }),
    } as never;
    const s = makeState({ getEditor: () => editor });
    const image = document.createElement("img");
    s.open("image", image);
    expect(s.runAction({ id: "editImage", label: "Edit alt text", hook: "editImage" })).toBe(true);
    expect(s.imageAlt.open).toBe(true);
    expect(s.imageAlt.alt).toBe("Network diagram");
  });

  // `focus()` lands a frame later, so a command that takes it here would pull
  // focus out of the form a keyboard user just opened.
  it.each([
    ["link", "editLink"],
    ["image", "editImage"],
  ] as const)("opening the %s form does not focus the document", (type, hook) => {
    const chain: Record<string, ReturnType<typeof vi.fn>> = {};
    for (const name of ["focus", "setTextSelection", "setNodeSelection"])
      chain[name] = vi.fn(() => chain);
    chain.run = vi.fn(() => true);
    const editor = {
      isDestroyed: false,
      state: {
        doc: { nodeAt: () => ({ type: { name: "image" } }), textBetween: () => "" },
        selection: { from: 0, to: 0, empty: true },
      },
      view: { posAtDOM: () => 1 },
      chain: () => chain,
      getAttributes: () => ({}),
      isActive: () => false,
    } as never;
    const s = makeState({ getEditor: () => editor });
    s.open(type, document.createElement(type === "link" ? "a" : "img"));
    expect(s.runAction({ id: hook, label: "Edit", hook })).toBe(true);
    expect(chain.run).toHaveBeenCalled();
    expect(chain.focus).not.toHaveBeenCalled();
  });

  // Focusing the bubble blurs the editor, which refreshes: a selected image is a
  // non-empty selection, and would swap in the text bubble.
  it("an image bubble stays over its own selected image", () => {
    const container = document.createElement("div");
    const image = document.createElement("img");
    container.appendChild(image);
    document.body.appendChild(container);
    const selection = { from: 3, to: 4, empty: false, node: {} };
    const editor = {
      isDestroyed: false,
      state: { selection, doc: { textBetween: () => "" } },
      view: {
        nodeDOM: () => image,
        coordsAtPos: () => ({ top: 10, bottom: 20, left: 10, right: 20 }),
      },
      isActive: () => false,
      getAttributes: () => ({}),
    } as never;
    const s = makeState({ getEditor: () => editor, getContainerEl: () => container });
    try {
      s.open("image", image);
      s.refresh();
      expect(s.current?.type).toBe("image");
      // Another selection is the text bubble's again.
      Object.assign(selection, { from: 0, to: 2, node: undefined });
      s.refresh();
      expect(s.current?.type).toBe("text");
    } finally {
      s.destroy();
      container.remove();
    }
  });

  it("a LIVE subordinate form is reset by any bubble opening behind it", () => {
    // A geometry-only refresh rebuilds the menu from the same anchor, so the forms are reset when
    // the TARGET changes, not by type. This arm covers what that cannot: a bubble opening with no
    // prior one while the toolbar's link form is open behind it.
    for (const type of ["link", "image"] as const) {
      const s = makeState();
      s.link.open = true;
      const el = type === "link" ? document.createElement("a") : document.createElement("img");
      s.open(type, el);
      expect(s.link.open, `${type} bubble behind a live form`).toBe(false);
    }
  });

  it("no bubble at all leaves the flags alone, and only a real form-live blocks the reset", () => {
    // With no form open the reset must not fire.
    const s = makeState();
    s.open("link", document.createElement("a"));
    expect(s.current?.type).toBe("link");
    // Still open, and no form was fabricated by the reset path.
    expect(s.link.open).toBe(false);
  });

  it("an image bubble with NO prior bubble still clears the toolbar link form", () => {
    // The toolbar's form owns `link.open` while `contextMenu` is null, so the guard must not test
    // for null AFTER the write. A stale flag gates `refreshContextMenu`, and an image bubble would
    // survive blur.
    const s = makeState();
    s.link.open = true;
    const img = document.createElement("img");
    s.open("image", img);
    expect(s.link.open).toBe(false);
    expect(s.imageAlt.open).toBe(false);
    // The image bubble itself is live.
    expect(s.current?.type).toBe("image");
  });

  it("a link bubble with no prior bubble CLEARS the link form flags it would double-bind", () => {
    // One `LinkForm` has two render gates, the panel slot and the bubble. Opening the bubble's form
    // over a live panel form would mount both, editing one URL with shared drafts. Reachable from
    // `openTableMenu` by keyboard alone.
    const s = makeState();
    s.link.open = true;
    s.open("link", document.createElement("a"));
    expect(s.link.open, "no second form binds to the same fields").toBe(false);
    // The bubble itself is live, so the reset did not take the menu with it.
    expect(s.current?.type).toBe("link");
  });

  it("openForm refuses in readonly mode", async () => {
    const s = makeState({ getReadonly: () => true });
    await s.link.openForm("https://x");
    expect(s.link.open).toBe(false);
    expect(s.link.url).toBe("");
  });

  it("openForm replace mode seeds fresh; accumulate keeps the draft", async () => {
    const s = makeState();
    await s.link.openForm("https://seed", "replace");
    expect(s.link.url).toBe("https://seed");
    s.link.url = "https://draft";
    await s.link.openForm("https://seed", "accumulate");
    expect(s.link.url).toBe("https://draft");
  });

  it("openForm seeds display text from the selection; accumulate keeps the draft", async () => {
    const editor = {
      getAttributes: () => ({}),
      isActive: () => false,
      state: { selection: { from: 0, to: 4, empty: false }, doc: { textBetween: () => "Docs" } },
    } as never;
    const s = makeState({ getEditor: () => editor });
    await s.link.openForm("", "replace");
    expect(s.link.text).toBe("Docs");
    s.link.text = "Draft label";
    await s.link.openForm("", "accumulate");
    expect(s.link.text).toBe("Draft label");
  });

  // Apply writes a changed label back, so a truncated seed would cut the link
  // text. Over the ceiling the field stays empty, which means "keep".
  it.each([
    ["a long label", `${"a".repeat(150)}😀tail`, true],
    ["an over-long label", "a".repeat(401), false],
  ])("seeds %s whole or not at all", async (_name, label, seeded) => {
    const chain = { focus: () => chain, setTextSelection: () => chain, run: () => true };
    const editor = {
      isDestroyed: false,
      getAttributes: () => ({}),
      isActive: () => false,
      view: { posAtDOM: () => 1 },
      chain: () => chain,
      state: { selection: { from: 0, to: 0, empty: true }, doc: { textBetween: () => "" } },
    } as never;
    const s = makeState({ getEditor: () => editor });
    const el = document.createElement("a");
    el.setAttribute("href", "https://example.com");
    el.textContent = label;
    document.body.appendChild(el);
    try {
      s.open("link", el);
      expect(
        s.runAction({ id: "editLink", label: "Edit link", hook: "editLink" }),
        "the hook opened the form",
      ).toBe(true);
      // The reseed runs after `openForm`'s `tick()`.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(s.link.text).toBe(seeded ? label : "");
    } finally {
      s.destroy();
      el.remove();
    }
  });

  // On a real document: the two halves (where the hook parks the caret, what
  // `applyLink` compares against) are only wrong together, and a stub sees neither.
  it.each([
    ["after other text", "<p>Go to ", "</p>"],
    ["opening its paragraph", "<p>", " now</p>"],
  ])("editing a link %s keeps one link and its formatting", async (_name, before, after) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: [StarterKit.configure({ link: false }), SafeLink],
      content: `${before}<a href="https://old.example">very <strong>bold</strong> site</a>${after}`,
    });
    const s = makeState({ getEditor: () => editor });
    try {
      const text = editor.getText();
      s.open("link", host.querySelector("a")!);
      s.runAction({ id: "editLink", label: "Edit link", hook: "editLink" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      const caret = editor.state.selection.from;
      expect(applyLink(editor, "https://new.example", s.link.text)).toBe("applied");
      expect(editor.getText()).toBe(text);
      expect(editor.getHTML()).not.toContain("old.example");
      expect(editor.getHTML()).toContain("<strong>bold</strong>");
      expect(editor.state.selection.empty).toBe(true);
      expect(editor.state.selection.from).toBe(caret);
    } finally {
      s.destroy();
      editor.destroy();
      host.remove();
    }
  });

  it("openForm focuses the label field on an empty fresh form, else the URL", async () => {
    const urlInput = document.createElement("input");
    const textInput = document.createElement("input");
    const urlFocus = vi.spyOn(urlInput, "focus");
    const textFocus = vi.spyOn(textInput, "focus");
    // Empty collapsed caret, no draft → label field.
    const emptyEditor = {
      getAttributes: () => ({}),
      isActive: () => false,
      state: { selection: { from: 2, to: 2, empty: true }, doc: { textBetween: () => "" } },
    } as never;
    const s = makeState({ getEditor: () => emptyEditor });
    s.link.input = urlInput;
    s.link.textInput = textInput;
    await s.link.openForm("", "replace");
    expect(textFocus).toHaveBeenCalled();
    // Non-empty selection → URL field (the paste target).
    textFocus.mockClear();
    urlFocus.mockClear();
    const rangeEditor = {
      getAttributes: () => ({}),
      isActive: () => false,
      state: { selection: { from: 0, to: 4, empty: false }, doc: { textBetween: () => "Docs" } },
    } as never;
    const s2 = makeState({ getEditor: () => rangeEditor });
    s2.link.input = urlInput;
    s2.link.textInput = textInput;
    await s2.link.openForm("", "replace");
    expect(urlFocus).toHaveBeenCalled();
    expect(textFocus).not.toHaveBeenCalled();
  });

  it("rapid link-form re-open does not let the stale open reseed the new one", async () => {
    const editor = {
      getAttributes: () => ({}),
      isActive: () => false,
      state: { selection: { from: 0, to: 0, empty: true }, doc: { textBetween: () => "" } },
    } as never;
    const s = makeState({ getEditor: () => editor });
    const first = s.link.openForm("https://a", "replace");
    const second = s.link.openForm("https://b", "replace");
    await Promise.all([first, second]);
    expect(s.link.url).toBe("https://b");
  });

  it("openForm resolves false when it declines or is superseded", async () => {
    // `openForm` returns whether this open won: two early returns precede the `openEpoch` ticket,
    // so reading the counter afterwards could inherit the previous open's.
    const editor = {
      getAttributes: () => ({}),
      isActive: () => false,
      state: { selection: { from: 0, to: 0, empty: true }, doc: { textBetween: () => "" } },
    } as never;

    // Declined in readonly.
    const ro = makeState({ getEditor: () => editor, getReadonly: () => true });
    await expect(ro.link.openForm("https://x", "replace")).resolves.toBe(false);

    // Won.
    const ok = makeState({ getEditor: () => editor });
    await expect(ok.link.openForm("https://x", "replace")).resolves.toBe(true);

    // Superseded: `a` takes a ticket, `b` bumps it, `a` settles second.
    const s = makeState({ getEditor: () => editor });
    const a = s.link.openForm("https://a", "replace");
    const b = s.link.openForm("https://b", "replace");
    await expect(Promise.all([a, b])).resolves.toEqual([false, true]);
  });

  it("a link-form open still awaiting its tick cannot focus after destroy()", async () => {
    // `destroy()` bumps `openEpoch`: an open parked on its tick must not reach its focus call.
    const input = document.createElement("input");
    const textInput = document.createElement("input");
    const urlFocus = vi.spyOn(input, "focus");
    const textFocus = vi.spyOn(textInput, "focus");
    const editor = {
      getAttributes: () => ({}),
      isActive: () => false,
      state: { selection: { from: 0, to: 0, empty: true }, doc: { textBetween: () => "" } },
    } as never;
    const s = makeState({ getEditor: () => editor });
    s.link.input = input;
    s.link.textInput = textInput;
    const opening = s.link.openForm("", "replace");
    s.destroy();
    await opening;
    expect(urlFocus).not.toHaveBeenCalled();
    expect(textFocus).not.toHaveBeenCalled();
    // And it reported the decline rather than claiming a win.
    await expect(opening).resolves.toBe(false);
  });

  it("panelHooks wiring: toolbar-opened link form seeds + focuses, close refocuses", async () => {
    const input = document.createElement("input");
    const focus = vi.spyOn(input, "focus");
    const run = vi.fn();
    const editor = {
      getAttributes: () => ({ href: "https://current" }),
      chain: () => ({ focus: () => ({ run }) }),
    } as never;
    // Minimal panel double: captures the registered hooks. Hook ids are
    // MenuId-typed (matching the real PanelState signature).
    const hooks: Record<"onOpen" | "onClose", (id: MenuId) => void> = {} as never;
    const panel = {
      setPanelHooks: (h: { onOpen?: (id: MenuId) => void; onClose?: (id: MenuId) => void }) => {
        if (h.onOpen) hooks.onOpen = h.onOpen;
        if (h.onClose) hooks.onClose = h.onClose;
      },
    };
    const s = makeState({ getEditor: () => editor });
    s.link.input = input;
    // Canonical wiring: the panel receives the ctx state's panelHooks.
    panel.setPanelHooks(s.link.panelHooks);
    hooks.onOpen!("link" as MenuId);
    await vi.waitFor(() => expect(focus).toHaveBeenCalled());
    expect(s.link.open).toBe(true);
    // accumulate: no draft, falls back to the selection's own href.
    expect(s.link.url).toBe("https://current");
    hooks.onClose!("link");
    // Refocus is deferred a microtask so an outside press can keep focus.
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
  });

  it("panelHooks: opening the link panel CLOSES a bubble already sitting behind it", async () => {
    // The other direction: opening the panel's form over a live bubble must close the bubble.
    // Reachable with no `pointerdown`: Ctrl/Cmd+K over a selection, or a tap on a link with the
    // panel open.
    const hooks: Record<"onOpen" | "onClose", (id: MenuId) => void> = {} as never;
    const editor = {
      getAttributes: () => ({ href: "https://current" }),
      chain: () => ({ focus: () => ({ run: vi.fn() }) }),
    } as never;
    const s = makeState({ getEditor: () => editor });
    // Minimal panel double, same shape as the wiring test above: it only has
    // to capture the registered hooks.
    {
      const h = {} as { onOpen?: (id: MenuId) => void; onClose?: (id: MenuId) => void };
      hooks.onOpen = (id) => h.onOpen?.(id);
      hooks.onClose = (id) => h.onClose?.(id);
      h.onOpen = s.link.panelHooks.onOpen!;
      h.onClose = s.link.panelHooks.onClose!;
    }

    // A live text bubble, as a selection or a tap would leave behind.
    const para = document.createElement("p");
    document.body.appendChild(para);
    s.open("text", para);
    expect(s.current).not.toBeNull();
    expect(s.link.open).toBe(false);

    hooks.onOpen!("link" as MenuId);
    await vi.waitFor(() => expect(s.link.open).toBe(true));

    // The bubble is gone, so exactly one gate is true.
    expect(s.current).toBeNull();
    expect(s.link.open).toBe(true);
    para.remove();
  });

  it("keeps the image alt form open during a selection refresh", () => {
    const editor = {
      state: { selection: { from: 0, to: 4, empty: false } },
    } as never;
    const s = makeState({ getEditor: () => editor });
    const image = document.createElement("img");
    s.open("image", image);
    s.imageAlt.open = true;
    s.refresh();
    expect(s.imageAlt.open).toBe(true);
  });

  it("keeps the image alt form open through a reposition (scroll/resize)", () => {
    // `repositionContextMenu` runs on every scroll and writes the same target, which must not reset
    // the form being typed in. Rect stubs keep the anchor from reading as scrolled away.
    const container = document.createElement("div");
    container.getBoundingClientRect = () =>
      ({ top: 0, bottom: 2000, left: 0, right: 2000, width: 2000, height: 2000 }) as DOMRect;
    document.body.appendChild(container);
    const img = document.createElement("img");
    img.getAttribute = () => "/uploads/a.png";
    img.getBoundingClientRect = () =>
      ({ top: 100, bottom: 200, left: 10, right: 60, width: 50, height: 100 }) as DOMRect;
    container.appendChild(img);
    const s = makeState({ getContainerEl: () => container });
    s.open("image", img);
    expect(s.imageAlt.open).toBe(false);
    s.imageAlt.open = true;
    s.reposition();
    expect(s.current).not.toBeNull();
    expect(s.imageAlt.open).toBe(true);
    s.reposition();
    expect(s.imageAlt.open).toBe(true);
  });

  it("clears linkHref for an image target so the Open gate reads the image src", () => {
    // An image menu has no `href`, so a leftover link href would gate the image's Open and Copy on
    // the previous link.
    const s = makeState();
    const a = document.createElement("a");
    a.getAttribute = (name: string) => (name === "href" ? "https://old.example" : null);
    document.body.appendChild(a);
    s.open("link", a);
    expect(s.link.href).toBe("https://old.example");
    const img = document.createElement("img");
    img.getAttribute = (name: string) => (name === "src" ? "/uploads/a.png" : null);
    document.body.appendChild(img);
    s.open("image", img);
    expect(s.link.href).toBe("");
  });

  it("clears linkHref for a TEXT target opened through openContextMenu", () => {
    // The exported `openMenu` accepts `'text'`. THE MUTATION: dropping the non-link clear in
    // `setMenu`, which would gate a text bubble on the previous link's URL.
    const s = makeState();
    const a = document.createElement("a");
    a.getAttribute = (name: string) => (name === "href" ? "https://old.example" : null);
    document.body.appendChild(a);
    s.open("link", a);
    expect(s.link.href).toBe("https://old.example");

    const text = document.createElement("span");
    document.body.appendChild(text);
    s.open("text", text);
    expect(s.link.href, "a text bubble carries no link URL").toBe("");
    document.body.replaceChildren();
  });

  it("clears linkHref for a TEXT target too, not just an image one", () => {
    // `setMenu` clears the link mirror for every target that is not a link, or a text bubble would
    // gate Open and Copy on an unrelated URL. See docs/details/editor-bubbles-actions.md § "`link.href` has
    // TWO SOURCES".
    const s = makeState();
    const a = document.createElement("a");
    a.getAttribute = (name: string) => (name === "href" ? "https://old.example" : null);
    document.body.appendChild(a);
    s.open("link", a);
    expect(s.link.href).toBe("https://old.example");

    // A text target with a live selection and a caret.
    const editor = {
      isActive: () => false,
      view: { coordsAtPos: () => ({ left: 10, top: 20, bottom: 40 }) },
      state: { selection: { from: 0, to: 4, empty: false, $from: {} }, doc: {} },
    } as never;
    const live = makeState({ getEditor: () => editor });
    live.open("link", a);
    expect(live.link.href).toBe("https://old.example");
    live.refresh();
    expect(live.current?.type, "the text bubble opened").toBe("text");
    expect(live.link.href, "and it carries no leftover link URL").toBe("");
    document.body.replaceChildren();
  });

  it("seeds the form and the mirror from the SAME source when they disagree", async () => {
    // When the document's mark and the anchor element's `href` differ (a sanitising renderer), the
    // mark wins for both `link.href` (which gates) and `link.url` (which is committed). See
    // docs/details/editor-bubbles-actions.md § "`link.href` has TWO SOURCES".
    const editor = {
      getAttributes: () => ({ href: "https://mark.example/doc" }),
      isActive: () => true,
      state: { selection: { from: 0, to: 4, empty: false }, doc: { textBetween: () => "Docs" } },
    } as never;
    const s = makeState({ getEditor: () => editor });
    // A stale anchor attribute.
    await s.link.openForm("https://stale-attr.example", "replace");
    expect(s.link.href, "the mirror reads the mark").toBe("https://mark.example/doc");
    expect(
      s.link.url,
      "and the committed field reads the SAME string, not the stale attribute",
    ).toBe(s.link.href);
  });

  it("falls back to the seed when the document carries no link mark", async () => {
    // With an empty mark the seed still wins.
    const editor = {
      getAttributes: () => ({}),
      isActive: () => false,
      state: { selection: { from: 0, to: 0, empty: true }, doc: { textBetween: () => "" } },
    } as never;
    const s = makeState({ getEditor: () => editor });
    await s.link.openForm("https://seed.example", "replace");
    expect(s.link.href).toBe("https://seed.example");
    expect(s.link.url).toBe("https://seed.example");
  });

  it("tracks an existing link on a text selection", async () => {
    const editor = {
      getAttributes: () => ({ href: "https://current.example" }),
      isActive: () => true,
      state: { selection: { from: 0, to: 4, empty: false }, doc: { textBetween: () => "Docs" } },
    } as never;
    const s = makeState({ getEditor: () => editor });
    await s.link.openForm("", "replace");
    expect(s.link.hasLink).toBe(true);
  });

  it("does not reuse a link draft for a different anchor", async () => {
    const editor = {
      getAttributes: () => ({}),
      isActive: () => false,
      state: { selection: { from: 0, to: 0, empty: true }, doc: { textBetween: () => "" } },
    } as never;
    const s = makeState({ getEditor: () => editor });
    const first = document.createElement("a");
    first.href = "https://a.example";
    const second = document.createElement("a");
    second.href = "https://b.example";
    s.open("link", first);
    await s.link.openForm(first.href, "replace");
    s.link.url = "draft-a";
    s.open("link", second);
    await s.link.openForm(second.href, "accumulate");
    expect(s.link.url).toBe(second.href);
  });

  it("keeps a failed context action open and contains synchronous throws", () => {
    const editor = { isDestroyed: false, isEditable: true, chain: () => ({}) } as never;
    const s = makeState({ getEditor: () => editor });
    const anchor = document.createElement("a");
    s.open("link", anchor);
    expect(s.runAction({ id: "fail", label: "Fail", run: () => false })).toBe(false);
    expect(s.current).not.toBeNull();
    expect(() =>
      s.runAction({
        id: "throws",
        label: "Throws",
        run: () => {
          throw new Error("boom");
        },
      }),
    ).not.toThrow();
    expect(s.current).not.toBeNull();
  });
});

describe("the link mark has one reader", () => {
  // `markHref` is the one reader of the link mark's `href`, exported for the bubble store, so the
  // raw call is banned elsewhere. See docs/details/editor-bubbles-actions.md § "`link.href` has TWO
  // SOURCES".
  it("is spelled at no other call site", () => {
    // One file is exempt: the definition.
    const EXEMPT = new Set(["state/link-form.svelte.ts"]);
    const root = resolve(process.cwd(), "src/lib/editor");
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!/\.(ts|svelte)$/.test(entry.name) || entry.name.endsWith(".test.ts")) continue;
        const rel = full.slice(root.length + 1);
        if (EXEMPT.has(rel)) continue;
        // Comments blanked, since the JSDoc of `markHref` quotes the spellings.
        blankSourceComments(readSource(full))
          .split("\n")
          .forEach((raw, i) => {
            const line = raw.replace(/^[^\S\n]*\/\/.*$/, "");
            if (!/getAttributes\(\s*['"]link['"]/.test(line)) return;
            offenders.push(`${rel}:${i + 1}  ${line.trim()}`);
          });
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
    for (const rel of EXEMPT) {
      expect(existsSync(join(root, rel))).toBe(true);
    }
  });

  it("returns the mark href, and an empty string when the editor cannot answer", () => {
    // What the function does: a value when there is a mark, and empty when the read throws.
    const withMark = {
      getAttributes: (name: string) => (name === "link" ? { href: "https://example.test/a" } : {}),
    } as never;
    expect(makeState({ getEditor: () => withMark }).link.markHref(withMark)).toBe(
      "https://example.test/a",
    );
    const bare = { getAttributes: () => ({}) } as never;
    expect(makeState().link.markHref(bare)).toBe("");
    expect(makeState().link.markHref(null)).toBe("");
    const throwing = {
      getAttributes: () => {
        throw new Error("destroyed");
      },
    } as never;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(makeState().link.markHref(throwing)).toBe("");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("the selection block carries a REASON, not a boolean", () => {
  // "No selection menu now" has two reasons with different releases (the drag ends on
  // `pointerup`/`pointercancel`, the outside press on `selectionUpdate`), so it is not one boolean.
  const press = (s: ReturnType<typeof makeState>, target: Element) =>
    s.onDocPointerDown({ target } as unknown as PointerEvent);

  it("clears the drag on pointer release", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const s = makeState({ getContainerEl: () => container });
    press(s, container);
    expect(s.selectionBlocked).toBe("pointer");
    s.onDocPointerUp();
    expect(s.selectionBlocked).toBeNull();
    container.remove();
  });

  it("clears the outside press on a selection update", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const outside = document.createElement("div");
    document.body.appendChild(outside);
    const s = makeState({ getContainerEl: () => container });
    press(s, outside);
    expect(s.selectionBlocked).toBe("outside");
    s.clearSelectionBlock("outside");
    expect(s.selectionBlocked).toBeNull();
    outside.remove();
    container.remove();
  });

  it("does NOT let a selection update cancel a drag in progress", () => {
    // A drag fires `selectionUpdate` continuously, which must not release the drag's reason.
    const container = document.createElement("div");
    document.body.appendChild(container);
    const s = makeState({ getContainerEl: () => container });
    press(s, container);
    s.clearSelectionBlock("outside");
    expect(s.selectionBlocked).toBe("pointer");
    s.onDocPointerUp();
    expect(s.selectionBlocked).toBeNull();
    container.remove();
  });

  it("does NOT let a pointer release clear the outside press", () => {
    // And an outside press is not released by the finger lifting.
    const container = document.createElement("div");
    document.body.appendChild(container);
    const outside = document.createElement("div");
    document.body.appendChild(outside);
    const s = makeState({ getContainerEl: () => container });
    press(s, outside);
    s.onDocPointerUp();
    expect(s.selectionBlocked).toBe("outside");
    outside.remove();
    container.remove();
  });

  it("is a no-op when the reason does not match, rather than clearing anyway", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const s = makeState({ getContainerEl: () => container });
    press(s, container);
    s.clearSelectionBlock("outside");
    expect(s.selectionBlocked).toBe("pointer");
    s.onDocPointerUp();
    s.clearSelectionBlock("outside");
    expect(s.selectionBlocked).toBeNull();
    container.remove();
  });
});
