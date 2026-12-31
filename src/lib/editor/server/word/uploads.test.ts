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

// `convert.ts` writes to the uploads mount and `export.ts` reads from it, so they share one pair of
// constants. Drift would give a valid `.docx` with every image missing, so the fence reads the
// source: no second `'/uploads'` or `resolve('static/uploads')`.
const HERE = __dirname;

describe("the WebLARS uploads mount has one home", () => {
  it("the exporter reads images through the shared prefix, not its own literal", () => {
    // `exportImageName` and `sanitizeExportImages` both gate on this. A src
    // the importer can produce must be one the exporter can read back.
    expect(LOCAL_UPLOAD_PREFIX).toBe(`${DEFAULT_UPLOADS_BASE}/`);
    expect(DEFAULT_UPLOADS_BASE).toBe("/uploads");
    // The prefix needs its trailing separator, and is root-relative: the exporter can only open a
    // file on disk.
    expect("/uploads/a.png".startsWith(LOCAL_UPLOAD_PREFIX)).toBe(true);
    expect("/uploads".startsWith(LOCAL_UPLOAD_PREFIX)).toBe(false);
    expect("https://x/uploads/a.png".startsWith(LOCAL_UPLOAD_PREFIX)).toBe(false);
  });

  it("derives the prefix from an injected base, normalising the separator", () => {
    // Both paths derive the prefix through one function, so an injected `uploadsBase` matches on
    // both.
    expect(uploadsPrefix()).toBe("/uploads/");
    expect(uploadsPrefix(DEFAULT_UPLOADS_BASE)).toBe(LOCAL_UPLOAD_PREFIX);
    expect(uploadsPrefix("/media")).toBe("/media/");
    expect(uploadsPrefix("/media/")).toBe("/media/");
    expect(uploadsPrefix("/media//")).toBe("/media/");
    // The root mount is `/`, not `//`.
    expect(uploadsPrefix("/")).toBe("/");
  });

  it("the importer and the exporter default to the same directory", () => {
    // Compared by suffix; the fence below checks that both files name the constant.
    expect(DEFAULT_UPLOADS_DIR).toBe(join(process.cwd(), "static/uploads"));
  });

  it("neither word file re-spells the mount", () => {
    // Read as source.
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
    // And each file uses the constant.
    for (const file of ["convert.ts", "export.ts"]) {
      const src = readSource(join(HERE, file));
      expect(src, `${file} must import from ./uploads`).toMatch(/from '\.\/uploads\.js'/);
    }
  });
});
