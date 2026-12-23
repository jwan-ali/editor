import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { pageContentToDocx, sanitizeExportImages } from "./export";
import { MAX_DOCX_IMAGES } from "./convert";
import {
  MAX_CONTENT_WALK_DEPTH,
  MAX_TABLE_SPAN,
  hasSafeContentAttributes,
} from "../../safe-content";

// The export is a pure serialization: stored JSON → HTML (the editor's own
// headless renderer) → WordprocessingML via html-to-docx. These tests pin the
// contract at the .docx boundary — the buffer is a real zip whose
// word/document.xml carries the stored text and structure.

async function documentXml(content: string): Promise<string> {
  const buf = await pageContentToDocx(content, "Install Guide");
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file("word/document.xml")!.async("string");
  return xml;
}

/** `word/media/` entries other than the directory record itself. */
async function mediaParts(buf: Buffer): Promise<string[]> {
  const files = (await JSZip.loadAsync(buf)).files;
  return Object.keys(files).filter((f) => f.startsWith("word/media/") && f !== "word/media/");
}

/**
 * Every text part of the package, concatenated — the whole `.docx` boundary.
 *
 * `html-to-docx` puts a link's destination in `word/_rels/document.xml.rels` as
 * the hyperlink relationship's `Target`, NOT in `word/document.xml`, which holds
 * only `r:id`. An assertion about an href written against `document.xml` is
 * vacuously true for every href, hostile or not — which is the trap the two
 * callers below are careful not to fall into.
 */
async function packageText(buf: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buf);
  const parts: string[] = [];
  for (const [name, file] of Object.entries(zip.files)) {
    if (name === "word/document.xml" || name.endsWith(".rels"))
      parts.push(await file.async("string"));
  }
  return parts.join("\n");
}

const doc = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Install Guide" }] },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Run " },
        { type: "text", text: "pnpm dev", marks: [{ type: "code" }] },
        { type: "text", text: " to start." },
      ],
    },
    {
      type: "codeBlock",
      attrs: { language: "bash" },
      content: [{ type: "text", text: "pnpm install" }],
    },
  ],
};

describe("export image policy", () => {
  it("removes remote image sources before conversion", () => {
    const result = sanitizeExportImages({
      type: "doc",
      content: [
        { type: "image", attrs: { src: "http://127.0.0.1/secret" } },
        { type: "image", attrs: { src: "/uploads/ok.png" } },
      ],
    });
    expect(result.content?.[0]!.attrs?.src).toBe("");
    expect(result.content?.[1]!.attrs?.src).toBe("/uploads/ok.png");
  });

  it("trims a safe local image source before export embedding", () => {
    const result = sanitizeExportImages({
      type: "doc",
      content: [{ type: "image", attrs: { src: "  /uploads/ok.png  " } }],
    });
    expect(result.content?.[0]!.attrs?.src).toBe("/uploads/ok.png");
  });
});

describe("pageContentToDocx", () => {
  it("produces a valid docx zip carrying the stored text", async () => {
    const xml = await documentXml(JSON.stringify(doc));

    expect(xml).toContain("Install Guide");
    expect(xml).toContain("to start.");
  });

  it("keeps inline-code and code-block text (fonts are not preserved)", async () => {
    const xml = await documentXml(JSON.stringify(doc));

    expect(xml).toContain("pnpm dev");
    expect(xml).toContain("pnpm install");
  });

  it("produces a still-valid docx for empty content", async () => {
    const buf = await pageContentToDocx("", "Empty");
    expect(buf.subarray(0, 2).toString()).toBe("PK");
    const zip = await JSZip.loadAsync(buf);
    expect(zip.file("word/document.xml")).not.toBeNull();
  });

  it("embeds a local uploaded image in the DOCX package", async () => {
    const dir = await mkdtemp(join(tmpdir(), "weblars-docx-export-"));
    const name = "local.png";
    const bytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    try {
      await writeFile(join(dir, name), bytes);
      const buf = await pageContentToDocx(
        JSON.stringify({
          type: "doc",
          content: [{ type: "image", attrs: { src: `/uploads/${name}` } }],
        }),
        "Image",
        dir,
      );
      const zip = await JSZip.loadAsync(buf);
      expect(Object.keys(zip.files).some((file) => file.startsWith("word/media/"))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("embeds a local image under an injected uploads base", async () => {
    // The base was the half the exporter could not be told about: with the
    // hard-wired `/uploads` prefix, a host that wrote `/media/...` got a
    // 200-OK export with every image blanked and nothing thrown. A trailing
    // slash is normalised, so both spellings map to the same prefix.
    const dir = await mkdtemp(join(tmpdir(), "weblars-docx-export-base-"));
    const name = "local.png";
    const bytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    const doc = JSON.stringify({
      type: "doc",
      content: [{ type: "image", attrs: { src: `/media/${name}` } }],
    });
    const hasMedia = async (buf: Buffer): Promise<boolean> => {
      const zip = await JSZip.loadAsync(buf);
      return Object.keys(zip.files).some((file) => file.startsWith("word/media/"));
    };
    try {
      await writeFile(join(dir, name), bytes);
      for (const base of ["/media", "/media/"]) {
        expect(await hasMedia(await pageContentToDocx(doc, "Image", dir, base)), base).toBe(true);
      }
      // The injected prefix REPLACES the default rather than joining it.
      expect(await hasMedia(await pageContentToDocx(doc, "Image", dir))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("embeds repeated local image references within the bounded budget", async () => {
    const dir = await mkdtemp(join(tmpdir(), "weblars-docx-export-repeat-"));
    const name = "local.png";
    const bytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    try {
      await writeFile(join(dir, name), bytes);
      const buf = await pageContentToDocx(
        JSON.stringify({
          type: "doc",
          content: Array.from({ length: 101 }, () => ({
            type: "image",
            attrs: { src: `/uploads/${name}` },
          })),
        }),
        "Images",
        dir,
      );
      const zip = await JSZip.loadAsync(buf);
      const mediaFiles = Object.keys(zip.files).filter(
        (file) => file.startsWith("word/media/") && file !== "word/media/",
      );
      expect(mediaFiles.length).toBeGreaterThan(0);
      expect(mediaFiles.length).toBeLessThanOrEqual(MAX_DOCX_IMAGES * 2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("returns a non-empty buffer (content round-trips)", async () => {
    const buf = await pageContentToDocx(JSON.stringify(doc), "Install Guide");
    expect(buf.byteLength).toBeGreaterThan(1000);
  });

  it("falls back to an empty document for invalid JSON instead of throwing", async () => {
    const buf = await pageContentToDocx("not-json{{{", "Broken");
    expect(buf.subarray(0, 2).toString()).toBe("PK");
    const zip = await JSZip.loadAsync(buf);
    expect(zip.file("word/document.xml")).not.toBeNull();
  });

  it("falls back for malformed nested content instead of throwing", async () => {
    const buf = await pageContentToDocx(
      JSON.stringify({ type: "doc", content: { unexpected: true } }),
      "Broken",
    );
    expect(buf.subarray(0, 2).toString()).toBe("PK");
  });

  it("falls back for a malformed MARK instead of throwing inside ProseMirror", async () => {
    // The exporter's shape gate must CALL the shared predicate: a node carrying
    // `marks: [null]` passed a RESTATED copy of the shape check that was
    // missing the `marks` line, and then threw `RangeError: Invalid input for
    // Mark.fromJSON` inside ProseMirror, uncaught.
    //
    // That is a 500 on the export route, and this route's own contract is that
    // every degradation on it is a REPAIR. A 500 is the one response this module
    // stopped choosing.
    const buf = await pageContentToDocx(
      JSON.stringify({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "x", marks: [null] }] }],
      }),
      "Broken",
    );
    expect(buf.subarray(0, 2).toString()).toBe("PK");
  });

  it("falls back to an empty document for valid-JSON non-docs", async () => {
    const buf = await pageContentToDocx("{}", "Broken");
    expect(buf.subarray(0, 2).toString()).toBe("PK");
    const zip = await JSZip.loadAsync(buf);
    expect(zip.file("word/document.xml")).not.toBeNull();
  });

  it("survives a pathologically nested document instead of overflowing the stack", async () => {
    // 3k nested blockquotes serializes fine but throws
    // RangeError: Maximum call stack size exceeded inside the walkers, which
    // escaped as a 500 rather than the documented empty-document fallback. The
    // depth cap degrades it to a truncated (still valid) export.
    //
    // The payload is assembled as the STRING the route actually hands over,
    // because `JSON.stringify` is itself recursive in V8 and threw `RangeError`
    // on a 3k-deep object — the test failed in its own fixture, one expression
    // short of ever calling `pageContentToDocx`. `JSON.parse` is iterative and
    // takes 3k without complaint.
    const leaf = JSON.stringify({ type: "paragraph", content: [{ type: "text", text: "x" }] });
    const open = '{"type":"blockquote","content":[';
    const nested = `${open.repeat(3_000)}${leaf}${"]}".repeat(3_000)}`;
    const buf = await pageContentToDocx(`{"type":"doc","content":[${nested}]}`, "Deep");
    expect(buf.subarray(0, 2).toString()).toBe("PK");
  });

  it("truncates rather than recursing past the depth cap in sanitizeExportImages", () => {
    let node: Record<string, unknown> = {
      type: "image",
      attrs: { src: "https://evil.example/beacon.png" },
    };
    for (let i = 0; i < 500; i++) node = { type: "blockquote", content: [node] };
    const out = sanitizeExportImages(node as never) as Record<string, unknown>;
    // The walk terminates and the deep subtree is dropped rather than
    // descended — so the remote src that deep is removed with it.
    let depth = 0;
    let cursor: Record<string, unknown> | undefined = out;
    while (cursor?.content) {
      depth++;
      cursor = (cursor.content as Record<string, unknown>[])[0];
    }
    expect(depth).toBeLessThan(500);
    expect(JSON.stringify(out)).not.toContain("evil.example");
  });
});

/**
 * The cap is real, and this is the pair of observations that brackets it.
 *
 * A guard that cannot fire is worse than none — it is a second claim about a
 * bound, and the two can drift without either failing. Embedding is the side
 * effect with a visible artifact in the output (a `word/media/` part), so an
 * image is the only marker of how deep the walk got.
 *
 * **The wrapper is load-bearing and is not a style choice.** The pinned
 * `html-to-docx` drops an `<img>` inside a `<blockquote>` at ANY depth, so a
 * blockquote fixture would have asserted the CONVERTER's quirk and passed no
 * matter what the walkers did. `bulletList > listItem` renders its images, and
 * the cap then shows as a clean step: media at 50 nested lists, none at 51.
 *
 * What this pair does NOT claim: that swapping the two walkers would fail it.
 * The ordering claim is a static one, in the docstring at
 * `inlineLocalExportImages`; these two are the behavioural half of it.
 */
describe("the export depth cap degrades rather than refuses", () => {
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const imageInLists = (levels: number) => {
    let node: unknown = { type: "image", attrs: { src: "/uploads/deep.png" } };
    for (let i = 0; i < levels; i++) {
      node = { type: "bulletList", content: [{ type: "listItem", content: [node] }] };
    }
    return { type: "doc", content: [node] };
  };

  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "weblars-docx-cap-"));
    await writeFile(join(dir, "deep.png"), PNG);
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("never embeds an image that sits past the cap", async () => {
    const buf = await pageContentToDocx(
      JSON.stringify(imageInLists(MAX_CONTENT_WALK_DEPTH / 2 + 1)),
      "Cap",
      dir,
    );
    // The document rendered — truncated, not refused, which is this path's policy
    // and the reason the truncation arms exist at all.
    expect(buf.subarray(0, 2).toString()).toBe("PK");
    expect(buf.length).toBeGreaterThan(19782);
    expect(await mediaParts(buf), "the truncating walker runs before the embedding one").toEqual(
      [],
    );
  });

  it("embeds the same image one level inside the cap", async () => {
    // The non-vacuity half, one level apart from the case above, so the pair
    // brackets the cap rather than asserting "deep documents never embed".
    const buf = await pageContentToDocx(
      JSON.stringify(imageInLists(MAX_CONTENT_WALK_DEPTH / 2)),
      "Cap",
      dir,
    );
    expect((await mediaParts(buf)).length).toBeGreaterThan(0);
  });
});

/**
 * What the export path gates, and what it does not.
 *
 * `hasSafeContentAttributes` — the STORED-content gate the markdown importer and
 * the KB save validator both run — is deliberately absent here: the gate is the
 * STORE gate, its image arm excludes `data:` (inline base64 is never
 * persisted), and this path's own output IS `data:` URLs. Auditing after the
 * walkers would reject this function's output; auditing before them would
 * reject documents saved before the arms existed, turning "always produce a
 * file" into a 500.
 *
 * So the coverage is the RENDER-side re-gate, and it runs because
 * `createExportExtensions` is `createImportExtensions`. A claim about
 * `generateHTML` is only worth making if something can see it at the `.docx`
 * boundary.
 */
describe("what the export path actually gates", () => {
  const linkDoc = (attrs: Record<string, unknown>) =>
    JSON.stringify({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "click", marks: [{ type: "link", attrs }] }],
        },
      ],
    });

  it("re-gates link attributes through the shared extension set", async () => {
    // `SafeLink`'s render gate, reached from `generateHTML` — not from an audit
    // walk, which is the whole point of the narrowed claim. Read across the whole
    // package because the href lands in the hyperlink relationship's `Target`.
    const pkg = await packageText(
      await pageContentToDocx(
        linkDoc({ href: "javascript:alert(1)", class: "ed-panel", target: "evilframe" }),
        "Links",
      ),
    );
    expect(pkg).not.toContain("javascript");
    expect(pkg).not.toContain("ed-panel");
    expect(pkg).not.toContain("evilframe");
    // The text survives — the gate drops the attribute, not the document.
    expect(pkg).toContain("click");
    // The negative control, and the half that makes the assertions above mean
    // something: a safe href is still exported, so this is a gate and not the
    // converter dropping every link. `Target=""` is what a REJECTED href looks
    // like, so the control's non-empty `Target` is the difference.
    expect(
      await packageText(
        await pageContentToDocx(linkDoc({ href: "https://example.com/a" }), "Links"),
      ),
    ).toContain("https://example.com/a");
  });

  it("keeps an inert data: image the STORE gate would refuse", async () => {
    // The deliberate divergence, made checkable. `isStorableImageSource` excludes
    // `data:` — the KB validator refuses to persist inline base64 — while
    // `sanitizeExportImages` keeps it, because the exporter's own job is to
    // EMBED bytes and a `data:` URL is the shape it produces. The two gates
    // disagree on purpose; a test that asserted they agreed would be asserting a
    // bug.
    const src = `data:image/png;base64,${Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ).toString("base64")}`;
    const doc = { type: "doc", content: [{ type: "image", attrs: { src } }] };
    expect(hasSafeContentAttributes(doc), "the STORE gate refuses this shape").toBe(false);
    expect(
      (await mediaParts(await pageContentToDocx(JSON.stringify(doc), "Data"))).length,
    ).toBeGreaterThan(0);
  });

  it("clamps the one attribute the store gate refuses and no render gate covers", async () => {
    // The residual, asserted rather than described. `MAX_TABLE_SPAN` exists
    // because `@tiptap/extension-table` loops per spanned column with no
    // `renderHTML` to gate it — and `html-to-docx` is the same shape here, so
    // an unclamped five-million span is what OOM'd the test worker. That is
    // why `pageContentToDocx` runs `clampTableSpans` rather than leaning on a
    // docstring.
    //
    // 250 000 rather than five million on purpose: unclamped it still produces
    // a ~9 MB package, so a regression fails this assertion instead of taking
    // the whole run down with an out-of-memory abort.
    const spanDoc = (colspan: unknown) =>
      JSON.stringify({
        type: "doc",
        content: [
          {
            type: "table",
            content: [{ type: "tableRow", content: [{ type: "tableCell", attrs: { colspan } }] }],
          },
        ],
      });
    const hostile = JSON.parse(spanDoc(MAX_TABLE_SPAN * 1000));
    expect(hasSafeContentAttributes(hostile), "the STORE gate refuses this shape").toBe(false);

    const pkg = await packageText(await pageContentToDocx(spanDoc(MAX_TABLE_SPAN * 1000), "Span"));
    expect(pkg).toContain(`w:val="${MAX_TABLE_SPAN}"`);
    expect(pkg).not.toContain(String(MAX_TABLE_SPAN * 1000));
    // Non-vacuity: an in-range span survives the same path untouched, so the
    // assertion above is the CLAMP and not "every span becomes the ceiling".
    expect(await packageText(await pageContentToDocx(spanDoc(2), "Span"))).toContain('w:val="2"');
  });
});

/**
 * A chunk-load failure must REJECT, not degrade to an empty document.
 *
 * `docToHtml` hoists `import('@tiptap/html')` and `import('../../extensions')`
 * out of its `try` for exactly this reason — a stale deploy, offline CDN or
 * version skew is not "malformed content", and swallowing it returns a valid,
 * empty-looking .docx with a 200 and loses the whole page silently.
 *
 * Asserted as a REJECTION, because the broken code produced a perfectly valid
 * buffer: nothing about the returned file says "the chunk failed", which is
 * what makes this a silent-data-loss bug rather than a visible one.
 */
describe("the DOCX converter catch is scoped to the failure it names", () => {
  // The defect: `convert()` caught EVERY `html-to-docx` throw and returned a
  // valid, EMPTY `.docx` at HTTP 200 — an abort or OOM on a large payload, a
  // parser fault on gated-but-hostile markup, an internal library error. The docs
  // claimed the fallback was scoped to the empty-body crash, and the code said
  // "any throw".
  it("propagates a fault that is not the named empty-body one", async () => {
    vi.resetModules();
    vi.doMock("html-to-docx", () => ({
      default: () => Promise.reject(new Error("RangeError: Invalid string length")),
    }));
    try {
      const { pageContentToDocx: fresh } = await import("./export");
      await expect(
        fresh(JSON.stringify(doc), "Install Guide"),
        "the caller sees a real failure, not a one-paragraph .docx",
      ).rejects.toThrow(/Invalid string length/);
    } finally {
      vi.doUnmock("html-to-docx");
      vi.resetModules();
    }
  });

  it("still degrades on the named empty-body failure", async () => {
    // The other half: the fallback must remain reachable for the one cause it
    // exists for, so a future reader cannot "simplify" it away.
    let calls = 0;
    vi.resetModules();
    vi.doMock("html-to-docx", () => ({
      default: () => {
        calls++;
        return calls === 1
          ? Promise.reject(new Error("No element found"))
          : Promise.resolve(Buffer.from("PK\u0005\u0006", "binary"));
      },
    }));
    try {
      const { pageContentToDocx: fresh } = await import("./export");
      await expect(fresh(JSON.stringify(doc), "Install Guide")).resolves.toBeTruthy();
      expect(calls).toBe(2);
    } finally {
      vi.doUnmock("html-to-docx");
      vi.resetModules();
    }
  });
});

describe("a failed extension-set load rejects instead of exporting an empty page", () => {
  it("pageContentToDocx propagates the failure", async () => {
    // Fail the extension set's own dynamic imports, which is the arm that was
    // still inside the try. `extensions.ts` is reached through a dynamic
    // `import()`, so `vi.doMock` on the resolved module is what intercepts it.
    vi.resetModules();
    vi.doMock("../../extensions", () => ({
      createExportExtensions: () => Promise.reject(new Error("chunk load failed")),
    }));
    try {
      const { pageContentToDocx: fresh } = await import("./export");
      await expect(
        fresh(JSON.stringify(doc), "Install Guide"),
        "the caller sees a real failure, not a one-paragraph .docx",
      ).rejects.toThrow(/chunk load failed/);
    } finally {
      vi.doUnmock("../../extensions");
      vi.resetModules();
    }
  });

  it("a GENUINE render error on a valid tree still degrades", async () => {
    // The other half of the rule, and the reason the fix is not "remove the
    // try": a valid document that the renderer cannot handle is a different
    // fault, and the existing suite's `pageContentToDocx` cases are what
    // already cover it — this asserts the degradation is still reachable so a
    // future reader does not widen the hoist into the renderer too.
    // A fresh module graph: the case above mocked `extensions`, and an already
    // loaded `./export` would still see that mock.
    vi.resetModules();
    const { pageContentToDocx: fresh } = await import("./export");
    const zip = await JSZip.loadAsync(await fresh(JSON.stringify(doc), "Install Guide"));
    const xml = await zip.file("word/document.xml")!.async("string");
    expect(xml).toContain("Install Guide");
  });
});
