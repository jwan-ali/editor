import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ALIGN_OPTIONS,
  ariaShortcut,
  BLOCK_TYPES,
  createToolbarState,
  isPlatformReady,
  kbShortcut,
  markPlatformKnown,
  resetPlatformMemo,
} from "./toolbar.svelte";

function mockEditor(overrides: Record<string, unknown> = {}) {
  // `state.selection` + `state.doc.nodesBetween` back the align probe
  // (`activeAligns`), which reads the selection's `textAlign` attributes
  // directly instead of calling `isActive` four times. The empty selection
  // over an empty doc is the neutral answer — `left` — which is what the
  // `isActive: () => false` mock already implied for every probe.
  const emptyDoc = {
    nodesBetween: () => {},
  };
  const defaultState = {
    isActive: vi.fn(() => false),
    getAttributes: vi.fn((name: string) =>
      name === "textStyle" ? { color: null } : { color: null },
    ),
    state: {
      doc: emptyDoc,
      selection: { from: 0, to: 0, empty: true },
    },
    // readToolbar probes undo/redo directly on can() (no focus chain).
    can: vi.fn(() => ({
      undo: () => true,
      redo: () => true,
      chain: () => ({
        focus: () => ({ undo: () => ({ run: () => true }), redo: () => ({ run: () => true }) }),
      }),
    })),
    ...overrides,
  };
  return defaultState as unknown as import("@tiptap/core").Editor;
}

beforeEach(() => {
  resetPlatformMemo();
});

describe("toolbar state", () => {
  it("BLOCK_TYPES has 5 entries with unique keys", () => {
    const keys = BLOCK_TYPES.map((b) => b.key);
    expect(keys).toEqual(["paragraph", "heading1", "heading2", "heading3", "heading4"]);
    expect(new Set(keys).size).toBe(5);
  });

  it("ALIGN_OPTIONS has 4 entries", () => {
    expect(ALIGN_OPTIONS.map((a) => a.key)).toEqual(["left", "center", "right", "justify"]);
  });

  it("BLOCK_TYPES carries no shortcut keys", () => {
    // No `keys` => `MenuPanel` renders neither a `<kbd>` chip nor an
    // `aria-keyshortcuts`, which is correct: the keymap binds no Alt+0..4.
    // Declaring them here makes every one announce a binding
    // that does nothing.
    for (const b of BLOCK_TYPES) {
      expect("keys" in b).toBe(false);
      expect("shortcut" in b).toBe(false);
    }
  });

  it("ariaShortcut emits valid aria-keyshortcuts values", () => {
    // Platform-dependent modifier (Meta on Apple, Control elsewhere —
    // jsdom reports a Mac platform, so accept either branch).
    expect(ariaShortcut(["Z"])).toMatch(/^(Meta|Control)\+z$/);
    expect(ariaShortcut(["Shift", "Z"])).toMatch(/^(Meta|Control)\+Shift\+z$/);
    expect(ariaShortcut(["Alt", "0"])).toMatch(/^(Meta|Control)\+Alt\+0$/);
  });

  it("keeps SSR and first client render platform-neutral until mount", () => {
    expect(kbShortcut(["B"])).toBe("Ctrl+B");
    expect(ariaShortcut(["B"])).toBe("Control+b");
    const platform = Object.getOwnPropertyDescriptor(Navigator.prototype, "platform");
    Object.defineProperty(Navigator.prototype, "platform", {
      value: "MacIntel",
      configurable: true,
    });
    try {
      markPlatformKnown();
      expect(kbShortcut(["B"])).toBe("⌘B");
      expect(ariaShortcut(["B"])).toBe("Meta+b");
    } finally {
      if (platform) Object.defineProperty(Navigator.prototype, "platform", platform);
      else delete (Navigator.prototype as unknown as Record<string, unknown>).platform;
    }
  });

  it("refreshToolbar maps isActive and getAttributes", () => {
    const editor = mockEditor({
      isActive: vi.fn((name: unknown) => name === "bold"),
      getAttributes: vi.fn((name: string) =>
        name === "textStyle"
          ? { color: "#ef4444" }
          : name === "highlight"
            ? { color: "#fecaca" }
            : {},
      ),
      can: vi.fn(() => ({
        undo: () => true,
        redo: () => false,
        chain: () => ({
          focus: () => ({ undo: () => ({ run: () => true }), redo: () => ({ run: () => false }) }),
        }),
      })),
    });
    const tb = createToolbarState(() => editor);
    tb.refreshToolbar();
    expect(tb.tb.bold).toBe(true);
    expect(tb.tb.italic).toBe(false);
    expect(tb.tb.color).toBe("#ef4444");
    expect(tb.tb.highlight).toBe("#fecaca");
    expect(tb.tb.undo).toBe(true);
    expect(tb.tb.redo).toBe(false);
  });

  it("does not replace the snapshot when every answer is unchanged", () => {
    // THE MUTATION THIS GUARDS: assigning the literal unconditionally. `tb` is
    // `$state.raw`, so a new object invalidates all seventeen template readers
    // even when the values are identical — and `readToolbar` runs on every
    // coalesced transaction, including ones that cannot move the toolbar
    // (metadata dispatches, selection moves, the find bar's scroll frame).
    const editor = mockEditor();
    const tb = createToolbarState(() => editor);
    tb.refreshToolbar();
    const first = tb.tb;
    tb.refreshToolbar();
    expect(tb.tb, "an identical answer must not invalidate readers").toBe(first);
    tb.destroy();
  });

  it("replaces the snapshot when an answer changes, so readers invalidate", () => {
    // The other half: a guard that swallowed real changes would be a stale
    // toolbar, which is worse than the invalidations it saves.
    let bold = false;
    const editor = mockEditor({
      isActive: vi.fn((name: unknown) => (name === "bold" ? bold : false)),
    });
    const tb = createToolbarState(() => editor);
    tb.refreshToolbar();
    const first = tb.tb;
    expect(first.bold).toBe(false);
    bold = true;
    tb.refreshToolbar();
    expect(tb.tb).not.toBe(first);
    expect(tb.tb.bold).toBe(true);
    tb.destroy();
  });

  it("refreshToolbar resolves blockType from heading levels", () => {
    const editor = mockEditor({
      isActive: vi.fn((name: unknown, opts?: unknown) => {
        if (typeof name === "string" && name === "heading")
          return (opts as { level: number })?.level === 2;
        return false;
      }),
    });
    const tb = createToolbarState(() => editor);
    tb.refreshToolbar();
    expect(tb.tb.blockType).toBe("heading2");
    expect(tb.currentBlock.key).toBe("heading2");
  });

  it("refreshToolbar falls back to paragraph when no heading active", () => {
    const editor = mockEditor();
    const tb = createToolbarState(() => editor);
    tb.refreshToolbar();
    expect(tb.tb.blockType).toBe("paragraph");
  });

  it("refreshToolbar resolves align", () => {
    // The align comes from one walk of the selection's node attributes
    // (see `activeAligns`), not from `isActive({ textAlign })` — so
    // the double is driven through `nodesBetween`. The behaviour matrix
    // and the tiptap equivalence live in `toolbar.align.dom.test.ts`, which
    // needs a real editor to be meaningful.
    const editor = mockEditor({
      state: {
        doc: {
          nodesBetween: (_from: number, _to: number, visit: (n: unknown, pos: number) => void) =>
            // `isBlock: true` because the probe reproduces tiptap's own
            // `if (!type && !node.isBlock) return` guard, and every real
            // node has the flag. A double without it is thinner than the
            // real thing, and reads as "this node is not a block".
            visit({ isText: false, isBlock: true, nodeSize: 4, attrs: { textAlign: "center" } }, 0),
        },
        selection: { from: 0, to: 4, empty: false },
      },
    });
    const tb = createToolbarState(() => editor);
    tb.refreshToolbar();
    expect(tb.tb.align).toBe("center");
    expect(tb.currentAlign.key).toBe("center");
  });

  it("refreshToolbar falls back to left when nothing is aligned", () => {
    // `textAlign` absent on every node in range — the common case, and the
    // one the `isActive: () => false` default already described.
    const tb = createToolbarState(() => mockEditor());
    tb.refreshToolbar();
    expect(tb.tb.align).toBe("left");
  });

  it("refreshToolbar is no-op without editor", () => {
    const tb = createToolbarState(() => null);
    expect(() => tb.refreshToolbar()).not.toThrow();
  });

  it("refreshToolbar is no-op on a destroyed editor", () => {
    const editor = mockEditor({ isDestroyed: true, isActive: vi.fn() });
    const tb = createToolbarState(() => editor);
    expect(() => tb.refreshToolbar()).not.toThrow();
    expect(editor.isActive).not.toHaveBeenCalled();
  });

  it("blockTypeItems and alignItems expose same arrays", () => {
    const tb = createToolbarState(() => null);
    expect(tb.blockTypeItems).toBe(BLOCK_TYPES);
    expect(tb.alignItems).toBe(ALIGN_OPTIONS);
  });

  it("refreshToolbarDeferred coalesces to one frame and drops on destroy", () => {
    // This is the rewiring seam for a host that wires its own `transaction`
    // handler instead of going through mount-editor: a burst of events must
    // collapse into ONE read, and destroy must cancel what is pending.
    const isActive = vi.fn(() => true);
    const editor = mockEditor({ isActive });
    const tb = createToolbarState(() => editor);
    // Baseline: what one full probe pass costs. A pass calls `isActive`
    // once per mark/node probe, so the burst must cost exactly this — three
    // times that would mean the coalescing did nothing.
    tb.refreshToolbar();
    const onePass = isActive.mock.calls.length;
    isActive.mockClear();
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
      tb.refreshToolbarDeferred();
      tb.refreshToolbarDeferred();
      tb.refreshToolbarDeferred();
      // One frame for the whole burst.
      expect(frames).toHaveLength(1);
      frames[0]?.(0);
      expect(isActive).toHaveBeenCalledTimes(onePass);

      // A frame queued before teardown must not run: the coalescer's latch
      // refuses to schedule AND to run, which is why no per-site
      // `if (destroyed) return` guard is needed inside the callback.
      isActive.mockClear();
      tb.refreshToolbarDeferred();
      tb.destroy();
      expect(cancelled).not.toHaveLength(0);
      frames[1]?.(0);
      expect(isActive).not.toHaveBeenCalled();
    } finally {
      globalThis.requestAnimationFrame = realRaf;
      globalThis.cancelAnimationFrame = realCancel;
    }
  });

  it("refreshToolbar is inert after destroy", () => {
    const isActive = vi.fn(() => true);
    const tb = createToolbarState(() => mockEditor({ isActive }));
    tb.destroy();
    tb.refreshToolbar();
    expect(isActive).not.toHaveBeenCalled();
  });

  it("destroy releases the reported snapshot, so nothing reads live after teardown", () => {
    // THE MUTATION THIS GUARDS: dropping the two resets in `destroy()` makes
    // this fail, and the assertions below are non-vacuous because every field is
    // NON-default first.
    //
    // `tb` is this store's OUTPUT, and the latch closes FIRST — so no refresh
    // can republish it. `state/shell.svelte.ts` reads
    // `current: () => toolbar.tb.color` to mark the text palette's active
    // swatch, so a destroyed shell still reported a colour as current.
    const editor = mockEditor({
      isActive: vi.fn((name: unknown) => name === "bold"),
      getAttributes: vi.fn((name: string) => (name === "textStyle" ? { color: "#ef4444" } : {})),
    });
    const tb = createToolbarState(() => editor);
    tb.markPlatformReady();
    tb.refreshToolbar();
    // Non-vacuity: the values that must be released are the live ones.
    expect(tb.tb.bold).toBe(true);
    expect(tb.tb.color).toBe("#ef4444");
    expect(tb.tb.undo).toBe(true);
    expect(tb.platformReady).toBe(true);
    const live = tb.tb;

    tb.destroy();

    expect(tb.tb.bold).toBe(false);
    expect(tb.tb.color).toBe(null);
    expect(tb.tb.undo).toBe(false);
    expect(tb.tb.italic).toBe(false);
    expect(tb.tb.blockType).toBe("paragraph");
    expect(tb.tb.align).toBe("left");
    // A fresh identity, so every reader of the snapshot re-evaluates rather
    // than keeping a reference to the frozen one.
    expect(tb.tb).not.toBe(live);
    // `platformReady` is released for the same reason: it answers "has THIS
    // store's toolbar mounted", and there is no toolbar left.
    expect(tb.platformReady).toBe(false);
    // …and nothing can put it back. `markPlatformKnown` is the one reported
    // field a caller can still write, and the latch now refuses the instance
    // half of it. The module-wide half (`markPlatformKnown`) is browser-wide
    // and is deliberately still written — one destroyed toolbar must not veto
    // what every other editor on the page needs.
    tb.markPlatformReady();
    expect(tb.platformReady, "a destroyed store cannot be re-marked").toBe(false);
    expect(isPlatformReady(), "the browser-wide flag is not per-instance").toBe(true);
  });
});

/**
 * `platformReady` is per-INSTANCE.
 *
 * A module-scope `$state` in a library that hosts N editors made "the platform
 * is knowable" a property of the PAGE: mounting editor B invalidated editor A's
 * toolbar, and `markPlatformKnown` — on the `internals` rewire seam — flipped
 * every editor's labels mid-hydration, which is the exact mismatch the flag
 * exists to prevent.
 *
 * The browser-wide half (a plain boolean, not `$state`) stays at module scope
 * because `navigator` availability IS browser-wide. Only the reactive edge moved.
 */
describe("platform readiness is per-instance", () => {
  it("each store starts neutral and flips only when IT is marked", () => {
    const a = createToolbarState(() => null);
    const b = createToolbarState(() => null);
    expect(a.platformReady).toBe(false);
    expect(b.platformReady).toBe(false);

    a.markPlatformReady();
    // The instance that mounted knows its platform…
    expect(a.platformReady).toBe(true);
    // …and the other one on the page still has not, so its toolbar still
    // renders the SSR-safe neutral labels rather than invalidating here.
    expect(b.platformReady).toBe(false);

    b.markPlatformReady();
    expect(b.platformReady).toBe(true);
    a.destroy();
    b.destroy();
  });

  it("the module flag is not reactive state, so marking it cannot invalidate a render", () => {
    // Non-vacuity: this is the property that makes the cross-instance write
    // harmless. `isPlatformReady` is a plain read of a plain boolean, so
    // calling `markPlatformKnown` — even from the rewire seam, even early —
    // can no longer dirty another editor's toolbar.
    const before = isPlatformReady();
    markPlatformKnown();
    expect(isPlatformReady()).toBe(true);
    // A second call is a no-op rather than a second invalidation.
    expect(() => markPlatformKnown()).not.toThrow();
    expect(before).toBe(false);

    const state = createToolbarState(() => null);
    // The module-level flip does NOT leak into a fresh store's own edge: the
    // instance learns about the platform from its OWN mount.
    expect(state.platformReady).toBe(false);
    state.destroy();
  });
});
