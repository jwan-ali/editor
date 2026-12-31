/**
 */
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { mount, unmount, tick } from "svelte";
import Editor from "./Editor.svelte";
import type { EditorInstance } from "./mount-editor";
import type { Editor as TiptapEditor } from "@tiptap/core";
import { readSource } from "./testing/read-source";

// Editor.svelte's mount lifecycle: onMount attaches the doc listeners SYNCHRONOUSLY, then starts
// the async wireEditorInstance. Unmounting mid-load must tear the late instance down, and
// unmounting after ready must detach the listeners BEFORE destroying the editor.
//
// wireEditorInstance is mocked with a deferred, so the tests control when the "chunk" finishes
// loading; doc-listeners is mocked to log into the same event log, which makes the teardown order
// observable.

const h = vi.hoisted(() => ({
  /** Event log: 'attach' | 'wire' | 'detach' | 'inst.teardown'. */
  calls: [] as string[],
  /** Deferred resolution handle for the mocked wireEditorInstance. */
  resolveWire: null as ((inst: EditorInstance | null) => void) | null,
  /** The deps Editor.svelte passed into wireEditorInstance. */
  capturedDeps: null as Record<string, unknown> | null,
}));

// Mocked so that no test here reaches the real clipboard API or its `execCommand` fallback.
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
    can: () => ({ undo: () => false, redo: () => false }),
    // What the toolbar reads once the editor is there: without it the mount itself fails.
    state: { selection: { from: 0, to: 0, empty: true }, doc: { nodesBetween: () => {} } },
    isActive: () => false,
    getAttributes: () => ({}),
    isEmpty: true,
    getJSON: () => ({ type: "doc", content: [] }),
    getMarkdown: () => "",
  } as unknown as TiptapEditor;
  return {
    editor,
    handle: { getValue: () => "" } as EditorInstance["handle"],
    sync: vi.fn(),
    flush: vi.fn(),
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
    // The class must be one the MODULE styles: `class:hidden` is a class and not the `hidden`
    // attribute, so without a rule here only the host's CSS would hide it.
    expect(editorHost()!.hasAttribute("hidden")).toBe(false);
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
    expect((h.capturedDeps!.getReadonly as () => boolean)()).toBe(true);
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
    expect(document.querySelector(".ed-loadfail")).toBeNull();
    expect(skeleton()).not.toBeNull();
    resolveWire(makeInstance());
    await vi.waitFor(() => expect(skeleton()).toBeNull());
    await m.unmount();
    // No instance teardown ran for the null resolutions.
    expect(h.calls.filter((c) => c === "inst.teardown")).toHaveLength(1);
  });

  it("an absent onchange still wires a live getter, which reads undefined", async () => {
    const m = await mountEditor();
    const getOnChange = h.capturedDeps!.getOnChange as () => unknown;
    expect(typeof getOnChange).toBe("function");
    expect(getOnChange()).toBeUndefined();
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

  it("mounts a null initialValue as an empty document, without a mount-only warning", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const m = await mountEditor({ initialValue: null });
      expect(h.capturedDeps!.initialValue).toBe("");
      expect(error).not.toHaveBeenCalled();
      await m.unmount();
    } finally {
      error.mockRestore();
    }
  });

  it("a present onchange is wired through the live getter", async () => {
    const onchange = vi.fn();
    const m = await mountEditor({ onchange });
    const getOnChange = h.capturedDeps!.getOnChange as () => unknown;
    expect(typeof getOnChange()).toBe("function");
    resolveWire(makeInstance());
    await vi.waitFor(() => expect(skeleton()).toBeNull());
    await m.unmount();
  });
});

describe("Retry after a failed load", () => {
  /** Fails the first load, presses Retry, runs `meanwhile`, and lands the second one. */
  async function retry(meanwhile: () => void = () => {}) {
    const m = await mountEditor();
    resolveWire(null);
    const button = await vi.waitFor(() => {
      const found = m.target.querySelector<HTMLButtonElement>(".ed-loadfail button");
      expect(found).not.toBeNull();
      return found!;
    });
    button.focus();
    button.click();
    await vi.waitFor(() => expect(skeleton()).not.toBeNull());
    meanwhile();
    const instance = makeInstance();
    const focus = vi.fn();
    instance.handle.focus = focus;
    resolveWire(instance);
    await vi.waitFor(() => expect(skeleton()).toBeNull());
    expect(m.target.querySelector(".ed-loadfail"), "the second load works").toBeNull();
    await m.unmount();
    return focus;
  }

  it("puts the focus into the text, since the pressed button is gone", async () => {
    expect(await retry()).toHaveBeenCalledTimes(1);
  });

  it("leaves the focus alone when the user has moved on", async () => {
    const elsewhere = document.createElement("input");
    document.body.append(elsewhere);
    expect(await retry(() => elsewhere.focus())).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(elsewhere);
  });
});

describe("the size cap: refused, not emitted, when the property cannot use it", () => {
  // A bad cap is worse than a dropped declaration: the same value feeds the template's
  // `min(var(--ed-doc-min-h), …)` floor, so `-12` would remove the cap AND collapse the document's
  // minimum height. `placement.dom.test.ts` pins `resolveContentCap`; this is the COMPONENT half.
  // The refusal has to reach the DOM as "no inline cap", not as `max-height: none`, which is the
  // uncapped `null` arm, and it is reported through `reportDegradation`.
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
    // The shape check's own rejects reach the same floor.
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
