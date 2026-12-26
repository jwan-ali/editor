import { describe, it, expect } from "vitest";
import JSZip from "jszip";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  MAX_DOCX_BYTES,
  MAX_DOCX_CONTENT_BYTES,
  MAX_DOCX_ENTRIES,
  MAX_DOCX_HTML_BYTES,
  MAX_DOCX_IMAGE_BYTES,
  MAX_DOCX_IMAGES,
  MAX_DOCX_UNCOMPRESSED_BYTES,
  WORD_TITLE_MAX,
  assertDocxArchiveSize,
  assertDocxEntryCountFromTrailer,
  docxToPageContent,
  sumDocxUncompressedBytes,
  truncateWordTitle,
  type DocxConversionHelpers,
  type DocxConversionResult,
} from "./convert";
import { pageContentToDocx } from "./export";
import { MAX_CONTENT_WALK_DEPTH } from "../../safe-content";
import { MAX_DOCX_EXPORT_BYTES } from "./export";
import { sniffImage } from "./image-type";
import { htmlToMarkdown } from "./html-to-markdown";
import { decodeEntities } from "./html-entities";
import { readSource } from "../../testing/read-source";

// The module's own steps, spelled out for the tests that replace one of them.
const WORD_HELPERS: DocxConversionHelpers = { sniffImage, htmlToMarkdown, decodeEntities };

// The Word import converts through the same markdown pipeline as WordPress,
// whose converter and headless tiptap parser have their own suites. These
// tests pin the docx-specific decisions: mammoth reads the fixture, the title
// falls back to the first heading, and embedded images are written to the
// uploads dir with a /uploads/… src rewrite.

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

function documentRels(count: number): string {
  const rels = Array.from({ length: count }, (_m, i) => {
    const id = i + 1;
    return `<Relationship Id="rIdImg${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${id}.png"/>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`;
}

function drawingXml(relId: string): string {
  return `<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0"><wp:extent cx="100" cy="100"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="${relId}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></pic:blipFill><pic:spPr><a:xfrm/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
}

/** 1x1 transparent PNG (67 bytes). */
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function buildDocx(documentXml: string, mediaCount = 0): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", CONTENT_TYPES);
  zip.file("_rels/.rels", ROOT_RELS);
  zip.file("word/document.xml", documentXml);
  if (mediaCount > 0) {
    zip.file("word/_rels/document.xml.rels", documentRels(mediaCount));
    for (let i = 1; i <= mediaCount; i++) {
      zip.file(`word/media/image${i}.png`, PNG_BYTES);
    }
  }
  return zip.generateAsync({ type: "nodebuffer" });
}

function documentXml(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
}

function heading1(text: string): string {
  return `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
}

function paragraph(text: string): string {
  return `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
}

describe("docxToPageContent", () => {
  it("truncates titles without splitting a surrogate pair", () => {
    const title = "😀".repeat(WORD_TITLE_MAX + 10);
    const truncated = truncateWordTitle(title);
    expect(Array.from(truncated)).toHaveLength(WORD_TITLE_MAX);
    expect(truncated.endsWith("\ud83d")).toBe(false);
  });

  it("converts a heading + paragraph and derives the title from the first heading", async () => {
    const buf = await buildDocx(documentXml(heading1("Install Guide") + paragraph("Body text.")));
    const result = await docxToPageContent(buf, WORD_HELPERS);

    expect(result.title).toBe("Install Guide");
    expect(result.imagesSaved).toBe(0);

    const doc = JSON.parse(result.content) as {
      content: Array<{
        type: string;
        attrs?: { level?: number };
        content?: Array<{ text?: string }>;
      }>;
    };
    expect(doc.content).toHaveLength(2);
    expect(doc.content[0]!.type).toBe("heading");
    expect(doc.content[0]!.attrs?.level).toBe(1);
    expect(doc.content[0]!.content?.[0]!.text).toBe("Install Guide");
    expect(doc.content[1]!.type).toBe("paragraph");
    expect(doc.content[1]!.content?.[0]!.text).toBe("Body text.");
  });

  it("returns a null title when the document has no headings", async () => {
    const buf = await buildDocx(documentXml(paragraph("Just prose.")));
    const result = await docxToPageContent(buf, WORD_HELPERS);

    expect(result.title).toBeNull();
    expect(result.content).not.toBe("");
  });

  it("converts without helpers", async () => {
    const buf = await buildDocx(documentXml(heading1("A &amp; B") + paragraph("Body text.")));
    const result = await docxToPageContent(buf);

    expect(result).toEqual(await docxToPageContent(buf, WORD_HELPERS));
    expect(result.title).toBe("A & B");
    expect(result.content).toContain("Body text.");
  });

  it("keeps text that looks like a WordPress shortcode or an HTML comment", async () => {
    const lines = ["Use [gallery] here", "[caption]kept[/caption]", "a &lt;!-- b --&gt; c"];
    const buf = await buildDocx(documentXml(lines.map(paragraph).join("")));
    const { content } = await docxToPageContent(buf);

    const doc = JSON.parse(content) as { content: { content: { text: string }[] }[] };
    expect(doc.content.map((node) => node.content.map((child) => child.text).join(""))).toEqual([
      "Use [gallery] here",
      "[caption]kept[/caption]",
      "a <!-- b --> c",
    ]);
  });

  const run = (text: string, properties = "") => {
    const xml = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    return `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${xml}</w:t></w:r>`;
  };
  type Inline = {
    type: string;
    text?: string;
    marks?: { type: string; attrs?: { href: string } }[];
  };

  /** Each paragraph of `bodies`, imported: its text, the marked parts and the link addresses. */
  async function paragraphs(...bodies: string[]) {
    const body = bodies.map((runs) => `<w:p>${runs}</w:p>`).join("");
    const { content } = await docxToPageContent(await buildDocx(documentXml(body)));
    const doc = JSON.parse(content) as { content: { type: string; content: Inline[] }[] };
    expect(doc.content.map((node) => node.type)).toEqual(bodies.map(() => "paragraph"));
    return doc.content.map(({ content: inline }) => ({
      text: inline.map((node) => node.text).join(""),
      marked: inline.flatMap(({ text, marks }) =>
        (marks ?? []).map((mark) => `${mark.type}:${mark.attrs?.href ?? text}`),
      ),
    }));
  }

  it.each([
    ["<w:strike/>", "strike"],
    ["<w:b/>", "bold"],
    ["<w:i/>", "italic"],
  ])("keeps %s between a letter and punctuation", async (properties, mark) => {
    const [result] = await paragraphs(run("a") + run("(b)", properties) + run("c"));

    expect(result).toEqual({ text: "a(b)c", marked: [`${mark}:(b)`] });
  });

  it("keeps formatting that is combined", async () => {
    const [result] = await paragraphs(run("all", "<w:b/><w:i/><w:strike/>"));

    expect(result!.text).toBe("all");
    expect(result!.marked.sort()).toEqual(["bold:all", "italic:all", "strike:all"]);
  });

  it("keeps typed text that looks like Markdown, HTML or a character reference", async () => {
    const typed = [
      "~~q~~ and ~one~",
      "~~~",
      "&amp; &lt;b&gt; &copy; &#65; A & B",
      "<strong>x</strong> <em>y</em> a<br>b <del>d</del>",
      "</strong> List<String> 1 < 2",
      "++b++ ==d== C++ x==y",
      "===",
      "> not a quote",
      "\~~~ \++ \<b> \&amp; \>",
    ];
    const result = await paragraphs(
      ...typed.map((text) => run(text)),
      run("</strong> in bold", "<w:b/>"),
    );

    expect(result).toEqual([
      ...typed.map((text) => ({ text, marked: [] })),
      { text: "</strong> in bold", marked: ["bold:</strong> in bold"] },
    ]);
  });

  it("links a typed address as it is written", async () => {
    const cases = [
      ["https://x.test/~joe/a_b_c?q==1&c=++", "https://x.test/~joe/a_b_c?q==1&c=++"],
      ["www.x.test/a_b", "http://www.x.test/a_b"],
      ["a_b@x.test", "mailto:a_b@x.test"],
    ];
    const result = await paragraphs(...cases.map(([text]) => run(`<${text}>`)));

    expect(result).toEqual(
      cases.map(([text, href]) => ({ text: `<${text}>`, marked: [`link:${href}`] })),
    );
  });

  it.each(["GIF87a", "GIF89a"])("keeps a %s image", async (version) => {
    const gif = Buffer.concat([
      Buffer.from(version),
      Buffer.from("AQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=", "base64"),
    ]);
    const zip = await JSZip.loadAsync(await buildDocx(documentXml(drawingXml("rIdImg1")), 1));
    zip.file("word/media/image1.png", gif);
    zip.file(
      "[Content_Types].xml",
      CONTENT_TYPES.replace('ContentType="image/png"', 'ContentType="image/gif"'),
    );
    const dir = await mkdtemp(join(tmpdir(), "weblars-docx-gif-"));
    try {
      const buf = await zip.generateAsync({ type: "nodebuffer" });
      const result = await docxToPageContent(buf, {}, dir);

      expect(result.imagesSaved).toBe(1);
      const [name] = await readdir(dir);
      expect(name).toMatch(/^docx-[\da-f]{16}\.gif$/);
      expect(await readFile(join(dir, name!))).toEqual(gif);
      expect(result.content).toContain(`/uploads/${name}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects archives with too many entries before conversion", async () => {
    const zip = new JSZip();
    for (let i = 0; i <= MAX_DOCX_ENTRIES; i++) zip.file(`extra-${i}.txt`, "x");
    const buf = await zip.generateAsync({ type: "nodebuffer", compression: "STORE" });
    await expect(docxToPageContent(buf, WORD_HELPERS)).rejects.toThrow("too many entries");
  });

  it("caps the number of images extracted from one document", async () => {
    const dir = await mkdtemp(join(tmpdir(), "weblars-docx-images-"));
    try {
      const body = Array.from(
        { length: MAX_DOCX_IMAGES + 1 },
        (_value, index) => `<w:p>${drawingXml(`rIdImg${index + 1}`)}</w:p>`,
      ).join("");
      const buf = await buildDocx(documentXml(body), MAX_DOCX_IMAGES + 1);
      const result = await docxToPageContent(buf, WORD_HELPERS, dir);
      expect(result.imagesSaved).toBe(MAX_DOCX_IMAGES);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects oversized converted Markdown before parsing it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "weblars-docx-limit-"));
    try {
      const buf = await buildDocx(documentXml(paragraph("Body text.")));
      await expect(
        docxToPageContent(
          buf,
          { ...WORD_HELPERS, htmlToMarkdown: () => "x".repeat(MAX_DOCX_CONTENT_BYTES + 1) },
          dir,
        ),
      ).rejects.toThrow("too large");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("extracts embedded images into the uploads dir and rewrites their src", async () => {
    const dir = await mkdtemp(join(tmpdir(), "weblars-docx-"));
    try {
      const buf = await buildDocx(
        documentXml(heading1("With Image") + paragraph("See below.") + drawingXml("rIdImg1")),
        1,
      );
      const result = await docxToPageContent(buf, WORD_HELPERS, dir);

      expect(result.imagesSaved).toBe(1);

      const files = await readdir(dir);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/^docx-[\da-f]{16}\.png$/);
      expect(await readFile(join(dir, files[0]!))).toEqual(PNG_BYTES);

      const doc = JSON.parse(result.content) as {
        content: Array<{
          type: string;
          attrs?: { src?: string };
          content?: Array<{ text?: string }>;
        }>;
      };
      const img = doc.content.find((n) => n.type === "image");
      expect(img?.attrs?.src).toBe(`/uploads/${files[0]}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when ZIP size metadata is missing", () => {
    expect(sumDocxUncompressedBytes([{ _data: { uncompressedSize: 4 } }])).toBe(4);
    expect(() => sumDocxUncompressedBytes([{}])).toThrow("invalid ZIP size metadata");
    expect(
      sumDocxUncompressedBytes([{ _data: { uncompressedSize: MAX_DOCX_UNCOMPRESSED_BYTES + 1 } }]),
    ).toBe(MAX_DOCX_UNCOMPRESSED_BYTES + 1);
  });

  it("copies an image read only when it is NOT already a Buffer", () => {
    // `Buffer.from(buffer)` on a `Buffer` is a full SECOND allocation over the
    // whole media part, not a view — so the unconditional spelling doubled the
    // peak for exactly the oversized part the ceiling bounds against.
    //
    // A source assertion because the doubling is not observable from outside —
    // the bytes handed to `writeFile` are identical either way. What has to be
    // pinned here is that the copy survives only on the non-Buffer arm, so a
    // future "tidy this up into a plain `Buffer.from`" cannot land silently.
    const src = readSource(resolve(import.meta.dirname, "convert.ts"));
    const copy = src
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.includes("Buffer.isBuffer("));
    expect(copy, "the read is guarded rather than re-wrapped").toHaveLength(1);
    expect(copy[0]).toMatch(/Buffer\.isBuffer\(\w+\) \? \w+ : Buffer\.from\(\w+\)/);
  });

  it("still writes the image bytes it read, so the guard is not a size filter", async () => {
    // The non-vacuity half of the assertion above, on the real path: an image
    // that passes both ceilings reaches disk unchanged, which is what
    // `Buffer.isBuffer` first is protecting. `sniffImage` reads magic bytes off
    // the very buffer the file is written from, so a mis-sized or partial copy
    // would fail here rather than silently writing a broken file.
    const dir = await mkdtemp(join(tmpdir(), "weblars-docx-ident-"));
    try {
      const buf = await buildDocx(documentXml(drawingXml("rIdImg1")), 1);
      const result = await docxToPageContent(buf, WORD_HELPERS, dir);
      expect(result.imagesSaved).toBe(1);
      const [name] = await readdir(dir);
      expect(await readFile(join(dir, name!))).toEqual(PNG_BYTES);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("counts streamed bytes instead of trusting understated ZIP metadata", async () => {
    const listeners = new Map<string, (value?: unknown) => void>();
    const stream: {
      on: (event: string, callback: (value?: unknown) => void) => typeof stream;
      resume: () => typeof stream;
      pause: () => typeof stream;
    } = {
      on(event, callback) {
        listeners.set(event, callback);
        return stream;
      },
      resume() {
        listeners.get("data")?.(new Uint8Array([1, 2, 3, 4, 5]));
        listeners.get("end")?.();
        return stream;
      },
      pause: () => stream,
    };
    const entry = { _data: { uncompressedSize: 1 }, internalStream: () => stream };
    await expect(assertDocxArchiveSize([entry], 4)).rejects.toThrow(
      "expands beyond the allowed size",
    );
  });

  it("removes extracted images when conversion fails after mammoth writes them", async () => {
    const dir = await mkdtemp(join(tmpdir(), "weblars-docx-cleanup-"));
    try {
      const buf = await buildDocx(documentXml(heading1("Cleanup") + drawingXml("rIdImg1")), 1);
      await expect(
        docxToPageContent(
          buf,
          {
            ...WORD_HELPERS,
            htmlToMarkdown: () => {
              throw new Error("conversion failed");
            },
          },
          dir,
        ),
      ).rejects.toThrow("conversion failed");
      expect(await readdir(dir)).toHaveLength(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("removes extracted images when the TITLE extraction fails after they were written", async () => {
    // The defect this fences: `extractTitle` sat OUTSIDE the guarded block and
    // calls the HOST-INJECTED `helpers.decodeEntities`. A throw there rejected
    // `docxToPageContent` after `writtenFiles` were written and before the
    // caller received them — so `cleanupWritten`'s list was unreachable and
    // every image from the run was stranded in `uploads/`.
    const dir = await mkdtemp(join(tmpdir(), "weblars-docx-title-cleanup-"));
    try {
      const buf = await buildDocx(documentXml(heading1("Cleanup") + drawingXml("rIdImg1")), 1);
      await expect(
        docxToPageContent(
          buf,
          {
            ...WORD_HELPERS,
            decodeEntities: () => {
              throw new Error("host decoder blew up");
            },
          },
          dir,
        ),
      ).rejects.toThrow("host decoder blew up");
      expect(await readdir(dir)).toHaveLength(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects a buffer that is not a docx", async () => {
    await expect(
      docxToPageContent(Buffer.from("not a zip at all"), WORD_HELPERS),
    ).rejects.toThrow();
  });

  it("yields empty content for an empty body", async () => {
    const buf = await buildDocx(documentXml(""));
    const result = await docxToPageContent(buf, WORD_HELPERS);

    expect(result.title).toBeNull();
    expect(result.content).toBe("");
  });

  describe("byte caps", () => {
    // These are the documented contract, and a silent edit to one would let
    // an import or an export quietly grow without anybody noticing. They are
    // exported *so tests pin them* — this is that test.
    it("pins the import-side caps", () => {
      expect(MAX_DOCX_BYTES).toBe(50 * 1024 * 1024);
      expect(MAX_DOCX_IMAGE_BYTES).toBe(50 * 1024 * 1024);
      expect(MAX_DOCX_CONTENT_BYTES).toBe(10 * 1024 * 1024);
      // The rendered-HTML budget must stay under the output budget, or a
      // large document could pass the HTML check and blow the writer.
      expect(MAX_DOCX_HTML_BYTES).toBe(20 * 1024 * 1024);
      expect(MAX_DOCX_HTML_BYTES).toBeLessThan(MAX_DOCX_EXPORT_BYTES);
      // The preflight uncompressed ceiling bounds the zip bomb the HTML cap
      // never sees.
      expect(MAX_DOCX_UNCOMPRESSED_BYTES).toBe(200 * 1024 * 1024);
      expect(MAX_DOCX_UNCOMPRESSED_BYTES).toBeGreaterThan(MAX_DOCX_BYTES);
    });

    it("takes BOTH archive ceilings as parameters", async () => {
      // `assertDocxArchiveSize` takes BOTH ceilings as parameters, so the
      // entry cap has one home: a cap that lives in one function and is
      // quoted in another is the "one value, two spellings" shape the
      // exported-constant decision exists to prevent.
      const streamEntry = (uncompressedSize: number) => {
        const listeners = new Map<string, (chunk?: Uint8Array) => void>();
        const stream = {
          on(event: string, callback: (chunk?: Uint8Array) => void) {
            listeners.set(event, callback);
            return stream;
          },
          resume() {
            listeners.get("data")?.(new Uint8Array([1, 2, 3, 4, 5]));
            listeners.get("end")?.();
            return stream;
          },
          pause: () => stream,
        };
        return { _data: { uncompressedSize }, internalStream: () => stream };
      };
      const many = [streamEntry(1), streamEntry(1), streamEntry(1)];
      // Under the ceiling: resolves.
      await expect(assertDocxArchiveSize(many, 1024, 10)).resolves.toBeGreaterThan(0);
      // One over: rejects. Only reachable because the cap is a parameter.
      await expect(assertDocxArchiveSize(many, 1024, 2)).rejects.toThrow("too many entries");
    });
  });
});

const bodyOf = async (buf: Buffer) =>
  (await JSZip.loadAsync(buf)).file("word/document.xml")!.async("string");

describe("DOCX export past-cap degradation", () => {
  // `isContentNode` is a SHAPE check and must NOT answer `false` past the cap,
  // which `safeParseContent` turned into `emptyDoc()` — so the truncation arms
  // could never run for the one case they exist for, and a document nested past
  // the cap exported as a valid, 200-OK, completely EMPTY `.docx`. Measured at
  // the cliff: 19899 bytes with the body token at depth 98, 19782 at depth 99.
  const nest = (depth: number, inner: unknown) => {
    let n = inner;
    for (let i = 0; i < depth; i++) n = { type: "blockquote", content: [n] };
    return { type: "doc", content: [n] };
  };
  const TOKEN = "DEEP-BODY-TOKEN";

  it("truncates rather than vanishing — the policy both docstrings describe", async () => {
    const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
    const deep = nest(MAX_CONTENT_WALK_DEPTH + 20, paragraph(TOKEN));
    const content = JSON.stringify({
      type: "doc",
      content: [paragraph("SHALLOW-SIBLING"), ...deep.content],
    });
    const xml = await bodyOf(await pageContentToDocx(content, "T"));
    // What sits inside the cap survives…
    expect(xml).toContain("SHALLOW-SIBLING");
    // …and the body past it is gone, which is the truncation.
    expect(xml).not.toContain(TOKEN);
  });

  it("still exports a shallow document in full", async () => {
    const content = JSON.stringify({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: TOKEN }] }],
    });
    expect(await bodyOf(await pageContentToDocx(content, "T"))).toContain(TOKEN);
  });

  it("REJECTS an unknown node rather than degrading to an empty document", async () => {
    await expect(
      pageContentToDocx(
        JSON.stringify({ type: "doc", content: [{ type: "totallyUnknownNode" }] }),
        "T",
      ),
    ).rejects.toThrow();
  });

  it("an EMPTY page still exports, so the fence above cannot be satisfied by refusing everything", async () => {
    // The accept direction (audit lesson §3): an empty KB page is not a failure.
    const buf = await pageContentToDocx(JSON.stringify({ type: "doc" }), "T");
    expect(buf.length).toBeGreaterThan(0);
  });

  it("still rejects a tree that is not a document at all", async () => {
    // The shape check has to keep doing its job — the cap is the only place
    // it was relaxed, and only for DEPTH, never for shape.
    for (const bad of [{}, { type: "doc", content: "nope" }, { type: "doc", attrs: 5 }]) {
      await expect(pageContentToDocx(JSON.stringify(bad), "T")).rejects.toThrow(
        /not a valid document/,
      );
    }
  });
});

/**
 * The trailer pre-check, which is the only guard that runs BEFORE anything parses.
 *
 * `assertDocxArchiveSize` enforces the same cap and is the more thorough guard
 * (it re-counts through `internalStream`, so a lying header cannot slip past) —
 * but it runs on `Object.values(archive.files)`, which means `JSZip.loadAsync`
 * has already walked the central directory and allocated a `ZipEntry` per record.
 * A STORE-only archive needs 46 bytes plus a one-character name per entry, so
 * ~1.15 M of them fit inside the 50 MB compressed cap.
 *
 * These are built by hand rather than with jszip, because jszip is the thing
 * being kept off the path: an archive jszip would refuse to write is exactly the
 * one worth asserting against.
 */
describe("assertDocxEntryCountFromTrailer", () => {
  const EOCD_SIGNATURE = 0x06054b50;
  const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
  const ZIP64_EOCD_SIGNATURE = 0x06064b50;

  /** A minimal trailer declaring `count` entries, no zip64. */
  function trailer(count: number): Buffer {
    const b = Buffer.alloc(22);
    b.writeUInt32LE(EOCD_SIGNATURE, 0);
    b.writeUInt16LE(count, 10);
    return b;
  }

  /**
   * Trailer whose 16-bit field is saturated, backed by a real zip64 EOCD64.
   *
   * Laid out in FILE order, which is what the reader assumes: the zip64 EOCD64
   * record, then its locator, then the EOCD. The EOCD here sits at the very end
   * because this fixture declares no archive comment; with a comment the reader
   * still finds it, one `findEocdOffset` scan earlier — see the comment fixture
   * below.
   */
  function zip64Trailer(wideCount: bigint, locatorTarget = 0): Buffer {
    const ZIP64_EOCD_SIZE = 56;
    const LOCATOR_SIZE = 20;
    const EOCD_SIZE = 22;
    const b = Buffer.alloc(ZIP64_EOCD_SIZE + LOCATOR_SIZE + EOCD_SIZE);
    const zip64 = 0;
    const locator = ZIP64_EOCD_SIZE;
    const eocd = ZIP64_EOCD_SIZE + LOCATOR_SIZE;
    b.writeUInt32LE(ZIP64_EOCD_SIGNATURE, zip64);
    b.writeBigUInt64LE(wideCount, zip64 + 32);
    b.writeUInt32LE(ZIP64_LOCATOR_SIGNATURE, locator);
    b.writeBigUInt64LE(BigInt(locatorTarget), locator + 8);
    b.writeUInt32LE(EOCD_SIGNATURE, eocd);
    b.writeUInt16LE(0xffff, eocd + 10);
    return b;
  }

  /** `trailer(count)` followed by an APPNOTE 4.3.16 archive COMMENT of
   * `comment.length` bytes. Every field that makes a record real is preserved:
   * the comment length is written into the record's own last two bytes, which is
   * exactly the relation `findEocdOffset` verifies. */
  function trailerWithComment(count: number, comment: string): Buffer {
    const b = Buffer.concat([trailer(count), Buffer.from(comment, "utf8")]);
    b.writeUInt16LE(Buffer.byteLength(comment, "utf8"), 20);
    return b;
  }

  it("finds the EOCD behind an archive COMMENT", () => {
    // APPNOTE 4.3.16 permits up to 65535 bytes of comment AFTER the EOCD, so a
    // valid .docx that carries one does not have its EOCD in the last 22 bytes.
    // Reading `length - 22` there hit comment bytes, the signature check failed,
    // and the guard blamed the user's document for the offset assumption.
    expect(() =>
      assertDocxEntryCountFromTrailer(trailerWithComment(9_999, "made by Word"), 10_000),
    ).not.toThrow();
    expect(() =>
      assertDocxEntryCountFromTrailer(trailerWithComment(10_001, "made by Word"), 10_000),
    ).toThrow(/too many entries/);
    // The extreme the spec allows, and a multi-byte comment so the length field
    // is exercised as BYTES rather than characters.
    expect(() =>
      assertDocxEntryCountFromTrailer(trailerWithComment(1, "é".repeat(32_767)), 10_000),
    ).not.toThrow();
    // A record beyond the window the spec allows is not something the scan can
    // reach, and its 16-bit length field cannot account for the bytes after it —
    // so it stays rejected rather than being read as a trailer the guard cannot
    // vouch for. Built directly: the helper cannot express it, because writing a
    // 70000-byte comment length into a 16-bit field is itself the error.
    const unreachable = Buffer.concat([trailer(1), Buffer.alloc(70_000, 0x78)]);
    expect(() => assertDocxEntryCountFromTrailer(unreachable, 10_000)).toThrow(
      /not a readable ZIP/,
    );
  });

  it("does not mistake an EOCD SIGNATURE inside comment bytes for the record", () => {
    // `PK\x05\x06` occurs in compressed entry data and in arbitrary comments all
    // the time. A signature-only scan, first match wins, would read a forged
    // record; a last-match-wins scan would too. The comment-length equality is
    // what disambiguates: only the real record's length field accounts for the
    // rest of the buffer exactly.
    const decoy = Buffer.from([0x50, 0x4b, 0x05, 0x06, 0x00, 0x00]);
    const comment = `${decoy.toString("latin1")}decoy`;
    expect(() =>
      assertDocxEntryCountFromTrailer(trailerWithComment(9_999, comment), 10_000),
    ).not.toThrow();
    // A decoy that also over-counts must not be reachable, and the real count
    // must still decide.
    const overCounting = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x05, 0x06]),
      Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
      Buffer.from([0x9f, 0x27]), // 10 000 + 1, little-endian
    ]);
    expect(() =>
      assertDocxEntryCountFromTrailer(
        trailerWithComment(9_999, overCounting.toString("latin1")),
        10_000,
      ),
    ).not.toThrow();
  });

  it("accepts a count under the cap and rejects one over it", () => {
    expect(() => assertDocxEntryCountFromTrailer(trailer(9_999), 10_000)).not.toThrow();
    expect(() => assertDocxEntryCountFromTrailer(trailer(10_001), 10_000)).toThrow(
      /too many entries/,
    );
  });

  it("reads the zip64 record when the 16-bit field is saturated", () => {
    // The trap: reading `0xffff` as a count would accept an archive of 65 535
    // entries. Under the shipped cap that passes anyway, so the fence has to use
    // a cap low enough for the two readings to disagree.
    expect(() => assertDocxEntryCountFromTrailer(zip64Trailer(9_999n), 10_000)).not.toThrow();
    expect(() => assertDocxEntryCountFromTrailer(zip64Trailer(50_000n), 10_000)).toThrow(
      /too many entries/,
    );
  });

  it("rejects a saturated field with no zip64 record behind it", () => {
    // Accepting this would mean acting on a trailer we cannot read.
    const b = trailer(0xffff);
    expect(() => assertDocxEntryCountFromTrailer(b, 10_000)).toThrow(/not a readable ZIP/);
  });

  it("rejects a buffer that is not a ZIP at all", () => {
    expect(() => assertDocxEntryCountFromTrailer(Buffer.alloc(0), 10_000)).toThrow(
      /not a readable ZIP/,
    );
    expect(() => assertDocxEntryCountFromTrailer(Buffer.alloc(21), 10_000)).toThrow(
      /not a readable ZIP/,
    );
    expect(() => assertDocxEntryCountFromTrailer(Buffer.alloc(22, 0x41), 10_000)).toThrow(
      /not a readable ZIP/,
    );
  });

  it("rejects a zip64 locator pointing outside the buffer", () => {
    // A hostile trailer can claim any offset it likes; the bounds check is what
    // stops `readBigUInt64LE` from running off the end. The record it points at
    // is also given a WRONG SIGNATURE, so this pins the bounds check rather than
    // the signature check.
    expect(() => assertDocxEntryCountFromTrailer(zip64Trailer(1n, 999_999), 10_000)).toThrow(
      /not a readable ZIP/,
    );
  });

  it("rejects a locator pointing at the right place with the wrong signature", () => {
    // The other half of the same pair: in-bounds is not sufficient.
    const b = zip64Trailer(1n);
    b.writeUInt32LE(0xdeadbeef, 0);
    expect(() => assertDocxEntryCountFromTrailer(b, 10_000)).toThrow(/not a readable ZIP/);
  });

  it("runs BEFORE the parse, not after it", () => {
    // The ordering IS the fix. A guard that runs after `loadAsync` has done the
    // allocating cannot bound the allocating, however correct its arithmetic.
    const src = readSource(resolve(import.meta.dirname, "convert.ts"));
    const trailer_ = src.indexOf("assertDocxEntryCountFromTrailer(buffer);");
    const load = src.indexOf("JSZip.loadAsync(buffer)");
    expect(trailer_).toBeGreaterThan(-1);
    expect(load).toBeGreaterThan(-1);
    expect(trailer_, "the trailer check precedes the parse").toBeLessThan(load);
  });
});
