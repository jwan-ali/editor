/**
 */
/**
 * The toolbar's ADVERTISED shortcuts must be real: `SHORTCUTS` feeds the `kbd` chip and
 * `aria-keyshortcuts`, and many rows are StarterKit defaults that an upgrade could change. So each
 * row is pressed on a real editor, and the record is imported, not retyped. See
 * docs/details/editor-keyboard-shortcuts.md §The advertised shortcuts are a claim about somebody else's code.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { Editor } from "@tiptap/core";
import { createClientExtensions } from "./extensions";
import { SHORTCUTS } from "./shortcuts";
import { readSource } from "./testing/read-source";

type KeyList = readonly string[];

/**
 * The record widened to a string-keyed view: the ids this file iterates are
 * `string`s (they come from `DISPATCHED_ELSEWHERE` and `CANONICAL`), and
 * indexing the literal record with one is a type error.
 */
const SHORTCUT_ROWS = SHORTCUTS as Readonly<Record<string, KeyList>>;
type ShortcutId = keyof typeof SHORTCUT_ROWS;

/**
 * The `KeyboardEvent` a browser sends for a row. `keyCode` matters: `prosemirror-keymap` reaches
 * `Ctrl+Shift+S` only through its keyCode fallback. The shifted rows carry the shifted `key`
 * (`Shift+8` is `*`).
 */
/** `keyCode` is legacy and not in `KeyboardEventInit`, so the shape is spelled here. */
type RowKeyEvent = {
  key: string;
  keyCode: number;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

function keyEventFor(keys: KeyList): RowKeyEvent {
  const bare = keys[keys.length - 1]!;
  const shift = keys.includes("Shift");
  const alt = keys.includes("Alt");
  return {
    // `Mod` is `Control` under jsdom.
    key: shift ? (SHIFTED[bare] ?? bare) : bare.toLowerCase(),
    keyCode: KEY_CODES[bare]!,
    ctrlKey: true,
    shiftKey: shift,
    altKey: alt,
  };
}

/** The US-layout glyphs a shift turns each row key into — a browser fact, not a
 * module claim. */
const SHIFTED: Record<string, string> = {
  "8": "*",
  "7": "&",
  "9": "(",
  B: "B",
  S: "S",
  Z: "Z",
  T: "T",
};

/** Legacy `keyCode` per row key — the third prosemirror-keymap lookup path. */
const KEY_CODES: Record<string, number> = {
  Z: 90,
  B: 66,
  I: 73,
  S: 83,
  E: 69,
  K: 75,
  C: 67,
  T: 84,
  F: 70,
  "8": 56,
  "7": 55,
  "9": 57,
  "-": 189,
};

/** The canonical spelling of every row this file presses, written out. */
const CANONICAL: Record<string, RowKeyEvent> = {
  UNDO: { key: "z", keyCode: 90, ctrlKey: true, shiftKey: false, altKey: false },
  REDO: { key: "Z", keyCode: 90, ctrlKey: true, shiftKey: true, altKey: false },
  BOLD: { key: "b", keyCode: 66, ctrlKey: true, shiftKey: false, altKey: false },
  ITALIC: { key: "i", keyCode: 73, ctrlKey: true, shiftKey: false, altKey: false },
  STRIKE: { key: "S", keyCode: 83, ctrlKey: true, shiftKey: true, altKey: false },
  CODE: { key: "e", keyCode: 69, ctrlKey: true, shiftKey: false, altKey: false },
  QUOTE: { key: "B", keyCode: 66, ctrlKey: true, shiftKey: true, altKey: false },
  CODE_BLOCK: { key: "c", keyCode: 67, ctrlKey: true, shiftKey: false, altKey: true },
  BULLET: { key: "*", keyCode: 56, ctrlKey: true, shiftKey: true, altKey: false },
  ORDERED: { key: "&", keyCode: 55, ctrlKey: true, shiftKey: true, altKey: false },
  TASK: { key: "(", keyCode: 57, ctrlKey: true, shiftKey: true, altKey: false },
  DIVIDER: { key: "-", keyCode: 189, ctrlKey: true, shiftKey: false, altKey: true },
};

/**
 * Rows that `mount-editor.ts` dispatches itself, covered in `mount-editor.dom.test.ts`, which is
 * checked below.
 */
const DISPATCHED_ELSEWHERE = ["LINK", "FIND"] as const;

describe("the row → keystroke translation", () => {
  it("splits a row into a key, a legacy code and its modifier flags", () => {
    expect(keyEventFor(["Z"])).toEqual({
      key: "z",
      keyCode: 90,
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
    });
    expect(keyEventFor(["Shift", "Z"])).toEqual({
      key: "Z",
      keyCode: 90,
      ctrlKey: true,
      shiftKey: true,
      altKey: false,
    });
    expect(keyEventFor(["Alt", "C"])).toEqual({
      key: "c",
      keyCode: 67,
      ctrlKey: true,
      shiftKey: false,
      altKey: true,
    });
    expect(keyEventFor(["Alt", "Shift", "T"])).toEqual({
      key: "T",
      keyCode: 84,
      ctrlKey: true,
      shiftKey: true,
      altKey: true,
    });
    // A row is modifiers then the key; checked over every row.
    for (const [id, keys] of Object.entries(SHORTCUT_ROWS)) {
      expect(KEY_CODES, `${id} has no keyCode, so it cannot be pressed here`).toHaveProperty(
        keys[keys.length - 1]!,
      );
    }
  });

  it("reproduces the canonical spelling of every pressed row", () => {
    for (const [id, expected] of Object.entries(CANONICAL)) {
      expect(keyEventFor(SHORTCUT_ROWS[id]!), id).toEqual(expected);
    }
  });
});

describe("every advertised binding actually does something", () => {
  let editor: Editor;

  /** Press the row's keys on the real view and report whether the document
   * changed at all — the floor every specific assertion below also implies. */
  function press(id: ShortcutId): boolean {
    const before = JSON.stringify(editor.getJSON());
    editor.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ...keyEventFor(SHORTCUT_ROWS[id]!),
      } as KeyboardEventInit),
    );
    return JSON.stringify(editor.getJSON()) !== before;
  }

  /**
   * Node types for the block rows: `isActive` answers for the caret, and inserting a divider leaves
   * the caret elsewhere.
   */
  function nodeTypes(): Set<string> {
    const found = new Set<string>();
    type JsonNode = { type?: string; content?: JsonNode[] };
    const walk = (node: JsonNode | undefined) => {
      if (node?.type) found.add(node.type);
      for (const child of node?.content ?? []) walk(child);
    };
    walk(editor.getJSON() as unknown as JsonNode);
    return found;
  }

  /**
   * A caret, not a whole-document selection, which a block toggle would re-wrap instead of
   * unwrapping.
   */
  function caret() {
    editor.commands.setContent("<p>hello world</p>");
    editor.commands.setTextSelection(3);
  }

  /**
   * A row toggles on and off again, leaving the document as it started. A mark needs a range, a
   * block a caret.
   */
  function assertToggles(id: ShortcutId, active: () => boolean, select: () => void = caret) {
    select();
    const before = JSON.stringify(editor.getJSON());
    expect(press(id), `${id} changed nothing`).toBe(true);
    expect(active(), `${id} did not turn it on`).toBe(true);
    expect(press(id), `${id} did not change the document on the way back`).toBe(true);
    expect(active(), `${id} left it on`).toBe(false);
    expect(JSON.stringify(editor.getJSON()), `${id} is not a toggle`).toBe(before);
  }

  beforeAll(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    editor = new Editor({
      extensions: await createClientExtensions({ withSlash: true }),
      content: "<p>hello world</p>",
      element: host,
    });
  }, 30000);

  it("binds the four mark toggles, on and off", () => {
    // A selection, so that `isActive` sees the mark.
    const selectAll = () => {
      caret();
      editor.commands.selectAll();
    };
    for (const [id, mark] of [
      ["BOLD", "bold"],
      ["ITALIC", "italic"],
      ["STRIKE", "strike"],
      ["CODE", "code"],
    ] as const) {
      assertToggles(id, () => editor.isActive(mark), selectAll);
    }
  });

  it("binds the blockquote and code-block toggles", () => {
    assertToggles("QUOTE", () => editor.isActive("blockquote"));
    assertToggles("CODE_BLOCK", () => editor.isActive("codeBlock"));
  });

  it("binds the three list toggles", () => {
    for (const [id, list] of [
      ["BULLET", "bulletList"],
      ["ORDERED", "orderedList"],
      ["TASK", "taskList"],
    ] as const) {
      assertToggles(id, () => nodeTypes().has(list));
    }
  });

  it("binds the divider", () => {
    // The divider inserts and has no "off".
    caret();
    expect(press("DIVIDER")).toBe(true);
    expect(nodeTypes(), "the divider row inserted no horizontalRule").toContain("horizontalRule");
  });

  it("binds undo and redo, in the pair they only work as", () => {
    caret();
    editor.commands.selectAll();
    expect(press("CODE")).toBe(true);
    expect(editor.isActive("code")).toBe(true);
    expect(editor.can().undo()).toBe(true);
    expect(press("UNDO"), "undo changed nothing").toBe(true);
    expect(editor.isActive("code")).toBe(false);
    expect(press("REDO"), "redo changed nothing").toBe(true);
    expect(editor.isActive("code")).toBe(true);
  });

  it("accounts for every row in the table", () => {
    // A new shortcut must be pressed here or listed in `DISPATCHED_ELSEWHERE`, or this fails.
    const covered = [...Object.keys(CANONICAL), ...DISPATCHED_ELSEWHERE];
    expect([...Object.keys(SHORTCUTS)].sort()).toEqual(covered.sort());
  });
});

describe("the rows mount-editor.ts owns", () => {
  /** The chord a row's keys spell to a user, as `mount-editor.ts` guards it. */
  function chordFor(id: ShortcutId): string {
    return "Ctrl+" + SHORTCUT_ROWS[id]!.join("+");
  }

  it("are covered by name in mount-editor.dom.test.ts, not merely claimed to be", () => {
    // The claim that `mount-editor.dom.test.ts` presses these is checked, with the chord derived
    // from the row.
    const source = readSource(resolve(process.cwd(), "src/lib/editor/mount-editor.dom.test.ts"));
    for (const id of DISPATCHED_ELSEWHERE) {
      expect(
        source.includes(chordFor(id)),
        `${id} advertises ${chordFor(id)}, and mount-editor.dom.test.ts presses no test by that name`,
      ).toBe(true);
    }
    // …and the panel each one opens is asserted there too, since "pressed the
    // key" without "opened the thing" is the same shape of claim one level down.
    for (const [id, slot] of [
      ["LINK", "link"],
      ["FIND", "find"],
    ] as const) {
      expect(
        source.includes(`openMenu).toBe('${slot}')`),
        `${id} opens '${slot}' but no test asserts the slot`,
      ).toBe(true);
    }
  });
});
