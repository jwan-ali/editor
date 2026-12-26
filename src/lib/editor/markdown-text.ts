// Markdown escapes and line breaks: docs/details/editor-markdown.md.
// Type-only tiptap imports: `extensions.ts` is on the eager host barrel.

import type { AnyExtension, Extension, Extensions, JSONContent, MarkdownToken } from "@tiptap/core";

// Noncharacters. A document can still hold them, so `stripPlaceholders` removes them first.
const BACKSLASH = "\uFDD0";
const BREAK = "\uFDD3";
const REFERENCE = /\uFDD1(\d+)\uFDD2/g;
const reference = (char: string) => `\uFDD1${char.codePointAt(0)}\uFDD2`;

const PLACEHOLDERS = /[\uFDD0-\uFDD3]/g;

function stripValue(value: unknown): unknown {
  if (typeof value === "string") return value.replace(PLACEHOLDERS, "");
  // A text node that held nothing else goes: an empty one would still write its delimiters.
  if (Array.isArray(value))
    return value.map(stripValue).filter((item) => (item as JSONContent | null)?.text !== "");
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, stripValue(item)]));
}

/** A copy of `node` in which no text or attribute can pass for a placeholder of this pass. */
export const stripPlaceholders = (node: JSONContent) => stripValue(node) as JSONContent;

export function restoreMarkdownEscapes(markdown: string): string {
  return markdown.replaceAll(BACKSLASH, "\\").replaceAll(BREAK, "<br>").replace(REFERENCE, "&#$1;");
}

type Mark = NonNullable<JSONContent["marks"]>[number];
type Run = { text: string; edits: Map<number, string>; marks: Mark[]; code: boolean };

const delimiters = (run: Run) =>
  run.marks.filter((mark) => mark.type !== "textStyle").map((mark) => mark.type);
const FLANKING = new Set(["bold", "italic", "strike"]);
const isWord = (char: string | undefined) => !!char && !/[\s\p{P}\p{S}\uFDD3]/u.test(char);
const isPunctuation = (char: string | undefined) => !!char && /[\p{P}\p{S}]/u.test(char);
const firstChar = (text: string) => (text ? String.fromCodePoint(text.codePointAt(0)!) : "");
const lastChar = (text: string) => [...text.slice(-2)].at(-1) ?? "";

const escape = (run: Run, at: number) => {
  if (!run.edits.has(at)) run.edits.set(at, BACKSLASH + run.text[at]);
};
const encode = (run: Run, at: number) => {
  if (!run.edits.has(at)) run.edits.set(at, reference(firstChar(run.text.slice(at))));
};

function edited({ text, edits }: Run): string {
  if (!edits.size) return text;
  let out = "";
  let from = 0;
  for (const [at, value] of [...edits].sort((a, b) => a[0] - b[0])) {
    out += text.slice(from, at) + value;
    const astral = text.codePointAt(at)! > 0xffff && value.startsWith("\uFDD1");
    from = at + (astral ? 2 : 1);
  }
  return out + text.slice(from);
}

function unmarkBlanks(inline: (Run | null)[]): void {
  const filled = (run: Run) => /\S/.test(run.text);
  const has = (i: number, type: string) => !!inline[i]?.marks.some((mark) => mark.type === type);
  inline.forEach((run, i) => {
    if (!run?.marks.length || filled(run)) return;
    run.marks = run.marks.filter(({ type }) =>
      [-1, 1].some((step) => {
        for (let j = i + step; has(j, type); j += step) if (filled(inline[j]!)) return true;
        return false;
      }),
    );
  });
}

function escapePairs(runs: Run[], char: "+" | "=", mark: string, inTable: boolean): void {
  if (!runs.some((run) => run.text.includes(char))) return;
  const text = runs.map((run) => run.text).join("");
  const marked = runs.some((run) => run.marks.some((m) => m.type === mark));
  if (!marked && text.split(char + char).length < (inTable ? 2 : 3)) return;
  for (const run of runs) {
    if (run.code) continue;
    const inside = run.marks.some((m) => m.type === mark);
    for (let at = run.text.indexOf(char); at >= 0; at = run.text.indexOf(char, at + 1))
      (inside ? encode : escape)(run, at);
  }
}

function guardDelimiters(runs: Run[]): void {
  for (let i = 1; i < runs.length; i += 1) {
    const [left, right] = [runs[i - 1]!, runs[i]!];
    const [before, after] = [delimiters(left), delimiters(right)];
    const opened = after.filter((type) => !before.includes(type));
    const closed = before.filter((type) => !after.includes(type));
    if (!opened.length && !closed.length) continue;
    const awkward = (types: string[], inner: string) =>
      types.some((type) => FLANKING.has(type)) && (types.length > 1 || isPunctuation(inner));
    const [last, first] = [lastChar(left.text), firstChar(right.text)];
    if (!closed.length && awkward(opened, first) && isWord(last))
      encode(left, left.text.length - last.length);
    if (!opened.length && awkward(closed, last) && isWord(first)) encode(right, 0);
  }
}

const BLOCK_STARTS: [RegExp, (match: string) => number][] = [
  [/^#{1,6}(?=\s|$)/, () => 0],
  [/^[-+](?=\s|$)/, () => 0],
  [/^(?=.*-)[-|: \t]+$/, () => 0],
  [/^=+[ \t]*$/, () => 0],
  [/^\d{1,9}[.)](?=\s|$)/, (match) => match.length - 1],
];
/** The ordered list also takes letters and romans, so `Dr. Who` is one. */
const LETTER_MARKER: (typeof BLOCK_STARTS)[number] = [
  /^(?:[ivxlcdm]+|[a-z]{1,2})[.)](?=\s)/i,
  (match) => match.length - 1,
];

type Piece = { run: Run; from: number; to: number };

const textOf = (line: Piece[]) => line.map((p) => p.run.text.slice(p.from, p.to)).join("");

function locate(line: Piece[], offset: number): [Run, number] {
  let rest = offset;
  for (const { run, from, to } of line) {
    if (rest < to - from) return [run, from + rest];
    rest -= to - from;
  }
  throw new RangeError("offset past the line");
}

function escapeAt(line: Piece[], offset: number): void {
  const [run, at] = locate(line, offset);
  const before = line.slice(0, line.findIndex((piece) => piece.run === run) + 1);
  if (before.every((piece) => !delimiters(piece.run).length)) escape(run, at);
}

function guardLineStart(line: Piece[], startsBlock: boolean): void {
  const text = textOf(line);
  const indent = text.length - text.trimStart().length;
  const rest = text.slice(indent);
  if (!rest) return;
  if (startsBlock && /^(?: {4}| {0,3}\t)/.test(text)) {
    const [run, at] = locate(line, 0);
    if (!run.code) encode(run, at);
    else
      for (let i = 0; i < indent; i += 1) {
        const [inner, position] = locate(line, i);
        inner.edits.set(position, "");
      }
  }
  const patterns = startsBlock ? [...BLOCK_STARTS, LETTER_MARKER] : BLOCK_STARTS;
  for (const [pattern, skip] of patterns) {
    const match = pattern.exec(rest);
    if (match) return escapeAt(line, indent + skip(match[0]));
  }
}

function guardBlockStarts(inline: (Run | null)[]): void {
  let line: Piece[] = [];
  let first = true;
  const flush = () => {
    if (line.length) guardLineStart(line, first);
    line = [];
    first = false;
  };
  for (const run of inline) {
    if (!run) {
      flush();
      continue;
    }
    let from = 0;
    for (const [i, part] of run.text.split("\n").entries()) {
      if (i) flush();
      if (part) line.push({ run, from, to: from + part.length });
      from += part.length + 1;
    }
  }
  flush();
}

function guardHeadingEnd(runs: Run[]): void {
  const line = runs.map((run) => ({ run, from: 0, to: run.text.length }));
  const match = /(?:^|\s)(#+)\s*$/.exec(textOf(line));
  if (!match) return;
  const [run, at] = locate(line, match.index + match[0].indexOf("#"));
  if (!delimiters(run).length) escape(run, at);
}

const cellPipes = (value: unknown) =>
  typeof value === "string" ? value.replaceAll("|", `${BACKSLASH}|`) : value;
const cellAttrs = <T extends { attrs?: Record<string, unknown> }>(item: T): T =>
  item.attrs
    ? {
        ...item,
        attrs: Object.fromEntries(Object.entries(item.attrs).map(([k, v]) => [k, cellPipes(v)])),
      }
    : item;

type Within = { table: boolean; item: boolean };

const isBlank = (node: JSONContent) => node.type === "text" && !node.text?.trim();

function htmlBreaks(content: JSONContent[], always: boolean): JSONContent[] {
  if (content.every((child) => child.type === "hardBreak" || isBlank(child))) return content;
  let blankLine = true;
  return content.map((child, i) => {
    if (child.type !== "hardBreak") {
      blankLine &&= isBlank(child);
      return child;
    }
    let next = i + 1;
    while (content[next] && isBlank(content[next]!)) next += 1;
    if (always || blankLine || content[next]?.type === "hardBreak")
      return { type: "text", text: BREAK };
    blankLine = true;
    return child;
  });
}

function prepareTextblock(node: JSONContent, { table: inTable, item }: Within): JSONContent {
  const source = htmlBreaks(node.content!, item || node.type === "heading");
  const inline: (Run | null)[] = source.map((child) => {
    if (child.type !== "text") return null;
    const marks = child.marks ?? [];
    const code = marks.some((mark) => mark.type === "code" || mark.type === "edCodeSpan");
    return { text: child.text ?? "", edits: new Map(), marks, code };
  });
  const runs = inline.filter((run) => run !== null);
  unmarkBlanks(inline);
  escapePairs(runs, "+", "underline", inTable);
  escapePairs(runs, "=", "highlight", inTable);
  guardDelimiters(runs);
  if (node.type === "heading") guardHeadingEnd(runs);
  else if (!inTable) guardBlockStarts(inline);
  runs.forEach((run, i) => {
    if (run.code) return;
    const next = runs[i + 1];
    const link = (r: Run) => r.marks.some((mark) => mark.type === "link");
    if (next && run.text.endsWith("!") && link(next) && !link(run))
      escape(run, run.text.length - 1);
    if (!inTable) return;
    for (let at = run.text.indexOf("|"); at >= 0; at = run.text.indexOf("|", at + 1))
      escape(run, at);
  });
  const content = source.map((child, i) => {
    const run = inline[i];
    if (!run) return inTable ? cellAttrs(child) : child;
    const marks = inTable ? run.marks.map(cellAttrs) : run.marks;
    return { ...child, text: edited(run), ...(child.marks ? { marks } : {}) };
  });
  return { ...node, content };
}

export function prepareTextForMarkdown(
  node: JSONContent,
  within: Within = { table: false, item: false },
): JSONContent {
  if (!node.content || node.type === "codeBlock") return node;
  if (node.type === "paragraph" || node.type === "heading") return prepareTextblock(node, within);
  const inner = {
    table: within.table || node.type === "table",
    item: within.item || node.type === "listItem" || node.type === "taskItem",
  };
  return { ...node, content: node.content.map((child) => prepareTextForMarkdown(child, inner)) };
}

/** Without a DOM upstream keeps inline HTML as text, so a server needs these. */
export function markdownReaders(extension: typeof Extension): Extensions {
  const reader = (
    name: string,
    start: string,
    pattern: RegExp,
    token: (match: RegExpExecArray, lex: (src: string) => MarkdownToken[]) => object,
    parse: (token: MarkdownToken, helpers: ParseHelpers) => unknown,
  ) =>
    extension.create({
      name,
      markdownTokenizer: {
        name,
        level: "inline",
        start,
        tokenize: (src: string, _tokens: unknown, lexer: Lexer) => {
          const match = pattern.exec(src);
          if (!match) return undefined;
          const lex = (inner: string) => lexer.inlineTokens(inner);
          return { type: name, raw: match[0], ...token(match, lex) };
        },
      },
      parseMarkdown: parse as never,
    });
  const tag = (html: string, mark: string) =>
    reader(
      `edHtml_${html}`,
      `<${html}>`,
      new RegExp(`^<${html}>([\\s\\S]+?)</${html}>`),
      (match, lex) => ({ tokens: lex(match[1]!) }),
      (token, helpers) => helpers.applyMark(mark, helpers.parseInline(token.tokens ?? [])),
    );
  return [
    reader(
      "edHtmlBreak",
      "<br",
      /^<br[ \t]*\/?>/i,
      () => ({}),
      (_token, helpers) => helpers.createNode("hardBreak"),
    ),
    reader(
      "edCharacterReference",
      "&#",
      /^&#(?:(\d{1,7})|[xX]([0-9a-fA-F]{1,6}));/,
      (match) => {
        const point = match[1] ? Number(match[1]) : Number.parseInt(match[2]!, 16);
        const valid = point > 0 && point <= 0x10ffff;
        return { text: valid ? String.fromCodePoint(point) : "\uFFFD" };
      },
      (token, helpers) => helpers.createTextNode(token.text ?? ""),
    ),
    tag("del", "strike"),
    tag("em", "italic"),
    tag("strong", "bold"),
  ];
}

type Lexer = { inlineTokens: (src: string) => MarkdownToken[] };
type ParseHelpers = {
  createNode: (type: string) => unknown;
  createTextNode: (text: string) => unknown;
  parseInline: (tokens: MarkdownToken[]) => JSONContent[];
  applyMark: (mark: string, content: JSONContent[]) => unknown;
};

/** A widened table past this is refused: one long row pads every other one. */
const MAX_WIDENED_CELLS = 50_000;

/** One table row's cells, split the way `marked` splits them. */
function cellsOf(row: string): string[] {
  const cells = row
    .replace(/(\\*)\|/g, (_all, slashes: string) => slashes + (slashes.length % 2 ? "|" : " |"))
    .split(" |")
    .map((cell) => cell.trim().replaceAll("\\|", "|"));
  if (!cells[0]) cells.shift();
  if (cells.length && !cells.at(-1)) cells.pop();
  return cells;
}

type Cell = { text: string; tokens: MarkdownToken[] };
type TableToken = MarkdownToken & { header: Cell[]; rows: Cell[][] };
type TableHelpers = { tokenizeInline: (src: string) => MarkdownToken[] };
type ParseTable = (token: TableToken, helpers: TableHelpers) => unknown;

/** `marked` drops the cells a row has beyond its header. This widens the table instead. */
export function keepExtraCells(table: AnyExtension): AnyExtension {
  const parse = table.config.parseMarkdown as unknown as ParseTable;
  const parseMarkdown: ParseTable = (token, helpers) => {
    const lines = (token.raw ?? "").split("\n").slice(2);
    const extra = token.rows.map((_row, i) => {
      const cells = cellsOf(lines[i] ?? "").slice(token.header.length);
      while (cells.length && !cells.at(-1)) cells.pop();
      return cells;
    });
    const added = extra.reduce((most, cells) => Math.max(most, cells.length), 0);
    if (!added) return parse(token, helpers);
    const width = token.header.length + added;
    if (width * (token.rows.length + 1) > MAX_WIDENED_CELLS) {
      // The import's message carries an error's name, not its text.
      throw Object.assign(new Error("table too large"), { name: "TableTooLarge" });
    }
    const cell = (text: string) => ({ text, tokens: helpers.tokenizeInline(text) });
    const widen = (row: Cell[], more: string[]) =>
      Array.from({ length: width }, (_, i) => row[i] ?? cell(more[i - row.length] ?? ""));
    return parse(
      {
        ...token,
        header: widen(token.header, []),
        rows: token.rows.map((row, i) => widen(row, extra[i]!)),
      },
      helpers,
    );
  };
  return table.extend({ parseMarkdown: parseMarkdown as never });
}

type LinkResult = { mark?: string; attrs?: object; content?: JSONContent[] };
type ParseLink = (token: MarkdownToken, helpers: unknown) => LinkResult;

/** Upstream marks only text, so a linked image loses its address. This leaves it on the
 * image, for `server/to-json.ts` to write under the picture. */
export function keepImageLinks(link: AnyExtension): AnyExtension {
  const parse = link.config.parseMarkdown as unknown as ParseLink;
  const parseMarkdown: ParseLink = (token, helpers) => {
    const result = parse(token, helpers);
    // A refused address comes back without the mark.
    if (result.mark !== "link") return result;
    const marks = [{ type: "link", attrs: result.attrs as Record<string, unknown> }];
    const content = result.content?.map((n) => (n.type === "image" ? { ...n, marks } : n));
    return { ...result, content };
  };
  return link.extend({ parseMarkdown: parseMarkdown as never });
}
