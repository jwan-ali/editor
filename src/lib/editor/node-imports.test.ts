// The server entries load in plain Node, which adds no extension to an import: every
// relative specifier reachable from one names the file it loads. No bundler here (vite,
// vitest, svelte-check) would notice one that does not.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const LIB = resolve(__dirname, "..");

/** The source of each `exports` entry that a server can import. */
function serverEntries(): string[] {
  const { exports } = JSON.parse(readFileSync(resolve(LIB, "../../package.json"), "utf8")) as {
    exports: Record<string, { default: string }>;
  };
  return Object.entries(exports)
    .filter(([name]) => name !== ".")
    .map(([, { default: built }]) =>
      join(LIB, built.replace("./dist/", "").replace(/\.js$/, ".ts")),
    );
}

/** Every module a file names: imports, re-exports, `import()` and `import("x").Type`. */
function specifiers(file: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    let spec: ts.Node | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) spec = node.moduleSpecifier;
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
      spec = node.arguments[0];
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      spec = node.argument.literal;
    if (spec && ts.isStringLiteralLike(spec)) found.push(spec.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true));
  return found;
}

/** The source behind a specifier: `./x.js` is `x.ts`, `./x.svelte.js` is `x.svelte.ts`. */
const sourceOf = (from: string, spec: string) => {
  const path = resolve(dirname(from), spec);
  return [path.replace(/\.js$/, ".ts"), path].find((file) => existsSync(file));
};

function walk(entries: string[]) {
  const seen = new Set<string>();
  const unresolved: string[] = [];
  const packages = new Set<string>();
  const pending = [...entries];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of specifiers(file)) {
      if (!spec.startsWith(".")) {
        packages.add(spec);
        continue;
      }
      const target = /\.(js|svelte)$/.test(spec) ? sourceOf(file, spec) : undefined;
      if (!target) unresolved.push(`${relative(LIB, file)}: ${spec}`);
      else if (target.endsWith(".ts")) pending.push(target);
    }
  }
  return { seen, unresolved, packages };
}

describe("the server entries in plain Node", () => {
  const entries = serverEntries();

  it("finds the entries and walks past them", () => {
    expect(entries.length).toBeGreaterThanOrEqual(5);
    expect(entries.filter((entry) => !existsSync(entry))).toEqual([]);
    expect(walk(entries).seen.size).toBeGreaterThan(entries.length * 3);
  });

  it("names the file in every relative import", () => {
    expect(walk(entries).unresolved).toEqual([]);
  });
});
