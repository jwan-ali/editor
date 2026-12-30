/**
 */
import { describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { StarterKit } from "@tiptap/starter-kit";
import { SAFE_PROTOCOLS } from "./constants";
import { SafeLink } from "./safe-link";
import { normalizeUrl, safeHrefOrNull } from "./link-url";
import { generateHTML } from "@tiptap/html";
import { createContentExtensions } from "./extensions";
import { hasSafeContentAttributes } from "./safe-content";

describe("SAFE_PROTOCOLS pin", () => {
  // Mirror of @tiptap/extension-link's default `protocols` (not exported
  // upstream). Pinned so a tiptap upgrade that adds a protocol surfaces here:
  // markdown links using it would be stripped until this list matches.
  // Re-check upstream on every tiptap bump.
  it("matches the upstream Link default set", () => {
    expect([...SAFE_PROTOCOLS]).toEqual([
      "http",
      "https",
      "ftp",
      "ftps",
      "mailto",
      "tel",
      "callto",
      "sms",
      "cid",
      "xmpp",
    ]);
  });

  it("stays aligned with normalizeUrl (accepted URLs are never stripped)", () => {
    for (const protocol of SAFE_PROTOCOLS) {
      expect(normalizeUrl(`${protocol}:example.com`)).toBe(`${protocol}:example.com`);
    }
  });
});

describe("SafeLink.renderMarkdown", () => {
  it("escapes destinations and titles without changing their meaning", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const render = (SafeLink as any).config.renderMarkdown;
    const helpers = { renderChildren: () => "Docs" };
    // The parens must be percent-encoded: `[D](<…a(b)>)` terminates the
    // destination early and parses as a different target, so leaving them
    // literal silently rewrites the link on a markdown round-trip.
    expect(
      render({ attrs: { href: "https://example.com/a(b)", title: 'A "quoted" title' } }, helpers),
    ).toBe('[Docs](<https://example.com/a%28b%29> "A \\"quoted\\" title")');
  });

  it("coerces a non-string title instead of throwing", () => {
    // The Link mark declares `title` with no attribute type, so
    // ProseMirror never coerces it and the stored-content validator only
    // checks `href`. A numeric title must not break every markdown render
    // for the whole document.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const render = (SafeLink as any).config.renderMarkdown;
    const helpers = { renderChildren: () => "Docs" };
    expect(() =>
      render({ attrs: { href: "https://example.com", title: 123 } }, helpers),
    ).not.toThrow();
    expect(render({ attrs: { href: "https://example.com", title: 123 } }, helpers)).toBe(
      '[Docs](<https://example.com> "123")',
    );
  });

  it("drops a NON-STRING href to bare text instead of exporting its coercion", () => {
    // The MARKDOWN half of the type gate. The render-path half has its own test
    // below, and only because the two ends of the pipe are separate code.
    //
    // `renderMarkdown` must not coerce the href before `isSafeHref` sees it: it
    // audits a different value than the one `parseMarkdown` accepts, so an
    // exported `.md` could carry a destination the importer would strip.
    //
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const render = (SafeLink as any).config.renderMarkdown;
    const helpers = { renderChildren: () => "Docs" };
    for (const hostile of [{ evil: true }, 12345, true, ["//evil.com"], null]) {
      expect(render({ attrs: { href: hostile } }, helpers), String(hostile)).toBe("Docs");
    }
    expect(render({ attrs: {} }, helpers), "an absent href").toBe("Docs");
    // The negative control, and the reason this is a TYPE gate and not a blanket
    // refusal: the string shapes the editor actually stores still export as
    // links, relative and absolute alike.
    expect(render({ attrs: { href: "https://example.com/a" } }, helpers)).toBe(
      "[Docs](<https://example.com/a>)",
    );
    expect(render({ attrs: { href: "/kb/page" } }, helpers)).toBe("[Docs](</kb/page>)");
  });

  it("exports the SAME destination the parse gate would store, not the raw value", () => {
    // The drift the shared gate closes, in its non-suspicious form: a value the
    // importer NORMALISES on the way in must not be written out verbatim on the
    // way out, or a round-trip through `.md` rewrites the document.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const render = (SafeLink as any).config.renderMarkdown;
    const helpers = { renderChildren: () => "Docs" };
    expect(render({ attrs: { href: "localhost:3000/kb" } }, helpers)).toBe(
      `[Docs](<${safeHrefOrNull("localhost:3000/kb")}>)`,
    );
    expect(safeHrefOrNull("localhost:3000/kb")).toBe("http://localhost:3000/kb");
    // An unallowlisted scheme is still stripped to bare text, so the shared gate
    // is not a loosening of the render path either.
    expect(render({ attrs: { href: "javascript:alert(1)" } }, helpers)).toBe("Docs");
  });
});

describe("SafeLink.parseMarkdown", () => {
  const parseInline = (tokens: unknown) => ({ inlined: tokens });
  const applyMark = (mark: string, content: unknown, attrs: unknown) => ({ mark, content, attrs });
  const helpers = { parseInline, applyMark } as never;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const parse = (href: string) => (SafeLink as any).config.parseMarkdown({ href }, helpers);

  it("keeps allowlisted protocols as links", () => {
    expect(parse("https://example.com")).toMatchObject({ mark: "link" });
    expect(parse("mailto:a@b.com")).toMatchObject({ mark: "link" });
  });

  it("keeps file: links (non-executable; round-trips typed file: URLs)", () => {
    expect(parse("file:///C:/x.pdf")).toMatchObject({ mark: "link" });
  });

  it("strips javascript: (incl. whitespace-obfuscated) to plain text", () => {
    expect(parse("javascript:alert(1)")).toMatchObject({ inlined: [] });
    expect(parse("java script:alert(1)")).toMatchObject({ inlined: [] });
    expect(parse("JaVaScRiPt:alert(1)")).toMatchObject({ inlined: [] });
  });

  it("strips data:/vbscript:/blob: and C0-prefixed schemes", () => {
    for (const bad of [
      "data:text/html,x",
      "vbscript:msgbox(1)",
      "blob:https://example.com/x",
      "\x01javascript:alert(1)",
      "  javascript:alert(1)",
    ]) {
      expect(parse(bad)).toMatchObject({ inlined: [] });
    }
  });

  it("keeps relative URLs and anchors as links", () => {
    expect(parse("#section")).toMatchObject({ mark: "link" });
    expect(parse("/kb/page")).toMatchObject({ mark: "link" });
    expect(parse("docs/my page")).toMatchObject({
      mark: "link",
      attrs: { href: "docs/my page" },
    });
  });

  it("keeps schemeless loopback as links, normalized to http (parity with normalizeUrl)", () => {
    for (const raw of ["localhost:3000/kb/page", "127.0.0.1:4000", "[::1]:4000/x", "localhost"]) {
      const out = parse(raw);
      expect(out).toMatchObject({ mark: "link" });
      expect(out.attrs.href).toBe(`http://${raw}`);
      expect(normalizeUrl(raw)).toBe(`http://${raw}`);
    }
  });

  it("drops whitespace/control-only destinations instead of storing them", () => {
    expect(parse("   ")).toMatchObject({ inlined: [] });
    expect(parse("\x00\x01 ")).toMatchObject({ inlined: [] });
  });

  it("keeps file: STORABLE but renders it INERT", async () => {
    // The two ends of the pipe differ by exactly one protocol, deliberately.
    // The store gate keeps `file:` so a typed local path round-trips through
    // markdown export → import; the RENDER gate (`isRenderableHref`) refuses it,
    // because a local path — or `file://server/share`, which makes the reader
    // authenticate to a remote host — must not be a live navigation. This test
    // used to assert the href survived into the HTML, which was the defect.
    const html = generateHTML(
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "file",
                marks: [{ type: "link", attrs: { href: "file:///tmp/x" } }],
              },
            ],
          },
        ],
      },
      await createContentExtensions(),
    );
    expect(html).not.toContain('href="file:');
    expect(html).not.toContain("file:///tmp/x");
    // The document itself is still storable, which is what the round-trip needs.
    expect(
      hasSafeContentAttributes({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "file",
                marks: [{ type: "link", attrs: { href: "file:///tmp/x" } }],
              },
            ],
          },
        ],
      }),
    ).toBe(true);
  });

  it("renders a NON-STRING href inertly instead of throwing", async () => {
    // The render-path type gate. `@tiptap/extension-link`'s `isAllowedUri` ends in
    // `uri.replace(...)`, which throws `TypeError: uri.replace is not a function`
    // on a non-string truthy href — so its default is only safe because ProseMirror
    // normally guarantees the type. Here it does not: the Link mark declares
    // `href` with no attribute type, so `computeAttrs` runs no `validate`.
    //
    // The stored-content walk cannot be relied on to catch it either, because
    // that walk is depth-capped and a subtree past `MAX_CONTENT_WALK_DEPTH` is
    // accepted UNINSPECTED — and the consequence is a `TypeError` out of
    // `Link.renderHTML` on every reader's mount.
    //
    // `SafeLink` therefore configures `isAllowedUri` with a `typeof` test in
    // front of tiptap's own helper, so the rejected branch runs and the anchor
    // renders inert.
    const html = generateHTML(
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "numeric", marks: [{ type: "link", attrs: { href: 12345 } }] },
            ],
          },
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "object",
                marks: [{ type: "link", attrs: { href: { evil: true } } }],
              },
            ],
          },
        ],
      } as never,
      await createContentExtensions(),
    );
    // No throw, and the text survives with an inert anchor.
    expect(html).toContain("numeric");
    expect(html).toContain("object");
    // And nothing executable or stringified leaked into an href.
    expect(html).not.toContain("12345");
    expect(html).not.toContain("evil");
  });

  it("still renders a string href exactly as before the type gate", async () => {
    // The negative control for the test above: the gate is a `typeof` test in
    // FRONT of tiptap's own helper, so the protocol semantics are unchanged and
    // no URL that used to render can have stopped.
    const html = generateHTML(
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "ok",
                marks: [{ type: "link", attrs: { href: "https://example.com/a" } }],
              },
            ],
          },
        ],
      },
      await createContentExtensions(),
    );
    expect(html).toContain('href="https://example.com/a"');
  });
  it("drops a hostile stored `class` from the rendered anchor", async () => {
    // The defect this gate exists for. `.ed-panel` is a bare, unscoped
    // `position: fixed; z-index: 70` selector in `editor-floating.css`, so a
    // stored `{"class":"ed-panel"}` is not a cosmetic attribute: it plants an
    // overlay inside the document.
    for (const hostile of ["ed-panel", "a b", 'a"b', "x".repeat(65), ""]) {
      const html = generateHTML(
        {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: "planted",
                  marks: [{ type: "link", attrs: { href: "/ok", class: hostile } }],
                },
              ],
            },
          ],
        } as never,
        await createContentExtensions(),
      );
      expect(html, hostile).not.toContain("ed-panel");
      expect(html, hostile).not.toContain("class=");
      // The link itself is untouched — the gate is per attribute.
      expect(html).toContain('href="/ok"');
    }
  });

  it("drops a WELL-FORMED stored `class` too, and keeps the host's", async () => {
    // The negative control, and the reason the render gate is not a shape test:
    // `kb-link` is as well-formed as `ed-panel` and would pass any shape test. A
    // stored attribute cannot be trusted to distinguish the host's CSS from the
    // module's own unscoped utility selectors, so a stored class is dropped
    // whatever it says.
    const html = generateHTML(
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "ok",
                marks: [{ type: "link", attrs: { href: "/ok", class: "kb-link" } }],
              },
            ],
          },
        ],
      } as never,
      await createContentExtensions(),
    );
    expect(html).not.toContain("kb-link");
    expect(html).toContain('href="/ok"');
  });

  it("never lets a stored `rel` re-enable `window.opener`", async () => {
    // `mergeAttributes` gives the stored attribute priority over
    // `options.HTMLAttributes`, so `rel: "opener"` replaces tiptap's
    // `noopener noreferrer nofollow` default. A `rel` naming no `noopener` on
    // a `_blank` target is REPLACED by the safe list.
    const render = async (attrs: Record<string, unknown>) =>
      generateHTML(
        {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "x", marks: [{ type: "link", attrs }] }],
            },
          ],
        } as never,
        await createContentExtensions(),
      );
    // **The `rel` ATTRIBUTE, not the string.** `not.toContain('opener')` cannot
    // tell "the attribute was dropped" from "the attribute was replaced by the
    // safe list" — and the two are not the same outcome. `mergeAttributes`
    // OVERWRITES `rel` (it MERGES `class`, which is why a `null` there is
    // safe), so dropping it took tiptap's `noopener noreferrer nofollow` with
    // it.
    //
    // The attribute is read out of the rendered HTML because that is the sink:
    // this is a claim about what reaches the reader's DOM.
    const relOf = async (attrs: Record<string, unknown>) => {
      const html = await render(attrs);
      return /<a\b[^>]*\brel="([^"]*)"/.exec(html)?.[1] ?? null;
    };
    expect(await relOf({ href: "/ok", target: "_blank", rel: "opener" })).toBe(
      "noopener noreferrer nofollow",
    );
    expect(await relOf({ href: "/ok", target: "_blank", rel: "noopener" })).toBe("noopener");
    // A `_self` link has no opener to sever, so its `rel` is only shape-audited.
    expect(await relOf({ href: "/ok", target: "_self", rel: "nofollow" })).toBe("nofollow");
    // And a `_blank` link with no stored `rel` at all still gets tiptap's
    // default, because the gate returns `null` for an ABSENT value rather
    // than inventing one.
    expect(await relOf({ href: "/ok", target: "_blank" })).toBe("noopener noreferrer nofollow");
  });

  it("keeps the safe `rel` on a link whose stored `rel` was refused", async () => {
    // The anchor must CARRY a `rel` naming `noopener` in every case where the
    // target is `_blank` — whether the document named a safe `rel`, named none,
    // or named one the gate refused. Relying on the browser's implicit
    // `noopener` instead is not enough: it is true for Chrome 88+/FF 79+/
    // Safari 12.1+ and NOT for the older WebKitGTK the Tauri desktop build
    // embeds.
    const html = await generateHTML(
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "x",
                marks: [{ type: "link", attrs: { href: "/ok", target: "_blank", rel: "opener" } }],
              },
            ],
          },
        ],
      } as never,
      await createContentExtensions(),
    );
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).not.toContain('rel="opener"');
  });

  it("rejects a non-allowlisted stored `target`", async () => {
    const html = generateHTML(
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "x",
                marks: [{ type: "link", attrs: { href: "/ok", target: "evilframe" } }],
              },
            ],
          },
        ],
      } as never,
      await createContentExtensions(),
    );
    expect(html).not.toContain("evilframe");
  });

  it("escapes link text that would close the markdown span", () => {
    // `@tiptap/markdown`'s `encodeTextForMarkdown` returns text RAW inside a
    // `code` context, so an unescaped `]` reaches the renderer and the exported
    // `.md` re-parses into a link the editor never created.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const render = (SafeLink as any).config.renderMarkdown;
    const out = render(
      { attrs: { href: "https://example.com" } },
      { renderChildren: () => "a](javascript:alert(1))" },
    );
    expect(out).toContain("\\]");
    expect(out).not.toContain("a](javascript");
    // The negative control: ordinary text is untouched, so the escape is not
    // rewriting every exported link.
    expect(
      render({ attrs: { href: "https://example.com" } }, { renderChildren: () => "Docs" }),
    ).toBe("[Docs](<https://example.com>)");
  });

  it("disables click-to-open while editing (selects instead of navigating)", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((SafeLink as any).options.openOnClick).toBe(false);
  });

  it("opens no window from a click on a link, editable or not", async () => {
    // The option's value is not the behaviour: upstream has inverted it before.
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const editor = new Editor({
      element: host,
      extensions: [StarterKit.configure({ link: false }), SafeLink],
      content: '<p><a href="https://e.example/">x</a></p>',
    });
    try {
      for (const editable of [true, false]) {
        editor.setEditable(editable);
        const event = new MouseEvent("click", { bubbles: true, button: 0 });
        const link = host.querySelector("a")!;
        Object.defineProperty(event, "target", { value: link });
        editor.view.someProp("handleClick", (handle) => handle(editor.view, 1, event));
      }
      expect(open).not.toHaveBeenCalled();
    } finally {
      editor.destroy();
      host.remove();
      open.mockRestore();
    }
  });
});

/**
 * The STORE gate and the RENDER gate, answering the same question about the
 * same attribute.
 *
 * These two live in different files and see different values: the store gate
 * walks the RAW stored attributes, and the render gate reads the COMPUTED ones
 * (tiptap has already applied its `default:` for `target` and `rel`). So "does
 * this document's `rel` re-enable `window.opener`?" is two questions unless
 * something pins them together.
 *
 * The fence is a TABLE, because the claim is about a PAIR of answers rather
 * than about one value: for each stored shape, the store's verdict and the
 * render's output must agree that the link is safe.
 */
describe("store/render parity for the link `rel`", () => {
  const link = (attrs: Record<string, unknown>) => ({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "x", marks: [{ type: "link", attrs }] }],
      },
    ],
  });

  async function renderedRel(attrs: Record<string, unknown>) {
    const html = await generateHTML(link(attrs) as never, await createContentExtensions());
    return /<a\b[^>]*\brel="([^"]*)"/.exec(html)?.[1] ?? null;
  }

  it("agrees on every stored shape", async () => {
    // `stored` is what the document carries; `storedVerdict` is what the
    // STORE gate says about it; `renderedRel` is what the READER gets.
    //
    // The column that matters is the last one: for every shape the store
    // ACCEPTS, the rendered `rel` must name `noopener` (or the link must not
    // open a new context). A shape the store accepts but the render strips is
    // the defect.
    const cases: {
      stored: Record<string, unknown>;
      storedVerdict: boolean;
      renderedRel: string | null;
    }[] = [
      // No `rel` at all — the document's absence, and tiptap's default.
      { stored: { href: "/ok" }, storedVerdict: true, renderedRel: "noopener noreferrer nofollow" },
      // An explicit `null` overrides tiptap's default, so the render fills it.
      {
        stored: { href: "/ok", target: "_blank", rel: null },
        storedVerdict: true,
        renderedRel: "noopener noreferrer nofollow",
      },
      // A safe `rel` survives verbatim.
      { stored: { href: "/ok", rel: "noopener" }, storedVerdict: true, renderedRel: "noopener" },
      // The hostile shape: refused by the store, and the safe list at
      // render — which is the REPAIR, and the assertion the old
      // `not.toContain('opener')` could not make.
      {
        stored: { href: "/ok", target: "_blank", rel: "opener" },
        storedVerdict: false,
        renderedRel: "noopener noreferrer nofollow",
      },
      // The same `rel` with NO stored target: the shape the store used to
      // accept, because it read the absent target as "not `_blank`".
      {
        stored: { href: "/ok", rel: "opener" },
        storedVerdict: false,
        renderedRel: "noopener noreferrer nofollow",
      },
      // A `_self` link has no opener to sever, so the same `rel` is fine.
      {
        stored: { href: "/ok", target: "_self", rel: "opener" },
        storedVerdict: true,
        renderedRel: "opener",
      },
    ];
    for (const { stored, storedVerdict, renderedRel: expected } of cases) {
      expect(hasSafeContentAttributes(link(stored) as never), JSON.stringify(stored)).toBe(
        storedVerdict,
      );
      expect(await renderedRel(stored), JSON.stringify(stored)).toBe(expected);
    }
  });

  it("never renders a `_blank` link without a `noopener` in its `rel`", () => {
    // The property, stated over the whole space rather than over an
    // enumeration of cases — an enumeration is a list, and a list is only the
    // cases its author imagined.
    //
    // For every stored shape the store gate ACCEPTS, the rendered anchor must
    // either carry a `rel` naming `noopener` or NOT open a new context. The
    // second arm is the `_self` case, and it is why the assertion reads the
    // TARGET.
    const shapes: Record<string, unknown>[] = [];
    for (const target of [undefined, "_blank", "_self"]) {
      for (const rel of [undefined, "opener", "noopener", "noreferrer", "nofollow"]) {
        shapes.push({
          href: "/ok",
          ...(target === undefined ? {} : { target }),
          ...(rel === undefined ? {} : { rel }),
        });
      }
    }
    return Promise.all(
      shapes.map(async (stored) => {
        if (!hasSafeContentAttributes(link(stored) as never)) return;
        const html = await generateHTML(link(stored) as never, await createContentExtensions());
        const anchor = /<a\b[^>]*>/.exec(html)?.[0] ?? "";
        const opensNewContext = /target="_blank"/.test(anchor);
        const rel = /rel="([^"]*)"/.exec(anchor)?.[1] ?? "";
        expect(
          opensNewContext ? /(^| )noopener( |$)/.test(rel) : true,
          `${JSON.stringify(stored)} rendered as ${anchor}`,
        ).toBe(true);
      }),
    ).then(() => undefined);
  });
});
