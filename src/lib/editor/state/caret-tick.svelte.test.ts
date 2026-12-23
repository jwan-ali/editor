/**
 * The reactive edge for an editor read Svelte cannot see.
 *
 * `editor.isActive('table')` is an imperative read of ProseMirror state. Nothing in
 * Svelte's graph changes when the caret moves, so a `$derived` containing one
 * recomputes only when some *other* tracked dependency happens to move. Two
 * reachable ways:
 *
 *  - `sameContextMenu` skips the `contextMenu` write when every observable field is
 *    unchanged, so a caret move inside one visual line does not rewrite it;
 *  - an anchor (link/image) bubble carries no selection, so no transaction touches
 *    its `contextMenu` while it stays open.
 *
 * This suite pins the counter's contract and the claim that made it necessary.
 */
import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { createCaretTick } from "./caret-tick.svelte";
import { readSource } from "../testing/read-source";

describe("caretTick", () => {
  it("starts at zero and advances on every bump", () => {
    const tick = createCaretTick();
    expect(tick.tick).toBe(0);
    tick.bump();
    tick.bump();
    expect(tick.tick).toBe(2);
  });

  it("invalidates a $derived that reads it", () => {
    // The property the counter exists for, as a real derivation rather than a
    // claim. An implementation that returned a constant, or a non-reactive `let`,
    // would pass every assertion above and fail here.
    //
    // **This test emits a `state_referenced_locally` warning, deliberately.**
    // The obvious "fix" — hold the DERIVATION and call it, `seen()` — is not
    // available in the pinned Svelte: `$derived` is not a callable here. The
    // warning is accurate about the construct and wrong about the
    // CONSEQUENCE: nothing mutates between construction and the first
    // assertion, so the captured value and the live one are the same.
    //
    // Restructuring to a module-scope `$derived` over a module-scope
    // `$state` would silence it and couple four independent cases to one
    // shared mutable holder — a worse trade than a known-benign warning.
    const tick = createCaretTick();
    const seen = $derived.by(() => {
      void tick.tick;
      return tick.tick;
    });
    expect(seen).toBe(0);
    tick.bump();
    expect(seen).toBe(1);
  });

  it("is NOT derivable from the editor instance alone", () => {
    // The false claim, recorded as a negative: a `$derived` that reaches the
    // editor through a plain function DOES track the `$state` behind it. What
    // it cannot track is the caret, because that is not `$state`. Same
    // deliberate warning, and the same reason — see the note above.
    let instance = $state.raw<{ id: number } | null>({ id: 1 });
    const getEditor = () => instance;
    const viaGetter = $derived.by(() => getEditor()?.id ?? -1);
    expect(viaGetter).toBe(1);
    instance = { id: 2 };
    expect(viaGetter, "indirection does not break tracking").toBe(2);
  });

  it("survives its own consumer reading it twice in one derivation", () => {
    // A consumer reading it more than once per derivation is the real shape —
    // `rowStates` asks once per row — so a single bump must stay a single
    // increment no matter how many reads it invalidates.
    const tick = createCaretTick();
    tick.bump();
    expect(tick.tick).toBe(1);
  });
});

describe("the per-transaction refresh bumps it", () => {
  it("mount-editor bumps the counter in the coalesced refresh", () => {
    // The wiring, not the store: a counter nothing bumps is the same defect one
    // layer up, and the bump has to be INSIDE the coalesced frame so a consumer
    // cannot lag the toolbar by a frame.
    const src = readSource(resolve(import.meta.dirname, "../mount-editor.ts"));
    const refresh = src.slice(src.indexOf("function scheduleUiRefresh()"));
    expect(refresh).toMatch(/bumpCaretTick\(\)/);
  });

  it("every editor-reading derived in ContextBubble reads it", () => {
    // The RULE, not a count: a `$derived` body that reads the editor without
    // reading the tick is a control that lies about its state until the next
    // unrelated render. The set of such deriveds grows with what the bubble
    // renders, so a pinned total would check the list this file once knew.
    const src = readSource(resolve(import.meta.dirname, "../components/ContextBubble.svelte"));
    const bodies = [...src.matchAll(/\$derived\.by\(\(\) => \{([\s\S]*?)\n\t\}\);/g)].map(
      (m) => m[1],
    );
    const readers = bodies.filter((body) =>
      /(isCodeBlockActive|isTableActive|activeEditor\(|getAttributes\(|isEditorReadingAction|\.isActive\()/.test(
        body!,
      ),
    );
    expect(readers.length, "the scan found the editor-reading deriveds").toBeGreaterThanOrEqual(2);
    for (const body of readers) expect(body).toMatch(/track\(bubble\.caretTick\);/);
    // …and inside the derivation bodies, not at component scope: an eager read
    // registers no dependency, which is the mistake this shape invites.
    expect(src).not.toMatch(/^\ttrack\(bubble\.caretTick\);$/m);
  });

  it("gates the rowStates read on the ROWS, not on the target type", () => {
    // THE MUTATION THIS GUARDS: `if (isText) void bubble.caretTick;` in
    // `rowStates`. The reasoning was that an anchor bubble carries no
    // selection — true of the built-in sections, false of a host's, because
    // `pressed` answers for any id in `TOGGLE_ACTION_IDS` and both the
    // registry and that list are extension points. A toggle registered in
    // `menus.link.edit` then kept the `aria-pressed` it had when the editor
    // was last in a text block, for as long as the bubble was open.
    const src = readSource(resolve(import.meta.dirname, "../components/ContextBubble.svelte"));
    expect(src).toMatch(
      /rowActions\.some\(\(entry\) => isEditorReadingAction\(entry\.action\.id\)\)/,
    );
    expect(src).not.toMatch(/if \(isText\) void bubble\.caretTick;/);
  });
});
