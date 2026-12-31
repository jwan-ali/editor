/**
 */
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { filterCommands, slashCommands, type SlashCommandItem } from "./slash-command.svelte";
import { BLOCK_TYPES } from "./state/toolbar.svelte";

// Icons are stubbed, since only filtering is exercised. Each name is its own stable object, because
// a test below binds a heading level to its icon by identity. The list is inside the factory
// because `vi.mock` is hoisted.
vi.mock("@lucide/svelte", () => {
  const stubs = new Map<string, { __icon: string }>();
  const stub = (name: string) => {
    let value = stubs.get(name);
    if (!value) {
      value = { __icon: name };
      stubs.set(name, value);
    }
    return value;
  };
  for (const name of [
    "Heading1",
    "Heading2",
    "Heading3",
    "Heading4",
    "Image",
    "List",
    "ListChecks",
    "ListOrdered",
    "Minus",
    "Quote",
    "SquareCode",
    "Table2",
    "Text",
    "Type",
    "AlignCenter",
    "AlignJustify",
    "AlignLeft",
    "AlignRight",
  ]) {
    stub(name);
  }
  return new Proxy(
    {},
    {
      get: (_target, prop) => (typeof prop === "string" ? stub(prop) : undefined),
      has: () => true,
    },
  );
});
vi.mock("./components/SlashCommandList.svelte", () => ({ default: {} }));
import { readSource } from "./testing/read-source";

const items: SlashCommandItem[] = [
  {
    title: "Heading 1",
    description: "Large section heading",
    keywords: ["h1", "title"],
    command: () => {},
  },
  {
    title: "Bullet list",
    description: "Unordered list",
    keywords: ["ul", "list"],
    command: () => {},
  },
  { title: "Divider", description: "Horizontal rule", keywords: ["hr"], command: () => {} },
];

describe("filterCommands", () => {
  it("returns everything for a blank query", () => {
    expect(filterCommands(items, "")).toHaveLength(3);
    expect(filterCommands(items, "   ")).toHaveLength(3);
  });

  it("matches titles case-insensitively", () => {
    expect(filterCommands(items, "heading").map((i) => i.title)).toEqual(["Heading 1"]);
  });

  it("matches descriptions", () => {
    expect(filterCommands(items, "horizontal")).toEqual([items[2]]);
  });

  it("matches keywords", () => {
    // Keywords that cannot also appear as substrings of another item's
    // title/description ('ul' would hit Divider's "Horizontal rule").
    expect(filterCommands(items, "h1").map((i) => i.title)).toEqual(["Heading 1"]);
    expect(filterCommands(items, "hr").map((i) => i.title)).toEqual(["Divider"]);
  });

  it("returns nothing when nothing matches", () => {
    expect(filterCommands(items, "zzz")).toEqual([]);
  });

  it("collapses a repeated OBJECT so a keyed `{#each}` cannot throw", () => {
    // A host may push one object twice, and a duplicate row key throws in Svelte, so the resolver
    // deduplicates. See docs/details/editor-slash-commands.md §The filter.
    const once = items[0]!;
    const repeated = [once, items[1]!, once, items[1]!, once];
    expect(filterCommands(repeated, "")).toEqual([once, items[1]]);
    expect(filterCommands(repeated, "head")).toEqual([once]);
    // …on BOTH the blank and the filtered path.
    expect(new Set(filterCommands(repeated, "")).size).toBe(filterCommands(repeated, "").length);
  });

  it("keeps two DISTINCT objects sharing a title", () => {
    // By object, not by title: two rows with one label are two commands.
    const twin = { ...items[0]! };
    expect(filterCommands([items[0]!, twin], "")).toEqual([items[0], twin]);
    expect(filterCommands([items[0]!, twin], items[0]!.title)).toEqual([items[0], twin]);
  });

  it("ranks title-prefix above title-substring above description/keyword", () => {
    const ranked: SlashCommandItem[] = [
      { title: "Alpha", description: "mentions zebra here", command: () => {} },
      { title: "A zebra", description: "plain", command: () => {} },
      { title: "Zebra", description: "plain", command: () => {} },
    ];
    expect(filterCommands(ranked, "zebra").map((i) => i.title)).toEqual([
      "Zebra",
      "A zebra",
      "Alpha",
    ]);
  });

  it("the shipped command set survives its own keyword filtering", () => {
    for (const cmd of slashCommands) {
      const words = [cmd.title, ...Object.values(cmd.keywords ?? [])];
      expect(words.length).toBeGreaterThan(0);
      expect(filterCommands(slashCommands, words[0]!.split(" ")[0]!).length).toBeGreaterThan(0);
    }
  });

  it("normalizes diacritics and whitespace runs in query and catalog", () => {
    const accented: SlashCommandItem[] = [
      { title: "Café callout", description: "Quoted block", command: () => {} },
      { title: "Table", description: "Grid of cells", command: () => {} },
    ];
    expect(filterCommands(accented, "cafe").map((i) => i.title)).toEqual(["Café callout"]);
    expect(filterCommands(accented, "  CAFÉ  ").map((i) => i.title)).toEqual(["Café callout"]);
    // Multi-space pasted queries still filter instead of matching nothing.
    expect(filterCommands(items, "bullet   list").map((i) => i.title)).toEqual(["Bullet list"]);
  });

  it("reads the catalog as it is now, whatever was filtered before", () => {
    const catalog: SlashCommandItem[] = [
      { title: "Alpha", description: "first", command: () => {} },
    ];
    expect(filterCommands(catalog, "alpha")).toHaveLength(1);
    catalog.push({
      title: "Café callout",
      description: "Quoted block",
      keywords: ["quote"],
      command: () => {},
    });
    for (const query of ["cafe", "quoted", "quote"])
      expect(filterCommands(catalog, query).map((i) => i.title)).toEqual(["Café callout"]);

    catalog[0]!.title = "Beta";
    catalog[0]!.description = "second";
    expect(filterCommands(catalog, "alpha")).toEqual([]);
    expect(filterCommands(catalog, "beta").map((i) => i.title)).toEqual(["Beta"]);
    expect(filterCommands(catalog, "second").map((i) => i.title)).toEqual(["Beta"]);
  });
});

describe("the slash Image row", () => {
  function stubEditor(deleted = vi.fn(() => true)) {
    return {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ deleteRange: () => ({ run: deleted }) }) }),
    } as never;
  }
  const image = slashCommands.find((c) => c.title === "Image")!;

  // The host's picker owns the whole upload, so the palette has nothing to keep in step.
  it("hands the pick to the host, which deletes the query once a file is chosen", async () => {
    const deleted = vi.fn(() => true);
    const editor = stubEditor(deleted);
    const pick = vi.fn(async (beforeUpload: () => boolean) => {
      expect(deleted, "the query stays while the dialog is open").not.toHaveBeenCalled();
      expect(beforeUpload()).toBe(true);
    });
    image.command({ editor, range: { from: 1, to: 2 }, pickImage: pick });
    expect(pick).toHaveBeenCalledTimes(1);
    expect(deleted).toHaveBeenCalledTimes(1);
  });

  it("says so when there is no picker", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    image.command({ editor: stubEditor(), range: { from: 1, to: 2 } });
    expect(error).toHaveBeenCalledWith(expect.stringContaining("not configured"));
    error.mockRestore();
  });
});

describe("the keyboard selection never lands on an unavailable row", () => {
  /** `stepSelectable`'s body, brace-matched. */
  function stepSelectableBody(): string {
    const src = readSource(resolve(import.meta.dirname, "slash-command.svelte.ts"));
    const start = src.indexOf("function stepSelectable(");
    expect(start, "stepSelectable exists").toBeGreaterThan(-1);
    const code = src
      .slice(start)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/[^\n]*/g, "");
    const open = code.indexOf("{", code.indexOf(")"));
    let depth = 0;
    for (let i = open; i < code.length; i++) {
      if (code[i] === "{") depth++;
      else if (code[i] === "}" && --depth === 0) return code.slice(open + 1, i);
    }
    throw new Error("unterminated stepSelectable body");
  }

  /**
   * The selection write stays inside the selectable branch: after the loop, it would park the
   * highlight on an unavailable row when every row is, and the keyboard would be stuck. A SHAPE
   * fence, since `stepSelectable` is module-private and the stubbed icons cannot be mounted. See
   * docs/details/editor-slash-commands.md §The unavailable row.
   */
  it("writes the selection only from the selectable branch", () => {
    const body = stepSelectableBody();
    expect(body, "the walk guards the uploading row").toContain("isImageUploadingRow(state, next)");
    // ONE write.
    expect(body.match(/setSelectedIndex\(/g)).toHaveLength(1);
    const guard = body.indexOf("if (!isImageUploadingRow(state, next))");
    expect(guard, "the guard is present").toBeGreaterThan(-1);
    const guardOpen = body.indexOf("{", guard);
    let depth = 0;
    let guardClose = -1;
    for (let i = guardOpen; i < body.length; i++) {
      if (body[i] === "{") depth++;
      else if (body[i] === "}" && --depth === 0) {
        guardClose = i;
        break;
      }
    }
    expect(guardClose, "the guard block is closed").toBeGreaterThan(-1);
    const inside = body.slice(guardOpen, guardClose);
    expect(inside, "the write is inside the guard").toContain("setSelectedIndex(");
  });

  /**
   * With every row unavailable, Tab and Enter dismiss instead of being consumed: consuming them
   * does nothing for Enter and traps Tab. A SHAPE fence, for the same reason. See
   * docs/details/editor-slash-commands.md §The unavailable row.
   */
  it("dismisses on Tab and Enter rather than consuming the key", () => {
    const src = readSource(resolve(import.meta.dirname, "slash-command.svelte.ts"));
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

    // `exitSuggestion` comes before `preventDefault`. Both keys run the one `commitSelection`,
    // checked there, and each arm is checked to delegate.
    const commitAt = code.indexOf("const commitSelection");
    expect(commitAt, "the shared commit body exists").toBeGreaterThan(-1);
    const commit = code.slice(commitAt, commitAt + 600);
    const dismiss = commit.indexOf("exitSuggestion(view, slashCommandKey)");
    const consume = commit.indexOf("event.preventDefault()");
    expect(dismiss, "the commit dismisses").toBeGreaterThan(-1);
    expect(consume, "the commit still consumes when there IS a selection").toBeGreaterThan(-1);
    expect(dismiss, "the commit dismisses BEFORE it consumes").toBeLessThan(consume);
    // And the dismissal is itself gated on the row being unrunnable, or it
    // would close the palette on every ordinary Tab/Enter.
    expect(commit.slice(0, dismiss)).toContain("isImageUploadingRow(state, state.selectedIndex)");
    // …with the selecting half still after it.
    expect(
      commit.indexOf("state.onSelect(state.selectedIndex)"),
      "the commit selects",
    ).toBeGreaterThan(consume);

    for (const key of ["Tab", "Enter"]) {
      const arm = code.indexOf(`event.key === '${key}'`);
      expect(arm, `${key} arm exists`).toBeGreaterThan(-1);
      const slice = code.slice(arm, arm + 300);
      expect(slice, `${key} runs the shared commit`).toContain("commitSelection()");
      expect(slice, `${key} does not re-spell the commit`).not.toContain("state.onSelect(");
    }
  });
});

describe("every block command runs only after a successful query delete", () => {
  // Every non-toggling block command goes through `runBlockCommand`, which runs the command only if
  // the `/query` text was deleted. The image row is the exception, checked below. See
  // docs/details/editor-slash-commands.md §The block commands.
  function source(): string {
    return readSource(resolve(process.cwd(), "src/lib/editor/slash-command.svelte.ts"));
  }

  it("the shared helper exists and guards before running", () => {
    const src = source();
    expect(src, "the shared helper exists").toMatch(
      /function runBlockCommand\([\s\S]*?\{[\s\S]*?if \(!deleteSlashQuery\(editor, range\)\) return;[\s\S]*?try \{[\s\S]*?run\(\);/,
    );
    // …and it contains the containment, so a throw from the block command is
    // still swallowed rather than rejecting the popup's handler.
    expect(src).toMatch(/function runBlockCommand[\s\S]*?catch \{[\s\S]*?Stale doc/);
  });

  it("no block command re-spells the guard inline", () => {
    const src = source();
    // The raw calls left: the helper, the image row's picker continuation and `ensureToggle`'s
    // already-active arm.
    const calls = src.match(/deleteSlashQuery\(editor, range\)/g) ?? [];
    expect(calls.length, "deleteSlashQuery has no uncounted callers").toBeLessThanOrEqual(5);
    // A bare guard followed by its own try/catch inside a `command:` body.
    const inline =
      src.match(
        /command:[\s\S]{0,200}?if \(!deleteSlashQuery\(editor, range\)\) return;\s*try \{/g,
      ) ?? [];
    expect(inline, "no command body re-spells guard + try").toHaveLength(0);
  });
});

describe("the block-type vocabulary agrees with the toolbar", () => {
  // The toolbar's `BLOCK_TYPES` and the palette's block commands are not merged (commands and the
  // Paragraph icon differ), but they must name the same types with the same titles and the same
  // icon per heading level.
  const slashBlockTitles = ["Paragraph", "Heading 1", "Heading 2", "Heading 3", "Heading 4"];

  it("spells the same five block types", () => {
    const toolbarTitles = BLOCK_TYPES.map((b) => b.label);
    expect(toolbarTitles).toEqual(slashBlockTitles);
    const paletteTitles = slashCommands
      .filter((c) => slashBlockTitles.includes(c.title))
      .map((c) => c.title);
    // Both directions.
    expect(paletteTitles).toEqual(slashBlockTitles);
  });

  it("binds the same icon to each heading level", () => {
    // Identity, the only check left with stubbed icons: it catches a level wired to its neighbour's
    // icon.
    for (const [index, level] of [1, 2, 3, 4].entries()) {
      const title = `Heading ${level}`;
      const toolbar = BLOCK_TYPES.find((b) => b.label === title)!;
      const palette = slashCommands.find((c) => c.title === title)!;
      expect(palette.icon).toBe(toolbar.icon);
      expect(index).toBe(level - 1);
    }
  });

  it("keeps the slash palette reachable by the same heading shorthand", () => {
    // `h1` to `h4` are what a user types after `/`.
    for (const level of [1, 2, 3, 4]) {
      const palette = slashCommands.find((c) => c.title === `Heading ${level}`)!;
      expect(palette.keywords).toContain(`h${level}`);
    }
  });
});

/**
 * Enter selects only if its arm sits above the roving gate (`isRovingNavKey`). A SHAPE fence, since
 * a real suggestion would mount the list with the stubbed icons. See
 * docs/details/editor-slash-commands.md §The keyboard contract and docs/details/editor-keyboard-shortcuts.md
 * §Enter is dispatched ABOVE the roving gate.
 */
describe("the slash palette selects on Enter, ahead of the roving gate", () => {
  /** The `onKeyDown` body of `addProseMirrorPlugins`. */
  function onKeyDownBody(): string {
    const src = readSource(resolve(import.meta.dirname, "slash-command.svelte.ts"));
    const start = src.indexOf("onKeyDown: ({ event, view }) => {");
    expect(start, "the palette has an onKeyDown").toBeGreaterThan(-1);
    // Walk braces to the end of the arrow body. Comments are stripped first
    // so a brace inside prose cannot end the walk early.
    const code = src.slice(start).replace(/\/\*[\s\S]*?\*\//g, "");
    // The body's brace, not the parameter's.
    const bodyStart = code.indexOf("=> {");
    let depth = 0;
    for (let i = code.indexOf("{", bodyStart); i < code.length; i++) {
      if (code[i] === "{") depth++;
      else if (code[i] === "}" && --depth === 0) return code.slice(0, i + 1);
    }
    throw new Error("unterminated onKeyDown body");
  }

  it("runs the highlighted row on a plain Enter", () => {
    const body = onKeyDownBody();
    // The positive half: an arm that selects.
    expect(body, "there is an Enter arm").toContain("event.key === 'Enter' && plain");
    const arm = body.indexOf("event.key === 'Enter' && plain");
    // The arm runs the shared commit body, and that body selects.
    expect(body.slice(arm, arm + 300), "the Enter arm runs the shared commit").toContain(
      "commitSelection()",
    );
    const commit = body.indexOf("const commitSelection = ()");
    expect(commit, "the shared commit is in this handler").toBeGreaterThan(-1);
    expect(body.slice(commit), "the commit runs onSelect").toContain(
      "state.onSelect(state.selectedIndex)",
    );
  });

  it("places that arm BEFORE the roving gate that would make it dead", () => {
    const body = onKeyDownBody();
    const arm = body.indexOf("event.key === 'Enter' && plain");
    const gate = body.indexOf("if (!isRovingNavKey(event)) return false;");
    expect(gate, "the roving gate is present").toBeGreaterThan(-1);
    // Behind the gate, Enter could never reach the arm (`roving.dom.test.ts` pins that Enter is
    // rejected).
    expect(arm, "the Enter arm must precede the isRovingNavKey early-return").toBeGreaterThan(-1);
    expect(arm).toBeLessThan(gate);
  });

  it("keeps Shift+Enter out of it", () => {
    // Shift+Enter is a soft break, excluded by the arm's modifier test.
    expect(onKeyDownBody()).toContain("event.key === 'Enter' && plain");
  });
});

/**
 * The popup is not mounted until the items have settled: the first call has `items: [], loading:
 * true`, and mounting then would paint and announce "No matching commands". A SHAPE fence, as
 * above: one `mountPopup`, called from both hooks behind `!loading`. It fails if either guard is
 * dropped or the mount is inlined. See docs/details/editor-slash-commands.md §The body-portalled
 * list.
 */
describe("the slash palette mounts only on a settled item list", () => {
  function source(): string {
    return readSource(resolve(import.meta.dirname, "slash-command.svelte.ts"));
  }

  it("has exactly ONE mount site, and it is guarded by the loading flag", () => {
    const code = source();
    // Comments stripped: the docstring of `mountPopup` names `loading: true`.
    const stripped = code.replace(/\/\*[\s\S]*?\*\//g, "");
    const mounts = stripped.match(/mountPopup\(\)/g) ?? [];
    // Three: the declaration, and one call from each of `onStart` / `onUpdate`.
    expect(mounts, "one declaration plus one call per lifecycle hook").toHaveLength(3);
    const decl = stripped.indexOf("function mountPopup()");
    expect(decl, "the mount lives in one named function").toBeGreaterThan(-1);
    // The guard twice, at the callers and not inside the mount.
    expect(stripped.match(/if \(!suggestionProps\.loading\) mountPopup\(\);/g) ?? []).toHaveLength(
      2,
    );
    // The mount takes no argument, so it has no second answer about `loading`.
    const body = stripped.slice(decl, decl + 900);
    expect(body.slice(0, body.indexOf("\n\t\t\t\t\treturn {"))).not.toMatch(/loading/);
    // The guard reads the plugin's flag, not a local one.
    expect(code).not.toMatch(/const\s+\w*loading\w*\s*=/);
  });

  it("mounts on the SETTLING update, after the items are written", () => {
    // In `onUpdate` the items are written before the mount, or the first frame would show the
    // previous ones.
    const code = source().replace(/\/\*[\s\S]*?\*\//g, "");
    const start = code.indexOf("onUpdate: (suggestionProps) => {");
    expect(start).toBeGreaterThan(-1);
    const items = code.indexOf("state.items = suggestionProps.items;", start);
    const mount = code.indexOf("if (!suggestionProps.loading) mountPopup();", start);
    expect(items, "onUpdate writes the items").toBeGreaterThan(start);
    expect(mount, "onUpdate mounts").toBeGreaterThan(items);
  });
});
