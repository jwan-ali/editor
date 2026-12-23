/**
 */
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { isUploadInFlight } from "./upload-lock";
import { filterCommands, slashCommands, type SlashCommandItem } from "./slash-command.svelte";
// Canonical home for the handler registry — deliberately NOT re-exported from
// `./slash-command.svelte`, which would drag @tiptap/core into an eager graph.
import {
  setSlashErrorHandler,
  setSlashProgressHandler,
  setSlashUploadHandler,
} from "./slash-handlers";
import { BLOCK_TYPES } from "./state/toolbar.svelte";

// Icons are the heavy leaves of the module; this suite only exercises filtering,
// so stub them like extensions.dom.test.ts.
//
// Each name maps to its own STABLE object, and the block-vocabulary suite below
// asserts a heading level is bound to the right icon by IDENTITY — so the stubs
// cannot all be the same `{}`. The names are listed (vitest validates a mock's
// named exports) but the object is a Proxy, so adding an icon to either file does
// not break this suite. The list is INSIDE the factory, because `vi.mock` is
// hoisted above every top-level binding.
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
vi.mock("./SlashCommandList.svelte", () => ({ default: {} }));
// The Image command's picker/upload core is stubbed: this suite pins the
// single-upload guard, not the picker lifecycle (covered by upload.dom.test.ts).
vi.mock("./upload", () => ({
  pickImageFile: vi.fn(),
  uploadAndInsertImage: vi.fn(),
}));
import { pickImageFile, uploadAndInsertImage } from "./upload";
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
    // `SlashCommandList.svelte` keys rows `(item)`, and a host that pushes the
    // same object twice — `slashCommands` is re-exported from `internals.ts`
    // and `addOptions` takes any list, so neither input is type-checked —
    // produces two rows with one key. Svelte throws `each_key_duplicate` in
    // PRODUCTION as well as in dev, unmounting the whole popup. The fix
    // belongs at the resolver, which is the one place that knows a repeated
    // object is ONE command. See
    // docs/details/editor-slash-commands.md §The filter.
    const once = items[0]!;
    const repeated = [once, items[1]!, once, items[1]!, once];
    expect(filterCommands(repeated, "")).toEqual([once, items[1]]);
    expect(filterCommands(repeated, "head")).toEqual([once]);
    // …on BOTH the blank and the filtered path.
    expect(new Set(filterCommands(repeated, "")).size).toBe(filterCommands(repeated, "").length);
  });

  it("keeps two DISTINCT objects sharing a title", () => {
    // The negative control: a host offering two rows with one label is offering
    // two commands, and collapsing them would silently drop one. Identity keys
    // them apart, which is why the de-duplication above is by object and not by
    // title.
    const twin = { ...items[0]! };
    expect(filterCommands([items[0]!, twin], "")).toEqual([items[0], twin]);
    expect(filterCommands([items[0]!, twin], items[0]!.title)).toEqual([items[0], twin]);
  });

  it("hands back the catalog array itself when nothing repeats", () => {
    // `catalogEntry` is a `WeakMap` keyed on the array identity, so allocating a
    // copy per keystroke would miss the cache on every keystroke and redo the
    // normalisation the cache exists to avoid.
    expect(filterCommands(items, "")).toBe(items);
    // The filtered path always allocates (it sorts and maps), so what it must
    // preserve is the CACHE KEY: it indexes `items` itself, not a copy.
    expect(filterCommands(items, items[0]!.title)).toEqual([items[0]]);
  });

  it("does not re-normalise on the repeated-object path either", () => {
    // The de-duplication must NOT allocate a FRESH array per call and index
    // THAT: a fresh array can never hit a `WeakMap` keyed on identity, so the
    // cache would be silently defeated on exactly the path that allocates most.
    // Nothing above can see it: every dedupe test asserts the RESULT, and the
    // result is always right.
    const once = items[0]!;
    const repeated = [once, items[1]!, once, items[1]!, once];
    const spy = vi.spyOn(String.prototype, "normalize");
    try {
      // NON-VACUITY: the first keystroke really does normalise every field of
      // every distinct item, so the small counts below are a cache hit rather
      // than a spy that cannot see the work.
      spy.mockClear();
      filterCommands(repeated, "head");
      expect(spy.mock.calls.length).toBeGreaterThan(3);
      // Every keystroke after that is the QUERY alone — one
      // `normalizeFilterQuery` call, one `String.prototype.normalize`.
      spy.mockClear();
      for (const q of ["h", "he", "hea", "head", "b", "di"]) filterCommands(repeated, q);
      expect(spy.mock.calls.length).toBe(6);
      // …including the blank path, which returns the cached de-duplicated rows
      // rather than rebuilding them (that is what `unique` exists for).
      spy.mockClear();
      filterCommands(repeated, "");
      expect(spy.mock.calls.length).toBe(1);
      expect(filterCommands(repeated, "")).toEqual([once, items[1]]);
      // A DIFFERENT array is a different catalog and gets its own entry, so the
      // cache cannot quietly become a module-level one.
      spy.mockClear();
      filterCommands([...repeated], "head");
      expect(spy.mock.calls.length).toBeGreaterThan(3);
    } finally {
      spy.mockRestore();
    }
  });

  it("normalises each catalog entry once, not once per keystroke", () => {
    // The cache is keyed on the ARRAY (the catalog is host-overridable, so a
    // module-level constant would be wrong), and the point of it is that the
    // normalisation is not redone for every query. Counted by spying on
    // `String.prototype.normalize`, which is the expensive half and the only
    // one reachable from outside the module.
    const spy = vi.spyOn(String.prototype, "normalize");
    try {
      spy.mockClear();
      filterCommands(items, "head");
      const afterFirst = spy.mock.calls.length;
      expect(afterFirst).toBeGreaterThan(0);
      // A second query over the SAME array does no per-item work at all —
      // only the query itself is normalised.
      spy.mockClear();
      filterCommands(items, "hor");
      expect(spy.mock.calls.length).toBeLessThanOrEqual(1);
      // A different array is a different catalog and gets its own index.
      spy.mockClear();
      filterCommands([...items], "head");
      expect(spy.mock.calls.length).toBeGreaterThan(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("gives a swapped catalog its own index rather than the cached one", () => {
    // The failure a module-level constant would have: the second call sees the
    // FIRST call's normalised fields.
    const first: SlashCommandItem[] = [{ title: "Alpha", description: "a", command: () => {} }];
    const second: SlashCommandItem[] = [{ title: "Beta", description: "b", command: () => {} }];
    expect(filterCommands(first, "alpha").map((i) => i.title)).toEqual(["Alpha"]);
    expect(filterCommands(second, "alpha")).toEqual([]);
    expect(filterCommands(second, "beta").map((i) => i.title)).toEqual(["Beta"]);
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

  it("an item added to an ALREADY-CACHED array still matches on all three fields", () => {
    // The reachable shape of the cache miss. `catalogCache` is a `WeakMap` keyed
    // on the ARRAY, so the index is built on the first call and never rebuilt —
    // a host that pushes onto the `slashCommands` it re-exported (`internals`)
    // after the first keystroke leaves the new entry uncached for the rest of the
    // popup's life.
    //
    // The fallback must compute ALL THREE of the uncached entry's fields: a
    // title-only fallback matched on neither description nor keywords, and
    // compared the title RAW, breaking the diacritic normalization
    // `filterCommands`'s own docstring promises.
    const hostCatalog: SlashCommandItem[] = [
      { title: "Alpha", description: "first", command: () => {} },
    ];
    // Populate the cache for this array identity.
    expect(filterCommands(hostCatalog, "alpha")).toHaveLength(1);
    // Now the host extends it in place — the shape `addOptions`/`internals`
    // invites, and the one the cache cannot see.
    hostCatalog.push({
      title: "Café callout",
      description: "Quoted block",
      keywords: ["quote"],
      command: () => {},
    });

    // All THREE fields, not just the title.
    expect(filterCommands(hostCatalog, "cafe").map((i) => i.title)).toEqual(["Café callout"]);
    expect(filterCommands(hostCatalog, "quoted").map((i) => i.title)).toEqual(["Café callout"]);
    expect(filterCommands(hostCatalog, "quote").map((i) => i.title)).toEqual(["Café callout"]);
    // …and the uncached entry must not disturb the cached one's answers.
    expect(filterCommands(hostCatalog, "alpha").map((i) => i.title)).toEqual(["Alpha"]);
  });

  it("a command edited IN PLACE is re-normalised, not answered from the stale cache", () => {
    // The other reachable shape of the same hazard: the host EDITS a command
    // rather than adding one. `catalogCache` is a `WeakMap` keyed on the ARRAY,
    // so the index is built on the first call and never rebuilt — the cached
    // normalisation of the edited item kept pointing at the OLD title, and the
    // popup stopped matching the command the user can see.
    //
    // The array is host-overridable (`internals` re-exports `slashCommands`), so
    // this is reachable rather than theoretical.
    const hostCatalog: SlashCommandItem[] = [
      { title: "Alpha", description: "first", command: () => {} },
    ];
    // Populate the cache for this array identity.
    expect(filterCommands(hostCatalog, "alpha")).toHaveLength(1);

    hostCatalog[0]!.title = "Beta";
    hostCatalog[0]!.description = "second";

    expect(filterCommands(hostCatalog, "alpha"), "the old title no longer matches").toEqual([]);
    expect(filterCommands(hostCatalog, "beta").map((i) => i.title)).toEqual(["Beta"]);
    expect(filterCommands(hostCatalog, "second").map((i) => i.title)).toEqual(["Beta"]);
  });

  it("the cached and uncached paths normalize identically (differential)", () => {
    // The property the rule actually rests on, stated as a difference between two
    // arrays that differ only in cache state. Every other test in this file
    // builds a fresh array, so it exercises the UNCACHED path throughout — and
    // nothing here would notice the two paths disagreeing.
    const build = (): SlashCommandItem[] => [
      {
        title: "Café callout",
        description: "Quoted  block",
        keywords: ["Quote"],
        command: () => {},
      },
    ];
    const queries = ["cafe", "CAFÉ", "quoted", "quote", "callout", "  café  "];
    const cold = build();
    const warm = build();
    filterCommands(warm, "warm the cache"); // populate only `warm`
    for (const q of queries) {
      expect(
        filterCommands(cold, q).map((i) => i.title),
        `cold, q=${q}`,
      ).toEqual(filterCommands(warm, q).map((i) => i.title));
    }
  });
});

describe("slash image single-upload guard", () => {
  function stubEditor() {
    return {
      isDestroyed: false,
      // `run()` answers `true`: `deleteSlashQuery` reads it as "the query
      // text was deleted", and a falsy answer stops the upload before it
      // starts.
      chain: () => ({ focus: () => ({ deleteRange: () => ({ run: () => true }) }) }),
      // A truthy wrap keeps the container resolution off document.body
      // (this suite runs without jsdom).
      view: { dom: { closest: () => ({}), getRootNode: () => null } },
      on: vi.fn(),
      off: vi.fn(),
    } as never;
  }

  it("a second Image pick while one is in flight reports instead of racing", async () => {
    const image = slashCommands.find((c) => c.title === "Image")!;
    const editor = stubEditor();
    const onError = vi.fn();
    setSlashErrorHandler(editor, onError);
    setSlashUploadHandler(editor, async () => ({ url: "/u.png" }));
    try {
      let resolvePick!: (f: null) => void;
      vi.mocked(pickImageFile).mockImplementationOnce(
        () => new Promise((resolve) => (resolvePick = resolve as (f: null) => void)),
      );
      image.command({ editor, range: { from: 1, to: 2 } });
      expect(isUploadInFlight(editor)).toBe(true);
      // Second pick: no second picker, error routed to this editor's handler.
      image.command({ editor, range: { from: 1, to: 2 } });
      expect(onError).toHaveBeenCalledWith(expect.stringContaining("picker is already open"));
      expect(pickImageFile).toHaveBeenCalledTimes(1);
      // Settling the pick (cancel) releases the guard.
      resolvePick(null);
      await vi.waitFor(() => expect(isUploadInFlight(editor)).toBe(false));
    } finally {
      setSlashErrorHandler(editor, null);
      setSlashUploadHandler(editor, null);
      vi.mocked(pickImageFile).mockReset();
    }
  });

  it("the palette hands the upload path a PROGRESS channel, so it runs the same transport as every other upload surface", async () => {
    // The transport READS its progress argument to CHOOSE its transport — the
    // XHR arm with real progress, or the `fetch` arm without. The palette
    // used to call `uploadAndInsertImage` with no channel, so the host's
    // `uploadImage` was invoked as `upload(file, signal)` and the built-in
    // uploader took the `fetch` arm: a different transport, with different
    // cancel and timeout semantics, on ONE surface only.
    //
    // The channel's sink is the component-owned upload state, which the
    // extension cannot reach — so it arrives through the per-editor
    // registry.
    //
    // THE MUTATION: dropping the sixth argument of `uploadAndInsertImage`
    // (or the `setSlashProgressHandler` registration) fails this.
    const image = slashCommands.find((c) => c.title === "Image")!;
    const editor = stubEditor();
    const onProgress = vi.fn();
    setSlashUploadHandler(editor, async () => ({ url: "/u.png" }));
    setSlashProgressHandler(editor, onProgress);
    try {
      const file = new File(["x"], "a.png", { type: "image/png" });
      vi.mocked(pickImageFile).mockImplementationOnce(async () => file);
      image.command({ editor, range: { from: 1, to: 2 } });
      await vi.waitFor(() => expect(uploadAndInsertImage).toHaveBeenCalled());
      const call = vi.mocked(uploadAndInsertImage).mock.calls.at(-1)!;
      expect(call[5], "the channel is the sixth argument").toBe(onProgress);
    } finally {
      setSlashUploadHandler(editor, null);
      setSlashProgressHandler(editor, null);
      vi.mocked(pickImageFile).mockReset();
    }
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
   * The selection write must live INSIDE the selectable branch.
   *
   * `stepSelectable` walks the wrapped index and `break`s on the first row that
   * is not the uploading one. A `setSelectedIndex` AFTER the loop parks the
   * highlight on whatever the last iteration landed on when every row was
   * unavailable, so `Enter`/`Tab` then refuse the row the highlight is visibly
   * resting on and the palette is keyboard-dead.
   *
   * A SHAPE fence because `stepSelectable` is module-private and the only
   * reachable driver needs a mounted `SlashCommandList` — and this suite stubs
   * the lucide leaves as plain objects, which a mount cannot render. What it
   * checks is the construct rather than a substring: the brace-matched GUARD
   * block must contain the write, so moving it back below the loop fails. See
   * docs/details/editor-slash-commands.md §The unavailable row.
   */
  it("writes the selection only from the selectable branch", () => {
    const body = stepSelectableBody();
    expect(body, "the walk guards the uploading row").toContain("isImageUploadingRow(state, next)");
    // ONE write. Two would be a second answer to the same question, and the
    // one that matters is the one outside the guard.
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
   * Tab and Enter must DISMISS, not consume, when every row is unavailable.
   *
   * `firstSelectable` answers `0` and `lastSelectable` answers `length - 1` when
   * no row is runnable, so `selectedIndex` rests on an uploading row. Consuming
   * the key there is a silent no-op for Enter (`@tiptap/suggestion` forwards it
   * and ignores a `false`) and a FOCUS TRAP for Tab, whose entire job is to move
   * focus.
   *
   * A SHAPE fence for the same reason as the one above: `onKeyDown` is only
   * reachable through a mounted `SlashCommandList`, and this suite stubs the
   * lucide leaves as plain objects, which a mount cannot render. See
   * docs/details/editor-slash-commands.md §The unavailable row.
   */
  it("dismisses on Tab and Enter rather than consuming the key", () => {
    const src = readSource(resolve(import.meta.dirname, "slash-command.svelte.ts"));
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

    // The construct, not a substring: the `exitSuggestion` call must come
    // BEFORE the `preventDefault`, because consuming first is the defect.
    //
    // Tab and Enter commit ONE rule, so both arms delegate to the single
    // `commitSelection` body and the construct is asserted THERE. The loop
    // then pins the delegation per key, which is the other half of the same
    // rule: an arm that re-spelled the body would satisfy this fence while
    // putting the rule back in two places.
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
  // Every non-toggling block command shares one shape, in `runBlockCommand`:
  // delete the `/query` text, and only run the block command if that actually
  // happened. One rule, one implementation — otherwise a change reaches some of
  // the block commands and misses the rest with no compile error.
  //
  // The image row is the deliberate exception and is asserted separately below:
  // its delete happens inside a picker continuation, after the file dialog has
  // closed, and it carries live-editor and abort guards the others do not.
  // See docs/details/editor-slash-commands.md §The block commands.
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
    // One raw call left is the helper's own; one more is the image row's
    // picker continuation; one more is `ensureToggle`'s already-active arm,
    // which must NOT run a block command at all. Anything beyond that is a
    // fourth copy.
    const calls = src.match(/deleteSlashQuery\(editor, range\)/g) ?? [];
    expect(calls.length, "deleteSlashQuery has no uncounted callers").toBeLessThanOrEqual(5);
    // The specific shape that was triplicated: a bare guard immediately
    // followed by its own try/catch inside a `command:` body.
    const inline =
      src.match(
        /command:[\s\S]{0,200}?if \(!deleteSlashQuery\(editor, range\)\) return;\s*try \{/g,
      ) ?? [];
    expect(inline, "no command body re-spells guard + try").toHaveLength(0);
  });

  it("the image row is the one documented exception", () => {
    const src = source();
    // Its delete is guarded by liveness + abort FIRST, which is the shape the
    // block commands do not need — the assertion exists so that if this row
    // is ever rewritten to the shared helper, the missing guards are noticed.
    expect(src).toMatch(
      /if \(!file \|\| !liveEditor\(editor\) \|\| controller\.signal\.aborted\) return;\s*if \(!deleteSlashQuery\(editor, range\)\) return;/,
    );
  });
});

describe("the block-type vocabulary agrees with the toolbar", () => {
  // The one vocabulary in the module that lives in TWO files, and the only one
  // with nothing stopping it from drifting: the toolbar's `BLOCK_TYPES`
  // (`state/toolbar.svelte.ts`) and the slash palette's block commands both
  // spell Paragraph + H1–H4, and each re-imports the same four heading icons.
  //
  // They are NOT the same list and must not be merged — the commands differ,
  // and the Paragraph icon differs deliberately. What HAS to agree is the
  // vocabulary: the same five block types, the same user-facing titles, and the
  // same icon per heading level. A heading added to one surface and not the
  // other is the failure — the palette would offer a level the toolbar cannot
  // set active, or the toolbar would show a toggle the palette cannot produce.
  const slashBlockTitles = ["Paragraph", "Heading 1", "Heading 2", "Heading 3", "Heading 4"];

  it("spells the same five block types", () => {
    const toolbarTitles = BLOCK_TYPES.map((b) => b.label);
    expect(toolbarTitles).toEqual(slashBlockTitles);
    const paletteTitles = slashCommands
      .filter((c) => slashBlockTitles.includes(c.title))
      .map((c) => c.title);
    // Both directions: a block type only on the toolbar, and one only on
    // the palette, are the same defect seen from either side.
    expect(paletteTitles).toEqual(slashBlockTitles);
  });

  it("binds the same icon to each heading level", () => {
    // `@lucide/svelte` is stubbed to `{}` above, so identity is the only
    // check available — and it is the right one: it catches a level being
    // wired to its neighbour's icon (Heading 3 carrying `Heading2`), which is
    // the mistake a reader cannot see in either file.
    for (const [index, level] of [1, 2, 3, 4].entries()) {
      const title = `Heading ${level}`;
      const toolbar = BLOCK_TYPES.find((b) => b.label === title)!;
      const palette = slashCommands.find((c) => c.title === title)!;
      expect(palette.icon).toBe(toolbar.icon);
      expect(index).toBe(level - 1);
    }
  });

  it("keeps the slash palette reachable by the same heading shorthand", () => {
    // `h1`..`h4` are what a user actually types after `/`. A level whose
    // shorthand is missing is unreachable by the gesture the palette exists
    // for, and the toolbar cannot catch it — it has no query.
    for (const level of [1, 2, 3, 4]) {
      const palette = slashCommands.find((c) => c.title === `Heading ${level}`)!;
      expect(palette.keywords).toContain(`h${level}`);
    }
  });
});

/**
 * ## Why this is a SHAPE fence and not a behavioural one
 *
 * Enter selects the highlighted row, and it is only reachable if its arm sits
 * ABOVE `if (!isRovingNavKey(event)) return false;` — `isRovingNavKey` is
 * `Home` / `End` / `Arrow*` with no modifier (`roving.ts`), so Enter returned
 * `false` at that guard, the palette closed, and ProseMirror's `baseKeymap`
 * split the block.
 *
 * A behavioural test cannot be built here: `@tiptap/suggestion` fills the popup
 * state's `items` ONLY after its async `items` fetch resolves, while activating
 * a real suggestion also MOUNTS `SlashCommandList` — which renders the
 * `@lucide/svelte` leaves this suite stubs as plain objects, and a stub object
 * is not a mountable component.
 *
 * So this fences the CONSTRUCT — the ordering relationship between the Enter arm
 * and the roving gate. See docs/details/editor-slash-commands.md §The keyboard
 * contract, and docs/details/editor-keyboard.md §Enter is dispatched ABOVE the
 * roving gate.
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
    // Start at the BODY's brace, not the destructuring parameter's — the
    // arrow's own `=> {` is the first `{` after it.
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
    // The POSITIVE half: an arm that selects. Not "Enter is not handled" —
    // the broken code satisfied that.
    expect(body, "there is an Enter arm").toContain(
      "event.key === 'Enter' && !modified && !event.shiftKey",
    );
    const arm = body.indexOf("event.key === 'Enter' && !modified");
    // …and it SELECTS, rather than dismissing. The selecting half is the
    // shared commit body both committing keys run, so the arm is asserted to
    // RUN it and that body to select: asking the arm's own slice for the
    // literal would now pass on an arm that dismissed and never reached the
    // commit, which is exactly the half this test is about.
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
    const arm = body.indexOf("event.key === 'Enter' && !modified");
    const gate = body.indexOf("if (!isRovingNavKey(event)) return false;");
    expect(gate, "the roving gate is present").toBeGreaterThan(-1);
    // THE defect, stated as the relationship that produced it. With the gate
    // first, every key it rejects — Enter included — can never reach the arm
    // below it; `roving.dom.test.ts` pins that Enter is one of them.
    expect(arm, "the Enter arm must precede the isRovingNavKey early-return").toBeGreaterThan(-1);
    expect(arm).toBeLessThan(gate);
  });

  it("keeps Shift+Enter out of it", () => {
    // A soft line break is not a selection, so the arm's own modifier test
    // is what excludes it — asserted here so hoisting the arm above the gate
    // cannot quietly swallow it.
    expect(onKeyDownBody()).toContain("event.key === 'Enter' && !modified && !event.shiftKey");
  });
});

/**
 * The popup is not mounted until the item list has SETTLED.
 *
 * `@tiptap/suggestion` fills `props.items` only after its async `items` fetch
 * resolves, and `minQueryLength` defaults to 0 — so a keystroke produces
 * `onStart(items: [], loading: true)` and then a settling `onUpdate(items: real,
 * loading: false)` one microtask later. Mounting on the first call painted the
 * `.sc-empty` state for a palette with thirteen matches, and — because
 * `SlashCommandList`'s live region is ALWAYS MOUNTED — announced "No matching
 * commands — press Esc to dismiss" before the real count.
 *
 * ## Why this is a SHAPE fence
 *
 * The same constraint the Enter fence above records: activating a real suggestion
 * MOUNTS `SlashCommandList`, which renders the `@lucide/svelte` leaves this suite
 * stubs as plain objects, and a stub object is not a mountable component.
 *
 * What makes this more than a substring check is the SECOND assertion: the mount
 * lives in ONE named function, so "both call sites are gated" is a statement about
 * a single site existing rather than two independent guards that can drift.
 *
 * Mutation that must fail it: deleting either `if (!suggestionProps.loading)
 * mountPopup();`, or inlining the mount back into `onStart`. See
 * docs/details/editor-slash-commands.md §The body-portalled list.
 */
describe("the slash palette mounts only on a settled item list", () => {
  function source(): string {
    return readSource(resolve(import.meta.dirname, "slash-command.svelte.ts"));
  }

  it("has exactly ONE mount site, and it is guarded by the loading flag", () => {
    const code = source();
    // Comments stripped, so the prose in `mountPopup`'s docstring — which
    // necessarily NAMES `loading: true` — cannot satisfy or break the match.
    const stripped = code.replace(/\/\*[\s\S]*?\*\//g, "");
    const mounts = stripped.match(/mountPopup\(\)/g) ?? [];
    // Three: the declaration, and one call from each of `onStart` / `onUpdate`.
    expect(mounts, "one declaration plus one call per lifecycle hook").toHaveLength(3);
    const decl = stripped.indexOf("function mountPopup()");
    expect(decl, "the mount lives in one named function").toBeGreaterThan(-1);
    // The guard, twice — and NOT inside the mount itself, which would be the
    // wrong place: `mountPopup` is reached from both hooks and is called
    // precisely when the caller has already decided.
    expect(stripped.match(/if \(!suggestionProps\.loading\) mountPopup\(\);/g) ?? []).toHaveLength(
      2,
    );
    // Both call sites are AFTER the declaration (they are inside the returned
    // object), and the body in between consults nothing: the mount takes no
    // argument, so a `loading` read inside it would have to reach back out to
    // `suggestionProps` — the second-answer shape this is avoiding.
    const body = stripped.slice(decl, decl + 900);
    expect(body.slice(0, body.indexOf("\n\t\t\t\t\treturn {"))).not.toMatch(/loading/);
    // And the guard reads the PLUGIN's flag, not a locally computed one: a
    // local "did we just start" boolean is the same bug with more steps.
    expect(code).not.toMatch(/const\s+\w*loading\w*\s*=/);
  });

  it("mounts on the SETTLING update, after the items are written", () => {
    // Order inside `onUpdate` is load-bearing for a different reason than the
    // guard: the mount is what makes the list paintable, so if it ran BEFORE
    // `state.items = suggestionProps.items` the first painted frame would hold
    // the PREVIOUS query's items (or none) and be corrected a tick later — the
    // same flash, reached from the other side.
    const code = source().replace(/\/\*[\s\S]*?\*\//g, "");
    const start = code.indexOf("onUpdate: (suggestionProps) => {");
    expect(start).toBeGreaterThan(-1);
    const items = code.indexOf("state.items = suggestionProps.items;", start);
    const mount = code.indexOf("if (!suggestionProps.loading) mountPopup();", start);
    expect(items, "onUpdate writes the items").toBeGreaterThan(start);
    expect(mount, "onUpdate mounts").toBeGreaterThan(items);
  });
});
