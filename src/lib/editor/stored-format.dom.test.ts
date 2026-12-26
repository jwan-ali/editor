/**
 * @vitest-environment jsdom
 */
// The stored format, pinned. Apps hold documents written in it, so a failure here (from an
// edit or a tiptap upgrade) can mean stored documents stop loading or change on their next
// save. Change these expectations only on purpose: a removed or renamed node, mark or
// attribute needs a migration for stored documents, and every change goes in CHANGELOG.md.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getSchema } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkStoredContent } from "./content";
import { createClientExtensions, createImportExtensions } from "./extensions";
import ModeHost from "./testing/ModeHost.svelte";
import type { EditorHandle } from "./types";

/** A document using every node, mark and attribute, exactly as the editor saves it. */
const STORED = JSON.stringify(
  JSON.parse(readFileSync(join(__dirname, "testing/stored-format.json"), "utf8")),
);

type Stored = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: Stored[];
  marks?: Stored[];
  text?: string;
};

type Spec = Record<string, { default?: unknown }> | undefined;
const defaults = (attrs: Spec) =>
  Object.fromEntries(
    Object.entries(attrs ?? {}).map(([name, spec]) => [
      name,
      "default" in spec ? spec.default : "(required)",
    ]),
  );

/** What of a schema decides whether stored JSON loads, and what it saves as. */
function format(schema: Schema) {
  return {
    nodes: Object.fromEntries(
      Object.values(schema.nodes).map(({ name, spec }) => {
        const { content, group, marks, inline } = spec;
        return [name, { content, group, marks, inline, attrs: defaults(spec.attrs) }];
      }),
    ),
    // In rank order, which is the order a text's marks are saved in.
    marks: Object.values(schema.marks).map(({ name, spec }) => ({
      name,
      excludes: spec.excludes,
      attrs: defaults(spec.attrs),
    })),
  };
}

const cellAttrs = { colspan: 1, rowspan: 1, colwidth: null, align: null };
const list = { content: "listItem+", group: "block list" };
const item = { content: "paragraph block*" };
const cell = { content: "block+", attrs: cellAttrs };

const FORMAT = {
  nodes: {
    doc: { content: "block+", attrs: {} },
    text: { group: "inline", attrs: {} },
    paragraph: { content: "inline*", group: "block", attrs: { textAlign: null } },
    heading: { content: "inline*", group: "block", attrs: { textAlign: null, level: 1 } },
    blockquote: { content: "block+", group: "block", attrs: {} },
    bulletList: { ...list, attrs: {} },
    orderedList: { ...list, attrs: { start: 1, type: null } },
    listItem: { ...item, attrs: {} },
    taskList: { content: "taskItem+", group: "block list", attrs: {} },
    taskItem: { ...item, attrs: { checked: false } },
    codeBlock: { content: "text*", group: "block", marks: "", attrs: { language: null } },
    horizontalRule: { group: "block", attrs: {} },
    hardBreak: { group: "inline", inline: true, attrs: {} },
    image: {
      group: "block",
      inline: false,
      attrs: { src: null, alt: null, title: null, width: null, height: null },
    },
    table: { content: "tableRow+", group: "block", attrs: {} },
    tableRow: { content: "(tableCell | tableHeader)*", attrs: {} },
    tableCell: cell,
    tableHeader: cell,
  },
  marks: [
    {
      name: "link",
      attrs: {
        href: null,
        target: "_blank",
        rel: "noopener noreferrer nofollow",
        class: null,
        title: null,
      },
    },
    { name: "textStyle", attrs: { color: null } },
    { name: "bold", attrs: {} },
    { name: "code", excludes: "_", attrs: {} },
    { name: "italic", attrs: {} },
    { name: "strike", attrs: {} },
    { name: "underline", attrs: {} },
    { name: "highlight", attrs: { color: null } },
  ],
};

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function open(initialValue: string) {
  let handle: EditorHandle | undefined;
  const oncontenterror = vi.fn();
  const target = document.createElement("div");
  document.body.appendChild(target);
  const onready = (ready: EditorHandle) => (handle = ready);
  const host = mount(ModeHost, {
    target,
    props: { initial: { initialValue, oncontenterror, onready } },
  });
  await vi.waitFor(() => expect(handle).toBeDefined(), { timeout: 20_000 });
  flushSync();
  closers.push(async () => {
    await unmount(host);
    target.remove();
  });
  return { handle: handle!, oncontenterror };
}

describe("the stored schema", () => {
  it("is the pinned one on a server", async () => {
    const schema = getSchema(await createImportExtensions());
    expect(format(schema)).toEqual(FORMAT);
    expect(Object.keys(schema.marks)).toEqual(FORMAT.marks.map((mark) => mark.name));
  });

  // With and without a code block to highlight, which picks the code block extension.
  it.each(["```", "text"])("is the same one in the editor (%s)", async (initialContent) => {
    const extensions = await createClientExtensions({ withSlash: true, initialContent });
    expect(format(getSchema(extensions))).toEqual(FORMAT);
  });
});

describe("a stored document", () => {
  it("covers every node, mark and attribute", () => {
    const seen = new Map<string, Set<string>>();
    const walk = ({ type, attrs, content, marks }: Stored) => {
      const names = seen.get(type) ?? new Set<string>();
      seen.set(type, names);
      for (const [name, value] of Object.entries(attrs ?? {})) if (value !== null) names.add(name);
      for (const child of [...(content ?? []), ...(marks ?? [])]) walk(child);
    };
    walk(JSON.parse(STORED));

    const all = [
      ...Object.entries(FORMAT.nodes),
      ...FORMAT.marks.map((mark) => [mark.name, mark] as const),
    ];
    for (const [type, { attrs }] of all) {
      expect([...(seen.get(type) ?? [`no ${type}`])].sort(), type).toEqual(
        Object.keys(attrs).sort(),
      );
    }
  });

  it("loads at mount and saves unchanged", async () => {
    const { handle, oncontenterror } = await open(STORED);
    expect(oncontenterror).not.toHaveBeenCalled();
    expect(handle.getValue()).toBe(STORED);
    expect(await checkStoredContent(STORED)).toBeNull();
  });

  it("loads through setValue and saves unchanged", async () => {
    const { handle, oncontenterror } = await open("");
    handle.setValue(STORED);
    flushSync();
    expect(oncontenterror).not.toHaveBeenCalled();
    expect(handle.getValue()).toBe(STORED);
  });

  // Written before an attribute existed, or by a server that leaves defaults out.
  it("loads with every optional attribute left out", async () => {
    // What stays is what the node or mark is nothing without.
    const kept: Record<string, string> = { image: "src", link: "href" };
    const bare = ({ type, attrs, content, marks, text }: Stored): Stored => ({
      type,
      ...(kept[type] ? { attrs: { [kept[type]]: attrs![kept[type]] } } : {}),
      ...(content ? { content: content.map(bare) } : {}),
      ...(marks ? { marks: marks.map(bare) } : {}),
      ...(text ? { text } : {}),
    });
    const stored = JSON.stringify(bare(JSON.parse(STORED)));
    const { handle, oncontenterror } = await open(stored);
    expect(oncontenterror).not.toHaveBeenCalled();
    expect(await checkStoredContent(stored)).toBeNull();
    expect(handle.getValue()).toContain("all marks");
  });
});
