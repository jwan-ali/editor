import { describe, it, expect } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_UPLOADS_BASE,
  DEFAULT_UPLOADS_DIR,
  LOCAL_UPLOAD_PREFIX,
  uploadsPrefix,
} from "./uploads";
import { readSource } from "../../testing/read-source";

// The two Word paths that touch the uploads mount — `convert.ts` WRITES images
// there, `export.ts` READS them back for DOCX embedding — carry one literal
// pair between them, not two in two files. The drift is invisible in every
// behavioural test because it produces a VALID .docx with every image missing,
// so it needs a fence rather than a test of the output.
//
// The fence is textual because the failure is textual: a second `'/uploads'`
// or a second `resolve('static/uploads')` in either file. Both are legal
// TypeScript, both compile, both pass every other assertion here.
const HERE = __dirname;

describe("the WebLARS uploads mount has one home", () => {
  it("the exporter reads images through the shared prefix, not its own literal", () => {
    // `exportImageName` and `sanitizeExportImages` both gate on this. A src
    // the importer can produce must be one the exporter can read back.
    expect(LOCAL_UPLOAD_PREFIX).toBe(`${DEFAULT_UPLOADS_BASE}/`);
    expect(DEFAULT_UPLOADS_BASE).toBe("/uploads");
    // The trailing separator is the load-bearing half: the importer builds
    // `${uploadsPrefix(uploadsBase)}${name}`, and a prefix without it would
    // accept a src of exactly the mount path and slice it to an empty
    // filename.
    // Root-relative only — an absolute URL is deliberately NOT embeddable
    // (the exporter can only open a file on disk).
    expect("/uploads/a.png".startsWith(LOCAL_UPLOAD_PREFIX)).toBe(true);
    expect("/uploads".startsWith(LOCAL_UPLOAD_PREFIX)).toBe(false);
    expect("https://x/uploads/a.png".startsWith(LOCAL_UPLOAD_PREFIX)).toBe(false);
  });

  it("derives the prefix from an injected base, normalising the separator", () => {
    // Both paths now derive through this, so an injected `uploadsBase` is
    // the SAME string on the write and the read side. A base with a
    // trailing slash would otherwise produce `//name` on the importer and a
    // prefix that never matches on the exporter.
    expect(uploadsPrefix()).toBe("/uploads/");
    expect(uploadsPrefix(DEFAULT_UPLOADS_BASE)).toBe(LOCAL_UPLOAD_PREFIX);
    expect(uploadsPrefix("/media")).toBe("/media/");
    expect(uploadsPrefix("/media/")).toBe("/media/");
    expect(uploadsPrefix("/media//")).toBe("/media/");
    // The root mount is `/`, not `//`.
    expect(uploadsPrefix("/")).toBe("/");
  });

  it("the importer and the exporter default to the same directory", () => {
    // `DEFAULT_UPLOADS_DIR` is a `resolve()`, so compare the resolved
    // suffixes rather than re-deriving the value here — the point is that
    // both files NAME the shared constant, which the fence below checks.
    expect(DEFAULT_UPLOADS_DIR).toBe(join(process.cwd(), "static/uploads"));
  });

  it("neither word file re-spells the mount", () => {
    // Read as SOURCE, not as behaviour: a hand-copied `'/uploads'` or
    // `resolve('static/uploads')` is invisible to every assertion above.
    const offenders: string[] = [];
    for (const file of readdirSync(HERE)) {
      if (!file.endsWith(".ts") || file === "uploads.ts" || file.endsWith(".test.ts")) continue;
      const src = readSource(join(HERE, file));
      // Strip line comments so a comment NAMING the literal is not an
      // offence, and block comments wholesale.
      const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[^\S\n]*\/\/.*$/gm, "");
      if (/['"`]\/uploads\/?['"`]/.test(code)) offenders.push(`${file}: a '/uploads' literal`);
      if (/static\/uploads/.test(code)) offenders.push(`${file}: a 'static/uploads' literal`);
      if (/\bresolve\(\s*['"`]static/.test(code)) offenders.push(`${file}: a resolve() default`);
    }
    expect(offenders).toEqual([]);
  });

  it("the two word files both import from the shared home", () => {
    // The other half of the same claim: a fence that only bans the literal
    // would also pass if one file deleted its use of the constant entirely.
    for (const file of ["convert.ts", "export.ts"]) {
      const src = readSource(join(HERE, file));
      expect(src, `${file} must import from ./uploads`).toMatch(/from '\.\/uploads\.js'/);
    }
  });
});
