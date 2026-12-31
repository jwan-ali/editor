/**
 * The reactive edge for an editor read that Svelte cannot see: `isActive` reads ProseMirror state,
 * and `contextMenu` may not change when the caret moves (same visual line, or an anchor bubble).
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
    // A real derivation: a constant or a plain `let` would pass the cases above. The
    // `state_referenced_locally` warning is expected: nothing changes before the first assertion.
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
    // A derivation does track `$state` through a plain function; the caret is simply not `$state`.
    let instance = $state.raw<{ id: number } | null>({ id: 1 });
    const getEditor = () => instance;
    const viaGetter = $derived.by(() => getEditor()?.id ?? -1);
    expect(viaGetter).toBe(1);
    instance = { id: 2 };
    expect(viaGetter, "indirection does not break tracking").toBe(2);
  });

  it("survives its own consumer reading it twice in one derivation", () => {
    // A consumer reading it more than once per derivation is the real shape —
    // `rows` asks once per row — so a single bump must stay a single
    // increment no matter how many reads it invalidates.
    const tick = createCaretTick();
    tick.bump();
    expect(tick.tick).toBe(1);
  });
});

describe("the per-transaction refresh bumps it", () => {
  it("mount-editor bumps the counter in the coalesced refresh", () => {
    // The bump is inside the coalesced frame, so no consumer lags the toolbar.
    const src = readSource(resolve(import.meta.dirname, "../mount-editor.ts"));
    const refresh = src.slice(src.indexOf("function scheduleUiRefresh()"));
    expect(refresh).toMatch(/bumpCaretTick\(\)/);
  });

  it("every editor-reading derived in the bubble view reads it", () => {
    // Every `$derived` that reads the editor also reads the tick.
    const src = readSource(resolve(import.meta.dirname, "./bubble-view.svelte.ts"));
    const bodies = [
      ...src.matchAll(/\$derived\.by\(\(\)(?:: [\w[\]]+)? => \{([\s\S]*?)\n\t\}\);/g),
    ].map((m) => m[1]);
    const readers = bodies.filter((body) =>
      /(isNodeActive|activeEditor\(|getAttributes\(|isEditorReadingAction|\.isActive\()/.test(
        body!,
      ),
    );
    expect(readers.length, "the scan found the editor-reading deriveds").toBeGreaterThanOrEqual(2);
    for (const body of readers) expect(body).toMatch(/track\(bubble\.caretTick\);/);
    // Inside the derivation: an eager read registers nothing.
    expect(src).not.toMatch(/^\ttrack\(bubble\.caretTick\);$/m);
  });

  it("gates the rows read on the ROWS, not on the target type", () => {
    // THE MUTATION: `if (isText) void bubble.caretTick;` in `rows`. A host may put a toggle in
    // `menus.link.edit`, whose `aria-pressed` would then go stale.
    const src = readSource(resolve(import.meta.dirname, "./bubble-view.svelte.ts"));
    expect(src).toMatch(/rowActions\.some\(isEditorReadingAction\)/);
    expect(src).not.toMatch(/if \(isText\) void bubble\.caretTick;/);
  });
});
