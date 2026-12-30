import type { AnyExtension, JSONContent, MarkdownRendererHelpers } from "@tiptap/core";
import { codeFence } from "./markdown-code.js";
import { safeCodeLanguage } from "./safe-content.js";

/**
 * Tiptap's own merge of attributes, passed in because tiptap loads late. `extensions.ts` has the
 * same type, and importing it would be a cycle.
 */
// NOT exported: it names a parameter of this module's own `createLanguageMenu`
// options and nothing outside this file writes one. Export it the day a host has
// to name the shape — `MenuKeysOptions` in `roving.ts` is the same refusal.
type MergeAttributes = (...objects: Record<string, unknown>[]) => Record<string, unknown>;

type LanguageAttributes = {
  language?: { parseHTML?: (element: HTMLElement) => unknown };
};

type ClipboardRead = { clipboardData: { getData: (type: string) => string } | null };

type PastePlugin = {
  props: { handlePaste?: (view: unknown, event: ClipboardRead, slice: unknown) => unknown };
};

/** `event`, with a VS Code language the store gate refuses read as `plaintext`. */
function gatedPaste(event: ClipboardRead): ClipboardRead {
  const data = event.clipboardData;
  if (!data) return event;
  const getData = (type: string) => {
    const value = data.getData(type);
    if (type !== "vscode-editor-data" || !value) return value;
    const mode = (JSON.parse(value) as { mode?: unknown } | null)?.mode;
    return !mode || safeCodeLanguage(mode) ? value : JSON.stringify({ mode: "plaintext" });
  };
  return { clipboardData: { getData } };
}

/**
 * Check a code block's language where it renders: in the node view's class, in the HTML and in the
 * Markdown fence. One that is refused becomes `''`, no language. See
 * docs/details/editor-code-blocks.md §The language render-gate.
 */
export function withGatedCodeLanguage<T extends AnyExtension>(
  extension: T,
  mergeAttributes: MergeAttributes,
): T {
  return extension.extend({
    // A pasted language the store gate refuses would make the document unsaveable.
    addAttributes(this: { parent?: (() => LanguageAttributes) | null }) {
      const parent = this.parent?.() ?? {};
      const read = parent.language?.parseHTML;
      const parseHTML = (element: HTMLElement) => safeCodeLanguage(read?.(element)) || null;
      return { ...parent, language: { ...parent.language, parseHTML } };
    },
    addProseMirrorPlugins(this: { parent?: (() => PastePlugin[]) | null }) {
      const plugins = this.parent?.() ?? [];
      for (const { props } of plugins) {
        const paste = props.handlePaste;
        if (!paste) continue;
        props.handlePaste = (view, event, slice) => paste(view, gatedPaste(event), slice);
      }
      return plugins;
    },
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
      const body = node.content ? h.renderChildren(node) : "";
      // Longer than any run in the body, or the body closes its own fence.
      const fence = codeFence(body, 3);
      if (!node.content) return `${fence}${language}\n\n${fence}`;
      return [`${fence}${language}`, body, fence].join("\n");
    },
  }) as T;
}

/** The class for a language, or `''`. */
export function codeLanguageClass(language: string): string {
  const safe = safeCodeLanguage(language);
  return safe ? `language-${safe}` : "";
}
