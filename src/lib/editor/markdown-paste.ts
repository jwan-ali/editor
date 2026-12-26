// A plain-text paste that looks like Markdown stays as typed, and can be converted on request.
// See docs/details/editor-markdown.md §Pasting Markdown.

import type { Editor, JSONContent } from "@tiptap/core";
import type { Node as ProseNode, Schema, Slice } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { repairPastedSlice } from "./paste-guard";
import { hasSafeContentAttributes } from "./safe-content";
import { normaliseForSchema } from "./schema-repair";

/** The parser slows down faster than the text grows: about 3s here, in Chromium. */
const MAX_OFFER_LENGTH = 100_000;

// Every pattern is linear: detection runs on every plain-text paste.
const HEADING_RE = /^ {0,3}#{1,6} +\S/;
const FENCE_RE = /^ {0,3}(?:```|~~~)/;
const LIST_RE = /^ {0,8}(?:[-*+]|\d{1,9}[.)]) +\S/;
const QUOTE_RE = /^ {0,3}>/;
const LINK_RE = /\[[^[\]\n]+\]\([^\s()]/;
// Not `a**2 + b**2`, and not the `**` of a glob.
const BOLD_RE = /(?<![\p{L}\p{N}*/\\])\*\*(?![\s*/])[^*\n]{0,500}(?<![\s/])\*\*(?![\p{L}\p{N}*/])/u;

function isTableSeparator(line: string): boolean {
  if (!line.includes("|")) return false;
  const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|");
  return cells.every((cell) => /^:?-+:?$/.test(cell.trim()));
}

/** Whether `text` uses enough Markdown to be worth offering a conversion. */
export function looksLikeMarkdown(text: string): boolean {
  if (LINK_RE.test(text) || BOLD_RE.test(text)) return true;
  let fences = 0;
  let items = 0;
  let quotes = 0;
  let previous = "";
  for (const line of text.split(/\r\n?|\n/)) {
    if (HEADING_RE.test(line)) return true;
    if (FENCE_RE.test(line) && ++fences === 2) return true;
    if (LIST_RE.test(line) && ++items === 2) return true;
    if (QUOTE_RE.test(line) && ++quotes === 2) return true;
    if (previous.includes("|") && isTableSeparator(line)) return true;
    previous = line;
  }
  return false;
}

function isMarkdownMode(vscodeData: string): boolean {
  try {
    return (JSON.parse(vscodeData) as { mode?: unknown } | null)?.mode === "markdown";
  } catch {
    return false;
  }
}

/**
 * The Markdown a paste carries: plain text with no formatted version beside it,
 * or a Markdown file copied from VS Code. `null` for every other paste.
 */
export function markdownFromClipboard(data: DataTransfer | null | undefined): string | null {
  if (!data || data.files?.length || typeof data.getData !== "function") return null;
  const vscode = data.getData("vscode-editor-data");
  if (vscode ? !isMarkdownMode(vscode) : data.getData("text/html")) return null;
  const text = data.getData("text/plain").replace(/\r\n?/g, "\n");
  return text.length <= MAX_OFFER_LENGTH && looksLikeMarkdown(text) ? text : null;
}

/** Where a paste's content ended up, in the document its transactions produced. */
export function pastedRange(
  transaction: Transaction,
  appended: readonly Transaction[] = [],
): { from: number; to: number } | null {
  let from = Infinity;
  let to = -Infinity;
  transaction.mapping.maps.forEach((map, index) => {
    const rest = transaction.mapping.slice(index + 1);
    map.forEach((_oldStart, _oldEnd, start, end) => {
      from = Math.min(from, rest.map(start, -1));
      to = Math.max(to, rest.map(end, 1));
    });
  });
  for (const step of appended) {
    from = step.mapping.map(from, -1);
    to = step.mapping.map(to, -1);
  }
  return from < to ? { from, to } : null;
}

/** Neighbouring inline nodes where only blocks may go, as one paragraph. */
function wrapLoose(nodes: JSONContent[], schema: Schema): JSONContent[] {
  const blocks: JSONContent[] = [];
  let loose: JSONContent[] | null = null;
  for (const node of nodes) {
    if (!schema.nodes[node.type ?? ""]?.isInline) {
      blocks.push(node);
      loose = null;
    } else if (loose) loose.push(node);
    else blocks.push({ type: "paragraph", content: (loose = [node]) });
  }
  return blocks;
}

/**
 * What a paste needs beyond the shared schema repair: marks and images the content audit
 * refuses are dropped, and a soft line break stays a line, as the paste showed it.
 */
function prepare(node: JSONContent, schema: Schema, inCode = false): JSONContent[] {
  if (node.type === "text") {
    const marks = node.marks?.filter((mark) =>
      hasSafeContentAttributes({ type: "text", text: "x", marks: [mark] }),
    );
    const lines = inCode ? [node.text ?? ""] : (node.text ?? "").split("\n");
    return lines.flatMap((text, index) => [
      ...(index > 0 ? [{ type: "hardBreak" }] : []),
      ...(text ? [{ ...node, text, marks }] : []),
    ]);
  }
  // A refused image source leaves its description behind.
  if (node.type === "image" && !hasSafeContentAttributes(node)) {
    const alt: unknown = node.attrs?.alt;
    return typeof alt === "string" && alt ? [{ type: "text", text: alt }] : [];
  }
  const type = schema.nodes[node.type ?? ""];
  const content = node.content?.flatMap((child) => prepare(child, schema, type?.spec.code));
  if (!content) return [node];
  return [{ ...node, content: type?.inlineContent ? content : wrapLoose(content, schema) }];
}

/**
 * `text` parsed, checked and cut to replace `from`–`to`. A first or last paragraph
 * joins the text around the range. Throws when the result would not be valid.
 */
export function markdownSlice(
  editor: Editor,
  text: string,
  { from, to }: { from: number; to: number },
): Slice {
  const { schema } = editor;
  const parsed = editor.markdown!.parse(text);
  const prepared = (parsed.content ?? []).flatMap((node) => prepare(node, schema));
  // A link outlives the code style it cannot share text with.
  const content = wrapLoose(prepared, schema).flatMap((node) =>
    normaliseForSchema(node, schema, "link"),
  );
  if (content.length === 0) throw new Error("The Markdown is empty.");
  const doc = schema.nodeFromJSON({ type: "doc", content });
  doc.check();
  const start = editor.state.doc.resolve(from);
  const end = editor.state.doc.resolve(to);
  const joinsBefore = start.parent.isTextblock && start.parentOffset > 0;
  const joinsAfter = end.parent.isTextblock && end.parentOffset < end.parent.content.size;
  const open = (joins: boolean, block: ProseNode) =>
    joins && block.type.name === "paragraph" ? 1 : 0;
  const slice = repairPastedSlice(
    doc.slice(
      open(joinsBefore, doc.firstChild!),
      doc.content.size - open(joinsAfter, doc.lastChild!),
    ),
  );
  for (const node of (slice.content.toJSON() ?? []) as unknown[]) {
    if (!hasSafeContentAttributes(node)) throw new Error("Unsafe attributes in parsed Markdown.");
  }
  return slice;
}
