/**
 */
import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { codeLanguageClass, withGatedCodeLanguage } from "./code-block-language";
import { readSource } from "./testing/read-source";

/**
 * `code-block-language.ts` is the RENDER-side re-gate for `codeBlock.language`,
 * and it has THREE sinks: the node view's `code.className`, the `renderHTML`
 * class attribute, and the markdown fence delimiter. The gate is shared, so one
 * test covers all three — but only if the test drives the SAME wrapper the
 * extension factories install, which is what `withGatedCodeLanguage` is.
 *
 * The wrapper's `extend` is called with a spec object and returns one, so a
 * stand-in extension is a plain object with an `extend` method — and the spec
 * the wrapper builds is what the assertions below read.
 */
type Spec = {
  renderHTML: (
    this: { options: { HTMLAttributes?: Record<string, unknown> } },
    args: { node: { attrs: { language: unknown } }; HTMLAttributes: Record<string, unknown> },
  ) => unknown;
  renderMarkdown: (
    this: { options: Record<string, unknown> },
    node: { attrs: { language: unknown }; content?: unknown[] },
    h: { renderChildren: () => string },
  ) => string;
};

/** A stand-in for upstream's `mergeAttributes`: later values win, `class`
 * merges as a set, `style` merges as a map. The real one is injected by the
 * caller (see the injection fence below), so this is the only thing the
 * wrapper needs from it. */
const mergeAttributes = (...objects: Record<string, unknown>[]) =>
  objects.reduce<Record<string, unknown>>((acc, obj) => {
    for (const [key, value] of Object.entries(obj)) {
      if (key === "class") {
        const existing = typeof acc[key] === "string" ? (acc[key] as string) : "";
        acc[key] = [
          ...new Set([
            ...existing.split(" ").filter(Boolean),
            ...String(value).split(" ").filter(Boolean),
          ]),
        ].join(" ");
      } else acc[key] = value;
    }
    return acc;
  }, {});

/** The spec the wrapper builds. The stored language is an ARGUMENT to the
 * wrapper's methods, not to the wrapper itself. */
function specFor(): Spec {
  return withGatedCodeLanguage(
    { extend: (s: Spec) => s } as unknown as Parameters<typeof withGatedCodeLanguage>[0],
    mergeAttributes,
  ) as unknown as Spec;
}

/** The `renderHTML` output, as a DOM spec tuple. */
function renderHTML(
  language: unknown,
  options: { HTMLAttributes?: Record<string, unknown> } = {},
  HTMLAttributes: Record<string, unknown> = {},
): unknown[] {
  const spec = specFor();
  return spec.renderHTML.call(
    { options },
    { node: { attrs: { language } }, HTMLAttributes },
  ) as unknown[];
}

/** The `code` element's attribute map — the class sink. */
function codeAttrs(spec: unknown[]): Record<string, unknown> {
  return (spec[2] as [string, Record<string, unknown>])[1];
}

describe("code-block-language", () => {
  describe("the render gate", () => {
    it("keeps a safe language", () => {
      const spec = renderHTML("ts");
      expect(spec[0]).toBe("pre");
      expect((spec[2] as [string])[0]).toBe("code");
      expect(codeAttrs(spec)).toEqual({ class: "language-ts" });
    });

    it("drops a hostile language, and drops the CLASS with it", () => {
      // The sink that matters: the class attribute reaches CSS selectors,
      // and the module has bare, unscoped ones (`.ed-panel` is
      // `position: fixed`). A stored `ed-panel` must not become a class.
      expect(codeAttrs(renderHTML("x ed-panel"))).toEqual({ class: null });
    });

    it("drops a language that is not a string", () => {
      expect(codeAttrs(renderHTML({ evil: true }))).toEqual({ class: null });
    });

    it("keeps the extension HTMLAttributes and merges the declared ones", () => {
      // The merge is upstream's, and it is INJECTED — so the wrapper's job is
      // to call it with the right arguments, not to re-implement it.
      const spec = renderHTML("ts", { HTMLAttributes: { class: "host-class" } }, { dir: "ltr" });
      expect(spec[1]).toEqual({ class: "host-class", dir: "ltr" });
    });
  });

  describe("the markdown gate", () => {
    function renderMarkdown(language: unknown, content?: unknown[]) {
      return specFor().renderMarkdown.call(
        { options: {} },
        { attrs: { language }, content },
        { renderChildren: () => "body" },
      );
    }

    it("fences with the language", () => {
      expect(renderMarkdown("ts")).toContain("```ts");
    });

    it("never lets a hostile language close the fence", () => {
      // The second sink: a stored language reaches the fence DELIMITER, so a
      // value carrying a newline could close the fence and end the code
      // block early — turning the rest of the document into markdown.
      const out = renderMarkdown("x\n\n<script>alert(1)</script>");
      expect(out).not.toContain("```\n\n<script>");
      expect(out.split("```").length).toBe(3);
    });

    it("emits an opening AND a closing fence for a block with no content", () => {
      // A half-open fence would swallow the rest of the export. The empty
      // arm is the node with NO `content` at all — an empty ARRAY is truthy
      // and takes the other arm, which is what upstream does.
      const out = renderMarkdown("ts", undefined);
      expect(out).toBe("```ts\n\n```");
      expect(out.split("```").length).toBe(3);
    });
  });

  describe("the class helper", () => {
    it("builds the same class the gate accepts", () => {
      expect(codeLanguageClass("ts")).toBe("language-ts");
    });

    it("returns an empty string for a hostile value", () => {
      expect(codeLanguageClass("x ed-panel")).toBe("");
    });
  });

  describe("the injection contract", () => {
    it("does not import a tiptap VALUE", () => {
      // THE fence for the bundle regression: `code-block-language.ts` is
      // imported STATICALLY by `extensions.ts`, which `index.ts` re-exports the
      // factories of — so a static `@tiptap/core` value import here puts the
      // tiptap chunk in the EAGER host barrel. `mergeAttributes` is INJECTED
      // instead, and this is the assertion that the injection stays.
      //
      // The graph-level half of the fence lives in `surface.dom.test.ts`; this is
      // the file-level half, so the file cannot acquire the import again
      // without something here going red.
      const src = readSource(join(import.meta.dirname, "code-block-language.ts"));
      const valueImports = [
        ...src.matchAll(/(?:^|\n)\s*import\s+(?!type\b)([\s\S]*?)\s*from\s*['"]@tiptap\//g),
      ];
      expect(valueImports.map((m) => m[0].trim())).toEqual([]);
    });

    it("takes the merge as an argument, and uses the one it was given", () => {
      // A wrapper that ignored the argument and imported its own would
      // satisfy the import fence above while still being wrong — so the
      // CALL is asserted, not just the signature.
      const calls: unknown[][] = [];
      const spy = (...objects: unknown[]) => {
        calls.push(objects);
        return {};
      };
      const spec = withGatedCodeLanguage(
        { extend: (s: Spec) => s } as unknown as Parameters<typeof withGatedCodeLanguage>[0],
        spy as unknown as Parameters<typeof withGatedCodeLanguage>[1],
      ) as unknown as Spec;
      spec.renderHTML.call(
        { options: { HTMLAttributes: { a: 1 } } },
        { node: { attrs: { language: "ts" } }, HTMLAttributes: { b: 2 } },
      );
      expect(calls).toHaveLength(1);
      expect(calls[0]![0]).toEqual({ a: 1 });
      expect(calls[0]![1]).toEqual({ b: 2 });
    });
  });
});
