import { describe, it, expect } from "vitest";
import { MAX_FILENAME_BYTES, docxContentDisposition, safeFilenameBase } from "./filename";

/** UTF-8 byte length, the unit of `MAX_FILENAME_BYTES`. */
const ENCODER = new TextEncoder();
const byteLength = (value: string): number => ENCODER.encode(value).length;

/**
 * How many `width`-byte code points fit in the byte budget.
 *
 * Derived from the constant rather than enumerated, so it moves with it.
 */
const fits = (width: number): number => Math.floor(MAX_FILENAME_BYTES / width);

describe("safeFilenameBase", () => {
  it("replaces path-hostile characters with dashes", () => {
    expect(safeFilenameBase('a/b\\c:d*e?f"g<h>i|j')).toBe("a-b-c-d-e-f-g-h-i-j");
  });

  it("collapses whitespace runs and trims", () => {
    expect(safeFilenameBase("  Hello   World  ")).toBe("Hello-World");
  });

  it("falls back to untitled for an empty title", () => {
    expect(safeFilenameBase("")).toBe("untitled");
    expect(safeFilenameBase("   ")).toBe("untitled");
  });

  it("keeps ordinary titles intact", () => {
    expect(safeFilenameBase("Install Guide (v2)")).toBe("Install-Guide-(v2)");
  });

  it("caps the stem length without leaving a trailing dash", () => {
    const out = safeFilenameBase("A very ".repeat(80)); // 560 chars, well past the cap
    // Asserted in bytes. On ASCII a byte and a character cap agree; only the multi-byte cases below
    // tell them apart.
    expect(byteLength(out), "the cap is a BYTE budget").toBeLessThanOrEqual(MAX_FILENAME_BYTES);
    expect(out.length, "the character count follows from the byte count").toBeLessThanOrEqual(
      MAX_FILENAME_BYTES,
    );
    expect(out.endsWith("-")).toBe(false);
    expect(out.startsWith("A-very")).toBe(true);
  });

  it("never splits a surrogate pair when capping", () => {
    const out = safeFilenameBase("📝".repeat(80));
    // 4 bytes per emoji, so the budget takes 25.
    expect(byteLength(out), "the cap is a BYTE budget").toBe(fits(4) * 4);
    expect([...out].length).toBe(fits(4));
    // A split surrogate pair would make the string shorter than twice its code points.
    expect(out.length).toBe(fits(4) * 2);
    // `encodeURIComponent` throws on a lone surrogate; a well-formed string
    // round-trips.
    expect(() => encodeURIComponent(out)).not.toThrow();
    expect(out).not.toMatch(/�/);
  });

  it("caps by UTF-8 bytes, not chars (CJK/emoji hit the budget sooner)", () => {
    // THE MUTATION: a cap of 100 characters. Both inputs are under 100 characters and far over 100
    // bytes.
    const cjk = safeFilenameBase("汉".repeat(80)); // 3 bytes each
    const emoji = safeFilenameBase("📝".repeat(80)); // 4 bytes each

    for (const [label, out, width] of [
      ["cjk", cjk, 3],
      ["emoji", emoji, 4],
    ] as const) {
      expect(byteLength(out), `${label} fits the byte budget`).toBeLessThanOrEqual(
        MAX_FILENAME_BYTES,
      );
      // The budget was SPENT: the cap is what stopped it, not something
      // else (a shorter stem would satisfy the bound above while proving
      // nothing about the cap).
      expect(byteLength(out), `${label} reached the cap`).toBe(fits(width) * width);
      // …and the CHARACTER count is far below the cap, which is what a
      // character cap would have produced.
      expect([...out].length, `${label} character count`).toBe(fits(width));
      expect([...out].length, `${label} character count is under the cap`).toBeLessThan(
        MAX_FILENAME_BYTES,
      );
    }
  });

  it("strips leading dots and trailing dots/spaces", () => {
    expect(safeFilenameBase("...secret")).toBe("secret");
    expect(safeFilenameBase("notes...")).toBe("notes");
    expect(safeFilenameBase("...")).toBe("untitled");
  });

  it("prefixes Windows-reserved basenames", () => {
    expect(safeFilenameBase("con")).toBe("_con");
    expect(safeFilenameBase("NUL")).toBe("_NUL");
    expect(safeFilenameBase("com1")).toBe("_com1");
    expect(safeFilenameBase("aux.txt")).toBe("_aux.txt");
    expect(safeFilenameBase("console")).toBe("console");
  });

  it("replaces C0 controls and DEL (header-injection / FS hazard)", () => {
    expect(safeFilenameBase("a\nb")).toBe("a-b");
    expect(safeFilenameBase("a\rb")).toBe("a-b");
    expect(safeFilenameBase("\x00evil")).toBe("evil");
    expect(safeFilenameBase("a\x7fb")).toBe("a-b");
  });
});

describe("docxContentDisposition", () => {
  it("uses an ASCII fallback and UTF-8 filename for non-ASCII titles", () => {
    const value = docxContentDisposition("汉 📝");
    expect(value).toContain('filename="_-_.docx"');
    expect(value).toContain("filename*=UTF-8''");
    expect(() => new Headers({ "Content-Disposition": value })).not.toThrow();
  });

  it("keeps an ordinary filename in both forms", () => {
    expect(docxContentDisposition("Install Guide")).toBe(
      "attachment; filename=\"Install-Guide.docx\"; filename*=UTF-8''Install-Guide.docx",
    );
  });

  it("does not double an extension this module itself produces", () => {
    // Both download paths give one title the same basename.
    expect(docxContentDisposition("Report.docx")).toContain('filename="Report.docx"');
    expect(docxContentDisposition("Report.docx")).not.toContain("docx.docx");
    // Repeated, and any case, and after trailing whitespace.
    expect(docxContentDisposition("Report.docx.docx")).toContain('filename="Report.docx"');
    expect(docxContentDisposition("Report.DOCX ")).toContain('filename="Report.docx"');
  });

  it("leaves extensions this module does NOT produce alone", () => {
    // Only this module's own extensions: `.txt` can be part of a title.
    expect(docxContentDisposition("notes.txt")).toContain('filename="notes.txt.docx"');
    expect(docxContentDisposition("report.pdf")).toContain('filename="report.pdf.docx"');
  });
});
