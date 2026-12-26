// The Word import's default `htmlToMarkdown`: mammoth's HTML as Markdown. Loaded only when the
// host passes none, so `turndown` stays an optional peer. See docs/details/editor-docx.md.

import TurndownService from "turndown";

/** A web or email address. Markdown links it as written, so an escape would end up in it. */
const ADDRESS =
  /(?:https?:\/\/|www\.)(?:(?!&[lg]t;|&quot;|\]\()[^\s<>])+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/** Puts each address outside a link in `<ed-address>`, whose text is not escaped. */
function markAddresses(html: string): string {
  const anchors: boolean[] = [];
  return html
    .split(/(<[^>]*>)/)
    .map((part, i) => {
      if (i % 2) {
        if (/^<a\s[^>]*[^/]>$/i.test(part)) anchors.push(/\shref=/i.test(part));
        else if (/^<\/a>$/i.test(part)) anchors.pop();
        return part;
      }
      return anchors.includes(true) ? part : part.replace(ADDRESS, "<ed-address>$&</ed-address>");
    })
    .join("");
}

// Tags, not `**` or `~~`: between a letter and punctuation a delimiter stays as text.
const FORMATS = [
  ["bold", ["strong", "b"], "strong"],
  ["italic", ["em", "i"], "em"],
  ["strike", ["s", "del", "strike"], "del"],
] as const;

/** A tag does not reach across a blank line, so each paragraph of `content` gets its own. */
const wrap = (content: string, tag: string) =>
  content
    .split(/(\n[ \t]*\n)/)
    .map((part) => (part.trim() ? `<${tag}>${part}</${tag}>` : part))
    .join("");

let cachedService: TurndownService | null = null;

function service(): TurndownService {
  if (cachedService) return cachedService;
  const td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
  });

  // What turndown leaves and the parser reads as formatting, HTML or a character.
  const escape = td.escape.bind(td);
  td.escape = (text) =>
    escape(text)
      // turndown's own line-start escapes of these, which the lines below would double.
      .replace(/^\\(?=~~~|==|>)/, "")
      .replace(/&(?=#?\w+;)/g, "\\&")
      .replace(/~/g, "\\~")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\+(?=\+)|(?<=\+)\+|=(?==)|(?<==)=/g, "\\$&");

  for (const [name, tags, tag] of FORMATS)
    td.addRule(name, {
      filter: [...tags] as TurndownService.Filter,
      replacement: (content) => wrap(content, tag),
    });
  td.addRule("address", {
    filter: (node) => node.nodeName === "ED-ADDRESS",
    replacement: (_content, node) => node.textContent ?? "",
  });

  // One Markdown row per table row: `table-merges.ts` depends on it.
  td.addRule("tableCell", {
    filter: ["td", "th"],
    replacement: (content) => ` ${content.replace(/\n+/g, " ").replace(/\|/g, "\\|").trim()} |`,
  });
  td.addRule("tableRow", {
    filter: "tr",
    replacement: (content) => `|${content}\n`,
  });
  td.addRule("table", {
    filter: "table",
    replacement: (content) => {
      const lines = content.trim().split("\n").filter(Boolean);
      if (lines.length === 0) return "";
      const [head, ...body] = lines;
      // A cell ends in ` |`; a pipe in its text is `\|`.
      const cells = Math.max((head!.match(/ \|/g) ?? []).length, 1);
      const sep = `| ${"--- | ".repeat(cells)}`.trimEnd();
      return `\n\n${head}\n${sep}\n${body.join("\n")}\n\n`;
    },
  });

  cachedService = td;
  return td;
}

export function htmlToMarkdown(html: string): string {
  return service()
    .turndown(markAddresses(html))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
