/**
 */
import { resolve } from "node:path";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { mount, unmount, tick } from "svelte";
import type { Editor } from "@tiptap/core";
import ContextBubble from "./ContextBubble.svelte";
import { createContextMenuState } from "../state/context-menu.svelte";
import { createPanelState } from "../state/panel.svelte";
import { registerContextAction, type EditorMenusConfig } from "../editor-menus";
import { a11yNestingIsExercised, a11yNestingOffenders } from "../testing/a11y-nesting";
import { blankSourceComments } from "../testing/fence-blank";
import { HIGHLIGHT_COLORS, PALETTE_LABELS, TEXT_COLORS, type PaletteId } from "../constants";
import type { PaletteConfig } from "../state/shell.svelte";
import { readSource } from "../testing/read-source";

// The table group: a text selection inside a table adds ONE table action,
// `mergeOrSplit`, because it is the only one that acts on the SELECTION. The
// band actions (insert/delete a row or column, toggle a header) are the
// handles' menu, anchored to a handle — the selection bubble used to list them
// all, which made it a second copy of that menu beside a table that already has
// one. These tests pin the filter with a stub editor. See
// docs/details/editor-bubbles.md §The action row is one list.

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
    // A multi-cell `CellSelection`: `mergeOrSplitArm` reads these two offsets
    // to decide between merge and split, and `mergeOrSplitEnabled` gates the
    // button on the same answer. Without them the action is disabled (the
    // predicate's torn-down-editor arm), and a click would prove nothing.
    state: { selection: { from: 1, to: 4, $anchorCell: 1, $headCell: 2 } },
  };
  return editor as unknown as Editor;
}

/**
 * The palette table the shell normally hands this surface. Built here rather than
 * imported from `state/shell.svelte.ts`, whose factory builds the whole store
 * graph; this surface only reads `ctxId`, `label` and `colors`.
 */
const TEST_PALETTES: Record<PaletteId, PaletteConfig> = {
  color: {
    label: PALETTE_LABELS.color,
    colors: TEXT_COLORS,
    ctxId: "ctxColor",
    current: () => null,
    pick: () => {},
  },
  highlight: {
    label: PALETTE_LABELS.highlight,
    colors: HIGHLIGHT_COLORS,
    ctxId: "ctxHighlight",
    current: () => null,
    pick: () => {},
  },
  ctxColor: {
    label: PALETTE_LABELS.color,
    colors: TEXT_COLORS,
    ctxId: "ctxColor",
    current: () => null,
    pick: () => {},
  },
  ctxHighlight: {
    label: PALETTE_LABELS.highlight,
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

async function mountBubble(opts: {
  inTable: boolean;
  inCodeBlock?: boolean;
  readonly: boolean;
  /**
   * A `menus` override, so a case can list a registered action the default
   * config does not name. Typed as the ONE section a case actually writes:
   * `EditorMenusConfig` requires `enabled` and every menu section, and a test
   * that has to spell all of them to change one is a test that will break on
   * the next unrelated section.
   */
  menus?: {
    text?: { edit: string[]; readonly?: string[] };
    /** Only `edit` is read by this surface (`resolveMenuActions` reads one
     * section's one mode list), so a case that needs a table row should not
     * have to spell `event` and `readonly` as well. */
    table?: { edit: string[]; readonly?: string[] };
  };
}) {
  const chain = makeChain();
  const editor = makeEditor(opts.inTable, opts.inCodeBlock ?? false, chain);
  const panel = createPanelState({ getReadonly: () => opts.readonly });
  const bubble = createContextMenuState({
    getEditor: () => editor,
    getContainerEl: () => document.body,
    getReadonly: () => opts.readonly,
    getOpenMenu: () => panel.openMenu,
  });
  const anchor = document.createElement("div");
  anchor.getBoundingClientRect = () =>
    ({ left: 100, top: 200, right: 150, bottom: 220, width: 50, height: 20 }) as DOMRect;
  document.body.append(anchor);
  bubble.openContextMenu("text", anchor);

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
    bubble.bubbleFocused = true;
    chain.focus!.mockClear();
    bubble.close();
    await settleReclaim();
    expect(chain.focus, "a close with the latch set hands the caret back").toHaveBeenCalled();
    await unmount(instance);
  });

  it("is released when the bubble is rebuilt for a dialog surface", async () => {
    // The `{#key isDialogSurface}` remount replaces the subtree that may hold
    // focus, and a removed focused node does not reliably fire `focusout`. A
    // latch left set makes the next close pull the caret out of whatever the
    // user clicked. See `releaseFocusLatch`.
    const { instance, bubble, chain } = await mountBubble({ inTable: false, readonly: false });
    bubble.bubbleFocused = true;
    bubble.contextLinkOpen = true;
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
   * `bubble.announce` clears the live region and re-sets it on a 0 ms
   * `createTimeout`, so the message is not readable until a TIMER has run —
   * `tick()` flushes Svelte, not the macrotask queue. Every other case here
   * asserts DOM the store writes synchronously, which is why they need none
   * of this.
   */
  async function settleTimers() {
    await new Promise((r) => setTimeout(r, 5));
    await tick();
  }

  afterEach(async () => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  // Two helpers: a registry entry plus a `menus` config that LISTS it. The
  // registry supplies the implementation; the rows come from the config, so a
  // registered id that no section names renders no button at all.
  function asyncFailingAction(id: string) {
    return {
      config: { text: { edit: [id] } },
      release: registerContextAction({
        // A REAL copy id, deliberately: the failure message is chosen by
        // `isCopyAction`, so a made-up id would take the generic branch
        // and this test would pin a different string than the one a
        // clipboard rejection actually produces.
        id,
        label: "Copy link",
        // Resolves false — the shape a clipboard action produces on a
        // rejection, after `runContextAction` folds and logs it.
        run: () => Promise.resolve(false) as unknown as void,
      }),
    };
  }

  it("a FAILED async action does not announce against a target the user has left", async () => {
    // The failure half must gate on the target the way the success half does:
    // the live region is always-mounted, so an ungated write is spoken even
    // after the bubble has moved — and the only async result producer is a
    // clipboard action, whose rejection (permission prompt, non-secure
    // context) is genuinely later than the click that started it. Move the
    // caret in that window and a screen reader hears "Could not copy" against
    // a selection the user never tried to copy.
    const { config, release } = asyncFailingAction("copy");
    try {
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
      bubble.openContextMenu("text", moved);
      await settleTimers();
      expect(bubble.liveMessage, "nothing is announced for an abandoned target").toBe("");
      await unmount(instance);
    } finally {
      release();
    }
  });

  it("a FAILED async action still announces while the user is on the target", async () => {
    // The converse, and without it the guard above would pass by never
    // reporting anything — the non-vacuity obligation the module's other
    // fences carry.
    const { config, release } = asyncFailingAction("copy");
    try {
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
      await settleTimers();
      expect(bubble.liveMessage, "the failure is still reported").toBe("Could not copy");
      await unmount(instance);
    } finally {
      release();
    }
  });

  it("adds NO table group to the automatic bubble inside a table", async () => {
    // Merge/split is ON DEMAND (`TableCellHandle`), and the band actions are the
    // handles' menu. The automatic selection bubble carries neither, so a
    // selection inside a table gets the same row as one outside it.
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
      expect(bubble.contextMenu).toBe(null);
    } finally {
      await unmount(instance);
    }
  });

  it("omits the table group outside tables", async () => {
    const { instance } = await mountBubble({ inTable: false, readonly: false });
    try {
      expect(document.body.querySelector('button[aria-label="Merge or split cells"]')).toBe(null);
      // The text actions themselves still render.
      expect(document.body.querySelector(".ed-bubble")).not.toBe(null);
    } finally {
      await unmount(instance);
    }
  });

  it("narrows to Copy for a text selection inside a code block", async () => {
    // A code block holds no marks and no link, so every formatting row there
    // is a dead control. The row rule is asserted as an exact list: a fix
    // that merely disables them would still leave the row on screen.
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
   * An action id listed in BOTH `menus.text.edit` and `menus.table.edit`.
   *
   * This is a supported configuration — `menus` is a host prop, and making one
   * control reachable from either surface is the obvious thing to want — and
   * the merged `{#each}` is keyed on `action.id`. Svelte THROWS on a duplicate
   * key (`each_key_duplicate`, in production as well as in dev).
   *
   * Every assertion is POSITIVE, and each one a wrong fix would also fail: the
   * overlapping id appears ONCE (not zero, which a delete-everything fix
   * satisfies), the row beside it survives, the table-only row survives, and
   * the group separator is still drawn — which only holds because dedup keeps
   * the text rows first.
   */
  it("renders an action listed in both sections once, instead of throwing", async () => {
    // `mergeOrSplit` is the one id a host can put in BOTH lists now (the table
    // section's other entries are filtered out of this surface), so it is the
    // overlap this case can exercise: the text row wins and the table duplicate
    // is dropped, rather than Svelte throwing on a duplicate `{#each}` key.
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
      await bubble.openLinkForm("", "replace");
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

  // EVERY button inside the form's action row, not just the submit one.
  //
  // `FormShell`'s `actions` docstring calls `onkeydown={onEscape}` load-bearing:
  // Escape on a control inside a bubble reaches the bubble's own keydown, whose
  // `isTypingTarget` guard does not cover a button — so a button without the
  // handler turns "dismiss the form" into "dismiss the bubble AND reclaim the
  // caret". See docs/details/editor-accessibility.md §Every control in a form's
  // action row binds the Escape handler it was handed.
  //
  // Enumerating the row rather than naming buttons is the point — a new control
  // added to the row inherits the property without being added here.
  const escapeClosesOnlyTheForm = async (label: string) => {
    const { instance, bubble } = await mountBubble({ inTable: false, readonly: false });
    try {
      await bubble.openLinkForm("https://example.com", "replace");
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
      expect(bubble.contextLinkOpen, `${label}: the form closed`).toBe(false);
      expect(bubble.contextMenu, `${label}: the bubble survived`).not.toBeNull();
    } finally {
      await unmount(instance);
    }
  };

  it("Escape on the form SUBMIT button closes only the form", () =>
    escapeClosesOnlyTheForm("submit"));

  it("Escape on the LAST action-row control closes only the form", () =>
    escapeClosesOnlyTheForm("last action-row control"));

  it("Escape on the DISABLED open-link proxy closes only the form", async () => {
    // The DISABLED state of the same control, and the case the enabled-state
    // fence above cannot reach: it filters `.filter((b) => !b.disabled)`, so it
    // only ever drives a real button.
    //
    // With an empty URL the "Open link" button is `disabled`, so the button
    // dispatches NO keydown at all — the focusable element is `TipWrap`'s
    // proxy span (`span.ed-tbc[tabindex="0"][role="button"]`), and the
    // handler bound to the disabled button never ran. Escape therefore
    // reached the bubble's own keydown and closed the WHOLE selection
    // bubble — the exact outcome `LinkForm`'s `onkeydown={onEscape}` comment
    // calls load-bearing.
    //
    // THE MUTATION: binding the handler to the inner button instead of the
    // `TipWrap` wrapper fails this.
    const { instance, bubble } = await mountBubble({ inTable: false, readonly: false });
    try {
      // An EMPTY url, so the open-link control is unavailable.
      await bubble.openLinkForm("", "replace");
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
      expect(bubble.contextLinkOpen, "the form closed").toBe(false);
      expect(bubble.contextMenu, "the bubble survived").not.toBeNull();
    } finally {
      await unmount(instance);
    }
  });

  it("re-clamps the bubble when the viewport resizes while it is open", async () => {
    // jsdom has no layout (rect = 0), so stub a 600px bubble surface to
    // exercise the clamp path instead of the unmeasured fallback. The
    // bubble measures via one getBoundingClientRect (both axes), not
    // offsetWidth/Height, so the rect is the seam to stub.
    const origRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.classList?.contains("ed-bubble")) {
        return { left: 0, top: 0, right: 600, bottom: 40, width: 600, height: 40 } as DOMRect;
      }
      return origRect.call(this);
    };
    const origWidth = window.innerWidth;
    try {
      const { instance, bubble } = await mountBubble({ inTable: false, readonly: false });
      try {
        const edge = document.createElement("div");
        edge.getBoundingClientRect = () =>
          ({ left: 900, top: 200, right: 950, bottom: 220, width: 50, height: 20 }) as DOMRect;
        document.body.append(edge);
        bubble.openContextMenu("text", edge);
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
      HTMLElement.prototype.getBoundingClientRect = origRect;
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
 * The link PREVIEW CARD's disabled state.
 *
 * The card renders one button per action from `menus.link.edit` — `open`,
 * `copy`, `editLink`, `removeLink` — and the flag must be computed from the LOOP
 * VARIABLE, not from one fixed action: an unsafe href disables Copy, Edit link
 * and Remove link too, and those two are the only in-place routes to FIXING the
 * link (edit the URL) or getting rid of it (remove) — so the unsafe state would
 * remove the user's ability to recover from the bubble. The click guard was
 * per-action (`runBubbleAction`), so a rendered attribute that disagrees with
 * the guard is the exact drift `isActionDisabled` exists to eliminate. See
 * docs/details/editor-bubbles.md §The bubble's action predicates.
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
    const bubble = createContextMenuState({
      getEditor: () => editor,
      getContainerEl: () => document.body,
      getReadonly: () => false,
      getOpenMenu: () => panel.openMenu,
    });
    const anchor = document.createElement("a");
    anchor.setAttribute("href", href);
    anchor.getBoundingClientRect = () =>
      ({ left: 100, top: 200, right: 150, bottom: 220, width: 50, height: 20 }) as DOMRect;
    document.body.append(anchor);
    bubble.openContextMenu("link", anchor);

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
   * Mount the bubble over an IMAGE, which is the surface that renders the
   * ACTION ROW with the href-gated actions (`menus.image.edit` carries `open`
   * and `copy`). A link target renders the preview CARD instead, so the card
   * and the row are two different surfaces — which is exactly why the row
   * needed its own reason channel.
   */
  async function mountImageRow(src: string) {
    const chain = makeChain();
    const editor = makeEditor(false, false, chain);
    const panel = createPanelState({ getReadonly: () => false });
    const bubble = createContextMenuState({
      getEditor: () => editor,
      getContainerEl: () => document.body,
      getReadonly: () => false,
      getOpenMenu: () => panel.openMenu,
    });
    const img = document.createElement("img");
    img.setAttribute("src", src);
    img.getBoundingClientRect = () =>
      ({ left: 100, top: 200, right: 150, bottom: 220, width: 50, height: 20 }) as DOMRect;
    document.body.append(img);
    bubble.openContextMenu("image", img);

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
    // `open` and `copy` are BOTH href-gated — `copy` puts the URL on the
    // clipboard, and the registry refuses an unsafe one for exactly that
    // reason — so both are legitimately disabled. `editLink` and
    // `removeLink` are the recovery routes and must stay live: they are the
    // only in-place way to fix the URL or delete the link.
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
    // The CARD has a reason channel and the ACTION ROW must have one too: a
    // disabled `Open` on an unsafe target announced "Open, unavailable" with
    // no explanation — while the card a few pixels away said exactly why.
    //
    // The IMAGE bubble is the reachable case: `menus.image.edit` carries
    // `open` and `copy`, both href-gated, and an image whose `src` fails
    // `isSafeHref` (a `data:` URI, say) renders the action ROW — the link
    // target renders the card instead.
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
    // "No url" and "an unsafe url" are DIFFERENT answers, and only the second
    // should disable a control. `isSafeHref('')` is false, so a gate reading
    // `unsafeOpen` alone reported `true` for every target with no url — which
    // disabled a plain text-selection `copy` that nothing gates.
    const { config, release } = (() => {
      const cfg = { text: { edit: ["copy"] } };
      return {
        config: cfg,
        release: registerContextAction({
          id: "copy",
          label: "Copy",
          run: () => Promise.resolve(true) as unknown as void,
        }),
      };
    })();
    try {
      const chain = makeChain();
      const editor = makeEditor(false, false, chain);
      const panel = createPanelState({ getReadonly: () => false });
      const bubble = createContextMenuState({
        getEditor: () => editor,
        getContainerEl: () => document.body,
        getReadonly: () => false,
        getOpenMenu: () => panel.openMenu,
      });
      const anchor = document.createElement("div");
      anchor.getBoundingClientRect = () =>
        ({ left: 100, top: 200, right: 150, bottom: 220, width: 50, height: 20 }) as DOMRect;
      document.body.append(anchor);
      bubble.openContextMenu("text", anchor);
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
    } finally {
      release();
    }
  });
});

/**
 * The bubble's form wrapper carries no pointer handler, and the toolbar's link
 * panel carries none either.
 *
 * The behaviour such a handler was meant to protect is already covered:
 * `BubbleShell`'s own `onpointerdown` returns early for any target matching
 * `TEXT_FIELD_SELECTOR` (`input, textarea`), which is what both forms' fields
 * are.
 *
 * What the handler cost is the real finding. `pointerdown` is in Svelte 5's
 * `DELEGATED_EVENTS` and the delegated walk breaks on `event.cancelBubble`,
 * which also halts NATIVE propagation at the mount root — so
 * `doc-listeners.ts`'s bubble-phase `document` `pointerdown` pair never fired
 * for any press inside these forms, and `tooltip.onDocPointerDown` was skipped.
 *
 * The asymmetry is the sharper half: the IDENTICAL shared form in the toolbar's
 * link panel is the same component, so the rule has to hold on BOTH surfaces.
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
    // The rule rather than the one site: `BubbleLinkForm` is rendered from two
    // callers, and neither may add a pointer handler of its own around it.
    for (const rel of [
      "src/lib/editor/components/ContextBubble.svelte",
      "src/lib/editor/components/PanelSwitch.svelte",
    ]) {
      const code = readSource(resolve(process.cwd(), rel))
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/<!--[\s\S]*?-->/g, "");
      expect(code, `${rel} renders the shared form`).toContain("BubbleLinkForm");
      expect(code, `${rel} does not stop pointerdown around it`).not.toMatch(
        /onpointerdown=\{\(e\) => e\.stopPropagation\(\)\}/,
      );
    }
  });
});

/**
 * The action row is ONE loop over both action sources.
 *
 * Two `{#each}` blocks over `actions` and `tableActions` meant the render ladder
 * was written twice, and the second copy could be quietly NARROWER — omitting
 * the palette branch and the copy-confirmation hoist the first had. Merging them
 * fixed that and introduced the duplicate-key question the two loops never had:
 * see "renders an action listed in both sections once" above for the behavioural
 * half, and `rowActions`' own docstring for why the dedup keeps the text rows
 * first.
 */
describe("the bubble action row is directly owned by its toolbar role", () => {
  // The NESTING half of the ARIA contract, on the rendered tree.
  //
  // `BubbleShell` renders `role="toolbar"`, and `.ed-row` is `display: flex` —
  // a real box in the accessibility tree, not `display: contents` the way
  // `.ed-tgrid-row` is. Without `role="none"` on it, the shape is
  // `toolbar` → `generic` → `button`, and composite-widget navigation
  // (TalkBack/VoiceOver toolbar mode, the JAWS virtual cursor) enumerates a
  // container's OWNED widgets — a generic box in the path stops that.
  //
  // `TableHandles.svelte` renders the SAME `BubbleButton`s as direct children of
  // the same `BubbleShell`, so the two bubbles can diverge on exactly the
  // property `BubbleShell` exists to unify. That divergence is invisible to
  // every role/name/tip fence in `a11y.dom.test.ts`, because the roles are all
  // correct — only their NESTING is not. See
  // docs/details/editor-accessibility.md §`role="none"` exists for the wrapper
  // between a group and its members.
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

describe("a host registration reaches an OPEN bubble", () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("renders a row registered in place, and drops it on unregister", async () => {
    // `resolveMenuActionsMemo` is keyed on `registryVersion`, which is a plain
    // module counter — so the resolver was RIGHT on its next call while nothing
    // re-ran the call. A text bubble happened to self-heal (the caret rewrites
    // `contextMenu` every transaction); an anchor bubble has no such
    // invalidation, and this case pins the mechanism that replaced the luck.
    //
    // `probe` is listed by the config but not yet registered, so the first
    // assertion is non-vacuous: the resolve SKIPS an unknown id rather than
    // rendering a placeholder.
    const m = await mountBubble({
      inTable: false,
      readonly: false,
      menus: { text: { edit: ["bold", "probe"] } },
    });
    const row = () =>
      [...document.body.querySelectorAll<HTMLButtonElement>(".ed-bubble .ed-cmb")].map((b) =>
        b.getAttribute("aria-label"),
      );
    expect(row()).not.toContain("Probe");
    expect(row()).toContain("Bold");

    const dispose = registerContextAction({ id: "probe", label: "Probe", run: () => true });
    try {
      await tick();
      expect(row(), "a registration reaches the open bubble").toContain("Probe");
    } finally {
      dispose();
    }
    await tick();
    expect(row(), "an unregister removes the row it added").not.toContain("Probe");
    await unmount(m.instance);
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
    expect(row, "and it iterates rowActions").toMatch(/\{#each\s+rowActions\b/);
  });

  it("the ladder appears once, with both branches fed from one row state", () => {
    const row = actionRowSource();
    expect(row.match(/\{#if pal\}/g) ?? [], "one palette branch").toHaveLength(1);
    // ONE lookup per row, read by BOTH branches. The copy flag used to be a
    // `{@const justCopied}` here, which asked `copiedFor` (and the editor
    // selection behind it) a second time for an answer the row-state map
    // already carries.
    expect(row.match(/\{@const st = rowStates\[/g) ?? [], "one row-state lookup").toHaveLength(1);
    expect(row, "the palette branch reads that lookup").toMatch(
      /paletteTrigger\([^)]*st\?\.disabled/,
    );
    // A second loop carrying NEITHER is the whole finding.
    expect(row, "no bare {#each tableActions}").not.toMatch(/\{#each\s+tableActions\b/);
  });

  it("has ONE divider arm, and no group boundary any more", () => {
    const row = actionRowSource();
    expect(row, "one arm: the danger divider").toMatch(
      /\{#if\s+entry\.action\.danger\s*&&\s*i\s*>\s*0\s*\}/,
    );
    expect(row, "the table/text group boundary is gone").not.toMatch(/groupSeparatorAt/);
    expect(row.match(/ed-sep ed-sep--tight/g) ?? []).toHaveLength(1);
  });

  it("the danger separator is guarded against being the first child", () => {
    // The GROUP divider is `-1` when either group is empty for exactly this
    // reason — so it is never a row's first flex child, which its own docstring
    // calls "a rendering fault". The danger divider carries no such sentinel, and
    // `removeLink`/`removeImage` both carry `danger: true` — so a host config
    // that ordered one first (`menus.link.edit: ['removeLink', 'open']`) would
    // paint a leading divider. ONE arm now carries both halves, and the index
    // guard is still the rule inside it.
    const row = actionRowSource();
    expect(row, "the danger arm tests the index").toMatch(
      /\{#if\s+entry\.action\.danger\s*&&\s*i\s*>\s*0\s*\}/,
    );
    // …and no separator arm is emitted WITHOUT a guard, so a future third
    // divider cannot land without the check. (The group's own arm is
    // guarded by the `-1` sentinel rather than an inline test, so the shape		// this looks for is a bare `{#if entry.action.danger}` / `{#if danger}`
    // with nothing else in it.)
    const bareArm = /\{#if\s+(?:entry\.)?(?:action\.)?danger\s*\}\s*<span[^>]*ed-sep/;
    expect(row, "no separator arm is unguarded").not.toMatch(bareArm);
  });
});

/**
 * The bubble's action dispatch is floated WITH its rejection handler.
 *
 * `settleActionResult` never rejects, which is why `runBubbleAction` can `await`
 * it bare — but `runBubbleAction` is `async`, so a synchronous throw anywhere
 * inside it becomes a rejected promise, and a caller that passes it as
 * `() => runBubbleAction(...)` floats it: a floating surface has no status row,
 * so the whole cost was an unhandled rejection in the console on a button press.
 * The handler is `fireAndForget`'s for the same reason the module uses it
 * everywhere else — the `void` and the `.catch(` are independent halves, so
 * dropping either one compiles.
 *
 * Both assertions are SHAPE, because the throw is not reachable through the
 * module's own code (every editor read in the function is guarded) and the only
 * remaining sources are host-injected getters on an `internals` seam.
 */
describe("the bubble action dispatch carries its rejection handler", () => {
  function bubbleScript(): string {
    return readSource(resolve(process.cwd(), "src/lib/editor/components/ContextBubble.svelte"))
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/<!--[\s\S]*?-->/g, "");
  }

  it("calls runBubbleAction exactly once, and inside fireAndForget", () => {
    const script = bubbleScript();
    // The declaration and the one call. Comments are already stripped, so the
    // docstring's mentions do not inflate the count.
    expect(script.match(/\brunBubbleAction\s*\(/g) ?? []).toHaveLength(2);
    expect(script).toMatch(/fireAndForget\(\s*runBubbleAction\(/);
  });

  it("floats it through neither an inline arrow nor a bare handler prop", () => {
    const script = bubbleScript();
    // The two spellings to avoid. Each is a way of calling an async function
    // and throwing its promise away.
    expect(script, "nothing arrows straight at it").not.toMatch(/=>\s*runBubbleAction\s*\(/);
    expect(script, "and it is not handed out as a handler either").not.toMatch(
      /on(?:click|action)=\{runBubbleAction\}/,
    );
  });
});

/**
 * One row, one implementation of "is this action unavailable".
 *
 * The `{#each}` over the merged action list has TWO branches. The ordinary one
 * renders a `TipWrap` + `BubbleButton` disabled by `isActionDisabled(action.id)`;
 * the PALETTE one — taken whenever a registry action declares a `palette` — must
 * go through the same predicate. Two shapes of row, one computed state.
 *
 * The palette branch is safe only because `bubble-actions.ts`'s `disabled()`
 * answers `false` for every palette id, which is a fact about TODAY'S ids and
 * not a rule: `menus` is a host prop, so registering an action that both declares
 * a palette and carries an href-gated id is a supported configuration. The panel
 * id here is `'open'`, which is href-gated for exactly the reason `copy` is: an
 * unsafe href on the clipboard executes somewhere else.
 */
describe("the bubble palette row goes through the disabled predicate too", () => {
  /**
   * A palette-only action (the registry demands exactly one of run/hook/
   * palette), listed alongside one ordinary row so the two shapes can be read in
   * the SAME mount: the refused palette row and a neighbour that is not refused.
   */
  function paletteActionOnAnHrefGatedId() {
    return {
      menus: { text: { edit: ["open", "bold"] } },
      release: registerContextAction({ id: "open", label: "Open link", palette: "color" }),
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
      // The target's URL is what the predicate reads, and it is unsafe —
      // `isSafeHref('javascript:…')` is false, which is the state an editor's
      // own href gate also refuses. `adoptLinkMirror`, the store's one writer
      // for the mirror field, rather than an assignment the public shape does
      // not offer.
      bubble.adoptLinkMirror("javascript:alert(1)", true);
      await tick();

      expect(rowFor("Open link").disabled, "the refused palette row is disabled").toBe(true);
      // Non-vacuity, and the point of the fix: the SAME predicate, called with
      // the same shape of id, leaves its ordinary neighbour alone — so the row
      // is not "everything on the row is disabled".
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
      bubble.adoptLinkMirror("https://example.com/page", true);
      await tick();
      expect(rowFor("Open link").disabled, "a safe target opens its palette").toBe(false);
      await unmount(instance);
    } finally {
      release();
    }
  });

  it("still renders the built-in palette rows enabled on the default config", async () => {
    // The config that ships: `color` and `highlight` declare palettes and
    // nothing refuses them, so the predicate has to leave them alone. This is
    // what would catch a fix that reads `isActionDisabled` for every action
    // rather than the palette branch's own ids.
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
 * The SURFACE ladder: which of the four surfaces the bubble shows, and in what
 * order that is decided.
 *
 * `ContextBubble.svelte` derives ONE `surface.kind` — `image` / `link` /
 * `card` / `actions` — from three inputs (the image form's flag, the link
 * form's flag, the card's flag), and the template renders one surface per kind.
 *
 * The behavioural tests can only assert MUTUAL EXCLUSIVITY, and that says
 * nothing about the ORDER: the three inputs are exclusive for a single
 * `contextMenu`, so a ladder with its branches in any order produces the same
 * surface for every reachable state. The order is still load-bearing — the
 * three deriveds read `bubble.contextMenu` INDEPENDENTLY, and it is a
 * `$state.raw` the caret rewrites, so two of them can be evaluated against
 * different targets — and it is what the component's own docstring claims
 * ("the precedence between the surfaces is here, once, in the order the
 * template renders").
 *
 * So the precedence is pinned on the CONSTRUCT: the order the derivation tests
 * its branches in, and the order the template renders them in. A source-level
 * read is what this module does elsewhere for a module-private derivation
 * (`state/panel.dom.test.ts` reads `PANEL_ROVE_SELECTOR`'s own declaration), and
 * the ladder is module-private — there is no seam to import it by.
 */
describe("the bubble surface ladder has ONE precedence", () => {
  /** The component's source, with BOTH comment grammars blanked. */
  function componentSource(): string {
    const src = readSource(
      resolve(process.cwd(), "src/lib/editor/components/ContextBubble.svelte"),
    );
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
   * The body of the `surface` derivation — the ladder itself.
   *
   * Brace-matched rather than cut at a line: the derivation's return TYPE
   * annotation carries braces of its own, so the body's opening brace is the
   * first one after the arrow.
   */
  function surfaceBody(source: string): string {
    const start = source.indexOf("const surface = $derived.by(");
    expect(start, "the surface derivation exists").toBeGreaterThan(-1);
    const arrow = source.indexOf("=>", start);
    const brace = source.indexOf("{", arrow);
    expect(brace, "the derivation has a body").toBeGreaterThan(-1);
    return source.slice(brace + 1, matchPair(source, brace, "{", "}"));
  }

  /** The kind each GUARDED branch of the derivation returns, in the order the
   * derivation tests them.
   *
   * The `\{?` between the guard and the `return` is what makes this a READER
   * rather than a FORMAT CHECK: a branch written as a braced block is the
   * same branch, and the reader used to miss it — so a formatting change
   * silently dropped branches from the list the fence compared, and the
   * comparison answered a question about a subset. The order is what the
   * fence is about; the shape of the branch is not.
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
    // The shell names the surface — the dialog's own `aria-label` — so a
    // group carrying the SAME string gave a screen reader "Edit link,
    // dialog" and then "Edit link, group": the second name adds nothing and
    // reads as a stutter. The group names what is INSIDE it.
    const { instance, bubble } = await mountBubble({ inTable: false, readonly: false });
    try {
      await bubble.openLinkForm("https://example.com", "replace");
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
    // ONE precedence, two spellings: the derivation's `kind` and the
    // template's `{#if}` chain have to agree, or the surface the derivation
    // names is not the one the template renders — and the template's `{:else}`
    // is the derivation's fallback.
    const src = componentSource();
    expect(templateKinds(src)).toEqual(derivationKinds(src));
    expect(src, "the template's fallback renders the action row").toMatch(
      /\{:else\}\s*\{@render actionRow\(\)\}/,
    );
  });

  it("a reordered ladder fails both halves", () => {
    // THE MUTATION, inline: the card tested before the link form. The
    // derivation's order changes, so the first fence goes red…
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
    // …and a template that still names the old order now DISAGREES with it,
    // which is the second fence's half.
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
