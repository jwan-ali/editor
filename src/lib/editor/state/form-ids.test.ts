// The `nextFormUid` single-caller fence.
//
// `form-ids.svelte.ts` argues that a DOM id may only be allocated from
// `onMount`, and that `nextFormUid` exists for the ONE surface with no component
// to hang that hook on: `code-block-highlight.ts`'s language menu, which is built
// imperatively from a tiptap plugin and therefore never exists during SSR. Its
// safety is a fact about that CALLER, not about the helper — so a second caller
// is a second surface taking on a hydration argument nobody wrote down for it.
//
// Nothing else in the suite would notice: `dead-exports.test.ts` asks only
// whether the export is REACHED (it is), and `svelte-check` accepts any number of
// call sites. So the property asserted here is the call-site COUNT. A new
// imperative surface should fail this test and answer its question first — does
// it render during SSR? If it does, it wants `createFormIds` and a component.
import { describe, expect, it } from "vitest";
import { blankSourceComments, moduleSources } from "../testing/fence-blank";

/** The surfaces allowed to advance the shared id sequence without a component. */
const IMPERATIVE_ALLOCATION_SITES = ["code-block-highlight.ts"];

describe("nextFormUid", () => {
  it("is called from the one imperative surface its SSR argument covers", () => {
    // `includeServer: false` explicitly: `server/` never renders an id.
    const calls = moduleSources([".ts", ".svelte"], { includeServer: false }).flatMap((file) => {
      const code = blankSourceComments(file.source);
      // The declaration is subtracted rather than matched around, so a
      // re-spelling (`const nextFormUid = …`) cannot dodge the count.
      const declared = (code.match(/function\s+nextFormUid\s*\(/g) ?? []).length;
      const uses = (code.match(/\bnextFormUid\s*\(/g) ?? []).length - declared;
      return uses > 0 ? [{ rel: file.rel, uses }] : [];
    });

    expect(calls.map((call) => call.rel)).toEqual(IMPERATIVE_ALLOCATION_SITES);
    expect(calls.reduce((total, call) => total + call.uses, 0)).toBe(1);
  });
});
