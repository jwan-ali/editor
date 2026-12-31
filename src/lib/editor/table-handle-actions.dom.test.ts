/** The action resolution of the table handle band, without a table, a pointer or a DOM. */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { createTableHandleActions } from "./table-handle-actions";
import { lookupOrWarn } from "./menu-actions";
import { editorMenus, type EditorMenusConfig } from "./menu-config";
import type { HandlePosition } from "./table-handles";

function handle(side: "row" | "column", index: number): HandlePosition {
  return { side, index, x: 0, y: 0 };
}

const ROW = handle("row", 1);
const COL = handle("column", 2);

/** A config with one band-LESS id narrowed away, to reach the empty-bubble arm. */
function narrow(config: EditorMenusConfig): EditorMenusConfig {
  return { ...config, table: { ...config.table, edit: ["mergeOrSplit"] } };
}

let warnSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warnSpy.mockRestore();
});

describe("handlesEnabled — the composite policy, asked once", () => {
  it("is false when the whole table section is absent", () => {
    // `sectionOpensOnHandle(undefined)` must answer false rather than throw,
    // which is what lets this be a bare predicate at every call site.
    const { handlesEnabled } = createTableHandleActions(
      () => ({ ...editorMenus, table: undefined }) as never,
    );
    expect(handlesEnabled()).toBe(false);
  });

  it("is false when the global switch is off, even with a handle section", () => {
    // `enabled: false` turns the handles off too.
    const { handlesEnabled } = createTableHandleActions(() => ({ ...editorMenus, enabled: false }));
    expect(handlesEnabled()).toBe(false);
  });

  it("is false when the table section is configured for a different event", () => {
    // With `'click'` the handles disappear, not only the bubble.
    const { handlesEnabled } = createTableHandleActions(() => ({
      ...editorMenus,
      table: { ...editorMenus.table, event: "click" },
    }));
    expect(handlesEnabled()).toBe(false);
  });

  it("is true for the shipped configuration", () => {
    expect(createTableHandleActions(() => editorMenus).handlesEnabled()).toBe(true);
  });
});

describe("resolveBandActions — the band filter", () => {
  it("returns only the actions on the handle's own side", () => {
    const { resolveBandActions } = createTableHandleActions(() => editorMenus);
    const row = resolveBandActions(ROW).map((a) => a.id);
    const col = resolveBandActions(COL).map((a) => a.id);
    expect(row.length).toBeGreaterThan(0);
    expect(col.length).toBeGreaterThan(0);
    // The two bands are disjoint, and the row set is the shipped row band.
    expect(row.filter((id) => col.includes(id))).toEqual([]);
    expect(row).toEqual(expect.arrayContaining(["addRowBefore", "deleteRow"]));
    expect(col).toEqual(expect.arrayContaining(["addColumnBefore"]));
  });

  it("is empty for no handle", () => {
    const { resolveBandActions } = createTableHandleActions(() => editorMenus);
    expect(resolveBandActions(null)).toEqual([]);
  });

  it("drops a repeated id, because the bubble keys its band by it", () => {
    // THE MUTATION: dropping `uniqueActionIds` in `sectionActionIds`. A repeated key makes Svelte
    // throw, unmounting the whole component, and `menus` is an unchecked host prop.
    const config: EditorMenusConfig = {
      ...editorMenus,
      table: { ...editorMenus.table, edit: ["deleteRow", "deleteRow"] },
    };
    const { resolveBandActions, resolveBubbleButtons } = createTableHandleActions(() => config);
    expect(resolveBandActions(ROW).map((a) => a.id)).toEqual(["deleteRow"]);
    // And the derivation the component actually renders from agrees, because a
    // dedupe in one resolver and not the other is not a dedupe.
    expect(resolveBubbleButtons(config, ROW)?.band.map((a) => a.id)).toEqual(["deleteRow"]);
  });

  it("is empty when the handles are disabled, WITHOUT consulting the band", () => {
    // The `handlesEnabled()` half is here so `table.edit` is not walked for a
    // surface that will render nothing.
    const { resolveBandActions } = createTableHandleActions(() => ({
      ...editorMenus,
      enabled: false,
    }));
    expect(resolveBandActions(ROW)).toEqual([]);
  });

  it("is empty when the config names no edit actions for that band", () => {
    const { resolveBandActions } = createTableHandleActions(() => ({
      ...editorMenus,
      table: { ...editorMenus.table, edit: ["addColumnBefore"] },
    }));
    expect(resolveBandActions(ROW)).toEqual([]);
    expect(resolveBandActions(COL).length).toBeGreaterThan(0);
  });

  it("resolves a band action through the registry, not a hardcoded label", () => {
    // Labels come from the registry, so a host's override is honoured.
    const { resolveBandActions } = createTableHandleActions(() => ({
      ...editorMenus,
      table: { ...editorMenus.table, edit: ["deleteRow"] },
    }));
    const [action] = resolveBandActions(ROW);
    expect(action?.id).toBe("deleteRow");
    expect(action?.label, "the same answer as the direct registry read").toBe(
      lookupOrWarn("deleteRow")?.label,
    );
    expect(action?.label, "and it is a real label, not an id").toBeTruthy();
  });
});

describe("resolveBubbleButtons — the band buttons plus the band-LESS one", () => {
  it("carries the band actions and the delete-table action together", () => {
    const { resolveBubbleButtons } = createTableHandleActions(() => editorMenus);
    const buttons = resolveBubbleButtons(editorMenus, ROW);
    expect(buttons).not.toBeNull();
    expect(buttons!.band.length).toBeGreaterThan(0);
    expect(buttons!.deleteTable?.id).toBe("deleteTable");
  });

  it("is null when the handles are disabled", () => {
    const { resolveBubbleButtons } = createTableHandleActions(() => ({
      ...editorMenus,
      enabled: false,
    }));
    expect(resolveBubbleButtons({ ...editorMenus, enabled: false }, ROW)).toBeNull();
  });

  it("is null — NOT an empty object — when nothing resolves for the handle", () => {
    // A truthy `{band: [], deleteTable: null}` would render an empty pill that swallows the arrows.
    const { resolveBubbleButtons } = createTableHandleActions(() => narrow(editorMenus));
    expect(resolveBubbleButtons(narrow(editorMenus), ROW)).toBeNull();
  });

  it("keeps the band-LESS action alone when it is the only one configured", () => {
    // `deleteTable` is in no band and may be the only action.
    const config: EditorMenusConfig = {
      ...editorMenus,
      table: { ...editorMenus.table, edit: ["deleteTable"] },
    };
    const { resolveBubbleButtons } = createTableHandleActions(() => config);
    const buttons = resolveBubbleButtons(config, ROW);
    expect(buttons?.band, "no band action resolves").toEqual([]);
    expect(buttons?.deleteTable?.id).toBe("deleteTable");
  });

  it("warns ONCE for an unknown id, and drops it from the band", () => {
    // The ledger half: an id the registry does not know must not render a
    // dead button, and must not warn per render.
    const config: EditorMenusConfig = {
      ...editorMenus,
      table: { ...editorMenus.table, edit: ["deleteRow", "noSuchAction"] },
    };
    const { resolveBandActions } = createTableHandleActions(() => config);
    resolveBandActions(ROW);
    resolveBandActions(ROW);
    lookupOrWarn("noSuchAction");
    expect(
      resolveBandActions(ROW).map((a) => a.id),
      "the unknown id is dropped",
    ).toEqual(["deleteRow"]);
    // `warnOnce`'s ledger is keyed per fault, so three resolutions of the SAME
    // unknown id warn once. The count is asserted rather than the text: the
    // message is `menu-actions.ts`'s contract.
    const unknownWarnings = warnSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0] ?? "").includes("noSuchAction"),
    );
    expect(unknownWarnings.length, "warned once for one fault").toBe(1);
  });

  it("with no handle, still resolves the band-LESS action — and that is correct", () => {
    // `deleteTable` does not depend on the handle; the template also gates on `openHandle`.
    const { resolveBubbleButtons } = createTableHandleActions(() => editorMenus);
    expect(resolveBubbleButtons(editorMenus, null)).toEqual({
      band: [],
      deleteTable: expect.objectContaining({ id: "deleteTable" }),
    });
  });

  it("with no handle AND no band-LESS action configured, there is nothing to show", () => {
    const { resolveBubbleButtons } = createTableHandleActions(() => narrow(editorMenus));
    expect(resolveBubbleButtons(narrow(editorMenus), null)).toBeNull();
  });
});

describe("partial host configs degrade instead of throwing", () => {
  // A throwing `$derived` would look like "nothing configured".
  const partial = { enabled: true, table: { event: "handle" } } as unknown as EditorMenusConfig;

  it("resolveBubbleButtons answers null for a `table` section with no edit list", () => {
    const { resolveBubbleButtons } = createTableHandleActions(() => editorMenus);
    expect(resolveBubbleButtons(partial, ROW)).toBeNull();
    expect(resolveBubbleButtons(partial, COL)).toBeNull();
    expect(resolveBubbleButtons(partial, null)).toBeNull();
  });

  it("resolveBandActions answers empty, not a throw, for the same config", () => {
    const { resolveBandActions } = createTableHandleActions(() => editorMenus);
    expect(resolveBandActions(ROW, partial)).toEqual([]);
  });

  it("survives a list that is a STRING (iterating its characters)", () => {
    // A string instead of a list iterates its characters.
    const stringy = {
      ...editorMenus,
      table: { ...editorMenus.table, edit: "copy" as unknown as string[] },
    };
    const { resolveBubbleButtons } = createTableHandleActions(() => stringy);
    expect(resolveBubbleButtons(stringy, ROW)).toBeNull();
  });
});

describe("resolveBubbleButtons reads the config it is GIVEN", () => {
  // The gates read the config passed in, not the injected getter.
  const handlesOff: EditorMenusConfig = {
    ...editorMenus,
    table: { ...editorMenus.table, event: "click" },
  };
  const enabled: EditorMenusConfig = {
    ...editorMenus,
    table: { ...editorMenus.table, event: "handle" },
  };

  it("a config that disables handles is judged by itself, not by the getter", () => {
    const { resolveBubbleButtons } = createTableHandleActions(() => enabled);
    expect(resolveBubbleButtons(handlesOff, ROW)).toBeNull();
  });

  it("a config that enables handles is judged by itself, not by the getter", () => {
    const { resolveBubbleButtons } = createTableHandleActions(() => handlesOff);
    expect(resolveBubbleButtons(enabled, ROW)).not.toBeNull();
  });

  it("reads its action list from the same config as its gates", () => {
    // Enablement and rows come from one object.
    const getterConfig: EditorMenusConfig = {
      ...enabled,
      table: { ...editorMenus.table, event: "handle", edit: ["deleteRow"] },
    };
    const argConfig: EditorMenusConfig = {
      ...enabled,
      table: { ...editorMenus.table, event: "handle", edit: ["addRowAfter"] },
    };
    const { resolveBubbleButtons } = createTableHandleActions(() => getterConfig);
    const resolved = resolveBubbleButtons(argConfig, ROW);
    expect(resolved?.band.map((a) => a.id)).toEqual(["addRowAfter"]);
  });

  it("the zero-arg arms still read the getter", () => {
    // `handlesEnabled()` with no argument reads the current host config.
    const on = createTableHandleActions(() => enabled);
    const off = createTableHandleActions(() => handlesOff);
    expect(on.handlesEnabled()).toBe(true);
    expect(off.handlesEnabled()).toBe(false);
    expect(on.handlesEnabled(handlesOff)).toBe(false);
  });
});
