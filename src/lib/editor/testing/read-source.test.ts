import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readSource } from "./read-source";

function read(name: string, text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "read-source-")), name);
  writeFileSync(path, text);
  return readSource(path);
}

describe("readSource", () => {
  it("respells formatted TypeScript with single quotes and tabs", () => {
    expect(read("a.ts", 'if (a) {\n  b("c");\n    d([""]);\n}\n')).toBe(
      "if (a) {\n\tb('c');\n\t\td(['']);\n}\n",
    );
  });

  it("leaves comments, regexes, templates and strings holding a quote as written", () => {
    const text = '// "a"\nconst b = /"c"/;\nconst d = `"e"`;\nconst f = "g\'h";\n';
    expect(read("a.ts", text)).toBe(text);
  });

  it("respells CSS strings outside comments", () => {
    expect(read("a.css", '/* "a" */\n[data-theme="dark"] {\n  content: "";\n}\n')).toBe(
      "/* \"a\" */\n[data-theme='dark'] {\n\tcontent: '';\n}\n",
    );
  });

  it("returns any other file untouched", () => {
    const text = '<div class="a">\n  b\n</div>\n';
    expect(read("a.svelte", text)).toBe(text);
  });
});
