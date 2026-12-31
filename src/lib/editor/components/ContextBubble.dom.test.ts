/**
 */
import { Highlighter, Palette } from "@lucide/svelte";
import { createCaretTick } from "../state/caret-tick.svelte";
import { editorMenus } from "../menu-config";
import { resolve } from "node:path";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { mount, unmount, tick } from "svelte";
import type { Editor } from "@tiptap/core";
import ContextBubble from "./ContextBubble.svelte";
import { createBubbleState } from "../state/bubble.svelte";
import { createPanelState } from "../state/panel.svelte";
import { contextMenuRegistry, type ContextMenuAction } from "../menu-actions";
import type { EditorMenusConfig } from "../menu-config";
import { a11yNestingIsExercised, a11yNestingOffenders } from "../testing/a11y-nesting";
import { blankSourceComments } from "../testing/fence-blank";
import { HIGHLIGHT_COLORS, TEXT_COLORS, type PaletteId } from "../constants";
import type { PaletteConfig } from "../state/shell";
import { readSource } from "../testing/read-source";

// In a table a text selection adds ONE table action, `mergeOrSplit`, the only one that acts on the
// selection. The band actions belong to the handles' menu. See docs/details/editor-bubbles.md §The
// action row is one list.

function makeEditor(
  inTable: boolean,
  inCodeBlock: boolean,
  chain: Record<string, ReturnType<typeof vi.fn>>,
) {
  const editor = {
    isActive: (name: string) =>
      (inTable && name === "table") || (inCodeBlock && name === "codeBlock"),
    chain: () => chain,
    // `openTableMenu` places the bubble from the selection's coordinates.
    view: { coordsAtPos: () => ({ top: 200, bottom: 220, left: 100, right: 150 }) },
    // A multi-cell selection: `mergeOrSplitArm` reads these two offsets, and without them the
    // button is disabled and a click would prove nothing.
    state: { selection: { from: 1, to: 4, $anchorCell: 1, $headCell: 2 } },
  };
  return editor as unknown as Editor;
}

/**
 * Built here, because `state/shell.ts` would build the whole store graph. This surface reads only
 * `ctxId` and `icon`.
 */
const TEST_PALETTES: Record<PaletteId, PaletteConfig> = {
  color: {
    action: "textColor",
    icon: Palette,
    colors: TEXT_COLORS,
    ctxId: "ctxColor",
    current: () => null,
    pick: () => {},
  },
  highlight: {
    action: "highlight",
    icon: Highlighter,
    colors: HIGHLIGHT_COLORS,
    ctxId: "ctxHighlight",
    current: () => null,
    pick: () => {},
  },
  ctxColor: {
    action: "textColor",
    icon: Palette,
    colors: TEXT_COLORS,
    ctxId: "ctxColor",
    current: () => null,
    pick: () => {},
  },
  ctxHighlight: {
    action: "highlight",
    icon: Highlighter,
    colors: HIGHLIGHT_COLORS,
    ctxId: "ctxHighlight",
    current: () => null,
    pick: () => {},
  },
};

function makeChain() {
  const chain: Record<string, unknown> = {};
  for (const n of ["focus", "addRowBefore", "addRowAfter", "toggleBold", "mergeCells", "splitCell"])
    chain[n] = vi.fn(() => chain);
  chain.run = vi.fn(() => true);
  return chain as Record<string, ReturnType<typeof vi.fn>>;
}

/** A config holding one host action, as the component builds it from `actions`. */
const hostMenus = (ids: string[], action: ContextMenuAction) =>
  ({ text: { edit: ids }, hostActions: [action] }) as unknown as EditorMenusConfig;

async function mountBubble(opts: {
  inTable: boolean;
  inCodeBlock?: boolean;
  readonly: boolean;
  /**
   * A `menus` override for one section, so that a case can list an action the default config does
   * not name.
   */
  menus?:
    | EditorMenusConfig
    | {
        text?: { edit: string[]; readonly?: string[] };
        /** This surface reads only `edit`. */
        table?: { edit: string[]; readonly?: string[] };
      };
}) {
  const chain = makeChain();
  const editor = makeEditor(opts.inTable, opts.inCodeBlock ?? false, chain);
  const panel = createPanelState({ getReadonly: () => opts.readonly });
  const bubble = createBubbleState({
    getEditor: () => editor,
    getContainerEl: () => document.body,
    getReadonly: () => opts.readonly,
    getOpenMenu: () => panel.openMenu,
    getMenus: () => editorMenus,
    caretTick: createCaretTick(),
    closeOrphanPalettes: () => {},
  });
  const anchor = document.createElement("div");
  anchor.getBoundingClientRect = () =>
    ({ left: 100, top: 200, right: 150, bottom: 220, width: 50, height: 20 }) as DOMRect;
  document.body.append(anchor);
  bubble.open("text", anchor);

  const instance = mount(ContextBubble, {
    target: document.body,
    props: {
      bubble,
      panel,
      readonly: opts.readonly,
      palettes: TEST_PALETTES,
      menus: opts.menus as unknown as EditorMenusConfig | undefined,
      withEditor: (fn: (e: Editor) => void) => {
        fn(editor);
        return true;
      },
      editor,
    },
  });
  await tick();
  return { instance, bubble, chain };
}

describe("the focus latch across a keyed surface swap", () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  /** The reclaim is one microtask deep (`deferDocumentRefocus`). */
  async function settleReclaim() {
    await new Promise((r) => setTimeout(r, 0));
  }

  it("still reclaims focus when the latch belongs to the live shell", async () => {
    // The CONTROL: without it, the case below would pass for a surface that
    // never reclaims at all.
    const { instance, bubble, chain } = await mountBubble({ inTable: false, readonly: false });
    bubble.focused = true;
    chain.focus!.mockClear();
    bubble.close();
    await settleReclaim();
    expect(chain.focus, "a close with the latch set hands the caret back").toHaveBeenCalled();
    await unmount(instance);
  });

  it("is released when the bubble is rebuilt for a dialog surface", async () => {
    // The `{#key view.isDialog}` remount replaces the subtree that may hold focus, and a removed
    // node does not reliably fire `focusout`. A latch left set would make the next close pull the
    // caret from whatever the user clicked.
    const { instance, bubble, chain } = await mountBubble({ inTable: false, readonly: false });
    bubble.focused = true;
    bubble.link.open = true;
    await tick();
    chain.focus!.mockClear();
    bubble.close();
    await settleReclaim();
    expect(chain.focus, "the rebuilt shell must not inherit the latch").not.toHaveBeenCalled();
    await unmount(instance);
  });
});

describe("ContextBubble table section", () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  /**
   * `bubble.announce` re-sets the live region on a 0 ms timer, so the message is readable only
   * after a timer has run.
   */
  async function settleTimers() {
    await new Promise((r) => setTimeout(r, 5));
    await tick();
  }

  afterEach(async () => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  function asyncFailingAction(id: string) {
    return hostMenus([id], {
      id,
      label: "Copy link",
      menu: "text",
      // The copy flag picks the failure message a clipboard rejection produces.
      copies: true,
      // Resolves false, as a clipboard action does on a rejection.
      run: () => Promise.resolve(false),
    });
  }

  it("a FAILED async action does not announce against a target the user has left", async () => {
    // The failure half gates on the target as the success half does: the live region is always
    // mounted, and a clipboard rejection is later than the click, so an ungated write would be
    // spoken against a selection the user never tried to copy.
    const config = asyncFailingAction("copy");
    const { instance, bubble } = await mountBubble({
      inTable: false,
      readonly: false,
      menus: config,
    });
    const btn = [...document.body.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === "Copy link",
    );
    expect(btn, "the registered action renders a button").toBeTruthy();
    btn!.click();
    // The anchor moves before the promise settles.
    const moved = document.createElement("div");
    document.body.append(moved);
    bubble.open("text", moved);
    await settleTimers();
    expect(bubble.liveMessage, "nothing is announced for an abandoned target").toBe("");
    await unmount(instance);
  });

  it("a FAILED async action still announces while the user is on the target", async () => {
    // The converse, without which the guard above would pass by never reporting anything.
    const config = asyncFailingAction("copy");
    const { instance, bubble } = await mountBubble({
      inTable: false,
      readonly: false,
      menus: config,
    });
    const btn = [...document.body.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === "Copy link",
    );
    expect(btn).toBeTruthy();
    btn!.click();
    // Not a fixed wait: the message has a timer of its own, which a busy machine runs late.
    await vi.waitFor(() =>
      expect(bubble.liveMessage, "the failure is still reported").toBe("Could not copy"),
    );
    await unmount(instance);
  });

  it("adds NO table group to the automatic bubble inside a table", async () => {
    // The automatic selection bubble carries neither merge/split (`TableCellHandle`) nor the band
    // actions (the handles' menu), so a selection inside a table gets the same row as one outside
    // it.
    const { instance } = await mountBubble({ inTable: true, readonly: false });
    try {
      for (const label of [
        "Merge or split cells",
        "Insert row above",
        "Delete table",
        "Toggle header row",
      ]) {
        expect(
          document.body.querySelector(`button[aria-label="${label}"]`),
          `${label} is not in the automatic bubble`,
        ).toBe(null);
      }
      expect(document.body.querySelector(".ed-bubble")).not.toBe(null);
    } finally {
      await unmount(instance);
    }
  });

  it("renders the table group ALONE for the bubble the user asked for", async () => {
    // `Alt+Shift+T` / the ContextMenu key open it through `openTableMenu`, which
    // marks the target. That is on demand, so it is the one place the group shows.
    const { instance, bubble } = await mountBubble({ inTable: true, readonly: false });
    try {
      expect(bubble.openTableMenu()).toBe(true);
      await tick();
      const labels = [...document.body.querySelectorAll(".ed-row button")].map((b) =>
        b.getAttribute("aria-label"),
      );
      expect(labels).toEqual(["Merge or split cells"]);
    } finally {
      await unmount(instance);
    }
  });

  it("dispatches merge/split through the registry and closes the menu", async () => {
    const { instance, bubble, chain } = await mountBubble({ inTable: true, readonly: false });
    try {
      bubble.openTableMenu();
      await tick();
      (
        document.body.querySelector(
          'button[aria-label="Merge or split cells"]',
        ) as HTMLButtonElement
      ).click();
      await tick();
      expect(chain.mergeCells).toHaveBeenCalled();
      expect(bubble.current).toBe(null);
    } finally {
      await unmount(instance);
    }
  });

  it("omits the table group outside tables", async () => {
    const { instance } = await mountBubble({ inTable: false, readonly: false });
    try {
      expect(document.body.querySelector('button[aria-label="Merge or split cells"]')).toBe(null);
      expect(document.body.querySelector(".ed-bubble")).not.toBe(null);
    } finally {
      await unmount(instance);
    }
  });

  it("narrows to Copy for a text selection inside a code block", async () => {
    // A code block holds no marks and no link. Asserted as an exact list: disabling the rows would
    // still leave them on screen.
    const { instance } = await mountBubble({
      inTable: false,
      inCodeBlock: true,
      readonly: false,
    });
    try {
      const labels = [...document.body.querySelectorAll(".ed-row button")].map((b) =>
        b.getAttribute("aria-label"),
      );
      expect(labels).toEqual(["Copy"]);
    } finally {
      await unmount(instance);
    }
  });

  /**
   * An action id listed in BOTH `menus.text.edit` and `menus.table.edit`, which is supported. The
   * merged `{#each}` is keyed on `action.id`, and Svelte throws on a duplicate key. Every assertion
   * is positive, so that deleting everything does not pass.
   */
  it("renders an action listed in both sections once, instead of throwing", async () => {
    // `mergeOrSplit` is the one id that can be in both lists on this surface: the text row wins and
    // the table duplicate is dropped.
    const { instance } = await mountBubble({
      inTable: true,
      readonly: false,
      menus: {
        text: { edit: ["bold", "mergeOrSplit"] },
      },
    });
    try {
      const labels = [...document.body.querySelectorAll(".ed-row button")].map((b) =>
        b.getAttribute("aria-label"),
      );
      expect(
        labels.filter((l) => l === "Bold"),
        "the text row renders",
      ).toHaveLength(1);
      expect(
        labels.filter((l) => l === "Merge or split cells"),
        "the shared id appears once",
      ).toHaveLength(1);
    } finally {
      await unmount(instance);
    }
  });

  it("does not steal arrow keys while editing the link form", async () => {
    const { instance, bubble } = await mountBubble({ inTable: false, readonly: false });
    try {
      await bubble.link.openForm("", "replace");
      await tick();
      const input = document.body.querySelector(
        'input[placeholder^="Link URL"]',
      ) as HTMLInputElement;
      const event = new KeyboardEvent("keydown", {
        key: "ArrowRight",
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    } finally {
      await unmount(instance);
    }
  });

  // EVERY button of the form's action row: an Escape that got past the form would reach the
  // bubble's keydown, close it and move the caret. The row is enumerated, so a new control is
  // covered without being added here.
  const escapeClosesOnlyTheForm = async (label: string) => {
    const { instance, bubble } = await mountBubble({ inTable: false, readonly: false });
    try {
      await bubble.link.openForm("https://example.com", "replace");
      await tick();
      const buttons = [
        ...(document.body.querySelectorAll(".ed-bubble button") as NodeListOf<HTMLButtonElement>),
      ].filter((b) => !b.disabled);
      expect(buttons.length, "the form rendered buttons").toBeGreaterThan(1);
      // The LAST enabled button — the one that sits last in the row.
      const target = buttons.at(-1)!;
      expect(target.getAttribute("aria-label") ?? target.textContent, label).toBeTruthy();
      target.focus();
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
      await tick();
      expect(bubble.link.open, `${label}: the form closed`).toBe(false);
      expect(bubble.current, `${label}: the bubble survived`).not.toBeNull();
    } finally {
      await unmount(instance);
    }
  };

  it("Escape on the form SUBMIT button closes only the form", () =>
    escapeClosesOnlyTheForm("submit"));

  it("Escape on the LAST action-row control closes only the form", () =>
    escapeClosesOnlyTheForm("last action-row control"));

  it("Escape on the DISABLED open-link proxy closes only the form", async () => {
    // The DISABLED state, which the case above filters out: the focusable element is then
    // `TipWrap`'s proxy span.
    const { instance, bubble } = await mountBubble({ inTable: false, readonly: false });
    try {
      // An EMPTY url, so the open-link control is unavailable.
      await bubble.link.openForm("", "replace");
      await tick();
      const proxy = [
        ...document.body.querySelectorAll<HTMLElement>('.ed-bubble .ed-tbc[role="button"]'),
      ].find((p) => p.getAttribute("aria-label") === "Open link");
      expect(proxy, "the disabled open-link proxy is on screen").toBeTruthy();
      proxy!.focus();
      proxy!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
      await tick();
      expect(bubble.link.open, "the form closed").toBe(false);
      expect(bubble.current, "the bubble survived").not.toBeNull();
    } finally {
      await unmount(instance);
    }
  });

  it("re-clamps the bubble when the viewport resizes while it is open", async () => {
    // No layout here, so stub a 600px bubble surface to exercise the clamp path
    // instead of the unmeasured fallback.
    const width = vi
      .spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.classList.contains("ed-bubble") ? 600 : 0;
      });
    const origWidth = window.innerWidth;
    try {
      const { instance, bubble } = await mountBubble({ inTable: false, readonly: false });
      try {
        const edge = document.createElement("div");
        edge.getBoundingClientRect = () =>
          ({ left: 900, top: 200, right: 950, bottom: 220, width: 50, height: 20 }) as DOMRect;
        document.body.append(edge);
        bubble.open("text", edge);
        await tick();
        const el = document.body.querySelector(".ed-bubble") as HTMLDivElement;
        // Anchor x 925, half-width 300 → left edge 625, clamped to
        // 1024 − 600 − 8 = 416 → center 716.
        expect(el.style.left).toBe("716px");
        window.innerWidth = 500;
        window.dispatchEvent(new Event("resize"));
        // The viewport sync is rAF-coalesced (a resize burst fires many
        // events and each one is a layout read).
        await new Promise((r) => requestAnimationFrame(() => r(null)));
        await tick();
        // The 600px bubble no longer fits: pinned to the margin → center 308.
        expect(el.style.left).toBe("308px");
      } finally {
        await unmount(instance);
      }
    } finally {
      width.mockRestore();
      window.innerWidth = origWidth;
    }
  });

  it("omits table actions in readonly even inside a table", async () => {
    const { instance } = await mountBubble({ inTable: true, readonly: true });
    try {
      expect(document.body.querySelector('button[aria-label="Insert row above"]')).toBe(null);
    } finally {
      await unmount(instance);
    }
  });
});

/**
 * The link preview card renders one button per action of `menus.link.edit`, and each takes its
 * disabled state from the loop variable: an unsafe href must not disable Edit link and Remove link,
 * the only ways to recover. See docs/details/editor-bubbles-actions.md §The bubble's action predicates.
 */
describe("ContextBubble link card: per-action disabled state", () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });
  afterEach(() => {
    document.body.replaceChildren();
  });

  async function mountLinkCard(href: string) {
    const chain = makeChain();
    const editor = makeEditor(false, false, chain);
    const panel = createPanelState({ getReadonly: () => false });
    const bubble = createBubbleState({
      getEditor: () => editor,
      getContainerEl: () => document.body,
      getReadonly: () => false,
      getOpenMenu: () => panel.openMenu,
      getMenus: () => editorMenus,
      caretTick: createCaretTick(),
      closeOrphanPalettes: () => {},
    });
    const anchor = document.createElement("a");
    anchor.setAttribute("href", href);
    anchor.getBoundingClientRect = () =>
      ({ left: 100, top: 200, right: 150, bottom: 220, width: 50, height: 20 }) as DOMRect;
    document.body.append(anchor);
    bubble.open("link", anchor);

    const instance = mount(ContextBubble, {
      target: document.body,
      props: {
        bubble,
        panel,
        readonly: false,
        palettes: TEST_PALETTES,
        withEditor: (fn: (e: Editor) => void) => {
          fn(editor);
          return true;
        },
        editor,
      },
    });
    await tick();
    return { instance, bubble };
  }

  function cardButtons(): HTMLButtonElement[] {
    return [...document.body.querySelectorAll<HTMLButtonElement>(".ed-linkcard-act")];
  }

  /**
   * Mounts the bubble over an IMAGE, which renders the ACTION ROW with the href-gated actions. A
   * link renders the preview card instead.
   */
  async function mountImageRow(src: string) {
    const chain = makeChain();
    const editor = makeEditor(false, false, chain);
    const panel = createPanelState({ getReadonly: () => false });
    const bubble = createBubbleState({
      getEditor: () => editor,
      getContainerEl: () => document.body,
      getReadonly: () => false,
      getOpenMenu: () => panel.openMenu,
      getMenus: () => editorMenus,
      caretTick: createCaretTick(),
      closeOrphanPalettes: () => {},
    });
    const img = document.createElement("img");
    img.setAttribute("src", src);
    img.getBoundingClientRect = () =>
      ({ left: 100, top: 200, right: 150, bottom: 220, width: 50, height: 20 }) as DOMRect;
    document.body.append(img);
    bubble.open("image", img);

    const instance = mount(ContextBubble, {
      target: document.body,
      props: {
        bubble,
        panel,
        readonly: false,
        palettes: TEST_PALETTES,
        withEditor: (fn: (e: Editor) => void) => {
          fn(editor);
          return true;
        },
        editor,
      },
    });
    await tick();
    return { instance, bubble };
  }

  it("disables ONLY the href-gated actions when the href is unsafe", async () => {
    // `open` and `copy` are both href-gated; `editLink` and `removeLink` stay live as the ways to
    // fix or delete the link.
    const { instance } = await mountLinkCard("javascript:alert(1)");
    try {
      const byLabel = new Map(cardButtons().map((b) => [b.getAttribute("aria-label"), b]));
      expect([...byLabel.keys()].sort()).toEqual(["Copy URL", "Edit", "Open", "Remove"]);
      expect(byLabel.get("Open")!.disabled, "open is gated on the href").toBe(true);
      expect(byLabel.get("Copy URL")!.disabled, "copying the URL is gated too").toBe(true);
      expect(byLabel.get("Edit")!.disabled, "the recovery route stays available").toBe(false);
      expect(byLabel.get("Remove")!.disabled, "so does deleting it").toBe(false);
    } finally {
      await unmount(instance);
    }
  });

  it("leaves every action enabled for a safe href", async () => {
    // The non-vacuity half: an all-disabled card would satisfy the test above.
    const { instance } = await mountLinkCard("https://example.com/page");
    try {
      expect(cardButtons().length).toBeGreaterThan(0);
      for (const b of cardButtons())
        expect(b.disabled, b.getAttribute("aria-label") ?? "").toBe(false);
    } finally {
      await unmount(instance);
    }
  });

  it("puts the unsafe reason only on the href-gated actions", async () => {
    const { instance } = await mountLinkCard("javascript:alert(1)");
    try {
      const tips = [...document.body.querySelectorAll(".ed-tbc[data-tip]")].map((el) =>
        el.getAttribute("data-tip"),
      );
      // Twice — on Open and Copy URL — and not on Edit/Remove, whose labels
      // must survive (WCAG 2.5.3: the tip explains, the name does not change).
      expect(tips.filter((t) => t === "Unsafe link — not opened")).toHaveLength(2);
      expect(tips).toContain("Edit");
      expect(tips).toContain("Remove");
    } finally {
      await unmount(instance);
    }
  });

  it("gives the ACTION ROW the same reason the card does", async () => {
    // A disabled action in the ACTION ROW explains itself, as the card does. The image bubble is
    // the reachable case: an image whose `src` fails `isSafeHref` renders the row.
    const { instance } = await mountImageRow("data:image/png;base64,AAAA");
    try {
      const byLabel = new Map(
        [...document.body.querySelectorAll<HTMLButtonElement>(".ed-cmb")].map((b) => [
          b.getAttribute("aria-label"),
          b,
        ]),
      );
      // The row's Open button is disabled…
      const open = byLabel.get("Open");
      expect(open, "the action row renders an Open button").toBeTruthy();
      expect(open!.disabled).toBe(true);
      // …and its tip carries the reason, while the NAME stays the label
      // (WCAG 2.5.3).
      const tip = open!.closest(".ed-tbc");
      expect(tip?.getAttribute("data-tip")).toBe("Unsafe link — not opened");
      expect(open!.getAttribute("aria-label")).toBe("Open");
    } finally {
      await unmount(instance);
    }
  });

  it("does not disable an href-gated id on a target that has no url at all", async () => {
    // "No url" and "an unsafe url" are different answers, and only the second disables a control:
    // `isSafeHref('')` is false.
    const config = hostMenus(["copy"], {
      id: "copy",
      label: "Copy",
      menu: "text",
      needsSafeHref: true,
      run: () => Promise.resolve(true),
    });
    const chain = makeChain();
    const editor = makeEditor(false, false, chain);
    const panel = createPanelState({ getReadonly: () => false });
    const bubble = createBubbleState({
      getEditor: () => editor,
      getContainerEl: () => document.body,
      getReadonly: () => false,
      getOpenMenu: () => panel.openMenu,
      getMenus: () => editorMenus,
      caretTick: createCaretTick(),
      closeOrphanPalettes: () => {},
    });
    const anchor = document.createElement("div");
    anchor.getBoundingClientRect = () =>
      ({ left: 100, top: 200, right: 150, bottom: 220, width: 50, height: 20 }) as DOMRect;
    document.body.append(anchor);
    bubble.open("text", anchor);
    const instance = mount(ContextBubble, {
      target: document.body,
      props: {
        bubble,
        panel,
        readonly: false,
        palettes: TEST_PALETTES,
        menus: config as unknown as EditorMenusConfig,
        withEditor: (fn: (e: Editor) => void) => {
          fn(editor);
          return true;
        },
        editor,
      },
    });
    await tick();
    try {
      const btn = [...document.body.querySelectorAll("button")].find(
        (b) => b.getAttribute("aria-label") === "Copy",
      );
      expect(btn, "the copy action renders").toBeTruthy();
      expect(btn!.disabled, "and is not disabled for want of a url").toBe(false);
    } finally {
      await unmount(instance);
    }
  });
});

/**
 * The bubble's form wrapper carries no pointer handler. `pointerdown` is delegated, so a
 * `stopPropagation` there would also halt native propagation at the mount root, and
 * `doc-listeners.ts`'s `document` listeners would never hear a press in the form. The same holds
 * for the toolbar's link panel.
 */
describe("the bubble form wrapper does not swallow pointerdown", () => {
  it("no stopPropagation on the bubble form wrapper", () => {
    const src = readSource(
      resolve(process.cwd(), "src/lib/editor/components/ContextBubble.svelte"),
    );
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/<!--[\s\S]*?-->/g, "");
    // Scoped to the wrapper, so an unrelated handler elsewhere in the file is
    // not caught by it.
    const wrapper = /<div\s+class="ed-bubble-form"[\s\S]*?>/.exec(code)?.[0];
    expect(wrapper, "the wrapper is still there — it owns the group role").toBeTruthy();
    expect(wrapper, "and it carries no pointer handler").not.toMatch(
      /onpointerdown|stopPropagation/,
    );
  });

  it("BOTH surfaces that render the shared link form agree", () => {
    // The rule rather than the one site: `LinkForm` is rendered from two
    // callers, and neither may add a pointer handler of its own around it.
    for (const rel of [
      "src/lib/editor/components/ContextBubble.svelte",
      "src/lib/editor/components/PanelSwitch.svelte",
    ]) {
      const code = readSource(resolve(process.cwd(), rel))
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/<!--[\s\S]*?-->/g, "");
      expect(code, `${rel} renders the shared form`).toContain("<LinkForm");
      expect(code, `${rel} does not stop pointerdown around it`).not.toMatch(
        /onpointerdown=\{\(e\) => e\.stopPropagation\(\)\}/,
      );
    }
  });
});

/**
 * The action row is ONE loop over both action sources, so that the two cannot render different
 * ladders.
 */
describe("the bubble action row is directly owned by its toolbar role", () => {
  // The NESTING half of the ARIA contract: `.ed-row` is a real box, so without `role="none"` the
  // tree would be `toolbar` → `generic` → `button`, and toolbar navigation would not enumerate the
  // buttons. The role and name fences cannot see nesting. See docs/details/editor-accessibility.md.
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("renders a toolbar whose widgets are not behind an unnamed box", async () => {
    await mountBubble({
      inTable: false,
      readonly: false,
      menus: { text: { edit: ["bold", "italic"] } },
    });
    expect(
      a11yNestingIsExercised(document.body),
      "the probe really rendered a toolbar that owns buttons",
    ).toBe(true);
    expect(a11yNestingOffenders(document.body)).toEqual([]);
  });

  it("…and the table group, which renders through the same row", async () => {
    const { bubble } = await mountBubble({
      inTable: true,
      readonly: false,
      menus: { table: { edit: ["mergeOrSplit"] } },
    });
    bubble.openTableMenu();
    await tick();
    expect(a11yNestingIsExercised(document.body)).toBe(true);
    expect(a11yNestingOffenders(document.body)).toEqual([]);
  });
});

describe("the bubble action row is one loop over one list", () => {
  function actionRowSource(): string {
    const src = readSource(
      resolve(process.cwd(), "src/lib/editor/components/ContextBubble.svelte"),
    );
    const start = src.indexOf("{#snippet actionRow()}");
    expect(start, "the snippet exists").toBeGreaterThan(-1);
    const code = src
      .slice(start)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/<!--[\s\S]*?-->/g, "");
    return code.slice(0, code.indexOf("{/snippet}"));
  }

  it("iterates the combined list once", () => {
    const row = actionRowSource();
    const loops = row.match(/\{#each\b/g) ?? [];
    expect(loops, "exactly one loop, not one per action source").toHaveLength(1);
    expect(row, "and it iterates the view's rows").toMatch(/\{#each\s+view\.rows\b/);
  });

  it("the ladder appears once, with both branches fed from one row state", () => {
    const row = actionRowSource();
    expect(row.match(/\{#if palette\}/g) ?? [], "one palette branch").toHaveLength(1);
    // One wrapper around both branches, and both controls read the row's own state.
    expect(row.match(/<TipWrap\b/g) ?? [], "one wrapper for both").toHaveLength(1);
    expect(
      row.match(/disabled=\{row\.disabled\}/g) ?? [],
      "the wrapper and both controls",
    ).toHaveLength(3);
  });

  it("has ONE divider arm, and no group boundary any more", () => {
    const row = actionRowSource();
    expect(row, "one arm: the danger divider").toMatch(
      /\{#if\s+row\.action\.danger\s*&&\s*i\s*>\s*0\s*\}/,
    );
    expect(row, "the table/text group boundary is gone").not.toMatch(/groupSeparatorAt/);
    expect(row.match(/ed-sep ed-sep--tight/g) ?? []).toHaveLength(1);
  });

  it("the danger separator is guarded against being the first child", () => {
    // A divider is never a row's first flex child. The group divider is `-1` for that, and the
    // danger divider needs the same index guard: a config may list a `danger` action first.
    const row = actionRowSource();
    expect(row, "the danger arm tests the index").toMatch(
      /\{#if\s+row\.action\.danger\s*&&\s*i\s*>\s*0\s*\}/,
    );
    // No separator is emitted without a guard. The group's own arm is guarded by its `-1`, so this
    // looks for a bare `{#if row.action.danger}` or `{#if danger}`.
    const bareArm = /\{#if\s+(?:row\.)?(?:action\.)?danger\s*\}\s*<span[^>]*ed-sep/;
    expect(row, "no separator arm is unguarded").not.toMatch(bareArm);
  });
});

/**
 * `runBubbleAction` is `async`, so a synchronous throw inside it becomes a rejected promise, and
 * the caller has to float it with its handler. A SHAPE assertion, because no module code can reach
 * that throw: every editor read in the function is guarded.
 */
describe("the bubble action dispatch carries its rejection handler", () => {
  function bubbleScript(): string {
    return ["state/bubble-view.svelte.ts", "components/ContextBubble.svelte"]
      .map((rel) => readSource(resolve(process.cwd(), "src/lib/editor", rel)))
      .join("\n")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/<!--[\s\S]*?-->/g, "");
  }

  it("calls runBubbleAction exactly once, and inside fireAndForget", () => {
    const script = bubbleScript();
    // The declaration and the one call.
    expect(script.match(/\brunBubbleAction\s*\(/g) ?? []).toHaveLength(2);
    expect(script).toMatch(/fireAndForget\(\s*runBubbleAction\(/);
  });

  it("floats it through neither an inline arrow nor a bare handler prop", () => {
    const script = bubbleScript();
    // The two ways of calling an async function and throwing its promise away.
    expect(script, "nothing arrows straight at it").not.toMatch(/=>\s*runBubbleAction\s*\(/);
    expect(script, "and it is not handed out as a handler either").not.toMatch(
      /on(?:click|action)=\{runBubbleAction\}/,
    );
  });
});

/**
 * The palette branch of the row goes through the same disabled predicate as the ordinary one. Today
 * no palette id is gated, but `menus` is a host prop, so an action may declare both a palette and
 * `needsSafeHref`.
 */
describe("the bubble palette row goes through the disabled predicate too", () => {
  /**
   * A palette-only action beside one ordinary row, so that the refused row and its neighbour are
   * read in one mount.
   */
  /** No built-in is both, so the registry entry is swapped for the test. */
  function paletteActionOnAnHrefGatedId() {
    const original = contextMenuRegistry.open!;
    contextMenuRegistry.open = {
      id: "open",
      label: "Open link",
      palette: "color",
      needsSafeHref: true,
    };
    return {
      menus: { text: { edit: ["open", "bold"] } },
      release: () => {
        contextMenuRegistry.open = original;
      },
    };
  }

  function rowFor(label: string) {
    const el = [...document.body.querySelectorAll<HTMLButtonElement>(".ed-row button")].find(
      (b) => b.getAttribute("aria-label") === label,
    );
    expect(el, `the "${label}" row rendered`).toBeTruthy();
    return el!;
  }

  beforeEach(() => {
    document.body.replaceChildren();
  });

  it("disables a palette row whose action id the predicate refuses", async () => {
    const { menus, release } = paletteActionOnAnHrefGatedId();
    try {
      const { instance, bubble } = await mountBubble({ inTable: false, readonly: false, menus });
      // The predicate reads the target's URL; `setMirrorHref` is the store's own writer for it.
      bubble.link.setMirrorHref("javascript:alert(1)");
      await tick();

      expect(rowFor("Open link").disabled, "the refused palette row is disabled").toBe(true);
      // The same predicate leaves the ordinary neighbour alone.
      expect(rowFor("Bold").disabled, "its neighbour still is not").toBe(false);
      await unmount(instance);
    } finally {
      release();
    }
  });

  it("leaves the same palette row live for a safe target url", async () => {
    // The other direction, without which the test above would pass for a
    // trigger that renders disabled unconditionally.
    const { menus, release } = paletteActionOnAnHrefGatedId();
    try {
      const { instance, bubble } = await mountBubble({ inTable: false, readonly: false, menus });
      bubble.link.setMirrorHref("https://example.com/page");
      await tick();
      expect(rowFor("Open link").disabled, "a safe target opens its palette").toBe(false);
      await unmount(instance);
    } finally {
      release();
    }
  });

  it("still renders the built-in palette rows enabled on the default config", async () => {
    // The shipped `color` and `highlight` palettes are refused by nothing.
    const { instance } = await mountBubble({ inTable: false, readonly: false });
    try {
      const palettes = [...document.body.querySelectorAll<HTMLButtonElement>(".ed-cmb")];
      expect(palettes.length, "the default text menu renders palette rows").toBeGreaterThan(0);
      for (const p of palettes) expect(p.disabled, p.getAttribute("aria-label") ?? "").toBe(false);
    } finally {
      await unmount(instance);
    }
  });
});

/**
 * The SURFACE ladder: `bubble-view.svelte.ts` derives one `surface.kind` and the template renders
 * one surface per kind. Behaviour only shows that they are exclusive, not their ORDER, which
 * matters because the three inputs read `bubble.current` independently. The derivation is
 * module-private, so the order is pinned on the source.
 */
describe("the bubble surface ladder has ONE precedence", () => {
  /** The derivation and the template, with both comment grammars blanked. */
  function componentSource(): string {
    const src = ["state/bubble-view.svelte.ts", "components/ContextBubble.svelte"]
      .map((rel) => readSource(resolve(process.cwd(), "src/lib/editor", rel)))
      .join("\n");
    return blankSourceComments(src).replace(/<!--[\s\S]*?-->/g, (b) => b.replace(/[^\n]/g, " "));
  }

  /** The index of the closer matching the opener at `open`, or -1. */
  function matchPair(code: string, open: number, opener: string, closer: string): number {
    let depth = 0;
    for (let i = open; i < code.length; i++) {
      if (code[i] === opener) depth++;
      else if (code[i] === closer && --depth === 0) return i;
    }
    return -1;
  }

  /**
   * The body of the `surface` derivation, brace-matched: its return type annotation has braces of
   * its own.
   */
  function surfaceBody(source: string): string {
    const start = source.indexOf("const surface = $derived.by(");
    expect(start, "the surface derivation exists").toBeGreaterThan(-1);
    const arrow = source.indexOf("=>", start);
    const brace = source.indexOf("{", arrow);
    expect(brace, "the derivation has a body").toBeGreaterThan(-1);
    return source.slice(brace + 1, matchPair(source, brace, "{", "}"));
  }

  /**
   * The kind each guarded branch returns, in the order tested. The `\{?` reads a braced branch too,
   * so that reformatting cannot drop one from the list.
   */
  function derivationKinds(source: string): string[] {
    return [
      ...surfaceBody(source).matchAll(/if\s*\([^)]*\)\s*\{?\s*return\s*\{[^}]*?kind:\s*'(\w+)'/g),
    ].map((m) => m[1]!);
  }

  /** The kind the derivation FALLS BACK to — the branch no condition guards. */
  function fallbackKind(source: string): string | null {
    const kinds = [...surfaceBody(source).matchAll(/return\s*\{\s*kind:\s*'(\w+)'/g)].map(
      (m) => m[1]!,
    );
    return kinds.at(-1) ?? null;
  }

  /** The kinds the TEMPLATE renders, in the order its `{#if}` chain tests
   * them. */
  function templateKinds(source: string): string[] {
    return [...source.matchAll(/\{(?:#if|:else\s+if)\s+surface\.kind\s*===\s*'(\w+)'\}/g)].map(
      (m) => m[1]!,
    );
  }

  it("decides the surfaces in one order: image form, link form, card, action row", () => {
    const src = componentSource();
    expect(derivationKinds(src), "the derivation tests its branches in this order").toEqual([
      "image",
      "link",
      "card",
    ]);
    expect(fallbackKind(src), "and falls back to the action row").toBe("actions");
  });

  it("the form group is not named after the surface that already names it", async () => {
    // The dialog already carries the shell's name, so the group names what is inside it.
    const { instance, bubble } = await mountBubble({ inTable: false, readonly: false });
    try {
      await bubble.link.openForm("https://example.com", "replace");
      await tick();
      const dialog = document.body.querySelector('[role="dialog"]');
      const group = document.body.querySelector('.ed-bubble-form[role="group"]');
      expect(dialog, "the bubble is a dialog").toBeTruthy();
      expect(group, "and the form is a group inside it").toBeTruthy();
      expect(
        group?.getAttribute("aria-label"),
        "the group does not repeat the surface name",
      ).not.toBe(dialog?.getAttribute("aria-label"));
      expect(group?.getAttribute("aria-label"), "and it has a name of its own").toBeTruthy();
    } finally {
      await unmount(instance);
    }
  });

  it("the template renders the order the derivation decides", () => {
    // The derivation's order and the template's `{#if}` chain have to agree; the template's
    // `{:else}` is the fallback.
    const src = componentSource();
    expect(templateKinds(src)).toEqual(derivationKinds(src));
    expect(src, "the template's fallback renders the action row").toMatch(
      /\{:else\}\s*\{@render actionRow\(\)\}/,
    );
  });

  it("a reordered ladder fails both halves", () => {
    // THE MUTATION, inline: the card tested before the link form.
    const reordered = [
      "const surface = $derived.by(() => {",
      "	if (imageFormActive) return { kind: 'image', label: 'a' };",
      "	if (showCard) return { kind: 'card', label: 'b' };",
      "	if (showFormActive) return { kind: 'link', label: 'c' };",
      "	return { kind: 'actions', label: 'd' };",
      "});",
    ].join("\n");
    expect(derivationKinds(reordered)).not.toEqual(["image", "link", "card"]);
    expect(derivationKinds(reordered), "the ladder really is reordered").toEqual([
      "image",
      "card",
      "link",
    ]);
    // A template that still names the old order now disagrees.
    const staleTemplate = [
      reordered,
      "",
      "{#if surface.kind === 'image'}",
      "{:else if surface.kind === 'link'}",
      "{:else if surface.kind === 'card'}",
      "{:else}",
      "{/if}",
    ].join("\n");
    expect(templateKinds(staleTemplate)).not.toEqual(derivationKinds(staleTemplate));
  });
});
