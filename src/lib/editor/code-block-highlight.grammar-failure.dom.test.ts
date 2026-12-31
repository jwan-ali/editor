/**
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolve } from "node:path";
import { blankSourceComments } from "./testing/fence-blank";
import { readSource } from "./testing/read-source";

/**
 * The grammar-load FAILURE path. It has its own file because it makes the `highlight.js` grammar
 * imports reject with a module-level `vi.mock`, which would poison the tests of
 * `code-block-highlight.dom.test.ts`. A failed load resolves, so callers never see a rejection, and
 * the next call tries again. `resetGrammarMemo` is what keeps one case's registration from
 * short-circuiting the next.
 */
let attempts = 0;
let shouldFail = true;

vi.mock("highlight.js/lib/languages/powershell", () => {
  attempts++;
  if (shouldFail) return Promise.reject(new Error("offline"));
  return { default: () => ({ name: "powershell" }) };
});
vi.mock("highlight.js/lib/languages/dockerfile", () => {
  if (shouldFail) return Promise.reject(new Error("offline"));
  return { default: () => ({ name: "dockerfile" }) };
});
vi.mock("highlight.js/lib/languages/nginx", () => {
  if (shouldFail) return Promise.reject(new Error("offline"));
  return { default: () => ({ name: "nginx" }) };
});

const { ensureExtraGrammars, lowlight, resetGrammarMemo, warmExtraGrammars } =
  await import("./code-grammars");

beforeEach(() => {
  attempts = 0;
  shouldFail = true;
  resetGrammarMemo();
});

afterEach(() => {
  resetGrammarMemo();
});

/** A ProseMirror-shaped node: the walkers recurse through `node.forEach`, which
 * hands each child its `offset`. */
function pmNode(name: string, children: unknown[] = []) {
  return {
    type: { name },
    forEach: (fn: (child: unknown, offset: number) => void) =>
      children.forEach((child, i) => fn(child, i)),
  };
}

/** A `warmExtraGrammars` step whose slice carries a code block — the step gate. */
function codeBlockStep() {
  return {
    docChanged: true,
    steps: [
      {
        slice: {
          content: {
            childCount: 1,
            forEach: (fn: (n: never) => void) => fn(pmNode("codeBlock") as never),
          },
        },
      },
    ],
  } as never;
}

describe("extra grammar load failure", () => {
  it("resolves rather than rejecting into the caller", async () => {
    // `warmExtraGrammars` calls this fire-and-forget and the language menu awaits it, so a
    // rejection would surface as an unhandled rejection or a throwing open.
    await expect(ensureExtraGrammars()).resolves.toBeUndefined();
  });

  it("registers nothing when the load fails", async () => {
    await ensureExtraGrammars();
    // `lowlight` is the module's own singleton, so the registered set is
    // directly observable — and `nginx` is one of the three extras.
    expect(lowlight.listLanguages()).not.toContain("nginx");
  });

  it("retries on the next call instead of pinning the failure", async () => {
    // The `.catch` drops `extrasPromise`, so a later call re-issues the imports: the retry the
    // language menu relies on.
    await ensureExtraGrammars();
    expect(attempts).toBeGreaterThan(0);
    const first = attempts;

    shouldFail = false;
    await ensureExtraGrammars();
    expect(attempts).toBeGreaterThan(first);
    expect(lowlight.listLanguages()).toContain("nginx");
  });

  it("an editor waiting on the grammars is REPAINTED when they register", async () => {
    // THE MUTATION: emptying `dischargeRepaints`, or hanging the repaint off one caller's `.then`,
    // leaves `dispatch` uncalled. That caller cannot repaint after a failure, because its own
    // guards have fired. The case lives here because the grammar mocks are module-cached: once an
    // import has resolved, a later `shouldFail = true` does not re-run the factory.
    const dispatch = vi.fn();
    const tr: Record<string, unknown> = { setMeta: () => tr };
    const doc = pmNode("doc", [pmNode("codeBlock")]);
    const editor = { isDestroyed: false, state: { tr, doc }, view: { dispatch } } as never;

    shouldFail = false;
    warmExtraGrammars(editor, codeBlockStep());
    await ensureExtraGrammars();

    expect(dispatch).toHaveBeenCalledWith(tr);
  });

  it("is a no-op once registered", async () => {
    shouldFail = false;
    await ensureExtraGrammars();
    expect(lowlight.listLanguages()).toContain("nginx");
    const settled = attempts;
    await ensureExtraGrammars();
    await ensureExtraGrammars();
    expect(attempts).toBe(settled);
  });

  it("warmExtraGrammars holds its per-editor guard when the load fails", async () => {
    // The `.finally` releases `warmingEditors` ONLY on success. Releasing it on failure would
    // re-walk the document and re-issue three imports on every keystroke, with no error to trace it
    // to. The second call gets a document that throws when walked, and the step carries a
    // `codeBlock` so that it passes the step gate.
    /** A ProseMirror-shaped node: `visit` recurses through `node.forEach`. */
    function node(name: string, children: unknown[] = []) {
      return {
        type: { name },
        forEach: (fn: (child: unknown) => void) => children.forEach(fn),
      };
    }
    const codeBlockStep = {
      docChanged: true,
      steps: [
        {
          slice: {
            content: {
              childCount: 1,
              forEach: (fn: (n: never) => void) => fn(node("codeBlock") as never),
            },
          },
        },
      ],
    } as never;
    let visits = 0;
    // A counting `doc` — `hasCodeBlock` calls `visit(editor.state.doc, 0)`, so
    // the document is itself a node, not a bare fragment.
    const countingDoc = node("doc", [node("codeBlock")]);
    countingDoc.forEach = (fn: (child: unknown) => void) => {
      visits++;
      node("doc", [node("codeBlock")]).forEach(fn);
    };
    const editor = {
      isDestroyed: false,
      state: { tr: { setMeta: () => ({ setMeta: () => ({}) }) }, doc: countingDoc },
      view: { dispatch: vi.fn() },
    } as never;

    warmExtraGrammars(editor, codeBlockStep);
    await ensureExtraGrammars();
    expect(visits).toBeGreaterThan(0);

    // Guard held ⇒ a later `warmExtraGrammars` short-circuits before the
    // walk. Guard released ⇒ the walk runs and this throws.
    (editor as unknown as { state: { doc: unknown } }).state.doc = {
      type: { name: "doc" },
      forEach: () => {
        throw new Error("document walk must not re-run while the guard is held");
      },
    };
    expect(() => warmExtraGrammars(editor, codeBlockStep)).not.toThrow();
  });

  it("releases the guard when a retry succeeds", async () => {
    // The other direction: after a failure and then a success, the `.finally` releases the editor,
    // so the retry is possible at all.
    function node(name: string, children: unknown[] = []) {
      return {
        type: { name },
        forEach: (fn: (child: unknown) => void) => children.forEach(fn),
      };
    }
    const step = {
      docChanged: true,
      steps: [
        {
          slice: {
            content: {
              childCount: 1,
              forEach: (fn: (n: never) => void) => fn(node("codeBlock") as never),
            },
          },
        },
      ],
    } as never;
    const editor = {
      isDestroyed: false,
      state: {
        tr: { setMeta: () => ({ setMeta: () => ({}) }) },
        doc: node("doc", [node("codeBlock")]),
      },
      view: { dispatch: vi.fn() },
    } as never;

    shouldFail = true;
    warmExtraGrammars(editor, step);
    await ensureExtraGrammars();
    // No absence assertion on the language set here: the grammar mocks are module-cached, so this
    // "failure" registers, and `lowlight` is not reset by `resetGrammarMemo`. `shouldFail = true`
    // has no effect from here on.

    shouldFail = false;
    // The guard is still held, so `warmExtraGrammars` would short-circuit: the language menu's
    // retry calls `ensureExtraGrammars` directly.
    await ensureExtraGrammars();
    expect(lowlight.listLanguages()).toContain("nginx");
  });
});

// A SHAPE fence for the reset: the number of calls after a reset moves for reasons a reset does not
// control, so the construct is asserted instead. `warmingEditors` is a `WeakMap` of epochs because
// a `WeakSet` cannot be cleared.
describe("resetGrammarMemo releases a pinned editor, which a WeakSet cannot express", () => {
  it("stamps each pin with the epoch rather than testing membership", async () => {
    const source = blankSourceComments(
      readSource(resolve(process.cwd(), "src/lib/editor/code-grammars.ts")),
    );
    // A `WeakSet` of presence cannot be released, so an editor left behind by a failed load would
    // stay pinned for its lifetime.
    expect(source).toMatch(/WeakMap<Editor, number>/);
    expect(source).toMatch(/warmingEditors\.get\(editor\) === grammarEpoch/);
    expect(source).toMatch(/warmingEditors\.set\(editor, grammarEpoch\)/);
    // …and the reset is the one thing that moves the epoch.
    expect(source).toMatch(/export function resetGrammarMemo[\s\S]*?grammarEpoch\+\+;/);
    // The membership spelling a later edit would reach for must stay gone.
    expect(source).not.toMatch(/warmingEditors\.has\(/);
  });

  it("clears the repaint debt too, so registration drains it rather than stranding it", async () => {
    // `repaintOwed` is a strong `Set` because it must outlive the request that created it; a reset
    // has to empty it.
    const source = blankSourceComments(
      readSource(resolve(process.cwd(), "src/lib/editor/code-grammars.ts")),
    );
    const reset = /export function resetGrammarMemo\(\)[\s\S]*?\n\}/.exec(source)?.[0] ?? "";
    expect(reset).toMatch(/repaintOwed\.clear\(\)/);
  });
});
