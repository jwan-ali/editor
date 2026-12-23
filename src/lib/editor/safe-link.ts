import { Link, isAllowedUri } from "@tiptap/extension-link";
import type {
  JSONContent,
  MarkdownParseHelpers,
  MarkdownRendererHelpers,
  MarkdownToken,
} from "@tiptap/core";
import { FILE_PROTOCOL } from "./constants";
import {
  isRenderableHref,
  markdownDestination,
  markdownLinkText,
  markdownTitle,
  safeHrefOrNull,
} from "./link-url";
import {
  effectiveLinkTarget,
  safeLinkClass,
  safeLinkRel,
  safeLinkTarget,
  SAFE_LINK_REL,
} from "./safe-content";

// The link mark, with the RENDER-path gates installed.
//
// `@tiptap/markdown` copies markdown link destinations into the `link` mark
// without the protocol filter the Link extension applies to pasted/typed URLs,
// so stored content like `[x](javascript:…)` would otherwise render as a live
// executable href. `parseMarkdown` therefore applies the same allowlist: a
// rejected link keeps its text but loses the link.
//
// Used wherever markdown becomes a document: the editor does not parse markdown
// (its markdown tab is read-only), but the WordPress and .docx imports do
// server-side.
//
// Mirror of the tiptap Link extension's default `protocols` list lives in
// `constants.ts` (tiptap-free) so `link-url.ts` can align without importing
// this module's `@tiptap/extension-link` runtime. Import `SAFE_PROTOCOLS` and
// `FILE_PROTOCOL` from `./constants` (or the public barrel) for new code —
// re-check on every tiptap upgrade: if upstream adds a protocol, markdown links
// using it will be stripped here until the list matches.
//
// See docs/details/editor-safe-content.md.

/**
 * The Link mark extension, with the RENDER-path gates installed.
 *
 * `SafeLink` IS the Link extension — `Link.configure(...)`, installed into the
 * editor — so this file is the render-path boundary: it gates what the READER
 * is handed. `link-url.ts` gates what may be STORED, and the two are
 * deliberately one policy expressed at the two ends of the pipe — they must be
 * kept aligned, and `link-url.dom.test.ts` asserts the store gate is never narrower
 * than the gate below.
 *
 * Hosts must not `register()` extra protocols directly — keep `SAFE_PROTOCOLS`
 * and `link-url.ts` aligned instead.
 *
 * `file:` is STORABLE here (markdown round-trip) and NOT renderable: the href
 * gate below also runs `isRenderableHref`. See `link-url.ts`.
 *
 * See docs/details/editor-safe-content.md.
 */
export const SafeLink = Link.configure({
  openOnClick: "whenNotEditable",
  protocols: [FILE_PROTOCOL],
  /**
   * The href gate the RENDER path runs, and the one that has to type-check.
   *
   * `@tiptap/extension-link`'s own `renderHTML` calls
   * `this.options.isAllowedUri(HTMLAttributes.href, …)`, whose default is
   * `isAllowedUri(url, ctx.protocols)` — and that helper ends in
   * `uri.replace(UNICODE_WHITESPACE_REGEX_GLOBAL, "")`, which THROWS
   * `TypeError: uri.replace is not a function` on a non-string truthy `href`.
   * So tiptap's gate is a VALUE gate, not a TYPE gate, and the default is only
   * safe because ProseMirror normally guarantees the type.
   *
   * It does not, here. The Link mark declares `href` with no attribute type, so
   * `computeAttrs` runs no `validate` and nothing coerces it — and the walk's
   * `isSafeStringAttr` check is depth-capped: a document nested one level past
   * `MAX_CONTENT_WALK_DEPTH` is accepted UNINSPECTED, so a non-string href
   * survives validation and then throws inside `Link.renderHTML` on every
   * reader's mount.
   *
   * So the type test belongs HERE, at the render gate, exactly as
   * `renderMarkdown` below already treats `attrs.title` with `String()` for the
   * same reason. A non-string href is not allowed, which is tiptap's own
   * "rejected" branch — it renders `<a href="">`, inert — rather than a crash.
   *
   * tiptap's own `isAllowedUri` is called with `ctx.protocols` rather than
   * reimplemented, so the protocol semantics are byte-identical to the default:
   * the only difference is the `typeof` test in front of it.
   *
   * See docs/details/editor-safe-content.md.
   */
  isAllowedUri: (url, ctx) =>
    typeof url === "string" && !!isAllowedUri(url, ctx.protocols) && isRenderableHref(url),
}).extend({
  /**
   * The RENDER-side re-gate for the link mark's other four attributes — the
   * counterpart of the stored-content audit's `link` arm in `safe-content.ts`.
   *
   * None of the five link attributes declares `validate`, so a stored value
   * reaches the rendered `<a>` VERBATIM without a per-attribute `renderHTML`;
   * `href` is gated at the node level in `isAllowedUri`, the other four here.
   *
   * Per-attribute rather than a node-level override, because `Link.renderHTML`
   * is where `isAllowedUri` runs. `null` DROPS the attribute — except `rel`,
   * whose absence re-enables `window.opener`. See docs/details/editor-safe-content.md.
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
      class: gate("class", () => safeLinkClass()),
      target: gate("target", (attrs) => safeLinkTarget(attrs.target)),
      // The `rel` gate REPAIRS rather than erases, and it reads the EFFECTIVE
      // target — the same number the store gate reads, so the two ends of the
      // pipe cannot answer different questions about the same attribute.
      //
      // `attrs.target` here is the COMPUTED attribute, so tiptap's default
      // (`_blank`) is already in it, and `effectiveLinkTarget` is what the
      // STORE gate applies to the raw stored value — the two agree.
      rel: gate("rel", (attrs) => {
        const rel = safeLinkRel(attrs.rel, effectiveLinkTarget(attrs.target));
        // `null` here means one of three things: the document named no
        // `rel` (leave it to tiptap's default), the shape is wrong, or the
        // value would re-enable the opener. Only the last two are the
        // gate's business — the first is the document's absence, and
        // erasing it would take the default with it.
        if (rel !== null) return rel;
        if (attrs.rel == null) return null;
        // A `rel` the gate refuses is REPLACED by the safe list, so the
        // anchor keeps `noopener` (and `noreferrer`) rather than losing
        // them. The module's own constant, not a read of
        // `this.options.HTMLAttributes.rel`: a host's configuration must
        // not be able to become the repair for a hostile stored value.
        return SAFE_LINK_REL;
      }),
    };
  },
  parseMarkdown: (token: MarkdownToken, helpers: MarkdownParseHelpers) => {
    // Reject the scheme, then normalize — `safeHrefOrNull` is both steps,
    // shared with the image renderer in `extensions.ts` so the two markdown
    // parse gates cannot drift.
    const href = safeHrefOrNull(token.href);
    if (!href) return helpers.parseInline(token.tokens || []);
    return helpers.applyMark("link", helpers.parseInline(token.tokens || []), {
      href,
      title: token.title || null,
    });
  },
  renderMarkdown: (node: JSONContent, helpers: MarkdownRendererHelpers) => {
    // ProseMirror attrs are untyped by design; the Link mark declares
    // `href`/`title` without attribute types. One localized cast beats
    // hand-typing the whole node param (which then forced an
    // `as never` on `renderChildren`, disabling its checking entirely).
    const attrs = (node.attrs ?? {}) as { href?: unknown; title?: unknown };
    // `safeHrefOrNull`, NOT `String(attrs.href ?? '')` in front of `isSafeHref`.
    // A coercion audits a DIFFERENT value than the one `parseMarkdown`
    // accepts, so an exported `.md` could carry a destination the importer
    // would strip — `href: {evil:true}` becomes `"[object Object]"`,
    // `isSafeHref` reads the scheme-less string as a browser-resolved relative
    // (the arm it deliberately allows), and the export writes
    // `[text](<%5Bobject%20Object%5D>)`. Same reason as the RENDER gate's
    // `typeof` test, read from the other end of the pipe: a non-string href is
    // not a URL, and this is the ONE gate for it — `parseMarkdown` above and the
    // audit in `safe-content.ts` all reach it through the same function, so the
    // three cannot drift.
    const href = safeHrefOrNull(attrs.href);
    // `markdownLinkText`, not the raw `renderChildren` output: `@tiptap/markdown`
    // returns text RAW inside a `code` context, so an unescaped `]` in the link
    // text closes the span and the exported `.md` re-parses into a link the
    // editor never created. See `link-url.ts#markdownLinkText`.
    const text = markdownLinkText(helpers.renderChildren(node));
    // The bare text, for every reason `safeHrefOrNull` answers `null` — an
    // unsafe scheme, a non-string, or a value that normalizes to nothing. Same
    // degradation `parseMarkdown` applies at the other end of the round-trip.
    if (!href) return text;
    // `String()` is load-bearing: the Link mark declares `title` with no
    // attribute type, so ProseMirror does not coerce it, and the stored-
    // content validator only checks `href`. A numeric `title` would
    // otherwise reach `markdownTitle` and throw, breaking every markdown
    // render for the whole document.
    const title = String(attrs.title ?? "");
    const destination = markdownDestination(href);
    return title
      ? `[${text}](${destination} "${markdownTitle(title)}")`
      : `[${text}](${destination})`;
  },
});
