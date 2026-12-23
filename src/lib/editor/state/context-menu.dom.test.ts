/**
 */
import { existsSync, readdirSync } from "node:fs";
import { blankSourceComments } from "../testing/fence-blank";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createContextMenuState } from "./context-menu.svelte";
import type { MenuId } from "./panel.svelte";
import { editorMenus } from "../editor-menus";
import { readSource } from "../testing/read-source";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { applyLink } from "../link-url";
import { SafeLink } from "../safe-link";

/**
 * Runs `handle` on a pointermove the way production does: dispatched on a node
 * INSIDE the container, observed by a window listener, and handled DURING the
 * dispatch.
 *
 * `composedPath()` is only populated while the event is being dispatched, so a
 * synthetic `target` is not enough — the tracker resolves the bubble target
 * from the composed path, and a path read after the fact is empty.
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
  return createContextMenuState({
    getEditor: () => null,
    getContainerEl: () => document.createElement("div"),
    getReadonly: () => false,
    getOpenMenu: () => null,
    ...overrides,
  });
}

describe("context-menu state", () => {
  it("openContextMenu sets type and position", () => {
    const s = makeState();
    const el = document.createElement("a");
    el.setAttribute("href", "https://example.com");
    // jsdom returns a 0 rect, so the placement depends on MENU_ABOVE_FLIP_PX
    s.openContextMenu("link", el);
    expect(s.contextMenu?.type).toBe("link");
    expect(s.contextMenu?.href).toBe("https://example.com");
    expect(s.contextMenu?.el).toBe(el);
  });

  it("openTableMenu declines a host config with no `edit` list instead of throwing", () => {
    // The defect: the guard optional-chained `menus.table?.event` and then read
    // `menus.table.edit.length` unguarded, so the ONE host config
    // `sectionActionIds` was created to survive —
    // `{ enabled: true, table: { event: 'handle' } }` — threw.
    // Reachable from `mount-editor.ts`'s ContextMenu key, which has already
    // called `e.preventDefault()` by then: the browser's own menu is eaten and
    // nothing opens.
    const s = makeState({
      getMenus: () => ({ enabled: true, table: { event: "handle" } }),
    });
    expect(() => s.openTableMenu()).not.toThrow();
    expect(s.openTableMenu()).toBe(false);
    expect(s.contextMenu).toBeNull();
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
    // `isActive` throws on a destroyed instance, and this method is reached
    // from a rAF / raw keydown path where an escaping throw is an uncaught
    // listener error. `liveEditor` only filters `isDestroyed === true`, so the
    // probe itself carries the guard — the rule `bubble-actions.ts` already
    // follows. Regression: this store used to call `editor.isActive` raw.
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
    expect(s.contextMenu).toBeNull();
  });

  // An armed hover open must not take over a bubble that opened AFTER it.
  //
  // The hover arms for one element and opens a bubble for it after
  // `showDelay`; anything that opens a bubble for a DIFFERENT element in that
  // window — a keyboard selection opening the text bubble — is the newer
  // surface. The armed timer used to fire anyway and REPLACE it, so the
  // user's selection bubble was gone a third of a second after it appeared.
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
      s.openContextMenu("text", other);
      expect(s.contextMenu?.type).toBe("text");
      vi.advanceTimersByTime(editorMenus.showDelay + 100);
      expect(s.contextMenu?.type, "the armed hover must not take the newer bubble over").toBe(
        "text",
      );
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
    s.openContextMenu("image", el);
    expect(s.contextMenu?.src).toBe("/uploads/x.png");
  });

  it("destroy is safe with no timers armed", () => {
    const s = makeState();
    expect(() => s.destroy()).not.toThrow();
  });

  it("destroy releases the bubble, its anchor and both form flags", () => {
    // `destroy()` must clear `contextMenu` itself (and the DOM node
    // `activeContextEl` holds), not only the two form flags. The
    // returned handlers stay reachable — this is an `internals` seam — so a
    // rewiring host could still drive a `$state` write after teardown.
    const s = makeState();
    const el = document.createElement("a");
    el.setAttribute("href", "https://example.com");
    s.openContextMenu("link", el);
    s.contextLinkOpen = true;
    s.contextImageAltOpen = true;
    // Bind the nodes the template's `bind:this` would normally own. Without
    // this the `contextMenuEl` assertion below was VACUOUS: nothing had ever
    // set the field, so it was trivially null after destroy. A rewiring host
    // driving this store without a component never runs Svelte's unmount
    // teardown, so `destroy()` has to release them itself.
    //
    // All four, deliberately: `contextLinkTextInput` is the one that was
    // being missed, because `destroy()` nulled the other three from memory
    // rather than from the `bind:` sites, and the test bound the same three.
    // One list, written down in both places, is what a new field would have
    // to be added to twice.
    s.contextMenuEl = document.createElement("div");
    s.contextLinkInput = document.createElement("input");
    s.contextLinkTextInput = document.createElement("input");
    s.contextImageAltInput = document.createElement("input");
    // …and the three user-entered drafts, bound and NON-default for the same
    // reason the four nodes above were: `closeSubordinateForms` clears the form
    // FLAGS and the link mirror and deliberately leaves what the user TYPED
    // alone, because `accumulate` mode depends on a draft surviving a re-open.
    // Correct for a close, wrong for a TEARDOWN — there is nothing left to
    // re-open into, and the returned handlers stay reachable on an `internals`
    // seam, so a URL, a label and an alt-text outlived the component that
    // owned them.
    //
    // Asserting only the empty strings would be vacuous, so each is written
    // first.
    s.contextLinkUrl = "https://draft.example";
    s.contextLinkText = "Draft label";
    s.contextImageAlt = "Draft alt text";
    s.destroy();
    expect(s.contextMenu).toBeNull();
    expect(s.contextMenuEl).toBeNull();
    expect(s.contextLinkInput).toBeNull();
    expect(s.contextLinkTextInput).toBeNull();
    expect(s.contextImageAltInput).toBeNull();
    expect(s.contextLinkOpen).toBe(false);
    expect(s.contextImageAltOpen).toBe(false);
    expect(s.contextLinkHasLink).toBe(false);
    expect(s.contextLinkUrl, "a typed URL does not outlive the form").toBe("");
    expect(s.contextLinkText, "nor does a typed label").toBe("");
    expect(s.contextImageAlt, "nor does a typed alt text").toBe("");
    // A late geometry refresh must be inert, not a live write.
    expect(() => s.repositionContextMenu()).not.toThrow();
    expect(s.contextMenu).toBeNull();
  });

  it("a CLOSE keeps the drafts (the non-vacuity half of destroy releasing them)", () => {
    // The other half of the fence in the destroy test above. `close()` must NOT
    // clear the drafts: `openLinkForm(…, 'accumulate')` exists precisely to keep
    // what the user typed across a re-open, so clearing them here would open an
    // empty form after an Escape. Only a TEARDOWN releases them, because only a
    // teardown ends the component that owns them.
    const s = makeState();
    s.contextLinkUrl = "https://draft.example";
    s.contextLinkText = "Draft label";
    s.contextImageAlt = "Draft alt text";
    s.close();
    expect(s.contextLinkUrl, "a close keeps what the user typed").toBe("https://draft.example");
    expect(s.contextLinkText).toBe("Draft label");
    expect(s.contextImageAlt).toBe("Draft alt text");
    s.destroy();
  });

  it("refuses to open after destroy — the funnel and the openers latch", () => {
    // `destroy()` ends with `setMenu(null)` precisely so teardown cannot
    // leave the bubble, its anchor DOM node, or the form flags live on a
    // store whose handlers stay reachable. But `setMenu` itself had no
    // teardown latch, so one call after teardown undid all of it:
    //
    //   s.destroy();
    //   s.openContextMenu('link', el);   // -> contextMenu = <target>
    //
    // resurrecting the store with a live `$state.raw` write and a retained
    // anchor. `announce` and `focusContextMenu` already carried a latch;
    // the funnel did not, because it was only reached from paths that
    // happened to no-op once the state was empty — an accident of ordering,
    // not a guard. Each opener needs its own too, since `openContextMenu`
    // and `openLinkForm` write `activeContextEl` / the form flags BEFORE
    // reaching the funnel.
    const s = makeState();
    const el = document.createElement("a");
    el.setAttribute("href", "https://example.com");
    s.destroy();

    s.openContextMenu("link", el);
    expect(s.contextMenu).toBeNull();

    s.openTableMenu();
    expect(s.contextMenu).toBeNull();

    expect(s.openTableMenu()).toBe(false);

    // The four entry points that are NOT neutralised by the funnel's latch the
    // way `runMenuAction` is: `refreshContextMenu` writes `activeContextEl` and
    // `repositionContextMenu` writes it plus the link mirror before the funnel
    // refuses,
    // `onDocPointerDown` writes `selectionBlock` on two arms, and the two
    // reposition paths each pay two `coordsAtPos` layout reads per keystroke
    // against a destroyed store. Fenced only by `Editor.svelte`'s teardown
    // ORDER (listeners detached, then `instance.teardown()`, then
    // `shell.destroy()`), and reachable through the `internals` rewire seam,
    // where a host owns the tiptap instance and calls `shell.destroy()` against
    // a live editor.
    const anchor = document.createElement("a");
    anchor.setAttribute("href", "https://example.com");
    s.openContextMenu("link", anchor);
    expect(() => {
      s.refreshContextMenu();
      s.repositionContextMenu();
      s.onDocPointerDown(new PointerEvent("pointerdown", { bubbles: true }), null, null, () => {});
      s.onDocPointerUp();
    }).not.toThrow();
    expect(s.contextMenu, "the funnel never re-opened it").toBeNull();

    // The form flags are written directly, not through the funnel.
    s.openLinkForm("https://example.com");
    expect(s.contextLinkOpen).toBe(false);
    expect(s.contextLinkHasLink).toBe(false);
    expect(s.contextLinkUrl).toBe("");
  });

  it("hands focus back to the document when a close strands it", async () => {
    // The Escape path reclaims for itself (`handleBubbleKeys`); the wheel
    // scroll, scrollbar drag, mobile-keyboard resize, Tab-off-the-last-button
    // and outside-press paths all funnel through `setMenu(null)`, which has to
    // reclaim the caret: without it the caret lands on <body> with the bubble
    // gone.
    const focus = vi.fn();
    const chain = vi.fn(() => ({ focus: () => ({ run: focus }) }));
    const editor = { isDestroyed: false, chain } as never;
    const s = makeState({ getEditor: () => editor });
    s.openContextMenu("link", document.createElement("a"));
    s.bubbleFocused = true;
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
    s.openContextMenu("link", document.createElement("a"));
    // Mouse-driven: the user never tabbed into the bubble.
    s.bubbleFocused = false;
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
    s.openContextMenu("link", document.createElement("a"));
    s.bubbleFocused = true;
    s.close();
    // Re-open on another link before the deferred refocus runs.
    s.openContextMenu("link", document.createElement("a"));
    await Promise.resolve();
    await Promise.resolve();
    expect(focus).not.toHaveBeenCalled();
  });

  it("repositionContextMenu is no-op when no menu", () => {
    const s = makeState();
    expect(() => s.repositionContextMenu()).not.toThrow();
  });

  it("onDocPointerDown suppresses selection when clicking outside", () => {
    const s = makeState();
    const panel = document.createElement("div");
    const trigger = document.createElement("button");
    const outside = document.createElement("div");
    document.body.appendChild(outside);
    s.clearSelectionBlock("outside");
    s.onDocPointerDown({ target: outside } as unknown as PointerEvent, panel, trigger, () => {});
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
    s.onDocPointerDown({ target } as unknown as PointerEvent, null, null, () => {});
    s.refreshContextMenu();
    expect(s.contextMenu).toBeNull();
    s.onDocPointerUp();
    expect(s.contextMenu?.type).toBe("text");
  });

  it("setters round-trip", () => {
    const s = makeState();
    s.contextLinkUrl = "https://a";
    expect(s.contextLinkUrl).toBe("https://a");
    s.contextLinkOpen = true;
    expect(s.contextLinkOpen).toBe(true);
  });

  describe("refreshContextMenu identity churn", () => {
    // `contextMenu` is one `$state.raw` signal and every replacement
    // invalidates the bubble's `actions`/`tableActions` deriveds (two arrays
    // + two `Set`s + the registry lookup) and `contentKey`, plus a re-render
    // that re-probes `isActive` per mark toggle. So a refresh that produces
    // an indistinguishable target must not write — and a refresh whose
    // SELECTION moved must, or the toggles go stale.

    /**
     * The rect `placeAtSelection` builds from the two `coordsAtPos` reads,
     * which is where the bubble's vertical placement comes from. Pinned
     * because it is a hand-written min/max over two rects and nothing else
     * covers it: `flipAboveBelow` has its own tests, but passing it the
     * wrong rect is invisible to them. A selection near the top of the
     * viewport must flip BELOW (anchoring to `bottom`), and one lower down
     * must sit ABOVE (anchoring to `top`) — so the two rects are handed back
     * with genuinely different `top`/`bottom` values.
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
      s.refreshContextMenu();
      return s.contextMenu?.y;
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
      // A selection spanning two lines has different rects; the bubble must
      // enclose both. Anchoring to the INNEGER top (20) instead of the outer
      // top (20 here, but the max of the two tops) is the bug this pins.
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
      // The ordering this pins: both `text` openers null
      // `activeContextEl` BEFORE the fallible `placeAtSelection`, so a
      // `coordsAtPos` throw leaves an OPEN link/image bubble with no anchor.
      // Two guards key on that field and both invert when it is null —
      // `anchorIsVisible` skips its container-clipping check, and
      // `repositionContextMenu` runs neither branch, so the bubble freezes
      // where it was and never closes on a detached anchor.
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
      // Real rects: jsdom's all-zero `getBoundingClientRect` makes every box
      // zero-sized, which `anchorVisibleInContainer` reads as "clipped away"
      // — the visibility check would close the bubble for a reason that has
      // nothing to do with the anchor.
      container.getBoundingClientRect = () =>
        ({ top: 0, left: 0, right: 500, bottom: 500, width: 500, height: 500 }) as DOMRect;
      const s = makeState({ getEditor: () => editor, getContainerEl: () => container });
      const link = document.createElement("a");
      link.setAttribute("href", "https://example.com");
      link.getBoundingClientRect = () =>
        ({ top: 20, left: 10, right: 90, bottom: 36, width: 80, height: 16 }) as DOMRect;
      document.body.append(link);
      s.openContextMenu("link", link);
      const open = s.contextMenu;
      expect(open?.type).toBe("link");

      // The selection menu cannot be placed, so it does not open — and the
      // link bubble behind it is untouched rather than orphaned.
      s.refreshContextMenu();
      expect(s.contextMenu).toBe(open);

      // The observable consequence: repositioning still knows its anchor, so
      // a scroll moves the bubble and a detached anchor still closes it.
      s.repositionContextMenu();
      expect(s.contextMenu).toBe(open);
      link.remove();
      s.repositionContextMenu();
      expect(s.contextMenu).toBeNull();
    });

    it("repositioning an ELEMENT bubble reads the anchor rect ONCE per frame", () => {
      // The same rule as the text path above, on the path that had none.
      //
      // `anchorIsVisible`'s parameter was typed `SelectionGeometry | null`, so
      // the text caller could thread its one `coordsAtPos` read through both
      // decisions while the element caller had nowhere to put its rect and
      // re-read `activeContextEl.getBoundingClientRect()` inside the
      // visibility check and again for the placement. That is three forced
      // layouts a frame — on every scroller on the page, for as long as a
      // link or image bubble is open — and the asymmetry was the defect, not
      // the count.
      //
      // Counted per ELEMENT, because "the total is small" is satisfiable by a
      // change that traded one read for another.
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
      // In the tree, all the way up: `repositionContextMenu` closes a
      // DETACHED anchor before it reads a rect, and `isDetached` is
      // `!isConnected` — so a container that was never appended would measure
      // zero reads for a reason that has nothing to do with what is under
      // test.
      document.body.append(container);
      container.append(anchor);

      const s = makeState({ getContainerEl: () => container });
      s.openContextMenu("link", anchor);
      anchorReads = 0;
      containerReads = 0;

      s.repositionContextMenu();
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
      const beforeMove = s.contextMenu?.y;
      s.repositionContextMenu();
      expect(anchorReads, "a real move does not re-read either").toBe(1);
      // The placement came from the ONE read: the anchor moved 50px down,
      // so the bubble did too. Asserting the relation rather than a literal
      // because which edge `y` names depends on the flip, and the flip is
      // `placement.dom.test.ts`'s subject, not this fence's.
      expect(s.contextMenu?.y).not.toBe(beforeMove);
      expect(s.contextMenu?.y).toBeGreaterThan((beforeMove ?? 0) + 40);
      container.remove();
    });

    it("repositioning a text bubble reads the selection coords ONCE per frame", () => {
      // `repositionContextMenu` runs from the capture-phase window
      // scroll/resize bundle, so it is once per frame for as long as a text
      // bubble is open, on every scroller on the page — and `coordsAtPos` is
      // the layout-forcing read. Two decisions wanted the same box (is the
      // anchor still visible, where does the bubble go) and each read it
      // separately: four reads a frame.
      //
      // Counted, not estimated, and counted per POSITION, because a
      // `min`/`max` over the pair is only correct if both halves are read.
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
      s.refreshContextMenu();
      reads.clear();

      s.repositionContextMenu();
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
      // A drag across cells, or the merged cell that stays selected after a merge,
      // used to pop a formatting pill unasked. The merge/split handle is the
      // on-demand surface for it.
      const { editor, coords } = tableEditor(true);
      const s = makeState({ getEditor: () => editor, getContainerEl: container });
      s.refreshContextMenu();
      expect(s.contextMenu).toBeNull();
      // Refused BEFORE the two layout reads, not after.
      expect(coords).not.toHaveBeenCalled();
    });

    it("still opens it over a text range inside a cell (the control)", () => {
      const { editor } = tableEditor(false);
      const s = makeState({ getEditor: () => editor, getContainerEl: container });
      s.refreshContextMenu();
      expect(s.contextMenu?.type).toBe("text");
      expect(s.contextMenu?.tableMenu).toBeUndefined();
    });

    it("closes an open text bubble when the selection becomes a CellSelection", () => {
      const text = tableEditor(false);
      const cells = tableEditor(true);
      let current = text.editor;
      const s = makeState({ getEditor: () => current, getContainerEl: container });
      s.refreshContextMenu();
      expect(s.contextMenu?.type).toBe("text");
      current = cells.editor;
      s.refreshContextMenu();
      expect(s.contextMenu).toBeNull();
    });

    it("a link bubble repositions without reading the selection at all", () => {
      // The other direction: the shared read must not become a cost the
      // link/image path never had. Its anchor is an element, so zero
      // `coordsAtPos` calls is the correct answer, not merely a cheaper one.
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
      s.openContextMenu("link", link);
      reads = 0;

      s.repositionContextMenu();
      expect(reads).toBe(0);
      expect(s.contextMenu?.type).toBe("link");
      link.remove();
    });

    it("does not replace the target when nothing observable changed", () => {
      const container = document.createElement("div");
      const editor = selectionEditor(0, 4);
      const s = makeState({ getEditor: () => editor, getContainerEl: () => container });
      s.refreshContextMenu();
      const first = s.contextMenu;
      expect(first?.type).toBe("text");

      // A second refresh with the identical selection and identical
      // geometry — the double-fire of one keystroke, or a no-op
      // transaction. Same object out, so nothing downstream re-renders.
      s.refreshContextMenu();
      expect(s.contextMenu).toBe(first);
    });

    it("skips both layout reads when the selection range is unchanged", () => {
      // The range pre-check exists to keep the LAYOUT out of the refresh, not
      // only the state write: `coordsAtPos` forces layout, and the second
      // half of one keystroke's double fire carries the same range as the
      // first. A moved range still pays both reads — the sibling test above
      // pins that half.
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
      s.refreshContextMenu();
      const first = s.contextMenu;
      expect(reads, "the first placement reads both edges").toBe(2);

      s.refreshContextMenu();
      expect(reads, "no second pair of coordsAtPos").toBe(2);
      expect(s.contextMenu).toBe(first);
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
      s.refreshContextMenu();
      const first = s.contextMenu;

      // Typing inside the selection: same anchor element, same rects (the
      // stub returns fixed coords), DIFFERENT range. The bubble's mark
      // toggles are re-probed on render, so this MUST go through setMenu —
      // this is the case an epsilon guard would have wrongly swallowed.
      from = 1;
      to = 5;
      s.refreshContextMenu();
      expect(s.contextMenu).not.toBe(first);
      expect(s.contextMenu?.selFrom).toBe(1);
      expect(s.contextMenu?.selTo).toBe(5);
    });
  });

  it("runMenuAction closes the menu before running (anchor spread survives)", () => {
    let seenType: string | undefined;
    const s = makeState({
      getEditor: () => ({ chain: () => ({}) }) as never,
    });
    const el = document.createElement("a");
    el.setAttribute("href", "https://example.com");
    s.openContextMenu("link", el);
    s.runMenuAction({
      id: "removeLink",
      label: "Remove",
      run: (ctx) => {
        seenType = ctx.type;
      },
    });
    expect(seenType).toBe("link");
    expect(s.contextMenu).toBe(null);
  });

  it("uses the explicit semantic target for table actions", () => {
    let seenType: string | undefined;
    const editor = { isDestroyed: false, isEditable: true, chain: () => ({}) } as never;
    const s = makeState({ getEditor: () => editor });
    s.openContextMenu("text", document.createElement("div"));
    s.runMenuAction(
      { id: "custom-table", label: "Table action", run: (ctx) => void (seenType = ctx.type) },
      "table",
    );
    expect(seenType).toBe("table");
  });

  it("does not run a custom mutating action in readonly mode", () => {
    const run = vi.fn();
    const s = makeState({
      getEditor: () => ({ isEditable: false, chain: () => ({}) }) as never,
    });
    const el = document.createElement("a");
    el.setAttribute("href", "https://example.com");
    s.openContextMenu("link", el);
    s.runMenuAction({ id: "custom-mutate", label: "Mutate", run });
    expect(run).not.toHaveBeenCalled();
  });
  it("runMenuAction keeps the menu open for copy (inline Copied feedback)", () => {
    const s = makeState({
      getEditor: () => ({ chain: () => ({}) }) as never,
    });
    const el = document.createElement("a");
    el.setAttribute("href", "https://example.com");
    s.openContextMenu("link", el);
    s.runMenuAction({ id: "copy", label: "Copy URL", run: () => {} });
    expect(s.contextMenu?.type).toBe("link");
  });

  it("an action with no implementation declines instead of reporting success", () => {
    // `run` is OPTIONAL in `ContextMenuAction`, and `registerContextAction`
    // rejects a registry entry with no run/hook/palette — but a host `menus`
    // config is plain JS that nothing type-checks, so this store is where the
    // two meet.
    //
    // `action.run?.()` yielded `undefined`, and `settleActionResult` folds
    // that as `raw !== false`, i.e. SUCCESS: the bubble closed as if the
    // command had run, and `ContextBubble.runBubbleAction` took its `ok` arm.
    const s = makeState({ getEditor: () => ({ chain: () => ({}) }) as never });
    const el = document.createElement("a");
    el.setAttribute("href", "https://example.com");
    s.openContextMenu("link", el);
    expect(s.contextMenu).not.toBe(null);

    const result = s.runMenuAction({ id: "no-implementation", label: "Does nothing" });
    expect(result).toBe(false);
    // Load-bearing: a "success" closes the bubble, so the assertion above
    // alone could pass on a decline that still tore the menu down.
    expect(s.contextMenu, "a decline must not close the bubble").not.toBe(null);
  });

  it("closing the menu fires closeOrphanPalettes and resets the link form", () => {
    const closeOrphanPalettes = vi.fn();
    const s = makeState({ closeOrphanPalettes });
    s.contextLinkOpen = true;
    s.close();
    expect(closeOrphanPalettes).toHaveBeenCalledOnce();
    expect(s.contextLinkOpen).toBe(false);
  });

  it("replacing a target closes subordinate palettes", () => {
    const closeOrphanPalettes = vi.fn();
    const s = makeState({ closeOrphanPalettes });
    s.openContextMenu("link", document.createElement("a"));
    s.openContextMenu("image", document.createElement("img"));
    expect(closeOrphanPalettes).toHaveBeenCalledOnce();
  });

  it("a null write on a fully-closed state is a no-op (idempotent close)", () => {
    const closeOrphanPalettes = vi.fn();
    const s = makeState({ closeOrphanPalettes });
    const el = document.createElement("a");
    s.openContextMenu("link", el);
    s.close(); // real close: choreography fires
    s.close(); // already closed: no-op
    expect(closeOrphanPalettes).toHaveBeenCalledOnce();
  });

  // Load-bearing regression pin: the toolbar link form lives in the panel
  // slot, so it opens with contextMenu already null. The null-write reset
  // (clearing the stale contextLinkOpen) must survive the idempotence guard.
  it("a null write still resets the link form when only the form is open", () => {
    const s = makeState();
    s.contextLinkOpen = true;
    s.close(); // contextMenu was already null; the form flag must clear
    expect(s.contextLinkOpen).toBe(false);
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
    s.openContextMenu("image", image);
    expect(s.runMenuAction({ id: "editImage", label: "Edit alt text", hook: "editImage" })).toBe(
      true,
    );
    expect(s.contextImageAltOpen).toBe(true);
    expect(s.contextImageAlt).toBe("Network diagram");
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
    s.openContextMenu(type, document.createElement(type === "link" ? "a" : "img"));
    expect(s.runMenuAction({ id: hook, label: "Edit", hook })).toBe(true);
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
      s.openContextMenu("image", image);
      s.refreshContextMenu();
      expect(s.contextMenu?.type).toBe("image");
      // Another selection is the text bubble's again.
      Object.assign(selection, { from: 0, to: 2, node: undefined });
      s.refreshContextMenu();
      expect(s.contextMenu?.type).toBe("text");
    } finally {
      s.destroy();
      container.remove();
    }
  });

  it("a LIVE subordinate form is reset by any bubble opening behind it", () => {
    // The type-agnostic half of the rule. A geometry-only refresh rebuilds the
    // menu from the same anchor, so keying the reset on the incoming TYPE is
    // what would make every such write dismiss the form being typed in — and
    // it is `replacesTarget` (the target actually changing) that must drive
    // those, not this arm.
    //
    // What this arm is for is the case `replacesTarget` cannot cover: a bubble
    // opening with NO prior bubble, so there is no target to replace, while the
    // panel-slot toolbar link form is sitting open behind it. Asking whether a
    // form is LIVE covers every target type, which the `menu.type === 'image'`
    // spelling did not.
    for (const type of ["link", "image"] as const) {
      const s = makeState();
      s.contextLinkOpen = true;
      const el = type === "link" ? document.createElement("a") : document.createElement("img");
      s.openContextMenu(type, el);
      expect(s.contextLinkOpen, `${type} bubble behind a live form`).toBe(false);
    }
  });

  it("no bubble at all leaves the flags alone, and only a real form-live blocks the reset", () => {
    // The negative control for the arm above: with no form open, `noPriorBubble`
    // is true and nothing is live, so the reset must NOT fire. This is what keeps
    // the predicate from degrading into "the first bubble always clears".
    const s = makeState();
    s.openContextMenu("link", document.createElement("a"));
    expect(s.contextMenu?.type).toBe("link");
    // Still open, and no form was fabricated by the reset path.
    expect(s.contextLinkOpen).toBe(false);
  });

  it("an image bubble with NO prior bubble still clears the toolbar link form", () => {
    // The panel-slot toolbar form owns `contextLinkOpen` while
    // `contextMenu` is still null, so there is no target to "replace" —
    // this is the one case `replacesTarget` cannot cover, so the guard
    // cannot read `contextMenu === null` AFTER the
    // write: that predicate is permanently false. A stale flag here gates
    // `refreshContextMenu`, so the image bubble would refuse to die on
    // blur and would silence selection menus behind it.
    const s = makeState();
    s.contextLinkOpen = true;
    const img = document.createElement("img");
    s.openContextMenu("image", img);
    expect(s.contextLinkOpen).toBe(false);
    expect(s.contextImageAltOpen).toBe(false);
    // The image bubble itself is live.
    expect(s.contextMenu?.type).toBe("image");
  });

  it("a link bubble with no prior bubble CLEARS the link form flags it would double-bind", () => {
    // There is ONE shared `LinkForm` and TWO independent render gates for
    // it — the panel slot in `Editor.svelte` and the bubble's own
    // `contextLinkOpen` in `ContextBubble.svelte` — and neither was aware of
    // the other. `setMenu` deliberately does NOT clear `contextLinkOpen`
    // when a bubble opens with no prior bubble, precisely so the panel-slot
    // form can sit open behind it, so opening the bubble's form on top of a
    // live panel form mounted BOTH: two visible "Edit link" dialogs editing
    // one URL, with `BubbleLinkForm`'s four `bind:`/`bind:this` targets bound
    // twice. Whichever unmounted first then wrote `null` over the
    // survivor's node.
    //
    // Reachable through the `internals` rewire seam (`createContextMenuState` is
    // a documented seam) and from `openTableMenu` with no pointer involved at
    // all — `Alt+Shift+T` / `Shift+F10` reach a `text` target whose `showForm`
    // is also true.
    const s = makeState();
    s.contextLinkOpen = true;
    s.openContextMenu("link", document.createElement("a"));
    expect(s.contextLinkOpen, "no second form binds to the same fields").toBe(false);
    // The bubble itself is live, so the reset did not take the menu with it.
    expect(s.contextMenu?.type).toBe("link");
  });

  it("openLinkForm refuses in readonly mode", async () => {
    const s = makeState({ getReadonly: () => true });
    await s.openLinkForm("https://x");
    expect(s.contextLinkOpen).toBe(false);
    expect(s.contextLinkUrl).toBe("");
  });

  it("openLinkForm replace mode seeds fresh; accumulate keeps the draft", async () => {
    const s = makeState();
    await s.openLinkForm("https://seed", "replace");
    expect(s.contextLinkUrl).toBe("https://seed");
    s.contextLinkUrl = "https://draft";
    await s.openLinkForm("https://seed", "accumulate");
    expect(s.contextLinkUrl).toBe("https://draft");
  });

  it("openLinkForm seeds display text from the selection; accumulate keeps the draft", async () => {
    const editor = {
      getAttributes: () => ({}),
      isActive: () => false,
      state: { selection: { from: 0, to: 4, empty: false }, doc: { textBetween: () => "Docs" } },
    } as never;
    const s = makeState({ getEditor: () => editor });
    await s.openLinkForm("", "replace");
    expect(s.contextLinkText).toBe("Docs");
    s.contextLinkText = "Draft label";
    await s.openLinkForm("", "accumulate");
    expect(s.contextLinkText).toBe("Draft label");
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
      s.openContextMenu("link", el);
      expect(
        s.runMenuAction({ id: "editLink", label: "Edit link", hook: "editLink" }),
        "the hook opened the form",
      ).toBe(true);
      // The reseed runs after `openLinkForm`'s `tick()`.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(s.contextLinkText).toBe(seeded ? label : "");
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
      s.openContextMenu("link", host.querySelector("a")!);
      s.runMenuAction({ id: "editLink", label: "Edit link", hook: "editLink" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      const caret = editor.state.selection.from;
      expect(applyLink(editor, "https://new.example", s.contextLinkText)).toBe("applied");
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

  it("openLinkForm focuses the label field on an empty fresh form, else the URL", async () => {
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
    s.contextLinkInput = urlInput;
    s.contextLinkTextInput = textInput;
    await s.openLinkForm("", "replace");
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
    s2.contextLinkInput = urlInput;
    s2.contextLinkTextInput = textInput;
    await s2.openLinkForm("", "replace");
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
    const first = s.openLinkForm("https://a", "replace");
    const second = s.openLinkForm("https://b", "replace");
    await Promise.all([first, second]);
    expect(s.contextLinkUrl).toBe("https://b");
  });

  it("openLinkForm resolves false when it declines or is superseded", async () => {
    // The RETURN is the fence for the supersede check living inside the
    // function rather than at its callers. `openLinkForm` has two early
    // returns above the `++linkFormEpoch` that takes its ticket
    // (`destroyed`, `getReadonly()`), so "whatever the counter holds after
    // the call" is not reliably this open's ticket — the `editLink` caller
    // reading it back that way inherits the PREVIOUS open's.
    // `false` makes that unrepresentable rather than merely guarded.
    const editor = {
      getAttributes: () => ({}),
      isActive: () => false,
      state: { selection: { from: 0, to: 0, empty: true }, doc: { textBetween: () => "" } },
    } as never;

    // Declined in readonly.
    const ro = makeState({ getEditor: () => editor, getReadonly: () => true });
    await expect(ro.openLinkForm("https://x", "replace")).resolves.toBe(false);

    // Won.
    const ok = makeState({ getEditor: () => editor });
    await expect(ok.openLinkForm("https://x", "replace")).resolves.toBe(true);

    // Superseded: `a` takes a ticket, `b` bumps it, `a` settles second.
    const s = makeState({ getEditor: () => editor });
    const a = s.openLinkForm("https://a", "replace");
    const b = s.openLinkForm("https://b", "replace");
    await expect(Promise.all([a, b])).resolves.toEqual([false, true]);
  });

  it("a link-form open still awaiting its tick cannot focus after destroy()", async () => {
    // The `linkFormEpoch++` in `destroy()`.
    //
    // The positive half that fences the epoch is the epoch's own reach: an open
    // that has already passed `setMenu`/the flag writes and is parked on the
    // tick must not reach its focus call.
    //
    // So drive it through the path where the flag is NOT what stops the
    // continuation: open, let the seeding land, then destroy, and assert the
    // input was never focused at all.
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
    s.contextLinkInput = input;
    s.contextLinkTextInput = textInput;
    const opening = s.openLinkForm("", "replace");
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
    s.contextLinkInput = input;
    // Canonical wiring: the panel receives the ctx state's panelHooks.
    panel.setPanelHooks(s.panelHooks);
    hooks.onOpen!("link" as MenuId);
    await vi.waitFor(() => expect(focus).toHaveBeenCalled());
    expect(s.contextLinkOpen).toBe(true);
    // accumulate: no draft, falls back to the selection's own href.
    expect(s.contextLinkUrl).toBe("https://current");
    hooks.onClose!("link");
    // Refocus is deferred a microtask so an outside press can keep focus.
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
  });

  it("panelHooks: opening the link panel CLOSES a bubble already sitting behind it", async () => {
    // There is ONE shared `LinkForm` and TWO independent render gates for
    // it — the panel slot in `Editor.svelte` and the bubble's own
    // `contextLinkOpen` in `ContextBubble.svelte` — and neither was aware of
    // the other. `setMenu` deliberately does NOT clear `contextLinkOpen`
    // when a bubble opens with no prior bubble, precisely so the panel-slot
    // form can sit open behind it, so opening the panel's form on top of a
    // live bubble mounted BOTH: two visible "Edit link" dialogs editing one
    // URL, with `BubbleLinkForm`'s four `bind:`/`bind:this` targets bound
    // twice. Whichever unmounted first then wrote `null` over the
    // survivor's node.
    //
    // Reachable with no document `pointerdown` (which would have closed the
    // bubble for us): Ctrl/Cmd+K over a selection, or a tap on a link while
    // the toolbar link panel is already open.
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
      h.onOpen = s.panelHooks.onOpen!;
      h.onClose = s.panelHooks.onClose!;
    }

    // A live text bubble, as a selection or a tap would leave behind.
    const para = document.createElement("p");
    document.body.appendChild(para);
    s.openContextMenu("text", para);
    expect(s.contextMenu).not.toBeNull();
    expect(s.contextLinkOpen).toBe(false);

    hooks.onOpen!("link" as MenuId);
    await vi.waitFor(() => expect(s.contextLinkOpen).toBe(true));

    // The bubble is GONE, so exactly one of the two gates is true. Asserting
    // the invariant rather than "the panel opened" is the point: the panel
    // opening is not what was broken.
    expect(s.contextMenu).toBeNull();
    expect(s.contextLinkOpen).toBe(true);
    para.remove();
  });

  it("keeps the image alt form open during a selection refresh", () => {
    const editor = {
      state: { selection: { from: 0, to: 4, empty: false } },
    } as never;
    const s = makeState({ getEditor: () => editor });
    const image = document.createElement("img");
    s.openContextMenu("image", image);
    s.contextImageAltOpen = true;
    s.refreshContextMenu();
    expect(s.contextImageAltOpen).toBe(true);
  });

  it("keeps the image alt form open through a reposition (scroll/resize)", () => {
    // `repositionContextMenu` runs on every capture-phase window scroll, so
    // ANY scroller on the page reached it — and its write carries the same
    // (type, el), which a form reset reading only that pair mistakes for "an
    // image target replaced the link one". One trackpad scroll then closes the
    // alt-text form the user was typing in. The reset is keyed on the TARGET
    // changing, so a geometry-only refresh is a no-op for the forms.
    //
    // Rect stubs are load-bearing: with jsdom's all-zero rects the anchor
    // reads as scrolled away and `repositionContextMenu` closes the bubble
    // (a different, correct path), which would make this pass for the
    // wrong reason.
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
    s.openContextMenu("image", img);
    expect(s.contextImageAltOpen).toBe(false);
    s.contextImageAltOpen = true;
    s.repositionContextMenu();
    expect(s.contextMenu).not.toBeNull();
    expect(s.contextImageAltOpen).toBe(true);
    s.repositionContextMenu();
    expect(s.contextImageAltOpen).toBe(true);
  });

  it("clears linkHref for an image target so the Open gate reads the image src", () => {
    // `ContextBubble`'s `liveHref` is `linkHref || contextMenu.href`, and
    // an image menu has no `href` — a leftover link href made the image's
    // Open/Copy safety gate evaluate the PREVIOUS link's URL.
    const s = makeState();
    const a = document.createElement("a");
    a.getAttribute = (name: string) => (name === "href" ? "https://old.example" : null);
    document.body.appendChild(a);
    s.openContextMenu("link", a);
    expect(s.linkHref).toBe("https://old.example");
    const img = document.createElement("img");
    img.getAttribute = (name: string) => (name === "src" ? "/uploads/a.png" : null);
    document.body.appendChild(img);
    s.openContextMenu("image", img);
    expect(s.linkHref).toBe("");
  });

  it("clears linkHref for a TEXT target opened through openContextMenu", () => {
    // `openContextMenu`'s signature accepts `'text'`, and the shipped callers
    // pass `'link' | 'image'` (see `resolveBubbleTarget`) — so the exported
    // `openMenu` seam could open a text bubble carrying the previous link's
    // URL, and `ContextBubble`'s `liveHref` (`linkHref || contextMenu.href`)
    // then gated its Open/Copy on a link the text does not have.
    //
    // THE MUTATION: dropping the funnel's non-link clear in `setMenu` fails
    // this.
    const s = makeState();
    const a = document.createElement("a");
    a.getAttribute = (name: string) => (name === "href" ? "https://old.example" : null);
    document.body.appendChild(a);
    s.openContextMenu("link", a);
    expect(s.linkHref).toBe("https://old.example");

    const text = document.createElement("span");
    document.body.appendChild(text);
    s.openContextMenu("text", text);
    expect(s.linkHref, "a text bubble carries no link URL").toBe("");
    document.body.replaceChildren();
  });

  it("clears linkHref for a TEXT target too, not just an image one", () => {
    // The selection path, and the one the funnel's own arms could not cover: a
    // text bubble opening with NO prior bubble and no live form reaches neither
    // `replacesTarget` nor `formTakesOver`, so
    //   hover a link → bubble closes → user selects plain text
    // used to leave `linkHref` at the PREVIOUS link's URL and gate the text
    // bubble's Open and Copy actions on an unrelated link. `setMenu` now clears
    // the mirror for every target it installs that is not a link, whichever
    // path the target arrived by. Latent today only because the shipped
    // `text.edit` list omits `open` — and `'open'` is the FIRST entry of both
    // `link.edit` and `image.edit`, so one config line arms it. See
    // docs/details/editor-bubbles.md § "`linkHref` has TWO SOURCES".
    const s = makeState();
    const a = document.createElement("a");
    a.getAttribute = (name: string) => (name === "href" ? "https://old.example" : null);
    document.body.appendChild(a);
    s.openContextMenu("link", a);
    expect(s.linkHref).toBe("https://old.example");

    // A text target with a live selection and a caret.
    const editor = {
      isActive: () => false,
      view: { coordsAtPos: () => ({ left: 10, top: 20, bottom: 40 }) },
      state: { selection: { from: 0, to: 4, empty: false, $from: {} }, doc: {} },
    } as never;
    const live = makeState({ getEditor: () => editor });
    live.openContextMenu("link", a);
    expect(live.linkHref).toBe("https://old.example");
    live.refreshContextMenu();
    expect(live.contextMenu?.type, "the text bubble opened").toBe("text");
    expect(live.linkHref, "and it carries no leftover link URL").toBe("");
    document.body.replaceChildren();
  });

  it("seeds the form and the mirror from the SAME source when they disagree", async () => {
    // Two fields describe "the link's URL" and used opposite precedence on the
    // same two inputs:
    //
    //   linkHref       = editorHref || seedHref                        (mark wins)
    //   contextLinkUrl = ... || seedHref || editorHref                (seed wins)
    //
    // `editorHref` is the DOCUMENT's link mark; `seedHref` is the anchor
    // ELEMENT's `href` attribute. They diverge whenever a sanitising renderer
    // has rewritten one — and the two SEEDS were ordered against each other.
    //
    // The consequence: `linkHref` (which feeds `ContextBubble`'s `liveHref`
    // and its `unsafeOpen` gate) and `contextLinkUrl` (the bound `<input>`,
    // i.e. what gets COMMITTED) were different strings — and the form is the
    // only place the user can see the divergence before committing it over
    // the correct value. The mark is the right winner for BOTH: the form
    // wraps/edits the document's link mark. See
    // docs/details/editor-bubbles.md § "`linkHref` has TWO SOURCES".
    const editor = {
      getAttributes: () => ({ href: "https://mark.example/doc" }),
      isActive: () => true,
      state: { selection: { from: 0, to: 4, empty: false }, doc: { textBetween: () => "Docs" } },
    } as never;
    const s = makeState({ getEditor: () => editor });
    // A stale anchor attribute — what a sanitising renderer leaves behind.
    await s.openLinkForm("https://stale-attr.example", "replace");
    expect(s.linkHref, "the mirror reads the mark").toBe("https://mark.example/doc");
    expect(
      s.contextLinkUrl,
      "and the committed field reads the SAME string, not the stale attribute",
    ).toBe(s.linkHref);
  });

  it("falls back to the seed when the document carries no link mark", async () => {
    // The non-vacuity half: if the mark is empty the seed must still win, or
    // "prefer the mark" would blank the field.
    const editor = {
      getAttributes: () => ({}),
      isActive: () => false,
      state: { selection: { from: 0, to: 0, empty: true }, doc: { textBetween: () => "" } },
    } as never;
    const s = makeState({ getEditor: () => editor });
    await s.openLinkForm("https://seed.example", "replace");
    expect(s.linkHref).toBe("https://seed.example");
    expect(s.contextLinkUrl).toBe("https://seed.example");
  });

  it("tracks an existing link on a text selection", async () => {
    const editor = {
      getAttributes: () => ({ href: "https://current.example" }),
      isActive: () => true,
      state: { selection: { from: 0, to: 4, empty: false }, doc: { textBetween: () => "Docs" } },
    } as never;
    const s = makeState({ getEditor: () => editor });
    await s.openLinkForm("", "replace");
    expect(s.contextLinkHasLink).toBe(true);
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
    s.openContextMenu("link", first);
    await s.openLinkForm(first.href, "replace");
    s.contextLinkUrl = "draft-a";
    s.openContextMenu("link", second);
    await s.openLinkForm(second.href, "accumulate");
    expect(s.contextLinkUrl).toBe(second.href);
  });

  it("keeps a failed context action open and contains synchronous throws", () => {
    const editor = { isDestroyed: false, isEditable: true, chain: () => ({}) } as never;
    const s = makeState({ getEditor: () => editor });
    const anchor = document.createElement("a");
    s.openContextMenu("link", anchor);
    expect(s.runMenuAction({ id: "fail", label: "Fail", run: () => false })).toBe(false);
    expect(s.contextMenu).not.toBeNull();
    expect(() =>
      s.runMenuAction({
        id: "throws",
        label: "Throws",
        run: () => {
          throw new Error("boom");
        },
      }),
    ).not.toThrow();
    expect(s.contextMenu).not.toBeNull();
  });

  describe("refreshContextMenuDeferred", () => {
    it("coalesces a burst into one pass and drops the frame on destroy", () => {
      // The rewiring seam: a host that wires its own `transaction` /
      // `selectionUpdate` handlers instead of going through mount-editor.
      const realRaf = globalThis.requestAnimationFrame;
      const realCancel = globalThis.cancelAnimationFrame;
      const frames: FrameRequestCallback[] = [];
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        frames.push(cb);
        return frames.length;
      }) as typeof requestAnimationFrame;
      const cancelled: number[] = [];
      globalThis.cancelAnimationFrame = ((handle: number) => {
        cancelled.push(handle);
      }) as typeof cancelAnimationFrame;
      try {
        const store = createContextMenuState({
          getEditor: () => null,
          getContainerEl: () => null,
          getReadonly: () => true,
          getOpenMenu: () => null,
        });
        store.refreshContextMenuDeferred();
        store.refreshContextMenuDeferred();
        store.refreshContextMenuDeferred();
        expect(frames).toHaveLength(1);
        expect(() => frames[0]?.(0)).not.toThrow();

        store.refreshContextMenuDeferred();
        store.destroy();
        expect(cancelled).not.toHaveLength(0);
        // The coalescer's latch refuses to RUN a queued frame after
        // teardown, so the callback needs no per-site destroyed guard.
        expect(() => frames[1]?.(0)).not.toThrow();
      } finally {
        globalThis.requestAnimationFrame = realRaf;
        globalThis.cancelAnimationFrame = realCancel;
      }
    });
  });
});

describe("the link mark has one reader", () => {
  // `linkHref` is answered from TWO sources — the anchor element's attribute
  // and the document's link mark — and the two are genuinely different
  // questions, so it needs one writer per source rather than one rule. The mark
  // side had THREE readers, and they disagreed about the only thing a read of
  // `getAttributes` can disagree about: `openLinkForm` read the href inside a
  // `try` whose catch also covered an unrelated `isActive` probe, so a throw
  // there discarded the `isActive` answer too; the `editLink` reseed used its
  // own `try`; and `ContextBubble.closeEditForm` used a third that set both
  // fields to a hard-coded empty pair. So an editor torn down mid-read was
  // handled three ways.
  //
  // `markHref` is the one reader now, and it is EXPORTED because the bubble is
  // not in this module. So the rule cannot be "only this file may read it" —
  // it has to be "nobody may spell the call", which is what this checks. See
  // docs/details/editor-bubbles.md § "`linkHref` has TWO SOURCES".
  it("is spelled at no other call site", () => {
    // ROOT-relative, and one file: the definition. A `.test.ts` never reaches
    // the walk at all, so listing one would be a second spelling of a rule the
    // glob already states.
    // The reader's home. It was `context-menu.svelte.ts` and moved with the
    // link form's own state into `state/link-form.svelte.ts` — and the rule is
    // about the DEFINITION, not about the file it happens to sit in.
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
        // Block comments blanked IN PLACE (newlines kept, so line numbers
        // stay true) as well as line comments: `markHref`'s own JSDoc quotes
        // both spellings it replaced, and that is the paragraph a reader is
        // most likely to copy from.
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
    // The reader's own contract, because a fence on the call sites cannot see
    // what the function does. Both halves: a value when there is a mark, and a
    // NAMED empty when the read throws — the shape every caller treats as "no
    // href", so it has to be reachable and it has to be silent about the reason.
    const withMark = {
      getAttributes: (name: string) => (name === "link" ? { href: "https://example.test/a" } : {}),
    } as never;
    expect(makeState({ getEditor: () => withMark }).markHref(withMark)).toBe(
      "https://example.test/a",
    );
    const bare = { getAttributes: () => ({}) } as never;
    expect(makeState().markHref(bare)).toBe("");
    expect(makeState().markHref(null)).toBe("");
    const throwing = {
      getAttributes: () => {
        throw new Error("destroyed");
      },
    } as never;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(makeState().markHref(throwing)).toBe("");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("the selection block carries a REASON, not a boolean", () => {
  // A single boolean cannot mean "no selection menu right now" in this module and
  // in `mount-editor.ts`, with different release events: `pointerup`/`pointercancel`
  // for the drag, `selectionUpdate` for the outside press. A single boolean
  // setter cannot express that, because each release has to clear exactly its own
  // reason — and getting it wrong is not a wrong answer, it is a menu that
  // reappears mid-drag or one that never comes back.
  // `openPanelEl: null` is load-bearing in this helper: passing a real element
  // makes `openPanelEl.contains(t)` return before the container test, so every
  // press reads as an outside one and the drag half is untestable. The other two
  // arguments are irrelevant here — no panel is open, so the first branch is not
  // taken.
  const press = (s: ReturnType<typeof makeState>, target: Element) =>
    s.onDocPointerDown({ target } as unknown as PointerEvent, null, null, () => {});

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
    // The half a boolean could not have said, and the reason the field is not
    // one. `mount-editor.ts` fires this from `selectionUpdate`, which a drag
    // inside the editor produces continuously — so a boolean cleared here
    // re-opened the selection menu on every pointermove of a text selection.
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
    // The mirror: an outside press is cleared by the caret MOVING, not by the
    // finger lifting, so the two release events are not interchangeable in
    // either direction.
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
