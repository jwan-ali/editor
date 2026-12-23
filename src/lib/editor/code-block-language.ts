import type { AnyExtension, JSONContent, MarkdownRendererHelpers } from "@tiptap/core";
import { safeCodeLanguage } from "./safe-content";

/**
 * Upstream's own attribute merge, as an INJECTED value.
 *
 * The same type `extensions.ts` declares for its own injected reads
 * (`CoreMergeAttributes`), duplicated here because the two files must not import
 * each other: `extensions.ts` imports THIS one, so a type import the other way
 * would be a cycle.
 *
 * Re-implementing the merge here would be a second spelling of how an
 * extension's `HTMLAttributes` combine with its declared ones — so it is PASSED
 * IN rather than re-spelled, and the caller is the one that already resolves
 * `@tiptap/core` (dynamically, through `loadCore()`).
 */
// NOT exported: it names a parameter of this module's own `createLanguageMenu`
// options and nothing outside this file writes one. Export it the day a host has
// to name the shape — `MenuKeysOptions` in `roving.ts` is the same refusal.
type MergeAttributes = (...objects: Record<string, unknown>[]) => Record<string, unknown>;

/**
 * The RENDER-side re-gate for `codeBlock.language`, wrapped around any code-block
 * extension.
 *
 * The attribute reaches THREE sinks — the node view's `code.className`,
 * `renderHTML`'s class attribute, and the markdown fence delimiter — and
 * upstream declares `language` with no `validate`, so one home all three can
 * import is the only shape that gates all three. A rejected value becomes `''`:
 * "no language", never a mangled one and never a sanitised guess.
 *
 * `mergeAttributes` is INJECTED rather than imported, so this file stays off
 * the eager host barrel. See docs/details/editor-code-blocks.md §The language
 * render-gate.
 */
export function withGatedCodeLanguage<T extends AnyExtension>(
  extension: T,
  mergeAttributes: MergeAttributes,
): T {
  return extension.extend({
    // Overriding `renderHTML` REPLACES upstream's whole implementation, so
    // the `pre > code` structure and the `mergeAttributes` call are reproduced
    // here rather than inherited. `extensions.dom.test.ts` fences that no override
    // in this module returns a bare attrs object.
    renderHTML(
      this: { options: { HTMLAttributes?: Record<string, unknown> } },
      { node, HTMLAttributes }: { node: JSONContent; HTMLAttributes: Record<string, unknown> },
    ) {
      const language = safeCodeLanguage(node.attrs?.language);
      return [
        "pre",
        mergeAttributes(this.options.HTMLAttributes ?? {}, HTMLAttributes),
        ["code", { class: language ? codeLanguageClass(language) : null }, 0],
      ];
    },
    renderMarkdown(node: JSONContent, h: MarkdownRendererHelpers) {
      const language = safeCodeLanguage(node.attrs?.language);
      // Both shapes mirror upstream's with the language replaced. An EMPTY
      // block still emits an opening and a closing fence rather than nothing,
      // so the gate can never leave a fence unterminated.
      if (!node.content) return `\`\`\`${language}\n\n\`\`\``;
      return [`\`\`\`${language}`, h.renderChildren(node), "```"].join("\n");
    },
  }) as T;
}

/**
 * The `language-<id>` class a code block's node view paints, or `''`.
 *
 * The node view's class comes from the same `safeCodeLanguage` the other two
 * sinks use: two constructions of one class name is two places to change when
 * the prefix moves.
 */
export function codeLanguageClass(language: string): string {
  const safe = safeCodeLanguage(language);
  return safe ? `language-${safe}` : "";
}
