// Tiptap's image, table and refused link with the gates of `safe-content.ts` where they parse and
// render. Type-only tiptap imports, as in `extensions.ts`. See docs/details/editor-safe-content.md.

import type { Extensions, InputRule, MarkdownParseHelpers, MarkdownToken } from "@tiptap/core";
import type { DOMOutputSpec } from "@tiptap/pm/model";
import { safeHrefOrNull } from "./link-url.js";
import {
  markdownAlt,
  markdownLink,
  readMarkdownAlt,
  readMarkdownTitle,
} from "./markdown-escapes.js";
import {
  isSafeColwidth,
  isSafeImageSource,
  isSafeTableSpan,
  isStorableImageSource,
  TABLE_ALIGNMENTS,
} from "./safe-content.js";

type AnyExtension = Extensions[number];
/** Passed in, because tiptap loads late. */
export type CoreMergeAttributes = (typeof import("@tiptap/core"))["mergeAttributes"];

export function safeImage(image: AnyExtension, mergeAttributes: CoreMergeAttributes): AnyExtension {
  // What tiptap binds as `this` on a config method; its types leave it out.
  type Ctx = { options: { HTMLAttributes?: Record<string, unknown> } };
  return image.extend({
    parseHTML() {
      return [
        {
          tag: "img[src]",
          // The STORE gate: content that ARRIVES may not bring a `data:` image.
          getAttrs: (element: HTMLElement) =>
            isStorableImageSource(element.getAttribute("src")) ? null : false,
        },
      ];
    },
    renderHTML(
      this: Ctx,
      {
        node,
        HTMLAttributes,
      }: {
        node: { attrs?: Record<string, unknown> };
        HTMLAttributes: Record<string, unknown>;
      },
    ) {
      const src = typeof node.attrs?.src === "string" ? node.attrs.src : "";
      if (isSafeImageSource(src))
        return ["img", mergeAttributes(this.options.HTMLAttributes ?? {}, HTMLAttributes)];
      // Without `src` rather than with an empty one, which requests the current page.
      // `mergeAttributes` on both branches, because this replaces upstream's.
      const { src: _dropped, ...safeAttrs } = HTMLAttributes;
      return ["img", mergeAttributes(this.options.HTMLAttributes ?? {}, safeAttrs)];
    },
    // Typing `![alt](src)` bypasses `parseHTML`, so it gets the same gate.
    addInputRules(this: { parent?: (() => InputRule[]) | null }) {
      return (this.parent?.() ?? []).map((rule) => {
        const apply = rule.handler;
        rule.handler = (props) => (isStorableImageSource(props.match[3]) ? apply(props) : null);
        return rule;
      });
    },
    parseMarkdown: (token: MarkdownToken, helpers: MarkdownParseHelpers) => {
      // Reject unsafe schemes, then normalize — one gate so the image and
      // link parse paths cannot drift. `safeHrefOrNull` folds both steps.
      const src = safeHrefOrNull(token.href);
      // The image gate, as in `parseHTML`: `safeHrefOrNull` lets `//host/x` through, and an image
      // fetches it without a click.
      const text = readMarkdownAlt(String(token.text ?? ""));
      if (!src || !isStorableImageSource(src)) {
        return text ? helpers.createTextNode(text) : [];
      }
      return helpers.createNode("image", {
        src,
        title: token.title ? readMarkdownTitle(token.title) : null,
        alt: text || null,
      });
    },
    renderMarkdown: (node: { attrs?: Record<string, unknown> }) => {
      // The image gate first, as on import. Without a usable source the alt is written as text,
      // still escaped.
      const raw = node.attrs?.src;
      const src =
        typeof raw === "string" && isStorableImageSource(raw) ? safeHrefOrNull(raw) : null;
      const alt = markdownAlt(String(node.attrs?.alt ?? ""));
      if (!src) return alt;
      return `!${markdownLink(alt, src, node.attrs?.title)}`;
    },
  });
}

/** Static HTML only: the editor needs `href=""` to keep a refused link focusable. */
export function inertRefusedLinks(link: AnyExtension): AnyExtension {
  return link.extend({
    renderHTML(this: { parent?: ((props: object) => DOMOutputSpec) | null }, props: object) {
      const spec = this.parent!(props) as [string, Record<string, unknown>, 0];
      const [tag, { href, ...attrs }, hole] = spec;
      return href ? spec : [tag, attrs, hole];
    },
  });
}

/** The parts of a ProseMirror node {@link gateColumns} touches. */
type TableNode = {
  attrs: Record<string, unknown>;
  firstChild: TableNode | null;
  content: { replaceChild: (index: number, node: TableNode) => unknown };
  marks: unknown;
  type: { create: (attrs: unknown, content: unknown, marks: unknown) => TableNode };
  forEach: (fn: (child: TableNode) => void) => void;
  copy: (content: unknown) => TableNode;
};

/** `table` with the first row's `colspan` / `colwidth` made safe to render. */
function gateColumns(table: TableNode): TableNode {
  const row = table.firstChild;
  if (!row) return table;
  let changed = false;
  const cells: TableNode[] = [];
  row.forEach((cell) => {
    const { colspan, colwidth } = cell.attrs;
    const spanOk = isSafeTableSpan(colspan);
    const widthOk = colwidth == null || isSafeColwidth(colwidth);
    if (spanOk && widthOk) {
      cells.push(cell);
      return;
    }
    changed = true;
    const attrs = {
      ...cell.attrs,
      colspan: spanOk ? colspan : 1,
      colwidth: widthOk ? colwidth : null,
    };
    cells.push(cell.type.create(attrs, cell.content, cell.marks));
  });
  if (!changed) return table;
  return table.copy(table.content.replaceChild(0, row.type.create(row.attrs, cells, row.marks)));
}

/** Gates the node before upstream's `renderHTML` builds `<colgroup>` from it:
 * that path reads `colspan` and `colwidth` directly, past any per-attribute gate. */
export function safeTable(table: AnyExtension): AnyExtension {
  return table.extend({
    renderHTML(
      this: { parent?: ((props: object) => DOMOutputSpec) | null },
      props: { node: TableNode; HTMLAttributes: Record<string, unknown> },
    ) {
      return this.parent!({ ...props, node: gateColumns(props.node) });
    },
  });
}

/**
 * A table cell writes only a known alignment. Upstream puts the stored value into `style`
 * unchecked, and it is already in there when a node's `renderHTML` runs: so it is read back out of
 * `style` and written only when it is in the allowed set.
 */
export function safeTableCell(
  cell: AnyExtension,
  tag: "td" | "th",
  mergeAttributes: CoreMergeAttributes,
): AnyExtension {
  return cell.extend({
    // Upstream's `validate` refuses a `null` width, which stored documents may hold.
    addAttributes(this: { parent?: (() => Record<string, object>) | null }) {
      const parent = this.parent?.() ?? {};
      return { ...parent, colwidth: { ...parent.colwidth, validate: undefined } };
    },
    renderHTML(
      this: { options: { HTMLAttributes?: Record<string, unknown> } },
      {
        node,
        HTMLAttributes,
      }: {
        node: { attrs: Record<string, unknown> };
        HTMLAttributes: Record<string, unknown>;
      },
    ) {
      const attrs = { ...HTMLAttributes };
      if (node.attrs.colwidth != null && !isSafeColwidth(node.attrs.colwidth))
        delete attrs.colwidth;
      const align = readAlignFromStyle(attrs.style);
      delete attrs.align;
      delete attrs.style;
      if (align && TABLE_ALIGNMENTS.has(align)) attrs.style = `text-align: ${align}`;
      // The last of three limits on a span, for what arrived past the other two. Dropped, not
      // clamped: the browser and the DOCX exporter loop over it.
      for (const span of ["colspan", "rowspan"] as const) {
        const value = attrs[span];
        if (value != null && !isSafeTableSpan(value)) delete attrs[span];
      }
      // The host's cell attributes still count, and cannot bring back what was removed above.
      return [tag, mergeAttributes(this.options.HTMLAttributes ?? {}, attrs), 0];
    },
  });
}

/**
 * The `text-align` of a `style`, only when it is EXACTLY an allowed value. The input is untrusted,
 * and a prefix match would let `center; position: fixed` through.
 */
function readAlignFromStyle(style: unknown): string | null {
  if (typeof style !== "string") return null;
  for (const declaration of style.split(";")) {
    const colon = declaration.indexOf(":");
    if (colon === -1) continue;
    if (declaration.slice(0, colon).trim().toLowerCase() !== "text-align") continue;
    const value = declaration
      .slice(colon + 1)
      .trim()
      .toLowerCase();
    return value === "" ? null : value;
  }
  return null;
}
