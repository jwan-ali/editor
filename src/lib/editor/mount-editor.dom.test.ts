/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Editor as TiptapEditor } from "@tiptap/core";
import { Schema } from "@tiptap/pm/model";

// wireEditorInstance is Editor.svelte's extracted tiptap wiring. The tiptap
// graph is dynamically imported inside it, so the stubs must be installed
// BEFORE the dynamic import resolves — vi.doMock patches './extensions' and
// '@tiptap/core' for subsequently loaded modules, while vi.mock (hoisted)
// covers this file's own static import.

vi.mock("./extensions", () => ({
  createClientExtensions: vi.fn(async () => []),
}));

// Partial mock: only the `Editor` CONSTRUCTOR is swapped, for a stub that
// captures its options and returns the per-test `editorStub`. `importOriginal`
// keeps the rest of `@tiptap/core` real (real `Extension.create`, real keymap
// plugin) so the extension wiring under test is the production wiring.
type ChainStub = Record<string, ReturnType<typeof vi.fn>> & { run: () => void };

let editorStub: {
  opts: Record<string, unknown>;
  on: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  commands: Record<string, ReturnType<typeof vi.fn>>;
  chain: () => { focus: () => ChainStub };
  state: unknown;
  view: { dom?: HTMLElement };
  isDestroyed: boolean;
  isEmpty: boolean;
  schema: Schema;
  setEditable: ReturnType<typeof vi.fn>;
  setOptions: ReturnType<typeof vi.fn>;
  createNodeViews: ReturnType<typeof vi.fn>;
  unregisterPlugin: ReturnType<typeof vi.fn>;
  options: { editorProps: Record<string, unknown> };
  getJSON: () => unknown;
  getMarkdown: () => string;
};

vi.mock("@tiptap/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tiptap/core")>();
  class EditorStub {
    constructor(opts: Record<string, unknown>) {
      editorStub.opts = opts;
      return editorStub;
    }
  }
  return { ...actual, Editor: EditorStub as unknown as typeof actual.Editor };
});

const { wireEditorInstance } = await import("./mount-editor");
import { resetWarnOnceLedger } from "./editor-menus";
import { repairPastedSlice } from "./paste-guard";
import { onEditorError } from "./state/defer";
const activeInstances: { teardown: () => void }[] = [];
async function trackedWireEditorInstance(
  deps: Parameters<typeof wireEditorInstance>[0],
): ReturnType<typeof wireEditorInstance> {
  const instance = await wireEditorInstance(deps);
  if (instance) activeInstances.push(instance);
  return instance;
}
afterEach(() => {
  for (const instance of activeInstances) instance.teardown();
  activeInstances.length = 0;
  document.body.replaceChildren();
});
import { createPanelState } from "./state/panel.svelte";
import { createFindState } from "./state/find.svelte";
import { DEFAULT_MESSAGES } from "./messages";

function makeDeps(overrides: Record<string, unknown> = {}) {
  const { readonly = false, ...rest } = overrides;
  const containerEl = document.createElement("div");
  document.body.appendChild(containerEl);
  const panel = createPanelState({ getReadonly: () => false });
  const ctx = {
    // `bumpCaretTick` is called inside the coalesced refresh frame, so a stub
    // without it would throw there and take the rest of the frame with it.
    // See `state/caret-tick.svelte.ts`.
    bumpCaretTick: vi.fn(),
    refreshContextMenu: vi.fn(),
    blockSelectionMenu: vi.fn(),
    clearSelectionBlock: vi.fn(),
    link: { contextLinkOpen: false },
    imageAlt: { open: false },
    close: vi.fn(),
    dropDocument: vi.fn(),
    onWindowPointerMove: vi.fn(),
    onDocPointerDown: vi.fn(),
    openContextMenu: vi.fn(),
    openTableMenu: vi.fn(() => false),
    focusContextMenu: vi.fn(async () => undefined),
    shouldKeepOpenOnBlur: false,
  };
  // The mount path coalesces bubble + toolbar refreshes into one shared rAF
  // (selectionUpdate always rides a transaction in tiptap), so neither
  // `*Deferred` state helper is called from here — the states' own coalescers
  // are the rewiring seam, exercised in their own state tests.
  const toolbar = { refreshToolbar: vi.fn() };
  const find = createFindState({
    messages: DEFAULT_MESSAGES,
    getEditor: () => null,
    getContainerEl: () => null,
    getReadonly: () => false,
    getPanel: () => panel,
  });
  return {
    initialValue: "",
    getSurface: () => ({}),
    messages: DEFAULT_MESSAGES,
    getReadonly: () => readonly as boolean,
    getDisabled: () => false,
    getMenus: () => ({ enabled: true }) as never,
    containerEl,
    wrapEl: containerEl,
    panel,
    bubble: ctx as never,
    toolbar: toolbar as never,
    find,
    onImageFiles: vi.fn(),
    isAlive: () => true,
    getOnChange: () => undefined,
    onReady: vi.fn(),
    showImageStatus: vi.fn(),
    onTabStuck: vi.fn(),
    ...rest,
  };
}

beforeEach(() => {
  editorStub = {
    opts: {},
    on: vi.fn(),
    destroy: vi.fn(),
    commands: {
      setContent: vi.fn(),
      clearSearch: vi.fn(),
      setParagraph: vi.fn(),
    },
    chain: () => ({ focus: () => ({ run: vi.fn() }) as unknown as ChainStub }),
    state: {
      selection: { from: 0, to: 5, empty: false },
      doc: { textBetween: () => "hello world" },
      plugins: [],
    },
    view: { dom: document.createElement("div") },
    isDestroyed: false,
    isEmpty: false,
    // Enough schema for `setValue`'s check.
    schema: new Schema({
      nodes: {
        doc: { content: "block+" },
        paragraph: { group: "block", content: "text*" },
        text: {},
      },
    }),
    setEditable: vi.fn(),
    setOptions: vi.fn(),
    createNodeViews: vi.fn(),
    unregisterPlugin: vi.fn(),
    options: { editorProps: {} },
    getJSON: () => ({ type: "doc" }),
    getMarkdown: () => "# hello",
  };
});

/**
 * The id `wireEditorInstance` stamped onto this test's editor's view DOM.
 *
 * Read off the stub rather than re-derived: the counter is module-private and
 * increments per mount, so a test that computed the expected value would be
 * asserting its own arithmetic. What matters is only that the portalled menu
 * carries the SAME id the editor stamped, which is what production's
 * `createLanguageMenu` does (it reads the id back off the trigger's `.tiptap`
 * ancestor).
 */
function editorOwnerId(): string {
  const id = editorStub.view.dom?.getAttribute("data-ed-editor-owner");
  expect(id, "the mount must stamp an owner id onto the view DOM").toBeTruthy();
  return id as string;
}

describe("wireEditorInstance", () => {
  it("creates the editor editable in edit mode and wires the wrapper keydown", async () => {
    const deps = makeDeps();
    const inst = await trackedWireEditorInstance(deps);
    expect(inst).not.toBeNull();
    expect((editorStub.opts as { editable?: boolean }).editable).toBe(true);
    expect((editorStub.opts as { enableContentCheck?: boolean }).enableContentCheck).toBe(true);
    const attributes = (editorStub.opts as { editorProps: { attributes: Record<string, string> } })
      .editorProps.attributes;
    expect(attributes["aria-label"]).toBe("Rich text editor");
    expect(attributes["aria-multiline"]).toBe("true");
    const keydown = new KeyboardEvent("keydown", { key: "a" });
    deps.containerEl.dispatchEvent(keydown);
    // (No throw / no default-prevention on a plain key.)
    expect(keydown.defaultPrevented).toBe(false);
  });

  it("creates the editor non-editable in readonly mode and binds keydown on document", async () => {
    const deps = makeDeps({ readonly: true });
    await trackedWireEditorInstance(deps);
    expect((editorStub.opts as { editable?: boolean }).editable).toBe(false);
    expect(
      (editorStub.opts as { editorProps: { attributes: Record<string, string> } }).editorProps
        .attributes["aria-readonly"],
    ).toBe("true");
    expect(
      (editorStub.opts as { editorProps: { attributes: Record<string, string> } }).editorProps
        .attributes.tabindex,
    ).toBe("0");
  });

  it("Escape closes the bubble and the panel slot (bubble.close, not a raw null)", async () => {
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    deps.containerEl.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect((deps.bubble as { close: ReturnType<typeof vi.fn> }).close).toHaveBeenCalledTimes(1);
    expect(deps.panel.openMenu).toBe(null);
  });

  // ProseMirror prevents every Escape in the text, so there a prevented press is not a spent one:
  // skipping it left the selection bubble and link card up, and closed a host dialog instead.
  it.each([
    ["closes on a prevented Escape from the text", "true", 1],
    ["leaves a prevented Escape from anywhere else alone", "false", 0],
  ])("%s", async (_name, contenteditable, closes) => {
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const target = document.createElement("div");
    target.setAttribute("contenteditable", contenteditable);
    target.addEventListener("keydown", (e) => e.preventDefault());
    deps.containerEl.appendChild(target);
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect((deps.bubble as { close: ReturnType<typeof vi.fn> }).close).toHaveBeenCalledTimes(
      closes,
    );
    target.remove();
  });

  // The Escape the editor's own arm used to steal from a floating surface.
  //
  // Svelte 5 DELEGATES `keydown`, so the surfaces' handlers are dispatched
  // from the app root — ABOVE `.tiptap-wrap`, where this module's own
  // listener lives. Native propagation therefore runs this listener FIRST,
  // and `e.defaultPrevented` is still false when the Escape arm reads it: the
  // surface's `preventDefault()` has not happened yet. The editor's arm used
  // to close the bubble and the panel on that reading, so Escape in the
  // bubble's link form tore the WHOLE bubble down instead of dismissing the
  // form — the outcome `FormShell.svelte`, `TipWrap.svelte` and
  // `LinkForm.svelte` all state they prevent.
  //
  // The ownership question is now answered from the DOM, and these two cases
  // are its two answers: a key aimed INSIDE the bubble is the bubble's, and a
  // key aimed INSIDE the panel is the panel's. Both surfaces are DOM
  // descendants of the wrapper (`position: fixed` moves a box, not a node),
  // so the fixture puts them there.
  it("Escape aimed inside the bubble is the bubble's to answer, not the editor's", async () => {
    const deps = makeDeps();
    const bubbleEl = document.createElement("div");
    const input = document.createElement("input");
    bubbleEl.appendChild(input);
    deps.containerEl.appendChild(bubbleEl);
    (deps.bubble as { contextMenuEl: HTMLElement | null }).contextMenuEl = bubbleEl;
    await trackedWireEditorInstance(deps);
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(
      (deps.bubble as { close: ReturnType<typeof vi.fn> }).close,
      "the editor must not close a bubble the key is aimed inside",
    ).not.toHaveBeenCalled();
  });

  it("Escape aimed inside the open panel is the panel's to answer, not the editor's", async () => {
    const deps = makeDeps();
    const panelEl = document.createElement("div");
    const input = document.createElement("input");
    panelEl.appendChild(input);
    deps.containerEl.appendChild(panelEl);
    // `panelAttachment` is what installs the element in production; the attachment is
    // the same call, so the fixture uses it rather than reaching into the
    // store's private slot. It runs AFTER the slot is opened, because
    // `setSlot` clears the element when the panel changes.
    deps.panel.openMenuForced("find", null);
    deps.panel.panelAttachment(panelEl);
    await trackedWireEditorInstance(deps);
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(
      (deps.bubble as { close: ReturnType<typeof vi.fn> }).close,
      "the editor must not close the bubble for a key aimed inside a panel",
    ).not.toHaveBeenCalled();
    expect(deps.panel.openMenu, "the panel owns its own close").toBe("find");
  });

  // The Escape branch of `editorKeydown` is the only one of its five with no
  // scoping, and in readonly that matters because the listener is on
  // `document` — so the key can arrive from ANYWHERE on the page. The
  // ContextMenu branch guards with `!containerEl?.contains(target)` and
  // Ctrl+F with its own multi-editor arbitration; Escape had neither, and
  // could not get one because `composedElementFromEvent(e)` is only computed
  // INSIDE each branch, never once at the top.
  //
  // **Named by arm, never by coordinate.** A coordinate in a comment goes
  // stale by the next edit that moves code, and a fence is the worst possible
  // place for one to survive: it is the thing a reader trusts without
  // re-deriving.
  //
  // So a knowledge-base page's own `<dialog>`, filter input or header link
  // had its Escape silently tear down this editor's find bar, link bubble and
  // panel slot. The non-vacuity half follows: an Escape from INSIDE the editor
  // must still work, or the guard would be "Escape does nothing". See
  // docs/details/editor-keyboard.md § "`mount-editor.ts` keydown".
  it("a composing keystroke does not reach any of the editor keydown arms", async () => {
    // `editorKeydown` is bound to `document` (readonly) or the wrapper — NOT to
    // the ProseMirror view — so the `inOrNearComposition` early return upstream
    // does not apply. `inTextField()` is no substitute: the editor's own
    // `contenteditable` is deliberately exempt from it, which is exactly where
    // a user composes Japanese, Chinese or Vietnamese text.
    //
    // Escape, Ctrl+K and the ContextMenu key all `preventDefault()` below, so
    // without the guard they eat the keystroke mid-word.
    const deps = makeDeps({ readonly: true });
    await trackedWireEditorInstance(deps);
    deps.panel.openMenuForced("find", null);

    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    deps.containerEl?.appendChild(editable);
    for (const init of [{ key: "Escape" }, { key: "k", ctrlKey: true }, { key: "ContextMenu" }]) {
      const e = new KeyboardEvent("keydown", {
        ...init,
        bubbles: true,
        cancelable: true,
        isComposing: true,
      });
      editable.dispatchEvent(e);
      // Every one of these arms calls `preventDefault()`, so an unprevented
      // event IS the proof the arm never ran — and it is also the property
      // that matters, since a swallowed keystroke is what breaks the IME.
      expect(e.defaultPrevented, `${init.key} reached the IME`).toBe(false);
    }

    expect(deps.panel.openMenu, "a composing key closes nothing").toBe("find");
    expect((deps.bubble as { close: ReturnType<typeof vi.fn> }).close).not.toHaveBeenCalled();
    editable.remove();
  });

  it("readonly ignores Escape arriving from outside the editor", async () => {
    const deps = makeDeps({ readonly: true });
    await trackedWireEditorInstance(deps);
    // Open something, so a close would be observable.
    deps.panel.openMenuForced("find", null);
    expect(deps.panel.openMenu).toBe("find");

    // Page chrome, outside the editor's container entirely.
    const dialog = document.createElement("div");
    document.body.appendChild(dialog);
    dialog.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(deps.panel.openMenu, "a foreign Escape does not close this editor").toBe("find");
    expect((deps.bubble as { close: ReturnType<typeof vi.fn> }).close).not.toHaveBeenCalled();
    dialog.remove();
  });

  it("readonly still honours Escape from inside the editor", async () => {
    // The non-vacuity half: without this, "Escape does nothing" would satisfy
    // the test above.
    const deps = makeDeps({ readonly: true });
    await trackedWireEditorInstance(deps);
    deps.panel.openMenuForced("find", null);
    expect(deps.panel.openMenu).toBe("find");
    deps.containerEl.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(deps.panel.openMenu).toBe(null);
    expect((deps.bubble as { close: ReturnType<typeof vi.fn> }).close).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+F force-opens the find bar with the toolbar trigger anchor", async () => {
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const trigger = document.createElement("button");
    deps.panel.triggerAttachment("find")(trigger);
    // getTrigger("find") is the Ctrl+F anchor the openFindBar path reads back.
    const e = new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    deps.containerEl.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(deps.panel.openMenu).toBe("find");
  });

  it("Cmd/Ctrl+K opens the shared link form at its toolbar trigger", async () => {
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const trigger = document.createElement("button");
    document.body.append(trigger);
    deps.panel.triggerAttachment("link")(trigger);
    const event = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    deps.containerEl.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(deps.panel.openMenu).toBe("link");
    expect(deps.panel.openTriggerEl).toBe(trigger);
  });

  it("the context-menu key opens and focuses editor actions", async () => {
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const event = new KeyboardEvent("keydown", {
      key: "ContextMenu",
      bubbles: true,
      cancelable: true,
    });
    deps.containerEl.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    const bubble = deps.bubble as unknown as {
      refreshContextMenu: ReturnType<typeof vi.fn>;
      focusContextMenu: ReturnType<typeof vi.fn>;
    };
    expect(bubble.refreshContextMenu).toHaveBeenCalled();
    expect(bubble.focusContextMenu).toHaveBeenCalled();
  });

  it("Alt+Shift+T opens the table bubble from the document", async () => {
    // The handler tests `altKey && shiftKey` and not `ctrlKey`, so the press
    // works with the platform modifier and without it.
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const bubble = deps.bubble as unknown as {
      openTableMenu: ReturnType<typeof vi.fn>;
      focusContextMenu: ReturnType<typeof vi.fn>;
    };
    bubble.openTableMenu.mockReturnValue(true);

    for (const ctrlKey of [true, false]) {
      const ev = new KeyboardEvent("keydown", {
        key: ctrlKey ? "T" : "t",
        altKey: true,
        shiftKey: true,
        ctrlKey,
        bubbles: true,
        cancelable: true,
      });
      deps.containerEl.dispatchEvent(ev);
      expect(bubble.openTableMenu, `ctrlKey=${ctrlKey}`).toHaveBeenCalled();
      expect(ev.defaultPrevented, `ctrlKey=${ctrlKey}`).toBe(true);
      bubble.openTableMenu.mockClear();
    }
  });

  // With nothing to merge or split the key goes to the row handle, and it is only
  // consumed when there was one to go to.
  it.each([
    ["t", "KeyT", true],
    // macOS Option types a symbol; the physical key still answers.
    ["\u02C7", "KeyT", true],
    // A layout where that key is another letter keeps its own meaning.
    ["y", "KeyT", false],
  ])("Alt+Shift+T with key %s reaches the table handle", async (key, code, matches) => {
    for (const found of [true, false]) {
      const focusTableHandle = vi.fn(() => found);
      const deps = makeDeps({ focusTableHandle });
      await trackedWireEditorInstance(deps);
      const event = new KeyboardEvent("keydown", {
        key,
        code,
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      deps.containerEl.dispatchEvent(event);
      expect(focusTableHandle).toHaveBeenCalledTimes(matches ? 1 : 0);
      expect(event.defaultPrevented).toBe(matches && found);
    }
  });

  it("the context-menu key over a selected image opens the image actions", async () => {
    const deps = makeDeps({
      getMenus: () =>
        ({ enabled: true, image: { event: "hover", edit: [], readonly: [] } }) as never,
    });
    const image = document.createElement("img");
    deps.containerEl.appendChild(image);
    // `domAtPos` answers with the parent for a node selection, as ProseMirror does.
    Object.assign(editorStub as object, {
      state: { selection: { from: 3, to: 4, empty: false, node: { type: { name: "image" } } } },
      view: { nodeDOM: () => image, domAtPos: () => ({ node: deps.containerEl }) },
    });
    await trackedWireEditorInstance(deps);
    deps.containerEl.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true, cancelable: true }),
    );
    const bubble = deps.bubble as unknown as { openContextMenu: ReturnType<typeof vi.fn> };
    expect(bubble.openContextMenu).toHaveBeenCalledWith("image", image);
  });

  it("Mod+Shift+M merges or splits without a selection", async () => {
    // The keyboard route to a table command the selection bubble cannot reach on
    // its own: an empty merged cell has nothing to select. Driven through the
    // same wrapper keydown as Ctrl+K / Alt+Shift+T, against the stub editor the
    // command reads (`chain().focus().mergeCells().run()`).
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const run = vi.fn(() => true);
    const chain = { mergeCells: () => ({ run }), splitCell: () => ({ run }) };
    editorStub.chain = () => ({ focus: () => chain as never });
    const editable = editorStub as unknown as Record<string, unknown>;
    editable.isActive = (name: string) => name === "table";
    editorStub.state = {
      selection: { from: 2, to: 6, empty: false, $anchorCell: {}, $headCell: {} },
      doc: { textBetween: () => "hello world" },
    };

    const press = new KeyboardEvent("keydown", {
      key: "M",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    deps.containerEl.dispatchEvent(press);
    expect(run).toHaveBeenCalledTimes(1);
    expect(press.defaultPrevented).toBe(true);

    // Outside a table the same press belongs to the browser and to the host.
    editable.isActive = () => false;
    const declined = new KeyboardEvent("keydown", {
      key: "M",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    deps.containerEl.dispatchEvent(declined);
    expect(run).toHaveBeenCalledTimes(1);
    expect(declined.defaultPrevented).toBe(false);
  });

  it("Alt+Shift+T does not open the table bubble from a text field", async () => {
    // In edit mode this listener is bound to the wrapper, which CONTAINS the
    // find bar and the link form — so the shortcut fired while the user was
    // typing a find query. Ctrl+K and Ctrl+F both guard this; this branch
    // was the only modifier combo that did not.
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const bubble = deps.bubble as unknown as {
      openTableMenu: ReturnType<typeof vi.fn>;
      focusContextMenu: ReturnType<typeof vi.fn>;
    };
    bubble.openTableMenu.mockReturnValue(true);

    const input = document.createElement("input");
    deps.containerEl.appendChild(input);
    const typed = new KeyboardEvent("keydown", {
      key: "t",
      altKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(typed);
    expect(bubble.openTableMenu).not.toHaveBeenCalled();
    expect(typed.defaultPrevented).toBe(false);

    // The same press from the document still opens it.
    const onDoc = new KeyboardEvent("keydown", {
      key: "t",
      altKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    deps.containerEl.dispatchEvent(onDoc);
    expect(bubble.openTableMenu).toHaveBeenCalled();
    expect(onDoc.defaultPrevented).toBe(true);
  });

  it.each([
    ["the table menu opens", true, true, { prevented: true, refreshed: 0 }],
    ["a text selection gets the text bubble", false, false, { prevented: true, refreshed: 1 }],
    ["a bare caret keeps the browser's menu", false, true, { prevented: false, refreshed: 0 }],
  ])("context-menu key in a table: %s", async (_name, opens, empty, expected) => {
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    (editorStub as unknown as Record<string, unknown>).isActive = (name: string) =>
      name === "table";
    editorStub.state = {
      selection: { from: 2, to: empty ? 2 : 6, empty },
      doc: { textBetween: () => "" },
    };
    const bubble = deps.bubble as unknown as {
      openTableMenu: ReturnType<typeof vi.fn>;
      refreshContextMenu: ReturnType<typeof vi.fn>;
    };
    bubble.openTableMenu.mockReturnValue(opens);
    const event = new KeyboardEvent("keydown", {
      key: "F10",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    deps.containerEl.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(expected.prevented);
    expect(bubble.refreshContextMenu).toHaveBeenCalledTimes(expected.refreshed);
  });

  it("does not intercept the context-menu key when menus are disabled", async () => {
    const deps = makeDeps({ getMenus: () => ({ enabled: false }) as never });
    await trackedWireEditorInstance(deps);
    const event = new KeyboardEvent("keydown", {
      key: "F10",
      bubbles: true,
      cancelable: true,
    });
    deps.containerEl.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    const bubble = deps.bubble as unknown as { refreshContextMenu: ReturnType<typeof vi.fn> };
    expect(bubble.refreshContextMenu).not.toHaveBeenCalled();
  });

  it("reports a section whose event can never open it, at mount", async () => {
    // The CALL SITE, not the predicate: `warnUnreachableMenus` is only useful
    // from a path that runs for every config, and the wiring is that path.
    // The ledger is module state, so the reset is what makes the assertion
    // about this config rather than about whichever test ran first.
    resetWarnOnceLedger();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await trackedWireEditorInstance(
        makeDeps({
          getMenus: () =>
            ({
              enabled: true,
              link: { event: "hover", edit: ["editLink"], readonly: [] },
              image: { event: "hover", edit: [], readonly: [] },
              table: { event: "handle", edit: [], readonly: [] },
              // The text bubble is caret-driven: `hover` names a trigger the
              // selection path never asks it for, so its action renders nowhere.
              text: { event: "hover", edit: ["bold"], readonly: [] },
            }) as never,
        }),
      );
      expect(warn.mock.calls.map((call) => String(call[0]))).toContainEqual(
        expect.stringContaining('context-menu section "text"'),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("Ctrl+F from the body-portalled language menu opens find (portal bridge)", async () => {
    const deps = makeDeps();
    const inst = await trackedWireEditorInstance(deps);
    const menu = document.createElement("div");
    menu.className = "code-lang-menu";
    // Stamped the way `code-block-highlight.ts#createLanguageMenu` stamps it —
    // from the trigger's own `.tiptap` ancestor. Omitting it asserts the
    // FAIL-OPEN branch: with no owner attribute a guard written
    // `if (owner && owner !== editorOwnerId) return` let ANY mounted editor
    // claim the key, so the test passed for the wrong reason and two editors
    // on one page would both have opened a find bar.
    menu.setAttribute("data-ed-editor-owner", editorOwnerId());
    const row = document.createElement("button");
    menu.appendChild(row);
    document.body.appendChild(menu);
    try {
      const e = new KeyboardEvent("keydown", {
        key: "f",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      row.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true);
      expect(deps.panel.openMenu).toBe("find");
    } finally {
      menu.remove();
      inst!.teardown();
    }
  });

  it("an UNSTAMPED language menu is claimed by nobody (the guard fails closed)", async () => {
    // The counterpart to the case above, and the reason the guard reads
    // `owner !== editorOwnerId` rather than `owner && owner !== …`.
    //
    // `createLanguageMenu` omits the attribute whenever the trigger has no
    // `.tiptap` ancestor to read an owner from (`?? ''`, then `if (opts.ownerId)`).
    // So "no owner attribute" is a REACHABLE production state, and under the
    // fail-open spelling every editor on the page claimed it — a cross-instance
    // misfire, which is strictly worse than the mirror-image cost: an editor
    // that cannot stamp does not bridge, and the user gets the browser's own
    // find instead. Nothing happens twice either way.
    const deps = makeDeps();
    const inst = await trackedWireEditorInstance(deps);
    const menu = document.createElement("div");
    menu.className = "code-lang-menu";
    const row = document.createElement("button");
    menu.appendChild(row);
    document.body.appendChild(menu);
    try {
      const e = new KeyboardEvent("keydown", {
        key: "f",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      row.dispatchEvent(e);
      expect(e.defaultPrevented, "not intercepted").toBe(false);
      expect(deps.panel.openMenu).not.toBe("find");
    } finally {
      menu.remove();
      inst!.teardown();
    }
  });

  it("another editor's stamped menu is left alone", async () => {
    const deps = makeDeps();
    const inst = await trackedWireEditorInstance(deps);
    const menu = document.createElement("div");
    menu.className = "code-lang-menu";
    menu.setAttribute("data-ed-editor-owner", "ed-editor-somebody-else");
    const row = document.createElement("button");
    menu.appendChild(row);
    document.body.appendChild(menu);
    try {
      const e = new KeyboardEvent("keydown", {
        key: "f",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      row.dispatchEvent(e);
      expect(e.defaultPrevented, "not intercepted").toBe(false);
      expect(deps.panel.openMenu).not.toBe("find");
    } finally {
      menu.remove();
      inst!.teardown();
    }
  });

  it("onready hands over a handle that still reads after teardown, and no longer writes", async () => {
    const onReady = vi.fn();
    const alive = { value: true };
    const deps = makeDeps({ onReady, isAlive: () => alive.value });
    const inst = await trackedWireEditorInstance(deps);
    expect(onReady).toHaveBeenCalledTimes(1);
    const handle = onReady.mock.calls[0]![0];
    expect(handle.getValue()).toBe('{"type":"doc"}');
    expect(handle.getMarkdown()).toBe("# hello");
    // Post-teardown (the component's destroyed flag flips isAlive): the final
    // document is still readable, and a write is a silent no-op.
    alive.value = false;
    inst!.teardown();
    expect(handle.getValue()).toBe('{"type":"doc"}');
    expect(handle.getMarkdown()).toBe("# hello");
    handle.setValue('{"type":"doc"}');
    expect(editorStub.commands.setContent).not.toHaveBeenCalled();
  });

  it("setValue parses and forwards to setContent", async () => {
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const handle = deps.onReady.mock.calls[0]![0];
    handle.setValue('{"type":"doc"}');
    expect(editorStub.commands.setContent).toHaveBeenCalledTimes(1);
    // Corrupt JSON falls back to an empty doc rather than throwing.
    handle.setValue("not json at all");
    expect(editorStub.commands.setContent).toHaveBeenCalledTimes(2);
  });

  it("uses the console fallback when no content-error callback is supplied", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const deps = makeDeps({ initialValue: "not json" });
    await trackedWireEditorInstance(deps);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("not valid JSON"));
    warn.mockRestore();
  });

  it.each([
    ["an unknown node", '{"type":"doc","content":[{"type":"callout"}]}'],
    [
      "a broken structure",
      '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"paragraph"}]}]}',
    ],
  ])("locks over %s and hands the string back, until a document that loads", async (_, bad) => {
    const onContentError = vi.fn();
    const onLockChange = vi.fn();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = makeDeps({ getOnContentError: () => onContentError, onLockChange });
    await trackedWireEditorInstance(deps);
    const handle = deps.onReady.mock.calls[0]![0];
    handle.setValue(bad);
    expect(editorStub.commands.setContent).toHaveBeenCalledWith(
      { type: "doc", content: [{ type: "paragraph" }] },
      expect.anything(),
    );
    expect(handle.getValue()).toBe(bad);
    expect(editorStub.setEditable).toHaveBeenLastCalledWith(false, false);
    expect(onLockChange).toHaveBeenLastCalledWith(true);
    expect(onContentError).toHaveBeenCalledWith(expect.stringContaining("schema validation"));

    handle.setValue('{"type":"doc"}');
    expect(handle.getValue()).toBe('{"type":"doc"}');
    expect(editorStub.setEditable).toHaveBeenLastCalledWith(true, false);
    expect(onLockChange).toHaveBeenLastCalledWith(false);
    consoleError.mockRestore();
  });

  it("does not call a content error after mount a fault in the stored document", async () => {
    // tiptap raises `contentError` for a refused insert too. Locking there would hand
    // `getValue` the old string and drop everything typed since.
    const onContentError = vi.fn();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = makeDeps({ getOnContentError: () => onContentError });
    await trackedWireEditorInstance(deps);
    const opts = editorStub.opts as unknown as {
      onContentError: (props: { error: Error }) => void;
    };
    opts.onContentError({ error: new Error("[tiptap error]: Invalid JSON content") });
    expect(onContentError).not.toHaveBeenCalled();
    expect(editorStub.setEditable).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith(
      "Editor: content failed schema validation.",
      expect.any(Error),
    );
    consoleError.mockRestore();
  });

  it("locks and reports when applying valid content throws", async () => {
    // Keeping the previous document would let the host save it over the one it asked for.
    const onContentError = vi.fn();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    editorStub.commands.setContent!.mockImplementationOnce(() => {
      throw new Error("plugin dispatch failed");
    });
    const deps = makeDeps({ getOnContentError: () => onContentError });
    await trackedWireEditorInstance(deps);
    const handle = deps.onReady.mock.calls[0]![0];
    handle.setValue('{"type":"doc"}');
    // The refused load, then the empty document in its place.
    expect(editorStub.commands.setContent).toHaveBeenCalledTimes(2);
    expect(onContentError).toHaveBeenCalledTimes(1);
    expect(editorStub.setEditable).toHaveBeenLastCalledWith(false, false);
    expect(handle.getValue()).toBe('{"type":"doc"}');
    expect(consoleError).toHaveBeenCalledWith(
      "Editor: stored content could not be loaded.",
      expect.any(Error),
    );
    consoleError.mockRestore();
  });

  it("setValue('') clears silently — empty is not corruption", async () => {
    const onContentError = vi.fn();
    const deps = makeDeps({ getOnContentError: () => onContentError });
    await trackedWireEditorInstance(deps);
    const handle = deps.onReady.mock.calls[0]![0];
    handle.setValue("");
    handle.setValue("   ");
    expect(editorStub.commands.setContent).toHaveBeenCalledTimes(2);
    // An intentional clear never surfaces through onContentError…
    expect(onContentError).not.toHaveBeenCalled();
    // …while actual corruption still does.
    handle.setValue("not json at all");
    expect(onContentError).toHaveBeenCalledTimes(1);
  });

  it("hands the handle to the change handler and wires the edit-mode events", async () => {
    const onChange = vi.fn();
    const deps = makeDeps({ getOnChange: () => onChange });
    await trackedWireEditorInstance(deps);
    const opts = editorStub.opts as {
      onUpdate: (p: { editor: TiptapEditor }) => void;
    };
    opts.onUpdate({ editor: editorStub as unknown as TiptapEditor });
    // Coalesced: delivered in the frame, not per transaction.
    expect(onChange).not.toHaveBeenCalled();
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    expect(onChange).toHaveBeenCalledWith(deps.onReady.mock.calls[0]![0]);
    // transaction + selectionUpdate for ctx, three more for edit mode.
    const types = editorStub.on.mock.calls.map((c: unknown[]) => c[0]);
    expect(types).toContain("transaction");
    expect(types).toContain("selectionUpdate");
    expect(types).toContain("blur");
  });

  it("contains host change-handler exceptions", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = makeDeps({
      getOnChange: () => () => {
        throw new Error("host failed");
      },
    });
    await trackedWireEditorInstance(deps);
    const opts = editorStub.opts as {
      onUpdate: (p: { editor: TiptapEditor }) => void;
    };
    expect(() => opts.onUpdate({ editor: editorStub as unknown as TiptapEditor })).not.toThrow();
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("getOnChange is read live per delivery, and nothing is serialized for it", async () => {
    // Mutable box so the getter sees a handler added after mount.
    const box: { current: (() => void) | undefined } = { current: undefined };
    const deps = makeDeps({ getOnChange: () => box.current });
    await trackedWireEditorInstance(deps);
    const opts = editorStub.opts as {
      onUpdate: (p: { editor: TiptapEditor }) => void;
    };
    const getMarkdown = vi.spyOn(editorStub, "getMarkdown");
    const getJSON = vi.spyOn(editorStub, "getJSON");
    opts.onUpdate({ editor: editorStub as unknown as TiptapEditor });
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    // Added later: takes effect without remounting.
    const handler = (box.current = vi.fn());
    opts.onUpdate({ editor: editorStub as unknown as TiptapEditor });
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    expect(handler).toHaveBeenCalledTimes(1);
    expect(getMarkdown).not.toHaveBeenCalled();
    expect(getJSON).not.toHaveBeenCalled();
  });

  it("coalesces a burst of updates into one delivery per frame", async () => {
    // A handler that serializes is O(document); three transactions in one task
    // (an IME composition, a command that dispatches more than once) must not
    // pay three walks for one observable result.
    const onChange = vi.fn();
    const deps = makeDeps({ getOnChange: () => onChange });
    await trackedWireEditorInstance(deps);
    const opts = editorStub.opts as { onUpdate: (p: { editor: TiptapEditor }) => void };
    opts.onUpdate({ editor: editorStub as unknown as TiptapEditor });
    opts.onUpdate({ editor: editorStub as unknown as TiptapEditor });
    opts.onUpdate({ editor: editorStub as unknown as TiptapEditor });
    expect(onChange).not.toHaveBeenCalled();
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("teardown delivers a queued update at once, and only once", async () => {
    const onChange = vi.fn();
    const deps = makeDeps({ getOnChange: () => onChange });
    const inst = await trackedWireEditorInstance(deps);
    const opts = editorStub.opts as { onUpdate: (p: { editor: TiptapEditor }) => void };
    opts.onUpdate({ editor: editorStub as unknown as TiptapEditor });
    inst!.teardown();
    expect(onChange).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("delivers an update made on a hidden page, which gets no frames", async () => {
    const onChange = vi.fn();
    await trackedWireEditorInstance(makeDeps({ getOnChange: () => onChange }));
    const opts = editorStub.opts as { onUpdate: (p: { editor: TiptapEditor }) => void };
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    try {
      opts.onUpdate({ editor: editorStub as unknown as TiptapEditor });
      await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("setValue delivers the pending update before it replaces the document", async () => {
    const order: string[] = [];
    const deps = makeDeps({ getOnChange: () => () => order.push("onchange") });
    await trackedWireEditorInstance(deps);
    editorStub.commands.setContent!.mockImplementation(() => order.push("setContent"));
    const opts = editorStub.opts as { onUpdate: (p: { editor: TiptapEditor }) => void };
    opts.onUpdate({ editor: editorStub as unknown as TiptapEditor });
    deps.onReady.mock.calls[0]![0].setValue('{"type":"doc"}');
    expect(order).toEqual(["onchange", "setContent"]);
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    expect(order).toEqual(["onchange", "setContent"]);
  });

  it("honours an opt-in quiet period, and delivers a pending one on teardown", async () => {
    // Real timers for the mount (the wiring path awaits a dynamic import and
    // an rAF), fake ones for the quiet period this case is about.
    const onChange = vi.fn();
    let debounceMs = 200;
    const deps = makeDeps({
      getOnChange: () => onChange,
      getChangeDebounceMs: () => debounceMs,
    });
    const inst = await trackedWireEditorInstance(deps);
    const opts = editorStub.opts as { onUpdate: (p: { editor: TiptapEditor }) => void };
    // Configured 0 (and the default) keeps the per-frame path — asserted
    // first, on REAL timers, because jsdom's rAF is a `setTimeout` and would
    // need advancing under the fake clock below.
    debounceMs = 0;
    opts.onUpdate({ editor: editorStub as unknown as TiptapEditor });
    expect(onChange).not.toHaveBeenCalled();
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    expect(onChange).toHaveBeenCalledTimes(1);
    debounceMs = 200;
    vi.useFakeTimers();
    try {
      onChange.mockClear();
      opts.onUpdate({ editor: editorStub as unknown as TiptapEditor });
      opts.onUpdate({ editor: editorStub as unknown as TiptapEditor });
      // The frame is NOT the delivery point any more: `set` replaces, so the
      // burst collapses into one delayed call.
      await vi.advanceTimersByTimeAsync(199);
      expect(onChange).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(onChange).toHaveBeenCalledTimes(1);
      // A pending quiet period is cut short on teardown, exactly as a queued
      // frame is.
      onChange.mockClear();
      opts.onUpdate({ editor: editorStub as unknown as TiptapEditor });
      inst!.teardown();
      expect(onChange).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(onChange).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("readonly disables task checkboxes (no toggle-then-revert flash); edit mode leaves them alone", async () => {
    const box = (container: HTMLElement) => {
      container.innerHTML =
        '<ul data-type="taskList"><li><label><input type="checkbox"></label><div>x</div></li></ul>';
      return container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    };
    const roDeps = makeDeps({ readonly: true });
    const roBox = box(roDeps.containerEl);
    const roInst = await trackedWireEditorInstance(roDeps);
    expect(roBox.disabled).toBe(true);
    roInst?.teardown();

    const editDeps = makeDeps({ readonly: false });
    const editBox = box(editDeps.containerEl);
    const editInst = await trackedWireEditorInstance(editDeps);
    expect(editBox.disabled).toBe(false);
    editInst?.teardown();
  });

  it("readonly Ctrl+F inside another editor wrap belongs to that instance", async () => {
    const deps = makeDeps({ readonly: true });
    await trackedWireEditorInstance(deps);
    const foreignWrap = document.createElement("div");
    foreignWrap.className = "tiptap-wrap";
    const target = document.createElement("div");
    foreignWrap.appendChild(target);
    document.body.appendChild(foreignWrap);
    const e = new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    // Dispatch from inside the foreign wrap: document-bound listener sees it.
    target.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(deps.panel.openMenu).toBe(null);
    foreignWrap.remove();
  });

  it.each([
    ["a modal the editor is not in keeps native find", false, false],
    ["a modal around the editor still opens the find bar", true, true],
  ])("readonly Ctrl+F: %s", async (_name, holdsEditor, opens) => {
    const deps = makeDeps({ readonly: true });
    await trackedWireEditorInstance(deps);
    const modal = document.createElement("div");
    modal.setAttribute("aria-modal", "true");
    const button = document.createElement("button");
    modal.append(button);
    document.body.append(modal);
    if (holdsEditor) modal.append(deps.containerEl);
    const e = new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    button.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(opens);
    expect(deps.panel.openMenu === "find").toBe(opens);
    modal.remove();
  });

  it("ignores a blur whose focus moved inside the editable DOM", async () => {
    // The code block's scroll container is `tabindex="0"`, and Chrome
    // focuses it on a press inside the block before handing focus back to
    // the editable root. That intermediate blur used to read as an outside
    // press, arming `selectionBlock = 'outside'` — which the next
    // `selectionUpdate` clears, so the selection bubble opened mid-drag.
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const blur = editorStub.on.mock.calls.find(([type]) => type === "blur")?.[1] as (p: {
      event: FocusEvent;
    }) => void;
    const viewDom = editorStub.view.dom as HTMLElement;
    const pre = document.createElement("pre");
    pre.tabIndex = 0;
    viewDom.appendChild(pre);
    const bubble = deps.bubble as unknown as {
      close: ReturnType<typeof vi.fn>;
      blockSelectionMenu: ReturnType<typeof vi.fn>;
    };

    blur({ event: new FocusEvent("blur", { relatedTarget: pre }) });
    expect(bubble.close).not.toHaveBeenCalled();
    expect(bubble.blockSelectionMenu).not.toHaveBeenCalled();

    // Focus leaving the editable DOM still ends the session; `null` is the
    // shape a blur to the page has.
    blur({ event: new FocusEvent("blur", { relatedTarget: null }) });
    expect(bubble.close).toHaveBeenCalledTimes(1);
    expect(bubble.blockSelectionMenu).toHaveBeenCalledWith("outside");
  });

  it("readonly skips the edit-only work (toolbar refresh, blur handler)", async () => {
    const deps = makeDeps({ readonly: true });
    await trackedWireEditorInstance(deps);
    // Registered in every mode, because the mode can change; it must do nothing here.
    const blur = editorStub.on.mock.calls.find((c: unknown[]) => c[0] === "blur")![1];
    (blur as (p: { event: unknown }) => void)({ event: { relatedTarget: null } });
    expect((deps.bubble as { close: ReturnType<typeof vi.fn> }).close).not.toHaveBeenCalled();
    const toolbar = deps.toolbar as unknown as { refreshToolbar: ReturnType<typeof vi.fn> };
    expect(toolbar.refreshToolbar).not.toHaveBeenCalled();
  });

  // One shared rAF drives both immediate refreshes: selectionUpdate always
  // arrives on a transaction in tiptap, so separate deferreds would probe
  // every mark (and re-run coordsAtPos) twice per keystroke.
  it("coalesces transaction + selectionUpdate into one shared refresh frame", async () => {
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const calls = editorStub.on.mock.calls as [string, () => void][];
    const transactionHandlers = calls.filter(([t]) => t === "transaction").map(([, h]) => h);
    const selectionHandlers = calls.filter(([t]) => t === "selectionUpdate").map(([, h]) => h);
    const toolbar = deps.toolbar as unknown as { refreshToolbar: ReturnType<typeof vi.fn> };
    const ctx = deps.bubble as unknown as { refreshContextMenu: ReturnType<typeof vi.fn> };
    // The shared scheduler — not the states' own deferreds — owns both paths.
    expect(transactionHandlers).toHaveLength(2); // scheduleUiRefresh + find.syncFindState
    expect(selectionHandlers).toHaveLength(1); // merged suppression reset + scheduleUiRefresh
    ctx.refreshContextMenu.mockClear();
    for (const h of [...transactionHandlers.slice(0, 1), ...selectionHandlers.slice(0, 1)]) h();
    expect(ctx.refreshContextMenu).not.toHaveBeenCalled();
    expect(toolbar.refreshToolbar).not.toHaveBeenCalled();
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    expect(ctx.refreshContextMenu).toHaveBeenCalledTimes(1);
    expect(toolbar.refreshToolbar).toHaveBeenCalledTimes(1);
  });

  it("teardown cancels a queued refresh frame", async () => {
    const deps = makeDeps();
    const inst = await trackedWireEditorInstance(deps);
    const calls = editorStub.on.mock.calls as [string, () => void][];
    const schedule = calls.filter(([t]) => t === "transaction").map(([, h]) => h)[0]!;
    schedule();
    inst!.teardown();
    const ctx = deps.bubble as unknown as { refreshContextMenu: ReturnType<typeof vi.fn> };
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    expect(ctx.refreshContextMenu).not.toHaveBeenCalled();
  });

  it("readonly handleClick tolerates a non-Element target and opens the bubble for links", async () => {
    const deps = makeDeps({ readonly: true });
    await trackedWireEditorInstance(deps);
    const props = editorStub.opts.editorProps as {
      handleClick: (view: unknown, pos: unknown, event: MouseEvent) => boolean;
    };
    const ctx = deps.bubble as unknown as { openContextMenu: ReturnType<typeof vi.fn> };
    // Text-node target (no `closest`): no throw, no bubble.
    const textEvent = {
      target: document.createTextNode("x"),
      preventDefault: vi.fn(),
    } as unknown as MouseEvent;
    expect(props.handleClick({}, {}, textEvent)).toBe(false);
    expect(ctx.openContextMenu).not.toHaveBeenCalled();
    // Link target: bubble opens instead of navigating.
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    const linkEvent = { target: link, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(props.handleClick({}, {}, linkEvent)).toBe(true);
    expect(ctx.openContextMenu).toHaveBeenCalledWith("link", link);
  });

  it("repairs a pasted or dropped table before it reaches the document", async () => {
    await trackedWireEditorInstance(makeDeps());
    const props = editorStub.opts.editorProps as { transformPasted: unknown };
    expect(props.transformPasted).toBe(repairPastedSlice);
  });

  it("a touch tap opens the bubble without also following the link", async () => {
    // `preventDefault()` on `pointerup` cannot suppress the compat click
    // that drives link activation, and the mouseup ProseMirror delivers to
    // `handleClick` is not the event whose default action is the
    // navigation. Without a guard on the CLICK, a tap would open the
    // bubble AND navigate away with unsaved edits, the exact outcome
    // `openOnClick: false` exists to prevent.
    //
    // **The `await` between the two handler calls is the assertion.** Calling
    // both handlers in one synchronous block skips the microtask checkpoint a
    // browser always performs between the two dispatches (audit lesson §2: a
    // fixture that omits the distinguishing input makes a test unfailable).
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const props = editorStub.opts.editorProps as {
      handleDOMEvents: {
        pointerdown: (view: unknown, event: Event) => boolean;
        pointerup: (view: unknown, event: Event) => boolean;
        click: (view: unknown, event: MouseEvent) => boolean;
      };
      handleClick: (view: unknown, pos: unknown, event: MouseEvent) => boolean;
    };
    const ctx = deps.bubble as unknown as { openContextMenu: ReturnType<typeof vi.fn> };
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    deps.containerEl?.appendChild(link);

    const tap = () => {
      props.handleDOMEvents.pointerdown({}, {} as Event);
      const pointerUp = {
        pointerType: "touch",
        target: link,
        preventDefault: vi.fn(),
      } as unknown as Event;
      expect(props.handleDOMEvents.pointerup({}, pointerUp)).toBe(true);
    };

    tap();
    expect(ctx.openContextMenu).toHaveBeenCalledWith("link", link);

    // The microtask checkpoint a browser performs between the pointerup
    // dispatch and the compatibility click. The guard must survive it.
    await Promise.resolve();

    // The MOUSEUP — where ProseMirror delivers `handleClick`. The tap's
    // claim is what it matches, and the bubble is already open.
    const mouseUp = { target: link, detail: 1, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(props.handleClick({}, {}, mouseUp)).toBe(true);
    expect(ctx.openContextMenu, "the tap already opened it").toHaveBeenCalledTimes(1);

    // The CLICK — the event whose default action is the navigation, so this
    // is where the guard has to be.
    const click = { target: link, detail: 1, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(props.handleDOMEvents.click({}, click)).toBe(true);
    expect(click.preventDefault, "the navigation was cancelled").toHaveBeenCalled();

    // The guard is one-shot: a later click still dispatches.
    const later = { target: link, detail: 1, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(props.handleDOMEvents.click({}, later)).toBe(false);
  });

  it("a keyboard activation in readonly opens the bubble instead of navigating away", async () => {
    // A keyboard activation dispatches a `click` with NO mouseup, so
    // ProseMirror's `handleClick` — which it delivers from the MOUSEUP
    // handler — never sees it. In READONLY the link bubble is the only
    // link affordance, so before this the browser navigated away and the
    // bubble never appeared.
    const deps = makeDeps({ readonly: true });
    await trackedWireEditorInstance(deps);
    const props = editorStub.opts.editorProps as {
      handleDOMEvents: { click: (view: unknown, event: MouseEvent) => boolean };
    };
    const ctx = deps.bubble as unknown as { openContextMenu: ReturnType<typeof vi.fn> };
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    deps.containerEl?.appendChild(link);
    // `detail: 0` is the keyboard-activation signature.
    const click = { target: link, detail: 0, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(props.handleDOMEvents.click({}, click)).toBe(true);
    expect(click.preventDefault, "the navigation was cancelled").toHaveBeenCalled();
    expect(ctx.openContextMenu).toHaveBeenCalledWith("link", link);
  });

  it("a keyboard activation in EDIT mode is left exactly as it was", async () => {
    // The counterpart: in EDIT the editor owns the document, and this fix is
    // not about changing what a keyboard activation does there. The click is
    // not swallowed and no bubble is opened.
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const props = editorStub.opts.editorProps as {
      handleDOMEvents: { click: (view: unknown, event: MouseEvent) => boolean };
    };
    const ctx = deps.bubble as unknown as { openContextMenu: ReturnType<typeof vi.fn> };
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    deps.containerEl?.appendChild(link);
    const click = { target: link, detail: 0, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(props.handleDOMEvents.click({}, click)).toBe(false);
    expect(click.preventDefault).not.toHaveBeenCalled();
    expect(ctx.openContextMenu).not.toHaveBeenCalled();
  });

  it("a new gesture clears a one-shot guard whose click never arrived", async () => {
    // The other reason the slot has to be cleared by hand: `pointercancel`, a
    // removed element, or a browser that sends no compat click all leave it
    // set. A `pointerdown` is the one signal guaranteed to precede the click
    // it invalidates, which is why it — and not a timer — is the reset. A
    // `setTimeout` here would pass while the guard still outlived the click
    // it exists to suppress.
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const props = editorStub.opts.editorProps as {
      handleDOMEvents: {
        pointerdown: (view: unknown, event: Event) => boolean;
        pointerup: (view: unknown, event: Event) => boolean;
        click: (view: unknown, event: MouseEvent) => boolean;
      };
      handleClick: (view: unknown, pos: unknown, event: MouseEvent) => boolean;
    };
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    deps.containerEl?.appendChild(link);

    props.handleDOMEvents.pointerdown({}, {} as Event);
    props.handleDOMEvents.pointerup({}, {
      pointerType: "touch",
      target: link,
      preventDefault: vi.fn(),
    } as unknown as Event);
    // No click follows (cancelled gesture). The next tap starts a new gesture…
    props.handleDOMEvents.pointerdown({}, {} as Event);
    props.handleDOMEvents.pointerup({}, {
      pointerType: "touch",
      target: link,
      preventDefault: vi.fn(),
    } as unknown as Event);
    // …so its click is still swallowed: the slot was cleared, then re-armed
    // by the new `pointerup`, not consumed twice.
    expect(
      props.handleDOMEvents.click({}, {
        target: link,
        detail: 1,
        preventDefault: vi.fn(),
      } as unknown as MouseEvent),
    ).toBe(true);
  });

  it("a disabled menu config opens nothing on any press path", async () => {
    // Regression guard for the extraction: `pointerup` carried its own
    // `menus.enabled` check, and moving the resolution into the shared
    // resolver dropped it — a tap would still have opened a bubble with
    // menus disabled.
    const deps = makeDeps({ getMenus: () => ({ enabled: false }) as never });
    await trackedWireEditorInstance(deps);
    const props = editorStub.opts.editorProps as {
      handleDOMEvents: {
        pointerup: (view: unknown, event: Event) => boolean;
        click: (view: unknown, event: MouseEvent) => boolean;
      };
      handleClick: (view: unknown, pos: unknown, event: MouseEvent) => boolean;
    };
    const ctx = deps.bubble as unknown as { openContextMenu: ReturnType<typeof vi.fn> };
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    deps.containerEl?.appendChild(link);
    const pointerUp = {
      pointerType: "touch",
      target: link,
      preventDefault: vi.fn(),
    } as unknown as Event;
    expect(props.handleDOMEvents.pointerup({}, pointerUp)).toBe(false);
    const click = { target: link, detail: 1, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(props.handleClick({}, {}, click)).toBe(false);
    expect(props.handleDOMEvents.click({}, click)).toBe(false);
    expect(ctx.openContextMenu).not.toHaveBeenCalled();
  });

  it("a linked image opens the LINK bubble on touch AND on click", async () => {
    // The drift this pins: `pointerup` resolved the target with a combined
    // `closest('a, img')` (nearest match → the inner `img`) while
    // `handleClick` preferred the ancestor link. A touch tap on a link-wrapped
    // image therefore opened the IMAGE bubble and a mouse click on the same
    // pixels opened the LINK one. One resolver, link-preferred, both paths.
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const props = editorStub.opts.editorProps as {
      handleDOMEvents: {
        pointerup: (view: unknown, event: Event) => boolean;
        click: (view: unknown, event: MouseEvent) => boolean;
      };
      handleClick: (view: unknown, pos: unknown, event: MouseEvent) => boolean;
    };
    const ctx = deps.bubble as unknown as { openContextMenu: ReturnType<typeof vi.fn> };
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    const img = document.createElement("img");
    img.setAttribute("src", "/a.png");
    link.appendChild(img);
    deps.containerEl?.appendChild(link);

    const pointerUp = {
      pointerType: "touch",
      target: img,
      preventDefault: vi.fn(),
    } as unknown as Event;
    expect(props.handleDOMEvents.pointerup({}, pointerUp)).toBe(true);
    expect(ctx.openContextMenu).toHaveBeenLastCalledWith("link", link);
    // The synthesized click is swallowed by the claim.
    const click = { target: img, detail: 1, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(props.handleDOMEvents.click({}, click)).toBe(true);
    expect(ctx.openContextMenu).toHaveBeenCalledTimes(1);
  });

  it("a linked image opens the LINK bubble on a plain mouse click", async () => {
    // The other half of the same divergence, on the path that was already
    // correct: `handleClick` preferred the ancestor link, and now reaches
    // that answer through the shared resolver instead of its own copy of it.
    // Readonly, because in edit mode a mouse press does not open the bubble
    // (the press belongs to the caret) — the tap above is the edit-mode
    // press path.
    const deps = makeDeps({ readonly: true });
    await trackedWireEditorInstance(deps);
    const props = editorStub.opts.editorProps as {
      handleDOMEvents: { click: (view: unknown, event: MouseEvent) => boolean };
      handleClick: (view: unknown, pos: unknown, event: MouseEvent) => boolean;
    };
    const ctx = deps.bubble as unknown as { openContextMenu: ReturnType<typeof vi.fn> };
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    const img = document.createElement("img");
    img.setAttribute("src", "/a.png");
    link.appendChild(img);
    deps.containerEl?.appendChild(link);
    const click = { target: img, detail: 1, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(props.handleClick({}, {}, click)).toBe(true);
    expect(ctx.openContextMenu).toHaveBeenCalledWith("link", link);
    // …and the click that follows is swallowed, so the page does not
    // navigate away from the bubble that just opened.
    expect(props.handleDOMEvents.click({}, click)).toBe(true);
  });

  it("the ContextMenu key is scoped to the container and ignores the pointer config", async () => {
    // Two properties of the keyboard route, both of which had to be stated
    // rather than left emergent: the listener binds to `document` in
    // readonly, so its target can be anywhere on the page and MUST be
    // containment-checked; and it deliberately carries NO press-section
    // gate, because a bubble a host restricted to hover/click would
    // otherwise be unreachable without a pointer.
    //
    // The chrome case needs a REAL `view.domAtPos` answer, because the bug
    // it guards lived in the `?? contextTargetAtSelection(editor)` fallback
    // rather than in `pressBubbleTarget`: the fallback reads the editor's
    // selection, so it is only reachable if resolving a position actually
    // works. The shared stub's `view` is `{}`, so that call throws into its
    // own `catch { return null }` and this case passed for the wrong reason
    // — with a working view it returns the abandoned caret's link.
    const deps = makeDeps({
      readonly: true,
      getMenus: () =>
        ({
          enabled: true,
          link: { event: "handle", edit: [], readonly: [] },
          image: { event: "handle", edit: [], readonly: [] },
        }) as never,
    });
    // A link the editor's caret "rests on" — a real `domAtPos` answer, so
    // the fallback is reachable and the scoping is what has to stop it.
    const stale = document.createElement("a");
    stale.setAttribute("href", "https://stale.example");
    stale.textContent = "stale";
    deps.containerEl?.appendChild(stale);
    const inner = document.createElement("div");
    inner.appendChild(stale);
    (editorStub as unknown as { view: { domAtPos: () => { node: unknown } } }).view = {
      domAtPos: () => ({ node: inner }),
    };
    await trackedWireEditorInstance(deps);
    const ctx = deps.bubble as unknown as {
      openContextMenu: ReturnType<typeof vi.fn>;
      refreshContextMenu: ReturnType<typeof vi.fn>;
    };
    const chrome = document.createElement("a");
    chrome.setAttribute("href", "https://chrome.example");
    document.body.appendChild(chrome);
    const chromeKey = new KeyboardEvent("keydown", {
      key: "ContextMenu",
      bubbles: true,
      cancelable: true,
    });
    chrome.dispatchEvent(chromeKey);
    expect(ctx.openContextMenu).not.toHaveBeenCalled();
    // The native menu is not eaten either: a press that had nothing to do
    // with this editor must reach the browser.
    expect(chromeKey.defaultPrevented).toBe(false);
    chrome.remove();

    // Inside the container, with a section that no press may open: the
    // keyboard route still opens it.
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    deps.containerEl?.appendChild(link);
    link.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true, cancelable: true }),
    );
    expect(ctx.openContextMenu).toHaveBeenCalledWith("link", link);
  });

  it("a click elsewhere is not swallowed by a touch guard on another element", async () => {
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const props = editorStub.opts.editorProps as {
      handleDOMEvents: {
        pointerup: (view: unknown, event: Event) => boolean;
        click: (view: unknown, event: MouseEvent) => boolean;
      };
      handleClick: (view: unknown, pos: unknown, event: MouseEvent) => boolean;
    };
    const guarded = document.createElement("a");
    guarded.setAttribute("href", "https://example.com/a");
    const other = document.createElement("a");
    other.setAttribute("href", "https://example.com/b");
    deps.containerEl?.append(guarded, other);
    props.handleDOMEvents.pointerup({}, {
      pointerType: "touch",
      target: guarded,
      preventDefault: vi.fn(),
    } as unknown as Event);
    // A click on a DIFFERENT anchor in the same frame is not the guarded
    // one, so it must not be swallowed.
    const click = { target: other, detail: 1, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(props.handleClick({}, {}, click)).toBe(false);
    expect(props.handleDOMEvents.click({}, click)).toBe(false);
  });

  it("a tap that never produces a click does not leave the guard armed", async () => {
    // Some webviews send no compat click at all (pointercancel, an element
    // removed mid-gesture), so the slot has to be releasable without one.
    //
    // **The release is the NEXT GESTURE, not a timer.** The next `pointerdown`
    // is the one signal guaranteed to precede the click it invalidates, and it
    // is what releases the stale slot. Dropping the `pointerdown` arm fails
    // this; so would restoring a microtask reset.
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const props = editorStub.opts.editorProps as {
      handleDOMEvents: {
        pointerdown: (view: unknown, event: Event) => boolean;
        pointerup: (view: unknown, event: Event) => boolean;
        click: (view: unknown, event: MouseEvent) => boolean;
      };
      handleClick: (view: unknown, pos: unknown, event: MouseEvent) => boolean;
    };
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    deps.containerEl?.appendChild(link);
    props.handleDOMEvents.pointerdown({}, {} as Event);
    props.handleDOMEvents.pointerup({}, {
      pointerType: "touch",
      target: link,
      preventDefault: vi.fn(),
    } as unknown as Event);
    await Promise.resolve();
    // A mouse click on the SAME link later: its own `pointerdown` is what
    // releases the stale slot, so the click dispatches normally instead of
    // being swallowed by a guard that outlived its gesture.
    props.handleDOMEvents.pointerdown({}, {} as Event);
    const later = { target: link, detail: 1, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(props.handleDOMEvents.click({}, later)).toBe(false);
  });

  it("Ctrl+F opens the find bar from inside the editor document (own contenteditable)", async () => {
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    // The live editor's content DOM is contenteditable inside containerEl:
    // the foreign-input guard must exempt it, or Ctrl+F is unreachable
    // with the caret in the text.
    const doc = document.createElement("div");
    doc.setAttribute("contenteditable", "true");
    deps.containerEl.appendChild(doc);
    const e = new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    doc.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(deps.panel.openMenu).toBe("find");
  });

  it("Ctrl+F keeps native find inside a foreign contenteditable (readonly document binding)", async () => {
    const deps = makeDeps({ readonly: true });
    await trackedWireEditorInstance(deps);
    // Readonly binds on document: an event bubbling up from any foreign
    // contenteditable (another editor, a host field) must keep native find.
    const foreign = document.createElement("div");
    foreign.setAttribute("contenteditable", "true");
    document.body.appendChild(foreign);
    const e = new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    foreign.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(deps.panel.openMenu).not.toBe("find");
    foreign.remove();
  });

  it("Ctrl+F anchors the find bar at the wrapper when no trigger is registered", async () => {
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    // No Toolbar mounts in this harness, so getTrigger("find") is null and
    // the wrapper must anchor the panel instead of an unanchored render.
    const open = vi.spyOn(deps.panel, "openMenuForced");
    deps.containerEl.dispatchEvent(
      new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(open).toHaveBeenCalledWith("find", deps.wrapEl);
  });

  it("returns null without creating anything when the component died mid-load", async () => {
    const deps = makeDeps({ isAlive: () => false });
    const inst = await trackedWireEditorInstance(deps);
    expect(inst).toBeNull();
    expect(editorStub.opts).toEqual({});
  });

  it("contains a throw from onready: the mount resolves and the fault is reported", async () => {
    // A host callback is the one thing this module calls out of its own
    // control, and a throwing `onReady` is a host coding error — not a failed
    // mount. Tearing the instance down made `Editor.svelte`'s `.catch`
    // announce "failed to load the editor bundle" and offer a Retry over a
    // working editor, so this case asserts the opposite: the handoff is
    // reported through the module's one logging policy and the editor stays.
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const seen: [string, unknown][] = [];
    const release = onEditorError((label, error) => seen.push([label, error]));
    try {
      const deps = makeDeps({
        onReady: () => {
          throw new Error("host failed");
        },
      });
      const inst = await trackedWireEditorInstance(deps);
      expect(inst, "the editor is wired").not.toBeNull();
      expect(editorStub.destroy, "the editor is not torn down").not.toHaveBeenCalled();
      expect(seen).toHaveLength(1);
      expect(seen[0]![0]).toContain("onready");
      expect((seen[0]![1] as Error).message).toBe("host failed");
    } finally {
      release();
      consoleError.mockRestore();
    }
  });
  it("teardown unbinds keydown, clears the slash handler and destroys the editor", async () => {
    const deps = makeDeps();
    const inst = await trackedWireEditorInstance(deps);
    // Escape does not reach ctx.close after teardown.
    inst!.teardown();
    deps.containerEl.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect((deps.bubble as { close: ReturnType<typeof vi.fn> }).close).not.toHaveBeenCalled();
    expect(editorStub.destroy).toHaveBeenCalledTimes(1);
  });
});

describe("handlePaste / handleDrop", () => {
  // The clipboard contract: `imageFiles`, the mixed-payload branch, and the
  // iterative depth-bounded `DOMParser` walk behind `hasTextPayload`.
  // `handleClick` is driven through the same `editorStub.opts` seam these use.
  //
  // The behaviour is asserted in docs/editor.md as fact in two places
  // ("one paste of N images inserts all N sequentially", "Mixed paste/drop
  // queues the upload yet lets the text insert instead of swallowing it").
  // See docs/details/editor-upload.md § "Paste and drop".
  type EditorProps = {
    // The production handlers take the real DOM event types; the tests build
    // a `{ clipboardData }` / `{ dataTransfer }` double, so the parameter is
    // typed as the structural minimum the handler actually reads.
    handlePaste: (view: unknown, event: { clipboardData?: unknown }) => boolean;
    handleDrop: (
      view: unknown,
      event: { dataTransfer?: unknown },
      slice: unknown,
      moved: boolean,
    ) => boolean;
  };

  function image(name: string, type = "image/png"): File {
    return new File(["x"], name, { type });
  }

  /** A clipboard/drag payload: `files` plus whatever `getData` answers. */
  function payload(files: File[], html?: string, text?: string) {
    return {
      files,
      getData: (kind: string) => {
        if (kind === "text/html") return html ?? "";
        if (kind === "text/plain") return text ?? "";
        return "";
      },
    };
  }

  async function wire(overrides: Record<string, unknown> = {}) {
    const deps = makeDeps(overrides);
    await trackedWireEditorInstance(deps);
    return {
      deps,
      onImageFiles: deps.onImageFiles as ReturnType<typeof vi.fn>,
      props: editorStub.opts.editorProps as EditorProps,
    };
  }

  it("queues EVERY image in the batch, not just the first", async () => {
    // One lock for the whole batch is the point (docs: "so files in the same
    // paste don't trip the single-flight guard against each other"), and it
    // only holds if all of them are handed over at once.
    const { onImageFiles, props } = await wire();
    const files = [image("a.png"), image("b.png"), image("c.png")];
    const handled = props.handlePaste({}, { clipboardData: payload(files) });
    expect(handled).toBe(true);
    expect(onImageFiles).toHaveBeenCalledTimes(1);
    expect(onImageFiles.mock.calls[0]![0]).toHaveLength(3);
  });

  it("accepts an empty file.type (the server sniffs; the client check is UX-only)", async () => {
    const { onImageFiles, props } = await wire();
    const handled = props.handlePaste(
      {},
      { clipboardData: payload([new File(["x"], "no-type.png", { type: "" })]) },
    );
    expect(handled).toBe(true);
    expect(onImageFiles).toHaveBeenCalledTimes(1);
  });

  it("ignores non-image files and defers to the default paste", async () => {
    const { onImageFiles, props } = await wire();
    const pdf = new File(["x"], "doc.pdf", { type: "application/pdf" });
    expect(props.handlePaste({}, { clipboardData: payload([pdf]) })).toBe(false);
    expect(onImageFiles).not.toHaveBeenCalled();
  });

  it("lets a MIXED payload insert its text (uploads queued, text not swallowed)", async () => {
    const { onImageFiles, props } = await wire();
    // `false` = "not handled", so ProseMirror performs the default paste and
    // the copied text lands in the document.
    const handled = props.handlePaste(
      {},
      { clipboardData: payload([image("shot.png")], "<p>caption</p>", "caption") },
    );
    expect(handled).toBe(false);
    // …and the upload is STILL queued, which is the half that matters.
    expect(onImageFiles).toHaveBeenCalledTimes(1);
  });

  it("an images-only payload is fully handled, so nothing else is inserted", async () => {
    const { props } = await wire();
    // HTML carrying ONLY an `<img>` must not read as a text payload — the
    // walk skips `IMG` nodes and finds no other content.
    expect(
      props.handlePaste({}, { clipboardData: payload([image("a.png")], '<img src="x.png">') }),
    ).toBe(true);
  });

  it("finds text anywhere in the payload, however deep", async () => {
    // ONE case, because there is only one answer to pin: the walk is a single
    // `textContent` read (see `hasTextPayload`), so neither the depth nor the
    // cap can change the result.
    //
    // That runtime was not small. jsdom's parse is superlinear in NESTING
    // depth specifically (same node count, measured on this machine: 500 →
    // 45ms, 1000 → 136ms, 2000 → 483ms, 3000 → 971ms, 4000 → 2463ms, while
    // 5000 SIBLING divs parse in ~155ms — it is the ancestor chain that
    // costs). The depth-4000 copy spent ~1.8s of a 5s budget alone, and
    // ~6.3s under the full suite, where it TIMED OUT.
    //
    // Depth 2000 is 20× the walk cap and ~0.5s, and it is the property that
    // matters: the answer is depth-INDEPENDENT. The cap's own bound is pinned
    // exactly, and cheaply, by the read-count test below. It was never a
    // stack-overflow probe and does not need to be one: no affordable depth is.
    const { onImageFiles, props } = await wire();
    const deep = `${"<div>".repeat(2000)}deep text${"</div>".repeat(2000)}`;
    // Text found ⇒ mixed payload ⇒ default paste still runs. (`body`'s own
    // `textContent` sees the whole subtree, so this returns on the first
    // node — the point here is that it does not throw.)
    expect(props.handlePaste({}, { clipboardData: payload([image("a.png")], deep) })).toBe(false);
    expect(onImageFiles).toHaveBeenCalledTimes(1);
  });

  it("costs ONE textContent read whatever the payload, in DEPTH and in BREADTH", async () => {
    // The property to pin is the strong one: the read count is 1 — not merely
    // depth-independent — and stays 1 for a payload that is both deep AND
    // wide. A per-node walk fails this at both.
    //
    // A walk that reads `textContent` at every node it visits cannot change
    // its own answer: `textContent` is transitive, so any text anywhere
    // returns on the first read, and a payload with no text anywhere makes
    // every descendant's read empty too. The cheap way to make a fully
    // attacker-controlled payload expensive is BREADTH (N shallow
    // `<div><img></div>` reps), and that never approached any depth cap while
    // costing N reads per image paste.
    const original = Object.getOwnPropertyDescriptor(Node.prototype, "textContent");
    let reads = 0;
    Object.defineProperty(Node.prototype, "textContent", {
      configurable: true,
      get(this: Node) {
        reads++;
        return original?.get?.call(this) ?? "";
      },
    });
    try {
      async function countReads(html: string) {
        reads = 0;
        const { props, onImageFiles } = await wire();
        // No text anywhere, so the walk — had there still been one — would
        // have had to descend the whole tree instead of short-circuiting.
        expect(props.handlePaste({}, { clipboardData: payload([image("a.png")], html) })).toBe(
          true,
        );
        expect(onImageFiles).toHaveBeenCalledTimes(1);
        return reads;
      }
      const depth = 140;
      const wide = '<div><img src="x"></div>'.repeat(400);
      // Independent of depth, independent of breadth, and the same number
      // for both. `wire()` and the paste path touch `textContent` nowhere
      // else, so this counts exactly the payload inspection.
      expect(await countReads("<div>".repeat(depth) + wide + "</div>".repeat(depth))).toBe(1);
      expect(await countReads(wide)).toBe(1);
    } finally {
      if (original) Object.defineProperty(Node.prototype, "textContent", original);
    }
  });

  it("drop: queues the batch, and a drag WITHIN the document is not an upload", async () => {
    const { onImageFiles, props } = await wire();
    const files = [image("a.png"), image("b.png")];
    expect(props.handleDrop({}, { dataTransfer: payload(files) }, null, false)).toBe(true);
    expect(onImageFiles.mock.calls[0]![0]).toHaveLength(2);

    onImageFiles.mockClear();
    // `moved` is an internal drag (moving existing content), not a file drop.
    expect(props.handleDrop({}, { dataTransfer: payload(files) }, null, true)).toBe(false);
    expect(onImageFiles).not.toHaveBeenCalled();
  });

  it("drop: a mixed payload lets the text in too", async () => {
    const { onImageFiles, props } = await wire();
    expect(
      props.handleDrop(
        {},
        { dataTransfer: payload([image("a.png")], "<p>dropped caption</p>") },
        null,
        false,
      ),
    ).toBe(false);
    expect(onImageFiles).toHaveBeenCalledTimes(1);
  });

  it("readonly ignores both entirely", async () => {
    const { onImageFiles, props } = await wire({ readonly: true });
    const files = [image("a.png")];
    expect(props.handlePaste({}, { clipboardData: payload(files) })).toBe(false);
    expect(props.handleDrop({}, { dataTransfer: payload(files) }, null, false)).toBe(false);
    expect(onImageFiles).not.toHaveBeenCalled();
  });
});
