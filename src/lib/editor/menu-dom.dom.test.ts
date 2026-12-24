/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { StarterKit } from "@tiptap/starter-kit";
import { TableKit } from "@tiptap/extension-table";
import { existsSync } from "node:fs";
import { blankSourceComments, moduleSources as walkModule } from "./testing/fence-blank";
import { join } from "node:path";
import {
  deleteImageAtElement,
  editorMount,
  composedActiveElement,
  elementFromPointFor,
  focusedChainIfFocused,
  eventInsideContainer,
  composedElementFromEvent,
  asElement,
  asNode,
  canHitTestFromPoint,
  clickTransientAnchor,
  isDetached,
  listenOnVisualViewport,
  mountFromElement,
  observeSize,
  resolveBubbleTarget,
  scrollMovesContainer,
  selectElement,
  setAriaControls,
  selectImageElement,
} from "./menu-dom";
import { readSource } from "./testing/read-source";

function chainStub() {
  const c: Record<string, unknown> = {};
  for (const n of ["focus", "setTextSelection", "setNodeSelection", "deleteSelection"])
    (c[n] as unknown) = vi.fn(() => c);
  (c as Record<string, unknown>).run = vi.fn(() => true);
  return c;
}

function makeEditor(opts: { pos?: number | Error; nodeAt?: unknown; docNode?: unknown }) {
  const chain = chainStub();
  const editor = {
    view: {
      posAtDOM: vi.fn(() => {
        if (opts.pos instanceof Error) throw opts.pos;
        return opts.pos ?? 3;
      }),
    },
    state: { doc: { nodeAt: vi.fn(() => opts.docNode ?? opts.nodeAt ?? null) } },
    chain: () => chain,
  };
  return {
    chain,
    editor: editor as never,
    raw: editor,
  };
}

describe("selectElement", () => {
  it("places the caret on the element", () => {
    const { editor, chain } = makeEditor({ pos: 3 });
    selectElement(editor, document.createElement("a"));
    expect(chain.setTextSelection).toHaveBeenCalledWith(3);
  });

  it("no-ops on detached anchors (any posAtDOM throw degrades to null)", () => {
    const detached = makeEditor({ pos: new RangeError("detached") });
    expect(() => selectElement(detached.editor, document.createElement("a"))).not.toThrow();
    // ProseMirror surfaces stale-anchor failures as RangeError today, but
    // other error types from a dead anchor take the same silent path
    // (DEV-warned) instead of crashing the click.
    const broken = makeEditor({ pos: new TypeError("bug") });
    expect(() => selectElement(broken.editor, document.createElement("a"))).not.toThrow();
    expect(broken.chain.setTextSelection).not.toHaveBeenCalled();
  });

  it.each([
    ["a paragraph", [{ type: "paragraph" }], "paragraph"],
    [
      "a list",
      [
        {
          type: "bulletList",
          content: [{ type: "listItem", content: [{ type: "paragraph" }] }],
        },
      ],
      "paragraph",
    ],
    [
      "a divider",
      [{ type: "horizontalRule" }, { type: "heading", attrs: { level: 2 } }],
      "heading",
    ],
  ])("puts the caret in the first text of a cell that starts with %s", (_what, first, name) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cell = (content: object[]) => ({ type: "tableCell", content });
    const editor = new Editor({
      element: document.body.appendChild(document.createElement("div")),
      extensions: [StarterKit, TableKit],
      content: {
        type: "doc",
        content: [
          {
            type: "table",
            content: [{ type: "tableRow", content: [cell([{ type: "paragraph" }]), cell(first)] }],
          },
        ],
      },
    });
    try {
      const target = editor.view.dom.querySelectorAll("td")[1]!;
      expect(selectElement(editor, target)).toBe(true);
      const { $from, empty } = editor.state.selection;
      expect(empty).toBe(true);
      expect($from.parent.type.name).toBe(name);
      expect(target.contains(editor.view.domAtPos($from.pos).node)).toBe(true);
      expect(warn.mock.calls.flat().join()).not.toContain("TextSelection");
    } finally {
      editor.destroy();
      warn.mockRestore();
    }
  });

  it("reports a failed selection command", () => {
    const { editor, chain } = makeEditor({ pos: 3 });
    (chain.run as ReturnType<typeof vi.fn>).mockReturnValue(false);
    expect(selectElement(editor, document.createElement("a"))).toBe(false);
  });
});

describe("selectImageElement", () => {
  it("places a node selection and propagates failure", () => {
    const { editor, chain } = makeEditor({ pos: 5, docNode: { type: { name: "image" } } });
    expect(selectImageElement(editor, document.createElement("img"))).toBe(true);
    expect(chain.setNodeSelection).toHaveBeenCalledWith(5);
    (chain.run as ReturnType<typeof vi.fn>).mockReturnValue(false);
    expect(selectImageElement(editor, document.createElement("img"))).toBe(false);
  });
});

describe("deleteImageAtElement", () => {
  it("deletes the image at its position", () => {
    const { editor, chain } = makeEditor({
      pos: 5,
      docNode: { type: { name: "image" } },
    });
    deleteImageAtElement(editor, document.createElement("img"));
    expect(chain.setNodeSelection).toHaveBeenCalledWith(5);
    expect(chain.deleteSelection).toHaveBeenCalled();
  });

  it("retries at +1 for leaf-node offsets", () => {
    const { editor, chain, raw } = makeEditor({ pos: 5, docNode: null });
    (raw.state.doc.nodeAt as ReturnType<typeof vi.fn>).mockImplementation((p: number) =>
      p === 6 ? { type: { name: "image" } } : null,
    );
    deleteImageAtElement(editor, document.createElement("img"));
    expect(chain.setNodeSelection).toHaveBeenCalledWith(6);
  });

  it("no-ops when no image is found or the anchor is detached", () => {
    const { editor, chain } = makeEditor({ pos: 5, docNode: null });
    deleteImageAtElement(editor, document.createElement("img"));
    expect(chain.setNodeSelection).not.toHaveBeenCalled();
    const detached = makeEditor({ pos: new RangeError("detached") });
    expect(() =>
      deleteImageAtElement(detached.editor, document.createElement("img")),
    ).not.toThrow();
  });

  it("does not delete when selection or deletion fails", () => {
    const failed = makeEditor({ pos: 5, docNode: { type: { name: "image" } } });
    (failed.chain.run as ReturnType<typeof vi.fn>).mockReturnValue(false);
    expect(deleteImageAtElement(failed.editor, document.createElement("img"))).toBe(false);
    const deletionFailed = makeEditor({ pos: 5, docNode: { type: { name: "image" } } });
    (deletionFailed.chain.run as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);
    expect(deleteImageAtElement(deletionFailed.editor, document.createElement("img"))).toBe(false);
  });
});

describe("mountFromElement (shared transient-mount rule)", () => {
  it("prefers the editor wrap, then falls back to body", () => {
    const wrap = document.createElement("div");
    wrap.className = "tiptap-wrap";
    const inner = document.createElement("input");
    wrap.appendChild(inner);
    document.body.appendChild(wrap);
    expect(mountFromElement(inner)).toBe(wrap);
    const orphan = document.createElement("input");
    document.body.appendChild(orphan);
    expect(mountFromElement(orphan)).toBe(document.body);
    expect(mountFromElement(null)).toBeNull();
    wrap.remove();
    orphan.remove();
  });

  it("editorMount resolves through the same rule (wrap wins)", () => {
    const wrap = document.createElement("div");
    wrap.className = "tiptap-wrap";
    const viewDom = document.createElement("div");
    wrap.appendChild(viewDom);
    document.body.appendChild(wrap);
    expect(editorMount({ view: { dom: viewDom } } as never)).toBe(wrap);
    wrap.remove();
  });

  it("elementFromPointFor accepts a null container (ambient document)", () => {
    // The hover tracker has no container to scope the lookup to, and a
    // missing `elementFromPoint` (SSR/jsdom) must come back as `null`
    // rather than throwing — every caller has a null-tolerant branch.
    const probe = document.createElement("div");
    document.body.appendChild(probe);
    (document as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () =>
      probe;
    expect(elementFromPointFor(null, 1, 2)).toBe(probe);
    expect(elementFromPointFor(undefined, 1, 2)).toBe(probe);
    Reflect.deleteProperty(document, "elementFromPoint");
    expect(elementFromPointFor(null, 1, 2)).toBe(null);
    probe.remove();
  });

  it("elementFromPointFor hits through the container shadow root, not the document", () => {
    // A link inside a shadow root must be hit-tested through THAT root: the
    // outer document's `elementFromPoint` cannot see into it, so using it
    // would report a miss and mis-arm the hover grace-close.
    const rootProbe = document.createElement("div");
    const docProbe = document.createElement("div");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: "open" });
    const inner = document.createElement("div");
    root.appendChild(inner);
    (document as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () =>
      docProbe;
    (root as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () =>
      rootProbe;
    expect(elementFromPointFor(inner, 0, 0)).toBe(rootProbe);
    // No container → the ambient document.
    expect(elementFromPointFor(null, 0, 0)).toBe(docProbe);
    host.remove();
  });

  it("canHitTestFromPoint agrees with the root elementFromPointFor would use", () => {
    // The availability question and the lookup itself must resolve the same
    // root, or a caller falls back to a rect scan for a hit test that works.
    // The live case: a host polyfilling `ShadowRoot.prototype.elementFromPoint`
    // alone. A `table-handles.pointerToCell` that reads
    // `document.elementFromPoint` directly misses it.
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: "open" });
    const inner = document.createElement("div");
    root.appendChild(inner);

    // Neither root has the method (jsdom's shape): no hit test available.
    Reflect.deleteProperty(document, "elementFromPoint");
    expect(canHitTestFromPoint(inner)).toBe(false);
    expect(canHitTestFromPoint(null)).toBe(false);

    // The shadow root has it, the document does not → available, and the
    // bare-document read would have said no.
    (root as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () => null;
    expect(canHitTestFromPoint(inner)).toBe(true);
    expect(elementFromPointFor(inner, 0, 0)).toBe(null);

    // Only the document has it → still available (the seam's fallback root).
    Reflect.deleteProperty(root, "elementFromPoint");
    (document as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () =>
      null;
    expect(canHitTestFromPoint(inner)).toBe(true);
    expect(canHitTestFromPoint(null)).toBe(true);
    Reflect.deleteProperty(document, "elementFromPoint");
    host.remove();
  });
});

describe("composedActiveElement", () => {
  it("descends into an open shadow root instead of stopping at the host", () => {
    // `document.activeElement` is the shadow HOST once focus crosses the
    // boundary, so every `contains(activeElement)` test in the module was
    // false in this topology: `focusPanelOnOpen` never focused a
    // keyboard-opened panel, `deferDocumentRefocus` always early-returned,
    // and `roveFocus` treated every arrow press as "from nowhere". See
    // docs/details/editor-focus.md § "`composedActiveElement`".
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: "open" });
    const inner = document.createElement("button");
    root.appendChild(inner);

    // Light DOM: the plain read is already correct.
    const light = document.createElement("button");
    document.body.appendChild(light);
    light.focus();
    expect(composedActiveElement()).toBe(light);
    expect(document.activeElement).toBe(light);

    // Shadow DOM: the ambient read is the HOST, the composed one is the button.
    inner.focus();
    expect(document.activeElement).toBe(host);
    expect(composedActiveElement()).toBe(inner);
    // The caller's predicate — the one that was silently false.
    expect(host.contains(document.activeElement)).toBe(true);
    expect(root.contains(composedActiveElement())).toBe(true);

    light.remove();
    host.remove();
  });

  it("terminates on the first hop for a light-DOM element", () => {
    // A focusable element with no `shadowRoot`: the loop must not spin.
    const el = document.createElement("button");
    document.body.appendChild(el);
    el.focus();
    expect(composedActiveElement()).toBe(el);
    el.remove();
  });
});

describe("eventInsideContainer", () => {
  /** Build `<host><#shadow-root><container><link>>` and return the parts. */
  function shadowEditor() {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: "open" });
    const container = document.createElement("div");
    const link = document.createElement("a");
    container.appendChild(link);
    root.appendChild(container);
    return { host, root, container, link };
  }

  /**
   * Dispatch a composed pointermove on `node` and report what a WINDOW
   * listener sees, deciding DURING dispatch.
   *
   * Both halves matter. `target` is retargeted across the shadow boundary, and
   * `composedPath()` is only populated while the event is in flight — so a
   * helper that captured the event and read it afterwards would fail for a
   * second, unrelated reason and hide the one under test.
   */
  function atWindow(node: Node, container: Element): { target: Node | null; inside: boolean } {
    const seen: { target: Node | null; inside: boolean } = { target: null, inside: false };
    const capture = (e: Event) => {
      seen.target = e.target instanceof Node ? e.target : null;
      seen.inside = eventInsideContainer(container, e);
    };
    window.addEventListener("pointermove", capture, { once: true });
    node.dispatchEvent(new Event("pointermove", { bubbles: true, composed: true }));
    window.removeEventListener("pointermove", capture);
    return seen;
  }

  it("accepts an in-container light-DOM target without a composed read", () => {
    // The cheap half, and the reason the gate is worth having at all: this
    // must not allocate a `composedPath()` for every pointermove on the page.
    const container = document.createElement("div");
    const inner = document.createElement("span");
    container.appendChild(inner);
    document.body.appendChild(container);
    const e = new Event("pointermove", { bubbles: true });
    Object.defineProperty(e, "target", { value: inner });
    // Proves the fast path is the one that ran, not just that it agreed.
    Object.defineProperty(e, "composedPath", {
      value: () => {
        throw new Error("composed read on the fast path");
      },
    });
    expect(eventInsideContainer(container, e)).toBe(true);
    container.remove();
  });

  it("rejects a target outside the container", () => {
    const container = document.createElement("div");
    const outside = document.createElement("div");
    document.body.append(container, outside);
    const e = new Event("pointermove", { bubbles: true });
    Object.defineProperty(e, "target", { value: outside });
    expect(eventInsideContainer(container, e)).toBe(false);
    container.remove();
    outside.remove();
  });

  it("accepts a retargeted shadow-DOM move, which the bare contains() rejects", () => {
    // The reason this seam exists. `e.target` at a window listener is the
    // shadow HOST; the container is inside that root; so `contains(e.target)`
    // is false for every in-editor move, and the two window-bound pointer
    // gates silently stopped tracking anything in this topology. See
    // docs/details/editor-focus.md § "`eventInsideContainer`".
    const { host, container, link } = shadowEditor();
    const seen = atWindow(link, container);
    expect(seen.target).toBe(host);
    expect(container.contains(seen.target!)).toBe(false);
    expect(seen.inside).toBe(true);
    host.remove();
  });

  it("still rejects a move that genuinely left the container", () => {
    // The fix must not turn the gate into "always accept": the composed read
    // only resolves to something the container holds when the event really
    // originated inside it. `siblingOf` is in the same shadow root, so this
    // is the case a "just unwrap the retargeting" fix would get wrong.
    const { host, root, container } = shadowEditor();
    const outside = document.createElement("div");
    root.appendChild(outside);
    expect(atWindow(outside, container).inside).toBe(false);
    host.remove();
  });

  it("rejects a null target rather than throwing", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const e = new Event("pointermove", { bubbles: true });
    Object.defineProperty(e, "target", { value: null });
    expect(eventInsideContainer(container, e)).toBe(false);
    container.remove();
  });
});

describe("scrollMovesContainer", () => {
  /** Dispatch a non-bubbling `scroll` at `node` and answer for it as a CAPTURING
   * window listener would — the only listener shape that sees every scroller. */
  function answerFor(node: EventTarget, container: Element | null | undefined): boolean {
    let answer: boolean | null = null;
    const capture = (e: Event) => {
      answer = scrollMovesContainer(e, container);
    };
    window.addEventListener("scroll", capture, { capture: true, once: true });
    node.dispatchEvent(new Event("scroll"));
    window.removeEventListener("scroll", capture, { capture: true });
    expect(answer, "the listener ran").not.toBeNull();
    return answer!;
  }

  function setup() {
    const container = document.createElement("div");
    const inner = document.createElement("div");
    container.appendChild(inner);
    const palette = document.createElement("div");
    document.body.append(container, palette);
    return {
      container,
      inner,
      palette,
      done: () => {
        container.remove();
        palette.remove();
      },
    };
  }

  it("counts the page: a document or viewport scroll moves everything", () => {
    const { container, done } = setup();
    expect(answerFor(document, container)).toBe(true);
    expect(answerFor(document.documentElement, container)).toBe(true);
    // …and with no container at all, the page still counts.
    expect(answerFor(document, null)).toBe(true);
    done();
  });

  it("counts `document.scrollingElement` when it is not the root element", () => {
    // Quirks mode reports `<body>` as the scrolling element; the root-element
    // test alone would call a page scroll "some unrelated scroller".
    const { container, done } = setup();
    Object.defineProperty(document, "scrollingElement", {
      configurable: true,
      value: document.body,
    });
    try {
      expect(answerFor(document.body, container)).toBe(true);
    } finally {
      delete (document as { scrollingElement?: unknown }).scrollingElement;
    }
    done();
  });

  it("counts a scroller inside the container", () => {
    const { container, inner, done } = setup();
    expect(answerFor(inner, container)).toBe(true);
    expect(answerFor(container, container)).toBe(true);
    done();
  });

  it("ignores a scroller outside the container, which cannot move it", () => {
    // The reason this is a predicate and not "any scroll": the palette's list and
    // the toolbar's overflow scroll all the time, and closing a table band for
    // each one unmounted it while the table had not moved a pixel.
    const { container, palette, done } = setup();
    expect(answerFor(palette, container)).toBe(false);
    done();
  });

  it("ignores every element scroll when there is no container to hold it", () => {
    const { inner, palette, done } = setup();
    expect(answerFor(inner, undefined)).toBe(false);
    expect(answerFor(palette, null)).toBe(false);
    done();
  });
});

describe("isDetached", () => {
  it("reports attachment, and treats a missing property as attached", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    expect(isDetached(el)).toBe(false);
    el.remove();
    expect(isDetached(el)).toBe(true);
    // Every caller uses this to SKIP work, so an unknown shape must read as
    // "attached" (do the work) rather than "detached".
    expect(isDetached({})).toBe(false);
    expect(isDetached(null)).toBe(false);
    expect(isDetached(undefined)).toBe(false);
  });
});

describe("resolveBubbleTarget", () => {
  function build() {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    container.appendChild(link);
    const img = document.createElement("img");
    img.setAttribute("src", "/a.png");
    container.appendChild(img);
    // A link MARK spanning an image — legal ProseMirror, and what
    // `applyLink` on an image selection produces.
    const nested = document.createElement("a");
    nested.setAttribute("href", "https://example.com/nested");
    const inner = document.createElement("img");
    inner.setAttribute("src", "/b.png");
    nested.appendChild(inner);
    container.appendChild(nested);
    return { container, link, img, nested, inner };
  }

  it("prefers the LINK for a link that wraps an image", () => {
    // The regression: `closest('a, img')` returns the NEARER match, so a
    // tap on a linked image opened the IMAGE bubble while a mouse click on
    // the same pixels opened the LINK one. The link is what the press
    // activates, so it wins.
    const { inner, nested } = build();
    expect(resolveBubbleTarget(inner)).toEqual({ type: "link", el: nested });
  });

  it("resolves a bare image and a bare link from the element itself", () => {
    const { link, img } = build();
    expect(resolveBubbleTarget(link)).toEqual({ type: "link", el: link });
    expect(resolveBubbleTarget(img)).toEqual({ type: "image", el: img });
    // A text node's parent, the shape `contextTargetAtSelection` passes.
    const holder = document.createElement("span");
    holder.appendChild(document.createTextNode("x"));
    link.appendChild(holder);
    expect(resolveBubbleTarget(holder)).toEqual({ type: "link", el: link });
  });

  it("rejects a target outside the container, and accepts everything without one", () => {
    const { container, link } = build();
    const elsewhere = document.createElement("a");
    elsewhere.setAttribute("href", "https://other.example");
    document.body.appendChild(elsewhere);
    // A press on page chrome must not open THIS editor's bubble for the
    // chrome's own links.
    expect(resolveBubbleTarget(elsewhere, container)).toBeNull();
    expect(resolveBubbleTarget(elsewhere, null)).toEqual({ type: "link", el: elsewhere });
    expect(resolveBubbleTarget(link, container)).toEqual({ type: "link", el: link });
    elsewhere.remove();
  });

  it("answers null for a target that is not a link or an image", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const para = document.createElement("p");
    container.appendChild(para);
    expect(resolveBubbleTarget(para, container)).toBeNull();
    expect(resolveBubbleTarget(null, container)).toBeNull();
    expect(resolveBubbleTarget(undefined)).toBeNull();
  });
});

describe("setAriaControls", () => {
  function trigger() {
    const el = document.createElement("button");
    document.body.appendChild(el);
    return el;
  }

  it("sets the pair and releases exactly what it set", () => {
    const t = trigger();
    const release = setAriaControls(t, "ed-panel-1");
    expect(t.getAttribute("aria-controls")).toBe("ed-panel-1");
    release();
    expect(t.hasAttribute("aria-controls")).toBe(false);
  });

  it("does not strip a value a replacement surface has since written", () => {
    // The load-bearing property, and the one every hand-written copy risked:
    // a surface tearing down asynchronously must not remove the token its
    // replacement just claimed. In the table handles this stranded the row
    // handle's copy forever, pointing at an id no longer in the DOM.
    const t = trigger();
    const release = setAriaControls(t, "ed-tblbubble-1");
    t.setAttribute("aria-controls", "ed-tblbubble-2");
    release();
    expect(t.getAttribute("aria-controls")).toBe("ed-tblbubble-2");
  });

  it("is a no-op for a missing trigger or id, and safe to release twice", () => {
    expect(() => setAriaControls(null, "x")()).not.toThrow();
    expect(() => setAriaControls(undefined, undefined)()).not.toThrow();
    const t = trigger();
    const release = setAriaControls(t, null);
    expect(t.hasAttribute("aria-controls")).toBe(false);
    expect(() => release()).not.toThrow();
    const real = setAriaControls(t, "y");
    real();
    expect(() => real()).not.toThrow();
    expect(t.hasAttribute("aria-controls")).toBe(false);
  });

  it("survives a detached trigger instead of throwing", () => {
    const t = trigger();
    const release = setAriaControls(t, "z");
    // jsdom's getAttribute does not throw on a detached node, so assert the
    // contract that matters: the release is callable and the DOM is untouched.
    t.remove();
    expect(() => release()).not.toThrow();
  });
});

describe("clickTransientAnchor", () => {
  function anchor(): HTMLAnchorElement {
    return document.createElement("a");
  }

  it("attaches, clicks, and removes — in that order", () => {
    const a = anchor();
    let connectedAtClick = false;
    a.click = () => {
      connectedAtClick = a.isConnected;
    };
    const container = document.createElement("div");
    document.body.append(container);
    expect(clickTransientAnchor(a, container)).toBe(true);
    // Attached for the click (older WebKit ignores clicks on detached nodes)…
    expect(connectedAtClick).toBe(true);
    // …and gone afterwards.
    expect(container.querySelector("a")).toBe(null);
    container.remove();
  });

  it("REMOVES the anchor even when the click throws, and rethrows", () => {
    // The reason this seam exists. Both call sites had written the triple out
    // by hand and only one of them released in a `finally`, so a throwing
    // click stranded a live `target="_blank"` / `download` anchor in the
    // caller's container with nothing left to clean it up. The throw must
    // still propagate — the caller owns the error policy.
    const a = anchor();
    a.click = () => {
      throw new Error("CSP blocked the navigation");
    };
    const container = document.createElement("div");
    document.body.append(container);
    expect(() => clickTransientAnchor(a, container)).toThrow("CSP blocked");
    expect(container.querySelector("a")).toBe(null);
    container.remove();
  });

  it("falls back to the body for a null/undefined container", () => {
    // The documented default: both call sites pass the host's container only
    // when the page runs in a shadow root, so null must mean "use the body",
    // not "do nothing".
    document.body.replaceChildren();
    const a = anchor();
    let connectedAtClick = false;
    a.click = () => {
      connectedAtClick = a.isConnected;
    };
    expect(clickTransientAnchor(a, null)).toBe(true);
    expect(connectedAtClick).toBe(true);
    // Removed again — the fallback must not leave one behind either.
    expect(document.body.querySelector("a")).toBe(null);
  });

  it("reports false and neither mounts nor clicks when there is no body at all", () => {
    // Head-phase SSR/hydration can hand out a null body. There is then
    // nothing to mount to, and the callers treat that as a no-op.
    const a = anchor();
    let clicked = false;
    a.click = () => {
      clicked = true;
    };
    const body = document.body;
    Object.defineProperty(document, "body", { value: null, configurable: true });
    try {
      expect(clickTransientAnchor(a, undefined)).toBe(false);
      expect(clicked).toBe(false);
      expect(a.isConnected).toBe(false);
    } finally {
      Object.defineProperty(document, "body", { value: body, configurable: true });
    }
  });
});

describe("captureVisualViewport (through the helper, which owns the pairing)", () => {
  // The function is module-private now, so this cannot call it. What it CAN
  // assert is the property that cannot be reached by importing it: that the
  // helper attaches to the object it read, and detaches from THAT one. The
  // first case is the leak itself — swapping `window.visualViewport` for a new
  // object before the release, which is what a mobile engine does when the
  // on-screen keyboard opens, and which a re-read-at-teardown implementation
  // misses.
  function viewportStub() {
    const calls: string[] = [];
    const target = {
      addEventListener: (type: string) => calls.push(`add:${type}`),
      removeEventListener: (type: string) => calls.push(`remove:${type}`),
    };
    return { calls, target: target as unknown as VisualViewport };
  }

  it("attaches to the object it read, and releases from that same one", () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, "visualViewport");
    const first = viewportStub();
    const second = viewportStub();
    try {
      Object.defineProperty(window, "visualViewport", { value: first.target, configurable: true });
      const release = listenOnVisualViewport(() => {}, ["resize", "scroll"]);
      expect(first.calls).toEqual(["add:resize", "add:scroll"]);
      // The engine REPLACES the object. A teardown that re-reads
      // `window.visualViewport` would remove from `second`, which never had
      // the listeners, and `first` would keep both plus every handler.
      Object.defineProperty(window, "visualViewport", { value: second.target, configurable: true });
      release();
      expect(first.calls).toEqual(["add:resize", "add:scroll", "remove:resize", "remove:scroll"]);
      expect(second.calls).toEqual([]);
    } finally {
      if (descriptor) Object.defineProperty(window, "visualViewport", descriptor);
      else Reflect.deleteProperty(window, "visualViewport");
    }
  });

  it("is a no-op release when the engine has no visual viewport", () => {
    // The "no visual viewport" answer, which is a real answer and not a
    // failure: every engine outside the mobile set, and SSR. The release is
    // still a function, so a caller's cleanup does not have to know.
    const descriptor = Object.getOwnPropertyDescriptor(window, "visualViewport");
    try {
      Object.defineProperty(window, "visualViewport", { value: undefined, configurable: true });
      const release = listenOnVisualViewport(() => {});
      expect(() => release()).not.toThrow();
    } finally {
      if (descriptor) Object.defineProperty(window, "visualViewport", descriptor);
      else Reflect.deleteProperty(window, "visualViewport");
    }
  });

  it("is not exported, and the export list says so", () => {
    // The reason it is private lives on the function; the reason the test does
    // not import it is HERE. `surface.dom.test.ts` diffs `menu-dom.ts`'s value
    // exports against the barrel and carries this one name in its
    // deliberate-omission list, so an accidental re-export fails there too.
    const source = readSource(join(__dirname, "menu-dom.ts"));
    expect(source).toContain("function captureVisualViewport(");
    expect(source).not.toContain("export function captureVisualViewport");
  });

  it("is the only place a listener pair may read window.visualViewport", () => {
    // The discipline that makes the pair safe (capture once, remove from the
    // SAME object) is the reason the helper exists: a re-read at teardown
    // leaks every handler, because mobile engines REPLACE the object when the
    // keyboard opens or the URL bar collapses. The capture alone was not
    // enough — sites that hand-write the add and the remove as separate
    // statements reintroduce the leak — so `listenOnVisualViewport` owns both
    // and the fence below is the CAPTURE plus the only-callers rule.
    //
    // The capture is MODULE-PRIVATE, and this test reaches it through the
    // helper's own observable behaviour rather than by importing it.
    //
    // `placement.ts` is the one allowed reader: `getViewport()` takes a
    // FRESH reading on every call by design (a stale width would clamp a
    // surface against a viewport that no longer exists), and it attaches
    // no listener.
    const offenders: string[] = [];
    for (const { rel, source } of walkModule([".ts", ".svelte"], { includeServer: true })) {
      if (rel === "menu-dom.ts" || rel === "placement.ts") continue;
      // Strip block comments wholesale and line comments, so a comment that
      // NAMES the property (several do, explaining the capture) is not an
      // offence while a real read still is.
      // Blanked, not deleted: `.replace(…, '')` on the
      // block comments, which is correct for a boolean match and wrong for
      // the `rel`-only report it makes here — and it is the one spelling
      // `blankSourceComments` exists to end.
      const src = blankSourceComments(source);
      if (/window\.visualViewport/.test(src)) offenders.push(rel);
      // The pairing has to come from the helper too. A site that
      // re-introduces a bare `captureVisualViewport()` and then writes
      // its own add/remove has reintroduced the leak while reading the
      // capture seam — so both spellings are fenced, not one.
      if (/\bcaptureVisualViewport\s*\(/.test(src)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it('is the only spelling of "is this node still in the document"', () => {
    // `isDetached` is documented as "one home for the check". The defensive
    // half matters, not tidiness: `isDetached` tolerates a missing
    // `isConnected` (a test double, a partial host polyfill) and a bare
    // `!el.isConnected` does not, so the two forms are not the same predicate
    // with different spelling — on a double without the property the bare form
    // answers `true` and the guarded form answers `false`, which is a node
    // treated as detached that is attached.
    //
    // The exemptions, and each with the REASON it earns — a list nobody can
    // add to without answering for the new member:
    //
    //  - the HOME, DERIVED rather than named: the file that DEFINES
    //    `isDetached` is where the check lives, so the derivation follows the
    //    check wherever it moves, and a SECOND definition would be an
    //    ambiguity rather than a second home — which is asserted, not
    //    tolerated.
    //  - the POLARITY exception, whose reason is a CHECK rather than a
    //    comment: `panel-focus.ts` asks "is this CONNECTED" (a positive test,
    //    to decide that focus is parked somewhere real and must be left alone),
    //    where `isDetached` would be a double negative on a path that reads as
    //    a decision about the USER's focus. So the file must still be asking
    //    the POSITIVE question, and must not have started using the guarded
    //    form — an exemption that outlives its reason is a stale list entry,
    //    and this is what makes it fail instead of sitting there.
    const files = walkModule([".ts", ".svelte"], { includeServer: true });
    const homes = files
      .filter((f) => /export function isDetached\(/.test(f.source))
      .map((f) => f.rel);
    expect(homes, "exactly one file defines isDetached").toEqual(["menu-dom.ts"]);

    const POLARITY_EXEMPT: Record<string, (source: string) => boolean> = {
      "panel-focus.ts": (source) => {
        const code = blankSourceComments(source);
        return (
          // It asks the POSITIVE question somewhere …
          /\.isConnected\b/.test(code) &&
          // … never the NEGATED raw spelling, which is the one this fence
          // bans everywhere else …
          !/!\s*[\w$.]*\.isConnected\b/.test(code) &&
          // … and it uses the GUARDED form for its negative question, so
          // the exemption is about POLARITY rather than about a second
          // spelling of the same one.
          /\bisDetached\b/.test(code)
        );
      },
    };
    const exempt = new Set([...homes, ...Object.keys(POLARITY_EXEMPT)]);
    const offenders: string[] = [];
    for (const { rel, source } of files) {
      if (exempt.has(rel)) continue;
      blankSourceComments(source)
        .split("\n")
        .forEach((raw, i) => {
          // `isDetached`'s own definition reads the property, and several
          // comments explain WHY the guarded form exists — a comment that
          // names the property is not a read of it.
          if (!/\.isConnected\b/.test(raw)) return;
          if (/\bisDetached\b/.test(raw)) return;
          offenders.push(`${rel}:${i + 1}  ${raw.trim()}`);
        });
    }
    expect(offenders).toEqual([]);
    // Each exemption's REASON has to hold, or the exemption is stale and the
    // list has grown without one.
    for (const [rel, reason] of Object.entries(POLARITY_EXEMPT)) {
      const file = files.find((f) => f.rel === rel);
      expect(file, `${rel} is walked`).toBeTruthy();
      expect(reason(file!.source), `${rel} still earns its exemption`).toBe(true);
    }
  });

  it("is the only spelling of the focus chain, so the scroll policy is greppable", () => {
    // The module stated the `scrollIntoView: false` policy at length in
    // `panel-focus.ts` and then spelled `chain().focus()` out at every call
    // site, exactly one of which passed `false`. So the policy was not a rule —
    // it was a fact about one line, and no reader could tell which site was
    // the intentional scroll from the command the user had just asked for.
    //
    // `focusedChain(editor)` vs `focusedChain(editor, false)` makes it a visible
    // argument, and this fence is what stops the shorthand creeping back: a bare
    // `chain().focus()` re-adopts the implicit `scrollIntoView: true`, which is
    // the whole hazard. See docs/details/editor-focus.md § "The three focus
    // policies".
    //
    // Exempt: `menu-dom.ts` (the seam and the third policy it owns),
    // `panel-focus.ts` (its one `false` caller, and the file that argues the
    // policy), and `internals.ts` (the host barrel).
    const EXEMPT = new Set(["menu-dom.ts", "panel-focus.ts", "internals.ts"]);
    const offenders: string[] = [];
    for (const { rel, source } of walkModule([".ts", ".svelte"], { includeServer: true })) {
      {
        if (EXEMPT.has(rel)) continue;
        // The WHOLE blanked source, not one line at a time.
        //
        // The line-by-line form was this fence's own blind spot, and it was
        // the module's `aria-haspopup` defect exactly: the repo's prettier
        // (`printWidth: 100`) wraps a chain, so `editor\n.chain()\n.focus()`
        // never matched — while the comment beside the site counted "three"
        // occurrences its own extractor could not see. It reported zero
        // offenders with the module holding three.
        //
        // Note the PATTERN was never wrong: `\s` spans newlines, so
        // `/\.chain\(\)\s*\.\s*focus\(/` finds the wrapped form when handed the
        // whole file. Splitting the file into lines first is what removed it —
        // a scanner that matches each line is reading the formatting, not the
        // construct, and it was searching for a shape `pnpm format` never
        // emits.
        const code = blankSourceComments(source);
        const banned = /\.chain\(\)\s*\.\s*focus\(/g;
        for (const m of code.matchAll(banned)) {
          offenders.push(
            `${rel}:${code.slice(0, m.index).split("\n").length}  ${m[0].replace(/\s+/g, " ")}`,
          );
        }
      }
    }
    expect(offenders).toEqual([]);
    for (const rel of EXEMPT) {
      expect(existsSync(join(__dirname, rel))).toBe(true);
    }
  });
});

/**
 * The focus-policy seams, as named values rather than as spellings a fence has
 * to recognise. This block's second test exists because the fence above was
 * reporting zero offenders while three sites sat outside the seam — two of them
 * because prettier wrapped the chain and the fence read the file line by line,
 * and one because it was a third POLICY with no name to grep for. See
 * docs/details/editor-focus.md § "The three focus policies".
 */
describe("focusedChain", () => {
  it("reads the wrapped chain, which the line-based form could not", () => {
    // The instrument, on the exact formatting `pnpm format` produces. Two sites
    // in the module were written this way and neither was reported:
    // `link-url.ts`'s fresh-insert branch and `slash-command.svelte.ts`'s
    // `/table` command.
    //
    // **The pattern was never the defect — the LINE SPLIT was.** `\s` matches a
    // newline, so the original `/\.chain\(\)\s*\.\s*focus\(/` finds the wrapped
    // form perfectly well when handed the whole file. What defeated it was
    // `.split('\n').forEach(...)` above: inside a single line there is no
    // newline for `\s*` to span, so the fence was searching for a construct the
    // repo's own formatter never emits. That distinction is the point of the
    // test, so it is asserted as a difference between two APPLICATIONS of one
    // pattern rather than as a property of the pattern.
    const WRAPPED = /\.chain\(\)\s*\.\s*focus\(/;
    const wrapped = ["editor", "  .chain()", "  .focus()", "  .run()"].join("\n");
    // Whole file: found.
    expect(WRAPPED.test(wrapped)).toBe(true);
    // Line by line: missed — and the `\s*` cannot help it, because a line has
    // no newline in it.
    expect(wrapped.split("\n").some((line) => WRAPPED.test(line))).toBe(false);
    // The seam's own spelling is not an offence, or the fence bans its own fix.
    expect(WRAPPED.test("focusedChain(editor).run()")).toBe(false);
  });

  it("models the focus-not-stolen policy as a named seam, not an exemption", () => {
    // `upload.ts` used `editor.isFocused !== false ? chain.focus() : chain`
    // against a LOCAL chain — invisible to any fence that greps `focusedChain`,
    // so the module had a third focus policy and no seam for it. Exempting the
    // site would have left the fence honest and the module not, so the policy
    // is a name.
    const FOCUSED = "FOCUSED";
    const stub = (isFocused: boolean | undefined) =>
      ({
        isFocused,
        chain: () => ({ focus: () => FOCUSED }),
      }) as never;
    // A double with NO `isFocused` counts as FOCUSED, which is the documented
    // default and the side that preserves the previous behaviour: the strict
    // `=== true` reading would silently stop focusing in tests and in any host
    // whose editor reports it late.
    expect(focusedChainIfFocused(stub(undefined))).toBe(FOCUSED);
    expect(focusedChainIfFocused(stub(true))).toBe(FOCUSED);
    // Unfocused: the chain comes back untouched, so the insertion does not
    // yank the caret back into a document the user has left.
    expect(focusedChainIfFocused(stub(false))).not.toBe(FOCUSED);
  });
});

describe("listenOnVisualViewport", () => {
  function setViewport(vv: unknown) {
    Object.defineProperty(window, "visualViewport", { value: vv, configurable: true });
  }
  const restoreViewport = () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, "visualViewport");
    if (descriptor) Object.defineProperty(window, "visualViewport", descriptor);
    else Reflect.deleteProperty(window, "visualViewport");
  };
  /** A viewport plus a counting handler. Counting lives in the HANDLER, not
   * in a probe listener of the viewport's own: a probe is never removed, so it
   * would be counted too and the release assertion would be meaningless. */
  function countingViewport() {
    let calls = 0;
    const vv = new EventTarget();
    return {
      vv,
      handler: () => {
        calls++;
      },
      /** Dispatch and hand back the running count. */
      fire: (type: string) => {
        vv.dispatchEvent(new Event(type));
        return calls;
      },
    };
  }

  it("attaches the requested events and releases them from the captured object", () => {
    const v = countingViewport();
    setViewport(v.vv);
    try {
      const release = listenOnVisualViewport(v.handler, ["resize", "scroll"]);
      v.fire("resize");
      v.fire("scroll");
      expect(v.fire("resize")).toBe(3);
      release();
      // Nothing lands after the release.
      expect(v.fire("resize")).toBe(3);
      expect(v.fire("scroll")).toBe(3);
    } finally {
      restoreViewport();
    }
  });

  it("honours a per-surface event set", () => {
    // The event set is a real UX decision and stays the caller's; the
    // default is the two the module's surfaces want.
    const v = countingViewport();
    setViewport(v.vv);
    try {
      const release = listenOnVisualViewport(v.handler, ["resize"]);
      expect(v.fire("scroll")).toBe(0);
      expect(v.fire("resize")).toBe(1);
      release();
      expect(v.fire("resize")).toBe(1);
    } finally {
      restoreViewport();
    }
  });

  it("releases from the CAPTURED object, not whatever window holds later", () => {
    // The whole reason the helper exists. Swap the object mid-life the way a
    // mobile engine does when the keyboard opens; the release must still
    // hit the one the listener went on, so neither object is left holding a
    // handler after teardown. See docs/details/editor-focus.md §
    // "`listenOnVisualViewport(handler, events)`".
    const first = countingViewport();
    const second = countingViewport();
    setViewport(first.vv);
    try {
      const release = listenOnVisualViewport(first.handler, ["resize"]);
      setViewport(second.vv);
      release();
      // The released object is quiet and the fresh one was never
      // touched — no listener stranded on either.
      expect(first.fire("resize")).toBe(0);
      expect(second.fire("resize")).toBe(0);
    } finally {
      restoreViewport();
    }
  });

  it("is a no-op release when there is no visual viewport, and idempotent", () => {
    setViewport(undefined);
    try {
      const release = listenOnVisualViewport(() => {});
      expect(() => {
        release();
        release();
      }).not.toThrow();
    } finally {
      restoreViewport();
    }
  });

  it("releases exactly once even when the teardown path runs twice", () => {
    // The shapes that can double-tear-down: a component effect re-running,
    // and a menu closed by both its factory's onClose and its own teardown.
    // The assertion is that neither path throws and the handler is gone.
    const v = countingViewport();
    setViewport(v.vv);
    try {
      const release = listenOnVisualViewport(v.handler, ["resize", "scroll"]);
      expect(() => {
        release();
        release();
      }).not.toThrow();
      expect(v.fire("resize")).toBe(0);
      expect(v.fire("scroll")).toBe(0);
    } finally {
      restoreViewport();
    }
  });
});

describe("observeSize", () => {
  /** A ResizeObserver stand-in that records what was observed and can be fired
   * on demand. jsdom has no ResizeObserver, so the module's own
   * `typeof ResizeObserver === 'undefined'` guard makes this the environment
   * every jsdom test runs in — which is why the stub is installed explicitly
   * rather than relied on. */
  function stubObserver() {
    const observed: Element[] = [];
    let disconnects = 0;
    let deliver: (() => void) | null = null;
    class Stub {
      constructor(cb: () => void) {
        deliver = cb;
      }
      observe(el: Element) {
        observed.push(el);
      }
      unobserve() {}
      disconnect() {
        disconnects++;
      }
    }
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = Stub;
    return {
      observed,
      fire: () => deliver?.(),
      disconnects: () => disconnects,
      restore: () => {
        Reflect.deleteProperty(globalThis as unknown as object, "ResizeObserver");
      },
    };
  }

  it("returns a no-op release when ResizeObserver is absent, rather than throwing", () => {
    // The guard is the reason four call sites needed no guard of their own. An
    // old webview (or a host with a stub that does not expose the global) must
    // degrade to "no size watching", not to a thrown ReferenceError inside an
    // `$effect` — which Svelte reports as an unhandled error and which would
    // read as the editor failing to mount.
    Reflect.deleteProperty(globalThis as unknown as object, "ResizeObserver");
    expect(() => observeSize(document.createElement("div"), () => {})()).not.toThrow();
    // A null element is the same answer: the caller is not ready yet.
    expect(() => observeSize(null, () => {})()).not.toThrow();
  });

  it("observes exactly the element it was given, and releases once", () => {
    const stub = stubObserver();
    try {
      const el = document.createElement("div");
      // ONE target. There used to be a second `observe` argument so
      // `Editor.svelte` could watch the scroll container AND its first child for
      // the "content grew, box did not" case — but a `ResizeObserver` on a child
      // reports the child's own BOX, which is not that case, and the scroll-more
      // hint is fed by a `MutationObserver` now. The parameter outlived its only
      // caller and was deleted, so this asserts the single-target contract.
      const release = observeSize(el, () => {});
      expect(stub.observed).toEqual([el]);
      // Idempotent, because an `$effect` cleanup can run after the teardown
      // that already disconnected.
      release();
      release();
      expect(stub.disconnects()).toBe(1);
    } finally {
      stub.restore();
    }
  });

  it("hands the callback the observed element, so the identity check reads one value", () => {
    // The reason the callback takes the element rather than closing over a
    // variable: the observer and the binding that created it must agree about
    // which element they are watching, and an argument cannot drift from the
    // element the observer was constructed with.
    const stub = stubObserver();
    try {
      const el = document.createElement("div");
      let seen: Element | null = null;
      observeSize(el, (observed) => {
        seen = observed;
      });
      stub.fire();
      expect(seen).toBe(el);
    } finally {
      stub.restore();
    }
  });

  it("stops delivering after the release", () => {
    const stub = stubObserver();
    try {
      let calls = 0;
      const release = observeSize(document.createElement("div"), () => calls++);
      stub.fire();
      expect(calls).toBe(1);
      release();
      // The stub's `disconnect` is a counter, not a real detach — so this
      // asserts the RELEASE was called rather than that the browser stopped
      // delivering, which jsdom cannot model.
      expect(stub.disconnects()).toBe(1);
    } finally {
      stub.restore();
    }
  });
});

/**
 * Cross-realm nodes.
 *
 * `instanceof` compares against a specific realm's constructor, so a node owned
 * by another document — an `<iframe>`, or a second `window` — fails it while
 * being an entirely ordinary node. This module supports that topology:
 * `table-handles.ts` names a cross-realm table cell as a supported case, and the
 * whole `composedElementFromEvent` family exists to cross shadow boundaries, so
 * a realm is a supported KIND of boundary rather than a theoretical one.
 *
 * jsdom gives no second realm cheaply, so the foreign node is built the way a
 * cross-realm node behaves: the DOM SHAPE (the `nodeType` / `nodeName` numbers
 * and strings that cross the boundary intact) without the identity that
 * `instanceof` tests. That is precisely what the duck-type fallback reads.
 *
 * The three symptoms, each a silently-wrong answer rather than a throw: the
 * window-level pointer gate rejecting in-editor moves; the bubble focus latch
 * clearing on every focusout; and the composed-element walk finding nothing.
 */
describe("cross-realm DOM nodes", () => {
  /** A node shaped like a DOM node but belonging to no realm we can test against. */
  function foreignElement(nodeName = "A"): Element {
    return {
      nodeType: 1,
      nodeName,
      parentElement: null,
      closest: () => null,
      getAttribute: () => null,
    } as unknown as Element;
  }

  it("asElement accepts a foreign-realm element and rejects a non-element", () => {
    expect(asElement(foreignElement())).not.toBe(null);
    // nodeType 3 is TEXT_NODE — a Node but not an Element.
    expect(asElement({ nodeType: 3, nodeName: "#text" } as unknown)).toBe(null);
    // A plain object that merely looks element-ish is not a node at all.
    expect(asElement({ id: "x" })).toBe(null);
    expect(asElement(null)).toBe(null);
    expect(asElement(undefined)).toBe(null);
    expect(asElement("button")).toBe(null);
  });

  it("asNode accepts any foreign-realm node, element or not", () => {
    expect(asNode({ nodeType: 3, nodeName: "#text" } as unknown)).not.toBe(null);
    expect(asNode({ nodeType: 1, nodeName: "DIV" } as unknown)).not.toBe(null);
    expect(asNode({ nodeType: "nope", nodeName: "DIV" } as unknown)).toBe(null);
  });

  it("eventInsideContainer does not reject a foreign target the container holds", () => {
    // The regression: the guard read `target instanceof Node`, which is false
    // for a foreign node, so this returned FALSE for a move genuinely inside
    // the container — and a `window`-bound pointer gate that says "not inside"
    // stops tracking the editor entirely.
    const container = document.createElement("div");
    const foreign = foreignElement();
    document.body.append(container);
    container.contains = ((n: unknown) => n === foreign) as typeof container.contains;
    try {
      const e = new Event("pointermove");
      Object.defineProperty(e, "target", { value: foreign });
      expect(eventInsideContainer(container, e)).toBe(true);
    } finally {
      container.remove();
    }
  });

  it("composedElementFromEvent walks a path of foreign nodes", () => {
    // The other symptom: the walk tested `item instanceof Element` per entry,
    // so every entry was skipped and the walk returned null.
    const foreign = foreignElement("BUTTON");
    const e = new Event("keydown");
    Object.defineProperty(e, "composedPath", { value: () => [foreign] });
    expect(composedElementFromEvent(e)).toBe(foreign);
  });
});
