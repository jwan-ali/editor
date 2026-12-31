import { describe, expect, it, vi } from "vitest";
import { resolve } from "node:path";
import { blankSourceComments } from "./testing/fence-blank";
import { contextMenuRegistry, type ContextMenuAction } from "./menu-actions";
import {
  DEFAULT_SHOW_DELAY_MS,
  editorMenus,
  hoverShowDelayMs,
  type ActiveMenus,
  type EditorMenusConfig,
  warnUnreachableMenus,
} from "./menu-config";
import { resetWarnOnceLedger } from "./warn-once";
import {
  resolveCodeBlockSelectionActions,
  resolveMenuActions,
  resolveMenuActionsMemo,
  resolveSelectionTableActions,
} from "./menu-resolve";
import { DELETE_TABLE_BAND_ID, TABLE_BAND } from "./table-commands";
import { readSource } from "./testing/read-source";

describe("editorMenus config", () => {
  it("every configured action id resolves in the registry", () => {
    for (const type of ["link", "image", "table", "text"] as const) {
      for (const mode of ["edit", "readonly"] as const) {
        for (const id of editorMenus[type][mode]) {
          expect(contextMenuRegistry[id], `${type}.${mode}.${id}`).toBeDefined();
        }
      }
    }
  });

  it("every registry key matches its action id", () => {
    for (const [id, action] of Object.entries(contextMenuRegistry)) {
      expect(action.id).toBe(id);
    }
  });

  it("the built-ins carry the flags their rows need", () => {
    const flagged = (flag: "pressed" | "needsSafeHref" | "copies" | "showInReadonly") =>
      Object.values(contextMenuRegistry)
        .filter((action) => action[flag])
        .map((action) => action.id)
        .sort();
    expect(flagged("pressed")).toEqual(
      ["bold", "code", "italic", "strike", "toggleHeaderColumn", "toggleHeaderRow"].filter(
        (id) => contextMenuRegistry[id]?.pressed,
      ),
    );
    expect(flagged("needsSafeHref")).toEqual(["copy", "open"]);
    expect(flagged("copies")).toEqual(["copy", "copyText"]);
    expect(flagged("showInReadonly")).toEqual(["copy", "copyText", "open"]);
    // A readonly list offering a mutating action would be dropped at render.
    for (const type of ["link", "image", "text"] as const) {
      for (const id of editorMenus[type].readonly) {
        expect(contextMenuRegistry[id]?.showInReadonly, `${type}.${id}`).toBe(true);
      }
    }
  });

  it("a NON-ITERABLE mode list degrades to an empty menu instead of throwing", () => {
    // `resolveMenuActions` runs inside a `$derived`, where a throw blanks the menu, and a plain-JS
    // host config is not type-checked: a list that is not iterable must be refused.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(
        resolveMenuActions("link", false, {
          ...editorMenus,
          link: {
            event: "hover",
            edit: {},
            readonly: [],
          },
        } as never),
      ).toEqual([]);
      const warned = warn.mock.calls.flat().join("\n");
      expect(warned).not.toContain('"c"');
      expect(warned).toMatch(/missing context-menu list "link\.edit"/);
    } finally {
      warn.mockRestore();
    }
  });

  it("every action has exactly one implementation: run, hook or palette", () => {
    for (const action of Object.values(contextMenuRegistry)) {
      const impls = [action.run, action.hook, action.palette].filter((v) => v !== undefined);
      expect(impls, action.id).toHaveLength(1);
    }
  });

  it("readonly menus only contain consuming actions", () => {
    for (const type of ["link", "image", "table", "text"] as const) {
      const readonly = resolveMenuActions(type, true).map((a) => a.id);
      expect(
        readonly.every((id) => id === "open" || id === "copy" || id === "copyText"),
        type,
      ).toBe(true);
    }
  });

  it("table has no readonly actions; the readonly text menu is copy-only", () => {
    expect(resolveMenuActions("table", true)).toEqual([]);
    expect(resolveMenuActions("text", true).map((a) => a.id)).toEqual(["copyText"]);
  });

  it("a code-block selection resolves to the copy actions only", () => {
    // A code block holds no marks and no link, so the formatting rows are
    // dropped rather than rendered as dead controls. Both modes are asserted
    // because the resolver caches them apart.
    expect(resolveCodeBlockSelectionActions().map((a) => a.id)).toEqual(["copyText"]);
    expect(resolveCodeBlockSelectionActions(editorMenus, true).map((a) => a.id)).toEqual([
      "copyText",
    ]);

    // A host list keeps only its copy ids — `copy` included, since it is one of
    // the two built-ins that copy, and the filter reads that flag.
    const mine = {
      ...editorMenus,
      text: { ...editorMenus.text, edit: ["bold", "copy", "copyText"] },
    };
    expect(resolveCodeBlockSelectionActions(mine).map((a) => a.id)).toEqual(["copy", "copyText"]);
    // …and the filtered answer is cached per config.
    expect(resolveCodeBlockSelectionActions(mine)).toBe(resolveCodeBlockSelectionActions(mine));
  });

  it("edit menus resolve to registry entries in config order", () => {
    expect(resolveMenuActions("link", false).map((a) => a.id)).toEqual([
      "open",
      "copy",
      "editLink",
      "removeLink",
    ]);
    expect(resolveMenuActions("image", false).map((a) => a.id)).toEqual([
      "open",
      "copy",
      "editImage",
      "removeImage",
    ]);
    // Table bubble is opened by the row/column handles; the full config
    // list is band-filtered by ContextBubble/TableHandles at render time.
    expect(resolveMenuActions("table", false).map((a) => a.id)).toEqual([
      "addRowBefore",
      "addRowAfter",
      "toggleHeaderRow",
      "moveRowUp",
      "moveRowDown",
      "deleteRow",
      "addColumnBefore",
      "addColumnAfter",
      "toggleHeaderColumn",
      "moveColumnLeft",
      "moveColumnRight",
      "deleteColumn",
      "mergeOrSplit",
      "deleteTable",
    ]);
    // And the list is `TABLE_BAND`'s key set, in order. THE MUTATION: re-spelling the ids in
    // `editorMenus.table.edit`, where `resolveBandActions` would silently drop one that is missing.
    expect([...Object.keys(TABLE_BAND)]).toEqual([
      "addRowBefore",
      "addRowAfter",
      "toggleHeaderRow",
      "moveRowUp",
      "moveRowDown",
      "deleteRow",
      "addColumnBefore",
      "addColumnAfter",
      "toggleHeaderColumn",
      "moveColumnLeft",
      "moveColumnRight",
      "deleteColumn",
      // Key order IS the menu order, which is why this list is spelled out
      // rather than compared as a set: reordering `TABLE_BAND` changes the
      // bubble the user sees.
      "mergeOrSplit",
      "deleteTable",
    ]);
    // The delete-table slot is typed against that key set, so a rename fails to
    // COMPILE there. Asserted because "it typechecks" is not a test.
    expect(Object.keys(TABLE_BAND)).toContain(DELETE_TABLE_BAND_ID);
    // Not "the first band-less key": there are two, and `mergeOrSplit` comes first.
    expect(
      Object.keys(TABLE_BAND).filter(
        (id) => TABLE_BAND[id as keyof typeof TABLE_BAND].side === null,
      ),
    ).toHaveLength(2);
    expect(resolveMenuActions("text", false).map((a) => a.id)).toEqual([
      "bold",
      "italic",
      "strike",
      "code",
      "bubbleLink",
      "color",
      "highlight",
      "clear",
      "copyText",
    ]);
  });

  it("link and image default to the hover trigger", () => {
    expect(editorMenus.link.event).toBe("hover");
    expect(editorMenus.image.event).toBe("hover");
  });

  // The freeze is the documented guarantee that host mutation cannot leak
  // across instances — the action arrays are the bypassable level.
  it("the config is deeply frozen (arrays included)", () => {
    for (const type of ["link", "image", "table", "text"] as const) {
      expect(Object.isFrozen(editorMenus[type])).toBe(true);
      expect(Object.isFrozen(editorMenus[type].edit)).toBe(true);
      expect(Object.isFrozen(editorMenus[type].readonly)).toBe(true);
    }
    expect(() => (editorMenus.text.edit as unknown as string[]).push("x")).toThrow();
  });

  it("drops unknown action ids with a dev warning instead of crashing", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const menus = {
        ...editorMenus,
        text: {
          event: "selection" as const,
          edit: ["bold", "nope"] as never,
          readonly: [] as never,
        },
      };
      expect(resolveMenuActions("text", false, menus).map((a) => a.id)).toEqual(["bold"]);
      expect(warn).toHaveBeenCalledWith('Editor: unknown context-menu action "nope" — dropped.');
    } finally {
      warn.mockRestore();
    }
  });

  it("a host config missing a whole section degrades to an empty menu", () => {
    const { text: _dropped, ...rest } = editorMenus;
    expect(resolveMenuActions("text", false, rest as never)).toEqual([]);
  });

  it("only the text menu carries palette actions", () => {
    for (const type of ["link", "image", "table"] as const) {
      for (const action of resolveMenuActions(type, false)) {
        expect(action.palette, `${type}.${action.id}`).toBeUndefined();
      }
    }
    expect(
      resolveMenuActions("text", false)
        .filter((a) => a.palette)
        .map((a) => a.palette),
    ).toEqual(["color", "highlight"]);
  });

  it("freezes the built-in actions", () => {
    expect(Object.isFrozen(contextMenuRegistry.open)).toBe(true);
  });

  it("deduplicates configured action ids", () => {
    const menus = {
      ...editorMenus,
      text: {
        event: "selection" as const,
        edit: ["bold", "bold"] as never,
        readonly: [] as never,
      },
    };
    expect(resolveMenuActions("text", false, menus).map((action) => action.id)).toEqual(["bold"]);
  });
});

describe("hostActions", () => {
  const own = (over: Partial<ContextMenuAction> = {}): ContextMenuAction => ({
    id: "translate",
    label: "Translate",
    menu: "text",
    run: () => true,
    ...over,
  });
  const ids = (menus: ActiveMenus, type: "text" | "link", isReadonly = false) =>
    resolveMenuActions(type, isReadonly, menus).map((action) => action.id);

  it("adds an action after the built-ins of its own menu only", () => {
    const menus = { ...editorMenus, hostActions: [own()] };
    expect(ids(menus, "text")).toEqual([...ids(editorMenus, "text"), "translate"]);
    expect(ids(menus, "link")).toEqual(ids(editorMenus, "link"));
    // Nothing is shared: the config it was built from and the registry are untouched.
    expect(ids(editorMenus, "text")).not.toContain("translate");
    expect(contextMenuRegistry.translate).toBeUndefined();
  });

  it("offers it in readonly only with `showInReadonly: true`", () => {
    expect(ids({ ...editorMenus, hostActions: [own()] }, "text", true)).not.toContain("translate");
    const flagged = { ...editorMenus, hostActions: [own({ showInReadonly: true })] };
    expect(ids(flagged, "text", true)).toContain("translate");
  });

  it("puts an action with a built-in id in the built-in's place", () => {
    const mine = own({ id: "bold", label: "Strong" });
    const row = resolveMenuActions("text", false, { ...editorMenus, hostActions: [mine] });
    expect(row.map((action) => action.id)).toEqual(ids(editorMenus, "text"));
    expect(row[0]).toBe(mine);
  });

  it("drops what a plain-JS host could get wrong, with a warning", () => {
    resetWarnOnceLedger();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const menus = {
        ...editorMenus,
        hostActions: [
          own({ id: "no-run", run: undefined as never }),
          own({ id: "no-label", label: " " }),
          own({ id: "no-menu", menu: "table" as never }),
          null as never,
          own(),
          own({ label: "Again" }),
        ],
      };
      expect(ids(menus, "text")).toEqual([...ids(editorMenus, "text"), "translate"]);
      expect(warn).toHaveBeenCalledTimes(5);
    } finally {
      warn.mockRestore();
      resetWarnOnceLedger();
    }
  });
});

describe("hoverShowDelayMs", () => {
  it("passes a usable delay through unchanged", () => {
    expect(hoverShowDelayMs({ showDelay: 0 })).toBe(0);
    expect(hoverShowDelayMs({ showDelay: 750 })).toBe(750);
    expect(hoverShowDelayMs(editorMenus)).toBe(DEFAULT_SHOW_DELAY_MS);
  });

  it("replaces everything a timer would coerce to zero", () => {
    // `setTimeout(fn, NaN)` runs on the next tick, so a bad value would open the bubble at once.
    for (const bad of [undefined, NaN, Infinity, -1, "350"] as unknown as number[]) {
      expect(hoverShowDelayMs({ showDelay: bad }), String(bad)).toBe(DEFAULT_SHOW_DELAY_MS);
    }
  });
});

describe("needsSafeHref agrees with the built-ins that gate on isRenderableHref", () => {
  it("is set exactly where `run` consults the gate", () => {
    for (const [id, action] of Object.entries(contextMenuRegistry)) {
      // `String(action.run)` rather than calling it: invoking a built-in to find out
      // would open tabs and write to the clipboard.
      expect(action.needsSafeHref === true, id).toBe(
        String(action.run).includes("isRenderableHref"),
      );
    }
  });
});

describe("resolveMenuActionsMemo", () => {
  // Callers derive this from `bubble.current`, one raw signal rewritten per keystroke, so the
  // answer is memoized. Fenced on IDENTITY: a timing budget would be flaky.
  it("returns the SAME array for the same (type, readonly, menus) triple", () => {
    const first = resolveMenuActionsMemo("text", false);
    const second = resolveMenuActionsMemo("text", false);
    expect(second).toBe(first);
    // A different target type is a different question, and must re-derive.
    expect(resolveMenuActionsMemo("link", false)).not.toBe(first);
    // …as must the readonly half.
    expect(resolveMenuActionsMemo("text", true)).not.toBe(first);
  });

  it("re-derives when the menus CONFIG changes", () => {
    const a = resolveMenuActionsMemo("text", false, editorMenus);
    expect(resolveMenuActionsMemo("text", false, editorMenus)).toBe(a);
    // A distinct config object is compared by identity — the only correct
    // comparison for a host config, and no deep compare is needed.
    const other = { ...editorMenus, text: { ...editorMenus.text, edit: ["bold"] } };
    const b = resolveMenuActionsMemo("text", false, other);
    expect(b).not.toBe(a);
    expect(b.map((x) => x.id)).toEqual(["bold"]);
  });

  it("re-derives when the config is mutated IN PLACE", () => {
    // The cache key covers the CONTENTS of the list: a host may `push` into a stable config. A
    // stale array would also make `runMenuAction`'s identity check refuse an overridden action.
    const mine = { ...editorMenus, text: { ...editorMenus.text, edit: ["bold"] } };
    const before = resolveMenuActionsMemo("text", false, mine);
    expect(before.map((x) => x.id)).toEqual(["bold"]);

    // Same container identity — the property the old key was built from.
    (mine.text.edit as string[]).push("italic");
    expect(mine).toHaveProperty("text");
    const after = resolveMenuActionsMemo("text", false, mine);
    expect(after).not.toBe(before);
    expect(after.map((x) => x.id)).toEqual(["bold", "italic"]);

    // …and the non-mutated question on the SAME config still hits its own
    // entry, so the added coverage did not cost the cache its purpose.
    const link = resolveMenuActionsMemo("link", false, mine);
    expect(resolveMenuActionsMemo("link", false, mine)).toBe(link);

    // Popping back returns the original answer (contents are the key, not a
    // monotonically rising counter).
    (mine.text.edit as string[]).pop();
    expect(resolveMenuActionsMemo("text", false, mine)).not.toBe(after);
    expect(resolveMenuActionsMemo("text", false, mine).map((x) => x.id)).toEqual(["bold"]);
  });

  it("the SELECTION table list re-derives on the same in-place mutation", () => {
    // The same for the table actions' memo.
    const mine = {
      ...editorMenus,
      table: { ...editorMenus.table, edit: ["mergeOrSplit"] },
    };
    const before = resolveSelectionTableActions(mine);
    const beforeIds = before.map((action) => action.id);
    // Non-vacuity: an empty list would make the identity check below pass for
    // the wrong reason.
    expect(beforeIds.length).toBeGreaterThan(0);

    // Same container identity — the property the old key was built from.
    (mine.table.edit as string[]).push("deleteRow");
    const after = resolveSelectionTableActions(mine);
    expect(after).not.toBe(before);
    // `deleteRow` is a BAND action, so the filtered set is unchanged: this
    // asserts the entry was RE-DERIVED, not that the ids grew.
    expect(after.map((action) => action.id)).toEqual(beforeIds);

    // …and the re-derived entry is cached, so the fix did not cost the memo its
    // purpose.
    expect(resolveSelectionTableActions(mine)).toBe(after);
  });

  it("warns once when a fresh but identical config keeps arriving (the inline-literal shape)", () => {
    // A config object rebuilt on every call defeats the memo silently, so it warns. A single swap
    // must not.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (let i = 0; i < 4; i++) resolveMenuActionsMemo("text", false, { ...editorMenus });
      const churn = error.mock.calls.filter((call) => String(call[0]).includes("hoist"));
      expect(churn, "one warning, not one per render").toHaveLength(1);
    } finally {
      error.mockRestore();
    }
  });

  it("keeps EVERY live config cached, so a second editor on its own config still hits", () => {
    // The cache is per config, so two editors on one page do not evict each other. What the key is
    // made of is fenced below.
    const mine = { ...editorMenus, text: { ...editorMenus.text, edit: ["bold"] } };
    const yours = { ...editorMenus, text: { ...editorMenus.text, edit: ["italic"] } };
    const a = resolveMenuActionsMemo("text", false, mine);
    const b = resolveMenuActionsMemo("text", false, yours);
    // …and interleaving them, which is what two live bubbles actually do, does not
    // evict either.
    expect(resolveMenuActionsMemo("text", false, mine)).toBe(a);
    expect(resolveMenuActionsMemo("text", false, yours)).toBe(b);
    expect(resolveMenuActionsMemo("text", false, mine)).toBe(a);
    expect(resolveMenuActionsMemo("text", false, yours)).toBe(b);
  });

  /**
   * The outer key is a `WeakMap`, so a dropped config is collectable. Nothing observable differs,
   * so the declaration is read from the source, and the reader is tested on its inputs.
   */
  it("keys the outer cache on a WeakMap, so a dropped config is collectable", () => {
    const source = readSource(resolve(import.meta.dirname, "menu-resolve.ts"));
    expect(outerCacheKind(source), "the config-keyed cache is weak").toBe("WeakMap");
    // A comment naming the type is not a declaration.
    expect(outerCacheKind("// new WeakMap<EditorMenusConfig, Map<string, X>>();")).toBe(null);
    // THE MUTATION: a `Map` instead of the `WeakMap`.
    expect(outerCacheKind("const memo = new Map<EditorMenusConfig, Map<string, X>>();")).toBe(
      "Map",
    );
  });

  it("answers per config, so two editors' actions cannot cross", () => {
    const action = (id: string): ContextMenuAction => ({
      id,
      label: id,
      menu: "text",
      run: () => true,
    });
    const first = { ...editorMenus, hostActions: [action("one")] };
    const second = { ...editorMenus, hostActions: [action("two")] };
    const ids = (menus: EditorMenusConfig) =>
      resolveMenuActionsMemo("text", false, menus).map((a) => a.id);
    expect(ids(first)).toContain("one");
    expect(ids(first)).not.toContain("two");
    expect(ids(second)).toContain("two");
    expect(resolveMenuActionsMemo("text", false, first)).toBe(
      resolveMenuActionsMemo("text", false, first),
    );
  });

  it("agrees with the uncached resolver it wraps", () => {
    // The memo is an optimisation, not a second implementation: for every type
    // and both readonly halves, the two must produce the same ids. A divergence
    // here is the failure mode a cache-only fix always risks.
    for (const type of ["link", "image", "table", "text"] as const) {
      for (const isReadonly of [false, true]) {
        expect(resolveMenuActionsMemo(type, isReadonly).map((a) => a.id)).toEqual(
          resolveMenuActions(type, isReadonly).map((a) => a.id),
        );
      }
    }
  });
});

describe("warnUnreachableMenus", () => {
  /** A clean ledger plus a console spy. `warnOnce` is module-level state, so an
   * assertion about a warning has to start from a known one — without the reset,
   * the result depends on which tests ran first. */
  function warns() {
    resetWarnOnceLedger();
    return vi.spyOn(console, "warn").mockImplementation(() => {});
  }

  // Narrowed to the call list alone: `ReturnType<typeof vi.spyOn>` is the
  // untyped overload, whose `mock.calls` is `any[]` and fails `pnpm check`
  // under `noImplicitAny`.
  const messages = (warn: { mock: { calls: unknown[][] } }) =>
    warn.mock.calls.map((call) => String(call[0] ?? ""));

  it("says nothing for the shipped config", () => {
    const warn = warns();
    try {
      warnUnreachableMenus(editorMenus);
      expect(messages(warn)).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it("reports a text section moved off the caret trigger", () => {
    // The selection path asks for `text` even when this config can never open that bubble, so only
    // a config check can report it.
    const warn = warns();
    try {
      warnUnreachableMenus({ ...editorMenus, text: { ...editorMenus.text, event: "hover" } });
      const [line] = messages(warn);
      expect(messages(warn)).toHaveLength(1);
      expect(line).toContain('"text"');
      expect(line).toContain("'selection'");
    } finally {
      warn.mockRestore();
    }
  });

  it("reports a table section without the band handles", () => {
    // `text.edit` is the escape hatch for a selection-bubble action, so the
    // table's own ids are the handles' menu: with the section on anything but
    // `handle` the band ids render nowhere.
    const warn = warns();
    try {
      warnUnreachableMenus({ ...editorMenus, table: { ...editorMenus.table, event: "click" } });
      expect(messages(warn)).toHaveLength(1);
      expect(messages(warn)[0]).toContain('"table"');
    } finally {
      warn.mockRestore();
    }
  });

  it("reports a link section on a trigger the anchor paths never ask for", () => {
    // `selection` is the text vocabulary: a link bubble opens on a press or a
    // hover, so this config names two triggers the section cannot have.
    const warn = warns();
    try {
      warnUnreachableMenus({ ...editorMenus, link: { ...editorMenus.link, event: "selection" } });
      expect(messages(warn)).toHaveLength(1);
      expect(messages(warn)[0]).toContain('"link"');
    } finally {
      warn.mockRestore();
    }
  });

  it("stays silent for a section that names no actions, and for disabled menus", () => {
    // An empty section has nothing to lose, and `menus.enabled: false` turns the surface off on
    // purpose.
    const warn = warns();
    try {
      warnUnreachableMenus({
        ...editorMenus,
        table: { ...editorMenus.table, event: "click", edit: [], readonly: [] },
      });
      expect(messages(warn)).toEqual([]);
      warnUnreachableMenus({
        ...editorMenus,
        enabled: false,
        text: { ...editorMenus.text, event: "hover" },
      });
      expect(messages(warn)).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it("reports one fault once, however many times the config is walked", () => {
    // The reason it goes through `warnOnce` like every other config warning: the
    // call site is a mount path that a retry re-runs.
    const warn = warns();
    try {
      // `as const` on the event, not on the object: the spread keeps every
      // other field's literal type, so only the overridden one widens to
      // `string` and fails the config's own union.
      const config = { ...editorMenus, text: { ...editorMenus.text, event: "click" as const } };
      warnUnreachableMenus(config);
      warnUnreachableMenus(config);
      expect(messages(warn)).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });
});

/**
 * The constructor of the memo's outer cache, or `null`. Comments blanked first; anchored on the
 * type parameter, so that a rename does not blind the reader.
 */
function outerCacheKind(source: string): string | null {
  const code = blankSourceComments(source);
  return /new\s+(\w+)<\s*EditorMenusConfig\b/.exec(code)?.[1] ?? null;
}
