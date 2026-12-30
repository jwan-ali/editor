import { afterEach, describe, expect, it, vi } from "vitest";
import { createLabels } from "./labels-context";
import { contextMenuRegistry } from "./editor-menus";
import { onEditorError } from "./state/defer";
import type { EditorLabels } from "./types";

afterEach(() => vi.restoreAllMocks());

describe("the editor's names", () => {
  it("are the defaults without `labels`", () => {
    const { names } = createLabels(() => undefined);
    expect(names.toolbar).toBe("Editor toolbar");
    expect(names.toolbarActions.bold).toBe("Bold");
    expect(names.rowHandle(2)).toBe("Row 2 actions");
  });

  it("follow a new `labels` object, one key at a time", () => {
    let labels: EditorLabels | undefined;
    const { names } = createLabels(() => labels);
    const { toolbarActions } = names;
    labels = {
      toolbar: "Werkzeuge",
      toolbarActions: { bold: "Fett" },
      rowHandle: (n) => `Zeile ${n}`,
    };
    expect(names.toolbar).toBe("Werkzeuge");
    expect(toolbarActions.bold, "a group read earlier is live too").toBe("Fett");
    expect(toolbarActions.italic).toBe("Italic");
    expect(names.rowHandle(2)).toBe("Zeile 2");
  });

  it("take an empty string as no name", () => {
    const action = contextMenuRegistry.copy!;
    const { names, actionName } = createLabels(() => ({
      toolbar: "",
      toolbarActions: { bold: "" },
      rowHandle: () => "",
      menuActions: { copy: "" },
    }));
    expect(names.toolbar).toBe("Editor toolbar");
    expect(names.toolbarActions.bold).toBe("Bold");
    expect(names.rowHandle(2)).toBe("Row 2 actions");
    expect(actionName(action)).toBe(action.label);
  });

  it("survive a host function that throws, and report it", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const heard = vi.fn();
    const release = onEditorError(heard);
    const labels: EditorLabels = {
      tableCell: () => {
        throw new Error("host");
      },
    };
    const { names } = createLabels(() => labels);
    expect(names.tableCell(3, 4)).toBe("Insert 3 by 4 table");
    expect(names.tableCell(3, 5)).toBe("Insert 3 by 5 table");
    expect(heard, "once per function").toHaveBeenCalledTimes(1);
    release();
  });
});
