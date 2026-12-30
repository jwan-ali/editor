import { Link, isAllowedUri } from "@tiptap/extension-link";
import type {
  JSONContent,
  MarkdownParseHelpers,
  MarkdownRendererHelpers,
  MarkdownToken,
} from "@tiptap/core";
import { FILE_PROTOCOL } from "./constants.js";
import {
  isRenderableHref,
  markdownDestination,
  markdownLinkText,
  markdownTitle,
  readMarkdownTitle,
  safeHrefOrNull,
} from "./link-url.js";
import {
  effectiveLinkTarget,
  safeLinkClass,
  safeLinkRel,
  safeLinkTarget,
  SAFE_LINK_REL,
} from "./safe-content.js";

// The link mark, checked where it RENDERS and where Markdown is read or written. `link-url.ts`
// checks what is stored. The two have to agree: a scheme that tiptap adds goes into
// `SAFE_PROTOCOLS` (`constants.ts`), never through `register()`. See
// docs/details/editor-safe-content.md.

/** The Link mark with its render gates. `file:` may be stored, and is not rendered. */
export const SafeLink = Link.configure({
  // Off: upstream's own opens a window without `noopener`. A read-only link opens by itself, and
  // while editing the bubble does it.
  openOnClick: false,
  protocols: [FILE_PROTOCOL],
  /** The type first: upstream throws on a value that is no string, and `href` declares no type. */
  isAllowedUri: (url, ctx) =>
    typeof url === "string" && !!isAllowedUri(url, ctx.protocols) && isRenderableHref(url),
}).extend({
  /**
   * The other four attributes. None is checked upstream, so a stored value would reach the `<a>` as
   * it is. `null` DROPS one, except `rel`, whose absence would give the other page a handle on this
   * one. See docs/details/editor-safe-content.md.
   */
  addAttributes() {
    const parent = (this.parent?.() ?? {}) as Record<string, Record<string, unknown>>;
    const gate = (name: string, project: (attrs: Record<string, unknown>) => string | null) => ({
      ...parent[name],
      // `parent[name]` is spread rather than replaced so `default`, `parseHTML`
      // and anything a future tiptap adds survive; only `renderHTML` is ours.
      renderHTML: (attrs: Record<string, unknown>) => ({ [name]: project(attrs) }),
    });
    return {
      ...parent,
      // `parseHTML` cleans what a paste brings, or one odd attribute makes the
      // whole document fail the store gate. `null` takes tiptap's default.
      class: { ...gate("class", () => safeLinkClass()), parseHTML: () => null },
      target: {
        ...gate("target", (attrs) => safeLinkTarget(attrs.target)),
        parseHTML: (element: HTMLElement) => safeLinkTarget(element.getAttribute("target")),
      },
      // `rel` REPAIRS rather than erases, and reads the EFFECTIVE target, as the
      // store gate does.
      rel: {
        ...gate("rel", (attrs) => {
          const target = effectiveLinkTarget(attrs.target);
          // An explicit `null` overrides tiptap's default, so it is filled here.
          if (attrs.rel == null) return target === "_blank" ? SAFE_LINK_REL : null;
          // The module's constant, never a host's configuration.
          return safeLinkRel(attrs.rel, target) ?? SAFE_LINK_REL;
        }),
        parseHTML: (element: HTMLElement) =>
          safeLinkRel(
            element.getAttribute("rel"),
            effectiveLinkTarget(safeLinkTarget(element.getAttribute("target"))),
          ),
      },
    };
  },
  parseMarkdown: (token: MarkdownToken, helpers: MarkdownParseHelpers) => {
    const href = safeHrefOrNull(token.href);
    if (!href) return helpers.parseInline(token.tokens || []);
    return helpers.applyMark("link", helpers.parseInline(token.tokens || []), {
      href,
      title: token.title ? readMarkdownTitle(token.title) : null,
    });
  },
  renderMarkdown: (node: JSONContent, helpers: MarkdownRendererHelpers) => {
    // Untyped in ProseMirror.
    const attrs = (node.attrs ?? {}) as { href?: unknown; title?: unknown };
    // Without `String()` in front, which would turn an object into a link to `[object Object]`.
    const href = safeHrefOrNull(attrs.href);
    // Escaped: inside code the text comes raw, and a `]` in it would end the link.
    const text = markdownLinkText(helpers.renderChildren(node));
    // As when reading: the text stays, the link goes.
    if (!href) return text;
    // A stored title can be a number, and the escape would throw on it.
    const title = String(attrs.title ?? "");
    const destination = markdownDestination(href);
    return title
      ? `[${text}](${destination} "${markdownTitle(title)}")`
      : `[${text}](${destination})`;
  },
});
