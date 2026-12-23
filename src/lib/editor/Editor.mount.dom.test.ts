/**
 */
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { mount, unmount, tick } from "svelte";
import Editor from "./Editor.svelte";
import type { EditorInstance } from "./mount-editor";
import type { Editor as TiptapEditor } from "@tiptap/core";
import { readSource } from "./testing/read-source";

// Editor.svelte's mount lifecycle: onMount attaches the doc listeners
// SYNCHRONOUSLY, then starts the async wireEditorInstance (the dynamic tiptap
// import); only when it resolves does the skeleton swap for the editor host.
// Unmounting mid-load must flip the cancelled flag so the late instance is
// torn down instead of leaking; unmounting after ready must detach listeners
// BEFORE destroying the editor. wireEditorInstance itself is pinned in
// mount-editor.dom.test.ts — here it is mocked with a deferred so the tests
// control exactly when the "chunk" finishes loading. doc-listeners is mocked
// to log attach/detach into the same event log, which is what makes the
// teardown ORDER observable.
//
// (Deliberately raw mount()/unmount() — no testing-library: the module's
// portability contract is tiptap + svelte only, and teardown-order tests want
// manual control, not query ergonomics. See docs/editor.md.)

const h = vi.hoisted(() => ({
  /** Event log: 'attach' | 'wire' | 'detach' | 'inst.teardown'. */
  calls: [] as string[],
  /** Deferred resolution handle for the mocked wireEditorInstance. */
  resolveWire: null as ((inst: EditorInstance | null) => void) | null,
  /** The deps Editor.svelte passed into wireEditorInstance. */
  capturedDeps: null as Record<string, unknown> | null,
}));

// The clipboard is mocked so no test in this file can reach the real clipboard
// API — `navigator.clipboard` is absent in jsdom, so the real helper would take
// its `execCommand` fallback and mount a transient textarea into the document.
vi.mock("./clipboard", () => ({
  copyText: vi.fn(() => Promise.resolve(true)),
}));

vi.mock("./doc-listeners", () => ({
  attachDocListeners: vi.fn(() => {
    h.calls.push("attach");
    return () => h.calls.push("detach");
  }),
}));

vi.mock("./mount-editor", () => ({
  wireEditorInstance: vi.fn((deps: Record<string, unknown>) => {
    h.calls.push("wire");
    h.capturedDeps = deps;
    return new Promise<EditorInstance | null>((resolve) => {
      h.resolveWire = resolve;
    });
  }),
}));

/** The instance the mocked wire hands back; teardown is observable. */
function makeInstance(): EditorInstance {
  const dom = document.createElement("div");
  dom.className = "tiptap";
  const editor = {
    isDestroyed: false,
    on: vi.fn(),
    view: { dom },
    chain: () => ({ focus: () => ({ run: vi.fn() }) }),
    can: () => ({ chain: () => ({ focus: () => ({ run: () => false }) }) }),
    isActive: () => false,
    getAttributes: () => ({}),
    isEmpty: true,
    getJSON: () => ({ type: "doc", content: [] }),
    getMarkdown: () => "",
  } as unknown as TiptapEditor;
  return {
    editor,
    teardown: vi.fn(() => h.calls.push("inst.teardown")),
  };
}

/** Resolve the pending wireEditorInstance deferred. */
function resolveWire(inst: EditorInstance | null) {
  const resolve = h.resolveWire;
  expect(resolve).not.toBeNull();
  h.resolveWire = null;
  resolve!(inst);
}

type Mounted = {
  unmount: () => Promise<void>;
  target: HTMLElement;
};

function mountEditor(props: Record<string, unknown> = {}): Promise<Mounted> {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const instance = mount(Editor, { target, props });
  // onMount effects flush on the microtask queue, not inside mount().
  return tick().then(() => ({
    unmount: async () => {
      await unmount(instance);
      target.remove();
    },
    target,
  }));
}

const skeleton = () => document.querySelector(".ed-skel");
const editorHost = () => document.querySelector<HTMLElement>(".tiptap-editor");

beforeEach(() => {
  document.body.replaceChildren();
  h.calls.length = 0;
  h.resolveWire = null;
  h.capturedDeps = null;
});

describe("Editor.svelte mount lifecycle", () => {
  it("renders skeleton + hidden host while loading, swaps them when the wire resolves", async () => {
    const m = await mountEditor();
    // While the "chunk" loads: skeleton visible, host hidden but bound.
    expect(skeleton()).not.toBeNull();
    expect(editorHost()).not.toBeNull();
    expect(editorHost()!.classList.contains("is-loading")).toBe(true);
    // The class must be one the MODULE styles: `class:hidden` is applied as a
    // class rather than the `hidden` attribute, so the UA `[hidden]{display:none}`
    // rule never applied and the host's Tailwind build was the only thing
    // styling it — the sole host-CSS dependency in a module whose contract is
    // "tiptap + svelte".
    expect(editorHost()!.hasAttribute("hidden")).toBe(false);
    // Listeners attached synchronously, before the wire even started.
    expect(h.calls).toEqual(["attach", "wire"]);

    resolveWire(makeInstance());
    await vi.waitFor(() => expect(skeleton()).toBeNull());
    expect(editorHost()!.classList.contains("is-loading")).toBe(false);
    await m.unmount();
  });

  it("readonly renders no toolbar, marks the wrap tiptap-view, and passes readonly down", async () => {
    const m = await mountEditor({ readonly: true });
    expect(document.querySelector(".tiptap-wrap")!.classList.contains("tiptap-view")).toBe(true);
    // No toolbar while loading (and none ever, in readonly).
    expect(h.capturedDeps!.readonly).toBe(true);
    resolveWire(makeInstance());
    await vi.waitFor(() => expect(skeleton()).toBeNull());
    // Readonly host is not hidden while loading (view mode has no height to mask).
    expect(document.querySelector(".ed-tbc")).toBeNull();
    await m.unmount();
  });

  it("drops the toolbar while a refused document holds the editor locked", async () => {
    const m = await mountEditor();
    const lock = h.capturedDeps!.onLockChange as (locked: boolean) => void;
    const toolbar = () => m.target.querySelector('[role="toolbar"]');
    resolveWire(makeInstance());
    await vi.waitFor(() => expect(toolbar()).not.toBeNull());
    lock(true);
    await vi.waitFor(() => expect(toolbar()).toBeNull());
    lock(false);
    await vi.waitFor(() => expect(toolbar()).not.toBeNull());
    await m.unmount();
  });

  it("unmount during the async load tears the late instance down instead of leaking it", async () => {
    const m = await mountEditor();
    const inst = makeInstance();
    await m.unmount(); // cancelled = true; detach runs
    expect(h.calls).toContain("detach");
    expect(h.calls).not.toContain("inst.teardown");
    // The chunk resolves after unmount: the .then guard tears it down.
    resolveWire(inst);
    await Promise.resolve();
    await Promise.resolve();
    expect(inst.teardown).toHaveBeenCalledTimes(1);
  });

  it("teardown after ready detaches listeners before destroying the editor", async () => {
    const m = await mountEditor();
    resolveWire(makeInstance());
    await vi.waitFor(() => expect(skeleton()).toBeNull());
    await m.unmount();
    // Order is the invariant: listeners off first, then the editor teardown.
    const detach = h.calls.indexOf("detach");
    const teardown = h.calls.indexOf("inst.teardown");
    expect(detach).toBeGreaterThan(-1);
    expect(teardown).toBeGreaterThan(detach);
  });

  it("wire resolving null surfaces the in-place load failure (retry, no reload), no crash", async () => {
    const m = await mountEditor();
    resolveWire(null);
    await vi.waitFor(() => expect(document.querySelector(".ed-loadfail")).not.toBeNull());
    // ready stays false: host stays hidden, skeleton swaps for the failure.
    expect(skeleton()).toBeNull();
    expect(editorHost()!.classList.contains("is-loading")).toBe(true);
    // Retry re-wires in place instead of reloading the page.
    const wireCalls = h.calls.filter((c) => c === "wire").length;
    (document.querySelector(".ed-loadfail button") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(h.calls.filter((c) => c === "wire").length).toBe(wireCalls + 1));
    // Retry clears the failure back to the loading skeleton.
    expect(document.querySelector(".ed-loadfail")).toBeNull();
    expect(skeleton()).not.toBeNull();
    resolveWire(makeInstance());
    await vi.waitFor(() => expect(skeleton()).toBeNull());
    await m.unmount();
    // No instance teardown ran for the null resolutions.
    expect(h.calls.filter((c) => c === "inst.teardown")).toHaveLength(1);
  });

  it("absent onUpdate still wires a live getter that reads undefined (skips serialization)", async () => {
    const m = await mountEditor();
    const getOnUpdate = h.capturedDeps!.getOnUpdate as () => unknown;
    expect(typeof getOnUpdate).toBe("function");
    expect(getOnUpdate()).toBeUndefined();
    resolveWire(makeInstance());
    await vi.waitFor(() => expect(skeleton()).toBeNull());
    await m.unmount();
  });

  it("passes an absent content-error handler as undefined for console fallback", async () => {
    const m = await mountEditor();
    const getOnContentError = h.capturedDeps!.getOnContentError as () => unknown;
    expect(getOnContentError()).toBeUndefined();
    resolveWire(makeInstance());
    await vi.waitFor(() => expect(document.querySelector(".ed-skel")).toBeNull());
    await m.unmount();
  });

  it("present onUpdate is wired through the live getter", async () => {
    const onUpdate = vi.fn();
    const m = await mountEditor({ onUpdate });
    const getOnUpdate = h.capturedDeps!.getOnUpdate as () => unknown;
    expect(typeof getOnUpdate).toBe("function");
    expect(typeof getOnUpdate()).toBe("function");
    resolveWire(makeInstance());
    await vi.waitFor(() => expect(skeleton()).toBeNull());
    await m.unmount();
  });
});

describe("Editor.svelte mount soundness after the focus reclaim was rewired", () => {
  it("still renders the wrap and the document host", async () => {
    // Deliberately NOT a test of the reclaim itself. `createFocusReclaim`'s `focus` is only
    // reachable from the upload row's three handlers, and reaching it would mean
    // asserting on `focusEditor` directly — which passes whether or not the
    // COMPONENT calls it.
    //
    // The instrument that does is the source fence in `surface.dom.test.ts` ("the
    // focus reclaim goes through focusEditor, not a raw DOM focus"). This case
    // is the behavioural half: the mount itself must still be sound.
    const m = await mountEditor({ readonly: false });
    resolveWire(makeInstance());
    await vi.waitFor(() => expect(skeleton()).toBeNull());
    try {
      expect(document.querySelector(".tiptap-wrap")).not.toBeNull();
      expect(document.querySelector(".tiptap-editor")).not.toBeNull();
    } finally {
      await m.unmount();
    }
  });
});

describe("the size cap: refused, not emitted, when the property cannot use it", () => {
  // `max-height` is non-negative, and a bad cap is worse than a dropped
  // declaration: the same value feeds the template's `min(var(--ed-doc-min-h), …)`
  // floor, so `-12` removed the cap AND collapsed the document's minimum height.
  // Measured in Chrome rather than assumed: `max-height: -12px` computes to
  // `none`, and `min-height: min(400px, -12px)` computes to `0px`.
  //
  // `resolveContentCap` makes that decision and `placement.dom.test.ts` pins it. This
  // is the COMPONENT half: the refusal has to reach the DOM as "no inline cap" (the
  // stylesheet's clamp stays in force) rather than as `max-height: none`, which is
  // the `null` arm — UNCAPPED. The old code got both halves wrong at once: a
  // non-finite number became that `null`, and the DEV guard bailed on `null` first,
  // so `NaN` silently removed the cap with nothing in the console.
  // `console.error`, because the refusal reports through `reportDegradation`
  // (the module's one logging seam) rather than a bare `console.warn`.
  let warn: MockInstance<typeof console.error>;

  beforeEach(() => {
    warn = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  /** Only this prop's warning counts — a mount may log for other reasons. */
  const capWarnings = () =>
    warn.mock.calls.filter((c) => String(c[0]).includes("contentMaxHeight"));

  it.each([
    ["NaN", NaN],
    ["a negative number", -12],
    ["a bare negative length", "-12px"],
    ["a bare unitless number", "12"],
    // The shape check's own rejects reach the same floor: emitting one left
    // `max-height` dropped AND `min-height: min(var(--ed-doc-min-h), 60 vh)`
    // invalid at computed-value time.
    ["an unparseable string", "60 vh"],
  ])("refuses %s and says so", async (_label, cap) => {
    const m = await mountEditor({ contentMaxHeight: cap });
    try {
      const host = editorHost()!;
      expect(host.style.maxHeight).toBe("");
      expect(host.style.getPropertyValue("--ed-editor-min-height")).toBe("");
      expect(capWarnings()).toHaveLength(1);
    } finally {
      await m.unmount();
    }
  });

  it("emits a usable cap, and stays quiet about it", async () => {
    const m = await mountEditor({ contentMaxHeight: 480 });
    try {
      const host = editorHost()!;
      expect(host.style.maxHeight).toBe("480px");
      expect(host.style.getPropertyValue("--ed-editor-min-height")).toBe(
        "min(var(--ed-doc-min-h), 480px)",
      );
      expect(capWarnings()).toEqual([]);
    } finally {
      await m.unmount();
    }
  });
});

describe('the "more below" hint follows CONTENT, not just the box', () => {
  // The scroller is pinned at its `max-height` once the document overflows, so
  // neither the container's box nor any single child resizes when content is
  // added below the fold. The hint's inputs therefore have to include the
  // document's own mutations; jsdom reports every dimension as 0, so the
  // geometry is stubbed and the MUTATION is what this case drives.
  function stubGeometry(el: HTMLElement, scrollHeight: number, clientHeight: number) {
    Object.defineProperty(el, "scrollHeight", { value: scrollHeight, configurable: true });
    Object.defineProperty(el, "clientHeight", { value: clientHeight, configurable: true });
    Object.defineProperty(el, "scrollTop", { value: 0, writable: true, configurable: true });
  }

  it("shows when content grows while the scroller is already clipped", async () => {
    const m = await mountEditor();
    resolveWire(makeInstance());
    await vi.waitFor(() => expect(skeleton()).toBeNull());
    const host = editorHost()!;
    stubGeometry(host, 1000, 300);
    expect(document.querySelector(".ed-scrollmore")).toBeNull();
    // A block appended at the END: the first child is untouched and the box is
    // fixed, which is exactly the case a per-child size observer cannot see.
    host.appendChild(document.createElement("p"));
    await vi.waitFor(() => expect(document.querySelector(".ed-scrollmore")).not.toBeNull());
    // …and scrolling to the end retires it.
    (host as HTMLElement & { scrollTop: number }).scrollTop = 700;
    host.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(document.querySelector(".ed-scrollmore")).toBeNull());
    // A lazily decoded image changes `scrollHeight` with no mutation and no
    // transaction, so its `load` is a re-measure edge of its own.
    stubGeometry(host, 1400, 300);
    host.dispatchEvent(new Event("load"));
    await vi.waitFor(() => expect(document.querySelector(".ed-scrollmore")).not.toBeNull());
    await m.unmount();
  });
});

describe("the four mount-only props are read the SAME way", () => {
  // The inconsistency: `initialValue` and `readonly` were passed to
  // `wireEditorInstance` as their `untrack`ed mount snapshots, while `ariaLabel`
  // and `ariaLabelledby` were passed as the LIVE props — even though all four
  // are documented mount-only and each has a DEV warning saying a later change is
  // a no-op.
  //
  // A SHAPE fence, and necessarily so: the props are read inside `onMount`, and
  // this file's harness cannot change a prop after mount and observe the
  // attributes tiptap built from them.
  const src = readSource(resolve(import.meta.dirname, "Editor.svelte"));
  const wiring = src.slice(
    src.indexOf("wireEditorInstance({"),
    src.indexOf("}).then(", src.indexOf("wireEditorInstance({")),
  );

  it("passes every mount-only prop as its snapshot, never as the prop", () => {
    for (const [prop, snapshot] of [
      ["initialValue", "mountInitialValue"],
      ["readonly", "mountReadonly"],
      ["ariaLabel", "mountAriaLabel"],
      ["ariaLabelledby", "mountAriaLabelledby"],
    ] as const) {
      expect(wiring, prop).toContain(`${prop}: ${snapshot}`);
      // The bare prop would satisfy the check above on its own, so the negative
      // is what makes it load-bearing: `readonly: mountReadonly` must not also
      // permit `readonly,`.
      expect(wiring, prop).not.toMatch(new RegExp(`${prop},|${prop}: ${prop}\\b`));
    }
  });

  it("maps the snapshots back to undefined, which is what buildEditorOptions reads", () => {
    // The snapshots are `?? null` so "passed as an empty string" and "not passed"
    // stay distinguishable, and `buildEditorOptions`' own `||` test reads that as
    // a falsy value. `undefined` is the prop type's own absent spelling, so the
    // two must not meet as `null` and rely on the optional param accepting it.
    expect(wiring).toContain("ariaLabel: mountAriaLabel ?? undefined");
    expect(wiring).toContain("ariaLabelledby: mountAriaLabelledby ?? undefined");
  });
});
