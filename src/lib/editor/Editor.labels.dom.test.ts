// Every `labels` key gets a marker, then the editor's surfaces are opened: whatever is left once the
// markers are taken out must not be English. The keys come from the `EditorLabels` type, so a new
// one is marked without touching this test.
import type { Editor as TiptapEditor } from "@tiptap/core";
import { flushSync, mount, unmount } from "svelte";
import { resolve } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import ModeHost from "./testing/ModeHost.svelte";
import { blankSourceComments, moduleSources } from "./testing/fence-blank";
import type { EditorHandle, EditorLabels, EditorProps } from "./types";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** `EditorLabels` with `«path»` as every string, and returned by every function. */
function markedLabels(): EditorLabels {
  const file = resolve("src/lib/editor/types.ts");
  const program = ts.createProgram([file], {
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(file)!;
  const declared = checker
    .getExportsOfModule(checker.getSymbolAtLocation(source)!)
    .find((symbol) => symbol.name === "EditorLabels")!;

  const marked = (type: ts.Type, path: string): unknown => {
    const value = checker.getNonNullableType(type);
    if (value.getCallSignatures().length) return () => `«${path}»`;
    if (value.flags & ts.TypeFlags.String) return `«${path}»`;
    // Search words are never shown.
    if (checker.isArrayType(value)) return [];
    return Object.fromEntries(
      checker
        .getPropertiesOfType(value)
        .map((property) => [
          property.name,
          marked(
            checker.getTypeOfSymbolAtLocation(property, source),
            path ? `${path}.${property.name}` : property.name,
          ),
        ]),
    );
  };
  return marked(checker.getDeclaredTypeOfSymbol(declared), "") as EditorLabels;
}

const text = (value: string) => ({ type: "text", text: value });
const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });
const cell = (value: string) => ({ type: "tableCell", content: [paragraph(text(value))] });

const DOCUMENT = JSON.stringify({
  type: "doc",
  content: [
    paragraph(text("alpha "), {
      ...text("beta"),
      marks: [{ type: "link", attrs: { href: "https://example.com" } }],
    }),
    { type: "codeBlock", attrs: { language: null }, content: [text("gamma")] },
    {
      type: "table",
      content: [
        { type: "tableRow", content: [cell("delta"), cell("epsilon")] },
        { type: "tableRow", content: [cell("zeta"), cell("eta")] },
      ],
    },
    { type: "image", attrs: { src: "https://example.com/a.png", alt: "theta" } },
    { type: "paragraph" },
  ],
});

const NAMED = [
  "aria-label",
  "aria-roledescription",
  "aria-valuetext",
  "data-tip",
  "placeholder",
  "title",
];

/** Every string on screen or announced, the document's own text aside. */
function collect(into: Set<string>) {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement!;
    const written = parent.closest(".tiptap p, .tiptap code, style, script");
    if (!written && node.textContent!.trim()) into.add(node.textContent!.trim());
  }
  for (const element of document.body.querySelectorAll("*")) {
    for (const name of NAMED) {
      const value = element.getAttribute(name)?.trim();
      if (value) into.add(value);
    }
  }
}

const pause = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

/** Opens what can be opened and returns every string met on the way. */
async function walk(labels: EditorLabels) {
  let handle!: EditorHandle;
  const target = document.body.appendChild(document.createElement("div"));
  const initial: EditorProps = {
    labels,
    initialValue: DOCUMENT,
    uploadUrl: "/upload",
    onready: (value) => (handle = value),
  };
  const host = mount(ModeHost, { target, props: { initial } });
  closers.push(async () => {
    await unmount(host);
    target.remove();
  });
  await vi.waitFor(() => expect(handle).toBeDefined(), { timeout: 20_000 });
  flushSync();
  const surface = target.querySelector(".tiptap") as HTMLElement & { editor: TiptapEditor };
  const editor = surface.editor;
  const seen = new Set<string>();
  const look = async () => {
    await pause();
    flushSync();
    collect(seen);
  };
  const press = (on: Element, key: string, modifiers: KeyboardEventInit = {}) =>
    on.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...modifiers }));
  const escape = () => press(document.activeElement ?? document.body, "Escape");
  const positionOf = (word: string) => {
    let at = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text!.startsWith(word)) at = pos;
    });
    return at;
  };
  const caret = (from: number, to = from) => {
    editor.commands.focus();
    editor.commands.setTextSelection({ from, to });
    flushSync();
  };

  await look();

  // Each toolbar panel.
  const triggers = () => [
    ...target.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button[aria-haspopup]'),
  ];
  for (let index = 0; index < triggers().length; index++) {
    caret(positionOf("alpha"), positionOf("alpha") + 3);
    triggers()[index]!.click();
    await look();
    escape();
    await pause();
  }

  // The bubble over text and over an image, and the link preview.
  caret(positionOf("alpha"), positionOf("alpha") + 3);
  press(surface, "F10", { shiftKey: true });
  await look();
  escape();
  caret(positionOf("beta") + 1);
  await look();
  press(surface, "F10", { shiftKey: true });
  await look();
  escape();
  let image = 0;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "image") image = pos;
  });
  editor.commands.focus();
  editor.commands.setNodeSelection(image);
  press(surface, "F10", { shiftKey: true });
  await look();
  escape();

  // The table: its bubble, then its handles.
  caret(positionOf("delta"));
  await look();
  press(surface, "F10", { shiftKey: true });
  await look();
  escape();
  caret(positionOf("delta"));
  press(surface, "t", { altKey: true, shiftKey: true, code: "KeyT" });
  await look();
  for (const handleButton of document.querySelectorAll<HTMLButtonElement>(".tbl-handle")) {
    handleButton.click();
    await look();
    escape();
    await pause();
  }

  // The code language menu.
  target.querySelector<HTMLButtonElement>(".code-lang-btn")!.click();
  await look();
  escape();

  // Find, with a pattern that is not one.
  caret(positionOf("alpha"));
  press(surface, "f", { ctrlKey: true });
  await look();
  for (const toggle of document.querySelectorAll<HTMLButtonElement>("[aria-pressed='false']")) {
    if (toggle.closest('[role="dialog"], [role="search"]')) toggle.click();
  }
  const search = document.querySelector<HTMLInputElement>(
    '[role="dialog"] input, [role="search"] input',
  );
  if (search) {
    search.value = "(";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await pause(400);
    await look();
  }
  escape();

  // The slash menu, full and empty.
  caret(editor.state.doc.content.size - 1);
  editor.view.dispatch(editor.state.tr.insertText("/"));
  await vi.waitFor(() => expect(document.querySelector(".sc-item")).toBeTruthy());
  await look();
  editor.view.dispatch(editor.state.tr.insertText("qqqq"));
  await pause(200);
  await look();
  escape();

  // A refused image, and a failed upload.
  await handle.insertImage(new File(["x"], "a.txt", { type: "text/plain" }));
  await look();
  return seen;
}

/** What stays as it is in any language: the document, shortcuts, code languages, numbers. */
const KEPT = [
  /«[^»]*»/g,
  /\b(?:alpha|beta|gamma|delta|epsilon|zeta|eta|theta|qqqq)\b/g,
  /https:\/\/example\.com\S*/g,
  /(?:(?:Ctrl|Alt|Shift|Cmd|Mod)\+|[⌘⌥⇧])+\S+/g,
];

describe("labels", () => {
  it("reach every string the editor shows", { timeout: 90_000 }, async () => {
    const { buildLanguageOptions } = await import("./code-languages");
    const { createLowlight, common } = await import("lowlight");
    const languages = new Set(
      // The last three load in the background.
      buildLanguageOptions([
        ...createLowlight(common).listLanguages(),
        "dockerfile",
        "nginx",
        "powershell",
      ]).map((option) => option.label),
    );
    const seen = await walk(markedLabels());

    const english = [...seen].filter(
      (value) =>
        !languages.has(value) &&
        /\p{L}{2,}/u.test(KEPT.reduce((rest, pattern) => rest.replace(pattern, ""), value)),
    );
    expect(english).toEqual([]);

    // The walk has to get there for the check above to mean anything.
    const keys = [...seen].join("\n");
    for (const key of [
      "toolbarActions.bold",
      "blockTypes.heading1",
      "colors.lightRed",
      "menuActions.editLink",
      "menuActions.addRowBefore",
      "commands.table.label",
      "codeBlock.language",
      "messages.slashEmpty",
      "messages.notAnImage",
      "findControls",
    ]) {
      expect(keys).toContain(`«${key}`);
    }
  });

  it("show a change made after mount, in the code block too", { timeout: 30_000 }, async () => {
    let handle: EditorHandle | undefined;
    const target = document.body.appendChild(document.createElement("div"));
    const initial: EditorProps = { initialValue: DOCUMENT, onready: (value) => (handle = value) };
    const host = mount(ModeHost, { target, props: { initial } });
    closers.push(async () => {
      await unmount(host);
      target.remove();
    });
    await vi.waitFor(() => expect(handle).toBeDefined(), { timeout: 20_000 });
    const picker = () => target.querySelector(".code-lang-btn")!.getAttribute("aria-label");
    const surface = () => target.querySelector(".tiptap")!.getAttribute("aria-label");
    expect(picker()).toBe("Code language: auto");

    host.set({
      labels: {
        codeBlock: { language: "Sprache", auto: "automatisch" },
        messages: { editorLabel: "Texteditor" },
      },
    });
    flushSync();
    expect(picker()).toBe("Sprache: automatisch");
    expect(surface()).toBe("Texteditor");
  });

  it.each(["messages.ts", "names.ts"])("are read through %s, never from the constants", (rel) => {
    const sources = moduleSources(["ts", "svelte"], { includeServer: false });
    const table = sources.find((file) => file.rel === rel)!.source;
    const imported = table.match(/import \{([^}]*)\} from '\.\/constants\.js'/)![1]!.match(/\w+/g)!;
    const elsewhere = sources
      // `types.ts` derives the label ids from the defaults, as types only.
      .filter((file) => ![rel, "constants.ts", "types.ts"].includes(file.rel))
      .flatMap((file) => {
        // A re-export hands the function to apps; the editor itself does not read it there.
        const code = blankSourceComments(file.source).replace(/export \{[^}]*\} from [^;]*;/g, "");
        return imported
          .filter((name) => new RegExp(`\\b${name}\\b`).test(code))
          .map((name) => `${file.rel}: ${name}`);
      });
    expect(elsewhere).toEqual([]);
  });
});
