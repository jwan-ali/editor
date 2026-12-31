import { beforeEach, describe, expect, it, vi } from "vitest";
import { ALIGN_OPTIONS, BLOCK_TYPES, createToolbarState } from "./toolbar.svelte";
import { ariaShortcut, kbShortcut, markPlatformKnown, resetPlatformMemo } from "../shortcuts";

function mockEditor(overrides: Record<string, unknown> = {}) {
  // `activeAligns` reads `state.selection` and `state.doc`; an empty doc answers `left`.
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

/** Run `fn` on a Mac, so a platform-aware label differs from the neutral one. */
function onMac(fn: () => void) {
  const platform = Object.getOwnPropertyDescriptor(Navigator.prototype, "platform");
  Object.defineProperty(Navigator.prototype, "platform", {
    value: "MacIntel",
    configurable: true,
  });
  try {
    fn();
  } finally {
    if (platform) Object.defineProperty(Navigator.prototype, "platform", platform);
    else delete (Navigator.prototype as unknown as Record<string, unknown>).platform;
  }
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
    // No `keys`: the keymap binds no Alt+0..4, so none is announced.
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
    onMac(() => {
      markPlatformKnown();
      expect(kbShortcut(["B"])).toBe("⌘B");
      expect(ariaShortcut(["B"])).toBe("Meta+b");
    });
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
    // THE MUTATION: assigning the snapshot unconditionally. `tb` is `$state.raw`, so an equal new
    // object would re-run every reader on each transaction.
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
    // The align comes from the walk over node attributes; `toolbar.align.dom.test.ts` covers it on
    // a real editor.
    const editor = mockEditor({
      state: {
        doc: {
          nodesBetween: (_from: number, _to: number, visit: (n: unknown, pos: number) => void) =>
            // `isBlock`, as every real node has.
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

  it("refreshToolbar is inert after destroy", () => {
    const isActive = vi.fn(() => true);
    const tb = createToolbarState(() => mockEditor({ isActive }));
    tb.destroy();
    tb.refreshToolbar();
    expect(isActive).not.toHaveBeenCalled();
  });

  it("destroy releases the reported snapshot, so nothing reads live after teardown", () => {
    // THE MUTATION: dropping the two resets in `destroy()`. The palette reads `tb.color`, so a
    // destroyed shell would still report a colour. Every field is non-default first.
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
    expect(tb.platformReady).toBe(false);
    // And nothing can put it back. The module-wide flag is still written: one destroyed toolbar
    // must not veto the other editors.
    resetPlatformMemo();
    onMac(() => {
      tb.markPlatformReady();
      expect(tb.platformReady, "a destroyed store cannot be re-marked").toBe(false);
      expect(kbShortcut(["B"]), "the browser-wide flag is not per-instance").toBe("⌘B");
    });
  });
});

/**
 * `platformReady` is per instance, so mounting a second editor does not invalidate the first
 * mid-hydration. Only the plain browser-wide boolean is module-level.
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
    // A plain boolean, so writing it dirties no other editor.
    onMac(() => {
      expect(kbShortcut(["B"])).toBe("Ctrl+B");
      markPlatformKnown();
      expect(kbShortcut(["B"])).toBe("⌘B");
      // A second call is a no-op rather than a second invalidation.
      expect(() => markPlatformKnown()).not.toThrow();
    });

    const state = createToolbarState(() => null);
    // The module-level flip does NOT leak into a fresh store's own edge: the
    // instance learns about the platform from its OWN mount.
    expect(state.platformReady).toBe(false);
    state.destroy();
  });
});
