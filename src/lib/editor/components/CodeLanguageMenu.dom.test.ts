// The code block's language list, mounted the way its node view mounts it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import CodeLanguageMenu from "./CodeLanguageMenu.svelte";
import { ensureExtraGrammars, resetGrammarMemo } from "../code-grammars";
import type { CodeBlockNames } from "../code-languages";

let teardown: () => void = () => {};

function open(options: { language?: string; names?: CodeBlockNames; owner?: string } = {}) {
  const text = document.createElement("div");
  text.className = "tiptap";
  if (options.owner) text.setAttribute("data-ed-editor-owner", options.owner);
  const trigger = document.createElement("button");
  text.append(trigger);
  document.body.append(text);
  const onPick = vi.fn();
  const onClose = vi.fn();
  const instance = mount(CodeLanguageMenu, {
    target: document.body,
    props: { trigger, language: options.language ?? "", names: options.names, onPick, onClose },
  });
  flushSync();
  const close = () => void unmount(instance);
  teardown = close;
  const panel = document.querySelector<HTMLElement>(".code-lang-menu")!;
  const list = panel.querySelector<HTMLElement>('[role="listbox"]')!;
  const rows = () => [...list.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  const row = (label: string) => rows().find((r) => r.textContent?.trim() === label);
  const press = (key: string) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    (document.activeElement ?? list).dispatchEvent(event);
    return event;
  };
  return { trigger, panel, list, rows, row, press, onPick, onClose, close };
}

beforeEach(() => document.body.replaceChildren());
afterEach(() => {
  teardown();
  teardown = () => {};
  vi.restoreAllMocks();
});

describe("CodeLanguageMenu", () => {
  it("puts the listbox on the scrolling list, not on the panel around it", () => {
    const { panel, list, rows } = open();
    expect(panel.classList.contains("ed-panel")).toBe(true);
    // docs/details/editor-accessibility.md §Popup roles are not uniform.
    expect(panel.getAttribute("role")).toBeNull();
    expect(list.getAttribute("aria-label")).toBe("Code language");
    expect(rows()[0]?.textContent?.trim()).toBe("auto");
  });

  it("carries its editor's owner id, which the find shortcut reads", () => {
    expect(open({ owner: "editor-7" }).panel.getAttribute("data-ed-editor-owner")).toBe("editor-7");
  });

  it("points the trigger at the list only while it is open", () => {
    const { trigger, list, close } = open();
    expect(list.id).toBeTruthy();
    expect(trigger.getAttribute("aria-controls")).toBe(list.id);
    close();
    expect(trigger.getAttribute("aria-controls")).toBeNull();
  });

  it("selects and focuses the current language, and lists one no grammar covers", () => {
    const { rows } = open({ language: "not-a-grammar" });
    const selected = rows().filter((r) => r.getAttribute("aria-selected") === "true");
    expect(selected.map((r) => r.textContent?.trim())).toEqual(["not-a-grammar"]);
    expect(selected[0]!.classList.contains("is-on")).toBe(true);
    expect(document.activeElement).toBe(selected[0]);
  });

  it("uses the host's words for the entries that are words", () => {
    const { list, row } = open({
      names: { language: "Sprache", auto: "automatisch", web: "Netz" },
    });
    expect(list.getAttribute("aria-label")).toBe("Sprache");
    expect(row("automatisch")).toBeDefined();
    const headings = [...list.querySelectorAll(".code-lang-group")].map((h) =>
      h.textContent?.trim(),
    );
    expect(headings).toContain("Netz");
  });

  it("reports a pick by grammar id", () => {
    const { row, onPick } = open();
    row("Python")!.click();
    expect(onPick).toHaveBeenCalledExactlyOnceWith("python");
  });

  it("Escape closes and returns focus to the trigger", () => {
    const { press, onClose, trigger } = open();
    expect(press("Escape").defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(trigger);
  });

  it("Tab closes and leaves focus to the browser", () => {
    const { press, onClose, trigger } = open();
    expect(press("Tab").defaultPrevented).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(trigger);
  });

  it("arrows move through the rows", () => {
    const { press, rows } = open();
    press("ArrowDown");
    expect(document.activeElement).toBe(rows()[1]);
    press("End");
    expect(document.activeElement).toBe(rows().at(-1));
  });

  it("handles a key before the editor's own listener on the wrapper sees it", () => {
    let seen: boolean | undefined;
    const listen = (e: Event) => (seen = e.defaultPrevented);
    document.body.addEventListener("keydown", listen);
    try {
      open().press("Escape");
      expect(seen).toBe(true);
    } finally {
      document.body.removeEventListener("keydown", listen);
    }
  });

  it("closes on a press elsewhere, not on one in the menu or on the trigger", () => {
    const { rows, trigger, onClose } = open();
    const pressOn = (el: Element) =>
      el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
    pressOn(rows()[2]!);
    pressOn(trigger);
    expect(onClose).not.toHaveBeenCalled();
    pressOn(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("is placed by its laid-out size, not the one the entrance animation scales", () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.matches(".code-lang-menu")
        ? new DOMRect(0, 0, 194, 0)
        : new DOMRect(400, 100, 100, 20);
    });
    // Right edges line up: 500 - 200.
    expect(open().panel.style.left).toBe("300px");
  });

  it("adds the late grammars to an open list and keeps focus on its row", async () => {
    resetGrammarMemo();
    const { lowlight } = await import("../code-grammars");
    const real = lowlight.listLanguages.bind(lowlight);
    const late = ["powershell", "dockerfile", "nginx"];
    let loaded = false;
    vi.spyOn(lowlight, "listLanguages").mockImplementation(() =>
      real().filter((id) => loaded || !late.includes(id)),
    );
    const { rows, row } = open({ language: "powershell" });
    // Stored before its grammar loaded: listed last, under its raw id.
    expect(rows().at(-1)?.textContent?.trim()).toBe("powershell");
    const focused = document.activeElement;
    expect(focused).toBe(rows().at(-1));

    loaded = true;
    await ensureExtraGrammars();
    await Promise.resolve();
    expect(row("Dockerfile")).toBeDefined();
    const current = rows().filter((r) => r.getAttribute("aria-selected") === "true");
    expect(current).toEqual([row("PowerShell")]);
    expect(document.activeElement).toBe(current[0]);
  });
});
