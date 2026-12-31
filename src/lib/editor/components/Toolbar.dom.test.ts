/**
 * The toolbar's shortcut table: the `kbd` chip and `aria-keyshortcuts` come from two structures
 * (`KEYS`, `K`) with nothing linking them, so the mounted bar is checked for one row giving both.
 * See docs/details/editor-keyboard-shortcuts.md.
 */
import { resolve } from "node:path";
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import Toolbar from "./Toolbar.svelte";
import { createLabels, labelsContextMap } from "../labels-context";
import type { EditorLabels } from "../types";
import { DEFAULT_NAMES } from "../names";
import { createPanelState } from "../state/panel.svelte";
import { markPlatformKnown, resetPlatformMemo } from "../shortcuts";
import { createToolbarState } from "../state/toolbar.svelte";
import { readSource } from "../testing/read-source";

type Deps = Record<string, unknown>;

/** A toolbar with no editor behind it: `withEditor` no-ops, which is exactly
 * the pre-mount state the shortcut rendering must survive. */
function makeDeps(): Deps {
  return {
    panel: createPanelState({ getReadonly: () => false }),
    toolbar: createToolbarState(() => null),
    withEditor: () => false,
    pickImage: vi.fn(),
    imageUploading: false,
    ready: true,
  };
}

function mountToolbar(deps: Deps, labels?: EditorLabels) {
  const context = labelsContextMap(labels && createLabels(() => labels));
  const instance = mount(Toolbar, { target: document.body, props: deps as never, context });
  flushSync();
  return instance;
}

type Row = { tip: string; label: string; kbd: string | null; aria: string | null };

/** Every control in the bar, with its tip label, its `data-kbd` chip and the
 * `aria-keyshortcuts` the control announces. The two halves come from
 * different attributes on purpose — that is the pairing under test. */
function readRows(): Row[] {
  return [...document.querySelectorAll(".ed-tb [data-tip]")].map((node) => {
    const wrapper = node as HTMLElement;
    // The control is the wrapper's child button, or the wrapper itself when
    // it proxies a disabled control.
    const control = wrapper.querySelector("button") ?? wrapper;
    const tip = wrapper.dataset.tip ?? "";
    return {
      tip,
      // The control's NAME. The proxy carries it as `aria-label` when it stands
      // in for a disabled button; enabled controls fall back to the tip.
      label: wrapper.getAttribute("aria-label") ?? tip,
      kbd: wrapper.dataset.kbd ?? null,
      aria: control.getAttribute("aria-keyshortcuts"),
    };
  });
}

/** The expected ARIA spelling of a label: `Meta`/`Control` for `Cmd`/`Ctrl`, lowercase letters. */
function expectedAria(kbd: string): string {
  return kbd
    .replace(/^Cmd\+/, "Meta+")
    .replace(/^Ctrl\+/, "Control+")
    .split("+")
    .map((part, i, all) => (i === all.length - 1 ? part.toLowerCase() : part))
    .join("+");
}

beforeEach(() => {
  document.body.replaceChildren();
  resetPlatformMemo();
});

afterEach(() => {
  document.body.replaceChildren();
  resetPlatformMemo();
});

describe("the toolbar is one Tab stop", () => {
  const stops = () => [...document.querySelectorAll<HTMLElement>('.ed-tb [tabindex="0"]')];
  const names = () => stops().map((el) => el.getAttribute("aria-label"));
  const press = (key: string) =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );

  it("starts on the first enabled button and follows the arrows", async () => {
    const instance = mountToolbar(makeDeps());
    try {
      // Undo and Redo lead the bar and are disabled here.
      expect(names()).toEqual(["Block type: Paragraph"]);
      stops()[0]!.focus();
      press("ArrowRight");
      await vi.waitFor(() => expect(names()).toEqual(["Bold"]));
      expect(document.activeElement).toBe(stops()[0]);
      // Home reaches the disabled Undo's proxy, which holds the stop while it has focus.
      press("Home");
      await vi.waitFor(() => expect(names()).toEqual(["Undo"]));
      expect(document.activeElement).toBe(stops()[0]);
    } finally {
      unmount(instance);
    }
  });

  it("stays one stop when a control is disabled", async () => {
    const instance = mountToolbar(makeDeps());
    try {
      document.querySelector<HTMLButtonElement>('.ed-tb button[aria-label="Bold"]')!.disabled =
        true;
      await vi.waitFor(() => expect(stops()).toHaveLength(1));
    } finally {
      unmount(instance);
    }
  });
});

describe("the toolbar consumes only the axis it declares", () => {
  // The axis the bar consumes and the axis it declares are the same. See
  // docs/details/editor-keyboard.md §"The axis a surface CONSUMES".
  it("leaves the vertical arrows to the page and keeps the horizontal ones", () => {
    const instance = mountToolbar(makeDeps());
    try {
      const bar = document.querySelector(".ed-tb") as HTMLElement;
      expect(bar, "the bar is mounted").not.toBeNull();
      expect(bar.getAttribute("aria-orientation"), "the axis this fence reasons about").toBe(
        "horizontal",
      );

      const press = (key: string) => {
        const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        bar.dispatchEvent(e);
        return e.defaultPrevented;
      };

      // The vertical axes belong to the page, not the bar.
      expect(press("ArrowDown"), "ArrowDown is not consumed").toBe(false);
      expect(press("ArrowUp"), "ArrowUp is not consumed").toBe(false);
      // The horizontal one is the bar's, and it is consumed.
      expect(press("ArrowRight"), "ArrowRight is consumed").toBe(true);
      expect(press("ArrowLeft"), "ArrowLeft is consumed").toBe(true);
      // Home/End are axis-independent and stay ours.
      expect(press("Home")).toBe(true);
      expect(press("End")).toBe(true);
    } finally {
      unmount(instance);
    }
  });
});

describe("Toolbar shortcut pairing", () => {
  it("derives every announced shortcut from the same row as its visible label", () => {
    markPlatformKnown();
    const instance = mountToolbar(makeDeps());
    const rows = readRows();
    const shortcutted = rows.filter((r) => r.aria !== null);
    expect(shortcutted.length).toBeGreaterThan(10);

    for (const row of shortcutted) {
      expect(row.kbd, `${row.tip} renders a kbd chip`).toBeTruthy();
      expect(row.aria, `${row.tip} aria matches its label`).toBe(expectedAria(row.kbd!));
    }
    unmount(instance);
  });

  it("pins the keymap every control advertises", () => {
    markPlatformKnown();
    const instance = mountToolbar(makeDeps());
    // The labels are platform-formatted, so the ARIA spelling is pinned. Keyed by name, because a
    // disabled control's `data-tip` is its reason; triggers compose their value into the proxy
    // name, so both are consulted.
    const rows = readRows();
    const byLabel = new Map(rows.map((r) => [r.label, r.aria]));
    const byTip = new Map(rows.map((r) => [r.tip, r.aria]));
    const expect_ = (name: string, aria: string | null) =>
      expect(byLabel.get(name) ?? byTip.get(name), name).toBe(aria);

    expect_("Undo", "Control+z");
    expect_("Redo", "Control+Shift+z");
    expect_("Bold", "Control+b");
    expect_("Italic", "Control+i");
    expect_("Strikethrough", "Control+Shift+s");
    expect_("Inline code", "Control+e");
    expect_("Link", "Control+k");
    expect_("Blockquote", "Control+Shift+b");
    expect_("Code block", "Control+Alt+c");
    expect_("Bullet list", "Control+Shift+8");
    expect_("Numbered list", "Control+Shift+7");
    expect_("Task list", "Control+Shift+9");
    expect_("Divider", "Control+Alt+-");
    expect_("Find & replace", "Control+f");
    // Controls with no shortcut must advertise none.
    expect_("Block type", null);
    expect_("Text color", null);
    expect_("Highlight", null);
    expect_("Align text", null);
    expect_("Image", null);
    // `Alt+Shift+T` is the table menu's, inside a table. It inserts nothing.
    expect_("Insert table", null);
    unmount(instance);
  });

  it("advertises the toolbar bindings mount-editor registers", () => {
    // The pairing above only checks the two halves of a shortcut AGREE. This is
    // the other direction: a binding wired in `mount-editor`'s keydown that no
    // toolbar row advertises.
    markPlatformKnown();
    const instance = mountToolbar(makeDeps());
    const advertised = new Set(
      readRows()
        .map((r) => r.aria)
        .filter((a): a is string => a !== null),
    );
    for (const aria of ["Control+z", "Control+b", "Control+k", "Control+f"])
      expect(advertised, aria).toContain(aria);
    unmount(instance);
  });

  it("marks the bar unavailable until the editor mounts", () => {
    // `inert` is ignored where unsupported, so `aria-disabled` is the fallback: the stylesheet
    // makes no child a hit target.
    const deps = makeDeps();
    deps.ready = false;
    const instance = mountToolbar(deps);
    const bar = document.querySelector(".ed-tb")! as HTMLDivElement;
    // Svelte sets `inert` as a property, which jsdom does not reflect.
    expect(bar.inert).toBe(true);
    expect(bar.getAttribute("aria-disabled")).toBe("true");
    // The fallback covers the keyboard too.
    const loadingButton = bar.querySelector("button")!;
    const enterWhileLoading = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    loadingButton.dispatchEvent(enterWhileLoading);
    expect(enterWhileLoading.defaultPrevented, "Enter cannot activate a loading control").toBe(
      true,
    );
    const spaceWhileLoading = new KeyboardEvent("keydown", {
      key: " ",
      bubbles: true,
      cancelable: true,
    });
    loadingButton.dispatchEvent(spaceWhileLoading);
    expect(spaceWhileLoading.defaultPrevented, "Space cannot activate a loading control").toBe(
      true,
    );
    unmount(instance);

    // …and neither survives the mount.
    const ready = mountToolbar(makeDeps());
    const live = document.querySelector(".ed-tb")! as HTMLDivElement;
    expect(live.inert).toBe(false);
    expect(live.hasAttribute("aria-disabled")).toBe(false);
    // Control case: once ready, Enter belongs to the button again.
    const enterWhenReady = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    live.querySelector("button")!.dispatchEvent(enterWhenReady);
    expect(enterWhenReady.defaultPrevented, "Enter is not stolen from a live toolbar").toBe(false);
    unmount(ready);
  });

  it("keeps the label/aria pair consistent before the platform is known", () => {
    // Editor.svelte's onMount marks the platform ready (through the store's
    // `markPlatformReady`). Before that, labels are platform-neutral so
    // SSR/first paint cannot mismatch on hydration — and the two halves must
    // still agree.
    resetPlatformMemo();
    const instance = mountToolbar(makeDeps());
    for (const row of readRows()) {
      if (!row.aria) continue;
      expect(row.aria, row.tip).toBe(expectedAria(row.kbd!));
    }
    unmount(instance);
  });
});

describe("the bar’s name and the Image button’s name", () => {
  // Two names that must not be constants or status text: the toolbar's (`labels.toolbar`, so that
  // two editors differ and a host can translate it) and the Image button's, which stays "Image"
  // while uploading, as the state belongs in the tip.
  it("takes its accessible name from labels.toolbar, defaulting to the shipped string", () => {
    const fallback = mountToolbar(makeDeps());
    expect(document.querySelector(".ed-tb")!.getAttribute("aria-label")).toBe("Editor toolbar");
    unmount(fallback);
    document.body.replaceChildren();

    const named = mountToolbar(makeDeps(), { toolbar: "Knowledge base toolbar" });
    expect(document.querySelector(".ed-tb")!.getAttribute("aria-label")).toBe(
      "Knowledge base toolbar",
    );
    unmount(named);
  });

  it('keeps the Image button named "Image" while uploading, and puts the state in the tip', () => {
    const instance = mountToolbar({ ...makeDeps(), imageUploading: true });
    const row = [...document.querySelectorAll<HTMLElement>(".ed-tb [data-tip]")].find(
      (node) => node.dataset.tip === "Uploading image…",
    )!;
    expect(row, "the uploading tip is present").toBeTruthy();
    // The proxy IS the control in the disabled state: it carries the name, the
    // busy state and the tip, and the inner button leaves the tab order.
    expect(row.getAttribute("aria-label")).toBe("Image");
    expect(row.getAttribute("aria-busy")).toBe("true");
    expect(row.querySelector("button")!.getAttribute("aria-label")).toBe("Image");
    unmount(instance);

    // Non-vacuity: the same button is named — and tipped — "Image" when idle.
    document.body.replaceChildren();
    mountToolbar(makeDeps());
    const idle = [...document.querySelectorAll<HTMLElement>(".ed-tb [data-tip]")].find((node) =>
      node.querySelector('button[aria-label="Image"]'),
    )!;
    expect(idle.dataset.tip).toBe("Image");
    expect(idle.hasAttribute("aria-busy")).toBe(false);
  });
});

describe("the toolbar label record", () => {
  // A key added to `DEFAULT_NAMES.toolbarActions` type-checks although nothing renders it, so the
  // record and the bar must hold the same set.
  it("has exactly one entry per control the bar renders, and no orphan keys", () => {
    const source = readSource(resolve(process.cwd(), "src/lib/editor/components/Toolbar.svelte"));
    // Read as `names.toolbarActions.…`, or named by a `toggle('…')` row the bar renders.
    const rendered = [...source.matchAll(/\b(?:toolbarActions\.|toggle\(')([A-Za-z]+)/g)].map(
      (m) => m[1],
    );
    expect(new Set(rendered).size, "no name is used twice").toBe(rendered.length);
    expect([...rendered].sort(), "and every id is named by the record").toEqual(
      Object.keys(DEFAULT_NAMES.toolbarActions).sort(),
    );
  });
});
