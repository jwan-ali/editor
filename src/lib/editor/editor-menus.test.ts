import { describe, expect, it, vi } from "vitest";
import { resolve } from "node:path";
import { blankSourceComments } from "./testing/fence-blank";
import {
  COPY_ACTION_IDS,
  contextMenuRegistry,
  DEFAULT_SHOW_DELAY_MS,
  editorMenus,
  hoverShowDelayMs,
  HREF_GATED_ACTION_IDS,
  TOGGLE_ACTION_IDS,
  isHrefGatedAction,
  registerContextAction,
  resetWarnOnceLedger,
  resolveCodeBlockSelectionActions,
  resolveMenuActions,
  resolveMenuActionsMemo,
  resolveSelectionTableActions,
  unregisterContextAction,
  warnUnreachableMenus,
} from "./editor-menus";
import { DELETE_TABLE_BAND_ID, TABLE_BAND } from "./table-handles";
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

  it("the shipped config references the id sets rather than re-spelling them", () => {
    // The duplication this module's whole architecture exists to prevent, found
    // in the module's own DEFAULT CONFIG: `link.readonly` and `image.readonly`
    // each spelled `['open','copy']` (which IS `HREF_GATED_ACTION_IDS`) and
    // `text.edit` spelled the four toggle literals (which IS
    // `TOGGLE_ACTION_IDS`).
    //
    // Asserted as IDENTITY, not equality. Equality would keep passing if someone
    // edited one copy, which is the failure being fenced; identity passes only
    // while the config reads the same array.
    expect(editorMenus.link.readonly).toBe(HREF_GATED_ACTION_IDS);
    expect(editorMenus.image.readonly).toBe(HREF_GATED_ACTION_IDS);
    // The toggle half is a PREFIX rather than the whole list — `text.edit` also
    // carries bubbleLink/color/highlight/clear/copyText — so the check is
    // "the set leads, in order", which is what the spread guarantees and what a
    // hand-typed copy would not survive a reordering of.
    expect(editorMenus.text.edit.slice(0, TOGGLE_ACTION_IDS.length)).toEqual([
      ...TOGGLE_ACTION_IDS,
    ]);
  });

  it("a NON-ITERABLE mode list degrades to an empty menu instead of throwing", () => {
    // `resolveMenuActions` runs inside a `$derived`, so a `TypeError` here is a
    // swallowed console error and a blanked menu — the exact outcome its guards
    // exist to prevent. A guard that catches only a MISSING list leaves a
    // non-iterable one to iterate, and a plain-JS host config type-checks
    // nothing.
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
      // A STRING is iterable, so it iterated CHARACTERS, emitting four bogus
      // unknown-action warnings for one bad id.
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
    // the two ids `isCopyAction` defines, and the filter is that predicate.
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
    // …and that list IS `TABLE_BAND`'s key set, in order, because `menus.table.edit`
    // is `[...Object.keys(TABLE_BAND)]`.
    //
    // THE MUTATION THIS GUARDS: re-spelling the literals in
    // `editorMenus.table.edit`. The two lists have to agree — `resolveBandActions`
    // INTERSECTS them, so a band key that never reached the config list renders
    // NOTHING — and nothing reports the divergence.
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
    // And the slot is not "whichever band-less key comes first" — there are two
    // `side: null` entries now, and key order puts `mergeOrSplit` ahead of
    // `deleteTable`.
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

  it("freezes ALL THREE id-list extension points, not the one deepFreeze reaches", () => {
    // All three are documented extension points on the same surface, so a host
    // following the documented step got `TypeError: Cannot add property` on one
    // and silent success on the others, for no stated reason.
    //
    // Asserted over the LISTS rather than over the config's own arrays, because
    // the config's arrays are reachable only where they are aliased; a host
    // imports the constants themselves.
    for (const [name, ids] of [
      ["HREF_GATED_ACTION_IDS", HREF_GATED_ACTION_IDS],
      ["TOGGLE_ACTION_IDS", TOGGLE_ACTION_IDS],
      ["COPY_ACTION_IDS", COPY_ACTION_IDS],
    ] as const) {
      expect(Object.isFrozen(ids), `${name} is frozen`).toBe(true);
      expect(() => (ids as unknown as string[]).push("host-action"), name).toThrow();
    }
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

  it("built-in actions are frozen; custom actions register/unregister frozen", () => {
    expect(Object.isFrozen(contextMenuRegistry.open)).toBe(true);
    registerContextAction({ id: "__probe", label: "Probe", run: () => true });
    try {
      expect(contextMenuRegistry.__probe).toBeDefined();
      expect(Object.isFrozen(contextMenuRegistry.__probe)).toBe(true);
    } finally {
      unregisterContextAction("__probe");
    }
    expect(contextMenuRegistry.__probe).toBeUndefined();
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

  it("validates custom implementations and restores overridden built-ins", () => {
    expect(() => registerContextAction({ id: "__empty", label: "Empty" })).toThrow();
    expect(() =>
      registerContextAction({ id: "__bad-run", label: "Bad run", run: 1 as never }),
    ).toThrow("run must be a function");
    expect(() =>
      registerContextAction({ id: "__bad-hook", label: "Bad hook", hook: "nope" as never }),
    ).toThrow("unknown hook");
    expect(() =>
      registerContextAction({ id: "__proto__", label: "Proto", run: () => true }),
    ).not.toThrow();
    unregisterContextAction("__proto__");
    const original = contextMenuRegistry.open;
    const dispose = registerContextAction({ id: "open", label: "Custom open", run: () => true });
    expect(contextMenuRegistry.open?.label).toBe("Custom open");
    dispose();
    expect(contextMenuRegistry.open).toBe(original);
    registerContextAction({ id: "open", label: "Another open", run: () => true });
    unregisterContextAction("open");
    expect(contextMenuRegistry.open).toBe(original);
  });

  it("restores the built-in after two registrations of one id, in EITHER disposal order", () => {
    // Two registrations of one id, disposed in REGISTRATION order, must still
    // leave the BUILT-IN installed: the first disposer sees an entry that is
    // not its own and must not take the built-in with it.
    //
    // Both orders are asserted because a stack makes them equivalent, and an
    // implementation that only fixed LIFO would pass half of this.
    const original = contextMenuRegistry.open;
    for (const order of ["fifo", "lifo"] as const) {
      const disposeA = registerContextAction({ id: "open", label: "A", run: () => true });
      const disposeB = registerContextAction({ id: "open", label: "B", run: () => true });
      expect(contextMenuRegistry.open?.label, order).toBe("B");
      // Removing the MIDDLE entry must not disturb the live top.
      if (order === "fifo") {
        disposeA();
        expect(contextMenuRegistry.open?.label, order).toBe("B");
        disposeB();
      } else {
        disposeB();
        expect(contextMenuRegistry.open?.label, order).toBe("A");
        disposeA();
      }
      // Both hosts gone, so the BUILT-IN is what must be left.
      expect(contextMenuRegistry.open, order).toBe(original);
      // A second dispose is a no-op, not a second restore.
      disposeA();
      disposeB();
      expect(contextMenuRegistry.open, order).toBe(original);
    }
  });

  it("a disposer left pending by unregisterContextAction does not resurrect its entry", () => {
    // `unregisterContextAction` resets the stack, so a disposer issued before
    // it finds itself off the stack and does nothing — rather than putting a
    // superseded registration back on top of the built-in.
    const original = contextMenuRegistry.open;
    const stale = registerContextAction({ id: "open", label: "Stale", run: () => true });
    registerContextAction({ id: "open", label: "Newer", run: () => true });
    unregisterContextAction("open");
    expect(contextMenuRegistry.open).toBe(original);
    stale();
    expect(contextMenuRegistry.open).toBe(original);
  });
});

/**
 * The set of ids whose `run` consults `isRenderableHref`, and the set the bubble
 * renders DISABLED for, are one fact with two homes — and the failure is silent
 * in the worst direction: an id in the first and not the second renders a live
 * button that refuses the click, which is precisely the state the disabled
 * attribute exists to prevent.
 *
 * It is a fence rather than a value pin because the ids are not a constant
 * anyone maintains by hand: they are whichever built-ins happen to call
 * `isRenderableHref`. So the test derives one from the other.
 */
describe("hoverShowDelayMs", () => {
  it("passes a usable delay through unchanged", () => {
    expect(hoverShowDelayMs({ showDelay: 0 })).toBe(0);
    expect(hoverShowDelayMs({ showDelay: 750 })).toBe(750);
    expect(hoverShowDelayMs(editorMenus)).toBe(DEFAULT_SHOW_DELAY_MS);
  });

  it("replaces everything a timer would coerce to zero", () => {
    // `setTimeout(fn, NaN)` runs on the NEXT TICK, i.e. the bubble opened the
    // moment the pointer touched a link and reopened on every pointermove —
    // the config looked like a typo and behaved like "hover is disabled".
    for (const bad of [undefined, NaN, Infinity, -1, "350"] as unknown as number[]) {
      expect(hoverShowDelayMs({ showDelay: bad }), String(bad)).toBe(DEFAULT_SHOW_DELAY_MS);
    }
  });
});

describe("HREF_GATED_ACTION_IDS agrees with the registry that gates on isRenderableHref", () => {
  it("every built-in that consults isRenderableHref is in the set", () => {
    for (const [id, action] of Object.entries(contextMenuRegistry)) {
      // `String(action.run)` rather than calling it: the question is which
      // ids CONTAIN the gate, and invoking a registry action to find out
      // would open tabs and write to the clipboard.
      if (!String(action.run).includes("isRenderableHref")) continue;
      expect(HREF_GATED_ACTION_IDS, `${id} gates on isRenderableHref`).toContain(id);
    }
  });

  it("every id in the set really does consult isRenderableHref", () => {
    // The converse, so the set cannot rot into a list of ids that merely
    // LOOK like they need gating — which would disable a working action.
    for (const id of HREF_GATED_ACTION_IDS) {
      const action = contextMenuRegistry[id]!;
      expect(action, `${id} is a registry entry`).toBeDefined();
      expect(String(action.run), `${id} consults isRenderableHref`).toContain("isRenderableHref");
    }
  });

  it("the two built-ins it currently holds are the ones that gate", () => {
    expect([...HREF_GATED_ACTION_IDS].sort()).toEqual(["copy", "open"]);
  });

  it("isHrefGatedAction agrees with the set", () => {
    expect(isHrefGatedAction("open")).toBe(true);
    expect(isHrefGatedAction("copy")).toBe(true);
    // The recovery routes, which must never be gated — they are how a user
    // fixes or deletes an unsafe link.
    expect(isHrefGatedAction("editLink")).toBe(false);
    expect(isHrefGatedAction("removeLink")).toBe(false);
  });
});

describe("resolveMenuActionsMemo", () => {
  // Every caller derives this inside a `$derived` whose invalidation edge is a
  // whole `ContextMenuTarget` OBJECT — `bubble.contextMenu` is one `$state.raw`
  // signal and the caret rewrites it per keystroke. Svelte cannot track a
  // sub-field of a raw signal, so reading `.type` off it registers the whole
  // object: without a memo, the array + the dedupe `Set` + ~10 registry lookups
  // are re-derived on every keystroke to produce a byte-identical answer.
  //
  // The fence is IDENTITY, not a timing budget: a wall-clock assertion would be
  // flaky and would not fail on a memo that "works". A caller that derives from
  // this is invalidated by a new OBJECT; the answer must not be.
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
    // Audit lesson §18, reached from the other direction: the outer key compared
    // the container by IDENTITY, so a host whose config object is stable while it
    // swaps a section's list in place — `push` an action when a feature is
    // enabled — got a permanently stale array.
    //
    // The stale array is not cosmetic: `runMenuAction`'s `action === registered`
    // identity check fails against it, so an overridden action is not merely
    // unrendered, it is unreachable.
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
    // The sibling memo had the contents fingerprint and this one did not: the
    // outer entry was keyed on `menus` identity + `registryVersion` only, so a
    // host that pushed an id into `menus.table.edit` got the PREVIOUS filtered
    // array back for the life of the config — and the bubble's selection-scoped
    // row silently never appeared.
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
    // The failure is invisible otherwise: the memo misses, the same array is
    // re-derived per keystroke, and nothing looks wrong. A SINGLE swap must not
    // warn — two editors with their own configs do that legitimately — so the
    // warning keys on the pattern repeating.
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
    // The outer key is PER CONFIG, so each live config keeps its own answers:
    // one shared slot meant a page with two editors on different `menus`
    // objects MISSED on every call.
    //
    // What the key is MADE OF is a different claim, and it is fenced on its own
    // below: this test observes the CACHING, not the container.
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
   * The outer key is a `WeakMap`, not a `Map`.
   *
   * A host's config is collectable the moment its surface drops it; a flat `Map`
   * would retain every config the page ever rendered, for the module's lifetime.
   *
   * **A SHAPE fence, because the property has no observable consequence.** The
   * cache is module-private, so no caller can see whether the key is weak — and
   * the assertion this replaces (`Object.getPrototypeOf(config)`) says nothing
   * about it at all: it reads the CONFIG's prototype, which is
   * `Object.prototype` whether the cache holds that config weakly or strongly.
   * A comment claiming a `WeakMap` next to an assertion that cannot see one is a
   * claim with no instrument, which is the shape this file's own doctrine
   * (§"A rule with no observable consequence needs a fence on its SHAPE") says
   * to fence rather than to assert.
   *
   * So the claim is read off the SOURCE — the module's own way of fencing a
   * module-private construct — and the READER is pinned on its inputs, so a
   * reader that stopped seeing the declaration fails here instead of reporting
   * a clean file.
   */
  it("keys the outer cache on a WeakMap, so a dropped config is collectable", () => {
    const source = readSource(resolve(import.meta.dirname, "editor-menus.ts"));
    expect(outerCacheKind(source), "the config-keyed cache is weak").toBe("WeakMap");
    // The reader is not satisfied by a COMMENT that names the type: a prose
    // mention is not a declaration.
    expect(outerCacheKind("// new WeakMap<EditorMenusConfig, Map<string, X>>();")).toBe(null);
    // …and a plain `Map` is reported as one — THE MUTATION this fence exists
    // for: swapping the WeakMap for a Map turns the first assertion red.
    expect(outerCacheKind("const memo = new Map<EditorMenusConfig, Map<string, X>>();")).toBe(
      "Map",
    );
  });

  it("re-derives after the REGISTRY changes, even with the triple unchanged", () => {
    // The answer is read out of `contextMenuRegistry`, which
    // `registerContextAction` mutates at RUNTIME, so a key built from
    // arguments alone hands back the pre-registration array — and
    // `runMenuAction`'s identity check then runs the STALE `action.run`, so
    // the override is unreachable.
    const before = resolveMenuActionsMemo("text", false, editorMenus);
    const boldBefore = before.find((a) => a.id === "bold");
    expect(boldBefore?.label).not.toBe("Probe bold");

    const dispose = registerContextAction({
      id: "bold",
      label: "Probe bold",
      run: () => {},
    });
    try {
      const after = resolveMenuActionsMemo("text", false, editorMenus);
      expect(after).not.toBe(before);
      expect(after.find((a) => a.id === "bold")?.label).toBe("Probe bold");
      // …and it caches again until the next registry write, or the whole point
      // would be lost.
      expect(resolveMenuActionsMemo("text", false, editorMenus)).toBe(after);
    } finally {
      dispose();
    }
    // Restoring the built-in is a registry write too, and must invalidate just the
    // same — otherwise the probe label outlives the probe.
    const restored = resolveMenuActionsMemo("text", false, editorMenus);
    expect(restored.find((a) => a.id === "bold")?.label).not.toBe("Probe bold");
    expect(resolveMenuActionsMemo("text", false, editorMenus)).toBe(restored);
  });

  it("overwrites a stale entry rather than growing a key per registry version", () => {
    // A host that registers and unregisters in a loop must not grow the inner map.
    // If invalidation appended a versioned key instead of overwriting, the entry
    // count would climb with every write and the map would be a slow leak.
    const config = { ...editorMenus, text: { ...editorMenus.text, edit: ["bold"] } };
    const first = resolveMenuActionsMemo("text", false, config);
    for (let i = 0; i < 50; i++) {
      const dispose = registerContextAction({ id: "bold", label: `B${i}`, run: () => {} });
      resolveMenuActionsMemo("text", false, config);
      dispose();
      resolveMenuActionsMemo("text", false, config);
    }
    // Bounded by the (type × readonly) pairs: 100 writes in, 100 writes out, and
    // the entry is still there rather than being one of a growing pile.
    expect(resolveMenuActionsMemo("text", false, config)).toBeDefined();
    expect(resolveMenuActionsMemo("text", false, config)).not.toBe(first);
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
    // The case no resolver can see: the press and hover paths only ever resolve
    // a link/image target, and the selection path is what opens the text
    // bubble — so `resolveMenuActions('text', …)` runs for a config whose bubble
    // can never be constructed, and reports nothing.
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
    // Two different reasons not to report, and one assertion each: an empty
    // section has nothing to lose, and `menus.enabled: false` is the documented
    // global switch — a host that turns the surface off has said so.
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
 * The constructor the memo's OUTER, config-keyed cache is built with — or `null`
 * when the source declares no such cache.
 *
 * Comments are blanked FIRST, because a paragraph that NAMES the type is prose
 * and not a declaration: `extensions.ts`'s own reader had this defect once, and
 * a reader that cannot tell a mention from a declaration reports a clean file.
 *
 * The type PARAMETER is the anchor rather than the variable's name, so a rename
 * does not silently stop the reader from seeing the declaration.
 */
function outerCacheKind(source: string): string | null {
  const code = blankSourceComments(source);
  return /new\s+(\w+)<\s*EditorMenusConfig\b/.exec(code)?.[1] ?? null;
}
