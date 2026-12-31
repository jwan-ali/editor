import { describe, it, expect, vi, beforeEach } from "vitest";

// `stat` and `readFile` are mocked, so that the assertions are exact counts: a missing-file read is
// too cheap for a timing test. `stat` is the per-attempt work (it bounds the names tried and
// refuses a file over the ceiling), `readFile` the per-content work. The writer is stubbed.
const readFile = vi.hoisted(() => vi.fn());
const stat = vi.hoisted(() => vi.fn());
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  readFile,
  stat,
}));

const buildDocx = vi.hoisted(() => vi.fn(async () => Buffer.from("docx")));
vi.mock("./build-docx", () => ({ buildDocx }));

const { pageContentToDocx } = await import("./export");
const { MAX_DOCX_IMAGES } = await import("./convert");

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function imageDoc(count: number): string {
  return JSON.stringify({
    type: "doc",
    content: Array.from({ length: count }, (_, i) => ({
      type: "image",
      attrs: { src: `/uploads/missing-${i}.png` },
    })),
  });
}

describe("DOCX export image probe budget", () => {
  beforeEach(() => {
    readFile.mockReset();
    stat.mockReset();
    readFile.mockRejectedValue(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
    stat.mockRejectedValue(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
    buildDocx.mockClear();
  });

  it("caps DISK PROBES when every upload is missing, not just embeds", async () => {
    // The cap is on attempts, not embeds: a document whose uploads are all gone embeds nothing.
    await pageContentToDocx(imageDoc(MAX_DOCX_IMAGES * 20), "Missing", "/nonexistent");

    expect(stat).toHaveBeenCalledTimes(MAX_DOCX_IMAGES);
    // A missing file is refused by the stat, so the content read is never
    // attempted at all — the whole point of checking before reading.
    expect(readFile).not.toHaveBeenCalled();
  });

  it("caps DISK PROBES when every file exists but is not a usable image", async () => {
    // So is a file whose bytes do not match its extension.
    stat.mockResolvedValue({ size: 16 });
    readFile.mockResolvedValue(Buffer.from("not an image at all"));
    await pageContentToDocx(imageDoc(MAX_DOCX_IMAGES * 20), "NotImages", "/uploads");

    expect(stat).toHaveBeenCalledTimes(MAX_DOCX_IMAGES);
    expect(readFile).toHaveBeenCalledTimes(MAX_DOCX_IMAGES);
  });

  it("still embeds a real image, and reuses one probe for repeated references", async () => {
    stat.mockResolvedValue({ size: PNG.length });
    readFile.mockResolvedValue(PNG);
    await pageContentToDocx(
      JSON.stringify({
        type: "doc",
        content: Array.from({ length: 50 }, () => ({
          type: "image",
          attrs: { src: "/uploads/shared.png" },
        })),
      }),
      "Shared",
      "/uploads",
    );

    // The cache is what makes the budget affordable on the common path: fifty
    // references to one upload is ONE read. So the probe counter cannot be
    // "number of image nodes" either.
    expect(stat).toHaveBeenCalledTimes(1);
    expect(readFile).toHaveBeenCalledTimes(1);
  });

  it("refuses an over-ceiling file WITHOUT reading it", async () => {
    // The size is checked before `readFile`, which buffers the whole file.
    stat.mockResolvedValue({ size: 4 * 1024 * 1024 * 1024 });
    await pageContentToDocx(
      JSON.stringify({
        type: "doc",
        content: [{ type: "image", attrs: { src: "/uploads/huge.png" } }],
      }),
      "Huge",
      "/uploads",
    );
    expect(stat).toHaveBeenCalledTimes(1);
    expect(readFile, "an over-ceiling file is refused by its stat").not.toHaveBeenCalled();
  });

  it("bounds the image CACHE in bytes, not only in entries", async () => {
    // `budget.bytes` counts embedded images only, so the cache has a byte budget of its own. Each
    // name here is a distinct file at the per-image ceiling.
    const chunk = PNG.length + 1024 * 1024; // ~1 MB
    // `stat().size` and `readFile().length` describe one file, so the fixture keeps them equal (§16
    // of the audit lessons).
    const big = Buffer.concat([PNG, Buffer.alloc(chunk - PNG.length)]);
    stat.mockResolvedValue({ size: big.length });
    readFile.mockResolvedValue(big);
    const many = Math.ceil((50 * 1024 * 1024) / chunk) + 10;
    await pageContentToDocx(
      JSON.stringify({
        type: "doc",
        content: Array.from({ length: many }, (_, i) => ({
          type: "image",
          attrs: { src: `/uploads/img-${i}.png` },
        })),
      }),
      "Many",
      "/uploads",
    );
    // Every name was probed (the probe budget is far from exhausted)…
    expect(stat).toHaveBeenCalledTimes(many);
    // Past the cache's ceiling the export stops reading.
    expect(readFile.mock.calls.length).toBeLessThan(many);
    expect(readFile.mock.calls.length).toBeGreaterThan(0);
  });

  it("does not probe at all for a remote image, which never embeds", async () => {
    await pageContentToDocx(
      JSON.stringify({
        type: "doc",
        content: Array.from({ length: 500 }, () => ({
          type: "image",
          attrs: { src: "https://example.test/x.png" },
        })),
      }),
      "Remote",
      "/uploads",
    );
    expect(stat).not.toHaveBeenCalled();
    expect(readFile).not.toHaveBeenCalled();
  });
});
