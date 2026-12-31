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
  composedActiveElement,
  elementFromPointFor,
  eventInsideContainer,
  composedElementFromEvent,
  asElement,
  asNode,
  canHitTestFromPoint,
  isDetached,
  observeSize,
  scrollMovesContainer,
  setAriaControls,
} from "./dom";
import {
  editorMount,
  clickTransientAnchor,
  mountFromElement,
  resolveBubbleTarget,
} from "./editor-dom";
import {
  deleteImageAtElement,
  focusedChainIfFocused,
  selectElement,
  selectImageElement,
} from "./selection-commands";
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
    // A dead anchor may throw something other than `RangeError`, which takes the same path.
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
    // With no container and no `elementFromPoint`, the answer is `null`, not a throw.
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
    // The availability check and the lookup resolve the same root: a host may polyfill
    // `ShadowRoot.prototype.elementFromPoint` alone.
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
    // In a shadow root `document.activeElement` is the HOST, so every `contains(activeElement)`
    // test would be false. See docs/details/editor-dom-seams.md § "`composedActiveElement`".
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
   * Reports what a WINDOW listener sees, during dispatch: `target` is retargeted and
   * `composedPath()` exists only then.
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
    // No `composedPath()` allocation for every pointermove on the page.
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
    // At a window listener `e.target` is the shadow host, which the container does not contain. See
    // docs/details/editor-dom-seams.md § "`eventInsideContainer`".
    const { host, container, link } = shadowEditor();
    const seen = atWindow(link, container);
    expect(seen.target).toBe(host);
    expect(container.contains(seen.target!)).toBe(false);
    expect(seen.inside).toBe(true);
    host.remove();
  });

  it("still rejects a move that genuinely left the container", () => {
    // The composed read must not accept everything: a sibling in the same shadow root is outside.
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
    // Not "any scroll": the palette and the toolbar scroll all the time while the table stands
    // still.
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
    // A tap on a linked image opens the LINK bubble, as a click does: the link is what the press
    // activates.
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
    // A surface tearing down late must not remove the token its replacement has claimed.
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
    // A throwing click must still remove the temporary anchor, and the error still propagates to
    // the caller.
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
    // A null container means "use the body".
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

describe("window.visualViewport", () => {
  it("is listened to in one place", () => {
    // Mobile engines replace the `visualViewport` object, so a second listener site could remove
    // from the wrong one. `placement.ts` may read it: a fresh reading per call, and no listener.
    const offenders: string[] = [];
    for (const { rel, source } of walkModule([".ts", ".svelte"], { includeServer: true })) {
      if (rel === "state/follow-anchor.ts" || rel === "placement.ts") continue;
      // Comments are blanked, so that naming the property is not a read.
      const src = blankSourceComments(source);
      if (/window\.visualViewport/.test(src)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it('is the only spelling of "is this node still in the document"', () => {
    // `isDetached` is the one home of the check: it tolerates a missing `isConnected`, which
    // `!el.isConnected` does not. Its home is derived, so the check can move but cannot be defined
    // twice.
    //
    // `panel-focus.ts` is exempt because it asks the positive question; the test fails if that
    // stops being true.
    const files = walkModule([".ts", ".svelte"], { includeServer: true });
    const homes = files
      .filter((f) => /export function isDetached\(/.test(f.source))
      .map((f) => f.rel);
    expect(homes, "exactly one file defines isDetached").toEqual(["dom.ts"]);

    const POLARITY_EXEMPT: Record<string, (source: string) => boolean> = {
      "panel-focus.ts": (source) => {
        const code = blankSourceComments(source);
        return (
          // It asks the POSITIVE question somewhere …
          /\.isConnected\b/.test(code) &&
          // … never the NEGATED raw spelling, which is the one this fence
          // bans everywhere else …
          !/!\s*[\w$.]*\.isConnected\b/.test(code) &&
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
          // Its definition and the comments about it are not reads.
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
    // `focusedChain(editor, false)` makes the scroll policy visible, and a bare `chain().focus()`
    // would bring back the implicit `scrollIntoView: true`. Exempt: `selection-commands.ts` and
    // `panel-focus.ts`. See docs/details/editor-focus.md § "The three focus policies".
    const EXEMPT = new Set(["selection-commands.ts", "panel-focus.ts"]);
    const offenders: string[] = [];
    for (const { rel, source } of walkModule([".ts", ".svelte"], { includeServer: true })) {
      {
        if (EXEMPT.has(rel)) continue;
        // The whole blanked source, not line by line: the formatter wraps
        // `editor\n.chain()\n.focus()`.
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
 * The focus-policy seams as named functions. See docs/details/editor-focus.md § "The three focus
 * policies".
 */
describe("focusedChain", () => {
  it("reads the wrapped chain, which the line-based form could not", () => {
    // The same pattern applied to the whole file finds a wrapped chain, and line by line misses it.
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
    // The third policy, focus only if already focused, has its own name.
    const FOCUSED = "FOCUSED";
    const stub = (isFocused: boolean | undefined) =>
      ({
        isFocused,
        chain: () => ({ focus: () => FOCUSED }),
      }) as never;
    // A double without `isFocused` counts as focused.
    expect(focusedChainIfFocused(stub(undefined))).toBe(FOCUSED);
    expect(focusedChainIfFocused(stub(true))).toBe(FOCUSED);
    // Unfocused: the chain comes back untouched, so the insertion does not
    // yank the caret back into a document the user has left.
    expect(focusedChainIfFocused(stub(false))).not.toBe(FOCUSED);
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
    // Without `ResizeObserver` the helper does nothing, so the callers need no guard and an
    // `$effect` cannot throw.
    Reflect.deleteProperty(globalThis as unknown as object, "ResizeObserver");
    expect(() => observeSize(document.createElement("div"), () => {})()).not.toThrow();
    // A null element is the same answer: the caller is not ready yet.
    expect(() => observeSize(null, () => {})()).not.toThrow();
  });

  it("observes exactly the element it was given, and releases once", () => {
    const stub = stubObserver();
    try {
      const el = document.createElement("div");
      // One target; content growth is watched by a `MutationObserver` elsewhere.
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
    // The callback gets the element, so it cannot drift from the one observed.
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
      // jsdom cannot model delivery, so this asserts that the release was called.
      expect(stub.disconnects()).toBe(1);
    } finally {
      stub.restore();
    }
  });
});

/**
 * Cross-realm nodes (an `<iframe>`) fail `instanceof` although they are ordinary nodes, so the
 * helpers duck-type on `nodeType` and `nodeName`. The foreign node is faked that way.
 *
 * Getting it wrong is silent: a pointer gate rejects in-editor moves, the focus latch clears, and
 * the composed-element walk finds nothing.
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
    // A foreign node inside the container counts as inside.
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
    // The walk must not skip foreign entries.
    const foreign = foreignElement("BUTTON");
    const e = new Event("keydown");
    Object.defineProperty(e, "composedPath", { value: () => [foreign] });
    expect(composedElementFromEvent(e)).toBe(foreign);
  });
});
