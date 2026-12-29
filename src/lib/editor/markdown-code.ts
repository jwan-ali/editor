// Code cannot be backslash-escaped in markdown: only its delimiter keeps it code.
// See docs/details/editor-code-blocks.md §Markdown delimiters.
//
// Type-only tiptap imports: `extensions.ts` is on the eager host barrel.

import type { AnyExtension, JSONContent, MarkdownRendererHelpers } from "@tiptap/core";
import {
  layOutLists,
  prepareTextForMarkdown,
  restoreMarkdownEscapes,
  STRIKE_HTML,
  stripPlaceholders,
} from "./markdown-text.js";

/** A `code` span with a delimiter of its own: serializer only, never in the schema. */
const CODE_SPAN = "edCodeSpan";

/** A backtick run longer than any inside `body`, and at least `min` long. */
export function codeFence(body: string, min: number): string {
  let longest = 0;
  for (const run of body.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return "`".repeat(Math.max(min, longest + 1));
}

/** GFM splits a table row on `|` even inside code, unless an odd number of
 * backslashes precedes it. */
function escapeCellPipes(text: string): string {
  return text.replace(/(\\*)\|/g, (match, slashes: string) =>
    slashes.length % 2 === 0 ? `${slashes}\\|` : match,
  );
}

/** A table row is one line, on which a fence holds nothing: each line is a span of its own. */
function codeLines(node: JSONContent): JSONContent {
  const source = node.content?.map((child) => child.text).join("") ?? "";
  const content = source
    .split(/\r\n|\r|\n/)
    .flatMap((text, i) => [
      ...(i ? [{ type: "hardBreak" }] : []),
      ...(text.trim() ? [{ type: "text", text, marks: [{ type: "code" }] }] : []),
    ]);
  return { type: "paragraph", content };
}

/** A copy of `node` whose code cannot escape once serialized. */
export function prepareCodeForMarkdown(
  node: JSONContent,
  inTable = false,
  inCodeBlock = false,
): JSONContent {
  if (node.type === "text") {
    const source = node.text ?? "";
    const marked = node.marks?.some((mark) => mark.type === "code") ?? false;
    if (!marked && !inCodeBlock) return node;
    let text = inTable ? escapeCellPipes(source) : source;
    // A blank line would end the paragraph, and the span with it.
    if (marked) text = text.replace(/\r\n|\r|\n/g, " ");
    if (!marked || !text.includes("`")) return text === source ? node : { ...node, text };
    const fence = codeFence(text, 1);
    // CommonMark strips one padding space, which separates an edge backtick.
    const trimmed = text.trim();
    const pad = trimmed.startsWith("`") || trimmed.endsWith("`") ? " " : "";
    const attrs = { open: `${fence}${pad}`, close: `${pad}${fence}` };
    return {
      ...node,
      text,
      marks: node.marks!.map((mark) => (mark.type === "code" ? { type: CODE_SPAN, attrs } : mark)),
    };
  }
  if (inTable && node.type === "codeBlock") return prepareCodeForMarkdown(codeLines(node), true);
  if (!node.content) return node;
  const table = inTable || node.type === "table";
  const codeBlock = inCodeBlock || node.type === "codeBlock";
  let changed = false;
  const content = node.content.map((child) => {
    const next = prepareCodeForMarkdown(child, table, codeBlock);
    if (next !== child) changed = true;
    return next;
  });
  return changed ? { ...node, content } : node;
}

/** `Markdown` preparing delimiters and escapes before its serializer runs. */
export function withSafeMarkdown<T extends AnyExtension>(
  markdown: T,
  mark: { create: (config: Record<string, unknown>) => unknown },
): T {
  return markdown.extend({
    onBeforeCreate(event) {
      // Upstream builds the manager here, so it has to run first.
      this.parent?.(event);
      const manager = this.editor.markdown;
      if (!manager) return;
      manager.registerExtension(
        mark.create({
          name: CODE_SPAN,
          code: true,
          renderMarkdown: (node: JSONContent, h: MarkdownRendererHelpers) =>
            `${node.attrs?.open}${h.renderChildren(node)}${node.attrs?.close}`,
        }) as AnyExtension,
      );
      manager.registerExtension(
        mark.create({
          name: STRIKE_HTML,
          renderMarkdown: (node: JSONContent, h: MarkdownRendererHelpers) =>
            `<del>${h.renderChildren(node)}</del>`,
        }) as AnyExtension,
      );
      layOutLists(manager);
      const serialize = manager.serialize.bind(manager);
      manager.serialize = (content: JSONContent) => {
        // Stripped first, so the URL gate reads the address that is written out.
        const clean = stripPlaceholders(content);
        const prepared = prepareTextForMarkdown(prepareCodeForMarkdown(clean));
        return restoreMarkdownEscapes(serialize(prepared));
      };
    },
  }) as T;
}
