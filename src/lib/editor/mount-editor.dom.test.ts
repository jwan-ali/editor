/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Editor as TiptapEditor } from "@tiptap/core";
import { Schema } from "@tiptap/pm/model";

// `wireEditorInstance` imports the tiptap graph dynamically, so the stubs are installed with
// `vi.doMock` before it resolves.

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
import { resetWarnOnceLedger } from "./warn-once";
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
import { createTestFindState } from "./testing/find-state";
import { idleMountDeps } from "./testing/idle-mount-deps";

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
    refresh: vi.fn(),
    blockSelectionMenu: vi.fn(),
    clearSelectionBlock: vi.fn(),
    link: { open: false },
    imageAlt: { open: false },
    close: vi.fn(),
    dropDocument: vi.fn(),
    onWindowPointerMove: vi.fn(),
    onDocPointerDown: vi.fn(),
    open: vi.fn(),
    openTableMenu: vi.fn(() => false),
    focus: vi.fn(async () => undefined),
    shouldKeepOpenOnBlur: false,
  };
  // The mount path coalesces bubble and toolbar refreshes into one frame; the states' own
  // coalescers are tested with the states.
  const toolbar = { refreshToolbar: vi.fn() };
  const find = createTestFindState({
    getEditor: () => null,
    getContainerEl: () => null,
    getReadonly: () => false,
    panel,
  });
  return {
    ...idleMountDeps(),
    getReadonly: () => readonly as boolean,
    getMenus: () => ({ enabled: true }) as never,
    containerEl,
    wrapEl: containerEl,
    panel,
    bubble: ctx as never,
    toolbar: toolbar as never,
    find,
    onReady: vi.fn(),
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

/** The id stamped on this editor's view DOM, read off the stub: the counter is module-private. */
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

  // Svelte delegates `keydown`, so a surface's handler runs AFTER this module's listener on
  // `.tiptap-wrap`, and `defaultPrevented` is still false there. Ownership of an Escape is
  // therefore read from the DOM: a key aimed inside the bubble or the panel is theirs.
  it("Escape aimed inside the bubble is the bubble's to answer, not the editor's", async () => {
    const deps = makeDeps();
    const bubbleEl = document.createElement("div");
    const input = document.createElement("input");
    bubbleEl.appendChild(input);
    deps.containerEl.appendChild(bubbleEl);
    (deps.bubble as { el: HTMLElement | null }).el = bubbleEl;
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

  // The Escape arm is scoped: in readonly the listener is on `document`, so an Escape from anywhere
  // on the page would otherwise close this editor's surfaces. One from inside the editor still
  // works. See docs/details/editor-keyboard.md § "`mount-keyboard.ts` keydown".
  it("a composing keystroke does not reach any of the editor keydown arms", async () => {
    // `editorKeydown` is not bound to the ProseMirror view, so it guards against composition
    // itself: its arms `preventDefault()` and would eat a keystroke mid-word.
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
      // An unprevented event is the proof that the arm did not run.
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
      refresh: ReturnType<typeof vi.fn>;
      focus: ReturnType<typeof vi.fn>;
    };
    expect(bubble.refresh).toHaveBeenCalled();
    expect(bubble.focus).toHaveBeenCalled();
  });

  it("Alt+Shift+T opens the table bubble from the document", async () => {
    // The handler tests `altKey && shiftKey` and not `ctrlKey`, so the press
    // works with the platform modifier and without it.
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const bubble = deps.bubble as unknown as {
      openTableMenu: ReturnType<typeof vi.fn>;
      focus: ReturnType<typeof vi.fn>;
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
    const bubble = deps.bubble as unknown as { open: ReturnType<typeof vi.fn> };
    expect(bubble.open).toHaveBeenCalledWith("image", image);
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
    // In edit mode the listener is on the wrapper, which contains the find bar and the link form,
    // so the shortcut must not fire from a field.
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const bubble = deps.bubble as unknown as {
      openTableMenu: ReturnType<typeof vi.fn>;
      focus: ReturnType<typeof vi.fn>;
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
      refresh: ReturnType<typeof vi.fn>;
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
    expect(bubble.refresh).toHaveBeenCalledTimes(expected.refreshed);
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
    const bubble = deps.bubble as unknown as { refresh: ReturnType<typeof vi.fn> };
    expect(bubble.refresh).not.toHaveBeenCalled();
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
    // Stamped as `CodeLanguageMenu` does it. Without the owner attribute this would test the other
    // branch.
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
    // A menu with no owner attribute (its trigger had no `.tiptap` ancestor) is claimed by NO
    // editor: the guard is `owner !== editorOwnerId`. Claiming it would open a find bar in every
    // editor on the page.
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
    // Chrome focuses the code block's scroller on a press before handing focus back; that blur must
    // not count as an outside press, or the selection bubble opens mid-drag.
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
    const ctx = deps.bubble as unknown as { refresh: ReturnType<typeof vi.fn> };
    // The shared scheduler — not the states' own deferreds — owns both paths.
    expect(transactionHandlers).toHaveLength(2); // scheduleUiRefresh + find.sync
    expect(selectionHandlers).toHaveLength(1); // merged suppression reset + scheduleUiRefresh
    ctx.refresh.mockClear();
    for (const h of [...transactionHandlers.slice(0, 1), ...selectionHandlers.slice(0, 1)]) h();
    expect(ctx.refresh).not.toHaveBeenCalled();
    expect(toolbar.refreshToolbar).not.toHaveBeenCalled();
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    expect(ctx.refresh).toHaveBeenCalledTimes(1);
    expect(toolbar.refreshToolbar).toHaveBeenCalledTimes(1);
  });

  it("teardown cancels a queued refresh frame", async () => {
    const deps = makeDeps();
    const inst = await trackedWireEditorInstance(deps);
    const calls = editorStub.on.mock.calls as [string, () => void][];
    const schedule = calls.filter(([t]) => t === "transaction").map(([, h]) => h)[0]!;
    schedule();
    inst!.teardown();
    const ctx = deps.bubble as unknown as { refresh: ReturnType<typeof vi.fn> };
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    expect(ctx.refresh).not.toHaveBeenCalled();
  });

  it("readonly handleClick tolerates a non-Element target and opens the bubble for links", async () => {
    const deps = makeDeps({ readonly: true });
    await trackedWireEditorInstance(deps);
    const props = editorStub.opts.editorProps as {
      handleClick: (view: unknown, pos: unknown, event: MouseEvent) => boolean;
    };
    const ctx = deps.bubble as unknown as { open: ReturnType<typeof vi.fn> };
    // Text-node target (no `closest`): no throw, no bubble.
    const textEvent = {
      target: document.createTextNode("x"),
      preventDefault: vi.fn(),
    } as unknown as MouseEvent;
    expect(props.handleClick({}, {}, textEvent)).toBe(false);
    expect(ctx.open).not.toHaveBeenCalled();
    // Link target: bubble opens instead of navigating.
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    const linkEvent = { target: link, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(props.handleClick({}, {}, linkEvent)).toBe(true);
    expect(ctx.open).toHaveBeenCalledWith("link", link);
  });

  it("repairs a pasted or dropped table before it reaches the document", async () => {
    await trackedWireEditorInstance(makeDeps());
    const props = editorStub.opts.editorProps as { transformPasted: unknown };
    expect(props.transformPasted).toBe(repairPastedSlice);
  });

  it("a touch tap opens the bubble without also following the link", async () => {
    // A tap needs a guard on the CLICK: `preventDefault()` on `pointerup` does not stop the compat
    // click from navigating. The `await` between the two calls is the microtask a browser runs
    // between dispatches, and is part of the assertion (audit lesson §2).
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
    const ctx = deps.bubble as unknown as { open: ReturnType<typeof vi.fn> };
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
    expect(ctx.open).toHaveBeenCalledWith("link", link);

    // The microtask between `pointerup` and the compat click.
    await Promise.resolve();

    // The MOUSEUP — where ProseMirror delivers `handleClick`. The tap's
    // claim is what it matches, and the bubble is already open.
    const mouseUp = { target: link, detail: 1, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(props.handleClick({}, {}, mouseUp)).toBe(true);
    expect(ctx.open, "the tap already opened it").toHaveBeenCalledTimes(1);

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
    // A keyboard activation sends a `click` with no mouseup, so `handleClick` never sees it. In
    // readonly the bubble is the only link affordance, so the click is guarded.
    const deps = makeDeps({ readonly: true });
    await trackedWireEditorInstance(deps);
    const props = editorStub.opts.editorProps as {
      handleDOMEvents: { click: (view: unknown, event: MouseEvent) => boolean };
    };
    const ctx = deps.bubble as unknown as { open: ReturnType<typeof vi.fn> };
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    deps.containerEl?.appendChild(link);
    // `detail: 0` is the keyboard-activation signature.
    const click = { target: link, detail: 0, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(props.handleDOMEvents.click({}, click)).toBe(true);
    expect(click.preventDefault, "the navigation was cancelled").toHaveBeenCalled();
    expect(ctx.open).toHaveBeenCalledWith("link", link);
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
    const ctx = deps.bubble as unknown as { open: ReturnType<typeof vi.fn> };
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    deps.containerEl?.appendChild(link);
    const click = { target: link, detail: 0, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(props.handleDOMEvents.click({}, click)).toBe(false);
    expect(click.preventDefault).not.toHaveBeenCalled();
    expect(ctx.open).not.toHaveBeenCalled();
  });

  it("a new gesture clears a one-shot guard whose click never arrived", async () => {
    // A cancelled gesture leaves the claim set. The next `pointerdown` resets it, not a timer,
    // which could let it outlive its click.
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
    // The tap path checks `menus.enabled` too.
    const deps = makeDeps({ getMenus: () => ({ enabled: false }) as never });
    await trackedWireEditorInstance(deps);
    const props = editorStub.opts.editorProps as {
      handleDOMEvents: {
        pointerup: (view: unknown, event: Event) => boolean;
        click: (view: unknown, event: MouseEvent) => boolean;
      };
      handleClick: (view: unknown, pos: unknown, event: MouseEvent) => boolean;
    };
    const ctx = deps.bubble as unknown as { open: ReturnType<typeof vi.fn> };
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
    expect(ctx.open).not.toHaveBeenCalled();
  });

  it("a linked image opens the LINK bubble on touch AND on click", async () => {
    // A tap and a click on a linked image resolve the same target, the link.
    const deps = makeDeps();
    await trackedWireEditorInstance(deps);
    const props = editorStub.opts.editorProps as {
      handleDOMEvents: {
        pointerup: (view: unknown, event: Event) => boolean;
        click: (view: unknown, event: MouseEvent) => boolean;
      };
      handleClick: (view: unknown, pos: unknown, event: MouseEvent) => boolean;
    };
    const ctx = deps.bubble as unknown as { open: ReturnType<typeof vi.fn> };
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
    expect(ctx.open).toHaveBeenLastCalledWith("link", link);
    // The synthesized click is swallowed by the claim.
    const click = { target: img, detail: 1, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(props.handleDOMEvents.click({}, click)).toBe(true);
    expect(ctx.open).toHaveBeenCalledTimes(1);
  });

  it("a linked image opens the LINK bubble on a plain mouse click", async () => {
    // The click path, in readonly, since in edit mode a mouse press belongs to the caret.
    const deps = makeDeps({ readonly: true });
    await trackedWireEditorInstance(deps);
    const props = editorStub.opts.editorProps as {
      handleDOMEvents: { click: (view: unknown, event: MouseEvent) => boolean };
      handleClick: (view: unknown, pos: unknown, event: MouseEvent) => boolean;
    };
    const ctx = deps.bubble as unknown as { open: ReturnType<typeof vi.fn> };
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    const img = document.createElement("img");
    img.setAttribute("src", "/a.png");
    link.appendChild(img);
    deps.containerEl?.appendChild(link);
    const click = { target: img, detail: 1, preventDefault: vi.fn() } as unknown as MouseEvent;
    expect(props.handleClick({}, {}, click)).toBe(true);
    expect(ctx.open).toHaveBeenCalledWith("link", link);
    // …and the click that follows is swallowed, so the page does not
    // navigate away from the bubble that just opened.
    expect(props.handleDOMEvents.click({}, click)).toBe(true);
  });

  it("the ContextMenu key is scoped to the container and ignores the pointer config", async () => {
    // The keyboard route binds to `document` in readonly, so its target must be inside the
    // container, and it has no press-section gate, or a hover-only bubble would be unreachable
    // without a pointer. The chrome case needs a working `view.domAtPos`, or the selection fallback
    // is never reached and the test proves nothing.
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
      open: ReturnType<typeof vi.fn>;
      refresh: ReturnType<typeof vi.fn>;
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
    expect(ctx.open).not.toHaveBeenCalled();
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
    expect(ctx.open).toHaveBeenCalledWith("link", link);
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
    // Some webviews send no compat click. The next `pointerdown` releases the claim, not a timer.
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
    // The later click's own `pointerdown` releases the stale claim.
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
    // A throwing `onReady` is the host's error, not a failed mount: it is logged and the editor
    // stays.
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
  // The clipboard contract: `imageFiles`, mixed payloads and `hasTextPayload`, driven through the
  // props `handleClick` uses. See docs/details/editor-clipboard.md § "Paste and drop".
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
    const uploadAndInsert = vi.spyOn(deps.uploads, "uploadAndInsert");
    await trackedWireEditorInstance(deps);
    return {
      deps,
      uploadAndInsert,
      props: editorStub.opts.editorProps as EditorProps,
    };
  }

  it("queues EVERY image in the batch, not just the first", async () => {
    // One lock for the batch, so all files have to be handed over at once.
    const { uploadAndInsert, props } = await wire();
    const files = [image("a.png"), image("b.png"), image("c.png")];
    const handled = props.handlePaste({}, { clipboardData: payload(files) });
    expect(handled).toBe(true);
    expect(uploadAndInsert).toHaveBeenCalledTimes(1);
    expect(uploadAndInsert.mock.calls[0]![0]).toHaveLength(3);
  });

  it("accepts an empty file.type (the server sniffs; the client check is UX-only)", async () => {
    const { uploadAndInsert, props } = await wire();
    const handled = props.handlePaste(
      {},
      { clipboardData: payload([new File(["x"], "no-type.png", { type: "" })]) },
    );
    expect(handled).toBe(true);
    expect(uploadAndInsert).toHaveBeenCalledTimes(1);
  });

  it("ignores non-image files and defers to the default paste", async () => {
    const { uploadAndInsert, props } = await wire();
    const pdf = new File(["x"], "doc.pdf", { type: "application/pdf" });
    expect(props.handlePaste({}, { clipboardData: payload([pdf]) })).toBe(false);
    expect(uploadAndInsert).not.toHaveBeenCalled();
  });

  it("lets a MIXED payload insert its text (uploads queued, text not swallowed)", async () => {
    const { uploadAndInsert, props } = await wire();
    // `false` = "not handled", so ProseMirror performs the default paste and
    // the copied text lands in the document.
    const handled = props.handlePaste(
      {},
      { clipboardData: payload([image("shot.png")], "<p>caption</p>", "caption") },
    );
    expect(handled).toBe(false);
    // …and the upload is STILL queued, which is the half that matters.
    expect(uploadAndInsert).toHaveBeenCalledTimes(1);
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
    // One case: the check is a single `textContent` read, so depth cannot change the answer. Depth
    // 2000 is 20 times the walk cap and affordable; jsdom's parse grows superlinearly with nesting.
    const { uploadAndInsert, props } = await wire();
    const deep = `${"<div>".repeat(2000)}deep text${"</div>".repeat(2000)}`;
    // Text found ⇒ mixed payload ⇒ default paste still runs. (`body`'s own
    // `textContent` sees the whole subtree, so this returns on the first
    // node — the point here is that it does not throw.)
    expect(props.handlePaste({}, { clipboardData: payload([image("a.png")], deep) })).toBe(false);
    expect(uploadAndInsert).toHaveBeenCalledTimes(1);
  });

  it("costs ONE textContent read whatever the payload, in DEPTH and in BREADTH", async () => {
    // The read count is exactly 1, for a deep AND wide payload. Breadth is the cheap way to make an
    // attacker's payload expensive, and a per-node walk would read once per node.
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
        const { props, uploadAndInsert } = await wire();
        // No text anywhere, so a walk would have to visit the whole tree.
        expect(props.handlePaste({}, { clipboardData: payload([image("a.png")], html) })).toBe(
          true,
        );
        expect(uploadAndInsert).toHaveBeenCalledTimes(1);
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
    const { uploadAndInsert, props } = await wire();
    const files = [image("a.png"), image("b.png")];
    expect(props.handleDrop({}, { dataTransfer: payload(files) }, null, false)).toBe(true);
    expect(uploadAndInsert.mock.calls[0]![0]).toHaveLength(2);

    uploadAndInsert.mockClear();
    // `moved` is an internal drag (moving existing content), not a file drop.
    expect(props.handleDrop({}, { dataTransfer: payload(files) }, null, true)).toBe(false);
    expect(uploadAndInsert).not.toHaveBeenCalled();
  });

  it("drop: a mixed payload lets the text in too", async () => {
    const { uploadAndInsert, props } = await wire();
    expect(
      props.handleDrop(
        {},
        { dataTransfer: payload([image("a.png")], "<p>dropped caption</p>") },
        null,
        false,
      ),
    ).toBe(false);
    expect(uploadAndInsert).toHaveBeenCalledTimes(1);
  });

  it("readonly ignores both entirely", async () => {
    const { uploadAndInsert, props } = await wire({ readonly: true });
    const files = [image("a.png")];
    expect(props.handlePaste({}, { clipboardData: payload(files) })).toBe(false);
    expect(props.handleDrop({}, { dataTransfer: payload(files) }, null, false)).toBe(false);
    expect(uploadAndInsert).not.toHaveBeenCalled();
  });
});
