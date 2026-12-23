/**
 *
 * `safe-content.ts` is the stored-content audit shared by the markdown importer
 * and the KB save validator. The module has no DOM and no tiptap runtime —
 * importing it must stay free of both, and this file is where that is asserted.
 * See docs/details/editor-safe-content.md §One home, three callers.
 */
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
// Type-only: the module under test must stay importable with no tiptap runtime
// (a server `load` and the client extension set both reach it).
import type { JSONContent } from "@tiptap/core";
import { isSafeHref } from "./link-url";
import {
  clampTableSpans,
  hasSafeContentAttributes,
  isSafeImageSource,
  MAX_CONTENT_WALK_DEPTH,
  MAX_TABLE_SPAN,
  SAFE_DATA_IMAGE_RE,
  SAFE_IMAGE_MIME_RE,
  isStorableImageSource,
  TABLE_ALIGNMENTS,
} from "./safe-content";
import { readSource } from "./testing/read-source";

const doc = (content: unknown[]): JSONContent => ({ type: "doc", content }) as JSONContent;

describe("hasSafeContentAttributes", () => {
  it("accepts a plain document", () => {
    expect(hasSafeContentAttributes(doc([{ type: "paragraph" }]))).toBe(true);
    expect(hasSafeContentAttributes({ type: "doc" })).toBe(true);
  });

  it("returns FALSE for a malformed tree instead of throwing", () => {
    // `internals.ts` exports this as the supported seam for a host with a
    // custom image path, and that is where it gets pointed at
    // `JSON.parse(hostJson)` — so a malformed document has to come back as
    // `false`. The sibling walker in the DOCX exporter (`isContentNode`)
    // already answered these with `false`, and two walkers over the same trees
    // must not disagree. See docs/details/editor-safe-content.md §The shape
    // check is SHARED.
    const malformed: unknown[] = [
      { type: "doc", content: "x" },
      { type: "doc", content: [null] },
      { type: "doc", content: [{ type: "paragraph", content: "x" }] },
      { type: "doc", content: [{ type: "paragraph", attrs: "nope" }] },
      { type: "doc", content: [{ type: "text", text: "x", marks: "nope" }] },
      { type: "doc", content: [{ type: "text", text: "x", marks: [null] }] },
      // `{ type: 'link' }` with no `attrs` is NOT malformed: an absent href
      // is what ProseMirror's `computeAttrs` materialises for a mark created
      // without one. It is asserted as a benign shape below.
      null,
      undefined,
      "not a document",
      42,
      [],
    ];
    for (const value of malformed) {
      let threw: unknown = null;
      let answer: unknown = null;
      try {
        answer = hasSafeContentAttributes(value as never);
      } catch (error) {
        threw = error;
      }
      expect(threw, JSON.stringify(value) ?? String(value)).toBeNull();
      expect(answer, JSON.stringify(value) ?? String(value)).toBe(false);
    }
    // The benign shapes still pass, so the guard is not simply refusing
    // everything.
    expect(hasSafeContentAttributes({ type: "doc" } as never)).toBe(true);
    expect(
      hasSafeContentAttributes({
        type: "doc",
        content: [{ type: "text", text: "x", marks: [{ type: "link", attrs: { href: "/a" } }] }],
      } as never),
    ).toBe(true);
    // A link mark with no href at all — no `attrs` key, or an explicit
    // `null`, which is the value `computeAttrs` writes for a mark created
    // without one. It is inert at every consumer (`SafeLink#isAllowedUri`
    // type-checks it to tiptap's rejected branch; `renderMarkdown` coerces to
    // `''`), so rejecting the document over one would be the defect.
    for (const mark of [
      { type: "link" },
      { type: "link", attrs: {} },
      { type: "link", attrs: { href: null } },
    ]) {
      expect(
        hasSafeContentAttributes({
          type: "doc",
          content: [{ type: "text", text: "x", marks: [mark] }],
        } as never),
        JSON.stringify(mark),
      ).toBe(true);
    }
  });

  it("rejects an unsafe link destination at any depth", () => {
    const link = (href: string) => ({
      type: "text",
      text: "x",
      marks: [{ type: "link", attrs: { href } }],
    });
    expect(
      hasSafeContentAttributes(doc([{ type: "paragraph", content: [link("/kb/page")] }])),
    ).toBe(true);
    for (const href of ["javascript:alert(1)", "data:text/html,<script>", "vbscript:x"]) {
      expect(
        hasSafeContentAttributes(doc([{ type: "paragraph", content: [link(href)] }])),
        href,
      ).toBe(false);
    }
    // Nested two levels — the walk is recursive, not just top-down.
    expect(
      hasSafeContentAttributes(
        doc([
          {
            type: "blockquote",
            content: [{ type: "paragraph", content: [link("javascript:alert(1)")] }],
          },
        ]),
      ),
    ).toBe(false);
  });

  it("rejects an unsafe or missing image source", () => {
    expect(
      hasSafeContentAttributes(doc([{ type: "image", attrs: { src: "/uploads/a.png" } }])),
    ).toBe(true);
    for (const src of [
      "javascript:alert(1)",
      "data:text/html,<script>",
      "//evil.example/px.gif",
      "file:///etc/passwd",
      "",
    ]) {
      expect(hasSafeContentAttributes(doc([{ type: "image", attrs: { src } }])), src).toBe(false);
    }
    // An image node with no src at all is as unusable as a bad one.
    expect(hasSafeContentAttributes(doc([{ type: "image", attrs: {} }]))).toBe(false);
  });

  it("rejects a protocol-relative image src that a LINK href may carry", () => {
    // The audit used `isSafeHref`, which allows `//host/…` for links (a
    // navigation you can see and back out of). An `<img src>` is a silent
    // subresource fetch, so the same shape leaks the reader's IP + Referer —
    // reachable end to end through the WordPress importer's re-host rewrite.
    expect(isSafeHref("//evil.example/px.gif")).toBe(true);
    expect(isSafeImageSource("//evil.example/px.gif")).toBe(false);
    expect(isStorableImageSource("//evil.example/px.gif")).toBe(false);
    expect(
      hasSafeContentAttributes(doc([{ type: "image", attrs: { src: "//evil.example/x.png" } }])),
    ).toBe(false);
    expect(isSafeImageSource("https://cdn.example/a.png")).toBe(true);
    expect(isSafeImageSource("/uploads/a.png")).toBe(true);
  });

  it("splits the render gate from the store gate on data: alone", () => {
    // Two named predicates, because the audit rejects `data:` while the render
    // side accepts it: the KB save validator's rejection of inline base64
    // images depends on that split. See
    // docs/details/editor-safe-content.md §The allowlist is a CHECKLIST.
    const dataUrl = "data:image/png;base64,AAA";
    // Render: allowed (inert, and the DOCX embedding path needs it).
    expect(isSafeImageSource(dataUrl)).toBe(true);
    // Store: never persisted.
    expect(isStorableImageSource(dataUrl)).toBe(false);
    expect(hasSafeContentAttributes(doc([{ type: "image", attrs: { src: dataUrl } }]))).toBe(false);
    // Everything http(s)/relative is accepted by both — the split is exactly
    // the one shape, not a general tightening.
    for (const src of ["/uploads/a.png", "https://cdn.example/a.png", "./a.png", "../a.png"]) {
      expect(isSafeImageSource(src), src).toBe(true);
      expect(isStorableImageSource(src), src).toBe(true);
    }
  });

  it("gates authored colours and table alignment against the shared allowlists", () => {
    expect(
      hasSafeContentAttributes(
        doc([{ type: "text", marks: [{ type: "textStyle", attrs: { color: "#ef4444" } }] }]),
      ),
    ).toBe(true);
    expect(
      hasSafeContentAttributes(
        doc([
          {
            type: "text",
            marks: [{ type: "highlight", attrs: { color: "url(x)" } }],
          },
        ]),
      ),
    ).toBe(false);
    expect(hasSafeContentAttributes(doc([{ type: "tableCell", attrs: { align: "center" } }]))).toBe(
      true,
    );
    // The classic CSS-injection payload: rejected by the allowlist, not by a
    // substring check.
    expect(
      hasSafeContentAttributes(
        doc([{ type: "tableCell", attrs: { align: "center; position: fixed" } }]),
      ),
    ).toBe(false);
    // Cells cannot justify; headings/paragraphs can.
    expect(
      hasSafeContentAttributes(doc([{ type: "tableCell", attrs: { align: "justify" } }])),
    ).toBe(false);
    expect(
      hasSafeContentAttributes(doc([{ type: "heading", attrs: { textAlign: "justify" } }])),
    ).toBe(true);
    expect(TABLE_ALIGNMENTS.has("justify")).toBe(false);
  });

  // The node-level gates above the mark-level ones. The case before this only
  // ever put `textStyle`/`highlight` on a TEXT NODE's marks, so deleting either
  // node-level branch entirely left the file green — and this is the KB save
  // validator's only colour and alignment gate.
  it("rejects an unsafe authored colour on a textStyle/highlight NODE, not just its mark", () => {
    expect(hasSafeContentAttributes(doc([{ type: "highlight", attrs: { color: "url(x)" } }]))).toBe(
      false,
    );
    expect(
      hasSafeContentAttributes(
        doc([{ type: "textStyle", attrs: { color: "red; position: fixed" } }]),
      ),
    ).toBe(false);
    // …and still accepts the authored values, so the gate is the allowlist
    // rather than a blanket refusal of the node types.
    expect(
      hasSafeContentAttributes(doc([{ type: "highlight", attrs: { color: "#fde68a" } }])),
    ).toBe(true);
    expect(
      hasSafeContentAttributes(doc([{ type: "textStyle", attrs: { color: "#ef4444" } }])),
    ).toBe(true);
    // A null/absent colour is not authored, so it is not this gate's business.
    expect(hasSafeContentAttributes(doc([{ type: "highlight", attrs: { color: null } }]))).toBe(
      true,
    );
  });

  it("rejects an injected textAlign on a heading or paragraph", () => {
    expect(
      hasSafeContentAttributes(
        doc([{ type: "paragraph", attrs: { textAlign: "center; position: fixed" } }]),
      ),
    ).toBe(false);
    expect(
      hasSafeContentAttributes(doc([{ type: "heading", attrs: { textAlign: "middle" } }])),
    ).toBe(false);
    // The allowlist membership direction, so the gate cannot be "reject
    // everything" either.
    for (const align of ["left", "center", "right", "justify"]) {
      expect(
        hasSafeContentAttributes(doc([{ type: "paragraph", attrs: { textAlign: align } }])),
        align,
      ).toBe(true);
    }
    // A paragraph with no authored alignment is untouched.
    expect(hasSafeContentAttributes(doc([{ type: "paragraph" }]))).toBe(true);
  });

  it("rejects a codeBlock language that changes the DOCUMENT rather than naming a grammar", () => {
    // THE MUTATION THIS GUARDS: deleting the `codeBlock` arm from
    // `hasSafeContentAttributes` makes every row below return `true`.
    //
    // `@tiptap/extension-code-block` declares `language` with `default: null` and
    // NO `validate`, so both stored-content gates run
    // `createNodeFromContent(…, { errorOnInvalidContent: true })` over a value
    // nothing checks — the one audited attribute with two live sinks.
    //
    // Sink 1, a class attribute: the code block renders
    // `language-${attrs.language}`, and `.ed-panel` is a BARE
    // `position: fixed; z-index: 70` selector — a fixed overlay planted inside
    // the document.
    const block = (language: unknown) =>
      hasSafeContentAttributes(doc([{ type: "codeBlock", attrs: { language } }]));

    expect(block("x ed-panel")).toBe(false);
    expect(block("ts ed-tb")).toBe(false);
    expect(block("a ed-tb b")).toBe(false);
    // Sink 2, a markdown fence delimiter: `renderMarkdown` emits
    // ` ```${language} `, so a newline closes the fence in `getMarkdown()`.
    expect(block("ts\n```\n")).toBe(false);
    expect(block("\nts")).toBe(false);
    // Any quote or attribute delimiter is a class-string injection.
    expect(block('ts"onclick="alert(1)')).toBe(false);
    expect(block("ts'")).toBe(false);
    // And the shape gate is part of the gate: a non-string cannot be a language.
    expect(block(5)).toBe(false);
    expect(block({})).toBe(false);
    expect(block(["ts"])).toBe(false);

    // The accept direction, or the gate could be "reject everything". Real
    // grammar ids — including the punctuation ones, which is why the class
    // carries `+` and `#` — round-trip.
    for (const language of [
      "ts",
      "js",
      "python",
      "c++",
      "f#",
      "objective-c",
      "shell-session",
      "c#",
    ]) {
      expect(block(language), language).toBe(true);
    }
    // An ABSENT language is not a malformed one. `@tiptap` materialises
    // `language: null` on any code block that has none, so `!= null` rather
    // than a bare presence test — the same reasoning the link `href` arm
    // gives.
    expect(block(null)).toBe(true);
    expect(block(undefined)).toBe(true);
    expect(hasSafeContentAttributes(doc([{ type: "codeBlock" }]))).toBe(true);
    // `class: highlightAuto` — the sentinel tiptap renders as no language class.
    expect(block("highlightAuto")).toBe(true);
  });

  it("stops descending past the depth cap instead of overflowing the stack", () => {
    // Build a document deeper than the cap, with an unsafe href just past it.
    // Past the cap the subtree is accepted uninspected (the callers
    // schema-validate first), so this must return rather than throw.
    let node: Record<string, unknown> = {
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "x",
          marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }],
        },
      ],
    };
    for (let i = 0; i <= MAX_CONTENT_WALK_DEPTH + 5; i++) {
      node = { type: "blockquote", content: [node] };
    }
    expect(() => hasSafeContentAttributes(doc([node]))).not.toThrow();
    // Just inside the cap the same payload IS caught.
    let shallow: Record<string, unknown> = {
      type: "paragraph",
      content: [
        { type: "text", text: "x", marks: [{ type: "link", attrs: { href: "javascript:x" } }] },
      ],
    };
    for (let i = 0; i < 5; i++) shallow = { type: "blockquote", content: [shallow] };
    expect(hasSafeContentAttributes(doc([shallow]))).toBe(false);
  });

  it("the depth cap does NOT skip the SHAPE check", () => {
    // The ordering of the two guards, asserted because it is invisible in the
    // result for every well-formed input: the cap's answer is "accept
    // uninspected", so evaluated first it accepts the shape check too. Only
    // `isValidPageContent` schema-validates before calling in — on the
    // `internals.ts` seam, where a host hands this function
    // `JSON.parse(hostJson)`, the shape guard is the only thing between a
    // malformed tree and the walk that dereferences `node.content`.
    //
    // The malformed node lands at EXACTLY `MAX_CONTENT_WALK_DEPTH + 1` — the only
    // depth at which the two orderings differ. See
    // docs/details/editor-safe-content.md §The depth cap.
    const wrapTo = (leaf: Record<string, unknown>) => {
      let node = leaf;
      // doc is depth 0, so N wrappers put the leaf at depth N + 1.
      for (let i = 0; i < MAX_CONTENT_WALK_DEPTH; i++) {
        node = { type: "blockquote", content: [node] };
      }
      return node;
    };
    // Leaf at depth MAX + 1: past the cap, so accepted uninspected — the
    // documented, intended behaviour.
    expect(hasSafeContentAttributes(doc([wrapTo({ type: "paragraph" })]))).toBe(true);
    // Same depth and shape, MALFORMED content: the shape guard still runs.
    expect(hasSafeContentAttributes(doc([wrapTo({ type: "paragraph", content: "x" })]))).toBe(
      false,
    );
  });

  it("a malformed subtree just INSIDE the cap is rejected too (control for the above)", () => {
    // Without this, the case above would also pass against a `depth` cap of
    // zero — which is the other way to stop skipping the shape check, and the
    // one that would defeat the stack-overflow protection the cap exists for.
    let deep: Record<string, unknown> = { type: "doc", content: "x" };
    for (let i = 0; i < 5; i++) deep = { type: "blockquote", content: [deep] };
    expect(hasSafeContentAttributes(deep)).toBe(false);
  });
});

describe("inline image formats", () => {
  it("accepts exactly one spelling of each raster format, in both gates", () => {
    for (const ext of ["png", "jpeg", "jpg", "webp"]) {
      expect(SAFE_IMAGE_MIME_RE.test(`image/${ext}`), ext).toBe(true);
      expect(SAFE_DATA_IMAGE_RE.test(`data:image/${ext};base64,AA==`), ext).toBe(true);
    }
  });

  it("rejects everything outside the pipeline, including SVG and GIF", () => {
    // The WebLARS pipeline serves only PNG/JPEG/WebP and does not sanitize.
    for (const mime of ["image/svg+xml", "image/gif", "image/bmp", "text/html", "image/avif"]) {
      expect(SAFE_IMAGE_MIME_RE.test(mime), mime).toBe(false);
      expect(SAFE_DATA_IMAGE_RE.test(`data:${mime};base64,AA==`), mime).toBe(false);
    }
  });

  it("is case-insensitive and anchored", () => {
    expect(SAFE_IMAGE_MIME_RE.test("IMAGE/PNG")).toBe(true);
    expect(SAFE_DATA_IMAGE_RE.test("DATA:IMAGE/PNG;BASE64,AA==")).toBe(true);
    // No scheme smuggling through an unanchored match.
    expect(SAFE_IMAGE_MIME_RE.test("text/html;x=image/png")).toBe(false);
    expect(SAFE_DATA_IMAGE_RE.test("x data:image/png;base64,AA==")).toBe(false);
    // The prefix alone is not a data URL — the `;` and metadata are required.
    expect(SAFE_DATA_IMAGE_RE.test("data:image/png")).toBe(false);
  });
});

describe("MAX_CONTENT_WALK_DEPTH", () => {
  it("matches the DOCX exporter's depth cap", async () => {
    // Two depth-capped walkers over the same trees, and the NUMBERS have to
    // stay aligned (the policies differ deliberately: this one fails closed,
    // the exporter truncates). The exporter imports the constant, which makes
    // drift impossible; what is left to pin is that it really does import it
    // rather than re-deriving a local. See
    // docs/details/editor-docx.md §Nesting depth is bounded on BOTH walkers.
    const source = readSource(resolve(process.cwd(), "src/lib/editor/server/word/export.ts"));
    expect(source).toMatch(/MAX_CONTENT_WALK_DEPTH/);
    // Re-aliasing it to a local `MAX_CONTENT_DEPTH` would be a second NAME for
    // a value the whole module shares — the same shape of hazard as a second
    // number. Comment lines are stripped before counting: the file's own
    // docstring quotes the comparison, and a fence that answers to how the
    // surrounding comment is worded measures the writer, not the code. Two
    // sites remain — `isContentNode` and `sanitizeExportImages`.
    const code = source
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    const comparisons = code.match(/depth > MAX_CONTENT_WALK_DEPTH/g) ?? [];
    expect(comparisons).toHaveLength(2);
    // No local alias, and no hard-coded number of any name.
    expect(source).not.toMatch(/const MAX_CONTENT_DEPTH/);
    expect(source).not.toMatch(/depth > \d+/);
  });
});

describe("attribute TYPE is part of the gate", () => {
  // `String(value)` before the check audited a DIFFERENT value than the
  // renderer receives. A number, a boolean, an array and an object all coerce
  // to something `isSafeHref` accepts, so every one passed the audit AND
  // `isValidPageContent` (which schema-validates without type-checking mark
  // attrs) and then threw out of tiptap's `isAllowedUri` — which is not the
  // `[tiptap error]: Invalid content` the mount path recognises. See
  // docs/details/editor-safe-content.md §The audit gates attribute TYPE.
  const linkDoc = (href: unknown) =>
    doc([
      {
        type: "paragraph",
        content: [{ type: "text", marks: [{ type: "link", attrs: { href } }], text: "x" }],
      },
    ]);

  it("rejects a non-string link href rather than auditing its coercion", () => {
    for (const href of [12345, true, false, { a: 1 }, ["//evil.com"], [1, 2]]) {
      expect(String(href ?? "")).not.toBe("");
      expect(hasSafeContentAttributes(linkDoc(href))).toBe(false);
    }
  });

  it("rejects an empty or blank href, which absence does not license", () => {
    // The half of the absent-href rule that is a GATE rather than an absence:
    // `markAttrs?.href != null` short-circuits only on `null`/`undefined`, so
    // every PRESENT value still has to survive the type test and the scheme
    // allowlist.
    for (const href of ["", "   ", " ", "﻿"]) {
      expect(hasSafeContentAttributes(linkDoc(href))).toBe(false);
    }
    // The executable schemes. `//evil.com` is deliberately NOT here:
    // `link-url.ts` allows protocol-relative destinations for LINKS (they
    // navigate, they do not execute) and is stricter only for `<img src>`,
    // where the same string would be a fetch against an attacker host.
    for (const href of ["javascript:alert(1)", "data:text/html,<script>", "vbscript:x"]) {
      expect(hasSafeContentAttributes(linkDoc(href))).toBe(false);
    }
  });

  it("still accepts the string hrefs that were always accepted", () => {
    for (const href of ["https://example.com", "/kb/page", "#anchor", "./x", "mailto:a@b.co"]) {
      expect(hasSafeContentAttributes(linkDoc(href))).toBe(true);
    }
    // A link mark with NO href is ABSENT, not malformed: ProseMirror's
    // `computeAttrs` materialises `href: null` for a mark whose href was never
    // set — which is what a bare `toggleLink()` produces, and `toggleLink` is
    // reachable from a host through the `internals` seam. Rejecting the whole
    // document over one inert mark would be the defect.
    expect(hasSafeContentAttributes(linkDoc(undefined))).toBe(true);
    expect(hasSafeContentAttributes(linkDoc(null))).toBe(true);
  });

  it("rejects non-string image src / align / textAlign", () => {
    expect(hasSafeContentAttributes(doc([{ type: "image", attrs: { src: 12345 } }]))).toBe(false);
    expect(hasSafeContentAttributes(doc([{ type: "tableCell", attrs: { align: 5 } }]))).toBe(false);
    expect(hasSafeContentAttributes(doc([{ type: "paragraph", attrs: { textAlign: true } }]))).toBe(
      false,
    );
  });
});

describe("the depth cap skips the whole attribute audit, not just URLs and colours", () => {
  // The cap's docstring must NOT say it "only weakens the URL/colour audit":
  // alignment is audited too, and `textAlign` is the one audited attribute
  // with no render-time backstop, so past the cap the walk really is the whole
  // boundary. Both halves need a test that would fail if it stopped being.
  const nest = (depth: number, inner: unknown) => {
    let n = inner;
    for (let i = 0; i < depth; i++) n = { type: "blockquote", content: [n] };
    return doc([n as JSONContent]);
  };
  const evil = 'center;background:url("https://evil.example/beacon")';

  it("rejects the payload at depth 0 and accepts it past the cap — the documented gap", () => {
    const shallow = doc([{ type: "paragraph", attrs: { textAlign: evil } }]);
    const deep = nest(MAX_CONTENT_WALK_DEPTH + 1, {
      type: "paragraph",
      attrs: { textAlign: evil },
    });
    expect(hasSafeContentAttributes(shallow)).toBe(false);
    // Premise for the next test: past the cap the walk really does stop.
    expect(hasSafeContentAttributes(deep)).toBe(true);
  });
});

describe("link mark attributes beyond `href`", () => {
  // `@tiptap/extension-link` declares `href`, `target`, `rel`, `class` and
  // `title`, and NONE of the five declares `validate` — so every one reaches
  // the rendered `<a>` verbatim. `class` was the one with teeth (its sink is a
  // bare, unscoped `position: fixed` selector). See `safe-link.ts` for the
  // render-side half, and docs/details/editor-safe-content.md §The link mark.
  const link = (attrs: Record<string, unknown>) =>
    doc([
      {
        type: "paragraph",
        content: [{ type: "text", text: "x", marks: [{ type: "link", attrs }] }],
      } as JSONContent,
    ]);

  it("accepts the shapes the render gate passes on", () => {
    expect(hasSafeContentAttributes(link({ href: "/ok", class: "kb-link" }))).toBe(true);
    expect(hasSafeContentAttributes(link({ href: "/ok", target: "_blank" }))).toBe(true);
    expect(
      hasSafeContentAttributes(link({ href: "/ok", target: "_blank", rel: "noopener noreferrer" })),
    ).toBe(true);
    expect(hasSafeContentAttributes(link({ href: "/ok", target: "_self", rel: "nofollow" }))).toBe(
      true,
    );
    // An ABSENT attribute is the extension's own default, not a malformed one —
    // the same `!= null` first rule every colour arm in this file states.
    expect(hasSafeContentAttributes(link({ href: "/ok" }))).toBe(true);
  });

  it("rejects a malformed `class`", () => {
    // A shape test, and NOT the render gate — see SAFE_LINK_CLASS_RE. What it
    // buys is boundedness: a megabyte of class text, a quote that breaks out of
    // the attribute, a space that splits the list.
    for (const hostile of ["a b", 'a"b', "a>b", "a\nb", "x".repeat(65), "a/b", 7, {}]) {
      expect(hasSafeContentAttributes(link({ href: "/ok", class: hostile })), String(hostile)).toBe(
        false,
      );
    }
  });

  it("rejects a non-allowlisted `target`", () => {
    for (const hostile of ["evilframe", "_parent", "_top", "_BLANK", 7]) {
      expect(
        hasSafeContentAttributes(link({ href: "/ok", target: hostile })),
        String(hostile),
      ).toBe(false);
    }
  });

  it("rejects a `rel` that would re-enable `window.opener` on a `_blank` link", () => {
    // `mergeAttributes` gives the stored attribute priority over tiptap's
    // `noopener noreferrer nofollow` default, so `rel: "opener"` wins — and it
    // is the one spelling that explicitly re-enables the opener. `target` and
    // `rel` are therefore checked TOGETHER: neither half means anything
    // checked alone.
    expect(hasSafeContentAttributes(link({ href: "/ok", target: "_blank", rel: "opener" }))).toBe(
      false,
    );
    expect(
      hasSafeContentAttributes(link({ href: "/ok", target: "_blank", rel: "noreferrer" })),
    ).toBe(false);
    // The same `rel` on a `_self` link is fine — there is no opener to sever.
    expect(hasSafeContentAttributes(link({ href: "/ok", target: "_self", rel: "opener" }))).toBe(
      true,
    );
  });

  it("rejects a hostile `rel` on a link with NO stored `target`", () => {
    // The store/render parity case. The store gate reads the RAW stored
    // attributes, where an absent `target` is `undefined`; the render gate
    // reads the COMPUTED ones, where tiptap's
    // `default: this.options.HTMLAttributes.target` has already made it
    // `_blank`. The two ends must answer the same question about the same
    // attribute, so the effective target is the resolution both share.
    expect(hasSafeContentAttributes(link({ href: "/ok", rel: "opener" }))).toBe(false);
    expect(hasSafeContentAttributes(link({ href: "/ok", rel: "noreferrer" }))).toBe(false);
    // A safe `rel` is still fine, and so is a document that names no `rel`
    // at all — the absence is the document's, and tiptap's default covers it.
    expect(hasSafeContentAttributes(link({ href: "/ok", rel: "noopener" }))).toBe(true);
    expect(hasSafeContentAttributes(link({ href: "/ok" }))).toBe(true);
  });

  it("rejects a non-string `title` and accepts a string one", () => {
    // `renderMarkdown` already coerces `title` with `String()` and
    // `setAttribute` stringifies it, so a non-string is inert rather than
    // dangerous. The audit says so instead of implying otherwise.
    expect(hasSafeContentAttributes(link({ href: "/ok", title: 'A "quoted" title' }))).toBe(true);
    expect(hasSafeContentAttributes(link({ href: "/ok", title: 123 }))).toBe(false);
    expect(hasSafeContentAttributes(link({ href: "/ok", title: { evil: true } }))).toBe(false);
  });
});

describe("table cell spans", () => {
  // A WORK bound, not a style one. `@tiptap/extension-table`'s
  // `TableView.updateColumns` reads `node.attrs.colspan` DIRECTLY — not the
  // rendered attributes — so no `renderHTML` can gate it, and a stored
  // `colspan: 5000000` is about 10 kB of JSON that allocates five million
  // `<col>` nodes on every mount.
  const cell = (attrs: Record<string, unknown>) =>
    doc([
      {
        type: "table",
        content: [{ type: "tableRow", content: [{ type: "tableCell", attrs }] }],
      } as JSONContent,
    ]);

  it("accepts in-range spans and an absent one", () => {
    expect(hasSafeContentAttributes(cell({}))).toBe(true);
    expect(hasSafeContentAttributes(cell({ colspan: 1, rowspan: 1 }))).toBe(true);
    expect(hasSafeContentAttributes(cell({ colspan: MAX_TABLE_SPAN, rowspan: 4 }))).toBe(true);
  });

  it("rejects a span that makes the renderer loop", () => {
    for (const hostile of [MAX_TABLE_SPAN + 1, 5_000_000, 0, -1, 1.5, "4", NaN, Infinity]) {
      expect(hasSafeContentAttributes(cell({ colspan: hostile })), String(hostile)).toBe(false);
    }
    expect(hasSafeContentAttributes(cell({ rowspan: 5_000_000 }))).toBe(false);
  });

  it("clamps rather than rejects, on the render side", () => {
    // The repair, deliberately not the rejection: the walk above rejects a new
    // STORE, and this runs where the walk cannot reach — the render path, for
    // documents saved before the arm existed, handed over by an `internals`
    // host, or (the real gap) nested past the depth cap.
    const doc_ = cell({ colspan: 5_000_000, rowspan: "7" });
    expect(hasSafeContentAttributes(doc_)).toBe(false);
    clampTableSpans(doc_);
    expect(hasSafeContentAttributes(doc_)).toBe(true);
    const table = (doc_.content as JSONContent[])[0]!;
    const row = (table.content as JSONContent[])[0]!;
    const attrs = (row.content as JSONContent[])[0]!.attrs as Record<string, number>;
    expect(attrs.colspan).toBe(MAX_TABLE_SPAN);
    // A non-numeric span coerces in `updateColumns`'s `j < value` comparison, so
    // the safe answer for that shape is `1`, not the ceiling.
    expect(attrs.rowspan).toBe(1);
  });

  // The return value answers "did this call WRITE anything", so an unclamped
  // tree is distinguishable from a clamped one. The callers do not read it
  // today (`mount-editor.ts` calls `clampTableSpans(parsed)` for its side
  // effect), so nothing pins the drift.
  it("reports WHETHER it wrote, so an unclamped tree is distinguishable", () => {
    expect(clampTableSpans(cell({ colspan: 5_000_000 }))).toBe(true);
    expect(clampTableSpans(cell({}))).toBe(false);
    expect(clampTableSpans(cell({ colspan: 1, rowspan: 2 }))).toBe(false);
  });

  it("reports a clamp found DEEP in the tree, from the root it was handed", () => {
    // The recursion's answer is discarded nowhere: a clamp inside a table cell
    // must be visible to the caller holding the document, and the document root
    // is where both in-repo callers call in from.
    const nested = doc([
      { type: "blockquote" },
      { type: "blockquote", content: [(cell({ rowspan: "7" }).content ?? [])[0]] },
    ]);
    expect(clampTableSpans(nested)).toBe(true);
    const blockquote = (nested.content as JSONContent[])[1]!;
    const row = (blockquote.content as JSONContent[])[0]!.content as JSONContent[];
    expect((row[0]!.content as JSONContent[])[0]!.attrs).toMatchObject({ rowspan: 1 });
  });

  it("reports FALSE past the depth cap — nothing below was reached, so nothing below was written", () => {
    // The one honest `false`, and the whole subtree below it is unrepaired: a
    // caller that believes the clamp covered a document has been told otherwise.
    const deep = cell({ colspan: 5_000_000 });
    const cellAttrs = () => {
      const table = (deep.content as JSONContent[])[0]!;
      const row = (table.content as JSONContent[])[0]!;
      return (row.content as JSONContent[])[0]!.attrs as Record<string, number>;
    };
    expect(clampTableSpans(deep, MAX_CONTENT_WALK_DEPTH + 1)).toBe(false);
    expect(cellAttrs().colspan, "the capped call repaired nothing").toBe(5_000_000);
    // Non-vacuity: the same tree, one level inside the cap, IS repaired — so the
    // `false` above is the cap and not "the fixture was never hostile".
    expect(clampTableSpans(deep)).toBe(true);
    expect(cellAttrs().colspan).toBe(MAX_TABLE_SPAN);
  });

  it("leaves a document it did not repair byte-identical", () => {
    // A "repair" that rewrote a clean document would be a repair nobody asked
    // for, and the in-range arm is the one that must be a genuine no-op.
    const clean = cell({ colspan: 2, rowspan: 2 });
    const before = JSON.stringify(clean);
    expect(clampTableSpans(clean)).toBe(false);
    expect(JSON.stringify(clean)).toBe(before);
  });
});
