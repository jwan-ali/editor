import { describe, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/core";
import { createBubbleActionPredicates, isEditorReadingAction } from "./bubble-actions";
import { MERGE_SPLIT_REASON, UNSAFE_TARGET_REASON } from "./constants";
import { contextMenuRegistry, type MenuAction } from "./editor-menus";
import type { ContextMenuTarget } from "./state/context-menu.svelte";
import { DEFAULT_MESSAGES } from "./messages";

/**
 * The three per-action predicates, reachable without a mounted bubble.
 *
 * `ContextBubble.dom.test.ts` still covers the two that are about RENDERING (the
 * link card's per-action disabled attribute and the name that stays stable
 * across a copy flash); what it could not do is ask `pressed('toggleHeaderRow')`
 * directly, which is most of this file.
 */

/** The built-in of that id, or a bare action no flag applies to. */
const act = (id: string): MenuAction => contextMenuRegistry[id] ?? { id, label: id };

/** The three shapes the predicates read off an editor. Each is opt-in so a case
 * only has to supply the half it is about. */
function stubEditor(
  opts: {
    isActive?: (name: string) => boolean;
    selection?: { from: number; to: number };
    /** Thrown by `isActive`, standing in for a destroyed instance. */
    activeThrows?: boolean;
    /** Thrown by `state.selection`, for the same reason at a later read. */
    selectionThrows?: boolean;
  } = {},
) {
  return {
    isActive: opts.isActive ?? (() => false),
    get state() {
      if (opts.selectionThrows) throw new Error("destroyed");
      return { selection: opts.selection ?? { from: 3, to: 9 } };
    },
    ...(opts.activeThrows
      ? {
          isActive: () => {
            throw new Error("destroyed");
          },
        }
      : {}),
  } as unknown as Editor;
}

function makePredicates(
  opts: {
    editor?: Editor | null;
    headerState?: Partial<Record<"row" | "column", boolean>> | null;
    targetUrl?: string;
    linkHref?: string;
    menu?: ContextMenuTarget | null;
  } = {},
) {
  const predicates = createBubbleActionPredicates({
    messages: DEFAULT_MESSAGES,
    getEditor: () => opts.editor ?? null,
    getHeaderState: () => opts.headerState ?? null,
    getTargetUrl: () => opts.targetUrl ?? "",
    getAnchor: () => ({ linkHref: opts.linkHref ?? "", menu: opts.menu ?? null }),
  });
  return {
    ...predicates,
    predicates,
    pressed: (id: string) => predicates.pressed(act(id)),
    disabled: (id: string) => predicates.disabled(act(id)),
    disabledReason: (id: string) => predicates.disabledReason(act(id)),
  };
}

describe("pressed — which actions carry aria-pressed at all", () => {
  it("answers the band axis for a header toggle, from the band state", () => {
    const { pressed } = makePredicates({
      editor: stubEditor(),
      headerState: { row: true, column: false },
    });
    expect(pressed("toggleHeaderRow"), "row comes from the row axis").toBe(true);
    expect(pressed("toggleHeaderColumn"), "and column from its own").toBe(false);
  });

  // The header axis is consulted BEFORE the mark probe, because the two answer
  // different questions: the band toggles read the table's DOM (band-scoped)
  // and everything else reads the caret's marks. A single table with one
  // `isActive` stub cannot tell the two orders apart, so this asserts the
  // ordering directly.
  it("prefers the band state over isActive for a header toggle", () => {
    const isActive = vi.fn(() => false);
    const { pressed } = makePredicates({
      editor: stubEditor({ isActive }),
      headerState: { row: true },
    });
    expect(pressed("toggleHeaderRow")).toBe(true);
    expect(isActive, "the mark probe was never asked").not.toHaveBeenCalled();
  });

  it("renders no attribute for an id that is neither a header nor a toggle", () => {
    const { pressed } = makePredicates({ editor: stubEditor() });
    // `undefined` is "not a toggle": no `aria-pressed` AND no `is-on`. A
    // `false` here would announce every plain action as an unpressed toggle.
    expect(pressed("open")).toBeUndefined();
    expect(pressed("mergeOrSplit")).toBeUndefined();
    expect(pressed("someHostAction")).toBeUndefined();
  });

  it("probes the caret for the four mark toggles", () => {
    const isActive = vi.fn((name: string) => name === "italic");
    const { pressed } = makePredicates({ editor: stubEditor({ isActive }) });
    expect(pressed("italic")).toBe(true);
    expect(pressed("bold")).toBe(false);
  });

  it("reads a dead editor as unpressed rather than throwing", () => {
    // A transaction or rAF can land after editor teardown but before shell
    // teardown, so `isActive` throws in a reachable window. This is a
    // Svelte event handler, so an escape is an error in the console on a
    // keystroke.
    const { pressed } = makePredicates({ editor: stubEditor({ activeThrows: true }) });
    expect(pressed("bold")).toBe(false);
  });

  it("answers a header toggle as undefined when there is no table section", () => {
    const { pressed } = makePredicates({ editor: stubEditor(), headerState: null });
    expect(pressed("toggleHeaderRow")).toBeUndefined();
  });
});

describe("disabled — the href gate and the merge/split gate", () => {
  it("disables both href-gated ids on an unsafe target", () => {
    // `copy` is the id a one-off `id === 'open'` misses: it gates on
    // `isSafeHref` in the registry too, because an unsafe href on the
    // clipboard executes somewhere else.
    const { disabled } = makePredicates({ targetUrl: "javascript:alert(1)" });
    expect(disabled("open")).toBe(true);
    expect(disabled("copy")).toBe(true);
  });

  it("leaves the recovery actions live on an unsafe target", () => {
    // `editLink` / `removeLink` are the only in-place routes to fixing or
    // deleting an unsafe link, so gating them removed the user's ability to
    // recover from the bubble itself.
    const { disabled } = makePredicates({ targetUrl: "javascript:alert(1)" });
    expect(disabled("editLink")).toBe(false);
    expect(disabled("removeLink")).toBe(false);
    expect(disabled("bold")).toBe(false);
  });

  it('treats "no url at all" as different from "an unsafe url"', () => {
    // `isSafeHref('')` is false, so `unsafeOpen` alone is true for a plain text
    // selection — and gating on that disabled `copy` on a target with nothing
    // to copy, which is wrong twice over: the registry refuses it anyway, and
    // a HOST may register its own `copy`-id action that does something else.
    const { disabled } = makePredicates({ targetUrl: "" });
    expect(disabled("open")).toBe(false);
    expect(disabled("copy")).toBe(false);
  });

  it("leaves everything live on a safe target", () => {
    const { disabled } = makePredicates({ targetUrl: "https://example.com/x" });
    expect(disabled("open")).toBe(false);
    expect(disabled("copy")).toBe(false);
    // No editor at all, so the merge/split probe has nothing to read.
    expect(disabled("mergeOrSplit")).toBe(true);
  });

  it("disables merge/split outside a multi-cell selection", () => {
    const enabled = { isActive: () => true };
    const notEnabled = { isActive: () => false };
    // `mergeOrSplitEnabled` is the module's own probe; this pins that the
    // predicate DELEGATES to it rather than re-deriving the shape — the two
    // disagreeing is what disabled a live control or enabled a dead one.
    expect(makePredicates({ editor: stubEditor(enabled) }).disabled("mergeOrSplit")).toBe(
      makePredicates({ editor: stubEditor(notEnabled) }).disabled("mergeOrSplit"),
    );
    // And that a non-merge action is never affected by it.
    expect(makePredicates({ editor: stubEditor(notEnabled) }).disabled("bold")).toBe(false);
  });

  it("disables merge/split when there is no editor at all", () => {
    const { disabled } = makePredicates({ editor: null });
    expect(disabled("mergeOrSplit")).toBe(true);
    // …while a gated id still answers from the URL, because that half needs
    // no editor.
    expect(disabled("open")).toBe(false);
  });
});

describe("disabledReason — WHY a control is unavailable", () => {
  it("explains an href-gated action on an unsafe target", () => {
    // The reason is a DESCRIPTION, and it rides in the tip — never in the
    // accessible name (WCAG 2.5.3, Label in Name). Without it a disabled
    // `Open` announced "Open, unavailable" and nothing more, so a screen
    // reader user was left guessing what would make it available.
    const { disabledReason } = makePredicates({ targetUrl: "javascript:alert(1)" });
    expect(disabledReason("open")).toBe(UNSAFE_TARGET_REASON);
    expect(disabledReason("copy")).toBe(UNSAFE_TARGET_REASON);
  });

  it("has no reason for a live action", () => {
    // `null` rather than a string: the caller falls back to the action's own
    // label, which is the tip of an available control.
    const { disabledReason } = makePredicates({ targetUrl: "https://example.com/x" });
    expect(disabledReason("open")).toBe(null);
    expect(disabledReason("bold")).toBe(null);
  });

  it("has no reason for a gated action with no url at all", () => {
    // "No url" is not "an unsafe url" — the same distinction `disabled` makes.
    // The control is live, so it has no reason to give.
    const { disabledReason } = makePredicates({ targetUrl: "" });
    expect(disabledReason("open")).toBe(null);
  });

  it("explains merge/split outside a multi-cell selection", () => {
    const { disabledReason } = makePredicates({ editor: stubEditor({ isActive: () => false }) });
    expect(disabledReason("mergeOrSplit")).toBe(MERGE_SPLIT_REASON);
  });

  it("agrees with `disabled` on every action — a reason implies a disabled control", () => {
    // The two answers must not disagree, or the surface would show a tip
    // explaining an unavailability the button does not have (or hide the
    // explanation for one it does).
    const cases = [
      { targetUrl: "javascript:alert(1)", editor: stubEditor({ isActive: () => true }) },
      { targetUrl: "https://example.com/x", editor: stubEditor({ isActive: () => false }) },
      { targetUrl: "", editor: null },
    ];
    for (const opts of cases) {
      const { disabled, disabledReason } = makePredicates(opts);
      for (const id of ["open", "copy", "bold", "editLink", "mergeOrSplit"]) {
        expect(disabledReason(id) !== null, `${id} in ${JSON.stringify(opts.targetUrl)}`).toBe(
          disabled(id),
        );
      }
    }
  });
});

describe("anchorExtra — the copy-flash identity of an anchor", () => {
  // A plain object rather than a real element: none of the three predicates
  // reads `el`, which is the point of the extraction — they answer from the
  // anchor's FIELDS and the editor, so this suite needs no DOM at all.
  const NO_EL = {} as HTMLElement;
  const linkAnchor = (href?: string) =>
    ({ type: "link", el: NO_EL, x: 0, y: 0, below: false, href }) as ContextMenuTarget;

  const textAnchor = () =>
    ({ type: "text", el: NO_EL, x: 0, y: 0, below: false }) as ContextMenuTarget;

  it("prefers the link mirror over the anchor attribute", () => {
    // The mirror is what the form commits, so it is the fresher copy; the
    // attribute is the fallback for a bubble opened with no form in play.
    const anchor = linkAnchor("https://from-attribute.example/");
    expect(makePredicates({ linkHref: "https://from-mirror.example/" }).anchorExtra(anchor)).toBe(
      "https://from-mirror.example/",
    );
    expect(makePredicates({ linkHref: "" }).anchorExtra(anchor)).toBe(
      "https://from-attribute.example/",
    );
  });

  it("distinguishes two selections over the same element", () => {
    // The container element alone collides here, which is the half the URL
    // string covers for links. A stale timer must not confirm the wrong row.
    const anchor = textAnchor();
    const first = makePredicates({ editor: stubEditor({ selection: { from: 1, to: 4 } }) });
    const second = makePredicates({ editor: stubEditor({ selection: { from: 1, to: 9 } }) });
    expect(first.anchorExtra(anchor)).toBe("1:4");
    expect(second.anchorExtra(anchor)).toBe("1:9");
    expect(first.anchorExtra(anchor)).not.toBe(second.anchorExtra(anchor));
  });

  it("keys a text target on the selection the target was PLACED for", () => {
    // A click lands in the coalesced window between a caret move and the
    // refresh that replaces `contextMenu`. The target's own `selFrom`/`selTo`
    // are the identity `sameContextMenu` compares, so they must be the identity
    // the flash uses: reading the live selection there gave ONE target two
    // keys — the click stored one and `copiedFor` compared the other, so a
    // successful copy rendered no confirmation.
    const anchor = { ...textAnchor(), selFrom: 1, selTo: 4 } as ContextMenuTarget;
    const predicates = makePredicates({
      editor: stubEditor({ selection: { from: 9, to: 12 } }),
    });
    expect(predicates.anchorExtra(anchor)).toBe("1:4");
  });

  it("uses an image's src, which needs no editor read", () => {
    const anchor = {
      type: "image",
      el: NO_EL,
      x: 0,
      y: 0,
      below: false,
      src: "/uploads/a.png",
    } as ContextMenuTarget;
    expect(makePredicates().anchorExtra(anchor)).toBe("/uploads/a.png");
  });

  it("falls back to the target type rather than empty when the editor is gone", () => {
    // An empty string would make every same-type anchor look like the same
    // flash, so a stale confirmation could land on the wrong one. A stable
    // per-type value is the better degradation.
    const anchor = textAnchor();
    expect(makePredicates({ editor: null }).anchorExtra(anchor)).toBe("text");
    expect(
      makePredicates({ editor: stubEditor({ selectionThrows: true }) }).anchorExtra(anchor),
    ).toBe("text");
  });

  it("answers empty for no anchor at all", () => {
    expect(makePredicates().anchorExtra(null)).toBe("");
  });

  it("defaults to the live menu when no anchor is named", () => {
    const anchor = linkAnchor("https://example.com/");
    expect(makePredicates({ menu: anchor }).anchorExtra()).toBe("https://example.com/");
  });

  it("reads the anchor PAIR exactly once per call, whichever form it is called in", () => {
    // The property `getAnchor`'s own docstring states and a two-read
    // implementation violates: *"the flash compares them as a PAIR, and a
    // signature that took them separately would let a caller read the href from
    // one frame and the menu from another."* It took two separate reads — the
    // default argument and the `link` branch — so with no argument it read the
    // pair twice.
    //
    // Counted rather than inferred: a behavioural assertion cannot see a
    // doubled read, because both reads return the same answer from the `opts`
    // object these tests use. The count is the claim.
    const anchor = linkAnchor("https://attribute.example/");
    for (const [label, call] of [
      ["no argument", (p: ReturnType<typeof createBubbleActionPredicates>) => p.anchorExtra()],
      [
        "explicit anchor",
        (p: ReturnType<typeof createBubbleActionPredicates>) => p.anchorExtra(anchor),
      ],
      [
        "explicit null",
        (p: ReturnType<typeof createBubbleActionPredicates>) => p.anchorExtra(null),
      ],
    ] as const) {
      const getAnchor = vi.fn(() => ({
        linkHref: "https://mirror.example/",
        menu: anchor,
      }));
      const predicates = createBubbleActionPredicates({
        messages: DEFAULT_MESSAGES,
        getEditor: () => null,
        getHeaderState: () => null,
        getTargetUrl: () => "",
        getAnchor,
      });
      call(predicates);
      expect(getAnchor, `${label}: the pair is read once`).toHaveBeenCalledTimes(1);
    }
  });

  it("an explicitly-passed anchor wins over the live menu, and neither is read twice", () => {
    // The override half of the signature, pinned because the fix moved the read
    // above it: `anchor === undefined` is "use the menu", and any other value —
    // including an explicit `null` — is the caller's stated target. Collapsing
    // the two (`anchor ?? menu`) would silently resurrect the menu for a caller
    // deliberately asking about "no anchor".
    const stale = linkAnchor("https://stale.example/");
    const live = linkAnchor("https://live.example/");
    const getAnchor = vi.fn(() => ({ linkHref: "", menu: live }));
    const predicates = createBubbleActionPredicates({
      messages: DEFAULT_MESSAGES,
      getEditor: () => null,
      getHeaderState: () => null,
      getTargetUrl: () => "",
      getAnchor,
    });
    expect(predicates.anchorExtra(stale)).toBe("https://stale.example/");
    expect(predicates.anchorExtra(null), "explicit null means no anchor").toBe("");
    expect(predicates.anchorExtra(), "and no argument means the live menu").toBe(
      "https://live.example/",
    );
    expect(getAnchor).toHaveBeenCalledTimes(3);
  });
});

describe("isEditorReadingAction — which rows need the caret tick", () => {
  it("covers the three kinds whose answer the caret can move", () => {
    // A mark toggle asks `editor.isActive`…
    expect(isEditorReadingAction(act("bold"))).toBe(true);
    expect(isEditorReadingAction(act("code"))).toBe(true);
    // …a header toggle reads the table's DOM…
    expect(isEditorReadingAction(act("toggleHeaderRow"))).toBe(true);
    expect(isEditorReadingAction(act("toggleHeaderColumn"))).toBe(true);
    // …and merge/split walks the selection.
    expect(isEditorReadingAction(act("mergeOrSplit"))).toBe(true);
  });

  it("answers false for rows whose answer cannot move with the caret", () => {
    // The reason the tick is worth gating at all: these are the rows a bubble
    // can show whose state is a property of the ANCHOR, not of the selection.
    for (const id of ["open", "copy", "copyText", "editLink", "removeLink", "edit"]) {
      expect(isEditorReadingAction(act(id)), id).toBe(false);
    }
  });

  it("agrees with `pressed` about every id it reports on", () => {
    // THE MUTATION THIS GUARDS: gating ContextBubble's `caretTick` read on the
    // TARGET TYPE (`type === 'text'`) instead of on the rows. A host that
    // registers a toggle in `menus.link.edit` then got a row whose
    // `aria-pressed` was computed while the editor was in a text block and
    // never recomputed while the anchor bubble was open — a host's own action may
    // carry `pressed` on any menu, so "no toggle can appear on an anchor" is not a
    // fact this module can assume.
    //
    // Asserted as agreement rather than as a list: whatever `pressed` answers
    // for is exactly what needs the edge, and a fourth editor-reading id added
    // there without a line here is what this catches.
    // A non-null band state, so a header toggle answers a boolean rather than
    // `undefined` — `undefined` there means "this bubble has no table section",
    // which is a different fact from "not a toggle".
    const predicates = makePredicates({ headerState: { row: true, column: false } });
    for (const id of [
      "bold",
      "italic",
      "strike",
      "code",
      "toggleHeaderRow",
      "toggleHeaderColumn",
    ]) {
      expect(predicates.pressed(id), id).not.toBeUndefined();
      expect(isEditorReadingAction(act(id)), id).toBe(true);
    }
  });
});

describe("a host action's own flags", () => {
  const own: MenuAction = {
    id: "mine",
    label: "Mine",
    needsSafeHref: true,
    pressed: ({ type }) => type === "link",
  };

  it("reads `pressed` with the target, and treats a throw as not pressed", () => {
    const { predicates } = makePredicates({
      editor: stubEditor(),
      menu: { type: "link" } as unknown as ContextMenuTarget,
    });
    expect(predicates.pressed(own)).toBe(true);
    expect(isEditorReadingAction(own)).toBe(true);
    const broken = () => {
      throw new Error("host bug");
    };
    expect(predicates.pressed({ ...own, pressed: broken })).toBe(false);
  });

  it("disables a `needsSafeHref` action on an unsafe link", () => {
    const unsafe = makePredicates({ targetUrl: "javascript:alert(1)" });
    expect(unsafe.predicates.disabled(own)).toBe(true);
    expect(unsafe.predicates.disabledReason(own)).toBe(UNSAFE_TARGET_REASON);
  });
});
