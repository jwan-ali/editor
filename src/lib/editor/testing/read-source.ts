import { readFileSync } from "node:fs";
import ts from "typescript";

export function readSource(path: string | URL): string {
  const text = readFileSync(path, "utf8");
  const name = String(path);
  if (name.endsWith(".ts")) return tabIndented(singleQuotedTs(text));
  if (name.endsWith(".css")) return tabIndented(singleQuotedCss(text));
  return text;
}

function tabIndented(text: string): string {
  return text.replace(/^(?: {2})+/gm, (run) => "\t".repeat(run.length / 2));
}

function singleQuotedTs(text: string): string {
  const file = ts.createSourceFile("source.ts", text, ts.ScriptTarget.Latest, true);
  const spans: [number, number][] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node)) spans.push([node.getStart(file), node.getEnd()]);
    ts.forEachChild(node, visit);
  };
  visit(file);
  let out = "";
  let at = 0;
  for (const [start, end] of spans) {
    const literal = text.slice(start, end);
    const swap = literal.startsWith('"') && !literal.includes("'");
    out += text.slice(at, start) + (swap ? `'${literal.slice(1, -1)}'` : literal);
    at = end;
  }
  return out + text.slice(at);
}

function singleQuotedCss(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\/|"([^"'\\\n]*)"/g, (match, body: string | undefined) =>
    body === undefined ? match : `'${body}'`,
  );
}
